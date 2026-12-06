// OA-10 办公审批引擎（docs/OA.md 第 13 节；需求文档五（一））：模板、表单字段、审批链、单据与时间线的类型，
// 以及表单的核对（服务端提交时与页面上用同一份）。另建的办公审批，与审批中心（@shared/approvals）无关。

import type { OaAttachment } from './oa';

/** 表单字段的类型 */
export type ApprovalFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'money'
  | 'date'
  | 'datetime'
  | 'halfday'
  | 'select'
  | 'attachments'
  /** 假种（OA-09 的编号） */
  | 'leave_type'
  /** 班次（补卡那天自己排的班，OA-04 的编号） */
  | 'shift'
  /** 关联单：自己已通过的某个模板的单（refTemplate） */
  | 'ref';

export interface ApprovalField {
  /** 表单里的键（字母、数字） */
  key: string;
  label: string;
  type: ApprovalFieldType;
  required?: boolean;
  /** 文字：最多几个字；数字、金额（分）：最大值；附件：最多几个 */
  max?: number;
  /** 数字、金额（分）：最小值 */
  min?: number;
  /** 选项（select） */
  options?: string[];
  /** 关联单（ref）：哪个模板的单 */
  refTemplate?: string;
  hint?: string;
}

/** 日期 + 上午 / 下午（请假精确到半天） */
export interface HalfDay {
  date: string;
  half: 'am' | 'pm';
}
export type ApprovalFormValue = string | number | HalfDay | number[] | null;
export type ApprovalForm = Record<string, ApprovalFormValue>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const isDateTime = (v: unknown): v is string => typeof v === 'string' && DATETIME_RE.test(v) && isDate(v.slice(0, 10));

/** 默认上限 */
export const APPROVAL_TEXT_MAX = 60;
export const APPROVAL_TEXTAREA_MAX = 2000;
export const APPROVAL_ATTACHMENTS_MAX = 9;
export const APPROVAL_COMMENT_MAX = 500;

/**
 * 按模板的字段核对、整理表单：去掉多余的键、文字去首尾空白、空的记 null。
 * 返回整理好的表单，或第一处问题（给人看的话）
 */
export function checkApprovalForm(fields: readonly ApprovalField[], raw: unknown): { form: ApprovalForm } | { error: string } {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const form: ApprovalForm = {};
  for (const f of fields) {
    let v = input[f.key];
    if (typeof v === 'string') v = v.trim();
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (f.required) return { error: `请填写${f.label}` };
      form[f.key] = f.type === 'attachments' ? [] : null;
      continue;
    }
    switch (f.type) {
      case 'text':
      case 'textarea': {
        if (typeof v !== 'string') return { error: `${f.label}不正确` };
        const max = f.max ?? (f.type === 'text' ? APPROVAL_TEXT_MAX : APPROVAL_TEXTAREA_MAX);
        if ([...v].length > max) return { error: `${f.label}最多 ${max} 个字` };
        form[f.key] = v;
        break;
      }
      case 'number':
      case 'money': {
        const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
        if (typeof n !== 'number' || !Number.isInteger(n)) return { error: `${f.label}${f.type === 'money' ? '按分填整数' : '要是整数'}` };
        if (f.min !== undefined && n < f.min) return { error: `${f.label}不能小于 ${f.type === 'money' ? f.min / 100 : f.min}` };
        if (f.max !== undefined && n > f.max) return { error: `${f.label}不能大于 ${f.type === 'money' ? f.max / 100 : f.max}` };
        form[f.key] = n;
        break;
      }
      case 'date':
        if (!isDate(v)) return { error: `${f.label}按 YYYY-MM-DD 填` };
        form[f.key] = v;
        break;
      case 'datetime':
        if (!isDateTime(v)) return { error: `${f.label}要选日期与时间` };
        form[f.key] = v;
        break;
      case 'leave_type':
      case 'shift':
      case 'ref': {
        const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
        if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) return { error: `${f.label}要从列表里选` };
        form[f.key] = n;
        break;
      }
      case 'halfday': {
        const h = v as Partial<HalfDay>;
        if (!h || typeof h !== 'object' || !isDate(h.date) || (h.half !== 'am' && h.half !== 'pm')) return { error: `${f.label}要选日期与上午 / 下午` };
        form[f.key] = { date: h.date, half: h.half };
        break;
      }
      case 'select':
        if (typeof v !== 'string' || !(f.options ?? []).includes(v)) return { error: `${f.label}要从选项里选` };
        form[f.key] = v;
        break;
      case 'attachments': {
        if (!Array.isArray(v) || v.some((x) => !Number.isInteger(x) || (x as number) <= 0)) return { error: `${f.label}不正确` };
        const ids = [...new Set(v as number[])];
        const max = f.max ?? APPROVAL_ATTACHMENTS_MAX;
        if (ids.length > max) return { error: `${f.label}最多 ${max} 个` };
        form[f.key] = ids;
        break;
      }
    }
  }
  return { form };
}

/** 表单里所有附件的编号 */
export function formAttachmentIds(fields: readonly ApprovalField[], form: ApprovalForm): number[] {
  return fields.filter((f) => f.type === 'attachments').flatMap((f) => (Array.isArray(form[f.key]) ? (form[f.key] as number[]) : []));
}

/** 一级审批人怎么取：指定人 / 本部门主管 / 上级部门主管 / 人力行政部负责人（OA-18 工资条异议） */
export type ApprovalLevelSpec = { kind: 'staff'; staffId: number } | { kind: 'dept_head' } | { kind: 'parent_head' } | { kind: 'hr_head' };
/** 抄送：指定人 / 本部门主管 */
export type ApprovalCcSpec = { kind: 'staff'; staffId: number } | { kind: 'dept_head' };
export const LEVEL_KIND_LABELS: Record<ApprovalLevelSpec['kind'] | 'gmo', string> = {
  staff: '指定人',
  dept_head: '本部门主管',
  parent_head: '上级部门主管',
  hr_head: '人力行政部负责人',
  gmo: '总经办',
};

/** 条件开关（硬编码在引擎里，模板里开或关） */
export const APPROVAL_CONDITIONS = {
  leave_over_3_days: '请假超过 3 天加一级上级部门主管',
  expense_over_5000: '报销金额超过 5000 元加一级总经办',
} as const;
export type ApprovalCondition = keyof typeof APPROVAL_CONDITIONS;

export interface ApprovalTemplate {
  id: number;
  code: string;
  name: string;
  description: string;
  fields: ApprovalField[];
  levels: ApprovalLevelSpec[];
  conditions: Partial<Record<ApprovalCondition, boolean>>;
  /** 内置模板的抄送（指定人 / 本部门主管）；自建模板另可按职位、岗位（CcSpec2） */
  cc: (ApprovalCcSpec | CcSpec2)[];
  active: boolean;
  sort: number;
  version: number;
  /** 8.3.64：功能区、状态、内置、图标、自建模板的审批节点、可见部门、超时提醒 */
  zone: ApprovalZone;
  status: ApprovalTemplateStatus;
  builtin: boolean;
  icon: string;
  flow: ApprovalNode[] | null;
  scope: string[];
  timeoutHours: number;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = { pending: '审批中', approved: '已通过', rejected: '已驳回', withdrawn: '已撤销' };
export type ApprovalStepStatus = 'waiting' | 'pending' | 'approved' | 'rejected' | 'transferred' | 'cancelled' | 'returned';
export type ApprovalEventKind = 'submit' | 'approve' | 'reject' | 'transfer' | 'withdraw' | 'comment' | 'urge' | 'return' | 'archive';
export const APPROVAL_EVENT_LABELS: Record<ApprovalEventKind, string> = {
  submit: '提交',
  approve: '通过',
  reject: '驳回',
  transfer: '转交',
  withdraw: '撤销',
  comment: '评论',
  urge: '催办',
  return: '退回',
  archive: '归档',
};
export type ApprovalAction = 'approve' | 'reject' | 'transfer' | 'withdraw' | 'comment' | 'urge' | 'return' | 'archive';
/** 催办：同一张单多久一次 */
export const APPROVAL_URGE_GAP_MINUTES = 60;

export interface ApprovalStep {
  id: number;
  seq: number;
  label: string;
  approverId: number;
  approverName: string;
  status: ApprovalStepStatus;
  comment: string;
  actedAt: string | null;
  /** 转交给了谁（这一步是被转出去的那一步） */
  transferredToName: string | null;
}
export interface ApprovalEvent {
  id: number;
  kind: ApprovalEventKind;
  actorId: number;
  actorName: string;
  toName: string | null;
  comment: string;
  createdAt: string;
}
export interface ApprovalListItem {
  id: number;
  title: string;
  templateCode: string;
  templateName: string;
  applicantId: number;
  applicantName: string;
  status: ApprovalStatus;
  /** 审批中时当前的审批人 */
  currentApproverName: string | null;
  revision: number;
  submittedAt: string;
  finishedAt: string | null;
  /** 抄送给我的：读过没有 */
  ccReadAt?: string | null;
  /** 归档的时间（8.3.64） */
  archivedAt?: string | null;
}
export interface ApprovalDetail extends ApprovalListItem {
  fields: ApprovalField[];
  form: ApprovalForm;
  steps: ApprovalStep[];
  events: ApprovalEvent[];
  cc: { staffId: number; name: string; readAt: string | null }[];
  attachments: OaAttachment[];
  previousId: number | null;
  /** 重新提交成的下一版 */
  nextId: number | null;
  /** 当前待处理的那一步（处理时带上，别人先处理了就拒绝） */
  pendingStepId: number | null;
  /** 退回能退到哪几级（8.3.64：之前通过过的） */
  returnTargets: { seq: number; label: string; approverName: string }[];
  /** 发起时的模板版本（8.3.64 以前的单为空） */
  templateVersion: number | null;
  can: Record<ApprovalAction | 'resubmit', boolean>;
}
export type ApprovalBox = 'todo' | 'done' | 'mine' | 'cc';
export interface ApprovalPage {
  items: ApprovalListItem[];
  /** 下一页从哪个编号往前取 */
  next: number | null;
}
export interface ApprovalSummary {
  todo: number;
  ccUnread: number;
}
export interface ApprovalSaved {
  approval: ApprovalDetail;
  replayed: boolean;
}

/** 转交时选的人：在职员工 */
export interface ApprovalPerson {
  id: number;
  name: string;
  department: string;
}

/** 请假时长（半天）、加班分钟等由服务端算好放进表单的几项（不是模板字段，页面单独显示） */
export function derivedText(code: string, form: ApprovalForm): string | null {
  if (code === 'leave' && typeof form.durationHalves === 'number') return `${form.durationHalves / 2} 天`;
  if (code === 'makeup' && typeof form.lateInAt === 'string') return `原上班卡 ${form.lateInAt} 打在下班时段（忘打上班卡），按上班时间补一张`;
  if (code === 'overtime' && typeof form.minutes === 'number') return `${Math.round((form.minutes / 60) * 10) / 10} 小时`;
  if (code === 'trip' && typeof form.days === 'number') return `${form.days} 天`;
  return null;
}
/** 请假开始 / 结束的时间点比较用：日期 + 上午 0 / 下午 1 */
export const halfDayKey = (h: HalfDay) => `${h.date}${h.half === 'am' ? 0 : 1}`;

// ───────────────────────── OA-12 审批管理端（docs/OA.md 第 15 节） ─────────────────────────

/** 看板里「超时未处理」：当前这一级等了超过几小时（OA14） */
export const APPROVAL_OVERDUE_HOURS = 24;
export interface AdminApprovalItem extends ApprovalListItem {
  /** 发起人的部门 */
  department: string;
}
export interface AdminApprovalPage {
  items: AdminApprovalItem[];
  next: number | null;
}
export interface ApprovalBoard {
  month: string;
  templates: { code: string; name: string; submitted: number; approved: number; rejected: number; withdrawn: number; pending: number; avgHours: number | null }[];
  overdue: { id: number; title: string; applicantName: string; approverName: string; waitedHours: number }[];
}
/** 条件开关适用于哪个模板（后台只给适用的显示） */
export const CONDITION_TEMPLATE: Record<ApprovalCondition, string> = { leave_over_3_days: 'leave', expense_over_5000: 'expense' };

// ───────────────────────── 8.3.64 审批流程管理 2.0（docs/OA_APPROVAL_V2.md；店主 2026-12-05《OA审批流程管理系统开发需求文档》） ─────────────────────────

/** 功能区（需求文档第三章表 2） */
export const APPROVAL_ZONES = [
  { key: 'workorder', name: '工单', hint: '日常任务与派工' },
  { key: 'repair', name: '维修单', hint: '设备设施报修与处理' },
  { key: 'admin', name: '行政', hint: '行政事务办理' },
  { key: 'hr', name: '人事', hint: '人事事务办理' },
  { key: 'finance', name: '财务', hint: '费用相关申请' },
  { key: 'general', name: '通用', hint: '其他事项' },
] as const;
export type ApprovalZone = (typeof APPROVAL_ZONES)[number]['key'];
export const APPROVAL_ZONE_KEYS = APPROVAL_ZONES.map((z) => z.key) as [ApprovalZone, ...ApprovalZone[]];
export const zoneName = (k: string) => APPROVAL_ZONES.find((z) => z.key === k)?.name ?? k;

/** 模板状态：草稿（创建人、被指定编辑人、管理员看得到）/ 已发布（全员可发起）/ 停用 / 已删除（不再显示） */
export type ApprovalTemplateStatus = 'draft' | 'published' | 'disabled' | 'deleted';
export const APPROVAL_TEMPLATE_STATUS_LABELS: Record<ApprovalTemplateStatus, string> = { draft: '草稿', published: '已发布', disabled: '停用', deleted: '已删除' };

/** 自建模板能用的字段类型（内置模板另有假种、班次、关联单等，与挂接点绑在一起） */
export const CUSTOM_FIELD_TYPES = ['text', 'textarea', 'number', 'money', 'date', 'datetime', 'select', 'attachments'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];
export const FIELD_TYPE_LABELS: Record<ApprovalFieldType, string> = {
  text: '单行文字',
  textarea: '多行文字',
  number: '数字',
  money: '金额',
  date: '日期',
  datetime: '日期时间',
  halfday: '日期 + 上午 / 下午',
  select: '下拉选项',
  attachments: '附件',
  leave_type: '假种',
  shift: '班次',
  ref: '关联单',
};

/** 审批节点的审批人怎么取 */
export type NodeApprover =
  /** 指定人员 */
  | { kind: 'staff'; staffId: number }
  /** 职位（职位字典，需求文档第七章）：本部门同职位的优先，其次全公司在职的第一位 */
  | { kind: 'job'; jobTitleId: number }
  /** 岗位（权限岗位，如「财务部负责人」）：在职的第一位 */
  | { kind: 'position'; position: string }
  /** 发起人自选：提交时在在职员工里选 */
  | { kind: 'self_select' }
  /** 本部门主管 / 上级部门主管 / 总经办 */
  | { kind: 'dept_head' }
  | { kind: 'parent_head' }
  | { kind: 'gmo' };
export type NodeApproverKind = NodeApprover['kind'];
export const NODE_APPROVER_LABELS: Record<NodeApproverKind, string> = {
  staff: '指定人员',
  job: '按职位',
  position: '按岗位',
  self_select: '发起人自选',
  dept_head: '本部门主管',
  parent_head: '上级部门主管',
  gmo: '总经办',
};

/** 条件：按表单里数字、金额（分）、下拉选项的取值；不满足的节点跳过（金额阈值触发不同审批人） */
export type NodeConditionOp = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'ne';
export const NODE_CONDITION_OP_LABELS: Record<NodeConditionOp, string> = { gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于', eq: '等于', ne: '不等于' };
export interface NodeCondition {
  field: string;
  op: NodeConditionOp;
  /** 数字、金额（金额按分）或选项文字 */
  value: number | string;
}
export interface ApprovalNode {
  /** 节点编号（模板里唯一，字母数字），发起人自选时按它对 */
  id: string;
  label: string;
  approver: NodeApprover;
  when?: NodeCondition | null;
}
/** 自建模板的抄送：指定人员 / 本部门主管 / 职位 / 岗位 */
export type CcSpec2 = { kind: 'staff'; staffId: number } | { kind: 'dept_head' } | { kind: 'job'; jobTitleId: number } | { kind: 'position'; position: string };

/** 条件满不满足（表单里没填的算不满足） */
export function nodeApplies(when: NodeCondition | null | undefined, form: ApprovalForm): boolean {
  if (!when) return true;
  const v = form[when.field];
  if (v === null || v === undefined) return false;
  if (typeof when.value === 'number') {
    if (typeof v !== 'number') return false;
    switch (when.op) {
      case 'gt':
        return v > when.value;
      case 'gte':
        return v >= when.value;
      case 'lt':
        return v < when.value;
      case 'lte':
        return v <= when.value;
      case 'eq':
        return v === when.value;
      case 'ne':
        return v !== when.value;
    }
  }
  if (when.op === 'eq') return v === when.value;
  if (when.op === 'ne') return v !== when.value;
  return false;
}

/** 模板的完整内容（新建、修改都传它；内置模板只认 description、levels / cc、状态等） */
export interface TemplateDraft {
  name: string;
  zone: ApprovalZone;
  icon: string;
  description: string;
  fields: ApprovalField[];
  flow: ApprovalNode[];
  cc: CcSpec2[];
  /** 可见部门（部门键），空 = 全员 */
  scope: string[];
  timeoutHours: number;
}

/** 后台看到的模板（含权限判定好的几项） */
export interface ManagedTemplate extends ApprovalTemplate {
  createdBy: number | null;
  createdByName: string | null;
  /** 新建时间；最近一次改动（新建、修改、发布、停用、改编辑人）的人与时间（版本日志，8.3.64 之前的内置模板没有） */
  createdAt: string | null;
  updatedByName: string | null;
  updatedAt: string | null;
  editors: { id: number; name: string }[];
  /** 当前的人能做什么 */
  can: { edit: boolean; editors: boolean; status: boolean; delete: boolean };
  /** 用过几次（有单据的不能删，只能停用） */
  usedCount: number;
}
export interface TemplateVersionItem {
  id: number;
  version: number;
  action: 'create' | 'edit' | 'publish' | 'disable' | 'enable' | 'delete' | 'editors';
  staffName: string;
  note: string;
  createdAt: string;
}
export const TEMPLATE_ACTION_LABELS: Record<TemplateVersionItem['action'], string> = {
  create: '新建',
  edit: '修改',
  publish: '发布',
  disable: '停用',
  enable: '重新发布',
  delete: '删除',
  editors: '改编辑人',
};
/**
 * 新建审批模板、员工信息导入覆盖没收到结果时按操作编号查回（8.3.64，Codex 安全审查 713ae22）：只认本人的；
 * done 已生效（id 是模板或导入批次）/ abandoned 已确认作废 / unknown 查不到（不能断定没生效，可以确认作废）
 */
export type OaOpState = { state: 'done'; id: number } | { state: 'abandoned' } | { state: 'unknown' };

/** 员工发起页看到的模板（按功能区分组；含「常用」） */
export interface LaunchTemplate extends ApprovalTemplate {
  favorite: boolean;
  /** 我用过几次（常用里没置顶时按它补） */
  usedByMe: number;
}

/** 字段键：字母开头，字母数字，最多 30 个 */
export const FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9]{0,29}$/;
export const NODE_ID_RE = /^[a-zA-Z0-9]{1,20}$/;
export const TEMPLATE_MAX_FIELDS = 30;
export const TEMPLATE_MAX_NODES = 10;

/** 核对自建模板（服务端保存前、页面上保存前用同一份）；返回第一处问题或 null */
export function checkTemplateDraft(d: TemplateDraft): string | null {
  if (!d.name.trim() || [...d.name.trim()].length > 20) return '模板名称要填，最多 20 个字';
  if (!APPROVAL_ZONE_KEYS.includes(d.zone)) return '请选所属功能区';
  if (!d.fields.length) return '至少要有一个表单字段';
  if (d.fields.length > TEMPLATE_MAX_FIELDS) return `表单字段最多 ${TEMPLATE_MAX_FIELDS} 个`;
  const keys = new Set<string>();
  for (const f of d.fields) {
    if (!FIELD_KEY_RE.test(f.key)) return `字段「${f.label || f.key}」的键要字母开头、只用字母数字`;
    if (keys.has(f.key)) return `字段键 ${f.key} 重复了`;
    keys.add(f.key);
    if (!f.label.trim() || [...f.label].length > 20) return '字段名称要填，最多 20 个字';
    if (!(CUSTOM_FIELD_TYPES as readonly string[]).includes(f.type)) return `字段「${f.label}」的类型自建模板用不了`;
    if (f.type === 'select' && (!f.options?.length || f.options.some((o) => !o.trim() || [...o].length > 30) || new Set(f.options).size !== f.options.length)) {
      return `下拉字段「${f.label}」要有不重复的选项（每个最多 30 个字）`;
    }
    if (f.min !== undefined && f.max !== undefined && f.min > f.max) return `字段「${f.label}」的最小值大于最大值`;
  }
  if (!d.flow.length) return '至少要有一个审批节点';
  if (d.flow.length > TEMPLATE_MAX_NODES) return `审批节点最多 ${TEMPLATE_MAX_NODES} 个`;
  const ids = new Set<string>();
  for (const n of d.flow) {
    if (!NODE_ID_RE.test(n.id) || ids.has(n.id)) return '审批节点的编号重复或不正确，请刷新后再改';
    ids.add(n.id);
    if (!n.label.trim() || [...n.label].length > 20) return '审批节点名称要填，最多 20 个字';
    if (n.when) {
      const f = d.fields.find((x) => x.key === n.when!.field);
      if (!f) return `节点「${n.label}」的条件字段不存在`;
      if (f.type === 'select') {
        if (typeof n.when.value !== 'string' || !(f.options ?? []).includes(n.when.value) || (n.when.op !== 'eq' && n.when.op !== 'ne')) return `节点「${n.label}」的条件要选「等于 / 不等于」某个选项`;
      } else if (f.type === 'number' || f.type === 'money') {
        if (typeof n.when.value !== 'number' || !Number.isInteger(n.when.value)) return `节点「${n.label}」的条件要填整数${f.type === 'money' ? '（金额按分）' : ''}`;
      } else return `节点「${n.label}」只能按数字、金额、下拉字段设条件`;
    }
  }
  if (d.cc.length > 10) return '抄送最多 10 个';
  if (d.description.length > 200) return '说明最多 200 个字';
  if (!Number.isInteger(d.timeoutHours) || d.timeoutHours < 1 || d.timeoutHours > 720) return '超时提醒要填 1–720 小时';
  return null;
}

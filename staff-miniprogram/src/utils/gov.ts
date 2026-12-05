// 业财法审批（员工小程序 1.5.0，店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）：
// 照网页 /oa/gov 员工用的那几样做（src/client/features/govflow/GovFlowPages.tsx、ExpensePages.tsx），接口与规则都在门店系统：
// 审批链怎么排、谁能看、谁能审、回避、退回驳回要写原因，都由门店系统定。这里是不依赖界面的部分：
// 几组文字（与门店系统 src/shared/govflow.ts 一样，tests/gov.test.ts 核对）、列表与详情怎么显示、发起表单的核对与提交内容。

import type { GfDocCard, GfDocDetail, GfFlag, GfNodeView } from '../../../src/shared/govflow';
import { centsOf, yuan } from './money';

export const STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  reviewing: '审核中',
  to_execute: '待执行',
  executing: '执行中',
  completed: '已完成',
  archived: '已归档',
  returned: '退回',
  rejected: '驳回',
  withdrawn: '撤回',
  special_backfill: '特批待补登',
  backfill_pending: '后补待完成',
};

export const DOC_TYPE_LABELS: Record<string, string> = {
  general: '通用事项',
  supplier_admission: '供应商入库',
  supplier_change: '供应商变更',
  sku_batch: 'SKU 提报',
  sku_price_change: 'SKU 协议价变更',
  petty_purchase: '零星采购',
  quota_adjust: '月度额度核定',
  contract: '合同',
  payment: '付款申请',
  expense: '报销',
  travel: '出差申请',
  entertain: '商务招待',
  seal_use: '用印证照',
  hr_batch: 'HR 付款批次',
};

/** 一般事项能勾的标记（与门店系统 GF_FLAGS 一样的先后） */
export const FLAGS: GfFlag[] = ['tender', 'single_source', 'new_supplier', 'core_category', 'price_abnormal', 'urgent', 'abnormal', 'major_risk', 'prepay', 'over_budget'];
export const FLAG_LABELS: Record<string, string> = {
  tender: '招标',
  single_source: '单一来源',
  new_supplier: '新供应商',
  core_category: '核心品类',
  price_abnormal: '价格异常',
  urgent: '紧急',
  abnormal: '异常',
  major_risk: '重大风险',
  prepay: '预付款',
  over_budget: '超预算',
};

/** 审批席位的名字：部门负责人、内部履约执行人，或角色的短名（与门店系统 GF_ROLE_SHORT 一样） */
export const SEAT_LABELS: Record<string, string> = {
  dept_head: '部门负责人',
  performer: '内部履约执行人',
  finance_reviewer: '财务审核人',
  finance_chief: '财总',
  cfo: 'CFO',
  legal: '法务',
  entity_head: 'CEO',
  chairman: '董事长',
  business_gm: '业态总经理',
  supply_chain_head: '供应链负责人',
  seal_keeper: '章证管理员',
  cashier: '出纳',
  internal_control: '内控',
  hr: '人力资源',
};
export const seatText = (seats: readonly string[]) => seats.map((s) => SEAT_LABELS[s] ?? s).join('、');

export const NODE_STATE_LABELS: Record<GfNodeView['state'], string> = { done: '已通过', current: '审批中', waiting: '等前一级', returned: '退回', rejected: '驳回', skipped: '跳过' };
export const ACTION_LABELS: Record<string, string> = { approve: '同意', return: '退回修改', reject: '驳回', skip: '自动跳过' };

/**
 * 小程序上能审的单据类型：要看附带明细才能审的（SKU 提报要逐个决定、付款与人事批量要出纳核对、合同要法务财务确认类型、
 * 零星采购的验收与发票、额度核定、供应商）请在电脑上的 WCP 后台处理
 */
export const MOBILE_ACT_TYPES = ['general', 'expense', 'travel', 'entertain', 'seal_use'];
export const canActOnMobile = (docType: string) => MOBILE_ACT_TYPES.indexOf(docType) >= 0;

export type GovBox = 'todo' | 'mine' | 'cc';
export const BOXES: { box: GovBox; label: string }[] = [
  { box: 'todo', label: '待我审批' },
  { box: 'mine', label: '我发起的' },
  { box: 'cc', label: '知会我的' },
];

export interface CardRow {
  id: number;
  title: string;
  sub: string;
  status: string;
  statusText: string;
  amount: string;
  overdue: boolean;
  canAct: boolean;
}

/** 列表的一行：标题；类型 · 现在到哪一级（我发起的）或谁发起的；金额；状态（超时标出来） */
export function cardRow(box: GovBox, d: GfDocCard): CardRow {
  const type = DOC_TYPE_LABELS[d.docType] ?? d.docType;
  const where = d.status === 'reviewing' && d.currentLabel ? `到「${d.currentLabel}」` : '';
  const who = box === 'mine' ? where : `${d.createdByName} 发起${where ? ` · ${where}` : ''}`;
  return {
    id: d.id,
    title: d.title,
    sub: [type, who].filter(Boolean).join(' · '),
    status: d.status,
    statusText: STATUS_LABELS[d.status] ?? d.status,
    amount: d.amountCents === null ? '' : `¥${yuan(d.amountCents)}`,
    overdue: d.overdue,
    canAct: d.canAct,
  };
}

/** 详情里各种单据要多写的几项（照网页：报销的发票号、关联出差、超期补报；出差的目的地与日子；招待的来宾与人数） */
export function payloadRows(d: Pick<GfDocDetail, 'docType' | 'payload'>): { label: string; text: string }[] {
  const p = d.payload as Record<string, unknown>;
  const rows: { label: string; text: string }[] = [];
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  if (d.docType === 'expense') {
    rows.push({ label: '发票号', text: str(p.invoiceNo) || '没有发票（要财总复核）' });
    if (typeof p.travelDocId === 'number') rows.push({ label: '关联出差', text: `出差申请 #${p.travelDocId}` });
    if (p.lateClaim === true) rows.push({ label: '提醒', text: '出差结束 5 个工作日以后才报销' });
  } else if (d.docType === 'travel') {
    if (str(p.destination)) rows.push({ label: '目的地', text: str(p.destination) });
    if (str(p.startDate)) rows.push({ label: '日子', text: `${str(p.startDate)} 至 ${str(p.endDate)}` });
    if (p.priorApplied === false) rows.push({ label: '提醒', text: '没有事先申请' });
    if (p.overStandard === true) rows.push({ label: '提醒', text: '超出差旅标准' });
    if (p.overBudget === true) rows.push({ label: '提醒', text: p.overBudgetMode === 'defer' ? '超部门预算，挪到下个月的额度' : '超部门预算，走特批' });
  } else if (d.docType === 'entertain') {
    if (str(p.guests)) rows.push({ label: '来宾', text: str(p.guests) });
    if (typeof p.people === 'number') rows.push({ label: '人数', text: `${p.people} 人` });
    if (p.priorApplied === false) rows.push({ label: '提醒', text: '没有事先申请' });
  } else if (d.docType === 'general' && p.contractLike === true) {
    rows.push({ label: '合同类', text: '是（自动加内部履约执行人）' });
  }
  return rows;
}

/** 审批链的一级：标签、状态、还要谁出结论或谁能审 */
export function nodeRow(n: GfNodeView): { level: number; label: string; state: string; stateText: string; who: string } {
  const who = n.state === 'current' ? (n.eligibleNames.length ? `能审：${n.eligibleNames.join('、')}` : n.waiting.length ? `还要：${n.waiting.join('、')}` : '') : '';
  return { level: n.level, label: n.label, state: n.state, stateText: NODE_STATE_LABELS[n.state] ?? n.state, who };
}

/** 退回、驳回至少写 2 个字的原因（门店系统 GF_REASON） */
export const REASON_MIN = 2;

// ── 发起 ──

export type NewType = 'general' | 'expense' | 'travel' | 'entertain';
export const NEW_TYPES: { type: NewType; label: string; hint: string }[] = [
  { type: 'expense', label: '报销', hint: '填发票号；出差的可以关联出差申请' },
  { type: 'travel', label: '出差申请', hint: '目的地、日子、预计花费' },
  { type: 'entertain', label: '商务招待', hint: '来宾、人数、预计花费' },
  { type: 'general', label: '通用事项', hint: '别的要审批的事（金额按不含税）' },
];

/** 报销、出差、招待的金额上限（分）；通用事项的上限 */
const DOC_MAX_CENTS = 10000000000;
const GENERAL_MAX_CENTS = 100000000000;

export interface NewForm {
  type: NewType;
  departmentId: number | null;
  title: string;
  amount: string;
  note: string;
  // 通用事项
  entityId: number | null;
  flags: GfFlag[];
  contractLike: boolean;
  performerId: number | null;
  // 报销
  invoiceNo: string;
  travelDocId: number | null;
  // 出差
  destination: string;
  startDate: string;
  endDate: string;
  priorApplied: boolean;
  overStandard: boolean;
  overBudgetMode: 'defer' | 'special' | null;
  // 招待
  guests: string;
  people: string;
}

export function emptyForm(type: NewType, today: string, departmentId: number | null): NewForm {
  return {
    type,
    departmentId,
    title: '',
    amount: '',
    note: '',
    entityId: null,
    flags: [],
    contractLike: false,
    performerId: null,
    invoiceNo: '',
    travelDocId: null,
    destination: '',
    startDate: today,
    endDate: today,
    priorApplied: true,
    overStandard: false,
    overBudgetMode: null,
    guests: '',
    people: '',
  };
}

/** 先在手机上核对（与门店系统同样的几条），通过了给接口与提交内容（不含操作编号） */
export function newBody(f: NewForm): { error: string } | { path: string; body: Record<string, unknown> } {
  if (!f.departmentId) return { error: '请选费用承担部门' };
  const title = f.title.trim();
  const minTitle = f.type === 'general' ? 1 : 2;
  if (title.length < minTitle) return { error: f.type === 'general' ? '请写事项名称' : '标题至少写 2 个字' };
  if (title.length > 100) return { error: '标题最多 100 个字' };
  const amountText = f.amount.trim();
  const cents = amountText ? centsOf(amountText) : null;
  if (amountText && cents === null) return { error: '金额写数字，最多两位小数' };
  if (f.type === 'general') {
    if (cents !== null && cents > GENERAL_MAX_CENTS) return { error: '金额太大' };
    if (f.note.trim().length > 1000) return { error: '说明最多 1000 个字' };
    if (f.contractLike && !f.performerId) return { error: '合同类事项要选内部履约执行人' };
    return {
      path: '/gf/docs',
      body: {
        docType: 'general',
        title,
        note: f.note.trim(),
        entityId: f.entityId,
        departmentId: f.departmentId,
        amountCents: cents,
        flags: f.flags,
        performerId: f.contractLike ? f.performerId : null,
        subjectStaffId: null,
        payload: { contractLike: f.contractLike },
      },
    };
  }
  if (cents === null || cents <= 0) return { error: '请写金额（元）' };
  if (cents > DOC_MAX_CENTS) return { error: '金额太大' };
  if (f.type === 'expense') {
    if (f.invoiceNo.trim().length > 40) return { error: '发票号最多 40 个字' };
    if (f.note.trim().length > 500) return { error: '说明最多 500 个字' };
    return { path: '/gf/expenses', body: { departmentId: f.departmentId, title, amountCents: cents, invoiceNo: f.invoiceNo.trim(), travelDocId: f.travelDocId, note: f.note.trim() } };
  }
  if (f.type === 'travel') {
    const destination = f.destination.trim();
    if (!destination) return { error: '请写目的地' };
    if (destination.length > 60) return { error: '目的地最多 60 个字' };
    if (!f.startDate || !f.endDate) return { error: '请选出差的日子' };
    if (f.endDate < f.startDate) return { error: '回来的日子不能早于出发的日子' };
    return {
      path: '/gf/travel',
      body: {
        departmentId: f.departmentId,
        title,
        destination,
        startDate: f.startDate,
        endDate: f.endDate,
        amountCents: cents,
        priorApplied: f.priorApplied,
        overStandard: f.overStandard,
        majorAbnormal: false,
        overBudgetMode: f.overBudgetMode,
      },
    };
  }
  const guests = f.guests.trim();
  if (!guests) return { error: '请写来宾' };
  if (guests.length > 200) return { error: '来宾最多 200 个字' };
  const people = Number(f.people.trim());
  if (!/^\d+$/.test(f.people.trim()) || people < 1 || people > 500) return { error: '人数写 1 到 500' };
  return { path: '/gf/entertain', body: { departmentId: f.departmentId, title, guests, people, amountCents: cents, priorApplied: f.priorApplied } };
}

/** 报销能关联的出差：我发起的、已经批了待执行的出差申请（与网页一样） */
export const travelOptions = (mine: readonly GfDocCard[]) => mine.filter((d) => d.docType === 'travel' && d.status === 'to_execute');

/** 选标记：点一下加上或去掉 */
export function toggleFlag(flags: readonly GfFlag[], f: GfFlag): GfFlag[] {
  return flags.indexOf(f) >= 0 ? flags.filter((x) => x !== f) : FLAGS.filter((x) => x === f || flags.indexOf(x) >= 0);
}

// OA 办公（docs/OA.md）：前后端共用的类型与规则。OA-01 组织架构与员工档案。

import type { FaceEnrollQuality, FaceLiveness, FaceRules } from './oa-face';
import type { OrgDepartment, PositionDepartment, PositionKey } from './positions';

export type EmploymentStatus = 'active' | 'left';
export const EMPLOYMENT_STATUS_LABELS: Record<EmploymentStatus, string> = { active: '在职', left: '离职' };

/** 工号：字母、数字、- 与 _，1–20 位；全店唯一 */
export const EMP_NO_PATTERN = /^[A-Za-z0-9_-]{1,20}$/;
/** 手机号：11 位、1 开头（在职员工之间不重复） */
export const PHONE_PATTERN = /^1[0-9]{10}$/;

/**
 * 部门（组织架构树的一个节点）。key 是岗位体系的 15 个部门（OrgDepartment），或后台新建的部门（WCP RD-04，
 * 不挂岗位；key 由服务端生成，同样是小写字母）
 */
export interface OrgDepartmentNode {
  key: string;
  name: string;
  parentKey: string | null;
  /** 后台指定的主管（可空） */
  headStaffId: number | null;
  /** 实际生效的主管：指定了用指定的（在职才算），没指定取本部门在职负责人里最早建的一位（OA3）；带工号（WCP RD-04） */
  head: { id: number; name: string; empNo: string | null; designated: boolean } | null;
  /** 岗位体系里的部门（下设岗位，不能删）；后台新建的是 false */
  builtin: boolean;
  /** 在职人数（按岗位所在的部门） */
  memberCount: number;
  /** 版本：改上级、主管时带上，别人先改过就不能覆盖 */
  version: number;
}

/** 员工档案（与账号一对一；没建过档案的员工各项为空、算在职） */
export interface EmployeeProfile {
  staffId: number;
  username: string;
  name: string;
  position: PositionKey | null;
  /** 岗位所在的部门（写在代码里的，或组织架构里新建的） */
  department: PositionDepartment | null;
  /** 账号是否启用（离职后停用） */
  active: boolean;
  empNo: string | null;
  phone: string | null;
  hireDate: string | null;
  leaveDate: string | null;
  status: EmploymentStatus;
  /** 档案的版本（没建过档案时是 0）：改档案时带上，别人先改过就不能覆盖 */
  version: number;
  /** 职位（职位字典，8.3.64）与职级 */
  jobTitleId: number | null;
  jobTitleName: string | null;
  grade: string | null;
}

export interface OrgOverview {
  departments: OrgDepartmentNode[];
  employees: EmployeeProfile[];
}

/** 部门名称：1–40 个字（与库里的约束一致），同名（去掉首尾空白、不分大小写）不允许 */
export const ORG_DEPT_NAME_MAX = 40;

/** 选主管的候选人（WCP RD-04：全公司按姓名 / 工号 / 账号搜，Q2 默认不限本部门） */
export interface OrgStaffHit {
  staffId: number;
  name: string;
  username: string;
  empNo: string | null;
  departmentName: string | null;
  positionTitle: string | null;
}

/** 部门树上的一个部门（只有名字与上下级；WCP RD-03 员工账号的部门筛选、RD-04 选上级部门用） */
export interface OrgDepartmentBrief {
  key: string;
  name: string;
  parentKey: string | null;
}

/** 按上下级排成一列（先序：父部门后面紧跟它的子部门），带层级深度；没有上级或上级不在名单里的当根 */
export function flattenOrgTree<T extends OrgDepartmentBrief>(depts: readonly T[]): { dept: T; depth: number }[] {
  const keys = new Set(depts.map((d) => d.key));
  const children = new Map<string | null, T[]>();
  for (const d of depts) {
    const p = d.parentKey && keys.has(d.parentKey) && d.parentKey !== d.key ? d.parentKey : null;
    children.set(p, [...(children.get(p) ?? []), d]);
  }
  const out: { dept: T; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const d of children.get(parent) ?? []) {
      if (seen.has(d.key)) continue;
      seen.add(d.key);
      out.push({ dept: d, depth });
      walk(d.key, depth + 1);
    }
  };
  walk(null, 0);
  // 绕成环的（正常不会有）接在最后，不丢
  for (const d of depts) if (!seen.has(d.key)) out.push({ dept: d, depth: 0 });
  return out;
}

/** 调整层级的草稿（店主 2026-12-07）：部门按先序排成一列、各写上级；同级之间的先后就是在这一列里的先后 */
export interface OrgLayoutItem {
  key: string;
  parentKey: string | null;
}

export function orgLayoutOf(depts: readonly OrgDepartmentBrief[]): OrgLayoutItem[] {
  return flattenOrgTree(depts).map(({ dept }) => ({ key: dept.key, parentKey: dept.parentKey }));
}

/** 这个部门连同下面各级（整组） */
function subtreeKeys(items: readonly OrgLayoutItem[], key: string): Set<string> {
  const out = new Set([key]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const i of items) {
      if (i.parentKey && out.has(i.parentKey) && !out.has(i.key)) {
        out.add(i.key);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * 整组移动一个部门（它下面的部门跟着走），返回新的草稿；做不了返回原因。
 * up / down：和上一个 / 下一个同级部门换位置；outdent：升到上级的上级（排在原上级后面）；indent：放进上面那个同级部门（排在它的最后）；
 * into：移到某个部门下面（排在最后）。公司在最上面不动；岗位体系的部门要有上级（服务端照样核对）
 */
export function moveOrgDept(items: readonly OrgLayoutItem[], key: string, how: 'up' | 'down' | 'outdent' | 'indent' | { into: string }): OrgLayoutItem[] | string {
  const me = items.find((i) => i.key === key);
  if (!me) return '部门不存在';
  if (key === 'company') return '公司在最上面，不能移动';
  const group = subtreeKeys(items, key);
  const siblings = items.filter((i) => i.parentKey === me.parentKey && i.key !== key);
  const sibIndex = (k: string) => items.findIndex((i) => i.key === k);
  /** 把整组从列表里拿出来，放到 after 这一组的后面（after 为空 = 放在 parent 的最后一个子部门后面） */
  const place = (parentKey: string | null, after: string | null, toFront = false): OrgLayoutItem[] => {
    const block = items.filter((i) => group.has(i.key)).map((i) => (i.key === key ? { ...i, parentKey } : i));
    const rest = items.filter((i) => !group.has(i.key));
    let at: number;
    if (toFront && after) at = rest.findIndex((i) => i.key === after);
    else if (after) {
      const tail = subtreeKeys(rest, after);
      at = Math.max(...rest.map((i, n) => (tail.has(i.key) ? n : -1))) + 1;
    } else {
      const parentGroup = parentKey ? subtreeKeys(rest, parentKey) : new Set(rest.map((i) => i.key));
      at = parentKey ? Math.max(...rest.map((i, n) => (parentGroup.has(i.key) ? n : -1))) + 1 : rest.length;
    }
    return [...rest.slice(0, at), ...block, ...rest.slice(at)];
  };
  if (how === 'up' || how === 'down') {
    const mine = sibIndex(key);
    const before = siblings.filter((s) => sibIndex(s.key) < mine);
    const after = siblings.filter((s) => sibIndex(s.key) > mine);
    if (how === 'up') {
      const prev = before.at(-1);
      return prev ? place(me.parentKey, prev.key, true) : '已经是这一层的第一个';
    }
    const next = after[0];
    return next ? place(me.parentKey, next.key) : '已经是这一层的最后一个';
  }
  if (how === 'outdent') {
    if (!me.parentKey) return '已经在最上层';
    const parent = items.find((i) => i.key === me.parentKey);
    const grand = parent?.parentKey ?? null;
    if (!grand) return '公司在最上面，部门不能升到和公司同一层';
    return place(grand, me.parentKey);
  }
  if (how === 'indent') {
    const mine = sibIndex(key);
    const prev = siblings.filter((s) => sibIndex(s.key) < mine).at(-1);
    return prev ? place(prev.key, null) : '上面没有同级部门，放不进去';
  }
  if (group.has(how.into)) return '不能移到自己或自己下面的部门里';
  if (!items.some((i) => i.key === how.into)) return '部门不存在';
  return place(how.into, null);
}

/** 部门所属：岗位键的前半段（president → 公司，gmo → 总经办，`前厅部.负责人` → front） */
export function departmentOfPosition(position: PositionKey | null | undefined): PositionDepartment | null {
  if (!position) return null;
  if (position === 'president') return 'company';
  if (position === 'gmo') return 'gmo';
  return position.split('.')[0] as PositionDepartment;
}

/** 改上级部门会不会绕成环：从新的上级一路往上，碰到自己就是环 */
export function wouldCycle(parents: ReadonlyMap<string, string | null>, key: string, newParent: string | null): boolean {
  let cur = newParent;
  const seen = new Set<string>();
  while (cur) {
    if (cur === key) return true;
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = parents.get(cur) ?? null;
  }
  return false;
}

// ───────────── OA-02 账号与批量开通（docs/OA.md 第 5 节） ─────────────

/** 批量开通表格的列（第 2 行是表头；第 1 行是标题） */
/** 8.2.41 起去掉「登录名」：登录账号就是手机号（旧模板留着这一列的，空着或写手机号都行） */
export const STAFF_IMPORT_COLUMNS = ['姓名', '手机号', '工号', '部门', '岗位', '入职日期'] as const;
export const STAFF_IMPORT_REQUIRED = ['姓名', '手机号', '部门'] as const;
/** 一次最多开多少个账号 */
export const STAFF_IMPORT_MAX_ROWS = 200;

/** 预览里的一行 */
export interface StaffImportRow {
  /** 文件里的行号（表头是第 2 行） */
  row: number;
  name: string;
  phone: string;
  empNo: string | null;
  department: PositionDepartment | null;
  position: PositionKey | null;
  hireDate: string | null;
  /** 登录账号：就是手机号（8.2.41） */
  username: string;
  /** 这一行要先改的地方；空的就能开 */
  issues: string[];
}

export interface StaffImportPreview {
  fileName: string;
  rows: StaffImportRow[];
  /** 有问题的行数：不为 0 时整批不能开 */
  issueCount: number;
}

/** 开好的账号；临时密码只在第一次开通的回答里有（原样重提、查回时是 null，到「员工账号」里重置） */
export interface StaffImportAccount {
  staffId: number;
  username: string;
  name: string;
  position: PositionKey;
  temporaryPassword: string | null;
}

export interface StaffImportResult {
  import: { id: number; fileName: string; createdAt: string; count: number };
  accounts: StaffImportAccount[];
  /** 这个操作编号之前已经开过：这次没有再开，临时密码不再给 */
  replayed: boolean;
}

// ───────────── OA-03 站内通知与附件（docs/OA.md 第 6 节） ─────────────

export const NOTIFICATION_KINDS = [
  'attendance_exception',
  'makeup_result',
  'approval_todo',
  'approval_urge',
  'approval_result',
  'schedule_change',
  'payslip',
  'im_message',
  'announcement',
  'system',
  'daily_sensitive',
  'cs_review',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  attendance_exception: '打卡异常',
  makeup_result: '补卡结果',
  approval_todo: '审批待办',
  approval_urge: '催办',
  approval_result: '审批结果',
  schedule_change: '排班变更',
  payslip: '工资条',
  im_message: '新消息',
  announcement: '公告',
  system: '系统',
  // 8.3.51（店主 2026-12-04 CQ8）：每天给总裁、总经办、店主发上一个营业日的敏感操作汇总（modules/daily-sensitive-notice.ts）
  daily_sensitive: '敏感操作日报',
  // 差评评查（店主 2026-12-09 KF2、KF8）：客服部登记、转发、评查更新时强制抄送部门负责人；部门回复整改时告诉登记的人
  cs_review: '差评抄送',
};

export interface OaNotification {
  id: number;
  kind: NotificationKind;
  title: string;
  body: string;
  /** 点开去哪一页（站内路径） */
  link: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationPage {
  items: OaNotification[];
  /** 还有更早的：下一页从这个编号往前取 */
  nextBefore: number | null;
  unread: number;
}

/** 附件单个上限 10MB；缩略图上限 200KB（浏览器生成，长边 320 像素的 JPEG） */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_THUMB_MAX_BYTES = 200 * 1024;

export interface OaAttachment {
  id: number;
  fileName: string;
  mime: string;
  sizeBytes: number;
  isImage: boolean;
  hasThumb: boolean;
  url: string;
  thumbUrl: string | null;
}

// ───────────────────────── OA-04 考勤组、班次、打卡点（docs/OA.md 第 7 节） ─────────────────────────

/** 班次打卡窗口的默认值（OA9）：上班卡可提前 120 分钟、迟到弹性 0、上班窗口在上班后再开 60 分钟、下班窗口在下班前 60 分钟开始、下班卡可延后 120 分钟 */
export const SHIFT_WINDOW_DEFAULTS = { inAdvanceMinutes: 120, lateGraceMinutes: 0, inAfterMinutes: 60, outBeforeMinutes: 60, outDelayMinutes: 120 } as const;
export const OA_SHIFT_NAME_MAX = 20;
export const OA_LOCATION_RADIUS_DEFAULT = 300;

export interface OaShiftTimes {
  /** 当天第几分钟（0–1439）；下班不晚于上班 = 跨天班 */
  startMinute: number;
  endMinute: number;
  restStartMinute: number | null;
  restEndMinute: number | null;
  inAdvanceMinutes: number;
  lateGraceMinutes: number;
  inAfterMinutes: number;
  outBeforeMinutes: number;
  outDelayMinutes: number;
}
export interface OaShift extends OaShiftTimes {
  id: number;
  name: string;
  active: boolean;
  version: number;
}

/** 班次长多少分钟（跨天班照样是正数） */
export const shiftLength = (s: Pick<OaShiftTimes, 'startMinute' | 'endMinute'>) => (s.endMinute - s.startMinute + 1440) % 1440;

/**
 * 班次的时间与打卡窗口说得通吗（服务端、页面共用）：
 * 休息段在班次里面；迟到弹性不超过上班窗口；同一班次的上班窗口在下班窗口之前结束（不然一次打卡分不清上下班）；
 * 连着两天上同一个班，前一天的下班窗口不能伸进第二天的上班窗口。说不通时返回原因
 */
export function shiftProblem(s: OaShiftTimes): string | null {
  const len = shiftLength(s);
  if (len === 0) return '上班和下班不能是同一个时间';
  if ((s.restStartMinute === null) !== (s.restEndMinute === null)) return '休息段要同时填开始和结束';
  if (s.restStartMinute !== null && s.restEndMinute !== null) {
    const rs = (s.restStartMinute - s.startMinute + 1440) % 1440;
    const re = (s.restEndMinute - s.startMinute + 1440) % 1440;
    if (!(rs > 0 && rs < re && re < len)) return '休息段要在上班与下班之间';
  }
  if (s.lateGraceMinutes > s.inAfterMinutes) return '迟到弹性不能比上班窗口在上班后开的时间还长';
  if (s.inAfterMinutes >= len - s.outBeforeMinutes) return '上班窗口要在下班窗口开始之前结束：把「上班后再开」或「下班前开始」改短';
  if (len + s.outDelayMinutes + s.inAdvanceMinutes > 1440) return '下班卡可延后与上班卡可提前加起来太长：连着两天上这个班时两个窗口会重叠';
  return null;
}

export interface OaLocation {
  id: number;
  name: string;
  address: string;
  lat: number;
  lng: number;
  radiusM: number;
  active: boolean;
  version: number;
}

export interface OaAttendanceGroup {
  id: number;
  name: string;
  gpsRequired: boolean;
  faceRequired: boolean;
  active: boolean;
  version: number;
  locationIds: number[];
  memberIds: number[];
}

export interface AttendanceEmployee {
  staffId: number;
  name: string;
  position: PositionKey | null;
  groupId: number | null;
}

export interface AttendanceSetup {
  shifts: OaShift[];
  locations: OaLocation[];
  groups: OaAttendanceGroup[];
  /** 本店在职员工与所在考勤组（没进组的 groupId 为 null） */
  employees: AttendanceEmployee[];
}

/** 保存以后的回答：最新的设置；新建的另给建的是哪一行（结果待确认查回用；replayed = 同一编号原样重提，之前已经建好） */
export interface AttendanceSetupSaved extends AttendanceSetup {
  created: { kind: 'shift' | 'location' | 'group'; id: number; replayed: boolean } | null;
}

// ───────────────────────── OA-05 排班（docs/OA.md 第 8 节） ─────────────────────────

/** 一次最多看几天（一周一屏，月历六周）；最远排到今天之后多少天 */
export const SCHEDULE_MAX_DAYS = 42;
export const SCHEDULE_AHEAD_DAYS = 92;
/** 一格最多几个班次（连班） */
export const SCHEDULE_MAX_SHIFTS_PER_DAY = 4;
/** 一次保存最多几格（页面按员工分批，一个人一周的格子总在同一批里） */
export const SCHEDULE_SAVE_MAX_CELLS = 500;

/**
 * 批量排班（店主 2026-11-24《考勤排班功能优化需求说明》第 2、3 条）：勾几位员工、勾几天，一键套同一个班次。
 * 一次最多这么多天、这么多人、这么多格；先预览（只读）再保存。
 */
export const SCHEDULE_BATCH_MAX_DAYS = 62;
export const SCHEDULE_BATCH_MAX_STAFF = 200;
export const SCHEDULE_BATCH_MAX_CELLS = 3000;
/** 批量排班里跳过的格子为什么跳过 */
export const SCHEDULE_SKIP_REASONS = ['leave', 'past', 'too_far', 'punched', 'exists'] as const;
export type ScheduleSkipReason = (typeof SCHEDULE_SKIP_REASONS)[number];
export const SCHEDULE_SKIP_LABELS: Record<ScheduleSkipReason, string> = {
  leave: '请假',
  past: '已经过了',
  too_far: '超过最远可排的日子',
  punched: '原来那班已经打过卡',
  exists: '已有别的排班（没选覆盖）',
};
/** 批量排班的预览 / 保存结果：员工数 × 天数，要写几格、其中覆盖几格、已经是这个班的几格、跳过的格子（原因） */
export interface ScheduleBatchResult {
  /** 预览的版本：保存时原样带回，预览以后排班有变化就拒绝（SCHEDULE_CHANGED） */
  revision: string;
  staff: number;
  days: number;
  total: number;
  /** 要写（新排的 + 覆盖的） */
  write: number;
  /** 其中原来有别的排班、要换成这个班的 */
  overwrite: number;
  /** 已经是这个班，不用动 */
  same: number;
  skipped: { staffId: number; name: string; date: string; reason: ScheduleSkipReason }[];
  /** 保存时才有：实际改了几格 */
  changed?: number;
  saved?: { id: number };
}

/** 排班的一格：员工 × 业务日期；shiftIds 空 = 休息（没排） */
export interface ScheduleCell {
  staffId: number;
  date: string;
  shiftIds: number[];
  /** 标了「连班」：与前后相邻的班次打卡窗口可以首尾相接 */
  consecutive: boolean;
  /** 员工办公 v1.1 第 2 批（EO5）：这一格有未发布的改动（草稿、待删或连班待生效） */
  unpublished?: boolean;
}

/** 一次排班发布记录 */
export interface SchedulePublishRecord {
  id: number;
  groupId: number;
  fromDate: string;
  toDate: string;
  staffCount: number;
  cellCount: number;
  publishedBy: number;
  publishedByName: string;
  createdAt: string;
}

/** 发布排班的结果（saved.id 是发布批次，没有待发布改动时为考勤组） */
export interface SchedulePublishResult {
  publish: SchedulePublishRecord | null;
  staffCount: number;
  cellCount: number;
  replayed: boolean;
  saved: { id: number };
}

export interface ScheduleWeekMember {
  staffId: number;
  name: string;
  position: PositionKey | null;
  editable: boolean;
  publishable: boolean;
}

export interface ScheduleWeek {
  /** 能看的考勤组（人事为本店全部启用的；部门经理与被授权人是有可见员工的） */
  groups: { id: number; name: string }[];
  group: { id: number; name: string } | null;
  from: string;
  to: string;
  /** 今天（业务日期）：之前的日子不能改、不能发 */
  today: string;
  /** 能不能改（至少能编排一位可见员工） */
  editable: boolean;
  /** 能不能发布（至少能发布一位可见员工） */
  publishable: boolean;
  /** 当前展示日期段（今天起）里，我有权限查看的未发布格子数 */
  unpublishedCount: number;
  /** 今天起整个排班范围里（不只这一段）这个考勤组我能看的未发布格子数；「发布排班」一次发今天到 publishTo（8.3.69） */
  unpublishedTotal: number;
  publishTo: string;
  /** 本考勤组最近几次发布记录 */
  recentPublishes: SchedulePublishRecord[];
  members: ScheduleWeekMember[];
  /** 本店的班次（启用的，加上这段时间里排着的停用班次） */
  shifts: OaShift[];
  cells: ScheduleCell[];
}

// ───────────────────────── 排班授权（员工办公 v1.1 第 2 批，需求文档 5.2） ─────────────────────────

/** 可授出的排班权限点（不含授权权——不可转授） */
export const SCHEDULE_GRANT_PERMS = ['view', 'edit', 'publish'] as const;
export type ScheduleGrantPerm = (typeof SCHEDULE_GRANT_PERMS)[number];
export const SCHEDULE_GRANT_PERM_LABELS: Record<ScheduleGrantPerm, string> = {
  view: '查看排班',
  edit: '编排排班',
  publish: '发布排班',
};

/** 排班授权范围 */
export const SCHEDULE_SCOPE_TYPES = ['group', 'dept', 'dept_tree', 'staff', 'all_company'] as const;
export type ScheduleScopeType = (typeof SCHEDULE_SCOPE_TYPES)[number];
export const SCHEDULE_SCOPE_LABELS: Record<ScheduleScopeType, string> = {
  group: '指定考勤组',
  dept: '指定部门',
  dept_tree: '部门及下级部门',
  staff: '指定员工',
  all_company: '全公司',
};

/** 排班授权有效期默认 1 年、最长 2 年；备注上限 200 字 */
export const SCHEDULE_GRANT_DEFAULT_DAYS = 365;
export const SCHEDULE_GRANT_MAX_DAYS = 730;
export const SCHEDULE_GRANT_NOTE_MAX = 200;

export type ScheduleGrantStatus = 'active' | 'pending' | 'expired' | 'transferred' | 'revoked';
export const SCHEDULE_GRANT_STATUS_LABELS: Record<ScheduleGrantStatus, string> = {
  active: '生效中',
  pending: '未生效',
  expired: '已过期',
  transferred: '调岗失效',
  revoked: '已撤销',
};

export interface ScheduleGrant {
  id: number;
  grantorStaffId: number;
  grantorName: string;
  granteeStaffId: number;
  granteeName: string;
  granteePosition: PositionKey;
  granteeCurrentPosition: PositionKey | null;
  permissions: ScheduleGrantPerm[];
  scopeType: ScheduleScopeType;
  scopeGroupId: number | null;
  scopeGroupName: string | null;
  scopeDeptKey: PositionDepartment | null;
  scopeDeptName: string | null;
  scopeStaffIds: number[] | null;
  scopeStaffNames: string[];
  scopeCapDepts: PositionDepartment[] | null;
  validFrom: string;
  validTo: string;
  note: string;
  status: ScheduleGrantStatus;
  createdAt: string;
  revokedAt: string | null;
  revokedByName: string | null;
  revokeReason: string | null;
  canRevoke: boolean;
}

export interface ScheduleAccessSummary {
  canView: boolean;
  canEdit: boolean;
  canPublish: boolean;
  canGrant: boolean;
  builtInRole: 'hr' | 'dept_head' | 'none';
  builtInDepts: PositionDepartment[] | null;
}

export interface ScheduleGrantPage {
  today: string;
  access: ScheduleAccessSummary;
  grants: ScheduleGrant[];
  candidates: { staffId: number; name: string; position: PositionKey; department: PositionDepartment | null }[];
  groups: { id: number; name: string }[];
  departments: { key: PositionDepartment; name: string }[];
}

export interface ScheduleGrantSaved {
  grant: ScheduleGrant;
  replayed: boolean;
}

export interface MyScheduleItem {
  shiftId: number;
  name: string;
  startMinute: number;
  endMinute: number;
  inAdvanceMinutes: number;
  consecutive: boolean;
}
/**
 * 员工「我的排班」每一天的状态（店主 2026-11-24《考勤排班功能优化需求说明》第 4 条）：用不同的底色区分，配图例。
 * 请假（审批通过的请假覆盖到这一天，半天也算）＞ 缺勤（这一天有一班结算成旷工）＞ 上班（有排班）＞ 休息（没排班）。只是显示，不改考勤计算。
 */
export const MY_DAY_STATUSES = ['work', 'rest', 'leave', 'absent'] as const;
export type MyDayStatus = (typeof MY_DAY_STATUSES)[number];
export const MY_DAY_STATUS_LABELS: Record<MyDayStatus, string> = { work: '上班', rest: '休息', leave: '请假', absent: '缺勤' };
/** 「我的排班」页的「班次信息」（WCP RD-06）：这家门店现在启用的全部班次，只读，取自后台「考勤设置 → 班次」 */
export interface MyShiftInfo {
  id: number;
  name: string;
  /** 当天第几分钟；下班不晚于上班 = 跨天班 */
  startMinute: number;
  endMinute: number;
  restStartMinute: number | null;
  restEndMinute: number | null;
}

export interface MySchedule {
  month: string;
  today: string;
  /** status：这一天的状态；leavePart：请假是整天还是上午 / 下午 */
  days: { date: string; items: MyScheduleItem[]; status: MyDayStatus; leavePart?: 'full' | 'am' | 'pm' }[];
  /** 下个月 1 号：00:00 上班的在这个月最后一天写「今晚 24:00 上班」 */
  following: { date: string; items: MyScheduleItem[] };
}
/** 排班保存的结果（saved.id 是考勤组；结果待确认查回用） */
export interface ScheduleSaved {
  changed: number;
  saved: { id: number };
}

const DAY_MS = 86_400_000;
/**
 * 一条排班的打卡时段（从上班卡最早能打到下班卡最晚能打），按「1970-01-01 起第几分钟」算，跨天、跨月都能直接比；
 * 同一人两条排班的时段重叠就分不清一次打卡算哪一条（OA-06），除非标了连班
 */
export function scheduleSpan(date: string, s: Pick<OaShiftTimes, 'startMinute' | 'endMinute' | 'inAdvanceMinutes' | 'outDelayMinutes'>): { from: number; to: number } {
  const day = Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
  const start = day * 1440 + s.startMinute;
  return { from: start - s.inAdvanceMinutes, to: start + shiftLength(s) + s.outDelayMinutes };
}

// ───────────────────────── OA-06 打卡（docs/OA.md 第 9 节） ─────────────────────────

/** in / out：某条排班的上班 / 下班卡；outside：上班中途（在打卡时段里、不在两个窗口里）；rest：不在任何排班的打卡时段里 */
export const PUNCH_KINDS = ['in', 'out', 'outside', 'rest'] as const;
export type PunchKind = (typeof PUNCH_KINDS)[number];
export const PUNCH_KIND_LABELS: Record<PunchKind, string> = { in: '上班卡', out: '下班卡', outside: '窗口外', rest: '休息日打卡' };
/** 同一坐标（约 1 米内）这么多秒内有别人也打了卡：标「同坐标多人」告警 */
export const PUNCH_SHARED_SECONDS = 60;
export const OUTWORK_REASON_MAX = 200;

/** 「1970-01-01 起第几分钟」（门店所在地的钟点，与 scheduleSpan 一致）↔ 日期与钟点 */
export const epochMinuteOf = (date: string, minute: number) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS) * 1440 + minute;
export const dateOfEpochMinute = (m: number) => new Date(Math.floor(m / 1440) * DAY_MS).toISOString().slice(0, 10);
export const minuteOfEpochMinute = (m: number) => ((m % 1440) + 1440) % 1440;

/** 一条排班的两个打卡窗口（都按「1970-01-01 起第几分钟」）：上班窗口 inFrom–inTo，lateAfter 之后打的算迟到；下班窗口 outFrom–outTo，end 之前打的算早退 */
export interface PunchWindows {
  start: number;
  end: number;
  inFrom: number;
  inTo: number;
  lateAfter: number;
  outFrom: number;
  outTo: number;
}
export function punchWindows(
  date: string,
  s: Pick<OaShiftTimes, 'startMinute' | 'endMinute' | 'inAdvanceMinutes' | 'lateGraceMinutes' | 'inAfterMinutes' | 'outBeforeMinutes' | 'outDelayMinutes'>,
): PunchWindows {
  const start = epochMinuteOf(date, s.startMinute);
  const end = start + shiftLength(s);
  return {
    start,
    end,
    inFrom: start - s.inAdvanceMinutes,
    inTo: start + s.inAfterMinutes,
    lateAfter: start + s.lateGraceMinutes,
    outFrom: end - s.outBeforeMinutes,
    outTo: end + s.outDelayMinutes,
  };
}

/** 参与匹配的一条排班：窗口与已经打过的卡 */
export interface PunchSlot {
  date: string;
  shiftId: number;
  windows: PunchWindows;
  hasIn: boolean;
  hasOut: boolean;
}
export type PunchMatch = { kind: 'in' | 'out'; slot: PunchSlot; lateMinutes: number; earlyMinutes: number } | { kind: 'outside'; slot: PunchSlot } | { kind: 'rest' };

/**
 * 一次打卡归到哪一条排班（8.3.69，店主 2026-12-05「支持任意时间段打卡」）：
 *   · 落在某条排班的打卡时段里（上班可提前 ～ 下班可延后，跨天班的下班卡也落在这里）→ 那一条；几条都落在里面（连班交接）→ 离它最近的那一条，
 *     一样近（正好在交接时刻）先给还没打齐的那一条（连班交接打两次：第一次算前一班下班，第二次算后一班上班）。
 *   · 都不在打卡时段里 → 同一天（门店所在地的自然日）的排班里离它最近的那一条（来得特别早、走得特别晚也算这一天的卡）。
 *   · 这一天没有排班 → null（休息日打卡，只留明细）。
 */
export function pickPunchSlot<T extends { date: string; windows: PunchWindows }>(t: number, slots: readonly T[], done: (s: T) => boolean = () => false): T | null {
  const dist = (s: T) => (t < s.windows.start ? s.windows.start - t : t > s.windows.end ? t - s.windows.end : 0);
  const spans = slots.filter((s) => t >= s.windows.inFrom && t <= s.windows.outTo);
  const sameDay = slots.filter((s) => {
    const d0 = epochMinuteOf(s.date, 0);
    return t >= d0 && t < d0 + 1440;
  });
  const pool = spans.length ? spans : sameDay;
  if (!pool.length) return null;
  // 一样近（连班交接时刻）：先给还没打齐的那一条，都打齐了给前一条（下班卡取最后一次，等于更新下班时间）
  return pool.reduce((best, s) => (dist(s) < dist(best) || (dist(s) === dist(best) && done(best) && !done(s)) ? s : best));
}

/**
 * 一次打卡算哪一条排班的哪张卡（8.3.69 改，店主 2026-12-05）：任意时间都能打，不再按窗口拦。
 *   · 归到哪一条排班见 pickPunchSlot；这一条还没有上班卡 → 这次是上班卡；已经有了 → 下班卡（之后再打会更新下班卡，有效卡取最后一次）。
 *   · 上班卡过了「上班时间 + 迟到弹性」算迟到（分钟从上班时间算起）；下班卡早于下班时间算早退（分钟算到下班时间）。只打了一次的结算时记缺下班卡。
 *   · 这一天没有排班 → rest（休息日打卡，只留明细）。
 * 以前（8.3.63 及以前）按窗口判断、窗口外记 outside；旧的明细照旧显示。
 */
export function matchPunch(t: number, slots: readonly PunchSlot[], opts: { asOut?: boolean } = {}): PunchMatch {
  const slot = pickPunchSlot(t, slots, (x) => x.hasIn && x.hasOut);
  if (!slot) return { kind: 'rest' };
  const w = slot.windows;
  // AT6（店主 2026-12-06）：还没有上班卡、已到下班打卡时段，员工说「上班卡忘打了」→ 这次记下班卡（上班卡之后补）
  const kind = slot.hasIn || (opts.asOut && forgotInAsk(t, slot)) ? 'out' : 'in';
  return {
    kind,
    slot,
    lateMinutes: kind === 'in' && t > w.lateAfter ? t - w.start : 0,
    earlyMinutes: kind === 'out' && t < w.end ? w.end - t : 0,
  };
}

/**
 * AT6（店主 2026-12-06）：这一班还没有上班卡、现在已到下班打卡时段（下班打卡开始时间 outFrom 起）——
 * 打卡先问「上班卡忘打了，这次打下班卡」还是「我现在才来上班」（照 AT2 记迟到的上班卡）
 */
export function forgotInAsk(t: number, slot: { hasIn: boolean; windows: Pick<PunchWindows, 'outFrom'> }): boolean {
  return !slot.hasIn && t >= slot.windows.outFrom;
}

/** 两点间的距离（米，球面近似，打卡点几百米的半径足够准） */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

/** 一条打卡明细 */
export interface OaPunch {
  id: number;
  punchedAt: string;
  /** 门店所在地的日期与钟点（HH:MM） */
  localDate: string;
  localTime: string;
  kind: PunchKind;
  businessDate: string;
  shiftId: number | null;
  shiftName: string | null;
  lateMinutes: number;
  earlyMinutes: number;
  locationName: string | null;
  distanceM: number | null;
  accuracyM: number | null;
  locationOk: boolean;
  outwork: boolean;
  outworkReason: string | null;
  photo: OaAttachment | null;
  sharedLocation: boolean;
  /** 人脸（OA-07）：pass 通过、pending 待人工核对、mismatch 对不上（试运行照常打卡）；不要人脸的组为 null */
  faceResult: FaceResult | null;
  facePhoto: OaAttachment | null;
  /** 人脸 2.0：与本人录入特征的相似度（0–1）、动作活体结果；没比对、旧数据为 null */
  faceScore: number | null;
  faceLiveness: FaceLiveness | null;
  /** OA-13：补卡审批通过时写的卡（时间记班次的上 / 下班时间） */
  makeup: boolean;
}
/** 打卡页上的一条排班：窗口与有效卡（上班卡第一次、下班卡最后一次） */
export interface PunchSlotView {
  date: string;
  shiftId: number;
  name: string;
  startMinute: number;
  endMinute: number;
  windows: PunchWindows;
  in: OaPunch | null;
  out: OaPunch | null;
  /** 8.3.69：审批通过的上午假、整天假、出差免了上班卡：这一天打的都算下班卡 */
  inCovered?: boolean;
}
export interface PunchGroupInfo {
  id: number;
  name: string;
  gpsRequired: boolean;
  faceRequired: boolean;
  locations: { id: number; name: string; lat: number; lng: number; radiusM: number }[];
}

/** 打卡卡片「下一张该打的卡」（员工办公 v1.1 第 2 批，docs/OA_MOBILE.md） */
export type NextPunchAction = 'in' | 'out' | 'wait' | 'done' | 'rest' | 'no_group';
export interface NextPunchHint {
  action: NextPunchAction;
  label: string;
  detail: string;
  shiftId: number | null;
  shiftName: string | null;
  businessDate: string | null;
  windowFrom: number | null;
  windowTo: number | null;
  inWindow: boolean;
  /** 考勤组需要定位时，在打卡围栏外允许改走外勤打卡 */
  outworkAllowed: boolean;
  /**
   * AT6（店主 2026-12-06）：这一班还没有上班卡、已到下班打卡时段：打卡前先问「上班卡忘打了，这次打下班卡」（打卡带 `as: 'out'`）
   * 还是「我现在才来上班」（照常打，记迟到的上班卡）。action 仍是 'in'
   */
  askForgotIn?: boolean;
}

const hhmm = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const shiftClockRange = (s: Pick<PunchSlotView, 'startMinute' | 'endMinute'>) => `${hhmm(s.startMinute)}–${s.endMinute <= s.startMinute ? '次日 ' : ''}${hhmm(s.endMinute)}`;

/**
 * 结合当前时刻与已发布排班，计算打卡卡片与打卡页「下一张该打什么卡」：
 * 与 matchPunch 同口径（连班交接先提示还没打的那张卡，同一时刻下班卡优先于上班卡），不按自然日硬猜。
 */
export function nextPunchHint(now: number, _today: string, slots: readonly PunchSlotView[], group: PunchGroupInfo | null): NextPunchHint {
  if (!group) {
    return {
      action: 'no_group',
      label: '未入考勤组',
      detail: '还没加入考勤组，打卡前请找人力行政部',
      shiftId: null,
      shiftName: null,
      businessDate: null,
      windowFrom: null,
      windowTo: null,
      inWindow: false,
      outworkAllowed: false,
    };
  }
  const outworkAllowed = group.gpsRequired;
  // 与 matchPunch 同口径（8.3.69 任意时间可打）：归到哪一条排班，没有上班卡就打上班卡，有了就打下班卡（再打更新下班卡）
  const s = pickPunchSlot(now, slots, (x) => (!!x.in || !!x.inCovered) && !!x.out);
  if (s) {
    const w = s.windows;
    const base = { shiftId: s.shiftId, shiftName: s.name, businessDate: s.date, windowFrom: null, windowTo: null, inWindow: true, outworkAllowed };
    if (!s.in && !s.inCovered) {
      if (forgotInAsk(now, { hasIn: false, windows: w })) {
        return { ...base, action: 'in', label: '打卡', detail: `${s.name} ${shiftClockRange(s)} · 还没打上班卡，已到下班打卡时段：上班卡忘打了可以先打下班卡、之后补上班卡`, askForgotIn: true };
      }
      const late = now > w.lateAfter ? '（已过上班时间，将记迟到）' : '';
      return { ...base, action: 'in', label: '打上班卡', detail: `${s.name} ${shiftClockRange(s)}${late}` };
    }
    const early = now < w.end ? '（未到下班时间，将记早退）' : '';
    if (s.out) return { ...base, action: 'out', label: '更新下班卡', detail: `${s.name} 已在 ${s.out.localTime} 打过下班卡，再打会更新成这一次${early}` };
    return { ...base, action: 'out', label: '打下班卡', detail: `${s.name} ${shiftClockRange(s)}${s.in ? ` · 上班卡 ${s.in.localTime}` : ' · 上班这一头已请假或出差'}${early}` };
  }
  // 这一刻归不到任何一条排班：说一下下一班（夜班前一晚还没到「上班可提前」的时候，现在打算休息日打卡）
  const next = slots.filter((x) => x.windows.start > now).sort((a, b) => a.windows.start - b.windows.start)[0];
  return {
    action: 'rest',
    label: '今日休息',
    detail: next ? `下一班 ${next.date.slice(5)} ${next.name} ${shiftClockRange(next)}，上班前 ${next.windows.start - next.windows.inFrom} 分钟起打的算这一班` : '今天没有已发布的排班',
    shiftId: null,
    shiftName: null,
    businessDate: null,
    windowFrom: null,
    windowTo: null,
    inWindow: false,
    outworkAllowed,
  };
}

/** 员工打卡页：现在（门店所在地，第几分钟）、考勤组与打卡点、前后几天的排班、今天的明细与下一张该打的卡 */
export interface PunchToday {
  now: number;
  today: string;
  group: PunchGroupInfo | null;
  /** 本人的人脸录入状态（考勤组要人脸时，已通过才能打卡） */
  face: FaceStatus;
  /** 人脸 2.0：本人选了不用人脸（不同意或撤回）：要人脸的考勤组打卡改拍一张自拍、由人事核对 */
  faceOptedOut?: boolean;
  slots: PunchSlotView[];
  punches: OaPunch[];
  nextPunch: NextPunchHint;
}
export interface PunchResult {
  punch: OaPunch;
  /** 这一张卡所在那一格的有效卡（上班卡第一次、下班卡最后一次）；窗口外、休息日打卡为 null */
  effective: OaPunch | null;
  replayed: boolean;
}
/** 后台「打卡记录」的一行 */
export interface PunchRecord extends OaPunch {
  staffId: number;
  staffName: string;
  deviceInfo: string;
  ip: string;
  /** 这一张是不是所在那一格的有效卡 */
  effective: boolean;
}
export interface PunchDay {
  date: string;
  groups: { id: number; name: string }[];
  groupId: number | null;
  records: PunchRecord[];
}

// ───────────────────────── OA-07 人脸录入与审核（docs/OA.md 第 10 节） ─────────────────────────

/** 一份录入要几张照片（正面、稍向左、稍向右） */
export const FACE_PHOTO_COUNT = 3;
export const FACE_PHOTO_LABELS = ['正面', '稍向左', '稍向右'] as const;
export const FACE_NOTE_MAX = 200;
export type FaceEnrollmentStatus = 'pending' | 'approved' | 'rejected' | 'revoked' | 'replaced';
export const FACE_STATUS_LABELS: Record<FaceEnrollmentStatus, string> = { pending: '待审核', approved: '已通过', rejected: '被退回', revoked: '已停用', replaced: '已换新' };
/** pass 通过；pending 待人工核对（比对服务不可用、旧录入、选了不用人脸）；mismatch 对不上（人脸 2.0 试运行期间照常打卡、记下来） */
export type FaceResult = 'pass' | 'pending' | 'mismatch';
export const FACE_RESULT_LABELS: Record<FaceResult, string> = { pass: '人脸通过', pending: '人脸待人工核对', mismatch: '人脸对不上' };
/** 本人人脸：none 没录（或都停用了）；有已通过的就能打卡 */
export type FaceStatus = 'none' | 'pending' | 'approved' | 'rejected';

export interface FaceEnrollment {
  id: number;
  staffId: number;
  staffName: string;
  status: FaceEnrollmentStatus;
  submittedAt: string;
  reviewedAt: string | null;
  reviewerName: string | null;
  reviewNote: string | null;
  photos: OaAttachment[];
  /** 人脸 2.0 的流程录的（有同意、质量检查、特征）；旧的只给人看，打卡记待人工核对 */
  v2: boolean;
  /** 三张的质量与两两相似度（人脸 2.0；旧的、比对服务不可用时为空） */
  quality: FaceEnrollQuality | null;
}
/** 员工「人脸录入」页：已通过的那份、最近提交的那份（可能就是同一份） */
export interface MyFace {
  status: FaceStatus;
  approved: FaceEnrollment | null;
  latest: FaceEnrollment | null;
}
export interface FaceEnrollmentPage {
  items: FaceEnrollment[];
  /** 还有更早的：下一页带 before = 这个 id */
  nextBefore: number | null;
}
export interface FaceReviewSaved {
  enrollment: FaceEnrollment;
  replayed: boolean;
}
/** 人脸审核一次最多批量处理几份（店主 2026-12-08：批量通过、批量退回） */
export const FACE_BATCH_MAX = 200;
/** 两两相似度低于这个、或者有一张质量不合格、旧流程录的、录入时没量质量的：批量时要先看照片，不进「全选」 */
export const FACE_SIMILARITY_HINT = 0.6;
/** 批量审核的结果：done 是这次改了状态的几份；skipped 是没动的（已经被处理过、不在这家门店），原样重提时为空 */
export interface FaceReviewBatchSaved {
  done: number;
  reviewed: { id: number; staffName: string }[];
  skipped: { id: number; staffName: string | null; reason: string }[];
  replayed: boolean;
}
/** 一份录入批量审核时要不要先看照片、为什么（没问题返回 null） */
export function faceReviewFlag(e: Pick<FaceEnrollment, 'v2' | 'quality'>): string | null {
  if (!e.v2) return '旧流程录的，没有人脸特征';
  if (!e.quality) return '录入时没量质量';
  const bad = e.quality.photos.findIndex((p) => !p.ok);
  if (bad >= 0) return `${FACE_PHOTO_LABELS[bad] ?? '有一张'}照片${e.quality.photos[bad]!.issues.join('、') || '质量不合格'}`;
  const sim = e.quality.minPairSimilarity;
  if (sim === null || sim === undefined) return '没算出三张的相似度';
  if (sim < FACE_SIMILARITY_HINT) return `三张两两相似度只有 ${sim.toFixed(2)}`;
  return null;
}
export interface FaceEnrollSaved {
  enrollment: FaceEnrollment;
  replayed: boolean;
}
/**
 * 人脸比对服务的状态（人脸 2.0：自己服务器跑模型，FV1）：mock 开发、测试的模拟；local 本机模型（用到才加载、闲置放掉）；
 * unconfigured 没配 FACE_DATA_KEY 或模型文件缺了——刷脸照常打卡、记待人工核对
 */
export type FaceServiceMode = 'mock' | 'unconfigured' | 'local';
export interface FaceServiceStatus {
  mode: FaceServiceMode;
  provider: string | null;
  fallbackPolicy: 'manual_review';
  note: string;
  /** 模型进程：idle 没加载、loading、ready 加载着、missing 模型文件缺了、mock */
  engine: { state: 'idle' | 'loading' | 'ready' | 'missing' | 'mock'; lastLoadMs: number | null; idleMinutes: number; lastError: string | null } | null;
  rules: FaceRules;
}

// ───────────────────────── OA-08 考勤结算（docs/OA.md 第 11 节） ─────────────────────────

export type AttendanceStatus = 'normal' | 'abnormal' | 'absent' | 'leave' | 'trip';
export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = { normal: '正常', abnormal: '异常', absent: '旷工', leave: '请假', trip: '出差' };
/** 算不算异常（请假、出差不算） */
export const isAttendanceAbnormal = (s: AttendanceStatus) => s === 'abnormal' || s === 'absent';
/** 结果的徽标颜色 */
export const attendanceTone = (s: AttendanceStatus) => (s === 'normal' ? 'pine' : s === 'absent' ? 'clay' : s === 'abnormal' ? 'ember' : 'lake');
/** OA-13：审批对这一班的覆盖（请假整天 / 上午 / 下午、出差） */
export type AttendanceCover = 'leave' | 'leave_am' | 'leave_pm' | 'trip';
export const ATTENDANCE_COVER_LABELS: Record<AttendanceCover, string> = { leave: '请假', leave_am: '请假（上午）', leave_pm: '请假（下午）', trip: '出差' };

/** 一条排班的结算结果 */
export interface AttendanceDailyRow {
  id: number;
  staffId: number;
  staffName: string;
  businessDate: string;
  shiftId: number;
  shiftName: string;
  startMinute: number;
  endMinute: number;
  status: AttendanceStatus;
  lateMinutes: number;
  earlyMinutes: number;
  missingIn: boolean;
  missingOut: boolean;
  /** 有效卡的打卡时间（门店所在地，可能是前一天 / 第二天）：日期 + HH:MM */
  inAt: { date: string; time: string } | null;
  outAt: { date: string; time: string } | null;
  outwork: boolean;
  outworkCounted: boolean;
  facePending: boolean;
  /** OA-13：审批覆盖（请假、出差）与那张单 */
  cover: AttendanceCover | null;
  coverApprovalId: number | null;
  settledAt: string;
  /**
   * AT5（店主 2026-12-06）：这一班的上班卡都打在下班打卡时段里（下班打卡开始时间起，忘打上班卡、下班时连打两次的第一次）——
   * 结算看着是「迟到 N 分钟」，其实还能补上班卡（与补卡单核对同一口径），页面给「补上班卡」。服务端总会给；可选是为了旧的调用方不用跟着改
   */
  inCardInOutWindow?: boolean;
}
/** 一条结果的异常写成几个短语（迟到 5 分钟、缺下班卡……）；正常为空 */
export function attendanceIssues(r: Pick<AttendanceDailyRow, 'status' | 'lateMinutes' | 'earlyMinutes' | 'missingIn' | 'missingOut'>): string[] {
  if (r.status === 'absent') return ['旷工'];
  if (r.status === 'leave' || r.status === 'trip') return [];
  const out: string[] = [];
  if (r.missingIn) out.push('缺上班卡');
  if (r.lateMinutes) out.push(`迟到 ${r.lateMinutes} 分钟`);
  if (r.missingOut) out.push('缺下班卡');
  if (r.earlyMinutes) out.push(`早退 ${r.earlyMinutes} 分钟`);
  return out;
}
/**
 * 异常分颜色（8.3.69，店主 2026-12-05「迟到、早退、缺打卡等情况，注意用不同颜色区分」）：
 * 正常 绿（pine）/ 迟到 黄（yuzu）/ 早退 橙（ember）/ 缺卡、旷工 红（clay）/ 休息日打卡 灰（neutral）。
 */
export type AttendanceTagTone = 'pine' | 'yuzu' | 'ember' | 'clay' | 'neutral';
export function attendanceIssueTags(r: Pick<AttendanceDailyRow, 'status' | 'lateMinutes' | 'earlyMinutes' | 'missingIn' | 'missingOut'>): { text: string; tone: AttendanceTagTone }[] {
  if (r.status === 'absent') return [{ text: '旷工', tone: 'clay' }];
  if (r.status === 'leave' || r.status === 'trip') return [];
  const out: { text: string; tone: AttendanceTagTone }[] = [];
  if (r.missingIn) out.push({ text: '缺上班卡', tone: 'clay' });
  if (r.lateMinutes) out.push({ text: `迟到 ${r.lateMinutes} 分钟`, tone: 'yuzu' });
  if (r.missingOut) out.push({ text: '缺下班卡', tone: 'clay' });
  if (r.earlyMinutes) out.push({ text: `早退 ${r.earlyMinutes} 分钟`, tone: 'ember' });
  return out;
}
/** 一次打卡的结果与颜色：上班卡 正常 / 迟到，下班卡 正常 / 早退，休息日打卡 */
export function punchTag(p: Pick<OaPunch, 'kind' | 'lateMinutes' | 'earlyMinutes'>): { text: string; tone: AttendanceTagTone } {
  if (p.kind === 'in') return p.lateMinutes ? { text: `迟到 ${p.lateMinutes} 分钟`, tone: 'yuzu' } : { text: '正常上班', tone: 'pine' };
  if (p.kind === 'out') return p.earlyMinutes ? { text: `早退 ${p.earlyMinutes} 分钟`, tone: 'ember' } : { text: '正常下班', tone: 'pine' };
  if (p.kind === 'rest') return { text: '休息日打卡', tone: 'neutral' };
  return { text: '窗口外', tone: 'neutral' };
}
/** 后台「考勤结果」 */
export interface AttendanceDay {
  date: string;
  groups: { id: number; name: string }[];
  rows: AttendanceDailyRow[];
  editable: boolean;
}
/** 员工「我的考勤」：本人一个月 */
/** 补卡最多补几天以前的（与服务端审批提交校验同一口径） */
export const MAKEUP_BACK_DAYS = 30;

/** 本月审批中的补卡单（用于在「我的考勤」异常行提示审批中并直达详情） */
export interface MyAttendancePendingMakeup {
  date: string;
  shiftId: number;
  kind: 'in' | 'out';
  approvalId: number;
}

export interface MyAttendance {
  month: string;
  /** 门店所在地的今天（用于判断异常行是否仍在补卡期限内） */
  today: string;
  rows: AttendanceDailyRow[];
  /** OA-09：本人这个月的汇总 */
  summary: AttendanceMonthStats;
  /** 本月审批中的补卡单 */
  pendingMakeups: MyAttendancePendingMakeup[];
}

// ───────────────────────── OA-09 考勤月报与假期余额（docs/OA.md 第 12 节） ─────────────────────────

/** 一个人一个月的考勤汇总（按已结算的每日结果） */
export interface AttendanceMonthStats {
  /** 应出勤：有排班（已结算）的天数 */
  scheduledDays: number;
  /** 实际出勤：至少一班打了卡的天数（外勤被定为不算出勤的那一班不算） */
  attendedDays: number;
  lateCount: number;
  lateMinutes: number;
  earlyCount: number;
  earlyMinutes: number;
  /** 缺卡：缺上班卡、缺下班卡各算一次（旷工的不重复算） */
  missingCount: number;
  absentCount: number;
  outworkCount: number;
  /** OA-13：出差天数（结果为出差的日子） */
  tripDays: number;
  /** OA-13：请假（半天，按考勤覆盖这个月的合计） */
  leaveHalves: number;
  /** OA-13：通过的加班单（按开始时间所在的月份），分钟 */
  overtimeWorkdayMinutes: number;
  overtimeRestMinutes: number;
  overtimeHolidayMinutes: number;
}
export const EMPTY_MONTH_STATS: AttendanceMonthStats = {
  scheduledDays: 0,
  attendedDays: 0,
  lateCount: 0,
  lateMinutes: 0,
  earlyCount: 0,
  earlyMinutes: 0,
  missingCount: 0,
  absentCount: 0,
  outworkCount: 0,
  tripDays: 0,
  leaveHalves: 0,
  overtimeWorkdayMinutes: 0,
  overtimeRestMinutes: 0,
  overtimeHolidayMinutes: 0,
};
const hoursText = (minutes: number) => Math.round((minutes / 60) * 10) / 10;
/** 月报的列（表格与导出共用） */
export const MONTH_STAT_COLUMNS: { key: keyof AttendanceMonthStats; label: string; value?: (v: number) => number }[] = [
  { key: 'scheduledDays', label: '应出勤天数' },
  { key: 'attendedDays', label: '实际出勤天数' },
  { key: 'lateCount', label: '迟到次数' },
  { key: 'lateMinutes', label: '迟到分钟' },
  { key: 'earlyCount', label: '早退次数' },
  { key: 'earlyMinutes', label: '早退分钟' },
  { key: 'missingCount', label: '缺卡次数' },
  { key: 'absentCount', label: '旷工次数' },
  { key: 'outworkCount', label: '外勤次数' },
  { key: 'tripDays', label: '出差天数' },
  { key: 'leaveHalves', label: '请假天数', value: (v) => v / 2 },
  { key: 'overtimeWorkdayMinutes', label: '工作日加班（小时）', value: hoursText },
  { key: 'overtimeRestMinutes', label: '休息日加班（小时）', value: hoursText },
  { key: 'overtimeHolidayMinutes', label: '节假日加班（小时）', value: hoursText },
];
/** 一格的显示值 */
export const monthStatValue = (c: (typeof MONTH_STAT_COLUMNS)[number], s: AttendanceMonthStats) => (c.value ? c.value(s[c.key]) : s[c.key]);
/** 请假明细（按假种）：「年假 1.5 天、病假 1 天」 */
export const leaveDetailText = (leave: readonly { name: string; halves: number }[]) => leave.map((l) => `${l.name} ${l.halves / 2} 天`).join('、');
export interface AttendanceMonthRow extends AttendanceMonthStats {
  staffId: number;
  staffName: string;
  employeeNo: string | null;
  department: string;
  /** OA-13：请假明细（按假种，半天） */
  leave: { name: string; halves: number }[];
}
/** 后台「考勤月报」 */
export interface AttendanceMonth {
  month: string;
  /** 能筛的部门（人事全部，部门负责人只有本部门） */
  departments: { key: string; name: string }[];
  rows: AttendanceMonthRow[];
}

// ───────────────────────── OA-13 考勤与审批联动（docs/OA.md 第 16 节） ─────────────────────────

/** 节假日表：holiday 节假日 / workday 调休上班 */
export type HolidayKind = 'holiday' | 'workday';
export const HOLIDAY_KIND_LABELS: Record<HolidayKind, string> = { holiday: '节假日', workday: '调休上班' };
export const HOLIDAY_NAME_MAX = 20;
export interface HolidayDay {
  day: string;
  kind: HolidayKind;
  name: string;
}
/** 一年的节假日表（version 0 = 还没保存过） */
export interface HolidayYear {
  year: number;
  version: number;
  days: HolidayDay[];
  updatedByName: string | null;
  updatedAt: string | null;
}
/** 加班单的加班类型（OA-11 模板里的选项） */
export const OVERTIME_KINDS = { workday: '工作日', rest: '休息日', holiday: '节假日' } as const;

/** 年假按工龄分档：满 years 年给 days 天 */
export interface LeaveTier {
  years: number;
  days: number;
}
export interface LeaveType {
  id: number;
  name: string;
  paid: boolean;
  proofRequired: boolean;
  hasBalance: boolean;
  /** 有的才按工龄自动发放（年假） */
  annualTiers: LeaveTier[] | null;
  active: boolean;
  sort: number;
  version: number;
}
export const LEAVE_NAME_MAX = 20;
export const LEAVE_REASON_MAX = 200;
/** 一次调整最多加减多少天 */
export const LEAVE_ADJUST_MAX_DAYS = 365;
export type LeaveEntryKind = 'grant' | 'adjust' | 'use' | 'restore';
export const LEAVE_ENTRY_LABELS: Record<LeaveEntryKind, string> = { grant: '按规则发放', adjust: '人事调整', use: '请假扣减', restore: '撤销退回' };

/** 余额单位半天：显示成「2.5 天」 */
export function halvesText(halves: number): string {
  return `${halves / 2} 天`;
}
/** 到 onDate 满几年（入职那天起算，没到周年的不算） */
export function yearsOfService(hireDate: string, onDate: string): number {
  if (onDate < hireDate) return 0;
  const y = Number(onDate.slice(0, 4)) - Number(hireDate.slice(0, 4));
  return onDate.slice(5) >= hireDate.slice(5) ? y : y - 1;
}
/** 按工龄分档给几天（满的最高一档；一档都不满给 0） */
export function annualDays(tiers: readonly LeaveTier[], years: number): number {
  let days = 0;
  for (const t of [...tiers].sort((a, b) => a.years - b.years)) if (years >= t.years) days = t.days;
  return days;
}

export interface LeaveBalance {
  leaveTypeId: number;
  name: string;
  /** 发放（含调整）合计，半天 */
  grantedHalves: number;
  usedHalves: number;
}
export interface LeaveEntry {
  id: number;
  leaveTypeId: number;
  leaveTypeName: string;
  kind: LeaveEntryKind;
  halves: number;
  reason: string;
  createdByName: string | null;
  createdAt: string;
}
/** 后台「假种与余额」：某一年本店员工的余额 */
export interface LeaveYear {
  year: number;
  types: LeaveType[];
  staff: { staffId: number; staffName: string; employeeNo: string | null; hireDate: string | null; balances: LeaveBalance[] }[];
}
/** 员工「假期余额」 */
export interface MyLeave {
  year: number;
  types: LeaveType[];
  balances: LeaveBalance[];
  entries: LeaveEntry[];
}
export interface LeaveAdjustSaved {
  balance: LeaveBalance;
  /** 那一条调整明细（操作编号查回用） */
  entryId: number;
  replayed: boolean;
}
export interface LeaveTypeSaved {
  types: LeaveType[];
  id: number;
  replayed: boolean;
}

// ───────────── 员工办公 v1.1 第 5 批：公司公告（docs/OA_MOBILE.md） ─────────────

export type AnnouncementScope = 'all' | 'dept';
export type AnnouncementStatus = 'published' | 'recalled';

export const ANNOUNCEMENT_TITLE_MAX = 80;
export const ANNOUNCEMENT_BODY_MAX = 5000;
export const ANNOUNCEMENT_ATTACHMENTS_MAX = 9;

export interface OaAnnouncement {
  id: number;
  title: string;
  body: string;
  scope: AnnouncementScope;
  targetDepts: OrgDepartment[];
  pinned: boolean;
  status: AnnouncementStatus;
  publishedById: number;
  publishedByName: string;
  publishedAt: string;
  recalledByName: string | null;
  recalledAt: string | null;
  recallReason: string;
  version: number;
  attachments: OaAttachment[];
  /** 员工端：当前账号何时读过（未读为 null） */
  readAt: string | null;
  /** 管理端：已读人数与目标范围总人数 */
  readCount?: number;
  targetCount?: number;
}

export interface OaAnnouncementList {
  items: OaAnnouncement[];
  unreadCount: number;
}

export interface OaAnnouncementSaved {
  announcement: OaAnnouncement;
  replayed: boolean;
}

export interface OaAnnouncementReader {
  staffId: number;
  name: string;
  department: string | null;
  readAt: string;
}

export interface OaAnnouncementReaders {
  readers: OaAnnouncementReader[];
  targetCount: number;
}

// 钟房（S6 第二步，v0.7.1）：上牌与轮钟队列、派钟、上钟 / 下钟计时、加钟、退钟，以及技师提成规则。
// 规则按汤泉、足浴行业常见做法先定默认值（标「待确认」），店主在后台「技师」里改：
//   · 轮钟按上牌先后排队，派轮钟时技师的牌排到所有待钟技师之后（「上钟后牌退到最后」）；
//   · 点钟下钟后排到队尾（8.1.38，原来默认不动牌）；加钟记在原钟单上、排位不动；被客人退钟回原位，连续被退 3 次排到队尾；休息回岗排到队尾；
//   · 轮钟不派给排在第一位的技师时要写原因（记进钟房日志）；
//   · 加钟由原技师继续，记为点钟（客人选了继续让这位技师做）；
//   · 提成按项目售价的比例（默认 40%），点钟每钟另加 ¥10；可以按项目改成每钟固定金额（按价格档）。

import { PRICE_TIERS, type PriceTier } from './catalog';
import type { CallType, Technician, TechnicianBookingHint, TechnicianRules } from './technicians';
import { normalizeQuery } from './pinyin-initials';
import { matchesTechnician, servesCategory, type AnnouncerClaim, type ClockCall, type LeaveType, type TechShift } from './technician-admin';

export interface ClockroomRules {
  /** 轮钟什么时候排到队尾：派钟时（默认）/ 下钟后 */
  afterRotation: 'dispatch' | 'finish';
  /**
   * 点钟之后的位置：下钟后排到队尾（默认，8.1.38 店主 2026-11-25「客人指定挑选的技师下钟后直接排至队列末尾」）/ 不动牌 /
   * 轮到时在上点钟就排到队尾 / 派点钟时就排到队尾。加钟（技师给自己的客人扩钟）记在原钟单上，不算新的点钟，排位不动。
   * 12.08（店主「取消点钟」只取消奖励与排位特殊规则，TK9）：多一项「与轮钟相同」（rotation），点钟按轮钟的时机排到队尾，新默认值
   */
  afterDesignated: 'rotation' | 'finish' | 'keep' | 'passed' | 'end';
  /** 被客人退钟、取消派钟后回到原来的位置（默认是） */
  rejectKeepsPlace: boolean;
  /** 连续被退钟几次排到队尾（默认 3，0 为不排） */
  rejectEndAfter: number;
  /** 休息、离岗后回牌排到队尾（默认是） */
  backToEnd: boolean;
  /** 轮钟不派给排在第一位的技师时必须写原因（默认是） */
  skipNeedsReason: boolean;
  /** 项目没有填时长时一钟按多少分钟（默认 60） */
  defaultMinutes: number;
  /** 快到钟提前几分钟提醒（默认 5） */
  remindMinutes: number;
  /** 加钟记为点钟（12.08 起默认否：加钟不是点钟，TK9） */
  extensionAsDesignated: boolean;
  /** 上钟后多少分钟内可以换项目（8.2.2，默认 15；还没上钟的随时可以换） */
  changeItemMinutes: number;
  /** 长假休完自动上牌、排到队尾（8.2.2，默认是；休假单上也可以单独关） */
  leaveAutoReturn: boolean;
  /** 叫号到房（服务准备）超过几分钟算超时（技师 12.02，默认 5）：从派钟（叫号）起，到到房核对通过或上钟为止 */
  callLateMinutes: number;
  /** 超过计划下钟几分钟还没下钟算下钟超时（技师 12.02，默认 10） */
  overrunMinutes: number;
  /** 泡池派钟先进「准备中」（12.08 第 2 批，默认是）：不计时，确认到岗才上钟；关掉照旧派了就上钟 */
  prepEnabled: boolean;
  /** 准备期默认几分钟（默认 10）；项目设了准备分钟的按项目，男宾区、女宾区单独设了的按区域 */
  prepMinutes: number;
  /** 男宾区的准备分钟（空 = 按门店默认） */
  prepMaleMinutes: number | null;
  /** 女宾区的准备分钟（空 = 按门店默认） */
  prepFemaleMinutes: number | null;
  /** 过了准备截止还没确认到岗：只提醒（再叫一次号）/ 提醒并标迟到（默认，TK12）/ 自动上钟 */
  prepOverdue: PrepOverdue;
}

export const PREP_OVERDUE = ['remind', 'late', 'start'] as const;
export type PrepOverdue = (typeof PREP_OVERDUE)[number];
/** 后台选项上的叫法（短，手机上一排放得下；做法写在那一行的说明里） */
export const PREP_OVERDUE_LABELS: Record<PrepOverdue, string> = {
  remind: '只提醒',
  late: '提醒并标迟到',
  start: '自动上钟',
};
/** 准备分钟最多 60 */
export const MAX_PREP_MINUTES = 60;

/** 这一钟的准备分钟：项目设的 → 区域设的 → 门店默认 */
export const prepMinutesFor = (r: Pick<ClockroomRules, 'prepMinutes' | 'prepMaleMinutes' | 'prepFemaleMinutes'>, itemPrep: number | null | undefined, zone: 'male' | 'female') =>
  itemPrep ?? (zone === 'male' ? r.prepMaleMinutes : r.prepFemaleMinutes) ?? r.prepMinutes;

export const DEFAULT_CLOCKROOM_RULES: ClockroomRules = {
  afterRotation: 'dispatch',
  afterDesignated: 'rotation',
  rejectKeepsPlace: true,
  rejectEndAfter: 3,
  backToEnd: true,
  skipNeedsReason: true,
  defaultMinutes: 60,
  remindMinutes: 5,
  extensionAsDesignated: false,
  changeItemMinutes: 15,
  leaveAutoReturn: true,
  callLateMinutes: 5,
  overrunMinutes: 10,
  prepEnabled: true,
  prepMinutes: 10,
  prepMaleMinutes: null,
  prepFemaleMinutes: null,
  prepOverdue: 'late',
};

/** 点钟按哪个时机排到队尾：「与轮钟相同」跟着轮钟的设置（12.08） */
export const designatedToEndAt = (r: Pick<ClockroomRules, 'afterRotation' | 'afterDesignated'>): 'dispatch' | 'finish' | null =>
  r.afterDesignated === 'rotation' ? r.afterRotation : r.afterDesignated === 'end' ? 'dispatch' : r.afterDesignated === 'finish' ? 'finish' : null;

export const AFTER_ROTATION_LABELS: Record<ClockroomRules['afterRotation'], string> = {
  dispatch: '派钟时排到队尾（上钟后牌退到最后）',
  finish: '下钟后排到队尾',
};
export const AFTER_DESIGNATED_LABELS: Record<ClockroomRules['afterDesignated'], string> = {
  rotation: '与轮钟相同（点钟不另排）',
  finish: '点钟下钟后排到队尾（不保留原位）',
  keep: '点钟不动牌（回来仍在原位）',
  passed: '点钟期间轮到了就排到队尾',
  end: '派点钟时就排到队尾',
};

/** 技师当天的状态：在岗（上牌）/ 休息 / 未上牌 / 休假（8.0.8，只管当天）。停牌另记在技师上（跨天，见 Technician.suspendedAt） */
export const TECH_STATES = ['on', 'rest', 'off', 'leave'] as const;
export type TechState = (typeof TECH_STATES)[number];

export const EVENT_KINDS = [
  'sign_in',
  'rest',
  'back',
  'sign_out',
  'to_end',
  'dispatch',
  'skip',
  'start',
  'extend',
  'finish',
  'cancel',
  'reject',
  'queue',
  'room',
  'leave',
  'suspend',
  'resume',
  'transfer',
  'change',
  'roll',
  'call',
] as const;
export type ClockEventKind = (typeof EVENT_KINDS)[number];
export const EVENT_KIND_LABELS: Record<ClockEventKind, string> = {
  sign_in: '上牌',
  rest: '暂离',
  back: '回牌',
  sign_out: '下牌',
  to_end: '排到队尾',
  dispatch: '派钟',
  skip: '跳过',
  start: '上钟',
  extend: '加钟',
  finish: '下钟',
  cancel: '取消派钟',
  reject: '退钟',
  queue: '调整排位',
  room: '换房间',
  leave: '休假',
  suspend: '停牌',
  resume: '复牌',
  transfer: '转钟',
  change: '换项目',
  roll: '整班点到',
  call: '叫号',
};

/** 钟房看板上的技师 */
export interface BoardTechnician extends Technician {
  state: TechState;
  /** 在岗技师在轮钟队列里的位置（1 起）；休息、未上牌为 null */
  position: number | null;
  /** 在钟上（上钟中）或已派了钟（待上钟） */
  busy: { sessionId: number; status: 'waiting' | 'serving' } | null;
  /** 今天接下来的预约（8.1.38）：到了开始前锁定的时候 locked，派钟时当作已约 */
  booking: TechnicianBookingHint | null;
  /** 排在他后面、还在等他的点钟（等钟）数 */
  waiting: number;
  todayClocks: number;
  rejectStreak: number;
  /** 组别的名字（8.1.15）；没分组为 null */
  groupName: string | null;
  /** 今天排的班（8.1.15，技师管理的排班表）；没排、排休为 null */
  shiftToday: Pick<TechShift, 'id' | 'name' | 'startMinute' | 'endMinute'> | null;
  /** 今天排休：「全部上牌」跳过，要上可以单独点 */
  restToday: boolean;
  /** 今天在已批准的休假里（8.1.15）：state 一定是 leave，上牌、取消休假都要先在技师管理里销假 */
  approvedLeave: { id: number; fromDate: string; toDate: string; leaveType: LeaveType } | null;
  /** 整班下班时还在钟上、派了没上的（技师 12.02）：手上的钟都结束后自动下牌 */
  offAfterSession: boolean;
  /** 整班下班时记了加班、留在牌上（技师 12.02，只管今天） */
  overtime: boolean;
  /** 暂离中（8.3.44）：回来排第几位、暂离的原因与开始时间；不在暂离为 null */
  away: BoardAway | null;
}

/** 暂离中的技师（8.3.44）：position 按后台「暂离回来排哪」算（保留原位就是原来的位置）；since 取今天最后一条暂离的钟房日志，查不到为 null */
export interface BoardAway {
  position: number | null;
  reason: string;
  since: string | null;
}

export interface BoardSession {
  id: number;
  sessionNo: string;
  technicianId: number;
  techNo: string;
  techName: string;
  visitId: number;
  tagCode: string;
  zone: 'male' | 'female';
  guest: string;
  itemId: number;
  itemName: string;
  callType: CallType;
  clocks: number;
  minutes: number;
  status: 'waiting' | 'serving';
  createdAt: string;
  startedAt: string | null;
  /** 计划下钟时刻（上钟后才有） */
  plannedEnd: string | null;
  /** 服务的房间（v0.7.16，空间台账里的技师服务类空间；没选为 null） */
  space: { id: number; code: string; displayName: string } | null;
  /** 房间的版本号（每换一次加 1）：换房间时原样带回，对不上（刚被改过）就拒绝 */
  spaceVersion: number;
  /** 换过项目（8.2.2）：同一位技师换项目、或从别的技师换工种转来的，看板上标出来 */
  changed: boolean;
  /** 要技师到房核对手牌才能上钟（8.2.37，房态中心开房、补排、加项目派出的钟）：「上钟」改成「到房核对」，填对客人的手牌号才开始计时 */
  needsTagCheck: boolean;
  /** 准备截止（12.08 第 2 批，泡池派钟进「准备中」时记下）：不是准备期派的为 null */
  prepUntil?: string | null;
  /** 准备超时记了迟到 */
  prepLate?: boolean;
  /** 包房终端暂停计时（迁移 990）：正在暂停的这一次从什么时候起；没在暂停为 null */
  pausedAt?: string | null;
}

/**
 * 包房终端暂停计时（迁移 990，docs/ROOM_TERMINAL.md 第 4 节）：到 at 为止一共暂停了多少毫秒——已经结束的几次（paused_seconds）
 * 加上正在暂停的这一次（paused_at 到 at）。计划下钟时刻顺延这么久；按分钟的提成不算这段（RT2）
 */
export function pausedMsAt(s: { pausedSeconds?: number | null; pausedAt?: string | Date | null }, at: number): number {
  const done = Math.max(0, Number(s.pausedSeconds ?? 0)) * 1000;
  return s.pausedAt ? done + Math.max(0, at - new Date(s.pausedAt).getTime()) : done;
}

/** 计划下钟时刻（毫秒）：上钟 + 计划时长 + 到 at 为止暂停的时长；没上钟为 null */
export function plannedEndMs(s: { startedAt: string | Date | null; minutes: number; pausedSeconds?: number | null; pausedAt?: string | Date | null }, at: number): number | null {
  if (!s.startedAt) return null;
  return new Date(s.startedAt).getTime() + s.minutes * 60_000 + pausedMsAt(s, at);
}

/** plannedEndMs 的 ISO 字符串（看板、房态、平面图给页面的 plannedEnd） */
export function plannedEndIso(s: { startedAt: string | Date | null; minutes: number; pausedSeconds?: number | null; pausedAt?: string | Date | null }, at: number): string | null {
  const ms = plannedEndMs(s, at);
  return ms === null ? null : new Date(ms).toISOString();
}

/** 准备中的一句：「准备中 · 还剩 6 分钟」/「准备超时 3 分钟」；不是准备期的（或已上钟）为 null */
export function prepText(s: Pick<BoardSession, 'status' | 'prepUntil'>, now: number): string | null {
  if (s.status !== 'waiting' || !s.prepUntil) return null;
  const left = Math.ceil((Date.parse(s.prepUntil) - now) / 60_000);
  return left > 0 ? `准备中 · 还剩 ${left} 分钟` : `准备超时 ${Math.max(1, -left)} 分钟`;
}

/**
 * 待派钟（8.0.8，A01）：前台挂了需要技师的项目、交给钟房派钟（还没有技师）的明细。
 * 钟房派钟时只把技师与钟单记到这条明细上，不另挂一笔（金额、价格档不变）
 */
export interface PendingLine {
  lineId: number;
  visitId: number;
  tagCode: string;
  zone: 'male' | 'female';
  guest: string;
  itemId: number;
  itemName: string;
  tier: PriceTier | null;
  quantity: number;
  amount: number;
  postedAt: string;
  postedByName: string;
}

export interface ClockroomBoard {
  serverTime: string;
  businessDate: string;
  rules: ClockroomRules;
  techRules: TechnicianRules;
  technicians: BoardTechnician[];
  sessions: BoardSession[];
  /** 待派钟（8.0.8）：按点单先后 */
  pending: PendingLine[];
  today: { clocks: number; designated: number; rotation: number; call: number };
  /** 技师类型的清单与需要技师的项目分类（8.1.15，钟房按它们筛选） */
  kinds: string[];
  categories: string[];
  /** 最近的叫号（8.1.15，旧的在前）与主播报终端 */
  calls: ClockCall[];
  announcer: AnnouncerClaim | null;
}

/**
 * 钟房按状态筛选技师（8.0.8，B01；8.2.2 状态名对齐《技师排班系统需求沟通会》：空闲、待中、上钟、已带、暂离、休假、未上牌，另有停牌）。
 * 已带：今天已经做过钟、现在在岗、手上没钟（还在排位里等下一钟）；空闲是在岗、手上没钟、今天还没做过钟
 */
export const TECH_FILTERS = ['all', 'idle', 'brought', 'serving', 'waiting', 'rest', 'leave', 'suspended', 'off'] as const;
export type TechFilter = (typeof TECH_FILTERS)[number];
export const TECH_FILTER_LABELS: Record<TechFilter, string> = {
  all: '全部',
  idle: '空闲',
  brought: '已带',
  serving: '上钟',
  waiting: '待中',
  rest: '暂离',
  leave: '休假',
  suspended: '停牌',
  off: '未上牌',
};

/**
 * 这位技师现在属于哪一类：停牌优先；在钟上 / 派了钟的按钟单；其余按当天的状态（在岗且手上没钟 = 空闲）。
 * withBrought（钟房的筛选与按状态排，8.2.2）：在岗、手上没钟的再分今天做过钟的「已带」；大屏、榜单、派钟对话框照旧只分到空闲
 */
export function techFilterOf(
  t: { suspendedAt: string | null; busy: { status: 'waiting' | 'serving' } | null; state: TechState; todayClocks?: number },
  withBrought = false,
): Exclude<TechFilter, 'all'> {
  if (t.suspendedAt) return 'suspended';
  if (t.busy?.status === 'serving') return 'serving';
  if (t.busy?.status === 'waiting') return 'waiting';
  if (t.state === 'on') return withBrought && (t.todayClocks ?? 0) > 0 ? 'brought' : 'idle';
  if (t.state === 'rest') return 'rest';
  if (t.state === 'leave') return 'leave';
  return 'off';
}

/** 钟房「按状态排」的先后（8.1.15；8.2.2 加已带）：空闲、已带、上钟、待中（排位）、暂离、休假、停牌、未上牌 */
export const TECH_STATUS_ORDER: readonly Exclude<TechFilter, 'all'>[] = ['idle', 'brought', 'serving', 'waiting', 'rest', 'leave', 'suspended', 'off'];

/** 钟房的搜索与筛选（8.1.15）：几样条件叠加（都要满足）；类型、项目各自可以多选（选中的任一样就算） */
export interface TechQuery {
  /** 搜索词：姓名、工号、花名，或姓名、花名的拼音首字母 */
  text: string;
  /** 技师类型；空字符串是「没设类型」的 */
  kinds: string[];
  /** 可做的项目分类（技师没设可做分类的算全部都做） */
  categories: string[];
  status: TechFilter;
}

export const EMPTY_TECH_QUERY: TechQuery = { text: '', kinds: [], categories: [], status: 'all' };

/** 现在有没有生效的条件 */
export const techQueryActive = (q: TechQuery) => normalizeQuery(q.text) !== '' || q.kinds.length > 0 || q.categories.length > 0 || q.status !== 'all';

type QueryTech = Pick<BoardTechnician, 'active' | 'name' | 'nickname' | 'techNo' | 'kind' | 'skills' | 'suspendedAt' | 'busy' | 'state' | 'position'> &
  Partial<Pick<BoardTechnician, 'listed' | 'skillItems'>> & { todayClocks?: number };

/** 按条件筛出在职、挂了牌（1205-10）的技师 */
export function filterBoardTechnicians<T extends QueryTech>(list: readonly T[], q: TechQuery): T[] {
  const text = normalizeQuery(q.text);
  return list.filter(
    (t) =>
      t.active &&
      t.listed !== false &&
      (q.status === 'all' || techFilterOf(t, true) === q.status) &&
      (q.kinds.length === 0 || q.kinds.includes(t.kind)) &&
      (q.categories.length === 0 || q.categories.some((c) => servesCategory(t, c))) &&
      matchesTechnician(text, t),
  );
}

export const TECH_SORTS = ['queue', 'status'] as const;
export type TechSort = (typeof TECH_SORTS)[number];

/** 工号的先后：数字工号按数值（2 号在 10 号前面），其余按字母 */
const byTechNo = (a: string, b: string) => {
  const [x, y] = [Number(a), Number(b)];
  const [nx, ny] = [/^\d+$/.test(a), /^\d+$/.test(b)];
  if (nx && ny) return x - y || a.localeCompare(b);
  if (nx !== ny) return nx ? -1 : 1;
  return a.localeCompare(b);
};

/** 排序：按排位（在队列里的按位置，其余按工号），或先按状态（TECH_STATUS_ORDER）再按排位 */
export function sortBoardTechnicians<T extends QueryTech>(list: readonly T[], sort: TechSort): T[] {
  const byQueue = (a: T, b: T) => (a.position ?? 9999) - (b.position ?? 9999) || byTechNo(a.techNo, b.techNo);
  if (sort === 'queue') return [...list].sort(byQueue);
  return [...list].sort((a, b) => TECH_STATUS_ORDER.indexOf(techFilterOf(a, true)) - TECH_STATUS_ORDER.indexOf(techFilterOf(b, true)) || byQueue(a, b));
}

export interface ClockEvent {
  id: number;
  at: string;
  kind: ClockEventKind;
  /** 记在哪位技师上（技师 12.02：撤销调位时「结果待确认」按这位技师认） */
  technicianId: number | null;
  techNo: string | null;
  techName: string | null;
  sessionNo: string | null;
  staffName: string;
  text: string;
  /** 能撤销的调排位（技师 12.02）：今天的调位、排到队尾，之后这位技师的排位没再动过（没派钟、没再调、没上下牌） */
  undoable?: boolean;
}

// ───────────────────────── 提成 ─────────────────────────

/** 一个项目（或默认）的提成：按明细金额的比例（基点，40% = 4000），或每钟固定金额（按价格档，分） */
export type CommissionBase = { kind: 'percent'; rateBp: number } | { kind: 'fixed'; perClock: Partial<Record<PriceTier, number>> };

/**
 * 按分钟的一个板块（技师项目与提成 12.08，docs/TECH_COMMISSION_1208.md 第 4 节）：专业、资深每分钟各多少（分，1.9 元 = 190）。
 * 不分等级的（助浴）两个写同一个数
 */
export interface MinuteBoard {
  key: string;
  name: string;
  professional: number;
  premium: number;
}

/** 按分钟的规则：几个板块；项目按分类整类归板块，个别项目单独归（优先于分类） */
export interface PerMinuteRules {
  boards: MinuteBoard[];
  /** 项目分类 → 板块 key */
  categories: Record<string, string>;
  /** 项目编号 → 板块 key */
  items: Record<string, string>;
}

export interface CommissionRules {
  base: CommissionBase;
  /** 点钟每钟另加（分） */
  designatedBonus: number;
  /** 按项目覆盖默认（键为项目编号） */
  items: Record<string, CommissionBase>;
  /** 扩钟每钟另加（分，8.2.2）；没设（null）与点钟奖励一样 */
  callBonus?: number | null;
  /** 按星级覆盖默认（8.2.2，键为星级 1–10）：项目覆盖优先，其次星级，最后默认 */
  stars?: Record<string, CommissionBase>;
  /**
   * 按分钟（12.08）：设了就是「实际分钟 × 板块单价」，点钟、扩钟奖励都不算；没归板块的项目照上面的规则算（不加奖励，TK5）；
   * 扩钟按建议金额、到后台确认（TK11）。没设（null）照原来的规则
   */
  perMinute?: PerMinuteRules | null;
}

export const DEFAULT_COMMISSION_RULES: CommissionRules = {
  base: { kind: 'percent', rateBp: 4000 },
  designatedBonus: 1000,
  items: {},
};

export const MAX_RATE_BP = 10_000;
/** 每分钟单价的上限（分）：100 元一分钟 */
export const MAX_MINUTE_RATE = 10_000;
export const MAX_MINUTE_BOARDS = 12;

const yuan2 = (cents: number) => `¥${(cents / 100).toFixed(2)}`;

/** 这个项目归哪个板块：单独归的优先，其次按分类；没归的为 null */
export function minuteBoardOf(rules: PerMinuteRules, item: { itemId: number | null; category: string | null }): MinuteBoard | null {
  const key = (item.itemId !== null ? rules.items[String(item.itemId)] : undefined) ?? (item.category ? rules.categories[item.category] : undefined);
  return key ? (rules.boards.find((b) => b.key === key) ?? null) : null;
}

/** 按哪一档的单价：资深档用资深价；专业档与只有一个价（旧「标准」档）的用专业价（TK4） */
export const minuteRateOf = (board: MinuteBoard, tier: PriceTier | null) => (tier === 'premium' ? board.premium : board.professional);

export interface LineCommission {
  base: number;
  bonus: number;
  /** 计算式，例如「70 分钟 × ¥1.90（SPA·采耳·中医 · 专业）= ¥133.00」 */
  formula: string;
  /** 按分钟算的那一钟的分钟数与板块；不是按分钟算的为 null */
  minutes: number | null;
  board: string | null;
}

/**
 * 一条技师明细的提成（金额与钟数取正数，冲回时由调用方乘 −1，保证正负完全相抵）。
 * minutes：这条明细的实际分钟（按分钟的规则用；调用方按钟单分好，splitMinutes）
 */
export function lineCommission(
  rules: CommissionRules,
  line: {
    itemId: number | null;
    tier: PriceTier | null;
    quantity: number;
    amount: number;
    callType: CallType;
    star?: number | null;
    category?: string | null;
    minutes?: number | null;
  },
): LineCommission {
  if (rules.perMinute) {
    const board = minuteBoardOf(rules.perMinute, { itemId: line.itemId, category: line.category ?? null });
    if (board && line.minutes !== null && line.minutes !== undefined) {
      const rate = minuteRateOf(board, line.tier);
      const base = Math.round(line.minutes * rate);
      const grade = board.professional === board.premium ? '不分等级' : line.tier === 'premium' ? '资深' : '专业';
      return { base, bonus: 0, formula: `${line.minutes} 分钟 × ${yuan2(rate)}（${board.name} · ${grade}）= ${yuan2(base)}`, minutes: line.minutes, board: board.name };
    }
  }
  const rule = (line.itemId !== null && rules.items[String(line.itemId)]) || (line.star ? rules.stars?.[String(line.star)] : undefined) || rules.base;
  let base: number;
  let formula: string;
  if (rule.kind === 'percent') {
    base = Math.round((line.amount * rule.rateBp) / 10_000);
    formula = `${yuan2(line.amount)} × ${(rule.rateBp / 100).toFixed(rule.rateBp % 100 ? 2 : 0)}% = ${yuan2(base)}`;
  } else {
    const tier = line.tier ?? 'standard';
    const per = rule.perClock[tier] ?? PRICE_TIERS.map((t) => rule.perClock[t]).find((v) => v !== undefined) ?? 0;
    base = per * line.quantity;
    formula = `${line.quantity} 钟 × ${yuan2(per)} = ${yuan2(base)}`;
  }
  // 按分钟的版本里没归板块的项目：只算基本提成，不加点钟、扩钟奖励（TK5）
  if (rules.perMinute) return { base, bonus: 0, formula: `${formula}（没归板块，按原规则）`, minutes: null, board: null };
  // 扩钟奖励没单独设的与点钟一样（8.2.2）
  const perBonus = line.callType === 'designated' ? rules.designatedBonus : line.callType === 'call' ? (rules.callBonus ?? rules.designatedBonus) : 0;
  const bonus = perBonus * line.quantity;
  if (bonus) formula += ` + ${line.callType === 'call' ? '扩钟' : '点钟'} ${line.quantity} × ${yuan2(perBonus)}`;
  return { base, bonus, formula, minutes: null, board: null };
}

/**
 * 一张钟单的实际分钟按每条明细的计划分钟分下去（TK6）：取整后余数按小数部分从大到小补，合计等于实际分钟；
 * 计划分钟都是 0 的平分
 */
export function splitMinutes(actual: number, planned: readonly number[]): number[] {
  if (planned.length === 0) return [];
  const weights = planned.some((p) => p > 0) ? planned.map((p) => Math.max(0, p)) : planned.map(() => 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (actual * w) / total);
  const out = raw.map((r) => Math.floor(r));
  let left = actual - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r), w: weights[i]! })).sort((a, b) => b.frac - a.frac || b.w - a.w || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    out[o.i]! += 1;
    left -= 1;
  }
  return out;
}

/**
 * 「按正式表填好」（《汤崎技师项目1.xlsx》，2026-12-08）：三个板块与分类、个别项目的归法。板块对的是正式表的「关联项目类型」：
 * 美疗师 / 采耳师 / 中医师 → SPA·采耳·中医；康养师 / 足疗师 → 康养·足疗；助浴师 → 助浴。「足疗采耳」里两个足疗师的项目、「头疗」里两个坐洗单独归。
 * 也认价目表原来的几个分类（SPA、中医、面护、头疗房 → SPA；康疗 → 康养；助浴）。店里核对后保存
 */
export const TANGQI_MINUTE_BOARDS: MinuteBoard[] = [
  { key: 'spa', name: 'SPA·采耳·中医', professional: 190, premium: 210 },
  { key: 'care', name: '康养·足疗', professional: 140, premium: 160 },
  { key: 'bath', name: '助浴', professional: 150, premium: 150 },
];
const TANGQI_CATEGORIES: Record<string, string> = {
  SPA身体: 'spa',
  SPA面护: 'spa',
  头疗: 'spa',
  中医: 'spa',
  中医师: 'spa',
  足疗采耳: 'spa',
  康养: 'care',
  足部疗愈: 'care',
  伊索足浴: 'care',
  助浴: 'bath',
  SPA: 'spa',
  面护: 'spa',
  头疗房: 'spa',
  康疗: 'care',
};
const TANGQI_CARE_ITEMS = ['腿部经络疏通', '精致修脚'];

export function tangqiMinutePreset(items: readonly { id: number; name: string; category: string; technicianRequired: boolean }[]): PerMinuteRules {
  const categories: Record<string, string> = {};
  const present = new Set(items.filter((i) => i.technicianRequired).map((i) => i.category));
  for (const [c, b] of Object.entries(TANGQI_CATEGORIES)) if (present.has(c)) categories[c] = b;
  const own: Record<string, string> = {};
  for (const i of items) {
    if (!i.technicianRequired) continue;
    const name = i.name.trim();
    const board = name.includes('坐洗') ? 'bath' : TANGQI_CARE_ITEMS.includes(name) ? 'care' : null;
    if (board && categories[i.category] !== board) own[String(i.id)] = board;
  }
  return { boards: TANGQI_MINUTE_BOARDS.map((b) => ({ ...b })), categories, items: own };
}

/** 需要技师、在用、却没归板块的项目（后台列出来，TK5） */
export const unboardedItems = <T extends { id: number; category: string; technicianRequired: boolean; active: boolean }>(rules: PerMinuteRules, items: readonly T[]): T[] =>
  items.filter((i) => i.technicianRequired && i.active && !minuteBoardOf(rules, { itemId: i.id, category: i.category }));

export const describeCommissionBase = (b: CommissionBase) =>
  b.kind === 'percent'
    ? `售价的 ${(b.rateBp / 100).toFixed(b.rateBp % 100 ? 2 : 0)}%`
    : `每钟 ${PRICE_TIERS.filter((t) => b.perClock[t] !== undefined)
        .map((t) => `${{ standard: '标准', professional: '专业', premium: '资深' }[t]} ¥${(b.perClock[t]! / 100).toFixed(2)}`)
        .join(' / ')}`;

/** 按分钟的规则写成一句（后台总览、历史版本） */
export const describePerMinute = (r: PerMinuteRules) =>
  `按分钟：${r.boards.map((b) => (b.professional === b.premium ? `${b.name} ${yuan2(b.professional)}/分钟` : `${b.name} 专业 ${yuan2(b.professional)} · 资深 ${yuan2(b.premium)}/分钟`)).join('；')}`;

export interface CommissionVersion {
  id: number | null;
  rules: CommissionRules;
  effectiveAt: string | null;
  note: string;
  createdByName: string | null;
}

export interface CommissionSettings {
  current: CommissionVersion;
  history: CommissionVersion[];
}

/** 扩钟提成的一条（12.08，后台「技师 → 扩钟提成」）：按分钟的版本里结账了的扩钟明细 */
export interface CommissionCallRow {
  lineId: number;
  businessDate: string;
  checkoutNo: string;
  checkoutAt: string;
  tagCode: string;
  technicianId: number;
  techNo: string;
  technicianName: string;
  itemName: string;
  quantity: number;
  amount: number;
  minutes: number | null;
  formula: string;
  /** 建议金额（分，按规则算） */
  suggested: number;
  status: 'pending' | 'confirmed';
  confirmed: number | null;
  /** 最后一次确认的编号：再确认时带上，期间别人确认过的拒绝 */
  reviewId: number | null;
  reason: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

export interface CommissionCallList {
  from: string;
  to: string;
  rows: CommissionCallRow[];
  totals: { pending: number; pendingAmount: number; confirmed: number; confirmedAmount: number };
  /** 能不能确认（门店设置） */
  canConfirm: boolean;
}

/** 一条扩钟明细的历次确认 */
export interface CommissionCallHistory {
  id: number;
  suggested: number;
  confirmed: number;
  reason: string;
  createdByName: string | null;
  createdAt: string;
}

/** 结账单里每条技师明细的提成与计算式（12.08，订单详情里只给有「看提成」的人看，打印的结账单不显示） */
export interface CheckoutCommissionLine {
  lineId: number;
  technician: string;
  itemName: string;
  minutes: number | null;
  formula: string;
  /** 这一条的提成（分）：基本 + 奖励；扩钟已确认的按确认金额 */
  amount: number;
  callStatus: 'pending' | 'confirmed' | null;
}

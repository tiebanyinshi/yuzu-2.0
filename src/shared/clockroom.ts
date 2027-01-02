// 钟房（S6 第二步，v0.7.1）：上牌与轮钟队列、派钟、上钟 / 下钟计时、加钟、退钟，以及技师提成规则。
// 规则按汤泉、足浴行业常见做法先定默认值（标「待确认」），店主在后台「技师」里改：
//   · 轮钟按上牌先后排队，派轮钟时技师的牌排到所有待钟技师之后（「上钟后牌退到最后」）；
//   · 点钟下钟后排到队尾（8.1.38，原来默认不动牌）；加钟记在原钟单上、排位不动；被客人退钟回原位，连续被退 3 次排到队尾；休息回岗排到队尾；
//   · 轮钟不派给排在第一位的技师时要写原因（记进钟房日志）；
//   · 加钟由原技师继续，记为点钟（客人选了继续让这位技师做）；
//   · 提成按项目售价的比例（默认 40%），点钟每钟另加 ¥10；可以按项目改成每钟固定金额（按价格档）。

import { CLOCK_KIND_LABELS, halfClockCents, PRICE_TIERS, type ClockKind, type PriceTier } from './catalog';
import type { ItemRoomGroupOption } from './item-room-groups';
import type { CallType, Technician, TechnicianBookingHint, TechnicianRules } from './technicians';
import { spaceLabel } from './spaces';
import type { ClockroomAlerts } from './clockroom-alerts';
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
  /** 点钟选了正忙的技师，先说前面还有几位、大约几点轮到，确认要等才排上（防并发 BK26，默认是） */
  askQueued: boolean;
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
  /**
   * 班次结束自动下牌（店主 2026-12-13 第一份技师需求第 6 条，docs/TECH_1213.md 第 7 节；默认关，TO11）：班次结束时空闲的马上下牌，
   * 还在钟上的下钟后下牌（期间不接新的派钟、轮钟）；下钟时已进了下一个班次的留在牌上、人工下牌。关掉时下牌全靠人工
   */
  shiftEndAutoOff: boolean;
  /**
   * 单双钟加钟分界时长（分钟，2026-12-15《技师需求开发》需求 2，默认 70）：只管没标钟型的项目——标了单钟 / 双钟的按标的（itemClockCategory）。
   * ≤ 此分钟数的项目为单钟（加钟按项目原价、原时长）；> 此分钟数的项目为双钟（加钟可选加单钟=原价一半/时长一半，或加双钟=原价/完整时长）
   */
  singleClockMaxMinutes: number;
}

export const EXTEND_MODES = ['single', 'double'] as const;
export type ExtendMode = (typeof EXTEND_MODES)[number];
export const EXTEND_MODE_LABELS: Record<ExtendMode, string> = {
  single: '加单钟',
  double: '加双钟',
};
export const DEFAULT_SINGLE_CLOCK_MAX_MINUTES = 70;

/**
 * 项目属于单钟还是双钟（店主 2026-12-15 加钟规则）：
 *   · 项目标了钟型的（后台「钟型」、正式表时长后面的括号，`service_items.clock_kind`）按标的——标了单钟的只能整个项目加，标了双钟的可以半个半个加；
 *   · 没标的按时长与分界（默认 70 分钟）：≤ 分界为单钟，> 分界为双钟（2026-12-15《技师需求开发》需求 2）
 */
export const itemClockCategory = (durationMinutes: number, singleClockMaxMinutes = DEFAULT_SINGLE_CLOCK_MAX_MINUTES, clockKind: ClockKind | null = null): ClockKind =>
  clockKind ?? (durationMinutes <= singleClockMaxMinutes ? 'single' : 'double');

/** 钟型怎么来的一句（提示、报错用）：标了的写「标了双钟」，没标的写「90 分钟，没标钟型按时长算双钟」 */
export function clockCategoryText(durationMinutes: number, singleClockMaxMinutes = DEFAULT_SINGLE_CLOCK_MAX_MINUTES, clockKind: ClockKind | null = null): string {
  if (clockKind) return `标了${CLOCK_KIND_LABELS[clockKind]}`;
  const cat = itemClockCategory(durationMinutes, singleClockMaxMinutes);
  return `${durationMinutes} 分钟，没标钟型按时长算${CLOCK_KIND_LABELS[cat]}（${cat === 'single' ? '≤' : '>'} ${singleClockMaxMinutes} 分钟）`;
}

/**
 * 计算加钟价格（分）与时长（分钟）。unitPriceCents 是客人做着的这一档（专业 / 资深）的项目价，不是项目的默认价：
 *   · 单钟项目：只能整个项目加——原价、原时长（只认 single）；
 *   · 双钟项目：加单钟是半个项目——原价一半（四舍五入整数分）、时长一半（四舍五入整数分钟，至少 1 分钟）；加双钟是整个项目——原价、完整时长
 */
export function quoteExtension(
  itemMinutes: number,
  unitPriceCents: number,
  mode: ExtendMode,
  singleClockMaxMinutes = DEFAULT_SINGLE_CLOCK_MAX_MINUTES,
  clockKind: ClockKind | null = null,
): { category: ClockKind; mode: ExtendMode; unitPrice: number; minutes: number } {
  const category = itemClockCategory(itemMinutes, singleClockMaxMinutes, clockKind);
  if (category === 'double' && mode === 'single') {
    return {
      category,
      mode: 'single',
      unitPrice: halfClockCents(unitPriceCents),
      minutes: Math.max(1, Math.round(itemMinutes / 2)),
    };
  }
  return {
    category,
    mode: category === 'single' ? 'single' : 'double',
    unitPrice: unitPriceCents,
    minutes: Math.max(1, itemMinutes),
  };
}

export interface ExtendOption {
  mode: ExtendMode;
  label: string;
  unitPrice: number;
  minutes: number;
  category: ClockKind;
}

/** 根据项目钟型（没标的按时长）与客人这一档的价格列出可选加钟方式（单钟项目 1 项，双钟项目 2 项） */
export function extensionOptionsFor(itemMinutes: number, unitPriceCents: number, singleClockMaxMinutes = DEFAULT_SINGLE_CLOCK_MAX_MINUTES, clockKind: ClockKind | null = null): ExtendOption[] {
  const category = itemClockCategory(itemMinutes, singleClockMaxMinutes, clockKind);
  if (category === 'single') {
    const q = quoteExtension(itemMinutes, unitPriceCents, 'single', singleClockMaxMinutes, clockKind);
    return [{ ...q, label: '加单钟（单钟项目整个加 · 原价 · 原时长）' }];
  }
  const single = quoteExtension(itemMinutes, unitPriceCents, 'single', singleClockMaxMinutes, clockKind);
  const dbl = quoteExtension(itemMinutes, unitPriceCents, 'double', singleClockMaxMinutes, clockKind);
  return [
    { ...single, label: '加单钟（半个项目 · 原价一半 · 时长一半）' },
    { ...dbl, label: '加双钟（整个项目 · 原价 · 完整时长）' },
  ];
}

/**
 * 加钟按哪一档计价（店主 2026-12-15「客人做的专业就只能按自己做的项目价格加」）：跟客人原来那张钟单的档位走（专业的加专业价、资深的加资深价），
 * 不跟技师此刻的等级、不让另选。项目有这一档就是它；没有的只有一种情况照旧认——原来是「标准」、项目现在有「专业」
 * （全品类价目表把双价项目换成「专业 / 资深」两档，专业价写在原来的标准档上，同一个价，PC28）；别的没有这一档返回 null（加不了）
 */
export function extensionTier(original: PriceTier, itemTiers: readonly PriceTier[]): PriceTier | null {
  if (itemTiers.includes(original)) return original;
  return original === 'standard' && itemTiers.includes('professional') ? 'professional' : null;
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
  askQueued: true,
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
  shiftEndAutoOff: false,
  singleClockMaxMinutes: DEFAULT_SINGLE_CLOCK_MAX_MINUTES,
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

/** 接单后满 10 分钟未在对应包房终端起钟的钟房标红与右上角告警 */
export interface ClockStartOverdueAlert {
  sessionId: number;
  sessionNo: string;
  technicianId: number;
  techNo: string;
  techName: string;
  itemName: string;
  tagCode: string;
  roomLabel: string | null;
  acceptedAt: string;
  overdueAt: string;
}

/** 提前下钟（距离计划结束时间严格超过 5 分钟）规则与原因约束（双 APK 与技师手机端共用口径） */
export const EARLY_FINISH_THRESHOLD_MINUTES = 5;
export const EARLY_FINISH_REASON_MIN = 2;
export const EARLY_FINISH_REASON_MAX = 200;
export const EARLY_FINISH_REASONS = ['客人要求提前结束', '客人有急事需离开', '客人身体不适', '改换其他项目或技师'] as const;

export type EarlyFinishSource = 'guest_massage' | 'mobile' | 'terminal' | 'clockroom';

export const EARLY_FINISH_SOURCE_LABELS: Record<EarlyFinishSource, string> = {
  guest_massage: '对客按摩终端',
  mobile: '技师手机端',
  terminal: '包房终端',
  clockroom: '钟房',
};

export interface EarlyFinishCheck {
  plannedEndMs: number | null;
  /** 距离计划下钟还剩多少毫秒（<= 0 表示已到点或已超时） */
  remainingMs: number;
  /** 向上取整后的剩余分钟数（展示「剩余约 X 分钟」） */
  remainingMinutes: number;
  /** 距离项目结束时间严格超过 5 分钟：须填写原因/备注并推送钟房提醒、写入日志 */
  requiresReason: boolean;
}

/** 技师提前下钟提醒（钟房页右上角弹窗与 OA 通知共用数据结构） */
export interface ClockEarlyFinishAlert {
  eventId: number;
  sessionId: number;
  sessionNo: string;
  technicianId: number;
  techNo: string;
  techName: string;
  itemName: string;
  tagCode: string;
  roomLabel: string | null;
  remainingMinutes: number;
  actualMinutes: number;
  plannedMinutes: number;
  reason: string;
  source: EarlyFinishSource;
  finishedAt: string;
}

/** 从钟房看板活跃钟单中提取「接单满 10 分钟仍未起钟」告警，同时给出按技师索引（用于技师牌标红） */
export function startOverdueAlertsOf(
  sessions: readonly {
    id: number;
    sessionNo: string;
    technicianId: number;
    techNo: string;
    techName: string;
    itemName: string;
    tagCode: string;
    status: 'waiting' | 'serving';
    spaceCode: string | null;
    spaceName: string | null;
    mobileAcceptedAt: string | Date | null;
    mobileStartOverdueAt: string | Date | null;
  }[],
): { alerts: ClockStartOverdueAlert[]; byTech: Map<number, ClockStartOverdueAlert> } {
  const alerts: ClockStartOverdueAlert[] = [];
  const byTech = new Map<number, ClockStartOverdueAlert>();
  for (const s of sessions) {
    if (s.status !== 'waiting' || !s.mobileStartOverdueAt) continue;
    const item: ClockStartOverdueAlert = {
      sessionId: Number(s.id),
      sessionNo: s.sessionNo,
      technicianId: Number(s.technicianId),
      techNo: s.techNo,
      techName: s.techName,
      itemName: s.itemName,
      tagCode: s.tagCode,
      roomLabel: s.spaceCode ? spaceLabel(s.spaceCode, s.spaceName ?? '') : null,
      acceptedAt: new Date(s.mobileAcceptedAt ?? s.mobileStartOverdueAt).toISOString(),
      overdueAt: new Date(s.mobileStartOverdueAt).toISOString(),
    };
    alerts.push(item);
    if (!byTech.has(item.technicianId)) byTech.set(item.technicianId, item);
  }
  return { alerts, byTech };
}

/** 钟房看板上的技师 */
export interface BoardTechnician extends Technician {
  state: TechState;
  /** 在岗技师在主工种队列里的位置（1 起）；休息、未上牌为 null */
  position: number | null;
  /** 技师板块第 4 批（JF1）：全店总排位（1 起）；不在岗为 null */
  totalPosition: number | null;
  /** 各工种的排位（主工种与兼做的，总队里会这个工种的人依次数）；不在岗为空 */
  kindPositions: Record<string, number>;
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
  /** 手机端接单满 10 分钟仍未在对应包房终端起钟：非空时钟房自动把该技师标红 */
  startOverdue?: ClockStartOverdueAlert | null;
  /** 今天的轮次（技师板块第 1 批，JF7）：上了钟的钟单一张一轮（加钟记在原钟单上、不另算），按上钟先后 */
  rounds?: BoardRound[];
  /** 今天第一次上牌的时刻；今天没上过牌为 null */
  signedInAt?: string | null;
  /** 到 serverTime 为止今天在牌上的分钟数（上牌、回来起算，暂离、下牌、休假、停牌不算）：算打白板用（JF6） */
  onBoardMinutes?: number;
}

/** 一轮（技师板块第 1 批）：上钟方式与上钟时刻 */
export interface BoardRound {
  callType: CallType;
  at: string;
}

/** 房态先开房候排、还没派技师的客人（技师板块第 1 批，缺技师按它与待派钟算） */
export interface AwaitingOrder {
  registrationId: number;
  tagCode: string;
  itemId: number;
  itemName: string;
  quantity: number;
  room: string;
  since: string;
}

/** 一个工种缺几位（技师板块第 1 批，JF2）：等着派的单（候排 + 待派钟）比空闲在牌上的人多 */
export interface KindShortage {
  kind: string;
  /** 等着派的单 */
  orders: number;
  /** 这个工种在牌上、空闲、没被预约锁住的人 */
  idle: number;
  /** 缺几位：orders − idle，不够 0 记 0 */
  short: number;
  /** 等得最久的那一单从什么时候起等；没有单为 null */
  since: string | null;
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
  /** 技师手机端接钟状态（迁移 686） */
  mobileDispatchStatus?: 'pending' | 'accepted' | 'expired' | null;
  mobileAcceptedAt?: string | null;
  mobileStartOverdueAt?: string | null;
  /** 手机端派单时记下的接单截止、接单时记下的起钟截止（服务端的超时按这两个算；看板、候钟大屏也照它倒数） */
  mobileAcceptDeadline?: string | null;
  mobileStartDeadline?: string | null;
  /**
   * 没开手机端的「叫号 → 到房」从哪一刻起算（与服务端同一个起算点，看板、候钟大屏照它倒数）：
   * 店里开了「开房派单占屏接钟」的 = 派钟、重叫、这位技师手上前一钟下钟里最晚的（服务端起钟超时，clockroom-mobile-timeout.ts）；
   * 没开的 = 派钟（叫号超时统计，technician-timeouts.ts）。上钟了的为 null；老服务端没给的照派钟
   */
  arriveFrom?: string | null;
}

/**
 * 包房终端暂停计时（迁移 990，docs/ROOM_TERMINAL.md 第 4 节）：到 at 为止一共暂停了多少毫秒——已经结束的几次（paused_seconds）
 * 加上正在暂停的这一次（paused_at 到 at）。计划下钟时刻顺延这么久；按分钟的提成不算这段（BT2）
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

/**
 * 核对当前时刻下钟是否属于「距离项目结束超过 5 分钟的提前下钟」（含暂停顺延）：
 *   · 剩余 <= 5 分钟（含已到点/超时）：可直接下钟，不强制填写原因；
 *   · 剩余 > 5 分钟：须填写原因/备注，推送钟房提醒并写入日志。
 */
export function earlyFinishCheckOf(s: { startedAt: string | Date | null; minutes: number; pausedSeconds?: number | null; pausedAt?: string | Date | null }, nowMs: number): EarlyFinishCheck {
  const endMs = plannedEndMs(s, nowMs);
  if (endMs === null) return { plannedEndMs: null, remainingMs: 0, remainingMinutes: 0, requiresReason: false };
  const remainingMs = Math.max(0, endMs - nowMs);
  const remainingMinutes = Math.ceil(remainingMs / 60_000);
  return {
    plannedEndMs: endMs,
    remainingMs,
    remainingMinutes,
    requiresReason: remainingMs > EARLY_FINISH_THRESHOLD_MINUTES * 60_000,
  };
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
  /** 接单 10 分钟未在对应终端起钟的告警列表（钟房页右上角弹窗提醒） */
  startOverdueAlerts?: ClockStartOverdueAlert[];
  /** 今日技师提前下钟（距离结束 > 5 分钟）告警列表（钟房页右上角弹窗提醒） */
  earlyFinishAlerts?: ClockEarlyFinishAlert[];
  /** 房态先开房候排的客人（技师板块第 1 批） */
  awaiting?: AwaitingOrder[];
  /** 各工种缺技师（技师板块第 1 批，JF2）：只列有单在等的工种 */
  shortage?: KindShortage[];
  /** 钟房提醒设置（第 3 批，后台「技师规则 → 钟房提醒」）：看板的倒计时、白板、即将上班、暂离标橙照这个算 */
  alerts?: ClockroomAlerts;
  /**
   * 没开手机端的技师「叫号 → 到房」的时限（分钟，看板准备中的倒计时用）：与服务端算起钟超时同一个口径——
   * 店里开了「开房派单占屏接钟」的照钟房提醒的起钟时限（JF5），没开的照技师规则的叫号超时
   */
  arriveMinutes?: number;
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

/** 技师提成固定两档（与前端技师等级「专业」「资深」同步） */
export const TECH_COMMISSION_TIERS = ['professional', 'premium'] as const;
export type TechCommissionTier = (typeof TECH_COMMISSION_TIERS)[number];

/** 一个项目（或默认）的提成：历史按明细金额比例（基点，40% = 4000），或每钟固定金额（两档：专业 / 资深，分） */
export type CommissionBase = { kind: 'percent'; rateBp: number } | { kind: 'fixed'; perClock: Partial<Record<PriceTier, number>> };

/** 提成板块的计费方式（TK22）：按实际分钟 × 单价（缺省默认，兼容历史版本）或按钟固定（钟数 × 单价） */
export type BoardUnit = 'minute' | 'clock';

/**
 * 提成板块（技师项目与提成 12.08，docs/TECH_COMMISSION_1208.md 第 4 节；TK22 支持按分钟与按钟固定混配）：
 * 专业、资深各多少（分；按分钟如 1.9 元 = 190，按钟固定如 60 元 = 6000）。不分等级的（助浴等）两个写同一个数
 */
export interface MinuteBoard {
  key: string;
  name: string;
  /** 计费方式（TK22）：缺省等价 'minute'，兼容历史版本 */
  unit?: BoardUnit;
  professional: number;
  premium: number;
}

/** 按分钟的规则：几个板块；项目按唯一分类 ID（优先）或旧分类名归板块，个别项目单独归（最高优先） */
export interface PerMinuteRules {
  boards: MinuteBoard[];
  /** 唯一项目分类 ID（String(roomGroupId)）→ 板块 key（MC3 主关联键，改名不断链） */
  categoryIds?: Record<string, string>;
  /** 项目分类名 → 板块 key（兼容历史规则版本回放） */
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
   * 按分钟（12.08，2026-12-15 补齐扩钟固定提成）：设了就是「实际分钟 × 板块单价」；新版（calcVersion ≥ 2）如有扩钟（callType = 'call'）且设了 callBonus > 0，
   * 额外加上扩钟提成（callBonus × 钟数），并到「扩钟提成」页签确认金额；没归板块的项目照两档固定金额规则算（不加点钟奖励，TK5）。
   * 没设（null）照每钟固定金额（或历史比例）规则
   */
  perMinute?: PerMinuteRules | null;
  /**
   * 提成计算语义版本（2026-12-15）：
   * - 未写 / 1（历史版本）：保持旧语义（按分钟模式扩钟不加 callBonus、fixedPerClockOf 沿用旧兜底序），保证历史报表与反结账分文不差；
   * - 2（2026-12-15 起保存的版本）：按分钟模式扩钟叠加 callBonus、固定金额两档优先专业/资深；
   * - 3（2027-01-02 起保存的版本，店主 JD2）：在 2 的基础上，按分钟板块算提成的分钟最多算到「计划 + 10 分钟」（commissionMinutes）；
   *   双钟项目加单钟，按钟固定的提成、扩钟奖励算半钟（JD3，isHalfClock）。
   */
  calcVersion?: 1 | 2 | 3;
}

/** 当前规则版本是否采用 2026-12-15 新版提成语义 */
export const isV2Commission = (rules: CommissionRules): boolean => (rules.calcVersion ?? 1) >= 2;
/** 当前规则版本是否采用 2027-01-02 的提成语义（超时封顶、加单钟算半钟）；以前保存的版本照旧算，重新保存一次才换 */
export const isV3Commission = (rules: CommissionRules): boolean => (rules.calcVersion ?? 1) >= 3;

export const DEFAULT_COMMISSION_RULES: CommissionRules = {
  base: { kind: 'percent', rateBp: 4000 },
  designatedBonus: 1000,
  items: {},
};

export const MAX_RATE_BP = 10_000;
/** 每分钟单价的上限（分）：100 元一分钟 */
export const MAX_MINUTE_RATE = 10_000;
/** 按钟固定板块单价的上限（分）：10,000 元一钟（与 perClock 上限一致） */
export const MAX_CLOCK_BOARD_RATE = 1_000_000;
export const MAX_MINUTE_BOARDS = 12;

/** 板块计费方式：未写或 'minute' 均按分钟，'clock' 按钟固定（TK22） */
export const boardUnitOf = (b: Pick<MinuteBoard, 'unit'>): BoardUnit => (b.unit === 'clock' ? 'clock' : 'minute');

const yuan2 = (cents: number) => `¥${(cents / 100).toFixed(2)}`;

/** 这个项目归哪个板块：单品例外优先 → 唯一分类 ID（categoryIds）→ 旧分类名（categories）；没归的为 null */
export function minuteBoardOf(rules: PerMinuteRules, item: { itemId: number | null; roomGroupId?: number | null; category: string | null }): MinuteBoard | null {
  const key =
    (item.itemId !== null ? rules.items[String(item.itemId)] : undefined) ??
    (item.roomGroupId !== undefined && item.roomGroupId !== null ? rules.categoryIds?.[String(item.roomGroupId)] : undefined) ??
    (item.category ? rules.categories[item.category] : undefined);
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

/** 每钟固定金额取值：v2（新版两档）优先专业/资深；v1（历史版本）严格沿用旧兜底顺序，保证历史报表与反结账分文不差 */
function fixedPerClockOf(perClock: Partial<Record<PriceTier, number>>, tier: PriceTier | null, v2: boolean): number {
  if (!v2) {
    return (tier ? perClock[tier] : undefined) ?? perClock.standard ?? perClock.professional ?? perClock.premium ?? 0;
  }
  if (tier === 'premium') return perClock.premium ?? perClock.professional ?? perClock.standard ?? 0;
  return perClock.professional ?? perClock.standard ?? perClock.premium ?? 0;
}

/**
 * 这条明细是不是双钟项目加的半个钟（「加单钟」，店主 2027-01-02，JD3）。不能只看 clock_extend_mode 是 single：
 * 单钟项目整个再加一次记的也是 single，那是付全价的一整钟。所以还要加的分钟比这个项目挂单时的时长短；老明细没记这两样的按整钟
 */
export const isHalfClock = (l: { clockExtendMode?: string | null; plannedMinutes?: number | null; duration: number | null; quantity: number }): boolean =>
  l.clockExtendMode === 'single' && !!l.plannedMinutes && !!l.duration && l.plannedMinutes < l.duration * l.quantity;

/**
 * 一条技师明细的提成（金额与钟数取正数，冲回时由调用方乘 −1，保证正负完全相抵）。
 * minutes：这条明细的实际分钟（按分钟的规则用；调用方按钟单分好，splitMinutes）；
 * halfClock：双钟项目加的单钟（isHalfClock），按钟固定的几样算半钟。按分钟、按比例的不折：分钟和金额本来就只有一半
 */
export function lineCommission(
  rules: CommissionRules,
  line: {
    itemId: number | null;
    roomGroupId?: number | null;
    tier: PriceTier | null;
    quantity: number;
    amount: number;
    callType: CallType;
    star?: number | null;
    category?: string | null;
    minutes?: number | null;
    halfClock?: boolean;
  },
): LineCommission {
  const v2 = isV2Commission(rules);
  const half = isV3Commission(rules) && !!line.halfClock;
  const clocks = half ? line.quantity / 2 : line.quantity;
  const halfNote = half ? '（加单钟算半钟）' : '';
  if (rules.perMinute) {
    const callPer = v2 && line.callType === 'call' && (rules.callBonus ?? 0) > 0 ? rules.callBonus! : 0;
    const callBonus = Math.round(callPer * clocks);
    const board = minuteBoardOf(rules.perMinute, { itemId: line.itemId, roomGroupId: line.roomGroupId ?? null, category: line.category ?? null });
    if (board && boardUnitOf(board) === 'clock') {
      const rate = minuteRateOf(board, line.tier);
      const base = Math.round(rate * clocks);
      const grade = board.professional === board.premium ? '不分等级' : line.tier === 'premium' ? '资深' : '专业';
      let formula = `${clocks} 钟 × ${yuan2(rate)}（${board.name} · ${grade}）= ${yuan2(base)}`;
      if (callBonus > 0) formula += ` + 扩钟提成 ${clocks} × ${yuan2(callPer)} = ${yuan2(base + callBonus)}`;
      return { base, bonus: callBonus, formula: formula + halfNote, minutes: null, board: board.name };
    }
    if (board && line.minutes !== null && line.minutes !== undefined) {
      const rate = minuteRateOf(board, line.tier);
      const base = Math.round(line.minutes * rate);
      const grade = board.professional === board.premium ? '不分等级' : line.tier === 'premium' ? '资深' : '专业';
      let formula = `${line.minutes} 分钟 × ${yuan2(rate)}（${board.name} · ${grade}）= ${yuan2(base)}`;
      if (callBonus > 0) formula += ` + 扩钟提成 ${clocks} × ${yuan2(callPer)} = ${yuan2(base + callBonus)}`;
      return { base, bonus: callBonus, formula: callBonus > 0 ? formula + halfNote : formula, minutes: line.minutes, board: board.name };
    }
  }
  const rule = (line.itemId !== null && rules.items[String(line.itemId)]) || (line.star ? rules.stars?.[String(line.star)] : undefined) || rules.base;
  let base: number;
  let formula: string;
  if (rule.kind === 'percent') {
    base = Math.round((line.amount * rule.rateBp) / 10_000);
    formula = `${yuan2(line.amount)} × ${(rule.rateBp / 100).toFixed(rule.rateBp % 100 ? 2 : 0)}% = ${yuan2(base)}`;
  } else {
    const per = fixedPerClockOf(rule.perClock, line.tier, v2);
    base = Math.round(per * clocks);
    formula = `${clocks} 钟 × ${yuan2(per)} = ${yuan2(base)}`;
  }
  // 按分钟的版本里没归板块的项目：基本提成按每钟固定（不加点钟奖励，TK5），新版若设了扩钟提成则加上
  if (rules.perMinute) {
    const callPer = v2 && line.callType === 'call' && (rules.callBonus ?? 0) > 0 ? rules.callBonus! : 0;
    const callBonus = Math.round(callPer * clocks);
    if (callBonus > 0) formula += ` + 扩钟提成 ${clocks} × ${yuan2(callPer)} = ${yuan2(base + callBonus)}`;
    return { base, bonus: callBonus, formula: `${formula}${rule.kind === 'fixed' || callBonus > 0 ? halfNote : ''}（没归板块，按原规则）`, minutes: null, board: null };
  }
  // 扩钟奖励没单独设的与点钟一样（8.2.2）
  const perBonus = line.callType === 'designated' ? rules.designatedBonus : line.callType === 'call' ? (rules.callBonus ?? rules.designatedBonus) : 0;
  const bonus = Math.round(perBonus * clocks);
  if (bonus) formula += ` + ${line.callType === 'call' ? '扩钟' : '点钟'} ${clocks} × ${yuan2(perBonus)}`;
  return { base, bonus, formula: rule.kind === 'fixed' || bonus > 0 ? formula + halfNote : formula, minutes: null, board: null };
}

/**
 * 钟单的实际分钟：下钟 − 上钟 − 暂停的时间，四舍五入到分钟（与下钟日志同一算法）；没上钟的 0（TK6）；结账时还没下钟的算到截止时刻。
 * 暂停（包房终端，迁移 990，RT2）：暂停的时间不计入技师按分钟的提成
 */
export function sessionMinutes(startedAt: string | null, endedAt: string | null, fallbackAt: string, pausedSeconds: number | null = 0): number {
  if (!startedAt) return 0;
  const end = new Date(endedAt ?? fallbackAt).getTime();
  return Math.max(0, Math.round((end - new Date(startedAt).getTime() - Math.max(0, Number(pausedSeconds ?? 0)) * 1000) / 60_000));
}

/** 按分钟的提成，超出计划最多再算几分钟（店主 2027-01-02，JD2） */
export const COMMISSION_OVERRUN_MINUTES = 10;

/** 算提成用的一张钟单：起止、暂停，计划分钟（挂单时的，含加钟；取不到的不封顶），负责人最后一次补录 / 改小的分钟 */
export interface CommissionClock {
  startedAt: string | null;
  endedAt: string | null;
  pausedSeconds?: number | null;
  sessionPlanned?: number | null;
  adjustedMinutes?: number | null;
}

/**
 * 一张钟单算提成用多少分钟：已结账、未结账预估、技师手机端都走这一个函数。why 是计算式后面补的一句（照实际分钟算的没有）。
 *   · 漏起钟（原始 0 分钟）：负责人补录了几分钟就算几分钟，不封顶（TECH03，负责人核过的数）；
 *   · 有真实计时的：负责人改小过的按改小的，只会比实际少，不会多（店主 2027-01-02，JD2）；
 *   · cap（这一版规则要封顶）：最多算到计划 + 10 分钟——到点忘了、拖着不点下钟的，提成不跟着涨（JD2）
 */
export function commissionMinutes(s: CommissionClock, fallbackAt: string, cap: boolean): { minutes: number; why: string } {
  const actual = sessionMinutes(s.startedAt, s.endedAt, fallbackAt, s.pausedSeconds ?? 0);
  const adjusted = s.adjustedMinutes === null || s.adjustedMinutes === undefined ? null : Number(s.adjustedMinutes);
  if (actual === 0) return adjusted === null ? { minutes: 0, why: '' } : { minutes: adjusted, why: `（补录时长 ${adjusted} 分钟）` };
  const planned = Number(s.sessionPlanned ?? 0);
  const most = cap && planned > 0 ? planned + COMMISSION_OVERRUN_MINUTES : null;
  const used = adjusted !== null && adjusted < actual ? adjusted : actual;
  if (most !== null && used > most) return { minutes: most, why: `（这张钟单实际 ${actual} 分钟，最多算到计划 ${planned} + ${COMMISSION_OVERRUN_MINUTES} 分钟）` };
  return { minutes: used, why: used < actual ? `（这张钟单实际 ${actual} 分钟，已改为 ${used} 分钟）` : '' };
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
  SPA头疗: 'spa',
  头疗: 'spa',
  中医: 'spa',
  中医师: 'spa',
  足疗采耳: 'spa',
  康养: 'care',
  康美: 'care',
  足部疗愈: 'care',
  伊索足浴: 'care',
  包房足浴: 'care',
  足浴包房: 'care',
  大堂按摩: 'care',
  加项: 'care',
  小项: 'care',
  助浴: 'bath',
  泡池助浴: 'bath',
  助浴护理: 'bath',
  护理: 'bath',
  SPA: 'spa',
  面护: 'spa',
  头疗房: 'spa',
  采耳: 'spa',
  康疗: 'care',
  足疗: 'care',
};
const TANGQI_CARE_ITEMS = ['腿部经络疏通', '精致修脚'];

export function tangqiMinutePreset(
  items: readonly { id: number; name: string; category: string; roomGroupId?: number | null; technicianRequired: boolean; active?: boolean; deleted?: boolean }[],
  groups: readonly { id: number; name: string }[] = [],
): PerMinuteRules {
  const live = items.filter((i) => i.technicianRequired && i.active !== false && !i.deleted);
  const categories: Record<string, string> = {};
  const categoryIds: Record<string, string> = {};
  const groupIds = new Set(groups.map((g) => g.id));
  for (const g of groups) {
    const b = TANGQI_CATEGORIES[g.name];
    if (b) {
      categoryIds[String(g.id)] = b;
      categories[g.name] = b;
    }
  }
  const ungroupedPresent = new Set(live.filter((i) => groups.length === 0 || i.roomGroupId == null || !groupIds.has(i.roomGroupId)).map((i) => i.category));
  for (const [c, b] of Object.entries(TANGQI_CATEGORIES)) {
    if (ungroupedPresent.has(c) && !categories[c]) categories[c] = b;
  }
  if (groups.length === 0) {
    for (const i of live) {
      if (i.roomGroupId == null) continue;
      const b = TANGQI_CATEGORIES[i.category];
      if (b) categoryIds[String(i.roomGroupId)] = b;
    }
  }
  const own: Record<string, string> = {};
  for (const i of live) {
    const name = i.name.trim();
    const board = name.includes('坐洗') ? 'bath' : TANGQI_CARE_ITEMS.includes(name) ? 'care' : null;
    const inherited = (i.roomGroupId != null ? categoryIds[String(i.roomGroupId)] : undefined) ?? categories[i.category];
    if (board && inherited !== board) own[String(i.id)] = board;
  }
  return { boards: TANGQI_MINUTE_BOARDS.map((b) => ({ ...b })), categoryIds, categories, items: own };
}

/** 需要技师、在用、却没归板块的项目（后台列出来，TK5） */
export const unboardedItems = <T extends { id: number; category: string; roomGroupId?: number | null; technicianRequired: boolean; active: boolean; deleted?: boolean }>(
  rules: PerMinuteRules,
  items: readonly T[],
): T[] => items.filter((i) => i.technicianRequired && i.active && !i.deleted && !minuteBoardOf(rules, { itemId: i.id, roomGroupId: i.roomGroupId ?? null, category: i.category }));

export const describeCommissionBase = (b: CommissionBase) =>
  b.kind === 'percent'
    ? `售价的 ${(b.rateBp / 100).toFixed(b.rateBp % 100 ? 2 : 0)}%`
    : `每钟 ${PRICE_TIERS.filter((t) => b.perClock[t] !== undefined)
        .map((t) => `${{ standard: '标准', professional: '专业', premium: '资深' }[t]} ¥${(b.perClock[t]! / 100).toFixed(2)}`)
        .join(' / ')}`;

/** 按板块（按分钟 / 按钟固定混配）的规则写成一句（后台总览、历史版本） */
export const describePerMinute = (r: PerMinuteRules, callBonus?: number | null) => {
  const hasClock = r.boards.some((b) => boardUnitOf(b) === 'clock');
  const prefix = hasClock ? '按板块：' : '按分钟：';
  const body = r.boards
    .map((b) => {
      const unit = boardUnitOf(b) === 'clock' ? '/钟' : '/分钟';
      return b.professional === b.premium ? `${b.name} ${yuan2(b.professional)}${unit}` : `${b.name} 专业 ${yuan2(b.professional)} · 资深 ${yuan2(b.premium)}${unit}`;
    })
    .join('；');
  return `${prefix}${body}${callBonus && callBonus > 0 ? `；扩钟提成另加 ${yuan2(callBonus)}/钟` : ''}`;
};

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
  /** 全公司唯一按摩项目分类清单（MC3：按分钟提成按分类 ID 映射） */
  itemRoomGroups?: ItemRoomGroupOption[];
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

/** 现在点他，前面还有几位（正在做的、派了还没做的都算）、大约几点轮到；同一位客人自己的钟不算 */
export function aheadOf(
  techId: number,
  sessions: readonly Pick<BoardSession, 'technicianId' | 'visitId' | 'status' | 'plannedEnd' | 'minutes'>[],
  now: number,
  visitId: number | null = null,
): { n: number; serving: boolean; freeAt: number } {
  const mine = sessions.filter((s) => s.technicianId === techId && s.visitId !== visitId);
  const serving = mine.find((s) => s.status === 'serving');
  const from = serving?.plannedEnd ? Math.max(now, Date.parse(serving.plannedEnd)) : now;
  const waiting = mine.filter((s) => s !== serving).reduce((a, s) => a + s.minutes, 0);
  return { n: mine.length, serving: !!serving, freeAt: from + waiting * 60_000 };
}

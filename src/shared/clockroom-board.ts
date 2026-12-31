/**
 * 钟房看板（技师板块第 1 批，docs/TECH_1216.md 第 3 节）：不带界面的规矩——轮数、打白板、准备中的倒计时、缺技师、
 * 即将上班、能补的人。服务端（看板接口算缺技师）、钟房页、候钟大屏共用；都是纯函数，时刻一律由调用的地方按门店系统的钟给。
 * 决定见 docs/PENDING_DECISIONS.md「技师板块」JF2、JF4–JF8（待确认，先照推荐做）。
 */
import { techFilterOf, type BoardSession, type BoardTechnician, type ClockroomRules, type KindShortage } from './clockroom';
import { MOBILE_DISPATCH_ACCEPT_MINUTES, MOBILE_DISPATCH_START_MINUTES } from './tech-mobile';
import { canServe, type CallType, type Technician } from './technicians';
import type { PriceTier } from './catalog';

/** 上牌满几小时还是 0 轮算打白板（JF6；第 3 批做成后台可调前先用这个） */
export const WHITEBOARD_HOURS = 3;
/** 开工前几分钟算即将上班（JF8） */
export const UPCOMING_MINUTES = 60;
/** 缺技师等满几分钟变红、播报（JF2） */
export const SHORT_ALERT_MINUTES = 5;
/** 几分钟内下钟回队算「马上回来」（JF8 能补的人 ①） */
export const BACK_SOON_MINUTES = 10;
/** 接单剩几分钟标橙、起钟（到房）剩几分钟标橙（JF4） */
export const ACCEPT_WARN_MINUTES = 1;
export const START_WARN_MINUTES = 2;
/** 在钟上剩几分钟算即将结束 */
export const ENDING_SOON_MINUTES = 5;

/** 工种（没填的算一队「未分工种」，同钟房各队） */
export const kindName = (kind: string) => kind.trim() || '未分工种';
/** 这位技师在哪几个工种里（第 4 批，JF1）：主工种在前，再是兼做的 */
export const boardKindsOf = (t: { kind: string; extraKinds?: readonly string[] }) => [kindName(t.kind), ...(t.extraKinds ?? []).filter((k) => k && k !== t.kind.trim())];
/** 会不会做这个工种（主或兼） */
export const inKind = (t: { kind: string; extraKinds?: readonly string[] }, kind: string) => boardKindsOf(t).includes(kind);
/** 看板上的排位：「全部」页签是总排位，工种页签是本工种排位（第 4 批）；不在岗为 null */
export function boardPositionOf(t: Pick<BoardTechnician, 'kind' | 'position'> & Partial<Pick<BoardTechnician, 'totalPosition' | 'kindPositions'>>, kindTab: string | null): number | null {
  if (t.position === null) return null;
  if (kindTab === null) return t.totalPosition ?? t.position;
  if (kindTab === kindName(t.kind)) return t.position;
  return t.kindPositions?.[kindTab] ?? null;
}

const MINUTE = 60_000;

/** 今天几轮、其中点钟与 call 钟（扩钟）几轮（JF7：一张钟单一轮，加钟不另算） */
export function roundsOf(t: Pick<BoardTechnician, 'rounds'>): { total: number; picked: number } {
  const list = t.rounds ?? [];
  return { total: list.length, picked: list.filter((r) => r.callType !== 'rotation').length };
}

/** 到 now 为止今天在牌上的分钟数：接口给的是到 serverTime 的，此刻还在牌上的再加上 serverTime 到 now 这一段 */
export function onBoardMinutesAt(t: Pick<BoardTechnician, 'onBoardMinutes' | 'state'>, serverMs: number, now: number): number {
  const base = t.onBoardMinutes ?? 0;
  return t.state === 'on' ? base + Math.max(0, (now - serverMs) / MINUTE) : base;
}

/** 打白板（JF6）：在牌上、手上没钟、今天 0 轮，上牌累计满 3 小时（暂离、休假的时间不算） */
export function isWhiteboard(t: Pick<BoardTechnician, 'onBoardMinutes' | 'state' | 'rounds' | 'busy'>, serverMs: number, now: number, hours = WHITEBOARD_HOURS): boolean {
  if (t.state !== 'on' || t.busy || roundsOf(t).total > 0) return false;
  return onBoardMinutesAt(t, serverMs, now) >= hours * 60;
}

export type PrepStage = 'accept' | 'start' | 'arrive' | 'prep';
export const PREP_STAGE_LABELS: Record<PrepStage, string> = { accept: '待接单', start: '待起钟', arrive: '待到房', prep: '准备中' };

/** 一张派了还没上钟的钟单走到哪一步、离时限还有多久 */
export interface PrepLook {
  stage: PrepStage;
  /** 时限（毫秒） */
  deadline: number;
  /** 离时限还有多少毫秒（过了是负的） */
  left: number;
  tone: 'ok' | 'soon' | 'over';
  /** 0–1：时限用掉了多少 */
  progress: number;
}

/**
 * 准备中的倒计时（docs/TECH_1216.md 第 3.2 节，JF4、JF5）：手机端派单的先「待接单」（派单起 5 分钟，剩 1 分钟标橙），
 * 接了再「待起钟」（接单起 10 分钟，剩 2 分钟标橙）；泡池准备期的按准备截止；没开手机端的按「叫号 → 到房」的时限：
 * 看板带的 arriveMinutes（与服务端起钟超时同一个口径，JF5），老服务端没给的照叫号超时；从服务端给的 arriveFrom 起算（重叫过、接着前一钟派的从更晚的那一刻，
 * 与服务端起钟超时同一个起算点），手机端的接单、起钟截止照服务端记下的。
 * 不是待上钟的为 null。时限由调用的地方照后台「钟房提醒」传进来
 */
export function prepLook(
  s: Pick<BoardSession, 'status' | 'createdAt'> &
    Partial<Pick<BoardSession, 'prepUntil' | 'mobileDispatchStatus' | 'mobileAcceptedAt' | 'mobileAcceptDeadline' | 'mobileStartDeadline' | 'arriveFrom'>>,
  rules: Pick<ClockroomRules, 'callLateMinutes'>,
  now: number,
  limits: { acceptMinutes: number; startMinutes: number; acceptWarnMinutes?: number; startWarnMinutes?: number; arriveMinutes?: number } = {
    acceptMinutes: MOBILE_DISPATCH_ACCEPT_MINUTES,
    startMinutes: MOBILE_DISPATCH_START_MINUTES,
  },
): PrepLook | null {
  if (s.status !== 'waiting') return null;
  const created = Date.parse(s.createdAt);
  let stage: PrepStage;
  let from: number;
  let deadline: number;
  let warn: number;
  if (s.prepUntil) {
    stage = 'prep';
    from = created;
    deadline = Date.parse(s.prepUntil);
    warn = limits.startWarnMinutes ?? START_WARN_MINUTES;
  } else if (s.mobileDispatchStatus === 'pending' || s.mobileDispatchStatus === 'expired') {
    stage = 'accept';
    from = created;
    // 服务端派单时记下的接单截止（后台改了时限不影响已经派出去的）；老服务端没给的照派钟 + 时限
    deadline = s.mobileAcceptDeadline ? Date.parse(s.mobileAcceptDeadline) : created + limits.acceptMinutes * MINUTE;
    warn = limits.acceptWarnMinutes ?? ACCEPT_WARN_MINUTES;
  } else if (s.mobileDispatchStatus === 'accepted' && s.mobileAcceptedAt) {
    stage = 'start';
    from = Date.parse(s.mobileAcceptedAt);
    deadline = s.mobileStartDeadline ? Date.parse(s.mobileStartDeadline) : from + limits.startMinutes * MINUTE;
    warn = limits.startWarnMinutes ?? START_WARN_MINUTES;
  } else {
    stage = 'arrive';
    // 与服务端同一个起算点（重叫过、接着前一钟派的从更晚的那一刻算）；老服务端没给的照派钟
    from = s.arriveFrom ? Date.parse(s.arriveFrom) : created;
    deadline = from + (limits.arriveMinutes ?? rules.callLateMinutes) * MINUTE;
    warn = limits.startWarnMinutes ?? START_WARN_MINUTES;
  }
  const left = deadline - now;
  const span = Math.max(1, deadline - from);
  const over = left < 0 || s.mobileDispatchStatus === 'expired';
  return { stage, deadline, left, tone: over ? 'over' : left <= warn * MINUTE ? 'soon' : 'ok', progress: Math.min(1, Math.max(0, (now - from) / span)) };
}

type ShortTech = Pick<Technician, 'id' | 'kind' | 'active' | 'allItems' | 'skills' | 'skillItems' | 'grade'> &
  Partial<Pick<Technician, 'listed' | 'extraKinds'>> &
  Pick<BoardTechnician, 'state' | 'busy' | 'booking' | 'suspendedAt'>;
type ShortItem = { id: number; category: string; prices: { tier: PriceTier }[] };

/** 能马上派的：在牌上、手上没钟、没停牌、没被快到的预约锁住 */
export const idleNow = (t: Pick<BoardTechnician, 'state' | 'busy' | 'booking' | 'suspendedAt'>) => !t.suspendedAt && !t.busy && t.state === 'on' && !t.booking?.locked;

/**
 * 缺技师（JF2）：每一单按会做这个项目的在职技师里人数最多的工种归队（一样多按工种清单的先后）；没人会做的归「未分工种」。
 * 某工种等着派的单比能马上派的人多就缺：缺 = 单数 − 空闲人数。只列有单在等的工种，按清单先后。
 * 第 4 批（JF1「兼做的也算」）：归队时兼做的工种也计人数，空闲人数把兼做这个工种的也算上
 */
export function shortageByKind(
  techs: readonly ShortTech[],
  orders: readonly { itemId: number; since: string }[],
  items: ReadonlyMap<number, ShortItem>,
  tierByGrade: boolean,
  kindOrder: readonly string[] = [],
): KindShortage[] {
  const staff = techs.filter((t) => t.active && t.listed !== false);
  const rank = (k: string) => {
    const i = kindOrder.indexOf(k);
    return i < 0 ? kindOrder.length : i;
  };
  const byKind = new Map<string, { orders: number; since: number | null }>();
  for (const o of orders) {
    const item = items.get(o.itemId);
    const counts = new Map<string, number>();
    if (item) for (const t of staff) if (canServe(t, item, tierByGrade) === null) for (const k of boardKindsOf(t)) counts.set(k, (counts.get(k) ?? 0) + 1);
    const kind = [...counts.entries()].sort((a, b) => b[1] - a[1] || rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))[0]?.[0] ?? '未分工种';
    const cur = byKind.get(kind) ?? { orders: 0, since: null };
    const at = Date.parse(o.since);
    byKind.set(kind, { orders: cur.orders + 1, since: cur.since === null ? at : Math.min(cur.since, at) });
  }
  return [...byKind.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([kind, v]) => {
      const idle = staff.filter((t) => inKind(t, kind) && idleNow(t)).length;
      return { kind, orders: v.orders, idle, short: Math.max(0, v.orders - idle), since: v.since === null ? null : new Date(v.since).toISOString() };
    });
}

/** 缺了几分钟（从等得最久的那一单起） */
export const shortMinutes = (s: Pick<KindShortage, 'since'>, now: number) => (s.since ? Math.max(0, Math.floor((now - Date.parse(s.since)) / MINUTE)) : 0);

/** 离开工还有几分钟（门店时区的第几分钟）：班次跨零点的按一天 1440 分钟绕回 */
export const minutesUntil = (startMinute: number, nowMinute: number) => (startMinute - nowMinute + 1440) % 1440;

/** 即将上班（JF8）：今天排了班、还没上牌（未上牌、没排休、没停牌）、离开工不到 60 分钟的，开工早的在前 */
export function upcomingOf<T extends Pick<BoardTechnician, 'state' | 'shiftToday' | 'restToday' | 'suspendedAt' | 'active'>>(
  techs: readonly T[],
  nowMinute: number,
  within = UPCOMING_MINUTES,
): { t: T; inMinutes: number }[] {
  return techs
    .filter((t) => t.active && !t.suspendedAt && !t.restToday && t.state === 'off' && t.shiftToday)
    .map((t) => ({ t, inMinutes: minutesUntil(t.shiftToday!.startMinute, nowMinute) }))
    .filter((x) => x.inMinutes > 0 && x.inMinutes <= within)
    .sort((a, b) => a.inMinutes - b.inMinutes);
}

export type FillIn<T> = { t: T; why: 'back' | 'shift' | 'rest'; minutes: number };

/**
 * 缺技师时能补的人（docs/TECH_1216.md 第 3.2 节）：① 这个工种 10 分钟内下钟回队的；② 下一班开工前 60 分钟内的；③ 今天排休的。
 * 每一类里时间近的在前
 */
export function fillInsFor<T extends Pick<BoardTechnician, 'id' | 'kind' | 'state' | 'shiftToday' | 'restToday' | 'suspendedAt' | 'active' | 'busy'> & Partial<Pick<BoardTechnician, 'extraKinds'>>>(
  kind: string,
  techs: readonly T[],
  sessions: readonly Pick<BoardSession, 'technicianId' | 'status' | 'plannedEnd'>[],
  now: number,
  nowMinute: number,
  upcomingWithin = UPCOMING_MINUTES,
): FillIn<T>[] {
  // 第 4 批：兼做这个工种的也能补
  const mine = techs.filter((t) => inKind(t, kind) && t.active && !t.suspendedAt);
  const back: FillIn<T>[] = [];
  for (const t of mine) {
    const s = sessions.find((x) => x.technicianId === t.id && x.status === 'serving' && x.plannedEnd);
    if (!s || t.state !== 'on') continue;
    const left = Math.ceil((Date.parse(s.plannedEnd!) - now) / MINUTE);
    if (left <= BACK_SOON_MINUTES) back.push({ t, why: 'back', minutes: Math.max(0, left) });
  }
  const shift = upcomingOf(mine, nowMinute, upcomingWithin).map(({ t, inMinutes }) => ({ t, why: 'shift' as const, minutes: inMinutes }));
  const rest = mine.filter((t) => t.restToday && t.state === 'off').map((t) => ({ t, why: 'rest' as const, minutes: 0 }));
  return [...back.sort((a, b) => a.minutes - b.minutes), ...shift, ...rest];
}

/** 看板上分到哪一段（docs/TECH_1216.md 第 3.1 节）：准备（派了还没上钟）/ 等待（在排位里、暂离）/ 服务（在钟上）/ 没当班（休假、未上牌、停牌） */
export type BoardLane = 'prep' | 'wait' | 'serve' | 'off';
export function laneOf(t: Pick<BoardTechnician, 'suspendedAt' | 'busy' | 'state' | 'todayClocks'>): BoardLane {
  const f = techFilterOf(t);
  if (f === 'serving') return 'serve';
  if (f === 'waiting') return 'prep';
  if (f === 'idle' || f === 'rest') return 'wait';
  return 'off';
}

/** 今天上牌、回来、下牌、暂离、休假、停牌的钟房日志（按时间先后），算上牌时刻与在牌上的分钟数 */
export type BoardTimeEvent = { technicianId: number; kind: string; at: number };
const ON_KINDS = new Set(['sign_in', 'back']);
const OFF_KINDS = new Set(['sign_out', 'rest', 'leave', 'suspend']);

/**
 * 每位技师今天第一次上牌的时刻、到 at 为止在牌上一共几分钟（JF6 打白板的口径：暂离、下牌、休假、停牌的时间不算）。
 * 上牌、回来开始计，下牌、暂离、休假、停牌停；到 at 还在牌上的算到 at
 */
export function boardTimesOf(events: readonly BoardTimeEvent[], at: number): Map<number, { signedInAt: number | null; onBoardMinutes: number }> {
  const acc = new Map<number, { first: number | null; since: number | null; ms: number }>();
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    const cur = acc.get(e.technicianId) ?? { first: null, since: null, ms: 0 };
    if (ON_KINDS.has(e.kind)) {
      if (e.kind === 'sign_in' && cur.first === null) cur.first = e.at;
      if (cur.since === null) cur.since = e.at;
    } else if (OFF_KINDS.has(e.kind) && cur.since !== null) {
      cur.ms += Math.max(0, e.at - cur.since);
      cur.since = null;
    }
    acc.set(e.technicianId, cur);
  }
  const out = new Map<number, { signedInAt: number | null; onBoardMinutes: number }>();
  for (const [id, v] of acc) out.set(id, { signedInAt: v.first, onBoardMinutes: Math.floor((v.ms + (v.since !== null ? Math.max(0, at - v.since) : 0)) / MINUTE) });
  return out;
}

/** 上牌比班次开始晚了几分钟（负的是早到）：都按门店时区的第几分钟，跨零点的取离得近的那一边 */
export function lateMinutesOf(signInMinute: number, startMinute: number): number {
  const d = (signInMinute - startMinute + 1440) % 1440;
  return d <= 720 ? d : d - 1440;
}

// ───────────────────────── 技师查询（F8，docs/TECH_1216.md 第 3.4 节，JF20） ─────────────────────────

/** 今天的一钟 */
export interface TechLookupClock {
  sessionNo: string;
  callType: CallType;
  itemName: string;
  clocks: number;
  minutes: number;
  room: string | null;
  status: 'waiting' | 'serving' | 'done' | 'cancelled' | 'rejected';
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

/** 近 7 天里的一天 */
export interface TechLookupDay {
  date: string;
  /** 几轮（上了钟的钟单数） */
  rounds: number;
  /** 排休 */
  rest: boolean;
  /** 请假（批过的休假单，或钟房当天记的休假） */
  leave: boolean;
  signedInAt: string | null;
  /** 上牌比班次晚了几分钟（负的是早到）；没排班或没上牌为 null */
  lateMinutes: number | null;
}

/** 右栏「技师查询」：今天的班、近 7 天出勤、资料（只读，不加表） */
export interface TechLookup {
  technicianId: number;
  businessDate: string;
  shift: { name: string; startMinute: number; endMinute: number } | null;
  restToday: boolean;
  signedInAt: string | null;
  lateMinutes: number | null;
  clocks: TechLookupClock[];
  /** 旧的在前，最后一天是今天 */
  days: TechLookupDay[];
  profile: {
    hiredOn: string | null;
    star: number | null;
    /** 打码的手机号：只给有「维护技师名册」或「看技师电话」的（同名册，8.2.2）；完整的照旧逐个取、记审计 */
    phoneMasked: string | null;
  };
}

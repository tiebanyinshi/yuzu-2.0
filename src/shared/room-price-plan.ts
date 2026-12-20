// 房间价格表一行的收费方案（店主 2026-12-16，房间价格表设计稿（PR #719）第 4 节，第 5 批 5a）：6 种收法的类型、校验与算价纯函数。
// 5a 只是算法；5d 加字段；5e（5e-1 起）门店开关「新房费计价」打开以后开始计费的房按它收，结账、卡片、试算同一套（旧计费单照 @shared/room-fee-calc 收完）。
// 金额一律整数分；时间按整分钟（不满一分钟的秒舍去）；门店的日子与钟点按传进来的门店时区（APP_TIMEZONE），不按进程时区。
//   · 按摩后计时（JG3、JG4、JG5、JG18）：按摩期间不收；最后一位技师下钟后免费 N 分钟；到点前台点「还在」从免费结束那一刻起按小时，
//     整点后 10 分钟内不加收；过 0 点这一晚最多收过夜价（0 点前的也算在里面），管到次日 12:00，之后接着按小时。
//   · 按小时（JG5、FJ9）：起开价单独一格；起开用完每小时加收，整点后 10 分钟内不加收；累计到封顶按封顶，封顶时长用完接着按小时、再满再封。
//   · 只卖套餐（FJ10、FJ50）：开房选一档只升不降；超出宽限升到盖得住的一档，超过最长一档按最长一档收几轮、零头加盖得住的最便宜一档。
//   · 客房（JG7）：钟点超时 15 分钟宽限后每小时加，加到过夜价改按过夜；过夜管到次日 12:00，12:00 以后的半天 / 一晚照 FJ44 由现有客房规则算。
//   · 按人按小时（JG8）：每张手牌从登记到移出各算各的（起开 + 之后每小时），相加。
import { formatYuan, type Cents } from './money';
import { businessDateOf, calendarDateOf, clockTextOf, zonedTime } from './business-date';
import { billedHours } from './room-fee-calc';
import { feePackagesProblem, MAX_GRACE_MINUTES, MAX_PACKAGE_HOURS, MAX_ROOM_FEE } from './room-fees';

export const ROOM_PRICE_MODES = ['massage', 'hourly', 'package', 'hotel', 'person', 'free'] as const;
export type RoomPriceMode = (typeof ROOM_PRICE_MODES)[number];
export const ROOM_PRICE_MODE_LABELS: Record<RoomPriceMode, string> = {
  massage: '按摩后计时',
  hourly: '按小时',
  package: '只卖套餐',
  hotel: '客房',
  person: '按人按小时',
  free: '不收',
};

/** 一档套餐：几小时多少钱（分） */
export interface RoomPriceTier {
  hours: number;
  price: number;
}

/**
 * 一行的收费方案（5a 算价、5b 读表、5d 存库共用这一个类型；没填的格子可以不写，也可以是 null / 空数组）。
 * 存库、读表出来的是 RoomPricePlanFull：每一格都在，没填的为 null、套餐为空数组。
 */
export interface RoomPricePlan {
  mode: RoomPriceMode;
  freeMinutes?: number | null; // massage：最后一位技师下钟后免费几分钟（默认 30）
  hourPrice?: number | null; // 分。massage/hourly 之后每小时；hotel 超时每小时；person 之后每人每小时
  startPrice?: number | null; // 分。hourly 起开；hotel 钟点价；person 每人起开
  startHours?: number | null; // hourly 起开管几小时；hotel 钟点几小时；person 起开几小时
  capPrice?: number | null; // 分。hourly 封顶
  capHours?: number | null; // hourly 封顶管几小时
  overnightPrice?: number | null; // 分。massage 0 点后过夜价；hotel 过夜价；hourly 写纯数字的过夜价（JG26、JG28 第 1 条：过 0 点这一晚最多收它）
  tiers?: RoomPriceTier[] | null; // package 套餐档（分）
  graceMinutes?: number | null; // 整点后几分钟不加收（默认 10）；hotel 钟点超时宽限（默认 15）
}

/** 每一格都在的样子（存库、读表、导出用）：没填的为 null，套餐为空数组 */
export type RoomPricePlanFull = { [K in keyof RoomPricePlan]-?: Exclude<RoomPricePlan[K], undefined> } & { tiers: RoomPriceTier[] };

/** 补齐成每一格都在的样子；套餐按小时数从少到多 */
export function fullPricePlan(plan: RoomPricePlan): RoomPricePlanFull {
  return {
    mode: plan.mode,
    freeMinutes: plan.freeMinutes ?? null,
    hourPrice: plan.hourPrice ?? null,
    startPrice: plan.startPrice ?? null,
    startHours: plan.startHours ?? null,
    capPrice: plan.capPrice ?? null,
    capHours: plan.capHours ?? null,
    overnightPrice: plan.overnightPrice ?? null,
    tiers: [...(plan.tiers ?? [])].map((t) => ({ hours: t.hours, price: t.price })).sort((a, b) => a.hours - b.hours),
    graceMinutes: plan.graceMinutes ?? null,
  };
}

/** 两份方案一样不一样（没填与 null 算一样） */
export function samePricePlan(a: RoomPricePlan, b: RoomPricePlan): boolean {
  return JSON.stringify(fullPricePlan(a)) === JSON.stringify(fullPricePlan(b));
}

/** 下钟后免费几分钟默认 30（JG3）；整点后不加收默认 10 分钟（JG5）；客房钟点超时宽限默认 15 分钟（JG7） */
export const DEFAULT_FREE_MINUTES = 30;
export const DEFAULT_PLAN_GRACE_MINUTES = 10;
export const DEFAULT_HOTEL_PLAN_GRACE_MINUTES = 15;
/** 免费分钟最多 3 小时；起开、封顶、钟点最多 72 小时（与套餐时长一样） */
export const MAX_FREE_MINUTES = 180;
export const MAX_PLAN_HOURS = MAX_PACKAGE_HOURS;
/** 过夜（按摩后计时 0 点后、客房过夜）管到次日几点：12:00 */
export const OVERNIGHT_UNTIL_HOUR = 12;
/** 最长算 90 天；再长多半是时刻不对 */
export const MAX_PLAN_MINUTES = 90 * 24 * 60;

const MINUTE_MS = 60_000;

// ───────────────────────── 校验 ─────────────────────────

type PlanField = Exclude<keyof RoomPricePlan, 'mode'>;

const FIELD_LABELS: Record<PlanField, string> = {
  freeMinutes: '下钟后免费几分钟',
  hourPrice: '之后每小时',
  startPrice: '起开价',
  startHours: '起开几小时',
  capPrice: '封顶价',
  capHours: '封顶几小时',
  overnightPrice: '过夜价',
  tiers: '套餐档',
  graceMinutes: '整点后几分钟不加收',
};

/** 每种收法能填的格子；别的格子填了报错（填错了收法多半是表看错了） */
const FIELDS_BY_MODE: Record<RoomPriceMode, readonly PlanField[]> = {
  massage: ['freeMinutes', 'hourPrice', 'overnightPrice', 'graceMinutes'],
  hourly: ['startPrice', 'startHours', 'hourPrice', 'capPrice', 'capHours', 'overnightPrice', 'graceMinutes'],
  package: ['tiers', 'graceMinutes'],
  hotel: ['startPrice', 'startHours', 'hourPrice', 'overnightPrice', 'graceMinutes'],
  person: ['startPrice', 'startHours', 'hourPrice', 'graceMinutes'],
  free: [],
};

/** 填了没有：null、没写、空的套餐都算没填 */
const isSet = (v: unknown) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0);
const priceOk = (c: unknown): c is Cents => typeof c === 'number' && Number.isInteger(c) && c >= 1 && c <= MAX_ROOM_FEE;
const intIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const PRICE_RANGE = '要在 ¥0.01 到 ¥100,000 之间';

/** 这一行的收费方案哪里不对（该填的没填、金额不是整数分、时长不是整数、套餐越长越贵……）；没问题返回 null */
export function roomPricePlanProblem(plan: RoomPricePlan): string | null {
  if (!ROOM_PRICE_MODES.includes(plan.mode)) return '「怎么收」只能是按摩后计时、按小时、只卖套餐、客房、按人按小时、不收';
  const label = ROOM_PRICE_MODE_LABELS[plan.mode];
  const allowed = FIELDS_BY_MODE[plan.mode];
  for (const f of Object.keys(FIELD_LABELS) as PlanField[]) {
    if (isSet(plan[f]) && !allowed.includes(f)) return `${label}的房不填「${FIELD_LABELS[f]}」`;
  }
  const need = (f: PlanField) => (isSet(plan[f]) ? null : `${label}的房要填「${FIELD_LABELS[f]}」`);
  const price = (f: PlanField) => (isSet(plan[f]) && !priceOk(plan[f]) ? `「${FIELD_LABELS[f]}」${PRICE_RANGE}` : null);
  const hours = (f: PlanField) => (isSet(plan[f]) && !intIn(plan[f], 1, MAX_PLAN_HOURS) ? `「${FIELD_LABELS[f]}」是 1–${MAX_PLAN_HOURS} 的整小时` : null);
  const pair = (a: PlanField, b: PlanField) => (isSet(plan[a]) !== isSet(plan[b]) ? `「${FIELD_LABELS[a]}」和「${FIELD_LABELS[b]}」要一起填` : null);
  if (isSet(plan.graceMinutes) && !intIn(plan.graceMinutes, 0, MAX_GRACE_MINUTES)) return `「${FIELD_LABELS.graceMinutes}」是 0–${MAX_GRACE_MINUTES} 的整分钟`;
  if (isSet(plan.freeMinutes) && !intIn(plan.freeMinutes, 0, MAX_FREE_MINUTES)) return `「${FIELD_LABELS.freeMinutes}」是 0–${MAX_FREE_MINUTES} 的整分钟`;
  const first = (...checks: (string | null)[]) => checks.find((c) => c !== null) ?? null;
  switch (plan.mode) {
    case 'free':
      return null;
    case 'massage':
      return first(need('hourPrice'), price('hourPrice'), price('overnightPrice')) ?? (isSet(plan.overnightPrice) && plan.overnightPrice! <= plan.hourPrice! ? '过夜价要比每小时贵' : null);
    case 'hourly': {
      const basic = first(
        need('hourPrice'),
        price('hourPrice'),
        pair('startPrice', 'startHours'),
        price('startPrice'),
        hours('startHours'),
        pair('capPrice', 'capHours'),
        price('capPrice'),
        hours('capHours'),
        price('overnightPrice'),
      );
      if (basic) return basic;
      if (isSet(plan.capPrice) && isSet(plan.overnightPrice)) return '按小时的房封顶和过夜价只填一样';
      if (isSet(plan.capPrice)) {
        if (isSet(plan.startHours) && plan.capHours! <= plan.startHours!) return '封顶的小时数要比起开的多';
        if (isSet(plan.startPrice) && plan.capPrice! <= plan.startPrice!) return '封顶价要比起开价贵';
        if (plan.capPrice! <= plan.hourPrice!) return '封顶价要比每小时贵';
      }
      // 过夜价（JG28 第 1 条）：开始计费那一刻先挂起开（至少一小时），过 0 点这一晚最多收过夜价；过夜价不比它贵，
      // 结账时已挂的起开就比应收多、退不回来（Codex 审查 #758），所以过夜价要比起开价、每小时都贵
      if (isSet(plan.overnightPrice)) {
        if (isSet(plan.startPrice) && plan.overnightPrice! <= plan.startPrice!) return '过夜价要比起开价贵';
        if (plan.overnightPrice! <= plan.hourPrice!) return '过夜价要比每小时贵';
      }
      return null;
    }
    case 'package': {
      const tiers = plan.tiers ?? [];
      if (!tiers.length) return '只卖套餐的房至少填一档套餐';
      return feePackagesProblem(tiers);
    }
    case 'hotel':
      return (
        first(need('startPrice'), need('startHours'), need('overnightPrice'), price('startPrice'), hours('startHours'), price('overnightPrice'), price('hourPrice')) ??
        (plan.overnightPrice! <= plan.startPrice! ? '过夜价要比钟点价贵' : null)
      );
    case 'person':
      return first(need('startPrice'), need('startHours'), need('hourPrice'), price('startPrice'), hours('startHours'), price('hourPrice'));
  }
}

/** 整点后几分钟不加收（客房是钟点超时宽限）：没填按默认 */
export function planGraceMinutes(plan: RoomPricePlan): number {
  return plan.graceMinutes ?? (plan.mode === 'hotel' ? DEFAULT_HOTEL_PLAN_GRACE_MINUTES : DEFAULT_PLAN_GRACE_MINUTES);
}

/** 按摩后计时下钟后免费几分钟：没填按默认 30 */
export function planFreeMinutes(plan: RoomPricePlan): number {
  return plan.freeMinutes ?? DEFAULT_FREE_MINUTES;
}

// ───────────────────────── 时间线 ─────────────────────────

/** 一段时间；endMs 为 null 表示还没完（上着钟、手牌还在房里） */
export interface PlanInterval {
  startMs: number;
  endMs: number | null;
}

/** 这间房从开始到现在（或客人走）发生了什么；算价按 endMs 截止 */
export type RoomPriceTimeline =
  /** 按摩后计时：每位技师上下钟的区间（几位同时上钟的可以重叠）；前台点「还在」的时刻 */
  | { mode: 'massage'; services: readonly PlanInterval[]; stillHereAt: readonly number[] }
  /** 按小时：开房（开始计费）的时刻 */
  | { mode: 'hourly'; startMs: number }
  /** 只卖套餐：开房的时刻、开房选的那一档（几小时） */
  | { mode: 'package'; startMs: number; tierHours: number }
  /** 客房：入住时选的钟点 / 过夜、入住的时刻 */
  | { mode: 'hotel'; stay: 'clock' | 'night'; checkInMs: number }
  /** 按人按小时：每张手牌登记与移出的时刻 */
  | { mode: 'person'; bands: readonly ({ band: string } & PlanInterval)[] }
  | { mode: 'free' };

/** 门店时区（APP_TIMEZONE）与营业日几点切换（客房「次日 12:00」按入住的营业日算，与 @shared/rooms 一样） */
export interface PlanClock {
  timeZone: string;
  businessStartHour: number;
}

/**
 * 按摩后计时：已在计费又上钟怎么办（JG18，待店主确认）。
 * 'pause'（默认，JG18）：上钟期间不计，下钟后再免费 N 分钟、到点再确认一次；'continue'（FJ33）：一旦开始计费一直算到走。
 */
export type ReserviceRule = 'pause' | 'continue';
export const DEFAULT_RESERVICE_RULE: ReserviceRule = 'pause';

export interface PlanQuoteOptions {
  reservice?: ReserviceRule;
}

/**
 * 一条说明：none 不收；free 免费（按摩中、下钟后免费）；hourly 按小时；start 起开；cap 封顶；night 过夜封顶 / 客房过夜；
 * tier 套餐档；clock 客房钟点；overtime 客房超时；person 一张手牌
 */
export type PlanLineKind = 'none' | 'free' | 'hourly' | 'start' | 'cap' | 'night' | 'tier' | 'clock' | 'overtime' | 'person';

export interface PlanLine {
  kind: PlanLineKind;
  /** 「22:30–23:00 下钟后免费」「起开 2 小时 ¥188」「23:00–次日 12:00 过夜 ¥499（按小时 ¥968）」 */
  text: string;
  amount: Cents;
  /** 收几小时（按小时、超时）或几份（套餐档）；说明行为 0 */
  count: number;
  /** 这一段从几点到几点（能说清的才有） */
  fromMs: number | null;
  toMs: number | null;
  /** 按人按小时：哪张手牌 */
  band?: string;
}

export interface PlanQuote {
  amount: Cents;
  lines: PlanLine[];
  /** 按摩后计时：免费到点了、前台还没点「还在」或「已走」（卡片变红、进「待确认」）；系统不自己扣钱 */
  pending: boolean;
  /** 现在这一段到几点：免费到几点、套餐档 / 钟点到几点、过夜到次日 12:00；没有的为 null */
  untilMs: number | null;
  /** 客房：钟点超时转了过夜 */
  overnight: boolean;
  /**
   * 客房过夜：过了次日 12:00 还没退房，12:00 以后的半天 / 一晚照 FJ44 由现有客房规则（@shared/rooms roomDues）算，
   * 这里只算到 12:00，从哪一刻起留给客房规则；没过的为 null
   */
  restFromMs: number | null;
}

const yuan = (c: Cents) => formatYuan(c).replace(/\.00$/, '');
const minutesBetween = (a: number, b: number) => Math.max(0, Math.floor((b - a) / MINUTE_MS));

function line(kind: PlanLineKind, text: string, amount: Cents, count = 0, fromMs: number | null = null, toMs: number | null = null): PlanLine {
  return { kind, text, amount, count, fromMs, toMs };
}

function quoteOf(lines: PlanLine[], extra: Partial<PlanQuote> = {}): PlanQuote {
  return { amount: lines.reduce((s, l) => s + l.amount, 0), lines, pending: false, untilMs: null, overnight: false, restFromMs: null, ...extra };
}

/** 「HH:MM」，跟 from 不是同一天（门店时区）的写「次日 HH:MM」「12-18 HH:MM」 */
function clockText(at: number, tz: string, from: number | null = null): string {
  const t = clockTextOf(at, tz);
  if (from === null) return t;
  const [d0, d1] = [calendarDateOf(from, tz), calendarDateOf(at, tz)];
  if (d0 === d1) return t;
  return d1 === plusDays(d0, 1) ? `次日 ${t}` : `${d1.slice(5)} ${t}`;
}

function plusDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

const span = (a: number, b: number, tz: string) => `${clockText(a, tz)}–${clockText(b, tz, a)}`;

// ───────────────────────── 按摩后计时 ─────────────────────────

/** 把几位技师的上钟区间并成「有人在上钟」的几段（按先后，截到 endMs） */
function busyBlocks(services: readonly PlanInterval[], endMs: number): { startMs: number; endMs: number; open: boolean }[] {
  const list = services
    .filter((s) => s.startMs < endMs)
    .map((s) => ({ startMs: s.startMs, endMs: s.endMs === null || s.endMs > endMs ? endMs : s.endMs, open: s.endMs === null || s.endMs > endMs }))
    .sort((a, b) => a.startMs - b.startMs);
  const out: typeof list = [];
  for (const s of list) {
    const last = out.at(-1);
    if (last && s.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, s.endMs);
      last.open = last.open || s.open;
    } else out.push({ ...s });
  }
  return out;
}

function massageQuote(plan: RoomPricePlan, t: Extract<RoomPriceTimeline, { mode: 'massage' }>, endMs: number, clock: PlanClock, rule: ReserviceRule): PlanQuote | string {
  const tz = clock.timeZone;
  for (const s of t.services) if (s.endMs !== null && s.endMs < s.startMs) return '下钟的时刻不能早于上钟';
  const blocks = busyBlocks(t.services, endMs);
  if (!blocks.length) return '还没上过钟';
  const free = planFreeMinutes(plan) * MINUTE_MS;
  const lines: PlanLine[] = [];
  /** 计费的几段（从免费结束那一刻到再上钟或走） */
  const billable: { startMs: number; endMs: number }[] = [];
  let pending = false;
  let untilMs: number | null = null;
  for (const [i, b] of blocks.entries()) {
    if (b.open) {
      lines.push(line('free', `${clockText(b.startMs, tz)} 起上钟中，不收`, 0, 0, b.startMs, null));
      break;
    }
    const freeEnd = b.endMs + free;
    const next = blocks[i + 1]?.startMs ?? endMs;
    if (next <= freeEnd) {
      lines.push(line('free', `${span(b.endMs, next, tz)} 下钟后免费`, 0, 0, b.endMs, next));
      if (i === blocks.length - 1) untilMs = freeEnd;
      continue;
    }
    lines.push(line('free', `${span(b.endMs, freeEnd, tz)} 下钟后免费`, 0, 0, b.endMs, freeEnd));
    // 免费到点前台点「还在」才算，从免费结束那一刻起（JG3）；没点「还在」的不收（点「已走」、或还没点）
    const confirmed = t.stillHereAt.some((at) => at >= freeEnd && at <= next);
    if (!confirmed) {
      if (i === blocks.length - 1) pending = true;
      continue;
    }
    // JG18（待确认）：已在计费又上钟——'pause' 上钟期间不计、下钟后再免费再确认（接着看下一段）；'continue'（FJ33）一直算到走
    if (rule === 'continue') {
      billable.push({ startMs: freeEnd, endMs });
      break;
    }
    billable.push({ startMs: freeEnd, endMs: next });
  }
  lines.push(...massageBillLines(plan, billable, clock));
  return quoteOf(lines, { pending, untilMs });
}

/**
 * 计费的几段按小时收、过 0 点封顶：门店时区里某天 0:00–12:00 有计费的，这一晚从上一刀（上一晚的 12:00，没有就是开始计费）
 * 收到这天 12:00，最多收过夜价（0 点前的也算在里面）；最后一晚 12:00 以后接着按小时。每一刀里的分钟合起来按整点算（整点后不加收）。
 * 当天 0 点以后才开始计费、到次日 0 点也没再过的（只有当天这一刀）：这一晚按小时没到过夜价就不在 12:00 切开，连着取整
 *（JG53，店主 2026-12-18，#812）；过了 0 点的照上面切。
 */
function massageBillLines(plan: RoomPricePlan, billable: readonly { startMs: number; endMs: number }[], clock: PlanClock): PlanLine[] {
  const segs = billable.filter((s) => s.endMs > s.startMs);
  if (!segs.length) return [];
  const tz = clock.timeZone;
  const hour = plan.hourPrice!;
  const grace = planGraceMinutes(plan);
  const first = segs[0]!.startMs;
  const last = segs.at(-1)!.endMs;
  // 哪几晚：某天 0:00–12:00 跟计费的几段有重叠
  const cuts: number[] = [];
  for (let d = calendarDateOf(first, tz); ; d = plusDays(d, 1)) {
    const from = zonedTime(d, 0, 0, tz).getTime();
    if (from >= last) break;
    const noon = zonedTime(d, OVERNIGHT_UNTIL_HOUR, 0, tz).getTime();
    if (isSet(plan.overnightPrice) && segs.some((s) => s.startMs < noon && s.endMs > from)) cuts.push(noon);
  }
  const lines: PlanLine[] = [];
  let from = first;
  /** 从上一刀算到 to：这一晚（night）按小时超过过夜价的写过夜、返回 true；别的只在 commit 时照按小时写 */
  const piece = (to: number, night: boolean, commit: boolean): boolean => {
    const ms = segs.reduce((sum, s) => sum + Math.max(0, Math.min(s.endMs, to) - Math.max(s.startMs, from)), 0);
    const minutes = Math.floor(ms / MINUTE_MS);
    const h = billedHours(minutes, grace);
    const hourly = h * hour;
    const capped = night && hourly > plan.overnightPrice!;
    if (!capped && !commit) return false;
    // 一刀里实际计费的头尾（中间又上钟停过的照样从头写到尾）
    const a = Math.max(from, segs.find((s) => s.endMs > from)!.startMs);
    const b = Math.min(to, [...segs].reverse().find((s) => s.startMs < to)!.endMs);
    if (capped) {
      lines.push(line('night', `${span(a, b, tz)} 过夜 ${yuan(plan.overnightPrice!)}（按小时 ${yuan(hourly)}）`, plan.overnightPrice!, 1, a, b));
    } else if (h > 0) {
      lines.push(line('hourly', `${span(a, b, tz)} ${h} 小时 ${yuan(hourly)}`, hourly, h, a, b));
    } else if (minutes > 0) {
      lines.push(line('hourly', `${span(a, b, tz)} ${minutes} 分钟，整点后 ${grace} 分钟内不加收`, 0, 0, a, b));
    }
    return capped;
  };
  // JG53：只有当天这一刀（当天 0 点以后开始、没再过 0 点）的，没到过夜价不切、连着算；别的照旧每晚 12:00 切开。
  // 「当天」是门店时区的自然日（0 点切，跟过 0 点、过夜价一个口径），不是营业日切换点（R43）
  const sameDay = cuts.length === 1 && cuts[0] === zonedTime(calendarDateOf(first, tz), OVERNIGHT_UNTIL_HOUR, 0, tz).getTime();
  for (const noon of cuts) if (piece(noon, true, !sameDay) || !sameDay) from = noon;
  if (last > from) piece(last, false, true);
  return lines;
}

// ───────────────────────── 按小时 ─────────────────────────

/** 按小时的一段 minutes 分钟：withStart 带起开（没设起开的至少收一小时，FJ50），满封顶按封顶、封顶用完接着按小时 */
function hourlyLines(plan: RoomPricePlan, minutes: number, withStart: boolean): PlanLine[] {
  const grace = planGraceMinutes(plan);
  const hour = plan.hourPrice!;
  const startH = withStart ? (plan.startHours ?? 0) : 0;
  const capH = plan.capHours ?? 0;
  const natural = billedHours(minutes, grace);
  const total = withStart ? Math.max(natural, startH, 1) : natural;
  const lines: PlanLine[] = [];
  /** 一段 h 小时：第一段带起开，满封顶按封顶 */
  const block = (h: number, first: boolean, round: number) => {
    const extra = first && startH ? Math.max(0, h - startH) : h;
    const base = first && startH ? plan.startPrice! : 0;
    const sum = base + extra * hour;
    if (capH && sum >= plan.capPrice!) {
      lines.push(line('cap', `${round > 0 ? '又' : ''}${h} 小时封顶 ${yuan(plan.capPrice!)}（按小时 ${yuan(sum)}）`, plan.capPrice!, h));
      return;
    }
    if (base) lines.push(line('start', `起开 ${startH} 小时 ${yuan(base)}`, base, startH));
    if (extra) lines.push(line('hourly', `${base ? '之后 ' : ''}${extra} 小时 ${yuan(extra * hour)}`, extra * hour, extra));
  };
  if (!capH) block(total, true, 0);
  else {
    let left = total;
    for (let round = 0; left > 0; round += 1) {
      const h = Math.min(left, capH);
      block(h, round === 0, round);
      left -= h;
    }
  }
  return lines;
}

function hourlyQuote(plan: RoomPricePlan, startMs: number, endMs: number, clock: PlanClock): PlanQuote {
  if (!isSet(plan.overnightPrice)) return quoteOf(hourlyLines(plan, minutesBetween(startMs, endMs), true));
  // 写了纯数字过夜价的（JG26、JG28 第 1 条，待确认）：照按摩后计时的过 0 点（第 4.1 节第 5 条）——门店时区里某天 0:00–12:00 有计费的，
  // 这一晚从上一刀（上一晚的 12:00，没有就是开房）收到这天 12:00，最多收过夜价（0 点前的、起开都算在里面）；最后一晚 12:00 以后接着按小时、不再起开
  // 当天 0 点以后开、没再过 0 点的，没到过夜价不在 12:00 切开（JG53）
  const tz = clock.timeZone;
  const noons: number[] = [];
  for (let d = calendarDateOf(startMs, tz); ; d = plusDays(d, 1)) {
    const midnight = zonedTime(d, 0, 0, tz).getTime();
    if (midnight >= endMs) break;
    const noon = zonedTime(d, OVERNIGHT_UNTIL_HOUR, 0, tz).getTime();
    if (noon > startMs) noons.push(noon);
  }
  if (!noons.length) return quoteOf(hourlyLines(plan, minutesBetween(startMs, endMs), true));
  const lines: PlanLine[] = [];
  let from = startMs;
  /** 从上一刀算到 to：这一晚（night）按小时（含起开）超过过夜价的写过夜、返回 true；别的只在 commit 时照按小时写 */
  const piece = (to: number, night: boolean, commit: boolean): boolean => {
    const part = hourlyLines(plan, minutesBetween(from, to), from === startMs);
    const sum = part.reduce((s, l) => s + l.amount, 0);
    const capped = night && sum > plan.overnightPrice!;
    if (capped) {
      lines.push(line('night', `${span(from, to, tz)} 过夜 ${yuan(plan.overnightPrice!)}（按小时 ${yuan(sum)}）`, plan.overnightPrice!, 1, from, to));
    } else if (commit) {
      // 头一条写上这一刀从几点到几点
      for (const [i, l] of part.entries()) lines.push({ ...l, text: i === 0 ? `${span(from, to, tz)} ${l.text}` : l.text, fromMs: from, toMs: to });
    }
    return capped;
  };
  // JG53（店主 2026-12-18，#812）：当天 0 点以后开的、没再过 0 点的（只有当天这一刀），没到过夜价不切、连着按小时；别的照旧每晚 12:00 切开。
  // 「当天」是门店时区的自然日（0 点切），不是营业日切换点（R43）
  const sameDay = noons.length === 1 && noons[0] === zonedTime(calendarDateOf(startMs, tz), OVERNIGHT_UNTIL_HOUR, 0, tz).getTime();
  for (const noon of noons) {
    // 还没到这一晚的 12:00：这一晚到现在为止最多收过夜价
    const to = Math.min(noon, endMs);
    if (piece(to, true, !sameDay) || !sameDay) from = to;
    if (noon >= endMs) break;
  }
  if (endMs > from) piece(endMs, false, true);
  return quoteOf(lines, { untilMs: noons.find((n) => n >= endMs) ?? null });
}

// ───────────────────────── 只卖套餐 ─────────────────────────

function packageQuote(plan: RoomPricePlan, startMs: number, tierHours: number, endMs: number): PlanQuote | string {
  const tiers = [...plan.tiers!].sort((a, b) => a.hours - b.hours);
  if (!tiers.some((x) => x.hours === tierHours)) return `没有 ${tierHours} 小时的档`;
  const used = minutesBetween(startMs, endMs);
  // 超出选的档在宽限内不升档（FJ50）
  const billable = Math.max(0, used - planGraceMinutes(plan));
  const longest = tiers.at(-1)!;
  const lines: PlanLine[] = [];
  const add = (x: { hours: number; price: number }, count: number, note = '') =>
    lines.push(line('tier', `${x.hours} 小时档 ${yuan(x.price)}${count > 1 ? ` × ${count}` : ''}${note}`, x.price * count, count));
  let until: number;
  if (billable <= longest.hours * 60) {
    // 只升不降：从选的那一档往上找盖得住的
    const x = tiers.find((y) => y.hours >= tierHours && y.hours * 60 >= billable)!;
    add(x, 1, x.hours > tierHours ? `（选的 ${tierHours} 小时档超时升档）` : '');
    until = x.hours * 60;
  } else {
    const blocks = Math.floor(billable / (longest.hours * 60));
    const rest = billable - blocks * longest.hours * 60;
    add(longest, blocks);
    until = blocks * longest.hours * 60;
    if (rest > 0) {
      // 零头加盖得住的最便宜一档（一样便宜取短的）
      let pick: { hours: number; price: number } | null = null;
      for (const x of tiers) if (x.hours * 60 >= rest && (!pick || x.price < pick.price)) pick = x;
      add(pick!, 1);
      until += pick!.hours * 60;
    }
  }
  return quoteOf(lines, { untilMs: until > used ? startMs + until * MINUTE_MS : null });
}

// ───────────────────────── 客房 ─────────────────────────

/** 入住那一晚管到几点：入住的营业日的次日 12:00（凌晨入住算前一晚，与 @shared/rooms 一样按营业日） */
function overnightNoon(checkInMs: number, clock: PlanClock): number {
  const night = businessDateOf(new Date(checkInMs), clock.timeZone, clock.businessStartHour);
  return zonedTime(plusDays(night, 1), OVERNIGHT_UNTIL_HOUR, 0, clock.timeZone).getTime();
}

function hotelQuote(plan: RoomPricePlan, t: Extract<RoomPriceTimeline, { mode: 'hotel' }>, endMs: number, clock: PlanClock): PlanQuote {
  const tz = clock.timeZone;
  const nightPrice = plan.overnightPrice!;
  const night = (overnight: boolean, note: string) => {
    const noon = overnightNoon(t.checkInMs, clock);
    const lines = [line('night', `过夜 ${yuan(nightPrice)}${note}，管到 ${clockText(noon, tz, t.checkInMs)}`, nightPrice, 1, t.checkInMs, noon)];
    const over = endMs > noon;
    if (over) lines.push(line('none', `${clockText(noon, tz, t.checkInMs)} 以后照客房退房规则另算`, 0));
    return quoteOf(lines, { overnight, untilMs: noon, restFromMs: over ? noon : null });
  };
  if (t.stay === 'night') return night(false, '');
  const used = minutesBetween(t.checkInMs, endMs);
  const grace = planGraceMinutes(plan);
  const clockH = plan.startHours!;
  const over = used - clockH * 60;
  const clockLine = line('clock', `钟点 ${clockH} 小时 ${yuan(plan.startPrice!)}`, plan.startPrice!, clockH, t.checkInMs, t.checkInMs + clockH * 60 * MINUTE_MS);
  // 超时在宽限内不加收（正好宽限分钟也不加）
  if (over <= grace) return quoteOf([clockLine], { untilMs: t.checkInMs + clockH * 60 * MINUTE_MS });
  // 没填超时每小时的，过了宽限直接转过夜（FJ11）
  if (!isSet(plan.hourPrice)) return night(true, `（钟点超时转过夜）`);
  const h = billedHours(over, grace);
  const sum = plan.startPrice! + h * plan.hourPrice!;
  // 加到过夜价改按过夜
  if (sum >= nightPrice) return night(true, `（钟点 ${yuan(plan.startPrice!)} + 超时 ${h} 小时 ${yuan(h * plan.hourPrice!)} 到了过夜价，转过夜）`);
  return quoteOf([clockLine, line('overtime', `超时 ${h} 小时 ${yuan(h * plan.hourPrice!)}`, h * plan.hourPrice!, h)]);
}

// ───────────────────────── 按人按小时 ─────────────────────────

function personQuote(plan: RoomPricePlan, t: Extract<RoomPriceTimeline, { mode: 'person' }>, endMs: number, clock: PlanClock): PlanQuote | string {
  const tz = clock.timeZone;
  const grace = planGraceMinutes(plan);
  const startH = plan.startHours!;
  const lines: PlanLine[] = [];
  for (const b of t.bands) {
    if (b.endMs !== null && b.endMs < b.startMs) return `${b.band} 移出的时刻不能早于登记`;
    if (b.startMs >= endMs) continue;
    const to = b.endMs === null || b.endMs > endMs ? endMs : b.endMs;
    const used = minutesBetween(b.startMs, to);
    // 登记了同一分钟就移出（登记错了）不收
    if (used === 0) {
      lines.push({ ...line('person', `${b.band} ${span(b.startMs, to, tz)} 不到一分钟，不收`, 0, 0, b.startMs, to), band: b.band });
      continue;
    }
    const h = Math.max(billedHours(used, grace), startH);
    const extra = h - startH;
    const amount = plan.startPrice! + extra * plan.hourPrice!;
    const text = `${b.band} ${span(b.startMs, to, tz)} 起开 ${startH} 小时 ${yuan(plan.startPrice!)}${extra ? ` + ${extra} 小时 ${yuan(extra * plan.hourPrice!)}` : ''}`;
    lines.push({ ...line('person', text, amount, h, b.startMs, to), band: b.band });
  }
  if (!lines.length) lines.push(line('none', '房里还没登记手牌，不收', 0));
  return quoteOf(lines);
}

// ───────────────────────── 入口 ─────────────────────────

/**
 * 这一行的收费方案、这间房的时间线，到 endMs（客人走、退房或现在）应收多少房费（分）与每一段的说明。
 * 方案不对、时间线跟收法对不上、时刻不对的返回原因。clock 是门店时区与营业日切换（不用进程时区）。
 */
export function roomPriceQuote(plan: RoomPricePlan, timeline: RoomPriceTimeline, endMs: number, clock: PlanClock, opts: PlanQuoteOptions = {}): PlanQuote | string {
  const problem = roomPricePlanProblem(plan);
  if (problem) return problem;
  if (timeline.mode !== plan.mode) return `这间房是${ROOM_PRICE_MODE_LABELS[plan.mode]}，时间线却是${ROOM_PRICE_MODE_LABELS[timeline.mode]}`;
  const startOf = (): number | null => {
    switch (timeline.mode) {
      case 'hourly':
      case 'package':
        return timeline.startMs;
      case 'hotel':
        return timeline.checkInMs;
      case 'massage':
        return timeline.services.length ? Math.min(...timeline.services.map((s) => s.startMs)) : null;
      case 'person':
        return timeline.bands.length ? Math.min(...timeline.bands.map((b) => b.startMs)) : null;
      case 'free':
        return null;
    }
  };
  const start = startOf();
  if (start !== null) {
    if (endMs < start) return '结束的时刻不能早于开始';
    if (minutesBetween(start, endMs) > MAX_PLAN_MINUTES) return '计费超过 90 天，核对开始的时刻';
  }
  switch (timeline.mode) {
    case 'free':
      return quoteOf([line('none', '不收房费', 0)]);
    case 'massage':
      return massageQuote(plan, timeline, endMs, clock, opts.reservice ?? DEFAULT_RESERVICE_RULE);
    case 'hourly':
      return hourlyQuote(plan, timeline.startMs, endMs, clock);
    case 'package':
      return packageQuote(plan, timeline.startMs, timeline.tierHours, endMs);
    case 'hotel':
      return hotelQuote(plan, timeline, endMs, clock);
    case 'person':
      return personQuote(plan, timeline, endMs, clock);
  }
}

/** 整笔怎么写：「起开 2 小时 ¥188 + 之后 2 小时 ¥176 = ¥364」；都是 0 的写「不收房费」 */
export function planQuoteText(q: PlanQuote): string {
  const paid = q.lines.filter((l) => l.amount > 0);
  if (!paid.length) return '不收房费';
  const text = paid.map((l) => l.text).join(' + ');
  return paid.length > 1 ? `${text} = ${yuan(q.amount)}` : text;
}

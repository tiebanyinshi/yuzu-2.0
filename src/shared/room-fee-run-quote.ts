// 计费单怎么算（房间价格表 5e-1，店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 4 节、第 8 节第 2、4、10 条）：
// 门店开关「新房费计价」打开以后开始计费的房，计费单每一段存的是价格表那一行（房型）的收法快照（price），照 5a（@shared/room-price-plan）算；
// 5e 以前开始计费的单存的是旧收费方案（plan），照第 3 批的算法（@shared/room-fee-calc）收完，不中途变价（FJ47）。
// 结账、退房、门店卡片、开始计费时的起开都走这一份；金额整数分，门店的日子与钟点按传进来的门店时区（APP_TIMEZONE）。
import { formatYuan } from './money';
import { feeChoicesOf, feeQuoteText, feeRoundText, roomFeeQuote, type FeeChoice } from './room-fee-calc';
import {
  planQuoteText,
  ROOM_PRICE_MODE_LABELS,
  roomPriceQuote,
  samePricePlan,
  type PlanClock,
  type PlanInterval,
  type PlanQuote,
  type RoomPricePlanFull,
  type RoomPriceTimeline,
} from './room-price-plan';
import type { RoomFeePlan } from './room-fees';

/** 价格表那一行在开始计费（或换进这间房）那一刻的快照 */
export interface FeeRunPrice {
  plan: RoomPricePlanFull;
  /** 房费记哪项营业额（JG21）：这一行的「营业额项」，没填的用房间类型名，再没有用房型名 */
  department: string;
  /**
   * 按摩后计时：这一段里技师上下钟的区间与前台点「还在」的时刻（5a 的时间线）。
   * 5e-1 先由「开始计费」当一次「还在」：开始计费的时刻要在最后一位下钟、免费到点以后（第 4.1 节第 3 条）
   */
  services?: PlanInterval[];
  stillHereAt?: number[];
}

/** 计费单的一段（与 room-fee-runs-core 的 FeeRunSegment 同形）：旧单带 plan，按价格表收的带 price */
export interface FeeRunSegmentLike {
  at: string;
  room: string;
  plan?: RoomFeePlan;
  price?: FeeRunPrice;
}

/** 计费单到某一刻：应收、开始以来几分钟、怎么算的、卡片上「这一轮」与到几点 */
export interface FeeRunQuote {
  amount: number;
  usedMinutes: number;
  /** 「起开 2 小时 ¥188 + 之后 2 小时 ¥176 = ¥364」 */
  text: string;
  /** 卡片「12 小时套餐 · 到 03:20」前面那几个字；没有的为 null */
  round: string | null;
  untilMs: number | null;
  /** 按摩后计时免费到点、还没确认（5e-2 接右栏「待确认」） */
  pending: boolean;
  /** 起开（开始计费那一刻）挂了几小时：明细的计费分钟用 */
  startHours: number;
  /** 按价格表收的为 true（明细记房型与营业额项） */
  priced: boolean;
}

const MINUTE_MS = 60_000;
const yuan = (c: number) => formatYuan(c).replace(/^¥/, '').replace(/\.00$/, '');

/** 开始计费时能选的：只卖套餐的几档（「package:6」）；别的不用选 */
export function priceChoicesOf(plan: RoomPricePlanFull): { value: string; label: string; choice: FeeChoice }[] {
  if (plan.mode !== 'package') return [];
  return plan.tiers.map((t) => ({ value: `package:${t.hours}`, label: `${t.hours} 小时档 ${formatYuan(t.price)}`, choice: { kind: 'package', hours: t.hours } }));
}

/** 价格表的这几种收法 5e-1 能开始计费（技师服务房）；客房、按人按小时在入住单、使用单里收，接计费单在 5e-3 */
export function priceStartProblem(plan: RoomPricePlanFull): string | null {
  if (plan.mode === 'hotel' || plan.mode === 'person') return `${ROOM_PRICE_MODE_LABELS[plan.mode]}的房在入住单或使用单里收，这里不开始计费`;
  return null;
}

function priceTimeline(seg: FeeRunSegmentLike & { price: FeeRunPrice }, choice: FeeChoice | null, later: readonly PlanInterval[]): RoomPriceTimeline | string {
  const startMs = Date.parse(seg.at);
  const p = seg.price;
  switch (p.plan.mode) {
    case 'free':
      return { mode: 'free' };
    case 'hourly':
      return { mode: 'hourly', startMs };
    case 'package':
      if (choice?.kind !== 'package') return '只卖套餐的房要先选一档';
      return { mode: 'package', startMs, tierHours: choice.hours };
    case 'massage':
      return { mode: 'massage', services: [...(p.services ?? []), ...later], stillHereAt: p.stillHereAt ?? [startMs] };
    default:
      return priceStartProblem(p.plan)!;
  }
}

/** 一段的价（换房型以后各段的价不一样）：这一段从几点到几点、用哪个收法 */
interface PricePiece {
  room: string;
  plan: RoomPricePlanFull;
  fromMs: number;
  toMs: number;
}

/** 卡片「这一轮」：套餐档、过夜、待确认、下钟后免费 */
function roundOf(q: PlanQuote): string | null {
  if (q.untilMs === null) return null;
  if (q.pending) return '待确认';
  const tier = q.lines.filter((l) => l.kind === 'tier').at(-1);
  if (tier) return tier.text.replace(/ ¥.*$/, '');
  if (q.lines.some((l) => l.kind === 'night')) return '过夜';
  return q.lines.at(-1)?.kind === 'free' ? '下钟后免费' : null;
}

/**
 * 按价格表收的计费单（5e-1；5e-2c 起同一个房间类型里换房型分段，docs/ROOM_PRICE_TABLE.md 第 8 节第 8 条）。
 * 时间线（开始计费的时刻、按摩的上下钟与「还在」）始终从第一段算，不重新起开；换房型以后每一段只收「这一段的收法按整条时间线
 * 算到段尾 − 算到段头」：起开由第一间房收，之后每小时、过夜封顶按当时所在的房；一直同价和不分段一分不差，只增不减。
 * 只卖套餐的（FJ43）：不少于在前面每一间房走掉时该收的（同一档按新房型补差价，只补不退），超时升档按现在这间房。
 * 收法不一样的房之间不分段（换房那一步先拦，这里再兜一次）
 */
function priceRunQuote(
  segments: readonly FeeRunSegmentLike[],
  head: FeeRunSegmentLike & { price: FeeRunPrice },
  choice: FeeChoice | null,
  atMs: number,
  clock: PlanClock,
  later: readonly PlanInterval[],
): FeeRunQuote | string {
  const t = priceTimeline(head, choice, later);
  if (typeof t === 'string') return t;
  const startMs = Date.parse(head.at);
  const pieces: PricePiece[] = [];
  for (const [i, seg] of segments.entries()) {
    if (!seg.price) return '计费单的收费快照不全，请值班经理核对';
    if (seg.price.plan.mode !== head.price.plan.mode) return '换房前后收法不一样，这张计费单算不了，请值班经理核对';
    const fromMs = i === 0 ? startMs : Math.min(Math.max(Date.parse(seg.at), pieces.at(-1)!.fromMs), atMs);
    const prev = pieces.at(-1);
    // 起开（起开价、起开小时）与按摩后计时下钟后免费几分钟照第一间房（ROOM_BILLING_1215 第 4.2 节、FJ50；Codex #775）：
    // 后面的房只换每小时、封顶、过夜与整点后不加收的分钟，不另给或少给起开包含的时长
    const first = pieces[0]?.plan;
    const plan = first ? { ...seg.price.plan, startPrice: first.startPrice, startHours: first.startHours, freeMinutes: first.freeMinutes } : seg.price.plan;
    // 换到同一个价的房：接着上一段，不另起
    if (prev && samePricePlan(prev.plan, plan)) continue;
    if (prev) prev.toMs = fromMs;
    pieces.push({ room: seg.room, plan, fromMs, toMs: atMs });
  }
  const last = pieces.at(-1)!;
  const q = roomPriceQuote(last.plan, t, atMs, clock);
  if (typeof q === 'string') return q;
  let amount = q.amount;
  let text = planQuoteText(q);
  if (pieces.length > 1) {
    const parts: { room: string; amount: number }[] = [];
    for (const p of pieces) {
      const end = roomPriceQuote(p.plan, t, p.toMs, clock);
      if (typeof end === 'string') return end;
      if (head.price.plan.mode === 'package') {
        parts.push({ room: p.room, amount: end.amount });
        continue;
      }
      const begin = p === pieces[0] ? 0 : roomPriceQuote(p.plan, t, p.fromMs, clock);
      if (typeof begin === 'string') return begin;
      parts.push({ room: p.room, amount: Math.max(0, end.amount - (typeof begin === 'number' ? begin : begin.amount)) });
    }
    if (head.price.plan.mode === 'package') {
      // 只补不退：不少于在前面哪一间房走掉时该收的
      amount = Math.max(...parts.map((x) => x.amount));
      text = `换房补差：${parts.map((x) => `${x.room} ¥${yuan(x.amount)}`).join('，')}，收最高 ¥${yuan(amount)}`;
    } else {
      amount = parts.reduce((n, x) => n + x.amount, 0);
      text = `换房分段：${parts.map((x) => `${x.room} ¥${yuan(x.amount)}`).join(' + ')} = ¥${yuan(amount)}`;
    }
  }
  const first = pieces.length > 1 ? roomPriceQuote(pieces[0]!.plan, t, atMs, clock) : q;
  const startHours = typeof first === 'string' ? 0 : first.lines.filter((l) => l.kind === 'start' || l.kind === 'tier').reduce((n, l) => n + l.count, 0);
  const usedMinutes = Math.max(0, Math.floor((atMs - startMs) / MINUTE_MS));
  return { amount, usedMinutes, text, round: roundOf(q), untilMs: q.untilMs, pending: q.pending, startHours, priced: true };
}

/**
 * 计费单到 atMs 这一刻应收多少。segments 按先后，换房一次一段；第一段带 price 的整张照价格表收（5e-1 换房只在同一个房型里，
 * 快照跟着带过去；换房型分段在 5e-2），否则照旧算法。later 是开始计费以后又上的钟（按摩后计时：上钟期间不计、下钟后再免费再确认，JG18）。
 * 算不了返回原因
 */
export function feeRunQuoteOf(segments: readonly FeeRunSegmentLike[], choice: FeeChoice | null, atMs: number, clock: PlanClock, later: readonly PlanInterval[] = []): FeeRunQuote | string {
  const head = segments[0];
  if (!head) return '还没开始计费';
  if (head.price) return priceRunQuote(segments, { ...head, price: head.price }, choice, atMs, clock, later);
  if (segments.some((s) => !s.plan)) return '计费单的收费快照不全，请值班经理核对';
  const q = roomFeeQuote(
    segments.map((s) => ({ startMs: Date.parse(s.at), plan: s.plan!, room: s.room })),
    atMs,
    choice,
  );
  if (typeof q === 'string') return q;
  return {
    amount: q.amount,
    usedMinutes: q.usedMinutes,
    text: feeQuoteText(q),
    round: feeRoundText(q),
    untilMs: q.untilMs,
    pending: false,
    startHours: q.lines.reduce((n, l) => n + l.hours * l.count, 0),
    priced: false,
  };
}

/** 开始计费以前的卡片：能选的档、开始计费那一刻先挂多少（起开）怎么写 */
export function feeStartPreview(src: { price: RoomPricePlanFull } | { plan: RoomFeePlan }, atMs: number, clock: PlanClock): { choices: { value: string; label: string }[]; startText: string | null } {
  if ('price' in src) {
    const choices = priceChoicesOf(src.price).map((o) => ({ value: o.value, label: o.label }));
    if (choices.length || priceStartProblem(src.price)) return { choices, startText: null };
    const q = feeRunQuoteOf([{ at: new Date(atMs).toISOString(), room: '', price: { plan: src.price, department: '' } }], null, atMs, clock);
    // 按摩后计时开始计费那一刻不收（从免费结束起按小时）
    return { choices, startText: typeof q === 'string' || src.price.mode === 'massage' ? null : q.text };
  }
  const choices = feeChoicesOf(src.plan).map((o) => ({ value: o.value, label: o.label }));
  const q = choices.length ? null : roomFeeQuote([{ startMs: atMs, plan: src.plan, room: '' }], atMs);
  return { choices, startText: q && typeof q !== 'string' ? feeQuoteText(q) : null };
}

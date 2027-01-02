// 《1206 需求》第四批（1206-06 / 07 / 08，RE06–RE08，docs/TICKET_PICK.md）：读出「按实际定票种」要的东西，交给 @shared/ticket-pick 的 pickTicket 算。
// 结账核对、结账入账、来访详情、看板、降档、门票打折、餐厅入口都经这里（R36：同一个算法、同一份数据）。只读，不加锁：
// 结账、降档、打折在锁住来访以后调用，读到的进餐登记与票种就是这一刻的。
//
//   · 自动判定（auto）：入场选的票种勾了「参与自动判定」、不是免票，而且这次来访没有按老规矩（included / paid）在入口收过餐的；
//   · 随门票结的餐：进餐登记 kind = ticket、那一行没作废的；按含餐登记（included，已折成 0）以后又改过票种的那几餐也算——
//     当时含它的票已经换掉了，照现在的票算含不含（不然先吃再改成不含餐的票，那一餐就白吃）。没改过票的照登记时的，不重算；
//   · 只补不退（floor）：团队预订来的（同行组按团队预订建的），或登记了抵门票的团购券（收款前登记着的）；
//   · 畅玩券（2026-12-10，WQ4–WQ6，docs/PLAY_PASS.md）：规则生效时读每位客人随门票结的娱乐、新生乐园门票、单独卖的畅玩卷（play-pass-data.ts）；
//     不生效时只读已随门票结（折成 0）的那几行，照价收进随票娱乐费（2026-12-11）。

import { isFreeTicket, ticketWindowOf, type TicketHours, type TicketWindow } from '@shared/checkout';
import type { MealPeriodKey } from '@shared/dining-meals';
import { pickTicket, type PickedTicket, type PickPeriods, type PickPlayPass, type PickTicketType, type TicketPickView } from '@shared/ticket-pick';
import type { Db } from '../../db';
import { loadDiningRules } from '../dining';
import { loadPlayActivity, loadPlayPass, type PlayActivity } from '../play-pass-data';

interface TypeRow {
  id: number;
  name: string;
  hours: TicketHours | null;
  price12h: number;
  price24h: number;
  meals12h: number;
  meals24h: number;
  mealPeriods: MealPeriodKey[];
  mealPrices: Partial<Record<MealPeriodKey, number>>;
  windowStart: number | null;
  windowEnd: number | null;
  sortOrder: number;
  active: boolean;
  autoPick: boolean;
}

/** 一位客人按实际定票种要的东西（来访一行里的几样） */
export interface PickVisit {
  id: number;
  ticketTypeId: number | null;
  ticketName: string | null;
  price12h: number | null;
  price24h: number | null;
  checkedInAt: string | Date;
  ticketSegmentsDelta: number;
}

export interface TicketPickContext {
  types: Map<number, TypeRow>;
  periods: PickPeriods;
  meals: Map<number, { period: MealPeriodKey; at: Date; kind: string }[]>;
  /** 有含餐登记的客人最近一次改票种的时刻（没改过的不在里面）：在它以前按含餐登记的那几餐照现在的票算 */
  ticketChangedAt: Map<number, Date>;
  floor: Set<number>;
  timeZone: string;
  /** 畅玩券：券价与自动换（规则不生效为 null）、每位客人的娱乐 / 新生乐园 / 单独买的（规则不生效时只有已随门票结的那几行，带 off） */
  playPass: Pick<PickPlayPass, 'price' | 'autoSwap'> | null;
  play: Map<number, PlayActivity>;
}

const toType = (t: TypeRow, window: TicketWindow | null): PickTicketType => ({
  id: Number(t.id),
  name: t.name,
  hours: t.hours === null ? null : (Number(t.hours) as TicketHours),
  price12h: Number(t.price12h),
  price24h: Number(t.price24h),
  meals12h: Number(t.meals12h),
  meals24h: Number(t.meals24h),
  mealPeriods: t.mealPeriods ?? [],
  mealPrices: t.mealPrices ?? {},
  window,
  sortOrder: Number(t.sortOrder),
});

/** 读这几位客人的票种、进餐登记、团队 / 团购，和票种、餐段的设置 */
export async function loadTicketPick(db: Db, visitIds: number[], timeZone: string): Promise<TicketPickContext> {
  const ids = [...new Set(visitIds.map(Number))];
  const types = await db<TypeRow[]>`
    SELECT id, name, hours, price_12h, price_24h, meals_12h, meals_24h, meal_periods, meal_prices, window_start, window_end, sort_order, active, auto_pick
    FROM ticket_types ORDER BY sort_order, id`;
  const rules = await loadDiningRules(db);
  const periods: PickPeriods = {};
  for (const p of rules.mealPeriods) if (p.price > 0) periods[p.key] = { price: Number(p.price), sellAlone: p.sellAlone };
  const meals = new Map<number, { period: MealPeriodKey; at: Date; kind: string }[]>();
  const ticketChangedAt = new Map<number, Date>();
  const floor = new Set<number>();
  if (ids.length) {
    // 先找这几位客人的进餐记录，再按明细主键核对是否已作废。高峰时明细增长很快，
    // 统计信息还没更新，直接联表可能让每次核价都扫过所有明细，连没有进餐的来访也要等。
    const rows = await db<{ visitId: number; period: MealPeriodKey; kind: string; createdAt: Date }[]>`
      SELECT e.visit_id, e.period, e.kind, e.created_at FROM meal_entries e
      WHERE e.visit_id IN ${db(ids)} AND (SELECT l.status FROM bill_lines l WHERE l.id = e.line_id) = 'active'
      ORDER BY e.created_at, e.id`;
    for (const r of rows) {
      const list = meals.get(Number(r.visitId)) ?? [];
      list.push({ period: r.period, at: new Date(r.createdAt), kind: r.kind });
      meals.set(Number(r.visitId), list);
    }
    const included = [...new Set(rows.filter((r) => r.kind === 'included').map((r) => Number(r.visitId)))];
    if (included.length) {
      const changes = await db<{ visitId: number; at: Date }[]>`
        SELECT visit_id, max(created_at) AS at FROM visit_ticket_changes WHERE visit_id IN ${db(included)} GROUP BY visit_id`;
      for (const c of changes) ticketChangedAt.set(Number(c.visitId), new Date(c.at));
    }
    const held = await db<{ id: number }[]>`
      SELECT v.id FROM visits v JOIN visit_groups g ON g.id = v.group_id WHERE v.id IN ${db(ids)} AND g.group_booking_id IS NOT NULL
      UNION
      SELECT h.visit_id AS id FROM visit_group_buys h WHERE h.visit_id IN ${db(ids)} AND h.status = 'active' AND h.cover_ticket`;
    for (const r of held) floor.add(Number(r.id));
  }
  const cfg = await loadPlayPass(db);
  const play = await loadPlayActivity(db, cfg, ids);
  const playPass = cfg.active && cfg.passItem ? { price: cfg.passItem.price, autoSwap: cfg.rules.autoSwap } : null;
  return { types: new Map(types.map((t) => [Number(t.id), t])), periods, meals, ticketChangedAt, floor, timeZone, playPass, play };
}

/** 这位客人按实际参不参与自动判定：票种勾了、不是免票、这次来访没有按老规矩在入口收过餐 */
export function isAutoPick(ctx: TicketPickContext, v: Pick<PickVisit, 'id' | 'ticketTypeId' | 'price12h' | 'price24h'>): boolean {
  if (v.ticketTypeId === null) return false;
  const t = ctx.types.get(Number(v.ticketTypeId));
  if (!t?.autoPick) return false;
  if (isFreeTicket({ price12h: Number(v.price12h ?? 0), price24h: Number(v.price24h ?? 0) })) return false;
  return !(ctx.meals.get(Number(v.id)) ?? []).some((m) => m.kind === 'included' || m.kind === 'paid');
}

/**
 * 按实际定这位客人的门票（还没选票种的为 null）。end：算到哪一刻；graceMinutes：跳档宽限 + 会员浴票延迟；
 * segmentsDelta 不带时用来访记的降档数（降档预览带「再降一档」的）
 */
export function pickVisitTicket(ctx: TicketPickContext, v: PickVisit, end: Date, graceMinutes: number, segmentsDelta = v.ticketSegmentsDelta): PickedTicket | null {
  if (v.ticketTypeId === null || v.price12h === null || v.price24h === null) return null;
  const row = ctx.types.get(Number(v.ticketTypeId));
  // 入场选的票种：票价用接待时留存的，含餐、时段、时长等用票种现在的设置（与原来一样）
  const booked: PickTicketType = row
    ? { ...toType(row, ticketWindowOf(row, ctx.timeZone)), name: v.ticketName ?? row.name, price12h: Number(v.price12h), price24h: Number(v.price24h) }
    : {
        id: Number(v.ticketTypeId),
        name: v.ticketName ?? '门票',
        price12h: Number(v.price12h),
        price24h: Number(v.price24h),
        meals12h: 0,
        meals24h: 0,
        mealPeriods: [],
        mealPrices: {},
        window: null,
        sortOrder: 0,
      };
  const auto = isAutoPick(ctx, v);
  const changedAt = ctx.ticketChangedAt.get(Number(v.id));
  // 入场选了 6 小时票的，不自动判定也要能换成 12 / 24 小时的票（WQ3），候选照样给
  const candidates =
    auto || booked.hours === 6
      ? [...ctx.types.values()]
          .filter((t) => t.active && t.autoPick && !isFreeTicket({ price12h: Number(t.price12h), price24h: Number(t.price24h) }))
          .map((t) => toType(t, ticketWindowOf(t, ctx.timeZone)))
      : [];
  return pickTicket({
    checkedInAt: v.checkedInAt,
    end,
    graceMinutes,
    segmentsDelta,
    booked,
    candidates,
    auto,
    floor: ctx.floor.has(Number(v.id)),
    meals: (ctx.meals.get(Number(v.id)) ?? []).filter((m) => m.kind === 'ticket' || (m.kind === 'included' && !!changedAt && m.at <= changedAt)).map((m) => ({ period: m.period, at: m.at })),
    periods: ctx.periods,
    playPass: playPassOf(ctx, Number(v.id)),
  });
}

/**
 * 这位客人的畅玩券输入：规则生效的给券价与明细；不生效、但还有规则开着时随门票结（折成 0）的那几行的，照价收（off）；
 * 都没有的为 null（与原来一样）
 */
function playPassOf(ctx: TicketPickContext, visitId: number): PickPlayPass | null {
  const play = ctx.play.get(visitId);
  if (ctx.playPass) return { ...ctx.playPass, ...(play ?? { leisure: [], parks: [], manual: [] }) };
  return play?.off ? { price: 0, autoSwap: false, ...play } : null;
}

/** 页面看的定票：每张票、为什么、随票餐费，再降一档以后的合计（只按一档算的为 null） */
export function pickViewOf(ctx: TicketPickContext, v: PickVisit, p: PickedTicket, end: Date, graceMinutes: number): TicketPickView {
  const lower = p.segments > 1 ? pickVisitTicket(ctx, v, end, graceMinutes, p.segmentsDelta - 1) : null;
  return { cards: p.cards, reason: p.reason, auto: p.auto, mealAmount: p.mealAmount, leisureAmount: p.leisureAmount, downgradeTotal: lower ? lower.amount : null };
}

/** 结账单上记的定票明细（checkout_bills.ticket_detail） */
export const ticketDetailOf = (p: PickedTicket) => ({ cards: p.cards, reason: p.reason, auto: p.auto, mealAmount: p.mealAmount, leisureAmount: p.leisureAmount });

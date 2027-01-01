// 8.2.8 餐厅入口、含餐抵扣、裸票时段价、餐台点菜折零（docs/V8228_DINING_MEALS.md；店主 2026-11-27《新店系统需求现场走场确认》）。
//
//   · 入口刷手牌登记进餐：按此刻的餐段在这张手牌上记一行餐费（「午餐自助」，记在餐饮）；含餐还有余额的这一行同一笔里自动折成 0（「含餐」），
//     裸票照价收；同一位客人同一营业日同一餐段只登记一次（那一行作废了的可以重新登记）；
//   · 餐台点菜折零（8.2.8）在菜品 SKU 表第 2 批（SM17）起不再做：餐厅的菜要选桌，自助只看桌所在的位置（勾了的免费），迁移 1041 起删掉了这段代码；
//   · 自动折扣记在单项打折那张表（档 auto），结账时照单项打折一起记「单项折扣」。
// 1205-00（店主 2026-12-05 新规则）：含的餐限票种设的那几段；票不含这一餐（或吃满了）的照票种单写的价、或这一段的价收；
//   怎么收由 @shared/dining-meals 的 mealCharge 定，预览与登记同一个算法。
// 1206-07（店主 2026-12-06「宵夜等四餐不拦人，按实际用餐自动判定门票种类」）：入口不再拦；票种参与自动判定的客人登记成「随门票结」（kind ticket）：
//   那一行记这一段的原价、同一笔里自动折成 0，结账时按实际定票种、票里没含的另收「随票餐费」（frontdesk/ticket-pick.ts）。
//   不参与的（票种没勾、免票、这次来访以前按老规矩收过餐的）照旧含餐 / 照价，不单独卖、票又不含的照这一段的价收。
// 2026-12-10 含餐自助（ZS1–ZS6，docs/TICKET_PICK.md 第 13 节）：不参与的客人票含的早餐、午餐、夜宵吃几顿都含；晚餐这次来访已经含了的顿数
//   少于此刻的票数（ticketsOf）才含，不然照价。参与的照旧随门票结、结账时定。
// 加锁顺序：入口登记走挂账（postChargesTx：来访 → 账单 → …），先锁来访再核对这一餐有没有登记过；折零在挂账的同一个事务里、写完明细以后记。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { minuteOfDay } from '@shared/business-date';
import { waterGiftLine } from '@shared/cashier-gifts';
import { diningSlotOf } from '@shared/dining';
import { normalizeTagCode } from '@shared/frontdesk';
import type { FrontdeskOpLookup } from '@shared/frontdesk';
import {
  MEAL_PERIOD_KEYS,
  MEAL_PERIOD_LABELS,
  mealAllowance,
  mealCharge,
  mealCover,
  ONCE_PER_TICKET,
  ticketsOf,
  mealPeriodAt,
  mealPeriodRange,
  type MealCharge,
  type MealEntryPreview,
  type MealEntryRow,
  type MealPeriod,
  type MealQuota,
  type PaidMealsCovered,
  type TicketMealRule,
} from '@shared/dining-meals';
import type { Db, Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { loadDiningOutlets } from './dining-v8139';
import { loadDiningRules } from './dining';
import { findGuestByTag } from './dining-order-v8115';
import {
  FREE_FRUIT_REASON,
  assertOpen,
  awayLockBriefOf,
  businessDate,
  hashRequest,
  insertAutoDiscount,
  isAutoPick,
  loadBills,
  loadTags,
  loadTicketPick,
  loadVisitOps,
  lockVisits,
  runIdempotent,
  visitTicket,
} from './frontdesk/index';

const EntryInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  tagCode: z.string('请刷手牌或输入牌号').trim().min(1, '请刷手牌或输入牌号').max(16, '牌号太长'),
  /** 预览时看到的那位客人（Codex 审查：牌刚换过、结账后又发给别人时，不能记到屏幕上没看到的客人头上） */
  visitId: z.number('请先刷手牌看一眼再登记').int().positive(),
  /** 预览时屏幕上的收费（Codex 审查第二轮）：哪一餐、含餐抵扣还是照价、多少钱；提交时对不上（后台刚改了价、票种含餐数）就要重新刷牌看 */
  expected: z.object({ period: z.enum(MEAL_PERIOD_KEYS), kind: z.enum(['included', 'paid', 'ticket']), price: z.number().int().min(0) }, '请先刷手牌看一眼再登记'),
});

/** 此刻的餐段（不在供餐时间为 null） */
async function periodNow(db: Db, deps: Deps, at: Date): Promise<MealPeriod | null> {
  const rules = await loadDiningRules(db);
  return mealPeriodAt(rules.mealPeriods, minuteOfDay(at, deps.config.timezone));
}

/** 这次来访这个营业日这一餐有没有登记（那一行没作废的），这次来访用了几餐含餐，其中几顿是晚餐（每张票一顿的那几段，2026-12-10） */
async function entryState(db: Db, visitId: number, date: string, period: string | null) {
  const [r] = await db<{ entered: boolean; used: number; onceUsed: number }[]>`
    SELECT EXISTS (SELECT 1 FROM meal_entries e JOIN bill_lines l ON l.id = e.line_id
                   WHERE e.visit_id = ${visitId} AND e.business_date = ${date} AND e.period = ${period ?? ''} AND l.status = 'active') AS entered,
           (SELECT count(*)::int FROM meal_entries e JOIN bill_lines l ON l.id = e.line_id
            WHERE e.visit_id = ${visitId} AND e.kind = 'included' AND l.status = 'active') AS used,
           (SELECT count(*)::int FROM meal_entries e JOIN bill_lines l ON l.id = e.line_id
            WHERE e.visit_id = ${visitId} AND e.kind = 'included' AND e.period IN ${db(ONCE_PER_TICKET as string[])} AND l.status = 'active') AS once_used`;
  return { entered: !!r?.entered, used: Number(r?.used ?? 0), onceUsed: Number(r?.onceUsed ?? 0) };
}

/**
 * 这次来访的票种含几餐、此刻门票几档 → 这一档含几餐（2026-12-10 起只看是不是 0）、此刻算几张票（含晚餐的每张一顿）；
 * 票种里跟餐有关的那几样（含哪几段、这张票吃哪一段的价，1205-00）；1206-07：auto = 这位客人参与按实际定票种（登记成随门票结）
 */
async function allowanceOf(
  db: Db,
  deps: Deps,
  visitId: number,
  at: Date,
  date: string,
): Promise<{ allowance: number; tickets: number; ticketName: string | null; rule: TicketMealRule | null; auto: boolean }> {
  const ticket = await visitTicket(db, visitId, at, date, deps.config.timezone);
  if (!ticket) return { allowance: 0, tickets: 1, ticketName: null, rule: null, auto: false };
  const [t] = await db<{ meals12h: number; meals24h: number; mealPeriods: TicketMealRule['mealPeriods']; mealPrices: TicketMealRule['mealPrices'] }[]>`
    SELECT meals_12h, meals_24h, meal_periods, meal_prices FROM ticket_types WHERE id = ${ticket.typeId}`;
  const ctx = await loadTicketPick(db, [visitId], deps.config.timezone);
  return {
    allowance: mealAllowance(t ? { meals12h: Number(t.meals12h), meals24h: Number(t.meals24h) } : null, ticket.segments),
    tickets: ticketsOf(ticket.hours, ticket.segments),
    ticketName: ticket.name,
    rule: { name: ticket.name, mealPeriods: t?.mealPeriods ?? [], mealPrices: t?.mealPrices ?? {} },
    auto: isAutoPick(ctx, { id: visitId, ticketTypeId: ticket.typeId, price12h: ticket.price12h, price24h: ticket.price24h }),
  };
}

/** 这一餐怎么登记：参与按实际定票种的随门票结（记原价、折 0），别的照 mealCharge（不再拦） */
const chargeOf = (p: MealPeriod, a: { auto: boolean; rule: TicketMealRule | null }, q: MealQuota): MealCharge => (a.auto ? { kind: 'ticket', price: p.price } : mealCharge(p, a.rule, q));

/**
 * 改票种以后提醒一句用（只读，不改账、不改规矩）：在入口照价收过、现在这张票却含的那几餐，几餐、实收多少（扣掉单项打折）；没有为 null。
 * 改票种不退已经收的餐费，要退由收银员在账单上退那一行。含不含照入口登记的同一个算法；晚餐只在票里那一顿还没用掉时提第一顿
 * （第二顿照价收是对的，宁可少提，不能叫人退错）
 */
export async function paidMealsNowCovered(deps: Deps, visitId: number, at = new Date()): Promise<PaidMealsCovered | null> {
  const db = deps.sql;
  const rows = await db<{ period: MealPeriod['key']; paid: number }[]>`
    SELECT e.period, coalesce(d.final_amount, l.amount) AS paid
    FROM meal_entries e JOIN bill_lines l ON l.id = e.line_id LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active'
    WHERE e.visit_id = ${visitId} AND e.kind = 'paid' AND l.status = 'active' ORDER BY e.created_at, e.id`;
  if (!rows.length) return null;
  const date = await businessDate(db, deps, at);
  const a = await allowanceOf(db, deps, visitId, at, date);
  let { onceUsed } = await entryState(db, visitId, date, null);
  const out: PaidMealsCovered = { count: 0, amountCents: 0 };
  for (const r of rows) {
    const c = mealCover(r.period, a.rule, { allowance: a.allowance, tickets: 1, onceUsed });
    if (Number(r.paid) <= 0 || !c.covers || (c.cap !== null && c.capUsed >= c.cap)) continue;
    if (c.cap !== null) onceUsed++;
    out.count++;
    out.amountCents += Number(r.paid);
  }
  return out.count > 0 ? out : null;
}

async function visitByTag(db: Db, tagCode: string): Promise<{ visitId: number; tagCode: string; guest: string; checkedInAt: string }> {
  const visitId = await findGuestByTag(db, tagCode);
  if (!visitId) throw notFound(`手牌 ${tagCode} 现在没有在店的客人`);
  const [v] = await db<{ code: string; guest: string; checkedInAt: string }[]>`
    SELECT h.code, coalesce(m.name, nullif(v.guest_label, ''), '散客') AS guest, v.checked_in_at
    FROM visits v JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id WHERE v.id = ${visitId}`;
  return { visitId, tagCode: v!.code, guest: v!.guest, checkedInAt: v!.checkedInAt };
}

/** 入口刷手牌：这位客人、此刻的餐段、这一餐收多少 */
export async function previewMealEntry(deps: Deps, tagCode: string, now = new Date()): Promise<MealEntryPreview> {
  const db = deps.sql;
  const g = await visitByTag(db, tagCode);
  const date = await businessDate(db, deps, now);
  const p = await periodNow(db, deps, now);
  const a = await allowanceOf(db, deps, g.visitId, now, date);
  const { entered, used, onceUsed } = await entryState(db, g.visitId, date, p?.key ?? null);
  const awayLock = await awayLockBriefOf(db, g.visitId);
  const q: MealQuota = { allowance: a.allowance, tickets: a.tickets, onceUsed };
  const charge = p ? chargeOf(p, a, q) : null;
  const cover = p ? mealCover(p.key, a.rule, q) : { covers: false, cap: null, capUsed: 0 };
  return {
    ...g,
    ticketName: a.ticketName,
    period: p ? { key: p.key, label: MEAL_PERIOD_LABELS[p.key], range: mealPeriodRange(p), price: charge ? charge.price : p.price } : null,
    allowance: a.allowance,
    used,
    ...cover,
    entered,
    kind: charge ? charge.kind : null,
    awayLock,
  };
}

/** 登记进餐：返回这一次的预览（登记以后的样子） */
export async function createMealEntry(deps: Deps, raw: unknown, ctx: OpContext): Promise<MealEntryPreview> {
  const input = parse(EntryInput, raw);
  const g = await visitByTag(deps.sql, input.tagCode);
  if (g.visitId !== input.visitId) throw conflict('VISIT_CHANGED', `手牌 ${g.tagCode} 现在是另一位客人了（刚换过牌或结账后又发出去），请重新刷牌核对`);
  const requestHash = hashRequest({ op: 'meal_entry', visitId: input.visitId, expected: input.expected });
  const { postChargesTx } = await loadBills();
  await runIdempotent(deps, { key: input.clientKey, opType: 'meal_entry', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const date = await businessDate(tx, deps, at);
    const p = await periodNow(tx, deps, at);
    if (!p) throw unprocessable('MEAL_CLOSED', '现在不是供餐时间（餐段与时间在后台「餐饮规则」里设），不能登记进餐');
    // 先锁来访，再核对这一餐登记过没有、还有几餐含餐（同一位客人的两次登记排队）
    const visit = (await lockVisits(tx, [input.visitId])).get(input.visitId)!;
    // 锁住以后再核对：这张牌还在这位客人手上（读和锁之间换了牌、结了账的拒绝）
    assertOpen(visit);
    const [now] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    if (normalizeTagCode(now?.code ?? '') !== normalizeTagCode(g.tagCode)) throw conflict('VISIT_CHANGED', `这位客人刚换了牌，请重新刷牌核对`);
    const { entered, onceUsed } = await entryState(tx, visit.id, date, p.key);
    if (entered) throw conflict('MEAL_ENTERED', `手牌 ${g.tagCode} 今天的${MEAL_PERIOD_LABELS[p.key]}已经登记过了`);
    const a = await allowanceOf(tx, deps, visit.id, at, date);
    const { kind, price } = chargeOf(p, a, { allowance: a.allowance, tickets: a.tickets, onceUsed });
    if (input.expected.period !== p.key || input.expected.kind !== kind || input.expected.price !== price) {
      throw conflict('MEAL_CHANGED', '这一餐的收费刚刚变了（换了餐段、改了价、票种或含餐数），请重新刷牌核对后再登记');
    }
    const name = `${MEAL_PERIOD_LABELS[p.key]}自助`;
    const posted = await postChargesTx(
      tx,
      deps,
      visit.id,
      { clientKey: input.clientKey, lines: [], customLines: [{ name, amount: price }], expectedTotal: price } as never,
      { key: input.clientKey, requestHash, backfill: null, opType: 'meal_entry' },
      ctx,
      { customSource: 'dining' },
    );
    const line = posted.lines[0]!;
    await tx`
      INSERT INTO meal_entries (visit_id, business_date, period, kind, price, line_id, client_key, staff_id, created_at)
      VALUES (${visit.id}, ${date}, ${p.key}, ${kind}, ${price}, ${line.lineId}, ${input.clientKey}, ${ctx.actor.id}, ${at})`;
    if (kind === 'included' || kind === 'ticket') {
      // 随门票结（1206-07）：这一行同样折成 0，结账时票里没含的另收「随票餐费」
      const reason = kind === 'ticket' ? '随门票结' : '含餐';
      await insertAutoDiscount(tx, { lineId: line.lineId, billId: visit.billId, amount: price, rule: 'included_meal', reason, staffId: ctx.actor.id, opKey: input.clientKey, date, at });
    }
    return visit.id;
  });
  return previewMealEntry(deps, g.tagCode, ctx.at ?? new Date());
}

/**
 * 水吧赠饮（店主 2026-12-13 WG1–WG8，取代 8.2.19 的首杯免费；docs/CASHIER_GIFTS.md）：挂账的事务里、写完明细以后调用（所有挂到手牌上的入口都走，
 * 来访已锁）。选了门票、不是免票的客人，这一单里水吧勾了「参与水吧赠送」的收费饮品：入场后第一杯就免；从上一杯免费的那一单下单起满 N 小时
 * （「餐饮规则」里设，默认 2）以后点的才能再免一杯，不累计；免最贵的那一杯（一行几杯只折一杯的钱，标「赠」）。
 * 上一杯免费的作废了就不算（下一单照免）；升级以前记的首杯赠当作上一杯免费的（WG8）。门店在「餐饮规则」里能关
 */
export async function applyWaterGift(
  tx: Tx,
  a: { visitId: number; billId: number; date: string; at: Date; opKey: string; staffId: number; lines: { lineId: number; itemId: number; unitPrice: number; amount: number }[] },
) {
  if (a.lines.length === 0) return;
  const rules = await loadDiningRules(tx);
  if (!rules.firstCupFree) return;
  // 只给选了门票的客人；免票（两档都是 0）不送（WG4）
  const [v] = await tx<{ ticketTypeId: number | null; ticketPrice12h: number | null; ticketPrice24h: number | null }[]>`
    SELECT ticket_type_id, ticket_price_12h, ticket_price_24h FROM visits WHERE id = ${a.visitId}`;
  const free = v?.ticketPrice12h !== null && v?.ticketPrice24h !== null && Number(v?.ticketPrice12h) === 0 && Number(v?.ticketPrice24h) === 0;
  if (!v || v.ticketTypeId === null || free) return;
  const slots = await loadDiningOutlets(tx);
  const items = await tx<{ id: number; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null; waterGift: boolean }[]>`
    SELECT i.id, i.category, i.dining_outlet, i.dining_group, i.water_gift, s.name AS station_name
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${tx([...new Set(a.lines.map((l) => l.itemId))])}`;
  const giftable = new Set(
    items
      .filter((i) => i.waterGift && diningSlotOf({ outlet: i.diningOutlet, group: i.diningGroup, category: i.category, stationName: i.stationName }, slots).outlet === 'water')
      .map((i) => Number(i.id)),
  );
  const lines = a.lines.filter((l) => giftable.has(l.itemId));
  if (lines.length === 0) return;
  // 上一杯免费的那一单（那一行没作废的）：记折扣的时刻就是那一单下单的时刻
  const [last] = await tx<{ at: Date | null }[]>`
    SELECT max(d.created_at) AS at FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id
    WHERE d.bill_id = ${a.billId} AND d.rule IN ('water_gift', 'first_cup') AND d.status = 'active' AND l.status = 'active'`;
  const pick = waterGiftLine(lines, last?.at ? new Date(last.at) : null, a.at, rules.waterGiftHours);
  if (!pick) return;
  await insertAutoDiscount(tx, {
    lineId: pick.lineId,
    billId: a.billId,
    amount: pick.amount,
    finalAmount: pick.amount - pick.unitPrice,
    rule: 'water_gift',
    reason: '水吧赠饮',
    staffId: a.staffId,
    opKey: a.opKey,
    date: a.date,
    at: a.at,
  });
}

/**
 * 果吧免费供应（店主 2026-12-30 A3）：当「餐饮规则 → 果吧免费供应」开启时，挂账的同一个事务里把这一单属于果吧（outlet === 'fruit'）的明细
 * 自动折零（实收 ¥0.00，记在单项打折表档 auto、原因「免费水果」）。不消耗水吧赠饮额度、不占用人工优惠池。
 */
export async function applyFruitFree(
  tx: Tx,
  a: { billId: number; date: string; at: Date; opKey: string; staffId: number; lines: { lineId: number; itemId: number; amount: number }[] },
): Promise<Set<number>> {
  if (a.lines.length === 0) return new Set();
  const rules = await loadDiningRules(tx);
  if (!rules.fruitFree) return new Set();
  const slots = await loadDiningOutlets(tx);
  const items = await tx<{ id: number; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null }[]>`
    SELECT i.id, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id
    WHERE i.id IN ${tx([...new Set(a.lines.map((l) => l.itemId))])}`;
  const fruitIds = new Set(
    items.filter((i) => diningSlotOf({ outlet: i.diningOutlet, group: i.diningGroup, category: i.category, stationName: i.stationName }, slots).outlet === 'fruit').map((i) => Number(i.id)),
  );
  if (fruitIds.size === 0) return new Set();
  const hit = new Set<number>();
  for (const l of a.lines) {
    if (!fruitIds.has(l.itemId)) continue;
    hit.add(l.lineId);
    await insertAutoDiscount(tx, {
      lineId: l.lineId,
      billId: a.billId,
      amount: l.amount,
      finalAmount: 0,
      rule: 'buffet',
      reason: FREE_FRUIT_REASON,
      staffId: a.staffId,
      opKey: a.opKey,
      date: a.date,
      at: a.at,
    });
  }
  return hit;
}

/** 当天登记过的（最新的在前） */
export async function listMealEntries(deps: Deps, date: string): Promise<MealEntryRow[]> {
  const rows = await deps.sql<(Omit<MealEntryRow, 'at'> & { at: Date })[]>`
    SELECT e.id, e.visit_id, e.line_id, h.code AS tag_code, coalesce(m.name, nullif(v.guest_label, ''), '散客') AS guest, e.period, e.kind, e.price,
           s.display_name AS staff_name, e.created_at AS at, l.status <> 'active' AS voided
    FROM meal_entries e JOIN visits v ON v.id = e.visit_id JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
    JOIN staff s ON s.id = e.staff_id JOIN bill_lines l ON l.id = e.line_id
    WHERE e.store_id = ${currentStoreId()} AND e.business_date = ${date} ORDER BY e.id DESC LIMIT 500`;
  return rows.map((r) => ({ ...r, id: Number(r.id), visitId: Number(r.visitId), lineId: Number(r.lineId), price: Number(r.price), at: new Date(r.at).toISOString() }));
}

export function registerMealEntryRoutes(app: FastifyInstance, deps: Deps) {
  const restaurant = { preHandler: guard('dining.orderRestaurant') };
  app.get('/api/dining/meal-entries/preview', restaurant, async (req) => {
    const { tag } = parse(z.object({ tag: z.string('请刷手牌或输入牌号').trim().min(1, '请刷手牌或输入牌号').max(16) }), req.query ?? {});
    return previewMealEntry(deps, tag);
  });
  app.get('/api/dining/meal-entries', restaurant, async () => {
    const date = await businessDate(deps.sql, deps, new Date());
    const rules = await loadDiningRules(deps.sql);
    return { date, periods: rules.mealPeriods, entries: await listMealEntries(deps, date) };
  });
  app.post('/api/dining/meal-entries', restaurant, async (req) => createMealEntry(deps, req.body, ctxOf(req)));
  // 登记进餐的「结果待确认」按餐厅的权限查回、确认作废（Codex 审查：平板等只有「在餐厅下单」的岗位没有前台权限，走前台的查回会 403）
  const OpKey = z.object({ key: z.uuid('操作编号不正确') });
  app.get('/api/dining/meal-entry-ops/:key', { preHandler: guardAny('dining.orderRestaurant', 'frontdesk.read') }, async (req) => {
    const { key } = parse(OpKey, req.params);
    const { lookupFrontdeskOp } = await loadVisitOps();
    return mealOpResult((await lookupFrontdeskOp(deps.sql, key, deps.config.timezone, 'meal_entry')) as FrontdeskOpLookup);
  });
  app.post('/api/dining/meal-entry-ops/:key/abandon', { preHandler: guardAny('dining.orderRestaurant', 'frontdesk.operate') }, async (req) => {
    const { key } = parse(OpKey, req.params);
    const { abandonFrontdeskOp } = await loadVisitOps();
    return mealOpResult((await abandonFrontdeskOp(deps, key, 'meal_entry', ctxOf(req))) as FrontdeskOpLookup);
  });
  // 餐厅入口刷卡（Codex 审查第二轮）：平板没有前台权限，前台的「按芯片号查手牌」会 403；这里按餐厅的权限查，只给牌号与在不在店。
  // 8.3.46（点单清单第 14 项、后厨第 12 项、吧台第 11 项）：有任一出品口的点单权限（餐厅、水吧、果吧）或「厨房出品」都能查——
  // 吧台员、康美部只有水吧 / 果吧的点单权限，出品部只有厨房出品，以前滴卡都被拒。给的东西照旧只有牌号与在不在店
  app.get('/api/dining/tags/by-card', { preHandler: guardAny('dining.orderRestaurant', 'dining.orderRestaurantDrinks', 'dining.orderWater', 'dining.orderFruit', 'dining.kitchen') }, async (req) => {
    const { uid } = parse(z.object({ uid: z.string('请刷卡或填写芯片号').max(64, '芯片号不正确') }), req.query ?? {});
    const { tagByCard } = await loadTags();
    const r = await tagByCard(deps.sql, uid);
    return r.found ? { ...r, visit: null } : r;
  });
}

/**
 * 登记进餐的查回、作废结果只给「生效没有、哪次来访」（Codex 审查第二轮）：前台的查回带整张客人卡（会员手机号、余额、全部明细），
 * 那些要前台读的权限；平板只要知道这一笔登上了没有。照点单页查回（diningOpResult）的做法
 */
function mealOpResult(r: FrontdeskOpLookup): FrontdeskOpLookup {
  if (!r.found) return r;
  if (r.type !== 'meal_entry') return { found: false, abandoned: false };
  return { found: true, type: 'meal_entered', visitId: r.visit.id };
}

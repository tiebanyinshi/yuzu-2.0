// 手牌结账的服务费与自动抹零（门店需求 1205-00「服务费 10%：全场消费加 10%」、1205-18「开启后所有账单自动抹零」）：
// 结账核对（checkout-preview.ts）、结账（checkout.ts）、反结账（checkout-void.ts）共用；算法在 @shared/frontdesk-billing，页面也用它。
//   · 服务费：每位客人一行「服务费 10%」（charge_kind service_fee，与结账共用操作编号），在门票挂上账单的同一处挂；算进应收，
//     不进会员折扣、券、次卡的明细（coupon-checkout.ts couponLines 排除），部门营业额快照里归「其他」。店主 2026-12-07 CX01–CX03：
//     一律折后——收款里的会员折扣、券、次卡、团购券、优惠 / 整单打折都先扣，再乘比例（@shared/frontdesk-billing checkoutServiceFee）；
//   · 自动抹零：会员折扣、券、次卡、团购券都记好以后，记成那一行的自动折扣（规则 round_off、档 auto、没有授权人），
//     随单项打折一起进「单项折扣」那一笔（报表、日结算优惠）；反结账撤下、服务费那一行作废，重新结账按那时重算。
//   · 随票餐费（1206-07，charge_kind meal_extra）：按实际定票种以后票里没含、另收的餐，结账时每位客人一行（餐饮），与服务费一样随结账挂、
//     反结账作废；算服务费（全场消费加 10%，与原来入口照价收的餐一样），不进会员折扣、券、次卡的明细（couponLines 排除，核对时它还没挂上）。
//   · 随票娱乐费（店主 2026-12-10，WQ9，charge_kind leisure_extra）：这张票没有畅玩券、随门票结的娱乐费不到券价时照实另收，结账时每位客人一行，
//     与随票餐费一样随结账挂、反结账作废、算服务费、不打会员折扣、不用券和次卡。
// 都在结账已有的锁里（班次 → 同行组 → 来访 → 账单）读写，不另加锁（docs/LOCKING.md 第 1 节）。

import { checkoutRoundOff, visitFeeBase, withServiceFees, type RoundOffCandidate, type RoundOffMode, type RoundOffPlan, type ServiceFeePlan } from '@shared/frontdesk-billing';
import { formatYuan } from '@shared/money';
import { serviceFeeText } from '@shared/table-charges';
import type { Db, Tx } from '../../db';
import { conflict, unprocessable } from '../../lib/errors';
import { couponLines } from '../coupon-checkout';
import { leaveDiscountReason, type LeaveDiscounts } from '../team-leave-discounts';
import { assertSettled, type CheckoutPaymentInput } from './checkout-payments';
import { groupBuyHoldsOf } from './group-buy-holds';
import { insertAutoDiscount } from './line-discounts';

/** 团队套餐抵掉的一笔（group-deal 的 DealVisitPlan.covered）：ref 是 line:明细编号 / ticket / pass:… / meal / leisure / room:… */
type DealCovered = { ref: string; amount: number };

/** 丢牌赔偿那一行（visits.ts 换牌时挂的，来源「其他」、没有项目）名字的开头：不算服务费（团员结账的服务费 team-leave.ts 同一个条件） */
export const LOST_TAG_PREFIX = '手牌丢失赔偿';
const LOST_TAG_LINE = `${LOST_TAG_PREFIX}%`;

/**
 * 服务费的算法输入：每位客人的计费基数 = 已挂的明细（扣掉单项打折；服务费、丢牌赔偿、消费项目勾了「不收服务费」的——开瓶费、赔偿费，
 * FJ26，按结账这一刻的勾选——不算）+ 门票（扣掉门票打折）+ 房费 + 随票餐费
 * （1206-07，结账时才挂）。收款里的优惠由 checkoutServiceFee 再扣（CX03）。比例为 0（默认）时不查库、visits 为空
 */
export async function serviceFeePlanOf(
  db: Db,
  bp: number,
  visits: { visitId: number; billId: number; ticketNet: number; roomFee: number; mealExtra?: number; dealCovered?: readonly DealCovered[] }[],
): Promise<ServiceFeePlan> {
  if (bp <= 0 || visits.length === 0) return { bp: Math.max(0, bp), visits: [] };
  const rows = await db<{ billId: number; net: number }[]>`
    SELECT l.bill_id, sum(l.amount - coalesce((SELECT d.list_amount - d.final_amount FROM bill_line_discounts d
                                               WHERE d.line_id = l.id AND d.status = 'active' ORDER BY d.id DESC LIMIT 1), 0))::bigint AS net
    FROM bill_lines l LEFT JOIN service_items si ON si.id = l.item_id
    WHERE l.bill_id IN ${db(visits.map((v) => v.billId))} AND l.status = 'active'
      AND l.charge_kind IS DISTINCT FROM 'service_fee' AND l.charge_kind IS DISTINCT FROM 'group_package' AND l.charge_kind IS DISTINCT FROM 'group_min'
      AND NOT (l.source = 'other' AND l.item_id IS NULL AND l.name LIKE ${LOST_TAG_LINE})
      AND NOT coalesce(si.no_service_fee, false)
    GROUP BY l.bill_id`;
  const net = new Map(rows.map((r) => [Number(r.billId), Number(r.net)]));
  // 套餐抵掉的明细里「不收服务费」的（3d-3）：上面已经不算进基数，抵掉的那部分不再扣一次
  const coveredRefs = visits.flatMap((v) => (v.dealCovered ?? []).map((c) => c.ref)).filter((ref) => ref.startsWith('line:'));
  const noFee = new Set<string>();
  if (coveredRefs.length) {
    const ids = coveredRefs.map((ref) => Number(ref.slice(5)));
    for (const r of await db<{ id: number }[]>`
      SELECT l.id FROM bill_lines l JOIN service_items si ON si.id = l.item_id WHERE l.id IN ${db(ids)} AND si.no_service_fee`)
      noFee.add(`line:${Number(r.id)}`);
  }
  const coveredOf = (list: readonly DealCovered[] | undefined) => (list ?? []).reduce((n, c) => n + (noFee.has(c.ref) ? 0 : c.amount), 0);
  return {
    bp,
    visits: visits.map((v) => ({
      visitId: Number(v.visitId),
      // 团队套餐（店主 2026-12-11）：成交价含服务费——套餐那一行不算（上面不查它），套餐抵掉的也不算
      base: Math.max(0, visitFeeBase({ lineNet: net.get(Number(v.billId)) ?? 0, ticketNet: v.ticketNet, roomFee: v.roomFee, mealExtra: v.mealExtra ?? 0 }) - coveredOf(v.dealCovered)),
    })),
  };
}

/**
 * 团员离场时打过的会员折扣（CX104）按牌从服务费基数里整额减掉，与离场那一刻收的服务费同一个算法（自付基数 − 折扣）、与收款里的会员折扣一样按整额减。
 * 不走套餐抵扣那条路：那条会跳过「不收服务费」的行，两边就差几分到几元
 */
export const lessLeaveDiscounts = (plan: ServiceFeePlan, off: ReadonlyMap<number, number>): ServiceFeePlan =>
  off.size ? { ...plan, visits: plan.visits.map((v) => ({ ...v, base: Math.max(0, v.base - (off.get(v.visitId) ?? 0)) })) } : plan;

/** 结账时的服务费基数：按结账这一刻的门票（门票打折以后）与房费，与结账核对同一个算法 */
export async function checkoutServiceFeePlan(
  db: Db,
  bp: number,
  priced: { id: number; billId: number; ticket: { amount: number }; pick?: { mealAmount: number; leisureAmount?: number } }[],
  ticketDiscounts: Map<number, { discount: number }>,
  roomFees: { visitId: number; quote: { amount: number } }[],
  dealCovered: (visitId: number) => readonly DealCovered[] = () => [],
): Promise<ServiceFeePlan> {
  return serviceFeePlanOf(
    db,
    bp,
    priced.map((r) => ({
      visitId: Number(r.id),
      billId: Number(r.billId),
      dealCovered: dealCovered(Number(r.id)),
      mealExtra: (r.pick?.mealAmount ?? 0) + (r.pick?.leisureAmount ?? 0),
      ticketNet: r.ticket.amount - (ticketDiscounts.get(Number(r.id))?.discount ?? 0),
      roomFee: roomFees.filter((f) => f.visitId === Number(r.id)).reduce((n, f) => n + f.quote.amount, 0),
    })),
  );
}

/**
 * 自动抹零能记在哪几行（结账核对给页面、结账时再按同样的算一遍）：已挂的明细里会员折扣、券、次卡能用到的那些（没打过折、没被团购券抵掉），
 * 结账时挂上的门票（没打折、没被团购券抵掉的；ticket 为 0 = 不算），服务费那一行。不抹零时不查库。
 * 团员离场时打过会员折扣的行（leave，CX104）排在最后一档：套餐团又不收服务费时可能只剩它们，一行都没有的话团员抹掉的零头没处记、成了主手牌多付
 */
export async function roundOffPlanOf(
  db: Db,
  mode: RoundOffMode,
  billIds: number[],
  visits: { visitId: number; ticket: number }[],
  leave: Pick<LeaveDiscounts, 'rows'>,
  fees = new Map<number, number>(),
): Promise<RoundOffPlan> {
  if (mode === 'none') return { mode, candidates: [] };
  const lines = await couponLines(db, billIds);
  const candidates: RoundOffCandidate[] = [
    ...lines.filter((l) => l.amount > 0).map((l) => ({ ref: `line:${l.id}`, amount: Number(l.amount), coverable: true })),
    ...visits.filter((v) => v.ticket > 0).map((v) => ({ ref: `ticket:${v.visitId}`, amount: v.ticket, coverable: true })),
    ...leave.rows.map((r) => ({ ref: r.ref, amount: r.list - r.off, coverable: false, last: true })),
  ];
  // 服务费那几行（CX03 按收款里的优惠算，结账核对时还不知道）：页面与结账都按这次的服务费用 withServiceFees 补上
  return withServiceFees({ mode, candidates }, fees) ?? { mode, candidates };
}

/** 结账时这次抹掉多少、记在哪一行（在挂门票、服务费之前算，与结账核对时账单的样子一致；serviceFees 是这次按收款算出的各人服务费） */
export async function checkoutRoundOffOf(
  db: Db,
  mode: RoundOffMode,
  a: {
    visitIds: number[];
    billIds: number[];
    priced: { id: number; ticket: { amount: number } }[];
    ticketDiscounts: Map<number, unknown>;
    /** 团队套餐抵到门票的几位（门票那一行记了套餐抵扣，不再抹零） */
    dealTickets?: ReadonlySet<number>;
    /** CX104：团员离场时打过的会员折扣（折过的门票不照没打折的抹，折过的行排在最后一档） */
    leave: LeaveDiscounts;
    serviceFees: Map<number, number>;
    due: number;
    payments: readonly CheckoutPaymentInput[];
    /** CX95：押着的团员预付上记的零头合计（waivedOf），算进这次的抹零 */
    waived?: number;
  },
): Promise<{ amount: number; target: string | null }> {
  if (mode === 'none') return { amount: 0, target: null };
  const holds = await groupBuyHoldsOf(db, a.visitIds);
  const plan = await roundOffPlanOf(
    db,
    mode,
    a.billIds,
    a.priced.map((r) => {
      const id = Number(r.id);
      const coverable = !a.ticketDiscounts.has(id) && !a.dealTickets?.has(id) && !a.leave.ticketHit.has(id) && !holds.some((h) => h.coverTicket && h.visitId === id);
      return { visitId: id, ticket: coverable ? r.ticket.amount : 0 };
    }),
    a.leave,
    a.serviceFees,
  );
  return checkoutRoundOff(a.due, a.payments, plan, a.waived ?? 0);
}

/** 收款合计要等于 应收 − 单项打折 − 自动抹零；收款还按没抹零的数收的，说清楚是抹零的缘故 */
export function assertRoundedSettled(payments: CheckoutPaymentInput[], due: number, roundOff: number): number {
  const paid = payments.reduce((s, p) => s + p.amount, 0);
  if (roundOff > 0 && paid === due) {
    throw unprocessable('NOT_SETTLED', `已自动抹零 ${formatYuan(roundOff)}，这次只要收 ${formatYuan(due - roundOff)}；收款合计多了 ${formatYuan(roundOff)}，请刷新后重新核对`, {
      total: due - roundOff,
      paid,
      roundOff,
    });
  }
  return assertSettled(payments, due - roundOff);
}

/** 挂上一位客人的服务费那一行（账单已锁），返回明细编号 */
export async function insertServiceFeeLine(tx: Tx, a: { billId: number; amount: number; bp: number; key: string; date: string; staffId: number; at: Date }): Promise<number> {
  const [line] = await tx<{ id: number }[]>`
    INSERT INTO bill_lines (bill_id, source, item_id, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at, charge_kind)
    VALUES (${a.billId}, 'other', NULL, ${serviceFeeText(a.bp)}, ${a.amount}, 1, ${a.amount}, ${a.key}, ${a.date}, ${a.staffId}, ${a.at}, 'service_fee')
    RETURNING id`;
  await tx`UPDATE bills SET amount_cents = amount_cents + ${a.amount}, line_count = line_count + 1 WHERE id = ${a.billId}`;
  return line!.id;
}

/** 随票娱乐费那一行（2026-12-10，WQ9，charge_kind leisure_extra，来源「其他」，与本次结账共用操作编号）：返回明细编号 */
export async function insertLeisureExtraLine(tx: Tx, a: { billId: number; amount: number; name: string; key: string; date: string; staffId: number; at: Date }): Promise<number> {
  const [line] = await tx<{ id: number }[]>`
    INSERT INTO bill_lines (bill_id, source, item_id, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at, charge_kind)
    VALUES (${a.billId}, 'other', NULL, ${a.name}, ${a.amount}, 1, ${a.amount}, ${a.key}, ${a.date}, ${a.staffId}, ${a.at}, 'leisure_extra')
    RETURNING id`;
  await tx`UPDATE bills SET amount_cents = amount_cents + ${a.amount}, line_count = line_count + 1 WHERE id = ${a.billId}`;
  return line!.id;
}

/** 团队套餐 1 份、保底差额那一行（店主 2026-12-11 TD7，charge_kind group_package / group_min，来源「其他」、没有项目，与本次结账共用操作编号）：返回明细编号 */
export async function insertGroupDealLine(
  tx: Tx,
  a: { billId: number; kind: 'group_package' | 'group_min'; name: string; amount: number; key: string; date: string; staffId: number; at: Date },
): Promise<number | null> {
  // 成交价 0 元（全免的团）不挂；保底差额的人数写在名字里、记 1 份（明细的份数最多 99）
  if (a.amount <= 0) return null;
  const [line] = await tx<{ id: number }[]>`
    INSERT INTO bill_lines (bill_id, source, item_id, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at, charge_kind)
    VALUES (${a.billId}, 'other', NULL, ${a.name}, ${a.amount}, 1, ${a.amount}, ${a.key}, ${a.date}, ${a.staffId}, ${a.at}, ${a.kind})
    RETURNING id`;
  await tx`UPDATE bills SET amount_cents = amount_cents + ${a.amount}, line_count = line_count + 1 WHERE id = ${a.billId}`;
  return line!.id;
}

/** 随票餐费那一行（1206-07，charge_kind meal_extra，与本次结账共用操作编号）：返回明细编号 */
export async function insertMealExtraLine(tx: Tx, a: { billId: number; amount: number; name: string; key: string; date: string; staffId: number; at: Date }): Promise<number> {
  const [line] = await tx<{ id: number }[]>`
    INSERT INTO bill_lines (bill_id, source, item_id, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at, charge_kind)
    VALUES (${a.billId}, 'dining', NULL, ${a.name}, ${a.amount}, 1, ${a.amount}, ${a.key}, ${a.date}, ${a.staffId}, ${a.at}, 'meal_extra')
    RETURNING id`;
  await tx`UPDATE bills SET amount_cents = amount_cents + ${a.amount}, line_count = line_count + 1 WHERE id = ${a.billId}`;
  return line!.id;
}

/**
 * 团员离场时打过的会员折扣（CX104）记成那几行的自动折扣（门票挂上以后、最后那一单的会员折扣之前，账单已锁），返回记了哪几行。
 * 这次的自动抹零落在其中一行上的（别的行都记不下），合进那一行的同一条折扣：库里一行只能有一条有效折扣
 */
export async function postLeaveDiscounts(
  tx: Tx,
  leave: LeaveDiscounts,
  round: { amount: number; target: string | null },
  a: { billOf: (visitId: number) => number; ticketLineOf: ReadonlyMap<number, number>; staffId: number; opKey: string; date: string; at: Date },
): Promise<Map<string, number>> {
  const lines = new Map<string, number>();
  for (const r of leave.rows) {
    const lineId = r.lineId ?? a.ticketLineOf.get(r.visitId);
    // 核对时算的就是这几行（来访、账单已锁）：对不上整笔回滚
    if (!lineId) throw conflict('PRICE_CHANGED', '团员的会员折扣没能记上，账单可能刚刚有变化，请刷新后重新核对');
    const extra = round.target === r.ref ? round.amount : 0;
    await insertAutoDiscount(tx, {
      lineId,
      billId: a.billOf(r.visitId),
      amount: r.list,
      finalAmount: r.list - r.off - extra,
      rule: 'team_member',
      reason: leaveDiscountReason(r.who, extra),
      staffId: a.staffId,
      opKey: a.opKey,
      date: a.date,
      at: a.at,
    });
    lines.set(r.ref, lineId);
  }
  return lines;
}

/**
 * 记自动抹零（会员折扣、券、次卡、团购券都记好以后，账单还没结束）：记成那一行的自动折扣，那一行收 原价 − 抹零。
 * 返回记在了哪一行（没记为 null）
 */
export async function applyAutoRoundOff(
  tx: Tx,
  round: { amount: number; target: string | null },
  a: { ticketLineOf: Map<number, number>; feeLineOf: Map<number, number>; staffId: number; opKey: string; date: string; at: Date },
): Promise<number | null> {
  if (round.amount <= 0 || !round.target) return null;
  const [kind, raw] = round.target.split(':') as [string, string];
  const id = Number(raw);
  const lineId = kind === 'line' ? id : kind === 'ticket' ? a.ticketLineOf.get(id) : a.feeLineOf.get(id);
  const [line] = lineId ? await tx<{ billId: number; amount: number }[]>`SELECT bill_id, amount FROM bill_lines WHERE id = ${lineId} AND status = 'active'` : [];
  // 收款已按抹零以后的数核对过：记不上就整笔回滚（不该发生：能记的行与核对同一个算法挑的、都在账单锁里）
  if (!lineId || !line || Number(line.amount) <= round.amount) throw conflict('PRICE_CHANGED', '自动抹零没能记上，账单可能刚刚有变化，请刷新后重新核对');
  await insertAutoDiscount(tx, {
    lineId,
    billId: Number(line.billId),
    amount: Number(line.amount),
    finalAmount: Number(line.amount) - round.amount,
    rule: 'round_off',
    reason: '自动抹零',
    staffId: a.staffId,
    opKey: a.opKey,
    date: a.date,
    at: a.at,
  });
  return lineId;
}

/** 结账单上「单项折扣」那一笔的备注（含自动抹零、团队套餐抵扣、按摩礼遇、团员离场时打的会员折扣时写明各多少） */
export function lineDiscountRef(lines: number, roundOff: number, deal = 0, gift = 0, member = 0): string {
  const parts = [
    roundOff > 0 ? `自动抹零 ${formatYuan(roundOff)}` : '',
    deal > 0 ? `团队套餐抵 ${formatYuan(deal)}` : '',
    gift > 0 ? `按摩礼遇 ${formatYuan(gift)}` : '',
    member > 0 ? `团员会员折扣 ${formatYuan(member)}` : '',
  ].filter(Boolean);
  if (parts.length === 0) return `单项打折 ${lines} 行`;
  return (lines > 0 ? `单项打折 ${lines} 行，含${parts.join('、')}` : parts.join('、')).slice(0, 64);
}

/**
 * 反结账（账单已恢复在店、已锁）：这张结账单挂的服务费、随票餐费、随票娱乐费、团队套餐、保底差额那几行作废（下次结账按届时重算），
 * 记的自动抹零、团队套餐抵扣、按摩礼遇、团员离场时打的会员折扣撤下（那一行回到原价；重新结账时团员那几行照离场时存的再记）
 */
export async function voidCheckoutCharges(tx: Tx, a: { clientKey: string; billIds: number[]; voidText: string; staffId: number; at: Date }): Promise<void> {
  const fees = await tx<{ id: number; billId: number; amount: number }[]>`
    SELECT id, bill_id, amount FROM bill_lines
    WHERE post_key = ${a.clientKey} AND status = 'active' AND bill_id IN ${tx(a.billIds)}
      AND ((charge_kind = 'service_fee' AND source = 'other') OR (charge_kind = 'meal_extra' AND source = 'dining')
           OR (charge_kind IN ('leisure_extra', 'group_package', 'group_min') AND source = 'other'))
    ORDER BY id FOR UPDATE`;
  for (const l of fees) {
    await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${a.voidText}, voided_by = ${a.staffId}, voided_at = ${a.at} WHERE id = ${l.id}`;
    await tx`UPDATE bills SET amount_cents = amount_cents - ${l.amount}, line_count = line_count - 1 WHERE id = ${l.billId}`;
  }
  await tx`
    UPDATE bill_line_discounts SET status = 'revoked', revoked_by = ${a.staffId}, revoked_at = ${a.at},
           revoke_reason = CASE rule WHEN 'round_off' THEN '反结账，自动抹零撤下' WHEN 'massage_gift' THEN '反结账，按摩礼遇撤下'
                                     WHEN 'team_member' THEN '反结账，团员会员折扣撤下' ELSE '反结账，团队套餐抵扣撤下' END
    WHERE bill_id IN ${tx(a.billIds)} AND status = 'active' AND tier = 'auto' AND rule IN ('round_off', 'group_package', 'massage_gift', 'team_member')`;
}

// 退款单的核对要读的两样（只读，不加锁；开退款单时在结账单一行的锁里读，refunds.ts 调）：
//   · 结账单每一项里，写明抵哪几项的团购券、次卡抵掉了多少：客人这部分没付钱，不能退成现金（docs/CASHIER.md 第 3 节）；
//   · 按摩礼遇免过门票的，算进去的按摩是哪几项、还剩多少：给退款区提醒用，不改能退多少（docs/CASHIER_GIFTS.md 第 1.2 节）。
// 没写抵哪一项的团购券（通用代金券、手输的）、会员储值、挂账对不到项目，不在这里扣，照旧只按收款方式封顶。
// 次卡只记了卡、次数与金额：按同一批明细、同一个算法重算，几张卡都和当时记的对得上才用，对不上不猜。

import type { RefundOptions } from '@shared/checkout';
import { allocateCountCards } from '@shared/count-cards';
import { distributeInteger } from '@shared/kangmei-sales';
import type { Db } from '../../db';
import { couponLines } from '../coupon-checkout';
import { loadFrontdeskRules } from './common';
import { massageLinesOf } from './massage-gift';

interface ItemKey {
  category: string;
  name: string;
}
interface SnapshotItem extends ItemKey {
  quantity: number;
  amount: number;
}
interface SnapshotLine extends SnapshotItem {
  id: number;
  billId: number;
  /** 扣掉单项打折（含礼遇、抹零） */
  net: number;
}

export const refundItemKey = (i: ItemKey) => `${i.category}\u0000${i.name}`;

/** 已结的账单不能再动明细，有效的就是结账时的那些。类别、名称的归法与快照函数 yuzu_snapshot_checkout_items 同一套（它改了归法，这里跟着改） */
async function checkoutLines(db: Db, checkoutId: number): Promise<SnapshotLine[]> {
  return db<SnapshotLine[]>`
    SELECT l.id, l.bill_id,
           CASE WHEN l.charge_kind IN ('group_package', 'group_min') THEN '团队套餐'
                WHEN l.ticket_type_id IS NOT NULL THEN '门票'
                WHEN l.source = 'room' THEN coalesce(l.room_department, '客房')
                WHEN uc.line_id IS NOT NULL THEN coalesce(nullif(btrim(su.price->>'department'), ''), nullif(sp.business_type, ''), '派对房')
                WHEN l.item_id IS NULL THEN '其他（手动金额、赔偿等）'
                ELSE coalesce(nullif(si.category, ''), '未分类') END AS category,
           CASE WHEN rc.kind = 'night' THEN '房费（全天房）' WHEN rc.kind = 'half_day' THEN '超时半天' WHEN rc.kind = 'block' THEN '钟点房'
                WHEN uc.kind = 'fee' THEN '房费' WHEN uc.kind = 'open_fee' THEN '开台费' ELSE l.name END AS name,
           l.quantity, l.amount,
           greatest(0, l.amount - coalesce((SELECT d.list_amount - d.final_amount FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active'
                                            ORDER BY d.id DESC LIMIT 1), 0)) AS net
    FROM checkout_bills cb JOIN bill_lines l ON l.bill_id = cb.bill_id AND l.status = 'active'
    LEFT JOIN service_items si ON si.id = l.item_id
    LEFT JOIN room_stay_charges rc ON rc.line_id = l.id
    LEFT JOIN space_usage_charges uc ON uc.line_id = l.id
    LEFT JOIN space_usages su ON su.id = uc.usage_id
    LEFT JOIN spaces sp ON sp.id = su.space_id
    WHERE cb.checkout_id = ${checkoutId} ORDER BY l.id`;
}

/**
 * 明细归到结账单的哪一项。名称结账以后不会变，类别会（后台给项目换了类别）：同名的只有一项就是它；
 * 分在几个类别的，照现在的类别重新归一遍、每项份数与金额都和结账单一样才按类别认，不一样就说不准是哪一项，几项都给（unsure）
 */
function itemMatcher(lines: readonly SnapshotLine[], items: readonly SnapshotItem[]) {
  const rebuilt = new Map<string, { quantity: number; amount: number }>();
  for (const l of lines) {
    const r = rebuilt.get(refundItemKey(l)) ?? { quantity: 0, amount: 0 };
    rebuilt.set(refundItemKey(l), { quantity: r.quantity + l.quantity, amount: r.amount + l.amount });
  }
  return (line: SnapshotLine): { keys: string[]; unsure: boolean } => {
    const same = items.filter((i) => i.name === line.name);
    const sure = same.every((i) => {
      const r = rebuilt.get(refundItemKey(i));
      return r?.quantity === i.quantity && r.amount === i.amount;
    });
    if (same.length > 1 && !sure) return { keys: same.map(refundItemKey), unsure: true };
    return { keys: same.filter((i) => same.length === 1 || i.category === line.category).map(refundItemKey), unsure: false };
  };
}

/** 这张结账单上写明抵哪几项的团购券（门票是结账时挂上的那一行） */
async function boundCoupons(db: Db, checkoutId: number): Promise<{ amount: number; lineIds: Set<number> }[]> {
  const rows = await db<{ amount: number; lineIds: unknown[] }[]>`
    SELECT amount, bound_line_ids AS line_ids FROM group_buy_coupons
    WHERE checkout_id = ${checkoutId} AND status = 'active' AND bound_line_ids IS NOT NULL ORDER BY id`;
  return rows.map((r) => ({ amount: Number(r.amount), lineIds: new Set(r.lineIds.map(Number)) }));
}

/** 这张结账单的次卡各抵了哪几行多少；和当时记的次数、金额有一张对不上就都不用（空） */
async function countCardUnits(db: Db, pays: readonly { cardId: number; uses: number; amount: number }[], billIds: number[]): Promise<{ lineId: number; amount: number }[]> {
  if (pays.length === 0 || billIds.length === 0) return [];
  const cards = await db<{ id: number; itemIds: unknown[] | null; ticketTypeIds: unknown[] | null }[]>`
    SELECT id, item_ids, ticket_type_ids FROM count_cards WHERE id IN ${db(pays.map((p) => p.cardId))}`;
  const payOf = new Map(pays.map((p) => [Number(p.cardId), p]));
  const alloc = allocateCountCards(
    cards.map((c) => ({ cardId: Number(c.id), itemIds: (c.itemIds ?? []).map(Number), ticketTypeIds: (c.ticketTypeIds ?? []).map(Number), uses: payOf.get(Number(c.id))!.uses })),
    await couponLines(db, billIds),
  );
  const same = alloc.length === pays.length && alloc.every((a) => a.units.length === payOf.get(a.cardId)!.uses && a.amount === payOf.get(a.cardId)!.amount);
  return same ? alloc.flatMap((a) => a.units) : [];
}

type Cover = Required<Pick<RefundOptions['items'][number], 'covered' | 'coveredAmount' | 'coverUnsure'>>;
const NO_COVER: Cover = { covered: [], coveredAmount: 0, coverUnsure: false };

/** 结账单每一项里由团购券、次卡抵掉的（按 refundItemKey 取）；没有用过这两样的单只多查一次收款 */
export async function coveredByItem(db: Db, checkoutId: number, items: readonly SnapshotItem[]): Promise<(i: ItemKey) => Cover> {
  const pays = await db<{ method: 'coupon' | 'count_card'; amount: number; cardId: number | null; uses: number | null }[]>`
    SELECT method, amount, count_card_id AS card_id, count_card_uses AS uses FROM checkout_payments
    WHERE checkout_id = ${checkoutId} AND method IN ('coupon', 'count_card') ORDER BY id`;
  if (pays.length === 0) return () => NO_COVER;
  const lines = await checkoutLines(db, checkoutId);
  const byId = new Map(lines.map((l) => [Number(l.id), l]));
  const parts: { lineId: number; method: 'coupon' | 'count_card'; amount: number }[] = [];
  // 一张券抵几项、面值不够时按这几项打完折的金额摊，合计正好是这张券抵的
  for (const g of await boundCoupons(db, checkoutId)) {
    const targets = lines.filter((l) => g.lineIds.has(Number(l.id))).map((l) => ({ lineId: Number(l.id), weight: l.net, cap: l.net }));
    for (const [lineId, amount] of distributeInteger(targets, g.amount)) parts.push({ lineId, method: 'coupon', amount });
  }
  const cardPays = pays.flatMap((p) => (p.method === 'count_card' && p.cardId !== null ? [{ cardId: Number(p.cardId), uses: Number(p.uses), amount: Number(p.amount) }] : []));
  for (const u of await countCardUnits(db, cardPays, [...new Set(lines.map((l) => Number(l.billId)))])) parts.push({ lineId: u.lineId, method: 'count_card', amount: u.amount });

  const match = itemMatcher(lines, items);
  const out = new Map<string, Cover>();
  for (const p of parts) {
    const line = byId.get(p.lineId);
    if (!line || p.amount <= 0) continue;
    const { keys, unsure } = match(line);
    for (const k of keys) {
      const c = out.get(k) ?? { covered: [], coveredAmount: 0, coverUnsure: false };
      const before = c.covered.find((x) => x.method === p.method)?.amount ?? 0;
      out.set(k, {
        covered: [...c.covered.filter((x) => x.method !== p.method), { method: p.method, amount: before + p.amount }],
        coveredAmount: c.coveredAmount + p.amount,
        coverUnsure: c.coverUnsure || unsure,
      });
    }
  }
  return (i) => out.get(refundItemKey(i)) ?? NO_COVER;
}

/**
 * 按摩礼遇免掉的门票与换来它的按摩（只给退款区提醒，@shared/refund-hints 的 refundGiftNotice）。门槛按后台此刻的规则与这几位挂没挂会员取；
 * 几张手牌一起结的取最低的门槛、按摩合在一起算。照此刻的规则一张都够不上（结账以后改过门槛）就说不准，不提醒
 */
export async function refundGiftOf(db: Db, checkoutId: number, items: readonly (SnapshotItem & { refundedAmount: number })[]): Promise<RefundOptions['massageGift']> {
  const gifts = await db<{ off: number; cards: number }[]>`
    SELECT (d.list_amount - d.final_amount)::bigint AS off,
           (SELECT count(*) FROM jsonb_array_elements(coalesce(cb.ticket_detail->'cards', '[]'::jsonb)) t WHERE (t->>'base')::bigint > 0)::int AS cards
    FROM checkout_bills cb JOIN bill_line_discounts d ON d.bill_id = cb.bill_id AND d.status = 'active' AND d.rule = 'massage_gift'
    WHERE cb.checkout_id = ${checkoutId} ORDER BY d.id`;
  if (gifts.length === 0) return null;
  const visits = await db<{ billId: number; member: boolean }[]>`
    SELECT cb.bill_id, v.member_id IS NOT NULL AS member FROM checkout_bills cb JOIN visits v ON v.id = cb.visit_id WHERE cb.checkout_id = ${checkoutId}`;
  const rules = (await loadFrontdeskRules(db)).massageGift;
  const bound = await boundCoupons(db, checkoutId);
  const massage = (
    await massageLinesOf(
      db,
      visits.map((v) => Number(v.billId)),
    )
  ).filter((l) => !bound.some((g) => g.lineIds.has(Number(l.id))));
  const earned = visits.map((v) => {
    const every = v.member ? rules.memberEvery : rules.guestEvery;
    const sum = massage.filter((l) => Number(l.billId) === Number(v.billId)).reduce((n, l) => n + (l.finalAmount ?? l.amount), 0);
    return { every, n: every > 0 ? Math.floor(sum / every) : 0 };
  });
  // 用掉几张：得了几张与这几位能减的票取少的（massageGiftPlan 先减本牌、多的减同行，票减完为止）
  const count = Math.min(
    earned.reduce((n, e) => n + e.n, 0),
    gifts.reduce((n, g) => n + Math.max(1, g.cards), 0),
  );
  if (count === 0) return null;
  const lines = await checkoutLines(db, checkoutId);
  const match = itemMatcher(lines, items);
  const ids = new Set(massage.map((l) => Number(l.id)));
  const keys = new Set(lines.filter((l) => ids.has(Number(l.id))).flatMap((l) => match(l).keys));
  const mine = items.filter((i) => keys.has(refundItemKey(i)));
  return {
    amount: gifts.reduce((n, g) => n + Number(g.off), 0),
    count,
    each: gifts.length === count && gifts.every((g) => g.off === gifts[0]!.off) ? Number(gifts[0]!.off) : null,
    every: Math.min(...earned.filter((e) => e.n > 0).map((e) => e.every)),
    massage: Math.max(0, massage.reduce((n, l) => n + (l.finalAmount ?? l.amount), 0) - mine.reduce((n, i) => n + i.refundedAmount, 0)),
    items: mine.map((i) => ({ category: i.category, name: i.name })),
  };
}

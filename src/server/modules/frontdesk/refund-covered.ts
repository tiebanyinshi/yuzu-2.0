// 退款单的核对要读的两样（只读，不加锁；开退款单时在结账单一行的锁里读，refunds.ts 调）：
//   · 结账单每一项里，写明抵哪几项的团购券、次卡抵掉了多少：客人这部分没付钱，不能退成现金（docs/CASHIER.md 第 3 节）；
//   · 按摩礼遇免过门票的，免了哪几张票、算进去的按摩是哪几项：退掉按摩后扣回门票用（JD8，@shared/refund-gift，docs/CASHIER_GIFTS.md 第 1.2 节）。
// 没写抵哪一项的团购券（通用代金券、手输的）、会员储值、挂账对不到项目，不在这里扣，照旧只按收款方式封顶。
// 次卡只记了卡、次数与金额：按同一批明细、同一个算法重算，几张卡都和当时记的对得上才用，对不上不猜。

import type { RefundOptions } from '@shared/checkout';
import { allocateCountCards } from '@shared/count-cards';
import { distributeInteger } from '@shared/kangmei-sales';
import { parseYuan } from '@shared/money';
import type { Db } from '../../db';
import { couponLines } from '../coupon-checkout';
import { loadFrontdeskRules } from './common';
import { massageLinesOf, type MassageGiftRecord } from './massage-gift';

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

interface CoverPart {
  lineId: number;
  method: 'coupon' | 'count_card';
  amount: number;
}

/** 团购券、次卡各抵了哪一行多少，连同这张结账单的明细；没有用过这两样的单只多查一次收款（null） */
async function coverPartsOf(db: Db, checkoutId: number): Promise<{ lines: SnapshotLine[]; parts: CoverPart[] } | null> {
  const pays = await db<{ method: 'coupon' | 'count_card'; amount: number; cardId: number | null; uses: number | null }[]>`
    SELECT method, amount, count_card_id AS card_id, count_card_uses AS uses FROM checkout_payments
    WHERE checkout_id = ${checkoutId} AND method IN ('coupon', 'count_card') ORDER BY id`;
  if (pays.length === 0) return null;
  const lines = await checkoutLines(db, checkoutId);
  const parts: CoverPart[] = [];
  // 一张券抵几项、面值不够时按这几项打完折的金额摊，合计正好是这张券抵的
  for (const g of await boundCoupons(db, checkoutId)) {
    const targets = lines.filter((l) => g.lineIds.has(Number(l.id))).map((l) => ({ lineId: Number(l.id), weight: l.net, cap: l.net }));
    for (const [lineId, amount] of distributeInteger(targets, g.amount)) parts.push({ lineId, method: 'coupon', amount });
  }
  const cardPays = pays.flatMap((p) => (p.method === 'count_card' && p.cardId !== null ? [{ cardId: Number(p.cardId), uses: Number(p.uses), amount: Number(p.amount) }] : []));
  for (const u of await countCardUnits(db, cardPays, [...new Set(lines.map((l) => Number(l.billId)))])) parts.push({ lineId: u.lineId, method: 'count_card', amount: u.amount });
  return { lines, parts };
}

/** 结账单每一项里由团购券、次卡抵掉的（按 refundItemKey 取） */
export async function coveredByItem(db: Db, checkoutId: number, items: readonly SnapshotItem[]): Promise<(i: ItemKey) => Cover> {
  const found = await coverPartsOf(db, checkoutId);
  if (!found) return () => NO_COVER;
  const { lines, parts } = found;
  const byId = new Map(lines.map((l) => [Number(l.id), l]));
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

/** 礼遇那一行折扣的原因里写的门槛（massageGiftNote「按摩 ¥1,640，满 ¥1,600」），减的是同行按摩的没有 */
const everyInReason = (reason: string) => parseYuan(/满 ¥([\d,]+(?:\.\d{2})?)/.exec(reason)?.[1] ?? '');

/**
 * 升级以前结的单没记按摩礼遇的细目（ticket_detail.gift），照现有的记录补：门槛取折扣原因里写的，没写的（票减在同行身上）取后台此刻的规则；
 * 一张牌减了几张票的记成一张（按摩全不够了才扣）。一张都够不上（规则改过）就说不准，不扣
 */
async function legacyGifts(
  db: Db,
  checkoutId: number,
  bills: readonly { billId: number; member: boolean }[],
  cuts: readonly { billId: number; off: number; reason: string }[],
): Promise<MassageGiftRecord[]> {
  const rules = (await loadFrontdeskRules(db)).massageGift;
  const bound = await boundCoupons(db, checkoutId);
  const rows = await massageLinesOf(
    db,
    bills.map((b) => Number(b.billId)),
  );
  const out = bills.flatMap((b): MassageGiftRecord[] => {
    const mine = rows.filter((l) => Number(l.billId) === Number(b.billId) && !bound.some((g) => g.lineIds.has(Number(l.id))));
    // 抹零在算礼遇以后才记，不从按摩里扣
    const lines = mine.map((l): [number, number] => [Number(l.id), l.rule === 'round_off' ? l.amount : (l.finalAmount ?? l.amount)]);
    const own = cuts.find((c) => Number(c.billId) === Number(b.billId));
    const every = (own && everyInReason(own.reason)) ?? (b.member ? rules.memberEvery : rules.guestEvery);
    const massage = lines.reduce((n, [, amount]) => n + amount, 0);
    return every > 0 && massage >= every ? [{ every, massage, lines, cuts: [] }] : [];
  });
  return out.map((g, k) => (k === 0 ? { ...g, cuts: cuts.map((c) => Number(c.off)) } : g));
}

/**
 * 按摩礼遇免掉的门票与换来它的按摩（退掉按摩后扣回门票用，@shared/refund-gift 的 refundGiftOf）。照结账时记在结账单上的算；
 * 明细对不准是结账单哪一项的（同名又改过类别）不带上，当没退
 */
export async function refundGiftSource(db: Db, checkoutId: number, items: readonly SnapshotItem[]): Promise<NonNullable<RefundOptions['massageGift']> | null> {
  const cuts = await db<{ billId: number; off: number; reason: string }[]>`
    SELECT cb.bill_id, (d.list_amount - d.final_amount)::bigint AS off, d.reason
    FROM checkout_bills cb JOIN bill_line_discounts d ON d.bill_id = cb.bill_id AND d.status = 'active' AND d.rule = 'massage_gift'
    WHERE cb.checkout_id = ${checkoutId} ORDER BY d.id`;
  if (cuts.length === 0) return null;
  const bills = await db<{ billId: number; member: boolean; gift: MassageGiftRecord | null }[]>`
    SELECT cb.bill_id, v.member_id IS NOT NULL AS member, cb.ticket_detail->'gift' AS gift
    FROM checkout_bills cb JOIN visits v ON v.id = cb.visit_id WHERE cb.checkout_id = ${checkoutId} ORDER BY cb.bill_id`;
  const noted = bills.flatMap((b) => (b.gift ? [b.gift] : []));
  const gifts = noted.length ? noted : await legacyGifts(db, checkoutId, bills, cuts);
  if (gifts.length === 0) return null;

  const covered = await coverPartsOf(db, checkoutId);
  const lines = covered?.lines ?? (await checkoutLines(db, checkoutId));
  const match = itemMatcher(lines, items);
  const counted = new Map(gifts.flatMap((g, card) => g.lines.map(([id, value]) => [id, { card, value }] as const)));
  const parts = new Map<string, { units: number; value: number; cards: Set<number> }>();
  const spare = new Map<string, number>();
  for (const l of lines) {
    const { keys, unsure } = match(l);
    if (unsure || keys.length !== 1) continue;
    const key = keys[0]!;
    const hit = counted.get(Number(l.id));
    if (!hit) {
      // 没换免票的同名项目：券、次卡抵掉的那几份不能退现金，不算
      const off = (covered?.parts ?? []).filter((p) => p.lineId === Number(l.id)).reduce((n, p) => n + p.amount, 0);
      spare.set(key, (spare.get(key) ?? 0) + (l.net > 0 ? Math.ceil((l.quantity * Math.max(0, l.net - off)) / l.net) : l.quantity));
      continue;
    }
    const p = parts.get(key) ?? { units: 0, value: 0, cards: new Set<number>() };
    parts.set(key, { units: p.units + l.quantity, value: p.value + hit.value, cards: p.cards.add(hit.card) });
  }
  return {
    cuts: gifts.flatMap((g) => g.cuts).sort((a, b) => a - b),
    cards: gifts.map((g) => ({ every: g.every, massage: g.massage })),
    items: items.flatMap((i) => {
      const p = parts.get(refundItemKey(i));
      return p ? [{ category: i.category, name: i.name, units: p.units, value: p.value, spare: spare.get(refundItemKey(i)) ?? 0, card: p.cards.size === 1 ? [...p.cards][0]! : null }] : [];
    }),
  };
}

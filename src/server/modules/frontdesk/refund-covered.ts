// 退款单的核对：结账单每一项里，写明抵哪几项的团购券抵掉了多少。客人这部分没付钱，不能退成现金（docs/CASHIER.md 第 3 节）。
// 只读，不加锁；开退款单时在结账单一行的锁里读（refunds.ts 调）。
// 没写抵哪一项的团购券（通用代金券、手输的）、会员储值、挂账对不到项目，不在这里扣，照旧只按收款方式封顶。

import type { RefundOptions } from '@shared/checkout';
import { distributeInteger } from '@shared/kangmei-sales';
import type { Db } from '../../db';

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

type Cover = Required<Pick<RefundOptions['items'][number], 'covered' | 'coveredAmount' | 'coverUnsure'>>;
const NO_COVER: Cover = { covered: [], coveredAmount: 0, coverUnsure: false };

/** 结账单每一项里由团购券抵掉的（按 refundItemKey 取）；没有用过的单只多查一次 */
export async function coveredByItem(db: Db, checkoutId: number, items: readonly SnapshotItem[]): Promise<(i: ItemKey) => Cover> {
  const coupons = await boundCoupons(db, checkoutId);
  if (coupons.length === 0) return () => NO_COVER;
  const lines = await checkoutLines(db, checkoutId);
  const byId = new Map(lines.map((l) => [Number(l.id), l]));
  const parts: { lineId: number; method: 'coupon' | 'count_card'; amount: number }[] = [];
  // 一张券抵几项、面值不够时按这几项打完折的金额摊，合计正好是这张券抵的
  for (const g of coupons) {
    const targets = lines.filter((l) => g.lineIds.has(Number(l.id))).map((l) => ({ lineId: Number(l.id), weight: l.net, cap: l.net }));
    for (const [lineId, amount] of distributeInteger(targets, g.amount)) parts.push({ lineId, method: 'coupon', amount });
  }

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

// 部门营业额快照（数据库函数 yuzu_snapshot_checkout_items）的合成账单：事务里用临时表顶替账单、收款、团购券几张真表，
// 一次造几百张账单直接调函数，不走接口、不留数据。checkout-snapshot-share（随机守恒）与 upgrade-snapshot-coupon-floor（升级前后）共用。
import { readFileSync } from 'node:fs';
import type { Tx } from '../src/server/db';

/** 账单上的一行（金额分）；off 是单项打折减掉的 */
export interface SnapshotLine {
  id: number;
  name: string;
  /** 记客房那一类；不记的归「其他」 */
  room: boolean;
  amount: number;
  off: number;
}
export interface SnapshotBill {
  id: number;
  lines: SnapshotLine[];
  /** 抵了明细的团购券：这张抵多少、抵哪几行 */
  coupons: { amount: number; lineIds: number[] }[];
  /** 店内券 / 会员折扣：抵多少、命中哪几行 */
  perk: { amount: number; lineIds: number[] } | null;
  /** 整单优惠 / 免单 */
  waive: number;
}
export interface SnapshotRow {
  checkoutId: number;
  category: string;
  name: string;
  amount: number;
  discount: number;
}

/** 上一版（1169）的函数，换个名字放进临时模式：核对新旧结果逐分相同、确认用例拦得住旧写法 */
export const PREVIOUS = 'pg_temp.previous_snapshot';
function previousDefinition(): string {
  const text = readFileSync(new URL('../src/server/migrations/1169_cashier_discount_wcp.sql', import.meta.url), 'utf8');
  return text.slice(text.indexOf('CREATE OR REPLACE FUNCTION yuzu_snapshot_checkout_items')).replace('yuzu_snapshot_checkout_items', PREVIOUS);
}

/** 建临时表、写进这批账单。checked：项目快照带上真表的约束（每项优惠不超过应收），超了整句报错，和真结账一样 */
export async function stageBills(tx: Tx, bills: readonly SnapshotBill[], { checked = false } = {}): Promise<void> {
  for (const t of ['checkouts', 'checkout_payments', 'checkout_bills', 'bill_lines', 'bill_line_discounts', 'group_buy_coupons', 'room_stay_charges', 'space_usage_charges']) {
    await tx.unsafe(`CREATE TEMP TABLE ${t} ON COMMIT DROP AS SELECT * FROM public.${t} LIMIT 0`);
  }
  await tx.unsafe(`CREATE TEMP TABLE checkout_items (LIKE public.checkout_items${checked ? ' INCLUDING CONSTRAINTS' : ''}) ON COMMIT DROP`);
  await tx.unsafe(previousDefinition());
  const at = '2026-12-31T12:00:00Z';
  const fill = (table: string, rows: object[]) => tx.unsafe(`INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::text::jsonb)`, [JSON.stringify(rows)]);
  await fill(
    'checkouts',
    bills.map((b) => ({ id: b.id, created_at: at })),
  );
  await fill(
    'checkout_bills',
    bills.map((b) => ({ checkout_id: b.id, bill_id: b.id })),
  );
  await fill(
    'bill_lines',
    bills.flatMap((b) => b.lines.map((l) => ({ id: l.id, bill_id: b.id, status: 'active', source: l.room ? 'room' : 'other', name: l.name, quantity: 1, amount: l.amount, posted_at: at }))),
  );
  await fill(
    'bill_line_discounts',
    bills.flatMap((b) => b.lines.filter((l) => l.off > 0).map((l) => ({ id: l.id, line_id: l.id, status: 'active', list_amount: l.amount, final_amount: l.amount - l.off, created_at: at }))),
  );
  await fill(
    'group_buy_coupons',
    bills.flatMap((b) => b.coupons.map((c, i) => ({ id: b.id * 10 + i, checkout_id: b.id, amount: c.amount, bound_line_ids: c.lineIds, status: 'active', registered_at: at }))),
  );
  await fill(
    'checkout_payments',
    bills.flatMap((b) => [
      ...(b.perk ? [{ checkout_id: b.id, method: 'store_coupon', amount: b.perk.amount, coupon_lines: b.perk.lineIds }] : []),
      ...(b.waive > 0 ? [{ checkout_id: b.id, method: 'discount', amount: b.waive }] : []),
    ]),
  );
}

/** 给这批账单逐张记快照，读出来（按结账单、部门、项目排好）；每次先清掉上一次的 */
export async function snapshotRows(tx: Tx, fn = 'public.yuzu_snapshot_checkout_items'): Promise<Map<number, SnapshotRow[]>> {
  await tx`TRUNCATE pg_temp.checkout_items`;
  await tx.unsafe(`SELECT ${fn}(id, true) FROM pg_temp.checkouts ORDER BY id`);
  const out = new Map<number, SnapshotRow[]>();
  for (const r of await tx<SnapshotRow[]>`SELECT checkout_id, category, name, amount, discount FROM pg_temp.checkout_items ORDER BY checkout_id, category COLLATE "C", name COLLATE "C"`) {
    out.set(r.checkoutId, [...(out.get(r.checkoutId) ?? []), { ...r }]);
  }
  return out;
}

/** 收银台出过的那一单：三份 ¥88 用一张 ¥50 的团购券抵（每份 16.666… 元），再加一项 ¥499，剩下的整单免掉 */
export const FIFTY_ON_THREE: SnapshotBill = {
  id: 1,
  lines: [...[1, 2, 3].map((id) => ({ id, name: '果盘', room: false, amount: 8800, off: 0 })), { id: 4, name: '门票', room: false, amount: 49_900, off: 0 }],
  coupons: [{ amount: 5000, lineIds: [1, 2, 3] }],
  perk: null,
  waive: 3 * 8800 + 49_900 - 5000,
};

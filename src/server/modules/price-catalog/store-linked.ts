// 门票、夜间票与餐价在「全品类价目表 → 门店价格」里看（店主 2026-12-11，PL1–PL5，docs/PRICE_CATALOG.md 第 12 节）。
//   · 只看不改：票种还是只在「门票」页配（frontdesk/tickets.ts），餐价只在「餐饮 → 餐段」配（dining.ts），价目表读出来列在门店价格里。
//   · 编码：与价目表同一个门店计数（price_item_code_counters 的 store 行）接着往下排，登记在 price_item_codes，
//     名称键是「ticket:票种编号」「meal:餐段」——改名、改价、停用都不变（PL2）。票种新建时在同一个事务里取号；
//     升级前就有的票种与四段餐在应用启动时补号（做过的不再做）。
//   · 票种不分门店（全公司一套），编码登记在本店（编号 1）名下。
// 加锁（docs/LOCKING.md「价目表录入」）：取号只锁门店计数那一行（FOR UPDATE），锁上以后再查一遍登记、只给还没有的取号；
// 计数行永远最后锁（新建票种：票种的咨询锁 → 计数；价目表导入：价目表的锁 → 计数），不会互相等成环。

import { MEAL_LINKED_KEYS, mealLinkedRow, storeLinkedKey, ticketLinkedRow, type StoreLinkedRow } from '@shared/price-store-linked';
import type { TicketType } from '@shared/checkout';
import type { Db, Sql } from '../../db';
import { writeAudit } from '../../lib/audit';
import { DEFAULT_STORE_ID } from '../../lib/store-context';
import { loadDiningRules } from '../dining';
import { registerStoreLinkedCodes } from '../store-linked-codes';

/**
 * 存量补号（应用启动时，迁移之后；做过的不再做）：还没有编码的票种（按门票页的排序）与四段餐（早、午、晚、夜宵）一次补上，记一条审计。
 * 返回补了几项
 */
export async function backfillStoreLinkedCodes(sql: Sql, log: (msg: string) => void = () => {}): Promise<number> {
  const n = await sql.begin(async (tx) => {
    const types = await tx<{ id: number }[]>`SELECT id FROM ticket_types ORDER BY sort_order, id`;
    const keys = [...types.map((t) => storeLinkedKey.ticket(Number(t.id))), ...MEAL_LINKED_KEYS];
    const made = await registerStoreLinkedCodes(tx, keys, { staffId: null, source: 'backfill' });
    if (made.size === 0) return 0;
    await writeAudit(tx, {
      storeId: DEFAULT_STORE_ID,
      staffId: null,
      action: 'price_catalog',
      targetType: 'price_item_codes',
      detail: { action: 'store_linked_codes_backfill', label: `门票、餐价补项目编码 ${made.size} 项`, count: made.size, codes: Object.fromEntries(made) },
    });
    return made.size;
  });
  if (n > 0) log(`价目表项目编码：门票、餐价补号 ${n} 项`);
  return n;
}

/** 门店价格里的门票、夜间票（含停用的，按门票页的排序）与四段餐价，各带编码 */
export async function storeLinkedRows(db: Db): Promise<StoreLinkedRow[]> {
  const types = await db<TicketType[]>`
    SELECT id, name, price_12h, price_24h, note, active, is_default, sort_order, meals_12h, meals_24h, meal_periods, meal_prices, window_start, window_end, auto_pick, hours
    FROM ticket_types ORDER BY sort_order, id`;
  const codes = new Map(
    (
      await db<{ entryKey: string; itemCode: string }[]>`
      SELECT entry_key, item_code FROM price_item_codes WHERE store_id = ${DEFAULT_STORE_ID} AND (entry_key LIKE 'ticket:%' OR entry_key LIKE 'meal:%')`
    ).map((r) => [r.entryKey, r.itemCode]),
  );
  const { mealPeriods } = await loadDiningRules(db);
  return [
    ...types.map((t) => ticketLinkedRow({ ...t, id: Number(t.id) }, codes.get(storeLinkedKey.ticket(Number(t.id))) ?? null)),
    ...mealPeriods.map((p) => mealLinkedRow(p, codes.get(storeLinkedKey.meal(p.key)) ?? null)),
  ];
}

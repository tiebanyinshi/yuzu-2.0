// 门票、夜间票与餐价的项目编码取号（店主 2026-12-11，PL2，docs/PRICE_CATALOG.md 第 12 节）。单独一个文件：
// 新建票种（frontdesk/tickets.ts）在它的事务里调用，只依赖数据库，不引价目表与餐饮的其余模块；放在 modules/ 顶层、不放进
// price-catalog/：前台引价目表的 index 会经桌台结账绕回前台，模块初始化时桌台结账的输入校验还没定义（#409 CI 实测）。
// 加锁：只锁门店计数那一行（FOR UPDATE），锁上以后再查一遍登记、只给还没有的取号；计数行永远最后锁。

import { priceItemCode } from '@shared/price-catalog';
import type { Tx } from '../db';
import { DEFAULT_STORE_ID } from '../lib/store-context';

/**
 * 给还没有编码的几个名称键取号（照传进来的顺序），返回新取的「名称键 → 编码」。
 * 调用方在自己的事务里、按自己的顺序锁好别的之后调用；这里只锁门店计数一行
 */
export async function registerStoreLinkedCodes(tx: Tx, keys: readonly string[], opts: { staffId: number | null; source: 'backfill' | 'add' }): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (keys.length === 0) return out;
  const [counter] = await tx<{ lastNo: number }[]>`SELECT last_no FROM price_item_code_counters WHERE sheet = 'store' FOR UPDATE`;
  const have = new Set((await tx<{ entryKey: string }[]>`SELECT entry_key FROM price_item_codes WHERE store_id = ${DEFAULT_STORE_ID} AND entry_key IN ${tx([...keys])}`).map((r) => r.entryKey));
  const todo = [...new Set(keys)].filter((k) => !have.has(k));
  if (todo.length === 0) return out;
  let n = Number(counter?.lastNo ?? 0);
  const rows = todo.map((key) => {
    const code = priceItemCode('store', ++n);
    out.set(key, code);
    return { store_id: DEFAULT_STORE_ID, entry_key: key, sheet: 'store', item_code: code, source: opts.source, created_by: opts.staffId };
  });
  await tx`UPDATE price_item_code_counters SET last_no = ${n} WHERE sheet = 'store'`;
  await tx`INSERT INTO price_item_codes ${tx(rows)}`;
  return out;
}

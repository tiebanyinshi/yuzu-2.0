// 按店的设置（8.0.22，docs/MULTISTORE_V8022.md 第 4 节）：营业日切换时间、交班、钱箱、打印、前台 / 餐饮 / 客房 / 预约 /
// 技师 / 钟房 / 实时位置 / 导览 / 扣料这些规则，第二家店单独设过的用它自己的（store_settings），没设过的用全公司的；
// 本店照旧只用 settings。读、写都按当前门店（请求的上下文）。

import { STORE_SCOPED_SETTING_KEYS } from '@shared/stores';
import { isPool, type Db, type Sql, type Tx } from '../db';
import { sharedRead } from './shared-read';
import { currentStoreId, DEFAULT_STORE_ID } from './store-context';

const SCOPED = new Set<string>(STORE_SCOPED_SETTING_KEYS);
export const isStoreScopedKey = (key: string) => SCOPED.has(key);

/** 读一项设置：按店的项，当前门店不是本店、又单独设过的用门店的；不然用全公司的。读到的是几处共用的，不要改它 */
export async function settingRow<T>(db: SettingSource, key: string): Promise<{ value: T } | undefined> {
  if (db instanceof SettingRows) return db.row<T>(key);
  if (isPool(db)) return (await batchedRows(db, [key])).row<T>(key);
  const storeId = currentStoreId();
  if (storeId !== DEFAULT_STORE_ID && SCOPED.has(key)) {
    const [own] = await db<{ value: T }[]>`SELECT value FROM store_settings WHERE store_id = ${storeId} AND key = ${key}`;
    if (own) return own;
  }
  const [row] = await db<{ value: T }[]>`SELECT value FROM settings WHERE key = ${key}`;
  return row;
}

/** 还没去读的键，按连接池、门店各攒一份 */
const wanted = new WeakMap<Sql, Map<number, Set<string>>>();

/**
 * 不在事务里的设置读取拼成一批（一个请求要读好几项，千人在线时占全部查询的近三成）：上一批还在读时后到的先攒着，等它回来一起读。
 * 每一批都在里面的请求到了以后才去读（sharedRead），规则保存以后照旧马上生效；没人排队时来一个读一个，不多等
 */
function batchedRows(sql: Sql, keys: readonly string[]): Promise<SettingRows> {
  let stores = wanted.get(sql);
  if (!stores) wanted.set(sql, (stores = new Map()));
  const store = currentStoreId();
  const waiting = stores.get(store) ?? new Set<string>();
  stores.set(store, waiting);
  for (const k of keys) waiting.add(k);
  return sharedRead(sql, 'settings', () => {
    const batch = [...waiting];
    waiting.clear();
    return queryRows(sql, batch);
  });
}

/** 只供本次读取。禁止跨店复用或把漏查的键当成「从未设置」。 */
class SettingRows {
  constructor(
    private readonly store: number,
    private readonly requested: ReadonlySet<string>,
    private readonly values: ReadonlyMap<string, unknown>,
  ) {}

  row<T>(key: string): { value: T } | undefined {
    if (this.store !== currentStoreId() || !this.requested.has(key)) throw new Error('设置读取范围不匹配');
    return this.values.has(key) ? { value: this.values.get(key) as T } : undefined;
  }
}
export type SettingSource = Db | SettingRows;

/** 一次读取同一时点的公司设置、分店覆盖和分店名。JSON null 是有效覆盖，未设的项才回落。 */
export const readSettingRows = (db: Db, keys: string[]): Promise<SettingRows> => (isPool(db) ? batchedRows(db, keys) : queryRows(db, keys));

async function queryRows(db: Db, keys: string[]): Promise<SettingRows> {
  const store = currentStoreId();
  type Row = { key: string; value: unknown };
  const rows =
    store === DEFAULT_STORE_ID
      ? await db<Row[]>`SELECT key, value FROM settings WHERE key = ANY(${keys}::text[])`
      : await db<Row[]>`
        SELECT DISTINCT ON (key) key, value FROM (
          SELECT key, value, 0 AS priority FROM settings WHERE key = ANY(${keys}::text[])
          UNION ALL
          SELECT key, value, 1 FROM store_settings WHERE store_id = ${store} AND key = ANY(${keys.filter(isStoreScopedKey)}::text[])
          UNION ALL
          SELECT 'store_name', to_jsonb(name), 2 FROM stores WHERE id = ${store} AND ${keys.includes('store_name')}::boolean
        ) combined ORDER BY key, priority DESC`;
  return new SettingRows(store, new Set(keys), new Map(rows.map((r) => [r.key, r.value])));
}

/** 写一项设置（调用方已经取了设置锁）：按店的项在第二家店里写进 store_settings；「不限」「全天」存 JSON null；staffId 为空的是启动时的一次性换算 */
export async function upsertSetting(tx: Tx, key: string, value: unknown, staffId: number | null): Promise<void> {
  const storeId = currentStoreId();
  const json = value === null ? tx`'null'::jsonb` : tx.json(value as never);
  if (storeId !== DEFAULT_STORE_ID && SCOPED.has(key)) {
    await tx`
      INSERT INTO store_settings (store_id, key, value, updated_at, updated_by) VALUES (${storeId}, ${key}, ${json}, now(), ${staffId})
      ON CONFLICT (store_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`;
    return;
  }
  await tx`
    INSERT INTO settings (key, value, updated_at, updated_by) VALUES (${key}, ${json}, now(), ${staffId})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`;
}

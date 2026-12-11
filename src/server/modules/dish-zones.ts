// 菜品按菜限制能点的分区（店主 2026-12-11：菜品导入模板换成门店的《汤崎菜品和奶茶导入模板》，「关联消费分区」按菜限制）：
//   · 存在按店的设置 dish_zone_limits：{ "菜的编号": [分区编号, …] }（与「分组默认档口」把档口编号存在 dining_rules.groupStations 同一个做法，
//     不加表：924 以后的三位迁移号都已有人预留）；没有这道菜的、或者列的分区都不是这家店的，哪个分区都能点；
//   · 下单时 menu-rules.ts 的 assertZoneCategories 一起核对：限了分区的菜，桌台不在这几个分区里的不能点（桌台没有分区的也不能点）；
//     只刷手牌、不知道坐在哪的单不看分区（与「分类在哪能点」一样）；
//   · 分区删之前看有没有菜限在它上面，有的不能删（dining-zones.ts）；停用分区照旧（停用分区的桌本来就开不了台）。
//
// 加锁（docs/LOCKING.md「菜品管理」）：写的人先取「菜品维护」咨询锁与菜品行，再取门店的「分区」咨询锁，然后读改写这一项设置；
// 删分区取「分区」咨询锁以后读这一项；下单只读、不加锁。

import { MAX_DINING_ZONES } from '@shared/dining';
import type { Db, Tx } from '../db';
import { unprocessable } from '../lib/errors';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { upsertSetting } from '../lib/store-settings';

export const DISH_ZONE_LIMITS_KEY = 'dish_zone_limits';

type RawLimits = Record<string, number[]>;

/** 这家店自己存的那一份（不像别的按店设置那样回落到全公司的：分区是按店的，别的店的分区编号在这里没有意义） */
async function ownLimits(db: Db): Promise<RawLimits> {
  const storeId = currentStoreId();
  const [row] =
    storeId === DEFAULT_STORE_ID
      ? await db<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${DISH_ZONE_LIMITS_KEY}`
      : await db<{ value: unknown }[]>`SELECT value FROM store_settings WHERE store_id = ${storeId} AND key = ${DISH_ZONE_LIMITS_KEY}`;
  const value = row?.value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: RawLimits = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[1-9][0-9]*$/.test(k) || !Array.isArray(v)) continue;
    const ids = v.filter((x): x is number => Number.isSafeInteger(x) && x > 0);
    if (ids.length) out[k] = [...new Set(ids)];
  }
  return out;
}

/** 这家店的分区编号 → 名称、在不在用（按排序） */
export async function storeZones(db: Db): Promise<{ id: number; name: string; active: boolean }[]> {
  const rows = await db<{ id: number; name: string; active: boolean }[]>`
    SELECT id, name, active FROM dining_zones WHERE store_id = ${currentStoreId()} ORDER BY sort_order, id`;
  return rows.map((z) => ({ id: Number(z.id), name: z.name, active: z.active }));
}

/**
 * 每道菜限定能点的分区（菜的编号 → 分区编号，按分区的排序）；只留这家店现在还有的分区，留不下的菜不在里面（哪都能点）。
 * 传了 zones 的不再查分区
 */
export async function loadDishZoneLimits(db: Db, zones?: readonly { id: number }[]): Promise<Map<number, number[]>> {
  const raw = await ownLimits(db);
  if (Object.keys(raw).length === 0) return new Map();
  const order = (zones ?? (await storeZones(db))).map((z) => z.id);
  const out = new Map<number, number[]>();
  for (const [k, ids] of Object.entries(raw)) {
    const mine = order.filter((id) => ids.includes(id));
    if (mine.length) out.set(Number(k), mine);
  }
  return out;
}

/** 限定在这个分区上的菜（删分区前核对用；调用方已取「分区」咨询锁） */
export async function dishesLimitedToZone(tx: Tx, zoneId: number): Promise<{ id: number; name: string }[]> {
  const raw = await ownLimits(tx);
  const ids = Object.entries(raw)
    .filter(([, zones]) => zones.includes(zoneId))
    .map(([k]) => Number(k));
  if (ids.length === 0) return [];
  return tx<{ id: number; name: string }[]>`SELECT id, name FROM service_items WHERE id IN ${tx(ids)} ORDER BY name, id`;
}

/** 交上来的分区编号：要是这家店的分区（停用的也算，启用以后照用）；返回按分区排序的编号 */
export async function checkZoneIds(tx: Tx, ids: readonly number[], zones?: readonly { id: number; name: string }[]): Promise<number[]> {
  if (ids.length > MAX_DINING_ZONES) throw unprocessable('DISH_ZONE_UNKNOWN', `一道菜最多限 ${MAX_DINING_ZONES} 个分区`);
  const all = zones ?? (await storeZones(tx));
  const missing = ids.filter((id) => !all.some((z) => z.id === id));
  if (missing.length) throw unprocessable('DISH_ZONE_UNKNOWN', '选的分区有的已经删掉了，请刷新后重新选');
  return all.filter((z) => ids.includes(z.id)).map((z) => z.id);
}

/**
 * 改几道菜限定的分区（事务里；「菜品维护」锁、这几道菜、门店的「分区」锁都已取）：值为空数组或 null 的去掉限制（哪都能点）。
 * 只改给了的菜，别的菜原样；顺手去掉已经删掉的分区
 */
export async function writeDishZoneLimits(tx: Tx, changes: ReadonlyMap<number, readonly number[] | null>, staffId: number): Promise<void> {
  if (changes.size === 0) return;
  const raw = await ownLimits(tx);
  const alive = new Set((await storeZones(tx)).map((z) => z.id));
  const next: RawLimits = {};
  for (const [k, ids] of Object.entries(raw)) {
    const kept = ids.filter((id) => alive.has(id));
    if (kept.length) next[k] = kept;
  }
  for (const [itemId, ids] of changes) {
    if (ids && ids.length) next[String(itemId)] = [...ids];
    else delete next[String(itemId)];
  }
  await upsertSetting(tx, DISH_ZONE_LIMITS_KEY, next, staffId);
}

/** 审计、导入预览里的写法：「大厅、包房」；没限的写「所有分区」 */
export const zonesText = (ids: readonly number[] | undefined, zones: readonly { id: number; name: string }[]): string =>
  ids && ids.length ? ids.map((id) => zones.find((z) => z.id === id)?.name ?? `#${id}`).join('、') : '所有分区';

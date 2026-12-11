// 菜品草稿（店主 2026-12-11：门店模板「不用填完也能导，识别到多少导多少，导成草稿」，shared/dishes.ts 的 DISH_DRAFT_FIELDS）：
//   · 存在全公司的设置 dish_drafts：{ "菜的编号": ["价格", "出品档口", …] }（菜品是全公司的；与 dish_zone_limits 一样不加表，
//     924 以后的三位迁移号都已有人预留）；
//   · 价格、出品档口两样看菜现在的样子算：改了价（不再是先记的 1 分）、这个小类设了默认档口，就不算缺了；
//     小类、出品档口、分区在菜品编辑里保存一次就算补齐（页面上看得到这几样），导入时这一行写了那一项也算；
//   · 还缺东西的不能上架（单道、批量、导入的「售卖状态」、后台价目都一样）。
//
// 加锁：写的人都已持「菜品维护」咨询锁（导入、单道编辑、上架都在 runDishOp 里），读改写这一项设置不会两笔同时做；
// 后台价目上架时只读这一项（那一行项目已经 FOR UPDATE 锁住，草稿的标记只在「菜品维护」锁里删）。

import { sortTiers, type TierPrice } from '@shared/catalog';
import { diningSlotOf, slotKey, type DiningRules, type DiningSlot } from '@shared/dining';
import { dishDraftHowTo, dishDraftText, isDishDraftField, isDraftPrice, type DishDraftField } from '@shared/dishes';
import type { Db, Tx } from '../db';
import { unprocessable } from '../lib/errors';
import { settingRow, upsertSetting } from '../lib/store-settings';
import { loadDiningOutlets } from './dining-v8139';
import { pricesColumn } from './pricing';

export const DISH_DRAFTS_KEY = 'dish_drafts';

/** 存着的标记（没算价格、默认档口）：菜的编号 → 缺的几样 */
export async function loadDishDrafts(db: Db): Promise<Map<number, DishDraftField[]>> {
  const [row] = await db<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${DISH_DRAFTS_KEY}`;
  const value = row?.value;
  const out = new Map<number, DishDraftField[]>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[1-9][0-9]*$/.test(k) || !Array.isArray(v)) continue;
    const fields = [...new Set(v.filter(isDishDraftField))];
    if (fields.length) out.set(Number(k), fields);
  }
  return out;
}

/** 改几道菜的标记（「菜品维护」锁已取）：空数组或 null 的去掉（不再是草稿）；没给的菜原样 */
export async function writeDishDrafts(tx: Tx, changes: ReadonlyMap<number, readonly DishDraftField[] | null>, staffId: number): Promise<void> {
  if (changes.size === 0) return;
  const now = await loadDishDrafts(tx);
  let changed = false;
  for (const [id, fields] of changes) {
    const before = now.get(id);
    if (fields && fields.length) {
      if (before && before.join() === fields.join()) continue;
      now.set(id, [...fields]);
      changed = true;
    } else if (before) {
      now.delete(id);
      changed = true;
    }
  }
  if (!changed) return;
  await upsertSetting(tx, DISH_DRAFTS_KEY, Object.fromEntries([...now].map(([id, fields]) => [String(id), fields])), staffId);
}

/** 去掉一道菜的几样标记（导入这一行写了、菜品编辑保存了）；这道菜本来不是草稿的什么都不做 */
export async function clearDishDraft(tx: Tx, id: number, fields: readonly DishDraftField[], staffId: number): Promise<void> {
  const before = (await loadDishDrafts(tx)).get(id);
  if (!before) return;
  const left = before.filter((f) => !fields.includes(f));
  if (left.length !== before.length) await writeDishDrafts(tx, new Map([[id, left]]), staffId);
}

/** 现在还缺的：价格改过了、小类设了默认档口的不算 */
export function effectiveDraft(
  stored: readonly DishDraftField[] | undefined,
  dish: { prices: readonly { price: number }[]; slot: DiningSlot },
  groupStations: Readonly<Record<string, number>> | undefined,
): DishDraftField[] {
  if (!stored || stored.length === 0) return [];
  return stored.filter((f) => {
    if (f === '价格') return isDraftPrice(dish.prices);
    if (f === '出品档口') return groupStations?.[slotKey(dish.slot)] === undefined;
    return true;
  });
}

/** 分组默认档口（dining_rules.groupStations；不引 dining.ts，后台价目也用这里） */
export async function groupStationsNow(db: Db): Promise<Record<string, number>> {
  return (await settingRow<Partial<DiningRules>>(db, 'dining_rules'))?.value?.groupStations ?? {};
}

/** 上架前（这道菜已锁住）：还缺东西的拒绝；不是草稿的什么都不查 */
export async function assertDraftComplete(db: Db, id: number): Promise<void> {
  const stored = (await loadDishDrafts(db)).get(id);
  if (!stored) return;
  const [row] = await db<{ name: string; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null; prices: TierPrice[] }[]>`
    SELECT i.name, i.category, i.dining_outlet, i.dining_group, s.name AS station_name, ${pricesColumn(db, { base: true })} AS prices
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id = ${id}`;
  if (!row) return;
  const { assigned: _assigned, ...slot } = diningSlotOf({ outlet: row.diningOutlet, group: row.diningGroup, category: row.category, stationName: row.stationName ?? '' }, await loadDiningOutlets(db));
  const dish = { name: row.name, prices: sortTiers(row.prices), slot };
  const left = effectiveDraft(stored, dish, await groupStationsNow(db));
  if (left.length) throw unprocessable('DISH_DRAFT', `「${dish.name}」是导入的${dishDraftText(left)}，补齐以前不能上架：${dishDraftHowTo(left)}`, { draft: left });
}

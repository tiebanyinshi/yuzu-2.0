// 自助桌上要另收费的菜（店主 2027-01-02 MX6、MX8，docs/EMENU_BUFFET_DRINKS.md 第 3.1 节）：餐厅的酒水，判断在 @shared/dining 的 isBuffetExtraChargeSlot。
// 门店系统一律按菜现在的点单分类现算，不信页面带来的。只读、不加锁；不引用 dining.ts、tables.ts，谁都能引用它。

import { diningSlotOf, isBuffetExtraChargeSlot } from '@shared/dining';
import type { Db } from '../db';
import { unprocessable } from '../lib/errors';
import { loadDiningOutlets } from './dining-v8139';

/** 这几道菜的名字，和哪些在自助桌上要另收费 */
export async function extraChargeItems(db: Db, itemIds: readonly number[]): Promise<{ nameOf: (id: number) => string; isExtra: (id: number) => boolean }> {
  const ids = [...new Set(itemIds)];
  const rows = ids.length
    ? await db<{ id: number; name: string; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null }[]>`
        SELECT i.id, i.name, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
        FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${db(ids)}`
    : [];
  const outlets = await loadDiningOutlets(db);
  const names = new Map(rows.map((r) => [Number(r.id), r.name]));
  const extra = new Set(
    rows.filter((r) => isBuffetExtraChargeSlot(diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, outlets))).map((r) => Number(r.id)),
  );
  return { nameOf: (id) => names.get(id) ?? '这道菜', isExtra: (id) => extra.has(id) };
}

/**
 * 自助桌的桌台账单不收酒水（MX6）：这张账单上的菜都会折成 0，酒水记上来就成了免费。给自助桌记菜只有 postSessionLinesTx 一处，
 * 它记之前问这里——不管从平板、点单页还是以后新加的入口来都拦得住。有手牌的先走 buffet-drinks.ts 拆单，到这里已经没有酒水
 */
export async function assertNoDrinks(db: Db, itemIds: readonly number[]): Promise<void> {
  const { nameOf, isExtra } = await extraChargeItems(db, itemIds);
  const drinks = [...new Set(itemIds)].filter(isExtra);
  if (drinks.length === 0) return;
  const names = drinks.map(nameOf);
  throw unprocessable('DRINK_TAG_REQUIRED', `${names.map((n) => `「${n}」`).join('')}是另收费的酒水，不在自助里：请填客人的手牌，照原价记到手牌上`, { field: 'tag', items: names, itemIds: drinks });
}

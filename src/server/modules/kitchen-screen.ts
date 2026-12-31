// 菜品 SKU 表第 2 批 2c：厨房屏开关（店主 2026-12-14「厨房屏先不用」、TS2「后厨现在没有屏幕」，SM22，docs/DISH_SKU_MATRIX.md 第 2 节）。
//   · 「厨房屏」关着（默认）：在厨房做的菜（出品单、子项单）出单就算已出餐（「出餐后要点上菜」关着的直接算已上），按出餐的时候记用料；
//     水吧、果吧的菜照旧在吧台屏上开始做、做好。哪道菜在哪做与出品屏、吧台屏分菜同一个算法：菜的点单分类（没设的按分类、档口推断，
//     diningSlotOf；手工的临时项目算厨房）。档口属于哪一处（2b）第 3 批起与菜一致，这里不另看档口。
//   · 等叫着的不算：起菜（整道或套餐里单独的一道）出单的那一刻再算已出餐。
//   · 不另取锁：出品单是这个事务里刚插入的，或者调用方已经锁住（起菜：出品单 FOR UPDATE；单道起菜：出品单 KEY SHARE → 子项单 FOR UPDATE）。
// 不读 dining.ts（它引用这里）：规则直接读设置那一行，与 loadDiningRules 同一个合并法。

import { customItemOutlet, DEFAULT_DINING_RULES, diningOutletsOf, diningSlotOf, type DiningOutlet, type DiningOutletDef, type DiningRules } from '@shared/dining';
import { settingRow, type SettingSource } from '../lib/store-settings';
import type { Db, Tx } from '../db';
import { recordPartUsage, recordRecipeUsage } from './stock-usage';

/** 厨房屏关着吗（关着 = 在厨房做的菜出单就算已出餐）；连同「出餐后要点上菜」、点单分类的名单一起给 */
export async function paperKitchen(db: SettingSource): Promise<{ paper: boolean; trackServed: boolean; outlets: readonly DiningOutletDef[] }> {
  const row = await settingRow<Partial<DiningRules>>(db, 'dining_rules');
  const r = { ...DEFAULT_DINING_RULES, ...row?.value };
  return { paper: !r.kitchenScreen, trackServed: r.trackServed, outlets: diningOutletsOf(r) };
}

/** 这道菜在厨房做（出品屏上），不在吧台屏上做：与出品屏、吧台屏分菜同一个判断（点单分类是水吧、果吧的在吧台） */
export const madeInKitchen = (outlet: DiningOutlet | null): boolean => outlet !== 'water' && outlet !== 'fruit';

/** 出品单、子项单的菜品信息（LEFT JOIN service_items si 与 si 的档口 iss 查出来的） */
export interface DishRaw {
  itemId: number | null;
  diningOutlet: string | null;
  diningGroup: string | null;
  category: string | null;
  itemStation: string | null;
  /** 出品单进的档口（临时项目没有菜品，看它；子项单都有菜品，不带） */
  stationName?: string;
  stationOutlet?: string | null;
}
const outletOf = (r: DishRaw, outlets: readonly DiningOutletDef[]): DiningOutlet | null =>
  r.itemId === null
    ? customItemOutlet({ stationName: r.stationName ?? '', stationOutlet: r.stationOutlet ?? null })
    : diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.itemStation }, outlets).outlet;

/** 这道菜（查出来的菜品信息）算不算「厨房屏停用、出单就算已出餐」 */
export function onPaper(raw: DishRaw, k: { paper: boolean; outlets: readonly DiningOutletDef[] }): boolean {
  return k.paper && madeInKitchen(outletOf(raw, k.outlets));
}

/** 还没上的菜（PendingDish）：厨房屏停用时出单就算已出餐的标出来（页面不标「出餐几分钟还没上」、催菜打「催单」） */
export async function markPaper<T extends { id: number }>(db: Db, rows: readonly T[]): Promise<(T & { paper?: boolean; noTicket?: boolean })[]> {
  const k = await paperKitchen(db);
  if (!k.paper || rows.length === 0) return [...rows];
  // no_ticket：这一单没有哪张厨房单写着这道菜（档口没绑打印机、本机打印）——厨房不知道有它（试营业前排查，2026-12-31）
  const raw = await db<(DishRaw & { id: number; noTicket: boolean })[]>`
    SELECT k.id, k.item_id, si.dining_outlet, si.dining_group, si.category, iss.name AS item_station, ks.name AS station_name, ks.outlet AS station_outlet,
           NOT EXISTS (SELECT 1 FROM kitchen_tickets t WHERE t.order_no = k.order_no AND t.store_id = k.store_id
                        AND (t.kind = 'order' OR (t.kind = 'master' AND k.station_id = ANY (t.station_ids)) OR (t.kind IN ('station', 'dish') AND t.station_id = k.station_id))) AS no_ticket
    FROM kitchen_items k JOIN kitchen_stations ks ON ks.id = k.station_id LEFT JOIN service_items si ON si.id = k.item_id LEFT JOIN kitchen_stations iss ON iss.id = si.station_id
    WHERE k.id IN ${db(rows.map((r) => Number(r.id)))}`;
  const byId = new Map(raw.filter((r) => onPaper(r, k)).map((r) => [Number(r.id), r]));
  return rows.map((r) => {
    const x = byId.get(Number(r.id));
    return x ? { ...r, paper: true, ...(x.noTicket ? { noTicket: true } : {}) } : r;
  });
}

/**
 * 厨房屏关着时，把这几道（出品单）、这几样（单独出的子项单）里在厨房做、待做、没在等叫的记成已出餐；返回记了的出品单与子项单。
 * 出品单：「出餐后要点上菜」关着的直接算已上（与厨房屏上做好一样）；跟着它出的子项单一起算出餐。
 * 子项单：这一样在厨房做、自己和它的套餐都没在等叫的才算。
 * 包房套餐里单独等叫的，出单时就算已上也不自动起菜（要服务员单独起菜），不然等叫的那一道会马上打出来。
 */
export async function paperKitchenDone(tx: Tx, a: { itemIds?: readonly number[]; partIds?: readonly number[]; at: Date; actorId: number }): Promise<{ items: number[]; parts: number[] }> {
  const itemIds = [...new Set(a.itemIds ?? [])];
  const partIds = [...new Set(a.partIds ?? [])];
  if (itemIds.length === 0 && partIds.length === 0) return { items: [], parts: [] };
  const k = await paperKitchen(tx);
  if (!k.paper) return { items: [], parts: [] };
  const items: number[] = [];
  const parts: number[] = [];
  if (itemIds.length) {
    const rows = await tx<(DishRaw & { id: number })[]>`
      SELECT k.id, k.item_id, si.dining_outlet, si.dining_group, si.category, iss.name AS item_station, ks.name AS station_name, ks.outlet AS station_outlet
      FROM kitchen_items k JOIN kitchen_stations ks ON ks.id = k.station_id LEFT JOIN service_items si ON si.id = k.item_id LEFT JOIN kitchen_stations iss ON iss.id = si.station_id
      WHERE k.id IN ${tx(itemIds)} AND k.status = 'queued' AND NOT k.hold ORDER BY k.id`;
    items.push(...rows.filter((r) => onPaper(r, k)).map((r) => Number(r.id)));
    if (items.length) {
      // 状态只能一步一步走（yuzu_kitchen_item_guard：待做 → 已出餐 → 已上），与厨房屏上做好、出餐即算上菜同样两步
      await tx`UPDATE kitchen_items SET status = 'done', done_at = ${a.at}, done_by = ${a.actorId} WHERE id IN ${tx(items)}`;
      if (!k.trackServed) await tx`UPDATE kitchen_items SET status = 'served', served_at = ${a.at}, served_by = ${a.actorId} WHERE id IN ${tx(items)}`;
      const following = await tx<{ id: number }[]>`
        UPDATE kitchen_item_parts SET status = 'done', done_at = ${a.at}, done_by = ${a.actorId}
        WHERE kitchen_item_id IN ${tx(items)} AND NOT split AND status IN ('queued', 'cooking') RETURNING id`;
      parts.push(...following.map((p) => Number(p.id)));
    }
  }
  // 单独出的子项单：这几道里的（套餐不在等叫），加上点名起菜的那几样；按这一样自己在哪做
  const split = await tx<(DishRaw & { id: number })[]>`
    SELECT p.id, p.item_id, si.dining_outlet, si.dining_group, si.category, iss.name AS item_station
    FROM kitchen_item_parts p JOIN kitchen_items k ON k.id = p.kitchen_item_id
    LEFT JOIN service_items si ON si.id = p.item_id LEFT JOIN kitchen_stations iss ON iss.id = si.station_id
    WHERE (p.kitchen_item_id IN ${tx(itemIds.length ? itemIds : [0])} OR p.id IN ${tx(partIds.length ? partIds : [0])})
      AND p.split AND p.status = 'queued' AND NOT p.hold AND NOT k.hold
    ORDER BY p.id`;
  const splitDone = split.filter((p) => onPaper(p, k)).map((p) => Number(p.id));
  if (splitDone.length) {
    await tx`UPDATE kitchen_item_parts SET status = 'done', done_at = ${a.at}, done_by = ${a.actorId} WHERE id IN ${tx(splitDone)}`;
    parts.push(...splitDone);
  }
  // 扣库存（8.0.20）：出餐的时候按用料记「该扣多少」，与厨房屏上做好一样
  await recordRecipeUsage(tx, items);
  await recordPartUsage(tx, parts);
  return { items, parts };
}

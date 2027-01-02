// 菜品 SKU 表第 2 批「规则换新」（店主 2026-12-15 SM28「更新版本就换」，docs/DISH_SKU_MATRIX.md 第 4.3、10 节；规则在 @shared/dish-locations）：
// 一道菜此刻能不能点 = 这一单的出餐位置勾了 + 现在的时间勾了 + 在售、没沽清。这里管「位置」这一样：
//   · 存在按店的设置 dish_locations（只读本店自己的、不回落到全公司的：分区编号是按店的），只存和默认不一样的菜；
//     没有这一行 = 每道菜都照默认（@shared/dish-locations 的 defaultZoneAllowed、defaultRooms）。
//     老规则（「分类在哪能点」「能点的分区」「房态点单能点的分类」）在 v8.4.189 起的启动换算里换成了这一份，迁移 1041 删掉了老设置；
//   · 核对的地方（服务端照同一份规则拦，绕过页面也一样）：
//       桌台点单、平板下的单 → 按桌所在的位置（tables.ts、emenu/core.ts）。给酒水勾自助位置只是能在自助桌上点，
//       照原价另收费、记到客人手牌（店主 2027-01-02 MX6，取代 SM4「到吧台买」；buffet-drinks.ts）；
//       吧台刷手牌点水吧、果吧 → 按「水吧台」「果吧台」（SM18，dining-order-v8115.ts）；房态点单 → 按「其他包房」（room-orders.ts）；
//       餐厅的菜一律要选桌（SM17）。前台「加项目」是员工补记、小程序按它自己的可点名单，都不看位置（与以前一样）。
//
// 加锁（docs/LOCKING.md「菜品管理」）：写的人先取「菜品维护」咨询锁与菜品行，再取门店的「分区」锁，然后读改写这一项设置；
// 删分区取「分区」锁以后顺手去掉；下单只读、不加锁。

import { diningSlotOf, type DiningOutlet } from '@shared/dining';
import { BAR_LOCATIONS, defaultRooms, DISH_LOCATIONS_KEY, parseDishLocations, serializeDishLocations, zoneAllowed, type DishLocation } from '@shared/dish-locations';
import { DISH_SHEET_ROOMS } from '@shared/dish-sheet';
import type { Db, Tx } from '../db';
import { unprocessable } from '../lib/errors';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { upsertSetting } from '../lib/store-settings';
import { loadDiningOutlets } from './dining-v8139';

export type DishLocations = Map<number, DishLocation>;

/** 这家店存的那一份（只有和默认不一样的菜）；没存过为空 */
export async function loadDishLocations(db: Db): Promise<DishLocations> {
  const storeId = currentStoreId();
  const [row] =
    storeId === DEFAULT_STORE_ID
      ? await db<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${DISH_LOCATIONS_KEY}`
      : await db<{ value: unknown }[]>`SELECT value FROM store_settings WHERE store_id = ${storeId} AND key = ${DISH_LOCATIONS_KEY}`;
  return row ? parseDishLocations(row.value) : new Map();
}

/** 整份写（调用方已取「分区」锁）；去掉已经删掉的分区 */
export async function saveDishLocations(tx: Tx, map: ReadonlyMap<number, DishLocation>, staffId: number | null): Promise<void> {
  const alive = new Set((await tx<{ id: number }[]>`SELECT id FROM dining_zones WHERE store_id = ${currentStoreId()}`).map((z) => Number(z.id)));
  const kept = new Map<number, DishLocation>();
  for (const [id, loc] of map) kept.set(id, { ...loc, ...(loc.zones ? { zones: loc.zones.filter((z) => alive.has(z)) } : {}) });
  await upsertSetting(tx, DISH_LOCATIONS_KEY, serializeDishLocations(kept), staffId);
}

/**
 * 改几道菜（事务里；「菜品维护」锁、这几道菜、门店的「分区」锁都已取）：给了的那一样照给的写，
 * null 的那一样回到默认，没给的不动
 */
export async function writeDishLocations(tx: Tx, changes: ReadonlyMap<number, { zones?: readonly number[] | null; rooms?: boolean | null }>, staffId: number): Promise<void> {
  if (changes.size === 0) return;
  const map = await loadDishLocations(tx);
  for (const [id, c] of changes) {
    const next: DishLocation = { ...map.get(id) };
    if (c.zones === null) delete next.zones;
    else if (c.zones !== undefined) next.zones = [...c.zones];
    if (c.rooms === null) delete next.rooms;
    else if (c.rooms !== undefined) next.rooms = c.rooms;
    if (next.zones === undefined && next.rooms === undefined) map.delete(id);
    else map.set(id, next);
  }
  await saveDishLocations(tx, map, staffId);
}

/** 删分区（调用方已取「分区」锁）：写了这个位置的菜去掉它（剩下的位置照旧） */
export async function dropZoneFromLocations(tx: Tx, zoneId: number, staffId: number): Promise<void> {
  const map = await loadDishLocations(tx);
  if (![...map.values()].some((l) => l.zones?.includes(zoneId))) return;
  await saveDishLocations(tx, map, staffId);
}

interface ZoneRow {
  id: number;
  name: string;
  buffet: boolean;
  active: boolean;
}

export async function zonesWithKind(db: Db): Promise<ZoneRow[]> {
  const rows = await db<ZoneRow[]>`SELECT id, name, buffet, active FROM dining_zones WHERE store_id = ${currentStoreId()} ORDER BY sort_order, id`;
  return rows.map((z) => ({ ...z, id: Number(z.id) }));
}

async function dishOutlets(db: Db, itemIds: readonly number[]): Promise<{ id: number; name: string; outlet: DiningOutlet }[]> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return [];
  const rows = await db<{ id: number; name: string; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null }[]>`
    SELECT i.id, i.name, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${db(ids)} ORDER BY i.id`;
  const outlets = await loadDiningOutlets(db);
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    outlet: diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, outlets).outlet,
  }));
}

/**
 * 餐饮设置里每个出餐位置后面的「N 道菜」：上架的菜里勾了这个位置的，与菜品表那几列、菜品管理按这个位置筛出来的同一个数
 * （叫「其他包房」的分区照「其他包房」那一列，SM27）
 */
export async function zoneDishCounts(db: Db, zones: readonly { id: number; name: string; buffet: boolean }[]): Promise<Map<number, number>> {
  if (zones.length === 0) return new Map();
  const rows = await db<{ id: number }[]>`
    SELECT id FROM service_items
    WHERE active AND station_id IS NOT NULL AND NOT technician_required AND dish_deleted_at IS NULL AND dish_purged_at IS NULL`;
  const dishes = await dishOutlets(
    db,
    rows.map((r) => Number(r.id)),
  );
  const map = await loadDishLocations(db);
  const at = (z: (typeof zones)[number], d: (typeof dishes)[number]) =>
    z.name === DISH_SHEET_ROOMS ? (map.get(d.id)?.rooms ?? defaultRooms(d.outlet, z)) : zoneAllowed(map.get(d.id), z, d.outlet, z.buffet);
  return new Map(zones.map((z) => [z.id, dishes.filter((d) => at(z, d)).length]));
}

const quoted = (names: readonly string[]) => names.map((n) => `「${n}」`).join('');

/**
 * 下单前核对：这几道菜在这张桌所在的出餐位置能不能点（只读、不加锁）。area 是桌的区域（分区名），buffet 为这一单按自助算
 * （桌台点单看开台时定的种类，MC12）。
 * 没有位置的桌（区域空着、或不在分区名单里）：写了出餐位置的菜不能点，没写的照默认（与以前「限了分区的菜」一样）。
 * 拒绝里带上是哪几道的编号（itemIds，与 items 一一对应）：页面上的「去菜品管理改」直接到那道菜
 */
export async function assertDishLocations(db: Db, at: { area: string; buffet: boolean }, itemIds: number[]): Promise<void> {
  const map = await loadDishLocations(db);
  const { zone, blocked } = await blockedAt(db, map, at, itemIds);
  if (blocked.length === 0) return;
  const names = blocked.map((b) => b.name);
  // 自助位置的桌：没勾的就是不在这里卖。酒水要勾了才能在自助桌上点（照原价另收费，MX6），没勾的照旧到吧台买
  const why = !zone
    ? '在这张桌不能点（这张桌还没分到出餐位置，写了出餐位置的菜只在勾了的位置能点）'
    : at.buffet
      ? '没勾自助位置，自助桌上不能点（要在这里卖，请在菜品管理勾上这个位置；酒水勾了照原价另收费）'
      : `在「${zone.name}」不能点（菜品表里这个出餐位置没勾），请换一道菜`;
  throw unprocessable('DISH_NOT_IN_ZONE', `${quoted(names)}${why}`, { items: names, itemIds: blocked.map((b) => b.id), zone: zone?.name ?? null });
}

/** 这几道菜里在这个位置不能点的（与下单核对同一条规则） */
async function blockedAt(db: Db, map: DishLocations, at: { area: string; buffet: boolean }, itemIds: number[]) {
  const items = await dishOutlets(db, itemIds);
  const zone = at.area ? (await zonesWithKind(db)).find((z) => z.name === at.area) : undefined;
  const blocked = items.filter((i) => {
    const loc = map.get(i.id);
    if (!zone) return loc?.zones !== undefined;
    return !zoneAllowed(loc, zone, i.outlet, at.buffet);
  });
  return { zone, blocked };
}

/**
 * 平板菜单按桌显示（电子菜单第 E4 批，MU30）：这几道菜里这个位置不卖的（下单时 assertDishLocations 会拒的）
 */
export async function itemsBlockedAt(db: Db, at: { area: string; buffet: boolean }, itemIds: number[]): Promise<Set<number>> {
  if (itemIds.length === 0) return new Set();
  return new Set((await blockedAt(db, await loadDishLocations(db), at, itemIds)).blocked.map((b) => b.id));
}

/**
 * 吧台刷手牌、不选桌的单（SM18）：水吧的菜按「水吧台」、果吧的菜按「果吧台」那一列核对；
 * 店里没有这个位置的不核对。餐厅的菜由「要选桌」拦（SM17），送到客房的不看
 */
export async function assertBarLocations(db: Db, itemIds: number[]): Promise<void> {
  const map = await loadDishLocations(db);
  const items = await dishOutlets(db, itemIds);
  const zones = await zonesWithKind(db);
  const blocked: { id: number; name: string; where: string }[] = [];
  for (const i of items) {
    const name = BAR_LOCATIONS[i.outlet];
    const zone = name ? zones.find((z) => z.name === name && z.active) : undefined;
    if (zone && !zoneAllowed(map.get(i.id), zone, i.outlet, zone.buffet)) blocked.push({ id: i.id, name: i.name, where: zone.name });
  }
  if (blocked.length === 0) return;
  const where = [...new Set(blocked.map((b) => `「${b.where}」`))].join('、');
  throw unprocessable('DISH_NOT_IN_ZONE', `${quoted(blocked.map((b) => b.name))}在${where}不能点（菜品表里这个出餐位置没勾），请换一道菜`, {
    items: blocked.map((b) => b.name),
    itemIds: blocked.map((b) => b.id),
    zone: blocked[0]!.where,
  });
}

/**
 * 点单页按楼层列菜用的「能点的分区」（已换算的门店；MenuDish.zoneIds，@shared/menu-tiers 的 onFloor）：每道菜在哪几个分区能点
 * （写了的照写的、没写的照默认，按分区的种类算自助），哪都能点的不带。哪都点不了的带 [0]（没有编号为 0 的分区：哪一层都不列，
 * 不分楼层时照列、下单时由服务端拦）
 */
export function menuZoneIds(dishes: readonly { id: number; outlet: DiningOutlet }[], zones: readonly { id: number; name: string; buffet: boolean }[], map: DishLocations): Map<number, number[]> {
  const out = new Map<number, number[]>();
  if (zones.length === 0) return out;
  for (const d of dishes) {
    const ok = zones.filter((z) => zoneAllowed(map.get(d.id), z, d.outlet, z.buffet)).map((z) => z.id);
    if (ok.length < zones.length) out.set(d.id, ok.length ? ok : [0]);
  }
  return out;
}

/** 菜品管理里「能点的分区」（已换算的门店）：写了分区的照写的，没写的为空（照默认） */
export function explicitZoneIds(map: DishLocations, dishId: number): number[] {
  return [...(map.get(dishId)?.zones ?? [])];
}

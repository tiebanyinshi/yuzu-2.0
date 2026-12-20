// 菜品 SKU 表：此刻的样子（从 dish-sheet.ts 拆出，治理基线单个源文件不超过 1500 行）。
// 导出、上传核对、退回、换算出餐位置都先读它：档口、分区、菜品表上的菜（含下架的）与已删除、还能恢复的菜（LS18），
// 每道菜的出餐时间、出餐位置、档口、售价、做法按导出那张表的写法换算好。只读。

import type { TierPrice } from '@shared/catalog';
import { DINING_OUTLET_KEYS, diningOutletsOf, dishSlotOf, slotKey, stationOutletByName, type DiningOutlet, type DiningOutletDef, type DiningRules, type DiningSlot } from '@shared/dining';
import { MEAL_PERIOD_KEYS, type MealPeriod, type MealPeriodKey } from '@shared/dining-meals';
import type { DishWindow } from '@shared/dining-v8139';
import { DISH_SHEET_ROOMS, DISH_SHEET_STATIONS } from '@shared/dish-sheet';
import { keptDishPrice, type DishMethodGroup, type DishMethodOption } from '@shared/dishes';
import { defaultRooms, defaultZoneAllowed, type DishLocation } from '@shared/dish-locations';
import { effectiveAccess, isCategoryAccess } from '@shared/menu-rules';
import { isRoomOrderOutlet, roomOrderCategoryOf as roomOrderCategoryOfDish } from '@shared/room-orders';
import type { Db } from '../db';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { loadDiningRules } from './dining';
import { saleWindowsOf } from './dining-v8139';
import { loadDishDrafts } from './dish-drafts';
import { loadDishLocations, type DishLocations } from './dish-locations';
import { printStationsOf } from './dish-print-stations';
import { loadDishZoneLimits } from './dish-zones';
import type { MethodSet } from './dishes';
import { skuCodesOf } from './product-sku-codes';

export interface StationNow {
  id: number;
  name: string;
  active: boolean;
  /** 档口属于哪一处：设过的照设的（迁移 895）；没设的按挂在它上面的菜多数在哪一处算，没有菜的看名字（带果吧、水吧） */
  outlet: DiningOutlet;
}
export interface ZoneNow {
  id: number;
  name: string;
  active: boolean;
  buffet: boolean;
}
export interface DishNow {
  id: number;
  code: string;
  name: string;
  category: string;
  active: boolean;
  slot: DiningSlot;
  /** 菜自己配的档口（出单只看它，SM8） */
  stationId: number;
  coStations: { stationId: number; name: string; task: string }[];
  meals: MealPeriodKey[];
  /** 存着的售卖餐段（null = 不按餐段卖） */
  salePeriods: string[] | null;
  /** 勾了的出餐位置（在用的分区编号，不含合成「其他包房」的那个分区）——表里的那几格 */
  zoneIds: number[];
  /** 能点的分区（停用的也算，不含「其他包房」那个分区）：换算、上传时停用分区上的照原样留着 */
  locZoneIds: number[];
  rooms: boolean;
  price: number;
  dishSort: number | null;
  updatedAt: string;
  rev: string;
  draft: boolean;
  /** 已删除的菜（在「已删除的菜」里、能恢复；LS18：上传的表里又写了它的就地恢复） */
  deleted: boolean;
  /** 做法与做法组（水吧饮品的温度、糖度从这里读，docs/WATER_DRINKS.md） */
  methods: MethodSet;
  /** 导出时换算不出来、要人看一眼的 */
  notes: string[];
}
export interface SheetState {
  stations: StationNow[];
  /** 表里的出餐位置列：在用的分区，不含叫「其他包房」的那一个（SM27 合成最后一列） */
  zones: ZoneNow[];
  allZones: ZoneNow[];
  roomsZone: ZoneNow | null;
  outlets: readonly DiningOutletDef[];
  rules: DiningRules;
  /** 没删除的菜（含下架的） */
  dishes: DishNow[];
  /** 已删除、还能恢复的菜（升级 763 清理掉的不在里面，LS17）：上传的表里写了它的名字或编码就地恢复（LS18） */
  deleted: DishNow[];
  /** 清理掉的菜（LS17）的 SKU 编码：表里写了的当新菜加（老编码不再发） */
  purgedCodes: Set<string>;
  /** 不是菜的收银项目（项目、服务……）的名字（小写 → 原样）：新菜不能和它们同名（与菜品管理新建一样） */
  otherNames: Map<string, string>;
  /** 存着的「其他包房」（店里传过表以后有） */
  storedRooms: Map<number, boolean>;
  limits: Map<number, number[]>;
  /** 已按表点单的门店：每道菜自己的出餐位置；null = 还没换算（按老规则推算） */
  locations: DishLocations | null;
  /** 分区编号 → 点单分类 → 能不能点（设过的格子） */
  cells: Map<number, Map<string, string>>;
}

export const DISH_ROOM_ORDERS_KEY = 'dish_room_orders';

async function ownRooms(db: Db): Promise<Map<number, boolean>> {
  const storeId = currentStoreId();
  const [row] =
    storeId === DEFAULT_STORE_ID
      ? await db<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${DISH_ROOM_ORDERS_KEY}`
      : await db<{ value: unknown }[]>`SELECT value FROM store_settings WHERE store_id = ${storeId} AND key = ${DISH_ROOM_ORDERS_KEY}`;
  const out = new Map<number, boolean>();
  const value = row?.value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (/^[1-9][0-9]*$/.test(k) && typeof v === 'boolean') out.set(Number(k), v);
  return out;
}

/** 一天里的哪几分钟（跨午夜的分两段） */
const minutesOf = (w: { start: number; end: number }): [number, number][] =>
  w.end > w.start
    ? [[w.start, w.end]]
    : [
        [w.start, 1440],
        [0, w.end],
      ];
const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => minutesOf(a).some(([s1, e1]) => minutesOf(b).some(([s2, e2]) => s1 < e2 && s2 < e1));

function inferStationOutlet(name: string, counts: Map<DiningOutlet, number> | undefined): DiningOutlet {
  const byName = stationOutletByName(name);
  if (!counts || !counts.size) return byName;
  // 挂得一样多的几处里有名字指的那一处就照名字，没有就按餐厅、水吧、果吧的先后（测试会话 v8.4.190 体检指出原来平票时不看名字）
  const top = Math.max(...counts.values());
  const tied = DINING_OUTLET_KEYS.filter((k) => counts.get(k) === top);
  return tied.includes(byName) ? byName : tied[0]!;
}

export async function loadSheetState(db: Db): Promise<SheetState> {
  const rules = await loadDiningRules(db);
  const outlets = diningOutletsOf(rules);
  const rows = await db<
    {
      id: number;
      name: string;
      category: string;
      active: boolean;
      stationId: number;
      stationName: string;
      diningOutlet: string | null;
      diningGroup: string;
      salePeriods: string[] | null;
      dishSort: number | null;
      updatedAt: Date;
      rev: string;
      prices: TierPrice[];
      deleted: boolean;
    }[]
  >`
    SELECT i.id, i.name, i.category, i.active, i.station_id, s.name AS station_name, i.dining_outlet, i.dining_group, i.sale_periods, i.dish_sort,
           i.updated_at, (extract(epoch FROM i.updated_at) * 1000000)::bigint::text AS rev,
           coalesce((SELECT jsonb_agg(jsonb_build_object('tier', p.tier, 'price', p.price)) FROM service_item_prices p WHERE p.item_id = i.id), '[]'::jsonb) AS prices,
           i.dish_deleted_at IS NOT NULL AS deleted
    FROM service_items i JOIN kitchen_stations s ON s.id = i.station_id
    WHERE NOT i.technician_required AND i.dish_purged_at IS NULL
    ORDER BY i.id`;
  const ids = rows.map((r) => Number(r.id));
  const [stationRows, zoneRows, codes, co, windows, limits, storedRooms, drafts, cellRows, roomCfg, locations, methodRows, methodGroupRows, purgedRows, otherRows] = await Promise.all([
    db<{ id: number; name: string; active: boolean; outlet: string | null }[]>`SELECT id, name, active, outlet FROM kitchen_stations ORDER BY sort_order, id`,
    db<ZoneNow[]>`SELECT id, name, active, buffet FROM dining_zones WHERE store_id = ${currentStoreId()} ORDER BY sort_order, id`,
    skuCodesOf(db, 'service_item'),
    printStationsOf(db, ids),
    saleWindowsOf(db, ids),
    loadDishZoneLimits(db),
    ownRooms(db),
    loadDishDrafts(db),
    db<{ zoneId: number; slot: string; access: string }[]>`SELECT zone_id, slot, access FROM dining_category_rules WHERE store_id = ${currentStoreId()}`,
    db<{ outlet: string; categories: string[] | null }[]>`SELECT outlet, categories FROM room_order_outlets WHERE store_id = ${currentStoreId()}`,
    loadDishLocations(db),
    db<{ itemId: number; name: string; groupName: string | null; price: number }[]>`
      SELECT item_id, name, group_name, price FROM dish_methods WHERE item_id = ANY(${ids}) ORDER BY item_id, sort_no, name`,
    db<{ itemId: number; name: string; required: boolean }[]>`
      SELECT item_id, name, required FROM dish_method_groups WHERE item_id = ANY(${ids}) ORDER BY item_id, sort_no, name`,
    db<{ id: number }[]>`SELECT id FROM service_items WHERE dish_purged_at IS NOT NULL`,
    // 不是菜的：没挂出品档口，或要技师（与 dishes.ts 的「是不是菜」同一条）
    db<{ name: string }[]>`SELECT name FROM service_items WHERE station_id IS NULL OR technician_required`,
  ]);
  const purgedCodes = new Set(purgedRows.flatMap((r) => (codes.has(String(r.id)) ? [codes.get(String(r.id))!.toUpperCase()] : [])));
  const otherNames = new Map(otherRows.map((r) => [r.name.trim().toLowerCase(), r.name.trim()]));
  const methodsOf = new Map<number, MethodSet>();
  const methodSetOf = (id: number) => methodsOf.get(id) ?? (methodsOf.set(id, { options: [], groups: [] }), methodsOf.get(id)!);
  for (const m of methodRows) methodSetOf(Number(m.itemId)).options.push({ name: m.name, group: m.groupName ?? '', price: Number(m.price) } satisfies DishMethodOption);
  for (const g of methodGroupRows) methodSetOf(Number(g.itemId)).groups.push({ name: g.name, required: g.required } satisfies DishMethodGroup);
  const allZones = zoneRows.map((z) => ({ ...z, id: Number(z.id) }));
  const roomsZone = allZones.find((z) => z.name === DISH_SHEET_ROOMS) ?? null;
  const zones = allZones.filter((z) => z.active && z.id !== roomsZone?.id);
  const locZones = allZones.filter((z) => z.id !== roomsZone?.id);
  const activeIds = new Set(zones.map((z) => z.id));
  const cells = new Map<number, Map<string, string>>();
  for (const c of cellRows) {
    const m = cells.get(Number(c.zoneId)) ?? new Map<string, string>();
    m.set(c.slot, c.access);
    cells.set(Number(c.zoneId), m);
  }
  const mealPeriods: readonly MealPeriod[] = rules.mealPeriods ?? [];
  // 档口属于哪一处：先看菜（实际出到这个档口的菜多数在哪）
  const slotOfRow = (r: (typeof rows)[number]) => {
    // 停售的菜存的分类不在名单里（没有在售的菜用、去掉了）照存的写，上架、表里又写着卖时加回名单（第 4.2 节）
    const { assigned: _a, ...slot } = dishSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName, active: r.active }, outlets);
    return slot;
  };
  const counts = new Map<number, Map<DiningOutlet, number>>();
  // 删除了的菜不算（与以前一样只看菜品表上的）
  for (const r of rows.filter((x) => !x.deleted)) {
    const sid = Number(r.stationId);
    const m = counts.get(sid) ?? new Map<DiningOutlet, number>();
    const o = slotOfRow(r).outlet;
    m.set(o, (m.get(o) ?? 0) + 1);
    counts.set(sid, m);
  }
  const stations: StationNow[] = stationRows.map((s) => ({
    id: Number(s.id),
    name: s.name,
    active: s.active,
    outlet: s.outlet === 'restaurant' || s.outlet === 'water' || s.outlet === 'fruit' ? s.outlet : inferStationOutlet(s.name, counts.get(Number(s.id))),
  }));
  const roomCats = (o: string) => roomCfg.find((c) => c.outlet === o)?.categories ?? null;
  const all: DishNow[] = rows.map((r) => {
    const id = Number(r.id);
    const slot = slotOfRow(r);
    const notes: string[] = [];
    // 出餐时间：按餐段卖的照勾；只设了自定钟点的按重叠的餐段勾（算不出来）；都没设的全天
    let meals: MealPeriodKey[];
    const periods = r.salePeriods ?? null;
    const win: DishWindow[] = windows.get(id) ?? [];
    if (periods && periods.length) meals = periods.includes('all') ? [...MEAL_PERIOD_KEYS] : MEAL_PERIOD_KEYS.filter((k) => periods.includes(k));
    else if (win.length) {
      meals = MEAL_PERIOD_KEYS.filter((k) => mealPeriods.some((p) => p.key === k && win.some((w) => overlaps(p, w))));
      if (meals.length === 0) meals = [...MEAL_PERIOD_KEYS];
      notes.push('原来按自定钟点卖，表里按重叠的餐段勾的；不改这几格，上传后照旧按自定钟点卖');
    } else meals = [...MEAL_PERIOD_KEYS];
    // 出餐位置。已按表点单的门店：每道菜自己存的（没写的照默认）
    let locZoneIds: number[];
    let rooms: boolean;
    if (locations) {
      const loc: DishLocation | undefined = locations.get(id);
      locZoneIds = loc?.zones ? locZones.filter((z) => loc.zones!.includes(z.id)).map((z) => z.id) : locZones.filter((z) => defaultZoneAllowed(slot.outlet, z.buffet)).map((z) => z.id);
      rooms = loc?.rooms ?? defaultRooms(slot.outlet, roomsZone);
    } else {
      // 还没换算：限定的分区 ∩「分类在哪能点」里能点的（与 menu-rules.ts 下单核对同一个算法；自助位置「收钱，记手牌」没做，算不能点）
      const limit = limits.get(id);
      const allowedIn = (z: ZoneNow) => {
        if (limit && !limit.includes(z.id)) return false;
        const stored = cells.get(z.id)?.get(slotKey(slot));
        const access = effectiveAccess(stored !== undefined && isCategoryAccess(stored) ? stored : undefined, slot, z.buffet);
        if (z.buffet && access === 'charge' && z.active) notes.push(`「${z.name}」里设的是「收钱，记手牌」（还没做，现在点不了），表里没勾`);
        return access === 'on';
      };
      locZoneIds = locZones.filter(allowedIn).map((z) => z.id);
      // 其他包房：存过的照存的；没存过的按房态点单能点的分类（餐厅的菜房态点单点不了）；叫「其他包房」的分区能点也算（SM27）
      const derived = isRoomOrderOutlet(slot.outlet) && (roomCats(slot.outlet) === null || roomCats(slot.outlet)!.includes(roomOrderCategoryOfDish({ group: slot.group, category: r.category })));
      const fromZone = roomsZone ? allowedIn(roomsZone) : false;
      const stored = storedRooms.get(id);
      const roomBase = stored ?? derived;
      if (roomsZone && stored === undefined && derived !== fromZone)
        notes.push(`「${DISH_SHEET_ROOMS}」原来分区与房间不一样（${fromZone ? '分区里能点、房间里不能点' : '房间里能点、分区里不能点'}），表里按勾了算`);
      rooms = roomBase || fromZone;
    }
    const zoneIds = locZoneIds.filter((z) => activeIds.has(z));
    // 3d（SM11）：一道菜一个售价；升级 918 以后只有一档
    const price = keptDishPrice(r.prices) ?? 0;
    const coList = co.get(id) ?? [];
    if (coList.length > DISH_SHEET_STATIONS.length - 1)
      notes.push(
        `第 3 个同时出单档口「${coList
          .slice(DISH_SHEET_STATIONS.length - 1)
          .map((c) => c.stationName)
          .join('、')}」表里没有格子：上传时照原样留着，要改在菜品管理里改`,
      );
    const own = Number(r.stationId);
    return {
      id,
      code: codes.get(String(id)) ?? '',
      name: r.name,
      category: r.category,
      active: r.active,
      slot,
      stationId: own,
      coStations: (co.get(id) ?? []).map((c) => ({ stationId: c.stationId, name: c.stationName, task: c.task })),
      meals,
      salePeriods: periods,
      zoneIds,
      locZoneIds,
      rooms,
      price,
      dishSort: r.dishSort === null ? null : Number(r.dishSort),
      updatedAt: new Date(r.updatedAt).toISOString(),
      rev: r.rev,
      draft: drafts.has(id),
      deleted: r.deleted,
      methods: methodsOf.get(id) ?? { options: [], groups: [] },
      notes,
    };
  });
  const dishes = all.filter((d) => !d.deleted);
  const deleted = all.filter((d) => d.deleted);
  return { stations, zones, allZones, roomsZone, outlets, rules, dishes, deleted, purgedCodes, otherNames, storedRooms, limits, cells, locations };
}

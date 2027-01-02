// 菜品 SKU 表：此刻的样子（从 dish-sheet.ts 拆出，治理基线单个源文件不超过 1500 行）。
// 导出、上传核对、退回都先读它：档口、分区、菜品表上的菜（含下架的）与已删除、还能恢复的菜（LS18），
// 每道菜的出餐时间、出餐位置、档口、售价、做法按导出那张表的写法换算好。只读。

import type { TierPrice } from '@shared/catalog';
import { DINING_OUTLET_KEYS, diningOutletsOf, dishSlotOf, stationOutletByName, type DiningOutlet, type DiningOutletDef, type DiningRules, type DiningSlot } from '@shared/dining';
import { MEAL_PERIOD_KEYS, type MealPeriod, type MealPeriodKey } from '@shared/dining-meals';
import type { DishWindow } from '@shared/dining-v8139';
import { DISH_SHEET_ROOMS, DISH_SHEET_STATIONS } from '@shared/dish-sheet';
import { isDraftPrice, keptDishPrice, type DishMethodGroup, type DishMethodOption } from '@shared/dishes';
import { defaultRooms, defaultZoneAllowed, type DishLocation } from '@shared/dish-locations';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';
import { loadDiningRules } from './dining';
import { saleWindowsOf } from './dining-v8139';
import { loadDishDrafts } from './dish-drafts';
import { loadDishLocations } from './dish-locations';
import { printStationsOf } from './dish-print-stations';
import type { MethodSet } from './dishes';
import { pricesColumn } from './pricing';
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
  /** 基础规格/容量（如 550ml；店主 2027-01-02，迁移 1207） */
  spec: string;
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
      dishSpec: string;
      salePeriods: string[] | null;
      dishSort: number | null;
      updatedAt: Date;
      rev: string;
      prices: TierPrice[];
      deleted: boolean;
    }[]
  >`
    SELECT i.id, i.name, i.category, i.active, i.station_id, s.name AS station_name, i.dining_outlet, i.dining_group, i.dish_spec, i.sale_periods, i.dish_sort,
           i.updated_at, (extract(epoch FROM i.updated_at) * 1000000)::bigint::text AS rev,
           ${pricesColumn(db, { base: true })} AS prices,
           i.dish_deleted_at IS NOT NULL AS deleted
    FROM service_items i JOIN kitchen_stations s ON s.id = i.station_id
    WHERE NOT i.technician_required AND i.dish_purged_at IS NULL
    ORDER BY i.id`;
  const ids = rows.map((r) => Number(r.id));
  const [stationRows, zoneRows, codes, co, windows, drafts, locations, methodRows, methodGroupRows, purgedRows, otherRows] = await Promise.all([
    db<{ id: number; name: string; active: boolean; outlet: string | null }[]>`SELECT id, name, active, outlet FROM kitchen_stations ORDER BY sort_order, id`,
    db<ZoneNow[]>`SELECT id, name, active, buffet FROM dining_zones WHERE store_id = ${currentStoreId()} ORDER BY sort_order, id`,
    skuCodesOf(db, 'service_item'),
    printStationsOf(db, ids),
    saleWindowsOf(db, ids),
    loadDishDrafts(db),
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
    // 出餐位置：每道菜自己存的（没写的照默认）
    const loc: DishLocation | undefined = locations.get(id);
    const locZoneIds = loc?.zones ? locZones.filter((z) => loc.zones!.includes(z.id)).map((z) => z.id) : locZones.filter((z) => defaultZoneAllowed(slot.outlet, z.buffet)).map((z) => z.id);
    const rooms = loc?.rooms ?? defaultRooms(slot.outlet, roomsZone);
    const zoneIds = locZoneIds.filter((z) => activeIds.has(z));
    // 3d（SM11）：一道菜一个售价；升级 918 以后只有一档。没有价格行的（老库里直接写进来的）照默认价，与菜品管理、点单、收银同一个取法（pricing.ts）
    const price = keptDishPrice(r.prices) ?? 0;
    // 导入时没写价的草稿先记 1 分（SM47）：照写 0.01（点单真的会按它收，写成空的反而看不出来），「说明」页点名
    if (drafts.get(id)?.includes('价格') && isDraftPrice(r.prices)) notes.push('还没定价：导入时先记了 0.01 元；要定价把售价这一格改成真的价，不改这一格上传后照旧');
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
      spec: r.dishSpec,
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
  return { stations, zones, allZones, roomsZone, outlets, rules, dishes, deleted, purgedCodes, otherNames };
}

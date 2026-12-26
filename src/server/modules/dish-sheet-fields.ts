// 菜品 SKU 表第 3 批 3b（docs/DISH_SKU_MATRIX.md 第 3 节「表里这几列在编辑框里是同样的几格」）：菜品管理的编辑框照表的几列写——
//   · 分类（group）：出品口跟着档口1 所属的那一处（SM1、SM13：档口1 没换的照这道菜原来的出品口）；名单里没有的新分类
//     加进这一处的名单（与上传菜品表一样，第 4.2 节），加的时候没有在售的菜用的分类去掉；果吧不分类；
//   · 出餐位置（locations）：勾了的在用的位置与「其他包房」，写进每道菜自己的出餐位置（与上传菜品表同一份，dish-locations.ts）；
//     停用的位置上原来能点的照原样留着（表里、编辑框里都只有在用的位置）。
// 加锁（docs/LOCKING.md「菜品管理」）：调用方已取「菜品维护」咨询锁与菜品行；加分类取规则锁，出餐位置取门店的「分区」锁（在规则锁之后）。

import { z } from 'zod';
import {
  DINING_OUTLET_LABELS,
  diningSlotOf,
  GROUPED_OUTLETS,
  isDiningOutlet,
  MAX_DINING_GROUP_NAME,
  MAX_DINING_GROUPS,
  MAX_DINING_ZONES,
  outletDef,
  stationOutletByName,
  type DiningOutlet,
  type DiningOutletDef,
  type DiningRules,
  type DiningSlot,
  type GroupedOutlet,
} from '@shared/dining';
import { defaultRooms, defaultZoneAllowed } from '@shared/dish-locations';
import { DISH_GROUP_BAD, DISH_SHEET_ROOMS } from '@shared/dish-sheet';
import type { Db, Tx } from '../db';
import { notFound, unprocessable } from '../lib/errors';
import { lockSettings } from '../lib/rule-settings';
import { settingRow, upsertSetting } from '../lib/store-settings';
import { lockZones } from './dining-zones';
import { loadDiningOutlets } from './dining-v8139';
import { loadDishLocations, writeDishLocations, zonesWithKind } from './dish-locations';

interface FieldChange {
  label: string;
  before: string;
  after: string;
}

const unique = <T>(list: T[]) => new Set(list).size === list.length;

/** 编辑框交的分类（表里的「分类」）：只看样子，规则在 sheetSlot 里核对 */
export const SheetGroupInput = z.string('分类不对').trim().max(40, '分类太长了').optional();

/** 编辑框交的出餐位置：勾了的在用的位置（分区编号）、「其他包房」勾没勾 */
export const SheetLocationsInput = z
  .object({
    zones: z
      .array(z.number().int().positive())
      .max(MAX_DINING_ZONES, `出餐位置最多 ${MAX_DINING_ZONES} 个`)
      .refine((list) => unique(list), '出餐位置重复了'),
    rooms: z.boolean('「其他包房」勾没勾不对'),
  })
  .optional();

export interface StationOutletRow {
  id: number;
  name: string;
  active: boolean;
  /** 档口属于哪一处；还没写的（迁移 895 以前建的档口）按名字推 */
  outlet: DiningOutlet;
}

/** 档口与它属于哪一处（读，不加锁：与 checkFields 一样） */
export async function stationWithOutlet(db: Db, stationId: number): Promise<StationOutletRow> {
  const [s] = await db<{ id: number; name: string; active: boolean; outlet: string | null }[]>`SELECT id, name, active, outlet FROM kitchen_stations WHERE id = ${stationId}`;
  if (!s) throw notFound('出品档口不存在，请刷新后重试');
  return { id: Number(s.id), name: s.name, active: s.active, outlet: s.outlet && isDiningOutlet(s.outlet) ? s.outlet : stationOutletByName(s.name) };
}

/**
 * 编辑框的分类 → 出品口与点单分类：出品口跟着档口1 所属的那一处；档口1 没换的照这道菜原来的（SM13：原来就挂在别处档口上的菜不挪）
 */
export function sheetSlot(group: string, station: StationOutletRow, cur: { stationId: number | null; outlet: DiningOutlet } | null): DiningSlot {
  const outlet = cur && cur.stationId === station.id ? cur.outlet : station.outlet;
  if (outlet === 'fruit') return { outlet, group: '' };
  const g = group.trim();
  if (!g) throw unprocessable('DISH_GROUP_REQUIRED', `${DINING_OUTLET_LABELS[outlet]}的菜要填分类（点单页的分类）`);
  if (g.length > MAX_DINING_GROUP_NAME || DISH_GROUP_BAD.test(g)) throw unprocessable('DISH_GROUP_INVALID', `分类「${g}」最多 ${MAX_DINING_GROUP_NAME} 个字，不带空格、冒号`);
  return { outlet, group: g };
}

/**
 * 在售的菜（没删、没清理）用的小分类，按出品口；归法与菜品表、点单一样（diningSlotOf）。
 * 调用方已取「菜品维护」咨询锁：别的菜品维护（编辑、上下架、上传）都在这把锁后面，读到的就是此刻在售的
 */
export async function groupsUsedNow(db: Db, outlets: readonly DiningOutletDef[]): Promise<Record<GroupedOutlet, Set<string>>> {
  const rows = await db<{ diningOutlet: string | null; diningGroup: string | null; category: string; stationName: string }[]>`
    SELECT i.dining_outlet, i.dining_group, i.category, s.name AS station_name
    FROM service_items i JOIN kitchen_stations s ON s.id = i.station_id
    WHERE i.active AND NOT i.technician_required AND i.dish_deleted_at IS NULL AND i.dish_purged_at IS NULL`;
  const used: Record<GroupedOutlet, Set<string>> = { restaurant: new Set(), water: new Set() };
  for (const r of rows) {
    const slot = diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, outlets);
    if (slot.outlet !== 'fruit') used[slot.outlet].add(slot.group);
  }
  return used;
}

/**
 * 名单里没有的分类接在这一处名单的最后（规则锁；锁住以后再读一遍名单）：编辑框交了新分类、停售的菜上架时它的分类已经去掉了。
 * 要加的那一处，没有在售的菜用、这次也不要的分类先去掉（第 4.2 节「没有菜用的分类自动消失」），满不满只数剩下的
 */
export async function addDishGroups(tx: Tx, slots: readonly DiningSlot[], staffId: number): Promise<boolean> {
  const want = slots.filter((s): s is DiningSlot & { outlet: GroupedOutlet } => s.outlet !== 'fruit' && s.group !== '');
  const missing = (outlets: readonly DiningOutletDef[]) => want.filter((s) => !outletDef(s.outlet, outlets).groups.includes(s.group));
  if (missing(await loadDiningOutlets(tx)).length === 0) return false;
  await lockSettings(tx);
  const outlets = await loadDiningOutlets(tx);
  const add = missing(outlets);
  if (add.length === 0) return false;
  const used = await groupsUsedNow(tx, outlets);
  const next: Partial<Record<GroupedOutlet, string[]>> = {};
  for (const o of GROUPED_OUTLETS) {
    const mine = [...new Set(add.filter((s) => s.outlet === o).map((s) => s.group))];
    if (mine.length === 0) continue;
    const keep = want.filter((s) => s.outlet === o).map((s) => s.group);
    const list = outletDef(o, outlets).groups.filter((g) => used[o].has(g) || keep.includes(g));
    if (list.length + mine.length > MAX_DINING_GROUPS) {
      throw unprocessable(
        'DINING_GROUPS_FULL',
        `${DINING_OUTLET_LABELS[o]}的分类最多 ${MAX_DINING_GROUPS} 个（在售的菜已经用了 ${list.length} 个），「${mine.join('、')}」加不进去：请换成一个已有的分类`,
      );
    }
    next[o] = [...list, ...mine];
  }
  await saveOutletGroups(tx, outlets, next, staffId);
  return true;
}

/** 把改了的小分类写进餐饮规则（调用前已拿 settings 锁）；没改的处照现在的（餐厅、水吧没存过的按默认名单一起写实） */
export async function saveOutletGroups(tx: Tx, outlets: readonly DiningOutletDef[], groups: Partial<Record<DiningOutlet, string[]>>, staffId: number) {
  const cur = (await settingRow<Partial<DiningRules>>(tx, 'dining_rules'))?.value ?? {};
  const og = { restaurant: outletDef('restaurant', outlets).groups, water: outletDef('water', outlets).groups, ...cur.outletGroups, ...groups };
  await upsertSetting(tx, 'dining_rules', { ...cur, outletGroups: og }, staffId);
}

export const addDishGroup = (tx: Tx, slot: DiningSlot, staffId: number): Promise<boolean> => addDishGroups(tx, [slot], staffId);

/**
 * 写出餐位置（编辑框，与上传菜品表写同一份）：不带的不改。outletBefore 是这道菜原来的出品口（新菜为 null），
 * 用来算原来没写过的菜按默认能在哪点。返回改了什么
 */
export async function writeSheetLocations(tx: Tx, id: number, next: { zones: number[]; rooms: boolean } | undefined, outletBefore: DiningOutlet | null, staffId: number): Promise<FieldChange[]> {
  if (next === undefined) return [];
  await lockZones(tx);
  const all = await zonesWithKind(tx);
  const roomsZone = all.find((z) => z.name === DISH_SHEET_ROOMS) ?? null;
  const shown = all.filter((z) => z.active && z.id !== roomsZone?.id);
  for (const zid of next.zones) {
    if (!shown.some((z) => z.id === zid)) throw unprocessable('DISH_ZONE_UNKNOWN', '选的出餐位置有的已经停用或删掉了，请刷新后重选');
  }
  if (next.zones.length === 0 && !next.rooms) throw unprocessable('DISH_LOCATIONS_EMPTY', '出餐位置至少勾一个');
  const loc = outletBefore === null ? undefined : (await loadDishLocations(tx)).get(id);
  const locZones = all.filter((z) => z.id !== roomsZone?.id);
  const curZones = outletBefore === null ? [] : (loc?.zones ?? locZones.filter((z) => defaultZoneAllowed(outletBefore, z.buffet)).map((z) => z.id));
  const curRooms = outletBefore === null ? null : (loc?.rooms ?? defaultRooms(outletBefore, roomsZone));
  // 停用的位置上原来能点的照原样留着
  const kept = curZones.filter((z) => !shown.some((x) => x.id === z));
  const order = (ids: number[]) => all.filter((z) => ids.includes(z.id)).map((z) => z.id);
  const after = order([...next.zones, ...kept]);
  const before = order(curZones);
  const sameZones = outletBefore !== null && loc?.zones !== undefined && before.length === after.length && before.every((z, i) => z === after[i]);
  if (sameZones && loc?.rooms === next.rooms) return [];
  await writeDishLocations(tx, new Map([[id, { zones: after, rooms: next.rooms }]]), staffId);
  const text = (ids: number[], rooms: boolean | null) =>
    [...all.filter((z) => ids.includes(z.id) && z.active && z.id !== roomsZone?.id).map((z) => z.name), ...(rooms ? [DISH_SHEET_ROOMS] : [])].join('、') || '（没有）';
  const beforeText = outletBefore === null ? '' : text(before, curRooms);
  const afterText = text(after, next.rooms);
  // 原来按默认、这次勾的和默认一样：写成明写的，菜品表里看着不变，不算改
  return beforeText === afterText ? [] : [{ label: '出餐位置', before: beforeText || '（没有）', after: afterText }];
}

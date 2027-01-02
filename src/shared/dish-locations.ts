// 菜品 SKU 表第 2 批（店主 2026-12-15 SM28「更新版本就换」，docs/DISH_SKU_MATRIX.md 第 4.3 节）：每道菜自己的出餐位置，
// 服务端核对与页面显示用同一份规则（这里只放纯函数，读写在 src/server/modules/dish-locations.ts）。
//
//   · 一道菜存 { zones?: 出餐位置（分区）编号, rooms?: 「其他包房」勾没勾 }，没写的那一样按默认：
//     餐厅的菜哪个位置都能点；水吧、果吧的菜自助位置不能点、别的位置能点（与没设过「分类在哪能点」一样）；
//     房态点单（康美房、休息房、客房）水吧、果吧的菜能点；
//   · 叫「其他包房」的那个分区和「其他包房」一列合成一列（SM27）：这个分区的桌按 rooms 核对；
//   · 写了的照写的，勾了就能点，没勾的点不了。自助位置勾了的菜免费（照价记、同一笔折成 0，SM4）；餐厅的酒水除外：
//     照原价另收费、记客人手牌（店主 2027-01-02 MX6，isBuffetExtraChargeSlot），勾自助位置只是开放给自助桌点。

import type { DiningOutlet } from './dining';
import { DISH_SHEET_ROOMS } from './dish-sheet';
import { isRoomOrderOutlet } from './room-orders';

/** 按店的设置项：只存和默认不一样的菜；没有这一行 = 每道菜都照默认 */
export const DISH_LOCATIONS_KEY = 'dish_locations';

export interface DishLocation {
  /** 能点的出餐位置（分区编号，不含「其他包房」那个分区）；没有这一样 = 默认 */
  zones?: number[];
  /** 「其他包房」：房态点单、叫「其他包房」的分区的桌；没有这一样 = 默认 */
  rooms?: boolean;
}

/** 吧台刷手牌点的单（SM18）按这一处的位置核对：水吧的菜看「水吧台」，果吧的菜看「果吧台」（店里没有这个位置的不核对） */
export const BAR_LOCATIONS: Partial<Record<DiningOutlet, string>> = { water: '水吧台', fruit: '果吧台' };

/** 没写出餐位置的菜在这个位置能不能点（buffet：这一单按自助算） */
export const defaultZoneAllowed = (outlet: DiningOutlet, buffet: boolean): boolean => !(buffet && outlet !== 'restaurant');

/** 没写「其他包房」的菜：房态点单水吧、果吧能点；有叫「其他包房」的分区的，餐厅的菜照那个分区的默认 */
export const defaultRooms = (outlet: DiningOutlet, roomsZone: { buffet: boolean } | null): boolean => isRoomOrderOutlet(outlet) || (roomsZone !== null && defaultZoneAllowed(outlet, roomsZone.buffet));

/** 这道菜在这个位置的桌上能不能点（roomsZoneId：叫「其他包房」的那个分区；buffet：这一单按自助算） */
export function zoneAllowed(loc: DishLocation | undefined, zone: { id: number; name: string }, outlet: DiningOutlet, buffet: boolean): boolean {
  if (zone.name === DISH_SHEET_ROOMS) return loc?.rooms ?? defaultZoneAllowed(outlet, buffet);
  return loc?.zones ? loc.zones.includes(zone.id) : defaultZoneAllowed(outlet, buffet);
}

/** 房态点单（「其他包房」一列）能不能点 */
export const roomsAllowed = (loc: DishLocation | undefined, outlet: DiningOutlet): boolean => loc?.rooms ?? isRoomOrderOutlet(outlet);

/** 读存着的设置：认不出的条目跳过（当没写）；不是对象的当没存过（每道菜都照默认） */
export function parseDishLocations(value: unknown): Map<number, DishLocation> {
  const out = new Map<number, DishLocation>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  const dishes = (value as { dishes?: unknown }).dishes;
  if (!dishes || typeof dishes !== 'object' || Array.isArray(dishes)) return out;
  for (const [k, v] of Object.entries(dishes as Record<string, unknown>)) {
    if (!/^[1-9][0-9]*$/.test(k) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const raw = v as { zones?: unknown; rooms?: unknown };
    const loc: DishLocation = {};
    if (Array.isArray(raw.zones)) loc.zones = [...new Set(raw.zones.filter((x): x is number => Number.isSafeInteger(x) && x > 0))];
    if (typeof raw.rooms === 'boolean') loc.rooms = raw.rooms;
    if (loc.zones !== undefined || loc.rooms !== undefined) out.set(Number(k), loc);
  }
  return out;
}

/** 存回去的样子（编号从小到大，空的条目不存） */
export function serializeDishLocations(map: ReadonlyMap<number, DishLocation>): { v: 1; dishes: Record<string, DishLocation> } {
  const dishes: Record<string, DishLocation> = {};
  for (const id of [...map.keys()].sort((a, b) => a - b)) {
    const loc = map.get(id)!;
    const out: DishLocation = {};
    if (loc.zones !== undefined) out.zones = [...loc.zones].sort((a, b) => a - b);
    if (loc.rooms !== undefined) out.rooms = loc.rooms;
    if (out.zones !== undefined || out.rooms !== undefined) dishes[String(id)] = out;
  }
  return { v: 1, dishes };
}

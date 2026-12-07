// 项目配可用房型与房间号、排队等房（1206-05，店主 2026-12-06；设计见 docs/ROOM_WAITS.md）：
//   · 项目配了可用房型（整类房）或可用房间（单独几间、几个床位）的，只能在这些房间里登记；两样都空 = 不限房（升级前一样）；
//   · 没有能做的空房时客人排队；房间空出来时按排队先后留给项目对得上、排最前的那位（一间房只留给一位、一位只留一间）。
// 服务端登记时的核对、每分钟的扫描、房态中心的推荐与提醒用同一个算法（这里），不各写一份。

import type { PriceTier } from './catalog';

/** 项目能在哪些房间做（收银项目上的两列） */
export interface ItemRooms {
  roomCategoryIds: number[];
  roomSpaceIds: number[];
}

/** 一间房：空间编号、属于哪个房型（room_categories.id；没归到房型的为 null） */
export interface RoomSlot {
  spaceId: number;
  categoryId: number | null;
}

/** 项目限定了房间（配了房型或房间） */
export const itemRoomLimited = (i: ItemRooms) => i.roomCategoryIds.length > 0 || i.roomSpaceIds.length > 0;

/** 这个项目能不能在这间房做：没限定的都能；限定了的，房间单独勾了、或房间所在的房型勾了 */
export const itemFitsRoom = (i: ItemRooms, r: RoomSlot) => !itemRoomLimited(i) || i.roomSpaceIds.includes(r.spaceId) || (r.categoryId !== null && i.roomCategoryIds.includes(r.categoryId));

/** 看板上房型的键（c<id>）对应的房型编号；「其他」等没有编号的为 null */
export const categoryIdOfKey = (key: string): number | null => (/^c\d+$/.test(key) ? Number(key.slice(1)) : null);

/** 后台给项目配可用房间时的选项：本店在用的技师房、休息大厅床位，按房型分组（没归到房型的 categoryId 为 null，只能单独勾房间） */
export interface ItemRoomOptions {
  groups: { categoryId: number | null; name: string; rooms: { id: number; code: string; name: string | null }[] }[];
}

/** 页面上勾的房间（整类勾的展开成这一类的每一间） */
export function pickedRooms(value: ItemRooms, groups: ItemRoomOptions['groups']): Set<number> {
  const out = new Set(value.roomSpaceIds);
  for (const g of groups) if (g.categoryId !== null && value.roomCategoryIds.includes(g.categoryId)) for (const r of g.rooms) out.add(r.id);
  return out;
}

/** 勾的房间换成要存的：一类全勾的记整类（这一类以后新加的房间也算），其余逐个记 */
export function roomsFromPicked(picked: ReadonlySet<number>, groups: ItemRoomOptions['groups']): ItemRooms {
  const out: ItemRooms = { roomCategoryIds: [], roomSpaceIds: [] };
  for (const g of groups) {
    const on = g.rooms.filter((r) => picked.has(r.id));
    if (g.categoryId !== null && on.length === g.rooms.length && on.length > 0) out.roomCategoryIds.push(g.categoryId);
    else out.roomSpaceIds.push(...on.map((r) => r.id));
  }
  return out;
}

/** 一个可用房间、房型的上限（后台勾选） */
export const MAX_ITEM_ROOMS = 200;

/** 一条排着的（扫描按它留房） */
export interface WaitSlot {
  id: number;
  rooms: ItemRooms;
}

/**
 * 空出来的房间按排队先后留（每分钟的扫描、清洁完成与下钟之后各算一次）：排在前面的先挑，挑空房里排在前面的第一间能做的；
 * 一间房只留给一位，一位只留一间。waits 按排队先后、free 按房号给（调用方排好）。返回 [排队编号, 空间编号]
 */
export function planHolds(waits: readonly WaitSlot[], free: readonly RoomSlot[]): [number, number][] {
  const taken = new Set<number>();
  const out: [number, number][] = [];
  for (const w of waits) {
    const room = free.find((r) => !taken.has(r.spaceId) && itemFitsRoom(w.rooms, r));
    if (!room) continue;
    taken.add(room.spaceId);
    out.push([w.id, room.spaceId]);
  }
  return out;
}

export type RoomWaitStatus = 'waiting' | 'held';

/** 看板上的一位排队等房的客人（只列还排着的、有房间留给的） */
export interface RoomWaitView {
  id: number;
  /** 排第几（1 起） */
  position: number;
  visitId: number;
  tagCode: string;
  /** 客人怎么称呼；只看房态的岗位（只管打扫的后勤）为 null */
  guest: string | null;
  itemId: number;
  itemName: string;
  tier: PriceTier | null;
  status: RoomWaitStatus;
  /** 留给这位客人的房间（看板上房间卡片的 key：s<空间编号>） */
  heldSpaceId: number | null;
  heldAt: string | null;
  createdAt: string;
}

/** 排队等房那一行的写法：「H012 · 足疗 60 分钟 · 等了 12 分钟」 */
export const waitText = (w: Pick<RoomWaitView, 'tagCode' | 'itemName' | 'createdAt'>, now: number) =>
  `${w.tagCode} · ${w.itemName} · 等了 ${Math.max(0, Math.floor((now - new Date(w.createdAt).getTime()) / 60_000))} 分钟`;

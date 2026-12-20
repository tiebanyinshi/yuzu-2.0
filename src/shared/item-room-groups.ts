// 按摩项目分类（店主 2026-12-18：「每个项目能配置到对应的项目分类」「项目还可以调整项目分类，项目分类可以增加可以改名字」；
// 设计见 docs/ITEM_ROOM_GROUPS.md，迁移 1022）。项目分类就是「房间 → 项目与房间」那张表的行，只管排房；
// 收银项目原来的分类（提成、券的适用分类、部门营业额、数字快捷键按它算）不动。
// 后台「价目与套餐 → 按摩项目分类」新增、改名、排先后、删除空的，把要技师的项目归到哪一类；没归的项目照原来的分类排房。
// 店主 2026-12-18（XF7）「只列价目表的，其余停用」：这一页和「项目与房间」只列全品类价目表（按摩及助浴价格）里的项目；
// 不在价目表里的在用技师项目（技师项目正式表另建的、门店原有没对接的）单列出来，一键停用（不删）。

import { MAX_ITEM_CATEGORY_LENGTH, MAX_ROOM_ITEM_CATEGORIES } from './room-center-rules';

/** 项目分类最多几个（与一个房型最多勾几类一致） */
export const MAX_ITEM_ROOM_GROUPS = MAX_ROOM_ITEM_CATEGORIES;
/** 项目分类名称最长几个字（与房态中心规则里存的分类名一致） */
export const MAX_ITEM_ROOM_GROUP_NAME = MAX_ITEM_CATEGORY_LENGTH;
/** 一次最多给几个项目改项目分类 */
export const MAX_ITEM_ROOM_GROUP_ASSIGN = 200;

/** 一个项目分类：在用、要技师的项目里归到它的有几个（停用的不算） */
export interface ItemRoomGroup {
  id: number;
  name: string;
  sortOrder: number;
  items: number;
}

/** 后台列的一个项目：在用、要技师、没删的（有生效的价目表时只列价目表里的） */
export interface ItemRoomGroupItem {
  id: number;
  name: string;
  /** 项目原来的分类（收银、提成、券按它） */
  category: string;
  /** 归的项目分类；null = 没归，照原来的分类排房 */
  groupId: number | null;
  /** 价目表的板块（按摩及助浴的项目才有），方便对着价目表归 */
  section: string | null;
  /** 价目表里这一项的名称（门店原有、后来对接上的项目名称可能和价目表不一样）；没对接的为 null */
  entryName: string | null;
}

/** 不在价目表里的在用技师项目（XF7：停用） */
export interface ItemRoomGroupOutsideItem {
  id: number;
  name: string;
  category: string;
  groupId: number | null;
  /** 最近一次开单；没开过为 null */
  lastSoldAt: string | null;
  /** 「开单即占用」规则当房费、开台费在用，不停用（与价目核对同一条） */
  kept: boolean;
}

export interface ItemRoomGroupsAdmin {
  groups: ItemRoomGroup[];
  items: ItemRoomGroupItem[];
  /** 本店（编号 1）生效中的全品类价目表；null = 还没有，items 列全部在用技师项目、outside 为空 */
  priceList: { id: number; title: string } | null;
  outside: ItemRoomGroupOutsideItem[];
}

/** 一份「能做 / 首选的项目分类」（房态中心规则里按房型存的）把 from 改名为 to，to 为 null 时去掉；去重，顺序照旧 */
export function renameInCategoryLists(lists: Record<string, string[]>, from: string, to: string | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(lists)) {
    const next = list.flatMap((c) => (c === from ? (to === null ? [] : [to]) : [c]));
    out[k] = [...new Set(next)];
  }
  return out;
}

/** 规则里的这两份有没有提到某个名字 */
export const listsMention = (lists: Record<string, string[]>, name: string) => Object.values(lists).some((l) => l.includes(name));

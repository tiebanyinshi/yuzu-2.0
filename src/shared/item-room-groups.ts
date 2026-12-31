// 唯一按摩及助浴项目分类主表（店主 2026-12-31 统一收口 MC1–MC5，设计见 docs/MASSAGE_CATEGORY_UNIFICATION.md，迁移 1022 / 1194–1195）。
// 全公司一份，以 id 为唯一主键；下游（房间矩阵、对客双 APK、各店按分钟提成、券适用分类、前台点单 Tab 与快捷键、按摩礼遇、商品库归类）一律按 id 关联，改名零断链。
// 每次改名或项目换分类同事务刷新 service_items.category / catalog_category_name 只读镜像列，零侵入兼容小程序线、预约、旧报表与加钟规则。

import { MAX_ITEM_CATEGORY_LENGTH, MAX_ROOM_ITEM_CATEGORIES } from './room-center-rules';

/** 项目分类最多几个（与一个房型最多勾几类一致） */
export const MAX_ITEM_ROOM_GROUPS = MAX_ROOM_ITEM_CATEGORIES;
/** 项目分类名称最长几个字 */
export const MAX_ITEM_ROOM_GROUP_NAME = MAX_ITEM_CATEGORY_LENGTH;
/** 一次最多给几个项目改项目分类 */
export const MAX_ITEM_ROOM_GROUP_ASSIGN = 200;

/** 三档场所属性（MC2）：room 房厅可排房 / pool_bath 泡池助浴 / bath_care 浴区护理 */
export const ITEM_VENUE_SCOPES = ['room', 'pool_bath', 'bath_care'] as const;
export type ItemVenueScope = (typeof ITEM_VENUE_SCOPES)[number];

export const ITEM_VENUE_SCOPE_LABELS: Record<ItemVenueScope, string> = {
  room: '房厅可排房',
  pool_bath: '泡池助浴（仅浴区）',
  bath_care: '浴区护理（仅浴区）',
};

export const ITEM_VENUE_SCOPE_HINTS: Record<ItemVenueScope, string> = {
  room: '进「项目与房间」矩阵，房态可按矩阵排房',
  pool_bath: '仅浴区，不进房（含轰趴房与二次确认）；泡池工作台与泡池权限放行',
  bath_care: '仅浴区，不进房也不进泡池工作台',
};

/** 康美商品库二级类目编码选项（新建项目自动归档用，不影响已有 SKU 编码） */
export const PRODUCT_MASSAGE_CATEGORIES: readonly { code: string; label: string }[] = [
  { code: 'AM-01', label: 'AM-01 康疗 / 康养' },
  { code: 'AM-02', label: 'AM-02 SPA' },
  { code: 'AM-03', label: 'AM-03 中医' },
  { code: 'AM-04', label: 'AM-04 面护' },
  { code: 'AM-05', label: 'AM-05 头疗' },
  { code: 'AM-06', label: 'AM-06 足浴 / 大堂按摩' },
  { code: 'AM-07', label: 'AM-07 加项 / 小项' },
  { code: 'AM-08', label: 'AM-08 助浴' },
  { code: 'AM-09', label: 'AM-09 护理' },
  { code: 'AM-10', label: 'AM-10 泡池 / 私汤' },
  { code: 'AM-99', label: 'AM-99 其他康美' },
];

export const PRODUCT_MASSAGE_CODE_PATTERN = /^AM-[0-9]{2}(-[0-9]{2})?$/;

/** 按分类名称推断默认属性（新建分类或兼容旧接口自动建类时使用） */
export function inferGroupDefaults(name: string): { venueScope: ItemVenueScope; guestDisplayName: string | null; giftEligible: boolean; productCategoryCode: string } {
  const n = name.trim();
  const venueScope: ItemVenueScope = n === '助浴' || n === '泡池助浴' ? 'pool_bath' : n === '护理' || n === '浴区护理' ? 'bath_care' : 'room';
  const guestDisplayName = n === '中医' ? '中式理疗' : null;
  let productCategoryCode = 'AM-99';
  if (['康疗', '康养', '康美'].includes(n)) productCategoryCode = 'AM-01';
  else if (['SPA', 'SPA身体'].includes(n)) productCategoryCode = 'AM-02';
  else if (n === '中医') productCategoryCode = 'AM-03';
  else if (n === '面护') productCategoryCode = 'AM-04';
  else if (['头疗房', '头疗', 'SPA头疗'].includes(n)) productCategoryCode = 'AM-05';
  else if (['大堂按摩', '足疗', '采耳', '包房足浴', '足浴包房', '足部疗愈', '伊索足浴', '足疗采耳'].includes(n)) productCategoryCode = 'AM-06';
  else if (['加项', '小项'].includes(n)) productCategoryCode = 'AM-07';
  else if (['助浴', '泡池助浴'].includes(n)) productCategoryCode = 'AM-08';
  else if (['护理', '浴区护理'].includes(n)) productCategoryCode = 'AM-09';
  else if (n.includes('泡池') || n.includes('私汤')) productCategoryCode = 'AM-10';
  return { venueScope, guestDisplayName, giftEligible: true, productCategoryCode };
}

/** 下游共用的项目分类精简信息（房间矩阵、对客双 APK、提成、券、点单） */
export interface ItemRoomGroupOption {
  id: number;
  name: string;
  sortOrder: number;
  venueScope: ItemVenueScope;
  guestDisplayName: string | null;
  giftEligible: boolean;
  hotkey: string | null;
  productCategoryCode: string;
}

/** 一个项目分类（后台「项目分类」页列表）：在用、要技师的项目里归到它的有几个（停用的不算） */
export interface ItemRoomGroup extends ItemRoomGroupOption {
  items: number;
}

/** 后台列的一个项目：在用、要技师、没删的（有生效的价目表时只列价目表里的） */
export interface ItemRoomGroupItem {
  id: number;
  name: string;
  /** 项目当前的收银分类镜像 */
  category: string;
  /** 归属的唯一项目分类；null = 尚未归类 */
  groupId: number | null;
  /** 价目表的板块（按摩及助浴的项目才有） */
  section: string | null;
  /** 价目表里这一项的名称；没对接的为 null */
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

/** 一份「能做 / 首选的项目分类」（旧名字符串列表）把 from 改名为 to，to 为 null 时去掉；去重，顺序照旧 */
export function renameInCategoryLists(lists: Record<string, string[]>, from: string, to: string | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(lists)) {
    const next = list.flatMap((c) => (c === from ? (to === null ? [] : [to]) : [c]));
    out[k] = [...new Set(next)];
  }
  return out;
}

/** 规则里的旧名列表有没有提到某个名字 */
export const listsMention = (lists: Record<string, string[]>, name: string) => Object.values(lists).some((l) => l.includes(name));

/** 按 ID 存的矩阵列表里移除某个被删分类的 ID */
export function removeIdFromCategoryLists(lists: Record<string, number[]>, id: number): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [k, list] of Object.entries(lists)) {
    out[k] = list.filter((x) => x !== id);
  }
  return out;
}

/** 按 ID 存的矩阵列表里是否提到某个分类 ID */
export const listsMentionId = (lists: Record<string, number[]>, id: number) => Object.values(lists).some((l) => l.includes(id));

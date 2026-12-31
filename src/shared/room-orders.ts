// 回测整改 P07 / P08（回测 3-1，docs/YUZU_REQ_V820.md 第 8、9 节）：房态中心「在用」的房间直接点水吧、果吧。
//   · 下单就是挂到这间房现在那位客人的手牌账单上（与点单页同一个挂账），同时出出品单（送到哪：「房 V08」），出品屏、自动打印照旧；
//   · 每一单另记是从哪间房点的（room_orders），卡片上写这次在用点了几单、多少钱，房间里点过什么能逐笔看、逐行退；
//   · 门店按出品口配置房态点单能点哪几个分类（康美部在房间里点的就是这几类）。

import type { DiningOutlet } from './dining';
import type { Permission } from './permissions';
import { isEntertainmentRoomType } from './room-center';
import { ROOM_BUSINESS_TYPE } from './spaces';
import type { VoidTrail } from './doc-trail';

/** 房态点单能点的出品口：水吧、果吧 */
export const ROOM_ORDER_OUTLETS = ['water', 'fruit'] as const satisfies readonly DiningOutlet[];
export type RoomOrderOutlet = (typeof ROOM_ORDER_OUTLETS)[number];
export const ROOM_ORDER_OUTLET_LABELS: Record<RoomOrderOutlet, string> = { water: '水吧', fruit: '果吧' };
/** 在哪个出品口下单要哪一项权限（与点单页相同）；处理这个出品口的待确认点单也要它 */
export const ROOM_ORDER_PERMISSIONS: Record<RoomOrderOutlet, Permission> = { water: 'dining.orderWater', fruit: 'dining.orderFruit' };

/**
 * 房间点单能力开关（8.2.37，店主 2026-11-30《房态中心改造》第六项）：餐饮、水吧、果吧三样，房型批量设、单间可覆盖。
 * 店主 2026-12-19（迁移 1033）：未另设时默认仅足浴房、客房、轰趴房开放餐饮、水吧、果吧；2026-12-31（issue #1230，迁移 1198）起
 * 棋牌房、电竞房、娱乐包厢这些娱乐房型也默认开（isEntertainmentRoomType）。其余房型（按摩/SPA/头疗/大厅等）默认全部关闭；
 * 房型、单间上显式设过的照设的。只管新下的单。「餐饮」不细分酒水与餐品：只能点酒水的岗位由下单权限管（canOrderSlot）
 */
export const ORDER_SWITCHES = ['restaurant', 'water', 'fruit'] as const;
export type OrderSwitch = (typeof ORDER_SWITCHES)[number];
export const ORDER_SWITCH_LABELS: Record<OrderSwitch, string> = { restaurant: '餐饮', water: '水吧', fruit: '果吧' };
/** 默认开放点单的房型怎么跟人说（后台说明、下单被拦时的提示） */
export const DEFAULT_ORDER_ROOMS_TEXT = '足浴房、客房、轰趴房和棋牌、电竞等娱乐房';
export const isDefaultOrderBusinessType = (businessType: string): boolean => businessType.includes('足浴') || businessType === ROOM_BUSINESS_TYPE || isEntertainmentRoomType(businessType);
export const defaultOrderSwitches = (businessType: string): OrderSwitch[] => (isDefaultOrderBusinessType(businessType) ? ['restaurant', 'water', 'fruit'] : []);
/** 一间房实际开放的：单间设了按单间，否则按房型，都没设按默认 */
export const effectiveOrderSwitches = (category: readonly OrderSwitch[] | null, room: readonly OrderSwitch[] | null, businessType: string): OrderSwitch[] => {
  const list = room ?? category ?? defaultOrderSwitches(businessType);
  return ORDER_SWITCHES.filter((o) => list.includes(o));
};

export const isRoomOrderOutlet = (v: unknown): v is RoomOrderOutlet => typeof v === 'string' && (ROOM_ORDER_OUTLETS as readonly string[]).includes(v);

/** 一次最多点几行；每行最多几份 */
export const MAX_ROOM_ORDER_LINES = 30;
export const MAX_ROOM_ORDER_QUANTITY = 99;
/** 房间的点单记录一次最多列几单 */
export const ROOM_ORDER_HISTORY_LIMIT = 100;

/** 房态中心的一间房：s<空间编号> 或 r<客房房间编号>（与卡片的 key 一样） */
export const parseRoomKey = (key: string): { spaceId: number } | { roomId: number } | null => {
  const m = /^([sr])([1-9]\d{0,17})$/.exec(key);
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id)) return null;
  return m[1] === 's' ? { spaceId: id } : { roomId: id };
};

/** 卡片上的：这次在用（房里现在的客人）点了几单、多少钱（退掉的不算） */
export interface RoomOrderSummary {
  count: number;
  amount: number;
}

export interface RoomOrderLineView extends VoidTrail {
  lineId: number;
  name: string;
  quantity: number;
  unitPrice: number;
  /** 菜单价的合计：退大额菜要不要授权服务端按它定，授权框里写它；免费的水果也是原价（原来写 0，看不出为什么要授权） */
  amount: number;
  /** 实际收多少：水吧赠的那一杯、免费的水果是 0（一行两杯只赠一杯的是另一杯的价），页面上写它 */
  due: number;
  /** 口味备注（做法、加料也写在这里），印在出品单上 */
  note: string;
  status: 'posted' | 'voided';
}

export interface RoomOrderView {
  id: number;
  roomCode: string;
  outlet: RoomOrderOutlet;
  /** 出品单号 */
  orderNo: string | null;
  tagCode: string;
  /** 这位客人还在店（手牌没结账）：在店的才能退 */
  visitOpen: boolean;
  /** 整单备注（印在这一单每道菜的出品单上） */
  note: string;
  /** 下单时的合计；现在的合计（退掉的不算） */
  postedTotal: number;
  total: number;
  /** 这一单实际收多少（水吧赠的那一杯、免费的水果不收，退掉的不算）、其中几份没收钱：下完单照它告诉客人（试营业前排查，2026-12-31） */
  due: number;
  freeQty: number;
  /** 经办人：工号（登录账号）与姓名 */
  staffUsername: string;
  staffName: string;
  createdAt: string;
  lines: RoomOrderLineView[];
}

/**
 * 点单页下的、送到这间房的一单（从房间点餐饮走的就是点单页，RF98；试营业前排查 2026-12-31）：照出品单读出来，只看不改，退菜在点单页
 */
export interface RoomDiningOrderView {
  /** 出品单号 */
  orderNo: string;
  tagCode: string;
  /** 这位客人还在店（手牌没结账） */
  visitOpen: boolean;
  /** 现在的合计（退掉的不算） */
  total: number;
  staffName: string;
  createdAt: string;
  lines: RoomOrderLineView[];
}

/** 点单页的单子往前翻几天：出品单没有按房间的索引，按营业日翻 */
export const ROOM_DINING_HISTORY_DAYS = 7;

export interface RoomOrderHistory {
  roomKey: string;
  roomCode: string;
  /** 现在房里的客人点的（卡片上那两个数）：房态点单加点单页送到房间的 */
  current: RoomOrderSummary;
  orders: RoomOrderView[];
  /** 点单页下的、送到这间房的（最近几天），新的在前 */
  dining: RoomDiningOrderView[];
  limit: number;
  truncated: boolean;
}

/** 下单的回复：这一单（同一编号重提返回第一次的，replayed 为真） */
export interface RoomOrderResult {
  order: RoomOrderView;
  replayed: boolean;
}

/**
 * 房里点单的出品口（回测整改 P08、8.2.37）：账号能在哪几个出品口下单、这间房能点哪几个、点单挂到房里哪位客人。
 * 8.3.22 从 room-center/RoomOrders.tsx 挪到这里：新旧两版房态共用，旧版删掉时它留下。
 */
import type { RoomCard } from '@shared/room-center';
import { ROOM_ORDER_OUTLET_LABELS, ROOM_ORDER_OUTLETS, type RoomOrderOutlet } from '@shared/room-orders';
import { useCan } from '../../lib/session';

const ORDER_PERMS = { water: 'dining.orderWater', fruit: 'dining.orderFruit' } as const satisfies Record<RoomOrderOutlet, string>;

/** 点单面板的页签：餐饮（8.2.37，走点单页的接口）+ 水吧、果吧（房态点单） */
export type PanelOutlet = 'restaurant' | RoomOrderOutlet;
const PANEL_OUTLETS: readonly PanelOutlet[] = ['restaurant', ...ROOM_ORDER_OUTLETS];
export const PANEL_OUTLET_LABELS: Record<PanelOutlet, string> = { restaurant: '餐饮', ...ROOM_ORDER_OUTLET_LABELS };

/** 当前账号能在哪几个出品口下单（没有的不出页签；一个都没有就不出「点单」入口）；餐饮要「餐饮点单」与「在餐厅下单」（与点单页一样） */
export function useRoomOrderOutlets(): PanelOutlet[] {
  const can = useCan();
  return PANEL_OUTLETS.filter((o) => (o === 'restaurant' ? can('dining.order') && can('dining.orderRestaurant') : can(ORDER_PERMS[o])));
}

/** 这间房能点哪几个：账号有权限的、而且这间房开放的（8.2.37 第六项：房型 / 单间的点单开关，默认餐饮只在足浴房） */
export const roomPanelOutlets = (room: RoomCard, permitted: readonly PanelOutlet[]): PanelOutlet[] => permitted.filter((o) => room.orderOutlets.includes(o));

/** 卡片的 key（s12 / r3）与房里现在那位客人的来访（点单挂在他账上，待确认记录按它找） */
export const roomOrderTarget = (room: RoomCard) => ({
  key: room.key,
  visitId: room.guests[0]?.visitId ?? room.usage?.visitId ?? room.hotel?.stay?.visitId ?? null,
  tagCode: room.guests[0]?.tagCode ?? room.usage?.tagCode ?? room.hotel?.stay?.tagCode ?? '',
});

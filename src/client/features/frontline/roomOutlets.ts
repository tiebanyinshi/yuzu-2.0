/**
 * 房里点单的出品口（回测整改 P08、8.2.37）：账号能在哪几个出品口下单、这间房能点哪几个、点单挂到房里哪位客人。
 * 8.3.23 从旧版房态的 room-center/RoomOrders.tsx 挪到这里（旧版删了）。
 */
import { orderOutletsOf } from '@shared/dining-v8115';
import type { RoomCard } from '@shared/room-center';
import { ROOM_ORDER_OUTLETS, type RoomOrderOutlet } from '@shared/room-orders';
import { usagePrimary } from '@shared/usages';
import { useCan } from '../../lib/session';

/** 点单面板的页签：餐饮（8.2.37，走点单页的接口）+ 水吧、果吧（房态点单） */
export type PanelOutlet = 'restaurant' | RoomOrderOutlet;
const PANEL_OUTLETS: readonly PanelOutlet[] = ['restaurant', ...ROOM_ORDER_OUTLETS];

/** 当前账号能在哪几个出品口下单（没有的不出页签；一个都没有就不出「点单」入口）；餐饮走点单页，另要「餐饮点单」，只能点酒水的也算 */
export function useRoomOrderOutlets(): PanelOutlet[] {
  const can = useCan();
  const mine = orderOutletsOf(can);
  return PANEL_OUTLETS.filter((o) => mine.includes(o) && (o !== 'restaurant' || can('dining.order')));
}

/** 卡片的 key（s12 / r3）与房里现在那位客人的来访（点单挂在他账上，待确认记录按它找） */
export const roomOrderTarget = (room: RoomCard) => ({
  key: room.key,
  // 开着使用单的认主手牌（店主 2026-12-20，与服务端 currentGuestOfSpace 一样）
  visitId: (room.usage ? usagePrimary(room.usage).visitId : null) ?? room.guests[0]?.visitId ?? room.hotel?.stay?.visitId ?? null,
  tagCode: (room.usage ? usagePrimary(room.usage).tagCode : null) ?? room.guests[0]?.tagCode ?? room.hotel?.stay?.tagCode ?? '',
});

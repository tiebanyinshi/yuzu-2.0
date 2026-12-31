/**
 * 点单页的「房间点单」（店主 2026-12-15，docs/CRM_ROOM_FLOW.md 第 57 节）：康美部的侧栏没有餐饮了，在康美养生（休闲娱乐的房间同一页）
 * 选一间有客人的房点「点单」，到点单页照餐饮部在桌台给客人点菜一样点（规格、做法、加料、口味备注、整单备注都一样），「桌号」默认就是这间房：
 *   · 水吧、果吧的菜照房态点单提交（POST /api/room-center/rooms/:key/orders）：房间卡片的单数与金额、点单记录、撤点单照旧认得；
 *     能点哪些菜照房态点单的菜单（菜品表「其他包房」那一列），一次只点一处（水吧或果吧），与房态里就地点的一样；
 *   · 餐饮（这间房开了餐饮、账号能在餐厅下单）照点单页挂到这位客人、出品单写「房 X」（与原来房态里点餐饮去点单页一样）。
 * 康美养生带来的地址：?tag=手牌&room=房号&rk=卡片的 key&ro=这间房开着的出品口&back=回哪一页
 */
import type { DiningOutlet } from '@shared/dining';
import { isRoomOrderOutlet, ORDER_SWITCHES, parseRoomKey, ROOM_ORDER_OUTLET_LABELS, type OrderSwitch, type RoomOrderOutlet } from '@shared/room-orders';

/** 点给的这间房（点单页的「桌号」） */
export interface RoomSpot {
  /** 看板卡片的 key（s12 / r3）：房态点单按它提交 */
  key: string;
  /** 房号（出品单写「房 X」） */
  code: string;
  /** 这间房开着的出品口（后台「房型配置」的点单开关） */
  outlets: OrderSwitch[];
  /** 下完单回哪一页：康美养生或休闲娱乐的房间 */
  back: string;
}

/** 只回这两页（地址上的 back 不认别的） */
const BACKS = ['/crm/room-center', '/crm/leisure/rooms'] as const;

export const isRoomSpot = (x: unknown): x is RoomSpot => {
  const s = x as RoomSpot;
  return (
    !!s &&
    typeof s.key === 'string' &&
    parseRoomKey(s.key) !== null &&
    typeof s.code === 'string' &&
    !!s.code &&
    Array.isArray(s.outlets) &&
    s.outlets.every((o) => (ORDER_SWITCHES as readonly string[]).includes(o)) &&
    (BACKS as readonly string[]).includes(s.back)
  );
};

/** 康美养生「点单」去点单页的地址 */
export function roomOrderHref(base: string, tag: string, room: { key: string; code: string; orderOutlets: readonly OrderSwitch[] }, back: string): string {
  const q = new URLSearchParams({ tag, room: room.code, rk: room.key, ro: room.orderOutlets.join(','), back });
  return `${base}?${q.toString()}`;
}

/** 房态页选「餐饮」去点单页的地址（轰趴房、足浴房等）：直达餐厅页签，并带白名单回跳地址与返回时选中的房卡 key */
export function roomDiningHref(base: string, tag: string, room: { key: string; code: string }, back: string): string {
  const q = new URLSearchParams({ tag, room: room.code, outlet: 'restaurant', back, backRoom: room.key });
  return `${base}?${q.toString()}`;
}

/** 点单页地址上的安全回跳路径（仅认房态两页；带合法 backRoom / rk 时回去自动选中那间房） */
export function orderBackOf(params: URLSearchParams): string | null {
  const back = params.get('back') ?? '';
  if (!(BACKS as readonly string[]).includes(back)) return null;
  const rk = params.get('backRoom') ?? params.get('rk') ?? '';
  return parseRoomKey(rk) !== null ? `${back}?rk=${encodeURIComponent(rk)}` : back;
}

/** 点单页地址上预设的出品口（只认 restaurant / water / fruit） */
export function orderOutletOf(params: URLSearchParams): DiningOutlet | null {
  const o = params.get('outlet');
  return o && (ORDER_SWITCHES as readonly string[]).includes(o) ? (o as DiningOutlet) : null;
}

/** 点单页选好默认出品口：地址或房间送餐优先餐厅；娱乐部从水吧果吧侧栏进无房单时优先停在水吧，但不隐藏餐厅 */
export function defaultOrderOutlet(outlets: readonly { key: DiningOutlet }[], opts: { preferWater: boolean; hasRoomDelivery: boolean }): DiningOutlet | null {
  if (!outlets.length) return null;
  if (opts.preferWater && !opts.hasRoomDelivery && outlets.some((o) => o.key === 'water')) return 'water';
  return outlets[0]!.key;
}

/** 地址上带来的这间房；没带、带得不对为 null（照普通的手牌 + 送到房号点） */
export function roomSpotOf(params: URLSearchParams): RoomSpot | null {
  const spot = {
    key: params.get('rk') ?? '',
    code: params.get('room') ?? '',
    outlets: (params.get('ro') ?? '').split(',').filter(Boolean) as OrderSwitch[],
    back: params.get('back') ?? '',
  };
  return isRoomSpot(spot) ? spot : null;
}

/** 点单页要从地址上拿掉的几个参数（选好人以后） */
export const ROOM_SPOT_PARAMS = ['rk', 'ro', 'back'] as const;

/** 这一单怎么交：水吧、果吧照房态点单；餐饮照点单页挂到手牌；几处混着、这间房没开的给一句话 */
export type RoomRoute = { kind: 'room'; outlet: RoomOrderOutlet } | { kind: 'dining' } | { kind: 'problem'; text: string };

export function roomRoute(spot: RoomSpot, outletsInCart: readonly DiningOutlet[]): RoomRoute | null {
  const set = [...new Set(outletsInCart)];
  if (set.length === 0) return null;
  if (set.length > 1) return { kind: 'problem', text: `房间点单一次只点一处（现在有${set.map(outletLabel).join('、')}）：先删掉别处的，下完这一单再点` };
  const o = set[0]!;
  if (!spot.outlets.includes(o)) return { kind: 'problem', text: `房 ${spot.code} 没有开${outletLabel(o)}点单` };
  return isRoomOrderOutlet(o) ? { kind: 'room', outlet: o } : { kind: 'dining' };
}

const outletLabel = (o: DiningOutlet) => (isRoomOrderOutlet(o) ? ROOM_ORDER_OUTLET_LABELS[o] : '餐饮');

/**
 * 房间点单时列哪些菜：水吧、果吧只列房态点单能点的（roomIds：服务端按权限、菜品表「其他包房」筛过的）；
 * 餐饮这间房开了才列；roomIds 还没取到时水吧、果吧先不列
 */
export function roomDishFilter(spot: RoomSpot, roomIds: ReadonlySet<number> | null) {
  return (d: { id: number; outlet: DiningOutlet }) => spot.outlets.includes(d.outlet) && (!isRoomOrderOutlet(d.outlet) || !!roomIds?.has(d.id));
}

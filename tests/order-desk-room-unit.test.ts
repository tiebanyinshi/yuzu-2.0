// 康美部在房间里点单、开房（店主 2026-12-15，docs/CRM_ROOM_FLOW.md 第 57 节）的纯逻辑：
//   · 康美养生「点单」去点单页的地址：手牌、房号、卡片的 key、这间房开着的出品口、回哪一页；地址上带得不对的不认；
//   · 这一单怎么交：水吧、果吧照房态点单（记进这间房），餐饮照点单页挂手牌；几处混着、这间房没开的不让下；
//   · 列哪些菜：水吧、果吧只列房态点单能点的；
//   · 离开再回来菜篮还在：记着这间房，普通点餐的菜篮不放进房间点单；
//   · 去项目安排的地址：手牌、房间带过去（第 57 节；第 58 节起康美养生不再跳过去，地址照旧认）；
//   · 康美部在康美养生开这一单（店主 2026-12-16，第 58 节）：照项目安排一位出，钟房才有的几样不带。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import {
  defaultOrderOutlet,
  orderBackOf,
  orderOutletOf,
  roomDiningHref,
  roomDishFilter,
  roomOrderHref,
  roomRoute,
  roomSpotOf,
  ROOM_SPOT_PARAMS,
  type RoomSpot,
} from '../src/client/features/frontline/orderDeskRoom';
import { parseSaved, savedTargetOf, urlMatches, type SavedCart } from '../src/client/features/frontline/orderDeskCart';
import { arrangeHref, arrangePreset, ARRANGE_PATH, soloArrangeBody, type SoloArrange } from '../src/client/features/frontline/roomArrangeModel';
import type { DiningGuest } from '../src/shared/dining';

const ORDER = '/crm/dining/order';
const ROOMS = '/crm/room-center';
const spot = (p: Partial<RoomSpot> = {}): RoomSpot => ({ key: 'r12', code: 'H605', outlets: ['water', 'fruit'], back: ROOMS, ...p });
const paramsOf = (href: string) => new URL(href, 'http://x').searchParams;

test('康美养生「点单」去点单页的地址', async ({ step }) => {
  await step('带上手牌、房号、卡片的 key、开着的出品口、回哪一页；点单页认出来是同一间房', () => {
    const href = roomOrderHref(ORDER, 'A8188', { key: 'r12', code: 'H605', orderOutlets: ['water', 'fruit'] }, ROOMS);
    expect(href.startsWith(`${ORDER}?`)).toBe(true);
    const q = paramsOf(href);
    expect(q.get('tag')).toBe('A8188');
    expect(q.get('room')).toBe('H605');
    expect(roomSpotOf(q)).toEqual(spot());
    // 休闲娱乐的房间回休闲娱乐
    expect(roomSpotOf(paramsOf(roomOrderHref(ORDER, 'A1', { key: 's3', code: 'K01', orderOutlets: ['restaurant'] }, '/crm/leisure/rooms')))).toEqual({
      key: 's3',
      code: 'K01',
      outlets: ['restaurant'],
      back: '/crm/leisure/rooms',
    });
  });
  await step('地址上带得不对的不认（照普通的手牌 + 送到房号点）：key 不对、出品口不认得、回到别的页、没有房号', () => {
    const q = (over: Record<string, string>) => new URLSearchParams({ tag: 'A1', room: 'H605', rk: 'r12', ro: 'water', back: ROOMS, ...over });
    expect(roomSpotOf(q({}))).not.toBeNull();
    expect(roomSpotOf(q({ rk: 'x12' }))).toBeNull();
    expect(roomSpotOf(q({ rk: '' }))).toBeNull();
    expect(roomSpotOf(q({ ro: 'water,bar' }))).toBeNull();
    expect(roomSpotOf(q({ back: 'https://example.com/' }))).toBeNull();
    expect(roomSpotOf(q({ back: '/crm/settings' }))).toBeNull();
    expect(roomSpotOf(q({ room: '' }))).toBeNull();
    // 普通的「送到房号」（没有 rk）不是房间点单
    expect(roomSpotOf(new URLSearchParams({ tag: 'A1', room: 'H605' }))).toBeNull();
    // 选好人以后这几个也从地址上拿掉
    expect([...ROOM_SPOT_PARAMS]).toEqual(['rk', 'ro', 'back']);
  });
});

test('轰趴房 / 房态选「餐饮」去点单页与默认出品口', async ({ step }) => {
  await step('roomDiningHref 带手牌、房号、restaurant 出品口、白名单回跳页与 backRoom；不误触 roomSpotOf', () => {
    const href = roomDiningHref(ORDER, 'H108', { key: 's411', code: 'P201' }, '/crm/leisure/rooms');
    const q = paramsOf(href);
    expect(q.get('tag')).toBe('H108');
    expect(q.get('room')).toBe('P201');
    expect(orderOutletOf(q)).toBe('restaurant');
    expect(orderBackOf(q)).toBe('/crm/leisure/rooms?rk=s411');
    expect(roomSpotOf(q)).toBeNull();
  });
  await step('orderBackOf 与 orderOutletOf 拦截非法地址与非法出品口', () => {
    expect(orderBackOf(new URLSearchParams({ back: 'https://evil.example', backRoom: 's1' }))).toBeNull();
    expect(orderBackOf(new URLSearchParams({ back: '/crm/settings', backRoom: 's1' }))).toBeNull();
    expect(orderBackOf(new URLSearchParams({ back: '/crm/leisure/rooms', backRoom: 'bad' }))).toBe('/crm/leisure/rooms');
    expect(orderOutletOf(new URLSearchParams({ outlet: 'water' }))).toBe('water');
    expect(orderOutletOf(new URLSearchParams({ outlet: 'unknown' }))).toBeNull();
  });
  await step('娱乐部员工无房单进点单页优先停在水吧、不隐藏餐厅；有房号送达时优先停在餐厅', () => {
    const all = [{ key: 'restaurant' as const }, { key: 'water' as const }, { key: 'fruit' as const }];
    expect(defaultOrderOutlet(all, { preferWater: true, hasRoomDelivery: false })).toBe('water');
    expect(defaultOrderOutlet(all, { preferWater: true, hasRoomDelivery: true })).toBe('restaurant');
    expect(defaultOrderOutlet(all, { preferWater: false, hasRoomDelivery: false })).toBe('restaurant');
    expect(defaultOrderOutlet([{ key: 'restaurant' as const }], { preferWater: true, hasRoomDelivery: false })).toBe('restaurant');
    expect(defaultOrderOutlet([], { preferWater: true, hasRoomDelivery: false })).toBeNull();
  });
});

test('这一单怎么交', async ({ step }) => {
  await step('水吧、果吧照房态点单；餐饮照点单页挂手牌；空的不交', () => {
    expect(roomRoute(spot(), [])).toBeNull();
    expect(roomRoute(spot(), ['water', 'water'])).toEqual({ kind: 'room', outlet: 'water' });
    expect(roomRoute(spot(), ['fruit'])).toEqual({ kind: 'room', outlet: 'fruit' });
    expect(roomRoute(spot({ outlets: ['restaurant', 'water'] }), ['restaurant'])).toEqual({ kind: 'dining' });
  });
  await step('一次只点一处；这间房没开的不让下，说清楚是哪间、哪一处', () => {
    const mixed = roomRoute(spot({ outlets: ['restaurant', 'water', 'fruit'] }), ['water', 'fruit']);
    expect(mixed).toMatchObject({ kind: 'problem' });
    expect(mixed && 'text' in mixed && mixed.text).toContain('一次只点一处');
    expect(mixed && 'text' in mixed && mixed.text).toContain('水吧、果吧');
    expect(roomRoute(spot({ outlets: ['water'] }), ['fruit'])).toEqual({ kind: 'problem', text: '房 H605 没有开果吧点单' });
    expect(roomRoute(spot(), ['restaurant'])).toEqual({ kind: 'problem', text: '房 H605 没有开餐饮点单' });
  });
  await step('列哪些菜：这间房开着的出品口；水吧、果吧只列房态点单能点的，还没取到时先不列', () => {
    const dishes = [
      { id: 1, outlet: 'water' as const },
      { id: 2, outlet: 'water' as const },
      { id: 3, outlet: 'fruit' as const },
      { id: 4, outlet: 'restaurant' as const },
    ];
    const ids = (s: RoomSpot, room: ReadonlySet<number> | null) => dishes.filter(roomDishFilter(s, room)).map((d) => d.id);
    expect(ids(spot(), new Set([1, 3]))).toEqual([1, 3]);
    expect(ids(spot({ outlets: ['restaurant', 'water'] }), new Set([1, 2, 3]))).toEqual([1, 2, 4]);
    expect(ids(spot({ outlets: ['restaurant', 'water'] }), null)).toEqual([4]);
  });
});

describe('离开再回来菜篮还在（记着这间房）', () => {
  const NOW = new Date('2026-12-15T12:00:00+08:00').getTime();
  const guest: DiningGuest = { visitId: 31, tagCode: 'A8188', zone: 'male', guest: '男宾', checkedInAt: '2026-12-15T02:00:00.000Z', pending: [], roomNo: null, via: 'tag', deliverRoom: 'H605' };
  const cart = (target: SavedCart['target']): SavedCart => ({ staffId: 7, at: NOW - 60_000, target, lines: [{ key: 'k1', dishId: 11, quantity: 1, note: '' }], orderNote: '', toRoom: false });

  test('按房间保留菜篮并隔离普通点餐', async ({ step }) => {
    await step('记着房号与这间房；读回来原样', () => {
      const t = savedTargetOf({ kind: 'guest', g: guest, room: spot() });
      expect(t).toMatchObject({ kind: 'guest', visitId: 31, tag: 'A8188', room: 'H605', label: '房 H605 · 手牌 A8188', spot: spot() });
      expect(parseSaved(JSON.stringify(cart(t)), 7, NOW)?.target).toEqual(t);
    });
    await step('普通点餐的菜篮不放进房间点单，房间点单的不放进普通点餐，别的房间也不放', () => {
      const roomCart = cart(savedTargetOf({ kind: 'guest', g: guest, room: spot() }));
      const plainCart = cart(savedTargetOf({ kind: 'guest', g: guest }));
      const fromRoom = paramsOf(roomOrderHref(ORDER, 'A8188', { key: 'r12', code: 'H605', orderOutlets: ['water'] }, ROOMS));
      const plain = new URLSearchParams({ tag: 'A8188', room: 'H605' });
      expect(urlMatches(roomCart, fromRoom)).toBe(true);
      expect(urlMatches(plainCart, plain)).toBe(true);
      expect(urlMatches(plainCart, fromRoom)).toBe(false);
      expect(urlMatches(roomCart, plain)).toBe(false);
      expect(urlMatches(roomCart, paramsOf(roomOrderHref(ORDER, 'A8188', { key: 'r13', code: 'H605', orderOutlets: ['water'] }, ROOMS)))).toBe(false);
      // 什么都没带（从侧栏、刷新）照旧放回
      expect(urlMatches(roomCart, new URLSearchParams())).toBe(true);
    });
  });
});

describe('去项目安排的地址', () => {
  it('手牌、房间（卡片的 key）带过去；项目安排页读出来；都没带就是项目安排页本身', () => {
    expect(arrangeHref('A8188', 'r12')).toBe(`${ARRANGE_PATH}?tag=A8188&room=r12`);
    expect(arrangePreset(paramsOf(arrangeHref('A8188', 'r12')))).toEqual({ tag: 'A8188', roomKey: 'r12' });
    expect(arrangePreset(paramsOf(arrangeHref('A8188', null)))).toEqual({ tag: 'A8188', roomKey: null });
    expect(arrangePreset(paramsOf(arrangeHref(null, 's3')))).toEqual({ tag: '', roomKey: 's3' });
    expect(arrangeHref(null, null)).toBe(ARRANGE_PATH);
    expect(arrangePreset(new URLSearchParams())).toBeNull();
    expect(arrangePreset(new URLSearchParams({ tag: '  ', room: '' }))).toBeNull();
  });
});

describe('康美部在康美养生开这一单：照项目安排一位出（店主 2026-12-16，第 58 节）', () => {
  const one: SoloArrange = {
    tagCode: 'A8188',
    spaceId: 7,
    itemId: 3,
    sendTier: undefined,
    technicianId: 12,
    callType: 'designated',
    overnight: false,
    join: false,
    autoRoom: false,
    sellerNo: ' ',
    note: '',
    start: 'later',
    expectedTotal: 19800,
  };
  it('一批只有这一行：点钟带技师，开单员空着记登录账号；钟房才有的补记开始时间、改派原因、VIP、括单都不带', () => {
    const body = soloArrangeBody('k1', one);
    expect(body).toEqual({
      clientKey: 'k1',
      sellerNo: '',
      start: 'later',
      rows: [{ tagCode: 'A8188', spaceId: 7, itemId: 3, technicianId: 12, callType: 'designated', overnight: false, note: '', expectedTotal: 19800 }],
    });
    expect(JSON.stringify(body)).not.toMatch(/skipReason|startedAt|vip|bracket|quantity/);
  });
  it('没人空先开房候排：不带技师、按轮钟、合计至少 1 分；同房加人不记自动排房', () => {
    const wait = soloArrangeBody('k2', { ...one, technicianId: null, expectedTotal: 0 }).rows[0]!;
    expect(wait).toMatchObject({ awaitTech: true, callType: 'rotation', expectedTotal: 1 });
    expect(wait).not.toHaveProperty('technicianId');
    const join = soloArrangeBody('k3', { ...one, join: true, autoRoom: true }).rows[0]!;
    expect(join).toMatchObject({ join: true });
    expect(join).not.toHaveProperty('autoRoom');
  });
  it('档、过夜、自动排房、备注、开单员、现在开始照填', () => {
    expect(soloArrangeBody('k4', { ...one, sendTier: 'premium', callType: 'rotation', overnight: true, autoRoom: true, sellerNo: ' E007 ', note: '轻一点', start: 'now' })).toEqual({
      clientKey: 'k4',
      sellerNo: 'E007',
      start: 'now',
      rows: [{ tagCode: 'A8188', spaceId: 7, itemId: 3, tier: 'premium', technicianId: 12, callType: 'rotation', overnight: true, autoRoom: true, note: '轻一点', expectedTotal: 19800 }],
    });
  });
});

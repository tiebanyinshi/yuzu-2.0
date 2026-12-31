// 店主 2026-12-15（FJ24、FJ35，docs/ROOM_BILLING_1215.md 第 5 节）：「房间 → 项目与房间」那张表——每个房型对每类项目「首选 / 能做 / 不能做」。
// 这里核对（不要数据库）：一格怎么算（首选一定能做）；存的设置补齐（首选只留能做的）；排队留房先留首选的房型；
// 先选项目时选房列表首选的排前面；自动排房先排首选，首选都满了推一间能做的、标「要前台确认」，勾过房型的照旧按勾的排。

import { describe, expect, it } from 'vitest';
import type { RoomCard, RoomGuestLookup } from '../src/shared/room-center';
import { itemPreferredOf, normalizeRoomCenterRules } from '../src/shared/room-center-rules';
import { planHolds, roomFitLevel, type ItemFit, type RoomSlot } from '../src/shared/room-waits';
import type { ServiceItem } from '../src/shared/types';
import { prefersItem } from '../src/client/features/frontline/roomDeskModel';
import { autoArrange, autoTypeChoices, autoTypeScope, blankRow, roomPicks, type ArrangeRow, type AutoOpts, type AutoTypes } from '../src/client/features/frontline/roomArrangeModel';

const fit = (category: string, p: Partial<ItemFit> = {}): ItemFit => ({ category, technicianRequired: true, roomCategoryIds: [], roomSpaceIds: [], ...p });

describe('一格：首选 / 能做 / 不能做', () => {
  const slot = (p: Partial<RoomSlot> = {}): RoomSlot => ({ spaceId: 1, categoryId: 3, itemCategories: ['足部疗愈', '大堂按摩'], preferredCategories: ['足部疗愈'], ...p });
  it('首选的分类是首选；能做没首选的是能做；做不了的是不能做；未配矩阵默认不能做（MC4）', () => {
    expect(roomFitLevel(fit('足部疗愈'), slot())).toBe('preferred');
    expect(roomFitLevel(fit(' 足部疗愈 '), slot())).toBe('preferred');
    expect(roomFitLevel(fit('大堂按摩'), slot())).toBe('ok');
    expect(roomFitLevel(fit('SPA身体'), slot())).toBe('no');
    expect(roomFitLevel(fit('SPA身体'), slot({ itemCategories: null, preferredCategories: undefined }))).toBe('no');
  });
  it('项目自己配了房间的照项目的：不在里面的就算房型首选这一类也不能做；不要技师的不算首选', () => {
    expect(roomFitLevel(fit('足部疗愈', { roomSpaceIds: [9] }), slot())).toBe('no');
    expect(roomFitLevel(fit('足部疗愈', { roomSpaceIds: [1] }), slot())).toBe('preferred');
    expect(roomFitLevel(fit('足部疗愈', { technicianRequired: false }), slot())).toBe('ok');
  });
  it('存的设置补齐：首选只留能做的；能做没设（不限）的首选照留；空的不记', () => {
    const r = normalizeRoomCenterRules({ itemCategories: { '3': ['足部疗愈'] }, itemPreferred: { '3': ['足部疗愈', 'SPA身体'], '4': ['SPA身体'], '5': [] } });
    expect(r.itemPreferred).toEqual({ '3': ['足部疗愈'], '4': ['SPA身体'] });
    expect(itemPreferredOf(r, 3)).toEqual(['足部疗愈']);
    expect(itemPreferredOf(r, 9)).toEqual([]);
    expect(itemPreferredOf(r, null)).toEqual([]);
    expect(normalizeRoomCenterRules({}).itemPreferred).toEqual({});
  });
});

describe('排队留房：先留首选的房型', () => {
  it('能做的、首选的都空着：留首选的；首选的给了排在前面的那位，后面的留能做的', () => {
    const ok: RoomSlot = { spaceId: 1, categoryId: 4, itemCategories: ['足部疗愈'] };
    const best: RoomSlot = { spaceId: 2, categoryId: 3, itemCategories: ['足部疗愈'], preferredCategories: ['足部疗愈'] };
    expect(planHolds([{ id: 10, rooms: fit('足部疗愈') }], [ok, best])).toEqual([[10, 2]]);
    expect(
      planHolds(
        [
          { id: 10, rooms: fit('足部疗愈') },
          { id: 11, rooms: fit('足部疗愈') },
        ],
        [ok, best],
      ),
    ).toEqual([
      [10, 2],
      [11, 1],
    ]);
  });
  it('房间价格表 5e-2c（第 5 节）：同一级里核定人数小的先排（人数刚好的优先），一样的照房号；没设人数的排在后面', () => {
    const r = (spaceId: number, capacity: number | null): RoomSlot => ({ spaceId, categoryId: 3, itemCategories: ['足部疗愈'], preferredCategories: ['足部疗愈'], capacity });
    expect(planHolds([{ id: 10, rooms: fit('足部疗愈') }], [r(1, null), r(2, 4), r(3, 2), r(4, 2)])).toEqual([[10, 3]]);
    // 首选的再大也先于能做的小房
    const small: RoomSlot = { spaceId: 5, categoryId: 4, itemCategories: ['足部疗愈'], capacity: 1 };
    expect(planHolds([{ id: 10, rooms: fit('足部疗愈') }], [small, r(2, 4)])).toEqual([[10, 2]]);
  });
});

const T0 = Date.parse('2026-12-15T06:00:00Z');
const FOOT = {
  id: 1,
  name: '合成足疗',
  category: '足部疗愈',
  active: true,
  technicianRequired: true,
  gender: null,
  catalogCategory: null,
  durationMinutes: 60,
  prices: [{ tier: 'standard', price: 19800 }],
  roomCategoryIds: [],
  roomSpaceIds: [],
} as unknown as ServiceItem;
const CATS = [
  { key: 'c3', name: '足浴房' },
  { key: 'c4', name: '按摩房' },
];
const room = (code: string, categoryKey: string, p: Partial<RoomCard> = {}) =>
  ({
    key: `s-${code}`,
    spaceId: Number(code.replace(/\D/g, '')),
    code,
    name: code,
    kind: 'service',
    businessType: '足浴',
    categoryKey,
    floor: '3 楼',
    department: 'kangmei',
    status: 'free',
    capacity: 1,
    guests: [],
    booking: null,
    itemCategories: ['足部疗愈'],
    preferredCategories: categoryKey === 'c3' ? ['足部疗愈'] : [],
    ...p,
  }) as unknown as RoomCard;
const M401 = room('M401', 'c4');
const F301 = room('F301', 'c3');
const F302 = room('F302', 'c3');
const guest = (n: number) => ({ visitId: n, tagCode: `K00${n}`, zone: 'female', guest: `散客${n}`, registeredIn: null }) as unknown as RoomGuestLookup;
const row = (n: number): ArrangeRow => ({ ...blankRow(`r${n}`), tag: `K00${n}`, guest: guest(n), itemId: FOOT.id });
const env = (rooms: RoomCard[]) => ({ items: [FOOT], rooms, now: T0, capacityCheck: true, defaultMinutes: 60 });
const opts = (picked: AutoTypes, rooms: RoomCard[]): AutoOpts => ({ excluded: new Set(), scope: (item) => autoTypeScope(picked, item, autoTypeChoices(rooms, CATS, new Set()), rooms) });

describe('先选项目：首选的排前面', () => {
  it('选房列表首选的房型在前、其余照房态的先后；卡片上标首选', () => {
    const picks = roomPicks(env([M401, F301, F302]), FOOT, []);
    expect(picks.map((p) => [p.room.code, p.preferred])).toEqual([
      ['F301', true],
      ['F302', true],
      ['M401', false],
    ]);
    expect(prefersItem(FOOT, M401)).toBe(false);
    expect(prefersItem(null, F301)).toBe(false);
  });
});

describe('自动排房：首选都满了推能做的，要前台确认', () => {
  it('首选有空：排首选，不用确认', () => {
    const rows = [row(1)];
    const got = autoArrange(rows, env([M401, F301]), opts(null, [M401, F301]));
    expect(got.seats.get('r1')).toMatchObject({ room: { code: 'F301' }, confirm: false });
  });
  it('首选满了：推能做的那间，写「首选房（足浴房）已满」，标要确认', () => {
    const rooms = [M401, room('F301', 'c3', { status: 'in_use', guests: [{ tagCode: 'K009' }] as never })];
    const got = autoArrange([row(1)], env(rooms), opts(null, rooms));
    const seat = got.seats.get('r1')!;
    expect(seat.room.code).toBe('M401');
    expect(seat.confirm).toBe(true);
    expect(seat.reason).toContain('首选房（足浴房）已满');
  });
  it('两位、首选只空一间：先来的进首选，后来的推能做的要确认', () => {
    const got = autoArrange([row(1), row(2)], env([M401, F301]), opts(null, [M401, F301]));
    expect([got.seats.get('r1')?.room.code, got.seats.get('r1')?.confirm]).toEqual(['F301', false]);
    expect([got.seats.get('r2')?.room.code, got.seats.get('r2')?.confirm]).toEqual(['M401', true]);
  });
  it('店员勾过房型的照勾的排，不用确认', () => {
    const got = autoArrange([row(1)], env([M401, F301]), opts(['c4'], [M401, F301]));
    expect(got.seats.get('r1')).toMatchObject({ room: { code: 'M401' }, confirm: false });
  });
  it('所有房型都设成首选：不分先后、不用确认', () => {
    const rooms = [room('M401', 'c4', { preferredCategories: ['足部疗愈'] }), F301];
    const scope = autoTypeScope(null, FOOT, autoTypeChoices(rooms, CATS, new Set()), rooms);
    expect(scope).toMatchObject({ prefer: null, confirm: false });
  });
});

// 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 45 节）：「房态板块的自动排房功能应该根据项目来安排房间，前面可以先加勾选内容再点击自动排房，
// 比如头疗项目，我勾选头疗房再去给我自动排头疗的房间」。这里核对：项目对得上哪几类房（配了可用房型的照配置，没配的按名字）、能勾的房型、
// 没动过勾选时每一位按自己的项目排、勾了的只排进勾的那几类（勾了几类时先排和项目对得上的）、都不勾不限房型。不要数据库。
import { describe, expect, it } from 'vitest';
import type { RoomCard, RoomGuestLookup } from '../src/shared/room-center';
import type { ServiceItem } from '../src/shared/types';
import { autoArrange, autoTypeChoices, autoTypeScope, blankRow, itemRoomTypes, shownTypes, type AutoOpts, type AutoTypes, type ArrangeRow } from '../src/client/features/frontline/roomArrangeModel';

const T0 = Date.parse('2026-12-12T06:00:00Z');

const mkItem = (id: number, name: string, category: string, p: Partial<ServiceItem> = {}) =>
  ({
    id,
    name,
    category,
    active: true,
    technicianRequired: true,
    gender: null,
    catalogCategory: { code: `K${id}`, name: category, group: '康美', sort: id },
    durationMinutes: 60,
    prices: [{ tier: 'standard', price: 39900 }],
    roomCategoryIds: [],
    roomSpaceIds: [],
    ...p,
  }) as unknown as ServiceItem;
const HEAD = mkItem(1, '卡诗黑钻头疗', '头疗');
const FOOT = mkItem(2, '伊索足浴', '伊索足浴');
const TCM = mkItem(3, '中医推拿', '中医');

/** 房型：页签的 key、名字（照店主价目表：SPA 房这一类里分 SPA 房和头疗房） */
const CATS = [
  { key: 'c1', name: 'SPA 房' },
  { key: 'c2', name: '头疗房' },
  { key: 'c3', name: '足浴房' },
  { key: 'c4', name: '按摩房' },
];
const room = (code: string, capacity: number | null, categoryKey: string, p: Partial<RoomCard> = {}) =>
  ({
    key: `s-${code}`,
    spaceId: Number(code.replace(/\D/g, '')),
    code,
    name: code,
    kind: 'service',
    businessType: 'SPA',
    categoryKey,
    floor: '3 楼',
    department: 'kangmei',
    status: 'free',
    capacity,
    guests: [],
    booking: null,
    ...p,
  }) as unknown as RoomCard;
const SPA1 = room('S301', 1, 'c1');
const HEAD1 = room('S310', 1, 'c2');
const HEAD2 = room('S312', 2, 'c2');
const FOOT2 = room('F201', 2, 'c3');
const ROOMS = [SPA1, HEAD1, HEAD2, FOOT2];

const guest = (n: number) => ({ visitId: n, tagCode: `B900${n}`, zone: 'female', guest: `女宾散客${n}`, registeredIn: null }) as unknown as RoomGuestLookup;
const row = (n: number, item: ServiceItem): ArrangeRow => ({ ...blankRow(`r${n}`), tag: `B900${n}`, guest: guest(n), itemId: item.id });
const env = (rooms: RoomCard[]) => ({ items: [HEAD, FOOT, TCM], rooms, now: T0, capacityCheck: true, defaultMinutes: 60 });
const choicesOf = (rooms: RoomCard[]) => autoTypeChoices(rooms, CATS, new Set());
/** 与页面一样：勾选（null 是没动过）→ 每一位的房型范围 */
const opts = (picked: AutoTypes, rooms: RoomCard[] = ROOMS): AutoOpts => ({
  excluded: new Set(),
  scope: (item) => autoTypeScope(picked, item, choicesOf(rooms), rooms),
});
const codes = (rows: ArrangeRow[], got: ReturnType<typeof autoArrange>) => rows.map((r) => got.seats.get(r.id)?.room.code ?? null);

describe('项目对得上哪几类房', () => {
  const choices = choicesOf(ROOMS);

  it('没配可用房型的按名字对：头疗分类的进头疗房，不进 SPA 房；足浴的进足浴房；对不上的为空（不限）', () => {
    expect([...itemRoomTypes(HEAD, choices, ROOMS)]).toEqual(['c2']);
    expect([...itemRoomTypes(FOOT, choices, ROOMS)]).toEqual(['c3']);
    expect([...itemRoomTypes(mkItem(9, 'SPA 身体精油', 'SPA身体'), choices, ROOMS)]).toEqual(['c1']);
    expect(itemRoomTypes(TCM, choices, ROOMS).size).toBe(0);
    expect(itemRoomTypes(null, choices, ROOMS).size).toBe(0);
    // 分类没写、名字里有也算（「头疗」两个字在项目名里）
    expect([...itemRoomTypes(mkItem(10, '精油头疗', '康疗', { catalogCategory: null }), choices, ROOMS)]).toEqual(['c2']);
  });

  it('后台给项目配了可用房型、房间的照配置（不再按名字对）', () => {
    expect([...itemRoomTypes(mkItem(11, '卡诗头疗', '头疗', { roomCategoryIds: [1] }), choices, ROOMS)]).toEqual(['c1']);
    expect([...itemRoomTypes(mkItem(12, '卡诗头疗', '头疗', { roomSpaceIds: [FOOT2.spaceId!] }), choices, ROOMS)]).toEqual(['c3']);
  });

  it('能勾的房型：只列有康美养生技师房的那几类，照房态的先后；空着的数不算有人用的、后台「不加入自动排房」的', () => {
    const busy = room('S313', 2, 'c2', { status: 'in_use' });
    const off = room('S314', 2, 'c2');
    const leisure = room('P201', 4, 'c4', { department: 'leisure' });
    expect(autoTypeChoices([HEAD1, busy, off, FOOT2, leisure], CATS, new Set([off.spaceId!]))).toEqual([
      { key: 'c2', name: '头疗房', free: 1, total: 3 },
      { key: 'c3', name: '足浴房', free: 1, total: 1 },
    ]);
  });

  it('勾选框里打勾的：没动过是这几个项目对上的合起来；勾过的照勾的（不在列的房型不算）', () => {
    expect([...shownTypes(null, [HEAD, FOOT, TCM, null], choices, ROOMS)]).toEqual(['c2', 'c3']);
    expect([...shownTypes(['c3', 'c9'], [HEAD], choices, ROOMS)]).toEqual(['c3']);
    expect(shownTypes([], [HEAD], choices, ROOMS).size).toBe(0);
  });

  it('房型范围：没动过按项目（对不上为 null 不限）；勾了几类、项目对上其中一部分的先排那一部分', () => {
    expect(autoTypeScope(null, HEAD, choices, ROOMS)).toEqual({ keys: new Set(['c2']), names: '头疗房', prefer: null, preferNames: '' });
    expect(autoTypeScope(null, TCM, choices, ROOMS)).toBeNull();
    expect(autoTypeScope([], HEAD, choices, ROOMS)).toBeNull();
    expect(autoTypeScope(['c2', 'c3'], HEAD, choices, ROOMS)).toEqual({ keys: new Set(['c2', 'c3']), names: '头疗房、足浴房', prefer: new Set(['c2']), preferNames: '头疗房' });
    // 勾的里面没有和项目对得上的：勾的都一样
    expect(autoTypeScope(['c1'], HEAD, choices, ROOMS)!.prefer).toBeNull();
  });
});

describe('自动排房按项目、按勾的房型排', () => {
  it('没动过勾选：头疗的排进头疗房（不进更小、房号更前的 SPA 房），足浴的排进足浴房；不给范围时照旧不分房型', () => {
    const rows = [row(1, HEAD), row(2, FOOT)];
    const got = autoArrange(rows, env(ROOMS), opts(null));
    expect(codes(rows, got)).toEqual(['S310', 'F201']);
    expect(got.misses).toEqual([]);
    expect(codes([row(1, HEAD)], autoArrange([row(1, HEAD)], env(ROOMS), { excluded: new Set() }))).toEqual(['S301']);
  });

  it('项目对不上房型的（中医）不限房型', () => {
    const rows = [row(1, TCM)];
    expect(codes(rows, autoArrange(rows, env(ROOMS), opts(null)))).toEqual(['S301']);
  });

  it('勾了头疗房：只排进头疗房，两位一起进双人间；头疗房满了写「勾的房型没有空房」，不往别的房型塞', () => {
    const two = [row(1, HEAD), row(2, HEAD)];
    const got = autoArrange(two, env(ROOMS), opts(['c2']));
    expect(codes(two, got)).toEqual(['S312', 'S312']);
    const full = [HEAD1, HEAD2].map((r) => ({ ...r, status: 'dirty' }) as RoomCard);
    const none = autoArrange([row(1, HEAD)], env([SPA1, ...full, FOOT2]), opts(['c2'], [SPA1, ...full, FOOT2]));
    expect(none.seats.size).toBe(0);
    expect(none.misses).toEqual([{ row: 1, text: '勾的房型（头疗房）没有能做「卡诗黑钻头疗」的空房：多勾几类再自动排房，或手动选一间' }]);
  });

  it('勾了足浴房、项目是头疗（没配可用房型）：照勾的排进足浴房', () => {
    const rows = [row(1, HEAD)];
    expect(codes(rows, autoArrange(rows, env(ROOMS), opts(['c3'])))).toEqual(['F201']);
  });

  it('都不勾：不限房型（与以前一样）', () => {
    const rows = [row(1, HEAD)];
    expect(codes(rows, autoArrange(rows, env(ROOMS), opts([])))).toEqual(['S301']);
  });

  it('勾了头疗房、足浴房，一批里有头疗有足浴：各进各的；头疗房排满了才排进勾的足浴房，写为什么', () => {
    const rows = [row(1, HEAD), row(2, FOOT)];
    expect(codes(rows, autoArrange(rows, env(ROOMS), opts(['c2', 'c3'])))).toEqual(['S310', 'F201']);
    // 头疗房只剩一间单人间：第 1 位进头疗房，第 2 位头疗排进足浴房（与足浴的第 3 位同房）
    const rooms = [HEAD1, FOOT2];
    const three = [row(1, HEAD), row(2, HEAD), row(3, FOOT)];
    const got = autoArrange(three, env(rooms), opts(['c2', 'c3'], rooms));
    expect(codes(three, got)).toEqual(['S310', 'F201', 'F201']);
    expect(got.seats.get('r2')!.reason).toBe('和第 3 位同房 · 2 人间 · 头疗房没有空位了，排进勾的别的房型');
    expect(got.seats.get('r3')!.reason).toBe('2 人间，够 1 位里最小的');
  });

  it('勾的房型这一批排满了：写勾的哪几类排满了', () => {
    const rows = [row(1, HEAD), row(2, HEAD)];
    const got = autoArrange(rows, env([HEAD1, FOOT2]), opts(['c2'], [HEAD1, FOOT2]));
    expect(codes(rows, got)).toEqual(['S310', null]);
    expect(got.misses).toEqual([{ row: 2, text: '勾的房型（头疗房）这一批都排满了：多勾几类再自动排房，或手动选一间' }]);
  });
});

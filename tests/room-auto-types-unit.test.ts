// 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 45 节）：「房态板块的自动排房功能应该根据项目来安排房间，前面可以先加勾选内容再点击自动排房，
// 比如头疗项目，我勾选头疗房再去给我自动排头疗的房间」。这里核对：项目对得上哪几类房（配了可用房型的照配置，没配的按名字）、能勾的房型、
// 没动过勾选时每一位按自己的项目排、勾了的只排进勾的那几类（勾了几类时先排和项目对得上的）、都不勾不限房型。不要数据库。
import { describe, expect } from 'vitest';
import { test } from './steps';
import type { RoomCard, RoomGuestLookup } from '../src/shared/room-center';
import type { ServiceItem } from '../src/shared/types';
import {
  autoArrange,
  autoTypeChoices,
  autoTypePanel,
  autoTypeScope,
  blankRow,
  filterRoomPicks,
  itemRoomTypes,
  roomFacetGroups,
  roomPicks,
  shownTypes,
  type AutoOpts,
  type AutoTypes,
  type ArrangeRow,
} from '../src/client/features/frontline/roomArrangeModel';
import { arrangeItem, arrangeRoom } from './arrange-fixtures';

const T0 = Date.parse('2026-12-12T06:00:00Z');

const mkItem = (id: number, name: string, category: string, p: Partial<ServiceItem> = {}) =>
  arrangeItem(id, name, { category, catalogCategory: { code: `K${id}`, name: category, group: '康美', sort: id }, durationMinutes: 60, prices: [{ tier: 'standard', price: 39900 }], ...p });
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
const room = (code: string, capacity: number | null, categoryKey: string, p: Partial<RoomCard> = {}) => arrangeRoom(code, capacity, { businessType: 'SPA', categoryKey, ...p });
const SPA1 = room('S301', 1, 'c1', { itemCategories: ['SPA身体', '中医'] });
const HEAD1 = room('S310', 1, 'c2', { itemCategories: ['头疗', '中医'] });
const HEAD2 = room('S312', 2, 'c2', { itemCategories: ['头疗', '中医'] });
const FOOT2 = room('F201', 2, 'c3', { itemCategories: ['伊索足浴', '中医'] });
const ROOMS = [SPA1, HEAD1, HEAD2, FOOT2];

const guest = (n: number) => ({ visitId: n, tagCode: `B900${n}`, zone: 'female', guest: `女宾散客${n}`, registeredIn: null }) as unknown as RoomGuestLookup;
const row = (n: number, item: ServiceItem): ArrangeRow => ({ ...blankRow(`r${n}`), tag: `B900${n}`, guest: guest(n), itemId: item.id });
const env = (rooms: RoomCard[]) => ({ items: [HEAD, FOOT, TCM], rooms, now: T0, capacityCheck: true, defaultMinutes: 60 });
const choicesOf = (rooms: RoomCard[]) => autoTypeChoices(rooms, CATS, new Set());
/** 与页面一样：勾选（null 是没动过）→ 每一位的房型范围 */
const opts = (picked: AutoTypes, rooms: RoomCard[] = ROOMS): AutoOpts => ({
  seed: 0.25,
  excluded: new Set(),
  scope: (item) => autoTypeScope(picked, item, choicesOf(rooms), rooms),
});
const codes = (rows: ArrangeRow[], got: ReturnType<typeof autoArrange>) => rows.map((r) => got.seats.get(r.id)?.room.code ?? null);

describe('项目对得上哪几类房', () => {
  const choices = choicesOf(ROOMS);

  test('默认房型与可选范围', async ({ step }) => {
    await step('MC4 按显式矩阵识别房型：头疗分类进头疗房，足浴进足浴房，SPA 身体进 SPA 房，三类房都允许的中医返回三类，未配分类为空', () => {
      expect([...itemRoomTypes(HEAD, choices, ROOMS)]).toEqual(['c2']);
      expect([...itemRoomTypes(FOOT, choices, ROOMS)]).toEqual(['c3']);
      expect([...itemRoomTypes(mkItem(9, 'SPA 身体精油', 'SPA身体'), choices, ROOMS)]).toEqual(['c1']);
      expect([...itemRoomTypes(TCM, choices, ROOMS)]).toEqual(['c1', 'c2', 'c3']);
      expect(itemRoomTypes(mkItem(10, '未配置分类项目', '未知分类', { catalogCategory: null }), choices, ROOMS).size).toBe(0);
      expect(itemRoomTypes(null, choices, ROOMS).size).toBe(0);
    });
    await step('后台给项目配了可用房型、房间的照配置（不再按名字对）', () => {
      expect([...itemRoomTypes(mkItem(11, '卡诗头疗', '头疗', { roomCategoryIds: [1] }), choices, ROOMS)]).toEqual(['c1']);
      expect([...itemRoomTypes(mkItem(12, '卡诗头疗', '头疗', { roomSpaceIds: [FOOT2.spaceId!] }), choices, ROOMS)]).toEqual(['c3']);
    });
    await step('能勾的房型：只列有康美养生技师房的那几类，照房态的先后；空着的数不算有人用的、后台「不加入自动排房」的', () => {
      const busy = room('S313', 2, 'c2', { status: 'in_use' });
      const off = room('S314', 2, 'c2');
      const leisure = room('P201', 4, 'c4', { department: 'leisure' });
      expect(autoTypeChoices([HEAD1, busy, off, FOOT2, leisure], CATS, new Set([off.spaceId!]))).toEqual([
        { key: 'c2', name: '头疗房', free: 1, total: 3 },
        { key: 'c3', name: '足浴房', free: 1, total: 1 },
      ]);
    });
    await step('勾选框里打勾的：没动过是这几个项目对上的合起来；勾过的照勾的（不在列的房型不算）', () => {
      expect([...shownTypes(null, [HEAD, FOOT, null], choices, ROOMS)]).toEqual(['c2', 'c3']);
      expect([...shownTypes(['c3', 'c9'], [HEAD], choices, ROOMS)]).toEqual(['c3']);
      expect(shownTypes([], [HEAD], choices, ROOMS).size).toBe(0);
    });
    await step('房型范围：没动过按矩阵对上的房型；勾了几类、项目对上其中一部分的先排那一部分', () => {
      expect(autoTypeScope(null, HEAD, choices, ROOMS)).toEqual({ keys: new Set(['c2']), names: '头疗房', prefer: null, preferNames: '', confirm: false });
      expect(autoTypeScope(null, TCM, choices, ROOMS)).toEqual({ keys: new Set(['c1', 'c2', 'c3']), names: 'SPA 房、头疗房、足浴房', prefer: null, preferNames: '', confirm: false });
      expect(autoTypeScope([], HEAD, choices, ROOMS)).toBeNull();
      expect(autoTypeScope(['c2', 'c3'], HEAD, choices, ROOMS)).toEqual({ keys: new Set(['c2', 'c3']), names: '头疗房、足浴房', prefer: new Set(['c2']), preferNames: '头疗房', confirm: false });
      // 勾的里面没有和项目对得上的：勾的都一样
      expect(autoTypeScope(['c1'], HEAD, choices, ROOMS)!.prefer).toBeNull();
    });
  });
});

test('自动排房按项目、按勾的房型排', async ({ step }) => {
  await step('没动过勾选：头疗的排进头疗房（不进更小、房号更前的 SPA 房），足浴的排进足浴房；不给范围时按矩阵挑能做的空房', () => {
    const rows = [row(1, HEAD), row(2, FOOT)];
    const got = autoArrange(rows, env(ROOMS), opts(null));
    expect(codes(rows, got)).toEqual(['S310', 'F201']);
    expect(got.misses).toEqual([]);
    expect(codes([row(1, HEAD)], autoArrange([row(1, HEAD)], env(ROOMS), { excluded: new Set(), seed: 0.25 }))).toEqual(['S310']);
  });
  await step('所有房型都允许的中医项目：按最小空房排进 SPA 房', () => {
    const rows = [row(1, TCM)];
    expect(codes(rows, autoArrange(rows, env(ROOMS), opts(null)))).toEqual(['S301']);
  });
  await step('勾了头疗房：只排进头疗房，两位一起进双人间；头疗房满了且别的房型允许头疗时写「勾的房型没有空房」，不往别的房型塞', () => {
    const two = [row(1, HEAD), row(2, HEAD)];
    const got = autoArrange(two, env(ROOMS), opts(['c2']));
    expect(codes(two, got)).toEqual(['S312', 'S312']);
    const full = [HEAD1, HEAD2].map((r) => ({ ...r, status: 'dirty' }) as RoomCard);
    const footAlsoHead = room('F201', 2, 'c3', { itemCategories: ['伊索足浴', '头疗', '中医'] });
    const rooms = [SPA1, ...full, footAlsoHead];
    const none = autoArrange([row(1, HEAD)], env(rooms), opts(['c2'], rooms));
    expect(none.seats.size).toBe(0);
    expect(none.misses).toEqual([{ row: 1, text: '勾的房型（头疗房）没有能做「卡诗黑钻头疗」的空房：多勾几类再自动排房，或手动选一间' }]);
  });
  await step('勾了足浴房、项目是头疗且足浴房矩阵也允许头疗：照勾的排进足浴房', () => {
    const footAllowsHead = room('F201', 2, 'c3', { itemCategories: ['伊索足浴', '头疗', '中医'] });
    const flexRooms = [SPA1, HEAD1, HEAD2, footAllowsHead];
    const rows = [row(1, HEAD)];
    expect(codes(rows, autoArrange(rows, env(flexRooms), opts(['c3'], flexRooms)))).toEqual(['F201']);
  });
  await step('都不勾：按矩阵能做的空房排', () => {
    const rows = [row(1, HEAD)];
    expect(codes(rows, autoArrange(rows, env(ROOMS), opts([])))).toEqual(['S310']);
  });
  await step('勾了头疗房、足浴房，一批里有头疗有足浴：各进各的；头疗房排满了才排进矩阵允许头疗的足浴房，写为什么', () => {
    const rows = [row(1, HEAD), row(2, FOOT)];
    expect(codes(rows, autoArrange(rows, env(ROOMS), opts(['c2', 'c3'])))).toEqual(['S310', 'F201']);
    // 头疗房（首选）只剩一间单人间，足浴房也允许头疗：第 1 位进头疗房，第 2 位头疗排进足浴房（与足浴的第 3 位同房）
    const prefHead = room('S310', 1, 'c2', { itemCategories: ['头疗', '中医'], preferredCategories: ['头疗'] });
    const footAlsoHead = room('F201', 2, 'c3', { itemCategories: ['伊索足浴', '头疗', '中医'], preferredCategories: ['伊索足浴'] });
    const rooms = [prefHead, footAlsoHead];
    const three = [row(1, HEAD), row(2, HEAD), row(3, FOOT)];
    const got = autoArrange(three, env(rooms), opts(['c2', 'c3'], rooms));
    expect(codes(three, got)).toEqual(['S310', 'F201', 'F201']);
    expect(got.seats.get('r2')!.reason).toBe('和第 3 位同房 · 2 人间 · 头疗房没有空位了，排进勾的别的房型');
    expect(got.seats.get('r3')!.reason).toBe('2 人间，够 1 位里最小的');
  });
  await step('勾的房型这一批排满了（别的房型也能做头疗）：写勾的哪几类排满了', () => {
    const footAlsoHead = room('F201', 2, 'c3', { itemCategories: ['伊索足浴', '头疗', '中医'] });
    const rows = [row(1, HEAD), row(2, HEAD)];
    const got = autoArrange(rows, env([HEAD1, footAlsoHead]), opts(['c2'], [HEAD1, footAlsoHead]));
    expect(codes(rows, got)).toEqual(['S310', null]);
    expect(got.misses).toEqual([{ row: 2, text: '勾的房型（头疗房）这一批都排满了：多勾几类再自动排房，或手动选一间' }]);
  });
});

describe('项目安排对齐康美养生面板大类及旗下房型（店主 2026-12-19）', () => {
  const PANEL_CATS = [
    { key: 'c10', name: '按摩房一人间', group: '按摩房' },
    { key: 'c11', name: '按摩房二人间', group: '按摩房' },
    { key: 'c20', name: '双人（情侣）包房', group: '足浴包房' },
    { key: 'c21', name: '三人足浴房', group: '足浴包房' },
    { key: 'c30', name: '休息沙发', group: '休息大厅' },
  ];
  const M1 = room('M301', 1, 'c10', { spaceId: 301, businessType: '按摩' });
  const M2 = room('M302', 2, 'c11', { spaceId: 302, businessType: '按摩' });
  const M3 = room('M303', 2, 'c11', { spaceId: 303, businessType: '按摩', status: 'dirty' });
  const F1 = room('F301', 2, 'c20', { spaceId: 401, businessType: '足浴' });
  const F2 = room('F302', 3, 'c21', { spaceId: 402, businessType: '足浴' });
  const L1 = room('L101', 1, 'c30', { spaceId: 501, kind: 'hall', businessType: '休息大厅' });
  const PANEL_ROOMS = [M1, M2, M3, F1, F2, L1];

  test('autoTypePanel 按面板大类分组并区分整组不参加自动排房与真无空房', async ({ step }) => {
    await step('默认全部参与自动排房：多房型大类用 g:<大类名> 并汇总空位，单房型大类直接显示子房型名与 c<id>', () => {
      const panel = autoTypePanel(PANEL_ROOMS, PANEL_CATS, new Set());
      expect(panel.excludedGroups).toEqual([]);
      expect(panel.groups.map((g) => ({ key: g.key, name: g.name, free: g.free, total: g.total, members: g.members.map((m) => m.name) }))).toEqual([
        { key: 'g:按摩房', name: '按摩房', free: 2, total: 3, members: ['按摩房一人间', '按摩房二人间'] },
        { key: 'g:足浴包房', name: '足浴包房', free: 2, total: 2, members: ['双人（情侣）包房', '三人足浴房'] },
        { key: 'c30', name: '休息沙发', free: 1, total: 1, members: ['休息沙发'] },
      ]);
    });

    await step('整组全设不参加自动排房（如足浴包房、休息沙发）：不再以空 0 出现在 groups，改入 excludedGroups 并保留实际空闲数', () => {
      const excluded = new Set([F1.spaceId!, F2.spaceId!, L1.spaceId!]);
      const panel = autoTypePanel(PANEL_ROOMS, PANEL_CATS, excluded);
      expect(panel.groups.map((g) => g.name)).toEqual(['按摩房']);
      expect(panel.choices.map((c) => c.key)).toEqual(['c10', 'c11']);
      expect(panel.excludedGroups).toEqual([
        { name: '足浴包房', total: 2, freeRooms: 2 },
        { name: '休息沙发', total: 1, freeRooms: 1 },
      ]);
    });

    await step('大类内仅排除部分房间：大类照常显示，free 与 autoTotal 只计参与自动排房的房间，excluded 记排除数', () => {
      const panel = autoTypePanel(PANEL_ROOMS, PANEL_CATS, new Set([M1.spaceId!]));
      const massage = panel.groups.find((g) => g.name === '按摩房')!;
      expect(massage).toMatchObject({ key: 'g:按摩房', free: 1, autoTotal: 2, total: 3, excluded: 1 });
      expect(massage.members.map((m) => m.key)).toEqual(['c11']);
    });
  });

  test('选房弹窗 roomFacetGroups 与 filterRoomPicks 对齐面板大类与旗下筛选', async ({ step }) => {
    const picks = roomPicks(env(PANEL_ROOMS), null, []);
    await step('多房型大类聚合为 g:<大类名> 且附 members，单房型大类直接展开为子房型；即使不参加自动排房手动选房照常计入可用数', () => {
      const groups = roomFacetGroups(picks, PANEL_CATS);
      expect(groups).toEqual([
        {
          key: 'g:按摩房',
          name: '按摩房',
          ok: 2,
          total: 3,
          members: [
            { key: 'c10', name: '按摩房一人间', ok: 1, total: 1 },
            { key: 'c11', name: '按摩房二人间', ok: 1, total: 2 },
          ],
        },
        {
          key: 'g:足浴包房',
          name: '足浴包房',
          ok: 2,
          total: 2,
          members: [
            { key: 'c20', name: '双人（情侣）包房', ok: 1, total: 1 },
            { key: 'c21', name: '三人足浴房', ok: 1, total: 1 },
          ],
        },
        { key: 'c30', name: '休息沙发', ok: 1, total: 1, members: [] },
      ]);
    });

    await step('按大类键 g:按摩房 筛出旗下全部房间，按子房型键 c11 只筛按摩房二人间', () => {
      expect(filterRoomPicks(picks, '', { type: 'g:按摩房', floor: null }, PANEL_CATS).map((p) => p.room.code)).toEqual(['M301', 'M302', 'M303']);
      expect(filterRoomPicks(picks, '', { type: 'c11', floor: null }, PANEL_CATS).map((p) => p.room.code)).toEqual(['M302', 'M303']);
      expect(filterRoomPicks(picks, '', { type: 'c30', floor: null }, PANEL_CATS).map((p) => p.room.code)).toEqual(['L101']);
    });
  });
});

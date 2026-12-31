// 店主 2026-12-15 需求 4：房型能做哪几类康美项目（docs/CRM_ROOM_FLOW.md 第 54 节）。纯规则，不要数据库。
// 拦的是：项目配了可用房间的被房型的分类再限一次（应该照项目的）、没设的房型被限了、零售杂项被房型拦、
// 「按店主说的填好」在店里没有对应分类时一保存就一样都做不了、先选项目时做不了的房间还列在选房里、先选房间时做不了的项目还列着、
// 排队留房把房间留给做不了的项目。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import type { RoomCard } from '../src/shared/room-center';
import { itemCategoriesOf, normalizeItemCategories } from '../src/shared/room-center-rules';
import { itemFitsRoom, itemNotFitText, planHolds, roomTypeAllows, suggestedItemCategories, type ItemFit } from '../src/shared/room-waits';
import type { ServiceItem } from '../src/shared/types';
import { fitsItem, itemsForRoom } from '../src/client/features/frontline/roomDeskModel';
import { roomPicks } from '../src/client/features/frontline/roomArrangeModel';

const fit = (category: string, p: Partial<ItemFit> = {}): ItemFit => ({ category, technicianRequired: true, roomCategoryIds: [], roomSpaceIds: [], ...p });
const FOOT_LIST = ['大堂按摩', '足部疗愈'];

test('房型准不准做这个项目（MC4 显式矩阵，未配默认不能做）', async ({ step }) => {
  await step('未设的房型默认不能做；设了的只做勾的那几类（分类去首尾空白比）；不要技师的零售、杂项不管；设了空的一样都不做', () => {
    expect(roomTypeAllows(null, fit('SPA身体'))).toBe(false);
    expect(roomTypeAllows(FOOT_LIST, fit('足部疗愈'))).toBe(true);
    expect(roomTypeAllows(FOOT_LIST, fit(' 大堂按摩 '))).toBe(true);
    expect(roomTypeAllows(FOOT_LIST, fit('SPA身体'))).toBe(false);
    expect(roomTypeAllows(FOOT_LIST, fit('零售', { technicianRequired: false }))).toBe(true);
    expect(roomTypeAllows([], fit('大堂按摩'))).toBe(false);
  });
  await step('项目自己配了可用房型、房间的照项目的（房型的分类不再限）；没配的照房型矩阵（未配默认不能做）', () => {
    const slot = { spaceId: 7, categoryId: 2, itemCategories: FOOT_LIST };
    expect(itemFitsRoom(fit('SPA身体'), slot)).toBe(false);
    expect(itemFitsRoom(fit('SPA身体', { roomSpaceIds: [7] }), slot)).toBe(true);
    expect(itemFitsRoom(fit('足部疗愈', { roomCategoryIds: [9] }), slot)).toBe(false);
    expect(itemFitsRoom(fit('足部疗愈'), { ...slot, itemCategories: null })).toBe(false);
  });
  await step('拒绝的那一句：照项目的可用房间说一句，照房型的说是哪一类、去哪里配', () => {
    expect(itemNotFitText({ ...fit('SPA身体'), name: '精油 SPA' }, 'F311')).toBe('「精油 SPA」是「SPA身体」的项目，F311 不做这一类：请换一间能做的（房型能做哪几类在后台「房间 → 项目与房间」里配）');
    expect(itemNotFitText({ ...fit('SPA身体', { roomSpaceIds: [1] }), name: '特供' }, 'F311')).toContain('只在配好的房型、房间里做');
  });
  await step('存的设置补齐：键是房型编号，值去空白、去重；别的丢掉', () => {
    expect(normalizeItemCategories({ '3': [' 足部疗愈 ', '足部疗愈', '', 5], x: ['a'], '0': ['b'], '4': 'SPA' })).toEqual({ '3': ['足部疗愈'] });
    expect(normalizeItemCategories(null)).toEqual({});
    expect(normalizeItemCategories(['a'])).toEqual({});
    expect(itemCategoriesOf({ itemCategories: { '3': ['足部疗愈'] } }, 3)).toEqual(['足部疗愈']);
    expect(itemCategoriesOf({ itemCategories: { '3': ['足部疗愈'] } }, 4)).toBeNull();
    expect(itemCategoriesOf({ itemCategories: { '3': ['足部疗愈'] } }, null)).toBeNull();
  });
});

test('「按店主说的填好」', async ({ step }) => {
  // 价目表的 9 个板块与正式表《汤崎技师项目》的分类两种叫法都有
  const present = ['康疗', 'SPA', '中医', '面护', '头疗房', '大堂按摩', '加项', '助浴', '护理', 'SPA身体', 'SPA面护', '头疗', '康养', '足部疗愈', '伊索足浴', '足疗采耳'];
  const s = (name: string, businessTypes: string[], source = 'service') => suggestedItemCategories({ name, businessTypes, source }, present);

  await step('休息大厅只做大堂的局部项目；足浴房加足浴类；SPA 房加 SPA、面护；按摩房（管着头疗）加康疗、康养、中医、头疗；技师房都能加「加项」；助浴、护理不进房间', () => {
    expect(s('休息大厅', ['休息大厅', '休息区'], 'hall')).toEqual(['大堂按摩']);
    expect(s('足浴房', ['足浴', '投影足浴'])).toEqual(['大堂按摩', '足部疗愈', '伊索足浴', '足疗采耳', '加项']);
    expect(s('SPA 房', ['SPA'])).toEqual(['大堂按摩', 'SPA', '面护', 'SPA身体', 'SPA面护', '加项']);
    expect(s('按摩房', ['按摩', '踩背', '头疗'])).toEqual(['大堂按摩', '头疗房', '头疗', '康疗', '中医', '康养', '加项']);
    for (const list of [s('足浴房', ['足浴']), s('SPA 房', ['SPA']), s('按摩房', ['按摩'])]) expect(list).not.toEqual(expect.arrayContaining(['助浴']));
  });
  await step('认不出是哪种房的、开单即占用的、店里还没有对得上的分类的不建议（照旧不限，免得一保存就一样都做不了）', () => {
    expect(s('VIP 房', ['VIP'])).toBeNull();
    expect(s('派对房', ['派对房'], 'party')).toBeNull();
    expect(suggestedItemCategories({ name: '休息大厅', businessTypes: ['休息大厅'], source: 'hall' }, ['SPA身体', '足部疗愈'])).toBeNull();
    expect(suggestedItemCategories({ name: '足浴房', businessTypes: ['足浴'], source: 'service' }, ['大堂按摩', 'SPA'])).toBeNull();
  });
});

describe('排队留房、前台的选项', () => {
  it('空出来的房间不留给做不了的项目：足浴房只做足浴类，排 SPA 的客人留到配置允许 SPA 的房间', () => {
    const free = [
      { spaceId: 1, categoryId: 2, itemCategories: FOOT_LIST },
      { spaceId: 2, categoryId: 3, itemCategories: ['SPA身体', '足部疗愈'] },
    ];
    expect(
      planHolds(
        [
          { id: 10, rooms: fit('SPA身体') },
          { id: 11, rooms: fit('足部疗愈') },
        ],
        free,
      ),
    ).toEqual([
      [10, 2],
      [11, 1],
    ]);
  });

  const item = (id: number, category: string) =>
    ({
      id,
      name: `项目${id}`,
      category,
      active: true,
      technicianRequired: true,
      gender: null,
      catalogCategory: null,
      durationMinutes: 60,
      prices: [{ tier: 'standard', price: 19800 }],
      roomCategoryIds: [],
      roomSpaceIds: [],
    }) as unknown as ServiceItem;
  const room = (code: string, spaceId: number, itemCategories: string[] | null, p: Partial<RoomCard> = {}) =>
    ({
      key: `s${spaceId}`,
      spaceId,
      code,
      name: code,
      kind: 'service',
      businessType: '足浴',
      categoryKey: `c${spaceId}`,
      floor: '3 楼',
      department: 'kangmei',
      status: 'free',
      capacity: 1,
      guests: [],
      booking: null,
      itemCategories,
      ...p,
    }) as unknown as RoomCard;
  const F311 = room('F311', 1, FOOT_LIST);
  const S301 = room('S301', 2, ['SPA身体', '足部疗愈', '大堂按摩'], { businessType: 'SPA' });
  const H201 = room('H201', 3, ['大堂按摩'], { kind: 'hall', businessType: '休息大厅' });
  const spa = item(1, 'SPA身体');
  const foot = item(2, '足部疗愈');
  const lobby = item(3, '大堂按摩');

  test('先选房间或先选项目时的筛选', async ({ step }) => {
    await step('先选房间：项目只列这间能做的（休息大厅只剩大堂项目）；未配矩阵的房型默认不能做（MC4）', () => {
      expect(itemsForRoom([spa, foot, lobby], H201).map((i) => i.id)).toEqual([3]);
      expect(itemsForRoom([spa, foot, lobby], F311).map((i) => i.id)).toEqual([2, 3]);
      expect(itemsForRoom([spa, foot, lobby], null).map((i) => i.id)).toEqual([1, 2, 3]);
      expect(fitsItem(spa, { ...F311, itemCategories: undefined as unknown as null })).toBe(false);
    });
    await step('先选项目：选房列表不列做不了的房间（做得了、只是有人在用的照旧列出来写原因）', () => {
      const busy = room('F312', 4, FOOT_LIST, { status: 'in_use', guests: [{ tagCode: 'K001' }] as RoomCard['guests'] });
      const env = { rooms: [F311, busy, S301, H201], now: Date.parse('2026-12-15T06:00:00Z'), capacityCheck: true, defaultMinutes: 60 };
      expect(roomPicks(env, spa, []).map((p) => p.room.code)).toEqual(['S301']);
      expect(roomPicks(env, foot, []).map((p) => [p.room.code, p.ok])).toEqual([
        ['F311', true],
        ['F312', false],
        ['S301', true],
      ]);
      expect(roomPicks(env, lobby, []).map((p) => p.room.code)).toEqual(['F311', 'F312', 'S301', 'H201']);
    });
  });
});

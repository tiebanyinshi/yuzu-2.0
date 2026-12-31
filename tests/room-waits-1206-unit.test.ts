// 1206-05 项目配可用房型与房间号、排队等房（店主 2026-12-06；docs/ROOM_WAITS.md）：秒级，不要数据库。
// 拦的是：没配的项目被限了房、配了房型的项目在别的房型里也列出来（推荐与服务端判断不一致）；
// 空出来的房间没按排队先后留（后排的先拿到、一间房留给两位、一位留两间）；后台整类勾的存成一间间（以后新加的房间不算）；
// 「排队等房」页漏了按小时收的足浴包房（kroom-9）——试营业前排查 2026-12-31。

import { expect } from 'vitest';
import { test } from './steps';
import { waitableCategories } from '../src/client/features/frontline/roomDeskModel';
import type { RoomCard } from '../src/shared/room-center';
import { categoryIdOfKey, itemFitsRoom, itemRoomLimited, pickedRooms, planHolds, roomsFromPicked, waitText, type ItemRoomOptions } from '../src/shared/room-waits';

const SPA = 1;
const FOOT = 2;
// 店主 2026-12-15 需求 4 起判断还要看项目的分类与要不要技师（房型没设能做的分类时不限，这里的旧用例照旧）
const kind = { category: '康疗', technicianRequired: true };
const any = { roomCategoryIds: [], roomSpaceIds: [], ...kind };
const spaOnly = { roomCategoryIds: [SPA], roomSpaceIds: [], ...kind };
const room12 = { roomCategoryIds: [], roomSpaceIds: [12], ...kind };

test('项目能不能在这间房做', async ({ step }) => {
  await step('MC4 显式矩阵：未配置（null）默认不能做；配了房型/房间白名单的按白名单；没配白名单的按矩阵允许分类', () => {
    expect(itemRoomLimited(any)).toBe(false);
    expect(itemFitsRoom(any, { spaceId: 99, categoryId: null, itemCategories: null })).toBe(false);
    expect(itemFitsRoom(any, { spaceId: 99, categoryId: null, itemCategories: ['康疗'] })).toBe(true);
    expect(itemFitsRoom(spaOnly, { spaceId: 10, categoryId: SPA, itemCategories: null })).toBe(true);
    expect(itemFitsRoom(spaOnly, { spaceId: 11, categoryId: FOOT, itemCategories: null })).toBe(false);
    expect(itemFitsRoom(spaOnly, { spaceId: 12, categoryId: null, itemCategories: null })).toBe(false);
    expect(itemFitsRoom(room12, { spaceId: 12, categoryId: null, itemCategories: null })).toBe(true);
    expect(itemFitsRoom(room12, { spaceId: 13, categoryId: SPA, itemCategories: null })).toBe(false);
    const both = { roomCategoryIds: [FOOT], roomSpaceIds: [10], ...kind };
    expect([10, 11, 13].map((spaceId) => itemFitsRoom(both, { spaceId, categoryId: spaceId === 11 ? FOOT : SPA, itemCategories: null }))).toEqual([true, true, false]);
  });
  await step('看板上房型的键：c<编号> 是房型，「其他」与按业态的键不是', () => expect([categoryIdOfKey('c7'), categoryIdOfKey('other'), categoryIdOfKey('t:SPA')]).toEqual([7, null, null]));
});

test('空出来的房间按排队先后留', async ({ step }) => {
  const free = [
    { spaceId: 10, categoryId: SPA, itemCategories: ['康疗'] },
    { spaceId: 11, categoryId: FOOT, itemCategories: ['康疗'] },
    { spaceId: 12, categoryId: null, itemCategories: ['康疗'] },
  ];

  await step('排在前面的先挑、挑能做的第一间；一间房只留一位、一位只留一间；没有能做的就接着排', () => {
    const waits = [
      { id: 1, rooms: spaOnly },
      { id: 2, rooms: spaOnly },
      { id: 3, rooms: any },
      { id: 4, rooms: room12 },
    ];
    expect(planHolds(waits, free)).toEqual([
      [1, 10],
      [3, 11],
      [4, 12],
    ]);
  });
  await step('排第一的没有能做的空房，不挡后面能做的', () => {
    expect(
      planHolds(
        [
          { id: 1, rooms: room12 },
          { id: 2, rooms: spaOnly },
        ],
        free.slice(0, 2),
      ),
    ).toEqual([[2, 10]]);
    expect(planHolds([], free)).toEqual([]);
    expect(planHolds([{ id: 1, rooms: any }], [])).toEqual([]);
  });
  await step('排队那一行写手牌、项目、等了几分钟', () => {
    const at = Date.parse('2026-12-07T12:00:00Z');
    expect(waitText({ tagCode: 'H012', itemName: '足疗', createdAt: '2026-12-07T11:48:30Z' }, at)).toBe('H012 · 足疗 · 等了 11 分钟');
  });
});

test('后台勾选：一类全勾的记整类，其余逐个记', async ({ step }) => {
  const groups: ItemRoomOptions['groups'] = [
    {
      categoryId: SPA,
      name: 'SPA 房',
      rooms: [
        { id: 10, code: 'S301', name: null },
        { id: 13, code: 'S302', name: null },
      ],
    },
    { categoryId: FOOT, name: '足浴房', rooms: [{ id: 11, code: 'F312', name: null }] },
    { categoryId: null, name: '其他', rooms: [{ id: 12, code: 'X1', name: null }] },
  ];

  await step('整类勾 → 存房型；只勾一间 → 存房间；「其他」全勾也只能逐间存；都不勾 = 不限', () => {
    expect(roomsFromPicked(new Set([10, 13, 11]), groups)).toEqual({ roomCategoryIds: [SPA, FOOT], roomSpaceIds: [] });
    expect(roomsFromPicked(new Set([10, 12]), groups)).toEqual({ roomCategoryIds: [], roomSpaceIds: [10, 12] });
    expect(roomsFromPicked(new Set(), groups)).toEqual({ roomCategoryIds: [], roomSpaceIds: [] });
  });
  await step('打开时整类展开成每一间；存回去还是原样', () => {
    const saved = { roomCategoryIds: [SPA], roomSpaceIds: [12] };
    const picked = pickedRooms(saved, groups);
    expect([...picked].sort()).toEqual([10, 12, 13]);
    expect(roomsFromPicked(picked, groups)).toEqual(saved);
  });
});

test('「排队等房」页列哪些房型：照里面有没有能安排技师的房间认', async ({ step }) => {
  const cat = (id: number, department: 'kangmei' | 'leisure' = 'kangmei') => ({ id, key: `c${id}`, department });
  const room = (spaceId: number, categoryId: number, kind: RoomCard['kind'], businessType: string) =>
    ({ spaceId, categoryKey: `c${categoryId}`, kind, businessType, wormhole: null }) as unknown as RoomCard;
  const rooms = [
    room(1, 1, 'service', 'SPA'),
    room(2, 2, 'service', '足浴'),
    room(3, 3, 'hall', '休息大厅'),
    room(4, 4, 'party', '轰趴房'),
    room(5, 5, 'party', '棋牌房'),
    room(6, 7, 'service', '按摩'),
  ];
  const cats = [cat(1), cat(2), cat(3), cat(4), cat(5), cat(6), cat(7, 'leisure'), { id: null, key: 'other', department: 'kangmei' as const }];
  await step('技师房、按小时收的足浴包房（种类是开单即占用，房间照样是技师房）、休息大厅都列；轰趴房、棋牌房、没有房间的、别的板块的不列', () => {
    expect(waitableCategories(cats, rooms, []).map((c) => c.id)).toEqual([1, 2, 3]);
  });
  await step('有人排着的照列：房间停用、改了种类以后也看得到、取消得了', () => {
    expect(waitableCategories(cats, rooms, [{ targetCategoryId: 6 }, { targetCategoryId: null }]).map((c) => c.id)).toEqual([1, 2, 3, 6]);
  });
});

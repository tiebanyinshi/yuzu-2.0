// 1206-05 项目配可用房型与房间号、排队等房（店主 2026-12-06；docs/ROOM_WAITS.md）：秒级，不要数据库。
// 拦的是：没配的项目被限了房、配了房型的项目在别的房型里也列出来（推荐与服务端判断不一致）；
// 空出来的房间没按排队先后留（后排的先拿到、一间房留给两位、一位留两间）；后台整类勾的存成一间间（以后新加的房间不算）。

import { describe, expect, it } from 'vitest';
import { categoryIdOfKey, itemFitsRoom, itemRoomLimited, pickedRooms, planHolds, roomsFromPicked, waitText, type ItemRoomOptions } from '../src/shared/room-waits';

const SPA = 1;
const FOOT = 2;
const any = { roomCategoryIds: [], roomSpaceIds: [] };
const spaOnly = { roomCategoryIds: [SPA], roomSpaceIds: [] };
const room12 = { roomCategoryIds: [], roomSpaceIds: [12] };

describe('项目能不能在这间房做', () => {
  it('没配的哪间都能；配了房型的只在这一类；配了房间的只在这几间；两样都配取并集；没归到房型的房间只认单独勾的', () => {
    expect(itemRoomLimited(any)).toBe(false);
    expect(itemFitsRoom(any, { spaceId: 99, categoryId: null })).toBe(true);
    expect(itemFitsRoom(spaOnly, { spaceId: 10, categoryId: SPA })).toBe(true);
    expect(itemFitsRoom(spaOnly, { spaceId: 11, categoryId: FOOT })).toBe(false);
    expect(itemFitsRoom(spaOnly, { spaceId: 12, categoryId: null })).toBe(false);
    expect(itemFitsRoom(room12, { spaceId: 12, categoryId: null })).toBe(true);
    expect(itemFitsRoom(room12, { spaceId: 13, categoryId: SPA })).toBe(false);
    const both = { roomCategoryIds: [FOOT], roomSpaceIds: [10] };
    expect([10, 11, 13].map((spaceId) => itemFitsRoom(both, { spaceId, categoryId: spaceId === 11 ? FOOT : SPA }))).toEqual([true, true, false]);
  });

  it('看板上房型的键：c<编号> 是房型，「其他」与按业态的键不是', () => {
    expect([categoryIdOfKey('c7'), categoryIdOfKey('other'), categoryIdOfKey('t:SPA')]).toEqual([7, null, null]);
  });
});

describe('空出来的房间按排队先后留', () => {
  const free = [
    { spaceId: 10, categoryId: SPA },
    { spaceId: 11, categoryId: FOOT },
    { spaceId: 12, categoryId: null },
  ];

  it('排在前面的先挑、挑能做的第一间；一间房只留一位、一位只留一间；没有能做的就接着排', () => {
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

  it('排第一的没有能做的空房，不挡后面能做的', () => {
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

  it('排队那一行写手牌、项目、等了几分钟', () => {
    const at = Date.parse('2026-12-07T12:00:00Z');
    expect(waitText({ tagCode: 'H012', itemName: '足疗', createdAt: '2026-12-07T11:48:30Z' }, at)).toBe('H012 · 足疗 · 等了 11 分钟');
  });
});

describe('后台勾选：一类全勾的记整类，其余逐个记', () => {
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

  it('整类勾 → 存房型；只勾一间 → 存房间；「其他」全勾也只能逐间存；都不勾 = 不限', () => {
    expect(roomsFromPicked(new Set([10, 13, 11]), groups)).toEqual({ roomCategoryIds: [SPA, FOOT], roomSpaceIds: [] });
    expect(roomsFromPicked(new Set([10, 12]), groups)).toEqual({ roomCategoryIds: [], roomSpaceIds: [10, 12] });
    expect(roomsFromPicked(new Set(), groups)).toEqual(any);
  });

  it('打开时整类展开成每一间；存回去还是原样', () => {
    const saved = { roomCategoryIds: [SPA], roomSpaceIds: [12] };
    const picked = pickedRooms(saved, groups);
    expect([...picked].sort()).toEqual([10, 12, 13]);
    expect(roomsFromPicked(picked, groups)).toEqual(saved);
  });
});

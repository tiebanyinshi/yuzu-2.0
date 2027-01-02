// 1206-05 项目配可用房型与房间号、排队等房（店主 2026-12-06；docs/ROOM_WAITS.md）：秒级，不要数据库。
// 拦的是：没配的项目被限了房、配了房型的项目在别的房型里也列出来（推荐与服务端判断不一致）；
// 空出来的房间没按排队先后留（后排的先拿到、一间房留给两位、一位留两间）；后台整类勾的存成一间间（以后新加的房间不算）；
// 「排队等房」页漏了按小时收的足浴包房（kroom-9）、页面与票据把技师的资深档写成菜品的「优选」（kroom-6）；
// 没归到房型的房说成去「项目与房间」调（upgrade-4，那里没有这一列）——试营业前排查 2026-12-31。

import { readdirSync, readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { test } from './steps';
import { notFitText, waitableCategories } from '../src/client/features/frontline/roomDeskModel';
import { roomOpenDesignFields, roomWaitDesignFields, roomWaitHeldDesignFields } from '../src/client/features/print/printDesignFields';
import type { RoomCard } from '../src/shared/room-center';
import type { RoomOpenPrintRoom, RoomWaitPrintData } from '../src/shared/room-print';
import {
  categoryIdOfKey,
  heldText,
  heldTooLong,
  itemFitsRoom,
  itemNotFitText,
  itemRoomLimited,
  pickedRooms,
  planHolds,
  roomsFromPicked,
  waitText,
  type ItemRoomOptions,
} from '../src/shared/room-waits';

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
  await step('留好的房写已留几分钟（JD11）：没满一分钟写 0，设备钟偏早也不写负数；没留着房的不写；满 30 分钟算久了', () => {
    const at = Date.parse('2026-12-07T12:00:00Z');
    expect(heldText({ heldAt: '2026-12-07T11:48:30Z' }, at)).toBe('已留 11 分钟');
    expect(heldText({ heldAt: '2026-12-07T11:59:30Z' }, at)).toBe('已留 0 分钟');
    expect(heldText({ heldAt: '2026-12-07T12:00:30Z' }, at)).toBe('已留 0 分钟');
    expect(heldText({ heldAt: null }, at)).toBe('');
    expect([29, 30].map((m) => heldTooLong({ heldAt: new Date(at - m * 60_000).toISOString() }, at))).toEqual([false, true]);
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

test('技师项目的档次在排队等房页、开房单、排队与留房凭条上都叫「资深」，不叫菜品的「优选」', async ({ step }) => {
  const at = '2026-12-31T06:00:00.000Z';
  await step('自定义版式的开房单、排队凭条、到号通知单', () => {
    const wait: RoomWaitPrintData = {
      id: 1,
      waitNo: 'W1',
      status: 'waiting',
      position: 1,
      queueTotal: 1,
      visitId: 1,
      tagCode: 'A8060',
      guestName: null,
      memberGradeLabel: null,
      targetCategoryId: 15,
      targetCategoryName: '四人足浴包房',
      itemName: '伊索足浴',
      tier: 'premium',
      vip: false,
      priorityProtected: false,
      vipEnabled: true,
      createdAt: at,
      heldAt: at,
      waitedMinutes: 0,
      createdByName: '合成店员',
      heldRoom: { spaceId: 30, code: 'F301', name: 'F301', floor: '3', categoryName: '四人足浴包房' },
      serverTime: at,
    };
    const guest = {
      visitId: 1,
      tagCode: 'A8060',
      guestName: null,
      memberGradeLabel: null,
      kind: 'normal',
      note: '',
      sellerNo: '',
      sellerName: '',
      overnight: false,
      vip: false,
      priorityProtected: false,
    };
    const room = {
      spaceId: 30,
      code: 'F301',
      name: 'F301',
      floor: '3',
      categoryName: '四人足浴包房',
      businessType: '足浴',
      capacity: 4,
      docNo: 'D1',
      openedAt: at,
      sellerText: '合成店员',
      totalAmount: null,
      guests: [
        {
          ...guest,
          sessions: [{ id: 1, itemName: '伊索足浴', tier: 'premium', clocks: 1, callType: 'rotation', techNo: '811', techName: '', needsTagCheck: false, status: 'waiting', amount: null }],
          pending: null,
        },
        { ...guest, sessions: [], pending: { itemName: '伊索足浴', tier: 'premium', quantity: 1 } },
      ],
    } as unknown as RoomOpenPrintRoom;
    const opts = { storeName: '合成店', tz: 'Asia/Shanghai' };
    for (const paper of [roomWaitDesignFields(wait, opts), roomWaitHeldDesignFields({ ...wait, status: 'held' }, opts), roomOpenDesignFields(room, { ...opts, hidePrice: true })]) {
      const text = JSON.stringify(paper);
      expect(text).toContain('资深');
      expect(text).not.toContain('优选');
    }
  });
  await step('前台各工位的页面与内置版式的康美票据不直接用菜品那张档次表（要用 TECH_TIER_LABELS 或 tierLabelsOf）', () => {
    const files = [
      ...readdirSync('src/client/features/frontline').map((f) => `src/client/features/frontline/${f}`),
      ...readdirSync('src/client/features/print')
        .filter((f) => f.startsWith('Room') || f === 'printDesignFields.ts')
        .map((f) => `src/client/features/print/${f}`),
    ].filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((f) => readFileSync(f, 'utf8').includes('PRICE_TIER_LABELS'))).toEqual([]);
  });
});

test('没归到房型的房间一个项目都做不了：说先归进一个房型，不说去「项目与房间」调', async ({ step }) => {
  const foot = { name: '足部疗愈', category: '足疗', technicianRequired: true, roomCategoryIds: [], roomSpaceIds: [], roomGroupId: 5, roomGroup: '足疗', roomGroupVenueScope: 'room' as const };
  const none = { spaceId: 9, categoryId: null, itemCategories: [], itemCategoryIds: [] };
  await step('服务端那一句（带得出别的能做的房型也一样，先说这间房自己的事）', () => {
    for (const allowed of [undefined, ['足浴包房']]) {
      const text = itemNotFitText(foot, 'Z302', none, allowed);
      expect(text).toContain('Z302 还没归到房型');
      expect(text).toContain('归进一个房型');
      expect(text).not.toContain('项目与房间');
    }
  });
  await step('页面那一句同一套字；归了房型的、浴区项目、限定了房间的照旧', () => {
    const card = { code: 'Z302', name: null, categoryKey: 'other', businessType: '中医', itemCategories: [], itemCategoryIds: [] } as unknown as RoomCard;
    expect(notFitText(foot, card)).toBe(itemNotFitText(foot, 'Z302', none));
    expect(notFitText(foot, { ...card, categoryKey: 'c7' })).toContain('不做这一类');
    expect(itemNotFitText({ ...foot, roomGroupVenueScope: 'pool_bath' }, 'Z302', none)).toContain('只能在浴区做');
    expect(itemNotFitText({ ...foot, roomSpaceIds: [1] }, 'Z302', none)).toContain('只在配好的房型、房间里做');
  });
});

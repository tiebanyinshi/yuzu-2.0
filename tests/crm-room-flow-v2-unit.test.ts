// CRM 房态第二份文档（店主 2026-12-09《房态优化需求开发文档》，docs/CRM_ROOM_FLOW.md 第 13–16 节）页面的纯逻辑，不要数据库：
// 需求 4 卡片上的技师状态（待上钟 → 已上钟 N 分钟）、需求 8 人数只写几位、需求 1 / 5「项目安排」的选房、选项目（P03）。
import { describe, expect, it } from 'vitest';
import type { BoardTechnician } from '../src/shared/clockroom';
import type { RoomCard as Room, RoomGuestLookup, RoomSessionView } from '../src/shared/room-center';
import type { TechnicianRules } from '../src/shared/technicians';
import type { ServiceItem } from '../src/shared/types';
import { blankRow, filterRoomPicks, itemByText, itemGroups, NO_ROOM_FILTER, planArrange, roomByText, roomFacets, roomPicks, type ArrangeEnv } from '../src/client/features/frontline/roomArrangeModel';
import { doneTechNos, occupancyText, techStatusOf } from '../src/client/features/frontline/roomDeskCrm';
import { tabElsewhere } from '../src/client/features/frontline/roomDeskMerge';

const T0 = Date.parse('2026-12-09T10:00:00Z');
const MIN = 60_000;
const sess = (id: number, techNo: string, p: Partial<RoomSessionView> = {}) => ({ id, techNo, status: 'waiting', startedAt: null, plannedEnd: null, needsTagCheck: false, ...p }) as RoomSessionView;
const room = (...guests: RoomSessionView[][]) => ({ guests: guests.map((sessions) => ({ sessions })) }) as unknown as Room;

describe('需求 4 卡片上的技师状态', () => {
  it('派了没上「S401 待上钟」，上了钟「S401 已上钟 N 分钟」（按上钟时刻、往下取整），做完的不列', () => {
    const r = room(
      [sess(1, 'S401'), sess(2, 'S402', { status: 'serving', startedAt: new Date(T0 - 12.7 * MIN).toISOString(), plannedEnd: new Date(T0 + 78 * MIN).toISOString() })],
      [sess(3, 'S403', { status: 'done' })],
    );
    const list = techStatusOf(r, T0);
    expect(list.map((t) => t.text)).toEqual(['S401 待上钟', 'S402 已上钟 12 分钟']);
    expect(list.map((t) => t.left)).toEqual([null, 78]);
    // 时间往前走，已上钟的分钟数跟着走；超了计划下钟为负
    expect(techStatusOf(r, T0 + 90 * MIN)[1]).toMatchObject({ text: 'S402 已上钟 102 分钟', left: -12 });
  });

  it('要技师到房核对的标出来；钟都做完了只列做过的技师（同一位只写一次）', () => {
    expect(techStatusOf(room([sess(1, 'S401', { needsTagCheck: true })]), T0)[0]!.needsCheck).toBe(true);
    const done = room([sess(1, 'S401', { status: 'done' }), sess(2, 'S401', { status: 'done' })], [sess(3, 'S405', { status: 'done' })]);
    expect(techStatusOf(done, T0)).toEqual([]);
    expect(doneTechNos(done)).toEqual(['S401', 'S405']);
  });
});

describe('需求 8 人数只写几位', () => {
  it('在用的写「N 位」（不写几人房），空着的写几人间，没填的不写', () => {
    const r = (status: Room['status'], capacity: number | null, n: number) => ({ status, capacity, guests: Array.from({ length: n }, () => ({})) }) as unknown as Room;
    expect(occupancyText(r('in_use', 2, 1))).toBe('1 位');
    expect(occupancyText(r('in_use', null, 3))).toBe('3 位');
    expect(occupancyText(r('free', 2, 0))).toBe('2 人间');
    expect(occupancyText(r('free', null, 0))).toBeNull();
  });
});

describe('需求 1、5「项目安排」选房、选项目', () => {
  const cat = (code: string, name: string, sort: number) => ({ code, name, group: '', sort });
  const item = (id: number, name: string, p: Partial<ServiceItem> = {}) =>
    ({
      id,
      name,
      category: '按摩',
      active: true,
      technicianRequired: true,
      gender: null,
      catalogCode: `X${id}`,
      catalogCategory: cat('foot', '足疗', 1),
      durationMinutes: 60,
      prices: [{ tier: 'standard', price: 12800 }],
      roomCategoryIds: [],
      roomSpaceIds: [],
      ...p,
    }) as unknown as ServiceItem;
  const dual = item(2, '精油 SPA', {
    catalogCategory: cat('spa', 'SPA', 2),
    prices: [
      { tier: 'professional', price: 19800 },
      { tier: 'premium', price: 23800 },
    ],
  } as Partial<ServiceItem>);
  const foot = item(1, '足疗');
  const room = (code: string, p: Partial<Room> = {}) =>
    ({
      key: `s-${code}`,
      spaceId: Number(code.slice(1)),
      code,
      name: code,
      kind: 'service',
      businessType: 'SPA',
      categoryKey: 'spa',
      floor: '4 楼',
      department: 'kangmei',
      status: 'free',
      capacity: 2,
      guests: [],
      booking: null,
      ...p,
    }) as unknown as Room;
  const rooms = [
    room('S401'),
    room('S402', { status: 'in_use', guests: [{ tagCode: 'F088' }, { tagCode: 'F089' }] as Room['guests'] }),
    room('S403', { status: 'maintenance', maintenance: { reason: '空调坏了' } } as Partial<Room>),
    room('S501', {
      floor: '5 楼',
      categoryKey: 'foot',
      businessType: '足浴房',
      booking: { bookingNo: 'YY-7', startsAt: new Date(T0 + 30 * MIN).toISOString(), endsAt: new Date(T0 + 120 * MIN).toISOString() },
    } as Partial<Room>),
    room('S502', { floor: '5 楼', categoryKey: 'foot', businessType: '足浴房', status: 'dirty' }),
    room('H01', { kind: 'hall', businessType: '休息大厅', categoryKey: 'hall', floor: '' }),
  ];
  const env = { rooms, now: T0, capacityCheck: true, defaultMinutes: 60 };

  it('用不了的列出来、写原因：有人用的写手牌，维修、待清、预约撞上时段的各写一句', () => {
    const picks = roomPicks(env, foot, []);
    const why = Object.fromEntries(picks.map((p) => [p.room.code, p.why]));
    expect(why).toMatchObject({
      S401: null,
      S402: '该房间已被手牌 F088、F089 占用',
      S403: '维修中：空调坏了',
      S501: expect.stringContaining('已预订') as string,
      S502: '待清：打扫完成后才能用',
    });
    expect(why.S501).toContain('YY-7');
    // 预约在这一单做完以后才开始：不算撞上
    expect(roomPicks({ ...env, now: T0 - 120 * MIN }, foot, []).find((p) => p.room.code === 'S501')!.ok).toBe(true);
  });

  it('敲房号：完全一样的回车直接选，用不了的说原因；包含就列出来（房号一样的排前）；敲了字不看分类', () => {
    const picks = roomPicks(env, foot, []);
    expect(roomByText(picks, 's401', NO_ROOM_FILTER).pick!.room.code).toBe('S401');
    expect(roomByText(picks, 'S402', NO_ROOM_FILTER)).toEqual({ pick: null, why: 'S402：该房间已被手牌 F088、F089 占用' });
    expect(filterRoomPicks(picks, '50', { type: 'spa', floor: null }).map((p) => p.room.code)).toEqual(['S501', 'S502']);
    expect(roomByText(picks, 'S9', NO_ROOM_FILTER).why).toBe('没有对得上「S9」又能用的房间');
  });

  it('按分类：房型照房态页签的先后、区域照楼层（两层以上才列），各写能选几间 / 共几间', () => {
    const picks = roomPicks(env, foot, []);
    const f = roomFacets(picks, [
      { key: 'spa', name: 'SPA' },
      { key: 'foot', name: '足浴房' },
      { key: 'vip', name: '贵宾房' },
    ]);
    expect(f.types).toEqual([
      { key: 'spa', name: 'SPA', ok: 1, total: 3 },
      { key: 'foot', name: '足浴房', ok: 0, total: 2 },
    ]);
    expect(f.floors.map((x) => [x.key, x.ok, x.total])).toEqual([
      ['4 楼', 1, 3],
      ['5 楼', 0, 2],
    ]);
    expect(filterRoomPicks(picks, '', { type: 'foot', floor: null }).map((p) => p.room.code)).toEqual(['S501', 'S502']);
    expect(filterRoomPicks(picks, '', { type: null, floor: '4 楼' }).map((p) => p.room.code)).toEqual(['S401', 'S402', 'S403']);
  });

  it('选项目：按价目表的分类分组；敲名称、编号搜（敲了字不看分类）；回车取完全一样的，没有取第一个', () => {
    const items = [foot, dual, item(3, '足底按摩', { catalogCode: 'Z9' })];
    expect(itemGroups(items, '', null).map((g) => [g.name, g.items.map((i) => i.id)])).toEqual([
      ['足疗', [1, 3]],
      ['SPA', [2]],
    ]);
    expect(itemGroups(items, '', 'spa').map((g) => g.name)).toEqual(['SPA']);
    expect(itemGroups(items, 'z9', 'spa').flatMap((g) => g.items.map((i) => i.id))).toEqual([3]);
    expect(itemByText(items, '足疗', null)!.id).toBe(1);
    expect(itemByText(items, 'x2', null)!.id).toBe(2);
    expect(itemByText(items, '按摩', null)!.id).toBe(3);
    expect(itemByText(items, '没有的', null)).toBeNull();
  });

  it('双价项目选了资深价：按资深价计费、提交带档；过夜照选的提交，休息大厅的床位不过夜', () => {
    const tech = (id: number, grade: string) =>
      ({
        id,
        techNo: `0${id}`,
        name: `技师${id}`,
        active: true,
        listed: true,
        suspendedAt: null,
        state: 'on',
        busy: null,
        position: id,
        grade,
        skills: [],
        skillItems: [],
      }) as unknown as BoardTechnician;
    const guest = (n: number) => ({ visitId: n, tagCode: `F00${n}`, zone: 'female', guest: `客人${n}`, registeredIn: null }) as unknown as RoomGuestLookup;
    const e: ArrangeEnv = {
      items: [foot, dual],
      rooms,
      techs: [tech(1, 'premium'), tech(2, 'professional')],
      rules: { enabled: true, tierByGrade: false } as unknown as TechnicianRules,
      capacityCheck: true,
      designatedIdleOnly: true,
      defaultMinutes: 60,
      now: T0,
      pendingVisit: () => false,
    };
    const { plan, problems } = planArrange(
      [
        { ...blankRow('a'), tag: 'F001', guest: guest(1), itemId: 2, tier: 'premium', roomKey: 's-S401', overnight: true },
        { ...blankRow('b'), tag: 'F002', guest: guest(2), itemId: 1, roomKey: 's-H01', overnight: true },
      ],
      e,
    );
    expect(problems).toEqual([]);
    expect(plan.map((p) => [p.row, p.unit, p.sendTier, p.tech.id, p.overnight])).toEqual([
      [1, 23800, 'premium', 1, true],
      [2, 12800, 'standard', 2, false],
    ]);
  });
});

describe('需求 3 旧链接上的房型页签跟着房间去那一页', () => {
  const board = {
    categories: [
      { key: 'party', source: 'party' as const },
      { key: 'spa', source: 'service' as const },
      { key: 'mixed', source: 'party' as const },
    ],
    rooms: [
      { categoryKey: 'party', department: 'leisure' as const },
      { categoryKey: 'spa', department: 'kangmei' as const },
      { categoryKey: 'mixed', department: 'leisure' as const },
      { categoryKey: 'mixed', department: 'kangmei' as const },
    ],
  };
  const q = (s: string) => new URLSearchParams(s);
  it('页签的房间全在另一个部门：跳过去；这一页也有的、没写页签的、认不得的不跳', () => {
    expect(tabElsewhere(q('tab=party'), board, 'kangmei')).toBe('leisure');
    expect(tabElsewhere(q('tab=spa'), board, 'leisure')).toBe('kangmei');
    expect(tabElsewhere(q('tab=party'), board, 'leisure')).toBeNull();
    expect(tabElsewhere(q('tab=mixed'), board, 'kangmei')).toBeNull();
    expect(tabElsewhere(q('status=free'), board, 'kangmei')).toBeNull();
    expect(tabElsewhere(q('tab=nope'), board, 'kangmei')).toBeNull();
  });
});

// CRM 房态第二份文档（店主 2026-12-09《房态优化需求开发文档》，docs/CRM_ROOM_FLOW.md 第 13–16 节）页面的纯逻辑，不要数据库：
// 需求 4 卡片上的技师状态（待上钟 → 已上钟 N 分钟）、需求 8 人数只写几位、需求 1 / 5「项目安排」的选房、选项目（P03）；
// 店主 2026-12-10 房型按大类合页签、板块（docs/CRM_ROOM_FLOW.md 第 18 节）。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import type { BoardTechnician } from '../src/shared/clockroom';
import { categoryProblem, type RoomCard as Room, type RoomGuestLookup, type RoomSessionView } from '../src/shared/room-center';
import type { TechnicianRules } from '../src/shared/technicians';
import type { ServiceItem } from '../src/shared/types';
import { blankRow, filterRoomPicks, itemByText, itemGroups, NO_ROOM_FILTER, planArrange, roomByText, roomFacets, roomPicks, type ArrangeEnv } from '../src/client/features/frontline/roomArrangeModel';
import { capacityText, doneTechNos, lastEndedAt, occupancyText, showsHeadcount, techStatusOf } from '../src/client/features/frontline/roomDeskCrm';
import { hotelBlocks, orderVoidTitle, ROOM_COMMANDS, TECH_ONLY_KEYS } from '../src/client/features/frontline/roomDeskModel';
import { ALL_TABS, filtersFromUrl, groupTabs, resolveTab, tabElsewhere, tabKeys } from '../src/client/features/frontline/roomDeskMerge';
import { categoryDepartmentOf, DEFAULT_ROOM_CENTER_RULES, departmentOfModule, roomDepartmentOf } from '../src/shared/room-center-rules';

const T0 = Date.parse('2026-12-09T10:00:00Z');
const MIN = 60_000;
const sess = (id: number, techNo: string, p: Partial<RoomSessionView> = {}) => ({ id, techNo, status: 'waiting', startedAt: null, plannedEnd: null, needsTagCheck: false, ...p }) as RoomSessionView;
const room = (...guests: RoomSessionView[][]) => ({ guests: guests.map((sessions) => ({ sessions })) }) as unknown as Room;

test('需求 4 卡片上的技师状态', async ({ step }) => {
  await step('派了没上「S401 待上钟」，上了钟「S401 已上钟 N 分钟」（按上钟时刻、往下取整），做完的不列', () => {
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
  await step('要技师到房核对的标出来；钟都做完了只列做过的技师（同一位只写一次）', () => {
    expect(techStatusOf(room([sess(1, 'S401', { needsTagCheck: true })]), T0)[0]!.needsCheck).toBe(true);
    const done = room([sess(1, 'S401', { status: 'done' }), sess(2, 'S401', { status: 'done' })], [sess(3, 'S405', { status: 'done' })]);
    expect(techStatusOf(done, T0)).toEqual([]);
    expect(doneTechNos(done)).toEqual(['S401', 'S405']);
  });
  await step('第 3 批 3c：下得最晚的那一钟几点下的（卡片「未计费 · 已下钟 N 分」）；没下的不算，都没下为 null', () => {
    const at = (m: number) => new Date(T0 - m * MIN).toISOString();
    const r = room([sess(1, 'S401', { status: 'done', endedAt: at(40) }), sess(2, 'S402', { status: 'done', endedAt: at(5) })], [sess(3, 'S403', { status: 'done', endedAt: at(20) })]);
    expect(lastEndedAt(r)).toBe(at(5));
    expect(lastEndedAt(room([sess(4, 'S404', { status: 'serving', startedAt: at(10) })]))).toBeNull();
  });
});

test('需求 8 人数（店主 2026-12-11 改：在用的右下角写「1/2」）', async ({ step }) => {
  await step('在用的写「几位/几人间」，没填核定人数的写「N 位」；空着的不写（标题行写几人间）', () => {
    const r = (status: Room['status'], capacity: number | null, n: number) => ({ status, capacity, guests: Array.from({ length: n }, () => ({})) }) as unknown as Room;
    expect(occupancyText(r('in_use', 2, 1))).toBe('1/2');
    expect(occupancyText(r('in_use', null, 3))).toBe('3 位');
    expect(occupancyText(r('free', 2, 0))).toBeNull();
    expect(capacityText(r('free', 2, 0))).toBe('2 人间');
    expect(capacityText(r('in_use', 2, 1))).toBe('2 人间');
    expect(capacityText(r('free', null, 0))).toBeNull();
  });
  await step('休息大厅的床位、客房不写人数（店主 2026-12-12）：没有「几人间」「未设人数」，也没有「1/2」；轰趴房等大厅类照写', () => {
    const r = (kind: Room['kind'], businessType: string, status: Room['status'], capacity: number | null, n: number) =>
      ({ kind, businessType, status, capacity, guests: Array.from({ length: n }, () => ({})) }) as unknown as Room;
    expect(showsHeadcount(r('hall', '休息大厅', 'free', 1, 0))).toBe(false);
    expect(capacityText(r('hall', '休息大厅', 'free', 1, 0))).toBeNull();
    expect(occupancyText(r('hall', '休息大厅', 'in_use', 1, 1))).toBeNull();
    expect(showsHeadcount(r('hotel', '客房', 'free', 2, 0))).toBe(false);
    expect(capacityText(r('hotel', '客房', 'free', 2, 0))).toBeNull();
    expect(occupancyText(r('hotel', '客房', 'in_use', 2, 1))).toBeNull();
    expect(showsHeadcount(r('service', 'SPA', 'free', null, 0))).toBe(true);
    expect(capacityText(r('hall', '轰趴房', 'free', 5, 0))).toBe('5 人间');
    expect(occupancyText(r('service', 'SPA', 'in_use', 2, 1))).toBe('1/2');
  });
});

describe('客房暂时不安排项目（店主 2026-12-12）', () => {
  it('客房只认退房、标待清、维修、改房态、点单、消费明细这些键；加钟、加项目、换技师、上下钟、同房加人、候排、补单、撤房都不认；别的房照旧', () => {
    const hotel = { kind: 'hotel' } as Room;
    const spa = { kind: 'service' } as Room;
    for (const key of ['F6', 'F10', 'F11', 'ft', 'ch', 'xf', 'dy', 'dd', 'dj', 'cd', 'zx', 'ls', 'cx']) expect(hotelBlocks(hotel, key), key).toBe(false);
    for (const key of ['F2', 'F3', 'F4', 'hx', 'F5', 'F7', 'F8', 'F9', 'tx', 'qs', 'bd', 'cf', 'dt']) expect(hotelBlocks(hotel, key), key).toBe(true);
    for (const key of ['F2', 'F3', 'F8', 'bd']) expect(hotelBlocks(spa, key)).toBe(false);
    // 提成人 / 扩钟人已于 2026-12-19 下线，不再注册命令或技师键
    for (const cmd of ['tc', '提成', '提成人', '扩钟人']) expect(ROOM_COMMANDS[cmd]).toBeUndefined();
    expect(TECH_ONLY_KEYS.has('tc')).toBe(false);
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

  test('房型可用性、分类和项目价格', async ({ step }) => {
    await step('用不了的列出来、写原因：有人用的写手牌，待清、预约撞上时段的各写一句；维修的手动照常能选（店主 2026-12-18，第 70 节）', () => {
      const picks = roomPicks(env, foot, []);
      const why = Object.fromEntries(picks.map((p) => [p.room.code, p.why]));
      expect(why).toMatchObject({
        S401: null,
        S402: '该房间已被手牌 F088、F089 占用',
        S403: null,
        S501: expect.stringContaining('已预订') as string,
        S502: '待清：打扫完成后才能用',
      });
      expect(why.S501).toContain('YY-7');
      // 预约在这一单做完以后才开始：不算撞上
      expect(roomPicks({ ...env, now: T0 - 120 * MIN }, foot, []).find((p) => p.room.code === 'S501')!.ok).toBe(true);
    });
    await step('店主 2026-12-18（第 70 节）：占用的不能选（写占用原因）；维修期间客人走了还没清洁、查房的先收拾', () => {
      const fixing = { reason: '空调坏了', expectedAt: '', at: '', byName: '' };
      const more = [
        room('S404', { status: 'blocked', blocked: { reason: '留给老板的朋友', at: '', byName: '' } } as Partial<Room>),
        room('S405', { status: 'maintenance', maintenance: { ...fixing, pending: 'dirty' } } as Partial<Room>),
        room('S406', { status: 'maintenance', maintenance: { ...fixing, pending: 'inspect' } } as Partial<Room>),
      ];
      const why = Object.fromEntries(roomPicks({ ...env, rooms: [...rooms, ...more] }, foot, []).map((p) => [p.room.code, p.why]));
      expect(why.S404).toContain('占用中');
      expect(why.S404).toContain('留给老板的朋友');
      expect(why.S405).toContain('还没清洁');
      expect(why.S406).toContain('还没查房');
      expect(why.S403).toBeNull();
    });
    await step('敲房号：完全一样的回车直接选，用不了的说原因；包含就列出来（房号一样的排前）；敲了字不看分类', () => {
      const picks = roomPicks(env, foot, []);
      expect(roomByText(picks, 's401', NO_ROOM_FILTER).pick!.room.code).toBe('S401');
      expect(roomByText(picks, 'S402', NO_ROOM_FILTER)).toEqual({ pick: null, why: 'S402：该房间已被手牌 F088、F089 占用' });
      expect(filterRoomPicks(picks, '50', { type: 'spa', floor: null }).map((p) => p.room.code)).toEqual(['S501', 'S502']);
      expect(roomByText(picks, 'S9', NO_ROOM_FILTER).why).toBe('没有对得上「S9」又能用的房间');
    });
    await step('按分类：房型照房态页签的先后、区域照楼层（两层以上才列），各写能选几间 / 共几间', () => {
      const picks = roomPicks(env, foot, []);
      const f = roomFacets(picks, [
        { key: 'spa', name: 'SPA' },
        { key: 'foot', name: '足浴房' },
        { key: 'vip', name: '贵宾房' },
      ]);
      expect(f.types).toEqual([
        { key: 'spa', name: 'SPA', ok: 2, total: 3 },
        { key: 'foot', name: '足浴房', ok: 0, total: 2 },
      ]);
      expect(f.floors.map((x) => [x.key, x.ok, x.total])).toEqual([
        ['4 楼', 2, 3],
        ['5 楼', 0, 2],
      ]);
      expect(filterRoomPicks(picks, '', { type: 'foot', floor: null }).map((p) => p.room.code)).toEqual(['S501', 'S502']);
      expect(filterRoomPicks(picks, '', { type: null, floor: '4 楼' }).map((p) => p.room.code)).toEqual(['S401', 'S402', 'S403']);
    });
    await step('选项目：按价目表的分类分组；敲名称、编号搜（敲了字不看分类）；回车取完全一样的，没有取第一个', () => {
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
    await step('双价项目选了资深价：按资深价计费、提交带档；过夜照选的提交，休息大厅的床位不过夜', () => {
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
      expect(plan.map((p) => [p.row, p.unit, p.sendTier, p.tech?.id, p.overnight])).toEqual([
        [1, 23800, 'premium', 1, true],
        [2, 12800, 'standard', 2, false],
      ]);
    });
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

describe('店主 2026-12-10 房型按大类合页签', () => {
  const c = (key: string, name: string, group: string, total: number) => ({ key, name, group, source: 'service' as const, counts: { total } });
  const cats = [c('c1', '按摩房', '按摩房', 1), c('c2', '足浴房', '足浴房', 19), c('c3', '按摩中式房', '按摩房', 22), c('c4', '按摩泰式房', '按摩房', 8), c('c5', '情侣足浴房', '足浴房', 0)];
  test('房型页签合并与旧链接兼容', async ({ step }) => {
    await step('同一个大类合成一个页签（照第一个房型的先后），数量加起来；只有一个房型的大类就是那个房型', () => {
      const tabs = groupTabs(cats);
      expect(tabs.map((t) => [t.key, t.name, t.n, t.members.map((m) => m.key)])).toEqual([
        ['g:按摩房', '按摩房', 31, ['c1', 'c3', 'c4']],
        ['g:足浴房', '足浴房', 19, ['c2', 'c5']],
      ]);
      expect(groupTabs([c('c9', 'SPA 房', 'SPA 房', 6)])).toEqual([{ key: 'c9', name: 'SPA 房', n: 6, members: [] }]);
    });
    await step('页签管的房型：全部为 null，大类是里面的房型，房型是它自己；认不得的回到全部，只剩一个房型的大类换成那个房型', () => {
      expect(tabKeys(ALL_TABS, cats)).toBeNull();
      expect(tabKeys('g:按摩房', cats)).toEqual(['c1', 'c3', 'c4']);
      expect(tabKeys('c3', cats)).toEqual(['c3']);
      expect(resolveTab('g:按摩房', cats)).toBe('g:按摩房');
      expect(resolveTab('g:没有', cats)).toBe(ALL_TABS);
      expect(resolveTab('c99', cats)).toBe(ALL_TABS);
      expect(resolveTab('g:SPA 房', [c('c9', 'SPA 房', 'SPA 房', 6)])).toBe('c9');
      expect(filtersFromUrl(new URLSearchParams('tab=g%3A%E6%8C%89%E6%91%A9%E6%88%BF'), cats, []).tab).toBe('g:按摩房');
    });
    await step('旧链接上的大类页签：大类的房间全在另一个部门就跳过去', () => {
      const board = {
        categories: [
          { key: 'c1', source: 'party' as const, group: '轰趴' },
          { key: 'c2', source: 'party' as const, group: '轰趴' },
        ],
        rooms: [
          { categoryKey: 'c1', department: 'leisure' as const },
          { categoryKey: 'c2', department: 'leisure' as const },
        ],
      };
      expect(tabElsewhere(new URLSearchParams('tab=g:轰趴'), board, 'kangmei')).toBe('leisure');
      expect(tabElsewhere(new URLSearchParams('tab=g:轰趴'), board, 'leisure')).toBeNull();
      // 一间房都没有的房型：店主 2026-12-14 起哪一页都不出页签，不跳（原来看房型的板块）
      const empty = { categories: [{ key: 'c3', source: 'party' as const, department: 'leisure' as const }], rooms: [] };
      expect(tabElsewhere(new URLSearchParams('tab=c3'), empty, 'kangmei')).toBeNull();
      expect(tabElsewhere(new URLSearchParams('tab=c3'), empty, 'leisure')).toBeNull();
    });
  });
});

test('店主 2026-12-10 房型的板块', async ({ step }) => {
  const rules = DEFAULT_ROOM_CENTER_RULES;
  await step('「CRM模块」写两个板块名之一的才算单独设；空着、旧默认「房态中心」、别的字都按业态', () => {
    expect([departmentOfModule('康美养生'), departmentOfModule(' 休闲娱乐 '), departmentOfModule(''), departmentOfModule('房态中心'), departmentOfModule('客房部')]).toEqual([
      'kangmei',
      'leisure',
      null,
      null,
      null,
    ]);
  });
  await step('房间：房型单独设的板块压过业态与勾的房型；没设照旧', () => {
    expect(roomDepartmentOf(rules, { businessType: '派对房', categoryId: 1, categoryDepartment: 'kangmei' })).toBe('kangmei');
    expect(roomDepartmentOf(rules, { businessType: 'SPA', categoryId: 1, categoryDepartment: 'leisure' })).toBe('leisure');
    expect(roomDepartmentOf(rules, { businessType: '派对房', categoryId: 1, categoryDepartment: null })).toBe('leisure');
    expect(roomDepartmentOf(rules, { businessType: '娱乐室', categoryId: 1 })).toBe('kangmei');
  });
  await step('房型（空房型的页签放哪一页）：设了的照设的；勾过的、管的业态里有休闲娱乐清单里的归休闲娱乐（旧默认派对房管派对房、娱乐室）；没有的、没业态的归康美养生', () => {
    expect(categoryDepartmentOf(rules, { id: 1, businessTypes: ['宠物轰趴房'], department: null })).toBe('leisure');
    expect(categoryDepartmentOf(rules, { id: 1, businessTypes: ['派对房', '娱乐室'], department: null })).toBe('leisure');
    expect(categoryDepartmentOf(rules, { id: 1, businessTypes: ['娱乐室', '茶室'], department: null })).toBe('kangmei');
    expect(categoryDepartmentOf(rules, { id: 1, businessTypes: [], department: null })).toBe('kangmei');
    expect(categoryDepartmentOf(rules, { id: 1, businessTypes: ['宠物轰趴房'], department: 'kangmei' })).toBe('kangmei');
    expect(categoryDepartmentOf({ leisure: { ...rules.leisure, categoryIds: [7] } }, { id: 7, businessTypes: ['SPA'], department: null })).toBe('leisure');
  });
});

describe('店主 2026-12-10 后台改细分房型', () => {
  it('按房号直接管房间的房型（房型台账导入的）可以不选业态，别的照旧要选；选了业态照旧核对是哪一类', () => {
    expect(categoryProblem('service', [], true)).toBeNull();
    expect(categoryProblem('service', [])).toBe('请至少选一种业态');
    expect(categoryProblem('service', [], false)).toBe('请至少选一种业态');
    expect(categoryProblem('service', ['茶室'], true)).toContain('茶室');
    // 店主 2026-12-14：停用的不要求选业态（没有房间的房型直接停用）
    expect(categoryProblem('service', [], false, true)).toBeNull();
    expect(categoryProblem('service', ['茶室'], false, true)).toContain('茶室');
  });
});

describe('店主 2026-12-18 每一单下面的「退项目」（第 67 节，RF126）', () => {
  it('没上钟的写原因可以不写，上了钟的写要写原因；两种都写要哪两项权限、别人挂的要值班经理', () => {
    expect(orderVoidTitle('waiting')).toContain('还没上钟');
    expect(orderVoidTitle('waiting')).toContain('原因可以不写');
    expect(orderVoidTitle('waiting')).toContain('别人挂的账要值班经理及以上退');
    expect(orderVoidTitle('serving')).toContain('写原因');
    expect(orderVoidTitle('serving')).not.toContain('原因可以不写');
    expect(orderVoidTitle('serving')).toContain('上钟超过更正时限');
    for (const st of ['waiting', 'serving'] as const) {
      expect(orderVoidTitle(st)).toContain('房内项目操作');
      expect(orderVoidTitle(st)).toContain('「钟房派钟」和「前台挂账」');
    }
  });
});

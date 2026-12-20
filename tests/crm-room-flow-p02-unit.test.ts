// CRM 房态流程优化 P02–P04（店主 2026-12-08《CRM房态流程优化需求开发文档1》，docs/CRM_ROOM_FLOW.md）的纯逻辑，不要数据库：
// 需求 2 到点时刻（改分钟数只影响以后的）、需求 11 部门归属与旧配置补默认值、需求 6 预约冲突、需求 9 技师空不空、
// 需求 12「项目安排」逐行核对与轮钟排给谁（点钟的先、轮钟的后，与服务端同一个先后）。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import type { BoardTechnician } from '../src/shared/clockroom';
import type { RoomCard, RoomGuestLookup } from '../src/shared/room-center';
import { autoDirtyDue, normalizeRoomCenterRules, roomDepartmentOf } from '../src/shared/room-center-rules';
import type { TechnicianRules } from '../src/shared/technicians';
import type { ServiceItem } from '../src/shared/types';
import { blankRow, planArrange, roomPicks, techByText, techHits, type ArrangeEnv, type ArrangeRow } from '../src/client/features/frontline/roomArrangeModel';
import { bookingClash, notIdleText } from '../src/client/features/frontline/roomDeskCrm';

const MIN = 60_000;
const T0 = Date.parse('2026-12-08T06:00:00Z');

describe('需求 2 下钟后到点时刻', () => {
  const end = new Date(T0).toISOString();
  it('没记下的按现在的分钟数算；记下的（同一个下钟时刻）照记下的；下钟时刻变了重新算；0 或没下钟不算', () => {
    expect(autoDirtyDue(end, 20, { from: null, at: null })).toBe(new Date(T0 + 20 * MIN).toISOString());
    expect(autoDirtyDue(end, 5, { from: end, at: new Date(T0 + 20 * MIN).toISOString() })).toBe(new Date(T0 + 20 * MIN).toISOString());
    expect(autoDirtyDue(end, 5, { from: new Date(T0 - MIN).toISOString(), at: new Date(T0 + 19 * MIN).toISOString() })).toBe(new Date(T0 + 5 * MIN).toISOString());
    expect(autoDirtyDue(end, 0, { from: null, at: null })).toBeNull();
    expect(autoDirtyDue(null, 20, { from: null, at: null })).toBeNull();
  });
});

test('需求 11 部门归属', async ({ step }) => {
  // 第二份文档需求 3（店主 2026-12-09）改了归属：轰趴房（派对房、宠物轰趴房）、电竞房归休闲娱乐，娱乐室（棋牌房）归康美养生
  await step('旧的规则里没有这几项：补默认值（20 分钟、点钟只派空闲的、派对房 / 宠物轰趴房 / 电竞房归休闲娱乐）', () => {
    const r = normalizeRoomCenterRules({});
    expect(r.autoDirtyMinutes).toBe(20);
    expect(r.designatedIdleOnly).toBe(false);
    expect(r.leisure).toEqual({ categoryIds: [], businessTypes: ['派对房', '宠物轰趴房', '电竞房'], rev: 2 });
  });
  await step('第一份文档时存的清单（只写了另外加的业态）读出来补上派对房、宠物轰趴房；这一版存的照存的（能去掉派对房）', () => {
    expect(normalizeRoomCenterRules({ leisure: { categoryIds: [7], businessTypes: ['电竞房'] } }).leisure).toEqual({
      categoryIds: [7],
      businessTypes: ['派对房', '宠物轰趴房', '电竞房'],
      rev: 2,
    });
    expect(normalizeRoomCenterRules({ leisure: { categoryIds: [], businessTypes: ['电竞房'], rev: 2 } }).leisure.businessTypes).toEqual(['电竞房']);
  });
  await step('业态在清单里的、勾了房型的归休闲娱乐；娱乐室（也按使用单计时）、技师房、大厅归康美养生', () => {
    const rules = normalizeRoomCenterRules({ leisure: { categoryIds: [7], businessTypes: ['派对房', '宠物轰趴房', '电竞房'], rev: 2 } });
    expect(roomDepartmentOf(rules, { businessType: '派对房', categoryId: null })).toBe('leisure');
    expect(roomDepartmentOf(rules, { businessType: '宠物轰趴房', categoryId: null })).toBe('leisure');
    expect(roomDepartmentOf(rules, { businessType: '电竞房', categoryId: null })).toBe('leisure');
    expect(roomDepartmentOf(rules, { businessType: 'SPA', categoryId: 7 })).toBe('leisure');
    expect(roomDepartmentOf(rules, { businessType: '娱乐室', categoryId: null })).toBe('kangmei');
    expect(roomDepartmentOf(rules, { businessType: 'SPA', categoryId: 3 })).toBe('kangmei');
    expect(roomDepartmentOf(rules, { businessType: '休息大厅', categoryId: null })).toBe('kangmei');
  });
});

test('需求 6、9 页面上的先拦', async ({ step }) => {
  const booked = (startMin: number, endMin: number, kind: RoomCard['kind'] = 'service') =>
    ({ kind, booking: { bookingNo: 'YY-1', startsAt: new Date(T0 + startMin * MIN).toISOString(), endsAt: new Date(T0 + endMin * MIN).toISOString() } }) as unknown as RoomCard;
  await step('预约和 [现在, 现在 + 时长) 重叠才算；大厅不查', () => {
    expect(bookingClash(booked(30, 180), T0, 90)).toBe(true);
    expect(bookingClash(booked(120, 240), T0, 90)).toBe(false);
    expect(bookingClash(booked(-60, 10), T0, 90)).toBe(true);
    expect(bookingClash(booked(30, 180, 'hall'), T0, 90)).toBe(false);
  });
  await step('技师空不空：停牌、暂离、没上牌、在钟上、派了没上的各写一句；空闲的为 null', () => {
    const t = (p: Partial<BoardTechnician>) => ({ suspendedAt: null, state: 'on', busy: null, ...p }) as unknown as BoardTechnician;
    expect(notIdleText(t({}))).toBeNull();
    expect(notIdleText(t({ suspendedAt: '2026-12-08T00:00:00Z' }))).toBe('停牌中');
    expect(notIdleText(t({ state: 'rest' }))).toBe('暂离');
    expect(notIdleText(t({ state: 'off' }))).toBe('还没上牌');
    expect(notIdleText(t({ busy: { status: 'serving' } as BoardTechnician['busy'] }))).toBe('在钟上');
    expect(notIdleText(t({ busy: { status: 'waiting' } as BoardTechnician['busy'] }))).toBe('派了钟还没上');
  });
});

test('需求 12「项目安排」逐行核对与轮钟', async ({ step }) => {
  const item = {
    id: 1,
    name: '足疗',
    category: '足疗',
    active: true,
    technicianRequired: true,
    gender: null,
    catalogCategory: null,
    durationMinutes: 90,
    prices: [{ tier: 'standard', price: 19800 }],
    roomCategoryIds: [],
    roomSpaceIds: [],
  } as unknown as ServiceItem;
  const room = (code: string, capacity: number | null, p: Partial<RoomCard> = {}) =>
    ({
      key: `s-${code}`,
      spaceId: Number(code.slice(1)),
      code,
      name: null,
      kind: 'service',
      businessType: 'SPA',
      categoryKey: 't:SPA',
      department: 'kangmei',
      status: 'free',
      capacity,
      guests: [],
      booking: null,
      ...p,
    }) as unknown as RoomCard;
  const tech = (id: number, position: number, p: Partial<BoardTechnician> = {}) =>
    ({
      id,
      techNo: String(id).padStart(2, '0'),
      name: `技师${id}`,
      active: true,
      listed: true,
      suspendedAt: null,
      state: 'on',
      busy: null,
      position,
      grade: 'professional',
      skills: [],
      skillItems: [],
      ...p,
    }) as unknown as BoardTechnician;
  const guest = (n: number) => ({ visitId: n, tagCode: `F00${n}`, zone: 'female', guest: `女宾散客${n}`, registeredIn: null }) as unknown as RoomGuestLookup;
  const env = (p: Partial<ArrangeEnv> = {}): ArrangeEnv => ({
    items: [item],
    rooms: [room('S401', 2), room('S403', 1), room('S404', null, { status: 'in_use' }), room('E1', 4, { department: 'leisure' })],
    techs: [tech(1, 3), tech(2, 1), tech(3, 2), tech(4, 4, { busy: { status: 'serving' } as BoardTechnician['busy'] })],
    rules: { enabled: true, tierByGrade: false } as unknown as TechnicianRules,
    capacityCheck: true,
    designatedIdleOnly: true,
    defaultMinutes: 60,
    now: T0,
    pendingVisit: () => false,
    ...p,
  });
  const row = (n: number, roomKey: string | null, techId: number | null = null, p: Partial<ArrangeRow> = {}): ArrangeRow => ({
    ...blankRow(`r${n}`),
    tag: `F00${n}`,
    guest: guest(n),
    itemId: 1,
    roomKey,
    techId,
    ...p,
  });

  // 第二份文档 P03（店主 2026-12-09）：选房从下拉改成列表，用不了的也列出来（置灰、写原因），不再藏起来
  await step('选房列表：康美部的技师房都列，能选的是空房、这一批同房还有位置的；在用的写原因，休闲娱乐的不列', () => {
    expect(roomPicks(env(), item, []).map((p) => [p.room.code, p.ok])).toEqual([
      ['S401', true],
      ['S403', true],
      ['S404', false],
    ]);
    expect(roomPicks(env(), item, ['s-S401']).find((p) => p.room.code === 'S401')).toMatchObject({ ok: true, mates: 1 });
    expect(roomPicks(env(), item, ['s-S403']).find((p) => p.room.code === 'S403')).toMatchObject({ ok: false, why: '已满：核定 1 人，这一批已经排了 1 位' });
  });
  await step('轮钟按排位派给空闲的；点了名的先拿走，轮钟跳过他；在钟上的不派', () => {
    const { plan, problems } = planArrange([row(1, 's-S401'), row(2, 's-S401', 2), row(3, 's-S403')], env());
    expect(problems).toEqual([]);
    expect(plan.map((p) => [p.row, p.tech?.id, p.callType, p.unit])).toEqual([
      [1, 3, 'rotation', 19800],
      [2, 2, 'designated', 19800],
      [3, 1, 'rotation', 19800],
    ]);
  });
  await step('逐行写出问题：没刷手牌、同一位客人两行、超了核定人数、点的技师在钟上、同一位技师点两次；空行不算', () => {
    const rows = [row(1, 's-S403'), row(2, 's-S403'), row(3, 's-S401', 4), { ...row(4, 's-S401'), guest: guest(1) }, blankRow('empty'), { ...blankRow('r6'), tag: 'F009', roomKey: 's-S401' }];
    const { plan, problems } = planArrange(rows, env());
    expect(plan).toEqual([]);
    expect(problems.map((p) => p.row)).toEqual([2, 3, 4, 6]);
    expect(problems[0]!.text).toContain('已达房间人数上限');
    expect(problems[1]!.text).toContain('在钟上');
    expect(problems[2]!.text).toContain('和第 1 位是同一位客人');
    expect(problems[3]!.text).toContain('按回车查');
    const twice = planArrange([row(1, 's-S401', 2), row(2, 's-S401', 2)], env()).problems;
    expect(twice).toEqual([{ row: 2, text: expect.stringContaining('已经在第 1 位点了') }]);
  });
  await step('不是空房、有预约冲突、客人还登记在别处、上一笔挂账待确认的拦下；一行都没填的说一句', () => {
    const bookedRoom = room('S402', 2, { booking: { bookingNo: 'YY-9', startsAt: new Date(T0 + 30 * MIN).toISOString(), endsAt: new Date(T0 + 120 * MIN).toISOString() } as RoomCard['booking'] });
    const e = env({ rooms: [...env().rooms, bookedRoom], pendingVisit: (v) => v === 3 });
    const { problems } = planArrange([row(1, 's-S404'), row(2, 's-S402'), row(3, 's-S401'), { ...row(4, 's-S401'), guest: { ...guest(4), registeredIn: 'S9 · 别的房' } }], e);
    expect(problems.map((p) => p.row)).toEqual([1, 2, 3, 4]);
    expect(problems[0]!.text).toMatch(/^S404 现在不是空房/);
    expect(problems[1]!.text).toMatch(/^S402 今天有预约（YY-9/);
    expect(problems[2]!.text).toMatch(/^手牌 F003 上一笔挂账/);
    expect(problems[3]!.text).toMatch(/^手牌 F004 的客人还登记在 S9/);
    expect(planArrange([blankRow('a')], env()).problems).toEqual([{ row: 1, text: expect.stringContaining('至少填一位') }]);
  });

  // 店主 2026-12-10：轮钟没人空的不拦，那一位先开房候排（不带技师、钟房补排）；有空闲的照排位派
  await step('轮钟的人不够：多出来的那一位先开房候排，不报错', () => {
    const e = env({ techs: [tech(1, 1)] });
    const { plan, problems } = planArrange([row(1, 's-S401'), row(2, 's-S401')], e);
    expect(problems).toEqual([]);
    expect(plan.map((p) => [p.row, p.tech?.id ?? null, p.callType, p.awaitTech])).toEqual([
      [1, 1, 'rotation', false],
      [2, null, 'rotation', true],
    ]);
  });
  await step('点钟敲工号：08、#8、J8 都是 08 号，名字也认；技师框里敲了字没选定的拦下，不悄悄按轮排', () => {
    const techs = [tech(1, 1), tech(8, 2), tech(18, 3)].map((t) => ({ ...t, techNo: String(t.id).padStart(2, '0'), name: `技师${t.id}` }) as BoardTechnician);
    for (const q of ['08', '8', '#8', '＃08', 'J8', 'j08', '技师8']) expect(techByText(techs, q)?.id, q).toBe(8);
    expect(techByText(techs, '9')).toBeNull();
    expect(techByText(techs, '')).toBeNull();
    expect(techHits(techs, '1').map((t) => t.id)).toEqual([1, 18]);
    expect(techHits(techs, '技师1').map((t) => t.id)).toEqual([1, 18]);
    const { problems } = planArrange([row(1, 's-S401', null, { techText: '99' })], env());
    expect(problems).toEqual([{ row: 1, text: expect.stringContaining('技师「99」还没选定') }]);
  });
});

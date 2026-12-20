// 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 43 节）：选房可以点「自动排房」，按人数和空闲房间排；「项目安排」整批也能自动排房。
// 这里核对「项目安排」的排法（autoArrange）：一起来的几位尽量排进一间放得下的最小空房，放不下的先占能放最多的；
// 这一批已经排了人、还有空位的先坐满；跳过有人在用、维修、待清、预约撞上、留给排队别人的、后台「不加入自动排房」的；没填核定人数的按一位排。不要数据库。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import type { BoardTechnician } from '../src/shared/clockroom';
import type { RoomCard, RoomGuestLookup } from '../src/shared/room-center';
import type { RoomWaitView } from '../src/shared/room-waits';
import type { TechnicianRules } from '../src/shared/technicians';
import type { ServiceItem } from '../src/shared/types';
import { autoArrange, autoSeats, blankRow, planArrange, type ArrangeEnv, type ArrangeRow } from '../src/client/features/frontline/roomArrangeModel';

const T0 = Date.parse('2026-12-12T06:00:00Z');
const MIN = 60_000;

const mkItem = (id: number, name: string, roomSpaceIds: number[] = []) =>
  ({
    id,
    name,
    category: '足疗',
    active: true,
    technicianRequired: true,
    gender: null,
    catalogCategory: null,
    durationMinutes: 90,
    prices: [{ tier: 'standard', price: 19800 }],
    roomCategoryIds: [],
    roomSpaceIds,
  }) as unknown as ServiceItem;
const FOOT = mkItem(1, '足疗');
const room = (code: string, capacity: number | null, p: Partial<RoomCard> = {}) =>
  ({
    key: `s-${code}`,
    spaceId: Number(code.replace(/\D/g, '')),
    code,
    name: code,
    kind: 'service',
    businessType: '投影足浴',
    categoryKey: 'foot',
    floor: '3 楼',
    department: 'kangmei',
    status: 'free',
    capacity,
    guests: [],
    booking: null,
    ...p,
  }) as unknown as RoomCard;

const guest = (n: number) => ({ visitId: n, tagCode: `B900${n}`, zone: 'female', guest: `女宾散客${n}`, registeredIn: null }) as unknown as RoomGuestLookup;
/** 第 n 位：刷了手牌、选了足疗，还没选房间 */
const row = (n: number, p: Partial<ArrangeRow> = {}): ArrangeRow => ({ ...blankRow(`r${n}`), tag: `B900${n}`, guest: guest(n), itemId: FOOT.id, ...p });
const env = (rooms: RoomCard[], p: Partial<ArrangeEnv> = {}) => ({ items: [FOOT], rooms, now: T0, capacityCheck: true, defaultMinutes: 60, ...p });
const NONE = { excluded: new Set<number>() };
/** 每一位排进了哪一间（房号），没排上的不列 */
const codes = (rows: ArrangeRow[], got: ReturnType<typeof autoArrange>) => rows.map((r) => got.seats.get(r.id)?.room.code ?? null);

describe('自动排房：按人数挑空房', () => {
  const R1 = room('F101', 1);
  const R2 = room('F102', 2);
  const R3 = room('F103', 3);
  const R4 = room('F104', 4);

  test('按人数匹配、拆分与停用容量规则', async ({ step }) => {
    await step('三位一起来：排进刚好三人的那间（不占四人间），写为什么', () => {
      const rows = [row(1), row(2), row(3)];
      const got = autoArrange(rows, env([R4, R3, R2, R1]), NONE);
      expect(codes(rows, got)).toEqual(['F103', 'F103', 'F103']);
      expect(got.seats.get('r1')!.reason).toBe('3 人间，刚好 3 位 · 第 1、2、3 位排在一起');
      expect(got.misses).toEqual([]);
      expect(got.targets).toBe(3);
    });
    await step('两位、没有两人间：挑放得下的最小的（三人间）；一位：挑一人间', () => {
      const two = [row(1), row(2)];
      const got = autoArrange(two, env([R4, R3, R1]), NONE);
      expect(codes(two, got)).toEqual(['F103', 'F103']);
      expect(got.seats.get('r1')!.reason).toBe('3 人间，够 2 位里最小的 · 第 1、2 位排在一起');
      const one = [row(1)];
      expect(autoArrange(one, env([R4, R3, R2, R1]), NONE).seats.get('r1')).toEqual({ room: R1, reason: '1 人间，刚好 1 位', confirm: false });
    });
    await step('五位、最大四人间：先占四人间排四位，剩下一位再挑', () => {
      const rows = [1, 2, 3, 4, 5].map((n) => row(n));
      const got = autoArrange(rows, env([R1, R2, R4]), NONE);
      expect(codes(rows, got)).toEqual(['F104', 'F104', 'F104', 'F104', 'F101']);
      expect(got.seats.get('r1')!.reason).toBe('4 人间：5 位一间放不下，第 1、2、3、4 位先排这间');
      expect(got.seats.get('r5')!.reason).toBe('1 人间，刚好 1 位');
    });
    await step('后台关了「按核定人数拦」也不超员；没填核定人数的按一位排，一样大的先挑填了核定人数的', () => {
      const rows = [row(1), row(2)];
      expect(codes(rows, autoArrange(rows, env([R1, room('F105', 1)], { capacityCheck: false }), NONE)).sort()).toEqual(['F101', 'F105']);
      const X = room('F099', null);
      expect(autoSeats(X)).toBe(1);
      const one = [row(1)];
      expect(autoArrange(one, env([X, R1]), NONE).seats.get('r1')!.room.code).toBe('F101');
      expect(autoArrange(one, env([X]), NONE).seats.get('r1')).toMatchObject({ confirm: true, reason: expect.stringContaining('未填核定人数') });
      // 休息大厅的床位一位
      const bed = room('L201', 4, { kind: 'hall', businessType: '休息大厅', categoryKey: 'hall' });
      expect(codes(rows, autoArrange(rows, env([bed]), NONE))).toEqual(['L201', null]);
    });
  });
});

test('自动排房：已经排的、用不了的', async ({ step }) => {
  await step('这一批已经有人选了的房间还有空位：先坐满它（一起来的排在一起），手选的不动', () => {
    const R3 = room('F103', 3);
    const rows = [row(1, { roomKey: R3.key }), row(2), row(3), row(4)];
    const got = autoArrange(rows, env([room('F101', 1), R3, room('F102', 2)]), NONE);
    expect(codes(rows, got)).toEqual([null, 'F103', 'F103', 'F101']);
    expect(got.seats.get('r2')!.reason).toBe('和第 1 位同房 · 3 人间');
    expect(got.seats.get('r3')!.reason).toBe('和第 1、2 位同房 · 3 人间');
    expect(got.targets).toBe(3);
  });
  await step('有人在用（多人间也不自动同房加人）、维修（手动照常派，店主 2026-12-18）、占用、待清、预约撞上、后台「不加入自动排房」的都跳过', () => {
    const rows = [row(1)];
    const busy = room('F201', 4, { status: 'in_use', guests: [{ tagCode: 'B8186' }] as RoomCard['guests'] });
    const fix = room('F202', 1, { status: 'maintenance' });
    const dirty = room('F203', 1, { status: 'dirty' });
    const booked = room('F204', 1, {
      status: 'booked',
      booking: { bookingNo: 'YD1', startsAt: new Date(T0 + 30 * MIN).toISOString(), endsAt: new Date(T0 + 90 * MIN).toISOString() } as RoomCard['booking'],
    });
    const off = room('F205', 1);
    const held = room('F207', 1, { status: 'blocked', blocked: { reason: '合成：留给老板的朋友', at: '', byName: '' } });
    const ok = room('F206', 2);
    const got = autoArrange(rows, env([busy, fix, dirty, booked, off, held, ok]), { excluded: new Set([off.spaceId!]) });
    expect(got.seats.get('r1')!.room.code).toBe('F206');
    // 都用不了：写为什么
    const none = autoArrange(rows, env([busy, fix, held, off]), { excluded: new Set([off.spaceId!]) });
    expect(none.seats.size).toBe(0);
    expect(none.misses).toEqual([{ row: 1, text: '没有能做「足疗」的空房（不加入自动排房的、留给排队等房的不算）' }]);
  });
  await step('留给排队等房的：留给别人的不排，留给这一位的先给他', () => {
    const A = room('F301', 2);
    const B = room('F302', 2);
    const wait = (visitId: number, spaceId: number) => ({ visitId, tagCode: `B900${visitId}`, status: 'held', heldSpaceId: spaceId }) as unknown as RoomWaitView;
    const rows = [row(1), row(2)];
    // F301 留给了别人（第 9 位客人）：两位一起排进 F302
    expect(codes(rows, autoArrange(rows, env([A, B]), { ...NONE, waits: [wait(9, A.spaceId!)] }))).toEqual(['F302', 'F302']);
    // F302 留给了第 2 位（这一批里的）：他先进 F302，一起来的第 1 位跟他同房
    const got = autoArrange(rows, env([A, B]), { ...NONE, waits: [wait(2, B.spaceId!)] });
    expect(codes(rows, got)).toEqual(['F302', 'F302']);
    expect(got.seats.get('r2')!.reason).toBe('留给这位客人（排队等到的）');
    expect(got.seats.get('r1')!.reason).toBe('和第 2 位同房 · 2 人间');
  });
  await step('项目只在某几间做：按每一位的项目挑，做不了的分开排；排不下的写原因', () => {
    const A = room('F401', 2);
    const B = room('M402', 2, { businessType: '按摩' });
    const MASSAGE = mkItem(2, '泰式按摩', [B.spaceId!]);
    const rows = [row(1), row(2, { itemId: MASSAGE.id }), row(3, { itemId: MASSAGE.id }), row(4, { itemId: MASSAGE.id })];
    const got = autoArrange(rows, { ...env([A, B]), items: [FOOT, MASSAGE] }, NONE);
    expect(codes(rows, got)).toEqual(['F401', 'M402', 'M402', null]);
    expect(got.misses).toEqual([{ row: 4, text: '能用的空房这一批都排满了：手动选一间，或少排一位' }]);
  });
  await step('空列不排；include 的那一列（选房弹窗里点的）没刷手牌也排；都选了房间的 targets 为 0', () => {
    const rows = [row(1), blankRow('r2'), blankRow('r3')];
    const rooms = [room('F101', 1), room('F102', 2)];
    expect(autoArrange(rows, env(rooms), NONE).targets).toBe(1);
    const got = autoArrange(rows, env(rooms), { ...NONE, include: 'r3' });
    expect(codes(rows, got)).toEqual(['F102', null, 'F102']);
    expect(autoArrange([row(1, { roomKey: 's-F101' })], env(rooms), NONE).targets).toBe(0);
  });
});

describe('自动排的房间出单带 autoRoom', () => {
  const tech = (id: number) =>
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
      grade: 'professional',
      skills: [],
      skillItems: [],
    }) as unknown as BoardTechnician;
  it('autoRoom 跟着这一位提交；手选的不带', () => {
    const R = room('F102', 2);
    const arrangeEnv: ArrangeEnv = {
      ...env([R]),
      techs: [tech(1), tech(2)],
      rules: { enabled: true, tierByGrade: false } as unknown as TechnicianRules,
      designatedIdleOnly: true,
      pendingVisit: () => false,
    };
    const { plan, problems } = planArrange([row(1, { roomKey: R.key, autoRoom: true }), row(2, { roomKey: R.key })], arrangeEnv);
    expect(problems).toEqual([]);
    expect(plan.map((p) => p.autoRoom)).toEqual([true, false]);
    const alone = row(1, { roomKey: R.key, autoRoom: true });
    expect(planArrange([alone], arrangeEnv).problems[0]?.text).toContain('现在只有一位');
    expect(planArrange([{ ...alone, soloConfirmed: 2 }], arrangeEnv).problems).toEqual([]);
    expect(planArrange([{ ...alone, soloConfirmed: 3 }], arrangeEnv).problems[0]?.text).toContain('现在只有一位');
  });
});

describe('康美按价目板块和实际空位匹配', () => {
  const spa = { ...FOOT, category: '旧分类', name: '合成精油', catalogCategory: { code: 'massage.02', name: 'SPA', group: '按摩及助浴价格', sort: 2 } };
  const local = { ...spa, id: 2, catalogCategory: { ...spa.catalogCategory, code: 'massage.06', name: '大堂按摩' } };
  const r = (n: number, capacity: number | null, type = 'SPA', p: Partial<RoomCard> = {}) => room('K' + n, capacity, { businessType: type, categoryKey: 'c' + n, ...p });
  const rows = [row(1), row(2), row(3, { itemId: 2 })];
  const match = (rooms: RoomCard[], count = 1, seed = 0) => autoArrange(rows.slice(0, count), env(rooms, { items: [spa, local] }), { ...NONE, seed });
  it('单人优先已知单人间，房号不会锁死；抽签对同一份候选稳定', () => {
    const candidates = [r(1, 1, '按摩'), r(2, 1), r(3, 2), r(4, 1), r(5, null), r(6, 1, 'SPA', { status: 'inspect' })];
    const picked = new Set<string>();
    for (let k = 0; k < 100; k++) {
      const seat = match(candidates, 1, k / 100).seats.get('r1')!;
      expect(seat.confirm).toBe(false);
      expect(match(candidates, 1, k / 100).seats.get('r1')).toEqual(seat);
      picked.add(seat.room.code);
    }
    expect(picked).toEqual(new Set(['K2', 'K4']));
  });
  it('只剩双人或未填容量要确认，不能把不合适的单人按摩房当备选', () => {
    const result = match([r(1, 1, '按摩'), r(2, 2), r(3, 3)]);
    expect(result.seats.get('r1')).toMatchObject({ confirm: true, room: { code: 'K2' }, reason: expect.stringContaining('没有合适的单人间') });
    expect(match([r(2, null)]).seats.get('r1')?.confirm).toBe(true);
    expect(match([r(1, 1, '按摩')]).seats.size).toBe(0);
  });
  it('两位 SPA、一位局部只取共同可用的三人间，排除大房、轰趴房和客房', () => {
    const choices = [r(1, 3, '按摩'), r(2, 4), r(3, 3), r(4, 3, '轰趴房', { kind: 'party', department: 'leisure' }), r(5, 3, '客房', { kind: 'hotel' }), r(6, 1)];
    expect(codes(rows, match(choices, 3))).toEqual(['K3', 'K3', 'K3']);
    const split = match([r(1, 1, '按摩'), r(2, 2)], 3);
    expect(codes(rows, split)).toEqual(['K2', 'K2', 'K1']);
    expect([...split.seats.values()].every((s) => !s.confirm)).toBe(true);
  });
  it('板块、手勾房型、单项白名单取交集；单人间优先于首选多人间', () => {
    const rooms = [r(1, 1, '按摩'), r(2, 2), r(3, 1)];
    const scope = () => ({ keys: new Set(['c1', 'c2', 'c3']), prefer: new Set(['c2']), confirm: true, names: '全部', preferNames: '首选' });
    const choice = autoArrange([row(1)], env(rooms, { items: [spa] }), { ...NONE, scope });
    expect(choice.seats.get('r1')).toMatchObject({ room: { code: 'K3' }, confirm: true });
    expect(autoArrange([row(1)], env(rooms, { items: [{ ...spa, roomSpaceIds: [1] }] }), { ...NONE, scope }).seats.size).toBe(0);
    expect(autoArrange([row(1)], env(rooms, { items: [] }), NONE).seats.size).toBe(0);
  });
});

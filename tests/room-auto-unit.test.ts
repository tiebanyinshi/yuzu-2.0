// 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 43 节）：选房可以点「自动排房」，按人数和空闲房间排；「项目安排」整批也能自动排房。
// 这里核对「项目安排」的排法（autoArrange）：一起来的几位尽量排进一间放得下的最小空房，放不下的先占能放最多的；
// 这一批已经排了人、还有空位的先坐满；跳过有人在用、维修、待清、预约撞上、留给排队别人的、后台「不加入自动排房」的；没填核定人数的按一位排。不要数据库。
import { describe, expect, it } from 'vitest';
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

  it('三位一起来：排进刚好三人的那间（不占四人间），写为什么', () => {
    const rows = [row(1), row(2), row(3)];
    const got = autoArrange(rows, env([R4, R3, R2, R1]), NONE);
    expect(codes(rows, got)).toEqual(['F103', 'F103', 'F103']);
    expect(got.seats.get('r1')!.reason).toBe('3 人间，刚好 3 位 · 第 1、2、3 位排在一起');
    expect(got.misses).toEqual([]);
    expect(got.targets).toBe(3);
  });

  it('两位、没有两人间：挑放得下的最小的（三人间）；一位：挑一人间', () => {
    const two = [row(1), row(2)];
    const got = autoArrange(two, env([R4, R3, R1]), NONE);
    expect(codes(two, got)).toEqual(['F103', 'F103']);
    expect(got.seats.get('r1')!.reason).toBe('3 人间，够 2 位里最小的 · 第 1、2 位排在一起');
    const one = [row(1)];
    expect(autoArrange(one, env([R4, R3, R2, R1]), NONE).seats.get('r1')).toEqual({ room: R1, reason: '1 人间，刚好 1 位' });
  });

  it('五位、最大四人间：先占四人间排四位，剩下一位再挑', () => {
    const rows = [1, 2, 3, 4, 5].map((n) => row(n));
    const got = autoArrange(rows, env([R1, R2, R4]), NONE);
    expect(codes(rows, got)).toEqual(['F104', 'F104', 'F104', 'F104', 'F101']);
    expect(got.seats.get('r1')!.reason).toBe('4 人间：5 位一间放不下，第 1、2、3、4 位先排这间');
    expect(got.seats.get('r5')!.reason).toBe('1 人间，刚好 1 位');
  });

  it('后台关了「按核定人数拦」也不超员；没填核定人数的按一位排，一样大的先挑填了核定人数的', () => {
    const rows = [row(1), row(2)];
    expect(codes(rows, autoArrange(rows, env([R1, room('F105', 1)], { capacityCheck: false }), NONE))).toEqual(['F101', 'F105']);
    const X = room('F099', null);
    expect(autoSeats(X)).toBe(1);
    const one = [row(1)];
    expect(autoArrange(one, env([X, R1]), NONE).seats.get('r1')!.room.code).toBe('F101');
    expect(autoArrange(one, env([X]), NONE).seats.get('r1')!.reason).toBe('没填核定人数，按一位排');
    // 休息大厅的床位一位
    const bed = room('L201', 4, { kind: 'hall', businessType: '休息大厅', categoryKey: 'hall' });
    expect(codes(rows, autoArrange(rows, env([bed]), NONE))).toEqual(['L201', null]);
  });
});

describe('自动排房：已经排的、用不了的', () => {
  it('这一批已经有人选了的房间还有空位：先坐满它（一起来的排在一起），手选的不动', () => {
    const R3 = room('F103', 3);
    const rows = [row(1, { roomKey: R3.key }), row(2), row(3), row(4)];
    const got = autoArrange(rows, env([room('F101', 1), R3, room('F102', 2)]), NONE);
    expect(codes(rows, got)).toEqual([null, 'F103', 'F103', 'F101']);
    expect(got.seats.get('r2')!.reason).toBe('和第 1 位同房 · 3 人间');
    expect(got.seats.get('r3')!.reason).toBe('和第 1、2 位同房 · 3 人间');
    expect(got.targets).toBe(3);
  });

  it('有人在用（多人间也不自动同房加人）、维修、待清、预约撞上、后台「不加入自动排房」的都跳过', () => {
    const rows = [row(1)];
    const busy = room('F201', 4, { status: 'in_use', guests: [{ tagCode: 'B8186' }] as RoomCard['guests'] });
    const fix = room('F202', 1, { status: 'maintenance' });
    const dirty = room('F203', 1, { status: 'dirty' });
    const booked = room('F204', 1, {
      status: 'booked',
      booking: { bookingNo: 'YD1', startsAt: new Date(T0 + 30 * MIN).toISOString(), endsAt: new Date(T0 + 90 * MIN).toISOString() } as RoomCard['booking'],
    });
    const off = room('F205', 1);
    const ok = room('F206', 2);
    const got = autoArrange(rows, env([busy, fix, dirty, booked, off, ok]), { excluded: new Set([off.spaceId!]) });
    expect(got.seats.get('r1')!.room.code).toBe('F206');
    // 都用不了：写为什么
    const none = autoArrange(rows, env([busy, fix, off]), { excluded: new Set([off.spaceId!]) });
    expect(none.seats.size).toBe(0);
    expect(none.misses).toEqual([{ row: 1, text: '没有能做「足疗」的空房（不加入自动排房的、留给排队等房的不算）' }]);
  });

  it('留给排队等房的：留给别人的不排，留给这一位的先给他', () => {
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

  it('项目只在某几间做：按每一位的项目挑，做不了的分开排；排不下的写原因', () => {
    const A = room('F401', 2);
    const B = room('M402', 2, { businessType: '按摩' });
    const MASSAGE = mkItem(2, '泰式按摩', [B.spaceId!]);
    const rows = [row(1), row(2, { itemId: MASSAGE.id }), row(3, { itemId: MASSAGE.id }), row(4, { itemId: MASSAGE.id })];
    const got = autoArrange(rows, { ...env([A, B]), items: [FOOT, MASSAGE] }, NONE);
    expect(codes(rows, got)).toEqual(['F401', 'M402', 'M402', null]);
    expect(got.misses).toEqual([{ row: 4, text: '能用的空房这一批都排满了：手动选一间，或少排一位' }]);
  });

  it('空列不排；include 的那一列（选房弹窗里点的）没刷手牌也排；都选了房间的 targets 为 0', () => {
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
  });
});

// 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 42 节）：选房弹窗里有人在用、还没满的多人间能接着安排（同房加人，选了再确认一次），
// 康美养生「开单」也用这套选房（按这一单还要进几位算、留给排队别人的不能选）；「项目安排」出单前核对按同房加人。不要数据库。
import { describe, expect, it } from 'vitest';
import type { BoardTechnician } from '../src/shared/clockroom';
import type { RoomCard, RoomGuestLookup } from '../src/shared/room-center';
import type { TechnicianRules } from '../src/shared/technicians';
import type { ServiceItem } from '../src/shared/types';
import { blankRow, isMultiRoom, joinText, NO_ROOM_FILTER, planArrange, roomByText, roomPicks, type ArrangeEnv, type ArrangeRow } from '../src/client/features/frontline/roomArrangeModel';

const T0 = Date.parse('2026-12-12T06:00:00Z');
const MIN = 60_000;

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
const tags = (...codes: string[]) => codes.map((tagCode) => ({ tagCode })) as RoomCard['guests'];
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

const F301 = room('F301', 2);
// 店主截图里的那一间：2 人间，手牌 B8186 在用
const F303 = room('F303', 2, { status: 'in_use', guests: tags('B8186') });
const F308 = room('F308', 3, { status: 'in_use', guests: tags('B8187') });
const F309 = room('F309', 2, { status: 'in_use', guests: tags('B8188', 'B8189') });
const M310 = room('M310', 1, { status: 'in_use', guests: tags('B8190'), businessType: '按摩' });
const F311 = room('F311', null, { status: 'in_use', guests: tags('B8191') });
const L101 = room('L101', 1, { kind: 'hall', businessType: '休息大厅', categoryKey: 'hall', status: 'in_use', guests: tags('B8192') });
const rooms = [F301, F303, F308, F309, M310, F311, L101];
const env = { rooms, now: T0, capacityCheck: true, defaultMinutes: 60 };
const pick = (list: ReturnType<typeof roomPicks>, code: string) => list.find((p) => p.room.code === code)!;

describe('多人间：有人在用、还没满的能选（同房加人）', () => {
  it('2 人间来了 1 位能选、标同房加人；满了、1 人间、没填核定人数的、休息大厅的床位照旧写谁占着', () => {
    const list = roomPicks(env, item, []);
    expect(pick(list, 'F303')).toMatchObject({ ok: true, why: null, join: true });
    expect(pick(list, 'F308')).toMatchObject({ ok: true, join: true });
    expect(pick(list, 'F301')).toMatchObject({ ok: true, join: false });
    expect(pick(list, 'F309')).toMatchObject({ ok: false, join: false, why: '该房间已被手牌 B8188、B8189 占用' });
    expect(pick(list, 'M310')).toMatchObject({ ok: false, why: '该房间已被手牌 B8190 占用' });
    expect(pick(list, 'F311')).toMatchObject({ ok: false, why: '该房间已被手牌 B8191 占用' });
    expect(pick(list, 'L101')).toMatchObject({ ok: false, why: '该房间已被手牌 B8192 占用' });
    expect([F303, M310, F311, L101].map(isMultiRoom)).toEqual([true, false, false, false]);
  });

  it('写已有谁、还能进几位；这一批别的列也排进来的算上，排满了不能再选', () => {
    expect(joinText(pick(roomPicks(env, item, []), 'F303'))).toBe('已有手牌 B8186 · 还能进 1 位');
    const withMate = roomPicks(env, item, ['s-F308']);
    expect(joinText(pick(withMate, 'F308'))).toBe('已有手牌 B8187，这一批又排了 1 位 · 还能进 1 位');
    expect(pick(roomPicks(env, item, ['s-F303']), 'F303')).toMatchObject({ ok: false, why: '该房间已被手牌 B8186 占用' });
  });

  it('后台关了「按核定人数拦」：满了的多人间也能接着安排（与服务端一样），写「已到核定 N 人」', () => {
    const list = roomPicks({ ...env, capacityCheck: false }, item, []);
    expect(pick(list, 'F309')).toMatchObject({ ok: true, join: true });
    expect(joinText(pick(list, 'F309'))).toBe('已有手牌 B8188、B8189 · 已到核定 2 人');
    // 1 人间不算多人间：照旧不能选
    expect(pick(list, 'M310').ok).toBe(false);
  });

  it('开单一次安排几位：按还要进的位数算放不放得下；留给排队等房别人的写原因；预约撞上的照旧不能选', () => {
    const two = roomPicks(env, item, [], { coming: 2 });
    expect(pick(two, 'F303')).toMatchObject({ ok: false, why: '该房间已被手牌 B8186 占用' });
    expect(pick(two, 'F308')).toMatchObject({ ok: true, join: true });
    expect(pick(two, 'F301')).toMatchObject({ ok: true, join: false });
    expect(pick(roomPicks(env, item, [], { coming: 3 }), 'F301')).toMatchObject({ ok: false, why: '放不下 3 位：核定 2 人' });
    const held = roomPicks(env, item, [], { held: (r) => (r.code === 'F303' ? '留给了排队等房的手牌 B8200' : null) });
    expect(pick(held, 'F303')).toMatchObject({ ok: false, join: false, why: '留给了排队等房的手牌 B8200' });
    const booked = room('F312', 2, {
      status: 'in_use',
      guests: tags('B8193'),
      booking: { bookingNo: 'YY-3', startsAt: new Date(T0 + 30 * MIN).toISOString(), endsAt: new Date(T0 + 120 * MIN).toISOString() } as RoomCard['booking'],
    });
    expect(pick(roomPicks({ ...env, rooms: [booked] }, item, []), 'F312')).toMatchObject({ ok: false, why: expect.stringContaining('YY-3') as string });
  });

  it('敲房号：敲全了的有人在用的多人间照样选中（弹窗里再确认）；没敲全的先取空着的', () => {
    const list = roomPicks(env, item, []);
    expect(roomByText(list, 'f303', NO_ROOM_FILTER).pick).toMatchObject({ join: true, room: { code: 'F303' } });
    expect(roomByText(list, 'F309', NO_ROOM_FILTER)).toEqual({ pick: null, why: 'F309：该房间已被手牌 B8188、B8189 占用' });
    // 「F30」对得上 F301、F303、F308、F309：先取空着的 F301
    expect(roomByText(list, 'F30', NO_ROOM_FILTER).pick!.room.code).toBe('F301');
    expect(roomByText(roomPicks({ ...env, rooms: [F303, F309] }, item, []), 'F30', NO_ROOM_FILTER).pick!.room.code).toBe('F303');
  });
});

describe('「项目安排」出单前核对同房加人', () => {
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
  const guest = (n: number) => ({ visitId: n, tagCode: `B900${n}`, zone: 'female', guest: `女宾散客${n}`, registeredIn: null }) as unknown as RoomGuestLookup;
  const arrangeEnv = (p: Partial<ArrangeEnv> = {}): ArrangeEnv => ({
    items: [item],
    rooms,
    techs: [tech(1), tech(2), tech(3)],
    rules: { enabled: true, tierByGrade: false } as unknown as TechnicianRules,
    capacityCheck: true,
    designatedIdleOnly: true,
    defaultMinutes: 60,
    now: T0,
    pendingVisit: () => false,
    ...p,
  });
  const row = (n: number, roomKey: string, p: Partial<ArrangeRow> = {}): ArrangeRow => ({ ...blankRow(`r${n}`), tag: `B900${n}`, guest: guest(n), itemId: 1, roomKey, ...p });

  it('确认过的（join）照出单、带 join；选的时候还空着、现在有人了的要重新点选确认；不是多人间的请换一间', () => {
    const ok = planArrange([row(1, 's-F303', { join: true }), row(2, 's-F301')], arrangeEnv());
    expect(ok.problems).toEqual([]);
    expect(ok.plan.map((p) => [p.room.code, p.join])).toEqual([
      ['F303', true],
      ['F301', false],
    ]);
    const { problems } = planArrange([row(1, 's-F303'), row(2, 's-M310', { join: true })], arrangeEnv());
    expect(problems).toEqual([
      { row: 1, text: 'F303 现在有人在用（手牌 B8186）：要同房加人，重新点选这间房确认；不然请换一间' },
      { row: 2, text: 'M310 现在不是空房（有人在用），请换一间' },
    ]);
  });

  it('核定人数把房里已经有的算上：3 人间已有 1 位，这一批进两位可以，进三位第三位拦下', () => {
    expect(planArrange([row(1, 's-F308', { join: true }), row(2, 's-F308', { join: true })], arrangeEnv()).problems).toEqual([]);
    const over = planArrange([row(1, 's-F308', { join: true }), row(2, 's-F308', { join: true }), row(3, 's-F308', { join: true })], arrangeEnv());
    expect(over.problems).toEqual([{ row: 3, text: '已达房间人数上限：F308 核定 3 人，已有 1 位，这一批又排了 2 位' }]);
  });
});

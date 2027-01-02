// 约好的客人提早进店、预约标成「已到店」以后，约好的技师那一格照样给他留着（店主 2027-01-02，JD7）。全部是合成数据。拦的是：
//   · 一发牌预约就变「已到店」，约好的技师马上又约得出去、派得出去，客人在店里等着，到点轮到他时技师在给别人做；
//   · 拒绝的话叫员工「先点到店」，人其实早就到店了。
// 对照（一笔都不能误拦）：本人来做、做过了、离店、过了约定的时间、一报多、只约项目不约人、爽约、取消；客人不做了能在「技师预约」里取消。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clockTextOf } from '../src/shared/business-date';
import type { BookingDetail, BookingSlot } from '../src/shared/bookings';
import type { ClockroomBoard } from '../src/shared/clockroom';
import type { CallType } from '../src/shared/technicians';
import type { Deps } from '../src/server/lib/context';
import { pickReassignTarget } from '../src/server/modules/clockroom-mobile-timeout';
import { postCharges } from '../src/server/modules/frontdesk/bills';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, errorOf, setup, type TestContext } from './helpers';
import { addItem, addTechnician, checkinTag, payInCash, seqTag } from './desk-kit';

let ctx: TestContext;
let deps: Deps;
let itemId = 0;
let today = '';
let no = 0;
const tech: Record<string, number> = {};
const MINUTE = 60_000;
/** 每条用例用自己的技师（T01 起），互不占时段 */
const TECHS = Array.from({ length: 16 }, (_, i) => `T${String(i + 1).padStart(2, '0')}`);

const ok = <T>(r: { status: number; body: T }): T => {
  expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(200);
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
const owner = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => api(ctx.app, ctx.owner, method, url, body);
const member = async (name: string) => ok(await owner('POST', '/api/members', { name, phone: `1997788${String(++no).padStart(4, '0')}` })).id as number;
const slots = async (technicianId?: number) =>
  ok(await owner('GET', `/api/bookings/slots?kind=technician&date=${today}&itemId=${itemId}${technicianId ? `&technicianId=${technicianId}` : ''}`)) as BookingSlot[];
/** 今天（营业日）从此刻起至少这么多分钟以后的第一格 */
const slotAfter = async (minutes: number) => (await slots()).find((x) => Date.parse(x.startsAt) >= Date.now() + minutes * MINUTE)!.startsAt;
const freeAt = async (startsAt: string, technicianId?: number) => (await slots(technicianId)).find((x) => x.startsAt === startsAt)!.free;
const tryBook = (body: Record<string, unknown>) => owner('POST', '/api/bookings', { clientKey: randomUUID(), guestName: '', guestPhone: '', kind: 'technician', itemId, technicianId: null, ...body });
const book = async (body: Record<string, unknown>) => ok(await tryBook(body)) as BookingDetail;
const booking = async (id: number) => ok(await owner('GET', `/api/bookings/${id}`)) as BookingDetail;
const change = (id: number, body: Record<string, unknown>) => owner('POST', `/api/bookings/${id}/change`, { clientKey: randomUUID(), ...body });
const enter = (memberId?: number) => checkinTag(ctx, seqTag('E', ++no), { zone: 'male', ...(memberId ? { memberId } : {}) });
/** 会员约好、提早进店（发牌前风控自动标「已到店」） */
const early = async (techNo: string | null, minutes = 60) => {
  const m = await member('早到会员');
  const startsAt = await slotAfter(minutes);
  const b = await book({ memberId: m, technicianId: techNo && tech[techNo]!, startsAt });
  const g = await enter(m);
  expect((await booking(b.id)).status).toBe('arrived');
  return { m, b, g, startsAt, at: (offset: number) => Date.parse(startsAt) + offset * MINUTE };
};

/** 在 at 这一刻派这位技师做一钟（60 分钟、马上上钟），派成了返回 'ok'，没派成返回拒绝码 */
interface SendOpts {
  at?: number;
  callType?: CallType;
  bookingId?: number;
  extendId?: number;
}
const send = (visitId: number, techNo: string, o: SendOpts = {}) =>
  postCharges(
    deps,
    visitId,
    { clientKey: randomUUID(), lines: [{ itemId, quantity: 1, tier: 'standard', technicianId: tech[techNo]!, callType: o.callType ?? 'designated' }], expectedTotal: 16800 },
    { actor: { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false }, at: new Date(o.at ?? Date.now()) },
    { session: o.extendId ? { extendId: o.extendId } : { dispatch: { startNow: true, ...(o.bookingId ? { bookingId: o.bookingId } : {}) } } },
  );
const sent = async (...a: Parameters<typeof send>) => {
  await send(...a);
  return 'ok';
};
const refused = async (...a: Parameters<typeof send>) => await errorOf(send(...a));
const sessionOf = async (visitId: number) => Number((await ctx.sql`SELECT id FROM technician_sessions WHERE visit_id = ${visitId} ORDER BY id DESC LIMIT 1`)[0]!.id);
const boardRow = async (techNo: string) => (ok(await owner('GET', '/api/clockroom')) as ClockroomBoard).technicians.find((t) => t.id === tech[techNo])!;
/** 队里先只留这几位在岗（别人都记成休息），做完恢复 */
const onlyOn = async <T>(techNos: string[], run: () => Promise<T>): Promise<T> => {
  await ctx.sql`UPDATE technician_status SET state = 'rest' WHERE technician_id NOT IN ${ctx.sql(techNos.map((t) => tech[t]!))}`;
  try {
    return await run();
  } finally {
    await ctx.sql`UPDATE technician_status SET state = 'on' WHERE state = 'rest'`;
  }
};
const finish = async (visitId: number) => ok(await owner('POST', `/api/clockroom/sessions/${await sessionOf(visitId)}/finish`, {}));

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  ok(await owner('PUT', '/api/frontdesk/risk-rules', { enabled: true }));
  // 营业日切换点挪开、全天可约：什么钟点跑都约得到后面几格
  const open = `${String(await pinBusinessDayAwayFromNow(ctx)).padStart(2, '0')}:00`;
  const rules = ok(await owner('GET', '/api/admin/booking-rules'));
  ok(await owner('PUT', '/api/admin/booking-rules', { ...rules, openTime: open, closeTime: open }));
  today = ok(await owner('GET', '/api/auth/me')).today;
  itemId = await addItem(ctx, { name: '合成足疗', category: '足疗', price: 16800, durationMinutes: 60, technicianRequired: true });
  ok(await owner('PUT', '/api/admin/technicians/rules', { enabled: true }));
  for (const techNo of TECHS) tech[techNo] = await addTechnician(ctx, { techNo, name: `技师${techNo}`, gender: 'female', grade: 'professional' });
  ok(await owner('POST', '/api/frontdesk/tags/batch', { prefix: 'E', from: 1, to: 120, width: 3, zone: 'male' }));
  ok(await owner('POST', '/api/clockroom/sign-in-all', {}));
});
afterAll(async () => ctx?.close());

describe('会员提早进店、预约标成「已到店」：约好的技师那一格照样留着', () => {
  it('别人约不走、派不走、加钟也加不过去；拒绝写明人已经在店、手牌几号、约的几点，不再叫人点到店', async () => {
    const other = await enter();
    const { b, g, startsAt, at } = await early('T01', 120);
    const again = await tryBook({ guestName: '电话客人', technicianId: tech.T01, startsAt });
    expect([again.status, again.body.error?.code]).toEqual([409, 'BOOKING_TAKEN']);
    expect(await freeAt(startsAt, tech.T01)).toBe(0);

    const no = await refused(other.visitId, 'T01', { at: at(-15) });
    expect(no).toMatchObject({ code: 'TECHNICIAN_BOOKED', details: { bookingNo: b.bookingNo } });
    expect(no.message).toContain(`这位客人已经在店（手牌 ${g.tagCode}），约的是 ${clockTextOf(startsAt, ctx.config.timezone)}`);
    expect(no.message).not.toContain('点到店');

    // 别的客人提早做完一钟照常；加钟会撞上留着的那一格，拒绝
    expect(await sent(other.visitId, 'T01', { at: at(-100) })).toBe('ok');
    expect(await refused(other.visitId, 'T01', { at: at(-50), extendId: await sessionOf(other.visitId) })).toMatchObject({ code: 'TECHNICIAN_BOOKED' });
  });

  it('钟房看板照写他几点有预约；接单超时改派跳过他，客人走了才轮得到', async () => {
    const { g, startsAt, at } = await early('T02');
    expect((await boardRow('T02')).booking).toMatchObject({ startsAt });
    // 原来派给 T01 的一钟（60 分钟）到点前 15 分钟按轮钟改派；队里先只留 T02，看挑不挑他
    const walkin = await enter();
    const picked = () =>
      onlyOn(['T02'], () =>
        ctx.sql.begin(async (tx) => {
          const s = { id: 0, technicianId: tech.T01!, minutes: 60, memberId: null, visitId: walkin.visitId };
          const line = { itemId, tier: 'standard' as const, name: '合成足疗' };
          return (await pickReassignTarget(tx, s, [line] as unknown as Parameters<typeof pickReassignTarget>[2], today, new Date(at(-15))))?.techNo ?? null;
        }),
      );
    expect(await picked()).toBeNull();
    await payInCash(ctx, [g.visitId]);
    expect(await picked()).toBe('T02');
    expect((await boardRow('T02')).booking).toBeNull();
  });

  it('提前锁定照「预约开始前 30 分钟」算：锁定前做得完的照派，差一分钟都不行', async () => {
    const { at } = await early('T03', 120);
    const [a, b] = [await enter(), await enter()];
    expect(await refused(a.visitId, 'T03', { at: at(-89) })).toMatchObject({ code: 'TECHNICIAN_BOOKED' });
    expect(await sent(b.visitId, 'T03', { at: at(-90) })).toBe('ok');
  });

  it('按轮钟派别的客人：排在前面、留给已到店客人的技师直接跳过，不用写原因、也不记他一条跳过', async () => {
    const { g, at } = await early('T04');
    const walkin = await enter();
    await onlyOn(['T04', 'T05'], async () => {
      // 本人按轮钟派给了后面那位：写明他约的就是 T04、改点钟就行，不再叫人去报到
      const his = await refused(g.visitId, 'T05', { at: at(-15), callType: 'rotation' });
      expect(his).toMatchObject({ code: 'SKIP_REASON_REQUIRED' });
      expect(his.message).toContain('这位客人约的就是 T04 号');
      expect(his.message).toContain('改选「点钟」');
      expect(his.message).not.toContain('报到');
      expect(await sent(walkin.visitId, 'T05', { at: at(-15), callType: 'rotation' })).toBe('ok');
    });
    expect((await ctx.sql`SELECT 1 FROM technician_events WHERE technician_id = ${tech.T04!} AND kind = 'skip'`).length).toBe(0);
    expect(await sent(g.visitId, 'T04', { at: at(-15) })).toBe('ok');
  });
});

describe('不误拦：本人、做过的、走了的、过了时间的', () => {
  it('本人来做：带不带预约编号都照派；提前做完马上放开，同一格又约得出去、派得出去', async () => {
    const [a, b] = [await early('T06', 120), await early('T07', 120)];
    expect(await sent(a.g.visitId, 'T06', { bookingId: a.b.id })).toBe('ok');
    expect(await sent(b.g.visitId, 'T07')).toBe('ok');
    for (const [x, techNo] of [
      [a, 'T06'],
      [b, 'T07'],
    ] as const) {
      await finish(x.g.visitId);
      expect(await freeAt(x.startsAt, tech[techNo])).toBe(1);
      expect(await sent((await enter()).visitId, techNo, { at: x.at(-15) })).toBe('ok');
    }
  });

  it('散客、电话客人到店挂了手牌的：那张手牌来做不拦，别的手牌拦', async () => {
    const startsAt = await slotAfter(60);
    const b = await book({ guestName: '电话客人', guestPhone: '13900000002', technicianId: tech.T08, startsAt });
    const [his, other] = [await enter(), await enter()];
    ok(await change(b.id, { action: 'arrive', tagCode: his.tagCode }));
    expect(await refused(other.visitId, 'T08', { at: Date.parse(startsAt) })).toMatchObject({ code: 'TECHNICIAN_BOOKED' });
    expect(await sent(his.visitId, 'T08', { at: Date.parse(startsAt) })).toBe('ok');
  });

  it('客人结账离店就放开；没离店的过了约定结束的时刻也放开', async () => {
    const left = await early('T09');
    await payInCash(ctx, [left.g.visitId]);
    expect(await freeAt(left.startsAt, tech.T09)).toBe(1);
    expect(await sent((await enter()).visitId, 'T09', { at: left.at(0) })).toBe('ok');

    const over = await early('T10');
    const walkin = await enter();
    expect(await refused(walkin.visitId, 'T10', { at: over.at(59) })).toMatchObject({ code: 'TECHNICIAN_BOOKED' });
    expect(await sent(walkin.visitId, 'T10', { at: over.at(60) })).toBe('ok');
  });

  it('一报多（一位技师同一时段约几位客人）：都到店了，一位一位照派，互相不拦；没约他的客人照拦', async () => {
    const startsAt = await slotAfter(60);
    const at = (m: number) => Date.parse(startsAt) + m * MINUTE;
    const rows = ['张', '王', '李'].map((guestName) => ({ guestName, itemId, technicianId: tech.T11, startsAt }));
    const { bookings } = ok(await owner('POST', '/api/bookings/batch', { clientKey: randomUUID(), rows })) as { bookings: BookingDetail[] };
    const guests = [];
    for (const r of bookings) {
      const g = await enter();
      ok(await change(r.id, { action: 'arrive', tagCode: g.tagCode }));
      guests.push(g);
    }
    expect(await refused((await enter()).visitId, 'T11', { at: at(0) })).toMatchObject({ code: 'TECHNICIAN_BOOKED' });
    for (const [i, g] of guests.entries()) expect(await sent(g.visitId, 'T11', { at: at(i) })).toBe('ok');
  });

  it('同一位技师前后脚约了两位、都到店了：前一位照派，后一位不能抢在前面', async () => {
    const first = await slotAfter(60);
    const second = new Date(Date.parse(first) + 60 * MINUTE).toISOString();
    const made = [await book({ guestName: '先约的', technicianId: tech.T12, startsAt: first }), await book({ guestName: '后约的', technicianId: tech.T12, startsAt: second })];
    const guests = [await enter(), await enter()];
    for (const [i, b] of made.entries()) ok(await change(b.id, { action: 'arrive', tagCode: guests[i]!.tagCode }));
    expect(await refused(guests[1]!.visitId, 'T12', { at: Date.parse(first) })).toMatchObject({ code: 'TECHNICIAN_BOOKED' });
    expect(await sent(guests[0]!.visitId, 'T12', { at: Date.parse(first) })).toBe('ok');
    expect(await sent(guests[1]!.visitId, 'T12', { at: Date.parse(second) })).toBe('ok');
  });

  it('到点改由别的技师做了同一个项目：约的那位放开；早早另找人做过一钟、约的还没到点的，照样留着', async () => {
    const swapped = await early('T13', 120);
    expect(await sent(swapped.g.visitId, 'T14', { at: swapped.at(-100) })).toBe('ok');
    await ctx.sql`UPDATE technician_sessions SET status = 'done', ended_at = ${new Date(swapped.at(-40))}, ended_by = ${ctx.ownerId} WHERE visit_id = ${swapped.g.visitId}`;
    const walkin = await enter();
    expect(await refused(walkin.visitId, 'T13', { at: swapped.at(-10) })).toMatchObject({ code: 'TECHNICIAN_BOOKED' });
    expect(await sent(swapped.g.visitId, 'T14', { at: swapped.at(-5) })).toBe('ok');
    expect(await sent(walkin.visitId, 'T13', { at: swapped.at(0) })).toBe('ok');
  });

  it('只约项目、不约人的：已到店还没做时算占一位的名额，谁都照派；谁给他做了就不再占', async () => {
    const startsAt = await slotAfter(180);
    const before = await freeAt(startsAt);
    const m = await member('不指定会员');
    await book({ memberId: m, startsAt });
    const g = await enter(m);
    expect(await freeAt(startsAt)).toBe(before - 1);
    expect(await sent((await enter()).visitId, 'T15', { at: Date.parse(startsAt) })).toBe('ok');
    expect((await boardRow('T16')).booking).toBeNull();
    const now = await freeAt(startsAt);
    await send(g.visitId, 'T16');
    await finish(g.visitId);
    expect(await freeAt(startsAt)).toBe(now + 1);
  });

  it('取消的、记了爽约的不占', async () => {
    const startsAt = await slotAfter(60);
    for (const action of [{ action: 'cancel', reason: '客人改天' }, { action: 'no_show' }]) {
      const b = await book({ guestName: '电话客人', guestPhone: '13900000003', technicianId: tech.T16, startsAt });
      expect(await freeAt(startsAt, tech.T16)).toBe(0);
      ok(await change(b.id, action));
      expect(await freeAt(startsAt, tech.T16)).toBe(1);
    }
  });
});

describe('已经到店、又不做了的', () => {
  it('在「技师预约」里取消：技师马上放开，单子写「已取消」、不算爽约；派过钟的不能取消', async () => {
    const { b, startsAt } = await early('T02', 120);
    expect((await change(b.id, { action: 'no_show' })).body.error?.code).toBe('BOOKING_CLOSED');
    ok(await change(b.id, { action: 'cancel', reason: '客人在店里说不做了' }));
    expect(await booking(b.id)).toMatchObject({ status: 'cancelled', cancelReason: '客人在店里说不做了' });
    expect(await freeAt(startsAt, tech.T02)).toBe(1);
    expect((await change(b.id, { action: 'cancel', reason: '再点一次' })).body.error?.code).toBe('BOOKING_CLOSED');

    const left = await early('T02', 120);
    await payInCash(ctx, [left.g.visitId]);
    expect((await change(left.b.id, { action: 'cancel', reason: '人已经走了' })).body.error?.code).toBe('BOOKING_CLOSED');

    const done = await early('T02', 120);
    expect(await sent(done.g.visitId, 'T02', { bookingId: done.b.id })).toBe('ok');
    const no = await change(done.b.id, { action: 'cancel', reason: '点错了' });
    expect([no.status, no.body.error?.code]).toEqual([409, 'BOOKING_DISPATCHED']);
    expect((await booking(done.b.id)).status).toBe('arrived');
  });

  it('前台取消的同一刻，钟房正在派这张预约：取消先成的，这一钟派不出去', async () => {
    const { b, g } = await early('T02', 120);
    const desk = await ctx.sql.reserve();
    try {
      // 前台那一笔：锁住预约单、改成已取消，还没提交；钟房那一笔这时核对到的还是「已到店」
      await desk`BEGIN`;
      await desk`SELECT 1 FROM bookings WHERE id = ${b.id} FOR UPDATE`;
      await desk`UPDATE bookings SET status = 'cancelled', cancelled_by = ${ctx.ownerId}, cancelled_at = now(), cancel_reason = '客人不做了', arrived_at = NULL, arrived_by = NULL WHERE id = ${b.id}`;
      const [me] = await desk`SELECT pg_backend_pid() AS pid`;
      const sending = refused(g.visitId, 'T02', { bookingId: b.id });
      await expect.poll(async () => (await ctx.sql`SELECT 1 FROM pg_stat_activity WHERE ${me!.pid} = ANY (pg_blocking_pids(pid))`).length, { timeout: 10_000 }).toBe(1);
      await desk`COMMIT`;
      expect(await sending).toMatchObject({ code: 'BOOKING_CLOSED' });
    } finally {
      desk.release();
    }
    expect(await ctx.sql`SELECT id FROM technician_sessions WHERE booking_id = ${b.id}`).toEqual([]);
  });
});

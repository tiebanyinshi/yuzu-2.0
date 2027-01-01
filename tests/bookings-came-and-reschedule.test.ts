// 预约到点以后的两种错处理（MP37「没到店」才记爽约；MP35 没确认的小程序预约开始前自动取消）。全部是合成数据。拦的是：
//   · 会员来了、约好的技师也给他做了，只因为单子停在「待接单」或者先拿散客牌后挂的会员，30 分钟后仍被记爽约（攒够 3 次 30 天不能在小程序预约）；
//   · 没确认的小程序预约，前台改到「自动取消的提前分钟」以内显示成功，下一分钟就被自动取消。
// 对照：真没来的、撤销了误开手牌的、当天来过但做的是别的技师的照记；没确认的小程序预约照自动取消。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BookingDetail, BookingSlot } from '../src/shared/bookings';
import type { Deps } from '../src/server/lib/context';
import { createBookingFromMp, mpBookingBan, sweepBookings } from '../src/server/modules/bookings';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, setup, type TestContext } from './helpers';
import { addItem, addTechnician, checkinTag, payInCash, seqTag } from './desk-kit';

let ctx: TestContext;
let deps: Deps;
let itemId = 0;
let today = '';
let no = 0;
const tech: Record<string, number> = {};
const MINUTE = 60_000;

const ok = <T>(r: { status: number; body: T }): T => {
  expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(200);
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
const owner = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => api(ctx.app, ctx.owner, method, url, body);
const member = async (name: string) => {
  const phone = `1997777${String(++no).padStart(4, '0')}`;
  return { id: ok(await owner('POST', '/api/members', { name, phone })).id as number, name, phone };
};
/** 今天（营业日）从此刻起至少这么多分钟以后的第一格 */
const slotAfter = async (minutes: number) => {
  const s = ok(await owner('GET', `/api/bookings/slots?kind=technician&date=${today}&itemId=${itemId}`)) as BookingSlot[];
  return s.find((x) => Date.parse(x.startsAt) >= Date.now() + minutes * MINUTE)!.startsAt;
};
const front = async (body: Record<string, unknown>) =>
  ok(await owner('POST', '/api/bookings', { clientKey: randomUUID(), guestName: '', guestPhone: '', kind: 'technician', itemId, technicianId: null, ...body })) as BookingDetail;
/** 技师预约页建的：停在「待接单」，发牌时不自动标到店（TB9） */
const techPage = async (m: { name: string; phone: string }, technicianId: number, startsAt: string) =>
  ok(await owner('POST', '/api/tech-bookings', { clientKey: randomUUID(), bookingType: 'store', guestName: m.name, guestPhone: m.phone, itemId, technicianId, startsAt, note: '' })) as {
    id: number;
    stage: string;
  };
const mp = async (memberId: number, startsAt: string) =>
  (await ctx.sql.begin((tx) => createBookingFromMp(tx, deps, { memberId, kind: 'technician', itemId, technicianId: null, startsAt, claimKey: randomUUID() }))).booking;
const booking = async (id: number) => ok(await owner('GET', `/api/bookings/${id}`)) as BookingDetail;
const change = (b: { id: number; version: number }, body: Record<string, unknown>) => owner('POST', `/api/bookings/${b.id}/change`, { clientKey: randomUUID(), expectedVersion: b.version, ...body });
const enter = (memberId?: number) => checkinTag(ctx, seqTag('E', ++no), { zone: 'male', ...(memberId ? { memberId } : {}) });
/** 钟房直接派（不带预约编号）、马上上钟 */
const serve = async (visitId: number, technicianId: number) =>
  ok(
    await owner('POST', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId,
      itemId,
      tier: 'standard',
      quantity: 1,
      technicianId,
      callType: 'designated',
      startNow: true,
      expectedTotal: 16800,
    }),
  );
/** 到了「开始后 30 分钟没到店记爽约」的时刻（默认 30） */
const sweepPast = (startsAt: string) => sweepBookings(ctx.sql, new Date(Date.parse(startsAt) + 31 * MINUTE));
const outcome = async (id: number, memberId: number) => [(await booking(id)).status, (await mpBookingBan(ctx.sql, memberId)).noShows];

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  // 营业日切换点挪开、全天可约：什么钟点跑都约得到后面几格
  const open = `${String(await pinBusinessDayAwayFromNow(ctx)).padStart(2, '0')}:00`;
  const rules = ok(await owner('GET', '/api/admin/booking-rules'));
  ok(await owner('PUT', '/api/admin/booking-rules', { ...rules, openTime: open, closeTime: open }));
  today = ok(await owner('GET', '/api/auth/me')).today;
  itemId = await addItem(ctx, { name: '合成足疗', category: '足疗', price: 16800, durationMinutes: 60, technicianRequired: true });
  ok(await owner('PUT', '/api/admin/technicians/rules', { enabled: true }));
  for (const techNo of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6']) tech[techNo] = await addTechnician(ctx, { techNo, name: `技师${techNo}`, gender: 'female', grade: 'professional' });
  ok(await owner('POST', '/api/frontdesk/tags/batch', { prefix: 'E', from: 1, to: 60, width: 3, zone: 'male' }));
  ok(await owner('POST', '/api/clockroom/sign-in-all', {}));
});
afterAll(async () => ctx?.close());

describe('过开始时间 30 分钟：来了的不记爽约，没来的照记', () => {
  it('停在「待接单」的，会员按时来、约好的技师在给他做：不记爽约，也不替前台改成到店（TB9），做完离店以后也不补记', async () => {
    const m = await member('准时会员');
    const at = await slotAfter(5);
    const b = await techPage(m, tech.B1!, at);
    expect(b.stage).toBe('accepting');
    const g = await enter(m.id);
    await serve(g.visitId, tech.B1!);
    await sweepPast(at);
    expect(await outcome(b.id, m.id)).toEqual(['confirmed', 0]);
  });

  it('先拿散客牌进场、随后刷会员卡挂上会员，约好的技师在给他做：不记爽约', async () => {
    const m = await member('后挂会员');
    ok(await owner('POST', `/api/members/${m.id}/cards`, { clientKey: randomUUID(), cardNo: 'EQCARD002' }));
    const at = await slotAfter(5);
    const b = await front({ memberId: m.id, technicianId: tech.B2, startsAt: at });
    const g = await enter();
    ok(await owner('POST', `/api/frontdesk/visits/${g.visitId}/member`, { via: 'card', cardNo: 'EQCARD002' }));
    await serve(g.visitId, tech.B2!);
    await sweepPast(at);
    expect(await outcome(b.id, m.id)).toEqual(['confirmed', 0]);
  });

  it('提早来、约好的技师做完、开始时间以前就结账走了：不记爽约', async () => {
    const m = await member('早来早走会员');
    const at = await slotAfter(5);
    const b = await techPage(m, tech.B3!, at);
    const g = await enter(m.id);
    await serve(g.visitId, tech.B3!);
    await payInCash(ctx, [g.visitId]);
    await sweepPast(at);
    expect(await outcome(b.id, m.id)).toEqual(['confirmed', 0]);
  });

  it('真没来的、当天来过做的是别的技师又走了的、手牌是误开撤销了的：照记爽约', async () => {
    const [absent, other, mistaken] = [await member('没来会员'), await member('做了别人会员'), await member('误开手牌会员')];
    const at = await slotAfter(5);
    const bookings = [
      { m: absent, b: await front({ memberId: absent.id, startsAt: at }) },
      { m: other, b: await techPage(other, tech.B4!, at) },
      { m: mistaken, b: await techPage(mistaken, tech.B5!, at) },
    ];
    const g = await enter(other.id);
    await serve(g.visitId, tech.B6!);
    await payInCash(ctx, [g.visitId]);
    const wrong = await enter(mistaken.id);
    ok(await owner('POST', `/api/frontdesk/visits/${wrong.visitId}/cancel`, { reason: '开错了手牌' }));
    await sweepPast(at);
    for (const { m, b } of bookings) expect([m.name, ...(await outcome(b.id, m.id))]).toEqual([m.name, 'no_show', 1]);
  });

  it('没确认的小程序预约（MP35）：会员在店也照自动取消，不算爽约', async () => {
    const m = await member('在店没确认会员');
    const b = await mp(m.id, await slotAfter(70));
    await enter(m.id);
    await sweepPast(b.startsAt);
    expect(await outcome(b.id, m.id)).toEqual(['cancelled', 0]);
  });
});

describe('没确认的小程序预约改时间', () => {
  it('改到「自动取消的提前分钟」以内：当场拒绝、预约不变，提示先点「确认」；点了确认就改得过去，也不会被自动取消', async () => {
    const rules = ok(await owner('GET', '/api/admin/booking-rules'));
    // 时段半小时一格：提前分钟用 180，近的那格一定在 180 分钟以内、远的那格一定在外
    ok(await owner('PUT', '/api/admin/booking-rules', { ...rules, confirmLeadMinutes: 180 }));
    const m = await member('改时间会员');
    const [near, far, farther] = [await slotAfter(40), await slotAfter(240), await slotAfter(270)];
    const made = await mp(m.id, far);
    const refused = await change(made, { action: 'reschedule', startsAt: near });
    expect([refused.status, refused.body.error?.code]).toEqual([422, 'BOOKING_TOO_SOON']);
    expect(refused.body.error.message).toContain('请先点「确认」，再改时间');
    await sweepBookings(ctx.sql, new Date());
    expect(await booking(made.id)).toMatchObject({ status: 'pending', startsAt: made.startsAt, version: made.version });

    // 照旧：改到更晚的时段、改到已经过了的时间（原来的拒绝在前）
    const later = ok(await change(made, { action: 'reschedule', startsAt: farther })) as BookingDetail;
    expect(later).toMatchObject({ status: 'pending', startsAt: farther });
    expect((await change(later, { action: 'reschedule', startsAt: new Date(Date.now() - 60 * MINUTE).toISOString() })).body.error.code).toBe('BOOKING_PAST');

    const confirmed = ok(await change(later, { action: 'confirm' })) as BookingDetail;
    const moved = ok(await change(confirmed, { action: 'reschedule', startsAt: near })) as BookingDetail;
    await sweepBookings(ctx.sql, new Date());
    expect(await booking(moved.id)).toMatchObject({ status: 'confirmed', startsAt: near });

    // 前台、电话建的本来就是确认好的，不受影响
    const phone = await front({ guestName: '电话客人', guestPhone: '13900000001', startsAt: far });
    expect(ok(await change(phone, { action: 'reschedule', startsAt: near }))).toMatchObject({ status: 'confirmed', startsAt: near });
  });
});

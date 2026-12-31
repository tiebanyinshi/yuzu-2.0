// 康美部看不到房间预约的单号与客人称呼（RF157，店主 2026-12-25「其他都按照你的来」），细节 RF158（待确认）；服务端用例。
// 有「房内项目操作」（room.session）的康美部员工在技师房、开着的轰趴房看得到房内明细（RF125），今天订这间房的预约：
//   · 看板只给时段与人数，不给单号与称呼；前台照旧看全；这个账户另外有「预约派对房、客房」权限的看全；
//   · 加钟、单间登记撞上房间预约，换技师、加钟撞上技师预约：照样拦、不挂账，说法里没有单号与称呼，也不带 details；前台照旧全写；
//   · 排着的钟（同一位技师接着做）到点撞上他的预约没派成：记在房态上的原因同样不给单号与称呼；
//   · 包房终端是房里的平板，客人自己看得到：加钟撞上这两种预约，同样不写下一位客人是谁。
// 预约直接写库（技师房用接口约不了）。全部是合成数据。

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { createStaff } from '../src/server/modules/staff';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { allowAllRoomMatrix } from './room-kit';
import { test } from './steps';

let ctx: TestContext;
let km = '';
let massage = 0;
let tagNo = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
const USERNAME = 'km_booking';

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S721,SPA,2,合成SPA 一,,合成 S721,',
  'L3,S,S722,SPA,2,合成SPA 二,,合成 S722,',
  'L3,S,S723,SPA,2,合成SPA 三,,合成 S723,',
  'L2,,P721,派对房,8,合成派对房,,,',
].join('\r\n');

type Res = { status: number; body: { error?: { code: string; message: string; details?: Record<string, unknown> } } };
const code = (r: { body: unknown }) => (r.body as Res['body']).error?.code;
const message = (r: { body: unknown }) => (r.body as Res['body']).error!.message;
const details = (r: { body: unknown }) => (r.body as Res['body']).error!.details;
const on = (room: string, action: string) => `/api/room-center/rooms/${spaceId[room]}/${action}`;
const board = async (cookie: string) => (await api(ctx.app, cookie, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (cookie: string, name: string) => (await board(cookie)).rooms.find((r) => r.code === name)!;
const lineCount = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines`)[0]!.n);
const enter = async () => {
  tagNo += 1;
  const tagCode = `K${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: (r.body.visits as { id: number }[])[0]!.id, tagCode };
};
const registerAs = (cookie: string, name: string, tagCode: string, techNo: string) =>
  api(ctx.app, cookie, 'POST', on(name, 'register'), {
    clientKey: randomUUID(),
    itemId: massage,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'now',
    expectedTotal: 98000,
    tagCode,
    technicianId: tech[techNo],
  });
/** 一张今天的房间预约：几分钟以后开始、几分钟以后结束 */
const bookRoom = async (name: string, no: string, fromMin: number, toMin: number) => {
  const today = (await board(ctx.clerk)).businessDate;
  await ctx.sql`
    INSERT INTO bookings (booking_no, kind, source, status, guest_name, guests, space_id, starts_at, ends_at, business_date, created_by, client_key, request_hash, confirmed_by, confirmed_at)
    VALUES (${no}, 'space', 'phone', 'confirmed', '合成预约客', 3, ${spaceId[name]!}, now() + ${`${fromMin} minutes`}::interval, now() + ${`${toMin} minutes`}::interval, ${today},
            ${ctx.clerkId}, ${randomUUID()}, ${'a'.repeat(64)}, ${ctx.clerkId}, now())`;
};
const bookTech = async (techNo: string, no: string, fromMin: number, toMin: number) => {
  const today = (await board(ctx.clerk)).businessDate;
  await ctx.sql`
    INSERT INTO bookings (booking_no, kind, source, status, guest_name, guests, item_id, technician_id, starts_at, ends_at, business_date, created_by, client_key, request_hash, confirmed_by, confirmed_at)
    VALUES (${no}, 'technician', 'phone', 'confirmed', '合成约钟客', 1, ${massage}, ${tech[techNo]!}, now() + ${`${fromMin} minutes`}::interval, now() + ${`${toMin} minutes`}::interval, ${today},
            ${ctx.clerkId}, ${randomUUID()}, ${'b'.repeat(64)}, ${ctx.clerkId}, now())`;
};
/** 收掉还没到店的预约：每一步只留自己要的那张 */
const clearBookings = () => ctx.sql`UPDATE bookings SET status = 'cancelled', cancelled_at = now(), cancel_reason = '合成：收掉' WHERE status = 'confirmed'`;
/** 这个账号的个人微调（下一次请求就生效） */
const adjust = (add: string[]) => ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add, remove: [] })} WHERE username = ${USERNAME}`;
const HIDDEN = /YY-SYN|合成预约客|合成约钟客/;

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 20, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成全身康疗', category: '康疗', durationMinutes: 90, technicianRequired: true, price: 98000 });
  massage = item.body.items.find((i: { name: string }) => i.name === '合成全身康疗').id;
  for (const no of ['01', '02', '03']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `合成技师${no}`, gender: 'female', grade: 'professional', allItems: true });
    tech[no] = r.body.technicians.find((x: { techNo: string }) => x.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rules, tagCheck: false, swapTechMinutes: 15 })).status).toBe(200);
  const made = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: USERNAME, displayName: '合成康美部员工', position: 'kangmei.staff', password: PASSWORD });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${USERNAME}`;
  km = await login(ctx.app, USERNAME);
  await allowAllRoomMatrix(ctx);
});
afterAll(async () => ctx.close());

test('看板：今天订这间房的预约只给时段与人数', async ({ step }) => {
  const whole = { bookingNo: 'YY-SYN-721', guest: '合成预约客', guests: 3 };
  await step('技师房：康美部看得到已预订、几点到几点、几位，没有单号与称呼；前台照旧看全', async () => {
    await bookRoom('S721', 'YY-SYN-721', 30, 180);
    const seen = await room(ctx.clerk, 'S721');
    expect(seen.booking).toMatchObject(whole);
    const mine = await board(km);
    const r = mine.rooms.find((x) => x.code === 'S721')!;
    expect(r.status).toBe('booked');
    expect(r.booking).toEqual({ ...seen.booking, bookingNo: '', guest: '' });
    expect(JSON.stringify(mine)).not.toMatch(HIDDEN);
  });
  await step('轰趴房：没开单的连时段都不给（只看房态）；开着的给时段与人数，照样没有单号与称呼', async () => {
    await bookRoom('P721', 'YY-SYN-P', 240, 360);
    expect((await room(km, 'P721')).booking).toBeNull();
    const g = await enter();
    const u = await api(ctx.app, ctx.clerk, 'POST', on('P721', 'usage'), { clientKey: randomUUID(), tagCode: g.tagCode, guests: 4, note: '' });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    const seen = (await room(ctx.clerk, 'P721')).booking!;
    expect(seen).toMatchObject({ bookingNo: 'YY-SYN-P', guest: '合成预约客' });
    expect((await room(km, 'P721')).booking).toEqual({ ...seen, bookingNo: '', guest: '' });
  });
  await step('这个账户另外加了「预约派对房、客房」：看全；去掉以后又看不到（RF158，待确认）', async () => {
    await adjust(['booking.manage']);
    expect((await room(km, 'S721')).booking).toMatchObject(whole);
    await adjust([]);
    expect(JSON.stringify(await board(km))).not.toMatch(HIDDEN);
  });
});

test('撞上预约被拦：照样拦，不写下一位客人是谁', async ({ step }) => {
  let sessionId = 0;
  const extendAs = (cookie: string) => api(ctx.app, cookie, 'POST', on('S722', 'extend'), { clientKey: randomUUID(), sessionId, quantity: 1, expectedTotal: 98000 });
  /** 康美部、终端被拦的那一句：没有单号、称呼与 details，账上什么都没多 */
  const expectHidden = async (r: { status: number; body: unknown }, want: string, lines: number) => {
    expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([409, want]);
    expect(message(r)).not.toMatch(HIDDEN);
    expect(details(r)).toBeUndefined();
    expect(await lineCount()).toBe(lines);
  };

  await step('加钟撞上这间房两小时后的预约：康美部的说法没有单号与称呼；前台照旧全写', async () => {
    const g = await enter();
    const r = await registerAs(ctx.clerk, 'S722', g.tagCode, '01');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    sessionId = (await room(ctx.clerk, 'S722')).guests[0]!.sessions[0]!.id;
    await bookRoom('S722', 'YY-SYN-722', 120, 240);
    const lines = await lineCount();
    const mine = await extendAs(km);
    await expectHidden(mine, 'ROOM_BOOKED', lines);
    expect(message(mine)).toContain('这个时段已有预约');
    const desk = await extendAs(ctx.clerk);
    expect([desk.status, code(desk)]).toEqual([409, 'ROOM_BOOKED']);
    expect(message(desk)).toMatch(/YY-SYN-722（合成预约客/);
    expect(details(desk)).toMatchObject({ conflicts: [{ no: 'YY-SYN-722', guest: '合成预约客' }] });
  });

  await step('项目安排、单间登记排进订了的房：裁了看板的数据，服务端照样拦（单间登记要另外加钟房派钟与前台挂账）', async () => {
    const g = await enter();
    const lines = await lineCount();
    const arranged = await api(ctx.app, km, 'POST', '/api/room-center/arrange-batch', {
      clientKey: randomUUID(),
      sellerNo: '',
      start: 'now',
      rows: [{ tagCode: g.tagCode, spaceId: spaceId.S721, itemId: massage, tier: 'standard', technicianId: tech['02'], callType: 'designated', expectedTotal: 98000 }],
    });
    expect([arranged.status, code(arranged)]).toEqual([409, 'ROOM_BOOKED']);
    expect(message(arranged)).not.toMatch(HIDDEN);
    expect(await lineCount()).toBe(lines);
    await adjust(['technician.dispatch', 'frontdesk.operate']);
    await expectHidden(await registerAs(km, 'S721', g.tagCode, '02'), 'ROOM_BOOKED', lines);
    // 没有这间房的照旧说房间不存在，不因为换说法变成别的错
    const nowhere = await api(ctx.app, km, 'POST', '/api/room-center/rooms/99999999/register', {
      clientKey: randomUUID(),
      itemId: massage,
      quantity: 1,
      callType: 'designated',
      sellerNo: 'clerk',
      start: 'now',
      expectedTotal: 98000,
      tagCode: g.tagCode,
      technicianId: tech['02'],
    });
    expect([nowhere.status, code(nowhere)]).toEqual([404, 'NOT_FOUND']);
    await adjust([]);
  });

  await step('撞上技师的预约：换技师、加钟都不写单号与称呼，几点到几点照写；另外有「预约技师」的看全（RF158，待确认）', async () => {
    await clearBookings();
    await bookTech('02', 'YY-SYN-T2', 45, 105);
    const swap = async (cookie: string) =>
      api(ctx.app, cookie, 'POST', on('S722', 'swap-tech'), {
        clientKey: randomUUID(),
        expectedVersion: (await room(cookie, 'S722')).version,
        sessionId,
        technicianId: tech['02'],
        callType: 'designated',
        reason: '合成：客人要换',
      });
    const lines = await lineCount();
    const mine = await swap(km);
    await expectHidden(mine, 'TECHNICIAN_BOOKED', lines);
    expect(message(mine)).toMatch(/02 号 合成技师02 \d\d:\d\d–\d\d:\d\d 有预约，这一钟会和预约冲突/);
    const desk = await swap(ctx.clerk);
    expect(message(desk)).toContain('（YY-SYN-T2，合成约钟客）');
    expect(details(desk)).toEqual({ bookingNo: 'YY-SYN-T2' });
    await adjust(['booking.technician']);
    expect(message(await swap(km))).toContain('YY-SYN-T2');
    await adjust([]);
    // 加钟：房间没有预约，技师两小时后被约了
    await clearBookings();
    await bookTech('01', 'YY-SYN-T1', 120, 180);
    await expectHidden(await extendAs(km), 'TECHNICIAN_BOOKED', lines);
    expect(message(await extendAs(ctx.clerk))).toContain('YY-SYN-T1');
  });

  await step('包房终端（房里的平板，客人自己看得到）加钟撞上技师、房间的预约：同样不写下一位客人是谁', async () => {
    await createStaff(ctx.sql, { username: 'rt0721', displayName: '合成终端号', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
    const key = randomBytes(32).toString('base64url');
    const terminal = `${await login(ctx.app, 'rt0721')}; yuzu_room_terminal=${key}`;
    const bound = await api(ctx.app, terminal, 'POST', '/api/room-terminal/bind', { deviceKey: key, spaceId: spaceId.S722 });
    expect(bound.status, JSON.stringify(bound.body)).toBe(200);
    const extend = () => api(ctx.app, terminal, 'POST', `/api/room-terminal/sessions/${sessionId}/extend`, { clientKey: randomUUID(), expectedTotal: 98000 });
    const lines = await lineCount();
    await clearBookings();
    await bookRoom('S722', 'YY-SYN-723', 120, 240);
    await expectHidden(await extend(), 'ROOM_BOOKED', lines);
    await clearBookings();
    await bookTech('01', 'YY-SYN-T3', 120, 180);
    await expectHidden(await extend(), 'TECHNICIAN_BOOKED', lines);
    await clearBookings();
    expect((await extend()).status).toBe(200);
  });

  await step('同一位技师接着做的钟到点撞上他的预约：前台看得到是哪张预约，康美部只看得到几点到几点', async () => {
    const g = (await room(ctx.clerk, 'S722')).guests[0]!;
    const queued = await api(ctx.app, ctx.clerk, 'POST', on('S722', 'queue-item'), {
      clientKey: randomUUID(),
      visitId: g.visitId,
      afterSessionId: sessionId,
      itemId: massage,
      mode: 'same',
      expectedTotal: 98000,
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(200);
    await bookTech('01', 'YY-SYN-T4', 45, 105);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`)).status).toBe(200);
    const why = async (cookie: string) => (await room(cookie, 'S722')).guests[0]!.queued[0]!.holdReason;
    expect(await why(ctx.clerk)).toContain('（YY-SYN-T4，合成约钟客）');
    expect(await why(km)).toMatch(/01 号 合成技师01 \d\d:\d\d–\d\d:\d\d 有预约，这一钟会和预约冲突/);
    await adjust(['booking.technician']);
    expect(await why(km)).toContain('YY-SYN-T4');
    await adjust([]);
  });
});

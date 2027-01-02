// 包房技师终端第 1 批（店主 2026-12-09，docs/ROOM_TERMINAL.md）的服务端用例：
//   绑定（店主 2026-12-14：一个终端号绑多台设备，在设备上选房型房号；只认终端号、技师房、登录后几分钟内；一间一台，换成这台要确认；
//   换房间、换设备、旧做法按账号绑的照旧能用）；终端只能看、只能操作绑的那一间；
//   到房上钟（刷工牌的技师、这间房的钟、当面核对手牌）；加钟（与房态续钟同一套，原样重提不重复记账）；
//   暂停计时（顺延下钟、不算提成分钟、下钟时自动结束、钟房替终端恢复）；申请交钟房（BT1）；呼叫服务；只读账单。
// 全部是合成数据。

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { TerminalAdminView, TerminalBill, TerminalBindOptions, TerminalView } from '../src/shared/room-terminal';
import type { RoomCenterBoard } from '../src/shared/room-center';
import { createStaff } from '../src/server/modules/staff';
import { sessionMinutes } from '../src/server/modules/commission';
import { api, hireStaff, login, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem, addTechnician } from './desk-kit';
import { allowAllRoomMatrix, importSpaces } from './room-kit';

let ctx: TestContext;
let foot = 0;
/** 两台设备：同一个终端号登录两次（两个会话），各带自己的设备钥匙 */
let rt1 = '';
let rt2 = '';
let rtId = 0;
const k1 = randomBytes(32).toString('base64url');
const k2 = randomBytes(32).toString('base64url');
/** 设备钥匙的 Cookie 拼到会话 Cookie 后面（浏览器只把它发给 /api/room-terminal 下的接口） */
const withDevice = (session: string, key: string) => `${session}; yuzu_room_terminal=${key}`;
const hashOf = (key: string) => createHash('sha256').update(key).digest('hex');
const sidOf = (cookie: string) => /yuzu_sid=([^;]+)/.exec(cookie)![1]!;
/** 把这个会话的登录时刻往前拨（模拟登录了很久的设备） */
const ageLogin = (cookie: string, minutes: number) =>
  ctx.sql`UPDATE sessions SET created_at = now() - make_interval(mins => ${minutes}) WHERE token_hash = ${createHash('sha256').update(sidOf(cookie)).digest('hex')}`;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F311,足浴,2,合成足浴一号,,合成 F311,',
  'L3,F,F312,足浴,2,合成足浴二号,,合成 F312,',
  'L2,H,H201,休息大厅,1,合成大厅床位 201,,合成 H201,',
  'L2,,X901,派对房,8,合成派对房,,,',
].join('\r\n');

type Res<T> = { status: number; body: T & { error?: { code: string; message: string } } };
const term = <T = TerminalView>(cookie: string, method: 'GET' | 'POST', url: string, body?: unknown) => api(ctx.app, cookie, method, url, body) as Promise<Res<T>>;
const view = async (cookie = rt1) => (await term(cookie, 'GET', '/api/room-terminal')).body;
const adminView = async (cookie = ctx.owner) => (await term<TerminalAdminView>(cookie, 'GET', '/api/room-terminals')).body;
const rooms = async (cookie: string) => (await term<TerminalBindOptions>(cookie, 'GET', '/api/room-terminal/rooms')).body;
const bindRoom = (cookie: string, key: string, code: string, replace?: boolean) =>
  term(cookie, 'POST', '/api/room-terminal/bind', { deviceKey: key, spaceId: spaceId[code], ...(replace === undefined ? {} : { replace }) });
const enter = () => checkinTag(ctx, seqTag('F', ++tagNo), { zone: 'female' });
/** 房态中心登记一位客人进这间房、派这位技师（稍后上钟：要到房核对） */
const register = async (code: string, techNo: string) => {
  const g = await enter();
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/register`, {
    clientKey: randomUUID(),
    itemId: foot,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'later',
    expectedTotal: 19800,
    tagCode: g.tagCode,
    technicianId: tech[techNo],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const room = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((x) => x.spaceId === spaceId[code])!;
  const s = room.guests.find((x) => x.tagCode === g.tagCode)!.sessions[0]!;
  return { ...g, sessionId: s.id };
};

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  foot = await addItem(ctx, { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  for (const no of ['01', '02', '03']) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  // 全店一个终端号（店主 2026-12-14），两台设备都用它登录
  rtId = await createStaff(ctx.sql, { username: 'rt0001', displayName: '包房终端号', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
  rt1 = withDevice(await login(ctx.app, 'rt0001'), k1);
  rt2 = withDevice(await login(ctx.app, 'rt0001'), k2);
  await allowAllRoomMatrix(ctx);
});
afterAll(async () => ctx.close());

test('账号与绑定', async ({ step }) => {
  await step('没绑房间：看得到「没绑」，什么都做不了；终端账号进不了别的页面，店员进不了终端', async () => {
    const v = await view();
    expect(v).toMatchObject({ terminal: null, room: null, sessions: [] });
    const bill = await term(rt1, 'GET', '/api/room-terminal/bill');
    expect(bill.status).toBe(409);
    expect(bill.body.error!.code).toBe('TERMINAL_NOT_BOUND');
    expect((await api(ctx.app, rt1, 'GET', '/api/room-center')).status).toBe(403);
    expect((await api(ctx.app, rt1, 'GET', '/api/clockroom')).status).toBe(403);
    expect((await api(ctx.app, rt1, 'GET', '/api/room-terminals')).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/room-terminal')).status).toBe(403);
  });
  await step('设备上先取房型、房号：只列技师房、按房态中心的房型分，终端号登录后能绑；店员进不来，店主不是终端号', async () => {
    const o = await rooms(rt1);
    expect(o.device).toMatchObject({ account: 'rt0001', canBind: true, blocked: null });
    expect(o.device.bindSecondsLeft).toBeGreaterThan(14 * 60);
    // 休息大厅的床位按排单独分组（JF17），叫法是位置的名字；「座位屏」2026-12-22 已废除，不再显示
    expect(o.types.map((t) => t.label)).toEqual(['足浴房', '休息大厅 · H2排']);
    expect(o.types[0]!.rooms.map((r) => [r.code, r.taken])).toEqual([
      ['F311', null],
      ['F312', null],
    ]);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/room-terminal/rooms')).status).toBe(403);
    expect((await rooms(ctx.owner)).device).toMatchObject({ canBind: false, blocked: 'not_terminal_account' });
  });
  await step('一个终端号绑多台设备：各选一间、钥匙进只发给终端接口的 Cookie；一间一台，换成这台要确认；不是终端号、不是技师房、钥匙不对的拦下', async () => {
    const ok = await bindRoom(rt1, k1, 'F311');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.room).toMatchObject({ code: 'F311' });
    expect(ok.body.terminal).toMatchObject({ byDevice: true });
    const res = await ctx.app.inject({ method: 'POST', url: '/api/room-terminal/bind', headers: { cookie: rt1 }, payload: { deviceKey: k1, spaceId: spaceId.F311 } });
    // 原样重提：认出原来那一行，不多绑一行，照样写 Cookie
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === 'yuzu_room_terminal')!;
    expect(cookie).toMatchObject({ value: k1, path: '/api/room-terminal', httpOnly: true, sameSite: 'Strict' });
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND space_id = ${spaceId.F311!}`).toHaveLength(1);
    // 库里只存摘要
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE device_hash = ${hashOf(k1)} AND staff_id = ${rtId}`).toHaveLength(1);

    const taken = await bindRoom(rt2, k2, 'F311');
    expect(taken.status).toBe(409);
    expect(taken.body.error!.code).toBe('TERMINAL_TAKEN');
    // 休息大厅的床位能绑（JF17），派对房这类不是技师服务的不能；报错里不再出现已废除的「座位屏」
    const party = await bindRoom(rt2, k2, 'X901');
    expect(party.body.error!.code).toBe('NOT_TECHNICIAN_ROOM');
    expect(party.body.error!.message).toMatch(/休息大厅的床位$/);
    expect((await bindRoom(ctx.owner, k2, 'F312')).body.error!.code).toBe('NOT_TERMINAL_ACCOUNT');
    expect((await bindRoom(rt2, 'short-key', 'F312')).status).toBe(400);
    expect((await bindRoom(ctx.clerk, k2, 'F312')).status).toBe(403);
    expect((await bindRoom(rt2, k2, 'F312')).status).toBe(200);

    // 同一个终端号的两台设备各看各的房间；同一个终端号的第三台设备（没绑过）、没带钥匙的都是没绑
    expect((await view(rt1)).room).toMatchObject({ code: 'F311' });
    expect((await view(rt2)).room).toMatchObject({ code: 'F312' });
    const third = withDevice(await login(ctx.app, 'rt0001'), randomBytes(32).toString('base64url'));
    expect((await view(third)).terminal).toBeNull();
    expect((await view(rt1.split(';')[0]!)).terminal).toBeNull();
    expect((await rooms(third)).types[0]!.rooms.map((r) => [r.code, r.taken?.online])).toEqual([
      ['F311', true],
      ['F312', true],
    ]);

    // 后台：两台都在、都是按设备绑的；终端号绑了 2 台；不能再在后台按账号绑
    const admin = await adminView();
    expect(admin.terminals.map((t) => [t.room.code, t.account, t.byDevice, t.online])).toEqual([
      ['F311', 'rt0001', true, true],
      ['F312', 'rt0001', true, true],
    ]);
    expect(admin.accounts).toEqual([{ id: rtId, username: 'rt0001', displayName: '包房终端号', devices: 2, legacyRoom: null }]);
    expect((await adminView(ctx.clerk)).accounts).toBeNull();
    expect((await term(ctx.owner, 'POST', '/api/room-terminals', { staffId: rtId, spaceId: spaceId.F311, note: '' })).status).toBe(404);
  });
  await step('登录久了要用终端号重新登录才能绑；原样重提不看登录时长；重新登录以后设备照旧认得自己的房间', async () => {
    const stale = withDevice(await login(ctx.app, 'rt0001'), randomBytes(32).toString('base64url'));
    await ageLogin(stale, 16);
    expect((await rooms(stale)).device).toMatchObject({ canBind: false, blocked: 'relogin', bindSecondsLeft: null });
    const r = await bindRoom(stale, randomBytes(32).toString('base64url'), 'F311', true);
    expect(r.status).toBe(409);
    expect(r.body.error!.code).toBe('TERMINAL_RELOGIN');
    // 设备 1 退出后又登录（新会话，钥匙还在）：照旧是 F311；登录久了以后原样重提那次绑定，按钥匙认出来算成功
    const again = withDevice(await login(ctx.app, 'rt0001'), k1);
    expect((await view(again)).room).toMatchObject({ code: 'F311' });
    await ageLogin(again, 60);
    expect((await bindRoom(again, k1, 'F311')).status).toBe(200);
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND device_hash = ${hashOf(k1)}`).toHaveLength(1);
  });
});

test('到房上钟', async ({ step }) => {
  let g: Awaited<ReturnType<typeof register>>;
  await step('派到这间房的钟出现在终端上；待上钟的不显示手牌号', async () => {
    g = await register('F311', '01');
    const s = (await view()).sessions.find((x) => x.id === g.sessionId)!;
    expect(s).toMatchObject({ status: 'waiting', techNo: '01', tagHint: '', plannedEnd: null, unitPrice: 19800, perClockMinutes: 90 });
    // 别的房间的终端看不到
    expect((await view(rt2)).sessions).toHaveLength(0);
  });
  await step('刷工牌认技师；别的技师、别的房间的终端、填错手牌都拦下；对上了开始计时', async () => {
    const t = await term<{ id: number; techNo: string }>(rt1, 'GET', '/api/room-terminal/technician?code=01');
    expect(t.body).toMatchObject({ id: tech['01'], techNo: '01' });
    const start = (cookie: string, technicianId: number, tagCode: string) => term(cookie, 'POST', `/api/room-terminal/sessions/${g.sessionId}/start`, { technicianId, tagCode });
    expect((await start(rt1, tech['02']!, g.tagCode)).body.error!.code).toBe('TECHNICIAN_MISMATCH');
    expect((await start(rt2, tech['01']!, g.tagCode)).body.error!.code).toBe('SESSION_NOT_IN_ROOM');
    expect((await start(rt1, tech['01']!, 'F059')).body.error!.code).toBe('TAG_MISMATCH');
    const ok = await start(rt1, tech['01']!, g.tagCode);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const s = ok.body.sessions.find((x) => x.id === g.sessionId)!;
    expect(s.status).toBe('serving');
    expect(s.tagHint).toBe(`••${g.tagCode.slice(-2)}`);
    expect(Date.parse(s.plannedEnd!) - Date.parse(s.startedAt!)).toBe(90 * 60_000);
    // 重提：已上钟
    expect((await start(rt1, tech['01']!, g.tagCode)).body.error!.code).toBe('SESSION_NOT_WAITING');
  });
  await step('加钟：原项目再加一钟，记到客人手牌；同一个操作编号原样重提不重复记账；价格对不上拒绝', async () => {
    const key = randomUUID();
    const wrong = await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/extend`, { clientKey: randomUUID(), expectedTotal: 100 });
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    const r = await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/extend`, { clientKey: key, expectedTotal: 19800 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const again = await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/extend`, { clientKey: key, expectedTotal: 19800 });
    expect(again.status).toBe(200);
    const s = again.body.sessions.find((x) => x.id === g.sessionId)!;
    expect(s).toMatchObject({ clocks: 2, minutes: 180 });
    const billRes = await term<TerminalBill>(rt1, 'GET', '/api/room-terminal/bill');
    expect(billRes.status, JSON.stringify(billRes.body)).toBe(200);
    const bill = billRes.body;
    expect(bill.lines).toHaveLength(2);
    expect(bill.total).toBe(39600);
    expect(bill.lines.every((l) => l.tagHint === `••${g.tagCode.slice(-2)}`)).toBe(true);
    // 别的房间的终端不能给这一张加钟
    expect((await term(rt2, 'POST', `/api/room-terminal/sessions/${g.sessionId}/extend`, { clientKey: randomUUID(), expectedTotal: 19800 })).body.error!.code).toBe('SESSION_NOT_IN_ROOM');
  });
  await step('暂停计时：原样重提不再暂停；暂停的时间顺延下钟；恢复后累计；钟房看得到', async () => {
    const before = (await view()).sessions.find((x) => x.id === g.sessionId)!;
    const key = randomUUID();
    const p = await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/pause`, { clientKey: key, reason: '客人去洗手间' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect((await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/pause`, { clientKey: key, reason: '客人去洗手间' })).status).toBe(200);
    expect((await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/pause`, { clientKey: randomUUID(), reason: '再停一次' })).body.error!.code).toBe('ALREADY_PAUSED');
    expect((await ctx.sql`SELECT count(*)::int AS n FROM technician_session_pauses WHERE session_id = ${g.sessionId}`)[0]!.n).toBe(1);
    // 假装暂停了 10 分钟
    await ctx.sql`UPDATE technician_sessions SET paused_at = paused_at - interval '10 minutes' WHERE id = ${g.sessionId}`;
    await ctx.sql`UPDATE technician_session_pauses SET paused_at = paused_at - interval '10 minutes' WHERE session_id = ${g.sessionId}`;
    expect((await adminView()).paused.map((x) => x.sessionId)).toEqual([g.sessionId]);
    const clock = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { sessions: { id: number; pausedAt: string | null; plannedEnd: string }[] };
    const cs = clock.sessions.find((x) => x.id === g.sessionId)!;
    expect(cs.pausedAt).not.toBeNull();
    expect(Date.parse(cs.plannedEnd) - Date.parse(before.plannedEnd!)).toBeGreaterThanOrEqual(10 * 60_000);
    const pauseId = (await view()).sessions.find((x) => x.id === g.sessionId)!.pauseId!;
    expect(pauseId).toBeGreaterThan(0);
    const rkey = randomUUID();
    const r = await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/resume`, { clientKey: rkey, pauseId, note: '' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/resume`, { clientKey: rkey, pauseId, note: '' })).status).toBe(200);
    const s = r.body.sessions.find((x) => x.id === g.sessionId)!;
    expect(s.pausedAt).toBeNull();
    expect(s.pausedSeconds).toBeGreaterThanOrEqual(600);
    expect(s.pausedSeconds).toBeLessThan(660);
    expect(Date.parse(s.plannedEnd!) - Date.parse(before.plannedEnd!)).toBeGreaterThanOrEqual(600_000);
  });
  await step('下钟时还在暂停：这一次暂停一并结束；记的实际分钟不算暂停的时间', async () => {
    expect((await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/pause`, { clientKey: randomUUID(), reason: '客人接电话' })).status).toBe(200);
    await ctx.sql`UPDATE technician_sessions SET paused_at = paused_at - interval '5 minutes', started_at = started_at - interval '60 minutes' WHERE id = ${g.sessionId}`;
    await ctx.sql`UPDATE technician_session_pauses SET paused_at = paused_at - interval '5 minutes' WHERE session_id = ${g.sessionId} AND resumed_at IS NULL`;
    const fin = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${g.sessionId}/finish`);
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    const [row] = await ctx.sql<{ pausedAt: string | null; pausedSeconds: number; status: string }[]>`SELECT paused_at, paused_seconds, status FROM technician_sessions WHERE id = ${g.sessionId}`;
    expect(row).toMatchObject({ pausedAt: null, status: 'done' });
    expect(row!.pausedSeconds).toBeGreaterThanOrEqual(900);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM technician_session_pauses WHERE session_id = ${g.sessionId} AND resumed_at IS NULL`)[0]!.n).toBe(0);
    const [ev] = await ctx.sql<{ detail: { minutes: number; pausedMinutes: number } }[]>`
      SELECT detail FROM technician_events WHERE session_id = ${g.sessionId} AND kind = 'finish' ORDER BY id DESC LIMIT 1`;
    // 上钟约 60 分钟，暂停约 15 分钟：记约 45 分钟
    expect(ev!.detail.pausedMinutes).toBe(15);
    expect(ev!.detail.minutes).toBeGreaterThanOrEqual(44);
    expect(ev!.detail.minutes).toBeLessThanOrEqual(46);
    expect((await view()).sessions.find((x) => x.id === g.sessionId)).toBeUndefined();
  });
});

describe('提成分钟不算暂停（BT2）', () => {
  it('sessionMinutes 减掉暂停的秒数，不会小于 0', () => {
    const start = '2026-12-09T10:00:00.000Z';
    const end = '2026-12-09T11:30:00.000Z';
    expect(sessionMinutes(start, end, end)).toBe(90);
    expect(sessionMinutes(start, end, end, 600)).toBe(80);
    expect(sessionMinutes(start, end, end, 100_000)).toBe(0);
  });
});

test('申请交钟房、钟房替终端恢复、呼叫服务', async ({ step }) => {
  let g: Awaited<ReturnType<typeof register>>;
  await step('提交申请：原样重提拿回原来那一条；同一张同一类没处理的不重复；钟房驳回要写原因，终端看得到；撤回', async () => {
    g = await register('F312', '02');
    const body = { clientKey: randomUUID(), sessionId: g.sessionId, kind: 'transfer', reason: '客人要求换技师', detail: '想换 03 号' };
    const r = await term(rt2, 'POST', '/api/room-terminal/requests', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.requests).toHaveLength(1);
    expect((await term(rt2, 'POST', '/api/room-terminal/requests', body)).body.requests).toHaveLength(1);
    expect((await term(rt2, 'POST', '/api/room-terminal/requests', { ...body, clientKey: randomUUID() })).body.error!.code).toBe('REQUEST_PENDING');
    expect((await term(rt2, 'POST', '/api/room-terminal/requests', { ...body, kind: 'void' })).body.error!.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await term(rt1, 'POST', '/api/room-terminal/requests', { ...body, clientKey: randomUUID() })).body.error!.code).toBe('SESSION_NOT_IN_ROOM');
    // 申请不改钟单
    expect((await view(rt2)).sessions.find((x) => x.id === g.sessionId)).toMatchObject({ techNo: '02', status: 'waiting' });
    const id = r.body.requests[0]!.id;
    expect((await adminView(ctx.clerk)).requests.map((x) => x.id)).toContain(id);
    expect((await term(ctx.clerk, 'POST', `/api/room-terminals/requests/${id}/handle`, { status: 'rejected', note: '' })).status).toBe(422);
    const rej = await term<TerminalAdminView>(ctx.clerk, 'POST', `/api/room-terminals/requests/${id}/handle`, { status: 'rejected', note: '03 号在钟上' });
    expect(rej.status, JSON.stringify(rej.body)).toBe(200);
    expect((await term(rt2, 'POST', `/api/room-terminal/requests/${id}/cancel`)).body.error!.code).toBe('REQUEST_HANDLED');
    expect((await view(rt2)).requests.find((x) => x.id === id)).toMatchObject({ status: 'rejected', handleNote: '03 号在钟上' });
    const v2 = await term(rt2, 'POST', '/api/room-terminal/requests', { ...body, clientKey: randomUUID(), kind: 'move_room', reason: '房间设施问题' });
    const id2 = v2.body.requests.find((x) => x.kind === 'move_room')!.id;
    expect((await term(rt2, 'POST', `/api/room-terminal/requests/${id2}/cancel`)).status).toBe(200);
    expect((await view(rt2)).requests.find((x) => x.id === id2)!.status).toBe('cancelled');
    // 终端不能处理申请
    expect((await api(ctx.app, rt2, 'POST', `/api/room-terminals/requests/${id2}/handle`, { status: 'done', note: '' })).status).toBe(403);
  });

  // 店主 2026-12-10（BT11）：退钟、加项目从终端去掉、由钟房直接办
  await step('退钟、加项目终端不能再提交；以前提交的那一条原样重提照旧拿回来，钟房照常能办', async () => {
    for (const kind of ['void', 'add_item'] as const) {
      const r = await term(rt2, 'POST', '/api/room-terminal/requests', { clientKey: randomUUID(), sessionId: g.sessionId, kind, reason: '客人临时有事', detail: '' });
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      expect(r.body.error!.code).toBe('REQUEST_KIND_CLOSED');
    }
    expect(await ctx.sql`SELECT 1 FROM room_terminal_requests WHERE session_id = ${g.sessionId} AND kind IN ('void', 'add_item')`).toHaveLength(0);
    // 2026-12-10 以前终端提交的退钟（库里已有、本机还在「结果待确认」）：原样重提拿回原来那一条，不报错
    const old = { clientKey: randomUUID(), sessionId: g.sessionId, kind: 'void', reason: '客人临时有事', detail: '' };
    const [t] = await ctx.sql<{ id: number; spaceId: number; storeId: number }[]>`SELECT id, space_id, store_id FROM room_terminals WHERE device_hash = ${hashOf(k2)} AND active`;
    const [row] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_terminal_requests (store_id, terminal_id, space_id, session_id, kind, reason, detail, client_key, created_by)
      VALUES (${t!.storeId}, ${t!.id}, ${t!.spaceId}, ${g.sessionId}, 'void', ${old.reason}, '', ${old.clientKey}, ${rtId}) RETURNING id`;
    const replay = await term(rt2, 'POST', '/api/room-terminal/requests', old);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.requests.find((x) => x.id === row!.id)).toMatchObject({ kind: 'void', status: 'pending' });
    const done = await term<TerminalAdminView>(ctx.clerk, 'POST', `/api/room-terminals/requests/${row!.id}/handle`, { status: 'done', note: '' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  });
  await step('钟房替终端恢复计时：要写说明；别的房间的终端不能恢复这一张', async () => {
    expect((await term(rt2, 'POST', `/api/room-terminal/sessions/${g.sessionId}/start`, { technicianId: tech['02'], tagCode: g.tagCode })).status).toBe(200);
    expect((await term(rt2, 'POST', `/api/room-terminal/sessions/${g.sessionId}/pause`, { clientKey: randomUUID(), reason: '客人临时休息' })).status).toBe(200);
    const pauseId = (await adminView()).paused.find((x) => x.sessionId === g.sessionId)!.pauseId;
    expect((await view(rt2)).sessions.find((x) => x.id === g.sessionId)!.pauseId).toBe(pauseId);
    expect((await term(rt1, 'POST', `/api/room-terminal/sessions/${g.sessionId}/resume`, { clientKey: randomUUID(), pauseId, note: '' })).body.error!.code).toBe('SESSION_NOT_IN_ROOM');
    expect((await term(ctx.clerk, 'POST', `/api/room-terminals/sessions/${g.sessionId}/resume`, { clientKey: randomUUID(), pauseId, note: '' })).body.error!.code).toBe('NOTE_REQUIRED');
    const r = await term<TerminalAdminView>(ctx.clerk, 'POST', `/api/room-terminals/sessions/${g.sessionId}/resume`, { clientKey: randomUUID(), pauseId, note: '技师忘了点' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.paused).toHaveLength(0);
    const [p] = await ctx.sql<{ resumeNote: string; resumedBy: number }[]>`SELECT resume_note, resumed_by FROM technician_session_pauses WHERE session_id = ${g.sessionId}`;
    expect(p).toMatchObject({ resumeNote: '钟房恢复：技师忘了点', resumedBy: ctx.clerkId });
  });

  // 重点观察：恢复请求只结束点名的那一次暂停；来源 PR #355 Codex 第 1 轮 P1
  await step('旧的恢复请求重提碰不到以后的暂停：终端那次没生效（钟房先恢复了）、钟房那次已恢复，重提都不结束新的一次', async () => {
    const old = (await ctx.sql<{ id: number }[]>`SELECT id FROM technician_session_pauses WHERE session_id = ${g.sessionId} ORDER BY id DESC LIMIT 1`)[0]!.id;
    // 终端点恢复时钟房已经先恢复了：算成功、不记编号
    const tkey = randomUUID();
    expect((await term(rt2, 'POST', `/api/room-terminal/sessions/${g.sessionId}/resume`, { clientKey: tkey, pauseId: Number(old), note: '' })).status).toBe(200);
    // 同一张钟又暂停了一次
    expect((await term(rt2, 'POST', `/api/room-terminal/sessions/${g.sessionId}/pause`, { clientKey: randomUUID(), reason: '客人接电话' })).status).toBe(200);
    const fresh = (await view(rt2)).sessions.find((x) => x.id === g.sessionId)!;
    expect(fresh.pauseId).not.toBe(Number(old));
    // 终端原样重提上次那一笔：照旧成功，但新的这一次还在暂停
    expect((await term(rt2, 'POST', `/api/room-terminal/sessions/${g.sessionId}/resume`, { clientKey: tkey, pauseId: Number(old), note: '' })).status).toBe(200);
    // 钟房那边上一次恢复的回答丢了、换个编号再点（还是指着旧的那一次）：说明已经结束，也不碰新的
    expect((await term(ctx.clerk, 'POST', `/api/room-terminals/sessions/${g.sessionId}/resume`, { clientKey: randomUUID(), pauseId: Number(old), note: '技师忘了点' })).body.error!.code).toBe(
      'NOT_PAUSED',
    );
    const still = (await view(rt2)).sessions.find((x) => x.id === g.sessionId)!;
    expect(still.pausedAt).not.toBeNull();
    expect(still.pauseId).toBe(fresh.pauseId);
    // 别的钟单的暂停编号不认
    expect((await term(rt2, 'POST', `/api/room-terminal/sessions/${g.sessionId}/resume`, { clientKey: randomUUID(), pauseId: 999999, note: '' })).status).toBe(404);
    // 指着新的那一次才恢复
    expect((await term(rt2, 'POST', `/api/room-terminal/sessions/${g.sessionId}/resume`, { clientKey: randomUUID(), pauseId: fresh.pauseId, note: '' })).status).toBe(200);
    expect((await view(rt2)).sessions.find((x) => x.id === g.sessionId)!.pausedAt).toBeNull();
  });
  await step('呼叫服务：只剩「呼叫服务顾问」一种（12.13 第 2 条）；没完成的不重复；原样重提拿回原来那一个；前台响应、完成；终端取消', async () => {
    expect((await term(rt2, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), target: 'bar', note: '' })).body.error!.code).toBe('CALL_TARGET_CLOSED');
    const body = { clientKey: randomUUID(), note: '续一壶茶' };
    const r = await term(rt2, 'POST', '/api/room-terminal/calls', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await term(rt2, 'POST', '/api/room-terminal/calls', body)).body.calls).toHaveLength(1);
    expect((await term(rt2, 'POST', '/api/room-terminal/calls', { ...body, clientKey: randomUUID() })).body.error!.code).toBe('CALL_OPEN');
    const id = r.body.calls[0]!.id;
    expect((await term<TerminalAdminView>(ctx.clerk, 'POST', `/api/room-terminals/calls/${id}/ack`)).status).toBe(200);
    expect((await view(rt2)).calls[0]).toMatchObject({ status: 'acked', ackedByName: '测试店员' });
    expect((await term(ctx.clerk, 'POST', `/api/room-terminals/calls/${id}/done`)).status).toBe(200);
    expect((await term(rt2, 'POST', `/api/room-terminal/calls/${id}/cancel`)).body.error!.code).toBe('CALL_CLOSED');
    const c2 = await term(rt2, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), target: 'service', note: '' });
    const id2 = c2.body.calls.find((x) => x.status === 'pending')!.id;
    expect(c2.body.calls.find((x) => x.id === id)).toMatchObject({ target: 'service', roomCode: 'F312' });
    // 别的终端不能取消
    expect((await term(rt1, 'POST', `/api/room-terminal/calls/${id2}/cancel`)).status).toBe(404);
    expect((await term(rt2, 'POST', `/api/room-terminal/calls/${id2}/cancel`)).status).toBe(200);
    expect((await adminView()).calls.find((x) => x.id === id2)!.status).toBe('cancelled');
  });
  await step('解绑以后终端什么都看不到；审计里有记录', async () => {
    const t = (await adminView()).terminals.find((x) => x.room.code === 'F311')!;
    expect((await term(ctx.owner, 'POST', `/api/room-terminals/${t.id}/unbind`)).status).toBe(200);
    expect((await view(rt1)).terminal).toBeNull();
    expect((await term(rt1, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), note: '' })).body.error!.code).toBe('TERMINAL_NOT_BOUND');
    const actions = (await ctx.sql<{ action: string }[]>`SELECT DISTINCT action FROM audit_logs WHERE action LIKE 'room_terminal_%'`).map((x) => x.action).sort();
    expect(actions).toEqual([
      'room_terminal_bind',
      'room_terminal_call',
      'room_terminal_pause',
      'room_terminal_request',
      'room_terminal_request_handled',
      'room_terminal_resume',
      'room_terminal_unbind',
    ]);
  });
});

test('12.13 第 1、2 条：终端下钟；呼叫弹窗的长轮询', async ({ step }) => {
  await step('终端下钟：解绑了的终端、店员拦下；下完技师业绩同步到钟房；重提当成功', async () => {
    // F312 上一组用例上了钟的那一张
    const g2 = { sessionId: (await view(rt2)).sessions.find((x) => x.status === 'serving')!.id };
    const fin = (cookie: string) => term(cookie, 'POST', `/api/room-terminal/sessions/${g2.sessionId}/finish`);
    // 解绑了的终端（上一条用例解绑了 F311）、店员都不能用终端的下钟
    expect((await fin(rt1)).status).toBeGreaterThanOrEqual(400);
    expect((await fin(ctx.clerk)).status).toBe(403);
    const r = await fin(rt2);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.sessions.find((x) => x.id === g2.sessionId)).toBeUndefined();
    const [row] = await ctx.sql<{ status: string }[]>`SELECT status FROM technician_sessions WHERE id = ${g2.sessionId}`;
    expect(row!.status).toBe('done');
    const ev = await ctx.sql`SELECT kind FROM technician_events WHERE session_id = ${g2.sessionId} AND kind = 'finish'`;
    expect(ev).toHaveLength(1);
    // 回答丢了原样重提：已经下了，当成功，不再记一次
    expect((await fin(rt2)).status).toBe(200);
    expect(await ctx.sql`SELECT kind FROM technician_events WHERE session_id = ${g2.sessionId} AND kind = 'finish'`).toHaveLength(1);
  });
  await step('长轮询：没变化就等着，终端一呼叫马上回来（0.5 秒内），带房号；没权限的看不到', async () => {
    type Live = import('../src/shared/room-terminal').ServiceCallLive;
    const first = await term<Live>(ctx.clerk, 'GET', '/api/room-terminals/calls/live?wait=0');
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect((await term<Live>(rt2, 'GET', '/api/room-terminals/calls/live?wait=0')).status).toBe(403);
    const t0 = Date.now();
    const waiting = term<Live>(ctx.clerk, 'GET', `/api/room-terminals/calls/live?wait=1&since=${first.body.version}`);
    await new Promise((r) => setTimeout(r, 300));
    const c = await term(rt2, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), note: '' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const calledAt = Date.now();
    const live = await waiting;
    expect(Date.now() - calledAt).toBeLessThan(500);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300);
    expect(live.body.version).not.toBe(first.body.version);
    expect(live.body.calls.find((x) => x.status === 'pending')).toMatchObject({ roomCode: 'F312', target: 'service' });
  });
});

test('换设备、换房间、旧做法（店主 2026-12-14：一个终端号绑多台设备）', async ({ step }) => {
  const newDevice = async () => {
    const key = randomBytes(32).toString('base64url');
    return { key, cookie: withDevice(await login(ctx.app, 'rt0001'), key) };
  };
  const activeSpaces = async (key: string) => (await ctx.sql<{ spaceId: string }[]>`SELECT space_id FROM room_terminals WHERE active AND device_hash = ${hashOf(key)}`).map((r) => Number(r.spaceId));

  await step('新设备选已有终端的房间：要确认，确认以后换成它、原来那台解绑；同一台设备再选别的房间就是换房间', async () => {
    const d = await newDevice();
    expect((await bindRoom(d.cookie, d.key, 'F312')).body.error!.code).toBe('TERMINAL_TAKEN');
    const r = await bindRoom(d.cookie, d.key, 'F312', true);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await view(rt2)).terminal).toBeNull();
    expect((await view(d.cookie)).room).toMatchObject({ code: 'F312' });
    // F311 上面解绑了、空着：这台设备点「换房间」换过去（页面为这次绑定新生成一把钥匙，Cookie 里还是上一把），F312 空出来、不留一台虚的
    const devicesBefore = (await adminView()).accounts!.find((a) => a.username === 'rt0001')!.devices;
    expect((await bindRoom(d.cookie, d.key, 'F311')).body.error!.code).toBe('BIND_KEY_USED');
    const moveKey = randomBytes(32).toString('base64url');
    const mv = await ctx.app.inject({ method: 'POST', url: '/api/room-terminal/bind', headers: { cookie: d.cookie }, payload: { deviceKey: moveKey, spaceId: spaceId.F311, replace: false } });
    expect(mv.statusCode, mv.body).toBe(200);
    expect(mv.cookies.find((c) => c.name === 'yuzu_room_terminal')!.value).toBe(moveKey);
    const moved = withDevice(d.cookie.split(';')[0]!, moveKey);
    expect((await view(moved)).room).toMatchObject({ code: 'F311' });
    expect(await activeSpaces(d.key)).toEqual([]);
    expect(await activeSpaces(moveKey)).toEqual([spaceId.F311]);
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND space_id = ${spaceId.F312!}`).toHaveLength(0);
    expect((await adminView()).accounts!.find((a) => a.username === 'rt0001')!.devices).toBe(devicesBefore);
    // 再选自己现在这一间（又一把新钥匙）：什么都不改，Cookie 照旧是现在这把
    const fresh = randomBytes(32).toString('base64url');
    const same = await ctx.app.inject({ method: 'POST', url: '/api/room-terminal/bind', headers: { cookie: moved }, payload: { deviceKey: fresh, spaceId: spaceId.F311, replace: false } });
    expect(same.statusCode, same.body).toBe(200);
    expect(same.cookies.find((c) => c.name === 'yuzu_room_terminal')!.value).toBe(moveKey);
    expect(await activeSpaces(moveKey)).toEqual([spaceId.F311]);
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE device_hash = ${hashOf(fresh)}`).toHaveLength(0);
    // 原样重提：换房间那一次照旧算成功；换房间以前那一次（F312，已经解绑）明确拒绝，不再绑回去
    expect((await bindRoom(moved, moveKey, 'F311')).status).toBe(200);
    expect((await bindRoom(moved, d.key, 'F312', true)).body.error!.code).toBe('BIND_ENDED');
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND space_id = ${spaceId.F312!}`).toHaveLength(0);
    const audits = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'room_terminal_bind' ORDER BY id DESC LIMIT 2`;
    expect(audits[0]!.detail).toMatchObject({ byDevice: true, movedFrom: spaceId.F312 });
    expect(audits[1]!.detail).toMatchObject({ byDevice: true, replacedLegacy: false });
  });
  await step('旧做法（后台按账号绑的）照旧能用、不用设备钥匙；那个账号不能再绑设备；终端号的设备确认替换以后，旧账号什么都看不到', async () => {
    const oldId = await createStaff(ctx.sql, { username: 'rt312old', displayName: '终端 F312（旧）', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`INSERT INTO room_terminals (staff_id, space_id, note, created_by) VALUES (${oldId}, ${spaceId.F312!}, '旧平板', ${ctx.ownerId})`;
    const old = await login(ctx.app, 'rt312old');
    expect((await view(old)).terminal).toMatchObject({ byDevice: false, note: '旧平板' });
    expect((await view(old)).room).toMatchObject({ code: 'F312' });
    expect((await rooms(old)).device).toMatchObject({ canBind: false, blocked: 'legacy' });
    expect((await bindRoom(old, randomBytes(32).toString('base64url'), 'F311', true)).body.error!.code).toBe('LEGACY_BINDING');
    const admin = await adminView();
    expect(admin.terminals.find((t) => t.room.code === 'F312')).toMatchObject({ byDevice: false, account: 'rt312old' });
    expect(admin.accounts!.find((a) => a.username === 'rt312old')).toMatchObject({ devices: 0, legacyRoom: 'F312 · 合成足浴二号' });

    const d = await newDevice();
    expect((await rooms(d.cookie)).types[0]!.rooms.find((r) => r.code === 'F312')!.taken).toMatchObject({ legacy: true });
    expect((await bindRoom(d.cookie, d.key, 'F312', true)).status).toBe(200);
    expect((await view(old)).terminal).toBeNull();
    expect((await rooms(old)).device).toMatchObject({ canBind: true, blocked: null });
    const [audit] = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'room_terminal_bind' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ byDevice: true, replacedLegacy: true });
  });
  await step('两台设备同时选同一间空房：一台绑上，另一台明确拒绝（换成这台要确认），只留一行', async () => {
    const t = (await adminView()).terminals.find((x) => x.room.code === 'F311')!;
    expect((await term(ctx.owner, 'POST', `/api/room-terminals/${t.id}/unbind`)).status).toBe(200);
    const [a, b] = [await newDevice(), await newDevice()];
    const res = await Promise.all([bindRoom(a.cookie, a.key, 'F311'), bindRoom(b.cookie, b.key, 'F311')]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(res.find((r) => r.status === 409)!.body.error!.code).toBe('TERMINAL_TAKEN');
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND space_id = ${spaceId.F311!}`).toHaveLength(1);
  });
  await step('一次绑定生效以后被另一台换下：那一次原样重提（回复没收到）明确拒绝，不再把后来那台挤掉', async () => {
    const [x, y] = [await newDevice(), await newDevice()];
    expect((await bindRoom(x.cookie, x.key, 'F311', true)).status).toBe(200);
    expect((await bindRoom(y.cookie, y.key, 'F311', true)).status).toBe(200);
    const again = await bindRoom(x.cookie, x.key, 'F311', true);
    expect(again.status).toBe(409);
    expect(again.body.error!.code).toBe('BIND_ENDED');
    expect((await view(y.cookie)).room).toMatchObject({ code: 'F311' });
    expect((await view(x.cookie)).terminal).toBeNull();
    expect(await activeSpaces(y.key)).toEqual([spaceId.F311]);
    expect(await activeSpaces(x.key)).toEqual([]);
  });
});

test('包房终端与前厅部技师权限收敛（店主 2026-12-30，迁移 1188）', async ({ step }) => {
  await step('前厅部仅保留并向员工开放技师预约，钟房/技师管理/候钟大屏/包房终端均 403；餐饮与男宾包房终端均 403；康美与保健照旧放行', async () => {
    const frontLead = await hireStaff(ctx, 'rt_front_lead', 'front.lead', '前厅负责人');
    const frontStaff = await hireStaff(ctx, 'rt_front_staff', 'front.staff', '前厅员工');
    const diningStaff = await hireStaff(ctx, 'rt_dining_staff', 'dining.staff', '餐饮员工');
    const maleStaff = await hireStaff(ctx, 'rt_male_staff', 'male.staff', '男宾员工');
    const kangmeiStaff = await hireStaff(ctx, 'rt_kangmei_staff', 'kangmei.staff', '康美员工');
    const wellnessStaff = await hireStaff(ctx, 'rt_wellness_staff', 'wellness.staff', '保健员工');

    // 前厅负责人与员工：技师预约 200；钟房/技师管理/候钟大屏均 403
    for (const u of [frontLead, frontStaff]) {
      expect((await api(ctx.app, u.cookie, 'GET', '/api/tech-bookings')).status, u.name).toBe(200);
      expect((await api(ctx.app, u.cookie, 'GET', '/api/clockroom')).status, u.name).toBe(403);
      expect((await api(ctx.app, u.cookie, 'GET', '/api/technician-admin')).status, u.name).toBe(403);
      expect((await api(ctx.app, u.cookie, 'GET', '/api/tech-board')).status, u.name).toBe(403);
    }

    // 用新设备绑定 F311 并发起一条包房呼叫，校验仅康美/钟房可查看与响应，前厅/餐饮/男宾全部拒绝
    const devKey = randomBytes(32).toString('base64url');
    const devCookie = withDevice(await login(ctx.app, 'rt0001'), devKey);
    expect((await bindRoom(devCookie, devKey, 'F311', true)).status).toBe(200);
    const callRes = await term(devCookie, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), note: '权限收敛验证' });
    expect(callRes.status, JSON.stringify(callRes.body)).toBe(200);
    const callId = callRes.body.calls.find((c) => c.status === 'pending')!.id;

    for (const u of [frontLead, frontStaff, diningStaff, maleStaff]) {
      expect((await api(ctx.app, u.cookie, 'GET', '/api/room-terminals')).status, `${u.name} list`).toBe(403);
      expect((await api(ctx.app, u.cookie, 'GET', '/api/room-terminals/calls/live?wait=0')).status, `${u.name} live`).toBe(403);
      expect((await api(ctx.app, u.cookie, 'POST', `/api/room-terminals/calls/${callId}/ack`, {})).status, `${u.name} ack`).toBe(403);
      expect((await api(ctx.app, u.cookie, 'GET', '/api/guest-massage/devices')).status, `${u.name} devices`).toBe(403);
      expect((await api(ctx.app, u.cookie, 'GET', '/api/guest-massage/admin')).status, `${u.name} gm-admin`).toBe(403);
    }

    // 康美部：包房终端、实时呼叫、响应/完成、免登设备列表均放行
    expect((await api(ctx.app, kangmeiStaff.cookie, 'GET', '/api/room-terminals')).status).toBe(200);
    expect((await api(ctx.app, kangmeiStaff.cookie, 'GET', '/api/room-terminals/calls/live?wait=0')).status).toBe(200);
    expect((await api(ctx.app, kangmeiStaff.cookie, 'GET', '/api/guest-massage/devices')).status).toBe(200);
    expect((await api(ctx.app, kangmeiStaff.cookie, 'POST', `/api/room-terminals/calls/${callId}/ack`, {})).status).toBe(200);
    expect((await api(ctx.app, kangmeiStaff.cookie, 'POST', `/api/room-terminals/calls/${callId}/done`, {})).status).toBe(200);

    // 保健部：包房终端与双 APK 管理查看均放行
    expect((await api(ctx.app, wellnessStaff.cookie, 'GET', '/api/room-terminals')).status).toBe(200);
    expect((await api(ctx.app, wellnessStaff.cookie, 'GET', '/api/guest-massage/admin')).status).toBe(200);
  });
});

// 重点观察：康美部响应包房呼叫后允许终端再次呼叫且不可再取消已响应呼叫，并确保呼叫记录随包房订单周期刷新清空；到期 2027-03-01
test('包房钟控呼叫联动：康美响应后即可再次呼叫，呼叫记录跟随订单周期刷新清空', async ({ step }) => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const roomState = async (code: string) => ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.spaceId === spaceId[code])!;
  const resetRoomToIdle = async (code: string) => {
    let r = await roomState(code);
    if (r.guests.length > 0) {
      for (const g of r.guests) {
        for (const s of g.sessions) {
          if (s.status === 'waiting') {
            expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/void`, { reason: '测试清房' })).status).toBe(200);
          } else if (s.status === 'serving') {
            expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
          }
        }
      }
      r = await roomState(code);
      if (r.guests.length > 0) {
        const pv = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId[code]}/checkout-preview`)).body as { unpaidTotal: number; roomFee: { amount: number } | null };
        expect(
          (
            await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/checkout`, {
              clientKey: randomUUID(),
              expectedVersion: r.version,
              seenUnpaid: pv.unpaidTotal,
              inHouse: true,
              seenRoomFee: pv.roomFee?.amount ?? null,
            })
          ).status,
        ).toBe(200);
      }
    }
    r = await roomState(code);
    if (r.status === 'dirty') {
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/cleaned`, { clientKey: randomUUID(), expectedVersion: r.version })).status).toBe(200);
      r = await roomState(code);
    }
    if (r.status === 'inspect') {
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/inspected`, { clientKey: randomUUID(), expectedVersion: r.version })).status).toBe(200);
    }
  };

  let devCookie = '';
  let order1: Awaited<ReturnType<typeof register>>;

  await step('同订单内：待响应拦重复呼叫，康美响应后不可再取消且立即允许再次呼叫并累计本单次数', async () => {
    await resetRoomToIdle('F311');
    const devKey = randomBytes(32).toString('base64url');
    devCookie = withDevice(await login(ctx.app, 'rt0001'), devKey);
    expect((await bindRoom(devCookie, devKey, 'F311', true)).status).toBe(200);

    await sleep(5);
    order1 = await register('F311', '01');
    const initView = await view(devCookie);
    expect(initView.orderActive).toBe(true);
    expect(initView.calls).toHaveLength(0);

    // 第 1 次呼叫：pending 期间拒绝重复呼叫
    const c1 = await term(devCookie, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), note: '' });
    expect(c1.status, JSON.stringify(c1.body)).toBe(200);
    const id1 = c1.body.calls[0]!.id;
    expect((await term(devCookie, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), note: '' })).body.error!.code).toBe('CALL_OPEN');

    // 康美部点「响应」（acked）：终端不能再取消已响应呼叫，且立刻可以发起第 2 次呼叫
    expect((await term<TerminalAdminView>(ctx.clerk, 'POST', `/api/room-terminals/calls/${id1}/ack`)).status).toBe(200);
    expect((await term(devCookie, 'POST', `/api/room-terminal/calls/${id1}/cancel`)).body.error!.code).toBe('CALL_CLOSED');

    const c2 = await term(devCookie, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), note: '' });
    expect(c2.status, JSON.stringify(c2.body)).toBe(200);
    const id2 = c2.body.calls.find((c) => c.status === 'pending')!.id;
    expect(id2).not.toBe(id1);
    expect(c2.body.calls.map((c) => c.id)).toEqual([id2, id1]);

    // 康美部响应第 2 次后，本单累计留存 2 条呼叫记录
    expect((await term<TerminalAdminView>(ctx.clerk, 'POST', `/api/room-terminals/calls/${id2}/ack`)).status).toBe(200);
    const afterTwo = await view(devCookie);
    expect(afterTwo.orderActive).toBe(true);
    expect(afterTwo.calls.map((c) => [c.id, c.status])).toEqual([
      [id2, 'acked'],
      [id1, 'acked'],
    ]);
  });

  await step('退房结束订单后立即清空上一单呼叫记录；空房新呼叫响应后在开新单时自动清空', async () => {
    expect((await term(devCookie, 'POST', `/api/room-terminal/sessions/${order1.sessionId}/start`, { technicianId: tech['01'], tagCode: order1.tagCode })).status).toBe(200);
    expect((await term(devCookie, 'POST', `/api/room-terminal/sessions/${order1.sessionId}/finish`)).status).toBe(200);
    await sleep(5);
    const beforeCo = await roomState('F311');
    const pv = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.F311}/checkout-preview`)).body as { unpaidTotal: number; roomFee: { amount: number } | null };
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.F311}/checkout`, {
          clientKey: randomUUID(),
          expectedVersion: beforeCo.version,
          seenUnpaid: pv.unpaidTotal,
          inHouse: true,
          seenRoomFee: pv.roomFee?.amount ?? null,
        })
      ).status,
    ).toBe(200);

    // 退房后：上一单 2 条已响应呼叫记录立刻清空
    const afterCo = await view(devCookie);
    expect(afterCo.orderActive).toBe(false);
    expect(afterCo.calls).toHaveLength(0);

    // 清洁并查房转空闲后，空房发起 1 次呼叫并由康美响应，空房阶段仍能看到「已完成响应」反馈
    await resetRoomToIdle('F311');
    await sleep(5);
    const idleCall = await term(devCookie, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), note: '' });
    expect(idleCall.status, JSON.stringify(idleCall.body)).toBe(200);
    const idleCallId = idleCall.body.calls[0]!.id;
    expect((await term<TerminalAdminView>(ctx.clerk, 'POST', `/api/room-terminals/calls/${idleCallId}/ack`)).status).toBe(200);
    const idleView = await view(devCookie);
    expect(idleView.orderActive).toBe(false);
    expect(idleView.calls.map((c) => [c.id, c.status])).toEqual([[idleCallId, 'acked']]);

    // 下一笔新订单入房后，空房阶段的旧呼叫记录自动清空，新单从 0 次起计
    await sleep(5);
    await register('F311', '02');
    const nextOrderView = await view(devCookie);
    expect(nextOrderView.orderActive).toBe(true);
    expect(nextOrderView.calls).toHaveLength(0);
  });
});

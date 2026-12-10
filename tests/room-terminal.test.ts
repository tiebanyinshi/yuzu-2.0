// 包房技师终端第 1 批（店主 2026-12-09，docs/ROOM_TERMINAL.md）的服务端用例：
//   绑定（只认「包房终端」账号、技师房，一个账号一间、一间一台）；终端只能看、只能操作绑的那一间；
//   到房上钟（刷工牌的技师、这间房的钟、当面核对手牌）；加钟（与房态续钟同一套，原样重提不重复记账）；
//   暂停计时（顺延下钟、不算提成分钟、下钟时自动结束、钟房替终端恢复）；申请交钟房（BT1）；呼叫服务；只读账单。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TerminalAdminView, TerminalBill, TerminalOrderMenu, TerminalView } from '../src/shared/room-terminal';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { createStaff } from '../src/server/modules/staff';
import { sessionMinutes } from '../src/server/modules/commission';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
let rt1 = '';
let rt2 = '';
let rt1Id = 0;
let rt2Id = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F311,足浴,2,合成足浴一号,,合成 F311,',
  'L3,F,F312,足浴,2,合成足浴二号,,合成 F312,',
  'L2,H,H201,休息大厅,1,合成大厅床位 201,,合成 H201,',
].join('\r\n');

type Res<T> = { status: number; body: T & { error?: { code: string; message: string } } };
const term = <T = TerminalView>(cookie: string, method: 'GET' | 'POST', url: string, body?: unknown) => api(ctx.app, cookie, method, url, body) as Promise<Res<T>>;
const view = async (cookie = rt1) => (await term(cookie, 'GET', '/api/room-terminal')).body;
const adminView = async (cookie = ctx.owner) => (await term<TerminalAdminView>(cookie, 'GET', '/api/room-terminals')).body;
const enter = async () => {
  tagNo += 1;
  const tagCode = `F${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: (r.body.visits as { id: number }[])[0]!.id, tagCode };
};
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
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  for (const no of ['01', '02', '03']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  rt1Id = await createStaff(ctx.sql, { username: 'rt311', displayName: '终端 F311', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
  rt2Id = await createStaff(ctx.sql, { username: 'rt312', displayName: '终端 F312', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
  rt1 = await login(ctx.app, 'rt311');
  rt2 = await login(ctx.app, 'rt312');
});
afterAll(async () => ctx.close());

describe('账号与绑定', () => {
  it('没绑房间：看得到「没绑」，什么都做不了；终端账号进不了别的页面，店员进不了终端', async () => {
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

  it('只能绑「包房终端」账号与技师房；一个账号一间、一间一台；店员不能绑', async () => {
    const bindable = (await adminView()).bindable!;
    expect(bindable.accounts.map((a) => a.username).sort()).toEqual(['rt311', 'rt312']);
    expect(bindable.rooms.map((r) => r.code)).toEqual(expect.arrayContaining(['F311', 'F312']));
    expect(bindable.rooms.map((r) => r.code)).not.toContain('H201');
    const bind = (staffId: number, code: string, cookie = ctx.owner) => term<TerminalAdminView>(cookie, 'POST', '/api/room-terminals', { staffId, spaceId: spaceId[code], note: '小米平板 #1' });
    expect((await bind(ctx.clerkId, 'F311')).status).toBe(422);
    expect((await bind(rt1Id, 'H201')).status).toBe(422);
    expect((await bind(rt1Id, 'F311', ctx.clerk)).status).toBe(403);
    const ok = await bind(rt1Id, 'F311');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.terminals).toHaveLength(1);
    expect((await bind(rt1Id, 'F312')).body.error!.code).toBe('TERMINAL_TAKEN');
    expect((await bind(rt2Id, 'F311')).body.error!.code).toBe('TERMINAL_TAKEN');
    expect((await bind(rt2Id, 'F312')).status).toBe(200);
    const v = await view();
    expect(v.terminal).toMatchObject({ note: '小米平板 #1' });
    expect(v.room).toMatchObject({ code: 'F311' });
    // 取过数据就算在线
    expect((await adminView()).terminals.find((t) => t.room.code === 'F311')!.online).toBe(true);
  });
});

describe('到房上钟', () => {
  let g: Awaited<ReturnType<typeof register>>;
  it('派到这间房的钟出现在终端上；待上钟的不显示手牌号', async () => {
    g = await register('F311', '01');
    const s = (await view()).sessions.find((x) => x.id === g.sessionId)!;
    expect(s).toMatchObject({ status: 'waiting', techNo: '01', tagHint: '', plannedEnd: null, unitPrice: 19800, perClockMinutes: 90 });
    // 别的房间的终端看不到
    expect((await view(rt2)).sessions).toHaveLength(0);
  });

  it('刷工牌认技师；别的技师、别的房间的终端、填错手牌都拦下；对上了开始计时', async () => {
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

  it('加钟：原项目再加一钟，记到客人手牌；同一个操作编号原样重提不重复记账；价格对不上拒绝', async () => {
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

  it('暂停计时：原样重提不再暂停；暂停的时间顺延下钟；恢复后累计；钟房看得到', async () => {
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

  it('下钟时还在暂停：这一次暂停一并结束；记的实际分钟不算暂停的时间', async () => {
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

describe('申请交钟房、钟房替终端恢复、呼叫服务', () => {
  let g: Awaited<ReturnType<typeof register>>;
  it('提交申请：原样重提拿回原来那一条；同一张同一类没处理的不重复；钟房驳回要写原因，终端看得到；撤回', async () => {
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
    const v2 = await term(rt2, 'POST', '/api/room-terminal/requests', { ...body, clientKey: randomUUID(), kind: 'void', reason: '客人临时有事' });
    const id2 = v2.body.requests.find((x) => x.kind === 'void')!.id;
    expect((await term(rt2, 'POST', `/api/room-terminal/requests/${id2}/cancel`)).status).toBe(200);
    expect((await view(rt2)).requests.find((x) => x.id === id2)!.status).toBe('cancelled');
    // 终端不能处理申请
    expect((await api(ctx.app, rt2, 'POST', `/api/room-terminals/requests/${id2}/handle`, { status: 'done', note: '' })).status).toBe(403);
  });

  it('钟房替终端恢复计时：要写说明；别的房间的终端不能恢复这一张', async () => {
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
  it('旧的恢复请求重提碰不到以后的暂停：终端那次没生效（钟房先恢复了）、钟房那次已恢复，重提都不结束新的一次', async () => {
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

  it('呼叫服务：同一处没完成的不重复；原样重提拿回原来那一个；前台响应、完成；终端取消', async () => {
    const body = { clientKey: randomUUID(), target: 'bar', note: '续一壶茶' };
    const r = await term(rt2, 'POST', '/api/room-terminal/calls', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await term(rt2, 'POST', '/api/room-terminal/calls', body)).body.calls).toHaveLength(1);
    expect((await term(rt2, 'POST', '/api/room-terminal/calls', { ...body, clientKey: randomUUID() })).body.error!.code).toBe('CALL_OPEN');
    const id = r.body.calls[0]!.id;
    expect((await term<TerminalAdminView>(ctx.clerk, 'POST', `/api/room-terminals/calls/${id}/ack`)).status).toBe(200);
    expect((await view(rt2)).calls[0]).toMatchObject({ status: 'acked', ackedByName: '测试店员' });
    expect((await term(ctx.clerk, 'POST', `/api/room-terminals/calls/${id}/done`)).status).toBe(200);
    expect((await term(rt2, 'POST', `/api/room-terminal/calls/${id}/cancel`)).body.error!.code).toBe('CALL_CLOSED');
    const c2 = await term(rt2, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), target: 'cleaning', note: '' });
    const id2 = c2.body.calls.find((x) => x.target === 'cleaning')!.id;
    // 别的终端不能取消
    expect((await term(rt1, 'POST', `/api/room-terminal/calls/${id2}/cancel`)).status).toBe(404);
    expect((await term(rt2, 'POST', `/api/room-terminal/calls/${id2}/cancel`)).status).toBe(200);
    expect((await adminView()).calls.find((x) => x.id === id2)!.status).toBe('cancelled');
  });

  it('解绑以后终端什么都看不到；审计里有记录', async () => {
    const t = (await adminView()).terminals.find((x) => x.room.code === 'F311')!;
    expect((await term(ctx.owner, 'POST', `/api/room-terminals/${t.id}/unbind`)).status).toBe(200);
    expect((await view(rt1)).terminal).toBeNull();
    expect((await term(rt1, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), target: 'front', note: '' })).body.error!.code).toBe('TERMINAL_NOT_BOUND');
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

describe('茶水点单（第 2 批）', () => {
  const dish: Record<string, number> = {};
  const menu = async (cookie = rt2) => (await term<TerminalOrderMenu>(cookie, 'GET', '/api/room-terminal/order-menu')).body;
  const order = (body: Record<string, unknown>, cookie = rt2) => term(cookie, 'POST', '/api/room-terminal/orders', { clientKey: randomUUID(), ...body });

  beforeAll(async () => {
    const station: Record<string, number> = {};
    for (const name of ['热菜', '水吧', '果吧']) {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
      station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
    }
    for (const [name, category, st, price] of [
      ['宫保鸡丁', '热菜', '热菜', 4800],
      ['柠檬茶', '饮品', '水吧', 1800],
      ['果盘', '水果', '果吧', 3800],
    ] as const) {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, price });
      dish[name] = r.body.items.find((i: { name: string }) => i.name === name).id;
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/items', { items: [{ id: dish[name], stationId: station[st] }] })).status).toBe(200);
    }
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
  });

  it('菜单只有这间房开放的水吧、果吧；店员与没绑房间的终端点不了', async () => {
    const m = await menu();
    expect(m.outlets).toEqual(['water', 'fruit']);
    expect(m.dishes.map((d) => d.name).sort()).toEqual(['果盘', '柠檬茶']);
    expect(m.dishes.find((d) => d.name === '柠檬茶')).toMatchObject({ outlet: 'water', price: 1800, remaining: null });
    expect(m.orders).toEqual([]);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/room-terminal/orders', {})).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/room-terminal/order-menu')).status).toBe(403);
    expect((await order({ outlet: 'water', lines: [{ itemId: dish['柠檬茶'], quantity: 1 }], expectedTotal: 1800 }, rt1)).body.error!.code).toBe('TERMINAL_NOT_BOUND');
  });

  it('点水吧：挂到房里客人的手牌、出品单送到这间房；原样重提不重复；手牌只露后两位', async () => {
    const room = ((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((x) => x.spaceId === spaceId['F312'])!;
    expect(room.guests.length).toBeGreaterThan(0);
    const m = await menu();
    expect(m.tagHint).toMatch(/^••\d{2}$/);
    const body = { clientKey: randomUUID(), outlet: 'water', lines: [{ itemId: dish['柠檬茶'], quantity: 2, note: '少冰' }], orderNote: '客人在泡脚', expectedTotal: 3600 };
    const r = await term(rt2, 'POST', '/api/room-terminal/orders', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await term(rt2, 'POST', '/api/room-terminal/orders', body)).status).toBe(200);
    const after = await menu();
    expect(after.orders).toHaveLength(1);
    expect(after.orders[0]).toMatchObject({ outlet: 'water', total: 3600, lines: [{ name: '柠檬茶', quantity: 2, amount: 3600, voided: false }] });
    const rows = await ctx.sql<{ staffId: number; tagCode: string; roomCode: string }[]>`
      SELECT o.staff_id, h.code AS tag_code, o.room_code FROM room_orders o JOIN visits v ON v.id = o.visit_id JOIN hand_tags h ON h.id = v.tag_id`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ staffId: rt2Id, roomCode: 'F312' });
    expect(m.tagHint!.slice(-2)).toBe(rows[0]!.tagCode.slice(-2));
    const kitchen = await ctx.sql<{ deliverTo: string; note: string; orderNote: string | null }[]>`SELECT deliver_to, note, order_note FROM kitchen_items ORDER BY id`;
    expect(kitchen).toEqual([{ deliverTo: '房 F312', note: '少冰', orderNote: '客人在泡脚' }]);
    // 账单上看得到（只读账单）
    expect((await term<TerminalBill>(rt2, 'GET', '/api/room-terminal/bill')).body.lines.map((l) => l.name)).toContain('柠檬茶');
  });

  it('价格对不上、别的出品口的菜、热菜都拒绝，什么都不记', async () => {
    const before = (await menu()).orders.length;
    const price = await order({ outlet: 'water', lines: [{ itemId: dish['柠檬茶'], quantity: 1 }], expectedTotal: 1 });
    expect(price.status).toBe(409);
    expect((await order({ outlet: 'water', lines: [{ itemId: dish['果盘'], quantity: 1 }], expectedTotal: 3800 })).body.error!.code).toBe('ROOM_ORDER_OUTLET');
    expect((await order({ outlet: 'water', lines: [{ itemId: dish['宫保鸡丁'], quantity: 1 }], expectedTotal: 4800 })).body.error!.code).toBe('ROOM_ORDER_OUTLET');
    expect((await menu()).orders).toHaveLength(before);
  });

  it('这间房关了果吧：菜单里没有果吧，点果吧拒绝', async () => {
    expect((await ctx.sql`UPDATE spaces SET order_outlets = ARRAY['water']::text[] WHERE id = ${spaceId['F312']!}`).count).toBe(1);
    const m = await menu();
    expect(m.outlets).toEqual(['water']);
    expect(m.dishes.map((d) => d.name)).toEqual(['柠檬茶']);
    expect((await order({ outlet: 'fruit', lines: [{ itemId: dish['果盘'], quantity: 1 }], expectedTotal: 3800 })).body.error!.code).toBe('ROOM_ORDER_CLOSED');
    await ctx.sql`UPDATE spaces SET order_outlets = NULL WHERE id = ${spaceId['F312']!}`;
  });
});

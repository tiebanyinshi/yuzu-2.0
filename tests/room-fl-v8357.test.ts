// 重点观察：只登记休息、没有钟单时不能误报已下钟；到期 2027-01-18；来源 PR #204
// 8.3.57 一线几条按需求方（店主 2026-12-04，docs/PENDING_DECISIONS.md FL3–FL5，设计见 docs/ROOM_FL_V8357.md）的服务端用例：
//   房11（FL5）休息大厅床位显示休息客人；房2（FL3）排队的钟；房5（FL4）改已做完的安排与安排记录（房4）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ArrangementRecord, RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import { shiftDate } from '../src/shared/labels';
import type { SpaceLedger } from '../src/shared/spaces';
import { sweepQueuedClocks } from '../src/server/modules/room-center-queue';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
let ear = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S401,SPA,1,合成SPA 一号,,合成 S401,',
  'L3,S,S402,SPA,1,合成SPA 二号,,合成 S402,',
  'L2,H,H401,休息大厅,1,合成大厅床位一,,合成 H401,',
  'L2,H,H402,休息大厅,1,合成大厅床位二,,合成 H402,',
  'L2,H,H403,休息大厅,1,合成大厅床位三,,合成 H403,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const enter = async () => {
  tagNo += 1;
  const tagCode = `Q${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: (r.body.visits as { id: number }[])[0]!.id, tagCode };
};
const register = (code: string, body: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, 'register'), {
    clientKey: randomUUID(),
    itemId: foot,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'now',
    expectedTotal: 19800,
    ...body,
  });
const rest = (code: string, tagCode: string, key = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', on(code, 'rest'), { clientKey: key, tagCode });
const act = async (code: string, action: string, body: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, action), { clientKey: randomUUID(), expectedVersion: (await room(code)).version, ...body });
const finish = (sessionId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`);
const preview = async (code: string) => (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
const leave = async (code: string) => {
  const p = await preview(code);
  const r = await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

beforeAll(async () => {
  ctx = await setup();
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  const e = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '采耳', category: '足疗', durationMinutes: 30, technicianRequired: true, price: 8800 });
  ear = e.body.items.find((i: { name: string }) => i.name === '采耳').id;
  for (const no of ['01', '02', '03', '04']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  // 这个文件测的是排钟、改安排，到房核对另见 room-center-v8237.test.ts：先关掉（开房即上钟）
  const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false })).status).toBe(200);
});
afterAll(async () => ctx.close());

describe('房11（FL5）休息大厅床位显示休息客人', () => {
  it('安排休息：床位算在用、卡片上是这位客人（休息）；同一编号重提只登记一次；不是大厅床位、没在店的牌、用着的床位拒绝', async () => {
    const g = await enter();
    expect((await rest('S401', g.tagCode)).body.error.code).toBe('NOT_LOBBY_BED');
    expect((await rest('H401', 'Q999')).body.error.code).toBe('TAG_NOT_IN_STORE');
    const key = randomUUID();
    const r = await rest('H401', g.tagCode, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await rest('H401', g.tagCode, key)).status).toBe(200);
    const bed = await room('H401');
    expect(bed.status).toBe('in_use');
    expect(bed.phase).toBeNull();
    expect(bed.guests).toEqual([expect.objectContaining({ tagCode: g.tagCode, kind: 'rest', sessions: [], pending: null })]);
    expect(await ctx.sql`SELECT 1 FROM room_registrations WHERE visit_id = ${g.visitId}`).toHaveLength(1);
    // 用着的床位不能再安排别人
    const g2 = await enter();
    expect((await rest('H401', g2.tagCode)).body.error.code).toBe('ROOM_IN_USE');
    // 历史里记「在床位上休息」
    const h = await api(ctx.app, ctx.clerk, 'GET', on('H401', 'history'));
    expect(JSON.stringify(h.body)).toContain('在床位上休息');
  });

  it('就地加项目：钟补到这张登记单上；下钟以后客人还在床位上（不按下钟即空）；离开床位（退房）以后转待清，清洁完成回空闲', async () => {
    const g = await enter();
    expect((await rest('H402', g.tagCode)).status).toBe(200);
    const add = await api(ctx.app, ctx.clerk, 'POST', on('H402', 'add-item'), {
      clientKey: randomUUID(),
      visitId: g.visitId,
      itemId: foot,
      tier: 'standard',
      technicianId: tech['01'],
      callType: 'designated',
      expectedTotal: 19800,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    const bed = await room('H402');
    expect(bed.guests[0]!.sessions).toHaveLength(1);
    const [reg] = await ctx.sql<{ sessionId: number | null; kind: string }[]>`SELECT session_id, kind FROM room_registrations WHERE visit_id = ${g.visitId} AND status = 'open'`;
    expect(reg).toEqual({ sessionId: bed.guests[0]!.sessions[0]!.id, kind: 'rest' });
    expect((await finish(bed.guests[0]!.sessions[0]!.id)).status).toBe(200);
    // 钟下了还在床位上
    expect(await room('H402')).toMatchObject({ status: 'in_use', phase: 'done' });
    expect((await room('H402')).guests[0]!.tagCode).toBe(g.tagCode);
    await leave('H402');
    expect((await room('H402')).status).toBe('dirty');
    expect((await act('H402', 'cleaned')).status).toBe(200);
    expect((await room('H402')).status).toBe('free');
  });

  it('休息的客人去技师房间登记：床位那张收尾、床位转待清；结账离店的床位也转待清', async () => {
    const g = await enter();
    expect((await rest('H403', g.tagCode)).status).toBe(200);
    const r = await register('S401', { tagCode: g.tagCode, technicianId: tech['02'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [old] = await ctx.sql<{ status: string; closeKind: string }[]>`
      SELECT status, close_kind FROM room_registrations WHERE visit_id = ${g.visitId} AND space_id = ${spaceId.H403!}`;
    expect(old).toEqual({ status: 'closed', closeKind: 'checkout' });
    expect((await room('H403')).status).toBe('dirty');
    expect((await act('H403', 'cleaned')).status).toBe(200);
    for (const s of (await room('S401')).guests[0]!.sessions) expect((await finish(s.id)).status).toBe(200);
    await leave('S401');
    expect((await act('S401', 'cleaned')).status).toBe(200);

    // 结账离店：休息的登记一起结束，床位转待清
    const g2 = await enter();
    expect((await rest('H403', g2.tagCode)).status).toBe(200);
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g2.visitId}`)).body;
    const pay = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [g2.visitId],
      expectedTotal: p.totalAmount,
      payments: p.totalAmount > 0 ? [{ method: 'cash', amount: p.totalAmount }] : [],
    });
    expect(pay.status, JSON.stringify(pay.body)).toBe(200);
    expect((await room('H403')).status).toBe('dirty');
    expect((await act('H403', 'cleaned')).status).toBe(200);
  });
});

describe('房2（FL3）排队的钟', () => {
  const queue = (code: string, body: Record<string, unknown>) =>
    api(ctx.app, ctx.clerk, 'POST', on(code, 'queue-item'), { clientKey: randomUUID(), itemId: ear, quantity: 1, expectedTotal: 8800, ...body });
  const guestIn = async (code: string, tagCode: string) => (await room(code)).guests.find((x) => x.tagCode === tagCode)!;
  const billOf = async (visitId: number) =>
    Number((await ctx.sql<{ amount: number }[]>`SELECT b.amount_cents AS amount FROM bills b JOIN visits v ON v.bill_id = b.id WHERE v.id = ${visitId}`)[0]!.amount);
  const pendingLines = async () => ((await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body.pending as { lineId: number }[]).map((p) => p.lineId);
  const queuedRow = async (visitId: number) =>
    (
      await ctx.sql<{ id: number; lineId: number; status: string; sessionId: number | null; holdReason: string | null }[]>`
      SELECT id, line_id, status, session_id, hold_reason FROM queued_clocks WHERE visit_id = ${visitId} ORDER BY id DESC LIMIT 1`
    )[0]!;

  it('同一位技师接着做：排进去就挂账、钟房看不到也派不了；前一个下钟时派给这位（点钟、已派、叫号），之后单独上钟下钟', async () => {
    const g = await enter();
    expect((await register('S401', { tagCode: g.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const first = (await guestIn('S401', g.tagCode)).sessions[0]!;
    expect((await queue('S401', { visitId: g.visitId, afterSessionId: first.id, mode: 'rotation', expectedTotal: 1 })).body.error.code).toBe('PRICE_CHANGED');
    const r = await queue('S401', { visitId: g.visitId, afterSessionId: first.id, mode: 'same' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await billOf(g.visitId)).toBe(19800 + 8800);
    const shown = await guestIn('S401', g.tagCode);
    expect(shown.queued).toEqual([expect.objectContaining({ itemName: '采耳', amount: 8800, mode: 'same', techNo: '01', afterSessionNo: first.sessionNo, holdReason: null })]);
    const q = await queuedRow(g.visitId);
    expect(await pendingLines()).not.toContain(Number(q.lineId));
    const assign = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/lines/${q.lineId}/assign`, { clientKey: randomUUID(), technicianId: tech['02'], callType: 'designated' });
    expect(assign.body.error.code).toBe('LINE_QUEUED');

    expect((await finish(first.id)).status).toBe(200);
    const after = await queuedRow(g.visitId);
    expect(after.status).toBe('dispatched');
    const [s] = await ctx.sql<{ technicianId: number; status: string; callType: string; spaceId: number }[]>`
      SELECT technician_id, status, call_type, space_id FROM technician_sessions WHERE id = ${after.sessionId!}`;
    expect(s).toEqual({ technicianId: tech['01'], status: 'waiting', callType: 'designated', spaceId: spaceId.S401 });
    expect(await ctx.sql`SELECT 1 FROM technician_calls WHERE session_id = ${after.sessionId!}`).toHaveLength(1);
    const now = await guestIn('S401', g.tagCode);
    expect(now.queued).toEqual([]);
    expect(now.sessions.map((x) => x.status)).toEqual(['done', 'waiting']);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${after.sessionId}/start`)).status).toBe(200);
    expect((await finish(after.sessionId!)).status).toBe(200);
    expect(await billOf(g.visitId)).toBe(19800 + 8800);
    await leave('S401');
    expect((await act('S401', 'cleaned')).status).toBe(200);
  });

  it('按轮钟的前一个下钟时交给钟房（进待派钟）；退掉不用写原因、明细作废，只能退自己排的；现在就派不等前一个下钟', async () => {
    const g = await enter();
    expect((await register('S402', { tagCode: g.tagCode, technicianId: tech['02'] })).status).toBe(200);
    const first = (await guestIn('S402', g.tagCode)).sessions[0]!;
    // 别人排的：店员退不了，要当班管理层（与取消派钟同一条，Codex 安全审查 21cc63d）
    const byOwner = await api(ctx.app, ctx.owner, 'POST', on('S402', 'queue-item'), {
      clientKey: randomUUID(),
      itemId: ear,
      quantity: 1,
      expectedTotal: 8800,
      visitId: g.visitId,
      afterSessionId: first.id,
      mode: 'rotation',
    });
    expect(byOwner.status, JSON.stringify(byOwner.body)).toBe(200);
    const q0 = await queuedRow(g.visitId);
    const denied = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/queued/${q0.id}/cancel`, { clientKey: randomUUID(), reason: '' });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('VOID_LATE');
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/room-center/queued/${q0.id}/cancel`, { clientKey: randomUUID(), reason: '' })).status).toBe(200);
    // 退掉：明细作废、账单减回去，原样重提同一个结果
    expect((await queue('S402', { visitId: g.visitId, afterSessionId: first.id, mode: 'rotation' })).status).toBe(200);
    const q1 = await queuedRow(g.visitId);
    const key = randomUUID();
    const cancel = () => api(ctx.app, ctx.clerk, 'POST', `/api/room-center/queued/${q1.id}/cancel`, { clientKey: key, reason: '' });
    expect((await cancel()).status).toBe(200);
    expect((await cancel()).status).toBe(200);
    expect(await billOf(g.visitId)).toBe(19800);
    const [voided] = await ctx.sql<{ status: string; voidReason: string }[]>`SELECT status, void_reason FROM bill_lines WHERE id = ${q1.lineId}`;
    expect(voided).toEqual({ status: 'voided', voidReason: '退排队的钟：未写原因' });
    expect((await queuedRow(g.visitId)).status).toBe('cancelled');
    // 现在就派：同一位技师，不等前一个下钟（技师手上两张：在做的、已派的）
    expect((await queue('S402', { visitId: g.visitId, afterSessionId: first.id, mode: 'same' })).status).toBe(200);
    const q2 = await queuedRow(g.visitId);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/queued/${q2.id}/dispatch`, { clientKey: randomUUID() })).status).toBe(200);
    const d2 = await queuedRow(g.visitId);
    expect(d2.status).toBe('dispatched');
    // 按轮钟：前一个（两张都）结束时交给钟房
    expect((await queue('S402', { visitId: g.visitId, afterSessionId: first.id, mode: 'rotation' })).status).toBe(200);
    const q3 = await queuedRow(g.visitId);
    expect((await finish(first.id)).status).toBe(200);
    expect((await queuedRow(g.visitId)).status).toBe('queued');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${d2.sessionId}/void`, { reason: '' })).status).toBe(200);
    expect((await queuedRow(g.visitId)).status).toBe('released');
    expect(await pendingLines()).toContain(Number(q3.lineId));
    const assign = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/lines/${q3.lineId}/assign`, {
      clientKey: randomUUID(),
      technicianId: tech['03'],
      callType: 'designated',
      spaceId: spaceId.S402,
      startNow: false,
    });
    expect(assign.status, JSON.stringify(assign.body)).toBe(200);
    const last = (await guestIn('S402', g.tagCode)).sessions.at(-1)!;
    expect(last).toEqual(expect.objectContaining({ techNo: '03', itemName: '采耳', status: 'waiting' }));
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${last.id}/void`, { reason: '' })).status).toBe(200);
    await leave('S402');
    expect((await act('S402', 'cleaned')).status).toBe(200);
  });

  it('到点了派不成的记下原因、每分钟再试；收银台作废了明细的不再排着', async () => {
    const g = await enter();
    expect((await register('S401', { tagCode: g.tagCode, technicianId: tech['03'] })).status).toBe(200);
    const first = (await guestIn('S401', g.tagCode)).sessions[0]!;
    expect((await queue('S401', { visitId: g.visitId, afterSessionId: first.id, mode: 'same' })).status).toBe(200);
    await ctx.sql`UPDATE technicians SET suspended_at = now(), suspended_reason = '合成停牌', suspended_by = ${ctx.ownerId} WHERE id = ${tech['03']!}`;
    expect((await finish(first.id)).status).toBe(200);
    const held = await queuedRow(g.visitId);
    expect(held.status).toBe('queued');
    expect(held.holdReason).toContain('停牌');
    expect((await guestIn('S401', g.tagCode)).queued[0]!.holdReason).toContain('停牌');
    // 还排着的不让退房：到点要派进这间房
    const blocked = await act('S401', 'checkout', { seenUnpaid: (await preview('S401')).unpaidTotal, inHouse: true });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('QUEUE_PENDING');
    await ctx.sql`UPDATE technicians SET suspended_at = NULL, suspended_reason = NULL, suspended_by = NULL WHERE id = ${tech['03']!}`;
    expect(await sweepQueuedClocks({ sql: ctx.sql, config: ctx.config })).toBe(1);
    const sent = await queuedRow(g.visitId);
    expect(sent.status).toBe('dispatched');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sent.sessionId}/void`, { reason: '' })).status).toBe(200);
    // 收银台作废了排着的明细：看板上不再显示，到点了记成取消
    const add = await api(ctx.app, ctx.clerk, 'POST', on('S401', 'add-item'), {
      clientKey: randomUUID(),
      visitId: g.visitId,
      itemId: foot,
      tier: 'standard',
      technicianId: tech['04'],
      callType: 'designated',
      expectedTotal: 19800,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    const cur = (await guestIn('S401', g.tagCode)).sessions.find((x) => x.status === 'serving')!;
    expect((await queue('S401', { visitId: g.visitId, afterSessionId: cur.id, mode: 'same' })).status).toBe(200);
    const q = await queuedRow(g.visitId);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${q.lineId}/void`, { reason: '客人不做了' })).status).toBe(200);
    expect((await guestIn('S401', g.tagCode)).queued).toEqual([]);
    expect((await finish(cur.id)).status).toBe(200);
    expect((await queuedRow(g.visitId)).status).toBe('cancelled');
    await leave('S401');
    expect((await act('S401', 'cleaned')).status).toBe(200);
  });
});

describe('房5（FL4）改已做完的安排、安排记录（房4）', () => {
  const records = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center/records')).body.records as ArrangementRecord[];
  const recordOf = async (sessionId: number) => (await records()).find((r) => r.sessionId === sessionId)!;
  const amend = (sessionId: number, body: Record<string, unknown>, who = ctx.owner) =>
    api(ctx.app, who, 'POST', `/api/room-center/sessions/${sessionId}/amend`, { clientKey: randomUUID(), reason: '合成：客人说的', ...body });
  const billOf = async (visitId: number) =>
    Number((await ctx.sql<{ amount: number }[]>`SELECT b.amount_cents AS amount FROM bills b JOIN visits v ON v.bill_id = b.id WHERE v.id = ${visitId}`)[0]!.amount);
  const activeLines = (sessionId: number) =>
    ctx.sql<{ technicianId: number; amount: number; status: string }[]>`SELECT technician_id, amount, status FROM bill_lines WHERE session_id = ${sessionId} AND status = 'active'`;

  it('改技师、改项目、改钟数、改为不收费、恢复收费：明细作废另挂、另建照原来时间的已下钟钟单，留修改记录；授权、原因、金额核对；离店的不能改', async () => {
    const g = await enter();
    expect((await register('S402', { tagCode: g.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const s0 = (await room('S402')).guests[0]!.sessions[0]!;
    // 还没做完的不在这里改
    expect((await recordOf(s0.id)).allowed).toEqual([]);
    expect((await amend(s0.id, { kind: 'free', expectedTotal: 0 })).body.error.code).toBe('AMEND_NOT_ALLOWED');
    // 能按营业日查以前的（需求方 2026-12-01）：默认今天；前一天没有这一张；日期写错 400
    const today = (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center/records')).body.date as string;
    const before = await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/records?date=${shiftDate(today, -1)}`);
    expect(before.status).toBe(200);
    expect((before.body.records as ArrangementRecord[]).some((r) => r.sessionId === s0.id)).toBe(false);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/records?date=${today}`)).body.records.some((r: ArrangementRecord) => r.sessionId === s0.id)).toBe(true);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/room-center/records?date=12-03')).status).toBe(400);
    expect((await finish(s0.id)).status).toBe(200);
    const r0 = await recordOf(s0.id);
    expect(r0).toEqual(expect.objectContaining({ status: 'done', amount: 19800, allowed: ['technician', 'item', 'clocks', 'free'], blocked: null, tagCode: g.tagCode }));
    // 没有授权的、原因不够两个字的、金额对不上的拒绝
    expect((await amend(s0.id, { kind: 'technician', technicianId: tech['02'], expectedTotal: 19800 }, ctx.clerk)).status).toBe(403);
    expect((await amend(s0.id, { kind: 'technician', technicianId: tech['02'], expectedTotal: 19800, reason: '改' })).status).toBe(400);
    expect((await amend(s0.id, { kind: 'item', itemId: ear, expectedTotal: 1 })).body.error.code).toBe('PRICE_CHANGED');

    // 改技师：同一编号重提只改一次
    const key = randomUUID();
    const byTech = () =>
      api(ctx.app, ctx.owner, 'POST', `/api/room-center/sessions/${s0.id}/amend`, { clientKey: key, kind: 'technician', technicianId: tech['02'], reason: '记错技师了', expectedTotal: 19800 });
    expect((await byTech()).status).toBe(200);
    expect((await byTech()).status).toBe(200);
    expect(await ctx.sql`SELECT 1 FROM session_amendments WHERE session_id = ${s0.id}`).toHaveLength(1);
    expect(await activeLines(s0.id)).toEqual([]);
    const r1 = await recordOf(s0.id);
    expect(r1.allowed).toEqual([]);
    expect(r1.replacedBy).not.toBeNull();
    expect(r1.amendments).toEqual([expect.objectContaining({ kind: 'technician', reason: '记错技师了', amountBefore: 19800, amountAfter: 19800 })]);
    const s1 = (await records()).find((r) => r.sessionNo === r1.replacedBy)!;
    expect(s1).toEqual(expect.objectContaining({ techNo: '02', status: 'done', amount: 19800, startedAt: r0.startedAt, endedAt: r0.endedAt }));
    expect(await activeLines(s1.sessionId)).toEqual([{ technicianId: tech['02'], amount: 19800, status: 'active' }]);
    // 房间卡片上只看改完的那一张
    expect((await room('S402')).guests[0]!.sessions.map((x) => x.techNo)).toEqual(['02']);
    expect(await billOf(g.visitId)).toBe(19800);

    // 改项目 → 改钟数 → 改为不收费 → 恢复收费
    expect((await amend(s1.sessionId, { kind: 'item', itemId: ear, expectedTotal: 8800 })).status).toBe(200);
    expect(await billOf(g.visitId)).toBe(8800);
    const to2 = (await recordOf(s1.sessionId)).replacedBy;
    const s2 = (await records()).find((r) => r.sessionNo === to2)!;
    expect(s2).toEqual(expect.objectContaining({ itemName: '采耳', techNo: '02', clocks: 1 }));
    expect((await amend(s2.sessionId, { kind: 'clocks', quantity: 2, expectedTotal: 17600 })).status).toBe(200);
    expect(await billOf(g.visitId)).toBe(17600);
    const to3 = (await recordOf(s2.sessionId)).replacedBy;
    const s3 = (await records()).find((r) => r.sessionNo === to3)!;
    expect(s3.clocks).toBe(2);
    expect((await amend(s3.sessionId, { kind: 'free', expectedTotal: 0 })).status).toBe(200);
    expect(await billOf(g.visitId)).toBe(0);
    const free = await recordOf(s3.sessionId);
    expect(free).toEqual(expect.objectContaining({ amount: 0, replacedBy: null, allowed: ['restore'] }));
    expect((await amend(s3.sessionId, { kind: 'restore', expectedTotal: 17600 })).status).toBe(200);
    expect(await billOf(g.visitId)).toBe(17600);
    expect(await activeLines(s3.sessionId)).toEqual([{ technicianId: tech['02'], amount: 17600, status: 'active' }]);
    expect((await recordOf(s3.sessionId)).amendments.map((a) => a.kind)).toEqual(['free', 'restore']);
    // 房间历史里记「改安排」
    expect(JSON.stringify((await api(ctx.app, ctx.clerk, 'GET', on('S402', 'history'))).body)).toContain('改安排');

    // 结账离店以后不能改
    await leave('S402');
    expect((await act('S402', 'cleaned')).status).toBe(200);
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${g.visitId}`)).body;
    const pay = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [g.visitId],
      expectedTotal: p.totalAmount,
      payments: [{ method: 'cash', amount: p.totalAmount }],
    });
    expect(pay.status, JSON.stringify(pay.body)).toBe(200);
    expect((await recordOf(s3.sessionId)).blocked).toContain('结账');
    expect((await amend(s3.sessionId, { kind: 'free', expectedTotal: 0 })).body.error.code).toBe('VISIT_CLOSED');
  });

  // Codex 审查 21cc63d 的三条 P1
  it('改技师照原来逐条的上钟方式与加钟标记；改为不收费也写编号（重提同结果、确认作废过的拒绝）；转钟、换掉的原钟单不能恢复收费', async () => {
    // 12.08 起默认续钟不算点钟；这条核对的是逐条标记照原样带过去，所以先设回「续钟算点钟」，两条明细标记才不同
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', { extensionAsDesignated: true })).status).toBe(200);
    const g = await enter();
    expect((await register('S401', { tagCode: g.tagCode, technicianId: tech['03'], callType: 'call' })).status).toBe(200);
    const s0 = (await room('S401')).guests[0]!.sessions[0]!;
    // 续钟一钟：续钟的明细记点钟（上面设的规则），钟单照旧扩钟
    const ext = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s0.id}/extend`, { clientKey: randomUUID(), quantity: 1, expectedTotal: 19800 });
    expect(ext.status, JSON.stringify(ext.body)).toBe(200);
    expect((await finish(s0.id)).status).toBe(200);
    const lineFlags = (sessionId: number) =>
      ctx.sql<{ callType: string; clockExtension: boolean }[]>`
        SELECT call_type, clock_extension FROM bill_lines WHERE session_id = ${sessionId} AND status = 'active' ORDER BY id`;
    const was = await lineFlags(s0.id);
    expect(was).toEqual([
      { callType: 'call', clockExtension: false },
      { callType: 'designated', clockExtension: true },
    ]);
    expect((await amend(s0.id, { kind: 'technician', technicianId: tech['04'], expectedTotal: 39600 })).status).toBe(200);
    const to1 = (await recordOf(s0.id)).replacedBy;
    const s1 = (await records()).find((r) => r.sessionNo === to1)!;
    expect(await lineFlags(s1.sessionId)).toEqual(was);

    // 改为不收费：同一编号重提得到同一个结果；查回查得到
    const key = randomUUID();
    const free = () => api(ctx.app, ctx.owner, 'POST', `/api/room-center/sessions/${s1.sessionId}/amend`, { clientKey: key, kind: 'free', reason: '客人投诉', expectedTotal: 0 });
    expect((await free()).status).toBe(200);
    const again = await free();
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await ctx.sql`SELECT 1 FROM session_amendments WHERE session_id = ${s1.sessionId}`).toHaveLength(1);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=bill_post`)).body).toMatchObject({ found: true });
    // 恢复收费照原来逐条的上钟方式与加钟标记
    expect((await amend(s1.sessionId, { kind: 'restore', expectedTotal: 39600 })).status).toBe(200);
    expect(await lineFlags(s1.sessionId)).toEqual(was);
    // 确认作废过的编号：原请求再到整笔回滚，不改
    const fenced = randomUUID();
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/ops/${fenced}/abandon`, { type: 'bill_post' })).status).toBe(200);
    const late = await api(ctx.app, ctx.owner, 'POST', `/api/room-center/sessions/${s1.sessionId}/amend`, { clientKey: fenced, kind: 'free', reason: '客人投诉', expectedTotal: 0 });
    expect(late.body.error.code).toBe('OP_ABANDONED');
    expect(await ctx.sql`SELECT 1 FROM session_amendments WHERE session_id = ${s1.sessionId}`).toHaveLength(2);

    // 转钟：原钟单退钟、明细作废，费用在接替的那张上；原钟单不能恢复收费，指向接替的那张
    const g2 = await enter();
    expect((await register('S402', { tagCode: g2.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const t0 = (await room('S402')).guests[0]!.sessions[0]!;
    const moved = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${t0.id}/transfer`, {
      clientKey: randomUUID(),
      technicianId: tech['02'],
      callType: 'designated',
      reason: '客人要换技师',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const [next] = await ctx.sql<{ id: number; sessionNo: string }[]>`SELECT id, session_no FROM technician_sessions WHERE transferred_from = ${t0.id}`;
    const old = await recordOf(t0.id);
    expect(old).toEqual(expect.objectContaining({ status: 'rejected', amount: 0, allowed: [], replacedBy: next!.sessionNo }));
    const restore = await amend(t0.id, { kind: 'restore', expectedTotal: 19800 });
    expect(restore.body.error.code).toBe('AMEND_NOT_ALLOWED');
    expect(await billOf(g2.visitId)).toBe(19800);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${next!.id}/void`, { reason: '合成：收尾' })).status).toBe(200);
  });
});

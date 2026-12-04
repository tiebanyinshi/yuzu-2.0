// 8.3.54 一线几条按需求方（店主 2026-12-04，docs/PENDING_DECISIONS.md FL3–FL5，设计见 docs/ROOM_FL_V8354.md）的服务端用例：
//   房11（FL5）休息大厅床位显示休息客人；房2（FL3）排队的钟；房5（FL4）改已做完的安排与安排记录（房4）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
let ear = 0; // 房5 改项目用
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
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'standard' });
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
    expect((await room('H402')).status).toBe('in_use');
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

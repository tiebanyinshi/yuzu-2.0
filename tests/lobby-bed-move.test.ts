// 重点观察：床位上的客人换不了床位（换房只认技师房）；到期 2027-01-18；来源 PR #843
// 休息大厅的床位换位置（店主 2026-12-18：「这里应该可以换房，或者说换位置」，docs/CRM_ROOM_FLOW.md 第 68 节）。
// 以前整间换房、只换一位都只认技师房（MOVE_NOT_SERVICE），床位上的客人一张空床位都换不了。
// 现在床位之间能换：换去同一房型的空床位，钟单、登记单跟着走；一人一床，有人的床位不能换进去；
// 原来那张床位照退房——休息的客人离开才转待清（FL5），只做项目的下钟即空、不转待清（FT-12）。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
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
  'L2,H,H404,休息大厅,1,合成大厅床位四,,合成 H404,',
  // 大厅里的电竞机位：看板上也是「大厅」一类，但不是床位、不安排技师（店主 2026-12-15 需求 3）
  'L2,E,E401,大厅电竞,1,合成大厅电竞一号,,合成 E401,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const enter = async () => {
  tagNo += 1;
  const tagCode = `Y${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: (r.body.visits as { id: number }[])[0]!.id, tagCode };
};
// 到房核对开着（默认）：登记只能「稍后上钟」，钟单是待上钟、待到房核对——与店主截图里 L101 的那一单一样
const register = (code: string, body: Record<string, unknown>) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, 'register'), {
    clientKey: randomUUID(),
    itemId: ear,
    tier: 'standard',
    quantity: 1,
    callType: 'designated',
    sellerNo: 'clerk',
    note: '',
    start: 'later',
    expectedTotal: 8800,
    ...body,
  });
const rest = (code: string, tagCode: string) => api(ctx.app, ctx.clerk, 'POST', on(code, 'rest'), { clientKey: randomUUID(), tagCode });
const act = async (code: string, action: string, body: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, action), { clientKey: randomUUID(), expectedVersion: (await room(code)).version, ...body });
const moves = async (code: string) => (await ctx.sql`SELECT 1 FROM space_room_events WHERE space_id = ${spaceId[code]!} AND kind = 'move_out'`).length;

beforeAll(async () => {
  ctx = await setup();
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Y', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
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
});
afterAll(async () => ctx.close());

test('休息大厅的床位换位置（店主 2026-12-18）', async ({ step }) => {
  let g = { visitId: 0, tagCode: '' };
  await step('整间换：床位上做项目、待到房核对的客人换到同一房型的空床位；钟单、登记单跟着走；原来那张床位空闲、不转待清；同一编号原样重提只换一次', async () => {
    g = await enter();
    const r = await register('H401', { tagCode: g.tagCode, technicianId: tech['01'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const bed = await room('H401');
    expect(bed.status).toBe('in_use');
    const session = bed.guests[0]!.sessions[0]!;
    expect(session.status).toBe('waiting');
    const key = randomUUID();
    const body = { clientKey: key, toSpaceId: spaceId.H402, expectedVersion: bed.version, note: '客人要靠里' };
    const mv = await api(ctx.app, ctx.clerk, 'POST', on('H401', 'move'), body);
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    // 原样重提：拿回第一次的结果，不再换一遍
    expect((await api(ctx.app, ctx.clerk, 'POST', on('H401', 'move'), body)).status).toBe(200);
    expect(await moves('H401')).toBe(1);
    const to = await room('H402');
    expect(to.status).toBe('in_use');
    expect(to.guests).toEqual([expect.objectContaining({ tagCode: g.tagCode })]);
    expect(to.guests[0]!.sessions.map((s) => s.id)).toEqual([session.id]);
    expect(await room('H401')).toMatchObject({ status: 'free', guests: [] });
    const [s] = await ctx.sql<{ spaceId: number; status: string }[]>`SELECT space_id, status FROM technician_sessions WHERE id = ${session.id}`;
    expect(s).toEqual({ spaceId: spaceId.H402, status: 'waiting' });
    const regs = await ctx.sql<{ spaceId: number }[]>`SELECT space_id FROM room_registrations WHERE visit_id = ${g.visitId} AND status = 'open'`;
    expect(regs).toEqual([{ spaceId: spaceId.H402 }]);
  });
  await step('一人一床：有人的床位整间换、只换一位都拒绝；换到技师房（不同房型）、大厅电竞（不是床位）拒绝；技师房也换不到床位上', async () => {
    const h = await enter();
    expect((await register('H403', { tagCode: h.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await act('H402', 'move', { toSpaceId: spaceId.H403 })).body.error.code).toBe('ROOM_IN_USE');
    const join = await act('H402', 'move-guest', { visitId: g.visitId, toSpaceId: spaceId.H403 });
    expect(join.body.error.code, JSON.stringify(join.body)).toBe('LOBBY_NO_JOIN');
    expect(join.body.error.message).toContain(h.tagCode);
    expect((await act('H402', 'move', { toSpaceId: spaceId.S401 })).body.error.code).toBe('MOVE_OTHER_TYPE');
    expect((await act('H402', 'move', { toSpaceId: spaceId.E401 })).body.error.code).toBe('MOVE_NOT_SERVICE');
    expect((await act('H402', 'move-guest', { visitId: g.visitId, toSpaceId: spaceId.E401 })).body.error.code).toBe('MOVE_NOT_SERVICE');
    const k = await enter();
    expect((await register('S401', { tagCode: k.tagCode, itemId: foot, expectedTotal: 19800, technicianId: tech['03'] })).status).toBe(200);
    expect((await act('S401', 'move', { toSpaceId: spaceId.H404 })).body.error.code).toBe('MOVE_OTHER_TYPE');
    // 技师房之间照旧能换
    expect((await act('S401', 'move', { toSpaceId: spaceId.S402 })).status).toBe(200);
    // 被拒的都没动：客人还在原来的床位上
    expect((await room('H402')).guests.map((x) => x.tagCode)).toEqual([g.tagCode]);
    expect((await room('H403')).guests.map((x) => x.tagCode)).toEqual([h.tagCode]);
  });
  await step('只换一位也能换到空床位：原来那张床位空出来、不转待清', async () => {
    const r = await act('H402', 'move-guest', { visitId: g.visitId, toSpaceId: spaceId.H404 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await room('H404')).guests.map((x) => x.tagCode)).toEqual([g.tagCode]);
    expect(await room('H402')).toMatchObject({ status: 'free', guests: [] });
  });
  await step('休息的客人换床位：照离开床位，原来那张转待清；新床位上还是休息', async () => {
    const q = await enter();
    expect((await rest('H401', q.tagCode)).status).toBe(200);
    const r = await act('H401', 'move', { toSpaceId: spaceId.H402 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await room('H401')).status).toBe('dirty');
    expect((await room('H402')).guests).toEqual([expect.objectContaining({ tagCode: q.tagCode, kind: 'rest' })]);
    // 房间历史两边都记了换房
    const h = await api(ctx.app, ctx.clerk, 'GET', on('H402', 'history'));
    expect(JSON.stringify(h.body)).toContain('H401');
  });
});

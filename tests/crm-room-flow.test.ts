// CRM 房态流程优化 P01（店主 2026-12-08《CRM房态流程优化需求开发文档》第二版，docs/CRM_ROOM_FLOW.md）服务端：
// 需求 3 按房间核定人数拦（登记、同房加人、整间换房；后台能关）、需求 1 单独换一位客人（单与计时不变、去有位置的在用房间、
// 最后一位走了原房间转待清、并房的先拆、操作编号原样重提只做一次）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCenterBoard, RoomCheckoutPreview, RoomHistory } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L3,合成SPA区,Sample SPA,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S401,SPA,2,合成SPA 双人间,,合成 S401,',
  'L3,S,S402,SPA,2,合成SPA 双人间二,,合成 S402,',
  'L3,S,S403,SPA,1,合成SPA 单人间,,合成 S403,',
  'L3,S,S404,SPA,,合成SPA 没填容量,,合成 S404,',
  'L3,A,A401,按摩,2,合成按摩双人间,,合成 A401,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const enter = async () => {
  tagNo += 1;
  const code = `F${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode: code };
};
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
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
const act = async (code: string, action: string, body: Record<string, unknown> = {}, clientKey = randomUUID()) =>
  api(ctx.app, ctx.clerk, 'POST', on(code, action), { clientKey, expectedVersion: (await room(code)).version, ...body });
const finish = (sessionId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`);
const release = async (code: string) => {
  for (const g of (await room(code)).guests) for (const s of g.sessions) if (s.status === 'serving') expect((await finish(s.id)).status).toBe(200);
  const p = (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
  expect((await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true })).status).toBe(200);
  expect((await act(code, 'cleaned')).status).toBe(200);
};
const rules = async (patch: Partial<RoomCenterRules>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RoomCenterRules;
};

beforeAll(async () => {
  ctx = await setup();
  for (const [kind, csv] of [
    ['zones', ZONES_CSV],
    ['spaces', SPACES_CSV],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  expect(item.status, JSON.stringify(item.body)).toBe(200);
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  for (const no of ['01', '02', '03', '04', '05', '06']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  // 这里测的是登记、换房，开房即上钟：到房核对先关掉（核对另见 room-center-v8237.test.ts）
  await rules({ tagCheck: false });
});
afterAll(async () => ctx.close());

describe('需求 3 按核定人数拦的开关', () => {
  it('默认开；后台关了看板跟着带出；旧页面不带这一项时保持原值；店员不能改', async () => {
    expect((await board()).capacityCheck).toBe(true);
    await rules({ capacityCheck: false });
    expect((await board()).capacityCheck).toBe(false);
    const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    const { capacityCheck: _c, ...old } = cur;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', old)).status).toBe(200);
    expect((await board()).capacityCheck).toBe(false);
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/room-center-rules', { ...cur, capacityCheck: true })).status).toBe(403);
    await rules({ capacityCheck: true });
  });
});

describe('需求 3 房间一次安排多人，人数上限为核定人数', () => {
  it('双人间登记两位（同房加人）以后第三位拒绝「已达房间人数上限」，整笔不做；单人间同房加人拒绝；没填容量的不拦；后台关了不拦', async () => {
    const [a, b, c] = [await enter(), await enter(), await enter()];
    expect((await register('S401', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    expect((await register('S401', { tagCode: b.tagCode, technicianId: tech['02'], join: true })).status).toBe(200);
    const lines = await ctx.sql`SELECT 1 FROM bill_lines`;
    const full = await register('S401', { tagCode: c.tagCode, technicianId: tech['03'], join: true });
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('ROOM_FULL');
    expect(full.body.error.message).toContain('已达房间人数上限');
    expect(full.body.error.message).toContain('核定 2 人');
    // 整笔不做：没挂账、没派钟、没登记
    expect((await ctx.sql`SELECT 1 FROM bill_lines`).length).toBe(lines.length);
    const s401 = await room('S401');
    expect([s401.guests.length, s401.capacity]).toEqual([2, 2]);

    expect((await register('S403', { tagCode: c.tagCode, technicianId: tech['03'] })).status).toBe(200);
    const d = await enter();
    expect((await register('S403', { tagCode: d.tagCode, technicianId: tech['04'], join: true })).body.error.code).toBe('ROOM_FULL');
    // 没填容量：不拦
    expect((await register('S404', { tagCode: d.tagCode, technicianId: tech['04'] })).status).toBe(200);
    const e = await enter();
    expect((await register('S404', { tagCode: e.tagCode, technicianId: tech['05'], join: true })).status).toBe(200);
    // 后台关了「按核定人数拦」：单人间也能再加一位
    await rules({ capacityCheck: false });
    const f = await enter();
    expect((await register('S403', { tagCode: f.tagCode, technicianId: tech['06'], join: true })).status).toBe(200);
    await rules({ capacityCheck: true });
    for (const code of ['S401', 'S403', 'S404']) await release(code);
  });

  it('整间换房：去的房间人数不够（两位换去单人间）拒绝 ROOM_FULL，两边都不动', async () => {
    const [a, b] = [await enter(), await enter()];
    expect((await register('S401', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    expect((await register('S401', { tagCode: b.tagCode, technicianId: tech['02'], join: true })).status).toBe(200);
    const r = await act('S401', 'move', { toSpaceId: spaceId.S403 });
    expect(r.body.error.code).toBe('ROOM_FULL');
    expect((await room('S401')).guests.length).toBe(2);
    expect((await room('S403')).status).toBe('free');
    expect((await act('S401', 'move', { toSpaceId: spaceId.S402 })).status).toBe(200);
    expect((await room('S402')).guests.length).toBe(2);
    // 上过钟的房间整间换走后转待清
    expect((await room('S401')).status).toBe('dirty');
    expect((await act('S401', 'cleaned')).status).toBe(200);
    await release('S402');
  });
});

describe('需求 1 已下单客人换房间：单独换一位', () => {
  it('两位里换一位到空房：钟单与计时不变、原房间另一位照常在用；房间历史两边都记；同一编号原样重提只做一次', async () => {
    const [a, b] = [await enter(), await enter()];
    expect((await register('S401', { tagCode: a.tagCode, technicianId: tech['01'] })).status).toBe(200);
    expect((await register('S401', { tagCode: b.tagCode, technicianId: tech['02'], join: true })).status).toBe(200);
    const before = (await room('S401')).guests.find((g) => g.tagCode === b.tagCode)!.sessions[0]!;
    const key = randomUUID();
    const body = { visitId: b.visitId, toSpaceId: spaceId.S403, note: '客人要安静' };
    const r = await act('S401', 'move-guest', body, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [s401, s403] = [await room('S401'), await room('S403')];
    expect(s401.guests.map((g) => g.tagCode)).toEqual([a.tagCode]);
    expect(s401.status).toBe('in_use');
    expect(s403.guests.map((g) => g.tagCode)).toEqual([b.tagCode]);
    const after = s403.guests[0]!.sessions[0]!;
    expect([after.id, after.startedAt, after.amount]).toEqual([before.id, before.startedAt, before.amount]);
    // 原样重提：同一个编号返回同一个结果，不再换一遍（版本号已经变了也不报错）
    const again = await api(ctx.app, ctx.clerk, 'POST', on('S401', 'move-guest'), { clientKey: key, expectedVersion: (await room('S401')).version - 1, ...body });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const [moves] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM space_room_events WHERE kind = 'move_out' AND detail->>'one' = 'true'`;
    expect(moves!.n).toBe(1);
    const hist = (await api(ctx.app, ctx.clerk, 'GET', on('S403', 'history'))).body as RoomHistory;
    expect(hist.rows.some((x) => x.kind === 'move_in')).toBe(true);
    const [audit] = await ctx.sql<{ detail: { tags: string[]; one: boolean; note: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'room_center_move' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ tags: [b.tagCode], one: true, note: '客人要安静' });
    // 换回来：S401 还有一个位置（在用、核定 2 人）——能进；这一位走了以后 S403 上过钟，转待清
    expect((await act('S403', 'move-guest', { visitId: b.visitId, toSpaceId: spaceId.S401 })).status).toBe(200);
    expect((await room('S401')).guests.length).toBe(2);
    expect((await room('S403')).status).toBe('dirty');
    expect((await act('S403', 'cleaned')).status).toBe(200);
    // 去满了的房间拒绝：S401 已经两位，S402 一位要进 → 先登记一位在 S402，再往 S401 换
    const c = await enter();
    expect((await register('S402', { tagCode: c.tagCode, technicianId: tech['03'] })).status).toBe(200);
    expect((await act('S402', 'move-guest', { visitId: c.visitId, toSpaceId: spaceId.S401 })).body.error.code).toBe('ROOM_FULL');
    for (const code of ['S401', 'S402']) await release(code);
  });

  it('不在这间房的客人、跨房型、换到同一间、并着房的都拒绝；还没上钟就换走的原房间回到空闲', async () => {
    const [a, b] = [await enter(), await enter()];
    expect((await register('S401', { tagCode: a.tagCode, technicianId: tech['01'], start: 'later' })).status).toBe(200);
    expect((await act('S401', 'move-guest', { visitId: b.visitId, toSpaceId: spaceId.S402 })).body.error.code).toBe('GUEST_NOT_IN_ROOM');
    expect((await act('S401', 'move-guest', { visitId: a.visitId, toSpaceId: spaceId.A401 })).body.error.code).toBe('MOVE_OTHER_TYPE');
    expect((await act('S401', 'move-guest', { visitId: a.visitId, toSpaceId: spaceId.S401 })).body.error.code).toBe('MOVE_SAME');
    expect((await register('S402', { tagCode: b.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await act('S401', 'merge', { withSpaceId: spaceId.S402 })).status).toBe(200);
    expect((await act('S401', 'move-guest', { visitId: a.visitId, toSpaceId: spaceId.S403 })).body.error.code).toBe('MOVE_GUEST_MERGED');
    expect((await act('S401', 'unmerge')).status).toBe(200);
    expect((await act('S401', 'move-guest', { visitId: a.visitId, toSpaceId: spaceId.S403 })).status).toBe(200);
    // 还没上钟（稍后上钟）就换走：不算用过
    expect((await room('S401')).status).toBe('free');
    expect((await room('S403')).guests[0]!.sessions[0]!.status).toBe('waiting');
    const s = (await room('S403')).guests[0]!.sessions[0]!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/void`, { reason: '合成：收掉' })).status).toBe(200);
    const p = (await api(ctx.app, ctx.clerk, 'GET', on('S403', 'checkout-preview'))).body as RoomCheckoutPreview;
    expect((await act('S403', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true })).status).toBe(200);
    await release('S402');
  });
});

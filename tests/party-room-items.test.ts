// 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 59 节）：休闲娱乐里只有轰趴房能安排康美养生的项目；轰趴房先开房（登记开房的手牌、使用单计时），
// 开了房才能给房里的客人安排康美项目、点餐（项目照康美的登记、点餐照餐饮的点单）。电竞房这类与虫洞照旧不安排技师。
// 这里连数据库测服务端：没开房拒绝（PARTY_NOT_OPEN）、开了能登记且不按核定人数拦、下了钟的登记不占房（能再登记）、
// 房费只按使用单收（收银台不按登记另算）、点单挂开房的手牌、结束计时以后没做完的钟照做、做完房间才转待清。页面那几条见 tests/party-room-flow.test.ts。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import type { UsageRules } from '../src/shared/usages';
import { cashierRoomFees } from '../src/server/modules/room-center-fees';
import { currentGuestOfSpace, leftRegsDrop, leftRegSql } from '../src/server/modules/room-state';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
/** 旧职责的康美部账户 */
let km = '';
let foot = 0;
let feeItem = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L2,合成娱乐区,Sample Leisure,合成样例'].join('\r\n');
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L2,P,P201,派对房,1,合成轰趴一号,,合成派对房 P201,',
  'L2,E,E201,电竞房,2,合成电竞一号,,合成电竞房 E201,',
  'L2,S,S201,SPA,1,合成SPA 一号,,合成 SPA S201,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const enter = async () => {
  tagNo += 1;
  const tagCode = `F${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { visitId: r.body.visits[0].id as number, tagCode };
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
const openUsage = (code: string, tagCode: string) => api(ctx.app, ctx.clerk, 'POST', on(code, 'usage'), { clientKey: randomUUID(), tagCode, guests: 4, note: '' });
const finish = (sessionId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`);
/** 这间房里这位客人的钟单 */
const sessionsOf = async (code: string, visitId: number) => (await room(code)).guests.find((g) => g.visitId === visitId)?.sessions ?? [];
/** 把这间房里已下钟的钟单往前挪（模拟下钟后过了多久） */
const ageEnd = (code: string, minutes: number) =>
  ctx.sql`UPDATE technician_sessions SET ended_at = ended_at - make_interval(mins => ${minutes}), started_at = started_at - make_interval(mins => ${minutes})
          WHERE space_id = ${spaceId[code]!} AND status = 'done'`;
const rules = async (patch: Partial<RoomCenterRules>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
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
  // 电竞房也是开单即占用（照台位开台计时），派对房照默认
  const ur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { ...ur, businessTypes: [...ur.businessTypes, '电竞房'] })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  expect(item.status, JSON.stringify(item.body)).toBe(200);
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  const fee = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '派对房房费', category: '房费', price: 6000 });
  feeItem = fee.body.items.find((i: { name: string }) => i.name === '派对房房费').id;
  for (const no of ['01', '02', '03']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  // 开房即上钟（到房核对另见 room-center-v8237.test.ts）；核定人数照默认开着
  await rules({ tagCheck: false });
  await createStaff(ctx.sql, { username: 'pkm', displayName: '康美小吴', role: 'backoffice', duties: ['kangmei'], password: PASSWORD, mustChangePassword: false });
  km = await login(ctx.app, 'pkm');
});
/** 这间房里还算在房里的登记（点单「只填房号」、选客人核对用的同一个条件） */
const inRoomRegs = async (code: string) => {
  const drop = await leftRegsDrop(ctx.sql, spaceId[code]!);
  const rows = await ctx.sql<{ visitId: number }[]>`
    SELECT r.visit_id FROM room_registrations r
    WHERE r.space_id = ${spaceId[code]!} AND r.status = 'open' ${drop ? ctx.sql`AND NOT ${leftRegSql(ctx.sql)}` : ctx.sql``} ORDER BY r.id`;
  return rows.map((r) => Number(r.visitId));
};
afterAll(async () => ctx.close());

test('轰趴房：先开房，开了房才安排康美项目（店主 2026-12-16）', async ({ step }) => {
  const opener = await enter();
  const b = await enter();
  const c = await enter();
  await step('没开房：拒绝（PARTY_NOT_OPEN），说先开单计时；什么都没记上', async () => {
    expect((await room('P201')).kind).toBe('party');
    const r = await register('P201', { tagCode: b.tagCode, technicianId: tech['01'] });
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'PARTY_NOT_OPEN', message: expect.stringContaining('先开单计时') });
    const [n] = await ctx.sql<{ regs: number }[]>`SELECT count(*)::int AS regs FROM room_registrations WHERE space_id = ${spaceId.P201!}`;
    expect(n!.regs).toBe(0);
  });
  await step('登记开房的手牌开房（使用单计时）以后：房里的客人能登记康美项目，按同房加人进、不按核定人数拦（核定 1 人，进了 2 位）', async () => {
    expect((await openUsage('P201', opener.tagCode)).status).toBe(200);
    const r1 = await register('P201', { tagCode: b.tagCode, technicianId: tech['01'] });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    const r2 = await register('P201', { tagCode: c.tagCode, technicianId: tech['02'], join: true });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    const p = await room('P201');
    expect(p).toMatchObject({ status: 'in_use', guestText: `手牌 ${opener.tagCode} · 4 人`, amount: null });
    expect(p.usage).toMatchObject({ tagCode: opener.tagCode, status: 'open' });
    expect(p.guests.map((g) => g.tagCode).sort()).toEqual([b.tagCode, c.tagCode].sort());
  });
  await step('康美部旧职责能看已开轰趴房的完整明细，F8 仍按开房状态判断', async () => {
    const kb = (await api(ctx.app, km, 'GET', '/api/room-center')).body as RoomCenterBoard;
    expect(kb.statusOnly).toBe(true);
    const full = await room('P201');
    expect(kb.rooms.find((r) => r.code === 'P201')).toMatchObject({ status: 'in_use', usage: full.usage, usageOpen: true, amount: full.amount, guests: full.guests });
    expect(kb.rooms.find((r) => r.code === 'S201')).toMatchObject({ usageOpen: false });
  });
  await step('点单挂开房的手牌（餐饮「只填房号」、房里点水吧果吧同一个口径）：有人登记了项目也不改挂', async () => {
    expect(await currentGuestOfSpace(ctx.sql, spaceId.P201!)).toEqual({ visitId: opener.visitId, tagNo: opener.tagCode, memberId: null });
  });
  await step('房费只按使用单收：这一类设了按时间的房费，下了钟过了免费时长，收银台照样不按登记另算（不重复收）', async () => {
    const cashier = async () => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${b.visitId}`)).body as { totalAmount: number; visits: { roomFees: unknown[] }[] };
    // 两位的钟都下了（还有钟没下的这一段本来就不收），过了免费时长：技师房这时候会按规则收房费
    for (const who of [b, c]) for (const s of await sessionsOf('P201', who.visitId)) expect((await finish(s.id)).status).toBe(200);
    await ageEnd('P201', 60);
    const before = (await cashier()).totalAmount;
    await rules({ roomFees: [{ businessType: '派对房', enabled: true, feeItemId: feeItem, minMinutes: 60, stepMinutes: 30, capCents: 0 }] });
    expect(await cashierRoomFees(ctx.sql, [b.visitId], new Date())).toEqual([]);
    const cp = await cashier();
    expect(cp.visits[0]!.roomFees).toEqual([]);
    expect(cp.totalAmount).toBe(before);
    await rules({ roomFees: [] });
  });
  await step('下了钟的那位不再占这间（同休息大厅）：能接着再登记一个项目；房间照旧在用（使用单还开着）', async () => {
    expect((await room('P201')).guests.some((g) => g.visitId === b.visitId)).toBe(false);
    const again = await register('P201', { tagCode: b.tagCode, technicianId: tech['03'] });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((await room('P201')).status).toBe('in_use');
  });
  await step('结束计时：费用照使用单挂开房的手牌；房里还有没做完的钟照做，做完房间才转待清', async () => {
    const p = await room('P201');
    const end = await api(ctx.app, ctx.clerk, 'POST', `/api/usages/${p.usage!.id}/end`, { clientKey: randomUUID() });
    expect(end.status, JSON.stringify(end.body)).toBe(200);
    expect((await room('P201')).status).toBe('in_use');
    expect((await room('P201')).usageOpen).toBe(false);
    // 下了钟的 c 登记单还开着（另登记、结账时才收尾），但已经不在房里：「只填房号」的点单挂还在做的 b，不挂 c（Codex 审查 #683）
    const [cReg] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_registrations WHERE visit_id = ${c.visitId} AND status = 'open'`;
    expect(cReg!.n).toBe(1);
    expect(await inRoomRegs('P201')).toEqual([b.visitId]);
    expect(await currentGuestOfSpace(ctx.sql, spaceId.P201!)).toMatchObject({ visitId: b.visitId });
    for (const s of await sessionsOf('P201', b.visitId)) if (s.status !== 'done') expect((await finish(s.id)).status).toBe(200);
    expect((await room('P201')).status).toBe('dirty');
  });
});

test('电竞房、技师房照旧（店主 2026-12-16「虫洞和电竞房……跟台位那边的流程是一样的」）', async ({ step }) => {
  await step('电竞房开着也不安排技师（ROOM_NOT_SERVICE，说只有技师房、休息大厅床位与开着的轰趴房能安排）', async () => {
    const g = await enter();
    const x = await enter();
    expect((await room('E201')).kind).toBe('party');
    expect((await openUsage('E201', g.tagCode)).status).toBe(200);
    const r = await register('E201', { tagCode: x.tagCode, technicianId: tech['01'], join: true });
    expect(r.body.error, JSON.stringify(r.body)).toMatchObject({ code: 'ROOM_NOT_SERVICE', message: expect.stringContaining('开着的轰趴房') });
    // 点单照旧挂开台的手牌
    expect(await currentGuestOfSpace(ctx.sql, spaceId.E201!)).toMatchObject({ visitId: g.visitId });
  });
  await step('技师房照旧：核定 1 人的住进 1 位以后同房加人拦（ROOM_FULL 一类），点单挂先登记的那位', async () => {
    const g = await enter();
    const x = await enter();
    expect((await register('S201', { tagCode: g.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const full = await register('S201', { tagCode: x.tagCode, technicianId: tech['02'], join: true });
    expect(full.status, JSON.stringify(full.body)).not.toBe(200);
    expect(await currentGuestOfSpace(ctx.sql, spaceId.S201!)).toMatchObject({ visitId: g.visitId });
  });
});

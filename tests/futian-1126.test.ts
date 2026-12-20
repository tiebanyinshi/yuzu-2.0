// 福田店整改（2026-11-26《福田店餐饮与房态中心整改需求文档》，docs/FUTIAN_1126.md）批次 2 的服务端用例：
//   FT-02 项目编号；FT-06 限时换技师；FT-07 括单与业绩归属；FT-09 限时撤房（免费、回空闲、留痕）；FT-10 下钟后免房费 + FT-17 ④ 按时间计费；
//   FT-11 换房只能换同类型；FT-19 补单（关联房间与时间、记「补单」、计入业绩）；CY-01 同组点单汇总。
// 三个时限都按默认 15 分钟测一遍、按自定义的值再测一遍（第七节）。时间用改库里的时刻模拟（登记时刻、上钟时刻、下钟时刻往前挪）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DiningGroupSummary } from '../src/shared/dining';
import type { RoomCenterBoard, RoomCheckoutPreview, RoomHistory } from '../src/shared/room-center';
import { supplementSlipNo } from '../src/shared/backfill';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { DEFAULT_ROOM_CENTER_RULES, roomTimeFee, type RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import type { TechnicianReport } from '../src/shared/technicians';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot = 0;
let feeItem = 0;
const tech: Record<string, number> = {};
const spaceId: Record<string, number> = {};
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,S,S301,SPA,1,合成SPA 一号,,合成 S301,',
  'L3,S,S302,SPA,2,合成SPA 二号,,合成 S302,',
  'L3,S,S303,SPA,1,合成SPA 三号,,合成 S303,',
  'L3,S,S304,SPA,1,合成SPA 四号,,合成 S304,',
  'L3,F,F311,足浴,2,合成足浴一号,,合成 F311,',
  'L2,H,H201,休息大厅,1,合成大厅床位一,,合成 H201,',
  'L2,H,H202,休息大厅,1,合成大厅床位二,,合成 H202,',
  'L2,H,H203,休息大厅,1,合成大厅床位三,,合成 H203,',
  'L2,W,W201,虫洞,1,合成虫洞一号,,合成 W201,',
  'L2,W,W202,虫洞,1,合成虫洞二号,,合成 W202,',
  // 店主 2026-12-15 需求 3：大厅里的电竞机位（不是休息床位，不安排技师）
  'L2,E,E201,大厅电竞,1,合成大厅电竞一号,,合成 E201,',
].join('\r\n');

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
const room = async (code: string) => (await board()).rooms.find((r) => r.code === code)!;
const on = (code: string, action: string) => `/api/room-center/rooms/${spaceId[code]}/${action}`;
const enter = async (n = 1) => {
  const guests = Array.from({ length: n }, () => {
    tagNo += 1;
    return { tagCode: `F${String(tagNo).padStart(3, '0')}`, zone: 'female' as const };
  });
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (r.body.visits as { id: number }[]).map((v, i) => ({ visitId: v.id, tagCode: guests[i]!.tagCode }));
};
const register = (code: string, body: Record<string, unknown>, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', on(code, 'register'), {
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
const act = async (code: string, action: string, body: Record<string, unknown> = {}, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', on(code, action), { clientKey: randomUUID(), expectedVersion: (await room(code)).version, ...body });
const bill = async (visitId: number) =>
  (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body as {
    bill: { amountCents: number };
    lines: { id: number; name: string; status: string; amount: number; sessionId: number | null; source?: string }[];
  };
const finish = (sessionId: number) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sessionId}/finish`);
const preview = async (code: string) => (await api(ctx.app, ctx.clerk, 'GET', on(code, 'checkout-preview'))).body as RoomCheckoutPreview;
const history = async (code: string) => (await api(ctx.app, ctx.clerk, 'GET', on(code, 'history'))).body as RoomHistory;
const rules = async (patch: Partial<RoomCenterRules>) => {
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RoomCenterRules;
};
/** 把这间房里的登记往前挪 minutes 分钟（模拟开房已经过了多久） */
// 登记时刻有触发器拦着不让改（正常业务不能改）：测试里临时关掉用户触发器再挪
const ageRegistration = (code: string, minutes: number) =>
  ctx.sql.begin(async (tx) => {
    await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
    await tx`UPDATE room_registrations SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE space_id = ${spaceId[code]!} AND status = 'open'`;
    await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
  });
/** 把这间房里在钟上的钟单的上钟时刻往前挪 */
const ageStart = (code: string, minutes: number) =>
  ctx.sql`UPDATE technician_sessions SET started_at = started_at - make_interval(mins => ${minutes}) WHERE space_id = ${spaceId[code]!} AND status = 'serving'`;
/** 把这间房里已下钟的钟单的下钟时刻往前挪（模拟下钟后过了多久） */
const ageEnd = (code: string, minutes: number) =>
  ctx.sql`UPDATE technician_sessions SET ended_at = ended_at - make_interval(mins => ${minutes}), started_at = started_at - make_interval(mins => ${minutes})
          WHERE space_id = ${spaceId[code]!} AND status = 'done'`;
/** 收拾干净：在钟上的下钟、退房、清洁完成 */
const release = async (code: string) => {
  for (const g of (await room(code)).guests) for (const s of g.sessions) if (s.status === 'serving') expect((await finish(s.id)).status).toBe(200);
  const p = await preview(code);
  if (p.guests.length) expect((await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true })).status).toBe(200);
  if ((await room(code)).status === 'dirty') expect((await act(code, 'cleaned')).status).toBe(200);
};
const pay = async (visitId: number) => {
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: p.totalAmount }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const report = async () => {
  const today = (await api(ctx.app, ctx.clerk, 'GET', '/api/business-day')).body.today as string;
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
  const r = await api(ctx.app, ctx.owner, 'GET', `/api/reports/technicians?from=${from}&to=${today}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as TechnicianReport;
};

beforeAll(async () => {
  ctx = await setup();
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const item = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  foot = item.body.items.find((i: { name: string }) => i.name === '足疗').id;
  // 房费项目：每小时 60 元
  const fee = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: 'SPA 房费', category: '房费', price: 6000 });
  feeItem = fee.body.items.find((i: { name: string }) => i.name === 'SPA 房费').id;
  for (const no of ['01', '02', '03', '04']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of Object.keys(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  // 8.2.37：技师到房核对手牌默认开（核对通过才计时）；这个文件测的是开房、续钟、撤房等原来的流程（开房即上钟），先关掉，核对另见 room-center-v8237.test.ts
  const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rc, tagCheck: false })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('房态中心规则（后台）', async ({ step }) => {
  await step('没设过的按默认：三个时限 15 分钟、不收房费；看板带上时限；店员不能改；时限超范围拒绝', async () => {
    const r = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect(r).toMatchObject({ swapTechMinutes: 15, revokeMinutes: 15, freeAfterClockOffMinutes: 15, roomFees: [] });
    expect(DEFAULT_ROOM_CENTER_RULES.revokeMinutes).toBe(15);
    expect((await board()).limits).toEqual({ swapTechMinutes: 15, revokeMinutes: 15, freeAfterClockOffMinutes: 15 });
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/room-center-rules', r)).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...r, revokeMinutes: 999 })).status).toBe(400);
    // 开着的计费规则要选项目
    const bad = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', {
      ...r,
      roomFees: [{ businessType: 'SPA', enabled: true, feeItemId: null, minMinutes: 60, stepMinutes: 30, capCents: 0 }],
    });
    expect(bad.status).toBe(400);
  });
  await step('房费算法（纯函数）：没到开始计费为 0；不足起步按起步；之后按计费单位向上取整；封顶', () => {
    const rule = { minMinutes: 60, stepMinutes: 30, capCents: 0 };
    const t0 = new Date('2026-11-26T10:00:00Z');
    const at = (m: number) => new Date(t0.getTime() + m * 60_000);
    expect(roomTimeFee(null, at(30), rule, 6000).amount).toBe(0);
    expect(roomTimeFee(t0, at(0), rule, 6000).amount).toBe(0);
    expect(roomTimeFee(t0, at(5), rule, 6000)).toMatchObject({ minutes: 5, chargedMinutes: 60, amount: 6000 });
    expect(roomTimeFee(t0, at(61), rule, 6000)).toMatchObject({ chargedMinutes: 90, amount: 9000 });
    expect(roomTimeFee(t0, at(240), { ...rule, capCents: 15000 }, 6000)).toMatchObject({ amount: 15000, capped: true });
  });
});

describe('FT-02 项目编号', () => {
  it('新建、修改带编号（转大写）；同一个编号不能给两个在用的项目；不带编号保持原值；清空', async () => {
    const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '编号甲', category: '足疗', price: 9800, technicianRequired: true, code: 'a01' });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const ia = a.body.items.find((i: { name: string }) => i.name === '编号甲');
    expect(ia.catalogCode).toBe('A01');
    const dup = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '编号乙', category: '足疗', price: 9800, code: 'A01' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('ITEM_CODE_TAKEN');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '编号丙', category: '足疗', price: 9800, code: 'A 0' })).status).toBe(400);
    // 编辑时不带编号（旧页面）：保持原值
    const kept = await api(ctx.app, ctx.owner, 'PUT', `/api/items/${ia.id}`, { name: '编号甲', category: '足疗', price: 9800, technicianRequired: true });
    expect(kept.body.items.find((i: { id: number }) => i.id === ia.id).catalogCode).toBe('A01');
    const cleared = await api(ctx.app, ctx.owner, 'PUT', `/api/items/${ia.id}`, { name: '编号甲', category: '足疗', price: 9800, technicianRequired: true, code: '' });
    expect(cleared.body.items.find((i: { id: number }) => i.id === ia.id).catalogCode).toBeNull();
    // 清空以后别的项目可以用
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '编号乙', category: '足疗', price: 9800, code: 'A01' })).status).toBe(200);
  });
});

test('FT-09 撤房', async ({ step }) => {
  await step('默认 15 分钟内：撤房不收费（明细作废、账单减回去）、房间回到空闲（不转待清）、技师空出来、留操作记录与审计', async () => {
    const [g] = await enter();
    const r = await register('S301', { tagCode: g!.tagCode, technicianId: tech['01'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await bill(g!.visitId)).bill.amountCents).toBe(19800);
    expect((await act('S301', 'revoke', { reason: 'x' })).status).toBe(400);
    const ok = await act('S301', 'revoke', { reason: '开错房间' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const b = await bill(g!.visitId);
    expect(b.bill.amountCents).toBe(0);
    expect(b.lines.every((l) => l.status === 'voided')).toBe(true);
    const s = await room('S301');
    expect(s.status).toBe('free');
    expect(s.guests).toEqual([]);
    const [reg] = await ctx.sql<{ closeKind: string }[]>`SELECT close_kind FROM room_registrations WHERE visit_id = ${g!.visitId}`;
    expect(reg!.closeKind).toBe('revoked');
    const h = await history('S301');
    expect(h.rows.some((x) => x.kind === 'revoke' && x.text.includes('开错房间'))).toBe(true);
    const [audit] = await ctx.sql`SELECT detail FROM audit_logs WHERE action = 'room_center_revoke' ORDER BY id DESC LIMIT 1`;
    expect(audit).toBeTruthy();
    // 技师回来了：可以马上再派给别人
    const [g2] = await enter();
    expect((await register('S301', { tagCode: g2!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    await release('S301');
  });
  await step('换过技师再撤房：换掉的钟也不算用过房间，房间照样回到空闲', async () => {
    const [g] = await enter();
    expect((await register('S301', { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const s = (await room('S301')).guests[0]!.sessions[0]!;
    const sw = await api(ctx.app, ctx.clerk, 'POST', on('S301', 'swap-tech'), { clientKey: randomUUID(), sessionId: s.id, technicianId: tech['02'], callType: 'designated', reason: '客人要换' });
    expect(sw.status, JSON.stringify(sw.body)).toBe(200);
    expect((await act('S301', 'revoke', { reason: '开错房间' })).status).toBe(200);
    expect((await room('S301')).status).toBe('free');
    expect((await bill(g!.visitId)).bill.amountCents).toBe(0);
  });
  await step('默认 15 分钟：开房 16 分钟以后不能撤（REVOKE_TOO_LATE）；已经下钟的不能撤（REVOKE_DONE）', async () => {
    const [g] = await enter();
    expect((await register('S302', { tagCode: g!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    await ageRegistration('S302', 14);
    expect((await board()).rooms.find((x) => x.code === 'S302')!.guests[0]!.since).toBeTruthy();
    await ageRegistration('S302', 2); // 一共 16 分钟
    const late = await act('S302', 'revoke', { reason: '客人不做了' });
    expect(late.status).toBe(422);
    expect(late.body.error.code).toBe('REVOKE_TOO_LATE');
    await release('S302');

    const [g2] = await enter();
    expect((await register('S302', { tagCode: g2!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    for (const s of (await room('S302')).guests[0]!.sessions) expect((await finish(s.id)).status).toBe(200);
    const done = await act('S302', 'revoke', { reason: '客人不做了' });
    expect(done.status).toBe(409);
    expect(done.body.error.code).toBe('REVOKE_DONE');
    await release('S302');
  });
  await step('自定义 30 分钟：20 分钟能撤、31 分钟不能；设成 0 是不开（REVOKE_OFF）', async () => {
    await rules({ revokeMinutes: 30 });
    expect((await board()).limits.revokeMinutes).toBe(30);
    const [g] = await enter();
    expect((await register('S303', { tagCode: g!.tagCode, technicianId: tech['03'] })).status).toBe(200);
    await ageRegistration('S303', 20);
    expect((await act('S303', 'revoke', { reason: '开错房间' })).status).toBe(200);
    const [g2] = await enter();
    expect((await register('S303', { tagCode: g2!.tagCode, technicianId: tech['03'] })).status).toBe(200);
    await ageRegistration('S303', 31);
    expect((await act('S303', 'revoke', { reason: '开错房间' })).body.error.code).toBe('REVOKE_TOO_LATE');
    await rules({ revokeMinutes: 0 });
    expect((await act('S303', 'revoke', { reason: '开错房间' })).body.error.code).toBe('REVOKE_OFF');
    await rules({ revokeMinutes: 15 });
    await release('S303');
  });
});

test('FT-06 换技师', async ({ step }) => {
  const swap = (code: string, body: Record<string, unknown>) =>
    api(ctx.app, ctx.clerk, 'POST', on(code, 'swap-tech'), { clientKey: randomUUID(), callType: 'designated', reason: '客人要换', ...body });

  await step('默认 15 分钟内能换：原明细作废、新技师挂同样的金额；新钟单回到「已派」，新技师上钟重新计时（FL6）；不写原因也行；16 分钟以后不能换', async () => {
    const [g] = await enter();
    expect((await register('S304', { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const s = (await room('S304')).guests[0]!.sessions[0]!;
    // 店主 2026-12-04「按需求方」（FL6，房12）：时限内换技师不用写原因，记「换技师」
    const ok = await swap('S304', { sessionId: s.id, technicianId: tech['02'], reason: '' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const r = await room('S304');
    expect(r.status).toBe('in_use');
    const now = r.guests[0]!.sessions.filter((x) => x.status !== 'done');
    expect(now.map((x) => x.techNo)).toEqual(['02']);
    expect(now[0]!.status).toBe('waiting');
    expect(now[0]!.startedAt).toBeNull();
    const b = await bill(g!.visitId);
    expect(b.bill.amountCents).toBe(19800);
    expect(b.lines.filter((l) => l.status === 'active')).toHaveLength(1);
    const [voided] = await ctx.sql<{ voidReason: string }[]>`SELECT void_reason FROM bill_lines WHERE session_id = ${s.id}`;
    expect(voided!.voidReason).toBe('转钟：换技师');
    // 只写一个字的拒绝（要么不写，要么至少 2 个字）
    expect((await swap('S304', { sessionId: now[0]!.id, technicianId: tech['03'], reason: '换' })).status).toBe(400);
    // 新技师上钟才开始计时
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${now[0]!.id}/start`)).status).toBe(200);
    expect((await room('S304')).guests[0]!.sessions.find((x) => x.id === now[0]!.id)!.status).toBe('serving');
    // 16 分钟以后不能再换
    await ageStart('S304', 16);
    const late = await swap('S304', { sessionId: now[0]!.id, technicianId: tech['03'] });
    expect(late.status).toBe(422);
    expect(late.body.error.code).toBe('SWAP_TOO_LATE');
    await release('S304');
  });
  await step('自定义 30 分钟：上钟 20 分钟还能换、31 分钟不能；不在这间房的钟单拒绝', async () => {
    await rules({ swapTechMinutes: 30 });
    const [g] = await enter();
    expect((await register('S304', { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    await ageStart('S304', 20);
    const s = (await room('S304')).guests[0]!.sessions[0]!;
    expect((await swap('S301', { sessionId: s.id, technicianId: tech['02'] })).body.error.code).toBe('SESSION_NOT_IN_ROOM');
    expect((await swap('S304', { sessionId: s.id, technicianId: tech['02'] })).status).toBe(200);
    const s2 = (await room('S304')).guests[0]!.sessions.find((x) => x.status === 'waiting')!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s2.id}/start`)).status).toBe(200);
    await ageStart('S304', 31);
    expect((await swap('S304', { sessionId: s2.id, technicianId: tech['03'] })).body.error.code).toBe('SWAP_TOO_LATE');
    await rules({ swapTechMinutes: 15 });
    await release('S304');
  });
});

describe('FT-07 括单', () => {
  it('括单要点钟；登记后客人与房间标「括单」；结账后业绩（点钟、金额）记在这位技师名下', async () => {
    const [g] = await enter();
    expect((await register('S301', { tagCode: g!.tagCode, technicianId: tech['04'], callType: 'rotation', bracket: true })).status).toBe(400);
    const before = (await report()).rows.find((r) => r.technicianId === tech['04']);
    const r = await register('S301', { tagCode: g!.tagCode, technicianId: tech['04'], bracket: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await room('S301')).guests[0]!.kind).toBe('bracket');
    await release('S301');
    await pay(g!.visitId);
    const after = (await report()).rows.find((x) => x.technicianId === tech['04'])!;
    expect(after.designated - (before?.designated ?? 0)).toBe(1);
    expect(after.amount - (before?.amount ?? 0)).toBe(19800);
  });
});

describe('FT-11 换房只能换同类型', () => {
  it('SPA 换足浴拒绝（MOVE_OTHER_TYPE）；SPA 换 SPA 照常', async () => {
    const [g] = await enter();
    expect((await register('S302', { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const bad = await act('S302', 'move', { toSpaceId: spaceId.F311, note: '' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('MOVE_OTHER_TYPE');
    expect((await act('S302', 'move', { toSpaceId: spaceId.S303, note: '' })).status).toBe(200);
    expect((await room('S303')).status).toBe('in_use');
    await release('S303');
    if ((await room('S302')).status === 'dirty') await act('S302', 'cleaned');
  });
});

// 店主 2026-12-11 追加第 2 条改了「房费只在收银台收」（2026-11-26）：房态中心退房时就按规则结房费、记进客人的消费，
// 有房费的不带看过的金额（seenRoomFee）不许退；收银台不再另收（docs/CRM_ROOM_FLOW.md 第 37 节）
test('FT-10 下钟后免房费 + FT-17 按时间计费（退房时结房费，店主 2026-12-11）', async ({ step }) => {
  const cashier = async (visitId: number) =>
    (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body as {
      totalAmount: number;
      visits: { visitId: number; roomFees: { room: string; chargedMinutes: number; amount: number }[]; amount: number }[];
    };

  await step('没设计费的不收；设了以后房态中心退房要看过房费才退、退房时记到账单上；收银台不再另收，房间历史有「房费」，只收一次', async () => {
    const [g] = await enter();
    expect((await register('S301', { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    for (const s of (await room('S301')).guests[0]!.sessions) expect((await finish(s.id)).status).toBe(200);
    expect((await preview('S301')).roomFee).toBeNull();
    await rules({ roomFees: [{ businessType: 'SPA', enabled: true, feeItemId: feeItem, minMinutes: 60, stepMinutes: 30, capCents: 0 }] });
    await ageEnd('S301', 10);
    expect((await preview('S301')).roomFee).toMatchObject({ amount: 0, freeMinutes: 15, tagCode: g!.tagCode });
    expect((await cashier(g!.visitId)).visits[0]!.roomFees).toEqual([]);
    await ageEnd('S301', 10); // 下钟 20 分钟：计费 5 分钟，按起步 60 分钟 = 60 元
    const p = await preview('S301');
    expect(p.roomFee).toMatchObject({ amount: 6000, chargedMinutes: 60 });
    // 房态中心退房：没带看过的房费不许退（ROOM_FEE_CONFIRM），带错的也不许（ROOM_FEE_CHANGED）
    const noFee = await act('S301', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true });
    expect(noFee.status).toBe(422);
    expect(noFee.body.error).toMatchObject({ code: 'ROOM_FEE_CONFIRM', details: { roomFee: 6000 } });
    expect((await act('S301', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: 5000 })).body.error.code).toBe('ROOM_FEE_CHANGED');
    expect((await bill(g!.visitId)).bill.amountCents).toBe(19800);
    // 看过 60 元：退房，房费记进手牌账单（198 + 60）
    expect((await act('S301', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: 6000 })).status).toBe(200);
    expect((await bill(g!.visitId)).bill.amountCents).toBe(25800);
    await act('S301', 'cleaned');
    // 收银台：房费已经在账上，预览里不再另算
    const cp = await cashier(g!.visitId);
    expect(cp.visits[0]!.roomFees).toEqual([]);
    await pay(g!.visitId);
    const b = await bill(g!.visitId);
    // 只收一次：账单上一行房费
    expect(
      b.lines.filter((l) => l.status === 'active' && l.name.includes('房费')).map((l) => l.amount),
      JSON.stringify(b.lines),
    ).toEqual([6000]);
    const [c] = await ctx.sql<{ amount: number; chargedMinutes: number }[]>`
      SELECT c.amount, c.charged_minutes FROM room_fee_charges c JOIN room_registrations r ON r.id = c.registration_id WHERE r.visit_id = ${g!.visitId}`;
    expect(c).toEqual({ amount: 6000, chargedMinutes: 60 });
    expect((await history('S301')).rows.some((x) => x.kind === 'room_fee')).toBe(true);
    // 重点观察：房态中心按时间计的房费（room_fee_charges）自检要认，不能报「房费与账单明细不符」；到期 2027-01-31；来源 demo 明细 768（缺陷键 room-center-room-fee-no-stay-charge）
    const roomCharges = async (db: Parameters<typeof frontdeskChecks>[0] = ctx.sql) => (await frontdeskChecks(db)).find((x) => x.key === 'room_charges')!;
    const ok = await roomCharges();
    expect(ok.ok, ok.detail).toBe(true);
    // 改坏能拦住（绕过账单保护直接改库，事务里核对后回滚）：房费那一行金额与房费记录不符、多出一行没有房费记录的客房明细
    const [line] = await ctx.sql<{ id: number }[]>`SELECT c.bill_line_id AS id FROM room_fee_charges c JOIN room_registrations r ON r.id = c.registration_id WHERE r.visit_id = ${g!.visitId}`;
    const rollback = new Error('rollback');
    await expect(
      ctx.sql.begin(async (tx) => {
        await tx`ALTER TABLE bill_lines DISABLE TRIGGER bill_lines_guard`;
        await tx`UPDATE bill_lines SET unit_price = unit_price + 1, amount = (unit_price + 1) * quantity WHERE id = ${line!.id}`;
        const bad = await roomCharges(tx);
        expect(bad.ok).toBe(false);
        expect(bad.detail).toContain(`明细 ${line!.id}`);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    await expect(
      ctx.sql.begin(async (tx) => {
        await tx`ALTER TABLE bill_lines DISABLE TRIGGER bill_lines_guard`;
        const [stray] = await tx<{ id: number }[]>`
          INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at)
          SELECT bill_id, 'room', item_id, tier, name, unit_price, quantity, amount, gen_random_uuid(), business_date, posted_by, posted_at FROM bill_lines WHERE id = ${line!.id}
          RETURNING id`;
        const bad = await roomCharges(tx);
        expect(bad.ok).toBe(false);
        expect(bad.detail).toContain(`明细 ${stray!.id}`);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
  await step('自定义免费 30 分钟：没退房直接到收银台——下钟 20 分钟不收，40 分钟收；同房后来加的客人不重复收', async () => {
    await rules({ freeAfterClockOffMinutes: 30 });
    const [g, h] = await enter(2);
    expect((await register('S302', { tagCode: g!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    expect((await register('S302', { tagCode: h!.tagCode, technicianId: tech['03'], join: true })).status).toBe(200);
    for (const gg of (await room('S302')).guests) for (const s of gg.sessions) expect((await finish(s.id)).status).toBe(200);
    await ageEnd('S302', 20);
    expect((await cashier(g!.visitId)).visits[0]!.roomFees).toEqual([]);
    await ageEnd('S302', 20);
    const cp = await cashier(g!.visitId);
    expect(cp.visits[0]!.roomFees.map((f) => f.amount)).toEqual([6000]);
    expect((await cashier(h!.visitId)).visits[0]!.roomFees).toEqual([]);
    await pay(g!.visitId);
    expect((await bill(g!.visitId)).bill.amountCents).toBe(cp.visits[0]!.amount);
    await pay(h!.visitId);
    expect((await bill(h!.visitId)).lines.some((l) => l.name.includes('房费'))).toBe(false);
    // 两位都结账离店：房间转待清
    if ((await room('S302')).status === 'dirty') await act('S302', 'cleaned');
    await rules({ freeAfterClockOffMinutes: 15, roomFees: [] });
  });
});

test('FT-19 补单', async ({ step }) => {
  await step('要「补录纸质单」权限；挂到手牌上、钟单记在这间房、记为已下钟，房间不占也不转待清；登记单记「补单」；结账后计入技师业绩', async () => {
    // 客人 4 小时前入场（按纸质单补录的接待），3 小时前做的足疗漏开了单
    tagNo += 1;
    const code = `F${String(tagNo).padStart(3, '0')}`;
    const ci = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: code, zone: 'female' }],
      backfill: { slipNo: 'CI-1', at: new Date(Date.now() - 4 * 3_600_000).toISOString() },
    });
    expect(ci.status, JSON.stringify(ci.body)).toBe(201);
    const g = { visitId: ci.body.visits[0].id as number, tagCode: code };
    const startedAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const body = { tagCode: g!.tagCode, itemId: foot, tier: 'standard', technicianId: tech['03'], callType: 'designated', sellerNo: 'clerk', slipNo: 'SG-88', startedAt, expectedTotal: 19800 };
    expect((await api(ctx.app, ctx.clerk, 'POST', on('S304', 'backfill'), { clientKey: randomUUID(), ...body })).status).toBe(403);
    const before = (await report()).rows.find((r) => r.technicianId === tech['03']);
    const r = await api(ctx.app, ctx.owner, 'POST', on('S304', 'backfill'), { clientKey: randomUUID(), ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await room('S304')).status).toBe('free');
    const [s] = await ctx.sql<{ status: string; spaceId: number; roomNeutral: boolean; startedAt: Date }[]>`
      SELECT s.status, s.space_id, s.room_neutral, s.started_at FROM technician_sessions s JOIN bill_lines l ON l.session_id = s.id
      WHERE l.bill_id = (SELECT bill_id FROM visits WHERE id = ${g!.visitId}) AND l.status = 'active'`;
    expect(s).toMatchObject({ status: 'done', spaceId: spaceId.S304, roomNeutral: true });
    expect(Math.abs(new Date(s!.startedAt).getTime() - new Date(startedAt).getTime())).toBeLessThan(60_000);
    const [reg] = await ctx.sql<{ kind: string; status: string; closeKind: string }[]>`SELECT kind, status, close_kind FROM room_registrations WHERE visit_id = ${g!.visitId}`;
    expect(reg).toEqual({ kind: 'backfill', status: 'closed', closeKind: 'backfill' });
    const h = await history('S304');
    expect(h.rows.some((x) => x.kind === 'backfill' && x.text.includes('SG-88'))).toBe(true);
    // 48 小时以前的不能补；客人不在店的不能补
    const old = await api(ctx.app, ctx.owner, 'POST', on('S304', 'backfill'), { clientKey: randomUUID(), ...body, startedAt: new Date(Date.now() - 49 * 3_600_000).toISOString() });
    expect(old.body.error.code).toBe('BACKFILL_WINDOW');
    await pay(g!.visitId);
    const after = (await report()).rows.find((x) => x.technicianId === tech['03'])!;
    expect(after.amount - (before?.amount ?? 0)).toBe(19800);
    const gone = await api(ctx.app, ctx.owner, 'POST', on('S304', 'backfill'), { clientKey: randomUUID(), ...body });
    expect(gone.body.error.code).toBe('TAG_NOT_IN_STORE');
  });
  await step('店主 2026-12-15 需求 3：虫洞位、大厅电竞补不了单（以前只拦客房与开单即占用的房间，电竞、虫洞补得进去、记上技师）；登记、安排休息同样拒绝', async () => {
    tagNo += 1;
    const code = `F${String(tagNo).padStart(3, '0')}`;
    const ci = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: code, zone: 'female' }],
      backfill: { slipNo: 'CI-3', at: new Date(Date.now() - 4 * 3_600_000).toISOString() },
    });
    expect(ci.status, JSON.stringify(ci.body)).toBe(201);
    const visitId = ci.body.visits[0].id as number;
    const body = {
      tagCode: code,
      itemId: foot,
      tier: 'standard',
      technicianId: tech['03'],
      callType: 'designated',
      sellerNo: 'clerk',
      slipNo: 'SG-89',
      startedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      expectedTotal: 19800,
    };
    for (const [spot, text] of [
      ['E201', '是「大厅电竞」，不安排技师'],
      ['W201', '是虫洞位，不安排技师'],
    ] as const) {
      const r = await api(ctx.app, ctx.owner, 'POST', on(spot, 'backfill'), { clientKey: randomUUID(), ...body });
      expect(r.status, spot).toBe(422);
      expect(r.body.error.code, spot).toBe('ROOM_NOT_SERVICE');
      expect(r.body.error.message, spot).toContain(text);
      const reg = await register(spot, { tagCode: code, technicianId: tech['03'] }, ctx.owner);
      expect(reg.body.error?.code, `${spot} ${JSON.stringify(reg.body)}`).toBe('ROOM_NOT_SERVICE');
      const rest = await api(ctx.app, ctx.owner, 'POST', on(spot, 'rest'), { clientKey: randomUUID(), tagCode: code });
      expect(rest.body.error?.code, `${spot} ${JSON.stringify(rest.body)}`).toBe('NOT_LOBBY_BED');
    }
    // 一样也没记上：没有明细、钟单、登记单
    const [n] = await ctx.sql<{ lines: number; regs: number }[]>`
      SELECT (SELECT count(*)::int FROM bill_lines WHERE bill_id = (SELECT bill_id FROM visits WHERE id = ${visitId})) AS lines,
             (SELECT count(*)::int FROM room_registrations WHERE visit_id = ${visitId}) AS regs`;
    expect(n).toEqual({ lines: 0, regs: 0 });
    // 看板：电竞机位是「大厅」一类、不是床位；虫洞带 wormhole
    expect((await room('E201')).kind).toBe('hall');
    expect((await room('W201')).wormhole).not.toBeNull();
    await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/visits/${visitId}/cancel`, { reason: '合成用例收拾' });
  });
  await step('手工单号选填（8.3.43）：不填记 BD-月日-时分（按实际开始时间、门店时区），只记一条补录记录（以前记两条），房间历史写「没填手工单号」；以前记「补单」被数据库拒', async () => {
    tagNo += 1;
    const code = `F${String(tagNo).padStart(3, '0')}`;
    const ci = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: code, zone: 'female' }],
      backfill: { slipNo: 'CI-2', at: new Date(Date.now() - 3 * 3_600_000).toISOString() },
    });
    expect(ci.status, JSON.stringify(ci.body)).toBe(201);
    const visitId = ci.body.visits[0].id as number;
    const startedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const body = { tagCode: code, itemId: foot, tier: 'standard', technicianId: tech['03'], callType: 'designated', sellerNo: 'clerk', startedAt, expectedTotal: 19800 };
    const clientKey = randomUUID();
    const r = await api(ctx.app, ctx.owner, 'POST', on('S304', 'backfill'), { clientKey, ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 原样重提：同一个号、不多挂一笔
    expect((await api(ctx.app, ctx.owner, 'POST', on('S304', 'backfill'), { clientKey, ...body })).status).toBe(200);
    const slip = supplementSlipNo(new Date(startedAt), ctx.config.timezone);
    expect(slip).toMatch(/^BD-\d{4}-\d{4}$/);
    const rows = await ctx.sql<{ slipNo: string }[]>`SELECT slip_no FROM backfill_entries WHERE visit_id = ${visitId} AND kind = 'charges'`;
    expect(rows).toEqual([{ slipNo: slip }]);
    const h = await history('S304');
    expect(h.rows.some((x) => x.kind === 'backfill' && x.text.includes(`单号 ${slip}（没填手工单号）`) && !x.text.includes('手工单 BD'))).toBe(true);
    await pay(visitId);
  });
});

describe('CY-01 同组点单汇总', () => {
  it('同组客人每位的菜（单价、份数、金额）与全组合计；退掉的不算；没有同组的只列自己', async () => {
    const dish = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成橙汁', category: '饮品', price: 2800 });
    const dishId = dish.body.items.find((i: { name: string }) => i.name === '合成橙汁').id;
    const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '合成水吧' });
    const stationId = st.body.stations.find((s: { name: string }) => s.name === '合成水吧').id;
    await mapItems(ctx, [{ id: dishId, stationId }]);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
    const [a, b] = await enter(2);
    const order = (visitId: number, quantity: number) =>
      api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines: [{ itemId: dishId, quantity }], expectedTotal: 2800 * quantity });
    expect((await order(a!.visitId, 2)).status).toBe(200);
    expect((await order(b!.visitId, 1)).status).toBe(200);
    const sum = (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/group?visit=${a!.visitId}`)).body as DiningGroupSummary;
    expect(sum.groupId).not.toBeNull();
    expect(sum.members.map((m) => [m.tagCode, m.quantity, m.amount])).toEqual([
      [a!.tagCode, 2, 5600],
      [b!.tagCode, 1, 2800],
    ]);
    expect(sum.members[0]!.lines[0]).toMatchObject({ name: '合成橙汁', unitPrice: 2800, quantity: 2, amount: 5600 });
    expect([sum.quantity, sum.amount]).toEqual([3, 8400]);
    const [solo] = await enter();
    expect((await order(solo!.visitId, 1)).status).toBe(200);
    const one = (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/group?visit=${solo!.visitId}`)).body as DiningGroupSummary;
    expect(one.groupId).toBeNull();
    expect(one.members).toHaveLength(1);
  });
});

// ───────────────────────── 批次 3 ─────────────────────────

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const upload = async (cookie: string) => {
  const r = await api(ctx.app, cookie, 'POST', '/api/oa/attachments', { clientKey: randomUUID(), fileName: '留宿确认单.jpg', mime: 'image/jpeg', data: JPEG.toString('base64') });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as number;
};

test('FT-03 留宿确认单照片 + FT-04 待清房标留宿', async ({ step }) => {
  await step('过夜客人：不传照片照样开房（待补传）；补传以后详情里看得到（已上传）；没选过夜的不收；退房以后待清的卡片标「留宿」，清洁完成就没了', async () => {
    const [g] = await enter();
    const r = await register('S302', { tagCode: g!.tagCode, technicianId: tech['01'], overnight: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    let guest = (await room('S302')).guests[0]!;
    expect(guest.overnight).toBe(true);
    expect(guest.overnightPhotos).toEqual([]);
    const att = await upload(ctx.clerk);
    const body = { registrationId: guest.registrationId, attachmentId: att };
    const ok = await api(ctx.app, ctx.clerk, 'POST', on('S302', 'overnight-photo'), body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // 重提同一张照样成功、不重复
    expect((await api(ctx.app, ctx.clerk, 'POST', on('S302', 'overnight-photo'), body)).status).toBe(200);
    guest = (await room('S302')).guests[0]!;
    expect(guest.overnightPhotos).toHaveLength(1);
    expect((await api(ctx.app, ctx.owner, 'GET', guest.overnightPhotos[0]!.url)).status).toBe(200);
    // 挂到别的房间的登记上拒绝
    expect((await api(ctx.app, ctx.clerk, 'POST', on('S303', 'overnight-photo'), { registrationId: guest.registrationId, attachmentId: await upload(ctx.clerk) })).status).toBe(404);
    const [audit] = await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'room_center_overnight_photo'`;
    expect(audit).toBeTruthy();
    await release('S302'); // 退房 → 待清 → release 里清洁完成；这里分开看
  });
  await step('待清的房间：上次的客人过夜标「留宿」，没过夜的不标；清洁完成以后不再标', async () => {
    const [a] = await enter();
    expect((await register('S303', { tagCode: a!.tagCode, technicianId: tech['01'], overnight: true })).status).toBe(200);
    const [b] = await enter();
    expect((await register('S304', { tagCode: b!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    // 不过夜的客人传留宿确认单拒绝
    const reg = (await room('S304')).guests[0]!.registrationId;
    expect((await api(ctx.app, ctx.clerk, 'POST', on('S304', 'overnight-photo'), { registrationId: reg, attachmentId: await upload(ctx.clerk) })).body.error.code).toBe('NOT_OVERNIGHT');
    for (const code of ['S303', 'S304']) {
      for (const s of (await room(code)).guests[0]!.sessions) expect((await finish(s.id)).status).toBe(200);
      const p = await preview(code);
      expect((await act(code, 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true })).status).toBe(200);
    }
    expect(await room('S303')).toMatchObject({ status: 'dirty', dirtyOvernight: true });
    expect(await room('S304')).toMatchObject({ status: 'dirty', dirtyOvernight: false });
    expect((await act('S303', 'cleaned')).status).toBe(200);
    expect(await room('S303')).toMatchObject({ status: 'free', dirtyOvernight: false });
    expect((await act('S304', 'cleaned')).status).toBe(200);
  });
});

describe('FT-13 / RF125 康美部房内明细与撤权', () => {
  it('新建的康美部员工、主管看到完整房内明细，去掉房内项目操作后卡片只有房态与手牌号，没有项目、技师、金额、客人姓名；历史拒绝，结账预览与查客人只给精简的；店主照常看全', async () => {
    const hire = async (username: string, position: string) => {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
      return login(ctx.app, username);
    };
    const staff = await hire('km_staff', 'kangmei.staff');
    const lead = await hire('km_lead', 'kangmei.lead');
    const [g] = await enter();
    expect((await register('S301', { tagCode: g!.tagCode, technicianId: tech['03'], note: '靠窗' })).status).toBe(200);
    const expected = await room('S301');
    for (const [cookie, username] of [
      [staff, 'km_staff'],
      [lead, 'km_lead'],
    ] as const) {
      const detailed = (await api(ctx.app, cookie, 'GET', '/api/room-center')).body as RoomCenterBoard;
      const own = detailed.rooms.find((r) => r.code === 'S301')!;
      expect(own.guests).toEqual(expected.guests);
      expect(own.orders).toEqual(expected.orders);
      expect(own.techText).toBe(expected.techText);
      expect(own.amount).toBe(19800);
      expect((await api(ctx.app, cookie, 'GET', on('S301', 'history'))).status).toBe(403);
      await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: [], remove: ['room.session'] })} WHERE username = ${username}`;
      const b = (await api(ctx.app, cookie, 'GET', '/api/room-center')).body as RoomCenterBoard;
      expect(b.statusOnly).toBe(true);
      const card = b.rooms.find((r) => r.code === 'S301')!;
      expect(card.status).toBe('in_use');
      expect(card.guests.map((x) => x.tagCode)).toEqual([g!.tagCode]);
      expect(card.guestText).toBe(`手牌 ${g!.tagCode}`);
      const text = JSON.stringify(card);
      for (const secret of ['足疗', '技师03', '19800', '靠窗', 'clerk']) expect(text, secret).not.toContain(secret);
      expect([card.amount, card.techText, card.orders]).toEqual([null, null, null]);
      expect(b.todayBookings).toEqual([]);
      expect((await api(ctx.app, cookie, 'GET', on('S301', 'history'))).status).toBe(403);
      // 店主 2026-12-15（docs/CRM_ROOM_FLOW.md 第 55 节）：康美部能用「项目安排」，按手牌查客人只给出单要的——姓名、性别、登记在哪间；
      // 账单金额、消费、档阶、电话、备注照 FT-13 不给（没有「项目安排」的照旧 403，见 crm-room-flow-p02.test.ts）
      const gl = await api(ctx.app, cookie, 'GET', `/api/room-center/guest?tag=${g!.tagCode}`);
      expect(gl.status, JSON.stringify(gl.body)).toBe(200);
      expect(gl.body).toMatchObject({ tagCode: g!.tagCode, billAmount: 0, memberGradeLabel: null, profile: { phone: null, remark: '', dining: { amount: 0 }, massage: { amount: 0 } } });
      for (const secret of ['19800', '足疗', '技师03']) expect(JSON.stringify(gl.body), secret).not.toContain(secret);
      await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({})} WHERE username = ${username}`;
    }
    // 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 60 节）：康美部靠「房间调度」退房，预览只给房费与几个没做完——账、项目、技师照 FT-13 不给
    const kmPreview = await api(ctx.app, lead, 'GET', on('S301', 'checkout-preview'));
    expect(kmPreview.status, JSON.stringify(kmPreview.body)).toBe(200);
    expect(kmPreview.body).toMatchObject({ statusOnly: true, unpaidTotal: 0 });
    for (const secret of ['足疗', '技师03', '19800']) expect(JSON.stringify(kmPreview.body), secret).not.toContain(secret);
    // 店主 2026-11-27：康美部能给房里的客人挂零售、杂项（照卡片上的客人挂），结账照旧只在前厅收银台
    const fee = ((await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '康美部杂项费', category: '杂项', price: 3000 })).body.items as { id: number; name: string }[]).find(
      (i) => i.name === '康美部杂项费',
    )!.id;
    const kmCard = ((await api(ctx.app, staff, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.code === 'S301')!;
    expect(kmCard.guests[0]!.visitId).toBe(g!.visitId);
    const before = (await bill(g!.visitId)).bill.amountCents;
    const posted = await api(ctx.app, staff, 'POST', on('S301', 'goods'), { clientKey: randomUUID(), visitId: kmCard.guests[0]!.visitId, lines: [{ itemId: fee, quantity: 1 }], expectedTotal: 3000 });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    expect((posted.body as RoomCenterBoard).statusOnly).toBe(true);
    expect((await bill(g!.visitId)).bill.amountCents).toBe(before + 3000);
    // 手动金额要「手动输入金额」权限，康美部员工没有
    expect((await api(ctx.app, staff, 'POST', on('S301', 'goods'), { clientKey: randomUUID(), visitId: g!.visitId, customLines: [{ name: '其他', amount: 500 }], expectedTotal: 500 })).status).toBe(
      403,
    );
    expect((await api(ctx.app, staff, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: [g!.visitId] })).status).toBe(403);
    const full = (await api(ctx.app, ctx.owner, 'GET', '/api/room-center')).body as RoomCenterBoard;
    expect(full.statusOnly).toBe(false);
    expect(JSON.stringify(full.rooms.find((r) => r.code === 'S301'))).toContain('足疗');
    await release('S301');
  });
});

// ───────────────────────── 批次 4 ─────────────────────────

describe('FT-14 同一工位同时做多个项目', () => {
  it('登记以后再加一个项目（另一位技师）：两张钟单同时在钟、各自计费；分别下钟；结账后业绩各算各的', async () => {
    const [g] = await enter();
    expect((await register('S303', { tagCode: g!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    const before = await report();
    const add = await api(ctx.app, ctx.clerk, 'POST', on('S303', 'add-item'), {
      clientKey: randomUUID(),
      visitId: g!.visitId,
      itemId: foot,
      tier: 'standard',
      technicianId: tech['02'],
      callType: 'designated',
      expectedTotal: 19800,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    const r = await room('S303');
    expect(r.guests).toHaveLength(1);
    const ss = r.guests[0]!.sessions;
    expect(ss.map((x) => [x.techNo, x.status])).toEqual([
      ['01', 'serving'],
      ['02', 'serving'],
    ]);
    expect((await bill(g!.visitId)).bill.amountCents).toBe(39600);
    expect((await history('S303')).rows.some((x) => x.kind === 'add_item')).toBe(true);
    // 不在这间房的客人不能加
    const [other] = await enter();
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', on('S303', 'add-item'), {
          clientKey: randomUUID(),
          visitId: other!.visitId,
          itemId: foot,
          technicianId: tech['03'],
          callType: 'designated',
          expectedTotal: 19800,
        })
      ).body.error.code,
    ).toBe('GUEST_NOT_IN_ROOM');
    expect((await finish(ss[0]!.id)).status).toBe(200);
    expect((await room('S303')).guests[0]!.sessions.find((x) => x.techNo === '02')!.status).toBe('serving');
    await release('S303');
    await pay(g!.visitId);
    const after = await report();
    const diff = (no: string) => (after.rows.find((x) => x.technicianId === tech[no])?.amount ?? 0) - (before.rows.find((x) => x.technicianId === tech[no])?.amount ?? 0);
    expect([diff('01'), diff('02')]).toEqual([19800, 19800]);
  });
});

test('FT-15 休息大厅分区 + FT-16 大厅开单 + FT-12 下钟即空', async ({ step }) => {
  await step('后台建分区、把床位归进去；看板卡片带分区；重名拒绝；停用分区床位挪出来', async () => {
    const z1 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones', { name: 'A 区', sortOrder: 1 });
    expect(z1.status, JSON.stringify(z1.body)).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones', { name: 'a 区' })).status).toBe(409);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/hall-zones', { name: 'C 区' })).status).toBe(403);
    const z2 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/hall-zones', { name: '第二排', sortOrder: 2 });
    const zones = z2.body.zones as { id: number; name: string }[];
    const [a, b] = [zones.find((z) => z.name === 'A 区')!.id, zones.find((z) => z.name === '第二排')!.id];
    expect((z2.body.beds as { code: string }[]).map((x) => x.code)).toEqual(['H201', 'H202', 'H203']);
    // 不是床位的不能分区
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/hall-zones/beds', { beds: [{ spaceId: spaceId.S301, zoneId: a }] })).status).toBe(422);
    const saved = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/hall-zones/beds', {
      beds: [
        { spaceId: spaceId.H201, zoneId: a },
        { spaceId: spaceId.H202, zoneId: a },
        { spaceId: spaceId.H203, zoneId: b },
      ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    // 店主 2026-12-14：房态上的分区不再用后台建的（A 区、第二排），按床位号的排分——H201～H203 都在 H2排；只有床位有排（S301 不是床位）
    const bd = await board();
    expect(bd.hallZones).toEqual([{ id: 'H2', name: 'H2排' }]);
    expect(bd.rooms.find((r) => r.code === 'H203')!.hallZone).toEqual({ id: 'H2', name: 'H2排' });
    expect(bd.rooms.find((r) => r.code === 'S301')!.hallZone).toBeNull();
    // 停用后台的第二排：后台里 H203 挪出来，房态上照旧按床位号在 H2排
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/hall-zones/${b}`, { name: '第二排', sortOrder: 2, active: false })).status).toBe(200);
    expect((await room('H203')).hallZone).toEqual({ id: 'H2', name: 'H2排' });
    expect(((await api(ctx.app, ctx.owner, 'GET', '/api/admin/hall-zones')).body as { beds: { code: string; zoneId: number | null }[] }).beds.find((x) => x.code === 'H203')!.zoneId).toBeNull();
  });
  await step('大厅床位能登记（选床位、项目、技师）；技师下钟床位马上空闲（不转待清）；这位客人再去别的床位登记，原来那张自动收尾', async () => {
    const [g] = await enter();
    const r = await register('H201', { tagCode: g!.tagCode, technicianId: tech['03'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const bed = await room('H201');
    expect(bed.status).toBe('in_use');
    for (const s of bed.guests[0]!.sessions) expect((await finish(s.id)).status).toBe(200);
    expect(await room('H201')).toMatchObject({ status: 'free', guests: [] });
    // 这位客人还能马上登记别的床位（原来那张登记单自动按退房收尾）
    const look = await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/guest?tag=${g!.tagCode}`);
    expect(look.body.registeredIn).toBeNull();
    expect((await register('H202', { tagCode: g!.tagCode, technicianId: tech['04'] })).status).toBe(200);
    const [old] = await ctx.sql<{ status: string; closeKind: string }[]>`
      SELECT status, close_kind FROM room_registrations WHERE visit_id = ${g!.visitId} AND space_id = ${spaceId.H201!}`;
    expect(old).toEqual({ status: 'closed', closeKind: 'checkout' });
    for (const s of (await room('H202')).guests[0]!.sessions) expect((await finish(s.id)).status).toBe(200);
    expect((await room('H202')).status).toBe('free');
    // 技师房间照旧：下钟以后不退房还是在用，退了才待清
    const [k] = await enter();
    expect((await register('S304', { tagCode: k!.tagCode, technicianId: tech['01'] })).status).toBe(200);
    for (const s of (await room('S304')).guests[0]!.sessions) expect((await finish(s.id)).status).toBe(200);
    expect((await room('S304')).status).toBe('in_use');
    await release('S304');
  });
});

describe('FT-17 零售与杂项', () => {
  it('后台设的分类里的项目能挂到房里客人的手牌上；别的分类、要技师的拒绝；手动金额要权限；房间历史有记录', async () => {
    const mk = async (name: string, category: string, price: number) =>
      ((await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, price })).body.items as { id: number; name: string }[]).find((i) => i.name === name)!.id;
    const cig = await mk('合成香烟', '零售', 3500);
    const clean = await mk('合成清洁费', '杂项', 5000);
    const tea = await mk('合成茶位', '茶位', 1000);
    const [g] = await enter();
    expect((await register('S301', { tagCode: g!.tagCode, technicianId: tech['02'] })).status).toBe(200);
    const goods = (body: Record<string, unknown>, cookie = ctx.clerk) => api(ctx.app, cookie, 'POST', on('S301', 'goods'), { clientKey: randomUUID(), visitId: g!.visitId, ...body });
    // 房间历史按房间记（前面的用例在 S301 也挂过）：只数这一段新加的
    const goodsBefore = (await history('S301')).rows.filter((x) => x.kind === 'goods').length;
    const ok = await goods({
      lines: [
        { itemId: cig, quantity: 2 },
        { itemId: clean, quantity: 1 },
      ],
      expectedTotal: 12000,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await bill(g!.visitId)).bill.amountCents).toBe(19800 + 12000);
    expect((await goods({ lines: [{ itemId: tea, quantity: 1 }], expectedTotal: 1000 })).body.error.code).toBe('GOODS_NOT_ALLOWED');
    expect((await goods({ lines: [{ itemId: foot, quantity: 1 }], expectedTotal: 19800 })).body.error.code).toBe('GOODS_NOT_ALLOWED');
    // 手动金额：前台有权限
    expect((await goods({ customLines: [{ name: '损坏赔偿', amount: 2000 }], expectedTotal: 2000 })).status).toBe(200);
    expect((await history('S301')).rows.filter((x) => x.kind === 'goods')).toHaveLength(goodsBefore + 2);
    // 后台改了分类：茶位也能挂
    await rules({ goodsCategories: ['零售', '杂项', '茶位'] });
    expect((await goods({ lines: [{ itemId: tea, quantity: 1 }], expectedTotal: 1000 })).status).toBe(200);
    await rules({ goodsCategories: ['零售', '杂项'] });
    await release('S301');
  });
});

describe('FT-18 虫洞位', () => {
  it('下单三步（手牌、性别、虫洞号）收后台设的费用；同一个虫洞、同一位客人同时一张；离开以后空闲；清洁时段里没人的是待清、不能下单', async () => {
    const fee = ((await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '合成虫洞费', category: '虫洞', price: 3800 })).body.items as { id: number; name: string }[]).find(
      (i) => i.name === '合成虫洞费',
    )!.id;
    const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    await rules({ wormhole: { ...cur.wormhole, feeItemId: fee, cleanWindows: [] } });
    const bd = await board();
    expect(bd.wormholeFee).toMatchObject({ itemId: fee, price: 3800 });
    expect(bd.rooms.find((r) => r.code === 'W201')).toMatchObject({ status: 'free', wormhole: { stay: null } });
    const [g, h] = await enter(2);
    const open = (code: string, body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', on(code, 'wormhole'), { clientKey: randomUUID(), gender: 'female', expectedFee: 3800, ...body });
    expect((await open('S302', { tagCode: g!.tagCode })).body.error.code).toBe('NOT_WORMHOLE');
    expect((await open('W201', { tagCode: g!.tagCode, expectedFee: 1000 })).status).toBe(409);
    const ok = await open('W201', { tagCode: g!.tagCode });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const w = await room('W201');
    expect(w).toMatchObject({ status: 'in_use', guestText: `手牌 ${g!.tagCode}`, wormhole: { stay: { tagCode: g!.tagCode, gender: 'female', fee: 3800 } } });
    expect((await bill(g!.visitId)).bill.amountCents).toBe(3800);
    expect((await open('W201', { tagCode: h!.tagCode })).body.error.code).toBe('ROOM_IN_USE');
    expect((await open('W202', { tagCode: g!.tagCode })).body.error.code).toBe('GUEST_REGISTERED');
    const leave = await api(ctx.app, ctx.clerk, 'POST', on('W201', 'wormhole-leave'), { clientKey: randomUUID(), expectedVersion: w.version });
    expect(leave.status, JSON.stringify(leave.body)).toBe(200);
    expect((await room('W201')).status).toBe('free');
    expect((await history('W201')).rows.map((x) => x.kind).slice(0, 2)).toEqual(['wormhole_out', 'wormhole_in']);
    // 清洁时段（覆盖现在）：没人的虫洞是待清，不能下单；有人的照样在用
    expect((await open('W202', { tagCode: h!.tagCode })).status).toBe(200);
    const now = new Date();
    const hm = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
    await rules({ wormhole: { ...cur.wormhole, feeItemId: fee, cleanWindows: [{ start: hm(new Date(now.getTime() - 30 * 60_000)), end: hm(new Date(now.getTime() + 30 * 60_000)) }] } });
    expect((await room('W201')).status).toBe('dirty');
    expect((await room('W202')).status).toBe('in_use');
    expect((await open('W201', { tagCode: g!.tagCode })).body.error.code).toBe('ROOM_DIRTY');
    // 时段外：空闲
    await rules({ wormhole: { ...cur.wormhole, feeItemId: fee, cleanWindows: [{ start: hm(new Date(now.getTime() + 60 * 60_000)), end: hm(new Date(now.getTime() + 90 * 60_000)) }] } });
    expect((await room('W201')).status).toBe('free');
    // 客人结账离店：虫洞自动空出来
    await pay(h!.visitId);
    expect((await room('W202')).status).toBe('free');
    await rules({ wormhole: { ...cur.wormhole, feeItemId: null, cleanWindows: [] } });
  });
});

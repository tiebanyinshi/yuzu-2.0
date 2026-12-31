// 店主 2026-12-15 需求 2：过夜标准与免房费（docs/CRM_ROOM_FLOW.md 第 56 节，PENDING_DECISIONS RF91–RF94）的服务端用例。
// 房费照「房间价格」照常结；这间房客人的按摩合计到了后台的今日过夜标准，前厅可以免房费，没到不能免、房费那一行也不能赠送打折改价。
//   · 房态 F6 退房：没到的拒绝、什么都不记；到了的记上房费再记一条收 0 的折扣，退房、收银台都不再收；
//   · 收银台还没记上的房费（直接来结账）：先记上再免，与核对同一个算法；看过的金额对不上拒绝；原样重提照认，再免一次拒绝；
//   · 已经记在账上的房费那一行：单项打折拒绝；到了的能免、能恢复原价；
//   · 后台：今日过夜标准存、读；技师房在「房间价格」对不上价的列出来；结账、退房以后自检全过。
// 全部是合成数据；时间用改库里的时刻模拟。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { VisitDetail } from '../src/shared/frontdesk';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { checkinTag, seqTag, checkoutPreview, frontdeskChecksOk, addItem, addTechnician } from './desk-kit';
import { roomKit, importSpaces, allowAllRoomMatrix } from './room-kit';

let ctx: TestContext;
let massage = 0;
const tech: Record<string, number> = {};
const { spaceId, room, act, registerRoom, roomRules: rules, preview, clean, ageRegistration } = roomKit(() => ctx);
let tagNo = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,F,F611,足浴,2,合成足浴甲,,合成 F611,',
  'L3,F,F612,足浴,2,合成足浴乙,,合成 F612,',
  'L3,F,F613,足浴,2,合成足浴丙,,合成 F613,',
  'L3,S,S611,SPA,2,合成SPA 甲,,合成 S611,',
].join('\r\n');

const enter = () => checkinTag(ctx, seqTag('N', ++tagNo), { zone: 'female' });
const register = (code: string, tagCode: string, technicianId: number) => registerRoom(code, { itemId: massage, expectedTotal: 98000, tagCode, technicianId });
const finishAll = async (code: string) => {
  for (const g of (await room(code)).guests)
    for (const s of g.sessions) if (s.status !== 'done') expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
};
const visit = async (visitId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body as VisitDetail;
const feeLines = async (visitId: number) => (await visit(visitId)).lines.filter((l) => l.status === 'active' && l.name.includes('房费'));
const cashier = (visitId: number) => checkoutPreview(ctx, [visitId]);
const waive = (body: Record<string, unknown>, key = randomUUID()) => api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/room-fees/waive', { clientKey: key, ...body });
const standard = (yuan: number) => rules({ overnightStandard: yuan * 100 });
/** 收银台结账：应收减单项打折（含免的房费）照付现金 */
const pay = async (visitId: number) => {
  const p = await cashier(visitId);
  const due = p.totalAmount - p.visits.reduce((n, v) => n + (v.lineDiscount ?? 0), 0);
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: due }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { total: p.totalAmount, due };
};
const checks = () => frontdeskChecksOk(ctx);

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'N', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  // 按摩礼遇的口径：价目表按摩那几个板块（「康疗」）算按摩
  massage = await addItem(ctx, { name: '合成全身康疗', category: '康疗', durationMinutes: 90, technicianRequired: true, price: 98000 });
  for (const no of ['01', '02']) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  await rules({ tagCheck: false });
  await allowAllRoomMatrix(ctx);
  // 在用的价目表「房间价格」：足浴房 399 元含 2 小时，超时 199 元 / 小时，封顶 999（房型名对上，F611、F612、F613 都按它）
  const [set] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, extra_price_cents, extra_minutes, cap_cents, room_numbers, sort_order)
    VALUES (${set!.id}, 'room', 'room_type', '足浴房', 'single', 39900, 120, 19900, 60, 99900, ${['F611']}, 1)`;
});
afterAll(async () => ctx.close());

describe('后台：今日过夜标准、对不上价的技师房', () => {
  it('存、读今日过夜标准（没设为 0）；技师房里「房间价格」对不上价的列出来', async () => {
    const before = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect(before.overnightStandard).toBe(0);
    expect((await standard(1800)).overnightStandard).toBe(180000);
    // 旧页面不带这一项：保持原值
    const { overnightStandard: _drop, ...old } = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
    expect(((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', old)).body as RoomCenterRules).overnightStandard).toBe(180000);
    // 负数、不是整数分拒绝
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...old, overnightStandard: -1 })).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...old, overnightStandard: 1.5 })).status).toBe(400);
    // SPA 房在价目表里没有价（足浴房按房型名对上）
    const unpriced = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules/unpriced-rooms')).body as { code: string }[];
    expect(unpriced.map((r) => r.code)).toContain('S611');
    expect(unpriced.map((r) => r.code)).not.toContain('F611');
    expect(unpriced.map((r) => r.code)).not.toContain('F612');
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/room-center-rules/unpriced-rooms')).status).toBe(403);
  });
});

describe('房态 F6 退房：免房费（已达过夜标准）', () => {
  it('没到标准拒绝、什么都不记；到了记上房费再免，收银台不再收，结账照应收减掉', async () => {
    await standard(1800);
    const a = await enter();
    expect((await register('F611', a.tagCode, tech['01']!)).status).toBe(200);
    await finishAll('F611');
    const p0 = await preview('F611');
    expect(p0.roomFee).toMatchObject({ mode: 'catalog', amount: 39900, overnight: { massage: 98000, standard: 180000, reached: false } });
    // 按摩 980，标准 1800：不能免，什么都没记
    const refused = await act('F611', 'checkout', { seenUnpaid: p0.unpaidTotal, inHouse: true, seenRoomFee: 39900, waiveRoomFee: true });
    expect(refused.status).toBe(422);
    expect(code(refused)).toBe('OVERNIGHT_NOT_REACHED');
    expect(refused.body.error.message).toContain('差 ¥820.00');
    expect((await room('F611')).status).toBe('in_use');
    expect(await feeLines(a.visitId)).toEqual([]);
    // 标准改成 900：到了
    await standard(900);
    const p1 = await preview('F611');
    expect(p1.roomFee!.overnight).toEqual({ massage: 98000, standard: 90000, reached: true });
    const ok = await act('F611', 'checkout', { seenUnpaid: p1.unpaidTotal, inHouse: true, seenRoomFee: 39900, waiveRoomFee: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await room('F611')).status).toBe('dirty');
    const [line] = await feeLines(a.visitId);
    expect(line).toMatchObject({ amount: 39900, roomFee: { registrationId: expect.any(Number) } });
    expect(line!.discount).toMatchObject({ finalAmount: 0 });
    expect(line!.discount!.reason).toBe('免房费（已达过夜标准）：按摩 ¥980.00 / 标准 ¥900.00');
    // 登记单上记的没结金额不含免掉的房费；审计照单项打折记，写明按摩与标准
    const [reg] = await ctx.sql<{ unpaidCents: number }[]>`SELECT unpaid_cents FROM room_registrations WHERE visit_id = ${a.visitId}`;
    expect(Number(reg!.unpaidCents)).toBe(98000);
    const [audit] = await ctx.sql<{ detail: { overnight: unknown; finalAmount: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'frontdesk_line_discount' AND target_id = ${String(a.visitId)} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ finalAmount: 0, overnight: { massage: 98000, standard: 90000 } });
    // 收银台：房费已经在账上（免了），不另算；应收含房费、单项打折里减掉
    const cp = await cashier(a.visitId);
    expect(cp.visits[0]!.roomFees).toEqual([]);
    expect(cp.visits[0]!.lineDiscount).toBe(39900);
    expect(cp.visits[0]!.lines.find((l) => l.id === line!.id)!.roomFee).toMatchObject({ overnight: { reached: true } });
    const paid = await pay(a.visitId);
    expect(paid.total - paid.due).toBe(39900);
    await clean('F611');
    await checks();
  });
});

test('收银台：还没记上的房费（客人直接来结账）', async ({ step }) => {
  await step('没到拒绝；金额对不上拒绝；到了先记上再免，原样重提照认、再免一次拒绝；结账照应收减掉', async () => {
    await standard(1800);
    const b = await enter();
    expect((await register('F612', b.tagCode, tech['02']!)).status).toBe(200);
    await finishAll('F612');
    // 开房 3 小时 5 分：起步 399 + 一段超时 199（换一间房：往前挪的登记不和上一位连成一段）
    await ageRegistration('F612', 185);
    const cp0 = await cashier(b.visitId);
    const fee = cp0.visits[0]!.roomFees[0]!;
    expect(fee).toMatchObject({ amount: 59800, overnight: { massage: 98000, standard: 180000, reached: false } });
    const body = { visitIds: [b.visitId], registrationId: fee.registrationId, expectedAmount: 59800 };
    // 拿别人的手牌来免这间房：这几张手牌上没有这笔房费，不去算这间房的按摩
    const stranger = await enter();
    const foreign = await waive({ ...body, visitIds: [stranger.visitId] });
    expect(code(foreign)).toBe('NO_ROOM_FEE');
    expect(JSON.stringify(foreign.body)).not.toContain('98000');
    const refused = await waive(body);
    expect(refused.status).toBe(422);
    expect(code(refused)).toBe('OVERNIGHT_NOT_REACHED');
    expect(await feeLines(b.visitId)).toEqual([]);
    await standard(900);
    // 看过的金额对不上：拒绝，什么都没记
    const stale = await waive({ ...body, expectedAmount: 39900 });
    expect(stale.status).toBe(409);
    expect(code(stale)).toBe('ROOM_FEE_CHANGED');
    expect(await feeLines(b.visitId)).toEqual([]);
    const key = randomUUID();
    const ok = await waive(body, key);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const lines = await feeLines(b.visitId);
    expect(lines.map((l) => [l.amount, l.discount?.finalAmount])).toEqual([[59800, 0]]);
    // 同一个编号原样重提：照认，不多记；换个编号再免：已经免了
    expect((await waive(body, key)).status).toBe(200);
    expect(await feeLines(b.visitId)).toHaveLength(1);
    const again = await waive(body);
    expect(again.status).toBe(409);
    expect(code(again)).toBe('ROOM_FEE_WAIVED');
    // 核对：不再算还没记的房费；单项打折里减掉免的
    const cp1 = await cashier(b.visitId);
    expect(cp1.visits[0]!.roomFees).toEqual([]);
    expect(cp1.visits[0]!.lineDiscount).toBe(59800);
    expect(cp1.totalAmount - cp0.totalAmount).toBe(0);
    const paid = await pay(b.visitId);
    expect(paid.total - paid.due).toBe(59800);
    await clean('F612');
    await checks();
  });
  await step('后台没设标准（0）：一律不能免', async () => {
    await standard(0);
    const c = await enter();
    expect((await register('F612', c.tagCode, tech['01']!)).status).toBe(200);
    await finishAll('F612');
    const fee = (await cashier(c.visitId)).visits[0]!.roomFees[0]!;
    expect(fee.overnight).toEqual({ massage: 98000, standard: 0, reached: false });
    const r = await waive({ visitIds: [c.visitId], registrationId: fee.registrationId, expectedAmount: fee.amount });
    expect(code(r)).toBe('OVERNIGHT_NOT_REACHED');
    expect((r.body as unknown as { error: { message: string } }).error.message).toContain('后台没设今日过夜标准');
    await pay(c.visitId);
    expect((await feeLines(c.visitId)).map((l) => [l.amount, l.discount])).toEqual([[39900, null]]);
    await clean('F612');
  });
});

test('收银台：已经记在账上的房费那一行', async ({ step }) => {
  await step('不能赠送、打折、改价；到了标准能免、能恢复原价再免', async () => {
    await standard(1800);
    const d = await enter();
    expect((await register('F611', d.tagCode, tech['01']!)).status).toBe(200);
    await finishAll('F611');
    const p = await preview('F611');
    // 在房态照常退房：房费记进消费
    expect((await act('F611', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: 39900 })).status).toBe(200);
    const [line] = await feeLines(d.visitId);
    expect(line).toMatchObject({ amount: 39900, discount: null });
    const discount = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${line!.id}/discount`, { clientKey: randomUUID(), reason: '合成', ...body });
    for (const body of [{ finalAmount: 0 }, { rate: 80 }, { finalAmount: 10000 }]) {
      const r = await discount(body);
      expect(r.status).toBe(422);
      expect(code(r)).toBe('ROOM_FEE_NO_DISCOUNT');
    }
    const body = { visitIds: [d.visitId], registrationId: line!.roomFee!.registrationId, expectedAmount: 39900 };
    expect(code(await waive(body))).toBe('OVERNIGHT_NOT_REACHED');
    await standard(900);
    expect((await waive(body)).status).toBe(200);
    expect((await feeLines(d.visitId))[0]!.discount).toMatchObject({ finalAmount: 0 });
    // 恢复原价：照收；再免一次照样能免
    const restore = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${line!.id}/discount/revoke`, { clientKey: randomUUID(), reason: '合成恢复' });
    expect(restore.status, JSON.stringify(restore.body)).toBe(200);
    expect((await feeLines(d.visitId))[0]!.discount).toBeNull();
    expect((await waive(body)).status).toBe(200);
    const paid = await pay(d.visitId);
    expect(paid.total - paid.due).toBe(39900);
    await clean('F611');
    await checks();
  });
  await step('收银台免了以后客人又多待：退房补上的那一行照收；两行都没免时按合计一起免', async () => {
    await standard(900);
    const e = await enter();
    expect((await register('F613', e.tagCode, tech['02']!)).status).toBe(200);
    await finishAll('F613');
    await ageRegistration('F613', 185);
    const fee = (await cashier(e.visitId)).visits[0]!.roomFees[0]!;
    expect(fee.amount).toBe(59800);
    expect((await waive({ visitIds: [e.visitId], registrationId: fee.registrationId, expectedAmount: 59800 })).status).toBe(200);
    // 又待了一小时：4 小时 5 分 = 起步 399 + 两段 199，已记 598，退房补 199
    await ageRegistration('F613', 60);
    const p = await preview('F613');
    expect(p.roomFee).toMatchObject({ amount: 19900, overnight: { massage: 98000, standard: 90000, reached: true } });
    expect((await act('F613', 'checkout', { seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: 19900 })).status).toBe(200);
    const [first] = await feeLines(e.visitId);
    expect((await feeLines(e.visitId)).map((l) => [l.amount, l.discount?.finalAmount ?? null])).toEqual([
      [59800, 0],
      [19900, null],
    ]);
    // 恢复第一行原价：两行都没免，只报一行的金额对不上，按合计一起免
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${first!.id}/discount/revoke`, { clientKey: randomUUID(), reason: '合成恢复' })).status).toBe(200);
    const body = { visitIds: [e.visitId], registrationId: fee.registrationId };
    const stale = await waive({ ...body, expectedAmount: 19900 });
    expect(code(stale)).toBe('ROOM_FEE_CHANGED');
    expect((stale.body as unknown as { error: { details: unknown } }).error.details).toEqual({ roomFee: 79700 });
    expect((await waive({ ...body, expectedAmount: 79700 })).status).toBe(200);
    expect((await feeLines(e.visitId)).map((l) => [l.amount, l.discount?.finalAmount ?? null])).toEqual([
      [59800, 0],
      [19900, 0],
    ]);
    const paid = await pay(e.visitId);
    expect(paid.total - paid.due).toBe(79700);
    await clean('F613');
    await checks();
  });
});

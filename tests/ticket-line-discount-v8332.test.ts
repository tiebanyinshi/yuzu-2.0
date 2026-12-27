// 8.3.32 门票打折 / 赠送 / 改价（2026-12-27 WCP-D4 取代 CQ7，docs/CASHIER_DISCOUNT_WCP.md）：
//   · 门票打折 / 赠送 / 改价并入每单人工优惠统一池，按 WCP 四层级双封顶校验（默认 100/90/80/0）；
//   · 超额走 ticket_line_discount 当场授权，授权人层级须满足统一池双封顶；
//   · 详情、结账预览按此刻的门票算；打折算进单项打折，结账时门票挂上账单以后记成那一行的单项折扣，这条打折记成已结账；
//   · 按折扣打的跟着门票跳档；改价绑定改价时的原价，门票价钱变了结账拒绝（要恢复原价再改）；
//   · 恢复原价要写原因；锁单时不能打、不能撤；结账以后不能再撤；反结账以后打折回到有效，重新结账再记一次；
//   · 日结的异常、审计的敏感操作里有门票打折；操作编号能查回。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { VisitDetail } from '../src/shared/frontdesk';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import type { Actor, Deps } from '../src/server/lib/context';
import { createStaff } from '../src/server/modules/staff';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { discountTicket } from '../src/server/modules/frontdesk/ticket-line-discount';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';
import { checkoutPreview, frontdeskChecksOk } from './desk-kit';

const H = 3_600_000;
let ctx: TestContext;
let deps: Deps;
let clerk: Actor;
let dutyActor: Actor;
let duty = '';
let lead = '';
let clerk2 = '';
let tagNo = 0;

/** hoursAgo 小时前接待的客人（25 小时：门票按 3 档算 ¥1098） */
const enter = async (hoursAgo = 25) => {
  tagNo += 1;
  const tagCode = `T${String(tagNo).padStart(3, '0')}`;
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] }, { actor: clerk, at: new Date(Date.now() - hoursAgo * H) });
  return { id: r.visits[0]!.id, tagCode };
};
const detail = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const preview = (id: number) => checkoutPreview(ctx, [id]);
const disc = (id: number, body: Record<string, unknown>, who = ctx.clerk, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/visits/${id}/ticket-discount`, { clientKey: key, reason: '老客', ...body });
const restore = (id: number, adjustmentId: number, who = ctx.clerk) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/visits/${id}/ticket-discount/revoke`, { clientKey: randomUUID(), adjustmentId, reason: '打错了' });
const authorize = (scope: Record<string, unknown>, username = 'duty', who = ctx.clerk) =>
  api<{ grantId: string }>(ctx.app, who, 'POST', '/api/auth/authorize', { purpose: 'ticket_line_discount', scope, mode: 'password', username, password: PASSWORD });
const pay = (id: number, total: number, lineDiscount: number, who = ctx.clerk) =>
  api<{ id: number }>(ctx.app, who, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [id],
    expectedTotal: total,
    expectedLineDiscount: lineDiscount,
    payments: total - lineDiscount > 0 ? [{ method: 'cash', amount: total - lineDiscount }] : [],
  });
const adjustmentsOf = (visitId: number) =>
  ctx.sql<{ id: number; kind: string; status: string; approvedBy: number | null; discountAmountCents: number; billLineDiscountId: number | null; tier: string }[]>`
    SELECT id, kind, status, approved_by, discount_amount_cents, bill_line_discount_id, tier FROM visit_ticket_adjustments
    WHERE visit_id = ${visitId} AND kind <> 'downgrade_tier' ORDER BY id`;
const ticketLineDiscounts = (visitId: number) =>
  ctx.sql<{ lineStatus: string; listAmount: number; finalAmount: number; rate: number | null; approvedBy: number | null; status: string }[]>`
    SELECT l.status AS line_status, d.list_amount, d.final_amount, d.rate, d.approved_by, d.status
    FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id JOIN visits v ON v.bill_id = l.bill_id
    WHERE v.id = ${visitId} AND l.ticket_type_id IS NOT NULL ORDER BY d.id`;
const checks = () => frontdeskChecksOk(ctx);

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  clerk = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false } as Actor;
  const dutyCreated = await createStaff(ctx.sql, { username: 'duty', displayName: '张经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  dutyActor = { id: dutyCreated, username: 'duty', displayName: '张经理', role: 'duty_manager', duties: [], mustChangePassword: false } as Actor;
  await createStaff(ctx.sql, { username: 'tlead', displayName: '总经办', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'clerk2', displayName: '收银二', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  lead = await login(ctx.app, 'tlead');
  clerk2 = await login(ctx.app, 'clerk2');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  for (const who of [ctx.clerk, ctx.owner]) expect((await api(ctx.app, who, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx?.close());
beforeEach(() => resetLoginThrottle());

describe('门票打折 / 赠送 / 改价（WCP 四层级统一池）', () => {
  it('按 WCP 四层级核对并支持 ticket_line_discount 授权；结账记成门票那一行的单项折扣；反结账以后回到有效、重新结账再记', async () => {
    const { id } = await enter();
    expect((await detail(id)).ticket).toMatchObject({ amount: 109800, discount: null });
    // 页面上的原价对不上、原因太短、不比原价低
    expect(code(await disc(id, { expectedAmount: 59900, rate: 90 }, duty))).toBe('TICKET_CHANGED');
    expect((await disc(id, { expectedAmount: 109800, rate: 90, reason: '短' }, duty)).status).toBe(400);
    expect((await disc(id, { expectedAmount: 109800, finalAmount: 109800 }, duty)).status).toBe(400);
    // 员工默认 100% 不可自批门票打折
    expect(code(await disc(id, { expectedAmount: 109800, rate: 90 }, ctx.clerk))).toBe('TICKET_DISCOUNT_AUTH_REQUIRED');
    // 部门负责人（90% 下限）可直接打九折；同一编号幂等
    const key = randomUUID();
    const r1 = await disc(id, { expectedAmount: 109800, rate: 90 }, duty, key);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body.ticket!.discount).toMatchObject({ mode: 'rate', rate: 90, finalAmount: 98820, discount: 10980, stale: false, reason: '老客', byName: '张经理', approvedByName: null });
    expect((await disc(id, { expectedAmount: 109800, rate: 90 }, duty, key)).status).toBe(200);
    expect(await adjustmentsOf(id)).toMatchObject([{ kind: 'discount', status: 'active', tier: 'dept_lead' }]);
    expect((await api(ctx.app, duty, 'GET', `/api/frontdesk/ops/${key}?type=ticket_discount`)).body).toMatchObject({ found: true, visit: { id } });
    const p1 = await preview(id);
    expect(p1.lineDiscountAmount).toBe(10980);
    expect(p1.visits[0]).toMatchObject({ lineDiscount: 10980, ticket: { amount: 109800, discount: { finalAmount: 98820 } } });
    expect(code(await disc(id, { expectedAmount: 109800, rate: 90 }, duty))).toBe('SAME_DISCOUNT');

    // 八折超过部门负责人 9 折下限：部门负责人授权不了，总经办（8 折）可以签发 ticket_line_discount 授权
    expect(code(await authorize({ visitId: id, finalAmount: 87840, reason: '经理招待' }, 'duty'))).toBe('AUTH_NOT_ALLOWED');
    const g80 = await authorize({ visitId: id, finalAmount: 87840, reason: '经理招待' }, 'tlead');
    expect(g80.status, JSON.stringify(g80.body)).toBe(200);
    const r2 = await disc(id, { expectedAmount: 109800, rate: 80, reason: '经理招待', grantId: g80.body.grantId }, ctx.clerk);
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.ticket!.discount).toMatchObject({ rate: 80, finalAmount: 87840, approvedByName: '总经办', byName: '测试店员' });
    const adj = await adjustmentsOf(id);
    expect(adj.map((a) => a.status)).toEqual(['revoked', 'active']);
    expect(adj[1]!.tier).toBe('staff');
    expect(adj[1]!.approvedBy).not.toBeNull();
    expect((await ctx.sql<{ floorPct: number }[]>`SELECT floor_pct FROM visit_ticket_adjustments WHERE id = ${adj[1]!.id}`)[0]!.floorPct).toBe(100);

    // 结账：门票照原价挂上账单，打的折记成那一行的单项折扣（保留授权人）
    const c = await pay(id, 109800, 21960);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const tld = await ticketLineDiscounts(id);
    expect(tld).toMatchObject([{ lineStatus: 'active', listAmount: 109800, finalAmount: 87840, rate: 80, status: 'active' }]);
    expect(tld[0]!.approvedBy).not.toBeNull();
    expect((await adjustmentsOf(id))[1]).toMatchObject({ status: 'applied' });
    const payRows = await ctx.sql<{ method: string; amount: number }[]>`SELECT method, amount FROM checkout_payments WHERE checkout_id = ${c.body.id} ORDER BY id`;
    expect(payRows).toEqual(
      expect.arrayContaining([
        { method: 'cash', amount: 87840 },
        { method: 'line_discount', amount: 21960 },
      ]),
    );
    const items = await ctx.sql<{ amount: number; discount: number }[]>`SELECT amount, discount FROM checkout_items WHERE checkout_id = ${c.body.id}`;
    expect(items.reduce((n, i) => n + Number(i.amount) - Number(i.discount), 0)).toBe(87840);
    expect(code(await restore(id, adj[1]!.id))).toBe('VISIT_CLOSED');
    const h = (await detail(id)).history.filter((x) => x.undo?.target === 'ticket_discount');
    expect(h.map((x) => x.undo!.why)).toEqual(['已撤销', '已结账，要改走反结账或退款单']);

    // 反结账：门票那一行作废，打折回到有效；重新结账再记一次
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${c.body.id}/void`, { reason: '收款方式记错' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect((await adjustmentsOf(id))[1]).toMatchObject({ status: 'active', billLineDiscountId: null });
    expect((await detail(id)).ticket!.discount).toMatchObject({ finalAmount: 87840 });
    const c2 = await pay(id, 109800, 21960);
    expect(c2.status, JSON.stringify(c2.body)).toBe(200);
    const again = await ticketLineDiscounts(id);
    expect(again.map((d) => d.lineStatus)).toEqual(['voided', 'active']);
    expect(again[0]!.approvedBy).not.toBeNull();
    expect(again[1]).toMatchObject({ finalAmount: 87840, approvedBy: null });
    expect((await adjustmentsOf(id))[1]!.approvedBy).not.toBeNull();

    const day = (await ctx.sql<{ day: string }[]>`SELECT business_date::text AS day FROM visit_ticket_adjustments WHERE id = ${adj[1]!.id}`)[0]!.day;
    const s = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${day}`)).body as { anomalies: { kind: string; amount: number | null; description: string }[] };
    expect(s.anomalies.some((a) => a.kind === 'ticket_discount' && a.amount === 10980 && a.description.includes('改掉原来少收 ¥109.80 的那条'))).toBe(true);
    const audit = (await api(ctx.app, ctx.owner, 'GET', '/api/audit?actions=sensitive&limit=80')).body as { action: string }[];
    expect(audit.some((a) => a.action === 'frontdesk_ticket_discount')).toBe(true);
    await checks();
  });

  it('打折跟着门票跳档；改价绑定当时的原价：降档以后失效，结账拒绝，恢复原价以后照原价结', async () => {
    // 13 小时前接待、2 小时前由部门负责人打的九折：那时一档 ¥499，现在两档 ¥599
    const a = await enter(13);
    const at = new Date(Date.now() - 2 * H);
    await discountTicket(deps, a.id, { clientKey: randomUUID(), expectedAmount: 49900, rate: 90, reason: '老客' }, { actor: dutyActor, at });
    const da = (await detail(a.id)).ticket!;
    expect(da.amount).toBe(59900);
    expect(da.discount).toMatchObject({ listAmount: 49900, finalAmount: 53910, discount: 5990, stale: false });

    // 改价 ¥1000（部门负责人九折以内），再降一档：改价失效
    const b = await enter();
    const r = await disc(b.id, { expectedAmount: 109800, finalAmount: 100000 }, duty);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ticket!.discount).toMatchObject({ mode: 'fixed', fixedAmount: 100000, discount: 9800 });
    const d = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${b.id}/ticket-downgrade`, { clientKey: randomUUID(), fromSegments: 3, reason: '刚过点几分钟' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.ticket).toMatchObject({ amount: 59900, discount: { stale: true, discount: 0 } });
    const p = await preview(b.id);
    expect(p.lineDiscountAmount).toBe(0);
    expect(code(await pay(b.id, 59900, 0))).toBe('TICKET_DISCOUNT_STALE');
    const [adj] = await adjustmentsOf(b.id);
    expect(code(await restore(b.id, adj!.id + 999))).toBe('TICKET_DISCOUNT_CHANGED');
    const back = await restore(b.id, adj!.id, clerk2);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.ticket!.discount).toBeNull();
    expect(code(await restore(b.id, adj!.id))).toBe('NO_DISCOUNT');
    expect((await pay(b.id, 59900, 0)).status).toBe(200);
    expect(await ticketLineDiscounts(b.id)).toEqual([]);
    await checks();
  });

  it('赠送：超额需总裁当场授权；锁单时不能打、不能恢复；打过折的门票不再用会员折扣、券', async () => {
    const { id } = await enter();
    expect(code(await disc(id, { expectedAmount: 109800, rate: 0, reason: '客诉补偿' }, lead))).toBe('TICKET_DISCOUNT_AUTH_REQUIRED');
    const gFree = await authorize({ visitId: id, finalAmount: 0, reason: '客诉补偿' }, 'owner');
    expect(gFree.status, JSON.stringify(gFree.body)).toBe(200);
    const r = await disc(id, { expectedAmount: 109800, rate: 0, reason: '客诉补偿', grantId: gFree.body.grantId }, ctx.clerk);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ticket!.discount).toMatchObject({ mode: 'free', finalAmount: 0, discount: 109800, approvedByName: '测试店主' });
    const [adjRow] = await adjustmentsOf(id);
    expect(adjRow).toMatchObject({ kind: 'comp', tier: 'staff' });
    expect(adjRow!.approvedBy).not.toBeNull();
    const p = await preview(id);
    expect(p.totalAmount - (p.lineDiscountAmount ?? 0)).toBe(0);
    expect((p.countCardLines ?? []).some((l) => l.ticketTypeId !== null)).toBe(false);

    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: randomUUID(), visitIds: [id] })).status).toBe(200);
    expect(code(await restore(id, adjRow!.id))).toBe('BILL_LOCKED');
    expect(code(await disc(id, { expectedAmount: 109800, rate: 95 }, duty))).toBe('BILL_LOCKED');
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds: [id], reason: '客人要加点' })).status).toBe(200);
    const c = await pay(id, 109800, 109800, ctx.owner);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(await ticketLineDiscounts(id)).toMatchObject([{ listAmount: 109800, finalAmount: 0, rate: 0 }]);
    await checks();
  });
});

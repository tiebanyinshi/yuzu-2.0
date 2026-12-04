// 8.3.32 门票打折 / 赠送 / 改价（I16，docs/CASHIER_V8326.md 第 17 节）：
//   · 店主 2026-12-04 CQ7：下限不按岗位设——有结账权限的写原因就打折、改价，不用当场授权（8.3.44 起）；
//     只有赠送（收 0 元）与免票一样：没有「当场授权优惠」的要值班经理及以上当场授权，授权绑定这位客人、此刻的门票原价（安全审查 2eaac4b）；
//   · 详情、结账预览按此刻的门票算；打折算进单项打折，结账时门票挂上账单以后记成那一行的单项折扣，这条打折记成已结账；
//   · 按折扣打的跟着门票跳档；改价绑定改价时的原价，门票价钱变了结账拒绝（要恢复原价再改）；
//   · 恢复原价要写原因；锁单时不能打、不能撤；结账以后不能再撤；反结账以后打折回到有效，重新结账再记一次；
//   · 日结的异常、审计的敏感操作里有门票打折；操作编号能查回。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { VisitDetail } from '../src/shared/frontdesk';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import type { Actor, Deps } from '../src/server/lib/context';
import { createStaff } from '../src/server/modules/staff';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { discountTicket } from '../src/server/modules/frontdesk/ticket-line-discount';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const H = 3_600_000;
let ctx: TestContext;
let deps: Deps;
let clerk: Actor;
let clerk2: string;
let tagNo = 0;

/** hoursAgo 小时前接待的客人（25 小时：门票按 3 档算 ¥1098） */
const enter = async (hoursAgo = 25) => {
  tagNo += 1;
  const tagCode = `T${String(tagNo).padStart(3, '0')}`;
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] }, { actor: clerk, at: new Date(Date.now() - hoursAgo * H) });
  return { id: r.visits[0]!.id, tagCode };
};
const detail = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const preview = async (id: number) => (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${id}`)).body;
const disc = (id: number, body: Record<string, unknown>, who = ctx.clerk, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/visits/${id}/ticket-discount`, { clientKey: key, reason: '老客', ...body });
const restore = (id: number, adjustmentId: number, who = ctx.clerk) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/visits/${id}/ticket-discount/revoke`, { clientKey: randomUUID(), adjustmentId, reason: '打错了' });
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const authorize = (scope: Record<string, unknown>, username = 'duty') =>
  api<{ grantId: string }>(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { purpose: 'ticket_line_discount', scope, mode: 'password', username, password: PASSWORD });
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
const checks = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  clerk = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false } as Actor;
  await createStaff(ctx.sql, { username: 'duty', displayName: '张经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'clerk2', displayName: '收银二', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  clerk2 = await login(ctx.app, 'clerk2');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  for (const who of [ctx.clerk, ctx.owner]) expect((await api(ctx.app, who, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx?.close());
beforeEach(() => resetLoginThrottle());

describe('门票打折 / 赠送 / 改价', () => {
  it('写原因就打，不按岗位设下限、不用授权（CQ7）；结账记成门票那一行的单项折扣；反结账以后回到有效、重新结账再记', async () => {
    const { id } = await enter();
    expect((await detail(id)).ticket).toMatchObject({ amount: 109800, discount: null });
    // 页面上的原价对不上、原因太短、不比原价低
    expect(code(await disc(id, { expectedAmount: 59900, rate: 90 }))).toBe('TICKET_CHANGED');
    expect((await disc(id, { expectedAmount: 109800, rate: 90, reason: '短' })).status).toBe(400);
    expect((await disc(id, { expectedAmount: 109800, finalAmount: 109800 })).status).toBe(400);
    const key = randomUUID();
    const r1 = await disc(id, { expectedAmount: 109800, rate: 90 }, ctx.clerk, key);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body.ticket!.discount).toMatchObject({ mode: 'rate', rate: 90, finalAmount: 98820, discount: 10980, stale: false, reason: '老客', byName: '测试店员' });
    expect((await disc(id, { expectedAmount: 109800, rate: 90 }, ctx.clerk, key)).status).toBe(200);
    expect(await adjustmentsOf(id)).toMatchObject([{ kind: 'discount', status: 'active', tier: 'cashier' }]);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=ticket_discount`)).body).toMatchObject({ found: true, visit: { id } });
    const p1 = await preview(id);
    expect(p1.lineDiscountAmount).toBe(10980);
    expect(p1.visits[0]).toMatchObject({ lineDiscount: 10980, ticket: { amount: 109800, discount: { finalAmount: 98820 } } });
    expect(code(await disc(id, { expectedAmount: 109800, rate: 90 }))).toBe('SAME_DISCOUNT');

    // 八折、五折都不按岗位设下限：收银员写原因就打（CQ7）；不到 0 元的不签发授权（连授权人的手机号、密码都不看）
    expect(code(await authorize({ visitId: id, finalAmount: 54900, reason: '老客' }))).toBe('GRANT_NOT_NEEDED');
    expect(code(await authorize({ visitId: id, finalAmount: 87840, reason: '老客' }, 'nobody'))).toBe('GRANT_NOT_NEEDED');
    const r2 = await disc(id, { expectedAmount: 109800, rate: 80, reason: '经理招待' });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.ticket!.discount).toMatchObject({ rate: 80, finalAmount: 87840, approvedByName: null, byName: '测试店员' });
    const adj = await adjustmentsOf(id);
    expect(adj.map((a) => a.status)).toEqual(['revoked', 'active']);
    expect(adj[1]).toMatchObject({ approvedBy: null, tier: 'cashier' });
    expect((await ctx.sql<{ floorPct: number }[]>`SELECT floor_pct FROM visit_ticket_adjustments WHERE id = ${adj[1]!.id}`)[0]!.floorPct).toBe(0);

    // 结账：门票照原价挂上账单，打的折记成那一行的单项折扣
    const c = await pay(id, 109800, 21960);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(await ticketLineDiscounts(id)).toMatchObject([{ lineStatus: 'active', listAmount: 109800, finalAmount: 87840, rate: 80, status: 'active' }]);
    expect((await ticketLineDiscounts(id))[0]!.approvedBy).toBeNull();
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
    expect(again[1]).toMatchObject({ finalAmount: 87840, approvedBy: null });

    const day = (await ctx.sql<{ day: string }[]>`SELECT business_date::text AS day FROM visit_ticket_adjustments WHERE id = ${adj[1]!.id}`)[0]!.day;
    const s = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${day}`)).body as { anomalies: { kind: string; amount: number | null; description: string }[] };
    expect(s.anomalies.some((a) => a.kind === 'ticket_discount' && a.amount === 10980 && !a.description.includes('当场授权') && a.description.includes('改掉原来少收 ¥109.80 的那条'))).toBe(true);
    const audit = (await api(ctx.app, ctx.owner, 'GET', '/api/audit?actions=sensitive&limit=80')).body as { action: string }[];
    expect(audit.some((a) => a.action === 'frontdesk_ticket_discount')).toBe(true);
    await checks();
  });

  it('打折跟着门票跳档；改价绑定当时的原价：降档以后失效，结账拒绝，恢复原价以后照原价结', async () => {
    // 13 小时前接待、2 小时前打的九折：那时一档 ¥499，现在两档 ¥599
    const a = await enter(13);
    const at = new Date(Date.now() - 2 * H);
    await discountTicket(deps, a.id, { clientKey: randomUUID(), expectedAmount: 49900, rate: 90, reason: '老客' }, { actor: clerk, at });
    const da = (await detail(a.id)).ticket!;
    expect(da.amount).toBe(59900);
    expect(da.discount).toMatchObject({ listAmount: 49900, finalAmount: 53910, discount: 5990, stale: false });

    // 改价 ¥1000（收银员九折以内），再降一档：改价失效
    const b = await enter();
    const r = await disc(b.id, { expectedAmount: 109800, finalAmount: 100000 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ticket!.discount).toMatchObject({ mode: 'fixed', fixedAmount: 100000, discount: 9800 });
    const d = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${b.id}/ticket-downgrade`, { clientKey: randomUUID(), fromSegments: 3, reason: '刚过点几分钟' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.ticket).toMatchObject({ amount: 59900, discount: { stale: true, discount: 0 } });
    const p = await preview(b.id);
    expect(p.lineDiscountAmount).toBe(0);
    expect(code(await pay(b.id, 59900, 0))).toBe('TICKET_DISCOUNT_STALE');
    // 打的那一条换了：页面上的旧编号撤不了
    const [adj] = await adjustmentsOf(b.id);
    expect(code(await restore(b.id, adj!.id + 999))).toBe('TICKET_DISCOUNT_CHANGED');
    // 别的收银员也能恢复原价（与单项打折一样）
    const back = await restore(b.id, adj!.id, clerk2);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.ticket!.discount).toBeNull();
    expect(code(await restore(b.id, adj!.id))).toBe('NO_DISCOUNT');
    expect((await pay(b.id, 59900, 0)).status).toBe(200);
    expect(await ticketLineDiscounts(b.id)).toEqual([]);
    await checks();
  });

  it('赠送（收 0 元）与免票一样：收银员要值班经理及以上当场授权、店主直接送；锁单时不能打、不能恢复；打过折的门票不再用会员折扣、券', async () => {
    const { id } = await enter();
    const other = await enter();
    // 收银员按折扣 0、改价 0 都送不了，要当场授权（安全审查 2eaac4b）；另一位收银员授权不了
    expect(code(await disc(id, { expectedAmount: 109800, rate: 0, reason: '客诉补偿' }))).toBe('TICKET_DISCOUNT_AUTH_REQUIRED');
    expect(code(await disc(id, { expectedAmount: 109800, finalAmount: 0, reason: '客诉补偿' }))).toBe('TICKET_DISCOUNT_AUTH_REQUIRED');
    expect(await adjustmentsOf(id)).toEqual([]);
    expect((await authorize({ visitId: id, finalAmount: 0, reason: '客诉补偿' }, 'clerk2')).status).toBe(403);
    const g = await authorize({ visitId: id, finalAmount: 0, reason: '客诉补偿' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    // 授权绑定这位客人：拿去送别人的不行
    expect(code(await disc(other.id, { expectedAmount: 109800, rate: 0, reason: '客诉补偿', grantId: g.body.grantId }))).toBe('GRANT_SCOPE');
    const r = await disc(id, { expectedAmount: 109800, rate: 0, reason: '客诉补偿', grantId: g.body.grantId });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ticket!.discount).toMatchObject({ mode: 'free', finalAmount: 0, discount: 109800, approvedByName: '张经理' });
    expect(await adjustmentsOf(id)).toMatchObject([{ kind: 'comp', tier: 'cashier' }]);
    expect((await adjustmentsOf(id))[0]!.approvedBy).not.toBeNull();
    // 店主有「当场授权优惠」，自己直接送
    const o = await disc(other.id, { expectedAmount: 109800, finalAmount: 0, reason: '店主招待' }, ctx.owner);
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    expect(await adjustmentsOf(other.id)).toMatchObject([{ kind: 'comp', tier: 'owner', approvedBy: null }]);
    const p = await preview(id);
    expect(p.totalAmount - (p.lineDiscountAmount ?? 0)).toBe(0);
    expect((p.countCardLines ?? []).some((l) => l.ticketTypeId !== null)).toBe(false);

    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: randomUUID(), visitIds: [id] })).status).toBe(200);
    const [adj] = await adjustmentsOf(id);
    expect(code(await restore(id, adj!.id))).toBe('BILL_LOCKED');
    expect(code(await disc(id, { expectedAmount: 109800, rate: 95 }))).toBe('BILL_LOCKED');
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds: [id], reason: '客人要加点' })).status).toBe(200);
    // 门票送了，应收 0：直接结清
    const c = await pay(id, 109800, 109800, ctx.owner);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(await ticketLineDiscounts(id)).toMatchObject([{ listAmount: 109800, finalAmount: 0, rate: 0 }]);
    expect((await ticketLineDiscounts(id))[0]!.approvedBy).not.toBeNull();
    await checks();
  });
});

// 收银台改版第 4 批 ④a（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 8 节）服务端的几条：
//   · CX55 收银员只能退自己 30 分钟内、本班扫的扫码收款；其余要值班经理（有「原路退回」权限的）；
//   · CX56 「线下已退」必须选退款方式；现金退的要选从哪个钱箱拿，那个班次的应有现金扣掉这笔，日报写明怎么退的；登记以后不能改；
//   · CX57 「撤销这次扫码」：还在支付中的先去支付方查，到账了照到账，没到账的撤单；只能撤自己扫的（值班经理都能撤）。
//   CX51（扫码金额不超过还差）、CX53（已扫码的不能删、退回只能用鼠标点）在页面上，浏览器用例 frontline-cashier 里核对。
//   模拟的付款码（tests/helpers.ts 的配置）：尾号 1111 先支付中、第二次查到账，2222 一直在等，3333 到账但退款失败，其余直接成功。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let duty: string;
let clerk2: string;
let clerkShift: number;
let dutyShift: number;
let seq = 0;

const scan = async (cookie: string, tail: string, amountCents = 1_000) => {
  seq += 1;
  const r = await api(ctx.app, cookie, 'POST', '/api/pay/terminal', {
    clientKey: randomUUID(),
    provider: 'wechat',
    purpose: 'checkout',
    authCode: `1345${String(Date.now() + seq).slice(-10)}${tail}`,
    amountCents,
  });
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body as { id: number; status: string; outTradeNo: string; refunds: { id: number; status: string; amountCents: number; offlineMethod: string | null }[] };
};
const refund = (cookie: string, id: number) => api(ctx.app, cookie, 'POST', `/api/pay/terminal/${id}/refund`, { clientKey: randomUUID(), reason: '扫错了' });
const summary = async (cookie: string) =>
  (await api(ctx.app, cookie, 'GET', '/api/shifts/current')).body.shift.summary as {
    cash: { expected: number; scanRefund?: number };
    scanRefunds?: { count: number; total: number; list: { outRefundNo: string; amount: number; note: string }[] };
  };

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'xduty', displayName: '值班小李', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'xclerk2', displayName: '收银小赵', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'xduty');
  clerk2 = await login(ctx.app, 'xclerk2');
  clerkShift = (await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).body.id;
  dutyShift = (await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 10_000 })).body.id;
  expect((await api(ctx.app, clerk2, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

describe('谁能退扫码（CX55）', () => {
  it('收银员能退自己 30 分钟内、本班扫的；别人扫的、超过 30 分钟的、记在别人班次上的要值班经理', async () => {
    const own = await scan(ctx.clerk, '5501');
    const ok = await refund(ctx.clerk, own.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.refunds).toMatchObject([{ status: 'done', amountCents: 1_000 }]);

    const others = await scan(ctx.clerk, '5502');
    const no = await refund(clerk2, others.id);
    expect(no.status).toBe(403);
    expect(no.body.error).toMatchObject({ code: 'SCAN_REFUND_NEEDS_MANAGER', message: expect.stringContaining('不是你扫的') });
    expect((await refund(duty, others.id)).status).toBe(200);

    // 31 分钟前扫的（直接写一笔到账的；触发器不许改 created_at）
    const [old] = await ctx.sql<{ id: number }[]>`
      INSERT INTO pay_transactions (out_trade_no, provider, adapter, purpose, amount_cents, client_key, request_hash, staff_id, shift_id, status, provider_trade_no, paid_at, created_at, updated_at)
      SELECT 'YZPCX55OLD', 'wechat', 'mock', 'checkout', 800, ${randomUUID()}, 'cx55', id, ${clerkShift}, 'paid', 'MOCKCX55OLD',
             now() - interval '31 minutes', now() - interval '31 minutes', now() - interval '31 minutes'
      FROM staff WHERE username = 'clerk' RETURNING id`;
    const late = await refund(ctx.clerk, old!.id);
    expect(late.status).toBe(403);
    expect(late.body.error.message).toContain('30 分钟');
    expect((await refund(duty, old!.id)).status).toBe(200);

    // 记在别人的班次上的（收银员不在那个钱箱上）：也要值班经理
    const [elsewhere] = await ctx.sql<{ id: number }[]>`
      INSERT INTO pay_transactions (out_trade_no, provider, adapter, purpose, amount_cents, client_key, request_hash, staff_id, shift_id, status, provider_trade_no, paid_at)
      SELECT 'YZPCX55ELSE', 'wechat', 'mock', 'checkout', 600, ${randomUUID()}, 'cx55', id, ${dutyShift}, 'paid', 'MOCKCX55ELSE', now()
      FROM staff WHERE username = 'xclerk2' RETURNING id`;
    const gone = await refund(clerk2, elsewhere!.id);
    expect(gone.status).toBe(403);
    expect(gone.body.error.code).toBe('SCAN_REFUND_NEEDS_MANAGER');
  });
});

describe('线下已退（CX56）', () => {
  it('必须选退款方式；现金要选钱箱，记进那个班次、应有现金扣掉；日报写明；登记以后不能改', async () => {
    const t = await scan(duty, '3333', 1_200);
    expect(t.status).toBe('paid');
    const failed = (await refund(duty, t.id)).body;
    const r = failed.refunds[0];
    expect(r).toMatchObject({ status: 'failed' });

    const resolve = (body: Record<string, unknown>, cookie = duty) => api(ctx.app, cookie, 'POST', `/api/pay/refunds/${r.id}/resolve`, { action: 'offline', note: '经理在商户后台退了', ...body });
    expect((await resolve({})).status).toBe(400);
    expect((await resolve({ method: 'card' })).status).toBe(400);
    const noDrawer = await resolve({ method: 'cash' });
    expect(noDrawer.status).toBe(400);
    expect(JSON.stringify(noDrawer.body)).toContain('钱箱');
    // 收银员没有「原路退回」权限，登记不了
    expect((await resolve({ method: 'cash', shiftId: clerkShift }, ctx.clerk)).status).toBe(403);

    // 能选的钱箱：此刻当班的，自己在的那个默认选上
    const drawers = (await api(ctx.app, duty, 'GET', `/api/pay/refunds/${r.id}/refund-shifts`)).body as { shifts: { id: number; mine: boolean }[]; suggested: number };
    expect(drawers.shifts.map((s) => s.id)).toContain(clerkShift);
    expect(drawers.suggested).toBe(dutyShift);
    expect(drawers.shifts.find((s) => s.id === dutyShift)!.mine).toBe(true);

    const before = (await summary(duty)).cash.expected;
    const done = await resolve({ method: 'cash', shiftId: dutyShift });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.refunds[0]).toMatchObject({ status: 'offline', offlineMethod: 'cash', offlineNote: '经理在商户后台退了' });
    const after = await summary(duty);
    expect(after.cash.expected).toBe(before - 1_200);
    expect(after.cash.scanRefund).toBe(1_200);
    expect(after.scanRefunds).toMatchObject({ count: 1, total: 1_200, list: [{ amount: 1_200, note: '经理在商户后台退了' }] });
    // 别的班次不受影响
    expect((await summary(ctx.clerk)).cash.scanRefund).toBeUndefined();
    // 再点一次照旧（不重复扣）
    expect((await resolve({ method: 'cash', shiftId: dutyShift })).status).toBe(200);
    expect((await summary(duty)).cash.expected).toBe(before - 1_200);

    // 登记以后方式、钱箱、经过都不能改
    await expect(ctx.sql`UPDATE pay_refunds SET offline_method = 'wechat' WHERE id = ${r.id}`).rejects.toThrow();
    await expect(ctx.sql`UPDATE pay_refunds SET offline_shift_id = ${clerkShift} WHERE id = ${r.id}`).rejects.toThrow();

    // 用微信退的：不选钱箱、不进交班
    const t2 = await scan(duty, '3333', 500);
    const r2 = (await refund(duty, t2.id)).body.refunds[0];
    const w = await api(ctx.app, duty, 'POST', `/api/pay/refunds/${r2.id}/resolve`, { action: 'offline', note: '经理用个人微信转回', method: 'wechat', shiftId: dutyShift });
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    expect(w.body.refunds[0]).toMatchObject({ offlineMethod: 'wechat' });
    const [row] = await ctx.sql<{ offlineShiftId: number | null }[]>`SELECT offline_shift_id FROM pay_refunds WHERE id = ${r2.id}`;
    expect(row!.offlineShiftId).toBeNull();
    expect((await summary(duty)).cash.scanRefund).toBe(1_200);

    // 日报「线下已退」写明怎么退的
    const today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
    const report = (await api(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${today}`)).body as { groups: { kind: string; items: { docNo: string; description: string }[] }[] };
    const items = report.groups.find((g) => g.kind === 'pay_refund_offline')!.items;
    expect(items.find((x) => x.docNo === t.outTradeNo)!.description).toContain('现金退');
    expect(items.find((x) => x.docNo === t2.outTradeNo)!.description).toContain('微信退');
  });
});

describe('撤销这次扫码（CX57）', () => {
  it('还在支付中的去支付方撤单；撤之前到账了照到账；只能撤自己扫的，值班经理都能撤', async () => {
    const waiting = await scan(ctx.clerk, '2222');
    expect(waiting.status).toBe('paying');
    const cancel = (cookie: string, id: number) => api(ctx.app, cookie, 'POST', `/api/pay/terminal/${id}/cancel`, {});
    expect((await cancel(clerk2, waiting.id)).status).toBe(403);
    const closed = await cancel(ctx.clerk, waiting.id);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body).toMatchObject({ status: 'closed', failReason: '收银员撤销了这次扫码' });
    // 再点一次：照旧是撤销了的
    expect((await cancel(ctx.clerk, waiting.id)).body.status).toBe('closed');
    // 撤销了的不能入账
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/pay/terminal/open')).body.some((x: { id: number }) => x.id === waiting.id)).toBe(false);

    // 尾号 1111：第一次查还在支付中，第二次（撤销时先查）到账了，照到账、不撤
    const slow = await scan(ctx.clerk, '1111');
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/pay/terminal/${slow.id}`)).body.status).toBe('paying');
    const paid = await cancel(ctx.clerk, slow.id);
    expect(paid.body.status).toBe('paid');

    // 值班经理能撤收银员的
    const other = await scan(clerk2, '2222');
    expect((await cancel(duty, other.id)).body.status).toBe('closed');
  });
});

describe('线下已退：交班以后原样重提（#332 第三节）', () => {
  it('第一次已经登记、回包丢了，钱箱随后交班：原样重提回原结果，不报钱箱交了班；换了内容的照旧拒绝', async () => {
    // 另开一位值班经理的班：前面几条在 duty 的班里留着没入账的扫码，交不了班
    await createStaff(ctx.sql, { username: 'xduty9', displayName: '值班九', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
    const duty = await login(ctx.app, 'xduty9');
    const dutyShift = (await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 10_000 })).body.id;
    const t = await scan(duty, '3333', 700);
    const r = (await refund(duty, t.id)).body.refunds[0];
    const resolve = (body: Record<string, unknown>) =>
      api(ctx.app, duty, 'POST', `/api/pay/refunds/${r.id}/resolve`, { action: 'offline', note: '经理从钱箱退了', method: 'cash', shiftId: dutyShift, ...body });
    const first = await resolve({});
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const before = await summary(duty);
    const closed = await api(ctx.app, duty, 'POST', `/api/shifts/${dutyShift}/close`, { countedCash: Math.max(0, before.cash.expected), expectedCash: before.cash.expected });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);

    // 原来：409 REFUND_SHIFT_CLOSED，看着像没登记成
    const again = await resolve({});
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.refunds).toEqual(first.body.refunds);
    const [row] = await ctx.sql<{ n: number; shift: number }[]>`SELECT count(*)::int AS n, max(offline_shift_id)::int AS shift FROM pay_refunds WHERE id = ${r.id} AND status = 'offline'`;
    expect(row).toEqual({ n: 1, shift: dutyShift });
    const audits = await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'pay_terminal' AND target_type = 'pay_refund' AND target_id = ${String(r.id)} AND detail->>'op' = 'offline'`;
    expect(audits).toHaveLength(1);
    // 内容换了（说明不一样）、钱箱又交了班：照旧拒绝
    const other = await resolve({ note: '换了个说法' });
    expect([other.status, (other.body as { error: { code: string } }).error.code]).toEqual([409, 'REFUND_SHIFT_CLOSED']);
  });
});

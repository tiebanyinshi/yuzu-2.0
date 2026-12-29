// 收银台推单到通联 POS 刷卡以后的门店流程（docs/ALLINPAY.md 第 7 节，店主 2026-12-19 TL2、TL21–TL24）：
// 应用的配置指到本机的仿云MIS（tests/allinpay-mis-fake.ts）和仿通联收银宝（扫码那条通道一起开着，核对两条通道互不影响），走的是正式实现。
// 核对：推单马上回「支付中」、后台等 POS，刷成了结账入账；原样重提不重复推；同一台 POS 一次一笔（并发也只成一笔）；
// 卡被拒记没付成；POS 没连上记失败但不放开手工登记微信 / 支付宝；没结果的停在支付中、查回、每分钟的任务查；
// 「确认没收」要等推单回来、要先再查一次、只能自己推的或值班经理做；刷卡的退钱登记「线下已退」；充值也能用。
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest';
import { test } from './steps';
import { recordCall } from '../src/server/integrations/calls';
import { posSettled, sweepPos } from '../src/server/modules/pay-pos';
import { createStaff } from '../src/server/modules/staff';
import { startAllinpayFake, type AllinpayFake } from './allinpay-fake';
import { startMisFake, type MisFake } from './allinpay-mis-fake';
import { api, createMember, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, postCheckout } from './desk-kit';

let ctx: TestContext;
let scanFake: AllinpayFake;
let mis: MisFake;
let duty: string;
let clerk2: string;
let tagNo = 0;
const deps = () => ({ sql: ctx.sql, config: ctx.config });

const enter = async () => (await checkinTag(ctx, seqTag('P', ++tagNo))).id;
const total = async (visitIds: number[]) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitIds.join(',')}`)).body.totalAmount as number;
const push = (amountCents: number, extra: Record<string, unknown> = {}, who?: string) =>
  api(ctx.app, who ?? ctx.clerk, 'POST', '/api/pay/pos', { clientKey: randomUUID(), cashId: 'C01', purpose: 'checkout', amountCents, ...extra });
/** 推出去并等后台那次调用跑完，返回此刻的记录 */
const pushed = async (amountCents: number, extra: Record<string, unknown> = {}) => {
  const r = await push(amountCents, extra);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await posSettled(r.body.id);
  return view(r.body.id);
};
const view = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/pay/pos/${id}`)).body;
/** 推单接口先回，仿云 MIS 可能还没收到。等这笔单真的在刷卡才放行，防止下一步撞上未结的前一笔。 */
async function finishHeld(tx: { id: number; outTradeNo: string }) {
  await expect.poll(() => mis.orders.get(tx.outTradeNo)?.state).toBe('pending');
  mis.release();
  await posSettled(tx.id);
  expect(await view(tx.id)).toMatchObject({ status: 'paid' });
}
const checkout = (visitIds: number[], expectedTotal: number, payments: unknown[]) => postCheckout(ctx, visitIds, expectedTotal, payments);
const scanStatus = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/pay/terminal/status')).body;
const lastCall = async (action: string) =>
  (
    await ctx.sql<{ ok: boolean; provider: string; request: Record<string, string>; result: Record<string, string>; error: string | null }[]>`
    SELECT ok, provider, request_summary AS request, result_summary AS result, error FROM integration_calls WHERE kind = 'pay_terminal' AND action = ${action} ORDER BY id DESC LIMIT 1`
  )[0]!;
/** 扫码通道「正常」：CX74 看最近一次扫码的调用 */
const channelOk = () => recordCall(ctx.sql, { kind: 'pay_terminal', provider: 'wechat', action: 'query', mode: 'live', ok: true, durationMs: 1 });
/** 把门店系统的钟往后拨（确认没收要推单满 100 秒） */
const later = (ms: number) => {
  const real = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => real() + ms);
};
/** 推出去没结果的一笔（仿云MIS 不回，查回时按 afterHang 回） */
const hung = async (amountCents: number, afterHang: 'paid' | 'failed') => {
  mis.afterHang = afterHang;
  mis.payScript.push('hang');
  const t = await pushed(amountCents);
  expect(t).toMatchObject({ status: 'paying', pos: { waiting: false } });
  return t;
};

beforeAll(async () => {
  scanFake = await startAllinpayFake();
  mis = await startMisFake();
  ctx = await setup({ integrations: { mock: false, liveConfigured: ['allinpay_scan', 'allinpay_pos'], allinpay: scanFake.config, allinpayMis: mis.config } });
  await ctx.sql`UPDATE settings SET value = value - 'manualScanPayBlock' WHERE key = 'frontdesk_rules'`;
  await createStaff(ctx.sql, { username: 'pduty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'pclerk2', displayName: '收银二', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  [duty, clerk2] = await Promise.all([login(ctx.app, 'pduty'), login(ctx.app, 'pclerk2')]);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  for (const who of [ctx.clerk, duty, clerk2]) expect((await api(ctx.app, who, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => {
  await ctx?.close();
  await mis?.close();
  await scanFake?.close();
});
beforeEach(async () => {
  mis.calls.length = 0;
  mis.payScript.length = 0;
  mis.queryScript.length = 0;
  mis.afterHang = 'paid';
  await channelOk();
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(mis.violations).toEqual([]);
});

test('推单到 POS：刷成入账、原样重提、一台 POS 一笔', async ({ step }) => {
  await step('配好云MIS：收银台能拿到两台 POS 的款台号和名称，拿不到激活码；后台「对外接口」写「已配置」', async () => {
    const s = (await api(ctx.app, ctx.clerk, 'GET', '/api/pay/pos')).body;
    expect(s).toEqual({
      mode: 'live',
      usable: true,
      terminals: [
        { cashId: 'C01', name: '前台 POS' },
        { cashId: 'C02', name: '吧台 POS' },
      ],
    });
    const admin = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/integrations')).body;
    const k = admin.kinds.find((x: { kind: string }) => x.kind === 'pay_terminal');
    expect(k.live.find((x: { key: string }) => x.key === 'allinpay_pos')).toMatchObject({ configured: true });
    expect(JSON.stringify([s, admin])).not.toMatch(/lic-c0/);
  });

  await step('推单马上回「支付中」（还在等 POS），后台刷成以后记到账：参考号、卡尾号；结账带交易编号入账，不用手输参考号', async () => {
    const v = await enter();
    const amount = await total([v]);
    // 模拟客人还没刷卡，不能让即时成功的回包抢在推单接口读取状态之前。
    mis.payScript.push('held');
    const r = await push(amount, { visitIds: [v] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ provider: 'bank_card', status: 'paying', pos: { cashId: 'C01', terminalName: '前台 POS', waiting: true } });
    await finishHeld(r.body);
    const t = await view(r.body.id);
    expect(t).toMatchObject({ status: 'paid', providerTradeNo: expect.stringMatching(/^R\d+$/), pos: { cardTail: '1234', traceNo: '000123', issuer: '农业银行', waiting: false } });
    const call = await lastCall('pay');
    expect(call).toMatchObject({ ok: true, provider: 'bank_card', request: { cashId: 'C01', via: 'allinpay_mis', outTradeNo: t.outTradeNo }, result: { status: 'paid', rejCode: '00' } });
    expect(JSON.stringify(call)).not.toMatch(/622848|lic-c0/);
    const done = await checkout([v], amount, [{ method: 'bank_card', amount, payTxId: t.id }]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.payments[0]).toMatchObject({ method: 'bank_card', amount, ref: t.providerTradeNo });
    expect((await view(t.id)).consumed).toMatchObject({ kind: 'checkout' });
  });

  await step('原样重提拿回原来那一笔、不再推一次；同一个操作编号换了金额的明确拒绝', async () => {
    mis.calls.length = 0;
    const body = { clientKey: randomUUID(), cashId: 'C01', purpose: 'checkout', amountCents: 800 };
    const a = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/pos', body);
    expect(a.status).toBe(201);
    await posSettled(a.body.id);
    const b = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/pos', body);
    expect(b.status).toBe(200);
    expect(b.body).toMatchObject({ id: a.body.id, status: 'paid' });
    expect(mis.calls.filter((c) => c.businessId === '100100003')).toHaveLength(1);
    const c = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/pos', { ...body, amountCents: 900 });
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 没入账的刷卡退钱：不走接口，记成待线下退（在 POS 上退），值班经理登记「线下已退」选银行卡
    const refund = await api(ctx.app, duty, 'POST', `/api/pay/terminal/${a.body.id}/refund`, { clientKey: randomUUID(), reason: '客人不要了' });
    expect(refund.status, JSON.stringify(refund.body)).toBe(200);
    expect(refund.body.refunds).toMatchObject([{ status: 'failed', failReason: expect.stringContaining('在 POS 上退') }]);
    const off = await api(ctx.app, duty, 'POST', `/api/pay/refunds/${refund.body.refunds[0].id}/resolve`, { action: 'offline', note: 'POS 上当天撤销了', method: 'bank_card' });
    expect(off.body.refunds).toMatchObject([{ status: 'offline', offlineMethod: 'bank_card' }]);
  });

  await step('同一台 POS 上一笔还在等：再推到这台被拒（POS_BUSY），推到另一台照常；那一笔刷完以后这台又能推', async () => {
    mis.payScript.push('held');
    const first = await push(1000);
    expect(first.status).toBe(201);
    const again = await push(1100);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('POS_BUSY');
    const other = await push(1200, { cashId: 'C02', purpose: 'recharge' });
    expect(other.status).toBe(201);
    await posSettled(other.body.id);
    await finishHeld(first.body);
    // 吧台那一笔是充值收的：充值带交易编号入账，参考号是 POS 的参考号
    const m = await createMember(ctx);
    const paid = await view(other.body.id);
    const rc = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 1200, 0, { paymentMethod: 'bank_card', payTxId: paid.id }));
    expect(rc.status, JSON.stringify(rc.body)).toBe(200);
    const [row] = await ctx.sql<{ paymentRef: string; paymentMethod: string }[]>`SELECT payment_ref, payment_method FROM recharges WHERE member_id = ${m.id}`;
    expect(row).toEqual({ paymentRef: paid.providerTradeNo, paymentMethod: 'bank_card' });
    await api(ctx.app, duty, 'POST', `/api/pay/terminal/${first.body.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
  });

  await step('两台收银电脑同时推到同一台 POS：只成一笔（另一笔被唯一索引挡下，也是 POS_BUSY）', async () => {
    mis.payScript.push('held');
    const [x, y] = await Promise.all([push(1300), push(1400)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    expect((x.status === 409 ? x : y).body.error.code).toBe('POS_BUSY');
    const ok = x.status === 201 ? x : y;
    await finishHeld(ok.body);
    await api(ctx.app, duty, 'POST', `/api/pay/terminal/${ok.body.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
  });

  await step('同一张手牌同时推到两台 POS（防并发 BK2）：只成一笔；还在等的时候扫码也拦，结账也拦', async () => {
    const v = await enter();
    mis.payScript.push('held');
    const [x, y] = await Promise.all([push(1500, { visitIds: [v] }), push(1500, { visitIds: [v], cashId: 'C02' }, clerk2)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    expect((x.status === 409 ? x : y).body.error.code).toBe('PAY_TX_CONFLICT');
    const ok = x.status === 201 ? x : y;
    const scan = await api(ctx.app, clerk2, 'POST', '/api/pay/terminal', {
      clientKey: randomUUID(),
      provider: 'wechat',
      purpose: 'checkout',
      amountCents: 1500,
      authCode: '134567890123450001',
      visitIds: [v],
    });
    expect(scan.body.error).toMatchObject({ code: 'PAY_TX_CONFLICT', details: { txs: [{ id: ok.body.id, status: 'paying' }] } });
    const due = await total([v]);
    expect((await checkout([v], due, [{ method: 'cash', amount: due, ref: '' }])).body.error.code).toBe('PAY_TX_PENDING');
    await finishHeld(ok.body);
    await api(ctx.app, duty, 'POST', `/api/pay/terminal/${ok.body.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
  });
});

test('推单没刷成、没结果：记失败、查回、确认没收', async ({ step }) => {
  await step('卡被拒（POS 回了余额不足）：记没付成，不能拿去结账', async () => {
    mis.payScript.push({ rej: '51', cn: '余额不足' });
    const t = await pushed(500);
    expect(t).toMatchObject({ status: 'failed', failReason: 'POS 上没刷成：余额不足' });
    const v = await enter();
    const amount = await total([v]);
    const r = await checkout([v], amount, [{ method: 'bank_card', amount, payTxId: t.id }]);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PAY_TX_NOT_PAID');
    await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/revoke`, { reason: '用例收尾' });
  });

  await step('POS 没连上（E0001）：明确没收、记成失败的调用；但不算扫码通道故障——不放开手工登记微信 / 支付宝', async () => {
    mis.payScript.push({ rsp: 'E0001', desc: '终端绑定失败' });
    const t = await pushed(600);
    expect(t).toMatchObject({ status: 'failed', failReason: expect.stringContaining('POS 没连上') });
    expect(await lastCall('pay')).toMatchObject({ ok: false, provider: 'bank_card' });
    expect(await scanStatus()).toMatchObject({ usable: true, fault: null, manualAllowed: false });
  });

  await step('推单等不到回包：停在支付中（不再等 POS）；扫码通道照常；马上「确认没收」不行（推单满 100 秒以后）；查回时 POS 说刷成了就记到账', async () => {
    const t = await hung(700, 'paid');
    expect(await scanStatus()).toMatchObject({ fault: null, manualAllowed: false });
    const early = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/pos/${t.id}/void`, { reason: 'POS 上看了没有' });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('POS_WAITING');
    // 扫码的撤单不管 POS 刷卡
    const cancel = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/terminal/${t.id}/cancel`, {});
    expect(cancel.body.error.code).toBe('POS_NO_CANCEL');
    const q = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/pos/${t.id}/query`, {});
    expect(q.body).toMatchObject({ status: 'paid', providerTradeNo: expect.stringMatching(/^R\d+$/) });
    await api(ctx.app, duty, 'POST', `/api/pay/terminal/${t.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
  });

  await step('回包签名不对：不认那一次的「刷成」（停在支付中），查回拿到签名对的结果才记到账', async () => {
    mis.payScript.push('bad-sign');
    const t = await pushed(750);
    expect(t.status).toBe('paying');
    const q = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/pos/${t.id}/query`, {});
    expect(q.body.status).toBe('paid');
    await api(ctx.app, duty, 'POST', `/api/pay/terminal/${t.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
  });

  await step('查不到的：别的收银员不能确认没收；自己推的满 100 秒以后能，写原因、记审计；之后这台 POS 又能推', async () => {
    const t = await hung(800, 'failed');
    later(120_000);
    const other = await api(ctx.app, clerk2, 'POST', `/api/pay/pos/${t.id}/void`, { reason: 'POS 上看了没有' });
    expect(other.status).toBe(403);
    const short = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/pos/${t.id}/void`, { reason: '没' });
    expect(short.status).toBe(400);
    const v = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/pos/${t.id}/void`, { reason: 'POS 上看了没有这笔' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body).toMatchObject({ status: 'failed', failReason: '确认没收：POS 上看了没有这笔' });
    const [audit] = await ctx.sql<{ detail: Record<string, unknown> }[]>`
      SELECT detail FROM audit_logs WHERE action = 'pay_terminal' AND target_id = ${t.id} AND detail->>'op' = 'pos_void'`;
    expect(audit?.detail).toMatchObject({ reason: 'POS 上看了没有这笔', cashId: 'C01', amountCents: 800, queried: true, queryStatus: 'unknown', queryRejCode: '25' });
    vi.restoreAllMocks();
    const next = await pushed(900);
    expect(next.status).toBe('paid');
    await api(ctx.app, duty, 'POST', `/api/pay/terminal/${next.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
  });

  await step('确认没收之前再查一次：POS 上其实刷成了的照到账记，不作废（值班经理处理别人推的）', async () => {
    const t = await hung(850, 'paid');
    later(120_000);
    const v = await api(ctx.app, duty, 'POST', `/api/pay/pos/${t.id}/void`, { reason: 'POS 上看了没有这笔' });
    expect(v.body).toMatchObject({ status: 'paid' });
    vi.restoreAllMocks();
    await api(ctx.app, duty, 'POST', `/api/pay/terminal/${t.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
  });

  await step('每分钟的任务：推出去 2 分钟还没结果的去查，刷成了记到账；查不到的不动、不自动作废', async () => {
    const paid = await hung(950, 'paid');
    mis.calls.length = 0;
    expect(await sweepPos(deps(), new Date(Date.now() + 3 * 60_000))).toBe(1);
    expect(await view(paid.id)).toMatchObject({ status: 'paid' });
    expect(mis.calls.map((c) => c.businessId)).toEqual(['600000002']);
    await api(ctx.app, duty, 'POST', `/api/pay/terminal/${paid.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
    const lost = await hung(960, 'failed');
    expect(await sweepPos(deps(), new Date(Date.now() + 3 * 60_000))).toBe(0);
    expect(await view(lost.id)).toMatchObject({ status: 'paying' });
    // 太早的（推单还没满 2 分钟）不查
    mis.calls.length = 0;
    expect(await sweepPos(deps())).toBe(0);
    expect(mis.calls).toEqual([]);
    later(120_000);
    mis.queryScript.push({ rsp: 'E0030' });
    const voided = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/pos/${lost.id}/void`, { reason: 'POS 上看了没有这笔' });
    expect(voided.body.status).toBe('failed');
    const [audit] = await ctx.sql<{ detail: Record<string, unknown> }[]>`
      SELECT detail FROM audit_logs WHERE action = 'pay_terminal' AND target_id = ${lost.id} AND detail->>'op' = 'pos_void'`;
    expect(audit?.detail).toMatchObject({ queried: true, queryStatus: 'unavailable' });
    expect(audit?.detail).not.toHaveProperty('queryRejCode');
  });

  await step('每分钟的任务：编号小的那一笔一直写不进去，后面那一笔照样记到账；下一分钟前面那一笔也补上', async () => {
    mis.afterHang = 'paid';
    mis.payScript.push('hang', 'hang');
    const first = await pushed(970);
    const second = await pushed(980, { cashId: 'C02' });
    expect([first.status, second.status]).toEqual(['paying', 'paying']);
    await ctx.sql.unsafe(`
      CREATE FUNCTION test_pos_sweep_boom() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.id = ${Number(first.id)} THEN RAISE EXCEPTION '用例：这一笔写不进去'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_pos_sweep_boom BEFORE UPDATE ON pay_transactions FOR EACH ROW EXECUTE FUNCTION test_pos_sweep_boom();`);
    try {
      await expect(sweepPos(deps(), new Date(Date.now() + 3 * 60_000))).rejects.toThrow(/这一笔写不进去/);
      expect(await view(first.id)).toMatchObject({ status: 'paying' });
      expect(await view(second.id)).toMatchObject({ status: 'paid' });
    } finally {
      await ctx.sql.unsafe('DROP TRIGGER test_pos_sweep_boom ON pay_transactions; DROP FUNCTION test_pos_sweep_boom();');
    }
    expect(await sweepPos(deps(), new Date(Date.now() + 3 * 60_000))).toBe(1);
    expect(await view(first.id)).toMatchObject({ status: 'paid' });
    for (const t of [first, second]) await api(ctx.app, duty, 'POST', `/api/pay/terminal/${t.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
  });
});

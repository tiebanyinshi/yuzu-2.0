// 通联收银宝接进扫码收款以后的门店流程（docs/ALLINPAY.md 第 4 节，店主 2026-12-19 TL1、TL9–TL12）：
// 应用的配置指到本机的仿通联服务（tests/allinpay-fake.ts），走的是正式实现（不是模拟）。
// 核对：到账入账；没回应的等查回、不重复去问；通联没受理算通道故障（CX74 放开手工登记）；5 分钟内不撤单、不退部分款；
// 退款没回应的留在「退款中」、只退一次；明确失败的能重试。适配器本身的细节在 tests/allinpay-adapter.test.ts。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { test } from './steps';
import { ALLINPAY_CLOSE_AFTER_MS, ALLINPAY_REFUND_AFTER_MS } from '../src/server/integrations/allinpay';
import { recordCall } from '../src/server/integrations/calls';
import { sweepPaying, sweepRefunds } from '../src/server/modules/pay-terminal';
import { createStaff } from '../src/server/modules/staff';
import { startAllinpayFake, type AllinpayFake } from './allinpay-fake';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let fake: AllinpayFake;
let duty: string;
let tagNo = 0;
let seq = 0;
const code = (tail = '8888') => `1345${String(Date.now() + (seq += 1)).slice(-10)}${tail}`;
const deps = () => ({ sql: ctx.sql, config: ctx.config });

const enter = async () => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `T${String(tagNo).padStart(3, '0')}`, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const total = async (visitIds: number[]) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitIds.join(',')}`)).body.totalAmount as number;
const scan = (amountCents: number, tail?: string, extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', { clientKey: randomUUID(), provider: 'wechat', purpose: 'checkout', authCode: code(tail), amountCents, ...extra });
const checkout = (visitIds: number[], expectedTotal: number, payments: unknown[], extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds, expectedTotal, payments, ...extra });
const txOf = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/pay/terminal/${id}`)).body;
const status = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/pay/terminal/status')).body;
const paths = () => fake.calls.map((c) => c.path);
const count = (path: string) => paths().filter((p) => p === path).length;
/** 仿通联的钟和每分钟任务的「现在」一起往后拨（库里记的下单时刻是真的钟，所以只往后拨、不整体挪） */
let ahead = 0;
const advance = (ms: number) => {
  ahead += ms;
  fake.advance(ms);
};
const later = () => new Date(Date.now() + ahead);
/** 当天整笔退走撤销，离北京时间零点不到 10 分钟的不走：碰上了就把钟拨过零点，用例不受半夜跑的影响 */
const awayFromMidnight = () => {
  const toMidnight = 86_400_000 - ((fake.now() + 8 * 3_600_000) % 86_400_000);
  if (toMidnight < 12 * 60_000) advance(toMidnight + 60_000);
};
/** 一步开始：仿通联收到的请求从头数，钟拨回真的钟（这一步新扫的那几笔，库里记的下单时刻才和仿通联的钟对得上） */
const fresh = () => {
  fake.calls.length = 0;
  fake.refundScript.length = 0;
  fake.advance(-ahead);
  ahead = 0;
};
/** 调用记录里不能留下付款码、密钥 */
const lastCall = async (action: string) =>
  (
    await ctx.sql<{ ok: boolean; request: Record<string, string>; result: Record<string, string>; error: string | null }[]>`
    SELECT ok, request_summary AS request, result_summary AS result, error FROM integration_calls WHERE kind = 'pay_terminal' AND action = ${action} ORDER BY id DESC LIMIT 1`
  )[0]!;

beforeAll(async () => {
  fake = await startAllinpayFake();
  ctx = await setup({ integrations: { mock: false, liveConfigured: ['allinpay_scan'], allinpay: fake.config } });
  // setup 给旧用例关上了「通道正常时拦手工登记」（CX74）；这里看程序的默认（开），去掉这一项
  await ctx.sql`UPDATE settings SET value = value - 'manualScanPayBlock' WHERE key = 'frontdesk_rules'`;
  await createStaff(ctx.sql, { username: 'tduty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'tduty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => {
  await ctx?.close();
  await fake?.close();
});
/** 通道回到「正常」：CX74 看的是最近一次调用成没成（调用记录只追加），补一条成功的 */
const channelOk = () => recordCall(ctx.sql, { kind: 'pay_terminal', provider: 'wechat', action: 'query', mode: 'live', ok: true, durationMs: 1 });
beforeEach(async () => {
  fresh();
  await channelOk();
});

test('收款：到账入账、没回应等查回、没受理算故障', async ({ step }) => {
  await step('配好通联：正式模式、能用；后台「对外接口」写「已配置」不写等联调，不给出任何密钥', async () => {
    expect(await status()).toEqual({ mode: 'live', usable: true, enabled: true, fault: null, manualAllowed: false });
    const admin = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/integrations')).body;
    const k = admin.kinds.find((x: { kind: string }) => x.kind === 'pay_terminal');
    expect(k).toMatchObject({ mode: 'live', liveReady: true });
    expect(k.live.find((x: { key: string }) => x.key === 'allinpay_scan')).toMatchObject({ configured: true });
    expect(JSON.stringify(admin)).not.toMatch(/BEGIN|privateKey|publicKey/);
  });

  await step('扫码到账 → 结账带交易编号入账，参考号记通联的交易流水号；本店单号带随机尾巴；调用记录里没有付款码', async () => {
    const v = await enter();
    const amount = await total([v]);
    const paid = await scan(amount);
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body).toMatchObject({ status: 'paid', amountCents: amount, consumed: null });
    expect(paid.body.outTradeNo).toMatch(/^YZP\d{6}\d{8}[0-9A-Z]{6}$/);
    expect(paid.body.providerTradeNo).toBe(fake.trx(paid.body.outTradeNo)!.trxid);
    const call = await lastCall('pay');
    expect(call).toMatchObject({ ok: true, request: { via: 'allinpay', outTradeNo: paid.body.outTradeNo }, result: { status: 'paid', trxcode: 'VSP501' } });
    expect(call.request.authCode).toMatch(/^\*+\d{4}$/);
    expect(JSON.stringify(call)).not.toContain(fake.calls[0]!.fields.authcode!);
    const done = await checkout([v], amount, [{ method: 'wechat', amount, payTxId: paid.body.id }]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.payments[0]).toMatchObject({ method: 'wechat', amount, ref: paid.body.providerTradeNo });
  });

  await step('通联的回包没回来：这一笔停在支付中；页面连着问不会连着去通联查（5 秒一次），每分钟的任务查回到账', async () => {
    fresh();
    awayFromMidnight();
    const r = await scan(3000, '5555');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.status).toBe('paying');
    expect((await lastCall('pay')).ok).toBe(false);
    expect((await txOf(r.body.id)).status).toBe('paying');
    expect((await txOf(r.body.id)).status).toBe('paying');
    expect(count('/tranx/query')).toBe(0);
    // 调通联失败：CX74 按通道故障放开手工登记
    expect(await status()).toMatchObject({ manualAllowed: true, fault: expect.stringContaining('调用支付方失败') });
    expect(await sweepPaying(deps(), later())).toBe(1);
    expect(await txOf(r.body.id)).toMatchObject({ status: 'paid', providerTradeNo: fake.trx(r.body.outTradeNo)!.trxid });
    expect(count('/tranx/query')).toBe(1);
    // 用掉，免得留着挡后面的用例
    const refund = await api(ctx.app, duty, 'POST', `/api/pay/terminal/${r.body.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' });
    expect(refund.body.refunds).toMatchObject([{ status: 'done' }]);
    await channelOk();
  });

  await step('通联没受理（商户没开通这类）：这一笔明确没收、记失败，并且算通道故障——手工登记放开，不然微信、支付宝哪样都收不了', async () => {
    const r = await scan(3000, '4444');
    expect(r.body).toMatchObject({ status: 'failed', failReason: expect.stringContaining('商户未开通该产品') });
    expect(await lastCall('pay')).toMatchObject({ ok: false, error: expect.stringContaining('没有受理') });
    expect(await status()).toMatchObject({ manualAllowed: true, fault: expect.stringContaining('调用支付方失败') });
    await channelOk();
  });

  await step('客人余额不足：明确没收，不算故障（手工登记照旧拦着）', async () => {
    const r = await scan(3000, '0000');
    expect(r.body).toMatchObject({ status: 'failed', failReason: '余额不足' });
    expect(await status()).toMatchObject({ manualAllowed: false, fault: null });
  });

  await step('回包的金额和这一笔不一样：不认到账，停在支付中（TL12）；过 5 分钟撤单时通联说已经付了，照旧不撤', async () => {
    fresh();
    const r = await scan(3000, '8880');
    expect(r.body.status).toBe('paying');
    expect((await lastCall('pay')).error).toMatch(/金额.*不一样/);
    // 通联那边记的金额也一直和这一笔不一样：查回也不认；过了 5 分钟也不撤（查不清就不动），照旧停在支付中等人核对
    fake.trx(r.body.outTradeNo)!.amount = 3001;
    advance(ALLINPAY_CLOSE_AFTER_MS + 1000);
    expect(await sweepPaying(deps(), later())).toBe(0);
    expect((await txOf(r.body.id)).status).toBe('paying');
    expect(count('/tranx/close')).toBe(0);
    // 通联那边更正以后：下一次查回按到账处理，再整笔退掉
    fake.trx(r.body.outTradeNo)!.amount = 3000;
    awayFromMidnight();
    expect(await sweepPaying(deps(), later())).toBe(1);
    expect((await api(ctx.app, duty, 'POST', `/api/pay/terminal/${r.body.id}/refund`, { clientKey: randomUUID(), reason: '用例收尾' })).body.refunds).toMatchObject([{ status: 'done' }]);
  });
});

test('撤单：通联要下单满 5 分钟（TL9）', async ({ step }) => {
  await step('客人一直没付：5 分钟内点「撤销这次扫码」不去通联撤，页面上写还要等多久；每分钟的任务也不撤', async () => {
    fresh();
    const r = await scan(2000, '2222');
    expect(r.body.status).toBe('paying');
    const cancel = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/terminal/${r.body.id}/cancel`, {});
    expect(cancel.status).toBe(409);
    expect(cancel.body.error).toMatchObject({ code: 'PAY_CLOSE_FAILED', message: expect.stringMatching(/下单满 5 分钟才能撤单，还要等/) });
    expect(await sweepPaying(deps(), later())).toBe(0);
    expect(count('/tranx/close')).toBe(0);
    expect((await txOf(r.body.id)).status).toBe('paying');

    // 满了：每分钟的任务去撤，记已撤单；仿通联那边这笔关了
    advance(ALLINPAY_CLOSE_AFTER_MS + 1000);
    expect(await sweepPaying(deps(), later())).toBe(1);
    expect(await txOf(r.body.id)).toMatchObject({ status: 'closed' });
    expect(count('/tranx/close')).toBe(1);
    expect(fake.trx(r.body.outTradeNo)!.status).toBe('3088');
  });

  await step('请求当时根本没到通联：满 5 分钟按没收处理（已撤单），不调关单', async () => {
    fresh();
    const r = await scan(2000, '6666');
    expect(r.body.status).toBe('paying');
    advance(ALLINPAY_CLOSE_AFTER_MS + 1000);
    expect(await sweepPaying(deps(), later())).toBe(1);
    expect((await txOf(r.body.id)).status).toBe('closed');
    expect(count('/tranx/close')).toBe(0);
  });

  await step('客人取消了（通联查回是没付成）：点撤销当场有结果，不用等 5 分钟', async () => {
    const r = await scan(2000, '2222');
    Object.assign(fake.trx(r.body.outTradeNo)!, { status: '3045', errmsg: '用户取消支付' });
    const cancel = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/terminal/${r.body.id}/cancel`, {});
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    expect(cancel.body).toMatchObject({ status: 'failed', failReason: '用户取消支付' });
  });
});

test('原路退回：5 分钟、没回应、重试（TL10、TL11）', async ({ step }) => {
  await step('没入账的当天整笔退：走撤销，当场退回', async () => {
    fresh();
    awayFromMidnight();
    const paid = await scan(4000);
    const r = await api(ctx.app, duty, 'POST', `/api/pay/terminal/${paid.body.id}/refund`, { clientKey: randomUUID(), reason: '客人不要了' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ refundCents: 4000, refunds: [{ status: 'done', amountCents: 4000 }] });
    expect(r.body.refunds[0].outRefundNo).toMatch(/^YZR\d{6}\d{8}[0-9A-Z]{6}$/);
    expect(r.body.refunds[0].providerRefundNo).toBe(fake.trx(r.body.refunds[0].outRefundNo)!.trxid);
    expect(count('/tranx/cancel')).toBe(1);
    expect(count('/tranx/refund')).toBe(0);
    expect(await lastCall('refund')).toMatchObject({ ok: true, request: { via: 'allinpay' }, result: { status: 'done', trxcode: 'VSP502' } });
  });

  await step('结账多扫的那部分（部分退）：到账不满 5 分钟先记「退款中」、不发给通联；满了每分钟的任务自动去退', async () => {
    fresh();
    const v = await enter();
    const amount = await total([v]);
    const t = await scan(amount);
    const done = await checkout(
      [v],
      amount,
      [
        { method: 'cash', amount: 500, ref: '' },
        { method: 'wechat', amount, ref: '', payTxId: t.body.id },
      ],
      { scanRefund: 500 },
    );
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.overScanRefunds).toEqual([{ method: 'wechat', amount: 500, status: 'pending' }]);
    expect(count('/tranx/refund') + count('/tranx/cancel')).toBe(0);
    // 还没到时间：任务跑了也不发
    advance(60_000);
    await ctx.sql`UPDATE pay_refunds SET updated_at = now() - interval '2 minutes' WHERE status = 'pending'`;
    await sweepRefunds(deps());
    expect(count('/tranx/refund')).toBe(0);
    advance(ALLINPAY_REFUND_AFTER_MS);
    expect(await sweepRefunds(deps())).toBe(1);
    expect(count('/tranx/refund')).toBe(1);
    expect((await txOf(t.body.id)).refunds).toMatchObject([{ status: 'done', amountCents: 500 }]);
    expect(fake.trx(t.body.outTradeNo)!.refunded).toBe(500);
  });

  await step('退款发出去没收到回应：留在「退款中」（不是失败，不能改线下已退）；下一分钟按原编号再问，通联那边已经退了——只退一次', async () => {
    fresh();
    awayFromMidnight();
    const paid = await scan(4200);
    fake.refundScript.push('lost-done');
    const r = await api(ctx.app, duty, 'POST', `/api/pay/terminal/${paid.body.id}/refund`, { clientKey: randomUUID(), reason: '客人不要了' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.refunds).toMatchObject([{ status: 'pending', amountCents: 4200 }]);
    expect((await lastCall('refund')).ok).toBe(false);
    const refundId = r.body.refunds[0].id as number;
    const offline = await api(ctx.app, duty, 'POST', `/api/pay/refunds/${refundId}/resolve`, { action: 'offline', note: '商户后台退了', method: 'wechat' });
    expect(offline.status).toBe(409);
    expect(offline.body.error.code).toBe('INVALID_STATE');
    // 刚问过的 1 分钟内不重复问
    expect(await sweepRefunds(deps())).toBe(0);
    await ctx.sql`UPDATE pay_refunds SET updated_at = now() - interval '2 minutes' WHERE id = ${refundId}`;
    expect(await sweepRefunds(deps())).toBe(1);
    expect((await txOf(paid.body.id)).refunds).toMatchObject([{ status: 'done', amountCents: 4200 }]);
    expect(fake.trx(paid.body.outTradeNo)!.refunded).toBe(4200);
  });

  await step('通联明确说没退成：记「退款失败」；值班经理点重试，换编号再发、退成', async () => {
    fresh();
    awayFromMidnight();
    const paid = await scan(4400);
    fake.refundScript.push('fail-3008');
    const r = await api(ctx.app, duty, 'POST', `/api/pay/terminal/${paid.body.id}/refund`, { clientKey: randomUUID(), reason: '客人不要了' });
    expect(r.body.refunds).toMatchObject([{ status: 'failed', failReason: '商户余额不足' }]);
    const refund = r.body.refunds[0] as { id: number; outRefundNo: string };
    const retry = await api(ctx.app, duty, 'POST', `/api/pay/refunds/${refund.id}/resolve`, { action: 'retry' });
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    expect(retry.body.refunds).toMatchObject([{ status: 'done', providerRefundNo: fake.trx(`${refund.outRefundNo}R1`)!.trxid }]);
    expect(fake.trx(paid.body.outTradeNo)!.refunded).toBe(4400);
  });

  await step('这一路下来没有一次违反通联的规矩（关单太早、退款太早、撤销隔天的）', () => {
    expect(fake.violations).toEqual([]);
  });
});

// 通联每天对账（docs/ALLINPAY.md 第 9 节，店主 2026-12-19 TL16、TL26）：应用的配置指到本机的仿通联收银宝和仿云MIS，走正式实现。
// 核对：06:20 以前不动；本店记没收成、还在支付中的逐笔去通联查，到账的只汇总；通联那边其实付了的、本店还停在支付中的列为对不上；
// 通联没回话的下一分钟再查、3 次以后记「没回话」；一天查完记一行汇总、不再查；只读不改账；不算进扫码通道故障（CX74）；后台能看。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, vi } from 'vitest';
import { businessDateOf, businessDayStart } from '@shared/business-date';
import { shiftDate } from '@shared/labels';
import { test } from './steps';
import { posSettled } from '../src/server/modules/pay-pos';
import { runPayReconcile } from '../src/server/modules/pay-reconcile';
import { startAllinpayFake, type AllinpayFake } from './allinpay-fake';
import { startMisFake, type MisFake } from './allinpay-mis-fake';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let scanFake: AllinpayFake;
let mis: MisFake;
let seq = 0;
const deps = () => ({ sql: ctx.sql, config: ctx.config });
const code = (tail: string) => `1345${String(Date.now() + (seq += 1)).slice(-10)}${tail}`;

const scan = async (amountCents: number, tail: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', { clientKey: randomUUID(), provider: 'wechat', purpose: 'checkout', authCode: code(tail), amountCents });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: number; outTradeNo: string; status: string };
};
const push = async (amountCents: number, cashId: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/pos', { clientKey: randomUUID(), cashId, purpose: 'checkout', amountCents });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await posSettled(r.body.id);
  return (await api(ctx.app, ctx.clerk, 'GET', `/api/pay/pos/${r.body.id}`)).body as { id: number; outTradeNo: string; status: string };
};
/**
 * 第二天门店时区的时刻。营业日切换点挪到了离现在最远的整点（R40：跑的中途不碰切换）。
 * 对账要过了 06:20，「昨天」又要是今天建的这些交易的营业日：从 06:00 与切换点里晚的那个往后数
 */
let today = '';
let startHour = 6;
const tomorrowAt = (hour: number, minute: number) => new Date(businessDayStart(shiftDate(today, 1), ctx.config.timezone, hour).getTime() + minute * 60_000);
const beforeGate = () => tomorrowAt(6, 10);
const afterGate = (minute: number) => tomorrowAt(Math.max(6, startHour), 30 + minute);
const reconCalls = async () =>
  ctx.sql<{ refId: number; ok: boolean; result: Record<string, string | null> }[]>`
    SELECT ref_id, ok, result_summary AS result FROM integration_calls WHERE action = 'reconcile_query' ORDER BY id`;

beforeAll(async () => {
  scanFake = await startAllinpayFake();
  mis = await startMisFake();
  ctx = await setup({ integrations: { mock: false, liveConfigured: ['allinpay_scan', 'allinpay_pos'], allinpay: scanFake.config, allinpayMis: mis.config } });
  startHour = await pinBusinessDayAwayFromNow(ctx);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = businessDateOf(new Date(), ctx.config.timezone, startHour);
}, 60_000);
afterAll(async () => {
  vi.restoreAllMocks();
  await ctx?.close();
  await mis?.close();
  await scanFake?.close();
});

test('通联每天对账：逐笔查没收成的、列出对不上的、一天记一行汇总', async ({ step }) => {
  type Key = 'scanPaid1' | 'scanPaid2' | 'scanDeclined' | 'scanLost' | 'posPaid' | 'posDeclined' | 'posVoided' | 'posStuck';
  const tx = {} as Record<Key, { id: number; outTradeNo: string; status: string }>;

  await step('准备一天的交易：扫码到账两笔、余额不足一笔、记没付成但通联其实付了一笔；POS 刷成一笔、被拒一笔、确认没收但其实刷了一笔、停在支付中一笔', async () => {
    tx.scanPaid1 = await scan(1000, '8888');
    tx.scanPaid2 = await scan(2500, '8888');
    tx.scanDeclined = await scan(800, '0000');
    tx.scanLost = await scan(1200, '0000');
    expect([tx.scanPaid1.status, tx.scanPaid2.status, tx.scanDeclined.status, tx.scanLost.status]).toEqual(['paid', 'paid', 'failed', 'failed']);
    // 通联那边后来成了（本店记的是没付成）
    Object.assign(scanFake.trx(tx.scanLost.outTradeNo)!, { status: '0000', fintime: scanFake.now(), errmsg: undefined });

    tx.posPaid = await push(5000, 'C01');
    mis.payScript.push({ rej: '51', cn: '余额不足' });
    tx.posDeclined = await push(3000, 'C01');
    mis.afterHang = 'failed';
    mis.payScript.push('hang');
    tx.posVoided = await push(4000, 'C01');
    expect([tx.posPaid.status, tx.posDeclined.status, tx.posVoided.status]).toEqual(['paid', 'failed', 'paying']);
    // 推单满 100 秒以后确认没收（查回没刷成），之后 POS 那边其实成了
    const real = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + 120_000);
    const v = await api(ctx.app, ctx.clerk, 'POST', `/api/pay/pos/${tx.posVoided.id}/void`, { reason: '客人说没刷' });
    spy.mockRestore();
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.status).toBe('failed');
    mis.orders.get(tx.posVoided.outTradeNo)!.state = 'paid';
    mis.payScript.push('hang');
    tx.posStuck = await push(600, 'C02');
    expect(tx.posStuck.status).toBe('paying');
  });

  await step('第二天 06:20 以前不动', async () => {
    const before = mis.calls.length;
    expect(await runPayReconcile(deps(), beforeGate())).toEqual({ checked: 0, closed: [] });
    expect(mis.calls.length).toBe(before);
    expect(await reconCalls()).toEqual([]);
  });

  await step('06:20 以后：只查本店记没收成、还在支付中的（到账的不查）；通联没回话的下一分钟再查，3 次以后记没回话', async () => {
    // 被拒那一笔：云MIS 前 3 次都不回话（排在本次第一个查的 POS 交易上）
    mis.queryScript.push({ rsp: 'E0030' });
    // 再往前两个营业日没有交易：直接记一行空的汇总
    const r1 = await runPayReconcile(deps(), afterGate(0));
    expect(r1).toEqual({ checked: 5, closed: [shiftDate(today, -2), shiftDate(today, -1)] });
    const calls = await reconCalls();
    expect(calls.map((c) => Number(c.refId)).sort((a, b) => a - b)).toEqual([tx.scanDeclined.id, tx.scanLost.id, tx.posDeclined.id, tx.posVoided.id, tx.posStuck.id]);
    const by = (id: number) => calls.find((c) => Number(c.refId) === id)!;
    expect(by(tx.scanDeclined.id)).toMatchObject({ ok: true, result: { ours: 'failed', theirs: 'failed', note: null } });
    expect(by(tx.scanLost.id)).toMatchObject({ ok: true, result: { ours: 'failed', theirs: 'paid', note: expect.stringMatching(/通联那边已经付了/) } });
    expect(by(tx.posDeclined.id)).toMatchObject({ ok: false });
    expect(by(tx.posVoided.id)).toMatchObject({ ok: true, result: { ours: 'failed', theirs: 'paid' } });
    expect(by(tx.posStuck.id)).toMatchObject({ ok: true, result: { ours: 'paying', theirs: 'unknown', note: expect.stringMatching(/还停在「支付中」/) } });

    mis.queryScript.push({ rsp: 'E0030' });
    expect(await runPayReconcile(deps(), afterGate(1))).toEqual({ checked: 1, closed: [] });
    mis.queryScript.push({ rsp: 'E0030' });
    expect(await runPayReconcile(deps(), afterGate(2))).toEqual({ checked: 1, closed: [] });
    expect((await reconCalls()).filter((c) => Number(c.refId) === tx.posDeclined.id).map((c) => c.ok)).toEqual([false, false, false]);
  });

  await step('都查过了：记一行汇总（到账按收款方式汇总、对不上的列出来）；只读不改账；之后不再查', async () => {
    const r = await runPayReconcile(deps(), afterGate(3));
    expect(r).toEqual({ checked: 0, closed: [today] });
    const days = await api(ctx.app, ctx.owner, 'GET', '/api/admin/integrations/pay-reconcile');
    expect(days.status).toBe(200);
    expect(days.body.map((x: { date: string }) => x.date)).toEqual([today, shiftDate(today, -1), shiftDate(today, -2)]);
    expect(days.body[1]).toMatchObject({ paid: [], checked: 0, unreachable: 0, mismatchCount: 0, mismatches: [] });
    const d = days.body[0];
    expect(d).toMatchObject({ date: today, checked: 5, unreachable: 1, mismatchCount: 3 });
    expect(d.paid).toEqual([
      { provider: 'bank_card', count: 1, cents: 5000, refundCents: 0 },
      { provider: 'wechat', count: 2, cents: 3500, refundCents: 0 },
    ]);
    expect(d.mismatches.map((m: { id: number }) => m.id).sort((a: number, b: number) => a - b)).toEqual([tx.scanLost.id, tx.posVoided.id, tx.posStuck.id]);
    expect(d.mismatches.find((m: { id: number }) => m.id === tx.posVoided.id)).toMatchObject({ provider: 'bank_card', amountCents: 4000, ours: 'failed', theirs: 'paid' });
    // 只读：本店的记录一笔没动
    const rows = await ctx.sql<{ id: number; status: string }[]>`SELECT id, status FROM pay_transactions WHERE id IN ${ctx.sql([tx.scanLost.id, tx.posVoided.id, tx.posStuck.id])} ORDER BY id`;
    expect(rows.map((x) => x.status)).toEqual(['failed', 'failed', 'paying']);
    // 之后不再查、不再记
    const before = (await reconCalls()).length;
    expect(await runPayReconcile(deps(), afterGate(30))).toEqual({ checked: 0, closed: [] });
    expect((await reconCalls()).length).toBe(before);
    // 收银员看不到对账
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/integrations/pay-reconcile')).status).toBe(403);
  });

  await step('对账的查询不算进扫码通道故障（CX74）', async () => {
    await ctx.sql`INSERT INTO integration_calls (kind, provider, action, mode, ok, duration_ms) VALUES ('pay_terminal', 'wechat', 'reconcile_query', 'live', false, 1)`;
    const s = (await api(ctx.app, ctx.clerk, 'GET', '/api/pay/terminal/status')).body;
    expect(s.fault ?? null).toBeNull();
    expect(scanFake.violations).toEqual([]);
    expect(mis.violations).toEqual([]);
  });
});

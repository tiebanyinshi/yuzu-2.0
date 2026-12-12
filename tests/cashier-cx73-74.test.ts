// 收银台改版第 3 批 ③b-2（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 7 节）：
//   · CX73 结账时手工登记的微信、支付宝、银行卡（没挂扫码收款的）必填参考号（4–32 位字母或数字），每天能导出来对账；
//   · CX74 后台开关「扫码通道正常时不能手工登记微信 / 支付宝」默认开：通道正常时结账、充值手工登记微信 / 支付宝服务端拒绝；
//     通道出故障（10 分钟内最近一次调用支付方出错（客人余额不足这类支付方明确说没付成的不算）、或有扫码收款支付中超过 2 分钟）时自动放开；补录纸质单不管；关掉开关照旧能登记。
//   模拟的付款码（tests/helpers.ts 的配置）：尾号 0000 支付失败、2222 一直在等、其余直接成功。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordCall } from '../src/server/integrations/calls';
import { createStaff } from '../src/server/modules/staff';
import { loadSettings } from '../src/server/modules/settings';
import { businessDayStart } from '../src/shared/business-date';
import { api, createMember, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let duty: string;
let today: string;
let tagNo = 0;

const enter = async (cookie = ctx.clerk, body: Record<string, unknown> = {}) => {
  tagNo += 1;
  const r = await api(ctx.app, cookie, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `Q${String(tagNo).padStart(3, '0')}`, zone: 'male' }], ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const total = async (id: number, at?: Date, cookie = ctx.clerk) =>
  (await api(ctx.app, cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${id}${at ? `&at=${encodeURIComponent(at.toISOString())}` : ''}`)).body.totalAmount as number;
const checkout = (id: number, expectedTotal: number, payments: unknown[], body: Record<string, unknown> = {}, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: [id], expectedTotal, payments, ...body });
const scan = (tail: string, amountCents: number) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', {
    clientKey: randomUUID(),
    provider: 'wechat',
    purpose: 'checkout',
    authCode: `1345${String(Date.now()).slice(-10)}${tail}`,
    amountCents,
  });
const status = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/pay/terminal/status')).body as { manualAllowed: boolean; fault: string | null };

beforeAll(async () => {
  ctx = await setup();
  // setup 给旧用例关上了这个开关（tests/helpers.ts）；这里看程序的默认，去掉这一项
  await ctx.sql`UPDATE settings SET value = value - 'manualScanPayBlock' WHERE key = 'frontdesk_rules'`;
  await createStaff(ctx.sql, { username: 'qduty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'qduty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
}, 60_000);
afterAll(async () => ctx?.close());

describe('手工电子支付必填参考号（CX73）', () => {
  it('没填、太短、带汉字的拒绝；全角小写空格按规整后的认；扫码收款带交易编号的不用填；现金照旧', async () => {
    const id = await enter();
    const amount = await total(id);
    for (const p of [
      { method: 'bank_card', amount },
      { method: 'bank_card', amount, ref: '' },
      { method: 'bank_card', amount, ref: '123' },
      { method: 'bank_card', amount, ref: '尾号 1234' },
      { method: 'bank_card', amount, ref: '1'.repeat(33) },
      { method: 'alipay', amount },
    ]) {
      const r = await checkout(id, amount, [p]);
      expect(r.status, JSON.stringify(p)).toBe(400);
      expect(r.body.error.details).toMatchObject({ field: 'ref' });
    }
    const ok = await checkout(id, amount, [{ method: 'bank_card', amount, ref: ' ａｂ 123456 ' }]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const cash = await enter();
    expect((await checkout(cash, await total(cash), [{ method: 'cash', amount: await total(cash) }])).status).toBe(200);
  });
});

describe('扫码通道正常时不能手工登记微信 / 支付宝（CX74）', () => {
  it('默认开：通道正常时结账、充值拒绝（银行卡、扫码收款照常）；通道失败、支付卡住时自动放开；补录纸质单不管；关掉开关就能登记', async () => {
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.manualScanPayBlock).toBe(true);
    expect(await status()).toMatchObject({ manualAllowed: false, fault: null });

    const id = await enter();
    const amount = await total(id);
    for (const method of ['wechat', 'alipay']) {
      const r = await checkout(id, amount, [{ method, amount, ref: '4200001234567890' }]);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('MANUAL_SCAN_PAY_BLOCKED');
    }
    const m = await createMember(ctx, 'CX74 充值');
    const blockedRecharge = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 50_000));
    expect(blockedRecharge.status).toBe(409);
    expect(blockedRecharge.body.error.code).toBe('MANUAL_SCAN_PAY_BLOCKED');
    // 扫码收款带交易编号的照常
    const paid = await scan('8888', amount);
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect((await checkout(id, amount, [{ method: 'wechat', amount, payTxId: paid.body.id }])).status).toBe(200);

    // 补录纸质单：不管通道此刻正不正常。纸质单上的时刻放在这一营业日以内、现在以前：营业日切换（默认 6 点）后的头 20 分钟里跑，
    // 「现在 - 20 分钟」会落到前一个营业日，下面导出「今天」就少这一笔（2026-12-11 #446 的 CI 06:03 撞上，可靠性清单 R40）
    const dayStart = businessDayStart(today, ctx.config.timezone, (await loadSettings(ctx.sql)).businessDayStartHour).getTime();
    const from = Math.max(Date.now() - 30 * 60_000, dayStart);
    const span = Date.now() - from;
    const inAt = new Date(from + Math.round(span / 3));
    const outAt = new Date(from + Math.round((span * 2) / 3));
    const late = await enter(duty, { backfill: { slipNo: 'CX74-1', at: inAt.toISOString() } });
    const lateTotal = await total(late, outAt, duty);
    const backfilled = await checkout(late, lateTotal, [{ method: 'wechat', amount: lateTotal, ref: '4200001234567891' }], { backfill: { slipNo: 'CX74-1', at: outAt.toISOString() } }, duty);
    expect(backfilled.status, JSON.stringify(backfilled.body)).toBe(200);

    // 客人那边付不成（余额不足）是调用成功、支付方说没付成，不算通道故障，照旧拦
    const declined = await scan('0000', 100);
    expect(declined.body.status).toBe('failed');
    expect(await status()).toMatchObject({ manualAllowed: false, fault: null });
    // 调用支付方出错（断网、超时，记一条失败的调用）：自动放开，结账、充值都能手工登记
    await recordCall(ctx.sql, { kind: 'pay_terminal', provider: 'wechat', action: 'query', mode: 'mock', ok: false, error: '连接超时（用例）', durationMs: 10_000 });
    expect(await status()).toMatchObject({ manualAllowed: true, fault: expect.stringContaining('调用支付方失败') });
    const v2 = await enter();
    const t2 = await total(v2);
    expect((await checkout(v2, t2, [{ method: 'wechat', amount: t2, ref: '4200001234567892' }])).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 50_000))).status).toBe(200);

    // 再扫一笔成功的：通道正常，又拦
    expect((await scan('8888', 100)).body.status).toBe('paid');
    expect(await status()).toMatchObject({ manualAllowed: false, fault: null });

    // 一笔一直在等的扫码收款：刚开始不算；有一笔支付中超过 2 分钟算卡住，放开（扫码收款的时间改不了，直接记一笔 3 分钟前的）
    const waiting = await scan('2222', 100);
    expect(waiting.body.status).toBe('paying');
    expect((await status()).manualAllowed).toBe(false);
    const [stuck] = await ctx.sql<{ id: number }[]>`
      INSERT INTO pay_transactions (out_trade_no, provider, adapter, purpose, amount_cents, client_key, request_hash, staff_id, created_at, updated_at)
      SELECT 'YZPCX74STUCK', 'wechat', 'mock', 'checkout', 100, ${randomUUID()}, 'cx74', id, now() - interval '3 minutes', now() - interval '3 minutes' FROM staff WHERE username = 'clerk'
      RETURNING id`;
    expect(await status()).toMatchObject({ manualAllowed: true, fault: expect.stringContaining('没有结果') });
    await ctx.sql`UPDATE pay_transactions SET status = 'closed', updated_at = now() WHERE id = ${stuck!.id}`;
    expect((await status()).manualAllowed).toBe(false);

    // 店里关掉开关：通道正常也能手工登记
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { manualScanPayBlock: false })).status).toBe(200);
    expect(await status()).toMatchObject({ manualAllowed: true, fault: null });
    const v3 = await enter();
    const t3 = await total(v3);
    expect((await checkout(v3, t3, [{ method: 'alipay', amount: t3, ref: '2026120822001' }])).status).toBe(200);
  });
});

describe('每天导出手工登记的电子支付（CX73）', () => {
  it('只列这一天没挂扫码收款的微信、支付宝、银行卡：时间、单号、方式、金额、参考号、收银员；扫码收款、现金不列；当班盲点时收银员拿不到', async () => {
    const r = await api(ctx.app, ctx.owner, 'GET', `/api/reports/manual-epay/export?date=${today}`);
    expect(r.status).toBe(200);
    const lines = (r.body as string).replace(/^﻿/, '').trim().split(/\r?\n/);
    expect(lines[0]).toBe('营业日,时间,结账单号,方式,金额（元）,参考号 / 单号,收银员,状态');
    const rows = lines.slice(1).map((l) => l.split(','));
    // 补录的微信（按纸质单上的时间排在前面）、银行卡、放开时的微信、关掉开关后的支付宝；扫码收款那笔与现金不在里面
    expect(rows.map((c) => c[3])).toEqual(['微信', '银行卡', '微信', '支付宝']);
    expect(rows.every((c) => c[0] === today && c[7] === '有效')).toBe(true);
    expect(rows.map((c) => c[5])).toContain('4200001234567892');
    // 交班盲点开着、收银员还没提交实点：拿不到
    await ctx.sql`UPDATE settings SET value = value || '{"shiftBlind": true}'::jsonb WHERE key = 'frontdesk_rules'`;
    const blind = await api(ctx.app, ctx.clerk, 'GET', `/api/reports/manual-epay/export?date=${today}`);
    expect(blind.body.error?.code).toBe('SHIFT_BLIND');
  });
});

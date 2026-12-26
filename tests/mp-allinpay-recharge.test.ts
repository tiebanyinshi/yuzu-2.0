// 小程序线经通联统一支付收款（W06 微信小程序支付，docs/MP_RECHARGE.md 第 10 节、docs/ALLINPAY.md 第 8 节）。
// 用仿通联服务（tests/allinpay-fake.ts：验请求签名、回包用「通联」私钥签、单号全商户唯一、关单要下单满 5 分钟、退款要到账满 5 分钟、
// W11 不能撤销）走真的通联客户端、真的门店系统小程序端口：
//   · 选通道：MP_PAY_CHANNEL 与小程序自己那一套 MP_ALLINPAY_*（不读门店收银的 ALLINPAY_*），配错启动就报；
//   · 建单：统一支付的参数（W06、openid、小程序 AppID、通知地址、有效期），payinfo 原样给小程序，「继续支付」拿记下的；
//   · 通知：验签不过不认也不记库；金额对不上不按它入账；验过签的按单号去通联查一次，已付才入账，重发 3 次也只入一次；
//     查单说没付的不入账、回失败等重发；W11 预消费照付款入账、之后的「订单完成」只记；差错调整只记不动余额；找不到单子的记给店主；
//   · 下单回包丢了：当「不知道」，不当失败；再下单撞单号重复的关掉（通联那边满 5 分钟再关）；
//   · 关单：不满 5 分钟不请通联关（先在本地关，清理任务满 5 分钟再关），这期间付了的照样入账；
//   · 退款：到账不满 5 分钟的先不发、过一会儿自动发；当天整笔走撤销；W11 不撤销只退款；发出去没回应的留「待申请」、原单号再发只退一次；
//   · 对账：通联没有账单接口，逐笔查单。

import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MemberRefundPlan } from '../src/shared/member-refunds';
import type { MembershipRules } from '../src/shared/membership';
import { MP_GATEWAY_HEADER, MP_OPENID_HEADER, type MpRechargeAdminData } from '../src/shared/mp';
import type { Deps } from '../src/server/lib/context';
import { createAllinpayMpClient, type AllinpayMpConfig } from '../src/server/modules/mp/allinpay-mp';
import { buildMpApp } from '../src/server/modules/mp/app';
import { loadPayRuntime, type PayRuntime } from '../src/server/modules/mp/pay';
import { sweepRechargeOrders } from '../src/server/modules/mp/recharge';
import { beijingDate, reconcileDay } from '../src/server/modules/mp/recharge-recon';
import { processRefunds } from '../src/server/modules/mp/refund';
import { consistencyChecks } from '../src/server/ops/consistency';
import { startAllinpayFake, type AllinpayFake } from './allinpay-fake';
import { api, balanceOf, createMember, PASSWORD, setup, type TestContext } from './helpers';

const KEY = 'test-gateway-key-0123456789abcdef-0123';
const SUB_APPID = 'wx0123456789abcdef';
const NOTIFY_URL = 'https://mp.example.com/v1/pay/allinpay-notify';
const yuan = (n: number) => n * 100;
const MIN = 60_000;
let ctx: TestContext;
let deps: Deps;
let mp: FastifyInstance;
let fake: AllinpayFake;
let pay: PayRuntime;

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  fake = await startAllinpayFake();
  const cfg: AllinpayMpConfig = { cred: fake.config, appId: SUB_APPID, mchId: fake.config.cusid, notifyUrl: NOTIFY_URL };
  pay = { channel: 'allinpay', mode: 'real', config: cfg, client: createAllinpayMpClient(cfg, { timeoutMs: 600, now: fake.now }), mock: null };
  mp = await buildMpApp(ctx.sql, { ...ctx.config, mp: { ...ctx.config.mp, gatewayKey: KEY } }, { pay, sweepMs: 0 });
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('mp_rules', ${ctx.sql.json({ enabled: true })})`;
  const r = (await api(ctx.app, ctx.owner, 'GET', '/api/membership/rules')).body as MembershipRules;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...r, firstRechargeMinCents: yuan(100), topUpMinCents: yuan(100) })).status).toBe(200);
  const saved = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/mp/recharge/rules', {
    enabled: true,
    planIds: [],
    customEnabled: true,
    maxCents: yuan(10000),
    dailyLimit: 20,
    refundAuto: true,
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
});
afterAll(async () => {
  await mp.close();
  await fake?.close();
  await ctx.close();
});
beforeEach(() => {
  // 每个用例从「现在」开始（前一个用例拨过仿通联的钟）；仿通联的规矩不能被我们违反
  fake.advance(Date.now() - fake.now());
  fake.w11 = false;
  fake.orderScript.length = 0;
  fake.refundScript.length = 0;
  expect(fake.violations).toEqual([]);
});

const call = (method: 'GET' | 'POST', url: string, openid: string | null, payload?: unknown) =>
  Promise.resolve(
    mp.inject({
      method,
      url,
      headers: { [MP_GATEWAY_HEADER]: KEY, ...(openid ? { [MP_OPENID_HEADER]: openid } : {}) },
      ...(payload === undefined ? {} : { payload: payload as object }),
    }),
  );
/** 网关转来的通联通知：表单原样，Base64 包一层 */
const notify = (form: string) => call('POST', '/api/mp/pay/allinpay-notify', null, { body: Buffer.from(form, 'utf8').toString('base64') });
const at = () => new Date(fake.now());
const sweep = () => sweepRechargeOrders(deps, pay, at());
const refunds = () => processRefunds(deps, pay, at());

let n = 0;
async function bound(name: string): Promise<{ memberId: number; openid: string }> {
  n += 1;
  const phone = `1355500${String(1000 + n)}`;
  const m = await createMember(ctx, name, phone);
  const openid = `openid-allinpay-${n}-${randomUUID().slice(0, 8)}`;
  const v0 = (await call('GET', '/api/mp/me', openid)).json().bindVersion as number;
  expect((await call('POST', '/api/mp/bind', openid, { clientKey: randomUUID(), phone, bindVersion: v0, mock: true })).statusCode).toBe(200);
  return { memberId: m.id, openid };
}
const createOrder = async (openid: string, amount: number) => {
  const v = (await call('GET', '/api/mp/me', openid)).json().bindVersion as number;
  return call('POST', '/api/mp/recharge/orders', openid, { clientKey: randomUUID(), amount, bindVersion: v });
};
const row = async (no: string) =>
  (await ctx.sql<{ id: number; status: string; flags: string[]; prepayId: string | null; transactionId: string | null; closeReason: string | null; holdCode: string | null }[]>`
    SELECT id, status, flags, prepay_id, transaction_id, close_reason, hold_code FROM mp_recharge_orders WHERE order_no = ${no}`)[0]!;
const events = (no: string, kind?: string) =>
  ctx.sql<{ kind: string; ok: boolean; code: string | null; detail: Record<string, unknown> }[]>`
    SELECT e.kind, e.ok, e.code, e.detail FROM mp_recharge_events e JOIN mp_recharge_orders o ON o.id = e.order_id
    WHERE o.order_no = ${no} ${kind ? ctx.sql`AND e.kind = ${kind}` : ctx.sql``} ORDER BY e.id`;
const rechargesOf = (memberId: number) =>
  ctx.sql<{ paidAmount: number; channel: string; paymentRef: string }[]>`SELECT paid_amount, channel, payment_ref FROM recharges WHERE member_id = ${memberId} ORDER BY id`;
const callsTo = (path: string, reqsn?: string) => fake.calls.filter((c) => c.path === path && (!reqsn || c.fields.reqsn === reqsn || c.fields.oldreqsn === reqsn));
const adminData = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/admin/mp/recharge')).body as MpRechargeAdminData;

/** 下单、顾客付款、通联通知到了：入了账的单 */
async function paidOrder(name: string, amount: number) {
  const { memberId, openid } = await bound(name);
  const c = await createOrder(openid, amount);
  expect(c.statusCode, c.body).toBe(201);
  const no = c.json().order.orderNo as string;
  fake.payJs(no);
  const r = await notify(fake.notifyBody(no));
  expect(r.statusCode, r.body).toBe(204);
  expect((await row(no)).status).toBe('paid');
  return { memberId, openid, no, trxid: fake.trx(no)!.trxid };
}

/** 主线退储值：线上充值那一行交给门店系统原路退回（店主当场授权） */
async function refundOnline(memberId: number, amount?: number) {
  const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/members/${memberId}/refund-plan${amount ? `?amount=${amount}` : ''}`)).body as MemberRefundPlan;
  const g = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'owner', password: PASSWORD, purpose: 'member_refund', scope: { memberId, amount: p.amount } });
  expect(g.status, JSON.stringify(g.body)).toBe(200);
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/members/${memberId}/refunds`, {
    clientKey: randomUUID(),
    amount: p.amount,
    expectedBonus: p.bonus,
    lines: p.lines.map((l) => ({ source: l.source, id: l.id, method: l.method ?? 'cash', amount: l.amount, ref: '', ...(l.channel === 'mp' ? { route: 'mp_auto' } : {}) })),
    reason: '会员不来了，退卡',
    grantId: g.body.grantId,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}
const refundRows = (memberId: number) =>
  ctx.sql<{ id: number; status: string; outRefundNo: string; amount: number; failCode: string | null; attempts: number; wxRefundId: string | null }[]>`
    SELECT id, status, out_refund_no, amount, fail_code, attempts, wx_refund_id FROM mp_refund_orders WHERE member_id = ${memberId} ORDER BY id`;

describe('选通道（MP_PAY_CHANNEL 与小程序自己那一套 MP_ALLINPAY_*）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mp-allinpay-'));
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
  writeFileSync(join(dir, 'merchant.pem'), merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(join(dir, 'allinpay.pem'), platform.publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(join(dir, 'wx-key.pem'), merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(join(dir, 'wx-pub.pem'), platform.publicKey.export({ type: 'spki', format: 'pem' }));
  const allinpay = {
    MP_ALLINPAY_ENV: 'test',
    MP_ALLINPAY_CUSID: '990440148166000',
    MP_ALLINPAY_APPID: '00000051',
    MP_ALLINPAY_PRIVATE_KEY_PATH: join(dir, 'merchant.pem'),
    MP_ALLINPAY_PUBLIC_KEY_PATH: join(dir, 'allinpay.pem'),
    MP_ALLINPAY_SUB_APPID: SUB_APPID,
    MP_ALLINPAY_NOTIFY_URL: NOTIFY_URL,
  };
  const wechat = {
    WXPAY_APPID: SUB_APPID,
    WXPAY_MCHID: '1900000109',
    WXPAY_SERIAL_NO: '5157F09EFDC096DE15EBE81A47057A7232F1B8E1',
    WXPAY_PRIVATE_KEY_FILE: join(dir, 'wx-key.pem'),
    WXPAY_APIV3_KEY: 'a'.repeat(32),
    WXPAY_PUBLIC_KEY_ID: 'PUB_KEY_ID_0114232134912410000000000000',
    WXPAY_PUBLIC_KEY_FILE: join(dir, 'wx-pub.pem'),
    WXPAY_NOTIFY_URL: 'https://mp.example.com/v1/pay/notify',
  };

  it('选了通联：读小程序这一套；没选、选错、配了一部分、写错、与实例对不上的启动就报', () => {
    const rt = loadPayRuntime({ ...allinpay, MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo');
    expect(rt).toMatchObject({ channel: 'allinpay', mode: 'real', mock: null, alt: null, config: { appId: SUB_APPID, mchId: '990440148166000', notifyUrl: NOTIFY_URL } });
    // 只配了通联、没选通道：不默认换通道
    expect(() => loadPayRuntime(allinpay, 'production', 'demo')).toThrow('MP_PAY_CHANNEL=allinpay');
    expect(() => loadPayRuntime({ MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo')).toThrow('一样都没配');
    expect(() => loadPayRuntime({ ...allinpay, MP_PAY_CHANNEL: 'tonglian' }, 'production', 'demo')).toThrow('只能是 wechat');
    expect(() => loadPayRuntime({ ...allinpay, MP_ALLINPAY_PUBLIC_KEY_PATH: '', MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo')).toThrow('MP_ALLINPAY_PUBLIC_KEY_PATH');
    expect(() => loadPayRuntime({ ...allinpay, MP_ALLINPAY_SUB_APPID: '', MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo')).toThrow('MP_ALLINPAY_SUB_APPID');
    expect(() => loadPayRuntime({ ...allinpay, MP_ALLINPAY_SUB_APPID: 'wxNOTANAPPID', MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo')).toThrow('小程序的 AppID');
    expect(() => loadPayRuntime({ ...allinpay, MP_ALLINPAY_NOTIFY_URL: 'http://mp.example.com/v1/pay/allinpay-notify', MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo')).toThrow(
      'allinpay-notify',
    );
    expect(() => loadPayRuntime({ ...allinpay, MP_ALLINPAY_NOTIFY_URL: 'https://mp.example.com/v1/pay/notify', MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo')).toThrow('allinpay-notify');
    // 通联正式环境（真钱）只能在正式服、试用实例；正式服不能连通联测试环境
    expect(() => loadPayRuntime({ ...allinpay, MP_ALLINPAY_ENV: 'prod', MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo')).toThrow('只能用在正式服或试用实例');
    expect(() => loadPayRuntime({ ...allinpay, MP_PAY_CHANNEL: 'allinpay' }, 'production', 'prod')).toThrow('正式服不能连通联测试环境');
    // 模拟支付只仿微信直连
    expect(() => loadPayRuntime({ MP_PAY_MOCK: 'true', MP_PAY_CHANNEL: 'allinpay' }, 'development')).toThrow('MP_PAY_MOCK');
    expect(() => loadPayRuntime({ ...allinpay, MP_PAY_MOCK: 'true' }, 'development')).toThrow('MP_ALLINPAY_');
  });

  it('门店收银那一套（ALLINPAY_*）小程序不读（TL20）；两套都配时选中的收新单，另一套留着处理旧单（TL17）', () => {
    const store = {
      ALLINPAY_ENV: 'test',
      ALLINPAY_CUSID: '990440148166999',
      ALLINPAY_APPID: '00000099',
      ALLINPAY_PRIVATE_KEY_PATH: join(dir, 'merchant.pem'),
      ALLINPAY_PUBLIC_KEY_PATH: join(dir, 'allinpay.pem'),
    };
    expect(loadPayRuntime(store, 'production', 'demo')).toBeNull();
    expect(() => loadPayRuntime({ ...store, MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo')).toThrow('一样都没配');
    const both = { ...allinpay, ...wechat };
    const a = loadPayRuntime({ ...both, MP_PAY_CHANNEL: 'allinpay' }, 'production', 'demo');
    expect(a).toMatchObject({ channel: 'allinpay', config: { mchId: '990440148166000' }, alt: { mode: 'real', config: { mchId: '1900000109' } } });
    expect(a!.alt!.channel ?? 'wechat').toBe('wechat');
    const w = loadPayRuntime(both, 'production', 'demo');
    expect(w).toMatchObject({ mode: 'real', config: { mchId: '1900000109' }, alt: { channel: 'allinpay', config: { mchId: '990440148166000' } } });
    expect(w!.channel ?? 'wechat').toBe('wechat');
    // 只有微信直连：照旧
    expect(loadPayRuntime(wechat, 'production')).toMatchObject({ mode: 'real', alt: null, config: { mchId: '1900000109' } });
    expect(() => loadPayRuntime({ ...allinpay, MP_PAY_CHANNEL: 'wechat' }, 'production', 'demo')).toThrow('WXPAY_');
  });
});

describe('建单：统一支付（W06）', () => {
  it('参数照小程序支付的要求；payinfo 原样给小程序（trxstatus=0000 只是下单成功）；「继续支付」拿记下的、不再下单', async () => {
    const { openid } = await bound('演示·通联建单');
    const before = callsTo('/unitorder/pay').length;
    const c = await createOrder(openid, yuan(300));
    expect(c.statusCode, c.body).toBe(201);
    const no = c.json().order.orderNo as string;
    const [order] = callsTo('/unitorder/pay', no);
    expect(order!.fields).toMatchObject({ paytype: 'W06', trxamt: String(yuan(300)), reqsn: no, acct: openid, sub_appid: SUB_APPID, notify_url: NOTIFY_URL, signtype: 'RSA' });
    expect(Number(order!.fields.validtime)).toBeGreaterThanOrEqual(14);
    expect(Number(order!.fields.validtime)).toBeLessThanOrEqual(15);
    expect(Buffer.byteLength(order!.fields.body!, 'utf8')).toBeLessThanOrEqual(100);
    expect(order!.fields.terminfo).toBeUndefined();
    const t = fake.trx(no)!;
    expect(c.json().payment).toEqual({ timeStamp: expect.stringMatching(/^\d+$/), nonceStr: expect.any(String), package: `prepay_id=wx${t.trxid}`, signType: 'RSA', paySign: Buffer.from(`fake-sign-${no}`).toString('base64') });
    expect(c.json().mock).toBe(false);
    expect(c.json().order.status).toBe('pending');
    expect(await row(no)).toMatchObject({ status: 'pending', prepayId: `wx${t.trxid}`, transactionId: null });
    expect((await events(no, 'created'))[0]!.detail).toMatchObject({ channel: 'allinpay' });
    const again = await call('POST', `/api/mp/recharge/orders/${no}/pay`, openid, {});
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().payment).toEqual(c.json().payment);
    expect(callsTo('/unitorder/pay').length).toBe(before + 1);
    // 模拟支付不开（真的通联）
    expect((await call('POST', `/api/mp/recharge/orders/${no}/mock-pay`, openid, {})).statusCode).toBe(403);
    expect((await adminData()).payChannel).toBe('allinpay');
  });

  it('下单回包丢了：当「不知道」，单子留着、不当失败；再下单撞上单号重复的关掉，通联那边满 5 分钟再关', async () => {
    const { openid, memberId } = await bound('演示·通联回包丢了');
    fake.orderScript.push('lost-done');
    const c = await createOrder(openid, yuan(200));
    expect(c.statusCode, c.body).toBe(201);
    expect(c.json().payment).toBeNull();
    const no = c.json().order.orderNo as string;
    expect(await row(no)).toMatchObject({ status: 'pending', prepayId: null });
    expect((await events(no, 'wx_order')).map((e) => [e.ok, e.code])).toEqual([[false, 'ALLINPAY_UNREACHABLE']]);
    expect(fake.trx(no)?.status).toBe('2000');
    // 继续支付：通联说单号重复（那一单的支付参数拿不回来了）——这张单关掉，请顾客重新下单；通联那边不满 5 分钟先不关
    const p = await call('POST', `/api/mp/recharge/orders/${no}/pay`, openid, {});
    expect(p.statusCode, p.body).toBe(502);
    expect(p.json().error.code).toBe('WXPAY_ORDER_FAILED');
    expect(await row(no)).toMatchObject({ status: 'closed', closeReason: 'wx_failed' });
    expect(callsTo('/tranx/close', no)).toHaveLength(0);
    expect((await createOrder(openid, yuan(200))).statusCode).toBe(201);
    fake.advance(6 * MIN);
    await sweep();
    expect(callsTo('/tranx/close', no)).toHaveLength(1);
    expect(fake.trx(no)!.status).toBe('3088');
    expect((await events(no, 'close')).some((e) => e.detail.allinpayClosed === true)).toBe(true);
    await sweep();
    expect(callsTo('/tranx/close', no)).toHaveLength(1);
    expect(await rechargesOf(memberId)).toEqual([]);
  });

  it('请求没到通联：不知道，之后「继续支付」照常下单', async () => {
    const { openid } = await bound('演示·通联没到');
    fake.orderScript.push('lost');
    const c = await createOrder(openid, yuan(200));
    expect(c.statusCode, c.body).toBe(201);
    expect(c.json().payment).toBeNull();
    const no = c.json().order.orderNo as string;
    expect(fake.trx(no)).toBeUndefined();
    const p = await call('POST', `/api/mp/recharge/orders/${no}/pay`, openid, {});
    expect(p.statusCode, p.body).toBe(200);
    expect(p.json().payment.package).toBe(`prepay_id=wx${fake.trx(no)!.trxid}`);
  });

  it('回包签名不对、payinfo 不是这个小程序的：不给支付参数（不知道），不当成下单成功', async () => {
    const { openid } = await bound('演示·通联坏回包');
    fake.orderScript.push('badsign');
    const c = await createOrder(openid, yuan(200));
    expect(c.statusCode, c.body).toBe(201);
    expect(c.json().payment).toBeNull();
    expect(await row(c.json().order.orderNo)).toMatchObject({ status: 'pending', prepayId: null });
    const { openid: o2 } = await bound('演示·通联别的小程序');
    fake.orderScript.push('other-app');
    const c2 = await createOrder(o2, yuan(200));
    expect(c2.json().payment).toBeNull();
    expect((await events(c2.json().order.orderNo, 'wx_order')).map((e) => e.code)).toEqual(['ALLINPAY_BAD_PAYINFO']);
  });
});

describe('通联的通知', () => {
  it('验签不过：回失败、不记库、不入账', async () => {
    const { openid, memberId } = await bound('演示·通联坏签名');
    const no = (await createOrder(openid, yuan(300))).json().order.orderNo as string;
    fake.payJs(no);
    const r = await notify(fake.notifyBody(no, {}, { badSign: true }));
    expect(r.statusCode).toBe(401);
    expect(await events(no, 'notify')).toEqual([]);
    expect((await row(no)).status).toBe('pending');
    expect(await rechargesOf(memberId)).toEqual([]);
    // 签名方式不是 RSA 的也不认
    expect((await notify(fake.notifyBody(no, { signtype: 'MD5' }))).statusCode).toBe(401);
  });

  it('金额对不上：不按这条通知入账，记一笔给店主看（重发也只记一次）；之后补查按通联查到的结果入账', async () => {
    const { openid, memberId } = await bound('演示·通联金额不对');
    const no = (await createOrder(openid, yuan(300))).json().order.orderNo as string;
    fake.payJs(no);
    const queries = callsTo('/tranx/query', no).length;
    for (let i = 0; i < 2; i++) {
      const r = await notify(fake.notifyBody(no, { trxamt: String(yuan(3000)), initamt: String(yuan(3000)) }));
      expect(r.statusCode, r.body).toBe(204);
    }
    expect((await row(no)).status).toBe('pending');
    expect(await rechargesOf(memberId)).toEqual([]);
    expect((await events(no, 'notify')).map((e) => e.code)).toEqual(['AMOUNT_MISMATCH']);
    expect(callsTo('/tranx/query', no).length).toBe(queries);
    fake.advance(3 * MIN);
    await sweep();
    expect((await row(no)).status).toBe('paid');
    expect(await rechargesOf(memberId)).toEqual([expect.objectContaining({ paidAmount: yuan(300), channel: 'mp', paymentRef: fake.trx(no)!.trxid })]);
  });

  it('验过签、查单已付：入账一次；通知重发 3 次（同时到）也只入一次', async () => {
    const { openid, memberId } = await bound('演示·通联到账');
    const no = (await createOrder(openid, yuan(500))).json().order.orderNo as string;
    fake.payJs(no);
    const form = fake.notifyBody(no);
    const rs = await Promise.all([notify(form), notify(form), notify(form)]);
    expect(rs.map((r) => r.statusCode)).toEqual([204, 204, 204]);
    expect(await row(no)).toMatchObject({ status: 'paid', transactionId: fake.trx(no)!.trxid, flags: [] });
    expect(await rechargesOf(memberId)).toEqual([expect.objectContaining({ paidAmount: yuan(500), channel: 'mp', paymentRef: fake.trx(no)!.trxid })]);
    expect(await balanceOf(ctx, memberId)).toMatchObject({ principal: yuan(500) });
    expect(callsTo('/tranx/query', no).length).toBeGreaterThanOrEqual(1);
    expect((await call('GET', `/api/mp/recharge/orders/${no}`, openid)).json()).toMatchObject({ status: 'paid', result: { principal: yuan(500) } });
    // 再来一次：已经入了账，回收到、不再入
    expect((await notify(form)).statusCode).toBe(204);
    expect(await rechargesOf(memberId)).toHaveLength(1);
  });

  it('通知说付了、查单却没付：不入账，回失败等重发', async () => {
    const { openid, memberId } = await bound('演示·通联查单没付');
    const no = (await createOrder(openid, yuan(300))).json().order.orderNo as string;
    const r = await notify(fake.notifyBody(no, { trxstatus: '0000' }));
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('ALLINPAY_STATE_UNCLEAR');
    expect((await row(no)).status).toBe('pending');
    expect(await rechargesOf(memberId)).toEqual([]);
    expect((await events(no, 'query')).map((e) => e.detail.tradeState)).toEqual(['NOTPAY']);
  });

  it('资金管控（W11）：预消费（VSP681）照付款入账；之后的「微信订单完成」（VSP683）只记一笔，不再入账', async () => {
    fake.w11 = true;
    const { memberId, no, trxid } = await paidOrder('演示·通联W11', yuan(300));
    expect(fake.trx(no)!.trxcode).toBe('VSP681');
    for (let i = 0; i < 2; i++) {
      expect((await notify(fake.notifyBody(no, { trxcode: 'VSP683', trxid: `${trxid}9`, srctrxid: trxid }))).statusCode).toBe(204);
    }
    expect(await rechargesOf(memberId)).toHaveLength(1);
    expect((await events(no, 'notify')).filter((e) => e.code === 'ALLINPAY_COMPLETED')).toHaveLength(1);
  });

  it('差错借贷记调整（VSP907、VSP908）：只记下来给店主看，不动余额；找不到单子的付款记在「到账找不到单子」里', async () => {
    const { memberId, no, trxid } = await paidOrder('演示·通联差错', yuan(300));
    const balance = await balanceOf(ctx, memberId);
    for (let i = 0; i < 2; i++) {
      expect((await notify(fake.notifyBody(no, { trxcode: 'VSP907', trxid: `${trxid}7`, srctrxid: trxid, trxamt: '100', initamt: '100' }))).statusCode).toBe(204);
    }
    expect(await balanceOf(ctx, memberId)).toEqual(balance);
    expect(await rechargesOf(memberId)).toHaveLength(1);
    const alerts = (await adminData()).payAlerts!.filter((a) => a.transactionId === `${trxid}7`);
    expect(alerts).toEqual([expect.objectContaining({ code: 'ALLINPAY_ADJUST', trxcode: 'VSP907', outTradeNo: no, amount: 100 })]);
    // 本店单号在门店系统里没有的付款（例如从备份恢复过）
    fake.seedPay('MPR20260101ALLINPAY01', 5000, '0000');
    for (let i = 0; i < 2; i++) expect((await notify(fake.notifyBody('MPR20260101ALLINPAY01'))).statusCode).toBe(204);
    expect((await adminData()).orphans.filter((o) => o.outTradeNo === 'MPR20260101ALLINPAY01')).toEqual([expect.objectContaining({ amount: 5000 })]);
  });
});

describe('关单：下单满 5 分钟才请通联关', () => {
  it('不满 5 分钟取消：先在本地关（马上能重新下单），不请通联关；这期间顾客付了的照样入账（关单后到账）', async () => {
    const { openid, memberId } = await bound('演示·通联早取消');
    const no = (await createOrder(openid, yuan(300))).json().order.orderNo as string;
    fake.advance(MIN);
    const c = await call('POST', `/api/mp/recharge/orders/${no}/cancel`, openid, {});
    expect(c.statusCode, c.body).toBe(200);
    expect(c.json().status).toBe('closed');
    expect(callsTo('/tranx/close', no)).toHaveLength(0);
    expect((await createOrder(openid, yuan(100))).statusCode).toBe(201);
    // 顾客在手机上把刚才那一单付了（支付页面还开着）
    fake.payJs(no);
    expect((await notify(fake.notifyBody(no))).statusCode).toBe(204);
    expect(await row(no)).toMatchObject({ status: 'paid', flags: ['after_close'] });
    expect(await rechargesOf(memberId)).toHaveLength(1);
    fake.advance(6 * MIN);
    await sweep();
    expect(callsTo('/tranx/close', no)).toHaveLength(0);
  });

  it('满 5 分钟以后清理任务去通联关，关好了不再来；通知没到、清理时查到已付的入账', async () => {
    const { openid } = await bound('演示·通联晚关');
    const no = (await createOrder(openid, yuan(300))).json().order.orderNo as string;
    expect((await call('POST', `/api/mp/recharge/orders/${no}/cancel`, openid, {})).json().status).toBe('closed');
    await sweep();
    expect(callsTo('/tranx/close', no)).toHaveLength(0);
    fake.advance(6 * MIN);
    await sweep();
    expect(callsTo('/tranx/close', no)).toHaveLength(1);
    expect(fake.trx(no)!.status).toBe('3088');
    fake.advance(2 * MIN);
    await sweep();
    expect(callsTo('/tranx/close', no)).toHaveLength(1);

    fake.advance(Date.now() - fake.now()); // 假通联的钟拨回现在，跟库里的建单时刻对齐
    const b = await bound('演示·通联取消后付了');
    const no2 = (await createOrder(b.openid, yuan(300))).json().order.orderNo as string;
    expect((await call('POST', `/api/mp/recharge/orders/${no2}/cancel`, b.openid, {})).json().status).toBe('closed');
    fake.payJs(no2);
    fake.advance(6 * MIN);
    await sweep();
    expect(callsTo('/tranx/close', no2)).toHaveLength(0);
    expect(await row(no2)).toMatchObject({ status: 'paid', flags: ['after_close'] });
    expect(await rechargesOf(b.memberId)).toEqual([expect.objectContaining({ paymentRef: fake.trx(no2)!.trxid })]);
  });

  it('过期没付：通联到期自己关了的记到期没付、不再去关；通联还没关的补查时请它关（已经满 5 分钟）', async () => {
    const { openid } = await bound('演示·通联过期');
    const no = (await createOrder(openid, yuan(300))).json().order.orderNo as string;
    fake.advance(17 * MIN);
    await sweep();
    expect(await row(no)).toMatchObject({ status: 'closed', closeReason: 'expired' });
    expect(callsTo('/tranx/close', no)).toHaveLength(0);

    fake.advance(Date.now() - fake.now());
    const no2 = (await createOrder(openid, yuan(300))).json().order.orderNo as string;
    delete fake.trx(no2)!.validUntil; // 通联那边到点还没关
    fake.advance(17 * MIN);
    await sweep();
    expect(await row(no2)).toMatchObject({ status: 'closed', closeReason: 'expired' });
    expect(callsTo('/tranx/close', no2)).toHaveLength(1);
    expect(fake.trx(no2)!.status).toBe('3088');
  });
});

describe('原路退回走通联', () => {
  it('部分退、到账不满 5 分钟：先不发（待申请、过一会儿再试），满 5 分钟自动发退款', async () => {
    const { memberId, no } = await paidOrder('演示·通联退款等5分钟', yuan(300));
    await refundOnline(memberId, yuan(100));
    await refunds();
    const [o] = await refundRows(memberId);
    expect(o).toMatchObject({ status: 'new', failCode: 'REFUND_TOO_SOON', attempts: 1 });
    expect(fake.calls.filter((c) => (c.path === '/tranx/refund' || c.path === '/tranx/cancel') && c.fields.reqsn === o!.outRefundNo)).toHaveLength(0);
    fake.advance(6 * MIN);
    await refunds();
    const [done] = await refundRows(memberId);
    expect(done).toMatchObject({ status: 'success', amount: yuan(100) });
    const sent = fake.calls.filter((c) => c.path === '/tranx/refund' && c.fields.reqsn === o!.outRefundNo);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.fields).toMatchObject({ trxamt: String(yuan(100)), oldtrxid: fake.trx(no)!.trxid });
    expect(done!.wxRefundId).toBe(fake.trx(o!.outRefundNo)!.trxid);
  });

  // 「当天」按北京时间切日，离零点不到 10 分钟不走撤销：把仿通联的钟拨到下一个北京时间的这一刻，几点跑都一样
  // （原来离零点 20 分钟以内跳过这两条，合并列车 23:40 以后跑，汇总里少两条就判红；docs/VERIFICATION.md 第 6 节）
  const beijingClock = (hhmm: string) => fake.advance(Date.parse(`${beijingDate(new Date(fake.now() + 86_400_000))}T${hhmm}:00+08:00`) - fake.now());

  it('当天整笔：走撤销，不用等 5 分钟', async () => {
    beijingClock('12:00');
    const { memberId, no } = await paidOrder('演示·通联当天撤销', yuan(300));
    await refundOnline(memberId);
    await refunds();
    const [o] = await refundRows(memberId);
    expect(o).toMatchObject({ status: 'success', amount: yuan(300) });
    expect(fake.calls.filter((c) => c.path === '/tranx/cancel' && c.fields.reqsn === o!.outRefundNo)[0]!.fields).toMatchObject({ trxamt: String(yuan(300)), oldtrxid: fake.trx(no)!.trxid });
  });

  it('当天整笔撤销发出去没回应：再试时原来那笔已是「已撤销」（3050），按退款单号查回记退到，只撤一次', async () => {
    beijingClock('12:00');
    const { memberId, no } = await paidOrder('演示·通联撤销没回应', yuan(300));
    await refundOnline(memberId);
    fake.refundScript.push('lost-done');
    await refunds();
    const [o] = await refundRows(memberId);
    expect(o).toMatchObject({ status: 'new', failCode: 'ALLINPAY_UNREACHABLE' });
    expect(fake.trx(no)!.cancelled).toBe(true);
    fake.advance(3 * MIN);
    await refunds();
    expect((await refundRows(memberId))[0]).toMatchObject({ status: 'success', outRefundNo: o!.outRefundNo, amount: yuan(300) });
    expect(fake.calls.filter((c) => (c.path === '/tranx/cancel' || c.path === '/tranx/refund') && c.fields.reqsn?.startsWith(o!.outRefundNo))).toHaveLength(1);
  });

  it('离北京零点不到 10 分钟的当天整笔：不赶着撤销，满 5 分钟（已跨零点）走退款', async () => {
    beijingClock('23:55');
    const { memberId } = await paidOrder('演示·通联零点前退款', yuan(300));
    await refundOnline(memberId);
    await refunds();
    const [o] = await refundRows(memberId);
    expect(o).toMatchObject({ status: 'new', failCode: 'REFUND_TOO_SOON' });
    fake.advance(6 * MIN);
    await refunds();
    expect((await refundRows(memberId))[0]).toMatchObject({ status: 'success', amount: yuan(300) });
    expect(fake.calls.filter((c) => c.path === '/tranx/cancel' && c.fields.reqsn === o!.outRefundNo)).toHaveLength(0);
    expect(fake.calls.filter((c) => c.path === '/tranx/refund' && c.fields.reqsn === o!.outRefundNo)).toHaveLength(1);
  });

  it('资金管控（W11）：当天整笔也不撤销，满 5 分钟走退款', async () => {
    fake.w11 = true;
    const { memberId } = await paidOrder('演示·通联W11退款', yuan(300));
    await refundOnline(memberId);
    await refunds();
    const [o] = await refundRows(memberId);
    expect(o).toMatchObject({ status: 'new', failCode: 'REFUND_TOO_SOON' });
    fake.advance(6 * MIN);
    await refunds();
    expect((await refundRows(memberId))[0]).toMatchObject({ status: 'success' });
    expect(fake.calls.filter((c) => c.path === '/tranx/cancel' && c.fields.reqsn === o!.outRefundNo)).toHaveLength(0);
    expect(fake.trx(o!.outRefundNo)!.trxcode).toBe('VSP682');
  });

  it('发出去没回应：留「待申请」，原单号再发，只退一次', async () => {
    const a = await paidOrder('演示·通联退款没回应', yuan(300));
    fake.advance(6 * MIN);
    await refundOnline(a.memberId, yuan(100));
    fake.refundScript.push('lost-done');
    await refunds();
    const [o] = await refundRows(a.memberId);
    expect(o).toMatchObject({ status: 'new', failCode: 'ALLINPAY_UNREACHABLE', attempts: 1 });
    // 通联那边其实退了：再发同一个单号撞上重复，按单号查到已退
    fake.advance(3 * MIN);
    await refunds();
    expect((await refundRows(a.memberId))[0]).toMatchObject({ status: 'success', outRefundNo: o!.outRefundNo });
    expect(fake.trx(a.no)!.refunded).toBe(yuan(100));
    expect(new Set(fake.calls.filter((c) => c.path === '/tranx/refund' && c.fields.reqsn?.startsWith(o!.outRefundNo)).map((c) => c.fields.reqsn))).toEqual(new Set([o!.outRefundNo]));

    const b = await paidOrder('演示·通联退款没到', yuan(300));
    fake.advance(6 * MIN);
    await refundOnline(b.memberId, yuan(100));
    fake.refundScript.push('lost');
    await refunds();
    expect((await refundRows(b.memberId))[0]).toMatchObject({ status: 'new', failCode: 'ALLINPAY_UNREACHABLE' });
    fake.advance(3 * MIN);
    await refunds();
    expect((await refundRows(b.memberId))[0]).toMatchObject({ status: 'success' });
    expect(fake.trx(b.no)!.refunded).toBe(yuan(100));
  });

  it('通联明确没退成（余额不足 3008）：记没能退；店主重试先查旧单号，换新单号再退', async () => {
    const a = await paidOrder('演示·通联余额不足', yuan(300));
    fake.advance(6 * MIN);
    await refundOnline(a.memberId, yuan(100));
    fake.refundScript.push('fail-3008');
    await refunds();
    const [o] = await refundRows(a.memberId);
    expect(o).toMatchObject({ status: 'failed', failCode: 'ALLINPAY_NOT_ENOUGH' });
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/admin/mp/refunds/${o!.id}/retry`, { outRefundNo: o!.outRefundNo });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [after] = await refundRows(a.memberId);
    expect(after).toMatchObject({ status: 'success' });
    expect(after!.outRefundNo).not.toBe(o!.outRefundNo);
    expect(fake.trx(a.no)!.refunded).toBe(yuan(100));
  });
});

describe('对账：通联没有账单接口，逐笔查单', () => {
  it('门店记的与通联查到的一样就对上；通联已收、门店还没记的先补查入账', async () => {
    const a = await paidOrder('演示·通联对账', yuan(300));
    const b = await bound('演示·通联对账补记');
    const no = (await createOrder(b.openid, yuan(200))).json().order.orderNo as string;
    fake.payJs(no);
    const recon = await reconcileDay(deps, pay, beijingDate(new Date()), { source: 'auto' });
    expect(recon.issues).toEqual([]);
    expect(recon.ok).toBe(true);
    expect(await row(no)).toMatchObject({ status: 'paid' });
    expect((await row(a.no)).status).toBe('paid');
    expect(recon.wxCount).toBeGreaterThanOrEqual(2);
  });

  it('账、单、余额自检照常', async () => {
    expect((await consistencyChecks(ctx.sql, ctx.config.timezone)).filter((c) => !c.ok)).toEqual([]);
  });
});

// 8.3.35 I20 结账单开票二维码（docs/CASHIER_V8326.md 第 23 节；迁移 816 / 817）
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPrint } from '@shared/print';
import type { InvoiceQrView, SalesInvoice } from '@shared/sales-invoices';
import { decodePrintedQrCodes, decodePrintedText } from '../src/server/devices/escpos';
import { buildCheckoutSlip } from '../src/server/devices/slips';
import type { Actor } from '../src/server/lib/context';
import { checkout, type CheckoutInputData } from '../src/server/modules/frontdesk/checkout';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

const H = 3_600_000;
const BASE = 'https://yuzu.example.com/shop';
let ctx: TestContext;
let clerk: Actor;
let deps: { sql: TestContext['sql']; config: TestContext['config'] };
let payer: string;
let today: string;
let tagNo = 0;

const enterAndPay = async (payments: CheckoutInputData['payments'], memberId?: number) => {
  tagNo += 1;
  const r = await checkin(
    deps,
    { clientKey: randomUUID(), guests: [{ tagCode: `Q${String(tagNo).padStart(3, '0')}`, zone: 'male', ...(memberId ? { memberId } : {}) }] },
    { actor: clerk, at: new Date(Date.now() - H) },
  );
  const total = (payments ?? []).reduce((s, p) => s + p.amount, 0);
  return checkout(deps, { clientKey: randomUUID(), visitIds: [r.visits[0]!.id], expectedTotal: total, payments }, { actor: clerk, at: new Date() });
};
const printOf = async (id: number) => {
  const r = await api<CheckoutPrint>(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${id}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const slip = (d: CheckoutPrint) => buildCheckoutSlip(d, { storeName: '测试门店', instanceLabel: '演示', production: false, timeZone: 'Asia/Shanghai', issuedAt: new Date(), issuedBy: '测试店员' });
const setBase = (invoiceQrBaseUrl: string) => api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { invoiceQrBaseUrl });
const tokenOf = async (id: number) => (await ctx.sql<{ t: string }[]>`SELECT invoice_qr_token AS t FROM checkouts WHERE id = ${id}`)[0]!.t;
/** 客人的手机：不带登录 */
const pub = async (method: 'GET' | 'POST', url: string, payload?: object) => {
  const res = await ctx.app.inject({ method, url, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, headers: res.headers, body: res.headers['content-type']?.toString().includes('json') ? res.json() : res.body };
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  clerk = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false };
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  await createStaff(ctx.sql, { username: 'qr-payer', displayName: '对账小钱', role: 'backoffice', duties: ['payable'] as never, password: PASSWORD, mustChangePassword: false });
  payer = await login(ctx.app, 'qr-payer');
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
}, 60_000);
afterAll(async () => ctx.close());

test('结账单开票码', async ({ step }) => {
  await step('后台对外地址：默认空（不出码）；只收 http(s) 网址，去掉结尾的斜杠', async () => {
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/rules')).body.invoiceQrBaseUrl).toBe('');
    for (const bad of ['yuzu.example.com', 'ftp://yuzu.example.com', 'https://yuzu.example.com/?a=1', 'https://yuzu.example.com/#x', `https://${'a'.repeat(200)}.com`]) {
      expect((await setBase(bad)).status, bad).toBe(400);
    }
    const ok = await setBase(` ${BASE}/ `);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.invoiceQrBaseUrl).toBe(BASE);
    expect((await setBase('')).body.invoiceQrBaseUrl).toBe('');
  });
  await step('打结账单：已结清、能开的金额大于 0、填了对外地址才出码；小票机打一个二维码，内容是对外地址 + /p/invoice/令牌', async () => {
    const done = await enterAndPay([{ method: 'wechat', amount: 49_900, ref: 'WX1111' }]);
    const token = await tokenOf(done.id);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    // 没填对外地址：不出码，小票上也没有
    expect((await printOf(done.id)).invoiceQr).toBeNull();
    expect(decodePrintedQrCodes(slip(await printOf(done.id)))).toEqual([]);
    expect((await setBase(BASE)).status).toBe(200);
    const d = await printOf(done.id);
    expect(d.invoiceQr).toEqual({ url: `${BASE}/p/invoice/${token}`, invoiceableCents: 49_900, provider: 'yuzu' });
    const bytes = slip(d);
    expect(decodePrintedQrCodes(bytes)).toEqual([`${BASE}/p/invoice/${token}`]);
    const text = decodePrintedText(bytes);
    expect(text).toContain('扫码开具电子发票');
    expect(text).toContain('可开票 ￥499.00');
    // 令牌各不相同
    const other = await enterAndPay([{ method: 'cash', amount: 49_900 }]);
    expect(await tokenOf(other.id)).not.toBe(token);
    // 全用储值付的：能开的是 0，不出码（储值在充值时开）
    const m = await createMember(ctx, '储值客人');
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m.id, 100_000))).status).toBe(200);
    const wallet = await enterAndPay([{ method: 'wallet', memberId: m.id, amount: 49_900, expectedSplit: { principal: 49_900, bonus: 0 } }], m.id);
    expect((await printOf(wallet.id)).invoiceQr).toBeNull();
    // 反结账以后：不出码
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${other.id}/void`, { reason: '收款方式记错' })).status).toBe(200);
    expect((await printOf(other.id)).invoiceQr).toBeNull();
    // 8.3.35 以前结的（没有令牌）：不出码
    await ctx.sql`ALTER TABLE checkouts DISABLE TRIGGER USER`;
    try {
      await ctx.sql`UPDATE checkouts SET invoice_qr_token = NULL WHERE id = ${wallet.id}`;
    } finally {
      await ctx.sql`ALTER TABLE checkouts ENABLE TRIGGER USER`;
    }
    expect((await printOf(wallet.id)).invoiceQr).toBeNull();
  });
  await step('客人扫码（不用登录）：看到门店、单号、能开多少；填抬头与邮箱申请，进开票申请（客人扫码、经办人系统账号）；开好有文件的能下载', async () => {
    await setBase(BASE);
    const m = await createMember(ctx, '扫码会员');
    const done = await enterAndPay([{ method: 'alipay', amount: 49_900, ref: 'WX2222' }], m.id);
    const token = await tokenOf(done.id);
    const url = `/api/public/invoice-qr/${token}`;
    const view = await pub('GET', url);
    expect(view.status, JSON.stringify(view.body)).toBe(200);
    expect(view.headers['cache-control']).toBe('no-store');
    expect(view.body).toMatchObject({ checkoutNo: done.checkoutNo, invoiceableCents: 49_900, voided: false, active: null, lastRejected: null });
    // 不给会员、手机号与消费明细
    const raw = JSON.stringify(view.body);
    expect(raw).not.toContain('扫码会员');
    expect(Object.keys(view.body as InvoiceQrView).sort()).toEqual(['active', 'businessDate', 'checkoutAt', 'checkoutNo', 'invoiceableCents', 'lastRejected', 'storeName', 'voided']);

    const body = { clientKey: randomUUID(), amountCents: 49_900, titleType: 'company', title: '某某科技有限公司', taxNo: '91440300MA5XXXXX1A', email: '' };
    // 邮箱必填；超过能开的拒绝；不能借这个口子给别的来源开（来源固定是这张结账单）
    expect((await pub('POST', `${url}/request`, body)).status).toBe(400);
    expect((await pub('POST', `${url}/request`, { ...body, clientKey: randomUUID(), email: 'fp@example.com', amountCents: 49_901 })).body.error.code).toBe('AMOUNT_OVER');
    const filled = { ...body, email: 'fp@example.com', sourceType: 'recharge', sourceId: 1 };
    const first = await pub('POST', `${url}/request`, filled);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.active).toMatchObject({ status: 'requested', title: '某某科技有限公司', amountCents: 49_900, invoiceNo: null, hasFile: false });
    // 没收到结果原样重提：同一张，200
    const again = await pub('POST', `${url}/request`, filled);
    expect(again.status).toBe(200);
    expect(again.body.active.requestNo).toBe(first.body.active.requestNo);
    // 换个操作编号再申请：这一笔已经有申请
    expect((await pub('POST', `${url}/request`, { ...filled, clientKey: randomUUID() })).body.error.code).toBe('INVOICE_REQUEST_EXISTS');

    // 财务那边照常看到，标「客人扫码」，来源是这张结账单
    const list = (await api(ctx.app, payer, 'GET', '/api/erp/sales-invoices')).body;
    const row = (list.rows as SalesInvoice[]).find((r) => r.requestNo === first.body.active.requestNo)!;
    expect(row).toMatchObject({ requestedVia: 'qr', sourceType: 'checkout', sourceId: done.id, sourceNo: done.checkoutNo, email: 'fp@example.com' });
    const [audit] = await ctx.sql<{ detail: { via: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'invoice_request' AND target_id = ${String(row.id)} ORDER BY id LIMIT 1`;
    expect(audit!.detail.via).toBe('qr');

    // 还没开：下载 404；开好（带 PDF）以后能下载，页面上显示发票号
    expect((await pub('GET', `${url}/file`)).status).toBe(404);
    const pdf = Buffer.from('%PDF-1.4\n% qr\n').toString('base64');
    const issued = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${row.id}/issue`, {
      version: 1,
      invoiceNo: '26440000000000000099',
      invoiceDate: today,
      pdf: { name: 'a.pdf', data: pdf },
    });
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    expect((await pub('GET', url)).body.active).toMatchObject({ status: 'issued', invoiceNo: '26440000000000000099', invoiceDate: today, hasFile: true });
    const file = await pub('GET', `${url}/file`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(String(file.body).startsWith('%PDF-1.4')).toBe(true);
  });
  await step('驳回以后页面上看到原因、能重新申请；反结账的不能申请', async () => {
    const done = await enterAndPay([{ method: 'bank_card', amount: 49_900, ref: 'WX3333' }]);
    const url = `/api/public/invoice-qr/${await tokenOf(done.id)}`;
    const first = await pub('POST', `${url}/request`, { clientKey: randomUUID(), amountCents: 49_900, titleType: 'personal', title: '李女士', email: 'li@example.com' });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const [row] = await ctx.sql<{ id: number }[]>`SELECT id FROM invoice_requests WHERE request_no = ${first.body.active.requestNo}`;
    const rej = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${row!.id}/reject`, { version: 1, reason: '抬头写错了' });
    expect(rej.status, JSON.stringify(rej.body)).toBe(200);
    const view = (await pub('GET', url)).body as InvoiceQrView;
    expect(view.active).toBeNull();
    expect(view.lastRejected).toEqual({ requestNo: first.body.active.requestNo, reason: '抬头写错了' });
    expect((await pub('POST', `${url}/request`, { clientKey: randomUUID(), amountCents: 49_900, titleType: 'personal', title: '李丽', email: 'li@example.com' })).status).toBe(201);

    const voided = await enterAndPay([{ method: 'cash', amount: 49_900 }]);
    const vurl = `/api/public/invoice-qr/${await tokenOf(voided.id)}`;
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${voided.id}/void`, { reason: '重复结账' })).status).toBe(200);
    expect((await pub('GET', vurl)).body).toMatchObject({ voided: true, invoiceableCents: 0 });
    expect((await pub('POST', `${vurl}/request`, { clientKey: randomUUID(), amountCents: 49_900, titleType: 'personal', title: '张先生', email: 'z@example.com' })).body.error.code).toBe(
      'SOURCE_VOIDED',
    );
  });

  // 放最后：试错满 30 次以后，这个来源地址 10 分钟里连对的令牌也拦
  await step('令牌不对：404，不说是哪种不对；同一来源地址试错满 30 次以后拦下', async () => {
    const done = await enterAndPay([{ method: 'cash', amount: 49_900 }]);
    const good = `/api/public/invoice-qr/${await tokenOf(done.id)}`;
    const wrong = await pub('GET', `/api/public/invoice-qr/${'0'.repeat(32)}`);
    expect(wrong.status).toBe(404);
    expect(wrong.body.error.message).toContain('开票码不对或已失效');
    expect((await pub('GET', '/api/public/invoice-qr/not-a-token')).status).toBe(404);
    expect((await pub('POST', `/api/public/invoice-qr/${'1'.repeat(32)}/request`, { clientKey: randomUUID() })).status).toBe(404);
    for (let i = 3; i < 30; i++) expect((await pub('GET', `/api/public/invoice-qr/${'2'.repeat(31)}${i % 10}`)).status).toBe(404);
    expect((await pub('GET', good)).status).toBe(429);
  });
});

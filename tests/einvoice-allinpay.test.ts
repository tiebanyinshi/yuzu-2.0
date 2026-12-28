// 通联全电发票（店主 2026-12-19 TL28「印码自助＋前台代开」，TL29–TL35；docs/ALLINPAY.md 第 13 节；迁移 1034–1035）。
// 走正式的适配器，对面是本机的仿通联发票服务（tests/allinpay-invoice-fake.ts）：签名、单号唯一、1 分钟后才查得到、异步开具、冲红、下载都照文档。
// 结账单的建单时刻是真的钟（结账单不能改），所以用例只把「现在」往后拨：每分钟任务、仿通联的钟一起拨。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { Actor } from '../src/server/lib/context';
import { EINVOICE_GIVE_UP_AFTER_MS, EINVOICE_RESEND_AFTER_MS, sweepEinvoice } from '../src/server/modules/einvoice-allinpay';
import { checkout, type CheckoutInputData } from '../src/server/modules/frontdesk/checkout';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { createStaff } from '../src/server/modules/staff';
import { startAllinpayInvoiceFake, type AllinpayInvoiceFake } from './allinpay-invoice-fake';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const H = 3_600_000;
const MIN = 60_000;
const DAY = 24 * H;
let ctx: TestContext;
let fake: AllinpayInvoiceFake;
let clerk: Actor;
let payer: string;
let tagNo = 0;
const deps = () => ({ sql: ctx.sql, config: ctx.config });

/** 「现在」往后拨（每分钟任务与仿通联一起）；每一步开头拨回真的钟 */
let ahead = 0;
const advance = (ms: number) => {
  ahead += ms;
  fake.advance(ms);
};
const fresh = () => {
  fake.advance(-ahead);
  ahead = 0;
  fake.calls.length = 0;
  fake.issueScript.length = 0;
  fake.reverseScript.length = 0;
};
const sweepAt = async (ms: number) => {
  advance(ms);
  return sweepEinvoice(deps(), new Date(Date.now() + ahead));
};

/** 一张结账单：一张门票 ¥499，全用微信付（能开 ¥499）；各步按需要申请其中一部分 */
const TICKET = 49_900;
const pay = async () => {
  tagNo += 1;
  const r = await checkin(deps(), { clientKey: randomUUID(), guests: [{ tagCode: `E${String(tagNo).padStart(3, '0')}`, zone: 'male' }] }, { actor: clerk, at: new Date(Date.now() - H) });
  const payments: CheckoutInputData['payments'] = [{ method: 'wechat', amount: TICKET, ref: `WX${String(tagNo).padStart(4, '0')}` }];
  return checkout(deps(), { clientKey: randomUUID(), visitIds: [r.visits[0]!.id], expectedTotal: TICKET, payments }, { actor: clerk, at: new Date() });
};
/** 最近一次向通联要的开票码（仿通联里那一张） */
const lastQr = () => {
  const call = fake.calls.filter((c) => c.path === '/tlinvoice/generateInvoiceQR').at(-1)!;
  return fake.invoice(call.fields.cusorderid!)!;
};
const ask = async (checkoutId: number, amountCents: number, extra: Record<string, unknown> = {}) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/invoice-requests', {
    clientKey: randomUUID(),
    sourceType: 'checkout',
    sourceId: checkoutId,
    amountCents,
    titleType: 'company',
    title: '某某科技有限公司',
    taxNo: '91440300MA5XXXXX1A',
    email: 'fp@example.com',
    ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.request as { id: number; status: string; issuedVia: string | null; version: number; allinpay: { orderNo: string; status: string; label: string } | null };
};
const view = async (id: number) => (await api(ctx.app, payer, 'GET', `/api/erp/sales-invoices/${id}`)).body;
const issueCalls = (orderNo: string) => fake.calls.filter((c) => c.path === '/tlinvoice/openInvoiceBasic' && c.fields.cusorderid === orderNo);
const serviceItem = { goodsName: '洗浴服务', taxCode: '3070599000000000000', ratePermyriad: 600, policyCode: null, unit: '次' };
const rechargeItem = { goodsName: '预付卡销售', taxCode: '6010000000000000000', ratePermyriad: 0, policyCode: 4, unit: '' };

/** 交了的走到「已开」：每分钟任务交出去，通联开好，再查回 */
const issueThrough = async (checkoutId: number, amount: number) => {
  const req = await ask(checkoutId, amount);
  await sweepAt(20_000);
  const applyId = fake.invoice(req.allinpay!.orderNo)!.applyId;
  fake.settle(applyId);
  await sweepAt(MIN + 1_000);
  const v = await view(req.id);
  expect(v, JSON.stringify(v)).toMatchObject({ status: 'issued', issuedVia: 'allinpay', hasFile: true });
  return { ...v, applyId } as { id: number; version: number; requestNo: string; invoiceNo: string; applyId: string };
};

beforeAll(async () => {
  fake = await startAllinpayInvoiceFake();
  ctx = await setup({ integrations: { mock: false, liveConfigured: ['allinpay_einvoice'], allinpayInvoice: fake.config } });
  clerk = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false };
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'E', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  await createStaff(ctx.sql, { username: 'ei-payer', displayName: '对账小钱', role: 'backoffice', duties: ['payable'] as never, password: PASSWORD, mustChangePassword: false });
  payer = await login(ctx.app, 'ei-payer');
}, 60_000);
afterAll(async () => {
  await ctx?.close();
  await fake?.close();
});

test('通联全电发票', async ({ step }) => {
  await step('设置：税率没填打不开；填了以后才交通联；联调能问开通状态', async () => {
    const before = (await api(ctx.app, payer, 'GET', '/api/erp/einvoice/settings')).body;
    expect(before).toMatchObject({ configured: true, env: 'test', active: false });
    expect(before.blockers.join('；')).toContain('总开关');
    expect(before.rules.service.ratePermyriad).toBeNull();
    // 财务能看不能改（改设置要 settings.manage）
    expect((await api(ctx.app, payer, 'PUT', '/api/erp/einvoice/settings', { enabled: true })).status).toBe(403);
    const noRate = await api(ctx.app, ctx.owner, 'PUT', '/api/erp/einvoice/settings', { enabled: true });
    expect(noRate.status).toBe(400);
    expect(JSON.stringify(noRate.body)).toContain('税率');
    // 不征税的税率不是 0：拒绝
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/erp/einvoice/settings', { enabled: true, service: serviceItem, recharge: { ...rechargeItem, ratePermyriad: 600 } })).status).toBe(400);
    // 关着的时候前台登记不交
    const done = await pay();
    const off = await ask(done.id, 5_000);
    expect(off).toMatchObject({ status: 'requested', issuedVia: null, allinpay: null });
    const saved = await api(ctx.app, ctx.owner, 'PUT', '/api/erp/einvoice/settings', { enabled: true, service: serviceItem, recharge: rechargeItem });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ active: true, blockers: [] });
    const open = await api(ctx.app, ctx.owner, 'POST', '/api/erp/einvoice/open-status', {});
    expect(open.body).toMatchObject({ opened: true });
    expect((await api(ctx.app, payer, 'POST', '/api/erp/einvoice/open-status', {})).status).toBe(403);
    // 关着时登记的那张：财务点「交给通联开」
    const sent = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${off.id}/provider`, { version: off.version });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ status: 'requested', issuedVia: 'sending' });
    expect(fake.violations).toEqual([]);
  });

  await step('前台登记：交易不满 15 秒先等；每分钟任务交出去、查回、开好、PDF 存进柚子', async () => {
    fresh();
    const done = await pay();
    const req = await ask(done.id, 29_900);
    expect(req).toMatchObject({ status: 'requested', issuedVia: 'sending', allinpay: { status: 'queued', label: '马上交通联' } });
    expect(req.allinpay!.orderNo).toMatch(/^YZI\d{6}\d{8}[0-9A-Z]{6}$/);
    expect(issueCalls(req.allinpay!.orderNo)).toHaveLength(0);
    await sweepAt(20_000);
    const [call] = issueCalls(req.allinpay!.orderNo);
    expect(call, '交出去了').toBeDefined();
    expect(call!.fields).toMatchObject({ amt: '299.00', fapiaobilltype: 'COMM_FAPIAO', version: '11' });
    expect(JSON.parse(call!.fields.prodcode!)).toEqual([{ goodsname: '洗浴服务', quantity: 100000000, taxcode: '3070599000000000000', rate: 600, unit: '次', discount: 0, samt: 299 }]);
    expect(JSON.parse(call!.fields.title!)).toEqual({ type: 'ORGANIZATION', name: '某某科技有限公司', taxpayer_id: '91440300MA5XXXXX1A', email: 'fp@example.com' });
    expect((await view(req.id)).allinpay).toMatchObject({ status: 'ISSUE_ACCEPTED', label: '通联开票中' });
    // 还没开好：查了还是开票中
    await sweepAt(MIN + 1_000);
    expect((await view(req.id)).status).toBe('requested');
    fake.settle();
    await sweepAt(MIN + 1_000);
    const v = await view(req.id);
    expect(v).toMatchObject({ status: 'issued', issuedVia: 'allinpay', hasFile: true, allinpay: { status: 'ISSUED', label: '通联已开', error: null } });
    expect(v.invoiceNo).toBe(fake.invoice(req.allinpay!.orderNo)!.invoiceNo);
    expect(v.providerRef).toBe(fake.invoice(req.allinpay!.orderNo)!.applyId);
    const file = await ctx.app.inject({ method: 'GET', url: `/api/erp/sales-invoices/${req.id}/file`, headers: { cookie: payer } });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.subarray(0, 4).toString('latin1')).toBe('%PDF');
    // 开好了不再查
    const n = fake.calls.length;
    await sweepAt(10 * MIN);
    expect(fake.calls.slice(n).filter((c) => c.fields.cusorderid === req.allinpay!.orderNo || c.fields.applyid === v.providerRef)).toEqual([]);
    expect(fake.violations).toEqual([]);
  });

  await step('通联没受理：改回申请中、写原因，「失败」里看得到；财务重交换一个新单号', async () => {
    fresh();
    const done = await pay();
    fake.issueScript.push('reject');
    const req = await ask(done.id, 12_800);
    await sweepAt(20_000);
    const failed = await view(req.id);
    expect(failed).toMatchObject({ status: 'requested', issuedVia: null, allinpay: { status: 'ISSUE_FAILED', label: '通联开失败' } });
    expect(failed.allinpay.error).toContain('通联没受理');
    const list = (await api(ctx.app, payer, 'GET', '/api/erp/sales-invoices?status=failed')).body;
    expect(list.rows.map((r: { id: number }) => r.id)).toContain(req.id);
    expect(list.counts.providerFailed).toBeGreaterThanOrEqual(1);
    expect(list.provider).toBe('allinpay');
    const again = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${req.id}/provider`, { version: failed.version });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const newNo = again.body.allinpay.orderNo as string;
    expect(newNo).not.toBe(req.allinpay!.orderNo);
    await sweepAt(20_000);
    expect(issueCalls(newNo)).toHaveLength(1);
    fake.settle();
    await sweepAt(MIN + 1_000);
    expect(await view(req.id)).toMatchObject({ status: 'issued', allinpay: { orderNo: newNo, error: null } });
  });

  await step('开具失败（通联受理了、后来开不出来）：改回申请中写通联的原因', async () => {
    fresh();
    const done = await pay();
    fake.issueScript.push('fail-later');
    const req = await ask(done.id, 6_600);
    await sweepAt(20_000);
    fake.settle();
    await sweepAt(MIN + 1_000);
    const v = await view(req.id);
    expect(v).toMatchObject({ status: 'requested', issuedVia: null, allinpay: { status: 'ISSUE_FAILED' } });
    expect(v.allinpay.error).toContain('纳税人识别号');
  });

  await step('开失败以后重交：上一次的通联申请单号清掉，查回只按这一次的单号查（Codex #881 P1）', async () => {
    fresh();
    const done = await pay();
    fake.issueScript.push('fail-later');
    const req = await ask(done.id, 1_100);
    await sweepAt(20_000);
    fake.settle();
    await sweepAt(MIN + 1_000);
    const failed = await view(req.id);
    expect(failed).toMatchObject({ status: 'requested', issuedVia: null, allinpay: { status: 'ISSUE_FAILED' } });
    const [old] = await ctx.sql<{ providerRef: string | null }[]>`SELECT provider_ref FROM invoice_requests WHERE id = ${req.id}`;
    expect(old!.providerRef).toBeTruthy();
    // 重交：通联受理了，回包却没回来
    fake.issueScript.push('lost-done');
    const again = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${req.id}/provider`, { version: failed.version });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const newNo = again.body.allinpay.orderNo as string;
    const [cleared] = await ctx.sql<{ providerRef: string | null }[]>`SELECT provider_ref FROM invoice_requests WHERE id = ${req.id}`;
    expect(cleared!.providerRef).toBeNull();
    await sweepAt(20_000);
    expect(issueCalls(newNo)).toHaveLength(1);
    // 按新单号查到「已受理」，不会拿上一次的开失败把这次也放掉
    await sweepAt(90_000);
    expect(await view(req.id)).toMatchObject({ status: 'requested', issuedVia: 'sending', allinpay: { orderNo: newNo, status: 'ISSUE_ACCEPTED' } });
    fake.settle(fake.invoice(newNo)!.applyId);
    await sweepAt(MIN + 1_000);
    expect(await view(req.id)).toMatchObject({ status: 'issued', allinpay: { orderNo: newNo } });
    expect(fake.all().filter((i) => i.kind === 'issue' && i.status === 'ISSUED' && i.orderNo === newNo)).toHaveLength(1);
  });

  await step('交了不知道结果（回包没回来）：按单号查回，只开一张', async () => {
    fresh();
    const done = await pay();
    fake.issueScript.push('lost-done');
    const req = await ask(done.id, 8_800);
    await sweepAt(20_000);
    expect(await view(req.id)).toMatchObject({ status: 'requested', issuedVia: 'sending', allinpay: { status: 'submitted', label: '已交通联，等回话' } });
    // 「交了」的不能手工改回、不能驳回、不能作废
    const v0 = await view(req.id);
    expect((await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${req.id}/reset-sending`, { version: v0.version, reason: '试试' })).body.error.code).toBe('INVOICE_SENDING');
    expect((await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${req.id}/reject`, { version: v0.version, reason: '试试' })).body.error.code).toBe('INVOICE_SENDING');
    await sweepAt(90_000);
    expect((await view(req.id)).allinpay.status).toBe('ISSUE_ACCEPTED');
    fake.settle();
    await sweepAt(MIN + 1_000);
    expect(await view(req.id)).toMatchObject({ status: 'issued', issuedVia: 'allinpay' });
    expect(issueCalls(req.allinpay!.orderNo)).toHaveLength(1);
    expect(fake.all().filter((i) => i.orderNo === req.allinpay!.orderNo)).toHaveLength(1);
  });

  await step('请求没到通联：5 分钟查不到按原单号再交一次（只一次）；30 分钟还查不到改回申请中', async () => {
    fresh();
    const a = await pay();
    fake.issueScript.push('lost', 'ok');
    const ra = await ask(a.id, 3_300);
    await sweepAt(20_000);
    await sweepAt(90_000);
    expect((await view(ra.id)).allinpay.status).toBe('submitted');
    expect(issueCalls(ra.allinpay!.orderNo)).toHaveLength(1);
    await sweepAt(EINVOICE_RESEND_AFTER_MS);
    const calls = issueCalls(ra.allinpay!.orderNo);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.fields.amt).toBe(calls[0]!.fields.amt);
    expect((await view(ra.id)).allinpay.status).toBe('ISSUE_ACCEPTED');

    fresh();
    const b = await pay();
    fake.issueScript.push('lost', 'lost', 'ok');
    const rb = await ask(b.id, 4_400);
    await sweepAt(20_000);
    await sweepAt(EINVOICE_RESEND_AFTER_MS);
    expect(issueCalls(rb.allinpay!.orderNo)).toHaveLength(2);
    expect((await view(rb.id)).allinpay.status).toBe('resent');
    // 再交过一次以后只查不交
    for (let i = 0; i < 5; i += 1) await sweepAt(2 * MIN);
    expect(issueCalls(rb.allinpay!.orderNo)).toHaveLength(2);
    await sweepAt(EINVOICE_GIVE_UP_AFTER_MS);
    const gave = await view(rb.id);
    expect(gave).toMatchObject({ status: 'requested', issuedVia: null, allinpay: { status: 'none', label: '通联没收到' } });
    expect(gave.allinpay.error).toContain('30 分钟');
    const waiting = await ctx.sql`SELECT order_no FROM einvoice_followups WHERE request_id = ${rb.id} AND next_check_at IS NOT NULL`;
    expect(waiting).toEqual([{ orderNo: rb.allinpay!.orderNo }]);
    const stillDue = async () => {
      const [row] = await ctx.sql`SELECT next_check_at IS NOT NULL AS planned FROM einvoice_followups WHERE request_id = ${rb.id}`;
      return row!.planned;
    };
    await sweepAt(16 * MIN);
    expect(await stillDue()).toBe(true);
    await sweepAt(3 * 24 * H);
    expect(await stillDue()).toBe(false);
    expect(issueCalls(rb.allinpay!.orderNo)).toHaveLength(2);
    expect((await api(ctx.app, payer, 'GET', '/api/erp/sales-invoices?status=failed')).body.rows.map((r: { id: number }) => r.id)).toContain(rb.id);
    fake.issueScript.length = 0;
  });

  await step('超时后换号，旧号迟到开票只提醒财务，重复补查不重交、不改新票，冲红后撤下', async () => {
    fresh();
    const sale = await pay();
    fake.issueScript.push('lost-done');
    const req = await ask(sale.id, 4_500);
    await sweepAt(20_000);
    const old = fake.invoice(req.allinpay!.orderNo)!;
    // 模拟平台受理了但索引尚不可见，延后本机仿通联的可查询时间。
    old.createdAt += 40 * MIN;
    await sweepAt(EINVOICE_GIVE_UP_AFTER_MS);
    const gave = await view(req.id);
    expect(gave.allinpay.status).toBe('none');
    const again = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${req.id}/provider`, { version: gave.version });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const current = again.body.allinpay.orderNo as string;
    expect(current).not.toBe(old.orderNo);
    await sweepAt(20_000);
    fake.settle();
    await sweepAt(2 * MIN);
    const active = await view(req.id);
    expect(active).toMatchObject({ status: 'issued', allinpay: { orderNo: current } });
    const warnings = async () => {
      const response = await api(ctx.app, payer, 'GET', '/api/erp/einvoice/settings');
      return (response.body.lateIssues as { orderNo: string; requestNo: string }[]).filter((row) => row.orderNo === old.orderNo);
    };
    expect(await warnings()).toEqual([]);
    advance(16 * MIN);
    const now = new Date(Date.now() + ahead);
    const count = () => fake.calls.filter((c) => c.path.endsWith('/getRecordStatus') && c.fields.cusorderid === old.orderNo).length;
    const previous = count();
    await Promise.all([sweepEinvoice(deps(), now), sweepEinvoice(deps(), now)]);
    expect(count()).toBe(previous + 1);
    expect(await warnings()).toEqual([expect.objectContaining({ requestNo: active.requestNo, orderNo: old.orderNo })]);
    await sweepAt(H + MIN);
    expect(await warnings()).toHaveLength(1);
    expect(issueCalls(old.orderNo)).toHaveLength(1);
    expect(issueCalls(current)).toHaveLength(1);
    old.status = 'REVERSED';
    await sweepAt(H + MIN);
    expect(await warnings()).toEqual([]);
    expect(await view(req.id)).toMatchObject({ status: 'issued', version: active.version, allinpay: { orderNo: current } });
  });

  await step('原样重交：查不到再交的那一次照当时交的内容，中途改了开票设置也不变（Codex #881 P1）', async () => {
    fresh();
    const before = (await api(ctx.app, payer, 'GET', '/api/erp/einvoice/settings')).body.rules;
    const done = await pay();
    fake.issueScript.push('lost', 'ok');
    const req = await ask(done.id, 2_200);
    await sweepAt(20_000);
    expect(issueCalls(req.allinpay!.orderNo)).toHaveLength(1);
    // 会计中途改了开票内容
    const changed = await api(ctx.app, ctx.owner, 'PUT', '/api/erp/einvoice/settings', { service: { ...serviceItem, goodsName: '沐浴服务' }, remark: '改过的备注' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    await sweepAt(EINVOICE_RESEND_AFTER_MS);
    const calls = issueCalls(req.allinpay!.orderNo);
    expect(calls).toHaveLength(2);
    const business = (f: Record<string, string>) => ({ amt: f.amt, prodcode: f.prodcode, title: f.title, fapiaobilltype: f.fapiaobilltype, remark: f.remark });
    expect(business(calls[1]!.fields)).toEqual(business(calls[0]!.fields));
    expect(calls[1]!.fields.prodcode).not.toContain('沐浴服务');
    // 下一张按新设置交
    const other = await pay();
    const r2 = await ask(other.id, 1_200);
    await sweepAt(20_000);
    expect(issueCalls(r2.allinpay!.orderNo)[0]!.fields.prodcode).toContain('沐浴服务');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/erp/einvoice/settings', { service: before.service, remark: before.remark })).status).toBe(200);
  });

  await step('等交的时候结账单反结账：不交，写原因', async () => {
    fresh();
    const done = await pay();
    const req = await ask(done.id, 7_700);
    expect(req.allinpay!.status).toBe('queued');
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.id}/void`, { reason: '收款方式记错' })).status).toBe(200);
    await sweepAt(20_000);
    const v = await view(req.id);
    expect(v).toMatchObject({ status: 'requested', issuedVia: null });
    expect(v.allinpay.error).toContain('没交通联');
    expect(issueCalls(req.allinpay!.orderNo)).toHaveLength(0);
  });

  await step('冲红（作废通联开的）：通联冲好才记已作废，之后能重新申请；冲红失败撤回「冲红中」', async () => {
    fresh();
    const done = await pay();
    const inv = await issueThrough(done.id, 15_000);
    // 作废 = 交冲红：先是「冲红中」
    const r1 = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${inv.id}/void`, { version: inv.version, reason: '客人抬头写错' });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body).toMatchObject({ status: 'issued', allinpay: { reversing: true, status: 'REVERSE_ACCEPTED', label: '冲红中（通联已受理）', reverseReason: '客人抬头写错' } });
    expect(fake.invoice(inv.applyId)!.status).toBe('REVERSE_ACCEPTED');
    expect((await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${inv.id}/void`, { version: r1.body.version, reason: '再来' })).body.error.code).toBe('INVOICE_REVERSING');
    // 冲红中这张还算已开：这张结账单不能再申请
    expect(
      (await api(ctx.app, ctx.clerk, 'POST', '/api/invoice-requests', { clientKey: randomUUID(), sourceType: 'checkout', sourceId: done.id, amountCents: 100, titleType: 'personal', title: '王' }))
        .body.error.code,
    ).toBe('INVOICE_REQUEST_EXISTS');
    await sweepAt(MIN + 1_000);
    expect((await view(inv.id)).status).toBe('issued');
    fake.settle(inv.applyId);
    await sweepAt(MIN + 1_000);
    const voided = await view(inv.id);
    expect(voided).toMatchObject({ status: 'voided', voidReason: '客人抬头写错', voidedByName: '对账小钱', allinpay: { status: 'REVERSED', label: '通联已冲红' } });
    const again = await ask(done.id, 15_000, { title: '另一家科技有限公司' });
    expect(again.allinpay!.status).toBe('queued');

    // 冲红失败：撤回冲红中，写通联的原因，「失败」里看得到
    fresh();
    const d2 = await pay();
    const inv2 = await issueThrough(d2.id, 16_000);
    fake.reverseScript.push('fail-later');
    const r2 = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${inv2.id}/void`, { version: inv2.version, reason: '客人不要了' });
    expect(r2.body.allinpay.reversing).toBe(true);
    fake.settle(inv2.applyId);
    await sweepAt(MIN + 1_000);
    const back = await view(inv2.id);
    expect(back).toMatchObject({ status: 'issued', allinpay: { reversing: false, status: 'REVERSE_FAILED', label: '通联冲红失败' } });
    expect(back.allinpay.error).toContain('冲红失败');
    expect((await api(ctx.app, payer, 'GET', '/api/erp/sales-invoices?status=failed')).body.rows.map((r: { id: number }) => r.id)).toContain(inv2.id);

    // 通联当场不受理冲红：明确拒绝，这张还是已开
    fake.reverseScript.push('reject');
    const r3 = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${inv2.id}/void`, { version: back.version, reason: '再冲一次' });
    expect(r3.status).toBe(422);
    expect(r3.body.error.code).toBe('EINVOICE_REVERSE_FAILED');
    expect(await view(inv2.id)).toMatchObject({ status: 'issued', allinpay: { reversing: false } });
  });

  await step('小票上的通联码：打结账单时要一个码（同一个金额只要一次）；客人扫码开好，每分钟任务记进开票申请、存 PDF', async () => {
    fresh();
    const done = await pay();
    const p1 = (await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${done.id}`)).body;
    expect(p1.invoiceQr).toMatchObject({ provider: 'allinpay', invoiceableCents: TICKET });
    expect(p1.invoiceQr.url).toMatch(/^https:\/\/syb\.allinpay\.com\//);
    const p2 = (await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${done.id}`)).body;
    expect(p2.invoiceQr.url).toBe(p1.invoiceQr.url);
    const qrCalls = fake.calls.filter((c) => c.path === '/tlinvoice/generateInvoiceQR');
    expect(qrCalls).toHaveLength(1);
    expect(qrCalls[0]!.fields).toMatchObject({ amt: '499.00' });
    expect(qrCalls[0]!.fields.cusorderid).toMatch(/^YZQ\d{6}[0-9A-Z]{11}$/);
    const code = fake.all().find((i) => i.kind === 'qr' && i.orderNo === qrCalls[0]!.fields.cusorderid)!;
    // 客人还没扫：查了没动静
    await sweepAt(11 * MIN);
    expect(fake.calls.some((c) => c.path === '/tlinvoice/getRecordStatus' && c.fields.applyid === code.applyId)).toBe(true);
    fake.customerScan(code.applyId, { type: 'INDIVIDUAL', name: '李女士', email: 'li@example.com' });
    await sweepAt(11 * MIN);
    const list = (await api(ctx.app, payer, 'GET', `/api/erp/sales-invoices?status=issued&q=${done.checkoutNo}`)).body;
    const got = list.rows.find((r: { sourceId: number }) => r.sourceId === done.id);
    expect(got, JSON.stringify(list.rows)).toMatchObject({
      status: 'issued',
      issuedVia: 'allinpay',
      requestedVia: 'allinpay_qr',
      amountCents: TICKET,
      titleType: 'personal',
      title: '李女士',
      email: 'li@example.com',
      invoiceNo: code.invoiceNo,
      providerRef: code.applyId,
    });
    // PDF 下一轮下
    await sweepAt(MIN);
    expect((await view(got.id)).hasFile).toBe(true);
    // 开完了：再打结账单不再印码（前台登记了、交了的也一样，见下一步）
    const p3 = (await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${done.id}`)).body;
    expect(p3.invoiceQr).toBeNull();
    expect(fake.violations).toEqual([]);
  });

  await step('码快到期时客人开了：满 31 天先查最后一次再停，开好的照样记进来；没开的才记过期（Codex #881 P1）', async () => {
    fresh();
    const a = await pay();
    const b = await pay();
    for (const c of [a, b]) expect((await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${c.id}`)).body.invoiceQr).toMatchObject({ provider: 'allinpay' });
    const codes = fake.calls.filter((c) => c.path === '/tlinvoice/generateInvoiceQR').map((c) => fake.invoice(c.fields.cusorderid!)!);
    expect(codes).toHaveLength(2);
    // 30 天以后：查得越来越少，下一次在一天以后（过了 31 天）
    await sweepAt(30 * DAY);
    fake.customerScan(codes[0]!.applyId, { type: 'INDIVIDUAL', name: '王先生', email: 'wang@example.com' });
    await sweepAt(1.5 * DAY);
    const rows = await ctx.sql<{ providerRef: string; state: string; invoiceRequestId: number | null }[]>`
      SELECT provider_ref, state, invoice_request_id FROM einvoice_qr_codes WHERE provider_ref IN ${ctx.sql(codes.map((c) => c.applyId))}`;
    const of = (applyId: string) => rows.find((r) => r.providerRef === applyId)!;
    expect(of(codes[0]!.applyId)).toMatchObject({ state: 'issued' });
    expect(of(codes[0]!.applyId).invoiceRequestId).not.toBeNull();
    expect(of(codes[1]!.applyId)).toMatchObject({ state: 'expired', invoiceRequestId: null });
    expect(fake.calls.some((c) => c.path === '/tlinvoice/getRecordStatus' && c.fields.applyid === codes[1]!.applyId)).toBe(true);
  });

  await step('客人扫了码、前台又登记：前台登记不等通联；交之前先查码，客人开好了的那张前台登记自动驳回，不开第二张', async () => {
    fresh();
    const done = await pay();
    await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${done.id}`);
    const code = lastQr();
    fake.customerScan(code.applyId, { type: 'ORGANIZATION', name: '某某科技有限公司', taxpayer_id: '91440300MA5XXXXX1A' });
    const req = await ask(done.id, 9_900);
    // 登记这一步没调通联（只记「等交」）
    expect(req).toMatchObject({ status: 'requested', allinpay: { status: 'queued' } });
    expect(fake.calls.filter((c) => c.path !== '/tlinvoice/generateInvoiceQR')).toHaveLength(0);
    await sweepAt(20_000);
    const v = await view(req.id);
    expect(v).toMatchObject({ status: 'rejected', issuedVia: null });
    expect(v.rejectReason).toContain(code.invoiceNo);
    expect(fake.calls.filter((c) => c.path === '/tlinvoice/openInvoiceBasic')).toHaveLength(0);
    const list = (await api(ctx.app, payer, 'GET', `/api/erp/sales-invoices?status=issued&q=${done.checkoutNo}`)).body;
    expect(list.rows.find((r: { sourceId: number }) => r.sourceId === done.id)).toMatchObject({ requestedVia: 'allinpay_qr', titleType: 'company', taxNo: '91440300MA5XXXXX1A' });
  });

  await step('重复开票：前台交通联开好了、客人又扫码开了一张 → 标重复；财务冲红前台那张以后，客人那张记进来', async () => {
    fresh();
    const done = await pay();
    await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${done.id}`);
    const code = lastQr();
    const inv = await issueThrough(done.id, 5_500);
    // 前台那张开好了：再打结账单不印码
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${done.id}`)).body.invoiceQr).toBeNull();
    fake.customerScan(code.applyId, { type: 'INDIVIDUAL', name: '张先生' });
    await sweepAt(11 * MIN);
    const s1 = (await api(ctx.app, payer, 'GET', '/api/erp/einvoice/settings')).body;
    const dup = s1.duplicates.find((d: { checkoutId: number }) => d.checkoutId === done.id);
    expect(dup).toMatchObject({ checkoutNo: done.checkoutNo, invoiceNo: code.invoiceNo, issuedCents: TICKET, activeRequestNo: inv.requestNo });
    // 冲红前台那张
    const r = await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${inv.id}/void`, { version: inv.version, reason: '客人已扫码开票，重复' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    fake.settle(inv.applyId);
    await sweepAt(MIN + 1_000);
    expect((await view(inv.id)).status).toBe('voided');
    await sweepAt(31 * MIN);
    const s2 = (await api(ctx.app, payer, 'GET', '/api/erp/einvoice/settings')).body;
    expect(s2.duplicates.find((d: { checkoutId: number }) => d.checkoutId === done.id)).toBeUndefined();
    const list = (await api(ctx.app, payer, 'GET', `/api/erp/sales-invoices?status=issued&q=${done.checkoutNo}`)).body;
    expect(list.rows.find((x: { sourceId: number }) => x.sourceId === done.id)).toMatchObject({ requestedVia: 'allinpay_qr', title: '张先生', invoiceNo: code.invoiceNo });
  });

  await step('每分钟任务：一张一直查不成，不拖住后面的（R38）', async () => {
    fresh();
    const d1 = await pay();
    const r1 = await ask(d1.id, 1_100);
    const d2 = await pay();
    const r2 = await ask(d2.id, 1_200);
    await sweepAt(20_000);
    const a1 = fake.invoice(r1.allinpay!.orderNo)!.applyId;
    expect(r1.id).toBeLessThan(r2.id);
    fake.settle();
    // 编号小的那张一查就是 HTTP 500
    fake.failFor.add(a1);
    advance(MIN + 1_000);
    await expect(sweepEinvoice(deps(), new Date(Date.now() + ahead))).rejects.toThrow(/HTTP 500/);
    expect((await view(r1.id)).status).toBe('requested');
    expect(await view(r2.id)).toMatchObject({ status: 'issued', hasFile: true });
    // 查不成的往后挪了一分钟（排到队尾，不占住每轮的名额）
    const [due] = await ctx.sql<{ at: Date }[]>`SELECT provider_next_check_at AS at FROM invoice_requests WHERE id = ${r1.id}`;
    expect(new Date(due!.at).getTime()).toBeGreaterThan(Date.now() + ahead);
    fake.failFor.delete(a1);
    await sweepAt(MIN + 1_000);
    expect(await view(r1.id)).toMatchObject({ status: 'issued', hasFile: true });
  });

  await step('关掉通联开票：不交、不印码；已经交出去的照样查回', async () => {
    fresh();
    const d1 = await pay();
    const queued = await ask(d1.id, 2_200);
    const d2 = await pay();
    const sending = await ask(d2.id, 2_300);
    await sweepAt(20_000);
    expect((await view(sending.id)).allinpay.status).toBe('ISSUE_ACCEPTED');
    // queued 那张这轮也交了；再来一张排队的，然后关掉
    expect((await view(queued.id)).allinpay.status).toBe('ISSUE_ACCEPTED');
    const d3 = await pay();
    const late = await ask(d3.id, 2_400);
    expect(late.allinpay!.status).toBe('queued');
    const off = await api(ctx.app, ctx.owner, 'PUT', '/api/erp/einvoice/settings', { enabled: false });
    expect(off.body.active).toBe(false);
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${d3.id}`)).body;
    expect(p.invoiceQr?.provider ?? 'yuzu').toBe('yuzu');
    fake.settle();
    await sweepAt(MIN + 1_000);
    expect((await view(sending.id)).status).toBe('issued');
    const lateView = await view(late.id);
    expect(lateView).toMatchObject({ status: 'requested', issuedVia: null });
    expect(lateView.allinpay.error).toContain('关了');
    expect(issueCalls(late.allinpay!.orderNo)).toHaveLength(0);
    expect((await api(ctx.app, payer, 'POST', `/api/erp/sales-invoices/${late.id}/provider`, { version: lateView.version })).body.error.code).toBe('EINVOICE_OFF');
    expect(fake.violations).toEqual([]);
  });
});

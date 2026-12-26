// 退储值审批从头走到尾（docs/WALLET_LOTS.md 第 6 节）：收银员、财务、店主三个账号，只走页面用的真接口。
//   ① 现金：打开退储值 → 要审批 → 提交 → 财务核对 → 店主批准 → 收银员办理，从自己的钱箱退；
//   ② 微信付了超过 365 天：不能原路退 → 批准后待打款 → 财务传凭证、填流水号；
//   ③ 开过发票：先提示红冲 → 申请 → 店主写原因放行 → 办理以后这张票标「要红冲」。
// 每个账号登录后的权限都打得开申请页（门店外壳按侧栏入口的权限拦地址）；走完账目自检全过、没有锁着的余额。
// 浏览器用例不启用新规则（启用后不能改回，会影响同一个演示库里别的用例），整条流程由这里拦。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { LotRefundPreview } from '../src/shared/lot-refunds';
import type { RefundRequestAction, RefundRequestList, RefundRequestView } from '../src/shared/refund-requests';
import type { SessionInfo } from '../src/shared/types';
import { storePageDenied } from '../src/client/components/storeNav';
import { createStaff } from '../src/server/modules/staff';
import { recharge } from '../src/server/modules/wallet';
import { consistencyChecks } from '../src/server/ops/consistency';
import { api, balanceOf, createMember, login, PASSWORD, setup, type TestContext } from './helpers';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PAGE = '/crm/refund-requests';
let ctx: TestContext;
let finance: string;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'caiwu', displayName: '测试财务', role: 'backoffice', duties: ['payable'], password: PASSWORD, mustChangePassword: false });
  finance = await login(ctx.app, 'caiwu');
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('wallet_lots_from', '"2020-01-01"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
});
afterAll(async () => ctx.close());

const ok = async <T>(cookie: string, method: 'GET' | 'POST', url: string, body?: unknown): Promise<T> => {
  const r = await api<T>(ctx.app, cookie, method, url, body);
  expect(r.status, `${method} ${url} ${JSON.stringify(r.body)}`).toBeLessThan(300);
  return r.body;
};
/** 充一笔；daysAgo 天前付的 */
const paid = async (name: string, method: 'cash' | 'wechat', amount: number, daysAgo = 0) => {
  const m = await createMember(ctx, name);
  const r = await recharge(
    { sql: ctx.sql, config: ctx.config },
    { idempotencyKey: randomUUID(), memberId: m.id, planId: null, paidAmount: amount, bonusAmount: 0, bonusMode: 'custom', paymentMethod: method, paymentConfirmed: true },
    { actor: { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false }, at: new Date(Date.now() - daysAgo * 86_400_000) },
  );
  if (r.type !== 'recharge') throw new Error('unexpected');
  return { memberId: m.id, rechargeId: r.recharge.id };
};
/** 收银员打开退储值，照页面看到的提交申请 */
const request = async (memberId: number, needs: string[], extra: Record<string, unknown> = {}) => {
  const p = await ok<Extract<LotRefundPreview, { enabled: true }>>(ctx.clerk, 'GET', `/api/members/${memberId}/lot-refund-plan?mode=latest&reasonName=${encodeURIComponent('搬家')}`);
  expect(p.needs.map((n) => n.kind)).toEqual(needs);
  const r = await ok<{ request: RefundRequestView }>(ctx.clerk, 'POST', `/api/members/${memberId}/refund-requests`, {
    clientKey: randomUUID(),
    mode: p.plan.mode,
    reasonName: p.plan.reasonName,
    expectedOut: p.plan.out,
    ...extra,
  });
  return r.request.id;
};
/** 这个账号打得开申请页，「等我处理」里有这张、能做这一步 */
const turnOf = async (cookie: string, id: number, action: RefundRequestAction): Promise<RefundRequestView> => {
  const me = await ok<SessionInfo>(cookie, 'GET', '/api/auth/me');
  expect(
    storePageDenied(PAGE, (p) => me.permissions.includes(p), me.staff),
    `${me.staff.displayName}打不开申请页`,
  ).toBe(false);
  const { todo } = await ok<RefundRequestList>(cookie, 'GET', '/api/refund-requests');
  const r = todo.find((x) => x.id === id);
  expect(r?.actions, `${me.staff.displayName}的「等我处理」`).toContain(action);
  return r!;
};
const decide = async (cookie: string, id: number, action: 'review' | 'approve', note = '') => {
  await turnOf(cookie, id, action);
  await ok(cookie, 'POST', `/api/refund-requests/${id}/decide`, { clientKey: randomUUID(), action, note });
};
const complete = async (id: number) => {
  const r = await turnOf(ctx.clerk, id, 'complete');
  const lines = r.plan.lines.map((l) => ({ source: l.source, id: l.id, method: l.method, amount: l.amount, ref: l.method === 'cash' ? '' : `REF-${l.id}` }));
  return (await ok<{ request: RefundRequestView }>(ctx.clerk, 'POST', `/api/refund-requests/${id}/complete`, { clientKey: randomUUID(), lines })).request;
};
const assertSound = async () => {
  for (const c of await consistencyChecks(ctx.sql, ctx.config.timezone)) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  expect(await ctx.sql`SELECT 1 FROM wallet_lots WHERE hold_request_id IS NOT NULL`).toHaveLength(0);
};

test('现金：提交 → 核对 → 批准 → 收银员办理', async () => {
  const m = await paid('现金真流程', 'cash', 600_000);
  const id = await request(m.memberId, ['amount']);
  await decide(finance, id, 'review');
  await decide(ctx.owner, id, 'approve');
  expect(await complete(id)).toMatchObject({ status: 'done', amount: 600_000 });
  expect(await balanceOf(ctx, m.memberId)).toEqual({ principal: 0, bonus: 0 });
  await assertSound();
});

test('微信付了超过 365 天：提交 → 核对 → 批准 → 财务打款、传凭证', async () => {
  const m = await paid('转账真流程', 'wechat', 200_000, 400);
  const id = await request(m.memberId, ['route'], { payerName: '张三', payeeName: '张三', payeeBank: '招商银行深圳分行', payeeAccount: '6222020200001234' });
  await decide(finance, id, 'review');
  await decide(ctx.owner, id, 'approve');
  await turnOf(finance, id, 'pay');
  const voucher = await ok<{ id: number }>(finance, 'POST', '/api/oa/attachments', { clientKey: randomUUID(), fileName: '凭证.png', mime: 'image/png', data: PNG });
  const done = await ok<{ request: RefundRequestView }>(finance, 'POST', `/api/refund-requests/${id}/pay`, { clientKey: randomUUID(), bankRef: 'BKFLOW0001', attachmentIds: [voucher.id] });
  expect(done.request).toMatchObject({ status: 'done', bankRef: 'BKFLOW0001', vouchers: [{ id: voucher.id }] });
  expect(await balanceOf(ctx, m.memberId)).toEqual({ principal: 0, bonus: 0 });
  await assertSound();
});

test('开过发票：申请 → 店主写原因放行 → 办理，这张票之后标「要红冲」', async () => {
  const m = await paid('发票真流程', 'cash', 100_000);
  const ask = await ok<{ request: { id: number } }>(ctx.clerk, 'POST', '/api/invoice-requests', {
    clientKey: randomUUID(),
    sourceType: 'recharge',
    sourceId: m.rechargeId,
    amountCents: 100_000,
    titleType: 'personal',
    title: '王先生',
  });
  const { today } = await ok<SessionInfo>(ctx.owner, 'GET', '/api/auth/me');
  await ok(ctx.owner, 'POST', `/api/erp/sales-invoices/${ask.request.id}/issue`, { version: 1, invoiceNo: '24440000000000000009', invoiceDate: today });
  const red = async () => (await ok<{ rows: { id: number }[] }>(ctx.owner, 'GET', '/api/erp/sales-invoices?status=red')).rows.some((r) => r.id === ask.request.id);
  expect(await red()).toBe(false);
  const id = await request(m.memberId, ['invoice']);
  await decide(finance, id, 'review');
  await decide(ctx.owner, id, 'approve', '客人急用，本周红冲');
  expect((await complete(id)).status).toBe('done');
  expect(await red()).toBe(true);
  await assertSound();
});

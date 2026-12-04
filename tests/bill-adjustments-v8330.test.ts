// 8.3.30 收银台「整单调整」（I17，docs/CASHIER_V8326.md 第 13 节）：
//   · 整单打折、减免记成一条，记的时候核销经理的当场授权（手牌、金额要一致），同一张手牌同时只有一条有效的；
//   · 结账时带 adjustmentId 记一笔「优惠」（不再要授权），调整记上结账单；没带、带错、手牌不一致的都拒；
//   · 结账前本人（或有更正权限的人）能撤销，要写原因；别人不行；撤销了、结过账的不能再撤；
//   · 操作记录里有记、撤销，单项打折与整单调整带「能不能撤」；操作编号能查回、确认作废后原请求不生效。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { VisitDetail } from '../src/shared/frontdesk';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;
let itemId = 0;
let clerk2: string;

const enter = async () => {
  tagNo += 1;
  const tagCode = `J${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = r.body.visits[0].id as number;
  const p = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 10000 });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return id;
};
const preview = async (ids: number[]) => (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;
const grant = async (visitIds: number[], amount: number, reason: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', {
    purpose: 'checkout_discount',
    scope: { visitIds, amount, reason },
    mode: 'password',
    username: 'duty',
    password: PASSWORD,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.grantId as string;
};
const adjust = async (visitIds: number[], body: Record<string, unknown>, who = ctx.clerk, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, who, 'POST', '/api/frontdesk/bill-adjustments', { clientKey: key, visitIds, ...body });
const revoke = (id: number, reason: string, who = ctx.clerk, key = randomUUID()) => api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/bill-adjustments/${id}/revoke`, { clientKey: key, reason });
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const checkout = (ids: number[], total: number, payments: Record<string, unknown>[]) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: ids, expectedTotal: total, payments });
const checks = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '张经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'clerk2', displayName: '收银二', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  clerk2 = await login(ctx.app, 'clerk2');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'J', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '调整果盘', category: '饮品', price: 10000 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '调整果盘').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx?.close());
beforeEach(() => resetLoginThrottle());

describe('整单调整', () => {
  it('打折：授权核销、同一张只有一条有效；结账带它记一笔优惠，不再要授权；调整记上结账单', async () => {
    const a = await enter();
    const b = await enter();
    const ids = [a, b];
    const p0 = await preview(ids);
    const base = p0.totalAmount - (p0.lineDiscountAmount ?? 0);
    expect(base).toBeGreaterThan(0);
    const amount = base - Math.round((base * 9000) / 10000);
    // 没授权、授权金额对不上：拒
    expect((await adjust(ids, { kind: 'bill_discount', rateBp: 9000, base, amount, grantId: randomUUID() })).status).toBe(422);
    const wrong = await grant(ids, amount + 1, '老客');
    expect(code(await adjust(ids, { kind: 'bill_discount', rateBp: 9000, base, amount, grantId: wrong }))).toBe('GRANT_SCOPE');
    // 折扣与金额对不上
    expect(code(await adjust(ids, { kind: 'bill_discount', rateBp: 8000, base, amount, grantId: await grant(ids, amount, '老客') }))).toBe('ADJUSTMENT_RATE');
    const g = await grant(ids, amount, '整单 9 折 · 老客');
    const key = randomUUID();
    const r = await adjust(ids, { kind: 'bill_discount', rateBp: 9000, base, amount, grantId: g }, ctx.clerk, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 同一编号重提只记一次
    expect((await adjust(ids, { kind: 'bill_discount', rateBp: 9000, base, amount, grantId: g }, ctx.clerk, key)).status).toBe(200);
    const p1 = await preview(ids);
    expect(p1.billAdjustments).toHaveLength(1);
    const adj = p1.billAdjustments![0]!;
    expect(adj).toMatchObject({ visitIds: [a, b].sort((x, y) => x - y), kind: 'bill_discount', rateBp: 9000, amount, reason: '整单 9 折 · 老客', approverName: '张经理' });
    // 授权只能用一次；同一张手牌再记一条：拒
    const g2 = await grant([b], 100, '抹零');
    expect(code(await adjust([b], { kind: 'bill_waiver', base: 10000, amount: 100, grantId: g2 }))).toBe('ADJUSTMENT_EXISTS');
    // 操作记录：两张都看得到这一条，带能撤
    const hist = (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${b}`)).body.history;
    expect(hist.find((h) => h.kind === 'adjust')).toMatchObject({ undo: { target: 'bill_adjustment', id: adj.id, revocable: true } });

    // 结账：没把它算进来的拒；只结其中一张的拒；带上它的照常，不要授权
    const total = p1.totalAmount;
    expect(code(await checkout(ids, total, [{ method: 'cash', amount: total }]))).toBe('ADJUSTMENT_PENDING');
    const pa = await preview([a]);
    expect(
      code(
        await checkout([a], pa.totalAmount, [
          { method: 'discount', amount, adjustmentId: adj.id },
          { method: 'cash', amount: pa.totalAmount - amount },
        ]),
      ),
    ).toBe('ADJUSTMENT_SCOPE');
    expect(
      code(
        await checkout(ids, total, [
          { method: 'discount', amount: amount - 1, adjustmentId: adj.id },
          { method: 'cash', amount: total - amount + 1 },
        ]),
      ),
    ).toBe('ADJUSTMENT_SCOPE');
    const done = await checkout(ids, total, [
      { method: 'discount', amount, adjustmentId: adj.id },
      { method: 'cash', amount: total - amount },
    ]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const [row] = await ctx.sql<{ status: string; checkoutId: number }[]>`SELECT status, checkout_id FROM visit_bill_adjustments WHERE id = ${adj.id}`;
    expect(row).toMatchObject({ status: 'applied', checkoutId: done.body.id });
    const [pay] = await ctx.sql<{ amount: number; ref: string; grantId: string }[]>`
      SELECT amount, ref, grant_id FROM checkout_payments WHERE checkout_id = ${done.body.id} AND method = 'discount'`;
    expect(pay).toMatchObject({ amount, ref: '整单 9 折 · 老客', grantId: g });
    // 结过账的不能撤；操作记录里灰掉
    expect(code(await revoke(adj.id, '客人反悔'))).toBe('ADJUSTMENT_CLOSED');
    const after = (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${a}`)).body.history.find((h) => h.kind === 'adjust');
    expect(after!.undo).toMatchObject({ revocable: false });
    // 改不了、删不了
    await expect(ctx.sql`UPDATE visit_bill_adjustments SET amount_cents = 1 WHERE id = ${adj.id}`).rejects.toThrow(/内容不能改/);
    await expect(ctx.sql`DELETE FROM visit_bill_adjustments WHERE id = ${adj.id}`).rejects.toThrow(/不能删除/);
    await checks();
  });

  it('减免：本人或值班经理能撤销（要原因），别的收银员不行；撤了以后能重记；能查回、确认作废', async () => {
    const a = await enter();
    const g = await grant([a], 500, '服务补偿');
    const key = randomUUID();
    expect((await adjust([a], { kind: 'bill_waiver', base: 10000, amount: 500, grantId: g }, ctx.clerk, key)).status).toBe(200);
    const look = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=bill_adjustment`);
    expect(look.body).toMatchObject({ found: true, type: 'bill_adjustment', visit: { id: a } });
    const id = (await preview([a])).billAdjustments![0]!.id;
    expect((await revoke(id, '客人不要了', clerk2)).status).toBe(403);
    expect((await revoke(id, '不')).status).toBe(400);
    const r = await revoke(id, '客人不要了');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.history.some((h) => h.kind === 'adjust' && h.text.startsWith('撤销整单减免'))).toBe(true);
    expect(code(await revoke(id, '再撤一次'))).toBe('ADJUSTMENT_CLOSED');
    expect((await preview([a])).billAdjustments).toEqual([]);
    // 撤了以后能重记（新授权）；值班经理能撤别人记的
    expect((await adjust([a], { kind: 'bill_waiver', base: 10000, amount: 300, grantId: await grant([a], 300, '抹零') })).status).toBe(200);
    const id2 = (await preview([a])).billAdjustments![0]!.id;
    const duty = await login(ctx.app, 'duty');
    expect((await revoke(id2, '经理撤掉', duty)).status).toBe(200);
    // 确认作废过的编号：原请求再到不生效
    const fenced = randomUUID();
    const f = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/ops/${fenced}/abandon`, { type: 'bill_adjustment' });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    const late = await adjust([a], { kind: 'bill_waiver', base: 10000, amount: 200, grantId: await grant([a], 200, '抹零') }, ctx.clerk, fenced);
    expect(code(late)).toBe('OP_ABANDONED');
    expect((await preview([a])).billAdjustments).toEqual([]);
    await checks();
  });

  it('单项打折在操作记录里带「能撤」', async () => {
    const a = await enter();
    const v = (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${a}`)).body;
    const lineId = v.lines[0]!.id;
    const d = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${lineId}/discount`, { clientKey: randomUUID(), rate: 95, reason: '老客' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.history.find((h) => h.kind === 'discount')).toMatchObject({ undo: { target: 'line_discount', id: lineId, revocable: true } });
  });
});

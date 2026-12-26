// QY1（店主 2026-12-14「做成可配，默认经理 ¥200 / 店总 ¥1,000」，docs/PENDING_DECISIONS.md QY1）：
//   · 整单「减免 / 免单 / 整单打折」（checkout_discount 授权，收款时的优惠与结账前记的整单调整）与单项赠送（打到 0 元）都按单笔金额分档；
//   · 前台收银不能直接赠送，值班经理单笔 ¥200 以内、店总（部门负责人）¥1,000 以内、再往上只有店主；超过的请额度够的人当场授权，授权人那一档也要够；
//   · 后台「收银台规则」改了以后立即生效（没核销的授权、记好没结的整单调整按新的核对）；两家店各按各的；反结账以后重新结账照样核对。
// 金额全用整数分。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FrontdeskRules, VisitDetail } from '../src/shared/frontdesk';
import { compLimitOf, DEFAULT_COMP_LIMITS, DEFAULT_LINE_DISCOUNT_FLOORS, lineDiscountAllowed, withinCompLimit } from '../src/shared/line-discount';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';
import { checkinTag, seqTag, checkoutPreview, frontdeskChecksOk, addItem } from './desk-kit';

let ctx: TestContext;
let tagNo = 0;
let duty = '';
let lead = '';
const items: Record<number, number> = {};

const enter = async (price: number) => {
  const { id } = await checkinTag(ctx, seqTag('Q', ++tagNo));
  const p = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, {
    clientKey: randomUUID(),
    lines: [{ itemId: items[price], quantity: 1 }],
    expectedTotal: price,
  });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return { id, lineId: p.body.lines.filter((l) => l.status === 'active').at(-1)!.id };
};
const comp = (who: string, lineId: number, grantId?: string) =>
  api<VisitDetail>(ctx.app, who, 'POST', `/api/frontdesk/lines/${lineId}/discount`, { clientKey: randomUUID(), finalAmount: 0, reason: '老客赠送', ...(grantId ? { grantId } : {}) });
const lineGrant = (who: string, approver: string, lineId: number) =>
  api(ctx.app, who, 'POST', '/api/auth/authorize', { username: approver, password: PASSWORD, purpose: 'line_discount', scope: { lineId, finalAmount: 0, reason: '老客赠送' } });
const discountGrant = (approver: string, visitIds: number[], amount: number) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: approver, password: PASSWORD, purpose: 'checkout_discount', scope: { visitIds, amount, reason: '老客减免' } });
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
const checkout = async (ids: number[], discount: Record<string, unknown>) => {
  const total = (await preview(ids)).totalAmount;
  const amount = discount.amount as number;
  return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: total,
    payments: [{ method: 'discount', ...discount }, ...(total > amount ? [{ method: 'cash', amount: total - amount }] : [])],
  });
};
const setLimits = async (compLimits: { duty: number; lead: number }) => {
  const r = await api<FrontdeskRules>(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { compLimits });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const checks = () => frontdeskChecksOk(ctx);

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  await createStaff(ctx.sql, { username: 'qduty', displayName: '值班甲', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'qlead', displayName: '店总乙', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'qduty');
  lead = await login(ctx.app, 'qlead');
  // 刚好等于、刚好超过两档限额的四样（分）
  for (const price of [15000, 20000, 20001, 100000, 100001]) {
    const name = `赠送测试${price}`;
    items[price] = await addItem(ctx, { name, category: '保健', price });
  }
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx?.close());
beforeEach(() => resetLoginThrottle());

describe('限额的档（共用规则）', () => {
  it('默认值班经理 ¥200、店总 ¥1,000；收银员 0、店主不限；等于限额能批、多 1 分不行', () => {
    expect(DEFAULT_COMP_LIMITS).toEqual({ duty: 20000, lead: 100000 });
    expect([compLimitOf('cashier', undefined), compLimitOf('duty', undefined), compLimitOf('lead', undefined), compLimitOf('owner', undefined)]).toEqual([0, 20000, 100000, null]);
    expect(withinCompLimit('duty', DEFAULT_COMP_LIMITS, 20000)).toBe(true);
    expect(withinCompLimit('duty', DEFAULT_COMP_LIMITS, 20001)).toBe(false);
    expect(withinCompLimit('lead', DEFAULT_COMP_LIMITS, 100000)).toBe(true);
    expect(withinCompLimit('lead', DEFAULT_COMP_LIMITS, 100001)).toBe(false);
    expect(withinCompLimit('owner', DEFAULT_COMP_LIMITS, 999_999_999)).toBe(true);
    expect(withinCompLimit('cashier', DEFAULT_COMP_LIMITS, 1)).toBe(false);
    // 打到 0 元按限额，不看下限（值班经理下限七折，¥200 以内能赠送）；打折照旧按下限
    expect(lineDiscountAllowed('duty', DEFAULT_LINE_DISCOUNT_FLOORS, DEFAULT_COMP_LIMITS, 20000, 0)).toBe(true);
    expect(lineDiscountAllowed('duty', DEFAULT_LINE_DISCOUNT_FLOORS, DEFAULT_COMP_LIMITS, 20001, 0)).toBe(false);
    expect(lineDiscountAllowed('duty', DEFAULT_LINE_DISCOUNT_FLOORS, DEFAULT_COMP_LIMITS, 20001, 14001)).toBe(true);
    expect(lineDiscountAllowed('duty', DEFAULT_LINE_DISCOUNT_FLOORS, DEFAULT_COMP_LIMITS, 20001, 14000)).toBe(false);
    // 店主下限即使后台改成不能免单，赠送也不限
    expect(lineDiscountAllowed('owner', { ...DEFAULT_LINE_DISCOUNT_FLOORS, owner: 50 }, DEFAULT_COMP_LIMITS, 999_999, 0)).toBe(true);
  });

  it('后台默认值；改的时候值班经理不能比店总高、不能为负；店员不能改', async () => {
    expect((await api<FrontdeskRules>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/rules')).body.compLimits).toEqual({ duty: 20000, lead: 100000 });
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { compLimits: { duty: 100001, lead: 100000 } })).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { compLimits: { duty: -1, lead: 100000 } })).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { compLimits: { duty: 100.5, lead: 100000 } })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/frontdesk/rules', { compLimits: { duty: 0, lead: 0 } })).status).toBe(403);
    expect((await api<FrontdeskRules>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/rules')).body.compLimits).toEqual({ duty: 20000, lead: 100000 });
  });
});

describe('单项赠送（打到 0 元）', () => {
  it('收银员不能直接赠送；值班经理 ¥200 以内直接送、多 1 分要授权，授权人值班经理不够、店总够', async () => {
    const a = await enter(20000);
    const r0 = await comp(ctx.clerk, a.lineId);
    expect(code(r0)).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    expect(JSON.stringify(r0.body)).toContain('不能批赠送、减免');
    expect((await comp(duty, a.lineId)).status).toBe(200);

    const b = await enter(20001);
    expect(code(await comp(duty, b.lineId))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    // 值班经理自己（同一档）授权不了
    const self = await lineGrant(duty, 'qduty', b.lineId);
    expect(self.status).toBe(403);
    expect(code(self)).toBe('AUTH_NOT_ALLOWED');
    const g = await lineGrant(duty, 'qlead', b.lineId);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const done = await comp(duty, b.lineId, g.body.grantId);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const row = (
      await ctx.sql<{ finalAmount: number; tier: string; approvedBy: number | null }[]>`
      SELECT final_amount, tier, approved_by FROM bill_line_discounts WHERE line_id = ${b.lineId} AND status = 'active'`
    )[0]!;
    expect(Number(row.finalAmount)).toBe(0);
    expect(row.tier).toBe('duty');
    expect(row.approvedBy).not.toBeNull();
    // 收银员赠送 ¥150 要授权（不再「自己那一档够」）：值班经理授权就够
    const c = await enter(15000);
    const gc = await lineGrant(ctx.clerk, 'qduty', c.lineId);
    expect(gc.status, JSON.stringify(gc.body)).toBe(200);
    expect((await comp(ctx.clerk, c.lineId, gc.body.grantId)).status).toBe(200);
  });

  it('店总 ¥1,000 以内直接送、多 1 分请店主；打折照旧按下限', async () => {
    const a = await enter(100000);
    expect((await comp(lead, a.lineId)).status).toBe(200);
    const b = await enter(100001);
    expect(code(await comp(lead, b.lineId))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    expect(code(await lineGrant(lead, 'qlead', b.lineId))).toBe('AUTH_NOT_ALLOWED');
    const g = await lineGrant(lead, 'owner', b.lineId);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect((await comp(lead, b.lineId, g.body.grantId)).status).toBe(200);
    // 自己额度够的不用授权
    const n = await enter(20000);
    expect(code(await lineGrant(duty, 'qlead', n.lineId))).toBe('GRANT_NOT_NEEDED');
    // 值班经理七折照旧直接打，六九折照旧要授权
    const d = await enter(20001);
    expect((await api(ctx.app, duty, 'POST', `/api/frontdesk/lines/${d.lineId}/discount`, { clientKey: randomUUID(), rate: 70 })).status).toBe(200);
    const e = await enter(20001);
    expect(code(await api(ctx.app, duty, 'POST', `/api/frontdesk/lines/${e.lineId}/discount`, { clientKey: randomUUID(), rate: 69 }))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
  });
});

describe('整单减免 / 免单', () => {
  it('授权人值班经理 ¥200 以内、店总 ¥1,000 以内，再往上只有店主；收款时的优惠与整单调整一样', async () => {
    const v = await enter(100001);
    expect((await discountGrant('qduty', [v.id], 20000)).status).toBe(200);
    const over = await discountGrant('qduty', [v.id], 20001);
    expect(over.status).toBe(403);
    expect(code(over)).toBe('COMP_LIMIT_EXCEEDED');
    expect((await discountGrant('qlead', [v.id], 100000)).status).toBe(200);
    expect(code(await discountGrant('qlead', [v.id], 100001))).toBe('COMP_LIMIT_EXCEEDED');
    // 整单免单 ¥1,000.01：店主授权
    const free = await discountGrant('owner', [v.id], 100001);
    expect(free.status, JSON.stringify(free.body)).toBe(200);
    const done = await checkout([v.id], { amount: 100001, grantId: free.body.grantId });
    expect(done.status, JSON.stringify(done.body)).toBe(200);

    // 整单调整（结账前记的减免）：店总授权 ¥200.01 能记，值班经理授权不了
    const w = await enter(100000);
    expect(code(await discountGrant('qduty', [w.id], 20001))).toBe('COMP_LIMIT_EXCEEDED');
    const g = await discountGrant('qlead', [w.id], 20001);
    const adj = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/bill-adjustments', {
      clientKey: randomUUID(),
      visitIds: [w.id],
      kind: 'bill_waiver',
      base: 100000,
      amount: 20001,
      grantId: g.body.grantId,
    });
    expect(adj.status, JSON.stringify(adj.body)).toBe(200);
    const adjId = (await preview([w.id])).billAdjustments![0]!.id;
    expect((await checkout([w.id], { amount: 20001, adjustmentId: adjId })).status).toBe(200);
    await checks();
  });

  it('改限额立即生效：没核销的授权、记好没结的整单调整按新的核对；改回去照常', async () => {
    const v = await enter(20000);
    const g = await discountGrant('qduty', [v.id], 15000);
    expect(g.status).toBe(200);
    const w = await enter(20000);
    const ga = await discountGrant('qduty', [w.id], 15000);
    const adj = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/bill-adjustments', {
      clientKey: randomUUID(),
      visitIds: [w.id],
      kind: 'bill_waiver',
      base: 20000,
      amount: 15000,
      grantId: ga.body.grantId,
    });
    expect(adj.status, JSON.stringify(adj.body)).toBe(200);
    const adjId = (await preview([w.id])).billAdjustments![0]!.id;

    await setLimits({ duty: 10000, lead: 100000 });
    try {
      expect(code(await checkout([v.id], { amount: 15000, grantId: g.body.grantId }))).toBe('COMP_LIMIT_EXCEEDED');
      expect(code(await discountGrant('qduty', [v.id], 15000))).toBe('COMP_LIMIT_EXCEEDED');
      expect((await discountGrant('qduty', [v.id], 10000)).status).toBe(200);
      expect(code(await checkout([w.id], { amount: 15000, adjustmentId: adjId }))).toBe('COMP_LIMIT_EXCEEDED');
      // 单项赠送也按新的：¥150 值班经理不能直接送了
      const x = await enter(15000);
      expect(code(await comp(duty, x.lineId))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    } finally {
      await setLimits({ duty: 20000, lead: 100000 });
    }
    // 改回去以后，原来那张授权（没核销、还在有效期）照常能用
    const ok = await checkout([v.id], { amount: 15000, grantId: g.body.grantId });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await checkout([w.id], { amount: 15000, adjustmentId: adjId })).status).toBe(200);
    await checks();
  });

  it('反结账以后重新结账：优惠照样按限额核对', async () => {
    const v = await enter(100000);
    const g = await discountGrant('qduty', [v.id], 20000);
    const done = await checkout([v.id], { amount: 20000, grantId: g.body.grantId });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const back = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.body.id}/void`, { reason: '收错方式' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    // 重新结：减 ¥300 值班经理授权不了，店总可以
    expect(code(await discountGrant('qduty', [v.id], 30000))).toBe('COMP_LIMIT_EXCEEDED');
    const g2 = await discountGrant('qlead', [v.id], 30000);
    expect(g2.status).toBe(200);
    expect((await checkout([v.id], { amount: 30000, grantId: g2.body.grantId })).status).toBe(200);
    await checks();
  });
});

describe('两家店', () => {
  it('分店改自己的限额，不影响本店；本店照默认', async () => {
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: 'QY1 主体' });
    const ft = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'QY', name: 'QY1 分店', entityId: entity.body.id })).body.id as number;
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: ft })).status).toBe(200);
    try {
      expect((await setLimits({ duty: 0, lead: 50000 })).compLimits).toEqual({ duty: 0, lead: 50000 });
      expect((await api<FrontdeskRules>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.compLimits).toEqual({ duty: 0, lead: 50000 });
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
    }
    expect((await api<FrontdeskRules>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.compLimits).toEqual({ duty: 20000, lead: 100000 });
    const v = await enter(20000);
    expect((await discountGrant('qduty', [v.id], 20000)).status).toBe(200);
    const a = await enter(20000);
    expect((await comp(duty, a.lineId)).status).toBe(200);
  });
});

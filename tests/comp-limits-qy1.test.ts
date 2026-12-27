// QY1 升级至 2026-12-27 WCP 四层级双封顶（docs/CASHIER_DISCOUNT_WCP.md，docs/PENDING_DECISIONS.md WCP-D1–WCP-D5）：
//   · 整单「减免 / 免单 / 整单打折」、单项打折/赠送、门票打折/赠送全部并入每单人工优惠统一池，按 WCP 四层级（员工 / 部门负责人 / 总经办成员 / 总裁）
//     「最低折扣比例 + 可选单笔最高金额」双封顶（两者取较低者）；
//   · 默认值：员工 100%（不可自批）/ 部门负责人 90% / 总经办成员 80% / 总裁 0%（可免单），金额默认留空不封顶；
//   · 后台「收银台规则」改了以后立即生效（没核销的授权、记好没结的整单调整按新的核对）；两家店各按各的；反结账以后重新结账照样核对。
// 金额全用整数分。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FrontdeskRules, VisitDetail } from '../src/shared/frontdesk';
import { DEFAULT_WCP_DISCOUNT_POLICY, maxManualDiscountCents, validateDiscountPolicy, withinTierCap, type WcpDiscountPolicy } from '../src/shared/line-discount';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';
import { checkinTag, seqTag, checkoutPreview, frontdeskChecksOk, addItem } from './desk-kit';

let ctx: TestContext;
let tagNo = 0;
let duty = '';
let lead = '';
const items: Record<number, number> = {};

const CAP_POLICY: WcpDiscountPolicy = {
  staff: { floorPct: 100, maxAmountCents: null },
  dept_lead: { floorPct: 0, maxAmountCents: 20000 },
  gmo: { floorPct: 0, maxAmountCents: 100000 },
  president: { floorPct: 0, maxAmountCents: null },
};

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
const setPolicy = async (discountPolicy: WcpDiscountPolicy) => {
  const r = await api<FrontdeskRules>(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { discountPolicy });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const checks = () => frontdeskChecksOk(ctx);

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  await createStaff(ctx.sql, { username: 'qduty', displayName: '部门负责人甲', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'qlead', displayName: '总经办乙', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'qduty');
  lead = await login(ctx.app, 'qlead');
  for (const price of [15000, 20000, 20001, 100000, 100001]) {
    items[price] = await addItem(ctx, { name: `赠送测试${price}`, category: '保健', price });
  }
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx?.close());
beforeEach(() => resetLoginThrottle());

describe('WCP 四层级双封顶（共用规则与后台校验）', () => {
  it('默认 100/90/80/0 且金额不封顶；设单笔金额上限后比例与金额取较低者，多 1 分不行', () => {
    expect(DEFAULT_WCP_DISCOUNT_POLICY).toEqual({
      staff: { floorPct: 100, maxAmountCents: null },
      dept_lead: { floorPct: 90, maxAmountCents: null },
      gmo: { floorPct: 80, maxAmountCents: null },
      president: { floorPct: 0, maxAmountCents: null },
    });
    const dual: WcpDiscountPolicy = {
      staff: { floorPct: 100, maxAmountCents: null },
      dept_lead: { floorPct: 90, maxAmountCents: 20000 },
      gmo: { floorPct: 80, maxAmountCents: 100000 },
      president: { floorPct: 0, maxAmountCents: null },
    };
    expect(validateDiscountPolicy(dual)).toBeNull();
    // 原价 ¥5000：部门负责人 9 折上限 ¥500，但单笔金额上限 ¥200，两者取较低者 = ¥200
    expect(maxManualDiscountCents(500_000, dual.dept_lead)).toBe(20000);
    expect(withinTierCap('dept_lead', dual, 500_000, 20000)).toBe(true);
    expect(withinTierCap('dept_lead', dual, 500_000, 20001)).toBe(false);
    // 原价 ¥1000：部门负责人 9 折上限 ¥100 < 金额上限 ¥200，两者取较低者 = ¥100
    expect(maxManualDiscountCents(100_000, dual.dept_lead)).toBe(10000);
    expect(withinTierCap('dept_lead', dual, 100_000, 10000)).toBe(true);
    expect(withinTierCap('dept_lead', dual, 100_000, 10001)).toBe(false);
    // 总裁金额固定不限
    expect(withinTierCap('president', dual, 999_999_999, 999_999_999)).toBe(true);
    expect(withinTierCap('staff', dual, 100_000, 1)).toBe(false);
  });

  it('后台默认值与单调性校验：折扣下限、单笔上限（含不封顶倒挂）都不能倒挂；店员不能改', async () => {
    expect((await api<FrontdeskRules>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/rules')).body.discountPolicy).toEqual(DEFAULT_WCP_DISCOUNT_POLICY);
    // 单笔上限倒挂：部门负责人 > 总经办
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { discountPolicy: { ...CAP_POLICY, dept_lead: { floorPct: 90, maxAmountCents: 100001 } } })).status).toBe(400);
    // 不封顶倒挂：低档不封顶（null）而高档设有限金额
    expect(
      (
        await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', {
          discountPolicy: {
            staff: { floorPct: 100, maxAmountCents: null },
            dept_lead: { floorPct: 90, maxAmountCents: null },
            gmo: { floorPct: 80, maxAmountCents: 50000 },
            president: { floorPct: 0, maxAmountCents: null },
          },
        })
      ).status,
    ).toBe(400);
    // 负数、小数、总裁填金额
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { discountPolicy: { ...CAP_POLICY, dept_lead: { floorPct: 90, maxAmountCents: -1 } } })).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { discountPolicy: { ...CAP_POLICY, dept_lead: { floorPct: 90, maxAmountCents: 100.5 } } })).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { discountPolicy: { ...CAP_POLICY, president: { floorPct: 0, maxAmountCents: 100000 } } })).status).toBe(400);
    // 店员无权修改
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/frontdesk/rules', { discountPolicy: CAP_POLICY })).status).toBe(403);
    expect((await api<FrontdeskRules>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/rules')).body.discountPolicy).toEqual(DEFAULT_WCP_DISCOUNT_POLICY);
  });
});

describe('单笔上限生效（单项赠送、整单减免、实时重检与反结账）', () => {
  beforeAll(async () => {
    await setPolicy(CAP_POLICY);
  });
  afterAll(async () => {
    await setPolicy(DEFAULT_WCP_DISCOUNT_POLICY);
  });

  it('单项赠送按单笔上限分档：员工不可自批；部门负责人 ¥200 以内自批、多 1 分请总经办；总经办 ¥1,000 以内自批、多 1 分请总裁', async () => {
    const a = await enter(20000);
    expect(code(await comp(ctx.clerk, a.lineId))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    expect((await comp(duty, a.lineId)).status).toBe(200);

    const b = await enter(20001);
    expect(code(await comp(duty, b.lineId))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    expect(code(await lineGrant(duty, 'qduty', b.lineId))).toBe('AUTH_NOT_ALLOWED');
    const g = await lineGrant(duty, 'qlead', b.lineId);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect((await comp(duty, b.lineId, g.body.grantId)).status).toBe(200);
    const [row] = await ctx.sql<{ finalAmount: number; tier: string; approvedBy: number | null }[]>`
      SELECT final_amount, tier, approved_by FROM bill_line_discounts WHERE line_id = ${b.lineId} AND status = 'active'`;
    expect(Number(row!.finalAmount)).toBe(0);
    expect(row!.tier).toBe('dept_lead');
    expect(row!.approvedBy).not.toBeNull();

    const c = await enter(15000);
    const gc = await lineGrant(ctx.clerk, 'qduty', c.lineId);
    expect(gc.status, JSON.stringify(gc.body)).toBe(200);
    expect((await comp(ctx.clerk, c.lineId, gc.body.grantId)).status).toBe(200);

    const d = await enter(100000);
    expect((await comp(lead, d.lineId)).status).toBe(200);
    const e = await enter(100001);
    expect(code(await comp(lead, e.lineId))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    expect(code(await lineGrant(lead, 'qlead', e.lineId))).toBe('AUTH_NOT_ALLOWED');
    const ge = await lineGrant(lead, 'owner', e.lineId);
    expect(ge.status, JSON.stringify(ge.body)).toBe(200);
    expect((await comp(lead, e.lineId, ge.body.grantId)).status).toBe(200);
    const n = await enter(20000);
    expect(code(await lineGrant(duty, 'qlead', n.lineId))).toBe('GRANT_NOT_NEEDED');
  });

  it('整单减免 / 免单：按单笔上限分档，收款优惠与整单调整一致', async () => {
    const v = await enter(100001);
    expect((await discountGrant('qduty', [v.id], 20000)).status).toBe(200);
    expect(code(await discountGrant('qduty', [v.id], 20001))).toBe('COMP_LIMIT_EXCEEDED');
    expect((await discountGrant('qlead', [v.id], 100000)).status).toBe(200);
    expect(code(await discountGrant('qlead', [v.id], 100001))).toBe('COMP_LIMIT_EXCEEDED');
    const free = await discountGrant('owner', [v.id], 100001);
    expect(free.status, JSON.stringify(free.body)).toBe(200);
    expect((await checkout([v.id], { amount: 100001, grantId: free.body.grantId })).status).toBe(200);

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

    await setPolicy({ ...CAP_POLICY, dept_lead: { floorPct: 0, maxAmountCents: 10000 } });
    try {
      expect(code(await checkout([v.id], { amount: 15000, grantId: g.body.grantId }))).toBe('COMP_LIMIT_EXCEEDED');
      expect(code(await discountGrant('qduty', [v.id], 15000))).toBe('COMP_LIMIT_EXCEEDED');
      expect((await discountGrant('qduty', [v.id], 10000)).status).toBe(200);
      expect(code(await checkout([w.id], { amount: 15000, adjustmentId: adjId }))).toBe('COMP_LIMIT_EXCEEDED');
      const x = await enter(15000);
      expect(code(await comp(duty, x.lineId))).toBe('LINE_DISCOUNT_AUTH_REQUIRED');
    } finally {
      await setPolicy(CAP_POLICY);
    }
    expect((await checkout([v.id], { amount: 15000, grantId: g.body.grantId })).status).toBe(200);
    expect((await checkout([w.id], { amount: 15000, adjustmentId: adjId })).status).toBe(200);
    await checks();
  });

  it('反结账以后重新结账：优惠照样按限额核对', async () => {
    const v = await enter(100000);
    const g = await discountGrant('qduty', [v.id], 20000);
    const done = await checkout([v.id], { amount: 20000, grantId: g.body.grantId });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.body.id}/void`, { reason: '收错方式' })).status).toBe(200);
    expect(code(await discountGrant('qduty', [v.id], 30000))).toBe('COMP_LIMIT_EXCEEDED');
    const g2 = await discountGrant('qlead', [v.id], 30000);
    expect(g2.status).toBe(200);
    expect((await checkout([v.id], { amount: 30000, grantId: g2.body.grantId })).status).toBe(200);
    await checks();
  });

  it('两家店各按各的规则：分店改自己的上限，不影响本店', async () => {
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: 'QY1 主体' });
    const ft = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'QY', name: 'QY1 分店', entityId: entity.body.id })).body.id as number;
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: ft })).status).toBe(200);
    const branchPolicy: WcpDiscountPolicy = {
      staff: { floorPct: 100, maxAmountCents: null },
      dept_lead: { floorPct: 90, maxAmountCents: 0 },
      gmo: { floorPct: 80, maxAmountCents: 50000 },
      president: { floorPct: 0, maxAmountCents: null },
    };
    try {
      expect((await setPolicy(branchPolicy)).discountPolicy).toEqual(branchPolicy);
      expect((await api<FrontdeskRules>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.discountPolicy).toEqual(branchPolicy);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
    }
    expect((await api<FrontdeskRules>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.discountPolicy).toEqual(CAP_POLICY);
    const v = await enter(20000);
    expect((await discountGrant('qduty', [v.id], 20000)).status).toBe(200);
    const a = await enter(20000);
    expect((await comp(duty, a.lineId)).status).toBe(200);
  });
});

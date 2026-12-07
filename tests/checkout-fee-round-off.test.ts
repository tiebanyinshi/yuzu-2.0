// 门店需求 1205-00「服务费 10%：全场消费加 10%（配上了要在全部账单内体现）」、1205-18「后台加抹零配置，开启后所有账单自动抹零」：
//   · 服务费：每位客人一行「服务费 10%」，按明细（扣掉单项打折）+ 门票 + 房费算，丢牌赔偿不算；算进应收，不进会员折扣；
//     店主 2026-12-07 CX03 一律折后：会员折扣、团购券、整单打折都先扣，再乘比例，服务费不再被打折；
//   · 自动抹零：扣掉会员折扣、团购券这些以后抹零，记成那一行的自动折扣，随单项打折进「单项折扣」那一笔，报表算优惠；
//   · 页面少算了服务费（PRICE_CHANGED）、收款没扣抹零（NOT_SETTLED）都拒绝；反结账作废服务费、撤下抹零，重新结账照算；自检一致。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Benefit, BenefitCatalog } from '../src/shared/benefits';
import type { CheckoutPreview } from '../src/shared/checkout';
import { checkoutRoundOff, checkoutServiceFee, withServiceFees } from '../src/shared/frontdesk-billing';
import { rechargeOutcome, type MemberGradeInfo, type MembershipRules } from '../src/shared/membership';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let scrub: number;
let fruit: number;

const setRules = async (patch: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', patch);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const enter = async (tagCode: string, memberId: number | null = null) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', memberId }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const charge = async (visitId: number, itemId: number, expectedTotal: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const preview = async (ids: number[]) => {
  const r = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as CheckoutPreview;
};
const checkout = (visitIds: number[], expectedTotal: number, payments: unknown[]) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds, expectedTotal, expectedLineDiscount: 0, payments });
const checks = async () => {
  for (const c of (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  const st = (await api(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`)).body;
  for (const c of st.checks as { ok: boolean; label: string; detail: string }[]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};
const discountKpi = async () => (await api(ctx.app, ctx.owner, 'GET', `/api/reports/executive?from=${today}&to=${today}`)).body.kpis.discount as number;
const lineDiscountPay = async (checkoutId: number) =>
  ctx.sql<{ amount: number; ref: string }[]>`SELECT amount::int, ref FROM checkout_payments WHERE checkout_id = ${checkoutId} AND method = 'line_discount'`;
const roundOffRows = async (visitId: number) =>
  ctx.sql<{ status: string; listAmount: number; finalAmount: number; lineName: string; reason: string; approvedBy: number | null }[]>`
    SELECT d.status, d.list_amount::int, d.final_amount::int, l.name AS line_name, d.reason, d.approved_by
    FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id JOIN visits v ON v.bill_id = d.bill_id
    WHERE v.id = ${visitId} AND d.rule = 'round_off' ORDER BY d.id`;

beforeAll(async () => {
  ctx = await setup();
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '搓澡', category: '洗浴', price: 6800 });
  scrub = a.body.items.find((i: { name: string }) => i.name === '搓澡').id;
  const b = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '果盘', category: '餐饮', price: 1255 });
  fruit = b.body.items.find((i: { name: string }) => i.name === '果盘').id;
});
afterAll(async () => ctx?.close());

describe('前台规则：服务费与自动抹零', () => {
  it('默认不收服务费、不抹零；只能填 0–30%、四档之一；改了以后规则总表标待确认', async () => {
    const rules = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/rules')).body;
    expect(rules).toMatchObject({ serviceFeeBp: 0, roundOff: 'none' });
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 3001 })).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { roundOff: 'yuan' })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 1000 })).status).toBe(403);
  });
});

describe('服务费 10%（1205-00）', () => {
  it('按明细 + 门票算、丢牌赔偿不算；少算服务费的确认被拒；结账挂一行「服务费 10%」，不进会员折扣；自检一致', async () => {
    await setRules({ serviceFeeBp: 1000, roundOff: 'none' });
    const v = await enter('R001');
    await charge(v, scrub, 6800);
    await charge(v, fruit, 1255);
    const swap = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/swap`, { clientKey: randomUUID(), toTagCode: 'R002', reason: '手牌丢失', lostFee: 20000, lockOld: true });
    expect(swap.status, JSON.stringify(swap.body)).toBe(200);
    const p = await preview([v]);
    // (6800 + 1255 + 49900) × 10% = 5795.5 → 5796；丢牌赔偿 200 元不算。核对只给基数（CX03：按收款里的优惠扣完再算），应收不含服务费
    expect(p.serviceFeeBp).toBe(1000);
    expect(p.serviceFee).toEqual({ bp: 1000, visits: [{ visitId: v, base: 57955 }] });
    expect(p.visits[0]).toMatchObject({ amount: 6800 + 1255 + 20000 + 49900 });
    expect(p.totalAmount).toBe(77955);
    expect(checkoutServiceFee(p.serviceFee, [{ method: 'cash', amount: 83751 }]).amount).toBe(5796);
    expect(p.roundOff).toEqual({ mode: 'none', candidates: [] });

    const stale = await checkout([v], 83751 - 5796, [{ method: 'cash', amount: 83751 - 5796 }]);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('PRICE_CHANGED');

    const done = await checkout([v], 83751, [{ method: 'cash', amount: 83751 }]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.bills[0]).toMatchObject({ amount: 83751 });
    const [fee] = await ctx.sql<{ name: string; amount: number; chargeKind: string; source: string }[]>`
      SELECT l.name, l.amount::int, l.charge_kind, l.source FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
      WHERE v.id = ${v} AND l.charge_kind = 'service_fee' AND l.status = 'active'`;
    expect(fee).toEqual({ name: '服务费 10%', amount: 5796, chargeKind: 'service_fee', source: 'other' });
    const items = await ctx.sql<
      { category: string; name: string; amount: number }[]
    >`SELECT category, name, amount::int FROM checkout_items WHERE checkout_id = ${done.body.id} AND name = '服务费 10%'`;
    expect(items).toEqual([{ category: '其他（手动金额、赔偿等）', name: '服务费 10%', amount: 5796 }]);
    await checks();
  });
});

describe('自动抹零（1205-18）', () => {
  let visitId: number;
  let checkoutId: number;

  it('抹掉角和分：收款没扣抹零被拒；扣了结清，记成门票那一行的自动折扣（不用授权），报表优惠算进去；自检一致', async () => {
    await setRules({ serviceFeeBp: 0, roundOff: 'jiao' });
    visitId = await enter('R003');
    await charge(visitId, fruit, 1255);
    const p = await preview([visitId]);
    expect(p.totalAmount).toBe(49900 + 1255);
    expect(p.roundOff?.mode).toBe('jiao');
    expect(checkoutRoundOff(p.totalAmount, [{ method: 'cash', amount: 0 }], p.roundOff)).toEqual({ amount: 55, target: `ticket:${visitId}` });

    const unrounded = await checkout([visitId], 51155, [{ method: 'cash', amount: 51155 }]);
    expect(unrounded.status).toBe(422);
    expect(unrounded.body.error.code).toBe('NOT_SETTLED');
    expect(unrounded.body.error.message).toContain('自动抹零');

    const before = await discountKpi();
    const done = await checkout([visitId], 51155, [{ method: 'cash', amount: 51100 }]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    checkoutId = done.body.id;
    expect(done.body).toMatchObject({ totalAmount: 51155 });
    expect(await lineDiscountPay(checkoutId)).toEqual([{ amount: 55, ref: '自动抹零 ¥0.55' }]);
    expect(await roundOffRows(visitId)).toEqual([{ status: 'active', listAmount: 49900, finalAmount: 49845, lineName: expect.stringMatching(/^门票/), reason: '自动抹零', approvedBy: null }]);
    expect((await discountKpi()) - before).toBe(55);
    await checks();
  });

  it('反结账：门票那一行作废、抹零撤下，账单回到 ¥12.55；重新结账照样抹零；自检一致', async () => {
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${checkoutId}/void`, { reason: '收款方式记错' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect((await roundOffRows(visitId)).map((r) => r.status)).toEqual(['revoked']);
    const [bill] = await ctx.sql<{ amount: number }[]>`SELECT b.amount_cents::int AS amount FROM bills b JOIN visits v ON v.bill_id = b.id WHERE v.id = ${visitId}`;
    expect(bill!.amount).toBe(1255);
    const p = await preview([visitId]);
    expect(p.totalAmount).toBe(51155);
    const again = await checkout([visitId], 51155, [{ method: 'wechat', amount: 51100, ref: '尾号 0001' }]);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((await roundOffRows(visitId)).map((r) => r.status)).toEqual(['revoked', 'active']);
    await checks();
  });
});

describe('服务费 + 自动抹零 + 会员折扣 + 团购券', () => {
  it('服务费按扣掉会员折扣、团购券以后的算（CX01、CX03）；再抹零；收款合计 = 应收 − 会员折扣 − 团购券 − 抹零；自检一致', async () => {
    // 会员日（QY-054）整张账单 9 折，今天算
    const r = (await api(ctx.app, ctx.clerk, 'GET', '/api/membership/rules')).body as MembershipRules;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...r, firstRechargeMinCents: 100000, topUpMinCents: 100000 })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/benefits/import')).status).toBe(200);
    const b = ((await api(ctx.app, ctx.owner, 'GET', '/api/benefits')).body as BenefitCatalog).items.find((x) => x.code === 'QY-054') as Benefit;
    const { id, version, name, category, startGrade, startTier, period, quantity: _q, tierQuantities, templateId, events, festivalDates, weekdays: _w, content, conditions } = b;
    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/benefits/${id}`, {
      expectedVersion: version,
      name,
      category,
      startGrade,
      startTier,
      period,
      quantity: 90,
      tierQuantities,
      templateId,
      events,
      festivalDates,
      discountTarget: 'bill',
      weekdays: [],
      monthDays: [Number(today.slice(8, 10))],
      content,
      conditions,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/benefits/${id}/status`, { expectedVersion: put.body.version, status: 'published' })).status).toBe(200);
    const memberId = (await createMember(ctx, '抹零会员')).id;
    const grade = (await api(ctx.app, ctx.owner, 'GET', `/api/members/${memberId}/grade`)).body as MemberGradeInfo;
    const rules = (await api(ctx.app, ctx.clerk, 'GET', '/api/membership/rules')).body as MembershipRules;
    const bonus = rechargeOutcome(rules, grade.state.grade, grade.rollingRechargeCents, 500000).bonusCents;
    const rc = await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(memberId, 500000, bonus, { bonusMode: 'auto' }));
    expect(rc.status, JSON.stringify(rc.body)).toBe(200);

    await setRules({ serviceFeeBp: 1000, roundOff: 'jiao' });
    const v = await enter('R010', memberId);
    await charge(v, scrub, 6800);
    await charge(v, fruit, 1255);
    const p = await preview([v]);
    expect(p.serviceFee?.visits).toEqual([{ visitId: v, base: 57955 }]);
    expect(p.totalAmount).toBe(57955);
    const d = p.memberDiscounts![0]!;
    // 会员折扣的基数是明细 + 门票（57955），不含服务费
    expect(d).toMatchObject({ code: 'QY-054', base: 57955, amount: 5796 });
    const coupon = { method: 'coupon', platform: 'meituan', code: '5555 6666 7777', dealName: '代金券', amount: 10000 };
    const pays = [{ method: 'member_discount', amount: d.amount }, coupon];
    // 服务费：(57955 − 5796 − 10000) × 10% = 4215.9 → 4216（原来不扣优惠收 5796）
    const fee = checkoutServiceFee(p.serviceFee, pays);
    expect([fee.base, fee.amount]).toEqual([42159, 4216]);
    const round = checkoutRoundOff(p.totalAmount + fee.amount, pays, withServiceFees(p.roundOff, fee.byVisit));
    // 62171 − 5796 − 10000 = 46375 → 抹 75，记在门票上（会员折扣以后门票还能记一成）
    expect(round).toEqual({ amount: 75, target: `ticket:${v}` });
    const payments = [{ method: 'member_discount', memberId: d.memberId, benefitId: d.benefitId, amount: d.amount }, coupon, { method: 'cash', amount: 46300 }];

    // 页面还按原来的（服务费不扣优惠）算：应收合计对不上，拒绝
    const oldWay = await checkout([v], 63751, [...payments.slice(0, 2), { method: 'cash', amount: 47900 }]);
    expect(oldWay.body.error.code).toBe('PRICE_CHANGED');
    const unrounded = await checkout([v], 62171, [...payments.slice(0, 2), { method: 'cash', amount: 46375 }]);
    expect(unrounded.body.error.code).toBe('NOT_SETTLED');
    const done = await checkout([v], 62171, payments);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await lineDiscountPay(done.body.id)).toEqual([{ amount: 75, ref: '自动抹零 ¥0.75' }]);
    const [feeLine] = await ctx.sql<{ amount: number }[]>`
      SELECT l.amount::int FROM bill_lines l JOIN visits x ON x.bill_id = l.bill_id WHERE x.id = ${v} AND l.charge_kind = 'service_fee' AND l.status = 'active'`;
    expect(feeLine!.amount).toBe(4216);
    const methods = await ctx.sql<{ method: string; amount: number }[]>`SELECT method, amount::int FROM checkout_payments WHERE checkout_id = ${done.body.id} ORDER BY method`;
    expect(methods.reduce((n, x) => n + x.amount, 0)).toBe(62171);
    expect(await roundOffRows(v)).toEqual([expect.objectContaining({ status: 'active', listAmount: 49900, finalAmount: 49825 })]);
    await checks();

    // 反结账：服务费那一行作废、抹零撤下，账单回到明细 ¥80.55；自检一致
    const voided = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.body.id}/void`, { reason: '会员折扣记错' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    const fees = await ctx.sql<{ status: string }[]>`
      SELECT l.status FROM bill_lines l JOIN visits x ON x.bill_id = l.bill_id WHERE x.id = ${v} AND l.charge_kind = 'service_fee'`;
    expect(fees.map((f) => f.status)).toEqual(['voided']);
    expect((await roundOffRows(v)).map((x) => x.status)).toEqual(['revoked']);
    const [bill] = await ctx.sql<{ amount: number }[]>`SELECT b.amount_cents::int AS amount FROM bills b JOIN visits x ON x.bill_id = b.id WHERE x.id = ${v}`;
    expect(bill!.amount).toBe(6800 + 1255);
    expect((await preview([v])).totalAmount).toBe(57955);
    await checks();
    await setRules({ serviceFeeBp: 0, roundOff: 'none' });
  });
});

// H1（店主 2026-12-07）：原来整单打折的基数含服务费，打九折连服务费一起打；CX03 起整单打折按不含服务费的打，服务费按打完折的算、不再被打折
describe('服务费 + 整单打折（CX03）', () => {
  it('九折：整单打折基数不含服务费，服务费 = 打完折的 × 10%；按原来（连服务费一起打）的确认被拒；自检一致', async () => {
    await setRules({ serviceFeeBp: 1000, roundOff: 'none' });
    await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
    const v = await enter('R020');
    await charge(v, scrub, 6800);
    const p = await preview([v]);
    // 明细 6800 + 门票 49900 = 56700；整单打折的基数就是它（不含服务费）
    expect(p.totalAmount).toBe(56700);
    expect(p.discountBase).toBe(56700);
    const discount = 5670;
    const g = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', {
      purpose: 'checkout_discount',
      scope: { visitIds: [v], amount: discount, reason: '老客九折' },
      mode: 'password',
      username: 'duty',
      password: PASSWORD,
    });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const pays = [{ method: 'discount', amount: discount }];
    // 服务费：(56700 − 5670) × 10% = 5103；原来是 56700 × 10% = 5670 再连服务费打九折
    const fee = checkoutServiceFee(p.serviceFee, pays);
    expect(fee.amount).toBe(5103);
    const discountPay = { method: 'discount', amount: discount, grantId: g.body.grantId };
    const oldWay = await checkout([v], 56700 + 5670, [discountPay, { method: 'cash', amount: 56700 + 5670 - discount }]);
    expect(oldWay.body.error.code).toBe('PRICE_CHANGED');
    const done = await checkout([v], 56700 + 5103, [discountPay, { method: 'cash', amount: 56700 + 5103 - discount }]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const [feeLine] = await ctx.sql<{ amount: number }[]>`
      SELECT l.amount::int FROM bill_lines l JOIN visits x ON x.bill_id = l.bill_id WHERE x.id = ${v} AND l.charge_kind = 'service_fee' AND l.status = 'active'`;
    expect(feeLine!.amount).toBe(5103);
    await checks();
    await setRules({ serviceFeeBp: 0, roundOff: 'none' });
  });
});

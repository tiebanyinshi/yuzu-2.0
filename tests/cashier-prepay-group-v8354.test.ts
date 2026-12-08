// 2026-12-04 收银需求 07：勾了一起结的几张手牌预付按合计算；记在一张上的预付要抵到别的手牌（Codex 审查：不能每张先各自不到 0 再加）。
// 2026-12-07 Codex #306 P1：合计不能是「每张各自算好的应付」相加——一张结账单只能用一种会员折扣（splitPayments），抹零、整单调整
// 也按整单——改成服务端按这几张一起结账算一次（GET /api/frontdesk/visits/:id/prepay-quote?also=…，@shared/checkout-payable）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Benefit, BenefitCatalog } from '../src/shared/benefits';
import { previewPayable } from '../src/shared/checkout-payable';
import type { CheckoutPreview } from '../src/shared/checkout';
import { rechargeOutcome, type MemberGradeInfo, type MembershipRules } from '../src/shared/membership';
import type { PrepayQuote } from '../src/shared/tag-deposit';
import { api, createMember, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let itemId: number;

const enter = async (tagCode: string, memberId: number | null = null) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', memberId }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = r.body.visits[0].id as number;
  const c = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 10000 });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  return id;
};
const quote = async (id: number, also: number[] = []) => {
  const r = await api<PrepayQuote>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}/prepay-quote${also.length ? `?also=${also.join(',')}` : ''}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const prepay = async (visitId: number, amount: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/deposits`, {
    clientKey: randomUUID(),
    method: 'cash',
    reason: '预付当前消费',
    ref: '',
    kind: 'current_bill_prepay',
    amount,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const preview = async (ids: number[]) => (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;

beforeAll(async () => {
  ctx = await setup();
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '果盘', category: '餐饮', price: 10000 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '果盘').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx?.close());

describe('几张一起预付', () => {
  it('两张各欠 ¥100 + 门票：合计是两张一起结要付的；A 上已经预付了两张的：再按 F8 是 ¥0；预付了一部分：只收还差的', async () => {
    const a = await enter('Q001');
    const b = await enter('Q002');
    const both = await quote(a, [b]);
    expect(both.tagCodes).toEqual(['Q001', 'Q002']);
    expect(both.payableCents).toBe(previewPayable(await preview([a, b])).payable);
    expect(both.currentDueCents).toBe((await quote(a)).payableCents + (await quote(b)).payableCents);
    await prepay(a, 5000);
    expect((await quote(a, [b])).currentDueCents).toBe(both.payableCents - 5000);
    await prepay(a, both.payableCents - 5000);
    // 记在 A 上的预付抵到 B：不是 B 自己的那一份
    expect((await quote(a, [b])).currentDueCents).toBe(0);
    expect((await quote(b)).currentDueCents).toBeGreaterThan(0);
  });

  it('两位会员各有会员折扣：一张结账单只用一种，合计按一起结账算（不是两份折后金额相加，Codex #306）', async () => {
    // 会员日（QY-054）整张账单 9 折，今天算
    const r = (await api(ctx.app, ctx.clerk, 'GET', '/api/membership/rules')).body as MembershipRules;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...r, firstRechargeMinCents: 100000, topUpMinCents: 100000 })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/benefits/import')).status).toBe(200);
    const bf = ((await api(ctx.app, ctx.owner, 'GET', '/api/benefits')).body as BenefitCatalog).items.find((x) => x.code === 'QY-054') as Benefit;
    const { id, version, name, category, startGrade, startTier, period, quantity: _q, tierQuantities, templateId, events, festivalDates, weekdays: _w, content, conditions } = bf;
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
    const member = async (n: string) => {
      const m = (await createMember(ctx, n)).id;
      const grade = (await api(ctx.app, ctx.owner, 'GET', `/api/members/${m}/grade`)).body as MemberGradeInfo;
      const rules = (await api(ctx.app, ctx.clerk, 'GET', '/api/membership/rules')).body as MembershipRules;
      const bonus = rechargeOutcome(rules, grade.state.grade, grade.rollingRechargeCents, 500000).bonusCents;
      expect((await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(m, 500000, bonus, { bonusMode: 'auto' }))).status).toBe(200);
      return m;
    };
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 1000, roundOff: 'none' })).status).toBe(200);
    const a = await enter('Q010', await member('预付会员甲'));
    const b = await enter('Q011', await member('预付会员乙'));
    const qa = await quote(a);
    const qb = await quote(b);
    expect(qa.memberDiscountCents).toBeGreaterThan(0);
    expect(qb.memberDiscountCents).toBeGreaterThan(0);
    const both = await quote(a, [b]);
    const p = await preview([a, b]);
    // 一起结只带省得最多的一种会员折扣
    expect(both.memberDiscountCents).toBe(p.memberDiscounts![0]!.amount);
    expect(both.payableCents).toBe(previewPayable(p).payable);
    expect(both.payableCents).toBeGreaterThan(qa.payableCents + qb.payableCents);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 0, roundOff: 'none' })).status).toBe(200);
  });
});

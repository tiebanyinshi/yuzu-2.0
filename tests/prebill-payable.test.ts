// CX06：预付建议、预结单（previewPayable）、收银台页面、结账实收是同一个数。
// 应收由三处各算一遍，页面和结账对不上会被拒，预结单那一处对不上没人拦：会员折扣配通用团购券，再加券不能抵的金额
// （团队套餐成交价、一步结束的房费）时少写一份会员折扣；整单减免配「可与其他优惠同享」的会员折扣时多写一份。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { CheckoutPreview, CheckoutRecord } from '../src/shared/checkout';
import { previewPayable } from '../src/shared/checkout-payable';
import type { GroupPackage, GroupPackageOptions } from '../src/shared/group-reception';
import type { PrepayQuote } from '../src/shared/tag-deposit';
import type { UsageDetail } from '../src/shared/usages';
import { stagedHolds } from '../src/client/features/frontline/cashierDeskGroupBuy';
import { stagedCharges } from '../src/client/features/frontline/cashierDeskPay';
import { api, createMember, ok, PASSWORD, setup, type TestContext } from './helpers';
import { addItem, cash, chargeVisit, checkoutPreview, enterWithBill, frontdeskChecksOk, postCheckout } from './desk-kit';
import { benefitKit } from './benefit-kit';
import { roomKit } from './room-kit';
import { ageUsage, setupPartyRoom } from './usage-kit';

const FRUIT = 20_000;
const DEAL = 30_000;

let ctx: TestContext;
let today = '';
let party = 0;
let fruit = 0;
let ticketId = 0;
let pkgId = 0;
const { roomRules } = roomKit(() => ctx);
const bk = benefitKit(() => ctx);

const post = <T = any>(url: string, body?: unknown, cookie = ctx.clerk) => ok<T>(api(ctx.app, cookie, 'POST', url, body as never));
const setRules = async (body: object) => expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', body)).status).toBe(200);
const member = async (name: string) => {
  const { id } = await createMember(ctx, name);
  await bk.recharge(id, 500_000);
  return id;
};
const fruitOn = (visitId: number) => chargeVisit(ctx, visitId, [{ itemId: fruit, quantity: 1 }], FRUIT);
/** 登记一张通用团购券 */
const holdCoupon = (visitId: number, code: string, faceCents: number) =>
  post(`/api/frontdesk/visits/${visitId}/group-buys`, { clientKey: randomUUID(), platform: 'meituan', dealName: '代金券', code, faceCents });
/** 店主当场授权，记一笔整单减免 */
const waive = async (visitId: number, amount: number) => {
  const base = (await checkoutPreview(ctx, [visitId])).totalAmount;
  const g = await post<{ grantId: string }>('/api/auth/authorize', {
    purpose: 'checkout_discount',
    scope: { visitIds: [visitId], amount, reason: '老客减免' },
    mode: 'password',
    username: 'owner',
    password: PASSWORD,
  });
  await post('/api/frontdesk/bill-adjustments', { clientKey: randomUUID(), visitIds: [visitId], kind: 'bill_waiver', base, amount, grantId: g.grantId });
};

/** 收银台此刻会带上的优惠与应收（cashierDeskPerks 的 useStagedDue：整单调整、会员折扣、通用券抵剩下的、服务费、抹零） */
const deskDue = (p: CheckoutPreview) => {
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  const reduce = p.billAdjustments?.[0] ?? null;
  const top = p.memberDiscounts?.[0];
  const md = top && (!reduce || top.stackable) ? top : null;
  const coupons = stagedHolds(p, due, md?.amount ?? 0).filter((c) => c.amount > 0);
  const staged = stagedCharges(p, due, { autoDiscount: md, countCard: null, reduce, perkCoupon: null, coupons });
  const payments = [
    ...(md ? [{ method: 'member_discount', memberId: md.memberId, benefitId: md.benefitId, amount: md.amount }] : []),
    ...coupons.map((c) => ({ method: 'coupon', platform: c.platform, code: c.code, dealName: c.dealName, amount: c.amount, holdId: c.holdId })),
    ...(reduce ? [{ method: 'discount', amount: reduce.amount, adjustmentId: reduce.id }] : []),
  ];
  const payable = due + staged.serviceFee - staged.roundOff - payments.reduce((n, x) => n + x.amount, 0);
  return { total: p.totalAmount + staged.serviceFee, payments, payable };
};

/** 取预付建议与预结单，再照收银台结账（现金收齐）；返回三个数，结完自检都过 */
const settle = async (ids: number[], extra: (p: CheckoutPreview) => Record<string, unknown> = () => ({})) => {
  const quote = await ok<PrepayQuote>(api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${ids[0]}/prepay-quote${ids.length > 1 ? `?also=${ids.slice(1).join(',')}` : ''}`));
  const p = await checkoutPreview(ctx, ids);
  const desk = deskDue(p);
  const r = await postCheckout(ctx, ids, desk.total, [...desk.payments, ...cash(desk.payable)], { expectedLineDiscount: p.lineDiscountAmount, ...extra(p) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  await frontdeskChecksOk(ctx);
  const payments = (r.body as CheckoutRecord).payments;
  const paid = (method: string) => payments.filter((x) => x.method === method).reduce((n, x) => n + x.amount, 0);
  return { quote: quote.payableCents, prebill: previewPayable(p), cash: paid('cash'), memberDiscount: paid('member_discount'), coupon: paid('coupon') };
};

beforeAll(async () => {
  ctx = await setup();
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  party = (await setupPartyRoom(ctx)).spaceId;
  fruit = await addItem(ctx, { name: '果盘', category: '餐饮', price: FRUIT });
  await post('/api/shifts', { openingCash: 0 });
  // 会员日：今天整单 9 折（没开同享）
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/membership/rules', { ...(await bk.rules()), firstRechargeMinCents: 100_000, topUpMinCents: 100_000 })).status).toBe(200);
  await post('/api/benefits/import', undefined, ctx.owner);
  await bk.edit('QY-054', { quantity: 90, discountTarget: 'bill', weekdays: [], monthDays: [Number(today.slice(8, 10))] });
  expect((await bk.setStatus('QY-054', 'published')).status).toBe(200);
  // 团队套餐：含一张门票，按成交价 ¥300 一位收
  ticketId = (await ok<GroupPackageOptions>(api(ctx.app, ctx.owner, 'GET', '/api/group-packages/options'))).ticketTypes[0]!.id;
  const pkgs = await post<GroupPackage[]>(
    '/api/group-packages',
    { code: 'YF-1', name: '合成温泉团', defaultPayMode: 'all_master', lines: [{ kind: 'ticket', refId: ticketId, qty: 1 }], dealPriceCents: DEAL },
    ctx.owner,
  );
  pkgId = pkgs.find((x) => x.code === 'YF-1')!.id;
});
afterAll(async () => ctx?.close());

test('团队套餐成交价 + 会员折扣 + 通用团购券：预付建议、预结单与结账实收一样', async () => {
  const b = await post<{ id: number }>(
    '/api/group-bookings',
    {
      clientKey: randomUUID(),
      leaderName: '负责人',
      teamName: '合成团',
      expectedCount: 2,
      minCount: 2,
      dealPriceCents: DEAL,
      businessDate: today,
      packageId: pkgId,
      ticketTypeId: ticketId,
      payMode: 'all_master',
    },
    ctx.owner,
  );
  const guests = [
    { tagCode: 'W020', zone: 'male', memberId: await member('团队会员') },
    { tagCode: 'W021', zone: 'male' },
  ];
  const entered = await ok<{ visits: { id: number }[] }>(api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests, groupBookingId: b.id }), 201);
  const ids = entered.visits.map((v) => v.id);
  // 套餐外的果盘 ¥200：会员折扣先抵 ¥20，¥500 的通用券只能抵剩下的 ¥180；成交价 ¥300 × 2 券不能抵
  await fruitOn(ids[0]!);
  await holdCoupon(ids[0]!, 'YFMT000000001', 50_000);
  const r = await settle(ids);
  expect(r).toMatchObject({ cash: DEAL * 2, memberDiscount: 2_000, coupon: 18_000 });
  expect([r.quote, r.prebill.payable]).toEqual([r.cash, r.cash]);
  // 预结单上逐行写的也是结账会记的那几笔
  expect(r.prebill).toMatchObject({ memberDiscount: 2_000, groupBuy: 18_000 });
});

test('一步结束的房费 + 会员折扣 + 通用团购券，带 10% 服务费和抹零：预结单与结账实收一样', async () => {
  await roomRules({ newRoomFee: { enabled: true } });
  await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{newRoomFee,since}', to_jsonb((now() - interval '1 minute')::text)) WHERE key = 'room_center_rules'`;
  await setRules({ serviceFeeBp: 1000, roundOff: 'jiao' });
  const a = await enterWithBill(ctx, 'W001', { memberId: await member('轰趴会员') });
  await fruitOn(a.id);
  const u = await post<UsageDetail>('/api/usages', { clientKey: randomUUID(), spaceId: party, tagCode: a.tagCode, guests: 8, tierHours: 4 });
  await ageUsage(ctx, u.id, 120);
  // 门票 ¥499 + 果盘 ¥200 先打 9 折，¥1000 的通用券抵完剩下的；房费 ¥999 券不能抵，照收并加服务费
  await holdCoupon(a.id, 'YFMT000000002', 100_000);
  const r = await settle([a.id], (p) => ({ usageCheckouts: [{ usageId: u.id, expectedFee: p.visits[0]!.usageFees![0]!.amount }] }));
  await setRules({ serviceFeeBp: 0, roundOff: 'none' });
  await roomRules({ newRoomFee: { enabled: false } });
  expect(r).toMatchObject({ memberDiscount: 6_990, coupon: 62_910 });
  expect(r.cash).toBe(109_800);
  expect(r.prebill).toMatchObject({ payable: r.cash, serviceFee: 9_990, roundOff: 90, groupBuy: 62_910 });
});

test('没有券不能抵的金额：券没抵满、抵满，预付建议照旧与结账一样', async () => {
  const few = await enterWithBill(ctx, 'W004', { memberId: await member('小面值会员') });
  await fruitOn(few.id);
  await holdCoupon(few.id, 'YFMT000000003', 10_000);
  const r = await settle([few.id]);
  // ¥699 − 会员折扣 ¥69.90 − 券 ¥100
  expect(r).toMatchObject({ cash: 52_910, memberDiscount: 6_990, coupon: 10_000 });
  expect([r.quote, r.prebill.payable]).toEqual([52_910, 52_910]);

  const full = await enterWithBill(ctx, 'W005', { memberId: await member('大面值会员') });
  await fruitOn(full.id);
  await holdCoupon(full.id, 'YFMT000000004', 100_000);
  const s = await settle([full.id]);
  expect(s).toMatchObject({ cash: 0, memberDiscount: 6_990, coupon: 62_910 });
  expect([s.quote, s.prebill.payable]).toEqual([0, 0]);
});

test('整单减免 + 会员折扣：开了同享的一起减，没开同享的只减整单减免', async () => {
  // 没开同享：有整单减免就不带会员折扣（M45），¥499 + ¥200 − ¥50
  const plain = await enterWithBill(ctx, 'W002', { memberId: await member('不同享会员') });
  await fruitOn(plain.id);
  await waive(plain.id, 5_000);
  const off = await settle([plain.id]);
  expect(off).toMatchObject({ cash: 64_900, memberDiscount: 0 });
  expect([off.quote, off.prebill.payable]).toEqual([64_900, 64_900]);

  await bk.edit('QY-054', { discountTarget: 'ticket', stackable: true });
  const both = await enterWithBill(ctx, 'W003', { memberId: await member('同享会员') });
  await fruitOn(both.id);
  await waive(both.id, 5_000);
  // 门票 9 折 −¥49.90，整单减免 −¥50
  const r = await settle([both.id]);
  expect(r).toMatchObject({ cash: 59_910, memberDiscount: 4_990 });
  expect([r.quote, r.prebill.payable]).toEqual([r.cash, r.cash]);
});

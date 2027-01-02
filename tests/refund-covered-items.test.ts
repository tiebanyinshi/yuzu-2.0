// 退款单：团购券、次卡抵掉的项目客人没付现金，不能再按原价退成现金（收银申请走同一套上限）；付了现金的项目、份数照退。
// 同一份准备里还守着退款核对带上的按摩礼遇细目（免了哪几张票、算进去的是哪几项）；照它扣回门票见 refund-massage-gift.test.ts。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { defaultRefundAmount, type CheckoutPreview, type RefundOptions } from '../src/shared/checkout';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem, chargeVisit, checkinTag, checkoutPreview, frontdeskChecksOk, postCheckout, seqTag } from './desk-kit';

let ctx: TestContext;
let duty: string;
let tagNo = 0;
let codeNo = 0;
const item: Record<string, number> = {};
const price: Record<string, number> = { 果盘: 8800, 酸梅汤: 1900, 足疗: 19800, 精油推背: 180_000, 肩颈按摩: 80_000 };
const ticket: Record<string, number> = {};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { countCardSales: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, category] of [
    ['果盘', '饮品'],
    ['酸梅汤', '饮品'],
    ['足疗', '足疗项目'],
    ['精油推背', 'SPA'],
    ['肩颈按摩', '大堂按摩'],
  ] as const)
    item[name] = await addItem(ctx, { name, category, price: price[name] });
  for (const t of (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body as { id: number; name: string }[]) ticket[t.name] = t.id;
  for (const cookie of [ctx.clerk, duty]) expect((await api(ctx.app, cookie, 'POST', '/api/shifts', { openingCash: 100_000 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

const options = async (checkoutId: number) => {
  const r = await api<RefundOptions>(ctx.app, duty, 'GET', `/api/frontdesk/checkouts/${checkoutId}/refund-options`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const itemOf = async (checkoutId: number, name: string) => (await options(checkoutId)).items.find((i) => i.name.startsWith(name))!;
const refundBody = (i: { category: string; name: string }, quantity: number, amount: number) => ({
  items: [{ category: i.category, name: i.name, quantity, amount }],
  payments: [{ method: 'cash', amount }],
  reason: '项目没做，退给客人',
});
const refund = (checkoutId: number, i: { category: string; name: string }, quantity: number, amount: number, extra: object = {}) =>
  api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${checkoutId}/refunds`, { clientKey: randomUUID(), ...refundBody(i, quantity, amount), ...extra });
/** 该拒的退款：说清楚是谁抵的、下一步走反结账 */
const refused = async (checkoutId: number, i: { category: string; name: string }, quantity: number, amount: number, by: string) => {
  const r = await refund(checkoutId, i, quantity, amount);
  expect.soft(r.status, JSON.stringify(r.body)).toBe(422);
  expect.soft(r.body.error?.code).toBe('REFUND_EXCEEDS');
  expect.soft(String(r.body.error?.message)).toContain(by);
  expect.soft(String(r.body.error?.message)).toContain('反结账');
};

/** 入场、挂账（一份一行），返回来访与各行的编号 */
const enter = async (names: string[], guest: Record<string, unknown> = {}) => {
  const v = await checkinTag(ctx, seqTag('K', ++tagNo), guest);
  const lines: number[] = [];
  for (const n of names) {
    const d = await chargeVisit(ctx, v.id, [{ itemId: item[n], quantity: 1 }], price[n]!);
    lines.push(Math.max(...d.lines.filter((l) => l.status === 'active').map((l) => l.id)));
  }
  return { id: v.id, lines };
};
/** 登记一张团购券（抵门票、抵哪几行；都不写是通用代金券），剩下的付现金结账 */
const settleWithCoupon = async (v: { id: number; lines: number[] }, hold: { faceCents: number; coverTicket?: boolean; lineIds?: number[] }) => {
  const h = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/group-buys`, {
    clientKey: randomUUID(),
    platform: 'meituan',
    dealName: '美团券',
    code: `MT${String(++codeNo).padStart(10, '0')}`,
    ...hold,
  });
  expect(h.status, JSON.stringify(h.body)).toBe(200);
  const p = await checkoutPreview<CheckoutPreview>(ctx, [v.id]);
  const g = p.groupBuys![0]!;
  const cash = p.totalAmount - g.amount;
  const c = await postCheckout(ctx, [v.id], p.totalAmount, [
    { method: 'coupon', platform: g.platform, code: g.code, dealName: g.dealName, amount: g.amount, holdId: g.id },
    { method: 'cash', amount: cash },
  ]);
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  return { id: c.body.id as number, cash, coupon: g.amount };
};

test('团购券抵掉的项目不能退成现金，付了现金的照退', async ({ step }) => {
  await step('整份抵掉的果盘还能退 ¥0、退现金被拒；同单付现金的门票照原价退', async () => {
    const v = await enter(['果盘']);
    const c = await settleWithCoupon(v, { faceCents: 8800, lineIds: v.lines });
    const fruit = await itemOf(c.id, '果盘');
    expect.soft(fruit).toMatchObject({ amount: 8800, remainingAmount: 0, covered: [{ method: 'coupon', amount: 8800 }] });
    await refused(c.id, fruit, 1, 8800, '团购券');
    // 份数填 0（只退钱）也绕不过去
    await refused(c.id, fruit, 0, 8800, '团购券');
    const t = await itemOf(c.id, '门票');
    expect(t.remainingAmount).toBe(c.cash);
    expect((await refund(c.id, t, 1, c.cash)).status).toBe(201);
  });

  await step('两份果盘一份券抵、一份付现金：付现金的那一份照原价 ¥88 退（不压成一半），第二份被拒', async () => {
    const v = await enter(['果盘', '果盘']);
    const c = await settleWithCoupon(v, { faceCents: 8800, lineIds: [v.lines[0]!] });
    const before = await itemOf(c.id, '果盘');
    expect.soft(before.remainingAmount).toBe(8800);
    // 页面的默认金额与服务端的上限是同一个算法：退 1 份、退 2 份都是 ¥88
    expect.soft([defaultRefundAmount(before, 1), defaultRefundAmount(before, 2)]).toEqual([8800, 8800]);
    expect((await refund(c.id, before, 1, 8800)).status).toBe(201);
    expect.soft((await itemOf(c.id, '果盘')).remainingAmount).toBe(0);
    await refused(c.id, before, 1, 8800, '团购券');
  });

  await step('券面 ¥50 抵一份 ¥88：最多退客人自己付的 ¥38', async () => {
    const v = await enter(['果盘']);
    const c = await settleWithCoupon(v, { faceCents: 5000, lineIds: v.lines });
    const fruit = await itemOf(c.id, '果盘');
    expect.soft([fruit.remainingAmount, defaultRefundAmount(fruit, 1)]).toEqual([3800, 3800]);
    await refused(c.id, fruit, 1, 3801, '团购券');
    expect((await refund(c.id, fruit, 1, 3800)).status).toBe(201);
  });

  await step('抵门票的券：门票不能退成现金，同单付现金的果盘照退', async () => {
    const v = await enter(['果盘'], { ticketTypeId: ticket['不含餐'] });
    const c = await settleWithCoupon(v, { faceCents: 1_000_000, coverTicket: true });
    expect(c.cash).toBe(8800);
    const t = await itemOf(c.id, '门票');
    expect.soft(t.remainingAmount).toBe(0);
    await refused(c.id, t, 1, 8800, '团购券');
    expect((await refund(c.id, await itemOf(c.id, '果盘'), 1, 8800)).status).toBe(201);
  });

  await step('一张券抵几项、面值不够：按金额摊到各项，分毫不多不少，能退的合计正好是客人付的现金', async () => {
    const v = await enter(['果盘', '酸梅汤', '果盘']);
    const c = await settleWithCoupon(v, { faceCents: 5000, lineIds: v.lines });
    const { items } = await options(c.id);
    expect.soft(items.reduce((n, i) => n + (i.coveredAmount ?? 0), 0)).toBe(5000);
    expect.soft(items.reduce((n, i) => n + i.remainingAmount, 0)).toBe(c.cash);
  });

  await step('结账以后改了项目的类别，照样认得是哪一项抵的', async () => {
    const v = await enter(['果盘']);
    const c = await settleWithCoupon(v, { faceCents: 8800, lineIds: v.lines });
    await ctx.sql`UPDATE service_items SET category = '小食' WHERE id = ${item['果盘']!}`;
    const fruit = await itemOf(c.id, '果盘');
    await ctx.sql`UPDATE service_items SET category = '饮品' WHERE id = ${item['果盘']!}`;
    expect.soft(fruit).toMatchObject({ category: '饮品', remainingAmount: 0 });
  });

  await step('同名项目在两个类别：抵的是哪个类别就扣哪个，另一个照退；结账后类别对调过、对不准时两个都先不退，提示走反结账', async () => {
    // 两个项目在账单上同名（后台给项目改过名字）：果盘在「饮品」，另一个在「小食」、贵一些
    const other = await addItem(ctx, { name: '大果盘', category: '小食', price: 9900 });
    await ctx.sql`UPDATE service_items SET name = '果盘' WHERE id = ${other}`;
    const v = await enter(['果盘']);
    await chargeVisit(ctx, v.id, [{ itemId: other, quantity: 1 }], 9900);
    const c = await settleWithCoupon(v, { faceCents: 8800, lineIds: v.lines });
    const fruits = async () => Object.fromEntries((await options(c.id)).items.filter((i) => i.name === '果盘').map((i) => [i.category, i]));
    const now = await fruits();
    expect.soft([now['饮品']!.remainingAmount, now['小食']!.remainingAmount]).toEqual([0, 9900]);
    await ctx.sql`UPDATE service_items SET category = '小食' WHERE id = ${item['果盘']!}`;
    const moved = await fruits();
    await refused(c.id, moved['饮品']!, 1, 8800, '团购券');
    await ctx.sql`UPDATE service_items SET category = '饮品' WHERE id = ${item['果盘']!}`;
    await ctx.sql`UPDATE service_items SET name = '大果盘' WHERE id = ${other}`;
    expect.soft(moved['小食']!.coverUnsure).toBe(true);
    expect((await refund(c.id, now['小食']!, 1, 9900)).status).toBe(201);
  });

  await step('通用代金券没写抵哪一项：照旧每项按实收退，只受收过的现金限制；原来的核对字段不变', async () => {
    const v = await enter(['果盘']);
    const c = await settleWithCoupon(v, { faceCents: 8800 });
    const o = await options(c.id);
    expect(o.items.every((i) => i.remainingAmount === i.amount - i.discount)).toBe(true);
    expect(o.nonRefundable).toEqual([{ method: 'coupon', amount: 8800 }]);
    expect((await refund(c.id, o.items.find((i) => i.name === '果盘')!, 1, 8800)).status).toBe(201);
  });

  await step('抵过的单照常能反结账（更正的去路），券跟着退回', async () => {
    const v = await enter(['果盘']);
    const c = await settleWithCoupon(v, { faceCents: 8800, lineIds: v.lines });
    const r = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${c.id}/void`, { reason: '果盘没上，改单重结' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [g] = await ctx.sql<{ status: string }[]>`SELECT status FROM visit_group_buys WHERE visit_id = ${v.id}`;
    expect(g!.status).toBe('active');
  });
  await frontdeskChecksOk(ctx);
});

test('次卡抵掉的项目不能退成现金，付了现金的照退', async ({ step }) => {
  const type = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/count-card-types', { name: '足疗 5 次卡', itemIds: [item['足疗']], uses: 5, price: 75_000, validDays: 365 })).body[0];
  const memberId = (await createMember(ctx, '次卡会员', '13955550001')).id;
  const sold = await api(ctx.app, ctx.clerk, 'POST', '/api/count-cards', {
    clientKey: randomUUID(),
    memberId,
    typeId: type.id,
    expectedVersion: type.version,
    expectedPrice: type.price,
    method: 'cash',
  });
  expect(sold.status, JSON.stringify(sold.body)).toBe(200);
  const cardId = sold.body.card.id as number;
  const settleWithCard = async (names: string[], uses: number) => {
    const v = await enter(names, { memberId });
    const total = (await checkoutPreview(ctx, [v.id])).totalAmount;
    const c = await postCheckout(ctx, [v.id], total, [
      { method: 'count_card', cardId, uses, amount: 19800 * uses },
      { method: 'cash', amount: total - 19800 * uses },
    ]);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    return { id: c.body.id as number, cash: total - 19800 * uses };
  };

  await step('抵掉的足疗退现金被拒，次数不变；门票照退', async () => {
    const c = await settleWithCard(['足疗'], 1);
    const foot = await itemOf(c.id, '足疗');
    expect.soft(foot).toMatchObject({ amount: 19800, remainingAmount: 0, covered: [{ method: 'count_card', amount: 19800 }] });
    await refused(c.id, foot, 1, 19800, '次卡');
    expect((await refund(c.id, await itemOf(c.id, '门票'), 1, c.cash)).status).toBe(201);
    const [card] = await ctx.sql<{ remaining: number }[]>`SELECT remaining FROM count_cards WHERE id = ${cardId}`;
    expect(card!.remaining).toBe(4);
  });

  await step('两份足疗一份次卡、一份付现金：退一份照原价，第二份被拒', async () => {
    const c = await settleWithCard(['足疗', '足疗'], 1);
    const foot = await itemOf(c.id, '足疗');
    expect.soft(defaultRefundAmount(foot, 1)).toBe(19800);
    expect((await refund(c.id, foot, 1, 19800)).status).toBe(201);
    await refused(c.id, foot, 1, 19800, '次卡');
  });

  await step('卡能抵的项目对不上当时记的金额时不猜：照旧按实收退', async () => {
    const c = await settleWithCard(['足疗'], 1);
    await ctx.sql`UPDATE count_cards SET item_ids = ${[item['果盘']!]}::bigint[] WHERE id = ${cardId}`;
    const foot = await itemOf(c.id, '足疗');
    await ctx.sql`UPDATE count_cards SET item_ids = ${[item['足疗']!]}::bigint[] WHERE id = ${cardId}`;
    expect(foot.remainingAmount).toBe(19800);
  });
  await frontdeskChecksOk(ctx);
});

test('退款申请与直接开退款单同一个上限', async ({ step }) => {
  const submit = (checkoutId: number, i: { category: string; name: string }, quantity: number, amount: number) =>
    api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', { clientKey: randomUUID(), kind: 'refund', checkoutId, refund: refundBody(i, quantity, amount) });
  await step('店员替券抵的果盘申请退现金：提交时就拒，说清楚走反结账；付现金的门票照常申请、批准', async () => {
    const v = await enter(['果盘']);
    const c = await settleWithCoupon(v, { faceCents: 8800, lineIds: v.lines });
    const s = await submit(c.id, await itemOf(c.id, '果盘'), 1, 8800);
    expect.soft([s.status, s.body.error?.code]).toEqual([422, 'REFUND_EXCEEDS']);
    expect.soft(String(s.body.error?.message)).toContain('反结账');
    // 没拦住的先撤回，免得挡着下面那张
    if (s.status === 200) await api(ctx.app, ctx.clerk, 'POST', `/api/cashier-requests/${s.body.id}/cancel`, {});
    const ok = await submit(c.id, await itemOf(c.id, '门票'), 1, c.cash);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const a = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${ok.body.id}/approve`, { clientKey: randomUUID() });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
  });
  await step('升级以前提交、还没批的申请：批准时同样拒，记失效，不开退款单', async () => {
    const v = await enter(['果盘']);
    const c = await settleWithCoupon(v, { faceCents: 8800, lineIds: v.lines });
    const fruit = await itemOf(c.id, '果盘');
    const [r] = await ctx.sql<{ id: number }[]>`
      INSERT INTO cashier_requests (request_no, kind, checkout_id, payload, amount, reason, client_key, requested_by, requested_at, expires_at)
      SELECT 'SQ-OLD-0001', 'refund', ${c.id}, ${ctx.sql.json(refundBody(fruit, 1, 8800))}, 8800, '项目没做，退给客人', ${randomUUID()}, id, now(), now() + interval '1 hour'
      FROM staff WHERE username = 'clerk' RETURNING id`;
    const a = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${r!.id}/approve`, { clientKey: randomUUID() });
    expect.soft([a.status, a.body.error?.code]).toEqual([422, 'REFUND_EXCEEDS']);
    expect.soft((await api(ctx.app, duty, 'GET', `/api/cashier-requests/${r!.id}`)).body.status).toBe('expired');
    expect.soft((await options(c.id)).refunds).toEqual([]);
  });
});

test('按摩礼遇免过门票的单：退款核对带上免了哪几张票、换来它的按摩', async ({ step }) => {
  const settle = async (ids: number[]) => {
    const p = await checkoutPreview<CheckoutPreview>(ctx, ids);
    const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
    const c = await postCheckout(ctx, ids, p.totalAmount, [{ method: 'cash', amount: due }], { expectedLineDiscount: p.lineDiscountAmount });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    return { id: c.body.id as number, off: p.lineDiscountAmount ?? 0 };
  };
  await step('散客按摩 ¥1,800 免了一张门票：带上免了多少、每满多少、算进去的是哪几项；还能退多少不变，全额退要写连门票一起送的原因', async () => {
    const v = await enter(['精油推背'], { ticketTypeId: ticket['不含餐'] });
    const c = await settle([v.id]);
    expect(c.off).toBe(49900);
    const o = await options(c.id);
    const gift = { cuts: [49900], cards: [{ every: 180_000, massage: 180_000 }], items: [{ category: 'SPA', name: '精油推背', units: 1, value: 180_000, spare: 0, card: 0 }] };
    expect.soft(o.massageGift).toEqual(gift);
    const spa = o.items.find((i) => i.name === '精油推背')!;
    expect(spa.remainingAmount).toBe(180_000);
    expect((await refund(c.id, spa, 1, 180_000)).body.error?.code).toBe('REFUND_GIFT_REASON');
    expect((await refund(c.id, spa, 1, 180_000, { giftReason: '投诉安抚' })).status).toBe(201);
    // 细目照结账时的，不随退款变
    expect.soft((await options(c.id)).massageGift).toEqual(gift);
  });
  await step('同行两张都由一个人的按摩换来：记成两张', async () => {
    const a = await enter(['精油推背', '精油推背'], { ticketTypeId: ticket['不含餐'] });
    const b = await enter([], { ticketTypeId: ticket['不含餐'] });
    const c = await settle([a.id, b.id]);
    expect.soft((await options(c.id)).massageGift).toMatchObject({ cuts: [49900, 49900], cards: [{ every: 180_000, massage: 360_000 }], items: [{ units: 2, value: 360_000 }] });
  });
  await step('按摩没到门槛、没免过门票的单：没有这条提醒', async () => {
    const v = await enter(['肩颈按摩'], { ticketTypeId: ticket['不含餐'] });
    const c = await settle([v.id]);
    expect((await options(c.id)).massageGift ?? null).toBeNull();
  });
  await frontdeskChecksOk(ctx);
});

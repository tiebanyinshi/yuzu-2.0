// 反结账以后，外出、团员离场时扫码收的预付怎么办（docs/PENDING_DECISIONS.md CW23「扫码的那笔回到『没入账』」）：
// 那笔扫码的钱全抵在这张结账单上的，反结账后列进「扫码收款待处理」、交班拦着，能挂到重新结账或原路退回，两条路只成一条，钱只退一次；
// 一笔扫码由几张手牌分着用、替买单不离场的手牌付的，不整笔解开——没入账的是整笔退，会把别人那份也退掉，或退两次；已经退过一部分的也先不解开。
// 每一步都核对：账上记的微信（结账收款 + 押金收退）与扫码交易的净额对得上，不多计一次收入；前台自检、日结自检照过。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { GroupPackage, TeamLeavePlan } from '../src/shared/group-reception';
import type { PrepayQuote } from '../src/shared/tag-deposit';
import { createStaff } from '../src/server/modules/staff';
import { unsettledPayOfShift } from '../src/server/modules/pay-shift-summary';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, errCode as code, holdLock, login, PASSWORD, setup, waitForLockWaiters, type TestContext } from './helpers';
import { addItem, arriveTeam, chargeVisit, checkinTag, checkoutPreview, frontdeskChecksOk, postCheckout, seqTag, settlementChecksOk } from './desk-kit';
import { test } from './steps';

let ctx: TestContext;
let duty: string;
let today: string;
let shiftId = 0;
let fruit = 0;
let tagNo = 0;
let seq = 0;
const FRUIT = 8800;

const enter = async () => (await checkinTag(ctx, seqTag('F', ++tagNo))).id as number;
const scan = async (amountCents: number, visitIds: number[]) => {
  const authCode = `1345${String(Date.now() + ++seq).slice(-10)}5200`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', { clientKey: randomUUID(), provider: 'wechat', purpose: 'checkout', authCode, amountCents, visitIds });
  expect(r.body.status, JSON.stringify(r.body)).toBe('paid');
  return r.body.id as number;
};
const openIds = async () => ((await api(ctx.app, ctx.clerk, 'GET', '/api/pay/terminal/open')).body as { id: number }[]).map((t) => t.id);
const txOf = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/pay/terminal/${id}`)).body;
const refundTx = (id: number, clientKey = randomUUID()) => api(ctx.app, duty, 'POST', `/api/pay/terminal/${id}/refund`, { clientKey, reason: '反结账退回客人' });
const depositsOf = (visitId: number) =>
  ctx.sql<{ id: number; amount: number; status: string; refundKind: string | null; checkoutId: number | null }[]>`
    SELECT id::int AS id, amount::int AS amount, status, refund_kind, checkout_id::int AS checkout_id FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const eventsOf = (txId: number) => ctx.sql<{ action: string; kind: string; targetId: number }[]>`SELECT action, kind, target_id::int AS target_id FROM pay_tx_events WHERE tx_id = ${txId} ORDER BY id`;
const quote = async (id: number) => (await api<PrepayQuote>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}/prepay-quote`)).body.currentDueCents;
const offsets = (p: CheckoutPreview) => (p.deposits ?? []).map((d) => ({ method: d.method, amount: d.amount, ref: `押金 ${d.depositNo} 抵扣`, depositNo: d.depositNo }));

/** 锁牌外出：几张一起、一笔扫码付（payTxId 用没入账的那一笔，不带就新扫一笔） */
const away = async (ids: number[], payTxId?: number) => {
  const items = [];
  for (const visitId of ids) items.push({ visitId, amount: await quote(visitId) });
  const sum = items.reduce((n, i) => n + i.amount, 0);
  const tx = payTxId ?? (await scan(sum, ids));
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/away-locks/batch', {
    clientKey: randomUUID(),
    minutes: null,
    keepAt: '前台',
    items,
    payments: [{ method: 'wechat', amount: sum, ref: '', payTxId: tx }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { tx, sum, items };
};
const settle = async (ids: number[], payments?: (p: CheckoutPreview) => unknown[]) => {
  const p = await checkoutPreview(ctx, ids);
  const c = await postCheckout(ctx, ids, p.totalAmount, payments ? payments(p) : offsets(p));
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  return c.body.id as number;
};
const voidRaw = (id: number, extra: object = {}) => api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${id}/void`, { reason: '收错了', ...extra });
const voidIt = async (id: number, extra: object = {}) => {
  const v = await voidRaw(id, extra);
  expect(v.status, JSON.stringify(v.body)).toBe(200);
};
const payAgain = (id: number, sum: number, payTxId: number) => postCheckout(ctx, [id], sum, [{ method: 'wechat', amount: sum, ref: '', payTxId }]);
const slip = async (checkoutId: number, amount: number) => {
  const o = (await api(ctx.app, duty, 'GET', `/api/frontdesk/checkouts/${checkoutId}/refund-options`)).body as { items: { category: string; name: string; remainingAmount: number }[] };
  const items = [];
  let left = amount;
  for (const i of o.items) {
    const take = Math.min(left, i.remainingAmount);
    if (take > 0) items.push({ category: i.category, name: i.name, quantity: 0, amount: take });
    left -= take;
  }
  return api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${checkoutId}/refunds`, {
    clientKey: randomUUID(),
    reason: '服务补偿',
    items,
    payments: [{ method: 'wechat', amount, viaTerminal: true }],
  });
};
const sumOf = (rows: { method: string; amount: number }[]) => rows.filter((r) => r.method === 'wechat').reduce((n, r) => n + Number(r.amount), 0);
/** 今天的微信：账上记的净额（结账收款 − 反结账 − 退款单 + 收押金 − 退押金）、营业额净额，扫码交易的净额（到账 − 已退）；顺带核对日结自检 */
const wechat = async () => {
  const { business, deposits } = await settlementChecksOk(ctx, today);
  const [ch] = await ctx.sql<{ net: number }[]>`SELECT coalesce(sum(amount_cents - refund_cents), 0)::int AS net FROM pay_transactions WHERE status = 'paid'`;
  return {
    book: sumOf(business.byMethod) - sumOf(business.refunds.byMethod) + sumOf(deposits.received) - sumOf(deposits.refunded),
    revenue: business.net - business.refunds.total,
    channel: ch!.net,
  };
};
type Wechat = Awaited<ReturnType<typeof wechat>>;
const diff = (a: Wechat, b: Wechat) => ({ book: b.book - a.book, revenue: b.revenue - a.revenue, channel: b.channel - a.channel });
const unconsumed = async () => (await unsettledPayOfShift(ctx.sql, shiftId)).unconsumed;

beforeAll(async () => {
  ctx = await setup();
  // 按「今天」的日结比前后的数，跑到一半不能过营业日切换点
  await pinBusinessDayAwayFromNow(ctx);
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  for (const prefix of ['F', 'T']) expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix, from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  fruit = await addItem(ctx, { name: '果盘', category: '饮品', price: FRUIT });
  const s = await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 });
  shiftId = (await api(ctx.app, ctx.clerk, 'GET', '/api/shifts/current')).body.shift.id;
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 0 });
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
}, 60_000);
afterAll(async () => ctx?.close());

test('外出扫码付的，结账抵掉以后反结账', async ({ step }) => {
  await step('列进待处理、交班拦着、不让客人再付一次；原路退回以后账平，同一笔退不了第二次，也不能再入账', async () => {
    const before = await wechat();
    const held = await unconsumed();
    const v = await enter();
    await chargeVisit(ctx, v, [{ itemId: fruit, quantity: 1 }], FRUIT);
    const { tx, sum } = await away([v]);
    await voidIt(await settle([v]));
    expect(diff(before, await wechat())).toEqual({ book: 0, revenue: 0, channel: sum });
    await frontdeskChecksOk(ctx);

    expect(await openIds()).toContain(tx);
    expect(await txOf(tx)).toMatchObject({ consumed: null, refundCents: 0, amountCents: sum });
    expect(await unconsumed()).toBe(held + 1);
    expect(await eventsOf(tx)).toEqual([
      { action: 'consume', kind: 'away_lock', targetId: v },
      { action: 'release', kind: 'away_lock', targetId: v },
    ]);
    // 原来那张预付不回到押着（重结由那时结的人重新收），单独退也退不了
    const [d] = await depositsOf(v);
    expect(d).toMatchObject({ amount: sum, status: 'refunded', refundKind: 'checkout' });
    expect((await checkoutPreview(ctx, [v])).deposits ?? []).toEqual([]);
    expect(code(await api(ctx.app, duty, 'POST', `/api/frontdesk/deposits/${d!.id}/refund`, { clientKey: randomUUID() }))).toBe('DEPOSIT_REFUNDED');
    // 那笔还没处理，又收现金：拦（不然客人付两次）
    expect(code(await postCheckout(ctx, [v], sum, [{ method: 'cash', amount: sum }]))).toBe('PAY_TX_PENDING');
    const shift = (await api(ctx.app, ctx.clerk, 'GET', `/api/shifts/${shiftId}`)).body;
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/shifts/${shiftId}/close`, { countedCash: shift.summary.cash.expected, expectedCash: shift.summary.cash.expected }))).toBe('PAY_UNSETTLED');

    const key = randomUUID();
    const back = await refundTx(tx, key);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({ refundCents: sum, refunds: [{ status: 'done', amountCents: sum }] });
    expect((await refundTx(tx, key)).body.refunds).toHaveLength(1);
    expect(code(await refundTx(tx))).toBe('PAY_TX_REFUNDED');
    expect(code(await payAgain(v, sum, tx))).toBe('PAY_TX_REFUNDED');
    expect(await openIds()).not.toContain(tx);
    expect(await unconsumed()).toBe(held);
    expect(diff(before, await wechat())).toEqual({ book: 0, revenue: 0, channel: 0 });
    // 退完了能收现金结掉：收入只有这一次
    expect((await postCheckout(ctx, [v], sum, [{ method: 'cash', amount: sum }])).status).toBe(200);
    expect(diff(before, await wechat())).toEqual({ book: 0, revenue: sum, channel: 0 });
    await frontdeskChecksOk(ctx);
  });

  await step('挂到重新结账：客人不用再付；之后只能开退款单原路退，退满就退不了，再反结账照旧解开', async () => {
    const before = await wechat();
    const v = await enter();
    const { tx, sum } = await away([v]);
    await voidIt(await settle([v]));
    expect((await checkoutPreview(ctx, [v])).totalAmount).toBe(sum);
    const again = await payAgain(v, sum, tx);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await txOf(tx)).toMatchObject({ consumed: { kind: 'checkout', id: again.body.id }, refundCents: 0 });
    expect(diff(before, await wechat())).toEqual({ book: sum, revenue: sum, channel: sum });
    expect(code(await refundTx(tx))).toBe('PAY_TX_USED');
    // 原来那张预付抵在作废的单上，不能再从「还能原路退多少」里扣一遍
    const r = await slip(again.body.id, 1000);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const rest = await slip(again.body.id, sum - 1000);
    expect(rest.status, JSON.stringify(rest.body)).toBe(201);
    expect(await txOf(tx)).toMatchObject({ refundCents: sum });
    expect((await api(ctx.app, duty, 'GET', `/api/frontdesk/checkouts/${again.body.id}/refund-options`)).body.blocked?.code).toBe('REFUND_NOTHING_LEFT');
    expect(diff(before, await wechat())).toEqual({ book: 0, revenue: 0, channel: 0 });
    await frontdeskChecksOk(ctx);

    // 重新结的那张没退过款、又反结账：照结账时直接扫的一样解开
    const w = await enter();
    const b = await away([w]);
    await voidIt(await settle([w]));
    const second = await payAgain(w, b.sum, b.tx);
    await voidIt(second.body.id);
    expect(await openIds()).toContain(b.tx);
    expect((await refundTx(b.tx)).body.refundCents).toBe(b.sum);
    expect(diff(before, await wechat())).toEqual({ book: 0, revenue: 0, channel: 0 });
  });

  await step('同时点「原路退回」和「重新结账」：只成一条；两台机器同时退：只退一次', async () => {
    for (const first of ['refund', 'checkout'] as const) {
      const v = await enter();
      const { tx, sum } = await away([v]);
      await voidIt(await settle([v]));
      const release = await holdLock(ctx.sql, (t) => t`SELECT id FROM pay_transactions WHERE id = ${tx} FOR UPDATE`);
      const run = { refund: () => refundTx(tx), checkout: () => payAgain(v, sum, tx) };
      const a = run[first]();
      await waitForLockWaiters(ctx.sql, 1);
      const b = run[first === 'refund' ? 'checkout' : 'refund']();
      await waitForLockWaiters(ctx.sql, 2);
      await release();
      const [ra, rb] = await Promise.all([a, b]);
      expect([ra.status, rb.status], JSON.stringify([ra.body, rb.body])).toEqual([200, 409]);
      const t = await txOf(tx);
      if (first === 'refund') expect(t).toMatchObject({ consumed: null, refundCents: sum });
      else expect(t).toMatchObject({ consumed: { kind: 'checkout' }, refundCents: 0 });
    }
    const v = await enter();
    const { tx, sum } = await away([v]);
    await voidIt(await settle([v]));
    const twice = await Promise.all([refundTx(tx), refundTx(tx)]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await txOf(tx)).refundCents).toBe(sum);
  });

  await step('解开的那笔又拿去锁牌外出、结账抵掉、再反结账：照样解开（上一次那张作废的单不算还在用）', async () => {
    const v = await enter();
    const { tx, sum } = await away([v]);
    await voidIt(await settle([v]));
    await away([v], tx);
    expect(await openIds()).not.toContain(tx);
    expect((await depositsOf(v)).map((d) => d.status)).toEqual(['refunded', 'held']);
    await voidIt(await settle([v]));
    expect(await openIds()).toContain(tx);
    expect((await refundTx(tx)).body.refundCents).toBe(sum);
  });

  await step('收银员提的反结账申请批准了，同样解开', async () => {
    const v = await enter();
    const { tx, sum } = await away([v]);
    const checkoutId = await settle([v]);
    const asked = await api(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', { clientKey: randomUUID(), kind: 'void', checkoutId, reason: '收错了' });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const approved = await api(ctx.app, duty, 'POST', `/api/cashier-requests/${asked.body.id}/approve`, { clientKey: randomUUID() });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(await openIds()).toContain(tx);
    expect((await refundTx(tx)).body.refundCents).toBe(sum);
  });

  await step('几张牌一笔扫码、同一张单结的：这笔钱全在这张单上，整笔解开', async () => {
    const [a, b] = [await enter(), await enter()];
    const { tx, sum } = await away([a, b]);
    await voidIt(await settle([a, b]));
    expect(await openIds()).toContain(tx);
    expect((await refundTx(tx)).body.refundCents).toBe(sum);
  });
});

test('团员离场扫码付的，团队一起结账以后反结账：列进待处理，能挂回重新结账', async () => {
  const before = await wechat();
  const pk = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
    defaultPayMode: 'partial_self',
    code: 'VOID-A',
    name: '门票挂主',
    rules: { coverTicket: true, includedCategories: [] },
  });
  expect(pk.status, JSON.stringify(pk.body)).toBe(200);
  const packageId = pk.body.find((p) => p.code === 'VOID-A')!.id;
  const { visits: v } = await arriveTeam(ctx, { businessDate: today, teamName: '扫码团', expectedCount: 3, packageId }, ['T011', 'T012', 'T013']);
  await chargeVisit(ctx, v.T012!, [{ itemId: fruit, quantity: 1 }], FRUIT);
  const { plan } = (await api<{ plan: TeamLeavePlan }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/team-leave-plan?ids=${v.T012!}`)).body;
  const s = plan.splits[0]!;
  const tx = await scan(FRUIT, [v.T012!]);
  const left = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.T012!}/team-leave`, {
    clientKey: randomUUID(),
    expectedMaster: s.masterAmount,
    expectedSelf: s.selfAmount,
    payments: [{ method: 'wechat', amount: FRUIT, ref: '', payTxId: tx }],
  });
  expect(left.status, JSON.stringify(left.body)).toBe(200);
  const ids = [v.T011!, v.T012!, v.T013!];
  const total = (await checkoutPreview(ctx, ids)).totalAmount;
  const id = await settle(ids, (p) => [...offsets(p), { method: 'cash', amount: p.totalAmount - FRUIT }]);
  await voidIt(id, { refundShiftId: shiftId });
  expect(await openIds()).toContain(tx);
  expect(await eventsOf(tx)).toEqual([
    { action: 'consume', kind: 'team_leave', targetId: v.T012 },
    { action: 'release', kind: 'team_leave', targetId: v.T012 },
  ]);
  expect(diff(before, await wechat())).toEqual({ book: 0, revenue: 0, channel: FRUIT });
  const again = await postCheckout(ctx, ids, total, [
    { method: 'wechat', amount: FRUIT, ref: '', payTxId: tx },
    { method: 'cash', amount: total - FRUIT },
  ]);
  expect(again.status, JSON.stringify(again.body)).toBe(200);
  expect(diff(before, await wechat())).toEqual({ book: FRUIT, revenue: total, channel: FRUIT });
  expect(code(await refundTx(tx))).toBe('PAY_TX_USED');
  await frontdeskChecksOk(ctx);
});

test('不能整笔解开的照旧不动', async ({ step }) => {
  await step('一笔扫码两张牌分着用，只反结账一张：另一张押着的照样抵，谁也不能把整笔退走；两张先后都反结账了也不解开', async () => {
    const [a, b] = [await enter(), await enter()];
    const { tx, items } = await away([a, b]);
    const used = { kind: 'away_lock', id: a };
    const ca = await settle([a]);
    await voidIt(ca);
    expect((await depositsOf(b))[0]).toMatchObject({ status: 'held', amount: items[1]!.amount });
    expect(await txOf(tx)).toMatchObject({ consumed: used, refundCents: 0 });
    expect(code(await refundTx(tx))).toBe('PAY_TX_USED');
    expect(code(await payAgain(a, items[0]!.amount, tx))).toBe('PAY_TX_USED');
    // B 那份照样抵自己的账，抵掉以后 A 重结、再反结账也不解开
    const cb = await settle([b]);
    expect(await txOf(tx)).toMatchObject({ consumed: used, refundCents: 0 });
    await voidIt(cb);
    expect(await txOf(tx)).toMatchObject({ consumed: used, refundCents: 0 });
    expect(code(await refundTx(tx))).toBe('PAY_TX_USED');
    expect((await eventsOf(tx)).map((e) => e.action)).toEqual(['consume']);
    await frontdeskChecksOk(ctx);
  });

  await step('结账时多出来的已经原路退过一部分：先不解开，点原路退回照旧被拒', async () => {
    const v = await enter();
    const { tx, sum } = await away([v]);
    const id = await settle([v], (p) => [
      { ...offsets(p)[0]!, amount: sum - 100 },
      { method: 'cash', amount: 100 },
    ]);
    expect(await txOf(tx)).toMatchObject({ refundCents: 100 });
    await voidIt(id, { refundShiftId: shiftId });
    expect(await txOf(tx)).toMatchObject({ consumed: { kind: 'away_lock' }, refundCents: 100 });
    expect(code(await refundTx(tx))).toBe('PAY_TX_USED');
  });

  await step('买单不离场替别的牌付的：还押着照旧不能反结账；那张牌抵掉又反结账，也不解开', async () => {
    const [a, b] = [await enter(), await enter()];
    const due = (await checkoutPreview(ctx, [a])).totalAmount;
    const stay = await quote(b);
    const tx = await scan(due + stay, [a, b]);
    const first = await postCheckout(ctx, [a], due, [{ method: 'wechat', amount: due + stay, ref: '', payTxId: tx }], { stays: [{ visitId: b, amount: stay }] });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const used = { kind: 'checkout', id: first.body.id };
    expect(code(await voidRaw(first.body.id))).toBe('STAY_PREPAY_LINKED');
    expect((await depositsOf(b))[0]).toMatchObject({ status: 'held', amount: stay });
    await voidIt(await settle([b]));
    expect(await txOf(tx)).toMatchObject({ consumed: used, refundCents: 0 });
    expect(code(await refundTx(tx))).toBe('PAY_TX_USED');
    expect(code(await voidRaw(first.body.id))).toBe('STAY_PREPAY_LINKED');
    await frontdeskChecksOk(ctx);
  });

  await step('付款人那张单整张退款：只退他自己的，替别的牌付的那份不从这里退走', async () => {
    const [a, b] = [await enter(), await enter()];
    const due = (await checkoutPreview(ctx, [a])).totalAmount;
    const stay = await quote(b);
    const big = await scan(due - 100 + stay, [a, b]);
    const small = await scan(100, [a, b]);
    const pays = [
      { method: 'wechat', amount: 100, ref: '', payTxId: small },
      { method: 'wechat', amount: due - 100 + stay, ref: '', payTxId: big },
    ];
    const c = await postCheckout(ctx, [a], due, pays, { stays: [{ visitId: b, amount: stay }] });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const all = await slip(c.body.id, due);
    expect(all.status, JSON.stringify(all.body)).toBe(201);
    expect([(await txOf(big)).refundCents, (await txOf(small)).refundCents]).toEqual([due - 100, 100]);
    expect((await depositsOf(b))[0]).toMatchObject({ status: 'held', amount: stay });
    await settle([b]);
    expect((await txOf(big)).refundCents).toBe(due - 100);
  });
});

// 8.3.34 团购券收款前登记（I19；docs/CASHIER_V8326.md 第 21 节）：
//   · 登记：通用代金券抵整单、抵门票、抵账单上的几项；抵多少按此刻的账单算（面值与能抵的较小的那个，不截断面值）；
//     同一张券不能登记两次、不能再手输；同一项不能被两张券抵；原样重提只登记一次；撤掉要写原因，撤掉以后能再登记；
//   · 结账：每张登记都要带上（holdId、金额与此刻算的一样），漏带、金额不对、用不上的拒绝；结了的登记变「已用」，
//     团购券记下它抵的那几项（bound_line_ids）；抵过的项目不再打会员折扣、不再用店内券（结账核对的 discountBase 扣掉它）；
//   · 反结账：登记回到「登记着」，可以重结；
//   · 平台验券：一张券码几个平台都试（auto-prepare），只认得的那家给出来。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { VisitDetail } from '../src/shared/frontdesk';
import { applyGroupBuys, withBenefit, type GroupBuyHold } from '../src/shared/group-buy';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;
let itemId = 0;

const enter = async () => {
  tagNo += 1;
  const tagCode = `G${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0] as { id: number; tagCode: string };
};
const post = async (visitId: number, quantity = 1) => {
  const r = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity }], expectedTotal: 8800 * quantity });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.lines.filter((l) => l.status === 'active').at(-1)!.id;
};
const hold = (visitId: number, body: Record<string, unknown>, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/group-buys`, { clientKey: key, platform: 'meituan', dealName: '双人套餐', ...body });
const remove = (holdId: number, reason = '客人不用了') => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/group-buys/${holdId}/remove`, { clientKey: randomUUID(), reason });
const preview = async (ids: number[]) => {
  const r = await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const checkout = (ids: number[], expectedTotal: number, payments: unknown[]) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: ids, expectedTotal, payments });
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
/** 收款里的那一笔团购券（照结账核对算好的） */
const held = (p: CheckoutPreview) => (p.groupBuys ?? []).map((h) => ({ method: 'coupon', platform: h.platform, code: h.code, dealName: h.dealName, amount: h.amount, holdId: h.id }));
const due = (p: CheckoutPreview) => p.totalAmount - (p.lineDiscountAmount ?? 0);

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '果盘', category: '饮品', price: 8800 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '果盘').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx?.close());

describe('每张抵多少（纯函数）', () => {
  const h = (id: number, faceCents: number, extra: Partial<GroupBuyHold> = {}): GroupBuyHold => ({
    id,
    visitId: 1,
    tagCode: 'G001',
    platform: 'meituan',
    code: `CODE00${id}`,
    dealName: '',
    faceCents,
    coverTicket: false,
    lineIds: null,
    verificationId: null,
    createdByName: '',
    createdAt: '',
    ...extra,
  });
  it('先算抵项目的、再按登记先后算通用的；面值比能抵的多按能抵的，不截断面值；抵不了的标出来', () => {
    const r = applyGroupBuys([h(3, 5000), h(1, 20000, { lineIds: [11] }), h(2, 3000, { coverTicket: true }), h(4, 9000)], {
      lineNet: new Map([[11, 8800]]),
      ticketNet: new Map([[1, 2000]]),
      due: 19000,
    });
    expect(r.items.map((x) => [x.id, x.amount])).toEqual([
      [1, 8800],
      [2, 2000],
      [3, 5000],
      [4, 3200],
    ]);
    expect(r.total).toBe(19000);
    const none = applyGroupBuys([h(1, 5000), h(2, 5000, { lineIds: [99] })], { lineNet: new Map(), ticketNet: new Map(), due: 3000 });
    expect(none.items.map((x) => [x.amount, !!x.problem])).toEqual([
      [3000, false],
      [0, true],
    ]);
  });
  it('会员折扣、店内券、次卡先抵，通用代金券抵剩下的（Codex #169）；收银台按选好的重算与结账同一个结果', () => {
    const holds = [h(1, 20000, { lineIds: [11] }), h(2, 10000)];
    const o = { lineNet: new Map([[11, 8800]]), ticketNet: new Map<number, number>(), due: 10000 + 8800 };
    // 没用会员折扣：通用的抵 10000（正好抵完）；用了 1000 的会员折扣：通用的只抵 9000，收款合计还是应收
    expect(applyGroupBuys(holds, o).items.map((x) => x.amount)).toEqual([8800, 10000]);
    const withDiscount = applyGroupBuys(holds, { ...o, benefit: 1000 });
    expect(withDiscount.items.map((x) => x.amount)).toEqual([8800, 9000]);
    expect(withDiscount.total + 1000).toBe(o.due);
    expect(withBenefit(applyGroupBuys(holds, o).items, o.due, 1000)).toEqual(withDiscount);
    // 抵完了：通用的用不上（要撤掉）
    expect(withBenefit(applyGroupBuys(holds, o).items, o.due, 10000).items.map((x) => [x.amount, !!x.problem])).toEqual([
      [8800, false],
      [0, true],
    ]);
  });
});

describe('登记、撤掉', () => {
  it('通用代金券：抵多少按应收算；结账核对里扣掉；原样重提只登记一次；同一张券不能登记两次、不能再手输', async () => {
    const v = await enter();
    await post(v.id);
    const before = await preview([v.id]);
    const key = randomUUID();
    const r = await hold(v.id, { code: 'MT0000000001', faceCents: 5000 }, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await hold(v.id, { code: 'MT0000000001', faceCents: 5000 }, key)).status).toBe(200);
    expect((await ctx.sql`SELECT 1 FROM visit_group_buys WHERE visit_id = ${v.id}`).length).toBe(1);
    const p = await preview([v.id]);
    expect(p.groupBuys).toHaveLength(1);
    expect(p.groupBuys![0]).toMatchObject({ amount: 5000, coverText: '通用代金券', problem: null });
    expect(p.groupBuyAmount).toBe(5000);
    expect(p.discountBase).toBe(due(before) - 5000);
    // 同一张券：别的手牌也不能再登记
    const other = await enter();
    expect(code(await hold(other.id, { code: 'MT0000000001', faceCents: 5000 }))).toBe('COUPON_HELD');
    // 结账时手输同一张券码：拒绝
    const op = await preview([other.id]);
    const part = Math.min(5000, due(op));
    const manual = await checkout([other.id], op.totalAmount, [
      { method: 'coupon', platform: 'meituan', code: 'MT0000000001', dealName: '', amount: part },
      ...(due(op) > part ? [{ method: 'cash', amount: due(op) - part }] : []),
    ]);
    expect(code(manual)).toBe('COUPON_HELD');
  });

  it('抵账单上的一项：抵多少不超过那一项；同一项不能被两张券抵；抵过的项不再算整单的基数', async () => {
    const v = await enter();
    const lineId = await post(v.id);
    const r = await hold(v.id, { code: 'MT0000000002', faceCents: 20000, lineIds: [lineId] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = await preview([v.id]);
    expect(p.groupBuys![0]).toMatchObject({ amount: 8800, coveredCents: 8800, faceCents: 20000, coverText: '抵 1 项' });
    expect(code(await hold(v.id, { code: 'MT0000000003', faceCents: 1000, lineIds: [lineId] }))).toBe('GROUP_BUY_COVERED');
    // 别的客人的明细不能抵
    const other = await enter();
    const otherLine = await post(other.id);
    expect(code(await hold(v.id, { code: 'MT0000000004', faceCents: 1000, lineIds: [otherLine] }))).toBe('GROUP_BUY_LINES');
  });

  it('抵门票：抵多少不超过门票；一位客人的门票只能抵一次', async () => {
    const v = await enter();
    const p0 = await preview([v.id]);
    const ticket = p0.visits[0]!.ticket!.amount;
    expect(ticket).toBeGreaterThan(0);
    expect((await hold(v.id, { code: 'MT0000000005', faceCents: ticket + 10000, coverTicket: true })).status).toBe(200);
    const p = await preview([v.id]);
    expect(p.groupBuys![0]).toMatchObject({ amount: ticket, coverText: '抵门票' });
    expect(code(await hold(v.id, { code: 'MT0000000006', faceCents: 1000, coverTicket: true }))).toBe('GROUP_BUY_COVERED');
  });

  it('撤掉要写原因；撤掉以后同一张券能再登记；历史里两条都有', async () => {
    const v = await enter();
    await post(v.id);
    await hold(v.id, { code: 'MT0000000007', faceCents: 3000 });
    const [h] = await ctx.sql<{ id: number }[]>`SELECT id FROM visit_group_buys WHERE visit_id = ${v.id}`;
    expect((await remove(h!.id, '撤')).status).toBe(400);
    const r = await remove(h!.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await preview([v.id])).groupBuys ?? []).toHaveLength(0);
    expect((await hold(v.id, { code: 'MT0000000007', faceCents: 3000 })).status).toBe(200);
    const [row] = await ctx.sql<{ status: string; removeReason: string }[]>`SELECT status, remove_reason FROM visit_group_buys WHERE id = ${h!.id}`;
    expect(row).toMatchObject({ status: 'removed', removeReason: '客人不用了' });
  });

  it('还登记着团购券的来访不能撤销（Codex #169）：先撤掉券再撤销，撤销以后同一张券能登记到别的客人', async () => {
    // 没点任何消费（门票结账时才挂上）就能登记通用券、抵门票的券；这时撤销来访不看账单，以前会把券一直占着
    const v = await enter();
    expect((await hold(v.id, { code: 'MT0000000020', faceCents: 3000 })).status).toBe(200);
    expect((await hold(v.id, { code: 'MT0000000021', faceCents: 5000, coverTicket: true })).status).toBe(200);
    const cancel = () => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/cancel`, { reason: '开错牌了' });
    const r = await cancel();
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(code(r)).toBe('GROUP_BUY_HELD');
    const [visit] = await ctx.sql<{ status: string }[]>`SELECT status FROM visits WHERE id = ${v.id}`;
    expect(visit!.status).toBe('open');
    const holds = await ctx.sql<{ id: number }[]>`SELECT id FROM visit_group_buys WHERE visit_id = ${v.id} AND status = 'active' ORDER BY id`;
    expect((await remove(holds[0]!.id)).status).toBe(200);
    expect(code(await cancel())).toBe('GROUP_BUY_HELD');
    expect((await remove(holds[1]!.id)).status).toBe(200);
    const ok = await cancel();
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const other = await enter();
    expect((await hold(other.id, { code: 'MT0000000020', faceCents: 3000 })).status).toBe(200);
    expect((await hold(other.id, { code: 'MT0000000021', faceCents: 5000, coverTicket: true })).status).toBe(200);
  });
});

describe('结账与反结账', () => {
  it('每张登记都要带上、金额要对；结了变「已用」并记下抵的项；反结账回到登记着、能重结', async () => {
    const v = await enter();
    const lineId = await post(v.id);
    await hold(v.id, { code: 'MT0000000010', faceCents: 3000, lineIds: [lineId] });
    await hold(v.id, { code: 'DY0000000011', platform: 'douyin', faceCents: 2000 });
    const p = await preview([v.id]);
    const coupons = held(p);
    const rest = due(p) - coupons.reduce((n, c) => n + c.amount, 0);
    const cash = { method: 'cash', amount: rest };
    // 漏带一张
    expect(code(await checkout([v.id], p.totalAmount, [coupons[0], { ...cash, amount: rest + coupons[1]!.amount }]))).toBe('GROUP_BUY_PENDING');
    // 金额不对
    expect(code(await checkout([v.id], p.totalAmount, [{ ...coupons[0], amount: coupons[0]!.amount - 100 }, coupons[1], { ...cash, amount: rest + 100 }]))).toBe('GROUP_BUY_CHANGED');
    const done = await checkout([v.id], p.totalAmount, [...coupons, cash]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const rows = await ctx.sql<{ status: string; couponId: number | null }[]>`SELECT status, group_buy_coupon_id AS coupon_id FROM visit_group_buys WHERE visit_id = ${v.id} ORDER BY id`;
    expect(rows.map((x) => x.status)).toEqual(['used', 'used']);
    const [g] = await ctx.sql<{ bound: string[] | null; amount: number }[]>`SELECT bound_line_ids AS bound, amount FROM group_buy_coupons WHERE id = ${rows[0]!.couponId}`;
    expect(g!.bound!.map(Number)).toEqual([lineId]);
    expect(Number(g!.amount)).toBe(3000);
    // 反结账：回到登记着
    const checkoutId = (done.body as { id: number }).id;
    const voided = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${checkoutId}/void`, { reason: '收款方式记错' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    const after = await ctx.sql<{ status: string; checkoutId: number | null }[]>`SELECT status, checkout_id FROM visit_group_buys WHERE visit_id = ${v.id} ORDER BY id`;
    expect(after.map((x) => [x.status, x.checkoutId])).toEqual([
      ['active', null],
      ['active', null],
    ]);
  });

  it('会员用店内券、再登一张抵到底的通用代金券（Codex #169）：券先抵，通用代金券抵剩下的，结得了账', async () => {
    const m = await api(ctx.app, ctx.clerk, 'POST', '/api/members', { name: '券客', phone: '19944440001' });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    const tpl = await api(ctx.app, ctx.owner, 'POST', '/api/coupons/templates', { clientKey: randomUUID(), name: '三十元券', kind: 'cash', faceValue: 3000, validity: 'days', validDays: 30 });
    expect(tpl.status, JSON.stringify(tpl.body)).toBe(200);
    const issued = await api(ctx.app, ctx.owner, 'POST', `/api/members/${m.body.id}/coupons`, { clientKey: randomUUID(), templateId: tpl.body.id, quantity: 1, reason: '老客人回馈' });
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    tagNo += 1;
    const c = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: `G${String(tagNo).padStart(3, '0')}`, zone: 'male', memberId: m.body.id }],
    });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const vid = c.body.visits[0].id as number;
    await post(vid);
    const p0 = await preview([vid]);
    // 面值正好等于应收：没用券时抵到底
    expect((await hold(vid, { code: 'MT0000000030', faceCents: due(p0) })).status).toBe(200);
    const p = await preview([vid]);
    const coupon = p.storeCoupons!.find((x) => x.usable)!;
    expect(coupon.amount).toBe(3000);
    expect(p.groupBuys![0]!.amount).toBe(due(p));
    const voucher = withBenefit(p.groupBuys!, due(p), coupon.amount).items[0]!;
    expect(voucher.amount).toBe(due(p) - 3000);
    const store = { method: 'store_coupon', code: coupon.code, amount: coupon.amount };
    // 原来的算法（通用的照旧抵到底）：收款多了 30
    expect(code(await checkout([vid], p.totalAmount, [store, ...held(p)]))).toBe('NOT_SETTLED');
    const r = await checkout([vid], p.totalAmount, [store, { ...held(p)[0], amount: voucher.amount }]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [g] = await ctx.sql<{ amount: number }[]>`SELECT g.amount FROM group_buy_coupons g JOIN visit_group_buys h ON h.group_buy_coupon_id = g.id WHERE h.visit_id = ${vid}`;
    expect(Number(g!.amount)).toBe(due(p) - 3000);
  });

  it('验过的券面值比抵的项目多（Codex #169）：结账只记抵掉的，平台对账按面值比，不报金额不一致', async () => {
    const v = await enter();
    const lineId = await post(v.id);
    const code12 = 'MT20261204Q1';
    const prep = await api(ctx.app, ctx.clerk, 'POST', '/api/platform/verify/prepare', { platform: 'meituan', code: code12 });
    expect(prep.status, JSON.stringify(prep.body)).toBe(200);
    const ver = await api(ctx.app, ctx.clerk, 'POST', '/api/platform/verify', { clientKey: randomUUID(), platform: 'meituan', code: code12, expectedFaceCents: prep.body.faceCents });
    expect(ver.status, JSON.stringify(ver.body)).toBe(201);
    expect(prep.body.faceCents).toBe(9900);
    expect((await hold(v.id, { code: code12, faceCents: 9900, lineIds: [lineId], verificationId: ver.body.id })).status).toBe(200);
    const p = await preview([v.id]);
    expect(p.groupBuys![0]!.amount).toBe(8800);
    const done = await checkout([v.id], p.totalAmount, [...held(p), { method: 'cash', amount: due(p) - 8800 }]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today as string;
    const run = await api(ctx.app, ctx.owner, 'POST', '/api/platform/recon/run', { platform: 'meituan', date: today });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    const issues = (await api(ctx.app, ctx.owner, 'GET', `/api/platform/recon?from=${today}&to=${today}`)).body.issues as { kind: string; code: string }[];
    expect(issues.filter((i) => i.code === code12)).toEqual([]);
  });
});

describe('平台验券认平台', () => {
  it('一张券码几个平台都试，只给认得的那家', async () => {
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/platform/verify/auto-prepare', { code: 'DY20261203AA' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as { candidates: { platform: string }[] }).candidates.map((c) => c.platform)).toEqual(['douyin']);
  });
});

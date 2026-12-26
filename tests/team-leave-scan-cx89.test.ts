// 团员结账离场照普通买单收（店主 2026-12-13「团队非主手牌的其他人可以正常买单离场，而且只用付他自己该付的部分」、收款方式「和普通买单完全一样」，
// docs/PENDING_DECISIONS.md CX89，迁移 943）：团员自己付的那部分在收银台扫客人付款码收——
//   · 扫的那一笔记成被这次离场用掉（consumed_kind = team_leave），预付的参考号是支付方单号、带着是哪笔扫码的钱；原样重提只记一次；
//   · 用过的不能再用（再离场、再结账都拒绝）；别的手牌扫的钱不能挪来；金额、方式对不上拒绝；同一笔写两次拒绝；
//   · 几张一起走：一笔扫码拆给几张，每张的预付都带这笔交易；主手牌最后一起结照押金抵扣；
//   · 主手牌（负责人）先走的定金不收扫码；手工登记的微信 / 支付宝照结账的开关（CX74）；
//   · 两张牌同时拿同一笔扫码离场：一张成、一张拒绝，没有半截。
//   模拟的付款码（tests/helpers.ts 的配置）：尾号 3333 到账但退款失败，其余直接成功。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview } from '@shared/checkout';
import type { VisitDetail } from '@shared/frontdesk';
import type { GroupPackage, TeamLeavePlan } from '@shared/group-reception';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { arriveTeam, teamSplit, addItem, chargeVisit } from './desk-kit';

let ctx: TestContext;
let today: string;
let fruit = 0;
let scrub = 0;
let seq = 0;
const PRICE: Record<number, number> = {};

const team = async (body: object, codes: string[]) => (await arriveTeam(ctx, { businessDate: today, ...body }, codes)).visits;
let packageId = 0;
const post = async (visitId: number, itemId: number) => {
  await chargeVisit(ctx, visitId, [{ itemId, quantity: 1 }], PRICE[itemId]!);
};
const split = async (visitId: number) => (await teamSplit(ctx, visitId))!;
const plan = async (ids: number[]) => (await api<{ plan: TeamLeavePlan }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`)).body.plan;
/** 团员结账离场：照收银台页面发的（一张不带 with） */
const leave = (p: TeamLeavePlan, payments: unknown[], key = randomUUID()) => {
  const [lead, ...rest] = p.splits;
  return api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${lead!.visitId}/team-leave`, {
    clientKey: key,
    expectedMaster: lead!.masterAmount,
    expectedSelf: lead!.selfAmount,
    ...(rest.length ? { with: rest.map((s) => ({ visitId: s.visitId, expectedMaster: s.masterAmount, expectedSelf: s.selfAmount })) } : {}),
    ...(payments.length ? { payments } : {}),
  });
};
const scan = async (amountCents: number, visitIds: number[], provider: 'wechat' | 'alipay' = 'wechat') => {
  seq += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', {
    clientKey: randomUUID(),
    provider,
    purpose: 'checkout',
    authCode: `${provider === 'wechat' ? '1345' : '2845'}${String(Date.now() + seq).slice(-10)}5200`,
    amountCents,
    visitIds,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.status).toBe('paid');
  return r.body as { id: number; outTradeNo: string; providerTradeNo: string | null };
};
const txOf = async (id: number) =>
  (await api(ctx.app, ctx.clerk, 'GET', `/api/pay/terminal/${id}`)).body as { consumed: { kind: string; id: number; docNo: string } | null; providerTradeNo: string | null };
const openIds = async () => ((await api(ctx.app, ctx.clerk, 'GET', '/api/pay/terminal/open')).body as { id: number }[]).map((t) => t.id);
const deposits = (visitId: number) =>
  ctx.sql<{ kind: string; amount: number; method: string; ref: string; payTxId: number | null; paidInCheckoutId: number | null; status: string }[]>`
    SELECT kind, amount::int AS amount, method, ref, pay_tx_id::int AS pay_tx_id, paid_in_checkout_id, status FROM tag_deposits WHERE visit_id = ${visitId} ORDER BY id`;
const leftAt = async (visitId: number) => (await ctx.sql<{ at: string | null }[]>`SELECT team_left_at AS at FROM visits WHERE id = ${visitId}`)[0]!.at;
const checkoutAll = async (ids: number[], extra: unknown[] = []) => {
  const p = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    expectedLineDiscount: p.lineDiscountAmount,
    payments: extra.length ? extra : [{ method: 'cash', amount: due }],
  });
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 1, to: 99, width: 3, zone: 'male' })).status).toBe(200);
  const item = async (name: string, category: string, price: number) => {
    const id = await addItem(ctx, { name, category, price });
    PRICE[id] = price;
    return id;
  };
  fruit = await item('果盘', '饮品', 8800);
  scrub = await item('搓澡', '洗浴', 5000);
  const pk = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
    defaultPayMode: 'partial_self',
    code: 'SCAN-A',
    name: '洗浴挂主',
    rules: { coverTicket: true, includedCategories: ['洗浴'] },
  });
  expect(pk.status, JSON.stringify(pk.body)).toBe(200);
  packageId = pk.body.find((p) => p.code === 'SCAN-A')!.id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

test('CX89 团员结账离场扫码收', async ({ step }) => {
  await step('一张：扫的码记成被这次离场用掉，预付带支付方单号与交易；原样重提只记一次；用过的不能再用', async () => {
    const v = await team({ teamName: '扫码团一', expectedCount: 3, packageId }, ['S001', 'S002', 'S003']);
    await post(v.S002!, fruit);
    await post(v.S002!, scrub);
    const p = (await plan([v.S002!]))!;
    expect(p.needPrepay).toBe(8800);
    const t = await scan(8800, [v.S002!]);
    expect(await openIds()).toContain(t.id);

    // 防并发 BK4：扫码到账了没用上、又全收现金离场的拦
    expect(code(await leave(p, [{ method: 'cash', amount: 8800, ref: '' }]))).toBe('PAY_TX_PENDING');
    expect(await leftAt(v.S002!)).toBeNull();

    const key = randomUUID();
    const pays = [{ method: 'wechat', amount: 8800, ref: '', payTxId: t.id }];
    const r = await leave(p, pays, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await leftAt(v.S002!)).not.toBeNull();
    const tx = await txOf(t.id);
    expect(tx.consumed).toMatchObject({ kind: 'team_leave', id: v.S002 });
    expect(tx.consumed!.docNo).toBeTruthy();
    expect(await openIds()).not.toContain(t.id);
    const d = await deposits(v.S002!);
    expect(d).toEqual([{ kind: 'current_bill_prepay', amount: 8800, method: 'wechat', ref: tx.providerTradeNo, payTxId: t.id, paidInCheckoutId: null, status: 'held' }]);
    // 原样重提：拿回原结果，不多记
    expect((await leave(p, pays, key)).status).toBe(200);
    expect(await deposits(v.S002!)).toHaveLength(1);

    // 用过的：别的团员再拿来离场、拿去结账都拒绝
    await post(v.S003!, fruit);
    const p3 = (await plan([v.S003!]))!;
    expect(code(await leave(p3, [{ method: 'wechat', amount: 8800, ref: '', payTxId: t.id }]))).toBe('PAY_TX_USED');
    expect(await leftAt(v.S003!)).toBeNull();
    expect(await deposits(v.S003!)).toEqual([]);

    // 主手牌最后一起结：扫码付的预付照押金抵扣
    expect((await checkoutAll([v.S001!, v.S002!, v.S003!])).status).toBe(200);
    expect((await deposits(v.S002!))[0]!.status).not.toBe('held');
    expect((await txOf(t.id)).consumed).toMatchObject({ kind: 'team_leave', id: v.S002 });
  });
  await step('对不上的都拒绝、什么都不记：别的手牌扫的、金额不对、方式不对、同一笔写两次', async () => {
    const v = await team({ teamName: '扫码团二', expectedCount: 3, packageId }, ['S011', 'S012', 'S013']);
    await post(v.S012!, fruit);
    const p = (await plan([v.S012!]))!;
    const other = await scan(8800, [v.S013!]);
    expect(code(await leave(p, [{ method: 'wechat', amount: 8800, ref: '', payTxId: other.id }]))).toBe('PAY_TX_OTHER_TAG');
    const less = await scan(8000, [v.S012!]);
    expect(code(await leave(p, [{ method: 'wechat', amount: 8800, ref: '', payTxId: less.id }]))).toBe('PAY_TX_MISMATCH');
    const ali = await scan(8800, [v.S012!], 'alipay');
    expect(code(await leave(p, [{ method: 'wechat', amount: 8800, ref: '', payTxId: ali.id }]))).toBe('PAY_TX_MISMATCH');
    const half = await scan(4400, [v.S012!]);
    expect(
      code(
        await leave(p, [
          { method: 'wechat', amount: 4400, ref: '', payTxId: half.id },
          { method: 'wechat', amount: 4400, ref: '', payTxId: half.id },
        ]),
      ),
    ).toBe('PAY_TX_USED');
    // 扫码只能是微信、支付宝
    expect(code(await leave(p, [{ method: 'cash', amount: 8800, ref: '', payTxId: half.id }]))).toBe('BAD_REQUEST');
    expect(await leftAt(v.S012!)).toBeNull();
    expect(await deposits(v.S012!)).toEqual([]);
    for (const t of [other, less, ali, half]) expect((await txOf(t.id)).consumed).toBeNull();
    // 防并发 BK4：客人身上还有别的扫码钱没退，先不让离场；退回以后，对的那笔照样能用
    const right = [{ method: 'alipay', amount: 8800, ref: '', payTxId: ali.id }];
    const pending = await leave(p, right);
    expect(pending.body).toMatchObject({ error: { code: 'PAY_TX_PENDING', details: { txs: [{ id: less.id }, { id: half.id }] } } });
    expect(await leftAt(v.S012!)).toBeNull();
    for (const t of [less, half]) expect((await api(ctx.app, ctx.owner, 'POST', `/api/pay/terminal/${t.id}/refund`, { clientKey: randomUUID(), reason: '多扫的退回' })).status).toBe(200);
    expect((await leave(p, right)).status).toBe(200);
  });
  await step('几张一起走：一笔扫码拆给几张、每张都带这笔交易；加现金；主手牌最后一起结抵扣', async () => {
    const v = await team({ teamName: '扫码团三', expectedCount: 4, packageId }, ['S021', 'S022', 'S023', 'S024']);
    await post(v.S022!, fruit);
    await post(v.S023!, fruit);
    const p = (await plan([v.S022!, v.S023!]))!;
    expect(p.needPrepay).toBe(17600);
    const t = await scan(10000, [v.S022!, v.S023!]);
    const r = await leave(p, [
      { method: 'wechat', amount: 10000, ref: '', payTxId: t.id },
      { method: 'cash', amount: 7600, ref: '' },
    ]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const trade = (await txOf(t.id)).providerTradeNo;
    expect(await deposits(v.S022!)).toEqual([{ kind: 'current_bill_prepay', amount: 8800, method: 'wechat', ref: trade, payTxId: t.id, paidInCheckoutId: null, status: 'held' }]);
    expect(await deposits(v.S023!)).toEqual([
      { kind: 'current_bill_prepay', amount: 1200, method: 'wechat', ref: trade, payTxId: t.id, paidInCheckoutId: null, status: 'held' },
      { kind: 'current_bill_prepay', amount: 7600, method: 'cash', ref: '', payTxId: null, paidInCheckoutId: null, status: 'held' },
    ]);
    expect((await txOf(t.id)).consumed).toMatchObject({ kind: 'team_leave', id: v.S022 });
    expect((await checkoutAll([v.S021!, v.S022!, v.S023!, v.S024!])).status).toBe(200);
    expect([...(await deposits(v.S022!)), ...(await deposits(v.S023!))].every((d) => d.status !== 'held')).toBe(true);
  });
  await step('主手牌（负责人）先走的定金不收扫码；手工登记的微信照结账的开关（CX74）', async () => {
    const v = await team({ teamName: '扫码团四', expectedCount: 3, packageId }, ['S031', 'S032', 'S033']);
    await post(v.S031!, fruit);
    const m = await split(v.S031!);
    expect(m.master).toBe(true);
    expect(m.needPrepay).toBeGreaterThan(0);
    const t = await scan(m.needPrepay, [v.S031!]);
    const boss = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.S031!}/team-leave`, {
      clientKey: randomUUID(),
      expectedMaster: m.masterAmount,
      expectedSelf: m.selfAmount,
      payments: [{ method: 'wechat', amount: m.needPrepay, ref: '', payTxId: t.id }],
    });
    expect(code(boss)).toBe('TEAM_LEAVE_SCAN_MASTER');
    expect((await txOf(t.id)).consumed).toBeNull();

    // 扫码通道正常、不许手工登记：团员手工登记的微信拒绝，现金照收
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { manualScanPayBlock: true })).status).toBe(200);
    try {
      await post(v.S032!, fruit);
      const p = (await plan([v.S032!]))!;
      expect(code(await leave(p, [{ method: 'wechat', amount: 8800, ref: '4200001234567890' }]))).toBe('MANUAL_SCAN_PAY_BLOCKED');
      expect(await leftAt(v.S032!)).toBeNull();
      expect((await leave(p, [{ method: 'cash', amount: 8800, ref: '' }])).status).toBe(200);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { manualScanPayBlock: false })).status).toBe(200);
    }
  });
  await step('两张牌同时拿同一笔扫码离场：一张成、一张拒绝，拒绝的那张没留下半截', async () => {
    const v = await team({ teamName: '扫码团五', expectedCount: 3, packageId }, ['S041', 'S042', 'S043']);
    await post(v.S042!, fruit);
    await post(v.S043!, fruit);
    const t = await scan(8800, [v.S042!, v.S043!]);
    const [p2, p3] = [(await plan([v.S042!]))!, (await plan([v.S043!]))!];
    const both = await Promise.all([p2, p3].map((p) => leave(p, [{ method: 'wechat', amount: 8800, ref: '', payTxId: t.id }])));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const lost = both[0]!.status === 200 ? v.S043! : v.S042!;
    const won = lost === v.S042 ? v.S043! : v.S042!;
    expect(code(both.find((r) => r.status === 409)!)).toBe('PAY_TX_USED');
    expect(await leftAt(lost)).toBeNull();
    expect(await deposits(lost)).toEqual([]);
    expect(await deposits(won)).toHaveLength(1);
    expect((await txOf(t.id)).consumed).toMatchObject({ kind: 'team_leave', id: won });
  });
  await step('11 位团员各自付了先走，主手牌最后一起结：11 笔预付抵扣不占「收款最多 10 笔」；新收的照旧最多 10 笔', async () => {
    const codes = Array.from({ length: 12 }, (_, i) => `S${String(51 + i).padStart(3, '0')}`);
    const v = await team({ teamName: '扫码团六', expectedCount: 12, packageId }, codes);
    const [lead, ...rest] = codes.map((c) => v[c]!);
    for (const id of rest) {
      await post(id, fruit);
      expect((await leave((await plan([id]))!, [{ method: 'cash', amount: 8800, ref: '' }])).status).toBe(200);
    }
    const ids = [lead!, ...rest];
    const p = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;
    const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
    const offsets = (p.deposits ?? []).map((d) => ({ method: d.method, amount: d.amount, ref: `预付 ${d.depositNo} 抵扣`, depositNo: d.depositNo }));
    expect(offsets).toHaveLength(11);
    // 不带押金单号的是新收的钱：照旧最多 10 笔
    const many = await checkoutAll(ids, [...offsets.map(({ depositNo: _no, ...x }) => x), { method: 'cash', amount: due - 11 * 8800 }]);
    expect(many.status).toBe(400);
    expect(JSON.stringify(many.body)).toContain('收款最多 10 笔');
    // 原来连抵扣一起数，整团结不了账
    const r = await checkoutAll(ids, [...offsets, { method: 'cash', amount: due - 11 * 8800 }]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    for (const id of rest) expect((await deposits(id)).map((d) => d.status)).toEqual(['refunded']);
  });
});

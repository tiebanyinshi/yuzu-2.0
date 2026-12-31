// 2026-12-31 收银台大团（> 30 人，对齐发卡台 500 人）全链路真实库集成测试：
//   · 复现 55 人同行大团：中栏按 30 张分片读取全部明细与会员可用储值；单次超 30 张仍受保护返回 400；
//   · POST / GET 结账核对预览、POST / GET 汇总预付报价、批量单张预付报价、拆单预付、只看餐饮、券核对均支持 > 30 张并拦 > 500 张；
//   · 55 张结账锁单 / 当场授权解锁、55 张整单减免（含当场授权）、35 张批量外出、代付/团员离场核对均放开至 500 张；
//   · 55 人大团合并结账（含 35 笔预付抵扣 + 整单减免 + 现金补齐）校验账平、状态结清、自检通过，并验证反结账可整团恢复在店。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutDetail, CheckoutPreview } from '../src/shared/checkout';
import { MAX_BATCH_VISITS, MAX_GROUP_CHECKOUT_VISITS, type VisitBatchItem, type VisitDetail } from '../src/shared/frontdesk';
import type { PrepayQuote } from '../src/shared/tag-deposit';
import { splitVisitBatches } from '../src/client/features/frontdesk/visitBatchPlan';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, createMember, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';
import { addItem, frontdeskChecksOk } from './desk-kit';

let ctx: TestContext;
let itemId = 0;
let ticketId = 0;

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  itemId = await addItem(ctx, { name: '大团足浴', category: '足疗', price: 19800 });
  const types = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body as { id: number; name: string }[];
  ticketId = types.find((t) => t.name === '全日自助餐')?.id ?? types[0]!.id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await ctx?.close();
});

test('55 人同行大团：收银台全链路读取、核对、授权、调整、锁单、外出与合并结账', { timeout: 60_000 }, async ({ step }) => {
  const GROUP_SIZE = 55;
  const DEPOSIT_COUNT = 35;
  const overIds = Array.from({ length: MAX_GROUP_CHECKOUT_VISITS + 1 }, (_, i) => i + 1);
  let visits: { id: number; tagCode: string }[] = [];
  let ids: number[] = [];
  let memberAId = 0;
  let memberBId = 0;

  await step('发卡台一次接待 55 人同行大团（含第 1 张和第 45 张两位会员）并挂项目', async () => {
    const mA = await createMember(ctx, '大团会员甲');
    const mB = await createMember(ctx, '大团会员乙');
    memberAId = mA.id;
    memberBId = mB.id;
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(memberAId, 50000))).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/recharges', rechargeBody(memberBId, 80000))).status).toBe(200);

    const guests = Array.from({ length: GROUP_SIZE }, (_, i) => ({
      tagCode: `G${String(i + 1).padStart(3, '0')}`,
      zone: 'male' as const,
      ticketTypeId: ticketId,
      ...(i === 0 ? { memberId: memberAId } : i === 44 ? { memberId: memberBId } : {}),
    }));
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    visits = r.body.visits as { id: number; tagCode: string }[];
    ids = visits.map((v) => v.id);
    expect(ids).toHaveLength(GROUP_SIZE);

    // 给前 3 张和最后 2 张挂项目，验证中栏分片读回明细完整
    for (const idx of [0, 1, 2, 44, 54]) {
      const p = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${ids[idx]}/charges`, {
        clientKey: randomUUID(),
        lines: [{ itemId, quantity: 1 }],
        expectedTotal: 19800,
      });
      expect(p.status, JSON.stringify(p.body)).toBe(200);
    }
  });

  await step('中栏分片读取 GET /api/frontdesk/visits/batch：整组 55 张分 2 批全部读出，单次超 30 仍 400 保护', async () => {
    // 单次塞 55 张仍受 MAX_BATCH_VISITS=30 保护
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/batch?ids=${ids.join(',')}&includeHistory=0`)).status).toBe(400);

    const chunks = splitVisitBatches(ids, MAX_BATCH_VISITS);
    expect(chunks.map((c) => c.length)).toEqual([30, 25]);
    const collected: VisitBatchItem[] = [];
    for (const chunk of chunks) {
      const r = await api<VisitBatchItem[]>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/batch?ids=${chunk.join(',')}&includeHistory=0`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.map((x) => x.id)).toEqual(chunk);
      expect(r.body.every((x) => x.history.length === 0)).toBe(true);
      collected.push(...r.body);
    }
    expect(collected).toHaveLength(GROUP_SIZE);
    // 第 1 张与第 45 张（跨批）均带有完整的会员可用储值与已挂明细
    expect(collected[0]!.memberAvailable?.total).toBeGreaterThanOrEqual(50000);
    expect(collected[44]!.memberAvailable?.total).toBeGreaterThanOrEqual(80000);
    expect(collected[54]!.lines.some((l) => l.name === '大团足浴')).toBe(true);
  });

  await step('结账核对预览 POST / GET、预付报价、批量拆单预付、只看餐饮与券核对全部放开至 500 人', async () => {
    const postPreview = await api<CheckoutPreview>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-preview', { visitIds: ids });
    expect(postPreview.status, JSON.stringify(postPreview.body)).toBe(200);
    expect(postPreview.body.visits).toHaveLength(GROUP_SIZE);

    const getPreview = await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`);
    expect(getPreview.status, JSON.stringify(getPreview.body)).toBe(200);
    expect(getPreview.body.totalAmount).toBe(postPreview.body.totalAmount);

    // 汇总预付报价 POST（also 54 张）
    const quoteAll = await api<PrepayQuote>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${ids[0]}/prepay-quote`, { also: ids.slice(1) });
    expect(quoteAll.status, JSON.stringify(quoteAll.body)).toBe(200);
    expect(quoteAll.body.tagCodes).toHaveLength(GROUP_SIZE);
    expect(quoteAll.body.payableCents).toBeGreaterThan(0);

    // 批量各张预付报价 POST（一次 1 请求拿到全部 55 张，不发并发风暴）
    const quotesBatch = await api<{ quotes: PrepayQuote[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/prepay-quotes', { visitIds: ids });
    expect(quotesBatch.status, JSON.stringify(quotesBatch.body)).toBe(200);
    expect(quotesBatch.body.quotes).toHaveLength(GROUP_SIZE);
    expect(quotesBatch.body.quotes.map((q) => q.visitId)).toEqual(ids);

    // 给前 35 张一次拆单预付（每人 ¥10，35 笔押金将在结账时产生 35 行押金抵扣，超过旧 30 上限）
    const splitRes = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/deposits/split', {
      clientKey: randomUUID(),
      method: 'cash',
      reason: '大团先付预付',
      kind: 'current_bill_prepay',
      items: ids.slice(0, DEPOSIT_COUNT).map((visitId) => ({ visitId, amount: 1000 })),
    });
    expect(splitRes.status, JSON.stringify(splitRes.body)).toBe(200);

    // 只看餐饮、券核对、代付离场核对、团员离场核对 POST 均接收 55 张
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/dining-subtotals', { visitIds: ids })).status).toBe(200);
    const couponRes = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-coupon', { visitIds: ids, code: 'ABCD2345EFGH' });
    expect(couponRes.status, JSON.stringify(couponRes.body)).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/pay-by-leave-plan', { visitIds: ids })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/team-leave-plan', { visitIds: ids })).status).toBe(200);
    // 房费免除传 55 张不再报 400（因登记单不存在返回 404）
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/room-fees/waive', { clientKey: randomUUID(), visitIds: ids, registrationId: 999999, expectedAmount: 100 })).status).toBe(404);
  });

  let adjustmentId = 0;
  const adjustAmount = 10000; // 整单减免 ¥100

  await step('55 张结账锁单 / 当场授权解锁、35 张批量外出、55 张当场授权与 F4 整单减免', async () => {
    // 开启解锁要经理授权，同时测试 55 张 bill_unlock 授权
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { billUnlockRequireAuth: true })).status).toBe(200);

    // 1) 55 张锁单
    const lockRes = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-lock', {
      clientKey: randomUUID(),
      visitIds: ids,
      reason: '55人大团核对预打单',
    });
    expect(lockRes.status, JSON.stringify(lockRes.body)).toBe(200);
    expect(lockRes.body.billLock).not.toBeNull();
    expect((await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${ids[54]}`)).body.billLock).not.toBeNull();

    // 2) 55 张当场授权 bill_unlock 并解锁
    const unlockGrant = await api<{ grantId: string }>(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', {
      purpose: 'bill_unlock',
      username: 'owner',
      password: PASSWORD,
      scope: { visitIds: ids, reason: '大团加菜解锁' },
    });
    expect(unlockGrant.status, JSON.stringify(unlockGrant.body)).toBe(200);
    const unlockRes = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-unlock', {
      clientKey: randomUUID(),
      visitIds: ids,
      reason: '大团加菜解锁',
      grantId: unlockGrant.body.grantId,
    });
    expect(unlockRes.status, JSON.stringify(unlockRes.body)).toBe(200);
    expect(unlockRes.body.billLock).toBeNull();

    // 3) 35 张批量锁牌外出（只锁不收钱，验证 AWAY_BATCH_MAX 放开；结账时自动解锁）
    const awayRes = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/away-locks/batch', {
      clientKey: randomUUID(),
      minutes: 60,
      keepAt: '前台',
      items: ids.slice(0, DEPOSIT_COUNT).map((visitId) => ({ visitId, amount: 0 })),
    });
    expect(awayRes.status, JSON.stringify(awayRes.body)).toBe(200);
    expect(awayRes.body.awayLock).not.toBeNull();

    // 4) 55 张当场授权 company_charge 与 pay_conflict 均可签发
    const compGrant = await api<{ grantId: string }>(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', {
      purpose: 'company_charge',
      username: 'owner',
      password: PASSWORD,
      scope: { visitIds: ids, amount: 1000, reason: 'hosting', note: '大团接待' },
    });
    expect(compGrant.status, JSON.stringify(compGrant.body)).toBe(200);
    const conflictGrant = await api<{ grantId: string }>(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', {
      purpose: 'pay_conflict',
      username: 'owner',
      password: PASSWORD,
      scope: { visitIds: ids, txIds: [1], reason: '现场核实放行' },
    });
    expect(conflictGrant.status, JSON.stringify(conflictGrant.body)).toBe(200);

    // 5) 55 张当场授权 checkout_discount + F4 整单减免 ¥100
    const pre = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-preview', { visitIds: ids })).body;
    const discGrant = await api<{ grantId: string }>(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', {
      purpose: 'checkout_discount',
      username: 'owner',
      password: PASSWORD,
      scope: { visitIds: ids, amount: adjustAmount, reason: '55人大团整单减免' },
    });
    expect(discGrant.status, JSON.stringify(discGrant.body)).toBe(200);
    const adjRes = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/bill-adjustments', {
      clientKey: randomUUID(),
      visitIds: ids,
      kind: 'bill_waiver',
      rateBp: null,
      base: pre.totalAmount - (pre.lineDiscountAmount ?? 0),
      amount: adjustAmount,
      grantId: discGrant.body.grantId,
    });
    expect(adjRes.status, JSON.stringify(adjRes.body)).toBe(200);

    const preAfterAdj = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-preview', { visitIds: ids })).body;
    expect(preAfterAdj.billAdjustments ?? []).toHaveLength(1);
    adjustmentId = preAfterAdj.billAdjustments![0]!.id;
  });

  await step('55 人大团合并结清（含 35 笔押金抵扣 + 55 张范围扫码收款 + 整单减免 + 现金补差），校验账平与反结账', async () => {
    const pre = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-preview', { visitIds: ids })).body;
    const heldDeposits = (pre.deposits ?? []).filter((d) => d.status === 'held');
    expect(heldDeposits).toHaveLength(DEPOSIT_COUNT);

    const lineDiscount = pre.lineDiscountAmount ?? 0;
    const dueAfterLineDisc = pre.totalAmount - lineDiscount;
    const depositSum = heldDeposits.reduce((n, d) => n + d.amount, 0);
    const scanAmount = 20000; // 扫码收 ¥200（带全部 55 张 visitIds，验证 pay_transactions_scope_check 放宽至 500）
    const cashRemainder = dueAfterLineDisc - adjustAmount - depositSum - scanAmount;
    expect(cashRemainder).toBeGreaterThan(0);

    const scanRes = await api<{ id: number; status: string; providerTradeNo: string }>(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', {
      clientKey: randomUUID(),
      provider: 'wechat',
      purpose: 'checkout',
      authCode: `1345${String(Date.now()).slice(-10)}8888`,
      amountCents: scanAmount,
      visitIds: ids,
    });
    expect(scanRes.status, JSON.stringify(scanRes.body)).toBe(201);
    expect(scanRes.body.status).toBe('paid');

    const checkoutRes = await api<CheckoutDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: ids,
      expectedTotal: pre.totalAmount,
      expectedLineDiscount: lineDiscount,
      payments: [
        { method: 'discount', amount: adjustAmount, adjustmentId },
        ...heldDeposits.map((d) => ({ method: d.method as 'cash', amount: d.amount, depositNo: d.depositNo })),
        { method: 'wechat', amount: scanAmount, payTxId: scanRes.body.id },
        { method: 'cash', amount: cashRemainder },
      ],
    });
    expect(checkoutRes.status, JSON.stringify(checkoutRes.body)).toBe(200);
    expect(checkoutRes.body.bills).toHaveLength(GROUP_SIZE);
    expect(checkoutRes.body.totalAmount).toBe(pre.totalAmount);
    expect(checkoutRes.body.payments).toHaveLength(DEPOSIT_COUNT + 3);

    // 所有 55 张来访均已结清关闭，外出锁均已释放
    const openRows = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM visits WHERE id IN ${ctx.sql(ids)} AND status = 'open'`;
    expect(Number(openRows[0]!.n)).toBe(0);
    await frontdeskChecksOk(ctx);

    // 反结账整团恢复在店
    const voidRes = await api<CheckoutDetail>(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${checkoutRes.body.id}/void`, {
      reason: '大团测试反结账验证',
    });
    expect(voidRes.status, JSON.stringify(voidRes.body)).toBe(200);
    expect(voidRes.body.status).toBe('voided');
    const reopened = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM visits WHERE id IN ${ctx.sql(ids)} AND status = 'open'`;
    expect(Number(reopened[0]!.n)).toBe(GROUP_SIZE);
    await frontdeskChecksOk(ctx);
  });

  await step(`超过上限 ${MAX_GROUP_CHECKOUT_VISITS} 张（501 张）全链路仍严格返回 400 拦截`, async () => {
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkout-preview', { visitIds: overIds })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${overIds.join(',')}`)).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${ids[0]}/prepay-quote`, { also: overIds.slice(0, MAX_GROUP_CHECKOUT_VISITS) })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/prepay-quotes', { visitIds: overIds })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: overIds, expectedTotal: 100, payments: [] })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/visits/bill-lock', { clientKey: randomUUID(), visitIds: overIds })).status).toBe(400);
    expect(
      (await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/bill-adjustments', { clientKey: randomUUID(), visitIds: overIds, kind: 'bill_waiver', base: 1000, amount: 100, grantId: randomUUID() }))
        .status,
    ).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/away-locks/batch', { clientKey: randomUUID(), minutes: 60, items: overIds.map((visitId) => ({ visitId, amount: 0 })) })).status).toBe(
      400,
    );
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/pay-by-leave-plan', { visitIds: overIds })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/team-leave-plan', { visitIds: overIds })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/dining-subtotals', { visitIds: overIds })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/room-fees/waive', { clientKey: randomUUID(), visitIds: overIds, registrationId: 1, expectedAmount: 100 })).status).toBe(400);
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', {
          clientKey: randomUUID(),
          provider: 'wechat',
          purpose: 'checkout',
          authCode: `1345${String(Date.now()).slice(-10)}8888`,
          amountCents: 100,
          visitIds: overIds,
        })
      ).status,
    ).toBe(400);
    expect(
      (await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { purpose: 'checkout_discount', username: 'owner', password: PASSWORD, scope: { visitIds: overIds, amount: 100, reason: '超限' } }))
        .status,
    ).toBe(400);
  });
});

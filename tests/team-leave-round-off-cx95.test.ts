// CX95（店主 2026-12-14 验收「团员的服务费落到了主手牌……门店服务费为 10%，抹零到元。B8191 应付 ¥12」）：
//   · 团员结账照门店的自动抹零收：自付 ¥12.10、抹到元，收 ¥12；抹掉的 ¥0.10 记在那笔预付上（tag_deposits.round_off）；
//   · 几张一起结账：合计抹一次零，零头按张记；
//   · 团队最后一起结账：团员抹掉的零头算进全团的自动抹零，主手牌那一单收整数，不再替团员补零头；
//   · 收的钱和抹零对不上（照原来收 ¥12.10）明确拒绝。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { previewPayable } from '@shared/checkout-payable';
import type { VisitDetail } from '@shared/frontdesk';
import type { GroupPackage, GroupPackageOptions, TeamLeavePlan } from '@shared/group-reception';
import { api, setup, type TestContext } from './helpers';
import { checkoutPreview, frontdeskChecksOk, settlementChecksOk, arriveTeam, teamSplit, addItem, chargeVisit } from './desk-kit';

let ctx: TestContext;
let today: string;
let pkgId = 0;
let ticket = { id: 0, price: 0 };
const DEAL = 10000;
const ITEM: Record<string, number> = {};

const item = async (name: string, price: number) => {
  ITEM[name] = await addItem(ctx, { name, category: '饮品', price });
};
const team = async (teamName: string, codes: string[]) => {
  const { visits } = await arriveTeam(
    ctx,
    {
      businessDate: today,
      packageId: pkgId,
      ticketTypeId: ticket.id,
      payMode: 'partial_self',
      teamName,
      expectedCount: codes.length,
      minCount: codes.length,
      dealPriceCents: DEAL,
    },
    codes,
  );
  return codes.map((c) => visits[c]!);
};
const post = async (visitId: number, name: string, price: number) => {
  await chargeVisit(ctx, visitId, [{ itemId: ITEM[name], quantity: 1 }], price);
};
const split = async (visitId: number) => (await teamSplit(ctx, visitId))!;
const plan = async (ids: number[]) => {
  const r = await api<{ plan: TeamLeavePlan }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.plan;
};
/** 团员结账（一张或几张一起）：收 amount 现金 */
const leave = (p: TeamLeavePlan, amount: number) => {
  const [lead, ...rest] = p.splits;
  return api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${lead!.visitId}/team-leave`, {
    clientKey: randomUUID(),
    expectedMaster: lead!.masterAmount,
    expectedSelf: lead!.selfAmount,
    ...(rest.length ? { with: rest.map((s) => ({ visitId: s.visitId, expectedMaster: s.masterAmount, expectedSelf: s.selfAmount })) } : {}),
    payments: [{ method: 'cash', amount, ref: '' }],
  });
};
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
const prepays = (visitId: number) =>
  ctx.sql<{ amount: number; roundOff: number }[]>`
    SELECT amount::int AS amount, round_off::int AS round_off FROM tag_deposits WHERE visit_id = ${visitId} AND kind = 'current_bill_prepay' AND status = 'held' ORDER BY id`;
const setRules = async (body: object) => expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', body)).status).toBe(200);
const checks = async () => {
  await frontdeskChecksOk(ctx);
  await settlementChecksOk(ctx, today);
};
/** 团队最后一起结账：照收银台算的应付（含服务费、抹零）现金收；返回这次应付 */
const settleAll = async (ids: number[]) => {
  const p = await preview(ids);
  const { payable, serviceFee } = previewPayable(p);
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    // 含这次的服务费（与收银台 CashierDeskPage 一样）
    expectedTotal: p.totalAmount + serviceFee,
    expectedLineDiscount: p.lineDiscountAmount,
    payments: [{ method: 'cash', amount: payable }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return payable;
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  await item('好吃', 1100);
  await item('一二一', 1210);
  await item('一二九', 1290);
  const opts = (await api<GroupPackageOptions>(ctx.app, ctx.owner, 'GET', '/api/group-packages/options')).body;
  ticket = { id: opts.ticketTypes[0]!.id, price: opts.ticketTypes[0]!.price12h! };
  const p = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
    code: 'R-1',
    name: '抹零团',
    defaultPayMode: 'partial_self',
    lines: [{ kind: 'ticket', refId: ticket.id, qty: 1 }],
    dealPriceCents: DEAL,
  });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  pkgId = p.body.find((x) => x.code === 'R-1')!.id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

test('团员结账照门店自动抹零收（CX95）', async ({ step }) => {
  await step('验收原样：服务费 10%、抹到元，团员自付 ¥12.10 收 ¥12；照 ¥12.10 收被拒；主手牌最后结收整数', async () => {
    await setRules({ serviceFeeBp: 1000, roundOff: 'jiao' });
    try {
      const [a, b, c] = await team('验收团', ['R001', 'R002', 'R003']);
      await post(b!, '好吃', 1100);
      const s = await split(b!);
      expect(s.selfAmount).toBe(1210);

      const p = await plan([b!]);
      expect(p).toMatchObject({ needPrepay: 1210, roundOffs: [10], roundOff: 10, collect: 1200 });
      // 照原来收 ¥12.10：对不上，明确拒绝
      const wrong = await leave(p, 1210);
      expect(wrong.status).toBe(409);
      const err = (wrong.body as unknown as { error: { code: string; message: string } }).error;
      expect(err.code).toBe('PREPAY_REQUIRED');
      expect(err.message).toContain('抹零 ¥0.10');

      const ok = await leave(p, 1200);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(await prepays(b!)).toEqual([{ amount: 1200, roundOff: 10 }]);
      // 离场以后不再差：抹掉的零头算付过了
      expect(await split(b!)).toMatchObject({ prepaid: 1200, prepaidRoundOff: 10, needPrepay: 0 });

      // 主手牌最后一起结：全团应付 3 × ¥100 + ¥12.10 − 抹零 ¥0.10；减掉团员付的 ¥12，主手牌收 ¥300 整
      const payable = await settleAll([a!, b!, c!]);
      expect(payable).toBe(3 * DEAL + 1200);
      expect(payable - 1200).toBe(3 * DEAL);
      await checks();
    } finally {
      await setRules({ serviceFeeBp: 0, roundOff: 'none' });
    }
  });
  await step('两位团员分两次走：各自抹掉的零头加起来算进最后的抹零，主手牌不替他们补 ¥1', async () => {
    await setRules({ serviceFeeBp: 0, roundOff: 'jiao' });
    try {
      const [a, b, c] = await team('两次走', ['R011', 'R012', 'R013']);
      await post(b!, '一二一', 1210);
      await post(c!, '一二九', 1290);
      for (const [v, waived] of [
        [b!, 10],
        [c!, 90],
      ] as const) {
        const p = await plan([v]);
        expect(p).toMatchObject({ roundOff: waived, collect: 1200 });
        const r = await leave(p, 1200);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        expect(await prepays(v)).toEqual([{ amount: 1200, roundOff: waived }]);
      }
      // 全团应收 ¥325.00；团员抹掉的 ¥1.00 算进抹零（不算的话整数不用抹，主手牌要收 ¥301）
      const p = await preview([a!, b!, c!]);
      expect(p.totalAmount - (p.lineDiscountAmount ?? 0)).toBe(3 * DEAL + 1210 + 1290);
      const payable = await settleAll([a!, b!, c!]);
      expect(payable).toBe(3 * DEAL + 2400);
      expect(payable - 2400).toBe(3 * DEAL);
      await checks();
    } finally {
      await setRules({ serviceFeeBp: 0, roundOff: 'none' });
    }
  });
  await step('几张一起结账：合计抹一次零，零头记在要付最多的那张；不抹零的店照原样收', async () => {
    await setRules({ serviceFeeBp: 0, roundOff: 'jiao' });
    try {
      const [, b, c] = await team('一起走', ['R021', 'R022', 'R023']);
      await post(b!, '一二一', 1210);
      await post(c!, '一二九', 1290);
      // 每张单算都有零头（¥0.10、¥0.90），合计 ¥25.00 正好整元：一次抹，不抹
      expect(await plan([b!, c!])).toMatchObject({ needPrepay: 2500, roundOffs: [0, 0], roundOff: 0, collect: 2500 });
    } finally {
      await setRules({ serviceFeeBp: 0, roundOff: 'none' });
    }
    await setRules({ serviceFeeBp: 1000, roundOff: 'jiao' });
    try {
      const [, d, e] = await team('一起走二', ['R031', 'R032', 'R033']);
      await post(d!, '好吃', 1100); // 自付 ¥12.10
      await post(e!, '一二九', 1290); // 自付 ¥12.90 + 服务费 ¥1.29 = ¥14.19
      const p = await plan([d!, e!]);
      expect(p.pays).toEqual([1210, 1419]);
      // 合计 ¥26.29 抹一次 ¥0.29，记在要付最多的那张（第二张）
      expect(p).toMatchObject({ needPrepay: 2629, roundOffs: [0, 29], roundOff: 29, collect: 2600 });
      const r = await leave(p, 2600);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(await prepays(d!)).toEqual([{ amount: 1210, roundOff: 0 }]);
      expect(await prepays(e!)).toEqual([{ amount: 1390, roundOff: 29 }]);
      expect((await split(e!)).needPrepay).toBe(0);
      await checks();
    } finally {
      await setRules({ serviceFeeBp: 0, roundOff: 'none' });
    }
    // 不抹零的店：照原样收 ¥12.10
    const [, f] = await team('不抹零', ['R041', 'R042', 'R043']);
    await post(f!, '一二一', 1210);
    expect(await plan([f!])).toMatchObject({ needPrepay: 1210, roundOff: 0, collect: 1210 });
  });
});

// CX94（店主 2026-12-14「团队自负的部分 服务费应该自己手牌付，不应该是在团队主手牌买单的时候才付款」）：
//   · 部分自付的团员：自己付的那几行的服务费算进本人应付（分账多一行「服务费 10%（自己付的部分）」，selfFee），团员结账时一起收；
//   · 套餐团：套餐那一份含服务费、套餐内的不算，只算套餐外自己付的；
//   · 主手牌最后一起结：这张牌的服务费照常按整单算，团员结账收的预付照样抵——主手牌那一单不再替团员付他自己那部分的服务费；
//   · 全部挂主的团、不收服务费的店：本人应付不变，没有服务费那一行；
//   · 消费项目勾了「不收服务费」的（开瓶费，第 3 批 3d-3、FJ26）：自己付的不算服务费；套餐抵掉的不再从基数里多扣一次。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { VisitDetail } from '@shared/frontdesk';
import { checkoutServiceFee } from '@shared/frontdesk-billing';
import type { GroupPackage, GroupPackageOptions, TeamLeavePlan } from '@shared/group-reception';
import { api, setup, type TestContext } from './helpers';
import { checkoutPreview, arriveTeam, teamSplit, addItem, chargeVisit } from './desk-kit';

let ctx: TestContext;
let today: string;
let foot = 0;
let fruit = 0;
let cork = 0;
let ticket = { id: 0, price: 0 };
let pkgId = 0;
let itemPkgId = 0;
const DEAL = 10000;
const FOOT = 9800;
const FRUIT = 8800;
const CORK = 30000;

const team = async (body: object, codes: string[]) =>
  (
    await arriveTeam(
      ctx,
      {
        businessDate: today,
        packageId: pkgId,
        ticketTypeId: ticket.id,
        payMode: 'partial_self',
        ...body,
      },
      codes,
    )
  ).visits;
const post = async (visitId: number, itemId: number) => {
  const price = itemId === foot ? FOOT : itemId === cork ? CORK : FRUIT;
  await chargeVisit(ctx, visitId, [{ itemId, quantity: 1 }], price);
};
const split = async (visitId: number) => (await teamSplit(ctx, visitId))!;
const plan = async (ids: number[]) => (await api<{ plan: TeamLeavePlan }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`)).body.plan;
const leave = (p: TeamLeavePlan) => {
  const s = p.splits[0]!;
  return api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${s.visitId}/team-leave`, {
    clientKey: randomUUID(),
    expectedMaster: s.masterAmount,
    expectedSelf: s.selfAmount,
    ...(p.needPrepay > 0 ? { payments: [{ method: 'cash', amount: p.needPrepay, ref: '' }] } : {}),
  });
};
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
const setFee = async (bp: number) => expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: bp })).status).toBe(200);
const prepaidOf = async (visitId: number) =>
  Number(
    (
      await ctx.sql<{ n: number }[]>`
        SELECT coalesce(sum(amount), 0)::int AS n FROM tag_deposits WHERE visit_id = ${visitId} AND kind = 'current_bill_prepay' AND status = 'held'`
    )[0]!.n,
  );

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足底', category: '足疗', price: FOOT });
  foot = a.body.items.find((i: { name: string }) => i.name === '足底').id;
  const b = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '果盘', category: '饮品', price: FRUIT });
  fruit = b.body.items.find((i: { name: string }) => i.name === '果盘').id;
  cork = await addItem(ctx, { name: '开瓶费·红酒', category: '开瓶费', price: CORK, noServiceFee: true });
  const opts = (await api<GroupPackageOptions>(ctx.app, ctx.owner, 'GET', '/api/group-packages/options')).body;
  ticket = { id: opts.ticketTypes[0]!.id, price: opts.ticketTypes[0]!.price12h! };
  const p = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
    code: 'F-1',
    name: '温泉足疗',
    defaultPayMode: 'partial_self',
    lines: [
      { kind: 'ticket', refId: ticket.id, qty: 1 },
      { kind: 'item', refId: foot, qty: 1 },
    ],
    dealPriceCents: DEAL,
  });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  pkgId = p.body.find((x) => x.code === 'F-1')!.id;
  // 不按清单的套餐：足底挂主手牌，其余自付
  const q = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
    code: 'F-2',
    name: '足底挂主',
    defaultPayMode: 'partial_self',
    rules: { coverTicket: true, includedItemIds: [foot] },
  });
  expect(q.status, JSON.stringify(q.body)).toBe(200);
  itemPkgId = q.body.find((x) => x.code === 'F-2')!.id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx?.close());

test('团员自己付的部分的服务费自己付（CX94）', async ({ step }) => {
  await step('套餐团：本人应付含套餐外的服务费，团员结账一起收；主手牌最后结不再替他付', async () => {
    await setFee(1000);
    try {
      const v = await team({ teamName: '服务费团', expectedCount: 3, minCount: 3, dealPriceCents: DEAL }, ['F001', 'F002', 'F003']);
      const [a, b, c] = [v.F001!, v.F002!, v.F003!];
      await post(b, foot); // 套餐内
      await post(b, fruit); // 套餐外，自己付
      const s = await split(b);
      expect(s.masterAmount).toBe(DEAL);
      expect(s.selfFee).toBe(880);
      expect(s.selfAmount).toBe(FRUIT + 880);
      expect(s.lines.filter((l) => l.payer === 'self')).toEqual([
        expect.objectContaining({ name: '果盘', amount: FRUIT }),
        { lineId: null, name: '服务费 10%（自己付的部分）', amount: 880, payer: 'self' },
      ]);

      // 团员结账：收的就是本人应付（含服务费）
      const p = await plan([b]);
      expect(p.needPrepay).toBe(FRUIT + 880);
      const r = await leave(p);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(await prepaidOf(b)).toBe(FRUIT + 880);

      // 主手牌最后一起结：这张牌的服务费照整单算（套餐外的果盘 × 10%），刚好被他自己收的预付抵掉
      const all = await preview([a, b, c]);
      const due = all.totalAmount - (all.lineDiscountAmount ?? 0);
      const fee = checkoutServiceFee(all.serviceFee, [{ method: 'cash', amount: due }]);
      expect(fee.byVisit.get(b) ?? 0).toBe(880);
    } finally {
      await setFee(0);
    }
  });
  await step('不按套餐的部分自付团：只算自己付的那几行的服务费，挂主的照旧主手牌付', async () => {
    await setFee(1000);
    try {
      const v = await team({ teamName: '项目挂主团', expectedCount: 3, packageId: itemPkgId }, ['F011', 'F012', 'F013']);
      const b = v.F012!;
      await post(b, foot); // 挂主
      await post(b, fruit); // 自付
      const s = await split(b);
      expect(s.lines.find((l) => l.name === '足底')).toMatchObject({ payer: 'master', amount: FOOT });
      expect(s.selfFee).toBe(880);
      expect(s.selfAmount - s.selfFee!).toBe(s.lines.filter((l) => l.payer === 'self' && l.name !== '服务费 10%（自己付的部分）').reduce((n, l) => n + l.amount, 0));
      expect(s.lines.some((l) => l.payer === 'master' && l.name.startsWith('服务费'))).toBe(false);
    } finally {
      await setFee(0);
    }
  });
  await step('全部挂主的团、不收服务费的店：本人应付不变，没有服务费那一行', async () => {
    await setFee(1000);
    let all: Record<string, number>;
    try {
      all = await team({ teamName: '全挂主', expectedCount: 3, minCount: 3, dealPriceCents: DEAL, payMode: 'all_master' }, ['F021', 'F022', 'F023']);
      await post(all.F022!, fruit);
      const s = await split(all.F022!);
      expect(s.selfAmount).toBe(0);
      expect(s.selfFee).toBe(0);
    } finally {
      await setFee(0);
    }
    const v = await team({ teamName: '不收服务费', expectedCount: 3, minCount: 3, dealPriceCents: DEAL }, ['F031', 'F032', 'F033']);
    await post(v.F032!, fruit);
    const s = await split(v.F032!);
    expect(s.selfAmount).toBe(FRUIT);
    expect(s.selfFee).toBe(0);
    expect(s.lines.some((l) => l.name.startsWith('服务费'))).toBe(false);
  });
  // 拦的缺陷：团员结账照旧把开瓶费算进自己付的服务费；套餐抵掉的「不收服务费」项目在服务费基数里已经不算、抵掉时又扣一次，少收别的服务费
  await step('「不收服务费」的项目（3d-3）：团员自己付的不算服务费；套餐抵掉的不再从基数里多扣一次', async () => {
    await setFee(1000);
    try {
      const v = await team({ teamName: '开瓶费团', expectedCount: 3, minCount: 3, dealPriceCents: DEAL }, ['F034', 'F035', 'F036']);
      const [a, b, c] = [v.F034!, v.F035!, v.F036!];
      await post(b, fruit); // 套餐外，自己付，算服务费
      await post(b, cork); // 套餐外，自己付，不算服务费
      const s = await split(b);
      expect(s.selfFee).toBe(880);
      expect(s.selfAmount).toBe(FRUIT + CORK + 880);

      // 套餐里的足底抵掉了：足底算不算服务费，这张牌的基数都一样（不算的不再扣一次）
      await post(b, foot);
      const baseOf = async () => (await preview([a, b, c])).serviceFee!.visits.find((x) => x.visitId === b)!.base;
      const counted = await baseOf();
      await ctx.sql`UPDATE service_items SET no_service_fee = true WHERE id = ${foot}`;
      try {
        expect(await baseOf()).toBe(counted);
      } finally {
        await ctx.sql`UPDATE service_items SET no_service_fee = false WHERE id = ${foot}`;
      }
    } finally {
      await setFee(0);
    }
  });
});

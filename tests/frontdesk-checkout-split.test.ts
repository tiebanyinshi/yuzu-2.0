// 前台体验 06（店主 2026-12-15）：历史账单的主金额改成实付，优惠、先付另列——服务端在结账单列表与单据上多带的几个数。
// 拦什么：预付抵扣的那一笔没记成「此前先付」（看着像这次又收了一遍）、抹零被算成收的钱、实付把优惠也算进去、
// 单据上先付那一行说不出是哪张牌哪一笔预付。只读，不改入账。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { checkoutMoneySplit, type CheckoutDetail, type CheckoutSummary } from '../src/shared/checkout';
import { checkoutRoundOff, checkoutServiceFee, withServiceFees } from '../src/shared/frontdesk-billing';
import { waivedOf } from '../src/shared/tag-deposit';
import { api, setup, type TestContext } from './helpers';
import { checkinTag, checkoutPreview, addItem, chargeVisit } from './desk-kit';

let ctx: TestContext;
const itemOf: Record<string, number> = {};

const enter = async (tagCode: string, item: string, price: number) => {
  const { id } = await checkinTag(ctx, tagCode);
  await chargeVisit(ctx, id, [{ itemId: itemOf[item]!, quantity: 1 }], price);
  return id;
};
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
// 按这张单自己的营业日查（不拿用例开头取的「今天」：跑的时候跨过营业日切换也查得到，可靠性清单 R40）
const rowOf = async (c: Pick<CheckoutDetail, 'id' | 'businessDate'>) =>
  (await api<CheckoutSummary[]>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts?date=${c.businessDate}`)).body.find((x) => x.id === c.id)!;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 10, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, price] of [
    ['果盘', 10000],
    ['零头小食', 10033],
  ] as const) {
    itemOf[name] = await addItem(ctx, { name, category: '餐饮', price });
  }
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx?.close());

test('历史账单：实付、此前先付、抹零分开带', async ({ step }) => {
  await step('预付抵扣的那一笔记成此前先付：实付 = 先付 + 这次收；单据写明是哪张牌的哪一笔预付', async () => {
    const id = await enter('M001', '果盘', 10000);
    const dep = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/deposits`, {
      clientKey: randomUUID(),
      method: 'cash',
      reason: '预付当前消费',
      ref: '',
      kind: 'current_bill_prepay',
      amount: 6000,
    });
    expect(dep.status, JSON.stringify(dep.body)).toBe(200);
    const p = await preview([id]);
    const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
    const d = p.deposits!.find((x) => x.amount === 6000)!;
    const r = await api<CheckoutDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [id],
      expectedTotal: p.totalAmount,
      expectedLineDiscount: p.lineDiscountAmount,
      // 收银台照这样带出预付的抵扣行（cashierDeskPay.ts 的 seedPresetsFor）
      payments: [
        { method: 'cash', amount: 6000, ref: `押金 ${d.depositNo} 抵扣` },
        { method: 'cash', amount: due - 6000 },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);

    const row = await rowOf(r.body);
    expect(row).toMatchObject({ totalAmount: due, receivedAmount: due, prepaidAmount: 6000, packageAmount: 0, roundOffAmount: 0 });
    expect(checkoutMoneySplit(row)).toMatchObject({ received: due, prepaid: 6000, now: due - 6000, otherOff: 0 });

    const detail = (await api<CheckoutDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkouts/${r.body.id}`)).body;
    expect(detail.prepaid).toHaveLength(1);
    expect(detail.prepaid![0]).toMatchObject({ depositNo: d.depositNo, kind: 'current_bill_prepay', tagCode: 'M001' });
    // 先付那一行对得上单据上的一笔收款
    expect(detail.payments.find((x) => x.id === detail.prepaid![0]!.paymentId)).toMatchObject({ method: 'cash', amount: 6000 });
  });
  await step('两张手牌与多行收款各算一遍，列表不重复金额，手牌排序，收款方式去重', async () => {
    const ids = [await enter('M005', '果盘', 10000), await enter('M003', '果盘', 10000)];
    const p = await preview(ids);
    const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
    const r = await api<CheckoutDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: ids,
      expectedTotal: p.totalAmount,
      expectedLineDiscount: p.lineDiscountAmount,
      payments: [
        { method: 'cash', amount: 6000 },
        { method: 'wechat', amount: 1000, ref: 'SPLIT0001' },
        { method: 'cash', amount: due - 7000 },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await rowOf(r.body)).toMatchObject({ tagCodes: ['M003', 'M005'], tableNames: [], methods: ['cash', 'wechat'], receivedAmount: due, prepaidAmount: 0, packageAmount: 0, roundOffAmount: 0 });
  });

  await step('开了服务费、自动抹零：抹掉的零头不算实付，单列', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 1000, roundOff: 'jiao' })).status).toBe(200);
    try {
      const id = await enter('M002', '零头小食', 10033);
      const p = await preview([id]);
      const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
      const pays = [{ method: 'cash', amount: due }];
      const fee = checkoutServiceFee(p.serviceFee, pays);
      const round = checkoutRoundOff(due + fee.amount, pays, withServiceFees(p.roundOff, fee.byVisit), waivedOf(p.deposits)).amount;
      expect(round).toBeGreaterThan(0);
      const r = await api<CheckoutDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
        clientKey: randomUUID(),
        visitIds: [id],
        expectedTotal: p.totalAmount + fee.amount,
        expectedLineDiscount: p.lineDiscountAmount,
        payments: [{ method: 'cash', amount: due + fee.amount - round }],
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const row = await rowOf(r.body);
      expect(row.roundOffAmount).toBe(round);
      expect(row.prepaidAmount).toBe(0);
      expect(row.receivedAmount).toBe(due + fee.amount - round);
      const m = checkoutMoneySplit(row);
      expect(m.received + m.packageOff + m.roundOff + m.otherOff).toBe(m.total);
      expect(m).toMatchObject({ roundOff: round, prepaid: 0, now: m.received });
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 0, roundOff: 'none' })).status).toBe(200);
    }
  });
});

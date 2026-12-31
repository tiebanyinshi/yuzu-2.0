// 收银台改版 ⑤a（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 10 节）与 CX09 服务端的几条：
//   · CX12 买单不离场按手牌：离场的照常结账，留下的几张在同一次收款里各记一笔「预付当前消费」（写付款人）；金额按此刻的全额核对；
//     只能从现金、银行卡、微信、支付宝里取；扫码的钱替留下的先付，记下是哪笔扫码、在哪张结账单里收的；那张结账单不能反结账；
//   · CX13 多付的退给谁：扫码先付的多出的原路退回付款人；别人付的现金多出的要写退给谁；单独退扫码先付的也原路退；
//   · CX09 手牌还在店时退预付要值班经理授权（值班经理以上退自己收的除外），固定押金照旧一键退。
//   模拟的付款码（tests/helpers.ts 的配置）：尾号 3333 到账但退款失败，其余直接成功。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem, chargeVisit, checkinTag, seqTag, postCheckout } from './desk-kit';

let ctx: TestContext;
let duty: string;
let tagNo = 0;
let seq = 0;

const enter = async () => (await checkinTag(ctx, seqTag('S', ++tagNo))).id;
const total = async (visitIds: number[]) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitIds.join(',')}`)).body.totalAmount as number;
const quote = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}/prepay-quote`)).body.currentDueCents as number;
const scan = async (amountCents: number, visitIds?: number[]) => {
  seq += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/pay/terminal', {
    clientKey: randomUUID(),
    provider: 'wechat',
    purpose: 'checkout',
    authCode: `1345${String(Date.now() + seq).slice(-10)}5200`,
    amountCents,
    ...(visitIds ? { visitIds } : {}),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: number; outTradeNo: string };
};
const checkout = (visitIds: number[], expectedTotal: number, payments: unknown[], extra: Record<string, unknown> = {}) => postCheckout(ctx, visitIds, expectedTotal, payments, extra);
const depositsOf = async (id: number) =>
  (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body.deposits as {
    id: number;
    depositNo: string;
    method: string;
    amount: number;
    kind: string;
    payerNote: string;
    status: string;
    paidByOther?: boolean;
    byScan?: boolean;
  }[];
const txOf = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/pay/terminal/${id}`)).body as { refundCents: number; refunds: { status: string; amountCents: number }[] };

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'sduty', displayName: '值班小沈', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'sduty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

test('买单不离场按手牌（CX12）', async ({ step }) => {
  await step('A 离场、B 留下：一次收齐，A 照常结账，B 记一笔预付写付款人；金额按此刻的全额核对；只能从现金类里取', async () => {
    const a = await enter();
    const b = await enter();
    const due = await total([a]);
    const stay = await quote(b);
    expect(stay).toBeGreaterThan(0);
    // 页面看到的全额过时了：拒绝
    const stale = await checkout([a], due, [{ method: 'cash', amount: due + stay - 1, ref: '' }], { stays: [{ visitId: b, amount: stay - 1 }] });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: 'STAY_AMOUNT_CHANGED', details: { amount: stay } });
    // 报错照页面的说法写「买单不离场」，不再出现「留下」「先付」这些旧说法（#482）
    expect(stale.body.error.message).toMatch(/^手牌 S\d{3} 买单不离场现在要付 /);
    // 「其他」不能替别人先付
    const other = await checkout([a], due, [{ method: 'other', amount: due + stay, ref: '朋友转账' }], { stays: [{ visitId: b, amount: stay }] });
    expect(other.status).toBe(422);
    expect(other.body.error.code).toBe('STAY_NOT_COVERED');
    expect(other.body.error.message).toMatch(/^买单不离场的手牌还差 .+ 没收到：买单不离场只能用现金、银行卡、微信、支付宝付/);
    // 离场的不能同时买单不离场；同一张不能写两次
    const both = await checkout([a], due, [{ method: 'cash', amount: due, ref: '' }], { stays: [{ visitId: a, amount: due }] });
    expect([both.status, both.body.error.message]).toEqual([400, '结账离场的手牌不能同时「买单不离场」']);
    const twice = await checkout([a], due, [{ method: 'cash', amount: due + 2 * stay, ref: '' }], {
      stays: [
        { visitId: b, amount: stay },
        { visitId: b, amount: stay },
      ],
    });
    expect([twice.status, twice.body.error.message]).toEqual([400, '同一张手牌只能买单不离场一次']);

    const done = await checkout([a], due, [{ method: 'cash', amount: due + stay, ref: '' }], { stays: [{ visitId: b, amount: stay }] });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.payments).toMatchObject([{ method: 'cash', amount: due }]);
    const [d] = await depositsOf(b);
    expect(d).toMatchObject({ method: 'cash', amount: stay, kind: 'current_bill_prepay', status: 'held', paidByOther: true, byScan: false });
    expect(d!.payerNote).toMatch(/^由 S\d{3} 结账时先付$/);
    // B 还在店，结账时照押金抵扣：已先付够了
    expect(await quote(b)).toBe(0);

    // CX14「谁付款谁开，替别人付的也算付款人的」：A 这张能开两张牌的钱（试营业前排查，2026-12-31：原来页面写 ¥998、开票框只给开 ¥499）
    const canInvoice = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/invoice-requests/source?type=checkout&id=${id}`)).body as { invoiceableCents: number; basis: string[] };
    const mine = await canInvoice(done.body.id);
    expect(mine.invoiceableCents).toBe(due + stay);
    expect(mine.basis[0]).toContain('含替买单不离场的人先付的');
    // B 后来又点了一样，离场时自己只补差额：B 那张只能开自己付的，A 的不变；两张加起来就是两个人一共付的
    const more = 12_800;
    await chargeVisit(ctx, b, [{ itemId: await addItem(ctx, { name: '发票口径加项', category: '其他', price: more }), quantity: 1 }], more);
    expect(await quote(b)).toBe(more);
    const left = await checkout([b], await total([b]), [
      { method: 'cash', amount: stay, ref: `预付 ${d!.depositNo}`, depositNo: d!.depositNo },
      { method: 'cash', amount: more, ref: '' },
    ]);
    expect(left.status, JSON.stringify(left.body)).toBe(200);
    const theirs = await canInvoice(left.body.id);
    expect(theirs.invoiceableCents).toBe(more);
    expect(theirs.basis.join('；')).toContain('由付款人开，不在这里开');
    expect((await canInvoice(done.body.id)).invoiceableCents).toBe(due + stay);

    // B 那张后来退了款：先退他自己付的；退超了的那一截是 A 的钱，A 那张跟着少开（试营业前排查，2026-12-31：原来 A 照旧能开全额，两张加起来比实收减退款多）
    const asked = await api(ctx.app, ctx.clerk, 'POST', '/api/invoice-requests', {
      clientKey: randomUUID(),
      sourceType: 'checkout',
      sourceId: done.body.id,
      amountCents: due + stay,
      titleType: 'personal',
      title: '王先生',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const reduced = async () => (await api(ctx.app, ctx.owner, 'GET', `/api/erp/sales-invoices/${asked.body.request.id}`)).body.sourceReduced as boolean;
    let back = 0;
    const refund = async (amount: number) => {
      const opts = (await api(ctx.app, duty, 'GET', `/api/frontdesk/checkouts/${left.body.id}/refund-options`)).body as { items: { category: string; name: string; remainingAmount: number }[] };
      const item = opts.items.find((x) => x.remainingAmount >= amount)!;
      const r = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${left.body.id}/refunds`, {
        clientKey: randomUUID(),
        reason: '客人投诉水温',
        items: [{ category: item.category, name: item.name, quantity: 0, amount }],
        payments: [{ method: 'cash', amount }],
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      back += amount;
      const [a1, b1] = [await canInvoice(done.body.id), await canInvoice(left.body.id)];
      expect(a1.invoiceableCents + b1.invoiceableCents, '两张加起来 = 实收 − 退款').toBe(due + stay + more - back);
      return { payer: a1, stayer: b1 };
    };
    // 没退超：只减 B 的
    const within = await refund(more - 2_800);
    expect([within.payer.invoiceableCents, within.stayer.invoiceableCents]).toEqual([due + stay, 2_800]);
    expect(await reduced()).toBe(false);
    // 退超了 ¥50：B 的到 0 为止，A 的少 ¥50，A 已经申请的那张标出来要按现在的金额重开
    const over = await refund(2_800 + 5_000);
    expect([over.payer.invoiceableCents, over.stayer.invoiceableCents]).toEqual([due + stay - 5_000, 0]);
    expect(over.payer.basis.join('；')).toContain('后来退掉 ¥50.00');
    expect(over.stayer.basis.join('；')).toContain('其中 ¥50.00 退的是付款人的钱');
    expect(await reduced()).toBe(true);
  });
  await step('CX14：两个人先后替同一张牌付过，那张牌后来退款按先付的先扣，反结账了就整份都减掉；几张加起来一直是实收减退款', async () => {
    const [a, c, b] = [await enter(), await enter(), await enter()];
    const invoiceable = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/invoice-requests/source?type=checkout&id=${id}`)).body.invoiceableCents as number;
    const [dueA, stay] = [await total([a]), await quote(b)];
    const first = await checkout([a], dueA, [{ method: 'cash', amount: dueA + stay, ref: '' }], { stays: [{ visitId: b, amount: stay }] });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const more = 8_000;
    await chargeVisit(ctx, b, [{ itemId: await addItem(ctx, { name: '发票口径加项二', category: '其他', price: more }), quantity: 1 }], more);
    const dueC = await total([c]);
    const second = await checkout([c], dueC, [{ method: 'cash', amount: dueC + more, ref: '' }], { stays: [{ visitId: b, amount: more }] });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    const deposits = await depositsOf(b);
    const pays = deposits.map((d) => ({ method: 'cash', amount: d.amount, ref: `预付 ${d.depositNo}`, depositNo: d.depositNo }));
    expect(pays.map((p) => p.amount).sort((x, y) => x - y)).toEqual([more, stay].sort((x, y) => x - y));
    const left = await checkout([b], await total([b]), pays);
    expect(left.status, JSON.stringify(left.body)).toBe(200);
    const all = async () => [await invoiceable(first.body.id), await invoiceable(second.body.id), await invoiceable(left.body.id)];
    expect(await all()).toEqual([dueA + stay, dueC + more, 0]);

    const refund = async (amount: number) => {
      const opts = (await api(ctx.app, duty, 'GET', `/api/frontdesk/checkouts/${left.body.id}/refund-options`)).body as { items: { category: string; name: string; remainingAmount: number }[] };
      const item = opts.items.find((x) => x.remainingAmount >= amount)!;
      const r = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${left.body.id}/refunds`, {
        clientKey: randomUUID(),
        reason: '客人投诉水温',
        items: [{ category: item.category, name: item.name, quantity: 0, amount }],
        payments: [{ method: 'cash', amount }],
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.id as number;
    };
    // B 自己一分没付：退的都是替付的钱，先付的 A 先扣，扣完了才轮到 C
    const r1 = await refund(stay);
    expect(await all()).toEqual([dueA, dueC + more, 0]);
    const r2 = await refund(3_000);
    expect(await all()).toEqual([dueA, dueC + more - 3_000, 0]);
    // 退款单作废：都回来
    for (const id of [r2, r1]) {
      const back = await api(ctx.app, duty, 'POST', `/api/frontdesk/refunds/${id}/void`, { reason: '退错了' });
      expect(back.status, JSON.stringify(back.body)).toBe(200);
    }
    expect(await all()).toEqual([dueA + stay, dueC + more, 0]);
    // B 那张反结账：替付的钱都退掉了，要重新收，A、C 只能开自己的
    const gone = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${left.body.id}/void`, { reason: '收错了' });
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(await all()).toEqual([dueA, dueC, 0]);
  });
  await step('扫码一笔替留下的先付：扫码金额 = 结账 + 先付；记下是哪笔扫码；那张结账单不能反结账；先单独退掉（原路退回付款人）才能反结账', async () => {
    const a = await enter();
    const b = await enter();
    const due = await total([a]);
    const stay = await quote(b);
    // 扫码时只为 A 收的，留下的 B 也算这次的（不用挪用授权）
    const t = await scan(due + stay, [a]);
    const done = await checkout([a], due, [{ method: 'wechat', amount: due + stay, ref: '', payTxId: t.id }], { stays: [{ visitId: b, amount: stay }] });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.payments).toMatchObject([{ method: 'wechat', amount: due }]);
    const [d] = await depositsOf(b);
    expect(d).toMatchObject({ method: 'wechat', amount: stay, byScan: true, paidByOther: true });

    const voided = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${done.body.id}/void`, { reason: '收错了' });
    expect(voided.status).toBe(409);
    expect(voided.body.error.code).toBe('STAY_PREPAY_LINKED');
    expect(voided.body.error.message).toMatch(/^这张结账单的扫码钱替买单不离场的手牌付了预付 .+，不能反结账/);

    // CX09：收银员退预付要值班经理授权
    const noGrant = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${d!.id}/refund`, { clientKey: randomUUID() });
    expect(noGrant.status).toBe(422);
    expect(noGrant.body.error.code).toBe('GRANT_REQUIRED');
    const g = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'sduty', password: PASSWORD, purpose: 'prepay_refund', scope: { depositId: d!.id } });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const refunded = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${d!.id}/refund`, { clientKey: randomUUID(), grantId: g.body.grantId });
    expect(refunded.status, JSON.stringify(refunded.body)).toBe(200);
    // 原路退回付款人
    expect(await txOf(t.id)).toMatchObject({ refundCents: stay, refunds: [{ status: 'done', amountCents: stay }] });
    // 退掉以后能反结账了
    expect((await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${done.body.id}/void`, { reason: '收错了' })).status).toBe(200);
  });
  await step('CX13：留下的那张结账时扫码先付的比应收多，多出的原路退回付款人；日报「收款中原路退回」写明', async () => {
    const a = await enter();
    const b = await enter();
    const due = await total([a]);
    const stay = await quote(b);
    const t = await scan(due + stay, [a]);
    expect((await checkout([a], due, [{ method: 'wechat', amount: due + stay, ref: '', payTxId: t.id }], { stays: [{ visitId: b, amount: stay }] })).status).toBe(200);
    const [d] = await depositsOf(b);
    // B 结账：只抵 stay − 100，另收 100 现金（模拟预付比应收多 100）
    const bTotal = await total([b]);
    const r = await checkout([b], bTotal, [
      { method: 'wechat', amount: bTotal - 100, ref: `押金 ${d!.depositNo} 抵扣`, depositNo: d!.depositNo },
      { method: 'cash', amount: 100, ref: '' },
    ]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await txOf(t.id)).toMatchObject({ refundCents: 100, refunds: [{ status: 'done', amountCents: 100 }] });
    const report = (await api(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${r.body.businessDate}`)).body as { groups: { kind: string; items: { description: string }[] }[] };
    const back = report.groups.find((x) => x.kind === 'pay_refund_back')!;
    expect(back.items.some((i) => i.description.includes(d!.depositNo) && i.description.includes('原路退回付款人'))).toBe(true);
  });
  await step('CX13：别人付的现金预付多出来，结账要写一句退给谁（记在结账单备注）；抵扣行的方式、编号要对得上', async () => {
    const a = await enter();
    const b = await enter();
    const due = await total([a]);
    const stay = await quote(b);
    expect((await checkout([a], due, [{ method: 'cash', amount: due + stay, ref: '' }], { stays: [{ visitId: b, amount: stay }] })).status).toBe(200);
    const [d] = await depositsOf(b);
    const bTotal = await total([b]);
    const pays = [
      { method: 'cash', amount: bTotal - 100, ref: `押金 ${d!.depositNo} 抵扣`, depositNo: d!.depositNo },
      { method: 'bank_card', amount: 100, ref: 'POS12345' },
    ];
    const noNote = await checkout([b], bTotal, pays);
    expect(noNote.status).toBe(422);
    expect(noNote.body.error.code).toBe('DEPOSIT_RETURN_NOTE');
    const wrong = await checkout([b], bTotal, [{ ...pays[0]!, method: 'wechat' }, pays[1]!], { depositReturnNote: '退给 A 本人' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('DEPOSIT_CHANGED');
    const ok = await checkout([b], bTotal, pays, { depositReturnNote: '退给 A 本人' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.note).toContain('多出的预付退给：退给 A 本人');
  });
  await step('CX09：固定押金照旧一键退；值班经理退自己收的预付不用授权', async () => {
    const v = await enter();
    const dep = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, { clientKey: randomUUID(), amount: 5000, method: 'cash', reason: '外出留牌' });
    expect(dep.status, JSON.stringify(dep.body)).toBe(200);
    const fixed = dep.body.deposits.find((x: { kind: string }) => x.kind === 'deposit');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/deposits/${fixed.id}/refund`, { clientKey: randomUUID() })).status).toBe(200);
    const pre = await api(ctx.app, duty, 'POST', `/api/frontdesk/visits/${v}/deposits`, { clientKey: randomUUID(), amount: 3000, method: 'cash', reason: '预付当前消费', kind: 'current_bill_prepay' });
    expect(pre.status, JSON.stringify(pre.body)).toBe(200);
    const mine = pre.body.deposits.find((x: { kind: string; status: string }) => x.kind === 'current_bill_prepay' && x.status === 'held');
    // 授权不用开：经理退自己收的
    const g = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'sduty', password: PASSWORD, purpose: 'prepay_refund', scope: { depositId: mine.id } });
    expect(g.status).toBe(200); // 收银员申请照样要授权（不是收银员自己收的）
    expect((await api(ctx.app, duty, 'POST', `/api/frontdesk/deposits/${mine.id}/refund`, { clientKey: randomUUID() })).status).toBe(200);
  });
});

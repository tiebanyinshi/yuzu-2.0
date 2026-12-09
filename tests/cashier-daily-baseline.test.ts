// 重点观察：收银敏感日报的四个基线缺陷不再出现；到期 2027-02-28；来源 Issue #332（基线 P1 第 6–9 项）
//   · 原路退款没退成、改线下已退的（没入账整笔退、扫码先付的预付退回付款人），「收款中原路退回」只列不记金额，钱只记在「线下已退」（cashier-daily-failed-refund-double-count）；
//   · 结账单反结账了，手工登记的电子支付、结账前才挂会员用的储值、优惠照样列出但金额记空（cashier-daily-voided-checkout-amount）；
//   · 两个同名的收银员按经办人分成两个人（cashier-daily-distinct-same-name-operators-combined）；
//   · 另一家店的反结账、退款单、撤销消费、前台事件不进本店日结的「异常与提醒」（settlement-report-existing-categories-follow-other-store）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { SensitiveOpsReport } from '../src/shared/sensitive-ops';
import type { SettlementAnomaly } from '../src/shared/types';
import { createStaff } from '../src/server/modules/staff';
import { api, createMember, login, PASSWORD, rechargeBody, setup, type TestContext } from './helpers';

let ctx: TestContext;
let duty: string;
let today: string;
let itemId = 0;
let tagNo = 0;

const enter = async (cookie: string, memberId: number | null = null) => {
  tagNo += 1;
  const r = await api(ctx.app, cookie, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `Q${String(tagNo).padStart(3, '0')}`, zone: 'male', memberId }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0] as { id: number; tagCode: string; visitNo: string };
};
const charge = async (cookie: string, visitId: number) => {
  const r = await api(ctx.app, cookie, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: 9900 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const preview = async (cookie: string, ids: number[]) => (await api<CheckoutPreview>(ctx.app, cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).body;
const settle = async (cookie: string, visitIds: number[], expectedTotal: number, payments: unknown[]) => {
  const r = await api(ctx.app, cookie, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds, expectedTotal, expectedLineDiscount: 0, payments });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { id: number; checkoutNo: string };
};
const anomalies = async (cookie = ctx.owner) => (await api(ctx.app, cookie, 'GET', `/api/settlements/${today}`)).body.anomalies as SettlementAnomaly[];
const report = async () => (await api<SensitiveOpsReport>(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${today}`)).body;
const code = (tail: string) => `1345${String(Date.now()).slice(-10)}${tail}`;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'qduty', displayName: '值班小周', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'qduty');
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '基线果盘', category: '饮品', price: 9900 });
  itemId = a.body.items.find((i: { name: string }) => i.name === '基线果盘').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, duty, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

describe('收银敏感日报（#332 第 6–8 项）', () => {
  it('原路退款没退成、改线下已退：「收款中原路退回」只列不记金额，钱只记一次', async () => {
    const ok = await api(ctx.app, duty, 'POST', '/api/pay/terminal', { clientKey: randomUUID(), provider: 'wechat', purpose: 'checkout', authCode: code('8888'), amountCents: 600 });
    expect(ok.body.status, JSON.stringify(ok.body)).toBe('paid');
    expect((await api(ctx.app, duty, 'POST', `/api/pay/terminal/${ok.body.id}/refund`, { clientKey: randomUUID(), reason: '客人不要了' })).status).toBe(200);
    const bad = await api(ctx.app, duty, 'POST', '/api/pay/terminal', { clientKey: randomUUID(), provider: 'alipay', purpose: 'checkout', authCode: code('3333'), amountCents: 700 });
    expect(bad.body.status, JSON.stringify(bad.body)).toBe('paid');
    const failed = await api(ctx.app, duty, 'POST', `/api/pay/terminal/${bad.body.id}/refund`, { clientKey: randomUUID(), reason: '扫错了金额' });
    expect(failed.body.refunds[0].status, JSON.stringify(failed.body)).toBe('failed');

    // 退款失败还没处理：列出来，金额记空
    const pending = (await anomalies()).filter((x) => x.kind === 'pay_refund_back' && x.docNo === bad.body.outTradeNo);
    expect(pending).toEqual([expect.objectContaining({ amount: null, description: expect.stringContaining('原路没退成，还没处理') })]);

    expect((await api(ctx.app, duty, 'POST', `/api/pay/refunds/${failed.body.refunds[0].id}/resolve`, { action: 'offline', note: '商户后台手工退了', method: 'other' })).status).toBe(200);
    const rows = await anomalies();
    expect(rows.filter((x) => x.kind === 'pay_refund_back').map((x) => [x.docNo, x.amount])).toEqual([
      [ok.body.outTradeNo, 600],
      [bad.body.outTradeNo, null],
    ]);
    expect(rows.find((x) => x.kind === 'pay_refund_back' && x.docNo === bad.body.outTradeNo)!.description).toContain('已改线下已退');
    expect(rows.filter((x) => x.kind === 'pay_refund_offline').map((x) => x.amount)).toEqual([700]);
    const r = await report();
    expect(r.groups.find((g) => g.kind === 'pay_refund_back')!.amount).toBe(600);
    expect(r.groups.find((g) => g.kind === 'pay_refund_offline')!.amount).toBe(700);
  });

  it('结账单反结账了：手工登记的电子支付、补记会员用的储值照样列出，金额记空；反结账那一行按整单记', async () => {
    const m = await createMember(ctx, '基线会员');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 100000, 0))).status).toBe(200);
    const v = await enter(ctx.clerk);
    await charge(ctx.clerk, v.id);
    // 收银台改版 CX60：挂会员要刷卡（给这位会员发一张卡）
    await ctx.sql`INSERT INTO member_cards (card_no, member_id, issued_by, client_key, request_hash) VALUES ('Q332BIND01', ${m.id}, ${ctx.ownerId}, ${randomUUID()}, 'test')`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/member`, { via: 'card', cardNo: 'Q332BIND01' })).status).toBe(200);
    const total = (await preview(ctx.clerk, [v.id])).totalAmount;
    const done = await settle(ctx.clerk, [v.id], total, [
      { method: 'wallet', memberId: m.id, amount: 4000, expectedSplit: { principal: 4000, bonus: 0 } },
      { method: 'wechat', amount: total - 4000, ref: '5566' },
    ]);
    const before = (await anomalies()).filter((x) => x.docNo === done.checkoutNo);
    expect(before.find((x) => x.kind === 'manual_epay')!.amount).toBe(total - 4000);
    expect(before.find((x) => x.kind === 'wallet_bind')!.amount).toBe(4000);

    const voided = await api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${done.id}/void`, { clientKey: randomUUID(), reason: '结错了账', expectedTotal: total });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    const after = (await anomalies()).filter((x) => x.docNo === done.checkoutNo);
    expect(after.find((x) => x.kind === 'manual_epay')).toEqual(expect.objectContaining({ amount: null, description: expect.stringContaining('结账单已反结账') }));
    expect(after.find((x) => x.kind === 'wallet_bind')).toEqual(expect.objectContaining({ amount: null, description: expect.stringContaining('结账单已反结账') }));
    expect(after.find((x) => x.kind === 'checkout_void')!.amount).toBe(total);
    const g = (await report()).groups;
    expect(
      g
        .find((x) => x.kind === 'manual_epay')!
        .items.filter((i) => i.docNo === done.checkoutNo)
        .map((i) => i.amount),
    ).toEqual([null]);
  });

  it('两个同名的收银员：按经办人分成两个人，名字后面带编号', async () => {
    const a = await createStaff(ctx.sql, { username: 'samea', displayName: '同名收银', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    const b = await createStaff(ctx.sql, { username: 'sameb', displayName: '同名收银', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    for (const username of ['samea', 'sameb']) {
      const cookie = await login(ctx.app, username);
      expect((await api(ctx.app, cookie, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
      const v = await enter(cookie);
      await charge(cookie, v.id);
      const total = (await preview(cookie, [v.id])).totalAmount;
      await settle(cookie, [v.id], total, [{ method: 'alipay', amount: total, ref: username }]);
    }
    const people = (await report()).byStaff.filter((p) => p.name.startsWith('同名收银'));
    const ids = [Number(a), Number(b)].sort((x, y) => x - y);
    expect(people.map((p) => p.staffId).sort((x, y) => x! - y!)).toEqual(ids);
    expect(people.map((p) => p.name).sort()).toEqual(ids.map((id) => `同名收银（编号 ${id}）`).sort());
    for (const p of people) expect(p.kinds).toEqual([{ kind: 'manual_epay', label: '手工登记的电子支付', count: 1 }]);
  });

  it('扫码先付的预付原路退回付款人没退成、改线下已退（CX13）：同样只列不记金额，钱只记在「线下已退」', async () => {
    const a = await enter(duty);
    const b = await enter(duty);
    await charge(duty, a.id);
    const due = (await preview(duty, [a.id])).totalAmount;
    const stay = (await api(ctx.app, duty, 'GET', `/api/frontdesk/visits/${b.id}/prepay-quote`)).body.currentDueCents as number;
    // 尾号 3333：到账，但原路退款失败
    const t = await api(ctx.app, duty, 'POST', '/api/pay/terminal', {
      clientKey: randomUUID(),
      provider: 'wechat',
      purpose: 'checkout',
      authCode: code('3333'),
      amountCents: due + stay,
      visitIds: [a.id],
    });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    const done = await api(ctx.app, duty, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [a.id],
      expectedTotal: due,
      expectedLineDiscount: 0,
      payments: [{ method: 'wechat', amount: due + stay, ref: '', payTxId: t.body.id }],
      stays: [{ visitId: b.id, amount: stay }],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const [d] = (await api(ctx.app, duty, 'GET', `/api/frontdesk/visits/${b.id}`)).body.deposits as { id: number; depositNo: string }[];
    // 值班经理退自己收的预付不用授权；原路退回付款人
    expect((await api(ctx.app, duty, 'POST', `/api/frontdesk/deposits/${d!.id}/refund`, { clientKey: randomUUID() })).status).toBe(200);
    const tx = (await api(ctx.app, duty, 'GET', `/api/pay/terminal/${t.body.id}`)).body as { refunds: { id: number; status: string }[] };
    expect(tx.refunds.map((r) => r.status)).toEqual(['failed']);
    const back = () => anomalies().then((rows) => rows.filter((x) => x.kind === 'pay_refund_back' && x.docNo === t.body.outTradeNo));
    expect(await back()).toEqual([expect.objectContaining({ amount: null, description: expect.stringContaining('原路没退成，还没处理') })]);

    expect((await api(ctx.app, duty, 'POST', `/api/pay/refunds/${tx.refunds[0]!.id}/resolve`, { action: 'offline', note: '商户后台手工退了', method: 'other' })).status).toBe(200);
    const [row] = await back();
    expect(row).toEqual(expect.objectContaining({ amount: null, description: expect.stringContaining(d!.depositNo) }));
    expect(row!.description).toContain('已改线下已退');
    expect((await anomalies()).filter((x) => x.kind === 'pay_refund_offline' && x.docNo === t.body.outTradeNo).map((x) => x.amount)).toEqual([stay]);
  });
});

describe('日结「异常与提醒」按门店（#332 第 9 项）', () => {
  it('另一家店的反结账不进本店的日结；在那家店看得到', async () => {
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '基线主体' });
    const store = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'QX', name: '基线二店', entityId: entity.body.id })).body.id as number;
    const created = await createStaff(ctx.sql, { username: 'qxduty', displayName: '二店值班', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/staff/${created}/stores`, { storeIds: [store] })).status).toBe(200);
    const other = await login(ctx.app, 'qxduty');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: store })).status).toBe(200);
    try {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'QX', from: 1, to: 2, width: 2, zone: 'male' })).status).toBe(200);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
    }
    expect((await api(ctx.app, other, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
    const inn = await api(ctx.app, other, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'QX01', zone: 'male' }] });
    expect(inn.status, JSON.stringify(inn.body)).toBe(201);
    const visitId = inn.body.visits[0].id as number;
    await charge(other, visitId);
    const total = (await preview(other, [visitId])).totalAmount;
    const done = await settle(other, [visitId], total, [{ method: 'cash', amount: total }]);
    const voided = await api(ctx.app, other, 'POST', `/api/frontdesk/checkouts/${done.id}/void`, { clientKey: randomUUID(), reason: '二店结错了', expectedTotal: total });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);

    expect((await anomalies(ctx.owner)).filter((x) => x.docNo === done.checkoutNo)).toEqual([]);
    expect((await anomalies(other)).filter((x) => x.docNo === done.checkoutNo).map((x) => x.kind)).toContain('checkout_void');
  });
});

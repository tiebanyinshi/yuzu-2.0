// 收银台抢救 · 结账金额的特征化用例（docs/CASHIER_RESCUE.md 第 1 节第 1 步：动后端之前先锁住现在的行为）。
// 几种常见的结账：单张牌（门票 + 一个项目）、门票跳档、同行两张一起结、先收预付再结（押金抵扣）、会员储值付、储值 + 现金混付。
// 每种都把「预结 → 结账 → 结账单 → 收款 / 押金 / 储值流水」里和钱有关的数字抹掉编号与时刻后整个比对；
// 这些数字是照现在的代码跑出来的（不判断对错，只锁行为）。以后改后端，这里一变就先停下来判断是不是有意的，有意的连同原因一起改这里。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../src/server/lib/context';
import { checkout, getCheckout, previewCheckout, type CheckoutInputData } from '../src/server/modules/frontdesk/checkout';
import { checkin } from '../src/server/modules/frontdesk/visits';
import type { CheckoutDetail, CheckoutPreview } from '../src/shared/checkout';
import { api, createMember, rechargeBody, setup, type TestContext } from './helpers';

const H = 3_600_000;
let ctx: TestContext;
let clerk: Actor;
let deps: { sql: TestContext['sql']; config: TestContext['config'] };
let scrub: number;
let tea: number;

const enter = async (tags: string[], at: Date, extra: Record<string, unknown>[] = []) => {
  const r = await checkin(deps, { clientKey: randomUUID(), guests: tags.map((tagCode, i) => ({ tagCode, zone: 'male' as const, ...extra[i] })) }, { actor: clerk, at });
  return r.visits.map((v) => v.id);
};
const charge = async (visitId: number, itemId: number, quantity: number, expectedTotal: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity }], expectedTotal });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const pay = (visitIds: number[], expectedTotal: number, payments: CheckoutInputData['payments'], at: Date) =>
  checkout(deps, { clientKey: randomUUID(), visitIds, expectedTotal, payments }, { actor: clerk, at });

/** 预结里和钱有关的：每张牌的门票（档数、金额）、明细、应收；合计、单项优惠、折扣基数、押着的押金 */
const previewShape = (p: CheckoutPreview) => ({
  visits: p.visits.map((v) => ({
    tag: v.tagCode,
    ticket: v.ticket ? { name: v.ticket.name, segments: v.ticket.segments, amount: v.ticket.amount } : null,
    lines: v.lines.map((l) => ({ name: l.name, quantity: l.quantity, amount: l.amount, discount: l.discount })),
    linesAmount: v.linesAmount,
    amount: v.amount,
  })),
  totalAmount: p.totalAmount,
  lineDiscountAmount: p.lineDiscountAmount ?? 0,
  discountBase: p.discountBase ?? null,
  deposits: (p.deposits ?? []).map((d) => ({ kind: d.kind, method: d.method, amount: d.amount, status: d.status })),
});

/** 结账单里和钱有关的：合计、每张账单、每笔收款（储值的本金 / 赠金）；再从库里读这张结账单的押金抵扣、会员储值流水 */
const checkoutShape = async (done: CheckoutDetail) => {
  const d = await getCheckout(ctx.sql, done.id);
  const deposits = await ctx.sql<{ kind: string; method: string; amount: number; status: string }[]>`
    SELECT kind, method, amount::int, status FROM tag_deposits WHERE checkout_id = ${done.id} ORDER BY id`;
  const ledger = await ctx.sql<{ entryType: string; principalDelta: number; bonusDelta: number }[]>`
    SELECT l.entry_type, l.principal_delta::int, l.bonus_delta::int FROM ledger_entries l JOIN consumptions c ON c.id = l.consumption_id
    WHERE c.checkout_id = ${done.id} ORDER BY l.id`;
  return {
    status: d.status,
    totalAmount: d.totalAmount,
    bills: d.bills.map((b) => ({ tag: b.tagCode, amount: b.amount, ticketName: b.ticketName, ticketSegments: b.ticketSegments, ticketAmount: b.ticketAmount })),
    payments: d.payments.map((p) => ({
      method: p.method,
      amount: p.amount,
      ...(p.consumption ? { principal: p.consumption.principal, bonus: p.consumption.bonus } : {}),
    })),
    deposits,
    ledger,
  };
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  clerk = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false };
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Z', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '搓澡', category: '洗浴', price: 6800 });
  scrub = a.body.items.find((i: { name: string }) => i.name === '搓澡').id;
  const b = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '菊花茶', category: '饮品', price: 1800 });
  tea = b.body.items.find((i: { name: string }) => i.name === '菊花茶').id;
  // 收预付要先开班（押金是收款）
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
});
afterAll(async () => ctx.close());

describe('结账金额特征化（收银台抢救：动后端之前锁住现在的结果）', () => {
  it('单张牌：在店 3 小时，门票 12 小时档 + 搓澡 + 两杯茶，现金收刚好', async () => {
    const at = new Date();
    const [v] = await enter(['Z001'], new Date(at.getTime() - 3 * H));
    await charge(v!, scrub, 1, 6800);
    await charge(v!, tea, 2, 3600);
    const p = await previewCheckout(deps, [v!], at);
    expect(previewShape(p)).toEqual({
      visits: [
        {
          tag: 'Z001',
          ticket: { name: '不含餐', segments: 1, amount: 49900 },
          lines: [
            { name: '搓澡', quantity: 1, amount: 6800, discount: 0 },
            { name: '菊花茶', quantity: 2, amount: 3600, discount: 0 },
          ],
          linesAmount: 10400,
          amount: 60300,
        },
      ],
      totalAmount: 60300,
      lineDiscountAmount: 0,
      discountBase: 60300,
      deposits: [],
    });
    const done = await pay([v!], 60300, [{ method: 'cash', amount: 60300 }], at);
    expect(await checkoutShape(done)).toEqual({
      status: 'completed',
      totalAmount: 60300,
      bills: [{ tag: 'Z001', amount: 60300, ticketName: '不含餐', ticketSegments: 1, ticketAmount: 49900 }],
      payments: [{ method: 'cash', amount: 60300 }],
      deposits: [],
      ledger: [],
    });
  });

  it('门票跳档：在店 13 小时（过了 12 小时加宽限），门票按 24 小时档', async () => {
    const at = new Date();
    const [v] = await enter(['Z002'], new Date(at.getTime() - 13 * H));
    const p = await previewCheckout(deps, [v!], at);
    expect(previewShape(p).visits[0]!.ticket).toEqual({ name: '不含餐', segments: 2, amount: 59900 });
    expect(p.totalAmount).toBe(59900);
    const done = await pay([v!], 59900, [{ method: 'cash', amount: 59900 }], at);
    expect((await checkoutShape(done)).bills).toEqual([{ tag: 'Z002', amount: 59900, ticketName: '不含餐', ticketSegments: 2, ticketAmount: 59900 }]);
  });

  it('同行两张一起结：两张账单各自的门票与明细，一笔现金', async () => {
    const at = new Date();
    const [a, b] = await enter(['Z003', 'Z004'], new Date(at.getTime() - 2 * H));
    await charge(b!, scrub, 1, 6800);
    const p = await previewCheckout(deps, [a!, b!], at);
    expect(previewShape(p).visits.map((v) => ({ tag: v.tag, amount: v.amount }))).toEqual([
      { tag: 'Z003', amount: 49900 },
      { tag: 'Z004', amount: 56700 },
    ]);
    expect(p.totalAmount).toBe(106600);
    const done = await pay([a!, b!], 106600, [{ method: 'cash', amount: 106600 }], at);
    expect(await checkoutShape(done)).toEqual({
      status: 'completed',
      totalAmount: 106600,
      bills: [
        { tag: 'Z003', amount: 49900, ticketName: '不含餐', ticketSegments: 1, ticketAmount: 49900 },
        { tag: 'Z004', amount: 56700, ticketName: '不含餐', ticketSegments: 1, ticketAmount: 49900 },
      ],
      payments: [{ method: 'cash', amount: 106600 }],
      deposits: [],
      ledger: [],
    });
  });

  it('先收预付再结（买单不离场的做法）：押着的预付在结账时抵扣，只收后来的', async () => {
    const at = new Date();
    const [v] = await enter(['Z005'], new Date(at.getTime() - 2 * H));
    await charge(v!, scrub, 1, 6800);
    // 预付此刻应收的全额（门票 + 搓澡），之后又喝了一杯茶
    const dep = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/deposits`, {
      clientKey: randomUUID(),
      amount: 56700,
      method: 'cash',
      reason: '预付当前消费',
      ref: '',
      kind: 'current_bill_prepay',
      payerNote: '',
    });
    expect(dep.status, JSON.stringify(dep.body)).toBe(200);
    await charge(v!, tea, 1, 1800);
    const p = await previewCheckout(deps, [v!], at);
    expect(previewShape(p)).toMatchObject({
      totalAmount: 58500,
      deposits: [{ kind: 'current_bill_prepay', method: 'cash', amount: 56700, status: 'held' }],
    });
    // 结账：收银台照押金的收款方式带一笔「押金 … 抵扣」（seedPresets），再现金补 1800
    const held = p.deposits![0]!;
    const done = await pay(
      [v!],
      58500,
      [
        { method: 'cash', amount: 56700, ref: `押金 ${held.depositNo} 抵扣` },
        { method: 'cash', amount: 1800 },
      ],
      at,
    );
    expect(await checkoutShape(done)).toEqual({
      status: 'completed',
      totalAmount: 58500,
      bills: [{ tag: 'Z005', amount: 58500, ticketName: '不含餐', ticketSegments: 1, ticketAmount: 49900 }],
      // 现在的做法：押金抵扣在结账单上就是一笔同样方式的收款（备注「押金 … 抵扣」），押金那一笔在同一事务里记成「已退」（退给了这次结账）
      payments: [
        { method: 'cash', amount: 56700 },
        { method: 'cash', amount: 1800 },
      ],
      deposits: [{ kind: 'current_bill_prepay', method: 'cash', amount: 56700, status: 'refunded' }],
      ledger: [],
    });
  });

  it('会员储值付全额：先扣本金再扣赠金，储值流水一条消费', async () => {
    const at = new Date();
    const m = await createMember(ctx, '特征化储值', '19900009001');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 50000, 5000))).status).toBe(200);
    const [v] = await enter(['Z006'], new Date(at.getTime() - 2 * H), [{ memberId: m.id }]);
    await charge(v!, tea, 1, 1800);
    const p = await previewCheckout(deps, [v!], at);
    expect(p.totalAmount).toBe(51700);
    const done = await pay([v!], 51700, [{ method: 'wallet', memberId: m.id, amount: 51700, expectedSplit: { principal: 50000, bonus: 1700 } }], at);
    expect(await checkoutShape(done)).toEqual({
      status: 'completed',
      totalAmount: 51700,
      bills: [{ tag: 'Z006', amount: 51700, ticketName: '不含餐', ticketSegments: 1, ticketAmount: 49900 }],
      payments: [{ method: 'wallet', amount: 51700, principal: 50000, bonus: 1700 }],
      deposits: [],
      ledger: [{ entryType: 'consume', principalDelta: -50000, bonusDelta: -1700 }],
    });
    const after = (await api(ctx.app, ctx.clerk, 'GET', `/api/members/${m.id}`)).body as { principalBalance: number; bonusBalance: number };
    expect({ principal: after.principalBalance, bonus: after.bonusBalance }).toEqual({ principal: 0, bonus: 3300 });
  });

  it('储值 + 现金混付：储值付一部分，余下现金', async () => {
    const at = new Date();
    const m = await createMember(ctx, '特征化混付', '19900009002');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 30000, 0))).status).toBe(200);
    const [v] = await enter(['Z007'], new Date(at.getTime() - 2 * H), [{ memberId: m.id }]);
    const done = await pay(
      [v!],
      49900,
      [
        { method: 'wallet', memberId: m.id, amount: 30000, expectedSplit: { principal: 30000, bonus: 0 } },
        { method: 'cash', amount: 19900 },
      ],
      at,
    );
    expect(await checkoutShape(done)).toEqual({
      status: 'completed',
      totalAmount: 49900,
      bills: [{ tag: 'Z007', amount: 49900, ticketName: '不含餐', ticketSegments: 1, ticketAmount: 49900 }],
      deposits: [],
      ledger: [{ entryType: 'consume', principalDelta: -30000, bonusDelta: 0 }],
      payments: [
        { method: 'wallet', amount: 30000, principal: 30000, bonus: 0 },
        { method: 'cash', amount: 19900 },
      ],
    });
  });
});

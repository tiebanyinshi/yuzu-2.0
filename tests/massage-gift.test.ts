// 按摩礼遇（店主 2026-12-12 至 12-13，docs/CASHIER_GIFTS.md，docs/PENDING_DECISIONS.md AY1–AY15）：结账核对与结账。
//   · 会员每满 ¥1600、非会员每满 ¥1800（按每张手牌自己的按摩，价目表「按摩及助浴」的板块与对接这张表的都算）减一张裸票；
//   · 先减本牌，多的减同一张结账单里的同行；含餐票只减裸票那部分；免票不减；
//   · 结账时记成门票那一行的自动折扣（规则 massage_gift），结账单「单项折扣」与小票写明；反结账撤下；
//   · 按摩用了次卡就不送：没点「不用按摩礼遇」用次卡抵了得礼遇那张牌的按摩，整笔拒绝；点了就照常用次卡；
//   · 后台能关、能改门槛。
// 算法的细处（价高的先、作废、24 小时档）在 tests/cashier-gifts.test.ts。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview, TicketType } from '../src/shared/checkout';
import type { CountCardType } from '../src/shared/count-cards';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { backfillStoreLinkedCodes } from '../src/server/modules/price-catalog/store-linked';
import { api, createMember, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem, chargeVisit } from './desk-kit';

let ctx: TestContext;
let tagNo = 0;
const item: Record<string, number> = {};
const ticket: Record<string, number> = {};

const enter = async (o: { ticket?: string; memberId?: number; lines?: [string, number][] }) => {
  const { id, tagCode: code } = await checkinTag(ctx, seqTag('M', ++tagNo), { ...(o.ticket ? { ticketTypeId: ticket[o.ticket] } : {}), ...(o.memberId ? { memberId: o.memberId } : {}) });
  if (o.lines?.length) {
    const prices = (await ctx.sql<{ id: number; price: number }[]>`SELECT id, price FROM service_items WHERE id IN ${ctx.sql(o.lines.map(([n]) => item[n]!))}`).reduce(
      (m, r) => m.set(Number(r.id), Number(r.price)),
      new Map<number, number>(),
    );
    await chargeVisit(
      ctx,
      id,
      o.lines.map(([n, quantity]) => ({ itemId: item[n], quantity })),
      o.lines.reduce((s, [n, q]) => s + prices.get(item[n]!)! * q, 0),
    );
  }
  return { id, code };
};
const preview = async (ids: number[], off = false) =>
  (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}${off ? '&massageGift=off' : ''}`)).body;
const payCash = (ids: number[], p: CheckoutPreview, extra: Record<string, unknown> = {}, payments?: Record<string, unknown>[]) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    expectedLineDiscount: p.lineDiscountAmount,
    payments: payments ?? [{ method: 'cash', amount: p.totalAmount - (p.lineDiscountAmount ?? 0) }],
    ...extra,
  });
const giftRows = (checkoutId: number) =>
  ctx.sql<{ visitId: number; amount: number; finalAmount: number; reason: string; status: string }[]>`
    SELECT v.id AS visit_id, d.list_amount AS amount, d.final_amount, d.reason, d.status
    FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id JOIN visits v ON v.bill_id = d.bill_id
    JOIN checkouts c ON c.id = ${checkoutId} AND l.post_key = c.client_key
    WHERE d.rule = 'massage_gift' ORDER BY v.id`;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, category, price] of [
    ['全身按摩', '大堂按摩', 80_000],
    ['精油 SPA', 'SPA', 100_000],
    ['足疗套餐', '足疗', 40_000],
    ['果盘', '餐饮', 3_800],
  ] as const) {
    item[name] = await addItem(ctx, { name, category, price });
  }
  // 足疗套餐的类别不在 9 个板块里，但对接的是价目表「按摩及助浴」：也算按摩
  await ctx.sql`UPDATE service_items SET catalog_key = 'massage|足浴|足疗|足疗套餐' WHERE id = ${item['足疗套餐']!}`;
  const types = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body as { id: number; name: string }[];
  for (const t of types) ticket[t.name] = t.id;
});
afterAll(async () => ctx?.close());

test('按摩礼遇', async ({ step }) => {
  await step('会员满 ¥3200 得两张：先减本牌（含餐票只减 ¥499、餐费照收），多的一张减同行；免票不减；结账记成门票的自动折扣，小票写原因；反结账撤下', async () => {
    const m = await createMember(ctx, '礼遇会员');
    const a = await enter({
      ticket: '含餐门票',
      memberId: m.id,
      lines: [
        ['全身按摩', 2],
        ['精油 SPA', 1],
        ['足疗套餐', 1],
        ['果盘', 1],
      ],
    });
    const b = await enter({ ticket: '不含餐' });
    const c = await enter({ ticket: '儿童免票（1 米以下）' });
    const ids = [a.id, b.id, c.id];
    const p = await preview(ids);
    // 按摩 = 160000 + 100000 + 40000 = 300000（果盘不算）：会员满 1600 一张……不够两张；再挂一个按摩够 3200
    expect(p.massageGift?.plan.visits.find((v) => v.visitId === a.id)).toMatchObject({ massage: 300_000, earned: 1 });
    expect(
      (
        await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${a.id}/charges`, {
          clientKey: randomUUID(),
          lines: [{ itemId: item['足疗套餐'], quantity: 1 }],
          expectedTotal: 40_000,
        })
      ).status,
    ).toBe(200);
    const q = await preview(ids);
    const of = (id: number) => q.visits.find((v) => v.visitId === id)!;
    expect(q.massageGift).toMatchObject({ off: false, plan: { earned: 2, used: 2, total: 99_800 } });
    expect(of(a.id).ticket!.gift).toEqual({ amount: 49_900, note: '按摩礼遇 −¥499（按摩 ¥3,400，满 ¥1,600 · 2 张）' });
    expect(of(b.id).ticket!.gift).toEqual({ amount: 49_900, note: `按摩礼遇 −¥499（同行 ${a.code} 的按摩）` });
    expect(of(c.id).ticket?.gift ?? null).toBeNull();
    expect(q.lineDiscountAmount).toBe(99_800);
    expect(of(a.id).lineDiscount).toBe(49_900);

    const done = await payCash(ids, q);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const rows = await giftRows(done.body.id);
    expect(rows.map((r) => [r.visitId, r.amount, r.finalAmount, r.status])).toEqual([
      [a.id, 69_900, 20_000, 'active'],
      [b.id, 49_900, 0, 'active'],
    ]);
    expect(done.body.payments.find((x: { method: string }) => x.method === 'line_discount')).toMatchObject({ amount: 99_800 });
    const print = (await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${done.body.id}`)).body as {
      bills: { lines: { name: string; lineDiscount: { finalAmount: number; rule: string | null; note?: string } | null }[] }[];
    };
    const ticketLine = print.bills.flatMap((bl) => bl.lines).find((l) => l.lineDiscount?.rule === 'massage_gift' && l.lineDiscount.finalAmount === 20_000)!;
    expect(ticketLine.lineDiscount!.note).toBe('按摩礼遇 −¥499（按摩 ¥3,400，满 ¥1,600 · 2 张）');
    // 自检（cli check）全过：部门营业额快照分摊的优惠 = 单项折扣（含礼遇）、结账金额 = 明细合计
    const failed = async () => (await frontdeskChecks(ctx.sql)).filter((x) => !x.ok).map((x) => `${x.key}：${x.detail}`);
    expect(await failed()).toEqual([]);

    // 反结账：门票那一行作废，礼遇撤下；重新核对照样算
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.body.id}/void`, { reason: '收款方式记错' })).status).toBe(200);
    expect((await giftRows(done.body.id)).map((r) => r.status)).toEqual(['revoked', 'revoked']);
    expect(await failed()).toEqual([]);
    expect((await preview(ids)).lineDiscountAmount).toBe(99_800);
  });
  await step('非会员每满 ¥1800：差一点的不减；按摩用了次卡就不送——没点「不用按摩礼遇」用次卡抵按摩整笔拒绝，点了照常用次卡；没票可减的不拦', async () => {
    // 非会员按摩 ¥1,600：会员够一张，非会员不到 ¥1,800
    const near = await enter({
      ticket: '不含餐',
      lines: [
        ['全身按摩', 1],
        ['足疗套餐', 2],
      ],
    });
    const pn = await preview([near.id]);
    expect(pn.massageGift).toMatchObject({ plan: { earned: 0, total: 0 } });
    expect(pn.lineDiscountAmount).toBe(0);

    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { countCardSales: true })).status).toBe(200);
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/admin/count-card-types', { name: '按摩 5 次卡', itemIds: [item['全身按摩']!], uses: 5, price: 300_000, validDays: 365 });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const type = (made.body as CountCardType[]).find((t) => t.name === '按摩 5 次卡')!;
    const m = await createMember(ctx, '次卡会员');
    const sold = await api(ctx.app, ctx.clerk, 'POST', '/api/count-cards', {
      clientKey: randomUUID(),
      memberId: m.id,
      typeId: type.id,
      expectedVersion: type.version,
      expectedPrice: type.price,
      method: 'cash',
    });
    expect(sold.status, JSON.stringify(sold.body)).toBe(200);
    const cardId = sold.body.card.id as number;

    const v = await enter({ ticket: '不含餐', memberId: m.id, lines: [['全身按摩', 2]] });
    const on = await preview([v.id]);
    expect(on.visits[0]!.ticket!.gift).toMatchObject({ amount: 49_900 });
    const withCard = (p: CheckoutPreview) => [
      { method: 'count_card', cardId, uses: 1, amount: 80_000 },
      { method: 'cash', amount: p.totalAmount - (p.lineDiscountAmount ?? 0) - 80_000 },
    ];
    const refused = await payCash([v.id], on, {}, withCard(on));
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('MASSAGE_GIFT_CONFLICT');

    const off = await preview([v.id], true);
    expect(off.massageGift).toMatchObject({ off: true, plan: { earned: 0 } });
    expect(off.visits[0]!.ticket!.gift ?? null).toBeNull();
    expect(off.lineDiscountAmount).toBe(0);
    // 礼遇关着带上来的应收、单项折扣是另一套：服务端按「不用」算，对得上
    const ok = await payCash([v.id], off, { massageGift: false }, withCard(off));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await giftRows(ok.body.id)).toEqual([]);

    // 得了张数却没有票可减（只有免票）：礼遇没送出东西，不点「不用按摩礼遇」也能用次卡抵按摩
    const free = await enter({ ticket: '儿童免票（1 米以下）', memberId: m.id, lines: [['全身按摩', 2]] });
    const pf = await preview([free.id]);
    expect(pf.massageGift).toMatchObject({ off: false, plan: { earned: 1, used: 0, total: 0 } });
    const paid = await payCash([free.id], pf, {}, withCard(pf));
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(await giftRows(paid.body.id)).toEqual([]);
  });
  await step('后台能关、能改门槛：关了不减；改成每满 ¥800 一张；门槛不对的保存不了', async () => {
    const v = await enter({ ticket: '不含餐', lines: [['全身按摩', 1]] });
    expect((await preview([v.id])).lineDiscountAmount).toBe(0);
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body;
    expect(rules.massageGift).toEqual({ enabled: true, memberEvery: 160_000, guestEvery: 180_000, bare12hCode: null, bare24hCode: null });
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/frontdesk/rules', { massageGift: { ...rules.massageGift, guestEvery: 80_000 } })).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { massageGift: { ...rules.massageGift, guestEvery: 0 } })).status).toBe(400);
    try {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { massageGift: { ...rules.massageGift, guestEvery: 80_000 } })).status).toBe(200);
      expect((await preview([v.id])).visits[0]!.ticket!.gift).toMatchObject({ amount: 49_900 });
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { massageGift: { ...rules.massageGift, guestEvery: 80_000, enabled: false } })).status).toBe(200);
      const closed = await preview([v.id]);
      expect(closed.massageGift).toBeNull();
      expect(closed.lineDiscountAmount).toBe(0);
    } finally {
      await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { massageGift: rules.massageGift });
    }
  });
  await step('裸票跟门票价走（店主 2026-12-13）：没选的自动取最便宜的不含餐票；按编码选了的跟那张票改价；选含餐票、12 小时票当 24 小时的保存不了', async () => {
    // 升级前就有的票种在应用启动时补编码；测试库不走启动这一步，照样补一遍
    await backfillStoreLinkedCodes(ctx.sql);
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.massageGift;
    const types = async () => (await api<TicketType[]>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body;
    const codeOf = async (name: string) => (await types()).find((t) => t.name === name)!.itemCode!;
    const save = (g: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { massageGift: { ...rules, ...g } });
    const m = await createMember(ctx, '裸票会员');
    // 含餐门票 ¥699 比裸票贵：减多少就是裸票价
    const v = await enter({ ticket: '含餐门票', memberId: m.id, lines: [['全身按摩', 2]] });
    const cut = async () => (await preview([v.id])).visits[0]!.ticket!.gift?.amount ?? 0;
    expect(await cut()).toBe(49_900);
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', {
      note: '',
      active: true,
      isDefault: false,
      sortOrder: 95,
      autoPick: false,
      name: '12 不含餐促销票',
      hours: 12,
      price: 45_900,
      meals: 0,
    });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    try {
      // 没选：自动取在用的不含餐票里最便宜的
      expect(await cut()).toBe(45_900);
      const bare = await codeOf('不含餐');
      expect(bare).toMatch(/^MD/);
      expect((await save({ bare12hCode: bare })).status).toBe(200);
      expect(await cut()).toBe(49_900);
      // 门票改价，礼遇跟着变
      await ctx.sql`UPDATE ticket_types SET price_12h = 52900 WHERE name = '不含餐'`;
      expect(await cut()).toBe(52_900);
      // 含餐票不能当裸票；12 小时票不能当 24 小时裸票
      expect((await save({ bare12hCode: await codeOf('含餐门票') })).status).toBe(400);
      expect((await save({ bare24hCode: await codeOf('12 不含餐促销票') })).status).toBe(400);
      expect((await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.massageGift.bare12hCode).toBe(bare);
    } finally {
      await ctx.sql`UPDATE ticket_types SET price_12h = 49900 WHERE name = '不含餐'`;
      await ctx.sql`UPDATE ticket_types SET active = false WHERE name = '12 不含餐促销票'`;
      await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { massageGift: rules });
    }
  });
});

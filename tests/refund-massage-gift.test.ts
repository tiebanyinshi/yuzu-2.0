// 退掉换来免票的按摩，门票钱扣回来（店主 2027-01-02，JD8；算法的细处在 refund-gift-unit.test.ts）：
//   · 拦住：按摩全额退、门票照样白送还没人知道——服务端按累计核对，没扣回又没写「连门票一起送」的原因就拒绝，分几次退、份数填 0 都绕不过去；
//   · 不误伤：没有按摩礼遇的单、退完还够门槛的、退的是没换票那位的按摩、以前提交还没批的申请，照常办得下去。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CashierRequestView } from '../src/shared/cashier-v8230';
import type { CheckoutPreview, RefundDetail, RefundOptions } from '../src/shared/checkout';
import { refundDefaults } from '../src/shared/refund-gift';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { addItem, chargeVisit, checkinTag, checkoutPreview, frontdeskChecksOk, postCheckout, seqTag } from './desk-kit';

let ctx: TestContext;
let duty: string;
let tagNo = 0;
const item: Record<string, number> = {};
const price: Record<string, number> = { 精油推背: 100_000, 肩颈按摩: 80_000, 果盘: 8800 };
const ticket: Record<string, number> = {};
const TICKET = 49_900;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, category] of [
    ['精油推背', 'SPA'],
    ['肩颈按摩', '大堂按摩'],
    ['果盘', '饮品'],
  ] as const)
    item[name] = await addItem(ctx, { name, category, price: price[name] });
  for (const t of (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body as { id: number; name: string }[]) ticket[t.name] = t.id;
  for (const cookie of [ctx.clerk, duty]) expect((await api(ctx.app, cookie, 'POST', '/api/shifts', { openingCash: 100_000 })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx?.close());

/** 入场、挂账（一份一行） */
const enter = async (names: string[], ticketName = '不含餐') => {
  const v = await checkinTag(ctx, seqTag('G', ++tagNo), { ticketTypeId: ticket[ticketName] });
  const lines: number[] = [];
  for (const n of names) {
    const d = await chargeVisit(ctx, v.id, [{ itemId: item[n], quantity: 1 }], price[n]!);
    lines.push(Math.max(...d.lines.filter((l) => l.status === 'active').map((l) => l.id)));
  }
  return { id: v.id, lines };
};
type Pay = { method: string; amount: number } & Record<string, unknown>;
const settle = async (ids: number[], pay: (due: number, p: CheckoutPreview) => Pay[] = (due) => [{ method: 'cash', amount: due }]) => {
  const p = await checkoutPreview<CheckoutPreview>(ctx, ids);
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  const c = await postCheckout(ctx, ids, p.totalAmount, pay(due, p), { expectedLineDiscount: p.lineDiscountAmount });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  return { id: c.body.id as number, due, off: p.lineDiscountAmount ?? 0 };
};
const options = async (checkoutId: number, cookie = duty) => {
  const r = await api<RefundOptions>(ctx.app, cookie, 'GET', `/api/frontdesk/checkouts/${checkoutId}/refund-options`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
type Line = [name: string, quantity: number, amount?: number];
const KEY: Record<string, string> = { 精油推背: 'SPA', 肩颈按摩: '大堂按摩', 果盘: '饮品' };
/** 要退的几项；不写金额的用页面的默认金额（与退款区同一个函数） */
const picks = async (checkoutId: number, lines: Line[]) => {
  const keys = lines.map(([name, quantity, amount]) => ({ category: KEY[name]!, name, quantity, amount: amount ?? null }));
  const amounts = refundDefaults(await options(checkoutId), keys);
  return keys.map((k, n) => ({ ...k, amount: amounts[n]! }));
};
const body = (items: { amount: number }[], extra: Record<string, unknown> = {}) => ({
  items,
  payments: [{ method: 'cash', amount: items.reduce((n, i) => n + i.amount, 0) }],
  reason: '手法不好，客人投诉',
  ...extra,
});
const refund = async (checkoutId: number, lines: Line[], extra: Record<string, unknown> = {}) =>
  api<RefundDetail & { error?: { code: string; message: string } }>(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${checkoutId}/refunds`, {
    clientKey: randomUUID(),
    ...body(await picks(checkoutId, lines), extra),
  });
const done = async (checkoutId: number, lines: Line[], extra: Record<string, unknown> = {}) => {
  const r = await refund(checkoutId, lines, extra);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
/** 没扣回门票又没写原因：拒绝，写清按摩最多退多少、怎么连门票一起送；什么都不记 */
const refused = async (checkoutId: number, lines: Line[], most: string) => {
  const before = (await options(checkoutId)).refunds.length;
  const r = await refund(checkoutId, lines);
  expect.soft([r.status, r.body.error?.code], JSON.stringify(r.body)).toEqual([422, 'REFUND_GIFT_REASON']);
  expect.soft(String(r.body.error?.message)).toContain(most);
  expect.soft(String(r.body.error?.message)).toContain('要连门票一起送');
  expect.soft((await options(checkoutId)).refunds).toHaveLength(before);
};
const auditOf = async (refundId: number) =>
  (await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'checkout_refund' AND target_id = ${refundId}::text`)[0]!.detail;

test('一张手牌：退掉按摩默认扣回门票，连门票一起送要写原因', async ({ step }) => {
  await step('按摩 ¥1,800 全退：不写原因退 ¥1,800 被拒；默认退 ¥1,301，退款单与操作记录写明扣回多少', async () => {
    const v = await enter(['精油推背', '肩颈按摩', '果盘']);
    const c = await settle([v.id]);
    expect([c.off, c.due]).toEqual([TICKET, 188_800]);
    await refused(
      c.id,
      [
        ['精油推背', 1, 100_000],
        ['肩颈按摩', 1, 80_000],
      ],
      '¥1,301.00',
    );
    // 多退一分也要写原因
    await refused(
      c.id,
      [
        ['精油推背', 1, 50_101],
        ['肩颈按摩', 1, 80_000],
      ],
      '¥1,301.00',
    );
    const r = await done(c.id, [
      ['精油推背', 1],
      ['肩颈按摩', 1],
      ['果盘', 1],
    ]);
    expect(r.amount).toBe(188_800 - TICKET);
    expect.soft(r.reason).toBe('手法不好，客人投诉（已扣回门票 ¥499.00）');
    expect.soft(await auditOf(r.id)).toMatchObject({ giftBack: TICKET });
  });

  await step('投诉连门票一起送：写上原因按 ¥1,800 退，退款单与操作记录写明送了多少、为什么', async () => {
    const v = await enter(['精油推背', '肩颈按摩']);
    const c = await settle([v.id]);
    const lines: Line[] = [
      ['精油推背', 1, 100_000],
      ['肩颈按摩', 1, 80_000],
    ];
    expect((await refund(c.id, lines, { giftReason: '送' })).status).toBe(400);
    const r = await done(c.id, lines, { giftReason: '客人等了一小时' });
    expect.soft([r.amount, r.reason]).toEqual([180_000, '手法不好，客人投诉（连门票 ¥499.00 一起送：客人等了一小时）']);
    expect.soft(await auditOf(r.id)).toMatchObject({ giftKept: TICKET, giftReason: '客人等了一小时' });
  });

  await step('分两次退：第一次扣过，第二次照全额；份数填 0 只退钱也绕不过去；同一编号重提还是同一张', async () => {
    const v = await enter(['精油推背', '肩颈按摩']);
    const c = await settle([v.id]);
    await refused(c.id, [['精油推背', 0, 100_000]], '¥501.00');
    const key = randomUUID();
    const first = body(await picks(c.id, [['精油推背', 1]]));
    expect(first.payments[0]!.amount).toBe(100_000 - TICKET);
    const send = () => api<RefundDetail>(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${c.id}/refunds`, { clientKey: key, ...first });
    const r = await send();
    expect([r.status, (await send()).body.id]).toEqual([201, r.body.id]);
    // 把扣下的 ¥499 再补退回去，一样要写原因
    await refused(c.id, [['精油推背', 0, TICKET]], '扣完没有可退的');
    const second = await done(c.id, [['肩颈按摩', 1]]);
    expect([second.amount, second.reason]).toEqual([80_000, '手法不好，客人投诉']);
    expect((await done(c.id, [['精油推背', 0, TICKET]], { giftReason: '店总同意送票' })).reason).toContain('连门票 ¥499.00 一起送：店总同意送票');
  });

  await step('退完还够门槛的照全额退，不写原因、退款单上不多一个字；再退一份才扣', async () => {
    const v = await enter(['精油推背', '精油推背', '肩颈按摩']);
    const c = await settle([v.id]);
    const r = await done(c.id, [['精油推背', 1, 100_000]]);
    expect([r.amount, r.reason]).toEqual([100_000, '手法不好，客人投诉']);
    await refused(c.id, [['肩颈按摩', 1, 80_000]], '¥301.00');
    expect((await done(c.id, [['肩颈按摩', 1]])).amount).toBe(80_000 - TICKET);
  });

  await step('作废以后当没退过：再退还是默认扣回，不会扣两次', async () => {
    const v = await enter(['精油推背', '肩颈按摩']);
    const c = await settle([v.id]);
    const all: Line[] = [
      ['精油推背', 1],
      ['肩颈按摩', 1],
    ];
    const r = await done(c.id, all);
    expect((await api(ctx.app, duty, 'POST', `/api/frontdesk/refunds/${r.id}/void`, { reason: '金额登记错了' })).status).toBe(200);
    expect((await done(c.id, all)).amount).toBe(180_000 - TICKET);
  });

  await step('只补偿一点（份数填 0）：按摩做过了，照退、不提门票', async () => {
    const v = await enter(['精油推背', '肩颈按摩']);
    const c = await settle([v.id]);
    expect((await done(c.id, [['精油推背', 0, 20_000]])).reason).toBe('手法不好，客人投诉');
  });

  await step('每种收款方式的上限照旧：扣回以后也不能超过原来收的现金', async () => {
    const v = await enter(['精油推背', '肩颈按摩']);
    const c = await settle([v.id], (due) => [
      { method: 'bank_card', amount: due - 30_000, ref: 'POS0001' },
      { method: 'cash', amount: 30_000 },
    ]);
    const items = await picks(c.id, [
      ['精油推背', 1],
      ['肩颈按摩', 1],
    ]);
    const post = (payments: unknown[]) => api(ctx.app, duty, 'POST', `/api/frontdesk/checkouts/${c.id}/refunds`, { clientKey: randomUUID(), ...body(items), payments });
    expect((await post([{ method: 'cash', amount: 130_100 }])).body.error?.code).toBe('REFUND_METHOD_EXCEEDS');
    const ok = await post([
      { method: 'cash', amount: 30_000 },
      { method: 'bank_card', amount: 100_100, ref: 'TK0001' },
    ]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });
  await frontdeskChecksOk(ctx);
});

test('没有按摩礼遇的单：默认金额、步骤、退款单都不变', async () => {
  // 按摩没到门槛；到了门槛但点了「不用按摩礼遇」
  const a = await settle([(await enter(['精油推背', '果盘'])).id]);
  const v = await enter(['精油推背', '肩颈按摩']);
  const off = (await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${v.id}&massageGift=off`)).body;
  const paid = await postCheckout(ctx, [v.id], off.totalAmount, [{ method: 'cash', amount: off.totalAmount }], { massageGift: false });
  expect(paid.status, JSON.stringify(paid.body)).toBe(200);
  for (const [id, lines, amount] of [
    [
      a.id,
      [
        ['精油推背', 1],
        ['果盘', 1],
      ],
      108_800,
    ],
    [
      paid.body.id,
      [
        ['精油推背', 1],
        ['肩颈按摩', 1],
      ],
      180_000,
    ],
  ] as [number, Line[], number][]) {
    expect((await options(id)).massageGift).toBeNull();
    const r = await done(id, lines);
    expect([r.amount, r.reason]).toEqual([amount, '手法不好，客人投诉']);
    expect(Object.keys(await auditOf(r.id)).filter((k) => k.startsWith('gift'))).toEqual([]);
  }
});

test('几张手牌一起结', async ({ step }) => {
  await step('一个人的按摩给本人和同行各换一张：退掉一半只扣一张，全退扣两张', async () => {
    const a = await enter(['精油推背', '精油推背', '肩颈按摩', '肩颈按摩']);
    const b = await enter([]);
    const c = await settle([a.id, b.id]);
    expect(c.off).toBe(TICKET * 2);
    await refused(c.id, [['肩颈按摩', 2, 160_000]], '¥1,101.00');
    expect((await done(c.id, [['肩颈按摩', 2]])).amount).toBe(160_000 - TICKET);
    expect((await done(c.id, [['精油推背', 2]])).amount).toBe(200_000 - TICKET);
  });

  await step('票减在同行身上（本人是免票）：本人的按摩退掉，同行那张票扣回', async () => {
    const a = await enter(['精油推背', '肩颈按摩'], '儿童免票（1 米以下）');
    const b = await enter([]);
    const c = await settle([a.id, b.id]);
    expect(c.off).toBe(TICKET);
    expect(
      (
        await done(c.id, [
          ['精油推背', 1],
          ['肩颈按摩', 1],
        ])
      ).amount,
    ).toBe(180_000 - TICKET);
  });

  await step('另一位也做了按摩、没换票：退他的不扣；退换票那位的，两人合起来还够也照扣', async () => {
    const a = await enter(['精油推背', '肩颈按摩']);
    const b = await enter(['精油推背']);
    const c = await settle([a.id, b.id]);
    expect([c.off, c.due]).toEqual([TICKET, 280_000 + TICKET]);
    // 精油推背两个人各一份，分不清退的是谁的：当退的是没换票那位的
    expect((await done(c.id, [['精油推背', 1, 100_000]])).amount).toBe(100_000);
    await refused(c.id, [['肩颈按摩', 1, 80_000]], '¥301.00');
  });
  await frontdeskChecksOk(ctx);
});

test('照结账时免的算，券抵掉的不重复处理', async ({ step }) => {
  const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body.massageGift;
  const setRules = async (patch: object) => expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { massageGift: { ...rules, ...patch } })).status).toBe(200);
  const all: Line[] = [
    ['精油推背', 1],
    ['肩颈按摩', 1],
  ];

  await step('结账以后关掉礼遇、改了门槛、换了项目类别：照当时免的扣', async () => {
    const own = await settle([(await enter(['精油推背', '肩颈按摩'])).id]);
    const friend = await settle([(await enter(['精油推背', '肩颈按摩'], '儿童免票（1 米以下）')).id, (await enter([])).id]);
    await setRules({ enabled: false, memberEvery: 900_000, guestEvery: 50_000 });
    await ctx.sql`UPDATE service_items SET category = '饮品' WHERE id = ${item['肩颈按摩']!}`;
    try {
      for (const c of [own, friend]) expect.soft((await done(c.id, all)).amount).toBe(180_000 - TICKET);
    } finally {
      await ctx.sql`UPDATE service_items SET category = '大堂按摩' WHERE id = ${item['肩颈按摩']!}`;
      await setRules({});
    }
  });

  await step('升级以前结的单（结账时没记按摩礼遇的细目）：照那张票的折扣原因里写的门槛扣；门槛对不上的不猜、照全额退', async () => {
    const strip = async (id: number) => {
      await ctx.sql`ALTER TABLE checkout_bills DISABLE TRIGGER USER`;
      await ctx.sql`UPDATE checkout_bills SET ticket_detail = ticket_detail - 'gift' WHERE checkout_id = ${id}`;
      await ctx.sql`ALTER TABLE checkout_bills ENABLE TRIGGER USER`;
    };
    const own = await settle([(await enter(['精油推背', '肩颈按摩'])).id]);
    const friend = await settle([(await enter(['精油推背', '肩颈按摩'], '儿童免票（1 米以下）')).id, (await enter([])).id]);
    for (const c of [own, friend]) await strip(c.id);
    await setRules({ memberEvery: 900_000, guestEvery: 900_000 });
    try {
      expect.soft((await done(own.id, all)).amount).toBe(180_000 - TICKET);
      expect.soft((await options(friend.id)).massageGift).toBeNull();
    } finally {
      await setRules({});
    }
    expect.soft((await done(friend.id, all)).amount).toBe(180_000 - TICKET);
  });

  await step('两份推背一份团购券抵（不算礼遇）、一份付现金：退付现金的那份扣门票，券抵的那份照旧不能退现金', async () => {
    const v = await enter(['精油推背', '精油推背', '肩颈按摩']);
    const h = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.id}/group-buys`, {
      clientKey: randomUUID(),
      platform: 'meituan',
      dealName: '推背券',
      code: 'MT0000000001',
      faceCents: 100_000,
      lineIds: [v.lines[0]],
    });
    expect(h.status, JSON.stringify(h.body)).toBe(200);
    const c = await settle([v.id], (due, p) => {
      const g = p.groupBuys![0]!;
      return [
        { method: 'coupon', platform: g.platform, code: g.code, dealName: g.dealName, amount: g.amount, holdId: g.id },
        { method: 'cash', amount: due - g.amount },
      ];
    });
    expect([c.off, c.due]).toEqual([TICKET, 280_000]);
    expect((await done(c.id, [['精油推背', 1]])).amount).toBe(100_000 - TICKET);
    expect((await refund(c.id, [['精油推背', 1, 100_000]], { giftReason: '连门票一起送' })).body.error?.code).toBe('REFUND_EXCEEDS');
  });
  await frontdeskChecksOk(ctx);
});

test('退款申请与批准：同一套规则，批准的人看得到是扣回了还是连门票送', async ({ step }) => {
  const all: Line[] = [
    ['精油推背', 1],
    ['肩颈按摩', 1],
  ];
  const full: Line[] = [
    ['精油推背', 1, 100_000],
    ['肩颈按摩', 1, 80_000],
  ];
  const submit = async (checkoutId: number, lines: Line[], extra: Record<string, unknown> = {}) =>
    api<CashierRequestView & { error?: { code: string; message: string } }>(ctx.app, ctx.clerk, 'POST', '/api/cashier-requests', {
      clientKey: randomUUID(),
      kind: 'refund',
      checkoutId,
      refund: body(await picks(checkoutId, lines), extra),
    });
  const approve = (id: number, extra: Record<string, unknown> = {}) =>
    api<CashierRequestView & { error?: { code: string; message: string } }>(ctx.app, duty, 'POST', `/api/cashier-requests/${id}/approve`, { clientKey: randomUUID(), ...extra });
  const refundOf = async (r: CashierRequestView) => (await ctx.sql<{ amount: number; reason: string }[]>`SELECT amount, reason FROM refunds WHERE refund_no = ${r.refundNo}`)[0]!;
  const notice = async (id: number) => (await ctx.sql<{ body: string }[]>`SELECT body FROM oa_notifications WHERE link LIKE ${`%r=${id}`} AND kind = 'approval_todo' LIMIT 1`)[0]!.body;

  await step('没扣回又没写原因：提交时就拒；默认金额提交、批准，退款单写明扣回', async () => {
    const c = await settle([(await enter(['精油推背', '肩颈按摩'])).id]);
    const bad = await submit(c.id, full);
    expect.soft([bad.status, bad.body.error?.code]).toEqual([422, 'REFUND_GIFT_REASON']);
    if (bad.status === 200) await api(ctx.app, ctx.clerk, 'POST', `/api/cashier-requests/${bad.body.id}/cancel`, {});
    const s = await submit(c.id, all);
    expect([s.status, s.body.amount], JSON.stringify(s.body)).toEqual([200, 130_100]);
    expect.soft(await notice(s.body.id)).toContain('已扣回门票 ¥499.00');
    const a = await approve(s.body.id);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(await refundOf(a.body)).toMatchObject({ amount: 130_100, reason: expect.stringContaining('已扣回门票 ¥499.00') });
  });

  await step('申请人写了连门票一起送的原因：批准的人在申请、通知里看得到，批准照办', async () => {
    const c = await settle([(await enter(['精油推背', '肩颈按摩'])).id]);
    const s = await submit(c.id, full, { giftReason: '客人等了一小时' });
    expect([s.status, s.body.giftReason], JSON.stringify(s.body)).toEqual([200, '客人等了一小时']);
    expect.soft(await notice(s.body.id)).toContain('连门票 ¥499.00 一起送：客人等了一小时');
    const a = await approve(s.body.id);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(await refundOf(a.body)).toMatchObject({ amount: 180_000, reason: expect.stringContaining('连门票 ¥499.00 一起送：客人等了一小时') });
  });

  await step('升级以前提交、没写原因的申请：批准说清楚两条路、申请留着不失效；批准的人写上原因就批得下去', async () => {
    const c = await settle([(await enter(['精油推背', '肩颈按摩'])).id]);
    const [old] = await ctx.sql<{ id: number }[]>`
      INSERT INTO cashier_requests (request_no, kind, checkout_id, payload, amount, reason, client_key, requested_by, requested_at, expires_at)
      SELECT 'SQ-OLD-0008', 'refund', ${c.id}, ${ctx.sql.json(body(await picks(c.id, full)) as never)}, 180000, '客人投诉', ${randomUUID()}, id, now(), now() + interval '1 hour'
      FROM staff WHERE username = 'clerk' RETURNING id`;
    const no = await approve(Number(old!.id));
    expect.soft([no.status, no.body.error?.code]).toEqual([422, 'REFUND_GIFT_REASON']);
    expect.soft(String(no.body.error?.message)).toContain('同意连门票一起送，先写上原因再批准；不同意就驳回，让申请人把按摩的金额改成 ¥1,301.00 再提交');
    const view = await api<CashierRequestView>(ctx.app, duty, 'GET', `/api/cashier-requests/${old!.id}`);
    expect.soft([view.body.status, view.body.giftReason ?? null]).toEqual(['pending', null]);
    const a = await approve(Number(old!.id), { giftReason: '老客户，店总同意' });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(await refundOf(a.body)).toMatchObject({ amount: 180_000, reason: expect.stringContaining('连门票 ¥499.00 一起送：老客户，店总同意') });
  });
});

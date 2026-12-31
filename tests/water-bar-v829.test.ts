// 8.2.19 水吧（docs/V82219_WATER_BAR.md）：水吧赠饮（店主 2026-12-13 取代首杯免费，docs/CASHIER_GIFTS.md：门票客人入场第一杯免、
// 上一杯赠饮满 2 小时再免一杯，免最贵的、一行一杯；免票儿童、不参与赠送的饮品不送；能关），结账单上标【赠】写原价与实收；取餐号（有水吧饮品的单发号，当天从 1 起）、客人扫码看进度（制作中 / 请取餐 / 已取）、叫号屏。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { VisitDetail } from '../src/shared/frontdesk';
import { buildKitchenTicket } from '../src/server/devices/kitchen-slip';
import { decodePrintedText } from '../src/server/devices/escpos';
import { kitchenTicketDoc } from '../src/server/modules/kitchen-print';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { DiningReceipt, KitchenBoard } from '../src/shared/dining';
import { prebillLineView } from '../src/shared/print';
import { api, mapItems, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem } from './desk-kit';

let ctx: TestContext;
let tagNo = 0;
const item: Record<string, number> = {};
let stationId = 0;

const checkin = async () => (await checkinTag(ctx, seqTag('W', ++tagNo))).id;
const order = (visitId: number, lines: Record<string, unknown>[], expectedTotal: number) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines, expectedTotal });
const lines = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body.lines.filter((l) => l.status === 'active');

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '水吧' });
  stationId = st.body.stations.find((s: { name: string }) => s.name === '水吧').id;
  for (const [name, price, slot] of [
    ['柠檬茶', 3800, 'water:手作饮料'],
    ['奶茶', 3200, 'water:手作饮料'],
    ['双皮奶', 2800, 'water:糖水'],
    ['炒饭', 4800, 'restaurant:餐饮'],
  ] as const) {
    item[name] = await addItem(ctx, { name, category: '饮品', price });
    await mapItems(ctx, [{ id: item[name]!, stationId, slot }]);
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('水吧赠饮（店主 2026-12-13，取代首杯免费）', async ({ step }) => {
  /** 把这张账单上最近一杯赠饮挪到 minutes 分钟前（折扣记录只能撤下、不能改，用例里临时关掉保护） */
  const giftAgo = async (visitId: number, minutes: number) =>
    ctx.sql.begin(async (tx) => {
      await tx`ALTER TABLE bill_line_discounts DISABLE TRIGGER bill_line_discounts_guard`;
      await tx`
        UPDATE bill_line_discounts SET created_at = now() - make_interval(mins => ${minutes})
        WHERE id = (SELECT d.id FROM bill_line_discounts d JOIN visits v ON v.bill_id = d.bill_id
                    WHERE v.id = ${visitId} AND d.rule = 'water_gift' ORDER BY d.id DESC LIMIT 1)`;
      await tx`ALTER TABLE bill_line_discounts ENABLE TRIGGER bill_line_discounts_guard`;
    });
  const gift = (ls: Awaited<ReturnType<typeof lines>>, name: string) => ls.filter((l) => l.name === name).map((l) => l.discount?.rule ?? null);

  await step('入场第一单免最贵的那一杯（一行只免一杯，餐厅的不算）；不满 2 小时照价，满 2 小时再免一杯；结账单标【赠】', async () => {
    const v = await checkin();
    const first = await order(
      v,
      [
        { itemId: item['双皮奶'], quantity: 2 },
        { itemId: item['柠檬茶'], quantity: 2 },
        { itemId: item['炒饭'], quantity: 1 },
      ],
      2800 * 2 + 3800 * 2 + 4800,
    );
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    let ls = await lines(v);
    expect(ls.find((l) => l.name === '柠檬茶')!.discount).toMatchObject({ listAmount: 7600, finalAmount: 3800, rule: 'water_gift' });
    expect(ls.find((l) => l.name === '双皮奶')!.discount).toBeNull();
    expect(ls.find((l) => l.name === '炒饭')!.discount).toBeNull();

    // 水吧出品单（店主 2026-12-14 验收）：赠饮那一行标【赠】、写原价与实收；没赠的不写
    const [row] = await ctx.sql<{ orderNo: string }[]>`
      SELECT k.order_no FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id JOIN visits v ON v.bill_id = bl.bill_id
      WHERE v.id = ${v} ORDER BY k.id LIMIT 1`;
    const orderNo = row!.orderNo;
    const doc = await kitchenTicketDoc(
      ctx.sql,
      {
        storeId: 1,
        orderNo,
        kind: 'station',
        route: 'station',
        stationId,
        stationName: '水吧',
        stationIds: null,
        itemId: null,
        kitchenItemId: null,
        area: null,
        changeKind: null,
        changeLines: null,
        changeNote: null,
      },
      'first',
    );
    expect(doc!.lines.map((l) => [l.name, l.gift ?? null])).toEqual([
      ['双皮奶', null],
      ['柠檬茶', { amount: 7600, finalAmount: 3800 }],
      ['炒饭', null],
    ]);
    const slip = decodePrintedText(buildKitchenTicket(doc!, { instanceLabel: '测试库', production: false, timeZone: 'Asia/Shanghai' }));
    expect(slip).toContain('【赠】柠檬茶');
    // 小票机的字库里 ¥ 打成全角的 ￥
    expect(slip).toMatch(/原价 [¥￥]76\.00 · 实收 [¥￥]38\.00/);
    expect(slip).not.toContain('【赠】双皮奶');

    // 点菜单照实收写：一行两杯只赠一杯的写另一杯的价；整行都是赠的写 ¥0，制作屏也标出来（撤单时要分得出哪一杯是赠的；试营业前排查，2026-12-31）
    const receipt = async () => {
      const r = (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/receipt?visit=${v}`)).body as DiningReceipt;
      return { rows: r.orders.flatMap((o) => o.lines.map((l) => [l.name, l.unitPrice, l.amount])), total: r.totals.amount };
    };
    expect(await receipt()).toEqual({
      rows: [
        ['双皮奶', 2800, 5600],
        ['柠檬茶', 3800, 3800],
        ['炒饭', 4800, 4800],
      ],
      total: 14_200,
    });
    const freeCups = async () => ((await api(ctx.app, ctx.owner, 'GET', '/api/kitchen')).body as KitchenBoard).items.filter((k) => k.visitId === v && k.free).map((k) => k.name);
    expect(await freeCups()).toEqual([]);

    // 1 小时 59 分以后再点：照价
    await giftAgo(v, 119);
    expect((await order(v, [{ itemId: item['奶茶'], quantity: 1 }], 3200)).status).toBe(200);
    expect(gift(await lines(v), '奶茶')).toEqual([null]);
    // 满 2 小时：再免一杯（从上一杯赠饮算起，不从入场算；没点的不攒着）
    await giftAgo(v, 121);
    expect((await order(v, [{ itemId: item['双皮奶'], quantity: 1 }], 2800)).status).toBe(200);
    ls = await lines(v);
    expect(gift(ls, '双皮奶')).toEqual([null, 'water_gift']);
    expect((await receipt()).rows.at(-1)).toEqual(['双皮奶', 0, 0]);
    expect(await freeCups()).toEqual(['双皮奶']);
    // 刚免过：同一时间再点照价
    expect((await order(v, [{ itemId: item['奶茶'], quantity: 1 }], 3200)).status).toBe(200);
    expect(gift(await lines(v), '奶茶')).toEqual([null, null]);

    // 结账单：【赠】写原价与实收
    const pre = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${v}`)).body;
    expect(pre.lineDiscountAmount).toBe(3800 + 2800);
    // 预结单：赠饮那一行带着是哪条规则，照结账单标【赠】、写实收（店主 2026-12-14「按你推荐」）
    const preLine = (pre as CheckoutPreview).visits[0]!.lines.find((l) => l.name === '柠檬茶')!;
    expect(preLine).toMatchObject({ discount: 3800, discountRule: 'water_gift' });
    expect(prebillLineView(preLine)).toEqual({ mark: '【赠】', amount: 3800, detail: '原价 ¥76.00 · 实收 ¥38.00' });
    const due = pre.totalAmount - pre.lineDiscountAmount;
    const paid = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [v],
      expectedTotal: pre.totalAmount,
      payments: [{ method: 'cash', amount: due }],
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    const print = (await api(ctx.app, ctx.clerk, 'GET', `/api/print/checkouts/${paid.body.id}`)).body as {
      bills: { lines: { name: string; lineDiscount: { finalAmount: number; rule: string | null } | null }[] }[];
    };
    expect(print.bills[0]!.lines.find((l) => l.name === '柠檬茶')!.lineDiscount).toEqual({ finalAmount: 3800, rule: 'water_gift' });
  });
  await step('免票儿童不送；不参与水吧赠送的饮品不送；赠饮那一行作废了等于没送；每几小时能改；门店能关掉', async () => {
    // 免票儿童（接待时选免票，开关默认关、不用授权）
    const types = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body as { id: number; name: string }[];
    tagNo += 1;
    const kid = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: `W${String(tagNo).padStart(3, '0')}`, zone: 'male', ticketTypeId: types.find((t) => t.name.startsWith('儿童免票'))!.id }],
    });
    expect(kid.status, JSON.stringify(kid.body)).toBe(201);
    const k = kid.body.visits[0].id as number;
    expect((await order(k, [{ itemId: item['柠檬茶'], quantity: 1 }], 3800)).status).toBe(200);
    expect(gift(await lines(k), '柠檬茶')).toEqual([null]);

    // 菜品后台标「不参与水吧赠送」：新建时就标上，点了照价；之后免的是参与的那杯
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: '燕窝',
      category: '饮品',
      slot: 'water:糖水',
      stationId,
      prices: { standard: 8800 },
      waterGift: false,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.dish).toMatchObject({ waterGift: false });
    const v = await checkin();
    expect(
      (
        await order(
          v,
          [
            { itemId: made.body.dish.id, quantity: 1 },
            { itemId: item['奶茶'], quantity: 1 },
          ],
          8800 + 3200,
        )
      ).status,
    ).toBe(200);
    let ls = await lines(v);
    expect(gift(ls, '燕窝')).toEqual([null]);
    expect(gift(ls, '奶茶')).toEqual(['water_gift']);

    // 赠饮那一行作废：等于没送，下一杯接着免
    const free = ls.find((l) => l.name === '奶茶')!;
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${free.id}/void`, { reason: '做错了' })).status).toBe(200);
    expect((await order(v, [{ itemId: item['柠檬茶'], quantity: 1 }], 3800)).status).toBe(200);
    ls = await lines(v);
    expect(gift(ls, '柠檬茶')).toEqual(['water_gift']);

    // 改成每 1 小时一杯：61 分钟以后再免
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { waterGiftHours: 1 })).status).toBe(200);
    try {
      await giftAgo(v, 61);
      expect((await order(v, [{ itemId: item['双皮奶'], quantity: 1 }], 2800)).status).toBe(200);
      expect(gift(await lines(v), '双皮奶')).toEqual(['water_gift']);
    } finally {
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { waterGiftHours: 2 });
    }

    // 门店关掉：都照价
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { firstCupFree: false })).status).toBe(200);
    try {
      const w = await checkin();
      expect((await order(w, [{ itemId: item['柠檬茶'], quantity: 1 }], 3800)).status).toBe(200);
      expect(gift(await lines(w), '柠檬茶')).toEqual([null]);
    } finally {
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { firstCupFree: true });
    }
  });
});

test('赠的那一杯、免费的水果挂错手牌：能转走，按收的那张手牌重新算该不该免（试营业前排查，2026-12-31）', async ({ step }) => {
  const rulesOf = (ls: Awaited<ReturnType<typeof lines>>, name: string) => ls.filter((l) => l.name === name).map((l) => l.discount?.rule ?? null);
  const tagOf = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body.tag.code;
  const move = async (from: number, name: string, to: number) => {
    const line = (await lines(from)).find((l) => l.name === name)!;
    return api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/lines/move', { clientKey: randomUUID(), lineIds: [line.id], toTagCode: await tagOf(to), reason: '挂错手牌' });
  };
  const due = async (id: number) => {
    const p = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${id}`)).body;
    return p.totalAmount - p.lineDiscountAmount;
  };

  await step('收的那位还没免过：照样免；原手牌等于没送，下一单照免', async () => {
    const [a, b] = [await checkin(), await checkin()];
    const base = await due(b);
    expect((await order(a, [{ itemId: item['柠檬茶'], quantity: 1 }], 3800)).status).toBe(200);
    expect(rulesOf(await lines(a), '柠檬茶')).toEqual(['water_gift']);
    const moved = await move(a, '柠檬茶', b);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(rulesOf(await lines(b), '柠檬茶')).toEqual(['water_gift']);
    expect(await due(b)).toBe(base);
    expect((await order(a, [{ itemId: item['奶茶'], quantity: 1 }], 3200)).status).toBe(200);
    expect(rulesOf(await lines(a), '奶茶')).toEqual(['water_gift']);
    // 收的那位这几小时里的那一杯已经用掉：接着点照价
    expect((await order(b, [{ itemId: item['奶茶'], quantity: 1 }], 3200)).status).toBe(200);
    expect(rulesOf(await lines(b), '奶茶')).toEqual([null]);
  });
  await step('收的那位刚免过一杯：转过去照价收，不多免', async () => {
    const [a, b] = [await checkin(), await checkin()];
    expect((await order(a, [{ itemId: item['柠檬茶'], quantity: 1 }], 3800)).status).toBe(200);
    expect((await order(b, [{ itemId: item['奶茶'], quantity: 1 }], 3200)).status).toBe(200);
    const before = await due(b);
    expect((await move(a, '柠檬茶', b)).status).toBe(200);
    expect(rulesOf(await lines(b), '柠檬茶')).toEqual([null]);
    expect(await due(b)).toBe(before + 3800);
  });
  await step('果吧免费的照原样免；人工打的折扣照旧要先恢复原价', async () => {
    const [a, b] = [await checkin(), await checkin()];
    const fruit = await addItem(ctx, { name: '西瓜盘', category: '水果', price: 5800 });
    await mapItems(ctx, [{ id: fruit, stationId, slot: 'fruit:水果' }]);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { fruitFree: true })).status).toBe(200);
    try {
      const placed = await order(a, [{ itemId: fruit, quantity: 1 }], 5800);
      expect(placed.status, JSON.stringify(placed.body)).toBe(200);
      const base = await due(b);
      expect((await move(a, '西瓜盘', b)).status).toBe(200);
      expect((await lines(b)).find((l) => l.name === '西瓜盘')!.discount).toMatchObject({ rule: 'buffet', finalAmount: 0 });
      expect(await due(b)).toBe(base);
    } finally {
      await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { fruitFree: false });
    }
    expect((await order(a, [{ itemId: item['炒饭'], quantity: 1 }], 4800)).status).toBe(200);
    const rice = (await lines(a)).find((l) => l.name === '炒饭')!;
    const cut = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${rice.id}/discount`, { clientKey: randomUUID(), rate: 90, reason: '老客人' });
    expect(cut.status, JSON.stringify(cut.body)).toBe(200);
    const no = await move(a, '炒饭', b);
    expect(no.status).toBe(422);
    expect(no.body.error.message).toContain('打过单项折扣');
  });
});

describe('取餐叫号', () => {
  it('有水吧饮品的单发号（当天从 1 起）；客人扫码看进度；叫号屏', async () => {
    const before = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/pickups')).body as { making: number[]; ready: number[] };
    const v = await checkin();
    expect((await order(v, [{ itemId: item['炒饭'], quantity: 1 }], 4800)).status).toBe(200);
    expect((await order(v, [{ itemId: item['奶茶'], quantity: 1 }], 3200)).status).toBe(200);
    const tickets = await ctx.sql<{ pickupNo: number; token: string; orderNo: string }[]>`SELECT pickup_no, token, order_no FROM pickup_tickets WHERE visit_id = ${v}`;
    expect(tickets).toHaveLength(1);
    const t = tickets[0]!;
    // 点菜单上带号与查进度的编号
    const receipt = (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/receipt?visit=${v}`)).body as { orders: { orderNo: string; pickup: { no: number; token: string } | null }[] };
    expect(receipt.orders.find((o) => o.orderNo === t.orderNo)!.pickup).toEqual({ no: Number(t.pickupNo), token: t.token });
    expect(receipt.orders.find((o) => o.orderNo !== t.orderNo)!.pickup).toBeNull();
    // 不登录也能看
    const pub = await ctx.app.inject({ method: 'GET', url: `/api/public/pickup/${t.token}` });
    expect(pub.statusCode).toBe(200);
    expect(pub.json()).toMatchObject({ pickupNo: Number(t.pickupNo), state: 'making', items: [{ name: '奶茶', quantity: 1 }] });
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/pickups')).body as { making: number[]; ready: number[] };
    expect(board.making).toContain(Number(t.pickupNo));
    expect(board.making.length).toBe(before.making.length + 1);
    // 8.3.46（吧台接口清单第 1 项）：厨房看板每一杯带取餐号，餐厅的那一单为空；没退的退菜时间为空（后厨第 11 项）
    const kb = (await api(ctx.app, ctx.clerk, 'GET', '/api/kitchen')).body as { items: { orderNo: string; visitId: number; pickupNo: number | null; cancelledAt: string | null }[] };
    const mine = kb.items.filter((x) => x.visitId === v);
    expect(mine.find((x) => x.orderNo === t.orderNo)).toMatchObject({ pickupNo: Number(t.pickupNo), cancelledAt: null });
    expect(mine.find((x) => x.orderNo !== t.orderNo)).toMatchObject({ pickupNo: null, cancelledAt: null });
    // 出餐 → 请取餐；上菜 → 已取（屏上不再列）
    const [k] = await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_items WHERE order_no = ${t.orderNo}`;
    for (const action of ['start', 'done']) {
      const r = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/items/${k!.id}/${action}`, {});
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    expect((await ctx.app.inject({ method: 'GET', url: `/api/public/pickup/${t.token}` })).json().state).toBe('ready');
    expect(((await api(ctx.app, ctx.clerk, 'GET', '/api/dining/pickups')).body as { ready: number[] }).ready).toContain(Number(t.pickupNo));
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/items/${k!.id}/serve`, {})).status).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/public/pickup/${t.token}` })).json().state).toBe('served');
    // 编号不对的
    expect((await ctx.app.inject({ method: 'GET', url: `/api/public/pickup/${randomUUID()}` })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/public/pickup/abc' })).statusCode).toBe(400);
    // 只追加
    await expect(ctx.sql`UPDATE pickup_tickets SET pickup_no = 99 WHERE visit_id = ${v}`).rejects.toThrow();
  });
});

describe('收银台补单不出单（2026-12-04 收银需求 13）', () => {
  it('收银台补单（noKitchen）的水吧饮品只记账：不进厨房、不发取餐号', async () => {
    const v = await checkin();
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/charges`, {
      clientKey: randomUUID(),
      lines: [{ itemId: item['奶茶'], quantity: 1 }],
      expectedTotal: 3200,
      noKitchen: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await ctx.sql`SELECT 1 FROM pickup_tickets WHERE visit_id = ${v}`).toHaveLength(0);
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_items WHERE visit_id = ${v}`).map((k) => k.status)).toEqual(['served']);
  });
});

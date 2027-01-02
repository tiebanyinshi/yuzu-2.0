// 店主 2026-12-30：水吧双出单机（咖啡 / 奶茶分档）、果吧 0 元免费供应，以及包房/平板/桌台下单时的「水吧果吧 · 总单」。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { minuteOfDay } from '../src/shared/business-date';
import type { DiningAdmin, DiningMenu, DiningReceipt, TableSessionDetail } from '../src/shared/dining';
import type { DishesBoard } from '../src/shared/dishes';
import { BAR_MASTER_AREA, BAR_MASTER_STATION_NAME } from '../src/shared/kitchen-print';
import type { RoomOrderHistory } from '../src/shared/room-orders';
import { dueOf } from '../src/client/features/frontline/orderDeskCart';
import { lineState } from '../src/client/features/frontline/tableDeskModel';
import { checkDevicesOnce, waitForDeviceJobs } from '../src/server/modules/devices';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import { insertAutoDiscount } from '../src/server/modules/frontdesk/line-discounts';
import { dispatchKitchenTickets, kitchenTicketDoc } from '../src/server/modules/kitchen-print';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { createStaff } from '../src/server/modules/staff';
import { api, hireStaff, login, PASSWORD, setup, type TestContext, settleDeviceJobs } from './helpers';
import { checkinTag, seqTag } from './desk-kit';
import { importSpaces } from './room-kit';

let ctx: TestContext;
let entLead: string;
let diningSetter: string;
let coffeePrinter: MockPrinter;
let milkTeaPrinter: MockPrinter;
let passPrinter: MockPrinter | null = null;
let tagSeq = 0;

const station: Record<string, number> = {};
const printerId: Record<string, number> = {};
const dishId: Record<string, number> = {};
const dishPrice: Record<string, number> = {};
let roomSpaceKey = '';
let tableId = 0;

const deps = () => ({ sql: ctx.sql, config: ctx.config });
/** 吧台、点单页的菜篮与下单键给这几样写的客人实付（同页面的 dueOf，试营业前排查 2026-12-31）：要和账上记的一样 */
const pageDue = async (lines: { itemId: number; quantity: number }[]) => {
  const menu = (await api<DiningMenu>(ctx.app, entLead, 'GET', '/api/dining/menu')).body;
  const cart = lines.map((l) => ({ ...l, dish: menu.dishes.find((d) => d.id === l.itemId)! }));
  return dueOf(cart, (l) => l.dish.price, menu.rules);
};
const flushPrints = async () => {
  await dispatchKitchenTickets(deps());
  await settleDeviceJobs();
};

const ticketDocsOf = async (orderNo: string) => {
  const rows = await ctx.sql<
    {
      id: number;
      storeId: number;
      orderNo: string;
      kind: 'station' | 'master' | 'dish' | 'order' | 'change';
      route: 'station' | 'pass' | 'area';
      stationId: number | null;
      stationName: string | null;
      stationIds: number[] | null;
      itemId: number | null;
      kitchenItemId: number | null;
      area: string | null;
      deviceId: number | null;
    }[]
  >`
    SELECT t.id, t.store_id, t.order_no, t.kind, t.route, t.station_id,
           CASE WHEN t.route = 'area' AND t.area = ${BAR_MASTER_AREA} THEN ${BAR_MASTER_STATION_NAME} ELSE s.name END AS station_name,
           t.station_ids, t.item_id, t.kitchen_item_id, t.area,
           (SELECT j.device_id FROM kitchen_ticket_prints p JOIN device_jobs j ON j.id = p.job_id WHERE p.ticket_id = t.id ORDER BY p.id DESC LIMIT 1) AS device_id
    FROM kitchen_tickets t LEFT JOIN kitchen_stations s ON s.id = t.station_id
    WHERE t.order_no = ${orderNo} ORDER BY t.id`;
  const out = [];
  for (const r of rows) {
    const doc = await kitchenTicketDoc(
      ctx.sql,
      {
        ...r,
        storeId: Number(r.storeId),
        stationId: r.stationId == null ? null : Number(r.stationId),
        stationIds: r.stationIds ? r.stationIds.map(Number) : null,
        itemId: r.itemId == null ? null : Number(r.itemId),
        kitchenItemId: r.kitchenItemId == null ? null : Number(r.kitchenItemId),
        changeKind: null,
        changeLines: null,
        changeNote: null,
      },
      'first',
    );
    out.push({
      kind: r.kind,
      route: r.route,
      area: r.area,
      deviceId: r.deviceId == null ? null : Number(r.deviceId),
      stationName: doc?.stationName,
      title: doc?.title,
      where: doc?.where,
      lines: doc?.lines.map((l) => ({ name: l.name, qty: l.quantity, gift: l.gift ?? null })) ?? [],
    });
  }
  return out;
};

beforeAll(async () => {
  ctx = await setup();
  entLead = (await hireStaff(ctx, 'entlead_bar', 'ent.lead')).cookie;
  await createStaff(ctx.sql, {
    username: 'dining_cfg',
    displayName: '餐饮配置员',
    role: 'backoffice',
    position: 'dining.lead',
    permissionAdjust: { add: ['dining.settings'], remove: [] },
    password: PASSWORD,
    mustChangePassword: false,
  });
  diningSetter = await login(ctx.app, 'dining_cfg');

  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
  coffeePrinter = await startMockPrinter();
  milkTeaPrinter = await startMockPrinter();
  for (const [code, name, p] of [
    ['PRN-WB-CF', '水吧-咖啡出单机', coffeePrinter],
    ['PRN-WB-MT', '水吧-奶茶出单机', milkTeaPrinter],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
      clientKey: randomUUID(),
      code,
      name,
      kind: 'printer',
      area: '水吧',
      connection: 'network',
      host: p.host,
      port: p.port,
      options: { touchill: false },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    printerId[name] = Number(r.body.id);
  }
  await checkDevicesOnce(ctx);

  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'B', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, firstCupFree: false, tablesEnabled: true })).status).toBe(200);

  // 新建三个档口：水吧-咖啡（配咖啡机）、水吧-奶茶（配奶茶机）、果吧（不配出单机）
  for (const [name, outlet, dev] of [
    ['水吧-咖啡', 'water', printerId['水吧-咖啡出单机']],
    ['水吧-奶茶', 'water', printerId['水吧-奶茶出单机']],
    ['果吧', 'fruit', null],
  ] as const) {
    const r = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name, outlet, printerDeviceId: dev });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s) => s.name === name)!.id;
  }

  // 建一间足浴包房用于测试房态点单
  const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,F,F301,足浴,2,足浴 301,,合成 F301,'].join('\r\n');
  const spaces = await importSpaces(ctx, { spaces: csv });
  roomSpaceKey = `s${spaces['F301']}`;

  // 建一张收费桌台
  const tb = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'W01', area: '休闲水吧区', seats: 4 });
  expect(tb.status, JSON.stringify(tb.body)).toBe(200);
  tableId = tb.body.tables.find((x: { name: string }) => x.name === 'W01').id;
}, 60_000);

afterAll(async () => {
  await waitForDeviceJobs();
  await coffeePrinter?.close();
  await milkTeaPrinter?.close();
  await passPrinter?.close();
  await ctx?.close();
});

describe('果吧免费供应与水吧果吧送房/平板总单', () => {
  it('果吧免费供应开关仅店主可改；水吧果吧送房总单机支持乐观锁与幂等重放', async () => {
    // 只有 dining.settings 不能改 fruitFree
    const denied = await api(ctx.app, diningSetter, 'PUT', '/api/admin/dining/rules', { fruitFree: true });
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toContain('果吧免费供应');

    // 店主开启果吧免费供应
    const ok = await api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { fruitFree: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.rules.fruitFree).toBe(true);
    expect(ok.body.barMaster).toMatchObject({ deviceId: null, version: 0 });

    // 餐饮设置可配水吧果吧送房总单机（指向水吧-奶茶出单机）
    const key = randomUUID();
    const saved = await api<DiningAdmin>(ctx.app, diningSetter, 'PUT', '/api/admin/dining/bar-master-printer', {
      clientKey: key,
      expectedVersion: 0,
      deviceId: printerId['水吧-奶茶出单机'],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.barMaster).toMatchObject({ deviceId: printerId['水吧-奶茶出单机'], version: 1 });

    // 同内容重放幂等成功；旧版本改别的拒绝 VERSION_CONFLICT
    const replay = await api<DiningAdmin>(ctx.app, diningSetter, 'PUT', '/api/admin/dining/bar-master-printer', {
      clientKey: key,
      expectedVersion: 0,
      deviceId: printerId['水吧-奶茶出单机'],
    });
    expect(replay.status).toBe(200);

    const stale = await api(ctx.app, diningSetter, 'PUT', '/api/admin/dining/bar-master-printer', {
      clientKey: randomUUID(),
      expectedVersion: 0,
      deviceId: null,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('开启果吧免费供应后，娱乐部主管可 0 元新增果吧商品（水吧商品仍须大于 0）', async () => {
    const board = await api<DishesBoard>(ctx.app, entLead, 'GET', '/api/dining/dishes');
    expect(board.status).toBe(200);
    expect(board.body.fruitFree).toBe(true);

    // 水吧饮品填 0 仍拒绝
    const badWater = await api(ctx.app, entLead, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: '零元测试茶',
      group: '水果茶',
      stationId: station['水吧-奶茶'],
      prices: { standard: 0 },
      locations: { zones: [], rooms: true },
    });
    expect(badWater.status).toBe(400);
    expect(badWater.body.error.message).toContain('售价必须大于 0');

    // 新增水吧-咖啡、水吧-奶茶与 0 元果吧商品（均勾选 rooms: true）
    const zones = (board.body.zones ?? []).filter((z) => z.active && !z.buffet).map((z) => z.id);
    for (const d of [
      { name: '美式咖啡', group: '咖啡', stationId: station['水吧-咖啡'], price: 2800 },
      { name: '杨枝甘露', group: '水果茶', stationId: station['水吧-奶茶'], price: 3200 },
      { name: '时令鲜切果盘', group: '', stationId: station['果吧'], price: 0 },
    ]) {
      const r = await api(ctx.app, entLead, 'POST', '/api/dining/dishes', {
        clientKey: randomUUID(),
        name: d.name,
        group: d.group,
        stationId: d.stationId,
        prices: { standard: d.price },
        locations: { zones, rooms: true },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      dishId[d.name] = Number(r.body.dish.id);
      dishPrice[d.name] = Number(r.body.dish.price);
    }
    expect(dishPrice['时令鲜切果盘']).toBe(100); // 名义价 1 元落库，下单时自动免单为 0
  });

  it('吧台现场手牌自取下单：咖啡只出咖啡机、奶茶只出奶茶机、果吧不出单且不打总单，果吧自动免单 ¥0.00', async () => {
    const v = await checkinTag(ctx, seqTag('B', ++tagSeq));
    const c0 = coffeePrinter.jobs.length;
    const m0 = milkTeaPrinter.jobs.length;

    const lines = [
      { itemId: dishId['美式咖啡']!, quantity: 1 },
      { itemId: dishId['杨枝甘露']!, quantity: 1 },
      { itemId: dishId['时令鲜切果盘']!, quantity: 1 },
    ];
    const expectedTotal = dishPrice['美式咖啡']! + dishPrice['杨枝甘露']! + dishPrice['时令鲜切果盘']!;
    const r = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      lines,
      expectedTotal,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await flushPrints();

    // 现场手牌自取：咖啡机 1 张、奶茶机 1 张，没有任何总单！
    expect(coffeePrinter.jobs.length - c0).toBe(1);
    expect(milkTeaPrinter.jobs.length - m0).toBe(1);

    const [ord] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE visit_id = ${v.id} ORDER BY id DESC LIMIT 1`;
    const docs = await ticketDocsOf(ord!.orderNo);
    expect(docs).toHaveLength(2);
    expect(docs.find((d) => d.deviceId === printerId['水吧-咖啡出单机'])?.lines.map((l) => l.name)).toEqual(['美式咖啡']);
    expect(docs.find((d) => d.deviceId === printerId['水吧-奶茶出单机'])?.lines.map((l) => l.name)).toEqual(['杨枝甘露']);

    // 核对账单自动免单：果盘有 active 的免费水果折扣（final_amount = 0）
    const [disc] = await ctx.sql<{ finalAmount: number; reason: string }[]>`
      SELECT d.final_amount, d.reason
      FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id JOIN visits vis ON vis.bill_id = l.bill_id
      WHERE vis.id = ${v.id} AND l.item_id = ${dishId['时令鲜切果盘']!} AND d.status = 'active'`;
    expect(disc).toEqual({ finalAmount: 0, reason: '免费水果' });
    // 下单带的合计是折前的，页面写的是折后的：和点菜单上记的一样
    const receipt = await api<DiningReceipt>(ctx.app, entLead, 'GET', `/api/dining/receipt?visit=${v.id}`);
    expect(receipt.body.totals.amount).toBe(expectedTotal - dishPrice['时令鲜切果盘']!);
    expect(await pageDue(lines)).toBe(receipt.body.totals.amount);
  });

  it('包房单独下果吧：果吧无出单机，自动在「水吧-奶茶出单机」打 1 张送房总单，房态金额为 ¥0.00', async () => {
    const v = await checkinTag(ctx, seqTag('B', ++tagSeq));
    // 客人登记进足浴包房 F301
    const spaceNum = Number(roomSpaceKey.slice(1));
    await ctx.sql`INSERT INTO room_registrations (space_id, visit_id, seller_no, seller_name, status, opened_at, opened_by, open_key, kind)
                  VALUES (${spaceNum}, ${v.id}, 'clerk', '前台', 'open', now(), 1, ${randomUUID()}, 'room')`;

    const c0 = coffeePrinter.jobs.length;
    const m0 = milkTeaPrinter.jobs.length;
    const r = await api(ctx.app, entLead, 'POST', `/api/room-center/rooms/${roomSpaceKey}/orders`, {
      clientKey: randomUUID(),
      outlet: 'fruit',
      lines: [{ itemId: dishId['时令鲜切果盘']!, quantity: 2 }],
      expectedTotal: dishPrice['时令鲜切果盘']! * 2,
      orderNote: '多放叉子',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.order).toMatchObject({ roomCode: 'F301', outlet: 'fruit', total: 0, postedTotal: 0 });
    // amount 是这一行的原价（要不要授权服务端按它定，授权框里写它）；页面上写的是 due（din5-2）
    expect(r.body.order.lines[0]).toMatchObject({ name: '时令鲜切果盘', quantity: 2, unitPrice: 0, amount: dishPrice['时令鲜切果盘']! * 2, due: 0 });

    await flushPrints();
    expect(coffeePrinter.jobs.length - c0).toBe(0);
    expect(milkTeaPrinter.jobs.length - m0).toBe(1);

    const docs = await ticketDocsOf(r.body.order.orderNo);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      kind: 'master',
      route: 'area',
      area: BAR_MASTER_AREA,
      deviceId: printerId['水吧-奶茶出单机'],
      stationName: '水吧果吧',
      title: '总单',
      where: expect.stringContaining('房 F301'),
    });
    expect(docs[0]!.lines).toEqual([{ name: '时令鲜切果盘', qty: 2, gift: { amount: 200, finalAmount: 0 } }]);

    const hist = await api<RoomOrderHistory>(ctx.app, entLead, 'GET', `/api/room-center/rooms/${roomSpaceKey}/orders`);
    expect(hist.status).toBe(200);
    expect(hist.body.current).toEqual({ count: 1, amount: 0 });
  });

  it('包房/送房多档口各出总单、单档口不出他机总单，且退菜同步补变更小单（店主 2027-01-01 规则）', async () => {
    const v = await checkinTag(ctx, seqTag('B', ++tagSeq));
    const c0 = coffeePrinter.jobs.length;
    const m0 = milkTeaPrinter.jobs.length;

    // 1) 送房混合单（美式咖啡 + 杨枝甘露 + 时令鲜切果盘）：
    //    咖啡机与奶茶机各自只出 1 张总单（均含本单全部 3 样水吧/果吧商品，不再重复多吐本档口制作单）
    const mix = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F301',
      lines: [
        { itemId: dishId['美式咖啡']!, quantity: 1 },
        { itemId: dishId['杨枝甘露']!, quantity: 1 },
        { itemId: dishId['时令鲜切果盘']!, quantity: 1 },
      ],
      expectedTotal: dishPrice['美式咖啡']! + dishPrice['杨枝甘露']! + dishPrice['时令鲜切果盘']!,
    });
    expect(mix.status, JSON.stringify(mix.body)).toBe(200);
    await flushPrints();

    expect(coffeePrinter.jobs.length - c0).toBe(1);
    expect(milkTeaPrinter.jobs.length - m0).toBe(1);

    const [mixOrd] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE visit_id = ${v.id} ORDER BY id DESC LIMIT 1`;
    const mixDocs = await ticketDocsOf(mixOrd!.orderNo);
    expect(mixDocs).toHaveLength(2);
    const cfMaster = mixDocs.find((d) => d.deviceId === printerId['水吧-咖啡出单机']);
    const mtMaster = mixDocs.find((d) => d.deviceId === printerId['水吧-奶茶出单机']);
    expect(cfMaster).toMatchObject({ kind: 'master', route: 'station', stationName: '水吧-咖啡', title: '总单', where: expect.stringContaining('房 F301') });
    expect(mtMaster).toMatchObject({ kind: 'master', route: 'station', stationName: '水吧-奶茶', title: '总单', where: expect.stringContaining('房 F301') });
    expect(cfMaster!.lines.map((l) => l.name)).toEqual(['美式咖啡', '杨枝甘露', '时令鲜切果盘']);
    expect(mtMaster!.lines.map((l) => l.name)).toEqual(['美式咖啡', '杨枝甘露', '时令鲜切果盘']);

    // 1b) 混单送房后退掉美式咖啡：打过总单的两台出单机各补 1 张退菜变更小单
    const [cfLine] = await ctx.sql<{ billLineId: number }[]>`
      SELECT bill_line_id FROM kitchen_items WHERE order_no = ${mixOrd!.orderNo} AND item_id = ${dishId['美式咖啡']!}`;
    const cVoid0 = coffeePrinter.jobs.length;
    const mVoid0 = milkTeaPrinter.jobs.length;
    const voided = await api(ctx.app, entLead, 'POST', `/api/frontdesk/lines/${cfLine!.billLineId}/void`, {
      clientKey: randomUUID(),
      reason: '客人不要咖啡了',
      blame: 'guest',
    });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    await flushPrints();
    expect(coffeePrinter.jobs.length - cVoid0).toBe(1);
    expect(milkTeaPrinter.jobs.length - mVoid0).toBe(1);

    // 2) 送房只点 1 杯奶茶（咖啡没单）：奶茶机只出 1 张奶茶制作单，咖啡机 0 张
    const c1 = coffeePrinter.jobs.length;
    const m1 = milkTeaPrinter.jobs.length;
    const onlyMt = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F301',
      lines: [{ itemId: dishId['杨枝甘露']!, quantity: 1 }],
      expectedTotal: dishPrice['杨枝甘露']!,
    });
    expect(onlyMt.status).toBe(200);
    await flushPrints();
    expect(milkTeaPrinter.jobs.length - m1).toBe(1);
    expect(coffeePrinter.jobs.length - c1).toBe(0);

    // 3) 送房只点 1 杯咖啡（奶茶没单）：咖啡机只出 1 张咖啡制作单，奶茶机不出任何单（绝不乱出总单）
    const c2 = coffeePrinter.jobs.length;
    const m2 = milkTeaPrinter.jobs.length;
    const onlyCf = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F301',
      lines: [{ itemId: dishId['美式咖啡']!, quantity: 1 }],
      expectedTotal: dishPrice['美式咖啡']!,
    });
    expect(onlyCf.status).toBe(200);
    await flushPrints();
    expect(coffeePrinter.jobs.length - c2).toBe(1);
    expect(milkTeaPrinter.jobs.length - m2).toBe(0);
    const [onlyCfOrd] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE visit_id = ${v.id} ORDER BY id DESC LIMIT 1`;
    const onlyCfDocs = await ticketDocsOf(onlyCfOrd!.orderNo);
    expect(onlyCfDocs).toHaveLength(1);
    expect(onlyCfDocs[0]).toMatchObject({ kind: 'station', route: 'station', deviceId: printerId['水吧-咖啡出单机'], stationName: '水吧-咖啡' });

    // 4) 送房只点咖啡 + 水果（奶茶没单）：咖啡机出 1 张总单（含咖啡 + 水果），奶茶机 0 张
    const c3 = coffeePrinter.jobs.length;
    const m3 = milkTeaPrinter.jobs.length;
    const cfFruit = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F301',
      lines: [
        { itemId: dishId['美式咖啡']!, quantity: 1 },
        { itemId: dishId['时令鲜切果盘']!, quantity: 1 },
      ],
      expectedTotal: dishPrice['美式咖啡']! + dishPrice['时令鲜切果盘']!,
    });
    expect(cfFruit.status).toBe(200);
    await flushPrints();
    expect(coffeePrinter.jobs.length - c3).toBe(1);
    expect(milkTeaPrinter.jobs.length - m3).toBe(0);
    const [cfFruitOrd] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE visit_id = ${v.id} ORDER BY id DESC LIMIT 1`;
    const cfFruitDocs = await ticketDocsOf(cfFruitOrd!.orderNo);
    expect(cfFruitDocs).toHaveLength(1);
    expect(cfFruitDocs[0]).toMatchObject({ kind: 'master', route: 'station', deviceId: printerId['水吧-咖啡出单机'], stationName: '水吧-咖啡', title: '总单' });
    expect(cfFruitDocs[0]!.lines.map((l) => l.name)).toEqual(['美式咖啡', '时令鲜切果盘']);
  });

  it('桌台下单含水吧 + 果吧：打「水吧果吧 · 总单」，且收费桌台结账预览中果吧实收 ¥0.00', async () => {
    const opened = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', {
      clientKey: randomUUID(),
      tableId,
      guests: 2,
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const sessionId = Number(opened.body.id);

    const m0 = milkTeaPrinter.jobs.length;
    const ordered = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, {
      clientKey: randomUUID(),
      lines: [
        { itemId: dishId['杨枝甘露']!, quantity: 1 },
        { itemId: dishId['时令鲜切果盘']!, quantity: 1 },
      ],
      expectedTotal: dishPrice['杨枝甘露']! + dishPrice['时令鲜切果盘']!,
    });
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(200);
    await flushPrints();

    // 奶茶机仅出 1 张「水吧-奶茶 · 总单」（含杨枝甘露 + 时令鲜切果盘，不重复吐第 2 张分制作单）
    expect(milkTeaPrinter.jobs.length - m0).toBe(1);
    const [tabOrd] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE table_session_id = ${sessionId} ORDER BY id DESC LIMIT 1`;
    const tabDocs = await ticketDocsOf(tabOrd!.orderNo);
    expect(tabDocs).toHaveLength(1);
    expect(tabDocs[0]).toMatchObject({ kind: 'master', route: 'station', deviceId: printerId['水吧-奶茶出单机'], stationName: '水吧-奶茶', title: '总单' });
    expect(tabDocs[0]!.lines.map((l) => l.name)).toEqual(['杨枝甘露', '时令鲜切果盘']);

    const preview = await api(ctx.app, ctx.owner, 'GET', `/api/dining/tables/checkout-preview?ids=${sessionId}`);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.totalAmount).toBe(dishPrice['杨枝甘露']);
    expect(preview.body.sessions[0].lines).toEqual([expect.objectContaining({ name: '杨枝甘露', amount: dishPrice['杨枝甘露'] }), expect.objectContaining({ name: '时令鲜切果盘', amount: 0 })]);

    // 桌台免费水果保持 active，可正常催菜、出餐、划菜并结账，账务自检全绿（回归 P1 #3）
    const detail = await api<TableSessionDetail>(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/sessions/${sessionId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.amount).toBe(dishPrice['杨枝甘露']);
    expect(await pageDue(detail.body.lines.map((l) => ({ itemId: l.itemId!, quantity: l.quantity })))).toBe(detail.body.amount);
    const fruitLine = detail.body.lines.find((l) => l.name === '时令鲜切果盘')!;
    const fruitPending = detail.body.pending.find((p) => p.billLineId === fruitLine.id)!;
    expect(fruitLine.status).toBe('active');
    expect(fruitLine.discount).toMatchObject({ finalAmount: 0, reason: '免费水果' });
    expect(lineState(fruitLine, fruitPending, true, Date.now(), 15).text).toContain('排队中');

    const rushed = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/items/${fruitPending.id}/rush`, { clientKey: randomUUID(), staffId: 1 });
    expect(rushed.status, JSON.stringify(rushed.body)).toBe(200);
    const done = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/items/${fruitPending.id}/done`, { from: 'queued' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const served = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/items/${fruitPending.id}/serve`, { from: 'done', quantity: 1, servedQty: 0 });
    expect(served.status, JSON.stringify(served.body)).toBe(200);

    // 再点一份名义价超过小额上限（¥68 > 默认 ¥50）的免费果盘：非下单人普通店员无授权也能按实收 ¥0 直接退菜
    const board = await api<DishesBoard>(ctx.app, entLead, 'GET', '/api/dining/dishes');
    const zones = (board.body.zones ?? []).filter((z) => z.active && !z.buffet).map((z) => z.id);
    const bigFruit = await api(ctx.app, entLead, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: '豪华鲜果船',
      group: '',
      stationId: station['果吧'],
      prices: { standard: 6800 },
      locations: { zones, rooms: true },
    });
    expect(bigFruit.status, JSON.stringify(bigFruit.body)).toBe(201);
    const bigFruitId = Number(bigFruit.body.dish.id);

    const addBig = await api<TableSessionDetail>(ctx.app, entLead, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, {
      clientKey: randomUUID(),
      lines: [{ itemId: bigFruitId, quantity: 1 }],
      expectedTotal: 6800,
    });
    expect(addBig.status, JSON.stringify(addBig.body)).toBe(200);
    expect(addBig.body.amount).toBe(dishPrice['杨枝甘露']);
    const bigLine = addBig.body.lines.find((l) => l.itemId === bigFruitId)!;
    expect(bigLine.status).toBe('active');

    const voidBig = await api<TableSessionDetail>(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/lines/${bigLine.id}/void`, {
      reason: '客人吃不下了',
      blame: 'guest',
    });
    expect(voidBig.status, JSON.stringify(voidBig.body)).toBe(200);
    expect(voidBig.body.amount).toBe(dishPrice['杨枝甘露']);
    expect(voidBig.body.lines.find((l) => l.id === bigLine.id)?.status).toBe('voided');

    // 开班并结清该桌（实收只收杨枝甘露），核对 99 项前台账务自检 0 异常
    await api(ctx.app, ctx.owner, 'POST', '/api/shifts/open', { openingCash: 0 });
    const settled = await api(ctx.app, ctx.owner, 'POST', '/api/dining/tables/checkout', {
      clientKey: randomUUID(),
      sessionIds: [sessionId],
      expectedTotal: dishPrice['杨枝甘露'],
      payments: [{ method: 'cash', amount: dishPrice['杨枝甘露'], ref: '' }],
    });
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);

    const checks = await frontdeskChecks(ctx.sql);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });

  it('客人先登记进餐再点免费水果，随后作废餐费：仅撤下该餐「自助」折扣，「免费水果」自动折扣保持有效（回归 P1 #1）', async () => {
    // 配一个全天供餐时段与一道中厨菜品
    const st = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨热菜', outlet: 'restaurant', printerDeviceId: null });
    expect(st.status).toBe(200);
    const kitchenId = st.body.stations.find((s) => s.name === '中厨热菜')!.id;
    const nowMin = minuteOfDay(new Date(), ctx.config.timezone);
    const lunchStart = (nowMin + 1380) % 1440;
    const lunchEnd = (nowMin + 60) % 1440;
    const mealRules = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', {
      mealPeriods: [
        { key: 'breakfast', start: 420, end: 540, price: 0, sellAlone: true },
        { key: 'lunch', start: lunchStart, end: lunchEnd, price: 5800, sellAlone: true },
        { key: 'dinner', start: 1050, end: 1200, price: 0, sellAlone: true },
        { key: 'supper', start: 1260, end: 1380, price: 0, sellAlone: true },
      ],
    });
    expect(mealRules.status, JSON.stringify(mealRules.body)).toBe(200);
    // 部分更新 mealPeriods 不应把已开启的 fruitFree 重置回 false
    expect(mealRules.body.rules.fruitFree).toBe(true);

    const board = await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes');
    const zones = (board.body.zones ?? []).filter((z) => z.active).map((z) => z.id);
    const dishRes = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: '清蒸海鲈鱼',
      group: '热菜',
      stationId: kitchenId,
      prices: { standard: 8800 },
      locations: { zones, rooms: true },
    });
    expect(dishRes.status, JSON.stringify(dishRes.body)).toBe(201);
    const fishId = Number(dishRes.body.dish.id);

    const tag = seqTag('B', ++tagSeq);
    const v = await checkinTag(ctx, tag);

    const pv = await api(ctx.app, ctx.owner, 'GET', `/api/dining/meal-entries/preview?tag=${tag}`);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    const entered = await api(ctx.app, ctx.owner, 'POST', '/api/dining/meal-entries', {
      clientKey: randomUUID(),
      tagCode: tag,
      visitId: v.id,
      expected: { period: pv.body.period.key, kind: pv.body.kind, price: pv.body.period.price },
    });
    expect(entered.status, JSON.stringify(entered.body)).toBe(200);

    const [mealRow] = await ctx.sql<{ lineId: number }[]>`SELECT line_id FROM meal_entries WHERE visit_id = ${v.id} ORDER BY id DESC LIMIT 1`;
    expect(mealRow?.lineId).toBeGreaterThan(0);

    // 进餐后点一道餐厅菜（补一条该餐「自助」自动折扣）+ 一份果吧果盘（自动享「免费水果」折扣）
    const ordered = await api(ctx.app, ctx.owner, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F301',
      lines: [
        { itemId: fishId, quantity: 1 },
        { itemId: dishId['时令鲜切果盘']!, quantity: 1 },
      ],
      expectedTotal: 8800 + dishPrice['时令鲜切果盘']!,
    });
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(200);

    const [fishLine] = await ctx.sql<{ id: number; billId: number; businessDate: string }[]>`
      SELECT l.id, l.bill_id, l.business_date::text AS business_date
      FROM bill_lines l JOIN visits vis ON vis.bill_id = l.bill_id
      WHERE vis.id = ${v.id} AND l.item_id = ${fishId} ORDER BY l.id DESC LIMIT 1`;
    await ctx.sql.begin((tx) =>
      insertAutoDiscount(tx, {
        lineId: Number(fishLine!.id),
        billId: Number(fishLine!.billId),
        amount: 8800,
        rule: 'buffet',
        reason: '自助',
        staffId: 1,
        opKey: randomUUID(),
        date: fishLine!.businessDate,
        at: new Date(),
      }),
    );

    // 作废这笔餐费明细
    const voidMeal = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${mealRow!.lineId}/void`, {
      clientKey: randomUUID(),
      reason: '刷错手牌作废餐费',
    });
    expect(voidMeal.status, JSON.stringify(voidMeal.body)).toBe(200);

    const discounts = await ctx.sql<{ itemId: number; status: string; reason: string; finalAmount: number }[]>`
      SELECT l.item_id, d.status, d.reason, d.final_amount
      FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id JOIN visits vis ON vis.bill_id = l.bill_id
      WHERE vis.id = ${v.id} AND l.item_id IN (${fishId}, ${dishId['时令鲜切果盘']!})
      ORDER BY l.item_id = ${fishId} DESC`;
    expect(discounts).toEqual([
      { itemId: fishId, status: 'revoked', reason: '自助', finalAmount: 0 },
      { itemId: dishId['时令鲜切果盘']!, status: 'active', reason: '免费水果', finalAmount: 0 },
    ]);
  });

  it('独立水吧档口已配传菜口打印机（route=pass）时：不劫持原有传菜单，送房总单与传菜单并存；清空总单机后原有传菜单照常出纸（回归 P1 #2）', async () => {
    passPrinter = await startMockPrinter();
    const devRes = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
      clientKey: randomUUID(),
      code: 'PRN-WB-PASS',
      name: '水吧传菜口打印机',
      kind: 'printer',
      area: '水吧',
      connection: 'network',
      host: passPrinter.host,
      port: passPrinter.port,
      options: { touchill: false },
    });
    expect(devRes.status, JSON.stringify(devRes.body)).toBe(200);
    const passPrinterId = Number(devRes.body.id);
    await checkDevicesOnce(ctx);

    const curAdmin = await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining');
    const passVer = curAdmin.body.pass?.version ?? 0;
    const savedPass = await api<DiningAdmin>(ctx.app, diningSetter, 'PUT', '/api/admin/dining/pass', {
      clientKey: randomUUID(),
      expectedVersion: passVer,
      mode: 'pass',
      passPrinters: [{ stationId: station['水吧-咖啡'], deviceId: passPrinterId }],
      areaPrinters: [],
    });
    expect(savedPass.status, JSON.stringify(savedPass.body)).toBe(200);

    await flushPrints();
    const v = await checkinTag(ctx, seqTag('B', ++tagSeq));
    const c0 = coffeePrinter.jobs.length;
    const p0 = passPrinter.jobs.length;
    const m0 = milkTeaPrinter.jobs.length;

    // 1) 送房同时点咖啡 + 水果（奶茶没单）：咖啡机出 1 张总单（含咖啡 + 水果）、传菜口打印机照常出「水吧-咖啡 · 传菜单」、奶茶机不出单
    const r1 = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F301',
      lines: [
        { itemId: dishId['美式咖啡']!, quantity: 1 },
        { itemId: dishId['时令鲜切果盘']!, quantity: 1 },
      ],
      expectedTotal: dishPrice['美式咖啡']! + dishPrice['时令鲜切果盘']!,
    });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    await flushPrints();

    expect(coffeePrinter.jobs.length - c0).toBe(1);
    expect(passPrinter.jobs.length - p0).toBe(1);
    expect(milkTeaPrinter.jobs.length - m0).toBe(0);

    const [ord1] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE visit_id = ${v.id} ORDER BY id DESC LIMIT 1`;
    const docs1 = await ticketDocsOf(ord1!.orderNo);
    expect(docs1).toHaveLength(2);
    expect(docs1).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'master', route: 'station', deviceId: printerId['水吧-咖啡出单机'], stationName: '水吧-咖啡', title: '总单' }),
        expect.objectContaining({ kind: 'master', route: 'pass', deviceId: passPrinterId, stationName: '水吧-咖啡', title: '传菜单' }),
      ]),
    );

    // 1b) 送房纯点免费果吧（无档口出单机）仍走兜底总单机，与传菜口通道彻底隔离
    const mFruit0 = milkTeaPrinter.jobs.length;
    const pFruit0 = passPrinter.jobs.length;
    const rFruit = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F301',
      lines: [{ itemId: dishId['时令鲜切果盘']!, quantity: 1 }],
      expectedTotal: dishPrice['时令鲜切果盘']!,
    });
    expect(rFruit.status).toBe(200);
    await flushPrints();
    expect(milkTeaPrinter.jobs.length - mFruit0).toBe(1);
    expect(passPrinter.jobs.length - pFruit0).toBe(0);

    // 2) 清空兜底送房总单机后：跨档口混点咖啡 + 奶茶仍两边各自出总单，且原有独立档口的传菜口打印机照常出传菜单
    const curBarVer = savedPass.body.barMaster!.version;
    const cleared = await api<DiningAdmin>(ctx.app, diningSetter, 'PUT', '/api/admin/dining/bar-master-printer', {
      clientKey: randomUUID(),
      expectedVersion: curBarVer,
      deviceId: null,
    });
    expect(cleared.status).toBe(200);

    const c1 = coffeePrinter.jobs.length;
    const p1 = passPrinter.jobs.length;
    const m1 = milkTeaPrinter.jobs.length;
    const r2 = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F301',
      lines: [
        { itemId: dishId['美式咖啡']!, quantity: 1 },
        { itemId: dishId['杨枝甘露']!, quantity: 1 },
      ],
      expectedTotal: dishPrice['美式咖啡']! + dishPrice['杨枝甘露']!,
    });
    expect(r2.status).toBe(200);
    await flushPrints();

    expect(coffeePrinter.jobs.length - c1).toBe(1);
    expect(milkTeaPrinter.jobs.length - m1).toBe(1);
    expect(passPrinter.jobs.length - p1).toBe(1);

    // 恢复配置
    await api(ctx.app, diningSetter, 'PUT', '/api/admin/dining/bar-master-printer', {
      clientKey: randomUUID(),
      expectedVersion: cleared.body.barMaster!.version,
      deviceId: printerId['水吧-奶茶出单机'],
    });
    await api(ctx.app, diningSetter, 'PUT', '/api/admin/dining/pass', {
      clientKey: randomUUID(),
      expectedVersion: savedPass.body.pass!.version,
      mode: 'none',
      passPrinters: [],
      areaPrinters: [],
    });
  });

  it('混合送房单同时含收费饮品与免费水果时：历史记录 postedTotal 与 total 均按行扣除免费水果名义原价（回归 P2 #4）', async () => {
    const v = await checkinTag(ctx, seqTag('B', ++tagSeq));
    const spaceNum = Number(roomSpaceKey.slice(1));
    await ctx.sql`INSERT INTO room_registrations (space_id, visit_id, seller_no, seller_name, status, opened_at, opened_by, open_key, kind)
                  VALUES (${spaceNum}, ${v.id}, 'clerk', '前台', 'open', now(), 1, ${randomUUID()}, 'room')`;

    const ordered = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      deliverRoom: 'F301',
      lines: [
        { itemId: dishId['杨枝甘露']!, quantity: 1 },
        { itemId: dishId['时令鲜切果盘']!, quantity: 2 },
      ],
      expectedTotal: dishPrice['杨枝甘露']! + dishPrice['时令鲜切果盘']! * 2,
    });
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(200);

    const billLines = await ctx.sql<{ id: number; amount: number; orderNo: string }[]>`
      SELECT l.id, l.amount, k.order_no
      FROM bill_lines l JOIN kitchen_items k ON k.bill_line_id = l.id JOIN visits vis ON vis.bill_id = l.bill_id
      WHERE vis.id = ${v.id} ORDER BY l.id`;
    expect(billLines).toHaveLength(2);
    const grossSum = billLines.reduce((s, l) => s + Number(l.amount), 0);

    const [ro] = await ctx.sql<{ id: number }[]>`
      INSERT INTO room_orders (op_key, space_id, room_id, room_code, visit_id, outlet, order_no, note, total_cents, staff_id, created_at)
      VALUES (${randomUUID()}, ${spaceNum}, NULL, 'F301', ${v.id}, 'water', ${billLines[0]!.orderNo}, '混合送房单', ${grossSum}, 1, now())
      RETURNING id`;
    for (const l of billLines) {
      await ctx.sql`INSERT INTO room_order_lines (room_order_id, bill_line_id) VALUES (${ro!.id}, ${l.id})`;
    }

    const hist = await api<RoomOrderHistory>(ctx.app, entLead, 'GET', `/api/room-center/rooms/${roomSpaceKey}/orders`);
    expect(hist.status, JSON.stringify(hist.body)).toBe(200);
    const mixEntry = hist.body.orders.find((o) => o.id === Number(ro!.id))!;
    expect(mixEntry.postedTotal).toBe(dishPrice['杨枝甘露']);
    expect(mixEntry.total).toBe(dishPrice['杨枝甘露']);
  });

  it('两个水吧档口共用同一台物理小票机时，送房混点咖啡 + 奶茶仅出 1 张总单不重吐', async () => {
    await flushPrints();
    // 临时把水吧-咖啡也指到水吧-奶茶出单机
    const origRes = await api<DiningAdmin>(ctx.app, diningSetter, 'PUT', `/api/admin/dining/stations/${station['水吧-咖啡']}`, {
      name: '水吧-咖啡',
      sortOrder: 0,
      active: true,
      outlet: 'water',
      printerDeviceId: printerId['水吧-奶茶出单机'],
      parentId: null,
    });
    expect(origRes.status, JSON.stringify(origRes.body)).toBe(200);
    try {
      const v = await checkinTag(ctx, seqTag('B', ++tagSeq));
      const m0 = milkTeaPrinter.jobs.length;
      const r = await api(ctx.app, entLead, 'POST', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId: v.id,
        deliverRoom: 'F301',
        lines: [
          { itemId: dishId['美式咖啡']!, quantity: 1 },
          { itemId: dishId['杨枝甘露']!, quantity: 1 },
        ],
        expectedTotal: dishPrice['美式咖啡']! + dishPrice['杨枝甘露']!,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      await flushPrints();
      expect(milkTeaPrinter.jobs.length - m0).toBe(1);
    } finally {
      await api<DiningAdmin>(ctx.app, diningSetter, 'PUT', `/api/admin/dining/stations/${station['水吧-咖啡']}`, {
        name: '水吧-咖啡',
        sortOrder: 0,
        active: true,
        outlet: 'water',
        printerDeviceId: printerId['水吧-咖啡出单机'],
        parentId: null,
      });
    }
  });
});

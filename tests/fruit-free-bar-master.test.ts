// 店主 2026-12-30：水吧双出单机（咖啡 / 奶茶分档）、果吧 0 元免费供应，以及包房/平板/桌台下单时的「水吧果吧 · 总单」。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiningAdmin } from '../src/shared/dining';
import type { DishesBoard } from '../src/shared/dishes';
import type { RoomOrderHistory } from '../src/shared/room-orders';
import { checkDevicesOnce, waitForDeviceJobs } from '../src/server/modules/devices';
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
let tagSeq = 0;

const station: Record<string, number> = {};
const printerId: Record<string, number> = {};
const dishId: Record<string, number> = {};
const dishPrice: Record<string, number> = {};
let roomSpaceKey = '';
let tableId = 0;

const deps = () => ({ sql: ctx.sql, config: ctx.config });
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
           CASE WHEN t.route = 'pass' THEN '水吧果吧' ELSE s.name END AS station_name,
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
    expect(r.body.order.lines[0]).toMatchObject({ name: '时令鲜切果盘', quantity: 2, unitPrice: 0, amount: 0 });

    await flushPrints();
    expect(coffeePrinter.jobs.length - c0).toBe(0);
    expect(milkTeaPrinter.jobs.length - m0).toBe(1);

    const docs = await ticketDocsOf(r.body.order.orderNo);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      kind: 'master',
      route: 'pass',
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

  it('包房/送房同时点咖啡 + 奶茶 + 水果：咖啡机出咖啡制作单，奶茶机出奶茶制作单 + 合一的「水吧果吧 · 总单」；只点奶茶不重复出第二张', async () => {
    const v = await checkinTag(ctx, seqTag('B', ++tagSeq));
    const c0 = coffeePrinter.jobs.length;
    const m0 = milkTeaPrinter.jobs.length;

    // 1) 送房混合单：美式咖啡 + 杨枝甘露 + 时令鲜切果盘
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

    // 咖啡机 1 张（美式咖啡）；奶茶机 2 张（1 张水吧-奶茶制作单 + 1 张水吧果吧送房总单）
    expect(coffeePrinter.jobs.length - c0).toBe(1);
    expect(milkTeaPrinter.jobs.length - m0).toBe(2);

    const [mixOrd] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE visit_id = ${v.id} ORDER BY id DESC LIMIT 1`;
    const mixDocs = await ticketDocsOf(mixOrd!.orderNo);
    const masterDoc = mixDocs.find((d) => d.kind === 'master' && d.route === 'pass');
    expect(masterDoc).toMatchObject({
      deviceId: printerId['水吧-奶茶出单机'],
      stationName: '水吧果吧',
      title: '总单',
      where: expect.stringContaining('房 F301'),
    });
    expect(masterDoc!.lines.map((l) => l.name)).toEqual(['美式咖啡', '杨枝甘露', '时令鲜切果盘']);

    // 2) 送房只点奶茶：奶茶机只出 1 张（不重复吐第 2 张一样的总单）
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

    // 3) 送房只点咖啡：咖啡机出 1 张制作单，奶茶机出 1 张送房总单（避免送房漏配）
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
    expect(milkTeaPrinter.jobs.length - m2).toBe(1);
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

    // 奶茶机出 1 张水吧-奶茶单 + 1 张水吧果吧总单（桌 W01）
    expect(milkTeaPrinter.jobs.length - m0).toBe(2);

    const preview = await api(ctx.app, ctx.owner, 'GET', `/api/dining/tables/checkout-preview?ids=${sessionId}`);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.totalAmount).toBe(dishPrice['杨枝甘露']);
  });
});

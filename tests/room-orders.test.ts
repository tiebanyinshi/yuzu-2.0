// 回测整改 P07（回测 3-1，docs/YUZU_REQ_V820.md 第 8 节）：房态中心「在用」的房间直接点水吧、果吧——
// 下单挂到房里客人的手牌账单、出出品单（送到「房 H601」、口味备注与整单备注进出品单）、卡片上的单数与金额、原样重提不重复挂账、
// 只能点这个出品口、菜品表「其他包房」没勾的不能点、逐行按出品口核对权限、空房不能点、合计对不上整单拒绝、撤单（作废明细）留痕、点单记录。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { DiningMenu, KitchenBoard } from '../src/shared/dining';
import type { RoomOrderHistory, RoomOrderResult } from '../src/shared/room-orders';
import { findGuestByRoom } from '../src/server/modules/dining-order-v8115';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem, addTechnician } from './desk-kit';
import { allowAllRoomMatrix, importSpaces } from './room-kit';

let ctx: TestContext;
let km: string; // 康美部：只有水吧、果吧的下单与退菜
let butler: string; // 管家：不能点
let tagNo = 0;
const item: Record<string, number> = {};
const price: Record<string, number> = { 宫保鸡丁: 4800, 柠檬茶: 1800, 椰子水: 2200, 果盘: 3800, 西瓜汁: 2600 };
const room: Record<string, number> = {};
const station: Record<string, number> = {};
/** 两人间的足浴房（几位客人同在一间）、休息大厅的床位（#691）与派钟用的项目、技师 */
let foot = 0;
const space: Record<string, number> = {};
const tech: Record<string, number> = {};

const enter = () => checkinTag(ctx, seqTag('R', ++tagNo));
const checkIn = async (roomNo: string) => {
  const g = await enter();
  const s = await api(ctx.app, ctx.clerk, 'POST', '/api/rooms/checkin', { clientKey: randomUUID(), roomId: room[roomNo], expectedRate: 30000, tagCode: g.tagCode, guests: 1 });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  return g;
};
type Line = { name: string; quantity?: number; note?: string };
const place = (roomNo: string, outlet: 'water' | 'fruit', lines: Line[], extra: Record<string, unknown> = {}, cookie = km, clientKey = randomUUID()) =>
  api<RoomOrderResult & { error: { code: string; message: string; details?: Record<string, unknown> } }>(ctx.app, cookie, 'POST', `/api/room-center/rooms/r${room[roomNo]}/orders`, {
    clientKey,
    outlet,
    lines: lines.map((l) => ({ itemId: item[l.name]!, quantity: l.quantity ?? 1, ...(l.note ? { note: l.note } : {}) })),
    expectedTotal: lines.reduce((s, l) => s + price[l.name]! * (l.quantity ?? 1), 0),
    ...extra,
  });
const card = async (roomNo: string, cookie = km) => ((await api(ctx.app, cookie, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.code === roomNo)!;
const history = async (roomNo: string) => (await api(ctx.app, km, 'GET', `/api/room-center/rooms/r${room[roomNo]}/orders`)).body as RoomOrderHistory;
const billLines = async (visitId: number) => {
  const [r] = await ctx.sql<{ n: number; amount: number }[]>`
    SELECT count(*)::int AS n, coalesce(sum(l.amount) FILTER (WHERE l.status <> 'voided'), 0)::int AS amount FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${visitId}`;
  return r!;
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'rkm', displayName: '康美小周', role: 'backoffice', duties: ['kangmei'], password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'rbutler', displayName: '管家甲', role: 'backoffice', duties: ['concierge'], password: PASSWORD, mustChangePassword: false });
  km = await login(ctx.app, 'rkm');
  butler = await login(ctx.app, 'rbutler');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  for (const name of ['热菜', '水吧', '果吧']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const [name, category, st] of [
    ['宫保鸡丁', '热菜', '热菜'],
    ['柠檬茶', '饮品', '水吧'],
    ['椰子水', '饮品', '水吧'],
    ['果盘', '水果', '果吧'],
    ['西瓜汁', '鲜榨', '果吧'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category, price: price[name] });
    item[name] = r.body.items.find((i: { name: string }) => i.name === name).id;
    await mapItems(ctx, [{ id: item[name]!, stationId: station[st] }]);
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/rooms/rules', { enabled: true, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 })).status).toBe(200);
  const rt = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/types', { name: '大床房', kind: 'daily', price: 30000 });
  const typeId = rt.body.types.find((x: { name: string }) => x.name === '大床房').id;
  for (const roomNo of ['H601', 'H602', 'H603', 'H604', 'H605', 'H606']) {
    const rm = await api(ctx.app, ctx.owner, 'POST', '/api/admin/rooms/rooms', { roomNo, floor: '6', roomTypeId: typeId });
    room[roomNo] = rm.body.rooms.find((x: { roomNo: string }) => x.roomNo === roomNo).id;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/rooms/${room[roomNo]}/housekeeping`, { status: 'clean' })).status).toBe(200);
  }
  const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L3,F,F371,足浴,2,合成足浴三七一,,合成 F371,', 'L3,H,H371,休息大厅,1,合成床位三七一,,合成 H371,'].join('\r\n');
  Object.assign(space, await importSpaces(ctx, { spaces: csv }));
  foot = await addItem(ctx, { name: '房点足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
  for (const no of ['71', '72', '73']) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const id of Object.values(tech)) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
  await allowAllRoomMatrix(ctx);
});
afterAll(async () => ctx.close());

describe('房态点单（P07）', () => {
  test('在用房间、出品口与必选做法', async ({ step }) => {
    await step('康美部在在用的房间点水吧：挂到客人账上、出品单送到房间、备注进出品单；卡片写单数与金额；原样重提不重复', async () => {
      const g = await checkIn('H601');
      expect((await card('H601')).orders).toBeNull();
      const base = await billLines(g.visitId);
      const key = randomUUID();
      const r = await place('H601', 'water', [{ name: '柠檬茶', quantity: 2, note: '少冰' }, { name: '椰子水' }], { orderNote: '客人在泡池' }, km, key);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.replayed).toBe(false);
      const o = r.body.order;
      expect(o).toMatchObject({
        roomCode: 'H601',
        outlet: 'water',
        tagCode: g.tagCode,
        note: '客人在泡池',
        postedTotal: 5800,
        total: 5800,
        staffUsername: 'rkm',
        staffName: '康美小周',
        visitOpen: true,
      });
      expect(o.orderNo).toBeTruthy();
      expect(o.lines.map((l) => [l.name, l.quantity, l.note, l.status])).toEqual([
        ['柠檬茶', 2, '少冰', 'posted'],
        ['椰子水', 1, '', 'posted'],
      ]);
      // 水吧赠最贵的那一杯（椰子水）：下完单告诉客人的是实际收多少，和账单一致（试营业前排查，2026-12-31：原来写菜单价 ¥58.00）
      const [gift] = await ctx.sql<{ off: number }[]>`
      SELECT coalesce(sum(d.list_amount - d.final_amount), 0)::int AS off FROM bill_line_discounts d JOIN visits v ON v.bill_id = d.bill_id
      WHERE v.id = ${g.visitId} AND d.status = 'active' AND d.rule = 'water_gift'`;
      expect(gift!.off).toBe(price['椰子水']);
      expect(o).toMatchObject({ due: 5800 - gift!.off, freeQty: 1 });
      const kitchen = await ctx.sql<{ deliverTo: string; orderNote: string | null; note: string }[]>`
      SELECT deliver_to, order_note, note FROM kitchen_items WHERE order_no = ${o.orderNo} ORDER BY id`;
      expect(kitchen.map((k) => k.deliverTo)).toEqual(['房 H601', '房 H601']);
      expect(kitchen.map((k) => k.orderNote)).toEqual(['客人在泡池', '客人在泡池']);
      expect(kitchen[0]!.note).toBe('少冰');
      expect(await billLines(g.visitId)).toEqual({ n: base.n + 2, amount: base.amount + 5800 });
      // 房间的合计照实收：赠的那一杯不算（din5-2，试营业前排查 2026-12-31）。原来写菜单价，客人问价康美部会报多
      expect((await card('H601')).orders).toEqual({ count: 1, amount: 5800 - gift!.off });
      expect(o.lines.map((l) => [l.name, l.amount, l.due])).toEqual([
        ['柠檬茶', price['柠檬茶']! * 2, price['柠檬茶']! * 2],
        ['椰子水', price['椰子水'], 0],
      ]);
      // 同一编号原样重提：返回第一次那一单，不再挂账
      const again = await place('H601', 'water', [{ name: '柠檬茶', quantity: 2, note: '少冰' }, { name: '椰子水' }], { orderNote: '客人在泡池' }, km, key);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ replayed: true, order: { id: o.id } });
      expect((await billLines(g.visitId)).n).toBe(base.n + 2);
      // 同一编号换了内容：拒绝
      expect((await place('H601', 'water', [{ name: '椰子水' }], {}, km, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      // 断网后的查回走点单页那一套
      expect((await api(ctx.app, km, 'GET', `/api/room-center/order-ops/water/${key}`)).body).toEqual({ found: true, type: 'room_order', visitId: g.visitId });
      const [op] = await ctx.sql<{ opType: string }[]>`SELECT op_type FROM idempotency_keys WHERE key = ${key}`;
      expect(op!.opType).toBe('room_order_water');
      // 换个出品口问同一个编号：答「没查到」
      expect((await api(ctx.app, km, 'GET', `/api/room-center/order-ops/fruit/${key}`)).body).toEqual({ found: false, abandoned: false });
      // 再点一单果吧
      expect((await place('H601', 'fruit', [{ name: '果盘' }])).status).toBe(200);
      expect((await card('H601')).orders).toEqual({ count: 2, amount: 9600 - gift!.off });
    });
    await step('空房、别的出品口的菜、餐厅的菜、合计对不上都整单拒绝；不能点的岗位进不来', async () => {
      const empty = await place('H602', 'water', [{ name: '柠檬茶' }]);
      expect(empty.status).toBe(409);
      expect(empty.body.error.code).toBe('ROOM_NOT_IN_USE');
      await checkIn('H602');
      const wrongTab = await place('H602', 'water', [{ name: '柠檬茶' }, { name: '果盘' }]);
      expect(wrongTab.status).toBe(422);
      expect(wrongTab.body.error).toMatchObject({ code: 'ROOM_ORDER_OUTLET' });
      expect(wrongTab.body.error.message).toContain('「果盘」');
      expect((await place('H602', 'water', [{ name: '宫保鸡丁' }], {}, ctx.clerk)).body.error.code).toBe('ROOM_ORDER_OUTLET');
      const changed = await place('H602', 'fruit', [{ name: '果盘' }], { expectedTotal: 100 });
      expect(changed.status).toBe(409);
      expect(changed.body.error.code).toBe('PRICE_CHANGED');
      expect((await place('H602', 'fruit', [{ name: '果盘' }], {}, butler)).status).toBe(403);
      expect((await api(ctx.app, butler, 'GET', `/api/room-center/rooms/r${room['H602']}/orders`)).status).toBe(403);
      const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_orders WHERE room_id = ${room['H602']!}`;
      expect(n!.n).toBe(0);
      expect((await api(ctx.app, km, 'POST', '/api/room-center/rooms/x1/orders', {})).status).toBe(404);
    });
    await step('「其他包房」没勾的菜：房态点单的菜单里没有、点了整单拒绝；勾回来能点。「房态点单能点的分类」第 3 批删掉了', async () => {
      // 菜品 SKU 表第 3 批：能在房间点什么只看菜品表的「其他包房」那一列（SM4、SM27），以前按出品口限定分类的后台与读接口删掉了
      for (const path of ['/api/admin/room-order-config', '/api/room-center/order-config']) expect((await api(ctx.app, ctx.owner, 'GET', path)).status).toBe(404);
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-order-config', { outlets: { water: { categories: null }, fruit: { categories: ['水果'] } } })).status).toBe(404);
      // 西瓜汁「其他包房」不勾（直接写进出餐位置，等同于在菜品管理里取消勾选）
      const setRooms = (value: Record<string, unknown>) =>
        ctx.sql`INSERT INTO settings (key, value) VALUES ('dish_locations', ${ctx.sql.json(value as never)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
      await setRooms({ v: 1, dishes: { [String(item['西瓜汁'])]: { rooms: false } } });
      const menu = (await api(ctx.app, km, 'GET', '/api/room-center/order-menu')).body as DiningMenu;
      expect(menu.dishes.filter((d) => d.outlet === 'fruit').map((d) => d.name)).toEqual(['果盘']);
      expect(menu.dishes.some((d) => d.outlet === 'water')).toBe(true);
      expect(menu.dishes.some((d) => d.outlet !== 'water' && d.outlet !== 'fruit')).toBe(false);
      await checkIn('H603');
      const blocked = await place('H603', 'fruit', [{ name: '西瓜汁' }]);
      expect(blocked.status).toBe(403);
      expect(blocked.body.error.code).toBe('ROOM_ORDER_CATEGORY');
      expect(blocked.body.error.message).toBe('「西瓜汁」在房间里不能点（菜品表里「其他包房」没勾），请删掉或到点单页点');
      // 哪几道：页面上的「去菜品管理改」按编号打开那一道
      expect(blocked.body.error.details).toMatchObject({ items: ['西瓜汁'], itemIds: [item['西瓜汁']] });
      expect((await place('H603', 'fruit', [{ name: '果盘' }])).status).toBe(200);
      await setRooms({ v: 1, dishes: {} });
      expect((await place('H603', 'fruit', [{ name: '西瓜汁' }])).status).toBe(200);
    });
    await step('撤单：康美部按行作废（要原因、留审计），记录里写谁退的；卡片上的单数与金额跟着变，退光的那一单不算', async () => {
      const before = await history('H601');
      expect(before.current).toEqual({ count: 2, amount: 9600 - price['椰子水']! });
      expect(before.orders.map((o) => o.outlet)).toEqual(['fruit', 'water']);
      const fruit = before.orders[0]!;
      const line = fruit.lines[0]!;
      expect((await api(ctx.app, km, 'POST', `/api/frontdesk/lines/${line.lineId}/void`, { reason: '客人不要了' })).status).toBe(200);
      const after = await history('H601');
      expect(after.current).toEqual({ count: 1, amount: 5800 - price['椰子水']! });
      const voided = after.orders.find((o) => o.id === fruit.id)!;
      expect(voided.total).toBe(0);
      expect(voided.postedTotal).toBe(3800);
      expect(voided.lines[0]).toMatchObject({ status: 'voided', voidReason: '客人不要了', voidedByName: '康美小周' });
      expect((await card('H601')).orders).toEqual({ count: 1, amount: 5800 - price['椰子水']! });
      // 再退一次：已退过
      expect((await api(ctx.app, km, 'POST', `/api/frontdesk/lines/${line.lineId}/void`, { reason: '客人不要了' })).status).toBe(409);
      // 记录只追加：改不了
      const id = fruit.id;
      await expect(Promise.resolve().then(async () => ctx.sql`UPDATE room_orders SET note = 'x' WHERE id = ${id}`)).rejects.toThrow();
    });
    await step('必选做法照点单页的规矩：不选拒绝，选了能下、写进出品单（Codex 审查 90a09c7）', async () => {
      const made = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
        clientKey: randomUUID(),
        name: '冰柠水',
        category: '饮品',
        slot: 'water:手作饮料',
        stationId: station['水吧'],
        prices: { standard: 1600 },
        methods: [
          { name: '少冰', group: '冰量', price: 0 },
          { name: '去冰', group: '冰量', price: 0 },
        ],
        methodGroups: [{ name: '冰量', required: true }],
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      item['冰柠水'] = made.body.dish.id;
      price['冰柠水'] = 1600;
      const g = await checkIn('H604');
      const bare = await place('H604', 'water', [{ name: '冰柠水' }]);
      expect(bare.status, JSON.stringify(bare.body)).toBeGreaterThanOrEqual(400);
      const ok = await api<RoomOrderResult>(ctx.app, km, 'POST', `/api/room-center/rooms/r${room['H604']}/orders`, {
        clientKey: randomUUID(),
        outlet: 'water',
        lines: [{ itemId: item['冰柠水'], quantity: 1, methods: ['去冰'] }],
        expectedTotal: 1600,
      });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.order.lines[0]!.note).toContain('去冰');
      expect(ok.body.order.tagCode).toBe(g.tagCode);
    });
  });

  // 试营业前排查 2026-12-31（kroom-8）：从房间点的餐厅菜走点单页（RF98），只出「房 X」的出品单、不进 room_orders，这间房的点单记录与卡片合计里都没有
  test('从房间点的餐厅菜：点单记录里列得出来，卡片上的单数与金额也算', async ({ step }) => {
    const g = await checkIn('H606');
    const dish = (name: string, quantity = 1) => ({ itemId: item[name]!, quantity, note: '' });
    const dine = (lines: ReturnType<typeof dish>[], expectedTotal: number, extra: Record<string, unknown> = {}) =>
      api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId: g.visitId, lines, expectedTotal, ...extra });
    await step('按房号点的餐厅菜（出品单写「房 H606」）：记录里列一单，合计算进去；不能在这里撤', async () => {
      const r = await dine([dish('宫保鸡丁', 2)], 9600, { deliverRoom: 'H606', roomOnly: true });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const h = await history('H606');
      expect(h.orders).toEqual([]);
      expect(h.dining).toMatchObject([{ tagCode: g.tagCode, visitOpen: true, total: 9600, lines: [{ name: '宫保鸡丁', quantity: 2, amount: 9600, status: 'posted' }] }]);
      expect(h.current).toEqual({ count: 1, amount: 9600 });
      expect((await card('H606')).orders).toEqual({ count: 1, amount: 9600 });
    });
    await step('同一间再从房态点水吧、又「送到客房」点一份：各算一单，不重复', async () => {
      expect((await place('H606', 'water', [{ name: '柠檬茶' }])).status).toBe(200);
      expect((await dine([dish('宫保鸡丁')], 4800, { toRoom: true })).status).toBe(200);
      const h = await history('H606');
      expect([h.orders.length, h.dining.map((o) => o.total)]).toEqual([1, [4800, 9600]]);
      // 房里点的那杯柠檬茶是赠的，不算钱（din5-2）
      expect(h.current).toEqual({ count: 3, amount: 16200 - price['柠檬茶']! });
      expect((await card('H606')).orders).toEqual({ count: 3, amount: 16200 - price['柠檬茶']! });
    });
    await step('没写送到房间的（客人在吧台自己点）、送到别的房的不列进这一间', async () => {
      expect((await dine([dish('柠檬茶')], 1800)).status).toBe(200);
      const h = await history('H606');
      expect(h.dining).toHaveLength(2);
      expect(h.current).toEqual({ count: 3, amount: 16200 - price['柠檬茶']! });
      expect((await history('H603')).dining).toEqual([]);
    });
    await step('退掉的写谁退的、不算钱；退光的那一单不算一单', async () => {
      const line = (await history('H606')).dining[1]!.lines[0]!;
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${line.lineId}/void`, { reason: '客人不要了' })).status).toBe(200);
      const h = await history('H606');
      expect(h.dining[1]).toMatchObject({ total: 0, lines: [{ status: 'voided', voidReason: '客人不要了' }] });
      expect(h.current).toEqual({ count: 2, amount: 6600 - price['柠檬茶']! });
      expect((await card('H606')).orders).toEqual({ count: 2, amount: 6600 - price['柠檬茶']! });
    });
  });

  test('点单入口和房态查看权限', async ({ step }) => {
    await step('点单页的房间点单（店主 2026-12-15）：加料、加急照点单页的字段交，挂账与计价同点单页、记进这间房的点单；原样重提不重复', async () => {
      const make = async (body: Record<string, unknown>) => {
        const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), category: '饮品', slot: 'water:手作饮料', stationId: station['水吧'], ...body });
        expect(r.status, JSON.stringify(r.body)).toBe(201);
        return r.body.dish.id as number;
      };
      const pearl = await make({ name: '房点珍珠', prices: { standard: 200 } });
      const tea = await make({ name: '房点奶茶', prices: { standard: 1500 }, addons: [pearl] });
      const g = await checkIn('H605');
      const before = await card('H605');
      const key = randomUUID();
      const body = {
        clientKey: key,
        outlet: 'water',
        lines: [
          { itemId: tea, quantity: 1, urgent: true, note: '少糖' },
          { itemId: pearl, quantity: 1, addonOf: 0 },
        ],
        expectedTotal: 1700,
        orderNote: '房间点单',
      };
      const r = await api<RoomOrderResult>(ctx.app, km, 'POST', `/api/room-center/rooms/r${room['H605']}/orders`, body);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.order).toMatchObject({ roomCode: 'H605', outlet: 'water', tagCode: g.tagCode, postedTotal: 1700, total: 1700, due: 200, note: '房间点单' });
      const lines = await ctx.sql<{ name: string; unitPrice: number; addonOf: number | null }[]>`
      SELECT l.name, l.unit_price, l.addon_of FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${g.visitId} AND l.name LIKE '房点%' ORDER BY l.id`;
      expect(lines.map((l) => [l.name.startsWith('房点奶茶'), l.unitPrice, l.addonOf !== null])).toEqual([
        [true, 1500, false],
        [false, 200, true],
      ]);
      const kitchen = await ctx.sql<{ urgent: boolean; deliverTo: string }[]>`SELECT urgent, deliver_to FROM kitchen_items WHERE order_no = ${r.body.order.orderNo} ORDER BY id`;
      // 加料跟着主菜加急（dish-lines kitchenFlagsOf，与点单页一样）
      expect(kitchen.map((k) => [k.urgent, k.deliverTo])).toEqual([
        [true, '房 H605'],
        [true, '房 H605'],
      ]);
      expect((await card('H605')).orders).toEqual({ count: (before.orders?.count ?? 0) + 1, amount: (before.orders?.amount ?? 0) + 200 }); // 奶茶是赠的，只收加料 ¥2
      // 原样重提：同一单，不再挂账；换了内容（去掉加急）同一个编号拒绝
      const again = await api<RoomOrderResult>(ctx.app, km, 'POST', `/api/room-center/rooms/r${room['H605']}/orders`, body);
      expect(again.body).toMatchObject({ replayed: true, order: { id: r.body.order.id } });
      const changed = await api(ctx.app, km, 'POST', `/api/room-center/rooms/r${room['H605']}/orders`, { ...body, lines: [{ ...body.lines[0], urgent: false }, body.lines[1]] });
      expect(changed.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      // 字段不对的（加急不是是否）照点单页一样拒绝
      const bad = await api(ctx.app, km, 'POST', `/api/room-center/rooms/r${room['H605']}/orders`, { ...body, clientKey: randomUUID(), lines: [{ itemId: tea, quantity: 1, urgent: 'yes' }] });
      expect(bad.status).toBe(400);
    });
    await step('几位客人同在一间：点单页带上选的那一位，挂到他的手牌；不在这间房的拒绝；不带的照旧挂第一位（Codex 审查 ac0ad2d P1）', async () => {
      const [a, b, outsider] = [await enter(), await enter(), await enter()];
      // 一批派进同一间（先派的开房、后派的同房加人）
      const seat = (g: { tagCode: string }, t: number) => ({ tagCode: g.tagCode, spaceId: space['F371'], itemId: foot, technicianId: t, callType: 'designated', expectedTotal: 19800 });
      const arranged = await api(ctx.app, ctx.clerk, 'POST', '/api/room-center/arrange-batch', {
        clientKey: randomUUID(),
        sellerNo: 'clerk',
        start: 'later',
        rows: [seat(a, tech['71']!), seat(b, tech['72']!)],
      });
      expect(arranged.status, JSON.stringify(arranged.body)).toBe(200);
      const url = `/api/room-center/rooms/s${space['F371']}/orders`;
      const order = (extra: Record<string, unknown>, clientKey = randomUUID()) =>
        api<RoomOrderResult & { error: { code: string } }>(ctx.app, km, 'POST', url, {
          clientKey,
          outlet: 'water',
          lines: [{ itemId: item['柠檬茶'], quantity: 1 }],
          expectedTotal: price['柠檬茶'],
          ...extra,
        });
      const [a0, b0] = [await billLines(a.visitId), await billLines(b.visitId)];
      // 选了第二位：挂到第二位，第一位的账不动
      const key = randomUUID();
      const toB = await order({ visitId: b.visitId }, key);
      expect(toB.status, JSON.stringify(toB.body)).toBe(200);
      expect(await billLines(b.visitId)).toEqual({ n: b0.n + 1, amount: b0.amount + price['柠檬茶']! });
      expect(await billLines(a.visitId)).toEqual(a0);
      const [row] = await ctx.sql<{ visitId: number }[]>`SELECT visit_id FROM room_orders WHERE op_key = ${key}`;
      expect(Number(row!.visitId)).toBe(b.visitId);
      // 原样重提拿回原单；同一个编号换成第一位，明确拒绝
      expect((await order({ visitId: b.visitId }, key)).body).toMatchObject({ replayed: true });
      expect((await order({ visitId: a.visitId }, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      // 不在这间房的客人：拒绝，谁的账都不动
      const wrong = await order({ visitId: outsider.visitId });
      expect(wrong.status).toBe(409);
      expect(wrong.body.error.code).toBe('ROOM_GUEST_CHANGED');
      expect(await billLines(outsider.visitId)).toEqual({ n: 0, amount: 0 });
      // 不带（房态里就地点的）：照旧挂这间房的第一位
      expect((await order({})).status).toBe(200);
      expect(await billLines(a.visitId)).toEqual({ n: a0.n + 1, amount: a0.amount + price['柠檬茶']! });
      expect(await billLines(b.visitId)).toEqual({ n: b0.n + 1, amount: b0.amount + price['柠檬茶']! });
    });
    await step('休息大厅的床位（#691）：客人下了钟、登记单还开着也不算在床位上，点单不挂他、这次的单数不算他；接着在床位上休息的客人照挂', async () => {
      const [a, b] = [await enter(), await enter()];
      // 开房即上钟：这一步先关掉到房核对，登记完照原样改回
      const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as Record<string, unknown>;
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...rules, tagCheck: false })).status).toBe(200);
      const reg = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${space['H371']}/register`, {
        clientKey: randomUUID(),
        tagCode: a.tagCode,
        itemId: foot,
        tier: 'standard',
        quantity: 1,
        callType: 'designated',
        technicianId: tech['73'],
        sellerNo: 'clerk',
        note: '',
        start: 'now',
        expectedTotal: 19800,
      });
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', rules)).status).toBe(200);
      expect(reg.status, JSON.stringify(reg.body)).toBe(200);
      const url = `/api/room-center/rooms/s${space['H371']}/orders`;
      const order = (extra: Record<string, unknown> = {}) =>
        api<RoomOrderResult & { error: { code: string } }>(ctx.app, km, 'POST', url, {
          clientKey: randomUUID(),
          outlet: 'water',
          lines: [{ itemId: item['柠檬茶'], quantity: 1 }],
          expectedTotal: price['柠檬茶'],
          ...extra,
        });
      const current = async () => ((await api(ctx.app, km, 'GET', url)).body as RoomOrderHistory).current;
      // 2026-12-19 迁移 1033：休息大厅默认关闭点单，需显式在单间打开后才测试床位客人切换归属
      const closed = await order();
      expect(closed.status).toBe(409);
      expect(closed.body.error.code).toBe('ROOM_ORDER_CLOSED');
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/spaces/${space['H371']}/order-outlets`, { outlets: ['water'] })).status).toBe(200);
      // 还在做钟：点单挂他，这次的单数算他
      const a0 = await billLines(a.visitId);
      const first = await order();
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      const a1 = { n: a0.n + 1, amount: a0.amount + price['柠檬茶']! };
      expect(await billLines(a.visitId)).toEqual(a1);
      // 出品卡片写人在哪（试营业前排查，2026-12-31）：在吧台按手牌点的（没有桌号、没说送到哪）带上他现在的床位；房里点的写着送到哪，不带
      const atBar = async (visitId: number) => {
        const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', {
          clientKey: randomUUID(),
          visitId,
          lines: [{ itemId: item['柠檬茶'], quantity: 1, note: '' }],
          expectedTotal: price['柠檬茶'],
        });
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      };
      const spots = async (visitId: number) => {
        const b = await api<KitchenBoard>(ctx.app, ctx.owner, 'GET', '/api/kitchen');
        expect(b.status, JSON.stringify(b.body)).toBe(200);
        return b.body.items.filter((k) => k.visitId === visitId).map((k) => [k.deliverTo, k.guestAt ?? null]);
      };
      expect(await current()).toEqual({ count: 1, amount: 0 }); // 入场第一杯是赠的
      expect(await findGuestByRoom(ctx.sql, 'H371')).toEqual({ visitId: a.visitId, tagCode: a.tagCode });
      // 下钟：床位马上空出来（FT-12），他的登记单还开着（另登记、结账时才收尾）
      for (const s of await ctx.sql<{ id: number }[]>`SELECT id FROM technician_sessions WHERE visit_id = ${a.visitId}`) {
        expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/finish`)).status).toBe(200);
      }
      const [open] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM room_registrations WHERE visit_id = ${a.visitId} AND status = 'open'`;
      expect(open!.n).toBe(1);
      expect((await card('H371')).status).toBe('free');
      // 不再挂他：不带客人、点名带他都按床位没人在用拒绝，他的账不动；这次的单数不算他；餐饮「只填房号」也找不到人
      const gone = await order();
      expect(gone.status).toBe(409);
      expect(gone.body.error.code).toBe('ROOM_NOT_IN_USE');
      expect((await order({ visitId: a.visitId })).body.error.code).toBe('ROOM_NOT_IN_USE');
      expect(await billLines(a.visitId)).toEqual(a1);
      expect(await current()).toEqual({ count: 0, amount: 0 });
      expect(await findGuestByRoom(ctx.sql, 'H371')).toBeNull();
      // 下一位在这张床位上休息（休息的登记，不派钟）：点单挂他，不挂前一位
      const rest = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${space['H371']}/rest`, { clientKey: randomUUID(), tagCode: b.tagCode });
      expect(rest.status, JSON.stringify(rest.body)).toBe(200);
      const b0 = await billLines(b.visitId);
      expect((await order()).status).toBe(200);
      expect(await billLines(b.visitId)).toEqual({ n: b0.n + 1, amount: b0.amount + price['柠檬茶']! });
      expect(await billLines(a.visitId)).toEqual(a1);
      expect(await current()).toEqual({ count: 1, amount: 0 });
      expect(await findGuestByRoom(ctx.sql, 'H371')).toEqual({ visitId: b.visitId, tagCode: b.tagCode });
      // 前一位下了钟、登记还开着：不写还在床位上；在这张床位上休息的这一位写 H371，床位有自定义编号的写编号
      await atBar(a.visitId);
      await atBar(b.visitId);
      expect(await spots(a.visitId)).toEqual([
        ['房 H371', null],
        ['', null],
      ]);
      expect(await spots(b.visitId)).toEqual([
        ['房 H371', null],
        ['', 'H371'],
      ]);
      await ctx.sql`UPDATE spaces SET bed_no = 'A17' WHERE id = ${space['H371']!}`;
      expect((await spots(b.visitId)).at(-1)).toEqual(['', 'A17']);
      await ctx.sql`UPDATE spaces SET bed_no = NULL WHERE id = ${space['H371']!}`;
    });
    await step('只有「在水吧下单」的账号：能下单，断网后也能查回、确认作废（Codex 审查 90a09c7）', async () => {
      const made = await api(ctx.app, ctx.owner, 'POST', '/api/staff', {
        username: 'rwater',
        displayName: '只点水吧',
        position: 'finance.staff',
        permissionAdjust: { add: ['dining.orderWater'], remove: [] },
        password: PASSWORD,
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'rwater'`;
      const water = await login(ctx.app, 'rwater');
      const me = (await api(ctx.app, water, 'GET', '/api/auth/me')).body as { permissions: string[] };
      expect(me.permissions).toContain('dining.orderWater');
      expect(me.permissions).not.toContain('dining.order');
      expect(me.permissions).not.toContain('frontdesk.read');
      // 菜单：点单页的读不了，房态点单自己的能读，只给水吧的菜（Codex 审查 4eef781）
      expect((await api(ctx.app, water, 'GET', '/api/dining/menu')).status).toBe(403);
      const menu = await api(ctx.app, water, 'GET', '/api/room-center/order-menu');
      expect(menu.status, JSON.stringify(menu.body)).toBe(200);
      const outlets = new Set((menu.body as DiningMenu).dishes.map((d) => d.outlet));
      expect([...outlets]).toEqual(['water']);
      const key = randomUUID();
      expect((await place('H604', 'water', [{ name: '柠檬茶' }], {}, water, key)).status).toBe(200);
      expect((await api(ctx.app, water, 'GET', `/api/room-center/order-ops/water/${key}`)).body).toMatchObject({ found: true, type: 'room_order' });
      // 点单页、前台的查回与作废照旧要「餐饮点单」或前台权限
      expect((await api(ctx.app, water, 'GET', `/api/dining/ops/${key}`)).status).toBe(403);
      expect((await api(ctx.app, water, 'POST', `/api/dining/ops/${randomUUID()}/abandon`, {})).status).toBe(403);
      // 确认作废只登记房态点单这一类：同一个编号的前台挂账照样生效（Codex 安全审查 e1c3203）
      const other = randomUUID();
      const abandoned = await api(ctx.app, water, 'POST', `/api/room-center/order-ops/water/${other}/abandon`, {});
      expect(abandoned.status, JSON.stringify(abandoned.body)).toBe(200);
      expect(abandoned.body).toEqual({ found: false, abandoned: true });
      const [fence] = await ctx.sql<{ opType: string }[]>`SELECT op_type FROM op_fences WHERE key = ${other}`;
      expect(fence!.opType).toBe('room_order_water');
      const g = await enter();
      const post = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${g.visitId}/charges`, {
        clientKey: other,
        lines: [{ itemId: item['柠檬茶'], quantity: 1 }],
        expectedTotal: price['柠檬茶'],
      });
      expect(post.status, JSON.stringify(post.body)).toBe(200);
      // 别的挂账的编号：这里只答「没查到」，也不作废
      expect((await api(ctx.app, water, 'GET', `/api/room-center/order-ops/water/${other}`)).body).toEqual({ found: false, abandoned: false });
      expect((await api(ctx.app, water, 'POST', `/api/room-center/order-ops/water/${other}/abandon`, {})).body).toEqual({ found: false, abandoned: false });
      // 果吧的待确认点单：只有水吧权限的人碰不到——果吧的入口 403；从水吧的入口作废只登记水吧这一类，果吧那一单照样生效（Codex 安全审查 404eb2f）
      const fruitKey = randomUUID();
      expect((await api(ctx.app, water, 'GET', `/api/room-center/order-ops/fruit/${fruitKey}`)).status).toBe(403);
      expect((await api(ctx.app, water, 'POST', `/api/room-center/order-ops/fruit/${fruitKey}/abandon`, {})).status).toBe(403);
      expect((await api(ctx.app, water, 'POST', `/api/room-center/order-ops/water/${fruitKey}/abandon`, {})).body).toEqual({ found: false, abandoned: true });
      expect((await place('H604', 'fruit', [{ name: '果盘' }], {}, km, fruitKey)).status).toBe(200);
      // 果吧那一单已经生效：从水吧的入口查回、作废都只答「没查到」，不说生效没生效、记在谁上（Codex 审查 0995112）
      expect((await api(ctx.app, water, 'GET', `/api/room-center/order-ops/water/${fruitKey}`)).body).toEqual({ found: false, abandoned: false });
      expect((await api(ctx.app, water, 'POST', `/api/room-center/order-ops/water/${fruitKey}/abandon`, {})).body).toEqual({ found: false, abandoned: false });
      expect((await api(ctx.app, km, 'GET', `/api/room-center/order-ops/fruit/${fruitKey}`)).body).toMatchObject({ found: true, type: 'room_order' });
    });
    await step('只为点单来看房态的：看板只给精简的卡片，不给客人、手牌、技师、金额、客房房价（Codex 安全审查 e1c3203）', async () => {
      const full = await card('H601', ctx.clerk);
      expect(full.hotel?.stay?.tagCode).toBeTruthy();
      // 只有「在水吧下单」的账号（上一条建的）：只为点单来看房态
      const slim = await card('H601', await login(ctx.app, 'rwater'));
      expect(slim).toMatchObject({ code: 'H601', status: 'in_use', guests: [], hotel: null, usage: null, guestText: null, techText: null, amount: null, booking: null });
      expect(slim.orders).toEqual(full.orders);
      expect(JSON.stringify(slim)).not.toContain(full.hotel!.stay!.tagCode);
    });
    await step('权限不同的几个人同时来看：各看各的，不拿别人那份（合并读取，Codex 审查 55cf3b7）', async () => {
      const made = await api(ctx.app, ctx.owner, 'POST', '/api/staff', {
        username: 'rclean',
        displayName: '只打扫',
        position: 'finance.staff',
        permissionAdjust: { add: ['room.housekeep'], remove: [] },
        password: PASSWORD,
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'rclean'`;
      const people = [ctx.clerk, await login(ctx.app, 'rclean'), await login(ctx.app, 'rwater')];
      const look = async (who: string) => {
        const { rooms, ...rest } = (await api(ctx.app, who, 'GET', '/api/room-center')).body as RoomCenterBoard;
        return { card: rooms.find((r) => r.code === 'H601'), bookings: rest.todayBookings, alerts: rest.tagAlerts, reminders: rest.reminders, waits: rest.waits };
      };
      const alone: Awaited<ReturnType<typeof look>>[] = [];
      for (const who of people) alone.push(await look(who));
      expect(alone[1]).not.toEqual(alone[2]); // 打扫的看得到整张卡片，只点单的看不到
      const together = await Promise.all([...people, ...people, ...people].map(look));
      together.forEach((seen, i) => expect(seen).toEqual(alone[i % 3]));
    });
  });
});

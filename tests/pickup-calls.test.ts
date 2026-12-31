// 水吧功能变更需求（店主 2026-12-17）：吧台做好了进「待取餐」不直接已取（水吧、果吧都不跟「出餐即算上菜」），
// 待取餐页 F2 叫号的次数存下来（pickup_calls，带操作编号，原样重提不多记）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { pickupCallOpLabel, pickupCallUrl } from '../src/client/features/frontline/pickupCallOpsFormat';
import { api, mapItems, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem } from './desk-kit';

let ctx: TestContext;
let tagNo = 0;
const item: Record<string, number> = {};

const checkin = async () => (await checkinTag(ctx, seqTag('P', ++tagNo))).id;
const order = async (visitId: number, name: string, price: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines: [{ itemId: item[name], quantity: 1 }], expectedTotal: price });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const [k] = await ctx.sql<{ id: number; orderNo: string }[]>`
    SELECT k.id, k.order_no FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id JOIN visits v ON v.bill_id = bl.bill_id
    WHERE v.id = ${visitId} AND bl.item_id = ${item[name]!} ORDER BY k.id DESC LIMIT 1`;
  return { id: Number(k!.id), orderNo: k!.orderNo };
};
const step = (id: number, action: string) => api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/items/${id}/${action}`, {});
const statusOf = async (id: number) => (await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_items WHERE id = ${id}`)[0]!.status;
const call = (orderNo: string, clientKey: string = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', `/api/dining/pickups/${orderNo}/call`, { clientKey });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, firstCupFree: false })).status).toBe(200);
  const stations: Record<string, number> = {};
  for (const name of ['水吧', '果吧', '热菜']) {
    const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    stations[name] = st.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const [name, price, station, slot] of [
    ['柠檬茶', 3800, '水吧', 'water:手作饮料'],
    ['西瓜汁', 2800, '果吧', 'fruit:'],
    ['炒饭', 4800, '热菜', 'restaurant:餐饮'],
  ] as const) {
    item[name] = await addItem(ctx, { name, category: '饮品', price });
    await mapItems(ctx, [{ id: item[name]!, stationId: stations[station]!, slot }]);
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('做好了进待取餐：水吧、果吧不跟「出餐即算上菜」，餐厅的照旧', async ({ step: s }) => {
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { trackServed: false })).status).toBe(200);
  try {
    await s('后台开着「出餐即算上菜」：水吧、果吧做好了是「做好了」（待取餐），餐厅的直接已上', async () => {
      const v = await checkin();
      const water = await order(v, '柠檬茶', 3800);
      const fruit = await order(v, '西瓜汁', 2800);
      const dish = await order(v, '炒饭', 4800);
      for (const k of [water, fruit, dish]) expect((await step(k.id, 'done')).status).toBe(200);
      expect(await statusOf(water.id)).toBe('done');
      expect(await statusOf(fruit.id)).toBe('done');
      expect(await statusOf(dish.id)).toBe('served');
      // 点菜单上水吧、果吧是「已出餐」（还没取），餐厅的是已上
      const r = (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/receipt?visit=${v}`)).body as { orders: { lines: { name: string; state: string }[] }[] };
      const state = Object.fromEntries(r.orders.flatMap((o) => o.lines).map((l) => [l.name, l.state]));
      expect(state).toEqual({ 柠檬茶: 'done', 西瓜汁: 'done', 炒饭: 'served' });
      // 叫号屏上是「请取餐」，按已取餐才算取走
      const no = Number((await ctx.sql<{ pickupNo: number }[]>`SELECT pickup_no FROM pickup_tickets WHERE order_no = ${water.orderNo}`)[0]!.pickupNo);
      expect(((await api(ctx.app, ctx.clerk, 'GET', '/api/dining/pickups')).body as { ready: number[] }).ready).toContain(no);
      for (const k of [water, fruit]) expect((await step(k.id, 'serve')).status).toBe(200);
      expect(await statusOf(water.id)).toBe('served');
      expect(await statusOf(fruit.id)).toBe('served');
    });
  } finally {
    await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { trackServed: true });
  }
});

test('叫号次数存下来（pickup_calls）', async ({ step: s }) => {
  const v = await checkin();
  const w = await order(v, '柠檬茶', 3800);

  await s('还没做好的不能叫号', async () => {
    const r = await call(w.orderNo);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PICKUP_NOT_READY');
  });

  expect((await step(w.id, 'done')).status).toBe(200);
  const first = randomUUID();
  await s('做好了叫一次记一次；原样重提拿回原来的次数、不多记；看板每一杯带叫了几次', async () => {
    const a = await call(w.orderNo, first);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body).toMatchObject({ calls: 1 });
    expect((await call(w.orderNo)).body).toMatchObject({ calls: 2 });
    const again = await call(w.orderNo, first);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ calls: 1 });
    const kb = (await api(ctx.app, ctx.clerk, 'GET', '/api/kitchen')).body as { items: { id: number; pickupCalls: number }[] };
    expect(kb.items.find((k) => k.id === w.id)!.pickupCalls).toBe(2);
  });

  await s('同时叫两次：都记上，次数不重复', async () => {
    const rs = await Promise.all([call(w.orderNo), call(w.orderNo)]);
    expect(rs.map((r) => r.status)).toEqual([200, 200]);
    expect(rs.map((r) => r.body.calls as number).sort()).toEqual([3, 4]);
  });

  await s('同一个编号用在别的单上拒绝；没有取餐号的单（餐厅的）不叫号', async () => {
    const other = await order(await checkin(), '柠檬茶', 3800);
    expect((await step(other.id, 'done')).status).toBe(200);
    const r = await call(other.orderNo, first);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    const dish = await order(v, '炒饭', 4800);
    expect((await call(dish.orderNo)).status).toBe(404);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/dining/pickups/${w.orderNo}/call`, { clientKey: 'abc' })).status).toBe(400);
  });

  await s('取走了的不再叫；叫号记录只追加', async () => {
    expect((await step(w.id, 'serve')).status).toBe(200);
    expect((await call(w.orderNo)).body.error.code).toBe('PICKUP_NOT_READY');
    await expect(ctx.sql`UPDATE pickup_calls SET staff_id = staff_id WHERE client_key = ${first}`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM pickup_calls WHERE client_key = ${first}`).rejects.toThrow();
  });
});

// 试营业前排查（2026-12-31，bar-1）：取餐号只管水吧的饮品。原来按整单的出品单算——果吧、餐厅菜没做好，饮品做好了也叫不了号、叫号屏一直「制作中」；
// 厨房屏停用时餐厅菜出单就算已出餐，饮品取走了叫号屏还一直「请取餐」
test('一单里混着果吧、餐厅菜：叫号屏、客人扫码、叫号只看水吧的', async ({ step: s }) => {
  /** 一次下单几样：同一张出品单号、同一个取餐号 */
  const mixed = async (visitId: number, names: readonly string[]) => {
    const price: Record<string, number> = { 柠檬茶: 3800, 西瓜汁: 2800, 炒饭: 4800 };
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId,
      lines: names.map((n) => ({ itemId: item[n], quantity: 1 })),
      expectedTotal: names.reduce((sum, n) => sum + price[n]!, 0),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [t] = await ctx.sql<{ pickupNo: number; token: string; orderNo: string }[]>`
      SELECT pickup_no, token, order_no FROM pickup_tickets WHERE visit_id = ${visitId} ORDER BY id DESC LIMIT 1`;
    const rows = await ctx.sql<{ id: number; name: string }[]>`
      SELECT k.id, bl.name FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id WHERE k.order_no = ${t!.orderNo}`;
    expect(rows.map((k) => k.name).sort()).toEqual([...names].sort());
    return { no: Number(t!.pickupNo), token: t!.token, orderNo: t!.orderNo, id: Object.fromEntries(rows.map((k) => [k.name, Number(k.id)])) };
  };
  const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/pickups')).body as { making: number[]; ready: number[] };
  const scan = async (token: string) =>
    (await ctx.app.inject({ method: 'GET', url: `/api/public/pickup/${token}` })).json() as { state: string; ahead: number; items: { name: string; status: string }[] };

  await s('水吧 + 果吧：饮品做好了就是「请取餐」，能叫号；客人扫码只列饮品；前面还有几单不算只剩果吧的', async () => {
    const a = await mixed(await checkin(), ['柠檬茶', '西瓜汁']);
    const b = await mixed(await checkin(), ['柠檬茶']);
    expect((await board()).making).toEqual(expect.arrayContaining([a.no, b.no]));
    const before = await scan(b.token);
    expect(before.state).toBe('making');
    expect((await call(a.orderNo)).body.error.code).toBe('PICKUP_NOT_READY');

    expect((await step(a.id['柠檬茶']!, 'done')).status).toBe(200);
    const now = await board();
    expect(now.ready).toContain(a.no);
    expect(now.making).not.toContain(a.no);
    expect(await scan(a.token)).toMatchObject({ state: 'ready', ahead: 0, items: [{ name: '柠檬茶', status: 'done' }] });
    expect((await scan(b.token)).ahead).toBe(before.ahead - 1);
    const called = await call(a.orderNo);
    expect(called.status, JSON.stringify(called.body)).toBe(200);
    expect(called.body).toMatchObject({ calls: 1, pickupNo: a.no });

    // 客人取走了饮品，果吧还在做：屏上不再列、不能再叫
    expect((await step(a.id['柠檬茶']!, 'serve')).status).toBe(200);
    const after = await board();
    expect([...after.making, ...after.ready]).not.toContain(a.no);
    expect((await scan(a.token)).state).toBe('served');
    expect((await call(a.orderNo)).body.error.code).toBe('PICKUP_NOT_READY');
    expect(await statusOf(a.id['西瓜汁']!)).toBe('queued');
  });

  await s('果吧先做好、饮品还没做：还是「制作中」，不能叫号', async () => {
    const m = await mixed(await checkin(), ['柠檬茶', '西瓜汁']);
    expect((await step(m.id['西瓜汁']!, 'done')).status).toBe(200);
    expect((await board()).making).toContain(m.no);
    expect((await scan(m.token)).state).toBe('making');
    expect((await call(m.orderNo)).body.error.code).toBe('PICKUP_NOT_READY');
  });

  await s('餐厅菜：厨房屏开着、菜还没做不耽误叫号；厨房屏停用、菜出单就算已出餐，饮品取走了屏上不留着', async () => {
    const rules = (kitchenScreen: boolean) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { kitchenScreen });
    const was = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.rules.kitchenScreen as boolean;
    try {
      for (const screen of [true, false]) {
        expect((await rules(screen)).status).toBe(200);
        const m = await mixed(await checkin(), ['柠檬茶', '炒饭']);
        expect(await statusOf(m.id['炒饭']!)).toBe(screen ? 'queued' : 'done');
        expect((await board()).making, `厨房屏${screen ? '开着' : '停用'}`).toContain(m.no);
        expect((await step(m.id['柠檬茶']!, 'done')).status).toBe(200);
        expect((await board()).ready).toContain(m.no);
        expect((await call(m.orderNo)).status).toBe(200);
        expect((await step(m.id['柠檬茶']!, 'serve')).status).toBe(200);
        const after = await board();
        expect([...after.making, ...after.ready], `厨房屏${screen ? '开着' : '停用'}，取走以后`).not.toContain(m.no);
        expect((await scan(m.token)).state).toBe('served');
      }
    } finally {
      await rules(was);
    }
  });

  await s('饮品退了、只剩果吧：屏上不列，扫码是「已退」；下单以后后台把饮品改到别的出品口：照整单算，号不凭空没了', async () => {
    const m = await mixed(await checkin(), ['柠檬茶', '西瓜汁']);
    const [line] = await ctx.sql<{ billLineId: number }[]>`SELECT bill_line_id FROM kitchen_items WHERE id = ${m.id['柠檬茶']!}`;
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${line!.billLineId}/void`, { reason: '客人不要了' })).status).toBe(200);
    const b = await board();
    expect([...b.making, ...b.ready]).not.toContain(m.no);
    expect((await scan(m.token)).state).toBe('cancelled');

    const moved = await mixed(await checkin(), ['柠檬茶']);
    await ctx.sql`UPDATE service_items SET dining_outlet = 'restaurant', dining_group = '餐饮' WHERE id = ${item['柠檬茶']!}`;
    try {
      expect((await board()).making).toContain(moved.no);
      expect(await scan(moved.token)).toMatchObject({ state: 'making', items: [{ name: '柠檬茶' }] });
    } finally {
      await ctx.sql`UPDATE service_items SET dining_outlet = 'water', dining_group = '手作饮料' WHERE id = ${item['柠檬茶']!}`;
    }
  });
});

test('叫号本机待重提记录只认叫号请求的封闭格式', () => {
  const key = randomUUID();
  const url = pickupCallUrl('CD20261217-0001');
  expect(url).toBe('/api/dining/pickups/CD20261217-0001/call');
  expect(pickupCallOpLabel({ key, method: 'POST', url, body: { clientKey: key } })).toBe('叫号');
  expect(pickupCallOpLabel({ key, method: 'PUT', url, body: { clientKey: key } })).toBeNull();
  expect(pickupCallOpLabel({ key, method: 'POST', url, body: { clientKey: randomUUID() } })).toBeNull();
  expect(pickupCallOpLabel({ key, method: 'POST', url, body: { clientKey: key, extra: 1 } })).toBeNull();
  expect(pickupCallOpLabel({ key, method: 'POST', url: '/api/dining/items/1/rush', body: { clientKey: key } })).toBeNull();
  expect(pickupCallOpLabel({ key: 'abc', method: 'POST', url, body: { clientKey: 'abc' } })).toBeNull();
});

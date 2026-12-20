// 水吧功能变更需求（店主 2026-12-17）：吧台做好了进「待取餐」不直接已取（水吧、果吧都不跟「出餐即算上菜」），
// 待取餐页 F2 叫号的次数存下来（pickup_calls，带操作编号，原样重提不多记）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { pickupCallOpLabel, pickupCallUrl } from '../src/client/features/frontline/pickupCallOpsFormat';
import { api, mapItems, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;
const item: Record<string, number> = {};

const checkin = async () => {
  tagNo += 1;
  const tagCode = `P${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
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
    const c = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category: '饮品', price });
    item[name] = c.body.items.find((i: { name: string }) => i.name === name).id;
    await mapItems(ctx, [{ id: item[name]!, stationId: stations[station]!, slot }]);
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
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

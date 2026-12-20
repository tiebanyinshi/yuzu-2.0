// 店主 2026-12-20：收银台保留两个入口——「下单」照常出单，「补单」不出单；钟房和餐饮逻辑一致（取代 12-16 的「一律只记账」）。
//   · 下单（不带 noKitchen）：菜进出品口（出品单待做），选了技师的按摩进钟房等上钟；没选技师的照「挂账必须选技师」——
//     要求选的拒绝，不要求的进钟房「待派钟」；
//   · 补单（带 noKitchen）：菜记成已上、不出单，选了技师的按摩记成已做完、不进钟房；没选技师的（techNone）只记账、不进待派钟。
// 收银台页面「下单」不带 noKitchen、「补单」带，这里核对服务端两种请求的结果两边对得上。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DishRow, DishesBoard } from '../src/shared/dishes';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot: number; // 足疗：60 分钟、一档 128，要技师
let dish: number; // 虾饺：热菜档口，38
let tech11: number; // 上了牌
let tagNo = 0;

const enter = async () => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `S${String(tagNo).padStart(3, '0')}`, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const post = (visitId: number, body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), customLines: [], ...body });
const kitchenOf = async (visitId: number) => (await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_items WHERE visit_id = ${visitId} ORDER BY id`).map((r) => r.status);
const sessionsOf = async (visitId: number) =>
  (await ctx.sql<{ technicianId: number; status: string }[]>`SELECT technician_id, status FROM technician_sessions WHERE visit_id = ${visitId} ORDER BY id`).map((r) => ({
    technicianId: Number(r.technicianId),
    status: r.status,
  }));
const clockBoard = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { pending: { visitId: number }[]; sessions: { visitId: number }[] };
const onBoard = async (visitId: number) => {
  const b = await clockBoard();
  return { sessions: b.sessions.filter((x) => x.visitId === visitId).length, pending: b.pending.filter((x) => x.visitId === visitId).length };
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 60, technicianRequired: true, price: 12800 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  foot = (r.body.items.find((i: { name: string }) => i.name === '足疗') as { id: number }).id;
  const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '11', name: '技师11', gender: 'female', grade: 'professional' });
  expect(t.status, JSON.stringify(t.body)).toBe(200);
  tech11 = (t.body.technicians as { id: number; techNo: string }[]).find((x) => x.techNo === '11')!.id;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true, requireTechnician: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech11}/state`, { action: 'sign_in' })).status).toBe(200);

  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '热菜' });
  expect(st.status, JSON.stringify(st.body)).toBe(200);
  const stationId = (st.body.stations as { id: number; name: string }[]).find((x) => x.name === '热菜')!.id;
  const made = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), category: '餐饮', name: '虾饺', slot: 'restaurant:餐饮', stationId, prices: { standard: 3800 } });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  dish = (((await api(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body as DishesBoard).dishes.find((x) => x.name === '虾饺') as DishRow).id;
});
afterAll(async () => ctx.close());

test('收银台下单与补单：餐饮一边', async ({ step }) => {
  await step('下单：菜进出品口，出品单待做', async () => {
    const v = await enter();
    const r = await post(v, { lines: [{ itemId: dish, quantity: 1 }], expectedTotal: 3800 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await kitchenOf(v)).toEqual(['queued']);
  });

  await step('补单：同一道菜记成已上，不出单', async () => {
    const v = await enter();
    const r = await post(v, { lines: [{ itemId: dish, quantity: 1 }], expectedTotal: 3800, noKitchen: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await kitchenOf(v)).toEqual(['served']);
  });
});

test('收银台下单与补单：钟房一边', async ({ step }) => {
  await step('下单选了技师：钟单进钟房等上钟', async () => {
    const v = await enter();
    const r = await post(v, { lines: [{ itemId: foot, quantity: 1, technicianId: tech11, callType: 'designated' }], expectedTotal: 12800 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await sessionsOf(v)).toEqual([{ technicianId: tech11, status: 'waiting' }]);
    expect(await onBoard(v)).toEqual({ sessions: 1, pending: 0 });
  });

  await step('补单选了技师：钟单记成已做完，不进钟房', async () => {
    const v = await enter();
    const r = await post(v, { lines: [{ itemId: foot, quantity: 1, technicianId: tech11, callType: 'designated' }], expectedTotal: 12800, noKitchen: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await sessionsOf(v)).toEqual([{ technicianId: tech11, status: 'done' }]);
    expect(await onBoard(v)).toEqual({ sessions: 0, pending: 0 });
  });

  await step('下单没选技师、后台要求挂账必须选技师：拒绝，不留明细', async () => {
    const v = await enter();
    const r = await post(v, { lines: [{ itemId: foot, quantity: 1 }], expectedTotal: 12800 });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('TECHNICIAN_REQUIRED');
    expect(await onBoard(v)).toEqual({ sessions: 0, pending: 0 });
  });

  await step('补单没选技师：只记账，不进待派钟', async () => {
    const v = await enter();
    const r = await post(v, { lines: [{ itemId: foot, quantity: 1 }], expectedTotal: 12800, noKitchen: true, techNone: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await sessionsOf(v)).toEqual([]);
    expect(await onBoard(v)).toEqual({ sessions: 0, pending: 0 });
  });

  await step('下单没选技师、后台不要求选：进钟房待派钟', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true, requireTechnician: false })).status).toBe(200);
    const v = await enter();
    const r = await post(v, { lines: [{ itemId: foot, quantity: 1 }], expectedTotal: 12800 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await sessionsOf(v)).toEqual([]);
    expect(await onBoard(v)).toEqual({ sessions: 0, pending: 1 });
  });
});

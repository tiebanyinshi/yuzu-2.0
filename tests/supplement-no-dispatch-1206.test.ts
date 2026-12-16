// 1206-01（店主 2026-12-06《1206 需求》第 1 条）：收银台补单挂上的要技师的项目、没选技师的只记账、不派钟——
// 不进钟房「待派钟」、钟房不能补派；选了技师的照旧建钟单（带 noKitchen 的补单记成已下钟，见 tests/cashier-supplement-done-1216.test.ts）；
// 只有补单接口认 techNone（升级前在途的 techLater 店主 2026-12-16 起同样按 techNone 记）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot: number; // 足疗：一档 128，要技师
let towel: number; // 搓澡巾：不要技师
let tech11: number;
let tagNo = 0;

type Pending = { lineId: number; visitId: number };
const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { pending: Pending[]; sessions: { visitId: number; techNo: string }[] };
const enter = async () => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `N${String(tagNo).padStart(3, '0')}`, zone: 'female' }] });
  expect(r.status).toBe(201);
  return r.body.visits[0].id as number;
};
const post = (visitId: number, body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), ...body });
const linesOf = (visitId: number) =>
  ctx.sql<{ id: number; itemId: number; noDispatch: boolean; technicianId: number | null; sessionId: number | null; source: string }[]>`
    SELECT l.id, l.item_id, l.no_dispatch, l.technician_id, l.session_id, l.source
    FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${visitId} ORDER BY l.id`;

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'N', from: 1, to: 20, width: 3, zone: 'female' })).status).toBe(200);
  const add = async (body: Record<string, unknown>) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', body);
    expect(r.status).toBe(200);
    return (r.body.items.find((i: { name: string }) => i.name === body.name) as { id: number }).id;
  };
  foot = await add({ name: '足疗', category: '足疗', price: 12800, technicianRequired: true });
  towel = await add({ name: '搓澡巾', category: '小商品', price: 500 });
  const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '11', name: '技师11', gender: 'female', grade: 'professional' });
  expect(t.status).toBe(200);
  tech11 = t.body.technicians.find((x: { techNo: string }) => x.techNo === '11').id;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true, requireTechnician: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech11}/state`, { action: 'sign_in' })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('1206-01 收银台补单：没选技师的技师项目只记账、不派钟', async ({ step }) => {
  await step('带 techNone：挂得上、记 no_dispatch，不进「待派钟」，钟房不能补派；不要技师的那一行不标', async () => {
    const v = await enter();
    // 后台要求必须选技师：不带 techNone 照旧拒绝
    const missing = await post(v, { lines: [{ itemId: foot, quantity: 1 }], expectedTotal: 12800 });
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe('TECHNICIAN_REQUIRED');

    const r = await post(v, {
      lines: [
        { itemId: foot, quantity: 1 },
        { itemId: towel, quantity: 1 },
      ],
      expectedTotal: 13300,
      techNone: true,
      noKitchen: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const lines = await linesOf(v);
    expect(lines.map((l) => ({ itemId: Number(l.itemId), noDispatch: l.noDispatch, technicianId: l.technicianId, sessionId: l.sessionId, source: l.source }))).toEqual([
      { itemId: foot, noDispatch: true, technicianId: null, sessionId: null, source: 'therapist' },
      { itemId: towel, noDispatch: false, technicianId: null, sessionId: null, source: 'bath' },
    ]);
    expect((await board()).pending.filter((p) => p.visitId === v)).toEqual([]);

    const assigned = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/lines/${lines[0]!.id}/assign`, { clientKey: randomUUID(), startNow: true, technicianId: tech11, callType: 'rotation' });
    expect(assigned.status).toBe(409);
    expect(assigned.body.error.code).toBe('LINE_NO_DISPATCH');
    expect((await linesOf(v))[0]).toMatchObject({ technicianId: null, sessionId: null });
  });
  await step('同一单里选了技师的照旧建钟单、不标；没选的那一行才标', async () => {
    const v = await enter();
    const r = await post(v, {
      lines: [
        { itemId: foot, quantity: 1, technicianId: tech11, callType: 'designated' },
        { itemId: foot, quantity: 1 },
      ],
      expectedTotal: 25600,
      techNone: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const lines = await linesOf(v);
    expect(lines).toHaveLength(2);
    const withTech = lines.find((l) => l.technicianId !== null)!;
    const without = lines.find((l) => l.technicianId === null)!;
    expect(withTech.noDispatch).toBe(false);
    expect(withTech.sessionId).not.toBeNull();
    expect(without.noDispatch).toBe(true);
    const b = await board();
    expect(b.sessions.filter((s) => s.visitId === v).map((s) => s.techNo)).toEqual(['11']);
    expect(b.pending.filter((p) => p.visitId === v)).toEqual([]);
  });
  await step('升级前在途的 techLater 请求：店主 2026-12-16 起按 techNone 记成只记账、不派钟，原样重提拿回第一次的结果；别的入口带 techNone、techLater 一律拒绝', async () => {
    const v = await enter();
    const body = { clientKey: randomUUID(), customLines: [], lines: [{ itemId: foot, quantity: 1 }], expectedTotal: 12800, techLater: true };
    const later = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/charges`, body);
    expect(later.status, JSON.stringify(later.body)).toBe(200);
    const [line, ...rest] = await linesOf(v);
    expect(rest).toEqual([]);
    expect(line!.noDispatch).toBe(true);
    expect((await board()).pending.filter((p) => p.visitId === v)).toEqual([]);
    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/charges`, body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await linesOf(v)).toHaveLength(1);

    const { postCharges } = await import('../src/server/modules/frontdesk/bills');
    await expect(
      postCharges(
        { sql: ctx.sql, config: ctx.config } as never,
        v,
        { clientKey: randomUUID(), lines: [{ itemId: foot, quantity: 1 }], customLines: [], expectedTotal: 12800, techNone: true },
        { actor: { id: ctx.clerkId } } as never,
        {},
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      postCharges(
        { sql: ctx.sql, config: ctx.config } as never,
        v,
        { clientKey: randomUUID(), lines: [{ itemId: foot, quantity: 1 }], customLines: [], expectedTotal: 12800, techLater: true },
        { actor: { id: ctx.clerkId } } as never,
        {},
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});

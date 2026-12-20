// 店主 2026-12-16（主线会话）：收银台一律只记账、不出厨房单，按摩项目也是——「买角」去掉、并进补单台。
//   · 补单（noKitchen）选了技师的技师项目：钟单直接记成已下钟，不进钟房、不动排位、不看此刻上没上牌与轮钟排位；
//     上钟时刻按挂账这一刻倒推计划时长（实际分钟 = 计划分钟，按分钟的提成照计划算）；同时开着补录纸质单的照纸质单的时刻；
//   · 补单的菜不看售卖时段（不在时段里的照样补，出品单一建就是已上菜）；不是补单的照旧拒绝；
//   · 不带 noKitchen 的前台挂账照旧：选了技师的建待上钟的钟单、轮钟按排位核对；
//   · 补单选技师（记成已做完、算提成）要有钟房派钟的权限：只有「前台操作」的部门员工（餐饮部负责人）被拒、不留钟单，
//     不选技师只记账照旧能挂（Codex 安全审查 ce09ae4 的 P1）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { minuteOfDay } from '../src/shared/business-date';
import type { DishRow, DishesBoard } from '../src/shared/dishes';
import type { VisitDetail } from '../src/shared/frontdesk';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let foot: number; // 足疗：60 分钟、一档 128，要技师
let tech11: number; // 上了牌
let tech12: number; // 没上牌
let tagNo = 0;

const enter = async () => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `S${String(tagNo).padStart(3, '0')}`, zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};
const post = (who: string, visitId: number, body: Record<string, unknown>) =>
  api(ctx.app, who, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), customLines: [], ...body });
/** 这位客人的钟单（时刻换成毫秒，库里的时间戳按字符串取回） */
const sessionsOf = async (visitId: number) =>
  (
    await ctx.sql<{ technicianId: number; status: string; minutes: number; startedAt: string; endedAt: string; postedAt: string }[]>`
      SELECT s.technician_id, s.status, s.minutes, s.started_at, s.ended_at, l.posted_at
      FROM technician_sessions s JOIN bill_lines l ON l.session_id = s.id WHERE s.visit_id = ${visitId} ORDER BY s.id`
  ).map((r) => ({
    technicianId: Number(r.technicianId),
    status: r.status,
    minutes: r.minutes,
    startedAt: new Date(r.startedAt).getTime(),
    endedAt: new Date(r.endedAt).getTime(),
    postedAt: new Date(r.postedAt).getTime(),
  }));
const queueKeys = async () =>
  new Map(
    (await ctx.sql<{ technicianId: number; state: string; queueKey: string }[]>`SELECT technician_id, state, queue_key FROM technician_status`).map((r) => [
      Number(r.technicianId),
      `${r.state}@${new Date(r.queueKey).getTime()}`,
    ]),
  );
const clockBoard = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { pending: { visitId: number }[]; sessions: { visitId: number }[] };

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '足疗', category: '足疗', durationMinutes: 60, technicianRequired: true, price: 12800 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  foot = (r.body.items.find((i: { name: string }) => i.name === '足疗') as { id: number }).id;
  const addTech = async (techNo: string) => {
    const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo, name: `技师${techNo}`, gender: 'female', grade: 'professional' });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    return (t.body.technicians as { id: number; techNo: string }[]).find((x) => x.techNo === techNo)!.id;
  };
  tech11 = await addTech('11');
  tech12 = await addTech('12');
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true, requireTechnician: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech11}/state`, { action: 'sign_in' })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('收银台补单的按摩：选了技师的记成已做完', async ({ step }) => {
  await step('不是补单照旧：没上牌的技师不能按轮钟派', async () => {
    const v = await enter();
    const r = await post(ctx.clerk, v, { lines: [{ itemId: foot, quantity: 1, technicianId: tech12, callType: 'rotation' }], expectedTotal: 12800 });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('TECHNICIAN_OFF');
  });

  await step('补单：钟单直接已下钟、实际分钟 = 计划分钟，不进钟房、不动排位；原样重提只记一笔', async () => {
    const v = await enter();
    const before = await queueKeys();
    const body = { clientKey: randomUUID(), customLines: [], lines: [{ itemId: foot, quantity: 1, technicianId: tech12, callType: 'rotation' }], expectedTotal: 12800, noKitchen: true };
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/charges`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [s, ...rest] = await sessionsOf(v);
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ technicianId: tech12, status: 'done', minutes: 60 });
    expect(s!.endedAt).toBe(s!.postedAt);
    expect(s!.endedAt - s!.startedAt).toBe(60 * 60_000);
    const b = await clockBoard();
    expect(b.sessions.filter((x) => x.visitId === v)).toEqual([]);
    expect(b.pending.filter((x) => x.visitId === v)).toEqual([]);
    // 排位与上牌都没动：11 号还在原位，12 号照旧没上牌
    expect(await queueKeys()).toEqual(before);
    const [event] = await ctx.sql<{ detail: Record<string, unknown> }[]>`
      SELECT detail FROM technician_events WHERE technician_id = ${tech12} AND kind = 'dispatch' ORDER BY id DESC LIMIT 1`;
    expect(event!.detail).toMatchObject({ supplement: true });
    expect(event!.detail).not.toHaveProperty('backfill');

    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/charges`, body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await sessionsOf(v)).toHaveLength(1);
  });

  await step('同时开着补录纸质单：照纸质单上的时刻上钟（补录的老做法），不按此刻倒推', async () => {
    const v = await enter();
    const paperAt = new Date(Date.now() + 1000);
    const r = await post(ctx.owner, v, {
      lines: [{ itemId: foot, quantity: 1, technicianId: tech11, callType: 'designated' }],
      expectedTotal: 12800,
      noKitchen: true,
      backfill: { slipNo: 'P1216', at: paperAt.toISOString() },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [s] = await sessionsOf(v);
    expect(s).toMatchObject({ technicianId: tech11, status: 'done' });
    expect(s!.startedAt).toBe(paperAt.getTime());
  });

  await step('没有钟房派钟权限的（餐饮部负责人只有前台操作）：补单选技师被拒、不留钟单；不选技师只记账照旧能挂', async () => {
    const hired = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'sup_dining_lead', displayName: '餐饮负责人', position: 'dining.lead', password: PASSWORD });
    expect(hired.status, JSON.stringify(hired.body)).toBe(201);
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'sup_dining_lead'`;
    const diningLead = await login(ctx.app, 'sup_dining_lead');
    const v = await enter();
    const refused = await post(diningLead, v, { lines: [{ itemId: foot, quantity: 1, technicianId: tech12, callType: 'designated' }], expectedTotal: 12800, noKitchen: true });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(await sessionsOf(v)).toEqual([]);
    const billLines = async () => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v}`)).body.lines.length;
    expect(await billLines()).toBe(0);

    const chargeOnly = await post(diningLead, v, { lines: [{ itemId: foot, quantity: 1 }], expectedTotal: 12800, noKitchen: true, techNone: true });
    expect(chargeOnly.status, JSON.stringify(chargeOnly.body)).toBe(200);
    expect(await billLines()).toBe(1);
    expect(await sessionsOf(v)).toEqual([]);
  });
});

test('收银台补单的菜：不看售卖时段', async ({ step }) => {
  await step('不在售卖时段的菜：补单照样挂上、出品单直接已上菜；不是补单的照旧拒绝', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
    const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '热菜' });
    expect(st.status, JSON.stringify(st.body)).toBe(200);
    const stationId = (st.body.stations as { id: number; name: string }[]).find((x) => x.name === '热菜')!.id;
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      category: '餐饮',
      name: '早茶虾饺',
      slot: 'restaurant:餐饮',
      stationId,
      prices: { standard: 3800 },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const d = ((await api(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body as DishesBoard).dishes.find((x) => x.name === '早茶虾饺') as DishRow;
    // 售卖时段放在两个小时以后，不包住现在
    const now = minuteOfDay(new Date(), ctx.config.timezone);
    const later = { start: (now + 120) % 1440, end: (now + 240) % 1440 };
    const saved = await api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${d.id}`, {
      clientKey: randomUUID(),
      rev: d.rev,
      name: d.name,
      category: d.category,
      slot: 'restaurant:餐饮',
      stationId: d.stationId,
      imageId: d.imageId,
      methods: d.methods,
      addons: [],
      combo: [],
      saleWindows: [later],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const v = await enter();
    const refused = await post(ctx.clerk, v, { lines: [{ itemId: d.id, quantity: 1 }], expectedTotal: 3800 });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('DISH_NOT_ON_SALE');

    const ok = await post(ctx.clerk, v, { lines: [{ itemId: d.id, quantity: 1 }], expectedTotal: 3800, noKitchen: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const items = await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_items WHERE visit_id = ${v}`;
    expect(items.map((i) => i.status)).toEqual(['served']);
  });
});

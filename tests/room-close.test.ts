// 餐厅第 4 批（docs/DINING_BUFFET_ROOM.md 第 5.3 节）· 包房结单：在转挂账上补齐——只有包房能结单、没上的菜先上或退掉（ZB14）、
// 结单后包房待清台、不能加菜但退菜照常（ZB4、ZB29）、撤销结单（要原因、包房开给下一拨客人后不能撤，ZB30）、
// 收银台结账不把下一拨客人的包房标回待清台、结单的单不走返台补低消。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let boss: string;
let pad: string;
const item: Record<string, number> = {};
const table: Record<string, number> = {};

type Parked = { id: number; tableId: number; tableName: string; parkKind: 'park' | 'close'; reason: string };

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const open = async (tableId: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 4 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.id as number;
};
const order = (sessionId: number, lines: { itemId: number; quantity: number }[], expectedTotal: number) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal });
const detail = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/sessions/${id}`)).body;
const close = (sessionId: number, key = randomUUID(), cookie = ctx.clerk) => api(ctx.app, cookie, 'POST', `/api/dining/tables/sessions/${sessionId}/room-close`, { clientKey: key });
const reopen = (sessionId: number, reason: string, key = randomUUID(), cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', `/api/dining/tables/sessions/${sessionId}/room-reopen`, { clientKey: key, reason });
const parkedList = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables/parked')).body.parked as Parked[];
const tableState = async (id: number) => (await ctx.sql<{ state: string }[]>`SELECT state FROM dining_tables WHERE id = ${id}`)[0]!.state;
const serveAll = async (sessionId: number) => {
  for (const k of await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_items WHERE table_session_id = ${sessionId} AND status IN ('queued', 'cooking', 'done') ORDER BY id`) {
    for (const action of ['start', 'done', 'serve']) {
      const r = await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${k.id}/${action}`, {});
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
  }
};
const history = async (tableId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/${tableId}/history`)).body.entries as { kind: string; text: string; operatorName: string }[];
const checkout = async (sessionId: number) => {
  const pv = (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/checkout-preview?ids=${sessionId}`)).body;
  const total = pv.totalAmount as number;
  return api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/checkout', {
    clientKey: randomUUID(),
    sessionIds: [sessionId],
    expectedTotal: total,
    payments: total ? [{ method: 'cash', amount: total }] : [],
  });
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'boss', displayName: '店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  boss = await login(ctx.app, 'boss');
  await createStaff(ctx.sql, { username: 'pad1', displayName: '包房平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'pad1');
  const rules = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: true });
  expect(rules.status, JSON.stringify(rules.body)).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' });
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  for (const [name, price] of [
    ['小炒肉', 5800],
    ['清蒸鱼', 8800],
  ] as const) {
    const c = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category: '热菜', price });
    item[name] = c.body.items.find((i: { name: string }) => i.name === name).id;
  }
  const set = await api(ctx.app, boss, 'PUT', '/api/admin/dining/items', {
    items: [
      { id: item['小炒肉'], stationId, slot: 'restaurant:餐饮' },
      { id: item['清蒸鱼'], stationId, slot: 'restaurant:餐饮' },
    ],
  });
  expect(set.status, JSON.stringify(set.body)).toBe(200);
  // 低消 ¥500：结单时还没到，到收银台结账时补足（ZB14）
  const rt = await api(ctx.app, boss, 'POST', '/api/admin/dining/room-types', { name: '中房', chargeMode: 'min_spend', minSpend: 50000 });
  expect(rt.status, JSON.stringify(rt.body)).toBe(200);
  const roomTypeId = rt.body.roomTypes.find((r: { name: string }) => r.name === '中房').id;
  for (const name of ['V1', 'V2', 'V3', 'V4', 'A1']) {
    const t = await api(ctx.app, boss, 'POST', '/api/admin/dining/tables', { name, area: name === 'A1' ? '大厅' : '包间', seats: 8 });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    table[name] = t.body.tables.find((x: { name: string }) => x.name === name).id;
    if (name !== 'A1') {
      const r = await api(ctx.app, boss, 'PUT', `/api/admin/dining/tables/${table[name]}`, { name, area: '包间', seats: 8, roomTypeId });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
  }
});
afterAll(async () => ctx.close());

describe('包房结单', () => {
  it('只有包房能结单：散台照旧转挂账；看板带上房型，页面据此把「转挂账」换成「结单」', async () => {
    const a1 = await open(table.A1!);
    expect((await order(a1, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800)).status).toBe(200);
    await serveAll(a1);
    expect(code(await close(a1))).toBe('NOT_ROOM_TABLE');
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body.tables as { name: string; roomTypeId: number | null }[];
    expect(board.find((t) => t.name === 'V1')!.roomTypeId).toEqual(expect.any(Number));
    expect(board.find((t) => t.name === 'A1')!.roomTypeId).toBeNull();
    // 散台转挂账照旧：标的是 park
    const p = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${a1}/park`, { reason: '签单，月结' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect((await parkedList()).find((x) => x.id === a1)).toMatchObject({ parkKind: 'park', reason: '签单，月结' });
  });

  it('还有没上的菜不能结单（列出来）；上齐了结单：包房待清台、挂账中标结单、不能加菜，同一编号重提返回第一次的', async () => {
    const v1 = await open(table.V1!);
    expect(
      (
        await order(
          v1,
          [
            { itemId: item['小炒肉']!, quantity: 1 },
            { itemId: item['清蒸鱼']!, quantity: 2 },
          ],
          5800 + 17600,
        )
      ).status,
    ).toBe(200);
    // 拦的缺陷：没上的菜也能结单——包房清台以后菜还在厨房屏上，出餐时挂到下一拨客人的同一个包房
    const r = await close(v1);
    expect(code(r)).toBe('ROOM_UNSERVED');
    expect(r.body.error.details.dishes.map((d: { name: string; quantity: number }) => `${d.name}×${d.quantity}`)).toEqual(['小炒肉×1', '清蒸鱼×2']);
    expect((await detail(v1)).parkedAt ?? null).toBeNull();
    expect(await tableState(table.V1!)).toBe('available');

    await serveAll(v1);
    // 只有能点单的员工（点单 + 前台挂账）能结单：平板账号不行
    expect((await close(v1, randomUUID(), pad)).status).toBe(403);
    const key = randomUUID();
    const ok = await close(v1, key);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ kind: 'room_close', tableId: table.V1, replayed: false });
    expect((await close(v1, key)).body).toMatchObject({ eventId: ok.body.eventId, replayed: true });
    expect(code(await close(v1))).toBe('TABLE_PARKED');
    // 包房待清台（ZB4）；低消没够照样结单（ZB14）
    expect(await tableState(table.V1!)).toBe('dirty');
    expect((await detail(v1)).parkKind).toBe('close');
    expect((await parkedList()).find((x) => x.id === v1)).toMatchObject({ parkKind: 'close', tableId: table.V1, tableName: 'V1' });
    // 结单以后不能加菜（要先撤销结单），提示写明
    const more = await order(v1, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800);
    expect(code(more)).toBe('TABLE_PARKED');
    expect(more.body.error.message).toContain('撤销结单');
    // 桌台历史、操作记录
    expect((await history(table.V1!))[0]).toMatchObject({ kind: 'room_close', text: expect.stringContaining('包房结单') });
    const [audit] = await ctx.sql<{ action: string }[]>`SELECT action FROM audit_logs WHERE target_type = 'table_session' AND target_id = ${String(v1)} ORDER BY id DESC LIMIT 1`;
    expect(audit!.action).toBe('table_room_close');
  });

  it('结单的单退菜照常（ZB29），不走返台补低消（客人回来加菜用撤销结单）', async () => {
    const [v1] = (await parkedList()).filter((x) => x.tableName === 'V1');
    const line = (await detail(v1!.id)).lines.find((l: { name: string; status: string }) => l.name === '小炒肉' && l.status === 'active');
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/lines/${line.id}/void`, { reason: '客人说太咸' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect((await detail(v1!.id)).amount).toBe(17600);
    const ret = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/sessions/${v1!.id}/return`, { clientKey: randomUUID(), reason: '客人还要点' });
    expect(code(ret)).toBe('RETURN_NOT_ALLOWED');
    expect(ret.body.error.message).toContain('撤销结单');
  });

  it('撤销结单：要写原因；待清台的包房回到用餐中、可以接着点，历史与操作记录写原因', async () => {
    const [v1] = (await parkedList()).filter((x) => x.tableName === 'V1');
    expect((await reopen(v1!.id, '加')).status).toBe(400);
    expect((await reopen(v1!.id, '客人还要加菜', randomUUID(), pad)).status).toBe(403);
    const key = randomUUID();
    const r = await reopen(v1!.id, '客人还要加菜', key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ kind: 'room_reopen', replayed: false });
    expect((await reopen(v1!.id, '客人还要加菜', key)).body).toMatchObject({ eventId: r.body.eventId, replayed: true });
    expect(code(await reopen(v1!.id, '客人还要加菜'))).toBe('NOT_ROOM_CLOSED');
    expect(await tableState(table.V1!)).toBe('available');
    const d = await detail(v1!.id);
    expect(d).toMatchObject({ status: 'open', parkedAt: null, parkKind: 'park' });
    expect((await parkedList()).some((x) => x.id === v1!.id)).toBe(false);
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body.tables as { name: string; session: { id: number } | null }[];
    expect(board.find((t) => t.name === 'V1')!.session?.id).toBe(v1!.id);
    const added = await order(v1!.id, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect((await history(table.V1!))[0]).toMatchObject({ kind: 'room_reopen', text: '撤销结单，回到用餐中：客人还要加菜' });
    const [audit] = await ctx.sql<{ action: string; detail: { reason: string } }[]>`
      SELECT action, detail FROM audit_logs WHERE action = 'table_room_reopen' AND target_id = ${String(v1!.id)} ORDER BY id DESC LIMIT 1`;
    expect(audit).toMatchObject({ action: 'table_room_reopen', detail: { reason: '客人还要加菜' } });
  });

  it('包房清台、开给下一拨客人以后不能撤销结单；收银台结那张单不把下一拨客人的包房标回待清台，低消照规则补足', async () => {
    const v2 = await open(table.V2!);
    expect((await order(v2, [{ itemId: item['清蒸鱼']!, quantity: 1 }], 8800)).status).toBe(200);
    await serveAll(v2);
    expect((await close(v2)).status).toBe(200);
    expect(await tableState(table.V2!)).toBe('dirty');
    // 清台后还没开给别人：照样能撤销（回到用餐中），再结一次单
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/${table.V2}/clear`, { clientKey: randomUUID() })).status).toBe(200);
    expect((await reopen(v2, '结单按早了，客人还没走')).status).toBe(200);
    expect((await close(v2)).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/${table.V2}/clear`, { clientKey: randomUUID() })).status).toBe(200);
    // 下一拨客人开了这间包房
    const next = await open(table.V2!);
    const taken = await reopen(v2, '客人还要加菜');
    expect(code(taken)).toBe('ROOM_TAKEN');
    expect(taken.body.error.message).toContain('下一拨客人');
    // 收银台结上一拨的单：低消没够照现有规则补足
    const short = await checkout(v2);
    expect(code(short)).toBe('MIN_SPEND_SHORT');
    const pv = (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/checkout-preview?ids=${v2}`)).body;
    const total = (pv.totalAmount as number) + (pv.minSpendShortfall as number);
    const paid = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/checkout', {
      clientKey: randomUUID(),
      sessionIds: [v2],
      expectedTotal: total,
      minSpendTopUp: true,
      payments: [{ method: 'cash', amount: total }],
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(total).toBe(50000);
    // 拦的缺陷：结上一拨的单时把正在用的包房标回待清台
    expect(await tableState(table.V2!)).toBe('available');
    expect((await detail(next)).status).toBe('open');
    expect((await parkedList()).some((x) => x.id === v2)).toBe(false);
  });

  it('部分上菜时结单提示只列未上的份数，结单及清台仍被拦', async () => {
    const session = await open(table.V4!);
    expect((await order(session, [{ itemId: item['清蒸鱼']!, quantity: 2 }], 17600)).status).toBe(200);
    const [dish] = await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_items WHERE table_session_id = ${session}`;
    for (const step of ['start', 'done']) {
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${dish!.id}/${step}`, {})).status).toBe(200);
    }
    const served = await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${dish!.id}/serve`, { from: 'done', quantity: 1, servedQty: 0 });
    expect(served.status).toBe(200);
    const result = await close(session);
    expect(result.status).toBe(409);
    expect(result.body.error).toMatchObject({
      code: 'ROOM_UNSERVED',
      message: expect.stringContaining('清蒸鱼×1'),
      details: { dishes: [{ name: '清蒸鱼', quantity: 1, status: 'done' }] },
    });
    expect(await detail(session)).toMatchObject({ status: 'open', parkedAt: null, amount: 17600 });
    expect(await tableState(table.V4!)).toBe('available');
    const clear = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/${table.V4}/clear`, { clientKey: randomUUID() });
    expect(code(clear)).toBe('TABLE_NOT_DIRTY');
  });

  it('结单的单不能改成别的样子：库里约束拦住没转挂账却标着结单的开台', async () => {
    const v3 = await open(table.V3!);
    await expect(ctx.sql`UPDATE table_sessions SET park_kind = 'close' WHERE id = ${v3}`).rejects.toThrow(/table_sessions_park_kind_check/);
    await expect(ctx.sql`UPDATE table_sessions SET park_kind = 'gone' WHERE id = ${v3}`).rejects.toThrow(/table_sessions_park_kind_check/);
  });
});

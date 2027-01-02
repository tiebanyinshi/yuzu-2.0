// 餐厅第 3 批（docs/DINING_BUFFET_ROOM.md 第 5.2 节）· 自助桌：后台分区的「自助餐」开关（菜单配置第 2 批起，原来在电子菜单设置里）、开台定种类、只点餐厅的菜与自动折 0、
// 平板只填桌号下单（自动开台、结果待确认的查回与作废）、换台并台结账转挂账的限制、清台（没上的菜先上或写原因全部退掉）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, vi } from 'vitest';
import { test } from './steps';
import type { DiningZonesAdmin } from '../src/shared/dining';
import type { EmenuAdmin, EmenuMenu, EmenuTableCheck } from '../src/shared/emenu';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext, errCode as code } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
let pad: string;
const item: Record<string, number> = {};
const table: Record<string, number> = {};
const visit: Record<string, number> = {};

const admin = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
const rules = async (patch: Record<string, unknown>) => api<EmenuAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: (await admin()).rulesRev, ...patch });
const zones = async () => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body;
/** 改一个分区（菜单配置第 2 批）：自助餐开关、停用 */
const setZone = async (name: string, patch: { buffet?: boolean; active?: boolean }) => {
  const z = (await zones()).zones.find((x) => x.name === name)!;
  return api<DiningZonesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${z.id}`, { name: z.name, active: z.active, buffet: z.buffet, ...patch });
};
const open = (tableId: number, body: Record<string, unknown> = {}) => api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2, ...body });
const post = (sessionId: number, lines: { itemId: number; quantity: number }[], expectedTotal: number, cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal });
const detail = async (id: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/sessions/${id}`)).body;
const clear = (sessionId: number, body: Record<string, unknown> = {}) => api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/buffet-clear`, { clientKey: randomUUID(), ...body });
/** 平板下单：不给手牌是只填桌号 */
const tabletOrder = (o: { table: string; lines: { itemId: number; quantity: number }[]; total: number; key?: string; tag?: string; guests?: number; paid?: number }) =>
  api(ctx.app, pad, 'POST', '/api/emenu/orders', {
    clientKey: o.key ?? randomUUID(),
    visitId: o.tag ? visit[o.tag] : 0,
    tagCode: o.tag ?? '',
    tableName: o.table,
    guests: o.guests ?? 3,
    lines: o.lines,
    avoid: [],
    serve: null,
    customNote: '',
    expectedTotal: o.total,
    expectedPaid: o.paid,
  });
const openSessionOf = async (tableId: number) =>
  (await ctx.sql<{ id: number; kind: string }[]>`SELECT id, kind FROM table_sessions WHERE table_id = ${tableId} AND status = 'open' ORDER BY id`).map((r) => ({ id: Number(r.id), kind: r.kind }));
const zeroed = async (billId: number) =>
  ctx.sql<{ name: string; amount: number; final: number | null; rule: string | null }[]>`
    SELECT l.name, l.amount, d.final_amount AS final, d.rule FROM bill_lines l
    LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active'
    WHERE l.bill_id = ${billId} AND l.status = 'active' ORDER BY l.id`;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'pad1', displayName: '自助区平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'pad1');
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  // 点单密码 2027-01-02 起默认要（MX4）：这一份不测它，关掉
  expect((await rules({ enabled: true, requirePin: false })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' });
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  for (const [name, category, price] of [
    ['小炒肉', '热菜', 5800],
    ['清蒸鱼', '热菜', 8800],
    ['杨枝甘露', '饮品', 3800],
  ] as const) {
    item[name] = await addItem(ctx, { name, category, price });
  }
  await mapItems(ctx, [
    { id: item['小炒肉']!, stationId, slot: 'restaurant:餐饮' },
    { id: item['清蒸鱼']!, stationId, slot: 'restaurant:餐饮' },
    { id: item['杨枝甘露']!, stationId, slot: 'water:手作饮料' },
  ]);
  for (const [name, area] of [
    ['Z1', '自助区'],
    ['Z2', '自助区'],
    ['Z3', '自助区'],
    ['P1', '大厅'],
    ['P2', '大厅'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
  // 电子菜单：三道菜都排在一页上（平板下单要在菜单上）
  const dishIds: number[] = [];
  for (const name of ['小炒肉', '清蒸鱼', '杨枝甘露']) {
    const r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name, specs: [{ itemId: item[name] }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    dishIds.push(r.body.dishes.find((d) => d.name === name)!.id);
  }
  const cat = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '全天' });
  const c = cat.body.categories.find((x) => x.name === '全天')!;
  const pages = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${c.id}/pages`, { version: c.version, pages: [{ layout: 'trio_row', dishIds }] });
  expect(pages.status, JSON.stringify(pages.body)).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'B', from: 1, to: 9, width: 3, zone: 'male' })).status).toBe(200);
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'B001', zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  visit.B001 = r.body.visits[0].id;
});
afterAll(async () => ctx.close());

test('后台设置', async ({ step }) => {
  await step('一个分区都没开自助餐：什么都不变（开台是收费台，平板只填桌号要手牌）', async () => {
    expect((await zones()).zones.filter((z) => z.buffet)).toEqual([]);
    expect((await api<EmenuMenu>(ctx.app, pad, 'GET', '/api/emenu/menu')).body.rules.buffetAreas).toEqual([]);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body.buffetAreas).toEqual([]);
    const r = await open(table.Z3!);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.kind).toBe('regular');
    const t = await api(ctx.app, pad, 'GET', '/api/emenu/table?table=Z1');
    expect(t.body).toEqual({ tableName: 'Z1' });
    const o = await tabletOrder({ table: 'Z1', lines: [{ itemId: item['小炒肉']!, quantity: 1 }], total: 5800 });
    expect(o.status).toBe(422);
    expect(code(o)).toBe('TAG_REQUIRED');
  });
  await step('分区开自助餐（第 2 批起）：电子菜单设置里的老字段不再认；停用的分区不算', async () => {
    const menuAreas = async () => (await api<EmenuMenu>(ctx.app, pad, 'GET', '/api/emenu/menu')).body.rules.buffetAreas;
    // 没刷新的老页面还带这两项：照常存别的、这两项不认
    expect((await rules({ buffetEnabled: true, buffetAreas: ['自助区'] })).status).toBe(200);
    expect(await menuAreas()).toEqual([]);
    const ok = await setZone('自助区', { buffet: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.zones.find((z) => z.name === '自助区')).toMatchObject({ buffet: true, active: true });
    expect(await menuAreas()).toEqual(['自助区']);
    expect((await setZone('自助区', { active: false })).status).toBe(200);
    expect(await menuAreas()).toEqual([]);
    expect((await setZone('自助区', { active: true })).status).toBe(200);
    expect(await menuAreas()).toEqual(['自助区']);
    // 规则总表有这一项
    const catalog = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/rules')).body as { key: string; value: string }[];
    expect(catalog.find((x) => x.key === 'dining_zones.buffet')!.value).toBe('自助餐区：自助区');
  });
});

test('开台与点菜', async ({ step }) => {
  await step('自助区开台就是自助桌、大厅是收费台；打开以前开着的收费台照旧（ZB24）', async () => {
    const z = await open(table.Z1!);
    expect(z.body.kind).toBe('buffet');
    const p = await open(table.P1!);
    expect(p.body.kind).toBe('regular');
    expect((await openSessionOf(table.Z3!))[0]!.kind).toBe('regular');
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body as { buffetAreas: string[]; tables: { name: string; session: { kind: string } | null }[] };
    expect(board.tables.find((t) => t.name === 'Z1')!.session!.kind).toBe('buffet');
    // 桌台页靠它给自助餐区的空桌写「自助」、开台不问主牌
    expect(board.buffetAreas).toEqual(['自助区']);
    // 种类开台以后不能改
    await expect(ctx.sql`UPDATE table_sessions SET kind = 'regular' WHERE id = ${z.body.id}`).rejects.toThrow(/不可修改/);
  });
  await step('自助桌只点餐厅的菜，照价记、同一笔里折成 0「自助」；收费台照价收', async () => {
    const [z] = await openSessionOf(table.Z1!);
    const drink = await post(z!.id, [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800);
    expect(drink.status).toBe(422);
    // 菜品 SKU 表第 2 批起按出餐位置核对：水吧的菜默认不在自助位置
    expect(code(drink)).toBe('DISH_NOT_IN_ZONE');
    expect(drink.body.error.message).toBe('「杨枝甘露」没勾自助位置，自助桌上不能点（要在这里卖，请在菜品管理勾上这个位置；酒水勾了照原价另收费）');
    const ok = await post(z!.id, [{ itemId: item['小炒肉']!, quantity: 2 }], 11600);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await zeroed(ok.body.billId)).toEqual([{ name: '小炒肉', amount: 11600, final: 0, rule: 'buffet' }]);
    const [p] = await openSessionOf(table.P1!);
    const paid = await post(p!.id, [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(await zeroed(paid.body.billId)).toEqual([{ name: '杨枝甘露', amount: 3800, final: null, rule: null }]);
  });
  await step('自助桌不能结账、不能转挂账、不能并台；换台只换到同一种区域', async () => {
    const [z] = await openSessionOf(table.Z1!);
    const [p] = await openSessionOf(table.P1!);
    const preview = await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/checkout-preview?ids=${z!.id}`);
    expect(code(preview)).toBe('BUFFET_TABLE');
    const pay = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/checkout', { clientKey: randomUUID(), sessionIds: [z!.id], expectedTotal: 0, payments: [] });
    expect(code(pay)).toBe('BUFFET_TABLE');
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${z!.id}/park`, { reason: '测试转挂账' }))).toBe('BUFFET_TABLE');
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${p!.id}/merge`, { clientKey: randomUUID(), subSessionIds: [z!.id] }))).toBe('BUFFET_TABLE');
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${z!.id}/move`, { toTableId: table.P2, reason: '客人想换' }))).toBe('BUFFET_TABLE');
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${p!.id}/move`, { toTableId: table.Z2, reason: '客人想换' }))).toBe('BUFFET_TABLE');
    // 收费台照常结账
    const pv = await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/checkout-preview?ids=${p!.id}`);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
  });
});

test('平板只填桌号', async ({ step }) => {
  await step('核对桌号：自助区的桌带 buffet；不带这桌已经点了什么（要点单密码才看，MX5）；没开台的没有单号', async () => {
    const z1 = await api<EmenuTableCheck>(ctx.app, pad, 'GET', '/api/emenu/table?table=Z1');
    expect(z1.body.buffet).toBe(true);
    expect(z1.body.guest).toMatchObject({ visitId: 0, tagCode: '', table: { name: 'Z1', sessionNo: expect.any(String) }, ordered: [], orderedTotal: 0 });
    const z2 = await api<EmenuTableCheck>(ctx.app, pad, 'GET', '/api/emenu/table?table=Z2');
    expect(z2.body).toMatchObject({ buffet: true, guest: { ordered: [], table: { name: 'Z2', sessionNo: null } } });
    // 大厅的桌、开着收费台的自助区的桌（ZB24）都要手牌
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/table?table=P2')).body).toEqual({ tableName: 'P2' });
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/table?table=Z3')).body).toEqual({ tableName: 'Z3' });
  });
  await step('没开台的自助桌：自动开一张自助桌、人数照填的记，菜折 0；同一个编号重提返回第一次的结果', async () => {
    const key = randomUUID();
    const body = { table: 'Z2', lines: [{ itemId: item['清蒸鱼']!, quantity: 1 }], total: 8800, key, guests: 4 };
    const r = await tabletOrder(body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ tableName: 'Z2', guests: 4, total: 8800, replayed: false, guest: { visitId: 0, table: { name: 'Z2' } } });
    const [s] = await openSessionOf(table.Z2!);
    expect(s!.kind).toBe('buffet');
    const d = await detail(s!.id);
    expect(d).toMatchObject({ guests: 4, kind: 'buffet' });
    expect(await zeroed(d.billId)).toEqual([{ name: '清蒸鱼', amount: 8800, final: 0, rule: 'buffet' }]);
    const [o] = await ctx.sql<{ visitId: number | null; tableSessionId: number }[]>`SELECT visit_id, table_session_id FROM emenu_orders WHERE client_key = ${key}`;
    expect(o).toMatchObject({ visitId: null, tableSessionId: s!.id });
    const again = await tabletOrder(body);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect((await detail(s!.id)).lines).toHaveLength(1);
    // 查回：按编号查到这一单
    const found = await api(ctx.app, pad, 'GET', `/api/emenu/orders/by-key/${key}`);
    expect(found.body).toMatchObject({ found: true, order: { tableName: 'Z2', guest: { table: { name: 'Z2' } } } });
  });
  await step('已经开着的自助桌接着记；水吧的拒绝；大厅的桌、开着收费台的桌拒绝', async () => {
    const r = await tabletOrder({ table: 'Z1', lines: [{ itemId: item['清蒸鱼']!, quantity: 1 }], total: 8800 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [z1, ...more] = await openSessionOf(table.Z1!);
    expect(more).toEqual([]);
    expect((await detail(z1!.id)).lines.map((l: { name: string }) => l.name)).toEqual(['小炒肉', '清蒸鱼']);
    expect(code(await tabletOrder({ table: 'Z1', lines: [{ itemId: item['杨枝甘露']!, quantity: 1 }], total: 3800 }))).toBe('DISH_NOT_IN_ZONE');
    expect(code(await tabletOrder({ table: 'P2', lines: [{ itemId: item['小炒肉']!, quantity: 1 }], total: 5800 }))).toBe('TAG_REQUIRED');
    expect(code(await tabletOrder({ table: 'Z3', lines: [{ itemId: item['小炒肉']!, quantity: 1 }], total: 5800 }))).toBe('TABLE_NOT_BUFFET');
    // 手牌与来访要么都带、要么都不带
    const half = await api(ctx.app, pad, 'POST', '/api/emenu/orders', {
      clientKey: randomUUID(),
      visitId: 0,
      tagCode: 'B001',
      tableName: 'Z1',
      guests: 2,
      lines: [{ itemId: item['小炒肉'], quantity: 1 }],
      avoid: [],
      serve: null,
      customNote: '',
      expectedTotal: 5800,
    });
    expect(half.status).toBe(400);
    // 填了手牌的也按这个位置核对（店主 2027-01-02 起自助桌都填手牌，餐厅的酒水另收费，tests/emenu-buffet-drinks.test.ts）：水吧的没勾照样点不了
    const tagged = await tabletOrder({ table: 'Z1', tag: 'B001', lines: [{ itemId: item['杨枝甘露']!, quantity: 1 }], total: 3800, paid: 0 });
    expect(code(tagged)).toBe('DISH_NOT_IN_ZONE');
  });
  await step('结果待确认的作废：两类都登记上才答已作废，晚到的原请求（只填桌号）不生效', async () => {
    const key = randomUUID();
    const ab = await api(ctx.app, pad, 'POST', `/api/emenu/orders/by-key/${key}/abandon`, {});
    expect(ab.body).toEqual({ found: false, abandoned: true });
    const fences = await ctx.sql<{ opType: string }[]>`SELECT op_type FROM op_fences WHERE key = ${key} ORDER BY op_type`;
    expect(fences.map((f) => f.opType)).toEqual(['bill_post', 'table_post']);
    expect((await api(ctx.app, pad, 'GET', `/api/emenu/orders/by-key/${key}`)).body).toEqual({ found: false, abandoned: true });
    const late = await tabletOrder({ table: 'Z1', key, lines: [{ itemId: item['小炒肉']!, quantity: 1 }], total: 5800 });
    expect(code(late)).toBe('OP_ABANDONED');
    // 只登记了一类（作废做到一半）：不算作废
    const half = randomUUID();
    await ctx.sql`INSERT INTO op_fences (key, op_type, staff_id) VALUES (${half}, 'bill_post', ${ctx.ownerId})`;
    expect((await api(ctx.app, pad, 'GET', `/api/emenu/orders/by-key/${half}`)).body).toEqual({ found: false, abandoned: false });
    // 已经生效的：作废时照常查回
    const done = randomUUID();
    expect((await tabletOrder({ table: 'Z1', key: done, lines: [{ itemId: item['小炒肉']!, quantity: 1 }], total: 5800 })).status).toBe(200);
    const back = await api(ctx.app, pad, 'POST', `/api/emenu/orders/by-key/${done}/abandon`, {});
    expect(back.body).toMatchObject({ found: true, order: { tableName: 'Z1' } });
  });
});

test('清台', async ({ step }) => {
  await step('还有没上的菜：拒绝并列出来；写原因全部退掉再清（出品单已退、不用授权），桌台直接可用', async () => {
    const [z] = await openSessionOf(table.Z1!);
    const before = await detail(z!.id);
    expect(before.pending.length).toBeGreaterThan(0);
    const r = await clear(z!.id);
    expect(r.status).toBe(409);
    expect(code(r)).toBe('BUFFET_UNSERVED');
    expect(r.body.error.details.dishes.map((d: { name: string }) => d.name)).toEqual(before.pending.map((p: { name: string }) => p.name));
    expect((await clear(z!.id, { voidReason: '客' })).status).toBe(400);
    const ok = await clear(z!.id, { voidReason: '客人吃饱了' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.kind).toBe('clear');
    const after = await detail(z!.id);
    expect(after).toMatchObject({ status: 'settled', closeReason: '自助桌清台', pending: [] });
    expect(after.lines.every((l: { status: string }) => l.status === 'voided')).toBe(true);
    const ks = await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_items WHERE table_session_id = ${z!.id}`;
    expect(ks.every((k) => k.status === 'cancelled')).toBe(true);
    const [bill] = await ctx.sql<{ status: string; amountCents: number }[]>`SELECT status, amount_cents FROM bills WHERE id = ${after.billId}`;
    expect(bill).toMatchObject({ status: 'settled', amountCents: 0 });
    // 不生成结账单；桌台可用，能再开台
    expect(await ctx.sql`SELECT 1 FROM checkout_bills WHERE bill_id = ${after.billId}`).toHaveLength(0);
    expect((await open(table.Z1!)).body.kind).toBe('buffet');
    // 收费台不能这样清
    const [p] = await openSessionOf(table.P1!);
    expect(code(await clear(p!.id))).toBe('NOT_BUFFET_TABLE');
  });
  await step('菜都上了：直接清台；同一个编号重提返回第一次的那条', async () => {
    const [z] = await openSessionOf(table.Z2!);
    // 厨房做好、服务员上菜（走真的出品接口）
    for (const k of await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_items WHERE table_session_id = ${z!.id} AND status <> 'cancelled' ORDER BY id`) {
      for (const action of ['start', 'done', 'serve']) {
        const r = await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${k.id}/${action}`, {});
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      }
    }
    const key = randomUUID();
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${z!.id}/buffet-clear`, { clientKey: key });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${z!.id}/buffet-clear`, { clientKey: key });
    expect(again.body).toMatchObject({ eventId: r.body.eventId, replayed: true });
    const d = await detail(z!.id);
    expect(d.status).toBe('settled');
    // 上了的菜照价留在台账上（折 0）
    expect(await zeroed(d.billId)).toEqual([{ name: '清蒸鱼', amount: 8800, final: 0, rule: 'buffet' }]);
    expect(code(await clear(z!.id))).toBe('TABLE_CLOSED');
  });
  await step('赠送了还没上的菜也拦下、清台时一起撤掉出品单（账单不重复冲减）；清过的桌前台自检照样全过', async () => {
    // 拦的缺陷（Codex 审查 #300）：赠送的那一行明细已作废、菜照出，只按有效明细找会漏掉它——清台以后它还在厨房屏上，出餐挂到下一桌
    expect((await tabletOrder({ table: 'Z1', lines: [{ itemId: item['小炒肉']!, quantity: 1 }], total: 5800 })).status).toBe(200);
    const [z] = await openSessionOf(table.Z1!);
    const line = (await detail(z!.id)).lines.find((l: { name: string; status: string }) => l.name === '小炒肉' && l.status === 'active');
    const gift = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/lines/${line.id}/void`, { reason: '店长送的', gift: true });
    expect(gift.status, JSON.stringify(gift.body)).toBe(200);
    const [billBefore] = await ctx.sql<{ amountCents: number; lineCount: number }[]>`SELECT amount_cents, line_count FROM bills WHERE id = (SELECT bill_id FROM table_sessions WHERE id = ${z!.id})`;
    const r = await clear(z!.id);
    expect(code(r)).toBe('BUFFET_UNSERVED');
    expect(r.body.error.details.dishes.map((d: { name: string }) => d.name)).toEqual(['小炒肉']);
    expect((await clear(z!.id, { voidReason: '客人走了' })).status).toBe(200);
    const [k] = await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_items WHERE bill_line_id = ${line.id}`;
    expect(k!.status).toBe('cancelled');
    const [l] = await ctx.sql<{ voidReason: string }[]>`SELECT void_reason FROM bill_lines WHERE id = ${line.id}`;
    expect(l!.voidReason).toBe('赠送：店长送的');
    const [billAfter] = await ctx.sql<{ amountCents: number; lineCount: number }[]>`SELECT amount_cents, line_count FROM bills WHERE id = (SELECT bill_id FROM table_sessions WHERE id = ${z!.id})`;
    expect(billAfter).toEqual(billBefore);
    // 拦的缺陷（Codex 审查 #300）：自助桌清台的账单已结、没有结账单，结账自检不能因此报错；反过来它也不能出现在结账单里
    const checks = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; detail: string }[];
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });
  await step('分次上菜上了几份再清台：只退没上的那几份，明细留着，沽清只加回没上的（#332 buffet-clear-partially-served）', async () => {
    // 拦的缺陷：点 3 份、上了 1 份就清台，整行作废、沽清按 3 份加回（多退、多回补）
    const opened = await open(table.Z2!);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const [z] = await openSessionOf(table.Z2!);
    expect((await api(ctx.app, ctx.clerk, 'PUT', `/api/kitchen/limits/${item['清蒸鱼']}`, { remaining: 10 })).status).toBe(200);
    expect((await post(z!.id, [{ itemId: item['清蒸鱼']!, quantity: 3 }], 26400)).status).toBe(200);
    const remaining = async () => Number((await ctx.sql<{ remaining: number }[]>`SELECT remaining FROM dish_limits WHERE item_id = ${item['清蒸鱼']!}`)[0]!.remaining);
    expect(await remaining()).toBe(7);
    const [k] = await ctx.sql<{ id: number; lineId: number }[]>`SELECT id, bill_line_id AS line_id FROM kitchen_items WHERE table_session_id = ${z!.id} AND status <> 'cancelled'`;
    for (const [action, body] of [
      ['start', {}],
      ['done', {}],
      ['serve', { from: 'done', quantity: 1, servedQty: 0 }],
    ] as const) {
      const r = await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${k!.id}/${action}`, body);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const blocked = await clear(z!.id);
    expect(code(blocked)).toBe('BUFFET_UNSERVED');
    expect(blocked.body.error.details.dishes).toEqual([{ name: '清蒸鱼', quantity: 2, status: 'done' }]);
    const [billBefore] = await ctx.sql<{ amountCents: number; lineCount: number }[]>`SELECT amount_cents, line_count FROM bills WHERE id = (SELECT bill_id FROM table_sessions WHERE id = ${z!.id})`;
    expect((await clear(z!.id, { voidReason: '客人吃不下了' })).status).toBe(200);
    // 上了的那 1 份吃了：明细不作废、账单不冲减；没上的 2 份出品撤掉，沽清只加回 2 份
    const [line] = await ctx.sql<{ status: string }[]>`SELECT status FROM bill_lines WHERE id = ${k!.lineId}`;
    expect(line!.status).toBe('active');
    const [billAfter] = await ctx.sql<
      { amountCents: number; lineCount: number; status: string }[]
    >`SELECT amount_cents, line_count, status FROM bills WHERE id = (SELECT bill_id FROM table_sessions WHERE id = ${z!.id})`;
    expect(billAfter).toEqual({ ...billBefore, status: 'settled' });
    const [after] = await ctx.sql<{ status: string; servedQty: number }[]>`SELECT status, served_qty FROM kitchen_items WHERE id = ${k!.id}`;
    expect(after).toEqual({ status: 'cancelled', servedQty: 1 });
    expect(await remaining()).toBe(9);
    const checks = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; detail: string }[];
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect((await api(ctx.app, ctx.clerk, 'PUT', `/api/kitchen/limits/${item['清蒸鱼']}`, { remaining: null })).status).toBe(200);
  });
});

test('只填桌号的单晚到（#332 buffet-order-stale-session）', async ({ step }) => {
  // 拦的缺陷：上一拨客人的单在线发出去、迟迟没到（网慢、结果待确认原样重提），这期间桌清过台、开给了下一拨，单记到下一拨的账上
  const check = async (name: string) => (await api<EmenuTableCheck>(ctx.app, pad, 'GET', `/api/emenu/table?table=${name}`)).body;
  const order = (name: string, seenAt: string | undefined, key = randomUUID(), tableRevision?: string) =>
    api(ctx.app, pad, 'POST', '/api/emenu/orders', {
      clientKey: key,
      visitId: 0,
      tagCode: '',
      tableName: name,
      guests: 2,
      lines: [{ itemId: item['小炒肉']!, quantity: 1 }],
      avoid: [],
      serve: null,
      customNote: '',
      expectedTotal: 5800,
      ...(seenAt ? { seenAt } : {}),
      ...(tableRevision ? { tableRevision } : {}),
    });
  await step('核对桌号以后清过台、开给了下一拨：晚到的单拒绝，不记到下一拨的账上；重新核对以后照常记', async () => {
    const [cur] = await openSessionOf(table.Z2!);
    if (cur) expect((await clear(cur.id, { voidReason: '收尾清台' })).status).toBe(200);
    const first = await check('Z2');
    expect(typeof first.checkedAt).toBe('string');
    expect((await order('Z2', first.checkedAt)).status).toBe(200);
    const [mine] = await openSessionOf(table.Z2!);
    // 上一拨还在时又点了一单：核对、发出，但这一单迟迟没到
    const late = await check('Z2');
    const key = randomUUID();
    // 同一毫秒内核对、清台、再开。只固定 Date，网络、数据库与超时保持真实。
    let fresh: EmenuTableCheck;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(late.checkedAt!));
      expect((await clear(mine!.id, { voidReason: '客人走了' })).status).toBe(200);
      expect((await open(table.Z2!)).status).toBe(200);
      const [closed] = await ctx.sql<{ at: Date }[]>`SELECT closed_at AS at FROM table_sessions WHERE id = ${mine!.id}`;
      expect(new Date(closed!.at).toISOString()).toBe(late.checkedAt);
      expect(late.tableRevision).toMatch(/^[a-f0-9]{64}$/);
      fresh = await check('Z2');
      expect(fresh.checkedAt).toBe(late.checkedAt);
      expect(fresh.tableRevision).not.toBe(late.tableRevision);
      const stale = await order('Z2', late.checkedAt, randomUUID(), late.tableRevision);
      expect(stale.status).toBe(409);
      expect(code(stale)).toBe('TABLE_TURNED_OVER');
      const wrongRevision = await order('Z2', fresh.checkedAt, randomUUID(), '0'.repeat(64));
      expect(code(wrongRevision)).toBe('TABLE_TURNED_OVER');
    } finally {
      vi.useRealTimers();
    }
    const [next] = await openSessionOf(table.Z2!);
    const r = await order('Z2', late.checkedAt, key);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(code(r)).toBe('TABLE_TURNED_OVER');
    expect((await detail(next!.id)).lines).toEqual([]);
    // 原样重提照样拒绝（同一个编号也没记下）
    expect(code(await order('Z2', late.checkedAt, key))).toBe('TABLE_TURNED_OVER');
    // 下一拨重新核对桌号再点：记到下一拨的这一台
    expect((await order('Z2', (await check('Z2')).checkedAt)).status).toBe(200);
    expect((await detail(next!.id)).lines.map((l: { name: string }) => l.name)).toEqual(['小炒肉']);
    // 同一毫秒内重新核对的新平板能下单。相同编号重提不能重复下单。
    const freshKey = randomUUID();
    expect((await order('Z2', fresh.checkedAt, freshKey, fresh.tableRevision)).status).toBe(200);
    expect((await order('Z2', fresh.checkedAt, freshKey, fresh.tableRevision)).status).toBe(200);
    expect((await detail(next!.id)).lines).toHaveLength(2);
  });
  await step('核对桌号以后服务员先开了台（没清过台）：照常记到这一台', async () => {
    const [cur] = await openSessionOf(table.Z2!);
    expect((await clear(cur!.id, { voidReason: '收尾清台' })).status).toBe(200);
    const seen = await check('Z2');
    expect(seen.guest?.table?.sessionNo).toBeNull();
    expect((await open(table.Z2!)).status).toBe(200);
    const [waiterOpened] = await openSessionOf(table.Z2!);
    expect((await order('Z2', seen.checkedAt)).status).toBe(200);
    expect((await detail(waiterOpened!.id)).lines.map((l: { name: string }) => l.name)).toEqual(['小炒肉']);
    // 旧平板不带核对时刻：与升级前一样
    expect((await order('Z2', undefined)).status).toBe(200);
    expect((await order('Z2', seen.checkedAt, randomUUID(), seen.tableRevision)).status).toBe(200);
  });
  await step('核对桌号后换台：旧单不跟到新桌，也不重新开出已经换走的空桌', async () => {
    const from = await check('Z2');
    const to = await check('Z1');
    expect(to.guest?.table?.sessionNo).toBeNull();
    const [session] = await openSessionOf(table.Z2!);
    const before = (await detail(session!.id)).lines;
    const moved = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${session!.id}/move`, { toTableId: table.Z1, reason: '两位客人换桌' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(code(await order('Z2', from.checkedAt, randomUUID(), from.tableRevision))).toBe('TABLE_TURNED_OVER');
    expect(await openSessionOf(table.Z2!)).toHaveLength(0);
    expect(code(await order('Z1', to.checkedAt, randomUUID(), to.tableRevision))).toBe('TABLE_TURNED_OVER');
    expect((await detail(session!.id)).lines).toEqual(before);
    const now = await check('Z1');
    expect((await order('Z1', now.checkedAt, randomUUID(), now.tableRevision)).status).toBe(200);
    expect((await detail(session!.id)).lines).toHaveLength(before.length + 1);
  });
});

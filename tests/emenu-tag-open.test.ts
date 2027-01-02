// 电子菜单第 E3 批第三步「平板手牌开台」（店主 2026-12-14 MU6「就是系统里的开台」、MU18、MU21，docs/EMENU_MENUS.md 第 7 节，迁移 919）：
//   · 收费区的桌：客人输手牌、人数开台，是手牌开台（kind = tag、连着手牌）；桌台账单不记菜，平板下的单记在手牌上；
//     同一编号原样重提拿回原台，换内容拒绝；桌已开台 TABLE_TAKEN，同一张手牌在别的桌开着 TAG_SEATED；收费区不带手牌 TAG_REQUIRED；
//   · 自助餐区的桌照旧开自助桌、不带手牌；
//   · 收银那边：手牌开台不能点菜、结账、转挂账（TAG_TABLE），能撤台；
//   · 选桌页：用餐中（手牌只露末两位）、手牌结账离店后待清台；接着点给的是开台连着的那张手牌；
//   · 清台：服务员点单密码；同一编号原样重提先查回、不再核对密码；自助桌也能清，还有没上的菜不清（MU41）；
//     清台记成一条桌台清台，前台按编号查回的是它（#661）。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DiningGuest, DiningZonesAdmin, KitchenBoard, TablesBoard, TableSessionDetail } from '../src/shared/dining';
import { MEAL_PERIOD_KEYS } from '../src/shared/dining-meals';
import type { EmenuAdmin } from '../src/shared/emenu';
import type { EmenuMenuAdmin, TabletTables } from '../src/shared/emenu-menus';
import { kitchenTicketDoc } from '../src/server/modules/kitchen-print';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
let pad: string;
let pin: string;
let all: EmenuMenuAdmin;
const item: Record<string, number> = {};
const table: Record<string, number> = {};
const visit: Record<string, number> = {};

const zoneId = async (name: string) => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones.find((z) => z.name === name)!.id;
const adminMenus = async () => (await api<{ menus: EmenuMenuAdmin[] }>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu/menus')).body.menus;
const newMenu = async (name: string, body: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/menus', { name, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (await adminMenus()).find((m) => m.name === name)!;
};
const open = (name: string, o: { tag?: string; guests?: number; key?: string } = {}) =>
  api(ctx.app, pad, 'POST', `/api/emenu/tables/${table[name]}/open`, {
    clientKey: o.key ?? randomUUID(),
    menuId: all.id,
    visitId: o.tag ? visit[o.tag] : 0,
    tagCode: o.tag ?? '',
    guests: o.guests ?? 3,
  });
/** 清台：确认时看到的那次开台（不给就用这张桌现在开着的那次） */
const clear = async (name: string, o: { key?: string; pin?: string; sessionId?: number } = {}) =>
  api(ctx.app, pad, 'POST', `/api/emenu/tables/${table[name]}/clear`, { clientKey: o.key ?? randomUUID(), pin: o.pin ?? pin, sessionId: o.sessionId ?? (await sessionOf(name)).id });
const board = async () => Object.fromEntries((await api<TabletTables>(ctx.app, pad, 'GET', `/api/emenu/tables?menu=${all.id}`)).body.tables.map((t) => [t.name, t]));
const sessionOf = async (name: string) =>
  (
    await ctx.sql<{ id: number; kind: string; visitId: number | null; guestLabel: string; billId: number; status: string; guests: number }[]>`
    SELECT id, kind, visit_id, guest_label, bill_id, status, guests FROM table_sessions WHERE table_id = ${table[name]!} ORDER BY id DESC LIMIT 1`
  )[0]!;
const tagOrder = (tableName: string, tag: string) =>
  api(ctx.app, pad, 'POST', '/api/emenu/orders', {
    clientKey: randomUUID(),
    visitId: visit[tag],
    tagCode: tag,
    tableName,
    guests: 3,
    lines: [{ itemId: item['小炒肉'], quantity: 1 }],
    avoid: [],
    serve: null,
    customNote: '',
    expectedTotal: 5800,
    menuId: all.id,
  });

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'padopen', displayName: '开台平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'padopen');
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  const adm = (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
  // 点单密码 2027-01-02 起默认要（MX4）：这一份不测它，关掉
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: adm.rulesRev, enabled: true, requirePin: false })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' });
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  const c = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '小炒肉', category: '热菜', price: 5800 });
  item['小炒肉'] = c.body.items.find((i: { name: string }) => i.name === '小炒肉').id;
  await mapItems(ctx, [{ id: item['小炒肉']!, stationId, slot: 'restaurant:餐饮' }]);
  for (const [name, area] of [
    ['Z1', '自助区'],
    ['Z2', '自助区'],
    ['A1', '大厅'],
    ['A2', '大厅'],
    ['B1', '大厅'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
  const zid = await zoneId('自助区');
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${zid}`, { name: '自助区', active: true, buffet: true })).status).toBe(200);
  // 菜单：「全天」位置、时间全勾，排着小炒肉（不带菜单新建的分类落在这份上）
  all = await newMenu('全天', { allZones: true, rooms: true, periods: [...MEAL_PERIOD_KEYS] });
  const dish = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name: '小炒肉', specs: [{ itemId: item['小炒肉'] }] });
  const dishId = dish.body.dishes.find((d) => d.name === '小炒肉')!.id;
  const cat = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { menuId: all.id, name: '热菜' });
  const k = cat.body.categories.find((x) => x.name === '热菜' && x.menuId === all.id)!;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${k.id}/pages`, { version: k.version, pages: [{ layout: 'trio_row', dishIds: [dishId] }] })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 9, width: 3, zone: 'male' })).status).toBe(200);
  for (const tag of ['T001', 'T002', 'T003']) {
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    visit[tag] = r.body.visits[0].id;
  }
  pin = (await api(ctx.app, ctx.owner, 'POST', `/api/staff/${ctx.clerkId}/order-pin`)).body.pin as string;
});
afterAll(async () => ctx?.close());

test('开台（MU6、MU18）', async ({ step }) => {
  await step('收费区：手牌开台，连着手牌、看板写手牌号；同一编号原样重提拿回原台，换内容拒绝', async () => {
    const key = randomUUID();
    const r = await open('A1', { tag: 'T001', key });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ tableName: 'A1', guests: 3, buffet: false, tag: { visitId: visit.T001, code: 'T001' } });
    const s = await sessionOf('A1');
    expect(s).toMatchObject({ kind: 'tag', visitId: visit.T001, guestLabel: '手牌 T001', status: 'open' });
    const again = await open('A1', { tag: 'T001', key });
    expect(again.status).toBe(200);
    expect(again.body.sessionId).toBe(r.body.sessionId);
    expect((await open('A1', { tag: 'T001', key, guests: 5 })).status).toBe(409);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM table_sessions WHERE table_id = ${table.A1!}`)[0]!.n).toBe(1);
  });
  await step('桌已开台 TABLE_TAKEN；同一张手牌在别的桌开着 TAG_SEATED；收费区不带手牌 TAG_REQUIRED', async () => {
    expect(code(await open('A1', { tag: 'T002' }))).toBe('TABLE_TAKEN');
    expect(code(await open('A2', { tag: 'T001' }))).toBe('TAG_SEATED');
    expect(code(await open('A2'))).toBe('TAG_REQUIRED');
  });
  await step('自助餐区：照旧开自助桌、不带手牌', async () => {
    const r = await open('Z1');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ buffet: true, tag: null });
    expect(await sessionOf('Z1')).toMatchObject({ kind: 'buffet', visitId: null });
  });
});

describe('并发', () => {
  it('两台平板同时给同一张手牌开两张桌：只开成一张，另一张 TAG_SEATED（唯一索引兜底）', async () => {
    const [a, b] = await Promise.all([open('B1', { tag: 'T003' }), open('A2', { tag: 'T003' })]);
    const codes = [a, b].map((r) => (r.status === 200 ? 'ok' : code(r))).sort();
    expect(codes).toEqual(['TAG_SEATED', 'ok']);
    const n = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM table_sessions WHERE visit_id = ${visit.T003!} AND status = 'open'`)[0]!.n;
    expect(n).toBe(1);
    // 收拾干净：撤掉开成的那张（后面的用例用 A2、B1）
    const opened = a.status === 200 ? 'B1' : 'A2';
    expect((await clear(opened)).status).toBe(200);
  });
});

test('点菜、收银（MU6）', async ({ step }) => {
  await step('平板下的单记在手牌上，桌台账单不记菜；收银那边不能点菜、结账、转挂账，选桌页是用餐中（手牌只露末两位）', async () => {
    expect((await tagOrder('A1', 'T001')).status).toBe(200);
    const s = await sessionOf('A1');
    expect((await ctx.sql`SELECT line_count FROM bills WHERE id = ${s.billId}`)[0]!.lineCount).toBe(0);
    expect(
      code(await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${s.id}/orders`, { clientKey: randomUUID(), lines: [{ itemId: item['小炒肉'], quantity: 1 }], expectedTotal: 5800 })),
    ).toBe('TAG_TABLE');
    expect(code(await api(ctx.app, ctx.owner, 'POST', '/api/dining/tables/checkout', { clientKey: randomUUID(), sessionIds: [s.id], expectedTotal: 0, payments: [] }))).toBe('TAG_TABLE');
    expect(code(await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/sessions/${s.id}/park`, { reason: '测试转挂账' }))).toBe('TAG_TABLE');
    const b = await board();
    expect(b.A1).toMatchObject({ state: 'dining', tags: ['··01'], guests: 3, orders: 1, tablet: true });
  });
  await step('接着点：给的是开台连着的那张手牌', async () => {
    const r = await api(ctx.app, pad, 'POST', `/api/emenu/tables/${table.A1}/resume`, { pin });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ tableName: 'A1', buffet: false, guests: 3, tags: [{ visitId: visit.T001, code: 'T001' }] });
  });
});

test('清台、待清台（MU21）', async ({ step }) => {
  await step('手牌结账离店以后：选桌页待清台、不能接着点', async () => {
    expect((await open('A2', { tag: 'T002' })).status).toBe(200);
    const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visit.T002}`)).body;
    const paid = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [visit.T002],
      expectedTotal: preview.totalAmount,
      payments: preview.totalAmount > 0 ? [{ method: 'cash', amount: preview.totalAmount }] : [],
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect((await board()).A2).toMatchObject({ state: 'dirty', tablet: true, sessionId: (await sessionOf('A2')).id });
    expect(code(await api(ctx.app, pad, 'POST', `/api/emenu/tables/${table.A2}/resume`, { pin }))).toBe('TABLE_NOT_DINING');
  });
  await step('清台要点单密码；清了撤掉这次开台（桌台账单一起撤），桌空出来能再开；原样重提先查回，不再核对密码', async () => {
    expect((await clear('A2', { pin: pin === '000000' ? '111111' : '000000' })).status).toBe(403);
    const key = randomUUID();
    const r = await clear('A2', { key });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = await sessionOf('A2');
    expect(s.status).toBe('cancelled');
    expect((await ctx.sql`SELECT status FROM bills WHERE id = ${s.billId}`)[0]!.status).toBe('cancelled');
    expect((await board()).A2!.state).toBe('free');
    // 原样重提：密码不对也拿回原结果（不再核对会变的东西）
    const replay = await clear('A2', { key, pin: pin === '000000' ? '111111' : '000000' });
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(code(await clear('A2'))).toBe('TABLE_CHANGED');
    expect((await open('A2', { tag: 'T003' })).status).toBe(200);
    // #634 审查 P1：拿着上一拨客人那次开台的编号来清（别的平板已经清了、又开给了下一拨），不把新开的清掉
    const stale = await clear('A2', { sessionId: s.id });
    expect(code(stale)).toBe('TABLE_CHANGED');
    expect((await sessionOf('A2')).status).toBe('open');
  });
  await step('收银桌台看板的「撤台」也能撤手牌开台（账单是空的；不是自己登记的要店主）', async () => {
    const s = await sessionOf('A1');
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/sessions/${s.id}/cancel`, { reason: '客人换桌了' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await sessionOf('A1')).status).toBe('cancelled');
  });
});

test('收银桌台页 F9 清平板手牌开的台（店主 2026-12-15）', async ({ step }) => {
  /** 收银桌台页 F9：带确认时看到的那次开台 */
  const deskClear = (name: string, sessionId: number, key = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/${table[name]}/clear`, { clientKey: key, sessionId });
  const tagT = 'T009';
  await step('收银员清平板开的台：不是自己开的也能清（撤台按纠错时限会被拒）；桌台账单一起撤、记一条清台、选桌页空出来', async () => {
    const r0 = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tagT, zone: 'male' }] });
    expect(r0.status, JSON.stringify(r0.body)).toBe(201);
    visit[tagT] = r0.body.visits[0].id;
    expect((await open('A1', { tag: tagT })).status).toBe(200);
    const s = await sessionOf('A1');
    expect(s).toMatchObject({ kind: 'tag', status: 'open' });
    // 这一拨在 A1 点过菜（第一组的 T001 也在 A1 点过），清台以后人还在店（回去泡澡）
    expect((await tagOrder('A1', tagT)).status).toBe(200);
    // 以前收银只能走「撤台」：平板开的台不是收银员登记的，没有纠错权限撤不了
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${s.id}/cancel`, { reason: '客人走了' })).status).toBe(403);
    const key = randomUUID();
    const r = await deskClear('A1', s.id, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ tableId: table.A1, kind: 'clear', replayed: false });
    expect(await sessionOf('A1')).toMatchObject({ status: 'cancelled' });
    expect((await ctx.sql`SELECT status FROM bills WHERE id = ${s.billId}`)[0]!.status).toBe('cancelled');
    const ev = await ctx.sql<{ kind: string; sessionId: number }[]>`SELECT kind, session_id FROM table_events WHERE op_key = ${key}`;
    expect(ev).toEqual([{ kind: 'clear', sessionId: s.id }]);
    // 清台之前下的单不再把这张桌认回「用餐中」（客人还在店也一样），下一拨能开
    expect((await board()).A1).toMatchObject({ state: 'free', tags: [] });
    expect(code(await api(ctx.app, pad, 'POST', `/api/emenu/tables/${table.A1}/resume`, { pin }))).toBe('TABLE_NOT_DINING');
    // 结果待确认：按编号查回是这一条清台
    const look = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}`);
    expect(look.body).toMatchObject({ found: true, type: 'table_state', action: { eventId: r.body.eventId, kind: 'clear' } });
    // 原样重提拿回原结果，不多记一条；同一编号换一次开台明确拒绝
    const replay = await deskClear('A1', s.id, key);
    expect(replay.body).toMatchObject({ eventId: r.body.eventId, replayed: true });
    expect((await ctx.sql`SELECT count(*)::int AS n FROM table_events WHERE op_key = ${key}`)[0]!.n).toBe(1);
    expect(code(await deskClear('A1', s.id + 1000, key))).toBe('IDEMPOTENCY_CONFLICT');
  });
  await step('拿上一拨客人那次开台来清：桌上新开的不动（TABLE_CHANGED）；不是平板手牌开的台带 sessionId 拒绝', async () => {
    const old = (await sessionOf('A1')).id;
    expect((await open('A1', { tag: tagT })).status).toBe(200);
    expect(code(await deskClear('A1', old))).toBe('TABLE_CHANGED');
    expect((await sessionOf('A1')).status).toBe('open');
    // 自助桌（平板只填桌号开的，第一组用例开着的 Z1）照旧走自助桌清台
    expect(code(await deskClear('Z1', (await sessionOf('Z1')).id))).toBe('TABLE_NOT_DINING');
    expect((await sessionOf('Z1')).status).toBe('open');
    // 别的桌的开台号拿到这张桌来清也拒绝
    expect(code(await deskClear('A2', (await sessionOf('A1')).id))).toBe('TABLE_NOT_DINING');
    // 不带 sessionId 的照旧是「待清台 → 可用」
    expect(code(await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/${table.A1}/clear`, { clientKey: randomUUID() }))).toBe('TABLE_NOT_DIRTY');
    // 清掉，A1 空着留给后面的用例
    expect((await deskClear('A1', (await sessionOf('A1')).id)).status).toBe(200);
  });
});

test('改人数、换手牌（MU20）', async ({ step }) => {
  const edit = async (name: string, body: Record<string, unknown>, o: { key?: string; pin?: string } = {}) =>
    api(ctx.app, pad, 'POST', `/api/emenu/tables/${table[name]}/edit`, { clientKey: o.key ?? randomUUID(), pin: o.pin ?? pin, sessionId: (await sessionOf(name)).id, ...body });
  const lookB1 = async (key: string) => {
    const look = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}?type=table_state`);
    expect(look.status, JSON.stringify(look.body)).toBe(200);
    expect(look.body).toMatchObject({ found: true, type: 'table_state', action: { eventId: null, tableId: table.B1, kind: 'edit', replayed: true } });
  };
  await step('改人数：服务员点单密码；同一编号原样重提先查回', async () => {
    for (const tag of ['T004', 'T005', 'T006']) {
      const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      visit[tag] = r.body.visits[0].id;
    }
    expect((await open('B1', { tag: 'T004', guests: 2 })).status).toBe(200);
    const wrong = pin === '000000' ? '111111' : '000000';
    expect((await edit('B1', { guests: 4 }, { pin: wrong })).status).toBe(403);
    const key = randomUUID();
    const r = await edit('B1', { guests: 4 }, { key });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ tableName: 'B1', guests: 4, tag: { visitId: visit.T004, code: 'T004' } });
    expect((await edit('B1', { guests: 4 }, { key, pin: wrong })).status).toBe(200);
    expect((await sessionOf('B1')).visitId).toBe(visit.T004);
    // #661：前台按编号查回的是这次开台所在的桌（编号记的是开台号；原来当桌台记录号查，报「不存在」或给了别的桌）
    await lookB1(key);
    // 已经生效的编号作废不了：照样查回这张桌，人数还是改过的
    const drop = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/ops/${key}/abandon`, { type: 'table_state' });
    expect(drop.status, JSON.stringify(drop.body)).toBe(200);
    expect(drop.body).toMatchObject({ found: true, type: 'table_state', action: { eventId: null, tableId: table.B1, kind: 'edit' } });
    expect((await sessionOf('B1')).guests).toBe(4);
  });
  await step('换手牌：下第一单之前能换（看板写新手牌）；下过单 TAG_LOCKED；换成在别的桌开着的手牌 TAG_SEATED', async () => {
    const key = randomUUID();
    const r = await edit('B1', { visitId: visit.T005, tagCode: 'T005' }, { key });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await sessionOf('B1')).toMatchObject({ visitId: visit.T005, guestLabel: '手牌 T005' });
    await lookB1(key);
    // 桌台记录与开台各编各的号，撞上很常见：别的桌（A2）正好有一条与这次开台同号的清台记录，查回的仍是 B1
    const { id } = await sessionOf('B1');
    await ctx.sql`INSERT INTO table_events (id, table_id, kind, op_key, operator_id, business_date) VALUES (${id}, ${table.A2!}, 'clear', ${randomUUID()}, ${ctx.clerkId}, current_date) ON CONFLICT (id) DO NOTHING`;
    await ctx.sql`SELECT setval('table_events_id_seq', (SELECT max(id) FROM table_events))`;
    await lookB1(key);
    // 手牌 T003 在 A2 开着（清台那一组用例最后开的）
    expect(code(await edit('B1', { visitId: visit.T003, tagCode: 'T003' }))).toBe('TAG_SEATED');
    expect((await tagOrder('B1', 'T005')).status).toBe(200);
    expect(code(await edit('B1', { visitId: visit.T006, tagCode: 'T006' }))).toBe('TAG_LOCKED');
    // 下过单照样能改人数
    expect((await edit('B1', { guests: 5 })).body).toMatchObject({ guests: 5, tag: { code: 'T005' } });
  });
  await step('#643 审查 P1：换了手牌以后，拿换下来那张牌在这张桌下单拒绝（TABLE_TAG_CHANGED）', async () => {
    // B1 现在连着 T005（上一条换过来的）；T004 是换下来的那张
    expect(code(await tagOrder('B1', 'T004'))).toBe('TABLE_TAG_CHANGED');
  });
  await step('#643 审查 P1：换手牌与原来那张牌的第一单同时来，只成一样（原来那张牌的来访锁排队）', async () => {
    for (const tag of ['T007', 'T008']) {
      const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      visit[tag] = r.body.visits[0].id;
    }
    expect((await open('A1', { tag: 'T007' })).status).toBe(200);
    const sessionId = (await sessionOf('A1')).id;
    // 拿住原来那张牌（T007）的来访：两笔都排到锁后面，再放
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const holder = ctx.sql.begin(async (tx) => {
      await tx`SELECT id FROM visits WHERE id = ${visit.T007!} FOR UPDATE`;
      await held;
    });
    const editing = api(ctx.app, pad, 'POST', `/api/emenu/tables/${table.A1}/edit`, { clientKey: randomUUID(), pin, sessionId, visitId: visit.T008, tagCode: 'T008' });
    const ordering = tagOrder('A1', 'T007');
    await new Promise((r) => setTimeout(r, 300));
    release();
    await holder;
    const [e, o] = await Promise.all([editing, ordering]);
    const ok = [e.status === 200, o.status === 200];
    expect(ok.filter(Boolean), JSON.stringify([e.body, o.body])).toHaveLength(1);
    if (e.status === 200) expect(code(o)).toBe('TABLE_TAG_CHANGED');
    else expect(code(e)).toBe('TAG_LOCKED');
  });
  await step('拿上一拨客人那次开台的编号来改：拒绝（TABLE_CHANGED）', async () => {
    const old = (await sessionOf('B1')).id;
    expect((await clear('B1')).status).toBe(200);
    expect((await open('B1', { tag: 'T006' })).status).toBe(200);
    const r = await api(ctx.app, pad, 'POST', `/api/emenu/tables/${table.B1}/edit`, { clientKey: randomUUID(), pin, sessionId: old, guests: 9 });
    expect(code(r)).toBe('TABLE_CHANGED');
    expect((await sessionOf('B1')).visitId).toBe(visit.T006);
  });
  await step('两张桌对着换手牌：两张来访按编号一次锁，不互相等死；两边都还开着，都答 TAG_SEATED', async () => {
    const [b1, a2] = [await sessionOf('B1'), await sessionOf('A2')];
    expect([b1.visitId, a2.visitId, a2.status]).toEqual([visit.T006, visit.T003, 'open']);
    // 拿住两张来访：两笔都排到锁后面，再一起放（各锁各的旧手牌、再去等对方那张，就会等死一笔）
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const holder = ctx.sql.begin(async (tx) => {
      await tx`SELECT id FROM visits WHERE id IN ${tx([visit.T003!, visit.T006!])} ORDER BY id FOR UPDATE`;
      await held;
    });
    const swaps = [
      api(ctx.app, pad, 'POST', `/api/emenu/tables/${table.B1}/edit`, { clientKey: randomUUID(), pin, sessionId: b1.id, visitId: visit.T003, tagCode: 'T003' }),
      api(ctx.app, pad, 'POST', `/api/emenu/tables/${table.A2}/edit`, { clientKey: randomUUID(), pin, sessionId: a2.id, visitId: visit.T006, tagCode: 'T006' }),
    ];
    await new Promise((r) => setTimeout(r, 300));
    release();
    await holder;
    expect((await Promise.all(swaps)).map((r) => code(r))).toEqual(['TAG_SEATED', 'TAG_SEATED']);
  });
});

test('选桌页清自助桌、清台记成桌台记录（店主 2026-12-16 MU41，#661）', async ({ step }) => {
  const wrong = () => (pin === '000000' ? '111111' : '000000');
  await step('自助桌：选桌页给这次开台的编号（不算平板手牌开的台）；还有没上的菜不清，列出来，开台照旧开着', async () => {
    const s = await sessionOf('Z1');
    expect(s).toMatchObject({ kind: 'buffet', status: 'open' });
    const z = (await board()).Z1!;
    expect(z).toMatchObject({ state: 'dining', sessionId: s.id });
    expect(z.tablet).toBeUndefined();
    // 平板给自助桌下一单（自助桌的菜不收钱）：出品单排着、没上
    const o = await api(ctx.app, pad, 'POST', '/api/emenu/orders', {
      clientKey: randomUUID(),
      visitId: 0,
      tagCode: '',
      tableName: 'Z1',
      guests: 3,
      lines: [{ itemId: item['小炒肉'], quantity: 1 }],
      avoid: [],
      serve: null,
      customNote: '',
      expectedTotal: 5800,
      menuId: all.id,
    });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    const blocked = await clear('Z1');
    expect(blocked.status).toBe(409);
    expect(code(blocked)).toBe('BUFFET_UNSERVED');
    expect((blocked.body as { error: { message: string; details: { dishes: { name: string }[] } } }).error.details.dishes.map((d) => d.name)).toEqual(['小炒肉']);
    expect((blocked.body as { error: { message: string } }).error.message).toContain('收银桌台页');
    expect((await sessionOf('Z1')).status).toBe('open');
  });
  await step('菜上齐了：要点单密码；清了账单与开台一起结束（不生成结账单），记一条清台；按编号查回是这一条，原样重提拿回原结果', async () => {
    const s = await sessionOf('Z1');
    for (const k of await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_items WHERE table_session_id = ${s.id} AND status <> 'cancelled' ORDER BY id`) {
      for (const action of ['start', 'done', 'serve']) {
        const r = await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${k.id}/${action}`, {});
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      }
    }
    expect((await clear('Z1', { pin: wrong() })).status).toBe(403);
    const key = randomUUID();
    const r = await clear('Z1', { key });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ tableName: 'Z1' });
    const [after] = await ctx.sql<{ status: string; closeReason: string; closedBy: number }[]>`SELECT status, close_reason, closed_by FROM table_sessions WHERE id = ${s.id}`;
    expect(after).toEqual({ status: 'settled', closeReason: '自助桌清台', closedBy: ctx.clerkId });
    expect((await ctx.sql`SELECT status FROM bills WHERE id = ${s.billId}`)[0]!.status).toBe('settled');
    expect(await ctx.sql`SELECT 1 FROM checkout_bills WHERE bill_id = ${s.billId}`).toHaveLength(0);
    const ev = await ctx.sql<{ kind: string; sessionId: number; operatorId: number }[]>`SELECT kind, session_id, operator_id FROM table_events WHERE op_key = ${key}`;
    expect(ev).toEqual([{ kind: 'clear', sessionId: s.id, operatorId: ctx.clerkId }]);
    const look = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}`);
    expect(look.body).toMatchObject({ found: true, type: 'table_state', action: { tableId: table.Z1, kind: 'clear' } });
    // 原样重提：密码不对也拿回原结果，不多记一条
    const replay = await clear('Z1', { key, pin: wrong(), sessionId: s.id });
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body).toEqual({ tableName: 'Z1' });
    expect((await ctx.sql`SELECT count(*)::int AS n FROM table_events WHERE op_key = ${key}`)[0]!.n).toBe(1);
    expect((await board()).Z1).toMatchObject({ state: 'free' });
    expect(code(await clear('Z1', { sessionId: s.id }))).toBe('TABLE_CHANGED');
  });
  await step('收银开的自助桌也能在选桌页清；收银开的收费台不行', async () => {
    const z = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table.Z2, guests: 2 });
    expect(z.status, JSON.stringify(z.body)).toBe(200);
    expect(await sessionOf('Z2')).toMatchObject({ kind: 'buffet', status: 'open' });
    expect((await board()).Z2).toMatchObject({ state: 'dining', sessionId: (await sessionOf('Z2')).id });
    expect((await clear('Z2')).status).toBe(200);
    expect((await sessionOf('Z2')).status).toBe('settled');
    // 收费区新建一张桌，收银开台
    const c = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'C1', area: '大厅', seats: 4 });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    table.C1 = c.body.tables.find((t: { name: string }) => t.name === 'C1').id;
    const p = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table.C1, guests: 2 });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const s = await sessionOf('C1');
    expect(s.kind).toBe('regular');
    const b = (await board()).C1!;
    expect(b.state).toBe('cashier');
    expect(b.sessionId).toBeUndefined();
    expect(code(await clear('C1', { sessionId: s.id }))).toBe('TABLE_NOT_DINING');
    expect((await sessionOf('C1')).status).toBe('open');
  });
  await step('平板手牌开的台：清台也记成一条桌台清台，前台按编号查回的是它（#661）', async () => {
    const s = await sessionOf('A2');
    expect(s).toMatchObject({ kind: 'tag', status: 'open' });
    const key = randomUUID();
    const r = await clear('A2', { key });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ tableName: 'A2' });
    const ev = await ctx.sql<{ kind: string; sessionId: number }[]>`SELECT kind, session_id FROM table_events WHERE op_key = ${key}`;
    expect(ev).toEqual([{ kind: 'clear', sessionId: s.id }]);
    const look = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${key}`);
    expect(look.body).toMatchObject({ found: true, type: 'table_state', action: { tableId: table.A2, kind: 'clear' } });
  });
});

/**
 * 试营业前排查（2026-12-31）：平板刷手牌开的台，点单页给这张手牌点餐厅的菜要能点、带上这张桌；转了台没上的菜跟着换桌号。
 * 原来桌台页叫去点单页点、点单页又说要选桌台，两边互相推；转台以后菜还写着旧桌号，桌台页永远「待点菜 ¥0」
 */
describe('手牌开的台在点单页、桌台页、厨房屏上对得上（试营业前排查）', () => {
  const guest = async (tag: string) => (await api<DiningGuest>(ctx.app, ctx.clerk, 'GET', `/api/dining/guest?tag=${tag}`)).body;
  const deskOrder = (tag: string, names: string[], more: Record<string, unknown> = {}) =>
    api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', {
      clientKey: randomUUID(),
      visitId: visit[tag],
      lines: names.map((n) => ({ itemId: item[n], quantity: 1 })),
      expectedTotal: names.reduce((sum, n) => sum + price[n]!, 0),
      ...more,
    });
  const price: Record<string, number> = { 小炒肉: 5800, 柠檬茶: 1800 };
  const tile = async (name: string) => (await api<TablesBoard>(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body.tables.find((t) => t.name === name)!;
  const dishesOf = async (tag: string) => (await api<KitchenBoard>(ctx.app, ctx.clerk, 'GET', '/api/kitchen')).body.items.filter((k) => k.tagCode === tag);
  const detail = async (id: number) => (await api<TableSessionDetail>(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/sessions/${id}`)).body;

  beforeAll(async () => {
    for (const name of ['D1', 'D2', 'D3']) {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area: '大厅', seats: 4 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
    }
    const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '水吧' });
    const water = st.body.stations.find((s: { name: string }) => s.name === '水吧').id;
    const c = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '柠檬茶', category: '饮品', price: 1800 });
    item['柠檬茶'] = c.body.items.find((i: { name: string }) => i.name === '柠檬茶').id;
    await mapItems(ctx, [{ id: item['柠檬茶']!, stationId: water, slot: 'water:手作饮料' }]);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'S', from: 4, to: 6, width: 3, zone: 'male' })).status).toBe(200);
    for (const tag of ['S004', 'S005', 'S006']) {
      const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      visit[tag] = r.body.visits[0].id;
    }
  });

  it('点单页给这张手牌点：带上开着的那张桌，菜记在手牌上、出品单写哪张桌，桌台页看得到点了什么', async () => {
    expect((await open('D1', { tag: 'S004' })).status).toBe(200);
    const s = await sessionOf('D1');
    // 点单页找到这位客人时就知道他坐哪张桌
    expect((await guest('S004')).table).toMatchObject({ sessionId: s.id, name: 'D1', area: '大厅' });
    expect((await guest('S005')).table ?? null).toBeNull();
    const key = randomUUID();
    const r = await deskOrder('S004', ['小炒肉', '柠檬茶'], { clientKey: key, tagTable: s.id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 账只挂在这张手牌上，桌台账单还是空的
    const [b] = await ctx.sql<{ lineCount: number; amountCents: number }[]>`SELECT b.line_count, b.amount_cents FROM bills b JOIN visits v ON v.bill_id = b.id WHERE v.id = ${visit.S004!}`;
    expect(b).toMatchObject({ lineCount: 2, amountCents: 7600 });
    expect((await ctx.sql`SELECT line_count FROM bills WHERE id = ${s.billId}`)[0]!.lineCount).toBe(0);
    const made = await dishesOf('S004');
    expect(made.map((k) => [k.name, k.deliverTo, k.tagSessionId]).sort()).toEqual([
      ['小炒肉', 'D1', s.id],
      ['柠檬茶', 'D1', s.id],
    ]);
    // 桌台页：这张桌点了 2 道、¥58（柠檬茶是入场送的那一杯，不收钱），不再是「待点菜 ¥0」
    expect((await tile('D1')).session).toMatchObject({ kind: 'tag', tagCode: 'S004', lineCount: 2, amount: 5800, pendingDishes: 2 });
    const d = await detail(s.id);
    expect(d.lines.map((l) => l.name).sort()).toEqual(['小炒肉', '柠檬茶']);
    expect(d.pending.map((p) => p.name).sort()).toEqual(['小炒肉', '柠檬茶']);
    expect(d.amount).toBe(5800);
    // 原样重提拿回第一次的结果，不多记
    expect((await deskOrder('S004', ['小炒肉', '柠檬茶'], { clientKey: key, tagTable: s.id })).status).toBe(200);
    expect(await dishesOf('S004')).toHaveLength(2);
  });

  it('没带桌的老页面：单里有餐厅的菜照样带上这张桌；只点饮品的还是自己来取；没开台的手牌照旧要选桌；拿别人的开台来点拒绝', async () => {
    expect((await deskOrder('S004', ['小炒肉'])).status).toBe(200);
    expect((await dishesOf('S004')).filter((k) => k.name === '小炒肉').map((k) => k.deliverTo)).toEqual(['D1', 'D1']);
    expect((await deskOrder('S004', ['柠檬茶'])).status).toBe(200);
    expect(
      (await dishesOf('S004'))
        .filter((k) => k.name === '柠檬茶')
        .map((k) => k.deliverTo)
        .sort(),
    ).toEqual(['', 'D1']);
    const s = await sessionOf('D1');
    expect(code(await deskOrder('S005', ['小炒肉']))).toBe('TABLE_REQUIRED');
    expect(code(await deskOrder('S005', ['小炒肉'], { tagTable: s.id }))).toBe('TAG_TABLE_CHANGED');
    expect(await dishesOf('S005')).toEqual([]);
  });

  it('转台：没上的菜跟着换桌号（厨房屏、厨房单、桌台页），平板选桌页旧桌空出来；拿着旧桌号的平板再下的单也写新桌', async () => {
    const s = await sessionOf('D1');
    expect((await tagOrder('D1', 'S004')).status).toBe(200);
    const moved = await api<TableSessionDetail>(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${s.id}/move`, { toTableId: table.D2, reason: '客人要靠窗' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.lines).toHaveLength(4);
    const at = (await dishesOf('S004')).filter((k) => k.deliverTo);
    expect([...new Set(at.map((k) => k.deliverTo))]).toEqual(['D2']);
    expect((await tile('D2')).session).toMatchObject({ kind: 'tag', lineCount: 4, pendingDishes: 4 });
    expect((await tile('D1')).session).toBeNull();
    const [o] = await ctx.sql<
      { orderNo: string; stationId: number }[]
    >`SELECT order_no, station_id FROM kitchen_items WHERE visit_id = ${visit.S004!} AND item_id = ${item['小炒肉']!} ORDER BY id LIMIT 1`;
    const doc = await kitchenTicketDoc(
      ctx.sql,
      {
        storeId: 1,
        orderNo: o!.orderNo,
        kind: 'station',
        route: 'station',
        stationId: Number(o!.stationId),
        stationName: '中厨',
        stationIds: null,
        itemId: null,
        kitchenItemId: null,
        area: null,
        changeKind: null,
        changeLines: null,
        changeNote: null,
        createdAt: new Date(),
      },
      'manual',
    );
    expect(doc!.where).toBe('D2 桌 · 手牌 S004');
    const b = await board();
    expect(b.D1).toMatchObject({ state: 'free', tags: [] });
    expect(b.D2).toMatchObject({ state: 'dining', tags: ['··04'] });
    // 客人手里那台平板还写着旧桌号：再下的单也算这一桌的
    expect((await tagOrder('D1', 'S004')).status).toBe(200);
    expect((await tile('D2')).session).toMatchObject({ lineCount: 5 });
  });

  it('清了台以后：上一拨的菜不算到下一拨头上；拿着清掉的那次开台来点拒绝', async () => {
    const old = (await sessionOf('D2')).id;
    expect((await clear('D2')).status).toBe(200);
    expect(code(await deskOrder('S004', ['小炒肉'], { tagTable: old }))).toBe('TAG_TABLE_CHANGED');
    expect(code(await deskOrder('S004', ['小炒肉']))).toBe('TABLE_REQUIRED');
    expect((await open('D2', { tag: 'S006' })).status).toBe(200);
    expect((await tile('D2')).session).toMatchObject({ tagCode: 'S006', lineCount: 0, amount: 0, pendingDishes: 0 });
    // 厨房屏、上菜页认得出是上一拨的：开台号不同、那次已经清了
    expect((await dishesOf('S004')).filter((k) => k.deliverTo).every((k) => k.tagSessionId === old && k.tableCleared === true)).toBe(true);
  });
});

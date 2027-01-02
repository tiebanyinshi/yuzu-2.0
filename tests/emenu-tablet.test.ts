// 电子菜单第 E3 批前半（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 7 节，MU10、MU11、MU12、MU19、MU24）：
//   · 这一餐能选哪几份菜单：启用、管这一餐的（两段之间算下一段）；
//   · 选桌页：这份菜单所在位置的桌（包房不在），空闲 / 用餐中（平板开的自助桌、手牌在这张桌下过单的）/ 收银开的台；
//   · 平板带了菜单下单：照这份核对；不管这一餐的拒绝（MENU_ENDED），上一餐交给客人的桌 3 小时内照旧点完；停用的拒绝；别家店的当不存在。
// 全部是合成数据。

import { minuteOfDay } from '../src/shared/business-date';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DiningZonesAdmin } from '../src/shared/dining';
import { DEFAULT_MEAL_PERIODS, MEAL_PERIOD_KEYS, type MealPeriodKey } from '../src/shared/dining-meals';
import type { EmenuAdmin, EmenuMenu } from '../src/shared/emenu';
import { tabletMealAt, type EmenuMenuAdmin, type TabletMenus, type TabletTables } from '../src/shared/emenu-menus';
import { REPEAT_SEEN_HEADER } from '../src/shared/repeat-order';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
let pad: string;
const item: Record<string, number> = {};
const table: Record<string, number> = {};
const visit: Record<string, number> = {};
const TZ = 'Asia/Shanghai';

const mealAt = (d: Date) => tabletMealAt(DEFAULT_MEAL_PERIODS, minuteOfDay(d, TZ))!.key;
const zoneId = async (name: string) => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones.find((z) => z.name === name)!.id;
const adminMenus = async () => (await api<{ menus: EmenuMenuAdmin[] }>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu/menus')).body.menus;
const newMenu = async (name: string, body: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/menus', { name, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (await adminMenus()).find((m) => m.name === name)!;
};
const tablesOf = async (menuId: number) => api<TabletTables>(ctx.app, pad, 'GET', `/api/emenu/tables?menu=${menuId}`);
const order = (o: { table: string; tag?: string; menuId?: number; menuSince?: string; key?: string }) =>
  api(ctx.app, pad, 'POST', '/api/emenu/orders', {
    clientKey: o.key ?? randomUUID(),
    visitId: o.tag ? visit[o.tag] : 0,
    tagCode: o.tag ?? '',
    tableName: o.table,
    guests: 3,
    lines: [{ itemId: item['小炒肉'], quantity: 1 }],
    avoid: [],
    serve: null,
    customNote: '',
    expectedTotal: 5800,
    ...(o.menuId === undefined ? {} : { menuId: o.menuId }),
    ...(o.menuSince === undefined ? {} : { menuSince: o.menuSince }),
  });

let all: EmenuMenuAdmin;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'padtab', displayName: '大厅平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'padtab');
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
    ['8号', '大厅'],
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
  // T001 坐 A1，T002 坐 B1：下单就开台（MX3），一张手牌在收费区同时只开一张桌
  for (const tag of ['T001', 'T002']) {
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    visit[tag] = r.body.visits[0].id;
  }
});
afterAll(async () => ctx?.close());

describe('这一餐能选的菜单（MU10）', () => {
  it('只列启用、管这一餐的，按排序；停用的、不管这一餐的不列', async () => {
    const now = mealAt(new Date());
    const others = MEAL_PERIOD_KEYS.filter((k) => k !== now);
    await newMenu('别的餐', { allZones: true, periods: others });
    const hall = await newMenu('大厅这餐', { zoneIds: [await zoneId('大厅')], periods: [now], sortOrder: -5 });
    const off = await newMenu('停用的', { allZones: true, periods: [now] });
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/menus/${off.id}`, { ...off, active: false })).status).toBe(200);
    const r = await api<TabletMenus>(ctx.app, pad, 'GET', '/api/emenu/menus');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.meal?.key).toBe(now);
    expect(r.body.menus.map((m) => m.name)).toEqual(['大厅这餐', '全天']);
    expect(r.body.menus[0]!.id).toBe(hall.id);
  });
});

test('选桌页（MU12、MU19、MU24）', async ({ step }) => {
  await step('只列这份菜单所在位置的桌；空闲 / 用餐中（自助桌平板开的、手牌下过单的）/ 收银开的台', async () => {
    const hall = (await adminMenus()).find((m) => m.name === '大厅这餐')!;
    const onlyHall = await tablesOf(hall.id);
    expect(onlyHall.status, JSON.stringify(onlyHall.body)).toBe(200);
    expect(onlyHall.body.tables.map((t) => t.name).sort()).toEqual(['8号', 'A1', 'A2', 'B1']);
    // 自助桌 Z1 只填桌号下单（平板自动开台）；A1 手牌 T001 下单；A2 收银开台
    expect((await order({ table: 'Z1', menuId: all.id })).status).toBe(200);
    expect((await order({ table: 'A1', tag: 'T001', menuId: all.id })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table.A2, guests: 2 })).status).toBe(200);
    const r = await tablesOf(all.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const by = Object.fromEntries(r.body.tables.map((t) => [t.name, t]));
    expect(by.Z1).toMatchObject({ state: 'dining', buffet: true, guests: 3, orders: 1, group: 'Z' });
    // 手牌只露末两位、不给来访（#615 安全审查 P1：完整牌号与来访能往那张牌上记账）
    expect(by.A1).toMatchObject({ state: 'dining', buffet: false, guests: 3, orders: 1, tags: ['··01'] });
    expect(JSON.stringify(r.body)).not.toContain('T001');
    expect(JSON.stringify(r.body)).not.toContain('visitId');
    expect(by.A2).toMatchObject({ state: 'cashier', guests: 2 });
    expect(by.B1).toMatchObject({ state: 'free', tags: [], orders: 0 });
    expect(by['8号']!.group).toBe('其他');
  });
  await step('接着点用餐中的桌：服务员输点单密码才给这张桌的手牌（不管后台开没开点单密码）；收银开的台、空桌不给', async () => {
    const resume = (name: string, pin?: string) => api(ctx.app, pad, 'POST', `/api/emenu/tables/${table[name]}/resume`, pin === undefined ? {} : { pin });
    expect((await resume('A1')).status).toBe(400);
    const pin = (await api(ctx.app, ctx.owner, 'POST', `/api/staff/${ctx.clerkId}/order-pin`)).body.pin as string;
    const wrong = pin === '000000' ? '111111' : '000000';
    expect(code(await resume('A1', wrong))).toBe('PIN_INVALID');
    const ok = await resume('A1', pin);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ tableName: 'A1', buffet: false, guests: 3, tags: [{ visitId: visit.T001, code: 'T001' }] });
    expect((await resume('Z1', pin)).body).toMatchObject({ tableName: 'Z1', buffet: true, guests: 3, tags: [] });
    expect(code(await resume('A2', pin))).toBe('TABLE_CASHIER_OPENED');
    expect(code(await resume('B1', pin))).toBe('TABLE_NOT_DINING');
  });
  await step('没选菜单 400；别家店的、不存在的菜单 404', async () => {
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/tables')).status).toBe(400);
    expect((await tablesOf(999999)).status).toBe(404);
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/menu?menu=999999')).status).toBe(404);
  });
});

test('带菜单下单（MU10）', async ({ step }) => {
  await step('平板读菜单带着这一餐；按选的菜单显示', async () => {
    const m = await api<EmenuMenu>(ctx.app, pad, 'GET', `/api/emenu/menu?menu=${all.id}`);
    expect(m.status).toBe(200);
    expect(m.body.meal).toBe(mealAt(new Date()));
    expect(m.body.categories.map((c) => c.name)).toContain('热菜');
    // 每份菜单的氛围大图（2026-12-16）：欢迎页按这一项取版面里这份菜单的图
    expect(m.body.menuId).toBe(all.id);
  });
  await step('菜单不管这一餐：拒绝（请服务员选这一餐的菜单）；停用的拒绝', async () => {
    const other = (await adminMenus()).find((m) => m.name === '别的餐')!;
    const r = await order({ table: 'B1', tag: 'T002', menuId: other.id });
    expect(code(r), JSON.stringify(r.body)).toBe('MENU_ENDED');
    const off = (await adminMenus()).find((m) => m.name === '停用的')!;
    expect(code(await order({ table: 'B1', tag: 'T002', menuId: off.id }))).toBe('MENU_STOPPED');
    expect((await order({ table: 'B1', tag: 'T002', menuId: 999999 })).status).toBe(404);
  });
  await step('上一餐交给客人的桌：3 小时内照旧点完这一单；超过 3 小时的不收', async () => {
    const now = new Date();
    const before = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const was = mealAt(before);
    if (was === mealAt(now)) return; // 两个小时前与现在是同一餐（这个时刻测不出来，换个时刻跑的那一轮测）
    const last = await newMenu(`上一餐${was}`, { allZones: true, periods: [was as MealPeriodKey] });
    // 这份菜单不管这一餐，但这张桌是那一餐交出去的：收（菜单上没排菜，核对到菜单上没这道菜为止）
    const ok = await order({ table: 'B1', tag: 'T002', menuId: last.id, menuSince: before.toISOString() });
    expect(code(ok)).not.toBe('MENU_ENDED');
    const old = new Date(now.getTime() - 4 * 60 * 60 * 1000).toISOString();
    expect(code(await order({ table: 'B1', tag: 'T002', menuId: last.id, menuSince: old }))).toBe('MENU_ENDED');
  });
  await step('旧平板不带菜单：照以前自动挑的那份（排在最前、管这一餐的）', async () => {
    const hall = (await adminMenus()).find((m) => m.name === '大厅这餐')!;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/menus/${hall.id}`, { ...hall, active: false })).status).toBe(200);
    const r = await order({ table: 'B1', tag: 'T002' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });
  await step('防并发 BK7：别处刚给这张手牌点过同样的，平板下单先问；带着看过的明细再下才入账；不带请求头的（断网补单）照常', async () => {
    const lines = [{ itemId: item['小炒肉'], quantity: 1 }];
    const byClerk = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visit.T002}/charges`, { clientKey: randomUUID(), lines, expectedTotal: 5800 });
    expect(byClerk.status, JSON.stringify(byClerk.body)).toBe(200);
    const send = async (seen: string) => {
      const body = { clientKey: randomUUID(), visitId: visit.T002, tagCode: 'T002', tableName: 'B1', guests: 3, lines, avoid: [], serve: null, customNote: '', expectedTotal: 5800 };
      const res = await ctx.app.inject({ method: 'POST', url: '/api/emenu/orders', headers: { cookie: pad, [REPEAT_SEEN_HEADER]: seen }, payload: body });
      return { status: res.statusCode, body: res.json() };
    };
    const ask = await send('0');
    expect([ask.status, ask.body.error?.code], JSON.stringify(ask.body)).toEqual([409, 'REPEAT_ORDER']);
    // 平板自己刚才那一份是同一处点的，不算；只问店员点的那一份
    expect(ask.body.error.details.repeats.map((r: { by: string; name: string }) => [r.by, r.name])).toEqual([['测试店员', '小炒肉']]);
    expect((await send(String(ask.body.error.details.repeats[0].lineId))).status).toBe(200);
    expect((await order({ table: 'B1', tag: 'T002' })).status).toBe(200);
  });
});

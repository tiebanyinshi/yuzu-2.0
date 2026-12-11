// 菜单配置第 3a 批（店主 2026-12-10 MC8、MC11、MC12、MC16，docs/MENU_CONFIG.md 第 3.5、3.8 节）：
//   · 后台「分类在哪能点」：读写权限（餐饮设置的人能改、店员不能）、没设过的按默认、「收钱，记手牌」这一批还不能选、审计；
//   · 桌台点单按桌所在分区核对：收费分区设成「不能」的分类整笔拒绝；自助分区没设过的和以前一样（BUFFET_DISH_NOT_RESTAURANT），
//     设成「免费」的水吧也能点、照样折成 0；平板刷手牌、填了收费分区桌号的单同样核对；只刷手牌的单不看分区；
//   · 按餐段卖：勾了餐段的不在餐段里整笔拒绝、写明哪几餐和起止，点单页菜单标停售；全天随时能点；
//   · 「餐厅点单必须填桌号」：开着时点单页只刷手牌的单不能点餐厅的菜，水吧、送到客房的照常；关着和以前一样。
// 餐段按「现在」往前、往后挪出来，不依赖跑用例的时刻。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { minuteOfDay } from '../src/shared/business-date';
import { DEFAULT_MEAL_PERIODS } from '../src/shared/dining-meals';
import { slotKey, type DiningMenu, type DiningZonesAdmin } from '../src/shared/dining';
import type { DishRow, DishesBoard } from '../src/shared/dishes';
import type { EmenuAdmin } from '../src/shared/emenu';
import type { CategoryRulesAdmin } from '../src/shared/menu-rules';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let lead: string;
let pad: string;
let tagNo = 0;
const item: Record<string, number> = {};
const table: Record<string, number> = {};

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
/** 现在往后挪 delta 分钟（一天里的第几分钟，绕回零点） */
const at = (delta: number) => (((minuteOfDay(new Date(), ctx.config.timezone) + delta) % 1440) + 1440) % 1440;
const rulesPut = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', body);
const matrix = async (cookie = ctx.owner) => (await api<CategoryRulesAdmin>(ctx.app, cookie, 'GET', '/api/admin/dining/categories')).body;
const zoneId = async (name: string) => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones.find((z) => z.name === name)!.id;
const setCells = async (zone: string, cells: Record<string, string>, cookie = ctx.owner) => {
  const id = await zoneId(zone);
  const cur = await matrix();
  const z = cur.zones.find((x) => x.id === id)!;
  // 整列提交：没写的格子带上现在显示的值（与页面一样）
  const all = Object.fromEntries(cur.slots.map((s) => [s.key, cur.rules[id]?.[s.key] ?? (z.buffet && s.outlet !== 'restaurant' ? 'off' : 'on')]));
  return api<CategoryRulesAdmin>(ctx.app, cookie, 'PUT', '/api/admin/dining/categories', { zones: [{ zoneId: id, cells: { ...all, ...cells } }] });
};
const open = async (tableId: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.id as number;
};
const tableOrder = (sessionId: number, lines: { itemId: number; quantity: number }[], expectedTotal: number) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal });
const enter = async () => {
  tagNo += 1;
  const tag = `M${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { id: r.body.visits[0].id as number, tag };
};
const wristOrder = (visitId: number, lines: { itemId: number; quantity: number }[], expectedTotal: number, extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines, expectedTotal, ...extra });
const board = async () => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body;
const dishOf = async (name: string) => (await board()).dishes.find((d) => d.name === name)!;
const updateDish = (d: DishRow, patch: Record<string, unknown>) =>
  api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${d.id}`, {
    clientKey: randomUUID(),
    rev: d.rev,
    name: d.name,
    category: d.category,
    slot: slotKey(d),
    stationId: d.stationId,
    imageId: d.imageId,
    methods: d.methods,
    addons: [],
    combo: [],
    ...patch,
  });
const menu = async () => (await api<DiningMenu>(ctx.app, ctx.clerk, 'GET', '/api/dining/menu')).body;

beforeAll(async () => {
  ctx = await setup();
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('role_permissions', ${ctx.sql.json({ backoffice: { add: ['dining.settings'], remove: [] } })})
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  await createStaff(ctx.sql, { username: 'menulead', displayName: '餐饮负责人', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  lead = await login(ctx.app, 'menulead');
  await createStaff(ctx.sql, { username: 'pad3a', displayName: '大厅平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'pad3a');
  expect((await rulesPut({ enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' });
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  for (const [name, price, slot] of [
    ['小炒肉', 5800, 'restaurant:餐饮'],
    ['红烧肉', 6800, 'restaurant:餐饮'],
    ['杨枝甘露', 3800, 'water:手作饮料'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, category: '餐饮', slot, stationId, prices: { standard: price } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    item[name] = r.body.dish.id;
  }
  for (const [name, area] of [
    ['D1', '大厅'],
    ['D2', '大厅'],
    ['D3', '大厅'],
    ['E1', '2 楼'],
    ['Z1', '自助区'],
    ['Z2', '自助区'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
  const zid = await zoneId('自助区');
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${zid}`, { name: '自助区', active: true, buffet: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx.close());

describe('后台「分类在哪能点」', () => {
  it('列出分区与点单分类，没设过的为空（按默认）；餐饮设置的人能读能改，店员读写都不行', async () => {
    const m = await matrix();
    expect(m.zones.map((z) => z.name)).toEqual(expect.arrayContaining(['大厅', '2 楼', '自助区']));
    expect(m.zones.find((z) => z.name === '自助区')!.buffet).toBe(true);
    expect(m.slots.map((s) => s.key)).toEqual(expect.arrayContaining(['restaurant:餐饮', 'restaurant:酒水', 'water:手作饮料', 'fruit']));
    expect(m.rules).toEqual({});
    expect(m.updatedAt).toBeNull();
    expect((await api(ctx.app, lead, 'GET', '/api/admin/dining/categories')).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/dining/categories')).status).toBe(403);
    expect((await setCells('2 楼', { 'water:手作饮料': 'off' }, ctx.clerk)).status).toBe(403);
    const ok = await setCells('2 楼', { 'water:手作饮料': 'off' }, lead);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const id = await zoneId('2 楼');
    expect(ok.body.rules[id]!['water:手作饮料']).toBe('off');
    expect(ok.body.rules[id]!['restaurant:餐饮']).toBe('on');
    expect(ok.body.updatedBy).toBe('餐饮负责人');
    const [audit] = await ctx.sql<{ summary: string }[]>`SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'dining_category_rules_saved' ORDER BY id DESC LIMIT 1`;
    expect(audit!.summary).toBe('分类在哪能点：2 楼 · 水吧 · 手作饮料：能 → 不能');
  });

  it('「收钱，记手牌」这一批还不能选；分类、分区、值不对的拒绝；同一分区交两次拒绝', async () => {
    expect(code(await setCells('自助区', { 'water:手作饮料': 'charge' }))).toBe('ACCESS_NOT_READY');
    expect((await setCells('自助区', { 'water:不存在': 'on' })).status).toBe(400);
    expect((await setCells('自助区', { 'water:手作饮料': 'maybe' })).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/categories', { zones: [{ zoneId: 999999, cells: {} }] })).status).toBe(404);
    const id = await zoneId('大厅');
    expect(
      (
        await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/categories', {
          zones: [
            { zoneId: id, cells: {} },
            { zoneId: id, cells: {} },
          ],
        })
      ).status,
    ).toBe(400);
    // 自助区没设过，还是空的
    expect((await matrix()).rules[await zoneId('自助区')]).toBeUndefined();
  });
});

describe('桌台点单按分区核对', () => {
  it('收费分区设成「不能」的分类整笔拒绝、写明哪道菜在哪个分区不能点；能点的照常；别的分区不受影响', async () => {
    const s = await open(table.E1!);
    const r = await tableOrder(
      s,
      [
        { itemId: item['小炒肉']!, quantity: 1 },
        { itemId: item['杨枝甘露']!, quantity: 1 },
      ],
      9600,
    );
    expect(r.status).toBe(422);
    expect(code(r)).toBe('DISH_NOT_IN_ZONE');
    expect(r.body.error.message).toBe('「杨枝甘露」在「2 楼」不能点（「餐饮设置 → 分类在哪能点」里设的），请换一道菜');
    expect((await ctx.sql`SELECT count(*)::int AS n FROM bill_lines l JOIN table_sessions s ON s.bill_id = l.bill_id WHERE s.id = ${s}`)[0]!.n).toBe(0);
    expect((await tableOrder(s, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800)).status).toBe(200);
    const d = await open(table.D1!);
    expect((await tableOrder(d, [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800)).status).toBe(200);
  });

  it('只刷手牌的单不看分区（同一道菜照常点）', async () => {
    const v = await enter();
    expect((await wristOrder(v.id, [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800)).status).toBe(200);
  });

  it('自助分区：没设过的和以前一样只点餐厅的菜；设成「免费」的水吧能点、照样折成 0；餐厅设成「不能点」的拒绝', async () => {
    const s = await open(table.Z1!);
    const before = await tableOrder(s, [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800);
    expect(code(before)).toBe('BUFFET_DISH_NOT_RESTAURANT');
    expect(before.body.error.message).toBe('「杨枝甘露」不是餐厅的菜，自助桌不能点（要收钱的请记到客人的手牌上）');

    expect((await setCells('自助区', { 'water:手作饮料': 'on', 'restaurant:酒水': 'off' })).status).toBe(200);
    const ok = await tableOrder(
      s,
      [
        { itemId: item['杨枝甘露']!, quantity: 1 },
        { itemId: item['小炒肉']!, quantity: 1 },
      ],
      9600,
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const lines = await ctx.sql<{ name: string; amount: number; final: number | null; rule: string | null }[]>`
      SELECT l.name, l.amount, d.final_amount AS final, d.rule FROM bill_lines l
      JOIN table_sessions s ON s.bill_id = l.bill_id
      LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active'
      WHERE s.id = ${s} AND l.status = 'active' ORDER BY l.id`;
    expect(lines.map((l) => [l.name, Number(l.amount), l.final === null ? null : Number(l.final), l.rule])).toEqual([
      ['杨枝甘露', 3800, 0, 'buffet'],
      ['小炒肉', 5800, 0, 'buffet'],
    ]);

    expect((await setCells('自助区', { 'restaurant:餐饮': 'off' })).status).toBe(200);
    const no = await tableOrder(s, [{ itemId: item['红烧肉']!, quantity: 1 }], 6800);
    expect(code(no)).toBe('DISH_NOT_IN_ZONE');
    expect(no.body.error.message).toContain('「红烧肉」在「自助区」不能点');
    expect((await setCells('自助区', { 'restaurant:餐饮': 'on' })).status).toBe(200);
  });

  it('关掉分区的自助开关：开着的自助桌照旧按自助算；新开的台按收费分区算（设过「免费」的按「能」）', async () => {
    const s = await open(table.Z2!);
    const zid = await zoneId('自助区');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${zid}`, { name: '自助区', active: true, buffet: false })).status).toBe(200);
    const r = await tableOrder(s, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [line] = await ctx.sql<{ final: number | null }[]>`
      SELECT d.final_amount AS final FROM bill_lines l JOIN table_sessions s ON s.bill_id = l.bill_id
      LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active' WHERE s.id = ${s} ORDER BY l.id DESC LIMIT 1`;
    expect(Number(line!.final)).toBe(0);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${zid}`, { name: '自助区', active: true, buffet: true })).status).toBe(200);
  });
});

describe('平板刷手牌、填了桌号的单', () => {
  beforeAll(async () => {
    const admin = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: (await admin()).rulesRev, enabled: true })).status).toBe(200);
    const dishIds: number[] = [];
    for (const name of ['小炒肉', '杨枝甘露']) {
      const r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name, specs: [{ itemId: item[name] }] });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      dishIds.push(r.body.dishes.find((d) => d.name === name)!.id);
    }
    const cat = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '全天' });
    const c = cat.body.categories.find((x) => x.name === '全天')!;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${c.id}/pages`, { version: c.version, pages: [{ layout: 'trio_row', dishIds }] })).status).toBe(200);
  });
  const tablet = (v: { id: number; tag: string }, tableName: string, lines: { itemId: number; quantity: number }[], total: number) =>
    api(ctx.app, pad, 'POST', '/api/emenu/orders', {
      clientKey: randomUUID(),
      visitId: v.id,
      tagCode: v.tag,
      tableName,
      guests: 2,
      lines,
      avoid: [],
      serve: null,
      customNote: '',
      expectedTotal: total,
    });

  it('桌在收费分区：按这个分区能点的分类核对；别的分区照常', async () => {
    const v = await enter();
    const no = await tablet(v, 'E1', [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800);
    expect(code(no)).toBe('DISH_NOT_IN_ZONE');
    expect((await tablet(v, 'D2', [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800)).status).toBe(200);
  });
});

describe('按餐段卖', () => {
  beforeAll(async () => {
    // 午餐包住现在，晚餐在 2 小时后，早餐、夜宵也都不包住现在
    const mealPeriods = DEFAULT_MEAL_PERIODS.map((p) => {
      const w = { breakfast: [300, 360], lunch: [-60, 60], dinner: [120, 180], supper: [200, 260] }[p.key] as [number, number];
      return { ...p, start: at(w[0]), end: at(w[1]) };
    });
    const r = await rulesPut({ mealPeriods });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('勾了晚餐的现在点不了：菜单标停售、写起止，手牌和桌台都整笔拒绝；改成午餐就能点；全天随时能点', async () => {
    const d = await dishOf('红烧肉');
    const saved = await updateDish(d, { salePeriods: ['dinner'] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((saved.body.dish as DishRow).salePeriods).toEqual(['dinner']);
    const m = (await menu()).dishes.find((x) => x.id === d.id)!;
    expect(m).toMatchObject({ salePeriods: ['dinner'], saleWindows: [{ start: at(120), end: at(180) }], offSale: true });

    const v = await enter();
    const r = await wristOrder(v.id, [{ itemId: d.id, quantity: 1 }], 6800);
    expect(r.status).toBe(409);
    expect(code(r)).toBe('DISH_NOT_ON_SALE');
    // 晚餐设在「现在起 2–3 小时」：本地 21 点到 22 点跑的时候跨过零点，起止写成「23:02–次日 00:02」（windowText 的写法）
    expect(r.body.error.message).toMatch(/^「红烧肉」只在晚餐卖（\d\d:\d\d–(次日 )?\d\d:\d\d），现在点不了，请换一道菜$/);
    const s = await open(table.D2!);
    expect(code(await tableOrder(s, [{ itemId: d.id, quantity: 1 }], 6800))).toBe('DISH_NOT_ON_SALE');

    expect((await updateDish(await dishOf('红烧肉'), { salePeriods: ['lunch', 'dinner'] })).status).toBe(200);
    expect((await menu()).dishes.find((x) => x.id === d.id)).toMatchObject({ offSale: false });
    expect((await wristOrder(v.id, [{ itemId: d.id, quantity: 1 }], 6800)).status).toBe(200);

    const all = await updateDish(await dishOf('红烧肉'), { salePeriods: ['all'] });
    expect(all.status).toBe(200);
    const shown = (await menu()).dishes.find((x) => x.id === d.id)!;
    expect(shown.salePeriods).toEqual(['all']);
    expect(shown).not.toHaveProperty('offSale');
    // 审计写了改了什么
    const [audit] = await ctx.sql<{ summary: string }[]>`SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'dish_saved' AND detail->>'summary' LIKE '%售卖餐段%' ORDER BY id LIMIT 1`;
    expect(audit?.summary).toContain('售卖餐段 不按餐段（看售卖时段） → 晚餐');
  });

  it('改回不按餐段（null）照旧看售卖时段；餐段写错了拒绝', async () => {
    const back = await updateDish(await dishOf('红烧肉'), { salePeriods: null });
    expect(back.status).toBe(200);
    expect((back.body.dish as DishRow).salePeriods).toBeNull();
    expect((await menu()).dishes.find((x) => x.name === '红烧肉')).not.toHaveProperty('salePeriods');
    expect((await updateDish(await dishOf('红烧肉'), { salePeriods: ['teatime'] })).status).toBe(400);
  });
});

describe('餐厅点单必须填桌号', () => {
  it('关着（默认）和以前一样；开着时只刷手牌的单不能点餐厅的菜，水吧照常、选了桌台照常；关掉恢复', async () => {
    const v = await enter();
    expect((await wristOrder(v.id, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800)).status).toBe(200);
    expect((await api(ctx.app, lead, 'PUT', '/api/admin/dining/rules', { requireTable: true })).status).toBe(200);
    const no = await wristOrder(
      v.id,
      [
        { itemId: item['小炒肉']!, quantity: 1 },
        { itemId: item['杨枝甘露']!, quantity: 1 },
      ],
      9600,
    );
    expect(no.status).toBe(422);
    expect(code(no)).toBe('TABLE_REQUIRED');
    expect(no.body.error.message).toBe('「小炒肉」是餐厅的菜，要选桌台再点（餐饮设置里开着「餐厅点单必须填桌号」）');
    expect((await wristOrder(v.id, [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800)).status).toBe(200);
    // 选了桌台点照常
    const s = await open(table.D3!);
    expect((await tableOrder(s, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800)).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { requireTable: false })).status).toBe(200);
    expect((await wristOrder(v.id, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800)).status).toBe(200);
  });
});

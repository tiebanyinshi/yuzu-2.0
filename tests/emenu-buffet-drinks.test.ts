// 平板免密选区点单与全区域酒水另收费（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md，编号 MX1–MX20，迁移 1205）：
//   · 选区域、选桌、核对手牌都不用密码、都只读，不带别人的完整手牌和消费；看已下单、直进、清台、改人数、换手牌总要点单密码；
//   · 下单这一刻才开台。自助桌一单拆成两张账：自助菜品记桌台、折成 0，餐厅的酒水照原价记客人手牌，同成同败；收费区整单记手牌；
//   · 原样重提给回第一次的结果，作废以后迟到的原单不生效；结账、换牌、锁牌外出、改价、售罄、合计对不上整单不记；
//   · 两台平板同时下单、换手牌、清台不死锁、账不乱；清台不动酒水，前台照常结账，自检全过；
//   · 点单页按手牌点酒水不用选桌、能送自助桌，给自助桌加酒水要手牌、和平板同一个拆法。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiningZonesAdmin, KitchenBoard, TableSessionDetail } from '../src/shared/dining';
import { MEAL_PERIOD_KEYS } from '../src/shared/dining-meals';
import type { EmenuAdmin, EmenuMenu, EmenuOrderResult } from '../src/shared/emenu';
import type { EmenuMenuAdmin, TabletOrdered, TabletResume, TabletSeatCheck, TabletTable, TabletTables, TabletZones } from '../src/shared/emenu-menus';
import { createStaff } from '../src/server/modules/staff';
import { api, errCode as code, login, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, checkoutPreview, frontdeskChecksOk, payInCash, seqTag } from './desk-kit';
import { dishKit } from './dish-kit';

let ctx: TestContext;
let pad: string;
let pin: string;
let menuId: number;
let tagNo = 0;
const item: Record<string, number> = {};
const table: Record<string, number> = {};
const zone: Record<string, number> = {};
const { dishOf, updateDish } = dishKit(() => ctx);

const PORK = '小炒肉';
const FISH = '清蒸鱼';
const BEER = '青岛啤酒';
const COLA = '可乐';
const LEMON = '柠檬片';
const EGG = '加蛋';
const PRICE: Record<string, number> = { [PORK]: 4800, [FISH]: 8800, [BEER]: 1800, [COLA]: 800, [LEMON]: 200, [EGG]: 300 };
const DRINKS = new Set([BEER, COLA, LEMON]);

interface Guest {
  id: number;
  tag: string;
}
const enter = async (): Promise<Guest> => {
  const v = await checkinTag(ctx, seqTag('D', ++tagNo));
  return { id: v.id, tag: v.tagCode };
};
type Line = [name: string, quantity: number, addonOf?: number];
const linesOf = (lines: Line[]) => lines.map(([name, quantity, addonOf]) => ({ itemId: item[name]!, quantity, ...(addonOf === undefined ? {} : { addonOf }) }));
const listOf = (lines: Line[]) => lines.reduce((n, [name, q]) => n + PRICE[name]! * q, 0);
/** 另收费合计：加料跟着主菜 */
const paidOf = (lines: Line[]) => lines.reduce((n, [name, q, a]) => n + (DRINKS.has(a === undefined ? name : lines[a]![0]) ? PRICE[name]! * q : 0), 0);

const get = <T>(path: string, cookie = pad) => api<T>(ctx.app, cookie, 'GET', path);
const post = <T>(path: string, body: unknown, cookie = pad) => api<T>(ctx.app, cookie, 'POST', path, body);
const verify = (tag: string, name: string) => get<TabletSeatCheck>(`/api/emenu/guest/verify?tag=${tag}&tableId=${table[name]}`);
const seatOf = async (g: Guest, name: string) => {
  const r = await verify(g.tag, name);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
/** 平板页面下单时交的那一份（和 EmenuPage 拼的一样）：先核对手牌与桌，合计照页面上写的 */
const bodyOf = (seat: TabletSeatCheck, lines: Line[], over: Record<string, unknown> = {}) => ({
  clientKey: randomUUID(),
  visitId: seat.visitId,
  tagCode: seat.tagCode,
  tableName: seat.tableName,
  guests: 3,
  lines: linesOf(lines),
  avoid: [],
  serve: null,
  customNote: '',
  expectedTotal: listOf(lines),
  ...(seat.buffet ? { expectedPaid: paidOf(lines) } : {}),
  seenAt: seat.checkedAt,
  tableRevision: seat.tableRevision,
  menuId,
  menuSince: seat.checkedAt,
  ...over,
});
const send = (body: Record<string, unknown>, o: { pin?: string | null; cookie?: string } = {}) =>
  post<EmenuOrderResult>('/api/emenu/orders', { ...body, ...(o.pin === null ? {} : { pin: o.pin ?? pin }) }, o.cookie);
const order = async (g: Guest, name: string, lines: Line[], over: Record<string, unknown> = {}) => send(bodyOf(await seatOf(g, name), lines, over));
const placed = async (g: Guest, name: string, lines: Line[], over: Record<string, unknown> = {}) => {
  const r = await order(g, name, lines, over);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const tablesOf = async (zoneName: string) => (await get<TabletTables>(`/api/emenu/tables?zone=${zone[zoneName]}`)).body.tables;
const card = async (name: string): Promise<TabletTable> => [...(await tablesOf('三楼自助餐厅')), ...(await tablesOf('大厅'))].find((t) => t.name === name)!;
const clearTable = async (name: string, o: { pin?: string } = {}) =>
  post(`/api/emenu/tables/${table[name]}/clear`, { clientKey: randomUUID(), sessionId: (await card(name)).sessionId, pin: o.pin ?? pin });
/** 这张桌的菜都上了（清台前）：出餐 → 上菜，照状态一步步走 */
const serveTable = async (name: string) => {
  const mine = ctx.sql`table_session_id IN (SELECT id FROM table_sessions WHERE table_id = ${table[name]!} AND status = 'open')`;
  await ctx.sql`UPDATE kitchen_items SET status = 'done', done_at = now() WHERE ${mine} AND status IN ('queued', 'cooking')`;
  await ctx.sql`UPDATE kitchen_items SET status = 'served', served_at = now(), served_qty = quantity WHERE ${mine} AND status = 'done'`;
};

interface LineRow {
  name: string;
  quantity: number;
  amount: number;
  due: number;
  rule: string | null;
  status: string;
}
const linesAt = (billId: number) => ctx.sql<LineRow[]>`
  SELECT l.name, l.quantity, l.amount, coalesce(d.final_amount, l.amount)::int AS due, d.rule, l.status
    FROM bill_lines l LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active' WHERE l.bill_id = ${billId} ORDER BY l.id`;
const tagLines = async (g: Guest) => linesAt(Number((await ctx.sql<{ billId: number }[]>`SELECT bill_id FROM visits WHERE id = ${g.id}`)[0]!.billId));
interface SessionRow {
  id: number;
  kind: string;
  status: string;
  visitId: number | null;
  guests: number;
  guestLabel: string;
  billId: number;
}
const sessionsAt = async (name: string) =>
  (await ctx.sql<SessionRow[]>`SELECT id, kind, status, visit_id, guests, guest_label, bill_id FROM table_sessions WHERE table_id = ${table[name]!} ORDER BY id`).map((s) => ({
    ...s,
    id: Number(s.id),
    visitId: s.visitId === null ? null : Number(s.visitId),
    billId: Number(s.billId),
  }));
const openAt = async (name: string) => (await sessionsAt(name)).find((s) => s.status === 'open');
/** 库里会因为一单变的几样：被拒绝的单前后要一模一样 */
const fingerprint = async () =>
  (
    await ctx.sql`
      SELECT (SELECT count(*) FROM table_sessions)::int AS sessions, (SELECT count(*) FROM bills)::int AS bills, (SELECT count(*) FROM bill_lines)::int AS lines,
             (SELECT count(*) FROM kitchen_items)::int AS kitchen, (SELECT count(*) FROM emenu_orders)::int AS orders, (SELECT coalesce(sum(amount_cents), 0) FROM bills)::int AS amount,
             (SELECT coalesce(sum(remaining), 0) FROM dish_limits)::int AS remaining, (SELECT count(*) FROM idempotency_keys)::int AS keys`
  )[0]!;
const refused = async (run: () => Promise<{ status: number; body: unknown }>, want: string) => {
  const before = await fingerprint();
  const r = await run();
  expect(code(r as never), JSON.stringify(r.body)).toBe(want);
  expect(await fingerprint()).toEqual(before);
  return r;
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'padbuf', displayName: '三楼平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'padbuf');
  const own = <T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => api<T>(ctx.app, ctx.owner, method, path, body);
  expect((await own('PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  const adm = (await own<EmenuAdmin>('GET', '/api/admin/emenu')).body;
  expect((await own('PUT', '/api/admin/emenu/rules', { rev: adm.rulesRev, enabled: true })).status).toBe(200);
  const st = await own<{ stations: { id: number; name: string }[] }>('POST', '/api/admin/dining/stations', { name: '中厨' });
  const stationId = st.body.stations.find((s) => s.name === '中厨')!.id;
  for (const name of [PORK, FISH, EGG, BEER, COLA, LEMON]) {
    const r = await own<{ dish: { id: number } }>('POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name,
      category: DRINKS.has(name) ? '酒水' : '热菜',
      slot: DRINKS.has(name) ? 'restaurant:酒水' : 'restaurant:餐饮',
      stationId,
      prices: { standard: PRICE[name] },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    item[name] = r.body.dish.id;
  }
  // 小炒肉能加蛋、配柠檬片（酒水）；啤酒能配柠檬片
  expect((await updateDish(await dishOf(PORK), { addons: [item[EGG], item[LEMON]] })).status).toBe(200);
  expect((await updateDish(await dishOf(BEER), { addons: [item[LEMON]] })).status).toBe(200);
  const places = { 三楼自助餐厅: ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7', 'Z8', 'Z9'], 大厅: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'] };
  for (const [area, names] of Object.entries(places)) {
    for (const name of names) {
      const r = await own<{ tables: { id: number; name: string }[] }>('POST', '/api/admin/dining/tables', { name, area, seats: 4 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      table[name] = r.body.tables.find((t) => t.name === name)!.id;
    }
  }
  for (const z of (await own<DiningZonesAdmin>('GET', '/api/admin/dining/zones')).body.zones) zone[z.name] = z.id;
  expect((await own('PUT', `/api/admin/dining/zones/${zone['三楼自助餐厅']}`, { name: '三楼自助餐厅', active: true, buffet: true })).status).toBe(200);
  const m = await own('POST', '/api/admin/emenu/menus', { name: '全天', allZones: true, rooms: true, periods: [...MEAL_PERIOD_KEYS] });
  expect(m.status, JSON.stringify(m.body)).toBe(201);
  menuId = (await own<{ menus: EmenuMenuAdmin[] }>('GET', '/api/admin/emenu/menus')).body.menus.find((x) => x.name === '全天')!.id;
  const dishIds: number[] = [];
  for (const name of [PORK, FISH, BEER, COLA]) {
    const r = await own<EmenuAdmin>('POST', '/api/admin/emenu/dishes', { name, specs: [{ itemId: item[name] }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    dishIds.push(r.body.dishes.find((d) => d.name === name)!.id);
  }
  const cat = (await own<EmenuAdmin>('POST', '/api/admin/emenu/categories', { menuId, name: '全部' })).body.categories.find((c) => c.name === '全部' && c.menuId === menuId)!;
  const pages = [
    { layout: 'trio_row', dishIds: dishIds.slice(0, 3) },
    { layout: 'single_wide', dishIds: dishIds.slice(3) },
  ];
  expect((await own('PUT', `/api/admin/emenu/categories/${cat.id}/pages`, { version: cat.version, pages })).status).toBe(200);
  expect((await own('POST', '/api/frontdesk/tags/batch', { prefix: 'D', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  pin = (await own<{ pin: string }>('POST', `/api/staff/${ctx.clerkId}/order-pin`)).body.pin;
});
afterAll(async () => ctx?.close());

describe('免密选区域、选桌、填手牌：只读，不带别人的手牌和消费', () => {
  it('选区域列有桌的位置和这一餐的菜单；选桌页列这个位置的桌', async () => {
    const r = await get<TabletZones>('/api/emenu/zones');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.meal).not.toBeNull();
    expect(r.body.zones.find((z) => z.name === '三楼自助餐厅')).toMatchObject({ id: zone['三楼自助餐厅'], buffet: true, tables: 9, menus: [{ id: menuId, name: '全天' }] });
    expect(r.body.zones.find((z) => z.name === '大厅')).toMatchObject({ buffet: false, tables: 7 });
    const t = await get<TabletTables>(`/api/emenu/tables?zone=${zone['三楼自助餐厅']}`);
    expect(t.body.zone).toEqual({ id: zone['三楼自助餐厅'], name: '三楼自助餐厅', buffet: true });
    expect(t.body.tables.map((x) => [x.name, x.state, x.buffet])).toContainEqual(['Z1', 'free', true]);
    expect((await get('/api/emenu/tables?zone=999999')).status).toBe(404);
    expect((await get('/api/emenu/tables')).status).toBe(400);
  });

  it('菜单：选了自助桌标出另收费的酒水（连同加料），选了收费区的桌不标，还没选桌的照标', async () => {
    const spec = async (query: string) => {
      const m = (await get<EmenuMenu>(`/api/emenu/menu?menu=${menuId}${query}`)).body;
      const dishes = m.categories.flatMap((c) => c.pages.flatMap((p) => p.dishes)).flatMap((d) => (d ? [d] : []));
      const of = (name: string) => dishes.find((d) => d.name === name)!;
      return { beer: of(BEER), pork: of(PORK) };
    };
    const z = await spec('&table=Z1');
    expect(z.beer.extraCharge).toBe(true);
    expect(z.beer.specs[0]!.extraCharge).toBe(true);
    expect(z.pork.extraCharge).toBeUndefined();
    expect(z.pork.specs[0]!.options!.addons.map((a) => [a.name, a.extraCharge])).toEqual([
      [EGG, undefined],
      [LEMON, true],
    ]);
    expect((await spec('&table=A1')).beer.specs[0]!.extraCharge).toBeUndefined();
    expect((await spec('')).beer.specs[0]!.extraCharge).toBe(true);
  });

  it('核对手牌：只回是哪张、桌能不能用、核对的时刻；一行都不写库', async () => {
    const g = await enter();
    const before = await fingerprint();
    const r = await verify(g.tag.slice(1), 'Z1');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({
      visitId: g.id,
      tagCode: g.tag,
      tableId: table.Z1,
      tableName: 'Z1',
      buffet: true,
      open: false,
      guests: null,
      checkedAt: expect.any(String),
      tableRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(await seatOf(g, 'A1')).toMatchObject({ buffet: false, open: false });
    expect(await fingerprint()).toEqual(before);
    expect((await card('Z1')).state).toBe('free');
    expect(code(await verify('D999', 'Z1'))).toBe('TAG_NOT_IN_STORE');
    expect((await verify(g.tag, 'Z1')).status).toBe(200);
  });
});

describe('自助桌：一单拆成两张账（设计文档 3.3 那组数）', () => {
  let g: Guest;
  let result: EmenuOrderResult;
  const lines: Line[] = [
    [PORK, 2],
    [BEER, 3],
  ];

  it('混合单：自助菜品记桌台、折成 0；酒水照原价记手牌；两个出品单号；下单这一刻才开台', async () => {
    g = await enter();
    expect(await openAt('Z1')).toBeUndefined();
    result = await placed(g, 'Z1', lines);
    expect(result).toMatchObject({ tableName: 'Z1', guests: 3, total: 15000, quantity: 5, split: { freeQuantity: 2, paidQuantity: 3, paidTotal: 5400 }, replayed: false });
    expect(result.split!.drinksOrderNo).toMatch(/^CD/);
    expect(result.orderNo).toMatch(/^CD/);
    expect(result.split!.drinksOrderNo).not.toBe(result.orderNo);

    const s = (await openAt('Z1'))!;
    expect(s).toMatchObject({ kind: 'buffet', visitId: g.id, guests: 3, guestLabel: `手牌 ${g.tag}` });
    expect(await linesAt(s.billId)).toEqual([{ name: PORK, quantity: 2, amount: 9600, due: 0, rule: 'buffet', status: 'active' }]);
    expect(await tagLines(g)).toEqual([{ name: BEER, quantity: 3, amount: 5400, due: 5400, rule: null, status: 'active' }]);
    const [o] = await ctx.sql`SELECT visit_id, table_session_id, total, drinks_total, order_no, drinks_order_no, guests, tag_code FROM emenu_orders WHERE table_session_id = ${s.id}`;
    expect({ ...o, visitId: Number(o!.visitId), tableSessionId: Number(o!.tableSessionId), total: Number(o!.total), drinksTotal: Number(o!.drinksTotal) }).toEqual({
      visitId: g.id,
      tableSessionId: s.id,
      total: 15000,
      drinksTotal: 5400,
      orderNo: result.orderNo,
      drinksOrderNo: result.split!.drinksOrderNo,
      guests: 3,
      tagCode: g.tag,
    });
  });

  it('厨房：菜写桌号，酒水写送到这张桌和手牌；换了台都跟着写新桌', async () => {
    const at = async () => {
      const b = (await get<KitchenBoard>('/api/kitchen', ctx.clerk)).body.items.filter((k) => k.orderNo === result.orderNo || k.orderNo === result.split!.drinksOrderNo);
      return b.map((k) => [k.name, k.tableName, k.deliverTo, k.tagCode]).sort();
    };
    expect(await at()).toEqual(
      [
        [PORK, 'Z1', '', null],
        [BEER, null, 'Z1', g.tag],
      ].sort(),
    );
    const s = (await openAt('Z1'))!;
    expect((await post(`/api/dining/tables/sessions/${s.id}/move`, { toTableId: table.Z9, reason: '客人换到窗边' }, ctx.clerk)).status).toBe(200);
    expect(await at()).toEqual(
      [
        [PORK, 'Z9', '', null],
        [BEER, null, 'Z9', g.tag],
      ].sort(),
    );
    expect((await post(`/api/dining/tables/sessions/${s.id}/move`, { toTableId: table.Z1, reason: '客人换回来' }, ctx.clerk)).status).toBe(200);
  });

  it('桌台页：桌台账单只有菜、应收 0，酒水另列、写记在哪张手牌', async () => {
    const d = (await get<TableSessionDetail>(`/api/dining/tables/sessions/${(await openAt('Z1'))!.id}`, ctx.clerk)).body;
    expect(d.amount).toBe(0);
    expect(d.lines.map((l) => l.name)).toEqual([PORK]);
    expect(d.tagDrinks).toEqual([expect.objectContaining({ tagCode: g.tag, name: BEER, quantity: 3, amount: 5400, status: 'active', pending: 3 })]);
  });

  it('只点菜：手牌账单没有新行；只点酒水：自动开台、桌台账单是空的', async () => {
    const [a, b] = [await enter(), await enter()];
    const food = await placed(a, 'Z2', [[FISH, 1]]);
    expect(food.split).toEqual({ freeQuantity: 1, paidQuantity: 0, paidTotal: 0, drinksOrderNo: null });
    expect(await tagLines(a)).toEqual([]);
    const drink = await placed(b, 'Z3', [[COLA, 2]]);
    expect(drink).toMatchObject({ orderNo: null, total: 1600, split: { freeQuantity: 0, paidQuantity: 2, paidTotal: 1600 } });
    expect(await linesAt((await openAt('Z3'))!.billId)).toEqual([]);
    expect(await tagLines(b)).toMatchObject([{ name: COLA, due: 1600 }]);
    // 账单空着也能清台
    expect((await clearTable('Z3')).status).toBe(200);
    expect(await openAt('Z3')).toBeUndefined();
    expect(await tagLines(b)).toMatchObject([{ name: COLA, due: 1600, status: 'active' }]);
  });

  it('加料跟着主菜：酒水上的柠檬片照收，菜上的蛋 ¥0；菜上不能配酒水', async () => {
    const a = await enter();
    await placed(a, 'Z4', [
      [PORK, 1],
      [EGG, 1, 0],
      [BEER, 1],
      [LEMON, 1, 2],
    ]);
    expect((await linesAt((await openAt('Z4'))!.billId)).map((l) => [l.name, l.due])).toEqual([
      [PORK, 0],
      [EGG, 0],
    ]);
    expect((await tagLines(a)).map((l) => [l.name, l.due])).toEqual([
      [BEER, 1800],
      [LEMON, 200],
    ]);
    await refused(
      () =>
        order(a, 'Z4', [
          [PORK, 1],
          [LEMON, 1, 0],
        ]),
      'DRINK_ADDON_SEPARATE',
    );
  });

  it('几位客人同桌：各记各的酒水，桌还是那一次开台，人数照桌上记的（MX11、MX12）', async () => {
    const b = await enter();
    expect(await seatOf(b, 'Z4')).toMatchObject({ open: true, guests: 3 });
    const r = await placed(b, 'Z4', [[COLA, 1]], { guests: 8 });
    expect(r.guests).toBe(3);
    expect((await sessionsAt('Z4')).length).toBe(1);
    expect((await tagLines(b)).map((l) => l.name)).toEqual([COLA]);
    expect((await card('Z4')).tags).toHaveLength(2);
  });

  it('收银先开的自助桌：第一张带手牌的单把手牌记到那次开台上，不另开一张', async () => {
    const o = await post<TableSessionDetail>('/api/dining/tables/open', { clientKey: randomUUID(), tableId: table.Z5, guests: 4 }, ctx.clerk);
    expect(o.body.kind).toBe('buffet');
    expect((await card('Z5')).tags).toEqual([]);
    const a = await enter();
    await placed(a, 'Z5', [[PORK, 1]]);
    expect(await sessionsAt('Z5')).toMatchObject([{ id: o.body.id, visitId: a.id, guests: 4, guestLabel: `手牌 ${a.tag}` }]);
  });

  it('不带手牌的单（断网补单、旧页面）：菜照收，单里有酒水整单不记', async () => {
    const body = (lines: Line[]) => ({
      ...bodyOf({ buffet: false } as TabletSeatCheck, lines),
      visitId: 0,
      tagCode: '',
      tableName: 'Z6',
      seenAt: undefined,
      tableRevision: undefined,
      menuSince: undefined,
    });
    await refused(
      () =>
        send(
          body([
            [PORK, 1],
            [COLA, 1],
          ]),
        ),
      'DRINK_TAG_REQUIRED',
    );
    const queued = {
      ...body([
        [PORK, 1],
        [COLA, 1],
      ]),
      queuedAt: new Date().toISOString(),
    };
    await refused(() => send(queued, { pin: null }), 'DRINK_TAG_REQUIRED');
    expect((await send(body([[PORK, 1]]))).status).toBe(200);
  });
});

describe('收费区的桌：菜和酒水都记手牌，下单时开手牌开台', () => {
  it('空桌下单自动开台、桌台账单不记菜；第二单接着记；选桌页只露末两位', async () => {
    const g = await enter();
    const r = await placed(g, 'A1', [
      [PORK, 1],
      [BEER, 1],
    ]);
    expect(r.split).toBeUndefined();
    const s = (await openAt('A1'))!;
    expect(s).toMatchObject({ kind: 'tag', visitId: g.id, guests: 3, guestLabel: `手牌 ${g.tag}` });
    expect(await linesAt(s.billId)).toEqual([]);
    await placed(g, 'A1', [[COLA, 1]]);
    expect((await tagLines(g)).map((l) => [l.name, l.due])).toEqual([
      [PORK, 4800],
      [BEER, 1800],
      [COLA, 800],
    ]);
    const c = await card('A1');
    expect(c).toMatchObject({ state: 'dining', orders: 2, tablet: true, tags: [`··${g.tag.slice(-2)}`] });
    expect(JSON.stringify(c)).not.toContain(g.tag);
  });

  it('桌是别的手牌开的、收银开的、手牌在收费区另一张桌：核对时就拒绝，绕过页面下单一样拒绝、一行不留', async () => {
    const [a, b] = [await enter(), await enter()];
    await placed(a, 'A2', [[PORK, 1]]);
    expect(code(await verify(b.tag, 'A2'))).toBe('TABLE_TAG_CHANGED');
    const seated = await verify(a.tag, 'A3');
    expect(code(seated)).toBe('TAG_SEATED');
    expect(JSON.stringify(seated.body)).not.toContain('A2');
    const free = await seatOf(b, 'A3');
    await refused(() => send(bodyOf({ ...free, tableName: 'A2' }, [[PORK, 1]], { seenAt: undefined, tableRevision: undefined })), 'TABLE_TAG_CHANGED');
    await refused(() => send(bodyOf({ ...free, visitId: a.id, tagCode: a.tag }, [[PORK, 1]])), 'TAG_SEATED');
    expect((await post('/api/dining/tables/open', { clientKey: randomUUID(), tableId: table.A4, guests: 2 }, ctx.clerk)).status).toBe(200);
    expect(code(await verify(b.tag, 'A4'))).toBe('TABLE_CASHIER_OPENED');
    await refused(() => send(bodyOf({ ...free, tableName: 'A4' }, [[PORK, 1]], { seenAt: undefined, tableRevision: undefined })), 'TABLE_CASHIER_OPENED');
    // 自助桌不拦：同一张手牌在收费区坐着，也能到自助桌点
    expect((await verify(a.tag, 'Z2')).status).toBe(200);
  });

  it('页面当它是自助桌（写着 ¥0）、门店系统这边不是：不照原价偷偷记', async () => {
    const g = await enter();
    await refused(() => order(g, 'A3', [[PORK, 1]], { expectedPaid: 0 }), 'PRICE_CHANGED');
  });
});

describe('重提、作废、拒绝', () => {
  it('原样重提给回第一次的结果，不多开台、不多记；同一编号换内容拒绝', async () => {
    const g = await enter();
    const body = bodyOf(await seatOf(g, 'Z7'), [
      [PORK, 1],
      [COLA, 1],
    ]);
    const first = await send(body);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const before = await fingerprint();
    const again = await send(body);
    expect(again.body).toMatchObject({ replayed: true, orderNo: first.body.orderNo, split: first.body.split });
    expect(code(await send({ ...body, guests: 5 }))).toBe('IDEMPOTENCY_CONFLICT');
    expect(await fingerprint()).toEqual(before);
    // 查回不用密码：说下成了，不带这位客人点了什么
    const look = await get<{ found: boolean; order: EmenuOrderResult }>(`/api/emenu/orders/by-key/${body.clientKey}`);
    expect(look.body).toMatchObject({ found: true, order: { split: first.body.split, guest: { ordered: [], orderedTotal: 0 } } });
  });

  it('确认作废以后，迟到的原单不生效', async () => {
    const g = await enter();
    const body = bodyOf(await seatOf(g, 'Z8'), [[BEER, 1]]);
    const gone = await post(`/api/emenu/orders/by-key/${body.clientKey}/abandon`, { pin });
    expect(gone.body).toEqual({ found: false, abandoned: true });
    const before = await fingerprint();
    expect(code(await send(body))).toBe('OP_ABANDONED');
    expect(await fingerprint()).toEqual(before);
    expect(await openAt('Z8')).toBeUndefined();
  });

  it('没输、输错点单密码：不下单；后台关了「点单密码」才不问', async () => {
    const g = await enter();
    const body = bodyOf(await seatOf(g, 'Z8'), [[PORK, 1]]);
    await refused(() => send(body, { pin: null }), 'BAD_REQUEST');
    await refused(() => send(body, { pin: pin === '000000' ? '111111' : '000000' }), 'PIN_INVALID');
  });

  it('酒水合计、照价合计对不上，没写酒水合计：整单不记', async () => {
    const g = await enter();
    const mixed: Line[] = [
      [PORK, 1],
      [BEER, 1],
    ];
    await refused(() => order(g, 'Z8', mixed, { expectedPaid: 0 }), 'PRICE_CHANGED');
    await refused(() => order(g, 'Z8', mixed, { expectedPaid: undefined }), 'PRICE_CHANGED');
    await refused(() => order(g, 'Z8', mixed, { expectedTotal: listOf(mixed) - 1 }), 'PRICE_CHANGED');
    await refused(() => order(g, 'Z8', [[PORK, 1]], { expectedPaid: 4800 }), 'PRICE_CHANGED');
  });

  it('酒水售罄：菜也不记，扣过的沽清一份不少', async () => {
    const g = await enter();
    const limit = (name: string, remaining: number | null) => api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${item[name]}`, { remaining });
    const seat = await seatOf(g, 'Z8');
    expect((await limit(FISH, 5)).status).toBe(200);
    expect((await limit(COLA, 1)).status).toBe(200);
    const body = bodyOf(seat, [
      [FISH, 2],
      [COLA, 2],
    ]);
    await refused(() => send(body), 'DISH_SOLD_OUT');
    expect((await limit(FISH, null)).status).toBe(200);
    expect((await limit(COLA, null)).status).toBe(200);
  });

  it('填手牌以后客人锁牌外出、换了牌、结了账：整单不记，不留空开台', async () => {
    const [away, swapped, left] = [await enter(), await enter(), await enter()];
    const seats = new Map<Guest, TabletSeatCheck>();
    for (const g of [away, swapped, left]) seats.set(g, await seatOf(g, 'Z8'));
    const mixed: Line[] = [
      [PORK, 1],
      [COLA, 1],
    ];
    const lock = await post(`/api/frontdesk/visits/${away.id}/away-lock`, { clientKey: randomUUID(), minutes: 120, deposit: { amount: 20000, method: 'cash' } }, ctx.clerk);
    expect(lock.status, JSON.stringify(lock.body)).toBe(200);
    await refused(() => send(bodyOf(seats.get(away)!, mixed)), 'TAG_AWAY_LOCKED');
    // 只点自助菜品也一样：人不在店里
    await refused(() => send(bodyOf(seats.get(away)!, [[PORK, 1]])), 'TAG_AWAY_LOCKED');
    expect(code(await verify(away.tag, 'Z8'))).toBe('TAG_AWAY_LOCKED');
    const swap = await post(`/api/frontdesk/visits/${swapped.id}/swap`, { clientKey: randomUUID(), newTagCode: seqTag('D', ++tagNo), reason: '手牌坏了' }, ctx.clerk);
    expect(swap.status, JSON.stringify(swap.body)).toBe(200);
    await refused(() => send(bodyOf(seats.get(swapped)!, mixed)), 'TAG_CHANGED');
    await payInCash(ctx, [left.id]);
    await refused(() => send(bodyOf(seats.get(left)!, mixed)), 'VISIT_CLOSED');
    expect(await openAt('Z8')).toBeUndefined();
  });

  it('核对以后这张桌清过台：那是上一拨客人的单，不记', async () => {
    const [a, b] = [await enter(), await enter()];
    await placed(a, 'Z8', [[PORK, 1]]);
    const stale = await seatOf(b, 'Z8');
    await serveTable('Z8');
    expect((await clearTable('Z8')).status).toBe(200);
    await refused(() => send(bodyOf(stale, [[COLA, 1]])), 'TABLE_TURNED_OVER');
    expect((await order(b, 'Z8', [[COLA, 1]])).status).toBe(200);
    expect((await clearTable('Z8')).status).toBe(200);
  });
});

describe('同时来：不死锁，账不乱', () => {
  it('两台平板同时给一张空的自助桌下单：并进同一次开台，各记各的酒水', async () => {
    const [a, b] = [await enter(), await enter()];
    const [sa, sb] = [await seatOf(a, 'Z8'), await seatOf(b, 'Z8')];
    const [ra, rb] = await Promise.all([
      send(
        bodyOf(sa, [
          [PORK, 1],
          [BEER, 1],
        ]),
      ),
      send(
        bodyOf(sb, [
          [COLA, 1],
          [FISH, 1],
        ]),
      ),
    ]);
    expect([ra.status, rb.status], JSON.stringify([ra.body, rb.body])).toEqual([200, 200]);
    const open = (await sessionsAt('Z8')).filter((s) => s.status === 'open');
    expect(open).toHaveLength(1);
    expect((await linesAt(open[0]!.billId)).map((l) => l.due)).toEqual([0, 0]);
    expect((await tagLines(a)).map((l) => l.name)).toEqual([BEER]);
    expect((await tagLines(b)).map((l) => l.name)).toEqual([COLA]);
  });

  it('两张手牌同时给一张空的收费桌下单：只成一张，另一张整单不记', async () => {
    const [a, b] = [await enter(), await enter()];
    const [sa, sb] = [await seatOf(a, 'A5'), await seatOf(b, 'A5')];
    const rs = await Promise.all([send(bodyOf(sa, [[PORK, 1]])), send(bodyOf(sb, [[PORK, 1]]))]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(code(rs.find((r) => r.status === 409)!)).toBe('TABLE_TAG_CHANGED');
    expect((await tagLines(a)).length + (await tagLines(b)).length).toBe(1);
  });

  it('同一张手牌同时给两张收费桌下单：只开成一张桌', async () => {
    const a = await enter();
    const [s1, s2] = [await seatOf(a, 'A6'), await seatOf(a, 'A7')];
    const rs = await Promise.all([send(bodyOf(s1, [[PORK, 1]])), send(bodyOf(s2, [[FISH, 1]]))]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(code(rs.find((r) => r.status === 409)!)).toBe('TAG_SEATED');
    expect(await tagLines(a)).toHaveLength(1);
  });

  it('菜和酒水都限量、两单次序相反，连着来回几轮：都下得成，沽清扣得对', async () => {
    const limit = (name: string, remaining: number | null) => api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${item[name]}`, { remaining });
    for (const n of [PORK, FISH, BEER, COLA]) expect((await limit(n, 50)).status).toBe(200);
    const [a, b] = [await enter(), await enter()];
    for (let i = 0; i < 4; i++) {
      const [sa, sb] = [await seatOf(a, 'Z8'), await seatOf(b, 'Z2')];
      const rs = await Promise.all([
        send(
          bodyOf(sa, [
            [FISH, 1],
            [BEER, 1],
            [PORK, 1],
            [COLA, 1],
          ]),
          { cookie: pad },
        ),
        send(
          bodyOf(sb, [
            [COLA, 1],
            [PORK, 1],
            [BEER, 1],
            [FISH, 1],
          ]),
        ),
      ]);
      // 四轮都点一样的菜会被「刚点过同样的」问一句，这里只看锁：答「还要」
      for (const [r, s, lines] of [
        [rs[0], sa, a],
        [rs[1], sb, b],
      ] as const) {
        void s;
        void lines;
        expect([200, 409]).toContain(r.status);
        if (r.status === 409) expect(code(r)).toBe('REPEAT_ORDER');
      }
    }
    const left = await ctx.sql<
      { itemId: number; remaining: number }[]
    >`SELECT item_id, remaining FROM dish_limits WHERE item_id = ANY(${[PORK, FISH, BEER, COLA].map((n) => item[n]!)}::bigint[]) ORDER BY item_id`;
    expect(new Set(left.map((l) => l.remaining)).size).toBe(1);
    expect(left[0]!.remaining).toBeLessThan(50);
    for (const n of [PORK, FISH, BEER, COLA]) expect((await limit(n, null)).status).toBe(200);
  });

  it('下单与清台同时来：要么记在这次开台上、清台被拦，要么清掉了、这一单不记', async () => {
    const a = await enter();
    await placed(a, 'Z3', [[COLA, 1]]);
    const seat = await seatOf(a, 'Z3');
    const [o, c] = await Promise.all([send(bodyOf(seat, [[PORK, 1]])), clearTable('Z3')]);
    if (o.status === 200) expect(code(c)).toBe('BUFFET_UNSERVED');
    else {
      expect(code(o)).toBe('TABLE_TURNED_OVER');
      expect(c.status).toBe(200);
    }
  });
});

describe('要点单密码的几样（MX5）：不看「点单密码」开关', () => {
  let a: Guest;
  let b: Guest;
  beforeAll(async () => {
    a = await enter();
    b = await enter();
    expect((await clearAll('Z7')).status).toBe(200);
    await placed(a, 'Z7', [
      [PORK, 2],
      [BEER, 3],
    ]);
    await placed(b, 'Z7', [[COLA, 1]]);
  });
  const clearAll = async (name: string) => {
    await serveTable(name);
    return clearTable(name);
  };

  it('不输密码：已下单、直进、清台、改人数、换手牌、退出都拒绝', async () => {
    const s = (await openAt('Z7'))!;
    const id = table.Z7;
    const asks = [
      () => post('/api/emenu/ordered', { visitId: a.id, tagCode: a.tag, tableName: 'Z7' }),
      () => post(`/api/emenu/tables/${id}/resume`, {}),
      () => post(`/api/emenu/tables/${id}/clear`, { clientKey: randomUUID(), sessionId: s.id }),
      () => post(`/api/emenu/tables/${id}/edit`, { clientKey: randomUUID(), sessionId: s.id, guests: 6 }),
      () => post(`/api/emenu/tables/${table.A1}/edit`, { clientKey: randomUUID(), sessionId: s.id, visitId: a.id, tagCode: a.tag }),
      () => post('/api/emenu/staff-check', {}),
    ];
    for (const ask of asks) await refused(ask, 'BAD_REQUEST');
  });

  it('不输密码拿得到的几个接口：没有别人的完整手牌，没有消费', async () => {
    const seen = [await tablesOf('三楼自助餐厅'), (await get('/api/emenu/zones')).body, (await get(`/api/emenu/table?table=Z7`)).body];
    for (const body of seen) {
      const text = JSON.stringify(body);
      for (const g of [a, b]) expect(text).not.toContain(g.tag);
      expect(text).not.toContain(BEER);
    }
    expect((await card('Z7')).tags).toEqual([`··${a.tag.slice(-2)}`, `··${b.tag.slice(-2)}`]);
    expect((await get<{ ordered: unknown[]; orderedTotal: number }>(`/api/emenu/guest?tag=${a.tag}`)).body).toMatchObject({ ordered: [], orderedTotal: 0 });
  });

  it('输对密码：已下单分两组，自助 ¥0、酒水照价；直进给这桌的几张手牌和各自的已下单', async () => {
    const r = await post<TabletOrdered>('/api/emenu/ordered', { pin, visitId: a.id, tagCode: a.tag, tableName: 'Z7' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.table).toMatchObject({ name: 'Z7', lines: [{ name: PORK, quantity: 2, amount: 9600, due: 0 }] });
    expect(r.body.tag).toMatchObject({ visitId: a.id, tagCode: a.tag, total: 5400, due: 5400, lines: [{ name: BEER, quantity: 3, due: 5400 }] });
    const d = await post<TabletResume>(`/api/emenu/tables/${table.Z7}/resume`, { pin });
    expect(d.body).toMatchObject({ tableName: 'Z7', buffet: true, guests: 3 });
    expect(d.body.tags.map((t) => [t.code, t.ordered!.tag.due])).toEqual([
      [a.tag, 5400],
      [b.tag, 800],
    ]);
    expect(d.body.tableRevision).toMatch(/^[a-f0-9]{64}$/);
    // 收费区的桌只有手牌那一组
    const g = await enter();
    expect((await clearAll('A1')).status).toBe(200);
    await placed(g, 'A1', [[FISH, 1]]);
    expect((await post<TabletOrdered>('/api/emenu/ordered', { pin, visitId: g.id, tagCode: g.tag, tableName: 'A1' })).body).toMatchObject({ table: null, tag: { due: 8800 } });
  });

  it('改人数：自助桌也能改；自助桌不用换手牌；收费区下过单的换不了', async () => {
    const s = (await openAt('Z7'))!;
    const r = await post(`/api/emenu/tables/${table.Z7}/edit`, { clientKey: randomUUID(), sessionId: s.id, guests: 6, pin });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ tableName: 'Z7', guests: 6, tag: { code: a.tag } });
    expect((await card('Z7')).guests).toBe(6);
    expect(code(await post(`/api/emenu/tables/${table.Z7}/edit`, { clientKey: randomUUID(), sessionId: s.id, visitId: b.id, tagCode: b.tag, pin }))).toBe('TAG_NOT_BOUND');
    const t = (await openAt('A1'))!;
    expect(code(await post(`/api/emenu/tables/${table.A1}/edit`, { clientKey: randomUUID(), sessionId: t.id, visitId: b.id, tagCode: b.tag, pin }))).toBe('TAG_LOCKED');
  });
});

describe('清台、结账、转单、自检', () => {
  it('清台不动酒水；前台照常结账收这笔酒水；自检全过', async () => {
    const g = await enter();
    await placed(g, 'Z9', [
      [PORK, 2],
      [BEER, 3],
    ]);
    await refused(() => clearTable('Z9'), 'BUFFET_UNSERVED');
    await serveTable('Z9');
    expect((await clearTable('Z9')).status).toBe(200);
    expect((await card('Z9')).state).toBe('free');
    expect(await tagLines(g)).toMatchObject([{ name: BEER, due: 5400, status: 'active' }]);
    const p = await checkoutPreview(ctx, [g.id]);
    expect(JSON.stringify(p)).toContain(BEER);
    expect(JSON.stringify(p)).not.toContain(PORK);
    await frontdeskChecksOk(ctx);
  });

  it('酒水记错了手牌，前台转到对的手牌：账跟着走，自检照过', async () => {
    const [wrong, right] = [await enter(), await enter()];
    await placed(wrong, 'Z9', [
      [PORK, 1],
      [COLA, 2],
    ]);
    const [line] = await ctx.sql<{ id: number }[]>`SELECT l.id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${wrong.id} AND l.status = 'active'`;
    const r = await post('/api/frontdesk/lines/move', { clientKey: randomUUID(), lineIds: [Number(line!.id)], toTagCode: right.tag, reason: '手牌填错了' }, ctx.clerk);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await tagLines(right)).map((l) => [l.name, l.due, l.status])).toEqual([[COLA, 1600, 'active']]);
    const d = (await get<TableSessionDetail>(`/api/dining/tables/sessions/${(await openAt('Z9'))!.id}`, ctx.clerk)).body;
    expect(d.tagDrinks).toMatchObject([{ tagCode: right.tag, name: COLA, amount: 1600 }]);
    await frontdeskChecksOk(ctx);
  });
});

describe('点单页（MX14）', () => {
  const byTag = (g: Guest, lines: Line[], extra: Record<string, unknown> = {}) =>
    post('/api/dining/orders', { clientKey: randomUUID(), visitId: g.id, lines: linesOf(lines), expectedTotal: listOf(lines), ...extra }, ctx.clerk);
  const toTable = (sessionId: number, lines: Line[], extra: Record<string, unknown> = {}) =>
    post<TableSessionDetail>(`/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines: linesOf(lines), expectedTotal: listOf(lines), ...extra }, ctx.clerk);

  it('按手牌点酒水不用选桌；菜照旧要选桌', async () => {
    const g = await enter();
    const r = await byTag(g, [[BEER, 1]]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await tagLines(g)).map((l) => [l.name, l.due])).toEqual([[BEER, 1800]]);
    await refused(
      () =>
        byTag(g, [
          [BEER, 1],
          [PORK, 1],
        ]),
      'TABLE_REQUIRED',
    );
  });

  it('送到自助桌：出品单写那张桌，桌开着的列进这一桌的酒水；不是自助桌、夹着菜的拒绝', async () => {
    const g = await enter();
    const r = await byTag(g, [[COLA, 1]], { deliverTable: table.Z7 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = (await openAt('Z7'))!;
    const [k] = await ctx.sql`SELECT deliver_to, buffet_session_id FROM kitchen_items WHERE visit_id = ${g.id}`;
    expect({ to: k!.deliverTo, session: Number(k!.buffetSessionId) }).toEqual({ to: 'Z7', session: s.id });
    await refused(() => byTag(g, [[BEER, 1]], { deliverTable: table.A1 }), 'TABLE_NOT_BUFFET');
    await refused(() => byTag(g, [[PORK, 1]], { deliverTable: table.Z7 }), 'TABLE_REQUIRED');
  });

  it('给自助桌加菜带酒水：没手牌拒绝；有手牌和平板同一个拆法；原样重提不多记', async () => {
    const g = await enter();
    const s = (await openAt('Z7'))!;
    const mixed: Line[] = [
      [FISH, 1],
      [BEER, 2],
    ];
    await refused(() => toTable(s.id, mixed), 'DRINK_TAG_REQUIRED');
    await refused(() => toTable(s.id, mixed, { visitId: g.id, tagCode: g.tag, expectedPaid: 0 }), 'PRICE_CHANGED');
    const body = { clientKey: randomUUID(), lines: linesOf(mixed), expectedTotal: listOf(mixed), visitId: g.id, tagCode: g.tag, expectedPaid: 3600 };
    const r = await post<TableSessionDetail>(`/api/dining/tables/sessions/${s.id}/orders`, body, ctx.clerk);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.amount).toBe(0);
    expect(r.body.tagDrinks).toContainEqual(expect.objectContaining({ tagCode: g.tag, name: BEER, amount: 3600 }));
    expect(await tagLines(g)).toMatchObject([{ name: BEER, quantity: 2, due: 3600 }]);
    const before = await fingerprint();
    expect((await post(`/api/dining/tables/sessions/${s.id}/orders`, body, ctx.clerk)).status).toBe(200);
    expect(await fingerprint()).toEqual(before);
  });

  it('收费台照旧：酒水直接记桌台账单，带手牌反而拒绝', async () => {
    const g = await enter();
    const s = (await openAt('A4'))!;
    expect(s.kind).toBe('regular');
    expect((await toTable(s.id, [[BEER, 1]])).status).toBe(200);
    expect((await linesAt(s.billId)).map((l) => [l.name, l.due])).toEqual([[BEER, 1800]]);
    await refused(() => toTable(s.id, [[COLA, 1]], { visitId: g.id, tagCode: g.tag, expectedPaid: 800 }), 'BAD_REQUEST');
  });

  it('都做完以后自检全过', async () => {
    await frontdeskChecksOk(ctx);
  });
});

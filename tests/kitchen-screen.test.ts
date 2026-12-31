// 菜品 SKU 表第 2 批 2c：厨房屏开关（店主 2026-12-14「厨房屏先不用」，SM22，docs/DISH_SKU_MATRIX.md 第 2 节）。
//   · 默认停用：餐厅的菜（不在水吧、果吧做的，看菜挂的出餐地方，不看档口名）的出品单、子项单出单就算已出餐
//     （「出餐后要点上菜」关着的直接算已上），水吧、果吧的饮品照旧待做；
//   · 等叫着的不算，起菜（整道或包房套餐里单独的一道）出单的那一刻才算；
//   · 催单：已出餐、还没上的也能催，打到档口的是一张「催单」；没配打印机、原单还没打出来的打不出来（返回 0 张，页面提醒口头说）；
//   · 启用：照旧在厨房屏上开始做、做好，催单只催待做、在做的。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { DEFAULT_DINING_RULES, type DiningMenu, type KitchenBoard, type PendingDish } from '../src/shared/dining';
import { kitchenAttentionItems } from '../src/shared/kitchen-print';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { checkDevicesOnce, waitForDeviceJobs } from '../src/server/modules/devices';
import { dispatchKitchenTickets } from '../src/server/modules/kitchen-print';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let printer: MockPrinter;
const station: Record<string, number> = {};
const dish: Record<string, number> = {};
const table: Record<string, number> = {};
const PRICE: Record<string, number> = { 红烧肉: 6800, 清蒸鱼: 12800, 柠檬水: 1800, 鲜橙汁: 2200, 炒时蔬: 2800, 凉拌木耳: 1800, '包房套餐 388': 38800 };

const rules = async (body: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const createDish = async (name: string, at: string, slot: string, extra: Record<string, unknown> = {}) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
    clientKey: randomUUID(),
    name,
    category: slot.split(':')[1],
    slot,
    stationId: station[at],
    prices: { standard: PRICE[name] },
    ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  dish[name] = r.body.dish.id;
};
type Line = { itemId: number; quantity: number; hold?: boolean; holdParts?: number[] };
const total = (lines: Line[]) => lines.reduce((s, l) => s + PRICE[Object.keys(dish).find((k) => dish[k] === l.itemId)!]! * l.quantity, 0);
/** 开台下一单，返回开台编号 */
const openAndOrder = async (tableName: string, lines: Line[]) => {
  const open = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table[tableName], guests: 4 });
  expect(open.status, JSON.stringify(open.body)).toBe(200);
  const sessionId = open.body.id as number;
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal: total(lines) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return sessionId;
};
type Row = { id: number; name: string; status: string; hold: boolean; doneAt: Date | null; doneBy: number | null; servedAt: Date | null; rushCount: number; orderNo: string };
const items = async (sessionId: number) =>
  (
    await ctx.sql<Row[]>`
      SELECT k.id, bl.name, k.status, k.hold, k.done_at, k.done_by, k.served_at, k.rush_count, k.order_no
      FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id WHERE k.table_session_id = ${sessionId} ORDER BY k.id`
  ).map((r) => ({ ...r, id: Number(r.id), doneBy: r.doneBy === null ? null : Number(r.doneBy) }));
const itemOf = async (sessionId: number, name: string) => (await items(sessionId)).find((r) => r.name === name)!;
const pending = async (sessionId: number) => (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/sessions/${sessionId}`)).body.pending as PendingDish[];
const rush = (id: number, clientKey: string = randomUUID(), body: object = { clientKey }) =>
  api<{ ok: boolean; slips: number | null; error?: { code: string } }>(ctx.app, ctx.clerk, 'POST', `/api/dining/items/${id}/rush`, body);
const changeSlips = async (orderNo: string, kind: string) =>
  Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM kitchen_tickets WHERE order_no = ${orderNo} AND kind = 'change' AND change_kind = ${kind}`)[0]!.n);
/** 把排好的厨房单交给打印机，返回这一轮打出来的（原单交出去了，催单、起菜才补小单） */
const print = async () => {
  const from = printer.texts().length;
  await dispatchKitchenTickets({ sql: ctx.sql, config: ctx.config }, {});
  await waitForDeviceJobs();
  await new Promise((r) => setTimeout(r, 50));
  return printer.texts().slice(from);
};
const clerkId = () => ctx.clerkId;

beforeAll(async () => {
  ctx = await setup();
  await rules({ enabled: true, firstCupFree: false, tablesEnabled: true, clearAfterCheckout: false, trackServed: true, kitchenScreen: false });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
  printer = await startMockPrinter();
  const dev = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
    clientKey: randomUUID(),
    code: 'PRN-KS',
    name: '后厨机',
    kind: 'printer',
    area: '后厨',
    connection: 'network',
    host: printer.host,
    port: printer.port,
  });
  expect(dev.status, JSON.stringify(dev.body)).toBe(200);
  await checkDevicesOnce(ctx);
  // 中厨、水吧配了打印机；蒸锅没配（催单打不出来）；「吧台二号」名字里没有水吧（档口照名字算餐厅），挂的是水吧的饮品
  for (const [name, withPrinter] of [
    ['中厨', true],
    ['蒸锅', false],
    ['水吧', true],
    ['吧台二号', false],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name, printerDeviceId: withPrinter ? dev.body.id : null });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  await createDish('红烧肉', '中厨', 'restaurant:餐饮');
  await createDish('炒时蔬', '中厨', 'restaurant:餐饮');
  await createDish('凉拌木耳', '中厨', 'restaurant:餐饮');
  await createDish('清蒸鱼', '蒸锅', 'restaurant:餐饮');
  await createDish('柠檬水', '水吧', 'water:手作饮料');
  await createDish('鲜橙汁', '吧台二号', 'water:手作饮料');
  await createDish('包房套餐 388', '中厨', 'restaurant:餐饮', {
    combo: [
      { itemId: dish['炒时蔬'], quantity: 1 },
      { itemId: dish['凉拌木耳'], quantity: 1 },
    ],
    roomSet: { minGuests: 2, maxGuests: 6 },
  });
  for (const name of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area: '散桌', seats: 6 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
}, 60_000);
afterAll(async () => {
  await waitForDeviceJobs();
  await printer?.close();
  await ctx?.close();
});

test('厨房屏停用（默认）', async ({ step }) => {
  await step('没设过就是停用；餐厅的菜下单就算已出餐、出品单照打；水吧的饮品照旧待做（与吧台屏分菜同一个算法，不看档口名）；还没上的菜标出来', async () => {
    expect(DEFAULT_DINING_RULES.kitchenScreen).toBe(false);
    // 升级上来的店设置里没有这一项：按默认停用
    await ctx.sql`UPDATE settings SET value = value - 'kitchenScreen' WHERE key = 'dining_rules'`;
    const board = (await api<KitchenBoard>(ctx.app, ctx.owner, 'GET', '/api/kitchen')).body;
    expect(board.rules.kitchenScreen).toBe(false);

    const session = await openAndOrder('A1', [
      { itemId: dish['红烧肉']!, quantity: 1 },
      { itemId: dish['柠檬水']!, quantity: 1 },
      { itemId: dish['鲜橙汁']!, quantity: 1 },
    ]);
    const meat = await itemOf(session, '红烧肉');
    expect(meat.status).toBe('done');
    expect((await itemOf(session, '鲜橙汁')).status).toBe('queued');
    expect(meat.doneAt).not.toBeNull();
    expect(meat.doneBy).toBe(clerkId());
    expect(meat.servedAt).toBeNull();
    expect((await itemOf(session, '柠檬水')).status).toBe('queued');
    // 出品单照打：中厨、水吧各一张
    const printed = await print();
    expect(printed.some((t) => t.includes('红烧肉'))).toBe(true);
    expect(printed.some((t) => t.includes('柠檬水'))).toBe(true);
    // 桌台页、厨房看板：餐厅的菜标「出单就算已出餐」，不带档口编号；水吧的不标
    const list = await pending(session);
    expect(list.find((p) => p.name === '红烧肉')!.paper).toBe(true);
    expect(list.find((p) => p.name === '柠檬水')!.paper).toBeUndefined();
    expect(list.find((p) => p.name === '鲜橙汁')!.paper).toBeUndefined();
    expect(Object.keys(list.find((p) => p.name === '红烧肉')!)).not.toContain('stationId');
    const kds = (await api<KitchenBoard>(ctx.app, ctx.owner, 'GET', '/api/kitchen')).body;
    expect(kds.items.find((k) => k.id === meat.id)?.paper).toBe(true);
    expect(kds.items.find((k) => k.name === '鲜橙汁')?.paper).toBeUndefined();
    // 出品屏「做好」对已出餐的不再重复记
    const again = await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${meat.id}/done`, { from: 'queued' });
    expect(again.status).toBe(409);
  });
  await step('催单：已出餐还没上的能催，档口打一张「催单」；上了的不能再催；水吧的照旧只记次数', async () => {
    const session = await openAndOrder('A2', [
      { itemId: dish['红烧肉']!, quantity: 1 },
      { itemId: dish['柠檬水']!, quantity: 1 },
    ]);
    await print();
    const meat = await itemOf(session, '红烧肉');
    const r = await rush(meat.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.slips).toBe(1);
    expect(await changeSlips(meat.orderNo, 'rush')).toBe(1);
    expect((await itemOf(session, '红烧肉')).rushCount).toBe(1);
    const slip = await print();
    expect(slip).toHaveLength(1);
    expect(slip[0]).toContain('催 单');
    expect(slip[0]).toContain('红烧肉');

    // 水吧：厨房屏照旧，催单只记次数、不打单（同一单的催单还是红烧肉那一张）
    const water = await itemOf(session, '柠檬水');
    const w = await rush(water.id);
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    expect(w.body.slips).toBeNull();
    expect((await itemOf(session, '柠檬水')).rushCount).toBe(1);
    expect(await changeSlips(water.orderNo, 'rush')).toBe(1);

    // 上了菜就不能再催
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/items/${meat.id}/serve`, { from: 'done' })).status).toBe(200);
    const late = await rush(meat.id);
    expect(late.status).toBe(409);
    expect(await changeSlips(meat.orderNo, 'rush')).toBe(1);
  });
  await step('催单带操作编号：回包丢了原样重提、同时提两次，都只记一次、只打一张；编号用在别的菜上拒绝（#599 Codex 审查）', async () => {
    const session = await openAndOrder('A8', [
      { itemId: dish['红烧肉']!, quantity: 1 },
      { itemId: dish['柠檬水']!, quantity: 1 },
    ]);
    await print();
    const meat = await itemOf(session, '红烧肉');
    const water = await itemOf(session, '柠檬水');
    // 没带编号的不收（旧页面没刷新）
    expect((await rush(meat.id, '', {})).status).toBe(400);
    expect(await changeSlips(meat.orderNo, 'rush')).toBe(0);

    // 同一个编号同时提两次：一次催上、一次拿回同样的结果
    const key = randomUUID();
    const both = await Promise.all([rush(meat.id, key), rush(meat.id, key)]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect(both.map((x) => x.body.slips)).toEqual([1, 1]);
    expect(await changeSlips(meat.orderNo, 'rush')).toBe(1);
    expect((await itemOf(session, '红烧肉')).rushCount).toBe(1);

    // 回包丢了、过一会儿原样重提：拿回原来的结果，不多记、不多打
    const again = await rush(meat.id, key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.slips).toBe(1);
    expect(await changeSlips(meat.orderNo, 'rush')).toBe(1);
    expect((await itemOf(session, '红烧肉')).rushCount).toBe(1);
    expect((await print()).filter((t) => t.includes('催 单'))).toHaveLength(1);
    // 上了菜以后原样重提那一次：照样拿回原来的结果（按编号查回排在最前）
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/items/${meat.id}/serve`, { from: 'done' })).status).toBe(200);
    expect((await rush(meat.id, key)).body.slips).toBe(1);

    // 同一个编号用在别的菜上：拒绝，那道菜不记
    const other = await rush(water.id, key);
    expect(other.status).toBe(409);
    expect(other.body.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await itemOf(session, '柠檬水')).rushCount).toBe(0);
    // 新编号再催一次是第二次
    const second = await rush(water.id);
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect((await itemOf(session, '柠檬水')).rushCount).toBe(1);
  });
  await step('没配打印机的档口：催单记了次数，打不出来（返回 0 张）', async () => {
    const session = await openAndOrder('A3', [{ itemId: dish['清蒸鱼']!, quantity: 1 }]);
    await print();
    const fish = await itemOf(session, '清蒸鱼');
    expect(fish.status).toBe('done');
    const r = await rush(fish.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.slips).toBe(0);
    expect((await itemOf(session, '清蒸鱼')).rushCount).toBe(1);
  });
  await step('「出餐后要点上菜」关着：下单就算已上，不在还没上的菜里', async () => {
    await rules({ trackServed: false });
    try {
      const session = await openAndOrder('A4', [{ itemId: dish['红烧肉']!, quantity: 1 }]);
      const meat = await itemOf(session, '红烧肉');
      expect(meat.status).toBe('served');
      expect(meat.servedAt).not.toBeNull();
      expect(await pending(session)).toEqual([]);
    } finally {
      await rules({ trackServed: true });
    }
  });
  await step('等叫的不算出餐：起菜那一刻才算；包房套餐里单独等叫的那一道也是', async () => {
    const session = await openAndOrder('A5', [
      { itemId: dish['红烧肉']!, quantity: 1, hold: true },
      { itemId: dish['包房套餐 388']!, quantity: 1, holdParts: [dish['炒时蔬']!] },
    ]);
    await print();
    const meat = await itemOf(session, '红烧肉');
    expect([meat.status, meat.hold]).toEqual(['queued', true]);
    // 包房套餐：每一样单独一张子项单；没等叫的出单就算出餐，等叫的那一道还在待做
    const set = (await pending(session)).find((p) => p.name === '包房套餐 388')!;
    expect(set.parts!.map((p) => [p.name, p.status, !!p.hold])).toEqual([
      ['炒时蔬', 'queued', true],
      ['凉拌木耳', 'done', false],
    ]);

    // 整道起菜
    const fire = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/items/flags', { ids: [meat.id], hold: false });
    expect(fire.status, JSON.stringify(fire.body)).toBe(200);
    expect((await itemOf(session, '红烧肉')).status).toBe('done');
    expect(await changeSlips(meat.orderNo, 'fire')).toBe(1);

    // 套餐里单独起菜的那一道
    const held = set.parts!.find((p) => p.name === '炒时蔬')!;
    const partFire = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/parts/flags', { ids: [held.id], hold: false });
    expect(partFire.status, JSON.stringify(partFire.body)).toBe(200);
    const after = (await pending(session)).find((p) => p.name === '包房套餐 388')!;
    expect(after.parts!.map((p) => [p.name, p.status])).toEqual([
      ['炒时蔬', 'done'],
      ['凉拌木耳', 'done'],
    ]);
  });
  await step('「出餐即算上菜」又有单独等叫的：套餐出单就算已上，但还列在还没上的菜里，等叫的那一道照样能起菜；起了以后才不列（Codex 审查）', async () => {
    await rules({ trackServed: false });
    try {
      const session = await openAndOrder('A7', [{ itemId: dish['包房套餐 388']!, quantity: 1, holdParts: [dish['炒时蔬']!] }]);
      await print();
      expect((await itemOf(session, '包房套餐 388')).status).toBe('served');
      const set = (await pending(session)).find((p) => p.name === '包房套餐 388')!;
      expect(set.status).toBe('served');
      const held = set.parts!.find((p) => p.name === '炒时蔬')!;
      expect([held.status, !!held.hold]).toEqual(['queued', true]);
      const fire = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/parts/flags', { ids: [held.id], hold: false });
      expect(fire.status, JSON.stringify(fire.body)).toBe(200);
      expect(await pending(session)).toEqual([]);
    } finally {
      await rules({ trackServed: true });
    }
  });
});

describe('厨房收不到纸单要看得到（试营业前排查，2026-12-31）', () => {
  const noPaper = async () => (await api<DiningMenu>(ctx.app, ctx.clerk, 'GET', '/api/dining/menu')).body.noPaper;
  const attention = async () => kitchenAttentionItems((await api<KitchenBoard>(ctx.app, ctx.owner, 'GET', '/api/kitchen')).body.print).find((x) => x.key === 'no_paper');
  const put = async (name: string, body: Record<string, unknown>) => {
    const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station[name]}`, { name, sortOrder: 0, active: true, ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const printMode = async (mode: 'local' | 'network') => expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: mode })).status).toBe(200);

  it('没绑打印机的档口：点单页、厨房出品的注意项写出来；下了单的那几道标「厨房没收到纸单」；水吧照屏做的不算', async () => {
    expect(await noPaper()).toEqual({ local: false, stations: [{ id: station['蒸锅'], name: '蒸锅' }] });
    expect(await attention()).toMatchObject({ kind: 'no_printer', stations: ['蒸锅'] });
    const session = await openAndOrder(
      'A9',
      ['清蒸鱼', '红烧肉', '鲜橙汁'].map((n) => ({ itemId: dish[n]!, quantity: 1 })),
    );
    expect((await itemOf(session, '清蒸鱼')).status).toBe('done');
    expect((await pending(session)).map((p) => [p.name, !!p.noTicket])).toEqual([
      ['清蒸鱼', true],
      ['红烧肉', false],
      ['鲜橙汁', false],
    ]);
  });
  it('归到绑了打印机的总档口、或启用厨房屏就不用提醒；改成本机打印，厨房的档口都收不到', async () => {
    try {
      await put('蒸锅', { parentId: station['中厨'] });
      expect(await noPaper()).toBeNull();
      expect(await attention()).toBeUndefined();
      await printMode('local');
      expect(await noPaper()).toMatchObject({ local: true, stations: expect.arrayContaining([{ id: station['中厨'], name: '中厨' }]) });
      expect((await noPaper())!.stations.map((s) => s.name)).not.toContain('水吧');
      expect(await attention()).toMatchObject({ kind: 'local_mode' });
      await rules({ kitchenScreen: true });
      expect(await noPaper()).toBeNull();
    } finally {
      await rules({ kitchenScreen: false });
      await printMode('network');
      await put('蒸锅', { parentId: null });
    }
  });
});

describe('厨房屏启用', () => {
  it('照旧在厨房屏上开始做、做好；已出餐的不能催', async () => {
    await rules({ kitchenScreen: true });
    const session = await openAndOrder('A6', [{ itemId: dish['红烧肉']!, quantity: 1 }]);
    await print();
    const meat = await itemOf(session, '红烧肉');
    expect(meat.status).toBe('queued');
    expect((await pending(session)).find((p) => p.name === '红烧肉')!.paper).toBeUndefined();
    expect((await api<KitchenBoard>(ctx.app, ctx.owner, 'GET', '/api/kitchen')).body.rules.kitchenScreen).toBe(true);

    const queued = await rush(meat.id);
    expect(queued.status, JSON.stringify(queued.body)).toBe(200);
    expect(queued.body.slips).toBeNull();
    expect(await changeSlips(meat.orderNo, 'rush')).toBe(0);

    expect((await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${meat.id}/done`, { from: 'queued' })).status).toBe(200);
    expect((await itemOf(session, '红烧肉')).status).toBe('done');
    const done = await rush(meat.id);
    expect(done.status).toBe(409);
  });
});

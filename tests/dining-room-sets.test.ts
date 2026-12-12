// 餐饮菜单与包房套餐（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》，docs/DINING_ROOM_SETS.md）：
//   · 第 1 批（RS1、RS2）：点单页的菜单带上分区（楼层）与每道菜限定的分区，点单页按楼层只列这一层的菜；下单照旧按桌核对。
//   · 第 2 批：包房套餐（套餐 + 人数范围 room_set_meals），走菜品管理同一个接口；菜单带 roomSet。
//   · 第 3 批（RS4）：包房套餐每道菜单独一张子项单（同档口的也是），下单时（holdParts）或下单以后（POST /api/dining/parts/flags）
//     一道道等叫 / 起菜；起菜只给这几道补起菜小单；整套等叫与单道等叫各管各的；普通套餐照旧。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { slotKey, type DiningMenu, type DiningZonesAdmin, type KitchenBoard } from '../src/shared/dining';
import type { DishRow, DishesBoard } from '../src/shared/dishes';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { checkDevicesOnce, waitForDeviceJobs } from '../src/server/modules/devices';
import { dispatchKitchenTickets } from '../src/server/modules/kitchen-print';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
const item: Record<string, number> = {};
const station: Record<string, number> = {};

const zones = async () => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones;
const zoneId = async (name: string) => (await zones()).find((z) => z.name === name)!.id;
const dishOf = async (name: string) => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body.dishes.find((d) => d.name === name)!;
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
const menu = async () => {
  const r = await api<DiningMenu>(ctx.app, ctx.clerk, 'GET', '/api/dining/menu');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  station['中厨'] = r.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  for (const [name, price] of [
    ['二楼炒饭', 3800],
    ['三楼鲍鱼', 18800],
    ['白灼菜心', 2800],
  ] as const) {
    const d = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name,
      category: '餐饮',
      slot: 'restaurant:餐饮',
      stationId: station['中厨'],
      prices: { standard: price },
    });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    item[name] = d.body.dish.id;
  }
  for (const name of ['二楼餐厅', '三楼餐厅']) expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name })).status).toBe(200);
});
let printer: MockPrinter | undefined;
afterAll(async () => {
  await printer?.close();
  await ctx?.close();
});

describe('第 1 批：菜单带楼层（分区）', () => {
  it('没有菜限分区时菜都不带 zoneIds；菜单带这家店的分区（在用的、停用的都在）', async () => {
    const m = await menu();
    expect(m.zones!.map((z) => z.name)).toEqual(expect.arrayContaining(['二楼餐厅', '三楼餐厅']));
    expect(m.zones!.every((z) => typeof z.active === 'boolean')).toBe(true);
    expect(m.dishes.filter((d) => d.zoneIds)).toEqual([]);
  });

  it('限了分区的菜带上分区编号（按分区的排序），没限的不带；停用的分区照样带', async () => {
    const two = await zoneId('二楼餐厅');
    const three = await zoneId('三楼餐厅');
    expect((await updateDish(await dishOf('二楼炒饭'), { zoneIds: [two] })).status).toBe(200);
    expect((await updateDish(await dishOf('三楼鲍鱼'), { zoneIds: [three, two] })).status).toBe(200);
    const m = await menu();
    const byName = (n: string) => m.dishes.find((d) => d.name === n)!;
    expect(byName('二楼炒饭').zoneIds).toEqual([two]);
    expect(byName('三楼鲍鱼').zoneIds).toEqual([two, three]);
    expect(byName('白灼菜心').zoneIds).toBeUndefined();

    expect((await updateDish(await dishOf('三楼鲍鱼'), { zoneIds: [three] })).status).toBe(200);
    const off = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${three}`, { name: '三楼餐厅', active: false, buffet: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    const after = await menu();
    expect(after.zones!.find((z) => z.id === three)!.active).toBe(false);
    expect(after.dishes.find((d) => d.name === '三楼鲍鱼')!.zoneIds).toEqual([three]);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${three}`, { name: '三楼餐厅', active: true, buffet: false })).status).toBe(200);
  });
});

const createDish = (body: Record<string, unknown>, key = randomUUID()) =>
  api<{ dish: DishRow; replayed: boolean; error?: { code: string } }>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
    clientKey: key,
    category: '餐饮',
    slot: 'restaurant:餐饮',
    stationId: station['中厨'],
    ...body,
  });

describe('第 2 批：包房套餐与人数范围', () => {
  it('新建包房套餐：同一道菜照旧单卖、也在套餐里；菜单带人数范围；同一个操作编号重提拿回第一次的', async () => {
    const key = randomUUID();
    const body = {
      name: '包房套餐 888',
      prices: { standard: 88800 },
      combo: [
        { itemId: item['二楼炒饭'], quantity: 1 },
        { itemId: item['白灼菜心'], quantity: 2 },
      ],
      roomSet: { minGuests: 6, maxGuests: 8 },
    };
    const r = await createDish(body, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.dish.roomSet).toEqual({ minGuests: 6, maxGuests: 8 });
    expect(r.body.dish.combo.map((c) => c.name)).toEqual(['二楼炒饭', '白灼菜心']);
    const again = await createDish(body, key);
    expect(again.body.replayed).toBe(true);
    expect(again.body.dish.id).toBe(r.body.dish.id);

    const m = await menu();
    const set = m.dishes.find((d) => d.name === '包房套餐 888')!;
    expect(set.roomSet).toEqual({ minGuests: 6, maxGuests: 8 });
    expect(set.combo!.map((c) => c.name)).toEqual(['二楼炒饭', '白灼菜心']);
    expect(m.dishes.find((d) => d.name === '二楼炒饭')!.roomSet).toBeUndefined();
    expect((await dishOf('二楼炒饭')).usedBy).toContain('套餐「包房套餐 888」');
  });

  it('人数：最少大于最多、0 位被拒；包房套餐至少含一道菜', async () => {
    const bad = await createDish({ name: '包房套餐 X', prices: { standard: 50000 }, combo: [{ itemId: item['白灼菜心'], quantity: 1 }], roomSet: { minGuests: 8, maxGuests: 6 } });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('最少人数不能大于最多人数');
    const zero = await createDish({ name: '包房套餐 X', prices: { standard: 50000 }, combo: [{ itemId: item['白灼菜心'], quantity: 1 }], roomSet: { minGuests: 0, maxGuests: 6 } });
    expect(zero.status).toBe(400);
    const empty = await createDish({ name: '包房套餐 X', prices: { standard: 50000 }, combo: [], roomSet: { minGuests: 4, maxGuests: 6 } });
    expect(empty.status).toBe(422);
    expect(empty.body.error?.code).toBe('ROOM_SET_EMPTY');
    expect((await dishOf('包房套餐 888')).combo.length).toBe(2);
  });

  it('改人数范围记审计；不带 roomSet 的保存不改；清空套餐内容被拒；null 不再是包房套餐', async () => {
    const d = await dishOf('包房套餐 888');
    const combo = d.combo.map((c) => ({ itemId: c.itemId, quantity: c.quantity }));
    const r = await updateDish(d, { combo, roomSet: { minGuests: 8, maxGuests: 10 } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'dish_saved' AND target_id = ${String(d.id)} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toContain('包房套餐 包房套餐（适合 6–8 人） → 包房套餐（适合 8–10 人）');

    const kept = await updateDish(await dishOf('包房套餐 888'), { combo, methods: ['少辣'] });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect((await dishOf('包房套餐 888')).roomSet).toEqual({ minGuests: 8, maxGuests: 10 });

    const emptied = await updateDish(await dishOf('包房套餐 888'), { combo: [] });
    expect(emptied.status).toBe(422);
    expect(emptied.body.error.code).toBe('ROOM_SET_EMPTY');

    expect((await updateDish(await dishOf('包房套餐 888'), { combo, roomSet: null })).status).toBe(200);
    expect((await dishOf('包房套餐 888')).roomSet).toBeUndefined();
    expect((await menu()).dishes.find((x) => x.name === '包房套餐 888')!.roomSet).toBeUndefined();
    expect((await updateDish(await dishOf('包房套餐 888'), { combo, roomSet: { minGuests: 6, maxGuests: 8 } })).status).toBe(200);
  });

  it('包房套餐最多含 20 样，普通套餐照旧 12 样', async () => {
    const ids: number[] = [];
    for (let i = 1; i <= 13; i++) {
      const r = await createDish({ name: `桌菜 ${i}`, prices: { standard: 1000 + i } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      ids.push(r.body.dish.id);
    }
    const combo = ids.map((itemId) => ({ itemId, quantity: 1 }));
    const plain = await createDish({ name: '普通大套餐', prices: { standard: 99900 }, combo });
    expect(plain.status).toBe(422);
    expect(plain.body.error?.code).toBe('DISH_COMBO_TOO_MANY');
    const set = await createDish({ name: '包房套餐 1288', prices: { standard: 128800 }, combo, roomSet: { minGuests: 10, maxGuests: 12 } });
    expect(set.status, JSON.stringify(set.body)).toBe(201);
    expect(set.body.dish.combo.length).toBe(13);
    // 包房套餐改回普通套餐：超过 12 样的被拒
    const back = await updateDish(set.body.dish, { combo, roomSet: null });
    expect(back.status).toBe(422);
    expect(back.body.error.code).toBe('DISH_COMBO_TOO_MANY');
  });
});

describe('第 3 批：包房套餐逐道出品、拆分等叫', () => {
  const dish: Record<string, number> = {};
  let session = 0;
  type Part = { id: number; itemId: number; name: string; status: string; hold: boolean };
  type Pending = { id: number; billLineId: number; name: string; status: string; hold: boolean; parts: Part[] | null };
  const pending = async () => (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/sessions/${session}`)).body.pending as Pending[];
  const order = (lines: Record<string, unknown>[], expectedTotal: number) =>
    api<{ error?: { code: string } }>(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${session}/orders`, { clientKey: randomUUID(), lines, expectedTotal });
  const partFlags = (ids: number[], hold: boolean) => api<{ updated: number; error?: { code: string } }>(ctx.app, ctx.clerk, 'POST', '/api/dining/parts/flags', { ids, hold });
  const partAct = (id: number, action: string) => api<{ error?: { code: string } }>(ctx.app, ctx.owner, 'POST', `/api/kitchen/parts/${id}/${action}`, {});
  const itemFlags = (ids: number[], hold: boolean) => api(ctx.app, ctx.clerk, 'POST', '/api/dining/items/flags', { ids, hold });
  const part = (p: Pending, name: string) => p.parts!.find((x) => x.name === name)!;
  const orderNoOf = async (kitchenItemId: number) => (await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE id = ${kitchenItemId}`)[0]!.orderNo;
  /** 这一单打过的起菜小单，每张写了哪几道 */
  const fireSlips = async (orderNo: string) =>
    (
      await ctx.sql<{ changeLines: { name: string }[] }[]>`
        SELECT change_lines FROM kitchen_tickets WHERE order_no = ${orderNo} AND kind = 'change' AND change_kind = 'fire' ORDER BY id`
    ).map((t) => t.changeLines.map((l) => l.name));
  /** 把排好的厨房单交给打印机（原单交出去了，起菜才补小单） */
  const print = async () => {
    await dispatchKitchenTickets({ sql: ctx.sql, config: ctx.config }, {});
    await waitForDeviceJobs();
  };
  const SET = 66600;
  const PAIR = 10800;

  beforeAll(async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
    printer = await startMockPrinter();
    const dev = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
      clientKey: randomUUID(),
      code: 'PRN-RS',
      name: '后厨机',
      kind: 'printer',
      area: '后厨',
      connection: 'network',
      host: printer.host,
      port: printer.port,
    });
    expect(dev.status, JSON.stringify(dev.body)).toBe(200);
    await checkDevicesOnce(ctx);
    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['中厨']}`, { name: '中厨', sortOrder: 0, active: true, printerDeviceId: dev.body.id });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const cold = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '凉菜', printerDeviceId: dev.body.id });
    expect(cold.status, JSON.stringify(cold.body)).toBe(200);
    station['凉菜'] = cold.body.stations.find((s: { name: string }) => s.name === '凉菜').id;
    for (const [name, at, price] of [
      ['清蒸鲈鱼', '中厨', 9800],
      ['炒时蔬', '中厨', 2800],
      ['凉拌木耳', '凉菜', 1800],
    ] as const) {
      const r = await createDish({ name, stationId: station[at], prices: { standard: price } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      dish[name] = r.body.dish.id;
    }
    const three = { quantity: 1 } as const;
    const set = await createDish({
      name: '包房套餐 666',
      prices: { standard: SET },
      combo: [
        { itemId: dish['清蒸鲈鱼'], ...three },
        { itemId: dish['炒时蔬'], ...three },
        { itemId: dish['凉拌木耳'], ...three },
      ],
      roomSet: { minGuests: 4, maxGuests: 6 },
    });
    expect(set.status, JSON.stringify(set.body)).toBe(201);
    dish['包房套餐 666'] = set.body.dish.id;
    const pair = await createDish({
      name: '双拼套餐',
      prices: { standard: PAIR },
      combo: [
        { itemId: dish['清蒸鲈鱼'], ...three },
        { itemId: dish['凉拌木耳'], ...three },
      ],
    });
    expect(pair.status, JSON.stringify(pair.body)).toBe(201);
    dish['双拼套餐'] = pair.body.dish.id;
    const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'V1', area: '包房', seats: 8 });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const tableId = t.body.tables.find((x: { name: string }) => x.name === 'V1').id;
    const o = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 6 });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    session = o.body.id;
  }, 60_000);

  it('包房套餐每道菜单独一张子项单（同档口的也是），下单时勾的那道等叫着、厨房做不了；普通套餐照旧', async () => {
    const r = await order(
      [
        { itemId: dish['包房套餐 666'], quantity: 1, holdParts: [dish['清蒸鲈鱼']] },
        { itemId: dish['双拼套餐'], quantity: 1 },
      ],
      SET + PAIR,
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await print();
    const list = await pending();
    const set = list.find((x) => x.name === '包房套餐 666')!;
    expect(set.hold).toBe(false);
    expect(set.parts!.map((x) => [x.name, x.status, x.hold])).toEqual([
      ['清蒸鲈鱼', 'queued', true],
      ['炒时蔬', 'queued', false],
      ['凉拌木耳', 'queued', false],
    ]);
    // 普通套餐：与套餐同档口的跟着套餐那一张，只有别的档口的单独出
    expect(list.find((x) => x.name === '双拼套餐')!.parts!.map((x) => x.name)).toEqual(['凉拌木耳']);

    const kds = (await api<KitchenBoard>(ctx.app, ctx.owner, 'GET', '/api/kitchen')).body;
    expect(kds.parts!.find((x) => x.id === part(set, '清蒸鲈鱼').id)!.hold).toBe(true);
    expect(kds.parts!.find((x) => x.id === part(set, '炒时蔬').id)!.hold).toBe(false);
    const tickets = kds.items.find((k) => k.id === set.id)!.partTickets!;
    expect(tickets.map((t) => [t.name, !!t.hold])).toEqual([
      ['清蒸鲈鱼', true],
      ['炒时蔬', false],
      ['凉拌木耳', false],
    ]);

    for (const action of ['start', 'done']) {
      const held = await partAct(part(set, '清蒸鲈鱼').id, action);
      expect(held.status).toBe(409);
      expect(held.body.error?.code).toBe('DISH_HELD');
    }
    expect((await partAct(part(set, '炒时蔬').id, 'start')).status).toBe(200);
  });

  it('下单以后一道道等叫 / 起菜：开始做了的不能等叫；起菜只给这一道补起菜小单；再标一次一样的不变', async () => {
    const set = (await pending()).find((x) => x.name === '包房套餐 666')!;
    const orderNo = await orderNoOf(set.id);
    const started = await partFlags([part(set, '炒时蔬').id], true);
    expect(started.status).toBe(409);
    expect(started.body.error?.code).toBe('DISH_STARTED');

    const fire = await partFlags([part(set, '清蒸鲈鱼').id], false);
    expect(fire.status, JSON.stringify(fire.body)).toBe(200);
    expect(fire.body.updated).toBe(1);
    expect(await fireSlips(orderNo)).toEqual([['清蒸鲈鱼']]);
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'dining_kitchen_flags' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toBe('单独起菜：「包房套餐 666」里的清蒸鲈鱼');
    const again = await partFlags([part(set, '清蒸鲈鱼').id], false);
    expect(again.body.updated).toBe(0);
    expect(await fireSlips(orderNo)).toHaveLength(1);
    expect((await partAct(part(set, '清蒸鲈鱼').id, 'start')).status).toBe(200);

    // 还没做的照样能单独等叫
    const hold = await partFlags([part(set, '凉拌木耳').id], true);
    expect(hold.status, JSON.stringify(hold.body)).toBe(200);
    expect(part((await pending()).find((x) => x.id === set.id)!, '凉拌木耳').hold).toBe(true);
  });

  it('整套等叫与单道等叫各管各的：整套起菜以后单独等叫的照旧等着，起菜单上也不写它', async () => {
    expect((await order([{ itemId: dish['包房套餐 666'], quantity: 1 }], SET)).status).toBe(200);
    await print();
    const set = (await pending()).filter((x) => x.name === '包房套餐 666').at(-1)!;
    const orderNo = await orderNoOf(set.id);
    expect(set.parts!.every((x) => !x.hold)).toBe(true);
    expect((await itemFlags([set.id], true)).status).toBe(200);
    expect((await partFlags([part(set, '凉拌木耳').id], true)).status).toBe(200);
    const blocked = await partAct(part(set, '炒时蔬').id, 'start');
    expect(blocked.body.error?.code).toBe('DISH_HELD');
    // 整套还等着时单道起菜：取消这一道的等叫，不补起菜单（整套起菜时再写）
    expect((await partFlags([part(set, '凉拌木耳').id], false)).status).toBe(200);
    expect(await fireSlips(orderNo)).toEqual([]);
    expect((await partFlags([part(set, '凉拌木耳').id], true)).status).toBe(200);

    expect((await itemFlags([set.id], false)).status).toBe(200);
    const slips = (await fireSlips(orderNo)).flat();
    expect(slips).toEqual(expect.arrayContaining(['清蒸鲈鱼', '炒时蔬']));
    expect(slips).not.toContain('凉拌木耳');
    const now = (await pending()).find((x) => x.id === set.id)!;
    expect(now.hold).toBe(false);
    expect(part(now, '凉拌木耳').hold).toBe(true);
    expect((await partAct(part(set, '凉拌木耳').id, 'start')).body.error?.code).toBe('DISH_HELD');
    expect((await partAct(part(set, '炒时蔬').id, 'start')).status).toBe(200);
  });

  it('普通套餐、不在套餐里的菜、跟着套餐出的子项不能单独等叫；退套餐时子项单一起退', async () => {
    const plain = await order([{ itemId: dish['双拼套餐'], quantity: 1, holdParts: [dish['清蒸鲈鱼']] }], PAIR);
    expect(plain.status).toBe(422);
    expect(plain.body.error?.code).toBe('PART_HOLD_NOT_ROOM_SET');
    const stray = await order([{ itemId: dish['包房套餐 666'], quantity: 1, holdParts: [item['白灼菜心']] }], SET);
    expect(stray.status).toBe(422);
    expect(stray.body.error?.code).toBe('PART_HOLD_INVALID');
    expect((await partFlags([], true)).status).toBe(400);

    const pair = (await pending()).find((x) => x.name === '双拼套餐')!;
    const [follow] = await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_item_parts WHERE kitchen_item_id = ${pair.id} AND NOT split`;
    const notSplit = await partFlags([Number(follow!.id)], true);
    expect(notSplit.status).toBe(422);
    expect(notSplit.body.error?.code).toBe('PART_HOLD_INVALID');

    const set = (await pending()).filter((x) => x.name === '包房套餐 666').at(-1)!;
    const v = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/lines/${set.billLineId}/void`, { reason: '客人不要了' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    const left = await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_item_parts WHERE kitchen_item_id = ${set.id}`;
    expect(left.map((x) => x.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    const gone = await partFlags([part(set, '凉拌木耳').id], false);
    expect(gone.status).toBe(409);
    expect(gone.body.error?.code).toBe('DISH_CHANGED');
  });

  it('厨房岗位（没有点单权限）不能单独等叫、起菜；套餐上齐了，单独等叫着的自动起菜、补起菜单', async () => {
    await createStaff(ctx.sql, { username: 'rs-cook', displayName: '后厨', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
    const cook = await login(ctx.app, 'rs-cook');
    expect((await order([{ itemId: dish['包房套餐 666'], quantity: 1, holdParts: [dish['凉拌木耳']] }], SET)).status).toBe(200);
    await print();
    const set = (await pending()).filter((x) => x.name === '包房套餐 666').at(-1)!;
    const held = part(set, '凉拌木耳');
    expect(held.hold).toBe(true);
    expect((await api(ctx.app, cook, 'POST', '/api/dining/parts/flags', { ids: [held.id], hold: false })).status).toBe(403);

    const orderNo = await orderNoOf(set.id);
    const done = await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${set.id}/done`, {});
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const [k] = await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_items WHERE id = ${set.id}`;
    if (k!.status !== 'served') expect((await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/items/${set.id}/serve`, { from: 'done' })).status).toBe(200);
    const [after] = await ctx.sql<{ hold: boolean; status: string }[]>`SELECT hold, status FROM kitchen_item_parts WHERE id = ${held.id}`;
    expect(after).toEqual({ hold: false, status: 'queued' });
    expect(await fireSlips(orderNo)).toEqual([['凉拌木耳']]);
    expect((await partAct(held.id, 'start')).status).toBe(200);
    const late = await partFlags([part(set, '炒时蔬').id], true);
    expect(late.status).toBe(409);
    expect(late.body.error?.code).toBe('DISH_CHANGED');
  });
});

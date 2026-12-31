// 点单页 F6 临时项目（docs/FRONTLINE_ORDER_API.md 第 4 项）：菜单上没有的，挂到手牌（POST /api/dining/orders）或桌台（…/tables/sessions/:id/orders）、
// 照常进厨房。核对：金额与份数、备注与等叫加急打包、权限与下单权限、要不要选桌、水吧的在吧台屏上做并发取餐号、台账算对地方、
// 原样重提、桌台结账收得到钱、自助桌不能点。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DiningLedger, DiningMenu, DiningReceipt, KitchenBoard, TableSessionDetail } from '../src/shared/dining';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { addItem, checkinTag, seqTag } from './desk-kit';
import { api, errCode, expectAllOk, mapItems, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;
let today = '';
let dish = 0;
let tea = 0;
const station: Record<string, number> = {};
const table: Record<string, number> = {};

const checkin = async () => (await checkinTag(ctx, seqTag('L', ++tagNo))).id;
type Custom = { name: string; amount: number; stationId?: number } & Record<string, unknown>;
const tagOrder = (visitId: number, customLines: Custom[], expectedTotal: number, extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines: [], customLines, expectedTotal, ...extra });
const open = async (name: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table[name], guests: 2 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.id as number;
};
const tableOrder = (sessionId: number, customLines: Custom[] | undefined, expectedTotal: number, extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines: [], ...(customLines ? { customLines } : {}), expectedTotal, ...extra });
const board = async () => (await api<KitchenBoard>(ctx.app, ctx.clerk, 'GET', '/api/kitchen')).body;
const onBoard = async (name: string) => (await board()).items.find((k) => k.name === name)!;
const ledger = async (outlet: string) => (await api<DiningLedger>(ctx.app, ctx.owner, 'GET', `/api/dining/ledger?from=${today}&to=${today}&outlet=${outlet}`)).body.rows.map((r) => r.name);
const rules = async (patch: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
/** 店员临时去掉几项权限，跑完恢复 */
const without = async (remove: string[], run: () => Promise<void>) => {
  const save = (value: Record<string, unknown>) =>
    ctx.sql`INSERT INTO settings (key, value) VALUES ('role_permissions', ${ctx.sql.json(value as never)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  await save({ clerk: { add: [], remove } });
  try {
    await run();
  } finally {
    await save({});
  }
};

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  today = (await api(ctx.app, ctx.clerk, 'GET', '/api/business-day')).body.today;
  for (const [name, outlet] of [
    ['热菜', 'restaurant'],
    ['水吧', 'water'],
    // 名字看不出来、后台设成水吧的
    ['前场', 'water'],
    ['旧档口', 'restaurant'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name, outlet });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${station['旧档口']}`, { name: '旧档口', active: false })).status).toBe(200);
  await rules({});
  dish = await addItem(ctx, { name: '小炒肉', category: '热菜', price: 5800 });
  tea = await addItem(ctx, { name: '柠檬茶', category: '饮品', price: 1800 });
  await mapItems(ctx, [
    { id: dish, stationId: station['热菜'], slot: 'restaurant:餐饮' },
    { id: tea, stationId: station['水吧'], slot: 'water:手作饮料' },
  ]);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'L', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, area] of [
    ['A1', '大厅'],
    ['A2', '大厅'],
    ['Z1', '自助区'],
  ] as const) {
    const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    table[name] = t.body.tables.find((x: { name: string }) => x.name === name).id;
  }
});
afterAll(async () => ctx.close());

test('挂到手牌', async ({ step }) => {
  await step('菜单带上在用的档口与它属于哪一处（F6 选送到哪）；停用的不在', async () => {
    const menu = (await api<DiningMenu>(ctx.app, ctx.clerk, 'GET', '/api/dining/menu')).body;
    expect(menu.stations?.map((s) => [s.name, s.outlet])).toEqual([
      ['热菜', 'restaurant'],
      ['水吧', 'water'],
      ['前场', 'water'],
    ]);
  });
  await step('送到水吧：单价 × 份数、口味备注、加急打包都写进出品单；在吧台屏上做、发取餐号；点菜单、台账算水吧', async () => {
    const v = await checkin();
    const r = await tagOrder(v, [{ name: '临时热牛奶', amount: 1200, quantity: 2, note: '少糖', urgent: true, takeaway: true, stationId: station['水吧'] }], 2400);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const k = await onBoard('临时热牛奶');
    expect(k).toMatchObject({ itemId: null, stationName: '水吧', outlet: 'water', quantity: 2, note: '少糖', urgent: true, takeaway: true, hold: false, status: 'queued' });
    expect(k.pickupNo).toBeGreaterThan(0);
    const lines = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v}`)).body.lines;
    expect(lines).toMatchObject([{ name: '临时热牛奶', source: 'dining', unitPrice: 1200, quantity: 2, amount: 2400 }]);
    const receipt = (await api<DiningReceipt>(ctx.app, ctx.clerk, 'GET', `/api/dining/receipt?visit=${v}`)).body;
    expect(receipt.orders.flatMap((o) => o.lines)).toMatchObject([{ name: '临时热牛奶', outlet: 'water', amount: 2400 }]);
    expect(await ledger('water')).toContain('临时热牛奶');
    expect(await ledger('restaurant')).not.toContain('临时热牛奶');
    // 审计逐行写单价、份数、档口
    const [a] = await ctx.sql<{ detail: { manualLines: unknown } }[]>`SELECT detail FROM audit_logs WHERE action = 'frontdesk_post' AND target_id = ${v}::text ORDER BY id DESC LIMIT 1`;
    expect(a!.detail.manualLines).toEqual([{ name: '临时热牛奶', amount: 1200, quantity: 2, station: '水吧' }]);
  });
  await step('档口名看不出来、后台设成水吧的同样算水吧；和菜一起下的在同一张出品单上', async () => {
    const v = await checkin();
    const r = await tagOrder(v, [{ name: '临时姜茶', amount: 900, stationId: station['前场'] }], 2700, { lines: [{ itemId: tea, quantity: 1 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const k = await onBoard('临时姜茶');
    expect(k.outlet).toBe('water');
    expect((await board()).items.filter((x) => x.orderNo === k.orderNo).map((x) => x.name)).toEqual(['柠檬茶', '临时姜茶']);
  });
  await step('餐厅的档口：只刷手牌要先选桌（与餐厅的菜一样）；送到房号的照常', async () => {
    const v = await checkin();
    const line = { name: '临时白粥', amount: 800, stationId: station['热菜'] };
    const denied = await tagOrder(v, [line], 800);
    expect(errCode(denied)).toBe('TABLE_REQUIRED');
    expect(denied.body.error.message).toContain('临时白粥');
    expect((await tagOrder(v, [line], 800, { deliverRoom: 'V8' })).status).toBe(200);
    expect(await onBoard('临时白粥')).toMatchObject({ outlet: null, deliverRoom: 'V8' });
  });
  await step('没选档口、停用的档口、超过 ¥999、份数不对、合计对不上：都拒绝，不留半截', async () => {
    const v = await checkin();
    const ok = { name: '临时项', amount: 1000, stationId: station['水吧'] };
    expect((await tagOrder(v, [{ name: '临时项', amount: 1000 }], 1000)).body.error.message).toContain('出品档口');
    expect(errCode(await tagOrder(v, [{ ...ok, stationId: station['旧档口']! }], 1000))).toBe('STATION_INACTIVE');
    expect((await tagOrder(v, [{ ...ok, amount: 99_901 }], 99_901)).body.error.message).toContain('¥999');
    expect((await tagOrder(v, [{ ...ok, quantity: 0 }], 1000)).status).toBe(400);
    expect((await tagOrder(v, [{ ...ok, quantity: 1.5 }], 1500)).status).toBe(400);
    expect(errCode(await tagOrder(v, [{ ...ok, quantity: 2 }], 1000))).toBe('PRICE_CHANGED');
    expect(
      (
        await tagOrder(
          v,
          Array.from({ length: 11 }, (_, i) => ({ ...ok, name: `临时项${i}` })),
          11_000,
        )
      ).status,
    ).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v}`)).body.lines).toEqual([]);
  });
  await step('没有「手动输入消费金额」的不能点；没有「在水吧下单」的也不能借临时项目送进水吧', async () => {
    const v = await checkin();
    const line = [{ name: '临时权限', amount: 500, stationId: station['水吧'] }];
    await without(['consume.customAmount'], async () => {
      expect((await tagOrder(v, line, 500)).status).toBe(403);
      // 菜照常能点
      expect((await tagOrder(v, [], 1800, { lines: [{ itemId: tea, quantity: 1 }] })).status).toBe(200);
    });
    await without(['dining.orderWater'], async () => expect(errCode(await tagOrder(v, line, 500))).toBe('OUTLET_FORBIDDEN'));
    expect(await onBoard('临时权限')).toBeUndefined();
  });
  await step('原样重提拿回第一次的结果（中途收走了权限也一样）；同一编号换了份数拒绝；两边同时提只记一笔', async () => {
    const v = await checkin();
    const line = { name: '临时重提', amount: 700, stationId: station['水吧'] };
    const clientKey = randomUUID();
    expect((await tagOrder(v, [line], 700, { clientKey })).status).toBe(200);
    await without(['consume.customAmount'], async () => expect((await tagOrder(v, [line], 700, { clientKey })).status).toBe(200));
    expect(errCode(await tagOrder(v, [{ ...line, quantity: 2 }], 1400, { clientKey }))).toBe('IDEMPOTENCY_CONFLICT');
    const key2 = randomUUID();
    const both = await Promise.all([tagOrder(v, [{ ...line, name: '临时并发' }], 700, { clientKey: key2 }), tagOrder(v, [{ ...line, name: '临时并发', quantity: 2 }], 1400, { clientKey: key2 })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const names = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v}`)).body.lines.map((l: { name: string }) => l.name);
    expect(names.sort()).toEqual(['临时并发', '临时重提']);
  });
  await step('退临时项目按它送到的档口核对退菜权限：送到水吧的要「退菜：水吧的菜」，有它、没有餐厅的也能退', async () => {
    const v = await checkin();
    expect((await tagOrder(v, [{ name: '临时退单', amount: 600, stationId: station['水吧'] }], 600)).status).toBe(200);
    const lines = async () => (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${v}`)).body.lines as { id: number; status: string }[];
    const id = (await lines())[0]!.id;
    const undo = () => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${id}/void`, { reason: '客人不要了', blame: 'guest' });
    await without(['dining.voidWater'], async () => expect(errCode(await undo())).toBe('OUTLET_VOID_FORBIDDEN'));
    await without(['dining.voidRestaurant'], async () => expect((await undo()).status).toBe(200));
    expect((await lines())[0]!.status).toBe('voided');
  });
  await step('前台「加项目」：没选档口的不能写备注、标加急', async () => {
    const v = await checkin();
    const post = (line: Custom) => api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v}/charges`, { clientKey: randomUUID(), lines: [], customLines: [line], expectedTotal: 1000 });
    expect(errCode(await post({ name: '清洁费', amount: 1000, note: '按实际' }))).toBe('DISH_NOTE_NOT_ALLOWED');
    expect(errCode(await post({ name: '清洁费', amount: 1000, urgent: true }))).toBe('DISH_FLAG_NOT_ALLOWED');
    expect((await post({ name: '清洁费', amount: 1000 })).status).toBe(200);
  });
});

test('记到桌台', async ({ step }) => {
  await step('只有临时项目、和菜一起都能点；等叫、备注写进出品单；结账按单价 × 份数收到', async () => {
    const s = await open('A1');
    expect((await tableOrder(s, undefined, 100)).body.error.message).toBe('请至少点一道菜');
    expect((await tableOrder(s, [], 100)).body.error.message).toBe('请至少点一道菜');
    const first = await tableOrder(s, [{ name: '临时米饭', amount: 300, quantity: 3, note: '软一点', hold: true, stationId: station['热菜'] }], 900);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(await onBoard('临时米饭')).toMatchObject({ itemId: null, tableName: 'A1', outlet: null, quantity: 3, note: '软一点', hold: true });
    const mixed = await tableOrder(s, [{ name: '临时热汤', amount: 1500, stationId: station['热菜'] }], 7300, { lines: [{ itemId: dish, quantity: 1 }] });
    expect(mixed.status, JSON.stringify(mixed.body)).toBe(200);
    expect((mixed.body as TableSessionDetail).lines.map((l) => [l.name, l.itemId, l.quantity, l.amount])).toEqual([
      ['临时米饭', null, 3, 900],
      ['小炒肉', dish, 1, 5800],
      ['临时热汤', null, 1, 1500],
    ]);
    const [a] = await ctx.sql<{ detail: { manualLines: unknown } }[]>`SELECT detail FROM audit_logs WHERE action = 'table_post' AND target_id = ${s}::text ORDER BY id DESC LIMIT 1`;
    expect(a!.detail.manualLines).toEqual([{ name: '临时热汤', amount: 1500, station: '热菜' }]);
    // 退一行再结：退掉的不收
    const soup = (mixed.body as TableSessionDetail).lines.find((l) => l.name === '临时热汤')!;
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/lines/${soup.id}/void`, { reason: '客人不要了' })).status).toBe(200);
    const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/checkout-preview?ids=${s}`)).body;
    expect(preview.totalAmount).toBe(6700);
    const paid = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/checkout', { clientKey: randomUUID(), sessionIds: [s], expectedTotal: 6700, payments: [{ method: 'cash', amount: 6700 }] });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
  });
  await step('权限、档口、单价上限与手牌同一套；原样重提不多记，换了内容拒绝', async () => {
    const s = await open('A2');
    const line = { name: '临时桌菜', amount: 600, stationId: station['热菜'] };
    await without(['consume.customAmount'], async () => expect((await tableOrder(s, [line], 600)).status).toBe(403));
    await without(['dining.orderRestaurant'], async () => expect(errCode(await tableOrder(s, [line], 600))).toBe('OUTLET_FORBIDDEN'));
    expect(errCode(await tableOrder(s, [{ ...line, stationId: station['旧档口']! }], 600))).toBe('STATION_INACTIVE');
    expect((await tableOrder(s, [{ ...line, amount: 100_000 }], 100_000)).status).toBe(400);
    const clientKey = randomUUID();
    expect((await tableOrder(s, [line], 600, { clientKey })).status).toBe(200);
    await without(['consume.customAmount'], async () => {
      const again = await tableOrder(s, [line], 600, { clientKey });
      expect(again.status).toBe(200);
      expect((again.body as TableSessionDetail).lines).toHaveLength(1);
    });
    expect(errCode(await tableOrder(s, [{ ...line, amount: 700 }], 700, { clientKey }))).toBe('IDEMPOTENCY_CONFLICT');
  });
  await step('自助桌不经收银、收不到钱：临时项目拒绝，写明到哪里记；菜照常', async () => {
    const z = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones.find((x: { name: string }) => x.name === '自助区');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${z.id}`, { name: z.name, active: true, buffet: true })).status).toBe(200);
    const s = await open('Z1');
    const denied = await tableOrder(s, [{ name: '临时海鲜', amount: 6600, stationId: station['热菜'] }], 6600);
    expect(errCode(denied)).toBe('BUFFET_CUSTOM');
    expect(denied.body.error.message).toContain('收银台');
    expect((await tableOrder(s, undefined, 5800, { lines: [{ itemId: dish, quantity: 1 }] })).status).toBe(200);
  });
});

test('厨房屏关着时：餐厅的临时项目出单就算已出餐，水吧的等吧台做；自检照样一致', async ({ step }) => {
  await step('水吧的待做、餐厅的已出餐', async () => {
    await rules({ kitchenScreen: false, trackServed: true });
    const v = await checkin();
    expect((await tagOrder(v, [{ name: '临时豆浆', amount: 600, stationId: station['前场'] }], 600)).status).toBe(200);
    expect((await tagOrder(v, [{ name: '临时馒头', amount: 200, stationId: station['热菜'] }], 200, { deliverRoom: 'V8' })).status).toBe(200);
    expect((await onBoard('临时豆浆')).status).toBe('queued');
    expect((await onBoard('临时馒头')).status).toBe('done');
  });
  await step('自检', async () => {
    expectAllOk((await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body);
  });
});

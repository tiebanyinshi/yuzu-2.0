// 平板点餐要保证厨房档口能出单（店主 2026-12-15：「平板系统点餐要保证厨房档口能出单」）：
//   · 平板刷手牌下的单、只填桌号（自助区）下的单，都和点单页一样：下单的同一个事务里给配了打印机的档口登记厨房单，
//     派发以后那台打印机打出来，单上有这道菜、份数、送到哪张桌；
//   · 打印机离线时下单照样成功，厨房单留着不丢，打印机恢复以后补打。
// 拦的是：平板下的单只记了账、厨房没出单（客人点了菜没人做）。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { DiningZonesAdmin } from '../src/shared/dining';
import type { EmenuAdmin } from '../src/shared/emenu';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { checkDevicesOnce, resumeWaitingJobs, waitForDeviceJobs } from '../src/server/modules/devices';
import { dispatchKitchenTickets } from '../src/server/modules/kitchen-print';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext, settleDeviceJobs as settle } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
let pad: string;
let hot: MockPrinter;
let stationId = 0;
let printerId = 0;
const item: Record<string, number> = {};
const visit: Record<string, number> = {};

const deps = () => ({ sql: ctx.sql, config: ctx.config });
const tabletOrder = (o: { table: string; tag?: string; lines: { itemId: number; quantity: number; note?: string }[]; total: number; avoid?: string[]; customNote?: string }) =>
  api(ctx.app, pad, 'POST', '/api/emenu/orders', {
    clientKey: randomUUID(),
    visitId: o.tag ? visit[o.tag] : 0,
    tagCode: o.tag ?? '',
    tableName: o.table,
    guests: 2,
    lines: o.lines,
    avoid: o.avoid ?? [],
    serve: null,
    customNote: o.customNote ?? '',
    expectedTotal: o.total,
  });
/** 这一单的厨房单（按档口） */
const ticketsOf = async (orderNo: string) => ctx.sql<{ id: number; stationId: number }[]>`SELECT id, station_id FROM kitchen_tickets WHERE order_no = ${orderNo} ORDER BY station_id`;
const lastOrderNo = async () => (await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items ORDER BY id DESC LIMIT 1`)[0]!.orderNo;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'padk', displayName: '大厅平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'padk');
  // 厨房单只走网口打印机（ZB11）
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
  hot = await startMockPrinter();
  const dev = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
    clientKey: randomUUID(),
    code: 'PRN-PAD-01',
    name: '中厨打印机',
    kind: 'printer',
    area: '后厨',
    connection: 'network',
    host: hot.host,
    port: hot.port,
  });
  expect(dev.status, JSON.stringify(dev.body)).toBe(200);
  printerId = dev.body.id;
  await checkDevicesOnce(ctx);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨', printerDeviceId: printerId });
  expect(st.status, JSON.stringify(st.body)).toBe(200);
  stationId = st.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  for (const [name, price] of [
    ['小炒肉', 5800],
    ['清蒸鱼', 8800],
  ] as const) {
    item[name] = await addItem(ctx, { name, category: '餐饮', price });
  }
  await mapItems(
    ctx,
    Object.values(item).map((id) => ({ id, stationId, slot: 'restaurant:餐饮' })),
  );
  for (const [name, area] of [
    ['Z1', '自助区'],
    ['P1', '大厅'],
  ] as const) {
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 })).status).toBe(200);
  }
  const zones = (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones;
  const z = zones.find((x) => x.name === '自助区')!;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${z.id}`, { name: z.name, active: true, buffet: true })).status).toBe(200);
  // 平板菜单：两道菜排在一页上
  const admin = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
  // 点单密码 2027-01-02 起默认要（MX4）：这一份不测它，关掉
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: (await admin()).rulesRev, enabled: true, requirePin: false })).status).toBe(200);
  const dishIds: number[] = [];
  for (const name of ['小炒肉', '清蒸鱼']) {
    const r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name, specs: [{ itemId: item[name] }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    dishIds.push(r.body.dishes.find((d) => d.name === name)!.id);
  }
  const cat = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '全天' });
  const c = cat.body.categories.find((x) => x.name === '全天')!;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${c.id}/pages`, { version: c.version, pages: [{ layout: 'duo_row', dishIds }] })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 9, width: 3, zone: 'male' })).status).toBe(200);
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'K001', zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  visit.K001 = r.body.visits[0].id;
}, 60_000);
afterAll(async () => {
  await waitForDeviceJobs();
  await hot?.close();
  await ctx?.close();
});

test('平板下的单厨房出单', async ({ step }) => {
  await step('刷手牌下的单：登记了中厨的厨房单，派发以后打出来，单上有菜、份数、桌号', async () => {
    const h0 = hot.texts().length;
    const r = await tabletOrder({ table: 'P1', tag: 'K001', lines: [{ itemId: item['小炒肉']!, quantity: 2 }], total: 11600 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const orderNo = await lastOrderNo();
    expect((await ticketsOf(orderNo)).map((t) => t.stationId)).toEqual([stationId]);
    expect(await dispatchKitchenTickets(deps(), {})).toBeGreaterThanOrEqual(1);
    await settle();
    const out = hot.texts().slice(h0);
    expect(out).toHaveLength(1);
    for (const s of ['中厨', '小炒肉', '×2', 'P1 桌 · 手牌 K001']) expect(out[0], s).toContain(s);
  });
  await step('只填桌号（自助区）下的单：一样登记、打出来', async () => {
    const h0 = hot.texts().length;
    const r = await tabletOrder({ table: 'Z1', lines: [{ itemId: item['清蒸鱼']!, quantity: 1 }], total: 8800 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const orderNo = await lastOrderNo();
    expect((await ticketsOf(orderNo)).map((t) => t.stationId)).toEqual([stationId]);
    await dispatchKitchenTickets(deps(), {});
    await settle();
    const out = hot.texts().slice(h0);
    expect(out).toHaveLength(1);
    for (const s of ['清蒸鱼', 'Z1']) expect(out[0], s).toContain(s);
  });
  await step('单品备注只印在对应菜下，整单备注只印在最下面一行（不再复制到所有菜）', async () => {
    const h0 = hot.texts().length;
    const r = await tabletOrder({
      table: 'Z1',
      lines: [
        { itemId: item['小炒肉']!, quantity: 2, note: '不要辣' },
        { itemId: item['清蒸鱼']!, quantity: 1 },
      ],
      total: 5800 * 2 + 8800,
      customNote: '老人同桌慢点上',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await dispatchKitchenTickets(deps(), {});
    await settle();
    const out = hot.texts().slice(h0);
    expect(out).toHaveLength(1);
    const slip = out[0]!;
    // 单品备注只出现一次，且夹在小炒肉与清蒸鱼之间
    expect(slip.split('不要辣')).toHaveLength(2);
    expect(slip.indexOf('小炒肉')).toBeLessThan(slip.indexOf('不要辣'));
    expect(slip.indexOf('不要辣')).toBeLessThan(slip.indexOf('清蒸鱼'));
    // 整单备注只出现一次，且在最下面（晚于合计行）
    expect(slip.split('整单备注：老人同桌慢点上')).toHaveLength(2);
    expect(slip.indexOf('共 2 道 3 份')).toBeLessThan(slip.indexOf('整单备注：老人同桌慢点上'));
  });
  await step('打印机离线：平板照样下成，厨房单留着；打印机恢复以后补打出来', async () => {
    const port = hot.port;
    await hot.close();
    await checkDevicesOnce(ctx);
    const r = await tabletOrder({ table: 'Z1', lines: [{ itemId: item['小炒肉']!, quantity: 1 }], total: 5800 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const orderNo = await lastOrderNo();
    expect((await ticketsOf(orderNo)).map((t) => t.stationId)).toEqual([stationId]);
    await dispatchKitchenTickets(deps(), {});
    await settle();
    // 打印机恢复（同一个地址重新开起来），恢复以后补打
    hot = await startMockPrinter({ port });
    await checkDevicesOnce(ctx);
    await resumeWaitingJobs(deps());
    await dispatchKitchenTickets(deps(), {});
    await settle();
    expect(hot.texts().some((t) => t.includes('小炒肉') && t.includes('Z1'))).toBe(true);
  });
});

// 餐厅第 3b 批（docs/DINING_BUFFET_ROOM.md 第 5.2 节「断网」）· 平板断网应急：断网时存在平板上的单，网通了补发。
// 只能只填桌号（ZB21）、开着点单密码也不再输（ZB20，经办人记平板、操作记录写明没核对）、记下平板上下单的那一刻、
// 厨房单头写「断网补单 · 平板 12:03 下的」、存下以后这张桌清过台的不补发、同一编号补发两次只生效一次。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DiningZonesAdmin } from '../src/shared/dining';
import type { EmenuAdmin } from '../src/shared/emenu';
import { checkDevicesOnce, waitForDeviceJobs } from '../src/server/modules/devices';
import { dispatchKitchenTickets } from '../src/server/modules/kitchen-print';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { createStaff } from '../src/server/modules/staff';
import { clockIn } from '../src/server/lib/dates';
import { api, login, mapItems, PASSWORD, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
let pad: string;
let padId: number;
let hot: MockPrinter;
const item: Record<string, number> = {};
const table: Record<string, number> = {};

const admin = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
const rules = async (patch: Record<string, unknown>) => api<EmenuAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: (await admin()).rulesRev, ...patch });
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
/** 平板下单：带 queuedAt 的是断网存在平板上、网通后补发的 */
const tabletOrder = (o: { table: string; queuedAt?: Date; key?: string; tag?: { visitId: number; code: string }; pin?: string; quantity?: number }) =>
  api(ctx.app, pad, 'POST', '/api/emenu/orders', {
    clientKey: o.key ?? randomUUID(),
    visitId: o.tag?.visitId ?? 0,
    tagCode: o.tag?.code ?? '',
    tableName: o.table,
    guests: 2,
    lines: [{ itemId: item['小炒肉']!, quantity: o.quantity ?? 1 }],
    avoid: [],
    serve: null,
    customNote: '',
    expectedTotal: 5800 * (o.quantity ?? 1),
    ...(o.queuedAt ? { queuedAt: o.queuedAt.toISOString() } : {}),
    ...(o.pin !== undefined ? { pin: o.pin } : {}),
  });
const orderRow = async (key: string) =>
  (
    await ctx.sql<{ placedAt: number | null; createdAt: number; waiterId: number; orderNo: string }[]>`
      SELECT (extract(epoch FROM placed_at) * 1000)::float8 AS placed_at, (extract(epoch FROM created_at) * 1000)::float8 AS created_at, waiter_id, order_no
      FROM emenu_orders WHERE client_key = ${key}`
  )[0];
const openSessionOf = async (tableId: number) => (await ctx.sql<{ id: number }[]>`SELECT id FROM table_sessions WHERE table_id = ${tableId} AND status = 'open' ORDER BY id`).map((r) => Number(r.id));
const printedSince = async (from: number) => {
  await dispatchKitchenTickets({ sql: ctx.sql, config: ctx.config }, {});
  await waitForDeviceJobs();
  await new Promise((r) => setTimeout(r, 50));
  return hot.texts().slice(from);
};

beforeAll(async () => {
  ctx = await setup();
  padId = await createStaff(ctx.sql, { username: 'pad1', displayName: '自助区平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'pad1');
  // 厨房单只走网口打印机：打印方式改成网口，档口配一台模拟打印机
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
  hot = await startMockPrinter();
  const dev = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
    clientKey: randomUUID(),
    code: 'PRN-ZC-01',
    name: '中厨打印机',
    kind: 'printer',
    area: '后厨',
    connection: 'network',
    host: hot.host,
    port: hot.port,
  });
  expect(dev.status, JSON.stringify(dev.body)).toBe(200);
  await checkDevicesOnce(ctx);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  // 点单密码 2027-01-02 起默认要（MX4）：这一份不测它，关掉
  expect((await rules({ enabled: true, requirePin: false })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨', printerDeviceId: dev.body.id });
  expect(st.status, JSON.stringify(st.body)).toBe(200);
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  const c = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '小炒肉', category: '热菜', price: 5800 });
  item['小炒肉'] = c.body.items.find((i: { name: string }) => i.name === '小炒肉').id;
  await mapItems(ctx, [{ id: item['小炒肉']!, stationId, slot: 'restaurant:餐饮' }]);
  for (const name of ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area: '自助区', seats: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
  const dish = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name: '小炒肉', specs: [{ itemId: item['小炒肉'] }] });
  const cat = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '全天' });
  const cc = cat.body.categories.find((x) => x.name === '全天')!;
  const dishIds = [dish.body.dishes.find((d) => d.name === '小炒肉')!.id];
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${cc.id}/pages`, { version: cc.version, pages: [{ layout: 'trio_row', dishIds }] })).status).toBe(200);
  // 自助餐区（菜单配置第 2 批起在「餐饮设置 → 分区」里开）
  const zone = (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones.find((z) => z.name === '自助区')!;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${zone.id}`, { name: zone.name, active: true, buffet: true })).status).toBe(200);
}, 60_000);
afterAll(async () => {
  await waitForDeviceJobs();
  await hot?.close();
  await ctx?.close();
});

describe('断网补单', () => {
  test('补发时核对桌号、时间和开台记录', async ({ step }) => {
    await step('只填桌号的单补发：记下平板上下单的那一刻；厨房单头写「断网补单 · 平板 12:03 下的」；同一编号补发两次只生效一次', async () => {
      const from = hot.texts().length;
      const key = randomUUID();
      const placed = minutesAgo(25);
      const r = await tabletOrder({ table: 'Z1', queuedAt: placed, key });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.replayed).toBe(false);
      const row = await orderRow(key);
      expect(row!.placedAt).toBe(placed.getTime());
      const again = await tabletOrder({ table: 'Z1', queuedAt: placed, key });
      expect(again.status).toBe(200);
      expect(again.body.replayed).toBe(true);
      expect((await ctx.sql`SELECT 1 FROM emenu_orders WHERE client_key = ${key}`).length).toBe(1);
      const out = await printedSince(from);
      expect(out.length).toBe(1);
      expect(out[0]).toContain(`断网补单 · 平板 ${clockIn(ctx.config.timezone, placed)} 下的`);
      expect(out[0]).toContain('小炒肉');
      // 当场下的单不写
      const plainKey = randomUUID();
      const now = await tabletOrder({ table: 'Z1', key: plainKey });
      expect(now.status, JSON.stringify(now.body)).toBe(200);
      const plain = await printedSince(from + 1);
      expect(plain.length).toBe(1);
      expect(plain[0]).not.toContain('断网补单');
      expect((await orderRow(plainKey))!.placedAt).toBeNull();
    });

    await step('开着点单密码也不用输（ZB20）：经办人记这台平板，操作记录写明没核对点单密码；当场下的照旧要密码', async () => {
      expect((await rules({ requirePin: true })).status).toBe(200);
      try {
        const noPin = await tabletOrder({ table: 'Z2' });
        expect(noPin.status).not.toBe(200);
        const key = randomUUID();
        const r = await tabletOrder({ table: 'Z2', queuedAt: minutesAgo(3), key });
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        const row = await orderRow(key);
        expect(Number(row!.waiterId)).toBe(padId);
        const [audit] = await ctx.sql<{ detail: { summary: string; offline?: boolean } }[]>`
        SELECT detail FROM audit_logs WHERE action = 'emenu_order' AND detail->>'orderNo' = ${row!.orderNo}`;
        expect(audit!.detail.offline).toBe(true);
        expect(audit!.detail.summary).toMatch(/^断网补单（没核对点单密码）：平板 \d\d:\d\d 下的/);
      } finally {
        expect((await rules({ requirePin: false })).status).toBe(200);
      }
    });

    await step('补发的单只能只填桌号（ZB21）；平板的钟比门店系统快的按收到的时刻记', async () => {
      const tagged = await tabletOrder({ table: 'Z3', queuedAt: minutesAgo(1), tag: { visitId: 9, code: 'B001' } });
      expect(tagged.status).toBe(400);
      const key = randomUUID();
      const ahead = await tabletOrder({ table: 'Z3', queuedAt: new Date(Date.now() + 10 * 60_000), key });
      expect(ahead.status, JSON.stringify(ahead.body)).toBe(200);
      const row = await orderRow(key);
      expect(row!.placedAt).toBeLessThanOrEqual(row!.createdAt);
    });

    await step('存下以后这张桌清过台的不补发（上一拨客人点的）：拒绝、桌上不另开台；清台以后存的照常补发', async () => {
      const placed = minutesAgo(2);
      const opened = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table.Z4, guests: 2 });
      expect(opened.status, JSON.stringify(opened.body)).toBe(200);
      const cleared = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${opened.body.id}/buffet-clear`, { clientKey: randomUUID() });
      expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
      const key = randomUUID();
      const r = await tabletOrder({ table: 'Z4', queuedAt: placed, key });
      expect(r.status).toBe(409);
      expect(code(r)).toBe('OFFLINE_TABLE_CLEARED');
      expect((r.body as { error: { message: string } }).error.message).toContain('请服务员问一下客人');
      expect(await orderRow(key)).toBeUndefined();
      expect(await openSessionOf(table.Z4!)).toEqual([]);
      const later = await tabletOrder({ table: 'Z4', queuedAt: new Date() });
      expect(later.status, JSON.stringify(later.body)).toBe(200);
      expect((await openSessionOf(table.Z4!)).length).toBe(1);
    });

    await step('存下以后坐着的客人换了桌的也不补发（Codex #304）：换台把开台挪到新桌，原来那张桌上查不到后来清台；后来坐下的客人账上不记上一拨的菜', async () => {
      const opened = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table.Z5, guests: 2 });
      expect(opened.status, JSON.stringify(opened.body)).toBe(200);
      const placed = minutesAgo(2);
      // 换到 Z6、在 Z6 清台；后来又有一拨客人坐 Z5
      const moved = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${opened.body.id}/move`, { toTableId: table.Z6, reason: '客人要换桌' });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      const cleared = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${opened.body.id}/buffet-clear`, { clientKey: randomUUID() });
      expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
      const next = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table.Z5, guests: 3 });
      expect(next.status, JSON.stringify(next.body)).toBe(200);
      const bill = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines bl JOIN table_sessions s ON s.bill_id = bl.bill_id WHERE s.id = ${next.body.id}`)[0]!.n;
      const before = await bill();
      const key = randomUUID();
      const r = await tabletOrder({ table: 'Z5', queuedAt: placed, key });
      expect(r.status).toBe(409);
      expect(code(r)).toBe('OFFLINE_TABLE_CLEARED');
      expect((r.body as { error: { message: string } }).error.message).toContain('换过台');
      expect(await orderRow(key)).toBeUndefined();
      expect(await bill()).toBe(before);
      // 只换了台、还没清台的也一样：原来这张桌上的客人已经不在了
      const third = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table.Z7, guests: 2 });
      const placed2 = minutesAgo(1);
      expect((await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${third.body.id}/move`, { toTableId: table.Z6, reason: '客人要换桌' })).status).toBe(200);
      const r2 = await tabletOrder({ table: 'Z7', queuedAt: placed2 });
      expect(r2.status).toBe(409);
      expect(code(r2)).toBe('OFFLINE_TABLE_CLEARED');
      expect(await openSessionOf(table.Z7!)).toEqual([]);
    });
  });

  it('同店另一平板也不能查回、重提或作废带原操作人上下文的离线单', async () => {
    await createStaff(ctx.sql, { username: 'pad2', displayName: '同店另一台平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
    const another = await login(ctx.app, 'pad2');
    const me = await api<{ store: { id: number } }>(ctx.app, pad, 'GET', '/api/auth/me');
    expect(me.status).toBe(200);
    const scope = new URLSearchParams({ pendingStoreId: String(me.body.store.id), pendingStaffId: String(padId) }).toString();
    const body = (key: string) => ({
      clientKey: key,
      visitId: 0,
      tagCode: '',
      tableName: 'Z1',
      guests: 2,
      lines: [{ itemId: item['小炒肉']!, quantity: 1 }],
      avoid: [],
      serve: null,
      customNote: '',
      expectedTotal: 5800,
      queuedAt: new Date().toISOString(),
    });
    const postedKey = randomUUID();
    const posted = await api(ctx.app, pad, 'POST', `/api/emenu/orders?${scope}`, body(postedKey));
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    const pendingKey = randomUUID();
    const pendingBody = body(pendingKey);

    const denied = [
      await api(ctx.app, another, 'GET', `/api/emenu/orders/by-key/${postedKey}?${scope}`),
      await api(ctx.app, another, 'POST', `/api/emenu/orders?${scope}`, pendingBody),
      await api(ctx.app, another, 'POST', `/api/emenu/orders/by-key/${pendingKey}/abandon?${scope}`, {}),
    ];
    for (const result of denied) {
      expect.soft(result.status).toBe(409);
      expect.soft(code(result)).toBe('EMENU_PENDING_CONTEXT_CHANGED');
    }
    expect(await orderRow(pendingKey)).toBeUndefined();
    const pending = await api(ctx.app, pad, 'GET', `/api/emenu/orders/by-key/${pendingKey}?${scope}`);
    expect(pending.status).toBe(200);
    expect(pending.body).toEqual({ found: false, abandoned: false });

    const accepted = await api(ctx.app, pad, 'POST', `/api/emenu/orders?${scope}`, pendingBody);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const found = await api(ctx.app, pad, 'GET', `/api/emenu/orders/by-key/${pendingKey}?${scope}`);
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ found: true });
    expect(Number((await orderRow(pendingKey))?.waiterId)).toBe(padId);
  });
});

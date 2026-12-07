// 餐厅第 2 批（店主 2026-12-06、12-07，docs/DINING_BUFFET_ROOM.md 第 5 节）：总档口与分档口、传菜单、退菜加急起菜的小单。
// 上级档口只一层（并发也守住）、总单与分单（同一单同一道菜一张，ZB12）、传菜方案三选一（ZB3）且切换只影响之后的单、
// 区域单一单一张（ZB15）与「其他」兜底（ZB16）、小单打到打过这道菜的每台且原单没交出去的不补（ZB17）、传菜方案按店配。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiningAdmin, KitchenPassConfig } from '../src/shared/dining';
import type { KitchenPrintAlerts } from '../src/shared/kitchen-print';
import { checkDevicesOnce, waitForDeviceJobs } from '../src/server/modules/devices';
import { dispatchKitchenTickets } from '../src/server/modules/kitchen-print';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let cook: string;
let tagNo = 0;
const item: Record<string, number> = {};
const station: Record<string, number> = {};
const printer: Record<string, number> = {};
const mock: Record<string, MockPrinter> = {};
const table: Record<string, number> = {};

type Ticket = { id: number; kind: string; route: string; stationId: number | null; stationIds: number[] | null; itemId: number | null; area: string | null; changeKind: string | null };

const deps = () => ({ sql: ctx.sql, config: ctx.config });
const dispatch = () => dispatchKitchenTickets(deps(), {});
const settle = async () => {
  await waitForDeviceJobs();
  await new Promise((r) => setTimeout(r, 50));
};
/** 派发并等打完，返回各台这一轮打出来的 */
const run = async () => {
  const from = Object.fromEntries(Object.entries(mock).map(([k, p]) => [k, p.texts().length]));
  await dispatch();
  await settle();
  return Object.fromEntries(Object.entries(mock).map(([k, p]) => [k, p.texts().slice(from[k])])) as Record<string, string[]>;
};
const tickets = async (orderNo: string) =>
  (
    await ctx.sql<Ticket[]>`
      SELECT id, kind, route, station_id, station_ids, item_id, area, change_kind FROM kitchen_tickets WHERE order_no = ${orderNo} ORDER BY id`
  ).map((t) => ({
    ...t,
    id: Number(t.id),
    stationId: t.stationId === null ? null : Number(t.stationId),
    stationIds: t.stationIds?.map(Number) ?? null,
    itemId: t.itemId === null ? null : Number(t.itemId),
  }));
const shape = (list: Ticket[]) =>
  list.map((t) => `${t.kind}/${t.route}/${t.stationId === null ? t.area || '其他' : Object.keys(station).find((k) => station[k] === t.stationId)}${t.changeKind ? `/${t.changeKind}` : ''}`).sort();
const sum = (prices: Record<string, number>, lines: { itemId: number; quantity: number }[]) =>
  lines.reduce((s, l) => s + prices[Object.keys(item).find((k) => item[k] === l.itemId)!]! * l.quantity, 0);
const PRICE: Record<string, number> = { 宫保鸡丁: 4800, 清蒸鱼: 12800, 红烧肉: 6800, 拍黄瓜: 1800 };

/** 手牌客人下一单，返回单号 */
const order = async (lines: { itemId: number; quantity: number; note?: string }[]) => {
  tagNo += 1;
  const code = `Q${String(tagNo).padStart(3, '0')}`;
  const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male' }] });
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  const visitId = v.body.visits[0].id as number;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines, expectedTotal: sum(PRICE, lines) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const [k] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE visit_id = ${visitId} ORDER BY id DESC LIMIT 1`;
  return k!.orderNo;
};
/** 桌台开台下一单，返回单号与开台编号 */
const tableOrder = async (tableName: string, lines: { itemId: number; quantity: number; note?: string }[]) => {
  const open = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: table[tableName], guests: 2 });
  expect(open.status, JSON.stringify(open.body)).toBe(200);
  const sessionId = open.body.id as number;
  const r = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal: sum(PRICE, lines) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const [k] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE table_session_id = ${sessionId} ORDER BY id DESC LIMIT 1`;
  return { orderNo: k!.orderNo, sessionId };
};
const kitchenItem = async (orderNo: string, name: string) => {
  const [k] = await ctx.sql<{ id: number; billLineId: number }[]>`
    SELECT k.id, k.bill_line_id FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id WHERE k.order_no = ${orderNo} AND bl.name = ${name} ORDER BY k.id LIMIT 1`;
  return { id: Number(k!.id), billLineId: Number(k!.billLineId) };
};
const voidLine = async (billLineId: number, reason: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/lines/${billLineId}/void`, { reason });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const flags = async (ids: number[], body: Record<string, boolean>) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/items/flags', { ids, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const passConfig = async () => (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.pass as KitchenPassConfig;
/** 存传菜方案：不带操作编号、版本的用新编号和现在的版本 */
type PassBody = { mode: string; passPrinters?: { stationId: number; deviceId: number }[]; areaPrinters?: { area: string; deviceId: number }[]; clientKey?: string; expectedVersion?: number };
const savePass = async (body: PassBody, cookie = ctx.owner) =>
  api<DiningAdmin>(ctx.app, cookie, 'PUT', '/api/admin/dining/pass', {
    clientKey: randomUUID(),
    expectedVersion: (await passConfig()).version,
    passPrinters: [],
    areaPrinters: [],
    ...body,
  });
/** 传菜方案切换，打印机配置照旧（中厨、凉菜的传菜口都是传菜机；散桌是大厅机，「其他」是其他机） */
const PASS_PRINTERS = () => [
  { stationId: station['中厨']!, deviceId: printer['传菜机']! },
  { stationId: station['凉菜']!, deviceId: printer['传菜机']! },
];
const AREA_PRINTERS = () => [
  { area: '散桌', deviceId: printer['大厅机']! },
  { area: '', deviceId: printer['其他机']! },
];
const setMode = async (mode: 'none' | 'pass' | 'area') => {
  const r = await savePass({ mode, passPrinters: PASS_PRINTERS(), areaPrinters: AREA_PRINTERS() });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const putStation = (id: number, body: Record<string, unknown>) => api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/stations/${id}`, { sortOrder: 0, active: true, ...body });

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'cook', displayName: '厨房', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  cook = await login(ctx.app, 'cook');
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
  for (const [code, name] of [
    ['PRN-ZC', '中厨机'],
    ['PRN-CG', '炒锅机'],
    ['PRN-LC', '凉菜机'],
    ['PRN-CC', '传菜机'],
    ['PRN-DT', '大厅机'],
    ['PRN-QT', '其他机'],
  ] as const) {
    const p = await startMockPrinter();
    mock[name] = p;
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/devices', { clientKey: randomUUID(), code, name, kind: 'printer', area: '后厨', connection: 'network', host: p.host, port: p.port });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    printer[name] = r.body.id;
  }
  await checkDevicesOnce(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
  for (const [name, price] of Object.entries(PRICE)) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name, category: '餐饮', price });
    expect(r.status).toBe(200);
    item[name] = r.body.items.find((i: { name: string }) => i.name === name).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, firstCupFree: false, tablesEnabled: true })).status).toBe(200);
  for (const [name, area] of [
    // 桌开了台就占着（有菜撤不了台），每个用例各用各的桌
    ['A1', '散桌'],
    ['A2', '散桌'],
    ['A3', '散桌'],
    ['A4', '散桌'],
    ['A5', '散桌'],
    ['B1', '景观包厢'],
    ['B2', '景观包厢'],
    ['C1', ''],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
}, 60_000);
afterAll(async () => {
  await waitForDeviceJobs();
  for (const p of Object.values(mock)) await p.close();
  await ctx?.close();
});

describe('后台：上级档口只一层', () => {
  it('新建档口时选上级；上级不能是分档口、不能是自己、不能停用；有分档口的不能再挂到别处；改上级记审计', async () => {
    for (const [name, p, parent] of [
      ['中厨', '中厨机', null],
      ['凉菜', '凉菜机', null],
      ['炒锅', '炒锅机', '中厨'],
      ['蒸锅', null, '中厨'],
    ] as const) {
      const r = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', {
        name,
        printerDeviceId: p ? printer[p] : null,
        parentId: parent ? station[parent] : null,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      station[name] = r.body.stations.find((s) => s.name === name)!.id;
    }
    const admin = (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body;
    expect(Object.fromEntries(admin.stations.map((s) => [s.name, s.parentId ?? null]))).toEqual({ 中厨: null, 凉菜: null, 炒锅: station['中厨'], 蒸锅: station['中厨'] });
    // 上级是分档口（只一层）
    const deep = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '小炒', parentId: station['炒锅'] });
    expect(deep.status).toBe(422);
    expect(deep.body.error.code).toBe('STATION_PARENT_INVALID');
    // 有分档口的总档口不能再挂到别的档口下面
    const nested = await putStation(station['中厨']!, { name: '中厨', parentId: station['凉菜'] });
    expect((nested.body as unknown as { error: { code: string } }).error.code).toBe('STATION_PARENT_INVALID');
    // 自己、不存在、停用的
    expect(((await putStation(station['凉菜']!, { name: '凉菜', parentId: station['凉菜'] })).body as unknown as { error: { code: string } }).error.code).toBe('STATION_PARENT_INVALID');
    expect((await putStation(station['凉菜']!, { name: '凉菜', parentId: 999999 })).status).toBe(404);
    const off = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '停用档口' });
    const offId = off.body.stations.find((s) => s.name === '停用档口')!.id;
    expect((await putStation(offId, { name: '停用档口', active: false })).status).toBe(200);
    expect(((await putStation(station['凉菜']!, { name: '凉菜', parentId: offId })).body as unknown as { error: { code: string } }).error.code).toBe('STATION_PARENT_INVALID');
    // 不带上级的修改不动上级；改上级写进审计
    expect((await putStation(station['蒸锅']!, { name: '蒸锅' })).body.stations.find((s) => s.name === '蒸锅')?.parentId).toBe(station['中厨']);
    expect((await putStation(station['蒸锅']!, { name: '蒸锅', parentId: null })).body.stations.find((s) => s.name === '蒸锅')?.parentId).toBeNull();
    expect((await putStation(station['蒸锅']!, { name: '蒸锅', parentId: station['中厨'] })).status).toBe(200);
    const [audit] = await ctx.sql<{ summary: string }[]>`
      SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'kitchen_station_saved' AND target_id = ${station['蒸锅']!} ORDER BY id DESC LIMIT 1`;
    expect(audit!.summary).toContain('上级档口 没有 → 中厨');
    // 店员不能改
    expect((await api(ctx.app, ctx.clerk, 'PUT', `/api/admin/dining/stations/${station['凉菜']}`, { name: '凉菜', sortOrder: 0, active: true, parentId: station['中厨'] })).status).toBe(403);
    expect(
      (
        await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/items', {
          items: [
            { id: item['宫保鸡丁'], stationId: station['炒锅'] },
            { id: item['清蒸鱼'], stationId: station['蒸锅'] },
            { id: item['红烧肉'], stationId: station['中厨'] },
            { id: item['拍黄瓜'], stationId: station['凉菜'] },
          ],
        })
      ).status,
    ).toBe(200);
  });

  it('下单正占着档口（插出品单时外键检查的 KEY SHARE）：改上级不用等下单那一笔（Codex #288 第 1 轮：原来 FOR UPDATE 会和下单互等）', async () => {
    const ids: Record<string, number> = {};
    for (const name of ['外键P', '外键Q']) {
      const r = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
      ids[name] = r.body.stations.find((s) => s.name === name)!.id;
    }
    let release!: () => void;
    let locked!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const ready = new Promise<void>((r) => (locked = r));
    // 下单那一笔：先插了 Q 的菜（对 Q 是 KEY SHARE），接着还要插 P 的菜（对 P 也是 KEY SHARE）——这里两个都先占着
    const holder = ctx.sql.begin(async (tx) => {
      await tx`SELECT id FROM kitchen_stations WHERE id IN ${tx([ids['外键P']!, ids['外键Q']!])} ORDER BY id FOR KEY SHARE`;
      locked();
      await gate;
    });
    await ready;
    const put = putStation(ids['外键P']!, { name: '外键P', parentId: ids['外键Q'] });
    const first = await Promise.race([put.then(() => 'done'), new Promise((r) => setTimeout(() => r('waiting'), 3000))]);
    release();
    await holder;
    const res = await put;
    expect(first).toBe('done');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    for (const name of ['外键P', '外键Q']) expect((await putStation(ids[name]!, { name, active: false, parentId: null })).status).toBe(200);
  });

  it('同时把 X 挂到 Y 下、把 Y 挂到 Z 下：只成一个，不会出现两层', async () => {
    const ids: Record<string, number> = {};
    for (const name of ['并发X', '并发Y', '并发Z']) {
      const r = await api<DiningAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
      ids[name] = r.body.stations.find((s) => s.name === name)!.id;
    }
    for (let round = 0; round < 3; round += 1) {
      const [a, b] = await Promise.all([putStation(ids['并发X']!, { name: '并发X', parentId: ids['并发Y'] }), putStation(ids['并发Y']!, { name: '并发Y', parentId: ids['并发Z'] })]);
      expect([a.status, b.status].sort()).toEqual([200, 422]);
      const rows = await ctx.sql<{ id: number; parentId: number | null }[]>`SELECT id, parent_id FROM kitchen_stations WHERE id IN ${ctx.sql(Object.values(ids))}`;
      const parentOf = new Map(rows.map((r) => [Number(r.id), r.parentId === null ? null : Number(r.parentId)]));
      for (const [, p] of parentOf) if (p !== null) expect(parentOf.get(p)).toBeNull();
      // 复原，再来一轮
      await putStation(ids['并发X']!, { name: '并发X', parentId: null });
      await putStation(ids['并发Y']!, { name: '并发Y', parentId: null });
    }
    for (const name of Object.keys(ids)) expect((await putStation(ids[name]!, { name, active: false, parentId: null })).status).toBe(200);
  });
});

describe('后台：传菜方案', () => {
  it('默认不出；传菜口只配总档口；打印机照出单打印机的规矩；同一档口、区域不能配两台；店员不能改；存了记审计', async () => {
    const before = await passConfig();
    expect(before).toMatchObject({ mode: 'none', passPrinters: [], areaPrinters: [], updatedAt: null });
    expect(before.areas.slice(0, 4)).toEqual(['散桌', '景观包厢', '休闲水吧区', '休息果吧区']);
    const child = await savePass({ mode: 'pass', passPrinters: [{ stationId: station['炒锅']!, deviceId: printer['传菜机']! }] });
    expect(child.status).toBe(422);
    expect((child.body as unknown as { error: { code: string } }).error.code).toBe('STATION_PARENT_INVALID');
    expect((await savePass({ mode: 'area', areaPrinters: [{ area: '散桌', deviceId: 999999 }] })).status).toBe(404);
    expect(
      (
        await savePass({
          mode: 'area',
          areaPrinters: [
            { area: '散桌', deviceId: printer['大厅机']! },
            { area: '散桌', deviceId: printer['其他机']! },
          ],
        })
      ).status,
    ).toBe(400);
    expect((await savePass({ mode: 'bogus' })).status).toBe(400);
    expect((await savePass({ mode: 'pass' }, ctx.clerk)).status).toBe(403);
    const ok = await savePass({ mode: 'pass', passPrinters: PASS_PRINTERS(), areaPrinters: AREA_PRINTERS() });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.pass).toMatchObject({
      mode: 'pass',
      passPrinters: PASS_PRINTERS().sort((a, b) => a.stationId - b.stationId),
      areaPrinters: AREA_PRINTERS().sort((a, b) => a.area.localeCompare(b.area)),
      updatedBy: expect.any(String),
    });
    const [audit] = await ctx.sql<{ summary: string }[]>`SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'kitchen_pass_saved' ORDER BY id DESC LIMIT 1`;
    expect(audit!.summary).toContain('传菜方案 不出传菜单 → 传菜口');
    expect(audit!.summary).toContain('中厨→传菜机');
    expect(audit!.summary).toContain('其他→其他机');
    // 已配着的打印机后来停用了：照旧能改别的（只核对新配的）
    await ctx.sql`UPDATE devices SET enabled = false WHERE id = ${printer['其他机']!}`;
    try {
      expect((await savePass({ mode: 'none', passPrinters: PASS_PRINTERS(), areaPrinters: AREA_PRINTERS() })).status).toBe(200);
      const fresh = await savePass({ mode: 'none', passPrinters: PASS_PRINTERS(), areaPrinters: [...AREA_PRINTERS(), { area: '景观包厢', deviceId: printer['其他机']! }] });
      expect((fresh.body as unknown as { error: { code: string } }).error.code).toBe('DEVICE_DISABLED');
    } finally {
      await ctx.sql`UPDATE devices SET enabled = true WHERE id = ${printer['其他机']!}`;
    }
  });
});

describe('后台：传菜方案的操作编号与版本（Codex #288 第 1 轮）', () => {
  it('原样重提按存好了算、不多记；用过的编号换了内容拒绝；保存 A 没收到结果、改成 B 存上了，后到的 A 拒绝（盖不掉 B）', async () => {
    const v0 = (await passConfig()).version;
    const put = (body: Required<Pick<PassBody, 'clientKey' | 'expectedVersion'>> & PassBody) =>
      api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/pass', { passPrinters: PASS_PRINTERS(), areaPrinters: AREA_PRINTERS(), ...body });
    const audits = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'kitchen_pass_saved'`)[0]!.n);
    const mode = (await passConfig()).mode === 'area' ? 'pass' : 'area';
    const a = { clientKey: randomUUID(), expectedVersion: v0, mode };
    const first = await put(a);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.pass).toMatchObject({ mode, version: v0 + 1 });
    const n = await audits();
    // 原样重提：存好了，版本不再加、不多记审计
    const again = await put(a);
    expect(again.status).toBe(200);
    expect(again.body.pass).toMatchObject({ mode, version: v0 + 1 });
    expect(await audits()).toBe(n);
    // 同一个编号换了内容
    const reused = await put({ ...a, mode: 'none' });
    expect(reused.status).toBe(409);
    expect((reused.body as unknown as { error: { code: string } }).error.code).toBe('IDEMPOTENCY_CONFLICT');
    // A、B 都照 v0+1 改：B 先存上，后到的 A 拒绝，方案还是 B 的
    const b = await put({ clientKey: randomUUID(), expectedVersion: v0 + 1, mode: 'none' });
    expect(b.status).toBe(200);
    const late = await put({ clientKey: randomUUID(), expectedVersion: v0 + 1, mode });
    expect(late.status).toBe(409);
    expect((late.body as unknown as { error: { code: string } }).error.code).toBe('VERSION_CONFLICT');
    // 最早那次原样重提也盖不掉 B
    expect((await put(a)).status).toBe(409);
    expect(await passConfig()).toMatchObject({ mode: 'none', version: v0 + 2 });
  });
});

describe('总档口与分档口', () => {
  it('总档口一张总单（它和分档口的菜），分档口一道菜一张分单，没配打印机的分档口不出，独立档口照第 1 批', async () => {
    await setMode('none');
    const lines = [
      { itemId: item['宫保鸡丁']!, quantity: 2 },
      { itemId: item['清蒸鱼']!, quantity: 1 },
      { itemId: item['红烧肉']!, quantity: 1, note: '少油' },
      { itemId: item['拍黄瓜']!, quantity: 1 },
    ];
    const o = await order(lines);
    const list = await tickets(o);
    expect(shape(list)).toEqual(['dish/station/炒锅', 'master/station/中厨', 'station/station/凉菜']);
    expect(list.find((t) => t.kind === 'master')!.stationIds).toEqual([station['中厨'], station['炒锅'], station['蒸锅']].sort((a, b) => a! - b!));
    expect(list.find((t) => t.kind === 'dish')!.itemId).toBe(item['宫保鸡丁']);
    const out = await run();
    expect(out['中厨机']).toHaveLength(1);
    for (const s of ['中厨', '总 单', '宫保鸡丁', '×2', '清蒸鱼', '红烧肉', '少油', '共 3 道 4 份']) expect(out['中厨机']![0], s).toContain(s);
    expect(out['中厨机']![0]).not.toContain('拍黄瓜');
    expect(out['炒锅机']).toHaveLength(1);
    for (const s of ['炒锅', '分 单', '宫保鸡丁', '×2', '共 1 道 2 份']) expect(out['炒锅机']![0], s).toContain(s);
    expect(out['炒锅机']![0]).not.toContain('红烧肉');
    expect(out['凉菜机']).toHaveLength(1);
    expect(out['凉菜机']![0]).toContain('厨 房 单');
    expect(out['凉菜机']![0]).toContain('拍黄瓜');
    for (const k of ['传菜机', '大厅机', '其他机']) expect(out[k], k).toEqual([]);
  });

  it('同一单点了两行同一道菜：分档口只出一张，两行都在上面（ZB12）', async () => {
    const o = await order([
      { itemId: item['宫保鸡丁']!, quantity: 1, note: '少辣' },
      { itemId: item['宫保鸡丁']!, quantity: 2 },
    ]);
    expect(shape(await tickets(o))).toEqual(['dish/station/炒锅', 'master/station/中厨']);
    const out = await run();
    expect(out['炒锅机']).toHaveLength(1);
    for (const s of ['少辣', '×1', '×2', '共 2 道 3 份']) expect(out['炒锅机']![0], s).toContain(s);
  });

  it('总档口停用了：分档口照独立档口出（一单一张）', async () => {
    const off = await putStation(station['中厨']!, { name: '中厨', active: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    try {
      const o = await order([{ itemId: item['宫保鸡丁']!, quantity: 1 }]);
      expect(shape(await tickets(o))).toEqual(['station/station/炒锅']);
      const out = await run();
      expect(out['炒锅机']![0]).toContain('厨 房 单');
    } finally {
      expect((await putStation(station['中厨']!, { name: '中厨' })).status).toBe(200);
    }
  });

  it('下单前退掉：那道菜的分单不打，总单上没有它', async () => {
    const o = await tableOrder('A4', [
      { itemId: item['宫保鸡丁']!, quantity: 1 },
      { itemId: item['红烧肉']!, quantity: 1 },
    ]);
    await voidLine((await kitchenItem(o.orderNo, '宫保鸡丁')).billLineId, '客人不要了');
    // 原单还没交给打印机：不补退菜单（打出来就是最新的）
    expect(shape(await tickets(o.orderNo))).toEqual(['dish/station/炒锅', 'master/station/中厨']);
    const out = await run();
    expect(out['炒锅机']).toEqual([]);
    expect(out['中厨机']).toHaveLength(1);
    expect(out['中厨机']![0]).toContain('红烧肉');
    expect(out['中厨机']![0]).not.toContain('宫保鸡丁');
  });
});

describe('传菜方案：传菜口', () => {
  it('每个总档口在传菜口多出一张一样的总单；传菜口打印机离线时横幅写「传菜口 · 中厨」', async () => {
    await setMode('pass');
    const o = await order([
      { itemId: item['宫保鸡丁']!, quantity: 1 },
      { itemId: item['拍黄瓜']!, quantity: 1 },
    ]);
    expect(shape(await tickets(o))).toEqual(['dish/station/炒锅', 'master/pass/中厨', 'master/pass/凉菜', 'master/station/中厨', 'station/station/凉菜']);
    const out = await run();
    expect(out['传菜机']).toHaveLength(2);
    const zc = out['传菜机']!.find((t) => t.includes('中厨'))!;
    for (const s of ['传 菜 单', '宫保鸡丁']) expect(zc, s).toContain(s);
    expect(zc).not.toContain('拍黄瓜');
    const lc = out['传菜机']!.find((t) => t.includes('凉菜'))!;
    expect(lc).toContain('拍黄瓜');
    // 离线：横幅里写传菜口
    await ctx.sql`UPDATE devices SET status = 'offline' WHERE id = ${printer['传菜机']!}`;
    try {
      const a = (await api(ctx.app, cook, 'GET', '/api/kitchen')).body.print as KitchenPrintAlerts;
      expect(a.printers.find((p) => Number(p.deviceId) === printer['传菜机'])?.stations).toEqual(expect.arrayContaining(['传菜口 · 中厨', '传菜口 · 凉菜']));
    } finally {
      await checkDevicesOnce(ctx);
    }
  });

  it('换方案只影响之后下的单：已登记的传菜单照旧打，换完下的不再出', async () => {
    const before = await order([{ itemId: item['红烧肉']!, quantity: 1 }]);
    await setMode('none');
    const after = await order([{ itemId: item['红烧肉']!, quantity: 1 }]);
    expect(shape(await tickets(before))).toEqual(['master/pass/中厨', 'master/station/中厨']);
    expect(shape(await tickets(after))).toEqual(['master/station/中厨']);
    const out = await run();
    expect(out['传菜机']).toHaveLength(1);
    expect(out['中厨机']).toHaveLength(2);
  });
});

describe('传菜方案：区域', () => {
  it('一单全部的菜合成一张，打到桌所在区域的那台；没配的区域、手牌、没分区的桌打到「其他」', async () => {
    await setMode('area');
    const a1 = await tableOrder('A1', [
      { itemId: item['宫保鸡丁']!, quantity: 1 },
      { itemId: item['拍黄瓜']!, quantity: 2 },
    ]);
    const b1 = await tableOrder('B1', [{ itemId: item['红烧肉']!, quantity: 1 }]);
    const c1 = await tableOrder('C1', [{ itemId: item['拍黄瓜']!, quantity: 1 }]);
    const tag = await order([{ itemId: item['清蒸鱼']!, quantity: 1 }]);
    expect(shape(await tickets(a1.orderNo))).toEqual(['dish/station/炒锅', 'master/station/中厨', 'order/area/散桌', 'station/station/凉菜']);
    expect(shape(await tickets(b1.orderNo))).toContain('order/area/景观包厢');
    expect(shape(await tickets(c1.orderNo))).toContain('order/area/其他');
    expect(shape(await tickets(tag))).toContain('order/area/其他');
    const out = await run();
    expect(out['大厅机']).toHaveLength(1);
    for (const s of ['散桌', '区 域 单', '桌 A1', '宫保鸡丁', '拍黄瓜', '共 2 道 3 份']) expect(out['大厅机']![0], s).toContain(s);
    expect(out['其他机']).toHaveLength(3);
    expect(out['其他机']!.find((t) => t.includes('桌 B1'))).toContain('景观包厢');
    expect(out['其他机']!.find((t) => t.includes('桌 C1'))).toContain('其他');
    expect(out['其他机']!.some((t) => t.includes('清蒸鱼'))).toBe(true);
  });

  it('「其他」没配：没配打印机的区域不出区域单（ZB16）', async () => {
    const r = await savePass({ mode: 'area', passPrinters: PASS_PRINTERS(), areaPrinters: [{ area: '散桌', deviceId: printer['大厅机']! }] });
    expect(r.status).toBe(200);
    const b2 = await tableOrder('B2', [{ itemId: item['红烧肉']!, quantity: 1 }]);
    expect(shape(await tickets(b2.orderNo))).toEqual(['master/station/中厨']);
    const out = await run();
    expect(out['其他机']).toEqual([]);
  });
});

describe('退菜、加急、起菜的小单（ZB17）', () => {
  it('退菜：打过这道菜的每台各出一张（总档口、分档口、传菜口），写退菜原因；没打到这道菜的不出', async () => {
    await setMode('pass');
    const o = await tableOrder('A2', [
      { itemId: item['宫保鸡丁']!, quantity: 1 },
      { itemId: item['拍黄瓜']!, quantity: 1 },
    ]);
    await run();
    await voidLine((await kitchenItem(o.orderNo, '宫保鸡丁')).billLineId, '客人等太久');
    expect(shape((await tickets(o.orderNo)).filter((t) => t.kind === 'change'))).toEqual(['change/pass/中厨/void', 'change/station/中厨/void', 'change/station/炒锅/void']);
    const out = await run();
    for (const k of ['中厨机', '炒锅机', '传菜机']) {
      expect(out[k], k).toHaveLength(1);
      for (const s of ['退 菜 单', '下面这几样退了，不用做了', '退菜原因：客人等太久', '宫保鸡丁', '桌 A2']) expect(out[k]![0], `${k} ${s}`).toContain(s);
      expect(out[k]![0]).not.toContain('拍黄瓜');
    }
    expect(out['凉菜机']).toEqual([]);
  });

  it('加急：每台一张加急单；已经加急的再点不重复出；区域方案下区域那台也出', async () => {
    await setMode('area');
    const o = await tableOrder('A3', [{ itemId: item['红烧肉']!, quantity: 1 }]);
    await run();
    const k = await kitchenItem(o.orderNo, '红烧肉');
    await flags([k.id], { urgent: true });
    await flags([k.id], { urgent: true });
    expect(shape((await tickets(o.orderNo)).filter((t) => t.kind === 'change'))).toEqual(['change/area/散桌/urgent', 'change/station/中厨/urgent']);
    const out = await run();
    for (const key of ['中厨机', '大厅机']) {
      expect(out[key], key).toHaveLength(1);
      for (const s of ['加 急 单', '下面这几样加急，先做', '红烧肉']) expect(out[key]![0], `${key} ${s}`).toContain(s);
    }
  });

  it('起菜：等叫的菜起菜时出起菜单；原单还没打的不补（原单上已经是最新的）', async () => {
    await setMode('none');
    const o = await order([{ itemId: item['宫保鸡丁']!, quantity: 1 }]);
    const k = await kitchenItem(o, '宫保鸡丁');
    await flags([k.id], { hold: true });
    const first = await run();
    expect(first['炒锅机']![0]).toContain('等叫');
    await flags([k.id], { hold: false });
    const out = await run();
    expect(out['炒锅机']).toHaveLength(1);
    for (const s of ['起 菜 单', '下面这几样起菜，可以做了', '宫保鸡丁']) expect(out['炒锅机']![0], s).toContain(s);
    expect(out['中厨机']).toHaveLength(1);
    // 原单还没交给打印机就加急：不出加急单
    const fresh = await order([{ itemId: item['红烧肉']!, quantity: 1 }]);
    await flags([(await kitchenItem(fresh, '红烧肉')).id], { urgent: true });
    expect((await tickets(fresh)).filter((t) => t.kind === 'change')).toEqual([]);
    const next = await run();
    expect(next['中厨机']).toHaveLength(1);
    expect(next['中厨机']![0]).toContain('【加急】红烧肉');
  });

  it('原单打出去以后后台换了打印机、原单又补打到别台：小单打到原单出过纸的那几台，不按现在的配置（Codex #288 第 1 轮）', async () => {
    await setMode('none');
    const o = await order([{ itemId: item['拍黄瓜']!, quantity: 1 }]);
    expect((await run())['凉菜机']).toHaveLength(1);
    const [orig] = (await tickets(o)).filter((t) => t.kind === 'station');
    // 补打一张到其他机（人在横幅上改打到别台）
    const re = await api(ctx.app, ctx.owner, 'POST', `/api/kitchen/tickets/${orig!.id}/reprint`, { clientKey: randomUUID(), deviceId: printer['其他机'] });
    expect(re.status, JSON.stringify(re.body)).toBe(200);
    expect((await run())['其他机']).toHaveLength(1);
    // 后台把凉菜的出单打印机换成大厅机
    expect((await putStation(station['凉菜']!, { name: '凉菜', printerDeviceId: printer['大厅机'] })).status).toBe(200);
    try {
      await flags([(await kitchenItem(o, '拍黄瓜')).id], { urgent: true });
      const changes = await ctx.sql<{ deviceId: number }[]>`SELECT device_id FROM kitchen_tickets WHERE order_no = ${o} AND kind = 'change' ORDER BY device_id`;
      expect(changes.map((c) => Number(c.deviceId))).toEqual([printer['凉菜机']!, printer['其他机']!].sort((x, y) => x - y));
      const out = await run();
      for (const key of ['凉菜机', '其他机']) {
        expect(out[key], key).toHaveLength(1);
        expect(out[key]![0], key).toContain('加 急 单');
      }
      expect(out['大厅机']).toEqual([]);
    } finally {
      expect((await putStation(station['凉菜']!, { name: '凉菜', printerDeviceId: printer['凉菜机'] })).status).toBe(200);
    }
  });

  it('同一桌先后两单点了一样的菜、打在同一台：整桌加急、整桌起菜各单各出一张，不会被当成重复吞掉（Codex #288 第 3 轮）', async () => {
    await setMode('none');
    const lines = [{ itemId: item['红烧肉']!, quantity: 1, note: '少辣' }];
    const first = await tableOrder('A5', lines);
    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${first.sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal: sum(PRICE, lines) });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const [k2] = await ctx.sql<{ orderNo: string }[]>`SELECT order_no FROM kitchen_items WHERE table_session_id = ${first.sessionId} ORDER BY id DESC LIMIT 1`;
    const orders = [first.orderNo, k2!.orderNo];
    expect(orders[0]).not.toBe(orders[1]);
    expect((await run())['中厨机']).toHaveLength(2);
    const ids = [(await kitchenItem(orders[0]!, '红烧肉')).id, (await kitchenItem(orders[1]!, '红烧肉')).id];
    const changes = async (kind: string) =>
      (
        await ctx.sql<{ orderNo: string; deviceId: number }[]>`
        SELECT order_no, device_id FROM kitchen_tickets WHERE order_no IN ${ctx.sql(orders)} AND kind = 'change' AND change_kind = ${kind} ORDER BY order_no`
      ).map((c) => `${c.orderNo}:${Number(c.deviceId)}`);
    // 整桌加急：一次传两单的菜
    await flags(ids, { urgent: true });
    expect(await changes('urgent')).toEqual([...orders].sort().map((o) => `${o}:${printer['中厨机']}`));
    const urgent = (await run())['中厨机']!;
    expect(urgent).toHaveLength(2);
    for (const t of urgent) expect(t).toContain('加 急 单');
    // 整桌等叫再起菜：同样一单一张
    await flags(ids, { hold: true });
    await flags(ids, { hold: false });
    expect(await changes('fire')).toEqual([...orders].sort().map((o) => `${o}:${printer['中厨机']}`));
    const fired = (await run())['中厨机']!;
    expect(fired).toHaveLength(2);
    for (const t of fired) expect(t).toContain('起 菜 单');
  });

  it('小单与原单一样只追加：内容不能改', async () => {
    const [t] = await ctx.sql<{ id: number }[]>`SELECT id FROM kitchen_tickets WHERE kind = 'change' ORDER BY id LIMIT 1`;
    await expect(ctx.sql`UPDATE kitchen_tickets SET change_note = '改了' WHERE id = ${t!.id}`).rejects.toThrow(/别的不能改/);
    await expect(ctx.sql`UPDATE kitchen_tickets SET device_id = NULL WHERE id = ${t!.id}`).rejects.toThrow(/别的不能改/);
  });
});

describe('传菜方案按店配', () => {
  it('第二家店的方案与打印机各配各的；本店的打印机在二店选不了', async () => {
    await setMode('pass');
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '传菜二店主体' });
    expect(entity.status, JSON.stringify(entity.body)).toBe(201);
    const store2 = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'PS2', name: '传菜二店', entityId: entity.body.id });
    expect(store2.status, JSON.stringify(store2.body)).toBe(201);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: store2.body.id })).status).toBe(200);
    try {
      expect(await passConfig()).toMatchObject({ mode: 'none', passPrinters: [], areaPrinters: [] });
      expect((await savePass({ mode: 'pass', passPrinters: [{ stationId: station['中厨']!, deviceId: printer['传菜机']! }] })).status).toBe(404);
      expect((await savePass({ mode: 'area' })).status).toBe(200);
      expect((await passConfig()).mode).toBe('area');
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
    }
    expect(await passConfig()).toMatchObject({ mode: 'pass', passPrinters: PASS_PRINTERS().sort((a, b) => a.stationId - b.stationId) });
  });
});

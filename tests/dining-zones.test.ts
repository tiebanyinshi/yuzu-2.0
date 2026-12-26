// 菜单配置第 2 批（店主 2026-12-10 MC10、MC12，docs/MENU_CONFIG.md 第 3.6 节）· 分区：
// 加、改名（桌台、区域打印机一起改，传菜方案版本加 1）、排序、停用（不能开台、不能换台过来，开着的照旧）、删除（有桌的不能删）、
// 自助餐开关（只管新开的台，开着的自助桌照旧到清台）、保存桌台时把新区名补进列表；「餐饮设置」的人直接调接口能改，店员不能。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { MAX_DINING_ZONES, TABLE_ZONES, type DiningAdmin, type DiningZonesAdmin, type KitchenPassConfig } from '../src/shared/dining';
import { startMockPrinter, type MockPrinter } from '../src/server/devices/mock-printer';
import { checkDevicesOnce } from '../src/server/modules/devices';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
/** 只多开了「餐饮设置」的后勤账号 */
let lead: string;
let mock: MockPrinter;
let printerId: number;
const table: Record<string, number> = {};

const zones = async () => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body;
const zoneOf = async (name: string) => (await zones()).zones.find((z) => z.name === name)!;
const putZone = async (name: string, patch: { name?: string; active?: boolean; buffet?: boolean }, cookie = ctx.owner) => {
  const z = await zoneOf(name);
  return api<DiningZonesAdmin>(ctx.app, cookie, 'PUT', `/api/admin/dining/zones/${z.id}`, { name: z.name, active: z.active, buffet: z.buffet, ...patch });
};
const addTable = async (name: string, area: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
};
const open = (tableId: number) => api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 });
const pass = async () => (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.pass as KitchenPassConfig;

beforeAll(async () => {
  ctx = await setup();
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('role_permissions', ${ctx.sql.json({ backoffice: { add: ['dining.settings'], remove: [] } })})
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  await createStaff(ctx.sql, { username: 'zonelead', displayName: '餐饮负责人', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  lead = await login(ctx.app, 'zonelead');
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { printMode: 'network' })).status).toBe(200);
  mock = await startMockPrinter();
  const d = await api(ctx.app, ctx.owner, 'POST', '/api/devices', {
    clientKey: randomUUID(),
    code: 'PRN-LT',
    name: '露台机',
    kind: 'printer',
    area: '后厨',
    connection: 'network',
    host: mock.host,
    port: mock.port,
  });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  printerId = d.body.id;
  await checkDevicesOnce(ctx);
});

afterAll(async () => {
  await mock?.close();
  await ctx.close();
});

test('列表与权限', async ({ step }) => {
  await step('升级后的默认四个分区，按顺序；「餐饮设置」的人能读能加，店员读写都不行', async () => {
    const z = await zones();
    expect(z.zones.map((x) => x.name)).toEqual([...TABLE_ZONES]);
    expect(z.zones.every((x) => x.active && !x.buffet && x.tableCount === 0)).toBe(true);
    expect(z.buffetLive).toBe(true);
    expect((await api(ctx.app, lead, 'GET', '/api/admin/dining/zones')).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/dining/zones')).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/dining/zones', { name: '店员加的' })).status).toBe(403);
    const ok = await api<DiningZonesAdmin>(ctx.app, lead, 'POST', '/api/admin/dining/zones', { name: ' 露台 ' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.zones.at(-1)).toMatchObject({ name: '露台', active: true, buffet: false });
    expect(code(await api(ctx.app, lead, 'POST', '/api/admin/dining/zones', { name: '露台' }))).toBe('ZONE_NAME_TAKEN');
    expect((await api(ctx.app, lead, 'POST', '/api/admin/dining/zones', { name: '' })).status).toBe(400);
    expect((await api(ctx.app, lead, 'POST', '/api/admin/dining/zones', { name: '一二三四五六七八九十一二三' })).status).toBe(400);
    const [audit] = await ctx.sql<{ summary: string }[]>`SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'dining_zone_saved' ORDER BY id DESC LIMIT 1`;
    expect(audit!.summary).toBe('新加分区「露台」');
  });
  await step('保存桌台时区名不在列表里的补进来（排最后）；建桌、桌数跟着变', async () => {
    await addTable('L1', '露台');
    await addTable('L2', '露台');
    await addTable('S1', '散桌');
    await addTable('W1', '外卖窗口');
    const z = await zones();
    expect(z.zones.map((x) => x.name)).toEqual([...TABLE_ZONES, '露台', '外卖窗口']);
    expect(z.zones.find((x) => x.name === '露台')!.tableCount).toBe(2);
    expect(z.unlisted).toEqual([]);
  });
  await step('排序：带全部分区的新先后；少带、多带、重复的拒绝；桌台页、传菜方案按新顺序', async () => {
    const ids = (await zones()).zones.map((x) => x.id);
    expect(code(await api(ctx.app, lead, 'PUT', '/api/admin/dining/zones/order', { ids: ids.slice(1) }))).toBe('ZONES_CHANGED');
    expect(code(await api(ctx.app, lead, 'PUT', '/api/admin/dining/zones/order', { ids: [...ids.slice(1), ids[1]!] }))).toBe('ZONES_CHANGED');
    const next = [ids[4]!, ...ids.filter((i) => i !== ids[4])];
    const ok = await api<DiningZonesAdmin>(ctx.app, lead, 'PUT', '/api/admin/dining/zones/order', { ids: next });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.zones.map((x) => x.id)).toEqual(next);
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body as { zones: { name: string }[] };
    expect(board.zones.map((x) => x.name)).toEqual(['露台', ...TABLE_ZONES, '外卖窗口']);
    expect((await pass()).areas.slice(0, 2)).toEqual(['露台', '散桌']);
  });
});

test('改名、停用、删除', async ({ step }) => {
  await step('改名：桌台、区域打印机一起改，传菜方案版本加 1；开着的台照旧；不能改成已有的名字', async () => {
    const p0 = await pass();
    const saved = await api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/pass', {
      clientKey: randomUUID(),
      expectedVersion: p0.version,
      mode: 'area',
      passPrinters: [],
      areaPrinters: [{ area: '露台', deviceId: printerId }],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const v = (await pass()).version;
    const s = await open(table.L1!);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(code(await putZone('露台', { name: '散桌' }))).toBe('ZONE_NAME_TAKEN');
    const r = await putZone('露台', { name: '花园' }, lead);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.zones.find((x) => x.name === '花园')).toMatchObject({ tableCount: 2, openCount: 1 });
    const areas = await ctx.sql<{ name: string; area: string }[]>`SELECT name, area FROM dining_tables WHERE name IN ('L1', 'L2') ORDER BY name`;
    expect(areas.map((t) => t.area)).toEqual(['花园', '花园']);
    const p1 = await pass();
    expect(p1.version).toBe(v + 1);
    expect(p1.areaPrinters).toEqual([{ area: '花园', deviceId: printerId }]);
    expect(p1.areas).toContain('花园');
    expect(p1.areas).not.toContain('露台');
    // 开着的台照旧能看、能点
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/sessions/${s.body.id}`)).status).toBe(200);
    const [audit] = await ctx.sql<{ summary: string }[]>`SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'dining_zone_saved' ORDER BY id DESC LIMIT 1`;
    expect(audit!.summary).toBe('分区「露台」改名为「花园」（2 张桌台一起改），区域打印机跟着改');
    // 没改什么的不记
    const n = Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'dining_zone_saved'`)[0]!.n);
    expect((await putZone('花园', {})).status).toBe(200);
    expect(Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'dining_zone_saved'`)[0]!.n)).toBe(n);
  });
  await step('停用：区里的桌不能开台、不能换台过来；开着的照旧；启用后照常', async () => {
    expect((await putZone('花园', { active: false })).status).toBe(200);
    const no = await open(table.L2!);
    expect(no.status).toBe(409);
    expect(code(no)).toBe('ZONE_INACTIVE');
    const s = await open(table.S1!);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const mv = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${s.body.id}/move`, { clientKey: randomUUID(), toTableId: table.L2!, reason: '客人要去露台' });
    expect(code(mv)).toBe('ZONE_INACTIVE');
    // 停用前开着的 L1 照旧
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body as { tables: { name: string; session: unknown }[] };
    expect(board.tables.find((t) => t.name === 'L1')!.session).not.toBeNull();
    // 传菜方案里停用的分区配了打印机的照列出来
    expect((await pass()).areas).toContain('花园');
    expect((await putZone('花园', { active: true })).status).toBe(200);
    const yes = await open(table.L2!);
    expect(yes.status, JSON.stringify(yes.body)).toBe(200);
  });
  await step('删除：区里有桌（停用的桌也算）的不能删；空的删掉，配的区域打印机一起去掉', async () => {
    const z = await zoneOf('花园');
    expect(code(await api(ctx.app, lead, 'POST', `/api/admin/dining/zones/${z.id}/delete`, {}))).toBe('ZONE_HAS_TABLES');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/admin/dining/zones/${z.id}/delete`, {})).status).toBe(403);
    // 空的分区配一台区域打印机再删
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: '空区' })).status).toBe(200);
    const p0 = await pass();
    expect(
      (
        await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/pass', {
          clientKey: randomUUID(),
          expectedVersion: p0.version,
          mode: 'area',
          passPrinters: [],
          areaPrinters: [...p0.areaPrinters, { area: '空区', deviceId: printerId }],
        })
      ).status,
    ).toBe(200);
    const v = (await pass()).version;
    const empty = await zoneOf('空区');
    const r = await api<DiningZonesAdmin>(ctx.app, lead, 'POST', `/api/admin/dining/zones/${empty.id}/delete`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.zones.map((x) => x.name)).not.toContain('空区');
    const p1 = await pass();
    expect(p1.version).toBe(v + 1);
    expect(p1.areaPrinters.map((x) => x.area)).toEqual(['花园']);
    expect((await api(ctx.app, lead, 'POST', `/api/admin/dining/zones/${empty.id}/delete`, {})).status).toBe(404);
  });
  await step('一家店最多 30 个分区：加满了拒绝，保存桌台带新区名也拒绝', async () => {
    const have = (await zones()).zones.length;
    for (let i = have; i < MAX_DINING_ZONES; i++) expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: `区${i}` })).status).toBe(200);
    expect(code(await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: '再多一个' }))).toBe('ZONE_LIMIT');
    expect(code(await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'X1', area: '再多一个', seats: 2 }))).toBe('ZONE_LIMIT');
    for (let i = have; i < MAX_DINING_ZONES; i++) {
      const z = await zoneOf(`区${i}`);
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/admin/dining/zones/${z.id}/delete`, {})).status).toBe(200);
    }
  });
});

test('自助餐开关（MC12）', async ({ step }) => {
  await step('打开：新开的台是自助桌，开着的收费台照旧；关掉：新开的按收费台，开着的自助桌照旧到清台', async () => {
    const before = await open(table.W1!);
    expect(before.body.kind).toBe('regular');
    expect((await putZone('外卖窗口', { buffet: true }, lead)).status).toBe(200);
    await addTable('W2', '外卖窗口');
    await addTable('W3', '外卖窗口');
    const b = await open(table.W2!);
    expect(b.body.kind).toBe('buffet');
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body as { buffetAreas: string[]; tables: { name: string; session: { kind: string } | null }[] };
    expect(board.buffetAreas).toEqual(['外卖窗口']);
    expect(board.tables.find((t) => t.name === 'W1')!.session!.kind).toBe('regular');
    expect((await putZone('外卖窗口', { buffet: false })).status).toBe(200);
    const after = await open(table.W3!);
    expect(after.body.kind).toBe('regular');
    const again = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body as { buffetAreas: string[]; tables: { name: string; session: { kind: string } | null }[] };
    expect(again.buffetAreas).toEqual([]);
    expect(again.tables.find((t) => t.name === 'W2')!.session!.kind).toBe('buffet');
    const [audit] = await ctx.sql<{ summary: string }[]>`SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'dining_zone_saved' ORDER BY id DESC LIMIT 1`;
    expect(audit!.summary).toBe('分区「外卖窗口」关掉自助餐（已经开着的自助桌照旧到清台）');
  });
  await step('桌台点单没开：开了自助的分区也不算自助餐区，后台提示不生效', async () => {
    expect((await putZone('外卖窗口', { buffet: true })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { tablesEnabled: false })).status).toBe(200);
    expect((await zones()).buffetLive).toBe(false);
    const menu = (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/tables')).body as { buffetAreas?: string[] };
    expect(menu.buffetAreas ?? []).toEqual([]);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { tablesEnabled: true })).status).toBe(200);
    expect((await zones()).buffetLive).toBe(true);
  });
});

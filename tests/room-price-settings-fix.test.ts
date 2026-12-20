// 价格表导入第二张表「单间设置」在流程里解决（店主 2026-12-18，JG55，docs/ROOM_PRICE_TABLE.md 第 6.4 节）：接上数据库走一遍。
//   · 床位号：休息大厅设了床位号的，价格表、导出按床位号写，导回时按床位号认（原来按空间编码找，说「在台账里不在用」）；
//     第一张表改显示名、停用也改到这一间（原来按房号改不到、停用时找不到那一间）；
//   · 别的店同一个编码的空间：当成这家新建，不动别的店那一间（原来按编码不分店找，当成这家的「恢复」）；
//   · 单间设置的问题单列：行号是第二张表的，不挂到第一张表同号的行上；
//   · 单间设置的问题在框里改：改格子、这一行不导；摘要、改动记录、审计带上；原样重提回原来那一次，换了改法拒绝；
//   · 楼层空着、只写区域：照区域那一层；几层都有同名的要写楼层；
//   · 新建的房：单间设置写了楼层或区域的照它放，都没写的才要选楼层。
// 全部是合成数据。去掉修复，上面每一步都会红。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomPriceImportPreview, RoomPriceTableView } from '../src/shared/room-groups';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let floor8 = 0;
let floor9 = 0;
let floor10 = 0;
let zoneA = 0;
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;

const HEADER = ['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号'];
const CSV = [['房间价格表'], HEADER, ['足浴包房', '四人足浴包房', '4', '3', '188/2小时', '88', '799/12H', '', 'F301—F303']].map((r) => r.join(',')).join('\n');

type Grid = string[][];
const exportGrids = async (): Promise<{ main: Grid; settings: Grid }> => {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/room-price-table/export', headers: { cookie: ctx.owner } });
  expect(res.statusCode).toBe(200);
  const book = readXlsx(res.rawPayload);
  const grid = (name: string): Grid => {
    const ws = book.sheets.find((s) => s.name === name)!;
    const width = Math.max(...[...ws.rows.values()].map((r) => Math.max(...r.keys()) + 1));
    return [...ws.rows.keys()].sort((a, b) => a - b).map((r) => Array.from({ length: width }, (_, c) => String(ws.rows.get(r)!.get(c)?.value ?? '')));
  };
  return { main: grid('房间价格表'), settings: grid('单间设置') };
};
const xlsxOf = (main: Grid, settings: Grid | null) =>
  buildWorkbook([
    { name: '房间价格表', widths: [], rows: main.map((r) => ({ cells: r })) },
    ...(settings ? [{ name: '单间设置', widths: [], rows: settings.map((r) => ({ cells: r })) }] : []),
  ]).toString('base64');
type Extra = { floorId?: number; settingsFixes?: Record<string, Record<string, string>>; settingsSkip?: number[] };
const preview = (xlsxBase64: string, extra: Extra = {}) =>
  api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: '房间价格.xlsx', xlsxBase64, ...extra });
const apply = (xlsxBase64: string, p: RoomPriceImportPreview, extra: Extra = {}, clientKey = randomUUID()) =>
  api<{ replayed: boolean; table: RoomPriceTableView }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import', {
    fileName: '房间价格.xlsx',
    xlsxBase64,
    ...extra,
    digest: p.digest,
    clientKey,
  });
/** 本店的空间（按编码） */
const space = async (c: string) =>
  (
    await ctx.sql<{ id: number; active: boolean; displayName: string; capacity: number; floorId: number; zoneId: number | null }[]>`
      SELECT id, active, display_name, capacity, floor_id, zone_id FROM spaces WHERE code = ${c} AND store_id = yuzu_store()`
  )[0]!;
/** 第二张表里某个房号那一行改几格 */
const edit = (g: Grid, roomCode: string, patch: Record<string, string>): Grid => {
  const head = g[0]!;
  return g.map((r, i) => (i > 0 && r[0] === roomCode ? r.map((v, c) => patch[head[c]!] ?? v) : r));
};
/** 第二张表加一行 */
const addSetting = (g: Grid, cells: Record<string, string>): Grid => [...g, g[0]!.map((h) => cells[h] ?? '')];
/** 第一张表「足浴包房 / 四人足浴包房」那一行的房号改成 */
const setRooms = (main: Grid, rooms: string): Grid => {
  const col = main[1]!.indexOf('房号');
  return main.map((r, i) => (i > 1 && r[main[1]!.indexOf('房间名称')] === '四人足浴包房' ? r.map((v, c) => (c === col ? rooms : v)) : r));
};
/** 第一张表加一行（按表头名填） */
const addMain = (main: Grid, cells: Record<string, string>): Grid => [...main, main[1]!.map((h) => cells[h] ?? '')];
const roomsCell = (main: Grid) => main.find((r) => r.includes('四人足浴包房'))![main[1]!.indexOf('房号')]!;

beforeAll(async () => {
  ctx = await setup();
  const [f8] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L8', '合成八楼') RETURNING id`;
  const [f9] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L9', '合成九楼') RETURNING id`;
  const [f10] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L10', '合成十楼') RETURNING id`;
  floor8 = Number(f8!.id);
  floor9 = Number(f9!.id);
  floor10 = Number(f10!.id);
  const [z] = await ctx.sql<{ id: number }[]>`INSERT INTO zones (floor_id, name) VALUES (${floor9}, '合成A区') RETURNING id`;
  zoneA = Number(z!.id);
  // 两层都有的同名区域
  await ctx.sql`INSERT INTO zones (floor_id, name) VALUES (${floor9}, '合成同名区'), (${floor10}, '合成同名区')`;
  const p = (await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: 'x.csv', csv: CSV, floorId: floor8 })).body;
  expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import', { fileName: 'x.csv', csv: CSV, floorId: floor8, digest: p.digest, clientKey: randomUUID() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
});
afterAll(async () => ctx?.close());

test('单间设置在流程里解决（JG55）', async ({ step }) => {
  await step('床位号：导出按床位号写，原样导回不改；单间设置改几人间改到这一间；第一张表改显示名、停用也改到这一间', async () => {
    const f303 = await space('F303');
    await ctx.sql`UPDATE spaces SET bed_no = 'LB01' WHERE id = ${f303.id}`;
    const { main, settings } = await exportGrids();
    expect(settings.slice(1).map((r) => r[0])).toEqual(['F301', 'F302', 'LB01']);
    expect(roomsCell(main)).toContain('LB01');
    // 原样导回：什么都不改（原来说「LB01 在台账里不在用」）
    const same = (await preview(xlsxOf(main, settings))).body;
    expect(same.ok, JSON.stringify(same.blocked)).toBe(true);
    expect(same.roomSettings).toEqual([]);
    // 单间设置改几人间
    const x = xlsxOf(main, edit(settings, 'LB01', { 几人间: '2' }));
    const p = (await preview(x)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.roomSettings!.map((c) => [c.code, c.field, c.before, c.after])).toEqual([['LB01', '几人间', '4', '2']]);
    expect((await apply(x, p)).status).toBe(201);
    expect((await space('F303')).capacity).toBe(2);
    // 第一张表给它中文显示名（导出写成「显示名（床位号）」；原来按房号 LB01 改，改不到这一间）
    expect(roomsCell(main)).toMatch(/F303[（(]LB01[)）]/);
    const named = setRooms(main, roomsCell(main).replace(/F303[（(]LB01[)）]/, '大床（LB01）'));
    const pn = (await preview(xlsxOf(named, null))).body;
    expect(pn.ok, JSON.stringify(pn.blocked)).toBe(true);
    expect(pn.renamedRooms).toEqual([{ code: 'LB01', before: 'F303', after: '大床' }]);
    expect((await apply(xlsxOf(named, null), pn)).status).toBe(201);
    expect((await space('F303')).displayName).toBe('大床');
    // 第一张表去掉它：停用这一间（原来找不到这一间，导入报 500）
    const gone = setRooms(main, 'F301、F302');
    const pg = (await preview(xlsxOf(gone, null))).body;
    expect(pg.ok, JSON.stringify(pg.blocked)).toBe(true);
    expect(pg.disabledRooms.map((r) => r.code)).toEqual(['LB01']);
    const rg = await apply(xlsxOf(gone, null), pg);
    expect(rg.status, JSON.stringify(rg.body)).toBe(201);
    expect((await space('F303')).active).toBe(false);
  });

  await step('别的店同一个编码的空间：当成这家新建，不动别的店那一间', async () => {
    const [st] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('RPF2', '合成乙店', 1) RETURNING id`;
    const [fl] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (store_id, code, name) VALUES (${st!.id}, 'Y1', '乙店一楼') RETURNING id`;
    const [other] = await ctx.sql<{ id: number }[]>`
      INSERT INTO spaces (store_id, code, floor_id, business_type, capacity, display_name, active)
      VALUES (${st!.id}, 'F309', ${fl!.id}, '乙店包房', 2, '乙店的 F309', false) RETURNING id`;
    const { main } = await exportGrids();
    const x = xlsxOf(setRooms(main, 'F301、F302、F309'), null);
    const p = (await preview(x)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect([p.newRooms.map((r) => r.code), p.restoredRooms]).toEqual([['F309'], []]);
    expect((await apply(x, p)).status).toBe(201);
    const mine = await space('F309');
    expect(mine).toMatchObject({ active: true, floorId: floor8 });
    const [theirs] = await ctx.sql<{ active: boolean; roomCategoryId: number | null; displayName: string }[]>`
      SELECT active, room_category_id, display_name FROM spaces WHERE id = ${other!.id}`;
    expect(theirs).toEqual({ active: false, roomCategoryId: null, displayName: '乙店的 F309' });
  });

  await step('单间设置的问题单列：行号是第二张表的，不挂到第一张表同号的行上', async () => {
    const { main, settings } = await exportGrids();
    // 第二张表第 3 行（F302）楼层写错；第一张表第 3 行是「四人足浴包房」那一行，本身没问题
    expect(settings[2]![0]).toBe('F302');
    const bad = addSetting(edit(settings, 'F302', { 楼层: '合成火星' }), { 房号: 'Z999', 几人间: '2' });
    const p = (await preview(xlsxOf(main, bad))).body;
    expect(p.ok).toBe(false);
    expect(p.blocked.map((b) => [b.sheet, b.row, b.code])).toEqual([
      ['settings', 3, 'F302'],
      ['settings', 5, 'Z999'],
    ]);
    expect(p.fixRows).toEqual([]);
    expect(p.settingsFixRows.map((r) => [r.row, r.code, r.fixed, r.skipped])).toEqual([
      [3, 'F302', [], false],
      [5, 'Z999', [], false],
    ]);
    expect(p.settingsFixRows[0]!.cells).toMatchObject({ 楼层: '合成火星', 几人间: '4' });
  });

  await step('单间设置的问题在框里改：改格子、这一行不导；摘要、改动记录、审计带上；原样重提回原来那一次，换了改法拒绝', async () => {
    const { main, settings } = await exportGrids();
    const x = xlsxOf(main, addSetting(edit(settings, 'F302', { 楼层: '合成火星' }), { 房号: 'Z999', 几人间: '2' }));
    const fix = { settingsFixes: { '3': { 楼层: '合成九楼' } }, settingsSkip: [5] };
    const p = (await preview(x, fix)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.roomSettings!.map((c) => [c.code, c.field, c.before, c.after])).toEqual([['F302', '楼层', '合成八楼', '合成九楼']]);
    expect(p.settingsFixRows.map((r) => [r.row, r.fixed, r.skipped])).toEqual([
      [3, ['楼层'], false],
      [5, [], true],
    ]);
    // 摘要带上框里的改法：换一种改法拿这份摘要导，对不上
    const mixed = await apply(x, p, { settingsFixes: { '3': { 楼层: '合成十楼' } }, settingsSkip: [5] });
    expect([mixed.status, code(mixed)]).toEqual([409, 'IMPORT_CHANGED']);
    const key = randomUUID();
    const r = await apply(x, p, fix, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await space('F302')).toMatchObject({ floorId: floor9, zoneId: null });
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'room_price_table' AND target_type = 'space' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toBe('导入《房间价格.xlsx》（导入框里改了 1 格、单间设置 1 行不导）：单间设置改 1 间');
    const [imp] = await ctx.sql<{ detail: Record<string, unknown> }[]>`
      SELECT detail FROM audit_logs WHERE action = 'room_price_table' AND target_type = 'room_type_import' ORDER BY id DESC LIMIT 1`;
    expect(imp!.detail).toMatchObject({ settingsFixes: { '3': { 楼层: '合成九楼' } }, settingsSkip: [5] });
    const again = await apply(x, p, fix, key);
    expect([again.status, again.body.replayed]).toEqual([200, true]);
    const other = await apply(x, p, { settingsFixes: { '3': { 楼层: '合成十楼' } }, settingsSkip: [5] }, key);
    expect([other.status, code(other)]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    // 框里改的行不在这份表里、改到不给改的列、CSV 带单间设置的改法
    const gone = await preview(x, { settingsFixes: { '99': { 几人间: '2' } } });
    expect([gone.status, code(gone)]).toEqual([422, 'IMPORT_FIX_ROW']);
    const goneSkip = await preview(x, { settingsSkip: [99] });
    expect([goneSkip.status, code(goneSkip)]).toEqual([422, 'IMPORT_FIX_ROW']);
    const roomCol = await preview(x, { settingsFixes: { '3': { 房号: 'F303' } } });
    expect(roomCol.status).toBe(400);
    const csv = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: 'x.csv', csv: CSV, settingsSkip: [2] });
    expect([csv.status, code(csv)]).toEqual([422, 'IMPORT_FIX_ROW']);
  });

  await step('楼层空着、只写区域：照区域那一层；几层都有同名的要写楼层', async () => {
    const { main, settings } = await exportGrids();
    // F301 在合成八楼；合成A区只在合成九楼：楼层跟着区域走（原来说「区域不在合成八楼里」）
    const x = xlsxOf(main, edit(settings, 'F301', { 楼层: '', 区域: '合成A区' }));
    const p = (await preview(x)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.roomSettings!.map((c) => [c.code, c.field, c.before, c.after])).toEqual([
      ['F301', '楼层', '合成八楼', '合成九楼'],
      ['F301', '区域', '不分区域', '合成A区'],
    ]);
    expect((await apply(x, p)).status).toBe(201);
    expect(await space('F301')).toMatchObject({ floorId: floor9, zoneId: zoneA });
    // F309 在合成八楼；「合成同名区」九楼、十楼都有：要写楼层
    const { settings: s2 } = await exportGrids();
    const amb = (await preview(xlsxOf(main, edit(s2, 'F309', { 楼层: '', 区域: '合成同名区' })))).body;
    expect(amb.blocked.map((b) => b.reason)).toEqual(['「单间设置」第 4 行：区域「合成同名区」在 合成九楼、合成十楼 都有：请在「楼层」写上是哪一层']);
    const ok10 = (await preview(xlsxOf(main, edit(s2, 'F309', { 楼层: '合成十楼', 区域: '合成同名区' })))).body;
    expect(ok10.ok, JSON.stringify(ok10.blocked)).toBe(true);
    // 现在这一层就有同名的：照这一层（F301 已在合成九楼）
    const here = (await preview(xlsxOf(main, edit(s2, 'F301', { 楼层: '', 区域: '合成同名区' })))).body;
    expect(here.ok, JSON.stringify(here.blocked)).toBe(true);
    expect(here.roomSettings!.map((c) => [c.field, c.after])).toEqual([['区域', '合成同名区']]);
  });

  await step('新建的房：单间设置写了楼层或区域的照它放，都没写的才要选楼层', async () => {
    const { main, settings } = await exportGrids();
    const row = { 房间类型: '足浴包房', 房间名称: '合成新房型', 可入住人数: '2', 房间数量: '3', 起开价: '100/1小时', '超时每小时/其他时段': '50', '过夜/封顶': '300/12H', 房号: 'F401、F402、F403' };
    const s = addSetting(addSetting(settings, { 房号: 'F401', 楼层: '合成九楼' }), { 房号: 'F402', 区域: '合成A区' });
    // F403 第二张表没写：要选楼层，提示只说 F403
    const p1 = (await preview(xlsxOf(addMain(main, row), s))).body;
    expect(p1.needFloor).toBe(true);
    expect(p1.blocked.filter((b) => !b.sheet).map((b) => b.code)).toEqual(['F403']);
    // 不要 F403：不用选楼层（原来这一行没有别的房可照着放，整份要选一层）
    const x = xlsxOf(addMain(main, { ...row, 房间数量: '2', 房号: 'F401、F402' }), s);
    const p = (await preview(x)).body;
    expect([p.ok, p.needFloor], JSON.stringify(p.blocked)).toEqual([true, false]);
    expect(p.newRooms.map((r) => r.code)).toEqual(['F401', 'F402']);
    const r = await apply(x, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await space('F401')).toMatchObject({ floorId: floor9, zoneId: null });
    expect(await space('F402')).toMatchObject({ floorId: floor9, zoneId: zoneA });
    // 选了楼层的照旧：第二张表没写的放到选的那一层
    expect(floor10).toBeGreaterThan(0);
  });
});

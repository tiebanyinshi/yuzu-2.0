// 房间价格表 5d-5（店主 2026-12-17，docs/ROOM_PRICE_TABLE.md 第 6.4 节，JG51）：单间设置也能批量导入，接上数据库走一遍。
//   · 导出的工作簿多一张「单间设置」，原样导回什么都不改；
//   · 改一间的楼层、区域、显示名、几人间、点单开关、不参加自动排房，各自生效（同一个操作编号，原样重提回原来那一次）；
//   · 楼层名对不上空间台账、房号不在第一张表里：要先改表，整份不写；
//   · 文件里没有第二张表：单间设置一律不动。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomPriceImportPreview, RoomPriceTableView } from '../src/shared/room-groups';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let floor8 = 0;
let floor9 = 0;
let zoneA = 0;
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;

const HEADER = ['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号'];
const CSV = [['房间价格表'], HEADER, ['足浴包房', '四人足浴包房', '4', '3', '188/2小时', '88', '799/12H', '', 'F301—F303']].map((r) => r.join(',')).join('\n');

type Grid = string[][];
/** 导出价格表，读成两张表的格子 */
const exportGrids = async (): Promise<{ main: Grid; settings: Grid }> => {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/room-price-table/export', headers: { cookie: ctx.owner } });
  expect(res.statusCode).toBe(200);
  const book = readXlsx(res.rawPayload);
  const grid = (name: string): Grid => {
    const ws = book.sheets.find((s) => s.name === name)!;
    expect(ws, name).toBeTruthy();
    const width = Math.max(...[...ws.rows.values()].map((r) => Math.max(...r.keys()) + 1));
    return [...ws.rows.keys()].sort((a, b) => a - b).map((r) => Array.from({ length: width }, (_, c) => ws.rows.get(r)!.get(c)?.value ?? ''));
  };
  return { main: grid('房间价格表'), settings: grid('单间设置') };
};
const xlsxOf = (main: Grid, settings: Grid | null) =>
  buildWorkbook([
    { name: '房间价格表', widths: [], rows: main.map((r) => ({ cells: r })) },
    ...(settings ? [{ name: '单间设置', widths: [], rows: settings.map((r) => ({ cells: r })) }] : []),
  ]).toString('base64');
const preview = (xlsxBase64: string, cookie = ctx.owner) =>
  api<RoomPriceImportPreview>(ctx.app, cookie, 'POST', '/api/admin/room-price-table/import/preview', { fileName: '房间价格.xlsx', xlsxBase64 });
const apply = (xlsxBase64: string, p: RoomPriceImportPreview, clientKey = randomUUID(), cookie = ctx.owner) =>
  api<{ replayed: boolean; table: RoomPriceTableView }>(ctx.app, cookie, 'POST', '/api/admin/room-price-table/import', { fileName: '房间价格.xlsx', xlsxBase64, digest: p.digest, clientKey });
const space = async (c: string) =>
  (
    await ctx.sql<{ id: number; displayName: string; capacity: number; floorId: number; zoneId: number | null; orderOutlets: string[] | null; version: number }[]>`
      SELECT id, display_name, capacity, floor_id, zone_id, order_outlets, version FROM spaces WHERE code = ${c}`
  )[0]!;
const excluded = async () => ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules).autoExcluded;
/** 改第二张表里某个房号那一行的几格 */
const edit = (g: Grid, roomCode: string, patch: Record<string, string>): Grid => {
  const head = g[0]!;
  return g.map((r, i) => (i > 0 && r[0] === roomCode ? r.map((v, c) => patch[head[c]!] ?? v) : r));
};

beforeAll(async () => {
  ctx = await setup();
  const [f8] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L8', '合成八楼') RETURNING id`;
  const [f9] = await ctx.sql<{ id: number }[]>`INSERT INTO floors (code, name) VALUES ('L9', '合成九楼') RETURNING id`;
  floor8 = Number(f8!.id);
  floor9 = Number(f9!.id);
  const [z] = await ctx.sql<{ id: number }[]>`INSERT INTO zones (floor_id, name) VALUES (${floor9}, '合成A区') RETURNING id`;
  zoneA = Number(z!.id);
  const p = (await api<RoomPriceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import/preview', { fileName: 'x.csv', csv: CSV, floorId: floor8 })).body;
  expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
  // CSV 只有一张表：单间设置不动
  expect(p.roomSettings).toBeNull();
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/import', { fileName: 'x.csv', csv: CSV, floorId: floor8, digest: p.digest, clientKey: randomUUID() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
});
afterAll(async () => ctx?.close());

test('单间设置批量导入（5d-5）', async ({ step }) => {
  await step('导出多一张「单间设置」：一间一行、填现在的值；原样导回什么都不改', async () => {
    const { main, settings } = await exportGrids();
    expect(settings[0]).toEqual(['房号', '属于哪一行', '显示名', '几人间', '楼层', '区域', '餐饮', '水吧', '果吧', '不参加自动排房']);
    expect(settings.slice(1).map((r) => r[0])).toEqual(['F301', 'F302', 'F303']);
    expect(settings[1]).toEqual(['F301', '足浴包房 / 四人足浴包房', '', '4', '合成八楼', '', '', '', '', '否']);
    const before = await space('F301');
    const x = xlsxOf(main, settings);
    const p = (await preview(x)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect([p.roomSettings, p.changedCells, p.newRooms, p.disabledRooms]).toEqual([[], [], [], []]);
    const r = await apply(x, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await space('F301')).toEqual(before);
  });

  await step('改 F301 的楼层、区域、显示名、几人间、点单开关、不参加自动排房：各自生效；原样重提回原来那一次', async () => {
    const { main, settings } = await exportGrids();
    const g = edit(settings, 'F301', { 显示名: '情侣足浴', 几人间: '2', 楼层: '合成九楼', 区域: '合成A区', 餐饮: '否', 水吧: '是', 果吧: '否', 不参加自动排房: '是' });
    const x = xlsxOf(main, g);
    const p = (await preview(x)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.roomSettings!.map((c) => [c.code, c.field, c.before, c.after])).toEqual([
      ['F301', '显示名', 'F301', '情侣足浴'],
      ['F301', '几人间', '4', '2'],
      ['F301', '楼层', '合成八楼', '合成九楼'],
      ['F301', '区域', '不分区域', '合成A区'],
      ['F301', '点单开关', '跟这一行', '水吧'],
      ['F301', '不参加自动排房', '否', '是'],
    ]);
    const key = randomUUID();
    const r = await apply(x, p, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const s = await space('F301');
    expect(s).toMatchObject({ displayName: '情侣足浴', capacity: 2, floorId: floor9, zoneId: zoneA, orderOutlets: ['water'] });
    expect(await excluded()).toContain(Number(s.id));
    // 别的房不动
    expect(await space('F302')).toMatchObject({ capacity: 4, floorId: floor8, zoneId: null, orderOutlets: null });
    const again = await apply(x, p, key);
    expect([again.status, again.body.replayed]).toEqual([200, true]);
    // 改回去：不参加自动排房写「否」、点单三格空着 = 跟这一行、区域写「不分区域」
    const back = edit((await exportGrids()).settings, 'F301', { 区域: '不分区域', 餐饮: '', 水吧: '', 果吧: '', 不参加自动排房: '否' });
    const x2 = xlsxOf(main, back);
    const p2 = (await preview(x2)).body;
    expect(p2.roomSettings!.map((c) => c.field)).toEqual(['区域', '点单开关', '不参加自动排房']);
    expect((await apply(x2, p2)).status).toBe(201);
    expect(await space('F301')).toMatchObject({ zoneId: null, orderOutlets: null });
    expect(await excluded()).not.toContain(Number(s.id));
  });

  await step('楼层名对不上空间台账、房号不在第一张表：要先改表，整份不写', async () => {
    const { main, settings } = await exportGrids();
    const bad = edit(settings, 'F302', { 楼层: '合成火星', 几人间: '3' });
    const p = (await preview(xlsxOf(main, bad))).body;
    expect(p.ok).toBe(false);
    expect(p.blocked.map((b) => b.reason).join()).toMatch(/楼层「合成火星」不在空间台账里/);
    const r = await apply(xlsxOf(main, bad), p);
    expect([r.status, code(r)]).toEqual([422, 'IMPORT_INVALID']);
    expect((await space('F302')).capacity).toBe(4);
    const extra = [...settings, ['Z999', '', '', '2', '', '', '', '', '', '']];
    const p2 = (await preview(xlsxOf(main, extra))).body;
    expect(p2.ok).toBe(false);
    expect(p2.blocked.map((b) => b.reason).join()).toMatch(/Z999 不在第一张表的房号里/);
  });

  await step('一次上传：第一张表新建 F304、第二张表同时给它楼层、区域、几人间、不参加自动排房；同一个事务里建好就设好', async () => {
    const { main, settings } = await exportGrids();
    const col = main[1]!.indexOf('房号');
    const main2 = main.map((r, i) => (i > 1 && r[col] ? r.map((v, c) => (c === col ? `${v}、F304` : v)) : r));
    const settings2 = [...settings, ['F304', '', '', '3', '合成九楼', '合成A区', '', '', '', '是']];
    const x = xlsxOf(main2, settings2);
    const p = (await preview(x)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.newRooms.map((r) => r.code)).toEqual(['F304']);
    // 新建的房单独一组：比的是第一张表建好以后的样子（这一行的人数；楼层照这一行第一间 F301，前面已经改到合成九楼，所以楼层不算改）
    expect(p.roomSettings!.filter((c) => c.fresh).map((c) => [c.code, c.field, c.before, c.after])).toEqual([
      ['F304', '几人间', '4', '3'],
      ['F304', '区域', '不分区域', '合成A区'],
      ['F304', '不参加自动排房', '否', '是'],
    ]);
    expect(p.roomSettings!.some((c) => !c.fresh)).toBe(false);
    const r = await apply(x, p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const s4 = await space('F304');
    expect(s4).toMatchObject({ capacity: 3, floorId: floor9, zoneId: zoneA });
    expect(await excluded()).toContain(Number(s4.id));
  });

  await step('文件里没有第二张表：单间设置一律不动', async () => {
    const { main } = await exportGrids();
    const before = await space('F301');
    const x = xlsxOf(main, null);
    const p = (await preview(x)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.roomSettings).toBeNull();
    expect((await apply(x, p)).status).toBe(201);
    expect(await space('F301')).toEqual(before);
  });

  await step('店长（能改价格表、不能改店铺设置）：改「不参加自动排房」要先改表；照原样导回、改几人间照常（与房态规则同一道门）', async () => {
    await createStaff(ctx.sql, { username: 'sm5d5', displayName: '合成店长', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
    const sm = await login(ctx.app, 'sm5d5');
    const { main, settings } = await exportGrids();
    const flip = edit(settings, 'F302', { 不参加自动排房: '是' });
    const p = (await preview(xlsxOf(main, flip), sm)).body;
    expect(p.ok).toBe(false);
    expect(p.blocked.map((b) => b.reason).join()).toMatch(/F302 改「不参加自动排房」要有店铺设置权限/);
    const r = await apply(xlsxOf(main, flip), p, randomUUID(), sm);
    expect([r.status, code(r)]).toEqual([422, 'IMPORT_INVALID']);
    expect(await excluded()).not.toContain(Number((await space('F302')).id));
    // 照原样（F304 还是「是」）、只改几人间：照常
    const cap = edit(settings, 'F302', { 几人间: '5' });
    const p2 = (await preview(xlsxOf(main, cap), sm)).body;
    expect(p2.ok, JSON.stringify(p2.blocked)).toBe(true);
    expect((await apply(xlsxOf(main, cap), p2, randomUUID(), sm)).status).toBe(201);
    expect((await space('F302')).capacity).toBe(5);
  });

  await step('补人数（RF37，#426）遇上第二张表：第二张表写到的房照第二张表写，补人数里不列；第二张表没写的照第一张表这一行补', async () => {
    await ctx.sql`UPDATE spaces SET capacity = NULL WHERE code IN ('F302', 'F303')`;
    const { main, settings } = await exportGrids();
    // F302 在第二张表里写 3；F303 那一行不要（单间设置不动），人数照第一张表这一行（4 人）补
    const s2 = edit(settings, 'F302', { 几人间: '3' }).filter((r) => r[0] !== 'F303');
    const x = xlsxOf(main, s2);
    const p = (await preview(x)).body;
    expect(p.ok, JSON.stringify(p.blocked)).toBe(true);
    expect(p.filledCapacity.map((c) => [c.code, c.capacity])).toEqual([['F303', 4]]);
    expect(p.roomSettings!.filter((c) => c.field === '几人间').map((c) => [c.code, c.before, c.after])).toEqual([['F302', '', '3']]);
    expect((await apply(x, p)).status).toBe(201);
    expect([(await space('F302')).capacity, (await space('F303')).capacity]).toEqual([3, 4]);
  });
});

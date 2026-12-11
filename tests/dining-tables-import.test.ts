// 桌台批量导入（店主 2026-12-11，@shared/tables-import）：
//   · 下载模板：门店的《桌台列表导入表格》四列表头（桌台号、桌台类型、消费分区、标准用餐人数），读回来认得出；
//   · 预览什么都不写；逐行报问题（没填桌号、重名、不认识的桌台类型、停用的分区或房型、人数不对、已有但不一样），有一行有问题整份不写；
//   · 桌台类型写房型名就是挂这个房型的包房，写「散台」或空着不是包房；消费分区不在列表里的导入时加进去；人数空着按 4；
//   · 已有、四样都一样的算「已有，不变」：同一份文件再导一次不重复建；
//   · Excel 与 CSV 都认；表头少列、空表、门店改过的表头写法；只有「管理价目」能导。
// 全部是合成数据。

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiningZonesAdmin, TablesAdmin } from '../src/shared/dining';
import { TABLE_IMPORT_COLUMNS, type TableImportPreview, type TableImportResult } from '../src/shared/tables-import';
import { readSheet } from '../src/server/lib/sheet-read';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let bigRoom: number;

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const csvOf = (rows: (string | number)[][], head: readonly string[] = TABLE_IMPORT_COLUMNS) => [head, ...rows].map((r) => r.join(',')).join('\r\n');
const xlsxOf = (rows: (string | number | null)[][], head: readonly string[] = TABLE_IMPORT_COLUMNS) =>
  buildWorkbook([{ name: '桌台列表', widths: [15, 13, 13, 13], rows: [{ cells: [...head] }, ...rows.map((cells) => ({ cells }))] }]).toString('base64');
const preview = async (file: { csv?: string; xlsxBase64?: string }, cookie = ctx.owner) => {
  const r = await api<TableImportPreview>(ctx.app, cookie, 'POST', '/api/admin/dining/tables/import/preview', { fileName: '桌台.xlsx', ...file });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const apply = (file: { csv?: string; xlsxBase64?: string }, cookie = ctx.owner) =>
  api<TableImportResult>(ctx.app, cookie, 'POST', '/api/admin/dining/tables/import', { fileName: '桌台.xlsx', ...file });
const tables = async () => (await api<TablesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/tables')).body.tables;
const zones = async () => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones;

beforeAll(async () => {
  ctx = await setup();
  const rt = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/room-types', { name: '大包', chargeMode: 'min_spend', minSpend: 80000 });
  expect(rt.status, JSON.stringify(rt.body)).toBe(200);
  bigRoom = rt.body.roomTypes.find((r: { name: string }) => r.name === '大包').id;
  const old = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/room-types', { name: '旧包', chargeMode: 'min_spend', minSpend: 10000 });
  const oldId = old.body.roomTypes.find((r: { name: string }) => r.name === '旧包').id;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/room-types/${oldId}`, { name: '旧包', chargeMode: 'min_spend', minSpend: 10000, active: false })).status).toBe(200);
  const z = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: '停用区' });
  expect(z.status, JSON.stringify(z.body)).toBe(200);
  const stop = (await zones()).find((x) => x.name === '停用区')!;
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${stop.id}`, { name: stop.name, active: false, buffet: false })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'Z9', area: '散桌', seats: 6 })).status).toBe(200);
});

afterAll(async () => {
  await ctx?.close();
});

describe('下载模板', () => {
  it('门店那份表的四列表头，读回来认得出；没有「管理价目」的下载不了', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/admin/dining/tables/import/template', headers: { cookie: ctx.owner } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(decodeURIComponent(String(r.headers['content-disposition']))).toContain('桌台列表导入表格.xlsx');
    const sheet = readSheet({ xlsxBase64: r.rawPayload.toString('base64') });
    expect(sheet.header).toEqual([...TABLE_IMPORT_COLUMNS]);
    expect(sheet.rows).toEqual([]);
    const clerk = await ctx.app.inject({ method: 'GET', url: '/api/admin/dining/tables/import/template', headers: { cookie: ctx.clerk } });
    expect(clerk.statusCode).toBe(403);
  });
});

describe('预览与导入', () => {
  it('有问题的行逐行报出来，整份不写', async () => {
    const before = (await tables()).length;
    const file = {
      xlsxBase64: xlsxOf([
        ['A1', '散台', '散桌', 4],
        ['', '散台', '散桌', 4],
        ['a1', '', '散桌', 4],
        ['A3', '豪华包', '散桌', 4],
        ['A4', '旧包', '散桌', 4],
        ['A5', '', '停用区', 4],
        ['A6', '', '散桌', 0],
        ['A7', '', '散桌', '四'],
        ['Z9', '', '散桌', 4],
        ['超过十二个字的桌台号写不下了', '', '', ''],
      ]),
    };
    const p = await preview(file);
    expect(p.rowCount).toBe(10);
    const rowsWithIssues = [...new Set(p.issues.map((i) => i.row))];
    expect(rowsWithIssues).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const msg = (row: number) =>
      p.issues
        .filter((i) => i.row === row)
        .map((i) => i.message)
        .join('；');
    expect(msg(3)).toContain('桌台号没填');
    expect(msg(4)).toContain('和第 2 行重了');
    expect(msg(5)).toContain('不认识');
    expect(msg(5)).toContain('大包');
    expect(msg(6)).toContain('已停用');
    expect(msg(7)).toContain('停用区');
    expect(msg(8)).toContain('标准用餐人数');
    expect(msg(9)).toContain('标准用餐人数');
    expect(msg(10)).toContain('已有桌台「Z9」');
    expect(msg(10)).toContain('座位是 6');
    expect(msg(11)).toContain('超过 12 个字');
    const r = await apply(file);
    expect(r.status).toBe(422);
    expect(code(r)).toBe('IMPORT_INVALID');
    expect((await tables()).length).toBe(before);
  });

  it('房型名是包房、散台或空着不是包房；新分区加进列表；人数空着按 4；预览不写', async () => {
    const file = {
      xlsxBase64: xlsxOf([
        ['B1', '散台', '散桌', 4],
        ['B2', '', '露台', ''],
        ['包间 1', '大包', '景观包厢', '12人'],
        [101, null, null, 8],
      ]),
    };
    const p = await preview(file);
    expect(p.issues).toEqual([]);
    expect(p.createCount).toBe(4);
    expect(p.newZones).toEqual(['露台']);
    expect(p.rows.map((r) => [r.name, r.area, r.seats, r.roomTypeName, r.newZone])).toEqual([
      ['B1', '散桌', 4, null, false],
      ['B2', '露台', 4, null, true],
      ['包间 1', '景观包厢', 12, '大包', false],
      ['101', '', 8, null, false],
    ]);
    expect((await tables()).some((t) => t.name === 'B1')).toBe(false);
    expect((await zones()).some((z) => z.name === '露台')).toBe(false);

    const r = await apply(file);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.created).toBe(4);
    expect(r.body.newZones).toEqual(['露台']);
    const list = await tables();
    const room = list.find((t) => t.name === '包间 1')!;
    expect(room).toMatchObject({ area: '景观包厢', seats: 12, roomTypeId: bigRoom, active: true, minSpend: 0 });
    expect(list.find((t) => t.name === 'B2')).toMatchObject({ area: '露台', seats: 4, roomTypeId: null });
    expect(list.find((t) => t.name === '101')).toMatchObject({ area: '', seats: 8 });
    expect((await zones()).find((z) => z.name === '露台')?.active).toBe(true);
    const [audit] = await ctx.sql<{ detail: { names: string[] } }[]>`SELECT detail FROM audit_logs WHERE action = 'dining_tables_imported' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.names).toEqual(['B1', 'B2', '包间 1', '101']);

    // 同一份再导一次：都已有、没变，不重复建
    const again = await preview(file);
    expect(again.issues).toEqual([]);
    expect(again.createCount).toBe(0);
    expect(again.unchangedCount).toBe(4);
    const r2 = await apply(file);
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body).toMatchObject({ created: 0, unchanged: 4 });
    expect((await tables()).filter((t) => ['B1', 'B2', '包间 1', '101'].includes(t.name)).length).toBe(4);

    // 多加一行再导：只建新的那一张
    const more = await apply({
      xlsxBase64: xlsxOf([
        ['B1', '散台', '散桌', 4],
        ['B3', '', '散桌', 2],
      ]),
    });
    expect(more.status, JSON.stringify(more.body)).toBe(200);
    expect(more.body).toMatchObject({ created: 1, unchanged: 1 });
  });

  it('CSV 与门店改过的表头写法也认；表头少列、空表报清楚', async () => {
    const r = await apply({ csv: csvOf([['C1', '', '散桌', 2]], ['桌号', '类型', '区域', '座位']) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.created).toBe(1);
    expect((await tables()).find((t) => t.name === 'C1')).toMatchObject({ area: '散桌', seats: 2 });

    const short = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables/import/preview', { fileName: 'x.csv', csv: csvOf([['C2', '散桌']], ['桌台号', '消费分区']) });
    expect(short.status).toBe(422);
    expect(code(short)).toBe('IMPORT_COLUMNS');
    expect(JSON.stringify(short.body)).toContain('桌台类型');

    const empty = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables/import/preview', { fileName: 'x.xlsx', xlsxBase64: xlsxOf([]) });
    expect(empty.status).toBe(422);
    expect(code(empty)).toBe('IMPORT_EMPTY');
  });

  it('只有「管理价目」能预览、导入', async () => {
    const file = { fileName: 'x.csv', csv: csvOf([['D1', '', '', 4]]) };
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/dining/tables/import/preview', file)).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/dining/tables/import', file)).status).toBe(403);
    expect((await tables()).some((t) => t.name === 'D1')).toBe(false);
  });
});

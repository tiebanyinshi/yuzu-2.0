// 桌台批量导入（店主 2026-12-11，@shared/tables-import）：
//   · 下载模板：门店的《桌台列表导入模板》（2026-12-13 起第一行填写须知、第二行七列表头），读回来认得出；
//   · 预览什么都不写；逐行报问题（没填桌号、重名、不认识的桌台类型、停用的分区或房型、人数不对），有一行有问题整份不写；
//   · 桌台类型写房型名就是挂这个房型的包房，写「散台」或空着不是包房；消费分区不在列表里的导入时加进去；人数空着按 4；
//   · 已有、三样都一样的算「已有，不变」：同一份文件再导一次不重复建；已有、不一样的照表改，停用的启用（店主 2026-12-13，TZ14）；
//   · 「以新表为准」：表里没有的桌删掉（后台不列，同号再导入、新建时恢复），有客人在用的整份拒绝，确认时的张数对不上拒绝；
//   · 带操作编号（业务类型 space_import）：原样重提只回第一次的结果（这期间别人改了也不盖掉），内容不同、作废过、别家店的拒绝，查回认得出；
//   · Excel 与 CSV 都认；表头少列、空表、门店改过的表头写法；只有「管理价目」能导；
//   · 门店的七列新表（第一行填写须知）：不像包房的桌台类型建成普通桌台、提醒一句，带「包」字又对不上房型的报错，选填三列不存
//     （原来在 space-import.test.ts，店主 2026-12-13 第三次起桌台只在「餐饮 → 桌台」导，TZ16）；
//   · 2026-12-14 起的模板与「新建桌台」一样（TZ17）：下载的模板填好就能导，排序、低消、服务费写进去；已有的桌空着的格子按「空着」改；
//     读不准的服务费（Excel 百分比格式存的 0.1）报错；开着台的桌改了低消提醒一句。上面几段用 2026-12-13 的表头（桌台号……），旧表照样认。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DiningZonesAdmin, TablesAdmin } from '../src/shared/dining';
import { TABLE_IMPORT_COLUMNS, TABLE_LIST_NOTES, type TableImportPreview, type TableImportResult } from '../src/shared/tables-import';
import { readSheet } from '../src/server/lib/sheet-read';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { api, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
let bigRoom: number;

/** 2026-12-13 的《桌台列表》表头（四列）：下面多数用例用它，旧表照样认（TZ17） */
const OLD_HEAD = ['桌台号', '桌台类型', '消费分区', '标准用餐人数'] as const;
const csvOf = (rows: (string | number)[][], head: readonly string[] = OLD_HEAD) => [head, ...rows].map((r) => r.join(',')).join('\r\n');
const xlsxOf = (rows: (string | number | null)[][], head: readonly string[] = OLD_HEAD) =>
  buildWorkbook([{ name: '桌台列表', widths: [15, 13, 13, 13], rows: [{ cells: [...head] }, ...rows.map((cells) => ({ cells }))] }]).toString('base64');
const preview = async (file: { csv?: string; xlsxBase64?: string }, cookie = ctx.owner) => {
  const r = await api<TableImportPreview>(ctx.app, cookie, 'POST', '/api/admin/dining/tables/import/preview', { fileName: '桌台.xlsx', ...file });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const apply = (file: { csv?: string; xlsxBase64?: string }, cookie = ctx.owner, extra: Record<string, unknown> = {}) =>
  api<TableImportResult>(ctx.app, cookie, 'POST', '/api/admin/dining/tables/import', { fileName: '桌台.xlsx', ...file, clientKey: randomUUID(), ...extra });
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
  it('与「新建桌台」一样的七列（店主 2026-12-14，TZ17：第一行填写须知、第二行表头），读回来认得出；没有「管理价目」的下载不了', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/admin/dining/tables/import/template', headers: { cookie: ctx.owner } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(decodeURIComponent(String(r.headers['content-disposition']))).toContain('桌台列表导入模板.xlsx');
    const sheet = readSheet({ xlsxBase64: r.rawPayload.toString('base64') }, { findHeader: (c) => c.includes('桌号') });
    expect(sheet.header).toEqual([...TABLE_IMPORT_COLUMNS]);
    expect(sheet.headerRow).toBe(2);
    expect(sheet.rows).toEqual([]);
    const clerk = await ctx.app.inject({ method: 'GET', url: '/api/admin/dining/tables/import/template', headers: { cookie: ctx.clerk } });
    expect(clerk.statusCode).toBe(403);
  });
});

test('预览与导入', async ({ step }) => {
  await step('有问题的行逐行报出来，整份不写', async () => {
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
    expect(rowsWithIssues).toEqual([3, 4, 5, 6, 7, 8, 9, 11]);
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
    // 已有、不一样的不再报错（TZ14）：照表改，预览写明改哪几样
    expect(msg(10)).toBe('');
    expect(p.rows.find((x) => x.name === 'Z9')).toMatchObject({ action: 'update', changes: ['座位 6 → 4'] });
    expect(msg(11)).toContain('超过 12 个字');
    const r = await apply(file);
    expect(r.status).toBe(422);
    expect(code(r)).toBe('IMPORT_INVALID');
    expect((await tables()).length).toBe(before);
  });
  await step('房型名是包房、散台或空着不是包房；新分区加进列表；人数空着按 4；预览不写', async () => {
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
  await step('CSV 与门店改过的表头写法也认；表头少列、空表报清楚', async () => {
    const r = await apply({ csv: csvOf([['C1', '', '散桌', 2]], ['桌号', '类型', '区域', '座位']) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.created).toBe(1);
    expect((await tables()).find((t) => t.name === 'C1')).toMatchObject({ area: '散桌', seats: 2 });

    const short = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables/import/preview', { fileName: 'x.csv', csv: csvOf([['C2', '散桌']], ['桌台号', '消费分区']) });
    expect(short.status).toBe(422);
    expect(code(short)).toBe('IMPORT_COLUMNS');
    expect(JSON.stringify(short.body)).toContain('包房房型');

    const empty = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables/import/preview', { fileName: 'x.xlsx', xlsxBase64: xlsxOf([]) });
    expect(empty.status).toBe(422);
    expect(code(empty)).toBe('IMPORT_EMPTY');
  });
  await step('只有「管理价目」能预览、导入', async () => {
    const file = { fileName: 'x.csv', csv: csvOf([['D1', '', '', 4]]) };
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/dining/tables/import/preview', file)).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/dining/tables/import', file)).status).toBe(403);
    expect((await tables()).some((t) => t.name === 'D1')).toBe(false);
  });
  await step('门店的七列新表：不像包房的类型建成普通桌台、提醒一句；带「包」字又对不上房型的报错；选填三列不存（TZ10）', async () => {
    const head = '桌台号,桌台类型,消费分区,标准用餐人数,桌台名称,英文名,桌台描述';
    const sheet = (rows: string[][]) => ['填写须知：1、请勿修改表格结构 2、红色字段为必填项', head, ...rows.map((r) => r.join(','))].join('\r\n');
    const withBad = await preview({
      csv: sheet([
        ['T801', '自助餐台', '散桌', '2', '', '', ''],
        ['T802', '散台', '散桌', '4', '梅园', 'Plum', '靠窗'],
        ['T803', '豪华包', '散桌', '8', '', '', ''],
      ]),
    });
    expect(withBad.issues).toEqual([{ row: 5, message: expect.stringContaining('不认识') }]);
    expect(withBad.notices.join('')).toContain('「自助餐台」');
    const r = await apply({
      csv: sheet([
        ['T801', '自助餐台', '散桌', '2', '', '', ''],
        ['T802', '散台', '散桌', '4', '梅园', 'Plum', '靠窗'],
      ]),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ mode: 'overlay', created: 2, removed: [] });
    const t = (await tables()).filter((x) => x.name === 'T801' || x.name === 'T802').sort((a, b) => a.name.localeCompare(b.name));
    expect(t.map((x) => [x.name, x.area, x.seats, x.roomTypeId])).toEqual([
      ['T801', '散桌', 2, null],
      ['T802', '散桌', 4, null],
    ]);
  });
});

test('照表改、以新表为准（店主 2026-12-13，TZ14）', async ({ step }) => {
  await step('已有的桌照表改分区、座位、包房房型，停用的启用；低消不动；再导一次不变', async () => {
    const mk = async (body: Record<string, unknown>) => expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', body)).status).toBe(200);
    await mk({ name: 'E1', area: '散桌', seats: 4, minSpend: 5000 });
    await mk({ name: 'E2', area: '散桌', seats: 2, active: false });
    const file = {
      xlsxBase64: xlsxOf([
        ['E1', '大包', '露台', 10],
        ['E2', '', '散桌', 2],
      ]),
    };
    const p = await preview(file);
    expect(p.issues).toEqual([]);
    expect(p.updateCount).toBe(2);
    expect(p.rows.map((r) => [r.name, r.action, r.changes])).toEqual([
      ['E1', 'update', ['分区「散桌」→「露台」', '座位 4 → 10', '不是包房 → 包房房型「大包」']],
      ['E2', 'update', ['启用']],
    ]);
    const r = await apply(file);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ mode: 'overlay', created: 0, updated: 2, removed: [] });
    const list = await tables();
    expect(list.find((t) => t.name === 'E1')).toMatchObject({ area: '露台', seats: 10, roomTypeId: bigRoom, minSpend: 5000, active: true });
    expect(list.find((t) => t.name === 'E2')).toMatchObject({ active: true });
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'dining_tables_imported' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toContain('照表改 2 张');
    const again = await preview(file);
    expect([again.createCount, again.updateCount, again.unchangedCount]).toEqual([0, 0, 2]);
  });
  await step('以新表为准：表里没有的删掉（后台不列），有客人在用的整份拒绝，张数对不上拒绝；同号再导入、新建时恢复', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
    const file = {
      xlsxBase64: xlsxOf([
        ['F1', '', '散桌', 4],
        ['E1', '大包', '露台', 10],
      ]),
    };
    const p = await preview(file);
    expect(p.issues).toEqual([]);
    const before = await tables();
    expect(p.current).toBe(before.length);
    const keep = new Set(['F1', 'E1']);
    expect(p.removes.map((r) => r.name).sort()).toEqual(
      before
        .filter((t) => !keep.has(t.name))
        .map((t) => t.name)
        .sort(),
    );
    expect(p.removes.every((r) => r.busy === null)).toBe(true);

    // 不带二次确认、张数对不上都拒绝
    expect((await apply(file, ctx.owner, { mode: 'replace' })).status).toBe(400);
    const stale = await apply(file, ctx.owner, { mode: 'replace', replaceCount: { tables: p.current, removes: p.removes.length - 1 } });
    expect(stale.status).toBe(409);
    expect(code(stale)).toBe('REPLACE_STALE');

    // 要删的 Z9 有客人在用：整份不写
    const z9 = before.find((t) => t.name === 'Z9')!;
    const o = await api(ctx.app, ctx.owner, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: z9.id, guests: 2 });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    const p2 = await preview(file);
    expect(p2.removes.find((r) => r.name === 'Z9')?.busy).toBe(o.body.sessionNo);
    const busy = await apply(file, ctx.owner, { mode: 'replace', replaceCount: { tables: p2.current, removes: p2.removes.length } });
    expect(busy.status).toBe(409);
    expect(code(busy)).toBe('TABLES_IN_USE');
    expect(JSON.stringify(busy.body)).toContain('Z9');
    expect((await tables()).length).toBe(before.length);
    const cancel = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/sessions/${o.body.id}/cancel`, { reason: '测试撤台' });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);

    const r = await apply(file, ctx.owner, { mode: 'replace', replaceCount: { tables: p.current, removes: p.removes.length } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ mode: 'replace', created: 1, unchanged: 1 });
    expect([...r.body.removed].sort()).toEqual(p.removes.map((x) => x.name).sort());
    const after = await tables();
    expect(after.map((t) => t.name).sort()).toEqual(['E1', 'F1']);
    expect(r.body.admin.tables.map((t) => t.name).sort()).toEqual(['E1', 'F1']);
    const [row] = await ctx.sql<{ active: boolean; deleted: boolean }[]>`SELECT active, deleted_at IS NOT NULL AS deleted FROM dining_tables WHERE id = ${z9.id}`;
    expect(row).toEqual({ active: false, deleted: true });
    // 删掉的桌不算分区的桌数
    expect((await zones()).find((z) => z.name === '散桌')!.tableCount).toBe(1);

    // 同一份再导一次：没有要删的、都不变
    const again = await preview(file);
    expect([again.createCount, again.updateCount, again.unchangedCount, again.removes.length]).toEqual([0, 0, 2, 0]);

    // 同号再导入：按原来那张恢复（不另建）
    const back = await apply({ xlsxBase64: xlsxOf([['Z9', '', '散桌', 6]]) });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({ created: 0, updated: 1 });
    expect((await tables()).find((t) => t.name === 'Z9')).toMatchObject({ id: z9.id, active: true, seats: 6 });
    const [restored] = await ctx.sql<{ deletedAt: string | null; deletedBy: number | null }[]>`SELECT deleted_at, deleted_by FROM dining_tables WHERE id = ${z9.id}`;
    expect(restored).toEqual({ deletedAt: null, deletedBy: null });

    // 新建一个删掉过的桌号：也按原来那张恢复；改名撞上删掉的桌号拒绝；删掉的桌按编号改不了
    const b1 = before.find((t) => t.name === 'B1')!;
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'b1', area: '散桌', seats: 3 });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body.tables.find((t: { name: string }) => t.name === 'b1')).toMatchObject({ id: b1.id, seats: 3, active: true });
    const f1 = after.find((t) => t.name === 'F1')!;
    const clash = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/tables/${f1.id}`, { name: 'B2', area: '散桌', seats: 4 });
    expect(clash.status).toBe(409);
    expect(JSON.stringify(clash.body)).toContain('删掉过');
    const b2 = before.find((t) => t.name === 'B2')!;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/tables/${b2.id}`, { name: 'B2', area: '散桌', seats: 4 })).status).toBe(404);
  });
});

describe('操作编号（2026-12-13 审查：会改、会删以后，没收到结果再导不能盖掉别人这期间的修改）', () => {
  it('原样重提只回第一次的结果、不再写；内容不同、作废过、别家店的拒绝；查回认得出；不带编号拒绝', async () => {
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'G1', area: '散桌', seats: 4 });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const g1 = made.body.tables.find((t: { name: string }) => t.name === 'G1');
    const file = { xlsxBase64: xlsxOf([['G1', '', '散桌', 8]]) };
    const key = randomUUID();
    const first = await apply(file, ctx.owner, { clientKey: key });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({ replayed: false, updated: 1 });
    expect(first.body.import.id).toBeGreaterThan(0);

    // 别人随后把 G1 改成 5 座；没收到结果的那次原样重提：只回第一次的结果，不再照表改
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/tables/${g1.id}`, { name: 'G1', area: '散桌', seats: 5 })).status).toBe(200);
    const again = await apply(file, ctx.owner, { clientKey: key });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, updated: 1, import: { id: first.body.import.id } });
    expect((await tables()).find((t) => t.name === 'G1')!.seats).toBe(5);
    // 页面上方「查回」认得出（权限「管理价目」在 space_import 的名单里）
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/erp/ops/${key}?type=space_import`)).body).toMatchObject({ found: true, refId: first.body.import.id });

    // 同一个编号换了内容：拒绝
    const other = await apply({ xlsxBase64: xlsxOf([['G1', '', '散桌', 9]]) }, ctx.owner, { clientKey: key });
    expect(other.status).toBe(409);
    expect(code(other)).toBe('IDEMPOTENCY_CONFLICT');

    // 作废过的编号：迟到的原请求不写
    const lost = randomUUID();
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/ops/${lost}/abandon`, { type: 'space_import' })).body).toMatchObject({ found: false, abandoned: true });
    const late = await apply(file, ctx.owner, { clientKey: lost });
    expect(late.status).toBe(409);
    expect(code(late)).toBe('OP_ABANDONED');
    expect((await tables()).find((t) => t.name === 'G1')!.seats).toBe(5);

    // 切了店再重提的、不带编号的拒绝
    const store = await apply(file, ctx.owner, { storeId: 987654 });
    expect(store.status).toBe(409);
    expect(code(store)).toBe('STORE_MISMATCH');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables/import', { fileName: '桌台.xlsx', ...file })).status).toBe(400);
    expect((await tables()).find((t) => t.name === 'G1')!.seats).toBe(5);
  });
});

test('与「新建桌台」一样的模板（店主 2026-12-14，TZ17）', async ({ step }) => {
  /** 下载的模板原样填：第一行填写须知、第二行表头（从下载的文件里读出来），下面一行一张桌 */
  const templateFile = async (rows: (string | number | null)[][]) => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/admin/dining/tables/import/template', headers: { cookie: ctx.owner } });
    const head = readSheet({ xlsxBase64: r.rawPayload.toString('base64') }, { findHeader: (c) => c.includes('桌号') }).header;
    const notes = { cells: [TABLE_LIST_NOTES, ...head.slice(1).map(() => null)] };
    return { xlsxBase64: buildWorkbook([{ name: 'Sheet1', widths: head.map(() => 15), rows: [notes, { cells: head }, ...rows.map((cells) => ({ cells }))] }]).toString('base64') };
  };
  const issuesOf = (p: TableImportPreview, row: number) =>
    p.issues
      .filter((i) => i.row === row)
      .map((i) => i.message)
      .join('；');

  await step('下载的模板照「新建桌台」填好就能导：排序、低消、服务费都写进去；只有桌号必填', async () => {
    const file = await templateFile([
      ['N1', '散桌', 6, 2, '', 800, 10],
      ['N2', '', '', '', '大包', '', ''],
      ['N3', '露台', '2', '', '', '¥1,280.50', '0'],
      ['N4', '散桌', 4, 1, '', '', '12.5%'],
    ]);
    const p = await preview(file);
    expect(p.issues).toEqual([]);
    expect(p.columns).toEqual({ sortOrder: true, minSpend: true, serviceFee: true });
    expect(p.rows.map((r) => [r.name, r.area, r.seats, r.sortOrder, r.roomTypeName, r.minSpend, r.serviceFeeBp, r.action])).toEqual([
      ['N1', '散桌', 6, 2, null, 80000, 1000, 'create'],
      ['N2', '', 4, 0, '大包', 0, null, 'create'],
      ['N3', '露台', 2, 0, null, 128050, 0, 'create'],
      ['N4', '散桌', 4, 1, null, 0, 1250, 'create'],
    ]);
    const r = await apply(file);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.created).toBe(4);
    const list = await tables();
    expect(list.find((t) => t.name === 'N1')).toMatchObject({ area: '散桌', seats: 6, sortOrder: 2, minSpend: 80000, serviceFeeBp: 1000, roomTypeId: null });
    expect(list.find((t) => t.name === 'N2')).toMatchObject({ area: '', seats: 4, sortOrder: 0, minSpend: 0, serviceFeeBp: null, roomTypeId: bigRoom });
    expect(list.find((t) => t.name === 'N3')).toMatchObject({ seats: 2, minSpend: 128050, serviceFeeBp: 0 });
    expect(list.find((t) => t.name === 'N4')).toMatchObject({ sortOrder: 1, minSpend: 0, serviceFeeBp: 1250 });
    // 同一份再导一次：都已有、没变
    const again = await preview(file);
    expect([again.createCount, again.updateCount, again.unchangedCount]).toEqual([0, 0, 4]);
  });
  await step('已有的桌：新模板空着的格子按「空着」改（低消不设、服务费跟门店默认、排序 0），预览写明；旧表没有这三列的不动', async () => {
    const made = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'N5', area: '散桌', seats: 4, sortOrder: 3, minSpend: 5000, serviceFeeBp: 1000 });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    // 旧表（桌台号、桌台类型、消费分区、标准用餐人数）：只改座位，排序、低消、服务费不动
    const old = await apply({ csv: csvOf([['N5', '', '散桌', 6]]) });
    expect(old.status, JSON.stringify(old.body)).toBe(200);
    expect((await tables()).find((t) => t.name === 'N5')).toMatchObject({ seats: 6, sortOrder: 3, minSpend: 5000, serviceFeeBp: 1000 });

    const file = await templateFile([['N5', '散桌', 6, '', '', '', '']]);
    const p = await preview(file);
    expect(p.rows[0]).toMatchObject({ action: 'update', changes: ['排序 3 → 0', '低消 ¥50.00 → 不设低消', '服务费 10% → 服务费跟门店默认'] });
    const r = await apply(file);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.updated).toBe(1);
    expect((await tables()).find((t) => t.name === 'N5')).toMatchObject({ seats: 6, sortOrder: 0, minSpend: 0, serviceFeeBp: null });
  });
  await step('读不出的格子逐行报（用表里写的列名）；Excel 百分比格式存的服务费 0.1 看不准、报错不猜；带「%」的 0.5% 认', async () => {
    const before = (await tables()).length;
    const file = await templateFile([
      ['N6', '', 100, '', '', '', ''],
      ['N7', '', '', '一', '', '', ''],
      ['N8', '', '', '', '', '八百', ''],
      ['N9', '', '', '', '', '2000000', ''],
      ['N10', '', '', '', '', '', 31],
      ['N11', '', '', '', '', '', 0.1],
      ['N12', '', '', '', '', '', '0.5%'],
    ]);
    const p = await preview(file);
    expect(issuesOf(p, 3)).toContain('座位「100」不对');
    expect(issuesOf(p, 4)).toContain('排序「一」不对');
    expect(issuesOf(p, 5)).toContain('低消（元）「八百」不对');
    expect(issuesOf(p, 6)).toContain('低消（元）「2000000」不对');
    expect(issuesOf(p, 7)).toContain('服务费（%）「31」不对');
    expect(issuesOf(p, 8)).toContain('看不准');
    expect(issuesOf(p, 9)).toBe('');
    expect(p.rows.find((r) => r.name === 'N12')?.serviceFeeBp).toBe(50);
    const r = await apply(file);
    expect(code(r)).toBe('IMPORT_INVALID');
    expect((await tables()).length).toBe(before);
  });
  await step('开着台的桌照表改了低消：不拦（与「编辑桌台」一样），预览提醒结账时按改过的算；只改座位的不提醒', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
    const n1 = (await tables()).find((t) => t.name === 'N1')!;
    const o = await api(ctx.app, ctx.owner, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: n1.id, guests: 2 });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    try {
      const p = await preview(await templateFile([['N1', '散桌', 6, 2, '', 900, 10]]));
      expect(p.issues).toEqual([]);
      expect(p.rows[0]?.changes).toEqual(['低消 ¥800.00 → 低消 ¥900.00']);
      expect(p.notices.join('')).toContain('「N1」正开着台');
      const seatsOnly = await preview(await templateFile([['N1', '散桌', 8, 2, '', 800, 10]]));
      expect(seatsOnly.notices).toEqual([]);
    } finally {
      const cancel = await api(ctx.app, ctx.owner, 'POST', `/api/dining/tables/sessions/${o.body.id}/cancel`, { reason: '测试撤台' });
      expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    }
  });
});

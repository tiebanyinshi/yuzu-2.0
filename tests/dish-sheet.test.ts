// 菜品 SKU 表第 1 批（店主 2026-12-14《菜品SKU-模版》，docs/DISH_SKU_MATRIX.md，docs/PENDING_DECISIONS.md SM1–SM27）：
// 菜品管理里导出、上传、退回上一份。
//   · 导出：一道在售的菜一行；出餐位置按分区名单生成，最后一列固定「其他包房」，叫「其他包房」的分区不另出一列（SM27）；
//   · 上传：先核对、列变更清单（只读）；确认后一次生效——改价、出餐时间、出餐位置、同时出单档口、新菜（新分类先加进名单）、
//     表里没有的停售（只看表里那几处，SM21）；有一处问题整份不生效；
//   · 操作编号：原样重提拿回原结果，换内容拒绝；预览以后菜被改过 IMPORT_CHANGED；一样的表 IMPORT_NOTHING；
//   · 退回上一份：改回上传前的样子，新加的停售；只能退最近一次、退过的不能再退；
//   · 权限：要「导入菜品表」或能管价目的；表里动到没有维护权限的那一处，预览就列成问题。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DishSheetApplyResult, DishSheetPreview, DishSheetUpload } from '../src/shared/dish-sheet';
import type { DiningZonesAdmin } from '../src/shared/dining';
import type { DishesBoard } from '../src/shared/dishes';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
const station: Record<string, number> = {};
let waterOnly: string;

const board = async () => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body;
const dishOf = async (name: string) => (await board()).dishes.find((d) => d.name === name);
const zoneId = async (name: string) => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones.find((z) => z.name === name)!.id;

/** 导出的表读成「表头 + 每行文字」 */
async function exported(cookie = ctx.owner) {
  const r = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/sheet.xlsx', headers: { cookie } });
  expect(r.statusCode, r.body).toBe(200);
  const book = readXlsx(r.rawPayload);
  const ws = book.sheets.find((s) => s.name === 'SKU餐段矩阵')!;
  const line = (n: number) => {
    const row = ws.rows.get(n);
    if (!row) return [];
    return Array.from({ length: Math.max(...row.keys()) + 1 }, (_, c) => (row.get(c)?.value ?? '').trim());
  };
  const header = line(2);
  const rows = [...ws.rows.keys()].filter((n) => n > 2).map((n) => line(n));
  const notes = book.sheets.find((s) => s.name === '说明')!;
  return { header, rows, notes };
}

/** 照表头写一份表（行是 { 列名: 值 }） */
function sheetFile(header: string[], rows: Record<string, string | number>[]) {
  const buf = buildWorkbook([
    {
      name: 'SKU餐段矩阵',
      widths: header.map(() => 10),
      rows: [{ cells: header.map(() => null) }, { cells: header }, ...rows.map((r) => ({ cells: header.map((h) => r[h] ?? null) }))],
    },
  ]);
  return { fileName: '菜品SKU表.xlsx', xlsxBase64: buf.toString('base64') };
}

const preview = (file: object, cookie = ctx.owner) => api<DishSheetPreview>(ctx.app, cookie, 'POST', '/api/dining/dishes/sheet/preview', file);
const apply = (p: DishSheetPreview, key: string = randomUUID(), cookie = ctx.owner) =>
  api<DishSheetApplyResult & { replayed: boolean }>(ctx.app, cookie, 'POST', '/api/dining/dishes/sheet', {
    clientKey: key,
    fileName: p.fileName,
    rows: p.rows,
    exportedAt: p.exportedAt,
    digest: p.digest,
  });

/** 导出的一行（按表头）变成 { 列名: 值 } */
const asRecord = (header: string[], row: string[]) => Object.fromEntries(header.map((h, i) => [h, row[i] ?? '']));

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  for (const name of ['热菜档', '面点档', '水吧台']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const [name, price, slot, at] of [
    ['回锅肉', 4800, 'restaurant:餐饮', '热菜档'],
    ['拍黄瓜', 1800, 'restaurant:餐饮', '热菜档'],
    ['柠檬茶', 1600, 'water:手作饮料', '水吧台'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, category: '餐饮', slot, stationId: station[at], prices: { standard: price } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  for (const name of ['2楼零点', '餐厅包房', '其他包房']) expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name })).status).toBe(200);
  // 新菜要有 SKU 编码：商品库发号
  const { syncProductLibrary } = await import('../src/server/modules/product-library/sync');
  await syncProductLibrary(ctx.sql);
  // 只有水吧维护权限、没有「导入菜品表」的人
  await createStaff(ctx.sql, { username: 'sheetwater', displayName: '水吧主管', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('role_permissions', ${ctx.sql.json({ backoffice: { add: ['dish.water'], remove: [] } })})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  waterOnly = await login(ctx.app, 'sheetwater');
});
afterAll(async () => ctx?.close());

test('菜品 SKU 表：导出', async ({ step }) => {
  await step('一道在售的菜一行；出餐位置按分区名单，「其他包房」只有最后固定的一列（SM27）；全天四格都勾', async () => {
    const { header, rows } = await exported();
    expect(header.slice(0, 7)).toEqual(['SKU编码', '菜品名称', '分类', '早', '中', '晚', '宵夜']);
    expect(header.filter((h) => h === '其他包房')).toHaveLength(1);
    expect(header.indexOf('其他包房')).toBe(header.indexOf('档口1') - 1);
    expect(header).toContain('2楼零点');
    // 店主 2026-12-15 / 2027-01-02：售价后为规格/容量，末尾三列为水吧饮品的温度、糖度、自定义规格（docs/WATER_DRINKS.md）
    expect(header.slice(-8)).toEqual(['档口1', '档口2', '档口3', '售价(元)', '规格/容量', '温度', '糖度', '自定义规格']);
    const byName = new Map(rows.map((r) => [r[1], asRecord(header, r)]));
    expect([...byName.keys()].sort()).toEqual(['回锅肉', '拍黄瓜', '柠檬茶'].sort());
    const pork = byName.get('回锅肉')!;
    expect(pork['SKU编码']).toMatch(/^[A-Z]{2}\d+/);
    expect([pork['早'], pork['中'], pork['晚'], pork['宵夜']]).toEqual(['√', '√', '√', '√']);
    expect(pork['2楼零点']).toBe('√');
    expect(pork['档口1']).toBe('热菜档');
    expect(pork['售价(元)']).toBe('48');
    // 水吧的菜：房态点单没限分类，「其他包房」勾上
    expect(byName.get('柠檬茶')!['其他包房']).toBe('√');
    expect(byName.get('柠檬茶')!['分类']).toBe('手作饮料');
  });
  await step('导出的文件原样传回去：没有问题、菜一道不改、不调先后（切换前后一样）；名单里没菜用的分类去掉（第 4.2 节），再传一次就没有要改的', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/sheet.xlsx', headers: { cookie: ctx.owner } });
    const file = { fileName: '菜品SKU表.xlsx', xlsxBase64: r.rawPayload.toString('base64') };
    const p = await preview(file);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.changes).toEqual([]);
    expect(p.body.reordered).toBe(0);
    expect(p.body.exportedAt).toBeTruthy();
    // 默认名单里的「酒水」「糖水」「调酒」没有菜用
    expect(p.body.groups).toEqual({ restaurant: ['餐饮'], water: ['手作饮料'] });
    const a = await apply(p.body);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.changed).toBe(0);
    const again = await preview(file);
    expect(again.body.groups).toEqual({});
    expect(code(await apply(again.body))).toBe('IMPORT_NOTHING');
  });
  await step('商品库还没发编码的菜（刚建的、还没归类的）：编码空着的那一行按菜名对上，不当成新菜、不报重名', async () => {
    const { header, rows } = await exported();
    const pork = (await dishOf('回锅肉'))!;
    // 让这道菜暂时没有编码：把商品库那一行挪开（测完挪回来）
    const key = String(pork.id);
    await ctx.sql`UPDATE product_skus SET source_key = ${'moved-' + key} WHERE source_kind = 'service_item' AND source_key = ${key}`;
    try {
      const records = rows.map((r) => asRecord(header, r)).map((r) => (r['菜品名称'] === '回锅肉' ? { ...r, SKU编码: '' } : r));
      const p = await preview(sheetFile(header, records));
      expect(p.status, JSON.stringify(p.body)).toBe(200);
      expect(p.body.issues).toEqual([]);
      expect(p.body.changes).toEqual([]);
      expect(p.body.notes.some((n) => n.name === '回锅肉' && /还没发编码/.test(n.message))).toBe(true);
    } finally {
      await ctx.sql`UPDATE product_skus SET source_key = ${key} WHERE source_kind = 'service_item' AND source_key = ${'moved-' + key}`;
    }
  });
  await step('只有水吧维护权限、没有「导入菜品表」的看不到、传不了', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/sheet.xlsx', headers: { cookie: waterOnly } });
    expect(r.statusCode).toBe(403);
    expect((await preview(sheetFile(['SKU编码'], []), waterOnly)).status).toBe(403);
  });
});

test('菜品 SKU 表：上传', async ({ step }) => {
  await step('有一处问题整份不生效：逐行写出哪一行、什么问题', async () => {
    const { header, rows } = await exported();
    const recs = rows.map((r) => asRecord(header, r));
    recs[0]!['档口1'] = '';
    recs[1]!['早'] = '要';
    recs.push({ SKU编码: 'CP99999', 菜品名称: '不存在的菜', 分类: '餐饮', 中: '√', '2楼零点': '√', 档口1: '热菜档', '售价(元)': '10' });
    recs.push({ 菜品名称: '新菜一', 分类: '餐饮', 中: '√', '2楼零点': '√', 档口1: '没有这个档', '售价(元)': '10' });
    const r = await preview(sheetFile(header, recs));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const msgs = r.body.issues.map((i) => `${i.row}:${i.message}`);
    expect(msgs.some((m) => m.startsWith('3:') && m.includes('档口1 必填'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('4:') && m.includes('「早」写的是「要」'))).toBe(true);
    expect(msgs.some((m) => m.includes('CP99999') && m.includes('找不到'))).toBe(true);
    expect(msgs.some((m) => m.includes('「没有这个档」不是现在的档口'))).toBe(true);
    // 直接提交也一样拒绝，一道都不改
    const before = await dishOf('回锅肉');
    const a = await apply(r.body);
    expect(a.status).toBe(422);
    expect((await dishOf('回锅肉'))!.rev).toBe(before!.rev);
  });
  await step('确认后一次生效：改价、出餐时间、出餐位置、同时出单档口、新菜（新分类加进名单）、表里没有的停售；原样重提只办一次', async () => {
    const { header, rows } = await exported();
    const recs = rows.map((r) => asRecord(header, r)).filter((r) => r['菜品名称'] !== '拍黄瓜');
    const pork = recs.find((r) => r['菜品名称'] === '回锅肉')!;
    // 出餐位置只勾 2楼零点（测试库里原有的分区也都去掉）
    for (const h of header.slice(header.indexOf('宵夜') + 1, header.indexOf('档口1'))) pork[h] = '';
    Object.assign(pork, { 早: '', 宵夜: '', '2楼零点': '√', 档口2: '面点档（饼）', '售价(元)': '52' });
    recs.splice(1, 0, { 菜品名称: '酸辣粉', 分类: '面食', 中: '√', 晚: '√', '2楼零点': '√', 档口1: '面点档', '售价(元)': '22.5' });
    const p = await preview(sheetFile(header, recs));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.counts).toMatchObject({ new: 1, update: 1, stop: 1, resume: 0 });
    expect(p.body.outlets.sort()).toEqual(['restaurant', 'water']);
    const porkChange = p.body.changes.find((c) => c.name === '回锅肉')!;
    expect(porkChange.details.join('；')).toContain('售价 48 → 52');
    expect(porkChange.details.join('；')).toContain('出餐时间 全天 → 中、晚');

    const key = randomUUID();
    const r = await apply(p.body, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ changed: 3, replayed: false });
    const zone = await zoneId('2楼零点');
    const after = (await dishOf('回锅肉'))!;
    expect(after.prices).toEqual([{ tier: 'standard', price: 5200 }]);
    expect(after.salePeriods).toEqual(['lunch', 'dinner']);
    expect(after.zoneIds).toEqual([zone]);
    expect(after.printStations?.map((s) => [s.stationId, s.task])).toEqual([[station['面点档'], '饼']]);
    const noodle = (await dishOf('酸辣粉'))!;
    // 价目分类按出品口（SM12：餐厅「餐饮」），点单分类「面食」另存——券按价目分类认（Codex #589 P1）
    const [cat] = await ctx.sql<{ category: string; diningGroup: string }[]>`SELECT category, dining_group FROM service_items WHERE id = ${noodle.id}`;
    expect(cat).toEqual({ category: '餐饮', diningGroup: '面食' });
    expect(noodle).toMatchObject({ active: true, outlet: 'restaurant', group: '面食', stationId: station['面点档'] });
    expect(noodle.prices).toEqual([{ tier: 'standard', price: 2250 }]);
    expect((await dishOf('拍黄瓜'))!.active).toBe(false);
    expect((await dishOf('柠檬茶'))!.active).toBe(true);
    // 新分类排在表里的位置（第二行就是「面食」，排在「餐饮」之后）
    const [rules] = await ctx.sql<{ groups: string[] }[]>`SELECT value->'outletGroups'->'restaurant' AS groups FROM settings WHERE key = 'dining_rules'`;
    expect(rules!.groups.slice(0, 2)).toEqual(['餐饮', '面食']);

    // 原样重提：拿回原结果，不再办一次
    const again = await apply(p.body, key);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ uploadId: r.body.uploadId, replayed: true });
    const counted = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM dish_sheet_uploads WHERE id >= ${r.body.uploadId}`;
    expect(counted[0]!.n).toBe(1);
    // 同一个编号换了内容：拒绝
    expect(code(await apply({ ...p.body, rows: p.body.rows.slice(1) }, key))).toBe('IDEMPOTENCY_CONFLICT');
    // 一样的表再传：没有要改的
    const same = await exported();
    const p2 = await preview(
      sheetFile(
        same.header,
        same.rows.map((x) => asRecord(same.header, x)),
      ),
    );
    expect(p2.body.changes).toEqual([]);
    expect(code(await apply(p2.body))).toBe('IMPORT_NOTHING');
  });
  await step('预览以后菜在页面上又被改过：IMPORT_CHANGED，一道都不改', async () => {
    const { header, rows } = await exported();
    const recs = rows.map((r) => asRecord(header, r));
    recs.find((r) => r['菜品名称'] === '柠檬茶')!['售价(元)'] = '18';
    const p = await preview(sheetFile(header, recs));
    expect(p.body.issues).toEqual([]);
    const tea = (await dishOf('柠檬茶'))!;
    const pr = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${tea.id}/price`, {
      clientKey: randomUUID(),
      prices: { standard: 1700 },
      expected: { standard: 1600 },
      rev: tea.rev,
      reason: '别人先改了',
    });
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    expect(code(await apply(p.body))).toBe('IMPORT_CHANGED');
    expect((await dishOf('柠檬茶'))!.prices).toEqual([{ tier: 'standard', price: 1700 }]);
  });
});

describe('菜品 SKU 表：退回上一份', () => {
  it('改回上传前的样子：新加的停售、停售的重新上架、价改回去；只能退最近一次，退过的不能再退', async () => {
    const list = (await api<{ uploads: DishSheetUpload[] }>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes/sheet/uploads')).body.uploads;
    const latest = list.find((u) => u.canRollback)!;
    expect(latest).toBeDefined();
    const p = await api<DishSheetPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/rollback/preview', { uploadId: latest.id });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.counts).toMatchObject({ stop: 1, resume: 1 });
    const key = randomUUID();
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/rollback', { clientKey: key, uploadId: latest.id, digest: p.body.digest });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await dishOf('回锅肉'))!.prices).toEqual([{ tier: 'standard', price: 4800 }]);
    expect((await dishOf('回锅肉'))!.salePeriods).toEqual(['all']);
    expect((await dishOf('回锅肉'))!.printStations ?? []).toEqual([]);
    expect((await dishOf('拍黄瓜'))!.active).toBe(true);
    expect((await dishOf('酸辣粉'))!.active).toBe(false);
    const after = (await api<{ uploads: DishSheetUpload[] }>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes/sheet/uploads')).body.uploads;
    expect(after.find((u) => u.id === latest.id)!.rolledBackAt).not.toBeNull();
    expect(after.some((u) => u.canRollback)).toBe(false);
    // 退过的再退：拒绝
    const again = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/rollback/preview', { uploadId: latest.id });
    expect(code(again)).toBe('DISH_SHEET_ROLLED_BACK');
  });
});

test('菜品 SKU 表：审查补的（Codex #589）', async ({ step }) => {
  const exportedRecords = async () => {
    const { header, rows } = await exported();
    return { header, records: rows.map((r) => asRecord(header, r)) };
  };
  const applyRecords = async (header: string[], records: Record<string, string>[]) => {
    const p = await preview(sheetFile(header, records));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues, JSON.stringify(p.body.issues)).toEqual([]);
    const r = await apply(p.body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return p.body;
  };
  const porkId = async () => (await dishOf('回锅肉'))!.id;

  await step('第 3 个同时出单档口表里没有格子：原样留着；只改出餐时间也推进版本（之前打开的编辑框保存不会把旧值写回去）', async () => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '凉菜档' });
    station['凉菜档'] = r.body.stations.find((s: { name: string }) => s.name === '凉菜档').id;
    const id = await porkId();
    await ctx.sql`DELETE FROM dish_print_stations WHERE item_id = ${id}`;
    for (const [n, at, task] of [
      [0, '面点档', '饼'],
      [1, '水吧台', ''],
      [2, '凉菜档', ''],
    ] as const) {
      await ctx.sql`INSERT INTO dish_print_stations (item_id, station_id, task, sort_no) VALUES (${id}, ${station[at]!}, ${task}, ${n})`;
    }
    const { header, records } = await exportedRecords();
    const pork = records.find((x) => x['菜品名称'] === '回锅肉')!;
    expect([pork['档口2'], pork['档口3']]).toEqual(['面点档（饼）', '水吧台']);
    const same = await preview(sheetFile(header, records));
    expect(same.body.changes.filter((c) => c.name === '回锅肉')).toEqual([]);
    expect(same.body.notes.some((n) => n.name === '回锅肉' && /第 3 个同时出单档口「凉菜档」/.test(n.message))).toBe(true);
    const revOf = async () => (await ctx.sql<{ at: string }[]>`SELECT updated_at::text AS at FROM service_items WHERE id = ${id}`)[0]!.at;
    const before = await revOf();
    await applyRecords(
      header,
      records.map((x) => (x['菜品名称'] === '回锅肉' ? { ...x, 早: '' } : x)),
    );
    const kept = await ctx.sql<{ stationId: number }[]>`SELECT station_id FROM dish_print_stations WHERE item_id = ${id} ORDER BY sort_no`;
    expect(kept.map((k) => k.stationId)).toEqual([station['面点档'], station['水吧台'], station['凉菜档']]);
    expect((await revOf()) > before).toBe(true);
  });
  await step('换了分类、档口1 没变：分组默认档口不改它，实际出到的还是档口1', async () => {
    await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{groupStations}', ${ctx.sql.json({ 'restaurant:面食': station['面点档'] })}) WHERE key = 'dining_rules'`;
    try {
      const { header, records } = await exportedRecords();
      await applyRecords(
        header,
        records.map((x) => (x['菜品名称'] === '回锅肉' ? { ...x, 分类: '面食' } : x)),
      );
      const again = await exportedRecords();
      expect(again.records.find((x) => x['菜品名称'] === '回锅肉')!['档口1']).toBe('热菜档');
    } finally {
      await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{groupStations}', '{}'::jsonb) WHERE key = 'dining_rules'`;
    }
  });

  // 第 2 批（SM28）起每道菜自己存出餐位置，「只在房间里能点」存得下：照写，桌上哪都不能点（第 1 批这一行整份不生效）
  await step('只勾「其他包房」、桌上一处不勾，又没有叫「其他包房」的分区：照写，不报问题（不会变成哪都能点）', async () => {
    await ctx.sql`UPDATE dining_zones SET name = '四楼包房' WHERE name = '其他包房'`;
    try {
      const { header, records } = await exportedRecords();
      const zoneCols = header.slice(header.indexOf('宵夜') + 1, header.indexOf('档口1'));
      const rows = records.map((x) => (x['菜品名称'] === '回锅肉' ? { ...x, ...Object.fromEntries(zoneCols.map((c) => [c, ''])), 其他包房: '√' } : x));
      const p = await preview(sheetFile(header, rows));
      expect(p.body.issues).toEqual([]);
      const pork = p.body.changes.find((c) => c.name === '回锅肉')!;
      expect(pork.details.some((d) => d.startsWith('出餐位置') && d.endsWith('→ 其他包房'))).toBe(true);
    } finally {
      await ctx.sql`UPDATE dining_zones SET name = '其他包房' WHERE name = '四楼包房'`;
    }
  });
  await step('升级（918）前留下的上传备份带几档价：退回照「只留标准价」回一个售价（SM11）', async () => {
    const { header, records } = await exportedRecords();
    await applyRecords(
      header,
      records.map((x) => (x['菜品名称'] === '回锅肉' ? { ...x, '售价(元)': '50' } : x)),
    );
    expect((await dishOf('回锅肉'))!.prices).toEqual([{ tier: 'standard', price: 5000 }]);
    const latest = (await api<{ uploads: DishSheetUpload[] }>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes/sheet/uploads')).body.uploads.find((u) => u.canRollback)!;
    // 造一份 918 之前的备份：回锅肉那一行记着两档（标准 48、优选 38）
    const [row] = await ctx.sql<{ beforeRows: Record<string, unknown>[] }[]>`SELECT before_rows FROM dish_sheet_uploads WHERE id = ${latest.id}`;
    const old = row!.beforeRows.map((r) =>
      r.name === '回锅肉'
        ? {
            ...r,
            tierPrices: [
              { tier: 'standard', price: 4800 },
              { tier: 'premium', price: 3800 },
            ],
          }
        : r,
    );
    await ctx.sql`UPDATE dish_sheet_uploads SET before_rows = ${ctx.sql.json(old as never)} WHERE id = ${latest.id}`;
    const p = await api<DishSheetPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/rollback/preview', { uploadId: latest.id });
    expect(p.body.issues).toEqual([]);
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/sheet/rollback', { clientKey: randomUUID(), uploadId: latest.id, digest: p.body.digest });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await dishOf('回锅肉'))!.prices).toEqual([{ tier: 'standard', price: 4800 }]);
  });
  await step('没定价的菜怎么导出（SM47）：没有价格行的写菜品管理里显示的那个价，不写 0；还没定价的草稿写先记的 0.01，「说明」页点名；原样传回都不变', async () => {
    const make = async (name: string) => {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
        clientKey: randomUUID(),
        name,
        category: '餐饮',
        slot: 'restaurant:餐饮',
        stationId: station['热菜档'],
        prices: { standard: 3800 },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.dish.id as number;
    };
    // 老库里直接写进来的菜：只有默认价，没有价格行；菜品管理、点单、收银都按默认价算
    const bare = await make('老库卤味');
    await ctx.sql`DELETE FROM service_item_prices WHERE item_id = ${bare}`;
    // 导入成的草稿：没写价，先记 1 分（shared/dishes.ts 的 DISH_DRAFT_PRICE），又已经在售
    const draft = await make('待定价草稿菜');
    await ctx.sql`UPDATE service_item_prices SET price = 1 WHERE item_id = ${draft}`;
    await ctx.sql`UPDATE service_items SET price = 1 WHERE id = ${draft}`;
    const drafts = async () => (await ctx.sql<{ value: Record<string, string[]> }[]>`SELECT value FROM settings WHERE key = 'dish_drafts'`)[0]?.value ?? {};
    const was = await drafts();
    await ctx.sql`INSERT INTO settings (key, value) VALUES ('dish_drafts', ${ctx.sql.json({ ...was, [String(draft)]: ['价格'] })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    try {
      expect((await dishOf('老库卤味'))!.price).toBe(3800);
      const { header, rows, notes } = await exported();
      const priceOf = (name: string) => rows.map((r) => asRecord(header, r)).find((r) => r['菜品名称'] === name)!['售价(元)'];
      expect({ bare: priceOf('老库卤味'), draft: priceOf('待定价草稿菜') }).toEqual({ bare: '38', draft: '0.01' });
      const lines = [...notes.rows.values()].map((cells) => [...cells.values()].map((c) => c.value).join(' '));
      expect(lines.filter((l) => l.includes('还没定价'))).toEqual([expect.stringMatching(/待定价草稿菜 .*还没定价/)]);
      const p = await preview(
        sheetFile(
          header,
          rows.map((r) => asRecord(header, r)),
        ),
      );
      expect(p.status, JSON.stringify(p.body)).toBe(200);
      expect(p.body.issues).toEqual([]);
      expect(p.body.changes.filter((c) => ['老库卤味', '待定价草稿菜'].includes(c.name))).toEqual([]);
      expect((await drafts())[String(draft)]).toEqual(['价格']);
    } finally {
      // 后面按整张表核对的步骤不受这两道影响
      await ctx.sql`UPDATE settings SET value = ${ctx.sql.json(was)} WHERE key = 'dish_drafts'`;
      for (const name of ['老库卤味', '待定价草稿菜']) {
        const d = (await dishOf(name))!;
        const off = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${d.id}/active`, { clientKey: randomUUID(), active: false, rev: d.rev });
        expect(off.status, JSON.stringify(off.body)).toBe(200);
      }
    }
  });
});

// 店主 2026-12-16（LS18）：「上传后如果重名且并已删除的sku 我还要跳出去处理，我不想跳出去处理」——
// 表里写了「已删除的菜」的名字（或编码）：就地恢复那一道再按表改（编码照旧）；升级 763 清理掉的菜（LS17）不再占名字，同名的当新菜加；
// 和别的收银项目（不是菜）重名的预览就列成能在弹窗里改的问题，不会等到确认生效才失败。
test('菜品 SKU 表：重名的已删除菜在上传里就地处理（LS18）', async ({ step }) => {
  const { syncProductLibrary } = await import('../src/server/modules/product-library/sync');
  const skuOf = async (id: number) => (await ctx.sql<{ skuCode: string }[]>`SELECT sku_code FROM product_skus WHERE source_kind = 'service_item' AND source_key = ${String(id)}`)[0]?.skuCode;
  /** 新建一道菜、发编码、删掉；返回编号与编码 */
  const deletedDish = async (name: string) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name,
      category: '餐饮',
      slot: 'restaurant:餐饮',
      stationId: station['热菜档'],
      prices: { standard: 3000 },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await syncProductLibrary(ctx.sql);
    const d = (await dishOf(name))!;
    const del = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${d.id}/delete`, { clientKey: randomUUID(), rev: d.rev });
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    return { id: d.id, sku: (await skuOf(d.id))! };
  };
  const withRows = async (extra: Record<string, string>[]) => {
    const { header, rows } = await exported();
    return { header, records: [...rows.map((r) => asRecord(header, r)), ...extra] };
  };
  const row = (name: string, more: Record<string, string> = {}) => ({ 菜品名称: name, 分类: '餐饮', 中: '√', 晚: '√', '2楼零点': '√', 档口1: '热菜档', '售价(元)': '36', ...more });

  await step('编码空着、菜名是已删除的菜：预览不报问题，列成「重新上架」写明恢复；生效后还是那一道（编码照旧），回到菜品表、在售、价照表', async () => {
    const old = await deletedDish('葱油拌面');
    const { header, records } = await withRows([row('葱油拌面')]);
    const p = await preview(sheetFile(header, records));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    const c = p.body.changes.find((x) => x.name === '葱油拌面')!;
    expect(c).toMatchObject({ kind: 'resume', code: old.sku });
    expect(c.details.join('；')).toMatch(/恢复已删除的菜/);
    expect(p.body.counts.new).toBe(0);
    const r = await apply(p.body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = (await dishOf('葱油拌面'))!;
    expect(d).toMatchObject({ id: old.id, deleted: false, active: true });
    expect(d.prices).toEqual([{ tier: 'standard', price: 3600 }]);
    expect(d.salePeriods).toEqual(['lunch', 'dinner']);
    expect(await skuOf(old.id)).toBe(old.sku);
  });

  await step('编码写的是已删除的菜的、售价空着：一样就地恢复，售价照原来的', async () => {
    const old = await deletedDish('麻酱凉皮');
    const { header, records } = await withRows([row('麻酱凉皮', { SKU编码: old.sku, '售价(元)': '' })]);
    const p = await preview(sheetFile(header, records));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.changes.find((x) => x.name === '麻酱凉皮')).toMatchObject({ kind: 'resume', code: old.sku });
    expect(p.body.notes.some((n) => n.name === '麻酱凉皮' && /售价空着/.test(n.message))).toBe(true);
    expect((await apply(p.body)).status).toBe(200);
    const d = (await dishOf('麻酱凉皮'))!;
    expect(d).toMatchObject({ id: old.id, deleted: false, active: true });
    expect(d.prices).toEqual([{ tier: 'standard', price: 3000 }]);
  });

  await step('升级 763 清理掉的菜（LS17）不占名字：同名的、写着它编码的都当新菜加（发新编码），清理掉的那一行照旧', async () => {
    const a = await deletedDish('担担面');
    const b = await deletedDish('油泼面');
    await ctx.sql`UPDATE service_items SET dish_purged_at = now() WHERE id IN (${a.id}, ${b.id})`;
    const { header, records } = await withRows([row('担担面'), row('油泼面新做法', { SKU编码: b.sku })]);
    const p = await preview(sheetFile(header, records));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.changes.filter((x) => x.name === '担担面' || x.name === '油泼面新做法').map((x) => x.kind)).toEqual(['new', 'new']);
    expect(p.body.notes.some((n) => n.name === '油泼面新做法' && /清理掉/.test(n.message))).toBe(true);
    const r = await apply(p.body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await syncProductLibrary(ctx.sql);
    const fresh = (await dishOf('担担面'))!;
    expect(fresh.id).not.toBe(a.id);
    expect(fresh).toMatchObject({ deleted: false, active: true });
    expect(await skuOf(fresh.id)).not.toBe(a.sku);
    const [kept] = await ctx.sql<{ purged: boolean; name: string }[]>`SELECT dish_purged_at IS NOT NULL AS purged, name FROM service_items WHERE id = ${a.id}`;
    expect(kept).toEqual({ purged: true, name: '担担面' });
    // 菜品管理里新建同名的也不再拦
    const again = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: '油泼面',
      category: '餐饮',
      slot: 'restaurant:餐饮',
      stationId: station['热菜档'],
      prices: { standard: 2000 },
    });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
  });

  await step('和别的收银项目（不是菜）重名：预览就列成能在弹窗里改名的问题，不等确认生效才失败', async () => {
    await ctx.sql`INSERT INTO service_items (name, category, price, active) VALUES ('足浴套餐', '足疗', 12800, true)`;
    const { header, records } = await withRows([row('足浴套餐')]);
    const p = await preview(sheetFile(header, records));
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([expect.objectContaining({ name: '足浴套餐', field: 'name', message: expect.stringMatching(/别的收银项目/) })]);
  });
});

// #698（#694 留下的）：表里给现有的菜改名，原来不核对就写进去，会和别的菜、已删除的菜、别的收银项目同名；
// 菜品管理里改名是拦的（DISH_NAME_TAKEN）。现在预览就列成能在弹窗里改名的问题；两道互换名字、只改大小写照常
test('菜品 SKU 表：表里给现有的菜改名也不能和价目里别的同名（#698）', async ({ step }) => {
  const { syncProductLibrary } = await import('../src/server/modules/product-library/sync');
  const make = async (name: string) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name,
      category: '餐饮',
      slot: 'restaurant:餐饮',
      stationId: station['热菜档'],
      prices: { standard: 2600 },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return (await dishOf(name))!;
  };
  for (const name of ['红烧茄子', '干煸豆角', 'cola 冰饮']) await make(name);
  // 已删除的一道、下架的一道（下架的不在导出的表里）、一样不是菜的收银项目
  const gone = await make('鱼香茄子');
  expect((await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${gone.id}/delete`, { clientKey: randomUUID(), rev: gone.rev })).status).toBe(200);
  const off = await make('地三鲜');
  expect((await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${off.id}/active`, { clientKey: randomUUID(), active: false, rev: off.rev })).status).toBe(200);
  await ctx.sql`INSERT INTO service_items (name, category, price, active) VALUES ('肩颈放松', '大堂按摩', 9800, true)`;
  await syncProductLibrary(ctx.sql);
  /** 导出的表，把叫 from 的那一行改名成 to（编码照旧，就是给那一道改名） */
  const renamed = async (pairs: [string, string][]) => {
    const { header, rows } = await exported();
    const records = rows.map((r) => asRecord(header, r));
    // 先都找到再改，互换名字时不会把刚改过的那一行又找回来
    const hits = pairs.map(([from, to]) => [records.find((x) => x['菜品名称'] === from)!, from, to] as const);
    for (const [r, from, to] of hits) {
      expect(r['SKU编码'], from).toBeTruthy();
      r['菜品名称'] = to;
    }
    return preview(sheetFile(header, records));
  };

  await step('改成已删除的菜、下架了不在表里的菜、别的收银项目的名字：预览就报（能在弹窗里改名），不生效、不出同名', async () => {
    for (const [to, why] of [
      ['鱼香茄子', /已删除的菜里有一道同名的/],
      ['地三鲜', /已经有一道「地三鲜」（下架了，不在表里）/],
      ['肩颈放松', /别的收银项目/],
    ] as const) {
      const p = await renamed([['红烧茄子', to]]);
      expect(p.status, JSON.stringify(p.body)).toBe(200);
      expect(p.body.issues, to).toEqual([expect.objectContaining({ name: to, field: 'name', message: expect.stringMatching(/^「红烧茄子」改名成/) })]);
      expect(p.body.issues[0]!.message, to).toMatch(why);
      expect((await apply(p.body)).status, to).not.toBe(200);
    }
    const [same] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM service_items WHERE name IN ('鱼香茄子', '地三鲜', '肩颈放松', '红烧茄子')`;
    expect(same!.n).toBe(4);
    expect(await dishOf('红烧茄子')).toBeTruthy();
  });

  await step('两道互换名字、只改大小写：不算撞，照常生效', async () => {
    const eggplant = (await dishOf('红烧茄子'))!.id;
    const beans = (await dishOf('干煸豆角'))!.id;
    const p = await renamed([
      ['红烧茄子', '干煸豆角'],
      ['干煸豆角', '红烧茄子'],
      ['cola 冰饮', 'Cola 冰饮'],
    ]);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    const r = await apply(p.body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await dishOf('干煸豆角'))!.id).toBe(eggplant);
    expect((await dishOf('红烧茄子'))!.id).toBe(beans);
    expect(await dishOf('Cola 冰饮')).toBeTruthy();
  });
});

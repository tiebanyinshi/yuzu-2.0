// 菜品按菜限制能点的分区、菜品导入换成门店的《菜品和奶茶导入模板》（店主 2026-12-11，dish-zones.ts、dishes-import.ts）：
//   · 菜品编辑带「能点的分区」：存了以后菜品表上带出来；分区要是这家店的；不带的不改；
//   · 桌台点单：限了分区的菜在别的分区的桌上整笔拒绝、写明只在哪能点；在那几个分区照常；只刷手牌的单不看分区；
//   · 有菜限在上面的分区不能删，去掉限制以后能删；
//   · 下载模板：门店那份表原样（一张「菜品」表、30 列，前 5 列深红、后面深灰的表头，列宽照原表）；
//   · 门店模板导入：分类对到点单页的小类（出品口跟着走）、价格是标准价、出品档口空着的新菜用小类的默认档口、
//     关联消费分区用「//」隔开写成按菜限制（「所有分区」去掉）；规格等系统没有的列不导入、预览上列出来；
//   · 门店模板不用填完（同一天店主要的）：认不出的行跳过、别的照导，缺小类、价格、出品档口的新菜成草稿（先下架，补齐以前不能上架），
//     没有的小类、分区导入时建（没写明哪一处的小类按名字猜、预览上能改）；
//   · 「导出全部」多一列「关联消费分区」，导回来认得；
//   · 「售卖餐段」（同一天店主要的，两种表都认，门店模板接在最后一列）：新菜按写的餐段卖、已有的改得了、「无」不按餐段卖、写错的逐行报。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { slotKey, type DiningZonesAdmin } from '../src/shared/dining';
import { DISH_STORE_TEMPLATE_HEADERS, DISH_STORE_TEMPLATE_WIDTHS, type DishImportPreview, type DishRow, type DishesBoard } from '../src/shared/dishes';
import { readSheet } from '../src/server/lib/sheet-read';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { unzip } from '../src/server/lib/xlsx-read';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;
const item: Record<string, number> = {};
const table: Record<string, number> = {};
const station: Record<string, number> = {};

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const message = (r: { body: unknown }) => (r.body as { error?: { message: string } }).error?.message ?? '';
const zones = async () => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones;
const zoneId = async (name: string) => (await zones()).find((z) => z.name === name)!.id;
const board = async () => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body;
const dishOf = async (name: string) => (await board()).dishes.find((d) => d.name === name)!;
const updateDish = (d: DishRow, patch: Record<string, unknown>) =>
  api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${d.id}`, {
    clientKey: randomUUID(),
    rev: d.rev,
    name: d.name,
    category: d.category,
    slot: slotKey(d),
    stationId: d.stationId,
    imageId: d.imageId,
    methods: d.methods,
    addons: [],
    combo: [],
    ...patch,
  });
const open = async (tableId: number) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.id as number;
};
const tableOrder = (sessionId: number, lines: { itemId: number; quantity: number }[], expectedTotal: number) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal });
const enter = async () => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `M${String(tagNo).padStart(3, '0')}`, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0].id as number;
};

/** 门店模板的一行：按列名（去掉「*」与括号说明的）给值，没给的空着 */
const KEYS = ['菜品名称', '分类', '规格', '价格', '关联消费分区'] as const;
const storeRow = (cells: Partial<Record<string, string | number>>) =>
  DISH_STORE_TEMPLATE_HEADERS.map((h, i) => {
    const key = i < KEYS.length ? KEYS[i]! : h;
    return cells[key] ?? null;
  });
const storeFile = (rows: (string | number | null)[][]) =>
  buildWorkbook([{ name: '菜品', widths: [...DISH_STORE_TEMPLATE_WIDTHS], rows: [{ cells: [...DISH_STORE_TEMPLATE_HEADERS] }, ...rows.map((cells) => ({ cells }))] }]).toString('base64');
const preview = async (xlsxBase64: string) => {
  const r = await api<DishImportPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/import/preview', { fileName: '菜品和奶茶.xlsx', xlsxBase64 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const apply = (xlsxBase64: string, planHash: string, extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/import', { clientKey: randomUUID(), fileName: '菜品和奶茶.xlsx', xlsxBase64, planHash, ...extra });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  for (const name of ['中厨', '水吧', '果吧档']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const [name, price, slot, at] of [
    ['小炒肉', 5800, 'restaurant:餐饮', '中厨'],
    ['杨枝甘露', 3800, 'water:手作饮料', '水吧'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, category: '餐饮', slot, stationId: station[at], prices: { standard: price } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    item[name] = r.body.dish.id;
  }
  for (const [name, area] of [
    ['D1', '大厅'],
    ['B1', '包房'],
    ['B2', '包房'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: '露台' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 10, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx?.close());

describe('菜品编辑：能点的分区', () => {
  it('选了分区存下来、菜品表上带出来；分区要是这家店的；不带的不改；空数组去掉限制', async () => {
    const boardNow = await board();
    expect(boardNow.zones!.map((z) => z.name)).toEqual(expect.arrayContaining(['大厅', '包房', '露台']));
    expect((await dishOf('杨枝甘露')).zoneIds).toEqual([]);

    const bad = await updateDish(await dishOf('杨枝甘露'), { zoneIds: [999_999] });
    expect(bad.status).toBe(422);
    expect(code(bad)).toBe('DISH_ZONE_UNKNOWN');

    const ok = await updateDish(await dishOf('杨枝甘露'), { zoneIds: [await zoneId('包房')] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await dishOf('杨枝甘露')).zoneIds).toEqual([await zoneId('包房')]);
    const [audit] = await ctx.sql<{ detail: { summary?: string; changes?: unknown } }[]>`
      SELECT detail FROM audit_logs WHERE target_type = 'item' AND target_id = ${item['杨枝甘露']!} ORDER BY id DESC LIMIT 1`;
    expect(JSON.stringify(audit!.detail)).toContain('能点的分区');

    // 不带 zoneIds 的保存（旧页面）不动限制
    const keep = await updateDish(await dishOf('杨枝甘露'), { name: '杨枝甘露' });
    expect(keep.status, JSON.stringify(keep.body)).toBe(200);
    expect((await dishOf('杨枝甘露')).zoneIds).toEqual([await zoneId('包房')]);
  });
});

describe('桌台点单按菜限定的分区核对', () => {
  it('别的分区的桌整笔拒绝、写明只在哪能点；限定的分区照常；只刷手牌的单不看分区', async () => {
    const hall = await open(table.D1!);
    const no = await tableOrder(
      hall,
      [
        { itemId: item['小炒肉']!, quantity: 1 },
        { itemId: item['杨枝甘露']!, quantity: 1 },
      ],
      9600,
    );
    expect(no.status).toBe(422);
    expect(code(no)).toBe('DISH_NOT_IN_ZONE');
    expect(message(no)).toContain('「杨枝甘露」在「大厅」不能点');
    expect(message(no)).toContain('只在「包房」能点');
    const fine = await tableOrder(hall, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800);
    expect(fine.status, JSON.stringify(fine.body)).toBe(200);

    const room = await open(table.B1!);
    const ok = await tableOrder(room, [{ itemId: item['杨枝甘露']!, quantity: 1 }], 3800);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);

    const visitId = await enter();
    const wrist = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines: [{ itemId: item['杨枝甘露']!, quantity: 1 }], expectedTotal: 3800 });
    expect(wrist.status, JSON.stringify(wrist.body)).toBe(200);
  });
});

describe('删分区', () => {
  it('有菜限在上面的不能删；去掉限制以后能删', async () => {
    const terrace = await zoneId('露台');
    expect((await updateDish(await dishOf('小炒肉'), { zoneIds: [terrace, await zoneId('大厅')] })).status).toBe(200);
    const no = await api(ctx.app, ctx.owner, 'POST', `/api/admin/dining/zones/${terrace}/delete`, {});
    expect(no.status).toBe(409);
    expect(code(no)).toBe('ZONE_HAS_DISHES');
    expect(message(no)).toContain('「小炒肉」');

    expect((await updateDish(await dishOf('小炒肉'), { zoneIds: [await zoneId('大厅')] })).status).toBe(200);
    const yes = await api(ctx.app, ctx.owner, 'POST', `/api/admin/dining/zones/${terrace}/delete`, {});
    expect(yes.status, JSON.stringify(yes.body)).toBe(200);
    expect((await dishOf('小炒肉')).zoneIds).toEqual([await zoneId('大厅')]);
    expect((await updateDish(await dishOf('小炒肉'), { zoneIds: [] })).status).toBe(200);
    expect((await dishOf('小炒肉')).zoneIds).toEqual([]);
  });
});

describe('下载模板', () => {
  it('门店那份表原样：一张「菜品」表、门店的 30 列表头再接「售卖餐段」「SKU 编码」两列，前 5 列深红、后面深灰，列宽照原表；店员下载不了', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/import/template', headers: { cookie: ctx.owner } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(decodeURIComponent(String(r.headers['content-disposition']))).toContain('菜品和奶茶导入模板.xlsx');
    const sheet = readSheet({ xlsxBase64: r.rawPayload.toString('base64') });
    expect(sheet.header).toEqual([...DISH_STORE_TEMPLATE_HEADERS]);
    expect(sheet.header).toHaveLength(32);
    expect(sheet.header.slice(29)).toEqual(['菜品描述', '售卖餐段', 'SKU 编码']);
    expect(sheet.rows).toEqual([]);
    const files = unzip(r.rawPayload);
    expect(files.get('xl/workbook.xml')!.toString()).toContain('name="菜品"');
    const xml = files.get('xl/worksheets/sheet1.xml')!.toString();
    expect(xml).toContain('<row r="1" ht="18.5" customHeight="1">');
    expect(xml).toContain('<c r="E1" s="6"');
    expect(xml).toContain('<c r="F1" s="7"');
    expect(xml).toContain('<c r="AD1" s="7"');
    expect(xml).toContain('<c r="AE1" s="7"');
    expect(xml).toContain('<c r="AF1" s="7"');
    expect(xml).toContain('<col min="5" max="5" width="50.6333333333333" customWidth="1"/>');
    const styles = files.get('xl/styles.xml')!.toString();
    expect(styles).toContain('FFB02418');
    expect(styles).toContain('FF404040');
    expect(styles).toContain('<name val="宋体"/>');

    const clerk = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/import/template', headers: { cookie: ctx.clerk } });
    expect(clerk.statusCode).toBe(403);
  });
});

describe('门店模板导入', () => {
  // 店主 2026-12-11「不用完全填完才能导入，识别到多少可以预览，然后成草稿直接导入」：原来这里是「逐行报问题、整份不写」，
  // 门店模板改成有问题的行跳过、缺东西的新菜成草稿、没有的小类与分区导入时建（原来的表照旧整份不写，见 dishes-import.test.ts）
  it('不用填完：认不出的行跳过，缺小类、价格、出品档口的新菜成草稿，没有的小类、分区列成要建的；预览什么都不写', async () => {
    const before = (await board()).dishes.length;
    const file = storeFile([
      storeRow({ 菜品名称: '芒果冰沙', 分类: '甜品', 价格: 28 }),
      storeRow({ 菜品名称: '椰子冻', 分类: '糖水', 价格: 18, 关联消费分区: '包房//天台', 出品档口: '水吧' }),
      storeRow({ 菜品名称: '双皮奶', 分类: '糖水', 价格: 16, 出品档口: '水吧' }),
      storeRow({ 菜品名称: '双皮奶', 分类: '糖水', 价格: 16, 出品档口: '水吧' }),
      storeRow({ 菜品名称: '烧仙草', 价格: 16, 出品档口: '水吧' }),
      storeRow({ 菜品名称: '鸳鸯奶茶', 分类: '手作饮料', 价格: 16 }),
      storeRow({ 菜品名称: '鲜榨橙汁', 分类: '水吧', 价格: 22, 出品档口: '水吧' }),
      storeRow({ 菜品名称: '柠檬茶', 分类: '鲜泡茶' }),
      storeRow({ 菜品名称: '酸梅汤', 分类: '糖水', 价格: 'abc', 出品档口: '水吧' }),
      storeRow({ 菜品名称: '冻柠茶', 分类: '手作饮料', 价格: 15, 出品档口: '水吧', 售卖状态: '卖着' }),
      storeRow({ 菜品名称: '小炒肉', 售卖餐段: '下午茶' }),
      storeRow({ 菜品名称: '黑椒牛柳', 分类: '餐厅·招牌黑椒牛肉系列菜', 价格: 68, 出品档口: '中厨' }),
    ]);
    const p = await preview(file);
    expect(p).toMatchObject({ lenient: true, rowCount: 12, createCount: 10, updateCount: 0, draftCount: 7, newZones: ['天台'] });
    expect(p.issues.map((i) => `${i.row}:${i.message}`)).toEqual(['5:与第 4 行重名（同一道菜分规格卖的，「规格」每行都写上、不要写重）', expect.stringMatching(/^12:售卖餐段「下午茶」不认识/)]);
    expect(p.newGroups).toEqual([
      { name: '甜品', outlet: 'restaurant', fixed: false, rows: 1 },
      { name: '鲜泡茶', outlet: 'water', fixed: false, rows: 1 },
      { name: '招牌黑椒牛肉系列菜', outlet: 'restaurant', fixed: true, rows: 1, error: '小类最多 8 个字' },
    ]);
    const byName = Object.fromEntries(p.changes.map((c) => [c.name, { fields: c.fields.join('；'), draft: c.draft, notes: c.notes }]));
    expect(byName['芒果冰沙']).toEqual({ fields: '餐厅 · 甜品 · 中厨 · ¥28.00 · 下架', draft: ['出品档口'], notes: ['出品档口没写，「餐厅 · 甜品」也没设默认档口'] });
    expect(byName['椰子冻']).toEqual({ fields: '水吧 · 糖水 · 水吧 · ¥18.00 · 只在包房、天台能点', draft: undefined, notes: undefined });
    expect(byName['双皮奶']!.draft).toBeUndefined();
    expect(byName['烧仙草']).toEqual({ fields: '餐厅 · 餐饮 · 水吧 · ¥16.00 · 下架', draft: ['小类'], notes: ['分类没写'] });
    expect(byName['鸳鸯奶茶']).toMatchObject({ fields: '水吧 · 手作饮料 · 中厨 · ¥16.00 · 下架', draft: ['出品档口'] });
    expect(byName['鲜榨橙汁']).toEqual({ fields: '水吧 · 手作饮料 · 水吧 · ¥22.00 · 下架', draft: ['小类'], notes: ['分类写水吧的小类（手作饮料、糖水、调酒），不写「水吧」'] });
    expect(byName['柠檬茶']).toMatchObject({ fields: '水吧 · 鲜泡茶 · 中厨 · 未定价 · 下架', draft: ['价格', '出品档口'] });
    expect(byName['酸梅汤']).toEqual({ fields: '水吧 · 糖水 · 水吧 · 未定价 · 下架', draft: ['价格'], notes: ['价格「abc」不是有效的金额（写元，最多两位小数）'] });
    expect(byName['冻柠茶']).toEqual({ fields: '水吧 · 手作饮料 · 水吧 · ¥15.00', draft: undefined, notes: ['售卖状态「卖着」不认识（写在售或停售），没用上'] });
    expect(byName['黑椒牛柳']).toEqual({ fields: '餐厅 · 餐饮 · 中厨 · ¥68.00 · 下架', draft: ['小类'], notes: ['新小类「招牌黑椒牛肉系列菜」建不了：小类最多 8 个字'] });

    // 预览上把「甜品」放到水吧：重新预览按选的算
    const moved = await api<DishImportPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/import/preview', { fileName: '菜品和奶茶.xlsx', xlsxBase64: file, groupOutlets: { 甜品: 'water' } });
    expect(moved.body.newGroups![0]).toEqual({ name: '甜品', outlet: 'water', fixed: false, rows: 1 });
    expect(moved.body.changes.find((c) => c.name === '芒果冰沙')!.fields[0]).toMatch(/^水吧 · 甜品 · /);
    expect(moved.body.planHash).not.toBe(p.planHash);

    // 预览什么都不写：菜、小类、分区都没变
    expect((await board()).dishes.length).toBe(before);
    expect((await zones()).map((z) => z.name)).not.toContain('天台');
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.rules;
    expect(rules.outletGroups.restaurant).not.toContain('甜品');
  });

  it('新建与修改：小类定出品口、价格是标准价、默认档口、分区限制；规格等没导入的列列出来；导入两次第二次没有要改的', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/group-stations', { groupStations: { 'water:手作饮料': station['水吧'] } })).status).toBe(200);
    const file = storeFile([
      storeRow({ 菜品名称: '鸳鸯奶茶', 分类: '手作饮料', 规格: '大杯', 价格: 16, 关联消费分区: '包房 // 大厅', 会员价: 14, 售卖状态: '在售' }),
      storeRow({ 菜品名称: '鲜切果盘', 分类: '果吧', 价格: '38.5', 出品档口: '果吧档', 售卖状态: '停售' }),
      storeRow({ 菜品名称: '小炒肉', 分类: '餐饮', 价格: 58, 关联消费分区: '大厅' }),
      storeRow({ 菜品名称: '杨枝甘露', 价格: 38, 关联消费分区: '所有分区' }),
    ]);
    const p = await preview(file);
    expect(p.issues).toEqual([]);
    expect(p).toMatchObject({ rowCount: 4, createCount: 2, updateCount: 2, unchangedCount: 0, priceChangeCount: 0 });
    expect(p.ignoredColumns).toEqual(['规格', '会员价']);
    const byName = Object.fromEntries(p.changes.map((c) => [c.name, c.fields.join('；')]));
    expect(byName['鸳鸯奶茶']).toBe('水吧 · 手作饮料 · 水吧 · ¥16.00 · 只在大厅、包房能点');
    expect(byName['鲜切果盘']).toBe('果吧 · 果吧档 · ¥38.50 · 下架');
    expect(byName['小炒肉']).toBe('能点的分区 所有分区 → 大厅');
    expect(byName['杨枝甘露']).toBe('能点的分区 包房 → 所有分区');

    const a = await apply(file, p.planHash);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body).toMatchObject({ created: 2, updated: 2 });
    const milkTea = await dishOf('鸳鸯奶茶');
    expect(milkTea).toMatchObject({ outlet: 'water', group: '手作饮料', category: '手作饮料', stationId: station['水吧'], price: 1600, active: true });
    expect(milkTea.zoneIds).toEqual([await zoneId('大厅'), await zoneId('包房')]);
    expect(await dishOf('鲜切果盘')).toMatchObject({ outlet: 'fruit', group: '', category: '果吧', stationId: station['果吧档'], price: 3850, active: false, zoneIds: [] });
    expect((await dishOf('小炒肉')).zoneIds).toEqual([await zoneId('大厅')]);
    expect((await dishOf('杨枝甘露')).zoneIds).toEqual([]);

    const again = await preview(file);
    expect(again).toMatchObject({ createCount: 0, updateCount: 0, unchangedCount: 4, issues: [] });
  });

  it('「导出全部」多一列「关联消费分区」（几个用 // 隔开），改了导回来认得', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/export.xlsx', headers: { cookie: ctx.owner } });
    const sheet = readSheet({ xlsxBase64: res.rawPayload.toString('base64') });
    const col = sheet.header.indexOf('关联消费分区');
    expect(col).toBeGreaterThan(0);
    const nameCol = sheet.header.indexOf('名称');
    const milk = sheet.rows.find((r) => r.cells[nameCol] === '鸳鸯奶茶')!;
    expect(milk.cells[col]).toBe('大厅//包房');

    const head = ['名称', '关联消费分区'];
    const csv = [head, ['鸳鸯奶茶', '包房'], ['小炒肉', '所有分区']].map((r) => r.join(',')).join('\r\n');
    const p = await api<DishImportPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/import/preview', { fileName: '菜品.csv', csv });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.issues).toEqual([]);
    expect(p.body.changes.map((c) => `${c.name}：${c.fields.join('；')}`)).toEqual(['鸳鸯奶茶：能点的分区 大厅、包房 → 包房', '小炒肉：能点的分区 大厅 → 所有分区']);
    const a = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/import', { clientKey: randomUUID(), fileName: '菜品.csv', csv, planHash: p.body.planHash });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect((await dishOf('鸳鸯奶茶')).zoneIds).toEqual([await zoneId('包房')]);
    expect((await dishOf('小炒肉')).zoneIds).toEqual([]);
  });

  it('售卖餐段：新菜按写的餐段卖、已有的改得了、「无」不按餐段卖、写错的逐行报；导出带出来，原样导回来没有要改的', async () => {
    const wrong = await preview(storeFile([storeRow({ 菜品名称: '生滚牛肉粥', 分类: '餐饮', 价格: 38, 出品档口: '中厨', 售卖餐段: '早餐' }), storeRow({ 菜品名称: '鸳鸯奶茶', 售卖餐段: '下午茶' })]));
    expect(wrong.issues.map((i) => `${i.row}:${i.message}`)).toEqual([expect.stringMatching(/^3:售卖餐段「下午茶」不认识（写全天，或早餐、午餐、晚餐、夜宵/)]);

    const file = storeFile([
      storeRow({ 菜品名称: '生滚牛肉粥', 分类: '餐饮', 价格: 38, 出品档口: '中厨', 售卖餐段: '早餐' }),
      storeRow({ 菜品名称: '红烧肥肠面', 分类: '餐饮', 价格: 38, 出品档口: '中厨', 售卖餐段: '晚餐/早餐、午餐' }),
      storeRow({ 菜品名称: '小炒肉', 售卖餐段: '全天' }),
      storeRow({ 菜品名称: '鸳鸯奶茶' }),
    ]);
    const p = await preview(file);
    expect(p.issues).toEqual([]);
    expect(p).toMatchObject({ createCount: 2, updateCount: 1, unchangedCount: 1 });
    const byName = Object.fromEntries(p.changes.map((c) => [c.name, c.fields.join('；')]));
    expect(byName['生滚牛肉粥']).toBe('餐厅 · 餐饮 · 中厨 · ¥38.00 · 售卖餐段 早餐');
    expect(byName['红烧肥肠面']).toBe('餐厅 · 餐饮 · 中厨 · ¥38.00 · 售卖餐段 早餐、午餐、晚餐');
    expect(byName['小炒肉']).toBe('售卖餐段 不按餐段（看售卖时段） → 全天');
    const a = await apply(file, p.planHash);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect((await dishOf('生滚牛肉粥')).salePeriods).toEqual(['breakfast']);
    expect((await dishOf('红烧肥肠面')).salePeriods).toEqual(['breakfast', 'lunch', 'dinner']);
    expect((await dishOf('小炒肉')).salePeriods).toEqual(['all']);
    expect((await dishOf('鸳鸯奶茶')).salePeriods).toBeNull();
    expect((await preview(file)).changes).toEqual([]);

    const res = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/export.xlsx', headers: { cookie: ctx.owner } });
    const sheet = readSheet({ xlsxBase64: res.rawPayload.toString('base64') });
    const col = sheet.header.indexOf('售卖餐段');
    const nameCol = sheet.header.indexOf('名称');
    const periodsOf = (name: string) => sheet.rows.find((r) => r.cells[nameCol] === name)!.cells[col];
    expect([periodsOf('红烧肥肠面'), periodsOf('小炒肉'), periodsOf('鸳鸯奶茶')]).toEqual(['早餐、午餐、晚餐', '全天', '']);
    const back = await api<DishImportPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/import/preview', { fileName: '菜品.xlsx', xlsxBase64: res.rawPayload.toString('base64') });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({ issues: [], createCount: 0, updateCount: 0 });

    const clear = storeFile([storeRow({ 菜品名称: '小炒肉', 售卖餐段: '无' })]);
    const c = await preview(clear);
    expect(c.changes.map((x) => x.fields.join('；'))).toEqual(['售卖餐段 全天 → 不按餐段（看售卖时段）']);
    expect((await apply(clear, c.planHash)).status).toBe(200);
    expect((await dishOf('小炒肉')).salePeriods).toBeNull();
  });
});

describe('门店模板导入成草稿', () => {
  const activate = (d: DishRow) => api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${d.id}/active`, { clientKey: randomUUID(), active: true, rev: d.rev });

  it('生效：建小类、分区，跳过的行不写，草稿先下架、标缺什么；草稿不能上架（单道、批量、后台价目）；补齐以后能上架', async () => {
    const file = storeFile([
      storeRow({ 菜品名称: '芒果冰沙', 分类: '甜品', 价格: 28 }),
      storeRow({ 菜品名称: '椰子冻', 分类: '糖水', 价格: 18, 关联消费分区: '包房//天台', 出品档口: '水吧' }),
      storeRow({ 菜品名称: '柠檬茶', 分类: '鲜泡茶' }),
      storeRow({ 菜品名称: '椰子冻', 分类: '糖水', 价格: 18 }),
      storeRow({ 菜品名称: '冻柠茶', 分类: '手作饮料', 价格: 15 }),
    ]);
    const groupOutlets = { 甜品: 'water' };
    const p = (await api<DishImportPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/import/preview', { fileName: '菜品和奶茶.xlsx', xlsxBase64: file, groupOutlets })).body;
    expect(p).toMatchObject({ createCount: 4, draftCount: 2, newZones: ['天台'] });
    expect(p.issues.map((i) => i.row)).toEqual([5]);
    // 生效时新小类放哪与预览时不一样：摘要对不上，请重新预览
    const stale = await apply(file, p.planHash);
    expect(stale.status).toBe(409);
    expect(code(stale)).toBe('IMPORT_CHANGED');

    const a = await apply(file, p.planHash, { groupOutlets });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body).toMatchObject({ created: 4, updated: 0, drafts: 2, skipped: 1 });
    expect(await dishOf('芒果冰沙')).toMatchObject({ outlet: 'water', group: '甜品', category: '甜品', stationId: station['中厨'], price: 2800, active: false, draft: ['出品档口'] });
    expect(await dishOf('柠檬茶')).toMatchObject({ outlet: 'water', group: '鲜泡茶', price: 1, active: false, draft: ['价格', '出品档口'] });
    expect(await dishOf('椰子冻')).toMatchObject({ active: true, zoneIds: [await zoneId('包房'), await zoneId('天台')] });
    const lemon = await dishOf('冻柠茶');
    expect(lemon).toMatchObject({ active: true, stationId: station['水吧'] });
    expect(lemon.draft).toBeUndefined();
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.rules;
    expect(rules.outletGroups.water).toEqual(['手作饮料', '糖水', '调酒', '甜品', '鲜泡茶']);
    expect(rules.groupStations).toEqual({ 'water:手作饮料': station['水吧'] });
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'dishes_imported' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toBe('导入菜品（菜品和奶茶.xlsx）：新建 4 道、修改 0 道；其中草稿 2 道（先下架）；跳过 1 行；新建小类 水吧·甜品、水吧·鲜泡茶；新加分区 天台');

    // 草稿不能上架：单道、批量、后台价目
    const one = await activate(await dishOf('芒果冰沙'));
    expect(one.status).toBe(422);
    expect(code(one)).toBe('DISH_DRAFT');
    expect(message(one)).toBe('「芒果冰沙」是导入的草稿 · 缺出品档口，补齐以前不能上架：出品档口在「编辑」里补好、保存');
    const both = [await dishOf('芒果冰沙'), await dishOf('柠檬茶')];
    const bulk = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/active-bulk', { clientKey: randomUUID(), ids: both.map((d) => d.id), revs: both.map((d) => d.rev), active: true });
    expect(code(bulk)).toBe('DISH_DRAFT');
    const catalog = await api(ctx.app, ctx.owner, 'PUT', `/api/items/${both[1]!.id}`, { name: '柠檬茶', category: '鲜泡茶', price: 1200 });
    expect(code(catalog)).toBe('DISH_DRAFT');
    expect(message(catalog)).toContain('缺出品档口');
    expect((await dishOf('柠檬茶')).price).toBe(1);

    // 给「水吧 · 甜品」设了默认档口：芒果冰沙不再缺出品档口，能上架
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/group-stations', { groupStations: { 'water:手作饮料': station['水吧'], 'water:甜品': station['水吧'] } })).status).toBe(200);
    expect((await dishOf('芒果冰沙')).draft).toBeUndefined();
    expect((await activate(await dishOf('芒果冰沙'))).status).toBe(200);

    // 柠檬茶在编辑里保存过：小类、出品档口算补齐，还缺价格
    expect((await updateDish(await dishOf('柠檬茶'), { stationId: station['水吧'] })).status).toBe(200);
    expect((await dishOf('柠檬茶')).draft).toEqual(['价格']);
    expect(message(await activate(await dishOf('柠檬茶')))).toContain('价格在菜品表里点「改价」');

    // 再导一次写上价格、在售：改了价、上了架，不再是草稿
    const fill = storeFile([storeRow({ 菜品名称: '柠檬茶', 价格: 12, 售卖状态: '在售' })]);
    const f = await preview(fill);
    expect(f.changes.map((c) => c.fields.join('；'))).toEqual(['标准 ¥0.01 → ¥12.00；下架 → 上架']);
    expect((await apply(fill, f.planHash, { reason: '定价' })).status).toBe(200);
    const done = await dishOf('柠檬茶');
    expect(done).toMatchObject({ price: 1200, active: true });
    expect(done.draft).toBeUndefined();
  });

  it('还缺东西的草稿：导入写「在售」不上架、预览上写明；原来的表照旧整份被拒绝', async () => {
    const file = storeFile([storeRow({ 菜品名称: '酸梅汤', 分类: '糖水', 出品档口: '水吧' })]);
    const p = await preview(file);
    expect((await apply(file, p.planHash)).status).toBe(200);
    expect((await dishOf('酸梅汤')).draft).toEqual(['价格']);

    const again = storeFile([storeRow({ 菜品名称: '酸梅汤', 出品档口: '中厨', 售卖状态: '在售' })]);
    const q = await preview(again);
    expect(q.issues).toEqual([]);
    expect(q.changes).toEqual([{ row: 2, name: '酸梅汤', action: 'update', fields: ['档口 水吧 → 中厨'], notes: ['还是草稿（缺价格），先不上架'] }]);

    const csv = ['名称,状态', '酸梅汤,上架'].join('\r\n');
    const old = await api<DishImportPreview>(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/import/preview', { fileName: '菜品.csv', csv });
    expect(old.body.lenient).toBeUndefined();
    expect(old.body.issues.map((i) => i.message)).toEqual([expect.stringContaining('是导入的草稿 · 缺价格')]);
  });
});

describe('门店模板导入：同名几道、价目表管价、按规格并成一道（店主 2026-12-12）', () => {
  it('同名的几道一起改；价目表管价的价格那一格不用、别的照改；同名不同规格的几行并成一道，点单时必选规格、贵的加差价', async () => {
    // 全品类价目表按餐段各建一道同名的菜：这里建两道再把第二道改成同名（价目表落库就是这样）
    const made: number[] = [];
    for (const [name, price] of [
      ['拼饭甲', 3000],
      ['拼饭乙', 3000],
      ['对接烧鹅', 6800],
    ] as const) {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
        clientKey: randomUUID(),
        name,
        category: '餐饮',
        slot: 'restaurant:餐饮',
        stationId: station['中厨'],
        prices: { standard: price },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      made.push(r.body.dish.id);
    }
    await ctx.sql`UPDATE service_items SET name = '双拼饭' WHERE id IN ${ctx.sql([made[0]!, made[1]!])}`;
    await ctx.sql`INSERT INTO price_catalog_links (entry_key, item_id, created_by) VALUES (${`dish|1|测试|对接烧鹅-${randomUUID()}`}, ${made[2]!}, ${ctx.ownerId})`;

    const file = storeFile([
      storeRow({ 菜品名称: '双拼饭', 分类: '餐饮', 规格: '份', 价格: 30, 关联消费分区: '露台', 售卖餐段: '午餐' }),
      storeRow({ 菜品名称: '对接烧鹅', 分类: '餐饮', 规格: '份', 价格: 72, 售卖餐段: '午餐、晚餐' }),
      storeRow({ 菜品名称: '珍珠奶茶', 分类: '手作饮料', 规格: '小杯', 价格: 15, 出品档口: '水吧' }),
      storeRow({ 菜品名称: '珍珠奶茶', 分类: '手作饮料', 规格: '大杯', 价格: 18, 出品档口: '水吧' }),
    ]);
    const p = await preview(file);
    expect(p.issues).toEqual([]);
    expect(p.rowCount).toBe(4);
    expect(p.ignoredColumns ?? []).not.toContain('规格');
    expect([p.createCount, p.updateCount, p.priceChangeCount]).toEqual([1, 3, 0]);
    const twins = p.changes.filter((c) => c.name === '双拼饭');
    expect(twins.map((c) => c.notes?.[0])).toEqual([`同名的菜有 2 道，一起照这一行改（这一道编号 ${made[0]}）`, `同名的菜有 2 道，一起照这一行改（这一道编号 ${made[1]}）`]);
    expect(twins.every((c) => c.row === 2 && c.action === 'update')).toBe(true);
    const goose = p.changes.find((c) => c.name === '对接烧鹅')!;
    expect(goose.fields.join('；')).toContain('售卖餐段');
    expect(goose.fields.join('；')).not.toContain('¥72');
    expect(goose.notes).toEqual([expect.stringContaining('价格由「全品类价目表」管，表里的价格没用上（标准 ¥68.00 → ¥72.00')]);
    const tea = p.changes.find((c) => c.name === '珍珠奶茶')!;
    expect(tea).toMatchObject({ row: 4, action: 'create' });
    expect(tea.fields[0]).toContain('¥15.00');
    expect(tea.fields[0]).toContain('做法 规格（必选）：小杯、大杯+3');
    expect(tea.notes).toEqual(['第 4、5 行按规格并成一道，点单时选小杯 / 大杯；别的格子按第 4 行']);
    expect(tea.draft).toBeUndefined();

    expect((await apply(file, p.planHash)).status).toBe(200);
    const board1 = await board();
    const terrace = await zoneId('露台');
    for (const id of [made[0]!, made[1]!]) expect(board1.dishes.find((d) => d.id === id)).toMatchObject({ name: '双拼饭', zoneIds: [terrace], salePeriods: ['lunch'] });
    expect(board1.dishes.find((d) => d.id === made[2]!)).toMatchObject({ price: 6800, salePeriods: ['lunch', 'dinner'] });
    const milk = board1.dishes.find((d) => d.name === '珍珠奶茶')!;
    expect(milk).toMatchObject({ price: 1500, active: true, outlet: 'water', group: '手作饮料' });
    expect(milk.methodGroups).toEqual([{ name: '规格', required: true }]);
    expect(milk.methodOptions).toEqual([
      { name: '小杯', group: '规格', price: 0 },
      { name: '大杯', group: '规格', price: 300 },
    ]);

    // 原样再导：没有要改的；价目表管价那一行的说明照样列出来（不挡导入）
    const q = await preview(file);
    expect([q.createCount, q.updateCount, q.changes.length]).toEqual([0, 0, 0]);
    expect(q.remarks).toEqual([{ row: 3, message: expect.stringContaining('「对接烧鹅」价格由「全品类价目表」管') }]);

    // 点单：不选规格不能下；选了大杯按 ¥15 + ¥3 收
    const t = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'D9', area: '大厅', seats: 4 });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const session = await open(t.body.tables.find((x: { name: string }) => x.name === 'D9').id);
    const none = await tableOrder(session, [{ itemId: milk.id, quantity: 1 }], 1500);
    expect(none.status).toBe(422);
    expect(code(none)).toBe('DISH_METHOD_REQUIRED');
    const big = await api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${session}/orders`, {
      clientKey: randomUUID(),
      lines: [{ itemId: milk.id, quantity: 1, methods: ['大杯'] }],
      expectedTotal: 1800,
    });
    expect(big.status, JSON.stringify(big.body)).toBe(200);
    expect(big.body.amount).toBe(1800);
  });

  // Codex 审 #463 报的 P1：价目表管价的菜按规格并成一道时，底价照价目表、加价却按表里的价算，点大杯收的钱两边都对不上
  it('价目表管价的菜分规格：最便宜的规格正好是价目表的价才并（加差价），对不上的不并、原来的做法与价格不动', async () => {
    const linked: Record<string, number> = {};
    for (const [name, price] of [
      ['对接奶绿', 1500],
      ['对接柠茶', 1200],
    ] as const) {
      const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
        clientKey: randomUUID(),
        name,
        category: '饮品',
        slot: 'water:手作饮料',
        stationId: station['水吧'],
        prices: { standard: price },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      linked[name] = r.body.dish.id;
      await ctx.sql`INSERT INTO price_catalog_links (entry_key, item_id, created_by) VALUES (${`dish|1|测试|${name}-${randomUUID()}`}, ${r.body.dish.id}, ${ctx.ownerId})`;
    }
    const file = storeFile([
      storeRow({ 菜品名称: '对接奶绿', 分类: '手作饮料', 规格: '小杯', 价格: 15, 出品档口: '水吧' }),
      storeRow({ 菜品名称: '对接奶绿', 分类: '手作饮料', 规格: '大杯', 价格: 18, 出品档口: '水吧' }),
      storeRow({ 菜品名称: '对接柠茶', 分类: '手作饮料', 规格: '小杯', 价格: 15, 出品档口: '水吧' }),
      storeRow({ 菜品名称: '对接柠茶', 分类: '手作饮料', 规格: '大杯', 价格: 18, 出品档口: '水吧' }),
    ]);
    const p = await preview(file);
    expect(p.issues).toEqual([]);
    const green = p.changes.find((c) => c.name === '对接奶绿')!;
    expect(green.fields.join('；')).toContain('规格（必选）：小杯、大杯+3');
    expect(p.changes.find((c) => c.name === '对接柠茶')).toBeUndefined();
    expect(p.remarks).toEqual([{ row: 4, message: expect.stringContaining('「对接柠茶」价格由「全品类价目表」管（标准 ¥12.00），表里最便宜的规格 ¥15.00 对不上：第 4、5 行的规格没并进去') }]);
    expect((await apply(file, p.planHash)).status).toBe(200);
    const b = await board();
    expect(b.dishes.find((d) => d.id === linked['对接奶绿'])).toMatchObject({
      price: 1500,
      methodOptions: [expect.objectContaining({ name: '小杯', price: 0 }), expect.objectContaining({ name: '大杯', price: 300 })],
    });
    expect(b.dishes.find((d) => d.id === linked['对接柠茶'])).toMatchObject({ price: 1200, methodOptions: [], methodGroups: [] });
  });

  it('规格没写、写重的照旧算同名写两行跳过，提示怎么写规格；已有的菜按规格并成一道时原来的做法留着', async () => {
    const dup = storeFile([
      storeRow({ 菜品名称: '规格试饮', 分类: '手作饮料', 规格: '杯', 价格: 12, 出品档口: '水吧' }),
      storeRow({ 菜品名称: '规格试饮', 分类: '手作饮料', 规格: '杯', 价格: 14, 出品档口: '水吧' }),
    ]);
    const p = await preview(dup);
    expect(p.issues).toEqual([{ row: 3, message: '与第 2 行重名（同一道菜分规格卖的，「规格」每行都写上、不要写重）' }]);
    expect(p.ignoredColumns).toEqual(['规格']);

    const made = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name: '芒果西米露',
      category: '饮品',
      slot: 'water:手作饮料',
      stationId: station['水吧'],
      prices: { standard: 3800 },
      methods: [{ name: '少冰', group: '冰量', price: 0 }],
      methodGroups: [{ name: '冰量', required: false }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const file = storeFile([storeRow({ 菜品名称: '芒果西米露', 分类: '手作饮料', 规格: '中杯', 价格: 38 }), storeRow({ 菜品名称: '芒果西米露', 分类: '手作饮料', 规格: '大杯', 价格: 45 })]);
    const q = await preview(file);
    expect(q.issues).toEqual([]);
    expect([q.createCount, q.updateCount, q.priceChangeCount]).toEqual([0, 1, 0]);
    expect((await apply(file, q.planHash)).status).toBe(200);
    const after = await dishOf('芒果西米露');
    expect(after.methodGroups).toEqual([
      { name: '规格', required: true },
      { name: '冰量', required: false },
    ]);
    expect(after.methodOptions).toEqual([
      { name: '中杯', group: '规格', price: 0 },
      { name: '大杯', group: '规格', price: 700 },
      { name: '少冰', group: '冰量', price: 0 },
    ]);
  });
});

describe('第二家店', () => {
  it('分区限制按店各存一份：第二家店看不到本店的限制，设了也不影响本店', async () => {
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '分区测试有限公司', taxNo: '91440300MA5XXXXXX2' });
    expect(entity.status, JSON.stringify(entity.body)).toBe(201);
    const store = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'ZT', name: '分区测试店', entityId: entity.body.id });
    expect(store.status, JSON.stringify(store.body)).toBe(201);
    const hqZones = (await dishOf('鸳鸯奶茶')).zoneIds;
    expect(hqZones).toEqual([await zoneId('包房')]);

    expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: store.body.id })).status).toBe(200);
    try {
      expect((await dishOf('鸳鸯奶茶')).zoneIds).toEqual([]);
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/zones', { name: '大堂' })).status).toBe(200);
      const lobby = await zoneId('大堂');
      // 本店的分区编号在这家店不认
      expect(code(await updateDish(await dishOf('鸳鸯奶茶'), { zoneIds: [hqZones![0]] }))).toBe('DISH_ZONE_UNKNOWN');
      expect((await updateDish(await dishOf('鸳鸯奶茶'), { zoneIds: [lobby] })).status).toBe(200);
      expect((await dishOf('鸳鸯奶茶')).zoneIds).toEqual([lobby]);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
    }
    expect((await dishOf('鸳鸯奶茶')).zoneIds).toEqual(hqZones);
  });
});

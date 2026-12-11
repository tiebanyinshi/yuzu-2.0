// 菜品按菜限制能点的分区、菜品导入换成门店的《菜品和奶茶导入模板》（店主 2026-12-11，dish-zones.ts、dishes-import.ts）：
//   · 菜品编辑带「能点的分区」：存了以后菜品表上带出来；分区要是这家店的；不带的不改；
//   · 桌台点单：限了分区的菜在别的分区的桌上整笔拒绝、写明只在哪能点；在那几个分区照常；只刷手牌的单不看分区；
//   · 有菜限在上面的分区不能删，去掉限制以后能删；
//   · 下载模板：门店那份表原样（一张「菜品」表、30 列，前 5 列深红、后面深灰的表头，列宽照原表）；
//   · 门店模板导入：分类对到点单页的小类（出品口跟着走）、价格是标准价、出品档口空着的新菜用小类的默认档口、
//     关联消费分区用「//」隔开写成按菜限制（「所有分区」去掉）；规格等系统没有的列不导入、预览上列出来；逐行报问题；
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
  it('门店那份表原样：一张「菜品」表、门店的 30 列表头再接一列「售卖餐段」，前 5 列深红、后面深灰，列宽照原表；店员下载不了', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/import/template', headers: { cookie: ctx.owner } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(decodeURIComponent(String(r.headers['content-disposition']))).toContain('菜品和奶茶导入模板.xlsx');
    const sheet = readSheet({ xlsxBase64: r.rawPayload.toString('base64') });
    expect(sheet.header).toEqual([...DISH_STORE_TEMPLATE_HEADERS]);
    expect(sheet.header).toHaveLength(31);
    expect(sheet.header.slice(29)).toEqual(['菜品描述', '售卖餐段']);
    expect(sheet.rows).toEqual([]);
    const files = unzip(r.rawPayload);
    expect(files.get('xl/workbook.xml')!.toString()).toContain('name="菜品"');
    const xml = files.get('xl/worksheets/sheet1.xml')!.toString();
    expect(xml).toContain('<row r="1" ht="18.5" customHeight="1">');
    expect(xml).toContain('<c r="E1" s="6"');
    expect(xml).toContain('<c r="F1" s="7"');
    expect(xml).toContain('<c r="AD1" s="7"');
    expect(xml).toContain('<c r="AE1" s="7"');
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
  it('逐行报问题：不认识的分类、分区，同名写两行，新菜没写分类，没写出品档口又没有默认档口；整份不写', async () => {
    const before = (await board()).dishes.length;
    const p = await preview(
      storeFile([
        storeRow({ 菜品名称: '芒果冰沙', 分类: '甜品', 价格: 28 }),
        storeRow({ 菜品名称: '椰子冻', 分类: '糖水', 价格: 18, 关联消费分区: '包房//天台', 出品档口: '水吧' }),
        storeRow({ 菜品名称: '双皮奶', 分类: '糖水', 价格: 16, 出品档口: '水吧' }),
        storeRow({ 菜品名称: '双皮奶', 分类: '糖水', 价格: 16, 出品档口: '水吧' }),
        storeRow({ 菜品名称: '烧仙草', 价格: 16, 出品档口: '水吧' }),
        storeRow({ 菜品名称: '鸳鸯奶茶', 分类: '手作饮料', 价格: 16 }),
        storeRow({ 菜品名称: '鲜榨橙汁', 分类: '水吧', 价格: 22, 出品档口: '水吧' }),
      ]),
    );
    const rows = p.issues.map((i) => `${i.row}:${i.message}`);
    expect(rows.find((x) => x.startsWith('2:'))).toContain('分类「甜品」不是点单页的小类');
    expect(rows.find((x) => x.startsWith('3:'))).toContain('分区「天台」不存在');
    expect(rows.find((x) => x.startsWith('5:'))).toContain('与第 4 行重名');
    expect(rows.find((x) => x.startsWith('6:'))).toContain('新菜要写分类');
    expect(rows.find((x) => x.startsWith('7:'))).toContain('没设默认档口');
    expect(rows.find((x) => x.startsWith('8:'))).toContain('分类写水吧的小类');
    expect(rows.some((x) => x.startsWith('4:'))).toBe(false);
    const a = await apply(storeFile([storeRow({ 菜品名称: '芒果冰沙', 分类: '甜品', 价格: 28 })]), p.planHash);
    expect(a.status).toBe(422);
    expect((await board()).dishes.length).toBe(before);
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

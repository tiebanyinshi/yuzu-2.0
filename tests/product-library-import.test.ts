// 商品库导入（店主 2026-12-11：在商品库里用一张 Excel 建商品、改商品，docs/PRODUCT_LIBRARY.md 第 7 节）。
// 导出的「商品清单」原样导回来什么都不改；按登记号、SKU 编码（以前的编码也认）对上；消费项目能改名称、价格、状态，
// 别的来源只改类目与备注（别的格子写明没用上）；新商品只在康美、零售下面建，建成消费项目、马上发编码；
// 有问题的行跳过、别的照导；换一级类目要确认、换新编码、旧码留档；预览以后变过的拒绝；没有权限的进不来。

import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { PRODUCT_SHEET_COLUMNS, type LibraryProduct, type ProductImportPreview, type ProductImportResult, type ProductLibrary } from '../src/shared/product-library';
import { readSheet } from '../src/server/lib/sheet-read';
import { loadItems } from '../src/server/modules/catalog';
import { editableOf } from '../src/server/modules/product-library/import';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

const BASE = '/api/admin/product-library';
const library = async () => {
  const res = await api(ctx.app, ctx.owner, 'GET', BASE);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as ProductLibrary;
};
const product = (lib: ProductLibrary, name: string): LibraryProduct => lib.products.find((p) => p.name === name)!;
const codeOf = (lib: ProductLibrary, p: LibraryProduct) => (p.categoryId === null ? null : lib.categories.find((c) => c.id === p.categoryId)!.code);
const item = async (body: Record<string, unknown>) => {
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/items', body);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as { id: number; name: string };
};
/** 消费项目现在的样子（含停用的；门店价格以外的基础价） */
const items = async () => loadItems(ctx.sql, true, true);
const itemNamed = async (name: string) => (await items()).find((i) => i.name === name);
const csvOf = (head: readonly string[], rows: string[][]) => [head, ...rows].map((r) => r.join(',')).join('\r\n');
const preview = async (body: Record<string, unknown>) => {
  const res = await api(ctx.app, ctx.owner, 'POST', `${BASE}/import/preview`, { fileName: '商品库.xlsx', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as ProductImportPreview;
};
const audits = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'product_library'`)[0]!.n);

test('商品库导入（店主 2026-12-11）', async ({ step }) => {
  await step('导出的表原样导回来：每一样都对得上、什么都不改；「导入能改」一列写着每样能改什么', async () => {
    await item({ name: '足疗 60 分钟', category: '康美', price: 19800, durationMinutes: 60, technicianRequired: true });
    await item({ name: '男士泳裤', category: '零售', price: 5900, code: 'Y01' });
    await item({ name: '打火机', category: '杂项', price: 500 });
    await item({ name: '神秘项目', category: '', price: 100 });
    const plan = await api(ctx.app, ctx.owner, 'POST', '/api/plans', { name: '充 5000 送 500', payAmount: 500000, bonusAmount: 50000 });
    expect(plan.status, JSON.stringify(plan.body)).toBeLessThan(300);
    expect((await api(ctx.app, ctx.owner, 'POST', `${BASE}/sync`, {})).status).toBe(200);
    const lib = await library();
    expect(product(lib, '神秘项目').skuCode).toBeNull();

    const res = await ctx.app.inject({ method: 'GET', url: `${BASE}/export`, headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    const xlsxBase64 = res.rawPayload.toString('base64');
    const sheet = readSheet({ xlsxBase64 }, { sheetName: '商品清单' });
    expect(sheet.header).toEqual([...PRODUCT_SHEET_COLUMNS]);
    const rowOf = (name: string) => sheet.rows.find((r) => r.cells[6] === name)!.cells;
    const foot = product(lib, '足疗 60 分钟');
    expect(rowOf('足疗 60 分钟').slice(0, 3)).toEqual([String(foot.id), foot.skuCode, 'AM-01']);
    expect(rowOf('足疗 60 分钟')[9]).toBe('198');
    expect(rowOf('足疗 60 分钟').at(-1)).toBe('类目、名称、价格、状态、备注');
    expect(rowOf('充 5000 送 500').at(-1)).toBe('类目、备注（名称、价格、状态在原来的页面改）');

    // 整份导出（四张表）原样导回来：读「商品清单」那一张，没有一行有问题、没有要改的
    const same = await preview({ xlsxBase64 });
    expect(same.issues).toEqual([]);
    expect(same).toMatchObject({ createCount: 0, updateCount: 0, recodeCount: 0, unchangedCount: lib.products.length, rowCount: lib.products.length });
    const nothing = await api(ctx.app, ctx.owner, 'POST', `${BASE}/import`, { fileName: '商品库.xlsx', xlsxBase64, planHash: same.planHash });
    expect(nothing.status).toBe(422);
    expect(nothing.body.error.code).toBe('IMPORT_NOTHING');
  });
  await step('改名、改价、停用、归类、改备注、新建、换一级：预览逐行写明，有问题的行跳过、别的照导；换编码要确认；导完以后再提原来的摘要被挡住', async () => {
    let lib = await library();
    const foot = product(lib, '足疗 60 分钟');
    const trunks = product(lib, '男士泳裤');
    const lighter = product(lib, '打火机');
    const mystery = product(lib, '神秘项目');
    const card = product(lib, '充 5000 送 500');
    const head = ['登记号', 'SKU编码', '类目编码', '名称', '标准价', '专业价', '资深价', '状态', '备注'];
    const csv = csvOf(head, [
      ['', foot.skuCode!.toLowerCase(), 'AM-03', '足疗 70 分钟', '218', '', '', '在用', '热门'],
      [String(trunks.id), '', '', '', '', '', '', '停用', ''],
      ['', card.skuCode!, '', '充五千', '6000', '', '', '', '线上卖'],
      [String(mystery.id), '', 'SP-02', '', '', '', '', '待建档', ''],
      ['', '', 'SP-01', '洗发水 小瓶', '15', '', '', '', ''],
      ['', '', 'AM-02', '精油 SPA', '', '300', '360', '', '新品'],
      ['', lighter.skuCode!, 'AM-99', '', '', '', '', '', ''],
      ['', '', 'MD-01', '夜场票', '88', '', '', '', ''],
      ['', '', 'SP-01', '男士泳裤', '59', '', '', '', ''],
      ['999999', '', '', '', '', '', '', '', ''],
      ['', '', 'SP-01', '没写价格', '', '', '', '', ''],
      [String(trunks.id), '', '', '', '', '', '', '', '重复'],
      ['', '', 'AM', '只写了一级', '10', '', '', '', ''],
    ]);
    const p = await preview({ csv });
    expect(p.issues.map((i) => `${i.row}:${i.message}`)).toEqual([
      '9:「门票浴资」的新商品不在这里建：门票在「价目与套餐 → 门票」建，餐票在「餐饮 → 餐段」，服务费在「全品类价目表」',
      '10:已经有叫「男士泳裤」的消费项目了：要改它，写上它的登记号或 SKU 编码',
      '11:登记号 999999 在商品库里找不到（新商品的登记号请留空）',
      '12:新商品至少要写一档价格（标准价、专业价、优选价）',
      '13:与第 3 行是同一样商品',
      '14:类目要写到二级或三级（拿不准的写 AM-99 其他）',
    ]);
    expect(p).toMatchObject({ rowCount: 13, createCount: 2, updateCount: 5, recodeCount: 1, unchangedCount: 0 });
    const change = (row: number) => p.changes.find((c) => c.row === row)!;
    expect(change(2)).toMatchObject({ action: 'update', name: '足疗 70 分钟', skuCode: foot.skuCode });
    expect(change(2).fields).toEqual(['类目 AM-01 康美理疗 / 康疗 → AM-03 康美理疗 / 中医', '备注 → 热门', '名称 足疗 60 分钟 → 足疗 70 分钟', expect.stringContaining('¥198.00 → ¥218.00')]);
    expect(change(3).fields).toEqual(['在用 → 停用']);
    expect(change(4)).toMatchObject({ fields: ['备注 → 线上卖'], notes: ['名称、价格在「充值套餐」那一页改，这几格没用上'] });
    expect(change(5).fields).toEqual(['建档 → SP-02 零售商品 / 杂项（发新编码）']);
    expect(change(6)).toMatchObject({ action: 'create', name: '洗发水 小瓶', skuCode: null, fields: ['SP-01 零售商品 / 零售 · 标准 ¥15.00'] });
    expect(change(7)).toMatchObject({ action: 'create', name: '精油 SPA', fields: ['AM-02 康美理疗 / SPA · 专业 ¥300.00 / 优选 ¥360.00 · 备注 新品'] });
    expect(change(8)).toMatchObject({ recode: true, skuCode: lighter.skuCode });

    // 有换一级类目的：没勾「确认换编码」拒绝，什么都没写
    const before = await audits();
    const unconfirmed = await api(ctx.app, ctx.owner, 'POST', `${BASE}/import`, { fileName: 'a.csv', csv, planHash: p.planHash });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error).toMatchObject({ code: 'PRODUCT_RECODE_CONFIRM', details: { count: 1 } });
    expect(await audits()).toBe(before);
    // 文件换过（摘要对不上）也拒绝
    const other = csvOf(head, [[String(trunks.id), '', '', '', '', '', '', '停用', '换过']]);
    expect((await api(ctx.app, ctx.owner, 'POST', `${BASE}/import`, { fileName: 'a.csv', csv: other, planHash: p.planHash, allowRecode: true })).body.error.code).toBe('IMPORT_CHANGED');

    const done = await api(ctx.app, ctx.owner, 'POST', `${BASE}/import`, { fileName: 'a.csv', csv, planHash: p.planHash, allowRecode: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body as ProductImportResult).toEqual({ created: 2, updated: 5, coded: 3, recoded: 1, skipped: 6 });
    expect(await audits()).toBe(before + 1);

    // 消费项目改了：名称、价格、状态；新建的建成消费项目（康美的要技师）
    expect(await itemNamed('足疗 70 分钟')).toMatchObject({ id: Number(foot.sourceKey), active: true, prices: [{ tier: 'standard', price: 21800 }] });
    expect(await itemNamed('足疗 60 分钟')).toBeUndefined();
    expect((await itemNamed('男士泳裤'))!.active).toBe(false);
    expect(await itemNamed('洗发水 小瓶')).toMatchObject({ active: true, technicianRequired: false, prices: [{ tier: 'standard', price: 1500 }] });
    expect(await itemNamed('精油 SPA')).toMatchObject({ technicianRequired: true, category: 'SPA' });

    // 商品库：编码不变的还是原来那个；新建的马上有编码、人归过类；待建档的发了号；换一级的新码、旧码留档
    lib = await library();
    expect(product(lib, '足疗 70 分钟')).toMatchObject({ skuCode: foot.skuCode, note: '热门', categoryLocked: true });
    expect(codeOf(lib, product(lib, '足疗 70 分钟'))).toBe('AM-03');
    // 充值套餐只改了备注，名称、价格没动
    expect(product(lib, '充 5000 送 500')).toMatchObject({ note: '线上卖', priceText: card.priceText });
    expect(product(lib, '充五千')).toBeUndefined();
    expect(product(lib, '神秘项目').skuCode).toMatch(/^SP\d{4}$/);
    const shampoo = product(lib, '洗发水 小瓶');
    expect(shampoo).toMatchObject({ codeOrigin: 'library', categoryLocked: true });
    expect(shampoo.skuCode).toMatch(/^SP\d{4}$/);
    expect(product(lib, '精油 SPA')).toMatchObject({ note: '新品' });
    expect(product(lib, '精油 SPA').skuCode).toMatch(/^AM\d{4}$/);
    const moved = product(lib, '打火机');
    expect(moved.skuCode).toMatch(/^AM\d{4}$/);
    expect(moved.formerCodes).toEqual([lighter.skuCode]);
    const codes = lib.products.flatMap((x) => (x.skuCode ? [x.skuCode] : []));
    expect(new Set(codes).size).toBe(codes.length);
    // 同步一次也不会再动它们（人归过类、都有编码）
    const again = (await api(ctx.app, ctx.owner, 'POST', `${BASE}/sync`, {})).body as { coded: number; recoded: number };
    expect(again).toMatchObject({ coded: 0, recoded: 0 });

    // 已经导过的那一份再提一次：商品库变了，摘要对不上，不会做两遍
    const twice = await api(ctx.app, ctx.owner, 'POST', `${BASE}/import`, { fileName: 'a.csv', csv, planHash: p.planHash, allowRecode: true });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('IMPORT_CHANGED');
    expect((await items()).filter((i) => i.name === '洗发水 小瓶').length).toBe(1);
    // 用旧编码也对得上（作废留档的）
    const byOld = await preview({ csv: csvOf(head, [['', lighter.skuCode!, '', '', '', '', '', '', '防风']]) });
    expect(byOld.changes[0]).toMatchObject({ name: '打火机', fields: ['备注 → 防风'], notes: [`SKU 编码 ${lighter.skuCode} 是以前的编码，现在是 ${moved.skuCode}`] });
  });
  await step('启用时编号已经给了别的在用项目的跳过；价目表管着的只改类目、状态、备注；没有「管理价目」权限的进不来', async () => {
    const lib = await library();
    const trunks = product(lib, '男士泳裤');
    // 泳裤停用以后，编号 Y01 给了新的一样
    await item({ name: '女士泳衣', category: '零售', price: 8900, code: 'Y01' });
    const p = await preview({ csv: csvOf(['登记号', '状态'], [[String(trunks.id), '在用']]) });
    expect(p.issues.map((i) => i.message)).toEqual(['编号 Y01 已经给了「女士泳衣」，先在后台价目里给这一样换个编号再启用']);

    const base = { catalogLinked: false, catalogManaged: false, deleted: false, dish: false };
    const sku = { sourceKind: 'service_item' as const, sourceKey: '1', gone: false };
    expect(editableOf(sku, base, false)).toBe('all');
    expect(editableOf(sku, { ...base, catalogLinked: true }, false)).toBe('no_price');
    expect(editableOf(sku, { ...base, catalogLinked: true, catalogManaged: true }, false)).toBe('no_name_price');
    expect(editableOf({ ...sku, sourceKind: 'recharge_plan' }, undefined, false)).toBe('library');
    expect(editableOf(sku, base, true)).toBe('note');
    expect(editableOf({ ...sku, gone: true }, base, false)).toBe('note');

    const body = { fileName: 'a.csv', csv: csvOf(['登记号', '状态'], [[String(trunks.id), '在用']]) };
    expect((await api(ctx.app, ctx.clerk, 'POST', `${BASE}/import/preview`, body)).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', `${BASE}/import`, { ...body, planHash: p.planHash })).status).toBe(403);
    expect((await api(ctx.app, null, 'POST', `${BASE}/import/preview`, body)).status).toBe(401);
  });
});

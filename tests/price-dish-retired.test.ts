// 菜品 SKU 表第 3 批 3c（店主 2026-12-14，docs/DISH_SKU_MATRIX.md 第 5 节，docs/PENDING_DECISIONS.md SM39）：全品类价目表不再管零点菜品——
//   · 以前导进来的零点菜品（sheet = 'dish'）列表、条数、导出、分类核对都略过，也不能在价目表里改；新起草的不带过去；
//   · 切换生效不建菜、不改菜；菜品管理改价、改名不写回价目表；价目表不再对接菜（PRICE_LINK_INVALID）；
//   · 商品库：同一道菜在几节里多写的那几行（以前各是一个商品档案）标「档案已删」，编码留着；菜自己的编码不变；
//   · 「导入菜品表」只管《菜品SKU》表：能进菜品管理、导出上传那张表，进不了全品类价目表。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DishesBoard } from '../src/shared/dishes';
import type { LibraryProduct } from '../src/shared/product-library';
import { priceNameKey, type PriceCatalogOverview, type PriceCatalogSet, type PriceCategoryCheck, type PriceImportPreview } from '../src/shared/price-catalog';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { syncProductLibrary } from '../src/server/modules/product-library';
import { createStaff } from '../src/server/modules/staff';
import { OLD_DISH_SHEET, priceWorkbook } from './price-workbook';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let importer = '';
let stationId = 0;
let activeId = 0;
/** 菜品管理里的菜（以前对接过价目表那一行） */
let pigeon: DishesBoard['dishes'][number];
/** 生效中价目表里以前导进来的零点菜品：午餐、晚餐两节各一行同名同价（以前算一道菜） */
const OLD_CODES = { lunch: 'CP0901', dinner: 'CP0902' };

const board = async (cookie = ctx.owner) => (await api(ctx.app, cookie, 'GET', '/api/dining/dishes')).body as DishesBoard;
const dishNamed = async (name: string) => (await board()).dishes.find((d) => d.name === name)!;
const setOf = async (id: number) => (await api(ctx.app, ctx.owner, 'GET', `/api/admin/price-catalog/sets/${id}`)).body as PriceCatalogSet;
const oldRows = () =>
  ctx.sql<{ id: number; name: string; priceCents: number; version: number; active: boolean; deleted: boolean }[]>`
    SELECT id, name, price_cents, version, active, deleted_at IS NOT NULL AS deleted FROM price_catalog_entries WHERE sheet = 'dish' ORDER BY id`;
async function importAndActivate(xlsxBase64: string, sheet?: string): Promise<PriceCatalogSet> {
  const p = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: '价目表.xlsx', xlsxBase64, ...(sheet ? { sheet } : {}) });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', {
    fileName: '价目表.xlsx',
    xlsxBase64,
    ...(sheet ? { sheet } : {}),
    previewDigest: (p.body as { digest: string }).digest,
    opKey: randomUUID(),
  });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  const draft = imp.body as PriceCatalogSet;
  const act = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: draft.id, opKey: randomUUID(), countReason: '用例：合成数据' });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  return draft;
}

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'importer', displayName: '出品部负责人', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('role_permissions', ${ctx.sql.json({ backoffice: { add: ['dish.import'], remove: [] } })})`;
  importer = await login(ctx.app, 'importer');
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '合成热菜' });
  expect(st.status, JSON.stringify(st.body)).toBe(200);
  stationId = (st.body as { stations: { id: number; name: string }[] }).stations.find((s) => s.name === '合成热菜')!.id;
  const made = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
    clientKey: randomUUID(),
    name: '玻璃脆皮妙龄乳鸽',
    category: '餐饮',
    slot: 'restaurant:餐饮',
    stationId,
    prices: { standard: 12800 },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  pigeon = await dishNamed('玻璃脆皮妙龄乳鸽');

  // 先导一份价目表并生效，再在生效中那份里写进 3c 以前导进来的样子：午餐、晚餐两节各一行「玻璃脆皮妙龄乳鸽」，编码各一个
  activeId = (await importAndActivate(priceWorkbook())).id;
  for (const [section, code] of [
    ['午餐', OLD_CODES.lunch],
    ['晚餐', OLD_CODES.dinner],
  ] as const) {
    await ctx.sql`
      INSERT INTO price_catalog_entries (set_id, sheet, kind, section, category, name, price_mode, price_cents, unit, active, item_code, sort_order)
      VALUES (${activeId}, 'dish', 'dish', ${section}, '中式零点', '玻璃脆皮妙龄乳鸽', 'single', 16800, '位', true, ${code}, 1)`;
  }
});
afterAll(async () => ctx?.close());

test('以前导进来的零点菜品：价目表里不再显示、不能改', async ({ step }) => {
  await step('列表、条数、导出、分类核对都没有；条目改价、停用都拒绝', async () => {
    const set = await setOf(activeId);
    expect(set.entries.map((e) => e.name)).not.toContain('玻璃脆皮妙龄乳鸽');
    expect(set.counts.map((c) => c.name)).not.toContain('零点菜品价格');
    const overview = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog')).body as PriceCatalogOverview;
    expect(overview.active!.total).toEqual(set.total);

    const out = await ctx.app.inject({ method: 'GET', url: `/api/admin/price-catalog/sets/${activeId}/export-sheets`, headers: { cookie: ctx.owner } });
    expect(out.statusCode).toBe(200);
    const book = readXlsx(out.rawPayload);
    expect(book.sheets.map((s) => s.name)).not.toContain('零点菜品价格');
    const cells = book.sheets.flatMap((sh) => [...sh.rows.values()].flatMap((row) => [...row.values()].map((c) => String(c.value ?? ''))));
    expect(cells).not.toContain('玻璃脆皮妙龄乳鸽');

    const checks = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog/category-checks')).body as PriceCategoryCheck[];
    expect(checks.some((c) => c.name === '中式零点')).toBe(false);

    const [old] = await oldRows();
    const edit = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/entries/${old!.id}`, {
      ...set.entries[0],
      sheet: 'dish',
      name: '玻璃脆皮妙龄乳鸽',
      version: 1,
      opKey: randomUUID(),
    });
    expect(edit.status).toBe(404);
    const off = await api(ctx.app, ctx.owner, 'POST', `/api/admin/price-catalog/entries/${old!.id}/active`, { version: 1, active: false, opKey: randomUUID() });
    expect(off.status).toBe(404);
    expect(off.body.error.message).toContain('菜品管理');
    expect((await oldRows()).every((r) => r.version === 1 && r.active && !r.deleted)).toBe(true);
  });
  await step('旧文件里的「零点菜品价格」整张不导、提醒去菜品管理；只导一张表起草时不把以前的零点菜品带过去', async () => {
    const xlsxBase64 = priceWorkbook({ 零点菜品价格: OLD_DISH_SHEET });
    const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: '旧价目表.xlsx', xlsxBase64 })).body as PriceImportPreview;
    expect(p.errorCount).toBe(0);
    expect(p.issues.filter((i) => i.sheet === '零点菜品价格').map((i) => [i.level, i.message])).toEqual([['warning', expect.stringContaining('「餐饮 → 菜品管理」')]]);
    expect(p.entries.map((e) => e.name)).not.toContain('生滚牛肉粥');

    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: 'ent.xlsx', xlsxBase64, sheet: 'entertainment' });
    const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', {
      fileName: 'ent.xlsx',
      xlsxBase64,
      sheet: 'entertainment',
      previewDigest: (r.body as { digest: string }).digest,
      opKey: randomUUID(),
    });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    const draftId = (imp.body as PriceCatalogSet).id;
    expect(await ctx.sql`SELECT 1 FROM price_catalog_entries WHERE set_id = ${draftId} AND sheet = 'dish'`).toHaveLength(0);
  });
});

test('价目表与菜互不写', async ({ step }) => {
  await step('切换生效（旧文件带着零点菜品那张）：不建菜、同名的菜价格与上下架不变', async () => {
    const before = await board();
    await importAndActivate(priceWorkbook({ 零点菜品价格: OLD_DISH_SHEET }));
    const after = await board();
    expect(after.dishes.map((d) => [d.id, d.name, d.active, d.prices])).toEqual(before.dishes.map((d) => [d.id, d.name, d.active, d.prices]));
    expect(after.dishes.map((d) => d.name)).not.toContain('生滚牛肉粥');
    // 别的几张照常对接收银项目，菜一道都不对接
    expect((await ctx.sql`SELECT 1 FROM price_catalog_links`).length).toBeGreaterThan(0);
    expect(await ctx.sql`SELECT 1 FROM price_catalog_links l JOIN service_items i ON i.id = l.item_id WHERE i.station_id IS NOT NULL AND NOT i.technician_required`).toHaveLength(0);
  });
  await step('菜品管理改价、改名：价目表一项不动、不记改价留痕', async () => {
    const changesBefore = (await ctx.sql`SELECT 1 FROM price_catalog_changes`).length;
    const price = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${pigeon.id}/price`, {
      clientKey: randomUUID(),
      prices: { standard: 13800 },
      expected: { standard: 12800 },
      rev: pigeon.rev,
      reason: '用例调价',
    });
    expect(price.status, JSON.stringify(price.body)).toBe(200);
    const now = await dishNamed('玻璃脆皮妙龄乳鸽');
    const renamed = await api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${pigeon.id}`, {
      clientKey: randomUUID(),
      rev: now.rev,
      name: '合成乳鸽',
      category: '餐饮',
      slot: 'restaurant:餐饮',
      stationId,
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect((await ctx.sql`SELECT 1 FROM price_catalog_changes`).length).toBe(changesBefore);
    expect((await oldRows()).map((r) => [r.name, r.priceCents, r.version])).toEqual([
      ['玻璃脆皮妙龄乳鸽', 16800, 1],
      ['玻璃脆皮妙龄乳鸽', 16800, 1],
    ]);
  });
  await step('价目表不对接菜：拒绝 PRICE_LINK_INVALID', async () => {
    const set = await setOf(((await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog')).body as PriceCatalogOverview).active!.id);
    const pool = set.entries.find((e) => e.name === '台球')!;
    const link = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/links', { opKey: randomUUID(), entryKey: priceNameKey(pool), itemId: pigeon.id });
    expect(link.status, JSON.stringify(link.body)).toBe(422);
    expect(link.body.error.code).toBe('PRICE_LINK_INVALID');
    expect(link.body.error.message).toContain('菜品管理');
    expect(await ctx.sql`SELECT 1 FROM price_catalog_links WHERE item_id = ${pigeon.id}`).toHaveLength(0);
  });
});

describe('商品库（SM39）', () => {
  it('以前多写在几节里的那几行：标「档案已删」、编码留着不再发；菜自己的编码不变', async () => {
    await syncProductLibrary(ctx.sql);
    const lib = async () => ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/product-library')).body as { products: LibraryProduct[] }).products;
    const dishProduct = (await lib()).find((x) => x.sourceKind === 'service_item' && x.sourceKey === String(pigeon.id))!;
    expect(dishProduct.skuCode).not.toBeNull();
    // 3c 以前同步过的样子：两行各是一个「价目表条目」档案（编码就是那一行的编码）
    const [cat] = await ctx.sql<{ id: number }[]>`SELECT category_id AS id FROM product_skus WHERE id = ${dishProduct.id}`;
    for (const code of Object.values(OLD_CODES)) {
      await ctx.sql`
        INSERT INTO product_skus (source_kind, source_key, sku_code, code_origin, category_id, name, coded_at)
        VALUES ('price_entry', ${code}, ${code}, 'price', ${cat!.id}, '玻璃脆皮妙龄乳鸽', now())`;
    }
    const r = await syncProductLibrary(ctx.sql);
    expect(r.gone).toBe(2);
    const products = await lib();
    for (const code of Object.values(OLD_CODES))
      expect(
        products.find((x) => x.skuCode === code),
        code,
      ).toMatchObject({ gone: true, sourceKind: 'price_entry' });
    expect(products.find((x) => x.id === dishProduct.id)).toMatchObject({ skuCode: dishProduct.skuCode, gone: false });
    // 再同步一次：不变
    expect((await syncProductLibrary(ctx.sql)).gone).toBe(0);
  });
});

test('「导入菜品表」只管《菜品SKU》表', async ({ step }) => {
  await step('进得了菜品管理、导出得了《菜品SKU》表；进不了全品类价目表', async () => {
    expect((await api(ctx.app, importer, 'GET', '/api/dining/dishes')).status).toBe(200);
    const xlsx = await ctx.app.inject({ method: 'GET', url: '/api/dining/dishes/sheet.xlsx', headers: { cookie: importer } });
    expect(xlsx.statusCode).toBe(200);
    for (const url of ['/api/admin/price-catalog', `/api/admin/price-catalog/sets/${activeId}`, '/api/admin/price-catalog/template']) {
      expect((await api(ctx.app, importer, 'GET', url)).status, url).toBe(403);
    }
    const p = await api(ctx.app, importer, 'POST', '/api/admin/price-catalog/import/preview', { fileName: 'x.xlsx', xlsxBase64: priceWorkbook() });
    expect(p.status).toBe(403);
  });
  await step('出品部负责人、总经办的建议权限照旧有「导入菜品表」（迁移 948）', async () => {
    const rows = await ctx.sql<{ positionKey: string }[]>`SELECT position_key FROM position_suggestions WHERE permission = 'dish.import' ORDER BY position_key`;
    const keys = rows.map((r) => r.positionKey);
    for (const k of ['gmo', 'kitchen.lead']) {
      const [exists] = await ctx.sql`SELECT 1 FROM position_catalog WHERE key = ${k}`;
      if (exists) expect(keys).toContain(k);
    }
  });
});

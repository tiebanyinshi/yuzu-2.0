// 商品库（店主 2026-12-11，docs/PRODUCT_LIBRARY.md，迁移 670 / 671）：全部消费类目统一建档。
// 同步建档自动归类、发编码（做过的不再做、不写审计）；价目表发的编码原样沿用、与价目表共用一套计数（不出两个一样的编码）；
// 归不了类的待建档、人归类时才取号；同一个一级下面换类目编码不变，换一级要确认后换码、旧码留档；价目表的编码不能换一级；
// 类目自动排号、最多三级、内置的不能停用；改名跟着改、档案删了编码留着；导出四张表；没有权限的进不来。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { PriceCatalogOverview, PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import {
  PRODUCT_ROOTS,
  SKU_CODE_RE,
  categoryPath,
  matchesProduct,
  type LibraryCategory,
  type LibraryProduct,
  type ProductChange,
  type ProductLibrary,
  type ProductSyncResult,
} from '../src/shared/product-library';
import { readXlsx, type XlsxSheet } from '../src/server/lib/xlsx-read';
import { runMinuteJobs } from '../src/server/jobs';
import { syncProductLibrary, syncProductLibraryAtStartup } from '../src/server/modules/product-library';
import { priceWorkbook as workbook } from './price-workbook';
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
const sync = async () => {
  const res = await api(ctx.app, ctx.owner, 'POST', `${BASE}/sync`, {});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as ProductSyncResult;
};
const cat = (lib: ProductLibrary, code: string) => lib.categories.find((c) => c.code === code)!;
const product = (lib: ProductLibrary, name: string) => lib.products.find((p) => p.name === name)!;
const codeOf = (lib: ProductLibrary, p: LibraryProduct) => (p.categoryId === null ? null : lib.categories.find((c) => c.id === p.categoryId)!.code);
/** 归类：带上清单里现在的版本号（页面也是这么带的） */
const file = async (ids: number[], categoryId: number, allowRecode = false) => {
  const now = new Map((await library()).products.map((p) => [p.id, p.version]));
  return api(ctx.app, ctx.owner, 'POST', `${BASE}/products/file`, { items: ids.map((id) => ({ id, version: now.get(id) ?? 1 })), categoryId, allowRecode });
};
const counter = async (sheet: string) => Number((await ctx.sql<{ lastNo: number }[]>`SELECT last_no FROM price_item_code_counters WHERE sheet = ${sheet}`)[0]?.lastNo ?? -1);
const item = async (body: Record<string, unknown>) => {
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/items', body);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as { id: number; name: string };
};
const grid = (sheet: XlsxSheet) => [...sheet.rows.entries()].sort(([a], [b]) => a - b).map(([, r]) => [...r.values()].sort((x, y) => x.col - y.col).map((c) => c.value));
const audits = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'product_library'`)[0]!.n);

describe('商品库：统一建档与 SKU 编码（店主 2026-12-11）', () => {
  test('首次同步、编码与归类', async ({ step }) => {
    await step('第一次同步：补齐十个一级与内置二级；门票、餐段沿用门店编码，系统收费各占一个号；再同步什么都不做、不写审计', async () => {
      const first = await sync();
      const lib = await library();
      expect(lib.categories.filter((c) => c.level === 1).map((c) => c.code)).toEqual(PRODUCT_ROOTS.map((r) => r.prefix));
      for (const r of PRODUCT_ROOTS) {
        expect(cat(lib, r.prefix)).toMatchObject({ name: r.name, builtin: true, active: true, parentId: null });
        for (const [no, name] of r.children) expect(cat(lib, `${r.prefix}-${no}`), `${r.prefix}-${no}`).toMatchObject({ name, level: 2, builtin: true, parentId: cat(lib, r.prefix).id });
      }
      expect(categoryPath(lib.categories, cat(lib, 'AM-02').id)).toBe('康美理疗 / SPA');

      // 门票、四段餐：编码就是门店价格里那一个（MD，价目表的门店计数发的）
      const linked = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog/store-linked')).body as { kind: string; name: string; code: string }[];
      expect(linked.length).toBeGreaterThanOrEqual(5);
      for (const row of linked) {
        const p = product(lib, row.name);
        expect(p, row.name).toMatchObject({ skuCode: row.code, codeOrigin: 'price', gone: false });
        expect(codeOf(lib, p)).toBe(row.kind === 'meal' ? 'MD-03' : row.kind === 'night' ? 'MD-02' : 'MD-01');
      }
      expect(await counter('store')).toBe(linked.length);

      // 系统收费：低消补差、包厢费……各一个 QT 编码
      const builtin = lib.products.filter((p) => p.sourceKind === 'builtin');
      expect(builtin.map((p) => p.skuCode).sort()).toEqual(['QT0001', 'QT0002', 'QT0003', 'QT0004', 'QT0005', 'QT0006', 'QT0007']);
      expect(codeOf(lib, product(lib, '低消补差'))).toBe('QT-01');
      expect(codeOf(lib, product(lib, '手牌遗失赔偿'))).toBe('QT-02');
      expect(await counter('p_qt')).toBe(7);
      expect(first).toMatchObject({ coded: linked.length + 7, pending: 0, recoded: 0, gone: 0, pendingTotal: 0 });
      for (const p of lib.products) expect(p.skuCode, p.name).toMatch(SKU_CODE_RE);

      const changes = Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM product_sku_changes`)[0]!.n);
      expect(await sync()).toEqual({ coded: 0, pending: 0, recoded: 0, gone: 0, pendingTotal: 0 });
      expect(await syncProductLibrary(ctx.sql)).toEqual({ coded: 0, pending: 0, recoded: 0, gone: 0, pendingTotal: 0 });
      expect(Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM product_sku_changes`)[0]!.n)).toBe(changes);
      expect(await audits()).toBe(0);
    });

    await step('各处新建的商品自动归类、各一级各自连号；认不出的进待建档、不发编码；每分钟的任务也会补', async () => {
      await item({ name: '足疗 60 分钟', category: '康美', price: 19800, durationMinutes: 60, technicianRequired: true });
      await item({ name: '泰式 SPA', category: 'SPA', prices: { professional: 49900, premium: 59900 }, durationMinutes: 90, technicianRequired: true });
      await item({ name: '男士泳裤', category: '零售', price: 5900, code: 'Y01' });
      await item({ name: '打火机', category: '杂项', price: 500 });
      await item({ name: '神秘项目', category: '', price: 100 });
      const plan = await api(ctx.app, ctx.owner, 'POST', '/api/plans', { name: '充 5000 送 500', payAmount: 500000, bonusAmount: 50000 });
      expect(plan.status, JSON.stringify(plan.body)).toBeLessThan(300);

      // 每分钟的任务里有这一步
      await runMinuteJobs({ sql: ctx.sql, config: ctx.config }, { info: () => {}, error: (msg, err) => expect.fail(`${msg} ${String(err)}`) }, { birthday: false });
      const lib = await library();
      expect(product(lib, '足疗 60 分钟')).toMatchObject({ skuCode: 'AM0001', codeOrigin: 'library', priceText: '¥198.00', active: true, link: '/admin/catalog/items' });
      // MC3：新建技师项目自动归到「康美」唯一项目分类（product_category_code = AM-01），商品库按唯一分类编码归档
      expect(codeOf(lib, product(lib, '足疗 60 分钟'))).toBe('AM-01');
      const spa = product(lib, '泰式 SPA');
      expect(spa).toMatchObject({ skuCode: 'AM0002', priceText: '专业 ¥499.00 / 资深 ¥599.00' });
      expect(spa.prices.map((t) => [t.tier, t.label, t.cents])).toEqual([
        ['professional', '专业', 49900],
        ['premium', '资深', 59900],
      ]);
      expect(codeOf(lib, spa)).toBe('AM-02');
      expect(product(lib, '男士泳裤')).toMatchObject({ skuCode: 'SP0001', codeOrigin: 'library' });
      expect(product(lib, '男士泳裤').spec).toContain('原编号 Y01');
      expect(codeOf(lib, product(lib, '男士泳裤'))).toBe('SP-01');
      expect(codeOf(lib, product(lib, '打火机'))).toBe('SP-02');
      expect(product(lib, '打火机').skuCode).toBe('SP0002');
      expect(product(lib, '充 5000 送 500')).toMatchObject({ skuCode: 'HY0001', priceText: '充 ¥5,000.00', link: '/admin/catalog/plans' });
      expect(codeOf(lib, product(lib, '充 5000 送 500'))).toBe('HY-01');
      // 认不出的：登记了、没有编码、没有类目
      expect(product(lib, '神秘项目')).toMatchObject({ skuCode: null, codeOrigin: null, categoryId: null, categoryLocked: false });
      expect((await sync()).pendingTotal).toBe(1);
      // 搜得到：编码、名称、原编号
      expect(lib.products.filter((p) => matchesProduct(p, 'sp0001')).map((p) => p.name)).toEqual(['男士泳裤']);
      expect(lib.products.filter((p) => matchesProduct(p, 'y01')).map((p) => p.name)).toEqual(['男士泳裤']);
    });

    await step('价目表发的编码原样沿用，和商品库共用一套计数：康美那一行商品库已经用了两个号，价目表接着往下排，不出两个一样的编码', async () => {
      const title = '商品库对接';
      const fileB64 = workbook();
      const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: `${title}.xlsx`, xlsxBase64: fileB64 })).body as PriceImportPreview & { digest: string };
      const made = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { fileName: `${title}.xlsx`, xlsxBase64: fileB64, previewDigest: p.digest, title, opKey: randomUUID() });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const draft = made.body as PriceCatalogSet;
      const massage = draft.entries.filter((e) => e.sheet === 'massage').map((e) => Number(e.itemCode!.slice(2)));
      expect(Math.min(...massage)).toBe(3); // AM0001、AM0002 是上一条里商品库发的
      // 草稿不进商品库：还没生效
      expect((await sync()).coded).toBe(0);

      const ov = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog')).body as PriceCatalogOverview;
      const act = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: ov.draft!.id, opKey: randomUUID(), countReason: '用例：合成的表格条数与原表不同' });
      expect(act.status, JSON.stringify(act.body)).toBe(200);
      // 切换生效时商品库当场跟上（店主 2026-12-26）：回包回来编码就在，再同步没有剩下的
      const lib = await library();
      expect(lib.products.filter((x) => x.codeOrigin === 'price').length).toBeGreaterThan(10);
      expect(await sync()).toMatchObject({ coded: 0, pending: 0 });
      const active = ((await api(ctx.app, ctx.owner, 'GET', `/api/admin/price-catalog/sets/${draft.id}`)).body as PriceCatalogSet).entries.filter((e) => e.itemCode);
      expect(active.length).toBeGreaterThan(15);
      for (const e of active) {
        const mine = lib.products.filter((x) => x.skuCode === e.itemCode);
        expect(mine.length, `${e.itemCode} ${e.name}`).toBe(1);
        expect(mine[0]).toMatchObject({ codeOrigin: 'price' });
        // 类目在编码的那个一级下面
        expect(codeOf(lib, mine[0]!)!.slice(0, 2)).toBe(e.itemCode!.slice(0, 2));
      }
      // 古法中式（按摩及助浴，落成了要技师的消费项目）：挂在消费项目上、编码是价目表那一个
      const gufa = active.find((e) => e.name === '古法中式')!;
      expect(lib.products.find((x) => x.skuCode === gufa.itemCode)).toMatchObject({ sourceKind: 'service_item', name: '古法中式' });
      // 不落成消费项目的（服务费、房型……）按价目表条目登记
      const fee = active.find((e) => e.kind === 'service_fee');
      if (fee) expect(codeOf(lib, lib.products.find((x) => x.skuCode === fee.itemCode)!)).toBe('MD-04');
      // 全库编码不重复；价目表登记过的编码没有一个是商品库另发给别的东西的
      const codes = lib.products.map((x) => x.skuCode).filter(Boolean);
      expect(new Set(codes).size).toBe(codes.length);
      const registered = new Set((await ctx.sql<{ itemCode: string }[]>`SELECT item_code FROM price_item_codes`).map((r) => r.itemCode));
      for (const x of lib.products.filter((y) => y.codeOrigin === 'library')) expect(registered.has(x.skuCode!), x.skuCode!).toBe(false);
      expect((await sync()).coded).toBe(0);
    });

    await step('归类：待建档的归类时才取号；同一个一级下面换类目编码不变；换一级先问、确认后换码、旧码留档搜得到；价目表的编码不能换一级', async () => {
      let lib = await library();
      const before = await audits();
      const mystery = product(lib, '神秘项目');
      // 一级不能直接放商品
      expect((await file([mystery.id], cat(lib, 'SP').id)).body.error.code).toBe('CATEGORY_NOT_LEAF');
      const r1 = await file([mystery.id], cat(lib, 'SP-99').id);
      expect(r1.status, JSON.stringify(r1.body)).toBe(200);
      expect(r1.body).toEqual({ filed: 1, coded: 1, recoded: 0 });
      lib = await library();
      expect(product(lib, '神秘项目')).toMatchObject({ skuCode: 'SP0003', codeOrigin: 'library', categoryLocked: true });
      expect((await sync()).pendingTotal).toBe(0);

      // 同一个一级下面换：编码不变；重提一次什么都不改
      const foot = product(lib, '足疗 60 分钟');
      expect((await file([foot.id], cat(lib, 'AM-01').id)).body).toEqual({ filed: 1, coded: 0, recoded: 0 });
      expect((await file([foot.id], cat(lib, 'AM-01').id)).body).toEqual({ filed: 0, coded: 0, recoded: 0 });
      lib = await library();
      expect(product(lib, '足疗 60 分钟')).toMatchObject({ skuCode: 'AM0001', categoryLocked: true });
      expect(codeOf(lib, product(lib, '足疗 60 分钟'))).toBe('AM-01');

      // 换一级：不确认不换
      const lighter = product(lib, '打火机');
      const ask = await file([lighter.id, foot.id], cat(lib, 'QT-99').id);
      expect(ask.status).toBe(409);
      expect(ask.body.error).toMatchObject({ code: 'PRODUCT_RECODE_CONFIRM', details: { count: 2 } });
      expect(product(await library(), '打火机').skuCode).toBe('SP0002');
      const qt = await counter('p_qt');
      const done = await file([lighter.id], cat(lib, 'QT-99').id, true);
      expect(done.body).toEqual({ filed: 1, coded: 0, recoded: 1 });
      lib = await library();
      const moved = product(lib, '打火机');
      expect(moved).toMatchObject({ skuCode: `QT${String(qt + 1).padStart(4, '0')}`, formerCodes: ['SP0002'], codeOrigin: 'library' });
      expect(matchesProduct(moved, 'SP0002')).toBe(true);
      // 作废的编码不再发给别人：下一个零售的接着 SP0004
      await item({ name: '洗发水', category: '零售', price: 2900 });
      await sync();
      lib = await library();
      expect(product(lib, '洗发水').skuCode).toBe('SP0004');

      // 价目表发的编码：同一个一级下面能换，换一级拒绝
      const gufa = product(lib, '古法中式');
      expect(gufa.codeOrigin).toBe('price');
      const refused = await file([gufa.id], cat(lib, 'SP-01').id, true);
      expect(refused.status).toBe(422);
      expect(refused.body.error.code).toBe('PRODUCT_CODE_FROM_PRICE');
      expect((await file([gufa.id], cat(lib, 'AM-03').id)).status).toBe(200);
      expect(product(await library(), '古法中式').skuCode).toBe(gufa.skuCode);

      // 带着旧版本号（页面上看到的不是现在的）：整批拒绝、什么都不动——断网后晚到的那一次叠不到后来的操作上
      const stale = await api(ctx.app, ctx.owner, 'POST', `${BASE}/products/file`, { items: [{ id: gufa.id, version: gufa.version }], categoryId: cat(lib, 'AM-01').id });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      lib = await library();
      expect(codeOf(lib, product(lib, '古法中式'))).toBe('AM-03');

      // 人做的归类记审计与改动记录
      expect(await audits()).toBe(before + 4);
      const log = (await api(ctx.app, ctx.owner, 'GET', `${BASE}/changes?limit=3`)).body as { items: ProductChange[]; nextCursor: number | null };
      expect(log.items).toHaveLength(3);
      expect(log.nextCursor).toBe(log.items[2]!.id);
      expect(log.items[0]).toMatchObject({ action: 'file', name: '古法中式', staffName: '测试店主' });
      const older = (await api(ctx.app, ctx.owner, 'GET', `${BASE}/changes?limit=200&before=${log.nextCursor}`)).body as { items: ProductChange[]; nextCursor: number | null };
      expect(older.items.every((c) => c.id < log.nextCursor!)).toBe(true);
      const recode = (await api(ctx.app, ctx.owner, 'GET', `${BASE}/changes?skuId=${moved.id}`)).body as { items: ProductChange[] };
      expect(recode.items[0]).toMatchObject({ action: 'recode' });
      expect(recode.items[0]!.text).toContain('SP0002 → QT');
    });
  });

  test('来源变更、分类和启动同步', async ({ step }) => {
    await step('来源改了跟着走：改名改快照；没被人归过类的自动换到对应那一格，人归过的不动；档案删了编码留着、恢复了接着用', async () => {
      let lib = await library();
      const shorts = product(lib, '男士泳裤');
      const foot = product(lib, '足疗 60 分钟');
      await ctx.sql`UPDATE service_items SET name = '男士泳裤（均码）', category = '杂项' WHERE id = ${Number(shorts.sourceKey)}`;
      await ctx.sql`UPDATE service_items SET category = 'SPA' WHERE id = ${Number(foot.sourceKey)}`;
      await sync();
      lib = await library();
      const renamed = lib.products.find((p) => p.id === shorts.id)!;
      expect(renamed).toMatchObject({ name: '男士泳裤（均码）', skuCode: 'SP0001' });
      expect(codeOf(lib, renamed)).toBe('SP-02'); // 自动归的，跟着分类换
      expect(codeOf(lib, lib.products.find((p) => p.id === foot.id)!)).toBe('AM-01'); // 人归过的不动
      expect((await ctx.sql<{ name: string }[]>`SELECT name FROM product_skus WHERE id = ${shorts.id}`)[0]!.name).toBe('男士泳裤（均码）');

      await ctx.sql`UPDATE service_items SET dish_deleted_at = now(), dish_deleted_by = ${ctx.ownerId}, active = false WHERE id = ${Number(shorts.sourceKey)}`;
      expect((await sync()).gone).toBe(1);
      lib = await library();
      expect(lib.products.find((p) => p.id === shorts.id)).toMatchObject({ skuCode: 'SP0001', gone: true, active: false, link: null });
      await ctx.sql`UPDATE service_items SET dish_deleted_at = NULL, dish_deleted_by = NULL, active = true WHERE id = ${Number(shorts.sourceKey)}`;
      await sync();
      expect((await library()).products.find((p) => p.id === shorts.id)).toMatchObject({ skuCode: 'SP0001', gone: false, active: true });
    });

    await step('类目：下一级自动排号（门店加的二级从 21 起、三级从 01 起），最多三级、同级不重名；新的一级另选两位字母并带好「其他」与计数；内置的不能停用', async () => {
      let lib = await library();
      const sp = cat(lib, 'SP');
      const made = await api(ctx.app, ctx.owner, 'POST', `${BASE}/categories`, { parentId: sp.id, name: '洗护用品', note: '洗发水、沐浴露' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect(made.body).toMatchObject({ code: 'SP-21', level: 2, prefix: 'SP', name: '洗护用品', builtin: false, active: true });
      expect((await api(ctx.app, ctx.owner, 'POST', `${BASE}/categories`, { parentId: sp.id, name: ' 洗护 用品 ' })).body.error.code).toBe('CATEGORY_NAME_TAKEN');
      const third = await api(ctx.app, ctx.owner, 'POST', `${BASE}/categories`, { parentId: made.body.id, name: '洗发水' });
      expect(third.body).toMatchObject({ code: 'SP-21-01', level: 3 });
      expect((await api(ctx.app, ctx.owner, 'POST', `${BASE}/categories`, { parentId: third.body.id, name: '去屑' })).body.error.code).toBe('CATEGORY_TOO_DEEP');
      expect((await api(ctx.app, ctx.owner, 'POST', `${BASE}/categories`, { parentId: sp.id, name: '纪念品' })).body.code).toBe('SP-22');

      // 三级类目里也能放商品，编码还是 SP
      lib = await library();
      const shampoo = product(lib, '洗发水');
      expect((await file([shampoo.id], third.body.id)).body).toEqual({ filed: 1, coded: 0, recoded: 0 });
      lib = await library();
      expect(product(lib, '洗发水').skuCode).toBe('SP0004');
      expect(categoryPath(lib.categories, product(lib, '洗发水').categoryId)).toBe('零售商品 / 洗护用品 / 洗发水');

      // 新的一级
      expect((await api(ctx.app, ctx.owner, 'POST', `${BASE}/categories`, { parentId: null, name: '外租场地' })).status).toBe(400);
      expect((await api(ctx.app, ctx.owner, 'POST', `${BASE}/categories`, { parentId: null, prefix: 'RK', name: '外租场地' })).body.error.code).toBe('CATEGORY_PREFIX_RESERVED');
      expect((await api(ctx.app, ctx.owner, 'POST', `${BASE}/categories`, { parentId: null, prefix: 'AM', name: '外租场地' })).body.error.code).toBe('CATEGORY_PREFIX_TAKEN');
      const root = await api(ctx.app, ctx.owner, 'POST', `${BASE}/categories`, { parentId: null, prefix: 'wz', name: '外租场地' });
      expect(root.status, JSON.stringify(root.body)).toBe(201);
      expect(root.body).toMatchObject({ code: 'WZ', level: 1, prefix: 'WZ', builtin: false });
      lib = await library();
      expect(cat(lib, 'WZ-99')).toMatchObject({ name: '其他', parentId: root.body.id });
      expect(await counter('p_wz')).toBe(0);
      const lighter = product(lib, '打火机');
      expect((await file([lighter.id], cat(lib, 'WZ-99').id, true)).body).toEqual({ filed: 1, coded: 0, recoded: 1 });
      expect(product(await library(), '打火机')).toMatchObject({ skuCode: 'WZ0001' });
      expect(product(await library(), '打火机').formerCodes).toHaveLength(2);

      // 改名、停用
      const c21: LibraryCategory = cat(lib, 'SP-21');
      const body = { name: '洗护', note: c21.note, sortOrder: c21.sortOrder, active: true, version: c21.version };
      const renamed = await api(ctx.app, ctx.owner, 'PUT', `${BASE}/categories/${c21.id}`, body);
      expect(renamed.body).toMatchObject({ code: 'SP-21', name: '洗护', version: c21.version + 1 });
      expect((await api(ctx.app, ctx.owner, 'PUT', `${BASE}/categories/${c21.id}`, body)).body.error.code).toBe('VERSION_CONFLICT');
      // 下面还有在用的类目、还有商品：不能停用
      expect((await api(ctx.app, ctx.owner, 'PUT', `${BASE}/categories/${c21.id}`, { ...body, active: false, version: c21.version + 1 })).body.error.code).toBe('CATEGORY_IN_USE');
      expect((await api(ctx.app, ctx.owner, 'PUT', `${BASE}/categories/${third.body.id}`, { name: '洗发水', note: '', sortOrder: 10, active: false, version: 1 })).body.error.code).toBe(
        'CATEGORY_IN_USE',
      );
      const am01 = cat(lib, 'AM-01');
      expect(
        (await api(ctx.app, ctx.owner, 'PUT', `${BASE}/categories/${am01.id}`, { name: am01.name, note: '', sortOrder: am01.sortOrder, active: false, version: am01.version })).body.error.code,
      ).toBe('CATEGORY_BUILTIN');
      // 空的类目能停用；停用的不能再放商品
      const c22 = cat(lib, 'SP-22');
      expect((await api(ctx.app, ctx.owner, 'PUT', `${BASE}/categories/${c22.id}`, { name: c22.name, note: '', sortOrder: c22.sortOrder, active: false, version: c22.version })).body).toMatchObject({
        active: false,
      });
      expect((await file([lighter.id], c22.id, true)).body.error.code).toBe('CATEGORY_INACTIVE');
      // 同步不受影响（内置的还在、编码都不动）
      expect(await sync()).toMatchObject({ coded: 0, pending: 0, recoded: 0 });
    });

    await step('应用启动时那一次：建档出错只记一行、不往外抛（不拦启动）；好了以后照常建档', async () => {
      // 拦的缺陷：某一样档案让建档出错时，连应用都起不来（收银、开单并不靠商品库）
      const errors: string[] = [];
      await ctx.sql`ALTER TABLE product_sku_changes RENAME TO product_sku_changes_away`;
      try {
        await item({ name: '启动时出错的项目', category: '零售', price: 1200 });
        await expect(syncProductLibrary(ctx.sql)).rejects.toThrow();
        expect(await syncProductLibraryAtStartup(ctx.sql, undefined, (msg) => errors.push(msg))).toBeNull();
        expect(errors).toEqual(['商品库同步建档失败：不拦启动，每分钟的任务会接着重试']);
        // 整笔回滚：出错的那一次什么都没写进去
        expect(await ctx.sql`SELECT 1 FROM product_skus WHERE name = '启动时出错的项目'`).toHaveLength(0);
      } finally {
        await ctx.sql`ALTER TABLE product_sku_changes_away RENAME TO product_sku_changes`;
      }
      const again = await syncProductLibraryAtStartup(ctx.sql, undefined, (msg) => errors.push(msg));
      expect(again?.coded).toBe(1);
      expect(errors).toHaveLength(1);
      expect(product(await library(), '启动时出错的项目').skuCode).toMatch(/^SP\d{4}$/);
    });
  });

  it('建档备注按版本号改；导出四张表（编码规则、类目、商品清单、分档明细）；没有「管理价目」权限的进不来', async () => {
    let lib = await library();
    const spa = product(lib, '泰式 SPA');
    const noted = await api(ctx.app, ctx.owner, 'PUT', `${BASE}/products/${spa.id}`, { note: '美团同款', version: spa.version });
    expect(noted.body).toMatchObject({ note: '美团同款', version: spa.version + 1 });
    expect((await api(ctx.app, ctx.owner, 'PUT', `${BASE}/products/${spa.id}`, { note: '再改', version: spa.version })).body.error.code).toBe('VERSION_CONFLICT');
    lib = await library();
    expect(product(lib, '泰式 SPA').note).toBe('美团同款');

    const res = await ctx.app.inject({ method: 'GET', url: `${BASE}/export`, headers: { cookie: ctx.owner } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toContain('.xlsx');
    const { sheets } = readXlsx(res.rawPayload);
    expect(sheets.map((s) => s.name)).toEqual(['编码规则', '类目', '商品清单', '分档明细']);
    const list = grid(sheets[2]!);
    // 第一列登记号、最后一列「导入能改」：这张表改完原样导回来就是商品库导入（product-library-import.test.ts）
    expect(list[0]!.slice(0, 7)).toEqual(['登记号', 'SKU 编码', '类目编码', '一级类目', '二级类目', '三级类目', '名称']);
    expect(list[0]!.at(-1)).toBe('导入能改');
    const row = list.find((r) => r[1] === spa.skuCode)!;
    expect(row[0]).toBe(String(spa.id));
    // 前面切换价目表时表里没有它，照规则自动停用（店主 2026-12-26，docs/PRICE_CATALOG.md 第 19 节），商品库跟着写停用
    expect(row).toEqual(expect.arrayContaining([spa.skuCode, 'AM-02', '康美理疗', 'SPA', '泰式 SPA', '专业 ¥499.00 / 资深 ¥599.00', '停用', '消费项目', '商品库', '美团同款']));
    expect(list.length - 1).toBe(lib.products.length);
    const tiers = grid(sheets[3]!);
    // 90 分钟、没标钟型：按单双钟分界（默认 70 分钟）算双钟，多出加单钟（半个项目）的 -4、-5，价格是那一档的一半（店主 2026-12-15）
    expect(tiers.filter((r) => r[1] === spa.skuCode).map((r) => [r[0], r[3], r[4]])).toEqual([
      [`${spa.skuCode}-2`, '专业', '499'],
      [`${spa.skuCode}-3`, '资深', '599'],
      [`${spa.skuCode}-4`, '专业加单钟（半个项目）', '249.5'],
      [`${spa.skuCode}-5`, '资深加单钟（半个项目）', '299.5'],
    ]);
    const cats = grid(sheets[1]!);
    expect(cats.find((r) => r[0] === 'SP-21-01')!.slice(0, 4)).toEqual(['SP-21-01', '零售商品', '洗护', '洗发水']);

    for (const [method, url] of [
      ['GET', BASE],
      ['POST', `${BASE}/sync`],
      ['GET', `${BASE}/changes`],
      ['GET', `${BASE}/export`],
    ] as const) {
      expect((await api(ctx.app, ctx.clerk, method, url, method === 'POST' ? {} : undefined)).status, url).toBe(403);
      expect((await api(ctx.app, null, method, url, method === 'POST' ? {} : undefined)).status, url).toBe(401);
    }
    expect((await api(ctx.app, ctx.clerk, 'POST', `${BASE}/products/file`, { items: [{ id: spa.id, version: spa.version }], categoryId: cat(lib, 'AM-01').id })).status).toBe(403);
  });
});

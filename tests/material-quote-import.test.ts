// SKU 物料信息导入（店主 2026-12-11「从同一张表格导入商品和报价，即SKU物料信息导入」，ES28，docs/ERP_SUPPLY_1209.md 第 17 节）：
//   · 物料导入表里带「供应商编码 / 未税单价（元）/ 价格有效期至」几列的，同一行一并建这一家的报价，编码「物品编码-供应商编码」，报价单位照物料抄
//   · 物品新建的、物品已有（追加时资料不改）的都建报价；报价有问题的整行不写（物品也不建）；这一家已有这样物品的报价的只提醒、不重复建；表里同一样物品同一家重复的后一行有问题
//   · 不勾「一并提交审核」建成草稿，勾了建成待审核；表里有报价要有维护商城 SKU 的权限、ERP 开着采购商城，否则整份拒绝（删掉报价几列照常导物品）

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { shiftDate } from '../src/shared/labels';
import { todayIn } from '../src/server/modules/inventory/common';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { api, login, setup, type TestContext } from './helpers';

let ctx: TestContext;
let buyer: string;
let valid: string;
let sup: { id: number; code: string; name: string };
let other: { id: number; code: string; name: string };
let mat: { id: number; code: string; name: string; unit: string };

const HEAD = '编码,名称,库存单位,采购单位,换算,供应商编码,未税单价（元）,税率（%）,起订量,价格有效期至';
const csv = (rows: string[], name = 'sku物料.csv', extra: Record<string, unknown> = {}) => ({ fileName: name, csv: [HEAD, ...rows].join('\n'), encoding: 'UTF-8', mode: 'append', ...extra });
const skuOf = (code: string) =>
  ctx.sql<{ status: string; unit: string; priceCents: number; taxRateBp: number; materialId: number; supplierId: number }[]>`
    SELECT status, unit, price_cents, tax_rate_bp, material_id, supplier_id FROM mall_skus WHERE sku_code = ${code}`.then((r) => r[0]);

beforeAll(async () => {
  ctx = await setup();
  valid = shiftDate(todayIn(ctx.config.timezone), 180);
  expect((await seedInventoryDemo(ctx.sql, ctx.config)).skipped).toBe(false);
  buyer = await login(ctx.app, 'zhouyi', 'yuzu2026');
  const sups = await ctx.sql<{ id: number; code: string; name: string }[]>`SELECT id, code, name FROM suppliers WHERE active ORDER BY code LIMIT 2`;
  [sup, other] = [sups[0]!, sups[1]!];
  await ctx.sql`UPDATE suppliers SET admission = 'approved' WHERE id IN (${sup.id}, ${other.id})`;
  mat = (
    await ctx.sql<{ id: number; code: string; name: string; unit: string }[]>`
    SELECT id, code, name, purchase_unit AS unit FROM materials m WHERE active AND tracked
      AND NOT EXISTS (SELECT 1 FROM mall_skus k WHERE k.material_id = m.id AND k.supplier_id IN (${sup.id}, ${other.id}))
    ORDER BY code LIMIT 1`
  )[0]!;
}, 120_000);
afterAll(async () => ctx?.close());

test('SKU 物料信息导入：一张表建物品与报价', async ({ step }) => {
  await step('预览：新物品与已有物品都建报价；报价有问题整行不写；同一家已有的不重复建；写入后按勾选建成待审核', async () => {
    const n = `Q${Date.now() % 1_000_000_000}`;
    const rows = [
      `${n}1,导入的饮料,瓶,箱,12,${sup.code},8.5,13,2,${valid}`, // 第 2 行：新物品 + 报价
      `${mat.code},,,,,${other.code},9,,,${valid}`, // 第 3 行：物品已有，资料不改，报价照建
      `${n}2,单价写错的,瓶,,,${sup.code},0,,,${valid}`, // 第 4 行：报价单价不对，整行不写
      `${n}3,不带报价的,个,,,,,,,`, // 第 5 行：只建物品
      `${n}4,供应商不对,个,,,NOPE,5,,,${valid}`, // 第 6 行：供应商找不到
      `${n}1X,同一样又一家,个,,,${sup.code},6,,,${valid}`, // 第 7 行：另一样新物品，报价照建
      `${n}5,有效期没写,个,,,${sup.code},6,,,`, // 第 8 行：报价缺有效期
    ];
    const pv = await api(ctx.app, buyer, 'POST', '/api/inventory/material-imports/preview', csv(rows));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.quoteMode).toBe(true);
    expect(pv.body.ready.map((r: { code: string }) => r.code)).toEqual([`${n}1`, `${n}3`, `${n}1X`]);
    expect(pv.body.quotes.map((q: { row: number; skuCode: string; existingMaterial: boolean }) => [q.row, q.skuCode, q.existingMaterial])).toEqual([
      [2, `${n}1-${sup.code}`, false],
      [3, `${mat.code}-${other.code}`, true],
      [7, `${n}1X-${sup.code}`, false],
    ]);
    expect(pv.body.quotes[0]).toMatchObject({ priceCents: 850, taxRateBp: 1300, supplierName: sup.name });
    expect(pv.body.skipped).toEqual([expect.objectContaining({ row: 3, message: expect.stringContaining('报价照建') })]);
    const failed = Object.fromEntries(pv.body.failed.map((f: { row: number; message: string }) => [f.row, f.message]));
    expect(Object.keys(failed).map(Number)).toEqual([4, 6, 8]);
    expect(failed[4]).toContain('单价');
    expect(failed[6]).toContain('NOPE');
    expect(failed[8]).toContain('有效期');

    const ap = await api(ctx.app, buyer, 'POST', '/api/inventory/material-imports', { ...csv(rows), clientKey: randomUUID(), submitQuotes: true });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ createdCount: 3, quoteCount: 3, quoteSubmitted: true, quoteLost: [] });
    const fresh = await skuOf(`${n}1-${sup.code}`);
    const [newMat] = await ctx.sql<{ id: number }[]>`SELECT id FROM materials WHERE code = ${`${n}1`}`;
    expect(fresh).toMatchObject({ status: 'pending', unit: '箱', priceCents: 850, taxRateBp: 1300, materialId: newMat!.id, supplierId: sup.id });
    expect(await skuOf(`${mat.code}-${other.code}`)).toMatchObject({ status: 'pending', unit: mat.unit, materialId: mat.id });
    expect(await ctx.sql`SELECT 1 FROM materials WHERE code IN (${`${n}2`}, ${`${n}4`}, ${`${n}5`})`).toHaveLength(0);
  });
  await step('这一家已有这样物品的报价：只提醒、不重复建；不勾提交审核建成草稿；表里同一样物品同一家重复的后一行有问题', async () => {
    const n = `R${Date.now() % 1_000_000_000}`;
    const rows = [
      `${mat.code},,,,,${other.code},9.5,,,${valid}`, // 第 2 行：上一条已经建了 → 提醒，不建
      `${n}1,新的一样,个,,,${other.code},3,,,${valid}`, // 第 3 行：草稿
      `${n}1,新的一样,个,,,${other.code},3,,,${valid}`, // 第 4 行：编码与第 3 行重复
    ];
    const pv = await api(ctx.app, buyer, 'POST', '/api/inventory/material-imports/preview', csv(rows, 'r.csv'));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.quotes.map((q: { row: number }) => q.row)).toEqual([3]);
    expect(pv.body.warnings).toEqual([expect.objectContaining({ row: 2, message: expect.stringContaining('不重复建') })]);
    expect(pv.body.failed.map((f: { row: number }) => f.row)).toEqual([4]);
    const ap = await api(ctx.app, buyer, 'POST', '/api/inventory/material-imports', { ...csv(rows, 'r.csv'), clientKey: randomUUID() });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ createdCount: 1, quoteCount: 1, quoteSubmitted: false });
    expect(await skuOf(`${n}1-${other.code}`)).toMatchObject({ status: 'draft' });
  });
  await step('报价那几列的公式坏了：新物品那一行不建；已有的物品不改、报价不建，都写明是公式坏了', async () => {
    const n = `F${Date.now() % 1_000_000_000}`;
    const rows = [`${n}1,报价坏了,个,,,${sup.code},#REF!,,,${valid}`, `${mat.code},,,,,${sup.code},#REF!,,,#N/A`];
    const pv = await api(ctx.app, buyer, 'POST', '/api/inventory/material-imports/preview', csv(rows, 'f.csv'));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect([pv.body.ready, pv.body.quotes, pv.body.skipped]).toEqual([[], [], []]);
    const said = pv.body.failed.map((f: { message: string }) => f.message);
    expect(said[0]).toBe('未税单价（元）的公式坏了，表里是 #REF!');
    expect(said[1]).toMatch(/资料不改；未税单价（元）的公式坏了，表里是 #REF!；价格有效期至的公式坏了，表里是 #N\/A$/);
    // 没有单价那一列的不算带报价：供应商那几列坏了也不管
    const plain = await api(ctx.app, buyer, 'POST', '/api/inventory/material-imports/preview', { ...csv([]), csv: `编码,名称,库存单位,供应商名称\n${n}2,不带报价,个,#N/A` });
    expect(plain.body).toMatchObject({ failed: [], formulaErrors: [], ready: [{ code: `${n}2` }] });
  });
  await step('ERP 没开采购商城：带报价的表整份拒绝，删掉报价几列照常导物品', async () => {
    const [before] = await ctx.sql<{ value: Record<string, boolean> }[]>`SELECT value FROM settings WHERE key = 'erp_modules'`;
    await ctx.sql`UPDATE settings SET value = ${ctx.sql.json({ ...before!.value, shop: false })} WHERE key = 'erp_modules'`;
    try {
      const n = `S${Date.now() % 1_000_000_000}`;
      const pv = await api(ctx.app, buyer, 'POST', '/api/inventory/material-imports/preview', csv([`${n}1,带报价,个,,,${sup.code},3,,,${valid}`], 's.csv'));
      expect(pv.status).toBe(422);
      expect(pv.body.error.code).toBe('IMPORT_QUOTE_FORBIDDEN');
      // 报价几列空着的不算带报价
      const plain = await api(ctx.app, buyer, 'POST', '/api/inventory/material-imports/preview', csv([`${n}2,不带报价,个,,,,,,,`], 's2.csv'));
      expect(plain.status, JSON.stringify(plain.body)).toBe(200);
      expect(plain.body.ready).toHaveLength(1);
    } finally {
      await ctx.sql`UPDATE settings SET value = ${ctx.sql.json(before!.value)} WHERE key = 'erp_modules'`;
    }
  });
});

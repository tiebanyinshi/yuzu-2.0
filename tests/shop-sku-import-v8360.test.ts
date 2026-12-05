// 8.3.60 采购商城 SKU 批量导入（店主 2026-12-05，docs/MALL_V8132.md 第 6 节）：
//   · 模板能下载、原样导入认得出表头（示例行物料不存在，有问题不建）；只有「采购管理」能导入
//   · 预览逐行校验：编码已有跳过；物料 / 供应商按编码或名称找，停用、找不到、重名有问题；单价、税率、日期、门店、编码重复；过期与供应商未准入只提醒
//   · 写入建成草稿（报价单位照物料现在的采购单位抄），勾了「提交审核」建成待审核；同一个文件只写一次；同一个操作编号重提拿回原来那次

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shiftDate } from '../src/shared/labels';
import { todayIn } from '../src/server/modules/inventory/common';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { api, login, setup, type TestContext } from './helpers';

let ctx: TestContext;
let boss: string;
let buyer: string;
let today: string;
let store: { id: number; name: string; code: string };
let mat: { code: string; name: string; unit: string };
let sup: { code: string; name: string };

const header = 'SKU编码,物料编码,物料名称,供应商编码,供应商名称,未税单价（元）,税率（%）,起订量,交期（天）,运费（元）,价格有效期至,适用门店,备注';
const file = (rows: string[], name = 'sku.csv') => ({ fileName: name, csv: [header, ...rows].join('\n'), encoding: 'UTF-8' });

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  expect((await seedInventoryDemo(ctx.sql, ctx.config)).skipped).toBe(false);
  boss = await login(ctx.app, 'linlan', 'yuzu2026');
  buyer = await login(ctx.app, 'zhouyi', 'yuzu2026');
  store = (await ctx.sql<{ id: number; name: string; code: string }[]>`SELECT id, name, code FROM stores ORDER BY id LIMIT 1`)[0]!;
  mat = (await ctx.sql<{ code: string; name: string; unit: string }[]>`SELECT code, name, purchase_unit AS unit FROM materials WHERE code = 'M016'`)[0]!;
  sup = (await ctx.sql<{ code: string; name: string }[]>`SELECT code, name FROM suppliers WHERE code = 'S004'`)[0]!;
  await ctx.sql`UPDATE suppliers SET admission = 'approved' WHERE code = 'S004'`;
}, 120_000);
afterAll(async () => ctx?.close());

describe('SKU 批量导入', () => {
  it('模板能下载、原样导入认得出表头；没有「采购管理」的不能导入', async () => {
    const t = await ctx.app.inject({ method: 'GET', url: '/api/erp/shop/sku-imports/template', headers: { cookie: buyer } });
    expect(t.statusCode).toBe(200);
    const pv = await api(ctx.app, buyer, 'POST', '/api/erp/shop/sku-imports/preview', { fileName: 't.xlsx', xlsxBase64: t.rawPayload.toString('base64') });
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.rowCount).toBe(2);
    const keeper = await login(ctx.app, 'lixiao', 'yuzu2026');
    expect((await api(ctx.app, keeper, 'POST', '/api/erp/shop/sku-imports/preview', file([`X1,${mat.code},,${sup.code},,10,,,,,2027-01-01,,`]))).status).toBe(403);
  });

  it('预览逐行校验；写入建成草稿，报价单位照物料抄；同一个文件只写一次', async () => {
    const valid = shiftDate(today, 180);
    const rows = [
      `IMP-001,${mat.code},,${sup.code},,8.5,13,100,5,0,${valid},,导入的`, // 第 2 行：能建
      `IMP-002,,${mat.name},,${sup.name},9,9%,,,,${valid.replace(/-/g, '/')},${store.name},`, // 第 3 行：按名称、门店名
      `IMP-003,NOPE,,${sup.code},,9,,,,,${valid},,`, // 第 4 行：物料不存在
      `IMP-004,${mat.code},,${sup.code},,0,,,,,${valid},,`, // 第 5 行：单价 0
      `IMP-005,${mat.code},,${sup.code},,9,7,,,,${valid},,`, // 第 6 行：税率不在几档里
      `IMP-006,${mat.code},,${sup.code},,9,,,,,明年,,`, // 第 7 行：日期不对
      `IMP-007,${mat.code},,${sup.code},,9,,,,,${valid},不存在的店,`, // 第 8 行：门店不对
      `IMP-001,${mat.code},,${sup.code},,9,,,,,${valid},,`, // 第 9 行：编码与第 2 行重复
      `IMP-008,${mat.code},,${sup.code},,9,,,,,${shiftDate(today, -1)},,`, // 第 10 行：已过期，只提醒
    ];
    const pv = await api(ctx.app, buyer, 'POST', '/api/erp/shop/sku-imports/preview', file(rows));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.ready.map((r: { skuCode: string }) => r.skuCode)).toEqual(['IMP-001', 'IMP-002', 'IMP-008']);
    expect(pv.body.ready[0]).toMatchObject({ unit: mat.unit, priceCents: 850, taxRateBp: 1300 });
    expect(pv.body.ready[1]).toMatchObject({ priceCents: 900, taxRateBp: 900 });
    const failed = Object.fromEntries(pv.body.failed.map((f: { row: number; message: string }) => [f.row, f.message]));
    expect(Object.keys(failed).map(Number)).toEqual([4, 5, 6, 7, 8, 9]);
    expect(failed[4]).toContain('NOPE');
    expect(failed[5]).toContain('单价');
    expect(failed[6]).toContain('税率');
    expect(failed[7]).toContain('价格有效期');
    expect(failed[8]).toContain('不存在的店');
    expect(failed[9]).toContain('第 2 行重复');
    expect(pv.body.warnings).toEqual([expect.objectContaining({ row: 10, message: expect.stringContaining('已过') })]);

    const key = randomUUID();
    const ap = await api(ctx.app, buyer, 'POST', '/api/erp/shop/sku-imports', { ...file(rows), clientKey: key });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ createdCount: 3, submitted: false, rowCount: 9 });
    const made = await ctx.sql<{ skuCode: string; status: string; unit: string; moqMilli: number; leadDays: number; storeIds: number[]; note: string }[]>`
      SELECT sku_code, status, unit, moq_milli, lead_days, store_ids, note FROM mall_skus WHERE sku_code LIKE 'IMP-%' ORDER BY sku_code`;
    expect(made.map((m) => [m.skuCode, m.status])).toEqual([
      ['IMP-001', 'draft'],
      ['IMP-002', 'draft'],
      ['IMP-008', 'draft'],
    ]);
    expect(made[0]).toMatchObject({ unit: mat.unit, moqMilli: 100_000, leadDays: 5, note: '导入的' });
    expect(made[1]!.storeIds.map(Number)).toEqual([Number(store.id)]);
    expect(made[1]).toMatchObject({ moqMilli: 1000, leadDays: 3 });

    // 同一个编号重提：拿回原来那次；同一个文件换编号：只返回原来那次，不再建
    const again = await api(ctx.app, buyer, 'POST', '/api/erp/shop/sku-imports', { ...file(rows), clientKey: key });
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    const dup = await api(ctx.app, buyer, 'POST', '/api/erp/shop/sku-imports', { ...file(rows), clientKey: randomUUID() });
    expect(dup.body).toMatchObject({ replayed: true, import: { id: ap.body.import.id } });
    // 再导一次同样的编码：都跳过
    const pv2 = await api(ctx.app, buyer, 'POST', '/api/erp/shop/sku-imports/preview', file([`IMP-001,${mat.code},,${sup.code},,8.5,,,,,${valid},,`], 'again.csv'));
    expect(pv2.body.ready).toEqual([]);
    expect(pv2.body.skipped).toEqual([expect.objectContaining({ row: 2, skuCode: 'IMP-001' })]);

    const list = await api(ctx.app, buyer, 'GET', '/api/erp/shop/sku-imports');
    expect(list.body[0]).toMatchObject({ id: ap.body.import.id, createdCount: 3 });
  });

  it('勾了「提交审核」建成待审核，审核人照常能批上架', async () => {
    const ap = await api(ctx.app, buyer, 'POST', '/api/erp/shop/sku-imports', {
      ...file([`IMP-101,${mat.code},,${sup.code},,12,,,,,${shiftDate(today, 90)},,`], 'submit.csv'),
      clientKey: randomUUID(),
      submit: true,
    });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(ap.body.import).toMatchObject({ createdCount: 1, submitted: true });
    const [k] = await ctx.sql<{ id: number; status: string; submittedBy: number | null }[]>`SELECT id, status, submitted_by FROM mall_skus WHERE sku_code = 'IMP-101'`;
    expect(k).toMatchObject({ status: 'pending' });
    expect(k!.submittedBy).not.toBeNull();
    const ok = await api(ctx.app, boss, 'POST', `/api/erp/shop/skus/${k!.id}/approve`, {});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('approved');
  });
});

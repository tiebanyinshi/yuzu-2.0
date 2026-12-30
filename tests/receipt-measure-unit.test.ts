// 库管收货的计量方式加「自定义单位」（店主 2026-12-13「库管收货分类单位需要支持选择按台数、按重量，或者自定义填写单位收货」，
// docs/ERP_SUPPLY_1209.md 第 24 节，迁移 953、954）：
//   · 自定义单位（custom）要带单位名称与「1 个单位折合多少库存单位」；按重量（weight）在库存单位不是重量单位时要带一个重量单位与换算；按台 / 件数（count）不带
//   · 数量照旧按库存单位传、按库存单位入账；单位与换算记在行上、读得回，生效后不能改
//   · 不带这两项的请求，摘要与升级前一样（结果待确认的旧请求原样重提认得出）

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { todayIn } from '../src/server/modules/inventory/common';
import { docRequestHashes, parseDocRequest } from '../src/server/modules/inventory/docs';
import { receiptMeasureText } from '../src/shared/inventory';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, useLegacyQuoteThreshold, milli as q } from './helpers';

let ctx: TestContext;
let keeper: string;
let today: string;
let supplierId: number;

let seq = 0;
async function material(over: Record<string, unknown> = {}) {
  const m = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
    code: `MU${++seq}${Date.now() % 10000}`,
    name: `点数物料${seq}`,
    inventoryUnit: '条',
    purchaseUnit: '箱',
    purchaseFactorMilli: q(100),
    refPriceCents: 5000,
    ...over,
  });
  expect(m.status, JSON.stringify(m.body)).toBe(201);
  return m.body as { id: number };
}

/** 按采购单收货一行（点数单位在收货行上独立记录） */
async function receive(materialId: number, line: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const po = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
    clientKey: randomUUID(),
    supplierId,
    orderDate: today,
    approveNow: true,
    lines: [{ materialId, purchaseQtyMilli: q(2), priceCents: 5000 }],
  });
  expect(po.status, JSON.stringify(po.body)).toBe(201);
  return api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
    clientKey: randomUUID(),
    docDate: today,
    docType: 'receipt',
    supplierId,
    purchaseOrderId: po.body.po.id,
    lines: [{ materialId, poLineId: po.body.po.lines[0].id, deliveredMilli: q(40), acceptedMilli: q(40), ...line }],
    ...extra,
  });
}

const stockOf = async (id: number) => Number((await ctx.sql<{ stockMilli: number }[]>`SELECT stock_milli FROM materials WHERE id = ${id}`)[0]!.stockMilli);

beforeAll(async () => {
  ctx = await setup();
  await useLegacyQuoteThreshold(ctx);
  today = todayIn(ctx.config.timezone);
  await createStaff(ctx.sql, { username: 'keeper', displayName: '物资小林', role: 'backoffice', duties: ['stock'], password: PASSWORD, mustChangePassword: false });
  keeper = await login(ctx.app, 'keeper');
  const s = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'S001', name: '合成供应商' });
  supplierId = s.body.find((x: { code: string }) => x.code === 'S001').id;
});
afterAll(async () => ctx?.close());

test('收货按自定义单位点数', async ({ step }) => {
  await step('自定义单位：带单位与换算，按库存单位入库，读得回；生效后不能改单位与换算', async () => {
    const m = await material();
    // 点了 2 包、1 包 = 20 条：按 40 条入库
    const r = await receive(m.id, { measure: 'custom', measureUnit: '包', measureFactorMilli: q(20) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.doc.status).toBe('confirmed');
    expect(r.body.doc.lines[0]).toMatchObject({ measure: 'custom', measureUnit: '包', measureFactorMilli: q(20), qtyMilli: q(40), deliveredMilli: q(40), inventoryUnit: '条' });
    expect(await stockOf(m.id)).toBe(q(40));
    const read = (await api(ctx.app, keeper, 'GET', `/api/inventory/docs/${r.body.doc.id}`)).body;
    expect(read.lines[0]).toMatchObject({ measure: 'custom', measureUnit: '包', measureFactorMilli: q(20) });
    const lineId = r.body.doc.lines[0].id;
    await expect(ctx.sql`UPDATE inv_doc_lines SET measure_unit = '托' WHERE id = ${lineId}`).rejects.toThrow('已生效单据的明细不可修改');
    await expect(ctx.sql`UPDATE inv_doc_lines SET measure_factor_milli = 1000 WHERE id = ${lineId}`).rejects.toThrow('已生效单据的明细不可修改');
  });
  await step('按重量：库存单位不是重量单位的要选重量单位并填换算；库存单位本身是重量单位的不用，也可以换一个重量单位点', async () => {
    const towels = await material();
    const bare = await receive(towels.id, { measure: 'weight' });
    expect(bare.status, JSON.stringify(bare.body)).toBe(422);
    expect(bare.body.error.code).toBe('MEASURE_NOT_WEIGHT');
    const notWeight = await receive(towels.id, { measure: 'weight', measureUnit: '包', measureFactorMilli: q(20) });
    expect(notWeight.body.error.code).toBe('MEASURE_NOT_WEIGHT');
    // 1 kg 折合 4 条：点了 10 kg，按 40 条入库
    const byKg = await receive(towels.id, { measure: 'weight', measureUnit: 'kg', measureFactorMilli: q(4) });
    expect(byKg.status, JSON.stringify(byKg.body)).toBe(201);
    expect(byKg.body.doc.lines[0]).toMatchObject({ measure: 'weight', measureUnit: 'kg', measureFactorMilli: q(4), qtyMilli: q(40) });
    expect(await stockOf(towels.id)).toBe(q(40));

    const meat = await material({ inventoryUnit: 'kg', decimals: 2, purchaseUnit: '箱', purchaseFactorMilli: q(10), weighed: true });
    const native = await receive(meat.id, { deliveredMilli: q(12.35), acceptedMilli: q(12.35), measure: 'weight' });
    expect(native.status, JSON.stringify(native.body)).toBe(201);
    expect(native.body.doc.lines[0]).toMatchObject({ measure: 'weight', measureUnit: null, measureFactorMilli: null, qtyMilli: q(12.35) });
    // 按斤点：1 斤 = 0.5 kg，点了 25 斤，按 12.5 kg 入库
    const byJin = await receive(meat.id, { deliveredMilli: q(12.5), acceptedMilli: q(12.5), measure: 'weight', measureUnit: '斤', measureFactorMilli: 500 });
    expect(byJin.status, JSON.stringify(byJin.body)).toBe(201);
    expect(byJin.body.doc.lines[0]).toMatchObject({ measure: 'weight', measureUnit: '斤', measureFactorMilli: 500, qtyMilli: q(12.5) });
  });
  await step('不合规矩的拒绝：自定义没填全、按台 / 件数带了单位、单位与库存单位一样、单位太长、换算不是正数、没选计量方式却带单位', async () => {
    const m = await material();
    const code = async (line: Record<string, unknown>) => {
      const r = await receive(m.id, line);
      return [r.status, r.body.error?.code];
    };
    expect(await code({ measure: 'custom' })).toEqual([422, 'MEASURE_UNIT_REQUIRED']);
    expect(await code({ measure: 'custom', measureUnit: '包' })).toEqual([422, 'MEASURE_UNIT_REQUIRED']);
    expect(await code({ measure: 'custom', measureFactorMilli: q(20) })).toEqual([422, 'MEASURE_UNIT_REQUIRED']);
    expect(await code({ measure: 'count', measureUnit: '包', measureFactorMilli: q(20) })).toEqual([422, 'MEASURE_UNIT_NOT_ALLOWED']);
    expect(await code({ measure: 'custom', measureUnit: '条', measureFactorMilli: q(20) })).toEqual([422, 'MEASURE_UNIT_SAME']);
    expect((await receive(m.id, { measure: 'custom', measureUnit: '一二三四五六七八九', measureFactorMilli: q(20) })).status).toBe(400);
    expect((await receive(m.id, { measure: 'custom', measureUnit: '包', measureFactorMilli: 0 })).status).toBe(400);
    expect((await receive(m.id, { measureUnit: '包', measureFactorMilli: q(20) })).status).toBe(400);
    // 一行都没入库
    expect(await stockOf(m.id)).toBe(0);
  });
  await step('数据库约束兜底：自定义必须有单位与换算，有单位就要有换算，按台 / 件数不能带单位', async () => {
    const m = await material();
    const d = await receive(m.id, { measure: 'custom', measureUnit: '包', measureFactorMilli: q(20) }, { action: 'save' });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(d.body.doc.status).toBe('draft');
    const lineId = d.body.doc.lines[0].id;
    const ck = 'inv_doc_lines_measure_unit_ck';
    await expect(ctx.sql`UPDATE inv_doc_lines SET measure_unit = NULL, measure_factor_milli = NULL WHERE id = ${lineId}`).rejects.toThrow(ck);
    await expect(ctx.sql`UPDATE inv_doc_lines SET measure_factor_milli = NULL WHERE id = ${lineId}`).rejects.toThrow(ck);
    await expect(ctx.sql`UPDATE inv_doc_lines SET measure_factor_milli = 0 WHERE id = ${lineId}`).rejects.toThrow(ck);
    await expect(ctx.sql`UPDATE inv_doc_lines SET measure = 'count' WHERE id = ${lineId}`).rejects.toThrow(ck);
    await expect(ctx.sql`UPDATE inv_doc_lines SET measure = NULL WHERE id = ${lineId}`).rejects.toThrow(ck);
    await expect(ctx.sql`UPDATE inv_doc_lines SET measure = 'other' WHERE id = ${lineId}`).rejects.toThrow('inv_doc_lines_measure_ck');
    // 草稿改成别的单位可以（还没生效）
    const put = await api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${d.body.doc.id}`, {
      docDate: today,
      docType: 'receipt',
      supplierId,
      purchaseOrderId: d.body.doc.purchaseOrder.id,
      action: 'save',
      lines: [{ materialId: m.id, poLineId: d.body.doc.lines[0].poLineId, deliveredMilli: q(60), acceptedMilli: q(60), measure: 'custom', measureUnit: '托', measureFactorMilli: q(30) }],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.lines[0]).toMatchObject({ measure: 'custom', measureUnit: '托', measureFactorMilli: q(30), qtyMilli: q(60) });
  });
});

test('兼容与写法', async ({ step }) => {
  await step('没带点数单位的收货请求，摘要与升级前（没有这两个字段）一样；带了的不一样', () => {
    const raw = {
      clientKey: randomUUID(),
      docType: 'receipt',
      docDate: today,
      supplierId: 1,
      purchaseOrderId: 2,
      lines: [{ materialId: 3, poLineId: 4, deliveredMilli: q(1), acceptedMilli: q(1), measure: 'count' }],
    };
    const { body, meta } = parseDocRequest(raw);
    const b = body as typeof body & { lines: { measureUnit?: unknown; measureFactorMilli?: unknown }[] };
    const pre = { ...b, lines: b.lines.map(({ measureUnit: _u, measureFactorMilli: _f, ...l }) => l) } as unknown as typeof body;
    expect(docRequestHashes(body, meta)).toEqual(docRequestHashes(pre, meta));
    const custom = parseDocRequest({ ...raw, lines: [{ ...raw.lines[0]!, measure: 'custom', measureUnit: '包', measureFactorMilli: q(20) }] });
    expect(docRequestHashes(custom.body, custom.meta).requestHash).not.toBe(docRequestHashes(body, meta).requestHash);
  });
  await step('计量方式写给人看的说法：按台 / 件数带库存单位，按重量与自定义带点数用的单位', () => {
    expect(receiptMeasureText('count', '台')).toBe('按台数');
    expect(receiptMeasureText('count', '瓶')).toBe('按瓶数');
    expect(receiptMeasureText('count', 'kg')).toBe('按件数');
    expect(receiptMeasureText('count', '标准箱')).toBe('按件数');
    expect(receiptMeasureText('weight', 'kg')).toBe('按重量（kg）');
    expect(receiptMeasureText('weight', '台', '斤')).toBe('按重量（斤）');
    expect(receiptMeasureText('custom', '条', '包')).toBe('自定义单位（包）');
  });
});

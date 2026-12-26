// 8.3.12 ERP 物品档案（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）：
//   · FR-05 对外条形码：4–32 位字母数字横线；不能重复（BARCODE_EXISTS）；修改不带这个字段保持原样，传空清掉；与内部编码指同一样物料
//   · FR-06 收货单到货日期：选填、与入库日期分开记，不能晚于入库日期（ARRIVED_AFTER_DOC），详情读回
//   · FR-01 有效期选填：不管效期的物料入库时填了有效期，库存卡「剩下的批次」里能看到；不填照常入库；非法日期拒收
//   · 升级前提交、结果待确认的收货单原样重提：没填到货日期的请求摘要与升级前一样（Codex 审查 1f74f86）
//   · 库存卡的封面图走库存自己的接口（不靠采购商城模块）；只给挂在物料上的图

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { todayIn } from '../src/server/modules/inventory/common';
import { docRequestHashes, parseDocRequest } from '../src/server/modules/inventory/docs';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, useLegacyQuoteThreshold, milli as q } from './helpers';

let ctx: TestContext;
let keeper: string;
let today: string;
let supplierId: number;
let buyerId: number;
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function material(code: string, over: Record<string, unknown> = {}) {
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
    code,
    name: `测试物料${code}`,
    inventoryUnit: '瓶',
    purchaseUnit: '箱',
    purchaseFactorMilli: q(12),
    ...over,
  });
  return res;
}

async function approvedPo(materialId: number) {
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
    clientKey: randomUUID(),
    supplierId,
    orderDate: today,
    approveNow: true,
    lines: [{ materialId, purchaseQtyMilli: q(10), priceCents: 2400 }],
  });
  if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.po as { id: number; lines: { id: number; materialId: number }[] };
}

const receipt = (po: { id: number; lines: { id: number; materialId: number }[] }, line: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
    clientKey: randomUUID(),
    docDate: today,
    docType: 'receipt',
    supplierId,
    purchaseOrderId: po.id,
    coAcceptorId: buyerId,
    lines: [{ materialId: po.lines[0]!.materialId, poLineId: po.lines[0]!.id, deliveredMilli: q(24), acceptedMilli: q(24), ...line }],
    ...extra,
  });

beforeAll(async () => {
  ctx = await setup();
  await useLegacyQuoteThreshold(ctx);
  today = todayIn(ctx.config.timezone);
  await createStaff(ctx.sql, { username: 'keeper', displayName: '物资小林', role: 'backoffice', duties: ['stock'], password: PASSWORD, mustChangePassword: false });
  buyerId = await createStaff(ctx.sql, { username: 'buyer1', displayName: '采购小陈', role: 'backoffice', duties: ['purchase'], password: PASSWORD, mustChangePassword: false });
  keeper = await login(ctx.app, 'keeper');
  const s = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'S001', name: '合成供应商' });
  supplierId = s.body.find((x: { code: string }) => x.code === 'S001').id;
});
afterAll(async () => ctx.close());

describe('FR-05 对外条形码', () => {
  it('保存、读回；格式不对拒绝；重复的拒绝；修改不带保持原样、传空清掉', async () => {
    const a = await material('B001', { barcode: ' 6901234567892 ' });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.barcode).toBe('6901234567892');
    expect((await material('B002', { barcode: '12' })).status).toBe(400);
    expect((await material('B003', { barcode: '69012 345' })).status).toBe(400);
    const dup = await material('B004', { barcode: '6901234567892' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('BARCODE_EXISTS');
    // 没填条形码的可以有很多
    expect((await material('B005')).body.barcode).toBeNull();
    expect((await material('B006')).body.barcode).toBeNull();

    const put = (body: Record<string, unknown>) =>
      api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${a.body.id}`, { code: 'B001', name: '测试物料B001', inventoryUnit: '瓶', purchaseUnit: '箱', purchaseFactorMilli: q(12), ...body });
    expect((await put({})).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/inventory/materials/${a.body.id}`)).body.barcode).toBe('6901234567892');
    expect((await put({ barcode: 'ABC-1234' })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/inventory/materials/${a.body.id}`)).body.barcode).toBe('ABC-1234');
    // 换下来的旧条码别的物料可以用
    expect((await material('B007', { barcode: '6901234567892' })).status).toBe(201);
    expect((await put({ barcode: '' })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/inventory/materials/${a.body.id}`)).body.barcode).toBeNull();
  });
});

describe('FR-06 到货日期、FR-01 有效期选填', () => {
  it('到货日期选填、读回；晚于入库日期拒绝；不管效期的物料填了有效期，库存卡看得到；不填照常入库；日期格式不对拒绝', async () => {
    const m = (await material('E001', { barcode: 'E001-CODE' })).body as { id: number; expiryTracked: boolean };
    expect(m.expiryTracked).toBe(false);
    const po = await approvedPo(m.id);

    const late = await receipt(po, {}, { arrivedOn: shift(today, 1) });
    expect(late.body.error.code).toBe('ARRIVED_AFTER_DOC');
    expect((await receipt(po, { expiresOn: '2026-13-45' })).status).toBe(400);

    const yesterday = shift(today, -1);
    const plain = await receipt(po, {}, { arrivedOn: yesterday });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    const got = (await api(ctx.app, ctx.owner, 'GET', `/api/inventory/docs/${plain.body.doc.id}`)).body;
    expect(got.arrivedOn).toBe(yesterday);
    expect(got.docDate).toBe(today);

    const expires = shift(today, 20);
    const dated = await receipt(po, { expiresOn: expires, batchNo: 'L2026' });
    expect(dated.status, JSON.stringify(dated.body)).toBe(201);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/inventory/docs/${dated.body.doc.id}`)).body.arrivedOn).toBeNull();

    const card = (await api(ctx.app, ctx.owner, 'GET', `/api/inventory/materials/${m.id}/card`)).body;
    expect(card.material.barcode).toBe('E001-CODE');
    // 先进先出：后收的那 24 瓶有有效期，先收的没填（不列）
    expect(card.expiryLots).toEqual([expect.objectContaining({ expiresOn: expires, remainingMilli: q(24), daysLeft: 20, batchNo: 'L2026' })]);
    // 快过期批次报表也带上不管效期、但填过有效期的物料
    const lots = (await api(ctx.app, ctx.owner, 'GET', '/api/inventory/expiry-lots')).body as { materialId: number }[];
    expect(lots.some((l) => l.materialId === m.id)).toBe(true);
  });
});

test('兼容与图片', async ({ step }) => {
  await step('没填到货日期的收货请求，摘要与升级前（没有 arrivedOn 这个字段）一样；填了的不一样', () => {
    const raw = { clientKey: randomUUID(), docType: 'receipt', docDate: today, supplierId: 1, purchaseOrderId: 2, lines: [{ materialId: 3, poLineId: 4, deliveredMilli: q(1), acceptedMilli: q(1) }] };
    const { body, meta } = parseDocRequest(raw);
    const { arrivedOn: _gone, ...pre } = body as typeof body & { arrivedOn?: string | null };
    expect(docRequestHashes(body, meta)).toEqual(docRequestHashes(pre as typeof body, meta));
    const dated = parseDocRequest({ ...raw, arrivedOn: today });
    expect(docRequestHashes(dated.body, dated.meta).requestHash).not.toBe(docRequestHashes(body, meta).requestHash);
  });
  await step('库存卡的封面图：管库存的人从库存接口取得到；没挂在物料上的图取不到', async () => {
    const m = (await material('IMG1')).body as { id: number };
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const img = (await api(ctx.app, ctx.owner, 'POST', '/api/erp/images', { mime: 'image/png', data: PNG })).body as { id: number };
    expect((await api(ctx.app, keeper, 'GET', `/api/inventory/material-images/${img.id}`)).status).toBe(404);
    const set = await api(ctx.app, ctx.owner, 'PUT', `/api/erp/shop/materials/${m.id}/images`, { clientKey: randomUUID(), imageIds: [img.id], expectedImageIds: [] });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/inventory/materials/${m.id}`)).body.coverImageId).toBe(img.id);
    const got = await api(ctx.app, keeper, 'GET', `/api/inventory/material-images/${img.id}`);
    expect(got.status).toBe(200);
  });
});

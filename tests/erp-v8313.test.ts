// 8.3.13 ERP V1.1（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）：
//   · FR-07 收货验收拍照：门店规则「确认收货至少几张验收照片」默认 1；照片先传到 /api/inventory/receipt-photos（仓管、采购能传，只能交自己传的），随收货单一起交，挂成附件；
//     不够的确认收货拒绝（RECEIPT_PHOTOS_REQUIRED），照片不存在拒绝；规则设成 0 可以免拍
//   · FR-02 收货按重量或数量登记：按数量要整数（MEASURE_COUNT_INTEGER）；按重量要库存单位是重量单位（MEASURE_NOT_WEIGHT）；记下、读回；不填按物料推断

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
// 1×1 的 PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function photo(cookie: string) {
  const r = await api(ctx.app, cookie, 'POST', '/api/inventory/receipt-photos', { mime: 'image/png', data: PNG });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as number;
}

let seq = 0;
async function po(over: Record<string, unknown> = {}) {
  const m = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', {
    code: `P${++seq}${Date.now() % 10000}`,
    name: '验收物料',
    inventoryUnit: '瓶',
    purchaseUnit: '箱',
    purchaseFactorMilli: q(12),
    ...over,
  });
  if (m.status !== 201) throw new Error(JSON.stringify(m.body));
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
    clientKey: randomUUID(),
    supplierId,
    orderDate: today,
    approveNow: true,
    lines: [{ materialId: m.body.id, purchaseQtyMilli: q(10), priceCents: 2400 }],
  });
  return res.body.po as { id: number; lines: { id: number; materialId: number }[] };
}

const receipt = (p: { id: number; lines: { id: number; materialId: number }[] }, extra: Record<string, unknown> = {}) =>
  api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
    clientKey: randomUUID(),
    docDate: today,
    docType: 'receipt',
    supplierId,
    purchaseOrderId: p.id,
    coAcceptorId: buyerId,
    lines: [{ materialId: p.lines[0]!.materialId, poLineId: p.lines[0]!.id, deliveredMilli: q(12), acceptedMilli: q(12) }],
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
  // 用例的公共设置里关掉了（免拍）；这里按默认要 1 张
  await ctx.sql`UPDATE settings SET value = '1'::jsonb WHERE key = 'receipt_photos_min'`;
});
afterAll(async () => ctx.close());

describe('FR-07 收货验收拍照', () => {
  it('默认至少 1 张：没拍照不能确认收货；仓管先传照片再随单交，挂成附件；照片不存在拒绝；设成 0 可以免拍', async () => {
    const p = await po();
    const none = await receipt(p);
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('RECEIPT_PHOTOS_REQUIRED');
    expect((await ctx.sql`SELECT 1 FROM inv_docs WHERE doc_type = 'receipt'`).length).toBe(0);

    expect((await receipt(p, { photoImageIds: [999999] })).status).toBe(400);

    const id = await photo(keeper);
    const ok = await receipt(p, { photoImageIds: [id, id] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.doc.status).toBe('confirmed');
    const att = (await api(ctx.app, ctx.owner, 'GET', `/api/inventory/docs/${ok.body.doc.id}/attachments`)).body as { kind: string; name: string }[];
    expect(att).toEqual([expect.objectContaining({ kind: 'image', name: '验收照片' })]);

    await ctx.sql`UPDATE settings SET value = '0'::jsonb WHERE key = 'receipt_photos_min'`;
    const free = await receipt(p);
    expect(free.status, JSON.stringify(free.body)).toBe(201);
    await ctx.sql`UPDATE settings SET value = '1'::jsonb WHERE key = 'receipt_photos_min'`;
  });
});

test('FR-02 收货按重量或数量登记', async ({ step }) => {
  await step('按数量要整数；按重量要库存单位是重量单位；记下、读回；不填按物料推断', async () => {
    const img = await photo(keeper);
    const bottles = await po();
    const line = (p: typeof bottles, l: Record<string, unknown>) => receipt(p, { photoImageIds: [img], lines: [{ materialId: p.lines[0]!.materialId, poLineId: p.lines[0]!.id, ...l }] });
    const weightOnBottles = await line(bottles, { deliveredMilli: q(12), acceptedMilli: q(12), measure: 'weight' });
    expect(weightOnBottles.body.error.code).toBe('MEASURE_NOT_WEIGHT');
    // 库存单位允许小数的物料（如「升」）按数量登记也要整数
    const liters = await po({ inventoryUnit: '升', decimals: 1, purchaseUnit: '桶', purchaseFactorMilli: q(20) });
    const fraction = await line(liters, { deliveredMilli: q(12.5), acceptedMilli: q(12.5), measure: 'count' });
    expect(fraction.body.error.code, JSON.stringify(fraction.body)).toBe('MEASURE_COUNT_INTEGER');
    const counted = await line(bottles, { deliveredMilli: q(12), acceptedMilli: q(12), measure: 'count' });
    expect(counted.status, JSON.stringify(counted.body)).toBe(201);
    expect(counted.body.doc.lines[0].measure).toBe('count');
    // 不填：按物料推断（瓶 → 按数量）
    const legacy = await line(bottles, { deliveredMilli: q(12), acceptedMilli: q(12) });
    expect(legacy.body.doc.lines[0].measure).toBe('count');

    const meat = await po({ inventoryUnit: 'kg', decimals: 2, purchaseUnit: '箱', purchaseFactorMilli: q(10), weighed: true });
    const weighed = await line(meat, { deliveredMilli: q(12.35), acceptedMilli: q(12.35), measure: 'weight' });
    expect(weighed.status, JSON.stringify(weighed.body)).toBe(201);
    expect(weighed.body.doc.lines[0]).toMatchObject({ measure: 'weight', qtyMilli: q(12.35), inventoryUnit: 'kg' });
    // 称重的物料也能按数量（整数）登记
    expect((await line(meat, { deliveredMilli: q(10), acceptedMilli: q(10), measure: 'count' })).status).toBe(201);
  });
  await step('生效以后不能改计量方式（明细守护触发器，Codex 审查 b0dc8e4）', async () => {
    const p = await po();
    const r = await receipt(p, {
      photoImageIds: [await photo(keeper)],
      lines: [{ materialId: p.lines[0]!.materialId, poLineId: p.lines[0]!.id, deliveredMilli: q(12), acceptedMilli: q(12), measure: 'count' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const lineId = r.body.doc.lines[0].id;
    await expect(ctx.sql`UPDATE inv_doc_lines SET measure = 'weight' WHERE id = ${lineId}`).rejects.toThrow('已生效单据的明细不可修改');
  });
});

describe('验收照片走库存自己的接口（Codex 审查 b0dc8e4）', () => {
  it('采购模块停用时库管照样能传、能看、能随收货单交', async () => {
    const p = await po();
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/erp/modules', { modules: { purchasing: false } })).status).toBe(200);
    try {
      expect((await api(ctx.app, keeper, 'POST', '/api/erp/images', { mime: 'image/png', data: PNG })).body.error.code).toBe('ERP_MODULE_DISABLED');
      const up = await api(ctx.app, keeper, 'POST', '/api/inventory/receipt-photos', { mime: 'image/png', data: PNG });
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      expect(up.body.url).toBe(`/api/inventory/receipt-photos/${up.body.id}`);
      const img = await ctx.app.inject({ method: 'GET', url: up.body.url, headers: { cookie: keeper } });
      expect(img.statusCode).toBe(200);
      expect(img.headers['content-type']).toBe('image/png');
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/erp/modules', { modules: { purchasing: true } })).status).toBe(200);
    }
    const up = await api(ctx.app, keeper, 'POST', '/api/inventory/receipt-photos', { mime: 'image/png', data: PNG });
    const r = await receipt(p, { photoImageIds: [up.body.id] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    // 保存后附件的地址也是库存的看图接口（采购停用时照样看得到）
    expect(r.body.doc.attachments[0].url).toBe(`/api/inventory/receipt-photos/${up.body.id}`);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/erp/modules', { modules: { purchasing: false } })).status).toBe(200);
    try {
      expect((await ctx.app.inject({ method: 'GET', url: r.body.doc.attachments[0].url, headers: { cookie: keeper } })).statusCode).toBe(200);
    } finally {
      await api(ctx.app, ctx.owner, 'PUT', '/api/erp/modules', { modules: { purchasing: true } });
    }
    // 合同扫描件（scope = contract）就算是自己传的也不从这里给
    const [scan] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'keeper'`;
    const [contractImg] = await ctx.sql<
      { id: number }[]
    >`INSERT INTO erp_images (sha256, mime, data, size_bytes, created_by, scope) VALUES (${'e'.repeat(64)}, 'image/png', ${Buffer.from(PNG, 'base64')}, 70, ${scan!.id}, 'contract') RETURNING id`;
    expect((await ctx.app.inject({ method: 'GET', url: `/api/inventory/receipt-photos/${contractImg!.id}`, headers: { cookie: keeper } })).statusCode).toBe(404);
    // 不是自己传的、也没挂在收货单上的图，按编号看不到
    const [other] = await ctx.sql<
      { id: number }[]
    >`INSERT INTO erp_images (sha256, mime, data, size_bytes, created_by, scope) VALUES (${'f'.repeat(64)}, 'image/png', ${Buffer.from(PNG, 'base64')}, 70, ${buyerId}, 'general') RETURNING id`;
    expect((await ctx.app.inject({ method: 'GET', url: `/api/inventory/receipt-photos/${other!.id}`, headers: { cookie: keeper } })).statusCode).toBe(404);
    // 别人传的图不能按编号挂到自己的收货单上（Codex 安全审查 a094ce6）
    const stolen = await receipt(await po(), { photoImageIds: [other!.id] });
    expect(stolen.status).toBe(400);
    expect(await ctx.sql`SELECT 1 FROM inv_doc_attachments WHERE image_id = ${other!.id}`).toHaveLength(0);
    // 同一张图别人先传过（按内容去重拿到同一个编号）：自己经拍照接口传过就认
    const buyer = await login(ctx.app, 'buyer1');
    const shared = await api(ctx.app, buyer, 'POST', '/api/inventory/receipt-photos', { mime: 'image/png', data: PNG });
    expect(shared.body.id).toBe(up.body.id);
  });
});

describe('门店规则', () => {
  it('验收照片下限不能多于附件上限：一起改、分开改都核对（Codex 审查 e25a252）', async () => {
    const put = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', '/api/settings', body);
    expect((await put({ receiptAttachmentsMax: 1, receiptPhotosMin: 2 })).status).toBe(400);
    expect((await put({ receiptAttachmentsMax: 2, receiptPhotosMin: 2 })).status).toBe(200);
    expect((await put({ receiptAttachmentsMax: 1 })).status).toBe(400);
    expect((await put({ receiptPhotosMin: 3 })).status).toBe(400);
    expect((await put({ receiptAttachmentsMax: 10, receiptPhotosMin: 1 })).status).toBe(200);
  });
});

describe('兼容', () => {
  it('没传照片、没选计量方式的收货请求，摘要与升级前（没有这两个字段）一样：结果待确认的旧请求原样重提认得出', () => {
    const raw = { clientKey: randomUUID(), docType: 'receipt', docDate: today, supplierId: 1, purchaseOrderId: 2, lines: [{ materialId: 3, poLineId: 4, deliveredMilli: q(1), acceptedMilli: q(1) }] };
    const { body, meta } = parseDocRequest(raw);
    const b = body as typeof body & { photoImageIds?: number[]; lines: { measure?: unknown }[] };
    const { photoImageIds: _p, ...rest } = b;
    const pre = { ...rest, lines: b.lines.map(({ measure: _m, ...l }) => l) } as unknown as typeof body;
    expect(docRequestHashes(body, meta)).toEqual(docRequestHashes(pre, meta));
    const withPhoto = parseDocRequest({ ...raw, photoImageIds: [9] });
    expect(docRequestHashes(withPhoto.body, withPhoto.meta).requestHash).not.toBe(docRequestHashes(body, meta).requestHash);
  });
});

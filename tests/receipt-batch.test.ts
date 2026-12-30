// 收货一次验收几张采购单、逐行选入库仓库（店主 2026-12-12，docs/INBOUND.md 第 7 节，迁移 952）：
//   · 同一供应商的两张采购单一起验收：按「采购单 × 仓」拆成几张收货单、一起生效，各记各的采购单与到货，几张互相列出；
//   · 明细逐行选仓：总仓与部门小仓各进各的；采购单以外另加的行跟着同一个仓的那张采购单；
//   · 同一个操作编号原样重提返回同一批单据、查回也是整批；任何一张不过整次不保存（不留单据、不动库存）；
//   · 另加的物品在另一张采购单里、采购单行不在关联的采购单里、同一采购单行两行，都拒收并列出行号。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { CENTRAL_WAREHOUSE_ID } from '../src/shared/inventory';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, useLegacyQuoteThreshold, milli as q } from './helpers';

let ctx: TestContext;
let keeper: string;
let today: string;
let supplierId: number;
let otherSupplierId: number;
let deptWarehouseId: number;
const mats: { id: number }[] = [];

const stock = async (id: number) => Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM materials WHERE id = ${id}`)[0]!.s);
const deptStock = async (id: number) =>
  Number((await ctx.sql<{ s: number }[]>`SELECT coalesce((SELECT stock_milli FROM warehouse_stock WHERE warehouse_id = ${deptWarehouseId} AND material_id = ${id}), 0) AS s`)[0]!.s);
const receiptCount = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM inv_docs WHERE doc_type = 'receipt'`)[0]!.n);

// 参考价（店主 2026-12-13 起库管不带单价，采购单以外的行按物料参考价入账，docs/ERP_SUPPLY_1209.md 第 22 节）
async function material(code: string, refPriceCents = 100) {
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name: `一起收${code}`, inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: q(1), refPriceCents });
  if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.id as number };
}

async function po(supplier: number, lines: { m: { id: number }; qty: number; price: number }[]) {
  const res = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
    clientKey: randomUUID(),
    supplierId: supplier,
    orderDate: today,
    approveNow: true,
    lines: lines.map((l) => ({ materialId: l.m.id, purchaseQtyMilli: q(l.qty), priceCents: l.price })),
  });
  if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  const p = res.body.po as { id: number; docNo: string; lines: { id: number; materialId: number }[] };
  return { id: p.id, docNo: p.docNo, lineOf: (m: { id: number }) => p.lines.find((l) => l.materialId === m.id)!.id };
}

const receive = (body: Record<string, unknown>, key = randomUUID()) => api(ctx.app, keeper, 'POST', '/api/inventory/docs', { clientKey: key, docType: 'receipt', docDate: today, supplierId, ...body });
const amountOf = async (docId: number) => Number((await ctx.sql<{ a: number }[]>`SELECT amount_cents AS a FROM inv_docs WHERE id = ${docId}`)[0]!.a);
const received = async (poId: number) =>
  Number(
    (
      await ctx.sql<
        { r: number }[]
      >`SELECT coalesce(sum(l.qty_milli), 0)::bigint AS r FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id WHERE d.purchase_order_id = ${poId} AND d.status = 'confirmed' AND l.po_line_id IS NOT NULL`
    )[0]!.r,
  );

beforeAll(async () => {
  ctx = await setup();
  await useLegacyQuoteThreshold(ctx);
  today = todayIn(ctx.config.timezone);
  await createStaff(ctx.sql, { username: 'keeper', displayName: '物资小林', role: 'backoffice', duties: ['stock'], password: PASSWORD, mustChangePassword: false });
  keeper = await login(ctx.app, 'keeper');
  const s = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'S001', name: '合成供应商' });
  supplierId = s.body.find((x: { code: string }) => x.code === 'S001').id;
  const s2 = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'S002', name: '另一家合成供应商' });
  otherSupplierId = s2.body.find((x: { code: string }) => x.code === 'S002').id;
  const d = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name: '一起收测试部' });
  const departmentId = d.body.find((x: { name: string }) => x.name === '一起收测试部').id;
  deptWarehouseId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM warehouses WHERE department_id = ${departmentId}`)[0]!.id);
  // 第 4 样（第一条用例里采购单以外另加的那样）参考价 1.5 元，其余 1 元
  for (let i = 1; i <= 6; i++) mats.push(await material(`RB00${i}`, i === 4 ? 150 : 100));
});
afterAll(async () => ctx.close());

test('几张采购单一起验收、逐行选仓', async ({ step }) => {
  await step('两张采购单一起收、一行进部门小仓：拆成三张收货单一起生效，几张互相列出，原样重提与查回都是整批', async () => {
    const [a, b, c, x] = [mats[0]!, mats[1]!, mats[2]!, mats[3]!];
    const p1 = await po(supplierId, [
      { m: a, qty: 10, price: 500 },
      { m: b, qty: 4, price: 300 },
      { m: x, qty: 2, price: 150 },
    ]);
    const p2 = await po(supplierId, [{ m: c, qty: 6, price: 200 }]);
    const before = { a: await stock(a.id), b: await stock(b.id), bDept: await deptStock(b.id), c: await stock(c.id), x: await stock(x.id) };
    const key = randomUUID();
    const body = {
      purchaseOrderIds: [p1.id, p2.id],
      lines: [
        { materialId: a.id, poLineId: p1.lineOf(a), deliveredMilli: q(10), acceptedMilli: q(8), rejectReason: '破损', warehouseId: CENTRAL_WAREHOUSE_ID, shelf: 'A-1' },
        { materialId: b.id, poLineId: p1.lineOf(b), deliveredMilli: q(4), acceptedMilli: q(4), warehouseId: deptWarehouseId },
        { materialId: c.id, poLineId: p2.lineOf(c), deliveredMilli: q(6), acceptedMilli: q(6), warehouseId: CENTRAL_WAREHOUSE_ID },
        { materialId: x.id, poLineId: p1.lineOf(x), deliveredMilli: q(2), acceptedMilli: q(2), warehouseId: CENTRAL_WAREHOUSE_ID },
      ],
    };
    const res = await receive(body, key);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const docs = res.body.docs as { id: number; status: string; purchaseOrder: { id: number } | null; warehouse: { id: number }; lines: { materialId: number }[]; receiptGroup: { id: number }[] }[];
    expect(docs).toHaveLength(3);
    expect(docs.every((d) => d.status === 'confirmed')).toBe(true);
    const shape = docs.map((d) => [d.purchaseOrder?.id, d.warehouse.id, d.lines.map((l) => l.materialId)]);
    expect(shape).toEqual([
      [p1.id, CENTRAL_WAREHOUSE_ID, [a.id, x.id]],
      [p1.id, deptWarehouseId, [b.id]],
      [p2.id, CENTRAL_WAREHOUSE_ID, [c.id]],
    ]);
    // 每张单列出同一次的另外两张
    for (const d of docs)
      expect(d.receiptGroup.map((g) => g.id).sort()).toEqual(
        docs
          .filter((o) => o.id !== d.id)
          .map((o) => o.id)
          .sort(),
      );
    // 金额各算各的（物资经办看不到单价，从库里读）
    expect(await amountOf(docs[0]!.id)).toBe(8 * 500 + 2 * 150);
    expect(await amountOf(docs[1]!.id)).toBe(4 * 300);
    expect(await amountOf(docs[2]!.id)).toBe(6 * 200);
    // 库存：总仓与部门小仓各进各的
    expect(await stock(a.id)).toBe(before.a + q(8));
    expect(await stock(b.id)).toBe(before.b); // 物料上的结存是总仓的，b 进的是部门小仓
    expect(await deptStock(b.id)).toBe(before.bDept + q(4));
    expect(await stock(c.id)).toBe(before.c + q(6));
    expect(await stock(x.id)).toBe(before.x + q(2));
    // 采购单的到货：p1 收了 8 + 4 + 2，p2 收了 6
    expect(await received(p1.id)).toBe(q(14));
    expect(await received(p2.id)).toBe(q(6));
    // 同一次记同一个分组（就是那次的操作编号）
    const groups = await ctx.sql<{ g: string }[]>`SELECT DISTINCT receipt_group::text AS g FROM inv_docs WHERE id IN ${ctx.sql(docs.map((d) => d.id))}`;
    expect(groups.map((r) => r.g)).toEqual([key]);

    // 原样重提：同一批，不多记
    const n = await receiptCount();
    const again = await receive(body, key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect((again.body.docs as { id: number }[]).map((d) => d.id)).toEqual(docs.map((d) => d.id));
    expect(await receiptCount()).toBe(n);
    // 内容不同的重提拒绝
    const changed = await receive({ ...body, lines: body.lines.slice(0, 3) }, key);
    expect(changed.status).toBe(409);
    // 「结果待确认」按操作编号查回整批
    const back = await api(ctx.app, keeper, 'GET', `/api/inventory/docs/by-key/${key}`);
    expect(back.body.found).toBe(true);
    expect((back.body.docs as { id: number }[]).map((d) => d.id)).toEqual(docs.map((d) => d.id));
  });
  await step('一张采购单分两个仓：按仓拆成两张；只进一个仓的照旧一张、没有分组；无采购单（direct）拒收', async () => {
    const [a, b] = [mats[4]!, mats[5]!];
    const directOff = await receive({
      direct: true,
      lines: [
        { materialId: a.id, deliveredMilli: q(1), acceptedMilli: q(1), warehouseId: deptWarehouseId },
        { materialId: b.id, deliveredMilli: q(1), acceptedMilli: q(1), warehouseId: CENTRAL_WAREHOUSE_ID },
      ],
    });
    expect([directOff.status, directOff.body.error.code]).toEqual([422, 'DIRECT_RECEIPT_OFF']);
    const pSplit = await po(supplierId, [
      { m: a, qty: 1, price: 100 },
      { m: b, qty: 1, price: 100 },
    ]);
    const res = await receive({
      purchaseOrderId: pSplit.id,
      lines: [
        { materialId: a.id, poLineId: pSplit.lineOf(a), deliveredMilli: q(1), acceptedMilli: q(1), warehouseId: deptWarehouseId },
        { materialId: b.id, poLineId: pSplit.lineOf(b), deliveredMilli: q(1), acceptedMilli: q(1), warehouseId: CENTRAL_WAREHOUSE_ID },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((res.body.docs as { warehouse: { id: number }; purchaseOrder: { id: number } }[]).map((d) => [d.warehouse.id, d.purchaseOrder.id])).toEqual([
      [CENTRAL_WAREHOUSE_ID, pSplit.id],
      [deptWarehouseId, pSplit.id],
    ]);
    const pSingle = await po(supplierId, [{ m: a, qty: 1, price: 100 }]);
    const single = await receive({
      purchaseOrderId: pSingle.id,
      lines: [{ materialId: a.id, poLineId: pSingle.lineOf(a), deliveredMilli: q(1), acceptedMilli: q(1), warehouseId: deptWarehouseId }],
      warehouseId: deptWarehouseId,
    });
    expect(single.status, JSON.stringify(single.body)).toBe(201);
    expect(single.body.docs).toHaveLength(1);
    expect(single.body.doc.receiptGroup).toEqual([]);
    const [g] = await ctx.sql<{ g: string | null }[]>`SELECT receipt_group::text AS g FROM inv_docs WHERE id = ${single.body.doc.id}`;
    expect(g!.g).toBeNull();
  });
  await step('任何一张不过整次不保存：第二张超出未到数量，不留单据、库存与到货都不变', async () => {
    const [a, c] = [mats[0]!, mats[2]!];
    const p1 = await po(supplierId, [{ m: a, qty: 3, price: 500 }]);
    const p2 = await po(supplierId, [{ m: c, qty: 2, price: 200 }]);
    const n = await receiptCount();
    const before = [await stock(a.id), await stock(c.id)];
    const res = await receive({
      purchaseOrderIds: [p1.id, p2.id],
      lines: [
        { materialId: a.id, poLineId: p1.lineOf(a), deliveredMilli: q(3), acceptedMilli: q(3) },
        { materialId: c.id, poLineId: p2.lineOf(c), deliveredMilli: q(5), acceptedMilli: q(5) },
      ],
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('RECEIPT_EXCEEDS_ORDER');
    expect(await receiptCount()).toBe(n);
    expect([await stock(a.id), await stock(c.id)]).toEqual(before);
    expect(await received(p1.id)).toBe(0);
  });
  await step('另加的物品在另一张采购单里、采购单行不属于关联的采购单、同一采购单行两行：拒收并列出行号；两家供应商的采购单不能一起收', async () => {
    const [a, b, c] = [mats[0]!, mats[1]!, mats[2]!];
    const p1 = await po(supplierId, [{ m: a, qty: 5, price: 500 }]);
    const p2 = await po(supplierId, [{ m: c, qty: 5, price: 200 }]);
    const p3 = await po(supplierId, [{ m: b, qty: 5, price: 300 }]);
    const n = await receiptCount();
    // c 在 p2 里，不能另加一行（不按采购单价）
    const extra = await receive({
      purchaseOrderIds: [p1.id, p2.id],
      lines: [
        { materialId: a.id, poLineId: p1.lineOf(a), deliveredMilli: q(1), acceptedMilli: q(1) },
        { materialId: c.id, poLineId: null, deliveredMilli: q(1), acceptedMilli: q(1) },
      ],
    });
    expect(extra.status).toBe(422);
    expect(extra.body.error.code).toBe('PO_LINE_REQUIRED');
    expect(extra.body.error.details.rows).toEqual([2]);
    // p3 的行不在关联的 p1、p2 里；同一采购单行出现两次
    const wrong = await receive({
      purchaseOrderIds: [p1.id, p2.id],
      lines: [
        { materialId: a.id, poLineId: p1.lineOf(a), deliveredMilli: q(1), acceptedMilli: q(1) },
        { materialId: b.id, poLineId: p3.lineOf(b), deliveredMilli: q(1), acceptedMilli: q(1) },
        { materialId: a.id, poLineId: p1.lineOf(a), deliveredMilli: q(1), acceptedMilli: q(1), warehouseId: deptWarehouseId },
      ],
    });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('RECEIPT_LINE_INVALID');
    expect(wrong.body.error.details.rows).toEqual([2, 3]);
    // 另一家供应商的采购单
    const other = await po(otherSupplierId, [{ m: b, qty: 5, price: 300 }]);
    const mixed = await receive({
      purchaseOrderIds: [p1.id, other.id],
      lines: [
        { materialId: a.id, poLineId: p1.lineOf(a), deliveredMilli: q(1), acceptedMilli: q(1) },
        { materialId: b.id, poLineId: other.lineOf(b), deliveredMilli: q(1), acceptedMilli: q(1) },
      ],
    });
    expect(mixed.status).toBe(422);
    expect(mixed.body.error.code).toBe('PO_SUPPLIER_MISMATCH');
    expect(await receiptCount()).toBe(n);
  });
  await step('只写一张的 purchaseOrderIds 按一张收（没有分组）；修改收货单不能借机拆成几张', async () => {
    const a = mats[0]!;
    const p1 = await po(supplierId, [{ m: a, qty: 2, price: 500 }]);
    const res = await receive({ purchaseOrderIds: [p1.id], lines: [{ materialId: a.id, poLineId: p1.lineOf(a), deliveredMilli: q(1), acceptedMilli: q(1) }] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.doc.purchaseOrder.id).toBe(p1.id);
    expect(res.body.docs).toHaveLength(1);
    // 存成草稿再改：分到两个仓拒绝
    const draft = await receive({ action: 'save', purchaseOrderId: p1.id, lines: [{ materialId: a.id, poLineId: p1.lineOf(a), deliveredMilli: q(1), acceptedMilli: q(1) }] });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    const put = await api(ctx.app, keeper, 'PUT', `/api/inventory/docs/${draft.body.doc.id}`, {
      docType: 'receipt',
      docDate: today,
      supplierId,
      purchaseOrderId: p1.id,
      lines: [
        { materialId: a.id, poLineId: p1.lineOf(a), deliveredMilli: q(1), acceptedMilli: q(1), warehouseId: CENTRAL_WAREHOUSE_ID },
        { materialId: mats[5]!.id, deliveredMilli: q(1), acceptedMilli: q(1), warehouseId: deptWarehouseId },
      ],
    });
    expect(put.status).toBe(400);
  });
});

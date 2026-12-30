// ERP 供应链模块优化 P03（店主 2026-12-09《ERP 供应链模块优化需求开发文档》，docs/ERP_SUPPLY_1209.md 第 8–11 节，迁移 662、663）：
//   · 需求 3：收货入库位置可选——库管收货可以选进部门小仓，数量记到选的仓、总仓不动；按仓查得到；急采不能另选仓；门店主仓、不存在的仓拒收；
//     不选（总仓）时请求摘要与升级前一样
//   · 需求 5：申请人在需求单上写供应商（档案里选 / 写一段信息），详情、转采购单的待转行原样带着；停用的供应商拒收；摘要兼容
//   · 需求 7：库管看采购在途：没到齐的行、在途数量、预计到货、关联部门（需求单的申请部门）；到齐的不列；按下单日期筛
//   · 需求 8：盘点选库位：只盘选的库位，不在库位里的行列出行号、整单不保存；部门小仓不能选库位；差异照旧算；摘要兼容

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { InTransitList } from '../src/shared/inbound';
import { CENTRAL_WAREHOUSE_ID, type InvDoc } from '../src/shared/inventory';
import type { OpenRequestLine, PurchaseRequest, RequestMeta } from '../src/shared/requests';
import { shiftDate } from '../src/shared/labels';
import { todayIn } from '../src/server/modules/inventory/common';
import { docRequestHashes, parseDocRequest } from '../src/server/modules/inventory/docs';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, useLegacyQuoteThreshold, milli as q, ok } from './helpers';

let ctx: TestContext;
let today: string;
let keeper: string;
let buyer: string;
let requester: string;
let supplierId: number;
let deptId: number;
let deptWarehouseId: number;

async function material(code: string, location = '') {
  const m = await ok<{ id: number }>(
    // 参考价 2 元：店主 2026-12-13 起库管收货不带单价，没有采购单的行按物料参考价入账（docs/ERP_SUPPLY_1209.md 第 22 节）
    api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name: `P03${code}`, inventoryUnit: '瓶', purchaseUnit: '瓶', purchaseFactorMilli: q(1), location, refPriceCents: 200 }),
    201,
  );
  return m.id;
}

const centralStock = async (id: number) => Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM materials WHERE id = ${id}`)[0]!.s);
const whStock = async (wh: number, id: number) =>
  Number((await ctx.sql<{ s: number }[]>`SELECT coalesce((SELECT stock_milli FROM warehouse_stock WHERE warehouse_id = ${wh} AND material_id = ${id}), 0) AS s`)[0]!.s);

beforeAll(async () => {
  ctx = await setup();
  await useLegacyQuoteThreshold(ctx);
  today = todayIn(ctx.config.timezone);
  const d = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name: 'P03 厨房' });
  deptId = d.body.find((x: { name: string }) => x.name === 'P03 厨房').id;
  deptWarehouseId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM warehouses WHERE department_id = ${deptId}`)[0]!.id);
  await createStaff(ctx.sql, { username: 'p03_keeper', displayName: '库管小林', role: 'backoffice', duties: ['stock'], password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'p03_buyer', displayName: '采购小周', role: 'backoffice', duties: ['purchase'], password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'p03_req', displayName: '厨房小王', role: 'backoffice', duties: ['request'], departmentId: deptId, password: PASSWORD, mustChangePassword: false });
  keeper = await login(ctx.app, 'p03_keeper');
  buyer = await login(ctx.app, 'p03_buyer');
  requester = await login(ctx.app, 'p03_req');
  const s = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'P03S', name: 'P03 供应商' });
  supplierId = s.body.find((x: { code: string }) => x.code === 'P03S').id;
}, 120_000);
afterAll(async () => ctx.close());

test('需求 3 收货入库位置可选', async ({ step }) => {
  const receipt = async (lines: Record<string, unknown>[], extra: Record<string, unknown> = {}, who = () => keeper) => {
    const mids = [...new Set(lines.map((l) => l.materialId as number))];
    const poRes = await api(ctx.app, ctx.owner, 'POST', '/api/purchase-orders', {
      clientKey: randomUUID(),
      supplierId,
      orderDate: today,
      approveNow: true,
      lines: mids.map((materialId) => ({ materialId, purchaseQtyMilli: q(10), priceCents: 200 })),
    });
    expect(poRes.status, JSON.stringify(poRes.body)).toBe(201);
    const po = poRes.body.po as { id: number; lines: { id: number; materialId: number }[] };
    const withPo = lines.map((l) => ({ ...l, poLineId: po.lines.find((pl) => pl.materialId === l.materialId)!.id }));
    return api(ctx.app, who(), 'POST', '/api/inventory/docs', { clientKey: randomUUID(), docType: 'receipt', docDate: today, supplierId, purchaseOrderId: po.id, lines: withPo, ...extra });
  };
  const line = (materialId: number, n: number, over: Record<string, unknown> = {}) => ({ materialId, deliveredMilli: q(n), acceptedMilli: q(n), ...over });

  await step('库管收货选部门小仓：数量记到那个小仓、总仓不动；单据记着这个仓；按仓查库存查得到', async () => {
    const m = await material('R01');
    const res = await receipt([line(m, 5, { warehouseId: deptWarehouseId, shelf: '冷柜' })], { warehouseId: deptWarehouseId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const doc = res.body.doc as InvDoc;
    expect(doc.status).toBe('confirmed');
    expect(doc.warehouse?.id).toBe(deptWarehouseId);
    expect(doc.urgent).toBe(false);
    expect(await whStock(deptWarehouseId, m)).toBe(q(5));
    expect(await centralStock(m)).toBe(0);
    // 流水记在那个小仓
    const moves = await ctx.sql<{ warehouseId: number; qty: number }[]>`SELECT warehouse_id, qty_delta_milli AS qty FROM stock_moves WHERE doc_id = ${doc.id}`;
    expect(moves.map((x) => [Number(x.warehouseId), Number(x.qty)])).toEqual([[deptWarehouseId, q(5)]]);
    const stock = await ok<{ materialId: number; stockMilli: number }[]>(api(ctx.app, keeper, 'GET', `/api/inventory/warehouses/${deptWarehouseId}/stock`));
    expect(stock.find((r) => r.materialId === m)?.stockMilli).toBe(q(5));
  });
  await step('不选是总仓（与升级前一样）；行上的仓与表头不一致列出行号、整单不保存', async () => {
    const m = await material('R02');
    const res = await receipt([line(m, 2)]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.doc.warehouse.id).toBe(CENTRAL_WAREHOUSE_ID);
    expect(await centralStock(m)).toBe(q(2));
    const bad = await receipt([line(m, 1, { warehouseId: CENTRAL_WAREHOUSE_ID })], { warehouseId: deptWarehouseId });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('RECEIPT_LINE_INVALID');
    expect(bad.body.error.details.rows).toEqual([1]);
  });
  await step('不存在的仓、门店主仓拒收；急采不能另选仓', async () => {
    const m = await material('R03');
    const missing = await receipt([line(m, 1)], { warehouseId: 999_999 });
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe('WAREHOUSE_NOT_FOUND');
    // 第二家店（建店时自动建它的主仓）
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: 'P03 二店主体' });
    const store = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'P3', name: 'P03 二店', entityId: entity.body.id })).body.id as number;
    const [main] = await ctx.sql<{ id: number }[]>`SELECT id FROM warehouses WHERE store_id = ${store} AND kind = 'store_main'`;
    const toMain = await receipt([line(m, 1)], { warehouseId: Number(main!.id) });
    expect(toMain.status).toBe(422);
    expect(toMain.body.error.code).toBe('RECEIPT_WAREHOUSE_INVALID');
    const urgent = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'receipt',
      docDate: today,
      supplierId,
      urgent: true,
      departmentId: deptId,
      warehouseId: CENTRAL_WAREHOUSE_ID,
      lines: [line(m, 1)],
    });
    expect(urgent.status).toBe(400);
  });
  await step('请求摘要：不选仓（总仓）时与升级前的请求一样', () => {
    const raw = { clientKey: randomUUID(), docType: 'receipt', docDate: today, supplierId, purchaseOrderId: 2, lines: [line(1, 1, { poLineId: 3 })] };
    const before = parseDocRequest(raw);
    const now = parseDocRequest({ ...raw, warehouseId: null });
    expect(docRequestHashes(now.body, now.meta).requestHash).toBe(docRequestHashes(before.body, before.meta).requestHash);
    const chosen = parseDocRequest({ ...raw, warehouseId: deptWarehouseId });
    expect(docRequestHashes(chosen.body, chosen.meta).requestHash).not.toBe(docRequestHashes(before.body, before.meta).requestHash);
  });
});

test('需求 5 + 7 申请人填供应商、库管看采购在途', async ({ step }) => {
  let requestId: number;
  let lineId: number;
  let mat: number;

  await step('申请人选档案里的供应商、写一段供应商信息：详情原样带着；停用的供应商拒收', async () => {
    const meta = await ok<RequestMeta>(api(ctx.app, requester, 'GET', '/api/erp/requests/meta'));
    expect(meta.suppliers.some((x) => x.id === supplierId && x.name === 'P03 供应商')).toBe(true);
    mat = await material('T01', 'A-1');
    const created = await ok<{ request: PurchaseRequest }>(
      api(ctx.app, requester, 'POST', '/api/erp/requests', {
        clientKey: randomUUID(),
        lines: [{ materialId: mat, name: 'P03T01', purpose: '客用消耗', qtyMilli: q(10), unit: '瓶', supplierId, supplierInfo: '  东门菜市场 王老板 13800000000  ' }],
      }),
      201,
    );
    requestId = created.request.id;
    lineId = created.request.lines[0]!.id;
    const detail = await ok<PurchaseRequest>(api(ctx.app, requester, 'GET', `/api/erp/requests/${requestId}`));
    expect(detail.lines[0]!.supplier).toEqual({ id: supplierId, name: 'P03 供应商' });
    expect(detail.lines[0]!.supplierInfo).toBe('东门菜市场 王老板 13800000000');
    const gone = (await ctx.sql<{ id: number }[]>`INSERT INTO suppliers (code, name, active) VALUES ('P03X', '停用的供应商', false) RETURNING id`)[0]!.id;
    const bad = await api(ctx.app, requester, 'POST', '/api/erp/requests', {
      clientKey: randomUUID(),
      lines: [{ materialId: mat, name: 'P03T01', purpose: '客用消耗', qtyMilli: q(1), unit: '瓶', supplierId: Number(gone) }],
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('SUPPLIER_INACTIVE');
    const tooLong = await api(ctx.app, requester, 'POST', '/api/erp/requests', {
      clientKey: randomUUID(),
      lines: [{ materialId: mat, name: 'P03T01', purpose: '客用消耗', qtyMilli: q(1), unit: '瓶', supplierInfo: '长'.repeat(101) }],
    });
    expect(tooLong.status).toBe(400);
  });
  await step('同一个操作编号原样重提：不带供应商两项的旧请求与带空值的新请求摘要一样（升级前「结果待确认」照样认得出）', async () => {
    const clientKey = randomUUID();
    const base = { clientKey, lines: [{ materialId: mat, name: 'P03T01', purpose: '客用消耗', qtyMilli: q(2), unit: '瓶' }] };
    const first = await ok<{ request: PurchaseRequest; replayed: boolean }>(api(ctx.app, requester, 'POST', '/api/erp/requests', base), 201);
    const again = await api(ctx.app, requester, 'POST', '/api/erp/requests', { ...base, lines: [{ ...base.lines[0], supplierId: null, supplierInfo: '' }] });
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(300);
    expect(again.body.request.id).toBe(first.request.id);
  });
  await step('审核后转采购单的待转行带着申请人写的供应商；下单、部分到货后库管的「采购在途」列出在途数量、预计到货与申请部门', async () => {
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${requestId}/approve`, {}));
    const open = await ok<OpenRequestLine[]>(api(ctx.app, buyer, 'GET', `/api/erp/requests/open-lines?ids=${lineId}`));
    expect(open[0]!.supplier?.id).toBe(supplierId);
    expect(open[0]!.supplierInfo).toBe('东门菜市场 王老板 13800000000');

    const expected = shiftDate(today, 3);
    const po = (
      await ok<{ po: { id: number; docNo: string; status: string; lines: { id: number }[] } }>(
        api(ctx.app, buyer, 'POST', '/api/purchase-orders', {
          clientKey: randomUUID(),
          supplierId,
          orderDate: today,
          expectedDate: expected,
          lines: [{ materialId: mat, purchaseQtyMilli: q(10), priceCents: 100, requestLineIds: [lineId] }],
        }),
        201,
      )
    ).po;
    // 全部来自需求单的采购单按采购规则可能直接确认
    if (po.status !== 'approved') await ok(api(ctx.app, ctx.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {}));
    const poLineId = po.lines[0]!.id;
    const rc = await ok<{ doc: { id: number; status: string } }>(
      api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
        clientKey: randomUUID(),
        docType: 'receipt',
        docDate: today,
        supplierId,
        purchaseOrderId: po.id,
        lines: [{ materialId: mat, poLineId, deliveredMilli: q(4), acceptedMilli: q(4) }],
      }),
      201,
    );
    if (rc.doc.status !== 'confirmed') await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${rc.doc.id}/approve`, {}));

    const list = await ok<InTransitList>(api(ctx.app, keeper, 'GET', '/api/inventory/in-transit?days=7'));
    expect(list.days).toBe(7);
    const row = list.lines.find((l) => l.poLineId === poLineId)!;
    expect(row).toBeTruthy();
    expect(row.poNo).toBe(po.docNo);
    expect([row.orderedMilli, row.receivedMilli, row.remainingMilli]).toEqual([q(10), q(4), q(6)]);
    expect(row.expectedDate).toBe(expected);
    expect(row.late).toBe(false);
    expect(row.location).toBe('A-1');
    expect(row.departments).toEqual([{ id: deptId, name: 'P03 厨房', requestNos: [expect.any(String)] }]);
    // 不带价格
    expect(JSON.stringify(row)).not.toMatch(/price|amount|cents/i);

    // 到齐以后不再列
    const rest = await ok<{ doc: { id: number; status: string } }>(
      api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
        clientKey: randomUUID(),
        docType: 'receipt',
        docDate: today,
        supplierId,
        purchaseOrderId: po.id,
        lines: [{ materialId: mat, poLineId, deliveredMilli: q(6), acceptedMilli: q(6) }],
      }),
      201,
    );
    if (rest.doc.status !== 'confirmed') await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${rest.doc.id}/approve`, {}));
    const after = await ok<InTransitList>(api(ctx.app, keeper, 'GET', '/api/inventory/in-transit?days=0'));
    expect(after.lines.some((l) => l.poLineId === poLineId)).toBe(false);
  });
  await step('没确认的不算在途；只看近期：下单日期早于范围的不列；只能选 7、30、90 天或全部；没有「查看库存」的看不了', async () => {
    const m = await material('T02');
    const old = shiftDate(today, -40);
    const po = (
      await ok<{ po: { id: number; status: string; lines: { id: number }[] } }>(
        api(ctx.app, buyer, 'POST', '/api/purchase-orders', { clientKey: randomUUID(), supplierId, orderDate: old, lines: [{ materialId: m, purchaseQtyMilli: q(3), priceCents: 100 }] }),
        201,
      )
    ).po;
    // 没确认的采购单不算在途
    if (po.status !== 'approved') {
      const draft = await ok<InTransitList>(api(ctx.app, keeper, 'GET', '/api/inventory/in-transit?days=0'));
      expect(draft.lines.some((l) => l.poId === po.id)).toBe(false);
      await ok(api(ctx.app, ctx.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {}));
    }
    const recent = await ok<InTransitList>(api(ctx.app, keeper, 'GET', '/api/inventory/in-transit?days=30'));
    expect(recent.since).toBe(shiftDate(today, -30));
    expect(recent.lines.some((l) => l.poId === po.id)).toBe(false);
    const all = await ok<InTransitList>(api(ctx.app, keeper, 'GET', '/api/inventory/in-transit?days=0'));
    const row = all.lines.find((l) => l.poId === po.id)!;
    expect(row.departments).toEqual([]);
    expect((await api(ctx.app, keeper, 'GET', '/api/inventory/in-transit?days=5')).status).toBe(400);
    expect((await api(ctx.app, requester, 'GET', '/api/inventory/in-transit')).status).toBe(403);
  });
});

describe('需求 8 盘点选库位', () => {
  let a1: number;
  let a2: number;
  let b1: number;
  let none: number;
  const count = (lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
    api(ctx.app, keeper, 'POST', '/api/inventory/docs', { clientKey: randomUUID(), docType: 'count', docDate: today, action: 'save', lines, ...extra });

  beforeAll(async () => {
    a1 = await material('C01', 'A-1');
    a2 = await material('C02', 'A-1');
    b1 = await material('C03', 'B-2');
    none = await material('C04');
  });

  test('局部盘点边界与全库盘点', async ({ step }) => {
    await step('只盘选的库位：单据记下库位，差异照旧按账面算', async () => {
      const res = await count(
        [
          { materialId: a1, countedMilli: q(3) },
          { materialId: a2, countedMilli: 0 },
        ],
        { locations: ['A-1', 'A-1', ' A-1 '] },
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const doc = res.body.doc as InvDoc;
      expect(doc.countLocations).toEqual(['A-1']);
      // 账面 0、实盘 3 → 差异 +3（与不选库位时一样的算法）
      expect(doc.lines.map((l) => [l.materialId, l.qtyMilli])).toEqual([
        [a1, q(3)],
        [a2, 0],
      ]);
    });
    await step('不在选的库位里的行列出行号、整单不保存；没填库位的物料用空字符串选', async () => {
      const before = Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM inv_docs WHERE doc_type = 'count'`)[0]!.n);
      const bad = await count(
        [
          { materialId: a1, countedMilli: 0 },
          { materialId: b1, countedMilli: 0 },
          { materialId: none, countedMilli: 0 },
        ],
        { locations: ['A-1'] },
      );
      expect(bad.status).toBe(422);
      expect(bad.body.error.code).toBe('COUNT_LOCATION_MISMATCH');
      expect(bad.body.error.details.rows).toEqual([2, 3]);
      expect(Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM inv_docs WHERE doc_type = 'count'`)[0]!.n)).toBe(before);
      const okRes = await count(
        [
          { materialId: b1, countedMilli: 0 },
          { materialId: none, countedMilli: 0 },
        ],
        { locations: ['B-2', ''] },
      );
      expect(okRes.status, JSON.stringify(okRes.body)).toBe(201);
      expect(okRes.body.doc.countLocations).toEqual(['', 'B-2']);
    });
    await step('不选是全部库位（与升级前一样，摘要不变）；部门小仓不能选库位；别的单据不记库位', async () => {
      const all = await count([
        { materialId: b1, countedMilli: 0 },
        { materialId: a1, countedMilli: 0 },
      ]);
      expect(all.status, JSON.stringify(all.body)).toBe(201);
      expect(all.body.doc.countLocations).toEqual([]);
      const dept = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', {
        clientKey: randomUUID(),
        docType: 'count',
        docDate: today,
        action: 'save',
        warehouseId: deptWarehouseId,
        locations: ['A-1'],
        lines: [{ materialId: a1, countedMilli: 0 }],
      });
      expect(dept.status).toBe(400);
      const raw = { clientKey: randomUUID(), docType: 'count', docDate: today, lines: [{ materialId: a1, countedMilli: 0 }] };
      const before = parseDocRequest(raw);
      const now = parseDocRequest({ ...raw, locations: [] });
      expect(docRequestHashes(now.body, now.meta).requestHash).toBe(docRequestHashes(before.body, before.meta).requestHash);
      const stray = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM inv_docs WHERE doc_type <> 'count' AND cardinality(count_locations) > 0`;
      expect(stray[0]!.n).toBe(0);
    });
  });
});

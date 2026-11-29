// 8.2.32 采购链路（docs/V8232_PROCUREMENT.md，店主 2026-11-29《yuzu ERP 采购链路优化 · 开发需求文档》）：
//   · R3 采购单明细行数量拆解：订 / 已收 / 拒收（原因）/ 已领（LY）/ 未到，拒收那一段列出对应的收货单（第 3.3 节的两条验收）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DispatchDetail } from '../src/shared/dispatch';
import type { PurchaseOrder } from '../src/shared/purchasing';
import type { PurchaseRequest } from '../src/shared/requests';
import { todayIn } from '../src/server/lib/dates';
import { createStaff } from '../src/server/modules/staff';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let keeper: string;
let buyer: string;
let req: string;
let deptId: number;
let supplierId: number;
const q = (n: number) => Math.round(n * 1000);

async function ok<T = any>(res: Promise<{ status: number; body: any }>, status = 200): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body as T;
}

async function material(code: string, name: string, inventoryUnit: string, purchaseUnit: string, factor: number, opening = 0) {
  const m = await ok<{ id: number }>(api(ctx.app, ctx.owner, 'POST', '/api/inventory/materials', { code, name, inventoryUnit, purchaseUnit, purchaseFactorMilli: q(factor) }), 201);
  if (opening > 0)
    await ok(
      api(ctx.app, ctx.owner, 'POST', '/api/inventory/docs', { clientKey: randomUUID(), docType: 'opening', docDate: today, approveNow: true, lines: [{ materialId: m.id, qtyMilli: q(opening) }] }),
      201,
    );
  return m.id;
}

async function submitRequest(materialId: number, name: string, qty: number, unit: string): Promise<PurchaseRequest> {
  return (
    await ok<{ request: PurchaseRequest }>(api(ctx.app, req, 'POST', '/api/erp/requests', { clientKey: randomUUID(), lines: [{ materialId, name, purpose: '客用消耗', qtyMilli: q(qty), unit }] }), 201)
  ).request;
}

async function makePo(materialId: number, purchaseQty: number, requestLineIds: number[]) {
  const po = (
    await ok<{ po: { id: number; lines: { id: number }[] } }>(
      api(ctx.app, buyer, 'POST', '/api/purchase-orders', {
        clientKey: randomUUID(),
        supplierId,
        orderDate: today,
        lines: [{ materialId, purchaseQtyMilli: q(purchaseQty), priceCents: 50, requestLineIds }],
      }),
      201,
    )
  ).po;
  await ok(api(ctx.app, ctx.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {}));
  return { poId: po.id, poLineId: po.lines[0]!.id };
}

/** 按单收货一张：送达、合格、待补、待判（库存单位） */
async function receive(poId: number, poLineId: number, materialId: number, o: { delivered: number; accepted: number; reason?: string; redeliver?: number; hold?: number }) {
  const rc = await ok<{ doc: { id: number; docNo: string; status: string } }>(
    api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
      clientKey: randomUUID(),
      docType: 'receipt',
      docDate: today,
      supplierId,
      purchaseOrderId: poId,
      lines: [
        {
          materialId,
          poLineId,
          deliveredMilli: q(o.delivered),
          acceptedMilli: q(o.accepted),
          rejectReason: o.reason ?? '',
          redeliverMilli: q(o.redeliver ?? 0),
          holdMilli: q(o.hold ?? 0),
        },
      ],
    }),
    201,
  );
  if (rc.doc.status !== 'confirmed') await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${rc.doc.id}/approve`, {}));
  return rc.doc;
}

const getPo = (id: number) => ok<PurchaseOrder>(api(ctx.app, buyer, 'GET', `/api/purchase-orders/${id}`));

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  expect((await seedInventoryDemo(ctx.sql, ctx.config)).skipped).toBe(false);
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockCheckEnabled: true }));
  keeper = await login(ctx.app, 'lixiao', 'yuzu2026');
  buyer = await login(ctx.app, 'zhouyi', 'yuzu2026');
  await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name: '浴区' });
  deptId = ((await api(ctx.app, ctx.owner, 'GET', '/api/inventory/departments?all=1')).body as { id: number; name: string }[]).find((d) => d.name === '浴区')!.id;
  await createStaff(ctx.sql, { username: 'pc_req', displayName: '浴区小周', role: 'backoffice', duties: ['request'], departmentId: deptId, password: PASSWORD, mustChangePassword: false });
  req = await login(ctx.app, 'pc_req');
  const list = (await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'PC01', name: '采购链路供应商' })).body as { id: number; code: string }[];
  supplierId = list.find((x) => x.code === 'PC01')!.id;
}, 120_000);
afterAll(async () => ctx.close());

describe('R3 采购单明细行数量拆解', () => {
  it('部分到货 + 拒收 + 部分补发：五段数字正确且和 ≤ 订量 + 补发量；拒收那一段列出对应的收货单；关单以后未到为 0', async () => {
    const slipper = await material('PC-SL', '一次性拖鞋', '双', '双', 1);
    const r = await submitRequest(slipper, '一次性拖鞋', 1000, '双');
    const lineId = r.lines[0]!.id;
    expect(r.stockCheck).not.toBe('pending'); // 总仓没有，不用核库
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    const { poId, poLineId } = await makePo(slipper, 1000, [lineId]);

    // 还没收货：订 1000，已收 0，未到 1000
    let b = (await getPo(poId)).lines[0]!.breakdown;
    expect(b).toMatchObject({ orderedMilli: q(1000), receivedMilli: 0, rejectedMilli: 0, issuedMilli: 0, notArrivedMilli: q(1000), receipts: [], issues: [] });

    // 第一批：送达 700，合格 600，拒收 100（质量不合格，不再补）；第二批：送达 150，合格 100，拒收 50（破损，其中 50 要供应商补）
    const rk1 = await receive(poId, poLineId, slipper, { delivered: 700, accepted: 600, reason: '质量不合格' });
    const rk2 = await receive(poId, poLineId, slipper, { delivered: 150, accepted: 100, reason: '破损', redeliver: 50 });
    // 补发 200 给部门（到货后发配）
    const sent = await ok<DispatchDetail>(api(ctx.app, keeper, 'POST', `/api/inventory/dispatch/lines/${lineId}/issue`, { clientKey: randomUUID(), qtyMilli: q(200), note: '' }));
    const ly = sent.issues.at(-1)!;
    expect(ly.kind).toBe('arrival');

    const po = await getPo(poId);
    b = po.lines[0]!.breakdown;
    expect(b).toMatchObject({
      orderedMilli: q(1000),
      receivedMilli: q(700),
      rejectedMilli: q(150),
      rejectReasons: ['质量不合格', '破损'],
      expectedAgainMilli: q(50),
      holdMilli: 0,
      issuedMilli: q(200),
      // 未到 = 1000 − 700 −（150 − 50）= 200
      notArrivedMilli: q(200),
      closedShortMilli: 0,
    });
    expect(b.receivedMilli).toBe(po.lines[0]!.receivedMilli);
    // 和 ≤ 订量 + 补发量（已领是已收里的一部分，不重复加）
    expect(b.receivedMilli + b.rejectedMilli + b.notArrivedMilli).toBeLessThanOrEqual(b.orderedMilli + b.expectedAgainMilli);
    expect(b.issuedMilli).toBeLessThanOrEqual(b.receivedMilli);
    // 已领那一段：领料单号、需求单号、数量（库存单位）、还没签收
    expect(b.issues).toEqual([expect.objectContaining({ id: ly.docId, docNo: ly.docNo, qtyMilli: q(200), requestId: r.id, requestNo: r.docNo, signed: false })]);

    // 点「拒收 150」：列出两张收货单与各自的拒收数、原因；点单号能打开收货单
    const rejected = b.receipts.filter((x) => x.rejectedMilli > 0);
    expect(rejected.map((x) => [x.id, x.docNo, x.rejectedMilli, x.rejectReason, x.redeliverMilli])).toEqual([
      [rk1.id, rk1.docNo, q(100), '质量不合格', 0],
      [rk2.id, rk2.docNo, q(50), '破损', q(50)],
    ]);
    const doc = await ok<{ id: number; docNo: string; docType: string }>(api(ctx.app, keeper, 'GET', `/api/inventory/docs/${rk1.id}`));
    expect(doc).toMatchObject({ id: rk1.id, docType: 'receipt' });

    // 待判：送达 50，待判 50 —— 不算已收、不算未到
    await receive(poId, poLineId, slipper, { delivered: 50, accepted: 0, hold: 50 });
    b = (await getPo(poId)).lines[0]!.breakdown;
    expect(b).toMatchObject({ receivedMilli: q(700), holdMilli: q(50), notArrivedMilli: q(150) });

    // 关单：剩下的不再到
    await ok(api(ctx.app, buyer, 'POST', `/api/purchase-orders/${poId}/close`, { reason: '供应商缺货' }));
    b = (await getPo(poId)).lines[0]!.breakdown;
    expect(b).toMatchObject({ notArrivedMilli: 0, closedShortMilli: q(150), receivedMilli: q(700) });
  });

  it('核库领用的领料单不算「已领」（不是这批到货）；合并几行需求的采购单行把各行的补发都算上', async () => {
    const soap = await material('PC-SP', '洗手液', '瓶', '瓶', 1, 3);
    const a = await submitRequest(soap, '洗手液', 5, '瓶');
    expect(a.stockCheck).toBe('pending');
    // 核库先领 3，剩 2 转采购
    await ok(api(ctx.app, keeper, 'POST', `/api/erp/requests/${a.id}/stock-check`, { clientKey: randomUUID(), lines: [{ lineId: a.lines[0]!.id, decision: 'issue', qtyMilli: q(3) }] }));
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${a.id}/approve`, {}));
    const b2 = await submitRequest(soap, '洗手液', 4, '瓶');
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${b2.id}/approve`, {}));
    const { poId, poLineId } = await makePo(soap, 6, [a.lines[0]!.id, b2.lines[0]!.id]);
    await receive(poId, poLineId, soap, { delivered: 6, accepted: 6 });
    for (const [line, n] of [
      [a.lines[0]!.id, 2],
      [b2.lines[0]!.id, 4],
    ] as const)
      await ok(api(ctx.app, keeper, 'POST', `/api/inventory/dispatch/lines/${line}/issue`, { clientKey: randomUUID(), qtyMilli: q(n), note: '' }));
    const bd = (await getPo(poId)).lines[0]!.breakdown;
    expect(bd).toMatchObject({ orderedMilli: q(6), receivedMilli: q(6), issuedMilli: q(6), notArrivedMilli: 0 });
    expect(bd.issues.map((i) => i.requestNo).sort()).toEqual([a.docNo, b2.docNo].sort());
  });
});

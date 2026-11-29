// 8.2.32 采购链路（docs/V8232_PROCUREMENT.md，店主 2026-11-29《yuzu ERP 采购链路优化 · 开发需求文档》）：
//   · R3 采购单明细行数量拆解：订 / 已收 / 拒收（原因）/ 已领（LY）/ 未到，拒收那一段列出对应的收货单（第 3.3 节的两条验收）。
//   · R1 到货 → 补发闭环（第 1.4 节五条验收）：需求单详情的待补发、去补发生成领料单进部门待签收且能追溯来源、收货单与采购单的提示、
//     补齐并签收后这一行已完成、手工领料单是 manual 不进统计；另核对部分补发累加、拆分行只算采购腿、只能改小、库存不能出成负数、
//     收货单对不上、操作编号原样重提只出库一次、两台电脑同时补发不超发、合并下单先申请先给、待办列表与权限。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DispatchDetail, ReissueLine, ReissueResult } from '../src/shared/dispatch';
import type { InvDoc } from '../src/shared/inventory';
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

const lineOf = async (requestId: number, lineNo = 1) => (await ok<PurchaseRequest>(api(ctx.app, keeper, 'GET', `/api/erp/requests/${requestId}`))).lines.find((l) => l.lineNo === lineNo)!;
const reissue = (lineId: number, body: Record<string, unknown>, key = randomUUID(), cookie = keeper) =>
  api(ctx.app, cookie, 'POST', `/api/inventory/dispatch/lines/${lineId}/reissue`, { clientKey: key, note: '', ...body });
const pendingList = async () => (await ok<{ lines: ReissueLine[] }>(api(ctx.app, keeper, 'GET', '/api/inventory/reissue'))).lines;
const centralOf = async (materialId: number) => Number((await ctx.sql<{ s: number }[]>`SELECT stock_milli AS s FROM materials WHERE id = ${materialId}`)[0]!.s);
const getDoc = (id: number) => ok<InvDoc>(api(ctx.app, keeper, 'GET', `/api/inventory/docs/${id}`));
const sign = (docId: number) => ok(api(ctx.app, req, 'POST', `/api/erp/dept-stock/docs/${docId}/sign`, { note: '数量对' }));

describe('R1 采购到货后补发闭环', () => {
  it('主流程：核库领 1 箱、剩 1 箱转采购到货 → 需求单详情待补发 1 箱 → 去补发生成领料单（部门待签收、能追溯）→ 全部签收后已完成', async () => {
    // 棉柔巾：1 箱 = 20 包，总仓 20 包（约 1 箱）
    const tissue = await material('PC-TS', '棉柔巾', '包', '箱', 20, 20);
    const r = await submitRequest(tissue, '棉柔巾', 2, '箱');
    const lineId = r.lines[0]!.id;
    expect(r.stockCheck).toBe('pending');
    const checked = await ok<{ request: PurchaseRequest }>(
      api(ctx.app, keeper, 'POST', `/api/erp/requests/${r.id}/stock-check`, { clientKey: randomUUID(), lines: [{ lineId, decision: 'issue', qtyMilli: q(1) }] }),
    );
    const stockDoc = checked.request.lines[0]!.stock!.issueDoc!;
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    // 核库领用的领料单来源：需求单从库存发
    expect((await getDoc(stockDoc.id)).procurement!.issueSource).toEqual({ type: 'stock_check', request: { id: r.id, docNo: r.docNo }, receipt: null });

    // 还没到货：没有待补发
    let line = await lineOf(r.id);
    expect(line.reissue).toBeNull();
    const { poId, poLineId } = await makePo(tissue, 1, [lineId]);
    line = await lineOf(r.id);
    expect(line.reissue).toMatchObject({ arrivedMilli: 0, pendingMilli: 0, stockLegMilli: q(1) });
    expect((await reissue(lineId, { qtyMilli: q(1) })).body.error.code).toBe('REISSUE_NONE');

    // 按单收货 20 包合格入库
    const rk = await receive(poId, poLineId, tissue, { delivered: 20, accepted: 20 });
    // ① 需求单详情：到货 1 箱、待补发 1 箱（只算采购腿，不重复算核库领的 1 箱）
    line = await lineOf(r.id);
    expect(line.reissue).toMatchObject({ appliedMilli: q(2), stockLegMilli: q(1), arrivedMilli: q(1), reissuedMilli: 0, issuedMilli: q(1), pendingMilli: q(1), completed: false });
    expect(line.reissue!.receipts.map((x) => x.id)).toEqual([rk.id]);
    // ③ 收货单详情：来源需求单与待补发；采购单行：到货待补发 1 箱
    const rkDoc = await getDoc(rk.id);
    expect(rkDoc.procurement!.requests).toEqual([expect.objectContaining({ lineId, requestId: r.id, docNo: r.docNo, pendingMilli: q(1), unit: '箱' })]);
    expect((await getPo(poId)).lines[0]!.pendingReissue).toEqual([{ lineId, requestId: r.id, requestNo: r.docNo, departmentName: '浴区', pendingMilli: q(1), unit: '箱' }]);
    // ⑤ 库管待办「到货待补发」有这一行
    expect((await pendingList()).map((x) => x.lineId)).toContain(lineId);

    // 部门申购不能补发；只能改小，不能改大
    expect((await reissue(lineId, { qtyMilli: q(1) }, randomUUID(), req)).status).toBe(403);
    expect((await reissue(lineId, { qtyMilli: q(2) })).body.error.code).toBe('REISSUE_EXCEEDS');

    // ② 去补发 → 生成领料单（从收货单详情进来，记这张收货单）
    const before = await centralOf(tissue);
    const key = randomUUID();
    const res = await ok<ReissueResult>(reissue(lineId, { qtyMilli: q(1), receiptId: rk.id, note: `${r.docNo} 采购到货补发` }, key));
    expect(res.line).toMatchObject({ reissuedMilli: q(1), issuedMilli: q(2), pendingMilli: 0, completed: false, unsignedCount: 2 });
    expect(await centralOf(tissue)).toBe(before - q(20));
    const ly = await getDoc(res.doc.id);
    expect(ly).toMatchObject({ docType: 'issue', status: 'confirmed', department: { id: deptId, name: '浴区' }, deptSign: null });
    expect(ly.lines.map((l) => [l.materialId, l.qtyMilli, l.enteredQtyMilli, l.enteredUnit])).toEqual([[tissue, q(20), q(1), '箱']]);
    expect(ly.procurement!.issueSource).toEqual({ type: 'arrival_reissue', request: { id: r.id, docNo: r.docNo }, receipt: { id: rk.id, docNo: rk.docNo } });
    const [src] = await ctx.sql<{ requestLineId: number }[]>`SELECT request_line_id FROM inv_issue_sources WHERE inv_doc_id = ${res.doc.id}`;
    expect(Number(src!.requestLineId)).toBe(lineId);
    // 部门小仓「待签收」列表出现这张单
    const whId = ly.warehouse!.id;
    const unsigned = (await ok<{ id: number }[]>(api(ctx.app, req, 'GET', `/api/erp/dept-stock/${deptId}/docs?unsigned=1`))).map((x) => x.id);
    expect(unsigned).toContain(res.doc.id);
    expect(whId).toBeGreaterThan(1);
    // 发配记录记了一条到货后补发；R3「已领」算上这一张
    const [rec] = await ctx.sql<{ kind: string; qtyMilli: number }[]>`SELECT kind, qty_milli FROM request_line_issues WHERE inv_doc_id = ${res.doc.id}`;
    expect([rec!.kind, Number(rec!.qtyMilli)]).toEqual(['arrival', q(1)]);
    expect((await getPo(poId)).lines[0]!.breakdown).toMatchObject({ issuedMilli: q(20), receivedMilli: q(20), notArrivedMilli: 0 });
    expect((await getPo(poId)).lines[0]!.pendingReissue).toEqual([]);
    // 原样重提：返回同一张领料单，不再出库；同一个编号换内容拒绝
    const again = await ok<ReissueResult>(reissue(lineId, { qtyMilli: q(1), receiptId: rk.id, note: `${r.docNo} 采购到货补发` }, key));
    expect(again.doc.id).toBe(res.doc.id);
    expect(await centralOf(tissue)).toBe(before - q(20));
    expect((await reissue(lineId, { qtyMilli: q(1), note: '换了内容' }, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 结果待确认查回：同一类 request_dispatch，查得到第一次开的领料单
    expect(await ok(api(ctx.app, keeper, 'GET', `/api/erp/ops/${key}?type=request_dispatch`))).toMatchObject({ found: true, refId: res.doc.id });
    // 待办里没有了；补齐以后不能再补
    expect((await pendingList()).map((x) => x.lineId)).not.toContain(lineId);
    expect((await reissue(lineId, { qtyMilli: q(1) })).body.error.code).toBe('REISSUE_NONE');

    // ④ 部门签收两张领料单（核库领用那张、补发这张）以后：这一行已完成、待补发 0
    await sign(res.doc.id);
    expect((await lineOf(r.id)).reissue).toMatchObject({ completed: false, unsignedCount: 1 });
    await sign(stockDoc.id);
    expect((await lineOf(r.id)).reissue).toMatchObject({ completed: true, pendingMilli: 0, unsignedCount: 0 });
  });

  it('全量采购腿：核库全转采购 → 到货 → 分两次补发（累加），第二次补齐；手工领料单是 manual，不进补发统计', async () => {
    const soap = await material('PC-SO', '沐浴露', '瓶', '瓶', 1);
    const r = await submitRequest(soap, '沐浴露', 10, '瓶');
    const lineId = r.lines[0]!.id;
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    const { poId, poLineId } = await makePo(soap, 10, [lineId]);
    // 先到 6 瓶：待补发 6
    const rk1 = await receive(poId, poLineId, soap, { delivered: 6, accepted: 6 });
    expect((await lineOf(r.id)).reissue).toMatchObject({ arrivedMilli: q(6), pendingMilli: q(6), stockLegMilli: 0 });
    const first = await ok<ReissueResult>(reissue(lineId, { qtyMilli: q(4) }));
    expect(first.line).toMatchObject({ reissuedMilli: q(4), pendingMilli: q(2) });
    // 没给收货单：记这一行采购单最近一张生效的收货单
    expect((await getDoc(first.doc.id)).procurement!.issueSource!.receipt).toEqual({ id: rk1.id, docNo: rk1.docNo });
    // 再到 4 瓶：待补发 2 + 4 = 6
    const rk2 = await receive(poId, poLineId, soap, { delivered: 4, accepted: 4 });
    expect((await lineOf(r.id)).reissue).toMatchObject({ arrivedMilli: q(10), reissuedMilli: q(4), pendingMilli: q(6) });
    // 收货单对不上的拒绝（别的采购单的收货单）
    expect((await reissue(lineId, { qtyMilli: q(6), receiptId: 999_999 })).body.error.code).toBe('RECEIPT_MISMATCH');
    const second = await ok<ReissueResult>(reissue(lineId, { qtyMilli: q(6), receiptId: rk2.id }));
    expect(second.line).toMatchObject({ reissuedMilli: q(10), issuedMilli: q(10), pendingMilli: 0 });

    // 手工在「新建 → 部门领料」开的领料单：来源 manual，补发统计不变
    const hand = await material('PC-HD', '护手霜', '支', '支', 1, 5);
    const manual = await ok<{ doc: { id: number; status: string } }>(
      api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
        clientKey: randomUUID(),
        docType: 'issue',
        docDate: today,
        departmentId: deptId,
        handler: '浴区小周',
        action: 'submit',
        lines: [{ materialId: hand, qtyMilli: q(2) }],
      }),
      201,
    );
    expect((await getDoc(manual.doc.id)).procurement!.issueSource).toEqual({ type: 'manual', request: null, receipt: null });
    const [m] = await ctx.sql<{ sourceType: string }[]>`SELECT source_type FROM inv_issue_sources WHERE inv_doc_id = ${manual.doc.id}`;
    expect(m!.sourceType).toBe('manual');
    expect(await ctx.sql`SELECT 1 FROM request_line_issues WHERE inv_doc_id = ${manual.doc.id}`).toHaveLength(0);
    expect((await lineOf(r.id)).reissue).toMatchObject({ reissuedMilli: q(10), issuedMilli: q(10), pendingMilli: 0 });
  });

  it('库存不能出成负数：到货的货被别的单先发走了，补发拒绝；改小到总仓有的数可以先补一部分', async () => {
    const towel = await material('PC-TW', '方巾', '条', '条', 1);
    const r = await submitRequest(towel, '方巾', 8, '条');
    const lineId = r.lines[0]!.id;
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    const { poId, poLineId } = await makePo(towel, 8, [lineId]);
    await receive(poId, poLineId, towel, { delivered: 8, accepted: 8 });
    // 别的部门领走 5 条：总仓剩 3
    const other = await ok<{ doc: { id: number; status: string } }>(
      api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
        clientKey: randomUUID(),
        docType: 'issue',
        docDate: today,
        departmentId: deptId,
        handler: '别人',
        action: 'submit',
        lines: [{ materialId: towel, qtyMilli: q(5) }],
      }),
      201,
    );
    if (other.doc.status !== 'confirmed') await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${other.doc.id}/approve`, {}));
    expect(await centralOf(towel)).toBe(q(3));
    const line = (await lineOf(r.id)).reissue!;
    expect(line).toMatchObject({ pendingMilli: q(8), stockMilli: q(3) });
    expect((await reissue(lineId, { qtyMilli: q(8) })).body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await centralOf(towel)).toBe(q(3));
    await ok<ReissueResult>(reissue(lineId, { qtyMilli: q(3) }));
    expect((await lineOf(r.id)).reissue).toMatchObject({ reissuedMilli: q(3), pendingMilli: q(5) });
  });

  it('两台电脑同时补发同一行：只有一笔成功，不超发', async () => {
    const cup = await material('PC-CP', '纸杯', '个', '个', 1);
    const r = await submitRequest(cup, '纸杯', 30, '个');
    const lineId = r.lines[0]!.id;
    await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${r.id}/approve`, {}));
    const { poId, poLineId } = await makePo(cup, 30, [lineId]);
    await receive(poId, poLineId, cup, { delivered: 30, accepted: 30 });
    const results = await Promise.all([reissue(lineId, { qtyMilli: q(30) }), reissue(lineId, { qtyMilli: q(30) })]);
    expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(results.find((x) => x.status === 409)!.body.error.code).toBe('REISSUE_NONE');
    const [n] = await ctx.sql<{ n: number; total: number }[]>`
      SELECT count(*)::int AS n, sum(qty_milli)::bigint AS total FROM request_line_issues WHERE request_line_id = ${lineId}`;
    expect([n!.n, Number(n!.total)]).toEqual([1, q(30)]);
    expect(await centralOf(cup)).toBe(0);
  });

  it('合并下单：到货按先申请先给分到各行（每行最多到自己的采购腿）', async () => {
    const pen = await material('PC-PN', '签字笔', '支', '盒', 10);
    const a = await submitRequest(pen, '签字笔', 5, '支');
    const b = await submitRequest(pen, '签字笔', 1, '盒'); // 1 盒 = 10 支
    for (const x of [a, b]) await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${x.id}/approve`, {}));
    const { poId, poLineId } = await makePo(pen, 2, [a.lines[0]!.id, b.lines[0]!.id]); // 2 盒 = 20 支
    await receive(poId, poLineId, pen, { delivered: 8, accepted: 8 });
    // 先提交的 a 分 5 支，b 分到剩下的 3 支 = 0.3 盒（按盒的千分之一往下取整，不多算）
    expect((await lineOf(a.id)).reissue).toMatchObject({ arrivedMilli: q(5), pendingMilli: q(5) });
    expect((await lineOf(b.id)).reissue).toMatchObject({ arrivedMilli: q(0.3), pendingMilli: q(0.3) });
    await receive(poId, poLineId, pen, { delivered: 12, accepted: 12 });
    expect((await lineOf(b.id)).reissue).toMatchObject({ arrivedMilli: q(1), pendingMilli: q(1), unit: '盒', unitMode: 'purchase' });
    const res = await ok<ReissueResult>(reissue(b.lines[0]!.id, { qtyMilli: q(1) }));
    expect((await getDoc(res.doc.id)).lines[0]!.qtyMilli).toBe(q(10));
    const hints = (await getPo(poId)).lines[0]!.pendingReissue;
    expect(hints).toEqual([expect.objectContaining({ requestId: a.id, pendingMilli: q(5), unit: '支' })]);
  });
});

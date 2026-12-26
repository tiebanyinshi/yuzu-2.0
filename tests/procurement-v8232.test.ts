// 8.2.32 采购链路（docs/V8232_PROCUREMENT.md，店主 2026-11-29《yuzu ERP 采购链路优化 · 开发需求文档》）：
//   · R3 采购单明细行数量拆解：订 / 已收 / 拒收（原因）/ 已领（LY）/ 未到，拒收那一段列出对应的收货单（第 3.3 节的两条验收）。
//   · R1 到货 → 补发闭环（第 1.4 节五条验收）：需求单详情的待补发、去补发生成领料单进部门待签收且能追溯来源、收货单与采购单的提示、
//     补齐并签收后这一行已完成、手工领料单是 manual 不进统计；另核对部分补发累加、拆分行只算采购腿、只能改小、库存不能出成负数、
//     收货单对不上、操作编号原样重提只出库一次、两台电脑同时补发不超发、合并下单先申请先给、待办列表与权限。
//   · R2 拒收后处理（第 2.4 节五条验收）：拒收待处理标签、要求补发（供应商留言、经办记录、补发中、再收货到齐）、按实收关闭（原因带 RK、关后不能收货）、
//     两条路互斥、货款按合格实收 × 单价（订 10 箱 ¥270、合格 9 箱 → ¥2,430）；另核对再拒收回到待处理、补发到货不超过拒收数、操作编号与权限。
//   · R6 核库超过总仓可领时服务端拦下；R7 没有所属部门时路由预览的提示；R8 一起验收的名单带岗位与验收角色。
//     R4、R5、R6 页面、R7「去补齐」、R9 的验收在 e2e/procurement-v8232.spec.ts（页面上的），换算提示在 tests/stock-check-hints.test.ts。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import type { DispatchDetail, ReissueLine, ReissueResult } from '../src/shared/dispatch';
import type { InvDoc } from '../src/shared/inventory';
import type { PoSummary, PurchaseOrder } from '../src/shared/purchasing';
import type { PoSupplierPortal, SupplierPublicView } from '../src/shared/supplier-portal';
import type { PurchaseRequest } from '../src/shared/requests';
import { todayIn } from '../src/server/lib/dates';
import { createStaff } from '../src/server/modules/staff';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { api, login, PASSWORD, setup, type TestContext, milli as q, ok } from './helpers';

let ctx: TestContext;
let today: string;
let keeper: string;
let buyer: string;
let req: string;
let deptId: number;
let supplierId: number;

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
  await api(ctx.app, ctx.owner, 'POST', '/api/inventory/departments', { name: '男宾部' });
  deptId = ((await api(ctx.app, ctx.owner, 'GET', '/api/inventory/departments?all=1')).body as { id: number; name: string }[]).find((d) => d.name === '男宾部')!.id;
  await createStaff(ctx.sql, { username: 'pc_req', displayName: '浴区小周', role: 'backoffice', duties: ['request'], departmentId: deptId, password: PASSWORD, mustChangePassword: false });
  req = await login(ctx.app, 'pc_req');
  const list = (await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'PC01', name: '采购链路供应商' })).body as { id: number; code: string }[];
  supplierId = list.find((x) => x.code === 'PC01')!.id;
}, 120_000);
afterAll(async () => ctx.close());

test('R3 采购单明细行数量拆解', async ({ step }) => {
  await step('部分到货 + 拒收 + 部分补发：五段数字正确且和 ≤ 订量 + 补发量；拒收那一段列出对应的收货单；关单以后未到为 0', async () => {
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

    // 待判：送达 50，待判 50 —— 不算已收；入库以前照样算在未到里（Codex 审查 4acb976 的 P2（待判）：待判和验完以后另做的收货单没有关联，减掉会少算未到）
    await receive(poId, poLineId, slipper, { delivered: 50, accepted: 0, hold: 50 });
    b = (await getPo(poId)).lines[0]!.breakdown;
    expect(b).toMatchObject({ receivedMilli: q(700), holdMilli: q(50), notArrivedMilli: q(200) });

    // 关单：剩下的不再到
    await ok(api(ctx.app, buyer, 'POST', `/api/purchase-orders/${poId}/close`, { reason: '供应商缺货' }));
    b = (await getPo(poId)).lines[0]!.breakdown;
    expect(b).toMatchObject({ notArrivedMilli: 0, closedShortMilli: q(200), receivedMilli: q(700) });
  });
  await step('Codex 审查 4acb976 的 P2（待判）：订 100、50 全待判、验完再收 50 合格 → 未到 50（待判不减，不把验完入库的算两遍）', async () => {
    const mat = await material('PC-HL', '洗发水', '瓶', '瓶', 1);
    const { poId, poLineId } = await plainPo(mat, 100, 100);
    await receive(poId, poLineId, mat, { delivered: 50, accepted: 0, hold: 50 });
    let b = (await getPo(poId)).lines[0]!.breakdown;
    expect(b).toMatchObject({ orderedMilli: q(100), receivedMilli: 0, holdMilli: q(50), notArrivedMilli: q(100) });
    // 验完合格：另做一张收货单（与待判那张没有关联）
    await receive(poId, poLineId, mat, { delivered: 50, accepted: 50 });
    b = (await getPo(poId)).lines[0]!.breakdown;
    expect(b).toMatchObject({ receivedMilli: q(50), holdMilli: q(50), notArrivedMilli: q(50), closedShortMilli: 0 });
    // 关单：剩下的 50 不再到（不是 0）
    await ok(api(ctx.app, buyer, 'POST', `/api/purchase-orders/${poId}/close`, { reason: '不要了' }));
    b = (await getPo(poId)).lines[0]!.breakdown;
    expect(b).toMatchObject({ notArrivedMilli: 0, closedShortMilli: q(50) });
  });
  await step('核库领用的领料单不算「已领」（不是这批到货）；合并几行需求的采购单行把各行的补发都算上', async () => {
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

test('R1 采购到货后补发闭环', async ({ step }) => {
  await step('主流程：核库领 1 箱、剩 1 箱转采购到货 → 需求单详情待补发 1 箱 → 去补发生成领料单（部门待签收、能追溯）→ 全部签收后已完成', async () => {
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
    expect((await getPo(poId)).lines[0]!.pendingReissue).toEqual([{ lineId, requestId: r.id, requestNo: r.docNo, departmentName: '男宾部', pendingMilli: q(1), unit: '箱' }]);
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
    expect(ly).toMatchObject({ docType: 'issue', status: 'confirmed', department: { id: deptId, name: '男宾部' }, deptSign: null });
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
  await step('全量采购腿：核库全转采购 → 到货 → 分两次补发（累加），第二次补齐；手工领料单是 manual，不进补发统计', async () => {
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
  await step('库存不能出成负数：到货的货被别的单先发走了，补发拒绝；改小到总仓有的数可以先补一部分', async () => {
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
  await step('两台电脑同时补发同一行：只有一笔成功，不超发', async () => {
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
  await step('合并下单：到货按先申请先给分到各行（每行最多到自己的采购腿）', async () => {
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
  // Issue #973：两个部门各要 1 箱（下单时 1 箱 = 10 个），下单以后物料档案改了装箱数，到货只够先申请的那一个部门
  for (const [now, purchaseUnit] of [
    [5, '箱'],
    [20, '箱'],
    [5, '件'],
  ] as const)
    await step(`下单以后物料档案改成一${purchaseUnit} ${now} 个：到货、两处补发都按下单时的一箱 10 个算`, async () => {
      const m = await material(`PC-PK${now}${purchaseUnit === '箱' ? '' : 'U'}`, `改装物料${now}${purchaseUnit}`, '个', '箱', 10);
      const a = await submitRequest(m, '改装物料', 1, '箱');
      const b = await submitRequest(m, '改装物料', 1, '箱');
      for (const x of [a, b]) await ok(api(ctx.app, buyer, 'POST', `/api/erp/requests/${x.id}/approve`, {}));
      const { poId, poLineId } = await makePo(m, 2, [a.lines[0]!.id, b.lines[0]!.id]);
      const [code] = await ctx.sql<{ code: string; name: string }[]>`SELECT code, name FROM materials WHERE id = ${m}`;
      await ok(api(ctx.app, ctx.owner, 'PUT', `/api/inventory/materials/${m}`, { ...code!, inventoryUnit: '个', purchaseUnit, purchaseFactorMilli: q(now) }));

      // 只到 10 个：先申请的有 1 箱，后申请的没有
      await receive(poId, poLineId, m, { delivered: 10, accepted: 10 });
      expect((await lineOf(a.id)).reissue).toMatchObject({ arrivedMilli: q(1), pendingMilli: q(1), unitMode: 'purchase', factorMilli: q(10), packChanged: true });
      expect((await lineOf(b.id)).reissue).toMatchObject({ arrivedMilli: 0, pendingMilli: 0 });
      const mine = (await pendingList()).filter((x) => x.materialId === m);
      expect(mine.map((x) => x.lineId)).toEqual([a.lines[0]!.id]);
      expect((await reissue(b.lines[0]!.id, { qtyMilli: q(1) })).body.error.code).toBe('REISSUE_NONE');
      // 去补发 1 箱：出 10 个。领料单只记个数（按现在的装箱数算不出这 1 箱），行备注写明按下单时的
      const key = randomUUID();
      const first = await ok<ReissueResult>(reissue(a.lines[0]!.id, { qtyMilli: q(1) }, key));
      const doc = await getDoc(first.doc.id);
      expect(doc.lines.map((l) => [l.qtyMilli, l.enteredQtyMilli, l.enteredUnit])).toEqual([[q(10), null, null]]);
      expect(doc.lines[0]!.note).toContain('1 箱，按下单时 1 箱 = 10 个');
      expect(await centralOf(m)).toBe(0);
      expect((await ok<ReissueResult>(reissue(a.lines[0]!.id, { qtyMilli: q(1) }, key))).doc.id).toBe(first.doc.id);
      expect(await centralOf(m)).toBe(0);

      // 剩下的 10 个到了：后申请的有 1 箱，从发配记录「补发物料」发，也是 10 个
      await receive(poId, poLineId, m, { delivered: 10, accepted: 10 });
      expect((await lineOf(b.id)).reissue).toMatchObject({ arrivedMilli: q(1), pendingMilli: q(1) });
      const url = `/api/inventory/dispatch/lines/${b.lines[0]!.id}`;
      expect((await ok<DispatchDetail>(api(ctx.app, keeper, 'GET', url))).row).toMatchObject({ availableMilli: q(10), unitMode: 'purchase', factorMilli: q(10), packChanged: true });
      const sent = await ok<DispatchDetail>(api(ctx.app, keeper, 'POST', `${url}/issue`, { clientKey: randomUUID(), qtyMilli: q(1), note: '' }));
      expect((await getDoc(sent.issues[0]!.docId)).lines[0]!.qtyMilli).toBe(q(10));
      expect(await centralOf(m)).toBe(0);
      expect((await getPo(poId)).lines[0]!.breakdown).toMatchObject({ receivedMilli: q(20), issuedMilli: q(20) });
    });
});

// ───────────────────────── R2 拒收后处理 ─────────────────────────

/** 不连需求单的采购单（订多少箱、单价分），确认 */
async function plainPo(materialId: number, qty: number, priceCents: number) {
  const po = (
    await ok<{ po: { id: number; docNo: string; lines: { id: number }[] } }>(
      api(ctx.app, buyer, 'POST', '/api/purchase-orders', { clientKey: randomUUID(), supplierId, orderDate: today, lines: [{ materialId, purchaseQtyMilli: q(qty), priceCents }] }),
      201,
    )
  ).po;
  const cur = await getPo(po.id);
  if (cur.status !== 'approved') await ok(api(ctx.app, ctx.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {}));
  return { poId: po.id, docNo: po.docNo, poLineId: po.lines[0]!.id };
}
const followUp = (poId: number, lineId: number, kind: 'reject-reissue' | 'close-as-rejected', expectedQtyMilli: number, key = randomUUID(), cookie = buyer) =>
  api(ctx.app, cookie, 'POST', `/api/purchase-orders/${poId}/lines/${lineId}/${kind}`, { clientKey: key, expectedQtyMilli, note: '' });
const threeWay = (poId: number) => ok<{ receivedCents: number; poTotalCents: number }>(api(ctx.app, ctx.owner, 'GET', `/api/erp/payments/three-way/po/${poId}`));
const listed = async (docNo: string) => (await ok<PoSummary[]>(api(ctx.app, buyer, 'GET', `/api/purchase-orders?q=${docNo}`))).find((p) => p.docNo === docNo)!;
const publicView = (token: string) => ctx.app.inject({ method: 'GET', url: `/api/public/supplier/${token}` });
const publicReply = (token: string, body: unknown) =>
  ctx.app.inject({ method: 'POST', url: `/api/public/supplier/${token}/reply`, payload: body as object, headers: { 'content-type': 'application/json' } });

describe('R2 拒收后处理：要求补发 / 按实收关闭', () => {
  beforeAll(async () => {
    // 订 10 箱 ¥270 = ¥2,700，过了默认的询价门槛 ¥1,000：测试里调高
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { quoteThresholdCents: 100_000_000 }));
  });

  test('补发、按实收货与关闭原因', async ({ step }) => {
    await step('路径 A：拒收 1 箱（质量不合格）→ 拒收待处理 → 要求补发（供应商留言、经办记录、补发中、未到恢复）→ 补发到货合格 → 到齐、标签清除；货款按合格实收 × 单价', async () => {
      const towel = await material('PC-RA', '浴巾', '箱', '箱', 1);
      const { poId, docNo, poLineId } = await plainPo(towel, 10, 27_000);
      // 供应商先确认订单（之后发发货预告链接）
      const confirm = await ok<{ token: string }>(api(ctx.app, buyer, 'POST', `/api/purchase-orders/${poId}/supplier-links`, { kind: 'po_confirm' }), 201);
      expect((await publicReply(confirm.token, { clientKey: randomUUID(), name: '李', promisedDate: today })).statusCode).toBe(200);

      const rk = await receive(poId, poLineId, towel, { delivered: 10, accepted: 9, reason: '质量不合格' });
      // ① 采购单行：拒收 1（质量不合格）、拒收待处理；列表也标「拒收待处理」
      let po = await getPo(poId);
      let b = po.lines[0]!.breakdown;
      expect(b).toMatchObject({ receivedMilli: q(9), rejectedMilli: q(1), rejectReasons: ['质量不合格'], notArrivedMilli: 0 });
      expect(b.reject).toMatchObject({ state: 'pending', pendingMilli: q(1), pendingReceipts: [{ id: rk.id, docNo: rk.docNo }], reissueRequestedMilli: 0, followUps: [] });
      expect(b.reject.pendingSummary).toBe(`浴巾 拒收 1 箱（质量不合格），关联 ${rk.docNo}`);
      expect((await listed(docNo)).rejectPending).toBe(true);
      // ⑤ 货款：合格 9 箱 × ¥270 = ¥2,430；下单 ¥2,700 不变
      expect([po.totalCents, po.receivedCents]).toEqual([270_000, 243_000]);
      expect(await threeWay(poId)).toMatchObject({ poTotalCents: 270_000, receivedCents: 243_000 });

      // 部门申购不能处理；看到的数量变了拒绝
      expect((await followUp(poId, poLineId, 'reject-reissue', q(1), randomUUID(), req)).status).toBe(403);
      expect((await followUp(poId, poLineId, 'reject-reissue', q(2))).body.error.code).toBe('REJECT_CHANGED');

      // ② 要求补发
      const key = randomUUID();
      po = await ok<PurchaseOrder>(followUp(poId, poLineId, 'reject-reissue', q(1), key));
      b = po.lines[0]!.breakdown;
      expect(b.reject).toMatchObject({ state: 'reissue_pending', pendingMilli: 0, reissueRequestedMilli: q(1) });
      expect(b.reject.followUps).toEqual([expect.objectContaining({ kind: 'reissue_requested', qtyMilli: q(1), receipt: { id: rk.id, docNo: rk.docNo } })]);
      // 未到恢复成拒收的数量；还要再来的 = 1
      expect(b).toMatchObject({ expectedAgainMilli: q(1), notArrivedMilli: q(1) });
      expect(po.status).toBe('approved');
      // 原样重提只记一次；同一个编号换内容拒绝
      expect((await ok<PurchaseOrder>(followUp(poId, poLineId, 'reject-reissue', q(1), key))).lines[0]!.breakdown.reject.followUps).toHaveLength(1);
      expect((await api(ctx.app, buyer, 'POST', `/api/purchase-orders/${poId}/lines/${poLineId}/reject-reissue`, { clientKey: key, expectedQtyMilli: q(1), note: '换了' })).body.error.code).toBe(
        'IDEMPOTENCY_CONFLICT',
      );
      expect(await ok(api(ctx.app, buyer, 'GET', `/api/erp/ops/${key}?type=po_reject_followup`))).toMatchObject({ found: true, refId: poId });
      // 经办记录（时间线）一条「要求补发」；供应商协同区一条系统留言
      const message = `请补发不合格数量：浴巾 1 箱，原因：质量不合格，关联 ${rk.docNo}`;
      expect(po.approvals.filter((a) => a.action === 'reissue_request').map((a) => a.reason)).toEqual([message]);
      const portal = await ok<PoSupplierPortal>(api(ctx.app, buyer, 'GET', `/api/purchase-orders/${poId}/supplier-portal`));
      expect(portal.messages.map((m) => m.text)).toEqual([message]);
      // 列表的「拒收待处理」清掉；两条路互斥：要求补发以后没有待处理的，按实收关闭拒绝
      expect((await listed(docNo)).rejectPending).toBe(false);
      expect((await followUp(poId, poLineId, 'close-as-rejected', q(1))).body.error.code).toBe('REJECT_NONE');

      // 供应商打开发货预告链接看得到留言，报一批 1 箱
      const delivery = await ok<{ token: string }>(api(ctx.app, buyer, 'POST', `/api/purchase-orders/${poId}/supplier-links`, { kind: 'delivery' }), 201);
      const view = (await publicView(delivery.token)).json() as SupplierPublicView;
      expect(view.messages.map((m) => m.text)).toEqual([message]);
      expect((await publicReply(delivery.token, { clientKey: randomUUID(), name: '李', shipDate: today, lines: [{ lineId: poLineId, qtyMilli: q(1) }] })).statusCode).toBe(200);

      // 补发到货：不能超过拒收的数（采购单还能收的就是这 1 箱）
      const over = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
        clientKey: randomUUID(),
        docType: 'receipt',
        docDate: today,
        supplierId,
        purchaseOrderId: poId,
        lines: [{ materialId: towel, poLineId, deliveredMilli: q(2), acceptedMilli: q(2) }],
      });
      expect(over.body.error.code).toBe('RECEIPT_EXCEEDS_ORDER');
      await receive(poId, poLineId, towel, { delivered: 1, accepted: 1 });
      po = await getPo(poId);
      b = po.lines[0]!.breakdown;
      expect(b).toMatchObject({ receivedMilli: q(10), notArrivedMilli: 0 });
      expect(b.reject.state).toBe('none');
      expect(po.receiving).toBe('full');
      expect((await listed(docNo)).rejectPending).toBe(false);
      // 货款恒等式：合格实收 × 单价（10 箱 × ¥270）
      expect(po.receivedCents).toBe(270_000);
    });
    await step('补发又拒收：回到拒收待处理，摘要关联新的收货单，可以再要求补发', async () => {
      const mat = await material('PC-RL', '浴袍', '件', '件', 1);
      const { poId, poLineId } = await plainPo(mat, 5, 1_000);
      await receive(poId, poLineId, mat, { delivered: 5, accepted: 3, reason: '规格不符' });
      await ok(followUp(poId, poLineId, 'reject-reissue', q(2)));
      const rk2 = await receive(poId, poLineId, mat, { delivered: 2, accepted: 1, reason: '破损' });
      const b = (await getPo(poId)).lines[0]!.breakdown;
      expect(b.reject).toMatchObject({ state: 'pending', pendingMilli: q(1), pendingReceipts: [{ id: rk2.id, docNo: rk2.docNo }] });
      expect(b.reject.pendingSummary).toBe(`浴袍 拒收 1 件（破损），关联 ${rk2.docNo}`);
      expect(b).toMatchObject({ receivedMilli: q(4), rejectedMilli: q(3), expectedAgainMilli: q(2), notArrivedMilli: 0 });
      const again = await ok<PurchaseOrder>(followUp(poId, poLineId, 'reject-reissue', q(1)));
      expect(again.lines[0]!.breakdown).toMatchObject({ notArrivedMilli: q(1), reject: { state: 'reissue_pending', reissueRequestedMilli: q(3) } });
    });
    await step('路径 B：按实收关闭 → 关闭原因「拒收不合格-按实收结束」带 RK、经办记录可查；关后不能再收货、不能再要求补发；货款 ¥2,430 不变', async () => {
      const towel = await material('PC-RB', '面巾', '箱', '箱', 1);
      const { poId, docNo, poLineId } = await plainPo(towel, 10, 27_000);
      const rk = await receive(poId, poLineId, towel, { delivered: 10, accepted: 9, reason: '质量不合格' });
      expect((await getPo(poId)).lines[0]!.breakdown.reject.state).toBe('pending');
      const po = await ok<PurchaseOrder>(followUp(poId, poLineId, 'close-as-rejected', q(1)));
      expect(po).toMatchObject({ status: 'closed', closeKind: 'rejected' });
      expect(po.closeReason).toBe(`拒收不合格-按实收结束：面巾 拒收 1 箱（质量不合格），关联 ${rk.docNo}`);
      expect(po.approvals.at(-1)).toMatchObject({ action: 'close', reason: po.closeReason });
      const b = po.lines[0]!.breakdown;
      expect(b.reject).toMatchObject({ state: 'closed_as_rejected', pendingMilli: 0 });
      expect(b.reject.followUps).toEqual([expect.objectContaining({ kind: 'closed_as_rejected', qtyMilli: q(1), receipt: { id: rk.id, docNo: rk.docNo } })]);
      expect(b).toMatchObject({ notArrivedMilli: 0, receivedMilli: q(9) });
      expect((await listed(docNo)).rejectPending).toBe(false);
      // ④ 互斥：关了以后「要求补发」拒绝；也不能再收货
      expect((await followUp(poId, poLineId, 'reject-reissue', q(1))).body.error.code).toBe('REJECT_PO_CLOSED');
      const late = await api(ctx.app, keeper, 'POST', '/api/inventory/docs', {
        clientKey: randomUUID(),
        docType: 'receipt',
        docDate: today,
        supplierId,
        purchaseOrderId: poId,
        lines: [{ materialId: towel, poLineId, deliveredMilli: q(1), acceptedMilli: q(1) }],
      });
      expect(late.body.error.code).toBe('PO_NOT_APPROVED');
      // ⑤ 货款：下单 ¥2,700，合格实收 ¥2,430；三单匹配按收货 ¥2,430
      expect([po.totalCents, po.receivedCents]).toEqual([270_000, 243_000]);
      expect(await threeWay(poId)).toMatchObject({ poTotalCents: 270_000, receivedCents: 243_000 });
    });
    await step('Codex 审查 4acb976 的 P2：做过拒收后处理的收货单不能冲销（写明原因）；之后新的拒收照样显示待处理，详情与列表一致', async () => {
      const mat = await material('PC-RV', '浴帽', '箱', '箱', 1);
      const { poId, docNo, poLineId } = await plainPo(mat, 10, 1_000);
      const rk1 = await receive(poId, poLineId, mat, { delivered: 10, accepted: 9, reason: '质量不合格' });
      await ok(followUp(poId, poLineId, 'reject-reissue', q(1)));
      // 冲销 RK1：拦下，原因写明做过拒收后处理；详情里的「能否冲销」同样
      const voidRk1 = await api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${rk1.id}/void`, { reason: '录错了' });
      expect(voidRk1.status).toBe(409);
      expect(voidRk1.body.error.code).toBe('NOT_VOIDABLE');
      expect(voidRk1.body.error.message).toContain(`采购单 ${docNo} 上做过拒收后处理（要求补发）`);
      const rk1Doc = await ok<InvDoc>(api(ctx.app, ctx.owner, 'GET', `/api/inventory/docs/${rk1.id}`));
      expect(rk1Doc.status).toBe('confirmed');
      expect(rk1Doc.voidable).toMatchObject({ ok: false, reason: expect.stringContaining('拒收后处理') });
      // 补发到货又拒收 1：回到待处理，详情与列表一致
      const rk2 = await receive(poId, poLineId, mat, { delivered: 1, accepted: 0, reason: '破损' });
      let b = (await getPo(poId)).lines[0]!.breakdown;
      expect(b).toMatchObject({ receivedMilli: q(9), rejectedMilli: q(2) });
      expect(b.reject).toMatchObject({ state: 'pending', pendingMilli: q(1), pendingReceipts: [{ id: rk2.id, docNo: rk2.docNo }] });
      expect((await listed(docNo)).rejectPending).toBe(true);
      // RK2 的拒收还没处理过：可以冲销；冲销后待处理回到 0（补发中），列表跟着清掉
      expect((await ok<InvDoc>(api(ctx.app, ctx.owner, 'GET', `/api/inventory/docs/${rk2.id}`))).voidable).toMatchObject({ ok: true });
      await ok(api(ctx.app, ctx.owner, 'POST', `/api/inventory/docs/${rk2.id}/void`, { reason: '录错了' }));
      b = (await getPo(poId)).lines[0]!.breakdown;
      expect(b).toMatchObject({ receivedMilli: q(9), rejectedMilli: q(1), notArrivedMilli: q(1) });
      expect(b.reject).toMatchObject({ state: 'reissue_pending', pendingMilli: 0 });
      expect((await listed(docNo)).rejectPending).toBe(false);
      // 重新收这 1 箱又拒收：照样显示待处理（没被之前的处理盖住）
      const rk3 = await receive(poId, poLineId, mat, { delivered: 1, accepted: 0, reason: '破损' });
      b = (await getPo(poId)).lines[0]!.breakdown;
      expect(b.reject).toMatchObject({ state: 'pending', pendingMilli: q(1), pendingReceipts: [{ id: rk3.id, docNo: rk3.docNo }] });
      expect((await listed(docNo)).rejectPending).toBe(true);
    });
    await step('普通关闭带原因类别（缺货 / 需求取消 / 其他）；拒收不合格只能走「按实收关闭」', async () => {
      const mat = await material('PC-RC', '牙刷', '支', '支', 1);
      const { poId } = await plainPo(mat, 5, 100);
      expect((await api(ctx.app, buyer, 'POST', `/api/purchase-orders/${poId}/close`, { reason: '想关', kind: 'rejected' })).status).toBe(400);
      const po = await ok<PurchaseOrder>(api(ctx.app, buyer, 'POST', `/api/purchase-orders/${poId}/close`, { reason: '供应商断货', kind: 'out_of_stock' }));
      expect(po).toMatchObject({ status: 'closed', closeKind: 'out_of_stock', closeReason: '供应商断货' });
      // 不带类别照旧能关（以前的写法）
      const { poId: p2 } = await plainPo(mat, 5, 100);
      expect(await ok<PurchaseOrder>(api(ctx.app, buyer, 'POST', `/api/purchase-orders/${p2}/close`, { reason: '不要了' }))).toMatchObject({ closeKind: null, closeReason: '不要了' });
    });
  });
});

// ───────────────────────── 第三批：R6、R7、R8 的服务端部分 ─────────────────────────

test('第三批：表单提示的服务端部分', async ({ step }) => {
  await step('R6：核库领用超过总仓可领的，服务端拦下（页面也拦，这里兜底）', async () => {
    const tissue = await material('PC-T6', '抽纸', '包', '箱', 20, 20); // 总仓 20 包 = 1 箱
    const r = await submitRequest(tissue, '抽纸', 2, '箱');
    expect(r.stockCheck).toBe('pending');
    const res = await api(ctx.app, keeper, 'POST', `/api/erp/requests/${r.id}/stock-check`, { clientKey: randomUUID(), lines: [{ lineId: r.lines[0]!.id, decision: 'issue', qtyMilli: q(2) }] });
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    // 领 1 箱：剩下 1 箱进采购
    await ok(api(ctx.app, keeper, 'POST', `/api/erp/requests/${r.id}/stock-check`, { clientKey: randomUUID(), lines: [{ lineId: r.lines[0]!.id, decision: 'issue', qtyMilli: q(1) }] }));
  });
  await step('R7：没有所属部门时，路由预览说清是自己的员工档案；能选部门的先选部门', async () => {
    const storeId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM stores ORDER BY id LIMIT 1`)[0]!.id);
    await createStaff(ctx.sql, { username: 'pc_nodept', displayName: '没部门的小王', role: 'backoffice', duties: ['request'], departmentId: null, password: PASSWORD, mustChangePassword: false });
    const nodept = await login(ctx.app, 'pc_nodept');
    const hintOf = async (cookie: string) =>
      (await ok<{ hints: { code: string; text: string }[] }>(api(ctx.app, cookie, 'GET', `/api/erp/shop/route-preview?storeId=${storeId}&kind=custom&priority=normal`))).hints.find(
        (h) => h.code === 'missing_department',
      );
    expect((await hintOf(nodept))?.text).toBe('你的员工档案还没有所属部门，补齐后才能提交。');
    // 店主（演示库的店主没有所属部门）能替部门提：先选部门
    const [owner] = await ctx.sql<{ departmentId: number | null }[]>`SELECT department_id FROM staff WHERE role = 'owner' ORDER BY id LIMIT 1`;
    if (owner!.departmentId === null) expect((await hintOf(ctx.owner))?.text).toBe('你的员工档案还没有所属部门，补齐后才能提交；也可以先在上面选申请部门。');
    // 有所属部门的没有这条
    expect(await hintOf(req)).toBeUndefined();
  });
  await step('R8：一起验收的名单带岗位；采购经办算验收角色，店主账号不算（页面默认不列，显示全部里有）', async () => {
    await createStaff(ctx.sql, { username: 'pc_owner2', displayName: '测试店主', role: 'owner', duties: [], departmentId: null, password: PASSWORD, mustChangePassword: false });
    const list = await ok<{ id: number; displayName: string; positionLabel: string; receiving: boolean }[]>(api(ctx.app, keeper, 'GET', '/api/inventory/co-acceptors'));
    const buyerRow = list.find((x) => x.displayName === '周一（采购）')!;
    expect(buyerRow).toMatchObject({ receiving: true });
    expect(buyerRow.positionLabel.length).toBeGreaterThan(0);
    expect(list.find((x) => x.displayName === '测试店主')).toMatchObject({ receiving: false, positionLabel: expect.any(String) });
    // 名单照旧只有在职的采购经办与店主（服务端也只认这些）：只有申请职责的员工不在里面；每人都有岗位
    expect(list.find((x) => x.displayName === '浴区小周')).toBeUndefined();
    expect(list.every((x) => x.positionLabel)).toBe(true);
  });
});

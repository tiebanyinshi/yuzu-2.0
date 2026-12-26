// 申请后终止（店主 2026-12-23，docs/DEPT_ITEMS.md 第 4 节，迁移 1085）：
// 没下单的主管确认；已下单没到货的采购确认，只减自己那一份；到了的不动；并发、重提、改版都不能把数算错。

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PurchaseOrder } from '../src/shared/purchasing';
import type { PurchaseRequest } from '../src/shared/requests';
import type { RequestStopLine, RequestStops } from '../src/shared/request-stops';
import { requestChecks } from '../src/server/modules/requests';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, milli as q, ok } from './helpers';

let ctx: TestContext;
let today: string;
let supplierId: number;
let bathId: number;
let barId: number;
const id: Record<string, number> = {};
const as: Record<string, string> = {};

const post = (cookie: string, url: string, body: Record<string, unknown> = {}) => api(ctx.app, cookie, 'POST', url, { clientKey: randomUUID(), ...body });
const get = async <T>(cookie: string, url: string) => (await api<T>(ctx.app, cookie, 'GET', url)).body;
const code = async (res: Promise<{ status: number; body: any }>) => (await res).body.error?.code;

let seq = 0;
/** 一箱 10 个的新物料 */
async function material(): Promise<number> {
  seq += 1;
  const units = { inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(10), issueUnit: '个', issueFactorMilli: q(1) };
  const categoryId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM material_categories WHERE code = '0806'`)[0]!.id);
  return (await ok(post(as.owner!, '/api/inventory/materials', { categoryId, name: `终止物料${seq}`, specification: '通用', ...units }), 201)).id;
}
/** 提一张已通过的需求单：每行 [物料, 数量, 单位] */
async function request(cookie: string, lines: [number, number, string?][]): Promise<PurchaseRequest> {
  const r = await ok<{ request: PurchaseRequest }>(
    post(cookie, '/api/erp/requests', { lines: lines.map(([materialId, n, unit]) => ({ materialId, name: `需求${materialId}`, purpose: '客用消耗', qtyMilli: q(n), unit: unit ?? '箱' })) }),
    201,
  );
  await ok(post(as.buyer!, `/api/erp/requests/${r.request.id}/approve`));
  return r.request;
}
/** 采购单：每行 [物料, 箱数, 需求行] */
async function order(lines: [number, number, number[]][], action: 'submit' | 'save' = 'submit'): Promise<PurchaseOrder> {
  const po = (
    await ok<{ po: PurchaseOrder }>(
      post(as.buyer!, '/api/purchase-orders', {
        supplierId,
        orderDate: today,
        lines: lines.map(([materialId, n, requestLineIds]) => ({ materialId, purchaseQtyMilli: q(n), priceCents: 5_000, requestLineIds })),
        action,
      }),
      201,
    )
  ).po;
  // 需求单转的采购单提交就确认
  expect(po.status).toBe(action === 'save' ? 'draft' : 'approved');
  return poOf(po.id);
}
const poOf = (poId: number) => get<PurchaseOrder>(as.buyer!, `/api/purchase-orders/${poId}`);
const reqOf = (requestId: number) => get<PurchaseRequest>(as.buyer!, `/api/erp/requests/${requestId}`);
const receive = (po: PurchaseOrder, lineIndex: number, pieces: number) => {
  const l = po.lines[lineIndex]!;
  return post(as.keeper!, '/api/inventory/docs', {
    docType: 'receipt',
    docDate: today,
    supplierId,
    purchaseOrderId: po.id,
    lines: [{ materialId: l.materialId, poLineId: l.id, deliveredMilli: q(pieces), acceptedMilli: q(pieces) }],
  });
};
const url = (requestId: number) => `/api/erp/requests/${requestId}/stops`;
const stopsOf = async (cookie: string, requestId: number) => (await get<RequestStops>(cookie, url(requestId))).lines;
const ask = (cookie: string, r: PurchaseRequest, over: Record<string, unknown> = {}) => post(cookie, url(r.id), { reason: '不需要了', lineIds: [r.lines[0]!.id], ...over });
const item = (l: RequestStopLine, over: Record<string, unknown> = {}) => ({ stopId: l.stop!.id, expectedBaseMilli: l.plan!.baseMilli, expectedQtyMilli: l.plan!.qtyMilli, ...over });
const approve = (cookie: string, requestId: number, items: Record<string, unknown>[], over: Record<string, unknown> = {}) =>
  post(cookie, `${url(requestId)}/act`, { action: 'approve', items, ...over });
const openLineIds = async () => (await get<{ id: number }[]>(as.buyer!, '/api/erp/requests/open-lines')).map((l) => l.id);
const told = (staff: string, title: string) => ctx.sql`SELECT body FROM oa_notifications WHERE staff_id = ${id[staff]!} AND title LIKE ${`%${title}%`}`;

beforeAll(async () => {
  ctx = await setup();
  as.owner = ctx.owner;
  today = todayIn(ctx.config.timezone);
  const depts = await ctx.sql<{ id: number; name: string }[]>`SELECT id, name FROM departments`;
  bathId = depts.find((d) => d.name === '男宾部')!.id;
  barId = depts.find((d) => d.name === '餐饮部')!.id;
  const mk = async (key: string, displayName: string, duties: string[], departmentId: number | null = null) => {
    id[key] = await createStaff(ctx.sql, { username: `rs-${key}`, displayName, role: 'backoffice', duties: duties as never, departmentId, password: PASSWORD, mustChangePassword: false });
    as[key] = await login(ctx.app, `rs-${key}`);
  };
  await mk('keeper', '库管小林', ['stock']);
  await mk('buyer', '采购小周', ['purchase']);
  await mk('buyer2', '采购小吴', ['purchase']);
  await mk('money', '财务小钱', ['payable', 'cost']);
  await mk('head', '浴区主管', ['request'], bathId);
  await mk('bath', '浴区阿梅', ['request'], bathId);
  await mk('bar', '水吧小李', ['request'], barId);
  await ctx.sql`UPDATE departments SET head_id = ${id.head!} WHERE id = ${bathId}`;
  const s = await ok<{ id: number; code: string }[]>(post(as.owner, '/api/inventory/suppliers', { code: 'RS01', name: '终止测试供应商' }), 200).catch(async () =>
    get<{ id: number; code: string }[]>(as.owner!, '/api/inventory/suppliers'),
  );
  supplierId = s.find((x) => x.code === 'RS01')!.id;
}, 120_000);
// 每条用例结束都核对：采购单行少到的数量 = 终止记录之和
afterEach(async () => expect((await requestChecks(ctx.sql)).filter((c) => !c.ok)).toEqual([]));
afterAll(async () => ctx.close());

describe('还没下单', () => {
  it('员工申请 → 等确认时不能转采购单 → 主管确认后终止、不再出现在待转采购单', async () => {
    const [a, b] = [await material(), await material()];
    const r = await request(as.bath!, [
      [a, 3],
      [b, 2],
    ]);
    const asked = await ok<{ stops: RequestStops }>(ask(as.bath!, r), 201);
    const l = asked.stops.lines[0]!;
    expect(l).toMatchObject({ stop: { status: 'pending', reason: '不需要了' }, plan: { stage: 'unordered', qtyMilli: q(3), baseMilli: null }, can: { request: false, decide: false, withdraw: true } });
    expect(await told('head', '男宾部申请终止 1 样')).toHaveLength(1);
    expect(await reqOf(r.id)).toMatchObject({ pendingStops: 1, stoppedLines: 0, openLineIds: [r.lines[1]!.id] });
    expect(await openLineIds()).not.toContain(r.lines[0]!.id);
    expect(
      await code(post(as.buyer!, '/api/purchase-orders', { supplierId, orderDate: today, lines: [{ materialId: a, purchaseQtyMilli: q(3), priceCents: 1, requestLineIds: [r.lines[0]!.id] }] })),
    ).toBe('REQUEST_LINE_STOPPED');
    // 提单人自己不能确认，别的部门看不到
    expect((await approve(as.bath!, r.id, [item(l)])).status).toBe(403);
    expect((await api(ctx.app, as.bar!, 'GET', url(r.id))).status).toBe(404);
    expect(await code(ask(as.head!, r))).toBe('STOP_EXISTS');

    const seen = (await stopsOf(as.head!, r.id))[0]!;
    expect(seen.can.decide).toBe(true);
    await ok(approve(as.head!, r.id, [item(seen)], { note: '同意' }));
    const after = await reqOf(r.id);
    expect(after).toMatchObject({ pendingStops: 0, stoppedLines: 1, status: 'approved' });
    expect(after.lines.map((x) => x.progress.state)).toEqual(['stopped', 'none']);
    expect(after.lines[0]!.progress.stoppedMilli).toBe(q(3));
    expect(await openLineIds()).toContain(r.lines[1]!.id);
    expect(await openLineIds()).not.toContain(r.lines[0]!.id);
    expect(await told('bath', `${r.docNo} 终止了 1 样`)).toHaveLength(1);
    // 终止了的不能再申请、再处理
    expect(await code(ask(as.bath!, r))).toBe('STOP_EXISTS');
    expect(await code(approve(as.head!, r.id, [item(seen)]))).toBe('INVALID_STATE');
  });

  it('主管自己申请直接终止；不同意、撤回以后照常能转采购单', async () => {
    const m = await material();
    const direct = await request(as.bath!, [[m, 1]]);
    const d = await ok<{ stops: RequestStops }>(ask(as.head!, direct, { reason: '重复提了' }), 201);
    expect(d.stops.lines[0]!.stop).toMatchObject({ status: 'approved', decidedByName: '浴区主管', stage: 'unordered' });
    expect(await told('bath', `${direct.docNo} 终止了 1 样`)).toHaveLength(1);

    const r = await request(as.bath!, [[m, 1]]);
    await ok(ask(as.bath!, r), 201);
    let l = (await stopsOf(as.head!, r.id))[0]!;
    expect(await code(post(as.head!, `${url(r.id)}/act`, { action: 'decline', items: [{ stopId: l.stop!.id }], note: '' }))).toBeTruthy();
    await ok(post(as.head!, `${url(r.id)}/act`, { action: 'decline', items: [{ stopId: l.stop!.id }], note: '周末要用' }));
    expect(await told('bath', `${r.docNo} 没同意终止`)).toHaveLength(1);
    expect(await openLineIds()).toContain(r.lines[0]!.id);
    await ok(ask(as.bath!, r), 201);
    l = (await stopsOf(as.bath!, r.id))[0]!;
    expect(l.past).toHaveLength(1);
    await ok(post(as.bath!, `${url(r.id)}/act`, { action: 'withdraw', items: [{ stopId: l.stop!.id }] }));
    expect(await openLineIds()).toContain(r.lines[0]!.id);
    await order([[m, 1, [r.lines[0]!.id]]]);
    expect((await reqOf(r.id)).lines[0]!.progress.state).toBe('ordered');
  });

  it('没通过审核的不走这里', async () => {
    const m = await material();
    const r = (await ok<{ request: PurchaseRequest }>(post(as.bath!, '/api/erp/requests', { lines: [{ materialId: m, name: '还没审', purpose: '客用消耗', qtyMilli: q(1), unit: '箱' }] }), 201))
      .request;
    expect(await code(ask(as.bath!, r))).toBe('INVALID_STATE');
  });
});

describe('已下单、还没到货', () => {
  it('采购确认以后整张没有要到的了：采购单跟着关闭；部门主管不能替采购确认', async () => {
    const m = await material();
    const r = await request(as.bath!, [[m, 2]]);
    const po = await order([[m, 2, [r.lines[0]!.id]]]);
    await ok(ask(as.head!, r), 201);
    expect(await told('buyer', '男宾部申请终止')).not.toHaveLength(0);
    expect((await poOf(po.id)).lines[0]!.requests[0]!.stop).toMatchObject({ status: 'pending' });
    const l = (await stopsOf(as.buyer!, r.id))[0]!;
    expect(l.plan).toMatchObject({ stage: 'ordered', qtyMilli: q(2), baseMilli: q(20), extraMilli: 0, closesPo: true, po: { id: po.id } });
    expect((await approve(as.head!, r.id, [item(l)])).status).toBe(403);
    await ok(approve(as.buyer!, r.id, [item(l)]));
    expect(await poOf(po.id)).toMatchObject({ status: 'closed', closeKind: 'demand_cancelled', lines: [{ stoppedMilli: q(20), baseQtyMilli: q(20) }] });
    expect((await reqOf(r.id)).lines[0]!.progress.state).toBe('stopped');
    expect((await receive(po, 0, 1)).status).not.toBe(201);
  });

  it('合并采购只减自己那一份：别的部门照常到货，多收拦下，到齐算到齐', async () => {
    const m = await material();
    const bath = await request(as.bath!, [[m, 3]]);
    const bar = await request(as.bar!, [[m, 2]]);
    const po = await order([[m, 5, [bath.lines[0]!.id, bar.lines[0]!.id]]]);
    await ok(ask(as.bath!, bath), 201);
    const l = (await stopsOf(as.buyer!, bath.id))[0]!;
    expect(l.plan).toMatchObject({ qtyMilli: q(3), baseMilli: q(30), extraMilli: 0, closesPo: false, othersWaiting: 1 });
    await ok(approve(as.buyer!, bath.id, [item(l)]));
    expect(await poOf(po.id)).toMatchObject({ status: 'approved', lines: [{ stoppedMilli: q(30), breakdown: { stoppedMilli: q(30), notArrivedMilli: q(20) } }] });
    expect((await receive(po, 0, 21)).status).not.toBe(201);
    await ok(receive(po, 0, 20), 201);
    expect(await poOf(po.id)).toMatchObject({ receiving: 'full', lines: [{ breakdown: { notArrivedMilli: 0 } }] });
    expect((await reqOf(bar.id)).lines[0]!.progress.state).toBe('received');
    expect((await reqOf(bath.id)).lines[0]!.progress.state).toBe('stopped');
  });

  it('到了一部分：只终止没到的；全到了的不能申请，提示走退库', async () => {
    const m = await material();
    const r = await request(as.bath!, [[m, 3]]);
    const po = await order([[m, 3, [r.lines[0]!.id]]]);
    await ok(receive(po, 0, 10), 201);
    await ok(ask(as.bath!, r), 201);
    const l = (await stopsOf(as.buyer!, r.id))[0]!;
    expect(l.plan).toMatchObject({ qtyMilli: q(2), baseMilli: q(20), closesPo: false });
    await ok(approve(as.buyer!, r.id, [item(l)]));
    expect(await poOf(po.id)).toMatchObject({ status: 'approved', receiving: 'full' });
    expect((await reqOf(r.id)).lines[0]!.progress).toMatchObject({ state: 'received', receivedMilli: q(10), stoppedMilli: q(2) });

    const all = await request(as.bath!, [[m, 1]]);
    const po2 = await order([[m, 1, [all.lines[0]!.id]]]);
    await ok(receive(po2, 0, 10), 201);
    const line = (await stopsOf(as.bath!, all.id))[0]!;
    expect(line).toMatchObject({ can: { request: false } });
    expect(line.blocked).toContain('退库');
    expect(await code(ask(as.bath!, all))).toBe('STOP_NOT_ALLOWED');
  });

  it('按整箱多订的：默认一起终止，也可以照收', async () => {
    const m = await material();
    for (const keepExtra of [false, true]) {
      const r = await request(as.bath!, [[m, 25, '个']]);
      const po = await order([[m, 3, [r.lines[0]!.id]]]);
      await ok(ask(as.bath!, r), 201);
      const l = (await stopsOf(as.buyer!, r.id))[0]!;
      expect(l.plan).toMatchObject({ qtyMilli: q(25), baseMilli: q(30), extraMilli: q(5), closesPo: true });
      await ok(approve(as.buyer!, r.id, [item(l, { keepExtra })]));
      expect(await poOf(po.id)).toMatchObject(keepExtra ? { status: 'approved', lines: [{ stoppedMilli: q(25) }] } : { status: 'closed', lines: [{ stoppedMilli: q(30) }] });
      if (keepExtra) await ok(receive(po, 0, 5), 201);
    }
  });

  it('下单以后改了装箱数：按采购单上存的换算分，不少留别的部门的货', async () => {
    const m = await material();
    const bath = await request(as.bath!, [[m, 1]]);
    const bar = await request(as.bar!, [[m, 1]]);
    const po = await order([[m, 2, [bath.lines[0]!.id, bar.lines[0]!.id]]]);
    // 下单时一箱 10 个；后来物料档案改成一箱 5 个
    await ctx.sql`UPDATE materials SET purchase_factor_milli = ${q(5)} WHERE id = ${m}`;
    await ok(ask(as.bath!, bath), 201);
    const l = (await stopsOf(as.buyer!, bath.id))[0]!;
    expect(l.plan).toMatchObject({ qtyMilli: q(1), baseMilli: q(10), extraMilli: 0 });
    await ok(approve(as.buyer!, bath.id, [item(l)]));
    expect((await poOf(po.id)).lines[0]!.stoppedMilli).toBe(q(10));
    await ok(receive(po, 0, 10), 201);
  });

  it('终止以后发给供应商的旧链接作废；重新发的只列还要的数量与金额', async () => {
    const m = await material();
    const bath = await request(as.bath!, [[m, 1]]);
    const bar = await request(as.bar!, [[m, 1]]);
    const po = await order([[m, 2, [bath.lines[0]!.id, bar.lines[0]!.id]]]);
    const send = async (kind: 'po_confirm' | 'delivery') => (await ok<{ token: string }>(post(as.buyer!, `/api/purchase-orders/${po.id}/supplier-links`, { kind }), 201)).token;
    const view = (token: string) => ctx.app.inject({ method: 'GET', url: `/api/public/supplier/${token}` });
    const reply = (token: string, payload: Record<string, unknown>) =>
      ctx.app.inject({ method: 'POST', url: `/api/public/supplier/${token}/reply`, payload: { clientKey: randomUUID(), name: '老周', ...payload } });
    expect((await reply(await send('po_confirm'), { promisedDate: today })).statusCode).toBe(200);
    const old = await send('delivery');
    expect((await view(old)).json().snapshot).toMatchObject({ totalCents: 10_000, lines: [{ amountCents: 10_000 }] });
    await ok(ask(as.bath!, bath), 201);
    // 只是申请，链接照用
    expect((await view(old)).statusCode).toBe(200);
    await ok(approve(as.buyer!, bath.id, [item((await stopsOf(as.buyer!, bath.id))[0]!)]));
    expect((await view(old)).statusCode).toBe(404);
    expect((await reply(old, { shipDate: today, lines: [{ lineId: po.lines[0]!.id, qtyMilli: q(2) }] })).statusCode).toBe(404);
    // 确认过的不用再确认一遍，直接重新发发货链接
    expect((await view(await send('delivery'))).json().snapshot).toMatchObject({ totalCents: 5_000, lines: [{ amountCents: 5_000 }] });
  });

  it('申请以后又到了货：按旧数量确认会被拒绝；采购单没确认的先不能确认', async () => {
    const m = await material();
    const r = await request(as.bath!, [[m, 2]]);
    const po = await order([[m, 2, [r.lines[0]!.id]]], 'save');
    await ok(ask(as.bath!, r), 201);
    const early = (await stopsOf(as.buyer!, r.id))[0]!;
    expect(early.plan).toBeNull();
    expect(early.blocked).toContain('还没确认');
    expect(await code(approve(as.buyer!, r.id, [{ stopId: early.stop!.id, expectedBaseMilli: q(20), expectedQtyMilli: q(2) }]))).toBe('STOP_BLOCKED');
    await ok(post(as.buyer!, `/api/purchase-orders/${po.id}/submit`));
    const l = (await stopsOf(as.buyer!, r.id))[0]!;
    await ok(receive(po, 0, 10), 201);
    expect(await code(approve(as.buyer!, r.id, [item(l)]))).toBe('STOP_CHANGED');
    const now = (await stopsOf(as.buyer!, r.id))[0]!;
    await ok(approve(as.buyer!, r.id, [item(now)]));
    expect((await poOf(po.id)).lines[0]).toMatchObject({ stoppedMilli: q(10), receivedMilli: q(10) });
  });

  it('申请以后采购单先被关闭：还能确认，只记需求行，不动采购单', async () => {
    const m = await material();
    const r = await request(as.bath!, [[m, 2]]);
    const po = await order([[m, 2, [r.lines[0]!.id]]]);
    await ok(ask(as.bath!, r), 201);
    await ok(post(as.buyer!, `/api/purchase-orders/${po.id}/close`, { reason: '供应商没货' }));
    const l = (await stopsOf(as.buyer!, r.id))[0]!;
    expect(l.plan).toMatchObject({ baseMilli: 0, qtyMilli: q(2) });
    await ok(approve(as.buyer!, r.id, [item(l)]));
    expect(await poOf(po.id)).toMatchObject({ status: 'closed', closeReason: '供应商没货', lines: [{ stoppedMilli: 0 }] });
  });

  it('改版不能把终止的数量改没：数量减到已收加已终止以下、删行、换物料都拒绝', async () => {
    const m = await material();
    const bath = await request(as.bath!, [[m, 3]]);
    const bar = await request(as.bar!, [[m, 2]]);
    const po = await order([[m, 5, [bath.lines[0]!.id, bar.lines[0]!.id]]]);
    await ok(ask(as.bath!, bath), 201);
    await ok(approve(as.buyer!, bath.id, [item((await stopsOf(as.buyer!, bath.id))[0]!)]));
    const l = po.lines[0]!;
    const other = await material();
    const revise = (lines: Record<string, unknown>[]) => post(as.buyer!, `/api/purchase-orders/${po.id}/revise`, { supplierId, orderDate: today, reason: '试试改版', lines });
    const base = { id: l.id, materialId: m, purchaseQtyMilli: q(5), priceCents: 5_000, requestLineIds: l.requests.map((x) => x.lineId) };
    expect(await code(revise([{ ...base, purchaseQtyMilli: q(2) }]))).toBe('PO_QTY_BELOW_STOPPED');
    expect(await code(revise([{ materialId: other, purchaseQtyMilli: q(1), priceCents: 100, requestLineIds: [] }]))).toBe('PO_LINE_RECEIVED');
    expect(await code(revise([{ ...base, materialId: other, requestLineIds: [] }]))).toBe('PO_LINE_STOPPED');
  });

  it('已经登记发票的通知财务，不带金额；采购看不到的人也拿不到价格', async () => {
    const m = await material();
    const r = await request(as.bath!, [[m, 2]]);
    const po = await order([[m, 2, [r.lines[0]!.id]]]);
    await ctx.sql.begin(async (tx) => {
      const [i] = await tx<{ id: number }[]>`
        INSERT INTO supplier_invoices (invoice_no, supplier_id, invoice_date, total_cents, tax_cents, tax_rate_bp, client_key, request_hash, created_by)
        VALUES ('RS-0001', ${supplierId}, ${today}, 10000, 0, 0, ${randomUUID()}, 'x', ${id.money!}) RETURNING id`;
      await tx`INSERT INTO supplier_invoice_lines (invoice_id, purchase_order_id, amount_cents) VALUES (${i!.id}, ${po.id}, 10000)`;
    });
    await ok(ask(as.bath!, r), 201);
    const res = await ok(approve(as.buyer!, r.id, [item((await stopsOf(as.buyer!, r.id))[0]!)]));
    expect(JSON.stringify(res)).not.toMatch(/cents|price/i);
    const [n] = await told('money', po.docNo);
    expect(n!.body).toContain('已经登记发票');
    expect(n!.body).not.toMatch(/100|¥/);
  });
});

describe('并发与重提', () => {
  it('原样重提拿回原结果；同编号换内容拒绝；确认作废的编号晚到被拒', async () => {
    const m = await material();
    const r = await request(as.bath!, [[m, 2]]);
    const po = await order([[m, 2, [r.lines[0]!.id]]]);
    const body = { clientKey: randomUUID(), reason: '不需要了', lineIds: [r.lines[0]!.id] };
    const two = await Promise.all([1, 2].map(() => api(ctx.app, as.bath!, 'POST', url(r.id), body)));
    expect(two.map((x) => x.status).sort()).toEqual([200, 201]);
    expect(await code(api(ctx.app, as.bath!, 'POST', url(r.id), { ...body, reason: '换个原因' }))).toBe('IDEMPOTENCY_CONFLICT');
    const l = (await stopsOf(as.buyer!, r.id))[0]!;
    const yes = { clientKey: randomUUID(), action: 'approve', note: '', items: [item(l)] };
    const acts = await Promise.all([1, 2].map(() => api(ctx.app, as.buyer!, 'POST', `${url(r.id)}/act`, yes)));
    expect(acts.map((x) => x.status)).toEqual([200, 200]);
    expect(acts.map((x) => x.body.replayed).sort()).toEqual([false, true]);
    expect((await poOf(po.id)).lines[0]!.stoppedMilli).toBe(q(20));
    const lost = randomUUID();
    await ok(api(ctx.app, as.bath!, 'POST', `/api/erp/ops/${lost}/abandon`, { type: 'request_stop', summary: '没提成的终止' }));
    expect(await code(ask(as.bath!, await request(as.bath!, [[m, 1]]), { clientKey: lost }))).toBe('OP_ABANDONED');
  });

  it('主管确认以后被调走、看不到这张单了：原样重提仍说已成，不回「不存在」', async () => {
    const r = await request(as.bath!, [[await material(), 1]]);
    await ok(ask(as.bath!, r), 201);
    const yes = { clientKey: randomUUID(), action: 'approve', note: '', items: [item((await stopsOf(as.head!, r.id))[0]!)] };
    await ok(api(ctx.app, as.head!, 'POST', `${url(r.id)}/act`, yes));
    const moveHead = async (departmentId: number, headId: number | null) => {
      await ctx.sql`UPDATE staff SET department_id = ${departmentId} WHERE id = ${id.head!}`;
      await ctx.sql`UPDATE departments SET head_id = ${headId} WHERE id = ${bathId}`;
    };
    await moveHead(barId, null);
    try {
      expect((await api(ctx.app, as.head!, 'GET', url(r.id))).status).toBe(404);
      expect(await ok(api(ctx.app, as.head!, 'POST', `${url(r.id)}/act`, yes))).toEqual({ stops: { id: r.id }, replayed: true });
    } finally {
      await moveHead(bathId, id.head!);
    }
  });

  it('两位采购同时确认同一条：只成一次，数量不会减两遍', async () => {
    const m = await material();
    const bath = await request(as.bath!, [[m, 1]]);
    const bar = await request(as.bar!, [[m, 3]]);
    const po = await order([[m, 4, [bath.lines[0]!.id, bar.lines[0]!.id]]]);
    await ok(ask(as.bath!, bath), 201);
    const l = (await stopsOf(as.buyer!, bath.id))[0]!;
    const race = await Promise.all([as.buyer!, as.buyer2!].map((c) => approve(c, bath.id, [item(l)])));
    expect(race.map((x) => x.status).sort()).toEqual([200, 409]);
    expect((await poOf(po.id)).lines[0]!.stoppedMilli).toBe(q(10));
  });

  it('确认终止和收货同时来：到货加终止不会超过订购数量', async () => {
    const m = await material();
    for (let i = 0; i < 4; i++) {
      const r = await request(as.bath!, [[m, 2]]);
      const po = await order([[m, 2, [r.lines[0]!.id]]]);
      await ok(ask(as.bath!, r), 201);
      const l = (await stopsOf(as.buyer!, r.id))[0]!;
      const [a, b] = await Promise.all([approve(as.buyer!, r.id, [item(l)]), receive(po, 0, 20)]);
      expect([a.status === 200, b.status === 201].filter(Boolean), `${a.status} ${JSON.stringify(a.body.error)} / ${b.status} ${JSON.stringify(b.body.error)}`).toHaveLength(1);
      const line = (await poOf(po.id)).lines[0]!;
      expect(line.stoppedMilli + line.receivedMilli).toBe(q(20));
    }
  });

  it('申请终止和转采购单同时来：不会死锁，结果对得上', async () => {
    const m = await material();
    for (let i = 0; i < 4; i++) {
      const r = await request(as.bath!, [[m, 1]]);
      const lineId = r.lines[0]!.id;
      const [a, b] = await Promise.all([
        ask(as.head!, r),
        post(as.buyer!, '/api/purchase-orders', { supplierId, orderDate: today, lines: [{ materialId: m, purchaseQtyMilli: q(1), priceCents: 5_000, requestLineIds: [lineId] }] }),
      ]);
      expect(
        [a.status, b.status].every((s) => s < 500),
        JSON.stringify([a.body, b.body]),
      ).toBe(true);
      const l = (await reqOf(r.id)).lines[0]!.progress;
      // 先终止：转不了；先转单：主管的申请变成等采购确认，或请他刷新后重来
      if (b.status === 201) expect(l.state).toBe('ordered');
      else expect(l.state).toBe('stopped');
    }
  });

  it('申请终止和从总仓补发同时来：不会互相卡死，先补发的算数，剩下的终止', async () => {
    const m = await material();
    const stock = await order([[m, 1, []]], 'save');
    await ok(post(as.owner!, `/api/purchase-orders/${stock.id}/submit`));
    if ((await poOf(stock.id)).status !== 'approved') await ok(post(as.owner!, `/api/purchase-orders/${stock.id}/approve`));
    await ok(receive(stock, 0, 10), 201);
    const r = await request(as.bath!, [[m, 4, '个']]);
    // 补发锁住需求行以后要取领料单号：先占着单号，让终止在这时候进来
    await ctx.sql`INSERT INTO doc_counters (doc_type, business_date, last_no) VALUES ('inv_issue', ${today}, 0) ON CONFLICT DO NOTHING`;
    let dispatch!: Promise<{ status: number; body: any }>;
    let stop!: Promise<{ status: number; body: any }>;
    const waiting = async (n: number) => {
      for (let i = 0; i < 100; i++) {
        const [c] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (c!.n >= n) return;
        await new Promise((done) => setTimeout(done, 20));
      }
      throw new Error(`没有等到 ${n} 个在排队的事务`);
    };
    await ctx.sql.begin(async (tx) => {
      await tx`SELECT 1 FROM doc_counters WHERE doc_type = 'inv_issue' AND business_date = ${today} FOR UPDATE`;
      dispatch = post(as.keeper!, `/api/inventory/dispatch/lines/${r.lines[0]!.id}/issue`, { qtyMilli: q(1) });
      await waiting(1);
      stop = ask(as.head!, r);
      await waiting(2);
    });
    await ok(dispatch);
    await ok(stop, 201);
    expect((await stopsOf(as.head!, r.id))[0]!.stop).toMatchObject({ status: 'approved', qtyMilli: q(3) });
  });

  it('一次同意几行：同一行采购单里的两行需求各减各的，最后一行让采购单关闭', async () => {
    const m = await material();
    const r = await request(as.bath!, [
      [m, 1],
      [m, 2],
    ]);
    const po = await order([[m, 3, r.lines.map((l) => l.id)]]);
    await ok(ask(as.bath!, r, { lineIds: r.lines.map((l) => l.id) }), 201);
    const lines = await stopsOf(as.buyer!, r.id);
    await ok(
      approve(
        as.buyer!,
        r.id,
        lines.map((l) => item(l)),
      ),
    );
    expect(await poOf(po.id)).toMatchObject({ status: 'closed', lines: [{ stoppedMilli: q(30) }] });
  });
});

describe('数据库', () => {
  it('确认后的采购单行只放行终止数量往上加；处理过的终止不能改、不能删', async () => {
    const [l] = await ctx.sql<
      { id: number; poId: number }[]
    >`SELECT pl.id, pl.po_id FROM purchase_order_lines pl JOIN purchase_orders p ON p.id = pl.po_id WHERE p.status = 'approved' AND pl.stopped_milli > 0 LIMIT 1`;
    const tries = [
      ctx.sql`UPDATE purchase_order_lines SET stopped_milli = 0 WHERE id = ${l!.id}`,
      ctx.sql`UPDATE purchase_order_lines SET stopped_milli = stopped_milli + 1, price_cents = 1 WHERE id = ${l!.id}`,
      ctx.sql`UPDATE purchase_order_lines SET stopped_milli = base_qty_milli + 1 WHERE id = ${l!.id}`,
      ctx.sql`UPDATE request_line_stops SET reason = '改一改' WHERE status = 'approved'`,
      ctx.sql`DELETE FROM request_line_stops`,
    ];
    for (const t of tries) await expect(t).rejects.toThrow();
  });

  it('回滚脚本能把结构退回去、只去掉这一类操作编号', async () => {
    const down = (f: string) => readFileSync(new URL(`../docs/rollback/${f}`, import.meta.url), 'utf8').replace(/^(BEGIN|COMMIT);$/gm, '');
    const undo = new Error('演练完退回');
    await expect(
      ctx.sql.begin(async (tx) => {
        const checkOf = async () => (await tx<{ def: string }[]>`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'idempotency_keys_op_type_check'`)[0]!.def;
        const before = await checkOf();
        expect(before).toContain('request_stop');
        await tx.unsafe(down('1086_request_line_stops_validate.down.sql'));
        await tx.unsafe(down('1085_request_line_stops.down.sql'));
        const after = await checkOf();
        expect(after).not.toContain("'request_stop'");
        for (const t of ['dept_return', 'virtual_asset', 'purchase_request']) expect(after).toContain(`'${t}'`);
        expect(await tx`SELECT 1 FROM information_schema.columns WHERE table_name = 'purchase_order_lines' AND column_name = 'stopped_milli'`).toHaveLength(0);
        throw undo;
      }),
    ).rejects.toBe(undo);
  });
});

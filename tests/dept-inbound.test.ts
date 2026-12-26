// 部门入库（店主 2026-12-25 放行，docs/DEPT_ASSETS.md 第 6.2 节，迁移 1114、1115）：直接送到部门的、自己买的。
// 拦的是：没签字就进了库存、登记的人自己签字、自己买的记了应付（和报销重复）、部门碰别的部门、搜不到的东西要重填、并发签字开出两张收货单。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { todayIn } from '../src/server/modules/inventory/common';
import { inventoryChecks } from '../src/server/modules/inventory/reports';
import { expenseChecks } from '../src/server/modules/expenses';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext, useLegacyQuoteThreshold } from './helpers';

let ctx: TestContext;
let today: string;
const who: Record<string, string> = {};
const ids: Record<string, number> = {};
let supplierId = 0;
let bath = { id: 0, wh: 0 };
let spa = { id: 0, wh: 0 };
const q = (n: number) => Math.round(n * 1000);
type Res = { status: number; body: any };
const ok = async (p: Promise<Res>, status = 200) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const bad = async (p: Promise<Res>, status: number, code?: string) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  if (code) expect(r.body.error.code).toBe(code);
};
const get = (u: string, url: string) => api(ctx.app, who[u]!, 'GET', url) as Promise<Res>;
const post = (u: string, url: string, body: Record<string, unknown>) => api(ctx.app, who[u]!, 'POST', url, { clientKey: randomUUID(), ...body }) as Promise<Res>;
const URL = '/api/erp/dept-inbounds';
const material = async (tag: string, refPriceCents: number | null = null) => {
  const units = { inventoryUnit: '个', purchaseUnit: '箱', purchaseFactorMilli: q(10), issueUnit: '个', issueFactorMilli: q(1) };
  const categoryId = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM material_categories WHERE code = '0806'`)[0]!.id);
  return Number((await ok(post('owner', '/api/inventory/materials', { categoryId, name: `入库物料${tag}`, specification: '通用', ...units, refPriceCents }), 201)).id);
};
/** 每次一张不一样的图：在 PNG 后面补几个字节 */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let shot = 0;
const photo = async (u: string) => Number((await ok(post(u, `${URL}/photos`, { mime: 'image/png', data: Buffer.concat([PNG, Buffer.from([++shot])]).toString('base64') }), 201)).id);
const register = async (u: string, body: Record<string, unknown>) => post(u, URL, { departmentId: bath.id, gotOn: today, photoImageIds: [await photo(u)], ...body });
const act = (u: string, id: number, body: Record<string, unknown>) => post(u, `${URL}/${id}/act`, body);
const deptStock = async (materialId: number, wh = bath.wh) =>
  Number((await ctx.sql<{ s: number }[]>`SELECT coalesce(sum(stock_milli), 0) AS s FROM warehouse_stock WHERE warehouse_id = ${wh} AND material_id = ${materialId}`)[0]!.s);
const apTotal = async () => Number((await ctx.sql<{ c: number }[]>`SELECT coalesce(sum(amount_delta_cents), 0) AS c FROM ap_entries`)[0]!.c);
const all = (b: { lines: { id: number; qtyMilli: number }[] }, extra: Record<string, unknown> = {}) => b.lines.map((l) => ({ lineId: l.id, receivedMilli: l.qtyMilli, ...extra }));

beforeAll(async () => {
  ctx = await setup();
  await useLegacyQuoteThreshold(ctx);
  today = todayIn(ctx.config.timezone);
  who.owner = ctx.owner;
  const depts = await ctx.sql<{ id: number; name: string; wh: number }[]>`SELECT d.id, d.name, w.id AS wh FROM departments d JOIN warehouses w ON w.department_id = d.id AND w.store_id = 1`;
  bath = depts.find((d) => d.name === '男宾部')!;
  spa = depts.find((d) => d.name === '康美部')!;
  for (const [u, duties, dept] of [
    ['di_keeper', ['stock'], null],
    ['di_keeper2', ['stock'], bath.id],
    ['di_buyer', ['purchase'], null],
    ['di_bath', ['request'], bath.id],
    ['di_spa', ['request'], spa.id],
  ] as const) {
    ids[u] = Number(await createStaff(ctx.sql, { username: u, displayName: u, role: 'backoffice', password: PASSWORD, duties: [...duties], mustChangePassword: false }));
    if (dept) await ctx.sql`UPDATE staff SET department_id = ${dept} WHERE id = ${ids[u]!}`;
  }
  // 既是浴区的人、又管库存：登记了自己的，不能自己签
  await ctx.sql`UPDATE staff SET permission_adjust = ${ctx.sql.json({ add: ['deptStock.operate'], remove: [] })} WHERE id = ${ids.di_keeper2!}`;
  for (const u of Object.keys(ids)) who[u] = await login(ctx.app, u);
  const list = (await post('owner', '/api/inventory/suppliers', { code: 'DI1', name: '直送供应商' })).body as { id: number; code: string }[];
  supplierId = Number(list.find((x) => x.code === 'DI1')!.id);
});
afterAll(async () => {
  await ctx?.close();
});

test('部门入库', async ({ step }) => {
  await step('自己买的：签字前库存不动；登记的人不能自己签；签字后按登记的金额进小仓，不记应付；照片挂在收货单上', async () => {
    const m = await material('DI01', 5000);
    const before = await apTotal();
    const body = { kind: 'self', shop: '街口五金店', lines: [{ materialId: m, qtyMilli: q(3), amountCents: 1000 }] };
    const b = (await ok(register('di_keeper2', body), 201)).inbound;
    expect(b).toMatchObject({ status: 'submitted', kind: 'self', supplier: null, can: { cancel: true, sign: false } });
    expect(await deptStock(m)).toBe(0);
    await bad(act('di_keeper2', b.id, { action: 'sign', lines: all(b) }), 403);
    await bad(act('di_bath', b.id, { action: 'sign', lines: all(b) }), 403);
    const done = (await ok(act('di_keeper', b.id, { action: 'sign', lines: all(b) }))).inbound;
    expect(done.status).toBe('received');
    expect([await deptStock(m), await apTotal()]).toEqual([q(3), before]);
    const doc = (await get('owner', `/api/inventory/docs/${done.receipt.id}`)).body;
    expect(doc).toMatchObject({ docType: 'receipt', status: 'confirmed', amountCents: 1000, supplier: null, direct: true, noPo: true, warehouse: { id: bath.wh } });
    expect(doc.lines[0].priceCents).toBe(3333);
    expect(doc.attachments).toHaveLength(1);
    // 平均成本照实际花的钱：10 元 / 3 个
    expect(Number((await ctx.sql<{ c: number }[]>`SELECT avg_cost_e4 AS c FROM materials WHERE id = ${m}`)[0]!.c)).toBe(3_333_333);
    await bad(post('di_buyer', '/api/purchase-orders/backfill', { receiptDocId: done.receipt.id }), 409, 'NO_SUPPLIER');
    // 冲销：库存冲回，登记上写着已冲销
    await ok(post('owner', `/api/inventory/docs/${done.receipt.id}/void`, { reason: '登记重复' }));
    expect(await deptStock(m)).toBe(0);
    expect((await get('di_bath', `${URL}/${b.id}`)).body.receipt.voided).toBe(true);
  });

  await step('直接送到部门、没有采购单：库管写原因、照票据填价，记供应商应付；实收少了按实收；不填原因、多填数量被拒', async () => {
    const m = await material('DI02');
    const before = await apTotal();
    const b = (await ok(register('di_bath', { kind: 'direct', supplierId, lines: [{ materialId: m, qtyMilli: q(20) }] }), 201)).inbound;
    await bad(act('di_keeper', b.id, { action: 'sign', lines: all(b, { priceCents: 700 }) }), 400);
    await bad(act('di_keeper', b.id, { action: 'sign', note: '送错门', lines: [{ lineId: b.lines[0].id, receivedMilli: q(21), priceCents: 700 }] }), 400);
    // 没有参考价、又没填价：不按 0 入账
    await bad(act('di_keeper', b.id, { action: 'sign', note: '冰箱直接送浴区', lines: all(b) }), 422, 'RECEIPT_PRICE_UNKNOWN');
    const done = (await ok(act('di_keeper', b.id, { action: 'sign', note: '冰箱直接送浴区，少 10 个', lines: [{ lineId: b.lines[0].id, receivedMilli: q(10), priceCents: 700 }] }))).inbound;
    expect(done.lines[0].receivedMilli).toBe(q(10));
    expect([await deptStock(m), await apTotal()]).toEqual([q(10), before + 700]);
    expect((await ctx.sql<{ title: string }[]>`SELECT title FROM oa_notifications WHERE staff_id = ${ids.di_bath!} AND ref_type = 'dept_inbound' AND ref_id = ${b.id}`)[0]!.title).toContain('已入库');
  });

  await step('接着采购单收：只列给本部门买的；签字后采购单算到货，送货单价不一样的走价格确认；同一张采购单在等签字时不能再登记', async () => {
    const m = await material('DI03');
    const { request } = await ok(post('di_bath', '/api/erp/requests', { lines: [{ name: '直送的东西', materialId: m, qtyMilli: q(20), unit: '个', purpose: '客用消耗' }] }), 201);
    await ok(post('di_buyer', `/api/erp/requests/${request.id}/approve`, {}));
    const { po } = await ok(
      post('owner', '/api/purchase-orders', {
        supplierId,
        orderDate: today,
        approveNow: true,
        lines: [{ materialId: m, purchaseQtyMilli: q(2), priceCents: 1000, requestLineIds: [request.lines[0].id] }],
      }),
      201,
    );
    expect((await get('di_spa', `${URL}/pos?departmentId=${spa.id}`)).body).toEqual([]);
    await bad(get('di_spa', `${URL}/pos?departmentId=${bath.id}`), 403);
    const [mine] = (await get('di_bath', `${URL}/pos?departmentId=${bath.id}`)).body;
    expect(mine).toMatchObject({ id: po.id, supplier: { id: supplierId }, lines: [{ materialId: m, dueMilli: q(20) }] });
    expect(JSON.stringify(mine)).not.toContain('Cents');
    const body = { kind: 'direct', supplierId, purchaseOrderId: po.id, lines: [{ materialId: m, poLineId: mine.lines[0].id, qtyMilli: q(20) }] };
    const b = (await ok(register('di_bath', body), 201)).inbound;
    expect(b.lines[0].poPriceCents).toBeNull();
    await bad(register('di_bath', body), 422, 'PO_NOT_FOUND');
    expect((await get('di_keeper', `${URL}/${b.id}`)).body.lines[0].poPriceCents).toBe(1000);
    const before = await apTotal();
    const done = (await ok(act('di_keeper', b.id, { action: 'sign', note: '大件直接送浴区', lines: all(b, { priceCents: 1100 }) }))).inbound;
    expect([await deptStock(m), await apTotal()]).toEqual([q(20), before + 2000]);
    expect((await get('owner', `/api/purchase-orders/${po.id}`)).body.receiving).toBe('full');
    expect((await get('di_buyer', `/api/inventory/docs/${done.receipt.id}`)).body.priceDiffs).toMatchObject([{ status: 'pending', poPriceCents: 1000, actualPriceCents: 1100 }]);
  });

  await step('采购单直接送到部门，等于那条申购已经发到：不再占总仓留的货，也不提示补发；只到一部分照差的算；收货单冲销以后又排回来', async () => {
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockHoldEnabled: true }) as Promise<Res>);
    const m = await material('DI03H', 100);
    const ask = async (u: string, unit: string, n: number) =>
      (await ok(post(u, '/api/erp/requests', { lines: [{ name: '直送留货', materialId: m, qtyMilli: q(n), unit, purpose: '客用消耗' }] }), 201)).request;
    const mine = await ask('di_bath', '箱', 2);
    const other = await ask('di_spa', '个', 5);
    await ok(post('di_buyer', `/api/erp/requests/${mine.id}/approve`, {}));
    const { po } = await ok(
      post('owner', '/api/purchase-orders', {
        supplierId,
        orderDate: today,
        approveNow: true,
        lines: [{ materialId: m, purchaseQtyMilli: q(2), priceCents: 1000, requestLineIds: [mine.lines[0].id] }],
      }),
      201,
    );
    const need = async (r: { id: number }) => {
      const [h] = await ctx.sql<{ need: number; held: number }[]>`SELECT need_milli AS need, held_milli AS held FROM request_holds WHERE request_id = ${r.id}`;
      return [Number(h!.need), Number(h!.held)];
    };
    const inbound = async (n: number) => {
      const b = (await ok(register('di_bath', { kind: 'direct', supplierId, purchaseOrderId: po.id, lines: [{ materialId: m, poLineId: po.lines[0].id, qtyMilli: q(n) }] }), 201)).inbound;
      return (await ok(act('di_keeper', b.id, { action: 'sign', note: '大件直接送浴区', lines: all(b) }))).inbound;
    };
    expect(await need(mine)).toEqual([q(20), 0]);
    await inbound(10);
    expect(await need(mine)).toEqual([q(10), 0]);
    const last = await inbound(10);
    expect(await need(mine)).toEqual([0, 0]);
    // 每签一次只记一笔发配，各记各的收货单，合起来正好是要的 2 箱
    const issues = () =>
      ctx.sql<{ docId: number; qty: number; live: boolean }[]>`
        SELECT i.inv_doc_id AS doc_id, i.qty_milli AS qty, d.status = 'confirmed' AS live FROM request_line_issues i JOIN inv_docs d ON d.id = i.inv_doc_id
        WHERE i.request_id = ${mine.id} ORDER BY i.id`;
    const issuedOf = async () => (await issues()).filter((i) => i.live).map((i) => Number(i.qty));
    expect(await issuedOf()).toEqual([q(1), q(1)]);
    expect(Number((await issues())[1]!.docId)).toBe(last.receipt.id);
    // 总仓来了 10 个：给还差着的别的部门，不再留给已经收到的浴区
    await ok(post('owner', '/api/inventory/docs', { action: 'submit', approveNow: true, docType: 'opening', docDate: today, lines: [{ materialId: m, qtyMilli: q(10) }] }), 201);
    expect([await need(mine), await need(other)]).toEqual([
      [0, 0],
      [q(5), q(5)],
    ]);
    const line = (await get('owner', `/api/erp/requests/${mine.id}`)).body.lines[0];
    expect(line.reissue?.pendingMilli ?? 0).toBe(0);
    // 冲销最后一批：又差 10 个，排回去，剩下没留出去的 5 个不够一箱
    await ok(post('owner', `/api/inventory/docs/${last.receipt.id}/void`, { reason: '登记错了' }));
    expect(await need(mine)).toEqual([q(10), 0]);
    expect(await issuedOf()).toEqual([q(1)]);
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { stockHoldEnabled: false }) as Promise<Res>);
  });

  await step('系统里搜不到：先交上去通知采购；没补物料不能签；采购补上、折好数量，库管接着签，部门不用重填', async () => {
    const b = (await ok(register('di_bath', { kind: 'self', lines: [{ itemName: '新款防滑垫', itemUnit: '包', qtyMilli: q(2), amountCents: 6000 }] }), 201)).inbound;
    expect((await ctx.sql`SELECT 1 FROM oa_notifications WHERE staff_id = ${ids.di_buyer!} AND ref_type = 'dept_inbound' AND ref_id = ${b.id}`).length).toBe(1);
    expect((await get('di_buyer', `${URL}?missing=1`)).body.items.map((x: { id: number }) => x.id)).toEqual([b.id]);
    await bad(act('di_keeper', b.id, { action: 'sign', lines: all(b) }), 409, 'ITEMS_MISSING');
    const m = await material('DI04');
    const lines = [{ lineId: b.lines[0].id, materialId: m, qtyMilli: q(24) }];
    await bad(act('di_bath', b.id, { action: 'link', lines }), 403);
    const linked = (await ok(act('di_buyer', b.id, { action: 'link', lines }))).inbound;
    expect(linked.lines[0]).toMatchObject({ itemName: '新款防滑垫', itemUnit: '包', qtyMilli: q(24), amountCents: 6000, material: { id: m } });
    await bad(act('di_buyer', b.id, { action: 'link', lines }), 409);
    await ok(act('di_keeper', b.id, { action: 'sign', lines: all(linked) }));
    expect(await deptStock(m)).toBe(q(24));
  });

  await step('撤回、退回；别的部门看不到、动不了；没照片、没金额、自己选了供应商的不收；别人传的照片不能用', async () => {
    const m = await material('DI05', 100);
    const line = { materialId: m, qtyMilli: q(1), amountCents: 100 };
    await bad(register('di_spa', { kind: 'self', lines: [line] }), 403);
    await bad(register('di_bath', { kind: 'self', photoImageIds: [], lines: [line] }), 400);
    await bad(register('di_bath', { kind: 'self', lines: [{ ...line, amountCents: null }] }), 400);
    await bad(register('di_bath', { kind: 'self', supplierId, lines: [line] }), 400);
    await bad(register('di_bath', { kind: 'direct', lines: [line] }), 400);
    const others = await photo('di_spa');
    await bad(register('di_bath', { kind: 'self', photoImageIds: [others], lines: [line] }), 400);
    const b = (await ok(register('di_bath', { kind: 'self', lines: [line] }), 201)).inbound;
    await bad(get('di_spa', `${URL}/${b.id}`), 404);
    expect((await api(ctx.app, who.di_spa!, 'GET', b.photos[0].url)).status).toBe(404);
    expect((await api(ctx.app, who.di_keeper!, 'GET', b.photos[0].url)).status).toBe(200);
    await bad(act('di_spa', b.id, { action: 'cancel' }), 404);
    await bad(act('di_keeper', b.id, { action: 'reject' }), 400);
    expect((await ok(act('di_keeper', b.id, { action: 'reject', note: '小票看不清' }))).inbound).toMatchObject({ status: 'rejected', handleNote: '小票看不清', receipt: null });
    const c = (await ok(register('di_bath', { kind: 'self', lines: [line] }), 201)).inbound;
    expect((await ok(act('di_bath', c.id, { action: 'cancel' }))).inbound.status).toBe('cancelled');
    await bad(act('di_keeper', c.id, { action: 'sign', lines: all(c) }), 409);
    expect(await deptStock(m)).toBe(0);
  });

  await step('原样重提拿回原结果；两位库管同时签字只开一张收货单', async () => {
    const m = await material('DI06', 100);
    const body = { clientKey: randomUUID(), departmentId: bath.id, gotOn: today, photoImageIds: [await photo('di_bath')], kind: 'self', lines: [{ materialId: m, qtyMilli: q(5), amountCents: 500 }] };
    const first = await ok(post('di_bath', URL, body), 201);
    expect((await ok(post('di_bath', URL, body))).inbound.id).toBe(first.inbound.id);
    await bad(post('di_bath', URL, { ...body, note: '改了内容' }), 409, 'IDEMPOTENCY_CONFLICT');
    const sign = { action: 'sign', lines: all(first.inbound) };
    const both = await Promise.all([act('di_keeper', first.inbound.id, sign), act('owner', first.inbound.id, sign)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await deptStock(m)).toBe(q(5));
  });

  await step('账目自检全过', async () => {
    for (const c of [...(await inventoryChecks(ctx.sql)), ...(await expenseChecks(ctx.sql))]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
  });
});

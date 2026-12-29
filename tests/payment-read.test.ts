import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { approvalBrief, approvalBriefById, approvalBriefs } from '../src/server/modules/approvals/engine';
import { getOpening, getPayment, listOpenings, listPayments } from '../src/server/modules/inventory/payment-read';
import { api, setup, type TestContext } from './helpers';

const paymentKey = randomUUID();
let ctx: TestContext;
let supplierId: number;
let other: number;
let payment: number;
let opening: number;
let pending: number;
let returned: number;

beforeAll(async () => {
  ctx = await setup();
  const { sql, ownerId, clerkId } = ctx;
  const suppliers = await sql<{ id: number; code: string }[]>`INSERT INTO suppliers (code,name,is_synthetic) VALUES
    ('READ-A','往来甲',true), ('READ-B','往来乙',true) RETURNING id, code`;
  supplierId = suppliers.find((s) => s.code === 'READ-A')!.id;
  other = suppliers.find((s) => s.code === 'READ-B')!.id;
  // 甲的前 200 张已确认，最后一张在审。第一张日期最新，用来区分付款按日期、期初只按编号。
  await sql`INSERT INTO payments (doc_no, supplier_id, pay_date, amount_cents, method, status, created_by,is_synthetic,client_key)
    SELECT 'READ-P'||i, CASE WHEN i=202 THEN ${other}::bigint ELSE ${supplierId}::bigint END,
           DATE '2026-01-01' + (CASE WHEN i=1 THEN 2 WHEN i=201 THEN 1 ELSE 0 END),
           10000, 'cash', CASE WHEN i=201 THEN 'submitted' ELSE 'confirmed' END, ${ownerId},true, CASE WHEN i=200 THEN ${paymentKey}::uuid END
    FROM generate_series(1,202) i ORDER BY i`;
  await sql`INSERT INTO opening_payables (doc_no, supplier_id, as_of_date, amount_cents,status,created_by,is_synthetic)
    SELECT 'READ-O'||i, CASE WHEN i=202 THEN ${other}::bigint ELSE ${supplierId}::bigint END,
           DATE '2026-01-01' + (CASE WHEN i=1 THEN 2 ELSE 0 END),
           10000, CASE WHEN i=201 THEN 'submitted' ELSE 'confirmed' END, ${ownerId},true
    FROM generate_series(1,202) i ORDER BY i`;
  const [p] = await sql`SELECT id FROM payments WHERE doc_no='READ-P200'`;
  const [o] = await sql`SELECT id FROM opening_payables WHERE doc_no='READ-O200'`;
  payment = p!.id;
  opening = o!.id;
  await sql`INSERT INTO payment_allocations (payment_id,opening_payable_id,amount_cents)
    SELECT p.id, o.id, a.amount FROM (VALUES (200,200,2000),(200,199,1000),(199,200,150),(201,200,123)) a(p,o,amount)
    JOIN payments p ON p.doc_no='READ-P'||a.p JOIN opening_payables o ON o.doc_no='READ-O'||a.o ORDER BY a.amount DESC`;
  await sql`WITH offsets AS (
      INSERT INTO ap_offsets (doc_no,supplier_id,offset_date,credit_payment_id,amount_cents,status,created_by,is_synthetic,voided_by,voided_at,void_reason)
      SELECT 'READ-X'||v,${supplierId},DATE '2026-01-01',${payment},v,CASE WHEN v=900 THEN 'voided' ELSE 'confirmed' END,${ownerId},true,
             CASE WHEN v=900 THEN ${ownerId}::bigint END, CASE WHEN v=900 THEN now() END, CASE WHEN v=900 THEN '已作废' END
      FROM (VALUES (300),(500),(900)) t(v) RETURNING id,amount_cents)
    INSERT INTO ap_offset_lines (offset_id,opening_payable_id,amount_cents) SELECT id,${opening},amount_cents FROM offsets`;
  await sql`INSERT INTO supplier_refunds (doc_no,supplier_id,refund_date,credit_payment_id,amount_cents,status,created_by,is_synthetic,method,evidence,posts_ap,voided_by,voided_at,void_reason)
    SELECT 'READ-R'||v,${supplierId},DATE '2026-01-01',${payment},v,CASE WHEN v=900 THEN 'voided' ELSE 'confirmed' END,${ownerId},true,'cash','回执',true,
           CASE WHEN v=900 THEN ${ownerId}::bigint END, CASE WHEN v=900 THEN now() END, CASE WHEN v=900 THEN '已作废' END
    FROM (VALUES (400),(600),(900)) t(v)`;
  await sql`INSERT INTO approval_logs (doc_kind,doc_id,action,actor_id,reason) VALUES
    ('payment',${payment},'submit',${ownerId},'提交'),('opening_payable',${opening},'submit',${ownerId},'期初'),('payment',${payment},'approve',${clerkId},'同意')`;
  const steps = sql.json([
    { group: 'manager', mode: 'any' },
    { staffIds: [clerkId, ownerId], mode: 'all' },
  ]);
  await sql`INSERT INTO approval_requests (doc_kind,doc_id,doc_type,doc_no,steps,allow_self,current_level,submitted_by,status,finished_at,level_started_at)
    SELECT kind,id,typ,doc_no,${steps},true,2,${ownerId},CASE WHEN status='submitted' THEN 'pending' ELSE 'approved' END,
           CASE WHEN status='confirmed' THEN now() END, now()-interval '365 days'
    FROM (SELECT 'payment' AS kind,id,'payment' AS typ,doc_no,status FROM payments WHERE supplier_id=${supplierId} AND doc_no<>'READ-P199'
      UNION ALL SELECT 'opening_payable',id,'opening',doc_no,status FROM opening_payables WHERE supplier_id=${supplierId}) docs`;
  const [request] = await sql`SELECT id FROM approval_requests WHERE doc_no='READ-P201'`;
  pending = request!.id;
  const histories = await sql`INSERT INTO approval_requests (doc_kind,doc_id,doc_type,doc_no,steps,allow_self,current_level,submitted_by,status,finished_at)
    SELECT 'payment',id,'payment',doc_no,${steps},true,1,${ownerId},'returned',now() FROM payments WHERE doc_no IN ('READ-P201','READ-P198')
    RETURNING id,doc_no`;
  returned = histories.find((h) => h.docNo === 'READ-P201')!.id;
  await sql`INSERT INTO approval_actions (request_id,level,actor_id,action,on_behalf_of,comment)
    VALUES (${pending},1,${ownerId},'approve',null,'初审'),(${pending},2,${ownerId},'approve',${clerkId},'代审')`;
});

afterAll(async () => ctx?.close());

async function measured<T>(read: () => Promise<T>) {
  const previous = ctx.sql.options.debug;
  let calls = 0;
  ctx.sql.options.debug = () => {
    calls++;
  };
  try {
    const result = await read();
    return { result, calls };
  } finally {
    ctx.sql.options.debug = previous;
  }
}

it('空页只查单头，单张与满页使用同样的查询次数，先筛选再截最近 200 张', async () => {
  for (const [kind, list, limit] of [
    ['payment', listPayments, 8],
    ['opening', listOpenings, 7],
  ] as const) {
    const read = (status?: string) => measured<{ docNo: string }[]>(() => list(ctx.sql, { supplierId, status }));
    const empty = await read('cancelled');
    expect(empty, kind).toEqual({ result: [], calls: 1 });
    const one = await read('submitted');
    const full = await read('confirmed');
    const recent = await read();
    const prefix = kind === 'payment' ? 'READ-P' : 'READ-O';
    expect(
      one.result.map((r) => r.docNo),
      kind,
    ).toEqual([prefix + '201']);
    expect(one.calls, kind).toBeLessThanOrEqual(limit);
    expect([full.calls, recent.calls], kind).toEqual([one.calls, one.calls]);
    const numbers = Array.from({ length: 200 }, (_, i) => 200 - i);
    expect(
      full.result.map((r) => r.docNo),
      kind,
    ).toEqual((kind === 'payment' ? [1, ...numbers.slice(0, -1)] : numbers).map((i) => prefix + i));
    expect(
      recent.result.map((r) => r.docNo),
      kind,
    ).toEqual((kind === 'payment' ? [1, 201, ...numbers.slice(0, -2)] : [201, ...numbers.slice(0, -1)]).map((i) => prefix + i));
    expect(
      (await list(ctx.sql, { supplierId: other })).map((r) => r.docNo),
      kind,
    ).toEqual([prefix + '202']);
  }
});

it('多条付款、核销、退款和日志互不放大，未确认或作废的金额不计入，列表和详情逐字段一致', async () => {
  const { sql } = ctx;
  const p = await getPayment(sql, payment);
  const o = await getOpening(sql, opening);
  expect(p).toMatchObject({
    prepaidCents: 7000,
    prepayOffsetCents: 800,
    prepayRefundedCents: 1000,
    prepayAvailableCents: 5200,
    allocations: [
      { kind: 'opening', docNo: 'READ-O200', amountCents: 2000 },
      { kind: 'opening', docNo: 'READ-O199', amountCents: 1000 },
    ],
    approvals: [{ reason: '提交' }, { reason: '同意' }],
  });
  expect(o).toMatchObject({ paidCents: 2150, offsetCents: 800, approvals: [{ reason: '期初' }] });
  const byKey = `/api/payables/payments/by-key/${paymentKey}`;
  expect(await api(ctx.app, ctx.owner, 'GET', byKey)).toEqual({ status: 200, body: { found: true, payment: p } });
  expect((await api(ctx.app, ctx.clerk, 'GET', byKey)).status).toBe(403);
  for (const [path, doc] of [
    ['payments', p],
    ['openings', o],
  ] as const) {
    const url = `/api/payables/${path}`;
    expect((await api(ctx.app, ctx.clerk, 'GET', url)).status, path).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'GET', `${url}/${doc.id}`)).status, path).toBe(403);
    const lookup = await api(ctx.app, ctx.owner, 'GET', `${url}/${doc.id}`);
    expect(lookup.status, path).toBe(200);
    expect(lookup.body, path).toEqual(doc);
    const page = await api(ctx.app, ctx.owner, 'GET', `${url}?supplierId=${supplierId}&status=confirmed`);
    expect(page.status, path).toBe(200);
    expect(page.body, path).toHaveLength(200);
    expect(page.body[0].docNo, path).toBe(path === 'payments' ? 'READ-P1' : 'READ-O200');
    expect(
      page.body.find((r: { id: number }) => r.id === doc.id),
      path,
    ).toEqual(doc);
  }
  await expect(getPayment(sql, -1)).rejects.toThrow('付款记录不存在');
  await expect(getOpening(sql, -1)).rejects.toThrow('期初未付记录不存在');
});

it('优先取在审，否则取最近一张，只统计当前级代审对象，按审批单编号查历史不受影响', async () => {
  const { sql, ownerId, clerkId } = ctx;
  expect(await measured(() => approvalBriefs(sql, 'payment', []))).toEqual({ result: new Map(), calls: 0 });
  const docs = await listPayments(sql, { supplierId });
  const current = docs.find((d) => d.docNo === 'READ-P201')!;
  const [staff] = await sql`SELECT display_name FROM staff WHERE id=${clerkId}`;
  expect(current.prepayAvailableCents).toBe(0);
  expect(current.approval).toMatchObject({
    requestId: pending,
    overdue: true,
    status: 'pending',
    levels: 2,
    currentLevel: 2,
    approvedIds: [clerkId],
    actions: [
      { level: 1, actorId: ownerId, onBehalfOf: null },
      { level: 2, actorId: ownerId, onBehalfOf: clerkId, onBehalfOfName: staff!.displayName },
    ],
  });
  expect(current.approval!.stepLabels[1]).toContain(staff!.displayName);
  expect(await approvalBrief(sql, 'payment', current.id)).toEqual(current.approval);
  expect(await approvalBriefById(sql, returned)).toMatchObject({ status: 'returned', overdue: false, actions: [], approvedIds: [] });
  expect(docs.find((d) => d.docNo === 'READ-P199')!.approval).toBeNull();
  expect(docs.find((d) => d.docNo === 'READ-P198')!.approval).toMatchObject({ status: 'returned', overdue: false });
  expect(docs.find((d) => d.docNo === 'READ-P200')!.approval).toMatchObject({ status: 'approved', overdue: false });
});

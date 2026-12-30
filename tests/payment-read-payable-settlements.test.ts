import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { approvalBrief, approvalBriefById, approvalBriefs } from '../src/server/modules/approvals/engine';
import { getOpening, getPayment, listOpenings, listPayments } from '../src/server/modules/inventory/payment-read';
import type { ApOffsetDoc, SupplierRefundDoc } from '../src/shared/purchasing';
import { api, ok, setup, type TestContext } from './helpers';

const paymentKey = randomUUID();
let ctx: TestContext;
let supplierId: number;
let other: number;
let settlementSupplier: number;
let otherSettlementSupplier: number;
let payment: number;
let opening: number;
let pending: number;
let returned: number;

async function seedSettlements(code: string, count: number) {
  const { sql, ownerId } = ctx;
  const [s] = await sql<{ id: number }[]>`INSERT INTO suppliers (code, name, is_synthetic) VALUES (${code}, ${code}, true) RETURNING id`;
  const id = s!.id;
  const [payment] = await sql<{ id: number }[]>`
    INSERT INTO payments (doc_no, supplier_id, pay_date, amount_cents, method, status, created_by, is_synthetic)
    VALUES (${code + '-P'}, ${id}, '2026-01-01', 500000, 'cash', 'confirmed', ${ownerId}, true) RETURNING id`;
  await sql`
    INSERT INTO opening_payables (doc_no, supplier_id, amount_cents, as_of_date, status, created_by, is_synthetic)
    SELECT ${code} || '-B' || n, ${id}, 100000, '2026-01-01', 'confirmed', ${ownerId}, true FROM generate_series(1, 2) n`;
  // 最晚插入的一张是较早日期的冲销单。它只在按状态筛选后可见。
  await sql`
    INSERT INTO ap_offsets (doc_no, supplier_id, offset_date, credit_payment_id, amount_cents, status, created_by, created_at, is_synthetic, voided_by, voided_at, void_reason)
    SELECT ${code} || '-O' || n, ${id}, CASE WHEN n = 201 THEN DATE '2026-01-02' ELSE DATE '2026-01-03' END,
      ${payment!.id}, n + 1, CASE WHEN n = 201 THEN 'voided' ELSE 'confirmed' END, ${ownerId}, '2026-01-03 00:00:00Z', true,
      CASE WHEN n = 201 THEN ${ownerId}::bigint END, CASE WHEN n = 201 THEN TIMESTAMPTZ '2026-01-04 00:00:00Z' END, CASE WHEN n = 201 THEN '重复登记' END
    FROM generate_series(1, ${count}::int) n ORDER BY n`;
  await sql`
    INSERT INTO ap_offset_lines (offset_id, opening_payable_id, amount_cents)
    SELECT o.id, b.id, CASE WHEN b.doc_no = ${code + '-B1'} THEN o.amount_cents - 1 ELSE 1 END
    FROM ap_offsets o JOIN opening_payables b ON b.supplier_id = o.supplier_id
    WHERE o.supplier_id = ${id} ORDER BY o.id, b.doc_no DESC`;
  await sql`
    INSERT INTO supplier_refunds (doc_no, supplier_id, refund_date, amount_cents, method, evidence, credit_payment_id, posts_ap, status, created_by, created_at, is_synthetic, voided_by, voided_at, void_reason)
    SELECT replace(doc_no, '-O', '-R'), supplier_id, offset_date, amount_cents, 'cash', '收据', credit_payment_id, true, status, created_by, created_at, is_synthetic, voided_by, voided_at, void_reason
    FROM ap_offsets WHERE supplier_id = ${id} ORDER BY id`;
  return id;
}

// 全部用例只读。付款与期初用 READ-A/B，核销与退款用 SA/SB，互相验证供应商筛选。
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
  settlementSupplier = await seedSettlements('SA', 201);
  otherSettlementSupplier = await seedSettlements('SB', 1);
}, 60_000);

afterAll(async () => ctx?.close());

async function measured<T>(read: () => Promise<T>, onQuery?: (query: string) => void) {
  const previous = ctx.sql.options.debug;
  let calls = 0;
  ctx.sql.options.debug = (_id, query) => {
    calls++;
    onQuery?.(query);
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
    const read = (status?: string) => measured(async () => (await list(ctx.sql, { supplierId, status })).map((row) => row.docNo));
    expect(await read('cancelled'), kind).toEqual({ result: [], calls: 1 });
    const prefix = kind === 'payment' ? 'READ-P' : 'READ-O';
    const docNo = (i: number) => prefix + i;
    const one = await read('submitted');
    expect(one.result, kind).toEqual([docNo(201)]);
    expect(one.calls, kind).toBeLessThanOrEqual(limit);
    const full = await read('confirmed');
    const recent = await read();
    expect([full.calls, recent.calls], kind).toEqual([one.calls, one.calls]);
    // 付款 1 号日期最新，期初只按编号倒序。
    const confirmed = Array.from({ length: 200 }, (_, i) => 200 - i);
    const all = kind === 'payment' ? [1, 201, ...confirmed.slice(0, -1)] : [201, ...confirmed];
    expect(full.result, kind).toEqual(all.filter((n) => n !== 201).map(docNo));
    expect(recent.result, kind).toEqual(all.slice(0, 200).map(docNo));
    const others = await list(ctx.sql, { supplierId: other });
    expect(
      others.map((r) => r.docNo),
      kind,
    ).toEqual([docNo(202)]);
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

const get = <T>(path: string) => ok<T>(api(ctx.app, ctx.owner, 'GET', '/api/payables/' + path));

it('满页核销和退款各 200 张，批量查询按日期和编号倒序，明细按行号归到各自单据', async () => {
  const reads: string[] = [];
  const {
    result: { offsets, refunds },
  } = await measured(
    async () => ({
      offsets: await get<ApOffsetDoc[]>(`offsets?supplierId=${settlementSupplier}`),
      refunds: await get<SupplierRefundDoc[]>(`refunds?supplierId=${settlementSupplier}`),
    }),
    (query) => {
      const table = /\bFROM\s+"?(ap_offsets|ap_offset_lines|supplier_refunds)\b/i.exec(query)?.[1];
      if (table) reads.push(table);
    },
  );
  expect(reads).toEqual(['ap_offsets', 'ap_offset_lines', 'supplier_refunds']);
  expect(offsets).toHaveLength(200);
  expect(refunds).toHaveLength(200);
  expect(offsets[0]!.lines[0]).not.toHaveProperty('offsetId');
  for (const [i, offset] of offsets.entries()) {
    const n = 200 - i;
    const shared = { supplier: { id: settlementSupplier, name: 'SA' }, status: 'confirmed', amountCents: n + 1, credit: { kind: 'prepayment', docNo: 'SA-P' } };
    expect(offset, '核销第 ' + (i + 1) + ' 张').toMatchObject({
      ...shared,
      docNo: 'SA-O' + n,
      lines: [
        { kind: 'opening', docNo: 'SA-B2', amountCents: 1 },
        { kind: 'opening', docNo: 'SA-B1', amountCents: n },
      ],
    });
    expect(refunds[i], '退款第 ' + (i + 1) + ' 张').toMatchObject({ ...shared, docNo: 'SA-R' + n, postsAp: true, method: 'cash', evidence: '收据' });
  }
});

it.each(['offsets', 'refunds'])('%s 按供应商与冲销状态筛选，列表与单张详情一致，保留权限限制', async (path) => {
  const only = await get<(ApOffsetDoc | SupplierRefundDoc)[]>(`${path}?supplierId=${settlementSupplier}&status=voided`);
  expect(only).toMatchObject([{ supplier: { id: settlementSupplier }, status: 'voided', voidReason: '重复登记' }]);
  expect(only[0]).toEqual(await get(`${path}/${only[0]!.id}`));
  expect(await get(`${path}?supplierId=${otherSettlementSupplier}&status=voided`)).toEqual([]);
  expect(await get(`${path}?supplierId=${otherSettlementSupplier}`)).toMatchObject([{ supplier: { id: otherSettlementSupplier }, credit: { docNo: 'SB-P' } }]);
  expect((await api(ctx.app, ctx.clerk, 'GET', '/api/payables/' + path)).status).toBe(403);
});

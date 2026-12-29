// 只读列表的合成数据，固定日期、金额和编号，方便核对 200 张上限及同日排序。单据写入与冲销的业务路径在 supplier-settlement.test.ts。
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ApOffsetDoc, SupplierRefundDoc } from '../src/shared/purchasing';
import { api, ok, setup, type TestContext } from './helpers';

let ctx: TestContext;
let supplier: number;
let other: number;

async function seed(code: string, count: number) {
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

beforeAll(async () => {
  ctx = await setup();
  supplier = await seed('SA', 201);
  other = await seed('SB', 1);
}, 60_000);
afterAll(async () => ctx.close());

const get = <T>(path: string) => ok<T>(api(ctx.app, ctx.owner, 'GET', '/api/payables/' + path));

it('整页核销和退款批量查询，单据数量增加时不逐张查询', async () => {
  const previous = ctx.sql.options.debug;
  const reads: string[] = [];
  ctx.sql.options.debug = (_id, query) => {
    const table = /\bFROM\s+"?(ap_offsets|ap_offset_lines|supplier_refunds)\b/i.exec(query)?.[1];
    if (table) reads.push(table);
  };
  try {
    const offsets = await get<ApOffsetDoc[]>(`offsets?supplierId=${supplier}`);
    const refunds = await get<SupplierRefundDoc[]>(`refunds?supplierId=${supplier}`);
    expect([offsets.length, refunds.length]).toEqual([200, 200]);
    expect(reads).toEqual(['ap_offsets', 'ap_offset_lines', 'supplier_refunds']);
  } finally {
    ctx.sql.options.debug = previous;
  }
});

it('核销与退款各保留最近 200 张，先按日期再按编号倒序，明细按行号归到各自的单据', async () => {
  const offsets = await get<ApOffsetDoc[]>(`offsets?supplierId=${supplier}`);
  const refunds = await get<SupplierRefundDoc[]>(`refunds?supplierId=${supplier}`);
  expect(offsets).toHaveLength(200);
  expect(refunds).toHaveLength(200);
  expect(offsets[0]!.lines[0]).not.toHaveProperty('offsetId');
  for (const [i, offset] of offsets.entries()) {
    const n = 200 - i;
    const shared = { supplier: { id: supplier, name: 'SA' }, status: 'confirmed', amountCents: n + 1, credit: { kind: 'prepayment', docNo: 'SA-P' } };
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
  const only = await get<(ApOffsetDoc | SupplierRefundDoc)[]>(`${path}?supplierId=${supplier}&status=voided`);
  expect(only).toMatchObject([{ supplier: { id: supplier }, status: 'voided', voidReason: '重复登记' }]);
  expect(only[0]).toEqual(await get(`${path}/${only[0]!.id}`));
  expect(await get(`${path}?supplierId=${other}&status=voided`)).toEqual([]);
  expect(await get(`${path}?supplierId=${other}`)).toMatchObject([{ supplier: { id: other }, credit: { docNo: 'SB-P' } }]);
  expect((await api(ctx.app, ctx.clerk, 'GET', '/api/payables/' + path)).status).toBe(403);
});

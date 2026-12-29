// 期初未付与付款的列表、详情共用装配逻辑。先按单头选出本页，再按这些编号读取各自的明细，
// 避免把多条付款、核销、退款或审批记录相连后重复累计。
import type { ApprovalLog } from '@shared/inventory';
import type { OpeningPayableDoc, PaymentAllocation, PaymentDoc } from '@shared/purchasing';
import type { Db, Fragment } from '../../db';
import { notFound } from '../../lib/errors';
import { approvalBriefs } from '../approvals/index';

interface ListFilter {
  supplierId?: number;
  status?: string;
}

type Header<T> = Omit<T, 'supplier' | 'approvals' | 'approval'> & { supplierId: number; supplierName: string };
type OpeningRow = Header<Omit<OpeningPayableDoc, 'paidCents' | 'offsetCents'>>;
type PaymentRow = Header<Omit<PaymentDoc, 'allocations' | 'prepaidCents' | 'prepayOffsetCents' | 'prepayRefundedCents' | 'prepayAvailableCents'>>;

/** 按供应商和状态筛选后再限行；期初单只按编号，付款按日期、编号降序。 */
function recent(db: Db, { supplierId, status }: ListFilter, orderBy: Fragment) {
  return db`WHERE true
      ${supplierId ? db`AND doc.supplier_id = ${supplierId}` : db``}
      ${status ? db`AND doc.status = ${status}` : db``}
    ORDER BY ${orderBy} LIMIT 200`;
}

/** 逐行保留查询给出的顺序，分组用的编号不进响应。 */
function byDoc<T extends { docId: number }>(rows: T[]) {
  const out = new Map<number, Omit<T, 'docId'>[]>();
  for (const { docId, ...row } of rows) {
    const list = out.get(docId) ?? [];
    list.push(row);
    out.set(docId, list);
  }
  return out;
}

async function approvalHistory(db: Db, kind: 'opening_payable' | 'payment', ids: number[]) {
  const logs = await db<(ApprovalLog & { docId: number })[]>`
    SELECT a.doc_id, a.id, a.action, s.display_name AS actor_name, a.reason, a.revision, a.created_at
    FROM approval_logs a JOIN staff s ON s.id = a.actor_id
    WHERE a.doc_kind = ${kind} AND a.doc_id IN ${db(ids)} ORDER BY a.doc_id, a.id`;
  return { logs: byDoc(logs), briefs: await approvalBriefs(db, kind, ids) };
}

export function listOpenings(db: Db, filter: ListFilter) {
  return openings(db, recent(db, filter, db`doc.id DESC`));
}

export async function getOpening(db: Db, openingId: number): Promise<OpeningPayableDoc> {
  const [opening] = await openings(db, db`WHERE doc.id = ${openingId}`);
  if (!opening) throw notFound('期初未付记录不存在');
  return opening;
}

async function openings(db: Db, where: Fragment): Promise<OpeningPayableDoc[]> {
  const rows = await db<OpeningRow[]>`
    SELECT doc.id, doc.doc_no, doc.status, doc.as_of_date, doc.amount_cents, doc.note, doc.created_by, cb.display_name AS created_by_name, doc.created_at,
           ob.display_name AS confirmed_by_name, doc.confirmed_at, doc.returned_reason, vb.display_name AS voided_by_name, doc.voided_at,
           doc.void_reason, doc.is_synthetic, s.id AS supplier_id, s.name AS supplier_name, doc.import_id
    FROM opening_payables doc JOIN suppliers s ON s.id = doc.supplier_id JOIN staff cb ON cb.id = doc.created_by
    LEFT JOIN staff ob ON ob.id = doc.confirmed_by LEFT JOIN staff vb ON vb.id = doc.voided_by
    ${where}`;
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const amounts = await db<{ id: number; paidCents: number; offsetCents: number }[]>`
    SELECT id, sum(paid) AS paid_cents, sum(applied) AS offset_cents FROM (
      SELECT pa.opening_payable_id AS id, pa.amount_cents AS paid, 0 AS applied
      FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
      WHERE pa.opening_payable_id IN ${db(ids)} AND p.status = 'confirmed'
      UNION ALL
      SELECT ol.opening_payable_id, 0, ol.amount_cents
      FROM ap_offset_lines ol JOIN ap_offsets f ON f.id = ol.offset_id
      WHERE ol.opening_payable_id IN ${db(ids)} AND f.status = 'confirmed'
    ) movements GROUP BY id`;
  const byId = new Map(amounts.map((a) => [a.id, a]));
  const { logs, briefs } = await approvalHistory(db, 'opening_payable', ids);
  return rows.map(({ supplierId, supplierName, ...o }) => {
    const amount = byId.get(o.id);
    return {
      ...o,
      paidCents: amount?.paidCents ?? 0,
      offsetCents: amount?.offsetCents ?? 0,
      supplier: { id: supplierId, name: supplierName },
      approvals: logs.get(o.id) ?? [],
      approval: briefs.get(o.id) ?? null,
    };
  });
}

export function listPayments(db: Db, filter: ListFilter) {
  return payments(db, recent(db, filter, db`doc.pay_date DESC, doc.id DESC`));
}

export async function getPayment(db: Db, paymentId: number): Promise<PaymentDoc> {
  const [payment] = await payments(db, db`WHERE doc.id = ${paymentId}`);
  if (!payment) throw notFound('付款记录不存在');
  return payment;
}

async function payments(db: Db, where: Fragment): Promise<PaymentDoc[]> {
  const rows = await db<PaymentRow[]>`
    SELECT doc.id, doc.doc_no, doc.status, doc.pay_date, doc.amount_cents, doc.method, doc.evidence, doc.note, doc.created_by, cb.display_name AS created_by_name,
           doc.created_at, ob.display_name AS confirmed_by_name, doc.confirmed_at, doc.returned_reason, vb.display_name AS voided_by_name,
           doc.voided_at, doc.void_reason, doc.is_synthetic, s.id AS supplier_id, s.name AS supplier_name
    FROM payments doc JOIN suppliers s ON s.id = doc.supplier_id JOIN staff cb ON cb.id = doc.created_by
    LEFT JOIN staff ob ON ob.id = doc.confirmed_by LEFT JOIN staff vb ON vb.id = doc.voided_by
    ${where}`;
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const lines = await db<(PaymentAllocation & { docId: number })[]>`
    SELECT pa.payment_id AS doc_id, pa.id, CASE WHEN pa.receipt_doc_id IS NOT NULL THEN 'receipt' ELSE 'opening' END AS kind,
           coalesce(pa.receipt_doc_id, pa.opening_payable_id) AS target_id, coalesce(d.doc_no, o.doc_no) AS doc_no, pa.amount_cents
    FROM payment_allocations pa LEFT JOIN inv_docs d ON d.id = pa.receipt_doc_id LEFT JOIN opening_payables o ON o.id = pa.opening_payable_id
    WHERE pa.payment_id IN ${db(ids)} ORDER BY pa.payment_id, pa.id`;
  const allocationsById = byDoc(lines);
  const amounts = await db<{ id: number; offsetCents: number; refundedCents: number }[]>`
    SELECT id, sum(applied) AS offset_cents, sum(refunded) AS refunded_cents FROM (
      SELECT credit_payment_id AS id, amount_cents AS applied, 0 AS refunded FROM ap_offsets
      WHERE credit_payment_id IN ${db(ids)} AND status = 'confirmed'
      UNION ALL
      SELECT credit_payment_id, 0, amount_cents FROM supplier_refunds
      WHERE credit_payment_id IN ${db(ids)} AND status = 'confirmed'
    ) movements GROUP BY id`;
  const byId = new Map(amounts.map((a) => [a.id, a]));
  const { logs, briefs } = await approvalHistory(db, 'payment', ids);
  return rows.map(({ supplierId, supplierName, ...p }) => {
    const allocations = allocationsById.get(p.id) ?? [];
    const prepaidCents = p.amountCents - allocations.reduce((sum, line) => sum + line.amountCents, 0);
    const used = byId.get(p.id);
    const prepayOffsetCents = used?.offsetCents ?? 0;
    const prepayRefundedCents = used?.refundedCents ?? 0;
    return {
      ...p,
      supplier: { id: supplierId, name: supplierName },
      allocations,
      prepaidCents,
      prepayOffsetCents,
      prepayRefundedCents,
      prepayAvailableCents: p.status === 'confirmed' ? prepaidCents - prepayOffsetCents - prepayRefundedCents : 0,
      approvals: logs.get(p.id) ?? [],
      approval: briefs.get(p.id) ?? null,
    };
  });
}

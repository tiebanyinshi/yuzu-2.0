// 供应商核销和退款的列表与详情共用单头、来源与显示字段。列表先取最近 200 张，再按主键取齐全部明细。
import type { ApOffsetDoc, ApOffsetLine, SettlementStatus, SupplierRefundDoc } from '@shared/purchasing';
import type { Db, Fragment } from '../../db';
import { notFound } from '../../lib/errors';

interface SettlementFilter {
  supplierId?: number;
  status?: SettlementStatus;
}

/** 主表统一用 doc，筛选在限行前，日期相同时用主键稳定排序。 */
function recent(db: Db, q: SettlementFilter, date: Fragment) {
  return db`
    WHERE true
      ${q.supplierId ? db`AND doc.supplier_id = ${q.supplierId}` : db``}
      ${q.status ? db`AND doc.status = ${q.status}` : db``}
    ORDER BY ${date} DESC, doc.id DESC LIMIT 200`;
}

interface SettlementRefs {
  supplierId: number;
  supplierName: string;
  creditPaymentId: number | null;
  creditReturnId: number | null;
  creditDocNo: string;
}

type OffsetRow = Omit<ApOffsetDoc, 'lines' | 'supplier' | 'credit'> & SettlementRefs;
type RefundRow = Omit<SupplierRefundDoc, 'supplier' | 'credit'> & SettlementRefs;

function withRefs<T extends SettlementRefs>(row: T) {
  const { supplierId, supplierName, creditPaymentId, creditReturnId, creditDocNo, ...rest } = row;
  const credit: ApOffsetDoc['credit'] = creditPaymentId ? { kind: 'prepayment', id: creditPaymentId, docNo: creditDocNo } : { kind: 'return', id: creditReturnId!, docNo: creditDocNo };
  return { ...rest, supplier: { id: supplierId, name: supplierName }, credit };
}

async function offsets(db: Db, where: Fragment): Promise<ApOffsetDoc[]> {
  const rows = await db<OffsetRow[]>`
    SELECT doc.id, doc.doc_no, doc.status, doc.offset_date, doc.amount_cents, doc.note, doc.is_synthetic, doc.created_at, doc.voided_at, doc.void_reason,
           cb.display_name AS created_by_name, vb.display_name AS voided_by_name, s.id AS supplier_id, s.name AS supplier_name,
           doc.credit_payment_id, doc.credit_return_id, coalesce(p.doc_no, d.doc_no) AS credit_doc_no
    FROM ap_offsets doc JOIN suppliers s ON s.id = doc.supplier_id JOIN staff cb ON cb.id = doc.created_by LEFT JOIN staff vb ON vb.id = doc.voided_by
    LEFT JOIN payments p ON p.id = doc.credit_payment_id LEFT JOIN inv_docs d ON d.id = doc.credit_return_id
    ${where}`;
  if (!rows.length) return [];

  // 核销明细只追加。只查本页单头对应的行，分组用的 offset_id 不带到响应里。
  const lines = await db<(ApOffsetLine & { offsetId: number })[]>`
    SELECT ol.offset_id, ol.id, CASE WHEN ol.receipt_doc_id IS NOT NULL THEN 'receipt' ELSE 'opening' END AS kind,
           coalesce(ol.receipt_doc_id, ol.opening_payable_id) AS target_id, coalesce(d.doc_no, op.doc_no) AS doc_no, ol.amount_cents
    FROM ap_offset_lines ol LEFT JOIN inv_docs d ON d.id = ol.receipt_doc_id LEFT JOIN opening_payables op ON op.id = ol.opening_payable_id
    WHERE ol.offset_id = ANY(${rows.map((row) => row.id)}::bigint[]) ORDER BY ol.offset_id, ol.id`;
  const byOffset = new Map<number, ApOffsetLine[]>();
  for (const { offsetId, ...line } of lines) {
    const list = byOffset.get(offsetId) ?? [];
    list.push(line);
    byOffset.set(offsetId, list);
  }
  return rows.map((row) => ({ ...withRefs(row), lines: byOffset.get(row.id) ?? [] }));
}

export function listOffsets(db: Db, q: SettlementFilter) {
  return offsets(db, recent(db, q, db`doc.offset_date`));
}

export async function getOffset(db: Db, offsetId: number): Promise<ApOffsetDoc> {
  const [row] = await offsets(db, db`WHERE doc.id = ${offsetId}`);
  if (!row) throw notFound('核销记录不存在');
  return row;
}

async function refunds(db: Db, where: Fragment): Promise<SupplierRefundDoc[]> {
  const rows = await db<RefundRow[]>`
    SELECT doc.id, doc.doc_no, doc.status, doc.refund_date, doc.amount_cents, doc.method, doc.evidence, doc.note, doc.posts_ap, doc.is_synthetic, doc.created_at,
           doc.voided_at, doc.void_reason, cb.display_name AS created_by_name, vb.display_name AS voided_by_name,
           s.id AS supplier_id, s.name AS supplier_name, doc.credit_payment_id, doc.credit_return_id, coalesce(p.doc_no, d.doc_no) AS credit_doc_no
    FROM supplier_refunds doc JOIN suppliers s ON s.id = doc.supplier_id JOIN staff cb ON cb.id = doc.created_by LEFT JOIN staff vb ON vb.id = doc.voided_by
    LEFT JOIN payments p ON p.id = doc.credit_payment_id LEFT JOIN inv_docs d ON d.id = doc.credit_return_id
    ${where}`;
  return rows.map((row) => withRefs(row));
}

export function listRefunds(db: Db, q: SettlementFilter) {
  return refunds(db, recent(db, q, db`doc.refund_date`));
}

export async function getRefund(db: Db, refundId: number): Promise<SupplierRefundDoc> {
  const [row] = await refunds(db, db`WHERE doc.id = ${refundId}`);
  if (!row) throw notFound('供应商退款记录不存在');
  return row;
}

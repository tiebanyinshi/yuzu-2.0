import { CENTRAL_WAREHOUSE_ID, type InvDoc, type ReceiptGroupDoc, type InvDocSummary, type InvDocType } from '@shared/inventory';
import type { Db } from '../../db';
import { notFound } from '../../lib/errors';
import { priceBaseline } from './common';
import { priceChangePercent } from '@shared/quantity';
import { approvalBrief } from '../approvals';
import { receiptAttachments } from './attachments';
import { docProcurement } from '../request-reissue';
import { oldStockEnteredOn } from './old-stock';
import { currentMonths } from '../settings';
import { priceVoidBlock } from './receipt-price';

// ───────────────────────── 读取 ─────────────────────────

export interface DocRow {
  id: number;
  docType: InvDocType;
  status: InvDoc['status'];
  docDate: string;
  supplierId: number | null;
  purchaseOrderId: number | null;
  departmentId: number | null;
  sourceDocId: number | null;
  warehouseId: number | null;
  urgent: boolean;
  /** 急采按金额分级审批通过的时间（8.0.1）；批了以后才能验收 */
  urgentApprovedAt?: string | null;
  createdBy: number;
  submittedBy: number | null;
  /** 退供应商：供应商同意的日期（生效日期，v0.7.12） */
  supplierAnswerDate?: string | null;
  /** 由哪张部门退库申请开出的领料退回单（迁移 1083）：没有原领料单，数量按库管实收 */
  deptReturnId?: number | null;
}

/** 仓的显示名（总仓用「库存范围名称」） */
const WAREHOUSE_NAME_SQL = (db: Db) => db`CASE WHEN w.kind = 'central'
  THEN coalesce((SELECT value #>> '{}' FROM settings WHERE key = 'inventory_scope_name'), '后勤总库')
  ELSE wd.name || '小仓' END`;

export async function getDoc(db: Db, docId: number, timeZone?: string): Promise<InvDoc> {
  const [d] = await db<(InvDoc & Record<string, unknown>)[]>`
    SELECT d.id, d.doc_no, d.doc_type, d.status, d.doc_date, d.arrived_on::text AS arrived_on, d.handler, d.note, d.amount_cents, d.no_po, d.is_synthetic, d.created_by,
           d.created_at, d.submitted_at, d.confirmed_at, d.returned_reason, d.voided_at, d.void_reason,
           d.warehouse_id, d.urgent, d.urgent_cap_cents, d.urgent_approved_at, d.use_purpose, d.direct, d.import_id, d.count_locations,
           d.receipt_group::text AS receipt_group_key, d.old_stock_id IS NOT NULL AS from_old_stock,
           CASE WHEN d.price_fix_of IS NULL THEN NULL ELSE json_build_object('id', src.id, 'docNo', src.doc_no) END AS price_fix_of,
           CASE WHEN uh.id IS NULL THEN NULL ELSE json_build_object('id', uh.id, 'name', uh.display_name) END AS use_handler,
           CASE WHEN w.id IS NULL THEN NULL ELSE json_build_object('id', w.id, 'name', ${WAREHOUSE_NAME_SQL(db)}, 'kind', w.kind) END AS warehouse,
           CASE WHEN ca.id IS NULL THEN NULL ELSE json_build_object('id', ca.id, 'name', ca.display_name) END AS co_acceptor,
           CASE WHEN d.dept_signed_at IS NULL THEN NULL
                ELSE json_build_object('signedByName', sg.display_name, 'signedAt', d.dept_signed_at, 'note', coalesce(d.dept_sign_note, '')) END AS dept_sign,
           CASE WHEN d.supplier_answer_at IS NULL THEN NULL
                ELSE json_build_object('agreed', d.supplier_answer_date IS NOT NULL, 'date', d.supplier_answer_date, 'note', coalesce(d.supplier_answer_note, ''),
                                       'byName', sa.display_name, 'at', d.supplier_answer_at) END AS supplier_answer,
           d.return_applied_cents, coalesce(src.settlement, 'credit') AS source_settlement,
           CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object('id', s.id, 'name', s.name) END AS supplier,
           CASE WHEN po.id IS NULL THEN NULL ELSE json_build_object('id', po.id, 'docNo', po.doc_no) END AS purchase_order,
           CASE WHEN dep.id IS NULL THEN NULL ELSE json_build_object('id', dep.id, 'name', dep.name) END AS department,
           CASE WHEN src.id IS NULL THEN NULL ELSE json_build_object('id', src.id, 'docNo', src.doc_no, 'docType', src.doc_type, 'status', src.status) END AS source_doc,
           cb.display_name AS created_by_name, sb.display_name AS submitted_by_name,
           ob.display_name AS confirmed_by_name, vb.display_name AS voided_by_name
    FROM inv_docs d
    LEFT JOIN suppliers s ON s.id = d.supplier_id
    LEFT JOIN purchase_orders po ON po.id = d.purchase_order_id
    LEFT JOIN departments dep ON dep.id = d.department_id
    LEFT JOIN inv_docs src ON src.id = d.source_doc_id
    JOIN staff cb ON cb.id = d.created_by
    LEFT JOIN staff sb ON sb.id = d.submitted_by
    LEFT JOIN staff ob ON ob.id = d.confirmed_by
    LEFT JOIN staff vb ON vb.id = d.voided_by
    LEFT JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN departments wd ON wd.id = w.department_id
    LEFT JOIN staff ca ON ca.id = d.co_acceptor_id
    LEFT JOIN staff sg ON sg.id = d.dept_signed_by
    LEFT JOIN staff sa ON sa.id = d.supplier_answer_by
    LEFT JOIN staff uh ON uh.id = d.use_handler_id
    WHERE d.id = ${docId}`;
  if (!d) throw notFound('单据不存在');
  // 行上的「当前结存」与盘点的账面：按这张单出库的那个仓（领料从总仓出，退回从部门小仓出）
  const docWarehouseId = (d.warehouseId as number | null) ?? null;
  const stockWarehouseId = d.docType === 'issue' || docWarehouseId === null ? CENTRAL_WAREHOUSE_ID : docWarehouseId;
  const isDept = stockWarehouseId !== CENTRAL_WAREHOUSE_ID;

  const lines = await db<InvDoc['lines']>`
    SELECT l.id, l.line_no, l.material_id, m.code AS material_code, m.name AS material_name, m.specification, m.decimals,
           l.qty_milli, l.inventory_unit, l.purchase_unit, l.factor_milli, l.entered_qty_milli, l.entered_unit,
           l.delivered_milli, l.rejected_milli, l.reject_reason, l.redeliver_milli, l.hold_milli, l.price_cents, l.paper_price_cents, l.amount_cents, l.po_line_id,
           l.book_milli, l.counted_milli, l.diff_reason, l.diff_note, l.source_line_id, l.note, m.counter_use, m.weighed,
           l.batch_no, l.produced_on::text AS produced_on, l.expires_on::text AS expires_on, l.measure, m.expiry_tracked,
           l.shelf, l.measure_unit, l.measure_factor_milli,
           CASE WHEN ${isDept} THEN coalesce(ws.stock_milli, 0) ELSE m.stock_milli END AS stock_milli,
           -- 台面日耗品（#14，v0.7.13）：领料、急采生效时在部门小仓自动记的耗用
           EXISTS (SELECT 1 FROM stock_moves am WHERE am.doc_line_id = l.id AND am.move_type = 'direct_use'
                   AND ${d.docType === 'issue' || d.docType === 'receipt'}) AS auto_consumed,
           (${d.docType === 'count' && ['draft', 'submitted', 'returned'].includes(d.status)}
            AND l.book_move_id IS DISTINCT FROM CASE WHEN ${isDept} THEN ws.last_move_id ELSE m.last_move_id END) AS stale,
           coalesce((SELECT sum(rl.qty_milli) FROM inv_doc_lines rl JOIN inv_docs rd ON rd.id = rl.doc_id
                     WHERE rl.source_line_id = l.id AND rd.status IN ('confirmed', 'submitted', 'awaiting_supplier')), 0) AS returned_milli
    FROM inv_doc_lines l JOIN materials m ON m.id = l.material_id
    LEFT JOIN warehouse_stock ws ON ws.warehouse_id = ${stockWarehouseId} AND ws.material_id = l.material_id
    WHERE l.doc_id = ${docId} ORDER BY l.line_no`;

  if (d.docType === 'receipt') {
    const [basis] = await db<{ priceBasis: string }[]>`SELECT price_basis FROM inv_docs WHERE id = ${docId}`;
    for (const l of lines) {
      if (l.priceCents === null || l.qtyMilli === 0) continue;
      const base = await priceBaseline(
        db,
        { materialId: l.materialId, purchaseUnit: l.purchaseUnit, factorMilli: l.factorMilli, priceBasis: basis!.priceBasis },
        { onOrBefore: d.docDate, beforeDoc: { date: d.docDate, id: docId } },
      );
      l.compare = { baseline: base, changePercent: base ? priceChangePercent(base.priceCents, l.priceCents) : null };
    }
  }

  const children = await db<InvDoc['children']>`
    SELECT id, doc_no, doc_type, status FROM inv_docs WHERE source_doc_id = ${docId} ORDER BY id`;
  const approvals = await db<InvDoc['approvals']>`
    SELECT a.id, a.action, s.display_name AS actor_name, a.reason, a.revision, a.created_at
    FROM approval_logs a JOIN staff s ON s.id = a.actor_id
    WHERE a.doc_kind = 'inv_doc' AND a.doc_id = ${docId} ORDER BY a.id`;

  // 已生效的退货：扣款抵了原收货单多少，退货余额的核销与退款（v0.7.12）
  let returnCredit: InvDoc['returnCredit'] = null;
  if (d.docType === 'supplier_return' && d.status === 'confirmed') {
    const [used] = await db<{ offsetCents: number; refundedCents: number }[]>`
      SELECT coalesce((SELECT sum(amount_cents) FROM ap_offsets WHERE credit_return_id = ${docId} AND status = 'confirmed'), 0) AS offset_cents,
             coalesce((SELECT sum(amount_cents) FROM supplier_refunds WHERE credit_return_id = ${docId} AND status = 'confirmed'), 0) AS refunded_cents`;
    const total = d.amountCents ?? 0;
    const applied = (d.returnAppliedCents as number | null) ?? total;
    returnCredit = {
      settlement: d.sourceSettlement as NonNullable<InvDoc['returnCredit']>['settlement'],
      appliedCents: applied,
      offsetCents: used!.offsetCents,
      refundedCents: used!.refundedCents,
      availableCents: total - applied - used!.offsetCents - used!.refundedCents,
    };
  }
  const { warehouseId: _w, returnAppliedCents: _a, sourceSettlement: _s, receiptGroupKey, ...rest } = d;
  // 同一次验收一起生成的其他收货单（2026-12-12，迁移 952）
  const receiptGroup =
    typeof receiptGroupKey === 'string'
      ? await db<ReceiptGroupDoc[]>`
          SELECT g.id, g.doc_no, g.status, po.doc_no AS purchase_order_no, CASE WHEN w.id IS NULL THEN NULL ELSE ${WAREHOUSE_NAME_SQL(db)} END AS warehouse_name
          FROM inv_docs g LEFT JOIN purchase_orders po ON po.id = g.purchase_order_id
          LEFT JOIN warehouses w ON w.id = g.warehouse_id LEFT JOIN departments wd ON wd.id = w.department_id
          WHERE g.receipt_group = ${receiptGroupKey}::uuid AND g.id <> ${docId} ORDER BY g.id`
      : [];
  const approval = await approvalBrief(db, 'inv_doc', docId);
  // 收货单的附件（8.0.1，CG11）
  const attachments = d.docType === 'receipt' ? ((await receiptAttachments(db, [docId])).get(docId) ?? []) : [];
  // 采购链路（8.2.32 R1）：收货单的来源需求行与到货待补发、领料单的来源
  const procurement = d.docType === 'receipt' || d.docType === 'issue' ? await docProcurement(db, docId, d.docType) : null;
  const doc = { ...rest, returnCredit, lines, children, approvals, approval, attachments, procurement, receiptGroup, voidable: { ok: false, reason: null } } as InvDoc;
  doc.voidable = await voidability(db, doc, timeZone);
  return doc;
}

export async function listDocs(
  db: Db,
  f: {
    type?: InvDocType;
    status?: string;
    from?: string;
    to?: string;
    materialId?: number;
    q?: string;
    supplierId?: number;
    /** 只看动这个仓的单据（领料、退回按部门小仓那一头） */
    warehouseId?: number;
    /** 领料：只看部门还没签收的 */
    unsigned?: boolean;
    urgent?: boolean;
    limit?: number;
  },
): Promise<InvDocSummary[]> {
  const like = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  return db<InvDocSummary[]>`
    SELECT d.id, d.doc_no, d.doc_type, d.status, d.doc_date, d.amount_cents, d.no_po, d.created_at, d.urgent, d.direct, (d.price_fix_of IS NOT NULL) AS price_fix,
           coalesce(s.name, dep.name) AS party_name, cb.display_name AS created_by_name,
           CASE WHEN w.id IS NULL THEN NULL ELSE ${WAREHOUSE_NAME_SQL(db)} END AS warehouse_name,
           CASE WHEN d.doc_type = 'issue' AND d.warehouse_id IS NOT NULL AND d.old_stock_id IS NULL THEN d.dept_signed_at IS NOT NULL END AS dept_signed,
           (d.urgent AND d.status = 'confirmed' AND d.purchase_order_id IS NULL) AS needs_backfill,
           (d.urgent_approved_at IS NOT NULL) AS urgent_approved,
           (SELECT count(*) FROM inv_doc_lines WHERE doc_id = d.id) AS line_count,
           coalesce((SELECT string_agg(m.name, '、' ORDER BY l.line_no) FROM (
              SELECT * FROM inv_doc_lines WHERE doc_id = d.id ORDER BY line_no LIMIT 3) l
              JOIN materials m ON m.id = l.material_id), '') AS summary
    FROM inv_docs d
    LEFT JOIN suppliers s ON s.id = d.supplier_id
    LEFT JOIN departments dep ON dep.id = d.department_id
    LEFT JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN departments wd ON wd.id = w.department_id
    JOIN staff cb ON cb.id = d.created_by
    WHERE true
      ${f.type ? db`AND d.doc_type = ${f.type}` : db``}
      ${
        !f.warehouseId
          ? db``
          : f.warehouseId === CENTRAL_WAREHOUSE_ID
            ? // 领料、退回一头是总仓，按总仓筛也列出
              db`AND (d.warehouse_id IS NULL OR d.warehouse_id = ${CENTRAL_WAREHOUSE_ID} OR d.doc_type IN ('issue', 'issue_return'))`
            : db`AND d.warehouse_id = ${f.warehouseId}`
      }
      ${f.unsigned ? db`AND d.doc_type = 'issue' AND d.status = 'confirmed' AND d.warehouse_id IS NOT NULL AND d.old_stock_id IS NULL AND d.dept_signed_at IS NULL` : db``}
      ${f.urgent !== undefined ? db`AND d.urgent = ${f.urgent}` : db``}
      ${f.status ? db`AND d.status = ${f.status}` : db``}
      ${f.from ? db`AND d.doc_date >= ${f.from}` : db``}
      ${f.to ? db`AND d.doc_date <= ${f.to}` : db``}
      ${f.supplierId ? db`AND d.supplier_id = ${f.supplierId}` : db``}
      ${f.materialId ? db`AND EXISTS (SELECT 1 FROM inv_doc_lines WHERE doc_id = d.id AND material_id = ${f.materialId})` : db``}
      ${like ? db`AND (d.doc_no ILIKE ${like} OR s.name ILIKE ${like} OR dep.name ILIKE ${like} OR d.handler ILIKE ${like} OR d.note ILIKE ${like})` : db``}
    ORDER BY d.doc_date DESC, d.id DESC
    LIMIT ${f.limit ?? 200}`;
}

/** 冲销条件：有后续业务的原单不能冲销，需先处理后续单据；#21 跨月不能冲销（给了门店时区才判断，冲销时一定判断） */
export async function voidability(db: Db, doc: InvDoc, timeZone?: string): Promise<InvDoc['voidable']> {
  if (doc.status !== 'confirmed') return { ok: false, reason: '只有已生效的单据可以冲销' };
  if (doc.docType === 'count') return { ok: false, reason: '盘点调整不能冲销，如有错误请重新盘点' };
  // 物品合并生成的调出、调入（docs/OLD_STOCK.md 第 5 节）：一出一进是一回事，单独冲销会凭空多出或少掉
  if (doc.docType === 'transfer_out' || doc.docType === 'transfer_in') {
    const [merged] = await db`SELECT 1 FROM inv_docs WHERE id = ${doc.id} AND material_merge_id IS NOT NULL`;
    if (merged) return { ok: false, reason: '两样物品合并时生成的单据，不能冲销；数量有差请用盘点调整' };
  }
  // 调拨生成的调出、调入（8.0.22）：在途的在「调拨」里撤回；调入以后要退回，另开一张反方向的调拨单
  if (doc.docType === 'transfer_out' || doc.docType === 'transfer_in') return { ok: false, reason: '调拨生成的单据不能单独冲销：在途的到「调拨」里撤回，调入以后要退回请另开一张反方向的调拨单' };
  // 退供应商按供应商同意（生效）那天算月份（v0.7.12）；旧货入库、出库是补录的，按录进来那天（docs/OLD_STOCK.md）
  const effectiveDate = (timeZone && (await oldStockEnteredOn(db, doc.id, timeZone))) || effectiveDateOf(doc);
  // 「当月」按营业日算（8.2.46）
  if (timeZone && !(await currentMonths(db, timeZone)).has(effectiveDate.slice(0, 7))) {
    return { ok: false, reason: `单据日期在 ${Number(effectiveDate.slice(5, 7))} 月，跨月不能冲销；请用本月的单据更正` };
  }
  const activeChildren = doc.children.filter((c) => c.status === 'confirmed' || c.status === 'submitted' || c.status === 'awaiting_supplier');
  if (activeChildren.length > 0) {
    return { ok: false, reason: `已有后续单据 ${activeChildren.map((c) => c.docNo).join('、')}，需先冲销或撤回后续单据` };
  }
  if (doc.docType === 'receipt') {
    const [petty] = await db`SELECT 1 FROM gf_petty_receipts WHERE receipt_id=${doc.id}`;
    if (petty) return { ok: false, reason: '已关联自购验收和原备用金，不能单独冲销库存' };
    const [paid] = await db<{ count: number }[]>`
      SELECT count(*) AS count FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
      WHERE pa.receipt_doc_id = ${doc.id} AND p.status IN ('confirmed', 'submitted')`;
    if (paid && paid.count > 0) return { ok: false, reason: '这张收货单已有付款核销，需先冲销付款' };
    const [offset] = await db<{ docNo: string }[]>`
      SELECT o.doc_no FROM ap_offset_lines ol JOIN ap_offsets o ON o.id = ol.offset_id
      WHERE ol.receipt_doc_id = ${doc.id} AND o.status = 'confirmed' ORDER BY o.id LIMIT 1`;
    if (offset) return { ok: false, reason: `这张收货单已有核销（${offset.docNo}），需先冲销核销单` };
    // 现付的采购单按采购单报销了这几行（到货数量取自收货）：先冲销或撤回报销（测试服回归报告，v0.7.11）
    const [claimed] = await db<{ docNo: string }[]>`
      SELECT c.doc_no FROM expense_claim_lines cl JOIN expense_claims c ON c.id = cl.claim_id
      WHERE c.status IN ('submitted', 'returned', 'confirmed')
        AND cl.po_line_id IN (SELECT po_line_id FROM inv_doc_lines WHERE doc_id = ${doc.id} AND po_line_id IS NOT NULL)
      ORDER BY c.id LIMIT 1`;
    if (claimed) return { ok: false, reason: `这张收货单的采购单已按采购单报销（${claimed.docNo}），需先冲销或撤回报销` };
    // 拒收后处理（8.2.32 R2，Codex 审查 4acb976 的 P2）：这张单的拒收（没记待补的部分）生效以后，同一采购单行做过「要求补发」或「按实收关闭」，
    // 那次处理的数量里就有这张单的拒收。处理记录只追加、撤不回，冲销这张单以后拒收合计少了、处理过的照旧扣，之后新的拒收会被盖住（待处理成 0）。
    // 所以这样的收货单不能冲销。锁：冲销先锁采购单一行再算这里，与拒收后处理（同一把锁）串行
    const [handled] = await db<{ docNo: string; kind: string }[]>`
      SELECT po.doc_no, f.kind FROM po_line_reject_followups f JOIN purchase_orders po ON po.id = f.po_id
      WHERE f.po_line_id IN (SELECT po_line_id FROM inv_doc_lines WHERE doc_id = ${doc.id} AND po_line_id IS NOT NULL
                               AND coalesce(rejected_milli, 0) - coalesce(redeliver_milli, 0) > 0)
        AND (f.receipt_doc_id = ${doc.id} OR f.created_at >= (SELECT confirmed_at FROM inv_docs WHERE id = ${doc.id}))
      ORDER BY f.id LIMIT 1`;
    if (handled) {
      const kind = handled.kind === 'closed_as_rejected' ? '按实收关闭' : '要求补发';
      return {
        ok: false,
        reason: `这张收货单的拒收已在采购单 ${handled.docNo} 上做过拒收后处理（${kind}），处理记录撤不回，冲销会让拒收待处理算错，不能冲销；数量记错的请另开单据更正`,
      };
    }
  }
  if (doc.docType === 'supplier_return' || doc.priceFixOf) {
    const reason = await priceVoidBlock(db, { id: doc.id, isFix: !!doc.priceFixOf });
    if (reason) return { ok: false, reason };
  }
  if (doc.docType === 'supplier_return') {
    // 退货余额已经核销到别的货款或退了款：先冲销那一笔（v0.7.12）
    const [used] = await db<{ docNo: string }[]>`
      SELECT doc_no FROM (
        SELECT doc_no, id FROM ap_offsets WHERE credit_return_id = ${doc.id} AND status = 'confirmed'
        UNION ALL SELECT doc_no, id FROM supplier_refunds WHERE credit_return_id = ${doc.id} AND status = 'confirmed'
      ) x ORDER BY id LIMIT 1`;
    if (used) return { ok: false, reason: `这张退货单的退货余额已核销或退款（${used.docNo}），需先冲销那一笔` };
  }
  return { ok: true, reason: null };
}

/** 单据的生效日期：退供应商按供应商同意的日期（v0.7.12），其他按单据日期 */
function effectiveDateOf(doc: Pick<InvDoc, 'docType' | 'docDate' | 'supplierAnswer'>): string {
  return doc.docType === 'supplier_return' && doc.supplierAnswer?.agreed && doc.supplierAnswer.date ? doc.supplierAnswer.date : doc.docDate;
}

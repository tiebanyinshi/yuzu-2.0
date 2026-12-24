// 采购单行的数量拆解（8.2.32 R3，docs/V8232_PROCUREMENT.md 第 2 节）：订 / 已收 / 拒收（原因）/ 已领 / 未到，各段带单据。
//   · 收货：这一行已生效的收货单（合格实收、拒收与原因、待补、待判），都按 inv_doc_lines.po_line_id 找；
//   · 已领：这一行合并的需求行到货以后补发给部门的领料单（发配记录 request_line_issues 里 kind = 'arrival'，领料单已生效），
//     数量取领料单上同一物料的行（库存单位）；核库时从原有库存领的（kind = 'stock'）不是这批到货，不算；
//   · 未到按 @shared/purchasing 的 notArrivedMilli 算；采购单关闭了剩下的不再到，记成 closedShortMilli。
//   · 部门终止的（docs/DEPT_ITEMS.md 第 4 节）：订的数量照写，未到、补发都减掉；剩下的都终止了，拒收也不用再处理；
//   · 拒收后处理（8.2.32 R2，第 7 节）：拒收待处理 = 拒收 − 收货时记的待补 − 处理过的（po_line_reject_followups）；
//     「要求补发」的数量算进「还要再来的」（expectedAgainMilli），未到跟着恢复。待处理的收货单 = 最近一次处理以后生效、还有没记待补的拒收的。
// 只读，不加锁（拒收后处理在锁住采购单一行以后调它重算）。

import { notArrivedMilli, type PoLineBreakdown, type PoLineIssueRef, type PoLineReceiptRef, type PoLineRejectFollowUp } from '@shared/purchasing';
import { formatQty } from '@shared/quantity';
import type { Db } from '../../db';

interface LineKey {
  id: number;
  baseQtyMilli: number;
  /** 部门终止、不再要的 */
  stoppedMilli: number;
  materialName: string;
  inventoryUnit: string;
}

/** 一张采购单各行的数量拆解（按采购单行编号） */
export async function poLineBreakdowns(db: Db, poStatus: string, lines: LineKey[]): Promise<Map<number, PoLineBreakdown>> {
  const out = new Map<number, PoLineBreakdown>();
  if (!lines.length) return out;
  const ids = lines.map((l) => l.id);
  const receipts = await db<(Omit<PoLineReceiptRef, 'rejectReason'> & { poLineId: number; reasons: string[]; confirmedAt: string })[]>`
    SELECT l.po_line_id, d.id, d.doc_no, d.doc_date::text AS doc_date, d.confirmed_at, sum(l.qty_milli)::bigint AS qty_milli,
           coalesce(sum(l.rejected_milli), 0)::bigint AS rejected_milli,
           coalesce(array_agg(DISTINCT l.reject_reason) FILTER (WHERE l.rejected_milli > 0 AND l.reject_reason <> ''), '{}') AS reasons,
           coalesce(sum(l.redeliver_milli), 0)::bigint AS redeliver_milli, coalesce(sum(l.hold_milli), 0)::bigint AS hold_milli
    FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
    WHERE l.po_line_id IN ${db(ids)} AND d.doc_type = 'receipt' AND d.status = 'confirmed'
    GROUP BY l.po_line_id, d.id ORDER BY d.doc_date, d.id`;
  const issues = await db<(PoLineIssueRef & { poLineId: number })[]>`
    SELECT x.po_line_id, v.id, v.doc_no, v.doc_date::text AS doc_date, r.id AS request_id, r.doc_no AS request_no,
           (v.dept_signed_at IS NOT NULL OR v.warehouse_id IS NULL OR v.doc_type <> 'issue') AS signed,
           coalesce((SELECT sum(dl.qty_milli) FROM inv_doc_lines dl WHERE dl.doc_id = v.id AND dl.material_id = pl.material_id), 0)::bigint AS qty_milli
    FROM request_line_issues i JOIN inv_docs v ON v.id = i.inv_doc_id
    JOIN purchase_order_line_requests x ON x.request_line_id = i.request_line_id
    JOIN purchase_order_lines pl ON pl.id = x.po_line_id
    JOIN purchase_requests r ON r.id = i.request_id
    WHERE x.po_line_id IN ${db(ids)} AND i.kind = 'arrival' AND v.status = 'confirmed'
    ORDER BY v.doc_date, v.id`;
  const followUps = await db<(PoLineRejectFollowUp & { poLineId: number; receiptId: number; receiptNo: string })[]>`
    SELECT f.po_line_id, f.id, f.kind, f.qty_milli, f.summary, f.receipt_doc_id AS receipt_id, d.doc_no AS receipt_no, s.display_name AS by_name, f.created_at AS at
    FROM po_line_reject_followups f JOIN inv_docs d ON d.id = f.receipt_doc_id JOIN staff s ON s.id = f.created_by
    WHERE f.po_line_id IN ${db(ids)} ORDER BY f.id`;
  for (const l of lines) {
    const rs = receipts
      .filter((r) => Number(r.poLineId) === l.id)
      .map(({ poLineId: _p, reasons, ...r }) => ({
        ...r,
        id: Number(r.id),
        qtyMilli: Number(r.qtyMilli),
        rejectedMilli: Number(r.rejectedMilli),
        reasons,
        rejectReason: reasons.join('、'),
        redeliverMilli: Number(r.redeliverMilli),
        holdMilli: Number(r.holdMilli),
      }));
    const is = issues.filter((i) => Number(i.poLineId) === l.id).map(({ poLineId: _p, ...i }) => ({ ...i, id: Number(i.id), requestId: Number(i.requestId), qtyMilli: Number(i.qtyMilli) }));
    const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
    const reasons: string[] = [];
    for (const r of rs) for (const reason of r.reasons) if (!reasons.includes(reason)) reasons.push(reason);
    const fs = followUps
      .filter((f) => Number(f.poLineId) === l.id)
      .map(({ poLineId: _p, receiptId, receiptNo, ...f }) => ({
        ...f,
        id: Number(f.id),
        qtyMilli: Number(f.qtyMilli),
        receipt: { id: Number(receiptId), docNo: receiptNo },
        at: new Date(f.at).toISOString(),
      }));
    const redeliverMilli = sum(rs, (r) => r.redeliverMilli);
    const reissueRequestedMilli = sum(
      fs.filter((f) => f.kind === 'reissue_requested'),
      (f) => f.qtyMilli,
    );
    const base = {
      orderedMilli: l.baseQtyMilli,
      receivedMilli: sum(rs, (r) => r.qtyMilli),
      rejectedMilli: sum(rs, (r) => r.rejectedMilli),
      expectedAgainMilli: redeliverMilli + reissueRequestedMilli,
      holdMilli: sum(rs, (r) => r.holdMilli),
    };
    const wanted = l.baseQtyMilli - l.stoppedMilli;
    const open = notArrivedMilli({ ...base, orderedMilli: wanted });
    const allStopped = l.stoppedMilli > 0 && base.receivedMilli >= wanted;
    const closed = poStatus === 'closed';
    // 拒收待处理：拒收 − 待补 − 处理过的（采购单还开着才算；关了的不再处理）
    const unhandled = Math.max(0, base.rejectedMilli - redeliverMilli - sum(fs, (f) => f.qtyMilli));
    const pendingMilli = poStatus === 'approved' && !allStopped ? unhandled : 0;
    const lastAt = fs.length ? fs.at(-1)!.at : null;
    const pendingRs = pendingMilli > 0 ? rs.filter((r) => r.rejectedMilli - r.redeliverMilli > 0 && (!lastAt || new Date(r.confirmedAt).toISOString() > lastAt)) : [];
    const pendingReceipts = (pendingRs.length ? pendingRs : pendingMilli > 0 ? rs.filter((r) => r.rejectedMilli > 0).slice(-1) : []).map((r) => ({ id: r.id, docNo: r.docNo }));
    const pendingReasons = [...new Set(pendingRs.flatMap((r) => r.reasons))];
    const state = fs.some((f) => f.kind === 'closed_as_rejected')
      ? 'closed_as_rejected'
      : pendingMilli > 0
        ? 'pending'
        : reissueRequestedMilli > 0 && poStatus === 'approved' && base.receivedMilli < wanted
          ? 'reissue_pending'
          : 'none';
    out.set(l.id, {
      ...base,
      stoppedMilli: l.stoppedMilli,
      redeliverMilli,
      reject: {
        state,
        pendingMilli,
        pendingSummary:
          pendingMilli > 0
            ? `${l.materialName} 拒收 ${formatQty(pendingMilli)} ${l.inventoryUnit}${pendingReasons.length ? `（${pendingReasons.join('、')}）` : ''}，关联 ${pendingReceipts.map((r) => r.docNo).join('、')}`
            : '',
        pendingReceipts,
        reissueRequestedMilli,
        followUps: fs,
      },
      rejectReasons: reasons,
      issuedMilli: sum(is, (i) => i.qtyMilli),
      notArrivedMilli: closed ? 0 : open,
      closedShortMilli: closed ? open : 0,
      receipts: rs.map(({ reasons: _r, confirmedAt: _c, ...r }) => r),
      issues: is,
    });
  }
  return out;
}

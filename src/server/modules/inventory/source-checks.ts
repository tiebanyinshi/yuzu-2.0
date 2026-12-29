// 核对库存单据写下的来源。历史单据只对当时的单行，不取今天的物料档案、参考价或包装。
import type { CheckItem } from '@shared/inventory';
import type { Db } from '../../db';
import { checkItem } from '../../lib/self-check';

type Mismatch = { docNo: string; lineNo: number };
const show = (r: Mismatch) => `${r.docNo} 第 ${r.lineNo} 行`;

export async function inventorySourceChecks(db: Db): Promise<CheckItem[]> {
  // 冲销或拒收全部以后采购单可改版，只校验引用归属。补单在收货之后才建，采购包装可不同。
  // IB7 允许追加采购单外的物料，未写采购行号的行不猜归属。
  const receipts = await db<Mismatch[]>`
    SELECT d.doc_no, l.line_no FROM inv_docs d JOIN inv_doc_lines l ON l.doc_id = d.id
    LEFT JOIN purchase_orders p ON p.id = d.purchase_order_id
    LEFT JOIN purchase_order_lines pl ON pl.id = l.po_line_id
    WHERE d.doc_type = 'receipt' AND d.status IN ('confirmed','voided') AND d.price_fix_of IS NULL
      AND ((l.po_line_id IS NOT NULL AND (p.id IS NULL OR pl.po_id IS DISTINCT FROM p.id))
        OR (d.status = 'confirmed' AND l.qty_milli > 0 AND d.purchase_order_id IS NOT NULL AND (
          p.id IS NULL OR p.supplier_id IS DISTINCT FROM d.supplier_id
          OR (l.po_line_id IS NOT NULL AND (pl.material_id IS DISTINCT FROM l.material_id
            OR (NOT p.backfill AND (l.inventory_unit, l.purchase_unit, l.factor_milli, l.price_cents)
               IS DISTINCT FROM (pl.inventory_unit, pl.purchase_unit, pl.factor_milli, pl.price_cents)))))))
    ORDER BY d.doc_no, l.line_no`;

  // 和开单时的可退余额用同一组状态。已冲销的退单仍查来源，但不占余额，原单也可以随后冲销。
  const returns = await db<Mismatch[]>`
    WITH returned AS (
      SELECT d.doc_no, d.doc_type, d.status, d.source_doc_id, d.department_id, d.supplier_id, d.warehouse_id,
             l.line_no, l.source_line_id, l.material_id, l.inventory_unit, l.purchase_unit, l.factor_milli,
             sum(l.qty_milli) FILTER (WHERE d.status <> 'voided') OVER (PARTITION BY l.source_line_id) AS total
      FROM inv_docs d JOIN inv_doc_lines l ON l.doc_id = d.id
      WHERE d.doc_type IN ('issue_return','supplier_return') AND d.status IN ('confirmed','submitted','awaiting_supplier','voided')
        AND d.price_fix_of IS NULL AND d.dept_return_id IS NULL
    )
    SELECT r.doc_no, r.line_no FROM returned r
    LEFT JOIN inv_docs s ON s.id = r.source_doc_id
    LEFT JOIN inv_doc_lines sl ON sl.id = r.source_line_id AND sl.doc_id = s.id
    WHERE sl.id IS NULL OR s.warehouse_id IS DISTINCT FROM r.warehouse_id
       OR (r.doc_type = 'supplier_return' AND (s.doc_type <> 'receipt' OR s.supplier_id IS DISTINCT FROM r.supplier_id))
       OR (r.doc_type = 'issue_return' AND (s.doc_type <> 'issue' OR s.department_id IS DISTINCT FROM r.department_id))
       OR (sl.material_id, sl.inventory_unit, sl.purchase_unit, sl.factor_milli)
          IS DISTINCT FROM (r.material_id, r.inventory_unit, r.purchase_unit, r.factor_milli)
       OR (r.status <> 'voided' AND (s.status <> 'confirmed' OR r.total > sl.qty_milli))
    ORDER BY r.doc_no, r.line_no`;

  // 部门退库按实收开单。申请上的领料单号只作说明，仓库、部门、实际收到的每种物料都须对上。
  const dept = await db<Mismatch[]>`
    WITH received AS (
      SELECT r.id, r.return_no, r.department_id, r.warehouse_id, l.material_id, l.line_no, l.received_milli
      FROM dept_returns r JOIN dept_return_lines l ON l.return_id = r.id
      WHERE r.status = 'received' AND l.received_milli > 0
    ), posted AS (
      SELECT d.dept_return_id, d.doc_no, d.department_id, d.warehouse_id, l.material_id, l.line_no, l.qty_milli
      FROM inv_docs d JOIN inv_doc_lines l ON l.doc_id = d.id
      WHERE d.dept_return_id IS NOT NULL AND d.status IN ('confirmed','voided')
    )
    SELECT coalesce(p.doc_no, r.return_no) AS doc_no, coalesce(p.line_no, r.line_no) AS line_no
    FROM received r FULL JOIN posted p ON p.dept_return_id = r.id AND p.material_id = r.material_id
    WHERE (r.department_id, r.warehouse_id, r.received_milli)
       IS DISTINCT FROM (p.department_id, p.warehouse_id, p.qty_milli)
    ORDER BY doc_no, line_no`;

  return [
    checkItem('receipt_source', '收货与所关联的采购单、采购行和物料一致', receipts, show),
    checkItem('return_source', '退回、退货与原单的仓库、物料、单位和可退数量一致', returns, show),
    checkItem('dept_return_source', '部门退库与库管实收的仓库、物料和数量一致', dept, show),
  ];
}

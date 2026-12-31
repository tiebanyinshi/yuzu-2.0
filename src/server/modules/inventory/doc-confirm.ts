import type { Db, Tx } from '../../db';
import { applyMove, assertEnoughDeptStock, assertEnoughStock, deptBalances, loadInventorySettings, lockDeptWarehouse, overThreshold, lockMaterials, logApproval, poSettlement } from './common';
import type { ManageMode } from '@shared/material-categories';
import { manageModeSql } from './categories';
import { CENTRAL_WAREHOUSE_ID, isBigVariance, type CountReason, type InvDocType } from '@shared/inventory';
import { formatQty, lineAmountCents } from '@shared/quantity';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { submitForApproval, invDocAmount } from '../approvals';
import type { DocRow } from './doc-read';
import type { Actor } from '../../lib/context';
import { loadSettings } from '../settings';
import { lockDirectLines, recordDirectReceipt, resumeBoughtHolds, settleHolds } from './holds';
import { inApprovalCenter, warehouseRef } from './doc-access';
import { assertNoCounterUse, assertReceiptUnit, assertStockMaterial, receiptRoom, receiptExceedsMessage, receivedByPoLine } from './doc-prepare';
import type { SupplierSettlement } from '@shared/expenses';
import { loadPurchaseRules } from './purchase-rules';
import { afterReceiptConfirmed, assertReturnPrices } from './receipt-price';
import { urgentPlan } from './urgent';
import { can } from '@shared/permissions';

// ───────────────────────── 生效 ─────────────────────────

/** 盘点单里的「大差异」行（v0.7.30，A8）：差异超过账面的 2% 或差异金额超过 ¥500（「库存规则」里可改） */
async function bigCountLines(db: Db, docId: number) {
  const settings = await loadInventorySettings(db);
  const lines = await db<
    { id: number; name: string; qtyMilli: number; bookMilli: number | null; factorMilli: number; refPriceCents: number | null; diffReason: string | null; diffNote: string; mode: ManageMode }[]
  >`
    SELECT l.id, m.name, l.qty_milli, l.book_milli, l.factor_milli, m.ref_price_cents, l.diff_reason, l.diff_note, ${manageModeSql(db)} AS mode
    FROM inv_doc_lines l JOIN materials m ON m.id = l.material_id LEFT JOIN material_categories mc ON mc.id = m.category_id
    WHERE l.doc_id = ${docId} AND l.qty_milli <> 0 ORDER BY l.line_no`;
  return lines.filter((l) =>
    isBigVariance(Number(l.bookMilli ?? 0), l.qtyMilli, l.refPriceCents === null ? null : lineAmountCents(Math.abs(l.qtyMilli), Number(l.refPriceCents), l.factorMilli), settings, l.mode),
  );
}

/** 有大差异的行，提交时必须写原因类别与说明（v0.7.30，A8；COUNT_REASON_REQUIRED） */
async function assertCountReasons(db: Db, docId: number) {
  const missing = (await bigCountLines(db, docId)).filter((l) => !l.diffReason || l.diffReason === 'pending' || l.diffNote.trim().length < 2);
  if (missing.length === 0) return;
  const settings = await loadInventorySettings(db);
  throw unprocessable(
    'COUNT_REASON_REQUIRED',
    `「${missing.map((l) => l.name).join('、')}」是大差异（超过账面的 ${settings.countBigPct}% 或差异金额超过 ¥${(settings.countBigCents / 100).toFixed(0)}），请选原因类别并写说明（至少 2 个字）`,
    { lineIds: missing.map((l) => Number(l.id)) },
  );
}

async function countHasDiffs(db: Db, docId: number): Promise<boolean> {
  const [row] = await db<{ diffs: number }[]>`SELECT count(*) AS diffs FROM inv_doc_lines WHERE doc_id = ${docId} AND qty_milli <> 0`;
  return (row?.diffs ?? 0) > 0;
}

async function needsApproval(db: Db, docId: number, type: InvDocType, doc?: { warehouseId: number | null; urgent: boolean }): Promise<boolean> {
  const settings = await loadInventorySettings(db);
  const rules = settings.approvalRules;
  // 急采：仓库到部门验收、确认后才生效（#19）
  if (type === 'receipt' && doc?.urgent) return true;
  // 部门小仓的盘点差异由部门自己管：提交即生效（#17，待确认）；有「大差异」行的要审批（v0.7.30，A8）
  if (type === 'count' && doc?.warehouseId && doc.warehouseId !== CENTRAL_WAREHOUSE_ID) return (await bigCountLines(db, docId)).length > 0;
  switch (type) {
    // #18：设为需要确认的单据，金额不超过免确认门槛的提交即生效（v0.7.12）
    case 'opening':
      return rules.opening && overThreshold(settings, await invDocAmount(db, docId, false));
    case 'damage':
      return rules.damage && overThreshold(settings, await invDocAmount(db, docId, false));
    case 'supplier_return':
      return rules.supplier_return && overThreshold(settings, await invDocAmount(db, docId, false));
    case 'count':
      // 没有差异的盘点不需要调整，直接生效
      return countHasDiffs(db, docId);
    default:
      return false;
  }
}

interface LineRow {
  id: number;
  materialId: number;
  inventoryUnit: string;
  qtyMilli: number;
  amountCents: number | null;
  poLineId: number | null;
  sourceLineId: number | null;
  bookMoveId: number | null;
  diffReason: CountReason | 'pending' | null;
}

/** 总仓的货变了以后怎么重算申购留的货（docs/DEPT_ASSETS.md 第 7 节） */
export interface HoldMode {
  /** 库管自己开领料单：会用掉留给别人的就拦下，写了原因的照办 */
  strict?: boolean;
  takeReason?: string;
  /** 从申购发的货：调用方记完发配再结算 */
  defer?: boolean;
}

interface ConfirmOptions {
  countReasons?: Record<string, CountReason>;
  holds?: HoldMode;
}

/** 让单据生效：写库存流水（与应付流水），状态改为已生效。调用方已锁定单据行。 */
export async function confirmDoc(tx: Tx, doc: DocRow & { docNo: string; amountCents: number }, actor: Actor, opts: ConfirmOptions = {}) {
  // 验收拍照（8.3.13 FR-07）：确认收货时至少几张照片（门店基本规则，默认 1、0 = 免拍）；导入的历史收货单不要
  if (doc.docType === 'receipt') {
    const [r] = await tx<{ imported: boolean; photos: number }[]>`
      SELECT (import_id IS NOT NULL OR ledger_import_id IS NOT NULL) AS imported,
             (SELECT count(*)::int FROM inv_doc_attachments a WHERE a.doc_id = ${doc.id} AND a.image_id IS NOT NULL) AS photos
      FROM inv_docs WHERE id = ${doc.id}`;
    const { receiptPhotosMin } = await loadSettings(tx);
    if (r && !r.imported && r.photos < receiptPhotosMin) {
      throw unprocessable('RECEIPT_PHOTOS_REQUIRED', `确认收货要至少 ${receiptPhotosMin} 张验收照片（现在 ${r.photos} 张）：拍照或从相册传好再确认`);
    }
  }
  const lines = await tx<LineRow[]>`
    SELECT id, material_id, inventory_unit, qty_milli, amount_cents, po_line_id, source_line_id, book_move_id, diff_reason
    FROM inv_doc_lines WHERE doc_id = ${doc.id} ORDER BY line_no`;

  // 锁顺序：原单 / 采购单 → 物料（与其他单据一致，避免死锁）
  if (doc.sourceDocId) {
    const [src] = await tx<{ status: string; warehouseId: number | null }[]>`SELECT status, warehouse_id FROM inv_docs WHERE id = ${doc.sourceDocId} FOR UPDATE`;
    if (src?.status !== 'confirmed') throw conflict('SOURCE_NOT_CONFIRMED', '原单已冲销或未生效，不能继续');
    // 领料退回、退供应商动的仓跟原单走（迁移前的领料没进部门小仓，退回只进总仓）
    if ((src.warehouseId ?? null) !== (doc.warehouseId ?? null)) {
      throw conflict('SOURCE_WAREHOUSE_MISMATCH', '这张单与原单不在同一个仓，请撤回后按原单重新登记');
    }
  }
  if (doc.purchaseOrderId) {
    const [po] = await tx<{ status: string }[]>`SELECT status FROM purchase_orders WHERE id = ${doc.purchaseOrderId} FOR UPDATE`;
    if (po?.status !== 'approved') throw conflict('PO_NOT_APPROVED', '采购单已关闭或未确认，不能收货');
    // prepare 读取后，采购可能已完成改版。取得采购单锁后复核完整快照，不能只检查余量。
    const [stale] = await tx<{ changed: boolean }[]>`
      SELECT (d.supplier_id IS DISTINCT FROM p.supplier_id OR d.price_basis IS DISTINCT FROM p.price_basis
        OR EXISTS (
          SELECT 1 FROM inv_doc_lines l LEFT JOIN purchase_order_lines pl ON pl.id = l.po_line_id AND pl.po_id = p.id
          WHERE l.doc_id = d.id AND l.po_line_id IS NOT NULL AND (pl.id IS NULL OR
            (l.material_id, l.price_cents, l.factor_milli, l.purchase_unit, l.inventory_unit)
            IS DISTINCT FROM (pl.material_id, pl.price_cents, pl.factor_milli, pl.purchase_unit, pl.inventory_unit))
        )) AS changed
      FROM inv_docs d JOIN purchase_orders p ON p.id = d.purchase_order_id WHERE d.id = ${doc.id}`;
    if (stale?.changed) throw conflict('PO_RECEIPT_STALE', '采购单内容已变化，请重新打开收货单，按最新采购单核对后再提交');
  }
  // 直接收进部门小仓的：对应的申购行在锁物料之前锁好（开单时已经锁过的这里再取一次行号），生效以后算给到了部门
  const direct = doc.docType === 'receipt' && doc.purchaseOrderId && doc.warehouseId !== null ? await lockDirectLines(tx, [doc.purchaseOrderId], [doc.warehouseId]) : [];
  const mats = await lockMaterials(tx, lines);
  // 草稿直接提交不再经过 prepare。收货在锁内逐行核对；采购包装可以改，库存单位不能混记。
  if (doc.docType === 'receipt') {
    for (const line of lines) {
      const m = mats.get(line.materialId)!;
      assertStockMaterial(m);
      assertReceiptUnit(m, line.inventoryUnit);
    }
  }
  // v0.7.11 两级库存：这张单动的仓（迁移前的领料、退回为空，只动总仓）
  const wh = doc.warehouseId === null ? null : await warehouseRef(tx, doc.warehouseId);
  const whId = wh?.id ?? CENTRAL_WAREHOUSE_ID;
  const isDept = whId !== CENTRAL_WAREHOUSE_ID;
  if (isDept) await lockDeptWarehouse(tx, whId);
  const ref = (l: LineRow, moveType: Parameters<typeof applyMove>[3]['moveType'], warehouseId = whId) => ({
    moveType,
    docId: doc.id,
    lineId: l.id,
    docDate: doc.docDate,
    operatorId: actor.id,
    warehouseId,
    warehouseName: warehouseId === CENTRAL_WAREHOUSE_ID ? '总仓' : wh?.name,
  });
  const assertEnough = async (warehouseId: number, outs: { materialId: number; qtyMilli: number }[]) => {
    if (warehouseId === CENTRAL_WAREHOUSE_ID) assertEnoughStock(mats, outs);
    else await assertEnoughDeptStock(tx, warehouseId, wh?.name ?? '部门小仓', mats, outs);
  };
  // 台面日耗品（#14，v0.7.13）：部门小仓不登记它的初始库存、耗用、报损、盘点，也不能退回（物料可能在单据提交后才改成台面日耗品）
  if (isDept && ['opening', 'direct_use', 'damage', 'count'].includes(doc.docType)) assertNoCounterUse(mats, 'dept', 'confirm');
  if (doc.docType === 'issue_return' && isDept) assertNoCounterUse(mats, 'return', 'confirm');
  /** 领料、急采进部门小仓的台面日耗品，在同一张单里接着记一笔部门小仓的「耗用」流水，结存回到 0 */
  const consumeCounterUse = async (ls: LineRow[]) => {
    for (const l of ls) {
      const m = mats.get(l.materialId)!;
      if (m.counterUse && l.qtyMilli > 0) await applyMove(tx, m, -l.qtyMilli, ref(l, 'direct_use', whId));
    }
  };
  // 收货与退货记下结算方式（v0.7.7）：挂账记应付；现付的货款走费用报销，不记应付
  let settlement: SupplierSettlement | null = null;
  // 退供应商：扣款抵了原收货单多少（v0.7.12）
  let returnApplied: number | null = null;

  switch (doc.docType) {
    case 'opening': {
      // 每个仓每个物料只能录入一次初始库存（这个仓已有流水或结存时用盘点调整）
      const dept = isDept ? await deptBalances(tx, whId, lines) : null;
      for (const l of lines) {
        const [other] = await tx<{ count: number }[]>`
          SELECT count(*) AS count FROM stock_moves sm JOIN inv_docs d ON d.id = sm.doc_id
          WHERE sm.material_id = ${l.materialId} AND sm.warehouse_id = ${whId} AND NOT (d.doc_type = 'opening' AND d.status = 'voided')`;
        const m = mats.get(l.materialId)!;
        const balance = dept ? dept.get(l.materialId)!.stockMilli : m.stockMilli;
        if ((other?.count ?? 0) > 0 || balance !== 0) {
          throw conflict('OPENING_EXISTS', `「${m.name}」在${isDept ? wh!.name : '总仓'}已有库存记录，不能再录入初始库存；请用盘点调整`);
        }
        await applyMove(tx, m, l.qtyMilli, ref(l, 'opening'));
      }
      break;
    }
    case 'receipt': {
      if (doc.purchaseOrderId) {
        const poRows = await tx<{ id: number; materialId: number; baseQtyMilli: number }[]>`
          SELECT id, material_id, base_qty_milli - stopped_milli AS base_qty_milli FROM purchase_order_lines WHERE po_id = ${doc.purchaseOrderId}`;
        const ordered = new Map(poRows.map((r) => [r.id, r.baseQtyMilli]));
        const poMaterialIds = new Set(poRows.map((r) => Number(r.materialId)));
        const received = await receivedByPoLine(tx, doc.purchaseOrderId, doc.id);
        const { weighTolerancePct } = await loadInventorySettings(tx);
        // 采购单以外追加的行（2026-12-07 IB7）不占采购单的未到数量；但不能是采购单里有的物料（保存后采购单改版加了它也一样）
        for (const l of lines) {
          if (l.poLineId === null) {
            if (poMaterialIds.has(l.materialId)) {
              throw conflict('PO_RECEIPT_STALE', `「${mats.get(l.materialId)!.name}」在这张采购单里，不能当采购单以外的物品另收；请重新打开收货单，在采购单带出的那一行收`);
            }
            continue;
          }
          const m = mats.get(l.materialId)!;
          const orderedMilli = ordered.get(l.poLineId) ?? 0;
          const got = received.get(l.poLineId) ?? 0;
          const remaining = receiptRoom(m, orderedMilli, got, weighTolerancePct);
          if (l.qtyMilli > remaining) {
            throw conflict('RECEIPT_EXCEEDS_ORDER', receiptExceedsMessage(m, m.inventoryUnit, orderedMilli, got, remaining, weighTolerancePct));
          }
        }
      }
      if (doc.urgent) {
        // 急采：仓库确认时按当时的上限再核对一次（#19）
        const cap = (await loadInventorySettings(tx)).urgentCapCents;
        if (doc.amountCents > cap) {
          throw conflict('URGENT_OVER_CAP', `急采合计 ¥${(doc.amountCents / 100).toFixed(2)} 超过现在的上限 ¥${(cap / 100).toFixed(2)}，请退回部门改开采购单`);
        }
        // 8.1.10 急采后补合同（CK18）：生效时合计达到「急采补合同金额」的记下要补合同；生效时定下，以后改金额线不影响
        const minCents = (await loadPurchaseRules(tx)).urgentContractMinCents;
        if (minCents > 0 && doc.amountCents >= minCents) await tx`UPDATE inv_docs SET needs_contract = true WHERE id = ${doc.id}`;
      }
      // 按采购单收货进总仓；急采进部门小仓
      // 成本（8.0.20）：按这一行的金额入库，重算平均成本
      for (const l of lines) await applyMove(tx, mats.get(l.materialId)!, l.qtyMilli, { ...ref(l, 'receipt'), valueCents: l.amountCents });
      // 急采的台面日耗品：进部门小仓即算耗用（#14，v0.7.13）
      if (isDept) await consumeCounterUse(lines);
      // 按采购单收货：跟着这张采购单的结算方式（第一张收货或已有的报销定下的，供应商改了设置也不变）
      if (doc.purchaseOrderId) settlement = await poSettlement(tx, doc.purchaseOrderId);
      else {
        const [sup] = await tx<{ settlement: SupplierSettlement }[]>`SELECT settlement FROM suppliers WHERE id = ${doc.supplierId}`;
        // 部门自己买的没有供应商（部门入库，迁移 1114）：按现付，不记应付，钱走报销
        settlement = sup?.settlement ?? 'cash';
      }
      if (doc.amountCents > 0 && settlement === 'credit') {
        await tx`
          INSERT INTO ap_entries (supplier_id, entry_type, amount_delta_cents, inv_doc_id, entry_date, operator_id)
          VALUES (${doc.supplierId}, 'receipt', ${doc.amountCents}, ${doc.id}, ${doc.docDate}, ${actor.id})`;
      }
      break;
    }
    case 'issue': {
      // 领料（#13、#17）：总仓出、部门小仓进；迁移前的领料（没有仓）只出总仓
      assertEnoughStock(mats, lines);
      for (const l of lines) {
        await applyMove(tx, mats.get(l.materialId)!, -l.qtyMilli, ref(l, 'issue', CENTRAL_WAREHOUSE_ID));
        if (wh) await applyMove(tx, mats.get(l.materialId)!, l.qtyMilli, ref(l, 'issue', wh.id));
      }
      // 台面日耗品：领到部门即算耗用（#14，v0.7.13）；迁移前的领料没有仓，不动
      if (wh) await consumeCounterUse(lines);
      break;
    }
    case 'direct_use':
    case 'damage': {
      await assertEnough(whId, lines);
      const moveType = doc.docType;
      for (const l of lines) await applyMove(tx, mats.get(l.materialId)!, -l.qtyMilli, ref(l, moveType));
      break;
    }
    case 'issue_return':
    case 'supplier_return': {
      // 在原单锁内复核可退数量（只算已生效的退回 / 退货）
      const srcLines = new Map((await tx<{ id: number; qtyMilli: number }[]>`SELECT id, qty_milli FROM inv_doc_lines WHERE doc_id = ${doc.sourceDocId}`).map((r) => [r.id, r.qtyMilli]));
      const done = await tx<{ sourceLineId: number; qty: number }[]>`
        SELECT l.source_line_id, sum(l.qty_milli) AS qty FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
        WHERE d.source_doc_id = ${doc.sourceDocId} AND d.status = 'confirmed' AND d.id <> ${doc.id}
        GROUP BY l.source_line_id`;
      const doneMap = new Map(done.map((r) => [r.sourceLineId, r.qty]));
      // 部门退库开出的没有原领料单（东西可能是初始库存、急采、自购来的）：只核对部门小仓够不够
      for (const l of doc.deptReturnId ? [] : lines) {
        const remaining = (srcLines.get(l.sourceLineId!) ?? 0) - (doneMap.get(l.sourceLineId!) ?? 0);
        if (l.qtyMilli > remaining) {
          const m = mats.get(l.materialId)!;
          throw conflict('RETURN_EXCEEDS_SOURCE', `「${m.name}」最多还能退 ${formatQty(Math.max(0, remaining))} ${m.inventoryUnit}`);
        }
      }
      if (doc.docType === 'issue_return') {
        // 退回：部门小仓出、总仓进；迁移前的领料没进部门小仓，退回只进总仓
        if (wh) await assertEnough(wh.id, lines);
        for (const l of lines) {
          if (wh) await applyMove(tx, mats.get(l.materialId)!, -l.qtyMilli, ref(l, 'issue_return', wh.id));
          await applyMove(tx, mats.get(l.materialId)!, l.qtyMilli, ref(l, 'issue_return', CENTRAL_WAREHOUSE_ID));
        }
      } else {
        await assertReturnPrices(tx, doc.id, false);
        // 退供应商：从原收货单的仓出（急采的从部门小仓出）
        await assertEnough(whId, lines);
        for (const l of lines) await applyMove(tx, mats.get(l.materialId)!, -l.qtyMilli, { ...ref(l, 'supplier_return'), valueCents: l.amountCents });
        // 退货跟着原收货单的结算方式：现付的收货没记应付，退货也不记应付扣款（供应商退款在 RQ-002 做）
        const [src] = await tx<{ settlement: SupplierSettlement | null }[]>`SELECT settlement FROM inv_docs WHERE id = ${doc.sourceDocId}`;
        settlement = src?.settlement ?? 'credit';
        if (doc.amountCents > 0 && settlement === 'credit') {
          await tx`
            INSERT INTO ap_entries (supplier_id, entry_type, amount_delta_cents, inv_doc_id, entry_date, operator_id)
            VALUES (${doc.supplierId}, 'supplier_return', ${-doc.amountCents}, ${doc.id}, ${doc.docDate}, ${actor.id})`;
          // 先抵原收货单还没付、也没在待确认付款里的部分（原单已在上面锁住，与付款、核销串行）；多出来的是退货余额（#20、#25）
          const [open] = await tx<{ openCents: number }[]>`
            SELECT x.amount_cents
              - coalesce((SELECT sum(r.return_applied_cents) FROM inv_docs r
                          WHERE r.source_doc_id = x.id AND r.doc_type = 'supplier_return' AND r.status = 'confirmed' AND r.id <> ${doc.id}), 0)
              - coalesce((SELECT sum(pa.amount_cents) FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
                          WHERE pa.receipt_doc_id = x.id AND p.status IN ('confirmed', 'submitted')), 0)
              - coalesce((SELECT sum(ol.amount_cents) FROM ap_offset_lines ol JOIN ap_offsets o ON o.id = ol.offset_id
                          WHERE ol.receipt_doc_id = x.id AND o.status = 'confirmed'), 0) AS open_cents
            FROM inv_docs x WHERE x.id = ${doc.sourceDocId}`;
          returnApplied = Math.max(0, Math.min(doc.amountCents, open?.openCents ?? 0));
        } else {
          // 现付供应商的退货不记应付，整笔等供应商退款；金额为 0 的没有可退的
          returnApplied = 0;
        }
      }
      break;
    }
    case 'count': {
      // 记下账面数之后又有收发：不能用旧盘点结果覆盖新变动，需要重新核对（按盘点的仓）
      const dept = isDept ? await deptBalances(tx, whId, lines) : null;
      const lastMove = (mid: number) => (dept ? dept.get(mid)!.lastMoveId : mats.get(mid)!.lastMoveId);
      const stale = lines.filter((l) => l.bookMoveId !== lastMove(l.materialId));
      if (stale.length > 0) {
        throw conflict('COUNT_STALE', `盘点后又有收发：${stale.map((l) => mats.get(l.materialId)!.name).join('、')}，请重新核对账面数后再确认`, {
          materialIds: stale.map((l) => l.materialId),
        });
      }
      for (const l of lines) {
        if (l.qtyMilli === 0) continue;
        // 确认时选的原因 → 提交时写的原因（v0.7.30）→ 部门小仓的差异默认算「耗用」（客用、日耗品用掉的），总仓默认「不明差异」
        const submitted = l.diffReason && l.diffReason !== 'pending' ? l.diffReason : null;
        const reason = opts.countReasons?.[String(l.id)] ?? submitted ?? (isDept ? 'consumed' : 'unknown');
        await tx`UPDATE inv_doc_lines SET diff_reason = ${reason} WHERE id = ${l.id}`;
        await applyMove(tx, mats.get(l.materialId)!, l.qtyMilli, ref(l, 'count_adjust'));
      }
      break;
    }
  }

  await tx`
    UPDATE inv_docs SET status = 'confirmed', confirmed_by = ${actor.id}, confirmed_at = now(), settlement = ${settlement},
           return_applied_cents = coalesce(${returnApplied}::bigint, return_applied_cents),
           submitted_by = coalesce(submitted_by, ${actor.id}), submitted_at = coalesce(submitted_at, now()), updated_at = now()
    WHERE id = ${doc.id}`;
  if (doc.docType === 'receipt') await afterReceiptConfirmed(tx, doc.id, actor);
  if (direct.length) {
    await recordDirectReceipt(tx, doc.id, direct, actor.id);
    await settleHolds(tx, [...mats.keys()], { cause: 'issue', actorId: actor.id, touched: direct });
  }
  // 申购留的货（docs/DEPT_ASSETS.md 第 7 节）：到货先补给先申请的；货被用掉的从最后提交的往前减
  if (!opts.holds?.defer && (!isDept || doc.docType === 'issue' || doc.docType === 'issue_return')) {
    if (doc.docType === 'receipt' && doc.purchaseOrderId) await resumeBoughtHolds(tx, doc.id);
    await settleHolds(tx, [...mats.keys()], {
      cause: 'stock',
      actorId: actor.id,
      strict: doc.docType === 'issue' && opts.holds?.strict,
      takeReason: opts.holds?.takeReason,
    });
  }
}

export async function lockDoc(tx: Tx, docId: number) {
  const [doc] = await tx<(DocRow & { docNo: string; amountCents: number })[]>`
    SELECT id, doc_no, doc_type, status, doc_date, supplier_id, purchase_order_id, department_id, source_doc_id,
           warehouse_id, urgent, urgent_approved_at, amount_cents, created_by, submitted_by, supplier_answer_date, dept_return_id
    FROM inv_docs WHERE id = ${docId} FOR UPDATE`;
  if (!doc) throw notFound('单据不存在');
  return doc;
}

/**
 * 提交：不需要确认的单据直接生效；需要确认时进入待确认，提交人有确认权限且选择 approveNow 时一并确认。
 * v0.7.30 起报损、退供应商、初始库存、盘点走审批中心：命中审批规则的按规则的审批链，没有命中按现在的开关与门槛（默认规则）。
 */
export async function submitLocked(tx: Tx, doc: DocRow & { docNo: string; amountCents: number }, actor: Actor, approveNow: boolean, timeZone: string, holds?: HoldMode) {
  if (doc.status === 'submitted' || doc.status === 'awaiting_supplier' || doc.status === 'confirmed') return; // 幂等
  if (doc.status !== 'draft' && doc.status !== 'returned') throw conflict('INVALID_STATE', '单据当前状态不能提交');
  if (doc.urgent) {
    // 急采（8.0.1 采购组整改 05，CG05）：按金额分级审批（审批中心「急采」），批了以后仓库到部门验收才进小仓
    if (approveNow) throw badRequest('急采要按金额分级审批，不能提交时一并确认');
    const plan = await urgentPlan(tx, Number(doc.amountCents));
    await tx`
      UPDATE inv_docs SET status = 'submitted', submitted_by = ${actor.id}, submitted_at = now(), returned_reason = NULL, urgent_approved_at = NULL, updated_at = now()
      WHERE id = ${doc.id}`;
    await logApproval(tx, 'inv_doc', doc.id, 'submit', actor.id);
    const r = await submitForApproval(tx, 'inv_doc', doc.id, { actor, timeZone }, { fallback: true, defaultPlan: plan });
    if (r.outcome === 'effective') await tx`UPDATE inv_docs SET urgent_approved_at = now() WHERE id = ${doc.id}`;
    return;
  }
  if (doc.docType === 'count') {
    const whId = doc.warehouseId ?? CENTRAL_WAREHOUSE_ID;
    const stale = await tx<{ name: string }[]>`
      SELECT m.name FROM inv_doc_lines l JOIN materials m ON m.id = l.material_id
      LEFT JOIN warehouse_stock ws ON ws.warehouse_id = ${whId} AND ws.material_id = l.material_id
      WHERE l.doc_id = ${doc.id}
        AND l.book_move_id IS DISTINCT FROM CASE WHEN ${whId !== CENTRAL_WAREHOUSE_ID} THEN ws.last_move_id ELSE m.last_move_id END`;
    if (stale.length) {
      throw conflict('COUNT_STALE', `盘点后又有收发：${stale.map((s) => s.name).join('、')}。请先「按最新账面重新核对」，确认实盘数后再提交`);
    }
    await assertCountReasons(tx, doc.id);
  }
  if (doc.docType === 'supplier_return') {
    // 锁住原收货单再核对价：与采购确认入库价格串行
    await tx`SELECT id FROM inv_docs WHERE id = ${doc.sourceDocId} FOR UPDATE`;
    await assertReturnPrices(tx, doc.id, true);
  }
  const approval = await needsApproval(tx, doc.id, doc.docType, doc);
  await tx`UPDATE inv_docs SET status = 'submitted', submitted_by = ${actor.id}, submitted_at = now(), returned_reason = NULL, updated_at = now() WHERE id = ${doc.id}`;
  await logApproval(tx, 'inv_doc', doc.id, 'submit', actor.id);
  if (inApprovalCenter(doc) && !(doc.docType === 'count' && !(await countHasDiffs(tx, doc.id)))) {
    // 没有差异的盘点不用调整，直接生效（不看审批规则）
    if (approveNow && !can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认这类单据，请提交给负责人');
    const r = await submitForApproval(tx, 'inv_doc', doc.id, { actor, timeZone }, { fallback: approval, approveNow });
    if (r.outcome === 'effective') {
      await afterApproval(tx, { ...doc, status: 'submitted' }, actor);
      if (!r.skipped) await logApproval(tx, 'inv_doc', doc.id, 'approve', actor.id);
    }
  } else if (!approval) {
    await afterApproval(tx, { ...doc, status: 'submitted' }, actor, { holds });
  } else if (approveNow) {
    if (!can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认这类单据，请提交给负责人');
    if (doc.urgent && actor.role !== 'owner') throw forbidden('急采要由另一个人（仓库）到部门验收后确认');
    await afterApproval(tx, { ...doc, status: 'submitted' }, actor);
    await logApproval(tx, 'inv_doc', doc.id, 'approve', actor.id);
  }
}

/** 不用确认或负责人确认之后：退供应商先等供应商同意（#20，v0.7.12），其他单据直接生效 */
export async function afterApproval(tx: Tx, doc: DocRow & { docNo: string; amountCents: number }, actor: Actor, opts: ConfirmOptions = {}) {
  if (doc.docType === 'supplier_return') {
    // 原收货单还得有效；可退数量在供应商同意、真正出库时再核对一次
    const [src] = await tx<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${doc.sourceDocId}`;
    if (src?.status !== 'confirmed') throw conflict('SOURCE_NOT_CONFIRMED', '原收货单已冲销或未生效，不能退货');
    await tx`UPDATE inv_docs SET status = 'awaiting_supplier', updated_at = now() WHERE id = ${doc.id}`;
    return;
  }
  await confirmDoc(tx, doc, actor, opts);
}

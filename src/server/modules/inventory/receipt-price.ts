// 入库价格（店主 2026-12-25「库管要管入库价格呀」，docs/DEPT_ASSETS.md 第 6 节，迁移 1112）。
//
// 按采购单收货时库管核对送货单：和采购单不一样就填实际价（inv_doc_lines.paper_price_cents）。收货照旧按采购价入账（库存成本、应付），
// 生效那一刻每行差价登记一条 receipt_price_diffs，通知采购。填价的人自己不能确认（店主除外）——收货和定价仍是两个人。
//   · 采购「按实际价」：另开一张差价单马上生效，原收货单、原流水不改。涨了开数量 0 的收货单（多记应付），降了开数量 0 的退货单
//     （先抵原收货单没付的，多出来的是退货余额）；应付、付款、对账、三单匹配、冲销都走现成的那一套。
//   · 采购「按采购价」：写原因，账不动。
// 差价按收下、还没退给供应商的数量算。成本：还在库里的那部分按差价重算平均成本，已经用掉的不回头改以前的成本。
//
// 差价算好以后，之前的退货不能单独冲销；按实际价退过货的，差价单不能先冲（priceVoidBlock）。退货提交、出库、冲销都先锁原收货单，与确认串行。
//
// 锁：操作编号 → 单号（收货、退货各一个，先取，与「登记退货：单号 → 原收货单」同一顺序）→ 收货单 → 采购单 → 物料（id 升序）→ 部门小仓。

import { z } from 'zod';
import type { InvDoc } from '@shared/inventory';
import { can } from '@shared/permissions';
import { lineAmountCents, priceChangePercent } from '@shared/quantity';
import { formatAmount } from '@shared/money';
import { isPriceAlert, seesReceiptPrices, type PendingPriceDoc, type PriceDiffStatus, type ReceiptPriceDiff, type ReceiptPriceHint } from '@shared/receipt-price';
import type { Db, Tx } from '../../db';
import { permissionHolders } from '../../auth/holders';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { findErpOp, saveErpOp } from '../../lib/erp-op';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { notify } from '../oa';
import { actualPriceSql, applyMove, loadInventorySettings, lockDeptWarehouse, lockMaterials, logApproval, nextDocNo, priceBaseline, setTxTimeouts, todayIn, warehouseInfo } from './common';
import { loadPurchaseRules } from './purchase-rules';

export const canReceiptPrice = (actor: Actor) => seesReceiptPrices((p) => can(actor, p));

// ───────────────────────── 读取 ─────────────────────────

interface DiffRow {
  id: number;
  docId: number;
  lineId: number;
  materialName: string;
  purchaseUnit: string;
  poPriceCents: number;
  actualPriceCents: number;
  status: PriceDiffStatus;
  note: string;
  raisedBy: number;
  raisedByName: string;
  raisedAt: string;
  handledByName: string | null;
  handledAt: string | null;
  handleNote: string;
  deltaCents: number | null;
  adjustDocId: number | null;
  adjustDocNo: string | null;
}

const DIFFS = (db: Db) => db`
  SELECT f.id, f.doc_id, f.line_id, m.name AS material_name, l.purchase_unit, f.po_price_cents, f.actual_price_cents, f.status, f.note,
         f.raised_by, rb.display_name AS raised_by_name, f.raised_at, hb.display_name AS handled_by_name, f.handled_at, f.handle_note,
         f.delta_cents, f.adjust_doc_id, a.doc_no AS adjust_doc_no
  FROM receipt_price_diffs f JOIN inv_doc_lines l ON l.id = f.line_id JOIN materials m ON m.id = f.material_id
  JOIN staff rb ON rb.id = f.raised_by LEFT JOIN staff hb ON hb.id = f.handled_by LEFT JOIN inv_docs a ON a.id = f.adjust_doc_id`;

/** 填价的人不能自己确认（店主除外） */
const canDecide = (actor: Actor, raisedBy: number) => can(actor, 'purchase.manage') && (actor.role === 'owner' || Number(raisedBy) !== actor.id);
const canCancel = (actor: Actor, raisedBy: number) => actor.role === 'owner' || Number(raisedBy) === actor.id || can(actor, 'inventory.receiptPrice');

const toDiff = (actor: Actor, { raisedBy, adjustDocId, adjustDocNo, ...r }: DiffRow): ReceiptPriceDiff => ({
  ...r,
  adjustDoc: adjustDocId === null ? null : { id: adjustDocId, docNo: adjustDocNo ?? '' },
  can: { decide: r.status === 'pending' && canDecide(actor, raisedBy), cancel: r.status === 'pending' && canCancel(actor, raisedBy) },
});

/** 一张收货单上的价格差（撤回的也列出来，看得到来龙去脉） */
export async function docPriceDiffs(db: Db, actor: Actor, docId: number): Promise<ReceiptPriceDiff[]> {
  const rows = await db<DiffRow[]>`${DIFFS(db)} WHERE f.doc_id = ${docId} ORDER BY l.line_no, f.id`;
  return rows.map((r) => toDiff(actor, r));
}

/** 等采购确认的，按收货单分组，先到的在前 */
export async function pendingPriceDocs(db: Db, actor: Actor): Promise<PendingPriceDoc[]> {
  const docs = await db<{ docId: number; docNo: string; docDate: string; supplierName: string | null; purchaseOrderNo: string | null }[]>`
    SELECT d.id AS doc_id, d.doc_no, d.doc_date::text AS doc_date, s.name AS supplier_name, po.doc_no AS purchase_order_no
    FROM inv_docs d LEFT JOIN suppliers s ON s.id = d.supplier_id LEFT JOIN purchase_orders po ON po.id = d.purchase_order_id
    WHERE d.id IN (SELECT doc_id FROM receipt_price_diffs WHERE store_id = ${currentStoreId()} AND status = 'pending')
    ORDER BY d.id LIMIT 200`;
  if (docs.length === 0) return [];
  const rows = await db<DiffRow[]>`${DIFFS(db)} WHERE f.status = 'pending' AND f.doc_id IN ${db(docs.map((d) => d.docId))} ORDER BY f.doc_id, l.line_no`;
  return docs.map((d) => ({ ...d, diffs: rows.filter((r) => Number(r.docId) === Number(d.docId)).map((r) => toDiff(actor, r)) }));
}

/** 没有采购单的行填价时参考的：上一次进价（按现在的采购单位）与参考价 */
export async function receiptPriceHints(db: Db, timeZone: string, ids: number[]): Promise<ReceiptPriceHint[]> {
  if (ids.length === 0) return [];
  const mats = await db<{ id: number; purchaseUnit: string; purchaseFactorMilli: number; refPriceCents: number | null }[]>`
    SELECT id, purchase_unit, purchase_factor_milli, ref_price_cents FROM materials WHERE id IN ${db(ids)}`;
  const { priceBasis } = await loadInventorySettings(db);
  const out: ReceiptPriceHint[] = [];
  for (const m of mats) {
    const last = await priceBaseline(db, { materialId: m.id, purchaseUnit: m.purchaseUnit, factorMilli: m.purchaseFactorMilli, priceBasis }, { onOrBefore: todayIn(timeZone) });
    out.push({ materialId: m.id, refPriceCents: m.refPriceCents, last: last && { priceCents: last.priceCents, docDate: last.docDate, supplierName: last.supplierName } });
  }
  return out;
}

// ───────────────────────── 收货生效时 ─────────────────────────

/** 通知这些权限的人；看得到库存单据的带上链接 */
async function tell(tx: Tx, actor: Actor, permissions: ('purchase.manage' | 'payable.manage')[], input: { title: string; body: string; docId: number; kind: string }) {
  const store = { storeId: currentStoreId() };
  const to = new Set<number>();
  for (const p of permissions) for (const id of await permissionHolders(tx, p, store)) if (id !== actor.id) to.add(id);
  if (to.size === 0) return;
  const readers = new Set(await permissionHolders(tx, 'inventory.read', store));
  for (const withLink of [true, false]) {
    const ids = [...to].filter((id) => readers.has(id) === withLink);
    const { docId, kind, ...text } = input;
    await notify(tx, ids, { kind: 'system', ...text, link: withLink ? `/inventory/docs?doc=${docId}` : null, ref: { type: kind, id: docId } });
  }
}

const yuan = (cents: number) => `¥${formatAmount(cents)}`;

/** 收货单刚生效：和采购单不一样的行登记价格差、通知采购；比上次进价贵得多的提醒采购和财务。导入的历史单不提醒 */
export async function afterReceiptConfirmed(tx: Tx, docId: number, actor: Actor) {
  const [doc] = await tx<{ docNo: string; docDate: string; priceBasis: string; imported: boolean; supplierName: string | null }[]>`
    SELECT d.doc_no, d.doc_date::text AS doc_date, d.price_basis, (d.import_id IS NOT NULL OR d.ledger_import_id IS NOT NULL) AS imported, s.name AS supplier_name
    FROM inv_docs d LEFT JOIN suppliers s ON s.id = d.supplier_id WHERE d.id = ${docId}`;
  const lines = await tx<
    { id: number; materialId: number; name: string; purchaseUnit: string; factorMilli: number; priceCents: number | null; paperPriceCents: number | null; paperPriceBy: number | null }[]
  >`
    SELECT l.id, l.material_id, m.name, l.purchase_unit, l.factor_milli, l.price_cents, l.paper_price_cents, l.paper_price_by
    FROM inv_doc_lines l JOIN materials m ON m.id = l.material_id WHERE l.doc_id = ${docId} AND l.qty_milli > 0 ORDER BY l.line_no`;
  const differs = lines.filter((l) => l.paperPriceCents !== null && l.priceCents !== null && l.paperPriceCents !== l.priceCents);
  // 登记在填价的人名下：草稿可能由别人提交，填价的人照样不能自己确认
  for (const l of differs) {
    await tx`
      INSERT INTO receipt_price_diffs (store_id, doc_id, line_id, material_id, po_price_cents, actual_price_cents, raised_by)
      VALUES (${currentStoreId()}, ${docId}, ${l.id}, ${l.materialId}, ${l.priceCents}, ${l.paperPriceCents}, ${l.paperPriceBy ?? actor.id})`;
  }
  if (differs.length > 0) await tellDiffs(tx, actor, docId, doc!.docNo, differs);
  if (doc!.imported) return;
  const { priceAlertPct } = await loadPurchaseRules(tx);
  if (priceAlertPct <= 0) return;
  const dearer: string[] = [];
  for (const l of lines) {
    const price = l.paperPriceCents ?? l.priceCents;
    if (price === null) continue;
    const base = await priceBaseline(
      tx,
      { materialId: l.materialId, purchaseUnit: l.purchaseUnit, factorMilli: l.factorMilli, priceBasis: doc!.priceBasis },
      { onOrBefore: doc!.docDate, beforeDoc: { date: doc!.docDate, id: docId } },
    );
    const pct = base ? priceChangePercent(base.priceCents, price) : null;
    if (isPriceAlert(pct, priceAlertPct)) dearer.push(`${l.name} ${yuan(base!.priceCents)} → ${yuan(price)}/${l.purchaseUnit}（贵 ${pct}%）`);
  }
  if (dearer.length === 0) return;
  await tell(tx, actor, ['purchase.manage', 'payable.manage'], {
    title: `${dearer.length} 样东西比上次进价贵 ${priceAlertPct}% 以上`,
    body: `${doc!.docNo}${doc!.supplierName ? `（${doc!.supplierName}）` : ''}：${dearer.slice(0, 5).join('；')}${dearer.length > 5 ? ` 等 ${dearer.length} 样` : ''}`,
    docId,
    kind: 'price_alert',
  });
}

const tellDiffs = (tx: Tx, actor: Actor, docId: number, docNo: string, list: { name: string; purchaseUnit: string; priceCents: number | null; paperPriceCents: number | null }[]) =>
  tell(tx, actor, ['purchase.manage'], {
    title: `${docNo} 有 ${list.length} 样入库价格和采购单不一样，请确认`,
    body: list
      .slice(0, 5)
      .map((l) => `${l.name}：采购单 ${yuan(l.priceCents!)}，送货单 ${yuan(l.paperPriceCents!)}/${l.purchaseUnit}`)
      .join('；'),
    docId,
    kind: 'receipt_price',
  });

/** 冲销单据时（已锁住单据）：原收货单冲了，等确认的一起撤；差价单冲了，那几条记成「差价已冲销」，可以重新填 */
export async function afterDocVoided(tx: Tx, docId: number, actor: Actor) {
  await tx`UPDATE receipt_price_diffs SET status = 'cancelled', handled_by = ${actor.id}, handled_at = now(), handle_note = '收货单冲销' WHERE doc_id = ${docId} AND status = 'pending'`;
  await tx`UPDATE receipt_price_diffs SET status = 'voided' WHERE adjust_doc_id = ${docId} AND status = 'accepted'`;
  // 货都退完了才确认的没有差价单：退货冲销、货又回来了，那次确认作废，重新填价补差价
  await tx`
    UPDATE receipt_price_diffs f SET status = 'voided'
    WHERE f.status = 'accepted' AND f.adjust_doc_id IS NULL
      AND EXISTS (SELECT 1 FROM inv_doc_lines l WHERE l.doc_id = ${docId} AND l.source_line_id = f.line_id AND l.price_cents <> f.actual_price_cents)`;
}

/**
 * 退货与差价单只能倒着冲（调用方已锁住原收货单）：差价按确认时还留着的数量算，之后的退货按实际价扣。
 * 退货行的价和实际价不一样，就是确认以前退的；一样就是确认以后退的（价格差的两个价一定不同）。
 */
export async function priceVoidBlock(db: Db, doc: { id: number; isFix: boolean }): Promise<string | null> {
  if (doc.isFix) {
    const [later] = await db<{ docNo: string }[]>`
      SELECT d.doc_no FROM receipt_price_diffs f JOIN inv_doc_lines l ON l.source_line_id = f.line_id AND l.price_cents = f.actual_price_cents JOIN inv_docs d ON d.id = l.doc_id
      WHERE f.adjust_doc_id = ${doc.id} AND f.status = 'accepted' AND d.doc_type = 'supplier_return' AND d.price_fix_of IS NULL
        AND d.status IN ('submitted', 'awaiting_supplier', 'confirmed') ORDER BY d.id LIMIT 1`;
    return later ? `退货 ${later.docNo} 已经按这个价扣款，需先冲销或撤回退货` : null;
  }
  const [fix] = await db<{ docNo: string }[]>`
    SELECT d.doc_no FROM inv_doc_lines l JOIN receipt_price_diffs f ON f.line_id = l.source_line_id AND f.status = 'accepted' JOIN inv_docs d ON d.id = f.adjust_doc_id
    WHERE l.doc_id = ${doc.id} AND l.price_cents <> f.actual_price_cents ORDER BY d.id LIMIT 1`;
  return fix ? `差价单 ${fix.docNo} 是按退掉以后剩下的数量算的，需先冲销差价单` : null;
}

/** 退货提交、出库时（已锁住原收货单）：登记以后采购改过价或冲销过差价单的，要按现在的价重新登记 */
export async function assertReturnPrices(tx: Tx, returnId: number, editable: boolean) {
  const [stale] = await tx<{ name: string }[]>`
    SELECT m.name FROM inv_doc_lines r JOIN inv_doc_lines l ON l.id = r.source_line_id JOIN materials m ON m.id = r.material_id
    WHERE r.doc_id = ${returnId} AND r.price_cents IS DISTINCT FROM coalesce(${actualPriceSql(tx)}, 0) ORDER BY r.line_no LIMIT 1`;
  if (stale) throw conflict('RETURN_PRICE_CHANGED', `「${stale.name}」的入库价格改过，请${editable ? '打开这张退货单重新保存' : '撤回这张退货单重新登记'}，按现在的价扣款`);
}

// ───────────────────────── 补报、撤回、确认 ─────────────────────────

const id = z.number().int().positive();
const clientKey = z.uuid('缺少操作编号，请刷新页面后重试');
const PriceInput = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('raise'),
    clientKey,
    lines: z
      .array(z.object({ lineId: id, priceCents: z.number('请填写实际价').int('价格格式不正确').min(0, '价格不能是负数').max(100_000_000, '价格过大') }))
      .min(1, '请至少填一样')
      .max(100),
    note: z.string().trim().max(200, '说明最多 200 个字').default(''),
  }),
  z.object({ action: z.literal('cancel'), clientKey, ids: z.array(id).min(1).max(100) }),
  z.object({ action: z.literal('accept'), clientKey, ids: z.array(id).min(1).max(100) }),
  z.object({ action: z.literal('reject'), clientKey, ids: z.array(id).min(1).max(100), note: z.string('请写原因').trim().min(2, '请写为什么按采购价（至少 2 个字）').max(200, '原因最多 200 个字') }),
]);

interface ReceiptRow {
  id: number;
  docNo: string;
  docType: string;
  status: string;
  docDate: string;
  supplierId: number | null;
  purchaseOrderId: number | null;
  departmentId: number | null;
  warehouseId: number | null;
  settlement: 'credit' | 'cash' | null;
  priceBasis: string;
  amountCents: number;
  priceFixOf: number | null;
}

interface PendingRow {
  id: number;
  lineId: number;
  materialId: number;
  poPriceCents: number;
  actualPriceCents: number;
  raisedBy: number;
  status: PriceDiffStatus;
}

async function pendingRows(db: Db, docId: number, ids: number[]): Promise<PendingRow[]> {
  const unique = [...new Set(ids)];
  const rows = await db<PendingRow[]>`
    SELECT id, line_id, material_id, po_price_cents, actual_price_cents, raised_by, status FROM receipt_price_diffs WHERE doc_id = ${docId} AND id IN ${db(unique)} ORDER BY id`;
  if (rows.length !== unique.length) throw notFound('价格差不存在，请刷新');
  if (rows.some((r) => r.status !== 'pending')) throw conflict('INVALID_STATE', '这几条价格差已经处理过，请刷新');
  return rows;
}

/** 库管补报：收货时没看出来、或上次填错被退回的，生效以后也能报 */
async function raise(tx: Tx, doc: ReceiptRow, input: { lines: { lineId: number; priceCents: number }[]; note: string }, actor: Actor) {
  if (!can(actor, 'inventory.receiptPrice')) throw forbidden('当前账号没有「看、核对入库价格」的职责');
  if (new Set(input.lines.map((l) => l.lineId)).size !== input.lines.length) throw badRequest('同一行只能填一次');
  const rows = await tx<{ id: number; materialId: number; name: string; purchaseUnit: string; priceCents: number | null; live: boolean }[]>`
    SELECT l.id, l.material_id, m.name, l.purchase_unit, l.price_cents,
           EXISTS (SELECT 1 FROM receipt_price_diffs f WHERE f.line_id = l.id AND f.status IN ('pending', 'accepted')) AS live
    FROM inv_doc_lines l JOIN materials m ON m.id = l.material_id JOIN inv_docs d ON d.id = l.doc_id JOIN purchase_orders po ON po.id = d.purchase_order_id
    WHERE l.doc_id = ${doc.id} AND l.po_line_id IS NOT NULL AND l.qty_milli > 0 AND po.purchase_method <> 'self'`;
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const list = input.lines.map((l) => {
    const r = byId.get(l.lineId);
    if (!r || r.priceCents === null) throw badRequest('只有按采购单收下的行能核对采购价，请刷新');
    if (r.live) throw conflict('PRICE_DIFF_EXISTS', `「${r.name}」已经报过价格差，等采购确认或已经改过价`);
    if (r.priceCents === l.priceCents) throw badRequest(`「${r.name}」填的价和采购单一样，不用报`);
    return { ...r, priceCents: r.priceCents, paperPriceCents: l.priceCents };
  });
  for (const l of list) {
    await tx`
      INSERT INTO receipt_price_diffs (store_id, doc_id, line_id, material_id, po_price_cents, actual_price_cents, note, raised_by)
      VALUES (${currentStoreId()}, ${doc.id}, ${l.id}, ${l.materialId}, ${l.priceCents}, ${l.paperPriceCents}, ${input.note}, ${actor.id})`;
  }
  await tellDiffs(tx, actor, doc.id, doc.docNo, list);
}

interface FixLine {
  diff: PendingRow;
  lineNo: number;
  poLineId: number | null;
  inventoryUnit: string;
  purchaseUnit: string;
  factorMilli: number;
  /** 收下、还没退给供应商的数量 */
  keptMilli: number;
  deltaCents: number;
}

/** 开一张差价单马上生效（涨价或降价各一张）；返回单据编号 */
async function postFixDoc(tx: Tx, doc: ReceiptRow, dir: 'up' | 'down', docNo: string, lines: FixLine[], mats: Awaited<ReturnType<typeof lockMaterials>>, actor: Actor, today: string) {
  const type = dir === 'up' ? 'receipt' : 'supplier_return';
  const amount = lines.reduce((s, l) => s + Math.abs(l.deltaCents), 0);
  const settlement = doc.settlement ?? 'credit';
  // 降价：先抵原收货单还没付、也没在待确认付款里的部分（原单已锁住，与付款、核销串行），多出来的是退货余额；现付的没记过应付，算已了结
  let applied: number | null = null;
  if (dir === 'down') {
    const [open] = await tx<{ openCents: number }[]>`
      SELECT x.amount_cents
        - coalesce((SELECT sum(coalesce(r.return_applied_cents, r.amount_cents)) FROM inv_docs r WHERE r.source_doc_id = x.id AND r.doc_type = 'supplier_return' AND r.status = 'confirmed'), 0)
        - coalesce((SELECT sum(pa.amount_cents) FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id WHERE pa.receipt_doc_id = x.id AND p.status IN ('confirmed', 'submitted')), 0)
        - coalesce((SELECT sum(ol.amount_cents) FROM ap_offset_lines ol JOIN ap_offsets o ON o.id = ol.offset_id WHERE ol.receipt_doc_id = x.id AND o.status = 'confirmed'), 0) AS open_cents
      FROM inv_docs x WHERE x.id = ${doc.id}`;
    applied = settlement === 'cash' ? amount : Math.max(0, Math.min(amount, open!.openCents));
  }
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, supplier_id, purchase_order_id, department_id, source_doc_id, price_fix_of, note, amount_cents, no_po, price_basis,
                          warehouse_id, created_by, submitted_by, submitted_at)
    VALUES (${docNo}, ${type}, 'submitted', ${today}, ${doc.supplierId}, ${dir === 'up' ? doc.purchaseOrderId : null}, ${doc.departmentId}, ${doc.id}, ${doc.id},
            ${`入库差价：${doc.docNo} 按送货单实际价补记`}, ${amount}, false, ${doc.priceBasis}, ${doc.warehouseId}, ${actor.id}, ${actor.id}, now())
    RETURNING id`;
  const fixId = row!.id;
  const wh = (await warehouseInfo(tx, doc.warehouseId!))!;
  // 明细备注不写价：看不到价格的人也读得到备注，改前改后的价在原收货单的「价格差」里按权限看
  for (const [i, l] of lines.entries()) {
    const { poPriceCents: po, actualPriceCents: actual, materialId } = l.diff;
    const [line] = await tx<{ id: number }[]>`
      INSERT INTO inv_doc_lines (doc_id, line_no, material_id, qty_milli, inventory_unit, purchase_unit, factor_milli, delivered_milli, rejected_milli, price_cents, amount_cents,
                                 po_line_id, source_line_id, note)
      VALUES (${fixId}, ${i + 1}, ${materialId}, 0, ${l.inventoryUnit}, ${l.purchaseUnit}, ${l.factorMilli}, ${dir === 'up' ? 0 : null}, ${dir === 'up' ? 0 : null},
              ${Math.abs(actual - po)}, ${Math.abs(l.deltaCents)}, ${dir === 'up' ? l.poLineId : null}, ${l.diff.lineId},
              ${'按送货单的价补差价'})
      RETURNING id`;
    // 成本：还在库里的那部分按实际价进、按采购价出，数量不变，平均成本跟着差价走；已经用掉的不回头改
    const m = mats.get(materialId)!;
    const [others] = await tx<{ milli: number }[]>`SELECT coalesce(sum(stock_milli), 0)::bigint AS milli FROM warehouse_stock WHERE material_id = ${materialId}`;
    const onHand = Math.min(l.keptMilli, m.stockMilli + Number(others!.milli));
    if (onHand > 0) {
      const ref = { moveType: 'receipt' as const, docId: fixId, lineId: line!.id, docDate: today, operatorId: actor.id, warehouseId: wh.id, warehouseName: wh.name };
      await applyMove(tx, m, onHand, { ...ref, valueCents: lineAmountCents(onHand, actual, l.factorMilli) });
      await applyMove(tx, m, -onHand, { ...ref, valueCents: lineAmountCents(onHand, po, l.factorMilli) });
    }
  }
  if (settlement === 'credit') {
    await tx`
      INSERT INTO ap_entries (supplier_id, entry_type, amount_delta_cents, inv_doc_id, entry_date, operator_id)
      VALUES (${doc.supplierId}, ${type}, ${dir === 'up' ? amount : -amount}, ${fixId}, ${today}, ${actor.id})`;
  }
  await tx`UPDATE inv_docs SET status = 'confirmed', confirmed_by = ${actor.id}, confirmed_at = now(), settlement = ${settlement}, return_applied_cents = ${applied}, updated_at = now() WHERE id = ${fixId}`;
  await logApproval(tx, 'inv_doc', fixId, 'create', actor.id, `入库差价：${doc.docNo}`);
  await logApproval(tx, 'inv_doc', fixId, 'approve', actor.id, '采购确认按实际价');
  return fixId;
}

/** 采购「按实际价」：调用方已取好单号、锁住收货单 */
async function accept(tx: Tx, doc: ReceiptRow, rows: PendingRow[], docNos: { up?: string; down?: string }, actor: Actor, today: string) {
  // 退货在等供应商同意的，退掉多少还没定，差价算不准
  const [returning] = await tx<{ docNo: string }[]>`
    SELECT doc_no FROM inv_docs WHERE source_doc_id = ${doc.id} AND doc_type = 'supplier_return' AND status IN ('submitted', 'awaiting_supplier') ORDER BY id LIMIT 1`;
  if (returning) throw conflict('RETURN_PENDING', `这张收货单有退货 ${returning.docNo} 还没办完，先办完再确认价格`);
  if (doc.purchaseOrderId !== null) await tx`SELECT id FROM purchase_orders WHERE id = ${doc.purchaseOrderId} FOR UPDATE`;
  const mats = await lockMaterials(
    tx,
    rows.map((r) => r.materialId),
  );
  if (doc.warehouseId !== null) await lockDeptWarehouse(tx, doc.warehouseId);
  const src = await tx<{ id: number; lineNo: number; poLineId: number | null; inventoryUnit: string; purchaseUnit: string; factorMilli: number; keptMilli: number }[]>`
    SELECT l.id, l.line_no, l.po_line_id, l.inventory_unit, l.purchase_unit, l.factor_milli,
           (l.qty_milli - coalesce((SELECT sum(r.qty_milli) FROM inv_doc_lines r JOIN inv_docs d ON d.id = r.doc_id
                                    WHERE r.source_line_id = l.id AND d.doc_type = 'supplier_return' AND d.status = 'confirmed'), 0))::bigint AS kept_milli
    FROM inv_doc_lines l WHERE l.doc_id = ${doc.id}`;
  const byId = new Map(src.map((l) => [Number(l.id), l]));
  const fixes: FixLine[] = rows.map((diff) => {
    const { id: _id, ...l } = byId.get(Number(diff.lineId))!;
    const kept = Number(l.keptMilli);
    return { diff, ...l, keptMilli: kept, deltaCents: lineAmountCents(kept, diff.actualPriceCents, l.factorMilli) - lineAmountCents(kept, diff.poPriceCents, l.factorMilli) };
  });
  for (const dir of ['up', 'down'] as const) {
    const lines = fixes.filter((f) => (dir === 'up' ? f.deltaCents > 0 : f.deltaCents < 0)).sort((a, b) => a.lineNo - b.lineNo);
    if (lines.length === 0) continue;
    const fixId = await postFixDoc(tx, doc, dir, docNos[dir]!, lines, mats, actor, today);
    for (const l of lines) {
      await tx`UPDATE receipt_price_diffs SET status = 'accepted', handled_by = ${actor.id}, handled_at = now(), delta_cents = ${l.deltaCents}, adjust_doc_id = ${fixId} WHERE id = ${l.diff.id}`;
    }
  }
  // 货都退完了、或差不到一分钱：只记下按实际价，没有要补的
  for (const f of fixes.filter((x) => x.deltaCents === 0)) {
    await tx`UPDATE receipt_price_diffs SET status = 'accepted', handled_by = ${actor.id}, handled_at = now(), delta_cents = 0 WHERE id = ${f.diff.id}`;
  }
}

export async function actReceiptPrice(deps: Deps, docId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ replayed: boolean }> {
  const { clientKey: key, ...input } = parse(PriceInput, raw);
  const op = { key, type: 'receipt_price', requestHash: hashRequest({ op: 'receipt_price', docId, ...input }), staffId: actor.id } as const;
  const today = todayIn(deps.config.timezone);
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    if ((await findErpOp(tx, op)) !== null) return { replayed: true };
    // 单号先取（锁顺序见开头）：填的价登记以后不会变，不用锁就知道要几张
    const docNos: { up?: string; down?: string } = {};
    if (input.action === 'accept') {
      const rows = await pendingRows(tx, docId, input.ids);
      if (rows.some((r) => r.actualPriceCents > r.poPriceCents)) docNos.up = await nextDocNo(tx, 'inv_receipt', 'RK', today);
      if (rows.some((r) => r.actualPriceCents < r.poPriceCents)) docNos.down = await nextDocNo(tx, 'inv_supplier_return', 'TG', today);
    }
    const [doc] = await tx<ReceiptRow[]>`
      SELECT id, doc_no, doc_type, status, doc_date::text AS doc_date, supplier_id, purchase_order_id, department_id, warehouse_id, settlement, price_basis, amount_cents, price_fix_of
      FROM inv_docs WHERE id = ${docId} FOR UPDATE`;
    if (!doc || doc.docType !== 'receipt' || doc.priceFixOf !== null) throw notFound('收货单不存在');
    if (doc.status !== 'confirmed') throw conflict('INVALID_STATE', '收货单还没生效或已经冲销，不能处理价格差');
    if (input.action === 'raise') await raise(tx, doc, input, actor);
    else {
      const rows = await pendingRows(tx, docId, input.ids);
      if (input.action === 'cancel') {
        if (!rows.every((r) => canCancel(actor, r.raisedBy))) throw forbidden('只有库管能撤回填的价');
        await tx`UPDATE receipt_price_diffs SET status = 'cancelled', handled_by = ${actor.id}, handled_at = now() WHERE id IN ${tx(rows.map((r) => r.id))}`;
      } else {
        if (!can(actor, 'purchase.manage')) throw forbidden('入库价格由采购确认');
        if (!rows.every((r) => canDecide(actor, r.raisedBy))) throw forbidden('自己填的价不能自己确认，请另一位采购确认');
        if (input.action === 'accept') await accept(tx, doc, rows, docNos, actor, today);
        else await tx`UPDATE receipt_price_diffs SET status = 'rejected', handled_by = ${actor.id}, handled_at = now(), handle_note = ${input.note} WHERE id IN ${tx(rows.map((r) => r.id))}`;
        const raisers = [...new Set(rows.map((r) => Number(r.raisedBy)))].filter((x) => x !== actor.id);
        await notify(tx, raisers, {
          kind: 'system',
          title: input.action === 'accept' ? `${doc.docNo} 的入库价格已按实际价改好` : `${doc.docNo} 的入库价格按采购单`,
          body: input.action === 'accept' ? `采购确认了 ${rows.length} 样，货款和成本已补上差价。` : `原因：${input.note}`,
          link: `/inventory/docs?doc=${docId}`,
          ref: { type: 'receipt_price', id: docId },
        });
      }
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'receipt_price',
      targetType: 'receipt',
      targetId: docId,
      detail: { op: input.action, docNo: doc.docNo, count: input.action === 'raise' ? input.lines.length : input.ids.length },
      ip,
    });
    await saveErpOp(tx, op, docId);
    return { replayed: false };
  });
}

/** 收货请求里带了价的核对：没有采购单的行带单价、按采购单的行带实际价，都要看得到入库价格 */
export function assertCanFillPrices(actor: Actor, lines: { poLineId: number | null; priceCents: number | null; paperPriceCents: number | null }[]) {
  if (canReceiptPrice(actor)) return;
  if (lines.some((l) => l.paperPriceCents !== null || (l.poLineId === null && l.priceCents !== null))) {
    throw new AppError(403, 'RECEIPT_PRICE_NOT_ALLOWED', '当前账号没有「看、核对入库价格」的职责，不能填价：没有采购单的按参考价入账，有采购单的按采购价');
  }
}

/** 单据详情带上价格差（收货单才有） */
export async function withPriceDiffs(db: Db, actor: Actor, doc: InvDoc): Promise<InvDoc> {
  return doc.docType === 'receipt' ? { ...doc, priceDiffs: await docPriceDiffs(db, actor, doc.id) } : doc;
}

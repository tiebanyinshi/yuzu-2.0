// 库存单据：初始库存、收货、领用、领用退回、直接耗用、报损、盘点、退供应商。
//
// 生命周期：草稿 → 提交 →（需要时）负责人确认 → 已生效；负责人可退回修改；生效后只能冲销。
// 退供应商（#20，v0.7.12）：确认后先进「待供应商确认」，采购登记「供应商已同意」才生效（出库、扣款），「不同意」则撤回。
// 免确认门槛（#18，v0.7.12）：设为需要确认的单据，金额不超过门槛的提交即生效（报损、初始库存按物料参考价估算）。
// 只有「已生效」才写库存流水和应付流水；草稿、待确认、已退回都不影响库存或货款。
// 新建单据带操作编号（幂等键），重复提交只得到同一张单；提交、确认、退回、冲销按状态幂等。

// 此处保留路由、事务边界和跨模块入口。请求解析、仓库权限、行快照、单据读取与生效分别在 doc-* 中。
import type { Db, Tx } from '../../db';
import { type PreparedLine, type Prepared, measureFor, expiryOf, loadMaterials, checkDecimals, baseLine, assertUniqueMaterials, barcodeProblems, prepare } from './doc-prepare';
import { z } from 'zod';
import { DocBody, type ParsedDocBody, type DocBodyInput, CreateInput, takeReasonOf, type CreateDocInput, AnswerInput, ApproveDocInput, docRequestHashes, normalizeReceipt } from './doc-request';
import { inApprovalCenter, assertCanOperate, warehouseRef, countLocationsOf, urgentOf, warehouseOfBody } from './doc-access';
import { applyMove, assertNotFuture, assertSameMonth, canOperateDept, docDateSchema, loadInventorySettings, lockDeptWarehouse, lockMaterials, logApproval, nextDocNo, todayIn } from './common';
import { CENTRAL_WAREHOUSE_ID, INV_DOC_META, type CountReason, type InvDoc, type InvDocType } from '@shared/inventory';
import type { Actor, Deps } from '../../lib/context';
import { type HoldMode, confirmDoc, lockDoc, submitLocked, afterApproval } from './doc-confirm';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { idParam, parse } from '../../lib/validate';
import { randomUUID } from 'node:crypto';
import { lockDirectLines, lockStock, settleHolds } from './holds';
import { attachReceiptPhotos } from './attachments';
import { isReceiptBatch, planReceiptBatch, receiptPoIds, type BatchPoLine } from './receipt-batch';
import { rowProblemsError } from './inbound';
import { getDoc, listDocs, voidability } from './doc-read';
import { afterDocVoided, assertCanFillPrices, withPriceDiffs } from './receipt-price';
import { can } from '@shared/permissions';
import { registerOnce } from '../../lib/op-keys';
import { writeAudit } from '../../lib/audit';
import { withTx } from '../../lib/tx';
import { approveCurrent, closeApproval, returnCurrent } from '../approvals';
import { ReasonInput, ReturnInput } from '../../lib/approval-input';
import { oldStockEnteredOn, retireVoided } from './old-stock';
import { SYSTEM_STOCK_USERNAME } from '../system-staff';
import { lockOpKey } from '../../lib/fences';
import { storeTimeZone } from '../../lib/dates';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { docPriceGuard as priceGuard } from './price-guard';
import { guard } from '../../auth/guard';
import { receiptContractDue } from './contract-due';
import { replyOnce } from '../../lib/replies';
export { type DocBodyInput, type CreateDocInput, docRequestHashes, parseDocRequest, docRequestHashesOf } from './doc-request';
export { assertCanOperate, warehouseRef } from './doc-access';
export { getDoc, listDocs } from './doc-read';
export { assertNoCounterUse } from './doc-prepare';

async function insertLines(tx: Tx, docId: number, lines: PreparedLine[], staffId: number) {
  // 送货单上的价是谁填的：别人改草稿时价没动，还算原来填的人
  const filled = new Map(
    (
      await tx<{ poLineId: number; paperPriceCents: number; paperPriceBy: number }[]>`
        SELECT po_line_id, paper_price_cents, paper_price_by FROM inv_doc_lines WHERE doc_id = ${docId} AND paper_price_cents IS NOT NULL`
    ).map((l) => [Number(l.poLineId), l]),
  );
  const filledBy = (l: PreparedLine) => {
    if (l.paperPriceCents === null || l.paperPriceCents === undefined) return null;
    const old = filled.get(Number(l.poLineId));
    return old && Number(old.paperPriceCents) === l.paperPriceCents ? old.paperPriceBy : staffId;
  };
  await tx`DELETE FROM inv_doc_lines WHERE doc_id = ${docId}`;
  for (const [i, l] of lines.entries()) {
    await tx`
      INSERT INTO inv_doc_lines (doc_id, line_no, material_id, qty_milli, inventory_unit, purchase_unit, factor_milli,
                                 entered_qty_milli, entered_unit, delivered_milli, rejected_milli, reject_reason, redeliver_milli, hold_milli, price_cents,
                                 amount_cents, po_line_id, book_milli, counted_milli, book_move_id, source_line_id, note, diff_reason, diff_note,
                                 batch_no, produced_on, expires_on, measure, shelf, measure_unit, measure_factor_milli, paper_price_cents, paper_price_by)
      VALUES (${docId}, ${i + 1}, ${l.materialId}, ${l.qtyMilli}, ${l.inventoryUnit}, ${l.purchaseUnit}, ${l.factorMilli},
              ${l.enteredQtyMilli}, ${l.enteredUnit}, ${l.deliveredMilli}, ${l.rejectedMilli}, ${l.rejectReason}, ${l.redeliverMilli}, ${l.holdMilli ?? 0}, ${l.priceCents},
              ${l.amountCents}, ${l.poLineId}, ${l.bookMilli}, ${l.countedMilli}, ${l.bookMoveId}, ${l.sourceLineId}, ${l.note},
              ${l.diffReason ?? null}, ${l.diffNote ?? ''}, ${l.batchNo ?? null}, ${l.producedOn ?? null}, ${l.expiresOn ?? null}, ${l.measure ?? null},
              ${l.shelf ?? ''}, ${l.measureUnit ?? null}, ${l.measureFactorMilli ?? null}, ${l.paperPriceCents ?? null}, ${filledBy(l)})`;
  }
}

/** 新建单据的那一行（草稿）：新建单据与库管入库台账导入（8.1.9）共用 */
async function insertDocRow(
  tx: Tx,
  body: ParsedDocBody,
  prepared: Prepared,
  o: { docNo: string; clientKey: string; staffId: number; importId: number | null; ledgerImportId?: number | null; receiptGroup?: string | null; deptInboundId?: number | null },
) {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, supplier_id, purchase_order_id, department_id, handler,
                          source_doc_id, note, amount_cents, no_po, price_basis, warehouse_id, urgent, urgent_cap_cents,
                          co_acceptor_id, use_purpose, use_handler_id, client_key, created_by, direct, import_id, ledger_import_id, arrived_on, count_locations,
                          receipt_group, dept_inbound_id)
    VALUES (${o.docNo}, ${body.docType}, 'draft', ${body.docDate}, ${prepared.supplierId}, ${prepared.purchaseOrderId},
            ${prepared.departmentId}, ${prepared.handler}, ${prepared.sourceDocId}, ${body.note}, ${prepared.amountCents},
            ${prepared.noPo}, ${prepared.priceBasis}, ${prepared.warehouseId}, ${prepared.urgent}, ${prepared.urgentCapCents},
            ${prepared.coAcceptorId}, ${prepared.usePurpose}, ${prepared.useHandlerId}, ${o.clientKey}, ${o.staffId}, ${prepared.direct}, ${o.importId},
            ${o.ledgerImportId ?? null}, ${body.docType === 'receipt' ? body.arrivedOn : null}, ${countLocationsOf(body)}::text[],
            ${o.receiptGroup ?? null}::uuid, ${o.deptInboundId ?? null})
    RETURNING id`;
  return Number(row!.id);
}

/** 收货单的单号（库管入库台账导入先按日期把单号取好，再锁物料，与新建单据的加锁顺序一致：单号计数 → 物料） */
export const nextReceiptNo = (tx: Tx, docDate: string) => nextDocNo(tx, 'inv_receipt', INV_DOC_META.receipt.prefix, docDate);

/** 部门领料的单号（出入库台账导入先按日期把单号取好，再锁物料） */
export const nextIssueNo = (tx: Tx, docDate: string) => nextDocNo(tx, 'inv_issue', INV_DOC_META.issue.prefix, docDate);

/**
 * 系统代建、建好就要生效的单据：记下新建、提交并马上生效；按审批规则要人确认的不能留在半路，整笔不写。
 * 调用方在同一个事务里已经取好单号、写好单据与明细。
 */
async function takeEffect(tx: Tx, deps: Deps, docId: number, staff: Actor, note: string, refused: { code: string; message: string }, holds?: HoldMode) {
  await logApproval(tx, 'inv_doc', docId, 'create', staff.id, note);
  await submitLocked(tx, await lockDoc(tx, docId), staff, false, deps.config.timezone, holds);
  const [d] = await tx<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${docId}`;
  if (d?.status !== 'confirmed') throw conflict(refused.code, refused.message);
}

/**
 * 台账导入（入库台账 8.1.9，docs/ERP_V819.md 第 3.2 节；出入库台账 8.1.20，docs/ERP_V8120.md 第 3 节）：
 * 在调用方的事务里建一张库管入库或部门领料并马上生效，要审批的（按审批规则）整份不写。
 * 调用方已经取了操作编号与文件的锁、按日期取好单号、按 id 升序锁住这次要动的全部物料（之后每张单再锁同一批物料不会等；
 * 部门领料再锁部门小仓的结存行与部门行，与平时登记领料同一顺序）。
 */
export async function createImportedDoc(tx: Tx, deps: Deps, raw: DocBodyInput, actor: Actor, o: { docNo: string; importId: number | null; ledgerImportId?: number; note: string; refused: string }) {
  const body = parse(DocBody, raw);
  if (!((body.docType === 'receipt' && body.direct) || body.docType === 'issue')) throw badRequest('台账导入只生成库管入库与部门领料');
  const wh = await warehouseOfBody(tx, body);
  await assertCanOperate(tx, actor, body.docType, wh, urgentOf(body));
  const prepared = await prepare(tx, deps, body, null, wh, actor);
  const newId = await insertDocRow(tx, body, prepared, { docNo: o.docNo, clientKey: randomUUID(), staffId: actor.id, importId: o.importId, ledgerImportId: o.ledgerImportId });
  await insertLines(tx, newId, prepared.lines, actor.id);
  await takeEffect(tx, deps, newId, actor, o.note, { code: 'IMPORT_NOT_CONFIRMED', message: `${o.docNo} ${o.refused}` });
}

/**
 * 核库转领用（8.1.10，docs/ERP_V8110.md 第 2 节）：在调用方的事务里开一张部门领料单并马上生效（总仓出、申请部门的小仓进），
 * 与库管平时登记领料一样，部门之后签收。调用方已经取了操作编号的咨询锁、锁住需求单一行，核对过「核库」权限；
 * 这里照库存单据原来的锁（单号 → 物料按 id 升序 → 部门小仓）。staff 是登记人：核库的库管（部门同意替代时也记提议的库管）。
 */
export async function createRequestIssue(
  tx: Tx,
  deps: Deps,
  o: {
    departmentId: number;
    handler: string;
    note: string;
    lines: { materialId: number; qtyMilli: number; enteredQtyMilli: number | null; enteredUnit: string | null; note: string }[];
    /** 领料单的来源（8.2.32 R1）：核库领用 / 到货补发，来源需求单、需求行与收货单 */
    source: { type: 'stock_check' | 'arrival_reissue'; requestId: number; requestLineId: number | null; receiptDocId: number | null };
    /** 调用方之后还要动留货的别的物料（被替代的、定了转采购的）：和领的一起按 id 升序锁齐，免得和同时提交的申购互相等 */
    alsoLock?: readonly number[];
  },
  staff: Actor,
): Promise<{ id: number; docNo: string }> {
  const docDate = todayIn(deps.config.timezone);
  const body = parse(DocBody, { docType: 'issue', docDate, note: o.note, departmentId: o.departmentId, handler: o.handler.slice(0, 32) || '部门', lines: o.lines });
  if (body.docType !== 'issue') throw badRequest('核库只开部门领料单');
  const wh = await warehouseOfBody(tx, body);
  const prepared = await prepare(tx, deps, body, null, wh, staff);
  const docNo = await nextDocNo(tx, 'inv_issue', INV_DOC_META.issue.prefix, docDate);
  if (o.alsoLock?.length) await lockStock(tx, [...o.alsoLock, ...o.lines.map((l) => l.materialId)]);
  const newId = await insertDocRow(tx, body, prepared, { docNo, clientKey: randomUUID(), staffId: staff.id, importId: null });
  await insertLines(tx, newId, prepared.lines, staff.id);
  await tx`
    INSERT INTO inv_issue_sources (inv_doc_id, source_type, request_id, request_line_id, receipt_doc_id)
    VALUES (${newId}, ${o.source.type}, ${o.source.requestId}, ${o.source.requestLineId}, ${o.source.receiptDocId})`;
  // 留货由调用方记完发配以后再结算：这里还不知道发的是哪一行，先算会把它自己的留货当成被别人用掉
  await takeEffect(tx, deps, newId, staff, o.note, { code: 'ISSUE_NOT_CONFIRMED', message: `${docNo} 没能直接生效，核库没有记下，请刷新后重试` }, { defer: true });
  return { id: newId, docNo };
}

/**
 * 部门退库（迁移 1083，docs/DEPT_ITEMS.md 第 3 节）：在调用方的事务里开一张领料退回单并马上生效（部门小仓出、总仓进）。
 * 没有原领料单，数量是库管实收的。调用方已经取了操作编号的咨询锁、锁住退库申请一行、核对过库管权限；
 * 这里照库存单据原来的锁（单号 → 物料按 id 升序 → 部门小仓）。以后要改走单据冲销，与平时的领料退回一样。
 */
export async function createDeptReturnDoc(
  tx: Tx,
  deps: Deps,
  o: { returnId: number; departmentId: number; warehouseId: number; handler: string; note: string; lines: { materialId: number; qtyMilli: number; note: string }[] },
  staff: Actor,
): Promise<{ id: number; docNo: string }> {
  const docDate = todayIn(deps.config.timezone);
  const mats = await loadMaterials(tx, o.lines);
  assertUniqueMaterials(o.lines, '退库申请');
  const docNo = await nextDocNo(tx, 'inv_issue_return', INV_DOC_META.issue_return.prefix, docDate);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, department_id, handler, note, amount_cents, no_po, price_basis, warehouse_id, client_key, created_by, dept_return_id)
    VALUES (${docNo}, 'issue_return', 'draft', ${docDate}, ${o.departmentId}, ${o.handler.slice(0, 32)}, ${o.note.slice(0, 200)}, 0, false, '', ${o.warehouseId},
            ${randomUUID()}, ${staff.id}, ${o.returnId})
    RETURNING id`;
  const newId = Number(row!.id);
  await insertLines(
    tx,
    newId,
    o.lines.map((l) => ({ ...baseLine(mats.get(l.materialId)!), qtyMilli: l.qtyMilli, note: l.note })),
    staff.id,
  );
  await takeEffect(tx, deps, newId, staff, o.note, { code: 'RETURN_NOT_CONFIRMED', message: `${docNo} 没能直接生效，退库没有记下，请刷新后重试` });
  return { id: newId, docNo };
}

/** 部门盘点生成的一张单：有差异的开盘点单，账上没有、补进来的开初始库存单 */
export type CountDocDraft =
  | { docType: 'count'; note: string; lines: { materialId: number; countedMilli: number; expectedBookMilli: number; diffReason: CountReason | null; diffNote: string }[] }
  | { docType: 'opening'; note: string; lines: { materialId: number; qtyMilli: number }[] };

/**
 * 部门按位置盘点的提交（docs/DEPT_ASSETS.md 第 5.1 节）：在调用方的事务里把差异开成盘点单、初始库存单并提交，
 * 谁能登记、大差异要写原因、要不要审批、账面变动（COUNT_STALE）都走这两种单据原来的那一套。
 * 调用方已经取了操作编号的咨询锁、锁住盘点一行；这里照库存单据原来的锁：单号 → 物料（id 升序）→ 部门小仓。
 * materialIds 是这次盘过的全部物料（对得上的也锁）；锁齐以后先 recheck（调用方核对有没有收发），再逐张提交。
 */
export async function createCountDocs(
  tx: Tx,
  deps: Deps,
  o: { warehouseId: number; docs: CountDocDraft[]; materialIds: number[]; approveNow: boolean; recheck: () => Promise<void> },
  actor: Actor,
): Promise<{ id: number; docNo: string; materialIds: number[] }[]> {
  const docDate = todayIn(deps.config.timezone);
  const saved: { id: number; docNo: string; materialIds: number[] }[] = [];
  for (const d of o.docs) {
    const body = parse(DocBody, { ...d, docDate, warehouseId: o.warehouseId });
    const doc = await insertNewDoc(tx, deps, body, randomUUID(), '', actor, undefined, { idempotency: false });
    saved.push({ ...doc, materialIds: d.lines.map((l) => l.materialId) });
  }
  await lockMaterials(
    tx,
    o.materialIds.map((materialId) => ({ materialId })),
  );
  await lockDeptWarehouse(tx, o.warehouseId);
  await o.recheck();
  for (const s of saved) await submitLocked(tx, await lockDoc(tx, s.id), actor, o.approveNow, deps.config.timezone);
  return saved;
}

/**
 * 部门入库（迁移 1114，docs/DEPT_ASSETS.md 第 6.2 节）：库管签字，在调用方的事务里开一张进部门小仓的收货单并马上生效。
 * 直接送到部门的照登记收货核对（采购单的未到数量、单价、供应商）；自己买的没有供应商，按登记的金额入账，不记应付。
 * 调用方已经取了操作编号的咨询锁、锁住登记一行、核对过库管权限；这里照库存单据原来的锁（单号 → 采购单 → 需求行 → 物料按 id 升序 → 部门小仓）。
 */
export async function createDeptInboundDoc(
  tx: Tx,
  deps: Deps,
  o: {
    inboundId: number;
    warehouseId: number;
    departmentId: number;
    supplierId: number | null;
    purchaseOrderId: number | null;
    handler: string;
    note: string;
    /** amountCents 只有自己买的有：这一行实收的花了多少 */
    lines: { materialId: number; poLineId: number | null; qtyMilli: number; expiresOn: string | null; priceCents: number | null; paperPriceCents: number | null; amountCents: number | null }[];
  },
  staff: Actor,
): Promise<{ id: number; docNo: string }> {
  const docDate = todayIn(deps.config.timezone);
  const self = o.supplierId === null;
  const body = parse(DocBody, {
    docType: 'receipt',
    docDate,
    note: o.note.slice(0, 200),
    // 自己买的不选供应商：下面不走 prepare 里的供应商核对
    supplierId: o.supplierId,
    purchaseOrderId: o.purchaseOrderId,
    direct: o.purchaseOrderId === null,
    warehouseId: o.warehouseId,
    handler: o.handler.slice(0, 32),
    lines: o.lines.map((l) => ({
      materialId: l.materialId,
      poLineId: l.poLineId,
      deliveredMilli: l.qtyMilli,
      acceptedMilli: l.qtyMilli,
      priceCents: l.priceCents,
      paperPriceCents: l.paperPriceCents,
      expiresOn: l.expiresOn,
    })),
  });
  if (body.docType !== 'receipt') throw badRequest('部门入库只开收货单');
  const wh = await warehouseOfBody(tx, body);
  await assertCanOperate(tx, staff, 'receipt', wh, false);
  let prepared: Prepared;
  if (self) {
    const settings = await loadInventorySettings(tx);
    if (!settings.directReceipt) throw unprocessable('DIRECT_RECEIPT_OFF', '库管入库已在库存设置里关掉，自己买的不能补入库');
    const mats = await loadMaterials(tx, o.lines);
    const lines = body.lines.map((l, i): PreparedLine => {
      const m = mats.get(l.materialId)!;
      checkDecimals(m, l.acceptedMilli, '数量');
      const amountCents = o.lines[i]!.amountCents ?? 0;
      return {
        ...baseLine(m),
        qtyMilli: l.acceptedMilli,
        deliveredMilli: l.deliveredMilli,
        rejectedMilli: 0,
        // 单价只作参考（按采购单位折算、四舍五入），入账按这一行的金额
        priceCents: Number((BigInt(amountCents) * BigInt(m.purchaseFactorMilli) * 2n + BigInt(l.acceptedMilli)) / (BigInt(l.acceptedMilli) * 2n)),
        amountCents,
        note: '',
        ...expiryOf(m, l),
        ...measureFor(m, l),
      };
    });
    prepared = {
      supplierId: null,
      purchaseOrderId: null,
      departmentId: o.departmentId,
      sourceDocId: null,
      handler: body.handler,
      amountCents: lines.reduce((s, l) => s + (l.amountCents ?? 0), 0),
      noPo: true,
      priceBasis: settings.priceBasis,
      warehouseId: o.warehouseId,
      urgent: false,
      urgentCapCents: null,
      direct: true,
      coAcceptorId: null,
      usePurpose: null,
      useHandlerId: null,
      lines,
    };
  } else prepared = await prepare(tx, deps, body, null, wh, staff);
  const docNo = await nextReceiptNo(tx, docDate);
  await lockDirectLines(tx, o.purchaseOrderId === null ? [] : [o.purchaseOrderId], [o.warehouseId]);
  const newId = await insertDocRow(tx, body, prepared, { docNo, clientKey: randomUUID(), staffId: staff.id, importId: null, deptInboundId: o.inboundId });
  await insertLines(tx, newId, prepared.lines, staff.id);
  // 照片是部门登记时自己传的（登记时核对过），原样挂到收货单上
  await tx`
    INSERT INTO inv_doc_attachments (doc_id, image_id, name, uploaded_by)
    SELECT ${newId}, p.image_id, '照片', b.created_by FROM dept_inbound_photos p JOIN dept_inbounds b ON b.id = p.inbound_id WHERE p.inbound_id = ${o.inboundId} ORDER BY p.sort_no`;
  await takeEffect(tx, deps, newId, staff, o.note, { code: 'INBOUND_NOT_CONFIRMED', message: `${docNo} 没能直接生效，入库没有记下，请刷新后重试` });
  return { id: newId, docNo };
}

async function insertNewDoc(
  tx: Tx,
  deps: Deps,
  body: ParsedDocBody,
  clientKey: string,
  requestHash: string,
  actor: Actor,
  ip?: string,
  /** 几张一起收（2026-12-12）：操作编号只记在第一张上（idempotency: false 的不记），几张记同一个 receiptGroup */
  opts: { idempotency?: boolean; receiptGroup?: string | null; direct?: { poIds: number[]; warehouseIds: number[] } } = {},
) {
  const wh = await warehouseOfBody(tx, body);
  await assertCanOperate(tx, actor, body.docType, wh, urgentOf(body));
  const prepared = await prepare(tx, deps, body, null, wh, actor);
  const meta2 = INV_DOC_META[body.docType];
  const docNo = await nextDocNo(tx, `inv_${body.docType}`, meta2.prefix, body.docDate);
  // 直接收进部门小仓的，申购行在写明细之前锁；几张一起收的在第一张这里一次锁齐
  if (body.docType === 'receipt') await lockDirectLines(tx, opts.direct?.poIds ?? (body.purchaseOrderId ? [body.purchaseOrderId] : []), opts.direct?.warehouseIds ?? (wh ? [wh.id] : []));
  const newId = await insertDocRow(tx, body, prepared, { docNo, clientKey, staffId: actor.id, importId: null, receiptGroup: opts.receiptGroup ?? null });
  await insertLines(tx, newId, prepared.lines, actor.id);
  if (body.docType === 'receipt') await attachReceiptPhotos(tx, newId, body.photoImageIds, actor, ip);
  // 库管手工开的部门领料单（8.2.32 R1）：来源记 manual，不进到货补发的统计
  if (body.docType === 'issue') await tx`INSERT INTO inv_issue_sources (inv_doc_id, source_type) VALUES (${newId}, 'manual')`;
  if (opts.idempotency !== false) {
    await tx`
      INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id)
      VALUES (${clientKey}, 'inv_doc', ${requestHash}, ${newId}, ${actor.id})`;
  }
  await logApproval(tx, 'inv_doc', newId, 'create', actor.id);
  return { id: newId, docNo };
}

/**
 * 几张采购单一起收、逐行选仓（店主 2026-12-12，docs/INBOUND.md 第 7 节，receipt-batch.ts）：在调用方的事务里（已取操作编号的咨询锁、
 * 查过没有建过）按「采购单 × 入库仓库」拆成几张收货单，每张照一张收货单的核对（prepare）建好；提交的再一起生效。
 * 锁顺序同一张收货单（docs/LOCKING.md 第 3 节「两级库存」）：单号 → 这几张的采购单（id 升序）→ 直接进部门的申购行 → 全部物料（id 升序）→ 部门小仓，
 * 锁齐了再逐张生效（每张生效时再锁的都已在手里）。任何一张不过整次回滚：不留单据、不动库存与应付。
 */
async function insertReceiptBatch(
  tx: Tx,
  deps: Deps,
  body: Extract<ParsedDocBody, { docType: 'receipt' }>,
  meta: { clientKey: string; action: 'save' | 'submit'; approveNow: boolean },
  requestHash: string,
  actor: Actor,
  ip?: string,
): Promise<{ id: number; docNo: string }[]> {
  const poIds = receiptPoIds(body);
  if (poIds.length > 0) {
    const found = await tx<{ id: number }[]>`SELECT id FROM purchase_orders WHERE id IN ${tx(poIds)}`;
    if (found.length !== poIds.length) throw unprocessable('PO_NOT_FOUND', '有采购单不存在，请刷新后重新选');
  }
  const poLines = poIds.length ? await tx<BatchPoLine[]>`SELECT id, po_id, material_id FROM purchase_order_lines WHERE po_id IN ${tx(poIds)}` : [];
  const plan = planReceiptBatch({ poIds, header: body.warehouseId, lines: body.lines, poLines: poLines.map((l) => ({ id: Number(l.id), poId: Number(l.poId), materialId: Number(l.materialId) })) });
  // 逐行的问题按页面上的行号一起列出、整次不保存（P03）；拆开以后每张单的 prepare 照旧再核对一遍
  const problems = [...plan.problems, ...(await barcodeProblems(tx, body.lines))].sort((a, b) => a.row - b.row);
  if (problems.length > 0) throw rowProblemsError(problems);
  if (plan.extrasInPo.length > 0) {
    const mats = await loadMaterials(tx, [plan.extrasInPo[0]!]);
    const m = mats.get(plan.extrasInPo[0]!.materialId)!;
    throw unprocessable('PO_LINE_REQUIRED', `第 ${plan.extrasInPo.map((e) => e.row).join('、')} 行：「${m.name}」在关联的采购单里，请在采购单带出的那一行收（按采购单的单价、不超过未到数量）`, {
      materialId: m.id,
      rows: plan.extrasInPo.map((e) => e.row),
    });
  }
  const saved: { id: number; docNo: string }[] = [];
  for (const [i, g] of plan.groups.entries()) {
    const sub = {
      ...body,
      purchaseOrderId: g.purchaseOrderId,
      purchaseOrderIds: [],
      warehouseId: g.warehouseId === CENTRAL_WAREHOUSE_ID ? null : g.warehouseId,
      lines: g.rows.map((r) => ({ ...body.lines[r]!, warehouseId: g.warehouseId })),
    };
    // 操作编号记在第一张上（「结果待确认」按它查回整次），其余几张另取单据自己的编号
    saved.push(
      await insertNewDoc(tx, deps, sub, i === 0 ? meta.clientKey : randomUUID(), requestHash, actor, ip, {
        idempotency: i === 0,
        receiptGroup: meta.clientKey,
        ...(i === 0 ? { direct: { poIds, warehouseIds: plan.groups.map((x) => x.warehouseId) } } : {}),
      }),
    );
  }
  if (meta.action === 'submit') {
    const pos = [...new Set(plan.groups.map((g) => g.purchaseOrderId).filter((po): po is number => po !== null))].sort((a, b) => a - b);
    if (pos.length > 0) await tx`SELECT id FROM purchase_orders WHERE id IN ${tx(pos)} ORDER BY id FOR UPDATE`;
    await lockMaterials(tx, body.lines);
    for (const w of [...new Set(plan.groups.map((g) => g.warehouseId))].sort((a, b) => a - b)) await lockDeptWarehouse(tx, w);
    for (const s of saved) await submitLocked(tx, await lockDoc(tx, s.id), actor, meta.approveNow, deps.config.timezone);
  }
  return saved;
}

/** 单据连同同一次验收一起生成的几张（2026-12-12）：只生成一张的就是它自己 */
async function withGroup(db: Db, doc: InvDoc, timeZone: string): Promise<InvDoc[]> {
  const docs = [doc];
  for (const g of doc.receiptGroup ?? []) docs.push(await getDoc(db, g.id, timeZone));
  return docs.sort((a, b) => a.id - b.id);
}

/**
 * 收货请求里带的价（docs/DEPT_ASSETS.md 第 6 节）：看得到入库价格的人才能填，别人绕过页面带价等于自己定了应付与库存成本，拒绝。
 * 按采购单收的行填的实际价不直接入账，等采购确认。原样重提（操作编号查到原单）在这之前就返回原结果。
 */
function assertReceiptPricesAllowed(body: ParsedDocBody, actor: Actor) {
  if (body.docType === 'receipt') assertCanFillPrices(actor, body.lines);
}

export async function createDoc(deps: Deps, raw: CreateDocInput, actor: Actor, ip?: string): Promise<{ doc: InvDoc; docs: InvDoc[]; replayed: boolean }> {
  const meta = parse(CreateInput, raw);
  const body = normalizeReceipt(parse(DocBody, raw));
  await assertCanOperate(deps.sql, actor, body.docType, await warehouseOfBody(deps.sql, body), urgentOf(body));
  if (meta.approveNow && !can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认这类单据，请提交给负责人');
  const { requestHash, legacy826Hash } = docRequestHashes(body, meta);
  const abandoned = () => conflict('OP_ABANDONED', '这张单已确认作废，没有登记；如仍需办理，请重新填写后提交');
  const op = { key: meta.clientKey, type: 'inv_doc', requestHash, staffId: actor.id, abandoned } as const;
  const match = { mismatch: '该操作编号已用于另一张不同的单据，请刷新页面后重新填写', legacyHash: legacy826Hash };
  const { id, replayed } = await registerOnce(deps.sql, 'inv_docs', op, match, async (tx) => {
    assertReceiptPricesAllowed(body, actor);
    if (body.docType === 'receipt' && isReceiptBatch(body)) {
      const saved = await insertReceiptBatch(tx, deps, body, meta, requestHash, actor, ip);
      for (const d of saved) {
        await writeAudit(tx, {
          staffId: actor.id,
          action: 'inventory_doc',
          targetType: body.docType,
          targetId: d.id,
          detail: { docNo: d.docNo, action: meta.action, receiptGroup: meta.clientKey },
          ip,
        });
      }
      return saved[0]!.id;
    }
    const { id: newId, docNo } = await insertNewDoc(tx, deps, body, meta.clientKey, requestHash, actor, ip);
    if (meta.action === 'submit') {
      await submitLocked(tx, await lockDoc(tx, newId), actor, meta.approveNow, deps.config.timezone, { strict: true, takeReason: takeReasonOf(raw) });
    }
    await writeAudit(tx, { staffId: actor.id, action: 'inventory_doc', targetType: body.docType, targetId: newId, detail: { docNo, action: meta.action }, ip });
    return newId;
  });
  const doc = await getDoc(deps.sql, id, deps.config.timezone);
  return { doc, docs: await withGroup(deps.sql, doc, deps.config.timezone), replayed };
}

export async function updateDoc(deps: Deps, docId: number, raw: DocBodyInput & { action?: 'save' | 'submit'; approveNow?: boolean }, actor: Actor) {
  const body = normalizeReceipt(parse(DocBody, raw));
  // 修改一张收货单只改它自己：不能借修改再拆成几张（几张采购单一起收、逐行选仓只在新建时，2026-12-12）
  if (body.docType === 'receipt' && isReceiptBatch(body)) throw badRequest('修改收货单时不能再加采购单、也不能分到几个仓；要一起收的请新建');
  assertReceiptPricesAllowed(body, actor);
  const meta = parse(CreateInput.omit({ clientKey: true }), raw);
  await withTx(deps.sql, async (tx) => {
    const doc = await lockDoc(tx, docId);
    if (doc.docType !== body.docType) throw badRequest('不能更改单据类型');
    // 原单的仓与改后的仓都要有权限（不能借改单把单据挪到别的部门小仓）
    await assertCanOperate(tx, actor, doc.docType, await warehouseRef(tx, doc.warehouseId), doc.urgent);
    const wh = await warehouseOfBody(tx, body);
    await assertCanOperate(tx, actor, body.docType, wh, urgentOf(body));
    if (doc.status !== 'draft' && doc.status !== 'returned') throw conflict('INVALID_STATE', '只有草稿或退回修改的单据可以编辑');
    if (body.docType === 'receipt') {
      const [cur] = await tx<{ direct: boolean }[]>`SELECT direct FROM inv_docs WHERE id = ${docId}`;
      if (cur!.direct !== body.direct) throw badRequest('库管入库与按采购单收货不能互相改，请撤回后重新登记');
    }
    const existingLines = await tx<{ id: number; materialId: number; bookMilli: number | null; bookMoveId: number | null; priceCents: number | null; poLineId: number | null }[]>`
      SELECT id, material_id, book_milli, book_move_id, price_cents, po_line_id FROM inv_doc_lines WHERE doc_id = ${docId} ORDER BY line_no`;
    // 盘点换了仓：原来记下的账面不能沿用
    const keepBook = (doc.warehouseId ?? CENTRAL_WAREHOUSE_ID) === (wh?.id ?? CENTRAL_WAREHOUSE_ID);
    // 收货单上没有采购单的行原来的单价：这次没带单价的沿用（2026-12-13 起页面不带单价）
    const noPoPrices = existingLines.flatMap((l) =>
      l.poLineId === null ? [{ id: Number(l.id), materialId: Number(l.materialId), priceCents: l.priceCents === null ? null : Number(l.priceCents) }] : [],
    );
    const prepared = await prepare(tx, deps, body, { id: docId, lines: keepBook ? existingLines : [], noPoPrices }, wh, actor);
    // 与新开一样：直接收进部门小仓的，申购行在写明细之前锁
    if (body.docType === 'receipt') await lockDirectLines(tx, body.purchaseOrderId ? [body.purchaseOrderId] : [], wh ? [wh.id] : []);
    await tx`
      UPDATE inv_docs SET doc_date = ${body.docDate}, supplier_id = ${prepared.supplierId}, purchase_order_id = ${prepared.purchaseOrderId},
             department_id = ${prepared.departmentId}, handler = ${prepared.handler}, source_doc_id = ${prepared.sourceDocId},
             note = ${body.note}, amount_cents = ${prepared.amountCents}, no_po = ${prepared.noPo}, price_basis = ${prepared.priceBasis},
             warehouse_id = ${prepared.warehouseId}, urgent = ${prepared.urgent}, urgent_cap_cents = ${prepared.urgentCapCents},
             co_acceptor_id = ${prepared.coAcceptorId}, use_purpose = ${prepared.usePurpose}, use_handler_id = ${prepared.useHandlerId},
             direct = ${prepared.direct}, arrived_on = ${body.docType === 'receipt' ? body.arrivedOn : null},
             count_locations = ${countLocationsOf(body)}::text[], updated_at = now()
      WHERE id = ${docId}`;
    await insertLines(tx, docId, prepared.lines, actor.id);
    if (body.docType === 'receipt') await attachReceiptPhotos(tx, docId, body.photoImageIds, actor);
    if (meta.action === 'submit') await submitLocked(tx, await lockDoc(tx, docId), actor, meta.approveNow, deps.config.timezone, { strict: true, takeReason: takeReasonOf(raw) });
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

export async function submitDoc(deps: Deps, docId: number, actor: Actor, approveNow = false, takeReason?: string) {
  await withTx(deps.sql, async (tx) => {
    const doc = await lockDoc(tx, docId);
    await assertCanOperate(tx, actor, doc.docType, await warehouseRef(tx, doc.warehouseId), doc.urgent);
    await submitLocked(tx, doc, actor, approveNow, deps.config.timezone, { strict: true, takeReason });
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 同意（v0.7.30 起报损、退供应商、初始库存、盘点走审批中心）：同意的是当前这一级，最后一级同意后照旧生效 */
export async function approveDoc(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { countReasons, comment, ...fence } = parse(ApproveDocInput, raw ?? {});
  await withTx(deps.sql, async (tx) => {
    const doc = await lockDoc(tx, docId);
    if (doc.status === 'confirmed' || doc.status === 'awaiting_supplier') return; // 幂等
    if (doc.status !== 'submitted') throw conflict('INVALID_STATE', '只有待确认的单据可以确认');
    if (doc.urgent && doc.createdBy === actor.id && actor.role !== 'owner') throw forbidden('登记急采的人不能审自己的急采');
    if (doc.urgent) {
      // 急采（8.0.1，CG05）：这里是审批中心按金额分级的审批；批了以后还要仓库到部门验收（verifyUrgent）才进小仓
      if (doc.urgentApprovedAt) return; // 已经批过、等验收（幂等）
      const step = await approveCurrent(tx, 'inv_doc', docId, { actor, timeZone: deps.config.timezone }, { ...fence, comment });
      if (step !== 'final') return;
      await tx`UPDATE inv_docs SET urgent_approved_at = now(), updated_at = now() WHERE id = ${docId}`;
      await logApproval(tx, 'inv_doc', docId, 'approve', actor.id, comment || '急采审批通过，等仓库到部门验收');
      return;
    }
    if (inApprovalCenter(doc)) {
      const step = await approveCurrent(tx, 'inv_doc', docId, { actor, timeZone: deps.config.timezone }, { ...fence, comment });
      if (step !== 'final') return;
    }
    await afterApproval(tx, doc, actor, { countReasons });
    await logApproval(tx, 'inv_doc', docId, 'approve', actor.id, comment);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 负责人退回修改：说明原因，提交人改后可再提交 */
export async function returnDoc(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { reason, ...fence } = parse(ReturnInput, raw);
  await deps.sql.begin(async (tx) => {
    const doc = await lockDoc(tx, docId);
    if (doc.status === 'returned') return;
    if (doc.status !== 'submitted') throw conflict('INVALID_STATE', '只有待确认的单据可以退回');
    // 急采（8.0.1）：还在审批中的按审批中心退回；批了、等验收的由负责人退回，改了再提交要重新审批
    if (inApprovalCenter(doc) || (doc.urgent && !doc.urgentApprovedAt)) {
      await returnCurrent(tx, 'inv_doc', docId, { actor, timeZone: deps.config.timezone }, { ...fence, reason });
    }
    await tx`UPDATE inv_docs SET status = 'returned', returned_reason = ${reason}, urgent_approved_at = NULL, updated_at = now() WHERE id = ${docId}`;
    await logApproval(tx, 'inv_doc', docId, 'return', actor.id, reason);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 撤回（作废未生效的单据）：经办人或负责人 */
export async function cancelDoc(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { reason } = parse(ReasonInput, raw);
  await deps.sql.begin(async (tx) => {
    const doc = await lockDoc(tx, docId);
    if (doc.status === 'cancelled') return;
    if (!['draft', 'submitted', 'returned', 'awaiting_supplier'].includes(doc.status)) throw conflict('INVALID_STATE', '已生效的单据不能撤回，只能冲销');
    // 等供应商确认的退货：登记的人、负责人、能登记供应商答复的采购都可以撤回
    const mayCancelOthers = can(actor, 'inventory.approve') || (doc.status === 'awaiting_supplier' && can(actor, 'supplierReturn.answer'));
    if (!mayCancelOthers && doc.createdBy !== actor.id) throw forbidden('只能撤回自己创建的单据');
    await tx`UPDATE inv_docs SET status = 'cancelled', returned_reason = ${reason}, updated_at = now() WHERE id = ${docId}`;
    await closeApproval(tx, 'inv_doc', docId, actor);
    await logApproval(tx, 'inv_doc', docId, 'cancel', actor.id, reason);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/**
 * 登记供应商对退货的答复（#20，v0.7.12）：同意 → 按同意的日期出库、扣款（单据生效）；不同意 → 撤回，库存不动。
 * 采购与供应商沟通（「登记供应商对退货的答复」，默认采购经办与店主）。
 */
export async function answerReturn(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const input = parse(AnswerInput, raw);
  await withTx(deps.sql, async (tx) => {
    const doc = await lockDoc(tx, docId);
    if (doc.docType !== 'supplier_return') throw badRequest('只有退供应商单要登记供应商的答复');
    if (input.agreed && doc.status === 'confirmed') return; // 幂等
    if (!input.agreed && doc.status === 'cancelled') return;
    if (doc.status !== 'awaiting_supplier') throw conflict('INVALID_STATE', '这张退货单不在「待供应商确认」，不能登记供应商的答复');
    if (input.agreed) {
      assertNotFuture(input.date, deps.config.timezone);
      if (input.date < doc.docDate) throw badRequest('供应商同意的日期不能早于退货单的日期');
      await tx`
        UPDATE inv_docs SET supplier_answer_by = ${actor.id}, supplier_answer_at = now(), supplier_answer_date = ${input.date},
               supplier_answer_note = ${input.note}, updated_at = now()
        WHERE id = ${docId}`;
      // 出库与扣款记在供应商同意的那天
      await confirmDoc(tx, { ...doc, docDate: input.date }, actor);
      await logApproval(tx, 'inv_doc', docId, 'supplier_agree', actor.id, input.note);
    } else {
      await tx`
        UPDATE inv_docs SET supplier_answer_by = ${actor.id}, supplier_answer_at = now(), supplier_answer_note = ${input.note},
               status = 'cancelled', returned_reason = ${`供应商不同意：${input.note}`}, updated_at = now()
        WHERE id = ${docId}`;
      await logApproval(tx, 'inv_doc', docId, 'supplier_reject', actor.id, input.note);
    }
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

async function voidDocLocked(tx: Tx, doc: Awaited<ReturnType<typeof lockDoc>>, reason: string, actor: Actor, timeZone: string) {
  const docId = doc.id;
  if (doc.status === 'voided') return;
  // #21：当月发生的当月冲销完，跨月不能冲销；退供应商按供应商同意（生效）的日期算（v0.7.12）
  const voidBy = doc.docType === 'supplier_return' && doc.supplierAnswerDate ? doc.supplierAnswerDate : doc.docDate;
  await assertSameMonth(tx, (await oldStockEnteredOn(tx, docId, timeZone)) ?? voidBy, timeZone);
  // 退供应商、入库差价单：锁住原收货单再核对，与采购确认入库价格、退货出库串行
  if (doc.docType === 'supplier_return' || doc.docType === 'receipt') await tx`SELECT id FROM inv_docs WHERE id = ${doc.sourceDocId} FOR UPDATE`;
  // 锁顺序：单据 → 原收货单 → 采购单 → 物料；锁住采购单再查报销，与「按采购单报销」（采购单 → 报销单）串行
  if (doc.purchaseOrderId) await tx`SELECT id FROM purchase_orders WHERE id = ${doc.purchaseOrderId} FOR UPDATE`;
  const check = await voidability(tx, await getDoc(tx, docId), timeZone);
  if (!check.ok) throw conflict('NOT_VOIDABLE', check.reason ?? '这张单据不能冲销');
  const moves = await tx<{ materialId: number; docLineId: number; qtyDeltaMilli: number; warehouseId: number; moveType: string; costCents: number | null }[]>`
    SELECT material_id, doc_line_id, qty_delta_milli, warehouse_id, move_type, cost_cents FROM stock_moves WHERE doc_id = ${docId} AND move_type <> 'void' ORDER BY id DESC`;
  const mats = await lockMaterials(tx, moves);
  const wh = await warehouseRef(tx, doc.warehouseId);
  // 部门停用后它的小仓已清空，不能再冲回去
  for (const w of [...new Set(moves.map((m) => m.warehouseId))].sort((a, b) => a - b)) await lockDeptWarehouse(tx, w);
  // 冲销流水记在冲销当天，原单日期不变；按日期汇总时原单与冲销分别出现在各自日期；各仓按原流水反向记。
  // 从最后一条往前冲（台面日耗品的领料：先冲部门小仓的自动耗用，再冲领料，部门小仓的结存不会先变负，v0.7.13）
  const voidDate = todayIn(timeZone);
  for (const mv of moves) {
    await applyMove(tx, mats.get(mv.materialId)!, -mv.qtyDeltaMilli, {
      moveType: 'void',
      docId,
      lineId: mv.docLineId,
      docDate: voidDate,
      operatorId: actor.id,
      warehouseId: mv.warehouseId,
      warehouseName: mv.warehouseId === CENTRAL_WAREHOUSE_ID ? '总仓' : wh?.name,
      // 成本（8.0.20）：带金额进出的（收货、退供应商）按原流水的金额冲回、重算平均成本；其余按现在的平均成本记
      valueCents: (mv.moveType === 'receipt' || mv.moveType === 'supplier_return') && mv.costCents !== null ? Math.abs(Number(mv.costCents)) : null,
    });
  }
  // 台面日耗品（v0.7.13）：冲销不能让部门小仓留下结存——物料可能是这张单之后才改成台面日耗品的
  // （例如部门先耗用、清零后改成台面日耗品，再冲销那张耗用单）
  const counterTouched = [...new Set(moves.filter((mv) => mv.warehouseId !== CENTRAL_WAREHOUSE_ID && mats.get(mv.materialId)!.counterUse).map((mv) => `${mv.warehouseId}:${mv.materialId}`))];
  for (const key of counterTouched) {
    const [warehouseId, materialId] = key.split(':').map(Number) as [number, number];
    const [left] = await tx<{ stockMilli: number }[]>`
      SELECT stock_milli FROM warehouse_stock WHERE warehouse_id = ${warehouseId} AND material_id = ${materialId}`;
    if ((left?.stockMilli ?? 0) > 0) {
      const m = mats.get(materialId)!;
      throw conflict(
        'COUNTER_USE_NOT_ALLOWED',
        `「${m.name}」现在是台面日耗品，冲销这张单会让${wh?.id === warehouseId ? wh.name : '部门小仓'}留下结存；确实要冲销，请先在物料档案里取消「台面日耗品」，冲销后把结存登记耗用或退回总仓，再改回来`,
      );
    }
  }
  const ap = await tx<{ supplierId: number; amountDeltaCents: number }[]>`
    SELECT supplier_id, amount_delta_cents FROM ap_entries WHERE inv_doc_id = ${docId} AND entry_type <> 'void'`;
  for (const e of ap) {
    await tx`
      INSERT INTO ap_entries (supplier_id, entry_type, amount_delta_cents, inv_doc_id, entry_date, operator_id)
      VALUES (${e.supplierId}, 'void', ${-e.amountDeltaCents}, ${docId}, ${voidDate}, ${actor.id})`;
  }
  await tx`UPDATE inv_docs SET status = 'voided', voided_by = ${actor.id}, voided_at = now(), void_reason = ${reason}, updated_at = now() WHERE id = ${docId}`;
  await logApproval(tx, 'inv_doc', docId, 'void', actor.id, reason);
  await afterDocVoided(tx, docId, actor);
  if (doc.docType === 'opening') await retireVoided(tx, docId);
  // 冲销领料单、直接送到部门的收货单：那几行申购又差着了，照原来的排队号重新留（docs/DEPT_ASSETS.md 第 7 节）
  const issuedLines = await tx<{ id: number }[]>`SELECT request_line_id AS id FROM request_line_issues WHERE inv_doc_id = ${docId}`;
  await settleHolds(
    tx,
    moves.filter((mv) => mv.warehouseId === CENTRAL_WAREHOUSE_ID || issuedLines.length > 0).map((mv) => mv.materialId),
    { cause: 'stock', actorId: actor.id, touched: issuedLines.map((l) => Number(l.id)) },
  );
}

// 旧版已提交的自动冲销。原因可手填，必须同时核对经办人。查询中的 d 为原耗用单。
export const legacyWasteReversal = (db: Db) => db`
  d.status = 'voided' AND d.void_reason = '厨房损耗撤销：这张耗用单整张冲回，没撤销的下一轮重新扣'
  AND EXISTS (SELECT 1 FROM staff s WHERE s.id = d.voided_by AND s.username = ${SYSTEM_STOCK_USERNAME} AND s.system)`;

/**
 * 自动损耗的原单冲销、剩余耗用入账与事件归属由同一事务提交。
 * 先建替代单取得单号，再按原单的物料锁顺序冲销，普通耗用不会看到中间结存。
 * 续办旧版已提交的自动冲销时，在锁内验证原批次与经办人，跳过已记账的反向流水。
 */
export async function replaceWasteUsageDoc(tx: Tx, deps: Deps, source: { docId: number; recoveredBatchId: number | null }, replacement: CreateDocInput | null, actor: Actor): Promise<number | null> {
  const { docId, recoveredBatchId } = source;
  const original = await lockDoc(tx, docId);
  if (original.docType !== 'direct_use' || original.status !== (recoveredBatchId === null ? 'confirmed' : 'voided')) {
    throw conflict('INVALID_STATE', '原自动耗用单已变动，请重新核对扣料批次');
  }
  if (recoveredBatchId !== null) {
    const [prior] = await tx`
      SELECT 1 FROM inv_docs d JOIN stock_usage_batches b ON b.inv_doc_id = d.id
      WHERE d.id = ${docId} AND d.voided_by = ${actor.id} AND ${legacyWasteReversal(tx)}
        AND b.id = ${recoveredBatchId} AND b.kind = 'waste' AND b.status = 'done' FOR UPDATE OF b`;
    if (!prior) throw conflict('INVALID_STATE', '原批次不符合旧版自动冲销恢复条件');
  }
  let saved: Awaited<ReturnType<typeof insertNewDoc>> | null = null;
  if (replacement) {
    const body = parse(DocBody, replacement);
    const meta = parse(CreateInput, replacement);
    if (body.docType !== 'direct_use' || (original.warehouseId ?? CENTRAL_WAREHOUSE_ID) !== body.warehouseId) {
      throw badRequest('替代耗用单必须使用原仓');
    }
    assertUniqueMaterials(body.lines, '替代耗用单');
    const originalLines = await tx<{ materialId: number; qtyMilli: number }[]>`
      SELECT material_id, sum(qty_milli)::bigint AS qty_milli FROM inv_doc_lines WHERE doc_id = ${docId} GROUP BY material_id`;
    const originalQty = new Map(originalLines.map((line) => [Number(line.materialId), Number(line.qtyMilli)]));
    if (body.lines.some((line) => line.qtyMilli > (originalQty.get(line.materialId) ?? 0))) {
      throw conflict('INVALID_STATE', '替代耗用的物料及数量必须在原单范围之内');
    }
    await lockOpKey(tx, meta.clientKey);
    saved = await insertNewDoc(tx, deps, body, meta.clientKey, docRequestHashes(body, meta).requestHash, actor);
  }
  if (recoveredBatchId === null) await voidDocLocked(tx, original, '厨房损耗撤销：原耗用单已冲销，剩余耗用同期入账', actor, deps.config.timezone);
  if (saved) {
    await submitLocked(tx, await lockDoc(tx, saved.id), actor, false, deps.config.timezone);
    if ((await lockDoc(tx, saved.id)).status !== 'confirmed') throw conflict('INVALID_STATE', '替代耗用单未生效');
    await writeAudit(tx, { staffId: actor.id, action: 'inventory_doc', targetType: 'direct_use', targetId: saved.id, detail: { docNo: saved.docNo, action: 'submit', replacesDocId: docId } });
  }
  return saved?.id ?? null;
}

/** 冲销已生效的单据：按原流水反向记账，原单保留并标记已冲销 */
export async function voidDoc(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { reason } = parse(ReasonInput, raw);
  await withTx(deps.sql, async (tx) => {
    const doc = await lockDoc(tx, docId);
    await voidDocLocked(tx, doc, reason, actor, deps.config.timezone);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 盘点：对「账面已变动」的行，按最新账面重新记下账面数（实盘数保留，需员工再次核对） */
export async function refreshCountBook(deps: Deps, docId: number, actor: Actor) {
  await deps.sql.begin(async (tx) => {
    const doc = await lockDoc(tx, docId);
    await assertCanOperate(tx, actor, doc.docType, await warehouseRef(tx, doc.warehouseId), doc.urgent);
    if (doc.docType !== 'count') throw badRequest('只有盘点单需要核对账面');
    if (doc.status !== 'draft' && doc.status !== 'returned') throw conflict('INVALID_STATE', '待确认的盘点单请由负责人退回后再重新核对');
    const whId = doc.warehouseId ?? CENTRAL_WAREHOUSE_ID;
    if (whId === CENTRAL_WAREHOUSE_ID) {
      await tx`
        UPDATE inv_doc_lines l SET book_milli = m.stock_milli, book_move_id = m.last_move_id,
               qty_milli = l.counted_milli - m.stock_milli
        FROM materials m
        WHERE l.doc_id = ${docId} AND m.id = l.material_id AND l.book_move_id IS DISTINCT FROM m.last_move_id`;
    } else {
      // 部门小仓的账面在 warehouse_stock（没有记录的算 0）
      await tx`
        UPDATE inv_doc_lines l SET book_milli = coalesce(ws.stock_milli, 0), book_move_id = ws.last_move_id,
               qty_milli = l.counted_milli - coalesce(ws.stock_milli, 0)
        FROM inv_doc_lines l2 LEFT JOIN warehouse_stock ws ON ws.warehouse_id = ${whId} AND ws.material_id = l2.material_id
        WHERE l.id = l2.id AND l.doc_id = ${docId} AND l.book_move_id IS DISTINCT FROM ws.last_move_id`;
    }
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/**
 * 部门签收领料（#17 第二次验收、确认签字）：本部门的部门申购（或店主）在自己的待办里签收；有差异写明，
 * 仓库据此做退回或盘点。领料单仓库登记即生效，签收只是记下部门确认，只能签一次。
 */
export async function signIssue(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { note: signNote } = parse(z.object({ note: z.string().trim().max(200).default('') }), raw ?? {});
  await withTx(deps.sql, async (tx) => {
    const doc = await lockDoc(tx, docId);
    if (doc.docType !== 'issue') throw badRequest('只有领料单需要部门签收');
    const [cur] = await tx<{ signedAt: string | null }[]>`SELECT dept_signed_at AS signed_at FROM inv_docs WHERE id = ${docId}`;
    if (cur?.signedAt) return; // 幂等
    if (doc.status !== 'confirmed') throw conflict('INVALID_STATE', '领料单还没生效或已冲销，不能签收');
    if (doc.warehouseId === null) throw conflict('INVALID_STATE', '迁移前的领料没有进部门小仓，不用签收');
    if (await oldStockEnteredOn(tx, docId, deps.config.timezone)) throw conflict('INVALID_STATE', '旧货出库是补录以前领走的，不用签收');
    if (!(await canOperateDept(tx, actor, doc.departmentId, doc.warehouseId))) throw forbidden('只有领料部门的部门申购可以签收');
    await tx`
      UPDATE inv_docs SET dept_signed_by = ${actor.id}, dept_signed_at = now(), dept_sign_note = ${signNote}, updated_at = now()
      WHERE id = ${docId}`;
    await logApproval(tx, 'inv_doc', docId, 'sign', actor.id, signNote);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 急采：仓库到部门验收、确认后才生效（#19）；物资经办或负责人确认，不能是登记的人 */
export async function verifyUrgent(deps: Deps, docId: number, actor: Actor) {
  await withTx(deps.sql, async (tx) => {
    const doc = await lockDoc(tx, docId);
    if (doc.docType !== 'receipt' || !doc.urgent) throw badRequest('只有急采需要仓库验收');
    if (doc.status === 'confirmed') return; // 幂等
    if (doc.status !== 'submitted') throw conflict('INVALID_STATE', '只有待验收的急采可以确认');
    if (!doc.urgentApprovedAt) throw conflict('URGENT_NOT_APPROVED', '这张急采还在审批中（按金额分级审批），批了以后才能验收');
    if (!can(actor, 'inventory.operate') && !can(actor, 'inventory.approve')) throw forbidden('急采要由仓库（物资经办）到部门验收后确认');
    if (doc.createdBy === actor.id && actor.role !== 'owner') throw forbidden('急采要由另一个人（仓库）验收，不能自己确认');
    await confirmDoc(tx, doc, actor);
    await logApproval(tx, 'inv_doc', docId, 'approve', actor.id, '仓库到部门验收');
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 部门常用领用：近 60 天按次数排序，带上次领用数量，供领用单一键填入 */
export async function usualIssues(db: Db, departmentId: number) {
  return db<{ materialId: number; times: number; lastQtyMilli: number }[]>`
    SELECT l.material_id, count(*) AS times,
           (array_agg(l.qty_milli ORDER BY d.doc_date DESC, d.id DESC))[1] AS last_qty_milli
    FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id JOIN materials m ON m.id = l.material_id
    WHERE d.doc_type = 'issue' AND d.status = 'confirmed' AND d.department_id = ${departmentId}
      AND d.doc_date >= ${todayIn(storeTimeZone())}::date - 60 AND m.active AND m.tracked
    GROUP BY l.material_id ORDER BY count(*) DESC, max(d.id) DESC LIMIT 16`;
}

export async function findDocByKey(db: Db, key: string): Promise<InvDoc | null> {
  const [row] = await db<{ id: number }[]>`SELECT id FROM inv_docs WHERE client_key = ${key}`;
  return row ? getDoc(db, row.id) : null;
}

/** 按操作编号查回（「结果待确认」）：连同同一次验收一起生成的几张（2026-12-12） */
export async function findDocsByKey(db: Db, key: string, timeZone: string): Promise<{ doc: InvDoc; docs: InvDoc[] } | null> {
  const doc = await findDocByKey(db, key);
  return doc ? { doc, docs: await withGroup(db, doc, timeZone) } : null;
}

// ───────────────────────── 路由 ─────────────────────────

const ListQuery = z.object({
  type: z.enum(Object.keys(INV_DOC_META) as [InvDocType, ...InvDocType[]]).optional(),
  status: z.string().max(32).optional(),
  from: docDateSchema.optional(),
  to: docDateSchema.optional(),
  materialId: z.coerce.number().int().positive().optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  warehouseId: z.coerce.number().int().positive().optional(),
  unsigned: z.enum(['1']).optional(),
  urgent: z.enum(['1', '0']).optional(),
  q: z.string().trim().max(32).optional(),
});

export function registerDocRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const docId = (req: FastifyRequest) => parse(idParam, req.params).id;
  const typeOf = async (id: number) => {
    const [row] = await sql<{ docType: InvDocType; createdBy: number; warehouseId: number | null; urgent: boolean }[]>`
      SELECT doc_type, created_by, warehouse_id, urgent FROM inv_docs WHERE id = ${id}`;
    if (!row) throw notFound('单据不存在');
    return row;
  };

  // 单价保密（8.3.14 FR-08）：单据接口回的单价、金额按权限藏，管入库价格的看得到收货单上的（price-guard.ts）
  app.get('/api/inventory/docs', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const q = parse(ListQuery, req.query);
    return listDocs(sql, { ...q, unsigned: q.unsigned === '1', urgent: q.urgent === undefined ? undefined : q.urgent === '1' });
  });
  app.get('/api/inventory/docs/by-key/:key', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const { key } = parse(z.object({ key: z.uuid() }), req.params);
    const found = await findDocsByKey(sql, key, deps.config.timezone);
    return found ? { found: true, ...found } : { found: false };
  });
  app.get('/api/inventory/docs/:id', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const id = docId(req);
    const doc = await withPriceDiffs(sql, req.actor, await getDoc(sql, id, deps.config.timezone));
    // 8.1.10：急采要补合同、还没补上时写着期限（CK19）
    return doc.urgent ? { ...doc, contractDue: await receiptContractDue(sql, id, deps.config.timezone) } : doc;
  });
  app.get('/api/inventory/departments/:id/usual', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => usualIssues(sql, parse(idParam, req.params).id));

  app.post('/api/inventory/docs', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req, reply) =>
    replyOnce(reply, await createDoc(deps, req.body as CreateDocInput, req.actor, req.ip)),
  );
  app.put('/api/inventory/docs/:id', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => updateDoc(deps, docId(req), req.body as DocBodyInput, req.actor));
  app.post('/api/inventory/docs/:id/submit', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const { approveNow } = parse(z.object({ approveNow: z.boolean().default(false) }), req.body ?? {});
    return submitDoc(deps, docId(req), req.actor, approveNow, takeReasonOf(req.body));
  });
  app.post('/api/inventory/docs/:id/approve', { preSerialization: priceGuard, preHandler: guard('inventory.approve') }, async (req) => approveDoc(deps, docId(req), req.body, req.actor));
  app.post('/api/inventory/docs/:id/return', { preSerialization: priceGuard, preHandler: guard('inventory.approve') }, async (req) => returnDoc(deps, docId(req), req.body, req.actor));
  app.post('/api/inventory/docs/:id/cancel', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const id = docId(req);
    const row = await typeOf(id);
    await assertCanOperate(sql, req.actor, row.docType, await warehouseRef(sql, row.warehouseId), row.urgent);
    return cancelDoc(deps, id, req.body, req.actor);
  });
  // #21：库存冲销由仓库或财务成本岗操作，只限当月（v0.7.11）
  app.post('/api/inventory/docs/:id/supplier-answer', { preSerialization: priceGuard, preHandler: guard('supplierReturn.answer') }, async (req) => answerReturn(deps, docId(req), req.body, req.actor));
  app.post('/api/inventory/docs/:id/void', { preSerialization: priceGuard, preHandler: guard('inventory.void') }, async (req) => voidDoc(deps, docId(req), req.body, req.actor));
  // 急采：仓库到部门验收后确认（#19）
  app.post('/api/inventory/docs/:id/verify-urgent', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => verifyUrgent(deps, docId(req), req.actor));
  app.post('/api/inventory/docs/:id/refresh-book', { preSerialization: priceGuard, preHandler: guard('inventory.operate') }, async (req) => refreshCountBook(deps, docId(req), req.actor));
}

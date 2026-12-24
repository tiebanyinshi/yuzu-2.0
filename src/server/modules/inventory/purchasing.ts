// 采购单：表达「准备买什么」。确认后才能按单收货；关键内容变化走改版（保留旧版本并重新确认）。
//
// 状态：草稿 → 待确认 →（负责人）已确认 → 已关闭；待确认可退回修改；未确认前可撤回。
// 已确认的采购单改供应商、数量或价格时，先存一份旧版本，再回到待确认。
// 先收货后补单：补单采购单确认后只关联原收货单，不再入库、不再形成应付。

import { requestLineHeldSql } from './holds';
import { PO_PAGE_SIZE, PO_SORTS, type PoSort, type SortDir } from '@shared/purchase-sort';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { can } from '@shared/permissions';
import { MAX_LINE_IMAGES } from '@shared/requests';
import {
  PURCHASE_METHODS,
  SELF_PAY_METHODS,
  SELF_REASONS,
  partyLabel,
  type PoCloseKind,
  type PoLine,
  type PoRevision,
  type PoStatus,
  type PoSummary,
  type PurchaseMethod,
  type PurchaseOrder,
  type ReceivingState,
  type SelfPayMethod,
  type SelfReason,
} from '@shared/purchasing';
import type { PoReimbursement } from '@shared/expenses';
import { fitsDecimals, formatQty, lineAmountCents, priceChangePercent, toBaseQty, toPurchaseQty } from '@shared/quantity';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { idParam, parse } from '../../lib/validate';
import {
  assertNotFuture,
  docDateSchema,
  loadInventorySettings,
  logApproval,
  nextDocNo,
  overThreshold,
  poSettlement,
  priceBaseline,
  requestLineIssuedSql,
  requestLineStopLiveSql,
  setTxTimeouts,
  sourcingHolds,
  todayIn,
  weighedCapMilli,
} from './common';
import { hashRequest } from '../../lib/idempotency';
import { assertSupplierAdmitted } from './admission';
import { ChannelKey, ChannelNote, loadPurchaseRules, resolveChannel, type ChannelColumns } from './purchase-rules';
import { formatAmount } from '@shared/money';
import { approvalBrief, approveCurrent, closeApproval, returnCurrent, submitForApproval } from '../approvals/engine';
import { assertContractForPo, poContract } from '../contracts/ledger';
import { poContractDue } from './contract-due';
import { poLineBreakdowns } from './po-breakdown';
import { reissueByLines } from '../request-reissue';
import { registerPoRejectRoutes } from './po-reject';
import { poPriceGuard, priceGuard } from './price-guard';

// ───────────────────────── 输入 ─────────────────────────

const id = z.number().int().positive();

const LineInput = z.object({
  /** 已有明细行（修改 / 改版时） */
  id: id.nullable().default(null),
  materialId: id,
  purchaseQtyMilli: z.number('请填写数量').int().positive('数量必须大于 0').max(1_000_000_000_000),
  priceCents: z.number('请填写单价').int().nonnegative('单价不能为负数').max(100_000_000),
  note: z.string().trim().max(100).default(''),
  /** 规格（v0.7.8）：默认带物料档案的规格或需求单的详情 */
  spec: z.string().trim().max(80, '规格最多 80 个字').optional(),
  /** 图片（v0.7.8）：先上传拿到编号，每行最多 9 张。修改已有的行时不传规格、图片就保持原样 */
  imageIds: z.array(id).max(MAX_LINE_IMAGES, `每一行最多 ${MAX_LINE_IMAGES} 张图片`).optional(),
  /** 来自哪几行需求（v0.7.8，转采购单时带上；同一物料的几行需求可以合并成一行）。修改已有的行时不传就保持原样 */
  requestLineIds: z.array(id).max(50, '一行最多合并 50 行需求').optional(),
});

/** 自购信息（8.2.13，《采购模块需求补充》R3 / 5.4） */
const SelfInput = z.object({
  reason: z.enum(SELF_REASONS, '请选择自购原因'),
  reasonNote: z.string().trim().max(200, '说明最多 200 个字').default(''),
  channel: z.string().trim().min(1, '请填写购买渠道 / 商家名称').max(100, '购买渠道最多 100 个字'),
  handlerId: id,
  payMethod: z.enum(SELF_PAY_METHODS, '请选择付款方式'),
  boughtOn: docDateSchema.nullable().default(null),
  receiptImageIds: z.array(id).min(1, '请上传发票或收据照片（至少一张）').max(9, '票据最多 9 张'),
});

const PoBody = z.object({
  /** 8.2.13：supplier 供应商采购（原来的做法，默认）；self 自购（不选供应商，填自购信息） */
  purchaseMethod: z.enum(PURCHASE_METHODS).default('supplier'),
  supplierId: id.nullable().default(null),
  self: SelfInput.nullable().default(null),
  orderDate: docDateSchema,
  expectedDate: docDateSchema.nullable().default(null),
  note: z.string().trim().max(200).default(''),
  /** 采购途径与途径说明（v0.7.29，E1）：新建不传按供应商的默认、再按采购规则的第一项；修改不传保持原样 */
  channel: ChannelKey.optional(),
  channelNote: ChannelNote.optional(),
  /** 挂的合同（v0.7.31，C9）：新建不传 = 不挂；修改不传保持原样、传 null 取消 */
  contractId: id.nullable().optional(),
  /** 单价超过合同价、数量超过合同剩余量时的原因（提交时核对）；修改不传保持原样 */
  contractNote: z.string().trim().max(200, '原因最多 200 个字').optional(),
  lines: z.array(LineInput).min(1, '请至少添加一项物料').max(100, '采购单最多 100 行'),
});
type PoBodyInput = z.input<typeof PoBody>;
type PoBodyParsed = z.infer<typeof PoBody>;

/**
 * 采购方式的核对（8.2.13）：供应商采购要选供应商（与原来一样）；自购不选供应商、不挂合同，自购信息要齐（选「其他」要写说明），
 * 经办人要在职；票据照片要是采购单能用的图片
 */
async function checkMethod(db: Db, body: PoBodyParsed): Promise<{ supplierId: number | null; self: z.infer<typeof SelfInput> | null }> {
  if (body.purchaseMethod === 'supplier') {
    if (!body.supplierId) throw unprocessable('SUPPLIER_REQUIRED', '请选择供应商（没有供应商的可以选「自购」）');
    return { supplierId: body.supplierId, self: null };
  }
  const self = body.self;
  if (body.supplierId) throw unprocessable('SELF_NO_SUPPLIER', '自购不选供应商；有供应商的请选「供应商采购」');
  if (!self) throw unprocessable('SELF_INFO_REQUIRED', '自购请填写自购原因、购买渠道、经办人、付款方式，并上传票据');
  if (self.reason === 'other' && !self.reasonNote) throw unprocessable('SELF_REASON_NOTE_REQUIRED', '自购原因选「其他」时请写说明');
  if (body.contractId) throw unprocessable('SELF_NO_CONTRACT', '自购没有供应商，不能挂采购合同');
  const [h] = await db<{ active: boolean }[]>`SELECT active FROM staff WHERE id = ${self.handlerId}`;
  if (!h?.active) throw unprocessable('SELF_HANDLER_INVALID', '自购的经办人不存在或已停用');
  const ids = [...new Set(self.receiptImageIds)];
  const found = await db<{ id: number }[]>`SELECT id FROM erp_images WHERE id IN ${db(ids)} AND scope = 'general'`;
  if (found.length !== ids.length) throw unprocessable('IMAGE_NOT_FOUND', '有票据照片没有上传成功，请重新上传');
  return { supplierId: null, self };
}

async function writeSelfReceipts(tx: Tx, poId: number, self: z.infer<typeof SelfInput> | null) {
  await tx`DELETE FROM purchase_order_self_receipts WHERE po_id = ${poId}`;
  if (!self) return;
  for (const [i, imageId] of [...new Set(self.receiptImageIds)].entries()) {
    await tx`INSERT INTO purchase_order_self_receipts (po_id, sort_no, image_id) VALUES (${poId}, ${i + 1}, ${imageId})`;
  }
}

const Meta = z.object({
  action: z.enum(['save', 'submit']).default('submit'),
  approveNow: z.boolean().default(false),
});
const CreateInput = Meta.extend({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });
const ReasonInput = z.object({ reason: z.string().trim().min(2, '请填写原因（至少 2 个字）').max(200) });
/** 审批（v0.7.30）：页面看到的审批单与级别（审批单已经变了、走到别的级别时拒绝），同意时的意见 */
export const ApprovalFence = z.object({
  requestId: id.optional(),
  level: z.number().int().min(1).max(3).optional(),
  comment: z.string().trim().max(200, '意见最多 200 个字').default(''),
  /** 审批中心的批量同意（记在审批记录上） */
  batch: z.boolean().optional(),
});
const ReturnInput = ReasonInput.extend(ApprovalFence.omit({ comment: true }).shape);

// ───────────────────────── 读取 ─────────────────────────

function receivingOf(lines: { baseQtyMilli: number; stoppedMilli: number; receivedMilli: number }[]): ReceivingState {
  const received = lines.reduce((s, l) => s + l.receivedMilli, 0);
  if (received === 0) return 'none';
  return lines.every((l) => l.receivedMilli >= l.baseQtyMilli - l.stoppedMilli) ? 'full' : 'partial';
}

/**
 * 一张采购单的已收、退货抵扣、退货余额、已付（分）。采购单详情与采购流程图（8.0.17）共用，两处的数一样。
 */
export async function poMoney(db: Db, poId: number): Promise<{ receivedCents: number; returnCreditCents: number; returnBalanceCents: number; paidCents: number; unpaidCents: number }> {
  // 与应付未结清、供应商往来同一口径（v0.7.12）：退货只扣抵了本单收货的部分（return_applied_cents，现付的整笔），
  // 已付含付款核销与核销（预付款、退货余额）到本单收货的；没抵到的退货余额在供应商的可抵扣里，单列，不再从本单扣
  const [money] = await db<{ receivedCents: number; returnCreditCents: number; returnBalanceCents: number; paidCents: number }[]>`
    SELECT
      coalesce((SELECT sum(amount_cents) FROM inv_docs WHERE purchase_order_id = ${poId} AND doc_type = 'receipt' AND status = 'confirmed'), 0) AS received_cents,
      coalesce((SELECT sum(CASE WHEN r.settlement = 'cash' THEN r.amount_cents ELSE coalesce(r.return_applied_cents, r.amount_cents) END)
                FROM inv_docs r JOIN inv_docs src ON src.id = r.source_doc_id
                WHERE src.purchase_order_id = ${poId} AND r.doc_type = 'supplier_return' AND r.status = 'confirmed'), 0) AS return_credit_cents,
      -- 本单退货里还可以抵扣 / 退款的退货余额（挂账的，扣掉已核销、已退款的）
      coalesce((SELECT sum(r.amount_cents - coalesce(r.return_applied_cents, r.amount_cents)
                           - coalesce((SELECT sum(o.amount_cents) FROM ap_offsets o WHERE o.credit_return_id = r.id AND o.status = 'confirmed'), 0)
                           - coalesce((SELECT sum(f.amount_cents) FROM supplier_refunds f WHERE f.credit_return_id = r.id AND f.status = 'confirmed'), 0))
                FROM inv_docs r JOIN inv_docs src ON src.id = r.source_doc_id
                WHERE src.purchase_order_id = ${poId} AND r.doc_type = 'supplier_return' AND r.status = 'confirmed'
                  AND coalesce(r.settlement, 'credit') = 'credit'), 0) AS return_balance_cents,
      -- 已付含预付款、退货余额核销到这几张收货单的（v0.7.12）
      coalesce((SELECT sum(pa.amount_cents) FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
                JOIN inv_docs d ON d.id = pa.receipt_doc_id
                WHERE d.purchase_order_id = ${poId} AND p.status = 'confirmed'), 0)
      + coalesce((SELECT sum(ol.amount_cents) FROM ap_offset_lines ol JOIN ap_offsets o ON o.id = ol.offset_id
                  JOIN inv_docs d ON d.id = ol.receipt_doc_id
                  WHERE d.purchase_order_id = ${poId} AND o.status = 'confirmed'), 0) AS paid_cents`;
  const m = {
    receivedCents: Number(money!.receivedCents),
    returnCreditCents: Number(money!.returnCreditCents),
    returnBalanceCents: Number(money!.returnBalanceCents),
    paidCents: Number(money!.paidCents),
  };
  return { ...m, unpaidCents: m.receivedCents - m.returnCreditCents - m.paidCents };
}

export async function getPo(db: Db, poId: number): Promise<PurchaseOrder> {
  const [po] = await db<
    (Omit<PurchaseOrder, 'channel' | 'sourcing' | 'contract' | 'contractNote' | 'contractCheck' | 'supplier' | 'self'> & {
      supplierId: number | null;
      supplierName: string | null;
      selfReason: SelfReason | null;
      selfReasonNote: string;
      selfChannel: string;
      selfHandlerId: number | null;
      selfHandlerName: string | null;
      selfPayMethod: SelfPayMethod | null;
      selfBoughtOn: string | null;
      backfillReceiptId: number | null;
      channelKey: string | null;
      channelLabel: string | null;
      channelNote: string;
      sourcingId: number | null;
      sourcingNo: string | null;
      sourcingStatus: string | null;
    })[]
  >`
    SELECT po.id, po.doc_no, po.status, po.order_date, po.expected_date, po.note, po.price_basis, po.revision, po.backfill,
           po.backfill_receipt_id, po.created_by, cb.display_name AS created_by_name, cb.system AS created_by_system, po.created_at,
           po.channel AS channel_key, po.channel_label, po.channel_note,
           se.id AS sourcing_id, se.doc_no AS sourcing_no, se.status AS sourcing_status,
           ab.display_name AS approved_by_name, po.approved_at, po.returned_reason,
           clb.display_name AS closed_by_name, po.closed_at, po.close_reason, po.close_kind, po.is_synthetic, po.total_cents,
           s.id AS supplier_id, s.name AS supplier_name, cab.display_name AS contract_added_by_name, po.contract_added_at,
           po.purchase_method, po.self_reason, po.self_reason_note, po.self_channel, po.self_handler_id, sh.display_name AS self_handler_name,
           po.self_pay_method, po.self_bought_on::text AS self_bought_on
    FROM purchase_orders po
    LEFT JOIN suppliers s ON s.id = po.supplier_id
    LEFT JOIN staff sh ON sh.id = po.self_handler_id
    JOIN staff cb ON cb.id = po.created_by
    LEFT JOIN staff cab ON cab.id = po.contract_added_by
    LEFT JOIN staff ab ON ab.id = po.approved_by
    LEFT JOIN staff clb ON clb.id = po.closed_by
    LEFT JOIN sourcing_events se ON se.id = po.sourcing_event_id
    WHERE po.id = ${poId}`;
  if (!po) throw notFound('采购单不存在');

  const rawLines = await db<Omit<PoLine, 'compare' | 'breakdown' | 'pendingReissue'>[]>`
    SELECT pl.id, pl.line_no, pl.material_id, m.code AS material_code, m.name AS material_name, m.specification, m.decimals, m.weighed,
           pl.purchase_qty_milli, pl.purchase_unit, pl.inventory_unit, pl.factor_milli, pl.base_qty_milli, pl.stopped_milli,
           pl.price_cents, pl.amount_cents, pl.note, pl.spec,
           coalesce((SELECT json_agg(json_build_object('lineId', rl.id, 'requestId', r.id, 'requestNo', r.doc_no, 'departmentName', d.name,
                                                       'name', rl.name, 'qtyMilli', rl.qty_milli, 'unit', rl.unit,
                                                       'stop', CASE WHEN st.id IS NULL THEN NULL ELSE json_build_object('status', st.status, 'reason', st.reason, 'qtyMilli', coalesce(st.qty_milli, 0)) END) ORDER BY r.id, rl.line_no)
                     FROM purchase_order_line_requests x JOIN purchase_request_lines rl ON rl.id = x.request_line_id
                     JOIN purchase_requests r ON r.id = rl.request_id JOIN departments d ON d.id = r.department_id
                     LEFT JOIN request_line_stops st ON st.request_line_id = rl.id AND st.status IN ('pending', 'approved')
                     WHERE x.po_line_id = pl.id), '[]'::json) AS requests,
           coalesce((SELECT json_agg(json_build_object('id', i.image_id, 'url', '/api/erp/images/' || i.image_id) ORDER BY i.sort_no)
                     FROM purchase_order_line_images i WHERE i.po_line_id = pl.id), '[]'::json) AS images,
           coalesce((SELECT sum(l.qty_milli) FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
                     WHERE l.po_line_id = pl.id AND d.status = 'confirmed'), 0) AS received_milli
    FROM purchase_order_lines pl JOIN materials m ON m.id = pl.material_id
    WHERE pl.po_id = ${poId} ORDER BY pl.line_no`;
  const lines: PoLine[] = [];
  // 数量拆解（8.2.32 R3）：订 / 已收 / 拒收 / 已领 / 未到
  const breakdowns = await poLineBreakdowns(
    db,
    po.status,
    rawLines.map((l) => ({ id: Number(l.id), baseQtyMilli: Number(l.baseQtyMilli), stoppedMilli: Number(l.stoppedMilli), materialName: l.materialName, inventoryUnit: l.inventoryUnit })),
  );
  // 到货待补发（8.2.32 R1）：这一行合并的需求行
  const reissue = await reissueByLines(
    db,
    rawLines.flatMap((l) => l.requests.map((r) => Number(r.lineId))),
  );
  for (const l of rawLines) {
    const base = await priceBaseline(
      db,
      { materialId: l.materialId, purchaseUnit: l.purchaseUnit, factorMilli: l.factorMilli, priceBasis: po.priceBasis },
      { onOrBefore: po.orderDate, excludePoId: po.id },
    );
    lines.push({
      ...l,
      compare: { baseline: base, changePercent: base ? priceChangePercent(base.priceCents, l.priceCents) : null },
      breakdown: breakdowns.get(Number(l.id))!,
      pendingReissue: l.requests.flatMap((r) => {
        const x = reissue.get(Number(r.lineId));
        return x && x.pendingMilli > 0 && x.po?.lineId === Number(l.id)
          ? [{ lineId: x.lineId, requestId: x.requestId, requestNo: x.docNo, departmentName: x.departmentName, pendingMilli: x.pendingMilli, unit: x.unit }]
          : [];
      }),
    });
  }

  const receipts = await db<PurchaseOrder['receipts']>`
    SELECT id, doc_no, doc_type, status, doc_date, amount_cents, (price_fix_of IS NOT NULL) AS price_fix FROM inv_docs
    WHERE purchase_order_id = ${poId} AND doc_type = 'receipt' ORDER BY doc_date, id`;
  const money = await poMoney(db, poId);
  const revisions = await db<PoRevision[]>`
    SELECT r.revision, s.display_name AS changed_by_name, r.changed_at, r.snapshot
    FROM purchase_order_revisions r JOIN staff s ON s.id = r.changed_by
    WHERE r.po_id = ${poId} ORDER BY r.revision DESC`;
  const approvals = await db<PurchaseOrder['approvals']>`
    SELECT a.id, a.action, s.display_name AS actor_name, a.reason, a.revision, a.created_at
    FROM approval_logs a JOIN staff s ON s.id = a.actor_id
    WHERE a.doc_kind = 'purchase_order' AND a.doc_id = ${poId} ORDER BY a.id`;
  const [backfillReceipt] = po.backfillReceiptId
    ? await db<PurchaseOrder['receipts']>`SELECT id, doc_no, doc_type, status, doc_date, amount_cents FROM inv_docs WHERE id = ${po.backfillReceiptId}`
    : [];
  // 报销情况（v0.7.29 ERP 采购五项②）：现付的采购单在费用报销里报
  const claims = await db<PoReimbursement['claims']>`
    SELECT id, doc_no, status, amount_cents, expense_date FROM expense_claims WHERE purchase_order_id = ${poId} ORDER BY id`;
  const [unclaimed] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM purchase_order_lines pl
    WHERE pl.po_id = ${poId} AND pl.stopped_milli < pl.base_qty_milli AND NOT EXISTS (
      SELECT 1 FROM expense_claim_lines l JOIN expense_claims c ON c.id = l.claim_id
      WHERE l.po_line_id = pl.id AND c.status IN ('submitted', 'returned', 'confirmed'))`;
  const reimbursement: PoReimbursement = {
    settlement: await poSettlement(db, poId),
    claims: claims.map((c) => ({ ...c, amountCents: Number(c.amountCents) })),
    unclaimedLines: unclaimed!.n,
  };

  const {
    supplierId,
    supplierName,
    backfillReceiptId: _b,
    channelKey,
    channelLabel,
    channelNote,
    sourcingId,
    sourcingNo,
    sourcingStatus,
    selfReason,
    selfReasonNote,
    selfChannel,
    selfHandlerId,
    selfHandlerName,
    selfPayMethod,
    selfBoughtOn,
    ...rest
  } = po;
  const selfImages =
    rest.purchaseMethod === 'self'
      ? await db<{ id: number; url: string }[]>`
          SELECT image_id AS id, '/api/erp/images/' || image_id AS url FROM purchase_order_self_receipts WHERE po_id = ${poId} ORDER BY sort_no`
      : [];
  return {
    ...rest,
    // 挂的合同与按单价表核对（v0.7.31，C9）
    ...(await poContract(db, poId)),
    sourcing: sourcingId ? { id: Number(sourcingId), docNo: sourcingNo!, status: sourcingStatus as 'open' | 'awarded' | 'cancelled' } : null,
    supplier: supplierId === null ? null : { id: Number(supplierId), name: supplierName ?? '' },
    self:
      rest.purchaseMethod === 'self'
        ? {
            reason: selfReason!,
            reasonNote: selfReasonNote,
            channel: selfChannel,
            handler: { id: Number(selfHandlerId), name: selfHandlerName ?? '' },
            payMethod: selfPayMethod!,
            boughtOn: selfBoughtOn,
            receiptImages: selfImages.map((i) => ({ id: Number(i.id), url: i.url })),
          }
        : null,
    channel: channelKey ? { key: channelKey, label: channelLabel ?? channelKey, note: channelNote } : null,
    backfillReceipt: backfillReceipt ?? null,
    lines,
    receiving: receivingOf(lines),
    receivedCents: money.receivedCents,
    returnCreditCents: money.returnCreditCents,
    returnBalanceCents: money.returnBalanceCents,
    paidCents: money.paidCents,
    unpaidCents: money.unpaidCents,
    receipts,
    revisions,
    approvals,
    reimbursement,
    approval: await approvalBrief(db, 'purchase_order', poId),
    withdrawable: rest.status !== 'cancelled' && (await withdrawBlock(db, poId)) === null,
  };
}

/**
 * 采购单有没有「拒收待处理」（8.2.32 R2，po 是 purchase_orders）：还开着、有一行拒收 − 收货时记的待补 − 处理过的 > 0。
 * 与采购单详情的 breakdown.reject.pendingMilli 同一个口径（inventory/po-breakdown.ts）
 */
export const REJECT_PENDING_SQL = (db: Db) => db`(po.status = 'approved' AND EXISTS (
  SELECT 1 FROM purchase_order_lines rpl WHERE rpl.po_id = po.id
    -- 剩下的都终止了的行不再补发，拒收也不用再处理（docs/DEPT_ITEMS.md 第 4 节）
    AND (rpl.stopped_milli = 0 OR rpl.base_qty_milli - rpl.stopped_milli > coalesce((SELECT sum(gl.qty_milli) FROM inv_doc_lines gl JOIN inv_docs gd ON gd.id = gl.doc_id
                  WHERE gl.po_line_id = rpl.id AND gd.doc_type = 'receipt' AND gd.status = 'confirmed'), 0))
    AND coalesce((SELECT sum(coalesce(dl.rejected_milli, 0) - dl.redeliver_milli) FROM inv_doc_lines dl JOIN inv_docs dd ON dd.id = dl.doc_id
                  WHERE dl.po_line_id = rpl.id AND dd.doc_type = 'receipt' AND dd.status = 'confirmed'), 0)
      - coalesce((SELECT sum(f.qty_milli) FROM po_line_reject_followups f WHERE f.po_line_id = rpl.id), 0) > 0))`;

/** 采购单列表排序（8.2.12 R2）：白名单里的列；空值排最后；同值按单号、编号再排（翻页不重、不漏） */
const PO_ORDER: Record<PoSort, string> = {
  order_date: 'po.order_date',
  created: 'po.created_at',
  expected: 'po.expected_date',
  priority: 'priority_rank',
  total: 'po.total_cents',
  status: "CASE po.status WHEN 'draft' THEN 1 WHEN 'returned' THEN 2 WHEN 'submitted' THEN 3 WHEN 'approved' THEN 4 WHEN 'closed' THEN 5 ELSE 6 END",
  doc_no: 'po.doc_no',
  supplier: "coalesce(s.name, '自购 · ' || po.self_channel)",
};

function poOrderBy(sort: PoSort | undefined, dir: SortDir | undefined): string {
  if (!sort) return 'po.order_date DESC, po.id DESC';
  const d = dir === 'asc' ? 'ASC' : 'DESC';
  // 紧急程度相同时先申请的先处理（提交时间升序）
  const tie = sort === 'priority' ? ', po.created_at ASC' : '';
  return `${PO_ORDER[sort]} ${d} NULLS LAST${tie}, po.doc_no ${d}, po.id ${d}`;
}

export async function listPos(
  db: Db,
  f: { status?: string; supplierId?: number; method?: PurchaseMethod; q?: string; open?: boolean; sort?: PoSort; dir?: SortDir; offset?: number },
): Promise<PoSummary[]> {
  const like = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const rows = await db<
    (Omit<PoSummary, 'receiving' | 'channel' | 'priority'> & {
      priorityRank: number | null;
      orderedMilli: number;
      receivedMilli: number;
      fullLines: number;
      channelKey: string | null;
      channelLabel: string | null;
      channelNote: string;
    })[]
  >`
    SELECT po.id, po.doc_no, po.status, coalesce(s.name, '自购 · ' || po.self_channel) AS supplier_name, po.supplier_id, po.purchase_method, po.order_date, po.expected_date, po.total_cents,
           po.revision, po.backfill, cb.display_name AS created_by_name, po.created_at,
           po.channel AS channel_key, po.channel_label, po.channel_note,
           (SELECT count(*) FROM purchase_order_lines WHERE po_id = po.id) AS line_count,
           coalesce((SELECT string_agg(m.name, '、' ORDER BY pl.line_no) FROM purchase_order_lines pl JOIN materials m ON m.id = pl.material_id
                     WHERE pl.po_id = po.id AND pl.line_no <= 3), '') AS summary,
           coalesce((SELECT sum(amount_cents) FROM inv_docs WHERE purchase_order_id = po.id AND doc_type = 'receipt' AND status = 'confirmed'), 0) AS received_cents,
           coalesce(rcv.received, 0) AS received_milli, coalesce(rcv.full_lines, 0) AS full_lines,
           -- 紧急程度（8.2.12 R2）：采购单本身没有，取关联需求单里最急的那张（没关联需求单的为空）
           (SELECT max(CASE r.priority WHEN 'urgent' THEN 3 WHEN 'high' THEN 2 WHEN 'normal' THEN 1 END)
              FROM purchase_order_lines pl JOIN purchase_order_line_requests x ON x.po_line_id = pl.id
              JOIN purchase_request_lines rl ON rl.id = x.request_line_id JOIN purchase_requests r ON r.id = rl.request_id
             WHERE pl.po_id = po.id) AS priority_rank,
           ${REJECT_PENDING_SQL(db)} AS reject_pending
    FROM purchase_orders po
    LEFT JOIN suppliers s ON s.id = po.supplier_id
    JOIN staff cb ON cb.id = po.created_by
    LEFT JOIN LATERAL (
      SELECT sum(x.got) AS received, count(*) FILTER (WHERE x.got >= x.wanted) AS full_lines
      FROM (SELECT pl.base_qty_milli - pl.stopped_milli AS wanted,
                   coalesce((SELECT sum(l.qty_milli) FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
                             WHERE l.po_line_id = pl.id AND d.status = 'confirmed'), 0) AS got
            FROM purchase_order_lines pl WHERE pl.po_id = po.id) x
    ) rcv ON true
    WHERE true
      ${f.status ? db`AND po.status = ${f.status}` : db``}
      ${f.supplierId ? db`AND po.supplier_id = ${f.supplierId}` : db``}
      ${f.method ? db`AND po.purchase_method = ${f.method}` : db``}
      ${f.open ? db`AND po.status = 'approved' AND NOT po.backfill` : db``}
      ${like ? db`AND (po.doc_no ILIKE ${like} OR s.name ILIKE ${like} OR po.self_channel ILIKE ${like} OR po.note ILIKE ${like})` : db``}
    ORDER BY ${db.unsafe(poOrderBy(f.sort, f.dir))}
    LIMIT ${PO_PAGE_SIZE} OFFSET ${f.offset ?? 0}`;
  return rows.map(({ receivedMilli, fullLines, orderedMilli: _o, channelKey, channelLabel, channelNote, priorityRank, ...r }) => ({
    ...r,
    priority: priorityRank === null ? null : ({ 3: 'urgent', 2: 'high', 1: 'normal' } as const)[Number(priorityRank) as 1 | 2 | 3],
    channel: channelKey ? { key: channelKey, label: channelLabel ?? channelKey, note: channelNote } : null,
    receiving: receivedMilli === 0 ? 'none' : fullLines >= r.lineCount ? 'full' : 'partial',
  }));
}

// ───────────────────────── 校验明细 ─────────────────────────

interface ExistingLine {
  id: number;
  lineNo: number;
  materialId: number;
  purchaseUnit: string;
  factorMilli: number;
  priceCents: number;
  /** 这一行现在的订购数量（库存单位） */
  baseQtyMilli: number;
  /** 已生效或在途收货占用的数量：不能改价、不能减到它以下（称重物料多到的除外，v0.7.13） */
  receivedMilli: number;
  /** 部门终止了的数量（库存单位，docs/DEPT_ITEMS.md 第 4 节）：改版时数量不能减到已收加已终止以下 */
  stoppedMilli: number;
  /** 被任何收货明细引用过（含已撤回）、有终止记录的：不能删除 */
  referenced: boolean;
  requestLineIds: number[];
  spec: string;
  imageIds: number[];
}

async function existingLines(db: Db, poId: number): Promise<Map<number, ExistingLine>> {
  const rows = await db<ExistingLine[]>`
    SELECT pl.id, pl.line_no, pl.material_id, pl.purchase_unit, pl.factor_milli, pl.price_cents, pl.base_qty_milli, pl.stopped_milli, pl.spec,
           coalesce((SELECT array_agg(i.image_id ORDER BY i.sort_no) FROM purchase_order_line_images i WHERE i.po_line_id = pl.id), '{}') AS image_ids,
           coalesce((SELECT array_agg(x.request_line_id ORDER BY x.request_line_id) FROM purchase_order_line_requests x WHERE x.po_line_id = pl.id), '{}') AS request_line_ids,
           coalesce((SELECT sum(l.qty_milli) FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
                     WHERE l.po_line_id = pl.id AND d.status IN ('confirmed', 'submitted', 'draft', 'returned')), 0) AS received_milli,
           (EXISTS (SELECT 1 FROM inv_doc_lines WHERE po_line_id = pl.id) OR EXISTS (SELECT 1 FROM request_line_stops WHERE po_line_id = pl.id)) AS referenced
    FROM purchase_order_lines pl WHERE pl.po_id = ${poId}`;
  return new Map(rows.map((r) => [r.id, { ...r, imageIds: r.imageIds.map(Number), requestLineIds: r.requestLineIds.map(Number) }]));
}

interface PreparedLine {
  id: number | null;
  materialId: number;
  purchaseQtyMilli: number;
  purchaseUnit: string;
  inventoryUnit: string;
  factorMilli: number;
  baseQtyMilli: number;
  priceCents: number;
  amountCents: number;
  note: string;
  spec: string;
  imageIds: number[];
  requestLineIds: number[];
}

async function prepareLines(db: Db, body: z.infer<typeof PoBody>, existing: Map<number, ExistingLine>): Promise<PreparedLine[]> {
  const ids = [...new Set(body.lines.map((l) => l.materialId))];
  if (ids.length !== body.lines.length) throw badRequest('同一物料在一张采购单里只能出现一次');
  const mats = new Map(
    (
      await db<{ id: number; name: string; inventoryUnit: string; purchaseUnit: string; purchaseFactorMilli: number; decimals: number; tracked: boolean; active: boolean; weighed: boolean }[]>`
        SELECT id, name, inventory_unit, purchase_unit, purchase_factor_milli, decimals, tracked, active, weighed FROM materials WHERE id IN ${db(ids)}`
    ).map((m) => [m.id, m]),
  );
  const { weighTolerancePct } = await loadInventorySettings(db);
  return body.lines.map((l) => {
    const m = mats.get(l.materialId);
    if (!m) throw unprocessable('MATERIAL_NOT_FOUND', '有物料不存在，请刷新后重试');
    const prev = l.id ? existing.get(l.id) : undefined;
    if (l.id && !prev) throw unprocessable('PO_LINE_INVALID', '采购单明细已变化，请刷新后重试');
    if (!prev && (!m.tracked || !m.active)) throw unprocessable('MATERIAL_INACTIVE', `「${m.name}」已停用或不是库存物料`);
    // 已有明细沿用当时的采购单位与换算；新明细取物料当前包装
    const purchaseUnit = prev && prev.materialId === m.id ? prev.purchaseUnit : m.purchaseUnit;
    const factorMilli = prev && prev.materialId === m.id ? prev.factorMilli : m.purchaseFactorMilli;
    const base = toBaseQty(l.purchaseQtyMilli, factorMilli);
    if (base === null || !fitsDecimals(base, m.decimals)) {
      throw badRequest(`「${m.name}」的采购数量换算后不是整${m.inventoryUnit}，请调整数量`);
    }
    // 部门终止了一部分的行：那一部分不再要，数量里仍然算着，改版不能把它改没了
    if (prev && Number(prev.stoppedMilli) > 0) {
      if (prev.materialId !== m.id) throw unprocessable('PO_LINE_STOPPED', `「${m.name}」所在行有部门终止的数量，不能更换物料`);
      const floor = Number(prev.stoppedMilli) + prev.receivedMilli;
      if (base < prev.baseQtyMilli && base < floor)
        throw unprocessable('PO_QTY_BELOW_STOPPED', `「${m.name}」已收货加上部门终止的有 ${formatQty(floor)} ${m.inventoryUnit}，数量不能再少（终止的不会到货，不用改版）`);
    }
    if (prev && prev.receivedMilli > 0) {
      if (prev.materialId !== m.id) throw unprocessable('PO_LINE_RECEIVED', `「${m.name}」所在行已有收货，不能更换物料`);
      // 称重物料按实际称重收货，可以比订购数量多出容差（v0.7.13）：数量没改的照旧；改了的，已收货不超过新数量加容差就行
      const weighedOk = m.weighed && (base === prev.baseQtyMilli || weighedCapMilli(base, weighTolerancePct) >= prev.receivedMilli);
      if (base < prev.receivedMilli && !weighedOk) {
        throw unprocessable('PO_QTY_BELOW_RECEIVED', `「${m.name}」已收货 ${formatQty(prev.receivedMilli)} ${m.inventoryUnit}，数量不能少于已收货`);
      }
      if (l.priceCents !== prev.priceCents) {
        throw unprocessable('PO_PRICE_LOCKED', `「${m.name}」已有收货，单价已随收货确认，不能再改`);
      }
    }
    return {
      id: l.id,
      materialId: m.id,
      purchaseQtyMilli: l.purchaseQtyMilli,
      purchaseUnit,
      inventoryUnit: m.inventoryUnit,
      factorMilli,
      baseQtyMilli: base,
      priceCents: l.priceCents,
      amountCents: lineAmountCents(base, l.priceCents, factorMilli),
      note: l.note,
      spec: l.spec ?? prev?.spec ?? '',
      imageIds: [...new Set(l.imageIds ?? prev?.imageIds ?? [])],
      // 不传就沿用原来的需求关联；新行按转采购单时带来的
      requestLineIds: [...new Set(l.requestLineIds ?? prev?.requestLineIds ?? [])],
    };
  });
}

/**
 * 转采购单（v0.7.8）：新关联的需求行要已通过、没被别的有效采购单（撤回的不算）占用；需求行选了物料的，采购单行的物料要一致。
 * 同一物料的几行需求（几个部门都要）可以合并成采购单的一行。锁需求单（id 升序）后再核对，同一行需求不会被两张采购单同时转走。
 * 在没撤销的询价单里的需求行（v0.7.30）只能由那张询价单转采购单（sourcingEventId 是这张采购单来自的询价单）。
 * 加锁顺序：采购单 → 需求单。去掉关联（删行、撤回采购单）不需要审核权限，需求行回到「未下单」。
 */
async function checkRequestLinks(tx: Tx, poId: number | null, lines: PreparedLine[], existing: Map<number, ExistingLine>, actor: Actor, sourcingEventId: number | null, keeper = false) {
  const all = lines.flatMap((l) => l.requestLineIds);
  if (new Set(all).size !== all.length) throw badRequest('同一行需求在一张采购单里只能出现一次');
  if (all.length === 0) return;
  const before = new Set([...existing.values()].flatMap((l) => l.requestLineIds));
  const added = all.filter((r) => !before.has(r));
  if (added.length > 0) {
    // keeper：库管直接下单（docs/DEPT_ASSETS.md 第 7.2 节），该不该由他下在 keeper-order.ts 核过
    if (!keeper && !can(actor, 'request.review')) throw forbidden('当前账号不能把需求单转成采购单');
    await tx`
      SELECT r.id FROM purchase_requests r
      WHERE r.id IN (SELECT request_id FROM purchase_request_lines WHERE id IN ${tx(added)})
      ORDER BY r.id FOR UPDATE`;
  }
  const rows = await tx<
    { id: number; name: string; materialId: number | null; status: string; docNo: string; takenBy: string | null; inSourcing: string | null; issued: boolean; held: boolean; stopping: boolean }[]
  >`
    SELECT l.id, l.name, l.material_id, r.status, r.doc_no, ${requestLineStopLiveSql(tx)} AS stopping,
           -- 整行从库存领用、补发齐了的（8.1.10 核库转领用；8.2.6 起补发也算）不再买
           ${requestLineIssuedSql(tx)} >= l.qty_milli AS issued,
           ${requestLineHeldSql(tx)} > 0 AND ${requestLineIssuedSql(tx)} + ${requestLineHeldSql(tx)} >= l.qty_milli AS held,
           (SELECT po.doc_no FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id
              JOIN purchase_orders po ON po.id = pl.po_id
             WHERE x.request_line_id = l.id AND po.status <> 'cancelled' ${poId ? tx`AND po.id <> ${poId}` : tx``} LIMIT 1) AS taken_by,
           (SELECT e.doc_no FROM sourcing_line_requests sr JOIN sourcing_lines sl ON sl.id = sr.sourcing_line_id
              JOIN sourcing_events e ON e.id = sl.event_id
             WHERE sr.request_line_id = l.id AND ${sourcingHolds(tx)} ${sourcingEventId ? tx`AND e.id <> ${sourcingEventId}` : tx``} LIMIT 1) AS in_sourcing
    FROM purchase_request_lines l JOIN purchase_requests r ON r.id = l.request_id
    WHERE l.id IN ${tx(all)}`;
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  for (const l of lines) {
    for (const rid of l.requestLineIds) {
      const r = byId.get(rid);
      if (!r) throw unprocessable('REQUEST_LINE_NOT_FOUND', '需求单的行不存在，请刷新后重试');
      if (r.materialId !== null && Number(r.materialId) !== l.materialId) throw unprocessable('REQUEST_MATERIAL_MISMATCH', `「${r.name}」的物料与需求单不一致`);
      if (before.has(rid)) continue;
      if (r.status !== 'approved') throw conflict('REQUEST_NOT_APPROVED', `需求单 ${r.docNo} 还没通过审核，不能转采购单`);
      if (r.stopping) throw conflict('REQUEST_LINE_STOPPED', `「${r.name}」部门已经终止、或在等终止确认（需求单 ${r.docNo}），不能转采购单`);
      if (r.issued) throw conflict('REQUEST_LINE_ISSUED', `「${r.name}」已经从库存领用，不用再买`);
      if (r.held) throw conflict('REQUEST_LINE_HELD', `「${r.name}」总仓已经留好货，等库管发，不用再买`);
      if (r.takenBy) throw conflict('REQUEST_LINE_ORDERED', `「${r.name}」已经在采购单 ${r.takenBy} 里`, { docNo: r.takenBy });
      if (r.inSourcing) throw conflict('REQUEST_LINE_IN_SOURCING', `「${r.name}」在询价单 ${r.inSourcing} 里，请定标后从询价单转采购单`, { docNo: r.inSourcing });
    }
  }
}

/** 明细就地同步：已有行按 id 更新，删掉的行（无收货）删除，新行追加，保持收货对采购单行的引用 */
async function syncLines(tx: Tx, poId: number, lines: PreparedLine[], existing: Map<number, ExistingLine>) {
  const keep = new Set(lines.filter((l) => l.id).map((l) => l.id!));
  for (const prev of existing.values()) {
    if (keep.has(prev.id)) continue;
    if (prev.referenced) throw unprocessable('PO_LINE_RECEIVED', '已有收货或终止记录的明细不能删除，可把数量改少');
    await tx`DELETE FROM purchase_order_lines WHERE id = ${prev.id}`;
  }
  let nextNo = Math.max(0, ...[...existing.values()].map((l) => l.lineNo)) + 1;
  for (const l of lines) {
    if (l.id) {
      await tx`
        UPDATE purchase_order_lines SET material_id = ${l.materialId}, purchase_qty_milli = ${l.purchaseQtyMilli}, purchase_unit = ${l.purchaseUnit},
               inventory_unit = ${l.inventoryUnit}, factor_milli = ${l.factorMilli}, base_qty_milli = ${l.baseQtyMilli},
               price_cents = ${l.priceCents}, amount_cents = ${l.amountCents}, note = ${l.note}, spec = ${l.spec}
        WHERE id = ${l.id} AND po_id = ${poId}`;
      await syncLineImages(tx, l.id, l.imageIds);
      await syncLineRequests(tx, l.id, l.requestLineIds, existing.get(l.id)?.requestLineIds ?? []);
    } else {
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO purchase_order_lines (po_id, line_no, material_id, purchase_qty_milli, purchase_unit, inventory_unit, factor_milli,
                                          base_qty_milli, price_cents, amount_cents, note, spec)
        VALUES (${poId}, ${nextNo++}, ${l.materialId}, ${l.purchaseQtyMilli}, ${l.purchaseUnit}, ${l.inventoryUnit}, ${l.factorMilli},
                ${l.baseQtyMilli}, ${l.priceCents}, ${l.amountCents}, ${l.note}, ${l.spec})
        RETURNING id`;
      await syncLineImages(tx, row!.id, l.imageIds);
      await syncLineRequests(tx, row!.id, l.requestLineIds, []);
    }
  }
  return lines.reduce((s, l) => s + l.amountCents, 0);
}

/** 采购单行的图片：按顺序整组替换（行在采购单改版时就地更新） */
async function syncLineImages(tx: Tx, poLineId: number, imageIds: number[]) {
  await tx`DELETE FROM purchase_order_line_images WHERE po_line_id = ${poLineId}`;
  let sort = 0;
  for (const imageId of imageIds) {
    sort += 1;
    await tx`INSERT INTO purchase_order_line_images (po_line_id, sort_no, image_id) VALUES (${poLineId}, ${sort}, ${imageId})`;
  }
}

/** 采购单行与需求行的关联：只增删有变化的 */
async function syncLineRequests(tx: Tx, poLineId: number, next: number[], prev: number[]) {
  const gone = prev.filter((r) => !next.includes(r));
  const fresh = next.filter((r) => !prev.includes(r));
  if (gone.length) await tx`DELETE FROM purchase_order_line_requests WHERE po_line_id = ${poLineId} AND request_line_id IN ${tx(gone)}`;
  for (const r of fresh) await tx`INSERT INTO purchase_order_line_requests (po_line_id, request_line_id) VALUES (${poLineId}, ${r})`;
}

/** 图片要先上传成功（拿到编号）才能挂到行上 */
async function checkImages(db: Db, lines: PreparedLine[]) {
  const ids = [...new Set(lines.flatMap((l) => l.imageIds))];
  if (ids.length === 0) return;
  // 只能挂需求单、采购单用的图片（v0.7.31 迁移 079：合同扫描件另存，挂不上）
  const found = new Set((await db<{ id: number }[]>`SELECT id FROM erp_images WHERE id IN ${db(ids)} AND scope = 'general'`).map((r) => Number(r.id)));
  if (ids.some((i) => !found.has(i))) throw unprocessable('IMAGE_NOT_FOUND', '有图片没有上传成功，请重新上传');
}

/** 供应商要在用；返回它的默认采购途径（v0.7.29） */
async function assertSupplier(db: Db, supplierId: number): Promise<{ defaultChannel: string | null }> {
  const [s] = await db<{ active: boolean; defaultChannel: string | null }[]>`SELECT active, default_channel FROM suppliers WHERE id = ${supplierId}`;
  if (!s || !s.active) throw unprocessable('SUPPLIER_INACTIVE', '供应商不存在或已停用');
  return { defaultChannel: s.defaultChannel };
}

// ───────────────────────── 状态流转 ─────────────────────────

export interface PoRow {
  id: number;
  docNo: string;
  status: PoStatus;
  supplierId: number | null;
  purchaseMethod: PurchaseMethod;
  revision: number;
  backfill: boolean;
  backfillReceiptId: number | null;
  createdBy: number;
  sourcingEventId: number | null;
}

export async function lockPo(tx: Tx, poId: number): Promise<PoRow> {
  const [po] = await tx<PoRow[]>`
    SELECT id, doc_no, status, supplier_id, purchase_method, revision, backfill, backfill_receipt_id, created_by, sourcing_event_id
    FROM purchase_orders WHERE id = ${poId} FOR UPDATE`;
  if (!po) throw notFound('采购单不存在');
  return po;
}

async function approveLocked(tx: Tx, po: PoRow, actor: Actor, reason = '') {
  if (po.backfill && po.backfillReceiptId) {
    // 补单：把原收货单关联到这张采购单。只建立关联，不新增库存流水或应付
    const [rc] = await tx<{ status: string; purchaseOrderId: number | null; supplierId: number }[]>`
      SELECT status, purchase_order_id, supplier_id FROM inv_docs WHERE id = ${po.backfillReceiptId} FOR UPDATE`;
    if (!rc || rc.status !== 'confirmed') throw conflict('BACKFILL_SOURCE_INVALID', '原收货单已冲销或未生效，不能补单');
    if (rc.purchaseOrderId) throw conflict('BACKFILL_LINKED', '原收货单已关联其他采购单');
    if (rc.supplierId !== po.supplierId) throw conflict('PO_SUPPLIER_MISMATCH', '补单供应商与原收货单不一致');
    const poLines = await tx<{ id: number; materialId: number; baseQtyMilli: number }[]>`
      SELECT id, material_id, base_qty_milli FROM purchase_order_lines WHERE po_id = ${po.id}`;
    const rcLines = await tx<{ id: number; materialId: number; qtyMilli: number }[]>`
      SELECT id, material_id, qty_milli FROM inv_doc_lines WHERE doc_id = ${po.backfillReceiptId}`;
    for (const r of rcLines) {
      const pl = poLines.find((p) => p.materialId === r.materialId);
      if (!pl || pl.baseQtyMilli < r.qtyMilli) throw conflict('BACKFILL_MISMATCH', '补单明细与原收货单不一致，请退回修改');
      await tx`UPDATE inv_doc_lines SET po_line_id = ${pl.id} WHERE id = ${r.id}`;
    }
    await tx`UPDATE inv_docs SET purchase_order_id = ${po.id}, updated_at = now() WHERE id = ${po.backfillReceiptId}`;
  }
  await tx`
    UPDATE purchase_orders SET status = 'approved', approved_by = ${actor.id}, approved_at = now(), returned_reason = NULL, updated_at = now()
    WHERE id = ${po.id}`;
  await logApproval(tx, 'purchase_order', po.id, 'approve', actor.id, reason, po.revision);
}

/**
 * 询价门槛（v0.7.29 ERP 采购五项⑤，E5）：合计到门槛、没改过版（退回修改后再提交也算）、不是补单、不是演示数据的采购单，
 * 要来自已定标的询价单、供应商与中标的一致（QUOTES_REQUIRED）。在采购单的锁里调用；只读询价单、不加锁。
 * 挂了合同的采购单不用询价（v0.7.32）：价格按合同的单价表，超价、超量的提交时写原因（C9）；没有合同的零星采购照旧走询价
 * （docs/ERP_FINANCE_LEGAL_PLAN.md 第 4.2 节）。
 */
export async function assertQuotesForPo(tx: Tx, poId: number) {
  const rules = await loadPurchaseRules(tx);
  if (rules.quoteThresholdCents <= 0) return;
  const [po] = await tx<
    {
      totalCents: number;
      revision: number;
      backfill: boolean;
      isSynthetic: boolean;
      supplierId: number;
      contractId: number | null;
      eventId: number | null;
      eventStatus: string | null;
      awardedSupplierId: number | null;
      eventNo: string | null;
    }[]
  >`
    SELECT p.total_cents, p.revision, p.backfill, p.is_synthetic, p.supplier_id, p.contract_id, e.id AS event_id, e.status AS event_status,
           q.supplier_id AS awarded_supplier_id, e.doc_no AS event_no
    FROM purchase_orders p LEFT JOIN sourcing_events e ON e.id = p.sourcing_event_id LEFT JOIN sourcing_quotes q ON q.id = e.awarded_quote_id
    WHERE p.id = ${poId}`;
  if (!po || po.backfill || po.isSynthetic || po.revision > 1 || po.contractId !== null || Number(po.totalCents) < rules.quoteThresholdCents) return;
  if (po.eventId && po.eventStatus === 'awarded' && Number(po.awardedSupplierId) === Number(po.supplierId)) return;
  const amount = `¥${formatAmount(Number(po.totalCents))}`;
  const gate = `¥${formatAmount(rules.quoteThresholdCents)}`;
  if (po.eventId) {
    throw unprocessable('QUOTES_REQUIRED', `采购单的供应商与询价单 ${po.eventNo} 中标的不一致（或询价单已撤销定标），合计 ${amount} 到了询价门槛 ${gate}，请按中标的供应商下单`, {
      threshold: rules.quoteThresholdCents,
    });
  }
  throw unprocessable('QUOTES_REQUIRED', `合计 ${amount} 到了询价门槛 ${gate}：请先询价（至少 ${rules.minQuotes} 家报价）并定标，再从询价单转采购单`, { threshold: rules.quoteThresholdCents });
}

/** 采购单每一行都来自已通过的需求单（04，CG04）；空单返回 false */
async function allLinesFromApprovedRequests(tx: Tx, poId: number): Promise<boolean> {
  const [row] = await tx<{ total: number; linked: number }[]>`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM purchase_order_line_requests x JOIN purchase_request_lines rl ON rl.id = x.request_line_id
             JOIN purchase_requests r ON r.id = rl.request_id
             WHERE x.po_line_id = pl.id AND r.status = 'approved'))::int AS linked
    FROM purchase_order_lines pl WHERE pl.po_id = ${poId}`;
  return !!row && row.total > 0 && row.linked === row.total;
}

/** 提交时按合同核对（C9）：合同仍在生效中、下单日在起止日内；超价、超量的要写原因（至少 2 个字） */
async function assertContractDeviation(tx: Tx, poId: number) {
  const [p] = await tx<{ supplierId: number; orderDate: string; contractId: number | null }[]>`
    SELECT supplier_id, order_date, contract_id FROM purchase_orders WHERE id = ${poId}`;
  if (!p || p.contractId === null) return;
  await assertContractForPo(tx, Number(p.contractId), Number(p.supplierId), p.orderDate);
  const { contractNote, contractCheck } = await poContract(tx, poId);
  if (!contractCheck?.exceeded || contractNote.length >= 2) return;
  const over = contractCheck.lines.filter((l) => l.priceOverCents > 0 || l.overQtyMilli > 0).map((l) => `第 ${l.lineNo} 行`);
  throw unprocessable('CONTRACT_DEVIATION_REASON_REQUIRED', `${over.join('、')}的单价超过合同价或数量超过合同剩余量，请写明原因再提交`, { lines: contractCheck.lines });
}

/**
 * deptConfirm：急采的补单提交即确认（8.0.1 起由采购补单，急采已按金额分级审批，CG05；补单与急采逐行对得上，见 approveLocked）。
 * 其余按审批中心（v0.7.30）：命中审批规则的按规则的审批链；没有规则命中按「需要负责人确认」与免确认门槛（默认规则），与以前一样。
 * 需求单转的采购单（8.0.1 采购组整改 04，CG04）：每一行都来自已通过的需求单的，没有规则命中时不再走默认规则，提交即确认。
 */
async function submitLocked(tx: Tx, po: PoRow, actor: Actor, approveNow: boolean, timeZone: string, deptConfirm = false) {
  if (po.status === 'submitted' || po.status === 'approved') return;
  if (po.status !== 'draft' && po.status !== 'returned') throw conflict('INVALID_STATE', '采购单当前状态不能提交');
  // 询价门槛（v0.7.29 E5）：合计到门槛、没改过版的采购单要来自已定标的询价单
  // 自购（8.2.13）没有供应商：不核询价门槛、供应商准入（自购另有一级店主复核，见下）
  if (po.purchaseMethod !== 'self') await assertQuotesForPo(tx, po.id);
  // 挂了合同的（v0.7.31，C9）：合同仍要生效中；超价、超量的要写原因（在采购单的锁里再核对一次，读合同不加锁）
  await assertContractDeviation(tx, po.id);
  // 供应商准入（8.0.7 A2，V2）：打开了「只能给已准入的供应商」时，待准入、暂停的拒绝（只读供应商）
  if (po.purchaseMethod !== 'self') await assertSupplierAdmitted(tx, po.id);
  await tx`UPDATE purchase_orders SET status = 'submitted', submitted_by = ${actor.id}, submitted_at = now(), updated_at = now() WHERE id = ${po.id}`;
  await logApproval(tx, 'purchase_order', po.id, 'submit', actor.id, '', po.revision);
  if (deptConfirm) {
    await approveLocked(tx, { ...po, status: 'submitted' }, actor, '急采补单：急采已按金额分级审批，提交即确认');
    return;
  }
  const settings = await loadInventorySettings(tx);
  // #18：合计不超过免确认门槛的采购单提交即确认（v0.7.12）
  const [totals] = await tx<{ totalCents: number }[]>`SELECT total_cents FROM purchase_orders WHERE id = ${po.id}`;
  // 04（CG04）：每一行都来自已通过的需求单（供应链审核过）——只读需求单，不加锁（锁顺序：采购单 → 需求单，这里只在采购单的锁里读）
  const purchaseRules = await loadPurchaseRules(tx);
  const fromRequests = purchaseRules.requestPoDirect && (await allLinesFromApprovedRequests(tx, po.id));
  if (approveNow && !can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认采购单，请提交给负责人');
  // 自购（8.2.13，PS5）：都要审批（没有规则命中按一级负责人），超过采购规则里的「自购店主复核」金额（默认 ¥2,000）再加一级店主；
  // 提交人不能审自己的自购单。审批级数随审批单存下（approval_requests.steps），之后改规则不影响在审的单
  const self = po.purchaseMethod === 'self';
  const fallback = self || (!fromRequests && settings.approvalRules.purchase_order && overThreshold(settings, totals?.totalCents ?? null));
  const selfPlan = self
    ? {
        ruleId: null,
        ruleVersion: null,
        steps: [
          { group: 'manager' as const, mode: 'any' as const },
          // 金额设成 0 表示每张自购都加店主（含合计为 0 的单）；大于 0 时超过才加
          ...(purchaseRules.selfOwnerReviewCents === 0 || Number(totals?.totalCents ?? 0) > purchaseRules.selfOwnerReviewCents ? [{ group: 'owner' as const, mode: 'any' as const }] : []),
        ],
        allowSelf: false,
      }
    : undefined;
  const r = await submitForApproval(tx, 'purchase_order', po.id, { actor, timeZone }, { fallback, approveNow: approveNow && !self, defaultPlan: selfPlan, forbidSelf: self });
  if (r.outcome === 'effective') {
    const reason = !r.skipped ? '' : fromRequests ? '需求单转的采购单：供应链审核需求单即可采购，提交即确认' : settings.approvalRules.purchase_order ? '未超过免确认门槛，提交即确认' : '';
    await approveLocked(tx, { ...po, status: 'submitted' }, actor, reason);
  }
}

/**
 * 新建采购单的请求摘要（操作编号核对用）。
 * 供应商采购、没带自购信息的，不把 8.2.13 加的 purchaseMethod、self 两个默认值算进去，与升级前的摘要一样：
 * 升级前提交、结果没确认的采购单升级后原样重提照旧认（8.2.13 Codex 审查后补）。
 */
export function poRequestHash(body: PoBodyParsed, meta: { action: string; approveNow: boolean }, opts: { backfillReceiptId?: number; deptConfirm?: boolean; sourcingEventId?: number } = {}) {
  const legacy = body.purchaseMethod === 'supplier' && body.self === null;
  return hashRequest({
    ...body,
    ...(legacy ? { purchaseMethod: undefined, self: undefined } : {}),
    ...meta,
    clientKey: undefined,
    backfill: opts.backfillReceiptId ?? null,
    deptConfirm: !!opts.deptConfirm,
    ...(opts.sourcingEventId ? { sourcingEventId: opts.sourcingEventId } : {}),
  });
}

/** 测试用：按页面原样提交的新建请求算摘要 */
export function poRequestHashOf(raw: unknown) {
  return poRequestHash(parse(PoBody, raw), parse(Meta, raw));
}

export async function createPo(
  deps: Deps,
  raw: unknown,
  actor: Actor,
  opts: {
    backfillReceiptId?: number;
    ip?: string;
    deptConfirm?: boolean;
    sourcingEventId?: number;
    /** 库管直接下单：编号按它自己的业务类型记，摘要是库管选的供应商与需求行（价格、数量由服务端算，重提时可能变了） */
    keeperOp?: { type: 'keeper_order'; requestHash: string };
  } = {},
) {
  const meta = parse(CreateInput, raw);
  const body = parse(PoBody, raw);
  if (meta.approveNow && !can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认采购单，请提交给负责人');
  assertNotFuture(body.orderDate, deps.config.timezone);
  if (body.expectedDate && body.expectedDate < body.orderDate) throw badRequest('预计到货日期不能早于下单日期');
  const requestHash = opts.keeperOp?.requestHash ?? poRequestHash(body, meta, opts);
  const opType = opts.keeperOp?.type ?? 'purchase_order';
  const findExisting = async (db: Db) => {
    const [row] = await db<{ opType: string; requestHash: string; refId: number }[]>`
      SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${meta.clientKey}`;
    if (!row) return null;
    if (row.opType !== opType || row.requestHash !== requestHash) {
      throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一张不同的单据，请刷新页面后重新填写');
    }
    return row.refId;
  };
  let poId: number;
  let replayed = false;
  try {
    const r = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockOpKey(tx, meta.clientKey);
      const existing = await findExisting(tx);
      if (existing) return { id: existing, replayed: true };
      if (opts.keeperOp) await assertNotFenced(tx, meta.clientKey, opts.keeperOp.type, () => conflict('OP_ABANDONED', '这次下单已确认作废，没有下；还要的话请重新点下单'));
      // 从询价单转（v0.7.29）：锁询价单一行、核对已定标（同一张询价单只转一张由唯一索引兜底）
      if (opts.sourcingEventId) {
        const [ev] = await tx<{ status: string }[]>`SELECT status FROM sourcing_events WHERE id = ${opts.sourcingEventId} FOR UPDATE`;
        if (!ev) throw notFound('询价单不存在');
        if (ev.status !== 'awarded') throw conflict('NOT_AWARDED', '询价单还没定标（或已撤销），不能转采购单');
      }
      const method = await checkMethod(tx, body);
      if (method.self && (opts.sourcingEventId || opts.backfillReceiptId)) throw unprocessable('SELF_NOT_ALLOWED', '询价单转的、补单的采购单要有供应商，不能选自购');
      const sup = method.supplierId ? await assertSupplier(tx, method.supplierId) : { defaultChannel: null };
      const ch = resolveChannel(await loadPurchaseRules(tx), body, sup.defaultChannel);
      if (body.contractId && method.supplierId) await assertContractForPo(tx, body.contractId, method.supplierId, body.orderDate);
      const lines = await prepareLines(tx, body, new Map());
      await checkRequestLinks(tx, null, lines, new Map(), actor, opts.sourcingEventId ?? null, !!opts.keeperOp);
      await checkImages(tx, lines);
      const settings = await loadInventorySettings(tx);
      const docNo = await nextDocNo(tx, 'purchase_order', 'CG', body.orderDate);
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO purchase_orders (doc_no, supplier_id, status, order_date, expected_date, note, price_basis, backfill,
                                     backfill_receipt_id, client_key, created_by, channel, channel_label, channel_note, sourcing_event_id,
                                     contract_id, contract_note, purchase_method, self_reason, self_reason_note, self_channel, self_handler_id,
                                     self_pay_method, self_bought_on)
        VALUES (${docNo}, ${method.supplierId}, 'draft', ${body.orderDate}, ${body.expectedDate}, ${body.note}, ${settings.priceBasis},
                ${!!opts.backfillReceiptId}, ${opts.backfillReceiptId ?? null}, ${meta.clientKey}, ${actor.id},
                ${ch.channel}, ${ch.channelLabel}, ${ch.channelNote}, ${opts.sourcingEventId ?? null},
                ${body.contractId ?? null}, ${body.contractNote ?? ''}, ${body.purchaseMethod}, ${method.self?.reason ?? null},
                ${method.self?.reasonNote ?? ''}, ${method.self?.channel ?? ''}, ${method.self?.handlerId ?? null},
                ${method.self?.payMethod ?? null}, ${method.self?.boughtOn ?? null})
        RETURNING id`;
      const newId = row!.id;
      await writeSelfReceipts(tx, newId, method.self);
      const total = await syncLines(tx, newId, lines, new Map());
      await tx`UPDATE purchase_orders SET total_cents = ${total} WHERE id = ${newId}`;
      await tx`
        INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id)
        VALUES (${meta.clientKey}, ${opType}, ${requestHash}, ${newId}, ${actor.id})`;
      await logApproval(tx, 'purchase_order', newId, 'create', actor.id, '', 1);
      if (meta.action === 'submit') await submitLocked(tx, await lockPo(tx, newId), actor, meta.approveNow, deps.config.timezone, opts.deptConfirm);
      await writeAudit(tx, {
        staffId: actor.id,
        action: 'purchase_order',
        targetType: 'purchase_order',
        targetId: newId,
        detail: { docNo, action: meta.action, backfill: !!opts.backfillReceiptId, deptConfirm: !!opts.deptConfirm },
        ip: opts.ip,
      });
      return { id: newId, replayed: false };
    });
    poId = r.id;
    replayed = r.replayed;
  } catch (error) {
    if (isUniqueViolation(error, 'idempotency_keys_pkey') || isUniqueViolation(error, 'purchase_orders_client_key_key')) {
      const existing = await findExisting(deps.sql);
      if (!existing) throw error;
      poId = existing;
      replayed = true;
    } else if (isUniqueViolation(error, 'purchase_orders_backfill_once')) {
      throw conflict('BACKFILL_EXISTS', '这张收货单已经有补单采购单');
    } else if (isUniqueViolation(error, 'purchase_orders_sourcing_once')) {
      throw conflict('SOURCING_ORDERED', '这张询价单已经转过采购单了（没撤回的那张），请在采购单里继续');
    } else {
      throw error;
    }
  }
  return { po: await getPo(deps.sql, poId), replayed };
}

/** 修改时的采购途径：传了按传的；没传保持原样（旧单据没记的按供应商的默认带上） */
async function channelForUpdate(tx: Tx, poId: number, body: { channel?: string; channelNote?: string }, supplierDefault: string | null): Promise<ChannelColumns> {
  const rules = await loadPurchaseRules(tx);
  if (body.channel !== undefined) return resolveChannel(rules, body, supplierDefault);
  const [cur] = await tx<{ channel: string | null; channelLabel: string | null; channelNote: string }[]>`
    SELECT channel, channel_label, channel_note FROM purchase_orders WHERE id = ${poId}`;
  if (cur?.channel) return { channel: cur.channel, channelLabel: cur.channelLabel ?? cur.channel, channelNote: body.channelNote ?? cur.channelNote };
  return resolveChannel(rules, { channelNote: body.channelNote }, supplierDefault);
}

/** 修改草稿 / 退回的采购单；已确认的采购单改关键内容时走改版（revise = true） */
export async function updatePo(deps: Deps, poId: number, raw: PoBodyInput & { action?: 'save' | 'submit'; approveNow?: boolean }, actor: Actor, revise = false) {
  const body = parse(PoBody, raw);
  const meta = parse(Meta, raw);
  if (meta.approveNow && !can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认采购单，请提交给负责人');
  assertNotFuture(body.orderDate, deps.config.timezone);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    let po = await lockPo(tx, poId);
    if (po.backfill) throw conflict('BACKFILL_LOCKED', '补单采购单按原收货单生成，不能修改；如有误请撤回后重新补单');
    const existing = await existingLines(tx, poId);
    const received = [...existing.values()].some((l) => l.receivedMilli > 0);
    if (revise) {
      if (po.status !== 'approved') throw conflict('INVALID_STATE', '只有已确认的采购单需要改版');
      if (received && (body.supplierId !== po.supplierId || body.purchaseMethod !== po.purchaseMethod)) throw unprocessable('PO_SUPPLIER_LOCKED', '已有收货的采购单不能更换供应商或采购方式');
      // 先保存当前版本，再回到待确认
      const snapshot = await getPo(tx, poId);
      await tx`
        INSERT INTO purchase_order_revisions (po_id, revision, snapshot, changed_by)
        VALUES (${poId}, ${po.revision}, ${tx.json({
          supplierName: snapshot.supplier?.name ?? partyLabel(null, snapshot.self),
          channel: snapshot.channel ? (snapshot.channel.note ? `${snapshot.channel.label} · ${snapshot.channel.note}` : snapshot.channel.label) : null,
          totalCents: snapshot.totalCents,
          lines: snapshot.lines.map((l) => ({
            materialName: l.materialName,
            spec: l.spec,
            purchaseQtyMilli: l.purchaseQtyMilli,
            purchaseUnit: l.purchaseUnit,
            priceCents: l.priceCents,
            amountCents: l.amountCents,
            imageIds: l.images.map((i) => i.id),
          })),
          // 自购的信息与票据（8.2.13 Codex 审查后补）：下面会换掉票据关联，旧版的凭证在这里留底
          self: snapshot.self
            ? {
                reason: snapshot.self.reason,
                reasonNote: snapshot.self.reasonNote,
                channel: snapshot.self.channel,
                handlerId: snapshot.self.handler.id,
                handlerName: snapshot.self.handler.name,
                payMethod: snapshot.self.payMethod,
                boughtOn: snapshot.self.boughtOn,
                receiptImageIds: snapshot.self.receiptImages.map((i) => i.id),
              }
            : null,
        } as never)}, ${actor.id})`;
      await tx`UPDATE purchase_orders SET status = 'returned', revision = revision + 1, updated_at = now() WHERE id = ${poId}`;
      po = { ...po, status: 'returned', revision: po.revision + 1 };
      // 发给供应商的订单确认、发货预告链接都作废（8.0.21 Codex 审查 beabd59 后补）：改完重新确认以后另发；
      // 改版前的确认留着，但只认当前版次的（迁移 152）。锁顺序与供应商回复相同：采购单 → 链接
      await tx`UPDATE supplier_links SET voided_by = ${actor.id}, voided_at = now() WHERE purchase_order_id = ${poId} AND voided_at IS NULL`;
      await logApproval(tx, 'purchase_order', poId, 'revise', actor.id, '', po.revision);
    } else if (po.status !== 'draft' && po.status !== 'returned') {
      throw conflict('INVALID_STATE', po.status === 'approved' ? '已确认的采购单请使用「改版」' : '采购单当前状态不能修改');
    }
    if (!revise && received && (body.supplierId !== po.supplierId || body.purchaseMethod !== po.purchaseMethod)) {
      throw unprocessable('PO_SUPPLIER_LOCKED', '已有收货的采购单不能更换供应商或采购方式');
    }
    const method = await checkMethod(tx, body);
    if (method.self && po.sourcingEventId !== null) throw unprocessable('SELF_NOT_ALLOWED', '询价单转的采购单要有供应商，不能选自购');
    const sup = method.supplierId ? await assertSupplier(tx, method.supplierId) : { defaultChannel: null };
    const ch = await channelForUpdate(tx, poId, body, sup.defaultChannel);
    // 挂的合同（v0.7.31）：不传保持原样，传 null 取消；挂着的合同仍要对得上（换了供应商、改了下单日也核对）
    const [cur] = await tx<{ contractId: number | null; contractNote: string }[]>`SELECT contract_id, contract_note FROM purchase_orders WHERE id = ${poId}`;
    const contractId = body.contractId === undefined ? (cur!.contractId === null ? null : Number(cur!.contractId)) : body.contractId;
    const contractNote = body.contractNote ?? cur!.contractNote;
    if (contractId !== null) {
      if (!method.supplierId) throw unprocessable('SELF_NO_CONTRACT', '自购没有供应商，不能挂采购合同');
      await assertContractForPo(tx, contractId, method.supplierId, body.orderDate);
    }
    const lines = await prepareLines(tx, body, existing);
    await checkRequestLinks(tx, poId, lines, existing, actor, po.sourcingEventId === null ? null : Number(po.sourcingEventId));
    await checkImages(tx, lines);
    const total = await syncLines(tx, poId, lines, existing);
    await tx`
      UPDATE purchase_orders SET supplier_id = ${method.supplierId}, order_date = ${body.orderDate}, expected_date = ${body.expectedDate},
             note = ${body.note}, total_cents = ${total}, channel = ${ch.channel}, channel_label = ${ch.channelLabel},
             channel_note = ${ch.channelNote}, contract_id = ${contractId}, contract_note = ${contractNote},
             purchase_method = ${body.purchaseMethod}, self_reason = ${method.self?.reason ?? null}, self_reason_note = ${method.self?.reasonNote ?? ''},
             self_channel = ${method.self?.channel ?? ''}, self_handler_id = ${method.self?.handlerId ?? null},
             self_pay_method = ${method.self?.payMethod ?? null}, self_bought_on = ${method.self?.boughtOn ?? null}, updated_at = now()
      WHERE id = ${poId}`;
    await writeSelfReceipts(tx, poId, method.self);
    // 按改后的采购方式提交（8.2.13 Codex 审查后补）：同一次请求里换了供应商采购 / 自购的，重读一次，不用改前的
    if (meta.action === 'submit' || revise) await submitLocked(tx, await lockPo(tx, poId), actor, meta.approveNow, deps.config.timezone);
  });
  return getPo(deps.sql, poId);
}

export async function submitPo(deps: Deps, poId: number, actor: Actor, approveNow: boolean) {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await submitLocked(tx, await lockPo(tx, poId), actor, approveNow, deps.config.timezone);
  });
  return getPo(deps.sql, poId);
}

/**
 * 自动补货的草稿自动提交（店主 2026-12-25，docs/DEPT_ASSETS.md 第 7.2 节，默认关）：只有提交就能生效、不用谁审批的才提交；
 * 要审批、到了询价门槛、供应商没准入的整个撤回，留着草稿等人看。返回提交成了没有。
 */
export async function submitPoIfFree(deps: Pick<Deps, 'sql' | 'config'>, poId: number, actor: Actor): Promise<boolean> {
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await submitLocked(tx, await lockPo(tx, poId), actor, false, deps.config.timezone);
      const [po] = await tx<{ status: string }[]>`SELECT status FROM purchase_orders WHERE id = ${poId}`;
      if (po?.status !== 'approved') throw conflict('NEEDS_APPROVAL', '要审批，留着草稿');
    });
    return true;
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return false;
    throw error;
  }
}

/** 同意（v0.7.30 起走审批中心）：同意的是当前这一级，最后一级同意后采购单确认（默认规则下一次就确认，与以前一样） */
export async function approvePo(deps: Deps, poId: number, actor: Actor, raw: unknown = {}) {
  const fence = parse(ApprovalFence, raw ?? {});
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const po = await lockPo(tx, poId);
    if (po.status === 'approved') return;
    if (po.status !== 'submitted') throw conflict('INVALID_STATE', '只有待确认的采购单可以确认');
    const step = await approveCurrent(tx, 'purchase_order', poId, { actor, timeZone: deps.config.timezone }, fence);
    if (step === 'final') await approveLocked(tx, po, actor, fence.comment);
  });
  return getPo(deps.sql, poId);
}

export async function returnPo(deps: Deps, poId: number, raw: unknown, actor: Actor) {
  const { reason, ...fence } = parse(ReturnInput, raw);
  await deps.sql.begin(async (tx) => {
    const po = await lockPo(tx, poId);
    if (po.status === 'returned') return;
    if (po.status !== 'submitted') throw conflict('INVALID_STATE', '只有待确认的采购单可以退回');
    await returnCurrent(tx, 'purchase_order', poId, { actor, timeZone: deps.config.timezone }, { ...fence, reason });
    await tx`UPDATE purchase_orders SET status = 'returned', returned_reason = ${reason}, updated_at = now() WHERE id = ${poId}`;
    await logApproval(tx, 'purchase_order', poId, 'return', actor.id, reason, po.revision);
  });
  return getPo(deps.sql, poId);
}

/**
 * 撤回：草稿、待确认、退回的采购单；已确认的只有「提交即确认、没经过人审批」的（需求单转的、没超过免确认门槛的，8.0.1 CG04），
 * 需求行回到未下单；人审批过的照旧只能关闭。都要还没有收货，也还没有报销、发票、三单放行（8.0.2 起待确认、退回的也核对：
 * 待确认的单也能登记发票，撤回了发票就挂在已撤回的单上）。
 * 返回不能撤回的原因（错误码与说明），能撤回返回 null；撤回时在采购单的锁里调用，详情页只读地调用（显示「撤回」按钮）。
 * 登记发票先对采购单加共享锁、锁住以后再核对状态，与这里串行；按采购单报销、三单放行也先锁采购单（8.0.2）。
 */
async function withdrawBlock(db: Db, poId: number): Promise<{ code: string; message: string } | null> {
  const [po] = await db<{ status: PoStatus; backfill: boolean; reviewed: number; used: number; receipts: number }[]>`
    SELECT p.status, p.backfill,
           -- 这一次提交有没有经过人审批：提交与建审批单在同一个事务里，审批单的提交时间与采购单的相同
           (SELECT count(*) FROM approval_requests a
             WHERE a.doc_kind = 'purchase_order' AND a.doc_id = p.id AND a.submitted_at >= p.submitted_at)::int AS reviewed,
           (SELECT count(*) FROM expense_claims WHERE purchase_order_id = p.id AND status NOT IN ('cancelled', 'voided'))::int
             + (SELECT count(*) FROM supplier_invoice_lines l JOIN supplier_invoices i ON i.id = l.invoice_id
                 WHERE l.purchase_order_id = p.id AND i.status = 'valid')::int
             + (SELECT count(*) FROM po_match_releases WHERE purchase_order_id = p.id)::int AS used,
           (SELECT count(*) FROM inv_docs WHERE purchase_order_id = p.id AND status <> 'cancelled')::int AS receipts
    FROM purchase_orders p WHERE p.id = ${poId}`;
  if (!po) return { code: 'NOT_FOUND', message: '采购单不存在' };
  if (po.status === 'approved') {
    if (po.backfill || po.reviewed > 0) return { code: 'INVALID_STATE', message: '已确认的采购单不能撤回；不再到货请关闭' };
  } else if (!['draft', 'submitted', 'returned'].includes(po.status)) {
    return { code: 'INVALID_STATE', message: '已确认的采购单不能撤回；不再到货请关闭' };
  }
  if (po.used > 0) {
    return {
      code: 'PO_IN_USE',
      message: po.status === 'approved' ? '这张采购单已经有报销、发票或三单放行，不能撤回；不再到货请关闭' : '这张采购单已经有发票、报销或三单放行，不能撤回；发票登错了请先作废发票',
    };
  }
  if (po.receipts > 0) return { code: 'PO_HAS_RECEIPTS', message: '这张采购单已有收货，不能撤回；请负责人确认后关闭' };
  return null;
}

export async function cancelPo(deps: Deps, poId: number, raw: unknown, actor: Actor) {
  const { reason } = parse(ReasonInput, raw);
  await deps.sql.begin(async (tx) => {
    const po = await lockPo(tx, poId);
    if (po.status === 'cancelled') return;
    const block = await withdrawBlock(tx, poId);
    if (block) throw conflict(block.code, block.message);
    // 系统建的草稿（自动补货，8.0.20）：等人确认的东西，能编制采购单的人都可以撤掉——别人编的照旧只能本人或负责人撤（合并前 Codex 审查 35d8b16）
    const [creator] = await tx<{ system: boolean }[]>`SELECT system FROM staff WHERE id = ${po.createdBy}`;
    const systemDraft = po.status === 'draft' && creator?.system === true;
    if (!can(actor, 'inventory.approve') && po.createdBy !== actor.id && !systemDraft) throw forbidden('只能撤回自己创建的采购单');
    await tx`UPDATE purchase_orders SET status = 'cancelled', returned_reason = ${reason}, updated_at = now() WHERE id = ${poId}`;
    await closeApproval(tx, 'purchase_order', poId, actor);
    await logApproval(tx, 'purchase_order', poId, 'cancel', actor.id, reason, po.revision);
  });
  return getPo(deps.sql, poId);
}

/** 关闭：剩余未到的数量不再收货（例如供应商缺货），已收货与货款不受影响 */
/** 关闭原因类别（8.2.32 R2）：拒收不合格-按实收结束只能从明细行的「按实收关闭」关（带上拒收记录） */
const CloseInput = ReasonInput.extend({ kind: z.enum(['out_of_stock', 'demand_cancelled', 'other'], '关闭原因类别不对；拒收不合格请在明细行点「按实收关闭」').optional() });

/**
 * 在锁住采购单一行的事务里关单（「关闭」与 8.2.32「按实收关闭」共用）：要已确认、没有未生效的收货单。
 * 返回 false 表示已经是关闭（重复关不报错）。
 */
export async function closePoLocked(tx: Tx, po: PoRow, reason: string, kind: PoCloseKind | null, actor: Actor): Promise<boolean> {
  if (po.status === 'closed') return false;
  if (po.status !== 'approved') throw conflict('INVALID_STATE', '只有已确认的采购单可以关闭');
  const [pending] = await tx<{ n: number }[]>`
    SELECT count(*) AS n FROM inv_docs WHERE purchase_order_id = ${po.id} AND status IN ('draft', 'submitted', 'returned')`;
  if (pending!.n > 0) throw conflict('PO_PENDING_RECEIPTS', '这张采购单还有未生效的收货单，请先处理');
  await tx`
    UPDATE purchase_orders SET status = 'closed', closed_by = ${actor.id}, closed_at = now(), close_reason = ${reason}, close_kind = ${kind}, updated_at = now()
    WHERE id = ${po.id}`;
  await logApproval(tx, 'purchase_order', po.id, 'close', actor.id, reason, po.revision);
  return true;
}

export async function closePo(deps: Deps, poId: number, raw: unknown, actor: Actor) {
  const { reason, kind } = parse(CloseInput, raw);
  await deps.sql.begin(async (tx) => {
    const po = await lockPo(tx, poId);
    await closePoLocked(tx, po, reason, kind ?? null, actor);
  });
  return getPo(deps.sql, poId);
}

/**
 * 按直接收货单（迁移 029 以前）或急采生成补单采购单（数量、价格取自收货单，不再入库或计款）。
 * dept：急采由本部门的部门申购补单并自己确认（#19，v0.7.11）。
 */
/**
 * 补采购单：给没有采购单的收货单（急采、v0.7.11 以前的收货）按实收数量与价格生成采购单。
 * 急采的补单（8.0.1 起只由采购补，CG05）提交即确认：急采已经按金额分级审批过，补单与急采逐行对得上（approveLocked 核对）。
 */
export async function backfillPo(deps: Deps, raw: unknown, actor: Actor, ip?: string) {
  const input = parse(z.object({ receiptDocId: id, clientKey: z.uuid(), approveNow: z.boolean().default(false), note: z.string().trim().max(200).default('') }), raw);
  const [rc] = await deps.sql<
    { id: number; docType: string; status: string; supplierId: number; docDate: string; purchaseOrderId: number | null; docNo: string; urgent: boolean; departmentId: number | null }[]
  >`
    SELECT d.id, d.doc_type, d.status, d.supplier_id, d.doc_date, d.purchase_order_id, d.doc_no, d.urgent, w.department_id
    FROM inv_docs d LEFT JOIN warehouses w ON w.id = d.warehouse_id WHERE d.id = ${input.receiptDocId}`;
  if (!rc || rc.docType !== 'receipt') throw notFound('收货单不存在');
  if ((await deps.sql`SELECT 1 FROM gf_petty_receipts WHERE receipt_id=${rc.id}`).length) throw conflict('GF_PETTY_LINKED', '负责人自购已审批并关联原打款，不再补采购单');
  if (rc.urgent && input.approveNow) throw badRequest('急采的补单提交即确认，不用再选「提交并确认」');
  if (rc.status !== 'confirmed') throw unprocessable('BACKFILL_SOURCE_INVALID', '只有已生效的收货单可以补采购单');
  if (rc.purchaseOrderId) throw unprocessable('BACKFILL_LINKED', '这张收货单已关联采购单');
  const lines = await deps.sql<{ materialId: number; qtyMilli: number; factorMilli: number; priceCents: number; purchaseUnit: string }[]>`
    SELECT material_id, qty_milli, factor_milli, price_cents, purchase_unit FROM inv_doc_lines WHERE doc_id = ${rc.id} AND qty_milli > 0 ORDER BY line_no`;
  if (lines.length === 0) throw unprocessable('BACKFILL_EMPTY', '这张收货单没有合格实收，不需要补单');
  const poLines = lines.map((l) => {
    const packs = toPurchaseQty(l.qtyMilli, l.factorMilli);
    if (packs === null) throw unprocessable('BACKFILL_UNIT', '收货数量不是整包装，无法自动补单，请手工建采购单');
    return { materialId: l.materialId, purchaseQtyMilli: packs, priceCents: l.priceCents, note: '' };
  });
  return createPo(
    deps,
    {
      clientKey: input.clientKey,
      supplierId: rc.supplierId,
      orderDate: rc.docDate,
      note: input.note || `${rc.urgent ? '急采补单' : '补单'}：${rc.docNo}`,
      lines: poLines,
      action: 'submit',
      approveNow: input.approveNow,
    },
    actor,
    { backfillReceiptId: rc.id, ip, deptConfirm: rc.urgent },
  );
}

// ───────────────────────── 路由 ─────────────────────────

const ListQuery = z.object({
  status: z.string().max(16).optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  /** 采购方式（8.2.13）：收货时按供应商采购 / 自购在服务端筛 */
  method: z.enum(PURCHASE_METHODS).optional(),
  q: z.string().trim().max(32).optional(),
  open: z.enum(['1']).optional(),
  // 8.2.12（R2）：排序与翻页（每页 300 张）
  sort: z.enum(PO_SORTS).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
});

export function registerPurchasingRoutes(app: FastifyInstance, deps: Deps) {
  // 拒收后处理（8.2.32 R2）：要求补发 / 按实收关闭
  registerPoRejectRoutes(app, deps);
  const { sql } = deps;
  const poId = (req: FastifyRequest) => parse(idParam, req.params).id;

  app.get('/api/purchase-orders', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const q = parse(ListQuery, req.query);
    return listPos(sql, { ...q, open: q.open === '1' });
  });
  // 自购的经办人候选（8.2.13）：在职员工，只给名字
  app.get(
    '/api/purchase-orders/self-handlers',
    { preHandler: guard('inventory.read') },
    async () => sql<{ id: number; name: string }[]>`SELECT id, display_name AS name FROM staff WHERE active AND NOT system ORDER BY display_name`,
  );
  app.get('/api/purchase-orders/by-key/:key', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const { key } = parse(z.object({ key: z.uuid() }), req.params);
    const [row] = await sql<{ id: number }[]>`SELECT id FROM purchase_orders WHERE client_key = ${key}`;
    return row ? { found: true, po: await getPo(sql, row.id) } : { found: false };
  });
  app.get('/api/purchase-orders/:id', { preSerialization: poPriceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const id = poId(req);
    // 8.1.10：补单采购单的急采要补合同时写着期限（CK19）
    return { ...(await getPo(sql, id)), contractDue: await poContractDue(sql, id, deps.config.timezone) };
  });
  // 编制采购单时实时比价：按物料当前包装与当前价格口径
  app.get('/api/purchase-baseline', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const { materialId } = parse(z.object({ materialId: z.coerce.number().int().positive() }), req.query);
    const [m] = await sql<{ purchaseUnit: string; purchaseFactorMilli: number }[]>`SELECT purchase_unit, purchase_factor_milli FROM materials WHERE id = ${materialId}`;
    if (!m) throw notFound('物料不存在');
    const basis = (await loadInventorySettings(sql)).priceBasis;
    const baseline = await priceBaseline(sql, { materialId, purchaseUnit: m.purchaseUnit, factorMilli: m.purchaseFactorMilli, priceBasis: basis }, { onOrBefore: todayIn(deps.config.timezone) });
    return { baseline, priceBasis: basis };
  });

  app.post('/api/purchase-orders', { preHandler: guard('purchase.manage') }, async (req, reply) => {
    const r = await createPo(deps, req.body, req.actor, { ip: req.ip });
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
  app.post('/api/purchase-orders/backfill', { preHandler: guard('purchase.manage') }, async (req, reply) => {
    const r = await backfillPo(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
  app.put('/api/purchase-orders/:id', { preHandler: guard('purchase.manage') }, async (req) => updatePo(deps, poId(req), req.body as PoBodyInput, req.actor));
  app.post('/api/purchase-orders/:id/revise', { preHandler: guard('purchase.manage') }, async (req) => updatePo(deps, poId(req), req.body as PoBodyInput, req.actor, true));
  app.post('/api/purchase-orders/:id/submit', { preHandler: guard('purchase.manage') }, async (req) => {
    const { approveNow } = parse(z.object({ approveNow: z.boolean().default(false) }), req.body ?? {});
    return submitPo(deps, poId(req), req.actor, approveNow);
  });
  app.post('/api/purchase-orders/:id/approve', { preHandler: guard('inventory.approve') }, async (req) => approvePo(deps, poId(req), req.actor, req.body ?? {}));
  app.post('/api/purchase-orders/:id/return', { preHandler: guard('inventory.approve') }, async (req) => returnPo(deps, poId(req), req.body, req.actor));
  app.post('/api/purchase-orders/:id/cancel', { preHandler: guard('purchase.manage') }, async (req) => cancelPo(deps, poId(req), req.body, req.actor));
  app.post('/api/purchase-orders/:id/close', { preHandler: guard('inventory.read') }, async (req) => {
    if (!can(req.actor, 'purchase.manage') && !can(req.actor, 'inventory.approve')) throw forbidden();
    return closePo(deps, poId(req), req.body, req.actor);
  });
}

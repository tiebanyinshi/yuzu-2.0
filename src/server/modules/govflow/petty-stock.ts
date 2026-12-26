// 41：事务顺序见调用方。只记 ERP 收货、部门小仓流水、原打款冲抵，不发起第二次采购审批或报销。
import { z } from 'zod';
import type { Tx } from '../../db';
import type { Actor } from '../../lib/context';
import { conflict, forbidden, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { currentStoreId } from '../../lib/store-context';
import { advanceRows, pettyBalance } from '../expenses';
import { applyMove, departmentWarehouse, loadInventorySettings, lockDeptWarehouse, lockMaterials, attachReceiptPhotos, nextReceiptNo } from '../inventory/index';
import { lockDeptUses, useSummary } from '../petty-uses';
import { storeTimeZone } from '../../lib/dates';
import { loadSettings } from '../settings';
import type { DocRow } from './engine';
import { currentDelivery, lockOriginalAdvance, verifyStore } from './petty-delivery';
import { closeReceipt } from './advances';
import { assertInvoiceFree } from './petty-invoice';

const line = z.object({
  materialId: z.number().int().positive(),
  qty: z.number().int().positive().max(100000),
  amountCents: z.number().int().positive().max(100_000_000),
  directUse: z.boolean().default(false),
  unit: z.string().trim().min(1).max(8),
  expiresOn: z.iso.date().optional(),
});
export const AcceptInput = z.object({
  clientKey: z.uuid(),
  actualCents: z.number().int().positive('实际金额要大于 0').max(100_000_000),
  invoiceNo: z.string().trim().max(40).default(''),
  stockIn: z.literal(true, '验收要同时办部门小仓入库'),
  note: z.string().trim().max(200).default(''),
  deliveryId: z.number().int().positive().optional(),
  lines: z.array(line).min(1).max(100).optional(),
  photoImageIds: z.array(z.number().int().positive()).max(30).default([]),
});
type Input = z.infer<typeof AcceptInput>;

export async function checkAcceptance(tx: Tx, doc: DocRow, input: Input, actor: Actor) {
  const hash = hashRequest({ store: currentStoreId(), id: doc.id, actor: actor.id, input });
  const prior = doc.payload.acceptance as (Input & { acceptorId: number; requestHash?: string }) | undefined;
  if (prior) {
    if (prior.clientKey !== input.clientKey) throw conflict('GF_ACCEPTED', '已经验收过了');
    const same = prior.requestHash
      ? prior.requestHash === hash
      : prior.actualCents === input.actualCents && prior.invoiceNo === input.invoiceNo && (prior.note ?? '') === input.note && !input.lines && !input.deliveryId && !input.photoImageIds.length;
    if (prior.acceptorId !== actor.id || !same) throw conflict('IDEMPOTENCY_CONFLICT', '验收编号、人员或内容与原记录不符');
    return null;
  }
  const [other] = await tx`SELECT 1 FROM gf_docs WHERE doc_type='petty_purchase' AND payload#>>'{acceptance,clientKey}'=${input.clientKey} LIMIT 1`;
  if (other) throw conflict('IDEMPOTENCY_CONFLICT', '该编号已经验收另一事项');
  return hash;
}

async function saveOffset(tx: Tx, id: number, actor: Actor, invoiceNo: string, key: string, clientKey: string, day: string) {
  const [saved] = await tx`INSERT INTO gf_petty_offsets(doc_id,invoice_no,invoice_key,offset_date,created_by,client_key,request_hash)
    VALUES (${id},${invoiceNo},${key},${day},${actor.id},${clientKey},${hashRequest({ id, invoiceNo, staffId: actor.id })})
    ON CONFLICT DO NOTHING RETURNING doc_id`;
  if (!saved) throw conflict('IDEMPOTENCY_CONFLICT', '发票、事项或操作编号已冲抵过，请核对原单');
}

export async function acceptStock(tx: Tx, doc: DocRow, input: Input, actor: Actor, day: string, requestHash: string) {
  if (!doc.payload.selfPurchase) {
    if (input.lines || input.deliveryId || input.photoImageIds.length) throw unprocessable('GF_STEP', '这些收货明细只能随负责人自购单提交');
    if (input.invoiceNo) await assertInvoiceFree(tx, input.invoiceNo, 'petty');
    return {};
  }
  const delivery = await currentDelivery(tx, doc, actor.id);
  if (delivery.id !== input.deliveryId) throw conflict('GF_MOVED', '收货指派已变，请刷新后核对');
  await verifyStore(tx, doc);
  const lines = input.lines;
  if (!lines || lines.reduce((n, l) => n + l.qty, 0) > Number(doc.payload.qty) || lines.reduce((n, l) => n + l.amountCents, 0) !== input.actualCents)
    throw unprocessable('GF_STOCK_LINES', '请核对实收明细，件数不得超过申请，行金额之和须等于实付金额');
  if (new Set(lines.map((l) => l.materialId)).size !== lines.length) throw unprocessable('GF_STOCK_LINES', '同一物料请合并填写');
  await lockDeptUses(tx, doc.departmentId!);
  const advance = await lockOriginalAdvance(tx, doc, delivery.advanceId, day);
  const [row] = await advanceRows(tx, { ids: [delivery.advanceId] });
  const balance = pettyBalance(row!, day, 0);
  const dept = await useSummary(tx, storeTimeZone(), doc.departmentId!);
  if (dept.availableCents < input.actualCents || balance.outstandingCents - balance.pendingCents < input.actualCents)
    throw conflict('GF_PETTY_FUNDS', '原打款可用余额不足，请经办人核对打款和待冲抵金额');
  if (input.invoiceNo && input.invoiceNo.length < 4) throw unprocessable('GF_INVOICE', '请填完整发票号或留空后补');
  const invoiceKey = input.invoiceNo ? await assertInvoiceFree(tx, input.invoiceNo, 'petty') : null;
  const wh = await departmentWarehouse(tx, doc.departmentId!);
  if (!wh?.active) throw unprocessable('GF_STOCK_STORE', '申请门店未开通该部门小仓或部门已停用');
  if (!(await loadInventorySettings(tx)).directReceipt) throw unprocessable('DIRECT_RECEIPT_OFF', '门店未开启无采购单入库，请联系库存负责人核对');
  const { receiptPhotosMin } = await loadSettings(tx);
  if (new Set(input.photoImageIds).size < receiptPhotosMin) throw unprocessable('RECEIPT_PHOTOS_REQUIRED', `验收请上传至少 ${receiptPhotosMin} 张照片`);
  // 供应商以经审批的原单为准。自由文本自购保留商户名，不建虚构供应商。
  const supplierId = typeof doc.payload.supplierId === 'number' ? doc.payload.supplierId : null;
  if (supplierId) {
    const [supplier] = await tx`SELECT id FROM suppliers WHERE id=${supplierId} AND active FOR SHARE`;
    if (!supplier) throw unprocessable('SUPPLIER_INACTIVE', '请先核对原供应商状态');
  }
  const docNo = await nextReceiptNo(tx, day);
  const [receipt] = await tx<{ id: number }[]>`INSERT INTO inv_docs
      (doc_no,doc_type,status,doc_date,warehouse_id,department_id,supplier_id,amount_cents,note,price_basis,
       direct,no_po,settlement,gf_delivery_id,created_by,submitted_by,submitted_at,confirmed_by,confirmed_at)
    VALUES (${docNo},'receipt','confirmed',${day},${wh.id},${doc.departmentId},${supplierId},${input.actualCents},
      ${`负责人自购 ${doc.bizNo} · ${String(doc.payload.supplierName)} · 原备用金 ${advance.docNo}`.slice(0, 200)},'含税实付',
      true,true,'cash',${delivery.id},${doc.createdBy},${doc.createdBy},now(),${actor.id},now()) RETURNING id`;
  const receiptId = receipt!.id;
  await attachReceiptPhotos(tx, receiptId, input.photoImageIds, actor);
  const ids = lines.map((l) => l.materialId);
  const mats = await lockMaterials(tx, lines);
  await lockDeptWarehouse(tx, wh.id);
  const extra = await tx<{ id: number; purchaseUnit: string; expiryTracked: boolean }[]>`SELECT id,purchase_unit,expiry_tracked FROM materials WHERE id IN ${tx(ids)}`;
  const received = [];
  for (const [idx, l] of lines.entries()) {
    const m = mats.get(l.materialId)!;
    const details = extra.find((x) => x.id === m.id)!;
    if (!m.active || !m.tracked || m.inventoryUnit !== l.unit) throw conflict('GF_STOCK_MATERIAL', '物料已停用、未跟踪库存或单位已变化，请重新核对');
    if ((details.expiryTracked && !l.expiresOn) || (l.expiresOn && l.expiresOn < day)) throw unprocessable('GF_STOCK_EXPIRY', `请核对「${m.name}」有效期`);
    const qtyMilli = l.qty * 1000;
    const price = Number((BigInt(l.amountCents) * BigInt(m.purchaseFactorMilli) + BigInt(qtyMilli / 2)) / BigInt(qtyMilli));
    const [item] = await tx<{ id: number }[]>`INSERT INTO inv_doc_lines
      (doc_id,line_no,material_id,qty_milli,inventory_unit,purchase_unit,factor_milli,entered_qty_milli,entered_unit,delivered_milli,rejected_milli,price_cents,amount_cents,expires_on)
      VALUES (${receiptId},${idx + 1},${m.id},${qtyMilli},${m.inventoryUnit},${details.purchaseUnit},${m.purchaseFactorMilli},${qtyMilli},${m.inventoryUnit},${qtyMilli},0,${price},${l.amountCents},${l.expiresOn ?? null}) RETURNING id`;
    const ref = { docId: receiptId, lineId: item!.id, docDate: day, operatorId: actor.id, warehouseId: wh.id, warehouseName: wh.name };
    await applyMove(tx, m, qtyMilli, { ...ref, moveType: 'receipt', valueCents: l.amountCents });
    const directUse = l.directUse || m.counterUse;
    if (directUse) await applyMove(tx, m, -qtyMilli, { ...ref, moveType: 'direct_use' });
    received.push({ ...l, name: m.name, directUse });
  }
  await tx`INSERT INTO gf_petty_receipts(doc_id,delivery_id,receipt_id,advance_id,amount_cents,created_by,client_key,request_hash)
    VALUES (${doc.id},${delivery.id},${receiptId},${delivery.advanceId},${input.actualCents},${actor.id},${input.clientKey},${requestHash})`;
  if (invoiceKey) await saveOffset(tx, doc.id, actor, input.invoiceNo, invoiceKey, input.clientKey, day);
  return { receiptId, receiptNo: docNo, warehouse: wh.name, lines: received, advanceNo: advance.docNo, offsetOn: invoiceKey ? day : null };
}

export async function fillPettyInvoice(tx: Tx, doc: DocRow, actor: Actor, invoiceNo: string, clientKey: string | undefined, day: string) {
  const old = doc.payload.acceptance as { invoiceNo: string; receiptId?: number; invoiceClientKey?: string; invoiceBy?: number };
  if (old.receiptId) {
    if (!clientKey) throw unprocessable('GF_INVOICE_KEY', '请刷新页面后再补票');
    await verifyStore(tx, doc);
  }
  if (old.invoiceNo) {
    if (old.invoiceNo === invoiceNo && (!clientKey || (old.invoiceClientKey === clientKey && old.invoiceBy === actor.id))) return false;
    throw conflict('GF_INVOICED', '已有发票，不能覆盖原冲抵记录');
  }
  if (doc.archivedAt || doc.withdrawnAt || !doc.backfillOpen) throw conflict('GF_STEP', '此单不在待补票状态');
  if (clientKey) {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`gf_fill:${clientKey}`},0))`;
    const [prior] = await tx`SELECT 1 FROM gf_docs WHERE doc_type='petty_purchase' AND payload#>>'{acceptance,invoiceClientKey}'=${clientKey} LIMIT 1`;
    if (prior) throw conflict('IDEMPOTENCY_CONFLICT', '该编号已经用于另一张单的补票');
  }
  if (old.receiptId) {
    await lockDeptUses(tx, doc.departmentId!);
    const [r] = await tx`SELECT 1 FROM gf_petty_receipts r JOIN petty_advances a ON a.id=r.advance_id
      WHERE r.doc_id=${doc.id} AND r.store_id=${currentStoreId()} AND a.status='active' AND a.department_id=${doc.departmentId} FOR UPDATE OF a`;
    if (!r) throw forbidden('请核对原验收和备用金打款');
  }
  const key = await assertInvoiceFree(tx, invoiceNo, 'petty');
  if (old.receiptId) await saveOffset(tx, doc.id, actor, invoiceNo, key, clientKey!, day);
  const acceptance = { ...old, invoiceNo, invoiceBy: actor.id, invoiceClientKey: clientKey ?? null, offsetOn: old.receiptId ? day : null };
  await tx`UPDATE gf_docs SET payload=payload||${tx.json({ acceptance } as never)},backfill_open=false,version=version+1,updated_at=now() WHERE id=${doc.id}`;
  if (old.receiptId) await closeReceipt(tx, doc.id, actor.id);
  return true;
}

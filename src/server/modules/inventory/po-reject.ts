// 拒收以后的两条路（8.2.32 R2，店主 2026-11-29《yuzu ERP 采购链路优化 · 开发需求文档》，docs/V8232_PROCUREMENT.md 第 7 节）：
//   · 要求补发：这一行还没处理的拒收（拒收 − 收货时记的待补 − 处理过的）记一条 reissue_requested，这部分重新算「未到」、照常按单收货；
//     给供应商留一条系统留言（采购单的「供应商确认与发货」与供应商打开的订单确认 / 发货预告链接里看得到），采购单经办记录加一条「要求补发」。
//   · 按实收关闭：这张采购单各行还没处理的拒收都记一条 closed_as_rejected，再走原来的关单（closePoLocked），
//     关闭原因类别「拒收不合格-按实收结束」，原因带上拒收摘要与关联收货单号；关了就不能再收货、不能再要求补发。
//   · 货款不变：只记处理，不碰收货单；应付与三单匹配照旧按合格实收 × 单价。
// 加锁：操作编号的咨询锁（与「确认作废」串行，业务类型 po_reject_followup）→ 采购单一行（FOR UPDATE，与收货生效、关单同一把）
// → 在锁里重算拒收待处理；页面带上看到的待处理数量，变了就拒绝（REJECT_CHANGED），不把别人刚收的拒收一起处理掉。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can } from '@shared/permissions';
import type { PoLineBreakdown } from '@shared/purchasing';
import { formatQty } from '@shared/quantity';
import { guard } from '../../auth/guard';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { conflict, forbidden, notFound } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { idParam, parse } from '../../lib/validate';
import { erpOpAbandoned } from '../erp-ops';
import { logApproval, setTxTimeouts } from './common';
import { poLineBreakdowns } from './po-breakdown';
import { closePoLocked, getPo, lockPo } from './purchasing';

const Input = z.object({
  clientKey: z.uuid('缺少操作编号，请刷新页面后重试'),
  /** 页面上看到的这一行拒收待处理数量（库存单位）：变了就拒绝，请刷新再看 */
  expectedQtyMilli: z.number().int().positive().max(1_000_000_000_000),
  note: z.string().trim().max(200).default(''),
});

interface LineInfo {
  id: number;
  lineNo: number;
  materialName: string;
  inventoryUnit: string;
  baseQtyMilli: number;
}

/** 在锁住采购单以后：各行的拒收状态（与详情同一个算法） */
async function lineStates(db: Db, poId: number, status: string): Promise<{ lines: LineInfo[]; states: Map<number, PoLineBreakdown> }> {
  const lines = await db<LineInfo[]>`
    SELECT pl.id, pl.line_no, m.name AS material_name, pl.inventory_unit, pl.base_qty_milli
    FROM purchase_order_lines pl JOIN materials m ON m.id = pl.material_id WHERE pl.po_id = ${poId} ORDER BY pl.line_no`;
  const ls = lines.map((l) => ({ ...l, id: Number(l.id), baseQtyMilli: Number(l.baseQtyMilli) }));
  return { lines: ls, states: await poLineBreakdowns(db, status, ls) };
}

const supplierMessage = (l: LineInfo, b: PoLineBreakdown) => {
  const reasons = [...new Set(b.receipts.filter((r) => b.reject.pendingReceipts.some((p) => p.id === r.id)).flatMap((r) => (r.rejectReason ? r.rejectReason.split('、') : [])))];
  return `请补发不合格数量：${l.materialName} ${formatQty(b.reject.pendingMilli)} ${l.inventoryUnit}，原因：${reasons.join('、') || '未写'}，关联 ${b.reject.pendingReceipts.map((r) => r.docNo).join('、')}`;
};

async function insertFollowUp(
  tx: Tx,
  a: { poId: number; lineId: number; kind: 'reissue_requested' | 'closed_as_rejected'; b: PoLineBreakdown; message: string; note: string; key: string; actorId: number },
) {
  const receipt = a.b.reject.pendingReceipts.at(-1)!;
  await tx`
    INSERT INTO po_line_reject_followups (po_id, po_line_id, kind, qty_milli, receipt_doc_id, summary, supplier_message, note, client_key, created_by)
    VALUES (${a.poId}, ${a.lineId}, ${a.kind}, ${a.b.reject.pendingMilli}, ${receipt.id}, ${a.b.reject.pendingSummary.slice(0, 500)}, ${a.message.slice(0, 500)},
            ${a.note}, ${a.key}, ${a.actorId})`;
}

async function runFollowUp(deps: Deps, poId: number, lineId: number, kind: 'reissue_requested' | 'closed_as_rejected', raw: unknown, actor: Actor, ip?: string) {
  if (!can(actor, 'purchase.manage') && !can(actor, 'inventory.approve')) throw forbidden('拒收后处理要采购经办或负责人');
  const input = parse(Input, raw);
  const requestHash = hashRequest({ op: 'po_reject_followup', kind, poId, lineId, ...input, clientKey: undefined });
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, input.clientKey);
    const [done] = await tx<{ opType: string; requestHash: string }[]>`SELECT op_type, request_hash FROM idempotency_keys WHERE key = ${input.clientKey}`;
    if (done) {
      if (done.opType !== 'po_reject_followup' || done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一笔内容不同的拒收处理');
      return;
    }
    await assertNotFenced(tx, input.clientKey, 'po_reject_followup', erpOpAbandoned);
    const po = await lockPo(tx, poId);
    if (po.status === 'closed') throw conflict('REJECT_PO_CLOSED', `采购单 ${po.docNo} 已关闭：剩下的不再收货，不能再要求补发`);
    if (po.status !== 'approved') throw conflict('INVALID_STATE', `采购单 ${po.docNo} 不在已确认状态，不能处理拒收`);
    const { lines, states } = await lineStates(tx, poId, po.status);
    const line = lines.find((l) => l.id === lineId);
    if (!line) throw notFound('采购单没有这一行');
    const b = states.get(lineId)!;
    if (b.reject.pendingMilli <= 0) throw conflict('REJECT_NONE', `「${line.materialName}」没有拒收待处理的数量`);
    if (b.reject.pendingMilli !== input.expectedQtyMilli)
      throw conflict('REJECT_CHANGED', `「${line.materialName}」的拒收待处理变了（现在 ${formatQty(b.reject.pendingMilli)} ${line.inventoryUnit}），请刷新后再看`);
    if (kind === 'reissue_requested') {
      const message = supplierMessage(line, b);
      await insertFollowUp(tx, { poId, lineId, kind, b, message, note: input.note, key: input.clientKey, actorId: actor.id });
      await logApproval(tx, 'purchase_order', poId, 'reissue_request', actor.id, `${message}${input.note ? `（${input.note}）` : ''}`.slice(0, 500), po.revision);
    } else {
      // 按实收关闭：各行还没处理的拒收一起记上（关单是整张单的事）
      const summaries: string[] = [];
      for (const l of lines) {
        const s = states.get(l.id)!;
        if (s.reject.pendingMilli <= 0) continue;
        await insertFollowUp(tx, { poId, lineId: l.id, kind, b: s, message: '', note: input.note, key: input.clientKey, actorId: actor.id });
        summaries.push(s.reject.pendingSummary);
      }
      const reason = `拒收不合格-按实收结束：${summaries.join('；')}`.slice(0, 200);
      await closePoLocked(tx, po, reason, 'rejected', actor);
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'po_reject_followup',
      targetType: 'purchase_order',
      targetId: poId,
      detail: { docNo: po.docNo, kind, line: line.lineNo, qtyMilli: b.reject.pendingMilli, summary: b.reject.pendingSummary },
      ip,
    });
    await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'po_reject_followup', ${requestHash}, ${poId}, ${actor.id})`;
  });
  return getPo(deps.sql, poId);
}

export function registerPoRejectRoutes(app: FastifyInstance, deps: Deps) {
  const LineParams = idParam.extend({ lineId: z.coerce.number().int().positive() });
  // 与关闭采购单同一组：采购经办或负责人（在函数里核对）
  app.post('/api/purchase-orders/:id/lines/:lineId/reject-reissue', { preHandler: guard('inventory.read') }, async (req) => {
    const p = parse(LineParams, req.params);
    return runFollowUp(deps, p.id, p.lineId, 'reissue_requested', req.body, req.actor, req.ip);
  });
  app.post('/api/purchase-orders/:id/lines/:lineId/close-as-rejected', { preHandler: guard('inventory.read') }, async (req) => {
    const p = parse(LineParams, req.params);
    return runFollowUp(deps, p.id, p.lineId, 'closed_as_rejected', req.body, req.actor, req.ip);
  });
}

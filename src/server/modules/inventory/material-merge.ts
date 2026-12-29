// 把旧货入库新建的物料并到已有物料（店主 2026-12-24，docs/OLD_STOCK.md 第 5 节）：采购补资料时发现「其实已有」。
//   · 各仓的结存一出一进（调出、调入单，写明是合并），原来那样停用、记下并到了哪一样，以后不能再收发、再启用；
//   · 新物品补齐资料走平时的「编辑物料」（material-save.ts），小类、参考价、供应商填齐就不再算待补，这里不管。
// 权限与编辑物料一样（维护 SKU 与供应商档案）。
// 锁：操作编号的咨询锁（与「确认作废」串行）→ 两样物料（id 升序）→ 有结存的仓（共享锁，id 升序）→ 单号。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CENTRAL_WAREHOUSE_ID, INV_DOC_META } from '@shared/inventory';
import { sameUnit, type MaterialMergeResult } from '@shared/old-stock';
import { fitsDecimals, formatQty } from '@shared/quantity';
import type { Db, Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { conflict, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { replyOnce } from '../../lib/replies';
import { nextDocNo, withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { applyMove, lockDeptWarehouse, lockMaterials, logApproval, warehouseInfo, type LockedMaterial } from './common';
import { settleHolds } from './holds';

const MergeInput = z.object({ clientKey: z.uuid('操作编号格式不正确'), intoId: z.number('请选要并到的物品').int().positive() });

/** 还没办完的单据、还在用的配方等：并走以后它们会对不上，先列出来让人处理 */
async function mergeBlockers(db: Db, id: number): Promise<string[]> {
  const rows = await db<{ label: string }[]>`
    SELECT label FROM (
      SELECT 1 AS k, '库存单据 ' || d.doc_no AS label FROM inv_docs d
        WHERE d.status IN ('draft', 'submitted', 'returned', 'awaiting_supplier') AND EXISTS (SELECT 1 FROM inv_doc_lines l WHERE l.doc_id = d.id AND l.material_id = ${id})
      UNION ALL SELECT 2, '采购单 ' || p.doc_no FROM purchase_orders p
        WHERE p.status IN ('draft', 'submitted', 'returned', 'approved') AND EXISTS (SELECT 1 FROM purchase_order_lines l WHERE l.po_id = p.id AND l.material_id = ${id})
      UNION ALL SELECT 3, '需求单 ' || r.doc_no FROM purchase_requests r
        WHERE (r.status IN ('submitted', 'returned') AND (EXISTS (SELECT 1 FROM purchase_request_lines l WHERE l.request_id = r.id AND l.material_id = ${id})
                 OR EXISTS (SELECT 1 FROM purchase_request_lines l JOIN request_line_stock ls ON ls.request_line_id = l.id WHERE l.request_id = r.id AND ls.substitute_material_id = ${id})))
           OR (r.status = 'approved' AND EXISTS (
                 SELECT 1 FROM purchase_request_lines l WHERE l.request_id = r.id AND l.material_id = ${id}
                   AND NOT EXISTS (SELECT 1 FROM purchase_order_line_requests x JOIN purchase_order_lines pl ON pl.id = x.po_line_id JOIN purchase_orders po ON po.id = pl.po_id
                                   WHERE x.request_line_id = l.id AND po.status <> 'cancelled')
                   AND NOT EXISTS (SELECT 1 FROM request_line_stops st WHERE st.request_line_id = l.id AND st.status = 'approved')))
      UNION ALL SELECT 4, '询价单 ' || e.doc_no FROM sourcing_events e
        WHERE e.status <> 'cancelled' AND NOT EXISTS (SELECT 1 FROM purchase_orders p WHERE p.sourcing_event_id = e.id AND p.status <> 'cancelled')
          AND EXISTS (SELECT 1 FROM sourcing_lines l WHERE l.event_id = e.id AND l.material_id = ${id})
      UNION ALL SELECT 5, '调拨单 ' || t.transfer_no FROM stock_transfers t
        WHERE t.status = 'in_transit' AND EXISTS (SELECT 1 FROM stock_transfer_lines l WHERE l.transfer_id = t.id AND l.material_id = ${id})
      UNION ALL SELECT 6, '退库申请 ' || r.return_no FROM dept_returns r
        WHERE r.status = 'submitted' AND EXISTS (SELECT 1 FROM dept_return_lines l WHERE l.return_id = r.id AND l.material_id = ${id})
      UNION ALL SELECT 7, '合同 ' || c.contract_no FROM contracts c
        WHERE c.status IN ('approved', 'signed', 'archived') AND EXISTS (SELECT 1 FROM contract_lines l WHERE l.revision_id = c.current_revision_id AND l.material_id = ${id})
      UNION ALL SELECT 8, '配方「' || i.name || '」' FROM item_recipes r JOIN service_items i ON i.id = r.item_id
        WHERE r.status = 'active' AND EXISTS (SELECT 1 FROM item_recipe_lines l WHERE l.recipe_id = r.id AND l.material_id = ${id})
      UNION ALL SELECT 9, '成本卡 ' || c.card_no FROM cost_cards c
        WHERE c.voided_at IS NULL AND c.issue_id IS NULL AND EXISTS (SELECT 1 FROM cost_card_lines l WHERE l.card_id = c.id AND l.material_id = ${id})
      UNION ALL SELECT 10, '采购商城 ' || k.sku_code FROM mall_skus k WHERE k.material_id = ${id} AND k.status <> 'disabled'
      UNION ALL SELECT 11, '赠品券「' || t.name || '」' FROM coupon_templates t WHERE t.gift_material_id = ${id} AND t.active
      UNION ALL SELECT 12, '部门入库 ' || b.inbound_no FROM dept_inbounds b
        WHERE b.status = 'submitted' AND EXISTS (SELECT 1 FROM dept_inbound_lines l WHERE l.inbound_id = b.id AND l.material_id = ${id})
      UNION ALL SELECT 13, '盘点 ' || c.count_no FROM stock_counts c
        WHERE c.status NOT IN ('submitted', 'cancelled') AND EXISTS (SELECT 1 FROM stock_count_entries l WHERE l.count_id = c.id AND l.material_id = ${id})
      UNION ALL SELECT 14, '报销单 ' || c.doc_no FROM expense_claims c
        WHERE c.status IN ('draft', 'submitted', 'returned') AND EXISTS (SELECT 1 FROM expense_claim_lines l WHERE l.claim_id = c.id AND l.material_id = ${id})
      UNION ALL SELECT 15, w.name || '的最低数量' FROM dept_minimums d JOIN warehouses w ON w.id = d.warehouse_id WHERE d.material_id = ${id}
      -- 换过配方也要等旧物料扣完。任务已认领、尚未办完的事件仍是 pending，合并后原物料不能再启用。
      UNION ALL SELECT 16, '用料与扣料里的待扣料' WHERE EXISTS (SELECT 1 FROM stock_usage_events WHERE material_id = ${id} AND state = 'pending')
    ) x ORDER BY k, label LIMIT 6`;
  return rows.map((r) => r.label);
}

/** 一个仓一出一进：转出按现在的成本；有成本的按转出金额进，没有成本的按对方的平均成本记 */
async function moveBetween(tx: Tx, o: { mergeId: number; date: string; note: string; warehouseId: number; qtyMilli: number; from: LockedMaterial; into: LockedMaterial }, actor: Actor) {
  const warehouseName = (await warehouseInfo(tx, o.warehouseId))?.name;
  let outCost = 0;
  for (const kind of ['transfer_out', 'transfer_in'] as const) {
    const m = kind === 'transfer_out' ? o.from : o.into;
    const docNo = await nextDocNo(tx, `inv_${kind}`, INV_DOC_META[kind].prefix, o.date);
    const [doc] = await tx<{ id: number }[]>`
      INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, warehouse_id, note, material_merge_id, created_by, submitted_by, submitted_at, confirmed_by, confirmed_at)
      VALUES (${docNo}, ${kind}, 'confirmed', ${o.date}, ${o.warehouseId}, ${o.note}, ${o.mergeId}, ${actor.id}, ${actor.id}, now(), ${actor.id}, now())
      RETURNING id`;
    const docId = Number(doc!.id);
    const [line] = await tx<{ id: number }[]>`
      INSERT INTO inv_doc_lines (doc_id, line_no, material_id, qty_milli, inventory_unit, purchase_unit, factor_milli)
      VALUES (${docId}, 1, ${m.id}, ${o.qtyMilli}, ${m.inventoryUnit}, ${m.inventoryUnit}, 1000) RETURNING id`;
    await applyMove(tx, m, kind === 'transfer_out' ? -o.qtyMilli : o.qtyMilli, {
      moveType: kind,
      docId,
      lineId: Number(line!.id),
      docDate: o.date,
      operatorId: actor.id,
      warehouseId: o.warehouseId,
      warehouseName,
      valueCents: kind === 'transfer_in' && outCost > 0 ? outCost : null,
    });
    if (kind === 'transfer_out') {
      const [mv] = await tx<{ costCents: number | null }[]>`SELECT cost_cents FROM stock_moves WHERE doc_id = ${docId}`;
      outCost = Math.abs(Number(mv?.costCents ?? 0));
    }
    await logApproval(tx, 'inv_doc', docId, 'create', actor.id, o.note);
    await logApproval(tx, 'inv_doc', docId, 'submit', actor.id);
  }
}

interface MergeSide {
  fromOldStock: boolean;
  mergedIntoId: number | null;
}

export async function mergeMaterial(deps: Deps, fromId: number, raw: unknown, actor: Actor, ip?: string): Promise<MaterialMergeResult> {
  const input = parse(MergeInput, raw);
  const op = { key: input.clientKey, type: 'material_merge', requestHash: hashRequest({ op: 'material_merge', fromId, intoId: input.intoId }), staffId: actor.id } as const;
  const r = await withTx(deps.sql, async (tx) => {
    const prior = await claimOp(tx, op);
    if (prior !== null) return { id: prior, replayed: true };
    if (fromId === input.intoId) throw unprocessable('MERGE_SELF', '不能并到它自己');
    // 以前并到这一样上的也一起指到新的那一样，和两样物料一次按 id 锁齐
    const earlier = (await tx<{ id: number }[]>`SELECT id FROM materials WHERE merged_into_id = ${fromId}`).map((x) => ({ materialId: Number(x.id) }));
    const mats = await lockMaterials(tx, [{ materialId: fromId }, { materialId: input.intoId }, ...earlier]);
    const from = mats.get(fromId)!;
    const into = mats.get(input.intoId)!;
    const [side] = await tx<MergeSide[]>`SELECT old_stock_id IS NOT NULL AS from_old_stock, merged_into_id FROM materials WHERE id = ${fromId}`;
    if (side!.mergedIntoId !== null) throw conflict('ALREADY_MERGED', `「${from.name}」已经并到别的物品了，请刷新后看一下`);
    if (!side!.fromOldStock) throw unprocessable('MERGE_NOT_ALLOWED', `「${from.name}」不是旧货入库时新建的，不能合并`);
    if (!from.active) throw unprocessable('MATERIAL_INACTIVE', `「${from.name}」已停用，不用再合并`);
    if (!into.active || !into.tracked) throw unprocessable('MATERIAL_INACTIVE', `「${into.name}」已停用或不记库存，不能并过去`);
    if (!sameUnit(from.inventoryUnit, into.inventoryUnit)) {
      throw unprocessable('MERGE_UNIT', `库存单位不一样：「${from.name}」按${from.inventoryUnit}、「${into.name}」按${into.inventoryUnit}，不能直接合并`);
    }
    const blockers = await mergeBlockers(tx, fromId);
    if (blockers.length) {
      const list = blockers.slice(0, 5).join('、') + (blockers.length > 5 ? ' 等' : '');
      throw unprocessable('MERGE_IN_USE', `「${from.name}」还用在：${list}。请先办完，或改成「${into.name}」，再合并`, { blockers });
    }
    const depts = await tx<{ warehouseId: number; stockMilli: number }[]>`
      SELECT warehouse_id, stock_milli FROM warehouse_stock WHERE material_id = ${fromId} AND stock_milli > 0 ORDER BY warehouse_id`;
    const places = [
      ...(from.stockMilli > 0 ? [{ warehouseId: CENTRAL_WAREHOUSE_ID, stockMilli: from.stockMilli }] : []),
      ...depts.map((d) => ({ warehouseId: Number(d.warehouseId), stockMilli: Number(d.stockMilli) })),
    ].sort((a, b) => a.warehouseId - b.warehouseId);
    for (const p of places) {
      if (!fitsDecimals(p.stockMilli, into.decimals)) {
        throw unprocessable('MERGE_DECIMALS', `「${into.name}」的数量最多 ${into.decimals} 位小数，现有 ${formatQty(p.stockMilli)} ${from.inventoryUnit}并不过去：请先在它的档案里加小数位`);
      }
    }
    if (into.counterUse && depts.length) {
      throw unprocessable('MERGE_COUNTER_USE', `「${into.name}」是台面日耗品、部门小仓不留结存，「${from.name}」在部门小仓里还有：请先登记耗用或退回总仓，再合并`);
    }
    for (const p of places) await lockDeptWarehouse(tx, p.warehouseId);
    const moved = places.reduce((sum, p) => sum + p.stockMilli, 0);
    const [merge] = await tx<{ id: number }[]>`
      INSERT INTO material_merges (client_key, from_id, into_id, moved_milli, created_by) VALUES (${input.clientKey}, ${fromId}, ${input.intoId}, ${moved}, ${actor.id}) RETURNING id`;
    const mergeId = Number(merge!.id);
    const date = todayIn(deps.config.timezone);
    const note = `物品合并：${from.code}「${from.name}」并到 ${into.code}「${into.name}」`.slice(0, 200);
    for (const p of places) await moveBetween(tx, { mergeId, date, note, warehouseId: p.warehouseId, qtyMilli: p.stockMilli, from, into }, actor);
    // 对方没写库位的，带上旧货入库时写的
    await tx`UPDATE materials m SET location = f.location, updated_at = now() FROM materials f WHERE m.id = ${input.intoId} AND f.id = ${fromId} AND m.location = '' AND f.location <> ''`;
    await tx`UPDATE materials SET active = false, merged_into_id = ${input.intoId}, updated_at = now() WHERE id = ${fromId} OR merged_into_id = ${fromId}`;
    await settleHolds(tx, [fromId, input.intoId], { cause: 'stock', actorId: actor.id });
    await saveErpOp(tx, op, mergeId);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'old_stock',
      targetType: 'material',
      targetId: fromId,
      detail: { op: 'merge', mergeId, from: { code: from.code, name: from.name }, into: { id: into.id, code: into.code, name: into.name }, movedMilli: moved },
      ip,
    });
    return { id: mergeId, replayed: false };
  });
  const [row] = await deps.sql<{ id: number; movedMilli: number; intoId: number; code: string; name: string }[]>`
    SELECT g.id, g.moved_milli, m.id AS into_id, m.code, m.name FROM material_merges g JOIN materials m ON m.id = g.into_id WHERE g.id = ${r.id}`;
  return { merge: { id: Number(row!.id), movedMilli: Number(row!.movedMilli) }, into: { id: Number(row!.intoId), code: row!.code, name: row!.name }, replayed: r.replayed };
}

export function registerMaterialMergeRoutes(app: FastifyInstance, deps: Deps) {
  app.post('/api/inventory/materials/:id/merge', { preHandler: guard('inventory.master') }, async (req, reply) =>
    replyOnce(reply, await mergeMaterial(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip)),
  );
}

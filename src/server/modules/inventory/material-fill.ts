// 待补资料（店主 2026-12-24，docs/OLD_STOCK.md 第 4 节）：旧货入库时系统里没有、自动建的临时物料，采购二选一：
//   · 新物品，补齐资料：临时编号换成正式的 SKU 编码，填分类、采购包装、参考价、供应商；库存不变，不记货款；
//   · 其实已有，合并过去：各仓的结存一出一进（调出、调入单，写明是合并），临时物料停用、记下并到了哪一样，以后不能再收发、再启用。
// 有「维护物料」或「采购管理」权限的都能做（采购岗位默认没有前者）。要填参考价，所以还要看得到单价。
// 锁：补资料只锁物料一行；合并 = 操作编号的咨询锁（与「确认作废」串行）→ 两样物料（id 升序）→ 有结存的仓（共享锁）→ 单号。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { INV_DOC_META } from '@shared/inventory';
import { isTempCode, sameUnit, type MaterialMergeResult } from '@shared/old-stock';
import { fitsDecimals, formatQty } from '@shared/quantity';
import type { Db, Tx } from '../../db';
import { guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { conflict, forbidden, isUniqueViolation, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { nextDocNo, setTxTimeouts } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { erpOpAbandoned } from '../erp-ops';
import { applyMove, lockDeptWarehouse, lockMaterials, logApproval, warehouseInfo, type LockedMaterial } from './common';
import { getMaterial } from './master';
import { canSeePrices, priceGuard } from './price-guard';

const FillInput = z.object({
  code: z
    .string()
    .trim()
    .min(1, '请填 SKU 编码')
    .max(16, 'SKU 编码最多 16 个字')
    .refine((v) => !isTempCode(v), '请填正式的 SKU 编码，不能还是临时编号'),
  name: z.string().trim().min(1, '请填名称').max(40, '名称最多 40 个字'),
  specification: z.string().trim().max(80, '规格最多 80 个字').default(''),
  category: z.string().trim().min(1, '请选分类').max(16, '分类最多 16 个字'),
  purchaseUnit: z.string().trim().min(1, '请填采购单位').max(8, '采购单位最多 8 个字'),
  purchaseFactorMilli: z.number('请填换算数量').int('换算数量最多 3 位小数').positive('换算数量必须大于 0').max(1_000_000_000),
  refPriceCents: z.number('请填参考价').int('参考价最多两位小数').positive('参考价必须大于 0').max(100_000_000),
  defaultSupplierId: z.number('请选供应商').int().positive(),
});
const MergeInput = z.object({ clientKey: z.uuid('操作编号格式不正确'), intoId: z.number('请选要并到的物品').int().positive() });

interface Filled {
  code: string;
  name: string;
  specification: string;
  category: string;
  purchaseUnit: string;
  purchaseFactorMilli: number;
  refPriceCents: number | null;
  defaultSupplierId: number | null;
}

export async function fillMaterialInfo(deps: Deps, materialId: number, raw: unknown, actor: Actor, ip?: string): Promise<void> {
  if (!canSeePrices(actor)) throw forbidden('补资料要填参考价，当前账号看不到单价');
  const f = parse(FillInput, raw);
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const [m] = await tx<(Filled & { infoPending: boolean; active: boolean; oldStockId: number | null; mergedIntoId: number | null; inventoryUnit: string; decimals: number })[]>`
        SELECT code, name, specification, category, purchase_unit, purchase_factor_milli, ref_price_cents, default_supplier_id,
               info_pending, active, old_stock_id, merged_into_id, inventory_unit, decimals
        FROM materials WHERE id = ${materialId} FOR UPDATE`;
      if (!m) throw notFound('物料不存在');
      if (!m.infoPending) {
        // 没收到回音又点一次：已经是这样的照常返回；别人先补了、先并走了的说清楚
        const same = (Object.keys(f) as (keyof Filled)[]).every((k) => m[k] === f[k]);
        if (same && m.oldStockId !== null) return;
        throw conflict('INFO_NOT_PENDING', m.mergedIntoId === null ? `「${m.name}」的资料已经有人补好了，请刷新后看一下` : `「${m.name}」已经并到别的物料了，请刷新后看一下`);
      }
      if (!m.active) throw unprocessable('MATERIAL_INACTIVE', `「${m.name}」已停用（那次旧货入库冲销了），不用再补`);
      if (!fitsDecimals(f.purchaseFactorMilli, m.decimals)) throw unprocessable('FACTOR_DECIMALS', `1 ${f.purchaseUnit}等于多少${m.inventoryUnit}，最多 ${m.decimals} 位小数`);
      if (f.purchaseUnit === m.inventoryUnit && f.purchaseFactorMilli !== 1000) throw unprocessable('FACTOR_SAME_UNIT', `采购单位和库存单位都是「${m.inventoryUnit}」，换算要填 1`);
      const [supplier] = await tx<{ name: string; active: boolean }[]>`SELECT name, active FROM suppliers WHERE id = ${f.defaultSupplierId}`;
      if (!supplier) throw unprocessable('SUPPLIER_NOT_FOUND', '供应商不存在，请刷新后重新选择');
      if (!supplier.active) throw unprocessable('SUPPLIER_INACTIVE', `供应商「${supplier.name}」已停用`);
      await tx`
        UPDATE materials SET code = ${f.code}, name = ${f.name}, specification = ${f.specification}, category = ${f.category}, purchase_unit = ${f.purchaseUnit},
               purchase_factor_milli = ${f.purchaseFactorMilli}, ref_price_cents = ${f.refPriceCents}, default_supplier_id = ${f.defaultSupplierId},
               info_pending = false, updated_at = now()
        WHERE id = ${materialId}`;
      await writeAudit(tx, { staffId: actor.id, action: 'old_stock', targetType: 'material', targetId: materialId, detail: { op: 'fill', from: { code: m.code, name: m.name }, ...f }, ip });
    });
  } catch (error) {
    if (isUniqueViolation(error, 'materials_code_key')) throw conflict('CODE_EXISTS', `编码 ${f.code} 已经有物料在用：是同一样的话，请选「其实已有，合并过去」`);
    throw error;
  }
}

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
      UNION ALL SELECT 8, '配方「' || i.name || '」' FROM item_recipes r JOIN consumption_items i ON i.id = r.item_id
        WHERE r.retired_at IS NULL AND EXISTS (SELECT 1 FROM item_recipe_lines l WHERE l.recipe_id = r.id AND l.material_id = ${id})
      UNION ALL SELECT 9, '成本卡 ' || c.card_no FROM cost_cards c
        WHERE c.voided_at IS NULL AND c.issue_id IS NULL AND EXISTS (SELECT 1 FROM cost_card_lines l WHERE l.card_id = c.id AND l.material_id = ${id})
      UNION ALL SELECT 10, '采购商城 ' || k.sku_code FROM mall_skus k WHERE k.material_id = ${id} AND k.status <> 'disabled'
      UNION ALL SELECT 11, '赠品券「' || t.name || '」' FROM coupon_templates t WHERE t.gift_material_id = ${id} AND t.active
    ) x ORDER BY k, label LIMIT 6`;
  return rows.map((r) => r.label);
}

/** 一个仓一出一进：转出按现在的成本；临时物料有成本的按转出金额进，没有成本的按对方的平均成本记 */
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

export async function mergeMaterial(deps: Deps, fromId: number, raw: unknown, actor: Actor, ip?: string): Promise<MaterialMergeResult> {
  const input = parse(MergeInput, raw);
  const requestHash = hashRequest({ op: 'material_merge', fromId, intoId: input.intoId });
  const r = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, input.clientKey);
    const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`
      SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${input.clientKey}`;
    if (seen) {
      if (seen.opType !== 'material_merge' || seen.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次合并，请刷新页面后重试');
      return { id: Number(seen.refId), replayed: true };
    }
    await assertNotFenced(tx, input.clientKey, 'material_merge', erpOpAbandoned);
    if (fromId === input.intoId) throw unprocessable('MERGE_SELF', '不能并到它自己');
    const mats = await lockMaterials(tx, [fromId, input.intoId]);
    const from = mats.get(fromId)!;
    const into = mats.get(input.intoId)!;
    const flags = new Map(
      (await tx<{ id: number; infoPending: boolean }[]>`SELECT id, info_pending FROM materials WHERE id IN ${tx([fromId, input.intoId])}`).map((x) => [x.id, x.infoPending]),
    );
    if (!flags.get(fromId)) throw conflict('INFO_NOT_PENDING', `「${from.name}」的资料已经有人补好了，不能再合并；请刷新后看一下`);
    if (!from.active) throw unprocessable('MATERIAL_INACTIVE', `「${from.name}」已停用（那次旧货入库冲销了），不用再合并`);
    if (flags.get(input.intoId)) throw unprocessable('MERGE_INTO_PENDING', `「${into.name}」的资料也还没补，请并到已经建好档的物品`);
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
    const places = [...(from.stockMilli > 0 ? [{ warehouseId: 1, stockMilli: from.stockMilli }] : []), ...depts].sort((a, b) => a.warehouseId - b.warehouseId);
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
    await tx`UPDATE materials SET active = false, info_pending = false, merged_into_id = ${input.intoId}, merged_at = now(), updated_at = now() WHERE id = ${fromId}`;
    await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${input.clientKey}, 'material_merge', ${requestHash}, ${mergeId}, ${actor.id})`;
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
  return { merge: { id: row!.id, movedMilli: row!.movedMilli }, into: { id: row!.intoId, code: row!.code, name: row!.name }, replayed: r.replayed };
}

export function registerMaterialFillRoutes(app: FastifyInstance, deps: Deps) {
  const fill = guardAny('inventory.master', 'purchase.manage');
  app.post('/api/inventory/materials/:id/fill-info', { preHandler: fill, preSerialization: priceGuard }, async (req) => {
    const { id } = parse(idParam, req.params);
    await fillMaterialInfo(deps, id, req.body, req.actor, req.ip);
    return getMaterial(deps.sql, id, deps.config.timezone);
  });
  app.post('/api/inventory/materials/:id/merge', { preHandler: fill }, async (req, reply) => {
    const r = await mergeMaterial(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip);
    if (!r.replayed) reply.code(201);
    return r;
  });
}

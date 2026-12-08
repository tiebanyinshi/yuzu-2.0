// 库存入库优化（店主 2026-12-07《库存入库功能优化需求说明》，docs/INBOUND.md）：收货行的仓库与货架位置核对、按货架看库存。
//
// 货架位置只是一段说明文字，写这一行入库的东西放在哪（店主 2026-12-08：不建货架档案，IB3），记在 inv_doc_lines.shelf（迁移 950）。
// 出库、盘点、调拨不记货架（需求「不改出库流程」），所以「这个货架上现在有多少」是按先进先出推算的只读数（IB6）：
// 这个仓现有的结存从最近的一次入库往前分给各次入库填的货架位置，分不到的（期初、盘盈、调入等没填货架的入库）算「未填货架」。
// 不另记账、不加锁、不影响成本。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CENTRAL_WAREHOUSE_ID } from '@shared/inventory';
import type { ShelfStockRow } from '@shared/inbound';
import type { Db } from '../../db';
import { guard } from '../../auth/guard';
import type { Deps } from '../../lib/context';
import { unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';

const StockQuery = z.object({
  warehouseId: z.coerce.number().int().positive('请选择仓库'),
});

/**
 * 收货单保存时逐行核对仓库与货架位置（IB4、IB5）：仓库要是这张单进的仓；收货页交上来的每一行（带了 shelf 这一项的）货架位置必填。
 * 台账导入与没带这一项的旧接口调用不要求。返回逐行的问题（行号从 1 起），调用方合在一起报，不只报第一行。
 */
export function receiptLineProblems(warehouseId: number, lines: readonly { warehouseId: number | null; shelf?: string }[]): { row: number; message: string }[] {
  const problems: { row: number; message: string }[] = [];
  lines.forEach((l, i) => {
    const row = i + 1;
    if (l.warehouseId !== null && l.warehouseId !== warehouseId) problems.push({ row, message: '仓库与这张单进的仓不一致' });
    else if (l.shelf !== undefined && l.shelf === '') problems.push({ row, message: '没填货架位置' });
  });
  return problems;
}

/** 逐行的问题合成一句（P03：列出错误行号，整单不保存） */
export function rowProblemsError(problems: readonly { row: number; message: string }[]) {
  const rows = [...new Set(problems.map((p) => p.row))].sort((a, b) => a - b);
  const text = problems.map((p) => `第 ${p.row} 行${p.message}`).join('；');
  return unprocessable('RECEIPT_LINE_INVALID', `第 ${rows.join('、')} 行有问题，整单没有保存：${text}`, { rows, problems });
}

/**
 * 按货架看库存（IB6，只读推算）：这个仓每样物料现有的结存，从最近的一次入库往前分给各次入库填的货架位置；
 * 冲销了的单不算，分不到的记「未填货架」（shelf 为空字符串）。同一物料同一个位置合成一行；合计 = 这个仓的结存。
 */
export async function shelfStock(db: Db, warehouseId: number): Promise<ShelfStockRow[]> {
  const central = warehouseId === CENTRAL_WAREHOUSE_ID;
  const balances = central
    ? await db<{ materialId: number; stockMilli: number }[]>`SELECT id AS material_id, stock_milli FROM materials WHERE stock_milli > 0`
    : await db<{ materialId: number; stockMilli: number }[]>`SELECT material_id, stock_milli FROM warehouse_stock WHERE warehouse_id = ${warehouseId} AND stock_milli > 0`;
  if (balances.length === 0) return [];
  const alloc = await db<{ materialId: number; shelf: string; qtyMilli: number }[]>`
    WITH bal AS (
      SELECT * FROM unnest(${balances.map((b) => Number(b.materialId))}::bigint[], ${balances.map((b) => Number(b.stockMilli))}::bigint[]) AS t (material_id, stock_milli)
    ), inb AS (
      SELECT sm.material_id, coalesce(l.shelf, '') AS shelf, sm.qty_delta_milli AS q,
             sum(sm.qty_delta_milli) OVER (PARTITION BY sm.material_id ORDER BY sm.id DESC) AS cum
      FROM stock_moves sm
      JOIN inv_docs d ON d.id = sm.doc_id
      LEFT JOIN inv_doc_lines l ON l.id = sm.doc_line_id
      WHERE sm.warehouse_id = ${warehouseId} AND sm.qty_delta_milli > 0 AND sm.move_type <> 'void' AND d.status <> 'voided'
        AND sm.material_id IN (SELECT material_id FROM bal)
    )
    SELECT i.material_id, i.shelf, sum(greatest(0, least(i.q, b.stock_milli - (i.cum - i.q))))::bigint AS qty_milli
    FROM inb i JOIN bal b USING (material_id)
    WHERE b.stock_milli > i.cum - i.q
    GROUP BY i.material_id, i.shelf`;
  const merged = new Map<string, ShelfStockRow>();
  const assigned = new Map<number, number>();
  const add = (materialId: number, shelf: string, qty: number) => {
    const key = `${materialId}\u0000${shelf}`;
    const cur = merged.get(key);
    if (cur) cur.qtyMilli += qty;
    else merged.set(key, { materialId, shelf, qtyMilli: qty });
  };
  for (const a of alloc) {
    const qty = Number(a.qtyMilli);
    if (qty <= 0) continue;
    const mid = Number(a.materialId);
    assigned.set(mid, (assigned.get(mid) ?? 0) + qty);
    add(mid, a.shelf, qty);
  }
  // 入库记录分不完的（期初以前的老结存等）记在「未填货架」
  for (const b of balances) {
    const mid = Number(b.materialId);
    const rest = Number(b.stockMilli) - (assigned.get(mid) ?? 0);
    if (rest > 0) add(mid, '', rest);
  }
  return [...merged.values()].sort((x, y) => x.materialId - y.materialId || x.shelf.localeCompare(y.shelf));
}

export function registerInboundRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/inventory/shelf-stock', { preHandler: guard('inventory.read') }, async (req) => {
    const q = parse(StockQuery, req.query);
    return shelfStock(sql, q.warehouseId);
  });
}

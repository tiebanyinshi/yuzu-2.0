// 货架档案与按货架看库存（店主 2026-12-07《库存入库功能优化需求说明》，docs/INBOUND.md）。
//
// 货架属于一个仓；收货行入到哪个货架记在 inv_doc_lines.shelf_id（迁移 930）。出库、盘点、调拨不记货架（需求「不改出库流程」），
// 所以「这个货架上现在有多少」是按先进先出推算的只读数（IB6）：这个仓现有的结存从最近的一次入库往前分到各次入库的货架，
// 分不到的（期初、盘盈、调入等没记货架的入库）算「未指定货架」。不另记账、不加锁、不影响成本。
//
// 锁（docs/LOCKING.md 第 3 节「货架档案」）：新增只插入一行（同仓同编码的唯一索引兜底）；改名、停用、启用只锁那一个货架（FOR UPDATE）；
// 收货单保存时对选到的货架加共享锁核对在用（docs.ts 的 prepare），与停用串行。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CENTRAL_WAREHOUSE_ID } from '@shared/inventory';
import { SHELF_CODE_MAX, SHELF_NAME_MAX, type Shelf, type ShelfStockRow } from '@shared/inbound';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { idParam, parse } from '../../lib/validate';
import { listWarehouses } from './reports';

const ShelfInput = z.object({
  warehouseId: z.number().int().positive('请选择仓库'),
  code: z.string('请填写货架编码').trim().min(1, '请填写货架编码').max(SHELF_CODE_MAX, `货架编码最多 ${SHELF_CODE_MAX} 个字`),
  name: z.string().trim().max(SHELF_NAME_MAX, `货架说明最多 ${SHELF_NAME_MAX} 个字`).default(''),
});
const ShelfUpdate = z.object({
  code: z.string('请填写货架编码').trim().min(1, '请填写货架编码').max(SHELF_CODE_MAX, `货架编码最多 ${SHELF_CODE_MAX} 个字`),
  name: z.string().trim().max(SHELF_NAME_MAX, `货架说明最多 ${SHELF_NAME_MAX} 个字`).default(''),
  active: z.boolean(),
});
const ListQuery = z.object({
  warehouseId: z.coerce.number().int().positive().optional(),
  all: z.enum(['0', '1']).optional(),
});
const StockQuery = z.object({
  warehouseId: z.coerce.number().int().positive('请选择仓库'),
  shelfId: z.coerce.number().int().positive().optional(),
});

/** 货架档案：按仓、编码排；all = 连停用的一起 */
export async function listShelves(db: Db, f: { warehouseId?: number; all?: boolean } = {}): Promise<Shelf[]> {
  const rows = await db<Omit<Shelf, 'warehouseName'>[]>`
    SELECT id, warehouse_id, code, name, active FROM warehouse_shelves
    WHERE true ${f.warehouseId ? db`AND warehouse_id = ${f.warehouseId}` : db``} ${f.all ? db`` : db`AND active`}
    ORDER BY warehouse_id, active DESC, code, id`;
  const names = new Map((await listWarehouses(db)).map((w) => [w.id, w.name]));
  return rows.map((r) => ({ ...r, id: Number(r.id), warehouseId: Number(r.warehouseId), warehouseName: names.get(Number(r.warehouseId)) ?? '' }));
}

/**
 * 收货单保存时核对每一行的货架（IB4、IB5）：货架要属于这张单进的仓、在用；这个仓有在用的货架时每行必选。
 * 对选到的货架加共享锁（与停用串行）。返回逐行的问题（行号从 1 起），调用方合在一起报，不只报第一行。
 */
export async function checkReceiptShelves(
  tx: Tx | Db,
  warehouseId: number,
  lines: readonly { shelfId: number | null; warehouseId: number | null }[],
  o: { required: boolean },
): Promise<{ shelfIds: (number | null)[]; problems: { row: number; message: string }[] }> {
  const ids = [...new Set(lines.map((l) => l.shelfId).filter((v): v is number => v !== null))].sort((a, b) => a - b);
  const picked = ids.length
    ? await tx<{ id: number; warehouseId: number; code: string; active: boolean }[]>`
        SELECT id, warehouse_id, code, active FROM warehouse_shelves WHERE id IN ${tx(ids)} ORDER BY id FOR SHARE`
    : [];
  const byId = new Map(picked.map((s) => [Number(s.id), { ...s, warehouseId: Number(s.warehouseId) }]));
  let hasShelves = false;
  if (o.required) {
    const [row] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM warehouse_shelves WHERE warehouse_id = ${warehouseId} AND active`;
    hasShelves = (row?.n ?? 0) > 0;
  }
  const problems: { row: number; message: string }[] = [];
  lines.forEach((l, i) => {
    const row = i + 1;
    if (l.warehouseId !== null && l.warehouseId !== warehouseId) {
      problems.push({ row, message: '仓库与这张单进的仓不一致' });
      return;
    }
    if (l.shelfId === null) {
      if (hasShelves) problems.push({ row, message: '未选货架' });
      return;
    }
    const s = byId.get(l.shelfId);
    if (!s) problems.push({ row, message: '货架不存在' });
    else if (s.warehouseId !== warehouseId) problems.push({ row, message: `货架「${s.code}」不属于所选仓库` });
    else if (!s.active) problems.push({ row, message: `货架「${s.code}」已停用` });
  });
  return { shelfIds: lines.map((l) => l.shelfId), problems };
}

/** 逐行的问题合成一句（P03：列出错误行号，整单不保存） */
export function rowProblemsError(problems: readonly { row: number; message: string }[]) {
  const rows = [...new Set(problems.map((p) => p.row))].sort((a, b) => a - b);
  const text = problems.map((p) => `第 ${p.row} 行${p.message}`).join('；');
  return unprocessable('RECEIPT_LINE_INVALID', `第 ${rows.join('、')} 行有问题，整单没有保存：${text}`, { rows, problems });
}

/**
 * 按货架看库存（IB6，只读推算）：这个仓每样物料现有的结存，从最近的一次入库往前分给各次入库的货架；
 * 冲销了的单不算，分不到的记「未指定货架」（shelfId 为空）。合计 = 这个仓的结存。
 */
export async function shelfStock(db: Db, warehouseId: number, shelfId?: number): Promise<ShelfStockRow[]> {
  const central = warehouseId === CENTRAL_WAREHOUSE_ID;
  const balances = central
    ? await db<{ materialId: number; stockMilli: number }[]>`SELECT id AS material_id, stock_milli FROM materials WHERE stock_milli > 0`
    : await db<{ materialId: number; stockMilli: number }[]>`SELECT material_id, stock_milli FROM warehouse_stock WHERE warehouse_id = ${warehouseId} AND stock_milli > 0`;
  if (balances.length === 0) return [];
  const alloc = await db<{ materialId: number; shelfId: number | null; qtyMilli: number }[]>`
    WITH bal AS (
      SELECT * FROM unnest(${balances.map((b) => Number(b.materialId))}::bigint[], ${balances.map((b) => Number(b.stockMilli))}::bigint[]) AS t (material_id, stock_milli)
    ), inb AS (
      SELECT sm.material_id, l.shelf_id, sm.qty_delta_milli AS q,
             sum(sm.qty_delta_milli) OVER (PARTITION BY sm.material_id ORDER BY sm.id DESC) AS cum
      FROM stock_moves sm
      JOIN inv_docs d ON d.id = sm.doc_id
      LEFT JOIN inv_doc_lines l ON l.id = sm.doc_line_id
      WHERE sm.warehouse_id = ${warehouseId} AND sm.qty_delta_milli > 0 AND sm.move_type <> 'void' AND d.status <> 'voided'
        AND sm.material_id IN (SELECT material_id FROM bal)
    )
    SELECT i.material_id, i.shelf_id, sum(greatest(0, least(i.q, b.stock_milli - (i.cum - i.q))))::bigint AS qty_milli
    FROM inb i JOIN bal b USING (material_id)
    WHERE b.stock_milli > i.cum - i.q
    GROUP BY i.material_id, i.shelf_id`;
  const rows: ShelfStockRow[] = [];
  const assigned = new Map<number, number>();
  for (const a of alloc) {
    const qty = Number(a.qtyMilli);
    if (qty <= 0) continue;
    const mid = Number(a.materialId);
    assigned.set(mid, (assigned.get(mid) ?? 0) + qty);
    rows.push({ materialId: mid, shelfId: a.shelfId === null ? null : Number(a.shelfId), qtyMilli: qty });
  }
  // 入库记录分不完的（期初以前的老结存等）记在「未指定货架」：同一物料只有一行未指定
  const merged = new Map<string, ShelfStockRow>();
  for (const r of rows) {
    const key = `${r.materialId}:${r.shelfId ?? ''}`;
    const cur = merged.get(key);
    if (cur) cur.qtyMilli += r.qtyMilli;
    else merged.set(key, { ...r });
  }
  for (const b of balances) {
    const mid = Number(b.materialId);
    const rest = Number(b.stockMilli) - (assigned.get(mid) ?? 0);
    if (rest <= 0) continue;
    const key = `${mid}:`;
    const cur = merged.get(key);
    if (cur) cur.qtyMilli += rest;
    else merged.set(key, { materialId: mid, shelfId: null, qtyMilli: rest });
  }
  const out = [...merged.values()].sort((x, y) => x.materialId - y.materialId || (x.shelfId ?? 0) - (y.shelfId ?? 0));
  return shelfId === undefined ? out : out.filter((r) => r.shelfId === shelfId);
}

async function assertWarehouse(db: Db, warehouseId: number) {
  const [w] = await db<{ id: number }[]>`SELECT id FROM warehouses WHERE id = ${warehouseId}`;
  if (!w) throw unprocessable('WAREHOUSE_NOT_FOUND', '仓库不存在，请刷新后重试');
}

export function registerShelfRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/inventory/shelves', { preHandler: guard('inventory.read') }, async (req) => {
    const q = parse(ListQuery, req.query);
    return listShelves(sql, { warehouseId: q.warehouseId, all: q.all === '1' });
  });
  app.get('/api/inventory/shelf-stock', { preHandler: guard('inventory.read') }, async (req) => {
    const q = parse(StockQuery, req.query);
    return shelfStock(sql, q.warehouseId, q.shelfId);
  });
  app.post('/api/inventory/shelves', { preHandler: guard('inventory.master') }, async (req) => {
    const s = parse(ShelfInput, req.body);
    await assertWarehouse(sql, s.warehouseId);
    try {
      await sql.begin(async (tx) => {
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO warehouse_shelves (warehouse_id, code, name, created_by) VALUES (${s.warehouseId}, ${s.code}, ${s.name}, ${req.actor.id}) RETURNING id`;
        await writeAudit(tx, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'shelf', targetId: Number(row!.id), detail: s, ip: req.ip });
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('SHELF_EXISTS', `这个仓已经有货架「${s.code}」`);
      throw error;
    }
    return listShelves(sql, { all: true });
  });
  app.put('/api/inventory/shelves/:id', { preHandler: guard('inventory.master') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const s = parse(ShelfUpdate, req.body);
    try {
      await sql.begin(async (tx) => {
        const [cur] = await tx<{ id: number }[]>`SELECT id FROM warehouse_shelves WHERE id = ${id} FOR UPDATE`;
        if (!cur) throw notFound('货架不存在');
        await tx`UPDATE warehouse_shelves SET code = ${s.code}, name = ${s.name}, active = ${s.active}, updated_at = now() WHERE id = ${id}`;
        await writeAudit(tx, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'shelf', targetId: id, detail: s, ip: req.ip });
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('SHELF_EXISTS', `这个仓已经有货架「${s.code}」`);
      throw error;
    }
    return listShelves(sql, { all: true });
  });
}

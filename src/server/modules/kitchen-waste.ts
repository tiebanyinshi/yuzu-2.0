// 后厨完善第二步（8.4.5，店主 2026-12-06，docs/KITCHEN_OVERVIEW.md 第 2.3–2.4 节）：损耗快记、备菜到期倒计时。
//
// 损耗 kitchen_waste（只追加，当天记错的作废一次）：记菜品的按成本卡折成用料、记原料的按数量，在同一个事务里记成 kind = 'waste' 的
//   扣料事件（recordWasteUsage），每分钟的扣料任务照旧合成耗用单——店主 2026-12-06：损耗不走负责人确认，不开报损单。托盘、备菜只记不扣。
// 备菜 prep_items / prep_batches：做好一批点一下；用完 / 倒掉只记一次；倒掉的同一个事务里记一条损耗（到点了是「过期」，没到点是「变质」）。
//
// 锁（docs/LOCKING.md「后厨：损耗与备菜」）：
//   · 记损耗：先锁操作编号（咨询锁）→ 插入损耗 → 插入扣料事件；不锁已有的行。
//   · 作废损耗：损耗那一行 FOR UPDATE → 冲回它的扣料事件（只改 reversed_at、插冲回行）。
//   · 做一批：备菜那一样 FOR SHARE（停用的不能做）→ 插入；用完 / 倒掉：那一批 FOR UPDATE → 操作编号（咨询锁）→（倒掉时）插入损耗。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  MAX_PREP_NAME,
  MAX_SHELF_MINUTES,
  MAX_WASTE_PORTIONS,
  MAX_WASTE_VOID_REASON,
  MIN_SHELF_MINUTES,
  PREP_PRESETS,
  WASTE_REASONS,
  type PrepItem,
  type WasteDay,
  type WasteOptions,
  type WasteReason,
  type WasteRecord,
  type WasteSubject,
} from '@shared/kitchen-waste';
import { can } from '@shared/permissions';
import { fitsDecimals } from '@shared/quantity';
import { guardAny } from '../auth/guard';
import type { Db, Tx } from '../db';
import type { Actor, Deps } from '../lib/context';
import { writeAudit } from '../lib/audit';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { businessDate } from './frontdesk/index';
import { listWarehouses, moveCostCents } from './inventory/index';
import { loadStockUsageRules, recordWasteUsage, reverseWasteUsage } from './stock-usage';

const KITCHEN = ['dining.kitchen', 'dining.order'] as const;
const idOf = (params: unknown) => parse(z.object({ id: z.coerce.number().int().positive() }), params).id;
const IDEMPOTENCY_CONFLICT = () => conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的业务，请刷新页面后重新发起');

// ───────────────────────── 损耗 ─────────────────────────

/** 物料的成本（万分之一分）：与成本卡一样，还没进过货的按参考价起算 */
const costE4Sql = `(CASE WHEN m.avg_cost_e4 > 0 OR NOT m.cost_estimated THEN m.avg_cost_e4
                     WHEN m.ref_price_cents IS NOT NULL AND m.purchase_factor_milli > 0 THEN round(m.ref_price_cents::numeric * 10000000 / m.purchase_factor_milli)
                     ELSE 0 END)::bigint`;
const costKnownSql = `(m.avg_cost_e4 > 0 OR NOT m.cost_estimated OR (m.ref_price_cents IS NOT NULL AND m.purchase_factor_milli > 0))`;

export async function wasteOptions(db: Db): Promise<WasteOptions> {
  const rules = await loadStockUsageRules(db);
  // 菜品：进厨房的、或设了用料的在用价目项目（自助餐的菜大多只是托盘，在托盘里记）
  const items = await db<WasteOptions['items']>`
    SELECT i.id, i.name, i.category, (r.id IS NOT NULL) AS has_recipe
    FROM service_items i LEFT JOIN item_recipes r ON r.item_id = i.id AND r.status = 'active'
    WHERE i.active AND (i.station_id IS NOT NULL OR r.id IS NOT NULL)
    ORDER BY i.category, i.sort_order, i.id`;
  const materials = await db<WasteOptions['materials']>`
    SELECT id, code, name, inventory_unit AS unit, decimals FROM materials WHERE active AND tracked ORDER BY code`;
  const trays = await db<WasteOptions['trays']>`SELECT id, name FROM buffet_trays WHERE store_id = ${currentStoreId()} AND active ORDER BY sort_order, id`;
  const warehouses = (await listWarehouses(db)).filter((w) => w.active && (w.storeId === currentStoreId() || w.kind === 'central')).map((w) => ({ id: w.id, name: w.name }));
  return {
    items: items.map((i) => ({ ...i, id: Number(i.id) })),
    materials: materials.map((m) => ({ ...m, id: Number(m.id) })),
    trays: trays.map((t) => ({ ...t, id: Number(t.id) })),
    warehouses,
    defaultWarehouseId: rules.recipeWarehouseId,
    deducting: rules.enabled,
  };
}

/** 今天（营业日）的损耗：每一条与按原因合计；成本只给有「看成本」权限的 */
export async function wasteDay(db: Db, deps: Deps, actor: Actor, now = new Date()): Promise<WasteDay> {
  const date = await businessDate(db, deps, now);
  const canSeeCost = can(actor, 'inventory.cost');
  const rows = await db<
    {
      id: number;
      reason: WasteReason;
      itemId: number | null;
      materialId: number | null;
      trayId: number | null;
      name: string;
      qtyMilli: number;
      unit: string;
      staffName: string;
      createdAt: string;
      voidedAt: string | null;
      voidedBy: string | null;
      voidReason: string | null;
    }[]
  >`
    SELECT w.id, w.reason, w.item_id, w.material_id, w.tray_id, w.name, w.qty_milli, w.unit, s.display_name AS staff_name, w.created_at,
           w.voided_at, vs.display_name AS voided_by, w.void_reason
    FROM kitchen_waste w JOIN staff s ON s.id = w.staff_id LEFT JOIN staff vs ON vs.id = w.voided_by
    WHERE w.store_id = ${currentStoreId()} AND w.business_date = ${date}
    ORDER BY w.id DESC`;
  const ids = rows.map((r) => Number(r.id));
  // 扣过的料（没冲回的正数行）与成本
  const usage = ids.length
    ? await db<{ wasteId: number; qtyMilli: number; costE4: number; costKnown: boolean }[]>`
        SELECT e.waste_id, e.qty_milli, ${db.unsafe(costE4Sql)} AS cost_e4, ${db.unsafe(costKnownSql)} AS cost_known
        FROM stock_usage_events e JOIN materials m ON m.id = e.material_id
        WHERE e.kind = 'waste' AND e.sign = 1 AND e.reversed_at IS NULL AND e.waste_id IN ${db(ids)}`
    : [];
  const byWaste = new Map<number, { cents: number; known: boolean }>();
  for (const u of usage) {
    const cur = byWaste.get(Number(u.wasteId)) ?? { cents: 0, known: true };
    cur.cents += moveCostCents(Number(u.qtyMilli), Number(u.costE4));
    cur.known &&= u.costKnown;
    byWaste.set(Number(u.wasteId), cur);
  }
  const records: WasteRecord[] = rows.map((r) => {
    const u = byWaste.get(Number(r.id));
    const subject: WasteSubject = r.itemId !== null ? 'item' : r.materialId !== null ? 'material' : r.trayId !== null ? 'tray' : 'prep';
    return {
      id: Number(r.id),
      reason: r.reason,
      subject,
      name: r.name,
      qtyMilli: Number(r.qtyMilli),
      unit: r.unit,
      staffName: r.staffName,
      createdAt: new Date(r.createdAt).toISOString(),
      deducted: !!u,
      costCents: canSeeCost && u?.known ? u.cents : null,
      voided: r.voidedAt ? { at: new Date(r.voidedAt).toISOString(), by: r.voidedBy ?? '', reason: r.voidReason ?? '' } : null,
    };
  });
  const byReason = WASTE_REASONS.map((reason) => {
    const mine = records.filter((r) => r.reason === reason && !r.voided);
    const costed = mine.filter((r) => r.deducted);
    return {
      reason,
      count: mine.length,
      // 这个原因下没有扣过库存的（例如只记了托盘）不给钱，不写成 0
      costCents: canSeeCost && costed.length > 0 && costed.every((r) => r.costCents !== null) ? costed.reduce((n, r) => n + (r.costCents ?? 0), 0) : null,
    };
  });
  return { businessDate: date, records, byReason, canSeeCost };
}

const WasteInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  reason: z.enum(WASTE_REASONS, '请选损耗的原因'),
  subject: z.enum(['item', 'material', 'tray'] as const, '请选记的是什么'),
  subjectId: z.number().int().positive(),
  qtyMilli: z.number().int().min(1, '数量要大于 0').max(1_000_000_000),
  /** 原料从哪个仓扣（不填 = 出品扣料的仓） */
  warehouseId: z.number().int().positive().nullable().default(null),
});

/** 插入一条损耗并记扣料（事务里，调用方已锁好操作编号）；返回新的编号 */
async function insertWaste(
  tx: Tx,
  row: {
    clientKey: string;
    reason: WasteReason;
    itemId?: number;
    materialId?: number;
    trayId?: number;
    prepBatchId?: number;
    name: string;
    qtyMilli: number;
    unit: string;
    warehouseId: number | null;
    staffId: number;
    date: string;
  },
): Promise<number> {
  const [made] = await tx<{ id: number }[]>`
    INSERT INTO kitchen_waste (store_id, client_key, reason, item_id, material_id, tray_id, prep_batch_id, name, qty_milli, unit, warehouse_id, staff_id, business_date)
    VALUES (${currentStoreId()}, ${row.clientKey}, ${row.reason}, ${row.itemId ?? null}, ${row.materialId ?? null}, ${row.trayId ?? null}, ${row.prepBatchId ?? null},
            ${row.name}, ${row.qtyMilli}, ${row.unit}, ${row.warehouseId}, ${row.staffId}, ${row.date})
    RETURNING id`;
  const id = Number(made!.id);
  await recordWasteUsage(tx, id);
  return id;
}

export async function recordWaste(deps: Deps, raw: unknown, actor: Actor): Promise<void> {
  const b = parse(WasteInput, raw);
  const portions = b.subject !== 'material';
  if (portions && (b.qtyMilli % 1000 !== 0 || b.qtyMilli > MAX_WASTE_PORTIONS * 1000)) throw badRequest(`份数是 1–${MAX_WASTE_PORTIONS} 的整数`);
  await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `kitchen_waste:${b.clientKey}`);
    // 同一个操作编号重发：内容一样照旧返回，不一样明确拒绝
    const [seen] = await tx<{ reason: string; itemId: number | null; materialId: number | null; trayId: number | null; qtyMilli: number }[]>`
      SELECT reason, item_id, material_id, tray_id, qty_milli FROM kitchen_waste WHERE client_key = ${b.clientKey}`;
    if (seen) {
      const id = b.subject === 'item' ? seen.itemId : b.subject === 'material' ? seen.materialId : seen.trayId;
      if (seen.reason !== b.reason || Number(id) !== b.subjectId || Number(seen.qtyMilli) !== b.qtyMilli) throw IDEMPOTENCY_CONFLICT();
      return;
    }
    const date = await businessDate(tx, deps, new Date());
    if (b.subject === 'item') {
      const [i] = await tx<{ name: string }[]>`SELECT name FROM service_items WHERE id = ${b.subjectId} AND active`;
      if (!i) throw notFound('这道菜不在了，刷新一下');
      await insertWaste(tx, { clientKey: b.clientKey, reason: b.reason, itemId: b.subjectId, name: i.name, qtyMilli: b.qtyMilli, unit: '份', warehouseId: null, staffId: actor.id, date });
    } else if (b.subject === 'tray') {
      const [t] = await tx<{ name: string }[]>`SELECT name FROM buffet_trays WHERE id = ${b.subjectId} AND store_id = ${currentStoreId()} AND active`;
      if (!t) throw notFound('这个托盘不在了，刷新一下');
      await insertWaste(tx, { clientKey: b.clientKey, reason: b.reason, trayId: b.subjectId, name: t.name, qtyMilli: b.qtyMilli, unit: '份', warehouseId: null, staffId: actor.id, date });
    } else {
      const [m] = await tx<{ name: string; unit: string; decimals: number }[]>`
        SELECT name, inventory_unit AS unit, decimals FROM materials WHERE id = ${b.subjectId} AND active AND tracked`;
      if (!m) throw notFound('这样原料不在了或不管库存，刷新一下');
      if (!fitsDecimals(b.qtyMilli, m.decimals)) throw badRequest(`「${m.name}」最多 ${m.decimals} 位小数（单位：${m.unit}）`);
      let warehouseId = b.warehouseId;
      if (warehouseId !== null) {
        const [wh] = await tx<{ id: number }[]>`
          SELECT w.id FROM warehouses w LEFT JOIN departments d ON d.id = w.department_id
          WHERE w.id = ${warehouseId} AND (w.store_id = ${currentStoreId()} OR w.kind = 'central') AND (w.department_id IS NULL OR d.active)`;
        if (!wh) throw unprocessable('WAREHOUSE_INVALID', '选的仓不存在或它的部门已停用');
      } else warehouseId = (await loadStockUsageRules(tx)).recipeWarehouseId;
      await insertWaste(tx, { clientKey: b.clientKey, reason: b.reason, materialId: b.subjectId, name: m.name, qtyMilli: b.qtyMilli, unit: m.unit, warehouseId, staffId: actor.id, date });
    }
  });
}

/** 作废一条损耗：只能是今天（营业日）的；扣的料一起冲回。已经作废的再点照旧返回 */
export async function voidWaste(deps: Deps, id: number, raw: unknown, actor: Actor, ip?: string): Promise<void> {
  const { reason } = parse(z.object({ reason: z.string('请写撤销的原因').trim().min(1, '请写撤销的原因').max(MAX_WASTE_VOID_REASON, `原因最多 ${MAX_WASTE_VOID_REASON} 个字`) }), raw);
  await deps.sql.begin(async (tx) => {
    const [w] = await tx<{ businessDate: string; voidedAt: string | null; name: string; reason: string; qtyMilli: number; unit: string }[]>`
      SELECT business_date::text AS business_date, voided_at, name, reason, qty_milli, unit FROM kitchen_waste WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!w) throw notFound('没有这条损耗');
    if (w.voidedAt) return;
    if (w.businessDate !== (await businessDate(tx, deps, new Date()))) throw conflict('WASTE_PAST_DAY', '只能撤销今天记的损耗；之前的请到库存另开单据');
    const reversed = await reverseWasteUsage(tx, id);
    await tx`UPDATE kitchen_waste SET voided_at = now(), voided_by = ${actor.id}, void_reason = ${reason} WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'kitchen_waste_void',
      targetType: 'kitchen_waste',
      targetId: id,
      detail: { name: w.name, wasteReason: w.reason, qtyMilli: Number(w.qtyMilli), unit: w.unit, reason, reversedLines: reversed },
      ip,
      businessDate: w.businessDate,
    });
  });
}

// ───────────────────────── 备菜 ─────────────────────────

/** 这家店的备菜（all 为真时带停用的，后台用），每样带还在用的几批 */
export async function listPrep(db: Db, all = false): Promise<PrepItem[]> {
  const rows = await db<(Omit<PrepItem, 'open'> & { open: PrepItem['open'] | null })[]>`
    SELECT p.id, p.name, p.shelf_minutes, p.sort_order, p.active,
           (SELECT json_agg(json_build_object('id', b.id, 'madeAt', b.made_at, 'shelfMinutes', b.shelf_minutes, 'madeBy', s.display_name) ORDER BY b.made_at, b.id)
            FROM prep_batches b JOIN staff s ON s.id = b.made_by WHERE b.prep_item_id = p.id AND b.closed_at IS NULL) AS open
    FROM prep_items p
    WHERE p.store_id = ${currentStoreId()} ${all ? db`` : db`AND p.active`}
    ORDER BY p.active DESC, p.sort_order, p.id`;
  return rows.map((r) => ({ ...r, id: Number(r.id), open: (r.open ?? []).map((b) => ({ ...b, id: Number(b.id), madeAt: new Date(b.madeAt).toISOString() })) }));
}

async function makeBatch(deps: Deps, prepItemId: number, raw: unknown, actor: Actor): Promise<void> {
  const { clientKey } = parse(z.object({ clientKey: z.uuid('操作编号不正确') }), raw);
  await deps.sql.begin(async (tx) => {
    const [p] = await tx<{ active: boolean; shelfMinutes: number }[]>`
      SELECT active, shelf_minutes FROM prep_items WHERE id = ${prepItemId} AND store_id = ${currentStoreId()} FOR SHARE`;
    if (!p) throw notFound('没有这样备菜');
    const [seen] = await tx<{ prepItemId: number }[]>`SELECT prep_item_id FROM prep_batches WHERE client_key = ${clientKey}`;
    if (seen) {
      if (Number(seen.prepItemId) !== prepItemId) throw IDEMPOTENCY_CONFLICT();
      return;
    }
    if (!p.active) throw conflict('PREP_INACTIVE', '这样备菜已经停用了，刷新一下');
    await tx`INSERT INTO prep_batches (prep_item_id, client_key, shelf_minutes, made_by) VALUES (${prepItemId}, ${clientKey}, ${p.shelfMinutes}, ${actor.id}) ON CONFLICT (client_key) DO NOTHING`;
  });
}

async function closeBatch(deps: Deps, batchId: number, raw: unknown, actor: Actor): Promise<void> {
  const b = parse(z.object({ clientKey: z.uuid('操作编号不正确'), kind: z.enum(['used', 'discarded'] as const, '只能是用完了或倒掉了') }), raw);
  await deps.sql.begin(async (tx) => {
    const [row] = await tx<{ name: string; madeAt: string; shelfMinutes: number; closedKind: string | null; closeKey: string | null }[]>`
      SELECT p.name, b.made_at, b.shelf_minutes, b.closed_kind, b.close_key
      FROM prep_batches b JOIN prep_items p ON p.id = b.prep_item_id
      WHERE b.id = ${batchId} AND p.store_id = ${currentStoreId()} FOR UPDATE OF b`;
    if (!row) throw notFound('没有这一批');
    await lockOpKey(tx, `kitchen_waste:${b.clientKey}`);
    if (row.closedKind) {
      // 同一次点击重发照旧返回；别人已经记过（或换了动作）明确说
      if (row.closeKey === b.clientKey && row.closedKind === b.kind) return;
      if (row.closeKey === b.clientKey) throw IDEMPOTENCY_CONFLICT();
      throw conflict('PREP_CLOSED', row.closedKind === 'used' ? '这一批刚有人记了用完了' : '这一批刚有人记了倒掉了');
    }
    // 同一个操作编号已经用在别的批次上
    const [other] = await tx<{ id: number }[]>`SELECT id FROM prep_batches WHERE close_key = ${b.clientKey}`;
    if (other) throw IDEMPOTENCY_CONFLICT();
    await tx`UPDATE prep_batches SET closed_kind = ${b.kind}, closed_by = ${actor.id}, closed_at = now(), close_key = ${b.clientKey} WHERE id = ${batchId}`;
    if (b.kind === 'discarded') {
      const expired = new Date(row.madeAt).getTime() + row.shelfMinutes * 60_000 <= Date.now();
      await insertWaste(tx, {
        clientKey: b.clientKey,
        reason: expired ? 'expired' : 'spoiled',
        prepBatchId: batchId,
        name: row.name,
        qtyMilli: 1000,
        unit: '批',
        warehouseId: null,
        staffId: actor.id,
        date: await businessDate(tx, deps, new Date()),
      });
    }
  });
}

const PrepName = z.string('请填备菜名').trim().min(1, '请填备菜名').max(MAX_PREP_NAME, `备菜名最多 ${MAX_PREP_NAME} 个字`);
const PrepInput = z.object({
  name: PrepName,
  shelfMinutes: z.number('请填能放多久').int().min(MIN_SHELF_MINUTES, `至少 ${MIN_SHELF_MINUTES} 分钟`).max(MAX_SHELF_MINUTES, '最多 7 天'),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  active: z.boolean().default(true),
});
const prepNameTaken = (e: unknown) => (e as { constraint_name?: string }).constraint_name === 'prep_items_active_name_uq';

export function registerKitchenWasteRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 损耗：楼面、后厨都能记（「厨房出品」或「点单」权限）
  app.get('/api/kitchen/waste', { preHandler: guardAny(...KITCHEN) }, async (req) => wasteDay(sql, deps, req.actor!));
  app.get('/api/kitchen/waste/options', { preHandler: guardAny(...KITCHEN) }, async () => wasteOptions(sql));
  app.post('/api/kitchen/waste', { preHandler: guardAny(...KITCHEN) }, async (req) => {
    await recordWaste(deps, req.body, req.actor!);
    return wasteDay(sql, deps, req.actor!);
  });
  app.post('/api/kitchen/waste/:id/void', { preHandler: guardAny(...KITCHEN) }, async (req) => {
    await voidWaste(deps, idOf(req.params), req.body, req.actor!, req.ip);
    return wasteDay(sql, deps, req.actor!);
  });

  // 备菜：做了一批、用完 / 倒掉
  app.get('/api/kitchen/prep', { preHandler: guardAny(...KITCHEN) }, async () => listPrep(sql));
  app.post('/api/kitchen/prep/:id/batches', { preHandler: guardAny(...KITCHEN) }, async (req) => {
    await makeBatch(deps, idOf(req.params), req.body, req.actor!);
    return listPrep(sql);
  });
  app.post('/api/kitchen/prep/batches/:id/close', { preHandler: guardAny(...KITCHEN) }, async (req) => {
    await closeBatch(deps, idOf(req.params), req.body, req.actor!);
    return listPrep(sql);
  });

  // 后台「餐饮 → 档口与出品」：备菜清单（加、改、停用，不删；一键加常用的）
  app.get('/api/admin/dining/prep-items', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async () => listPrep(sql, true));
  app.post('/api/admin/dining/prep-items', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    const b = parse(PrepInput, req.body);
    try {
      await sql.begin(
        (tx) => tx`INSERT INTO prep_items (store_id, name, shelf_minutes, sort_order, active, created_by)
                   VALUES (${currentStoreId()}, ${b.name}, ${b.shelfMinutes}, ${b.sortOrder}, ${b.active}, ${req.actor!.id})`,
      );
    } catch (e) {
      if (prepNameTaken(e)) throw conflict('PREP_NAME_TAKEN', `已经有在用的备菜叫「${b.name}」`);
      throw e;
    }
    return listPrep(sql, true);
  });
  app.put('/api/admin/dining/prep-items/:id', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    const id = idOf(req.params);
    const b = parse(PrepInput, req.body);
    try {
      await sql.begin(async (tx) => {
        const done = await tx`UPDATE prep_items SET name = ${b.name}, shelf_minutes = ${b.shelfMinutes}, sort_order = ${b.sortOrder}, active = ${b.active}
                              WHERE id = ${id} AND store_id = ${currentStoreId()}`;
        if (done.count === 0) throw notFound('没有这样备菜');
      });
    } catch (e) {
      if (prepNameTaken(e)) throw conflict('PREP_NAME_TAKEN', `已经有在用的备菜叫「${b.name}」`);
      throw e;
    }
    return listPrep(sql, true);
  });
  // 一键加常用的（KW4，待确认）：在用的同名不重复加；重发也不会多
  app.post('/api/admin/dining/prep-items/presets', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`prep_presets:${currentStoreId()}`}, 0))`;
      for (const [i, p] of PREP_PRESETS.entries()) {
        await tx`INSERT INTO prep_items (store_id, name, shelf_minutes, sort_order, created_by)
                 SELECT ${currentStoreId()}, ${p.name}, ${p.shelfMinutes}, ${i}, ${req.actor!.id}
                 WHERE NOT EXISTS (SELECT 1 FROM prep_items WHERE store_id = ${currentStoreId()} AND name = ${p.name} AND active)`;
      }
    });
    return listPrep(sql, true);
  });
}

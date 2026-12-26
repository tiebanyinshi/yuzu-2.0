// 菜品理顺第 1 批「列表干净」：要清理的菜（店主 2026-12-13，docs/DISH_UNIFY.md 第 3 节，docs/PENDING_DECISIONS.md LS6、LS12、LS13）。
// 「包括之前我所有菜品信息都删除了，这里就不应该还有这些菜品显示」——菜品管理顶上列一张清理单：下架了、还没删的菜，店主、店总勾选后成批删除。
// 每一行带最近卖出的营业日与 30 天内卖了几份，页面有「全选 30 天没卖过的」。删了照 LS6：各处列表不再列，以前的账单、报表照旧显示当时的
// 名称与价格；菜在菜品管理底下「已删除的菜」里能恢复（恢复后是下架的）。
// 菜品 SKU 表第 3 批（3c，docs/DISH_SKU_MATRIX.md）：全品类价目表不再管菜，清理单不再列价目表条目、删菜也不再动价目表。
//
// 权限：「管理充值套餐与消费项目」（catalog.manage，店主、店总）。
// 加锁（docs/LOCKING.md「菜品管理」）：操作编号的咨询锁（dish_ops，类型 cleanup）→「菜品维护」咨询锁 → 这几道菜（id 升序 FOR NO KEY UPDATE）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DINING_OUTLET_LABELS } from '@shared/dining';
import { MAX_DISH_BATCH, type DishCleanupList, type DishCleanupResult, type DishCleanupRow } from '@shared/dishes';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { productWrite } from './product-library-hook';
import { isDishState, lockItems, readItems, runDishOp, slotOfState } from './dishes';
import { businessDate } from './frontdesk';

const CLEANUP_PERMISSION = 'catalog.manage';
/** 「30 天没卖过」按营业日往前数 */
const QUIET_DAYS = 30;

interface Sold {
  lastSold: string | null;
  sold30: number;
}

/** 这几个收银项目最近卖出的营业日、近 30 天卖了几份（作废的不算） */
async function soldOf(db: Db | Tx, ids: number[], today: string): Promise<Map<number, Sold>> {
  if (ids.length === 0) return new Map();
  const rows = await db<{ itemId: number; lastSold: string | null; sold30: number }[]>`
    SELECT l.item_id, max(l.business_date)::text AS last_sold,
           coalesce(sum(l.quantity) FILTER (WHERE l.business_date > ${today}::date - ${QUIET_DAYS}::int), 0)::int AS sold30
    FROM bill_lines l JOIN bills b ON b.id = l.bill_id AND b.store_id = ${currentStoreId()}
    WHERE l.item_id IN ${db(ids)} AND l.status = 'active' GROUP BY l.item_id`;
  return new Map(rows.map((r) => [Number(r.itemId), { lastSold: r.lastSold, sold30: Number(r.sold30) }]));
}

/** 清理单：下架了、没删的菜 */
export async function dishCleanupList(deps: Deps): Promise<DishCleanupList> {
  const db = deps.sql;
  const today = await businessDate(db, deps, new Date());
  const off = await db<{ id: number }[]>`
    SELECT id FROM service_items WHERE station_id IS NOT NULL AND NOT technician_required AND NOT active AND dish_deleted_at IS NULL ORDER BY id`;
  const offIds = off.map((r) => Number(r.id));
  const items = await readItems(db, offIds);
  const sold = await soldOf(db, [...items.keys()], today);
  const rows: DishCleanupRow[] = [];
  for (const id of offIds) {
    const it = items.get(id);
    if (!it || !isDishState(it)) continue;
    const slot = slotOfState(it);
    rows.push({
      kind: 'dish',
      id,
      name: it.name,
      where: [DINING_OUTLET_LABELS[slot.outlet], slot.group].filter(Boolean).join(' · '),
      why: ['下架了'],
      lastSold: sold.get(id)?.lastSold ?? null,
      sold30: sold.get(id)?.sold30 ?? 0,
      rev: it.rev,
    });
  }
  return { businessDate: today, quietDays: QUIET_DAYS, rows };
}

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const rev = z.string('缺少版本，请刷新后重试').regex(/^[0-9]{1,20}$/, '版本不对，请刷新后重试');
const CleanupInput = z
  .object({
    clientKey,
    dishes: z
      .array(z.object({ id: z.number().int().positive(), rev }), '请选要删的菜')
      .min(1, '请先勾选要删的菜')
      .max(MAX_DISH_BATCH, `一次最多 ${MAX_DISH_BATCH} 道`),
  })
  .refine((v) => new Set(v.dishes.map((d) => d.id)).size === v.dishes.length, '同一道菜选了两次');

const changedSince = (name: string) => conflict('VERSION_CONFLICT', `「${name}」刚被别人改过（上架了、改了价或已经删了），请刷新后再选`);

/** 成批删除：一次全做或全不做，照「删除」的老办法（下架并标删除） */
export async function cleanupDishes(deps: Deps, raw: unknown, ctx: OpContext): Promise<DishCleanupResult> {
  const input = parse(CleanupInput, raw);
  const dishes = [...input.dishes].sort((a, b) => a.id - b.id);
  // 摘要与 3c 以前同一个样子（那时还能勾价目表条目），升级前发出、升级后原样重提的照样拿回原结果
  const requestHash = hashRequest({ dishes, entries: [] });
  const run = await runDishOp(deps, { key: input.clientKey, opType: 'cleanup', requestHash, staffId: ctx.actor.id }, async (tx) => {
    // 锁住以后核对：还是菜、没删、还是下架的、版本对得上
    const locked = await lockItems(
      tx,
      dishes.map((d) => d.id),
    );
    for (const d of dishes) {
      const cur = locked.get(d.id);
      if (!cur || !isDishState(cur)) throw notFound('要删的菜不存在（或不是菜品），请刷新后再选');
      if (cur.deleted || cur.active || cur.rev !== d.rev) throw changedSince(cur.name);
    }
    await tx`
      UPDATE service_items SET active = false, dish_deleted_at = clock_timestamp(), dish_deleted_by = ${ctx.actor.id}, updated_at = clock_timestamp()
      WHERE id IN ${tx(dishes.map((d) => d.id))}`;
    const names = dishes.map((d) => locked.get(d.id)!.name);
    await auditOp(tx, ctx, {
      action: 'dishes_cleanup',
      targetType: 'dishes',
      detail: { dishes: dishes.length, entries: 0, summary: `清理单删除 ${dishes.length} 道菜：${names.join('、')}`.slice(0, 500) },
    });
    return { itemId: null, result: { dishes: dishes.length, entries: 0 } };
  });
  return { dishes: Number(run.result.dishes), replayed: run.replayed };
}

export function registerDishCleanupRoutes(app: FastifyInstance, deps: Deps) {
  const manage = guard(CLEANUP_PERMISSION);
  app.get('/api/dining/dishes/cleanup', { preHandler: manage }, async () => dishCleanupList(deps));
  app.post('/api/dining/dishes/cleanup', { preHandler: manage, ...productWrite(deps, '清理菜品') }, async (req) => cleanupDishes(deps, req.body, ctxOf(req)));
}

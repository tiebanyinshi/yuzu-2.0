// 库存预警记录（8.3.16 ERP V1.1 FR-09，docs/ERP_V11.md 第 5 节，迁移 792）。
//
// 每样物料单独设预警下限（物料档案的「低库存提醒线」low_stock_milli）与提醒时间（low_stock_remind_at：空 = 实时，HH:MM = 每天这个时间）。
// 每分钟的自动任务（jobs.ts）扫一遍总仓结存：
//   · 低于下限、还没有没解除的记录 → 记一条（物料、时间、当时库存、当时的下限、该提醒的时间）；
//   · 有没解除的记录、但已经回到下限以上（或去掉了下限、停用、不记库存、改成按需采购）→ 自动解除，记下解除时间与当时库存。
// 「提醒」= ERP 导航「库存」上的数字与「库存 → 预警」页：没解除、到了提醒时间的算进去（实时的记下就算，按每天固定时间的到点才算）。
// 并发：同一样物料只有一条没解除的（部分唯一索引兜底，插入撞了就跳过）；只写这张表，不锁物料行、不碰库存流水。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { StockAlert, StockAlertPage } from '@shared/inventory';
import type { Db } from '../../db';
import { guard } from '../../auth/guard';
import type { Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { parse } from '../../lib/validate';

/** 这样物料现在该不该预警（与物料档案的 is_low 一致：只看固定的提醒线） */
const LOW = (m: string) => `${m}.active AND ${m}.tracked AND ${m}.replenish_mode <> 'on_demand' AND ${m}.low_stock_milli IS NOT NULL AND ${m}.stock_milli < ${m}.low_stock_milli`;

/** 按物料现在的提醒时间算「该提醒的时间」：实时的就是现在，每天固定时间的是之后第一个那个时间 */
const notifyAtOf = (db: Db, today: string, timeZone: string) => db`
  CASE WHEN m.low_stock_remind_at IS NULL THEN now()
       ELSE (SELECT CASE WHEN t > now() THEN t ELSE t + interval '1 day' END
             FROM (SELECT ((${today}::date + m.low_stock_remind_at::time) AT TIME ZONE ${timeZone}) AS t) x) END`;

export async function sweepStockAlerts(db: Db, timeZone: string): Promise<{ raised: number; resolved: number; rescheduled: number }> {
  const today = todayIn(timeZone);
  const raised = await db<{ id: number }[]>`
    INSERT INTO stock_alerts (material_id, stock_milli, threshold_milli, notify_at)
    SELECT m.id, m.stock_milli, m.low_stock_milli, ${notifyAtOf(db, today, timeZone)}
    FROM materials m
    WHERE ${db.unsafe(LOW('m'))}
      AND NOT EXISTS (SELECT 1 FROM stock_alerts a WHERE a.material_id = m.id AND a.resolved_at IS NULL)
    ON CONFLICT DO NOTHING
    RETURNING id`;
  const resolved = await db<{ id: number }[]>`
    UPDATE stock_alerts a SET resolved_at = now(), resolved_stock_milli = m.stock_milli
    FROM materials m
    WHERE a.material_id = m.id AND a.resolved_at IS NULL AND NOT (${db.unsafe(LOW('m'))})
    RETURNING a.id`;
  // 还没到提醒时间的，物料的提醒时间改了（改成实时、换了钟点）就按新的设置重算；已经提醒过的不动
  const rescheduled = await db<{ id: number }[]>`
    UPDATE stock_alerts a SET notify_at = n.notify_at
    FROM (SELECT a2.id, ${notifyAtOf(db, today, timeZone)} AS notify_at
          FROM stock_alerts a2 JOIN materials m ON m.id = a2.material_id
          WHERE a2.resolved_at IS NULL AND a2.notify_at > now()) n
    WHERE a.id = n.id AND a.notify_at <> n.notify_at
    RETURNING a.id`;
  return { raised: raised.length, resolved: resolved.length, rescheduled: rescheduled.length };
}

/** 没解除、到了提醒时间的（导航上的数字） */
export async function dueStockAlertCount(db: Db): Promise<number> {
  const [r] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM stock_alerts WHERE resolved_at IS NULL AND notify_at <= now()`;
  return r?.n ?? 0;
}

const ListQuery = z.object({
  status: z.enum(['open', 'resolved', 'all']).default('open'),
  materialId: z.coerce.number().int().positive().optional(),
  /** 游标：上一页最后一条的编号（docs/CONVENTIONS.md 第 3 节） */
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** 按编号从新到旧一页一页取（游标 before = 上一页最后一条的编号），nextCursor 为空表示没有了 */
export async function listStockAlerts(db: Db, f: z.infer<typeof ListQuery>): Promise<StockAlertPage> {
  const rows = await db<
    (Omit<StockAlert, 'stockMilli' | 'thresholdMilli' | 'resolvedStockMilli' | 'currentStockMilli'> & {
      stockMilli: string;
      thresholdMilli: string;
      resolvedStockMilli: string | null;
      currentStockMilli: string;
    })[]
  >`
    SELECT a.id, a.material_id, m.code, m.name, m.inventory_unit, m.decimals, m.low_stock_remind_at AS remind_at,
           a.raised_at, a.stock_milli::text AS stock_milli, a.threshold_milli::text AS threshold_milli, a.notify_at, (a.notify_at <= now()) AS due,
           a.resolved_at, a.resolved_stock_milli::text AS resolved_stock_milli, m.stock_milli::text AS current_stock_milli
    FROM stock_alerts a JOIN materials m ON m.id = a.material_id
    WHERE ${f.status === 'open' ? db`a.resolved_at IS NULL` : f.status === 'resolved' ? db`a.resolved_at IS NOT NULL` : db`true`}
      ${f.materialId ? db`AND a.material_id = ${f.materialId}` : db``}
      ${f.before ? db`AND a.id < ${f.before}` : db``}
    ORDER BY a.id DESC
    LIMIT ${f.limit + 1}`;
  const items = rows.slice(0, f.limit).map((r) => ({
    ...r,
    id: Number(r.id),
    materialId: Number(r.materialId),
    stockMilli: Number(r.stockMilli),
    thresholdMilli: Number(r.thresholdMilli),
    resolvedStockMilli: r.resolvedStockMilli === null ? null : Number(r.resolvedStockMilli),
    currentStockMilli: Number(r.currentStockMilli),
  }));
  return { items, nextCursor: rows.length > f.limit ? items[items.length - 1]!.id : null };
}

export function registerStockAlertRoutes(app: FastifyInstance, { sql }: Deps) {
  app.get('/api/inventory/stock-alerts', { preHandler: guard('inventory.read') }, async (req) => listStockAlerts(sql, parse(ListQuery, req.query)));
}

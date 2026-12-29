// 库管看采购在途（店主 2026-12-09《ERP 供应链模块优化》需求 7，docs/ERP_SUPPLY_1209.md 第 10 节）：
// 近期下了哪些物品、多少、预计哪天到、是给哪些部门买的——收货与分发有依据，可以提前安排库位。
// 只读：数据取现有的采购单（已确认、没关闭、不是补单），没到齐的行；到货数量按已生效的收货单算（与收货时的未到数量同一个口径）；
// 预计到货取采购单的「预计到货日期」；关联部门取采购单这一行关联的需求单的申请部门。不新建流程、不加锁、不带价格。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { shiftDate } from '@shared/labels';
import { IN_TRANSIT_DAYS, type InTransitDays, type InTransitLine, type InTransitList } from '@shared/inbound';
import type { Db } from '../../db';
import { guard } from '../../auth/guard';
import type { Deps } from '../../lib/context';
import { parse } from '../../lib/validate';
import { todayIn } from './common';

const Query = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  days: z.coerce
    .number()
    .int()
    .refine((d): d is InTransitDays => (IN_TRANSIT_DAYS as readonly number[]).includes(d), '只能看近 7、30、90 天或全部')
    .default(30),
});

export async function inTransit(db: Db, days: InTransitDays, today: string, limit = 50, before?: number): Promise<InTransitList> {
  const since = days === 0 ? null : shiftDate(today, -days);
  const rows = await db<(Omit<InTransitLine, 'late' | 'remainingMilli' | 'departments'> & { requests: { requestNo: string; departmentId: number; departmentName: string }[] })[]>`
    SELECT pl.id AS po_line_id, po.id AS po_id, po.doc_no AS po_no, coalesce(s.name, '自购 · ' || po.self_channel) AS supplier_name,
           po.order_date, po.expected_date,
           m.id AS material_id, m.code AS material_code, m.name AS material_name, m.specification, m.inventory_unit, m.location,
           pl.base_qty_milli - pl.stopped_milli AS ordered_milli,
           arrived.received_milli,
           coalesce((SELECT json_agg(json_build_object('requestNo', r.doc_no, 'departmentId', dep.id, 'departmentName', dep.name)
                                     ORDER BY dep.sort_order, dep.id, r.doc_no)
                       FROM purchase_order_line_requests x JOIN purchase_request_lines rl ON rl.id = x.request_line_id
                       JOIN purchase_requests r ON r.id = rl.request_id JOIN departments dep ON dep.id = r.department_id
                      WHERE x.po_line_id = pl.id), '[]'::json) AS requests
    FROM purchase_order_lines pl
    JOIN purchase_orders po ON po.id = pl.po_id
    JOIN materials m ON m.id = pl.material_id
    LEFT JOIN suppliers s ON s.id = po.supplier_id
    -- 先按已确认实收和已终止数量筛出在途行，再分页。历史收齐的行不能占掉名额。
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(l.qty_milli),0) AS received_milli
      FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
      WHERE l.po_line_id = pl.id AND d.doc_type = 'receipt' AND d.status = 'confirmed'
    ) arrived
    WHERE pl.base_qty_milli - pl.stopped_milli > arrived.received_milli AND po.status = 'approved' AND NOT po.backfill
      ${since ? db`AND po.order_date >= ${since}` : db``}
      ${
        before
          ? db`AND (coalesce(po.expected_date, 'infinity'::date), po.order_date, po.id, pl.line_no) > (
        SELECT coalesce(o.expected_date, 'infinity'::date), o.order_date, o.id, l.line_no
        FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.po_id WHERE l.id = ${before}
      )`
          : db``
      }
    ORDER BY po.expected_date ASC NULLS LAST, po.order_date, po.id, pl.line_no
    LIMIT ${limit + 1}`;
  const hasMore = rows.length > limit;
  if (hasMore) rows.pop();
  const lines: InTransitLine[] = [];
  for (const { requests, ...r } of rows) {
    const ordered = Number(r.orderedMilli);
    const received = Number(r.receivedMilli);
    const byDept = new Map<number, InTransitLine['departments'][number]>();
    for (const q of requests) {
      const d = byDept.get(q.departmentId) ?? { id: q.departmentId, name: q.departmentName, requestNos: [] };
      if (!d.requestNos.includes(q.requestNo)) d.requestNos.push(q.requestNo);
      byDept.set(q.departmentId, d);
    }
    lines.push({
      ...r,
      orderedMilli: ordered,
      receivedMilli: received,
      remainingMilli: ordered - received,
      late: r.expectedDate !== null && r.expectedDate < today,
      departments: [...byDept.values()],
    });
  }
  return { days, since, lines, nextCursor: hasMore ? lines.at(-1)!.poLineId : null };
}

export function registerInTransitRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/inventory/in-transit', { preHandler: guard('inventory.read') }, async (req) => {
    const { days, before, limit } = parse(Query, req.query);
    // 预计到货与采购日期按门店自然日核对。
    return inTransit(deps.sql, days, todayIn(deps.config.timezone), limit, before);
  });
}

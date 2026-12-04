// 沽清的「最后一次谁改、几点改的」（8.3.46，沽清接口清单第 1 项）：GET /api/kitchen 的每道菜带 limitChange。只读审计，不加表。
//
// 改沽清记在审计 dish_limit_set 里（setDishLimit 一道一条，detail 带 name；一键恢复 restoreAllLimits 一次一条，detail 不带 name、
// summary 以「沽清全部恢复」开头、只列名字）。一道菜今天最后一次改：
//   · 今天这道菜最后一条单改的；
//   · 那一条之后有一键恢复、而那一条留下了限量（不是取消）的——它被这次一键恢复清掉了：算这次一键恢复（第一条在它之后的）；
//   · 今天没单改过的没有（一键恢复只清今天设的沽清，今天没设过的不会被它清）。
// 审计走 (business_date, action) 的索引；一天的沽清记录不多。

import type { DishLimitChange } from '@shared/dining';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';

interface Row {
  targetId: string;
  at: string | Date;
  staffName: string | null;
  remaining: number | null;
  single: boolean;
}

/** 今天改过沽清的菜：菜品 id → 最后一次改 */
export async function dishLimitChanges(db: Db, today: string): Promise<Map<number, DishLimitChange>> {
  const rows = await db<Row[]>`
    SELECT a.target_id, a.created_at AS at, st.display_name AS staff_name, (a.detail->>'remaining')::int AS remaining, a.detail ? 'name' AS single
    FROM audit_logs a LEFT JOIN staff st ON st.id = a.staff_id
    WHERE a.business_date = ${today} AND a.action = 'dish_limit_set' AND a.store_id = ${currentStoreId()}
      AND (a.detail ? 'name' OR a.detail->>'summary' LIKE '沽清全部恢复%')
    ORDER BY a.id`;
  const last = new Map<number, number>();
  rows.forEach((r, i) => {
    if (r.single) last.set(Number(r.targetId), i);
  });
  const out = new Map<number, DishLimitChange>();
  for (const [id, i] of last) {
    const r = rows[i]!;
    const cleared = r.remaining !== null ? rows.find((x, j) => j > i && !x.single) : undefined;
    const use = cleared ?? r;
    out.set(id, { at: new Date(use.at).toISOString(), staffName: use.staffName, remaining: cleared ? null : r.remaining, restoreAll: !!cleared });
  }
  return out;
}

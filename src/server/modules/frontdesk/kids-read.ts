// 1 米以下儿童的读（店主 2026-12-17，docs/KIDS_REGISTRATION.md）：免票、不发手牌，人数记在带孩子的那位大人的来访上（visit_kids，只追加增减），
// 现在几位＝这张牌所有行相加。只读：状态板、客人卡、收银台、操作记录都从这里取，不另存。写在 kids.ts（在店里改）与 visits.ts（接待发牌时一起记）。

import { KID_DROP_REASON_LABELS, kidsLabel, NO_KIDS, type KidDropReason, type VisitHistoryEvent, type VisitKids } from '@shared/frontdesk';
import type { Db, Tx } from '../../db';

/** 几张牌上现在记着几位男童、女童（没记过的不在结果里） */
export async function kidsOf(db: Db | Tx, visitIds: readonly number[]): Promise<Map<number, VisitKids>> {
  const out = new Map<number, VisitKids>();
  if (visitIds.length === 0) return out;
  const rows = await db<{ visitId: number; boys: number; girls: number }[]>`
    SELECT visit_id, sum(boys)::int AS boys, sum(girls)::int AS girls
    FROM visit_kids WHERE visit_id IN ${db([...new Set(visitIds)])} GROUP BY visit_id`;
  for (const r of rows) if (r.boys || r.girls) out.set(Number(r.visitId), { boys: r.boys, girls: r.girls });
  return out;
}

/** 一张牌上现在记着几位（没记过为 0、0） */
export async function kidsOfVisit(db: Db | Tx, visitId: number): Promise<VisitKids> {
  return (await kidsOf(db, [visitId])).get(visitId) ?? { ...NO_KIDS };
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** 操作记录里的几行：发牌时登记的、在店里加的、减的（带原因） */
export async function kidHistory(db: Db, visitId: number): Promise<VisitHistoryEvent[]> {
  const rows = await db<{ boys: number; girls: number; kind: 'checkin' | 'add' | KidDropReason; createdAt: string; operatorName: string }[]>`
    SELECT k.boys, k.girls, k.kind, k.created_at, s.display_name AS operator_name
    FROM visit_kids k JOIN staff s ON s.id = k.created_by WHERE k.visit_id = ${visitId} ORDER BY k.id`;
  return rows.map((r) => {
    const delta = [r.boys ? `男童 ${signed(r.boys)}` : '', r.girls ? `女童 ${signed(r.girls)}` : ''].filter(Boolean).join('、');
    const text =
      r.kind === 'checkin'
        ? `登记 1 米以下儿童：${kidsLabel({ boys: r.boys, girls: r.girls })}`
        : r.kind === 'add'
          ? `加 1 米以下儿童：${delta}`
          : `改 1 米以下儿童：${delta}（${KID_DROP_REASON_LABELS[r.kind]}）`;
    return { at: r.createdAt, kind: 'kids' as const, text, operatorName: r.operatorName };
  });
}

// 暂离中的技师在看板上写什么（8.3.44，docs/FRONTLINE_CLOCKROOM_API.md 第 7 项）：回来排第几位、暂离的原因、几点开始的。
// 回来排第几位按后台「钟房规则」的 backToEnd 算：排到队尾的是本工种在岗人数 + 1；回到原位的按他原来的排位值在本工种在岗的人里数。
// 原因与开始时间取今天最后一条「暂离」的钟房日志（暂离时写的原因本来就记在那里），不另记。
// 只读；不引钟房模块（钟房引它），排位的工种、排位值由钟房传进来。

import type { BoardAway, TechState } from '@shared/clockroom';
import type { Db } from '../db';

interface QueueStatus {
  state: TechState;
  queueKey: Date | null;
}

/** 回来排第几位：保留原位时按排位值（同一刻按技师编号）在本工种在岗的人里数，排队尾的排在本工种最后 */
export function awayPosition(statuses: Map<number, QueueStatus>, kindOf: (id: number) => string, id: number, backToEnd: boolean): number | null {
  const me = statuses.get(id);
  if (!me || me.state !== 'rest') return null;
  const kind = kindOf(id);
  const sameKind = [...statuses].filter(([other, s]) => s.state === 'on' && s.queueKey && kindOf(other) === kind);
  if (backToEnd) return sameKind.length + 1;
  if (!me.queueKey) return null;
  const mine = me.queueKey.getTime();
  return sameKind.filter(([other, s]) => s.queueKey!.getTime() < mine || (s.queueKey!.getTime() === mine && other < id)).length + 1;
}

/** 看板上每位暂离技师的回来排位、原因、开始时间 */
export async function awayInfo(db: Db, today: string, statuses: Map<number, QueueStatus>, kindOf: (id: number) => string, backToEnd: boolean): Promise<Map<number, BoardAway>> {
  const ids = [...statuses].filter(([, s]) => s.state === 'rest').map(([id]) => id);
  const out = new Map<number, BoardAway>();
  if (!ids.length) return out;
  const events = await db<{ technicianId: number; reason: string | null; at: string }[]>`
    SELECT DISTINCT ON (technician_id) technician_id, detail->>'reason' AS reason, created_at AS at FROM technician_events
    WHERE business_date = ${today} AND kind = 'rest' AND technician_id IN ${db(ids)}
    ORDER BY technician_id, id DESC`;
  const eventOf = new Map(events.map((e) => [Number(e.technicianId), e]));
  for (const id of ids) {
    const e = eventOf.get(id);
    out.set(id, { position: awayPosition(statuses, kindOf, id, backToEnd), reason: e?.reason ?? '', since: e ? new Date(e.at).toISOString() : null });
  }
  return out;
}

// 技师超时（技师 12.02，docs/TECH_V1202.md 第 4 节；口径在 src/shared/technician-timeouts.ts）：
//   · GET /api/clockroom/call-log?date：钟房「叫号记录」页签——这一天每一次叫号（派钟）、到房用了几分钟、超时标红，每位技师超时几次；
//   · GET /api/reports/technicians/timeouts?from&to：「技师业绩 → 超时统计」——按日期段看每位技师的准备超时与下钟超时。
// 只读：钟单本来就记了派钟（created_at）、到房核对（tag_checked_at）、上钟（started_at）、下钟（ended_at），不另记，读的时候算。
// 结账时一起收尾、从没上过钟的（上钟、下钟记在同一刻）不算到房，也不算下钟超时。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ISO_DATE } from '@shared/business-date';
import { MAX_CALL_STAT_DAYS } from '@shared/technician-stats';
import { arrivalOf, type CallLog, type CallLogRow, type CallLogTech, type TimeoutReport, type TimeoutSession, type TimeoutTechRow } from '@shared/technician-timeouts';
import { readSnapshot, type Db } from '../db';
import { guard } from '../auth/guard';
import type { Deps } from '../lib/context';
import { badRequest } from '../lib/errors';
import { parse } from '../lib/validate';
import { currentStoreId, storeIn } from '../lib/store-context';
import { businessDate } from './frontdesk';
import { loadTechnicians } from './technicians';
import { loadClockroomRules } from './clockroom';
import { withReportScope } from './stores';
import { START_OVERDUE_FIRST } from '@shared/clockroom-alerts';

/** 算准备超时的界线（12.08 第 2 批）：泡池准备期派的钟按记下的准备截止（过了才算），其余照叫号到房的超时分钟 */
const isLate = (calledAt: Date, until: Date, prepUntil: string | null, lateMinutes: number) =>
  prepUntil ? until.getTime() > new Date(prepUntil).getTime() : until.getTime() - calledAt.getTime() >= lateMinutes * 60_000;
const minutesBetween = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000));
const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);

export async function callLog(db: Db, date: string): Promise<CallLog> {
  const [now] = await db<{ now: string }[]>`SELECT now() AS now`;
  const at = new Date(now!.now);
  const rules = await loadClockroomRules(db);
  const rows = await db<
    {
      sessionId: number;
      sessionNo: string;
      technicianId: number;
      techNo: string;
      techName: string;
      tagCode: string;
      itemName: string;
      callType: CallLogRow['callType'];
      room: string | null;
      createdAt: string;
      tagCheckedAt: string | null;
      startedAt: string | null;
      endedAt: string | null;
      status: CallLogRow['status'];
      staffName: string;
      recalls: number;
      prepUntil: string | null;
    }[]
  >`
    SELECT s.id AS session_id, s.session_no, s.technician_id, t.tech_no, t.name AS tech_name, h.code AS tag_code, i.name AS item_name, s.call_type,
           coalesce(sp.bed_no, sp.code) AS room, s.created_at, s.tag_checked_at, s.started_at, s.ended_at, s.status, st.display_name AS staff_name, s.prep_until,
           (SELECT count(*)::int FROM technician_calls c WHERE c.session_id = s.id AND c.kind = 'manual') AS recalls
    FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id JOIN visits v ON v.id = s.visit_id JOIN hand_tags h ON h.id = v.tag_id
    JOIN service_items i ON i.id = s.item_id JOIN staff st ON st.id = s.created_by LEFT JOIN spaces sp ON sp.id = s.space_id
    WHERE s.business_date = ${date} AND t.store_id = ${currentStoreId()}
    ORDER BY s.created_at DESC, s.id DESC`;
  const out: CallLogRow[] = rows.map((r) => {
    const called = new Date(r.createdAt);
    const arrived = arrivalOf(r);
    // 还没到的：在等的算到现在，取消、退钟的算到取消那一刻
    const until = arrived ?? (r.status === 'waiting' ? at : r.endedAt ? new Date(r.endedAt) : at);
    const minutes = minutesBetween(called, until);
    const counted = arrived !== null || r.status === 'waiting';
    return {
      sessionId: Number(r.sessionId),
      sessionNo: r.sessionNo,
      technicianId: Number(r.technicianId),
      techNo: r.techNo,
      techName: r.techName,
      tagCode: r.tagCode,
      itemName: r.itemName,
      callType: r.callType,
      room: r.room,
      calledAt: called.toISOString(),
      arrivedAt: arrived?.toISOString() ?? null,
      minutes,
      late: counted && isLate(called, until, r.prepUntil, rules.callLateMinutes),
      status: r.status,
      staffName: r.staffName,
      recalls: r.recalls,
    };
  });
  const byTech = new Map<number, CallLogTech & { arrivals: number[] }>();
  for (const r of out) {
    const x = byTech.get(r.technicianId) ?? { technicianId: r.technicianId, techNo: r.techNo, techName: r.techName, calls: 0, late: 0, avgMinutes: null, arrivals: [] };
    x.calls += 1;
    if (r.late) x.late += 1;
    if (r.arrivedAt) x.arrivals.push(r.minutes);
    byTech.set(r.technicianId, x);
  }
  const techs = [...byTech.values()].map(({ arrivals, ...x }) => ({ ...x, avgMinutes: avg(arrivals) })).sort((a, b) => b.late - a.late || a.techNo.localeCompare(b.techNo, 'zh-CN', { numeric: true }));
  return { businessDate: date, serverTime: at.toISOString(), callLateMinutes: rules.callLateMinutes, rows: out, byTech: techs, late: out.filter((r) => r.late).length };
}

/** 按日期段的超时统计（营业日，含首尾）：每位技师准备超时、下钟超时几次，超时的钟单列最多 200 张 */
export async function timeoutReport(db: Db, from: string, to: string): Promise<TimeoutReport> {
  const rules = await loadClockroomRules(db);
  const rows = await db<
    {
      sessionNo: string;
      businessDate: string;
      technicianId: number;
      itemName: string;
      minutes: number;
      createdAt: string;
      tagCheckedAt: string | null;
      startedAt: string | null;
      endedAt: string | null;
      prepUntil: string | null;
      pausedSeconds: number;
    }[]
  >`
    SELECT s.session_no, s.business_date::text AS business_date, s.technician_id, i.name AS item_name, s.minutes, s.created_at, s.tag_checked_at, s.started_at, s.ended_at,
           s.prep_until, s.paused_seconds
    FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id JOIN service_items i ON i.id = s.item_id
    WHERE s.business_date BETWEEN ${from} AND ${to} AND s.status IN ('serving', 'done') AND ${storeIn(db, 't.store_id')}
    ORDER BY s.id`;
  const techs = await loadTechnicians(db);
  type Tally = TimeoutTechRow & { prep: number[]; over: number[] };
  const byTech = new Map<number, Tally>();
  /** 这位技师的一行（没有就新开一行），prep、over 先攒着各次的分钟数，最后算平均 */
  const rowOf = (technicianId: number) => {
    const had = byTech.get(technicianId);
    if (had) return had;
    const t = techs.get(technicianId);
    const row: Tally = {
      technicianId,
      techNo: t?.techNo ?? '',
      techName: t?.name ?? '',
      kind: t?.kind.trim() ?? '',
      sessions: 0,
      prepLate: 0,
      prepAvgMinutes: null,
      prepMaxMinutes: null,
      overrun: 0,
      overrunAvgMinutes: null,
      acceptTimeout: 0,
      startTimeout: 0,
      prep: [],
      over: [],
    };
    byTech.set(technicianId, row);
    return row;
  };
  const sessions: TimeoutSession[] = [];
  for (const r of rows) {
    const x = rowOf(Number(r.technicianId));
    x.sessions += 1;
    const arrived = arrivalOf(r);
    const base = { sessionNo: r.sessionNo, businessDate: r.businessDate, techNo: x.techNo, techName: x.techName, itemName: r.itemName };
    if (arrived) {
      const m = minutesBetween(new Date(r.createdAt), arrived);
      x.prep.push(m);
      if (isLate(new Date(r.createdAt), arrived, r.prepUntil, rules.callLateMinutes)) {
        x.prepLate += 1;
        sessions.push({ ...base, kind: 'prep', minutes: m });
      }
    }
    if (arrived && r.startedAt && r.endedAt) {
      // 包房终端暂停计时（迁移 990）：暂停的时间不算下钟超时
      const extra = minutesBetween(new Date(r.startedAt), new Date(r.endedAt)) - Math.round(Number(r.pausedSeconds ?? 0) / 60) - r.minutes;
      if (extra >= rules.overrunMinutes) {
        x.overrun += 1;
        x.over.push(extra);
        sessions.push({ ...base, kind: 'overrun', minutes: extra });
      }
    }
  }
  // 接单超时、起钟超时（技师板块第 3 批）：按钟房日志里系统记的那一条数（营业日在区间里）；钟单取消、改派走了的也算
  const alerts = await db<{ technicianId: number; accept: number; start: number }[]>`
    SELECT e.technician_id,
           count(*) FILTER (WHERE e.kind = 'to_end' AND e.detail->>'auto' = 'mobile_accept_timeout')::int AS accept,
           count(*) FILTER (WHERE e.kind = 'call' AND e.detail->>'auto' IN ${db(START_OVERDUE_FIRST)})::int AS start
    FROM technician_events e JOIN technicians t ON t.id = e.technician_id
    WHERE e.business_date BETWEEN ${from} AND ${to} AND ${storeIn(db, 't.store_id')}
      AND ((e.kind = 'to_end' AND e.detail->>'auto' = 'mobile_accept_timeout') OR (e.kind = 'call' AND e.detail->>'auto' IN ${db(START_OVERDUE_FIRST)}))
    GROUP BY e.technician_id`;
  for (const a of alerts) {
    const x = rowOf(Number(a.technicianId));
    x.acceptTimeout = a.accept;
    x.startTimeout = a.start;
  }
  const late = (r: TimeoutTechRow) => r.prepLate + r.overrun + r.acceptTimeout + r.startTimeout;
  const list = [...byTech.values()]
    .map(({ prep, over, ...x }) => ({ ...x, prepAvgMinutes: avg(prep), prepMaxMinutes: prep.length ? Math.max(...prep) : null, overrunAvgMinutes: avg(over) }))
    .sort((a, b) => late(b) - late(a) || b.prepLate - a.prepLate || a.techNo.localeCompare(b.techNo, 'zh-CN', { numeric: true }));
  return {
    from,
    to,
    callLateMinutes: rules.callLateMinutes,
    overrunMinutes: rules.overrunMinutes,
    rows: list,
    sessions: sessions.sort((a, b) => b.minutes - a.minutes).slice(0, 200),
    totals: {
      sessions: list.reduce((n, r) => n + r.sessions, 0),
      prepLate: list.reduce((n, r) => n + r.prepLate, 0),
      overrun: list.reduce((n, r) => n + r.overrun, 0),
      acceptTimeout: list.reduce((n, r) => n + r.acceptTimeout, 0),
      startTimeout: list.reduce((n, r) => n + r.startTimeout, 0),
    },
  };
}

const dayMs = 86_400_000;
const DateQuery = z.object({ date: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD').optional() });
const RangeQuery = z.object({ from: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD'), to: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD') });

export function registerTechnicianTimeoutRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/clockroom/call-log', { preHandler: guard('technician.dispatch') }, async (req) => {
    const { date } = parse(DateQuery, req.query ?? {});
    return callLog(sql, date ?? (await businessDate(sql, deps, new Date())));
  });
  app.get('/api/reports/technicians/timeouts', { preHandler: guard('report.technicians') }, async (req) => {
    const q = parse(RangeQuery, req.query);
    if (q.to < q.from) throw badRequest('结束日期不能早于开始日期');
    if (Math.round((Date.parse(q.to) - Date.parse(q.from)) / dayMs) + 1 > MAX_CALL_STAT_DAYS) throw badRequest(`一次最多看 ${MAX_CALL_STAT_DAYS} 天`);
    return withReportScope(sql, req, () => readSnapshot(sql, (tx) => timeoutReport(tx, q.from, q.to)));
  });
}

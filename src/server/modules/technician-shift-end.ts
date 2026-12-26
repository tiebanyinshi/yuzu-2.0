// 班次结束自动下牌（店主 2026-12-13 第一份技师需求第 6 条，docs/TECH_1213.md 第 7 节；默认关，TO11–TO14）。
//   开关是钟房规则里的 shiftEndAutoOff（规则中心「钟房与轮钟」）：店主在后台「技师 → 钟房规则」改；有「技师提成绩效」的
//   （保健部负责人〔高级管理员〕、店总，TO12）在「技师管理 → 技师班次」开关（PUT /api/technician-admin/shift-end-auto-off）。
//   每分钟的任务：今天排了班、班次结束时刻刚过（2 小时内）的技师——
//     · 在岗 / 暂离、手上没钟：马上下牌，钟房日志记「班次结束·自动下牌」（谁、哪个班、什么时候）；
//     · 还在钟上（或派了没上）：记「下钟后下牌」——仍在服务中，不再接新的派钟、轮钟；下钟后自动下牌（signOutIfDone）；
//       下钟时已进了下一个班次（例如晚班1 跨 00:00 进了晚班2）的留在牌上、人工下牌（TO13）；
//     · 未上牌、休假、加班、已经有人记了下钟后下牌（人工整班下班）的不动——人工的为准，不重复记；每位每个班次只做一次（TO14）。
// 锁：与上牌、下牌相同——技师队列锁 → 技师状态（docs/LOCKING.md 第 1 节钟房）；一位技师一个事务，位置写在最后。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDayStart } from '@shared/business-date';
import { shiftWindow } from '@shared/technician-admin';
import { guardAny } from '../auth/guard';
import { ctxOf, type Deps } from '../lib/context';
import { saveRuleSetting } from '../lib/rule-settings';
import { currentStoreId } from '../lib/store-context';
import { countIsolated, sumStores } from '../lib/store-sweep';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { loadSettings } from './settings';
import { businessDate } from './frontdesk';
import { busySessionOf, loadClockroomRules, lockQueue, logEvent, offStatus, statusMap, writeStatus } from './clockroom';
import { scheduleOn } from './technician-day';
import { locateSignOut } from './locations';
import { systemStaffId } from './system-staff';

/** 班次结束超过这么久才看到的（应用停了、规则刚打开）不再补下牌 */
export const SHIFT_END_GRACE_MINUTES = 120;

interface Due {
  technicianId: number;
  shift: { id: number; name: string };
  end: number;
  next: { name: string; start: number } | null;
}

/** 每分钟的任务：今天班次刚结束的技师，按规则下牌或记下钟后下牌。返回这一次处理的人数 */
export async function sweepShiftEnds(deps: Pick<Deps, 'sql' | 'config'>, now = new Date()): Promise<number> {
  return sumStores(deps.sql, async () => {
    if (!(await loadClockroomRules(deps.sql)).shiftEndAutoOff) return 0;
    return countIsolated(
      await dueOf(deps, now),
      (d) => endOne(deps, d, now),
      (d) => `技师 ${d.technicianId} 班次结束下牌`,
    );
  });
}

/** 今天班次结束时刻已过（宽限内）、这个班次还没处理过的技师 */
async function dueOf(deps: Pick<Deps, 'sql' | 'config'>, now: Date): Promise<Due[]> {
  const { sql } = deps;
  const today = await businessDate(sql, deps as Deps, now);
  const startHour = (await loadSettings(sql)).businessDayStartHour;
  const zero = businessDayStart(today, deps.config.timezone, 0).getTime();
  const shifts = (
    await sql<{ id: number; name: string; startMinute: number; endMinute: number }[]>`
    SELECT id, name, start_minute, end_minute FROM technician_shifts WHERE store_id = ${currentStoreId()} AND active`
  ).map((s) => ({
    id: Number(s.id),
    name: s.name,
    ...shiftWindow(zero, startHour, s),
  }));
  const done = new Set(
    (
      await sql<{ key: string }[]>`
      SELECT technician_id || ':' || (detail->>'shiftId') AS key FROM technician_events
      WHERE business_date = ${today} AND kind IN ('sign_out', 'roll') AND detail->>'auto' = 'shift_end'`
    ).map((r) => r.key),
  );
  const out: Due[] = [];
  for (const [technicianId, day] of await scheduleOn(sql, today)) {
    if (day.rest || !day.shift) continue;
    const { end } = shiftWindow(zero, startHour, day.shift);
    if (end > now.getTime() || now.getTime() - end > SHIFT_END_GRACE_MINUTES * 60_000 || done.has(`${technicianId}:${day.shift.id}`)) continue;
    const next = shifts.filter((s) => s.start >= end).sort((a, b) => a.start - b.start)[0];
    out.push({ technicianId, shift: { id: day.shift.id, name: day.shift.name }, end, next: next ? { name: next.name, start: next.start } : null });
  }
  return out;
}

async function endOne(deps: Pick<Deps, 'sql' | 'config'>, d: Due, at: Date): Promise<boolean> {
  return withTx(deps.sql, async (tx) => {
    await lockQueue(tx);
    const today = await businessDate(tx, deps as Deps, at);
    const [again] = await tx<{ id: number }[]>`
      SELECT id FROM technician_events
      WHERE technician_id = ${d.technicianId} AND business_date = ${today} AND kind IN ('sign_out', 'roll') AND detail->>'auto' = 'shift_end' AND detail->>'shiftId' = ${String(d.shift.id)}
      LIMIT 1`;
    if (again) return false;
    const [t] = await tx<{ active: boolean; storeId: number }[]>`SELECT active, store_id FROM technicians WHERE id = ${d.technicianId}`;
    if (!t?.active || Number(t.storeId) !== currentStoreId()) return false;
    const s = (await statusMap(tx, today)).get(d.technicianId) ?? offStatus;
    // 未上牌、休假（人工下牌、批了假的为准）、加班、已经记了下钟后下牌的不动
    if ((s.state !== 'on' && s.state !== 'rest') || s.overtime || s.offAfter) return false;
    const staffId = await systemStaffId(tx);
    const base = { auto: 'shift_end', shiftId: d.shift.id, shift: d.shift.name };
    const busy = await busySessionOf(tx, d.technicianId);
    if (busy) {
      await writeStatus(tx, d.technicianId, today, { ...s, offAfter: true, overtime: false }, staffId, at);
      const next = d.next ? { nextShift: d.next.name, nextStart: new Date(d.next.start).toISOString() } : {};
      await logEvent(tx, { technicianId: d.technicianId, kind: 'roll', detail: { ...base, mark: 'after', session: busy.sessionNo, ...next }, staffId, businessDate: today, at });
      return true;
    }
    await writeStatus(tx, d.technicianId, today, { ...s, state: 'off', offAfter: false, overtime: false }, staffId, at);
    await logEvent(tx, { technicianId: d.technicianId, kind: 'sign_out', detail: { ...base, from: s.state, end: new Date(d.end).toISOString() }, staffId, businessDate: today, at });
    await locateSignOut(tx, d.technicianId, { at, staffId });
    return true;
  });
}

const ToggleInput = z.object({ enabled: z.boolean('请选开还是关') });

export function registerShiftEndRoutes(app: FastifyInstance, deps: Deps) {
  // 技师管理 → 技师班次里的开关（TO12）：只改这一项，其余钟房规则照旧（同一份设置、同一套保存与审计）
  app.put('/api/technician-admin/shift-end-auto-off', { preHandler: guardAny('technician.performance', 'settings.manage') }, async (req) => {
    const { enabled } = parse(ToggleInput, req.body);
    const saved = await saveRuleSetting(deps.sql, 'clockroom_rules', loadClockroomRules, (before) => ({ ...before, shiftEndAutoOff: enabled }), ctxOf(req));
    return { shiftEndAutoOff: saved.shiftEndAutoOff };
  });
}

// 整班上下班（技师 12.02，docs/TECH_V1202.md 第 2 节；规则在 src/shared/clockroom-roll.ts）。
//   · GET  /api/clockroom/shift-roll?mode=on|off：今天排了班的班次与名单、每位照默认点下去会怎样、今天的点到记录；
//   · POST /api/clockroom/shift-on、/shift-off：按班次一次点到。一个操作编号（technician_state）、一个事务，全部生效或全部不生效。
// 锁：与上牌、下牌相同——技师队列锁 → 技师状态（docs/LOCKING.md 第 1 节钟房）；位置写在最后。
// 每位记一条钟房日志（detail.roll = 操作编号）：改了状态的记上牌 / 休假 / 下牌，没改状态的（推迟、本来就是、下钟后下牌、加班、没动）记「整班点到」。
// 页面上看到的状态可能已经过时：服务端按点到那一刻的状态定每位的结果（rollResult），照实记下、照实返回，不因为某一位对不上整批拒绝。

import { z } from 'zod';
import { ROLL_OFF_MARKS, ROLL_ON_MARKS, rollResult, type RollMark, type RollMode, type RollRecord, type RollResult, type RollRow, type ShiftRollView } from '@shared/clockroom-roll';
import type { Db, Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { conflict } from '../lib/errors';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { businessDate } from './frontdesk';
import { loadTechnicians } from './technicians';
import { scheduleOn, type DaySchedule } from './technician-day';
import { clockroomBoard, lockQueue, logEvent, offStatus, statusMap, writeStatus, type Status, runTechnicianOp } from './clockroom';
import { locateSignIn, locateSignOut } from './locations';
import { whiteboardJudge } from './clockroom-board-extra';

/** 手上还没结束的钟（在钟上的优先）：技师编号 → 钟单 */
async function busyMap(db: Db) {
  const rows = await db<{ technicianId: number; sessionNo: string; status: 'waiting' | 'serving' }[]>`
    SELECT DISTINCT ON (s.technician_id) s.technician_id, s.session_no, s.status
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id JOIN technicians t ON t.id = s.technician_id
    WHERE s.status IN ('waiting', 'serving') AND v.status = 'open' AND t.store_id = ${currentStoreId()}
    ORDER BY s.technician_id, (s.status = 'serving') DESC, s.id`;
  return new Map(rows.map((r) => [Number(r.technicianId), { sessionNo: r.sessionNo, status: r.status }]));
}

const byTechNo = (a: { techNo: string }, b: { techNo: string }) => a.techNo.localeCompare(b.techNo, 'zh-CN', { numeric: true });

/** 今天排了班的班次与名单（只读） */
async function rollShifts(db: Db, today: string, mode: RollMode) {
  const [techs, statuses, schedule, busy] = await Promise.all([loadTechnicians(db), statusMap(db, today), scheduleOn(db, today), busyMap(db)]);
  const shifts = new Map<number, { shift: NonNullable<DaySchedule['shift']>; rows: RollRow[] }>();
  for (const [technicianId, day] of schedule) {
    const t = techs.get(technicianId);
    // 1205-10：未挂牌的不点到（排班里留着的也不列）
    if (!t || !t.active || !t.listed || day.rest || !day.shift) continue;
    const s = statuses.get(technicianId) ?? offStatus;
    const base = { state: s.state, suspended: !!t.suspendedAt, approvedLeave: !!s.approvedLeave, busy: busy.get(technicianId) ?? null, overtime: !!s.overtime };
    const mark: RollMark = mode === 'on' ? 'on' : 'off';
    const row: RollRow = {
      technicianId,
      techNo: t.techNo,
      name: t.name,
      kind: t.kind.trim(),
      ...base,
      offAfterSession: s.state !== 'off' && !!s.offAfter,
      overtime: s.state !== 'off' && !!s.overtime,
      mark,
      expect: rollResult(mode, mark, base),
    };
    const entry = shifts.get(day.shift.id) ?? { shift: day.shift, rows: [] };
    entry.rows.push(row);
    shifts.set(day.shift.id, entry);
  }
  const order = await db<{ id: number }[]>`SELECT id FROM technician_shifts WHERE store_id = ${currentStoreId()} ORDER BY sort_order, start_minute, id`;
  const rank = new Map(order.map((r, i) => [Number(r.id), i]));
  return {
    list: [...shifts.values()].sort((a, b) => (rank.get(a.shift.id) ?? 999) - (rank.get(b.shift.id) ?? 999)).map((x) => ({ ...x, rows: x.rows.sort(byTechNo) })),
    techs,
    statuses,
    busy,
  };
}

/** 今天的点到记录（新的在前）：按操作编号把钟房日志归成一次一次 */
export async function rollRecords(db: Db, today: string): Promise<RollRecord[]> {
  const rows = await db<{ roll: string; createdAt: string; staffName: string; technicianId: number | null; techNo: string | null; name: string | null; detail: Record<string, unknown> }[]>`
    SELECT e.detail->>'roll' AS roll, e.created_at, st.display_name AS staff_name, e.technician_id, t.tech_no, t.name, e.detail
    FROM technician_events e JOIN staff st ON st.id = e.staff_id LEFT JOIN technicians t ON t.id = e.technician_id
    WHERE e.business_date = ${today} AND e.detail ? 'roll' AND coalesce(t.store_id, 1) = ${currentStoreId()}
    ORDER BY e.id`;
  const byRoll = new Map<string, RollRecord>();
  const offLines = new Map<string, { technicianId: number; label: string }[]>();
  for (const r of rows) {
    const d = r.detail;
    const rec = byRoll.get(r.roll) ?? {
      id: r.roll,
      mode: (d.mode === 'off' ? 'off' : 'on') as RollMode,
      shiftName: typeof d.shift === 'string' ? d.shift : '',
      at: new Date(r.createdAt).toISOString(),
      staffName: r.staffName,
      lines: [],
    };
    rec.lines.push({ techNo: r.techNo ?? '', name: r.name ?? '', mark: d.mark as RollMark, result: d.result as RollResult });
    byRoll.set(r.roll, rec);
    // 下了牌的、留下加班的才看白板（在钟上的「下钟后下牌」不算）
    if (rec.mode === 'off' && r.technicianId && (d.result === 'signed_out' || d.result === 'overtime')) {
      offLines.set(r.roll, [...(offLines.get(r.roll) ?? []), { technicianId: r.technicianId, label: `${r.techNo ?? ''} 号 ${r.name ?? ''}`.trim() }]);
    }
  }
  const recs = [...byRoll.values()].reverse();
  if (recs.some((r) => r.mode === 'off')) {
    const white = await whiteboardJudge(db, today);
    for (const rec of recs) if (rec.mode === 'off') rec.whiteboard = (offLines.get(rec.id) ?? []).filter((x) => white(x.technicianId, Date.parse(rec.at))).map((x) => x.label);
  }
  return recs;
}

export async function shiftRollView(deps: Deps, mode: RollMode): Promise<ShiftRollView> {
  const today = await businessDate(deps.sql, deps, new Date());
  const { list } = await rollShifts(deps.sql, today, mode);
  return { businessDate: today, mode, shifts: list, rolls: await rollRecords(deps.sql, today) };
}

const ModeQuery = z.object({ mode: z.enum(['on', 'off'], '请选整班上班还是整班下班') });
export const parseRollMode = (raw: unknown) => parse(ModeQuery, raw ?? {}).mode;

const rollInput = <M extends readonly [string, ...string[]]>(marks: M) =>
  z.object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    shiftId: z.number('请选班次').int().positive('请选班次'),
    marks: z
      .array(z.object({ technicianId: z.number().int().positive(), mark: z.enum(marks, '点到的选项不正确') }))
      .min(1, '这一班没有要点到的技师')
      .max(300, '一次最多点 300 位'),
  });
const ShiftOnInput = rollInput(ROLL_ON_MARKS);
const ShiftOffInput = rollInput(ROLL_OFF_MARKS);

/** 整班上班 / 整班下班：返回这一次的点到记录 */
export async function shiftRoll(deps: Deps, mode: RollMode, raw: unknown, ctx: OpContext): Promise<RollRecord> {
  const input = parse(mode === 'on' ? ShiftOnInput : ShiftOffInput, raw);
  const ids = input.marks.map((m) => m.technicianId);
  if (new Set(ids).size !== ids.length) throw conflict('ROLL_DUPLICATE', '同一位技师点了两次，请刷新后重试');
  const marks = [...input.marks].sort((a, b) => a.technicianId - b.technicianId);
  await runTechnicianOp(deps, ctx.actor, input.clientKey, { op: `shift_${mode}`, shiftId: input.shiftId, marks }, async (tx) => {
    await apply(tx);
    // 编号记在点到的第一位技师上；replay 时按编号从钟房日志里找回这一次的记录
    return marks[0]!.technicianId;
  });
  const today = await businessDate(deps.sql, deps, ctx.at ?? new Date());
  const rec = (await rollRecords(deps.sql, today)).find((r) => r.id === input.clientKey);
  // 原样重提时营业日已经换了：记录还在原来那一天，照提交的内容回一份
  return rec ?? { id: input.clientKey, mode, shiftName: '', at: new Date().toISOString(), staffName: ctx.actor.displayName, lines: [] };

  async function apply(tx: Tx) {
    const at = ctx.at ?? new Date();
    await lockQueue(tx);
    const today = await businessDate(tx, deps, at);
    const { list, techs, statuses, busy } = await rollShifts(tx, today, mode);
    const entry = list.find((x) => x.shift.id === input.shiftId);
    if (!entry) throw conflict('ROLL_SHIFT_EMPTY', '今天这一班没有排技师（排班刚改过？），请刷新后重试');
    const inShift = new Set(entry.rows.map((r) => r.technicianId));
    const stray = marks.filter((m) => !inShift.has(m.technicianId)).map((m) => techs.get(m.technicianId));
    if (stray.length) {
      throw conflict('ROLL_NOT_IN_SHIFT', `${stray.map((t) => (t ? `${t.techNo} 号 ${t.name}` : '有一位技师')).join('、')}今天不在「${entry.shift.name}」（排班刚改过？），请刷新后重试`);
    }
    const signedIn: number[] = [];
    let i = 0;
    // 按名单的先后（工号）逐位点：上班的按这个先后排到队尾
    const markOf = new Map(marks.map((m) => [m.technicianId, m.mark]));
    for (const { technicianId } of entry.rows.filter((r) => markOf.has(r.technicianId))) {
      const mark = markOf.get(technicianId)!;
      const t = techs.get(technicianId)!;
      const s: Status = statuses.get(technicianId) ?? offStatus;
      const result = rollResult(mode, mark, { state: s.state, suspended: !!t.suspendedAt, approvedLeave: !!s.approvedLeave, busy: busy.get(technicianId) ?? null, overtime: !!s.overtime });
      const inStore = s.state === 'on' || s.state === 'rest';
      const detail = { roll: input.clientKey, mode, shift: entry.shift.name, mark, result };
      const event = (kind: 'sign_in' | 'sign_out' | 'leave' | 'roll') => logEvent(tx, { technicianId, kind, detail, staffId: ctx.actor.id, businessDate: today, at });
      switch (result) {
        case 'signed_in':
          // 上班的排到各自工种的队尾，按工号先后（同一时刻按毫秒错开）
          await writeStatus(tx, technicianId, today, { state: 'on', queueKey: new Date(at.getTime() + i++), rejectStreak: 0 }, ctx.actor.id, at);
          signedIn.push(technicianId);
          await event('sign_in');
          break;
        case 'leave':
          await writeStatus(tx, technicianId, today, { ...s, state: 'leave', queueKey: s.queueKey ?? at, offAfter: false, overtime: false }, ctx.actor.id, at);
          await event('leave');
          if (inStore) await locateSignOut(tx, technicianId, { at, staffId: ctx.actor.id });
          break;
        case 'signed_out':
          await writeStatus(tx, technicianId, today, { ...s, state: 'off', offAfter: false, overtime: false }, ctx.actor.id, at);
          await event('sign_out');
          if (inStore) await locateSignOut(tx, technicianId, { at, staffId: ctx.actor.id });
          break;
        case 'after':
          await writeStatus(tx, technicianId, today, { ...s, offAfter: true, overtime: false }, ctx.actor.id, at);
          await event('roll');
          break;
        case 'overtime':
          await writeStatus(tx, technicianId, today, { ...s, overtime: true, offAfter: false }, ctx.actor.id, at);
          await event('roll');
          break;
        default:
          await event('roll');
      }
    }
    await locateSignIn(tx, signedIn, { at, staffId: ctx.actor.id });
  }
}

// ───────────────────────── 全部上牌（8.1.15 起在 clockroom.ts，技师 12.02 搬来：那个文件到了 1500 行） ─────────────────────────

/** 全部上牌：在职、今天还没上牌的技师按名册顺序上牌（已在岗、休息、休假、停牌的不动；8.1.15 起今天排休的也不动；1205-10 未挂牌的不动） */
export async function signInAll(deps: Deps, ctx: OpContext) {
  await withTx(deps.sql, async (tx) => {
    const at = ctx.at ?? new Date();
    await lockQueue(tx);
    const today = await businessDate(tx, deps, at);
    const statuses = await statusMap(tx, today);
    // 8.1.15：排班表上今天排休的跳过（要上可以单独点上牌）
    const schedule = await scheduleOn(tx, today);
    let i = 0;
    const signed: number[] = [];
    for (const t of (await loadTechnicians(tx)).values()) {
      if (!t.active || !t.listed || t.suspendedAt || (statuses.get(t.id)?.state ?? 'off') !== 'off' || schedule.get(t.id)?.rest) continue;
      const key = new Date(at.getTime() + i++);
      await writeStatus(tx, t.id, today, { state: 'on', queueKey: key, rejectStreak: 0 }, ctx.actor.id, at);
      await logEvent(tx, { technicianId: t.id, kind: 'sign_in', detail: { all: true }, staffId: ctx.actor.id, businessDate: today, at });
      signed.push(t.id);
    }
    await locateSignIn(tx, signed, { at, staffId: ctx.actor.id });
  });
  return clockroomBoard(deps.sql, deps);
}

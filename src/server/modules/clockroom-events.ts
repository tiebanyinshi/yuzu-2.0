// 钟房日志（8.2.2 从 clockroom.ts 拆出来：那个文件快到 1500 行）：按营业日列出钟房的每一件事，每条写成一句话。

import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import { EVENT_KIND_LABELS, type ClockEvent, type ClockEventKind } from '@shared/clockroom';
import { ROLL_MARK_LABELS, ROLL_MODE_LABELS, ROLL_RESULT_LABELS, type RollMark, type RollMode, type RollResult } from '@shared/clockroom-roll';
import type { Db } from '../db';
import { currentStoreId } from '../lib/store-context';
import { statusMap } from './clockroom';

const CALL: Record<CallType, string> = CALL_TYPE_LABELS;

/** 整班点到那一次是什么：「整班上班（早班）」 */
const rollOf = (d: Record<string, unknown>) => `${ROLL_MODE_LABELS[d.mode as RollMode] ?? '整班点到'}${typeof d.shift === 'string' && d.shift ? `（${d.shift}）` : ''}`;

function eventText(kind: ClockEventKind, d: Record<string, unknown>): string {
  const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
  if (d.roll && kind !== 'roll') return `${rollOf(d)}：${ROLL_RESULT_LABELS[d.result as RollResult] ?? ROLL_MARK_LABELS[d.mark as RollMark] ?? ''}`;
  switch (kind) {
    case 'dispatch':
      return `${s('tag')} ${s('item')} × ${d.clocks ?? 1}（${CALL[d.callType as CallType] ?? ''}）${s('room') ? `，房间 ${s('room')}` : ''}${d.via === 'frontdesk' ? '，前台挂账' : ''}${d.via === 'assign' ? '，前台已点、钟房补派' : ''}${d.booking ? '，按预约' : ''}${d.backfill ? '，补录纸质单' : ''}`;
    case 'transfer':
      return `${d.to ? `转给 ${s('to')}` : `从 ${s('from')} 转来`}（${s('sessionNo')}）${s('reason') ? `：${s('reason')}` : ''}`;
    case 'sign_in':
      if (d.auto === 'leave_return') return `休假到期（${s('leave')}），自动上牌、排到队尾`;
      return d.from === 'leave' ? `取消休假，上牌${s('reason') ? `：${s('reason')}` : ''}` : s('reason');
    case 'sign_out':
      if (d.auto === 'shift_off') return '整班下班时还在钟上：下钟后自动下牌';
      return d.from === 'leave' ? `取消休假${s('reason') ? `：${s('reason')}` : ''}` : s('reason');
    case 'resume':
      return `复牌${s('suspendedReason') ? `（停牌原因：${s('suspendedReason')}）` : ''}${s('reason') ? `：${s('reason')}` : ''}`;
    case 'room':
      return d.to ? `${d.from ? `房间 ${s('from')} → ` : '选房间 '}${s('to')}` : `清掉房间 ${s('from')}`;
    case 'queue':
      if (d.undo) return `撤销调位：${s('undone')}${Array.isArray(d.restored) && d.restored.length > 1 ? `（${d.restored.length} 位回到原来的位置）` : '，回到原来的位置'}`;
      return d.before ? `调到 ${s('before')} 号前面${s('reason') ? `：${s('reason')}` : ''}` : s('reason');
    case 'roll':
      return `${rollOf(d)}：${ROLL_MARK_LABELS[d.mark as RollMark] ?? ''}${d.result && d.result !== d.mark ? ` · ${ROLL_RESULT_LABELS[d.result as RollResult] ?? ''}` : ''}`;
    case 'call':
      return `再叫一次${s('room') ? `，去 ${s('room')}` : ''}${typeof d.position === 'number' ? `（排第 ${d.position} 位）` : ''}`;
    case 'skip':
      return `轮到时跳过，派给 ${s('to')}${s('reason') ? `：${s('reason')}` : ''}`;
    case 'extend':
      return `加钟 × ${d.clocks ?? 1}（${CALL[d.callType as CallType] ?? ''}）`;
    case 'change':
      return d.to ? `换工种：${s('item')}，转给 ${s('to')}${s('reason') ? `（${s('reason')}）` : ''}` : `换项目：${s('from')} → ${s('item')}${s('reason') ? `（${s('reason')}）` : ''}`;
    case 'finish':
      return `${d.auto ? `自动下钟（${s('auto')}），` : ''}实际 ${d.minutes ?? '?'} 分钟（计划 ${d.planned ?? '?'} 分钟）`;
    default:
      return s('reason');
  }
}

/**
 * 能撤销的调排位（技师 12.02）：今天的调位、排到队尾（记了 moves 的），没撤销过，而且之后这几位的排位都没再动过
 * （排位值还是调完那一刻的：没派钟、没再调、没下牌）。撤销时服务端照样再核对一遍
 */
async function undoableIds(db: Db, today: string, rows: { id: number; kind: ClockEventKind; detail: Record<string, unknown> }[]): Promise<Set<number>> {
  const undone = new Set(rows.filter((r) => r.kind === 'queue' && r.detail?.undo).map((r) => Number(r.detail.undo)));
  const candidates = rows.filter((r) => (r.kind === 'queue' || r.kind === 'to_end') && Array.isArray(r.detail?.moves) && !undone.has(r.id));
  if (!candidates.length) return new Set();
  const statuses = await statusMap(db, today);
  const out = new Set<number>();
  for (const r of candidates) {
    const moves = r.detail.moves as { id: number; to: string }[];
    if (moves.every((m) => statuses.get(m.id)?.state === 'on' && statuses.get(m.id)?.queueKey?.getTime() === Date.parse(m.to))) out.add(r.id);
  }
  return out;
}

export async function clockEvents(db: Db, date: string, today?: string): Promise<ClockEvent[]> {
  const rows = await db<
    {
      id: number;
      createdAt: string;
      kind: ClockEventKind;
      technicianId: number | null;
      techNo: string | null;
      techName: string | null;
      sessionNo: string | null;
      staffName: string;
      detail: Record<string, unknown>;
    }[]
  >`
    SELECT e.id, e.created_at, e.kind, e.technician_id, t.tech_no, t.name AS tech_name, s.session_no, st.display_name AS staff_name, e.detail
    FROM technician_events e LEFT JOIN technicians t ON t.id = e.technician_id LEFT JOIN technician_sessions s ON s.id = e.session_id
    JOIN staff st ON st.id = e.staff_id
    WHERE e.business_date = ${date} AND coalesce(t.store_id, 1) = ${currentStoreId()} ORDER BY e.id DESC LIMIT 500`;
  const undoable = date === today ? await undoableIds(db, date, rows) : new Set<number>();
  return rows.map((r) => ({
    id: r.id,
    at: new Date(r.createdAt).toISOString(),
    kind: r.kind,
    technicianId: r.technicianId === null ? null : Number(r.technicianId),
    techNo: r.techNo,
    techName: r.techName,
    sessionNo: r.sessionNo,
    staffName: r.staffName,
    text: eventText(r.kind, r.detail ?? {}) || EVENT_KIND_LABELS[r.kind],
    ...(undoable.has(r.id) ? { undoable: true } : {}),
  }));
}

// 排位调到指定位置（8.1.40，docs/V8140_B.md 第 3 节）：把一位在岗技师直接调到同工种另一位在岗技师的前面。
// 以前只有「排到队尾」；店员要把叫回来的、补位的人插到某人前面时只能一个个排尾，现在一步调好。
//
// 排位就是 technician_status.queue_key（越早越靠前，同一时刻按技师编号）。调到 B 前面：把 A 的 queue_key 改成 B 的减 1 毫秒；
// B 前面那位与 B 之间挤不下（相差不到 2 毫秒、同一时刻）时，从 A 往前依次把挤着的人各提前 1 毫秒——只往前挪、相对顺序不变，
// B 和 B 后面的人一个都不动。排位按工种分开（8.1.38），所以只能调到同工种的人前面。
// 锁：与排到队尾相同，只拿技师队列锁再写技师状态（docs/LOCKING.md 第 1 节钟房）。
// 带操作编号（与休假、停牌、复牌同一类 technician_state，合并前 Codex 审查 fca1ba4）：结果不明时页面留着原请求，查回、原样重提或确认作废；
// 不然超时的那一笔迟到生效，会把之后另调的顺序盖掉。同一编号原样重提返回当前看板（已经调过的不再调），确认作废的编号迟到也不生效。

import { z } from 'zod';
import type { Db, Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { businessDate } from './frontdesk/common';
import { loadTechnicians } from './technicians';
import { clockroomBoard, lockQueue, logEvent, offStatus, runTechnicianOp, statusMap, writeStatus, type Status } from './clockroom';
import { totalQueueOrder } from './clockroom-order';

export const MoveBeforeInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 调到这位技师的前面 */
  beforeId: z.number('请选调到哪位技师前面').int().positive('请选调到哪位技师前面'),
  reason: z.string().trim().max(100, '原因最多 100 字').optional(),
});

/**
 * 按调好以后的顺序算新的 queue_key：order 是调好以后总队的顺序（mover 已经插在 before 前面），
 * 返回要改的技师 → 新的 queue_key（不用改的不在里面）。只往前挪，不动 before 和后面的人
 */
export function moveBeforeKeys(order: number[], keys: Map<number, number>, moverId: number): Map<number, number> {
  const at = order.indexOf(moverId);
  const out = new Map<number, number>();
  if (at < 0 || at === order.length - 1) return out;
  let next = keys.get(order[at + 1]!)!;
  const mover = next - 1;
  if (keys.get(moverId) !== mover) out.set(moverId, mover);
  next = mover;
  for (let i = at - 1; i >= 0; i--) {
    const id = order[i]!;
    const k = keys.get(id)!;
    if (k < next) break; // 已经排在前面了：再往前的也都对
    next -= 1;
    out.set(id, next);
  }
  return out;
}

/** 把 technicianId 调到 beforeId 前面（总队里，两位都在岗）；原因必填，记进钟房日志「调整排位」 */
export async function moveBefore(deps: Deps, technicianId: number, raw: unknown, ctx: OpContext) {
  const { clientKey, beforeId, reason = '' } = parse(MoveBeforeInput, raw);
  if (reason.length < 2) throw unprocessable('REASON_REQUIRED', '调位请写原因（至少 2 个字，例如：客人等着先叫他、补回刚才跳过的）');
  if (beforeId === technicianId) throw unprocessable('MOVE_SELF', '不能调到自己前面，请选另一位技师');
  await runTechnicianOp(deps, ctx.actor, clientKey, { technicianId, moveBefore: beforeId, reason }, async (tx) => {
    await apply(tx);
    return technicianId;
  });
  return clockroomBoard(deps.sql, deps);

  async function apply(tx: Tx) {
    const at = ctx.at ?? new Date();
    await lockQueue(tx);
    const techs = await loadTechnicians(tx);
    const me = techs.get(technicianId);
    const target = techs.get(beforeId);
    const [own] = await tx<{ id: number }[]>`SELECT id FROM technicians WHERE id = ${technicianId} AND store_id = ${currentStoreId()}`;
    if (!me || !own) throw notFound('技师不存在');
    if (!target) throw notFound('要调到前面的那位技师不存在，请刷新');
    const label = `${me.techNo} 号 ${me.name}`;
    const targetLabel = `${target.techNo} 号 ${target.name}`;
    const today = await businessDate(tx, deps, at);
    const statuses = await statusMap(tx, today);
    const mine: Status = statuses.get(me.id) ?? offStatus;
    const theirs: Status = statuses.get(target.id) ?? offStatus;
    if (mine.state !== 'on') throw conflict('NOT_ON', `${label}不在岗（暂离、休假、未上牌的不在排位里），不能调位`);
    if (theirs.state !== 'on') throw conflict('TARGET_NOT_ON', `${targetLabel}不在排位里（暂离、休假、未上牌），请选在岗的技师`);
    const current = totalQueueOrder(statuses);
    const rest = current.filter((id) => id !== me.id);
    const order = [...rest.slice(0, rest.indexOf(target.id)), me.id, ...rest.slice(rest.indexOf(target.id))];
    // 已经就在他前面：不改、不记日志
    if (order.every((id, i) => id === current[i])) return;
    const keys = new Map(order.map((id) => [id, statuses.get(id)!.queueKey!.getTime()]));
    const moves: QueueMove[] = [];
    for (const [id, key] of moveBeforeKeys(order, keys, me.id)) {
      moves.push({ id, from: new Date(keys.get(id)!).toISOString(), to: new Date(key).toISOString() });
      await writeStatus(tx, id, today, { ...statuses.get(id)!, queueKey: new Date(key) }, ctx.actor.id, at);
    }
    // 技师 12.02：记下这次动了谁、从哪到哪（撤销时照着改回去），以及调之前、之后排第几（第 4 批起是总排位）
    const from = current.indexOf(me.id) + 1;
    const to = order.indexOf(me.id) + 1;
    await logEvent(tx, {
      technicianId: me.id,
      kind: 'queue',
      detail: { reason, before: target.techNo, fromPosition: from, toPosition: to, total: true, moves },
      staffId: ctx.actor.id,
      businessDate: today,
      at,
    });
  }
}

// ───────────────────────── 撤销调位（技师 12.02） ─────────────────────────

/** 一次调位动了谁：排位值从哪到哪（ISO 时刻，毫秒） */
interface QueueMove {
  id: number;
  from: string;
  to: string;
}

const UndoQueueInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 撤销哪一条钟房日志（调排位、排到队尾） */
  eventId: z.number('请选要撤销的调位').int().positive('请选要撤销的调位'),
});

/**
 * 撤销一次调位（技师 12.02：误把 1337 号从第 2 位拖到第 10 位，撤不回来）。只撤今天的调排位、排到队尾（记了 moves 的），
 * 而且调完以后这几位的排位都没再动过——派了钟、又调过、下了牌的不能撤（不然会把之后的顺序打乱），请用「调排位」手动调回。
 * 一次调位只能撤一次；撤销本身记一条「调整排位」（不带 moves，不能再撤）。锁与调位相同：技师队列锁 → 技师状态。
 * 带操作编号（technician_state）：原样重提返回当前看板，确认作废的迟到也不生效。
 */
export async function undoQueueMove(deps: Deps, raw: unknown, ctx: OpContext) {
  const { clientKey, eventId } = parse(UndoQueueInput, raw);
  // 编号记在被调的那位技师上（同调排位）
  await runTechnicianOp(deps, ctx.actor, clientKey, { undoQueue: eventId }, apply);
  return clockroomBoard(deps.sql, deps);

  async function apply(tx: Tx): Promise<number> {
    const at = ctx.at ?? new Date();
    await lockQueue(tx);
    const [e] = await tx<{ id: number; kind: string; technicianId: number; businessDate: string; detail: Record<string, unknown>; techNo: string }[]>`
      SELECT e.id, e.kind, e.technician_id, e.business_date::text AS business_date, e.detail, t.tech_no
      FROM technician_events e JOIN technicians t ON t.id = e.technician_id
      WHERE e.id = ${eventId} AND t.store_id = ${currentStoreId()}`;
    if (!e) throw notFound('这条钟房记录不存在，请刷新');
    const moves = Array.isArray(e.detail.moves) ? (e.detail.moves as QueueMove[]) : null;
    if ((e.kind !== 'queue' && e.kind !== 'to_end') || !moves) throw unprocessable('UNDO_NOT_SUPPORTED', '这一条不能撤销：只有调排位、排到队尾能撤销');
    const today = await businessDate(tx, deps, at);
    if (e.businessDate !== today) throw conflict('UNDO_STALE', '这是之前营业日的调位，不能撤销');
    const [done] = await tx<{ id: number }[]>`
      SELECT id FROM technician_events WHERE business_date = ${today} AND kind = 'queue' AND detail->>'undo' = ${String(eventId)} LIMIT 1`;
    if (done) throw conflict('UNDO_DONE', '这一次调位已经撤销过了');
    const techs = await loadTechnicians(tx);
    const statuses = await statusMap(tx, today);
    const changed = moves.filter((m) => {
      const s = statuses.get(m.id);
      return !s || s.state !== 'on' || s.queueKey?.getTime() !== Date.parse(m.to);
    });
    if (changed.length) {
      const names = changed.map((m) => (techs.get(m.id) ? `${techs.get(m.id)!.techNo} 号` : '有一位技师')).join('、');
      throw conflict('UNDO_CHANGED', `调完以后${names}的排位又变过（派了钟、又调过、暂离或下了牌），撤销会打乱之后的顺序；请用「调排位」手动调回`);
    }
    for (const m of moves) await writeStatus(tx, m.id, today, { ...statuses.get(m.id)!, queueKey: new Date(m.from) }, ctx.actor.id, at);
    const undone = e.kind === 'to_end' ? `${e.techNo} 号排到队尾` : `${e.techNo} 号调到 ${typeof e.detail.before === 'string' ? e.detail.before : '?'} 号前面`;
    await logEvent(tx, {
      technicianId: e.technicianId,
      kind: 'queue',
      detail: { undo: eventId, undone, restored: moves.map((m) => m.id) },
      staffId: ctx.actor.id,
      businessDate: today,
      at,
    });
    return Number(e.technicianId);
  }
}

/**
 * 「结果待确认」按编号查回（frontdesk/visits.ts 的 lookupFrontdeskOp）：technician_state 这一类的编号记在哪位技师上；分不清给空。
 * 2026-12-24 以前技师手机端的接钟、到岗起钟、下钟记的是钟单号（Issue #976），库里还有这种旧行，和技师号都是小整数、长得一样。三样里有一样才认作技师号：
 *   · 提交的账号就是这位技师本人的（手机端现在的写法）；
 *   · 那时候还没有这个号的钟单，不可能是钟单号；
 *   · 同一个人在同一时候给这位技师记过钟房日志（钟房的停牌、休假、调排位、点到、叫来加班；手机端的换绑了账号以后也靠它）
 */
export async function technicianOfOp(db: Db, key: string): Promise<number | null> {
  const [t] = await db<{ id: number }[]>`
    SELECT t.id::int AS id FROM idempotency_keys k JOIN technicians t ON t.id = k.ref_id
     WHERE k.key = ${key} AND k.op_type = 'technician_state'
       AND (t.staff_id = k.staff_id
         OR NOT EXISTS (SELECT 1 FROM technician_sessions s WHERE s.id = k.ref_id AND s.created_at <= k.created_at)
         OR EXISTS (SELECT 1 FROM technician_events e WHERE e.technician_id = t.id AND e.staff_id = k.staff_id
                       AND e.created_at BETWEEN k.created_at - interval '1 minute' AND k.created_at + interval '1 minute'))`;
  return t?.id ?? null;
}

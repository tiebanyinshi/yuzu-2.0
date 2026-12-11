// 待清房指排服务员清扫（房态功能优化需求 7，店主 2026-12-11；设计见 docs/CRM_ROOM_FLOW.md 第 35 节）：
//   · 一键分配：没人在扫的待清房，按「待清最久的先分、给手上最少的那位」均匀分给当班的服务员（OA 考勤今天打了上班卡、没打下班卡的；
//     这家店没用考勤的，能打扫的都算当班）——RF44 待确认；
//   · 手动指派：主管在房间上指定一位，覆盖原来的（原来那一条记「已改派」）；
//   · 点「清洁完成」时这一条记「已完成」（谁点的就是谁完成的），房间转空闲照旧；设了维修的记「没打扫就结束」
//     （这两样写在 room-center-ops.ts 改房态的外壳里，房态行已锁）；别的路径让房间不再待清的，每分钟的任务收掉。
// 只记分配，不改房态、不计费。手动指派带操作编号，照房态中心改房态的「结果待确认」（space_state，ref 是这一次的房间事件 clean_assign）；
// 一键分配只分「还没人扫的」，原样再发一次结果一样（已经分了的不会再分），带一个编号记在每一行上，同一编号原样重提不重复分。
// 加锁顺序（docs/LOCKING.md「房态中心」）：房态行（一间）→ 那间房的清扫行；一键分配一间一笔事务。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { planCleanAssign, type CleanStaff, type CleanStaffList, type RoomCleanTaskView } from '@shared/room-center-1211';
import { guard } from '../auth/guard';
import type { Db, Sql, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId, forEachStore } from '../lib/store-context';
import { eachIsolated } from '../lib/throttle';
import { setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { businessDate } from './frontdesk';
import { loadRoomFacts, lockRoomStates, logRoomEvent, roomLabel, statusOfFacts, type RoomFacts } from './room-center-core';
import { runRoomOp } from './room-center-ops';
import { storeStaffWith } from './room-reminders';
import { systemAutoStaffId } from './system-staff';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
export const CleanAssignInput = z.object({ clientKey, staffId: z.number('请选服务员').int().positive('请选服务员') });
export const CleanAutoInput = z.object({ clientKey });

/** 打考勤的口径：最近 16 小时里本店的上班 / 下班卡，最后一张是上班卡的算当班 */
const DUTY_WINDOW_HOURS = 16;

/** 这间房要不要人打扫：房态中心的房间（客房、虫洞位不在这里）此刻是待清 */
function dirtyRoom(f: RoomFacts | undefined): { since: string } | null {
  if (!f) return null;
  const st = statusOfFacts(f);
  return st.status === 'dirty' && st.dirtySince ? { since: st.dirtySince } : null;
}

/** 能打扫的员工、当班没有、手上还有几间没扫完 */
export async function cleanStaffList(db: Db, at = new Date()): Promise<CleanStaffList> {
  const staff = await storeStaffWith(db, ['room.housekeep']);
  const since = new Date(at.getTime() - DUTY_WINDOW_HOURS * 3600_000);
  const punches = await db<{ staffId: number; kind: 'in' | 'out' }[]>`
    SELECT DISTINCT ON (staff_id) staff_id, kind FROM oa_punches
    WHERE store_id = ${currentStoreId()} AND kind IN ('in', 'out') AND punched_at >= ${since} AND punched_at <= ${at}
    ORDER BY staff_id, punched_at DESC`;
  const attendance = punches.length > 0;
  const onDuty = new Set(punches.filter((p) => p.kind === 'in').map((p) => Number(p.staffId)));
  const open = new Map(
    (
      await db<{ assigneeId: number; n: number }[]>`
        SELECT assignee_id, count(*)::int AS n FROM room_clean_tasks WHERE store_id = ${currentStoreId()} AND status = 'assigned' GROUP BY assignee_id`
    ).map((r) => [Number(r.assigneeId), r.n]),
  );
  const list: CleanStaff[] = staff.map((s) => ({ id: s.id, name: s.name, username: s.username, onDuty: !attendance || onDuty.has(s.id), open: open.get(s.id) ?? 0 }));
  list.sort((a, b) => Number(b.onDuty) - Number(a.onDuty) || a.open - b.open || a.id - b.id);
  return { staff: list, attendance };
}

/** 看板：每间房上在做的清扫（还在待清的才给；房间不待清了的由每分钟的任务收掉） */
export async function openCleanTasks(db: Db): Promise<Map<number, RoomCleanTaskView>> {
  const rows = await db<(RoomCleanTaskView & { spaceId: number })[]>`
    SELECT t.id, t.space_id, t.assignee_id, a.display_name AS assignee_name, t.mode, t.assigned_at, b.display_name AS assigned_by_name
    FROM room_clean_tasks t JOIN staff a ON a.id = t.assignee_id JOIN staff b ON b.id = t.assigned_by
    WHERE t.store_id = ${currentStoreId()} AND t.status = 'assigned'`;
  return new Map(
    rows.map((r) => [
      Number(r.spaceId),
      { id: Number(r.id), assigneeId: Number(r.assigneeId), assigneeName: r.assigneeName, mode: r.mode, assignedAt: new Date(r.assignedAt).toISOString(), assignedByName: r.assignedByName },
    ]),
  );
}

/** 房态行已锁：这间房在做的清扫（没有为 null） */
async function openTaskOf(tx: Tx, spaceId: number) {
  const [t] = await tx<{ id: number; assigneeId: number; assigneeName: string }[]>`
    SELECT t.id, t.assignee_id, s.display_name AS assignee_name FROM room_clean_tasks t JOIN staff s ON s.id = t.assignee_id
    WHERE t.space_id = ${spaceId} AND t.status = 'assigned' FOR UPDATE OF t`;
  return t ?? null;
}

/** 手动指派（主管）：这间待清的房交给这位服务员，原来有人在扫的改派（原来那一条记「已改派」） */
export async function assignClean(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(CleanAssignInput, raw);
  await runRoomOp(deps, ctx, { key: input.clientKey, opType: 'space_state', requestHash: hashRequest({ op: 'room_clean_assign', spaceId, staffId: input.staffId }) }, async (tx, at, today) => {
    await lockRoomStates(tx, [spaceId]);
    const f = (await loadRoomFacts(tx, today, [spaceId])).get(spaceId);
    const dirty = dirtyRoom(f);
    if (!f || !dirty) throw conflict('ROOM_NOT_DIRTY', `${f ? roomLabel(f.space) : '这间房'} 现在不是待清，不用指派打扫，请刷新`);
    const who = (await storeStaffWith(tx, ['room.housekeep'])).find((s) => s.id === input.staffId);
    if (!who) throw unprocessable('CLEANER_NOT_FOUND', '选的人不在本店能打扫的员工里（要有「客房打扫、维修」权限），请刷新后重选');
    const before = await openTaskOf(tx, spaceId);
    if (before && Number(before.assigneeId) === who.id) throw conflict('CLEAN_SAME', `${roomLabel(f.space)} 已经是 ${who.name} 在扫`);
    if (before) await tx`UPDATE room_clean_tasks SET status = 'replaced', ended_by = ${ctx.actor.id}, ended_at = ${at} WHERE id = ${before.id}`;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO room_clean_tasks (client_key, space_id, dirty_since, assignee_id, mode, assigned_by, assigned_at)
      VALUES (${input.clientKey}, ${spaceId}, ${dirty.since}, ${who.id}, 'manual', ${ctx.actor.id}, ${at}) RETURNING id`;
    const detail = { taskId: Number(row!.id), room: roomLabel(f.space), assignee: who.name, mode: 'manual', ...(before ? { from: before.assigneeName } : {}) };
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_clean_assign', targetType: 'space', targetId: spaceId, detail, ip: ctx.ip, businessDate: today });
    return logRoomEvent(tx, { spaceId, kind: 'clean_assign', detail, staffId: ctx.actor.id, at });
  });
}

/** 一键分配：没人在扫的待清房均匀分给当班的服务员；返回这次分了几间、分给了几位 */
export async function autoAssignClean(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ assigned: number; staff: number }> {
  const input = parse(CleanAutoInput, raw);
  const at = ctx.at ?? new Date();
  const db = deps.sql;
  const today = await businessDate(db, deps, at);
  const { staff } = await cleanStaffList(db, at);
  const pool = staff.filter((s) => s.onDuty);
  if (!pool.length) throw unprocessable('NO_CLEANER', '现在没有当班的服务员（能打扫、打了上班卡的）：请手动指派，或先让服务员打卡');
  const facts = await loadRoomFacts(db, today);
  const tasks = await openCleanTasks(db);
  const rooms = [...facts.values()].flatMap((f) => {
    const d = dirtyRoom(f);
    const id = Number(f.space.id);
    // 同一个编号原样重提：上一次已经分了的那几间不再分
    return d && !tasks.has(id) ? [{ spaceId: id, dirtySince: d.since }] : [];
  });
  const plan = planCleanAssign(rooms, pool);
  const name = new Map(pool.map((s) => [s.id, s.name]));
  let assigned = 0;
  await eachIsolated(
    plan,
    async (p) => {
      assigned += await db.begin(async (tx) => {
        await setTxTimeouts(tx);
        await lockRoomStates(tx, [p.spaceId]);
        const f = (await loadRoomFacts(tx, today, [p.spaceId])).get(p.spaceId);
        const d = dirtyRoom(f);
        if (!f || !d || (await openTaskOf(tx, p.spaceId))) return 0;
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO room_clean_tasks (client_key, space_id, dirty_since, assignee_id, mode, assigned_by, assigned_at)
          VALUES (${input.clientKey}, ${p.spaceId}, ${d.since}, ${p.staffId}, 'auto', ${ctx.actor.id}, ${at})
          ON CONFLICT DO NOTHING RETURNING id`;
        if (!row) return 0;
        const detail = { taskId: Number(row.id), room: roomLabel(f.space), assignee: name.get(p.staffId) ?? '', mode: 'auto' };
        await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_clean_assign', targetType: 'space', targetId: p.spaceId, detail, ip: ctx.ip, businessDate: today });
        await logRoomEvent(tx, { spaceId: p.spaceId, kind: 'clean_assign', detail, staffId: ctx.actor.id, at });
        return 1;
      });
    },
    (p) => `一键分配清扫 ${p.spaceId}`,
  );
  return { assigned, staff: new Set(plan.map((p) => p.staffId)).size };
}

/** 每分钟（本店）：房间已经不待清了（别的路径变了房态，例如退房后又有人登记）还挂着的清扫，记「没打扫就结束」（系统） */
async function sweepStore(deps: Pick<Deps, 'sql' | 'config'>, at: Date): Promise<number> {
  const db = deps.sql as Sql;
  const open = await openCleanTasks(db);
  if (!open.size) return 0;
  const today = await businessDate(db, deps as Deps, at);
  const facts = await loadRoomFacts(db, today, [...open.keys()]);
  const stale = [...open.keys()].filter((id) => !dirtyRoom(facts.get(id)));
  let n = 0;
  await eachIsolated(
    stale,
    async (spaceId) => {
      n += await db.begin(async (tx) => {
        await setTxTimeouts(tx);
        await lockRoomStates(tx, [spaceId]);
        if (dirtyRoom((await loadRoomFacts(tx, today, [spaceId])).get(spaceId))) return 0;
        const rows = await tx`
          UPDATE room_clean_tasks SET status = 'dropped', ended_by = ${await systemAutoStaffId(tx)}, ended_at = ${at} WHERE space_id = ${spaceId} AND status = 'assigned'`;
        return rows.count;
      });
    },
    (spaceId) => `收掉清扫 ${spaceId}`,
  );
  return n;
}

/** 每分钟的任务：各店收掉房间已经不待清的清扫 */
export async function sweepCleanTasks(deps: Pick<Deps, 'sql' | 'config'>, at = new Date()): Promise<number> {
  let n = 0;
  await forEachStore(deps.sql as Sql, async () => {
    n += await sweepStore(deps, at);
  });
  return n;
}

/** 路由：能打扫的人看名单、主管指派、一键分配（与清洁完成同一个权限「客房打扫、维修」） */
export function registerCleanRoutes(app: FastifyInstance, deps: Deps, h: { board: (req: { actor: Actor }) => Promise<unknown>; space: (req: { params: unknown }) => Promise<number> }) {
  const housekeep = guard('room.housekeep');
  app.get('/api/room-center/clean-staff', { preHandler: housekeep }, async () => cleanStaffList(deps.sql));
  app.post('/api/room-center/rooms/:id/clean-assign', { preHandler: housekeep }, async (req) => {
    await assignClean(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
  app.post('/api/room-center/clean-assign/auto', { preHandler: housekeep }, async (req) => {
    const r = await autoAssignClean(deps, req.body, ctxOf(req));
    return { ...r, board: await h.board(req) };
  });
}

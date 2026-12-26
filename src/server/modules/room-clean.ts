// 待清房指派（房态功能优化需求 7，店主 2026-12-11；设计见 docs/CRM_ROOM_FLOW.md 第 35 节）。
// 店主 2026-12-14 改成派给「查房员」（第 49 节，RF60–RF64）：
//   · 主管先从当天在班的康美部员工里点几位当今天的查房员（room_inspectors，按营业日；过了营业日切换时刻要重新点）；
//   · 手动指派：只能派给今天的查房员，原来有人在查的改派（原来那一条记「已改派」）；选人时看得到每位今天查完几间（几床）、手上几间；
//   · 一键分配：没人在查的待清房按床位均匀分给今天的查房员——每人的工作量 = 今天查完的床位 + 手上没查完的床位，床位多的房先分、给最少的那位；
//   · 点「清洁完成」时这一条记「已完成」（谁点的就是谁完成的），房间转空闲照旧；设了维修的记「没打扫就结束」
//     （这两样写在 room-center-ops.ts 改房态的外壳里，房态行已锁）；别的路径让房间不再待清的，每分钟的任务收掉。
// 只记分配，不改房态、不计费。手动指派带操作编号，照房态中心改房态的「结果待确认」（space_state，ref 是这一次的房间事件 clean_assign）；
// 一键分配只分「还没人查的」，原样再发一次结果一样（已经分了的不会再分），带一个编号记在每一行上，同一编号原样重提不重复分。
// 设查房员带操作编号（room_inspector_saves.client_key）：同一编号原样重提返回、内容不同拒绝；别人刚改过（和打开时看到的不一样）的拒绝，刷新再改。
// 加锁顺序（docs/LOCKING.md「房态中心」）：房态行（一间）→「这家店这一营业日的查房员」咨询锁（共享）→ 那间房的清扫行；一键分配一间一笔事务；
// 设查房员：操作编号锁 → 查房员咨询锁（独占）。派房时在共享锁里再核对这人还是查房员：撤掉的那一刻以后不会再派给他（Codex 审查 #541）。
// 店主 2026-12-14 第二次（第 50 节，RF65–RF70）：待清 → 待查 → 空闲，分「清房员」「查房员」两套，一样的逻辑——
//   待清的派给当天的清房员（打扫，清洁完成时完成），待查的派给当天的查房员（查房，查房完成时完成）；两张名单各自设（room_inspectors.duty），
//   指派各记一种（room_clean_tasks.kind），工作量、一键均分各算各的。咨询锁按「店 + 营业日 + 哪一套」分，加锁顺序不变。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isRoomStatusOnly } from '@shared/room-center';
import {
  bedsOf,
  CLEAN_DUTIES,
  CLEAN_DUTY_STAFF,
  dutyOfStatus,
  MAX_INSPECTORS,
  planInspectAssign,
  type CleanDuty,
  type InspectorBoard,
  type InspectorStaff,
  type RoomCleanTaskView,
} from '@shared/room-center-1211';
import { businessDayStart } from '@shared/business-date';
import { guardAny } from '../auth/guard';
import type { Db, Sql, Tx } from '../db';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { countIsolated, sumStores } from '../lib/store-sweep';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { businessDate } from './frontdesk';
import { loadSettings } from './settings';
import { loadRoomFacts, lockRoomStates, logRoomEvent, roomLabel, statusOfFacts, type RoomFacts, type RoomRouteKit } from './room-center-core';
import { runRoomOp } from './room-center-ops';
import { loadUsageRules } from './usages';
import { systemAutoStaffId } from './system-staff';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const duty = z.enum(CLEAN_DUTIES, '名单应为清房员或查房员');
export const CleanAssignInput = z.object({ clientKey, staffId: z.number('请选人').int().positive('请选人') });
/** 一键分配哪一套：clean 待清的分给清房员，inspect 待查的分给查房员 */
export const CleanAutoInput = z.object({ clientKey, duty });
const staffIds = z.array(z.number().int().positive()).max(200);
export const InspectorsInput = z.object({
  clientKey,
  /** 哪一套名单；不带的是查房员（684 以来的名单） */
  duty: duty.default('inspect'),
  /** 今天的这一套设成这几位（空 = 全撤掉） */
  staffIds: staffIds.refine((ids) => new Set(ids).size <= MAX_INSPECTORS, `一张名单最多 ${MAX_INSPECTORS} 位`),
  /** 打开时看到的今天的名单：和库里现在的不一样说明别人刚改过 */
  seen: staffIds,
});

/** 打考勤的口径：最近 16 小时里本店的上班 / 下班卡，最后一张是上班卡的算当班 */
const DUTY_WINDOW_HOURS = 16;

/** 这间房要不要这一套的人：此刻待清（打扫）/ 待查（查房），返回从什么时候起；房态中心的房间（客房不在这里） */
function roomNeeds(f: RoomFacts | undefined, want: CleanDuty): { since: string } | null {
  if (!f) return null;
  const st = statusOfFacts(f);
  if (want === 'clean') return st.status === 'dirty' && st.dirtySince ? { since: st.dirtySince } : null;
  return st.status === 'inspect' && st.inspectSince ? { since: st.inspectSince } : null;
}

/** 这个营业日的起止时刻（门店时区、营业日切换时刻） */
async function dayRange(db: Db, deps: Pick<Deps, 'config'>, day: string): Promise<{ start: Date; end: Date }> {
  const settings = await loadSettings(db);
  const start = businessDayStart(day, deps.config.timezone, settings.businessDayStartHour);
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

/** 这一营业日这一套名单上在用的（设的先后） */
async function inspectorIds(db: Db, day: string, want: CleanDuty): Promise<number[]> {
  const rows = await db<{ staffId: number }[]>`
    SELECT staff_id FROM room_inspectors
    WHERE store_id = ${currentStoreId()} AND business_date = ${day} AND duty = ${want} AND removed_at IS NULL ORDER BY added_at, id`;
  return rows.map((r) => Number(r.staffId));
}

/**
 * 「这家店这一营业日的这一套名单」咨询锁：设名单拿独占，派房拿共享（派房之间不互相等，和改名单串行）。
 * 查房员沿用 684 的键（升级时正在跑的旧进程拿的是同一把锁），清房员另一把
 */
const inspectorLock = (tx: Tx, day: string, want: CleanDuty, shared: boolean) => {
  const key = want === 'inspect' ? `yuzu.room_inspectors:${currentStoreId()}:${day}` : `yuzu.room_cleaners:${currentStoreId()}:${day}`;
  return shared ? tx`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))` : tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
};

/** 拿着这一套名单的共享锁：这人此刻还在这一营业日的这张名单上 */
async function stillInspector(tx: Tx, day: string, want: CleanDuty, staffId: number): Promise<boolean> {
  await inspectorLock(tx, day, want, true);
  const [row] = await tx`
    SELECT 1 FROM room_inspectors
    WHERE store_id = ${currentStoreId()} AND business_date = ${day} AND duty = ${want} AND staff_id = ${staffId} AND removed_at IS NULL`;
  return !!row;
}

/**
 * 本店康美部的员工、今天这一套名单（清房员 / 查房员）上是谁、在不在班，以及每位今天这一套做完几间（几床）、手上几间（几床）。
 * 在班照 OA 考勤：最近 16 小时里本店最后一张是上班卡；这家店没用考勤的都算在班。
 */
export async function inspectorBoard(db: Db, deps: Pick<Deps, 'config'>, at = new Date(), day?: string, want: CleanDuty = 'inspect'): Promise<InspectorBoard> {
  const today = day ?? (await businessDate(db, deps as Deps, at));
  const chosen = await inspectorIds(db, today, want);
  const picked = new Set(chosen);
  const people = (
    await db<{ id: number; role: string; duties: string[] | null; position: string | null; displayName: string; username: string }[]>`
      SELECT s.id, s.role, s.duties, s.position, s.display_name, s.username FROM staff s
      WHERE s.active AND NOT s.system
        AND (s.role = 'owner' OR EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = s.id AND ss.store_id = ${currentStoreId()})
             OR NOT EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = s.id))
      ORDER BY s.id`
  ).filter((s) => picked.has(Number(s.id)) || isRoomStatusOnly({ role: s.role, position: s.position, duties: s.duties ?? [] }));
  const since = new Date(at.getTime() - DUTY_WINDOW_HOURS * 3600_000);
  const punches = await db<{ staffId: number; kind: 'in' | 'out' }[]>`
    SELECT DISTINCT ON (staff_id) staff_id, kind FROM oa_punches
    WHERE store_id = ${currentStoreId()} AND kind IN ('in', 'out') AND punched_at >= ${since} AND punched_at <= ${at}
    ORDER BY staff_id, punched_at DESC`;
  const attendance = punches.length > 0;
  const onDuty = new Set(punches.filter((p) => p.kind === 'in').map((p) => Number(p.staffId)));
  // 今天做完的（这一套派给他、这个营业日里点了清洁完成 / 查房完成的）与手上还没做完的；床位按房间容量，没填的算 1 张
  const { start, end } = await dayRange(db, deps, today);
  const loads = new Map(
    (
      await db<{ assigneeId: number; doneRooms: number; doneBeds: number; openRooms: number; openBeds: number }[]>`
        SELECT t.assignee_id,
          count(*) FILTER (WHERE t.status = 'done')::int AS done_rooms,
          coalesce(sum(greatest(coalesce(sp.capacity, 1), 1)) FILTER (WHERE t.status = 'done'), 0)::int AS done_beds,
          count(*) FILTER (WHERE t.status = 'assigned')::int AS open_rooms,
          coalesce(sum(greatest(coalesce(sp.capacity, 1), 1)) FILTER (WHERE t.status = 'assigned'), 0)::int AS open_beds
        FROM room_clean_tasks t JOIN spaces sp ON sp.id = t.space_id
        WHERE t.store_id = ${currentStoreId()} AND t.kind = ${want} AND (t.status = 'assigned' OR (t.status = 'done' AND t.ended_at >= ${start} AND t.ended_at < ${end}))
        GROUP BY t.assignee_id`
    ).map((r) => [Number(r.assigneeId), r]),
  );
  const order = new Map(chosen.map((id, i) => [id, i]));
  const list: InspectorStaff[] = people.map((s) => {
    const id = Number(s.id);
    const l = loads.get(id);
    return {
      id,
      name: s.displayName,
      username: s.username,
      onDuty: !attendance || onDuty.has(id),
      inspector: picked.has(id),
      doneRooms: l?.doneRooms ?? 0,
      doneBeds: l?.doneBeds ?? 0,
      openRooms: l?.openRooms ?? 0,
      openBeds: l?.openBeds ?? 0,
    };
  });
  // 今天名单上的按设的先后排前面，其余在班的在前、再按工号
  list.sort((a, b) => Number(b.inspector) - Number(a.inspector) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0) || Number(b.onDuty) - Number(a.onDuty) || a.id - b.id);
  return { duty: want, date: today, attendance, staff: list };
}

/**
 * 设今天的清房员 / 查房员（duty）：设成 staffIds 这几位（只能是本店康美部的员工）；撤掉的记撤的人与时刻，手上还没做完的房照旧挂着、要换人选中那间改派。
 * 操作编号（咨询锁）→ 同编号保存过的原样返回（内容不同拒绝）→ 这一套名单的咨询锁（独占）→ 和打开时看到的比对 → 撤掉、插入、记一次保存与审计
 */
export async function setInspectors(deps: Deps, raw: unknown, ctx: OpContext): Promise<InspectorBoard & { replayed: boolean }> {
  const input = parse(InspectorsInput, raw);
  const role = input.duty;
  const who = CLEAN_DUTY_STAFF[role];
  const want = [...new Set(input.staffIds)];
  const seen = [...new Set(input.seen)];
  // 查房员的摘要照 684 的写法（不带 duty）：升级前发出、升级后才重提的同一个请求对得上
  const requestHash = hashRequest({
    op: 'room_inspectors_set',
    ...(role === 'inspect' ? {} : { duty: role }),
    staffIds: [...want].sort((a, b) => a - b),
    seen: [...seen].sort((a, b) => a - b),
  });
  const at = ctx.at ?? new Date();
  return withTx(deps.sql, async (tx) => {
    await lockOpKey(tx, input.clientKey);
    const [done] = await tx<{ requestHash: string; businessDate: string; duty: CleanDuty }[]>`
      SELECT request_hash, business_date::text AS business_date, duty FROM room_inspector_saves WHERE client_key = ${input.clientKey}`;
    if (done) {
      if (done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', `这个操作编号已经用在另一次「设${who}」上了，请关掉窗口重新打开再设`);
      // 原样重提（上一次的回应没收到）：已经设好了，返回现在的名单，不再改
      return { ...(await inspectorBoard(tx, deps, at, done.businessDate, done.duty)), replayed: true };
    }
    const today = await businessDate(tx, deps, at);
    // 同一家店同一营业日的这一套名单一次只让一个人改；派房拿的是同一把锁的共享锁
    await inspectorLock(tx, today, role, false);
    const now = await inspectorIds(tx, today, role);
    const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x) => b.includes(x));
    const record = () => tx`
      INSERT INTO room_inspector_saves (business_date, duty, client_key, request_hash, staff_ids, saved_by, saved_at)
      VALUES (${today}, ${role}, ${input.clientKey}, ${requestHash}, ${want}, ${ctx.actor.id}, ${at})`;
    // 库里已经是这几位（别人刚好设成一样的）：记下这一次，不改名单、不记审计
    if (same(now, want)) {
      await record();
      return { ...(await inspectorBoard(tx, deps, at, today, role)), replayed: false };
    }
    if (!same(now, seen)) throw conflict('INSPECTORS_CHANGED', `今天的${who}刚被别人改过，请刷新看一下再改`);
    const board = await inspectorBoard(tx, deps, at, today, role);
    const known = new Map(board.staff.map((s) => [s.id, s]));
    const bad = want.filter((id) => !now.includes(id) && !known.has(id));
    if (bad.length) throw unprocessable('NOT_KANGMEI', '选的人里有不是本店康美部的员工（或已停用），请刷新后重选');
    const added = want.filter((id) => !now.includes(id));
    const removed = now.filter((id) => !want.includes(id));
    if (removed.length)
      await tx`UPDATE room_inspectors SET removed_by = ${ctx.actor.id}, removed_at = ${at}
        WHERE store_id = ${currentStoreId()} AND business_date = ${today} AND duty = ${role} AND removed_at IS NULL AND staff_id IN ${tx(removed)}`;
    for (const id of added) await tx`INSERT INTO room_inspectors (business_date, duty, staff_id, added_by, added_at) VALUES (${today}, ${role}, ${id}, ${ctx.actor.id}, ${at})`;
    await record();
    const name = (id: number) => known.get(id)?.name ?? `#${id}`;
    await auditOp(tx, ctx, {
      action: 'room_inspectors_set',
      targetType: 'store',
      targetId: currentStoreId(),
      detail: { date: today, duty: role, list: who, inspectors: want.map(name), added: added.map(name), removed: removed.map(name) },
      businessDate: today,
    });
    return { ...(await inspectorBoard(tx, deps, at, today, role)), replayed: false };
  });
}

/** 看板：每间房上在做的指派（打扫或查房；房间不再待清 / 待查了的由每分钟的任务收掉） */
export async function openCleanTasks(db: Db): Promise<Map<number, RoomCleanTaskView>> {
  const rows = await db<(RoomCleanTaskView & { spaceId: number })[]>`
    SELECT t.id, t.space_id, t.kind, t.assignee_id, a.display_name AS assignee_name, t.mode, t.assigned_at, b.display_name AS assigned_by_name
    FROM room_clean_tasks t JOIN staff a ON a.id = t.assignee_id JOIN staff b ON b.id = t.assigned_by
    WHERE t.store_id = ${currentStoreId()} AND t.status = 'assigned'`;
  return new Map(
    rows.map((r) => [
      Number(r.spaceId),
      {
        id: Number(r.id),
        kind: r.kind,
        assigneeId: Number(r.assigneeId),
        assigneeName: r.assigneeName,
        mode: r.mode,
        assignedAt: new Date(r.assignedAt).toISOString(),
        assignedByName: r.assignedByName,
      },
    ]),
  );
}

/** 房态行已锁：这间房在做的指派（没有为 null） */
async function openTaskOf(tx: Tx, spaceId: number) {
  const [t] = await tx<{ id: number; kind: CleanDuty; assigneeId: number; assigneeName: string }[]>`
    SELECT t.id, t.kind, t.assignee_id, s.display_name AS assignee_name FROM room_clean_tasks t JOIN staff s ON s.id = t.assignee_id
    WHERE t.space_id = ${spaceId} AND t.status = 'assigned' FOR UPDATE OF t`;
  return t ?? null;
}

/**
 * 手动指派（主管）：待清的房交给今天的一位清房员、待查的房交给今天的一位查房员（店主 2026-12-14，看房间此刻是哪一种）；
 * 原来有人在做的改派（原来那一条记「已改派」）；原来挂着的是另一种（房态刚变、每分钟的任务还没收）记「没打扫就结束」
 */
export async function assignClean(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(CleanAssignInput, raw);
  await runRoomOp(deps, ctx, { key: input.clientKey, opType: 'space_state', requestHash: hashRequest({ op: 'room_clean_assign', spaceId, staffId: input.staffId }) }, async (tx, at, today) => {
    await lockRoomStates(tx, [spaceId]);
    const f = (await loadRoomFacts(tx, today, [spaceId])).get(spaceId);
    const role = f ? dutyOfStatus(statusOfFacts(f).status) : null;
    const need = role ? roomNeeds(f, role) : null;
    if (!f || !role || !need) throw conflict('ROOM_NOT_DIRTY', `${f ? roomLabel(f.space) : '这间房'} 现在不是待清或待查，不用指派，请刷新`);
    const label = CLEAN_DUTY_STAFF[role];
    // 拿着这一套名单的共享锁核对：和撤掉名单上的人串行，撤掉以后不会再派给他
    const who = (await stillInspector(tx, today, role, input.staffId)) ? (await inspectorBoard(tx, deps, at, today, role)).staff.find((s) => s.id === input.staffId) : undefined;
    if (!who) throw unprocessable('NOT_INSPECTOR', `选的人不是今天的${label}：先在「${label}」里把他设上，或刷新后重选`);
    const before = await openTaskOf(tx, spaceId);
    if (before && before.kind === role && Number(before.assigneeId) === who.id) throw conflict('CLEAN_SAME', `${roomLabel(f.space)} 已经是 ${who.name} 在${role === 'clean' ? '清' : '查'}`);
    if (before) await tx`UPDATE room_clean_tasks SET status = ${before.kind === role ? 'replaced' : 'dropped'}, ended_by = ${ctx.actor.id}, ended_at = ${at} WHERE id = ${before.id}`;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO room_clean_tasks (client_key, space_id, kind, dirty_since, assignee_id, mode, assigned_by, assigned_at)
      VALUES (${input.clientKey}, ${spaceId}, ${role}, ${need.since}, ${who.id}, 'manual', ${ctx.actor.id}, ${at}) RETURNING id`;
    const detail = {
      taskId: Number(row!.id),
      room: roomLabel(f.space),
      duty: role,
      assignee: who.name,
      mode: 'manual',
      ...(before && before.kind === role ? { from: before.assigneeName } : {}),
    };
    await auditOp(tx, ctx, { action: 'room_clean_assign', targetType: 'space', targetId: spaceId, detail, businessDate: today });
    return logRoomEvent(tx, { spaceId, kind: 'clean_assign', detail, staffId: ctx.actor.id, at });
  });
}

/** 一键分配（duty）：没人在做的待清房按床位均匀分给今天的清房员，或没人在查的待查房分给今天的查房员；返回这次分了几间、分给了几位 */
export async function autoAssignClean(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ assigned: number; staff: number }> {
  const input = parse(CleanAutoInput, raw);
  const role = input.duty;
  const label = CLEAN_DUTY_STAFF[role];
  const at = ctx.at ?? new Date();
  const db = deps.sql;
  const today = await businessDate(db, deps, at);
  const pool = (await inspectorBoard(db, deps, at, today, role)).staff.filter((s) => s.inspector);
  if (!pool.length) throw unprocessable('NO_INSPECTOR', `今天还没设${label}：先点「${label}」，从当天在班的康美部员工里选几位`, { duty: role });
  const facts = await loadRoomFacts(db, today);
  const tasks = await openCleanTasks(db);
  // 店主 2026-12-15：休闲娱乐的台位在台位页自己收拾（不在房态页、清房员的单子上也看不到），一键分配不分给清房员、查房员（待确认 RF75）
  const tables = new Set((await loadUsageRules(db)).leisureTypes ?? []);
  const rooms = [...facts.values()].flatMap((f) => {
    if (tables.has(f.space.businessType)) return [];
    const d = roomNeeds(f, role);
    const id = Number(f.space.id);
    // 同一个编号原样重提：上一次已经分了的那几间不再分（挂着另一种的，房态刚变、还没收掉，照样分：事务里先收掉）
    return d && tasks.get(id)?.kind !== role ? [{ spaceId: id, dirtySince: d.since, beds: bedsOf(f.space.capacity) }] : [];
  });
  const plan = planInspectAssign(
    rooms,
    pool.map((s) => ({ id: s.id, beds: s.doneBeds + s.openBeds, rooms: s.doneRooms + s.openRooms })),
  );
  const name = new Map(pool.map((s) => [s.id, s.name]));
  const assigned = await countIsolated(
    plan,
    (p) =>
      withTx(db, async (tx) => {
        await lockRoomStates(tx, [p.spaceId]);
        const f = (await loadRoomFacts(tx, today, [p.spaceId])).get(p.spaceId);
        const d = roomNeeds(f, role);
        if (!f || !d) return 0;
        const open = await openTaskOf(tx, p.spaceId);
        if (open && open.kind === role) return 0;
        // 分的时候读的名单可能过时了：拿着这一套名单的共享锁再核对，这一会儿被撤掉的不再派（这间留给下一次一键分配或手动指派）
        if (!(await stillInspector(tx, today, role, p.staffId))) return 0;
        // 挂着的是另一种（房态刚变、每分钟的任务还没收）：先收掉
        if (open) await tx`UPDATE room_clean_tasks SET status = 'dropped', ended_by = ${ctx.actor.id}, ended_at = ${at} WHERE id = ${open.id}`;
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO room_clean_tasks (client_key, space_id, kind, dirty_since, assignee_id, mode, assigned_by, assigned_at)
          VALUES (${input.clientKey}, ${p.spaceId}, ${role}, ${d.since}, ${p.staffId}, 'auto', ${ctx.actor.id}, ${at})
          ON CONFLICT DO NOTHING RETURNING id`;
        if (!row) return 0;
        const detail = { taskId: Number(row.id), room: roomLabel(f.space), duty: role, assignee: name.get(p.staffId) ?? '', mode: 'auto' };
        await auditOp(tx, ctx, { action: 'room_clean_assign', targetType: 'space', targetId: p.spaceId, detail, businessDate: today });
        await logRoomEvent(tx, { spaceId: p.spaceId, kind: 'clean_assign', detail, staffId: ctx.actor.id, at });
        return 1;
      }),
    (p) => `一键分配${label} ${p.spaceId}`,
  );
  return { assigned, staff: new Set(plan.map((p) => p.staffId)).size };
}

/**
 * 每分钟（本店）：房间已经不是这一种了（打扫的不待清了、查房的不待查了：别的路径变了房态，例如退房后又有人登记）还挂着的指派，
 * 记「没打扫就结束」（系统）
 */
async function sweepStore(deps: Pick<Deps, 'sql' | 'config'>, at: Date): Promise<number> {
  const db = deps.sql as Sql;
  const open = await openCleanTasks(db);
  if (!open.size) return 0;
  const today = await businessDate(db, deps as Deps, at);
  const facts = await loadRoomFacts(db, today, [...open.keys()]);
  const stale = [...open.entries()].filter(([id, t]) => !roomNeeds(facts.get(id), t.kind)).map(([id]) => id);
  return countIsolated(
    stale,
    (spaceId) =>
      withTx(db, async (tx) => {
        await lockRoomStates(tx, [spaceId]);
        const t = await openTaskOf(tx, spaceId);
        if (!t || roomNeeds((await loadRoomFacts(tx, today, [spaceId])).get(spaceId), t.kind)) return 0;
        const rows = await tx`
          UPDATE room_clean_tasks SET status = 'dropped', ended_by = ${await systemAutoStaffId(tx)}, ended_at = ${at} WHERE id = ${t.id}`;
        return rows.count;
      }),
    (spaceId) => `收掉清扫 ${spaceId}`,
  );
}

/** 每分钟的任务：各店收掉房间已经不待清 / 不待查的指派 */
export const sweepCleanTasks = (deps: Pick<Deps, 'sql' | 'config'>, at = new Date()) => sumStores(deps.sql, () => sweepStore(deps, at));

/**
 * 路由：清房员 / 查房员名单（?duty=clean|inspect，不带的是查房员）、设名单、主管指派、一键分配（与清洁完成同一个权限：「客房打扫、维修」，
 * 或「房间调度」——店主 2026-12-16 给康美部「关于房间的行为都要拥有这些操作权限」，docs/CRM_ROOM_FLOW.md 第 61 节）
 */
export function registerCleanRoutes(app: FastifyInstance, deps: Deps, { board, onRoom }: RoomRouteKit) {
  const housekeep = guardAny('room.housekeep', 'room.dispatch');
  app.get('/api/room-center/inspectors', { preHandler: housekeep }, async (req) =>
    inspectorBoard(deps.sql, deps, new Date(), undefined, parse(z.object({ duty: duty.default('inspect') }), req.query).duty),
  );
  app.post('/api/room-center/inspectors', { preHandler: housekeep }, async (req) => setInspectors(deps, req.body, ctxOf(req)));
  app.post('/api/room-center/rooms/:id/clean-assign', { preHandler: housekeep }, onRoom(assignClean));
  app.post('/api/room-center/clean-assign/auto', { preHandler: housekeep }, async (req) => {
    const r = await autoAssignClean(deps, req.body, ctxOf(req));
    return { ...r, board: await board(req) };
  });
}

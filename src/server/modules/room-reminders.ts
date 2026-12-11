// 客人提醒（房态功能优化需求 2，店主 2026-12-11；设计见 docs/CRM_ROOM_FLOW.md 第 32 节）：
//   · 前台 / 钟房在房间上给一位客人设提醒（时间、事项，默认「叫醒服务」），一位客人可设多条（同时没结束的最多 6 条）；
//   · 每分钟的任务把到点的推给这家店能派钟、能打扫的员工（站内信），记 notified_at——记录里写「待处理」；
//   · 有人处理了记「已完成」（谁、几点），不要了记「取消」；客人结账离店时还没到点的提醒由任务自动取消（记系统）。
// 写入带操作编号，照房态中心房间动作的「结果待确认」（space_dispatch，ref 是这一次的房间事件 remind / remind_end），查回、作废走 /api/room-center/ops。
// 加锁顺序（docs/LOCKING.md「房态中心」）：设提醒 = 房态行（一间）→ 新插入一行；处理、取消 = 房态行（提醒所在的那一间）→ 提醒行；
//   到点推送 = 只锁提醒行（一条一笔事务）。只记提醒，不挂账、不动房态与计费。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEFAULT_REMINDER_CONTENT, MAX_OPEN_REMINDERS, MAX_REMINDER_CONTENT, MAX_REMINDER_HOURS, REMINDER_STATUS_LABELS, type ReminderStatus, type RoomReminderView } from '@shared/room-center-1211';
import { can, permissionsOf, type Duty, type Permission, type Role } from '@shared/permissions';
import { loadRoleOverrides, staffSubject } from '../auth/role-permissions';
import { guard } from '../auth/guard';
import type { Db, Sql, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId, forEachStore } from '../lib/store-context';
import { eachIsolated } from '../lib/throttle';
import { setTxTimeouts } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { notify } from './oa/index';
import { loadRoomFacts, lockRoomStates, logRoomEvent } from './room-center-core';
import { runRoomOp } from './room-center-ops';
import { systemAutoStaffId } from './system-staff';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');

export const ReminderInput = z.object({
  clientKey,
  visitId: z.number('请选是哪位客人').int().positive('请选是哪位客人'),
  remindAt: z.iso.datetime({ offset: true, message: '请写几点提醒' }),
  content: z
    .string('请写提醒什么')
    .trim()
    .max(MAX_REMINDER_CONTENT, `提醒内容最多 ${MAX_REMINDER_CONTENT} 个字`)
    .transform((s) => s || DEFAULT_REMINDER_CONTENT),
});

export const ReminderEndInput = z.object({
  clientKey,
  note: z.string('说明要写字').trim().max(60, '说明最多 60 个字').default(''),
});

/**
 * 这家店在职、有其中一样权限的员工（店主不用挂店；没挂任何店的算全店）：按岗位与个人微调算权限，与值班经理（锁牌外出到点）同一个写法。
 * 提醒推给能派钟、能打扫的；清扫指排从能打扫的里挑
 */
export async function storeStaffWith(db: Db, want: readonly Permission[]): Promise<{ id: number; name: string; username: string }[]> {
  const list = await db<{ id: number; role: Role; duties: Duty[] | null; position: unknown; permissionAdjust: unknown; displayName: string; username: string }[]>`
    SELECT s.id, s.role, s.duties, s.position, s.permission_adjust, s.display_name, s.username FROM staff s
    WHERE s.active AND NOT s.system
      AND (s.role = 'owner' OR EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = s.id AND ss.store_id = ${currentStoreId()})
           OR NOT EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = s.id))
    ORDER BY s.id`;
  const overrides = await loadRoleOverrides(db);
  return list
    .filter((s) => {
      const subject = { role: s.role, duties: s.duties ?? [], permissions: permissionsOf(staffSubject(s), overrides) };
      return want.some((p) => can(subject, p));
    })
    .map((s) => ({ id: Number(s.id), name: s.displayName, username: s.username }));
}

/** 提醒推给谁：能派钟（前台、钟房）或能打扫（服务员）的 */
const REMIND_TARGETS: readonly Permission[] = ['technician.dispatch', 'room.housekeep'];

type ReminderRow = {
  id: number;
  spaceId: number;
  room: string;
  visitId: number;
  tagCode: string;
  remindAt: Date;
  content: string;
  status: ReminderStatus;
  notifiedAt: Date | null;
  createdByName: string;
  createdAt: Date;
  endedByName: string | null;
  endedAt: Date | null;
  endNote: string;
};

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
const viewOf = (r: ReminderRow): RoomReminderView => ({
  ...r,
  id: Number(r.id),
  spaceId: Number(r.spaceId),
  visitId: Number(r.visitId),
  remindAt: iso(r.remindAt)!,
  notifiedAt: iso(r.notifiedAt),
  createdAt: iso(r.createdAt)!,
  endedAt: iso(r.endedAt),
});

const selectReminders = (db: Db) => db`
  SELECT r.id, r.space_id, coalesce(sp.bed_no, sp.code) AS room, r.visit_id, r.tag_code, r.remind_at, r.content, r.status, r.notified_at,
         cb.display_name AS created_by_name, r.created_at, eb.display_name AS ended_by_name, r.ended_at, r.end_note
  FROM room_reminders r JOIN spaces sp ON sp.id = r.space_id JOIN staff cb ON cb.id = r.created_by LEFT JOIN staff eb ON eb.id = r.ended_by`;

/** 看板上的提醒：还没结束的（没到点、到点了还没人处理），按时间先后 */
export async function loadOpenReminders(db: Db): Promise<RoomReminderView[]> {
  const rows = await db<ReminderRow[]>`
    ${selectReminders(db)}
    WHERE r.store_id = ${currentStoreId()} AND r.status IN ('scheduled', 'notified') ORDER BY r.remind_at, r.id LIMIT 200`;
  return rows.map(viewOf);
}

/** 记录页：这段时间（按提醒时刻）里的提醒，全部状态 */
export async function remindersBetween(db: Db, from: Date, to: Date, limit: number): Promise<RoomReminderView[]> {
  const rows = await db<ReminderRow[]>`
    ${selectReminders(db)}
    WHERE r.store_id = ${currentStoreId()} AND r.remind_at >= ${from} AND r.remind_at < ${to} ORDER BY r.remind_at DESC, r.id DESC LIMIT ${limit}`;
  return rows.map(viewOf);
}

/** 这位客人在这间房里吗：房态中心的登记单 / 钟单，或者客房的入住单（客房按房间出卡片，叫醒最常用） */
async function guestInRoom(tx: Tx, today: string, spaceId: number, visitId: number): Promise<{ tagCode: string } | null> {
  const f = (await loadRoomFacts(tx, today, [spaceId])).get(spaceId);
  const g = f?.guests.find((x) => Number(x.visit.id) === visitId);
  if (g) return { tagCode: g.visit.tagCode };
  const [stay] = await tx<{ tagCode: string }[]>`
    SELECT h.code AS tag_code FROM room_stays s JOIN rooms rm ON rm.id = s.room_id JOIN visits v ON v.id = s.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE rm.space_id = ${spaceId} AND s.visit_id = ${visitId} AND s.status = 'open' AND v.status = 'open' AND s.store_id = ${currentStoreId()}`;
  return stay ?? null;
}

/** 设提醒（前台、钟房；房间上的客人） */
export async function createReminder(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(ReminderInput, raw);
  const { clientKey: key, ...rest } = input;
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_remind', spaceId, ...rest }) }, async (tx, at, today) => {
    await lockRoomStates(tx, [spaceId]);
    const guest = await guestInRoom(tx, today, spaceId, input.visitId);
    if (!guest) throw conflict('GUEST_NOT_IN_ROOM', '这位客人不在这间房（可能刚换了房、退了房或结账离店），请刷新后再设');
    const remindAt = new Date(input.remindAt);
    remindAt.setSeconds(0, 0);
    if (remindAt.getTime() < at.getTime() - 60_000) throw unprocessable('REMIND_PAST', '提醒时间已经过了，请写一个以后的时间');
    if (remindAt.getTime() > at.getTime() + MAX_REMINDER_HOURS * 3600_000) throw unprocessable('REMIND_TOO_LATE', `提醒最远设到 ${MAX_REMINDER_HOURS} 小时以后`);
    const [open] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM room_reminders WHERE visit_id = ${input.visitId} AND status IN ('scheduled', 'notified')`;
    if (open!.n >= MAX_OPEN_REMINDERS) throw conflict('REMIND_TOO_MANY', `手牌 ${guest.tagCode} 已经有 ${open!.n} 条没结束的提醒，先处理或取消几条再设`);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO room_reminders (client_key, space_id, visit_id, tag_code, remind_at, content, created_by, created_at)
      VALUES (${key}, ${spaceId}, ${input.visitId}, ${guest.tagCode}, ${remindAt}, ${input.content}, ${ctx.actor.id}, ${at})
      RETURNING id`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_reminder',
      targetType: 'visit',
      targetId: input.visitId,
      detail: { op: 'create', reminderId: Number(row!.id), spaceId, tagCode: guest.tagCode, remindAt: remindAt.toISOString(), content: input.content },
      ip: ctx.ip,
      businessDate: today,
    });
    return logRoomEvent(tx, {
      spaceId,
      kind: 'remind',
      detail: { reminderId: Number(row!.id), tag: guest.tagCode, remindAt: remindAt.toISOString(), content: input.content },
      staffId: ctx.actor.id,
      at,
    });
  });
}

/** 处理完（done）或取消（cancelled）一条提醒。已经结束的：同样的结果原样返回，不一样的拒绝 */
export async function endReminder(deps: Deps, reminderId: number, status: 'done' | 'cancelled', raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(ReminderEndInput, raw);
  const [peek] = await deps.sql<{ spaceId: number }[]>`SELECT space_id FROM room_reminders WHERE id = ${reminderId} AND store_id = ${currentStoreId()}`;
  if (!peek) throw notFound('这条提醒不在了，请刷新');
  const spaceId = Number(peek.spaceId);
  await runRoomOp(deps, ctx, { key: input.clientKey, opType: 'space_dispatch', requestHash: hashRequest({ op: `room_remind_${status}`, reminderId, note: input.note }) }, async (tx, at, today) => {
    await lockRoomStates(tx, [spaceId]);
    const [r] = await tx<{ status: ReminderStatus; visitId: number; tagCode: string; content: string }[]>`
      SELECT status, visit_id, tag_code, content FROM room_reminders WHERE id = ${reminderId} FOR UPDATE`;
    if (!r) throw notFound('这条提醒不在了，请刷新');
    if (r.status === 'done' || r.status === 'cancelled') {
      throw conflict('REMIND_CLOSED', `这条提醒已经${REMINDER_STATUS_LABELS[r.status]}，请刷新`);
    }
    await tx`UPDATE room_reminders SET status = ${status}, ended_by = ${ctx.actor.id}, ended_at = ${at}, end_note = ${input.note} WHERE id = ${reminderId}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_reminder',
      targetType: 'visit',
      targetId: Number(r.visitId),
      detail: { op: status, reminderId, tagCode: r.tagCode, content: r.content, note: input.note },
      ip: ctx.ip,
      businessDate: today,
    });
    return logRoomEvent(tx, { spaceId, kind: 'remind_end', detail: { reminderId, tag: r.tagCode, content: r.content, status, note: input.note }, staffId: ctx.actor.id, at });
  });
}

const hhmm = (d: Date, tz: string) => new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(d);

/**
 * 每分钟（本店）：到点还没推送的提醒推给前台、钟房与服务员（站内信，同一条只推一次，记 notified_at）；
 * 客人已经结账离店的不推，记「取消」（系统，说明「客人已离店」；没到点的也一起取消）。一条一笔事务，推不了的下一分钟重来。返回推了几条
 */
async function sweepStore(deps: Pick<Deps, 'sql' | 'config'>, now: Date): Promise<number> {
  const db = deps.sql as Sql;
  // 客人已经结账离店、还没到点的提醒：不用再提醒了，系统取消（一句更新、只锁这几条提醒，不碰房态行）
  const gone = await db<{ id: number }[]>`
    SELECT r.id FROM room_reminders r JOIN visits v ON v.id = r.visit_id
    WHERE r.store_id = ${currentStoreId()} AND r.status = 'scheduled' AND r.remind_at > ${now} AND v.status <> 'open' LIMIT 200`;
  if (gone.length) {
    const system = await systemAutoStaffId(db);
    await db`UPDATE room_reminders SET status = 'cancelled', ended_by = ${system}, ended_at = ${now}, end_note = '客人已离店'
             WHERE id IN ${db(gone.map((g) => g.id))} AND status = 'scheduled'`;
  }
  const due = await db<{ id: number }[]>`
    SELECT id FROM room_reminders WHERE store_id = ${currentStoreId()} AND status = 'scheduled' AND remind_at <= ${now} ORDER BY remind_at, id LIMIT 200`;
  if (!due.length) return 0;
  let n = 0;
  await eachIsolated(
    due,
    async (d) => {
      const sent = await db.begin(async (tx) => {
        await setTxTimeouts(tx);
        const [r] = await tx<{ id: number; spaceId: number; room: string; visitId: number; tagCode: string; content: string; remindAt: Date; status: string; open: boolean }[]>`
          SELECT r.id, r.space_id, coalesce(sp.bed_no, sp.code) AS room, r.visit_id, r.tag_code, r.content, r.remind_at, r.status, (v.status = 'open') AS open
          FROM room_reminders r JOIN spaces sp ON sp.id = r.space_id JOIN visits v ON v.id = r.visit_id WHERE r.id = ${d.id} FOR UPDATE OF r`;
        if (!r || r.status !== 'scheduled') return false;
        const system = await systemAutoStaffId(tx);
        if (!r.open) {
          await tx`UPDATE room_reminders SET status = 'cancelled', ended_by = ${system}, ended_at = ${now}, end_note = '客人已离店' WHERE id = ${r.id}`;
          return false;
        }
        await tx`UPDATE room_reminders SET status = 'notified', notified_at = ${now} WHERE id = ${r.id}`;
        await writeAudit(tx, {
          staffId: system,
          action: 'room_reminder',
          targetType: 'visit',
          targetId: Number(r.visitId),
          detail: { op: 'notified', reminderId: Number(r.id), tagCode: r.tagCode, content: r.content, auto: true },
        });
        const targets = await storeStaffWith(tx, REMIND_TARGETS);
        await notify(
          tx,
          targets.map((s) => s.id),
          {
            kind: 'system',
            title: `${r.content}：${r.room} 手牌 ${r.tagCode}`,
            body: `${hhmm(new Date(r.remindAt), deps.config.timezone)} 的提醒到点了：${r.room} 手牌 ${r.tagCode}「${r.content}」。请服务员 / 钟房去处理，处理完在房态中心的提醒里点「已完成」`,
            link: '/crm/room-center',
            ref: { type: 'room_reminder', id: Number(r.id) },
          },
        );
        return true;
      });
      if (sent) n += 1;
    },
    (d) => `提醒 ${d.id}`,
  );
  return n;
}

/** 每分钟的任务：各店到点的提醒 */
export async function sweepRoomReminders(deps: Pick<Deps, 'sql' | 'config'>, now = new Date()): Promise<number> {
  let n = 0;
  await forEachStore(deps.sql as Sql, async () => {
    n += await sweepStore(deps, now);
  });
  return n;
}

/** 路由（房态中心 registerRoomCenterRoutes 里调）：设、处理、取消都是钟房的调度（space_dispatch，查回、作废要「钟房派钟」） */
export function registerReminderRoutes(app: FastifyInstance, deps: Deps, h: { board: (req: { actor: Actor }) => Promise<unknown>; space: (req: { params: unknown }) => Promise<number> }) {
  const dispatch = guard('technician.dispatch');
  app.post('/api/room-center/rooms/:id/reminders', { preHandler: dispatch }, async (req) => {
    await createReminder(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
  const ReminderParams = z.object({ id: idParam.shape.id, rid: idParam.shape.id });
  for (const [action, status] of [
    ['done', 'done'],
    ['cancel', 'cancelled'],
  ] as const) {
    // 地址带房间（与别的房间动作一样，页面按房间锁「结果待确认」）；房间与提醒对不上的按不存在回
    app.post(`/api/room-center/rooms/:id/reminders/:rid/${action}`, { preHandler: dispatch }, async (req) => {
      const { id, rid } = parse(ReminderParams, req.params);
      const [r] = await deps.sql`SELECT 1 FROM room_reminders WHERE id = ${rid} AND space_id = ${id} AND store_id = ${currentStoreId()}`;
      if (!r) throw notFound('这条提醒不在这间房，请刷新');
      await endReminder(deps, rid, status, req.body, ctxOf(req));
      return h.board(req);
    });
  }
}

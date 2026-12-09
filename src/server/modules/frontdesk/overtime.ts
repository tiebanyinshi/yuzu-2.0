// 超时提醒（8.1.17 BW-1，docs/FRONTDESK_V8117.md 第 4 节）：每分钟的任务在「异常待办」里记一条「超时提醒」，经办人是系统账号「系统」。
// 收银台改版 CX37（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 11 节）起按浴票：每到一张新浴票开始（满 24、48、72……小时）记一条、
// 手牌上标红，在店与外出一样；取代 8.1.17 的 12 / 24 / 72 小时三档（以前记的 12 小时那几条留着）。
//   · 同一次来访每一张浴票只记一次（部分唯一索引 visit_incidents_overtime_uq 兜底，几个进程同时跑也只记一次）；
//   · 停机后才跑到、一下子跨了几张的只记此刻这一张（低的几张算被它盖过，不补记）；
//   · 记的就是一条异常（只追加），进这次来访的经办记录；客人离店、有了更高一级的提醒以后不再算待办（incident-read.ts 的 openTodoWhere）；
//   · 值班经理（frontdesk.correct）能「取消本次提醒」（写原因，visit_overtime_dismissals 只追加）：这一张不再标红、待办记上处理结果，
//     下一张浴票开始时照旧提醒；取消在先、任务还没记到的，这一张不再记。
// 锁：与登记异常同一个顺序——来访（FOR UPDATE，一次来访一个事务）→ 写异常；候选是只读地挑的，锁住以后按最新的状态再核对一次。
// 取消：来访（FOR UPDATE）→ 这一张的超时提醒（FOR UPDATE）→ 写处理结果、写取消记录（docs/LOCKING.md 第 1 节）。

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BATH_TICKET_HOURS } from '@shared/frontdesk-risk';
import { overtimeReminderLevel, overtimeReminderNote } from '@shared/frontdesk-v8117';
import { guard } from '../../auth/guard';
import type { Sql } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict } from '../../lib/errors';
import { currentStoreId, forEachStore } from '../../lib/store-context';
import { eachIsolated } from '../../lib/throttle';
import { idParam, parse } from '../../lib/validate';
import { systemAutoStaffId } from '../system-staff';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey, setTxTimeouts } from './common';
import { getVisit } from './visits';

/** 一次来访一级提醒的操作编号：按「来访 + 级别」算出来（同一条只有一个编号，查得到是哪一笔） */
export function overtimeOpKey(visitId: number, hours: number): string {
  const h = createHash('sha256').update(`overtime:${visitId}:${hours}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** 每分钟：各家店在店的客人到了哪一级、还没记的记一条；返回这一次记了几条 */
export async function sweepOvertimeReminders(deps: Deps, now = new Date()): Promise<number> {
  let n = 0;
  await forEachStore(deps.sql, async () => {
    n += await sweepStore(deps, now);
  });
  return n;
}

async function sweepStore(deps: Deps, now: Date): Promise<number> {
  const { sql } = deps;
  // 候选（只读、不加锁）：本店在店的来访，此刻这一张浴票（满 24 的整数倍小时）还没记过、也没取消过的
  const due = await sql<{ id: number }[]>`
    SELECT v.id FROM visits v
    CROSS JOIN LATERAL (
      SELECT (floor(extract(epoch FROM (${now}::timestamptz - v.checked_in_at)) / ${BATH_TICKET_HOURS * 3600})::int * ${BATH_TICKET_HOURS}) AS hours
    ) lv
    WHERE v.status = 'open' AND v.store_id = ${currentStoreId()} AND v.checked_in_at <= ${now}::timestamptz - make_interval(hours => ${BATH_TICKET_HOURS})
      AND NOT EXISTS (SELECT 1 FROM visit_incidents i WHERE i.visit_id = v.id AND i.kind = 'overtime' AND i.overtime_hours >= lv.hours)
      AND NOT EXISTS (SELECT 1 FROM visit_overtime_dismissals o WHERE o.visit_id = v.id AND o.hours >= lv.hours)
    ORDER BY v.id LIMIT 500`;
  let n = 0;
  // 一位记不上（整笔回滚、下一分钟重来）不耽误后面的
  await eachIsolated(
    due,
    async (d) => {
      if (await remindOne(sql, deps, Number(d.id), now)) n += 1;
    },
    (d) => `来访 ${d.id}`,
  );
  return n;
}

/** 给一次来访记这一级的提醒（一个事务）：锁住来访以后按最新的状态核对；已经记过（别的进程刚记）的不再记 */
async function remindOne(sql: Sql, deps: Deps, visitId: number, now: Date): Promise<boolean> {
  return sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    if (visit.status !== 'open') return false;
    const level = overtimeReminderLevel(Math.floor((now.getTime() - new Date(visit.checkedInAt).getTime()) / 60_000));
    if (level === null) return false;
    const [higher] = await tx<{ id: number }[]>`SELECT id FROM visit_incidents WHERE visit_id = ${visit.id} AND kind = 'overtime' AND overtime_hours >= ${level} LIMIT 1`;
    if (higher) return false;
    // 值班经理已经取消了这一张的提醒（取消在先、任务还没跑到）：不再记
    const [dismissed] = await tx`SELECT 1 FROM visit_overtime_dismissals WHERE visit_id = ${visit.id} AND hours >= ${level}`;
    if (dismissed) return false;
    const staffId = await systemAutoStaffId(tx);
    const date = await businessDate(tx, deps, now);
    const note = overtimeReminderNote(level);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO visit_incidents (visit_id, member_id, kind, note, overtime_hours, op_key, business_date, created_by, created_at)
      VALUES (${visit.id}, ${visit.memberId}, 'overtime', ${note}, ${level}, ${overtimeOpKey(visit.id, level)}, ${date}, ${staffId}, ${now})
      ON CONFLICT (visit_id, overtime_hours) WHERE kind = 'overtime' DO NOTHING
      RETURNING id`;
    if (!row) return false;
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    await writeAudit(tx, {
      staffId,
      action: 'visit_incident',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, tagCode: tag?.code ?? '', incidentId: Number(row.id), kind: 'overtime', hours: level, note, auto: true },
      businessDate: date,
    });
    return true;
  });
}

// ───────────────────────── 取消本次提醒（CX37） ─────────────────────────

const DismissInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 页面看到的是满几小时开始的那一张（24、48……）：与此刻对不上的拒绝，免得取消到下一张 */
  hours: z
    .number('缺少是哪一张浴票')
    .int()
    .min(BATH_TICKET_HOURS, '还没满 24 小时，没有要取消的提醒')
    .refine((h) => h % BATH_TICKET_HOURS === 0, '浴票按 24 小时一张'),
  reason: z.string('请写为什么取消').trim().min(2, '请写为什么取消（至少 2 个字）').max(200, '原因最多 200 字'),
});

/**
 * 值班经理「取消本次提醒」（CX37，权限 frontdesk.correct，在路由上拦）：这一张浴票不再标红，那一条超时提醒（已经记了的）写上处理结果；
 * 下一张浴票开始时照旧提醒。返回来访编号
 */
export async function dismissOvertime(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(DismissInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'overtime_dismiss', visitId, ...payload });
  await runIdempotent(deps, { key, opType: 'overtime_dismiss', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    const current = overtimeReminderLevel(Math.floor((at.getTime() - new Date(visit.checkedInAt).getTime()) / 60_000));
    if (current === null) throw conflict('OVERTIME_NOT_DUE', '这位客人在店还没满 24 小时，没有要取消的提醒，请刷新');
    if (current !== input.hours) throw conflict('OVERTIME_CHANGED', `现在是第 ${current / BATH_TICKET_HOURS + 1} 张浴票（满 ${current} 小时）的提醒，页面过时了，请刷新再取消`);
    const [done] = await tx`SELECT 1 FROM visit_overtime_dismissals WHERE visit_id = ${visit.id} AND hours = ${current}`;
    if (done) throw conflict('OVERTIME_DISMISSED', '这一张浴票的提醒已经取消过了，请刷新');
    // 这一张已经记下的超时提醒：锁住，没写处理结果的一并写上（不再算待办）
    const [inc] = await tx<{ id: number; resolved: boolean }[]>`
      SELECT i.id, EXISTS (SELECT 1 FROM visit_incident_events e WHERE e.incident_id = i.id AND e.action = 'resolve') AS resolved
      FROM visit_incidents i WHERE i.visit_id = ${visit.id} AND i.kind = 'overtime' AND i.overtime_hours = ${current} FOR UPDATE OF i`;
    const date = await businessDate(tx, deps, at);
    await tx`
      INSERT INTO visit_overtime_dismissals (visit_id, hours, reason, incident_id, client_key, business_date, created_by, created_at)
      VALUES (${visit.id}, ${current}, ${input.reason}, ${inc ? Number(inc.id) : null}, ${key}, ${date}, ${ctx.actor.id}, ${at})`;
    if (inc && !inc.resolved) {
      await tx`INSERT INTO visit_incident_events (incident_id, action, note, operator_id) VALUES (${inc.id}, 'resolve', ${`取消本次提醒：${input.reason}`.slice(0, 200)}, ${ctx.actor.id})`;
    }
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    await saveKey(tx, key, 'overtime_dismiss', requestHash, visit.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'overtime_reminder_dismissed',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, tagCode: tag?.code ?? '', hours: current, ticketNo: current / BATH_TICKET_HOURS + 1, reason: input.reason, incidentId: inc ? Number(inc.id) : null },
      ip: ctx.ip,
      businessDate: date,
    });
    return visit.id;
  });
  return visitId;
}

export function registerOvertimeRoutes(app: FastifyInstance, deps: Deps) {
  // 取消本次超时提醒（CX37）：值班经理（前台更正）才能取消，要写原因
  app.post('/api/frontdesk/visits/:id/overtime-dismiss', { preHandler: guard('frontdesk.correct') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(deps.sql, await dismissOvertime(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
}

// 超时提醒（8.1.17 BW-1，docs/FRONTDESK_V8117.md 第 4 节）：每分钟的任务在「异常待办」里记一条「超时提醒」，经办人是系统账号「系统」。
// 收银台改版 CX37（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 11 节）起按浴票：每到一张新浴票开始（满 24、48、72……小时）记一条、
// 手牌上标红，在店与外出一样；取代 8.1.17 的 12 / 24 / 72 小时三档（以前记的 12 小时那几条留着）。
//   · 同一次来访每一张浴票只记一次（部分唯一索引 visit_incidents_overtime_uq 兜底，几个进程同时跑也只记一次）；
//   · 停机后才跑到、一下子跨了几张的只记此刻这一张（低的几张算被它盖过，不补记）；
//   · 记的就是一条异常（只追加），进这次来访的经办记录；客人离店、有了更高一级的提醒以后不再算待办（incident-read.ts 的 openTodoWhere）；
//   · 前厅部负责人及以上（auth.checkinRisk，店主 2026-12-27 GP4）能「取消本次提醒」（写原因，visit_overtime_dismissals 只追加）：这一张不再标红、待办记上处理结果，
//     下一张浴票开始时照旧提醒；取消在先、任务还没记到的，这一张不再记。
//   · 外出改版 AW12（店主 2026-12-13）：锁着牌外出的客人满一张浴票还没回来，记提醒的同一个事务里站内通知值班经理（每张浴票一次）；
//     收银员锁单（结账锁单）也算处理了这一张（handleAwayOvertimeOnBillLock，原因「锁单：外出满 N 小时未归」，进日报），下一张浴票开始时照旧提醒。
// 锁：与登记异常同一个顺序——来访（FOR UPDATE，一次来访一个事务）→ 写异常；候选是只读地挑的，锁住以后按最新的状态再核对一次。
// 取消（含外出锁单时一并处理）：来访（FOR UPDATE）→ 这一张的超时提醒（FOR UPDATE）→ 写处理结果、写取消记录（docs/LOCKING.md 第 1 节）。

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BATH_TICKET_HOURS } from '@shared/frontdesk-risk';
import { HANDLE_PERMISSION } from '@shared/guest-pending';
import { overtimeReminderLevel, overtimeReminderNote } from '@shared/frontdesk-v8117';
import { formatYuan } from '@shared/money';
import { guard } from '../../auth/guard';
import type { Sql, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict } from '../../lib/errors';
import { currentStoreId, forEachStore } from '../../lib/store-context';
import { eachIsolated } from '../../lib/throttle';
import { idParam, parse } from '../../lib/validate';
import { notify } from '../oa/index';
import { systemAutoStaffId } from '../system-staff';
import { dutyManagers, lockPrepaysOf } from './away-lock';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey, setTxTimeouts } from './common';
import { getVisit } from './visits';

/** 按一段文字算出一个固定的操作编号（uuid 的样子）：同一段文字只有一个编号 */
function keyOf(text: string): string {
  const h = createHash('sha256').update(text).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** 一次来访一级提醒的操作编号：按「来访 + 级别」算出来（同一条只有一个编号，查得到是哪一笔） */
export function overtimeOpKey(visitId: number, hours: number): string {
  return keyOf(`overtime:${visitId}:${hours}`);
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
    // 外出改版 AW12：锁着牌外出、满一张浴票还没回来的，同一个事务里通知值班经理（这一张只记一次，所以只通知一次）
    const [away] = await tx<{ amount: number | null; keepAt: string }[]>`
      SELECT pp.amount, l.keep_at FROM visit_tag_locks l LEFT JOIN LATERAL (${lockPrepaysOf(tx)}) pp ON true
      WHERE l.visit_id = ${visit.id} AND l.released_at IS NULL`;
    if (away) {
      const code = tag?.code ?? '';
      await notify(tx, await dutyManagers(tx), {
        kind: 'system',
        title: `外出满 ${level} 小时：手牌 ${code}`,
        body: `手牌 ${code} 锁牌外出，入场满 ${level} 小时（第 ${level / BATH_TICKET_HOURS + 1} 张浴票开始了），客人还没回来（${away.amount ? `预付 ${formatYuan(Number(away.amount))}` : '没收预付'}${away.keepAt ? `，手牌放在${away.keepAt}` : ''}）。请在收银台左栏「外出」处理：锁单、结单或取消提醒`,
        link: `/crm/cashier?v=${visit.id}`,
        ref: { type: 'visit_incident', id: Number(row.id) },
      });
    }
    return true;
  });
}

/**
 * 记「这一张浴票的超时提醒处理过了」：写一行取消记录（visit_overtime_dismissals，只追加），这一张已经记下的超时提醒（锁住）
 * 没写处理结果的一并写上（不再算待办）。调用方已经锁住来访，并核对过这一张还没处理。返回那条超时提醒的编号（任务还没记到为 null）
 */
export async function markOvertimeHandled(
  tx: Tx,
  o: { visitId: number; hours: number; reason: string; note: string; clientKey: string; date: string; actorId: number; at: Date },
): Promise<number | null> {
  const [inc] = await tx<{ id: number }[]>`
    SELECT id FROM visit_incidents WHERE visit_id = ${o.visitId} AND kind = 'overtime' AND overtime_hours = ${o.hours} FOR UPDATE`;
  // 有没有处理结果锁住以后另查：和锁合在一句里，等锁期间别人写上的看不到
  const [resolved] = inc ? await tx`SELECT 1 FROM visit_incident_events WHERE incident_id = ${inc.id} AND action = 'resolve'` : [];
  await tx`
    INSERT INTO visit_overtime_dismissals (visit_id, hours, reason, incident_id, client_key, business_date, created_by, created_at)
    VALUES (${o.visitId}, ${o.hours}, ${o.reason}, ${inc ? Number(inc.id) : null}, ${o.clientKey}, ${o.date}, ${o.actorId}, ${o.at})`;
  if (inc && !resolved) {
    await tx`INSERT INTO visit_incident_events (incident_id, action, note, operator_id) VALUES (${inc.id}, 'resolve', ${o.note.slice(0, 200)}, ${o.actorId})`;
  }
  return inc ? Number(inc.id) : null;
}

/**
 * 外出改版 AW12、AW13（店主 2026-12-13「要么锁单，要么结单」「锁单先不改」）：锁着牌外出的客人满一张浴票没回来，收银员锁单（结账锁单）
 * 就算处理了这一张——写一行取消记录（原因「锁单：外出满 N 小时未归」，进日报），那条超时提醒写处理结果；锁单本身照旧（门票照常跳档），
 * 下一张浴票开始时照旧提醒。不是外出的、没满 24 小时的、这一张已经处理过的不动。调用方已经锁住来访（结账锁单的事务里）。
 * 返回处理的是满几小时那一张（没处理为 null）
 */
export async function handleAwayOvertimeOnBillLock(tx: Tx, v: { id: number; checkedInAt: Date | string }, o: { lockKey: string; actorId: number; at: Date; date: string }): Promise<number | null> {
  const hours = overtimeReminderLevel(Math.floor((o.at.getTime() - new Date(v.checkedInAt).getTime()) / 60_000));
  if (hours === null) return null;
  const [away] = await tx`SELECT 1 FROM visit_tag_locks WHERE visit_id = ${v.id} AND released_at IS NULL`;
  if (!away) return null;
  const [done] = await tx`SELECT 1 FROM visit_overtime_dismissals WHERE visit_id = ${v.id} AND hours = ${hours}`;
  if (done) return null;
  const reason = `锁单：外出满 ${hours} 小时未归`;
  await markOvertimeHandled(tx, { visitId: v.id, hours, reason, note: reason, clientKey: keyOf(`bill_lock:${o.lockKey}:${v.id}`), date: o.date, actorId: o.actorId, at: o.at });
  return hours;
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
 * 「取消本次提醒」（CX37，权限和客人待处理的「已处理」同一项，在路由上拦）：这一张浴票不再标红，那一条超时提醒（已经记了的）写上处理结果；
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
    if (done) throw conflict('OVERTIME_DISMISSED', '这一张浴票的提醒已经取消过了（或外出时已经锁单），请刷新');
    // 这一张已经记下的超时提醒：锁住，没写处理结果的一并写上（不再算待办）
    const date = await businessDate(tx, deps, at);
    const incidentId = await markOvertimeHandled(tx, {
      visitId: visit.id,
      hours: current,
      reason: input.reason,
      note: `取消本次提醒：${input.reason}`,
      clientKey: key,
      date,
      actorId: ctx.actor.id,
      at,
    });
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    await saveKey(tx, key, 'overtime_dismiss', requestHash, visit.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'overtime_reminder_dismissed',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, tagCode: tag?.code ?? '', hours: current, ticketNo: current / BATH_TICKET_HOURS + 1, reason: input.reason, incidentId },
      ip: ctx.ip,
      businessDate: date,
    });
    return visit.id;
  });
  return visitId;
}

export function registerOvertimeRoutes(app: FastifyInstance, deps: Deps) {
  // 取消本次超时提醒（CX37）：和客人待处理的「已处理」同一项权限（店主 2026-12-27 GP4，前厅部负责人及以上），要写原因
  app.post('/api/frontdesk/visits/:id/overtime-dismiss', { preHandler: guard(HANDLE_PERMISSION) }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(deps.sql, await dismissOvertime(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });
}

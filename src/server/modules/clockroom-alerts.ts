// 技师规则 → 钟房提醒与「叫来加班」（技师板块第 3 批，docs/TECH_1216.md 第 3.2、7 节，JF3–JF5、JF8）。
//
// 设置：存在设置表的 `clockroom_alerts`（按店），读用 loadClockroomAlerts（服务端）/ GET /api/clockroom/alert-settings（页面），
// 口径都在 @shared/clockroom-alerts 的 normalizeClockroomAlerts；保存走规则设置锁（saveRuleSetting），与别的规则同一个顺序。
//
// 叫来加班：不加表，记在钟房日志（technician_events，kind = call）：
//   · 钟房发出：detail.auto = 'call_in'，技师手机端推一条站内通知；
//   · 技师回复：detail.auto = 'call_in_reply'、detail.callInId = 发出那一条的编号，钟房的提醒人收一条站内通知；
//   · 到店点到：照现在点到（整班上班 / 上牌，可选「加班」），列表上看得到点到时刻。
// 两样写入都带操作编号（业务类型 technician_state），只追加日志与通知，不取技师队列锁、不改排位。
// 同一条叫来加班只认第一次回复：回复先锁发出的那一条日志（FOR UPDATE），在锁里查有没有回复过。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ISO_DATE } from '@shared/business-date';
import {
  CALL_IN_ANSWER_LABELS,
  CALL_IN_ANSWERS,
  CLOCKROOM_ALERT_LIMITS,
  CLOCKROOM_ANNOUNCE_KEYS,
  normalizeClockroomAlerts,
  ROTATION_ACCEPT_TIMEOUT_MODES,
  type CallInAnswer,
  type CallInList,
  type CallInRow,
  type ClockroomAlerts,
} from '@shared/clockroom-alerts';
import type { Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import type { Actor, Deps } from '../lib/context';
import { ctxOf } from '../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { saveRuleSetting } from '../lib/rule-settings';
import { settingRow } from '../lib/store-settings';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { businessDate } from './frontdesk';
import { logEvent, runTechnicianOp } from './clockroom';
import { notify } from './oa';
import { storeRecipientsFor } from './tech-mobile';

export const CLOCKROOM_ALERTS_KEY = 'clockroom_alerts';

/** 读钟房提醒设置（按店；没设过的按默认，和改之前一样：接单 5、起钟 10 分钟） */
export async function loadClockroomAlerts(db: Db): Promise<ClockroomAlerts> {
  const row = await settingRow<unknown>(db, CLOCKROOM_ALERTS_KEY);
  return normalizeClockroomAlerts(row?.value);
}

const lim = (k: keyof typeof CLOCKROOM_ALERT_LIMITS, label: string) =>
  z
    .number(`${label}应为整数`)
    .int(`${label}应为整数`)
    .min(CLOCKROOM_ALERT_LIMITS[k][0], `${label}最少 ${CLOCKROOM_ALERT_LIMITS[k][0]}`)
    .max(CLOCKROOM_ALERT_LIMITS[k][1], `${label}最多 ${CLOCKROOM_ALERT_LIMITS[k][1]}`);

export const ClockroomAlertsInput = z
  .object({
    acceptMinutes: lim('acceptMinutes', '接单时限'),
    acceptWarnMinutes: lim('acceptWarnMinutes', '接单提前提醒'),
    startMinutes: lim('startMinutes', '起钟时限'),
    startWarnMinutes: lim('startWarnMinutes', '起钟提前提醒'),
    rotationAcceptTimeout: z.enum(ROTATION_ACCEPT_TIMEOUT_MODES, '轮钟单接单超时应为自动改派或只提醒'),
    startRepeatMinutes: lim('startRepeatMinutes', '起钟超时再提醒间隔'),
    startRepeatTimes: lim('startRepeatTimes', '起钟超时再提醒次数'),
    whiteboardHours: lim('whiteboardHours', '打白板小时数'),
    upcomingShiftMinutes: lim('upcomingShiftMinutes', '即将上班分钟数'),
    awayWarnMinutes: lim('awayWarnMinutes', '暂离标橙分钟数'),
    announce: z.object(Object.fromEntries(CLOCKROOM_ANNOUNCE_KEYS.map((k) => [k, z.boolean()])) as Record<(typeof CLOCKROOM_ANNOUNCE_KEYS)[number], z.ZodBoolean>),
  })
  .refine((v) => v.acceptWarnMinutes < v.acceptMinutes, { message: '接单提前提醒要比接单时限短', path: ['acceptWarnMinutes'] })
  .refine((v) => v.startWarnMinutes < v.startMinutes, { message: '起钟提前提醒要比起钟时限短', path: ['startWarnMinutes'] });

// ───────────────────────── 叫来加班（JF8） ─────────────────────────

const CallInInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  note: z.string().trim().max(60, '备注最多 60 字').optional(),
});

const CallInReplyInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
  answer: z.enum(CALL_IN_ANSWERS, '回复应为马上到或来不了'),
  note: z.string().trim().max(60, '备注最多 60 字').optional(),
});

/** 钟房对某位技师点「叫来加班」：写钟房日志、给技师手机端推一条。返回日志编号 */
export async function callInTechnician(deps: Deps, technicianId: number, raw: unknown, actor: Actor, ip?: string): Promise<{ id: number; pushed: boolean }> {
  const input = parse(CallInInput, raw);
  const note = input.note ?? '';
  let pushed = false;
  let id = 0;
  await runTechnicianOp(deps, actor, input.clientKey, { clockroomCallIn: true, technicianId, note }, async (tx) => {
    const at = new Date();
    const [t] = await tx<{ id: number; techNo: string; name: string; staffId: number | null; suspendedAt: string | null }[]>`
      SELECT id, tech_no, name, staff_id, suspended_at FROM technicians WHERE id = ${technicianId} AND store_id = ${currentStoreId()} AND active`;
    if (!t) throw notFound('技师不存在或已停用');
    if (t.suspendedAt) throw unprocessable('TECHNICIAN_SUSPENDED', `${t.techNo} 号 ${t.name}停牌中，不能叫来加班`);
    const today = await businessDate(tx, deps, at);
    const evId = await logEvent(tx, {
      technicianId: t.id,
      kind: 'call',
      // opKey：原样重提时按操作编号查回这一条（操作编号表里的 ref 照别的技师动作存技师编号，前台「结果待确认」查回按技师显示）
      detail: { auto: 'call_in', opKey: input.clientKey, reason: `钟房叫来加班${note ? `：${note}` : ''}`, ...(note ? { note } : {}) },
      staffId: actor.id,
      businessDate: today,
      at,
    });
    if (t.staffId !== null) {
      await tx`
        INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
        VALUES (${currentStoreId()}, ${t.id}, 'dispatch', 'clockroom', 'mobile', ${`JB-${evId}`}, ${`钟房叫你来加班${note ? `：${note}` : ''}，请在手机端回复「马上到」或「来不了」`.slice(0, 300)}, ${actor.id})`;
      await notify(tx, [Number(t.staffId)], {
        kind: 'system',
        title: '钟房叫你来加班',
        body: `店里缺技师，钟房请你来加班${note ? `（${note}）` : ''}。请在技师手机端回复「马上到」或「来不了」，到店后在钟房点到。`,
        link: '/pages/tech-mobile/index',
        ref: { type: 'tech_call_in', id: evId },
      });
      pushed = true;
    }
    await auditOp(
      tx,
      { actor, ip },
      {
        action: 'clock_call_in',
        targetType: 'technician',
        targetId: t.id,
        detail: { techNo: t.techNo, name: t.name, note, pushed: t.staffId !== null, summary: `叫 ${t.techNo} 号 ${t.name} 来加班` },
        businessDate: today,
      },
    );
    id = evId;
    return t.id;
  });
  if (!id) {
    const [ev] = await deps.sql<{ id: number }[]>`
      SELECT id FROM technician_events WHERE technician_id = ${technicianId} AND kind = 'call' AND detail->>'auto' = 'call_in' AND detail->>'opKey' = ${input.clientKey}
      ORDER BY id LIMIT 1`;
    if (!ev) throw notFound('这次叫来加班的记录没找到，请刷新后再看');
    id = Number(ev.id);
  }
  if (!pushed) {
    // 原样重提时按技师有没有关联手机端账号说
    const [t] = await deps.sql<{ staffId: number | null }[]>`SELECT staff_id FROM technicians WHERE id = ${technicianId}`;
    pushed = !!t && t.staffId !== null;
  }
  return { id, pushed };
}

/** 技师手机端回复叫来加班：只能回自己的、只认第一次（之后的回复拒绝 CALL_IN_ANSWERED，原样重提返回原结果） */
export async function replyCallIn(deps: Deps, tech: { id: number; techNo: string; name: string }, callInId: number, raw: unknown, actor: Actor, ip?: string): Promise<CallInRow> {
  const input = parse(CallInReplyInput, raw);
  const note = input.note ?? '';
  await runTechnicianOp(deps, actor, input.clientKey, { clockroomCallInReply: true, callInId, answer: input.answer, note }, async (tx) => {
    const at = new Date();
    const [ev] = await tx<{ id: number; technicianId: number | null; staffId: number; createdAt: string }[]>`
      SELECT e.id, e.technician_id, e.staff_id, e.created_at FROM technician_events e JOIN technicians t ON t.id = e.technician_id
      WHERE e.id = ${callInId} AND e.kind = 'call' AND e.detail->>'auto' = 'call_in' AND t.store_id = ${currentStoreId()}
      FOR UPDATE OF e`;
    if (!ev) throw notFound('这条叫来加班不存在');
    if (Number(ev.technicianId) !== tech.id) throw forbidden('这条叫来加班不是叫你的');
    const [done] = await tx<{ id: number }[]>`
      SELECT id FROM technician_events WHERE technician_id = ${tech.id} AND kind = 'call' AND detail->>'auto' = 'call_in_reply' AND detail->>'callInId' = ${String(callInId)} LIMIT 1`;
    if (done) throw conflict('CALL_IN_ANSWERED', '这条叫来加班已经回复过了');
    const today = await businessDate(tx, deps, at);
    const label = CALL_IN_ANSWER_LABELS[input.answer];
    await logEvent(tx, {
      technicianId: tech.id,
      kind: 'call',
      detail: { auto: 'call_in_reply', callInId, answer: input.answer, reason: `回复叫来加班：${label}${note ? `（${note}）` : ''}`, ...(note ? { note } : {}) },
      staffId: actor.id,
      businessDate: today,
      at,
    });
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES (${currentStoreId()}, ${tech.id}, 'dispatch', 'mobile', 'clockroom', ${`JB-${callInId}`}, ${`${tech.techNo} 号 ${tech.name} 回复叫来加班：${label}${note ? `（${note}）` : ''}`.slice(0, 300)}, ${actor.id})`;
    const recipients = new Set([Number(ev.staffId), ...(await storeRecipientsFor(tx, currentStoreId(), 'technician.dispatch'))]);
    await notify(tx, [...recipients], {
      kind: 'system',
      title: `${tech.techNo} 号 ${tech.name} 回复加班：${label}`,
      body: `${tech.techNo} 号 ${tech.name} 回复钟房的叫来加班：${label}${note ? `（${note}）` : ''}。${input.answer === 'coming' ? '到店后在钟房点到（可选「加班」）。' : '请另找人补位。'}`,
      link: '/crm/clockroom',
      ref: { type: 'tech_call_in_reply', id: callInId },
    });
    await auditOp(
      tx,
      { actor, ip },
      {
        action: 'clock_call_in_reply',
        targetType: 'technician',
        targetId: tech.id,
        detail: { callInId, answer: input.answer, note, summary: `${tech.techNo} 号 ${tech.name} 回复加班：${label}` },
        businessDate: today,
      },
    );
    return tech.id;
  });
  const rows = await callInRows(deps.sql, { id: callInId });
  return rows[0]!;
}

type CallInRaw = {
  id: number;
  technicianId: number;
  techNo: string;
  techName: string;
  detail: Record<string, unknown>;
  createdAt: Date | string;
  businessDate: string;
  calledBy: string;
  answer: CallInAnswer | null;
  answerNote: string | null;
  answeredAt: Date | string | null;
  signedInAt: Date | string | null;
};

const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());

/** 叫来加班的记录（按营业日、按技师或按编号），带回复和之后的第一次上牌 */
async function callInRows(db: Db, by: { date?: string; technicianId?: number; id?: number }): Promise<CallInRow[]> {
  const rows = await db<CallInRaw[]>`
    SELECT e.id, e.technician_id, t.tech_no, t.name AS tech_name, e.detail, e.created_at, e.business_date::text AS business_date, st.display_name AS called_by,
           r.detail->>'answer' AS answer, r.detail->>'note' AS answer_note, r.created_at AS answered_at,
           (SELECT min(s.created_at) FROM technician_events s WHERE s.technician_id = e.technician_id AND s.kind = 'sign_in'
              AND s.created_at > e.created_at AND s.business_date = e.business_date) AS signed_in_at
    FROM technician_events e
    JOIN technicians t ON t.id = e.technician_id
    JOIN staff st ON st.id = e.staff_id
    LEFT JOIN LATERAL (
      SELECT x.detail, x.created_at FROM technician_events x
      WHERE x.technician_id = e.technician_id AND x.kind = 'call' AND x.detail->>'auto' = 'call_in_reply' AND x.detail->>'callInId' = e.id::text
      ORDER BY x.id LIMIT 1
    ) r ON true
    WHERE e.kind = 'call' AND e.detail->>'auto' = 'call_in' AND t.store_id = ${currentStoreId()}
      ${by.id !== undefined ? db`AND e.id = ${by.id}` : db``}
      ${by.date !== undefined ? db`AND e.business_date = ${by.date}` : db``}
      ${by.technicianId !== undefined ? db`AND e.technician_id = ${by.technicianId}` : db``}
    ORDER BY e.id DESC
    LIMIT 200`;
  return rows.map((r) => ({
    id: Number(r.id),
    technicianId: Number(r.technicianId),
    techNo: r.techNo,
    techName: r.techName,
    note: typeof r.detail.note === 'string' ? r.detail.note : '',
    calledAt: iso(r.createdAt)!,
    calledBy: r.calledBy,
    answer: r.answer,
    answeredAt: iso(r.answeredAt),
    answerNote: r.answerNote ?? '',
    signedInAt: iso(r.signedInAt),
  }));
}

export async function callInList(deps: Deps, date?: string): Promise<CallInList> {
  const at = new Date();
  const day = date ?? (await businessDate(deps.sql, deps, at));
  return { businessDate: day, serverTime: at.toISOString(), rows: await callInRows(deps.sql, { date: day }) };
}

/** 技师手机端：今天叫我的、还没回复的放前面 */
export async function myCallIns(deps: Deps, technicianId: number): Promise<CallInList> {
  const at = new Date();
  const day = await businessDate(deps.sql, deps, at);
  const rows = await callInRows(deps.sql, { date: day, technicianId });
  rows.sort((a, b) => Number(a.answer !== null) - Number(b.answer !== null) || b.id - a.id);
  return { businessDate: day, serverTime: at.toISOString(), rows };
}

// ───────────────────────── 路由 ─────────────────────────

export function registerClockroomAlertRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;

  // 钟房提醒设置：钟房、候钟大屏、房态安排都要读（倒计时、标橙、播报开关）
  app.get('/api/clockroom/alert-settings', { preHandler: guardAny('technician.dispatch', 'technician.announce', 'room.arrange', 'technician.pool', 'settings.manage') }, async () =>
    loadClockroomAlerts(sql),
  );

  // 后台 → 技师规则 → 钟房提醒：只改提交的字段（与钟房规则同一个做法）
  app.put('/api/admin/technicians/clockroom-alerts', { preHandler: guard('settings.manage') }, async (req) =>
    saveRuleSetting(sql, CLOCKROOM_ALERTS_KEY, loadClockroomAlerts, (before) => parse(ClockroomAlertsInput, { ...before, ...(req.body && typeof req.body === 'object' ? req.body : {}) }), ctxOf(req)),
  );

  // 叫来加班（JF8）：钟房发出、列出今天的；技师手机端的回复在 tech-mobile/routes.ts
  app.post('/api/clockroom/technicians/:id/call-in', { preHandler: guard('technician.dispatch') }, async (req) => callInTechnician(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip));
  app.get('/api/clockroom/call-ins', { preHandler: guard('technician.dispatch') }, async (req) => {
    const { date } = parse(z.object({ date: z.string().regex(ISO_DATE, '日期格式应为 YYYY-MM-DD').optional() }), req.query ?? {});
    return callInList(deps, date);
  });
}

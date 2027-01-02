// 技师漏起钟钟单后台补录时长（店主 2026-12-22 拍板方案 B，迁移 1074–1075）：
//   · 收银台结账自动收尾未上钟（waiting）钟单时仍保持 0 分钟不变以防漏打卡乱算提成；
//   · 事后由有「技师提成绩效」（technician.performance）权限的管理人员（保健部负责人/总经办/总裁/店总）
//     在后台查出原始实际分钟为 0 的已结束钟单，填写原因并审批补录服务分钟数；
//   · 只追加落库 technician_session_duration_adjustments（同一钟单多次补录以最新一条为准），
//     全口径提成与反结账冲回统一按补录分钟计算，不直接改写原钟单起止时间，全程留痕可审计。
// 超时钟单改小时长（店主 2027-01-02，JD2）：到点没点下钟、多出「下钟超时分钟数」以上的已下钟钟单，同样从这里改，
// 只能改小、不低于计划分钟；权限、操作编号、写原因、留痕都与补录同一套，怎么算见 commissionMinutes。
//
// 加锁顺序（docs/LOCKING.md「技师管理与叫号」）：
//   · 事务咨询锁 pg_advisory_xact_lock(hashtext('tech_duration_adjust:' || sessionId))
//     → 查同 client_key 幂等重放（核对 sessionId / adjustedMinutes / reason）
//     → 锁 technician_sessions 一行（FOR SHARE）核对本店、已结束、原始实际分钟为 0 或下钟超时（只读钟房规则、以前改过没有）
//     → 只追加插入 technician_session_duration_adjustments → 写审计 tech_duration_adjusted。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sessionMinutes } from '@shared/clockroom';
import {
  DURATION_ADJUST_LIST_MAX,
  DURATION_ADJUST_MAX_MINUTES,
  DURATION_ADJUST_MIN_MINUTES,
  DURATION_ADJUST_REASON_MAX,
  DURATION_ADJUST_REASON_MIN,
  overrunAdjustRange,
  type DurationAdjustLookup,
  type DurationAdjustRecord,
  type ZeroMinuteSessionRow,
  type ZeroMinuteSessionsView,
} from '@shared/technician-duration-adjust';
import type { CallType } from '@shared/technicians';
import { isUniqueViolation, readSnapshot, type Db } from '../db';
import { guard } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { loadClockroomRules } from './clockroom';
import { reportClock, reportPeriod } from './reports';

const AdjustDurationInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新后重试'),
  sessionId: z.number('钟单编号不正确').int().positive('钟单编号不正确'),
  adjustedMinutes: z
    .number('请填写补录时长（分钟）')
    .int('补录时长必须为整数分钟')
    .min(DURATION_ADJUST_MIN_MINUTES, `补录时长至少 ${DURATION_ADJUST_MIN_MINUTES} 分钟`)
    .max(DURATION_ADJUST_MAX_MINUTES, `补录时长不能超过 ${DURATION_ADJUST_MAX_MINUTES} 分钟`),
  reason: z
    .string('请填写补录原因')
    .trim()
    .min(DURATION_ADJUST_REASON_MIN, `补录原因至少 ${DURATION_ADJUST_REASON_MIN} 个字`)
    .max(DURATION_ADJUST_REASON_MAX, `补录原因最多 ${DURATION_ADJUST_REASON_MAX} 个字`),
});

interface RawZeroRow {
  sessionId: number;
  sessionNo: string;
  businessDate: string;
  checkoutNo: string | null;
  settled: boolean;
  tagCode: string;
  technicianId: number;
  techNo: string;
  techName: string;
  itemName: string;
  clocks: number;
  callType: CallType;
  plannedMinutes: number;
  endedAt: Date | string;
  startedAt: Date | string | null;
  pausedSeconds: number | null;
  checkoutAt: Date | string | null;
  adjId: number | null;
  adjOriginalMinutes: number | null;
  adjAdjustedMinutes: number | null;
  adjReason: string | null;
  adjByName: string | null;
  adjCreatedAt: Date | string | null;
  adjCount: number;
}

/**
 * 查询本店 [from, to] 营业日内已结束的钟单（含已结账与待结账）：overrun 为空取原始实际分钟为 0 的（漏起钟），
 * 有值取比计划多出这么多分钟以上的、或以前改过的（下钟超时，JD2）。分开查、各有各的上限，超时的不会把待补录的挤掉
 */
async function listSessions(db: Db, from: string, to: string, clock: { tz: string; startHour: number }, overrun: number | null): Promise<ZeroMinuteSessionRow[]> {
  const store = currentStoreId();
  const wholeMinutes = db`GREATEST(0, floor((extract(epoch FROM (s.ended_at - s.started_at)) - coalesce(s.paused_seconds, 0)) / 60))`;
  // 分钟是四舍五入的（sessionMinutes），这里按取整再宽 1 分钟粗筛，下面用同一个函数算准
  const wanted =
    overrun === null
      ? db`(s.started_at IS NULL OR ${wholeMinutes} = 0)`
      : db`(s.started_at IS NOT NULL AND ${wholeMinutes} > 0 AND (${wholeMinutes} + 1 - s.minutes >= ${overrun} OR da.id IS NOT NULL))`;
  const rows = await db<RawZeroRow[]>`
    WITH latest_ck AS (
      SELECT DISTINCT ON (cb.bill_id) cb.bill_id, k.checkout_no, k.business_date::text AS business_date, k.created_at AS checkout_at
      FROM checkout_bills cb
      JOIN checkouts k ON k.id = cb.checkout_id
      WHERE k.voided_at IS NULL AND k.store_id = ${store}
      ORDER BY cb.bill_id, k.id DESC
    )
    SELECT s.id::int AS session_id, s.session_no,
           coalesce(ck.business_date, (((s.ended_at AT TIME ZONE ${clock.tz}) - make_interval(hours => ${clock.startHour}))::date)::text) AS business_date,
           ck.checkout_no,
           (ck.checkout_no IS NOT NULL) AS settled,
           h.code AS tag_code,
           s.technician_id::int AS technician_id, t.tech_no, t.name AS tech_name,
           i.name AS item_name, s.clocks::int AS clocks, s.call_type,
           s.minutes::int AS planned_minutes, s.ended_at, s.started_at, s.paused_seconds, ck.checkout_at,
           da.id::int AS adj_id, da.original_minutes AS adj_original_minutes, da.adjusted_minutes AS adj_adjusted_minutes,
           da.reason AS adj_reason, adjs.display_name AS adj_by_name, da.created_at AS adj_created_at,
           coalesce(cnt.n, 0)::int AS adj_count
    FROM technician_sessions s
    JOIN visits v ON v.id = s.visit_id
    JOIN hand_tags h ON h.id = v.tag_id
    JOIN technicians t ON t.id = s.technician_id
    JOIN service_items i ON i.id = s.item_id
    LEFT JOIN latest_ck ck ON ck.bill_id = v.bill_id
    LEFT JOIN LATERAL (
      SELECT a.id, a.original_minutes, a.adjusted_minutes, a.reason, a.adjusted_by, a.created_at
      FROM technician_session_duration_adjustments a
      WHERE a.session_id = s.id ORDER BY a.id DESC LIMIT 1
    ) da ON true
    LEFT JOIN staff adjs ON adjs.id = da.adjusted_by
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS n FROM technician_session_duration_adjustments a WHERE a.session_id = s.id
    ) cnt ON true
    WHERE s.store_id = ${store}
      AND s.status = 'done'
      AND s.ended_at IS NOT NULL
      AND ${wanted}
      AND coalesce(ck.business_date, (((s.ended_at AT TIME ZONE ${clock.tz}) - make_interval(hours => ${clock.startHour}))::date)::text) BETWEEN ${from} AND ${to}
      AND EXISTS (SELECT 1 FROM bill_lines l WHERE l.session_id = s.id AND l.status = 'active')
    ORDER BY s.ended_at DESC, s.id DESC
    LIMIT ${DURATION_ADJUST_LIST_MAX}`;

  const filtered: ZeroMinuteSessionRow[] = [];
  for (const r of rows) {
    const orig = sessionMinutes(
      r.startedAt ? new Date(r.startedAt).toISOString() : null,
      new Date(r.endedAt).toISOString(),
      r.checkoutAt ? new Date(r.checkoutAt).toISOString() : new Date(r.endedAt).toISOString(),
      r.pausedSeconds ?? 0,
    );
    if (overrun === null ? orig !== 0 : !(orig - r.plannedMinutes >= overrun || r.adjId !== null)) continue;
    filtered.push({
      sessionId: r.sessionId,
      sessionNo: r.sessionNo,
      businessDate: r.businessDate,
      checkoutNo: r.checkoutNo,
      settled: r.settled,
      tagCode: r.tagCode,
      technicianId: r.technicianId,
      techNo: r.techNo,
      techName: r.techName,
      itemName: r.itemName,
      clocks: r.clocks,
      callType: r.callType,
      plannedMinutes: r.plannedMinutes,
      endedAt: new Date(r.endedAt).toISOString(),
      originalMinutes: orig,
      latestAdjustment:
        r.adjId !== null
          ? {
              id: r.adjId,
              sessionId: r.sessionId,
              originalMinutes: r.adjOriginalMinutes ?? 0,
              adjustedMinutes: r.adjAdjustedMinutes!,
              reason: r.adjReason ?? '',
              adjustedByName: r.adjByName,
              createdAt: new Date(r.adjCreatedAt!).toISOString(),
            }
          : null,
      adjustmentCount: r.adjCount,
    });
  }
  return filtered;
}

async function listAdjustable(db: Db, from: string, to: string, clock: { tz: string; startHour: number }): Promise<ZeroMinuteSessionsView> {
  const { overrunMinutes } = await loadClockroomRules(db);
  const rows = await listSessions(db, from, to, clock, null);
  const overrunRows = await listSessions(db, from, to, clock, overrunMinutes);
  return { from, to, rows, overrunRows, overrunMinutes };
}

interface StoredAdjRow {
  id: number;
  sessionId: number;
  originalMinutes: number;
  adjustedMinutes: number;
  reason: string;
  adjustedByName: string | null;
  createdAt: Date | string;
}

const toRecord = (r: StoredAdjRow): DurationAdjustRecord => ({
  id: Number(r.id),
  sessionId: Number(r.sessionId),
  originalMinutes: r.originalMinutes,
  adjustedMinutes: r.adjustedMinutes,
  reason: r.reason,
  adjustedByName: r.adjustedByName,
  createdAt: new Date(r.createdAt).toISOString(),
});

async function findByClientKey(db: Db, clientKey: string): Promise<StoredAdjRow | null> {
  const [row] = await db<StoredAdjRow[]>`
    SELECT a.id::int AS id, a.session_id::int AS session_id, a.original_minutes, a.adjusted_minutes, a.reason,
           s.display_name AS adjusted_by_name, a.created_at
    FROM technician_session_duration_adjustments a
    LEFT JOIN staff s ON s.id = a.adjusted_by
    WHERE a.client_key = ${clientKey} AND a.store_id = ${currentStoreId()}`;
  return row ?? null;
}

function assertSameAdjustRequest(prev: StoredAdjRow, input: z.infer<typeof AdjustDurationInput>) {
  if (Number(prev.sessionId) !== input.sessionId || prev.adjustedMinutes !== input.adjustedMinutes || prev.reason !== input.reason) {
    throw conflict('IDEMPOTENCY_CONFLICT', '同一个操作编号已用于另一笔时长补录，请刷新页面后重新提交');
  }
}

/** 有真实计时的钟单：下钟超时的（或以前改过的）才能改，只能改小、不低于计划分钟（店主 2027-01-02，JD2） */
async function assertOverrunAdjustable(db: Db, s: { id: number; sessionNo: string; plannedMinutes: number; originalMinutes: number }, adjustedMinutes: number) {
  const { overrunMinutes } = await loadClockroomRules(db);
  const [before] = await db`SELECT 1 FROM technician_session_duration_adjustments WHERE session_id = ${s.id} LIMIT 1`;
  const fact = `钟单 ${s.sessionNo} 计划 ${s.plannedMinutes} 分钟、实际 ${s.originalMinutes} 分钟`;
  if (!before && s.originalMinutes - s.plannedMinutes < overrunMinutes) {
    throw conflict('SESSION_NOT_ZERO_MINUTE', `${fact}，没有到「超过计划 ${overrunMinutes} 分钟」的下钟超时，提成照实际时长算，不用改`);
  }
  const { min, max } = overrunAdjustRange(s, !!before);
  if (adjustedMinutes < min || adjustedMinutes > max) {
    throw unprocessable('DURATION_OUT_OF_RANGE', `${fact}，只能改小，也不能低于计划：请填 ${min} 到 ${max} 分钟`);
  }
}

/** 审批补录漏起钟钟单时长、把超时钟单的时长改小（只追加、幂等防重） */
async function adjustSessionDuration(deps: Deps, raw: unknown, ctx: OpContext): Promise<DurationAdjustRecord> {
  const input = parse(AdjustDurationInput, raw);
  const store = currentStoreId();
  try {
    return await withTx(deps.sql, async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`tech_duration_adjust:${input.sessionId}`}))`;
      const replay = await findByClientKey(tx, input.clientKey);
      if (replay) {
        assertSameAdjustRequest(replay, input);
        return toRecord(replay);
      }
      const [sess] = await tx<
        {
          id: number;
          sessionNo: string;
          status: string;
          startedAt: Date | string | null;
          endedAt: Date | string | null;
          pausedSeconds: number | null;
          plannedMinutes: number;
          technicianId: number;
          techNo: string;
          techName: string;
          visitId: number;
        }[]
      >`
        SELECT s.id::int AS id, s.session_no, s.status, s.started_at, s.ended_at, s.paused_seconds, s.minutes::int AS planned_minutes,
               s.technician_id::int AS technician_id, t.tech_no, t.name AS tech_name, s.visit_id::int AS visit_id
        FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id
        WHERE s.id = ${input.sessionId} AND s.store_id = ${store}
        FOR SHARE OF s`;
      if (!sess) throw notFound('钟单不存在');
      if (sess.status !== 'done' || !sess.endedAt) {
        throw conflict('SESSION_NOT_DONE', `钟单 ${sess.sessionNo} 还没下钟，不能补录、也不能改时长：请先在钟房点「下钟」，再回来改`);
      }
      const orig = sessionMinutes(sess.startedAt ? new Date(sess.startedAt).toISOString() : null, new Date(sess.endedAt).toISOString(), new Date(sess.endedAt).toISOString(), sess.pausedSeconds ?? 0);
      if (orig !== 0) await assertOverrunAdjustable(tx, { id: sess.id, sessionNo: sess.sessionNo, plannedMinutes: sess.plannedMinutes, originalMinutes: orig }, input.adjustedMinutes);
      const [inserted] = await tx<{ id: number; createdAt: Date | string }[]>`
        INSERT INTO technician_session_duration_adjustments (store_id, session_id, original_minutes, adjusted_minutes, reason, client_key, adjusted_by)
        VALUES (${store}, ${sess.id}, ${orig}, ${input.adjustedMinutes}, ${input.reason}, ${input.clientKey}, ${ctx.actor.id})
        RETURNING id::int AS id, created_at`;
      await auditOp(tx, ctx, {
        action: 'tech_duration_adjusted',
        targetType: 'technician_session',
        targetId: sess.id,
        detail: {
          adjustmentId: inserted!.id,
          sessionNo: sess.sessionNo,
          technicianId: sess.technicianId,
          techNo: sess.techNo,
          techName: sess.techName,
          originalMinutes: orig,
          adjustedMinutes: input.adjustedMinutes,
          reason: input.reason,
          summary: `${orig === 0 ? '补录漏起钟钟单' : '改小超时钟单'} ${sess.sessionNo}（${sess.techNo} 号 ${sess.techName}）时长 ${orig} → ${input.adjustedMinutes} 分钟：${input.reason}`,
        },
      });
      return {
        id: inserted!.id,
        sessionId: sess.id,
        originalMinutes: orig,
        adjustedMinutes: input.adjustedMinutes,
        reason: input.reason,
        adjustedByName: ctx.actor.displayName,
        createdAt: new Date(inserted!.createdAt).toISOString(),
      };
    });
  } catch (error) {
    if (isUniqueViolation(error, 'technician_session_duration_adjustments_client_key_key')) {
      const prev = await findByClientKey(deps.sql, input.clientKey);
      if (prev) {
        assertSameAdjustRequest(prev, input);
        return toRecord(prev);
      }
      throw conflict('IDEMPOTENCY_CONFLICT', '同一个操作编号已用于另一笔时长补录，请刷新页面后重新提交');
    }
    throw error;
  }
}

const LookupQuery = z.object({
  clientKey: z.uuid('操作编号不正确'),
});

export function registerTechnicianDurationAdjustRoutes(app: FastifyInstance, deps: Deps) {
  const perf = guard('technician.performance');
  app.get('/api/technician-admin/duration-adjustments', { preHandler: perf }, async (req) => {
    const { c, today } = await reportClock(deps);
    const { from, to } = reportPeriod(req.query, today);
    return readSnapshot(deps.sql, (tx) => listAdjustable(tx, from, to, c));
  });
  app.get('/api/technician-admin/duration-adjustments/lookup', { preHandler: perf }, async (req): Promise<DurationAdjustLookup> => {
    const { clientKey } = parse(LookupQuery, req.query ?? {});
    const row = await findByClientKey(deps.sql, clientKey);
    return row ? { found: true, record: toRecord(row) } : { found: false, record: null };
  });
  app.post('/api/technician-admin/duration-adjustments', { preHandler: perf }, async (req) => adjustSessionDuration(deps, req.body, ctxOf(req)));
}

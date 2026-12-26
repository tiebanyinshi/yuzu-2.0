// 技师到房核对手牌（8.2.37，店主 2026-11-30《房态中心改造》5.2，docs/V8237_ROOM_CENTER.md 第 5 节）：
// 房态中心派出的钟（technician_sessions.tag_check）要技师到客人跟前自己填对客人的手牌号才开始计时。
// 与上钟同一把锁、同一套收尾（clockroom.ts 的 startSession）；对不上的另起事务记异常（room_tag_checks），前台在房态中心看到、标已处理。

import { z } from 'zod';
import { plannedEndIso } from '@shared/clockroom';
import { isLobbyBusinessType } from '@shared/room-center';
import { spaceLabel } from '@shared/spaces';
import type { Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { assertSessionRoom, closeStale, clockroomBoard, lockQueue, lockSession, logEvent } from './clockroom';
import { businessDate, lockVisits, runIdempotent, saveKey } from './frontdesk';
import { locateSession } from './locations';
import { logRoomEvent } from './room-center-core';
import { tagCodeInput } from './room-tag-guest';

/** 到房核对（8.2.37）：技师自己填的客人手牌号（页面不带入） */
export const ArriveInput = z.object({
  tagCode: tagCodeInput('请填写客人的手牌号'),
});

/**
 * 技师到房核对手牌（8.2.37，店主 2026-11-30《房态中心改造》5.2）：技师到了客人跟前，当面核对、自己填手牌号（页面不带入）。
 * 对上了：记一条核对记录，这一刻开始计时（与上钟同一套：先把客人已离店的旧钟收尾、技师不能还在别的钟上、记上钟、记位置）；
 * 对不上：不开始，另起一个事务记一条异常（前台、管理端看得到），回 409。计时时长规则不变，只是起点在核对通过的这一刻
 */
export async function arriveSession(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  await arriveCore(deps, id, raw, ctx);
  return clockroomBoard(deps.sql, deps);
}

/**
 * 包房终端 / 对客双 APK / 技师手机端到岗核对手牌上钟（docs/ROOM_TERMINAL.md、docs/TECH_MOBILE.md）：
 *   · 传 spaceId 时须为该房间/床位的钟；技师手机端不传 spaceId，仅核对本人技师与客人手牌；
 *   · 不要求到房核对的钟（钟房直接派进来的）在终端或手机端上同样先核对手牌再开始计时，核对记录照记；
 *   · 带 idempotency 时按「结果待确认」登记操作编号（仅在核对通过、真正上钟的事务里写编号，手牌不符不占号）。
 */
export interface TerminalArrive {
  spaceId?: number;
  technicianId: number;
  via?: 'terminal' | 'guest_massage' | 'mobile';
  byCardSwipe?: boolean;
  idempotency?: { key: string; requestHash: string };
  /** 同一事务内起钟成功后的附加写操作（审计、tech_mobile_events 等，确保与起钟同提交同回滚） */
  afterStartTx?: (tx: Tx, info: { sessionId: number; sessionNo: string; technicianId: number; tagCode: string; spaceId: number | null; today: string; at: Date }) => Promise<void>;
}

export interface ArriveResult {
  sessionId: number;
  sessionNo: string;
  technicianId: number;
  techNo: string;
  techName: string;
  itemName: string;
  tagCode: string;
  spaceLabel: string | null;
  startedAt: string;
  plannedEnd: string | null;
  replayed: boolean;
}

async function loadArriveSummary(deps: Deps, id: number, replayed: boolean): Promise<ArriveResult> {
  const [row] = await deps.sql<
    {
      id: number;
      sessionNo: string;
      technicianId: number;
      techNo: string;
      techName: string;
      itemName: string;
      tagCode: string;
      minutes: number;
      startedAt: Date | string | null;
      pausedAt: Date | string | null;
      pausedSeconds: number;
      spaceCode: string | null;
      spaceDisplayName: string | null;
      spaceBusinessType: string | null;
    }[]
  >`
    SELECT s.id::int AS id, s.session_no, s.technician_id::int AS technician_id,
           t.tech_no, t.name AS tech_name, i.name AS item_name, h.code AS tag_code,
           s.minutes::int AS minutes, s.started_at, s.paused_at, s.paused_seconds::int AS paused_seconds,
           coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_display_name, sp.business_type AS space_business_type
    FROM technician_sessions s
    JOIN technicians t ON t.id = s.technician_id
    JOIN service_items i ON i.id = s.item_id
    JOIN visits v ON v.id = s.visit_id
    JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN spaces sp ON sp.id = s.space_id
    WHERE s.id = ${id}`;
  if (!row) throw notFound('钟单不存在');
  const startedAt = row.startedAt ? new Date(row.startedAt).toISOString() : new Date().toISOString();
  const label = row.spaceCode ? (isLobbyBusinessType(row.spaceBusinessType ?? '') ? row.spaceCode : spaceLabel(row.spaceCode, row.spaceDisplayName ?? '')) : null;
  return {
    sessionId: row.id,
    sessionNo: row.sessionNo,
    technicianId: row.technicianId,
    techNo: row.techNo,
    techName: row.techName,
    itemName: row.itemName,
    tagCode: row.tagCode,
    spaceLabel: label,
    startedAt,
    plannedEnd: plannedEndIso({ startedAt, minutes: row.minutes, pausedSeconds: row.pausedSeconds, pausedAt: row.pausedAt }, Date.now()),
    replayed,
  };
}

export async function arriveCore(deps: Deps, id: number, raw: unknown, ctx: OpContext, terminal?: TerminalArrive, expectedSpaceId?: number): Promise<ArriveResult> {
  const { tagCode } = parse(ArriveInput, raw);
  const at = ctx.at ?? new Date();
  const idem = terminal?.idempotency;
  const via = terminal?.via ?? (terminal ? 'terminal' : undefined);
  // 与作废钟单（voidSession）同一顺序：先锁来访，再锁队列与钟单——核对记录引用来访（外键），不先锁来访会与作废互相等死
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM technician_sessions WHERE id = ${id}`;
  if (!peek) throw notFound('钟单不存在');
  let miss: { expected: string; session: { id: number; sessionNo: string; spaceId: number | null; visitId: number } } | null = null;
  let replayed = false;

  const execBody = async (tx: Tx): Promise<number> => {
    await lockVisits(tx, [Number(peek.visitId)]);
    await lockQueue(tx);
    const s = await lockSession(tx, id);
    if (!s) throw notFound('钟单不存在');
    assertSessionRoom(s, expectedSpaceId);
    if (Number(s.visitId) !== Number(peek.visitId)) throw conflict('SESSION_CHANGED', `钟单 ${s.sessionNo} 刚换了客人，请刷新后再核对`);
    if (terminal) {
      if (terminal.spaceId !== undefined && (s.spaceId === null || Number(s.spaceId) !== terminal.spaceId)) {
        throw conflict('SESSION_NOT_IN_ROOM', `钟单 ${s.sessionNo} 不是派到这间房的（可能刚换了房），请刷新`);
      }
      if (Number(s.technicianId) !== terminal.technicianId) {
        const msg =
          via === 'mobile'
            ? `钟单 ${s.sessionNo} 不是派给你的，只有本人可以操作上钟`
            : via === 'guest_massage'
              ? `输入的工号与钟单 ${s.sessionNo} 的指派技师不一致，请核对工号后重试`
              : `钟单 ${s.sessionNo} 不是派给这位技师的，请刷自己的工牌`;
        throw conflict('TECHNICIAN_MISMATCH', msg);
      }
    } else if (!s.tagCheck) throw conflict('TAG_CHECK_NOT_NEEDED', `钟单 ${s.sessionNo} 不用到房核对，请直接点「上钟」`);
    if (s.status !== 'waiting') throw conflict('SESSION_NOT_WAITING', `钟单 ${s.sessionNo} 已${s.status === 'serving' ? '上钟' : '结束'}，请刷新`);
    const [v] = await tx<{ status: string; visitNo: string; tagCode: string }[]>`
      SELECT v.status, v.visit_no, h.code AS tag_code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${s.visitId}`;
    if (v!.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${v!.visitNo} 已离店，不能再上钟`);
    if (v!.tagCode !== tagCode) {
      miss = { expected: v!.tagCode, session: s };
      return s.id;
    }
    await closeStale(tx, deps, s.technicianId, ctx.actor, at);
    const [other] = await tx<{ sessionNo: string }[]>`
      SELECT session_no FROM technician_sessions WHERE technician_id = ${s.technicianId} AND status = 'serving' AND id <> ${s.id}`;
    if (other) throw conflict('TECHNICIAN_BUSY', `这位技师还在钟单 ${other.sessionNo} 上，请先下钟`);
    await tx`
      INSERT INTO room_tag_checks (session_id, space_id, visit_id, expected_tag, entered_tag, ok, staff_id, at)
      VALUES (${s.id}, ${s.spaceId}, ${s.visitId}, ${v!.tagCode}, ${tagCode}, true, ${ctx.actor.id}, ${at})`;
    await tx`
      UPDATE technician_sessions
      SET status = 'serving',
          started_at = ${at},
          started_by = ${ctx.actor.id},
          tag_checked_at = ${s.tagCheck ? at : null},
          mobile_dispatch_status = CASE WHEN mobile_dispatch_status = 'pending' THEN 'accepted' ELSE mobile_dispatch_status END,
          mobile_accepted_at = CASE WHEN mobile_dispatch_status = 'pending' AND mobile_accepted_at IS NULL THEN ${at} ELSE mobile_accepted_at END,
          mobile_accepted_by = CASE WHEN mobile_dispatch_status = 'pending' AND mobile_accepted_by IS NULL THEN ${ctx.actor.id} ELSE mobile_accepted_by END
      WHERE id = ${s.id}`;
    const today = await businessDate(tx, deps, at);
    await logEvent(tx, {
      technicianId: s.technicianId,
      sessionId: s.id,
      kind: 'start',
      detail: {
        tagCheck: tagCode,
        ...(terminal ? { terminal: via === 'terminal', via, ...(terminal.byCardSwipe ? { byCardSwipe: true } : {}) } : {}),
      },
      staffId: ctx.actor.id,
      businessDate: today,
      at,
    });
    if (s.spaceId !== null) {
      const [t] = await tx<{ techNo: string; name: string }[]>`SELECT tech_no, name FROM technicians WHERE id = ${s.technicianId}`;
      await logRoomEvent(tx, {
        spaceId: s.spaceId,
        kind: 'tag_check',
        detail: {
          tag: tagCode,
          technician: `${t!.techNo} 号 ${t!.name}`,
          sessionNo: s.sessionNo,
          ok: true,
          ...(terminal ? { terminal: via === 'terminal', via, ...(terminal.byCardSwipe ? { byCardSwipe: true } : {}) } : {}),
        },
        staffId: ctx.actor.id,
        at,
      });
    }
    await locateSession(tx, s.id, 'session_start', { at, staffId: ctx.actor.id });
    if (terminal?.afterStartTx) {
      await terminal.afterStartTx(tx, {
        sessionId: s.id,
        sessionNo: s.sessionNo,
        technicianId: s.technicianId,
        tagCode,
        spaceId: s.spaceId,
        today,
        at,
      });
    }
    // 编号记在技师上，与钟房停牌、休假那几样同一类同一个口径（原来记钟单号，按编号查回时当技师号给了出去，Issue #976）
    if (idem) await saveKey(tx, idem.key, 'technician_state', idem.requestHash, Number(s.technicianId), ctx.actor.id);
    return s.id;
  };

  if (idem) {
    const r = await runIdempotent(deps, { key: idem.key, opType: 'technician_state', requestHash: idem.requestHash }, execBody);
    replayed = r.replayed;
  } else {
    await withTx(deps.sql, async (tx) => {
      await execBody(tx);
    });
  }

  if (miss) {
    const missed = miss as { expected: string; session: { id: number; sessionNo: string; spaceId: number | null; visitId: number } };
    // 对不上：不开始服务，异常单独记下（上面的事务没有改任何东西、也不占用操作编号）
    await deps.sql.begin(async (tx) => {
      await tx`
        INSERT INTO room_tag_checks (session_id, space_id, visit_id, expected_tag, entered_tag, ok, staff_id, at)
        VALUES (${missed.session.id}, ${missed.session.spaceId}, ${missed.session.visitId}, ${missed.expected}, ${tagCode}, false, ${ctx.actor.id}, ${at})`;
      await auditOp(tx, ctx, {
        action: 'clock_change',
        targetType: 'technician_session',
        targetId: missed.session.id,
        detail: { tagCheck: 'mismatch', sessionNo: missed.session.sessionNo, entered: tagCode, ...(via ? { via } : {}) },
        businessDate: await businessDate(tx, deps, at),
      });
    });
    throw conflict('TAG_MISMATCH', `手牌号对不上（填的是 ${tagCode}）：不能开始服务，已上报前台处理；请与客人再核对一次`);
  }
  return loadArriveSummary(deps, id, replayed);
}

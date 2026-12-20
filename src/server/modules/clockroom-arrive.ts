// 技师到房核对手牌（8.2.37，店主 2026-11-30《房态中心改造》5.2，docs/V8237_ROOM_CENTER.md 第 5 节）：
// 房态中心派出的钟（technician_sessions.tag_check）要技师到客人跟前自己填对客人的手牌号才开始计时。
// 与上钟同一把锁、同一套收尾（clockroom.ts 的 startSession）；对不上的另起事务记异常（room_tag_checks），前台在房态中心看到、标已处理。

import { z } from 'zod';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { parse } from '../lib/validate';
import { assertSessionRoom, closeStale, clockroomBoard, lockQueue, lockSession, logEvent } from './clockroom';
import { businessDate, lockVisits, setTxTimeouts } from './frontdesk';
import { locateSession } from './locations';
import { logRoomEvent } from './room-center-core';

/** 到房核对（8.2.37）：技师自己填的客人手牌号（页面不带入） */
export const ArriveInput = z.object({
  tagCode: z
    .string('请填写客人的手牌号')
    .transform((v) => normalizeTagCode(v))
    .pipe(z.string().min(1, '请填写客人的手牌号').regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）')),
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
 * 包房终端上钟（docs/ROOM_TERMINAL.md 第 3 节）也走这一套：终端那间房的钟、刷了工牌的那位技师，当面核对客人的手牌号；
 * 不要求到房核对的钟（钟房直接派进来的）在终端上同样先核对手牌再开始计时，核对记录照记。
 */
export interface TerminalArrive {
  spaceId: number;
  technicianId: number;
}

export async function arriveCore(deps: Deps, id: number, raw: unknown, ctx: OpContext, terminal?: TerminalArrive, expectedSpaceId?: number): Promise<void> {
  const { tagCode } = parse(ArriveInput, raw);
  const at = ctx.at ?? new Date();
  // 与作废钟单（voidSession）同一顺序：先锁来访，再锁队列与钟单——核对记录引用来访（外键），不先锁来访会与作废互相等死
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM technician_sessions WHERE id = ${id}`;
  if (!peek) throw notFound('钟单不存在');
  const miss = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockVisits(tx, [Number(peek.visitId)]);
    await lockQueue(tx);
    const s = await lockSession(tx, id);
    if (!s) throw notFound('钟单不存在');
    assertSessionRoom(s, expectedSpaceId);
    if (Number(s.visitId) !== Number(peek.visitId)) throw conflict('SESSION_CHANGED', `钟单 ${s.sessionNo} 刚换了客人，请刷新后再核对`);
    if (terminal) {
      if (s.spaceId === null || Number(s.spaceId) !== terminal.spaceId) throw conflict('SESSION_NOT_IN_ROOM', `钟单 ${s.sessionNo} 不是派到这间房的（可能刚换了房），请刷新`);
      if (Number(s.technicianId) !== terminal.technicianId) throw conflict('TECHNICIAN_MISMATCH', `钟单 ${s.sessionNo} 不是派给这位技师的，请刷自己的工牌`);
    } else if (!s.tagCheck) throw conflict('TAG_CHECK_NOT_NEEDED', `钟单 ${s.sessionNo} 不用到房核对，请直接点「上钟」`);
    if (s.status !== 'waiting') throw conflict('SESSION_NOT_WAITING', `钟单 ${s.sessionNo} 已${s.status === 'serving' ? '上钟' : '结束'}，请刷新`);
    const [v] = await tx<{ status: string; visitNo: string; tagCode: string }[]>`
      SELECT v.status, v.visit_no, h.code AS tag_code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${s.visitId}`;
    if (v!.status !== 'open') throw conflict('VISIT_CLOSED', `来访 ${v!.visitNo} 已离店，不能再上钟`);
    if (v!.tagCode !== tagCode) return { expected: v!.tagCode, session: s };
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
      detail: { tagCheck: tagCode, ...(terminal ? { terminal: true } : {}) },
      staffId: ctx.actor.id,
      businessDate: today,
      at,
    });
    if (s.spaceId !== null) {
      const [t] = await tx<{ techNo: string; name: string }[]>`SELECT tech_no, name FROM technicians WHERE id = ${s.technicianId}`;
      await logRoomEvent(tx, {
        spaceId: s.spaceId,
        kind: 'tag_check',
        detail: { tag: tagCode, technician: `${t!.techNo} 号 ${t!.name}`, sessionNo: s.sessionNo, ok: true, ...(terminal ? { terminal: true } : {}) },
        staffId: ctx.actor.id,
        at,
      });
    }
    await locateSession(tx, s.id, 'session_start', { at, staffId: ctx.actor.id });
    return null;
  });
  if (miss) {
    // 对不上：不开始服务，异常单独记下（上面的事务没有改任何东西）
    await deps.sql.begin(async (tx) => {
      await tx`
        INSERT INTO room_tag_checks (session_id, space_id, visit_id, expected_tag, entered_tag, ok, staff_id, at)
        VALUES (${miss.session.id}, ${miss.session.spaceId}, ${miss.session.visitId}, ${miss.expected}, ${tagCode}, false, ${ctx.actor.id}, ${at})`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'clock_change',
        targetType: 'technician_session',
        targetId: miss.session.id,
        detail: { tagCheck: 'mismatch', sessionNo: miss.session.sessionNo, entered: tagCode },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    });
    throw conflict('TAG_MISMATCH', `手牌号对不上（填的是 ${tagCode}）：不能开始服务，已上报前台处理；请与客人再核对一次`);
  }
}

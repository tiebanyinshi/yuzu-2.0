// 暂停计时（包房技师终端第 1 批，店主 2026-12-09 RT2，docs/ROOM_TERMINAL.md 第 4 节）：上钟中的钟单暂停、恢复。
// 暂停期间倒计时冻结：计划下钟顺延暂停的时长（technician_sessions.paused_at 正在暂停的起点 + paused_seconds 已结束的累计），
// 按分钟的技师提成不算暂停的时间（commission.ts 的 sessionMinutes 减掉 paused_seconds）。每一次暂停记一行 technician_session_pauses。
// 下钟、退钟、结账收尾、换工种时还在暂停的，先在同一个事务里结束这一次暂停（endPauseLocked），再改钟单的状态。
//
// 锁：与上钟、下钟同一顺序——技师队列 → 钟单一行（docs/LOCKING.md「钟房」）；暂停记录在钟单锁住以后写。

import type { Db, Tx } from '../db';
import type { Actor } from '../lib/context';
import { conflict } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';

/**
 * 钟单正在暂停的，结束这一次暂停（钟单已锁）：累计秒数加上这一段、清掉起点，暂停记录补上恢复时刻。
 * note 写明是谁结束的（终端点恢复为空）；resumeKey 是恢复的操作编号（自动结束的为空）。返回这一次暂停了几秒；没在暂停的什么都不做，返回 null
 */
export async function endPauseLocked(tx: Tx, sessionId: number, actor: Actor, at: Date, note: string, resumeKey: string | null = null): Promise<number | null> {
  const [s] = await tx<{ pausedAt: string | null }[]>`SELECT paused_at FROM technician_sessions WHERE id = ${sessionId}`;
  if (!s?.pausedAt) return null;
  const seconds = Math.max(0, Math.round((at.getTime() - new Date(s.pausedAt).getTime()) / 1000));
  await tx`UPDATE technician_sessions SET paused_seconds = paused_seconds + ${seconds}, paused_at = NULL WHERE id = ${sessionId}`;
  await tx`
    UPDATE technician_session_pauses SET resumed_at = greatest(${at}::timestamptz, paused_at), resumed_by = ${actor.id}, resume_key = ${resumeKey}, resume_note = ${note}
    WHERE session_id = ${sessionId} AND resumed_at IS NULL`;
  return seconds;
}

/** 开始暂停（已拿技师队列锁、已锁钟单，调用方核对过钟单在上钟中、属于这间房）：记起点与一行暂停记录 */
export async function startPauseLocked(
  tx: Tx,
  s: { id: number; sessionNo: string; status: string },
  input: { reason: string; clientKey: string; terminalId: number | null },
  actor: Actor,
  at: Date,
): Promise<void> {
  if (s.status !== 'serving') throw conflict('SESSION_NOT_SERVING', `钟单 ${s.sessionNo} 不在上钟中，不能暂停`);
  const [cur] = await tx<{ pausedAt: string | null }[]>`SELECT paused_at FROM technician_sessions WHERE id = ${s.id}`;
  if (cur?.pausedAt) throw conflict('ALREADY_PAUSED', `钟单 ${s.sessionNo} 已经在暂停中`);
  await tx`UPDATE technician_sessions SET paused_at = ${at} WHERE id = ${s.id}`;
  await tx`
    INSERT INTO technician_session_pauses (store_id, session_id, terminal_id, reason, paused_at, paused_by, pause_key)
    VALUES (${currentStoreId()}, ${s.id}, ${input.terminalId}, ${input.reason}, ${at}, ${actor.id}, ${input.clientKey})`;
}

/**
 * 包房终端暂停计时（迁移 990）：一张钟单到 at 为止暂停了多久（SQL 的 interval）——已结束的几次加上正在暂停的这一次。
 * 计划下钟 = 上钟 + 计划分钟 + 这一段；alias 是查询里钟单表的别名（没别名传空）
 */
export const pausedSql = (db: Db, at: Date, alias = '') => {
  const c = (col: string) => db(alias ? `${alias}.${col}` : col);
  return db`(make_interval(secs => ${c('paused_seconds')}) + CASE WHEN ${c('paused_at')} IS NULL THEN interval '0' ELSE greatest(${at}::timestamptz - ${c('paused_at')}, interval '0') END)`;
};

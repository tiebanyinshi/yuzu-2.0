// 泡池准备期（技师项目与提成 12.08 第 2 批，docs/TECH_COMMISSION_1208.md 第 5 节，TK12）：
//   · 泡池派钟带 prep：门店开着准备期时钟单先是「准备中」（待上钟），记下准备截止（派钟时刻 + 准备分钟：项目 → 区域 → 门店默认 10 分钟），
//     不计时、不计提成（提成按实际分钟，从上钟算起）；泡池选中回车或钟房、房态「上钟」= 确认到岗，才开始计时；
//   · 每分钟的任务：过了截止还没到岗的处理一次——再叫一次号提醒（主播报终端会念），按门店规则标迟到，或自动上钟（从截止那一刻起计时）；
//   · 过了截止才确认到岗的，规则是「提醒并标迟到」时也记迟到（任务没赶上那一分钟也不漏）。
// 加锁与上钟同一顺序（docs/LOCKING.md 第 12 节）：技师队列锁 → 钟单行。
// 标超时与「自动上钟」在同一个事务里（验收报的 pool-prep-autostart-lost-after-worker-interruption）：原来先提交超时标记、
// 再另开事务上钟，两步之间中断了，钟单留在准备中、又因为标过超时不再被扫到，永远漏上钟、漏计时。

import type { ClockroomRules } from '@shared/clockroom';
import { prepMinutesFor } from '@shared/clockroom';
import type { Sql, Tx } from '../db';
import type { Deps } from '../lib/context';
import { AppError } from '../lib/errors';
import { forEachStore, currentStoreId } from '../lib/store-context';
import { businessDate, setTxTimeouts } from './frontdesk';
import { loadClockroomRules, lockQueue, lockSession, logEvent, startLocked } from './clockroom';
import { recordCall, spokenRoom } from './clock-calls';
import { creatorActor } from './room-center-queue';
import { loadTechnicians } from './technicians';

/** 派钟时的准备截止：门店关了准备期为 null（照旧马上上钟） */
export async function prepDeadline(tx: Tx, rules: ClockroomRules, itemPrep: number | null, visitId: number, at: Date): Promise<Date | null> {
  if (!rules.prepEnabled) return null;
  const [v] = await tx<{ zone: 'male' | 'female' }[]>`SELECT zone FROM visits WHERE id = ${visitId}`;
  return new Date(at.getTime() + prepMinutesFor(rules, itemPrep, v?.zone ?? 'male') * 60_000);
}

/** 上钟（确认到岗）那一刻：过了准备截止、规则是「提醒并标迟到」的记迟到（调用方已锁这张钟单） */
export async function markPrepLateOnStart(tx: Tx, sessionId: number, at: Date) {
  const rules = await loadClockroomRules(tx);
  if (rules.prepOverdue !== 'late') return;
  await tx`UPDATE technician_sessions SET prep_late = true WHERE id = ${sessionId} AND prep_until IS NOT NULL AND prep_until < ${at} AND NOT prep_late`;
}

type Due = { id: number; prepUntil: string; createdBy: number };

/**
 * 处理一张过了截止的准备中钟单（一个事务）：标超时、记一笔；规则是「自动上钟」的在同一个事务里上钟。
 * 中断了整笔回滚（没标超时），下一分钟照样扫到重来；返回处理了没有
 */
async function handleOverdue(deps: Pick<Deps, 'sql' | 'config'>, d: Due, now: Date): Promise<boolean> {
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const rules = await loadClockroomRules(tx);
    await lockQueue(tx);
    const s = await lockSession(tx, d.id);
    if (!s || s.status !== 'waiting') return false;
    const [cur] = await tx<{ overdueAt: string | null; prepUntil: string | null; visitOpen: boolean; spaceCode: string | null; spaceName: string | null }[]>`
      SELECT s.prep_overdue_at AS overdue_at, s.prep_until, v.status = 'open' AS visit_open, coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_name
      FROM technician_sessions s JOIN visits v ON v.id = s.visit_id LEFT JOIN spaces sp ON sp.id = s.space_id WHERE s.id = ${d.id}`;
    if (!cur || cur.overdueAt !== null || !cur.prepUntil || new Date(cur.prepUntil) > now || !cur.visitOpen) return false;
    // 「自动上钟」只对不用到房核对手牌的钟（要核对的照旧等技师核对）
    const autoStart = rules.prepOverdue === 'start' && !(s.tagCheck && !s.tagCheckedAt);
    await tx`UPDATE technician_sessions SET prep_overdue_at = ${now}, prep_late = ${rules.prepOverdue === 'late'} WHERE id = ${d.id}`;
    const today = await businessDate(tx, deps as Deps, now);
    const staffId = Number(d.createdBy);
    await logEvent(tx, {
      technicianId: s.technicianId,
      sessionId: s.id,
      kind: 'call',
      detail: { reason: `准备超时：${autoStart ? '自动上钟' : rules.prepOverdue === 'late' ? '提醒并标迟到' : '提醒'}` },
      staffId,
      businessDate: today,
      at: now,
    });
    if (autoStart) {
      // 自动上钟：照「上钟」的核对与记法（startLocked），从截止那一刻起计时。上不了的（技师还在别的钟上、客人刚离店）
      // 只撤回上钟这一步（保存点），超时标记照记、留在准备中由人处理，不再重试；别的错误整笔回滚，下一分钟重来
      try {
        await tx.savepoint(async (sp) => startLocked(sp, deps as Deps, s, await creatorActor(sp, staffId), new Date(cur.prepUntil!)));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
      }
      return true;
    }
    const t = (await loadTechnicians(tx, [s.technicianId])).get(s.technicianId);
    const space = cur.spaceCode ? { code: cur.spaceCode, displayName: cur.spaceName } : null;
    if (t) await recordCall(tx, { technician: t, sessionId: s.id, kind: 'manual', position: null, room: spokenRoom(space), businessDate: today, staffId, at: now });
    return true;
  });
}

/** 每分钟的任务：各店过了准备截止、还没确认到岗的钟单 */
export async function sweepPrepOverdue(deps: Pick<Deps, 'sql' | 'config'>, now = new Date()): Promise<number> {
  let n = 0;
  await forEachStore(deps.sql as Sql, async () => {
    const due = await deps.sql<Due[]>`
      SELECT id, prep_until, created_by FROM technician_sessions
      WHERE status = 'waiting' AND prep_until IS NOT NULL AND prep_overdue_at IS NULL AND prep_until <= ${now} AND store_id = ${currentStoreId()}
      ORDER BY id LIMIT 200`;
    // 一张出错（整笔回滚、下一分钟重来）不耽误后面的；处理完再把第一个错误抛给任务记日志
    let failed: unknown = null;
    for (const d of due) {
      try {
        if (await handleOverdue(deps, d, now)) n += 1;
      } catch (e) {
        failed ??= e;
      }
    }
    if (failed !== null) throw failed;
  });
  return n;
}

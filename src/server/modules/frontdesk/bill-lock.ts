// 收银台「结账锁单」（8.3.27，店主 2026-12-03《发卡台与收银台优化 PRD》I04、D2；docs/CASHIER_V8326.md 第 6 节）。
//
//   · 锁：客人核对过预打单（F9 打单并锁单），把这次要结的几张手牌的账单锁住：锁着期间不能挂账（含点单、派钟、加收）、
//     转单（转出、转入）、作废明细、单项打折与撤下、改票种——核对过的账单不会再变；
//   · 解锁：有结账权限的收银员填原因解锁；8.3.31（D2）后台打开「解开结账锁单要经理授权」（billUnlockRequireAuth）以后，
//     值班经理以下的要当场授权（bill_unlock，授权核销在锁来访以后），默认不要；结账在锁来访以后自动解开（同一个事务）；
//     8.3.39：团队成员先离场时锁上的（team-leave.ts），解锁拒绝，只在最后一起结账时解开；
//   · 锁、解锁都带操作编号（bill_lock / bill_unlock），结果待确认照前台的做法；每张手牌各记一条审计（操作记录按来访读）；
//   · 外出改版 AW12、AW13（店主 2026-12-13）：锁着牌外出、满一张浴票没回来的，锁单就算处理了这一张浴票的超时提醒（overtime.ts
//     handleAwayOvertimeOnBillLock：写取消记录「锁单：外出满 N 小时未归」、那条提醒写处理结果）；锁单本身不变，门票照常跳档。
// 加锁顺序（docs/LOCKING.md 第 1 节）：来访（id 升序 FOR UPDATE，lockVisits）→ [解锁要授权时：授权凭据] → 改来访一行
//   → [锁单、外出满一张浴票的：这一张的超时提醒（FOR UPDATE）→ 写处理结果、取消记录]。不碰账单、手牌、会员。

import { z } from 'zod';
import { MAX_GROUP_CHECKOUT_VISITS } from '@shared/frontdesk';
import { can } from '@shared/permissions';
import { consumeBillUnlockGrant } from '../../auth/grants';
import { writeAudit } from '../../lib/audit';
import type { Tx } from '../../db';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, runIdempotent, saveKey } from './common';
import { handleAwayOvertimeOnBillLock } from './overtime';

/** 一次最多锁几张（与收银台大团上限对齐） */
const MAX_LOCK_VISITS = MAX_GROUP_CHECKOUT_VISITS;
const visitIdsField = z
  .array(z.number().int().positive())
  .min(1, '至少选一张手牌')
  .max(MAX_LOCK_VISITS, `一次最多 ${MAX_LOCK_VISITS} 张`)
  .transform((ids) => [...new Set(ids)].sort((a, b) => a - b));
const LockInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitIds: visitIdsField,
  reason: z.string().trim().max(60, '原因最多 60 个字').default(''),
});
const UnlockInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitIds: visitIdsField,
  reason: z.string().trim().min(2, '请写解锁原因（至少 2 个字），例如：客人加点、核对有误').max(60, '原因最多 60 个字'),
  /** 8.3.31：后台打开「解开结账锁单要经理授权」以后，值班经理以下的带当场授权的编号 */
  grantId: z.uuid('授权编号不正确').optional(),
});

/** 锁单：返回第一张的来访编号（页面按它查回、刷新这几张） */
export async function lockBills(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(LockInput, raw);
  const requestHash = hashRequest({ op: 'bill_lock', visitIds: input.visitIds, reason: input.reason });
  const { refId } = await runIdempotent(deps, { key: input.clientKey, opType: 'bill_lock', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visits = await lockVisits(tx, input.visitIds);
    for (const v of visits.values()) assertOpen(v);
    const all = [...visits.values()];
    const todo = all.filter((v) => !v.billLockedAt);
    const day = await businessDate(tx, deps, at);
    // AW12、AW13：外出满一张浴票没回来的，锁单就算处理了这一张的超时提醒；账单早就锁着（这一张浴票开始以前锁的）的也在这里处理
    const handled = new Map<number, number>();
    for (const v of all) {
      const hours = await handleAwayOvertimeOnBillLock(tx, v, { lockKey: input.clientKey, actorId: ctx.actor.id, at, date: day });
      if (hours) handled.set(v.id, hours);
    }
    if (todo.length === 0 && handled.size === 0) throw conflict('BILL_ALREADY_LOCKED', '这几张手牌的账单已经锁着了，请刷新');
    if (todo.length) {
      await tx`
        UPDATE visits SET bill_locked_at = ${at}, bill_locked_by = ${ctx.actor.id}, bill_lock_reason = ${input.reason || null}
        WHERE id IN ${tx(todo.map((v) => v.id))}`;
    }
    const refId = input.visitIds[0]!;
    await saveKey(tx, input.clientKey, 'bill_lock', requestHash, refId, ctx.actor.id);
    for (const v of all) {
      const overtimeHandledHours = handled.get(v.id);
      const locked = !v.billLockedAt;
      if (!locked && !overtimeHandledHours) continue;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        // 账单早就锁着、这次只处理了外出满一张浴票的提醒：记成「超时提醒处理了」
        action: locked ? 'frontdesk_bill_locked' : 'overtime_reminder_dismissed',
        targetType: 'visit',
        targetId: v.id,
        detail: locked
          ? { visitNo: v.visitNo, reason: input.reason, visitIds: input.visitIds, ...(overtimeHandledHours ? { overtimeHandledHours } : {}) }
          : { visitNo: v.visitNo, hours: overtimeHandledHours, reason: `锁单：外出满 ${overtimeHandledHours} 小时未归`, byBillLock: true },
        ip: ctx.ip,
        businessDate: day,
      });
    }
    return refId;
  });
  return refId;
}

/** 解锁：返回第一张的来访编号 */
export async function unlockBills(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(UnlockInput, raw);
  // 不带授权的旧请求摘要照旧（升级前没收到结果的原样重提对得上）
  const requestHash = hashRequest({ op: 'bill_unlock', visitIds: input.visitIds, reason: input.reason, ...(input.grantId ? { grantId: input.grantId } : {}) });
  const { refId } = await runIdempotent(deps, { key: input.clientKey, opType: 'bill_unlock', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visits = await lockVisits(tx, input.visitIds);
    for (const v of visits.values()) assertOpen(v);
    const todo = [...visits.values()].filter((v) => v.billLockedAt);
    if (todo.length === 0) throw conflict('NOT_BILL_LOCKED', '这几张手牌的账单没有锁着（可能刚结账或已被别人解锁），请刷新');
    // 8.3.39：先离场的团队成员不解锁（门票已计到离场那一刻，账单不能再改；最后一起结账时自动解开）
    await assertNotTeamLeft(
      tx,
      todo.map((v) => v.id),
    );
    // 8.3.31 D2：开关打开以后值班经理以下的要当场授权（来访锁之后核销）
    let approval: { approverId: number; approverName: string } | null = null;
    if ((await loadFrontdeskRules(tx)).billUnlockRequireAuth && !can(ctx.actor, 'auth.discount')) {
      if (!input.grantId) throw unprocessable('BILL_UNLOCK_AUTH_REQUIRED', '解开结账锁单要值班经理、店总或店主当场授权');
      approval = await consumeBillUnlockGrant(tx, { grantId: input.grantId, actor: ctx.actor, visitIds: input.visitIds, usedRef: `bill_unlock:${input.clientKey}` });
    }
    await tx`UPDATE visits SET bill_locked_at = NULL, bill_locked_by = NULL, bill_lock_reason = NULL WHERE id IN ${tx(todo.map((v) => v.id))}`;
    const refId = input.visitIds[0]!;
    await saveKey(tx, input.clientKey, 'bill_unlock', requestHash, refId, ctx.actor.id);
    const day = await businessDate(tx, deps, at);
    for (const v of todo) {
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_bill_unlocked',
        targetType: 'visit',
        targetId: v.id,
        detail: {
          visitNo: v.visitNo,
          reason: input.reason,
          kind: 'manual',
          visitIds: input.visitIds,
          ...(approval ? { approverId: approval.approverId, approverName: approval.approverName } : {}),
        },
        ip: ctx.ip,
        businessDate: day,
      });
    }
    return refId;
  });
  return refId;
}

/** 账单解锁时：先离场的（团员离场、代付离场）不解锁（最后一起结账时自动解开）。调用方已锁来访 */
export async function assertNotTeamLeft(tx: Tx, visitIds: number[]) {
  if (visitIds.length === 0) return;
  const [left] = await tx<{ tagCode: string }[]>`
    SELECT h.code AS tag_code FROM visits v JOIN hand_tags h ON h.id = v.tag_id
    WHERE v.id IN ${tx(visitIds)} AND v.team_left_at IS NOT NULL ORDER BY h.code LIMIT 1`;
  if (left) throw conflict('TEAM_LEFT', `手牌 ${left.tagCode} 的客人已经先离场（团员离场或代付离场），账单不能再改；最后一起结账时自动解开`);
}

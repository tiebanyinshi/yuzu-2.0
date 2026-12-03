// 收银台「结账锁单」（8.3.27，店主 2026-12-03《发卡台与收银台优化 PRD》I04、D2；docs/CASHIER_V8326.md 第 6 节）。
//
//   · 锁：客人核对过预打单（F9 打单并锁单），把这次要结的几张手牌的账单锁住：锁着期间不能挂账（含点单、派钟、加收）、
//     转单（转出、转入）、作废明细、单项打折与撤下、改票种——核对过的账单不会再变；
//   · 解锁：有结账权限的收银员填原因解锁（D2：要不要经理授权的开关 billUnlockRequireAuth 与快捷授权一起在 I17 做，默认不要）；
//     结账在锁来访以后自动解开（同一个事务）；
//   · 锁、解锁都带操作编号（bill_lock / bill_unlock），结果待确认照前台的做法；每张手牌各记一条审计（操作记录按来访读）。
// 加锁顺序（docs/LOCKING.md 第 1 节）：来访（id 升序 FOR UPDATE，lockVisits）→ 改来访一行。不碰账单、手牌、会员。

import { z } from 'zod';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './common';

/** 一次最多锁几张（与批量取手牌详情、收银台一组的上限一致） */
const MAX_LOCK_VISITS = 30;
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
});

/** 锁单：返回第一张的来访编号（页面按它查回、刷新这几张） */
export async function lockBills(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(LockInput, raw);
  const requestHash = hashRequest({ op: 'bill_lock', visitIds: input.visitIds, reason: input.reason });
  const { refId } = await runIdempotent(deps, { key: input.clientKey, opType: 'bill_lock', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visits = await lockVisits(tx, input.visitIds);
    for (const v of visits.values()) assertOpen(v);
    const todo = [...visits.values()].filter((v) => !v.billLockedAt);
    if (todo.length === 0) throw conflict('BILL_ALREADY_LOCKED', '这几张手牌的账单已经锁着了，请刷新');
    const ids = todo.map((v) => v.id);
    await tx`
      UPDATE visits SET bill_locked_at = ${at}, bill_locked_by = ${ctx.actor.id}, bill_lock_reason = ${input.reason || null}
      WHERE id IN ${tx(ids)}`;
    const refId = input.visitIds[0]!;
    await saveKey(tx, input.clientKey, 'bill_lock', requestHash, refId, ctx.actor.id);
    const day = await businessDate(tx, deps, at);
    for (const v of todo) {
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_bill_locked',
        targetType: 'visit',
        targetId: v.id,
        detail: { visitNo: v.visitNo, reason: input.reason, visitIds: input.visitIds },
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
  const requestHash = hashRequest({ op: 'bill_unlock', visitIds: input.visitIds, reason: input.reason });
  const { refId } = await runIdempotent(deps, { key: input.clientKey, opType: 'bill_unlock', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visits = await lockVisits(tx, input.visitIds);
    for (const v of visits.values()) assertOpen(v);
    const todo = [...visits.values()].filter((v) => v.billLockedAt);
    if (todo.length === 0) throw conflict('NOT_BILL_LOCKED', '这几张手牌的账单没有锁着（可能刚结账或已被别人解锁），请刷新');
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
        detail: { visitNo: v.visitNo, reason: input.reason, kind: 'manual', visitIds: input.visitIds },
        ip: ctx.ip,
        businessDate: day,
      });
    }
    return refId;
  });
  return refId;
}

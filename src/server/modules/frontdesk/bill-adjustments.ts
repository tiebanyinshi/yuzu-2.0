// 收银台「整单调整」（8.3.30，店主 2026-12-03《发卡台与收银台优化 PRD》I17；docs/CASHIER_V8326.md 第 13 节）：
//   · 整单打折、整单减免（含抹零）记成一条，挂在这次一起结的几张手牌上；记的时候经理当场授权（核销 checkout_discount 授权，
//     授权的手牌与金额要与这一条一致），结账时按它记一笔「优惠」，不再另要授权；
//   · 结账前，记的人自己（或有更正权限的人）能撤销，要写原因；同一张手牌同时只有一条有效的；
//   · 记、撤销都带操作编号（bill_adjustment / bill_adjustment_revoke），结果待确认照前台的做法。
// 锁：来访（id 升序 FOR UPDATE）→ 与这几张有交叉的有效调整（FOR UPDATE）→ 授权；撤销：来访 → 这一条。结账：来访 → 账单 → … → 这一条（与授权同一个位置）。

// 整单打折的金额与收银台页面共用一份算法（收银台抢救 2026-12-05）
import { discountAmountOf } from '@shared/bill-adjust';
import { z } from 'zod';
import { can, type Duty, type Role } from '@shared/permissions';
import { sortedVisitIds } from '@shared/grants';
import { MAX_GROUP_CHECKOUT_VISITS, type BillAdjustmentView } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { assertCashierDiscountApprover, consumeDiscountGrant } from '../../auth/grants';
import { subjectOf } from '../../auth/role-permissions';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './common';
import { computeVisitDiscountPool } from './discount-pool';

const cents = (what: string) => z.number(`${what}应为整数（分）`).int(`${what}应为整数（分）`).positive(`${what}要大于 0`).max(100_000_000, `${what}太大了`);

export const CreateAdjustmentInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitIds: z.array(z.number().int().positive(), '请选择手牌').min(1, '请选择手牌').max(MAX_GROUP_CHECKOUT_VISITS, `一次最多 ${MAX_GROUP_CHECKOUT_VISITS} 张手牌`),
  kind: z.enum(['bill_discount', 'bill_waiver'], '调整的方式应为整单打折或整单减免'),
  /** 整单打折：收原价的万分之几（9000 = 九折）；减免不填 */
  rateBp: z.number().int().min(1, '折扣不对').max(9999, '折扣不对').nullable().default(null),
  /** 员工看到的应收（分，已扣单项打折） */
  base: cents('应收'),
  amount: cents('减免金额'),
  grantId: z.uuid('整单打折、减免要请有授权权限的部门负责人、总经办成员或总裁当场授权'),
  massageGift: z.boolean().optional(),
});

export const RevokeAdjustmentInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  reason: z.string().trim().min(2, '请写撤销原因（至少 2 个字）').max(60, '原因最多 60 个字'),
});

type Row = {
  id: number;
  visitId: number;
  visitIds: number[];
  kind: 'bill_discount' | 'bill_waiver';
  rateBp: number | null;
  baseCents: number;
  amountCents: number;
  reason: string;
  status: 'active' | 'revoked' | 'applied';
  operatorId: number;
  approvedBy: number;
  grantId: string;
};

/** 记一条整单调整：返回挂的那张来访（一起结的几张里来访编号最小的一张） */
export async function createAdjustment(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(CreateAdjustmentInput, raw);
  const ids = sortedVisitIds(input.visitIds);
  if (input.amount >= input.base) throw unprocessable('ADJUSTMENT_TOO_MUCH', '减免不能比应收还多；整单免掉在 F4 敲「免单」');
  if (input.kind === 'bill_discount') {
    if (input.rateBp === null) throw unprocessable('ADJUSTMENT_RATE', '整单打折要写几折');
    if (discountAmountOf(input.base, input.rateBp) !== input.amount) throw unprocessable('ADJUSTMENT_RATE', '折扣与金额对不上，请刷新后重新打折');
  } else if (input.rateBp !== null) throw unprocessable('ADJUSTMENT_RATE', '整单减免不用写折扣');
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'bill_adjustment', ...payload, visitIds: ids });
  const { refId } = await runIdempotent(deps, { key, opType: 'bill_adjustment', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visits = await lockVisits(tx, ids);
    for (const v of visits.values()) assertOpen(v);
    // 锁顺序（docs/LOCKING.md §1）：来访（id 升序）→ 账单（id 升序共享锁）→ 有效整单调整 → 当场授权凭据
    const billIds = [...visits.values()].map((v) => v.billId).sort((a, b) => a - b);
    await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR SHARE`;
    const clash = await tx<{ id: number; reason: string }[]>`
      SELECT id, reason FROM visit_bill_adjustments WHERE status = 'active' AND visit_ids && ${ids}::bigint[] ORDER BY id FOR UPDATE`;
    if (clash.length) throw conflict('ADJUSTMENT_EXISTS', `这几张手牌已经有整单调整（${clash[0]!.reason}），先撤销那一条再记`);
    const { pool } = await computeVisitDiscountPool(tx, deps.config.timezone, ids, at, {
      includeBillAdjustments: false,
      ...(input.massageGift === false ? { massageGift: false } : {}),
    });
    if (pool.baseCents <= 0) throw unprocessable('DISCOUNT_BASE_ZERO', '这几张手牌没有可人工优惠的原价消费，不能记整单调整');
    const totalManualDiscountCents = pool.lineUsedCents + pool.ticketUsedCents + input.amount;
    if (totalManualDiscountCents > pool.baseCents) {
      throw unprocessable('DISCOUNT_EXCEEDS_BASE', `本单累计人工优惠 ${formatYuan(totalManualDiscountCents)} 超过了可人工优惠原价总额 ${formatYuan(pool.baseCents)}，请先核对已有单项/门票折扣后再记`, {
        baseCents: pool.baseCents,
        totalManualDiscountCents,
      });
    }
    const g = await consumeDiscountGrant(tx, {
      grantId: input.grantId,
      actor: ctx.actor,
      visitIds: ids,
      amount: input.amount,
      baseCents: pool.baseCents,
      totalManualDiscountCents,
      usedRef: `adjustment:${key}`,
    });
    const date = await businessDate(tx, deps, at);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO visit_bill_adjustments (visit_id, visit_ids, kind, rate_bp, base_cents, amount_cents, reason, operator_id, approved_by, grant_id, client_key, business_date, created_at)
      VALUES (${ids[0]!}, ${ids}::bigint[], ${input.kind}, ${input.rateBp}, ${input.base}, ${input.amount}, ${g.reason}, ${ctx.actor.id}, ${g.approverId}, ${input.grantId},
              ${key}, ${date}, ${at})
      RETURNING id`;
    await saveKey(tx, key, 'bill_adjustment', requestHash, ids[0]!, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_bill_adjustment',
      targetType: 'visit',
      targetId: ids[0]!,
      detail: { adjustmentId: row!.id, visitIds: ids, kind: input.kind, rateBp: input.rateBp, base: input.base, amount: input.amount, reason: g.reason, approverId: g.approverId },
      ip: ctx.ip,
      businessDate: date,
    });
    return ids[0]!;
  });
  return refId;
}

/** 撤销一条整单调整（结账前；记的人自己，或有更正权限的人）：返回挂的那张来访 */
export async function revokeAdjustment(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(RevokeAdjustmentInput, raw);
  const [peek] = await deps.sql<{ visitIds: number[] }[]>`SELECT visit_ids FROM visit_bill_adjustments WHERE id = ${id}`;
  if (!peek) throw notFound('这条整单调整不存在');
  const requestHash = hashRequest({ op: 'bill_adjustment_revoke', id, reason: input.reason });
  const { refId } = await runIdempotent(deps, { key: input.clientKey, opType: 'bill_adjustment_revoke', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    // 别家店的（来访对不上）在这里按不存在拒
    await lockVisits(tx, peek.visitIds.map(Number));
    const [a] = await tx<Row[]>`SELECT * FROM visit_bill_adjustments WHERE id = ${id} FOR UPDATE`;
    if (a!.status !== 'active') throw conflict('ADJUSTMENT_CLOSED', a!.status === 'applied' ? '这条整单调整已经结账，不能撤销；要改走反结账或退款单' : '这条整单调整已经撤销了，请刷新');
    if (Number(a!.operatorId) !== ctx.actor.id && !can(ctx.actor, 'frontdesk.correct')) {
      throw forbidden('只有记这一笔的人或值班经理以上能撤销');
    }
    await tx`
      UPDATE visit_bill_adjustments SET status = 'revoked', revoked_by = ${ctx.actor.id}, revoked_at = ${at}, revoke_reason = ${input.reason}
      WHERE id = ${id}`;
    const visitId = Number(a!.visitId);
    await saveKey(tx, input.clientKey, 'bill_adjustment_revoke', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_bill_adjustment_revoke',
      targetType: 'visit',
      targetId: visitId,
      detail: { adjustmentId: id, visitIds: a!.visitIds.map(Number), amount: Number(a!.amountCents), reason: input.reason },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    return visitId;
  });
  return refId;
}

/** 与这几张手牌有交叉的有效整单调整（收银台核对、结账预览用；按 id 排） */
export async function activeAdjustmentsOf(db: Db, visitIds: number[]): Promise<BillAdjustmentView[]> {
  if (!visitIds.length) return [];
  const rows = await db<(Row & { createdAt: string; operatorName: string; approverName: string })[]>`
    SELECT a.*, o.display_name AS operator_name, p.display_name AS approver_name
    FROM visit_bill_adjustments a JOIN staff o ON o.id = a.operator_id JOIN staff p ON p.id = a.approved_by
    WHERE a.status = 'active' AND a.visit_ids && ${visitIds}::bigint[] ORDER BY a.id`;
  return rows.map((r) => ({
    id: Number(r.id),
    visitIds: r.visitIds.map(Number),
    kind: r.kind,
    rateBp: r.rateBp === null ? null : Number(r.rateBp),
    base: Number(r.baseCents),
    amount: Number(r.amountCents),
    reason: r.reason,
    operatorId: Number(r.operatorId),
    operatorName: r.operatorName,
    approverName: r.approverName,
    createdAt: r.createdAt,
  }));
}

/**
 * 结账时（锁来访、账单以后，与核销授权同一个位置）：与这几张有交叉的有效整单调整必须正好是收款里带的那一条、覆盖的正好是这几张、金额一致；
 * 返回授权人与原因（记那一笔「优惠」用），结账单建好以后用 markApplied 记上结账单
 */
export async function takeAdjustment(
  tx: Tx,
  a: { visitIds: number[]; adjustmentId: number | null; amount: number | null; baseCents: number; totalManualDiscountCents: number },
): Promise<{ adjustmentId: number; approverId: number; approverName: string; reason: string; grantId: string; rateBp: number | null; base: number } | null> {
  const ids = sortedVisitIds(a.visitIds);
  const rows = await tx<(Row & { approverName: string })[]>`
    SELECT a.*, p.display_name AS approver_name FROM visit_bill_adjustments a JOIN staff p ON p.id = a.approved_by
    WHERE a.status = 'active' AND a.visit_ids && ${ids}::bigint[] ORDER BY a.id FOR UPDATE OF a`;
  const used = a.adjustmentId === null ? null : (rows.find((r) => Number(r.id) === a.adjustmentId) ?? null);
  const other = rows.find((r) => Number(r.id) !== a.adjustmentId);
  if (other) {
    throw conflict('ADJUSTMENT_PENDING', `这几张手牌有一条整单调整（${other.reason}，${formatYuan(Number(other.amountCents))}）没算进这次收款，请刷新后重新核对，或先撤销它`);
  }
  if (a.adjustmentId === null) return null;
  if (!used) throw conflict('ADJUSTMENT_CLOSED', '这条整单调整已经撤销或结过账了，请刷新后重新核对');
  const scope = used.visitIds.map(Number);
  if (scope.length !== ids.length || scope.some((id, i) => id !== ids[i])) {
    throw conflict('ADJUSTMENT_SCOPE', '整单调整是按另外几张手牌一起记的，这次结的不一样；请先撤销它，按这次要结的重新记');
  }
  if (Number(used.amountCents) !== a.amount) throw conflict('ADJUSTMENT_SCOPE', `整单调整是 ${formatYuan(Number(used.amountCents))}，与这次收款的优惠不一致，请刷新后重新核对`);
  // 2026-12-27 WCP 四层级 + 统一池双封顶：结账时按扣除同享券/会员折扣后的最终基数、全组累计人工优惠与授权人此刻权限/限额复核
  const [approver] = await tx<{ role: Role; duties: Duty[] | null; position: unknown; permissionAdjust: unknown; active: boolean }[]>`
    SELECT role, duties, position, permission_adjust, active FROM staff WHERE id = ${used.approvedBy}`;
  if (!approver || !approver.active || !can(await subjectOf(tx, approver), 'auth.discount')) {
    throw unprocessable('GRANT_INVALID', `整单调整的授权人「${used.approverName}」已停用或已无优惠授权权限，请撤销后重新授权`);
  }
  await assertCashierDiscountApprover(
    tx,
    { displayName: used.approverName, role: approver.role, position: approver.position },
    { baseCents: a.baseCents, totalManualDiscountCents: a.totalManualDiscountCents, status: 422, code: 'COMP_LIMIT_EXCEEDED' },
  );
  return {
    adjustmentId: Number(used.id),
    approverId: Number(used.approvedBy),
    approverName: used.approverName,
    reason: used.reason,
    grantId: used.grantId,
    rateBp: used.rateBp === null ? null : Number(used.rateBp),
    base: Number(used.baseCents),
  };
}

export async function markAdjustmentApplied(tx: Tx, adjustmentId: number, checkoutId: number): Promise<void> {
  await tx`UPDATE visit_bill_adjustments SET status = 'applied', checkout_id = ${checkoutId} WHERE id = ${adjustmentId}`;
}

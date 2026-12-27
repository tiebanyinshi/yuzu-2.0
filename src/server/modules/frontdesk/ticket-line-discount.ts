// 门票打折 / 赠送 / 改价（8.3.32，店主 2026-12-03《发卡台与收银台优化 PRD》I16；docs/CASHIER_V8326.md 第 17 节）：
//   · 收银台选中门票按 →：除了降一档、改票种，还能打折、赠送、改价、恢复原价，要写原因。店主 2026-12-04 CQ7：门票打折的下限不按岗位设，
//     8.3.45 起有结账权限的写原因就打、不用当场授权（经办人那一档照记，下限记 0 = 不限；明细的单项打折照旧按岗位下限）；一位客人的门票同时只有一条有效的打折，改折扣 = 撤下原来的、记一条新的（同一个事务）；
//   · 门票在结账前不是账单上的一行，打的折记在 visit_ticket_adjustments；核对、详情按此刻的门票算（shared/ticket-discount 的 ticketDiscountNow）；
//     结账时门票挂上账单以后，在同一个事务里照着记成那一行的单项折扣（bill_line_discounts），这一条记成已结账；
//     日结、对账、部门营业额、退款单的上限都照单项打折走，不另算；
//   · 打过折的门票不再用券、次卡、会员折扣（与单项打折一样不打折上折）；
//   · 改价绑定改价那一刻的门票原价：门票跳档、降档、换了票种，结账时拒绝（TICKET_DISCOUNT_STALE），要恢复原价再重新改；
//   · 反结账：门票那一行作废，打折回到有效（迁移 810 的保护触发器只在反结账的事务里放行），重新结账时再记一次；
//   · 打、撤都带操作编号（ticket_discount / ticket_discount_revoke），结果待确认照前台的做法。
// 加锁顺序（docs/LOCKING.md 第 1 节）：来访（FOR UPDATE）→ 这位客人有效的那条门票打折（FOR UPDATE）。不碰账单、手牌、会员；
// 结账在来访、账单的锁里读、记，不另加锁（打、撤都先锁来访，与结账排队）。

import { z } from 'zod';
import { approverTiersLabel, discountedAmount, effectiveDiscountRateText, rateLabel, tierCapLabel, WCP_DISCOUNT_TIER_SHORT_LABELS, wcpDiscountTierOf, withinTierCap } from '@shared/line-discount';
import { formatYuan } from '@shared/money';
import { ticketDiscountNow, type TicketDiscountMode, type TicketDiscountView } from '@shared/ticket-discount';
import { consumeTicketLineDiscountGrant } from '../../auth/grants';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { derivedKey } from '../../lib/derived-key';
import { badRequest, conflict, notFound, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { dealCoverOfVisit } from '../group-deal';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, runIdempotent, saveKey } from './common';
import { computeVisitDiscountPool } from './discount-pool';
import { visitTicket } from './tickets';

const DiscountInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    /** 页面看到的门票原价（与服务端此刻算出的不一致时拒绝，免得跳档以后按旧价打） */
    expectedAmount: z.number().int().min(1, '门票原价不正确'),
    /** 按折扣：收原价的百分之几（80 = 八折，0 = 赠送） */
    rate: z.number('折扣不正确').int('折扣是 0–99 的整数（80 = 八折）').min(0, '折扣不能小于 0').max(99, '折扣最多 99（= 九九折）').optional(),
    /** 改价：门票收多少（分；0 = 赠送） */
    finalAmount: z.number('折后价不正确').int('折后价要以分为单位的整数').min(0, '折后价不能为负').optional(),
    reason: z.string('请写打折的原因').trim().min(2, '请写打折的原因（至少 2 个字）').max(64, '原因最多 64 字'),
    /** 2026-12-27 WCP-D4：门票打折 / 改价 / 赠送并入每单统一总额池，超过经办人层级双封顶时须带当场授权编号 */
    grantId: z.uuid('授权编号不正确').optional(),
  })
  .refine((v) => (v.rate === undefined) !== (v.finalAmount === undefined), '请填折扣或折后价（二选一）');

const RevokeInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 页面看到的那一条（已经换成别的了就拒绝） */
  adjustmentId: z.number().int().positive('这条门票打折不正确'),
  reason: z.string('请写恢复原价的原因').trim().min(2, '请写恢复原价的原因（至少 2 个字）').max(60, '原因最多 60 个字'),
});

interface DiscountRow {
  id: number;
  visitId: number;
  kind: 'discount' | 'comp' | 'override_price';
  discountMode: TicketDiscountMode;
  rateBp: number | null;
  listAmountCents: number;
  discountAmountCents: number;
  reason: string;
  tier: string;
  floorPct: number;
  operatorId: number;
  approvedBy: number | null;
  grantId: string | null;
  clientKey: string;
  byName: string;
  approvedByName: string | null;
  createdAt: string;
}

/** 这几位客人门票上有效的打折（每人最多一条），按来访编号 */
export async function ticketDiscountsOf(db: Db, visitIds: number[]): Promise<Map<number, DiscountRow>> {
  if (visitIds.length === 0) return new Map();
  const rows = await db<DiscountRow[]>`
    SELECT a.id, a.visit_id, a.kind, a.discount_mode, a.rate_bp, a.list_amount_cents, a.discount_amount_cents, a.reason, a.tier, a.floor_pct,
           a.operator_id, a.approved_by, a.grant_id, a.client_key, s.display_name AS by_name, ap.display_name AS approved_by_name, a.created_at
    FROM visit_ticket_adjustments a JOIN staff s ON s.id = a.operator_id LEFT JOIN staff ap ON ap.id = a.approved_by
    WHERE a.visit_id IN ${db(visitIds)} AND a.kind <> 'downgrade_tier' AND a.status = 'active'`;
  return new Map(rows.map((r) => [Number(r.visitId), r]));
}

const rateOf = (r: Pick<DiscountRow, 'rateBp'>) => (r.rateBp === null ? null : Math.round(Number(r.rateBp) / 100));
const fixedOf = (r: Pick<DiscountRow, 'discountMode' | 'listAmountCents' | 'discountAmountCents'>) => (r.discountMode === 'fixed' ? Number(r.listAmountCents) - Number(r.discountAmountCents) : null);

/** 门票上的打折按此刻的门票原价给页面看 */
export function ticketDiscountView(r: DiscountRow, amount: number): TicketDiscountView {
  const base = { mode: r.discountMode, rate: rateOf(r), listAmount: Number(r.listAmountCents), fixedAmount: fixedOf(r) };
  return {
    id: Number(r.id),
    ...base,
    ...ticketDiscountNow(base, amount),
    reason: r.reason,
    operatorId: Number(r.operatorId),
    byName: r.byName,
    approvedByName: r.approvedByName,
    at: new Date(r.createdAt).toISOString(),
  };
}

/** 详情：在店客人的门票带上有效的那条打折（按此刻的门票算）；离店的已经记成那一行的单项折扣，不再带 */
export async function withTicketDiscount<T extends { amount: number }>(db: Db, visitId: number, open: boolean, ticket: T | null): Promise<(T & { discount: TicketDiscountView | null }) | null> {
  if (!ticket) return null;
  const row = open ? (await ticketDiscountsOf(db, [visitId])).get(visitId) : undefined;
  return { ...ticket, discount: row ? ticketDiscountView(row, ticket.amount) : null };
}

/** 打折、赠送或改价（改成另一个也走这里）：返回这位客人的来访编号 */
export async function discountTicket(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(DiscountInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'ticket_discount', visitId, ...payload });
  const { refId } = await runIdempotent(deps, { key, opType: 'ticket_discount', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId);
    if (!visit) throw notFound('来访记录不存在');
    assertOpen(visit);
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    const tagCode = tag?.code ?? '';
    assertBillUnlocked(visit, tagCode);
    const day = await businessDate(tx, deps, at);
    const ticket = await visitTicket(tx, visitId, at, day, deps.config.timezone);
    if (!ticket) throw conflict('TICKET_REQUIRED', `手牌 ${tagCode} 还没选票种，先选票种再打折`);
    // 店主 2026-12-11 TD10：团队套餐含门票的，门票按成交价收，不能再打折
    const deal = await dealCoverOfVisit(tx, visit);
    if (deal?.ticket) throw unprocessable('GROUP_DEAL_NO_DISCOUNT', `手牌 ${tagCode} 的门票在团队「${deal.teamName}」的套餐内，按成交价收，不能再打折`);
    const listAmount = ticket.amount;
    if (listAmount <= 0) throw conflict('TICKET_FREE', `手牌 ${tagCode} 的门票不收钱，不用打折`);
    if (listAmount !== input.expectedAmount) {
      throw conflict('TICKET_CHANGED', `手牌 ${tagCode} 的门票此刻是 ${formatYuan(listAmount)}（可能刚跳档），与页面上的不一致，请刷新后再打`);
    }
    const finalAmount = input.rate !== undefined ? discountedAmount(listAmount, input.rate) : input.finalAmount!;
    if (finalAmount >= listAmount) throw badRequest(`折后价要比门票原价 ${formatYuan(listAmount)} 低`);
    // 锁顺序（docs/LOCKING.md §1）：来访 → 账单（共享锁，与单项打折/挂账排队）→ 有效的门票调整 → 当场授权凭据
    await tx`SELECT id FROM bills WHERE id = ${visit.billId} FOR SHARE`;
    const [current] = await tx<{ id: number; discountMode: TicketDiscountMode; rateBp: number | null; listAmountCents: number; discountAmountCents: number }[]>`
      SELECT id, discount_mode, rate_bp, list_amount_cents, discount_amount_cents FROM visit_ticket_adjustments
      WHERE visit_id = ${visitId} AND kind <> 'downgrade_tier' AND status = 'active' FOR UPDATE`;
    if (current) {
      const same = ticketDiscountNow({ mode: current.discountMode, rate: rateOf(current), listAmount: Number(current.listAmountCents), fixedAmount: fixedOf(current) }, listAmount);
      if (!same.stale && same.finalAmount === finalAmount) throw conflict('SAME_DISCOUNT', `手牌 ${tagCode} 的门票已经是这个价（${formatYuan(finalAmount)}）了`);
    }
    // 2026-12-27 WCP-D4（取代 12-04 CQ7 免授权）：门票打折 / 改价 / 赠送并入每单总额统一池，按 WCP 四层级双封顶校验
    const rules = await loadFrontdeskRules(tx);
    const tier = wcpDiscountTierOf(ctx.actor);
    const floor = rules.discountPolicy[tier].floorPct;
    const { pool } = await computeVisitDiscountPool(tx, deps.config.timezone, [visitId], at, { excludeTicketVisitId: visitId, includeBillAdjustments: true });
    if (pool.baseCents <= 0) {
      throw unprocessable('DISCOUNT_BASE_ZERO', '本单没有可人工优惠的原价消费，不能给门票打折或赠送');
    }
    const totalManualDiscountCents = pool.usedCents + (listAmount - finalAmount);
    if (totalManualDiscountCents > pool.baseCents) {
      throw unprocessable('DISCOUNT_EXCEEDS_BASE', `本单累计人工优惠 ${formatYuan(totalManualDiscountCents)} 超过了可人工优惠原价总额 ${formatYuan(pool.baseCents)}，请核对后重试`, {
        baseCents: pool.baseCents,
        totalManualDiscountCents,
      });
    }
    let approval: { approverId: number; approverName: string } | null = null;
    if (!withinTierCap(tier, rules.discountPolicy, pool.baseCents, totalManualDiscountCents)) {
      if (!input.grantId) {
        const what = finalAmount === 0 ? `赠送门票（${formatYuan(listAmount)}）` : `门票打到 ${formatYuan(finalAmount)}`;
        throw unprocessable(
          'TICKET_DISCOUNT_AUTH_REQUIRED',
          `你是${WCP_DISCOUNT_TIER_SHORT_LABELS[tier]}（${tierCapLabel(rules.discountPolicy[tier])}）；${what}后本单累计人工优惠 ${formatYuan(totalManualDiscountCents)}（可优惠原价总额 ${formatYuan(pool.baseCents)}，${effectiveDiscountRateText(pool.baseCents, totalManualDiscountCents)}），超额需当场授权（${approverTiersLabel(rules.discountPolicy, pool.baseCents, totalManualDiscountCents)}）`,
          { floor, listAmount, finalAmount, baseCents: pool.baseCents, totalManualDiscountCents },
        );
      }
      approval = await consumeTicketLineDiscountGrant(tx, {
        grantId: input.grantId,
        actor: ctx.actor,
        visitId,
        listAmount,
        finalAmount,
        baseCents: pool.baseCents,
        totalManualDiscountCents,
        usedRef: `ticket_discount:${key}`,
      });
    }
    if (current) {
      await tx`
        UPDATE visit_ticket_adjustments SET status = 'revoked', revoked_by = ${ctx.actor.id}, revoked_at = ${at}, revoke_reason = '改成别的折扣'
        WHERE id = ${current.id}`;
    }
    const free = finalAmount === 0;
    const mode: TicketDiscountMode = free ? 'free' : input.rate !== undefined ? 'rate' : 'fixed';
    const kind = free ? 'comp' : mode === 'rate' ? 'discount' : 'override_price';
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO visit_ticket_adjustments (visit_id, kind, discount_mode, rate_bp, list_amount_cents, discount_amount_cents, reason, tier, floor_pct,
                                            operator_id, approved_by, grant_id, client_key, business_date, created_at)
      VALUES (${visitId}, ${kind}, ${mode}, ${mode === 'rate' ? input.rate! * 100 : null}, ${listAmount}, ${listAmount - finalAmount}, ${input.reason}, ${tier}, ${floor},
              ${ctx.actor.id}, ${approval?.approverId ?? null}, ${approval ? input.grantId! : null}, ${key}, ${day}, ${at})
      RETURNING id`;
    await saveKey(tx, key, 'ticket_discount', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_ticket_discount',
      targetType: 'visit',
      targetId: visitId,
      detail: {
        adjustmentId: row!.id,
        visitNo: visit.visitNo,
        tagCode,
        ticket: ticket.name,
        tierLabel: ticket.tierLabel,
        mode,
        rate: mode === 'rate' ? input.rate! : null,
        rateText: mode === 'rate' ? rateLabel(input.rate!) : null,
        listAmount,
        finalAmount,
        amount: listAmount - finalAmount,
        reason: input.reason,
        tier,
        floor,
        ...(current ? { replaced: { id: current.id, amount: Number(current.discountAmountCents) } } : {}),
        ...(approval ? { approverId: approval.approverId, approverName: approval.approverName } : {}),
      },
      ip: ctx.ip,
      businessDate: day,
    });
    return visitId;
  });
  return refId;
}

/** 恢复原价：撤下门票上的那条打折（结账前；有结账权限的都能撤，与单项打折一样） */
export async function revokeTicketDiscount(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(RevokeInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'ticket_discount_revoke', visitId, ...payload });
  const { refId } = await runIdempotent(deps, { key, opType: 'ticket_discount_revoke', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId);
    if (!visit) throw notFound('来访记录不存在');
    assertOpen(visit);
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    const tagCode = tag?.code ?? '';
    assertBillUnlocked(visit, tagCode);
    const [current] = await tx<{ id: number; discountMode: TicketDiscountMode; discountAmountCents: number; listAmountCents: number }[]>`
      SELECT id, discount_mode, discount_amount_cents, list_amount_cents FROM visit_ticket_adjustments
      WHERE visit_id = ${visitId} AND kind <> 'downgrade_tier' AND status = 'active' FOR UPDATE`;
    if (!current) throw conflict('NO_DISCOUNT', `手牌 ${tagCode} 的门票没有打折，不用恢复`);
    if (Number(current.id) !== input.adjustmentId) throw conflict('TICKET_DISCOUNT_CHANGED', `手牌 ${tagCode} 的门票打折刚刚改过，请刷新后再恢复`);
    await tx`
      UPDATE visit_ticket_adjustments SET status = 'revoked', revoked_by = ${ctx.actor.id}, revoked_at = ${at}, revoke_reason = ${input.reason}
      WHERE id = ${current.id}`;
    const day = await businessDate(tx, deps, at);
    await saveKey(tx, key, 'ticket_discount_revoke', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_ticket_discount_revoke',
      targetType: 'visit',
      targetId: visitId,
      detail: {
        adjustmentId: Number(current.id),
        visitNo: visit.visitNo,
        tagCode,
        mode: current.discountMode,
        listAmount: Number(current.listAmountCents),
        amount: Number(current.discountAmountCents),
        reason: input.reason,
      },
      ip: ctx.ip,
      businessDate: day,
    });
    return visitId;
  });
  return refId;
}

/**
 * 结账前（来访、账单已锁）：这几位客人门票上的打折按结账这一刻的门票算；改价失效的整笔拒绝。
 * 返回每位客人这次要折掉多少（没有打折、门票不收钱的不在里面）
 */
export async function ticketDiscountsAtCheckout(
  tx: Tx,
  priced: { id: number; tagCode: string; ticket: { amount: number } }[],
): Promise<Map<number, { row: DiscountRow; finalAmount: number; discount: number }>> {
  const rows = await ticketDiscountsOf(
    tx,
    priced.map((r) => Number(r.id)),
  );
  const out = new Map<number, { row: DiscountRow; finalAmount: number; discount: number }>();
  for (const r of priced) {
    const row = rows.get(Number(r.id));
    if (!row || r.ticket.amount <= 0) continue;
    const now = ticketDiscountView(row, r.ticket.amount);
    if (now.stale) {
      throw conflict(
        'TICKET_DISCOUNT_STALE',
        `手牌 ${r.tagCode} 的门票是按 ${formatYuan(now.listAmount)} 改的价，门票现在是 ${formatYuan(r.ticket.amount)}（跳档、降档或换了票种），请先恢复原价再重新改`,
        { tagCode: r.tagCode },
      );
    }
    if (now.discount > 0) out.set(Number(r.id), { row, finalAmount: now.finalAmount, discount: now.discount });
  }
  return out;
}

/**
 * 结账时门票挂上账单以后（同一个事务、账单还没结束）：照门票上的打折记一条那一行的单项折扣，这条打折记成已结账。
 * 授权凭据只能记一次：反结账以后重新结账，那一行折扣不再带授权人（授权记在门票调整上）
 */
export async function applyTicketDiscount(
  tx: Tx,
  a: { lineId: number; billId: number; listAmount: number; d: { row: DiscountRow; finalAmount: number }; opKey: string; date: string; at: Date },
): Promise<void> {
  const r = a.d.row;
  const [used] = r.grantId ? await tx<{ id: number }[]>`SELECT id FROM bill_line_discounts WHERE grant_id = ${r.grantId}` : [];
  const grantId = r.grantId && !used ? r.grantId : null;
  const [d] = await tx<{ id: number }[]>`
    INSERT INTO bill_line_discounts (line_id, bill_id, list_amount, final_amount, rate, reason, tier, floor_pct, staff_id, approved_by, grant_id,
                                     client_key, business_date, created_at)
    VALUES (${a.lineId}, ${a.billId}, ${a.listAmount}, ${a.d.finalAmount}, ${r.discountMode === 'free' ? 0 : rateOf(r)}, ${r.reason}, ${r.tier}, ${r.floorPct},
            ${r.operatorId}, ${grantId ? r.approvedBy : null}, ${grantId}, ${derivedKey(`ticket-discount:${r.clientKey}:${a.opKey}`)}, ${a.date}, ${a.at})
    RETURNING id`;
  await tx`UPDATE visit_ticket_adjustments SET status = 'applied', bill_line_discount_id = ${d!.id} WHERE id = ${r.id}`;
}

/** 反结账（同一个事务已打开 yuzu.reopen、锁好来访与账单）：这张结账单记成单项折扣的门票打折回到有效 */
export async function reopenTicketDiscounts(tx: Tx, ticketLineIds: number[]): Promise<void> {
  if (ticketLineIds.length === 0) return;
  await tx`
    UPDATE visit_ticket_adjustments a SET status = 'active', bill_line_discount_id = NULL
    FROM bill_line_discounts d
    WHERE a.bill_line_discount_id = d.id AND d.line_id IN ${tx(ticketLineIds)} AND a.status = 'applied'`;
}

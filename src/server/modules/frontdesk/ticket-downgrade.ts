// 收银台「门票一键降档」（8.3.31，店主 2026-12-03《发卡台与收银台优化 PRD》I16、D2；docs/CASHIER_V8326.md 第 15 节）：
//   · 客人超时进了下一档（例如 12 小时档跳到 24 小时档），收银员写原因把门票降回上一档；每降一档记一行门票调整，来访的降档数减 1，
//     门票按 max(1, 在店时长算出的档数 + 降档数) 计价（核对、详情、结账同一个算法）；
//   · 只降一档、后台没开「每次都要授权」：有结账权限的写原因就能降；累计降超过一档，或开关打开以后，值班经理以下的要当场授权
//     （ticket_downgrade，绑定这位客人与降完以后一共降几档）；值班经理以上自己就能降；
//   · 结账前能撤销最近的那一档（降的人自己，或有更正权限的人），降档数加回 1；锁单（8.3.27）期间不能降、不能撤；
//   · 降、撤都带操作编号（ticket_downgrade / ticket_downgrade_revoke），结果待确认照前台的做法。
// 加锁顺序（docs/LOCKING.md 第 1 节）：来访（FOR UPDATE）→ 这位客人最近一条有效的降档（撤销时，FOR UPDATE）→ [授权凭据]。不碰账单、手牌、会员。

import { z } from 'zod';
import { can } from '@shared/permissions';
import { TICKET_AUTH_ENABLED } from '@shared/grants';
import { consumeTicketDowngradeGrant } from '../../auth/grants';
import type { Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, runIdempotent, saveKey } from './common';
import { visitTicket } from './tickets';

/** 最多累计降几档（与表上的约束一致） */
export const MAX_TICKET_DOWNGRADE = 20;

const DowngradeInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 页面看到的降之前的档数（与服务端此刻算出的不一致时拒绝，免得降错一档） */
  fromSegments: z.number().int().min(2, '门票只有一档，不能再降'),
  reason: z.string().trim().min(2, '请写降档原因（至少 2 个字），例如：客人超时几分钟、老客照顾').max(100, '原因最多 100 个字'),
  /** 要授权时（开关打开，或累计降超过一档）带当场授权的编号 */
  grantId: z.uuid('授权编号不正确').optional(),
});

const RevokeInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  reason: z.string().trim().min(2, '请写撤销原因（至少 2 个字）').max(60, '原因最多 60 个字'),
});

async function tagCodeOf(tx: Tx, tagId: number): Promise<string> {
  const [t] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${tagId}`;
  return t?.code ?? '';
}

/** 降一档：返回这位客人的来访编号 */
export async function downgradeTicket(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(DowngradeInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'ticket_downgrade', visitId, ...payload });
  const { refId } = await runIdempotent(deps, { key, opType: 'ticket_downgrade', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    const tagCode = await tagCodeOf(tx, Number(visit.tagId));
    assertBillUnlocked(visit, tagCode);
    const day = await businessDate(tx, deps, at);
    const ticket = await visitTicket(tx, visitId, at, day, deps.config.timezone);
    if (!ticket) throw conflict('TICKET_REQUIRED', '这位客人还没选票种，不能降档');
    if (ticket.segments <= 1) throw conflict('TICKET_LOWEST', `手牌 ${tagCode} 的门票只按一档算，不能再降`);
    if (ticket.segments !== input.fromSegments) throw conflict('TICKET_CHANGED', `手牌 ${tagCode} 的门票此刻按 ${ticket.segments} 档算，与页面上的不一致，请刷新后再降`);
    const delta = (ticket.segmentsDelta ?? 0) - 1;
    if (delta < -MAX_TICKET_DOWNGRADE) throw conflict('TICKET_LOWEST', `一位客人最多降 ${MAX_TICKET_DOWNGRADE} 档`);
    // 1206-06 / 07 / 08：按实际定票种算，降一档以后票种、随票餐费都可能变——原价、省下的都按合计（门票 + 随票餐费 + 随票娱乐费）
    const listAmount = ticket.amount + (ticket.pick?.mealAmount ?? 0) + (ticket.pick?.leisureAmount ?? 0);
    const saved = listAmount - (ticket.pick?.downgradeTotal ?? listAmount);
    if (saved <= 0) throw conflict('TICKET_NO_SAVING', `手牌 ${tagCode} 的门票降一档价钱不变，不用降`);
    // 授权（D2）：开关打开，或降完累计超过一档；值班经理以上自己就能降。
    // 店主 2026-12-04「免票和降档也放开」：8.3.50 起（TICKET_AUTH_ENABLED 关着）一律写原因就降，带来的授权编号也不核销
    const rules = await loadFrontdeskRules(tx);
    let approval: { approverId: number; approverName: string } | null = null;
    if (TICKET_AUTH_ENABLED && (rules.ticketDowngradeRequireAuth || delta < -1) && !can(ctx.actor, 'auth.discount')) {
      if (!input.grantId) {
        throw unprocessable('TICKET_DOWNGRADE_AUTH_REQUIRED', delta < -1 ? '这位客人已经降过档，再降要值班经理、店总或店主当场授权' : '门票降档要值班经理、店总或店主当场授权');
      }
      approval = await consumeTicketDowngradeGrant(tx, { grantId: input.grantId, actor: ctx.actor, visitId, segmentsDelta: delta, usedRef: `ticket_downgrade:${key}` });
    }
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO visit_ticket_adjustments (visit_id, kind, from_segments, to_segments, segments_delta, list_amount_cents, discount_amount_cents, reason,
                                            operator_id, approved_by, grant_id, client_key, business_date, created_at)
      VALUES (${visitId}, 'downgrade_tier', ${ticket.segments}, ${ticket.segments - 1}, ${delta}, ${listAmount}, ${saved}, ${input.reason},
              ${ctx.actor.id}, ${approval?.approverId ?? null}, ${approval ? input.grantId! : null}, ${key}, ${day}, ${at})
      RETURNING id`;
    await tx`UPDATE visits SET ticket_segments_delta = ${delta} WHERE id = ${visitId}`;
    await saveKey(tx, key, 'ticket_downgrade', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_ticket_downgrade',
      targetType: 'visit',
      targetId: visitId,
      detail: {
        adjustmentId: row!.id,
        visitNo: visit.visitNo,
        tagCode,
        ticket: ticket.name,
        fromSegments: ticket.segments,
        toSegments: ticket.segments - 1,
        segmentsDelta: delta,
        listAmount,
        amount: saved,
        reason: input.reason,
        ...(approval ? { approverId: approval.approverId, approverName: approval.approverName } : {}),
      },
      ip: ctx.ip,
      businessDate: day,
    });
    return visitId;
  });
  return refId;
}

/** 撤销最近的那一档（结账前；降的人自己，或有更正权限的人）：返回这位客人的来访编号 */
export async function revokeTicketDowngrade(deps: Deps, adjustmentId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(RevokeInput, raw);
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM visit_ticket_adjustments WHERE id = ${adjustmentId} AND kind = 'downgrade_tier'`;
  if (!peek) throw notFound('这条门票降档不存在');
  const visitId = Number(peek.visitId);
  const requestHash = hashRequest({ op: 'ticket_downgrade_revoke', id: adjustmentId, reason: input.reason });
  const { refId } = await runIdempotent(deps, { key: input.clientKey, opType: 'ticket_downgrade_revoke', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    // 别家店的（来访对不上）在这里按不存在拒
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    const tagCode = await tagCodeOf(tx, Number(visit.tagId));
    assertBillUnlocked(visit, tagCode);
    const [a] = await tx<{ status: string; segmentsDelta: number; operatorId: number; discountAmountCents: number; fromSegments: number; toSegments: number }[]>`
      SELECT status, segments_delta, operator_id, discount_amount_cents, from_segments, to_segments FROM visit_ticket_adjustments WHERE id = ${adjustmentId} FOR UPDATE`;
    if (a!.status !== 'active') throw conflict('TICKET_DOWNGRADE_CLOSED', '这一档降档已经撤销了，请刷新');
    const [cur] = await tx<{ delta: number }[]>`SELECT ticket_segments_delta AS delta FROM visits WHERE id = ${visitId}`;
    if (Number(a!.segmentsDelta) !== Number(cur!.delta)) throw conflict('TICKET_DOWNGRADE_NOT_LATEST', '只能撤销最近降的那一档，请刷新');
    if (Number(a!.operatorId) !== ctx.actor.id && !can(ctx.actor, 'frontdesk.correct')) throw forbidden('只有降档的人或值班经理以上能撤销');
    await tx`
      UPDATE visit_ticket_adjustments SET status = 'revoked', revoked_by = ${ctx.actor.id}, revoked_at = ${at}, revoke_reason = ${input.reason}
      WHERE id = ${adjustmentId}`;
    await tx`UPDATE visits SET ticket_segments_delta = ${Number(cur!.delta) + 1} WHERE id = ${visitId}`;
    await saveKey(tx, input.clientKey, 'ticket_downgrade_revoke', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_ticket_downgrade_revoke',
      targetType: 'visit',
      targetId: visitId,
      detail: {
        adjustmentId,
        visitNo: visit.visitNo,
        tagCode,
        fromSegments: Number(a!.fromSegments),
        toSegments: Number(a!.toSegments),
        amount: Number(a!.discountAmountCents),
        reason: input.reason,
      },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    return visitId;
  });
  return refId;
}

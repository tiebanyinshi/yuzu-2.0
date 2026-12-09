// 撤下会员（收银台改版 ⑦，店主 2026-12-07 CX66；docs/CASHIER_REVAMP.md 第 13 节）：收银台与发卡台同一个接口、同一套规矩。
//
//   · 挂上的人 15 分钟内能自己撤；过了 15 分钟、或不是挂的人，要值班经理当场授权（member_detach，绑定这位客人、这位会员与原因）；
//     接待时就记的按开牌的人、开牌时间算。都要写原因；进日报（「撤下会员」，审计 frontdesk_detach_member）。
//   · 撤下以前已经按会员办过的不撤（默认，待确认；现在没有「换会员」的接口，补记只能记到还没有会员的手牌上）：
//     押着储值押金（先退押金，储值原路退回）、结账锁着单（先解锁）、住着客房（房价可能按会员价，先退房）、
//     这位会员在小程序上点过的单挂在这张手牌上、按会员等级发的 VIP 柜（先换普通牌）——这几样拒绝并写明先做什么。
//     储值付款、会员折扣、券、次卡都在结账时才用，在店的手牌上还没有，撤下以后结账按散客算。
//   · 带操作编号（member_detach），结果待确认照前台的做法；撤下以后 visits 上的会员与挂会员的三列一起清空。
// 加锁顺序（docs/LOCKING.md 前台）：来访（FOR UPDATE）→ 会员一行（FOR NO KEY UPDATE，与补记、发牌串行）→ 授权一行（核销）。

import { z } from 'zod';
import type { VisitDetail } from '@shared/frontdesk';
import { detachNeedsGrant, MEMBER_DETACH_SELF_MINUTES } from '@shared/member-pin';
import { consumeMemberDetachGrant } from '../../auth/grants';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { loadVipLockerRules } from '../vip-lockers';
import { openRoomsOf } from './checkout-preview';
import { assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './common';
import { getVisit } from './visits';

export const DetachMemberInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  reason: z.string('请写撤下的原因').trim().min(2, '请写撤下的原因（至少 2 个字）').max(60, '原因最多 60 个字'),
  /** 过了 15 分钟或不是挂的人：值班经理的授权编号 */
  grantId: z.uuid('授权编号不对，请重新授权').optional(),
});

export async function detachVisitMember(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<VisitDetail> {
  const input = parse(DetachMemberInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'member_detach', visitId, ...payload });
  await runIdempotent(deps, { key, opType: 'member_detach', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    if (visit.memberId === null) throw conflict('NO_MEMBER', '这张手牌上没有会员，不用撤下');
    const memberId = Number(visit.memberId);
    const [m] = await tx<{ name: string }[]>`SELECT name FROM members WHERE id = ${memberId} FOR NO KEY UPDATE`;
    const [v] = await tx<{ attachedAt: string | null; attachedBy: number | null; via: string | null; tagCode: string; tagKind: string; vipOverrideBy: number | null }[]>`
      SELECT v.member_attached_at AS attached_at, v.member_attached_by AS attached_by, v.member_attach_via AS via,
             h.code AS tag_code, h.kind AS tag_kind, v.vip_override_by
      FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${visitId}`;
    const tagCode = v!.tagCode;
    // 已经按会员办过的不撤（默认，待确认）：写明先做什么
    if (visit.billLockedAt) throw conflict('BILL_LOCKED', `手牌 ${tagCode} 锁着单（客人核对过预打单），先解锁再撤下会员`);
    const [held] = await tx<{ depositNo: string }[]>`
      SELECT deposit_no FROM tag_deposits WHERE visit_id = ${visitId} AND status = 'held' AND method = 'wallet' ORDER BY id LIMIT 1`;
    if (held) throw conflict('DETACH_WALLET_DEPOSIT', `手牌 ${tagCode} 押着会员「${m!.name}」的储值押金 ${held.depositNo}，先退押金（储值原路退回）再撤下会员`);
    const [room] = await openRoomsOf(tx, [visitId]);
    if (room) throw conflict('DETACH_ROOM_OPEN', `手牌 ${tagCode} 还住着客房 ${room.roomNo}（房价可能按会员价），先退房再撤下会员`);
    const [mp] = await tx`SELECT 1 FROM mp_food_orders WHERE visit_id = ${visitId} AND member_id = ${memberId} LIMIT 1`;
    if (mp) throw conflict('DETACH_MP_ORDERS', `会员「${m!.name}」在小程序上点的单挂在手牌 ${tagCode} 上，不能撤下；确实挂错了请值班经理处理那几笔再撤`);
    if (v!.tagKind === 'vip' && v!.vipOverrideBy === null && (await loadVipLockerRules(tx)).memberOnly) {
      throw conflict('DETACH_VIP_TAG', `手牌 ${tagCode} 是按会员等级发的 VIP 柜，先换成普通牌再撤下会员`);
    }
    // 谁挂的、什么时候：补挂的看挂会员的三列，接待时就记的按开牌
    const attach = v!.attachedAt ? { at: v!.attachedAt, byId: Number(v!.attachedBy) } : { at: visit.checkedInAt, byId: Number(visit.checkedInBy) };
    let approval: { approverId: number; approverName: string } | null = null;
    if (input.grantId) {
      const g = await consumeMemberDetachGrant(tx, { grantId: input.grantId, actor: ctx.actor, visitId, memberId, usedRef: `member_detach:${key}` });
      if (g.reason !== input.reason) throw unprocessable('GRANT_SCOPE', '撤下的原因与授权时写的不一样，请按授权时的原因提交，或重新授权');
      approval = { approverId: g.approverId, approverName: g.approverName };
    } else if (detachNeedsGrant(attach, ctx.actor.id, at.getTime())) {
      throw unprocessable('DETACH_GRANT_REQUIRED', attach.byId !== ctx.actor.id ? '会员不是你挂的，撤下要值班经理授权' : `会员挂上超过 ${MEMBER_DETACH_SELF_MINUTES} 分钟了，撤下要值班经理授权`, {
        visitId,
        memberId,
      });
    }
    await tx`
      UPDATE visits SET member_id = NULL, member_attached_at = NULL, member_attached_by = NULL, member_attach_via = NULL WHERE id = ${visitId}`;
    const [by] = await tx<{ name: string }[]>`SELECT display_name AS name FROM staff WHERE id = ${attach.byId}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_detach_member',
      targetType: 'visit',
      targetId: visitId,
      detail: {
        memberId,
        memberName: m!.name,
        tagCode,
        visitNo: visit.visitNo,
        reason: input.reason,
        attachedAt: attach.at,
        attachedById: attach.byId,
        attachedByName: by?.name ?? '',
        via: v!.via,
        ...(approval ? { approverId: approval.approverId, approverName: approval.approverName } : {}),
      },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    await saveKey(tx, key, 'member_detach', requestHash, visitId, ctx.actor.id);
    return visitId;
  });
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

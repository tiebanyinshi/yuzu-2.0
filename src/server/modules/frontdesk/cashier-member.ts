// 买单时查会员、把会员记到手牌上（8.1.44，《前台系统开发》，docs/V8144_FRONTDESK.md 第 5 条）。
//   · 查：按手机号 / 姓名 / 会员号找（与会员列表同一个查法），带上余额、充值次数与金额、此刻在哪张手牌上；只读；
//   · 记到手牌上：接待时按散客发的牌，买单时才知道是会员（或当场建了档）——把会员记到这张在店的手牌上，
//     结账核对随之带出他的储值、会员折扣、券；建档本身走会员的原接口（POST /api/members），这里不另写一份。
//   · 只能记到还没有会员的手牌上；一位会员同时只能在一张手牌上（数据库的部分唯一索引兜底）；停用、已合并、在黑名单里的不能记。
//   · 不改钱：只改来访上的会员，账单、收款照旧在结账时按服务端此刻的数据核对。
//   · 收银台改版 CX60（店主 2026-12-07）：挂会员只认刷会员卡（via card，卡号对得上在用的卡）、扫小程序会员码（via mp_code，
//     照小程序线的会员码核验：签名、60 秒窗口、绑定、冻结）；按手机号、按名字查到的不能直接挂。
//     CX62：没带卡也没手机的，值班经理授权后按手机号挂（via phone_grant，核对手机后 4 位，授权在锁住会员以后核销，进日报）；
//     当场办卡的（via new_member，默认，待确认）：本人 30 分钟内建的、从来没来过的新会员直接挂（新卡里没有别人的钱）。
//     挂上时记下谁、什么时候、怎么挂的（visits.member_attached_*），撤下会员（CX66，member-detach.ts）按它定要不要授权。
// 加锁顺序（docs/LOCKING.md 前台）：来访 → 会员 → （按手机号挂）授权一行；补记持有会员行锁，让并发发牌、补记在检查时段后才能继续。

import { z } from 'zod';
import type { CashierMemberHit } from '@shared/cashier-member';
import type { VisitDetail } from '@shared/frontdesk';
import { MEMBER_ATTACH_VIA_LABELS, PHONE_LAST4_RE, type MemberAttachVia } from '@shared/member-pin';
import { MP_CODE } from '@shared/mp';
import { consumeMemberAttachGrant } from '../../auth/grants';
import type { Db } from '../../db';
import { isUniqueViolation } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { setTxTimeouts } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { CardNo } from '../member-card-deposits';
import { activeCardMemberId, getMember, searchMembers } from '../members';
import { resolveMemberCode } from '../mp/member';
import { assertOpen, businessDate, lockVisits } from './common';
import { blacklistHits } from './risk';
import { getVisit } from './visits';

export const MemberLookupQuery = z.object({ q: z.string().trim().min(1, '请输入手机号、姓名或会员号').max(64) });

/** 查会员（收银台用）：最多 6 位，带余额与充值汇总、此刻在不在店 */
export async function lookupCashierMembers(db: Db, q: string): Promise<CashierMemberHit[]> {
  return hitsOf(db, await searchMembers(db, q, 6));
}

export const MemberProofQuery = z.union([z.object({ card: CardNo }), z.object({ code: z.string().trim().max(32) })], '请刷会员卡或扫小程序会员码');

/**
 * 发卡台接待时记会员（收银台改版 CX60）：刷卡、扫码认出是哪位会员（只读）。接待的请求照旧带会员编号（接待接口不改，待确认）；
 * 认不出的卡、过期的码照会员码的规矩拒绝
 */
export async function memberByProof(deps: Deps, raw: unknown): Promise<CashierMemberHit> {
  const q = parse(MemberProofQuery, raw);
  const input = 'card' in q ? ({ via: 'card', cardNo: q.card } as const) : ({ via: 'mp_code', code: q.code.replace(/[\s-]/g, '') } as const);
  const [hit] = await hitsOf(deps.sql, [await getMember(deps.sql, await memberOfProof(deps, input))]);
  return hit!;
}

async function hitsOf(db: Db, found: Awaited<ReturnType<typeof searchMembers>>): Promise<CashierMemberHit[]> {
  if (found.length === 0) return [];
  const ids = found.map((m) => m.id);
  const stats = await db<{ memberId: number; rechargeCount: number; rechargePaid: string; lastRechargeAt: string | null }[]>`
    SELECT member_id, count(*)::int AS recharge_count, coalesce(sum(paid_amount), 0) AS recharge_paid, max(created_at) AS last_recharge_at
    FROM recharges WHERE member_id IN ${db(ids)} GROUP BY member_id`;
  const open = await db<{ memberId: number; visitId: number; tagCode: string }[]>`
    SELECT v.member_id, v.id AS visit_id, t.code AS tag_code FROM visits v JOIN hand_tags t ON t.id = v.tag_id
    WHERE v.status = 'open' AND v.member_id IN ${db(ids)}`;
  const statOf = new Map(stats.map((s) => [Number(s.memberId), s]));
  const openOf = new Map(open.map((o) => [Number(o.memberId), o]));
  return found.map((m) => {
    const s = statOf.get(m.id);
    const o = openOf.get(m.id);
    return {
      id: m.id,
      memberNo: m.memberNo,
      name: m.name,
      phone: m.phone,
      status: m.status,
      merged: m.mergedIntoId !== null,
      principalBalance: Number(m.principalBalance),
      bonusBalance: Number(m.bonusBalance),
      rechargeCount: s?.rechargeCount ?? 0,
      rechargePaid: Number(s?.rechargePaid ?? 0),
      lastRechargeAt: s?.lastRechargeAt ?? null,
      openTagCode: o?.tagCode ?? null,
      openVisitId: o ? Number(o.visitId) : null,
    };
  });
}

const MemberId = z.number('请选择会员').int().positive('请选择会员');
/** 当场办卡的直接挂：本人多少分钟内建的（默认，待确认） */
export const NEW_MEMBER_ATTACH_MINUTES = 30;

/**
 * 挂会员带上怎么认出来的（CX60）：刷卡带卡号、扫码带会员码、按手机号带授权编号与手机后 4 位、当场办卡带会员。
 * 不带 via 的（升级前的页面按手机号查到就挂）一律拒绝
 */
export const BindMemberInput = z.discriminatedUnion(
  'via',
  [
    z.object({ via: z.literal('card'), cardNo: CardNo }),
    z.object({
      via: z.literal('mp_code'),
      code: z
        .string('请扫小程序会员码')
        .transform((v) => v.replace(/[\s-]/g, ''))
        .refine((v) => MP_CODE.test(v), '这不是小程序的会员码'),
    }),
    z.object({
      via: z.literal('phone_grant'),
      memberId: MemberId,
      grantId: z.uuid('授权编号不对，请重新授权'),
      phoneLast4: z.string('请核对手机后 4 位').regex(PHONE_LAST4_RE, '手机后 4 位是 4 位数字'),
    }),
    z.object({ via: z.literal('new_member'), memberId: MemberId }),
  ],
  '挂会员只能刷会员卡或扫小程序会员码；没带卡也没手机的请值班经理授权按手机号挂',
);

/** 刷卡、扫码先认出是哪位会员（事务外：会员码核验是只读的签名校验） */
async function memberOfProof(deps: Deps, input: z.output<typeof BindMemberInput>): Promise<number> {
  if (input.via === 'card') {
    const id = await activeCardMemberId(deps.sql, input.cardNo);
    if (id === null) throw notFound(`卡号 ${input.cardNo} 不是在用的会员卡（挂失、退了的卡不能用）；没带卡的请扫小程序会员码，都没有的请值班经理授权按手机号挂`);
    return id;
  }
  if (input.via === 'mp_code') return (await resolveMemberCode(deps, input.code)).memberId;
  return input.memberId;
}

/**
 * 把会员记到一张在店、还没有会员的手牌上；同一位会员再记一次原样返回。
 * 怎么认出来的见 BindMemberInput（CX60、CX62）；挂上时记下谁、什么时候、怎么挂的（CX66）
 */
export async function bindVisitMember(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<VisitDetail> {
  const input = parse(BindMemberInput, raw);
  const memberId = await memberOfProof(deps, input);
  const via: MemberAttachVia = input.via;
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
      assertOpen(visit);
      if (visit.memberId === memberId) return;
      const [m] = await tx<{ id: number; name: string; status: string; mergedIntoId: number | null; phone: string | null; createdBy: number | null; createdAt: string }[]>`
        SELECT id, name, status, merged_into_id, phone, created_by, created_at FROM members WHERE id = ${memberId} FOR NO KEY UPDATE`;
      if (!m) throw notFound('会员不存在，请重新查找');
      // 刷卡：锁住会员以后再看一次这张卡还在用（刚挂失、换下的不认）
      if (input.via === 'card') {
        if ((await activeCardMemberId(tx, input.cardNo)) !== memberId) throw conflict('CARD_CHANGED', `卡号 ${input.cardNo} 刚刚挂失或换下了，请重新刷卡`);
      }
      // 当场办卡（默认，待确认）：本人刚建的、从来没来过的新会员——卡里只有客人当场充的钱，不会挂到别人的储值
      if (input.via === 'new_member') {
        const fresh = Number(m.createdBy) === ctx.actor.id && Date.now() - new Date(m.createdAt).getTime() <= NEW_MEMBER_ATTACH_MINUTES * 60_000;
        const [visited] = fresh ? await tx`SELECT 1 FROM visits WHERE member_id = ${memberId} LIMIT 1` : [];
        if (!fresh || visited) {
          throw unprocessable('ATTACH_PROOF_REQUIRED', `「${m.name}」不是你刚办的新卡：挂会员要刷会员卡或扫小程序会员码；没带卡也没手机的请值班经理授权按手机号挂`);
        }
      }
      const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
      if (visit.memberId !== null) {
        const [cur] = await tx<{ name: string }[]>`SELECT name FROM members WHERE id = ${visit.memberId}`;
        throw conflict('VISIT_HAS_MEMBER', `手牌 ${tag!.code} 已经记着会员「${cur?.name ?? ''}」，不能再换成别人`);
      }
      if (m.mergedIntoId !== null) throw unprocessable('MEMBER_MERGED', `会员「${m.name}」已合并到别的会员，请按合并后的那位记`);
      if (m.status !== 'active') throw unprocessable('MEMBER_FROZEN', `会员「${m.name}」已停用，不能记到手牌上`);
      const [hit] = await blacklistHits(tx, [memberId]);
      if (hit) throw unprocessable('GUEST_BLACKLISTED', `会员「${m.name}」在黑名单里（${hit.reason}），不能记到手牌上；确有需要请值班经理及以上先在会员详情里解除`);
      const [other] = await tx<{ code: string }[]>`
        SELECT t.code FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.member_id = ${memberId} AND v.status = 'open' AND v.id <> ${visitId}`;
      if (other) throw conflict('MEMBER_IN_STORE', `会员「${m.name}」已经记在手牌 ${other.code} 上；同一位会员同时只能在一张手牌上，请到那张手牌结账，或合并到同一张结账单`);
      // 补记把会员关联到整次来访。另一张牌即使已经结清，也可能占用了本次来访的一段时间。
      const [overlap] = await tx`
        SELECT 1 FROM visits target JOIN visits prior ON prior.member_id = ${memberId} AND prior.status = 'settled'
        WHERE target.id = ${visitId}
          AND coalesce(prior.ticket_end_at, prior.closed_at) > target.checked_in_at
          AND CASE
            WHEN target.ticket_end_at IS NOT NULL THEN prior.checked_in_at < target.ticket_end_at
            -- 补录接待的真正离店时间要到补录结账时才知道：先查接待时刻，结账仍由 assertNotReused 查完整时段。
            WHEN EXISTS (SELECT 1 FROM backfill_entries b WHERE b.visit_id = target.id AND b.kind = 'checkin')
              THEN prior.checked_in_at <= target.checked_in_at
            ELSE prior.checked_in_at < statement_timestamp()
          END
        LIMIT 1`;
      if (overlap) throw conflict('MEMBER_VISIT_OVERLAP', '这位会员已有一笔已结账的来访与本次在店时段重叠，请核对后再记到手牌');
      // CX62：按手机号挂——核对手机后 4 位（客人报的），授权在锁住会员以后核销（必须是这位客人、这位会员）
      let approval: { approverId: number; approverName: string } | null = null;
      if (input.via === 'phone_grant') {
        const last4 = (m.phone ?? '').slice(-4);
        if (!last4 || last4 !== input.phoneLast4) throw unprocessable('PHONE_LAST4_MISMATCH', `手机后 4 位对不上「${m.name}」留的号码，不能按手机号挂；请再核对客人身份`);
        const g = await consumeMemberAttachGrant(tx, { grantId: input.grantId, actor: ctx.actor, visitId, memberId, usedRef: `member_attach:${visitId}` });
        if (g.scope.phoneLast4 !== last4) throw conflict('GRANT_SCOPE', '会员的手机号在授权之后改过，请重新授权');
        approval = { approverId: g.approverId, approverName: g.approverName };
      }
      const at = ctx.at ?? new Date();
      await tx`
        UPDATE visits SET member_id = ${memberId}, member_attached_at = ${at}, member_attached_by = ${ctx.actor.id}, member_attach_via = ${via}
        WHERE id = ${visitId}`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_bind_member',
        targetType: 'visit',
        targetId: visitId,
        detail: {
          memberId,
          memberName: m.name,
          tagCode: tag!.code,
          visitNo: visit.visitNo,
          via,
          viaText: MEMBER_ATTACH_VIA_LABELS[via],
          ...(input.via === 'card' ? { cardTail: input.cardNo.slice(-4) } : {}),
          ...(approval && input.via === 'phone_grant' ? { approverId: approval.approverId, approverName: approval.approverName, phoneLast4: input.phoneLast4 } : {}),
        },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    });
  } catch (error) {
    if (isUniqueViolation(error, 'visits_member_open_uq')) throw conflict('MEMBER_IN_STORE', '这位会员刚刚被记到了另一张手牌上，请刷新后再看');
    throw error;
  }
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

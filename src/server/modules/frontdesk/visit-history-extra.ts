// 收银台「操作记录」补齐（8.3.27，店主 2026-12-03《发卡台与收银台优化 PRD》I03；docs/CASHIER_V8326.md 第 7 节）：
// 原来手牌的经办记录只有开牌、换牌、挂账、作废、打折、押金、改票种、结账与反结账、异常处置、改类别，
// 这里补上：这张手牌结账单的退款单（开、作废）、收银申请（退款 / 反结账的申请与处理结果）、锁牌外出与解锁、结账锁单与解锁。
// 只读：都从原表现查（退款单、收银申请、锁牌记录、审计），不另存。8.3.30 加整单调整（visit_bill_adjustments，能撤的带 undo）；8.3.31 加门票降档（visit_ticket_adjustments）；8.3.32 加门票打折 / 赠送 / 改价（同一张表，能撤的带 undo）；8.3.34 加团购券收款前登记与撤掉（visit_group_buys）。

import { AWAY_LOCK_REASON } from '@shared/away-lock';
import { CASHIER_REQUEST_KIND_LABELS, CASHIER_REQUEST_STATUS_LABELS, type CashierRequestKind, type CashierRequestStatus } from '@shared/cashier-v8230';
import { minuteOfDay } from '@shared/business-date';
import type { VisitHistoryEvent } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { COUPON_PLATFORM_LABELS, type CouponPlatform } from '@shared/checkout';
import { groupBuyCoverText } from '@shared/group-buy';
import type { Db } from '../../db';

/** 门店时区里的「时:分」 */
const hhmm = (at: Date | string, timeZone: string) => {
  const m = minuteOfDay(new Date(at), timeZone);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const RELEASE_TEXT: Record<'return' | 'expired' | 'checkout', string> = { return: '客人回来解锁', expired: '到时间自动解锁', checkout: '结账时解锁' };

/** 这次来访的退款单、收银申请、锁牌外出、结账锁单（billId：这次来访的账单，用来找它的结账单） */
export async function extraHistory(db: Db, visitId: number, billId: number, timeZone: string): Promise<VisitHistoryEvent[]> {
  const out: VisitHistoryEvent[] = [];
  const refunds = await db<
    {
      refundNo: string;
      checkoutNo: string;
      amount: number;
      reason: string;
      createdAt: string;
      operatorName: string;
      voidedAt: string | null;
      voidedByName: string | null;
      voidReason: string | null;
      methods: string | null;
    }[]
  >`
    SELECT r.refund_no, c.checkout_no, r.amount, r.reason, r.created_at, s.display_name AS operator_name,
           r.voided_at, vs.display_name AS voided_by_name, r.void_reason,
           (SELECT string_agg(p.method, '、' ORDER BY p.id) FROM refund_payments p WHERE p.refund_id = r.id) AS methods
    FROM refunds r JOIN checkouts c ON c.id = r.checkout_id JOIN staff s ON s.id = r.operator_id LEFT JOIN staff vs ON vs.id = r.voided_by
    WHERE r.checkout_id IN (SELECT checkout_id FROM checkout_bills WHERE bill_id = ${billId}) ORDER BY r.id`;
  for (const r of refunds) {
    out.push({
      at: r.createdAt,
      kind: 'refund',
      text: `退款单 ${r.refundNo}（原结账单 ${r.checkoutNo}，${formatYuan(Number(r.amount))}${r.methods ? `，退回 ${r.methods}` : ''}，${r.reason}）`,
      operatorName: r.operatorName,
    });
    if (r.voidedAt) out.push({ at: r.voidedAt, kind: 'refund', text: `作废退款单 ${r.refundNo}（${r.voidReason ?? ''}）`, operatorName: r.voidedByName ?? '' });
  }
  const requests = await db<
    {
      requestNo: string;
      kind: CashierRequestKind;
      checkoutNo: string;
      amount: number;
      reason: string;
      requestedAt: string;
      requestedByName: string;
      status: CashierRequestStatus;
      decidedAt: string | null;
      decidedByName: string | null;
      decisionNote: string;
    }[]
  >`
    SELECT q.request_no, q.kind, c.checkout_no, q.amount, q.reason, q.requested_at, s.display_name AS requested_by_name,
           q.status, q.decided_at, d.display_name AS decided_by_name, q.decision_note
    FROM cashier_requests q JOIN checkouts c ON c.id = q.checkout_id JOIN staff s ON s.id = q.requested_by LEFT JOIN staff d ON d.id = q.decided_by
    WHERE q.checkout_id IN (SELECT checkout_id FROM checkout_bills WHERE bill_id = ${billId}) ORDER BY q.id`;
  for (const q of requests) {
    const what = `${CASHIER_REQUEST_KIND_LABELS[q.kind]}申请 ${q.requestNo}（原结账单 ${q.checkoutNo}，${formatYuan(Number(q.amount))}）`;
    out.push({ at: q.requestedAt, kind: 'request', text: `提交${what}：${q.reason}`, operatorName: q.requestedByName });
    if (q.decidedAt) {
      out.push({
        at: q.decidedAt,
        kind: 'request',
        text: `${what}${CASHIER_REQUEST_STATUS_LABELS[q.status]}${q.decisionNote ? `：${q.decisionNote}` : ''}`,
        operatorName: q.decidedByName ?? '系统',
      });
    }
  }
  const locks = await db<
    {
      lockedAt: string;
      lockUntil: string | null;
      reason: string;
      lockedByName: string;
      releasedAt: string | null;
      releaseKind: 'return' | 'expired' | 'checkout' | null;
      releasedByName: string | null;
    }[]
  >`
    SELECT l.locked_at, l.lock_until, l.reason, s.display_name AS locked_by_name, l.released_at, l.release_kind, rs.display_name AS released_by_name
    FROM visit_tag_locks l JOIN staff s ON s.id = l.locked_by LEFT JOIN staff rs ON rs.id = l.released_by
    WHERE l.visit_id = ${visitId} ORDER BY l.id`;
  for (const l of locks) {
    const until = l.lockUntil ? `到 ${hhmm(l.lockUntil, timeZone)}` : '不限时';
    out.push({ at: l.lockedAt, kind: 'lock', text: `锁牌外出（${until}${l.reason && l.reason !== AWAY_LOCK_REASON ? `，${l.reason}` : ''}）`, operatorName: l.lockedByName });
    if (l.releasedAt && l.releaseKind) out.push({ at: l.releasedAt, kind: 'lock', text: RELEASE_TEXT[l.releaseKind], operatorName: l.releasedByName ?? '系统' });
  }
  const billLocks = await db<{ createdAt: string; action: 'frontdesk_bill_locked' | 'frontdesk_bill_unlocked'; reason: string | null; operatorName: string }[]>`
    SELECT a.created_at, a.action, a.detail ->> 'reason' AS reason, s.display_name AS operator_name
    FROM audit_logs a JOIN staff s ON s.id = a.staff_id
    WHERE a.action IN ('frontdesk_bill_locked', 'frontdesk_bill_unlocked') AND a.target_id = ${String(visitId)} AND a.target_type = 'visit'
    ORDER BY a.id`;
  for (const b of billLocks) {
    const locked = b.action === 'frontdesk_bill_locked';
    out.push({ at: b.createdAt, kind: 'lock', text: `${locked ? '结账锁单' : '结账解锁'}${b.reason ? `（${b.reason}）` : ''}`, operatorName: b.operatorName });
  }
  // 8.3.30 I17：整单调整（记、撤销；挂在一起结的几张里最小的那张上，几张都看得到）
  const adjustments = await db<
    {
      id: number;
      kind: 'bill_discount' | 'bill_waiver';
      amountCents: number;
      reason: string;
      status: 'active' | 'revoked' | 'applied';
      operatorId: number;
      createdAt: string;
      operatorName: string;
      approverName: string;
      revokedAt: string | null;
      revokedByName: string | null;
      revokeReason: string | null;
    }[]
  >`
    SELECT a.id, a.kind, a.amount_cents, a.reason, a.status, a.operator_id, a.created_at, o.display_name AS operator_name, p.display_name AS approver_name,
           a.revoked_at, r.display_name AS revoked_by_name, a.revoke_reason
    FROM visit_bill_adjustments a JOIN staff o ON o.id = a.operator_id JOIN staff p ON p.id = a.approved_by LEFT JOIN staff r ON r.id = a.revoked_by
    WHERE a.visit_ids @> ARRAY[${visitId}]::bigint[] ORDER BY a.id`;
  for (const a of adjustments) {
    const what = a.kind === 'bill_discount' ? '整单打折' : '整单减免';
    out.push({
      at: a.createdAt,
      kind: 'adjust',
      text: `${what} ${formatYuan(Number(a.amountCents))}（${a.reason}，${a.approverName}授权）`,
      operatorName: a.operatorName,
      undo: {
        target: 'bill_adjustment',
        id: Number(a.id),
        operatorId: Number(a.operatorId),
        revocable: a.status === 'active',
        why: a.status === 'applied' ? '已结账，要改走反结账或退款单' : a.status === 'revoked' ? '已撤销' : '',
      },
    });
    if (a.revokedAt) out.push({ at: a.revokedAt, kind: 'adjust', text: `撤销${what} ${formatYuan(Number(a.amountCents))}（${a.revokeReason}）`, operatorName: a.revokedByName ?? '' });
  }
  // 8.3.31 I16：门票降档（每降一档一条；只有最近的那一档、客人还在店、账单没锁的能撤）
  const downgrades = await db<
    {
      id: number;
      fromSegments: number;
      toSegments: number;
      segmentsDelta: number;
      amountCents: number;
      reason: string;
      status: string;
      operatorId: number;
      createdAt: string;
      operatorName: string;
      approverName: string | null;
      revokedAt: string | null;
      revokedByName: string | null;
      revokeReason: string | null;
      visitDelta: number;
      visitStatus: string;
      billLocked: boolean;
    }[]
  >`
    SELECT a.id, a.from_segments, a.to_segments, a.segments_delta, a.discount_amount_cents AS amount_cents, a.reason, a.status, a.operator_id, a.created_at,
           o.display_name AS operator_name, p.display_name AS approver_name, a.revoked_at, r.display_name AS revoked_by_name, a.revoke_reason,
           v.ticket_segments_delta AS visit_delta, v.status AS visit_status, v.bill_locked_at IS NOT NULL AS bill_locked
    FROM visit_ticket_adjustments a JOIN visits v ON v.id = a.visit_id JOIN staff o ON o.id = a.operator_id
    LEFT JOIN staff p ON p.id = a.approved_by LEFT JOIN staff r ON r.id = a.revoked_by
    WHERE a.visit_id = ${visitId} AND a.kind = 'downgrade_tier' ORDER BY a.id`;
  for (const d of downgrades) {
    const what = `门票降档 ${d.fromSegments} → ${d.toSegments} 档，少收 ${formatYuan(Number(d.amountCents))}`;
    const latest = Number(d.segmentsDelta) === Number(d.visitDelta);
    const why = d.status !== 'active' ? '已撤销' : d.visitStatus !== 'open' ? '已结账，要改走反结账或退款单' : !latest ? '先撤销后面降的那一档' : d.billLocked ? '账单锁着，先解锁' : '';
    out.push({
      at: d.createdAt,
      kind: 'adjust',
      text: `${what}（${d.reason}${d.approverName ? `，${d.approverName}授权` : ''}）`,
      operatorName: d.operatorName,
      undo: { target: 'ticket_downgrade', id: Number(d.id), operatorId: Number(d.operatorId), revocable: why === '', why },
    });
    if (d.revokedAt) out.push({ at: d.revokedAt, kind: 'adjust', text: `撤销门票降档 ${d.fromSegments} → ${d.toSegments} 档（${d.revokeReason}）`, operatorName: d.revokedByName ?? '' });
  }
  // 8.3.32 门票打折 / 赠送 / 改价：有效的、在店、没锁单的能恢复原价（撤销）
  const discounts = await db<
    {
      id: number;
      discountMode: string;
      rateBp: number | null;
      listAmountCents: number;
      discountAmountCents: number;
      reason: string;
      status: string;
      operatorId: number;
      createdAt: string;
      operatorName: string;
      approverName: string | null;
      revokedAt: string | null;
      revokedByName: string | null;
      revokeReason: string | null;
      visitStatus: string;
      billLocked: boolean;
    }[]
  >`
    SELECT a.id, a.discount_mode, a.rate_bp, a.list_amount_cents, a.discount_amount_cents, a.reason, a.status, a.operator_id, a.created_at,
           o.display_name AS operator_name, p.display_name AS approver_name, a.revoked_at, r.display_name AS revoked_by_name, a.revoke_reason,
           v.status AS visit_status, v.bill_locked_at IS NOT NULL AS bill_locked
    FROM visit_ticket_adjustments a JOIN visits v ON v.id = a.visit_id JOIN staff o ON o.id = a.operator_id
    LEFT JOIN staff p ON p.id = a.approved_by LEFT JOIN staff r ON r.id = a.revoked_by
    WHERE a.visit_id = ${visitId} AND a.kind <> 'downgrade_tier' ORDER BY a.id`;
  for (const d of discounts) {
    const list = Number(d.listAmountCents);
    const off = Number(d.discountAmountCents);
    const how = d.discountMode === 'free' ? '赠送' : d.discountMode === 'rate' ? `打 ${Number(d.rateBp) / 1000} 折` : `改价到 ${formatYuan(list - off)}`;
    const what = `门票${how}（原价 ${formatYuan(list)}，少收 ${formatYuan(off)}）`;
    const why = d.status === 'revoked' ? '已撤销' : d.status === 'applied' || d.visitStatus !== 'open' ? '已结账，要改走反结账或退款单' : d.billLocked ? '账单锁着，先解锁' : '';
    out.push({
      at: d.createdAt,
      kind: 'adjust',
      text: `${what}（${d.reason}${d.approverName ? `，${d.approverName}授权` : ''}）`,
      operatorName: d.operatorName,
      undo: { target: 'ticket_discount', id: Number(d.id), operatorId: Number(d.operatorId), revocable: why === '', why },
    });
    if (d.revokedAt) out.push({ at: d.revokedAt, kind: 'adjust', text: `门票恢复原价（${d.revokeReason}）`, operatorName: d.revokedByName ?? '' });
  }
  // 8.3.34 团购券收款前登记、撤掉（撤掉在收银台账单上的那一行点，这里只记）
  const holds = await db<
    {
      platform: CouponPlatform;
      code: string;
      dealName: string;
      faceCents: number;
      coverTicket: boolean;
      lineIds: string[] | null;
      verified: boolean;
      createdAt: string;
      createdByName: string;
      removedAt: string | null;
      removedByName: string | null;
      removeReason: string | null;
    }[]
  >`
    SELECT h.platform, h.code, h.deal_name, h.face_cents, h.cover_ticket, h.line_ids, h.verification_id IS NOT NULL AS verified, h.created_at,
           c.display_name AS created_by_name, h.removed_at, r.display_name AS removed_by_name, h.remove_reason
    FROM visit_group_buys h JOIN staff c ON c.id = h.created_by LEFT JOIN staff r ON r.id = h.removed_by
    WHERE h.visit_id = ${visitId} ORDER BY h.id`;
  for (const h of holds) {
    const what = `${COUPON_PLATFORM_LABELS[h.platform]}团购券 尾号 ${h.code.slice(-4)}${h.dealName ? ` · ${h.dealName}` : ''}`;
    const cover = groupBuyCoverText({ coverTicket: h.coverTicket, lineIds: h.lineIds?.map(Number) ?? null });
    out.push({ at: h.createdAt, kind: 'adjust', text: `登记${what}（面值 ${formatYuan(Number(h.faceCents))}，${cover}${h.verified ? '，已验券核销' : ''}）`, operatorName: h.createdByName });
    if (h.removedAt) out.push({ at: h.removedAt, kind: 'adjust', text: `撤掉${what}（${h.removeReason}）`, operatorName: h.removedByName ?? '' });
  }
  return out;
}

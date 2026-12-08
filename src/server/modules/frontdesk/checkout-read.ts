// 结账单的查询（从 checkout.ts 拆出，收银台抢救 2026-12-05）：一张结账单的详情、用到的权益、某天的结账列表。

import { rateText } from '@shared/benefits';
import type { CheckoutDetail, CheckoutPerk, CheckoutSummary } from '@shared/checkout';
import type { PayRefundStatus } from '@shared/integrations';
import { COUPON_ISSUE_KIND_LABELS, formatStoreCouponCode, type CouponIssueKind } from '@shared/coupons';
import type { Db } from '../../db';
import { notFound } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { backfillMarkSql, normalizeMark } from './backfill';
import { listRefundsOf } from './refunds';

// ───────────────────────── 查询 ─────────────────────────

export async function getCheckout(db: Db, id: number): Promise<CheckoutDetail> {
  const [c] = await db<Omit<CheckoutDetail, 'bills' | 'payments' | 'remainingMates'>[]>`
    SELECT c.id, c.checkout_no, c.status, c.total_amount, c.note, c.business_date, s.display_name AS operator_name, c.created_at,
           c.voided_at, vs.display_name AS voided_by_name, c.void_reason, ${backfillMarkSql(db, 'c.client_key')} AS backfill
    FROM checkouts c JOIN staff s ON s.id = c.operator_id LEFT JOIN staff vs ON vs.id = c.voided_by WHERE c.id = ${id} AND c.store_id = ${currentStoreId()}`;
  if (!c) throw notFound('结账单不存在');
  // 手牌账单显示牌号；桌台账单（餐饮第二步）显示桌号与人数
  const bills = await db<CheckoutDetail['bills']>`
    SELECT cb.bill_id, b.bill_no, cb.visit_id, v.visit_no, t.code AS tag_code, cb.table_session_id, dt.name AS table_name, cb.guests,
           coalesce(m.name, tm.name) AS member_name, coalesce(v.guest_label, ts.guest_label, '') AS guest_label, cb.amount,
           cb.stay_minutes, cb.ticket_name, cb.ticket_segments, cb.ticket_amount, cb.ticket_extension_minutes
    FROM checkout_bills cb JOIN bills b ON b.id = cb.bill_id
    LEFT JOIN visits v ON v.id = cb.visit_id LEFT JOIN hand_tags t ON t.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
    LEFT JOIN table_sessions ts ON ts.id = cb.table_session_id LEFT JOIN dining_tables dt ON dt.id = ts.table_id
    LEFT JOIN members tm ON tm.id = ts.member_id
    WHERE cb.checkout_id = ${id} ORDER BY coalesce(t.code, dt.name)`;
  const payments = await db<CheckoutDetail['payments']>`
    SELECT p.id, p.method, p.amount, p.ref, coalesce(p.member_id, p.discount_member_id) AS member_id, m.name AS member_name, ap.display_name AS approved_by_name,
           ar.name AS account_name,
           CASE WHEN k.id IS NULL THEN NULL ELSE json_build_object('id', k.id, 'docNo', k.doc_no, 'principal', k.principal_amount,
                                                                     'bonus', k.bonus_amount, 'status', k.status) END AS consumption,
           CASE WHEN g.id IS NULL THEN NULL ELSE json_build_object('id', g.id, 'platform', g.platform, 'code', g.code,
                                                                     'dealName', g.deal_name, 'status', g.status) END AS coupon
    FROM checkout_payments p LEFT JOIN members m ON m.id = coalesce(p.member_id, p.discount_member_id) LEFT JOIN consumptions k ON k.id = p.consumption_id
    LEFT JOIN group_buy_coupons g ON g.id = p.coupon_id LEFT JOIN staff ap ON ap.id = p.approved_by
    LEFT JOIN ar_accounts ar ON ar.id = p.ar_account_id
    WHERE p.checkout_id = ${id} ORDER BY p.id`;
  // 用了券、会员折扣、优惠 / 免单的单才有「优惠与赠送」；别的单（多数）不用再查一次
  const perks = payments.some((p) => PERK_PAYMENT_METHODS.includes(p.method)) ? await checkoutPerks(db, id) : [];
  const mates = await db<{ code: string }[]>`
    SELECT DISTINCT t.code FROM visits v JOIN hand_tags t ON t.id = v.tag_id
    WHERE v.status = 'open' AND v.group_id IN (
      SELECT v2.group_id FROM checkout_bills cb JOIN visits v2 ON v2.id = cb.visit_id WHERE cb.checkout_id = ${id} AND v2.group_id IS NOT NULL)
      AND v.id NOT IN (SELECT visit_id FROM checkout_bills WHERE checkout_id = ${id} AND visit_id IS NOT NULL)
    ORDER BY t.code`;
  // CX52：结账时多扫、自动原路退回的：这张单用掉的扫码交易上不属于退款单的退回（扫码到账后、入账前退的那种交易不能再入账）
  const overScan = await db<{ method: 'wechat' | 'alipay'; amount: number; status: PayRefundStatus }[]>`
    SELECT t.provider AS method, r.amount_cents AS amount, r.status FROM pay_refunds r JOIN pay_transactions t ON t.id = r.tx_id
    WHERE t.consumed_kind = 'checkout' AND t.consumed_id = ${id} AND r.refund_id IS NULL ORDER BY r.id`;
  return {
    ...c,
    backfill: normalizeMark(c.backfill),
    bills,
    payments,
    perks,
    remainingMates: mates.map((m) => m.code),
    refunds: await listRefundsOf(db, id),
    overScanRefunds: overScan.map((r) => ({ ...r, amount: Number(r.amount) })),
  };
}

/**
 * 结账单的「优惠与赠送」（8.1.15）：只读。券抵扣、会员折扣、优惠 / 免单三种收款明细各一条，带上经办人——
 * 签赠券写发放人、授权人、渠道与事由（发券记录里记着，8.1.9），手动发的券写发券人，按规则自动发的不写人；
 * 优惠 / 免单写当场授权的人（原因在收款备注里）；会员折扣是按档阶自动打的，写几折。
 * 以前结的单一样读得出：这些都是结账时就记下的。
 */
const PERK_PAYMENT_METHODS: readonly string[] = ['store_coupon', 'member_discount', 'discount'];

async function checkoutPerks(db: Db, id: number): Promise<CheckoutPerk[]> {
  const rows = await db<
    {
      paymentId: number;
      method: 'store_coupon' | 'member_discount' | 'discount';
      amount: number;
      ref: string;
      lineIds: number[] | null;
      discountRate: number | null;
      templateName: string | null;
      gift: boolean | null;
      issueKind: CouponIssueKind | null;
      issueReason: string | null;
      giftChannel: string | null;
      issuedByName: string | null;
      authorizedByName: string | null;
      benefitName: string | null;
      approvedByName: string | null;
      couponCode: string | null;
    }[]
  >`
    SELECT p.id AS payment_id, p.method, p.amount, p.ref, p.coupon_lines AS line_ids, p.discount_rate, k.code AS coupon_code,
           t.name AS template_name, t.gift, ci.kind AS issue_kind, ci.reason AS issue_reason, ci.gift_channel,
           isu.display_name AS issued_by_name, au.display_name AS authorized_by_name,
           b.name AS benefit_name, ap.display_name AS approved_by_name
    FROM checkout_payments p
    LEFT JOIN coupons k ON k.id = p.store_coupon_id
    LEFT JOIN coupon_templates t ON t.id = k.template_id
    LEFT JOIN coupon_issues ci ON ci.id = k.issue_id
    LEFT JOIN staff isu ON isu.id = ci.issued_by
    LEFT JOIN staff au ON au.id = ci.authorized_by
    LEFT JOIN benefits b ON b.id = p.benefit_id
    LEFT JOIN staff ap ON ap.id = p.approved_by
    WHERE p.checkout_id = ${id} AND p.method IN ${db(PERK_PAYMENT_METHODS)}
    ORDER BY p.id`;
  return rows.map((r): CheckoutPerk => {
    const base = { paymentId: Number(r.paymentId), amount: Number(r.amount), lineIds: (r.lineIds ?? []).map(Number) };
    if (r.method === 'discount') {
      return { ...base, kind: 'discount', name: '', detail: r.ref, channel: '', operators: r.approvedByName ? [{ role: '授权', name: r.approvedByName }] : [] };
    }
    if (r.method === 'member_discount') {
      return { ...base, kind: 'member_discount', name: r.benefitName ?? '', detail: r.discountRate === null ? '' : `${rateText(r.discountRate)}，按会员档阶自动打`, channel: '', operators: [] };
    }
    const name = r.templateName ?? r.ref;
    // 8.1.40：结账单上印券号
    const code = r.couponCode ? formatStoreCouponCode(r.couponCode) : null;
    if (r.gift) {
      return {
        ...base,
        code,
        kind: 'gift',
        name,
        detail: r.issueReason ?? '',
        channel: r.giftChannel ?? '',
        operators: [...(r.issuedByName ? [{ role: '发放', name: r.issuedByName }] : []), ...(r.authorizedByName ? [{ role: '授权', name: r.authorizedByName }] : [])],
      };
    }
    // 普通券：手动发的写发券人与事由；无记名券、按规则 / 会员权益 / 小程序领取 / 批量发的只写来源
    const manual = r.issueKind === 'manual';
    return {
      ...base,
      code,
      kind: 'coupon',
      name,
      detail: manual ? (r.issueReason ?? '') : r.issueKind ? COUPON_ISSUE_KIND_LABELS[r.issueKind] : '',
      channel: '',
      operators: manual && r.issuedByName ? [{ role: '发券', name: r.issuedByName }] : [],
    };
  });
}

export async function listCheckouts(db: Db, date: string): Promise<CheckoutSummary[]> {
  return db<CheckoutSummary[]>`
    SELECT c.id, c.checkout_no, c.status, c.total_amount, c.business_date, s.display_name AS operator_name, c.created_at,
           coalesce((SELECT array_agg(t.code ORDER BY t.code) FROM checkout_bills cb JOIN visits v ON v.id = cb.visit_id
                     JOIN hand_tags t ON t.id = v.tag_id WHERE cb.checkout_id = c.id), '{}') AS tag_codes,
           coalesce((SELECT array_agg(dt.name ORDER BY dt.name) FROM checkout_bills cb JOIN table_sessions ts ON ts.id = cb.table_session_id
                     JOIN dining_tables dt ON dt.id = ts.table_id WHERE cb.checkout_id = c.id), '{}') AS table_names,
           (SELECT array_agg(DISTINCT p.method) FROM checkout_payments p WHERE p.checkout_id = c.id) AS methods,
           (SELECT bf.slip_no FROM backfill_entries bf WHERE bf.op_key = c.client_key ORDER BY bf.id LIMIT 1) AS backfill_slip_no,
           (SELECT coalesce(sum(r.amount), 0) FROM refunds r WHERE r.checkout_id = c.id AND r.status = 'completed')::bigint AS refunded_amount
    FROM checkouts c JOIN staff s ON s.id = c.operator_id
    WHERE (c.business_date = ${date} OR c.void_business_date = ${date}) AND c.store_id = ${currentStoreId()}
    ORDER BY c.id DESC`;
}

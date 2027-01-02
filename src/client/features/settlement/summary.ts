import { PAYMENT_METHODS, type PaymentMethod } from '@shared/labels';
import type { SettlementAnomaly, SettlementSummary } from '@shared/types';

/** 日结「异常与提醒」的类别名（日结页与 A4 日结单共用） */
export const ANOMALY_LABELS: Record<SettlementAnomaly['kind'], string> = {
  reversal: '撤销',
  cross_day_reversal: '跨日撤销',
  duplicate_blocked: '重复提交',
  rejected: '余额不足',
  abandoned: '作废待确认',
  balance_mismatch: '余额不符',
  chain_break: '流水不连续',
  checkout_void: '反结账',
  discount: '优惠 / 免单',
  ticket_override: '降档 / 免票',
  visit_cancel: '撤销误开的牌',
  line_void: '作废明细',
  backfill: '补录',
  refund: '退款单',
  refund_void: '作废退款单',
  member_refund: '储值退回',
  company_charge: '公司承担',
  ticket_downgrade: '门票降档',
  bill_unlock: '解开锁单',
  ticket_discount: '门票打折',
  line_discount: '单项打折',
  // CX70（店主 2026-12-07）
  group_buy: '团购券',
  manual_epay: '手工电子支付',
  deposit_refund: '押金 / 预付退款',
  ar_charge: '挂账',
  round_off: '自动抹零',
  wallet_bind: '补记会员用储值',
  no_dispatch: '只记账不派钟',
  away_overdue: '外出满 24 小时',
  away_no_prepay: '外出没收预付',
  pay_refund_back: '收款中原路退回',
  pay_refund_offline: '线下已退',
  pay_tx_reuse: '扫码收款挪用',
  ar_unit_new: '新建协议单位',
  member_phone_attach: '授权按手机号挂会员',
  member_detach: '撤下会员',
  member_pin_cancel: '取消消费密码',
  wallet_pay_grant: '授权储值付款',
  preauth: '预授权',
  overtime_dismiss: '取消超时提醒',
  guest_handled: '客人待处理：已处理',
  room_fee_revoke: '撤销计费（房费）',
  room_fee_payer: '房费换付费人',
  manual_consume_split: '手填扣储值超限',
};

/**
 * 实收合计：充值实收 + 结账里的现金类收款 − 当天的退款单（v0.7.20）（会员储值、团购券、优惠 / 免单、券抵扣不是本次实收），
 * 按收款方式核对抽屉与各收款账户
 */
export function receivedByMethod(s: SettlementSummary): {
  rows: { method: PaymentMethod; recharge: number; checkout: number; refund: number; total: number }[];
  total: number;
} {
  const rows = PAYMENT_METHODS.map((m) => {
    const recharge = s.recharge.byMethod.find((x) => x.method === m)?.amount ?? 0;
    const checkout = s.business.byMethod.find((x) => x.method === m)?.amount ?? 0;
    const refund = s.business.refunds?.byMethod.find((x) => x.method === m)?.amount ?? 0;
    return { method: m, recharge, checkout, refund, total: recharge + checkout - refund };
  }).filter((r) => r.recharge || r.checkout || r.refund);
  return { rows, total: rows.reduce((sum, r) => sum + r.total, 0) };
}

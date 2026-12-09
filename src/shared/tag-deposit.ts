// 手牌押金（8.2.1，docs/V8221_CASHIER.md 第 5 节）：客人外出留牌、去别的区域时收押金，一键退，结账时一起退掉抵扣。前后端共用。

/** 收押金的方式：现金、微信、支付宝、银行卡，或从会员储值扣 */
export const TAG_DEPOSIT_METHODS = ['cash', 'wechat', 'alipay', 'bank_card', 'wallet'] as const;
export type TagDepositMethod = (typeof TAG_DEPOSIT_METHODS)[number];
export const TAG_DEPOSIT_METHOD_LABELS: Record<TagDepositMethod, string> = { cash: '现金', wechat: '微信', alipay: '支付宝', bank_card: '银行卡', wallet: '会员储值' };

/**
 * 一笔押金最多多少（分）：硬上限 ¥100,000（8.3.28 I05 预付当前消费按此刻应收收，原来的 ¥10,000 不够）；
 * 门店在后台「收银台」设的上限（tagDepositMaxCents）不能超过它
 */
export const MAX_TAG_DEPOSIT = 10_000_000;
/**
 * 押金的种类（8.3.28 I05）：deposit 押金；current_bill_prepay 预付当前消费（防逃单，按此刻应收收，客人外出、A 离场帮 B 先付）；
 * group_master_prepay 团队主牌先离场的预付（I09）。结账时都照押金抵扣
 */
export const TAG_DEPOSIT_KINDS = ['deposit', 'current_bill_prepay', 'group_master_prepay'] as const;
export type TagDepositKind = (typeof TAG_DEPOSIT_KINDS)[number];
export const TAG_DEPOSIT_KIND_LABELS: Record<TagDepositKind, string> = { deposit: '押金', current_bill_prepay: '预付当前消费', group_master_prepay: '团队主牌预付' };
/** 预付当前消费的原因（与押金共用一张表，原因写这个） */
export const PREPAY_REASON = '预付当前消费';

/**
 * 预付当前消费的建议金额（8.3.28 I05，GET /api/frontdesk/visits/:id/prepay-quote）：口径同结账核对的这一张手牌——
 * 已挂明细 − 单项打折 + 此刻的门票 + 房费 − 已押着的押金 / 预付 = 建议收的（不低于 0）
 */
export interface PrepayQuote {
  visitId: number;
  tagCode: string;
  /** 算进来的手牌（这张在前，带 also 时还有一起结的那几张）；下面的金额都是这几张合起来的 */
  tagCodes: string[];
  billTotalCents: number;
  lineDiscountCents: number;
  ticketCents: number;
  roomFeeCents: number;
  /** CX06：结账时默认会带的优惠（登记着的团购券、整单调整、省得最多的会员折扣）、折后的服务费与抹零（@shared/checkout-payable） */
  groupBuyCents: number;
  adjustmentCents: number;
  memberDiscountCents: number;
  serviceFeeCents: number;
  /** 服务费的基数（优惠都扣完以后）与比例（万分之几） */
  serviceFeeBaseCents: number;
  serviceFeeBp: number;
  roundOffCents: number;
  /** 现在结要付多少（还没减押着的预付） */
  payableCents: number;
  heldPrepayCents: number;
  /** 还要收多少：payableCents − 押着的押金 / 预付，不小于 0 */
  currentDueCents: number;
  /** 此刻的门票下一次跳档的时刻（没有门票为 null）：确认单上写「之后新增与超时门票照常计费」 */
  nextJumpAt: string | null;
}
/** 收押金的常见原因（也能手填） */
export const TAG_DEPOSIT_REASONS = ['外出留牌', '去其他区域', '借用物品'] as const;

export type TagDepositRefundKind = 'manual' | 'checkout' | 'cancel';
export const TAG_DEPOSIT_REFUND_LABELS: Record<TagDepositRefundKind, string> = { manual: '退押金', checkout: '结账时退', cancel: '撤销来访时退' };

export interface TagDeposit {
  id: number;
  depositNo: string;
  visitId: number;
  method: TagDepositMethod;
  amount: number;
  memberId: number | null;
  memberName: string | null;
  /** 储值扣的：本金、赠金各扣了多少（退的时候原样退回原卡） */
  split: { principal: number; bonus: number } | null;
  reason: string;
  ref: string;
  /** 8.3.28 起：押金 / 预付当前消费 / 团队主牌预付；升级前的都是押金 */
  kind?: TagDepositKind;
  /** 谁付的（例如「由 A8075 代付当前消费」） */
  payerNote?: string;
  /** 收银台改版 CX12：在别的手牌结账时替这张先付的（发票由付款人开，CX14）；扫码付的多出、单独退都原路退回付款人（CX13）。8.4.50 以前的服务端不带 */
  paidByOther?: boolean;
  byScan?: boolean;
  staffName: string;
  createdAt: string;
  status: 'held' | 'refunded';
  refundKind: TagDepositRefundKind | null;
  refundedByName: string | null;
  refundedAt: string | null;
}

/**
 * CX58：一笔钱按各张此刻的应收拆开（最大余数法，分到的合计正好等于 amount）；各张都没有应收的平分。分到 0 的去掉
 */
export function splitPrepay<T>(amount: number, parts: readonly (T & { weight: number })[]): (T & { amount: number })[] {
  const w = parts.map((p) => Math.max(0, p.weight));
  const sum = w.reduce((a, b) => a + b, 0);
  const weights = sum > 0 ? w : parts.map(() => 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const base = weights.map((x) => Math.floor((amount * x) / total));
  let left = amount - base.reduce((a, b) => a + b, 0);
  const order = weights.map((x, i) => ({ i, rest: (amount * x) % total })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    base[o.i]! += 1;
    left -= 1;
  }
  return parts.map((p, i) => ({ ...p, amount: base[i]! })).filter((p) => p.amount > 0);
}

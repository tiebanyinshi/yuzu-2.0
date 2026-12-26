// 储值按每笔充值分开退（docs/WALLET_LOTS.md 第 1、5 节；CZT3–CZT6、CZT9、CZT14、CZT18）。
//
//   · 只有两种退法：退最近一笔（本店充的、应退大于 0 的最近一批），或全部结清（本店充的每一批）；金额由系统算，不能手填；
//   · 每一批应退 = 剩余本金 − 花掉的赠金（客人原因默认扣、门店原因默认不扣）− 扣回的折扣，最低 0；应退为 0 的不退，余额留着花；
//   · 退完这一批：退给客人的是本金，剩下的本金转收入，没用完的赠金作废（或按设置保留）；
//   · 整数分、纯函数，页面与服务端共用。

import { PAYMENT_METHODS, type PaymentMethod } from './labels';
import type { RefundPlanLine } from './member-refunds';
import type { Cents } from './money';
import type { ApprovalNeed } from './refund-requests';
import { lotRefundable } from './wallet-lots';

export type LotRefundMode = 'latest' | 'all';
export const LOT_REFUND_MODES = ['latest', 'all'] as const satisfies readonly LotRefundMode[];
export const LOT_REFUND_MODE_LABELS: Record<LotRefundMode, string> = { latest: '退最近一笔', all: '全部结清' };
export type LotRefundReasonKind = 'customer' | 'store';
export const LOT_REFUND_REASON_KIND_LABELS: Record<LotRefundReasonKind, string> = { customer: '客人原因', store: '门店原因' };

export interface LotRefundReason {
  name: string;
  kind: LotRefundReasonKind;
}

/** 退款设置（后台一张卡，店主改）；审批的两项（approval*）由退款审批用 */
export interface LotRefundPolicy {
  /** 花掉的赠金：从退款里扣 / 不扣 */
  bonusUsed: Record<LotRefundReasonKind, 'deduct' | 'ignore'>;
  /** 没用完的赠金：作废 / 保留 */
  bonusLeft: Record<LotRefundReasonKind, 'void' | 'keep'>;
  reasons: LotRefundReason[];
  /** 随充值送的、没用的券 */
  coupons: 'void' | 'keep';
  /** 开过发票还没红冲：暂缓（店主放行要写原因）/ 只提醒 */
  invoice: 'hold' | 'warn';
  /** 各付款方式付了多少天以内能原路退；空 = 不限 */
  routeDays: Partial<Record<PaymentMethod, number | null>>;
  /** 充值后多少天内退的，扣回已享受的折扣（只对客人原因）；空 = 不扣 */
  clawbackDays: number | null;
  /** 近 approvalDays 天累计退超过多少要走申请（分，0 = 每笔都要） */
  approvalLimit: Cents;
  approvalDays: number;
}

export const DEFAULT_LOT_REFUND_POLICY: LotRefundPolicy = {
  bonusUsed: { customer: 'deduct', store: 'ignore' },
  bonusLeft: { customer: 'void', store: 'void' },
  reasons: [
    { name: '个人原因', kind: 'customer' },
    { name: '搬家', kind: 'customer' },
    { name: '门店停业', kind: 'store' },
    { name: '门店搬迁', kind: 'store' },
  ],
  coupons: 'void',
  invoice: 'hold',
  routeDays: { wechat: 365 },
  clawbackDays: null,
  approvalLimit: 500_000,
  approvalDays: 30,
};
export const MAX_LOT_REFUND_REASONS = 20;

/** 库里存的补齐成完整的一份（以后加的项按默认） */
export function normalizeLotRefundPolicy(raw: unknown): LotRefundPolicy {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Partial<LotRefundPolicy>;
  const d = DEFAULT_LOT_REFUND_POLICY;
  const routeDays = v.routeDays ?? d.routeDays;
  return {
    ...d,
    ...v,
    bonusUsed: { ...d.bonusUsed, ...v.bonusUsed },
    bonusLeft: { ...d.bonusLeft, ...v.bonusLeft },
    reasons: v.reasons?.length ? v.reasons.map((r) => ({ name: r.name, kind: r.kind })) : d.reasons,
    routeDays: Object.fromEntries(PAYMENT_METHODS.flatMap((m) => (routeDays[m] === undefined || routeDays[m] === null ? [] : [[m, routeDays[m]]]))),
  };
}

/** 算退款要的一批：先充的在前 */
export interface LotRefundInput {
  lotId: number;
  principalLeft: Cents;
  bonusUsed: Cents;
  bonusLeft: Cents;
  /** 这一批上已经享受的折扣里要扣回多少（不在扣回期内为 0） */
  clawback: Cents;
}

export interface LotRefundAmounts {
  lotId: number;
  out: Cents;
  converted: Cents;
  clawback: Cents;
  bonusVoid: Cents;
}

/** 挑出要退的批，算每一批退多少、转收入多少、作废多少赠金；应退为 0 的不在里面 */
export function lotRefundAmounts(lots: readonly LotRefundInput[], mode: LotRefundMode, kind: LotRefundReasonKind, policy: Pick<LotRefundPolicy, 'bonusUsed' | 'bonusLeft'>): LotRefundAmounts[] {
  const rows = lots.flatMap((l) => {
    const r = lotRefundable(l, { deductBonusUsed: policy.bonusUsed[kind] === 'deduct', clawback: kind === 'customer' ? l.clawback : 0 });
    return r.out > 0 ? [{ lotId: l.lotId, ...r, bonusVoid: policy.bonusLeft[kind] === 'void' ? l.bonusLeft : 0 }] : [];
  });
  return mode === 'latest' ? rows.slice(-1) : rows;
}

/** 退的一批 */
export interface LotRefundLot extends LotRefundAmounts {
  /** 最初那笔充值（合并搬来的顺着找回去）；期初、更早的余额为空 */
  rechargeId: number | null;
  docNo: string;
  /** 充值的营业日 */
  date: string;
  /** 充的本金（扣掉启用以前退过的）、花在这笔上的钱（含赠金）、还剩的本金 */
  paid: Cents;
  spent: Cents;
  principalLeft: Cents;
}

export interface LotRefundPlan {
  mode: LotRefundMode;
  reasonKind: LotRefundReasonKind;
  reasonName: string;
  /** 这次花掉的赠金从退款里扣不扣（按这类原因的退款设置） */
  bonusDeducted: boolean;
  lots: LotRefundLot[];
  /** 按原收款方式退的每一行；rechargedOn 是原充值的营业日（没有原收款的为空） */
  lines: (RefundPlanLine & { rechargedOn: string | null })[];
  /** 退给客人的钱 */
  out: Cents;
  /** 转收入的本金（含扣回的折扣 clawback） */
  converted: Cents;
  clawback: Cents;
  bonusVoid: Cents;
  /** 不能退的原因 */
  blocked: string | null;
}

/** 服务端算的一份，另带页面要显示的 */
export interface LotRefundPlanDetail extends LotRefundPlan {
  /** 退完以后卡里还剩（本金 + 赠金，所有门店） */
  left: Cents;
  /** 一起作废的券有几张 */
  coupons: number;
  /** 在别的店充的、还有本金的：要到那家店退 */
  elsewhere: { storeId: number; storeName: string; amount: Cents }[];
}

/** 退储值页面打开时读的 */
export type LotRefundPreview =
  | { enabled: false }
  | {
      enabled: true;
      plan: LotRefundPlanDetail;
      reasons: LotRefundReason[];
      /** 为什么要走审批；空 = 可以当场授权 */
      needs: ApprovalNeed[];
      grade: { from: string; to: string } | null;
      onlineRoute: boolean;
    };

/** 弹窗顶上那句「退的钱怎么算」：跟着这次实际用的算法走 */
export function lotRefundFormula(p: Pick<LotRefundPlan, 'bonusDeducted' | 'reasonKind' | 'clawback'>): string {
  const less = p.clawback > 0 ? ' − 扣回已享受的折扣' : '';
  return p.bonusDeducted ? `退的钱 = 充的钱 − 花在这笔上的钱${less}` : `退的钱 = 这笔还剩的本金${less}。${LOT_REFUND_REASON_KIND_LABELS[p.reasonKind]}，花掉的赠金不扣`;
}

/**
 * 一笔里「充 − 花」与「退」差在哪：没扣的赠金、扣回的折扣。退 = 充 − 花 + 没扣的赠金 − 扣回的折扣。
 * bonusDeducted 不知道的（已经入账的退款单）由转收入与扣回折扣倒推：转收入全是扣回的折扣，就是没扣赠金
 */
export function lotRefundGap(l: { paid: Cents; spent: Cents; out: Cents; converted: Cents }, bonusDeducted: boolean): { bonusKept: Cents; clawback: Cents } {
  const bonusUsed = l.spent + l.out + l.converted - l.paid;
  return bonusDeducted ? { bonusKept: 0, clawback: l.converted - bonusUsed } : { bonusKept: bonusUsed, clawback: l.converted };
}
export const refundBonusDeducted = (r: { converted: Cents; clawback: Cents }): boolean => r.converted > r.clawback;

/** 两个日子（YYYY-MM-DD）差几天 */
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

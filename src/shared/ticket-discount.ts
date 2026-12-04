// 门票打折 / 赠送 / 改价（8.3.32，店主 2026-12-03《发卡台与收银台优化 PRD》I16；docs/CASHIER_V8326.md 第 17 节）。前后端共用。
//   · 门票在结账前不是账单上的一行（按在店时长随时跳档），打的折记在 visit_ticket_adjustments（打折 / 赠送 / 改价，一位客人同时只有一条有效的），
//     结账时门票挂上账单以后，自动记成那一行的单项折扣（bill_line_discounts），以后的日结、对账、退款单都照单项打折处理；
//   · 按折扣打的（打折）与赠送：门票跳档、降档、换票种以后照同一个折扣算（折扣是授权过的，价钱跟着门票走）；
//   · 改价：绑定改价那一刻的门票原价。门票价钱变了（跳档、降档、换票种）这条改价就失效，结账前要恢复原价再重新改。

import { discountedAmount, rateLabel } from './line-discount';

/** 打折的方式：rate 按折扣 / fixed 改成一个价 / free 赠送（PRD 的 amount 减一个数暂不用） */
export type TicketDiscountMode = 'rate' | 'fixed' | 'free';

/** 一位客人门票上有效的那条打折（详情、核对用） */
export interface TicketDiscountView {
  id: number;
  mode: TicketDiscountMode;
  /** 按折扣：收原价的百分之几（80 = 八折）；改价、赠送为 null */
  rate: number | null;
  /** 打折那一刻的门票原价（分） */
  listAmount: number;
  /** 改价：改成多少（分）；别的为 null */
  fixedAmount: number | null;
  /** 按此刻的门票算：收多少、少收多少（失效的改价两项都按不打折算） */
  finalAmount: number;
  discount: number;
  /** 改价失效：门票价钱变了（跳档、降档、换票种），结账前要恢复原价再重新改 */
  stale: boolean;
  reason: string;
  operatorId: number;
  byName: string;
  approvedByName: string | null;
  at: string;
}

/** 门票上的打折按此刻的门票原价算：收多少、少收多少、改价有没有失效 */
export function ticketDiscountNow(
  d: { mode: TicketDiscountMode; rate: number | null; listAmount: number; fixedAmount: number | null },
  amount: number,
): { finalAmount: number; discount: number; stale: boolean } {
  if (amount <= 0) return { finalAmount: 0, discount: 0, stale: false };
  if (d.mode === 'free') return { finalAmount: 0, discount: amount, stale: false };
  if (d.mode === 'rate') {
    const finalAmount = Math.min(amount, discountedAmount(amount, d.rate ?? 100));
    return { finalAmount, discount: amount - finalAmount, stale: false };
  }
  if (amount !== d.listAmount || d.fixedAmount === null || d.fixedAmount >= amount) return { finalAmount: amount, discount: 0, stale: amount !== d.listAmount };
  return { finalAmount: d.fixedAmount, discount: amount - d.fixedAmount, stale: false };
}

/** 账单上门票那一行的小标签：「赠送」「8 折」「改价」 */
export const ticketDiscountTag = (d: Pick<TicketDiscountView, 'mode' | 'rate'>) => (d.mode === 'free' ? '赠送' : d.mode === 'rate' && d.rate !== null ? rateLabel(d.rate) : '改价');

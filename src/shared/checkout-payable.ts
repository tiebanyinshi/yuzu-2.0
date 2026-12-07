// 结账核对以后「现在结要付多少」（店主 2026-12-07 CX06 / P2：预付建议按结账同一套算法算；预结单、全团预付也用它）：
// 结账核对的应收（不含服务费）− 单项打折，再带上结账时默认会带的优惠——登记着的团购券、覆盖正好是这几张的整单调整
// （有它就不打会员折扣）、没有整单调整时省得最多的会员折扣——服务费按这些都扣完以后算（CX03），最后按档抹零。
// 收银员在收款里另选的券、次卡、优惠不在这里（选了以后收款面板按同一个算法重算）。

import type { CheckoutPreview } from './checkout';
import { checkoutRoundOff, checkoutServiceFee, withServiceFees } from './frontdesk-billing';

export interface PreviewPayable {
  /** 应收（不含服务费） */
  gross: number;
  lineDiscount: number;
  groupBuy: number;
  /** 整单调整（打折 / 减免）带的那一笔 */
  adjustment: number;
  memberDiscount: number;
  serviceFee: number;
  /** 服务费的基数（优惠都扣完以后） */
  serviceFeeBase: number;
  roundOff: number;
  /** 现在结要付多少 */
  payable: number;
}

const sameIds = (a: readonly number[], b: readonly number[]) => a.length === b.length && [...a].sort((x, y) => x - y).every((x, i) => x === [...b].sort((m, n) => m - n)[i]);

export function previewPayable(p: CheckoutPreview): PreviewPayable {
  const ids = p.visits.map((v) => Number(v.visitId));
  const lineDiscount = p.lineDiscountAmount ?? 0;
  const groupBuy = p.groupBuyAmount ?? 0;
  const adj = (p.billAdjustments ?? []).find((a) => sameIds(a.visitIds.map(Number), ids));
  const adjustment = adj?.amount ?? 0;
  const memberDiscount = adj ? 0 : (p.memberDiscounts?.[0]?.amount ?? 0);
  const benefits = [
    { method: 'coupon', amount: groupBuy },
    { method: 'discount', amount: adjustment },
    { method: 'member_discount', amount: memberDiscount },
  ].filter((b) => b.amount > 0);
  const fee = checkoutServiceFee(p.serviceFee, benefits);
  const due = p.totalAmount + fee.amount - lineDiscount;
  const round = checkoutRoundOff(due, benefits, withServiceFees(p.roundOff, fee.byVisit)).amount;
  return {
    gross: p.totalAmount,
    lineDiscount,
    groupBuy,
    adjustment,
    memberDiscount,
    serviceFee: fee.amount,
    serviceFeeBase: fee.base,
    roundOff: round,
    payable: Math.max(0, due - groupBuy - adjustment - memberDiscount - round),
  };
}

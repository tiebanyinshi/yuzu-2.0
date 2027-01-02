// 结账核对以后「现在结要付多少」（店主 2026-12-07 CX06 / P2：预付建议按结账同一套算法算；预结单、全团预付也用它）：
// 结账核对的应收（不含服务费）− 单项打折，再带上结账时默认会带的优惠——覆盖正好是这几张的整单调整、省得最多的会员折扣
// （有整单调整时要开了「可与其他优惠同享」才带，WCP-D6）、登记着的团购券（通用的抵会员折扣抵完剩下的，Codex #169）——
// 服务费按这些都扣完以后算（CX03），最后按档抹零。收银台 useStagedDue 带的是同一批，改一处要两处一起改。
// 收银员在收款里另选的券、次卡、优惠不在这里（选了以后收款面板按同一个算法重算）。

import type { CheckoutPreview } from './checkout';
import { checkoutRoundOff, checkoutServiceFee, withServiceFees } from './frontdesk-billing';
import { groupBuyDueOf } from './group-buy';
import { waivedOf } from './tag-deposit';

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
  const adj = (p.billAdjustments ?? []).find((a) => sameIds(a.visitIds.map(Number), ids));
  const adjustment = adj?.amount ?? 0;
  const top = p.memberDiscounts?.[0];
  const memberDiscount = top && (!adj || top.stackable) ? top.amount : 0;
  // 结账核对给的是没用会员折扣时能抵多少：会员折扣先抵，通用券最多抵剩下的；抵门票、项目的不受影响。券不能抵的（套餐成交价、
  // 一步结束的房费）不在能抵的里面，不重算就会拿券和会员折扣一起去减它们。核对给的已经更少的照它（团队分账先调小过，CX100）
  const covered = (p.groupBuys ?? []).reduce((n, h) => n + (h.coveredCents === null ? 0 : h.amount), 0);
  const groupBuy = Math.min(p.groupBuyAmount ?? 0, Math.max(covered, groupBuyDueOf(p, p.totalAmount - lineDiscount) - memberDiscount));
  const benefits = [
    { method: 'coupon', amount: groupBuy },
    { method: 'discount', amount: adjustment },
    { method: 'member_discount', amount: memberDiscount },
  ].filter((b) => b.amount > 0);
  const fee = checkoutServiceFee(p.serviceFee, benefits);
  const due = p.totalAmount + fee.amount - lineDiscount;
  // CX95：押着的团员预付上记的零头算进这次的抹零（主手牌不再替团员补零头）
  const round = checkoutRoundOff(due, benefits, withServiceFees(p.roundOff, fee.byVisit), waivedOf(p.deposits)).amount;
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

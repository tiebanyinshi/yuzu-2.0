// 团员结账打会员折扣（店主 2026-12-25 CX104，docs/CASHIER_REVAMP.md 第 15.9 节）：前后端共用的类型与一个分摊的算法。
//   · 离场时在他自己付的那几行里打省得最多的一种会员折扣，省多少按几行的合计算一次（discountOff，M47），不逐行算；
//   · 最后一起结账时要落到每一行上（记成那一行的自动折扣），按各行他自己付的比例分、最大余数法，加起来正好是合计。

import { discountOff } from './benefits';
import { splitPrepay } from './tag-deposit';

/** 他自己付的一行明细：付了多少（折前）、这次折到了没有 */
export interface LeaveDiscountLine {
  lineId: number;
  amount: number;
  hit: boolean;
}

/** 团员结账离场时打的会员折扣（离场核对给的就是离场时存的那一份，team_leave_discounts） */
export interface LeaveMemberDiscount {
  memberId: number;
  benefitId: number;
  version: number;
  /** 付几成（百分比，90 = 九折） */
  rate: number;
  /** 折到的那几行他自己付的合计（分，折前）、省了多少 */
  base: number;
  amount: number;
  /** 「整张账单折扣（L4·初 9 折）」 */
  label: string;
  /** 他自己付的全部明细，没折到的也在：最后一起结账时一样不再打会员折扣 */
  lines: LeaveDiscountLine[];
  /** 门票（含并进门票的畅玩券）他自己付了多少（没付为 0）、折到了没有 */
  ticketCents: number;
  ticketHit: boolean;
}

/** 按每行他自己付的（weight）分省下的合计：分到 0 的去掉。每行不超过那一行（付几成至少 1 成） */
export function leaveDiscountSplit<T>(rows: readonly (T & { weight: number })[], rate: number): (T & { weight: number; amount: number })[] {
  const total = discountOff(
    rows.reduce((n, r) => n + r.weight, 0),
    rate,
  );
  return total > 0 ? splitPrepay<T & { weight: number }>(total, rows) : [];
}

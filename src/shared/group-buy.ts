// 团购券收款前登记（8.3.34，店主 2026-12-03《发卡台与收银台优化 PRD》I19；docs/CASHIER_V8326.md 第 21 节）。
// 收银台在账单上扫团购券，写明抵哪位客人的门票、账单上的哪几项（都不写是通用代金券）；结账核对与结账都按这里算每张抵多少：
//   · 先算抵了门票、项目的：能抵的 = 它抵的那几项此刻的金额（扣掉单项打折、门票打折），抵扣 = 面值与能抵的较小的那个；
//   · 再按登记先后算通用的：能抵的 = 应收（扣掉单项打折）减去会员折扣、店内券、次卡抵掉的（它们按价钱算，先抵；通用代金券像钱，
//     抵剩下的。Codex 在 #169 报：原来不扣它们，会员 ¥100 的账单登一张 ¥100 通用券，会员折扣照样自动带上，收款合计多出来结不了账）
//     再减去前面几张抵掉的；
//   · 抵扣不让收银员改小（不截断面值）：面值比能抵的多，多出来的不找零，这张券抵到 0 为止；
//   · 整单打折、减免的基数 = 应收 − 单项打折 − 团购券抵掉的（团购券抵过的不再打折、减免）。

import type { CheckoutPreview, CouponPlatform } from './checkout';

/** 一张登记着的团购券（金额单位分） */
export interface GroupBuyHold {
  id: number;
  visitId: number;
  tagCode: string;
  platform: CouponPlatform;
  code: string;
  dealName: string;
  faceCents: number;
  coverTicket: boolean;
  lineIds: number[] | null;
  verificationId: number | null;
  /**
   * CX100：团员结账离场时这张抵了他自己付的多少（分）。有它的，最后一起结账最多抵这么多——面值再大也不多抵主手牌的。
   * 没在离场时用过的为 null，照面值算；升级前的服务端没有
   */
  leaveCents?: number | null;
  /** CX100：离场时抵过、正等团队一起结账的，不能撤（服务端 removeGroupBuyHold 同一个判断）；升级前的服务端没有 */
  fixed?: boolean;
  createdByName: string;
  createdAt: string;
}

/** 结账核对里的团购券：此刻抵多少、抵的是什么 */
export interface GroupBuyHoldView extends GroupBuyHold {
  /** 此刻抵扣（面值与能抵的较小的那个） */
  amount: number;
  /** 抵门票、项目的：那几项此刻一共多少（通用代金券为空） */
  coveredCents: number | null;
  /** 抵什么（门票、几项、通用） */
  coverText: string;
  /** 用不上的原因（抵的项目不在了、账单已经抵完）；有它的不能结账，要先撤掉 */
  problem: string | null;
}

/** 一张券登记时最多抵几项（与表上的约束一致） */
export const GROUP_BUY_MAX_LINES = 50;
/** 一位客人最多登记几张 */
export const GROUP_BUY_MAX_PER_VISIT = 10;

export function groupBuyCoverText(h: Pick<GroupBuyHold, 'coverTicket' | 'lineIds'>): string {
  const n = h.lineIds?.length ?? 0;
  if (h.coverTicket && n > 0) return `抵门票和 ${n} 项`;
  if (h.coverTicket) return '抵门票';
  if (n > 0) return `抵 ${n} 项`;
  return '通用代金券';
}

const isCovered = (h: Pick<GroupBuyHold, 'coverTicket' | 'lineIds'>) => h.coverTicket || (h.lineIds?.length ?? 0) > 0;
/** 这张券最多抵多少：离场时抵过的照那时的数（CX100），别的照面值 */
const mostOf = (h: GroupBuyHold) => h.leaveCents ?? h.faceCents;

/**
 * 每张抵多少。lineNet：账单上有效明细此刻的金额（扣掉单项打折），不在里面的（作废了、不在这几张账单上）按 0；
 * ticketNet：每位客人的门票此刻的金额（扣掉门票打折，没选票种、免票按 0）；due：应收减单项打折（含门票打折）；
 * benefit：这次会员折扣、店内券、次卡一共抵掉的（结账按收款里的；结账核对按没用它们的 0 给，收银台按选好的用 withBenefit 重算通用的）
 */
export function applyGroupBuys(
  holds: readonly GroupBuyHold[],
  o: { lineNet: ReadonlyMap<number, number>; ticketNet: ReadonlyMap<number, number>; due: number; benefit?: number },
): { items: GroupBuyHoldView[]; total: number } {
  const byId = [...holds].sort((a, b) => a.id - b.id);
  const out = new Map<number, GroupBuyHoldView>();
  let total = 0;
  for (const h of byId.filter(isCovered)) {
    const cap = (h.coverTicket ? (o.ticketNet.get(h.visitId) ?? 0) : 0) + (h.lineIds ?? []).reduce((n, id) => n + (o.lineNet.get(id) ?? 0), 0);
    const amount = Math.min(mostOf(h), Math.max(0, cap));
    total += amount;
    out.set(h.id, {
      ...h,
      amount,
      coveredCents: cap,
      coverText: groupBuyCoverText(h),
      problem: amount > 0 ? null : '它抵的门票、项目已经不在账单上（或是 0 元），请撤掉这张券，按现在的账单重新登记',
    });
  }
  return fillGeneral(byId, out, total, o.due - (o.benefit ?? 0));
}

/**
 * 通用团购券能抵的基数：应收（不含服务费）减单项打折后，再扣掉不进通用团购券抵扣的团队套餐成交价 / 保底差额（TD10）
 * 与收银台一步退房、一步结束挂的房费（JG52），与服务端 checkout-preview.ts / checkout.ts 同一口径。收银台与预结单（checkout-payable.ts）共用
 */
export function groupBuyDueOf(p: Pick<CheckoutPreview, 'visits'> | undefined, due: number): number {
  if (!p) return due;
  let excluded = 0;
  for (const v of p.visits) {
    if (v.deal) excluded += v.deal.price + v.deal.shortfall;
    for (const f of v.stayFees ?? []) excluded += f.amount;
    for (const f of v.usageFees ?? []) excluded += f.amount;
  }
  return Math.max(0, due - excluded);
}

/**
 * 收银台按这次实际用的会员折扣、店内券、次卡（benefit）重算通用代金券抵多少（抵门票、项目的不变：它们抵过的不进这几样）。
 * items 是结账核对给的（没用这几样时算的）；due 同 applyGroupBuys
 */
export function withBenefit(items: readonly GroupBuyHoldView[], due: number, benefit: number): { items: GroupBuyHoldView[]; total: number } {
  const byId = [...items].sort((a, b) => a.id - b.id);
  const out = new Map<number, GroupBuyHoldView>();
  let total = 0;
  for (const h of byId.filter(isCovered)) {
    out.set(h.id, h);
    total += h.amount;
  }
  return fillGeneral(byId, out, total, due - benefit);
}

/**
 * 按登记先后算通用的：能抵的 = left − 前面已经抵掉的（含抵门票、项目的）。团员离场时抵过的（CX100）排在没抵过的前面：
 * 那位已经少付了这么多，主手牌的券先占满了就轮不到它、成了「用不上」
 */
function fillGeneral<H extends GroupBuyHold>(byId: readonly H[], out: Map<number, GroupBuyHoldView>, coveredTotal: number, left: number): { items: GroupBuyHoldView[]; total: number } {
  let total = coveredTotal;
  const general = byId.filter((h) => !isCovered(h));
  for (const h of [...general.filter((x) => x.leaveCents != null), ...general.filter((x) => x.leaveCents == null)]) {
    const amount = Math.min(mostOf(h), Math.max(0, left - total));
    total += amount;
    out.set(h.id, { ...h, amount, coveredCents: null, coverText: groupBuyCoverText(h), problem: amount > 0 ? null : '账单已经抵完了，这张券用不上，请撤掉' });
  }
  return { items: byId.map((h) => out.get(h.id)!), total };
}

// 团购券收款前登记（8.3.34，店主 2026-12-03《发卡台与收银台优化 PRD》I19；docs/CASHIER_V8326.md 第 21 节）。
// 收银台在账单上扫团购券，写明抵哪位客人的门票、账单上的哪几项（都不写是通用代金券）；结账核对与结账都按这里算每张抵多少：
//   · 先算抵了门票、项目的：能抵的 = 它抵的那几项此刻的金额（扣掉单项打折、门票打折），抵扣 = 面值与能抵的较小的那个；
//   · 再按登记先后算通用的：能抵的 = 应收（扣掉单项打折）减去前面几张抵掉的；
//   · 抵扣不让收银员改小（不截断面值）：面值比能抵的多，多出来的不找零，这张券抵到 0 为止；
//   · 整单打折、减免的基数 = 应收 − 单项打折 − 团购券抵掉的（团购券抵过的不再打折、减免）。

import type { CouponPlatform } from './checkout';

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

/**
 * 每张抵多少。lineNet：账单上有效明细此刻的金额（扣掉单项打折），不在里面的（作废了、不在这几张账单上）按 0；
 * ticketNet：每位客人的门票此刻的金额（扣掉门票打折，没选票种、免票按 0）；due：应收减单项打折（含门票打折）
 */
export function applyGroupBuys(
  holds: readonly GroupBuyHold[],
  o: { lineNet: ReadonlyMap<number, number>; ticketNet: ReadonlyMap<number, number>; due: number },
): { items: GroupBuyHoldView[]; total: number } {
  const byId = [...holds].sort((a, b) => a.id - b.id);
  const covered = byId.filter((h) => h.coverTicket || (h.lineIds?.length ?? 0) > 0);
  const general = byId.filter((h) => !(h.coverTicket || (h.lineIds?.length ?? 0) > 0));
  const out = new Map<number, GroupBuyHoldView>();
  let total = 0;
  for (const h of covered) {
    const cap = (h.coverTicket ? (o.ticketNet.get(h.visitId) ?? 0) : 0) + (h.lineIds ?? []).reduce((n, id) => n + (o.lineNet.get(id) ?? 0), 0);
    const amount = Math.min(h.faceCents, Math.max(0, cap));
    total += amount;
    out.set(h.id, {
      ...h,
      amount,
      coveredCents: cap,
      coverText: groupBuyCoverText(h),
      problem: amount > 0 ? null : '它抵的门票、项目已经不在账单上（或是 0 元），请撤掉这张券，按现在的账单重新登记',
    });
  }
  for (const h of general) {
    const left = Math.max(0, o.due - total);
    const amount = Math.min(h.faceCents, left);
    total += amount;
    out.set(h.id, { ...h, amount, coveredCents: null, coverText: groupBuyCoverText(h), problem: amount > 0 ? null : '账单已经抵完了，这张券用不上，请撤掉' });
  }
  return { items: byId.map((h) => out.get(h.id)!), total };
}

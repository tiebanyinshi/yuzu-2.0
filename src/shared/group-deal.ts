// 团队套餐第二期：结账按成交价收（店主 2026-12-11，docs/GROUP_DEAL_PRICE.md 第 5 节，TD5、TD7–TD10、TD12）。纯函数，
// 结账核对、结账、团员分账、定金估算共用（tests/group-deal-unit.test.ts）。
//
//   · 选了清单套餐、预订记着每人成交价的团：每张牌收 1 份成交价（没用完的不退，TD5）；套餐内用掉的明细按清单抵掉（份数、档位同分账的
//     quotaCover），门票只抵清单上那张票的单价——超时跳档、换了贵的票种，超出的照收；清单外的、份数用完的按门市价另算；
//   · 保底差额（TD3）：实到人数（这张预订发过的牌，撤销的不算）不足保底人数的，主手牌最后一起结的那一单收 成交价 × 差的人数；
//   · 不叠加优惠（TD10）：抵到的明细打过折（单项打折、门票打折）或登了团购券的，先撤下再结账。

import { quotaCover, type GroupQuotaLine, type QuotaCharge } from './group-reception';
import { formatYuan } from './money';

/** 这位团员账上的一笔，套餐能不能抵（ref：line:明细编号 / ticket / pass:第几张 / leisure / room:第几笔 / meal） */
export interface DealCharge {
  ref: string;
  name: string;
  /** amount 是门市价（分）；套餐抵不了的（按规则自动折过的、随票餐费、房费）amount 记 0，不占份数 */
  quota: QuotaCharge;
  /** 打过人工折扣（单项打折、门票打折） */
  manual?: boolean;
  /** 登了团购券 */
  groupBuy?: boolean;
}

/**
 * 每一笔套餐抵多少（分）：同 quotaCover（按账上的先后顺序用份数），只是门票一律按「换了票种」算——抵清单上那张票的单价，超出的照收
 */
export function dealCover(quota: readonly GroupQuotaLine[], charges: readonly Pick<DealCharge, 'quota'>[]): number[] {
  return quotaCover(
    quota.map((q) => (q.kind === 'ticket' ? { ...q, refId: -1 } : q)),
    charges.map((c) => c.quota),
  );
}

export interface DealVisitPlan {
  /** 这张牌的套餐 1 份（成交价，分） */
  deal: number;
  /** 抵掉的（只列大于 0 的），ref 同 DealCharge */
  covered: { ref: string; name: string; amount: number }[];
  coveredTotal: number;
  /** 不能结的原因（TD10：抵到的明细打过折、登了团购券） */
  blockers: string[];
}

/** 一张牌按套餐怎么收：1 份成交价，套餐内的按清单抵掉 */
export function dealVisitPlan(tagCode: string, deal: number, quota: readonly GroupQuotaLine[], charges: readonly DealCharge[]): DealVisitPlan {
  const cover = dealCover(quota, charges);
  const covered: DealVisitPlan['covered'] = [];
  const blockers: string[] = [];
  charges.forEach((c, i) => {
    const m = cover[i]!;
    if (m <= 0) return;
    covered.push({ ref: c.ref, name: c.name, amount: m });
    if (c.manual) blockers.push(`手牌 ${tagCode} 的「${c.name}」在团队套餐内，不能再打折：先撤销打折再结账`);
    if (c.groupBuy) blockers.push(`手牌 ${tagCode} 的「${c.name}」在团队套餐内，不能用团购券：先撤下这张团购券再结账`);
  });
  return { deal, covered, coveredTotal: covered.reduce((n, c) => n + c.amount, 0), blockers };
}

/** 保底差额（分）：实到不足保底人数时 成交价 × 差的人数；没设保底为 0 */
export function dealShortfall(deal: number, arrived: number, minCount: number | null): { count: number; amount: number } {
  const count = minCount === null ? 0 : Math.max(0, minCount - arrived);
  return { count, amount: deal * count };
}

/** 套餐那一行的名字（账单、结账单、打印） */
export const dealLineName = (packageName: string | null) => `团队套餐${packageName ? ` · ${packageName}` : ''}（1 份）`.slice(0, 48);
/** 保底差额那一行的名字 */
export const dealMinLineName = (count: number) => `团队套餐保底差额（${count} 人）`;

/** 主手牌结账前的提醒：实到几人、保底几人、这次收几人保底差额，结完不能再发牌（TD9） */
export function dealSettleNote(a: { deal: number; arrived: number; minCount: number | null }): string {
  const s = dealShortfall(a.deal, a.arrived, a.minCount);
  const head = `团队套餐按成交价 ${formatYuan(a.deal)}/人收：实到 ${a.arrived} 人${a.minCount !== null ? `、保底 ${a.minCount} 人` : ''}`;
  const min = s.count > 0 ? `，这次收 ${s.count} 人保底差额 ${formatYuan(s.amount)}` : '';
  return `${head}${min}。结完这张预订不能再发牌，还有人没到请等人到齐再结`;
}

/** 结账核对里的一个套餐团（checkout-preview 给页面）：保底差额、结账前的提醒、不能结的原因 */
export interface GroupDealView {
  groupId: number;
  bookingNo: string;
  teamName: string;
  packageName: string | null;
  /** 每人成交价（分） */
  price: number;
  /** 实到人数：这张预订发过的牌（撤销的不算） */
  arrived: number;
  minCount: number | null;
  /** 主手牌的手牌号；没指定主手牌为 null */
  masterTag: string | null;
  /** 这次结账里这个团的几张 */
  visitIds: number[];
  /** 保底差额（主手牌在这次里才收，已算进主手牌的应收） */
  shortfall: { count: number; amount: number } | null;
  /** 主手牌最后一起结时的提醒（dealSettleNote）；主手牌不在这次里为空 */
  note: string;
  /** 不能结的原因（TD8 主手牌不在这次里、TD10 套餐内的打过折或登了团购券）；有就不能结 */
  blockers: string[];
}

/** TD8：选了套餐的团，团员不能撇开主手牌结（团员离场照旧），套餐由主手牌最后一起结 */
export function dealMasterBlocker(teamName: string, masterTag: string | null): string {
  return masterTag
    ? `团队「${teamName}」选了套餐，套餐由主手牌最后一起结：把主手牌 ${masterTag} 一起勾上；团员要先走的办「团员离场」`
    : `团队「${teamName}」选了套餐，还没有主手牌：先在团队里指定主手牌，套餐由主手牌最后一起结`;
}

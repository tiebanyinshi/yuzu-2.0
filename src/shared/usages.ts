// 开单即占用（D37 / D39，v0.7.19，见 docs/FLOORPLAN_FINISH.md 第 1 节）：派对房、宠物轰趴房、娱乐室不派技师，
// 按「有开着的使用单」算在用，结束、使用人结账、撤销来访或撤单后释放。使用人是在店客人（手牌），费用是手牌账单上的普通明细。

import type { PartyRoomPriceView } from './party-room-price';

/** 开单即占用的业态（后台可改，待确认） */
export const DEFAULT_USAGE_BUSINESS_TYPES = ['派对房', '宠物轰趴房', '娱乐室'] as const;

/**
 * 派对房等的计费（v0.7.28，N2，待确认）：按业态设。房费项目、开台费项目都是价目表里的项目——
 * 房费项目的价格是每小时多少，项目的分类就是部门营业额里的部门；开台费按它的价格收一次（不设就不收）。
 * 用了多久：起步时长以内按起步算，之后每「计费单位」分钟计一次，不足一个单位按一个单位。
 */
export interface UsagePricing {
  feeItemId: number;
  minMinutes: number;
  stepMinutes: number;
  openFeeItemId: number | null;
  /**
   * 8.2.20 加钟价（分，每个计费单位）：设了就是「基础价含时长 + 加钟」——房费项目的价格是基础价、含起步时长，
   * 起步以后每个计费单位按加钟价另记（价目表「39/2h，加钟/19.9」）；不设（旧数据没有这一项）照每小时价算
   */
  extraPrice?: number | null;
  /**
   * 手填的房费价格（分，2026-12-07 店主）：填了就按它算（每小时价，或设了加钟价时的基础价），房费项目只决定记到哪个部门；
   * 不填（旧数据没有这一项）按房费项目的价格
   */
  hourPrice?: number | null;
}

/** 餐饮这几个部门的项目不能当房费（店主 2026-12-07：计费只列对应的项目，不出现餐饮） */
export const DINING_CATEGORY_RE = /餐|饮|出品|厨|酒水|茶点|小吃/;

/**
 * 房费、开台费可以选哪些项目：不要技师的、不是餐饮部门的；和这个业态对得上的（名称或价目表分类里有业态名，去掉末尾「房」「室」也算）排在前面。
 * 返回 [对应的, 其余可选的]
 */
export function usageFeeItems<T extends { name: string; category: string; technicianRequired: boolean; catalogCategory?: { name: string } | null }>(
  items: readonly T[],
  businessType: string,
): [T[], T[]] {
  const ok = items.filter((i) => !i.technicianRequired && !DINING_CATEGORY_RE.test(i.category));
  const stem = businessType.replace(/[房室]$/, '');
  const hit = (i: T) => [i.name, i.category, i.catalogCategory?.name ?? ''].some((t) => t.includes(businessType) || (stem.length >= 2 && t.includes(stem)));
  return [ok.filter(hit), ok.filter((i) => !hit(i))];
}

export interface UsageRules {
  /** 按「开单即占用」算的业态（空间台账的业态名） */
  businessTypes: string[];
  /** 按业态的计费（v0.7.28）；没设的业态不收费（与 v0.7.19 一样，场次费由前台另挂） */
  pricing: Record<string, UsagePricing>;
  /** 8.2.20 在「休闲娱乐」页上的业态（网吧、桌球……；不带时为空，页面列全部开单即占用的业态） */
  leisureTypes?: string[];
}

export const DEFAULT_USAGE_RULES: UsageRules = { businessTypes: [...DEFAULT_USAGE_BUSINESS_TYPES], pricing: {} };

export const DEFAULT_USAGE_MIN_MINUTES = 60;
export const DEFAULT_USAGE_STEP_MINUTES = 30;
export const USAGE_STEP_OPTIONS = [15, 30, 60] as const;
export const MAX_USAGE_MIN_MINUTES = 600;

/** 计费的分钟数：起步以内按起步，之后按计费单位向上取整 */
export function chargedUsageMinutes(minutes: number, p: Pick<UsagePricing, 'minMinutes' | 'stepMinutes'>): number {
  if (minutes <= p.minMinutes) return p.minMinutes;
  return p.minMinutes + Math.ceil((minutes - p.minMinutes) / p.stepMinutes) * p.stepMinutes;
}

/**
 * 房费：按计费单位记明细（数量 = 几个单位，单价 = 每小时价 × 单位分钟 ÷ 60，四舍五入到分）。
 * 起步时长不是单位的整数倍时，起步按向上取整的单位数算
 */
export function usageFee(minutes: number, p: Pick<UsagePricing, 'minMinutes' | 'stepMinutes'>, hourPrice: number) {
  const charged = chargedUsageMinutes(minutes, p);
  const steps = Math.ceil(charged / p.stepMinutes);
  const unitPrice = Math.round((hourPrice * p.stepMinutes) / 60);
  return { chargedMinutes: steps * p.stepMinutes, steps, unitPrice, amount: unitPrice * steps };
}

/** 8.2.20 基础价 + 加钟：起步以内只收基础价；之后每个计费单位（不足按一个）收加钟价 */
export function blockUsageFee(minutes: number, p: Pick<UsagePricing, 'minMinutes' | 'stepMinutes'>, basePrice: number, extraPrice: number) {
  const extraSteps = minutes > p.minMinutes ? Math.ceil((minutes - p.minMinutes) / p.stepMinutes) : 0;
  return { chargedMinutes: p.minMinutes + extraSteps * p.stepMinutes, basePrice, extraSteps, extraAmount: extraSteps * extraPrice, amount: basePrice + extraSteps * extraPrice };
}

type PricingEstimate = { hourPrice: number; minMinutes: number; stepMinutes: number; openFee: number; extraPrice?: number | null };

export const MAX_USAGE_GUESTS = 99;
export const MAX_USAGE_NOTE = 100;

export const USAGE_STATUSES = ['open', 'closed', 'cancelled'] as const;
export type UsageStatus = (typeof USAGE_STATUSES)[number];

/** 怎么结束的：手动结束 / 使用人结账 / 撤销来访 / 开错了撤单 */
export const USAGE_CLOSE_KINDS = ['end', 'checkout', 'visit_cancel', 'cancel'] as const;
export type UsageCloseKind = (typeof USAGE_CLOSE_KINDS)[number];

/** 一张使用单（只带手牌号，不带会员姓名、手机号） */
export interface UsageDetail {
  id: number;
  usageNo: string;
  spaceId: number;
  spaceCode: string;
  spaceName: string;
  businessType: string;
  visitId: number;
  tagCode: string;
  /** 使用人这次来访的状态（在店 / 已结账 / 已撤销） */
  visitStatus: 'open' | 'settled' | 'cancelled';
  guests: number;
  note: string;
  status: UsageStatus;
  businessDate: string;
  openedAt: string;
  openedByName: string;
  closedAt: string | null;
  closedByName: string | null;
  closeKind: UsageCloseKind | null;
  closeReason: string | null;
  /** 这个业态设了计费（v0.7.28），或这间房在价目表「轰趴房」里有价（2026-12-11）：结束使用时挂房费；结账前要先结束 */
  priced: boolean;
  /** 已挂的房费与开台费（结束使用时挂的；没设计费、开着、撤单的为空） */
  fee: { amount: number; chargedMinutes: number; openFee: number } | null;
  /** 页面估算用的计费（此刻的价目；没设计费或项目停用了为空） */
  pricing?: { itemName: string; hourPrice: number; minMinutes: number; stepMinutes: number; openFee: number; extraPrice?: number | null } | null;
  /** 价目表「轰趴房」写了这间的房号（店主 2026-12-11）：结束时按这几档算房费，在 pricing 之前（docs/CRM_ROOM_FLOW.md 第 38 节） */
  catalog?: PartyRoomPriceView | null;
}

/** 派对房看板（8.0.8，A03）：开单即占用的业态下在用、可售的房间，与开着的使用单；不需要底图 */
export interface UsageBoardSpace {
  id: number;
  code: string;
  displayName: string;
  businessType: string;
  capacity: number | null;
  floorCode: string;
  /** 这个业态设了计费：结束使用时按时长挂房费；没设的结束不收房费（开单时提醒，F7） */
  priced: boolean;
  /** 页面估算用的计费（此刻的价目；没设或项目停用了为空） */
  pricing: UsageDetail['pricing'];
  /** 按价目表「轰趴房」那几档计费的（在 pricing 之前） */
  catalog?: PartyRoomPriceView | null;
  /** 开着的使用单；空闲为 null */
  usage: UsageDetail | null;
}

export interface UsageBoard {
  businessTypes: string[];
  /** 8.2.20 在「休闲娱乐」页上的业态 */
  leisureTypes?: string[];
  spaces: UsageBoardSpace[];
}

/** 账单上派对房房费、开台费的名称（8.0.8，A03）：带房型（业态）和房间，几种房共用一个计费项目也分得清 */
export const usageLineName = (businessType: string, spaceCode: string, what: string) => `${businessType} ${spaceCode} ${what}`.slice(0, 48);

/** 已用时长（分钟，向下取整；没结束的到 now） */
export function usageMinutes(u: Pick<UsageDetail, 'openedAt' | 'closedAt'>, now: number): number {
  const end = u.closedAt ? new Date(u.closedAt).getTime() : now;
  return Math.max(0, Math.floor((end - new Date(u.openedAt).getTime()) / 60_000));
}

export function durationText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} 小时${m ? ` ${m} 分` : ''}` : `${m} 分`;
}

/** 页面估算：用了 minutes 分钟时的房费加开台费（结束时按结束那一刻再算一次） */
export function usageEstimate(minutes: number, v: PricingEstimate): number {
  if (v.extraPrice != null) return blockUsageFee(minutes, v, v.hourPrice, v.extraPrice).amount + v.openFee;
  return usageFee(minutes, v, v.hourPrice).amount + v.openFee;
}

/** 计费说明：「每小时 ¥X，起步 60 分钟，之后每 30 分钟计一次」 */
export function pricingText(v: PricingEstimate, yuan: (cents: number) => string): string {
  if (v.extraPrice != null) {
    return `${durationText(v.minMinutes)} ${yuan(v.hourPrice)}，之后每 ${v.stepMinutes} 分钟加 ${yuan(v.extraPrice)}${v.openFee > 0 ? `，开台费 ${yuan(v.openFee)}` : ''}`;
  }
  return `每小时 ${yuan(v.hourPrice)}，起步 ${v.minMinutes} 分钟，之后每 ${v.stepMinutes} 分钟计一次${v.openFee > 0 ? `，开台费 ${yuan(v.openFee)}` : ''}`;
}

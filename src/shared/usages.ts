// 开单即占用（D37 / D39，v0.7.19，见 docs/FLOORPLAN_FINISH.md 第 1 节）：派对房、宠物轰趴房、娱乐室不派技师，
// 按「有开着的使用单」算在用，结束、使用人结账、撤销来访或撤单后释放。使用人是在店客人（手牌），费用是手牌账单上的普通明细。

import type { NetcafeIndicator } from './netcafe-monitor';
import type { PartyRoomPriceView } from './party-room-price';
import type { FeePackage } from './room-fees';
import type { RoomPriceMode } from './room-price-plan';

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
  /**
   * 台位的套餐（第 3 批 3d-4，FJ49、FJ55）：几小时多少钱，按小时数从少到多（与房型收费的套餐同样的规矩）。
   * 不带或空：没有套餐，照上面按时长、按小时算。带了、没勾只卖套餐的是「满额自动转」：结束时按时长算的钱够了某档套餐的价就按套餐收
   */
  packages?: FeePackage[] | null;
  /** 只卖套餐（3d-4）：不按时长算，按盖得住用了多久的最便宜一档收；超过最长一档的照最长一档接着算（与价目表「轰趴房」那几档一样） */
  packageOnly?: boolean | null;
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

type PricingEstimate = {
  hourPrice: number;
  minMinutes: number;
  stepMinutes: number;
  openFee: number;
  extraPrice?: number | null;
  packages?: readonly FeePackage[] | null;
  packageOnly?: boolean | null;
};

/** 套餐那一部分：用了哪几档（按先后，同样的合并）、套餐以后按段接着收的几段 */
export interface UsagePackageFee {
  packages: { hours: number; price: number; count: number }[];
  packageAmount: number;
  /** 套餐用完以后按计费单位接着收（按时长的按加钟价，按小时的按每段价）；只卖套餐没有 */
  tailSteps: number;
  tailUnit: number;
  tailAmount: number;
  amount: number;
  /** 收了多久：套餐的小时数加上接着收的几段 */
  chargedMinutes: number;
}

type PackagePricing = Pick<UsagePricing, 'minMinutes' | 'stepMinutes' | 'extraPrice' | 'packageOnly'> & { packages?: readonly FeePackage[] | null };

const pushPackage = (list: UsagePackageFee['packages'], p: FeePackage) => {
  const last = list[list.length - 1];
  if (last && last.hours === p.hours && last.price === p.price) last.count += 1;
  else list.push({ hours: p.hours, price: p.price, count: 1 });
};

/** 盖得住 m 分钟的最便宜一档（一样贵取短的） */
function cheapestCovering(list: readonly FeePackage[], m: number): FeePackage | null {
  let best: FeePackage | null = null;
  for (const p of list) {
    if (p.hours * 60 < m) continue;
    if (!best || p.price < best.price) best = p;
  }
  return best;
}

/**
 * 台位按套餐收多少（第 3 批 3d-4，FJ55 待确认）。结束时与页面估算用同一个算法：
 * - 只卖套餐：盖得住用了多久的最便宜一档；超过最长一档的，按最长一档（盖得住它的最便宜一档）收几轮，余下的再取盖得住的最便宜一档。没有宽限。
 * - 满额自动转：从开台算起，按时长（含起步）与「套餐 + 套餐以后按段接着收」（可以接着再转一档）里取最少的；一样多也转套餐（与房型满额转一样）。
 *   套餐以后按段收不再起步：按时长的每段收加钟价，按小时的每段收每小时价 × 段长 ÷ 60（四舍五入到分，与按小时一段的价一样）。
 * 没设套餐、或满额转算下来按时长更便宜的返回 null（照按时长算）
 */
export function usagePackageFee(minutes: number, p: PackagePricing, basePrice: number): UsagePackageFee | null {
  const list = (p.packages ?? []).slice().sort((a, b) => a.hours - b.hours);
  if (!list.length) return null;
  const used = Math.max(0, Math.floor(minutes));
  const parts: UsagePackageFee['packages'] = [];
  if (p.packageOnly) {
    const longest = list[list.length - 1]!.hours * 60;
    if (used <= longest) pushPackage(parts, cheapestCovering(list, used)!);
    else {
      const top = cheapestCovering(list, longest)!;
      for (let k = Math.floor(used / longest); k > 0; k -= 1) pushPackage(parts, top);
      const rest = used - Math.floor(used / longest) * longest;
      if (rest > 0) pushPackage(parts, cheapestCovering(list, rest)!);
    }
    const amount = parts.reduce((s, x) => s + x.price * x.count, 0);
    return { packages: parts, packageAmount: amount, tailSteps: 0, tailUnit: 0, tailAmount: 0, amount, chargedMinutes: parts.reduce((s, x) => s + x.hours * 60 * x.count, 0) };
  }
  const step = p.stepMinutes;
  const unit = p.extraPrice != null ? p.extraPrice : Math.round((basePrice * step) / 60);
  const timeFee = p.extraPrice != null ? blockUsageFee(used, p, basePrice, p.extraPrice).amount : usageFee(used, p, basePrice).amount;
  // best[o]：从第 o 段（每段 step 分钟）起到结束最少收多少、怎么接；o > 0 的都在一轮套餐以后（套餐的小时数是段长的整数倍）
  type Pick = { cost: number; pkg: FeePackage | null };
  const last = Math.ceil(used / step);
  const best: Pick[] = [];
  for (let o = last; o >= 0; o -= 1) {
    if (o > 0 && o * step >= used) {
      best[o] = { cost: 0, pkg: null };
      continue;
    }
    let pick: Pick = { cost: o === 0 ? timeFee : Math.ceil((used - o * step) / step) * unit, pkg: null };
    for (const pkg of list) {
      const end = o + (pkg.hours * 60) / step;
      const cost = pkg.price + (end * step >= used ? 0 : best[end]!.cost);
      if (cost <= pick.cost && (pick.pkg === null || cost < pick.cost)) pick = { cost, pkg };
    }
    best[o] = pick;
  }
  if (best[0]!.pkg === null) return null;
  let o = 0;
  let tailSteps = 0;
  for (;;) {
    const at = best[o];
    if (!at || (o > 0 && o * step >= used)) break;
    if (!at.pkg) {
      tailSteps = Math.ceil((used - o * step) / step);
      break;
    }
    pushPackage(parts, at.pkg);
    o += (at.pkg.hours * 60) / step;
  }
  const packageAmount = parts.reduce((s, x) => s + x.price * x.count, 0);
  const tailAmount = tailSteps * unit;
  return {
    packages: parts,
    packageAmount,
    tailSteps,
    tailUnit: unit,
    tailAmount,
    amount: packageAmount + tailAmount,
    chargedMinutes: parts.reduce((s, x) => s + x.hours * 60 * x.count, 0) + tailSteps * step,
  };
}

/** 套餐写给人看：「3 小时套餐 ×2 + 5 小时套餐」 */
export const usagePackagesText = (list: UsagePackageFee['packages']): string => list.map((x) => `${x.hours} 小时套餐${x.count > 1 ? ` ×${x.count}` : ''}`).join(' + ');

/** 几档套餐写给人看：「3 小时 ¥99 / 5 小时 ¥149」 */
export const usagePackageListText = (list: readonly FeePackage[], yuan: (cents: number) => string): string => list.map((x) => `${x.hours} 小时 ${yuan(x.price)}`).join(' / ');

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
  /** 开单的那位（使用人）；房费挂谁看 payerVisitId */
  visitId: number;
  tagCode: string;
  /**
   * 主手牌（店主 2026-12-20：棋牌房、轰趴房这类开房计时房只挂一位主手牌，房里别的客人登记了也不挂房费；按人按小时的是付费人）：
   * 结束使用时房费挂这一位。没加过人的就是开单那位；升级前的服务端没有
   */
  payerVisitId?: number;
  payerTagCode?: string;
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
  pricing?: {
    itemName: string;
    hourPrice: number;
    minMinutes: number;
    stepMinutes: number;
    openFee: number;
    extraPrice?: number | null;
    /** 台位套餐（3d-4）；升级前的服务端没有 */
    packages?: FeePackage[] | null;
    packageOnly?: boolean | null;
  } | null;
  /** 价目表「轰趴房」写了这间的房号（店主 2026-12-11）：结束时按这几档算房费，在 pricing 之前（docs/CRM_ROOM_FLOW.md 第 44 节） */
  catalog?: PartyRoomPriceView | null;
  /**
   * 房间价格表 5e-3a（FJ10）：「新房费计价」打开以后开的轰趴房按价格表收——开单选的档、能选的几档、按此刻（结束了的按结束那刻）算的应收与怎么算的。
   * 有它的不看 catalog、pricing；升级前的服务端没有
   */
  price?: {
    /** 价格表那一行的收法（JG59 起按小时、不收也记快照；升级前的服务端没有，没有时 tierHours 为空即按人按小时） */
    mode?: RoomPriceMode;
    tierHours: number | null;
    tiers: PartyTier[];
    amount: number | null;
    text: string | null;
    round: string | null;
  } | null;
  /**
   * 5e-3b（JG8）：按人按小时的房里登记的每张手牌一段（登记先后）；付费人那一位 payer。
   * 店主 2026-12-20 起开房计时房（棋牌房、轰趴房……）加过人的也有：payer 是主手牌，别的只登记、不挂房费；没加过人的为空
   */
  people?: UsageGuestView[] | null;
  /** 按人按小时（每人一段、各算房费）；false 是开房计时房的主手牌（只挂主手牌）。升级前的服务端没有 */
  perPerson?: boolean;
}

/** 现在房费挂谁（主手牌 / 付费人）：升级前的服务端没有 payer 那两项，取开单的那位 */
export const usagePrimary = (u: Pick<UsageDetail, 'visitId' | 'tagCode' | 'payerVisitId' | 'payerTagCode'>): { visitId: number; tagCode: string } => ({
  visitId: u.payerVisitId ?? u.visitId,
  tagCode: u.payerTagCode ?? u.tagCode,
});

/**
 * 结束使用、撤单以后提示的那一句：写房费挂着的那张（现在的主手牌），不写开单那位。
 * 主手牌换过、开单那位已经走了的房，原来写「房费 … 已挂到手牌 开单那位」，照着去结会找错人（试营业前排查，2026-12-31）
 */
export function usageClosedText(u: Pick<UsageDetail, 'usageNo' | 'visitId' | 'tagCode' | 'payerVisitId' | 'payerTagCode' | 'fee'>, yuan: (cents: number) => string): string {
  const tag = usagePrimary(u).tagCode;
  const fee = u.fee ? `；房费 ${yuan(u.fee.amount)}${u.fee.openFee > 0 ? `、开台费 ${yuan(u.fee.openFee)}` : ''} 已挂到手牌 ${tag}` : '';
  return `${u.usageNo} · 手牌 ${tag}${fee}`;
}

/** 开房计时房里还登记着、不是主手牌的客人（店主 2026-12-20）；按人按小时的、没加过人的为空 */
export const usageOthers = (u: Pick<UsageDetail, 'people' | 'perPerson'>): UsageGuestView[] => (u.perPerson === false ? (u.people ?? []).filter((p) => p.leftAt === null && !p.payer) : []);

/** 卡片上的「手牌 · 人数」：开房计时房加过人的写主手牌与另登记几位（店主 2026-12-20）；按人按小时、没加过人的照旧写开单的手牌 */
export function usageGuestText(u: Pick<UsageDetail, 'visitId' | 'tagCode' | 'guests' | 'people' | 'perPerson' | 'payerVisitId' | 'payerTagCode'>): string {
  if (u.perPerson !== false || !u.people?.length) return `手牌 ${u.tagCode} · ${u.guests} 人`;
  const others = usageOthers(u).length;
  return `主手牌 ${usagePrimary(u).tagCode}${others ? ` · 另登记 ${others} 位` : ''} · ${u.guests} 人`;
}

/**
 * 开房计时房能不能在房里登记别的客人（店主 2026-12-20，docs/CRM_ROOM_FLOW.md 第 75 节）：开单即占用的房（棋牌房、轰趴房、派对房、娱乐室）能，
 * 房费只挂主手牌；台位、按人按小时的房型（exclusive，play-pass-data 的 leisureExclusiveTypesOf）与电竞房（刷手牌开台，一台一张手牌）不走这一条。
 * 电竞房与轰趴房的认法同 roomDeskModel 的 isEsportsType、@shared/room-center 的 isPartyHostType
 */
export const usageHostsGuests = (businessType: string, exclusive: readonly string[]): boolean => !exclusive.includes(businessType) && !(/电竞/.test(businessType) && !/轰趴|派对/.test(businessType));

/** 按人按小时的使用单里一张手牌的一段（5e-3b）：从登记起算、移出停 */
export interface UsageGuestView {
  visitId: number;
  tagCode: string;
  payer: boolean;
  joinedAt: string;
  leftAt: string | null;
}

/** 价格表那一行的收法，给页面写（JG59）：「按小时」「按小时，起开 ¥188/2 小时，之后每小时 ¥88」 */
export interface UsagePricePlanView {
  mode: RoomPriceMode;
  label: string;
  text: string;
}

/** 规则页「派对房等」照价格表显示的一行（JG58）：价格表的一行（房型）与归它的房号 */
export interface UsageRulePriceRow {
  categoryId: number;
  /** 房间类型（价格表的组）名 */
  group: string;
  /** 房型（价格表的行）名 */
  name: string;
  mode: RoomPriceMode;
  /** 「按小时，起开 ¥188/2 小时，之后每小时 ¥88，封顶 ¥799/12 小时」 */
  text: string;
  rooms: string[];
}

/** 规则页「派对房等」照价格表显示（JG58）：每个业态在价格表里的几行；outside 是价格表里没有或那一行收法不适用的房号（照规则页的计费收） */
export interface UsageRulePrices {
  types: { businessType: string; rows: UsageRulePriceRow[]; outside: string[] }[];
}

/** 价格表「只卖套餐」的一档：几小时、多少钱（分） */
export interface PartyTier {
  hours: number;
  price: number;
}

/** 派对房看板（8.0.8，A03）：开单即占用的业态下在用、可售的房间，与开着的使用单；不需要底图 */
export interface UsageBoardSpace {
  /** 只给已有绑定的休闲业态显示电脑状态，不带设备资料。 */
  machine?: NetcafeIndicator;
  transfer?: { source: string; destination: string; done: boolean };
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
  /** 5e-3a：现在开单按价格表收的、价格表那一行只卖套餐——开单要选的几档；不是只卖套餐的为空 */
  partyTiers?: PartyTier[] | null;
  /** JG59：现在开单照价格表收（不看「新房费计价」开关）——那一行怎么收；有它的不看 pricing、catalog；不照价格表的为空 */
  pricePlan?: UsagePricePlanView | null;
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
  // 设了套餐的（3d-4）：只卖套餐、或满额转下来按套餐更省的，与结束时挂的一样
  const pkg = usagePackageFee(minutes, v, v.hourPrice);
  if (pkg) return pkg.amount + v.openFee;
  if (v.extraPrice != null) return blockUsageFee(minutes, v, v.hourPrice, v.extraPrice).amount + v.openFee;
  return usageFee(minutes, v, v.hourPrice).amount + v.openFee;
}

/** 规则页改了计费、此刻还开着会跟着变的一间（店主 2027-01-02，JD13）；charged 为否是计费去掉了，不再收房费 */
export interface UsageRepriced {
  usageId: number;
  spaceCode: string;
  businessType: string;
  /** 已开多久（分钟） */
  minutes: number;
  charged: boolean;
}

/** 保存「派对房等：开单即占用」的回包：保存以后的规则；repriced 是还开着、会跟着变的那几间，没有的不带 */
export interface UsageRulesSaved extends UsageRules {
  repriced?: UsageRepriced[];
}

/** 改价提醒（JD13）：「这几间还开着，会按新价收：派对房 X301（已开 1 小时 55 分）」；max 是最多写几间（提示条里用），多的写「等 N 间」 */
export function repricedNotes(list: readonly UsageRepriced[], max = Infinity): string[] {
  const line = (what: string, rooms: readonly UsageRepriced[]) => {
    const names = rooms.slice(0, max).map((r) => `${r.businessType} ${r.spaceCode}（已开 ${durationText(r.minutes)}）`);
    return `这几间还开着，${what}：${names.join('、')}${rooms.length > max ? `等 ${rooms.length} 间` : ''}`;
  };
  const charged = list.filter((r) => r.charged);
  const free = list.filter((r) => !r.charged);
  return [...(charged.length ? [line('会按新价收', charged)] : []), ...(free.length ? [line('去掉计费以后不再收房费', free)] : [])];
}

/** 计费说明：「每小时 ¥X，起步 60 分钟，之后每 30 分钟计一次」 */
export function pricingText(v: PricingEstimate, yuan: (cents: number) => string): string {
  const open = v.openFee > 0 ? `，开台费 ${yuan(v.openFee)}` : '';
  if (v.packages?.length && v.packageOnly) return `只卖套餐：${usagePackageListText(v.packages, yuan)}${open}`;
  const auto = v.packages?.length ? `；满额转套餐 ${usagePackageListText(v.packages, yuan)}` : '';
  return `${timePricingText(v, yuan)}${auto}${open}`;
}

function timePricingText(v: PricingEstimate, yuan: (cents: number) => string): string {
  if (v.extraPrice != null) {
    return `${durationText(v.minMinutes)} ${yuan(v.hourPrice)}，之后每 ${v.stepMinutes} 分钟加 ${yuan(v.extraPrice)}`;
  }
  return `每小时 ${yuan(v.hourPrice)}，起步 ${v.minMinutes} 分钟，之后每 ${v.stepMinutes} 分钟计一次`;
}

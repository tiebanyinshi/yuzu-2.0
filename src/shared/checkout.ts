// S3 结账：门票 12 小时跳档、收款方式、团购券。前后端共用。金额为分。
//
// 门票（店主 2026-10-27 #31，附录 B）：每 12 小时跳一档。按 12 小时为一段计段数 n（不足一段按一段），
//   票价 = ⌊n / 2⌋ × 24 小时档 + （n 为奇数时再加一个 12 小时档）。
//   例：不含餐 499 → 599 → 1098 → 1198 → 1697。
// 跳档宽限（❓6，默认 0）：每个 12 小时的分界点之后多少分钟内不跳档。
// 时段票（1205-00 夜间票，店主 2026-12-05）：只能在票种的时段里入场；第一段到入场以后第一次到时段结束的那一刻为止，之后照旧每 12 小时一段，
//   宽限照旧加在每个分界点上。前后端、结账、看板都经这里的 priceTicket 算（R36：页面与服务端同一个数）。
// 12 / 24 小时拆成两种票（店主 2026-12-07，docs/TICKET_PICK.md 第 12 节）：票种记「时长」hours，只填一个价、一个含几餐，
//   照 ticketTiers 存成两档：24 小时票两档一样（不满 12 小时也是这个价）；12 小时票的 24 小时档记两张 12 小时（超过 12 小时、
//   又没有 24 小时的票可换时才按它收，见 @shared/ticket-pick）。hours 为空的是升级前的两档票种与时段票，照旧。
// 6 小时票（店主 2026-12-10，WQ1，docs/PLAY_PASS.md）：一定含畅玩券、一定参与按实际定票种，与 24 小时票一样两档存同一个价；
//   只用在不超过 6 小时（加跳档宽限）的那一张，超过的换成 12 / 24 小时的票（@shared/ticket-pick）。

import { minuteOfDay } from './business-date';
import type { MealPeriodKey } from './dining-meals';
import { formatYuan, parseYuan } from './money';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentMethod } from './labels';
import type { BackfillMark } from './backfill';
import { normalizeTagCode, type BillAdjustmentView, type TagZone } from './frontdesk';
import type { SpendQuota } from './spend-quota';
import type { LotBalance } from './wallet-lots';
import type { PayRefundStatus } from './integrations';
import { TICKET_AUTH_ENABLED } from './grants';
import type { InvoiceMark } from './sales-invoices';
import type { VoidTrail } from './doc-trail';

export const TICKET_SEGMENT_MS = 12 * 3_600_000;

/** 票种的时长（店主 2026-12-07）：12 小时票、24 小时票；6 小时票（2026-12-10）一定含畅玩券 */
export type TicketHours = 6 | 12 | 24;

/** 6 小时票一定含畅玩券（WQ1）：票种名后面、选票种时写明 */
export const isPassTicket = (t: { hours?: TicketHours | null }) => t.hours === 6;

export interface TicketType {
  id: number;
  name: string;
  /** 时长（店主 2026-12-07 拆成两种票）：12 / 24 小时，6 小时（2026-12-10，含畅玩券）；null = 升级前的两档票种或时段票（12 小时档、24 小时档各一个价）。升级前的服务端没有这一项 */
  hours?: TicketHours | null;
  /** 12 小时档 / 24 小时档（分）；免票两档都为 0。12 / 24 小时票照 ticketTiers 存（24 小时票两档一样，12 小时票的 24 小时档是两张的价） */
  price12h: number;
  price24h: number;
  note: string;
  active: boolean;
  isDefault: boolean;
  sortOrder: number;
  /** 含几餐（8.2.8）：12 小时档 / 24 小时档各含几餐（餐厅入口登记时抵扣），0 = 不含餐 */
  meals12h: number;
  meals24h: number;
  /** 含的那几餐限哪几个餐段（1205-00）；空 = 哪一段都算 */
  mealPeriods: MealPeriodKey[];
  /** 票不含这一餐（或含的吃满了）时这张票吃这一餐的价（分，1205-00）；没写的照餐饮规则里那一段的价 */
  mealPrices: Partial<Record<MealPeriodKey, number>>;
  /** 时段票（1205-00 夜间票）：一天里的第几分钟起、到第几分钟止（门店时区，结束不晚于开始的跨过午夜）；不是时段票两个都为 null */
  windowStart: number | null;
  windowEnd: number | null;
  /** 1206-07：参与结账时按实际定票种（在勾了的在用票种里取应收最少的）；免票勾了也不参与。升级前的服务端没有这一项 */
  autoPick?: boolean;
  /** 门店的项目编码（店主 2026-12-11，PL2；「全品类价目表 → 门店价格」里那一行的编码）：票种列表才带，还没补上号的为空 */
  itemCode?: string | null;
}

/**
 * 6 / 12 / 24 小时票存成两档的价与含几餐（服务端保存票种、页面预览都经这里；库里有同样的 CHECK）：
 * 6 小时、24 小时票两档一样；12 小时票的 24 小时档 = 两张 12 小时（超过 12 小时、又没有 24 小时的票可换时按它收），含几餐也是两张的（最多 9）
 */
export function ticketTiers(hours: TicketHours, price: number, meals: number): Pick<TicketType, 'price12h' | 'price24h' | 'meals12h' | 'meals24h'> {
  return hours === 12 ? { price12h: price, price24h: price * 2, meals12h: meals, meals24h: Math.min(9, meals * 2) } : { price12h: price, price24h: price, meals12h: meals, meals24h: meals };
}

/** 6 / 12 / 24 小时票的票价与含几餐（只有一个价）；两档的（升级前的票种、时段票）为 null */
export function ticketFace(t: Pick<TicketType, 'hours' | 'price12h' | 'price24h' | 'meals12h' | 'meals24h'>): { price: number; meals: number } | null {
  if (t.hours === 12 || t.hours === 6) return { price: t.price12h, meals: t.meals12h };
  if (t.hours === 24) return { price: t.price24h, meals: t.meals24h };
  return null;
}

/** 选票种、票种列表上那一句价：「12 小时 ¥499」「24 小时 ¥599」「夜间一口价 ¥599」（时段票两档一样的）「12 小时 ¥499 · 24 小时 ¥599」「免票」 */
export function ticketPriceText(t: Pick<TicketType, 'hours' | 'price12h' | 'price24h' | 'windowStart' | 'windowEnd'>): string {
  if (isFreeTicket(t)) return '免票';
  if (t.hours === 6) return `6 小时 ${formatYuan(t.price12h)}（含畅玩券）`;
  if (t.hours) return `${t.hours} 小时 ${formatYuan(t.hours === 12 ? t.price12h : t.price24h)}`;
  if (t.windowStart !== null && t.windowEnd !== null && t.price12h === t.price24h) return `夜间一口价 ${formatYuan(t.price12h)}`;
  return `12 小时 ${formatYuan(t.price12h)} · 24 小时 ${formatYuan(t.price24h)}`;
}

/** 时段票的时段（一天里的第几分钟，end ≤ start 的跨过午夜），timeZone 是门店时区 */
export interface TicketWindow {
  start: number;
  end: number;
  timeZone: string;
}

const DAY_MS = 24 * 3_600_000;

/** 票种的时段（不是时段票为 null） */
export const ticketWindowOf = (t: { windowStart: number | null; windowEnd: number | null }, timeZone: string): TicketWindow | null =>
  t.windowStart === null || t.windowEnd === null ? null : { start: Number(t.windowStart), end: Number(t.windowEnd), timeZone };

/** 这一刻在不在时段里（含开始那一分钟，不含结束那一分钟） */
export function inTicketWindow(w: TicketWindow, at: Date): boolean {
  const m = minuteOfDay(at, w.timeZone);
  return w.start < w.end ? m >= w.start && m < w.end : m >= w.start || m < w.end;
}

/** 时段写成「21:00–次日 11:00」 */
export function ticketWindowText(w: Pick<TicketWindow, 'start' | 'end'>): string {
  const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return `${hm(w.start)}–${w.end <= w.start ? '次日 ' : ''}${hm(w.end)}`;
}

/** 第一段多长（毫秒）：时段票到入场以后第一次到时段结束的那一刻（入场正好在结束那一刻的算到第二天），别的 12 小时 */
export function firstSegmentMs(checkedInAt: string | Date, window: TicketWindow | null = null): number {
  if (!window) return TICKET_SEGMENT_MS;
  const t = new Date(checkedInAt);
  const intoDay = minuteOfDay(t, window.timeZone) * 60_000 + (t.getTime() % 60_000);
  const ms = (((window.end * 60_000 - intoDay) % DAY_MS) + DAY_MS) % DAY_MS;
  return ms === 0 ? DAY_MS : ms;
}

/**
 * 在店时长 → 段数（每 12 小时一段，不足一段按一段，至少 1 段）；宽限分钟内不跳档。
 * firstMs：第一段多长（时段票到时段结束，见 firstSegmentMs；默认 12 小时，与原来一样）
 */
export function ticketSegments(stayMs: number, graceMinutes: number, firstMs = TICKET_SEGMENT_MS): number {
  const over = stayMs - graceMinutes * 60_000 - firstMs;
  return over <= 0 ? 1 : 1 + Math.ceil(over / TICKET_SEGMENT_MS);
}

export function ticketPrice(t: Pick<TicketType, 'price12h' | 'price24h'>, segments: number): number {
  return Math.floor(segments / 2) * t.price24h + (segments % 2) * t.price12h;
}

/** 「12 小时档」「24 小时档」「24 小时档 + 12 小时档」「24 小时档 × 2」… */
export function ticketTierLabel(segments: number): string {
  const full = Math.floor(segments / 2);
  const half = segments % 2;
  const parts: string[] = [];
  if (full === 1) parts.push('24 小时档');
  else if (full > 1) parts.push(`24 小时档 × ${full}`);
  if (half) parts.push('12 小时档');
  return parts.join(' + ');
}

/** 下一次跳档的时刻：当前段数对应的分界点 + 宽限（时段票的第一个分界点是时段结束的那一刻） */
export function nextTicketJumpAt(checkedInAt: string | Date, segments: number, graceMinutes: number, window: TicketWindow | null = null): Date {
  return new Date(new Date(checkedInAt).getTime() + firstSegmentMs(checkedInAt, window) + (segments - 1) * TICKET_SEGMENT_MS + graceMinutes * 60_000);
}

/** 免票：两档票价都为 0（例如「儿童免票（1 米以下）」） */
export const isFreeTicket = (t: Pick<TicketType, 'price12h' | 'price24h'>) => t.price12h === 0 && t.price24h === 0;

/** 比票价用的：价钱两档，hours 是 12 的那种 24 小时档只是「两张 12 小时」，不拿来比 */
type TicketCutPrices = Pick<TicketType, 'price12h' | 'price24h'> & { hours?: TicketHours | null };

/**
 * 这次选票种算不算「往便宜改」（R1.2，店主 2026-10-29 签认）：免票（接待时直接选也算），
 * 或比客人现在留存的票价便宜（任一档更低）。current 为 null 表示客人还没有票种（接待时）。
 * 12 小时票（2026-12-07）的 24 小时档是两张 12 小时的价，两边有一边是 12 小时票时只比 12 小时档（12 小时票换成 24 小时票不算往便宜改）。
 * 不管要不要授权，这一类都进日结异常与每日敏感操作汇总（8.3.50）。
 */
export function isTicketCut(type: TicketCutPrices, current: TicketCutPrices | null): boolean {
  if (isFreeTicket(type)) return true;
  if (current === null) return false;
  return type.price12h < current.price12h || (type.hours !== 12 && current.hours !== 12 && type.price24h < current.price24h);
}

/**
 * 选这个票种是否需要值班经理及以上当场授权：往便宜改（isTicketCut）就要。
 * 店主 2026-12-04「免票和降档也放开」：8.3.50 起 TICKET_AUTH_ENABLED 关着，一律不用授权（照旧进日结异常）。
 */
export function ticketChangeNeedsGrant(type: TicketCutPrices, current: TicketCutPrices | null): boolean {
  return TICKET_AUTH_ENABLED && isTicketCut(type, current);
}

/** 门票降档以后按几档算（8.3.31 I16）：在店时长算出的档数加上降档数（0、-1、-2……），至少 1 档 */
export const effectiveSegments = (rawSegments: number, segmentsDelta: number) => Math.max(1, rawSegments + Math.min(0, segmentsDelta));

/**
 * 按在店时长计算一位客人的门票。segmentsDelta：收银台一键降档（8.3.31 I16，来访的 ticket_segments_delta）——
 * 在算出的档数上降几档，segments、amount 是降完的；下一次跳档的时刻照在店时长算，跳了以后照样降这几档。
 * window：时段票（1205-00 夜间票）的时段，第一段到时段结束为止（ticketWindowOf 取；不是时段票不带）
 */
export function priceTicket(t: Pick<TicketType, 'price12h' | 'price24h'>, checkedInAt: string | Date, at: Date, graceMinutes: number, segmentsDelta = 0, window: TicketWindow | null = null) {
  const stayMs = Math.max(0, at.getTime() - new Date(checkedInAt).getTime());
  const rawSegments = ticketSegments(stayMs, graceMinutes, firstSegmentMs(checkedInAt, window));
  const segments = effectiveSegments(rawSegments, segmentsDelta);
  return {
    segments,
    rawSegments,
    segmentsDelta: Math.min(0, segmentsDelta),
    amount: ticketPrice(t, segments),
    stayMinutes: Math.floor(stayMs / 60_000),
    nextJumpAt: nextTicketJumpAt(checkedInAt, rawSegments, graceMinutes, window).toISOString(),
    nextAmount: ticketPrice(t, effectiveSegments(rawSegments + 1, segmentsDelta)),
  };
}

// ───────────── 收款方式 ─────────────

/**
 * 结账收款：现金、微信、支付宝、银行卡、其他（与充值相同），以及会员储值、团购券、优惠 / 免单。
 * 「优惠 / 免单」（R1.2，店主 2026-10-29 签认）由值班经理及以上当场授权并填原因，一张结账单最多一笔；
 * 店员不能自行抹零，抹零也走优惠。
 */
export const CHECKOUT_METHODS = [...PAYMENT_METHODS, 'wallet', 'coupon', 'discount', 'store_coupon', 'member_discount', 'count_card', 'on_account', 'line_discount', 'company'] as const;
export type CheckoutMethod = (typeof CHECKOUT_METHODS)[number];
export const CHECKOUT_METHOD_LABELS: Record<CheckoutMethod, string> = {
  ...PAYMENT_METHOD_LABELS,
  wallet: '会员储值',
  coupon: '团购券',
  discount: '优惠 / 免单',
  store_coupon: '券抵扣',
  member_discount: '会员折扣',
  count_card: '次卡',
  // 协议单位挂账（8.0.7 A3）：算营业额、不算实收，回款在 ERP「应收与挂账」登记
  on_account: '挂账',
  // 单项打折（8.2.1）：结账时按这几张账单上打过折的行自动记一笔，优惠、不是收款
  line_discount: '单项折扣',
  // 公司承担（8.2.4，docs/V8224_DINING.md 第 5 节）：公司内部账户承担（客人身体不适、招待……），当场授权；算营业额、不算实收，不进协议单位应收
  company: '公司承担',
};
/**
 * 实收（现金流入）的方式：会员储值是会员余额抵扣，团购券由平台结算，优惠 / 免单没有收钱，券抵扣（v0.7.20）、
 * 会员折扣（v0.7.25）是优惠，次卡（v0.7.28）是会员预付的次数，都不是本次实收
 */
export const isCashLike = (m: CheckoutMethod): m is PaymentMethod => (PAYMENT_METHODS as readonly string[]).includes(m);

/** 收款里是优惠、不是客人付的（单项打折——含团队套餐抵扣、自动抹零、按摩礼遇——优惠 / 免单、券抵扣、会员折扣） */
const PERK_METHODS: ReadonlySet<CheckoutMethod> = new Set(['line_discount', 'discount', 'store_coupon', 'member_discount']);

/**
 * 收银台结清以后写的「实收」（店主 2026-12-14 验收 CX96：原来写结账合计，把套餐抵扣、抹零也算进去了）：这张结账单客人付的——
 * 现金、扫码、银行卡、会员储值、团购券、次卡、挂账、公司承担，押金、预付在这次抵的也算（钱之前收过）；不算上面那几样优惠
 */
export function checkoutReceivedOf(payments: readonly { method: CheckoutMethod; amount: number }[]): number {
  return payments.reduce((n, p) => (PERK_METHODS.has(p.method) ? n : n + p.amount), 0);
}

/**
 * 营业口径的分列（店主 2026-10-29 签认：日结分列应收、优惠、净营业额、实收）：
 * 应收 = 结账合计 − 反结账；优惠 = 「优惠 / 免单」收款；券抵扣 = 结账用的券（v0.7.20，「优惠」下单列）；
 * 会员折扣 = 结账时自动算的会员折扣（v0.7.25，「优惠」下单列，口径同券抵扣）；
 * 退款 = 当天的退款单（v0.7.20，离店后部分退款，按原收款方式退）；
 * 净营业额 = 应收 − 优惠 − 券抵扣 − 会员折扣 − 退款；
 * 实收 = 现金类收款（现金、微信、支付宝、银行卡、其他）− 退款，不含会员储值、团购券、优惠、券抵扣与会员折扣。
 * 次卡（v0.7.28）与会员储值一样是会员的预付消费：算营业额（应收、净营业额里都有），不算实收；售卡的钱在售卡当天算收款。
 */
export function businessBreakdown(b: { net: number; byMethod: readonly { method: CheckoutMethod; amount: number }[]; refunds?: { total: number } }) {
  const sum = (pick: (m: CheckoutMethod) => boolean) => b.byMethod.filter((m) => pick(m.method)).reduce((total, m) => total + m.amount, 0);
  // 单项折扣（8.2.1）算进「优惠」一列（与整单的优惠 / 免单同一列）
  const discount = sum((m) => m === 'discount' || m === 'line_discount');
  const coupon = sum((m) => m === 'store_coupon');
  const memberDiscount = sum((m) => m === 'member_discount');
  const refund = b.refunds?.total ?? 0;
  return {
    receivable: b.net,
    discount,
    coupon,
    memberDiscount,
    refund,
    netRevenue: b.net - discount - coupon - memberDiscount - refund,
    received: sum(isCashLike) - refund,
  };
}

/** 结账时能享的会员折扣（v0.7.25，docs/MEMBERSHIP_P3.md 第 2 节）：第一项是自动用的（省得最多） */
export interface MemberDiscountOption {
  memberId: number;
  memberName: string;
  tagCode: string;
  benefitId: number;
  code: string;
  name: string;
  version: number;
  /** 付几成（75 = 7.5 折）与会员此刻的档阶 */
  rate: number;
  stateLabel: string;
  target: import('./benefits').DiscountTarget;
  /** 适用明细的合计、省下多少（分） */
  base: number;
  amount: number;
  /** 同行优惠（v0.7.26）打的那几位同行的手牌号；别的折扣为空 */
  companions: string[];
  /** 2026-12-27：是否可与收银台人工优惠同单同享（默认 false 不同享；同享时命中的明细行不再参与整单打折与人工优惠基数） */
  stackable?: boolean;
}

// ───────────── 退款单（v0.7.20，飞书需求 RQ-006；docs/CASHIER.md 第 3 节）─────────────

/** 退款能退到的方式：只退原单收过的现金、微信、支付宝、银行卡、其他；储值、团购券、优惠 / 免单、券抵扣不能部分退（用反结账） */
export const REFUND_METHODS = PAYMENT_METHODS;
export type RefundMethod = PaymentMethod;
/** 扫码、银行卡、其他要登记退款单号或写明怎么退的；现金不用 */
export const refundNeedsRef = (m: RefundMethod) => m !== 'cash';

/**
 * 某一项按份数算默认退多少（也是退这几份的上限）：剩下的实收 × 退的份数 / 剩下的份数，算到分、舍去；全退时正好是剩下的实收。
 * 有团购券、次卡抵掉的（coveredAmount，remainingAmount 已扣掉它）：每份照扣抵以前的价算、合计不超过还能退的——两份一份券抵、一份付现金的，
 * 退付现金的那份是一整份的价，不是一半
 */
export function defaultRefundAmount(item: { remainingQuantity: number; remainingAmount: number; coveredAmount?: number }, quantity: number): number {
  if (item.remainingQuantity <= 0 || quantity >= item.remainingQuantity) return item.remainingAmount;
  return Math.min(item.remainingAmount, Math.floor(((item.remainingAmount + (item.coveredAmount ?? 0)) * quantity) / item.remainingQuantity));
}

export interface RefundSummary {
  id: number;
  refundNo: string;
  checkoutId: number;
  checkoutNo: string;
  amount: number;
  reason: string;
  status: 'completed' | 'voided';
  businessDate: string;
  createdAt: string;
  operatorName: string;
  /** 退款方式（现金、扫码……） */
  methods: RefundMethod[];
  /** 原结账单的手牌号 / 桌号 */
  tagCodes: string[];
  tableNames: string[];
}

export interface RefundDetail extends RefundSummary, VoidTrail {
  items: { category: string; name: string; quantity: number; amount: number }[];
  payments: { method: RefundMethod; amount: number; ref: string }[];
  /** 记到的班次（现金退款是所选钱箱当班的班次）；没有开班时为 null */
  shift: { id: number; shiftNo: string; staffName: string; drawerName: string | null; open: boolean } | null;
}

/** 开退款单前的核对：每项还能退多少、每种收款方式还能退多少 */
export interface RefundOptions {
  checkoutId: number;
  checkoutNo: string;
  checkoutStatus: 'completed' | 'voided';
  createdAt: string;
  totalAmount: number;
  /** 扫码收款（8.0.21）：这张结账单每种方式扫码收的、还能原路退的 */
  terminal: { method: RefundMethod; refundable: number }[];
  items: {
    category: string;
    name: string;
    quantity: number;
    /** 应收、分摊到这项的优惠（含券抵扣）、实收 = 应收 − 优惠 */
    amount: number;
    discount: number;
    refundedQuantity: number;
    refundedAmount: number;
    remainingQuantity: number;
    /** 还能退多少：实收 − 团购券、次卡抵掉的 − 已退，最低 0 */
    remainingAmount: number;
    /** 这一项里客人没付钱、由写明抵这一项的团购券或次卡抵掉的（不能退成现金），合计 = coveredAmount；没有的为空。升级前的服务端没有这三项 */
    covered?: { method: 'coupon' | 'count_card'; amount: number }[];
    coveredAmount?: number;
    /** 同名项目分在几个类别、结账后又改过类别，分不清抵的是哪一项：几项都先扣掉 */
    coverUnsure?: boolean;
  }[];
  /** 原单收过的现金类方式：收了多少、退过多少、还能退多少 */
  methods: { method: RefundMethod; paid: number; refunded: number; remaining: number }[];
  /** 原单里不能部分退的方式（储值、团购券、优惠 / 免单、券抵扣）合计，提示用 */
  nonRefundable: { method: CheckoutMethod; amount: number }[];
  /** 不能开退款单的原因（已反结账、没有能退的方式、都退完了、超过时限只有店主……）；能开时为 null */
  blocked: { code: string; message: string } | null;
  refunds: RefundSummary[];
  /**
   * 这张单按摩礼遇免掉的门票与换来它的按摩，照结账时记下的（退掉按摩后扣回门票用，JD8，算法见 @shared/refund-gift）。没有免过的为空
   */
  massageGift?: {
    /** 免掉的每张票多少钱，便宜的在前 */
    cuts: number[];
    /** 按摩够一张以上的几张手牌：每满多少得一张、结账时算进去的按摩多少 */
    cards: { every: number; massage: number }[];
    /**
     * 算进去的按摩是结账单的哪几项：units 份共算 value；spare 是同名、没换免票又能退现金的份数（先当退的是它们）；
     * card 是只在第几张手牌上，几张手牌都有的为 null
     */
    items: { category: string; name: string; units: number; value: number; spare: number; card: number | null }[];
  } | null;
  /** 退现金可以选的钱箱（与反结账同一套）；接口返回时附上 */
  drawers?: RefundShiftOptions;
}

export const COUPON_PLATFORMS = ['meituan', 'dianping', 'douyin', 'other'] as const;
export type CouponPlatform = (typeof COUPON_PLATFORMS)[number];
export const COUPON_PLATFORM_LABELS: Record<CouponPlatform, string> = {
  meituan: '美团',
  dianping: '大众点评',
  douyin: '抖音',
  other: '其他平台',
};

/** 团购券码规范化：去掉空格与连字符，字母大写 */
export const normalizeCouponCode = (input: string) => input.replace(/[\s-]/g, '').toUpperCase();
export const COUPON_CODE_PATTERN = /^[0-9A-Z]{6,64}$/;

/** 手工登记的电子支付（不是扫码收款自动记的）：微信、支付宝、银行卡（POS） */
export const MANUAL_EPAY_METHODS = ['wechat', 'alipay', 'bank_card'] as const satisfies readonly PaymentMethod[];
/** POS 参考号 / 支付单号后几位（8.2.27）：4–32 位字母或数字（微信、支付宝的完整单号 28–32 位）；全角、小写、空格按 normalizeTagCode 收拾 */
export const POS_REF_PATTERN = /^[0-9A-Z]{4,32}$/;
export const isPosRef = (ref: string) => POS_REF_PATTERN.test(normalizeTagCode(ref));
/** 收银台改版 CX73（店主 2026-12-07）：结账时手工登记的微信、支付宝、银行卡必填参考号，每天能导出来对账 */
export const MANUAL_EPAY_REF_REQUIRED = '手工登记的微信、支付宝、银行卡要填参考号：POS 小票上的「参考号」或支付单号（4–32 位字母或数字）';
export const isManualEpay = (p: { method: string; payTxId?: number | null }) => (MANUAL_EPAY_METHODS as readonly string[]).includes(p.method) && !p.payTxId;

// ───────────── 接口返回 ─────────────

/** 结账前核对：所选手牌的账单与按当前时刻计算的门票 */
/** 浴票延迟（v0.7.25 续，MEMBERSHIP_P3 第 4 节）：会员的门票在「门票跳档宽限」之上多给的分钟数与按哪一项权益 */
export interface TicketExtension {
  minutes: number;
  benefitId: number;
  code: string;
  name: string;
  version: number;
}

/** 结账里的会员（选储值支付用）：余额，与充值当日的储值额度（8.0.4 需求表 04；当天没充值为空） */
export interface CheckoutMember {
  id: number;
  name: string;
  memberNo: string;
  status: 'active' | 'frozen';
  principalBalance: number;
  bonusBalance: number;
  spendQuota: SpendQuota | null;
  /** 按每笔充值分批的各批余额（docs/WALLET_LOTS.md）；没启用时没有这一项 */
  lots?: LotBalance[] | null;
}

/**
 * 店主 2026-12-15 需求 2：一笔房费是哪张登记单的、这间房客人的按摩合计与今日过夜标准（@shared/room-overnight）；
 * 收银台「免房费（已达过夜标准）」按登记单免（POST /api/frontdesk/room-fees/waive）
 */
export interface RoomFeeOvernight {
  registrationId: number;
  overnight: import('./room-overnight').OvernightCheck;
}

export interface CheckoutPreview {
  visits: {
    visitId: number;
    visitNo: string;
    billId: number;
    tagCode: string;
    zone: TagZone;
    memberId: number | null;
    memberName: string | null;
    guestLabel: string;
    checkedInAt: string;
    groupId: number | null;
    /** 已挂明细合计（不含门票） */
    linesAmount: number;
    /**
     * discount：这一行单项打折 / 赠送折掉多少（分；amount 是原价，2026-12-04 收银需求 15 小票上标在这一行）；
     * dealCovered：团队套餐抵掉多少（店主 2026-12-11 TD7，算进 lineDiscount，不在 discount 里；不是套餐团没有这一项）；
     * discountRule：discount 是哪一类（水吧赠饮、首杯等自动的规则；手工打折为 null），预结单照它标【赠】【折】（店主 2026-12-14），升级前的服务端没有这一项
     */
    lines: {
      id: number;
      name: string;
      quantity: number;
      amount: number;
      discount: number;
      discountRule?: import('./dining-meals').AutoDiscountRule | null;
      dealCovered?: number;
      /**
       * 店主 2026-12-15 需求 2：房态中心按时间记的房费那一行——哪张登记单的、这间房客人的按摩到没到今日过夜标准（到了可以免房费）；
       * 别的明细没有这一项，升级前的服务端也没有
       */
      roomFee?: RoomFeeOvernight;
    }[];
    ticket: {
      typeId: number;
      name: string;
      segments: number;
      tierLabel: string;
      amount: number;
      stayMinutes: number;
      nextJumpAt: string;
      nextAmount: number;
      /** 反结账后重结：门票按第一次结账的时刻计算，不再随时间跳档；平时为 null */
      endAt: string | null;
      /** 一键降档（8.3.31 I16）：降了几档（0、-1……）与按在店时长算出的档数；升级前的服务端没有这两项 */
      segmentsDelta?: number;
      rawSegments?: number;
      /** 门票打折 / 赠送 / 改价（8.3.32 I16）：按此刻的门票算，少收的已算进 lineDiscount；失效的改价 stale 为真、按不打折算 */
      discount?: import('./ticket-discount').TicketDiscountView | null;
      /** 1206-06 / 07 / 08 按实际定票种：每张票、为什么、随票餐费（已算进这位客人的 amount，不在门票的 amount 里）；升级前的服务端没有这一项 */
      pick?: import('./ticket-pick').TicketPickView;
      /**
       * 按摩礼遇（店主 2026-12-13，docs/CASHIER_GIFTS.md）：这张牌的门票减了多少（已算进 lineDiscount）、账单与小票上那一句；
       * 没减为 null，升级前的服务端没有这一项
       */
      gift?: { amount: number; note: string } | null;
      /**
       * CX104：这位团员结账离场时，自己付的门票打过会员折扣，折掉多少（已算进 lineDiscount）、小票上那一句；没有为 null，升级前的服务端没有这一项。
       * 不写进 discount：那是手工打折，团队套餐会当成「套餐内打过折」不让结
       */
      leaveCut?: { amount: number; note: string } | null;
    } | null;
    /** 这位客人跳档用的宽限（分钟）：「门票跳档宽限」+ 会员的浴票延迟（v0.7.25 续）；还没选票种时页面按它先算 */
    graceMinutes: number;
    /** 会员的浴票延迟（v0.7.25 续）：多给几分钟不跳档、按哪一项；没有为 null */
    extension: TicketExtension | null;
    /** 还没有选票种（Batch 3 之前开的牌） */
    needsTicket: boolean;
    /** 房费（福田店：房间按时间计费的，只在收银台结账时收；结账时按那一刻重算）：哪间房、计了多少分钟、多少钱；没有为空 */
    roomFees: ({ room: string; chargedMinutes: number; amount: number } & Partial<RoomFeeOvernight>)[];
    /**
     * 收银台「退房并结账」（5e-4a，JG45）：这位客人还住着的客房结账时一起退房要补的房费（与前台退房同一个算法，已算进 amount）；
     * 门店没打开「新房费计价」、有押金的不在这里（照旧先到前台退房）。升级前的服务端没有这一项
     */
    stayFees?: { stayId: number; stayNo: string; roomNo: string; amount: number }[];
    /** 收银台「结束并结账」（5e-4a）：这位客人付费的、按价格表开的轰趴房结束要收的房费（已算进 amount）；升级前的服务端、开关关着没有这一项 */
    usageFees?: { usageId: number; usageNo: string; spaceCode: string; amount: number }[];
    /** 这位客人账单上单项打折折掉的钱（8.2.1）；amount 照旧是原价算的。团队套餐抵掉的也算在这里（见 deal） */
    lineDiscount?: number;
    /**
     * 团队套餐（店主 2026-12-11 TD7，docs/GROUP_DEAL_PRICE.md 第 5 节）：这张牌按成交价收 1 份（price，已算进 amount）、套餐内的抵掉
     * （covered，已算进 lineDiscount；ref 是 line:明细编号 / ticket / pass:第几张 / leisure）；主手牌的保底差额在 groupDeals。
     * 不是套餐团为 null，升级前的服务端没有这一项
     */
    deal?: { price: number; covered: { ref: string; name: string; amount: number }[]; coveredTotal: number; shortfall: number } | null;
    /** 这位客人的应收（不含服务费：服务费按收款里的优惠算，见 serviceFee） */
    amount: number;
  }[];
  /** 应收合计（不含服务费）；页面收的是 totalAmount + 服务费 − 单项打折 − 抹零 */
  totalAmount: number;
  /** 团队套餐（店主 2026-12-11 TD7–TD10）：这次里的套餐团——保底差额、结账前的提醒、不能结的原因（有就不能结）。升级前的服务端没有这一项 */
  groupDeals?: import('./group-deal').GroupDealView[];
  /** 免过房费（已达过夜标准）、此刻按摩又不够了的房费行：先恢复原价才能结（结账同样拒绝）；没有这种情况、升级前的服务端没有这一项 */
  overnightStale?: import('./room-overnight').StaleOvernightWaive[];
  /** 服务费的比例（万分之几，0 = 不收）；升级前的服务端没有这一项 */
  serviceFeeBp?: number;
  /**
   * 服务费（门店需求 1205-00；店主 2026-12-07 CX01–CX03 一律折后）：每位客人的计费基数。页面按收款里的会员折扣、券、次卡、团购券、优惠
   * 用 @shared/frontdesk-billing 的 checkoutServiceFee 算这次收多少（与结账同一个算法），结账时每位客人挂一行「服务费 10%」
   */
  serviceFee?: import('./frontdesk-billing').ServiceFeePlan;
  /**
   * 自动抹零（门店需求 1205-18）：抹零的档与能记的行；页面按收款里的会员折扣、券、团购券、优惠用 @shared/frontdesk-billing 的 checkoutRoundOff
   * 算这次抹多少（与结账同一个算法），收款只要收 totalAmount − lineDiscountAmount − 抹零。升级前的服务端没有这一项（不抹）
   */
  roundOff?: import('./frontdesk-billing').RoundOffPlan;
  /**
   * 单项打折合计（8.2.1，docs/V8221_CASHIER.md）：结账时自动记一笔「单项折扣」，收款只要收 totalAmount − lineDiscountAmount；
   * 升级前的服务端没有这一项（按 0）
   */
  lineDiscountAmount?: number;
  /**
   * 与这几张手牌有交叉的有效整单调整（8.3.30 I17）：覆盖的正好是这几张的那一条，收款时自动带成一笔「优惠」（已授权）；
   * 覆盖的不一样的要先撤销才能结账。升级前的服务端没有这一项（按空）
   */
  billAdjustments?: BillAdjustmentView[];
  /**
   * 收款前登记着的团购券（8.3.34 I19，@shared/group-buy）：每张此刻抵多少；结账时要一张不落地带上（holdId、金额一致）。
   * 它抵的门票、项目已经不在会员折扣、券、次卡的明细里。升级前的服务端没有这一项（按空）
   */
  groupBuys?: import('./group-buy').GroupBuyHoldView[];
  /** 登记的团购券一共抵多少 */
  groupBuyAmount?: number;
  /**
   * 按摩礼遇（店主 2026-12-12 至 12-13，docs/CASHIER_GIFTS.md）：这一单每张手牌的按摩金额、得几张、减了谁的票（已算进各人的
   * ticket.gift 与 lineDiscountAmount）；off = 收银员点了「不用按摩礼遇」（核对带 massageGift=off，结账带 massageGift: false）。
   * 后台关着的为 null，升级前的服务端没有这一项
   */
  massageGift?: { off: boolean; plan: import('./cashier-gifts').MassageGiftPlan; notes: { visitId: number; tagCode: string; note: string }[] } | null;
  /** 整单打折、减免的基数：应收（不含服务费，CX03）− 单项打折 − 团购券抵掉的 − 团队套餐与保底差额（团购券抵过的、套餐的成交价不再打折、减免） */
  discountBase?: number;
  /** 收银台每单人工优惠统一池（2026-12-27，WCP 四层级双封顶）：本单（或合结全组）可优惠原价总额与已用人工优惠明细 */
  manualDiscountPool?: import('./line-discount').ManualDiscountPool;
  /** 本单已有人工优惠时，因未开启「可与其他优惠同享」而被整单禁用的会员折扣说明（给收银台展示原因） */
  blockedMemberDiscounts?: {
    memberId: number;
    memberName: string;
    tagCode: string;
    benefitId: number;
    name: string;
    rate: number;
    amount: number;
    reason: string;
  }[];
  /**
   * 这几张手牌上押着的押金（8.2.1）：结账时一起退掉（会员储值扣的退回原卡，其余按原方式退）；
   * 页面按现金类押金先填好同样方式的收款（抵扣），members 的余额已经算上了储值押金退回的钱
   */
  deposits?: import('./tag-deposit').TagDeposit[];
  /** 这些手牌上的会员（可用储值支付），附余额 */
  members: CheckoutMember[];
  /** 这些会员的券（v0.7.20）：能抵多少，不能用的写原因 */
  storeCoupons?: import('./coupons').CheckoutCouponOption[];
  /** 能享的会员折扣（v0.7.25），省得多的在前；没选券、优惠时第一项必须带上 */
  memberDiscounts?: MemberDiscountOption[];
  /** 这些会员能用的次卡（v0.7.28），与每张卡这次最多能抵几份；用了次卡就不打会员折扣、不用券与优惠 */
  countCards?: import('./count-cards').CheckoutCountCardOption[];
  /** 次卡按份抵扣用的明细（已挂的明细加上此刻的门票，门票用负数编号），页面与服务端用同一个算法分配 */
  countCardLines?: import('./count-cards').CountCardLine[];
  /** 预付的渠道订单（8.0.21 OTA）：收款区默认带一行团购券（平台「其他」、券码 = 订单号） */
  otaPrepaid?: import('./ota').OtaPrepaidHint[];
  /** 「门票跳档宽限」（不含会员的浴票延迟；每位客人用的见 visits[].graceMinutes） */
  graceMinutes: number;
  pricedAt: string;
  /** 钟房里还没结束的钟单（v0.7.1）：结账时一起收尾，在钟上的下钟，还没上钟的按已做完记 */
  sessions: { sessionNo: string; tagCode: string; techNo: string; techName: string; itemName: string; clocks: number; status: 'waiting' | 'serving' }[];
  /** 还没上的菜（餐饮）：结账时只提醒，不改出品状态；客人没吃到的请先退菜 */
  dishes: { tagCode: string; name: string; quantity: number; status: 'queued' | 'cooking' | 'done' | 'served' | 'cancelled' }[];
  /** 这几张牌当「主牌」的桌上还没结的餐费（记在桌上、在桌台结，不在手牌账单里）：结账前问清再结；升级前的服务端没有这一项 */
  tables?: import('./table-main-tag').OpenTableBill[];
  /** 还在住的客房（S7）：要先退房（补齐房费挂到手牌账单、退押金）才能结账 */
  rooms?: {
    stayId: number;
    tagCode: string;
    roomNo: string;
    stayNo: string;
    /** 5e-4a（JG45）：门店打开「新房费计价」以后，能在收银台一步「退房并结账」的此刻要补的房费（已算进那位客人的应收）；不能的为 null，开关关着没有这一项（照旧先退房） */
    due?: number | null;
    /** 不能一步退房的原因（有押金）；能的为 null */
    blocked?: string | null;
  }[];
  /** 派对房等开着的使用单（v0.7.19）：结账后自动结束 */
  /**
   * 开着的派对房等使用单：没设计费的结账后自动结束；设了计费的（v0.7.28，priced）要先「结束使用」挂房费才能结账，
   * minutes 是到此刻用了多久，estimate 是按此刻算的房费与开台费（结束时按结束那一刻再算）
   */
  usages?: {
    usageId: number;
    usageNo: string;
    tagCode: string;
    spaceCode: string;
    spaceName: string;
    priced?: boolean;
    guest?: boolean;
    minutes?: number;
    estimate?: number | null;
    /** 5e-4a：门店打开「新房费计价」以后，能在收银台一步「结束并结账」的（按价格表开的轰趴房）结束要收的房费（已算进付费那位的应收）；不能的为 null，开关关着没有这一项 */
    due?: number | null;
  }[];
}

/** 反结账退现金可以选的钱箱（v0.7.1，跨钱箱退款）：此刻当班的班次；original 原单收款的班次，mine 反结账人自己的班次 */
export interface RefundShiftOptions {
  /** drawerName：按钱箱交班开的班是钱箱名（按人交班的为 null，显示「某某的钱箱」） */
  shifts: { id: number; shiftNo: string; staffName: string; drawerName: string | null; startedAt: string; mine: boolean; original: boolean }[];
  /** 建议的默认：原单收款的班次仍在班上时选它，否则是自己的班次，只有一个当班的班次时选它；都没有时为 null */
  suggested: number | null;
}

export interface CheckoutPayment {
  id: number;
  method: CheckoutMethod;
  amount: number;
  ref: string;
  memberId: number | null;
  memberName: string | null;
  consumption: { id: number; docNo: string; principal: number; bonus: number; status: 'completed' | 'reversed' } | null;
  coupon: { id: number; platform: CouponPlatform; code: string; dealName: string; status: 'active' | 'voided' } | null;
  /** 优惠 / 免单的授权人（原因记在 ref） */
  approvedByName: string | null;
  /** 挂账的协议单位（签单人记在 ref）；不是挂账为 null（收银台排查 2026-12-05：小票上原来只有签单人） */
  accountName?: string | null;
}

/**
 * 优惠与赠送（8.1.15，docs/DESKS_V8115.md 第 4 节）：结账单上每一笔减掉钱的权益——是什么、减了多少、谁经办的、
 * 用在哪几条明细上。签赠是标了签赠的券（8.1.9），与普通券分开写；次卡、会员储值、团购券是预付或平台结算，不算优惠。
 */
export const PERK_KINDS = ['gift', 'coupon', 'member_discount', 'discount'] as const;
export type PerkKind = (typeof PERK_KINDS)[number];
export const PERK_KIND_LABELS: Record<PerkKind, string> = { gift: '签赠', coupon: '券抵扣', member_discount: '会员折扣', discount: '优惠 / 免单' };
/** 小票、账单明细行上的短标记：这一行被哪一类权益抵到了（整单的优惠 / 免单不标在行上） */
export const PERK_MARKS: Record<PerkKind, string> = { gift: '赠', coupon: '券', member_discount: '折', discount: '惠' };

/**
 * 单项打折那一行前面的标记（8.2.1；含餐、自助、首杯赠、水吧赠饮 8.2.8 / 8.2.19 / WG3）：折到 0、首杯或赠饮标【赠】，别的标【折】；
 * 团队套餐（TD7）不当赠送，由调用方另写。小票（ESC/POS）与浏览器结账单共用，两处写法一样（店主 2026-12-14 验收：浏览器结账单漏标【赠】）
 */
export const lineDiscountMark = (ld: { rule?: string | null; finalAmount: number }): '【赠】' | '【折】' =>
  ld.finalAmount === 0 || ld.rule === 'first_cup' || ld.rule === 'water_gift' ? '【赠】' : '【折】';

export interface CheckoutPerk {
  /** 对应的那一笔收款明细（券抵扣、会员折扣、优惠 / 免单） */
  paymentId: number;
  kind: PerkKind;
  /** 券名、会员权益名；优惠 / 免单没有名称，为空 */
  name: string;
  amount: number;
  /** 说明：签赠与手动发券的事由、会员折扣打几折、优惠 / 免单的原因 */
  detail: string;
  /** 签赠的发放渠道（管家部、客户部……）；别的为空 */
  channel: string;
  /** 经办人留痕，按小票上写的顺序：发放、授权；按规则自动发的券、按档阶自动打的会员折扣没有（经办是收银） */
  operators: { role: string; name: string }[];
  /** 用在哪几条明细上（券、会员折扣记了适用的明细）；整单的优惠 / 免单为空 */
  lineIds: number[];
  /** 券号（8.1.40：结账单上印券号，对账、核销追溯用）；不是券的为空 */
  code?: string | null;
}

/** 一条优惠在小票、账单上的一行字：「签赠 · 足疗体验券」「券抵扣 · 满 100 减 20」「会员折扣 · 结账折扣」「优惠 / 免单」 */
export function perkTitle(p: Pick<CheckoutPerk, 'kind' | 'name'>): string {
  return p.name ? `${PERK_KIND_LABELS[p.kind]} · ${p.name}` : PERK_KIND_LABELS[p.kind];
}
/** 经办人的一行字：「管家部 · 发放 张三 · 授权 李四」；没有经办人时为空 */
export function perkOperatorsText(p: Pick<CheckoutPerk, 'channel' | 'operators'>): string {
  return [p.channel, ...p.operators.map((o) => `${o.role} ${o.name}`)].filter(Boolean).join(' · ');
}
/** 这张结账单一共优惠了多少（签赠、券、会员折扣、优惠 / 免单相加） */
export const perksTotal = (perks: readonly Pick<CheckoutPerk, 'amount'>[]) => perks.reduce((s, p) => s + p.amount, 0);

export interface CheckoutDetail extends VoidTrail {
  id: number;
  checkoutNo: string;
  status: 'completed' | 'voided';
  totalAmount: number;
  note: string;
  businessDate: string;
  operatorName: string;
  createdAt: string;
  /** 开票到哪一步（CZT13）：「结账记录」点开的这一份才有 */
  invoice?: InvoiceMark | null;
  /** 按实际时间补录的结账（R1.9）：纸质单号、实际时间与补录人；平时为 null */
  backfill: BackfillMark | null;
  bills: {
    billId: number;
    billNo: string;
    /** 手牌账单的来访与牌号；桌台账单（餐饮第二步）为 null */
    visitId: number | null;
    visitNo: string | null;
    tagCode: string | null;
    /** 桌台账单：开台与桌号；手牌账单为 null */
    tableSessionId: number | null;
    tableName: string | null;
    /** 结账客人：手牌 1 人，桌台按开台人数 */
    guests: number;
    memberName: string | null;
    guestLabel: string;
    amount: number;
    stayMinutes: number;
    /** 门票（只有手牌账单有） */
    ticketName: string | null;
    ticketSegments: number | null;
    ticketAmount: number | null;
    /** 会员的浴票延迟（v0.7.25 续）：门票多给了几分钟不跳档（没有为 0） */
    ticketExtensionMinutes: number;
  }[];
  payments: CheckoutPayment[];
  /** 优惠与赠送（8.1.15）：签赠、券、会员折扣、优惠 / 免单，各带经办人；没有为空 */
  perks: CheckoutPerk[];
  /** 本次结账后同行组里仍在店的手牌 */
  remainingMates: string[];
  /** 这张结账单的退款单（v0.7.20，含已作废的） */
  refunds: RefundSummary[];
  /** 收银台改版 CX52：结账时多扫、自动原路退回的（分）；没有为空。8.4.44 以前的服务端不带 */
  overScanRefunds?: { method: 'wechat' | 'alipay'; amount: number; status: PayRefundStatus }[];
  /**
   * 这张单用押金、预付抵的那几笔收款（前台体验 06）：是哪张手牌先付的、哪一笔押金 / 预付、谁付的；
   * 页面据此把「先付」和「这次收」分开写。没有为空；8.4.199 及以前的服务端不带
   */
  prepaid?: { paymentId: number; depositNo: string; kind: 'deposit' | 'current_bill_prepay' | 'group_master_prepay'; tagCode: string | null; payerNote: string }[];
}

export interface CheckoutSummary {
  id: number;
  checkoutNo: string;
  status: 'completed' | 'voided';
  totalAmount: number;
  tagCodes: string[];
  /** 桌台结账单（餐饮第二步）的桌号；手牌结账单为空 */
  tableNames: string[];
  methods: CheckoutMethod[];
  operatorName: string;
  createdAt: string;
  businessDate: string;
  /** 补录的结账单的纸质单号（R1.9）；平时为 null */
  backfillSlipNo: string | null;
  /** 生效的退款单合计（v0.7.20）；没有退款为 0 */
  refundedAmount: number;
  /**
   * 历史账单的金额分列（前台体验 06，店主 2026-12-15：历史列表原来只写原合计，团队单看着像收了 ¥2,921.80）。
   * 实付 = 客人付的（同 checkoutReceivedOf，押金、预付在这次抵的也算）；此前先付 = 其中用押金、预付抵的；
   * 套餐抵扣、抹零 = 这张单记的团队套餐抵扣、自动抹零（反结账后撤下，为 0）。8.4.199 及以前的服务端不带这四项
   */
  receivedAmount?: number;
  prepaidAmount?: number;
  packageAmount?: number;
  roundOffAmount?: number;
  /** 开票到哪一步（CZT13）；没有能开的（全用储值付的、反结账的）是 null */
  invoice?: InvoiceMark | null;
}

/** 一张结账单的金额分列：实付、此前先付、这次收、原合计、套餐抵扣、抹零、其他优惠（分） */
export interface CheckoutMoneySplit {
  /** 实付：客人付的，含此前先付 */
  received: number;
  /** 此前先付：押金、预付在这张单抵的 */
  prepaid: number;
  /** 这次收 = 实付 − 此前先付 */
  now: number;
  /** 原合计：结账合计，套餐抵扣、抹零、优惠都还没减 */
  total: number;
  packageOff: number;
  roundOff: number;
  /** 别的优惠（券、会员折扣、优惠 / 免单、单项打折、按摩礼遇）= 原合计 − 实付 − 套餐抵扣 − 抹零 */
  otherOff: number;
}

/**
 * 历史账单一行的金额分列。服务端没带实付（旧版）时按原合计算、不分列；套餐抵扣加抹零比「原合计 − 实付」还多的
 * （不该有，读到了对不上的数）不硬拆，都并进其他优惠，主金额仍是实付
 */
export function checkoutMoneySplit(c: Pick<CheckoutSummary, 'totalAmount' | 'receivedAmount' | 'prepaidAmount' | 'packageAmount' | 'roundOffAmount'>): CheckoutMoneySplit {
  const total = c.totalAmount;
  const received = c.receivedAmount ?? total;
  const prepaid = Math.min(Math.max(0, c.prepaidAmount ?? 0), received);
  const off = Math.max(0, total - received);
  const known = (c.packageAmount ?? 0) + (c.roundOffAmount ?? 0);
  const fits = known <= off;
  return {
    received,
    prepaid,
    now: received - prepaid,
    total,
    packageOff: fits ? (c.packageAmount ?? 0) : 0,
    roundOff: fits ? (c.roundOffAmount ?? 0) : 0,
    otherOff: fits ? off - known : off,
  };
}

/** 金额分列写成一行字：「原合计 ¥2,921.80 · 套餐抵扣 ¥1,497.00 · 抹零 ¥0.80」；没有优惠（原合计 = 实付）为空 */
export function checkoutOffText(m: CheckoutMoneySplit): string {
  if (m.total === m.received) return '';
  const part = (label: string, cents: number) => (cents > 0 ? `${label} ${formatYuan(cents)}` : '');
  return [`原合计 ${formatYuan(m.total)}`, part('套餐抵扣', m.packageOff), part('抹零', m.roundOff), part('其他优惠', m.otherOff)].filter(Boolean).join(' · ');
}

/** 先付与这次收写成一行字：「此前先付 ¥74.00 + 这次收 ¥1,350.00」；没有先付为空 */
export function checkoutPrepaidText(m: CheckoutMoneySplit): string {
  return m.prepaid > 0 ? `此前先付 ${formatYuan(m.prepaid)} + 这次收 ${formatYuan(m.now)}` : '';
}

// ───────────── 交班（店主 #11） ─────────────

/**
 * 一个班次（开班到交班）内本人经办的收款汇总；未交班时为实时数据，交班后为快照。
 * R1.2 起（店主 2026-10-29 签认）：结账收款算在收款时的班次，之后被反结账也不减；反结账退的现金
 * 算在执行反结账的人当时的班次、扣减应有现金（原单与反结账在同一班次时两者相抵）。之前的快照没有退款一项。
 */
export interface ShiftSummary {
  from: string;
  to: string;
  /** 本班次收款的结账单（含之后被反结账的） */
  checkouts: { count: number; total: number };
  /** 结账收款按方式（含会员储值、团购券、优惠 / 免单） */
  checkoutByMethod: { method: CheckoutMethod; count: number; amount: number }[];
  recharges: { count: number; paid: number; bonus: number; byMethod: { method: PaymentMethod; count: number; amount: number }[] };
  /** 会员工作台直接登记的储值消费（不经前台结账） */
  walletConsumes: { count: number; total: number };
  coupons: { platform: CouponPlatform; count: number; amount: number }[];
  /** 本班次内本人做的反结账（原单可能在别的班次）；cashRefund 为退给客人的现金（R1.2 起） */
  /** voidedByName：跨钱箱退款时做反结账的是别人（v0.7.1），写明是谁；本人做的没有这一项 */
  voids: { checkoutNo: string; amount: number; reason: string; voidedAt: string; cashRefund?: number; voidedByName?: string }[];
  /**
   * 反结账退款按原收款方式（R1.2 起）：现金从本班钱箱退，扣减应有现金；扫码、银行卡、团购在商户后台原路退回并登记退款单号。
   * 升级（迁移 017）时已有的班次与之前的快照没有这一项：反结账只列提醒、不扣现金（cashRefund、cash.refund 同样没有）
   */
  refunds?: { count: number; total: number; byMethod: { method: CheckoutMethod; amount: number }[] };
  /**
   * 客房押金（S7，v0.7.4）：本班次收、退的押金，按收款方式；押金是负债、不算营业额，现金押金计入应有现金。
   * 本班次没有押金往来、升级之前交班的快照都没有这一项（没有现金押金时 cash.deposit 同样没有）
   */
  deposits?: {
    received: { method: PaymentMethod; count: number; amount: number }[];
    refunded: { method: PaymentMethod; count: number; amount: number }[];
  };
  /**
   * 退款单（v0.7.20，离店后部分退款）：记到本班次的退款，按退款方式；现金从本班钱箱退、扣减应有现金，
   * 微信、支付宝、银行卡、其他在商户后台退，列出退款单号只作提醒。别人从本班钱箱退的写明是谁。
   * 本班次没有退款单、升级之前交班的快照都没有这一项（cash.refundSlip 同样没有）
   */
  refundSlips?: {
    count: number;
    total: number;
    byMethod: { method: PaymentMethod; count: number; amount: number }[];
    list: {
      refundNo: string;
      checkoutNo: string;
      amount: number;
      cash: number;
      reason: string;
      createdAt: string;
      refs: { method: PaymentMethod; amount: number; ref: string }[];
      operatorName?: string;
    }[];
  };
  /**
   * 储值退回（v0.7.26，M72）：记到本班次的退储值单，按退款方式；现金从本班钱箱退、扣减应有现金，
   * 微信、支付宝、银行卡、其他列出退款单号只作提醒。别人从本班钱箱退的写明是谁。
   * 本班次没有退储值、升级之前交班的快照都没有这一项（cash.memberRefund 同样没有）
   */
  memberRefunds?: {
    count: number;
    total: number;
    byMethod: { method: PaymentMethod; count: number; amount: number }[];
    list: {
      refundNo: string;
      memberName: string;
      amount: number;
      cash: number;
      reason: string;
      createdAt: string;
      refs: { method: PaymentMethod; amount: number; ref: string }[];
      operatorName?: string;
    }[];
  };
  /**
   * 次卡（v0.7.28）：本班次卖的卡与退的卡，按方式；现金进出本班钱箱。本班次没有次卡往来、升级之前交班的快照都没有这一项
   * （cash.countCard 同样没有）
   */
  countCards?: {
    sales: { count: number; total: number; byMethod: { method: PaymentMethod; count: number; amount: number }[] };
    refunds: { count: number; total: number; byMethod: { method: PaymentMethod; count: number; amount: number }[] };
  };
  /**
   * 会员卡押金（8.1.15，docs/MEMBERS_V8115.md）：本班次收、退的实体卡押金，按方式；押金是负债、不算营业额、不进会员储值，
   * 现金押金计入应有现金。本班次没有会员卡押金往来、升级之前交班的快照都没有这一项（没有现金押金时 cash.cardDeposit 同样没有）
   */
  cardDeposits?: {
    received: { method: PaymentMethod; count: number; amount: number }[];
    refunded: { method: PaymentMethod; count: number; amount: number }[];
  };
  /**
   * 收银台改版 CX56：扫码收款原路退回失败、改成「线下已退」用现金退的，从本班钱箱拿钱，扣减应有现金（cash.scanRefund）。
   * 本班次没有、之前交班的快照都没有这一项
   */
  scanRefunds?: {
    count: number;
    total: number;
    list: { outRefundNo: string; amount: number; note: string; createdAt: string; operatorName: string }[];
  };
  /**
   * 按钱箱交班（v0.7.28）的班次：各人经办的结账与充值（一个钱箱几个人收款，交班时看各收了多少）；按人交班的班次没有这一项
   */
  byOperator?: ShiftOperatorTotals[];
  /**
   * 港元现金（8.2.30，docs/V8230_CASHIER.md 第 1 节）：本班次结账收的港元。港元进钱箱、找零给人民币，所以结账现金里这几笔折成的
   * 人民币（worth = 收款 + 找零）不在钱箱里，从应有现金扣掉（cash.hkd），另按港元对实点（expected 港仙）。
   * 本班次没收过港元、升级之前交班的快照都没有这一项
   */
  hkd?: { count: number; expected: number; worth: number };
  /**
   * 应有现金 = 备用金 + 结账现金 + 充值现金 − 反结账退现金 + 押金现金（收 − 退）− 退款单退现金 − 储值退回的现金 + 次卡现金（卖 − 退）
   * + 会员卡押金现金（收 − 退）− 港元收款折成的人民币（8.2.30）− 扫码线下已退的现金（CX56）
   */
  cash: {
    opening: number;
    checkout: number;
    recharge: number;
    refund?: number;
    deposit?: number;
    refundSlip?: number;
    memberRefund?: number;
    countCard?: number;
    cardDeposit?: number;
    /** 8.2.30：港元收款折成的人民币（收款 + 找零），从应有现金扣掉；没收过港元时没有 */
    hkd?: number;
    /** CX56：扫码收款线下已退、用现金退的（从本班钱箱拿），扣减应有现金；没有时不列 */
    scanRefund?: number;
    expected: number;
  };
}

export interface ShiftOperatorTotals {
  staffId: number;
  staffName: string;
  checkouts: { count: number; total: number };
  recharges: { count: number; paid: number };
}

// ───────────── 交班方式（v0.7.28 ⑨，N11） ─────────────

/** 交班方式：按人交班（默认，一人一个班次、各点各的钱）或按钱箱交班（同一个钱箱的人在同一个班次上，交班时点这个钱箱的钱） */
export const SHIFT_MODES = ['person', 'drawer'] as const;
export type ShiftMode = (typeof SHIFT_MODES)[number];
export const SHIFT_MODE_LABELS: Record<ShiftMode, string> = { person: '按人交班', drawer: '按钱箱交班' };

/** 钱箱（后台「门店基本规则」维护）：编号保存后不变，不能删、只能停用 */
export interface CashDrawer {
  key: string;
  label: string;
  active: boolean;
}
export const CASH_DRAWER_KEY = /^k\d{1,3}$/;
export const MAX_CASH_DRAWERS = 20;
export const DEFAULT_CASH_DRAWERS: CashDrawer[] = [{ key: 'k1', label: '1 号钱箱', active: true }];

/** 班次上的人：按人交班时只有开班人；按钱箱交班时同一个钱箱的人，可以中途加入、离开 */
export interface ShiftMember {
  staffId: number;
  staffName: string;
  joinedAt: string;
  /** 还在这个班次上为 null */
  leftAt: string | null;
}

/** 开班页按钱箱交班时选钱箱：每个钱箱此刻有没有开着的班次、谁在上面 */
export interface DrawerBoard {
  mode: ShiftMode;
  drawers: {
    key: string;
    name: string;
    /** 停用了、但还有开着的班次时也列出来（可以加入、交班，不能新开） */
    active: boolean;
    shift: { id: number; shiftNo: string; startedAt: string; openingCash: number; members: ShiftMember[] } | null;
  }[];
  /** 本人此刻所在的班次 */
  mine: number | null;
}

export interface ShiftRecord {
  id: number;
  shiftNo: string;
  staffId: number;
  staffName: string;
  status: 'open' | 'closed';
  businessDate: string;
  startedAt: string;
  openingCash: number;
  endedAt: string | null;
  expectedCash: number | null;
  countedCash: number | null;
  /** 8.2.30：交班时应有、实点的港元（港仙）；没收过港元为 null */
  expectedHkd: number | null;
  countedHkd: number | null;
  note: string;
  handedToName: string | null;
  closedByName: string | null;
  /** 已交班且交班人不是本人（按钱箱时，交班时不在这个钱箱上）。旧接口没有这一项。 */
  closedOnBehalf?: boolean;
  summary: ShiftSummary;
  /** 按钱箱交班开的班：钱箱名（开班时的名字）；按人交班的为 null */
  drawerName: string | null;
  /** 班次上的人（加入、离开的时间） */
  members: ShiftMember[];
  /** 交班盲点（8.2.30）：看到应有现金之前提交的实点；没提交、提交以后又有现金进出作废了的为 null */
  blindCount: { countedCash: number; countedHkd: number | null; countedAt: string } | null;
  /**
   * 作废的实点（试营业前排查，2026-12-31）：报了实点以后这个班又有现金进出，那次不作数、要重新点；按先后排，没有的不带。
   * 重新报的时候带上最后一个的 id（recountOf），旧页面原样重提的不会当成重新点。expectedCash 是那次报的时候应有多少，还遮着的不给
   */
  blindVoided?: { id: number; countedCash: number; countedHkd: number | null; countedAt: string; countedByName: string; expectedCash?: number }[];
  /**
   * 交班盲点（8.2.30，Codex 审查 06b2eee）：门店开了盲点、还没提交实点时，接口不给当班的人看应有现金——
   * 为 true 时汇总里的金额都记 0（只留笔数、备用金，收过港元的留 hkd.count），页面不显示金额
   */
  blind?: boolean;
}

/** 经营看板（S3.5） */
export interface DashboardData {
  today: string;
  /** 仅有「查看在店手牌」权限可见。未结包括已先离场和反结账待更正的手牌。 */
  inStore: {
    count: number;
    unsettled: number;
    ticketEstimate: number;
    noTicket: number;
    /** 每次有效来访算一人次。人时按各店本营业日内来访区间累加，包含临时外出。 */
    arrivals: number;
    personHours: number;
    /** 仍在店的本日 / 跨日手牌，已标外出的另列。 */
    hereToday: number;
    hereEarlier: number;
    away: number;
    differentDates: boolean;
  } | null;
  todayStats: {
    checkouts: number;
    guests: number;
    net: number;
    ticket: number;
    byMethod: { method: CheckoutMethod; amount: number }[];
    /** 交班盲点（8.2.30）：调用的人还没提交实点，byMethod 不给（空），页面写明 */
    blind?: boolean;
    /** 优惠 / 免单（已含在 net 里，单列）；与日结同一口径：当日结账的减去当日反结账的，可为负 */
    discount: number;
    /** 券抵扣（v0.7.20，已含在 net 里，单列，口径同优惠） */
    coupon: number;
    /** 会员折扣（v0.7.25，已含在 net 里，单列，口径同券抵扣） */
    memberDiscount?: number;
    /** 当天的退款单（v0.7.20，不在 net 里：净营业额 = net − 优惠 − 券抵扣 − 会员折扣 − 退款） */
    refund: number;
    rechargePaid: number;
    rechargeCount: number;
    /** 其中线上（小程序，v0.7.26）：微信支付到账，不进交班 */
    rechargeOnline?: number;
    rechargeOnlineCount?: number;
    /** 当天的储值退回（v0.7.26，退的本金；不是营业额，净充值 = 充值实收 − 储值退回） */
    memberRefund?: number;
    memberRefundCount?: number;
  };
  tickets: { name: string; count: number; amount: number }[];
  days: { date: string; net: number; checkouts: number; rechargePaid: number }[];
  openShifts: { shiftNo: string; staffName: string; startedAt: string }[];
}

/**
 * 8.2.27 结账记录搜索：牌号（含部分，全角也认）、单号后几位、金额（元，「499」「499.00」）、经办人、桌号；空的全列
 */
export function checkoutMatches(c: { checkoutNo: string; tagCodes?: string[]; tableNames?: string[]; totalAmount: number; receivedAmount?: number; operatorName: string }, q: string): boolean {
  const t = normalizeTagCode(q);
  if (!t) return true;
  const cents = parseYuan(t);
  return (
    (c.tagCodes ?? []).some((code) => code.includes(t)) ||
    c.checkoutNo.toUpperCase().endsWith(t) ||
    // 金额按原合计或实付都认（前台体验 06：列表主金额改成实付以后，照着实付搜也要搜得到）
    (cents !== null && (c.totalAmount === cents || c.receivedAmount === cents)) ||
    c.operatorName.includes(q.trim()) ||
    (c.tableNames ?? []).some((n) => n.toUpperCase().includes(t))
  );
}

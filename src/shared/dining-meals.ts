// 8.2.8 餐厅入口、含餐与裸票时段价（docs/V8228_DINING_MEALS.md）：前后端共用。

import type { AwayLockBrief } from './away-lock';

export const MEAL_PERIOD_KEYS = ['breakfast', 'lunch', 'dinner', 'supper'] as const;
export type MealPeriodKey = (typeof MEAL_PERIOD_KEYS)[number];
export const MEAL_PERIOD_LABELS: Record<MealPeriodKey, string> = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', supper: '夜宵' };

/**
 * 一个餐段：起止是一天里的第几分钟（end 小于 start 的跨过午夜），price 是这一段的餐费（分，0 = 这一段不供餐；含餐抵扣时记的原价）。
 * sellAlone（1205-00）：票不含这一餐（或含的吃满了）的客人能不能照 price 单买；false =「不单独计费」，只有票里含的能吃
 * （票种上单写了这一餐价钱的照票种的价收，见 mealCharge）
 */
export interface MealPeriod {
  key: MealPeriodKey;
  start: number;
  end: number;
  price: number;
  sellAlone: boolean;
}

/** 店主 2026-11-27 走场：早餐 / 夜宵 99、午餐 199、晚餐 299（时间是先定的，后台可改；8.2.8-1）；都能单买（1205-00 以前的做法） */
export const DEFAULT_MEAL_PERIODS: readonly MealPeriod[] = [
  { key: 'breakfast', start: 6 * 60, end: 10 * 60 + 30, price: 9900, sellAlone: true },
  { key: 'lunch', start: 11 * 60, end: 14 * 60 + 30, price: 19900, sellAlone: true },
  { key: 'dinner', start: 17 * 60, end: 21 * 60, price: 29900, sellAlone: true },
  { key: 'supper', start: 22 * 60, end: 2 * 60, price: 9900, sellAlone: true },
];

/** 自动折扣的规则（单项打折表里档 auto 的那几条）；round_off 是手牌结账的自动抹零（门店需求 1205-18，迁移 854） */
export type AutoDiscountRule = 'included_meal' | 'buffet' | 'first_cup' | 'round_off';
export const AUTO_DISCOUNT_LABELS: Record<AutoDiscountRule, string> = { included_meal: '含餐', buffet: '自助', first_cup: '首杯赠', round_off: '自动抹零' };

const inPeriod = (p: MealPeriod, minute: number) => (p.start <= p.end ? minute >= p.start && minute < p.end : minute >= p.start || minute < p.end);

/** 一天里第几分钟落在哪个餐段（不供餐的段不算）；不在任何餐段为 null */
export function mealPeriodAt(periods: readonly MealPeriod[], minute: number): MealPeriod | null {
  return periods.find((p) => p.price > 0 && inPeriod(p, minute)) ?? null;
}

/** 这次来访能用几餐：在店不到 12 小时按 12 小时档，满了按 24 小时档（门票的档数 segments） */
export function mealAllowance(ticket: { meals12h: number; meals24h: number } | null, segments: number): number {
  if (!ticket) return 0;
  return segments >= 2 ? ticket.meals24h : ticket.meals12h;
}

/** 票种里跟餐有关的那几样（1205-00）：含的餐限哪几段、这张票吃哪一段收多少 */
export interface TicketMealRule {
  name: string;
  mealPeriods: readonly MealPeriodKey[];
  mealPrices: Partial<Record<MealPeriodKey, number>>;
}

/** 这一餐怎么收：含餐（记 price、折成 0）、照价（price）、不能吃（这一段不单独卖，reason 是给门口看的一句） */
export type MealCharge = { kind: 'included' | 'paid'; price: number } | { kind: 'blocked'; reason: string };

/**
 * 入口登记这一餐怎么收（1205-00，店主 2026-12-05 新规则；服务端登记、预览与测试共用）：
 *   · 票含这一段（没限餐段的哪一段都算）、含的还没吃满 → 含餐，记这一段的原价、自动折成 0；
 *   · 不然照价：票种单写了这一段的价照它（含餐门票晚餐 299、非餐门票晚餐 399），没写的照这一段的价——这一段不单独卖的不能吃
 */
export function mealCharge(period: MealPeriod, ticket: TicketMealRule | null, allowance: number, used: number): MealCharge {
  const label = MEAL_PERIOD_LABELS[period.key];
  const covers = !!ticket && (ticket.mealPeriods.length === 0 || ticket.mealPeriods.includes(period.key));
  if (covers && used < allowance) return { kind: 'included', price: period.price };
  const own = ticket?.mealPrices[period.key];
  if (own !== undefined && own > 0) return { kind: 'paid', price: own };
  if (period.sellAlone) return { kind: 'paid', price: period.price };
  if (!ticket) return { kind: 'blocked', reason: `${label}不单独卖：这位客人还没选票种；要吃请先选含${label}的票种` };
  if (covers && allowance > 0) return { kind: 'blocked', reason: `${label}不单独卖：这位客人的票（${ticket.name}）含的 ${allowance} 餐已经吃满；要吃请先改含餐更多的票种` };
  return { kind: 'blocked', reason: `${label}不单独卖：这位客人的票（${ticket.name}）不含${label}；要吃请先改含${label}的票种` };
}

/** 餐段的时间写成「06:00–10:30」 */
export function mealPeriodRange(p: { start: number; end: number }): string {
  const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return `${hm(p.start)}–${p.end < p.start ? '次日 ' : ''}${hm(p.end)}`;
}

/** 入口刷手牌看到的：这位客人、此刻的餐段、这一餐收多少 */
export interface MealEntryPreview {
  visitId: number;
  tagCode: string;
  guest: string;
  /** 入场时刻（1205-13） */
  checkedInAt: string;
  ticketName: string | null;
  /** 此刻的餐段；price 是这位客人这一餐记在手牌上的价（含餐的是原价、登记时折成 0；照价的按票种单写的价或这一段的价，1205-00） */
  period: { key: MealPeriodKey; label: string; range: string; price: number } | null;
  /** 这次来访能用几餐、已经用了几餐（含餐的） */
  allowance: number;
  used: number;
  /** 这一餐已经登记过了 */
  entered: boolean;
  /** 登记会怎么收：含餐抵扣（0 元）还是裸票照价；不在供餐时间、这一餐不能吃（notSold）为 null */
  kind: 'included' | 'paid' | null;
  /** 1205-00：这一段不单独卖、这位客人的票又不含（或已吃满）——给门口看的原因，登记会被拒（MEAL_NOT_SOLD）；能吃为 null */
  notSold: string | null;
  /** 8.3.47（入2）：客人锁牌外出时锁到几点（lockUntil 为 null = 不限时）；没锁为 null。只是提示，登记时照旧由挂账拦（TAG_AWAY_LOCKED） */
  awayLock: AwayLockBrief | null;
}

/** 当天登记过的一条 */
export interface MealEntryRow {
  id: number;
  visitId: number;
  /** 8.3.47（入1）：那一行餐费的明细编号（bill_lines.id），作废登记按它作废，不再按名字、金额去账单里对 */
  lineId: number;
  tagCode: string;
  guest: string;
  period: MealPeriodKey;
  kind: 'included' | 'paid';
  price: number;
  staffName: string;
  at: string;
  /** 那一行餐费作废了 */
  voided: boolean;
}

// ───────────── 8.2.19 水吧取餐叫号 ─────────────

/** 一单的状态：制作中 / 请取餐 / 已取 / 已退 */
export type PickupState = 'making' | 'ready' | 'served' | 'cancelled';
export const PICKUP_STATE_LABELS: Record<PickupState, string> = { making: '制作中', ready: '请取餐', served: '已取', cancelled: '已退' };

/** 客人扫码看的进度 */
export interface PickupProgress {
  pickupNo: number;
  state: PickupState;
  /** 前面还有几单在做（自己在做的时候才算） */
  ahead: number;
  items: { name: string; quantity: number; status: string }[];
}

/** 叫号屏：今天制作中、请取餐的号 */
export interface PickupBoard {
  date: string;
  making: number[];
  ready: number[];
}

/** 取餐号写成 3 位（A001 的样子：前面加 A 表示水吧） */
export const pickupLabel = (n: number) => `A${String(n).padStart(3, '0')}`;

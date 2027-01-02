// 8.2.8 餐厅入口、含餐与裸票时段价（docs/V8228_DINING_MEALS.md）：前后端共用。

import type { AwayLockBrief } from './away-lock';
import { formatYuan } from './money';

export const MEAL_PERIOD_KEYS = ['breakfast', 'lunch', 'dinner', 'supper'] as const;
export type MealPeriodKey = (typeof MEAL_PERIOD_KEYS)[number];
export const MEAL_PERIOD_LABELS: Record<MealPeriodKey, string> = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', supper: '夜宵' };

/**
 * 一个餐段：起止是一天里的第几分钟（end 小于 start 的跨过午夜），price 是这一段的餐费（分，0 = 这一段不供餐；含餐抵扣时记的原价）。
 * sellAlone（1205-00）：票不含这一餐（或含的吃满了）的客人能不能照 price 单买；false =「不单独计费」。
 * 1206-07 起入口不再拦：按实际定票种时先找含这一段的票（@shared/ticket-pick），不参与的照 price 收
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
export type AutoDiscountRule = 'included_meal' | 'buffet' | 'first_cup' | 'round_off' | 'play_pass' | 'group_package' | 'water_gift' | 'massage_gift' | 'team_member';
/**
 * play_pass（2026-12-10，WQ5、WQ6）：休闲娱乐、新生乐园门票随门票结（结账时按每张票有没有畅玩券定另收什么）；
 * group_package（店主 2026-12-11，TD7，迁移 876）：团队套餐内的明细按成交价收，结账时抵掉（那张牌另挂「团队套餐 1 份」）；
 * water_gift（店主 2026-12-13 WG1–WG8，迁移 945）：水吧赠饮，门票客人每 2 小时免一杯（取代 first_cup，以前记的 first_cup 照旧显示）；
 * massage_gift（店主 2026-12-13 AY1–AY15，迁移 945）：按摩礼遇，结账时门票那一行减掉的裸票价（docs/CASHIER_GIFTS.md）；
 * team_member（店主 2026-12-25 CX104，迁移 1139）：团员结账离场时打过的会员折扣，团队最后一起结账时照离场时存的数记到那几行上
 */
export const AUTO_DISCOUNT_LABELS: Record<AutoDiscountRule, string> = {
  included_meal: '含餐',
  buffet: '自助',
  first_cup: '首杯赠',
  round_off: '自动抹零',
  play_pass: '随门票结',
  group_package: '团队套餐',
  water_gift: '水吧赠饮',
  massage_gift: '按摩礼遇',
  team_member: '团员会员折扣',
};

const inPeriod = (p: MealPeriod, minute: number) => (p.start <= p.end ? minute >= p.start && minute < p.end : minute >= p.start || minute < p.end);

/** 一天里第几分钟落在哪个餐段（不供餐的段不算）；不在任何餐段为 null */
export function mealPeriodAt(periods: readonly MealPeriod[], minute: number): MealPeriod | null {
  return periods.find((p) => p.price > 0 && inPeriod(p, minute)) ?? null;
}

/**
 * 这次来访这一档票种「含几餐」：在店不到 12 小时按 12 小时档，满了按 24 小时档（门票的档数 segments）。
 * 2026-12-10 起只看是不是 0（含餐自助 ZS1、ZS4：0 = 不含餐；不是 0 的早餐、午餐、夜宵不限顿数，晚餐每张票一顿）
 */
export function mealAllowance(ticket: { meals12h: number; meals24h: number } | null, segments: number): number {
  if (!ticket) return 0;
  return segments >= 2 ? ticket.meals24h : ticket.meals12h;
}

/**
 * 含餐自助（店主 2026-12-10，docs/PENDING_DECISIONS.md ZS1–ZS5）：票含的早餐、午餐、夜宵吃几顿都含；
 * 只有这几段吃一顿记一顿——票种含它的每张票含一顿（写死晚餐，不看餐段的「单独卖」，ZS5）
 */
export const ONCE_PER_TICKET: readonly MealPeriodKey[] = ['dinner'];
export const oncePerTicket = (p: MealPeriodKey) => ONCE_PER_TICKET.includes(p);

/**
 * 算几张票（含晚餐的票每张含一顿，ZS2）：12 小时票每 12 小时一张（超过 12 小时、按两张收的是两张），别的每 24 小时一张，不满的也算一张。
 * segments 是 12 小时一档的档数（结账定票种的一张是 1 或 2；餐厅入口是这次来访此刻的档数，夜间票成立时 1）
 */
export const ticketsOf = (hours: number | null | undefined, segments: number) => Math.max(1, hours === 12 ? segments : Math.ceil(segments / 2));

/** 票种里跟餐有关的那几样（1205-00）：含的餐限哪几段、这张票吃哪一段收多少 */
export interface TicketMealRule {
  name: string;
  mealPeriods: readonly MealPeriodKey[];
  mealPrices: Partial<Record<MealPeriodKey, number>>;
}

/** 这次来访此刻能含多少（餐厅入口不参与按实际定票种的客人）：allowance 含几餐（只看是不是 0）、tickets 算几张票（ticketsOf）、onceUsed 已经含了几顿晚餐 */
export interface MealQuota {
  allowance: number;
  tickets: number;
  onceUsed: number;
}

/** 这一餐含不含（入口那一句照它写）：covers 票含这一段；cap 这次能含几顿（晚餐；早餐、午餐、夜宵为 null = 不限）；capUsed 已经含了几顿 */
export interface MealCover {
  covers: boolean;
  cap: number | null;
  capUsed: number;
}

/** 票含不含这一段：含几餐不是 0，「含哪几餐」勾了它或都没勾 */
export const ticketCovers = (ticket: Pick<TicketMealRule, 'mealPeriods'> | null, allowance: number, key: MealPeriodKey) =>
  !!ticket && allowance > 0 && (ticket.mealPeriods.length === 0 || ticket.mealPeriods.includes(key));

export function mealCover(key: MealPeriodKey, ticket: Pick<TicketMealRule, 'mealPeriods'> | null, q: MealQuota): MealCover {
  const covers = ticketCovers(ticket, q.allowance, key);
  if (!oncePerTicket(key)) return { covers, cap: null, capUsed: 0 };
  // 含几餐只看是不是 0（ZS4）：晚餐能含几顿就是几张票，不拿这一档的含几餐去截（Antigravity #391 第 1 轮 P1：含 1 餐的 24 小时票过了 24 小时，第二张的晚餐被截成照价）
  return { covers, cap: covers ? q.tickets : 0, capUsed: q.onceUsed };
}

/**
 * 这一餐怎么收：含餐（记 price、折成 0）、照价（price）、随门票结（1206-07：记 price、折成 0，结账时按实际定票种，票里没含的另收「随票餐费」）。
 * 1206-07 起入口不再拦：以前「不单独卖、票又不含」不能吃的，照这一段的价收
 */
export type MealCharge = { kind: 'included' | 'paid' | 'ticket'; price: number };

/**
 * 不参与按实际定票种的客人，入口登记这一餐怎么收（1205-00，店主 2026-12-05 新规则；服务端登记、预览与测试共用）：
 *   · 票含这一段（没限餐段的哪一段都算）→ 含餐，记这一段的原价、自动折成 0。2026-12-10 含餐自助：早餐、午餐、夜宵吃几顿都含（ZS1），
 *     晚餐这次来访已经含了的顿数少于此刻的票数才含（每张票一顿，ZS2）；
 *   · 不然照价：票种单写了这一段的价照它（含餐门票晚餐 299、非餐门票晚餐 399），没写的照这一段的价
 *     （1206-07 起这一段不单独卖的也照这一段的价收，不再拦）
 */
export function mealCharge(period: MealPeriod, ticket: TicketMealRule | null, q: MealQuota): MealCharge {
  const c = mealCover(period.key, ticket, q);
  if (c.covers && (c.cap === null || c.capUsed < c.cap)) return { kind: 'included', price: period.price };
  const own = ticket?.mealPrices[period.key];
  if (own !== undefined && own > 0) return { kind: 'paid', price: own };
  return { kind: 'paid', price: period.price };
}

/** 改票种以后提醒的：在入口照价收过、现在的票却含的那几餐——几餐、实收多少（分） */
export interface PaidMealsCovered {
  count: number;
  amountCents: number;
}

/** 收银台改完票种提示里的一句：照价收过的餐费改票不退，要退自己去退那一行 */
export const paidMealsText = (m: PaidMealsCovered) => `这位照价收过 ${m.count} 餐（共 ${formatYuan(m.amountCents)}），改成含餐的票以后不会自动退；要退，在账单上选中那一行餐费退项（按 Del）`;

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
  /** 这一档票种含几餐（2026-12-10 起只看是不是 0）、这次来访已经含了几餐（含餐的，四段一起数） */
  allowance: number;
  used: number;
  /**
   * 含餐自助（2026-12-10，ZS1、ZS2）：此刻这一餐票里含不含；cap 这次能含几顿（晚餐每张票一顿；早餐、午餐、夜宵为 null = 吃几顿都含）、
   * capUsed 已经含了几顿。不在供餐时间的 covers 为 false、cap 为 null
   */
  covers: boolean;
  cap: number | null;
  capUsed: number;
  /** 这一餐已经登记过了 */
  entered: boolean;
  /** 登记会怎么收：含餐抵扣（0 元）、裸票照价，或随门票结（1206-07，0 元、结账时按实际定票种）；不在供餐时间为 null。1206-07 起入口不再拦人 */
  kind: 'included' | 'paid' | 'ticket' | null;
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
  /** ticket：随门票结（1206-07） */
  kind: 'included' | 'paid' | 'ticket';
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

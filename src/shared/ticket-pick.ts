// 《1206 需求》第四批（店主 2026-12-06，1206-06 / 07 / 08，RE06–RE08，docs/TICKET_PICK.md）：结账时按实际定票种。
// 前后端共用：服务端结账预览、结账入账、来访详情、看板都经这里的 pickTicket 算（R36：页面与服务端同一个数），页面照服务端给的显示。
//
//   · 按实际就低收（RE06）：入场选的票只当预估；在「参与自动判定」的在用票种里，按实际吃了哪几餐、在店多久、进出时间，
//     取应收最少的那一种。应收 = 这张票的档位价 + 票里没含的餐另收的价（票种上单写了这一餐的价照它，没写的照餐段价）。
//     「不单独卖」的餐段（餐段设置里的 sellAlone = false）先找含这一段的票：吃了早餐的不会因为「非餐门票 + 早餐」更便宜就按非餐门票算；
//     哪种票都不含的照餐段价另收，不再拦人。
//   · 含餐自助（店主 2026-12-10，ZS1–ZS5，docs/TICKET_PICK.md 第 13 节）：票含的早餐、午餐、夜宵吃几顿都含（「含几餐」只看是不是 0）；
//     晚餐吃一顿记一顿，票种含晚餐的每张票含一顿（12 小时票按两张收的含两顿），多吃的照价另收。
//   · 满 24 小时另起一张（RE08）：每 24 小时一张（过了宽限才起下一张），每张按那 24 小时里吃的餐各自定票种，
//     最后一张不满 24 小时的从 12 小时档起算。
//   · 夜间票（1206-06）：入场、离场都在同一个时段里（离场不晚于时段结束 + 宽限）才成立，一口价（12 小时档的价）；
//     过了时段还没走的不算夜间票。取代 1205-00 的「第一段到时段结束、之后每 12 小时一段」。
//   · 团队套餐、线上团购挂了门票的（floor）：只补不退——只在档位价不比原票便宜的票种里取。
//   · 不自动判定的（auto = false：入场选了免票、自定义的这类不参与的票种，或升级前就按老规矩在入口收过餐的）：
//     只按入场选的票种算；meals 只放随门票结的那几餐（在入口已经收过的不放），照这张票含不含算另收。
//   · 另收的餐（mealAmount）结账时另记一行「随票餐费」（餐饮），不并进门票那一行：服务费、门票打折、团购抵票照旧只按门票（ticketAmount）。
//   · 12 / 24 小时拆成两种票（店主 2026-12-07，docs/TICKET_PICK.md 第 12 节）：24 小时票哪一张都能用（不满 12 小时也是这个价）；
//     12 小时票只用在 12 小时以内的那一张——超过 12 小时换成能取的 24 小时票里应收最少的，一种都没有（不自动判定、没有 24 小时的票）
//     才按两张 12 小时收（ticketTiers 存的 24 小时档）。只补不退时 12 小时票的底价照它的 12 小时价比。

import { MEAL_PERIOD_LABELS, oncePerTicket, ticketsOf, type MealPeriodKey } from './dining-meals';
import { effectiveSegments, firstSegmentMs, inTicketWindow, nextTicketJumpAt, ticketSegments, ticketTierLabel, ticketWindowText, type TicketHours, type TicketWindow } from './checkout';

const DAY_MS = 24 * 3_600_000;

/** 参与比较的一种票（入场选的那张用留存的票价，别的用现价） */
export interface PickTicketType {
  id: number;
  name: string;
  /** 12 / 24 小时票（2026-12-07）；null / 不带 = 两档的（升级前的票种、时段票） */
  hours?: TicketHours | null;
  price12h: number;
  price24h: number;
  meals12h: number;
  meals24h: number;
  /** 含的餐限哪几段；空 = 哪一段都算 */
  mealPeriods: readonly MealPeriodKey[];
  /** 这张票吃这一餐另收多少（分）；没写的照餐段价 */
  mealPrices: Partial<Record<MealPeriodKey, number>>;
  /** 时段票（夜间票）的时段；不是时段票为 null */
  window: TicketWindow | null;
  sortOrder: number;
}

/** 在餐厅入口登记过的一餐（结账时随门票定的那几餐） */
export interface PickMeal {
  period: MealPeriodKey;
  at: string | Date;
}

/** 餐段的价（分）与能不能单买（餐饮 → 餐段） */
export type PickPeriods = Partial<Record<MealPeriodKey, { price: number; sellAlone: boolean }>>;

export interface PickInput {
  checkedInAt: string | Date;
  /** 算到哪一刻（结账、离场或此刻） */
  end: Date;
  /** 跳档宽限 + 会员浴票延迟（分钟） */
  graceMinutes: number;
  /** 一键降档（0、-1、-2……） */
  segmentsDelta: number;
  /** 入场选的票种（留存的票价） */
  booked: PickTicketType;
  /** 参与自动判定的在用票种（现价）；入场选的那张不在里面也照样参与 */
  candidates: readonly PickTicketType[];
  /** 这位客人按实际定票种；false 只按入场选的票种算 */
  auto: boolean;
  /** 团队套餐、线上团购挂了门票：只补不退 */
  floor: boolean;
  /** 随门票结的那几餐（在餐厅入口登记、还没收钱的） */
  meals: readonly PickMeal[];
  periods: PickPeriods;
}

/** 一餐在这张票上怎么算：含在票里（price 0），还是另收（price 另收的价）；notCovered = 这一段不单独卖、这张票又不含这一段，照餐段价另收 */
export interface PickMealLine {
  period: MealPeriodKey;
  included: boolean;
  price: number;
  notCovered: boolean;
}

/** 一张票（每 24 小时一张；夜间票只一张） */
export interface PickCard {
  typeId: number;
  name: string;
  /** 这张票是 12 / 24 小时票（2026-12-07）；两档的为 null，升级前记的结账明细没有这一项 */
  hours?: TicketHours | null;
  /** 1 = 12 小时档、2 = 24 小时档；夜间票记 1。12 小时票记 2 的是超过 12 小时又没有 24 小时的票可换、按两张收 */
  segments: 1 | 2;
  night: boolean;
  /** 档位价（分） */
  base: number;
  meals: PickMealLine[];
  /** 档位价 + 另收的餐 */
  amount: number;
}

export interface PickedTicket {
  /** 第一张票的票种（入账、日结按它归类） */
  typeId: number;
  /** 一种票写它的名字，几张票种不同的写「A + B」 */
  name: string;
  /** 降档以后的档数（12 小时一档；夜间票 1） */
  segments: number;
  rawSegments: number;
  segmentsDelta: number;
  tierLabel: string;
  /** 应收合计（分）= ticketAmount + mealAmount */
  amount: number;
  /** 门票（所有票的档位价） */
  ticketAmount: number;
  /** 随票餐费（票里没含、另收的餐） */
  mealAmount: number;
  stayMinutes: number;
  /** 下一次按时长变价的时刻（之后再吃餐也会变） */
  nextJumpAt: string;
  /** 到那时的合计、门票 */
  nextAmount: number;
  nextTicketAmount: number;
  cards: PickCard[];
  /** 给收银台看的一句：现在按哪种票算、为什么 */
  reason: string;
  auto: boolean;
}

/** 页面看的定票（结账核对、来访详情里门票的 pick）：每张票、为什么、随票餐费 */
export interface TicketPickView {
  cards: PickCard[];
  reason: string;
  auto: boolean;
  /** 随票餐费（分）：结账时另记一行「随票餐费」（餐饮），不在门票的 amount 里 */
  mealAmount: number;
  /** 再降一档以后的合计（门票 + 随票餐费，分）；只按一档算的为 null */
  downgradeTotal: number | null;
}

/** 随票餐费那一行的名字：「随票餐费 · 午餐、晚餐」 */
export const mealExtraName = (cards: readonly PickCard[]) =>
  `随票餐费 · ${[...new Set(cards.flatMap((c) => c.meals.filter((m) => !m.included && m.price > 0).map((m) => MEAL_PERIOD_LABELS[m.period])))].join('、')}`.slice(0, 48);

/** 页面、小票上「随票餐费」那一行：没有另收的为 null（门票的 amount 里不含它） */
export const mealExtraLine = (t: { pick?: TicketPickView } | null | undefined): { name: string; amount: number } | null =>
  t?.pick && t.pick.mealAmount > 0 ? { name: mealExtraName(t.pick.cards), amount: t.pick.mealAmount } : null;

/** 随票餐费（分）：合计里要加上的 */
export const mealExtraOf = (t: { pick?: TicketPickView } | null | undefined) => t?.pick?.mealAmount ?? 0;

/** 现在按哪种票算：按实际定出来的几张票的名字（「含餐门票 + 非餐门票」），没有定票明细的照入场选的 */
export const pickedTicketName = (t: { name: string; pick?: TicketPickView }) => (t.pick?.cards.length ? [...new Set(t.pick.cards.map((c) => c.name))].join(' + ') : t.name);

/** 账单门票行下面那一句「为什么」：参与自动判定、或者一张以上、或者另收了餐才写（照入场选的票算的不写，与升级前一样） */
export const pickNote = (t: { pick?: TicketPickView } | null | undefined): string | null => (t?.pick && (t.pick.auto || t.pick.cards.length > 1 || t.pick.mealAmount > 0) ? t.pick.reason : null);

const covers = (t: PickTicketType, p: MealPeriodKey) => t.mealPeriods.length === 0 || t.mealPeriods.includes(p);
const ownPrice = (t: Pick<PickTicketType, 'mealPrices'>, p: MealPeriodKey) => {
  const own = t.mealPrices[p];
  return own !== undefined && own > 0 ? own : null;
};

/** 这一餐在这张票上另收多少：票种单写了的照它，没写的照餐段价 */
export function mealExtra(t: Pick<PickTicketType, 'mealPrices'>, p: MealPeriodKey, periods: PickPeriods): number {
  return ownPrice(t, p) ?? periods[p]?.price ?? 0;
}

/** 档位价：夜间票一口价（12 小时档的价），别的 24 小时档或 12 小时档 */
const baseOf = (t: PickTicketType, segments: 1 | 2, night: boolean) => (night || segments === 1 ? t.price12h : t.price24h);

interface Scored {
  t: PickTicketType;
  card: PickCard;
  /** 含了几餐 */
  included: number;
  /** 不单独卖、这张票又不含那一段的几餐 */
  notCovered: number;
}

/**
 * 一种票算一张：这一档含几餐（24 小时档按 meals24h）不是 0 的，只含它限的那几段。
 * 含餐自助（2026-12-10，ZS1、ZS2）：含的早餐、午餐、夜宵吃几顿都含；含的晚餐每张票一顿（12 小时票按两张收的两顿，不超过含几餐），
 * 含哪几顿由另收价高的先含（就低收），同价先吃的先含。
 * 不单独卖的餐段、这张票不含（不在它限的餐段里，或这一档一餐都不含）又没单写价的，记 notCovered，挑票时先避开
 */
export function cardOf(t: PickTicketType, segments: 1 | 2, night: boolean, meals: readonly PickMeal[], periods: PickPeriods): Scored {
  const allowance = Math.max(0, segments === 2 && !night ? t.meals24h : t.meals12h);
  const once = Math.min(allowance, ticketsOf(night ? null : t.hours, night ? 1 : segments));
  const rows = meals.map((m, i) => ({ period: m.period, i, extra: mealExtra(t, m.period, periods), covered: allowance > 0 && covers(t, m.period) }));
  const take = new Set([
    ...rows.filter((r) => r.covered && !oncePerTicket(r.period)).map((r) => r.i),
    ...rows
      .filter((r) => r.covered && oncePerTicket(r.period))
      .sort((a, b) => b.extra - a.extra || a.i - b.i)
      .slice(0, once)
      .map((r) => r.i),
  ]);
  const lines = rows.map((r) => {
    const included = take.has(r.i);
    return { period: r.period, included, price: included ? 0 : r.extra, notCovered: !r.covered && ownPrice(t, r.period) === null && periods[r.period]?.sellAlone === false };
  });
  const base = baseOf(t, segments, night);
  return {
    t,
    card: { typeId: t.id, name: t.name, hours: t.hours ?? null, segments, night, base, meals: lines, amount: base + lines.reduce((n, l) => n + l.price, 0) },
    included: take.size,
    notCovered: lines.filter((l) => l.notCovered).length,
  };
}

type Score = Pick<Scored, 'notCovered' | 'included'> & { amount: number };
/** 比两种算法谁更合适：不含「不单独卖」那几段的少的先，再应收少的、含的餐多的 */
const better = (a: Score, b: Score) => a.notCovered - b.notCovered || a.amount - b.amount || b.included - a.included;

/** 几种票里取最合适的；都一样时取入场选的、再按票种的排序与编号 */
function cheapest(pool: readonly PickTicketType[], segments: 1 | 2, night: boolean, meals: readonly PickMeal[], input: PickInput): Scored {
  const scored = pool.map((t) => cardOf(t, segments, night, meals, input.periods));
  scored.sort(
    (a, b) =>
      better({ ...a, amount: a.card.amount }, { ...b, amount: b.card.amount }) ||
      Number(b.t.id === input.booked.id) - Number(a.t.id === input.booked.id) ||
      a.t.sortOrder - b.t.sortOrder ||
      a.t.id - b.t.id,
  );
  return scored[0]!;
}

/** 这一张（按 12 / 24 小时档）能不能用这种票：12 小时票只用在 12 小时档（2026-12-07） */
const fits = (t: PickTicketType, segments: 1 | 2) => t.hours !== 12 || segments === 1;

/** 卡片上的档：「24 小时票」「12 小时票」「12 小时票 × 2」（12 / 24 小时票），两档的照旧「24 小时档」「12 小时档」 */
const cardTier = (c: PickCard) =>
  c.night ? '夜间一口价' : c.hours === 24 ? '24 小时票' : c.hours === 12 ? (c.segments === 2 ? '12 小时票 × 2' : '12 小时票') : c.segments === 2 ? '24 小时档' : '12 小时档';

/** 几张票的档：一样的并成「24 小时票 × 3」，不一样的用「 + 」连 */
function tiersOf(cards: readonly PickCard[]): string {
  const labels = cards.map(cardTier);
  return labels.every((l) => l === labels[0]) && labels.length > 1 ? `${labels[0]} × ${labels.length}` : labels.join(' + ');
}

/** 夜间票成立：入场在时段里，离场不晚于这一次时段结束 + 宽限 */
export function nightHolds(w: TicketWindow, checkedInAt: string | Date, end: Date, graceMinutes: number): boolean {
  const inAt = new Date(checkedInAt);
  if (!inTicketWindow(w, inAt)) return false;
  return end.getTime() - inAt.getTime() <= firstSegmentMs(inAt, w) + graceMinutes * 60_000;
}

/** 算一次（不算下一次变价） */
function compute(input: PickInput) {
  const inAt = new Date(input.checkedInAt);
  const stayMs = Math.max(0, input.end.getTime() - inAt.getTime());
  const rawSegments = ticketSegments(stayMs, input.graceMinutes);
  const segments = effectiveSegments(rawSegments, input.segmentsDelta);
  const meals = [...input.meals].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const pool = input.auto ? [input.booked, ...input.candidates.filter((t) => t.id !== input.booked.id)] : [input.booked];
  const holds = (t: PickTicketType) => !!t.window && nightHolds(t.window, inAt, input.end, input.graceMinutes);
  const bookedNight = holds(input.booked);
  // 只补不退：档位价不比原票便宜的才能取（原票自己总能取）；原票是 12 小时票的，照它一张的价比（24 小时档是两张的价，不拿来比）
  const floorOf = (segs: 1 | 2) => (input.booked.hours === 12 && !bookedNight ? input.booked.price12h : baseOf(input.booked, segs, bookedNight));
  const allowed = (t: PickTicketType, segs: 1 | 2, night: boolean) => !input.floor || t.id === input.booked.id || baseOf(t, segs, night) >= floorOf(segs);

  // 按 12 / 24 小时档：时段票不参与（入场选了时段票又过了时段的、不自动判定的，照这张票的 12 / 24 小时档算）
  const days = pool.filter((t) => !t.window);
  const dayPool = days.length ? days : [input.booked];
  const count = Math.ceil(segments / 2);
  const day: Scored[] = [];
  let floored = false;
  for (let i = 0; i < count; i++) {
    const segs: 1 | 2 = i < count - 1 || segments % 2 === 0 ? 2 : 1;
    // 第 i 张收 [入场 + 24 小时 × i, 入场 + 24 小时 × (i + 1)) 里吃的餐；第一张也收更早的，最后一张收之后所有的
    const from = inAt.getTime() + DAY_MS * i;
    const to = from + DAY_MS;
    const own = meals.filter((m) => {
      const t = new Date(m.at).getTime();
      return (i === 0 || t >= from) && (i === count - 1 || t < to);
    });
    const ok = dayPool.filter((t) => allowed(t, segs, false));
    if (ok.length < dayPool.length) floored = true;
    // 12 小时票只用在 12 小时档；能用的一种都没有时（不自动判定、没有 24 小时的票）才按两张 12 小时收
    const fit = ok.filter((t) => fits(t, segs));
    day.push(cheapest(fit.length ? fit : ok.length ? ok : [input.booked], segs, false, own, input));
  }
  const dayTotal: Score = {
    amount: day.reduce((n, c) => n + c.card.amount, 0),
    included: day.reduce((n, c) => n + c.included, 0),
    notCovered: day.reduce((n, c) => n + c.notCovered, 0),
  };

  // 夜间票：成立的才比，只一张
  const nights = pool.filter((t) => holds(t) && allowed(t, 1, true));
  const night = nights.length ? cheapest(nights, 1, true, meals, input) : null;
  // 与按档算的一样合适时取入场选的那种（入场选的不是夜间票就按档算）
  const cmp = night ? better({ ...night, amount: night.card.amount }, dayTotal) : 1;
  const useNight = !!night && (cmp < 0 || (cmp === 0 && night.t.id === input.booked.id));
  const cards = night && useNight ? [night.card] : day.map((c) => c.card);
  return {
    rawSegments,
    segments: useNight ? 1 : segments,
    cards,
    amount: cards.reduce((n, c) => n + c.amount, 0),
    ticketAmount: cards.reduce((n, c) => n + c.base, 0),
    stayMs,
    meals,
    bookedNightBroken: !!input.booked.window && !bookedNight,
    floored,
    useNight,
  };
}

/** 结账时按实际定票种（见文件开头）；返回金额、每张票、给收银台看的一句 */
export function pickTicket(input: PickInput): PickedTicket {
  const r = compute(input);
  const inAt = new Date(input.checkedInAt);
  const first = r.cards[0]!;
  const sameType = r.cards.every((c) => c.typeId === first.typeId);
  // 下一次按时长变价：接下来的两个常规分界点，现在按夜间票算的再加上时段结束 + 宽限（过了就不成立）；取第一个价钱真变了的
  const points = [0, 1].map((k) => nextTicketJumpAt(inAt, r.rawSegments + k, input.graceMinutes, null).getTime());
  if (r.useNight) {
    const w = [input.booked, ...input.candidates].find((t) => t.id === first.typeId)?.window;
    if (w) points.push(inAt.getTime() + firstSegmentMs(inAt, w) + input.graceMinutes * 60_000);
  }
  points.sort((a, b) => a - b);
  const after = points.map((at) => ({ at, ...compute({ ...input, end: new Date(at + 1000) }) }));
  const nx = after.find((p) => p.amount !== r.amount) ?? after[0]!;
  const legacy = r.cards.every((c) => !c.hours);
  const tierLabel = r.useNight ? '夜间一口价' : sameType && legacy ? ticketTierLabel(r.segments) : tiersOf(r.cards);
  return {
    typeId: first.typeId,
    name: sameType ? first.name : r.cards.map((c) => c.name).join(' + '),
    segments: r.segments,
    rawSegments: r.rawSegments,
    segmentsDelta: Math.min(0, input.segmentsDelta),
    tierLabel,
    amount: r.amount,
    ticketAmount: r.ticketAmount,
    mealAmount: r.amount - r.ticketAmount,
    stayMinutes: Math.floor(r.stayMs / 60_000),
    nextJumpAt: new Date(nx.at).toISOString(),
    nextAmount: nx.amount,
    nextTicketAmount: nx.ticketAmount,
    cards: r.cards,
    reason: reasonOf(input, r),
    auto: input.auto,
  };
}

const labels = (ps: readonly MealPeriodKey[]) => [...new Set(ps.map((p) => MEAL_PERIOD_LABELS[p]))].join('、');

function reasonOf(input: PickInput, r: ReturnType<typeof compute>): string {
  const w = input.booked.window;
  const broken = r.bookedNightBroken && w ? `过了夜间时段（${ticketWindowText(w)}）还没走，不算夜间票` : '';
  const extraOf = (cards: readonly PickCard[]) => cards.flatMap((c) => c.meals.filter((m) => !m.included).map((m) => m.period));
  // 12 小时票超过 12 小时（2026-12-07）：换成了 24 小时的票，或没有能换的、按两张 12 小时收
  const twice = r.cards.some((c) => c.hours === 12 && c.segments === 2);
  const over12 = !r.useNight && input.booked.hours === 12 && r.cards.some((c) => c.segments === 2);
  if (!input.auto) {
    const extra = extraOf(r.cards);
    const tail = (twice ? '；超过 12 小时，按两张 12 小时算' : '') + (extra.length ? `；另收${labels(extra)}` : '');
    if (r.useNight && w) return `入场、离场都在夜间时段（${ticketWindowText(w)}），按「${input.booked.name}」一口价${tail}`;
    return (broken ? `${broken}，按「${input.booked.name}」的 12 / 24 小时档算` : `按入场选的「${input.booked.name}」算（不参与自动判定）`) + tail;
  }
  const parts: string[] = [];
  if (broken) parts.push(broken);
  if (over12) parts.push(twice ? `超过 12 小时，没有能换的 24 小时票，「${input.booked.name}」按两张 12 小时算` : `超过 12 小时，「${input.booked.name}」是 12 小时票，换成 24 小时的票`);
  const ate = r.meals.length ? `吃了${labels(r.meals.map((m) => m.period))}` : '没吃餐';
  if (r.cards.length > 1) {
    parts.push(`在店超过 24 小时，每 24 小时一张：${r.cards.map((c, i) => `第 ${i + 1} 张「${c.name}」`).join('、')}（各按那一段吃的餐）`);
  } else {
    const c = r.cards[0]!;
    const extra = extraOf([c]);
    const where = c.night ? '入场、离场都在夜间时段，' : '';
    parts.push(`${where}${ate}，按「${c.name}」收最少${extra.length ? `（另收${labels(extra)}）` : ''}`);
  }
  const out = r.cards.flatMap((c) => c.meals.filter((m) => m.notCovered).map((m) => m.period));
  if (out.length) parts.push(`${labels(out)}不单独卖、参与判定的票都不含，照餐段价另收`);
  if (input.floor && r.floored) parts.push('团队套餐、团购的票只补不退');
  return parts.join('；');
}

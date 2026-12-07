// 门票 12 / 24 小时拆成两种票种（店主 2026-12-07，docs/TICKET_PICK.md 第 12 节）：票种只填一个价、一个含几餐（ticketTiers 存两档），
// 结账按实际定票时 12 小时票只用在 12 小时以内的那一张——超过换成 24 小时票里应收最少的，没有能换的才按两张 12 小时收；
// 24 小时票不满 12 小时也是这个价；只补不退时 12 小时票照它一张的价比；往便宜改（isTicketCut）不拿 12 小时票的「两张价」比。秒级，不要数据库。

import { describe, expect, it } from 'vitest';
import { isTicketCut, ticketFace, ticketPriceText, ticketTiers, type TicketHours } from '../src/shared/checkout';
import { ticketQuoteEntries } from '../src/shared/price-quote';
import { pickTicket, type PickInput, type PickPeriods, type PickTicketType } from '../src/shared/ticket-pick';

const sh = (s: string) => new Date(`${s}+08:00`);

const t = (id: number, name: string, hours: TicketHours, price: number, meals: number, over: Partial<PickTicketType> = {}): PickTicketType => ({
  id,
  name,
  hours,
  ...ticketTiers(hours, price, meals),
  mealPeriods: [],
  mealPrices: {},
  window: null,
  sortOrder: id * 10,
  ...over,
});
const N12 = t(1, '12 非餐门票', 12, 49900, 0, { mealPrices: { dinner: 39900 } });
const N24 = t(2, '24 非餐门票', 24, 59900, 0, { mealPrices: { dinner: 39900 } });
const M12 = t(3, '12 含餐门票', 12, 69900, 3, { mealPeriods: ['breakfast', 'lunch', 'supper'], mealPrices: { dinner: 29900 } });
const M24 = t(4, '24 含餐门票', 24, 89900, 3, { mealPeriods: ['breakfast', 'lunch', 'supper'], mealPrices: { dinner: 29900 } });
const ALL = [N12, N24, M12, M24];
const PERIODS: PickPeriods = {
  breakfast: { price: 9900, sellAlone: false },
  lunch: { price: 19900, sellAlone: false },
  dinner: { price: 39900, sellAlone: true },
  supper: { price: 9900, sellAlone: false },
};

const pick = (over: Partial<PickInput> & Pick<PickInput, 'checkedInAt' | 'end'>) =>
  pickTicket({ graceMinutes: 30, segmentsDelta: 0, booked: N12, candidates: ALL, auto: true, floor: false, meals: [], periods: PERIODS, ...over });
const meals = (...xs: [PickInput['meals'][number]['period'], string][]) => xs.map(([period, at]) => ({ period, at: sh(at) }));

const short = { checkedInAt: sh('2026-12-07T10:00:00'), end: sh('2026-12-07T20:00:00') };
const over12 = { checkedInAt: sh('2026-12-07T10:00:00'), end: sh('2026-12-08T01:00:00') };

describe('票种只填一个价：ticketTiers 存两档', () => {
  it('24 小时票两档一样；12 小时票的 24 小时档是两张的价与餐（餐最多 9）', () => {
    expect(ticketTiers(24, 59900, 3)).toEqual({ price12h: 59900, price24h: 59900, meals12h: 3, meals24h: 3 });
    expect(ticketTiers(12, 49900, 0)).toEqual({ price12h: 49900, price24h: 99800, meals12h: 0, meals24h: 0 });
    expect(ticketTiers(12, 69900, 5)).toMatchObject({ meals12h: 5, meals24h: 9 });
    expect(ticketFace({ hours: 12, ...ticketTiers(12, 69900, 3) })).toEqual({ price: 69900, meals: 3 });
    expect(ticketFace({ hours: null, price12h: 49900, price24h: 59900, meals12h: 0, meals24h: 0 })).toBeNull();
  });

  it('选票种那一句价：一种时长只写它；两档的照旧；夜间票两档一样写一口价', () => {
    const win = { windowStart: null, windowEnd: null };
    expect(ticketPriceText({ hours: 12, ...ticketTiers(12, 49900, 0), ...win })).toBe('12 小时 ¥499.00');
    expect(ticketPriceText({ hours: 24, ...ticketTiers(24, 59900, 0), ...win })).toBe('24 小时 ¥599.00');
    expect(ticketPriceText({ hours: null, price12h: 49900, price24h: 59900, ...win })).toBe('12 小时 ¥499.00 · 24 小时 ¥599.00');
    expect(ticketPriceText({ hours: null, price12h: 59900, price24h: 59900, windowStart: 21 * 60, windowEnd: 11 * 60 })).toBe('夜间一口价 ¥599.00');
    expect(ticketPriceText({ hours: 24, price12h: 0, price24h: 0, ...win })).toBe('免票');
  });

  it('前台试算：一种时长的票只列它那一种时长', () => {
    const entries = ticketQuoteEntries([
      { id: 1, name: '12 非餐门票', hours: 12, ...ticketTiers(12, 49900, 0), active: true },
      { id: 2, name: '24 非餐门票', hours: 24, ...ticketTiers(24, 59900, 0), active: true },
      { id: 3, name: '非餐门票', hours: null, price12h: 49900, price24h: 59900, active: true },
    ]);
    expect(entries.map((e) => [e.name, e.priceCents])).toEqual([
      ['12 非餐门票 12 小时', 49900],
      ['24 非餐门票 24 小时', 59900],
      ['非餐门票 12 小时', 49900],
      ['非餐门票 24 小时', 59900],
    ]);
  });
});

describe('结账按实际定票（买单自动推荐票种同比调整）', () => {
  it('12 小时以内：没吃按 12 小时票；24 小时票更省时也能取（不满 12 小时照 24 小时票的价）', () => {
    expect(pick(short)).toMatchObject({ typeId: 1, amount: 49900, tierLabel: '12 小时票' });
    const lunch = pick({ ...short, candidates: [N12, N24, { ...M12, ...ticketTiers(12, 99900, 3) }, M24], meals: meals(['lunch', '2026-12-07T12:00:00']) });
    expect(lunch).toMatchObject({ typeId: 4, name: '24 含餐门票', amount: 89900, tierLabel: '24 小时票' });
  });

  it('超过 12 小时：12 小时票不再用，换成 24 小时票里应收最少的，并写明为什么', () => {
    const none = pick(over12);
    expect(none).toMatchObject({ typeId: 2, name: '24 非餐门票', amount: 59900, segments: 2, tierLabel: '24 小时票' });
    expect(none.reason).toBe('超过 12 小时，「12 非餐门票」是 12 小时票，换成 24 小时的票；没吃餐，按「24 非餐门票」收最少');
    // 吃了早餐、夜宵：24 小时含餐门票含这两餐（不按「24 非餐 + 早餐、夜宵」算：这两段不单独卖）
    const ate = pick({ ...over12, booked: M12, meals: meals(['lunch', '2026-12-07T12:00:00'], ['supper', '2026-12-07T23:40:00']) });
    expect(ate).toMatchObject({ typeId: 4, amount: 89900, mealAmount: 0 });
  });

  it('没有能换的 24 小时票（只勾了 12 小时票）：按两张 12 小时算，写明', () => {
    const r = pick({ ...over12, candidates: [N12, M12] });
    expect(r).toMatchObject({ typeId: 1, amount: 99800, tierLabel: '12 小时票 × 2' });
    expect(r.reason).toBe('超过 12 小时，没有能换的 24 小时票，「12 非餐门票」按两张 12 小时算；没吃餐，按「12 非餐门票」收最少');
  });

  it('不参与判定的 12 小时票超过 12 小时：按两张 12 小时算；24 小时票不满 12 小时照它的价', () => {
    const r = pick({ ...over12, auto: false, candidates: [] });
    expect(r).toMatchObject({ amount: 99800, tierLabel: '12 小时票 × 2' });
    expect(r.reason).toBe('按入场选的「12 非餐门票」算（不参与自动判定）；超过 12 小时，按两张 12 小时算');
    expect(pick({ ...short, booked: N24, auto: false, candidates: [] })).toMatchObject({ amount: 59900, tierLabel: '24 小时票' });
  });

  it('满 24 小时另起一张：前一张 24 小时票，剩下不满 12 小时的那一张可以是 12 小时票', () => {
    const r = pick({ checkedInAt: sh('2026-12-07T10:00:00'), end: sh('2026-12-08T16:00:00'), booked: N24 });
    expect(r.cards.map((c) => [c.name, c.segments, c.base])).toEqual([
      ['24 非餐门票', 2, 59900],
      ['12 非餐门票', 1, 49900],
    ]);
    expect(r).toMatchObject({ amount: 59900 + 49900, tierLabel: '24 小时票 + 12 小时票' });
    // 不参与判定的 24 小时票住两天多：每 24 小时一张，最后不满 12 小时的照旧一张 24 小时票的价
    const days = pick({ checkedInAt: sh('2026-12-07T10:00:00'), end: sh('2026-12-09T12:00:00'), booked: N24, auto: false, candidates: [] });
    expect(days).toMatchObject({ amount: 59900 * 3, tierLabel: '24 小时票 × 3' });
  });

  it('只补不退：团购抵的是 12 小时票、超过 12 小时可以换成更贵的 24 小时票（不按两张 12 小时比）；抵的是 24 小时票、不退成 12 小时票', () => {
    expect(pick({ ...over12, floor: true })).toMatchObject({ typeId: 2, amount: 59900 });
    const held = pick({ ...short, booked: N24, floor: true });
    expect(held).toMatchObject({ typeId: 2, amount: 59900 });
    expect(held.reason).toBe('没吃餐，按「24 非餐门票」收最少；团队套餐、团购的票只补不退');
  });
});

describe('往便宜改（isTicketCut）：12 小时票的 24 小时档是两张的价，不拿来比', () => {
  const T12 = { hours: 12 as const, ...ticketTiers(12, 49900, 0) };
  const T24 = { hours: 24 as const, ...ticketTiers(24, 59900, 0) };
  const OLD = { hours: null, price12h: 49900, price24h: 59900 };

  it('12 小时票换成 24 小时票不算；24 小时票换成 12 小时票算；两档的照旧比两档', () => {
    expect(isTicketCut(T24, T12)).toBe(false);
    expect(isTicketCut(T12, T24)).toBe(true);
    expect(isTicketCut(T12, OLD)).toBe(false);
    expect(isTicketCut(T24, OLD)).toBe(false);
    expect(isTicketCut(OLD, T24)).toBe(true);
    expect(isTicketCut({ hours: null, price12h: 49900, price24h: 55900 }, OLD)).toBe(true);
    expect(isTicketCut({ hours: 24, ...ticketTiers(24, 0, 0) }, null)).toBe(true);
  });
});

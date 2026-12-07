// 1206-06 / 07 / 08（店主 2026-12-06，RE06–RE08）结账时按实际定票种的纯函数 pickTicket：按实际就低收、不单独卖的餐段先找含它的票、
// 满 24 小时另起一张（各按那一段的餐）、夜间票入场离场都在时段里才成立、团队套餐与团购只补不退、不参与判定的照入场选的算。秒级，不要数据库。

import { describe, expect, it } from 'vitest';
import type { TicketWindow } from '../src/shared/checkout';
import { pickTicket, type PickInput, type PickPeriods, type PickTicketType } from '../src/shared/ticket-pick';

const TZ = 'Asia/Shanghai';
const sh = (s: string) => new Date(`${s}+08:00`);
const NIGHT: TicketWindow = { start: 21 * 60, end: 11 * 60, timeZone: TZ };

// 照「按 2026-12-05 新规则设置」的四种票与餐段（ticketRulesPreset.ts）
const t = (id: number, name: string, p12: number, p24: number, over: Partial<PickTicketType> = {}): PickTicketType => ({
  id,
  name,
  price12h: p12,
  price24h: p24,
  meals12h: 0,
  meals24h: 0,
  mealPeriods: [],
  mealPrices: {},
  window: null,
  sortOrder: id * 10,
  ...over,
});
const NO_MEAL = t(1, '非餐门票', 49900, 59900, { mealPrices: { dinner: 39900 } });
const MEAL3 = t(2, '含餐门票（晚餐另付）', 69900, 89900, { meals12h: 3, meals24h: 3, mealPeriods: ['breakfast', 'lunch', 'supper'], mealPrices: { dinner: 29900 } });
const MEAL4 = t(3, '含四餐门票', 99800, 119800, { meals12h: 4, meals24h: 4, sortOrder: 25 });
const NIGHT_T = t(4, '夜间票', 59900, 59900, { meals12h: 2, meals24h: 2, mealPeriods: ['breakfast', 'supper'], window: NIGHT, sortOrder: 35 });
const FREE = t(5, '儿童免票（1 米以下）', 0, 0);
const ALL = [NO_MEAL, MEAL3, MEAL4, NIGHT_T];
const PERIODS: PickPeriods = {
  breakfast: { price: 9900, sellAlone: false },
  lunch: { price: 19900, sellAlone: false },
  dinner: { price: 39900, sellAlone: true },
  supper: { price: 9900, sellAlone: false },
};

const pick = (over: Partial<PickInput> & Pick<PickInput, 'checkedInAt' | 'end'>) =>
  pickTicket({ graceMinutes: 30, segmentsDelta: 0, booked: NO_MEAL, candidates: ALL, auto: true, floor: false, meals: [], periods: PERIODS, ...over });
const meals = (...xs: [PickInput['meals'][number]['period'], string][]) => xs.map(([period, at]) => ({ period, at: sh(at) }));

describe('按实际就低收（1206-07）', () => {
  const day = { checkedInAt: sh('2026-12-06T10:00:00'), end: sh('2026-12-06T20:30:00') };

  it('没吃 → 非餐门票；吃了早 / 午 / 夜宵 → 含餐门票（不按「非餐 + 早餐」算）；只吃晚餐 → 非餐 + 晚餐 399', () => {
    const none = pick(day);
    expect(none).toMatchObject({ typeId: 1, name: '非餐门票', amount: 49900, segments: 1, tierLabel: '12 小时档' });
    expect(none.reason).toBe('没吃餐，按「非餐门票」收最少');

    const lunch = pick({ ...day, meals: meals(['lunch', '2026-12-06T12:00:00']) });
    expect(lunch).toMatchObject({ typeId: 2, amount: 69900 });
    expect(lunch.cards[0]!.meals).toEqual([{ period: 'lunch', included: true, price: 0, notCovered: false }]);

    const dinner = pick({ ...day, meals: meals(['dinner', '2026-12-06T18:00:00']) });
    expect(dinner).toMatchObject({ typeId: 1, amount: 49900 + 39900, ticketAmount: 49900, mealAmount: 39900 });
    expect(dinner.reason).toBe('吃了晚餐，按「非餐门票」收最少（另收晚餐）');
  });

  it('吃了早 / 午 / 夜宵再加晚餐 → 含四餐门票或「含餐 + 晚餐 299」里便宜的，同价取含餐多的', () => {
    // 12 小时档：含餐 699 + 299 = 998 = 含四餐 998 → 同价取含餐多的（含四餐含 2 餐）
    const two = pick({ ...day, meals: meals(['lunch', '2026-12-06T12:00:00'], ['dinner', '2026-12-06T18:00:00']) });
    expect(two).toMatchObject({ typeId: 3, name: '含四餐门票', amount: 99800 });
    // 把含四餐调贵：含餐 + 晚餐 299 便宜
    const dear = pick({ ...day, candidates: [NO_MEAL, MEAL3, { ...MEAL4, price12h: 120000 }], meals: meals(['lunch', '2026-12-06T12:00:00'], ['dinner', '2026-12-06T18:00:00']) });
    expect(dear).toMatchObject({ typeId: 2, amount: 69900 + 29900 });
    expect(dear.reason).toBe('吃了午餐、晚餐，按「含餐门票（晚餐另付）」收最少（另收晚餐）');
  });

  it('含的餐吃满了：多的那一餐照餐段价另收，不拦、不当成「不含」', () => {
    // 一天 5 餐（24 小时档）：含四餐含 4 餐、多的早餐 99；含餐 899 + 晚餐 299 + 多的早餐 99 同价 → 取含餐多的
    const five = pick({
      checkedInAt: sh('2026-12-06T07:00:00'),
      end: sh('2026-12-07T06:00:00'),
      meals: meals(['breakfast', '2026-12-06T08:00:00'], ['lunch', '2026-12-06T12:00:00'], ['dinner', '2026-12-06T18:00:00'], ['supper', '2026-12-06T23:40:00'], ['supper', '2026-12-07T01:00:00']),
    });
    expect(five).toMatchObject({ typeId: 3, segments: 2, amount: 119800 + 9900 });
    expect(five.cards[0]!.meals.filter((m) => !m.included)).toEqual([{ period: 'supper', included: false, price: 9900, notCovered: false }]);
  });

  it('参与判定的票都不含这一段（不单独卖）：照餐段价另收并写明，不拦', () => {
    const r = pick({ ...day, candidates: [NO_MEAL], meals: meals(['breakfast', '2026-12-06T10:10:00']) });
    expect(r).toMatchObject({ typeId: 1, amount: 49900 + 9900 });
    expect(r.reason).toContain('早餐不单独卖、参与判定的票都不含，照餐段价另收');
  });
});

describe('夜间票（1206-06）：入场、离场都在时段里才成立', () => {
  const inAt = sh('2026-12-06T22:00:00');

  it('时段内进出：吃了夜宵、早餐 → 夜间票一口价 599；没吃 → 非餐门票 499 更便宜', () => {
    const ate = pick({ checkedInAt: inAt, end: sh('2026-12-07T10:00:00'), meals: meals(['supper', '2026-12-06T23:40:00'], ['breakfast', '2026-12-07T08:00:00']) });
    expect(ate).toMatchObject({ typeId: 4, name: '夜间票', amount: 59900, segments: 1, tierLabel: '夜间一口价' });
    expect(ate.reason).toBe('入场、离场都在夜间时段，吃了夜宵、早餐，按「夜间票」收最少');
    // 下一次变价：11:00 + 宽限 30 分，过了就不算夜间票（在店 13.5 小时 → 24 小时档，含餐 899）
    expect(ate.nextJumpAt).toBe(sh('2026-12-07T11:30:00').toISOString());
    expect(ate).toMatchObject({ nextAmount: 89900, nextTicketAmount: 89900 });
    expect(pick({ checkedInAt: inAt, end: sh('2026-12-07T09:00:00') })).toMatchObject({ typeId: 1, amount: 49900 });
  });

  it('过了时段还没走：不算夜间票，按别的票种的 12 / 24 小时档定（取代「第一段到时段结束」）', () => {
    const late = pick({ checkedInAt: inAt, end: sh('2026-12-07T11:31:00'), booked: NIGHT_T, meals: meals(['supper', '2026-12-06T23:40:00'], ['breakfast', '2026-12-07T08:00:00']) });
    expect(late).toMatchObject({ typeId: 2, amount: 89900, segments: 2 });
    expect(late.reason).toBe('过了夜间时段（21:00–次日 11:00）还没走，不算夜间票；吃了夜宵、早餐，按「含餐门票（晚餐另付）」收最少');
    // 白天入场选不了时段票，也就不比它
    expect(pick({ checkedInAt: sh('2026-12-06T15:00:00'), end: sh('2026-12-06T16:00:00'), meals: meals(['supper', '2026-12-06T15:30:00']) }).typeId).toBe(2);
  });

  it('不参与判定（入场选了夜间票、餐在入口收过）：时段内一口价，过了照这张票的 12 / 24 小时档', () => {
    const fixed = (end: string) => pick({ checkedInAt: inAt, end: sh(end), booked: NIGHT_T, auto: false });
    expect(fixed('2026-12-07T11:20:00')).toMatchObject({ typeId: 4, amount: 59900, tierLabel: '夜间一口价' });
    expect(fixed('2026-12-07T11:20:00').reason).toBe('入场、离场都在夜间时段（21:00–次日 11:00），按「夜间票」一口价');
    expect(fixed('2026-12-07T11:31:00')).toMatchObject({ typeId: 4, amount: 59900, segments: 2, tierLabel: '24 小时档' });
    expect(fixed('2026-12-07T11:31:00').reason).toBe('过了夜间时段（21:00–次日 11:00）还没走，不算夜间票，按「夜间票」的 12 / 24 小时档算');
    expect(fixed('2026-12-08T00:00:00')).toMatchObject({ amount: 59900 + 59900, segments: 3 });
  });
});

describe('满 24 小时另起一张（1206-08）', () => {
  const inAt = sh('2026-12-06T10:00:00');
  const eaten = meals(['lunch', '2026-12-06T12:00:00'], ['dinner', '2026-12-06T18:00:00'], ['supper', '2026-12-06T23:40:00'], ['breakfast', '2026-12-07T08:00:00'], ['lunch', '2026-12-07T12:30:00']);

  it('前 24 小时按这一段的餐定一张 24 小时票，之后另起一张从 12 小时档算、按之后的餐定', () => {
    const r = pick({ checkedInAt: inAt, end: sh('2026-12-07T14:00:00'), meals: eaten });
    expect(r.cards.map((c) => [c.name, c.segments, c.amount])).toEqual([
      ['含四餐门票', 2, 119800],
      ['含餐门票（晚餐另付）', 1, 69900],
    ]);
    expect(r).toMatchObject({ typeId: 3, name: '含四餐门票 + 含餐门票（晚餐另付）', segments: 3, amount: 119800 + 69900, tierLabel: '24 小时档 + 12 小时档' });
    expect(r.reason).toBe('在店超过 24 小时，每 24 小时一张：第 1 张「含四餐门票」、第 2 张「含餐门票（晚餐另付）」（各按那一段吃的餐）');
  });

  it('宽限以内不起第二张：24 小时 30 分以内的餐都算进第一张', () => {
    const r = pick({ checkedInAt: inAt, end: sh('2026-12-07T10:30:00'), meals: eaten.slice(0, 4).concat(meals(['breakfast', '2026-12-07T10:10:00'])) });
    expect(r.cards).toHaveLength(1);
    expect(r).toMatchObject({ segments: 2, typeId: 3, amount: 119800 + 9900, nextJumpAt: sh('2026-12-07T10:30:00').toISOString() });
  });

  it('一键降档照旧作用在定出来的票上：降一档只剩一张 24 小时票、餐都算进去', () => {
    const r = pick({ checkedInAt: inAt, end: sh('2026-12-07T14:00:00'), meals: eaten, segmentsDelta: -1 });
    expect(r).toMatchObject({ segments: 2, rawSegments: 3, segmentsDelta: -1 });
    expect(r.cards).toHaveLength(1);
    // 5 餐一张：含四餐含价高的 4 餐（晚餐、两顿午餐、夜宵），多的早餐 99 → 1297；含餐含两顿午餐、夜宵，晚餐 299 + 早餐 99 → 1297 → 同价取含餐多的
    expect(r).toMatchObject({ typeId: 3, amount: 119800 + 9900 });
  });
});

describe('团队套餐、团购只补不退；不参与判定的照入场选的算', () => {
  const day = { checkedInAt: sh('2026-12-06T10:00:00'), end: sh('2026-12-06T16:00:00') };

  it('团购核销了含餐门票、实际没吃：不退成非餐门票；吃了晚餐按实际补差', () => {
    const none = pick({ ...day, booked: MEAL3, floor: true });
    expect(none).toMatchObject({ typeId: 2, amount: 69900 });
    expect(none.reason).toBe('没吃餐，按「含餐门票（晚餐另付）」收最少；团队套餐、团购的票只补不退');
    const more = pick({ ...day, booked: MEAL3, floor: true, meals: meals(['lunch', '2026-12-06T12:00:00'], ['dinner', '2026-12-06T13:00:00']) });
    expect(more).toMatchObject({ typeId: 3, amount: 99800 });
    // 不是团队、团购：照实际就低
    expect(pick({ ...day, booked: MEAL3 })).toMatchObject({ typeId: 1, amount: 49900 });
  });

  it('入场选了免票（不参与判定）：照免票算；随门票结的餐照餐段价另收，记成随票餐费', () => {
    expect(pick({ ...day, booked: FREE, auto: false })).toMatchObject({ typeId: 5, amount: 0, auto: false });
    const r = pick({ ...day, booked: FREE, auto: false, meals: meals(['lunch', '2026-12-06T12:00:00']) });
    expect(r).toMatchObject({ typeId: 5, amount: 19900, ticketAmount: 0, mealAmount: 19900 });
    expect(r.reason).toBe('按入场选的「儿童免票（1 米以下）」算（不参与自动判定）；另收午餐');
  });

  it('同价取入场选的：没吃、夜间进出 13 小时，非餐 24 小时档 599 = 夜间票 599 → 入场选了哪个算哪个', () => {
    const inAt = sh('2026-12-06T21:30:00');
    const end = sh('2026-12-07T10:45:00');
    expect(pick({ checkedInAt: inAt, end, booked: NIGHT_T }).typeId).toBe(4);
    expect(pick({ checkedInAt: inAt, end, booked: NO_MEAL }).typeId).toBe(1);
  });
});

// 1205-00 门票与餐票新规则（店主 2026-12-05）的纯函数：时段票（夜间票）的分段与价钱、不是时段票的照原来一样；
// 餐厅入口这一餐怎么收（含哪几段、吃满了、票种单定的价、不单独计费的不能吃）；「按 2026-12-05 新规则设置」要改哪几样。秒级，不要数据库。

import { describe, expect, it } from 'vitest';
import { firstSegmentMs, inTicketWindow, nextTicketJumpAt, priceTicket, TICKET_SEGMENT_MS, ticketSegments, ticketWindowText, type TicketType, type TicketWindow } from '../src/shared/checkout';
import { DEFAULT_MEAL_PERIODS, mealCharge, type MealPeriod } from '../src/shared/dining-meals';
import { GRACE_1205, rulesPresetPlan, SERVICE_FEE_1205, TICKETS_1205 } from '../src/client/features/admin/ticketRulesPreset';

const TZ = 'Asia/Shanghai';
const NIGHT: TicketWindow = { start: 21 * 60, end: 11 * 60, timeZone: TZ };
const sh = (s: string) => new Date(`${s}+08:00`);
const prices = { price12h: 59900, price24h: 79900 };

describe('时段票（夜间票 21:00–次日 11:00）', () => {
  it('在不在时段里、时段写法', () => {
    expect(inTicketWindow(NIGHT, sh('2026-12-05T21:00:00'))).toBe(true);
    expect(inTicketWindow(NIGHT, sh('2026-12-06T10:59:00'))).toBe(true);
    expect(inTicketWindow(NIGHT, sh('2026-12-06T11:00:00'))).toBe(false);
    expect(inTicketWindow(NIGHT, sh('2026-12-05T15:00:00'))).toBe(false);
    expect(inTicketWindow({ start: 8 * 60, end: 20 * 60, timeZone: TZ }, sh('2026-12-05T15:00:00'))).toBe(true);
    expect(ticketWindowText(NIGHT)).toBe('21:00–次日 11:00');
    expect(ticketWindowText({ start: 480, end: 1200 })).toBe('08:00–20:00');
  });

  it('第一段到入场以后第一次到 11:00 为止，之后每 12 小时一段；宽限加在每个分界点上', () => {
    const inAt = sh('2026-12-05T22:00:00');
    expect(firstSegmentMs(inAt, NIGHT)).toBe(13 * 3_600_000);
    expect(firstSegmentMs(sh('2026-12-05T21:00:00'), NIGHT)).toBe(14 * 3_600_000);
    expect(firstSegmentMs(sh('2026-12-06T10:59:30'), NIGHT)).toBe(30_000);
    expect(firstSegmentMs(inAt, null)).toBe(TICKET_SEGMENT_MS);
    const at = (s: string) => priceTicket(prices, inAt, sh(s), 30, 0, NIGHT);
    expect(at('2026-12-06T11:20:00')).toMatchObject({ segments: 1, amount: 59900, nextJumpAt: sh('2026-12-06T11:30:00').toISOString(), nextAmount: 79900 });
    expect(at('2026-12-06T11:30:00')).toMatchObject({ segments: 1, amount: 59900 });
    expect(at('2026-12-06T11:31:00')).toMatchObject({ segments: 2, amount: 79900, nextJumpAt: sh('2026-12-06T23:30:00').toISOString() });
    expect(at('2026-12-06T23:29:00')).toMatchObject({ segments: 2, amount: 79900 });
    expect(at('2026-12-06T23:31:00')).toMatchObject({ segments: 3, amount: 79900 + 59900 });
    // 降档照旧在算出的档数上降
    expect(priceTicket(prices, inAt, sh('2026-12-06T11:31:00'), 30, -1, NIGHT)).toMatchObject({ segments: 1, rawSegments: 2, amount: 59900 });
    // 同一时刻不是时段票：照 12 小时一段（22:00 入场，次日 10:30 就过了第一段 + 宽限）
    expect(priceTicket(prices, inAt, sh('2026-12-06T10:31:00'), 30)).toMatchObject({ segments: 2 });
    expect(priceTicket(prices, inAt, sh('2026-12-06T10:31:00'), 30, 0, NIGHT)).toMatchObject({ segments: 1 });
  });

  it('不是时段票：段数、下一次跳档与原来的公式一样', () => {
    const inAt = sh('2026-12-05T09:17:23');
    for (const grace of [0, 15, 30]) {
      for (let min = 0; min <= 60 * 60; min += 7) {
        const stay = min * 60_000 + 11_000;
        const legacy = Math.max(1, Math.ceil((stay - grace * 60_000) / TICKET_SEGMENT_MS));
        expect(ticketSegments(stay, grace)).toBe(legacy);
        expect(nextTicketJumpAt(inAt, legacy, grace).getTime()).toBe(inAt.getTime() + legacy * TICKET_SEGMENT_MS + grace * 60_000);
      }
    }
  });
});

describe('餐厅入口这一餐怎么收（mealCharge）', () => {
  const period = (key: MealPeriod['key'], over: Partial<MealPeriod> = {}): MealPeriod => ({ ...DEFAULT_MEAL_PERIODS.find((p) => p.key === key)!, ...over });
  const breakfast = period('breakfast', { price: 9900, sellAlone: false });
  const dinner = period('dinner', { price: 39900, sellAlone: true });
  const meal3 = { name: '含餐门票（晚餐另付）', mealPeriods: ['breakfast', 'lunch', 'supper'] as const, mealPrices: { dinner: 29900 } };
  const noMeal = { name: '非餐门票', mealPeriods: [] as const, mealPrices: { dinner: 39900 } };

  it('含的那几段含餐；吃满了、不含的照票种的价，不单独计费的不能吃', () => {
    expect(mealCharge(breakfast, meal3, 3, 0)).toEqual({ kind: 'included', price: 9900 });
    expect(mealCharge(breakfast, meal3, 3, 2)).toEqual({ kind: 'included', price: 9900 });
    const full = mealCharge(breakfast, meal3, 3, 3);
    expect(full.kind).toBe('blocked');
    expect(full.kind === 'blocked' && full.reason).toBe('早餐不单独卖：这位客人的票（含餐门票（晚餐另付））含的 3 餐已经吃满；要吃请先改含餐更多的票种');
    // 晚餐不在含的那几段里：照票种单定的 299（不是餐段的 399）
    expect(mealCharge(dinner, meal3, 3, 0)).toEqual({ kind: 'paid', price: 29900 });
    // 非餐门票：早餐不能吃、晚餐 399
    const no = mealCharge(breakfast, noMeal, 0, 0);
    expect(no.kind === 'blocked' && no.reason).toBe('早餐不单独卖：这位客人的票（非餐门票）不含早餐；要吃请先改含早餐的票种');
    expect(mealCharge(dinner, noMeal, 0, 0)).toEqual({ kind: 'paid', price: 39900 });
    // 含四餐（没限餐段）：晚餐也含
    expect(mealCharge(dinner, { name: '含四餐门票', mealPeriods: [], mealPrices: {} }, 4, 3)).toEqual({ kind: 'included', price: 39900 });
    // 还没选票种
    expect(mealCharge(dinner, null, 0, 0)).toEqual({ kind: 'paid', price: 39900 });
    expect(mealCharge(breakfast, null, 0, 0).kind).toBe('blocked');
  });

  it('以前的做法照旧：没限餐段、没单定价、都能单买——含的用完照餐段价收', () => {
    const legacy = { name: '含餐门票', mealPeriods: [], mealPrices: {} };
    const lunch = DEFAULT_MEAL_PERIODS.find((p) => p.key === 'lunch')!;
    expect(lunch.sellAlone).toBe(true);
    expect(mealCharge(lunch, legacy, 2, 1)).toEqual({ kind: 'included', price: 19900 });
    expect(mealCharge(lunch, legacy, 2, 2)).toEqual({ kind: 'paid', price: 19900 });
    expect(mealCharge(lunch, { ...legacy, name: '不含餐' }, 0, 0)).toEqual({ kind: 'paid', price: 19900 });
  });
});

describe('按 2026-12-05 新规则设置（要改哪几样）', () => {
  const type = (id: number, name: string, p12: number, p24: number, over: Partial<TicketType> = {}): TicketType => ({
    id,
    name,
    price12h: p12,
    price24h: p24,
    note: '',
    active: true,
    isDefault: false,
    sortOrder: id * 10,
    meals12h: 0,
    meals24h: 0,
    mealPeriods: [],
    mealPrices: {},
    windowStart: null,
    windowEnd: null,
    ...over,
  });
  // 迁移 014 / 600 内置的四种
  const seeded = [
    type(1, '不含餐', 49900, 59900, { isDefault: true }),
    type(2, '含餐门票', 69900, 89900, { meals12h: 2, meals24h: 3 }),
    type(3, '全日自助餐', 99900, 119900),
    type(4, '儿童免票（1 米以下）', 0, 0),
  ];
  const state = { types: seeded, mealPeriods: DEFAULT_MEAL_PERIODS, graceMinutes: 15, serviceFeeBp: 0, packages: [] };

  it('内置的票种：改名两种、新增两种、停用全日自助餐、餐段、宽限与服务费 10%', () => {
    const { steps, notes } = rulesPresetPlan(state);
    expect(notes).toEqual([]);
    expect(steps.map((s) => `${s.method} ${s.url}`)).toEqual([
      'put /api/frontdesk/ticket-types/1',
      'put /api/frontdesk/ticket-types/2',
      'post /api/frontdesk/ticket-types',
      'post /api/frontdesk/ticket-types',
      'put /api/frontdesk/ticket-types/3',
      'put /api/admin/dining/rules',
      'put /api/frontdesk/rules',
    ]);
    // 不含餐改名「非餐门票」、保留原编号与「接待默认」
    expect(steps[0]!.body).toMatchObject({ name: '非餐门票', price12h: 49900, price24h: 59900, isDefault: true, meals12h: 0, mealPrices: { dinner: 39900 }, windowStart: null });
    expect(steps[0]!.label).toContain('「不含餐」改名「非餐门票」');
    expect(steps[1]!.body).toMatchObject({
      name: '含餐门票（晚餐另付）',
      meals12h: 3,
      meals24h: 3,
      mealPeriods: ['breakfast', 'lunch', 'supper'],
      mealPrices: { dinner: 29900 },
      isDefault: false,
    });
    expect(steps[2]!.body).toMatchObject({ name: '含四餐门票', price12h: 99800, price24h: 119800, meals12h: 4, mealPeriods: [] });
    expect(steps[3]!.body).toMatchObject({ name: '夜间票', price12h: 59900, price24h: 59900, meals12h: 2, mealPeriods: ['breakfast', 'supper'], windowStart: 1260, windowEnd: 660 });
    expect(steps[3]!.label).toContain('只能 21:00–次日 11:00 入场');
    expect(steps[4]!.body).toMatchObject({ name: '全日自助餐', active: false, isDefault: false });
    const periods = (steps[5]!.body as { mealPeriods: MealPeriod[] }).mealPeriods;
    expect(periods).toEqual([
      { key: 'breakfast', start: 450, end: 600, price: 9900, sellAlone: false },
      { key: 'lunch', start: 690, end: 840, price: 19900, sellAlone: false },
      { key: 'dinner', start: 1050, end: 1260, price: 39900, sellAlone: true },
      { key: 'supper', start: 1410, end: 120, price: 9900, sellAlone: false },
    ]);
    expect(steps[6]!.body).toEqual({ overtimeGraceMinutes: GRACE_1205, serviceFeeBp: SERVICE_FEE_1205 });
    expect(SERVICE_FEE_1205).toBe(1000);
    expect(steps[6]!.label).toContain('服务费 0% → 10%');
  });

  it('全日自助餐还有团队套餐在用（或取不到套餐）的不停用，写明原因；已经是新规则的不再提交', () => {
    const used = rulesPresetPlan({ ...state, packages: [{ name: '公司团建', ticketTypeId: 3 }] });
    expect(used.steps.some((s) => s.url === '/api/frontdesk/ticket-types/3')).toBe(false);
    expect(used.notes).toEqual(['「全日自助餐」没有停用：团队套餐 「公司团建」还在用它，先把套餐换成别的票种再停用']);
    expect(rulesPresetPlan({ ...state, packages: null }).notes[0]).toContain('取不到团队套餐');

    // 照新规则建好的样子：什么都不改
    const done = TICKETS_1205.map((s, i) =>
      type(10 + i, s.name, s.price12h, s.price24h, {
        note: s.note,
        sortOrder: s.sortOrder,
        meals12h: s.meals,
        meals24h: s.meals,
        mealPeriods: [...s.mealPeriods],
        mealPrices: { ...s.mealPrices },
        windowStart: s.window?.start ?? null,
        windowEnd: s.window?.end ?? null,
      }),
    );
    const periods = rulesPresetPlan(state).steps.find((s) => s.url === '/api/admin/dining/rules')!.body.mealPeriods as MealPeriod[];
    expect(rulesPresetPlan({ types: [...done, type(3, '全日自助餐', 99900, 119900, { active: false })], mealPeriods: periods, graceMinutes: 30, serviceFeeBp: 1000, packages: [] })).toEqual({
      steps: [],
      notes: [],
    });
    // 只差服务费：前台规则那一步只写服务费
    const feeOnly = rulesPresetPlan({ types: [...done, type(3, '全日自助餐', 99900, 119900, { active: false })], mealPeriods: periods, graceMinutes: 30, serviceFeeBp: 0, packages: [] });
    expect(feeOnly.steps.map((x) => x.body)).toEqual([{ serviceFeeBp: 1000 }]);
  });
});

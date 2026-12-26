// 1205-00 门票与餐票新规则（店主 2026-12-05「后台门票配置这里，餐饮的餐段与裸票餐费这两个页面要根据最新规则重新设计」）：
//   · 票种存「含哪几餐」「这张票吃这一餐的价」「时段票」，接口校验；
//   · 时段票（夜间票）只能在时段里开、改成它，客人要在时段里入场；1206-06 起时段里进、时段里走的一口价，过了时段照 12 / 24 小时档；
//   · 餐厅入口：含的那几段含餐（2026-12-10 含餐自助：早午夜宵不限顿数、晚餐每张票一顿）、不含的照票种单定的价；1206-07 起不单独计费的也不拦，照餐段价收（这里的票种都没勾「参与按实际定票种」）；以前存的餐段照旧能单买；
//   · 「按 2026-12-05 新规则设置」逐项走现有接口，第二遍什么也不改。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { businessDateOf, businessDayStart, minuteOfDay } from '../src/shared/business-date';
import type { TicketType } from '../src/shared/checkout';
import { DEFAULT_MEAL_PERIODS, type MealEntryPreview, type MealPeriod, type MealPeriodKey } from '../src/shared/dining-meals';
import type { VisitDetail } from '../src/shared/frontdesk';
import type { Actor, Deps } from '../src/server/lib/context';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout-preview';
import { setVisitTicket } from '../src/server/modules/frontdesk/tickets';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { createMealEntry, previewMealEntry } from '../src/server/modules/dining-meals';
import { rulesPresetPlan } from '../src/client/features/admin/ticketRulesPreset';
import { api, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
let deps: Deps;
let owner: Actor;
let tz: string;
let tagNo = 0;
const ticket: Record<string, number> = {};
const nextTag = () => `N${String(++tagNo).padStart(3, '0')}`;

/** 门店时区里某一天（date）0 点起第几小时几分的那一刻；小时可以超过 24（次日） */
const clock = (date: string, h: number, m = 0) => new Date(businessDayStart(date, tz, 0).getTime() + (h * 60 + m) * 60_000);
/** 两天前（这几天的时刻都已经过去了） */
let day: string;

const saveType = async (body: Record<string, unknown>) => {
  const r = await api<TicketType[]>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', {
    price12h: 49900,
    price24h: 59900,
    note: '',
    active: true,
    isDefault: false,
    sortOrder: 90,
    ...body,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const t = r.body.find((x) => x.name === body.name)!;
  ticket[t.name] = t.id;
  return t;
};
const checkinAt = async (at: Date, ticketTypeId?: number) => {
  const tagCode = nextTag();
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', memberId: null, guestLabel: '', ...(ticketTypeId ? { ticketTypeId } : {}) }] }, { actor: owner, at });
  return { id: r.visits[0]!.id, tagCode };
};
const checkinNow = async (ticketTypeId: number) => {
  const tagCode = nextTag();
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', ticketTypeId }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { id: r.body.visits[0].id as number, tagCode };
};

/** 只让这一段在供餐（此刻前后两小时），别的段不供餐 */
const onlyPeriod = async (key: MealPeriodKey, price: number, sellAlone: boolean) => {
  const m = minuteOfDay(new Date(), tz);
  const periods = DEFAULT_MEAL_PERIODS.map((p) => (p.key === key ? { ...p, start: (m + 1320) % 1440, end: (m + 120) % 1440, price, sellAlone } : { ...p, price: 0 }));
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, mealPeriods: periods, firstCupFree: false });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const preview = async (tagCode: string) => (await api<MealEntryPreview>(ctx.app, ctx.clerk, 'GET', `/api/dining/meal-entries/preview?tag=${tagCode}`)).body;
const enter = async (g: { id: number; tagCode: string }, expected?: { period: string; kind: string; price: number }) => {
  const pv = await preview(g.tagCode);
  const body = { clientKey: randomUUID(), tagCode: g.tagCode, visitId: g.id, expected: expected ?? { period: pv.period!.key, kind: pv.kind ?? 'paid', price: pv.period!.price } };
  return api(ctx.app, ctx.clerk, 'POST', '/api/dining/meal-entries', body);
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  tz = ctx.config.timezone;
  owner = { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false };
  day = businessDateOf(new Date(Date.now() - 2 * 86_400_000), tz, 0);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { overtimeGraceMinutes: 30 })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'N', from: 1, to: 60, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx.close());

describe('票种的新几样', () => {
  it('含哪几餐、这张票吃这一餐的价、时段票：存得下、读得回；改别的不动它们；不对的拒绝', async () => {
    const night = await saveType({
      name: '测试夜间票',
      price12h: 59900,
      price24h: 79900,
      meals12h: 2,
      meals24h: 2,
      mealPeriods: ['breakfast', 'supper'],
      windowStart: 21 * 60,
      windowEnd: 11 * 60,
    });
    expect(night).toMatchObject({ mealPeriods: ['breakfast', 'supper'], mealPrices: {}, windowStart: 1260, windowEnd: 660 });
    // 只改价（不带新几样）：照旧
    const again = await api<TicketType[]>(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/ticket-types/${night.id}`, {
      name: night.name,
      price12h: 59900,
      price24h: 79900,
      note: '夜里来',
      active: true,
      isDefault: false,
      sortOrder: 90,
    });
    expect(again.body.find((t) => t.id === night.id)).toMatchObject({ note: '夜里来', meals12h: 2, mealPeriods: ['breakfast', 'supper'], windowStart: 1260, windowEnd: 660 });
    const bad = async (over: Record<string, unknown>) => (await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', { name: '坏的', price12h: 100, price24h: 100, ...over })).status;
    expect(await bad({ windowStart: 1260 })).toBe(400);
    expect(await bad({ windowStart: 600, windowEnd: 600 })).toBe(400);
    expect(await bad({ mealPrices: { dinner: 0 } })).toBe(400);
    expect(await bad({ mealPeriods: ['brunch'] })).toBe(400);
    expect(await bad({ mealPeriods: ['lunch', 'lunch'] })).toBe(400);
    // 库里的约束兜底
    await expect(ctx.sql`UPDATE ticket_types SET window_end = NULL WHERE id = ${night.id}`).rejects.toThrow();
    await expect(ctx.sql`UPDATE ticket_types SET meal_periods = '{brunch}' WHERE id = ${night.id}`).rejects.toThrow();
  });
});

test('时段票只能在时段里开、改成它', async ({ step }) => {
  await step('接待：时段外拒绝；时段里进、次日 11:00（宽限 30 分钟）前走的一口价，过了照 12 / 24 小时档（1206-06）', async () => {
    await expect(checkinAt(clock(day, 15), ticket['测试夜间票'])).rejects.toMatchObject({ code: 'TICKET_WINDOW_CLOSED', message: expect.stringContaining('21:00–次日 11:00') });
    const g = await checkinAt(clock(day, 22), ticket['测试夜间票']);
    const due = async (at: Date) => (await previewCheckout(deps, [g.id], at)).visits[0]!.ticket!;
    expect(await due(clock(day, 24 + 11, 20))).toMatchObject({ segments: 1, amount: 59900 });
    expect(await due(clock(day, 24 + 11, 31))).toMatchObject({ segments: 2, amount: 79900 });
    expect(await due(clock(day, 24 + 23, 31))).toMatchObject({ segments: 3, amount: 79900 + 59900 });
    // 同样的时刻，不是时段票的照 12 小时一段：22:00 入场，次日 10:31 已经第二段
    const plain = await checkinAt(clock(day, 22));
    expect((await previewCheckout(deps, [plain.id], clock(day, 24 + 10, 31))).visits[0]!.ticket!.segments).toBe(2);
    expect(await due(clock(day, 24 + 10, 31))).toMatchObject({ segments: 1 });
  });
  await step('改票种：下午入场的晚上不能改成夜间票；时段里入场的时段里能改，过了 11:00 不能改', async () => {
    const afternoon = await checkinAt(clock(day, 15));
    await expect(setVisitTicket(deps, afternoon.id, { ticketTypeId: ticket['测试夜间票'] }, { actor: owner, at: clock(day, 22) })).rejects.toMatchObject({
      code: 'TICKET_WINDOW_CLOSED',
      message: expect.stringContaining('15:00 入场'),
    });
    const late = await checkinAt(clock(day, 22, 30));
    await expect(setVisitTicket(deps, late.id, { ticketTypeId: ticket['测试夜间票'] }, { actor: owner, at: clock(day, 24 + 12) })).rejects.toMatchObject({
      code: 'TICKET_WINDOW_CLOSED',
      message: expect.stringContaining('现在 12:00'),
    });
    await setVisitTicket(deps, late.id, { ticketTypeId: ticket['测试夜间票'] }, { actor: owner, at: clock(day, 23) });
    const [v] = await ctx.sql<{ ticketTypeId: number }[]>`SELECT ticket_type_id FROM visits WHERE id = ${late.id}`;
    expect(Number(v!.ticketTypeId)).toBe(ticket['测试夜间票']);
  });
});

describe('餐厅入口：含哪几段、含餐自助、票种单定的价、不单独计费', () => {
  let meal: { id: number; tagCode: string };
  let noMeal: { id: number; tagCode: string };
  let bare: { id: number; tagCode: string };

  beforeAll(async () => {
    await saveType({ name: '测试含餐', price12h: 69900, price24h: 89900, meals12h: 1, meals24h: 1, mealPeriods: ['breakfast', 'lunch', 'supper'], mealPrices: { dinner: 29900 } });
    await saveType({ name: '测试非餐', mealPrices: { dinner: 39900 } });
    await saveType({ name: '测试裸票' });
    meal = await checkinNow(ticket['测试含餐']!);
    noMeal = await checkinNow(ticket['测试非餐']!);
    bare = await checkinNow(ticket['测试裸票']!);
  });

  test('早餐、晚餐与门票计费联动', async ({ step }) => {
    await step('早餐不单独计费：票含早餐的含餐折 0；不含的照餐段价收（1206-07 起不拦）', async () => {
      await onlyPeriod('breakfast', 9900, false);
      expect(await preview(meal.tagCode)).toMatchObject({ kind: 'included', allowance: 1, used: 0, period: { key: 'breakfast', price: 9900 } });
      const ok = await enter(meal);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      const line = (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${meal.id}`)).body.lines.find((l) => l.name === '早餐自助')!;
      expect(line).toMatchObject({ amount: 9900 });
      expect(line.discount).toMatchObject({ finalAmount: 0, reason: '含餐' });

      for (const g of [noMeal, bare]) {
        expect(await preview(g.tagCode)).toMatchObject({ kind: 'paid', period: { key: 'breakfast', price: 9900 } });
        const r = await enter(g, { period: 'breakfast', kind: 'paid', price: 9900 });
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        const l = (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${g.id}`)).body.lines.find((x) => x.name === '早餐自助')!;
        expect(l.amount).toBe(9900);
        expect(l.discount).toBeNull();
      }
      expect((await ctx.sql`SELECT 1 FROM meal_entries WHERE visit_id IN ${ctx.sql([noMeal.id, bare.id])} AND kind = 'paid'`).length).toBe(2);
    });
    await step('含餐自助（店主 2026-12-10，ZS1）：早餐吃过以后午餐照样含餐，「含几餐」1 也不封顶（以前照餐段价收）', async () => {
      await onlyPeriod('lunch', 19900, false);
      expect(await preview(meal.tagCode)).toMatchObject({ kind: 'included', used: 1, allowance: 1, covers: true, cap: null, period: { price: 19900 } });
      const r = await enter(meal, { period: 'lunch', kind: 'included', price: 19900 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toMatchObject({ used: 2, entered: true });
      const line = (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${meal.id}`)).body.lines.find((l) => l.name === '午餐自助')!;
      expect(line.discount).toMatchObject({ finalAmount: 0, reason: '含餐' });
    });
    await step('晚餐单独卖：含餐门票照票种的 299、非餐门票 399、没单定价的照餐段价；预览与登记对不上的要重新核对', async () => {
      await onlyPeriod('dinner', 34900, true);
      expect(await preview(meal.tagCode)).toMatchObject({ kind: 'paid', period: { key: 'dinner', price: 29900 } });
      expect(await preview(noMeal.tagCode)).toMatchObject({ kind: 'paid', period: { price: 39900 } });
      expect(await preview(bare.tagCode)).toMatchObject({ kind: 'paid', period: { price: 34900 } });
      // 页面还拿着餐段价（没刷新）：对不上
      expect(code(await enter(meal, { period: 'dinner', kind: 'paid', price: 34900 }))).toBe('MEAL_CHANGED');
      for (const [g, price] of [
        [meal, 29900],
        [noMeal, 39900],
        [bare, 34900],
      ] as const) {
        const r = await enter(g);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        const line = (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${g.id}`)).body.lines.find((l) => l.name === '晚餐自助')!;
        expect(line.amount).toBe(price);
        expect(line.discount).toBeNull();
      }
      const rows = await ctx.sql<{ visitId: number; kind: string; price: number }[]>`SELECT visit_id, kind, price FROM meal_entries WHERE period = 'dinner' ORDER BY id`;
      expect(rows.map((r) => [Number(r.visitId), r.kind, Number(r.price)])).toEqual([
        [meal.id, 'paid', 29900],
        [noMeal.id, 'paid', 39900],
        [bare.id, 'paid', 34900],
      ]);
    });
    await step('含餐自助（ZS2）：含晚餐的票一张只含一顿——同一张票里第二顿晚餐照价；在店过了 24 小时 + 宽限另起一张，又含一顿（含几餐 1 也一样）', async () => {
      const periods = DEFAULT_MEAL_PERIODS.map((p) => (p.key === 'dinner' ? { ...p, start: 17 * 60, end: 21 * 60, price: 39900, sellAlone: true } : p));
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, mealPeriods: periods, firstCupFree: false })).status).toBe(200);
      // 含几餐只看是不是 0（ZS4）：填 1 的票过了 24 小时另起一张，第二张的晚餐照样含（Antigravity #391 第 1 轮 P1：以前被这一档的含几餐截成照价）
      await saveType({ name: '测试含一餐', price12h: 99800, price24h: 119800, meals12h: 1, meals24h: 1 });
      const d1 = businessDateOf(new Date(Date.now() - 4 * 86_400_000), tz, 0);
      const g = await checkinAt(clock(d1, 17, 10), ticket['测试含一餐']!);
      const dinner = (at: Date, kind: 'included' | 'paid') =>
        createMealEntry(deps, { clientKey: randomUUID(), tagCode: g.tagCode, visitId: g.id, expected: { period: 'dinner', kind, price: 39900 } }, { actor: owner, at });
      const at1 = clock(d1, 17, 20);
      expect(await previewMealEntry(deps, g.tagCode, at1)).toMatchObject({ kind: 'included', covers: true, cap: 1, capUsed: 0, period: { key: 'dinner', price: 39900 } });
      await dinner(at1, 'included');
      // 次日 17:30：在店 24 小时 20 分（宽限 30 分以内）还是一张票，第二顿晚餐照价
      const at2 = clock(d1, 41, 30);
      expect(await previewMealEntry(deps, g.tagCode, at2)).toMatchObject({ kind: 'paid', covers: true, cap: 1, capUsed: 1, entered: false });
      // 次日 17:45：过了宽限，另起一张，又含一顿
      const at3 = clock(d1, 41, 45);
      expect(await previewMealEntry(deps, g.tagCode, at3)).toMatchObject({ kind: 'included', cap: 2, capUsed: 1 });
      expect(await dinner(at3, 'included')).toMatchObject({ entered: true, capUsed: 2, used: 2 });
      const rows = await ctx.sql<{ kind: string }[]>`SELECT kind FROM meal_entries WHERE visit_id = ${g.id} ORDER BY id`;
      expect(rows.map((x) => x.kind)).toEqual(['included', 'included']);
    });
    await step('1205-00 以前存的餐段（没有「单独卖」）照旧都能单买；不带「单独卖」保存的也是能单买', async () => {
      const legacy = DEFAULT_MEAL_PERIODS.map(({ sellAlone: _s, ...p }) => p);
      await ctx.sql`UPDATE settings SET value = jsonb_set(value, '{mealPeriods}', ${ctx.sql.json(legacy as never)}) WHERE key = 'dining_rules'`;
      const admin = (await api<{ rules: { mealPeriods: MealPeriod[] } }>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body;
      expect(admin.rules.mealPeriods.map((p) => p.sellAlone)).toEqual([true, true, true, true]);
      const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { mealPeriods: legacy });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((r.body as { rules: { mealPeriods: MealPeriod[] } }).rules.mealPeriods.every((p) => p.sellAlone)).toBe(true);
    });
  });
});

describe('按 2026-12-05 新规则设置', () => {
  /** 照页面：读现在的设置、算出要改的、逐项走接口 */
  const plan = async () => {
    const types = (await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body;
    const dining = (await api<{ rules: { mealPeriods: MealPeriod[] } }>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body;
    const rules = (await api<{ overtimeGraceMinutes: number; serviceFeeBp: number }>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body;
    const packages = (await api<{ name: string; ticketTypeId: number | null }[]>(ctx.app, ctx.owner, 'GET', '/api/group-packages')).body;
    return rulesPresetPlan({ types, mealPeriods: dining.rules.mealPeriods, graceMinutes: rules.overtimeGraceMinutes, serviceFeeBp: rules.serviceFeeBp, packages });
  };

  it('内置票种照新规则改名、新增、停用；餐段、宽限与服务费 10% 照新规则；按第二遍什么也不改', async () => {
    await ctx.sql`UPDATE settings SET value = value - 'overtimeGraceMinutes' WHERE key = 'frontdesk_rules'`;
    const before = (await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body;
    const { steps, notes } = await plan();
    expect(notes).toEqual([]);
    expect(steps).toHaveLength(7);
    for (const s of steps) {
      const r = await api(ctx.app, ctx.owner, s.method === 'post' ? 'POST' : 'PUT', s.url, s.body);
      expect(r.status, `${s.label}：${JSON.stringify(r.body)}`).toBe(200);
    }
    const after = (await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body;
    const by = (name: string) => after.find((t) => t.name === name);
    // 改名的保留原编号（接待记录、团购券、次卡都还认它）
    expect(by('非餐门票')).toMatchObject({ id: before.find((t) => t.name === '不含餐')!.id, isDefault: true, price12h: 49900, price24h: 59900, meals12h: 0, mealPrices: { dinner: 39900 } });
    expect(by('含餐门票（晚餐另付）')).toMatchObject({
      id: before.find((t) => t.name === '含餐门票')!.id,
      meals12h: 3,
      meals24h: 3,
      mealPeriods: ['breakfast', 'lunch', 'supper'],
      mealPrices: { dinner: 29900 },
    });
    expect(by('含四餐门票')).toMatchObject({ price12h: 99800, price24h: 119800, meals12h: 4, meals24h: 4, mealPeriods: [], active: true });
    expect(by('夜间票')).toMatchObject({ price12h: 59900, price24h: 59900, meals12h: 2, mealPeriods: ['breakfast', 'supper'], windowStart: 1260, windowEnd: 660 });
    expect(by('全日自助餐')).toMatchObject({ active: false });
    expect(by('不含餐')).toBeUndefined();
    // 别的票种不动
    expect(by('测试含餐')).toMatchObject({ meals12h: 1, mealPrices: { dinner: 29900 } });
    const dining = (await api<{ rules: { mealPeriods: MealPeriod[] } }>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.rules.mealPeriods;
    expect(dining.map((p) => [p.key, p.start, p.end, p.price, p.sellAlone])).toEqual([
      ['breakfast', 450, 600, 9900, false],
      ['lunch', 690, 840, 19900, false],
      ['dinner', 1050, 1260, 39900, true],
      ['supper', 1410, 120, 9900, false],
    ]);
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body).toMatchObject({ overtimeGraceMinutes: 30, serviceFeeBp: 1000 });
    // 每一步都记了审计
    const audits = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action IN ('ticket_type_saved', 'settings_updated') AND created_at > now() - interval '1 minute'`;
    expect(audits[0]!.n).toBeGreaterThanOrEqual(7);
    expect(await plan()).toEqual({ steps: [], notes: [] });
  });
});

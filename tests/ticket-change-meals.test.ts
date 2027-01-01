// 在餐厅入口登记过进餐，再改票种（票种没勾「参与按实际定票种」的客人，docs/TICKET_PICK.md 第 6 节）：
//   · 按含餐登记（折成 0）的那几餐，改票以后照现在的票算：先吃再改与先改再吃收的一样多。原来改成不含餐的票，那一餐就白吃了；
//   · 没改过票的、改票以后才登记的绝不重算：后台调低票种的含餐，不补收已经在店的客人；
//   · 照价收过的那几餐不自动退，改成含餐的票时在返回里说清有几餐、多少钱（页面照它提示）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { businessDateOf, businessDayStart } from '../src/shared/business-date';
import type { TicketType } from '../src/shared/checkout';
import { paidMealsText } from '../src/shared/dining-meals';
import type { VisitTicketChanged } from '../src/shared/frontdesk';
import type { Actor, Deps } from '../src/server/lib/context';
import { createMealEntry, previewMealEntry } from '../src/server/modules/dining-meals';
import { checkout } from '../src/server/modules/frontdesk/checkout';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout-preview';
import { setVisitTicket, visitTicket } from '../src/server/modules/frontdesk/tickets';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { api, setup, type TestContext } from './helpers';
import { frontdeskChecksOk, seqTag } from './desk-kit';
import { clerkActor } from './usage-kit';

type Guest = { id: number; tagCode: string };

let ctx: TestContext;
let deps: Deps;
let clerk: Actor;
let day = '';
let tagNo = 0;
const type: Record<string, TicketType> = {};

/** 那一天的几点（门店时区） */
const clock = (h: number, m = 0) => new Date(businessDayStart(day, ctx.config.timezone, 0).getTime() + (h * 60 + m) * 60_000);
const enter = async (ticket: string, at = clock(10)): Promise<Guest> => {
  const tagCode = seqTag('G', ++tagNo);
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', ticketTypeId: type[ticket]!.id }] }, { actor: clerk, at });
  return { id: r.visits[0]!.id, tagCode };
};
/** 餐厅入口：先看一眼，再照看到的登记；返回怎么收（含餐 / 照价） */
const eat = async (g: Guest, at: Date) => {
  const pv = await previewMealEntry(deps, g.tagCode, at);
  await createMealEntry(deps, { clientKey: randomUUID(), tagCode: g.tagCode, visitId: g.id, expected: { period: pv.period!.key, kind: pv.kind, price: pv.period!.price } }, { actor: clerk, at });
  return pv.kind;
};
/** 店员改票种（不用授权） */
const change = (g: Guest, ticket: string, at: Date) => setVisitTicket(deps, g.id, { ticketTypeId: type[ticket]!.id }, { actor: clerk, at });
/** 此刻结要收多少（门票 + 餐费 − 折成 0 的） */
const due = async (g: Guest, at: Date) => {
  const p = await previewCheckout(deps, [g.id], at);
  return p.totalAmount - (p.lineDiscountAmount ?? 0);
};
const settle = async (g: Guest, at: Date) => {
  const p = await previewCheckout(deps, [g.id], at);
  const amount = p.totalAmount - (p.lineDiscountAmount ?? 0);
  await checkout(deps, { clientKey: randomUUID(), visitIds: [g.id], expectedTotal: p.totalAmount, payments: [{ method: 'cash', amount }] }, { actor: clerk, at });
  return amount;
};
const saveType = async (name: string, patch: Partial<TicketType>) => {
  const t = type[name]!;
  const r = await api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/ticket-types/${t.id}`, { ...t, ...patch });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  clerk = clerkActor(ctx);
  day = businessDateOf(new Date(Date.now() - 2 * 86_400_000), ctx.config.timezone, 0);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  for (const t of (await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body) type[t.name] = t;
  expect(Object.values(type).every((t) => !t.autoPick)).toBe(true);
  // 不含餐 ¥499、含餐门票 ¥699（含早餐、午餐、夜宵，晚餐另收 ¥259）、全日自助餐 ¥999（四餐都含）；餐段照默认：午餐 ¥199、晚餐 ¥299
  await saveType('不含餐', { price12h: 49_900, price24h: 59_900, meals12h: 0, meals24h: 0 });
  await saveType('含餐门票', { price12h: 69_900, price24h: 89_900, meals12h: 1, meals24h: 1, mealPeriods: ['breakfast', 'lunch', 'supper'], mealPrices: { dinner: 25_900 } });
  await saveType('全日自助餐', { price12h: 99_900, price24h: 119_900, meals12h: 1, meals24h: 1 });
});
afterAll(async () => ctx?.close());

test('含餐票吃过午餐再改成不含餐：那一餐照价另收，和先改票再吃一样多；核对、详情、入账一个数', async () => {
  const before = await enter('含餐门票');
  await change(before, '不含餐', clock(11));
  expect(await eat(before, clock(12))).toBe('paid');
  expect(await settle(before, clock(15))).toBe(69_800);

  const after = await enter('含餐门票');
  expect(await eat(after, clock(12))).toBe('included');
  expect(await due(after, clock(13))).toBe(69_900);
  await change(after, '不含餐', clock(13));
  expect((await visitTicket(ctx.sql, after.id, clock(14), day, ctx.config.timezone))!.pick).toMatchObject({ auto: false, mealAmount: 19_900 });
  expect(await settle(after, clock(15))).toBe(69_800);
  const lines = await ctx.sql<{ name: string; amount: number }[]>`
    SELECT l.name, l.amount::int AS amount FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${after.id} AND l.charge_kind = 'meal_extra' AND l.status = 'active'`;
  expect(lines).toEqual([{ name: '随票餐费 · 午餐', amount: 19_900 }]);
  await frontdeskChecksOk(ctx);
});

test('只另收现在的票不含的那几餐；票还含着的、餐费退了项的不收；改回含餐的照旧', async () => {
  // 四餐都含的票吃了午餐、晚餐，改成只含午餐的：晚餐照这张票写的价收，同先改再吃
  const both = await enter('全日自助餐');
  expect([await eat(both, clock(12)), await eat(both, clock(18))]).toEqual(['included', 'included']);
  await change(both, '含餐门票', clock(19));
  expect(await due(both, clock(20))).toBe(69_900 + 25_900);
  const first = await enter('全日自助餐');
  await change(first, '含餐门票', clock(11));
  expect([await eat(first, clock(12)), await eat(first, clock(18))]).toEqual(['included', 'paid']);
  expect(await due(first, clock(20))).toBe(69_900 + 25_900);

  // 改成含得更多的票、改成不含餐又改回来：不另收
  const more = await enter('含餐门票');
  await eat(more, clock(12));
  await change(more, '全日自助餐', clock(13));
  expect(await due(more, clock(14))).toBe(99_900);
  const back = await enter('含餐门票');
  await eat(back, clock(12));
  await change(back, '不含餐', clock(13));
  await change(back, '含餐门票', clock(13, 5));
  expect(await due(back, clock(14))).toBe(69_900);

  // 那一行餐费退了项：不再另收
  const voided = await enter('含餐门票');
  await eat(voided, clock(12));
  await change(voided, '不含餐', clock(13));
  const [line] = await ctx.sql<{ id: number }[]>`SELECT line_id AS id FROM meal_entries WHERE visit_id = ${voided.id}`;
  expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${line!.id}/void`, { reason: '登记错了' })).status).toBe(200);
  expect(await due(voided, clock(14))).toBe(49_900);
});

test('没改过票的、改票以后才登记的不重算：后台把含餐改成不含，已经吃过的不补收', async () => {
  const stay = await enter('含餐门票');
  await eat(stay, clock(12));
  const changed = await enter('不含餐');
  await change(changed, '含餐门票', clock(11));
  expect(await eat(changed, clock(12))).toBe('included');
  await saveType('含餐门票', { price12h: 69_900, price24h: 89_900, meals12h: 0, meals24h: 0 });
  expect([await due(stay, clock(14)), await due(changed, clock(14))]).toEqual([69_900, 69_900]);
  await saveType('含餐门票', { price12h: 69_900, price24h: 89_900, meals12h: 1, meals24h: 1, mealPeriods: ['breakfast', 'lunch', 'supper'], mealPrices: { dinner: 25_900 } });
});

test('照价收过的那一餐改成含餐票不自动退：返回里说清几餐、多少钱，退了那一行就不再收、也不再提', async () => {
  const changeByDesk = async (g: Guest, ticket: string) => {
    const r = await api<VisitTicketChanged>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${g.id}/ticket`, { ticketTypeId: type[ticket]!.id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const g = await enter('不含餐');
  expect([await eat(g, clock(12)), await eat(g, clock(18))]).toEqual(['paid', 'paid']);
  // 含餐门票含午餐、不含晚餐：只提午餐那一餐；应收照旧两头都收（改票不动已经收的餐费）
  const now = await changeByDesk(g, '含餐门票');
  expect(now.paidMeals).toEqual({ count: 1, amountCents: 19_900 });
  expect(paidMealsText(now.paidMeals!)).toBe('这位照价收过 1 餐（共 ¥199.00），改成含餐的票以后不会自动退；要退，在账单上选中那一行餐费退项（按 Del）');
  expect(await due(g, clock(20))).toBe(69_900 + 19_900 + 29_900);
  // 四餐都含的：两餐都提；换成不含餐的不提
  expect((await changeByDesk(g, '全日自助餐')).paidMeals).toEqual({ count: 2, amountCents: 49_800 });
  expect((await changeByDesk(g, '不含餐')).paidMeals).toBeUndefined();
  // 照提示退掉午餐那一行
  const [lunch] = await ctx.sql<{ id: number }[]>`SELECT line_id AS id FROM meal_entries WHERE visit_id = ${g.id} AND period = 'lunch'`;
  expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${lunch!.id}/void`, { reason: '改成含餐票' })).status).toBe(200);
  expect((await changeByDesk(g, '含餐门票')).paidMeals).toBeUndefined();
  expect(await due(g, clock(20))).toBe(69_900 + 29_900);

  // 晚餐每张票只含一顿：已经含了一顿的，24 小时以内的第二顿照价收是对的，不提
  const d = await enter('全日自助餐', clock(18));
  expect([await eat(d, clock(18, 30)), await eat(d, clock(41, 10))]).toEqual(['included', 'paid']);
  await change(d, '不含餐', clock(41, 20));
  expect((await changeByDesk(d, '全日自助餐')).paidMeals).toBeUndefined();
});

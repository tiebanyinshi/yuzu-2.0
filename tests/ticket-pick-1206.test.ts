// 《1206 需求》第四批（1206-06 / 07 / 08，docs/TICKET_PICK.md）：结账时按实际定票种，接上数据库走一遍。
//   · 餐厅入口不再拦人：参与的客人登记成「随门票结」（那一行原价、折成 0），不参与的照旧含餐 / 照价；
//   · 结账核对、结账入账同一个数：门票那一行按定出来的票，票里没含的另记一行「随票餐费」（餐饮），算进服务费；结账单记定票明细；
//   · 反结账作废随票餐费；满 24 小时另起一张；这次来访以前按老规矩收过餐的不参与。
// 拦的是：入口还在拦「不单独卖」的餐；结账核对与入账不是一个数；随票餐费没记账、没进服务费、反结账没作废；24 小时以后没分张。

import { checkoutServiceFee } from '../src/shared/frontdesk-billing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDateOf, businessDayStart } from '../src/shared/business-date';
import type { TicketType } from '../src/shared/checkout';
import type { MealPeriod } from '../src/shared/dining-meals';
import type { Actor, Deps } from '../src/server/lib/context';
import { createMealEntry, previewMealEntry } from '../src/server/modules/dining-meals';
import { checkout } from '../src/server/modules/frontdesk/checkout';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout-preview';
import { voidCheckout } from '../src/server/modules/frontdesk/checkout-void';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { rulesPresetPlan } from '../src/client/features/admin/ticketRulesPreset';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let deps: Deps;
let owner: Actor;
let tz: string;
let day: string;
let tagNo = 0;
const type: Record<string, number> = {};

/** 门店时区里某一天 0 点起第几小时几分；小时可以超过 24（次日） */
const clock = (date: string, h: number, m = 0) => new Date(businessDayStart(date, tz, 0).getTime() + (h * 60 + m) * 60_000);
const enterAt = async (at: Date, ticketTypeId?: number) => {
  const tagCode = `P${String(++tagNo).padStart(3, '0')}`;
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', ...(ticketTypeId ? { ticketTypeId } : {}) }] }, { actor: owner, at });
  return { id: r.visits[0]!.id, tagCode };
};
/** 照入口页面：先看一眼，再按看到的登记 */
const eat = async (g: { id: number; tagCode: string }, at: Date) => {
  const pv = await previewMealEntry(deps, g.tagCode, at);
  await createMealEntry(deps, { clientKey: randomUUID(), tagCode: g.tagCode, visitId: g.id, expected: { period: pv.period!.key, kind: pv.kind, price: pv.period!.price } }, { actor: owner, at });
  return pv;
};
const settle = async (id: number, at: Date) => {
  const p = await previewCheckout(deps, [id], at);
  // 服务费按收款里的优惠扣完以后算（CX03）：这里只收现金，不扣
  const fee = checkoutServiceFee(p.serviceFee, []).amount;
  const due = p.totalAmount + fee - (p.lineDiscountAmount ?? 0);
  return checkout(deps, { clientKey: randomUUID(), visitIds: [id], expectedTotal: p.totalAmount + fee, payments: [{ method: 'cash', amount: due }] }, { actor: owner, at });
};
const linesOf = (id: number) =>
  ctx.sql<{ name: string; amount: number; source: string; chargeKind: string | null; status: string; ticketTypeId: number | null }[]>`
    SELECT l.name, l.amount::int, l.source, l.charge_kind, l.status, l.ticket_type_id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${id} ORDER BY l.id`;
const checks = async () => {
  for (const c of (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[]) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  tz = ctx.config.timezone;
  owner = { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false };
  day = businessDateOf(new Date(Date.now() - 4 * 86_400_000), tz, 0);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'P', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  // 照页面「按 2026-12-05 新规则设置」：四种票都勾上「参与按实际定票种」，餐段、宽限 30 分钟、服务费 10%
  const types = (await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body;
  const dining = (await api<{ rules: { mealPeriods: MealPeriod[] } }>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body;
  const rules = (await api<{ overtimeGraceMinutes: number; serviceFeeBp: number }>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body;
  const plan = rulesPresetPlan({ types, mealPeriods: dining.rules.mealPeriods, graceMinutes: rules.overtimeGraceMinutes, serviceFeeBp: rules.serviceFeeBp, packages: [] });
  for (const s of plan.steps) {
    const r = await api(ctx.app, ctx.owner, s.method === 'post' ? 'POST' : 'PUT', s.url, s.body);
    expect(r.status, `${s.label}：${JSON.stringify(r.body)}`).toBe(200);
  }
  for (const t of (await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body) type[t.name] = t.id;
  expect((await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body.filter((t) => t.autoPick).map((t) => t.name)).toEqual(
    expect.arrayContaining(['非餐门票', '含餐门票（晚餐另付）', '含四餐门票', '夜间票']),
  );
});
afterAll(async () => ctx?.close());

describe('餐厅入口不拦人、随门票结', () => {
  it('非餐门票吃了早餐、午餐：入口登记成随门票结（原价、折 0）；结账按含餐门票 699 算，不另收', async () => {
    const g = await enterAt(clock(day, 8));
    const b = await eat(g, clock(day, 9));
    expect(b).toMatchObject({ kind: 'ticket', period: { key: 'breakfast', price: 9900 } });
    expect(await eat(g, clock(day, 12))).toMatchObject({ kind: 'ticket', period: { key: 'lunch', price: 19900 } });
    const rows = await ctx.sql<{ kind: string; reason: string; final: number }[]>`
      SELECT e.kind, d.reason, d.final_amount::int AS final FROM meal_entries e JOIN bill_line_discounts d ON d.line_id = e.line_id AND d.status = 'active'
      WHERE e.visit_id = ${g.id} ORDER BY e.id`;
    expect(rows).toEqual([
      { kind: 'ticket', reason: '随门票结', final: 0 },
      { kind: 'ticket', reason: '随门票结', final: 0 },
    ]);

    const at = clock(day, 15);
    const t = (await previewCheckout(deps, [g.id], at)).visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['含餐门票（晚餐另付）'], amount: 69900, segments: 1 });
    expect(t.pick).toMatchObject({ auto: true, mealAmount: 0, cards: [{ name: '含餐门票（晚餐另付）', base: 69900 }] });
    const c = await settle(g.id, at);
    expect(c.status).toBe('completed');
    const lines = await linesOf(g.id);
    expect(lines.find((l) => l.ticketTypeId !== null)).toMatchObject({ amount: 69900, ticketTypeId: type['含餐门票（晚餐另付）'], status: 'active' });
    expect(lines.some((l) => l.chargeKind === 'meal_extra')).toBe(false);
    // 服务费 10% 只按门票（两餐那两行折成 0）
    expect(lines.find((l) => l.chargeKind === 'service_fee')).toMatchObject({ amount: 6990 });
    const [bill] = await ctx.sql<{ detail: { auto: boolean; mealAmount: number; cards: { typeId: number }[] } }[]>`SELECT ticket_detail AS detail FROM checkout_bills WHERE checkout_id = ${c.id}`;
    expect(bill!.detail).toMatchObject({ auto: true, mealAmount: 0, cards: [{ typeId: type['含餐门票（晚餐另付）'] }] });
    await checks();
  });

  it('只吃了晚餐：非餐门票 + 随票餐费 399 一行（餐饮），服务费算上它；反结账作废随票餐费', async () => {
    const g = await enterAt(clock(day, 16));
    expect(await eat(g, clock(day, 18))).toMatchObject({ kind: 'ticket', period: { key: 'dinner', price: 39900 } });
    const at = clock(day, 20);
    const p = await previewCheckout(deps, [g.id], at);
    const t = p.visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: type['非餐门票'], amount: 49900 });
    expect(t.pick).toMatchObject({ auto: true, mealAmount: 39900 });
    expect(checkoutServiceFee(p.serviceFee, []).amount).toBe(8980);
    const c = await settle(g.id, at);
    const lines = await linesOf(g.id);
    expect(lines.find((l) => l.chargeKind === 'meal_extra')).toEqual({ name: '随票餐费 · 晚餐', amount: 39900, source: 'dining', chargeKind: 'meal_extra', status: 'active', ticketTypeId: null });
    expect(lines.find((l) => l.chargeKind === 'service_fee')).toMatchObject({ amount: 8980 });
    await checks();

    await voidCheckout(deps, c.id, { reason: '收款方式记错' }, { actor: owner, at: clock(day, 20, 5) });
    const after = await linesOf(g.id);
    expect(after.find((l) => l.chargeKind === 'meal_extra')).toMatchObject({ status: 'voided' });
    expect(after.find((l) => l.chargeKind === 'service_fee')).toMatchObject({ status: 'voided' });
    await checks();
  });

  it('满 24 小时另起一张：前 24 小时吃了早餐按含餐门票 24 小时档，之后只吃了晚餐按非餐门票 12 小时档 + 晚餐 399', async () => {
    const g = await enterAt(clock(day, 8));
    await eat(g, clock(day, 9));
    await eat(g, clock(day, 24 + 18));
    const t = (await previewCheckout(deps, [g.id], clock(day, 24 + 20))).visits[0]!.ticket!;
    expect(t).toMatchObject({ amount: 89900 + 49900, segments: 3, tierLabel: '24 小时档 + 12 小时档', name: '含餐门票（晚餐另付） + 非餐门票' });
    expect(t.pick!.mealAmount).toBe(39900);
    expect(t.pick!.cards.map((c) => [c.name, c.segments, c.base])).toEqual([
      ['含餐门票（晚餐另付）', 2, 89900],
      ['非餐门票', 1, 49900],
    ]);
    expect(t.pick!.reason).toContain('在店超过 24 小时');
  });

  it('这次来访以前按老规矩在入口收过餐的不参与：之后的餐照旧含餐 / 照价，结账照入场选的票算', async () => {
    const id = type['含餐门票（晚餐另付）']!;
    await ctx.sql`UPDATE ticket_types SET auto_pick = false WHERE id = ${id}`;
    const g = await enterAt(clock(day, 8), id);
    expect(await eat(g, clock(day, 9))).toMatchObject({ kind: 'included' });
    await ctx.sql`UPDATE ticket_types SET auto_pick = true WHERE id = ${id}`;
    // 早餐已经按老规矩含餐登记：这一次来访不参与，晚餐照票种单写的 299 收
    expect(await eat(g, clock(day, 18))).toMatchObject({ kind: 'paid', period: { price: 29900 } });
    const t = (await previewCheckout(deps, [g.id], clock(day, 20))).visits[0]!.ticket!;
    expect(t).toMatchObject({ typeId: id, amount: 69900 });
    expect(t.pick).toMatchObject({ auto: false, mealAmount: 0 });
  });
});

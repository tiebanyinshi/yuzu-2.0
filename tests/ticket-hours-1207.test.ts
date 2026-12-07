// 门票 12 / 24 小时拆成两种票种（店主 2026-12-07，docs/TICKET_PICK.md 第 12 节），接上数据库走一遍：
//   · 保存票种带「时长」只给一个价、一个含几餐，服务端照 ticketTiers 存两档；夜间时段票不分时长；库里的 CHECK 拦住对不上的两档；
//   · 把升级前的两档票种改成 12 小时票：原来的时段去掉，24 小时档变成两张的价；
//   · 结账核对与入账同一个数：12 小时票在店超过 12 小时，门票那一行按 24 小时票收；改成 24 小时票不算往便宜改。
// 拦的是：服务端照页面给的两档存（对不上）、12 小时票超时按两张收了、12 小时票换成 24 小时票进了「降档」。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDateOf, businessDayStart } from '../src/shared/business-date';
import type { TicketType } from '../src/shared/checkout';
import type { Actor, Deps } from '../src/server/lib/context';
import { checkout } from '../src/server/modules/frontdesk/checkout';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout-preview';
import { setVisitTicket } from '../src/server/modules/frontdesk/tickets';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let deps: Deps;
let owner: Actor;
let tz: string;
let day: string;
let tagNo = 0;

const clock = (date: string, h: number, m = 0) => new Date(businessDayStart(date, tz, 0).getTime() + (h * 60 + m) * 60_000);
const base = { note: '', active: true, isDefault: false, sortOrder: 90, autoPick: true };
const post = (body: Record<string, unknown>) => api<TicketType[]>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', { ...base, ...body });
const put = (id: number, body: Record<string, unknown>) => api<TicketType[]>(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/ticket-types/${id}`, { ...base, ...body });
const byName = (r: { body: TicketType[] }, name: string) => r.body.find((t) => t.name === name)!;
const enterAt = async (at: Date, ticketTypeId: number) => {
  const tagCode = `H${String(++tagNo).padStart(3, '0')}`;
  const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male', ticketTypeId }] }, { actor: owner, at });
  return { id: r.visits[0]!.id, tagCode };
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  tz = ctx.config.timezone;
  owner = { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner', duties: [], mustChangePassword: false };
  day = businessDateOf(new Date(Date.now() - 4 * 86_400_000), tz, 0);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'H', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  // 别的票种不参与按实际定票种（只比这里新建的两种）
  for (const t of (await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body) {
    const { name, price12h, price24h, note, active, isDefault, sortOrder } = t;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/ticket-types/${t.id}`, { name, price12h, price24h, note, active, isDefault, sortOrder, autoPick: false })).status).toBe(200);
  }
});
afterAll(async () => ctx?.close());

describe('保存票种：一个价、一个含几餐', () => {
  it('12 小时票存两张的 24 小时档；24 小时票两档一样；时长与价都读得回来', async () => {
    const a = await post({ name: '12 不含餐浴票', hours: 12, price: 49900, meals: 2 });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(byName(a, '12 不含餐浴票')).toMatchObject({ hours: 12, price12h: 49900, price24h: 99800, meals12h: 2, meals24h: 4, autoPick: true });
    const b = await post({ name: '24 不含餐浴票', hours: 24, price: 59900 });
    expect(byName(b, '24 不含餐浴票')).toMatchObject({ hours: 24, price12h: 59900, price24h: 59900, meals12h: 0, meals24h: 0 });
  });

  it('不给价、夜间时段又给时长的不收；库里的约束拦住两档对不上的', async () => {
    expect((await post({ name: '坏的 1', hours: 24 })).status).toBe(400);
    expect((await post({ name: '坏的 2', hours: 12, price: 100, windowStart: 21 * 60, windowEnd: 11 * 60 })).status).toBe(400);
    expect((await post({ name: '坏的 3', hours: 36, price: 100 })).status).toBe(400);
    await expect(ctx.sql`UPDATE ticket_types SET price_24h = price_24h + 1 WHERE name = '12 不含餐浴票'`).rejects.toThrow(/ticket_types_hours_check/);
  });

  it('升级前的两档票种改成 12 小时票：只给一个价，原来的时段去掉、24 小时档变成两张的价；不带时长的照旧存两档', async () => {
    const old = byName(await post({ name: '旧夜间票', price12h: 59900, price24h: 59900, windowStart: 21 * 60, windowEnd: 11 * 60 }), '旧夜间票');
    expect(old.hours).toBeNull();
    const r = await put(old.id, { name: '旧夜间票', hours: 12, price: 59900 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(byName(r, '旧夜间票')).toMatchObject({ hours: 12, price12h: 59900, price24h: 119800, windowStart: null, windowEnd: null });
    const back = await put(old.id, { name: '旧夜间票', price12h: 59900, price24h: 69900, active: false });
    expect(byName(back, '旧夜间票')).toMatchObject({ hours: null, price12h: 59900, price24h: 69900, active: false });
  });
});

describe('结账：12 小时票超过 12 小时换成 24 小时票', () => {
  it('在店 15 小时：核对与入账都按「24 不含餐浴票」599（不按两张 12 小时 998）', async () => {
    const types = (await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body;
    const t12 = types.find((t) => t.name === '12 不含餐浴票')!;
    const g = await enterAt(clock(day, 9), t12.id);
    const at = clock(day, 24);
    const p = await previewCheckout(deps, [g.id], at);
    const tk = p.visits[0]!.ticket!;
    expect(tk).toMatchObject({ name: '24 不含餐浴票', amount: 59900, tierLabel: '24 小时票' });
    expect(tk.pick?.reason).toContain('「12 不含餐浴票」是 12 小时票，换成 24 小时的票');
    const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
    await checkout(deps, { clientKey: randomUUID(), visitIds: [g.id], expectedTotal: p.totalAmount, payments: [{ method: 'cash', amount: due }] }, { actor: owner, at });
    const [line] = await ctx.sql<{ amount: number; ticketTypeId: number }[]>`
      SELECT l.amount::int, l.ticket_type_id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${g.id} AND l.ticket_type_id IS NOT NULL`;
    expect(line).toMatchObject({ amount: 59900, ticketTypeId: types.find((t) => t.name === '24 不含餐浴票')!.id });
  });

  it('在店期间 12 小时票改成 24 小时票不算往便宜改；24 小时票改成 12 小时票算', async () => {
    const types = (await api<TicketType[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/ticket-types?all=1')).body;
    const t12 = types.find((t) => t.name === '12 不含餐浴票')!;
    const t24 = types.find((t) => t.name === '24 不含餐浴票')!;
    const g = await enterAt(clock(day, 10), t12.id);
    const cut = async (to: number) => {
      await setVisitTicket(deps, g.id, { ticketTypeId: to }, { actor: owner, at: clock(day, 11) });
      const [a] = await ctx.sql<{ cut: boolean | null }[]>`
        SELECT (detail->>'cut')::boolean AS cut FROM audit_logs WHERE action = 'frontdesk_ticket' AND target_id = ${String(g.id)} ORDER BY id DESC LIMIT 1`;
      return !!a?.cut;
    };
    expect(await cut(t24.id)).toBe(false);
    expect(await cut(t12.id)).toBe(true);
  });
});

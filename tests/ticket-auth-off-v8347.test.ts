// 8.3.47 免票和降档也放开（店主 2026-12-04「免票和降档也放开」，docs/CASHIER_V8326.md 第 35 节）：
//   · 开关（TICKET_AUTH_ENABLED）默认关；接待时选免票、在店改便宜的票种或免票、结账时补选免票都直接办，不用当场授权；
//   · 门票一键降档写原因就降：降第二档、后台打开「门票降档每次都要授权」也一样；
//   · 这两项授权（ticket_discount、ticket_downgrade）不再签发（GRANT_NOT_NEEDED）；
//   · 每一笔照旧进日结异常与每日敏感操作汇总（没有授权人，写「不用授权」）；改贵的不算。
// 开着时的那一套在 tests/r1-funds.test.ts、tests/ticket-downgrade-v8331.test.ts 等（那里把开关打开测）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isTicketCut, ticketChangeNeedsGrant } from '../src/shared/checkout';
import { TICKET_AUTH_ENABLED } from '../src/shared/grants';
import { sensitiveOpsOf } from '../src/shared/sensitive-ops';
import type { SettlementAnomaly } from '../src/shared/types';
import type { Actor } from '../src/server/lib/context';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { buildDailyRecon } from '../src/server/ops/recon';
import { createStaff } from '../src/server/modules/staff';
import { api, PASSWORD, setup, type TestContext } from './helpers';

const H = 3_600_000;
let ctx: TestContext;
let tickets: Record<string, number>;
let today: string;

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const authorize = (purpose: string, scope: unknown) => api(ctx.app, ctx.clerk, 'POST', '/api/auth/authorize', { username: 'duty', password: PASSWORD, purpose, scope });
const auditOf = (action: string, targetId: number) =>
  ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = ${action} AND target_id = ${String(targetId)} ORDER BY id`;
const anomalies = async () => (await api<{ anomalies: SettlementAnomaly[] }>(ctx.app, ctx.owner, 'GET', `/api/settlements/${today}`)).body.anomalies;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '张经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  const types = (await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/ticket-types')).body as { id: number; name: string }[];
  tickets = Object.fromEntries(types.map((t) => [t.name, t.id]));
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
});
afterAll(async () => ctx?.close());

describe('免票和降档也放开（8.3.47）', () => {
  it('开关默认关：往便宜改照样算得出来，但不用授权', () => {
    expect(TICKET_AUTH_ENABLED).toBe(false);
    const free = { price12h: 0, price24h: 0 };
    const cheap = { price12h: 49900, price24h: 59900 };
    const dear = { price12h: 59900, price24h: 69900 };
    expect(isTicketCut(free, null)).toBe(true);
    expect(isTicketCut(cheap, dear)).toBe(true);
    expect(isTicketCut(dear, cheap)).toBe(false);
    expect(isTicketCut(cheap, null)).toBe(false);
    expect(ticketChangeNeedsGrant(free, null)).toBe(false);
    expect(ticketChangeNeedsGrant(cheap, dear)).toBe(false);
  });

  it('接待时选儿童免票直接发牌；审计记下哪几张手牌，没有授权人', async () => {
    const child = tickets['儿童免票（1 米以下）']!;
    const guests = [
      { tagCode: 'F001', zone: 'male', ticketTypeId: tickets['不含餐'] },
      { tagCode: 'F002', zone: 'male', ticketTypeId: child },
      { tagCode: 'F003', zone: 'male', ticketTypeId: child },
    ];
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const [a] = await auditOf('frontdesk_checkin', r.body.visits[0].id);
    expect(a!.detail.freeTickets).toEqual({ tags: ['F002', 'F003'] });
    // 免票授权不再签发
    const g = await authorize('ticket_discount', { items: [{ tagCode: 'F004', ticketTypeId: child }], reason: '1 米以下儿童' });
    expect(code(g)).toBe('GRANT_NOT_NEEDED');
    // 不选免票的接待不记
    const plain = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'F005', zone: 'male', ticketTypeId: tickets['不含餐'] }] });
    expect(plain.status).toBe(201);
    expect((await auditOf('frontdesk_checkin', plain.body.visits[0].id))[0]!.detail).not.toHaveProperty('freeTickets');
  });

  it('在店改便宜的票种、改免票直接改；改贵的照旧；往便宜改的审计里标出来', async () => {
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: 'F006', zone: 'male', ticketTypeId: tickets['全日自助餐'] }],
    });
    const v = r.body.visits[0].id as number;
    const url = `/api/frontdesk/visits/${v}/ticket`;
    expect((await api(ctx.app, ctx.clerk, 'POST', url, { ticketTypeId: tickets['不含餐'] })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', url, { ticketTypeId: tickets['含餐门票'] })).status).toBe(200);
    expect((await api(ctx.app, ctx.clerk, 'POST', url, { ticketTypeId: tickets['儿童免票（1 米以下）'] })).status).toBe(200);
    const rows = await ctx.sql<{ toTypeId: number; approvedBy: number | null }[]>`SELECT to_type_id, approved_by FROM visit_ticket_changes WHERE visit_id = ${v} ORDER BY id`;
    expect(rows).toEqual([
      { toTypeId: tickets['不含餐'], approvedBy: null },
      { toTypeId: tickets['含餐门票'], approvedBy: null },
      { toTypeId: tickets['儿童免票（1 米以下）'], approvedBy: null },
    ]);
    expect((await auditOf('frontdesk_ticket', v)).map((a) => a.detail.cut ?? false)).toEqual([true, false, true]);
  });

  it('结账时补选免票直接结', async () => {
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'F007', zone: 'male' }] });
    const v = r.body.visits[0].id as number;
    await ctx.sql`UPDATE visits SET ticket_type_id = NULL, ticket_price_12h = NULL, ticket_price_24h = NULL WHERE id = ${v}`;
    const done = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [v],
      tickets: [{ visitId: v, ticketTypeId: tickets['儿童免票（1 米以下）'] }],
      expectedTotal: 0,
      payments: [],
    });
    expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
    expect((await auditOf('frontdesk_ticket', v)).map((a) => a.detail)).toMatchObject([{ from: null, name: '儿童免票（1 米以下）', cut: true, atCheckout: true }]);
  });

  it('门票降档：后台打开「每次都要授权」、降第二档都写原因就降；降档授权不再签发', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { ticketDowngradeRequireAuth: true })).status).toBe(200);
    const clerk = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false } as Actor;
    const c = await checkin({ sql: ctx.sql, config: ctx.config }, { clientKey: randomUUID(), guests: [{ tagCode: 'F008', zone: 'male' }] }, { actor: clerk, at: new Date(Date.now() - 25 * H) });
    const id = c.visits[0]!.id;
    const down = (fromSegments: number) =>
      api<{ ticket: { segments: number } }>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${id}/ticket-downgrade`, { clientKey: randomUUID(), reason: '刚过点几分钟', fromSegments });
    expect(code(await authorize('ticket_downgrade', { visitId: id, segmentsDelta: -1, fromSegments: 3, reason: '刚过点几分钟' }))).toBe('GRANT_NOT_NEEDED');
    const r1 = await down(3);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    const r2 = await down(2);
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.ticket.segments).toBe(1);
    const adj = await ctx.sql<{ approvedBy: number | null }[]>`SELECT approved_by FROM visit_ticket_adjustments WHERE visit_id = ${id} ORDER BY id`;
    expect(adj).toEqual([{ approvedBy: null }, { approvedBy: null }]);
  });

  it('日结异常与每日敏感操作汇总照样列出：免票、往便宜改、结账时补选免票、降档；改贵的不算', async () => {
    const list = await anomalies();
    const overrides = list.filter((a) => a.kind === 'ticket_override');
    const texts = overrides.map((a) => a.description);
    expect(texts.some((t) => t.includes('接待时选免票（手牌 F002、F003，不用授权）'))).toBe(true);
    expect(texts.filter((t) => t.startsWith('改票种为') && t.includes('往便宜改，不用授权')).length).toBe(2);
    expect(texts.some((t) => t.startsWith('结账时补选「儿童免票（1 米以下）」'))).toBe(true);
    expect(texts.some((t) => t.includes('含餐门票'))).toBe(false);
    expect(texts.every((t) => !t.includes('当场授权'))).toBe(true);
    expect(overrides.length).toBe(4);
    const downs = list.filter((a) => a.kind === 'ticket_downgrade');
    expect(downs.length).toBe(2);
    expect(downs.every((a) => !a.description.includes('当场授权'))).toBe(true);
    // 每日对账包的异常清单：往便宜改的记「改票种（降档）」、改免票与免票入场都写「不用授权」，改贵的照旧是「改票种」
    const recon = await buildDailyRecon(ctx.sql, ctx.config, today);
    const csv = recon.files.find((f) => f.name === '04-异常清单.csv')!.content;
    expect(csv).toContain('改票种（降档）');
    expect(csv).toContain('全日自助餐 → 不含餐');
    expect(csv).toMatch(/改票种（改为免票）[^\n]*不用授权/);
    expect(csv).toMatch(/免票入场[^\n]*F002[^\n]*不用授权/);
    expect(csv).not.toMatch(/改票种（降档）[^\n]*含餐门票（/);
    const report = sensitiveOpsOf(today, list);
    expect(report.groups.find((g) => g.kind === 'ticket_override')?.count).toBe(4);
    expect(report.groups.find((g) => g.kind === 'ticket_downgrade')?.count).toBe(2);
  });
});

// 8.3.52 敏感操作日报加上技术支持部、给员工小程序的只读接口（店主 2026-12-04「目前只有总经办及以上还有技术支持部能看」，
// docs/CASHIER_V8326.md 第 35 节）：
//   · 收日报通知的人加上技术支持部（负责人与成员）；部门负责人、店总照旧收不到、看不到；
//   · GET /api/oa/daily-sensitive：不带日期是上一个营业日，与日结「敏感操作汇总」同一份，说明里的手机号打码；今天、未来、92 天以前回 400；
//   · GET /api/oa/daily-sensitive/days：最近几天每天的笔数与净额；
//   · 别的岗位 403，换了岗位、停用以后也不行。

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SensitiveOpsReport } from '../src/shared/sensitive-ops';
import type { VisitDetail } from '../src/shared/frontdesk';
import { runDailySensitiveNotice } from '../src/server/modules/daily-sensitive-notice';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let day = '';
const ids: Record<string, number> = {};
const cookies: Record<string, string> = {};

const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+08:00`);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** 把「现在」挪到 day 的次日早上 8 点（只假 Date，计时器照常） */
const tomorrowMorning = () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at(addDays(day, 1), '08:00'));
};

beforeAll(async () => {
  ctx = await setup();
  const mk = async (username: string, position: string | null, active = true) => {
    const id = await createStaff(ctx.sql, { username, displayName: username, role: 'clerk', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`UPDATE staff SET position = ${position} WHERE id = ${id}`;
    ids[username] = id;
    cookies[username] = await login(ctx.app, username);
    if (!active) await ctx.sql`UPDATE staff SET active = false WHERE id = ${id}`;
    return id;
  };
  await mk('gmo1', 'gmo');
  await mk('techlead', 'tech.lead');
  await mk('techstaff', 'tech.staff');
  await mk('frontlead', 'front.lead');
  await mk('finlead', 'finance.lead');
  await mk('techoff', 'tech.staff', false);
  // 一笔单项打折（九折，少收 ¥10.00），原因里带手机号
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'E', from: 1, to: 3, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '日报茶点', category: '饮品', price: 10000 });
  const itemId = a.body.items.find((i: { name: string }) => i.name === '日报茶点').id as number;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  const v = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'E001', zone: 'male' }] });
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  const p = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${v.body.visits[0].id}/charges`, {
    clientKey: randomUUID(),
    lines: [{ itemId, quantity: 1 }],
    expectedTotal: 10000,
  });
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  const d = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${p.body.lines[0]!.id}/discount`, { clientKey: randomUUID(), reason: '老客13812345678', rate: 90 });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  day = (await ctx.sql<{ d: string }[]>`SELECT business_date::text AS d FROM audit_logs WHERE action = 'frontdesk_line_discount' ORDER BY id DESC LIMIT 1`)[0]!.d;
}, 60_000);
afterEach(() => vi.useRealTimers());
afterAll(async () => ctx?.close());

describe('敏感操作日报 · 技术支持部（8.3.52）', () => {
  it('日报通知发给总裁 / 总经办 / 技术支持部 / 店主，部门负责人与停用的不收', async () => {
    const r = await runDailySensitiveNotice({ sql: ctx.sql, config: ctx.config }, at(addDays(day, 1), '06:30'));
    expect(r?.date).toBe(day);
    const got = (await ctx.sql<{ staffId: number }[]>`SELECT staff_id FROM oa_notifications WHERE kind = 'daily_sensitive'`).map((n) => n.staffId);
    expect(got.sort((x, y) => x - y)).toEqual([ctx.ownerId, ids.gmo1!, ids.techlead!, ids.techstaff!].sort((x, y) => x - y));
    const seen = async (u: string) =>
      ((await api(ctx.app, cookies[u]!, 'GET', '/api/oa/notifications?status=all')).body.items ?? []).filter((n: { kind: string }) => n.kind === 'daily_sensitive').length;
    expect(await seen('techstaff')).toBe(1);
    expect(await seen('frontlead')).toBe(0);
  });

  it('单天接口：默认上一个营业日，与日结敏感操作汇总一致，手机号打码', async () => {
    const plain = (await api<SensitiveOpsReport>(ctx.app, ctx.owner, 'GET', `/api/reports/sensitive-ops?date=${day}`)).body;
    tomorrowMorning();
    for (const u of ['techlead', 'techstaff', 'gmo1']) {
      const r = await api<SensitiveOpsReport>(ctx.app, cookies[u]!, 'GET', '/api/oa/daily-sensitive');
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.date).toBe(day);
      expect(r.body.count).toBe(plain.count);
      expect(r.body.groups.map((g) => [g.kind, g.count, g.amount])).toEqual(plain.groups.map((g) => [g.kind, g.count, g.amount]));
      const desc = r.body.groups.find((g) => g.kind === 'line_discount')!.items[0]!.description;
      expect(desc).toContain('138****5678');
      expect(desc).not.toContain('13812345678');
    }
    const owner = await api<SensitiveOpsReport>(ctx.app, ctx.owner, 'GET', `/api/oa/daily-sensitive?date=${day}`);
    expect(owner.status).toBe(200);
    expect(owner.body.groups.find((g) => g.kind === 'line_discount')).toMatchObject({ count: 1, amount: 1000 });
  });

  it('只许今天以前、最近 92 天', async () => {
    tomorrowMorning();
    const today = addDays(day, 1);
    for (const d of [today, addDays(today, 3), addDays(today, -93)]) {
      expect((await api(ctx.app, cookies.techlead!, 'GET', `/api/oa/daily-sensitive?date=${d}`)).status, d).toBe(400);
    }
    expect((await api(ctx.app, cookies.techlead!, 'GET', `/api/oa/daily-sensitive?date=${addDays(today, -92)}`)).status).toBe(200);
    expect((await api(ctx.app, cookies.techlead!, 'GET', '/api/oa/daily-sensitive?date=2026-13-01')).status).toBe(400);
  });

  it('按天列：每天的笔数与净额', async () => {
    tomorrowMorning();
    const r = await api<{ days: { date: string; count: number; amount: number }[] }>(ctx.app, cookies.techstaff!, 'GET', '/api/oa/daily-sensitive/days?limit=3');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.days.map((x) => x.date)).toEqual([day, addDays(day, -1), addDays(day, -2)]);
    expect(r.body.days[0]).toMatchObject({ count: 1, amount: 1000 });
    expect(r.body.days[1]).toMatchObject({ count: 0, amount: 0 });
    const before = await api<{ days: { date: string }[] }>(ctx.app, cookies.techstaff!, 'GET', `/api/oa/daily-sensitive/days?before=${day}&limit=2`);
    expect(before.body.days.map((x) => x.date)).toEqual([addDays(day, -1), addDays(day, -2)]);
    expect((await api(ctx.app, cookies.techstaff!, 'GET', '/api/oa/daily-sensitive/days?limit=15')).status).toBe(400);
  });

  it('部门负责人、店员 403；换岗、停用以后不行', async () => {
    tomorrowMorning();
    for (const c of [cookies.frontlead!, cookies.finlead!, ctx.clerk]) {
      for (const path of ['/api/oa/daily-sensitive', '/api/oa/daily-sensitive/days']) {
        const r = await api(ctx.app, c, 'GET', path);
        expect(r.status, path).toBe(403);
        expect(r.body.error.message).toBe('敏感操作日报只有总经办及以上、技术支持部能看');
      }
    }
    // 会话还在、换了岗位：按库里现在的岗位
    await ctx.sql`UPDATE staff SET position = 'front.lead' WHERE id = ${ids.techlead!}`;
    expect((await api(ctx.app, cookies.techlead!, 'GET', '/api/oa/daily-sensitive')).status).toBe(403);
    await ctx.sql`UPDATE staff SET position = 'tech.lead' WHERE id = ${ids.techlead!}`;
    expect((await api(ctx.app, cookies.techlead!, 'GET', '/api/oa/daily-sensitive')).status).toBe(200);
    // 停用的：会话不再有效
    expect((await api(ctx.app, cookies.techoff!, 'GET', '/api/oa/daily-sensitive')).status).toBeGreaterThanOrEqual(401);
  });
});

// 后厨总览（店主 2026-12-05，docs/KITCHEN_OVERVIEW.md）：自助餐、员工食堂人数的接口（GET /api/kitchen/headcount）。
// 后厨与吧台的现算（summarizeKitchen）在 tests/kitchen-overview-unit.test.ts。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_MEAL_PERIODS } from '../src/shared/dining-meals';
import type { KitchenHeadcount } from '../src/shared/kitchen-overview';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tagNo = 0;

const checkin = async () => {
  tagNo += 1;
  const tagCode = `K${String(tagNo).padStart(3, '0')}`;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { id: r.body.visits[0].id as number, tagCode };
};
/** 照餐厅入口：先刷牌预览，再带上看到的客人与收费登记 */
const enter = async (g: { id: number; tagCode: string }) => {
  const pv = (await api(ctx.app, ctx.clerk, 'GET', `/api/dining/meal-entries/preview?tag=${g.tagCode}`)).body as { period: { key: string; price: number }; kind: string };
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/dining/meal-entries', {
    clientKey: randomUUID(),
    tagCode: g.tagCode,
    visitId: g.id,
    expected: { period: pv.period.key, kind: pv.kind, price: pv.period.price },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const heads = async (cookie = ctx.clerk) => api<KitchenHeadcount>(ctx.app, cookie, 'GET', '/api/kitchen/headcount');

beforeAll(async () => {
  ctx = await setup();
  // 午餐全天开着（时间不受跑测试的时刻影响），其余餐段关掉
  const periods = DEFAULT_MEAL_PERIODS.map((p) => (p.key === 'lunch' ? { ...p, start: 0, end: 1439 } : { ...p, price: 0 }));
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, mealPeriods: periods, firstCupFree: false })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx.close());

describe('后厨总览 · 人数', () => {
  it('自助餐：只列开着的餐段，此刻的餐段；同一位客人一个餐段算一位；作废了那一行餐费的不算', async () => {
    const before = (await heads()).body;
    expect(before.buffet.periods.map((p) => p.key)).toEqual(['lunch']);
    expect(before.buffet.current).toBe('lunch');
    expect(before.buffet.periods[0]).toMatchObject({ label: '午餐', included: 0, paid: 0 });

    const a = await checkin();
    const b = await checkin();
    await enter(a);
    await enter(b);
    expect((await heads()).body.buffet.periods[0]).toMatchObject({ included: 0, paid: 2 });

    // 作废其中一位的那一行餐费（那一行不再有效）：不算进人数
    const [line] = await ctx.sql<{ lineId: number }[]>`SELECT line_id FROM meal_entries WHERE visit_id = ${b.id}`;
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/lines/${line!.lineId}/void`, { reason: '登记错了' })).status).toBe(200);
    expect((await heads()).body.buffet.periods[0]).toMatchObject({ included: 0, paid: 1 });
  });

  it('员工食堂按 ERP 模块开关：关着不给，开着给每一餐的打卡数与在用员工数', async () => {
    await ctx.sql`INSERT INTO settings (key, value) VALUES ('erp_modules', '{"canteen": false}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    expect((await heads()).body.canteen).toBeNull();
    await ctx.sql`UPDATE settings SET value = '{"canteen": true}' WHERE key = 'erp_modules'`;
    const on = (await heads()).body.canteen!;
    expect(on.meals.map((m) => m.meal)).toEqual(['breakfast', 'lunch', 'dinner', 'supper']);
    expect(on.meals.every((m) => m.eaten === 0)).toBe(true);
    expect(on.staff).toBeGreaterThanOrEqual(0);
  });
});

describe('自助餐托盘（8.3.88）', () => {
  type Tray = { id: number; name: string; active: boolean; last: { id: number; kind: string; staffName: string } | null };
  it('后台加托盘、同名在用的不让再加；楼面点低了、后厨点补满了，最新一条就是现在；同一个操作编号重发只记一条；停用的不在总览、不能再点', async () => {
    const add = await api<Tray[]>(ctx.app, ctx.owner, 'POST', '/api/admin/dining/trays', { name: '红烧肉' });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    const tray = add.body.find((t) => t.name === '红烧肉')!;
    expect(tray).toMatchObject({ active: true, last: null });
    const dup = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/trays', { name: '红烧肉' });
    expect(dup.status).toBe(409);
    // 前台账号没有后台管理权限
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/dining/trays', { name: '水果' })).status).toBe(403);

    const key = randomUUID();
    const low = await api<Tray[]>(ctx.app, ctx.clerk, 'POST', `/api/kitchen/trays/${tray.id}/events`, { clientKey: key, kind: 'low', expectedLast: null });
    expect(low.status, JSON.stringify(low.body)).toBe(200);
    const lowLast = low.body.find((t) => t.id === tray.id)!.last!;
    expect(lowLast).toMatchObject({ kind: 'low' });
    // 同一个编号重发（没收到结果时）：只记一条，照旧返回
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/trays/${tray.id}/events`, { clientKey: key, kind: 'low', expectedLast: null })).status).toBe(200);
    expect((await ctx.sql`SELECT 1 FROM buffet_tray_events WHERE tray_id = ${tray.id}`).length).toBe(1);
    // 同一个编号、内容不同：明确拒绝
    const mismatch = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/trays/${tray.id}/events`, { clientKey: key, kind: 'refilled', expectedLast: null });
    expect(mismatch.status).toBe(409);
    expect((mismatch.body as { error: { code: string } }).error.code).toBe('IDEMPOTENCY_CONFLICT');
    // Codex 审查 #244：换了编号、但带的还是点之前看到的那一条（结果不确定的那一次已经记上了）：不再记，说刚有人点过
    const stale = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/trays/${tray.id}/events`, { clientKey: randomUUID(), kind: 'low', expectedLast: null });
    expect(stale.status).toBe(409);
    expect((stale.body as { error: { code: string } }).error.code).toBe('TRAY_CHANGED');
    expect((await ctx.sql`SELECT 1 FROM buffet_tray_events WHERE tray_id = ${tray.id}`).length).toBe(1);

    const full = await api<Tray[]>(ctx.app, ctx.clerk, 'POST', `/api/kitchen/trays/${tray.id}/events`, { clientKey: randomUUID(), kind: 'refilled', expectedLast: lowLast.id });
    expect(full.status, JSON.stringify(full.body)).toBe(200);
    expect(full.body.find((t) => t.id === tray.id)!.last).toMatchObject({ kind: 'refilled' });
    // 记录只追加
    await expect(ctx.sql`UPDATE buffet_tray_events SET kind = 'low' WHERE tray_id = ${tray.id}`).rejects.toThrow();

    // 停用：总览上没有、不能再点；同名可以再加一个在用的
    const off = await api<Tray[]>(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/trays/${tray.id}`, { name: '红烧肉', sortOrder: 0, active: false });
    expect(off.status).toBe(200);
    expect((await api<Tray[]>(ctx.app, ctx.clerk, 'GET', '/api/kitchen/trays')).body.some((t) => t.id === tray.id)).toBe(false);
    const again = await api(ctx.app, ctx.clerk, 'POST', `/api/kitchen/trays/${tray.id}/events`, { clientKey: randomUUID(), kind: 'low', expectedLast: null });
    expect(again.status).toBe(409);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/trays', { name: '红烧肉' })).status).toBe(200);
  });
});

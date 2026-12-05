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

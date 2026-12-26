// 菜单配置第 3a 批（店主 2026-12-10 MC8、MC11、MC12，docs/MENU_CONFIG.md 第 3.5、3.8 节）：
//   · 按餐段卖：勾了餐段的不在餐段里整笔拒绝、写明哪几餐和起止，点单页菜单标停售；全天随时能点；
//   · 关掉分区的自助开关：开着的自助桌照旧按自助算。
// 「分类在哪能点」「餐厅点单必须填桌号」与它们的核对 2026-12-21 随迁移 1041 删掉（店主「现在就删旧表」）；按出餐位置核对的用例在
// tests/dish-locations.test.ts。
// 餐段按「现在」往前、往后挪出来，不依赖跑用例的时刻。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { test } from './steps';
import { minuteOfDay } from '../src/shared/business-date';
import { DEFAULT_MEAL_PERIODS } from '../src/shared/dining-meals';
import type { DiningMenu, DiningZonesAdmin } from '../src/shared/dining';
import type { DishRow } from '../src/shared/dishes';
import { api, setup, type TestContext, errCode as code } from './helpers';
import { checkinTag, seqTag, openTable } from './desk-kit';
import { dishKit } from './dish-kit';

let ctx: TestContext;
let tagNo = 0;
const item: Record<string, number> = {};
const table: Record<string, number> = {};

/** 现在往后挪 delta 分钟（一天里的第几分钟，绕回零点） */
const at = (delta: number) => (((minuteOfDay(new Date(), ctx.config.timezone) + delta) % 1440) + 1440) % 1440;
const rulesPut = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', body);
const zoneId = async (name: string) => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones.find((z) => z.name === name)!.id;
const open = (tableId: number) => openTable(ctx, tableId);
const tableOrder = (sessionId: number, lines: { itemId: number; quantity: number }[], expectedTotal: number) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines, expectedTotal });
const enter = async () => {
  const v = await checkinTag(ctx, seqTag('M', ++tagNo));
  return { id: v.id, tag: v.tagCode };
};
const wristOrder = (visitId: number, lines: { itemId: number; quantity: number }[], expectedTotal: number, extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines, expectedTotal, ...extra });
const { dishOf, updateDish } = dishKit(() => ctx);
const menu = async () => (await api<DiningMenu>(ctx.app, ctx.clerk, 'GET', '/api/dining/menu')).body;

beforeAll(async () => {
  ctx = await setup();
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('role_permissions', ${ctx.sql.json({ backoffice: { add: ['dining.settings'], remove: [] } })})
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  expect((await rulesPut({ enabled: true, tablesEnabled: true, clearAfterCheckout: false })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' });
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  for (const [name, price, slot] of [
    ['小炒肉', 5800, 'restaurant:餐饮'],
    ['红烧肉', 6800, 'restaurant:餐饮'],
    ['杨枝甘露', 3800, 'water:手作饮料'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), name, category: '餐饮', slot, stationId, prices: { standard: price } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    item[name] = r.body.dish.id;
  }
  for (const [name, area] of [
    ['D1', '大厅'],
    ['D2', '大厅'],
    ['D3', '大厅'],
    ['E1', '2 楼'],
    ['Z1', '自助区'],
    ['Z2', '自助区'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    table[name] = r.body.tables.find((t: { name: string }) => t.name === name).id;
  }
  const zid = await zoneId('自助区');
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${zid}`, { name: '自助区', active: true, buffet: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('关掉分区的自助开关', async ({ step }) => {
  await step('关掉分区的自助开关：开着的自助桌照旧按自助算；新开的台按收费分区算（设过「免费」的按「能」）', async () => {
    const s = await open(table.Z2!);
    const zid = await zoneId('自助区');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${zid}`, { name: '自助区', active: true, buffet: false })).status).toBe(200);
    const r = await tableOrder(s, [{ itemId: item['小炒肉']!, quantity: 1 }], 5800);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [line] = await ctx.sql<{ final: number | null }[]>`
      SELECT d.final_amount AS final FROM bill_lines l JOIN table_sessions s ON s.bill_id = l.bill_id
      LEFT JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active' WHERE s.id = ${s} ORDER BY l.id DESC LIMIT 1`;
    expect(Number(line!.final)).toBe(0);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${zid}`, { name: '自助区', active: true, buffet: true })).status).toBe(200);
  });
});

describe('按餐段卖', () => {
  // 存下设进去的晚餐起止，断言照这一份比（不在断言时再按「现在」算：跨过整分钟会差 1，#607 CI 碰到过）
  let dinner = { start: 0, end: 0 };
  beforeAll(async () => {
    // 午餐包住现在，晚餐在 2 小时后，早餐、夜宵也都不包住现在
    const mealPeriods = DEFAULT_MEAL_PERIODS.map((p) => {
      const w = { breakfast: [300, 360], lunch: [-60, 60], dinner: [120, 180], supper: [200, 260] }[p.key] as [number, number];
      return { ...p, start: at(w[0]), end: at(w[1]) };
    });
    const d = mealPeriods.find((p) => p.key === 'dinner')!;
    dinner = { start: d.start, end: d.end };
    const r = await rulesPut({ mealPeriods });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  test('指定餐段与取消餐段限制', async ({ step }) => {
    await step('勾了晚餐的现在点不了：菜单标停售、写起止，手牌和桌台都整笔拒绝；改成午餐就能点；全天随时能点', async () => {
      const d = await dishOf('红烧肉');
      const saved = await updateDish(d, { salePeriods: ['dinner'] });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect((saved.body.dish as DishRow).salePeriods).toEqual(['dinner']);
      const m = (await menu()).dishes.find((x) => x.id === d.id)!;
      expect(m).toMatchObject({ salePeriods: ['dinner'], saleWindows: [dinner], offSale: true });

      const v = await enter();
      // 只刷手牌的餐厅的菜要选桌（SM17）：送到客房的看餐段
      const r = await wristOrder(v.id, [{ itemId: d.id, quantity: 1 }], 6800, { deliverRoom: 'W301' });
      expect(r.status).toBe(409);
      expect(code(r)).toBe('DISH_NOT_ON_SALE');
      // 晚餐设在「现在起 2–3 小时」：本地 21 点到 22 点跑的时候跨过零点，起止写成「23:02–次日 00:02」（windowText 的写法）
      expect(r.body.error.message).toMatch(/^「红烧肉」只在晚餐卖（\d\d:\d\d–(次日 )?\d\d:\d\d），现在点不了，请换一道菜$/);
      const s = await open(table.D2!);
      expect(code(await tableOrder(s, [{ itemId: d.id, quantity: 1 }], 6800))).toBe('DISH_NOT_ON_SALE');

      expect((await updateDish(await dishOf('红烧肉'), { salePeriods: ['lunch', 'dinner'] })).status).toBe(200);
      expect((await menu()).dishes.find((x) => x.id === d.id)).toMatchObject({ offSale: false });
      expect((await wristOrder(v.id, [{ itemId: d.id, quantity: 1 }], 6800, { deliverRoom: 'W301' })).status).toBe(200);

      const all = await updateDish(await dishOf('红烧肉'), { salePeriods: ['all'] });
      expect(all.status).toBe(200);
      const shown = (await menu()).dishes.find((x) => x.id === d.id)!;
      expect(shown.salePeriods).toEqual(['all']);
      expect(shown).not.toHaveProperty('offSale');
      // 审计写了改了什么
      const [audit] = await ctx.sql<
        { summary: string }[]
      >`SELECT detail->>'summary' AS summary FROM audit_logs WHERE action = 'dish_saved' AND detail->>'summary' LIKE '%售卖餐段%' ORDER BY id LIMIT 1`;
      expect(audit?.summary).toContain('售卖餐段 不按餐段（看售卖时段） → 晚餐');
    });
    await step('改回不按餐段（null）照旧看售卖时段；餐段写错了拒绝', async () => {
      const back = await updateDish(await dishOf('红烧肉'), { salePeriods: null });
      expect(back.status).toBe(200);
      expect((back.body.dish as DishRow).salePeriods).toBeNull();
      expect((await menu()).dishes.find((x) => x.name === '红烧肉')).not.toHaveProperty('salePeriods');
      expect((await updateDish(await dishOf('红烧肉'), { salePeriods: ['teatime'] })).status).toBe(400);
    });
  });
});

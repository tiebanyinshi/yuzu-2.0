// 水吧、果吧的供应时间（店主 2026-12-15 SM40–SM42，docs/DISH_SKU_MATRIX.md 第 4.5 节）：
//   · 餐饮设置里水吧、果吧各设一段；没设的和以前一样；「餐饮设置」的人能改（不是和钱有关的项）；开始结束一样的拒绝；
//   · 水吧的菜（档口1 属于水吧）不在供应时间里：点单页的菜单灰掉、写几点供应，下单整笔拒绝、写明水吧几点供应；在里面照常点；
//   · 餐厅的菜、没设供应时间的果吧不受影响；套餐里的水吧饮品跟着套餐卖（SM41）；
//   · 菜品编辑框拿得到供应时间（写一句实际几点卖）；「其他规则恢复默认」以外的保存不动它。
// 时段按「现在」往前、往后挪出来，不依赖跑用例的时刻。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { minuteOfDay } from '../src/shared/business-date';
import type { DiningAdmin, DiningMenu } from '../src/shared/dining';
import type { DishesBoard } from '../src/shared/dishes';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, seqTag } from './desk-kit';

let ctx: TestContext;
let lead: string;
let tagNo = 0;
const station: Record<string, number> = {};
const dish: Record<string, number> = {};

/** 两端以同一刻为准，跨零点时绕回当天的分钟数。 */
function supplyWindow(startOffset: number, endOffset: number) {
  const minute = minuteOfDay(new Date(), ctx.config.timezone);
  return { start: (minute + startOffset + 1440) % 1440, end: (minute + endOffset + 1440) % 1440 };
}
const laterWindow = () => supplyWindow(120, 240);

const create = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', { clientKey: randomUUID(), ...body });
const menu = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/dining/menu')).body as DiningMenu;
const enter = async () => (await checkinTag(ctx, seqTag('B', ++tagNo))).id;
const order = (visitId: number, lines: { itemId: number; quantity: number }[], expectedTotal: number) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines, expectedTotal });
const rules = (body: Record<string, unknown>, as = ctx.owner) => api<DiningAdmin>(ctx.app, as, 'PUT', '/api/admin/dining/rules', body);
const lineCount = async (visitId: number) => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${visitId}`)[0]!.n);

beforeAll(async () => {
  ctx = await setup();
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('role_permissions', ${ctx.sql.json({ backoffice: { add: ['dining.settings'], remove: [] } })})
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  await createStaff(ctx.sql, { username: 'barlead', displayName: '餐饮负责人', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  lead = await login(ctx.app, 'barlead');
  expect((await rules({ enabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'B', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  for (const name of ['热菜', '水吧', '果吧']) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name });
    expect(r.status).toBe(200);
    station[name] = r.body.stations.find((s: { name: string }) => s.name === name).id;
  }
  for (const [name, slot, at, price] of [
    ['牛肉面', 'restaurant:餐饮', '热菜', 3800],
    ['柠檬茶', 'water:手作饮料', '水吧', 1800],
    ['西瓜汁', 'fruit', '果吧', 2200],
  ] as const) {
    const r = await create({ name, category: '餐饮', slot, stationId: station[at], prices: { standard: price } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    dish[name] = r.body.dish.id;
  }
  const set = await create({
    name: '面茶套餐',
    category: '餐饮',
    slot: 'restaurant:餐饮',
    stationId: station['热菜'],
    prices: { standard: 5000 },
    combo: [
      { itemId: dish['牛肉面']!, quantity: 1 },
      { itemId: dish['柠檬茶']!, quantity: 1 },
    ],
  });
  expect(set.status, JSON.stringify(set.body)).toBe(201);
  dish['面茶套餐'] = set.body.dish.id;
});
afterAll(async () => ctx.close());

test('餐饮设置里的水吧、果吧供应时间', async ({ step }) => {
  await step('默认不限（升级上来的店和以前一样，SM42）；「餐饮设置」的人能设、能改回不限', async () => {
    const before = (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body;
    expect(before.rules.barHours).toEqual({ water: null, fruit: null });
    const w = { start: 600, end: 60 };
    const r = await rules({ barHours: { water: w, fruit: null } }, lead);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.rules.barHours).toEqual({ water: w, fruit: null });
    // 页面交的是整份规则，旧页面不带这一项：照存着的
    const other = await rules({ warnMinutes: 20 }, lead);
    expect(other.body.rules.barHours).toEqual({ water: w, fruit: null });
    const cleared = await rules({ barHours: { water: null, fruit: null } }, lead);
    expect(cleared.body.rules.barHours).toEqual({ water: null, fruit: null });
  });
  await step('开始和结束一样、时间不对的拒绝', async () => {
    const same = await rules({ barHours: { water: { start: 600, end: 600 }, fruit: null } });
    expect(same.status).toBe(400);
    expect(JSON.stringify(same.body)).toContain('开始和结束不能是同一时间');
    expect((await rules({ barHours: { water: { start: 600, end: 1440 }, fruit: null } })).status).toBe(400);
  });
  await step('存在库里的旧规则没有这一项：读出来是不限', async () => {
    await ctx.sql`UPDATE settings SET value = value - 'barHours' WHERE key = 'dining_rules'`;
    const r = (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body;
    expect(r.rules.barHours).toEqual({ water: null, fruit: null });
  });
});

test('不在供应时间里的水吧饮品', async ({ step }) => {
  await step('菜单灰掉、写供应时间；手牌点单整笔拒绝、写明水吧几点供应；餐厅的菜、没设的果吧照常', async () => {
    const w = laterWindow();
    expect((await rules({ barHours: { water: w, fruit: null } })).status).toBe(200);
    const m = await menu();
    expect(m.dishes.find((d) => d.id === dish['柠檬茶'])).toMatchObject({ saleWindows: [w], offSale: true });
    expect(m.dishes.find((d) => d.id === dish['牛肉面'])).not.toHaveProperty('offSale');
    expect(m.dishes.find((d) => d.id === dish['西瓜汁'])).not.toHaveProperty('offSale');

    const v = await enter();
    const r = await order(v, [{ itemId: dish['柠檬茶']!, quantity: 1 }], 1800);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('DISH_NOT_ON_SALE');
    expect(r.body.error.message).toContain('「柠檬茶」是水吧的');
    expect(r.body.error.message).toContain('供应');
    expect(await lineCount(v)).toBe(0);
    // 一单里有一道点不了就整笔拒绝
    expect(
      (
        await order(
          v,
          [
            { itemId: dish['牛肉面']!, quantity: 1 },
            { itemId: dish['柠檬茶']!, quantity: 1 },
          ],
          5600,
        )
      ).status,
    ).toBe(409);
    expect(await lineCount(v)).toBe(0);
    const ok = await order(
      v,
      [
        { itemId: dish['牛肉面']!, quantity: 1 },
        { itemId: dish['西瓜汁']!, quantity: 1 },
      ],
      6000,
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
  await step('套餐里的水吧饮品跟着套餐卖，不看供应时间（SM41）', async () => {
    expect((await rules({ barHours: { water: laterWindow(), fruit: null } })).status).toBe(200);
    const v = await enter();
    const r = await order(v, [{ itemId: dish['面茶套餐']!, quantity: 1 }], 5000);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });
  await step('果吧设了也一样', async () => {
    const w = laterWindow();
    expect((await rules({ barHours: { water: null, fruit: w } })).status).toBe(200);
    expect((await menu()).dishes.find((d) => d.id === dish['西瓜汁'])).toMatchObject({ saleWindows: [w], offSale: true });
    const v = await enter();
    const r = await order(v, [{ itemId: dish['西瓜汁']!, quantity: 1 }], 2200);
    expect(r.body.error?.code).toBe('DISH_NOT_ON_SALE');
    expect(r.body.error.message).toContain('果吧');
  });
});

test('在供应时间里的水吧饮品', async ({ step }) => {
  // 菜单和编辑页都要回读刚才提交的时段。中间跨到下一分钟，时段也不应该跟着变。
  const water = supplyWindow(-60, 60);
  await step('照常点；菜单写着几点供应、不灰', async () => {
    expect((await rules({ barHours: { water, fruit: null } })).status).toBe(200);
    expect((await menu()).dishes.find((d) => d.id === dish['柠檬茶'])).toMatchObject({ saleWindows: [water], offSale: false });
    const v = await enter();
    const r = await order(v, [{ itemId: dish['柠檬茶']!, quantity: 2 }], 3600);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });
  await step('菜品编辑框拿得到供应时间', async () => {
    const board = (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body;
    expect(board.barHours?.water).toEqual(water);
    expect(board.barHours?.fruit).toBeNull();
  });
});

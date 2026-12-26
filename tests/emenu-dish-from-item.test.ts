// 「分类与版面」选菜的下拉（店主 2026-12-13《品牌部菜单需求》，docs/EMENU_DISH_POOL_1213.md）：
//   · 后台「电子菜单」带上菜品管理里上架的菜（含卖的餐段、英文还缺哪几项）：菜品管理上架、下架以后再取一次就跟上；
//   · 选了还没配图文的菜：照菜品管理建一道图文（POST /api/admin/emenu/dishes/from-item）——同一道菜再来、同时来都只建一道；
//     下架的、没挂档口的拒绝；在菜品图文里停用了的拒绝；没有电子菜单权限的拒绝。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { EmenuAdmin } from '../src/shared/emenu';
import { emenuDishPool, searchDishPool } from '../src/shared/emenu-dish-pool';
import type { DishesBoard } from '../src/shared/dishes';
import { api, mapItems, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
let stationId = 0;
const item: Record<string, number> = {};

type FromItem = EmenuAdmin & { dishId: number; created: boolean; error?: { code: string; message: string } };
const admin = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
const fromItem = (itemId: number, cookie = ctx.owner) => api<FromItem>(ctx.app, cookie, 'POST', '/api/admin/emenu/dishes/from-item', { itemId });
const dishCount = async (itemId: number) => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM emenu_dish_specs WHERE item_id = ${itemId}`)[0]!.n);
/** 菜品管理里上架 / 下架（带页面看到的版本，与页面同一个接口） */
const setShelf = async (itemId: number, active: boolean) => {
  const board = (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body;
  const rev = board.dishes.find((d) => d.id === itemId)!.rev;
  const r = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${itemId}/active`, { clientKey: randomUUID(), active, rev });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

beforeAll(async () => {
  ctx = await setup();
  for (const [name, category, price] of [
    ['黑椒牛仔骨', '中式午餐', 6800],
    ['龙虾班尼迪蛋', '西式早餐', 4200],
    ['陈皮普洱', '茶', 3800],
    ['没挂档口的菜', '中式午餐', 1800],
  ] as const) {
    item[name] = await addItem(ctx, { name, category, price });
  }
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '厨房' });
  stationId = st.body.stations.find((s: { name: string }) => s.name === '厨房').id;
  const kitchen = ['黑椒牛仔骨', '龙虾班尼迪蛋', '陈皮普洱'].map((n) => ({ id: item[n]!, stationId }));
  await mapItems(ctx, kitchen);
  // 菜品管理里的餐段、英文名、单位（价目表零点菜品落库时写的那几列）
  await ctx.sql`UPDATE service_items SET sale_periods = '{lunch,dinner}', dish_name_en = 'Black Pepper Beef Short Ribs', dish_unit = '例' WHERE id = ${item['黑椒牛仔骨']!}`;
  await ctx.sql`UPDATE service_items SET sale_periods = '{breakfast}' WHERE id = ${item['龙虾班尼迪蛋']!}`;
  await ctx.sql`UPDATE service_items SET sale_windows = '[{"start": 840, "end": 1020}]'::jsonb WHERE id = ${item['陈皮普洱']!}`;
});
afterAll(async () => ctx.close());

describe('后台「电子菜单」带上菜品管理上架的菜', () => {
  it('上架的、挂了档口的才在；带卖的餐段；菜品管理下架以后再取一次就不在，上架回来又在', async () => {
    const a = await admin();
    const beef = a.items.find((i) => i.id === item['黑椒牛仔骨']);
    expect(beef).toMatchObject({ salePeriods: ['lunch', 'dinner'], saleWindows: [], dishId: null });
    expect(a.items.find((i) => i.id === item['陈皮普洱'])).toMatchObject({ salePeriods: null, saleWindows: [{ start: 840, end: 1020 }] });
    expect(a.items.find((i) => i.id === item['没挂档口的菜'])).toBeUndefined();
    // 缺哪几项英文（MU13、MU44：选菜的下拉照它灰着、写「缺英文：去补」）：牛仔骨齐了，班尼迪蛋还没有英文名
    expect(beef!.englishGaps).toEqual([]);
    expect(a.items.find((i) => i.id === item['龙虾班尼迪蛋'])!.englishGaps).toEqual(['英文名']);
    // 午餐的分类：默认只列午餐卖的（牛仔骨）；14:00–17:00 的茶在午餐里；早餐的班尼迪蛋要切到「全部上架的」
    const lunch = emenuDishPool(a, ['lunch']);
    expect(searchDishPool(lunch, '', 'period').map((e) => e.name)).toEqual(['黑椒牛仔骨', '陈皮普洱']);
    expect(searchDishPool(lunch, '', 'all').map((e) => e.name)).toEqual(['黑椒牛仔骨', '龙虾班尼迪蛋', '陈皮普洱']);

    await setShelf(item['龙虾班尼迪蛋']!, false);
    expect((await admin()).items.find((i) => i.id === item['龙虾班尼迪蛋'])).toBeUndefined();
    await setShelf(item['龙虾班尼迪蛋']!, true);
    expect(searchDishPool(emenuDishPool(await admin(), ['breakfast']), '班尼迪', 'period').map((e) => e.key)).toEqual([`i${item['龙虾班尼迪蛋']}`]);
  });
});

test('选了还没配图文的菜：照菜品管理建一道图文', async ({ step }) => {
  await step('名称、英文名、单位照菜品管理；一个规格；记审计；返回的后台数据里已经有这道菜，菜池里换成这道菜', async () => {
    const r = await fromItem(item['黑椒牛仔骨']!);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.created).toBe(true);
    const d = r.body.dishes.find((x) => x.id === r.body.dishId)!;
    expect(d).toMatchObject({ name: '黑椒牛仔骨', nameEn: 'Black Pepper Beef Short Ribs', unit: '例', active: true });
    expect(d.specs).toMatchObject([{ itemId: item['黑椒牛仔骨'], label: '', price: 6800, orderable: true }]);
    expect(r.body.items.find((i) => i.id === item['黑椒牛仔骨'])!.dishId).toBe(r.body.dishId);
    expect(emenuDishPool(r.body, ['lunch']).find((e) => e.name === '黑椒牛仔骨')).toMatchObject({ kind: 'dish', id: r.body.dishId });
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'emenu_saved' AND target_type = 'emenu_dish' AND target_id = ${String(r.body.dishId)}`;
    expect(audit!.n).toBe(1);
  });
  await step('同一道菜再来（没收到结果再点一次）：拿回同一道，不多建', async () => {
    const first = await fromItem(item['陈皮普洱']!);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await fromItem(item['陈皮普洱']!);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ dishId: first.body.dishId, created: false });
    expect(await dishCount(item['陈皮普洱']!)).toBe(1);
  });
  await step('两个窗口同时选同一道菜：只建一道，两边拿到的是同一道', async () => {
    const [a, b] = await Promise.all([fromItem(item['龙虾班尼迪蛋']!), fromItem(item['龙虾班尼迪蛋']!)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.dishId).toBe(b.body.dishId);
    expect([a.body.created, b.body.created].sort()).toEqual([false, true]);
    expect(await dishCount(item['龙虾班尼迪蛋']!)).toBe(1);
  });
  await step('下架的、没挂档口的拒绝；找不到的 404；卡停用了的开回来（菜品理顺第 2 批：「菜品图文」页签取消，没处改回来）', async () => {
    const off = await fromItem(item['没挂档口的菜']!);
    expect(off.status).toBe(422);
    expect(off.body.error?.code).toBe('ITEM_NOT_ON_SHELF');
    expect(off.body.error?.message).toContain('菜品管理');
    expect((await fromItem(99_999_999)).status).toBe(404);

    const dishId = (await admin()).dishes.find((d) => d.name === '陈皮普洱')!;
    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/dishes/${dishId.id}`, {
      name: dishId.name,
      version: dishId.version,
      active: false,
      specs: dishId.specs.map((s) => ({ itemId: s.itemId })),
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    // 停用的卡在菜池里按菜品管理的那道菜列（选得到），选它就开回来，还是原来那一张
    expect(emenuDishPool(await admin(), []).find((e) => e.name === '陈皮普洱')).toMatchObject({ kind: 'item', id: item['陈皮普洱'] });
    const back = await fromItem(item['陈皮普洱']!);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({ dishId: dishId.id, created: false });
    expect(back.body.dishes.find((d) => d.id === dishId.id)).toMatchObject({ active: true });
    expect(await dishCount(item['陈皮普洱']!)).toBe(1);
  });
  await step('没有电子菜单权限的拒绝', async () => {
    const r = await fromItem(item['没挂档口的菜']!, ctx.clerk);
    expect(r.status).toBe(403);
  });
});

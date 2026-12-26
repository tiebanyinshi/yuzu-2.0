// 电子菜单第 E2 批「菜单」（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 6、14 节验收要点，MU1、MU2、MU5、MU25、MU26）：
//   · 建「自助午餐」（自助区 · 中），一键导入：只导自助区中午能卖、英文齐的 SKU；分类就是 SKU 表的分类，一个「板块·分类」都没有；
//     有图的在三菜页、没图的在文字页；英文不齐的不导、进「要处理」；只在空菜单上用；
//   · 补齐英文以后「全部补进」接到同名分类后面；补了照片「要处理」提示换版，换了以后它进了图文页、文字页撤空的删掉；
//   · 几份菜单可以有同名分类，同一份里不行；复制一份分类与页原样；
//   · 平板只看排在最前、管现在这一段的那份菜单；停用了换下一份。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DiningZonesAdmin } from '../src/shared/dining';
import type { DishRow, DishesBoard } from '../src/shared/dishes';
import type { EmenuAdmin, EmenuMenu } from '../src/shared/emenu';
import type { EmenuMenuAdmin, EmenuMenuZone, MenuWork } from '../src/shared/emenu-menus';
import { defaultStudioDoc, type StudioEmenuCatalog, type StudioMenuList } from '../src/shared/studio';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

let ctx: TestContext;
let pad: string;
const item: Record<string, number> = {};

const ALL = ['breakfast', 'lunch', 'dinner', 'supper'];
const board = async () => (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body;
const dishOf = async (name: string): Promise<DishRow> => (await board()).dishes.find((d) => d.name === name)!;
const zoneId = async (name: string) => (await api<DiningZonesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining/zones')).body.zones.find((z) => z.name === name)!.id;
const admin = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
const menus = async () => (await api<{ menus: EmenuMenuAdmin[]; zones: EmenuMenuZone[]; tabletMenuId: number | null }>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu/menus')).body;
const menuOf = async (name: string) => (await menus()).menus.find((m) => m.name === name)!;
const work = async (id: number) => (await api<MenuWork>(ctx.app, ctx.owner, 'GET', `/api/admin/emenu/menus/${id}/work`)).body;
const catsOf = async (menuId: number) => (await admin()).categories.filter((c) => c.menuId === menuId && c.active);
const media = async (name: string, body: Record<string, unknown>) => {
  const d = await dishOf(name);
  const r = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${d.id}/media`, { clientKey: randomUUID(), rev: d.rev, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const create = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/menus', body);
const op = async (menuName: string, what: 'import' | 'fill' | 'swap' | 'copy', extra: Record<string, unknown> = {}) => {
  const m = await menuOf(menuName);
  return api(ctx.app, ctx.owner, 'POST', `/api/admin/emenu/menus/${m.id}/${what}`, { version: m.version, ...extra });
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'padmenu', displayName: '自助平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'padmenu');
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true })).status).toBe(200);
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' });
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '中厨').id;
  for (const [name, area] of [
    ['D1', '大厅'],
    ['Z1', '自助区'],
  ] as const) {
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area, seats: 4 })).status).toBe(200);
  }
  const zid = await zoneId('自助区');
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/dining/zones/${zid}`, { name: '自助区', active: true, buffet: true })).status).toBe(200);
  // SKU 表：分类「餐饮」（小炒肉有图、牛肉面英文不齐）、「酒水」（清炒时蔬没图，借用默认的第二个分类）、早点只卖早餐、红烧肉只在大厅、水吧的默认自助区不能点
  for (const [name, slot, periods] of [
    ['小炒肉', 'restaurant:餐饮', ['lunch', 'dinner']],
    ['牛肉面', 'restaurant:餐饮', ['lunch']],
    ['清炒时蔬', 'restaurant:酒水', ['lunch']],
    ['白粥', 'restaurant:餐饮', ['breakfast']],
    ['红烧肉', 'restaurant:餐饮', ['lunch']],
    ['柠檬茶', 'water:手作饮料', ['all']],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes', {
      clientKey: randomUUID(),
      name,
      category: '餐饮',
      slot,
      stationId,
      prices: { standard: 2800 },
      salePeriods: periods,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    item[name] = r.body.dish.id;
  }
  const pork = await dishOf('红烧肉');
  const fields = { name: pork.name, category: pork.category, slot: 'restaurant:餐饮', stationId: pork.stationId, imageId: null, methods: [], addons: [], combo: [] };
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/dining/dishes/${pork.id}`, { clientKey: randomUUID(), rev: pork.rev, ...fields, zoneIds: [await zoneId('大厅')] })).status).toBe(200);
  const img = (await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/images', { mime: 'image/png', data: PNG })).body.id as number;
  await media('小炒肉', { nameEn: 'Stir-fried Pork', imageId: img });
  await media('清炒时蔬', { nameEn: 'Seasonal Greens' });
  await media('白粥', { nameEn: 'Congee' });
  await media('红烧肉', { nameEn: 'Braised Pork' });
  await media('柠檬茶', { nameEn: 'Lemon Tea' });
  // 牛肉面：写了中文介绍、没有英文 → 英文不齐
  await media('牛肉面', { nameEn: 'Beef Noodles', intro: '现拉的面' });
});
afterAll(async () => ctx?.close());

describe('新建菜单', () => {
  it('至少勾一个时间、一个位置；名字不重', async () => {
    expect((await create({ name: '空', zoneIds: [await zoneId('自助区')], periods: [] })).status).toBe(400);
    expect((await create({ name: '空', periods: ['lunch'] })).body.error.code).toBe('MENU_NO_PLACE');
    const r = await create({ name: '自助午餐', nameEn: 'Buffet Lunch', zoneIds: [await zoneId('自助区')], periods: ['lunch'] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await create({ name: '自助午餐', zoneIds: [await zoneId('自助区')], periods: ['lunch'] })).body.error.code).toBe('MENU_NAME_TAKEN');
  });
});

test('一键导入（MU1、MU25）', async ({ step }) => {
  await step('只导自助区中午能卖、英文齐的；分类照 SKU 表；有图的三菜页、没图的文字页；英文不齐的进要处理', async () => {
    const m = await menuOf('自助午餐');
    const before = await work(m.id);
    expect(before.importable).toBe(2);
    expect(before.blocked).toBe(1);
    const r = await op('自助午餐', 'import');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ dishes: 2, categories: 2, blocked: 1 });
    const cats = await catsOf(m.id);
    expect(cats.map((c) => c.name)).toEqual(['餐饮', '酒水']);
    expect(cats.some((c) => c.name.includes('·'))).toBe(false);
    const cards = new Map((await admin()).dishes.map((d) => [d.id, d.specs[0]!.itemId]));
    const hot = cats.find((c) => c.name === '餐饮')!;
    expect(hot.pages.map((p) => [p.layout, p.dishIds.map((id) => (id === null ? null : cards.get(id)))])).toEqual([['trio_row', [item['小炒肉']]]]);
    const veg = cats.find((c) => c.name === '酒水')!;
    expect(veg.pages.map((p) => [p.layout, p.dishIds.map((id) => (id === null ? null : cards.get(id)))])).toEqual([['list_text', [item['清炒时蔬']]]]);
    const after = await work(m.id);
    expect(after.pending.map((p) => [p.name, p.englishGaps])).toEqual([['牛肉面', ['介绍英文']]]);
    expect(after.todos.filter((t) => t.kind === 'english').map((t) => t.name)).toEqual(['牛肉面']);
    // 只在空菜单上用
    expect((await op('自助午餐', 'import')).body.error.code).toBe('MENU_NOT_EMPTY');
  });
  await step('补齐英文以后「全部补进」接到同名分类后面；再点一次什么都不加', async () => {
    await media('牛肉面', { nameEn: 'Beef Noodles', intro: '现拉的面', introEn: 'Hand-pulled noodles' });
    const m = await menuOf('自助午餐');
    expect((await work(m.id)).pending.map((p) => [p.name, p.englishGaps])).toEqual([['牛肉面', []]]);
    const r = await op('自助午餐', 'fill');
    expect(r.body).toMatchObject({ dishes: 1, categories: 0 });
    const hot = (await catsOf(m.id)).find((c) => c.name === '餐饮')!;
    expect(hot.pages.map((p) => p.layout)).toEqual(['trio_row', 'list_text']);
    expect((await op('自助午餐', 'fill')).body).toMatchObject({ dishes: 0 });
    expect((await work(m.id)).pending).toEqual([]);
  });
  await step('补了照片：要处理提示换版；换了以后进了图文页，撤空的文字页删掉', async () => {
    const img = (await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/images', { mime: 'image/png', data: PNG })).body.id as number;
    await media('清炒时蔬', { nameEn: 'Seasonal Greens', imageId: img });
    const m = await menuOf('自助午餐');
    expect((await work(m.id)).todos.filter((t) => t.kind === 'swap').map((t) => t.name)).toEqual(['清炒时蔬']);
    const r = await op('自助午餐', 'swap', { itemId: item['清炒时蔬'] });
    expect(r.body).toMatchObject({ moved: 1 });
    const veg = (await catsOf(m.id)).find((c) => c.name === '酒水')!;
    expect(veg.pages.map((p) => p.layout)).toEqual(['trio_row']);
    expect((await work(m.id)).todos.filter((t) => t.kind === 'swap')).toEqual([]);
  });
  await step('照「文字陈列」复制的自定义版式也算文字页：补了照片一样提示换版；新起的图文页排在它前面', async () => {
    const m = await menuOf('自助午餐');
    const card = async (name: string) => {
      const r = await api<EmenuAdmin & { dishId: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes/from-item', { itemId: item[name] });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.dishId;
    };
    const [pork, congee] = [await card('红烧肉'), await card('白粥')];
    const added = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { menuId: m.id, name: '手排', sortOrder: 999 });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const cat = async () => (await catsOf(m.id)).find((c) => c.name === '手排')!;
    const laid = await cat();
    const saved = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${laid.id}/pages`, {
      version: laid.version,
      pages: [{ layout: 'var_list_text_u1234abcd', dishIds: [pork, congee] }],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const swaps = async () => (await work(m.id)).todos.filter((t) => t.kind === 'swap').map((t) => t.name);
    expect(await swaps()).toEqual([]);
    const img = (await api(ctx.app, ctx.owner, 'POST', '/api/dining/dishes/images', { mime: 'image/png', data: PNG })).body.id as number;
    await media('红烧肉', { imageId: img });
    expect(await swaps()).toEqual(['红烧肉']);
    expect((await op('自助午餐', 'swap', { itemId: item['红烧肉'] })).body).toMatchObject({ moved: 1 });
    expect((await cat()).pages.map((p) => [p.layout, p.dishIds])).toEqual([
      ['trio_row', [pork]],
      ['var_list_text_u1234abcd', [null, congee]],
    ]);
    expect(await swaps()).toEqual([]);
  });
  await step('版本旧了拒绝（别人刚改过这份菜单）', async () => {
    const m = await menuOf('自助午餐');
    const r = await api(ctx.app, ctx.owner, 'POST', `/api/admin/emenu/menus/${m.id}/fill`, { version: m.version - 1 });
    expect(r.body.error.code).toBe('EMENU_CHANGED');
  });
});

test('几份菜单、复制、平板用哪一份', async ({ step }) => {
  await step('几份菜单可以有同名分类，同一份里不行；复制一份分类与页原样', async () => {
    const r = await create({ name: '大厅全天', zoneIds: [await zoneId('大厅')], periods: ALL });
    expect(r.status).toBe(201);
    expect((await op('大厅全天', 'import')).status).toBe(200);
    const hall = await menuOf('大厅全天');
    const names = (await catsOf(hall.id)).map((c) => c.name);
    // 大厅：白粥（只卖早餐）、红烧肉（只在大厅）、柠檬茶（水吧，大厅能点）也进来了
    expect(names).toEqual(expect.arrayContaining(['餐饮', '酒水', '手作饮料']));
    const dup = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { menuId: hall.id, name: '餐饮' });
    expect(dup.body.error.code).toBe('CATEGORY_NAME_TAKEN');
    const copied = await op('大厅全天', 'copy', { name: '大厅全天二' });
    expect(copied.status, JSON.stringify(copied.body)).toBe(200);
    const a = (await catsOf(hall.id)).map((c) => [c.name, c.pages]);
    const b = (await catsOf(copied.body.id)).map((c) => [c.name, c.pages]);
    expect(b).toEqual(a);
  });
  await step('平板只看排在最前、管现在这一段的那份；停用了换下一份', async () => {
    const all = (await menus()).menus;
    const first = all.find((m) => m.name === '大厅全天')!;
    // 让「大厅全天」排在最前（自助午餐只管中午，大厅全天管全天，任何时候都轮得到它）
    const upd = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/menus/${first.id}`, { ...first, sortOrder: -100 });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    expect((await menus()).tabletMenuId).toBe(first.id);
    const seen = async () => (await api<EmenuMenu>(ctx.app, pad, 'GET', '/api/emenu/menu')).body;
    const hallCats = (await catsOf(first.id)).map((c) => c.id).sort();
    const shown = (await seen()).categories.map((c) => c.id);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((id) => hallCats.includes(id))).toBe(true);
    // 自助午餐的分类一个都没有
    const buffetCats = (await catsOf((await menuOf('自助午餐')).id)).map((c) => c.id);
    expect(shown.some((id) => buffetCats.includes(id))).toBe(false);
    // 停用以后：轮到下一份
    const now = await menuOf('大厅全天');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/menus/${now.id}`, { ...now, active: false })).status).toBe(200);
    expect((await menus()).tabletMenuId).not.toBe(now.id);
  });
  await step('工作台画布顶上按菜单切换（MU34）：列出本店的菜单；选哪一份看哪一份的分类，不选看平板现在用的', async () => {
    const list = (await api<StudioMenuList>(ctx.app, ctx.owner, 'GET', '/api/studio/emenu/menus')).body;
    expect(list.menus.map((m) => m.name)).toEqual(expect.arrayContaining(['自助午餐', '大厅全天', '大厅全天二']));
    expect(list.tabletMenuId).toBe((await menus()).tabletMenuId);
    for (const name of ['大厅全天', '自助午餐']) {
      const m = await menuOf(name);
      const want = (await catsOf(m.id)).map((c) => c.id).sort();
      const r = await api<EmenuMenu>(ctx.app, ctx.owner, 'GET', `/api/studio/emenu/menu?period=all&menu=${m.id}`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.categories.map((c) => c.id).sort()).toEqual(want);
      const cat = await api<StudioEmenuCatalog>(ctx.app, ctx.owner, 'GET', `/api/studio/emenu/catalog?menu=${m.id}`);
      expect(cat.body.categories.map((c) => c.id).sort()).toEqual(want);
    }
    const plain = await api<EmenuMenu>(ctx.app, ctx.owner, 'GET', '/api/studio/emenu/menu?period=all');
    const tablet = (await catsOf(list.tabletMenuId!)).map((c) => c.id).sort();
    expect(plain.body.categories.map((c) => c.id).sort()).toEqual(tablet);
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/studio/emenu/menu?menu=999999')).status).toBe(404);
  });
});

test('工作台预览的条件（设计师 2026-12-17，docs/EMENU_STUDIO_1217.md）', async ({ step }) => {
  const code = (await api<{ code: string }>(ctx.app, ctx.owner, 'POST', '/api/studio/emenu/preview-code', { doc: defaultStudioDoc('emenu') })).body.code;
  const seen = async (query: string, who = ctx.owner) => {
    const r = await api<EmenuMenu>(ctx.app, who, 'GET', `/api/studio/preview/${code}/menu${query}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const specOf = (m: EmenuMenu, name: string) =>
    m.categories
      .flatMap((c) => c.pages.flatMap((p) => p.dishes))
      .flatMap((d) => d?.specs ?? [])
      .find((s) => s.itemId === item[name])!;
  await step('下拉里带上各餐段与每份菜单管哪几餐', async () => {
    const list = (await api<StudioMenuList>(ctx.app, ctx.owner, 'GET', '/api/studio/emenu/menus')).body;
    expect(list.meals!.map((p) => [p.key, p.name, p.start, p.end])).toEqual([
      ['breakfast', '早餐', 360, 630],
      ['lunch', '午餐', 660, 870],
      ['dinner', '晚餐', 1020, 1260],
      ['supper', '夜宵', 1320, 120],
    ]);
    expect(list.menus.find((m) => m.name === '自助午餐')!.periods).toEqual(['lunch']);
  });
  await step('选哪份看哪份（停用的也行）；照这个时间：不在出餐时间的灰、写几点开卖', async () => {
    const hall = await menuOf('大厅全天');
    expect(hall.active).toBe(false);
    const noon = await seen(`?menu=${hall.id}&at=12:00&dishes=live`);
    expect(noon.menuId).toBe(hall.id);
    expect(noon.meal).toBe('lunch');
    expect(specOf(noon, '白粥')).toMatchObject({ state: 'closed', opensAt: 360 });
    expect(specOf(noon, '小炒肉').state).toBe('ok');
    const morning = await seen(`?menu=${hall.id}&at=08:00&dishes=live`);
    expect(morning.meal).toBe('breakfast');
    expect(specOf(morning, '白粥').state).toBe('ok');
    expect(specOf(morning, '小炒肉')).toMatchObject({ state: 'closed', opensAt: 660 });
  });
  await step('全部能点：同一个时间每个规格都能点、不限量；不写 dishes 默认就是', async () => {
    const hall = await menuOf('大厅全天');
    for (const q of [`?menu=${hall.id}&at=08:00&dishes=all`, `?menu=${hall.id}&at=08:00`]) {
      const all = await seen(q);
      const specs = all.categories.flatMap((c) => c.pages.flatMap((p) => p.dishes)).flatMap((d) => d?.specs ?? []);
      expect(specs.length).toBeGreaterThan(0);
      expect(specs.every((s) => s.state === 'ok' && s.remaining === null && s.opensAt === undefined)).toBe(true);
    }
  });
  await step('按时间自动：与选桌页同一个口径，两餐之间算下一餐', async () => {
    const list = (await api<StudioMenuList>(ctx.app, ctx.owner, 'GET', '/api/studio/emenu/menus')).body;
    const firstFor = (meal: string) => list.menus.find((m) => m.active && m.periods!.includes(meal as never))!.id;
    expect((await seen('?at=12:00')).menuId).toBe(firstFor('lunch'));
    expect((await seen('?at=08:00')).menuId).toBe(firstFor('breakfast'));
    // 15:30 在午餐与晚餐之间：算晚餐（自助午餐只管中午，轮不到）
    expect((await seen('?at=15:30')).menuId).toBe(firstFor('dinner'));
    expect((await seen('?at=15:30')).menuId).toBe((await menuOf('大厅全天二')).id);
    // 现在：不写时间也取得到
    await seen('');
  });
  await step('预览页里换条件（第二步）：平板账号凭码取得到能选的菜单与餐段，与工作台弹窗里的一样', async () => {
    const studio = (await api<StudioMenuList>(ctx.app, ctx.owner, 'GET', '/api/studio/emenu/menus')).body;
    // 平板账号没有工作台的权限：工作台那个接口拿不到，所以凭码另给一个
    expect((await api(ctx.app, pad, 'GET', '/api/studio/emenu/menus')).status).toBe(403);
    const viaCode = await api<StudioMenuList>(ctx.app, pad, 'GET', `/api/studio/preview/${code}/menus`);
    expect(viaCode.status, JSON.stringify(viaCode.body)).toBe(200);
    expect(viaCode.body).toEqual(studio);
    expect(viaCode.body.menus.some((m) => !m.active)).toBe(true);
  });
  await step('平板账号凭码也能看；码过期、菜单不是本店的、时间写错拒绝；平板的实时接口不认这些条件', async () => {
    expect((await seen('?at=12:00', pad)).meal).toBe('lunch');
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${code}/menu?menu=999999`)).status).toBe(404);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${code}/menu?at=25:00`)).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${code}/menu?dishes=some`)).status).toBe(400);
    const live = (await api<EmenuMenu>(ctx.app, pad, 'GET', '/api/emenu/menu')).body;
    const tried = await api<EmenuMenu>(ctx.app, pad, 'GET', `/api/emenu/menu?at=03:00&dishes=all`);
    expect(tried.status).toBe(200);
    expect([tried.body.menuId, tried.body.meal]).toEqual([live.menuId, live.meal]);
    const mpCode = (await api<{ code: string }>(ctx.app, ctx.owner, 'POST', '/api/studio/mp/preview-code', { doc: defaultStudioDoc('mp') })).body.code;
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${mpCode}/menu`)).status).toBe(404);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${mpCode}/menus`)).status).toBe(404);
    await ctx.sql`UPDATE studio_preview_codes SET expires_at = now() - interval '1 minute' WHERE code = ${code}`;
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${code}/menu`)).status).toBe(404);
    expect((await api(ctx.app, pad, 'GET', `/api/studio/preview/${code}/menus`)).status).toBe(404);
  });
});

describe('第二家店（#603 安全审查 P1：菜单按店分）', () => {
  it('别家店看不到、改不了本店的菜单与分类；还没建菜单的店，平板照旧用本店那一份（只读）', async () => {
    const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '菜单测试有限公司', taxNo: '91440300MA5XXXXXX7' });
    expect(entity.status, JSON.stringify(entity.body)).toBe(201);
    const store = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'MT', name: '菜单测试店', entityId: entity.body.id });
    expect(store.status, JSON.stringify(store.body)).toBe(201);
    const mine = await menuOf('自助午餐');
    const hq = await menus();
    const hqCat = (await catsOf(mine.id))[0]!;
    const hqCode = (await api<{ code: string }>(ctx.app, ctx.owner, 'POST', '/api/studio/emenu/preview-code', { doc: defaultStudioDoc('emenu') })).body.code;
    const hqMpCode = (await api<{ code: string }>(ctx.app, ctx.owner, 'POST', '/api/studio/mp/preview-code', { doc: defaultStudioDoc('mp') })).body.code;
    // 凭码取整份草稿：本店取得到（平板菜单、小程序都是）
    for (const c of [hqCode, hqMpCode]) expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${c}`)).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: store.body.id })).status).toBe(200);
    try {
      const there = await menus();
      expect(there.menus).toEqual([]);
      expect((await admin()).categories).toEqual([]);
      // 拿本店菜单、分类的编号来改：当不存在
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/menus/${mine.id}`, { ...mine, name: '改别家的' })).status).toBe(404);
      for (const what of ['copy', 'import', 'fill', 'swap'])
        expect((await api(ctx.app, ctx.owner, 'POST', `/api/admin/emenu/menus/${mine.id}/${what}`, { version: mine.version, name: '偷一份', itemId: item['小炒肉'] })).status).toBe(404);
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/admin/emenu/menus/${mine.id}/work`)).status).toBe(404);
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${hqCat.id}`, { name: '改名', version: hqCat.version })).status).toBe(404);
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${hqCat.id}/pages`, { version: hqCat.version, pages: [] })).status).toBe(404);
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { menuId: mine.id, name: '塞进别家' })).status).toBe(404);
      // 工作台：别家店的菜单不在下拉里，拿编号来看也当不存在
      expect((await api<StudioMenuList>(ctx.app, ctx.owner, 'GET', '/api/studio/emenu/menus')).body.menus).toEqual([]);
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/emenu/menu?menu=${mine.id}`)).status).toBe(404);
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/emenu/catalog?menu=${mine.id}`)).status).toBe(404);
      // 工作台预览（2026-12-17）：本店的预览码在别家店取不到菜单
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${hqCode}/menu`)).status).toBe(404);
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${hqCode}/menus`)).status).toBe(404);
      // 整份草稿也一样（没发布的版面不给别家店看）：平板菜单、小程序的码都当不存在
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${hqCode}`)).status).toBe(404);
      expect((await api(ctx.app, ctx.owner, 'GET', `/api/studio/preview/${hqMpCode}`)).status).toBe(404);
      // 平板：这家店还没建菜单，照旧用本店那一份
      expect(there.tabletMenuId).toBe(hq.tabletMenuId);
      // 这家店建了自己的菜单（同名也行）以后，平板用自己的
      expect((await create({ name: '自助午餐', allZones: true, rooms: true, periods: ALL })).status).toBe(201);
      const own = await menus();
      expect(own.menus.map((m) => m.name)).toEqual(['自助午餐']);
      expect(own.tabletMenuId).toBe(own.menus[0]!.id);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/auth/store', { storeId: 1 })).status).toBe(200);
    }
    expect((await menuOf('自助午餐')).id).toBe(mine.id);
    expect((await catsOf(mine.id))[0]!.name).toBe(hqCat.name);
  });
});

describe('一份启用的菜单都没有时（#603 CI 浏览器验收发现）', () => {
  it('不带菜单新建分类：不落进停用的菜单，用（或建）一份启用的「现在的菜单」，平板看得到', async () => {
    for (const m of (await menus()).menus.filter((x) => x.active)) {
      expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/menus/${m.id}`, { ...m, active: false })).status).toBe(200);
    }
    expect((await menus()).tabletMenuId).toBeNull();
    const r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '没带菜单的' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const cat = r.body.categories.find((c) => c.name === '没带菜单的')!;
    const now = await menus();
    const home = now.menus.find((m) => m.id === cat.menuId)!;
    expect([home.name, home.active]).toEqual(['现在的菜单', true]);
    expect(now.tabletMenuId).toBe(home.id);
  });
});

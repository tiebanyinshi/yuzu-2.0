// 菜品理顺第 2 批（店主 2026-12-13 LS3、LS10、LS11，docs/DISH_UNIFY.md 第 4 节，迁移 929）：
//   · 平板上的图文存在菜品上；有「维护电子菜单」、没有这一处菜品权限的（设计师）只改图文——单位、上下架改不了（平板菜名 2026-12-14 起能改，MU17）；
//   · 平板读菜品上的那一份；版面「位置」搜到的菜没有卡的建一张、再选一次返回同一张，下架的不能选；「待上平板」把哪一页都没排的也排进去；
//   · 升级搬数据：以电子菜单为准，改了哪几道记一张清单，几个收银项目合成的卡不把卡名写到第一个规格的菜上。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import type { DishesBoard, DishMediaMoved } from '../src/shared/dishes';
import type { EmenuAdmin, EmenuMenu } from '../src/shared/emenu';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

let ctx: TestContext;
let designer: string;
let pad: string;
let stationId = 0;
const item: Record<string, number> = {};

const board = async (cookie = ctx.owner) => (await api<DishesBoard>(ctx.app, cookie, 'GET', '/api/dining/dishes')).body;
const dishRow = async (id: number) => (await board()).dishes.find((d) => d.id === id)!;
const media = async (cookie: string, id: number, body: Record<string, unknown>, clientKey: string = randomUUID()) =>
  api(ctx.app, cookie, 'POST', `/api/dining/dishes/${id}/media`, { clientKey, rev: (await dishRow(id)).rev, ...body });
const admin = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
// 版面里选了还没上平板的菜：建一张卡（#514 的接口；菜品理顺第 2 批起卡只有名称与规格）
const card = (cookie: string, itemId: number) =>
  api<EmenuAdmin & { dishId: number; created: boolean; error?: { code: string } }>(ctx.app, cookie, 'POST', '/api/admin/emenu/dishes/from-item', { itemId });

beforeAll(async () => {
  ctx = await setup();
  for (const [name, price] of [
    ['清蒸鲈鱼', 6800],
    ['白灼菜心', 2800],
    ['陈皮普洱', 6800],
  ] as const) {
    item[name] = await addItem(ctx, { name, category: '午餐', price });
  }
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '厨房' });
  stationId = st.body.stations.find((s: { name: string }) => s.name === '厨房').id;
  await mapItems(
    ctx,
    Object.values(item).map((id) => ({ id, stationId })),
  );
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
  // 设计师：岗位上加「维护电子菜单」，没有菜品维护权限
  await createStaff(ctx.sql, { username: 'artist', displayName: '设计师', role: 'designer', password: PASSWORD, mustChangePassword: false });
  const m = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/permissions')).body;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/permissions', { roles: { designer: [...m.effective.designer, 'emenu.manage'] } })).status).toBe(200);
  designer = await login(ctx.app, 'artist');
  await createStaff(ctx.sql, { username: 'pad1', displayName: '一号桌平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'pad1');
});

afterAll(async () => {
  await ctx?.close();
});

test('只改图文（LS3）', async ({ step }) => {
  await step('设计师看得到菜品表，能改英文、介绍、图片、平板菜名；单位、上下架改不了；菜品维护的都能改', async () => {
    const fish = item['清蒸鲈鱼']!;
    expect((await api(ctx.app, designer, 'GET', '/api/dining/dishes')).status).toBe(200);
    const img = (await api(ctx.app, designer, 'POST', '/api/dining/dishes/images', { mime: 'image/png', data: PNG })).body.id as number;
    expect(img).toBeGreaterThan(0);
    const ok = await media(designer, fish, { nameEn: 'Steamed Sea Bass', intro: '现杀现蒸。', introEn: 'Steamed to order.', attrs: ['微辣'], imageId: img });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    let d = await dishRow(fish);
    expect([d.nameEn, d.media.intro, d.media.introEn, d.media.attrs, d.imageId]).toEqual(['Steamed Sea Bass', '现杀现蒸。', 'Steamed to order.', ['微辣'], img]);
    // 单位：要菜品维护权限（MU33 起在菜品编辑里改）；平板菜名 2026-12-14 起设计师能改（docs/EMENU_MENUS.md 第 3 节、MU17）
    const unit = await media(designer, fish, { ...mediaOf(d), unit: '条' });
    expect(unit.status).toBe(403);
    expect(unit.body.error.message).toContain('单位');
    expect((await media(designer, fish, { ...mediaOf(d), menuName: '鲈鱼' })).status).toBe(200);
    d = await dishRow(fish);
    expect(d.media.menuName).toBe('鲈鱼');
    // 上下架、改价、改名（菜品编辑）、删除照旧不行：直接调接口也拒绝
    expect((await api(ctx.app, designer, 'POST', `/api/dining/dishes/${fish}/active`, { clientKey: randomUUID(), active: false, rev: d.rev })).status).toBe(403);
    const price = { clientKey: randomUUID(), prices: [{ tier: 'standard', price: 100 }], expected: d.prices, rev: d.rev, reason: '设计师试改价' };
    expect((await api(ctx.app, designer, 'POST', `/api/dining/dishes/${fish}/price`, price)).status).toBe(403);
    expect((await api(ctx.app, designer, 'PUT', `/api/dining/dishes/${fish}`, { clientKey: randomUUID(), rev: d.rev, name: '改个名' })).status).toBe(403);
    expect((await api(ctx.app, designer, 'POST', `/api/dining/dishes/${fish}/delete`, { clientKey: randomUUID(), rev: d.rev })).status).toBe(403);
    // 店主（有菜品维护权限）都能改
    const all = await media(ctx.owner, fish, { ...mediaOf(d), menuName: '招牌鲈鱼', unit: '条' });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    d = await dishRow(fish);
    expect([d.media.menuName, d.unit, d.nameEn]).toEqual(['招牌鲈鱼', '条', 'Steamed Sea Bass']);
    // 设计师原样带着平板菜名、单位保存（没改它们）：照常
    expect((await media(designer, fish, { ...mediaOf(d), taglineEn: 'Signature' })).status).toBe(200);
    // 没有任何权限的：拒绝
    expect((await media(ctx.clerk, fish, mediaOf(d))).status).toBe(403);
  });
  await step('同一个操作编号原样重提只生效一次；内容不一样拒绝；版本旧了拒绝', async () => {
    const veg = item['白灼菜心']!;
    const key = randomUUID();
    const rev = (await dishRow(veg)).rev;
    const body = { clientKey: key, rev, intro: '清甜。' };
    const first = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${veg}/media`, body);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.replayed).toBe(false);
    const again = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${veg}/media`, body);
    expect([again.status, again.body.replayed]).toEqual([200, true]);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${veg}/media`, { ...body, intro: '别的' })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    const stale = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${veg}/media`, { clientKey: randomUUID(), rev, intro: '晚到的' });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    // 设计师也能查回、作废自己这一类的操作编号
    expect((await api(ctx.app, designer, 'GET', `/api/dining/dishes/ops/${key}?type=media`)).status).toBe(200);
    const gone = randomUUID();
    expect((await api(ctx.app, designer, 'POST', `/api/dining/dishes/ops/${gone}/abandon`, { type: 'media', itemId: veg })).status).toBe(200);
    expect((await api(ctx.app, designer, 'POST', `/api/dining/dishes/${veg}/media`, { clientKey: gone, rev: (await dishRow(veg)).rev })).body.error.code).toBe('OP_ABANDONED');
  });
});

test('电子菜单从菜品里选（LS11）', async ({ step }) => {
  await step('位置里选菜：没有卡的建一张，再选一次返回同一张；下架的不能选；要「维护电子菜单」', async () => {
    const fish = item['清蒸鲈鱼']!;
    const first = await card(designer, fish);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const id = first.body.dishId;
    expect(first.body.created).toBe(true);
    expect(first.body.dishes.find((d) => d.id === id)!.specs.map((s) => s.itemId)).toEqual([fish]);
    expect((await card(designer, fish)).body).toMatchObject({ dishId: id, created: false });
    // 卡上不存图文：英文名、单位、图都读菜上的
    const [raw] = await ctx.sql<{ nameEn: string; imageId: number | null }[]>`SELECT name_en, image_id FROM emenu_dishes WHERE id = ${id}`;
    expect(raw).toEqual({ nameEn: '', imageId: null });
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM emenu_dish_specs WHERE item_id = ${fish}`;
    expect(n!.n).toBe(1);
    // 选菜的列表带编码与小图
    const option = first.body.items.find((i) => i.id === fish)!;
    expect(option.dishId).toBe(id);
    expect(option.imageUrl).toMatch(/^\/api\/emenu\/images\/\d+$/);
    // 下架的菜
    const tea = await dishRow(item['陈皮普洱']!);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${tea.id}/active`, { clientKey: randomUUID(), active: false, rev: tea.rev })).status).toBe(200);
    const off = await card(designer, tea.id);
    expect([off.status, off.body.error?.code]).toEqual([422, 'ITEM_NOT_ON_SHELF']);
    expect((await card(ctx.clerk, fish)).status).toBe(403);
  });
  await step('平板读菜品上的图文：单规格的卡显示平板菜名、介绍；菜品里改了平板跟着变', async () => {
    const fish = item['清蒸鲈鱼']!;
    const cardId = (await card(ctx.owner, fish)).body.dishId;
    let r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '午餐' });
    const c = r.body.categories.find((x) => x.name === '午餐')!;
    r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${c.id}/pages`, { version: c.version, pages: [{ layout: 'duo_row', dishIds: [cardId] }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: (await admin()).rulesRev, enabled: true })).status).toBe(200);
    const onMenu = async () =>
      (await api<EmenuMenu>(ctx.app, pad, 'GET', '/api/emenu/menu')).body.categories
        .flatMap((x) => x.pages)
        .flatMap((p) => p.dishes)
        .find((d) => d?.id === cardId)!;
    let d = await onMenu();
    expect([d.name, d.nameEn, d.description, d.unit, d.taglineEn]).toEqual(['招牌鲈鱼', 'Steamed Sea Bass', '现杀现蒸。', '条', 'Signature']);
    expect(d.imageUrl).toMatch(/^\/api\/emenu\/images\/\d+$/);
    const row = await dishRow(fish);
    expect((await media(ctx.owner, fish, { ...mediaOf(row), menuName: '', intro: '改过的介绍' })).status).toBe(200);
    d = await onMenu();
    expect([d.name, d.description]).toEqual(['清蒸鲈鱼', '改过的介绍']);
  });
  await step('待上平板：还没有卡的建卡，有卡却哪一页都没排的也排进去；排好的页不动，再点一次什么都不加', async () => {
    const veg = item['白灼菜心']!;
    const idle = (await card(ctx.owner, veg)).body.dishId;
    const before = await admin();
    const lunch = before.categories.find((x) => x.name === '午餐')!;
    const r = await api<EmenuAdmin & { draft: { dishes: number } }>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/draft');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.draft.dishes).toBe(1);
    const placed = r.body.categories.flatMap((x) => x.pages.flatMap((p) => p.dishIds));
    expect(placed).toContain(idle);
    // 排好的页原样留在前面，新排的接在后面
    expect(r.body.categories.find((x) => x.id === lunch.id)!.pages.slice(0, lunch.pages.length)).toEqual(lunch.pages);
    expect((await api<{ draft: { dishes: number } }>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/draft')).body.draft.dishes).toBe(0);
  });
});

describe('升级搬数据（迁移 929，LS10）', () => {
  it('以电子菜单为准：平板菜名、英文、单位、小字、介绍搬到第一个规格的菜上，改了的列清单；合成的卡不写卡名', async () => {
    // 照迁移文件里搬数据的那一段原样再跑一遍（升级时跑的就是它）
    const file = readFileSync(new URL('../src/server/migrations/929_dish_media.sql', import.meta.url), 'utf8');
    const move = file.slice(file.indexOf('-- 搬数据'), file.indexOf('DO $$'));
    const made: Record<string, number> = {};
    for (const name of ['椒盐虾', '红烧肉（大份）', '红烧肉（小份）']) {
      made[name] = await addItem(ctx, { name, category: '午餐', price: 5800 });
    }
    await mapItems(
      ctx,
      Object.values(made).map((id) => ({ id, stationId })),
    );
    await ctx.sql`UPDATE service_items SET dish_name_en = 'Old Shrimp', dish_unit = '份' WHERE id = ${made['椒盐虾']!}`;
    // 升级前的电子菜单：图文在卡上
    const [shrimp] = await ctx.sql<{ id: number }[]>`
      INSERT INTO emenu_dishes (name, name_en, unit, tagline, description, attrs, created_by, updated_by)
      VALUES ('招牌椒盐虾', 'Salt & Pepper Shrimp', '盘', '招牌', '现炸。', '{香,脆}', ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`;
    await ctx.sql`INSERT INTO emenu_dish_specs (dish_id, item_id) VALUES (${shrimp!.id}, ${made['椒盐虾']!})`;
    const [pork] = await ctx.sql<{ id: number }[]>`
      INSERT INTO emenu_dishes (name, tagline, created_by, updated_by) VALUES ('红烧肉', '慢炖', ${ctx.ownerId}, ${ctx.ownerId}) RETURNING id`;
    await ctx.sql`INSERT INTO emenu_dish_specs (dish_id, item_id, label, sort_no) VALUES (${pork!.id}, ${made['红烧肉（大份）']!}, '大份', 0), (${pork!.id}, ${made['红烧肉（小份）']!}, '小份', 1)`;
    await ctx.sql`DELETE FROM settings WHERE key = 'dish_media_moved'`;
    await ctx.sql.unsafe(move);

    const rows = await ctx.sql<{ id: number; menuName: string; nameEn: string; unit: string; tagline: string; intro: string; attrs: string[] }[]>`
      SELECT id, dish_menu_name AS menu_name, dish_name_en AS name_en, dish_unit AS unit, dish_tagline AS tagline, dish_intro AS intro, dish_attrs AS attrs
      FROM service_items WHERE id IN ${ctx.sql(Object.values(made))}`;
    const of = (name: string) => rows.find((x) => Number(x.id) === made[name])!;
    expect(of('椒盐虾')).toMatchObject({ menuName: '招牌椒盐虾', nameEn: 'Salt & Pepper Shrimp', unit: '盘', tagline: '招牌', intro: '现炸。', attrs: ['香', '脆'] });
    expect(of('红烧肉（大份）')).toMatchObject({ menuName: '', tagline: '慢炖' });
    expect(of('红烧肉（小份）')).toMatchObject({ menuName: '', tagline: '' });

    const moved = (await api<{ moved: DishMediaMoved }>(ctx.app, designer, 'GET', '/api/dining/dishes/media-moved')).body.moved;
    expect(moved.moved.find((x) => x.itemId === made['椒盐虾'])).toEqual({ itemId: made['椒盐虾'], name: '椒盐虾', emenuName: '招牌椒盐虾', fields: ['平板菜名', '英文名', '单位'] });
    expect(moved.moved.find((x) => x.itemId === made['红烧肉（大份）'])).toBeUndefined();
    expect(moved.combined).toContainEqual({ emenuName: '红烧肉', items: ['红烧肉（大份）', '红烧肉（小份）'] });
    // 后台的卡（平板读的）：合成的卡照旧显示卡名
    expect((await admin()).dishes.find((x) => x.id === Number(pork!.id))!.name).toBe('红烧肉');
  });
});

/** 一道菜现在的图文（整份保存时原样带上） */
function mediaOf(d: DishesBoard['dishes'][number]) {
  return {
    menuName: d.media.menuName,
    nameEn: d.nameEn ?? '',
    unit: d.unit ?? '',
    unitEn: d.media.unitEn,
    tagline: d.media.tagline,
    taglineEn: d.media.taglineEn,
    intro: d.media.intro,
    introEn: d.media.introEn,
    attrs: d.media.attrs,
    attrsEn: d.media.attrsEn,
    imageId: d.imageId,
    detailImageId: d.media.detailImageId,
  };
}

// 8.0.10 点餐系统 · 平板电子菜单（docs/EMENU.md）：岗位「点餐平板」与开关、后台编排（菜品图文、分类、版面、设置、图片、初稿）、
// 平板上的菜单与状态（售罄、下架、时段）、手牌与桌号的输入、点单密码、下单（与点单页同一条挂账路径）、结果待确认、并发与自检。
// 全部是合成数据。

import { minuteOfDay } from '../src/shared/business-date';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_EMENU_RULES, type EmenuAdmin, type EmenuMenu } from '../src/shared/emenu';
import type { StudioEmenuCatalog } from '../src/shared/studio';
import { DEFAULT_MEAL_PERIODS } from '../src/shared/dining-meals';
import type { DishesBoard } from '../src/shared/dishes';
import { resetLoginThrottle } from '../src/server/auth/lockout';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, addItem } from './desk-kit';

/** 1×1 的 PNG */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
/** 另一张 1×1 的 PNG（内容不同） */
const PNG2 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let ctx: TestContext;
let pad: string;
let cook: string;
let padId = 0;
let cookId = 0;
let clerkPin = '';
const item: Record<string, number> = {};
const dish: Record<string, number> = {};
const cat: Record<string, number> = {};
const visit: Record<string, number> = {};

const admin = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
/** 菜品管理里这道菜的平板图文（菜品理顺第 2 批：图文存在菜品上，平板读菜品）；整份保存，没给的项是空的 */
const media = async (itemId: number, body: Record<string, unknown>) => {
  const rev = (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body.dishes.find((d) => d.id === itemId)!.rev;
  const r = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${itemId}/media`, { clientKey: randomUUID(), rev, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const menu = async (cookie = pad) => (await api<EmenuMenu>(ctx.app, cookie, 'GET', '/api/emenu/menu')).body;
const rules = async (patch: Record<string, unknown>) => {
  const rev = (await admin()).rulesRev;
  return api(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev, ...patch });
};
const enter = async (code: string, zone: 'male' | 'female' = 'male') => {
  const v = await checkinTag(ctx, code, { zone });
  visit[code] = v.id;
  return visit[code]!;
};
interface OrderOpts {
  key?: string;
  tag?: string;
  visitId?: number;
  table?: string;
  guests?: number;
  avoid?: string[];
  serve?: string | null;
  customNote?: string;
  pin?: string;
  cookie?: string;
}
const order = (lines: { itemId: number; quantity: number; note?: string }[], expectedTotal: number, o: OrderOpts = {}) =>
  api(ctx.app, o.cookie ?? pad, 'POST', '/api/emenu/orders', {
    clientKey: o.key ?? randomUUID(),
    visitId: o.visitId ?? visit[o.tag ?? 'A8001'],
    tagCode: o.tag ?? 'A8001',
    tableName: o.table ?? 'A01',
    guests: o.guests ?? 2,
    lines,
    avoid: o.avoid ?? [],
    serve: o.serve ?? null,
    customNote: o.customNote ?? '',
    expectedTotal,
    pin: o.pin ?? clerkPin,
  });
const pinFor = async (staffId: number) => {
  const r = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${staffId}/order-pin`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.pin as string;
};
/** 一定不对的点单密码：与给出的几个都不同 */
const wrongPin = (...taken: string[]) => {
  for (let n = 100001; ; n += 7) {
    const p = String(n);
    if (!taken.some((t) => t.slice(0, 3) === p.slice(0, 3))) return p;
  }
};
const dishLinesOf = async (visitId: number) =>
  ctx.sql<{ name: string; quantity: number; amount: number; postedBy: number; status: string; deliverTo: string | null; note: string | null; orderNote: string | null }[]>`
    SELECT l.name, l.quantity, l.amount, l.posted_by, l.status, k.deliver_to, k.note, k.order_note
    FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id LEFT JOIN kitchen_items k ON k.bill_line_id = l.id
    WHERE v.id = ${visitId} AND l.source = 'dining' ORDER BY l.id`;

beforeAll(async () => {
  ctx = await setup();
  padId = await createStaff(ctx.sql, { username: 'pad1', displayName: '一号桌平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  cookId = await createStaff(ctx.sql, { username: 'cook', displayName: '后厨', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'pad1');
  cook = await login(ctx.app, 'cook');
  for (const prefix of ['A', 'B']) {
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix, from: 8001, to: 8012, width: 4, zone: 'male' })).status).toBe(200);
  }
  for (const [name, category, price] of [
    ['砂锅焗溪鳗（大份）', '中式午餐', 8800],
    ['砂锅焗溪鳗（小份）', '中式午餐', 4800],
    ['龙虾班尼迪蛋', '西式午餐', 4200],
    ['华夫牛角', '西式午餐', 3800],
    ['小梦若奇白葡萄酒', '酒水', 28800],
    ['搓澡', '洗浴', 6800],
  ] as const) {
    item[name] = await addItem(ctx, { name, category, price });
  }
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '厨房' });
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '厨房').id;
  const kitchen = Object.entries(item)
    .filter(([n]) => n !== '搓澡')
    .map(([, id]) => ({ id, stationId }));
  await mapItems(ctx, kitchen);
  await enter('A8001');
  clerkPin = await pinFor(ctx.clerkId);
});
afterAll(async () => ctx.close());
beforeEach(() => resetLoginThrottle());

describe('岗位「点餐平板」与开关', () => {
  it('平板账号只有「打开平板点餐」：门店系统别的接口都拒绝；不能带职责', async () => {
    const me = await api(ctx.app, pad, 'GET', '/api/auth/me');
    expect(me.body.staff.role).toBe('tablet');
    // 8.1.17（BW3）：「点餐平板」另有三个出品口的下单权限（平板下单按出品口核对），没有门店系统别的入口
    expect(me.body.permissions).toEqual(['emenu.view', 'dining.orderRestaurant', 'dining.orderWater', 'dining.orderFruit']);
    expect(me.body.emenu).toBe(false);
    for (const url of ['/api/frontdesk/board', '/api/members?q=1', '/api/dining/menu', '/api/kitchen', '/api/admin/emenu', '/api/catalog', '/api/staff']) {
      expect((await api(ctx.app, pad, 'GET', url)).status, url).toBe(403);
    }
    expect((await api(ctx.app, pad, 'POST', '/api/auth/order-pin')).status).toBe(403);
    expect((await api(ctx.app, pad, 'PUT', '/api/admin/emenu/rules', { enabled: true })).status).toBe(403);
    const withDuty = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'pad2', displayName: '二号', role: 'tablet', duties: ['stock'] });
    expect(withDuty.status).toBe(422);
    expect(withDuty.body.error.code).toBe('DUTY_CONFLICT');
    const ok = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username: 'pad2', displayName: '二号', role: 'tablet' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('默认关着：菜单 enabled=false，找客人、核对桌号、下单都拒绝；开了平板点餐、没开餐饮功能也不行', async () => {
    expect((await menu()).enabled).toBe(false);
    for (const r of [
      await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=8001'),
      await api(ctx.app, pad, 'GET', '/api/emenu/table?table=1'),
      await order([{ itemId: item['华夫牛角']!, quantity: 1 }], 3800),
    ]) {
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('EMENU_DISABLED');
    }
    // 这份用例大部分走的是「要点单密码」的那一套（8.0.15 起默认不要，见最后「不要点单密码」一段）
    expect((await rules({ enabled: true, requirePin: true })).status).toBe(200);
    expect((await menu()).enabled).toBe(false);
    expect((await admin()).diningEnabled).toBe(false);
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=8001')).body.error.code).toBe('EMENU_DISABLED');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
    expect((await menu()).enabled).toBe(true);
    expect((await api(ctx.app, pad, 'GET', '/api/auth/me')).body.emenu).toBe(true);
  });
});

describe('后台「电子菜单」', () => {
  it('图片：按内容去重、认文件头；平板账号传不了、看得了', async () => {
    const a = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', { mime: 'image/png', data: PNG });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.url).toBe(`/api/emenu/images/${a.body.id}`);
    const again = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', { mime: 'image/png', data: PNG });
    expect(again.body.id).toBe(a.body.id);
    const fake = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', { mime: 'image/jpeg', data: PNG });
    expect(fake.status).toBe(422);
    expect(fake.body.error.code).toBe('IMAGE_INVALID');
    expect((await api(ctx.app, pad, 'POST', '/api/admin/emenu/images', { mime: 'image/png', data: PNG })).status).toBe(403);
    const got = await ctx.app.inject({ method: 'GET', url: a.body.url, headers: { cookie: pad } });
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.headers['cache-control']).toContain('immutable');
    expect((await ctx.app.inject({ method: 'GET', url: a.body.url })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: a.body.url, headers: { cookie: cook } })).statusCode).toBe(403);
  });

  it('电子菜单的卡：一个规格不用规格名、几个规格都要写；一个价目项目只能在一张卡里；修改带版本号；图文在菜品上', async () => {
    const img = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', { mime: 'image/png', data: PNG })).body.id as number;
    const detail = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', { mime: 'image/png', data: PNG2 })).body.id as number;
    const noLabel = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', {
      name: '砂锅黄椒酱焗溪鳗',
      specs: [{ itemId: item['砂锅焗溪鳗（大份）'] }, { itemId: item['砂锅焗溪鳗（小份）'] }],
    });
    expect(noLabel.status).toBe(422);
    expect(noLabel.body.error.code).toBe('SPEC_LABEL_REQUIRED');
    const eel = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', {
      name: '砂锅黄椒酱焗溪鳗',
      specs: [
        { itemId: item['砂锅焗溪鳗（大份）'], label: '大份' },
        { itemId: item['砂锅焗溪鳗（小份）'], label: '小份' },
      ],
    });
    expect(eel.status, JSON.stringify(eel.body)).toBe(200);
    dish.eel = eel.body.dishes.find((d) => d.name === '砂锅黄椒酱焗溪鳗')!.id;
    // 图文跟第一个规格（大份）的菜：在菜品管理的「图文」里存
    await media(item['砂锅焗溪鳗（大份）']!, {
      nameEn: 'Baked Eel With Casserole Yellow Pepper Sauce',
      tagline: '煎档',
      intro: '黄椒酱的加入不仅增添了鲜辣馥郁的独特风味。',
      imageId: img,
      detailImageId: detail,
    });
    // 重复提交（没收到结果又点了一次）：规格的唯一索引拦下，不会建出两道
    const dup = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name: '砂锅黄椒酱焗溪鳗', specs: [{ itemId: item['砂锅焗溪鳗（大份）'] }] });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('ITEM_IN_OTHER_DISH');
    expect(dup.body.error.message).toContain('砂锅黄椒酱焗溪鳗');
    for (const [key, name, itemName, extra] of [
      ['benedict', '龙虾班尼迪蛋', '龙虾班尼迪蛋', { nameEn: 'Lobster Benedict' }],
      ['waffle', '华夫牛角', '华夫牛角', { nameEn: 'Waffle Croissant', tagline: '蓝莓，草莓，相印提子' }],
      ['wine', '小梦若奇白葡萄酒', '小梦若奇白葡萄酒', { nameEn: 'MOUNT ROZIER WHITE', attrs: ['产地：法国', '年份：NV'], unit: '瓶' }],
    ] as const) {
      const r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name, specs: [{ itemId: item[itemName], label: '多余的' }] });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      await media(item[itemName]!, extra);
      const d = r.body.dishes.find((x) => x.name === name)!;
      dish[key] = d.id;
      // 只有一个规格：规格名不存
      expect(d.specs).toEqual([{ itemId: item[itemName], label: '', labelEn: '', itemName, price: expect.any(Number), orderable: true }]);
    }
    // 不存在的项目
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name: '没有的菜', specs: [{ itemId: 999999 }] })).body.error.code).toBe('DISH_REF_NOT_FOUND');
    // 修改：版本号对不上拒绝
    const cur = (await admin()).dishes.find((d) => d.id === dish.waffle)!;
    const body = { name: cur.name, active: cur.active, version: cur.version, specs: cur.specs.map((s) => ({ itemId: s.itemId, label: s.label })) };
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/dishes/${cur.id}`, body)).status).toBe(200);
    const stale = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/dishes/${cur.id}`, body);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('EMENU_CHANGED');
    // 能选的价目项目：进厨房的才在，已经进了菜的带上是哪道
    const a = await admin();
    expect(a.items.map((i) => i.name)).not.toContain('搓澡');
    expect(a.items.find((i) => i.name === '龙虾班尼迪蛋')!.dishId).toBe(dish.benedict);
  });

  it('分类与各页：名称不重复、版本号；一页至少一道菜、不超过版面的位置数、同一页不重复', async () => {
    const lunch = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '中式午餐', nameEn: 'CHINESE LUNCH', sortOrder: 2 });
    expect(lunch.status, JSON.stringify(lunch.body)).toBe(200);
    cat.lunch = lunch.body.categories.find((c) => c.name === '中式午餐')!.id;
    const dupName = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: ' 中式午餐 ' });
    expect(dupName.status).toBe(409);
    expect(dupName.body.error.code).toBe('CATEGORY_NAME_TAKEN');
    const west = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '西式午餐', nameEn: 'WESTERN LUNCH', sortOrder: 1 });
    cat.west = west.body.categories.find((c) => c.name === '西式午餐')!.id;

    const save = (id: number, version: number, pages: unknown[]) => api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${id}/pages`, { version, pages });
    const v0 = (await admin()).categories.find((c) => c.id === cat.lunch)!.version;
    expect((await save(cat.lunch!, v0, [{ layout: 'single_wide', dishIds: [dish.eel, dish.wine] }])).body.error.code).toBe('PAGE_TOO_MANY');
    expect((await save(cat.lunch!, v0, [{ layout: 'trio_row', dishIds: [null, null] }])).body.error.code).toBe('PAGE_EMPTY');
    expect((await save(cat.lunch!, v0, [{ layout: 'duo_row', dishIds: [dish.eel, dish.eel] }])).body.error.code).toBe('PAGE_DUPLICATE_DISH');
    expect((await save(cat.lunch!, v0, [{ layout: 'duo_row', dishIds: [dish.eel, 999999] }])).body.error.code).toBe('DISH_NOT_FOUND');
    const ok = await save(cat.lunch!, v0, [
      { layout: 'cover', dishIds: [dish.eel], title: '不该存', titleEn: 'NOPE' },
      { layout: 'list_text', title: '酒水', titleEn: 'BEVERAGE', dishIds: [dish.wine, null, dish.eel, null] },
    ]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const saved = (ok.body as EmenuAdmin).categories.find((c) => c.id === cat.lunch)!;
    expect(saved.version).toBe(v0 + 1);
    // 没有竖排小标题的版面不存小标题；末尾的空位去掉、中间的留着
    expect(saved.pages).toEqual([
      { layout: 'cover', title: '', titleEn: '', dishIds: [dish.eel] },
      { layout: 'list_text', title: '酒水', titleEn: 'BEVERAGE', dishIds: [dish.wine, null, dish.eel] },
    ]);
    const stale = await save(cat.lunch!, v0, [{ layout: 'cover', dishIds: [dish.eel] }]);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('EMENU_CHANGED');
    const vw = (await admin()).categories.find((c) => c.id === cat.west)!.version;
    expect((await save(cat.west!, vw, [{ layout: 'duo_row', dishIds: [dish.benedict, dish.waffle] }])).status).toBe(200);
    expect((await admin()).dishes.find((d) => d.id === dish.eel)!.usedIn).toEqual(['中式午餐']);
    // 改名也带版本号
    const c = (await admin()).categories.find((x) => x.id === cat.west)!;
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${c.id}`, { ...c, nameEn: 'WESTERN LUNCH ' })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${c.id}`, { ...c, name: '中式午餐' })).body.error.code).toBe('EMENU_CHANGED');
  });

  it('设置：只交改过的项、带版本；选项太长放不进口味备注时拒绝', async () => {
    const a = await admin();
    expect(a.rules).toMatchObject({ enabled: true, idleMinutes: 10, avoidOptions: ['不加香菜', '不加辣椒', '少辣', '不加洋葱', '不加香葱', '重辣'], serveOptions: ['即起', '慢起'] });
    const stale = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: 'old', idleMinutes: 5 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('EMENU_CHANGED');
    const ok = await rules({ idleMinutes: 5 });
    expect(ok.status).toBe(200);
    expect(ok.body.rules).toMatchObject({ idleMinutes: 5, enabled: true });
    expect(ok.body.rulesRev).not.toBe(a.rulesRev);
    const long = await rules({ avoidOptions: Array.from({ length: 12 }, (_, i) => `不要忌口${String(i).padStart(2, '0')}`) });
    expect(long.status).toBe(422);
    expect(long.body.error.code).toBe('REMARK_OPTIONS_TOO_LONG');
    expect((await rules({ avoidOptions: ['少辣', '少辣'] })).status).toBe(400);
    expect((await rules({ coverImageId: 999999 })).body.error.code).toBe('IMAGE_NOT_FOUND');
    // 规则总表有「点餐系统」一组（不混进「餐饮」那一组）；改过的那一项标出来，改回默认以后不标
    type Entry = { key: string; group: string; isDefault: boolean; value: string; section: string; updatedBy: string | null };
    let catalog = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/rules')).body as Entry[];
    expect(catalog.filter((r) => r.group === 'emenu').map((r) => r.key)).toEqual([
      'emenu_rules.enabled',
      'emenu_rules.requirePin',
      'emenu_rules.textSize',
      'emenu_rules.avoidOptions',
      'emenu_rules.serveOptions',
      'emenu_rules.idleMinutes',
    ]);
    expect(catalog.find((r) => r.key === 'emenu_rules.idleMinutes')).toMatchObject({ isDefault: false, value: '5 分钟没人动锁回选桌页、没下单的菜按桌留在平板上', section: 'emenu' });
    expect(catalog.find((r) => r.key === 'emenu_rules.idleMinutes')!.updatedBy).not.toBeNull();
    expect((await rules({ idleMinutes: 10 })).status).toBe(200);
    catalog = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/rules')).body as Entry[];
    expect(catalog.find((r) => r.key === 'emenu_rules.idleMinutes')).toMatchObject({ isDefault: true });
  });

  it('从价目表生成初稿：只补还没进电子菜单的菜，再点一次什么都不加', async () => {
    const extra = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '干锅杂菌', category: '中式午餐', price: 4200 });
    item['干锅杂菌'] = extra.body.items.find((i: { name: string }) => i.name === '干锅杂菌').id;
    const tea = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '陈皮普洱', category: '茶', price: 6800 });
    item['陈皮普洱'] = tea.body.items.find((i: { name: string }) => i.name === '陈皮普洱').id;
    const stationId = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.stations[0].id;
    await mapItems(ctx, [
      { id: item['干锅杂菌']!, stationId },
      { id: item['陈皮普洱']!, stationId },
    ]);
    const before = await admin();
    const r = await api<EmenuAdmin & { draft: { dishes: number; categories: number; pages: number } }>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/draft');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.draft).toEqual({ dishes: 2, categories: 1, pages: 2 });
    const lunch = r.body.categories.find((c) => c.id === cat.lunch)!;
    // 接在已有的页后面，原来排好的不动
    expect(lunch.pages.slice(0, 2)).toEqual(before.categories.find((c) => c.id === cat.lunch)!.pages);
    expect(lunch.pages[2]).toMatchObject({ layout: 'list_text', title: '中式午餐' });
    expect(lunch.version).toBe(before.categories.find((c) => c.id === cat.lunch)!.version + 1);
    const teaCat = r.body.categories.find((c) => c.name === '茶')!;
    expect(teaCat.pages).toHaveLength(1);
    dish.mushroom = r.body.dishes.find((d) => d.name === '干锅杂菌')!.id;
    dish.tea = r.body.dishes.find((d) => d.name === '陈皮普洱')!.id;
    cat.tea = teaCat.id;
    const again = await api(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/draft');
    expect(again.body.draft).toEqual({ dishes: 0, categories: 0, pages: 0 });
  });
});

describe('平板上的菜单', () => {
  it('按排序列出分类与各页；规格的价格读价目表；沽清、下架、停用都跟着变', async () => {
    const m = await menu();
    expect(m.enabled).toBe(true);
    expect(m.categories.map((c) => c.name)).toEqual(['西式午餐', '中式午餐', '茶']);
    expect(m.categories.every((c) => c.open)).toBe(true);
    const lunch = m.categories.find((c) => c.name === '中式午餐')!;
    expect(lunch.pages[0]!.layout).toBe('cover');
    const eel = lunch.pages[0]!.dishes[0]!;
    expect(eel).toMatchObject({ name: '砂锅黄椒酱焗溪鳗', tagline: '煎档', unit: '份' });
    expect(eel.imageUrl).toMatch(/^\/api\/emenu\/images\/\d+$/);
    expect(eel.detailUrl).not.toBe(eel.imageUrl);
    expect(eel.specs).toEqual([
      { itemId: item['砂锅焗溪鳗（大份）'], label: '大份', labelEn: '', price: 8800, state: 'ok', remaining: null },
      { itemId: item['砂锅焗溪鳗（小份）'], label: '小份', labelEn: '', price: 4800, state: 'ok', remaining: null },
    ]);
    // 中间的空位是 null
    expect(lunch.pages[1]!.dishes.map((d) => d?.name ?? null)).toEqual(['小梦若奇白葡萄酒', null, '砂锅黄椒酱焗溪鳗']);

    const specOf = async (itemId: number) =>
      (await menu()).categories
        .flatMap((c) => c.pages)
        .flatMap((p) => p.dishes)
        .flatMap((d) => d?.specs ?? [])
        .find((s) => s.itemId === itemId)!;
    // 沽清
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${item['砂锅焗溪鳗（小份）']}`, { remaining: 0 })).status).toBe(200);
    expect(await specOf(item['砂锅焗溪鳗（小份）']!)).toMatchObject({ state: 'sold_out', remaining: 0 });
    expect((await specOf(item['砂锅焗溪鳗（大份）']!)).state).toBe('ok');
    await api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${item['砂锅焗溪鳗（小份）']}`, { remaining: null });
    // 改价、下架（菜品理顺第 3b 批起菜只在菜品管理改）
    const dishRow = async () => ((await api(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body as DishesBoard).dishes.find((d) => d.id === item['陈皮普洱'])!;
    const cur = await dishRow();
    const priced = await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${cur.id}/price`, {
      clientKey: randomUUID(),
      prices: { standard: 7800 },
      expected: Object.fromEntries(cur.prices.map((p) => [p.tier, p.price])),
      rev: cur.rev,
      reason: '用例调价',
    });
    expect(priced.status, JSON.stringify(priced.body)).toBe(200);
    expect((await specOf(item['陈皮普洱']!)).price).toBe(7800);
    const setActive = async (active: boolean) =>
      expect((await api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${cur.id}/active`, { clientKey: randomUUID(), active, rev: (await dishRow()).rev })).status).toBe(200);
    await setActive(false);
    expect((await specOf(item['陈皮普洱']!)).state).toBe('off');
    await setActive(true);
    expect((await specOf(item['陈皮普洱']!)).state).toBe('ok');
    // 不再挂出品档口 → 已下架
    const stationId = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.stations[0].id;
    await mapItems(ctx, [{ id: item['陈皮普洱']!, stationId: null }]);
    expect((await specOf(item['陈皮普洱']!)).state).toBe('off');
    await mapItems(ctx, [{ id: item['陈皮普洱']!, stationId }]);
  });

  it('第 E4 批删了分类自己的供应时段、电子菜单自己的早中晚：旧页面带的不认；库里的列与设置迁移 1041 删了；工作台按菜单看', async () => {
    const put = async (id: number, patch: Record<string, unknown>) => {
      const c = (await admin()).categories.find((x) => x.id === id)!;
      return api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${id}`, { ...c, ...patch });
    };
    // 旧页面还带着「在哪几段供应」「另外限定时间」：照常保存、这两样不认；分类表上原来的三列迁移 1041 删掉了（SM45）
    expect((await put(cat.west!, { periods: ['breakfast'], window: { start: 600, end: 660 } })).status).toBe(200);
    expect((await put(cat.tea!, {})).status).toBe(200);
    const [cols] = await ctx.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_name = 'emenu_categories' AND column_name IN ('periods', 'start_minute', 'end_minute')`;
    expect(cols!.n).toBe(0);
    const west = (await admin()).categories.find((x) => x.id === cat.west)!;
    expect(west).not.toHaveProperty('periods');
    expect(west).not.toHaveProperty('window');
    // 平板上：排了页的分类都在、都能点（菜能不能点看 SKU 表的出餐时间）；不再有 later、period、nextChangeAt
    const m = await menu();
    expect(m.categories.map((x) => x.name)).toEqual(['西式午餐', '中式午餐', '茶']);
    expect(m.categories.every((x) => x.open)).toBe(true);
    for (const k of ['later', 'period', 'nextChangeAt']) expect(m).not.toHaveProperty(k);
    expect(m.rules).not.toHaveProperty('periods');
    expect(m.rules).not.toHaveProperty('offHours');
    // 以前存的设置（自己的早中晚、不在供应时段的分类、平板开台开关）迁移 1041 从库里去掉了（tests/upgrade-dish-old-settings-drop.test.ts）；
    // 后台不给这几项，旧页面再带来也不存
    const a = await admin();
    for (const k of ['offHours', 'periods', 'tableDesk']) expect(a.rules).not.toHaveProperty(k);
    expect((await rules({ idleMinutes: 9, offHours: 'show', periods: [{ key: 'lunch', name: '午市', nameEn: '', start: 660 }], tableDesk: true })).status).toBe(200);
    const [stored] = await ctx.sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'emenu_rules'`;
    for (const k of ['offHours', 'periods', 'tableDesk']) expect(stored!.value).not.toHaveProperty(k);
    expect((await rules({ idleMinutes: 10 })).status).toBe(200);
    // 工作台：按菜单看这一份的全部分类；旧页面带的 period 不认、照常返回；平板账号用不了
    const studio = await api<EmenuMenu>(ctx.app, ctx.owner, 'GET', '/api/studio/emenu/menu?period=breakfast');
    expect(studio.status).toBe(200);
    expect(studio.body.categories.map((x) => x.name)).toEqual(['西式午餐', '中式午餐', '茶']);
    expect((await api(ctx.app, pad, 'GET', '/api/studio/emenu/menu')).status).toBe(403);
    // 后台排了什么：每个启用的分类、各页的版式与几道菜，与工作台画布对得上；不再带时段
    const studioCatalog = (await api<StudioEmenuCatalog>(ctx.app, ctx.owner, 'GET', '/api/studio/emenu/catalog')).body;
    expect(studioCatalog).not.toHaveProperty('nowPeriod');
    expect(studioCatalog).not.toHaveProperty('offHours');
    for (const c of studio.body.categories) {
      const got = studioCatalog.categories.find((x) => x.id === c.id)!;
      expect(got.pages.map((p) => p.layout)).toEqual(c.pages.map((p) => p.layout));
      expect(got.pages.map((p) => p.dishes)).toEqual(c.pages.map((p) => p.dishes.filter(Boolean).length));
    }
    expect((await api(ctx.app, pad, 'GET', '/api/studio/emenu/catalog')).status).toBe(403);
  });
});

describe('授权的品牌英文字体（8.1.5，PP4）', () => {
  it('门店服务器的 brand-fonts/en.woff2：没放、放的不是 WOFF2 都是 404；放了只发给能打开菜单的账号，按修改时间与大小给 ETag', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yuzu-brand-fonts-'));
    const before = ctx.config.brandFontPath;
    ctx.config.brandFontPath = dir;
    try {
      const get = (cookie: string | null, headers: Record<string, string> = {}) =>
        ctx.app.inject({ method: 'GET', url: '/api/emenu/fonts/en.woff2', headers: { ...(cookie ? { cookie } : {}), ...headers } });
      expect((await get(pad)).statusCode).toBe(404);
      writeFileSync(join(dir, 'en.woff2'), 'not a font');
      expect((await get(pad)).statusCode).toBe(404);
      // 用随应用打包的一个开源 WOFF2 当作授权文件
      const woff2 = readFileSync(fileURLToPath(new URL('../node_modules/@fontsource/average-sans/files/average-sans-latin-400-normal.woff2', import.meta.url)));
      writeFileSync(join(dir, 'en.woff2'), woff2);
      const ok = await get(pad);
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['content-type']).toBe('font/woff2');
      expect(ok.rawPayload.equals(woff2)).toBe(true);
      expect(ok.headers['cache-control']).toBe('private, no-cache');
      const again = await get(pad, { 'if-none-match': String(ok.headers.etag) });
      expect(again.statusCode).toBe(304);
      // 维护电子菜单的人（后台的版面预览）也取得到；没登录、没有菜单权限的取不到
      expect((await get(ctx.owner)).statusCode).toBe(200);
      expect((await get(null)).statusCode).toBe(401);
      expect((await get(cook)).statusCode).toBe(403);
      // 只认 en.woff2 这一个名字
      expect((await ctx.app.inject({ method: 'GET', url: '/api/emenu/fonts/..%2Fen.woff2', headers: { cookie: pad } })).statusCode).toBe(404);
    } finally {
      ctx.config.brandFontPath = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('授权的品牌英文字体：TTF / OTF 也认，试用版不发，后台看得到生没生效（店主 2026-11-22，PD6）', () => {
  it('brand-fonts 里放 en.ttf：新地址 brand-en 发 TTF；放的是 Unlicensed Trial 不发、后台写明是试用版；WOFF2 优先', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yuzu-brand-fonts-'));
    const before = ctx.config.brandFontPath;
    ctx.config.brandFontPath = dir;
    try {
      const get = (url = '/api/emenu/fonts/brand-en') => ctx.app.inject({ method: 'GET', url, headers: { cookie: pad } });
      const status = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/admin/emenu/brand-font')).body;
      expect((await get()).statusCode).toBe(404);
      expect(await status()).toEqual({ state: 'missing', file: null, files: [] });
      // 只看文件头的 TrueType（0x00010000）
      const ttf = Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.from('ABC Arizona Flare Regular licensed web font'.padEnd(64, ' '), 'latin1')]);
      // 试用版：名称表里（UTF-16BE）写着 Unlicensed Trial
      const trial = Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.from('ABC Arizona Flare Variable Unlicensed Trial', 'utf16le').swap16()]);
      writeFileSync(join(dir, 'en.ttf'), trial);
      expect((await get()).statusCode).toBe(404);
      expect((await get('/api/emenu/fonts/en.woff2')).statusCode).toBe(404);
      const t = await status();
      expect(t.state).toBe('trial');
      expect(t.files.map((f: { name: string; problem: string }) => [f.name, f.problem])).toEqual([['en.ttf', 'trial']]);
      writeFileSync(join(dir, 'en.ttf'), ttf);
      const ok = await get();
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['content-type']).toBe('font/ttf');
      expect(ok.rawPayload.equals(ttf)).toBe(true);
      // 旧地址（还开着的旧页面）同样发
      expect((await get('/api/emenu/fonts/en.woff2')).statusCode).toBe(200);
      expect(await status()).toMatchObject({ state: 'active', file: 'en.ttf' });
      // 同时放了 WOFF2：先用 WOFF2
      const woff2 = readFileSync(fileURLToPath(new URL('../node_modules/@fontsource/average-sans/files/average-sans-latin-400-normal.woff2', import.meta.url)));
      writeFileSync(join(dir, 'en.woff2'), woff2);
      expect((await get()).headers['content-type']).toBe('font/woff2');
      expect(await status()).toMatchObject({ state: 'active', file: 'en.woff2' });
      // 后台状态只给维护菜单的人
      expect((await api(ctx.app, pad, 'GET', '/api/admin/emenu/brand-font')).status).toBe(403);
    } finally {
      ctx.config.brandFontPath = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('手牌与桌号', () => {
  it('只输数字找得到；数字对得上两张在店的牌让选；不在店的提示；只给餐饮明细', async () => {
    const byDigits = await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=8001');
    expect(byDigits.status, JSON.stringify(byDigits.body)).toBe(200);
    expect(byDigits.body).toEqual({ visitId: visit.A8001, tagCode: 'A8001', checkedInAt: expect.any(String), ordered: [], orderedTotal: 0 });
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=a8001')).body.tagCode).toBe('A8001');
    await enter('B8001');
    const two = await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=8001');
    expect(two.status).toBe(409);
    expect(two.body.error.code).toBe('TAG_AMBIGUOUS');
    expect(two.body.error.details.candidates).toEqual(['A8001', 'B8001']);
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=B8001')).body.visitId).toBe(visit.B8001);
    const none = await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=8002');
    expect(none.status).toBe(404);
    expect(none.body.error.code).toBe('TAG_NOT_IN_STORE');
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=')).status).toBe(400);
    expect((await api(ctx.app, cook, 'GET', '/api/emenu/guest?tag=8001')).status).toBe(403);
    // 别的消费（浴资）不出现在已下单里
    await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visit.A8001}/charges`, { clientKey: randomUUID(), lines: [{ itemId: item['搓澡'], quantity: 1 }], expectedTotal: 6800 });
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=A8001')).body.ordered).toEqual([]);
  });

  it('桌号：没建桌台照输入的记；建了以后只能填建过的，只输数字也行，重了让选', async () => {
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/table?table=12')).body).toEqual({ tableName: '12' });
    for (const name of ['A01', 'A02', 'B01', '包间 8']) {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name, area: '大厅', seats: 4 })).status).toBeLessThan(300);
    }
    expect((await menu()).tables.map((t) => t.name)).toEqual(['A01', 'A02', 'B01', '包间 8']);
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/table?table=a02')).body).toEqual({ tableName: 'A02' });
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/table?table=2')).body).toEqual({ tableName: 'A02' });
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/table?table=8')).body).toEqual({ tableName: '包间 8' });
    const two = await api(ctx.app, pad, 'GET', '/api/emenu/table?table=01');
    expect(two.status).toBe(409);
    expect(two.body.error.details.candidates).toEqual(['A01', 'B01']);
    const none = await api(ctx.app, pad, 'GET', '/api/emenu/table?table=99');
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('TABLE_NOT_FOUND');
  });
});

describe('点单密码', () => {
  it('系统生成 6 位、当场显示一次；店主给人生成与收回，本人也能自己重新生成；平板账号、停用的不发', async () => {
    expect(clerkPin).toMatch(/^[0-9]{6}$/);
    const staff = (await api(ctx.app, ctx.owner, 'GET', '/api/staff')).body as { id: number; orderPinSetAt: string | null }[];
    expect(staff.find((s) => s.id === ctx.clerkId)!.orderPinSetAt).toBeTruthy();
    expect(staff.find((s) => s.id === cookId)!.orderPinSetAt).toBeNull();
    // 库里没有明文
    const [row] = await ctx.sql<{ slot: string; pinHash: string }[]>`SELECT slot, pin_hash FROM staff_order_pins WHERE staff_id = ${ctx.clerkId}`;
    expect(row!.slot).toBe(clerkPin.slice(0, 3));
    expect(row!.pinHash).toMatch(/^scrypt\$/);
    expect(row!.pinHash).not.toContain(clerkPin);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/staff/${ctx.clerkId}/order-pin`)).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'GET', '/api/auth/order-pin')).body).toMatchObject({ has: true });
    const mine = await api(ctx.app, ctx.clerk, 'POST', '/api/auth/order-pin');
    expect(mine.status).toBe(200);
    expect(mine.body.pin).toMatch(/^[0-9]{6}$/);
    expect(mine.body.pin).not.toBe(clerkPin);
    // 旧的马上不能用了
    const old = await order([{ itemId: item['华夫牛角']!, quantity: 1 }], 3800);
    expect(old.status).toBe(403);
    expect(old.body.error.code).toBe('PIN_INVALID');
    clerkPin = mine.body.pin;
    // 后厨没有「餐饮点单」：自己生成不了
    expect((await api(ctx.app, cook, 'POST', '/api/auth/order-pin')).status).toBe(403);
    const tabletPin = await api(ctx.app, ctx.owner, 'POST', `/api/staff/${padId}/order-pin`);
    expect(tabletPin.status).toBe(422);
    expect(tabletPin.body.error.code).toBe('PIN_NOT_FOR_TABLET');
    // 审计里没有密码
    const logs = await ctx.sql<{ detail: unknown }[]>`SELECT detail FROM audit_logs WHERE action = 'order_pin_set'`;
    expect(logs.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(logs)).not.toContain(clerkPin);
  });

  it('离开菜单前的员工确认（8.1.15，TC5）：点单密码对了回这位同事的名字；不对拒绝、记进同一份限次；没有平板点餐权限的账号用不了', async () => {
    const ok = await api(ctx.app, pad, 'POST', '/api/emenu/staff-check', { pin: clerkPin });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({ ok: true, displayName: expect.any(String) });
    const bad = await api(ctx.app, pad, 'POST', '/api/emenu/staff-check', { pin: wrongPin(clerkPin) });
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('PIN_INVALID');
    expect((await api(ctx.app, pad, 'POST', '/api/emenu/staff-check', {})).status).toBe(400);
    // 后厨没有「打开平板点餐」：这个接口也不让用
    expect((await api(ctx.app, cook, 'POST', '/api/emenu/staff-check', { pin: clerkPin })).status).toBe(403);
    // 对的一次把这台平板的失败次数清掉（下面那条用例从 0 次数起）
    expect((await api(ctx.app, pad, 'POST', '/api/emenu/staff-check', { pin: clerkPin })).status).toBe(200);
  });

  it('输错 5 次这台平板锁 5 分钟，别的平板不受影响；没有点单权限的密码被拒（不算输错）；收回、停用以后不能用', async () => {
    const line = [{ itemId: item['华夫牛角']!, quantity: 1 }];
    const bad = wrongPin(clerkPin);
    for (let i = 0; i < 4; i += 1) {
      const r = await order(line, 3800, { pin: bad });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('PIN_INVALID');
    }
    const fifth = await order(line, 3800, { pin: bad });
    expect(fifth.status).toBe(429);
    expect(fifth.body.error.code).toBe('PIN_LOCKED');
    // 锁着的时候对的密码也不行
    expect((await order(line, 3800)).body.error.code).toBe('PIN_LOCKED');
    // 同一来源的另一台平板（另一个账号）照常
    const pad2 = await login(
      ctx.app,
      'pad2',
      (await api(ctx.app, ctx.owner, 'POST', `/api/staff/${(await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'pad2'`)[0]!.id}/reset-password`)).body.temporaryPassword,
    );
    // pad2 首次登录要改密码：直接在库里放行，测的是限次
    await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = 'pad2'`;
    const other = await order(line, 3800, { cookie: pad2, pin: bad });
    expect(other.body.error.code).toBe('PIN_INVALID');
    resetLoginThrottle();
    const failures = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'order_pin_failed'`)[0]!.n;
    expect(await failures()).toBeGreaterThanOrEqual(6);
    // 同时发来一大批错的：同一台平板一个一个核对，也是错满 5 次就锁，后面的不再核对（审计里只多 5 条）
    const before = await failures();
    const burst = await Promise.all(Array.from({ length: 40 }, () => order(line, 3800, { pin: bad })));
    const codes = burst.map((r) => r.body.error?.code as string);
    expect(codes.filter((c) => c === 'PIN_INVALID')).toHaveLength(4);
    expect(codes.filter((c) => c === 'PIN_LOCKED')).toHaveLength(36);
    expect((await failures()) - before).toBe(5);
    // 锁着的时候对的密码回的与错的一样（分不出哪个是对的），没有下成单
    const lockedRight = await order(line, 3800);
    expect([lockedRight.status, lockedRight.body.error.code]).toEqual([429, 'PIN_LOCKED']);
    // 点单密码单独计数：平板上错了这么多次，这个来源照常能登录；换个来源地址也还是锁着（只按平板的账号记）
    expect(await login(ctx.app, 'clerk')).toContain('yuzu_sid=');
    const elsewhere = await ctx.app.inject({
      method: 'POST',
      url: '/api/emenu/orders',
      remoteAddress: '10.9.8.7',
      headers: { cookie: pad },
      payload: {
        clientKey: randomUUID(),
        visitId: visit.A8001,
        tagCode: 'A8001',
        tableName: 'A01',
        guests: 2,
        lines: line,
        avoid: [],
        serve: null,
        customNote: '',
        expectedTotal: 3800,
        pin: clerkPin,
      },
    });
    expect(elsewhere.json().error.code).toBe('PIN_LOCKED');
    resetLoginThrottle();
    // 格式不对不算输错
    expect((await order(line, 3800, { pin: '12345' })).status).toBe(400);
    expect((await order(line, 3800, { pin: 'abcdef' })).status).toBe(400);

    // 后厨有密码（店主给的）但没有点单权限
    const cookPin = await pinFor(cookId);
    const noPerm = await order(line, 3800, { pin: cookPin });
    expect(noPerm.status).toBe(403);
    expect(noPerm.body.error.code).toBe('PIN_NO_PERMISSION');
    expect(noPerm.body.error.message).toContain('后厨');
    // 收回
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/staff/${cookId}/order-pin/clear`)).status).toBe(200);
    expect((await order(line, 3800, { pin: cookPin })).body.error.code).toBe('PIN_INVALID');
    // 停用的员工
    const tempId = await createStaff(ctx.sql, { username: 'temp', displayName: '临时工', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    const tempPin = await pinFor(tempId);
    await ctx.sql`UPDATE staff SET active = false WHERE id = ${tempId}`;
    expect((await order(line, 3800, { pin: tempPin })).body.error.code).toBe('PIN_INVALID');
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/staff/${tempId}/order-pin`)).body.error.code).toBe('STAFF_INACTIVE');
    // 都没有下成单
    expect(await dishLinesOf(visit.A8001!)).toHaveLength(0);
  });

  it('员工名单 canOrderPin 按「餐饮点单 + 前台挂账」判定：康美部 / 后厨 / 平板为 false，补开权限或餐饮部为 true', async () => {
    const kangmeiId = await createStaff(ctx.sql, {
      username: '13900001111',
      displayName: '康美测试员',
      role: 'clerk',
      position: 'kangmei.staff',
      password: PASSWORD,
      mustChangePassword: false,
    });
    const diningId = await createStaff(ctx.sql, {
      username: '13900002222',
      displayName: '餐饮测试员',
      role: 'clerk',
      position: 'dining.staff',
      password: PASSWORD,
      mustChangePassword: false,
    });
    const fetchStaff = async () => (await api(ctx.app, ctx.owner, 'GET', '/api/staff')).body as { id: number; canOrderPin: boolean }[];
    const list1 = await fetchStaff();
    expect(list1.find((s) => s.id === ctx.clerkId)!.canOrderPin).toBe(true);
    expect(list1.find((s) => s.id === diningId)!.canOrderPin).toBe(true);
    expect(list1.find((s) => s.id === kangmeiId)!.canOrderPin).toBe(false);
    expect(list1.find((s) => s.id === cookId)!.canOrderPin).toBe(false);
    expect(list1.find((s) => s.id === padId)!.canOrderPin).toBe(false);

    // 个人微调给康美员工补开「前台挂账」→ canOrderPin 变为 true；收回后恢复 false
    const addAdj = await api(ctx.app, ctx.owner, 'PUT', `/api/staff/${kangmeiId}`, {
      displayName: '康美测试员',
      position: 'kangmei.staff',
      active: true,
      permissionAdjust: { add: ['frontdesk.operate'], remove: [] },
    });
    expect(addAdj.status, JSON.stringify(addAdj.body)).toBe(200);
    expect((await fetchStaff()).find((s) => s.id === kangmeiId)!.canOrderPin).toBe(true);
    const clearAdj = await api(ctx.app, ctx.owner, 'PUT', `/api/staff/${kangmeiId}`, {
      displayName: '康美测试员',
      position: 'kangmei.staff',
      active: true,
      permissionAdjust: { add: [], remove: [] },
    });
    expect(clearAdj.status, JSON.stringify(clearAdj.body)).toBe(200);
    expect((await fetchStaff()).find((s) => s.id === kangmeiId)!.canOrderPin).toBe(false);

    // 个人微调去掉餐饮员工的「餐饮点单」→ canOrderPin 变为 false
    const dropDining = await api(ctx.app, ctx.owner, 'PUT', `/api/staff/${diningId}`, {
      displayName: '餐饮测试员',
      position: 'dining.staff',
      active: true,
      permissionAdjust: { add: [], remove: ['dining.order'] },
    });
    expect(dropDining.status, JSON.stringify(dropDining.body)).toBe(200);
    expect((await fetchStaff()).find((s) => s.id === diningId)!.canOrderPin).toBe(false);

    // 岗位权限层面补开「前台挂账」同样立即生效，测完还原
    const matrix = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/permissions')).body as { positions: { effective: Record<string, string[]> } };
    const origKangmei = matrix.positions.effective['kangmei.staff']!;
    try {
      const grantPos = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/position-permissions', {
        positions: { 'kangmei.staff': [...new Set([...origKangmei, 'frontdesk.operate'])] },
      });
      expect(grantPos.status, JSON.stringify(grantPos.body)).toBe(200);
      expect((await fetchStaff()).find((s) => s.id === kangmeiId)!.canOrderPin).toBe(true);
    } finally {
      const restore = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/position-permissions', {
        positions: { 'kangmei.staff': origKangmei },
      });
      expect(restore.status, JSON.stringify(restore.body)).toBe(200);
    }
    expect((await fetchStaff()).find((s) => s.id === kangmeiId)!.canOrderPin).toBe(false);
  });
});

describe('下单', () => {
  it('服务员输密码确认：菜挂到手牌账单上（经办人是服务员）、进厨房带桌号与整单备注、写点餐单；原样重提只生效一次', async () => {
    const key = randomUUID();
    const lines = [
      { itemId: item['砂锅焗溪鳗（大份）']!, quantity: 1 },
      { itemId: item['华夫牛角']!, quantity: 2 },
    ];
    const r = await order(lines, 8800 + 7600, { key, table: 'a01', guests: 3, avoid: ['少辣', '不加香菜'], serve: '慢起', customNote: ' 老人牙口不好 ' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ tableName: 'A01', guests: 3, total: 16400, quantity: 3, waiterName: '测试店员', replayed: false });
    expect(r.body.orderNo).toMatch(/^CD/);
    expect(r.body.guest.orderedTotal).toBe(16400);
    expect(r.body.guest.ordered.map((l: { name: string; nameEn: string; quantity: number; amount: number }) => [l.name, l.nameEn, l.quantity, l.amount])).toEqual([
      ['砂锅焗溪鳗（大份）', 'Baked Eel With Casserole Yellow Pepper Sauce', 1, 8800],
      ['华夫牛角', 'Waffle Croissant', 2, 7600],
    ]);
    // 备注按设置里的顺序拼进整单备注（order_note），不再错误复制到每一道菜的单品备注（note）
    const note = '不加香菜，少辣，慢起，老人牙口不好';
    expect(await dishLinesOf(visit.A8001!)).toEqual([
      { name: '砂锅焗溪鳗（大份）', quantity: 1, amount: 8800, postedBy: ctx.clerkId, status: 'active', deliverTo: 'A01', note: '', orderNote: note },
      { name: '华夫牛角', quantity: 2, amount: 7600, postedBy: ctx.clerkId, status: 'active', deliverTo: 'A01', note: '', orderNote: note },
    ]);
    const [o] = await ctx.sql<
      {
        tagCode: string;
        tableName: string;
        guests: number;
        avoid: string[];
        serve: string;
        customNote: string;
        note: string;
        total: number;
        lineCount: number;
        quantity: number;
        waiterId: number;
        deviceStaffId: number;
      }[]
    >`
      SELECT tag_code, table_name, guests, avoid, serve, custom_note, note, total, line_count, quantity, waiter_id, device_staff_id FROM emenu_orders WHERE client_key = ${key}`;
    expect(o).toEqual({
      tagCode: 'A8001',
      tableName: 'A01',
      guests: 3,
      avoid: ['不加香菜', '少辣'],
      serve: '慢起',
      customNote: '老人牙口不好',
      note,
      total: 16400,
      lineCount: 2,
      quantity: 3,
      waiterId: ctx.clerkId,
      deviceStaffId: padId,
    });
    // 厨房屏看得到桌号与整单备注（单品未写备注时为空）
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/kitchen')).body.items as { name: string; deliverTo: string; note: string; orderNote: string; tagCode: string }[];
    expect(board.find((k) => k.name === '华夫牛角')).toMatchObject({ deliverTo: 'A01', note: '', orderNote: note, tagCode: 'A8001' });
    // 前台这张手牌的账单上有这两道
    const v = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visit.A8001}`)).body;
    expect(v.lines.filter((l: { source: string }) => l.source === 'dining')).toHaveLength(2);
    // 审计：经办人是服务员，记下哪台平板
    const [log] = await ctx.sql<
      { staffId: number; detail: { deviceUsername: string; summary: string } }[]
    >`SELECT staff_id, detail FROM audit_logs WHERE action = 'emenu_order' ORDER BY id DESC LIMIT 1`;
    expect(Number(log!.staffId)).toBe(ctx.clerkId);
    expect(log!.detail.deviceUsername).toBe('pad1');
    expect(log!.detail.summary).toContain('桌 A01');

    // 原样重提：返回第一次的结果，不多记
    const again = await order(lines, 16400, { key, table: 'a01', guests: 3, avoid: ['少辣', '不加香菜'], serve: '慢起', customNote: ' 老人牙口不好 ' });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ total: 16400, replayed: true, orderNo: r.body.orderNo });
    expect(await dishLinesOf(visit.A8001!)).toHaveLength(2);
    // 同一个编号换了内容：拒绝
    const other = await order(lines, 16400, { key, table: 'a01', guests: 4 });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 重提也要输对密码
    expect((await order(lines, 16400, { key, table: 'a01', guests: 3, avoid: ['少辣', '不加香菜'], serve: '慢起', customNote: ' 老人牙口不好 ', pin: wrongPin(clerkPin) })).body.error.code).toBe(
      'PIN_INVALID',
    );
    // 已下单里看得到（输点单密码）；别的渠道点的也在
    await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: randomUUID(), visitId: visit.A8001, lines: [{ itemId: item['龙虾班尼迪蛋'], quantity: 1 }], expectedTotal: 4200 });
    const g = (await api(ctx.app, pad, 'POST', '/api/emenu/ordered', { pin: clerkPin, visitId: visit.A8001, tagCode: 'A8001', tableName: 'A01' })).body;
    expect(g.tag.lines.map((l: { name: string }) => l.name)).toEqual(['砂锅焗溪鳗（大份）', '华夫牛角', '龙虾班尼迪蛋']);
    expect(g.tag).toMatchObject({ total: 20600, due: 20600 });
    // 不输密码只知道是哪张牌
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/guest?tag=A8001')).body).toMatchObject({ tagCode: 'A8001', ordered: [], orderedTotal: 0 });
  });

  it('各种拒绝：价格变了、沽清、不在电子菜单、不在时段、桌号、手牌换了人、备注选项、格式', async () => {
    const waffle = [{ itemId: item['华夫牛角']!, quantity: 1 }];
    const code = async (p: Promise<{ status: number; body: { error?: { code: string } } }>) => (await p).body.error?.code;
    expect(await code(order(waffle, 3900))).toBe('PRICE_CHANGED');
    // 沽清
    await api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${item['华夫牛角']}`, { remaining: 1 });
    expect(await code(order([{ itemId: item['华夫牛角']!, quantity: 2 }], 7600))).toBe('DISH_SOLD_OUT');
    await api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${item['华夫牛角']}`, { remaining: null });
    // 进厨房、但不在电子菜单上的菜；不进厨房的项目
    const offId = await addItem(ctx, { name: '隐藏菜', category: '中式午餐', price: 100 });
    const stationId = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.stations[0].id;
    await mapItems(ctx, [{ id: offId, stationId }]);
    expect(await code(order([{ itemId: offId, quantity: 1 }], 100))).toBe('DISH_NOT_ON_MENU');
    expect(await code(order([{ itemId: item['搓澡']!, quantity: 1 }], 6800))).toBe('DISH_NOT_ON_MENU');
    // 称重、时价的要服务员现场定价：平板先写「请找服务员点」，不让加进去（原来最后一步整单被拒，连别的菜一起；试营业前排查，2026-12-31）
    const mode = (priceMode: string) => api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${item['干锅杂菌']}/price-mode`, { priceMode });
    const mushroomDish = async () =>
      (await api<EmenuMenu>(ctx.app, pad, 'GET', '/api/emenu/menu')).body.categories
        .flatMap((c) => c.pages.flatMap((p) => p.dishes))
        .find((x) => x?.specs.some((sp) => sp.itemId === item['干锅杂菌']))!;
    const mushroom = async () => (await mushroomDish()).specs.find((sp) => sp.itemId === item['干锅杂菌'])!.state;
    expect(await mushroom()).toBe('ok');
    const { unit: usual } = await mushroomDish();
    expect((await mode('weight')).status).toBe(200);
    expect(await mushroom()).toBe('unavailable');
    // 价后面写「/斤」（那是一斤的价，不是一份的）；时价的写「时价」，不写价目表上的数
    expect(await mushroomDish()).toMatchObject({ unit: '斤', unitEn: '500 g' });
    expect((await mode('open')).status).toBe(200);
    expect(await mushroomDish()).toMatchObject({ unit: usual, marketPrice: true });
    expect((await mode('fixed')).status).toBe(200);
    expect(await mushroom()).toBe('ok');
    const back = await mushroomDish();
    expect(back.unit).toBe(usual);
    expect(back.marketPrice).toBeUndefined();
    // 菜品图文停用
    const d = (await admin()).dishes.find((x) => x.id === dish.mushroom)!;
    await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/dishes/${d.id}`, { ...d, specs: d.specs.map((s) => ({ itemId: s.itemId, label: s.label })), active: false });
    expect(await code(order([{ itemId: item['干锅杂菌']!, quantity: 1 }], 4200))).toBe('DISH_NOT_ON_MENU');
    // 不在 SKU 表的出餐时间（电子菜单第 E4 批起分类没有自己的时段，看菜勾的餐段）：平板上灰显写几点开卖、下单拒绝
    const nowMin = minuteOfDay(new Date(), ctx.config.timezone);
    const away = DEFAULT_MEAL_PERIODS.find((p) => !(p.start < p.end ? nowMin >= p.start && nowMin < p.end : nowMin >= p.start || nowMin < p.end))!;
    await ctx.sql`UPDATE service_items SET sale_periods = ${[away.key]}::text[] WHERE id = ${item['陈皮普洱']!}`;
    const teaSpec = (await api<EmenuMenu>(ctx.app, pad, 'GET', '/api/emenu/menu')).body.categories
      .flatMap((c) => c.pages.flatMap((p) => p.dishes))
      .flatMap((d) => d?.specs ?? [])
      .find((sp) => sp.itemId === item['陈皮普洱']);
    expect(teaSpec).toMatchObject({ state: 'closed', opensAt: away.start });
    expect(await code(order([{ itemId: item['陈皮普洱']!, quantity: 1 }], 7800))).toBe('DISH_NOT_ON_SALE');
    await ctx.sql`UPDATE service_items SET sale_periods = NULL WHERE id = ${item['陈皮普洱']!}`;
    // 桌号
    expect(await code(order(waffle, 3800, { table: '99' }))).toBe('TABLE_NOT_FOUND');
    expect(await code(order(waffle, 3800, { table: '01' }))).toBe('TABLE_AMBIGUOUS');
    expect((await order(waffle, 3800, { table: '' })).status).toBe(400);
    // 手牌：页面上的牌号与这次来访对不上
    expect(await code(order(waffle, 3800, { tag: 'B8001', visitId: visit.A8001 }))).toBe('TAG_CHANGED');
    // 备注的选项不在设置里
    expect(await code(order(waffle, 3800, { avoid: ['不要葱'] }))).toBe('REMARK_OPTION_INVALID');
    expect(await code(order(waffle, 3800, { serve: '快点' }))).toBe('REMARK_OPTION_INVALID');
    // 格式
    expect((await order([], 3800)).status).toBe(400);
    expect(
      (
        await order(
          [
            { itemId: item['华夫牛角']!, quantity: 1 },
            { itemId: item['华夫牛角']!, quantity: 1 },
          ],
          7600,
        )
      ).status,
    ).toBe(400);
    expect((await order([{ itemId: item['华夫牛角']!, quantity: 100 }], 380000)).status).toBe(400);
    expect((await order(waffle, 3800, { guests: 0 })).status).toBe(400);
    expect((await order(waffle, 3800, { customNote: '字'.repeat(31) })).status).toBe(400);
    // 没登录、没有「打开平板点餐」
    expect((await order(waffle, 3800, { cookie: cook })).status).toBe(403);
    expect((await api(ctx.app, null, 'POST', '/api/emenu/orders', {})).status).toBe(401);
    // 客人已结账离店
    await enter('A8005');
    await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visit.A8005}/cancel`, { reason: '登记错了' });
    const gone = await order(waffle, 3800, { tag: 'A8005' });
    expect(gone.status).toBe(409);
    expect(gone.body.error.code).toBe('VISIT_CLOSED');
    // 上面这些都没有下成
    expect(await dishLinesOf(visit.A8001!)).toHaveLength(3);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM emenu_orders`)[0]!.n).toBe(1);
  });

  it('整单备注最长的情形（选项全选 + 30 字自定义）放得进出品单的整单备注；且支持单道菜独立备注与同菜不同备注拆行', async () => {
    const all = (await admin()).rules.avoidOptions;
    const custom = '备'.repeat(30);
    const r = await order([{ itemId: item['龙虾班尼迪蛋']!, quantity: 1 }], 4200, { tag: 'B8001', avoid: all, serve: '即起', customNote: custom });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [k] = await dishLinesOf(visit.B8001!);
    expect(k!.note).toBe('');
    expect(k!.orderNote).toBe(`${all.join('，')}，即起，${custom}`);
    expect(k!.orderNote!.length).toBeGreaterThan(40);
    expect(k!.orderNote!.length).toBeLessThanOrEqual(60);

    // 单品备注 + 整单备注分流；同一道菜不同单品备注可分两行下单（如 2 份不要辣 + 1 份正常）
    await enter('B8002');
    const split = await order(
      [
        { itemId: item['华夫牛角']!, quantity: 2, note: '不要辣' },
        { itemId: item['华夫牛角']!, quantity: 1 },
        { itemId: item['龙虾班尼迪蛋']!, quantity: 1 },
      ],
      3800 * 3 + 4200,
      { tag: 'B8002', customNote: '一起上' },
    );
    expect(split.status, JSON.stringify(split.body)).toBe(200);
    const after = await dishLinesOf(visit.B8002!);
    expect(after.map((x) => [x.name, x.quantity, x.note, x.orderNote])).toEqual([
      ['华夫牛角', 2, '不要辣', '一起上'],
      ['华夫牛角', 1, '', '一起上'],
      ['龙虾班尼迪蛋', 1, '', '一起上'],
    ]);
  });
});

describe('结果待确认', () => {
  it('查回：查不到不等于没生效；确认作废（要密码）以后原请求不再生效；已经生效的不作废、返回结果', async () => {
    const key = randomUUID();
    const lines = [{ itemId: item['华夫牛角']!, quantity: 1 }];
    expect((await api(ctx.app, pad, 'GET', `/api/emenu/orders/by-key/${key}`)).body).toEqual({ found: false, abandoned: false });
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/orders/by-key/not-a-key')).status).toBe(400);
    // 作废要对的点单密码
    const noPin = await api(ctx.app, pad, 'POST', `/api/emenu/orders/by-key/${key}/abandon`, { pin: wrongPin(clerkPin) });
    expect(noPin.status).toBe(403);
    expect(noPin.body.error.code).toBe('PIN_INVALID');
    const done = await api(ctx.app, pad, 'POST', `/api/emenu/orders/by-key/${key}/abandon`, { pin: clerkPin });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toEqual({ found: false, abandoned: true });
    expect((await api(ctx.app, pad, 'GET', `/api/emenu/orders/by-key/${key}`)).body).toEqual({ found: false, abandoned: true });
    // 迟到的原请求：整笔拒绝
    const late = await order(lines, 3800, { key, tag: 'B8001' });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('OP_ABANDONED');
    expect(await dishLinesOf(visit.B8001!)).toHaveLength(1);
    // 作废记在审计里，经办人是输密码的服务员
    const [log] = await ctx.sql<{ staffId: number }[]>`SELECT staff_id FROM audit_logs WHERE action = 'frontdesk_abandon' AND target_id = ${key}`;
    expect(Number(log!.staffId)).toBe(ctx.clerkId);

    // 已经生效的：查回、作废都返回那一单
    const key2 = randomUUID();
    expect((await order(lines, 3800, { key: key2, tag: 'B8001', table: 'B01' })).status).toBe(200);
    const found = await api(ctx.app, pad, 'GET', `/api/emenu/orders/by-key/${key2}`);
    expect(found.body).toMatchObject({ found: true, order: { total: 3800, tableName: 'B01', replayed: true } });
    const keep = await api(ctx.app, pad, 'POST', `/api/emenu/orders/by-key/${key2}/abandon`, { pin: clerkPin });
    expect(keep.body).toMatchObject({ found: true, order: { total: 3800 } });
    expect(await dishLinesOf(visit.B8001!)).toHaveLength(2);
    // 前台别的挂账的编号不能在平板上当点餐单作废
    const key3 = randomUUID();
    await api(ctx.app, ctx.clerk, 'POST', '/api/dining/orders', { clientKey: key3, visitId: visit.B8001, lines: [{ itemId: item['龙虾班尼迪蛋'], quantity: 1 }], expectedTotal: 4200 });
    const foreign = await api(ctx.app, pad, 'POST', `/api/emenu/orders/by-key/${key3}/abandon`, { pin: clerkPin });
    expect(foreign.status).toBe(409);
    expect(foreign.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await api(ctx.app, pad, 'GET', `/api/emenu/orders/by-key/${key3}`)).body).toEqual({ found: false, abandoned: false });
  });
});

describe('关掉点单密码（8.0.15；店主 2027-01-02 MX4 起默认要）', () => {
  it('默认要密码、字是放大的一档；设置能开能关，规则中心看得到', async () => {
    expect(DEFAULT_EMENU_RULES).toMatchObject({ requirePin: true, textSize: 'large' });
    expect((await admin()).rules).toMatchObject({ requirePin: true, textSize: 'large' });
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/menu')).body.rules).toMatchObject({ requirePin: true, textSize: 'large' });
    expect((await rules({ textSize: 'huge' })).status).toBe(400);
    expect((await rules({ requirePin: 'no' })).status).toBe(400);
    const off = await rules({ requirePin: false, textSize: 'design' });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect((await api(ctx.app, pad, 'GET', '/api/emenu/menu')).body.rules).toMatchObject({ requirePin: false, textSize: 'design' });
    type Entry = { key: string; isDefault: boolean; value: string };
    const catalog = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/rules')).body as Entry[];
    expect(catalog.find((r) => r.key === 'emenu_rules.requirePin')).toMatchObject({ isDefault: false, value: '不要（核对手牌与桌号后直接下单，经办人记平板的账号）' });
    expect(catalog.find((r) => r.key === 'emenu_rules.textSize')).toMatchObject({ isDefault: false, value: '设计稿原样' });
    expect((await rules({ textSize: 'large' })).status).toBe(200);
  });

  it('下单不带密码：挂到手牌、进厨房，经办人记这台平板的账号；带了密码也不看；作废也不要密码', async () => {
    await enter('A8009');
    const lines = [{ itemId: item['华夫牛角']!, quantity: 1 }];
    const key = randomUUID();
    const body = { clientKey: key, visitId: visit.A8009, tagCode: 'A8009', tableName: 'A01', guests: 2, lines, avoid: [], serve: null, customNote: '', expectedTotal: 3800 };
    const r = await api(ctx.app, pad, 'POST', '/api/emenu/orders', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ tableName: 'A01', total: 3800, quantity: 1, waiterName: '一号桌平板', replayed: false });
    expect(await dishLinesOf(visit.A8009!)).toEqual([{ name: '华夫牛角', quantity: 1, amount: 3800, postedBy: padId, status: 'active', deliverTo: 'A01', note: '', orderNote: '' }]);
    const [o] = await ctx.sql<{ waiterId: number; deviceStaffId: number }[]>`SELECT waiter_id, device_staff_id FROM emenu_orders WHERE client_key = ${key}`;
    expect({ waiterId: Number(o!.waiterId), deviceStaffId: Number(o!.deviceStaffId) }).toEqual({ waiterId: padId, deviceStaffId: padId });
    const [log] = await ctx.sql<
      { staffId: number; detail: { deviceUsername: string; noPin?: boolean } }[]
    >`SELECT staff_id, detail FROM audit_logs WHERE action = 'emenu_order' ORDER BY id DESC LIMIT 1`;
    expect(Number(log!.staffId)).toBe(padId);
    expect(log!.detail).toMatchObject({ deviceUsername: 'pad1', noPin: true });
    // 原样重提：返回第一次的结果
    expect((await api(ctx.app, pad, 'POST', '/api/emenu/orders', body)).body).toMatchObject({ total: 3800, replayed: true });
    // 带了一个不对的密码：不看，也不记输错
    const failuresBefore = (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'order_pin_failed'`)[0]!.n;
    const withBad = await order(lines, 3800, { tag: 'A8009', pin: wrongPin(clerkPin) });
    expect(withBad.status, JSON.stringify(withBad.body)).toBe(200);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'order_pin_failed'`)[0]!.n).toBe(failuresBefore);
    // 别的规矩照旧：手牌对不上、价格变了照样拒绝
    expect((await api(ctx.app, pad, 'POST', '/api/emenu/orders', { ...body, clientKey: randomUUID(), tagCode: 'A8001' })).body.error.code).toBe('TAG_CHANGED');
    expect((await api(ctx.app, pad, 'POST', '/api/emenu/orders', { ...body, clientKey: randomUUID(), expectedTotal: 100 })).status).toBe(409);
    // 没登录的、不是平板也没有点单权限的账号照样进不来
    expect((await ctx.app.inject({ method: 'POST', url: '/api/emenu/orders', payload: { ...body, clientKey: randomUUID() } })).statusCode).toBe(401);

    // 作废：不要密码，经办人记平板的账号
    const key2 = randomUUID();
    const gone = await api(ctx.app, pad, 'POST', `/api/emenu/orders/by-key/${key2}/abandon`, {});
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(gone.body).toEqual({ found: false, abandoned: true });
    const [fence] = await ctx.sql<{ staffId: number }[]>`SELECT staff_id FROM audit_logs WHERE action = 'frontdesk_abandon' AND target_id = ${key2}`;
    expect(Number(fence!.staffId)).toBe(padId);
    expect((await api(ctx.app, pad, 'POST', '/api/emenu/orders', { ...body, clientKey: key2 })).body.error.code).toBe('OP_ABANDONED');
    expect(await dishLinesOf(visit.A8009!)).toHaveLength(2);
  });

  it('再打开「点单密码」：不带密码的下单、作废马上被拒', async () => {
    expect((await rules({ requirePin: true })).status).toBe(200);
    const lines = [{ itemId: item['华夫牛角']!, quantity: 1 }];
    const body = { clientKey: randomUUID(), visitId: visit.A8009, tagCode: 'A8009', tableName: 'A01', guests: 2, lines, avoid: [], serve: null, customNote: '', expectedTotal: 3800 };
    const r = await api(ctx.app, pad, 'POST', '/api/emenu/orders', body);
    expect(r.status).toBe(400);
    expect(r.body.error.message).toContain('点单密码');
    expect((await api(ctx.app, pad, 'POST', `/api/emenu/orders/by-key/${randomUUID()}/abandon`, {})).status).toBe(400);
    expect((await order(lines, 3800, { tag: 'A8009' })).status).toBe(200);
    expect(await dishLinesOf(visit.A8009!)).toHaveLength(3);
  });
});

describe('并发与自检', () => {
  it('最后一份：两台平板同时下单只有一台成功', async () => {
    await enter('A8006');
    await enter('A8007');
    await api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${item['龙虾班尼迪蛋']}`, { remaining: 1 });
    const line = [{ itemId: item['龙虾班尼迪蛋']!, quantity: 1 }];
    const results = await Promise.all([order(line, 4200, { tag: 'A8006', table: 'A02' }), order(line, 4200, { tag: 'A8007', table: 'B01' })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('DISH_SOLD_OUT');
    await api(ctx.app, ctx.owner, 'PUT', `/api/kitchen/limits/${item['龙虾班尼迪蛋']}`, { remaining: null });
  });

  it('同一个操作编号同时提交两次：只下一单', async () => {
    const key = randomUUID();
    const line = [{ itemId: item['华夫牛角']!, quantity: 1 }];
    const results = await Promise.all([order(line, 3800, { key, tag: 'A8006', table: 'A02' }), order(line, 3800, { key, tag: 'A8006', table: 'A02' })]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results.map((r) => r.body.replayed).sort()).toEqual([false, true]);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines WHERE post_key = ${key}`)[0]!.n).toBe(1);
  });

  it('退菜以后点餐单照旧对得上；前台自检全部通过，点餐单那一条数得出张数；改坏了能查出来', async () => {
    const [line] = await ctx.sql<{ id: number }[]>`
      SELECT l.id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${visit.A8006!} AND l.name = '华夫牛角' AND l.status = 'active' LIMIT 1`;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/lines/${line!.id}/void`, { reason: '客人不要了' })).status).toBe(200);
    const g = (await api(ctx.app, pad, 'POST', '/api/emenu/ordered', { pin: clerkPin, visitId: visit.A8006, tagCode: 'A8006', tableName: 'A01' })).body;
    expect(g.tag.lines.map((l: { name: string }) => l.name)).not.toContain('华夫牛角');
    const checks = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean; label: string; detail: string }[];
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    const mine = checks.find((c) => c.key === 'emenu_orders')!;
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM emenu_orders`;
    expect(mine.detail).toContain(`${n!.n} 张`);
    expect(checks.map((c) => c.key)).toContain('emenu_orders');
    // 点餐单只追加
    await expect(ctx.sql`UPDATE emenu_orders SET guests = 9`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM emenu_orders`).rejects.toThrow();
    // 出品单的桌号被改掉（绕过保护）时自检能查出来
    await ctx.sql.begin(async (tx) => {
      await tx`ALTER TABLE kitchen_items DISABLE TRIGGER kitchen_items_guard`;
      await tx`UPDATE kitchen_items SET deliver_to = '改了' WHERE bill_line_id = ${line!.id}`;
      await tx`ALTER TABLE kitchen_items ENABLE TRIGGER kitchen_items_guard`;
    });
    const broken = ((await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { key: string; ok: boolean }[]).find((c) => c.key === 'emenu_orders')!;
    expect(broken.ok).toBe(false);
  });
});

describe('删菜与每页的图片裁切（店主 2026-12-11，docs/EMENU_STUDIO_1211.md 第 4、6 节）', () => {
  it('每页的裁切：只留这种版面的图片位置、出了范围拒绝；平板读得到；删菜从各页撤下、撤空的页删掉、裁切跟着丢；价目项目腾出来', async () => {
    const stationId = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body.stations[0].id;
    const ids: Record<string, number> = {};
    for (const name of ['删菜甲', '删菜乙']) {
      ids[name] = await addItem(ctx, { name, category: '删菜测试', price: 3600 });
    }
    await mapItems(
      ctx,
      Object.values(ids).map((id) => ({ id, stationId })),
    );
    const made: Record<string, number> = {};
    for (const name of ['删菜甲', '删菜乙']) {
      const r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name, specs: [{ itemId: ids[name] }] });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      made[name] = r.body.dishes.find((d) => d.name === name)!.id;
    }
    const c = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '删菜测试', sortOrder: 9 });
    const catId = c.body.categories.find((x) => x.name === '删菜测试')!.id;
    const version = () => admin().then((a) => a.categories.find((x) => x.id === catId)!);
    const save = async (pages: unknown[]) => api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${catId}/pages`, { version: (await version()).version, pages });
    const A = made['删菜甲']!;
    const B = made['删菜乙']!;

    expect((await save([{ layout: 'duo_row', dishIds: [A, B], crops: { 'a.photo': { x: 50, y: 50, zoom: 5 } } }])).status).toBe(400);
    const ok = await save([
      { layout: 'duo_row', dishIds: [A, B], crops: { 'a.photo': { x: 20.04, y: 30, zoom: 1.55 }, 'b.photo': { x: 60, y: 40, zoom: 2 }, 'a.text': { x: 1, y: 1, zoom: 1 } } },
      { layout: 'single_wide', dishIds: [A], crops: { photo: { x: 10, y: 90, zoom: 1 } } },
      { layout: 'list_text', dishIds: [B] },
    ]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await version()).pages).toEqual([
      { layout: 'duo_row', title: '', titleEn: '', dishIds: [A, B], crops: { 'a.photo': { x: 20, y: 30, zoom: 1.6 }, 'b.photo': { x: 60, y: 40, zoom: 2 } } },
      { layout: 'single_wide', title: '', titleEn: '', dishIds: [A], crops: { photo: { x: 10, y: 90, zoom: 1 } } },
      // 没裁过的页不带 crops（与以前一样）
      { layout: 'list_text', title: '', titleEn: '', dishIds: [B] },
    ]);
    const onPad = (await menu()).categories.find((x) => x.id === catId);
    expect(onPad?.pages.map((p) => p.crops)).toEqual([{ 'a.photo': { x: 20, y: 30, zoom: 1.6 }, 'b.photo': { x: 60, y: 40, zoom: 2 } }, { photo: { x: 10, y: 90, zoom: 1 } }, undefined]);

    // 删菜：带版本号，对不上拒绝
    const cur = (await admin()).dishes.find((d) => d.id === A)!;
    const stale = await api(ctx.app, ctx.owner, 'POST', `/api/admin/emenu/dishes/${A}/delete`, { version: cur.version - 1 || 99 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('EMENU_CHANGED');
    const before = await version();
    const del = await api<EmenuAdmin & { deleted: { name: string; pages: number; emptiedPages: number } }>(ctx.app, ctx.owner, 'POST', `/api/admin/emenu/dishes/${A}/delete`, { version: cur.version });
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(del.body.deleted).toEqual({ name: '删菜甲', pages: 2, emptiedPages: 1 });
    expect(del.body.dishes.map((d) => d.id)).not.toContain(A);
    const after = del.body.categories.find((x) => x.id === catId)!;
    expect(after.version).toBe(before.version + 1);
    // 第 1 页甲的位置空着、甲的图的裁切丢掉；只放甲的第 2 页删掉
    expect(after.pages).toEqual([
      { layout: 'duo_row', title: '', titleEn: '', dishIds: [null, B], crops: { 'b.photo': { x: 60, y: 40, zoom: 2 } } },
      { layout: 'list_text', title: '', titleEn: '', dishIds: [B] },
    ]);
    // 价目项目腾出来了
    expect(del.body.items.find((i) => i.id === ids['删菜甲'])!.dishId).toBeNull();
    const [row] = await ctx.sql<{ active: boolean; deletedBy: number | null; deleted: boolean; specs: number }[]>`
      SELECT active, deleted_by, deleted_at IS NOT NULL AS deleted, (SELECT count(*)::int FROM emenu_dish_specs WHERE dish_id = ${A}) AS specs FROM emenu_dishes WHERE id = ${A}`;
    expect(row).toEqual({ active: false, deletedBy: ctx.ownerId, deleted: true, specs: 0 });
    // 菜品表照旧不许删行；删过的再删、再改、再放进页都拒绝
    await expect(ctx.sql`DELETE FROM emenu_dishes WHERE id = ${A}`).rejects.toThrow();
    const again = await api(ctx.app, ctx.owner, 'POST', `/api/admin/emenu/dishes/${A}/delete`, { version: cur.version + 1 });
    expect(again.status).toBe(404);
    expect(again.body.error.message).toContain('已经删掉了');
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/dishes/${A}`, { ...cur, version: cur.version + 1, specs: [{ itemId: ids['删菜甲'] }] })).status).toBe(404);
    const back = await save([{ layout: 'duo_row', dishIds: [A, B] }]);
    expect(back.status).toBe(422);
    expect(back.body.error.code).toBe('DISH_DELETED');
    // 平板账号删不了
    expect((await api(ctx.app, pad, 'POST', `/api/admin/emenu/dishes/${B}/delete`, { version: 1 })).status).toBe(403);
    // 生成初稿给腾出来的价目项目重新建一道菜
    const draft = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/draft');
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    const rebuilt = draft.body.dishes.find((d) => d.specs.some((s) => s.itemId === ids['删菜甲']));
    expect(rebuilt?.id).toBeDefined();
    expect(rebuilt!.id).not.toBe(A);
  });
});

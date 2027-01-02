// 8.0.13 电子菜单整改（docs/EMENU.md 第 11 节）里服务端的部分：平板上的英文各项、设置里的中英切换 / 选项的英文 / 动效、平板菜单带出这些。
// 菜品理顺第 2 批（店主 2026-12-13 LS3，迁移 929）起，菜名、小字、介绍、口味标签、单位的英文存在菜品上（菜品管理的「图文」），
// 电子菜单的卡只管名字与规格（规格的英文还在卡上）；「英文对照表」导出 / 导入取消。
// 下单不受语言影响：交的仍是中文选项，进厨房的备注是中文。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { DEFAULT_EMENU_RULES, type EmenuAdmin, type EmenuMenu } from '../src/shared/emenu';
import type { DishesBoard } from '../src/shared/dishes';
import { createStaff } from '../src/server/modules/staff';
import { api, login, mapItems, PASSWORD, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
let pad: string;
const item: Record<string, number> = {};
const dish: Record<string, number> = {};

const admin = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
const menu = async () => (await api<EmenuMenu>(ctx.app, pad, 'GET', '/api/emenu/menu')).body;
const rules = async (patch: Record<string, unknown>) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: (await admin()).rulesRev, ...patch });
const dishOnMenu = async (id: number) =>
  (await menu()).categories
    .flatMap((c) => c.pages)
    .flatMap((p) => p.dishes)
    .find((d) => d?.id === id)!;
/** 菜品管理里这道菜的「图文」整份保存（没给的项是空的） */
const media = async (itemId: number, body: Record<string, unknown>) => {
  const rev = (await api<DishesBoard>(ctx.app, ctx.owner, 'GET', '/api/dining/dishes')).body.dishes.find((d) => d.id === itemId)!.rev;
  return api(ctx.app, ctx.owner, 'POST', `/api/dining/dishes/${itemId}/media`, { clientKey: randomUUID(), rev, ...body });
};

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'pad1', displayName: '一号桌平板', role: 'tablet', password: PASSWORD, mustChangePassword: false });
  pad = await login(ctx.app, 'pad1');
  for (const [name, price] of [
    ['砂锅焗溪鳗（大份）', 8800],
    ['砂锅焗溪鳗（小份）', 4800],
    ['龙虾班尼迪蛋', 4200],
    ['小梦若奇白葡萄酒', 28800],
  ] as const) {
    item[name] = await addItem(ctx, { name, category: '午餐', price });
  }
  const st = await api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '厨房' });
  const stationId = st.body.stations.find((s: { name: string }) => s.name === '厨房').id;
  await mapItems(
    ctx,
    Object.values(item).map((id) => ({ id, stationId })),
  );
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true })).status).toBe(200);
});

afterAll(async () => {
  await ctx?.close();
});

test('平板的英文跟着菜品走（菜品理顺第 2 批）', async ({ step }) => {
  await step('卡只管名字与规格；英文各项在菜品的「图文」里存；长度与行数有上限', async () => {
    // 卡上不再存英文：请求里带了也不存，后台看到的是菜品上的（还没填，都是空的）
    let r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name: '龙虾班尼迪蛋', nameEn: 'Not on the card', specs: [{ itemId: item['龙虾班尼迪蛋'] }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const egg = r.body.dishes.find((d) => d.name === '龙虾班尼迪蛋')!;
    dish.egg = egg.id;
    expect([egg.nameEn, egg.taglineEn, egg.descriptionEn, egg.attrsEn, egg.unitEn, egg.specs[0]!.labelEn]).toEqual(['', '', '', [], '', '']);
    const saved = await media(item['龙虾班尼迪蛋']!, { nameEn: 'Lobster Eggs Benedict', intro: '现拆龙虾肉，荷兰汁。', introEn: 'Fresh lobster with hollandaise.' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const egg2 = (await admin()).dishes.find((d) => d.id === egg.id)!;
    expect([egg2.nameEn, egg2.description, egg2.descriptionEn]).toEqual(['Lobster Eggs Benedict', '现拆龙虾肉，荷兰汁。', 'Fresh lobster with hollandaise.']);
    // 只有一个规格时规格的英文不存（与以前一样）
    r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/dishes/${egg.id}`, {
      name: egg.name,
      specs: [{ itemId: item['龙虾班尼迪蛋'], label: '', labelEn: 'Single' }],
      version: egg2.version,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.dishes.find((d) => d.id === egg.id)!.specs[0]!.labelEn).toBe('');

    // 大份 / 小份合成一张卡：规格的英文在卡上，图文跟第一个规格（大份）的菜
    r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', {
      name: '砂锅焗溪鳗',
      specs: [
        { itemId: item['砂锅焗溪鳗（大份）'], label: '大份', labelEn: 'Big' },
        { itemId: item['砂锅焗溪鳗（小份）'], label: '小份' },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const eel = r.body.dishes.find((d) => d.name === '砂锅焗溪鳗')!;
    dish.eel = eel.id;
    expect(eel.specs.map((s) => [s.label, s.labelEn])).toEqual([
      ['大份', 'Big'],
      ['小份', ''],
    ]);
    const eelMedia = {
      nameEn: 'Clay Pot Baked Stream Eel',
      tagline: '煎档',
      taglineEn: 'Pan-fried',
      intro: '砂锅慢焗，皮脆肉嫩。',
      introEn: 'Slow-baked in a clay pot until the skin is crisp.',
      unit: '份',
      unitEn: 'pot',
    };
    expect((await media(item['砂锅焗溪鳗（大份）']!, eelMedia)).status).toBe(200);
    const eel2 = (await admin()).dishes.find((d) => d.id === eel.id)!;
    expect([eel2.name, eel2.taglineEn, eel2.descriptionEn, eel2.unitEn]).toEqual(['砂锅焗溪鳗', 'Pan-fried', 'Slow-baked in a clay pot until the skin is crisp.', 'pot']);

    // 酒：口味标签与它的英文
    r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/dishes', { name: '小梦若奇白葡萄酒', specs: [{ itemId: item['小梦若奇白葡萄酒'] }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    dish.wine = r.body.dishes.find((d) => d.name === '小梦若奇白葡萄酒')!.id;
    expect((await media(item['小梦若奇白葡萄酒']!, { attrs: ['产地：法国', '年份：NV'], attrsEn: ['Origin: France', 'Vintage: NV'], unit: '瓶' })).status).toBe(200);
    expect((await admin()).dishes.find((d) => d.id === dish.wine)!.attrsEn).toEqual(['Origin: France', 'Vintage: NV']);

    // 上限（图文）
    const bad = (patch: Record<string, unknown>) => media(item['龙虾班尼迪蛋']!, patch);
    expect((await bad({ introEn: 'x'.repeat(401) })).status).toBe(400);
    expect((await bad({ taglineEn: 'x'.repeat(81) })).status).toBe(400);
    expect((await bad({ unitEn: 'x'.repeat(13) })).status).toBe(400);
    expect((await bad({ attrsEn: ['a', 'b', 'c', 'd'] })).status).toBe(400);
    expect((await bad({ attrsEn: ['x'.repeat(49)] })).status).toBe(400);
    // 上限（规格的英文，还在卡上）
    const eelNow = (await admin()).dishes.find((d) => d.id === dish.eel)!;
    const tooLong = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/dishes/${dish.eel}`, {
      name: eelNow.name,
      version: eelNow.version,
      specs: [
        { itemId: item['砂锅焗溪鳗（大份）'], label: '大份', labelEn: 'x'.repeat(17) },
        { itemId: item['砂锅焗溪鳗（小份）'], label: '小份' },
      ],
    });
    expect(tooLong.status).toBe(400);
  });
  await step('平板的菜单带出英文各项；没填的是空的（页面上显示中文）', async () => {
    let r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/categories', { name: '午餐', nameEn: 'LUNCH' });
    const c = r.body.categories.find((x) => x.name === '午餐')!;
    r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/emenu/categories/${c.id}/pages`, {
      version: c.version,
      pages: [{ layout: 'trio_row', dishIds: [dish.eel, dish.egg, dish.wine] }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 点单密码 2027-01-02 起默认要（MX4）：这一份不测它，关掉
    expect((await rules({ enabled: true, requirePin: false })).status).toBe(200);

    const eel = await dishOnMenu(dish.eel!);
    expect([eel.nameEn, eel.taglineEn, eel.descriptionEn, eel.unitEn]).toEqual(['Clay Pot Baked Stream Eel', 'Pan-fried', 'Slow-baked in a clay pot until the skin is crisp.', 'pot']);
    expect(eel.specs.map((s) => [s.label, s.labelEn])).toEqual([
      ['大份', 'Big'],
      ['小份', ''],
    ]);
    const wine = await dishOnMenu(dish.wine!);
    expect([wine.attrs, wine.attrsEn, wine.unit, wine.unitEn]).toEqual([['产地：法国', '年份：NV'], ['Origin: France', 'Vintage: NV'], '瓶', '']);
    const egg = await dishOnMenu(dish.egg!);
    expect([egg.taglineEn, egg.attrsEn]).toEqual(['', []]);
  });
});

test('设置：中英切换、选项的英文、动效', async ({ step }) => {
  await step('默认开着中英切换与动效；平板的菜单带出；能关', async () => {
    expect([DEFAULT_EMENU_RULES.langSwitch, DEFAULT_EMENU_RULES.motion, DEFAULT_EMENU_RULES.optionsEn]).toEqual([true, true, {}]);
    let m = await menu();
    expect([m.rules.langSwitch, m.rules.motion, m.rules.optionsEn]).toEqual([true, true, {}]);
    expect((await rules({ langSwitch: false, motion: false })).status).toBe(200);
    m = await menu();
    expect([m.rules.langSwitch, m.rules.motion]).toEqual([false, false]);
    expect((await rules({ langSwitch: true, motion: true })).status).toBe(200);
    expect((await rules({ langSwitch: 'yes' })).status).toBe(400);
  });
  await step('选项的英文：只留现在还有的选项、填了字的；删掉选项时它的英文跟着去掉；太长拒绝', async () => {
    let r = await rules({ optionsEn: { 不加香菜: ' No coriander ', 重辣: '', 没有这个选项: 'Nope' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as EmenuAdmin).rules.optionsEn).toEqual({ 不加香菜: 'No coriander' });
    expect((await menu()).rules.optionsEn).toEqual({ 不加香菜: 'No coriander' });
    // 删掉「不加香菜」这个选项：它的英文不留
    r = await rules({ avoidOptions: ['少辣', '重辣'] });
    expect((r.body as EmenuAdmin).rules.optionsEn).toEqual({});
    expect((await rules({ optionsEn: { 少辣: 'x'.repeat(25) } })).status).toBe(400);
    expect((await rules({ avoidOptions: DEFAULT_EMENU_RULES.avoidOptions, optionsEn: { 不加香菜: 'No coriander' } })).status).toBe(200);
  });
  await step('下单交的仍是中文选项：进厨房的备注是中文（页面切到英文只是显示）', async () => {
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'A', from: 8001, to: 8003, width: 4, zone: 'male' })).status).toBe(200);
    const checkin = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'A8001', zone: 'male' }] });
    expect(checkin.status, JSON.stringify(checkin.body)).toBe(201);
    const visitId = checkin.body.visits[0].id as number;
    const pin = (await api(ctx.app, ctx.owner, 'POST', `/api/staff/${ctx.clerkId}/order-pin`)).body.pin as string;
    const send = (avoid: string[]) =>
      api(ctx.app, pad, 'POST', '/api/emenu/orders', {
        clientKey: randomUUID(),
        visitId,
        tagCode: 'A8001',
        tableName: 'A01',
        guests: 2,
        lines: [{ itemId: item['龙虾班尼迪蛋'], quantity: 1 }],
        avoid,
        serve: null,
        customNote: 'no ice please',
        expectedTotal: 4200,
        pin,
      });
    // 交英文的选项不认（页面不会这样交）
    expect((await send(['Mild'])).body.error.code).toBe('REMARK_OPTION_INVALID');
    const ok = await send(['不加香菜']);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [k] = await ctx.sql<
      { note: string; orderNote: string }[]
    >`SELECT k.note, k.order_note FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${visitId}`;
    expect(k!.note).toBe('');
    expect(k!.orderNote).toBe('不加香菜，no ice please');
    // 已下单里带英文名（页面切到英文时用）
    const seen = await api(ctx.app, pad, 'POST', '/api/emenu/ordered', { pin, visitId, tagCode: 'A8001', tableName: 'A01' });
    expect(seen.body.tag.lines.map((l: { name: string; nameEn: string }) => [l.name, l.nameEn])).toEqual([['龙虾班尼迪蛋', 'Lobster Eggs Benedict']]);
  });
});

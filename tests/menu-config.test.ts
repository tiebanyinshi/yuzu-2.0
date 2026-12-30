// 菜单配置第 1 批（店主 2026-12-10 MC23、MC24，docs/MENU_CONFIG.md 第 4.1 节）：新权限「餐饮设置」。
// 只开了「餐饮设置」的人：改出品与桌台运营项、档口、平板点餐；和钱有关的规则、桌台、价目、电子菜单的版面都改不了（都直接调接口验）。
// 只有「电子菜单」的人：改显示上的照常，平板点餐开关、点单密码、自助餐区、忌口与起菜方式被拒。全部是合成数据。

import { existsSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { OWNER_ONLY_DINING_RULES, type DiningAdmin } from '../src/shared/dining';
import { EMENU_OPS_RULES, type DiningTabletAdmin, type EmenuAdmin } from '../src/shared/emenu';
import { PERMISSION_COLUMN, POSITION_DEFAULTS } from '../src/shared/positions';
import { ALL_PERMISSIONS, roleDefault } from '../src/shared/permissions';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
/** 只多开了「餐饮设置」的后勤账号（照餐饮部负责人在岗位权限里打开的样子） */
let lead: string;
/** 只多开了「电子菜单」的设计师账号 */
let designer: string;

const emenu = async () => (await api<EmenuAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/emenu')).body;
const dining = async () => (await api<DiningAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/dining')).body;

beforeAll(async () => {
  ctx = await setup();
  await ctx.sql`INSERT INTO settings (key, value) VALUES ('role_permissions', ${ctx.sql.json({ backoffice: { add: ['dining.settings'], remove: [] }, designer: { add: ['emenu.manage'], remove: [] } })})
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  await createStaff(ctx.sql, { username: 'menulead', displayName: '餐饮负责人', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'menudesign', displayName: '设计师', role: 'designer', password: PASSWORD, mustChangePassword: false });
  lead = await login(ctx.app, 'menulead');
  designer = await login(ctx.app, 'menudesign');
});

afterAll(async () => {
  await ctx.close();
});

describe('「餐饮设置」权限的默认归属', () => {
  it('默认只有店主、店总；归「基础数据 / 价格配置」那一列，餐饮部负责人的岗位模板不带（店主在岗位权限里打开）', () => {
    expect(ALL_PERMISSIONS).toContain('dining.settings');
    expect(roleDefault('owner', 'dining.settings')).toBe(true);
    expect(roleDefault('store_manager', 'dining.settings')).toBe(true);
    for (const r of ['duty_manager', 'clerk', 'backoffice', 'designer', 'tablet'] as const) expect(roleDefault(r, 'dining.settings'), r).toBe(false);
    expect(PERMISSION_COLUMN['dining.settings']).toBe('base');
    expect(POSITION_DEFAULTS['dining.lead']).not.toContain('dining.settings');
  });
});

test('只有「餐饮设置」', async ({ step }) => {
  await step('改出品与桌台运营项照常；改到和钱有关的任何一项都拒绝，没改的照原样带着能存', async () => {
    const before = await dining();
    const ok = await api<DiningAdmin>(ctx.app, lead, 'PUT', '/api/admin/dining/rules', { warnMinutes: before.rules.warnMinutes + 5 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.rules.warnMinutes).toBe(before.rules.warnMinutes + 5);
    // 页面交的是整份规则：和钱有关的几项没改，照常能存
    const whole = await api<DiningAdmin>(ctx.app, lead, 'PUT', '/api/admin/dining/rules', { ...ok.body.rules, dirtyAlertMinutes: ok.body.rules.dirtyAlertMinutes + 1 });
    expect(whole.status, JSON.stringify(whole.body)).toBe(200);
    const money: Record<(typeof OWNER_ONLY_DINING_RULES)[number], unknown> = {
      enabled: !before.rules.enabled,
      voidFreeCents: before.rules.voidFreeCents + 100,
      serviceFeeBp: before.rules.serviceFeeBp + 500,
      serviceFeeScope: before.rules.serviceFeeScope === 'rooms' ? 'all' : 'rooms',
      returnWindowMinutes: before.rules.returnWindowMinutes + 1,
      firstCupFree: !before.rules.firstCupFree,
      // 店主 2026-12-13 WG7：水吧赠饮每几小时一杯
      waterGiftHours: before.rules.waterGiftHours + 1,
      fruitFree: !before.rules.fruitFree,
    };
    for (const [k, v] of Object.entries(money)) {
      const r = await api(ctx.app, lead, 'PUT', '/api/admin/dining/rules', { warnMinutes: 30, [k]: v });
      expect(r.status, `${k} ${JSON.stringify(r.body)}`).toBe(403);
      expect(r.body.error.code, k).toBe('FORBIDDEN');
    }
    // 拒绝的那几次什么都没存（连一起交的 warnMinutes 也没存）
    const after = await dining();
    expect(after.rules.warnMinutes).toBe(before.rules.warnMinutes + 5);
    for (const k of OWNER_ONLY_DINING_RULES) expect(after.rules[k], k).toEqual(before.rules[k]);
    // 店主照常能改和钱有关的
    const owner = await api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { serviceFeeBp: before.rules.serviceFeeBp + 500 });
    expect(owner.status, JSON.stringify(owner.body)).toBe(200);
  });
  await step('餐段（第 2 批，MC9）：起止时间能改；餐费、「单独卖」照旧只有店主能改', async () => {
    const before = await dining();
    const shift = (i: number, p: Partial<(typeof before.rules.mealPeriods)[number]>) => before.rules.mealPeriods.map((x, j) => (j === i ? { ...x, ...p } : x));
    const first = before.rules.mealPeriods[0]!;
    for (const [what, periods] of [
      ['餐费', shift(0, { price: first.price + 100 })],
      ['单独卖', shift(0, { sellAlone: !first.sellAlone })],
      ['时间连着餐费', shift(0, { start: first.start - 15, price: first.price + 100 })],
    ] as const) {
      const r = await api(ctx.app, lead, 'PUT', '/api/admin/dining/rules', { mealPeriods: periods });
      expect(r.status, `${what} ${JSON.stringify(r.body)}`).toBe(403);
      expect(r.body.error.message, what).toContain('早餐');
    }
    expect((await dining()).rules.mealPeriods).toEqual(before.rules.mealPeriods);
    const ok = await api<DiningAdmin>(ctx.app, lead, 'PUT', '/api/admin/dining/rules', { mealPeriods: shift(0, { start: first.start - 15, end: first.end + 15 }) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.rules.mealPeriods[0]).toEqual({ ...first, start: first.start - 15, end: first.end + 15 });
    // 店主照常能改餐费；改回原样
    const owner = await api<DiningAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { mealPeriods: before.rules.mealPeriods });
    expect(owner.status, JSON.stringify(owner.body)).toBe(200);
  });
  await step('能建档口、改传菜单；桌台、价目、电子菜单的后台进不去', async () => {
    const st = await api<DiningAdmin>(ctx.app, lead, 'POST', '/api/admin/dining/stations', { name: '配置热菜' });
    expect(st.status, JSON.stringify(st.body)).toBe(200);
    const id = st.body.stations.find((s) => s.name === '配置热菜')!.id;
    expect((await api(ctx.app, lead, 'PUT', `/api/admin/dining/stations/${id}`, { name: '配置热菜', active: false })).status).toBe(200);
    // 「分组默认档口」菜品 SKU 表第 3 批删掉了（档口按菜品表每道菜勾的出，SM8）
    expect((await api(ctx.app, lead, 'GET', '/api/admin/dining/group-stations')).status).toBe(404);
    expect((await api(ctx.app, lead, 'GET', '/api/admin/dining/trays')).status).toBe(200);
    expect((await api(ctx.app, lead, 'GET', '/api/admin/dining/prep-items')).status).toBe(200);
    // 桌台、房型有低消与服务费：照旧要「管理价目」
    expect((await api(ctx.app, lead, 'POST', '/api/admin/dining/tables', { name: 'P1', area: '散桌', seats: 4 })).status).toBe(403);
    expect((await api(ctx.app, lead, 'POST', '/api/admin/dining/room-types', { name: '大包', minSpend: 100000 })).status).toBe(403);
    expect((await api(ctx.app, lead, 'GET', '/api/admin/emenu')).status).toBe(403);
    expect((await api(ctx.app, lead, 'POST', '/api/items', { name: '越权项目', category: '其他', price: 100 })).status).toBe(403);
  });

  // 审查 #363 第 1 轮 P1：房态点单卡在这一页上，读接口原来没放行「餐饮设置」，打开页面就报「取不回来」。
  // 不逐个手写：从「餐饮」后台页和它引的卡片源码里扫出全部读接口，只开了「餐饮设置」的人逐个读得到；这一页以后加卡、读接口忘了放行，这里就红
  await step('「餐饮设置」页上每张卡读得到（从源码扫出读接口逐个核对）；房态点单的设置没有了', async () => {
    const dir = 'src/client/features/admin/';
    const page = readFileSync(`${dir}DiningSection.tsx`, 'utf8');
    const files = ['DiningSection', ...[...page.matchAll(/from '\.\/([A-Za-z]+)'/g)].map((m) => m[1]!)].filter((f) => existsSync(`${dir}${f}.tsx`));
    const reads = new Set<string>();
    for (const f of files) for (const m of readFileSync(`${dir}${f}.tsx`, 'utf8').matchAll(/api\.get(?:<[^>]*>)?\(\s*(['`])(\/api\/[^'`?$]*)\1/g)) reads.add(m[2]!);
    // 「桌台」页签只给「管理价目」（桌台、房型带低消与服务费），只开了「餐饮设置」的人看不到这个页签
    const tablesOnly = ['/api/admin/dining/tables'];
    // 菜品 SKU 表第 2 批（SM28）：「房态点单能点的分类」卡片从这一页删掉了（看菜品表「其他包房」那一列），第 3 批连接口一起删了
    expect([...reads].sort()).toEqual(expect.arrayContaining(['/api/admin/dining', '/api/admin/dining/tablet', ...tablesOnly]));
    expect(reads.has('/api/admin/room-order-config')).toBe(false);
    for (const url of reads) {
      const r = await api(ctx.app, lead, 'GET', url);
      expect(r.status, `${url} ${JSON.stringify(r.body)}`).toBe(tablesOnly.includes(url) ? 403 : 200);
    }
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-order-config')).status).toBe(404);
    expect((await api(ctx.app, lead, 'PUT', '/api/admin/room-order-config', { outlets: { water: { categories: null }, fruit: { categories: null } } })).status).toBe(404);
  });
  await step('平板点餐：只收经营项，别的项不动；和电子菜单同一个版本，晚保存的被拒绝', async () => {
    const tab = await api<DiningTabletAdmin>(ctx.app, lead, 'GET', '/api/admin/dining/tablet');
    expect(tab.status, JSON.stringify(tab.body)).toBe(200);
    expect(Object.keys(tab.body.rules).sort()).toEqual([...EMENU_OPS_RULES].sort());
    const idleBefore = (await emenu()).rules.idleMinutes;
    const saved = await api<DiningTabletAdmin>(ctx.app, lead, 'PUT', '/api/admin/dining/tablet', {
      rev: tab.body.rulesRev,
      requirePin: !tab.body.rules.requirePin,
      avoidOptions: ['不要香菜', '少辣'],
      idleMinutes: idleBefore + 3,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const now = (await emenu()).rules;
    expect(now.requirePin).toBe(!tab.body.rules.requirePin);
    expect(now.avoidOptions).toEqual(['不要香菜', '少辣']);
    // 设计上的项从这里交不进去
    expect(now.idleMinutes).toBe(idleBefore);
    // 旧版本：拒绝
    const stale = await api(ctx.app, lead, 'PUT', '/api/admin/dining/tablet', { rev: tab.body.rulesRev, requirePin: tab.body.rules.requirePin });
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
  });
  // 店主 2026-12-15：库里氛围大图的编号存成了文字（"12"），点单密码点「要」存不了，报英文的 expected number, received string
  await step('平板点餐：库里没动的项存成了文字（氛围大图编号 "12"）或指向没有的图，改点单密码照样存得上；电子菜单那边也存得上', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5X8AAAAASUVORK5CYII=';
    const img = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/emenu/images', { mime: 'image/png', data: png });
    expect(img.status, JSON.stringify(img.body)).toBe(201);
    const stored = async (value: Record<string, unknown>) => {
      const [row] = await ctx.sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'emenu_rules'`;
      await ctx.sql`UPDATE settings SET value = ${ctx.sql.json({ ...row!.value, ...value } as never)} WHERE key = 'emenu_rules'`;
    };
    const flipPin = async () => {
      const tab = await api<DiningTabletAdmin>(ctx.app, lead, 'GET', '/api/admin/dining/tablet');
      const r = await api<DiningTabletAdmin>(ctx.app, lead, 'PUT', '/api/admin/dining/tablet', { rev: tab.body.rulesRev, requirePin: !tab.body.rules.requirePin });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.rules.requirePin).toBe(!tab.body.rules.requirePin);
    };

    // 编号存成了文字：读出来是数字，改点单密码存得上，存回去也是数字
    await stored({ coverImageId: String(img.body.id), idleMinutes: '7' });
    expect((await emenu()).rules).toMatchObject({ coverImageId: img.body.id, idleMinutes: 7 });
    await flipPin();
    const [after] = await ctx.sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'emenu_rules'`;
    expect(after!.value).toMatchObject({ coverImageId: img.body.id, idleMinutes: 7 });
    // 电子菜单那边（设计师）改显示上的项也存得上
    const admin = await emenu();
    const design = await api<EmenuAdmin>(ctx.app, designer, 'PUT', '/api/admin/emenu/rules', { rev: admin.rulesRev, motion: !admin.rules.motion });
    expect(design.status, JSON.stringify(design.body)).toBe(200);

    // 认不出的编号当没有大图；指向没有的图、这次又没换大图的，不拦改点单密码
    await stored({ coverImageId: 'abc' });
    expect((await emenu()).rules.coverImageId).toBeNull();
    await flipPin();
    await stored({ coverImageId: 999_999 });
    await flipPin();
    // 换成没有的图照旧拒绝
    const cur = await emenu();
    const bad = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: cur.rulesRev, coverImageId: 999_998 });
    expect(bad.status, JSON.stringify(bad.body)).toBe(422);
    await stored({ coverImageId: null });
  });
});

test('只有「电子菜单」', async ({ step }) => {
  await step('改显示上的照常；改到平板点餐的经营项拒绝；「餐饮设置」的接口进不去', async () => {
    let admin = (await api<EmenuAdmin>(ctx.app, designer, 'GET', '/api/admin/emenu')).body;
    const ok = await api<EmenuAdmin>(ctx.app, designer, 'PUT', '/api/admin/emenu/rules', { rev: admin.rulesRev, idleMinutes: 7 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.rules.idleMinutes).toBe(7);
    admin = ok.body;
    // 整份交上来、经营项没改：照常能存
    const whole = await api<EmenuAdmin>(ctx.app, designer, 'PUT', '/api/admin/emenu/rules', { ...admin.rules, rev: admin.rulesRev, motion: !admin.rules.motion });
    expect(whole.status, JSON.stringify(whole.body)).toBe(200);
    admin = whole.body;
    const ops: Record<(typeof EMENU_OPS_RULES)[number], unknown> = {
      enabled: !admin.rules.enabled,
      requirePin: !admin.rules.requirePin,
      avoidOptions: [...admin.rules.avoidOptions, '设计师加的'],
      serveOptions: [...admin.rules.serveOptions, '设计师加的'],
    };
    for (const [k, v] of Object.entries(ops)) {
      const r = await api(ctx.app, designer, 'PUT', '/api/admin/emenu/rules', { rev: admin.rulesRev, [k]: v });
      expect(r.status, `${k} ${JSON.stringify(r.body)}`).toBe(403);
    }
    const after = (await emenu()).rules;
    for (const k of EMENU_OPS_RULES) expect(after[k], k).toEqual(admin.rules[k]);
    expect((await api(ctx.app, designer, 'GET', '/api/admin/dining/tablet')).status).toBe(403);
    expect((await api(ctx.app, designer, 'PUT', '/api/admin/dining/rules', { warnMinutes: 40 })).status).toBe(403);
    expect((await api(ctx.app, designer, 'POST', '/api/admin/dining/stations', { name: '设计师的档口' })).status).toBe(403);
  });
  await step('店主两样都有：电子菜单那边照旧能改平板点餐的经营项', async () => {
    const admin = await emenu();
    const r = await api<EmenuAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/emenu/rules', { rev: admin.rulesRev, requirePin: !admin.rules.requirePin });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.rules.requirePin).toBe(!admin.rules.requirePin);
  });
});

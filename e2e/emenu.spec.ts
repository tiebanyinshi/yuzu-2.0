// 8.0.10 点餐系统 · 平板电子菜单的浏览器验收（docs/EMENU.md 第 10 节）。
// ① 会写数据的整套流程（只在门店电脑这一组执行一次；平板那一段另开 1024×768 的浏览器窗口）：
//    后台排菜单（分类、版面搜索选菜、设置；菜的图文在「菜品图文」页签，菜品管理的「图文」跳过去）→ 员工账号里给服务员生成点单密码、本人在「修改密码」页重新生成
//    →「点餐平板」账号首次登录改密码后直接进点餐页，别的页面与接口进不去 → 不输密码选区域、点桌、填手牌和人数（不写库）→ 翻页、加菜、
//    多规格进详情选、搜索 → 未下单里加减、备注 → 旧的点单密码被拒、新的下单成功（这时才开台）→ 自动回选桌页 → 已下单要输点单密码才看得到；
//    前台账单与厨房屏有这一单（经办人是服务员、带桌号与整单备注）；沽清后平板标「已售罄」；点手牌结束点餐。
//    进门步骤是店主 2027-01-02 起的免密流程（docs/EMENU_BUFFET_DRINKS.md 第 2 节），共用的在 emenu-tablet.ts。
// ② 各尺寸（门店电脑、平板横屏、平板竖屏）：合成菜单代替接口、只读——整页按 1024×768 等比缩放、不出滚动条，
//    1024×768 时几处文字正好在设计稿量的位置上。
// ③ 8.0.13（docs/EMENU.md 第 11 节，合成菜单、只读）：「中 | EN」切换（录了英文的显示英文、没录的显示中文、切回来位置不变、
//    结束点餐回到中文、后台关掉就没有开关）；键盘弹起（正在输入时窗口变矮）页面不缩放、结果列表在键盘上面；
//    拖动翻页与两头的回弹、关掉菜品详情时留一个退场的影子、「减少动态效果」时都没有。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan、前台 xiaozhou，密码 yuzu2026。
// 专用的菜品、档口、分类（E2E 开头）与平板账号 e2epad 留着下次沿用；结束时关掉平板点餐与餐饮、停用平板账号，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import type { DiningAdmin, KitchenBoard } from '../src/shared/dining';
import type { DishesBoard } from '../src/shared/dishes';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MEAL_PERIOD_KEYS } from '../src/shared/dining-meals';
import type { EmenuAdmin, EmenuMenu } from '../src/shared/emenu';
import type { EmenuMenuAdmin, TabletTables, TabletZones } from '../src/shared/emenu-menus';
import type { StaffRecord } from '../src/shared/types';
import { closeOrderTable, ORDER_TABLE_AREA, prepareOrderTable } from './dining-table';
import { ensureDish } from './dish-fixture';
import { DESK_PIN, enterViaDesk, expectDesk, fillSeat, mockDesk } from './emenu-tablet';
import { afterPasswordChange, loginThroughPortal as login } from './portal';
import { logoutByApi } from './session';

const PAD = { username: 'e2epad', password: 'e2e-pad-2026' };
const CATEGORY = 'E2E 平板点餐';
const STATION = 'E2E 热菜';
const ITEMS = [
  { name: 'E2E 平板砂锅鱼（大份）', price: 8800 },
  { name: 'E2E 平板砂锅鱼（小份）', price: 4200 },
  { name: 'E2E 平板小炒肉', price: 4800 },
  { name: 'E2E 平板柠檬茶', price: 1500 },
] as const;
const FISH = { name: 'E2E 平板砂锅鱼', nameEn: 'E2E Casserole Fish', specs: [ITEMS[0], ITEMS[1]] };
const PORK = { name: 'E2E 平板小炒肉', nameEn: 'E2E Stir Fried Pork', specs: [ITEMS[2]] };
const TEA = { name: 'E2E 平板柠檬茶', nameEn: 'E2E Lemon Tea', specs: [ITEMS[3]] };

async function loginStaff(page: Page, username: string) {
  await login(page, username);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const noScroll = async (page: Page) =>
  expect(await page.evaluate(() => [document.documentElement.scrollWidth - window.innerWidth, document.documentElement.scrollHeight - window.innerHeight])).toEqual([0, 0]);

interface BoardTag {
  code: string;
  zone: 'male' | 'female';
  kind: 'normal' | 'vip';
  active: boolean;
  locked: boolean;
  visit: { id: number } | null;
}
type Line = { id: number; name: string; quantity: number; status: string; source: string; kitchen: { status: string; note: string } | null };

/** 店主：专用的价目项目、档口、平板上的卡与菜品的图文、分类（接口办理），餐饮开着；版面与开关留给页面上做。返回菜品与项目的编号 */
async function prepareByApi(page: Page) {
  let dining = await getJson<DiningAdmin>(page, '/api/admin/dining');
  const station = dining.stations.find((s) => s.name === STATION);
  if (!station) dining = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name: STATION });
  else if (!station.active) dining = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${station.id}`, { name: STATION, sortOrder: station.sortOrder, active: true });
  const stationId = dining.stations.find((s) => s.name === STATION)!.id;
  const ids = new Map<string, number>();
  for (const it of ITEMS) ids.set(it.name, await ensureDish(page.request, { name: it.name, category: 'E2E 平板', price: it.price, slot: 'restaurant:餐饮', stationId }));
  const itemId = (name: string) => ids.get(name)!;
  await send(page, 'put', '/api/admin/dining/rules', { enabled: true, trackServed: true, warnMinutes: 15 });
  // 上一轮留下的沽清先取消
  for (const it of ITEMS) await send(page, 'put', `/api/kitchen/limits/${itemId(it.name)}`, { remaining: null });

  // 平板上的图文跟着菜品走（菜品理顺第 2 批）：英文名、介绍、单位写在菜上；几个规格合一张卡的读第一个规格的那道菜
  const dishes = (await getJson<DishesBoard>(page, '/api/dining/dishes')).dishes;
  for (const d of [FISH, PORK, TEA]) {
    const row = dishes.find((x) => x.id === itemId(d.specs[0]!.name))!;
    const description = d === FISH ? 'E2E：砂锅慢焗的鱼。' : '';
    await send(page, 'post', `/api/dining/dishes/${row.id}/media`, {
      clientKey: randomUUID(),
      rev: row.rev,
      menuName: '',
      nameEn: d.nameEn,
      tagline: '',
      taglineEn: '',
      intro: description,
      // 有中文介绍就要有英文介绍，才能在版面里选（MU13、MU44）；第 ①′ 步再在页面上改成要核对的那一句
      introEn: d === FISH ? 'E2E casserole fish.' : '',
      unit: '份',
      unitEn: '',
      attrs: [],
      attrsEn: [],
      imageId: null,
      detailImageId: null,
    });
  }
  // 平板要有一份启用的菜单（电子菜单第 E2 批）：别的用例（emenu-menus.spec）可能只留下停用的、只管午餐的菜单。电子菜单第 E3 批起平板每餐只列管这一餐的菜单：别的用例建的菜单可能只管午餐，什么时候跑都要有一份管全天的排在最前——
  // 「现在的菜单」开回来、全天全位置、排在最前（没有就建一份）
  const menusNow = await getJson<{ menus: EmenuMenuAdmin[]; tabletMenuId: number | null }>(page, '/api/admin/emenu/menus');
  const allDay = { nameEn: 'Menu', rooms: true, allZones: true, periods: [...MEAL_PERIOD_KEYS], active: true, sortOrder: -1000 };
  const named = menusNow.menus.find((m) => m.name === '现在的菜单');
  if (named) await send(page, 'put', `/api/admin/emenu/menus/${named.id}`, { ...named, ...allDay });
  else await send(page, 'post', '/api/admin/emenu/menus', { name: '现在的菜单', ...allDay });
  const tabletMenuId = (await getJson<{ tabletMenuId: number | null }>(page, '/api/admin/emenu/menus')).tabletMenuId;
  expect(tabletMenuId).toBe(named?.id ?? (await getJson<{ menus: EmenuMenuAdmin[] }>(page, '/api/admin/emenu/menus')).menus.find((m) => m.name === '现在的菜单')!.id);
  let admin = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
  for (const d of [FISH, PORK, TEA]) {
    // 规格的英文（小份 → Half）仍写在卡上：大份 / 小份合一张卡是老做法，新菜在价目表里写成规格（MC28）
    const specs = d.specs.map((s) => ({
      itemId: itemId(s.name),
      label: d.specs.length > 1 ? (s.name.includes('大份') ? '大份' : '小份') : '',
      labelEn: d.specs.length > 1 && s.name.includes('小份') ? 'Half' : '',
    }));
    const body = { name: d.name, specs };
    const old = admin.dishes.find((x) => x.name === d.name);
    admin = old
      ? await send<EmenuAdmin>(page, 'put', `/api/admin/emenu/dishes/${old.id}`, { ...body, active: true, version: old.version })
      : await send<EmenuAdmin>(page, 'post', '/api/admin/emenu/dishes', body);
  }
  // 分类留着就清空各页（下面在页面上重新排）；设置恢复默认、先关着
  const cat = admin.categories.find((c) => c.name === CATEGORY && c.menuId === tabletMenuId);
  if (cat) {
    admin = await send<EmenuAdmin>(page, 'put', `/api/admin/emenu/categories/${cat.id}`, {
      name: CATEGORY,
      nameEn: 'E2E TABLET',
      sortOrder: cat.sortOrder,
      active: true,
      version: cat.version,
    });
    const again = admin.categories.find((c) => c.name === CATEGORY)!;
    admin = await send<EmenuAdmin>(page, 'put', `/api/admin/emenu/categories/${again.id}/pages`, { version: again.version, pages: [] });
  }
  admin = await send<EmenuAdmin>(page, 'put', '/api/admin/emenu/rules', {
    rev: admin.rulesRev,
    enabled: false,
    avoidOptions: ['不加香菜', '不加辣椒', '少辣', '不加洋葱', '不加香葱', '重辣'],
    serveOptions: ['即起', '慢起'],
    idleMinutes: 10,
    // 这一条走的是「要点单密码」（店主 2027-01-02 起的默认）「设计稿原样」的一套；放大、不要密码的那一套另有用例
    requirePin: true,
    textSize: 'design',
  });
  const dishId = (name: string) => admin.dishes.find((x) => x.name === name)!.id;
  return { itemId, dishId, hadCategory: !!cat, tables: admin.tables, menuId: tabletMenuId! };
}

/** 店主：平板账号 e2epad（没有就建、停用的启用），每次都重置出一个临时密码 */
async function prepareTablet(page: Page): Promise<{ id: number; temporaryPassword: string }> {
  let staff = await getJson<StaffRecord[]>(page, '/api/staff');
  let pad = staff.find((s) => s.username === PAD.username);
  if (!pad) {
    await send(page, 'post', '/api/staff', { username: PAD.username, displayName: 'E2E 点餐平板', role: 'tablet', duties: [] });
    staff = await getJson<StaffRecord[]>(page, '/api/staff');
    pad = staff.find((s) => s.username === PAD.username)!;
  } else if (!pad.active || pad.role !== 'tablet') {
    await send(page, 'put', `/api/staff/${pad.id}`, { displayName: pad.displayName, role: 'tablet', duties: [], active: true });
  }
  const { temporaryPassword } = await send<{ temporaryPassword: string }>(page, 'post', `/api/staff/${pad.id}/reset-password`);
  return { id: pad.id, temporaryPassword };
}

const tabletContext = (browser: Browser, baseURL: string | undefined) =>
  browser.newContext({ baseURL, viewport: { width: 1024, height: 768 }, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });

/** 合成的菜单（只读用例用，代替接口）：两个分类，一页「两菜 · 并排」、一页「分类封面」。默认是「要点单密码」「设计稿原样」，rules 可以改 */
function syntheticMenu(rules: Partial<EmenuMenu['rules']> = {}): EmenuMenu {
  const dish = (id: number, name: string, nameEn: string, price: number) => ({
    id,
    name,
    nameEn,
    tagline: '',
    description: '',
    attrs: [],
    unit: '份',
    taglineEn: '',
    descriptionEn: '',
    attrsEn: [],
    unitEn: '',
    imageUrl: null,
    detailUrl: null,
    specs: [{ itemId: 9000 + id, label: '', labelEn: '', price, state: 'ok' as const, remaining: null }],
  });
  return {
    serverTime: new Date().toISOString(),
    businessDate: '2026-11-11',
    enabled: true,
    rules: {
      footerText: 'COPYRIGHT©2026 汤崎 ALL RIGHTS RESERVED',
      avoidOptions: ['不加香菜'],
      serveOptions: ['即起'],
      idleMinutes: 0,
      langSwitch: true,
      optionsEn: {},
      motion: true,
      requirePin: true,
      textSize: 'design',
      coverUrl: null,
      ...rules,
    },
    categories: [
      {
        id: 1,
        name: '西式午餐',
        nameEn: 'WESTERN LUNCH',
        open: true,
        pages: [
          {
            layout: 'duo_row',
            title: '',
            titleEn: '',
            dishes: [dish(1, '温泉蛋黑松露奶油意粉', 'Hot Spring Egg And Black Truffle Cream Spaghetti', 4200), dish(2, '和牛牛肉汉堡', 'Wagyu Beef Burger', 4200)],
          },
        ],
      },
      {
        id: 2,
        name: '中式午餐',
        nameEn: 'CHINESE LUNCH',
        open: true,
        pages: [{ layout: 'cover', title: '', titleEn: '', dishes: [dish(3, '广式猪脚姜浸花胶', 'Cantonese Pork Trotter Ginger Vinegar Fish Maw', 4200)] }],
      },
    ],
    tables: [],
  };
}

/** 合成的接口（只读用例用）：菜单与选桌页（不输密码的几条只读接口）；写请求一律掐掉并记下来 */
async function mockEmenu(page: Page, menu: () => EmenuMenu): Promise<string[]> {
  const writes: string[] = [];
  await page.route('**/api/emenu/**', (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') {
      writes.push(url.pathname);
      return route.abort();
    }
    if (url.pathname === '/api/emenu/menu') return route.fulfill({ json: menu() });
    return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没有' } } });
  });
  // 选桌页：区域、桌、核对手牌的合成接口
  await mockDesk(page);
  return writes;
}

/**
 * 「分类与版面」里给一个位置选菜（店主 2026-12-13 起是能搜的下拉，dishPicker.tsx）：点开、点那道菜；
 * 位置上换成了这道菜（按钮的 data-value）才算选上
 */
async function pickDish(page: Page, slot: string, dishId: number) {
  await page.getByTestId(slot).click();
  await page.getByTestId(`emenu-admin-slot-option-d${dishId}`).click();
  await expect(page.getByTestId(slot)).toHaveAttribute('data-value', String(dishId));
}

/** 清掉这台浏览器里平板点餐页存的东西（这一次点餐、待确认的记录） */
const clearEmenuStorage = (page: Page) =>
  page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith('yuzu.emenu.'))
      .forEach((k) => localStorage.removeItem(k)),
  );

/** 没下单的菜（按「桌 + 手牌」留在这台平板上，docs/EMENU_BUFFET_DRINKS.md 第 2.3 节） */
const parkedCarts = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('yuzu.emenu.parked.v1') ?? '[]') as { table: string; visitId: number; cart: { itemId: number; quantity: number }[]; heldBy?: string }[]);

/** 平板开台用的专用桌（区域「E2E 点单区」，收费位置） */
const TABLET_TABLE = 'E2E平板01';

test.describe('8.0.10 点餐系统 · 平板电子菜单', () => {
  test('后台排菜单、发点单密码 → 平板账号登录 → 点餐、备注、服务员确认下单 → 账单与厨房屏 → 沽清 → 结束点餐', async ({ page, browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '会写数据的流程只在门店电脑这一组执行一次（平板那一段另开 1024×768 的窗口）');
    test.setTimeout(300_000);
    await loginStaff(page, 'linlan');
    const clerkPage = await (await browser.newContext({ baseURL, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })).newPage();
    const pad = await (await tabletContext(browser, baseURL)).newPage();
    let visitId: number | null = null;
    let tableUsed: string | null = null;
    let padId: number | null = null;
    try {
      // 选桌页要有一张收费桌：先建好专用桌与它的区域，再建菜（新建的菜默认勾建的时候已有的位置）
      await prepareOrderTable(page.request, TABLET_TABLE);
      await closeOrderTable(page.request, TABLET_TABLE);
      const prep = await prepareByApi(page);
      const fishId = prep.dishId(FISH.name);
      const porkId = prep.dishId(PORK.name);
      const teaId = prep.dishId(TEA.name);
      const [fishBig, fishSmall, porkItem, teaItem] = ITEMS.map((it) => prep.itemId(it.name)) as [number, number, number, number];

      // ① 后台「电子菜单」：还没开时列出还差什么；建分类（上一轮留着的沿用）、排两页、保存
      await page.goto('/admin/emenu');
      await expect(page.getByTestId('emenu-admin-status')).toContainText('平板点餐还没开启');
      // 8.0.17：页签写进地址，第一个是「设置」；分类与版面是第二个
      await page.getByTestId('subnav-pages').click();
      await expect(page).toHaveURL(/\/admin\/emenu\/pages$/);
      if (!prep.hadCategory) {
        await page.getByTestId('emenu-admin-category-new').click();
        const dialog = page.getByRole('dialog').filter({ hasText: '新建分类' });
        await dialog.getByLabel('名称', { exact: true }).fill(CATEGORY);
        await dialog.getByLabel('英文名').fill('E2E TABLET');
        await dialog.getByTestId('emenu-admin-category-save').click();
        await expect(page.getByText(`已新建分类「${CATEGORY}」`)).toBeVisible();
      }
      await page.getByTestId(`emenu-admin-category-${CATEGORY}`).click();
      await page.getByTestId('emenu-admin-page-add').click();
      await page.getByTestId('emenu-admin-page-layout-0').selectOption('duo_row');
      await pickDish(page, 'emenu-admin-slot-0-0', porkId);
      // 同一道菜放两次：页面上先说、不能保存
      await pickDish(page, 'emenu-admin-slot-0-1', porkId);
      await expect(page.getByTestId('emenu-admin-page-problem-0')).toContainText('放了两次');
      await expect(page.getByTestId('emenu-admin-pages-save')).toBeDisabled();
      await pickDish(page, 'emenu-admin-slot-0-1', teaId);
      await page.getByTestId('emenu-admin-page-add').click();
      await page.getByTestId('emenu-admin-page-layout-1').selectOption('list_text');
      await page.getByTestId('emenu-admin-page-title-1').fill('招牌');
      await pickDish(page, 'emenu-admin-slot-1-0', fishId);
      // 预览照平板的样子画：第 1 页里有这两道菜
      await expect(page.getByTestId('emenu-admin-page-0').getByTestId('emenu-admin-preview')).toContainText(PORK.name);
      await expect(page.getByTestId('emenu-admin-page-0').getByTestId('emenu-admin-preview')).toContainText(TEA.name);
      await page.getByTestId('emenu-admin-pages-save').click();
      await expect(page.getByText(`「${CATEGORY}」的版面已保存`)).toBeVisible();
      // 菜品管理的「图文」跳到 Design → 电子菜单 → 菜品图文、打开这道菜（店主 2026-12-14 MU3）：改小炒肉的小字与英文名
      await page.goto('/admin/dining/dishes');
      await page.getByTestId('dishes-search').fill(PORK.name);
      await page.getByTestId(`dish-media-${PORK.name}`).click();
      const dishDialog = page.getByTestId('dish-media-dialog');
      await dishDialog.getByTestId('dish-media-tagline').fill('例份');
      await dishDialog.getByTestId('dish-media-name-en').fill('E2E Wok Fried Pork');
      await page.getByTestId('dish-media-save').click();
      await expect(page.getByText(`「${PORK.name}」的平板图文已保存`)).toBeVisible();
      // 打开平板点餐：菜单配置第 1 批（店主 2026-12-10）起在「餐饮 → 餐饮设置」的「平板点餐」里
      await page.goto('/admin/dining/settings');
      const tabletOps = page.getByTestId('dining-tablet-card');
      await tabletOps.getByRole('radiogroup', { name: '平板点餐' }).getByRole('radio', { name: '开启' }).click();
      await tabletOps.getByTestId('dining-tablet-save').click();
      await expect(page.getByText('平板点餐的设置已保存')).toBeVisible();
      // 规则总表里有这一项
      await page.goto('/admin/settings');
      await expect(page.getByText('平板点餐', { exact: true }).first()).toBeVisible();

      // ①′ 8.0.13 英文：砂锅鱼的英文介绍写在第一个规格（大份）那道菜的「图文」里；合一张卡的照它显示
      await page.goto('/admin/dining/dishes');
      await page.getByTestId('dishes-search').fill(ITEMS[0].name);
      await page.getByTestId(`dish-media-${ITEMS[0].name}`).click();
      await page.getByTestId('dish-media-dialog').getByTestId('dish-media-intro-en').fill('E2E: fish slow-baked in a clay pot.');
      await page.getByTestId('dish-media-save').click();
      await expect(page.getByText(`「${ITEMS[0].name}」的平板图文已保存`)).toBeVisible();

      // ② 员工账号：给前台小周生成点单密码（只显示一次）；岗位里有「点餐平板」
      const tablet = await prepareTablet(page);
      padId = tablet.id;
      await page.goto('/admin/staff');
      await expect(page.getByText('E2E 点餐平板')).toBeVisible();
      await page.getByTestId('staff-pin-xiaozhou').click();
      await page.getByTestId('staff-pin-make').click();
      const firstPin = (await page.getByTestId('staff-secret').innerText()).trim();
      expect(firstPin).toMatch(/^\d{6}$/);
      await page.getByRole('button', { name: '我已告知' }).click();
      await expect(page.getByTestId('staff-pin-badge-xiaozhou')).toBeVisible();
      // 本人在「修改密码」页重新生成：旧的马上失效
      await loginStaff(clerkPage, 'xiaozhou');
      await clerkPage.goto('/crm/password');
      const card = clerkPage.getByTestId('order-pin-card');
      await expect(card.getByTestId('order-pin-status')).toContainText('已有点单密码');
      await card.getByTestId('order-pin-make').click();
      await card.getByTestId('order-pin-confirm').click();
      const pin = (await card.getByTestId('order-pin-value').innerText()).trim();
      expect(pin).toMatch(/^\d{6}$/);
      expect(pin).not.toBe(firstPin);

      // ③ 接待一位客人（接口办理）
      const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
      const tag = board.tags
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit)
        .map((t) => t.code)
        .reverse()[0]!;
      await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 平板点餐客人' }] });
      visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;

      // ④ 平板：「点餐平板」账号首次登录先改密码，之后直接进点餐页；别的页面回到点餐页，门店系统别的接口被拒
      await login(pad, PAD.username, tablet.temporaryPassword);
      await expect(pad.getByRole('heading', { name: '设置你的密码' })).toBeVisible({ timeout: 30_000 });
      await pad.fill('#cur', tablet.temporaryPassword);
      await pad.fill('#new', PAD.password);
      await pad.fill('#confirm', PAD.password);
      await pad.getByRole('button', { name: '保存新密码' }).click();
      await afterPasswordChange(pad);
      await expect(pad).toHaveURL(/\/emenu$/, { timeout: 30_000 });
      // 平板打开就是选桌页，不锁、不用输点单密码（店主 2027-01-02 MX1）
      await expectDesk(pad);
      await expect(pad.getByTestId('emenu-desk-pin')).toHaveCount(0);
      await noScroll(pad);
      await pad.goto('/admin');
      await expect(pad).toHaveURL(/\/emenu$/);
      await pad.goto('/crm/frontdesk');
      await expect(pad).toHaveURL(/\/emenu$/);
      expect((await pad.request.get('/api/members?q=1')).status()).toBe(403);
      expect((await pad.request.get('/api/frontdesk/board')).status()).toBe(403);

      // ⑤ 选桌页：选区域（只有一个能点的直接进）→ 这一餐有几份菜单的选平板用的那一份 → 点一张空的收费桌
      const zone = (await getJson<TabletZones>(pad, '/api/emenu/zones')).zones.find((z) => z.name === ORDER_TABLE_AREA)!;
      expect(zone.buffet).toBe(false);
      expect(zone.menus.map((x) => x.id)).toContain(prep.menuId);
      const deskTables = await getJson<TabletTables>(pad, `/api/emenu/tables?zone=${zone.id}`);
      expect(deskTables.tables.find((t) => t.name === TABLET_TABLE)).toMatchObject({ state: 'free', buffet: false });
      const table = TABLET_TABLE;
      tableUsed = table;
      const zoneKey = pad.getByTestId(`emenu-desk-zone-${zone.id}`);
      const menuPick = pad.getByTestId(`emenu-desk-menu-${prep.menuId}`);
      const tableKey = pad.getByTestId(`emenu-desk-table-${table}`);
      // 等区域取回来：取回来之前哪一样都还没有，不能当成「不用选」
      await expect(zoneKey.or(menuPick).or(tableKey)).toBeVisible();
      if (await zoneKey.isVisible()) await zoneKey.click();
      await expect(menuPick.or(tableKey)).toBeVisible();
      if (await menuPick.isVisible()) await menuPick.click();
      await expect(pad.getByTestId('emenu-desk-zone-name')).toHaveText(ORDER_TABLE_AREA);
      await expect(tableKey).toHaveAttribute('data-state', 'free');
      await tableKey.click();
      // 手牌和人数（MX2）：人数点快捷键 3，手牌用键盘打（扫码枪也是这样进来的），回车马上进菜单，不经过欢迎页
      await expect(pad.getByTestId('emenu-desk-seat')).toBeVisible();
      await pad.getByTestId('emenu-desk-seat-guests-3').click();
      await pad.getByTestId('emenu-desk-seat-tag').click();
      await pad.keyboard.type(tag);
      await expect(pad.getByTestId('emenu-desk-seat-tag')).toHaveValue(tag);
      await pad.keyboard.press('Enter');
      await expect(pad.getByTestId('emenu-header')).toBeVisible();
      await expect(pad.getByTestId('emenu-start')).toHaveCount(0);
      // 选桌、填手牌只核对不写库（MX3）：收银桌台看板上这张桌还是空的，下单那一刻才开台
      const tile = async () => (await getJson<{ tables: { name: string; session: { guests: number } | null }[] }>(page, '/api/dining/tables')).tables.find((t) => t.name === table);
      expect((await tile())?.session).toBeNull();
      await expect(pad.getByTestId('emenu-tag')).toContainText(tag);

      // ⑥ 菜单：点分类页签到这一类的第 1 页；单规格的直接加，多规格的进详情选
      const menu = await getJson<EmenuMenu>(page, '/api/emenu/menu');
      const cat = menu.categories.find((c) => c.name === CATEGORY)!;
      expect(cat.pages.map((p) => p.layout)).toEqual(['duo_row', 'list_text']);
      await pad.getByTestId(`emenu-cat-${cat.id}`).click();
      const page1 = pad.locator('[data-layout=duo_row]').filter({ has: pad.getByTestId(`emenu-dish-${porkId}`) });
      await expect(page1.getByTestId(`emenu-dish-${porkId}`)).toContainText(PORK.name);
      await expect(page1.getByTestId(`emenu-dish-${porkId}`)).toContainText('(例份)');
      await expect(page1.getByTestId(`emenu-dish-${porkId}`)).toContainText('48');
      // 8.0.13 点「EN」：后台刚录的英文显示出来（对照表导入的英文名、内置的单位）；再点换回中文接着点
      await pad.getByTestId('emenu-lang').click();
      await expect(page1.getByTestId(`emenu-name-${porkId}`)).toContainText('E2E Wok Fried Pork');
      await expect(page1.getByTestId(`emenu-dish-${porkId}`)).toContainText('/portion');
      await pad.getByTestId('emenu-lang').click();
      await expect(page1.getByTestId(`emenu-name-${porkId}`)).toContainText(PORK.name);
      await page1.getByTestId(`emenu-add-${porkId}`).click();
      await page1.getByTestId(`emenu-add-${porkId}`).click();
      await expect(pad.getByTestId('emenu-order-count')).toHaveText('2');
      // 搜索：跳到那道菜所在的页
      await pad.getByTestId('emenu-search-open').click();
      await pad.getByTestId('emenu-search-input').fill('砂锅鱼');
      await pad.getByTestId(`emenu-search-hit-${fishId}`).click();
      const fishRow = pad.getByTestId(`emenu-dish-${fishId}`);
      await expect(fishRow).toBeInViewport();
      await expect(pad.locator('[data-layout=list_text]').filter({ has: fishRow }).getByTestId('emenu-vtitle')).toHaveText('招牌');
      // 文字陈列的加号紧跟在名称后面（8.1.5），间距是加号大小的 2 倍（8.1.14 品牌部：大图 + 文字、文字陈列 2 倍）
      const fishName = (await pad.getByTestId(`emenu-name-${fishId}`).boundingBox())!;
      const fishAdd = (await pad.getByTestId(`emenu-add-${fishId}`).boundingBox())!;
      expect((fishAdd.x - (fishName.x + fishName.width)) / fishAdd.width).toBeCloseTo(2, 1);
      // 多规格：点加号进详情，选「小份」再加
      await pad.getByTestId(`emenu-add-${fishId}`).click();
      const detail = pad.getByTestId('emenu-detail');
      await expect(detail.getByTestId('emenu-detail-name')).toContainText(FISH.name);
      await expect(detail.getByTestId('emenu-detail-price')).toContainText('88');
      // 详情里切到英文：英文介绍、规格的英文（大份用内置的 Large，小份是后台填的 Half）
      await pad.getByTestId('emenu-lang').click();
      await expect(detail.getByTestId('emenu-detail-desc')).toHaveText('E2E: fish slow-baked in a clay pot.');
      await expect(detail.getByTestId(`emenu-spec-${fishBig}`)).toHaveText('Large');
      await expect(detail.getByTestId(`emenu-spec-${fishSmall}`)).toHaveText('Half');
      await pad.getByTestId('emenu-lang').click();
      await expect(detail.getByTestId(`emenu-spec-${fishSmall}`)).toHaveText('小份');
      await detail.getByTestId(`emenu-spec-${fishSmall}`).click();
      await expect(detail.getByTestId('emenu-detail-price')).toContainText('42');
      await detail.getByTestId('emenu-detail-add').click();
      await detail.getByTestId('emenu-detail-close').click();
      await expect(pad.getByTestId('emenu-order-count')).toHaveText('3');

      // ⑦ 订单抽屉：未下单里加减；备注（忌口多选、起菜方式单选、自己写）
      await pad.getByTestId('emenu-order-open').click();
      const drawer = pad.getByTestId('emenu-drawer');
      await expect(drawer.getByTestId(`emenu-cart-${porkItem}`)).toContainText(PORK.name);
      await expect(drawer.getByTestId(`emenu-cart-${fishSmall}`)).toContainText('小份');
      await drawer.getByTestId(`emenu-minus-${porkItem}`).click();
      await expect(drawer.getByTestId(`emenu-qty-${porkItem}`)).toHaveText('1');
      await drawer.getByTestId(`emenu-plus-${fishSmall}`).click();
      await expect(drawer.getByTestId(`emenu-qty-${fishSmall}`)).toHaveText('2');
      await expect(drawer.getByTestId('emenu-cart-note')).toContainText('¥132');
      await drawer.getByTestId('emenu-remark-open').click();
      const remark = pad.getByTestId('emenu-remark');
      await remark.getByTestId('emenu-remark-不加香菜').click();
      await remark.getByTestId('emenu-remark-少辣').click();
      await remark.getByTestId('emenu-remark-tab-serve').click();
      await remark.getByTestId('emenu-remark-即起').click();
      await remark.getByTestId('emenu-remark-custom-open').click();
      await remark.getByTestId('emenu-remark-custom').fill('鱼要嫩一点');
      await remark.getByTestId('emenu-remark-done').click();
      await expect(pad.getByTestId('emenu-remark-open')).toContainText('不加香菜，少辣，即起，鱼要嫩一点');

      // ⑧ 确认下单：带出区域、桌、手牌、人数；旧的点单密码被拒、什么都没记；新的下单成功
      await pad.getByTestId('emenu-submit').click();
      const confirm = pad.getByTestId('emenu-confirm');
      await expect(confirm.getByTestId('emenu-confirm-zone')).toHaveText(ORDER_TABLE_AREA);
      await expect(confirm.getByTestId('emenu-field-table')).toHaveAttribute('data-value', table);
      await expect(confirm.getByTestId('emenu-field-tag')).toHaveAttribute('data-value', tag);
      await expect(confirm.getByTestId('emenu-field-guests')).toHaveAttribute('data-value', '3');
      const press = async (digits: string) => {
        for (const d of digits) await confirm.getByTestId(`emenu-key-${d}`).click();
      };
      await press(firstPin);
      await expect(confirm.getByTestId('emenu-field-pin')).toHaveAttribute('data-value', '******');
      await confirm.getByTestId('emenu-confirm-go').click();
      await expect(confirm.getByTestId('emenu-error')).toContainText('点单密码不正确');
      expect((await tile())?.session).toBeNull();
      await press(pin);
      await confirm.getByTestId('emenu-confirm-go').click();
      await expect(pad.getByTestId('emenu-success')).toBeVisible();
      await expect(pad.getByTestId('emenu-success')).toBeHidden({ timeout: 10_000 });
      // 下成了自动回到同一个区域的选桌页（MX6），不锁；这一次点餐不再留在平板上
      await expectDesk(pad, 'tables');
      await expect(pad.getByTestId('emenu-desk-zone-name')).toHaveText(ORDER_TABLE_AREA);
      await expect(pad.getByTestId('emenu-header')).toHaveCount(0);
      expect(await pad.evaluate(() => localStorage.getItem('yuzu.emenu.state.v1'))).toBeNull();
      // 门店系统下单那一刻开了台：收银桌台看板、选桌页上这张桌都是用餐中
      expect((await tile())?.session).toMatchObject({ guests: 3 });
      await expect(tableKey).toHaveAttribute('data-state', 'dining');
      // 同一位客人要接着点（二次点单）：点这张用餐中的桌 →「继续点餐」，填这张桌自己的手牌，人数照桌上记的，不要密码
      await tableKey.click();
      await pad.getByTestId('emenu-desk-act-continue').click();
      await expect(pad.getByTestId('emenu-desk-seat-guests')).toContainText('3 位');
      await pad.getByTestId('emenu-desk-seat-tag').fill(tag);
      await pad.getByTestId('emenu-desk-seat-ok').click();
      await expect(pad.getByTestId('emenu-tag')).toContainText(tag);
      // 已下单要输点单密码才看得到（MX5）：没输、输错都不给；输对了列出这张手牌点过的菜与合计。未下单清空了
      await pad.getByTestId('emenu-order-open').click();
      await pad.getByTestId('emenu-tab-ordered').click();
      const orderedPin = pad.getByTestId('emenu-ordered-pin');
      await expect(orderedPin).toBeVisible();
      await expect(pad.getByTestId('emenu-ordered')).toHaveCount(0);
      for (const d of firstPin) await orderedPin.getByTestId(`emenu-key-${d}`).click();
      await expect(orderedPin.getByTestId('emenu-error')).toContainText('点单密码不正确');
      await expect(pad.getByTestId('emenu-ordered')).toHaveCount(0);
      for (const d of pin) await orderedPin.getByTestId(`emenu-key-${d}`).click();
      await expect(pad.getByTestId('emenu-ordered-at')).toContainText('截至');
      await expect(pad.getByTestId('emenu-ordered-total')).toContainText('132');
      await expect(pad.getByTestId('emenu-ordered-tag')).toContainText(PORK.name);
      await expect(pad.getByTestId('emenu-ordered-tag')).toContainText('× 2');
      await pad.getByTestId('emenu-tab-cart').click();
      await expect(pad.getByTestId('emenu-cart')).toContainText('还没有点菜');
      // 点抽屉左边压暗的地方关掉抽屉
      await pad.mouse.click(100, 400);
      await expect(pad.getByTestId('emenu-drawer')).toBeHidden();

      // ⑨ 门店系统这边：账单上有这两道菜（餐饮、单品备注不混整单备注），厨房屏上写着送到哪张桌、整单备注与经办人
      const lines = (await getJson<{ lines: Line[] }>(page, `/api/frontdesk/visits/${visitId}`)).lines.filter((l) => l.status === 'active');
      expect(lines.map((l) => [l.name, l.quantity, l.source, l.kitchen?.note]).sort()).toEqual(
        [
          [ITEMS[2].name, 1, 'dining', ''],
          [ITEMS[1].name, 2, 'dining', ''],
        ].sort(),
      );
      const kitchen = (await getJson<KitchenBoard>(page, '/api/kitchen')).items.filter((i) => i.visitId === visitId);
      expect(kitchen).toHaveLength(2);
      const clerk = (await getJson<StaffRecord[]>(page, '/api/staff')).find((s) => s.username === 'xiaozhou')!;
      for (const k of kitchen) {
        expect(k.deliverTo).toBe(table);
        expect(k.orderNote).toBe('不加香菜，少辣，即起，鱼要嫩一点');
        expect(k.postedByName).toBe(clerk.displayName);
        expect(k.tagCode).toBe(tag);
      }
      // （原来在旧版发卡台的账单上再看一眼，8.3.23 随旧版删了，店主 2026-12-03 QM9；账单明细上面已经按接口核对）

      // ⑩ 沽清：厨房把柠檬茶设成沽清，平板刷新后标「已售罄」、加号点不了；这一次点餐（手牌、桌号）刷新后还在
      await send(page, 'put', `/api/kitchen/limits/${teaItem}`, { remaining: 0 });
      await pad.reload();
      await expect(pad.getByTestId('emenu-tag')).toContainText(tag);
      await pad.getByTestId(`emenu-cat-${cat.id}`).click();
      const tea = pad.getByTestId(`emenu-dish-${teaId}`);
      await expect(tea).toHaveAttribute('data-block', 'sold_out');
      await expect(tea).toContainText('已售罄');
      await expect(pad.getByTestId(`emenu-add-${teaId}`)).toBeDisabled();
      await send(page, 'put', `/api/kitchen/limits/${teaItem}`, { remaining: null });
      expect(fishBig).toBeGreaterThan(0);

      // ⑪ 点手牌结束点餐：回到选桌页，不要密码
      await pad.getByTestId('emenu-tag').click();
      await pad.getByTestId('emenu-end-ok').click();
      await expectDesk(pad, 'tables');

      // ⑫ 自检全部一致（平板点餐单与餐饮明细）
      const checks = await getJson<{ key: string; ok: boolean }[]>(page, '/api/frontdesk/checks');
      expect(checks.map((c) => c.key)).toContain('emenu_orders');
      expect(checks.filter((c) => !c.ok)).toEqual([]);
    } finally {
      // 收尾：退掉没上的菜、撤销来访；关掉平板点餐与餐饮；停用平板账号（分类、平板上的卡、点单密码留着）
      await logoutByApi(page);
      await loginStaff(page, 'linlan');
      // 平板开的台撤掉（先于撤销来访）
      if (tableUsed) await closeOrderTable(page.request, tableUsed);
      if (visitId !== null) {
        const left = (await getJson<{ lines: Line[] }>(page, `/api/frontdesk/visits/${visitId}`)).lines.filter((l) => l.status === 'active');
        for (const l of left) await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E：收尾' });
        await send(page, 'post', `/api/frontdesk/visits/${visitId}/cancel`, { reason: 'E2E：平板点餐流程收尾' });
      }
      const admin = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
      await send(page, 'put', '/api/admin/emenu/rules', { rev: admin.rulesRev, enabled: false });
      await send(page, 'put', '/api/admin/dining/rules', { enabled: false });
      if (padId !== null) await send(page, 'put', `/api/staff/${padId}`, { displayName: 'E2E 点餐平板', role: 'tablet', duties: [], active: false });
      await clerkPage.context().close();
      await pad.context().close();
    }
  });

  test('各尺寸：整页按 1024×768 等比缩放、不出滚动条；1024×768 时文字在设计稿量的位置上（合成菜单，只读）', async ({ page }) => {
    const menu = syntheticMenu();
    const writes = await mockEmenu(page, () => menu);
    // 弹窗、抽屉的出场动画关掉（页面认「减少动态效果」），量位置时不用等
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await loginStaff(page, 'linlan');
    // 上一条用例（或上一次没走完）留在这台浏览器里的点餐状态不要
    await clearEmenuStorage(page);
    await page.goto('/emenu');
    // 选桌页也不出滚动条；点空桌、填手牌和人数，马上进菜单
    await expectDesk(page, 'tables');
    await noScroll(page);
    await enterViaDesk(page);
    const viewport = page.viewportSize()!;
    const scale = Math.min(viewport.width / 1024, viewport.height / 768);
    // 舞台：1024×768 等比缩放、居中、不出滚动条
    const stage = await page.locator('[data-emenu-stage]').boundingBox();
    expect(stage!.width).toBeCloseTo(1024 * scale, 0);
    expect(stage!.height).toBeCloseTo(768 * scale, 0);
    expect(stage!.x).toBeCloseTo((viewport.width - 1024 * scale) / 2, 0);
    expect(stage!.y).toBeCloseTo((viewport.height - 768 * scale) / 2, 0);
    await noScroll(page);
    /** 元素在设计稿坐标里的位置（把屏幕上的位置换算回 1024×768） */
    const at = async (testId: string) => {
      const b = (await page.getByTestId(testId).first().boundingBox())!;
      return { x: (b.x - stage!.x) / scale, y: (b.y - stage!.y) / scale, w: b.width / scale, h: b.height / scale };
    };
    const near = (actual: number, expected: number) => expect(Math.abs(actual - expected), `${actual} ≈ ${expected}`).toBeLessThanOrEqual(1);

    // 顶栏：手牌的色块（898.2, 44.3，高 22.3）、搜索（795.4, 45.4）
    const tag = await at('emenu-tag');
    near(tag.x, 898.2);
    near(tag.y, 44.3);
    near(tag.h, 22.3);
    const search = await at('emenu-search-open');
    near(search.x, 795.4);
    near(search.y, 45.4);
    // 8.1.5：中英切换是品牌给的图标，22.3 见方、右边仍在 774；左上角字标的高是它的 0.7 倍，与右边几样中线对齐
    const langIcon = await at('emenu-lang');
    near(langIcon.x, 751.7);
    near(langIcon.w, 22.3);
    near(langIcon.h, 22.3);
    const logo = await at('emenu-logo');
    near(logo.x, 40);
    near(logo.h, 22.3 * 0.7);
    near(logo.y + logo.h / 2, langIcon.y + langIcon.h / 2);
    // 带图片的版式，加号紧跟在菜名后面（8.1.5），间距是加号大小的 3.5 倍（8.1.14 品牌部；12.6 × 3.5 = 44.1，设计稿原来的 44.2）
    const name1 = await at('emenu-name-1');
    const add1 = await at('emenu-add-1');
    near(add1.w, 12.6);
    near(add1.x - (name1.x + name1.w), 12.6 * 3.5);
    // 2026-12-24 BQ3：加号图标采用品牌部 150×150 安全边距原图与闭合实心路径，不再出现细描边割裂或边缘裁切
    const plusSvg = await page
      .getByTestId('emenu-add-1')
      .locator('svg')
      .evaluate((el) => ({
        viewBox: el.getAttribute('viewBox'),
        overflow: getComputedStyle(el).overflow,
        circleR: el.querySelector('circle')?.getAttribute('r'),
        pathStroke: el.querySelector('path')?.getAttribute('stroke'),
        pathFill: el.querySelector('path')?.getAttribute('fill'),
      }));
    expect(plusSvg).toEqual({ viewBox: '0 0 150 150', overflow: 'visible', circleR: '69', pathStroke: null, pathFill: 'var(--em-light)' });
    // 2026-12-24 BQ1：翻页停稳后轨道回到静态 left 定位，不挂长期 translate3d / will-change 合成层避免高清屏发糊
    const stripTrack = await page
      .getByTestId('emenu-strip')
      .locator(':scope > div')
      .evaluate((el) => ({
        transform: (el as HTMLElement).style.transform,
        willChange: (el as HTMLElement).style.willChange,
      }));
    expect(stripTrack).toEqual({ transform: '', willChange: '' });
    // 「两菜 · 并排」：两道菜的文字在 39.7 / 426.2、557.1（设计稿）
    const first = await at('emenu-dish-1');
    near(first.x, 39.7);
    near(first.y, 557.1);
    near((await at('emenu-dish-2')).x, 426.2);
    // 分类封面：大标题 37.4, 218.5、48 号字
    await page.getByTestId('emenu-cat-2').click();
    await expect(page.getByTestId('emenu-cover-title')).toBeInViewport();
    await page.waitForTimeout(600);
    const title = await at('emenu-cover-title');
    near(title.x, 37.4);
    near(title.y, 218.5);
    near(title.h, 48);

    // 加菜、订单抽屉（从 598.3 到右边）、备注；不提交
    await page.getByTestId('emenu-add-3').click();
    await expect(page.getByTestId('emenu-order-count')).toHaveText('1');
    await page.getByTestId('emenu-order-open').click();
    const drawer = await at('emenu-drawer');
    near(drawer.x, 598.3);
    near(drawer.w, 425.7);
    await expect(page.getByTestId('emenu-cart-9003')).toContainText('广式猪脚姜浸花胶');
    await page.getByTestId('emenu-remark-open').click();
    await page.getByTestId('emenu-remark-不加香菜').click();
    await page.getByTestId('emenu-remark-done').click();
    await expect(page.getByTestId('emenu-remark-open')).toContainText('不加香菜');
    await noScroll(page);
    // 确认信息：弹窗与数字键盘在设计稿的位置（弹窗 297.5, 133.7, 429.1 × 500.6；「1」键 448.2, 262.5）。
    // 与「输入信息」同一个框（输入信息只在断网点餐出），量完取消、不下单
    await page.getByTestId('emenu-submit').click();
    const confirmBox = await at('emenu-confirm');
    near(confirmBox.x, 297.5);
    near(confirmBox.y, 133.7);
    near(confirmBox.w, 429.1);
    near(confirmBox.h, 500.6);
    const key1 = await at('emenu-key-1');
    near(key1.x, 448.2);
    near(key1.y, 262.5);
    await page.getByTestId('emenu-confirm-cancel').click();
    await expect(page.getByTestId('emenu-confirm')).toHaveCount(0);
    expect(writes).toEqual([]);
    // 不把这一次合成的点餐留在浏览器里
    await clearEmenuStorage(page);
  });

  test('下单的请求还在路上：不查回、「下单」不放开、只发一次；没有答复 → 自动查一次、结果待确认、不能下新的一单；用同一个编号重新提交被拒绝时说清楚没有下成（合成接口，只读）', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== '门店电脑', '这一条看的是下单的先后，与屏幕尺寸无关，只跑一次');
    const menu = syntheticMenu();
    const guest = { visitId: 1, tagCode: 'A8060', ordered: [], orderedTotal: 0 };
    const seen = { posts: [] as string[], lookups: 0, abandons: 0 };
    let mode: 'slow_ok' | 'drop' | 'reject' = 'slow_ok';
    await page.route('**/api/emenu/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/api/emenu/menu') return route.fulfill({ json: menu });
      if (url.pathname === '/api/emenu/orders' && req.method() === 'POST') {
        const body = req.postDataJSON() as { clientKey: string; expectedTotal: number };
        seen.posts.push(body.clientKey);
        if (mode === 'drop') return route.abort('connectionreset');
        if (mode === 'reject') return route.fulfill({ status: 422, json: { error: { code: 'DISH_SOLD_OUT', message: '「广式猪脚姜浸花胶」今天已经沽清了' } } });
        // 门店系统要 1.5 秒才答复（排锁、网慢）
        await new Promise((r) => setTimeout(r, 1500));
        return route.fulfill({ json: { orderNo: 'D0001', tableName: 'A01', guests: 2, total: body.expectedTotal, quantity: 1, waiterName: '测试服务员', replayed: false, guest } });
      }
      if (url.pathname.startsWith('/api/emenu/orders/by-key/')) {
        if (req.method() === 'GET') {
          seen.lookups += 1;
          return route.fulfill({ json: { found: false, abandoned: false } });
        }
        seen.abandons += 1;
        return route.fulfill({ json: { found: false, abandoned: true } });
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没有' } } });
    });
    await mockDesk(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await loginStaff(page, 'linlan');
    await clearEmenuStorage(page);
    await page.goto('/emenu');
    await enterViaDesk(page);
    await page.getByTestId('emenu-cat-2').click();
    const toConfirm = async () => {
      await page.getByTestId('emenu-add-3').click();
      await page.getByTestId('emenu-order-open').click();
      await page.getByTestId('emenu-submit').click();
      for (const d of '135790') await page.getByTestId('emenu-confirm').getByTestId(`emenu-key-${d}`).click();
    };

    // ① 答复慢：发出去以后这一单已经记在平板上，但不去查回（查不到会把按钮放开、再点就是第二单）；按钮一直是「正在下单…」
    await toConfirm();
    const go = page.getByTestId('emenu-confirm-go');
    await go.click();
    await expect(go).toBeDisabled();
    await page.waitForTimeout(900);
    await expect(go).toBeDisabled();
    await expect(go).toHaveText('正在下单…');
    expect(seen.lookups).toBe(0);
    await expect(page.getByTestId('emenu-success')).toBeVisible();
    await expect(page.getByTestId('emenu-success')).toBeHidden({ timeout: 10_000 });
    expect(seen.posts).toHaveLength(1);
    expect(seen.lookups).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem('yuzu.emenu.pending.v1'))).toBeNull();
    // 这一单下成了，自动回选桌页（MX6）；手牌、桌号、菜都清掉，这一次点餐不再留在平板上，也不当成没下单的菜留着
    await expectDesk(page, 'tables');
    await expect(page.getByTestId('emenu-header')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('yuzu.emenu.state.v1'))).toBeNull();
    expect(await parkedCarts(page)).toEqual([]);

    // ② 没有答复：自动查一次（只读），查不到就停在「结果待确认」，记录留在平板上；刷新以后还在、进菜单再自动查回一次
    //    下单没成不回选桌页：留在原页，手牌与菜都在
    await enterViaDesk(page);
    await page.getByTestId('emenu-cat-2').click();
    mode = 'drop';
    await toConfirm();
    await go.click();
    const pendingModal = page.getByTestId('emenu-pending');
    await expect(pendingModal).toBeVisible();
    expect(seen.posts).toHaveLength(2);
    const firstKey = seen.posts[1]!;
    expect(firstKey).not.toBe(seen.posts[0]);
    await expect.poll(() => seen.lookups).toBe(1);
    // 查不到不等于没下成：还是待确认；这一屏谁拿着平板都看得到，手牌只露末两位（MX5）
    await expect(pendingModal).toContainText('··60');
    await expect(pendingModal).not.toContainText('8060');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('yuzu.emenu.pending.v1') ?? '{}').key)).toBe(firstKey);
    await page.reload();
    await expect(page.getByTestId('emenu-order-count')).toHaveText('!');
    await expect.poll(() => seen.lookups).toBe(2);
    // 处理完之前加不了菜，也就下不了新的一单
    await page.getByTestId('emenu-add-1').click();
    await expect(page.getByTestId('emenu-toast')).toContainText('上一单结果待确认');
    // 点订单图标：出来的是「结果待确认」，不是未下单——处理完之前这台平板不能下新的一单
    await page.getByTestId('emenu-order-open').click();
    await expect(pendingModal).toBeVisible();

    // ③ 重新提交（同一个编号）被门店系统明确拒绝：先作废编号，再告诉服务员没有下成、为什么；菜还在未下单里
    mode = 'reject';
    for (const d of '135790') await pendingModal.getByTestId(`emenu-key-${d}`).click();
    await pendingModal.getByTestId('emenu-pending-retry').click();
    const notice = page.getByTestId('emenu-notice');
    await expect(notice).toContainText('这一单没有下成');
    await expect(notice).toContainText('今天已经沽清了');
    expect(seen.posts).toEqual([seen.posts[0], firstKey, firstKey]);
    expect(seen.lookups).toBe(2);
    expect(seen.abandons).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem('yuzu.emenu.pending.v1'))).toBeNull();
    await notice.getByTestId('emenu-notice-ok').click();
    await expect(page.getByTestId('emenu-cart-9003')).toContainText('广式猪脚姜浸花胶');
    await expect(page.getByTestId('emenu-submit')).toBeEnabled();
    await clearEmenuStorage(page);
  });

  // 重点观察：一单发出去没收到答复，那份菜不能当成没下单的再下一遍（#1278 审查 P1）；到期 2027-02-28；来源 PR #1278
  test('没收到答复的那一单，菜挂在它名下：平板更新以后第一次打开也一样；查回来下成了就没有了，作废、被拒绝了才放回这张桌', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '这一条看的是菜留不留，与屏幕尺寸无关，只跑一次');
    const guest = { visitId: 1, tagCode: 'A8060', ordered: [], orderedTotal: 0 };
    const order = { orderNo: 'D0001', tableName: 'A01', guests: 2, total: 9600, quantity: 2, waiterName: '测试服务员', replayed: false, guest };
    /** 门店系统那边其实下成了没有 */
    let really = true;
    const posts: string[] = [];
    await page.route('**/api/emenu/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/api/emenu/menu') return route.fulfill({ json: syntheticMenu() });
      if (url.pathname === '/api/emenu/orders') {
        posts.push((req.postDataJSON() as { clientKey: string }).clientKey);
        return route.fulfill({ status: 422, json: { error: { code: 'DISH_SOLD_OUT', message: '「广式猪脚姜浸花胶」今天已经沽清了' } } });
      }
      if (url.pathname.startsWith('/api/emenu/orders/by-key/')) {
        if (really) return route.fulfill({ json: { found: true, order } });
        return route.fulfill({ json: { found: false, abandoned: req.method() === 'POST' } });
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没有' } } });
    });
    await mockDesk(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await loginStaff(page, 'linlan');
    /** 升级前的页面留在平板上的两样：这一次点餐（没有桌台编号）、没收到答复的那一单 */
    const oldPage = async (key: string) => {
      await clearEmenuStorage(page);
      await page.evaluate((k) => {
        const lines = [{ itemId: 9003, quantity: 2 }];
        const body = { clientKey: k, visitId: 1, tagCode: 'A8060', tableName: 'A01', guests: 2, lines, avoid: [], serve: null, customNote: '', expectedTotal: 9600 };
        const session = { visitId: 1, tagCode: 'A8060', tableName: 'A01', guests: 2, menuId: 7 };
        localStorage.setItem('yuzu.emenu.state.v1', JSON.stringify({ session, cart: [{ ...lines[0], dishId: 3 }], remark: { avoid: [], serve: null, custom: '' }, lang: 'zh', touchedAt: Date.now() }));
        localStorage.setItem('yuzu.emenu.pending.v1', JSON.stringify({ key: k, body, quantity: 2, createdAt: new Date().toISOString() }));
      }, key);
      await page.goto('/emenu');
      await expectDesk(page, 'tables');
    };
    const card = page.getByTestId('emenu-desk-table-A01');
    const note = page.getByTestId('emenu-desk-notice');
    const pending = page.getByTestId('emenu-pending');
    const typePin = async () => {
      for (const d of DESK_PIN) await pending.getByTestId(`emenu-key-${d}`).click();
    };

    // ① 那一单其实下成了：点开自动查回来，这张桌没有「未下单」，同一张手牌再进来是空的
    await oldPage('11111111-1111-4111-8111-111111111111');
    await expect(note).toContainText('结果待确认');
    await expect(card).not.toContainText('未下单');
    await note.click();
    await expect(page.getByTestId('emenu-success')).toBeVisible();
    await expectDesk(page, 'tables');
    await expect(card).not.toContainText('未下单');
    await enterViaDesk(page);
    await expect(page.getByTestId('emenu-order-count')).toHaveCount(0);
    expect(await parkedCarts(page)).toEqual([]);

    // ② 没下成：作废以后菜放回这张桌，同一张手牌再进来还在
    really = false;
    await oldPage('22222222-2222-4222-8222-222222222222');
    await expect(card).not.toContainText('未下单');
    await note.click();
    await typePin();
    await pending.getByTestId('emenu-pending-abandon').click();
    await expect(note).toContainText('已作废，没有下成');
    await expect(note).toContainText('A01 还有 2 道没下单');
    await expect(card).toContainText('未下单 2 道');
    await enterViaDesk(page);
    await expect(page.getByTestId('emenu-order-count')).toHaveText('2');

    // ③ 没处理就先进了这张桌：菜看不到；重新提交被拒绝，菜放回未下单
    await oldPage('33333333-3333-4333-8333-333333333333');
    await enterViaDesk(page);
    await expect(page.getByTestId('emenu-order-count')).toHaveText('!');
    await page.getByTestId('emenu-order-open').click();
    await typePin();
    await pending.getByTestId('emenu-pending-retry').click();
    await expect(page.getByTestId('emenu-notice')).toContainText('菜还在「未下单」里');
    await page.getByTestId('emenu-notice-ok').click();
    await expect(page.getByTestId('emenu-cart-9003')).toContainText('广式猪脚姜浸花胶');
    await expect(page.getByTestId('emenu-qty-9003')).toHaveText('2');
    expect(posts).toEqual(['33333333-3333-4333-8333-333333333333']);
    await clearEmenuStorage(page);
  });

  test('8.0.13 中 | EN：录了英文的显示英文、没录的显示中文；切回来位置不变；结束点餐回到中文；后台关掉就没有开关（合成菜单，只读）', async ({ page }) => {
    const menu = syntheticMenu();
    // 第 1 道菜录了英文介绍与小字；第 2 道只有英文名；封面那道连英文名都没有
    const [first] = menu.categories[0]!.pages[0]!.dishes as [EmenuMenu['categories'][0]['pages'][0]['dishes'][0] & object, EmenuMenu['categories'][0]['pages'][0]['dishes'][0] & object];
    Object.assign(first, { tagline: '例份', taglineEn: 'Regular', description: '温泉蛋与黑松露。', descriptionEn: 'Onsen egg and black truffle.' });
    Object.assign(menu.categories[1]!.pages[0]!.dishes[0]!, { nameEn: '', description: '猪脚姜。' });
    const writes = await mockEmenu(page, () => menu);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await loginStaff(page, 'linlan');
    await clearEmenuStorage(page);
    await page.goto('/emenu');
    await enterViaDesk(page);
    const viewport = page.viewportSize()!;
    const scale = Math.min(viewport.width / 1024, viewport.height / 768);
    const stage = (await page.locator('[data-emenu-stage]').boundingBox())!;
    const at = async (testId: string) => {
      const b = (await page.getByTestId(testId).first().boundingBox())!;
      return { x: (b.x - stage.x) / scale, y: (b.y - stage.y) / scale };
    };
    const near = (actual: number, expected: number) => expect(Math.abs(actual - expected), `${actual} ≈ ${expected}`).toBeLessThanOrEqual(1);

    // 进菜单默认中文，顶栏的开关显示 En（要切去的那种语言）；点一下换成英文，再点换回来。
    // 起始页右上角那一个开关现在只在断网点餐、工作台预览时看得到（店主 2027-01-02），位置在「断网应急」那一条里核对
    const lang = page.getByTestId('emenu-lang');
    await expect(lang).toHaveAttribute('data-lang', 'zh');
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-lang', 'zh');
    await expect(lang).toHaveAttribute('data-shows', 'en');
    await lang.click();
    await expect(lang).toHaveAttribute('data-lang', 'en');
    await expect(lang).toHaveAttribute('data-shows', 'zh');
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-lang', 'en');
    await expect(page.getByTestId('emenu-tag')).toHaveText('Tag: A8060');
    // 换回中文看中文的排法
    await lang.click();
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-lang', 'zh');

    // 中文：与 8.0.12 一样（位置是设计稿量的）；顶栏的开关在搜索左边
    const dish1 = page.getByTestId('emenu-dish-1');
    await expect(page.getByTestId('emenu-name-1')).toContainText('温泉蛋黑松露奶油意粉');
    await expect(dish1).toContainText('/份');
    near((await at('emenu-dish-1')).x, 39.7);
    near((await at('emenu-dish-1')).y, 557.1);
    near((await at('emenu-lang')).x, 751.7);
    near((await at('emenu-search-open')).x, 795.4);

    // 切到英文：只有英文名（8.4.x EE1，原来下面还有中文小字）；介绍、小字、单位、手牌、分类页签都是英文
    await page.getByTestId('emenu-lang').click();
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-lang', 'en');
    await expect(page.getByTestId('emenu-name-1')).toContainText('Hot Spring Egg And Black Truffle Cream Spaghetti');
    await expect(page.getByTestId('emenu-name-1')).toContainText('(Regular)');
    await expect(dish1).not.toContainText('温泉蛋黑松露奶油意粉');
    await expect(dish1).toContainText('/portion');
    await expect(page.getByTestId('emenu-cat-1')).not.toContainText('西式午餐');
    await expect(page.getByTestId('emenu-tag')).toHaveText('Tag: A8060');
    await expect(page.getByTestId('emenu-cat-1')).toContainText('WESTERN LUNCH');
    // 第 2 道只录了英文名：名字是英文
    await expect(page.getByTestId('emenu-name-2')).toContainText('Wagyu Beef Burger');
    // 菜品详情：2026-12-24 BQ2 取消点击图片放大详情，点菜名打开看英文介绍
    await page.getByTestId('emenu-photo-1').click();
    await expect(page.getByTestId('emenu-detail')).toHaveCount(0);
    await page.getByTestId('emenu-name-1').click();
    await expect(page.getByTestId('emenu-detail-name')).toContainText('Hot Spring Egg');
    await expect(page.getByTestId('emenu-detail-desc')).toHaveText('Onsen egg and black truffle.');
    await page.getByTestId('emenu-detail-close').click();
    // 没录英文名的菜（封面那道）名字照旧显示中文，不留空白（EE2）；没有英文的介绍不显示；封面的大标题是分类的英文名、下面不带中文
    await page.getByTestId('emenu-cat-2').click();
    await expect(page.getByTestId('emenu-cover-title')).toHaveText('CHINESE LUNCH');
    await expect(page.getByTestId('emenu-name-3')).toHaveText('广式猪脚姜浸花胶');
    await expect(page.getByTestId('emenu-dish-3')).not.toContainText('猪脚姜。');
    await expect(page.getByTestId('emenu-cat-2')).not.toContainText('中式午餐');

    // 加菜、订单抽屉、备注：界面是英文；忌口的选项显示内置的英文，交给门店系统的仍是中文选项（这里不提交）
    await page.getByTestId('emenu-add-3').click();
    await expect(page.getByTestId('emenu-toast')).toContainText('added');
    await page.getByTestId('emenu-order-open').click();
    const drawer = page.getByTestId('emenu-drawer');
    await expect(drawer).toContainText('DISH INFORMATION');
    await expect(drawer.getByTestId('emenu-tab-cart')).toHaveText('Cart');
    await expect(drawer.getByTestId('emenu-submit')).toHaveText('Place order (please call our staff)');
    await drawer.getByTestId('emenu-remark-open').click();
    await expect(page.getByTestId('emenu-remark-不加香菜')).toHaveText('No cilantro');
    await page.getByTestId('emenu-remark-不加香菜').click();
    await page.getByTestId('emenu-remark-done').click();
    await expect(page.getByTestId('emenu-remark-open')).toHaveText('Order notes: No cilantro');
    // 换回中文：同一份备注显示中文
    await page.mouse.click(100 * scale + stage.x, 400 * scale + stage.y);
    await expect(page.getByTestId('emenu-drawer')).toBeHidden();
    await page.getByTestId('emenu-lang').click();
    await page.getByTestId('emenu-order-open').click();
    await expect(page.getByTestId('emenu-remark-open')).toHaveText('整单备注：不加香菜');
    await page.mouse.click(100 * scale + stage.x, 400 * scale + stage.y);

    // 页面被系统刷新：这一次点餐的语言还在；结束点餐回到中文（下一位客人从中文开始）
    await page.getByTestId('emenu-lang').click();
    await page.reload();
    await expect(page.getByTestId('emenu-tag')).toHaveText('Tag: A8060');
    await page.getByTestId('emenu-tag').click();
    await expect(page.getByTestId('emenu-end')).toContainText('FINISH ORDERING');
    await page.getByTestId('emenu-end-ok').click();
    await expectDesk(page, 'tables');
    await enterViaDesk(page);
    await expect(page.getByTestId('emenu-lang')).toHaveAttribute('data-lang', 'zh');

    // 后台关掉中英切换：没有开关，顶栏与 8.0.12 一样
    menu.rules.langSwitch = false;
    await page.reload();
    await expect(page.getByTestId('emenu-header')).toBeVisible();
    await expect(page.getByTestId('emenu-lang')).toHaveCount(0);
    await expect(page.getByTestId('emenu-tag')).toContainText('手牌');
    await noScroll(page);
    expect(writes).toEqual([]);
    await clearEmenuStorage(page);
  });

  test('8.1.5 授权的英文字体：门店服务器放了 en.woff2 就取（根节点带 data-brand-en）；8.4.x 起英文统一是 Source Serif，放没放都不补字距（合成菜单，只读）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '与屏幕尺寸无关，只跑一次');
    const writes = await mockEmenu(page, () => syntheticMenu());
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await loginStaff(page, 'linlan');
    await clearEmenuStorage(page);
    // 没放：门店系统回 404（合成接口照样回 404）
    await page.goto('/emenu');
    await expectDesk(page);
    await page.waitForTimeout(500);
    await expect(page.getByTestId('emenu')).not.toHaveAttribute('data-brand-en');
    // 英文（.em-en）的字距：以前 100 号字时给顶替字体补 0.027em = 2.7px；8.4.x 起英文是 Source Serif Light 110%，不补（ZX6）
    const spacing = () =>
      page.getByTestId('emenu').evaluate((root) => {
        const probe = document.createElement('span');
        probe.className = 'em-en';
        probe.style.fontSize = '100px';
        root.appendChild(probe);
        const value = parseFloat(getComputedStyle(probe).letterSpacing) || 0;
        probe.remove();
        return value;
      });
    expect(await spacing()).toBe(0);
    // 放了：用随应用打包的一个开源 WOFF2 当作授权文件
    const woff2 = readFileSync(fileURLToPath(new URL('../node_modules/@fontsource/average-sans/files/average-sans-latin-400-normal.woff2', import.meta.url)));
    await page.route('**/api/emenu/fonts/brand-en', (route) => route.fulfill({ status: 200, contentType: 'font/woff2', body: woff2 }));
    await page.reload();
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-brand-en', '');
    expect(await page.evaluate(() => document.fonts.check('16px "Tangqi Brand En"'))).toBe(true);
    expect(await spacing()).toBe(0);
    expect(writes).toEqual([]);
  });

  test('8.1.33 素材库换了平板英文字体：开着的菜单一分钟内换成新的一份；清掉用途就回到目录里的（没有就用顶替字体），不用整页刷新（合成菜单，只读）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '与屏幕尺寸无关，只跑一次');
    const writes = await mockEmenu(page, () => syntheticMenu());
    await page.clock.install();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await loginStaff(page, 'linlan');
    await clearEmenuStorage(page);
    const woff2 = readFileSync(fileURLToPath(new URL('../node_modules/@fontsource/average-sans/files/average-sans-latin-400-normal.woff2', import.meta.url)));
    let version: number | null = 9001;
    await page.route('**/api/design/current', (route) => route.fulfill({ json: { 'emenu.font.en': version, 'portal.banner': null, 'guide.screen.video': null } }));
    const asked: string[] = [];
    // 两个字体名（英文、拉丁）用同一个地址，各取一次：按先后去掉相邻重复的再比
    const order = () => asked.filter((v, i) => v !== asked[i - 1]);
    await page.route('**/api/emenu/fonts/brand-en**', (route) => {
      const v = new URL(route.request().url()).searchParams.get('v');
      asked.push(v ?? 'dir');
      // 目录里没放：404；素材库的：给字体
      return v ? route.fulfill({ status: 200, contentType: 'font/woff2', body: woff2 }) : route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没放' } } });
    });
    await page.goto('/emenu');
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-brand-en', '');
    expect(order()).toEqual(['9001']);
    // 设计师在别处清掉用途：一分钟内回到目录里的（没放，用顶替字体）
    version = null;
    await page.clock.fastForward(61_000);
    await expect(page.getByTestId('emenu')).not.toHaveAttribute('data-brand-en');
    expect(await page.evaluate(() => document.fonts.check('16px "Tangqi Brand En"') && [...document.fonts].some((f) => f.family.includes('Tangqi Brand En')))).toBe(false);
    // 又换上另一份：取新的一份
    version = 9002;
    await page.clock.fastForward(61_000);
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-brand-en', '');
    expect(order()).toEqual(['9001', 'dir', '9002']);
    expect(writes).toEqual([]);
  });

  test('8.0.13 键盘与动效：正在输入时窗口变矮页面不缩放、结果列表在键盘上面；拖动翻页与回弹；关掉详情留一个退场的影子（合成菜单，只读）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '要改窗口大小、拖动鼠标，只在门店电脑这一组跑一次');
    const menu = syntheticMenu();
    const writes = await mockEmenu(page, () => menu);
    await loginStaff(page, 'linlan');
    await clearEmenuStorage(page);
    await page.goto('/emenu');
    await expectDesk(page);
    // 动效开着（没有要求减少动态效果、后台也没设成简洁）
    await expect(page.getByTestId('emenu')).not.toHaveAttribute('data-motion', 'off');
    await enterViaDesk(page);
    const full = page.viewportSize()!;
    const stageBox = async () => (await page.locator('[data-emenu-stage]').boundingBox())!;
    const before = await stageBox();
    // 进菜单时那一页有轻微放大的入场动画：等它播完再量菜品图的大小
    const photoWidth = async () => (await page.getByTestId('emenu-photo-1').boundingBox())!.width;
    await expect.poll(photoWidth).toBeCloseTo(386.2 * (before.width / 1024), 0);
    const photoBefore = (await page.getByTestId('emenu-photo-1').boundingBox())!;

    // ① 搜索时键盘弹起：部分安卓平板会把网页可用的高度压小——用「正在输入时把窗口压矮」来模拟
    await page.getByTestId('emenu-search-open').click();
    await page.getByTestId('emenu-search-input').fill('a');
    await expect(page.getByTestId('emenu-search-list')).toBeVisible();
    const short = Math.round(full.height * 0.45);
    await page.setViewportSize({ width: full.width, height: short });
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-keyboard', 'true');
    const during = await stageBox();
    // 页面没有缩小、没有挪动（搜索框在最上面）；菜品图一样大
    expect(during.width).toBeCloseTo(before.width, 0);
    expect(during.height).toBeCloseTo(before.height, 0);
    expect(during.x).toBeCloseTo(before.x, 0);
    expect(during.y).toBeCloseTo(before.y, 0);
    const photoDuring = (await page.getByTestId('emenu-photo-1').boundingBox())!;
    expect(photoDuring.width).toBeCloseTo(photoBefore.width, 0);
    expect(photoDuring.height).toBeCloseTo(photoBefore.height, 0);
    // 结果列表整个在键盘上面
    const list = (await page.getByTestId('emenu-search-results').boundingBox())!;
    expect(list.y + list.height).toBeLessThanOrEqual(short);
    // 键盘收起：还是原来的大小
    await page.setViewportSize(full);
    await expect(page.getByTestId('emenu')).not.toHaveAttribute('data-keyboard', 'true');
    expect((await stageBox()).width).toBeCloseTo(before.width, 0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('emenu-search')).toBeHidden();
    // 没在输入时窗口真的变小了（不是键盘）：照常重新缩放
    await expect.poll(async () => page.evaluate(() => document.activeElement?.tagName)).not.toBe('INPUT');
    await page.waitForTimeout(1100);
    await page.setViewportSize({ width: full.width, height: short });
    await expect.poll(async () => (await stageBox()).height).toBeLessThan(before.height - 50);
    await page.setViewportSize(full);
    await expect.poll(async () => (await stageBox()).height).toBeGreaterThan(before.height - 2);

    // ② 备注抽屉的自定义备注在屏幕下半部分：键盘盖住时整页往上挪到它露出来，收起后回到原位
    await page.getByTestId('emenu-add-1').click();
    await page.getByTestId('emenu-order-open').click();
    await page.getByTestId('emenu-remark-open').click();
    await page.getByTestId('emenu-remark-custom-open').click();
    const custom = page.getByTestId('emenu-remark-custom');
    await expect(custom).toBeFocused();
    await page.setViewportSize({ width: full.width, height: short });
    await expect
      .poll(async () => {
        const b = (await custom.boundingBox())!;
        return b.y + b.height;
      })
      .toBeLessThanOrEqual(short);
    expect((await stageBox()).width).toBeCloseTo(before.width, 0);
    await page.setViewportSize(full);
    await page.getByTestId('emenu-remark-done').click();
    await expect.poll(async () => (await stageBox()).y).toBeCloseTo(before.y, 0);
    await page.mouse.click(before.x + 100 * (before.width / 1024), before.y + 400 * (before.height / 768));
    await expect(page.getByTestId('emenu-drawer')).toBeHidden();

    // ③ 拖动翻页：往左拖过五分之一屏翻到下一页；最后一页再往左拖、第一页往右拖都回弹、不翻页
    const dots = page.getByTestId('emenu-dots');
    const drag = async (fromX: number, toX: number) => {
      const y = before.y + before.height * 0.62;
      await page.mouse.move(before.x + before.width * fromX, y);
      await page.mouse.down();
      const steps = 12;
      for (let i = 1; i <= steps; i++) await page.mouse.move(before.x + before.width * (fromX + ((toX - fromX) * i) / steps), y);
      await page.mouse.up();
    };
    await expect(dots).toHaveAttribute('data-page', '0');
    await drag(0.8, 0.3);
    await expect(dots).toHaveAttribute('data-page', '1');
    await expect(page.getByTestId('emenu-cover-title')).toBeInViewport();
    await drag(0.8, 0.3);
    await expect(dots).toHaveAttribute('data-page', '1');
    await drag(0.3, 0.8);
    await expect(dots).toHaveAttribute('data-page', '0');
    await drag(0.3, 0.8);
    await expect(dots).toHaveAttribute('data-page', '0');
    await expect(page.getByTestId('emenu-dish-1')).toBeInViewport();
    // 拖完松手不会点开手指底下的菜；只拖了一点点不翻页
    await expect(page.getByTestId('emenu-detail')).toHaveCount(0);
    await drag(0.5, 0.45);
    await expect(dots).toHaveAttribute('data-page', '0');

    // ④ 关掉菜品详情（BQ2：点击图片不再放大详情，由菜名打开）：详情马上卸掉（不会有两份能点的），舞台上留一个影子播退场动画，播完自己没有
    const ghosts = page.locator('[data-emenu-ghosts] > .em-ghost');
    await page.getByTestId('emenu-photo-1').click();
    await expect(page.getByTestId('emenu-detail')).toHaveCount(0);
    await page.getByTestId('emenu-name-1').click();
    await expect(page.getByTestId('emenu-detail')).toBeVisible();
    await page.getByTestId('emenu-detail-close').click();
    await expect(page.getByTestId('emenu-detail')).toHaveCount(0);
    expect(await ghosts.count()).toBe(1);
    // 影子不带测试标记、读屏不念、不能点
    expect(await ghosts.first().evaluate((el) => [el.querySelectorAll('[data-testid]').length, el.getAttribute('aria-hidden'), getComputedStyle(el).pointerEvents])).toEqual([0, 'true', 'none']);
    await expect(ghosts).toHaveCount(0);

    // ⑤ 系统要求减少动态效果：舞台标 data-motion="off"，关掉详情不留影子
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-motion', 'off');
    await page.getByTestId('emenu-name-1').click();
    await page.getByTestId('emenu-detail-close').click();
    await expect(page.getByTestId('emenu-detail')).toHaveCount(0);
    expect(await ghosts.count()).toBe(0);
    // 后台把动效设成「简洁」也一样
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(page.getByTestId('emenu')).not.toHaveAttribute('data-motion', 'off');
    menu.rules.motion = false;
    await page.reload();
    await expect(page.getByTestId('emenu-header')).toBeVisible();
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-motion', 'off');
    await noScroll(page);
    expect(writes).toEqual([]);
    await clearEmenuStorage(page);
  });

  test('8.0.15 放大的一档：字与按钮放大、整页仍不出滚动条；后台关掉点单密码的店——核对后直接下单，没有答复时重新提交、作废也不要密码（合成菜单，只读）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '这一条自己把窗口定成 1024×768，与项目的屏幕尺寸无关，只跑一次');
    await page.setViewportSize({ width: 1024, height: 768 });
    // 放大是默认；点单密码默认是要（店主 2027-01-02），这里是后台关掉了的店
    const menu = syntheticMenu({ requirePin: false, textSize: 'large' });
    const guest = { visitId: 1, tagCode: 'A8060', ordered: [], orderedTotal: 0 };
    const seen = { posts: [] as Record<string, unknown>[], abandons: [] as unknown[] };
    let mode: 'ok' | 'drop' = 'ok';
    await page.route('**/api/emenu/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/api/emenu/menu') return route.fulfill({ json: menu });
      if (url.pathname === '/api/emenu/orders' && req.method() === 'POST') {
        const body = req.postDataJSON() as { expectedTotal: number };
        seen.posts.push(body);
        if (mode === 'drop') return route.abort('connectionreset');
        return route.fulfill({ json: { orderNo: 'D0001', tableName: 'A01', guests: 2, total: body.expectedTotal, quantity: 1, waiterName: '一号桌平板', replayed: false, guest } });
      }
      if (url.pathname.startsWith('/api/emenu/orders/by-key/')) {
        if (req.method() === 'GET') return route.fulfill({ json: { found: false, abandoned: false } });
        seen.abandons.push(req.postDataJSON());
        return route.fulfill({ json: { found: false, abandoned: true } });
      }
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没有' } } });
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await loginStaff(page, 'linlan');
    await clearEmenuStorage(page);
    await mockDesk(page);
    await page.goto('/emenu');
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-size', 'large');
    const box = async (testId: string) => (await page.getByTestId(testId).boundingBox())!;

    await enterViaDesk(page);

    // 菜单页：菜名 16 → 22 号、加号 12.6 → 21、手牌色块 22 → 29 高，右边仍贴在 984；整页不出滚动条
    const fontPx = (testId: string) => page.getByTestId(testId).evaluate((el) => (el.getBoundingClientRect().height / (el as HTMLElement).offsetHeight) * parseFloat(getComputedStyle(el).fontSize));
    expect(await fontPx('emenu-name-1')).toBeCloseTo(16 * 1.4, 0);
    const plus = await box('emenu-add-1');
    expect(plus.width).toBeCloseTo(15 * 1.4, 0);
    const tagPill = await box('emenu-tag');
    expect(tagPill.height).toBeCloseTo(22.3 * 1.3, 0);
    expect(tagPill.x + tagPill.width).toBeCloseTo(984, 0);
    const search = await box('emenu-search-open');
    const order = await box('emenu-order-open');
    expect(search.width).toBeCloseTo(20.5 * 1.3, 0);
    // 顶栏右边几样不叠在一起
    const lang = await box('emenu-lang');
    // 8.1.5：切换图标 22.3 × 1.3 见方；左上角字标的高是它的 0.7 倍（原来放大一档字标没跟着放大）、中线对齐
    expect(lang.width).toBeCloseTo(22.3 * 1.3, 0);
    expect(lang.height).toBeCloseTo(22.3 * 1.3, 0);
    const logo = await box('emenu-logo');
    expect(logo.height).toBeCloseTo(22.3 * 1.3 * 0.7, 0);
    expect(Math.abs(logo.y + logo.height / 2 - (lang.y + lang.height / 2))).toBeLessThan(1);
    // 带图片的版式，加号与菜名的间距是加号大小的 3.5 倍（8.1.14 品牌部；放大一档也一样：都按看到的大小算）
    const name1 = await box('emenu-name-1');
    expect((plus.x - (name1.x + name1.width)) / plus.width).toBeCloseTo(3.5, 1);
    expect(lang.x + lang.width).toBeLessThan(search.x - 8);
    expect(search.x + search.width).toBeLessThan(order.x - 8);
    expect(order.x + order.width).toBeLessThan(tagPill.x - 8);
    // 两道菜的文字都在页面里、互不压着，也不压图
    const d1 = await box('emenu-name-1');
    const d2 = await box('emenu-name-2');
    const photo1 = await box('emenu-photo-1');
    expect(d1.y).toBeGreaterThan(photo1.y + photo1.height);
    expect(d1.x + d1.width).toBeLessThan(d2.x);
    expect(d2.x + d2.width).toBeLessThan(984);
    await noScroll(page);
    // 分类封面：文字的下沿在特写图上面（往上长），上沿在大标题下面
    await page.getByTestId('emenu-cat-2').click();
    const title = await box('emenu-cover-title');
    const name3 = await box('emenu-name-3');
    const add3 = await box('emenu-add-3');
    expect(name3.y).toBeGreaterThan(title.y + title.height);
    expect(add3.y + add3.height).toBeLessThan(485);

    // 菜品详情：2026-12-24 BQ2 取消点击图片放大，由菜名打开；卡片 200 高（原来 153）、贴着底边留 40，加号按钮 71 × 27 → 92 × 35
    await page.getByTestId('emenu-photo-3').last().click();
    await expect(page.getByTestId('emenu-detail')).toHaveCount(0);
    await page.getByTestId('emenu-name-3').click();
    const card = await box('emenu-detail-card');
    expect(card.height).toBeCloseTo(200, 0);
    expect(card.y + card.height).toBeCloseTo(728, 0);
    const add = await box('emenu-detail-add');
    expect(add.width).toBeCloseTo(70.9 * 1.3, 0);
    expect(add.x + add.width).toBeLessThan(card.x + card.width);
    expect(add.y + add.height).toBeLessThan(card.y + card.height);
    expect((await box('emenu-detail-close')).width).toBeCloseTo(42, 0);
    await page.getByTestId('emenu-detail-add').click();
    await page.getByTestId('emenu-detail-close').click();

    // 搜索：框宽 689 → 896，居中
    await page.getByTestId('emenu-search-open').click();
    const bar = await box('emenu-search');
    expect(bar.width).toBeCloseTo(689 * 1.3, 0);
    // 设计稿里搜索框的中心在 510.9（不是正中的 512），放大以后照旧
    expect(Math.abs(bar.x + bar.width / 2 - 512)).toBeLessThan(2);
    await page.getByTestId('emenu-search-input').fill('汉堡');
    const hit = await box('emenu-search-hit-2');
    expect(hit.height).toBeCloseTo(34.2 * 1.3, 0);
    await page.keyboard.press('Escape');

    // 订单抽屉：宽 426 → 532、右边贴着屏幕边，按钮与下面那行字都在屏幕里；按钮上不写「请呼叫服务员」
    await page.getByTestId('emenu-order-open').click();
    const drawer = await box('emenu-drawer');
    expect(drawer.width).toBeCloseTo(425.7 * 1.25, 0);
    expect(drawer.x + drawer.width).toBeCloseTo(1024, 0);
    const submit = page.getByTestId('emenu-submit');
    await expect(submit).toHaveText('下单');
    const submitBox = (await submit.boundingBox())!;
    expect(submitBox.height).toBeCloseTo(28.3 * 1.25, 0);
    const note = await box('emenu-cart-note');
    expect(note.y + note.height).toBeLessThan(768);
    expect((await box('emenu-plus-9003')).width).toBeCloseTo(18 * 1.25, 0);

    // 确认信息：没有密码那一项；点「下单」直接发出去，请求里的密码是空的
    await submit.click();
    const confirm = page.getByTestId('emenu-confirm');
    // 弹窗绕屏幕正中放大 1.3 倍（429 × 501 → 558 × 651），整个在屏幕里（与「输入信息」同一个框，它只在断网点餐出）
    const confirmBox = await box('emenu-confirm');
    expect(confirmBox.width).toBeCloseTo(429.1 * 1.3, 0);
    expect(confirmBox.height).toBeCloseTo(500.6 * 1.3, 0);
    expect(confirmBox.x + confirmBox.width / 2).toBeCloseTo(512, 0);
    expect(confirmBox.y).toBeGreaterThan(40);
    expect(confirmBox.y + confirmBox.height).toBeLessThan(728);
    expect((await box('emenu-key-1')).width).toBeCloseTo(59.5 * 1.3, 0);
    await expect(confirm.getByTestId('emenu-field-tag')).toHaveAttribute('data-value', 'A8060');
    await expect(confirm.getByTestId('emenu-field-guests')).toHaveAttribute('data-value', '2');
    await expect(confirm.getByTestId('emenu-field-pin')).toHaveCount(0);
    // 哪一项都没选中：碰到键盘不会把带出来的手牌改掉
    await confirm.getByTestId('emenu-key-7').click();
    await expect(confirm.getByTestId('emenu-field-tag')).toHaveAttribute('data-value', 'A8060');
    await expect(confirm.getByTestId('emenu-field-guests')).toHaveAttribute('data-value', '2');
    await page.getByTestId('emenu-confirm-go').click();
    await expect(page.getByTestId('emenu-success')).toBeVisible();
    expect(seen.posts).toHaveLength(1);
    expect(seen.posts[0]).toMatchObject({ tagCode: 'A8060', tableName: 'A01', guests: 2, pin: '', menuId: 7, seenAt: expect.any(String) });
    await expect(page.getByTestId('emenu-success')).toBeHidden({ timeout: 10_000 });
    // 下单成功后回选桌页（不要密码时也一样）
    await expectDesk(page, 'tables');
    await expect(page.getByTestId('emenu-header')).toHaveCount(0);

    // 没有答复：「结果待确认」里没有密码、没有数字键盘，三个按钮直接能点；作废的请求里也没有密码
    await enterViaDesk(page);
    await page.getByTestId('emenu-cat-2').click();
    mode = 'drop';
    await page.getByTestId('emenu-add-3').click();
    await page.getByTestId('emenu-order-open').click();
    await submit.click();
    await page.getByTestId('emenu-confirm-go').click();
    const pendingModal = page.getByTestId('emenu-pending');
    await expect(pendingModal).toBeVisible();
    await expect(pendingModal.getByTestId('emenu-field-pin')).toHaveCount(0);
    await expect(pendingModal.getByTestId('emenu-key-1')).toHaveCount(0);
    await expect(pendingModal.getByTestId('emenu-hint')).toContainText('查回结果');
    await pendingModal.getByTestId('emenu-pending-abandon').click();
    await expect(pendingModal).toBeHidden();
    expect(seen.abandons).toEqual([{ pin: '' }]);
    expect(await page.evaluate(() => localStorage.getItem('yuzu.emenu.pending.v1'))).toBeNull();
    // 作废也算这一笔结束——回选桌页，顶上说明那一单没有下成；没下成的菜留在平板上，同一张手牌再进来还在（第 2.3 节）
    await expectDesk(page, 'tables');
    await expect(page.getByTestId('emenu-desk-notice')).toContainText('已作废，没有下成');
    await expect(page.getByTestId('emenu-desk-notice')).toContainText('A01 还有 1 道没下单');
    await expect(page.getByTestId('emenu-header')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('yuzu.emenu.state.v1'))).toBeNull();
    await enterViaDesk(page);
    await expect(page.getByTestId('emenu-order-count')).toHaveText('1');
    expect(seen.posts).toHaveLength(2);
    await noScroll(page);
    await clearEmenuStorage(page);
  });

  test('8.0.15 后台设置：有「点单密码」（不要 / 要，默认要）与「字与按钮的大小」（放大 / 设计稿原样）两行（只读）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '后台页面，只跑一次');
    await loginStaff(page, 'linlan');
    await page.goto('/admin/emenu');
    await page.getByTestId('subnav-settings').click();
    const settings = page.getByTestId('emenu-admin-settings');
    const size = settings.getByRole('radiogroup', { name: '字与按钮的大小' });
    await expect(size.getByRole('radio', { name: '放大' })).toBeVisible();
    await expect(size.getByRole('radio', { name: '设计稿原样' })).toBeVisible();
    // 菜单配置第 1 批（店主 2026-12-10，docs/MENU_CONFIG.md）：点单密码搬到「餐饮 → 餐饮设置」的「平板点餐」，电子菜单这里只留一句指路
    await expect(settings.getByRole('radiogroup', { name: '点单密码' })).toHaveCount(0);
    await expect(settings.getByTestId('emenu-admin-ops-moved')).toContainText('餐饮设置');
    await page.goto('/admin/dining/settings');
    const tablet = page.getByTestId('dining-tablet-card');
    const pin = tablet.getByRole('radiogroup', { name: '点单密码' });
    await expect(pin.getByRole('radio', { name: '不要', exact: true })).toBeVisible();
    await expect(pin.getByRole('radio', { name: '要', exact: true })).toBeVisible();
    // 默认是要（店主 2027-01-02）；总是要密码的几样另写一行，不跟着这个开关
    await expect(tablet).toContainText('要（默认）');
    await expect(tablet).toContainText('清台、改人数、换手牌、看已下单、退出平板点餐');
    // 不要密码时的提醒写在这一行
    await expect(tablet).toContainText('平板请交给服务员或放在看得到的地方');
  });

  test('待机后唤醒直接是选桌页（不锁、不要密码）：平板睡着时定时器是停的，屏幕一亮就核对，不先闪上一位客人的菜单；没下单的菜按桌和手牌留着；加菜、改数量不会回选桌页（合成菜单，只读）', async ({
    page,
  }, info) => {
    // 店主 2026-11-14 的需求 7 第 5、6 点
    test.skip(info.project.name !== '门店电脑', '与屏幕尺寸无关，只跑一次');
    const writes = await mockEmenu(page, () => syntheticMenu({ idleMinutes: 10, requirePin: false }));
    // 在店的客人：后面换成另一张手牌（这一条路由后注册，先匹配；改 guest 就是换了人）
    const guest = { visitId: 1, tagCode: 'A8060' };
    await mockDesk(page, ['A01'], { guest });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await loginStaff(page, 'linlan');
    await clearEmenuStorage(page);
    // 装上可控的时钟：之后页面里的时间只在这里拨（定时器不会自己走）——就是平板待机时的样子
    await page.clock.install();
    await page.goto('/emenu');
    await enterViaDesk(page);
    await page.getByTestId('emenu-cat-2').click();
    // 加菜、改数量、看订单：还在菜单里，手牌还在
    await page.getByTestId('emenu-add-3').click();
    await page.getByTestId('emenu-order-open').click();
    await page.getByTestId('emenu-plus-9003').click();
    await expect(page.getByTestId('emenu-cart-9003')).toBeVisible();
    await expect(page.getByTestId('emenu-header')).toBeVisible();
    await expect(page.getByTestId('emenu-desk')).toHaveCount(0);
    // 过了 9 分钟亮屏：还没到设置的 10 分钟，这一次点餐还在
    const t0 = await page.evaluate(() => Date.now());
    await page.clock.setSystemTime(t0 + 9 * 60_000);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByTestId('emenu-header')).toBeVisible();
    // 过了 11 分钟亮屏：马上回选桌页，不锁、不要密码，客人页上的手牌、菜都不在了；
    // 没下单的菜按「桌 + 手牌」留在这台平板上，选桌页上写着还有几道
    await page.clock.setSystemTime(t0 + 11 * 60_000);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByTestId('emenu-desk')).toBeVisible({ timeout: 2_000 });
    await expectDesk(page, 'tables');
    await expect(page.getByTestId('emenu-desk-pin')).toHaveCount(0);
    await expect(page.getByTestId('emenu-desk-notice')).toContainText('A01 还有 2 道没下单');
    await expect(page.getByTestId('emenu-header')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('yuzu.emenu.state.v1'))).toBeNull();
    const parked = await parkedCarts(page);
    expect(parked).toHaveLength(1);
    expect(parked[0]).toMatchObject({ table: 'A01', visitId: 1 });
    expect(parked[0]!.cart.find((l) => l.itemId === 9003)?.quantity).toBe(2);
    // 这张桌来了另一位客人：手牌、人数那两格是空的；换一张手牌进去，看不到上一位没下单的菜，上一位的也还留着
    await page.getByTestId('emenu-desk-table-A01').click();
    await expect(page.getByTestId('emenu-desk-seat-tag')).toHaveValue('');
    await expect(page.getByTestId('emenu-desk-seat-guests')).toHaveValue('');
    Object.assign(guest, { visitId: 2, tagCode: 'A8061' });
    await fillSeat(page, { tag: '8061' });
    await expect(page.getByTestId('emenu-tag')).toContainText('A8061');
    await expect(page.getByTestId('emenu-order-count')).toHaveCount(0);
    expect((await parkedCarts(page)).map((p) => p.visitId)).toEqual([1]);
    // 返回不要密码；原来那张手牌再进来，菜还在，拿回来以后平板上不再另留一份
    await page.getByTestId('emenu-leave-key').click();
    await expectDesk(page, 'tables');
    Object.assign(guest, { visitId: 1, tagCode: 'A8060' });
    await enterViaDesk(page);
    await expect(page.getByTestId('emenu-order-count')).toHaveText('2');
    expect(await parkedCarts(page)).toEqual([]);
    expect(writes).toEqual([]);
    await clearEmenuStorage(page);
  });

  test('餐厅第 3b 批 断网应急：选桌页点「断网点餐」直接填桌号（手牌灰掉）、点不了酒水、不要点单密码，单存在平板上、上方写几单待补发；网通了自动补发（带平板下单的时刻、不带密码）；补发被拒的转进「结果待确认」（合成接口，只读）', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== '门店电脑', '这一条看的是断网与补发的先后，与屏幕尺寸无关，只跑一次');
    await page.setViewportSize({ width: 1024, height: 768 });
    // 开着点单密码的店：断网时也不要密码（补发时不核对，ZB20）；A01 在自助餐区
    const menu: EmenuMenu = { ...syntheticMenu({ requirePin: true, buffetAreas: ['自助区'] }), tables: [{ name: 'A01', area: '自助区' }] };
    // 第 2 个分类那一道是另收费的酒水：断网时核对不了手牌，点不了（MX15）
    const drink = menu.categories[1]!.pages[0]!.dishes[0]!;
    drink.extraCharge = true;
    drink.specs[0]!.extraCharge = true;
    const posts: Record<string, unknown>[] = [];
    let net: 'up' | 'down' = 'up';
    let answer: 'ok' | 'cleared' | 'server-error' = 'ok';
    /** 补发的单只有桌号，门店系统回的是「这张桌这次开台」 */
    const tableGuest = () => ({ visitId: 0, tagCode: '', checkedInAt: new Date().toISOString(), ordered: [], orderedTotal: 0, table: { name: 'A01', sessionNo: 'T0001' } });
    await page.route('**/api/ping', (route) => (net === 'down' ? route.abort('internetdisconnected') : route.continue()));
    await page.route('**/api/emenu/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (net === 'down') return route.abort('internetdisconnected');
      if (url.pathname === '/api/emenu/menu') return route.fulfill({ json: menu });
      if (url.pathname === '/api/emenu/orders' && req.method() === 'POST') {
        const body = req.postDataJSON() as Record<string, unknown> & { expectedTotal: number };
        posts.push(body);
        if (answer === 'cleared') {
          return route.fulfill({ status: 409, json: { error: { code: 'OFFLINE_TABLE_CLEARED', message: '桌 A01 12:10 清过台，平板 12:03 存的这一单没有发给厨房' } } });
        }
        // 服务器出错（5xx）：事务可能已经提交，结果不确定
        if (answer === 'server-error') return route.fulfill({ status: 502, json: { error: { code: 'BAD_GATEWAY', message: '服务器出错' } } });
        return route.fulfill({ json: { orderNo: 'D0001', tableName: 'A01', guests: 2, total: body.expectedTotal, quantity: 1, waiterName: '一号桌平板', replayed: false, guest: tableGuest() } });
      }
      if (url.pathname.startsWith('/api/emenu/orders/by-key/')) return route.fulfill({ json: { found: false, abandoned: false } });
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没有' } } });
    });
    // 选桌页的接口断网时也连不上（后注册的先匹配：断了就掐掉，通着交给前面的）
    await mockDesk(page, ['A01'], { buffet: ['A01'] });
    await page.route('**/api/emenu/**', (route) => (net === 'down' ? route.abort('internetdisconnected') : route.fallback()));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await loginStaff(page, 'linlan');
    await clearEmenuStorage(page);
    await page.goto('/emenu');
    await expectDesk(page, 'tables');
    await expect(page.getByTestId('emenu-desk-offline')).toHaveCount(0);
    await expect(page.getByTestId('emenu-queue-bar')).toHaveCount(0);
    const queue = () => page.evaluate(() => JSON.parse(localStorage.getItem('yuzu.emenu.queue.v1') ?? '[]') as { key: string; body: Record<string, unknown> }[]);
    const goOffline = async () => {
      net = 'down';
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await expect(page.getByTestId('emenu-queue-bar')).toContainText('断网了', { timeout: 15_000 });
    };
    const goOnline = async () => {
      net = 'up';
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
    };
    const ask = page.getByTestId('emenu-ask');
    /** 「输入信息」里填桌号、2 人，点开始 */
    const fillAsk = async (table: string) => {
      await page.getByTestId('emenu-field-table').click();
      await page.getByTestId('emenu-key-clear').click();
      for (const d of table) await page.getByTestId(`emenu-key-${d}`).click();
      await page.getByTestId('emenu-field-guests').click();
      await page.getByTestId('emenu-key-clear').click();
      await page.getByTestId('emenu-key-2').click();
      await page.getByTestId('emenu-ask-go').click();
    };
    /** 断网时点一单：选桌页点「断网点餐」→ 直接填桌号、人数 → 加一道菜 → 下单（没有密码那一项）→「已存在平板上」→ 回到选桌页 */
    const orderOffline = async () => {
      await page.getByTestId('emenu-desk-offline').click();
      await expect(page.getByTestId('emenu-field-tag')).toBeDisabled();
      await expect(ask).toContainText('断网了：只填桌号');
      await fillAsk('01');
      await expect(page.getByTestId('emenu-header')).toBeVisible();
      await page.getByTestId('emenu-add-1').click();
      await page.getByTestId('emenu-order-open').click();
      await page.getByTestId('emenu-submit').click();
      await expect(page.getByTestId('emenu-field-pin')).toHaveCount(0);
      await expect(page.getByTestId('emenu-confirm').getByTestId('emenu-field-tag')).toBeDisabled();
      // 自助菜 ¥0；没有手牌，也就没有另收费那一行
      await expect(page.getByTestId('emenu-confirm').getByTestId('emenu-split-free')).toHaveText('自助菜品 1 份（结算 ¥0）');
      await expect(page.getByTestId('emenu-confirm').getByTestId('emenu-split-paid')).toHaveCount(0);
      await page.getByTestId('emenu-confirm-go').click();
      await expect(page.getByTestId('emenu-queued')).toBeVisible();
      await expect(page.getByTestId('emenu-desk')).toBeVisible({ timeout: 10_000 });
    };

    // ① 断网：上方写着断网了，选桌页上多一个「断网点餐」；不是自助餐区的桌不能点
    await goOffline();
    await expect(page.getByTestId('emenu-queue-bar')).toContainText('自助餐区的桌只填桌号照样能点');
    await expect(page.getByTestId('emenu-desk-notice')).toContainText('断网了');
    await page.getByTestId('emenu-desk-offline').click();
    // 直接是「输入信息」，不经过欢迎页那一下；这里没有离开平板的键（MU39、MU40），取消就回选桌页、什么都不留
    await expect(ask).toBeVisible();
    await expect(page.getByTestId('emenu-leave-key')).toHaveCount(0);
    await expect(page.getByTestId('emenu-leave')).toHaveCount(0);
    await page.getByTestId('emenu-ask-cancel').click();
    await expectDesk(page);
    expect(await page.evaluate(() => localStorage.getItem('yuzu.emenu.state.v1'))).toBeNull();
    await page.getByTestId('emenu-desk-offline').click();
    // 「输入信息」照样能切英文（8.0.13），弹窗开着时也能换回中文。
    // 8.1.5：右上角是品牌给的图标，中文时显示 En（要切去的那种语言），右边贴在 984（窗口就是 1024×768，不用换算）
    const lang = page.getByTestId('emenu-lang');
    await expect(lang).toHaveAttribute('data-lang', 'zh');
    await expect(lang).toHaveAttribute('data-shows', 'en');
    expect(Math.abs((await lang.boundingBox())!.x - (984 - 22.3))).toBeLessThanOrEqual(1);
    await lang.click();
    await expect(lang).toHaveAttribute('data-lang', 'en');
    await expect(lang).toHaveAttribute('data-shows', 'zh');
    await expect(ask).toContainText('INPUT INFORMATION');
    await expect(ask.getByTestId('emenu-field-tag')).toContainText('Tag');
    await expect(ask.getByTestId('emenu-ask-go')).toHaveText('Start ordering');
    await lang.click();
    await expect(ask.getByTestId('emenu-ask-go')).toHaveText('开始点单');
    await expect(ask.getByTestId('emenu-field-tag')).toContainText('手牌');
    await fillAsk('99');
    await expect(ask).toContainText('只有自助餐区的桌能先点');
    // 切到英文再开始：点进去的菜单跟着是英文
    await lang.click();
    await fillAsk('01');
    await expect(page.getByTestId('emenu-header')).toBeVisible();
    await expect(page.getByTestId('emenu')).toHaveAttribute('data-lang', 'en');
    await lang.click();
    // 酒水标着「另收费」，断网时加不进去（MX15）
    await page.getByTestId('emenu-cat-2').click();
    await expect(page.getByTestId('emenu-dish-3').getByTestId('emenu-paid-badge')).toBeVisible();
    await page.getByTestId('emenu-add-3').click();
    await expect(page.getByTestId('emenu-toast')).toContainText('断网时点不了酒水');
    await expect(page.getByTestId('emenu-order-count')).toHaveCount(0);
    // 断网点餐没有手牌，没下单的菜留不住：有菜时「返回」先问一句，结束以后回选桌页、不留
    await page.getByTestId('emenu-cat-1').click();
    await page.getByTestId('emenu-add-1').click();
    await page.getByTestId('emenu-leave-key').click();
    await expect(page.getByTestId('emenu-end')).toContainText('不会留下');
    await page.getByTestId('emenu-end-ok').click();
    await expectDesk(page);
    expect(await parkedCarts(page)).toEqual([]);
    expect(await queue()).toEqual([]);

    // ② 点一单：存在平板上，上方写 1 单；还没发出去
    await orderOffline();
    await expect(page.getByTestId('emenu-queue-bar')).toContainText('1 单存在这台平板上');
    const saved = await queue();
    expect(saved).toHaveLength(1);
    expect(saved[0]!.body).toMatchObject({ visitId: 0, tagCode: '', tableName: 'A01', guests: 2 });
    expect(typeof saved[0]!.body.queuedAt).toBe('string');
    expect(saved[0]!.body).not.toHaveProperty('pin');
    expect(posts).toHaveLength(0);

    // 本机存储谁都能改：别的账号存的、别的门店存的、格式不对的，不列、不发（只补发本账号在这家店存的那种单）
    await page.evaluate(
      (own) => {
        const list = JSON.parse(localStorage.getItem('yuzu.emenu.queue.v1') ?? '[]') as Record<string, unknown>[];
        const forged = { ...own, key: '00000000-0000-4000-8000-000000000001', staffId: 999_999, body: { ...(own.body as object), clientKey: '00000000-0000-4000-8000-000000000001' } };
        const extra = { ...own, key: '00000000-0000-4000-8000-000000000002', body: { ...(own.body as object), clientKey: '00000000-0000-4000-8000-000000000002', visitId: 7, tagCode: 'A8060' } };
        const otherStore = { ...own, key: '00000000-0000-4000-8000-000000000003', storeId: 999_999, body: { ...(own.body as object), clientKey: '00000000-0000-4000-8000-000000000003' } };
        localStorage.setItem('yuzu.emenu.queue.v1', JSON.stringify([...list, forged, extra, otherStore]));
      },
      saved[0]! as unknown as Record<string, unknown>,
    );

    // ③ 网通了：自动补发（同一个编号、带平板下单的时刻、不带密码），发完上方那一条没了
    await goOnline();
    await expect.poll(() => posts.length, { timeout: 20_000 }).toBe(1);
    expect(posts[0]).toMatchObject({ clientKey: saved[0]!.key, queuedAt: saved[0]!.body.queuedAt, visitId: 0, tagCode: '' });
    expect(posts[0]).not.toHaveProperty('pin');
    expect(posts[0]).not.toHaveProperty('seenAt');
    expect(posts[0]).not.toHaveProperty('tableRevision');
    await expect(page.getByTestId('emenu-queue-bar')).toHaveCount(0);
    // 本账号那一单删掉了，这一轮补发就走完了（一轮只发本账号的）：另外两条原样留着、没有发
    await expect.poll(async () => (await queue()).map((q) => q.key)).toEqual(['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003']);
    expect(posts).toHaveLength(1);
    await page.evaluate(() => localStorage.removeItem('yuzu.emenu.queue.v1'));

    // ④ 补发被门店系统拒绝（存下以后这张桌清过台）：转进「结果待确认」，上方写补发没成，点一下打开、写着原因
    await goOffline();
    await orderOffline();
    answer = 'cleared';
    await goOnline();
    await expect(page.getByTestId('emenu-queue-bar')).toContainText('1 单补发没成，请服务员处理', { timeout: 20_000 });
    expect(await queue()).toEqual([]);
    // 回到选桌页了：顶上那一条（选桌页盖在整页上，再写一遍）能点开处理。选桌页不锁，谁拿着平板都点得开，
    // 所以里面不写完整手牌（#646 安全审查 P1；有手牌的那种在「下单的请求还在路上」那一条核对），重提、作废照样要点单密码
    const notice = page.getByTestId('emenu-desk-notice');
    await expect(notice).toContainText('1 单补发没成');
    await expect(page.getByRole('button').and(notice)).toHaveCount(1);
    await notice.click();
    await expect(page.getByTestId('emenu-pending').getByTestId('emenu-field-pin')).toBeVisible();
    await expect(page.getByTestId('emenu-pending')).toContainText('补发时门店系统没收');
    await expect(page.getByTestId('emenu-pending')).toContainText('清过台');
    await page.getByTestId('emenu-pending-close').click();
    await expectDesk(page);

    // ⑤ 有一单结果待确认（上面转进去的）时又断网：下一位照样能点、单存在平板上（ZB27，Codex #304）；待确认那一单原样留着
    const pendingKey = () => page.evaluate(() => (JSON.parse(localStorage.getItem('yuzu.emenu.pending.v1') ?? 'null') as { key: string } | null)?.key ?? null);
    const stuckKey = await pendingKey();
    expect(stuckKey).not.toBeNull();
    await goOffline();
    await orderOffline();
    expect(await queue()).toHaveLength(1);
    expect(await pendingKey()).toBe(stuckKey);

    // ⑥ 从这份「未下单」发出的那一单结果待确认，接着断网：这份未下单不放开（再拿它下一单，那一单要是其实下成了就重复了）
    await clearEmenuStorage(page);
    net = 'up';
    answer = 'server-error';
    await page.reload();
    // 网通着：点自助桌 A01，填手牌和人数进菜单
    await enterViaDesk(page);
    await page.getByTestId('emenu-add-1').click();
    await page.getByTestId('emenu-order-open').click();
    await page.getByTestId('emenu-submit').click();
    const confirm = page.getByTestId('emenu-confirm');
    for (const d of DESK_PIN) await confirm.getByTestId(`emenu-key-${d}`).click();
    await confirm.getByTestId('emenu-confirm-go').click();
    await expect(page.getByTestId('emenu-pending')).toBeVisible();
    const sentKey = await pendingKey();
    expect(sentKey).not.toBeNull();
    // 自助桌带手牌的单带着另收费的合计，门店系统按它核对（MX7）
    expect(posts.at(-1)).toMatchObject({ clientKey: sentKey, visitId: 1, tagCode: 'A8060', expectedPaid: 0 });
    await page.getByTestId('emenu-pending-close').click();
    await goOffline();
    await page.getByTestId('emenu-add-1').click();
    await expect(page.getByTestId('emenu-toast')).toContainText('上一单结果待确认');
    await page.getByTestId('emenu-order-open').click();
    await expect(page.getByTestId('emenu-pending')).toBeVisible();
    expect(await queue()).toEqual([]);
    expect(await pendingKey()).toBe(sentKey);
    // 返回选桌页，这份菜挂在那一单名下、不算没下单的：那一单要是其实下成了，同一张手牌再进来拿它下就重复了
    await page.getByTestId('emenu-pending-close').click();
    await page.getByTestId('emenu-leave-key').click();
    await expectDesk(page);
    expect((await parkedCarts(page)).map((p) => [p.visitId, p.heldBy])).toEqual([[1, sentKey]]);
    await expect(page.getByTestId('emenu-desk')).not.toContainText('未下单');
    await clearEmenuStorage(page);
  });
});

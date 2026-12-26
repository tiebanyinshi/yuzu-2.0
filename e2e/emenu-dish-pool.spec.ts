// 品牌部《品牌部菜单需求》（店主 2026-12-13，docs/EMENU_DISH_POOL_1213.md 第 6 节验收）的浏览器验收：只在「门店电脑」这一组执行。
//   准备（接口）：专用档口；菜品管理里三道菜——午市（只在午餐卖）、早市（只在早餐卖）、新菜（午餐卖，先下架）；
//                电子菜单一份只管午餐的专用菜单（电子菜单第 E4 批起按菜单的餐段筛，分类不再有自己的时段）、里面一个专用分类，还没有页。
//   标签页甲「电子菜单 → 分类与版面」：选那份菜单、点那个分类，加一页，位置旁写着菜从菜品管理来、默认只列午餐的；下拉默认有午市、没有早市与新菜；
//          按名称搜早市：午餐里没有，点「在全部上架的里找」才出来、标「不在午餐」（验收 3）。
//   标签页乙「餐饮 → 菜品管理」：把新菜上架。
//   回到甲（不刷新）：下拉里搜得到新菜、标「没上平板」（菜品理顺第 2 批前叫「新，还没配图文」）；还没有英文名：灰着写「缺英文：去补」，点了、按回车都放不上（MU13、MU44）；
//          补了英文名（接口）以后不刷新就能选；选它：照菜品管理建一道图文、放进这个位置；保存版面（验收 2）。
//   顺带核对这一页写的是现在的规矩：分类没有自己的供应时段，菜能不能点看 SKU 表的出餐时间（MU31）。
// 会写演示库的菜品与电子菜单（专用的几道菜与分类，用完分类停用、三道菜都下架）。可重复执行：每轮开始把新菜下架、清掉它的英文名、删掉它上一轮建的图文。只在独立演示库。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { EmenuAdmin } from '../src/shared/emenu';
import type { EmenuMenuAdmin } from '../src/shared/emenu-menus';
import type { DishesBoard } from '../src/shared/dishes';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const STATION = 'E2E 1213 档口';
const CATEGORY = 'E2E 1213 午市';
const MENU = 'E2E 1213 午市菜单';
const LUNCH = 'E2E1213午市牛仔骨';
const BREAKFAST = 'E2E1213早市粥';
const FRESH = 'E2E1213新上架鱼';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data: unknown = {}): Promise<T> {
  const res = await page.request[method](url, { data });
  expect(res.ok(), `${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const board = (page: Page) => getJson<DishesBoard>(page, '/api/dining/dishes');

/** 菜品管理里上架 / 下架一道（本来就是的不动） */
async function shelf(page: Page, name: string, active: boolean) {
  const d = (await board(page)).dishes.find((x) => x.name === name)!;
  if (d.active !== active) await send(page, 'post', `/api/dining/dishes/${d.id}/active`, { clientKey: randomUUID(), active, rev: d.rev });
}

/** 菜品图文里写英文名（别的几项本来就空着）；空的是清掉 */
async function nameInEnglish(page: Page, name: string, nameEn: string) {
  const d = (await board(page)).dishes.find((x) => x.name === name)!;
  await send(page, 'post', `/api/dining/dishes/${d.id}/media`, { clientKey: randomUUID(), rev: d.rev, nameEn });
}

/** 档口、三道菜、只管午餐的菜单与它里面的分类（没有页）；午市、早市上架，新菜下架、上一轮给它建的图文删掉；返回新菜与菜单的编号 */
async function prepare(page: Page): Promise<{ freshId: number; menuId: number }> {
  await send(page, 'put', '/api/admin/dining/rules', { enabled: true, trackServed: true });
  let dining = await getJson<{ stations: { id: number; name: string; sortOrder: number; active: boolean }[] }>(page, '/api/admin/dining');
  const station = dining.stations.find((s) => s.name === STATION);
  if (!station) dining = await send(page, 'post', '/api/admin/dining/stations', { name: STATION });
  else if (!station.active) dining = await send(page, 'put', `/api/admin/dining/stations/${station.id}`, { name: STATION, sortOrder: station.sortOrder, active: true });
  const stationId = dining.stations.find((s) => s.name === STATION)!.id;
  const existing = (await board(page)).dishes;
  for (const [name, salePeriods, price] of [
    [LUNCH, ['lunch'], 6800],
    [BREAKFAST, ['breakfast'], 1800],
    [FRESH, ['lunch'], 8800],
  ] as const) {
    const old = existing.find((d) => d.name === name);
    if (!old) await send(page, 'post', '/api/dining/dishes', { clientKey: randomUUID(), name, category: 'E2E 1213', slot: 'restaurant:餐饮', stationId, prices: { standard: price }, salePeriods });
    else if (old.deleted) await send(page, 'post', `/api/dining/dishes/${old.id}/restore`, { clientKey: randomUUID(), rev: old.rev });
  }
  await shelf(page, LUNCH, true);
  await shelf(page, BREAKFAST, true);
  await shelf(page, FRESH, false);
  await nameInEnglish(page, FRESH, '');
  const freshId = (await board(page)).dishes.find((d) => d.name === FRESH)!.id;
  let admin = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
  // 上一轮选新菜时建的图文：删掉，这一轮它又是「还没配图文」
  const made = admin.dishes.find((d) => d.specs.some((s) => s.itemId === freshId));
  if (made) admin = await send(page, 'post', `/api/admin/emenu/dishes/${made.id}/delete`, { version: made.version });
  const menus = async () => (await getJson<{ menus: EmenuMenuAdmin[] }>(page, '/api/admin/emenu/menus')).menus;
  let menu = (await menus()).find((m) => m.name === MENU);
  if (!menu) {
    await send(page, 'post', '/api/admin/emenu/menus', { name: MENU, nameEn: 'E2E LUNCH MENU', rooms: false, allZones: true, periods: ['lunch'] });
    menu = (await menus()).find((m) => m.name === MENU)!;
  } else if (!menu.active || menu.periods.join() !== 'lunch') await send(page, 'put', `/api/admin/emenu/menus/${menu.id}`, { ...menu, periods: ['lunch'], active: true });
  admin = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
  const cat = admin.categories.find((c) => c.name === CATEGORY && c.menuId === menu.id);
  const body = { name: CATEGORY, nameEn: 'E2E LUNCH', active: true };
  if (!cat) admin = await send(page, 'post', '/api/admin/emenu/categories', { ...body, sortOrder: 0, menuId: menu.id });
  else admin = await send(page, 'put', `/api/admin/emenu/categories/${cat.id}`, { ...body, sortOrder: cat.sortOrder, version: cat.version });
  const now = admin.categories.find((c) => c.name === CATEGORY && c.menuId === menu.id)!;
  if (now.pages.length) await send(page, 'put', `/api/admin/emenu/categories/${now.id}/pages`, { version: now.version, pages: [] });
  return { freshId, menuId: menu.id };
}

async function retire(page: Page) {
  const admin = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
  const cat = admin.categories.find((c) => c.name === CATEGORY && c.active);
  if (cat?.active)
    await send(page, 'put', `/api/admin/emenu/categories/${cat.id}`, {
      name: CATEGORY,
      nameEn: cat.nameEn,
      sortOrder: cat.sortOrder,
      active: false,
      version: cat.version,
    });
  for (const name of [LUNCH, BREAKFAST, FRESH]) await shelf(page, name, false);
}

test.describe('2026-12-13 品牌部菜单需求：选菜的来源提示、实时同步、搜索与餐段', () => {
  test('来源提示 → 默认只列本餐段、能搜 → 另一个标签页在菜品管理上架 → 不刷新就选得到、照菜品管理建图文 → 保存', async ({ page, context }, info) => {
    test.skip(info.project.name !== '门店电脑', '会写菜品与电子菜单的流程只在门店电脑这一组执行一次');
    test.setTimeout(180_000);
    await login(page);
    const { freshId, menuId } = await prepare(page);
    try {
      // 标签页甲：分类与版面，选只管午餐的那份菜单、点分类，加一页（封面，1 个位置）
      await page.goto('/admin/emenu/pages');
      await expect(page.getByTestId('emenu-admin-categories')).toContainText('出餐时间');
      await expect(page.getByTestId('emenu-admin-categories')).not.toContainText('早、中、晚');
      await expect(page.locator('main')).not.toContainText('分类与供应时段');
      await page.getByTestId('emenu-admin-menu-picker').selectOption(String(menuId));
      await page.getByTestId(`emenu-admin-category-${CATEGORY}`).click();
      await page.getByTestId('emenu-admin-page-add').click();
      // 验收 1：菜品选择区域写着菜从哪来、去哪上架
      const source = page.getByTestId('emenu-admin-dish-source-0');
      await expect(source).toContainText('餐饮 → 菜品管理');
      await expect(source).toContainText('默认只列午餐卖的');
      await expect(source.getByRole('link', { name: '菜品管理' })).toHaveAttribute('href', '/admin/dining/dishes');

      // 验收 3：默认只列午餐卖的、上架的；按名称搜
      const slot = page.getByTestId('emenu-admin-slot-0-0');
      await slot.click();
      const panel = page.getByTestId('emenu-admin-slot-panel');
      await expect(panel).toBeVisible();
      await expect(panel.getByRole('option', { name: new RegExp(LUNCH) })).toBeVisible();
      await expect(panel).not.toContainText(BREAKFAST);
      await expect(panel).not.toContainText(FRESH);
      await page.getByTestId('emenu-admin-slot-search').fill('早市');
      await expect(page.getByTestId('emenu-admin-slot-none')).toContainText('没找到「早市」');
      await page.getByTestId('emenu-admin-slot-widen').click();
      await expect(panel.getByRole('option', { name: new RegExp(BREAKFAST) })).toContainText('不在午餐');
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);

      // 标签页乙：菜品管理里把新菜上架
      const other = await context.newPage();
      await other.goto('/admin/dining/dishes');
      // 菜品管理默认只列上架的（菜品理顺第 1 批 LS13）：要上架的这道在「下架」里找
      await other.getByRole('radiogroup', { name: '状态' }).getByRole('radio', { name: '下架', exact: true }).click();
      await other.getByTestId('dishes-search').fill(FRESH);
      await other.getByTestId(`dish-toggle-${FRESH}`).click();
      await expect(other.getByText(`「${FRESH}」已上架`)).toBeVisible();
      await other.close();

      // 验收 2：回到甲，不刷新：下拉里搜得到新菜（还没配图文）；选它，照菜品管理建一道图文、放进这个位置
      await page.bringToFront();
      await slot.click();
      await page.getByTestId('emenu-admin-slot-search').fill('新上架');
      const fresh = panel.getByTestId(`emenu-admin-slot-option-i${freshId}`);
      await expect(fresh).toBeVisible({ timeout: 10_000 });
      await expect(fresh).toContainText('没上平板');
      // 还没有英文名（MU13、MU44）：灰着写「缺英文：去补」，点了、按回车都不放，说清缺什么、去哪补
      await expect(fresh).toContainText('缺英文');
      await expect(fresh).toHaveAttribute('aria-disabled', 'true');
      await expect(fresh.getByRole('link', { name: '缺英文：去补' })).toHaveAttribute('href', '/admin/emenu/dishes');
      await fresh.getByText(FRESH).click();
      await expect(page.getByTestId('emenu-admin-slot-error')).toContainText(`「${FRESH}」缺英文名`);
      await expect(slot).toHaveAttribute('data-value', '');
      await page.getByTestId('emenu-admin-slot-search').press('ArrowDown');
      await page.getByTestId('emenu-admin-slot-search').press('Enter');
      await expect(page.getByTestId('emenu-admin-slot-error')).toBeVisible();
      await expect(slot).toHaveAttribute('data-value', '');
      // 补了英文名：不刷新，下一次取到（15 秒一次）就能选
      await nameInEnglish(page, FRESH, 'E2E Fresh Fish');
      await expect(fresh).not.toContainText('缺英文', { timeout: 25_000 });
      await fresh.getByText(FRESH).click();
      await expect(panel).toHaveCount(0);
      await expect(slot).toContainText(FRESH);
      const made = (await getJson<EmenuAdmin>(page, '/api/admin/emenu')).dishes.find((d) => d.specs.some((s) => s.itemId === freshId))!;
      expect(made).toMatchObject({ name: FRESH, active: true });
      await expect(slot).toHaveAttribute('data-value', String(made.id));
      // 位置上放着的这道：菜名、售价去菜品管理改（docs/DISH_SKU_MATRIX.md 第 3.1 节）；这一页有没保存的版面，开新标签页
      await slot.click();
      await expect(panel.getByTestId('dish-manage-link')).toHaveAttribute('href', `/admin/dining/dishes?dish=${freshId}`);
      await expect(panel.getByTestId('dish-manage-link')).toHaveAttribute('target', '_blank');
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await page.getByTestId('emenu-admin-pages-save').click();
      await expect(page.getByText(`「${CATEGORY}」的版面已保存`)).toBeVisible();
      const saved = (await getJson<EmenuAdmin>(page, '/api/admin/emenu')).categories.find((c) => c.name === CATEGORY && c.menuId === menuId)!;
      expect(saved.pages[0]!.dishIds).toEqual([made.id]);
    } finally {
      await retire(page);
    }
  });
});

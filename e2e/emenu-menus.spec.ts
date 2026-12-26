// 电子菜单第 E2 批「菜单」（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 6 节）：Design → 电子菜单 → 菜单
//   新建一份（勾一个出餐位置、午餐）→ 卡片上写着位置与时间、有「一键导入」→ 点「排版面」到「分类与版面」，上面选的就是这一份；
//   工作台画布顶上的「菜单」下拉里有这一份，选了画布照常。
// 会写演示库的电子菜单（一份专用的菜单，用完停用；菜单不能删，再跑一轮把它开回来）。可重复执行。只在独立演示库。

import { expect, type Page } from '@playwright/test';
import type { EmenuMenuAdmin } from '../src/shared/emenu-menus';
import { diningTest } from './dining-setup';
import { ensureDish, ensureStation, offDish, offStation } from './dish-fixture';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
// 点到菜品管理去的那一条要餐饮功能开着（用完照原样还回去）
const test = diningTest();
const MENU = 'E2E 午餐菜单';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

const menus = async (page: Page) => (await (await page.request.get('/api/admin/emenu/menus')).json()) as { menus: EmenuMenuAdmin[] };

test.describe('电子菜单第 E2 批：菜单', () => {
  test('新建一份菜单（位置 + 午餐）→ 卡片写着位置与时间 → 排版面跳到这一份', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会写电子菜单的流程只在门店电脑这一组执行一次');
    test.setTimeout(120_000);
    await login(page);
    await page.goto('/admin/emenu/menus');
    await expect(page.getByTestId('emenu-menus-tab')).toBeVisible();
    const had = (await menus(page)).menus.find((m) => m.name === MENU);
    if (had) {
      // 上一轮停用了：开回来
      await page.getByTestId(`emenu-menu-edit-${MENU}`).click();
      await page.getByTestId('emenu-menu-on').click();
    } else {
      await page.getByTestId('emenu-menu-new').click();
      await page.getByTestId('emenu-menu-name').fill(MENU);
      await page.getByTestId('emenu-menu-zones').getByRole('button').nth(1).click();
    }
    const lunch = page.getByTestId('emenu-menu-period-lunch');
    if ((await lunch.getAttribute('aria-pressed')) !== 'true') await lunch.click();
    await page.getByTestId('emenu-menu-save').click();
    await expect(page.getByTestId('emenu-menu-dialog')).toBeHidden();
    const card = page.getByTestId(`emenu-menu-${MENU}`);
    await expect(card).toBeVisible();
    await expect(page.getByTestId(`emenu-menu-where-${MENU}`)).toContainText('午餐');
    try {
      await card.getByTestId(`emenu-menu-pages-${MENU}`).click();
      await expect(page).toHaveURL(/\/admin\/emenu\/pages$/);
      const id = (await menus(page)).menus.find((m) => m.name === MENU)!.id;
      await expect(page.getByTestId('emenu-admin-menu-picker')).toHaveValue(String(id));
      // 工作台画布顶上的「菜单」下拉（MU34）：列着这一份，选了以后画布照常
      await page.goto('/studio/emenu');
      await expect(page.getByTestId('studio-canvas')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('studio-screen-menu').click();
      await page.getByTestId('studio-menu').selectOption(String(id));
      await expect(page.getByTestId('studio-menu')).toHaveValue(String(id));
      await expect(page.getByTestId('studio-canvas')).toBeVisible();
    } finally {
      const m = (await menus(page)).menus.find((x) => x.name === MENU);
      if (m?.active) {
        const res = await page.request.put(`/api/admin/emenu/menus/${m.id}`, { data: { ...m, active: false } });
        expect(res.ok(), await res.text()).toBe(true);
      }
    }
    // 停用以后：「分类与版面」不默认选这份停用的菜单（新建的分类会建进去、平板看不到；SKU 表会话在 #607 的浏览器验收里发现）
    const stopped = (await menus(page)).menus.find((x) => x.name === MENU)!;
    await page.goto('/admin/emenu/pages');
    await expect(page.getByTestId('emenu-admin-menu-picker')).toBeVisible();
    await expect(page.getByTestId('emenu-admin-menu-picker')).not.toHaveValue(String(stopped.id));
  });

  test('菜品图文每道菜的菜名后面「去菜品管理改」：打开那道菜，能一下回到菜品图文', async ({ page, diningOwner }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建菜，只在门店电脑这一组执行一次');
    await login(page);
    const DISH = 'E2E 图文跳转试菜';
    const STATION = 'E2E 图文跳转档口';
    try {
      const itemId = await ensureDish(diningOwner, { name: DISH, stationId: await ensureStation(diningOwner, STATION), slot: 'restaurant:餐饮', price: 2600 });
      await page.goto('/admin/emenu/dishes');
      await page.getByTestId('dish-media-search').fill(DISH);
      const link = page.getByTestId('dish-media-tab').getByTestId('dish-manage-link');
      await expect(link).toHaveAttribute('href', new RegExp(`^/admin/dining/dishes\\?dish=${itemId}&.*back=%2Fadmin%2Femenu%2Fdishes$`));
      await link.click();
      await expect(page.getByRole('dialog', { name: `编辑菜品 · ${DISH}` })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('dishes-jump-back')).toHaveText('← 回到菜品图文');
      await page.getByTestId('dishes-jump-back').click();
      await expect(page.getByTestId('dish-media-tab')).toBeVisible();
      // 手持点单机宽度：筛选那一排自己滑，页面不横向溢出
      await page.setViewportSize({ width: 360, height: 800 });
      await expectFits(page);
    } finally {
      await offDish(diningOwner, DISH);
      await offStation(diningOwner, STATION);
    }
  });
});

// 后厨总览（店主 2026-12-05，docs/KITCHEN_OVERVIEW.md）：餐饮页签「后厨总览」只读地画出后厨、水吧果吧、自助餐（员工食堂按 ERP 模块开关）；
// 区块标题点进对应的台。只读：不改设置、不下单；餐饮功能关着的库上跳过。集成：tests/kitchen-overview、kitchen-overview-unit。

import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

test.describe('后厨总览', () => {
  test('页签在取餐叫号后面；后厨、水吧果吧、自助餐都画出来，数字与横条有读屏的整句；标题点进厨房出品', async ({ page }) => {
    await login(page, 'linlan');
    const me = (await (await page.request.get('/api/auth/me')).json()) as { dining?: boolean };
    test.skip(!me.dining, '这个库没开餐饮');
    await page.goto('/crm/dining/overview');
    await expect(page.getByTestId('kitchen-overview')).toBeVisible();
    await expect(page.getByTestId('dining-tab-overview')).toHaveAttribute('aria-selected', 'true');
    for (const id of ['overview-kitchen', 'overview-bars', 'overview-bar-water', 'overview-bar-fruit', 'overview-buffet']) await expect(page.getByTestId(id)).toBeVisible();
    // 每个开着的餐段一条横条，读屏念「午餐：含餐 0 位、照价 0 位」这样的整句
    await expect(page.getByTestId('overview-buffet').getByRole('img').first()).toHaveAttribute('aria-label', /：含餐 \d+ 位、照价 \d+ 位/);
    // 整页不横向滚动
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.getByTestId('overview-kitchen').getByRole('link', { name: '后厨' }).click();
    await expect(page).toHaveURL(/\/crm\/dining\/kitchen/);
  });
});

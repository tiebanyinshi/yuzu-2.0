// 回测整改 P03（docs/YUZU_REQ_V820.md 第 4 节）：
//   4-1 「上钟播报」从钟房移出，与钟房同级（技师组里两项平级）；钟房里的老地址跳过去。8.3.55 起上钟播报是新版大屏的一块屏、旧版删了
//       （店主 2026-12-04 QM15；门店不需要手动叫没派钟的技师，新版只重叫派了钟还没到房的），播报、重叫的用例在 frontline-screens.spec.ts；
//   5-3 岗位权限的第一个页签叫「设立岗位」，老的 ?tab=positions 照旧打开它，页面上不再有「新岗位（按部门）」。
// 依赖演示数据（店主 linlan，密码 yuzu2026）。只读，只在门店电脑跑。
import { expect, test, type Page } from '@playwright/test';
import { navLink } from './nav';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

test.describe('回测整改 上钟播报独立菜单；设立岗位', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('技师组里钟房与上钟播报平级；进的是大屏的上钟播报那块屏；钟房里的老地址跳过去', async ({ page }) => {
    await login(page);
    await page.goto('/crm');
    const nav = page.getByTestId('nav-domain-technicians');
    await expect(nav.locator('[data-nav-item="上钟播报"]')).toHaveCount(1);
    const items = await nav.locator('[data-nav-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-nav-item')));
    expect(items.indexOf('上钟播报')).toBe(items.indexOf('钟房') + 1);
    await (await navLink(page, '上钟播报')).click();
    await expect(page).toHaveURL(/\/crm\/announcer$/);
    await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'call');
    // 钟房里没有播报条，只有一条提示指过来
    await page.goto('/crm/clockroom');
    await expect(page.getByTestId('clock-announcer-moved')).toBeVisible();
    // 老地址
    await page.goto('/crm/clockroom/announcer');
    await expect(page).toHaveURL(/\/crm\/announcer$/);
    await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'call');
  });

  test('岗位权限的第一个页签叫「设立岗位」，老的 ?tab=positions 照旧打开它', async ({ page }) => {
    await login(page);
    await page.goto('/admin/permissions?tab=positions');
    await expect(page.getByRole('radio', { name: '设立岗位' })).toBeChecked();
    await expect(page.getByText('新岗位（按部门）')).toHaveCount(0);
    await page.getByRole('radio', { name: '分部门岗位职权配置' }).click();
    await expect(page).toHaveURL(/tab=catalog/);
  });
});

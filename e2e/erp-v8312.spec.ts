// 8.3.12 浏览器验收：ERP 物品档案（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）。
//   · FR-03 库存列表：全部 → 现有 → 数量为0；「现有」+「数量为0」= 「全部」；选了分类后三者跟着分类算、照样对得上
//   · FR-06 收货单：表头有「入库日期」与「到货日期（选填）」
// 只读（不登记单据），可以重复跑。账号：店主 linlan。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

const countOf = async (page: Page, testId: string) => Number(((await page.getByTestId(testId).innerText()).match(/(\d+)\s*$/) ?? [])[1]);

test.describe('8.3.12 ERP 物品档案', () => {
  test('库存列表的「现有」「数量为0」与分类叠加；收货单有到货日期', async ({ page }) => {
    await login(page);
    await page.goto('/inventory/stock');
    await expect(page.getByTestId('stock-filter-all')).toBeVisible();
    const order = await page.locator('[data-testid^="stock-filter-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(order.slice(0, 3)).toEqual(['stock-filter-all', 'stock-filter-has', 'stock-filter-zero']);
    const all = await countOf(page, 'stock-filter-all');
    expect(all).toBeGreaterThan(0);
    expect((await countOf(page, 'stock-filter-has')) + (await countOf(page, 'stock-filter-zero'))).toBe(all);

    await page.getByTestId('stock-filter-has').click();
    await expect(page.getByTestId('stock-filter-has')).toHaveAttribute('aria-pressed', 'true');
    // 分类与「现有」叠加：分类再点一次取消
    const firstCategory = page.locator('[data-testid^="stock-category-"]').first();
    await firstCategory.click();
    await expect(firstCategory).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('stock-filter-has')).toHaveAttribute('aria-pressed', 'true');
    const inCat = await countOf(page, 'stock-filter-all');
    expect(inCat).toBeLessThanOrEqual(all);
    expect((await countOf(page, 'stock-filter-has')) + (await countOf(page, 'stock-filter-zero'))).toBe(inCat);
    await firstCategory.click();
    await expect(firstCategory).toHaveAttribute('aria-pressed', 'false');
    expect(await countOf(page, 'stock-filter-all')).toBe(all);

    await page.goto('/inventory/new/receipt');
    await expect(page.getByLabel('入库日期')).toBeVisible();
    await expect(page.getByTestId('receipt-arrived-on')).toBeVisible();
  });
});

// 后厨完善第二步（8.4.4，店主 2026-12-06，docs/KITCHEN_OVERVIEW.md 第 2.3–2.4 节）：备菜到期倒计时、损耗快记。
// 只碰备菜（不扣库存）：后台加一样新备菜 → 后厨总览上做好一批（绿、倒计时）→ 倒掉 → 损耗里多一条「变质」→ 撤销。
// 不记菜品、原料的损耗（会扣演示库的库存）。集成：tests/kitchen-waste。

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

test.describe('后厨：备菜与损耗', () => {
  test('做好一批开始倒计时（绿）；倒掉记一条损耗，能撤销；损耗五个原因按钮都在、点开能选托盘 / 菜品 / 原料', async ({ page }) => {
    await login(page, 'linlan');
    const me = (await (await page.request.get('/api/auth/me')).json()) as { dining?: boolean };
    test.skip(!me.dining, '这个库没开餐饮');
    const name = `测试备菜${Date.now() % 100000}`;
    const added = await page.request.post('/api/admin/dining/prep-items', { data: { name, shelfMinutes: 60 } });
    expect(added.status()).toBe(200);
    const item = ((await added.json()) as { id: number; name: string }[]).find((p) => p.name === name)!;

    await page.goto('/crm/dining/overview');
    const tile = page.getByTestId(`prep-${item.id}`);
    await expect(tile).toHaveAttribute('data-state', 'idle');
    await expect(tile).toContainText('能放 1 小时');
    await tile.click();
    await page.getByTestId('prep-make').click();
    await expect(tile).toHaveAttribute('data-state', 'fresh');
    await expect(page.getByTestId('prep-batches')).toContainText(/还剩 (59|60) 分钟/);

    // 倒掉：没到点记「变质」，损耗里多一条
    await page.getByTestId('prep-batches').getByRole('button', { name: '倒掉了' }).click();
    await expect(page.getByTestId('prep-batches')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(tile).toHaveAttribute('data-state', 'idle');
    await page.reload();
    const rec = page.getByTestId('waste-records').locator('li', { hasText: name }).first();
    await expect(rec).toContainText('变质');

    // 撤销（要写原因）
    await rec.getByRole('button', { name: '撤销' }).click();
    await page.getByTestId('waste-void-reason').fill('测试撤销');
    await page.getByTestId('waste-void-confirm').click();
    await expect(rec).toContainText('已撤销：测试撤销');

    // 五个原因按钮，点开能选三种
    for (const r of ['leftover', 'spoiled', 'dropped', 'returned', 'expired']) await expect(page.getByTestId(`waste-${r}`)).toBeVisible();
    await page.getByTestId('waste-leftover').click();
    await expect(page.getByRole('radiogroup', { name: '记的是什么' })).toBeVisible();
    await expect(page.getByTestId('waste-submit')).toBeDisabled();
    await page.keyboard.press('Escape');

    // 停用这样备菜（不留在总览上）
    expect((await page.request.put(`/api/admin/dining/prep-items/${item.id}`, { data: { name, shelfMinutes: 60, sortOrder: 0, active: false } })).status()).toBe(200);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
});

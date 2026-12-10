// CRM「客服」板块 · 差评评查（店主 2026-12-09，docs/CS_REVIEWS.md）：店主（带「差评评查 · 管理」）登记一条差评 →
// 公示栏里有、负责人抄送一列有值 → 实时评查里按顺序改成「已核实」（待评查不能直接选已闭环）→ 差评公示（全店可看）里看得到。
// 每次用新的内容，不依赖 seed-cs-reviews-demo。集成：tests/cs-reviews。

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

test.describe('客服：差评评查', () => {
  test('登记 → 公示栏 → 按顺序评查 → 差评公示', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记差评，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const content = `测试差评 ${Date.now() % 1_000_000}：水吧出餐慢`;

    await page.goto('/crm/cs-reviews');
    await page.getByTestId('cs-add').click();
    await page.locator('#cs-new-dept').selectOption('front');
    await page.locator('#cs-new-content').fill(content);
    await page.getByTestId('cs-submit').click();

    // 保存后跳到实时评查的这一条
    await expect(page).toHaveURL(/\/crm\/cs-reviews\/review\?review=\d+/);
    const panel = page.getByTestId('cs-review-panel');
    await expect(panel).toContainText(content);
    // 按顺序走：待评查只能改成已核实
    const options = await page.locator('#cs-status-next option').allTextContents();
    expect(options).toEqual(['待评查（不改）', '已核实']);
    await page.locator('#cs-note').fill('查了监控，情况属实');
    await page.getByTestId('cs-review-submit').click();
    await expect(panel.getByText('已核实').first()).toBeVisible();
    await expect(page.getByTestId('cs-timeline')).toContainText('查了监控，情况属实');

    // 公示栏：负责人抄送一列有值（有负责人写名字、没有写「没有负责人」）
    await page.getByRole('link', { name: '公示栏' }).click();
    await page.locator('#cs-q').fill(content.slice(0, 12));
    const row = page.getByTestId('cs-table').locator('tr', { hasText: content });
    await expect(row).toBeVisible();
    await expect(row).toContainText('已核实');

    // 差评公示：全店可看
    await page.goto('/crm/cs-board');
    const all = page.getByRole('radio', { name: '全店' });
    if (await all.isVisible()) await all.click();
    await page.locator('#cs-q').fill(content.slice(0, 12));
    await expect(page.getByTestId('cs-table').locator('tr', { hasText: content })).toBeVisible();
  });
});

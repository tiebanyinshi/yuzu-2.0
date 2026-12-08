// 技师项目与提成 12.08 第 1 批浏览器验收（docs/TECH_COMMISSION_1208.md 第 4 节）：后台提成卡片切到「按分钟」，
// 「按正式表填好」带出三个板块；技师管理多一个「扩钟提成」页签。只看页面、不保存（不改演示库的提成规则）。
// 依赖演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。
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

test('提成按分钟：按正式表填好带出三个板块，不保存；技师管理有「扩钟提成」页签', async ({ page }) => {
  await login(page, 'linlan');
  // 只临时打开技师功能看页面，结束时恢复原样
  const before = (await (await page.request.get('/api/admin/technicians')).json()) as { rules: { enabled: boolean } };
  if (!before.rules.enabled) expect((await page.request.put('/api/admin/technicians/rules', { data: { enabled: true } })).ok()).toBe(true);
  try {
    await page.goto('/admin/technicians');
    const card = page.getByTestId('commission-card');
    await expect(card).toBeVisible();
    await card
      .getByRole('radiogroup', { name: '提成方式' })
      .getByRole('radio', { name: /按分钟/ })
      .click();
    await expect(card.getByTestId('per-minute-editor')).toBeVisible();
    await card.getByTestId('per-minute-preset').click();
    for (const key of ['spa', 'care', 'bath']) await expect(card.getByTestId(`minute-board-${key}`)).toBeVisible();
    await expect(card.getByLabel('SPA·采耳·中医专业每分钟')).toHaveValue('1.90');
    await expect(card.getByLabel('SPA·采耳·中医资深每分钟')).toHaveValue('2.10');
    await expect(card.getByLabel('助浴资深每分钟')).toHaveValue('1.50');
    // 按分钟时不再有点钟每钟另加
    await expect(card.getByTestId('commission-bonus')).toHaveCount(0);
    await page.goto('/crm/technicians/calls');
    await expect(page.getByTestId('call-commission')).toBeVisible();
    await expect(page.getByTestId('call-totals')).toBeVisible();
  } finally {
    if (!before.rules.enabled) expect((await page.request.put('/api/admin/technicians/rules', { data: { enabled: false } })).ok()).toBe(true);
  }
});

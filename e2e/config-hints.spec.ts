// 只用隔离演示库，充值套餐拦截保存请求核对旧值，不写入后台。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test('充值只按档位送赠金，实收与有效期可改，保留历史套餐值', async ({ page }) => {
  await login(page);
  await page.goto('/admin/catalog/plans');
  await expect(page.getByText('赠金按充值后的会员档位计算')).toBeVisible();
  const plan = page.getByRole('button', { name: /常泡 500/ });
  await expect(plan).toContainText('¥500.00');
  await expect(plan).not.toContainText('¥50.00');
  await expect(page.getByRole('button', { name: /轻享 300/ })).toBeVisible();
  await noSideScroll(page);
  await plan.click();
  const dialog = page.getByRole('dialog', { name: '编辑充值套餐' });
  await expect(dialog.locator('#c-bonus')).toHaveCount(0);
  await expect(dialog.locator('#c-amount')).toHaveValue('500');
  await dialog.locator('#c-valid').fill('30');
  await page.route('**/api/plans/*', (route) => route.fulfill({ status: 422, json: { message: '测试拦截' } }));
  const saved = page.waitForRequest((req) => req.method() === 'PUT' && req.url().includes('/api/plans/'));
  await dialog.getByRole('button', { name: '保存' }).click();
  expect((await saved).postDataJSON()).toMatchObject({ bonusAmount: 5000, payAmount: 50000, bonusValidDays: 30 });
});

for (const [path, active, obsolete] of [
  ['/admin/tags/rules', '[data-testid="rules-grace"]', '[data-testid="rules-overtime-hourly"]'],
  ['/admin/dictionaries', '[data-testid="dict-voidReasons"]', '[data-testid="dict-cancelReasons"], [data-testid="dict-surchargeReasons"]'],
  ['/erp/settings/inventory', '#i-threshold', '#i-urgent-cap'],
] as const) {
  test(`${path}：保留有效设置，移除无效输入框`, async ({ page }) => {
    await login(page);
    await page.goto(path);
    await expect(page.locator(active)).toBeVisible();
    await expect(page.locator(obsolete)).toHaveCount(0);
    await noSideScroll(page);
  });
}

for (const [path, words] of [
  ['/admin/membership/benefits?view=vip', ['要勾上「VIP 柜只许等级够的会员用」才起作用']],
  ['/admin/stores', ['现在只用到名称；税号、地址电话、开户行、账号只作记录']],
  ['/erp/settings/expenses', ['现在不起作用：不管多少钱，每张报销都要审批']],
] as const) {
  test(`${path}：保留生效条件，页面不横向滚`, async ({ page }) => {
    await login(page);
    await page.goto(path);
    for (const w of words) await expect(page.getByText(w).first()).toBeVisible();
    await noSideScroll(page);
  });
}

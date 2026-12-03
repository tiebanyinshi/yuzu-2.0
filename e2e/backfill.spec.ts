// v0.5.0 浏览器验收：依赖 seed-demo、seed-frontdesk-demo、seed-billing-demo（仅独立演示库）。
//   · 看板在店未结含门票估算。
//   · 8.3.23 起旧版发卡台删了（店主 2026-12-03 QM9），在旧版上测的补录纸质单、找客人、锁牌解锁、会话出错不跳登录随之删掉；
//     收银台的补录纸质单见 frontline-cashier.spec.ts，服务端规则见 tests/backfill.test.ts。
// 账号：店主 linlan，密码 yuzu2026。只读，只在门店电脑尺寸执行。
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

test.describe('v0.5.0 前台', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸执行一次');

  test('看板：在店未结含门票估算', async ({ page }) => {
    await login(page, 'linlan');
    const d = (await (await page.request.get('/api/dashboard')).json()) as { inStore: { count: number; unsettled: number; ticketEstimate: number } };
    test.skip(d.inStore.count === 0, '演示库里没有在店客人');
    expect(d.inStore.ticketEstimate).toBeGreaterThan(0);
    await page.goto('/crm/dashboard');
    await expect(page.getByTestId('dashboard-instore-estimate')).toContainText('门票估算');
  });
});

// 8.0.21 浏览器验收：平台验券（docs/INTEGRATIONS_V8021.md 第 3 节，CW-H）。
// 应用要带 INTEGRATIONS_MOCK=true 启动（只许开发、测试实例）；没带时整组跳过。
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026。
//   · 平台核销补录页「验券对账」取不回来：写明加载失败、可以重试。
// 8.3.22 起旧版发卡台、收银台删了（店主 2026-12-03 QM9）：在旧版结账框里测的验券、核销、撤销核销、验券结果待确认随之删掉，服务端规则见 tests/platform-verify.test.ts。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username = 'linlan') {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

test.describe('8.0.21 平台验券', () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== '门店电脑', '会写数据的流程只在门店电脑组执行');
  });

  test('「验券对账」取不回来：写明加载失败、可以重试', async ({ page }) => {
    test.setTimeout(90_000);
    await login(page);
    const status = (await (await page.request.get('/api/platform/verify/status')).json()) as { mode: string };
    test.skip(status.mode !== 'mock', '应用没有带 INTEGRATIONS_MOCK=true 启动（只在开发、测试实例）');
    await page.route('**/api/platform/recon?*', (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: '服务暂时不可用' } }) }),
    );
    await page.goto('/crm/platform');
    await page.getByRole('radio', { name: '验券对账' }).click();
    const failed = page.getByTestId('voucher-recon-error');
    await expect(failed).toBeVisible({ timeout: 20_000 });
    await page.unroute('**/api/platform/recon?*');
    await failed.getByTestId('voucher-recon-error-retry').click();
    await expect(page.getByTestId('voucher-recon-error')).toHaveCount(0, { timeout: 20_000 });
  });
});

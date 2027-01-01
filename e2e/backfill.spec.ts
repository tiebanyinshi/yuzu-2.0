// v0.5.0 浏览器验收：依赖 seed-demo、seed-frontdesk-demo、seed-billing-demo（仅独立演示库）。
//   · 看板在店未结含门票估算。
//   · 8.3.23 起旧版发卡台删了（店主 2026-12-03 QM9），在旧版上测的补录纸质单、找客人、锁牌解锁、会话出错不跳登录随之删掉；
//     收银台的补录纸质单见 frontline-cashier.spec.ts，服务端规则见 tests/backfill.test.ts。
// 账号：店主 linlan，密码 yuzu2026。只读，在门店电脑组内核对看板的四种尺寸。
import { expect, test } from '@playwright/test';
import type { DashboardData } from '../src/shared/checkout';
import { expectFits } from './fits';
import { loginToMain as login } from './portal';

test.describe('v0.5.0 前台', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸执行一次');

  test('看板：在店未结含门票估算', async ({ page }) => {
    await login(page, 'linlan');
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/dashboard' && r.ok());
    await page.goto('/crm/dashboard');
    const d = (await (await response).json()) as DashboardData;
    const store = d.inStore!;
    expect(store.count).toBeGreaterThan(0);
    expect(store.ticketEstimate).toBeGreaterThan(0);
    const board = page.getByTestId('dashboard');
    const flow = board.getByTestId('dashboard-visit-flow');
    await expect(flow).toContainText(`${store.hereToday + store.hereEarlier} 位`);
    await expect(flow).toContainText(`本日 ${store.hereToday} · 跨日 ${store.hereEarlier}`);
    await expect(flow).toContainText(`本日到店 ${store.arrivals} 人次`);
    await expect(flow).toContainText('人时（含外出）');
    await expect(board).toContainText(`已结 ${d.todayStats.guests} 位 · ${d.todayStats.checkouts} 张`);
    await expect(board.getByTestId('dashboard-instore-estimate')).toContainText('门票估算');
    for (const [width, height] of [
      [1920, 1080],
      [1280, 720],
      [1355, 903],
      [360, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expectFits(page);
      await expect(flow).toBeInViewport({ ratio: 1 });
    }
  });
});

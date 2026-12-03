// 回测整改 P08（docs/YUZU_REQ_V820.md 第 9 节，回测 3-1）：后台「餐饮 → 档口与出品」里能配房态点单的分类（只读，不写库）。
// 8.3.22 起旧版房态删了（店主 2026-12-03 QM9、QM10）：旧版房态卡片上的点单面板、点单记录里撤单那一条随之删掉——
//   新版房态的房内点单（dd）、点单记录（dj）与撤点单（cd）在 frontline-rooms.spec.ts（第 2.10 节），服务端规则见 tests/room-orders.test.ts。
// 账号：店主 linlan，密码 yuzu2026。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|后台/ }).first()).toBeVisible({ timeout: 30_000 });
}

test.describe('回测整改 房态点单', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑');

  test('后台：餐饮 → 档口与出品里能配房态点单的分类', async ({ page }) => {
    await login(page);
    await page.goto('/admin/dining/stations');
    const card = page.getByTestId('room-order-config');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('room-order-config-water')).toContainText('水吧');
    await expect(card.getByTestId('room-order-config-fruit')).toContainText('果吧');
    await expect(card.getByTestId('room-order-config-save')).toBeDisabled();
  });
});

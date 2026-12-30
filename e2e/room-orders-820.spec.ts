// 回测整改 P08（docs/YUZU_REQ_V820.md 第 9 节，回测 3-1）：后台「餐饮 → 档口与出品」里能配房态点单的分类（只读，不写库）；
// 菜品 SKU 表第 2 批起这张卡片删掉，改成核对它不在了。
// 8.3.23 起旧版房态删了（店主 2026-12-03 QM9、QM10）：旧版房态卡片上的点单面板、点单记录里撤单那一条随之删掉——
//   新版房态的房内点单（dd）、点单记录（dj）与撤点单（cd）在 frontline-rooms.spec.ts（第 2.10 节），服务端规则见 tests/room-orders.test.ts。
// 账号：店主 linlan，密码 yuzu2026。
import { expect, test } from '@playwright/test';
import { loginToMainOrAdmin as login } from './portal';

test.describe('回测整改 房态点单', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑');

  // 菜品 SKU 表第 2 批（店主 2026-12-15 SM28「更新版本就换」，docs/DISH_SKU_MATRIX.md）：房态点单能点哪些菜看菜品表「其他包房」那一列，
  // 这张「房态点单能点的分类」卡片与「分类在哪能点」一起从餐饮设置里删掉；服务端规则见 tests/dish-locations.test.ts
  test('后台：餐饮设置里不再有房态点单的分类、分类在哪能点', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/admin/dining/settings');
    await expect(page.getByTestId('dining-rules-card')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('room-order-config')).toHaveCount(0);
    await expect(page.getByText('分类在哪能点')).toHaveCount(0);
    await expect(page.getByText('餐厅点单必须填桌号')).toHaveCount(0);
  });
});

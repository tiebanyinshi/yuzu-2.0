// MC5（店主 2026-12-31）：下线「价目与套餐 → 技师项目正式表」独立页签，分类数字快捷键 1–9 并入「项目分类」页，
// 服务端只读核对接口 GET /api/admin/catalog/official 保留一个兼容周期。
// 店主 linlan（密码 yuzu2026）。只在门店电脑尺寸跑。
import { expect, test, type Page } from '@playwright/test';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';
import type { OfficialPlan } from '../src/shared/tangqi-items';
import { loginToMainOrAdmin as login } from './portal';

const planOf = async (page: Page) => (await (await page.request.get('/api/admin/catalog/official')).json()) as OfficialPlan;

test.describe('技师项目正式表下线与项目分类快捷键并入（MC5）', () => {
  test('独立页签已下线且自动跳回价目与套餐，只读核对接口保持兼容，快捷键 1–9 在「项目分类」内维护', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '后台页面只在门店电脑尺寸跑');
    await login(page, 'linlan');

    // 1. 只读接口保持兼容周期
    const plan = await planOf(page);
    expect(['price', 'sheet']).toContain(plan.source);
    expect(Array.isArray(plan.rows)).toBe(true);

    // 2. 旧地址 /admin/catalog/official 不再挂独立页签，跳回默认页签；页签条无「技师项目正式表」
    await page.goto('/admin/catalog/official');
    await expect(page).toHaveURL(/\/admin\/catalog$/);
    await expect(page.getByTestId('subnav').getByRole('link')).not.toContainText(['技师项目正式表']);

    // 3. 分类数字快捷键 1–9 已并入「项目分类」页每个分类的设置弹窗
    await page.goto('/admin/catalog/groups');
    await expect(page.getByTestId('item-groups')).toBeVisible();
    const groupsAdmin = (await (await page.request.get('/api/admin/item-room-groups')).json()) as ItemRoomGroupsAdmin;
    expect(groupsAdmin.groups.length).toBeGreaterThan(0);
    const first = groupsAdmin.groups[0]!;
    await page.getByTestId(`item-group-edit-${first.name}`).click();
    const hotkey = page.getByTestId('item-group-edit-hotkey');
    await expect(hotkey).toBeVisible();
    await expect(page.getByTestId('item-group-save')).toBeDisabled();
    const nextKey = first.hotkey === '9' ? '8' : '9';
    await hotkey.selectOption(nextKey);
    await expect(page.getByTestId('item-group-save')).toBeEnabled();
    await page.keyboard.press('Escape');
  });
});

// 后台价目「消费项目」（店主 2026-12-11《餐饮后台管理需求汇总》第 1 条，docs/PENDING_DECISIONS.md CY1–CY3）：
// 顶栏搜索（名称、分类、编号）、点一行编辑；编辑框里「删除」= 停用并隐藏，列表最底下「已删除的项目」里找回来、恢复（还是停用的，
// 在「已停用」里列；列表只列在用的，菜品理顺 LS13，店主 2026-12-13）。
// 服务端的规矩（对接了价目表的不能在这里删、再删不重复记、审计）见 tests/catalog-items-delete.test.ts。

import { expect, type Page } from '@playwright/test';
import { diningTest } from './dining-setup';
import { passPortal } from './portal';

// 「菜在菜品管理」那句点过去要餐饮功能开着
const test = diningTest();
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const NAME = `删改试菜 ${RUN}`;

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|后台/ }).first()).toBeVisible({ timeout: 30_000 });
}

test.describe('消费项目：搜索、删除与恢复（店主 2026-12-11）', () => {
  test('搜到 → 编辑框里删除（确认）→ 列表不再列 → 已删除的项目 → 恢复（仍是停用，在「已停用」里）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会改消费项目，只在门店电脑这一组执行一次');
    await login(page);
    const created = await page.request.post('/api/items', { data: { name: NAME, category: '小吃', price: 1800 } });
    expect(created.ok(), await created.text()).toBe(true);

    await page.goto('/admin/catalog');
    const list = page.getByTestId('catalog-items');
    await expect(list).toBeVisible();
    // 菜品理顺第 3b 批（LS1）：菜不在这里列，写明去菜品管理
    await expect(page.getByTestId('catalog-items-dishes-moved')).toContainText('餐饮 → 菜品管理');
    // 点过去能一下回来（菜品 SKU 表第 3.1 节，与别处的「去菜品管理改」同一个部件）
    await page.getByTestId('catalog-items-dishes-moved').getByTestId('dish-manage-link').click();
    await expect(page).toHaveURL(/\/admin\/dining\/dishes\?/);
    await expect(page.getByTestId('dishes-jump-back')).toHaveText('← 回到消费项目');
    await page.getByTestId('dishes-jump-back').click();
    await expect(page).toHaveURL(/\/admin\/catalog\/?/);
    await expect(list).toBeVisible();
    // 搜索：按名称里的一段；搜不到的给「清除搜索」
    await page.getByTestId('catalog-items-search').fill('不存在的项目名');
    await expect(list).toContainText('没有符合的项目');
    await page.getByTestId('catalog-items-search').fill(RUN);
    await expect(list.locator('[data-testid^="catalog-item-"]')).toHaveCount(1);
    await page.getByTestId(`catalog-item-${NAME}`).click();

    // 删除要确认；确认框说明能恢复
    await page.getByTestId('item-delete').click();
    await expect(page.getByRole('dialog', { name: `删除「${NAME}」？` })).toContainText('已删除的项目');
    await page.getByTestId('item-delete-confirm').click();
    await expect(page.getByText(`「${NAME}」已删除`)).toBeVisible();
    await expect(page.getByTestId(`catalog-item-${NAME}`)).toHaveCount(0);

    // 找回来：列表最底下「已删除的项目」，点一项打开编辑框点「恢复」
    await page.getByTestId('catalog-items-deleted-open').click();
    await expect(page.getByTestId('catalog-items-deleted-list')).toBeVisible();
    await page.getByTestId(`catalog-deleted-${NAME}`).click();
    await expect(page.getByTestId('item-deleted')).toBeVisible();
    await page.getByTestId('item-restore').click();
    await expect(page.getByText(`「${NAME}」已恢复`)).toBeVisible();
    // 恢复后是停用的：默认只列在用的，不在；「已停用」里有
    await expect(page.getByTestId(`catalog-item-${NAME}`)).toHaveCount(0);
    await page
      .getByRole('radiogroup', { name: '状态' })
      .getByRole('radio', { name: /已停用/ })
      .click();
    await expect(page.getByTestId(`catalog-item-${NAME}`)).toContainText('已停用');
  });

  test('两个标签页都开着消费项目：一个里改名，另一个不刷新就跟上（按领域失效，lib/queryDomains.ts）', async ({ page, context }, info) => {
    test.skip(info.project.name !== '门店电脑', '会改消费项目，只在门店电脑这一组执行一次');
    await login(page);
    const before = `联动试菜 ${RUN}`;
    const after = `联动改名 ${RUN}`;
    const created = await page.request.post('/api/items', { data: { name: before, category: '小吃', price: 1900 } });
    expect(created.ok(), await created.text()).toBe(true);

    await page.goto('/admin/catalog');
    const other = await context.newPage();
    await other.goto('/admin/catalog');
    await expect(other.getByTestId(`catalog-item-${before}`)).toBeVisible();

    await page.getByTestId(`catalog-item-${before}`).click();
    await page.locator('#c-name').fill(after);
    await page.getByTestId('item-save').click();
    await expect(page.getByTestId(`catalog-item-${after}`)).toBeVisible();
    // 收银目录一分钟内不重取：没有标签页广播的话，这里 10 秒等不到
    await expect(other.getByTestId(`catalog-item-${after}`)).toBeVisible();
    await expect(other.getByTestId(`catalog-item-${before}`)).toHaveCount(0);
    await other.close();
  });
});

// 技师项目与提成 12.08 第 3 批（docs/TECH_COMMISSION_1208.md 第 6 节）的浏览器验收：后台 → 价目与套餐 → 「技师项目正式表」——
//   · 按正式表核对：表格列出要处理的（默认只看要处理的，切「全部」列满正式表 57 项）、套用按钮写明改几个新建几个、正式表缺数据的写「待补」；
//   · 分类的数字快捷键：每个分类一个选择框，「按正式表的顺序」「都不设」改了草稿才能保存。
// 只读：不点「套用」、不保存（演示库的项目与设置不动），可重复执行。店主 linlan（密码 yuzu2026）。只在门店电脑尺寸跑。
import { expect, test, type Page } from '@playwright/test';
import { TANGQI_ITEMS } from '../src/shared/tangqi-items';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|后台/ }).first()).toBeVisible({ timeout: 30_000 });
}

test.describe('技师项目正式表（12.08 第 3 批）', () => {
  test('按正式表核对：只看要处理的 / 全部、套用按钮写明数目、缺数据的待补；分类快捷键改了才能保存', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '后台页面只在门店电脑尺寸跑');
    await login(page);
    await page.goto('/admin/catalog/official');
    const card = page.getByTestId('official-table');
    await expect(card).toBeVisible();
    await expect(card).toContainText(`共 ${TANGQI_ITEMS.length} 项`);
    await expect(card).toContainText('价格一律不动');
    const apply = page.getByTestId('official-apply');
    await expect(apply).toContainText(/套用（改 \d+ 个、新建 \d+ 个）/);

    // 切「全部」：正式表每一项一行；缺时长与价格的那一项写「待补」、不处理
    await card.getByRole('radio', { name: '全部' }).click();
    const rows = page.getByTestId('official-rows');
    for (const o of TANGQI_ITEMS.slice(0, 3)) await expect(page.getByTestId(`official-row-${o.name}`)).toBeVisible();
    const missing = TANGQI_ITEMS.find((o) => o.minutes === null)!;
    const row = page.getByTestId(`official-row-${missing.name}`);
    await expect(row).toContainText('待补');
    await expect(row).toContainText('不处理');
    await expect(rows).toContainText('70 分钟 · 单钟');
    // 切回只看要处理的：已一致的不列
    await card.getByRole('radio', { name: '只看要处理的' }).click();
    await expect(page.getByTestId('official-rows').getByText('已一致', { exact: true })).toHaveCount(0);

    // 分类快捷键：没改草稿时保存按钮灰着；「按正式表的顺序」以后能保存（这里不存）
    const keys = page.getByTestId('category-keys');
    await expect(keys).toBeVisible();
    const save = page.getByTestId('category-keys-save');
    await expect(save).toBeDisabled();
    await page.getByTestId('category-keys-official').click();
    await expect(save).toBeEnabled();
  });
});

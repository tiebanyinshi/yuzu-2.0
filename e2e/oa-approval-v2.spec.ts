// 8.3.61 OA 审批流程管理 2.0 浏览器验收（docs/OA_APPROVAL_V2.md）：后台从通用审批模型新建模板、删一个字段、发布；
// 员工发起页按功能区找到它、搜索、星标置顶进「常用」；组织架构里新建职位、打开导入覆盖。
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026。
import { expect, test } from '@playwright/test';
import { passPortal } from './portal';

test.describe('OA 审批 2.0', () => {
  test('从模型新建并发布，员工端按功能区、搜索、常用找到；职位字典与导入覆盖', async ({ page }) => {
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    await page.waitForURL((u) => !u.pathname.startsWith('/login'));
    const stamp = Date.now().toString(36).slice(-5);
    const name = `报修${stamp}`;

    // 后台：从「报修」模型新建，改名、删最后一个字段，发布
    await page.goto('/admin/oa-approvals/designer');
    await page.getByTestId('oad-new').click();
    await page.getByTestId('oad-model-repair').click();
    await page.getByTestId('oad-name').fill(name);
    const fields = page.locator('[data-testid^=oad-field-][data-testid$=-del]');
    const before = await fields.count();
    await fields.last().click();
    await expect(fields).toHaveCount(before - 1);
    await page.getByTestId('oad-publish').click();
    await expect(page.getByTestId('oad-list')).toContainText(name);

    // 员工端：维修单功能区里有它；搜索；星标后进「常用」
    await page.goto('/oa/approvals/new');
    await expect(page.getByTestId('oa-approval-zone-repair')).toContainText(name);
    await page.getByTestId('oa-approval-search').fill(stamp);
    await expect(page.getByTestId('oa-approval-zone-repair')).toContainText(name);
    await expect(page.getByTestId('oa-approval-zone-hr')).toHaveCount(0);
    await page.getByTestId('oa-approval-search').fill('');
    const card = page.getByTestId('oa-approval-zone-repair').locator('[data-testid^=oa-approval-tpl-]', { hasText: name });
    const code = (await card.getAttribute('data-testid'))!.replace('oa-approval-tpl-', '');
    await page.getByTestId('oa-approval-zone-repair').getByTestId(`oa-approval-star-${code}`).click();
    await expect(page.getByTestId('oa-approval-common')).toContainText(name);

    // 组织架构：新建职位，导入覆盖能打开、有模板下载
    await page.goto('/admin/org');
    await page.getByTestId('org-job-new').click();
    await page.getByTestId('org-job-name').fill(`顾问${stamp}`);
    await page.getByTestId('org-job-save').click();
    await expect(page.getByTestId('org-job-list')).toContainText(`顾问${stamp}`);
    await page.getByTestId('org-overwrite').click();
    await expect(page.getByTestId('org-ow-template')).toBeVisible();
  });
});

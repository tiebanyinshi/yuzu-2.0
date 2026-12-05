// 8.3.61 OA 审批流程管理 2.0 浏览器验收（docs/OA_APPROVAL_V2.md）：后台从通用审批模型新建模板、删一个字段、发布；
// 员工发起页按功能区找到它、搜索、星标置顶进「常用」；组织架构里新建职位、打开导入覆盖。
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026。
import { expect, test, type Browser } from '@playwright/test';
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

    // 新建没收到结果（请求到了服务端、回答丢了）：列表上方查回，确认前不能新建；查回确认已建好，只有一个
    const lost = `用车${stamp}`;
    await page.route('**/api/oa/approval/designer/templates', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await route.fetch();
      await route.abort('connectionreset').catch(() => undefined);
    });
    await page.getByTestId('oad-new').click();
    await page.getByTestId('oad-model-car').click();
    await page.getByTestId('oad-name').fill(lost);
    await page.getByTestId('oad-save-draft').click();
    await expect(page.getByTestId('oa-pending-ops')).toContainText('新建审批模板');
    await expect(page.getByTestId('oad-new')).toBeDisabled();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.getByTestId('oa-pending-ops').getByRole('button', { name: '查回' }).click();
    await expect(page.getByTestId('oa-pending-ops')).toHaveCount(0);
    await expect(page.getByTestId('oad-new')).toBeEnabled();
    const all = (await (await page.request.get('/api/oa/approval/designer/templates')).json()) as { name: string }[];
    expect(all.filter((t) => t.name === lost)).toHaveLength(1);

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

    // 创建人指定的编辑人（普通员工，没有后台入口）：在「审批」页的「模板管理」里能打开编辑，列表上有创建人与最近修改人
    const editor = `ed${stamp}`;
    const hired = await page.request.post('/api/staff', { data: { username: editor, displayName: `编辑人${stamp}`, position: 'front.staff', password: 'yuzu2026' } });
    expect(hired.status(), await hired.text()).toBe(201);
    const editorId = ((await hired.json()) as { id: number }).id;
    const list = (await (await page.request.get('/api/oa/approval/designer/templates')).json()) as { id: number; name: string; version: number }[];
    const tpl = list.find((t) => t.name === name)!;
    expect((await page.request.put(`/api/oa/approval/designer/templates/${tpl.id}/editors`, { data: { version: tpl.version, staffIds: [editorId] } })).status()).toBe(200);
    await editorCanEdit(page.context().browser()!, editor, stamp, tpl.id, name);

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

async function editorCanEdit(browser: Browser, username: string, stamp: string, id: number, name: string) {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await ctx.newPage();
  expect((await p.request.post('/api/auth/login', { data: { username, password: 'yuzu2026' } })).status()).toBe(200);
  expect((await p.request.post('/api/auth/change-password', { data: { currentPassword: 'yuzu2026', newPassword: `Edit-${stamp}-2026` } })).status()).toBe(200);
  await p.goto('/oa/approvals');
  await p.getByTestId('oa-my-templates').click();
  await expect(p.getByTestId('oad-list')).toContainText(name);
  await expect(p.getByTestId(`oad-created-${id}`)).toContainText('林岚');
  // 最近一次改动是店主指定编辑人
  await expect(p.getByTestId(`oad-updated-${id}`)).toContainText('林岚');
  await p.getByTestId(`oad-edit-${id}`).click();
  await expect(p.getByTestId('oad-name')).toHaveValue(name);
  await ctx.close();
}

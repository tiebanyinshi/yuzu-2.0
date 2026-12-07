// WCP 组织架构「调整层级」（店主 2026-12-07，docs/OA.md 第 4 节）浏览器验收：把男宾部整组移到前厅部下面、上移、保存，
// 部门树按新层级显示；用完按原来的层级恢复（可重复执行）。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { passPortal } from './portal';

type Org = { departments: { key: string; name: string; parentKey: string | null; version: number }[] };

test.describe('组织架构：调整层级', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑一次');

  test('移到别的部门下面、上移，保存以后树按新层级；放弃不改', async ({ page }) => {
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    const before = (await (await page.request.get('/api/oa/org')).json()) as Org;
    const original = before.departments.map((d) => ({ key: d.key, parentKey: d.parentKey }));
    try {
      await page.goto('/admin/org');
      // 放弃：草稿不保存
      await page.getByTestId('org-arrange').click();
      await page.getByTestId('org-arrange-move-male').selectOption('front');
      await expect(page.getByTestId('org-arrange-male')).toContainText('已移动');
      await page.getByTestId('org-arrange-cancel').click();
      await expect(page.getByTestId('org-tree')).toBeVisible();

      await page.getByTestId('org-arrange').click();
      await page.getByTestId('org-arrange-move-male').selectOption('front');
      await page.getByTestId('org-arrange-save').click();
      await expect(page.getByTestId('org-tree')).toBeVisible();
      const after = (await (await page.request.get('/api/oa/org')).json()) as Org;
      expect(after.departments.find((d) => d.key === 'male')!.parentKey).toBe('front');
      // 树里男宾部比前厅部多缩进一级
      const pad = async (key: string) => page.getByTestId(`org-dept-${key}`).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
      expect((await pad('male')) - (await pad('front'))).toBe(18);

      // Codex 审查 #295 P1：调整页开着时别人先保存了层级，页面后台刷新（切回窗口）以后再保存，要被拒绝，不能整棵覆盖别人的
      await page.getByTestId('org-arrange').click();
      await page.getByTestId('org-arrange-move-female').selectOption('front');
      const other = (await (await page.request.get('/api/oa/org')).json()) as Org;
      const theirs = other.departments.map((d) => ({ key: d.key, parentKey: d.key === 'male' ? 'gmo' : d.parentKey }));
      const saved = await page.request.put('/api/oa/org/layout', { data: { clientKey: randomUUID(), items: theirs, versions: Object.fromEntries(other.departments.map((d) => [d.key, d.version])) } });
      expect(saved.ok(), await saved.text()).toBe(true);
      // 页面数据 5 秒内算新鲜，切回窗口不重取：一直模拟切回窗口，直到真的重新取了组织架构
      let refetched = false;
      page.on('response', (r) => {
        if (r.url().endsWith('/api/oa/org') && r.request().method() === 'GET') refetched = true;
      });
      await expect
        .poll(
          async () => {
            await page.evaluate(() => {
              window.dispatchEvent(new Event('visibilitychange'));
              window.dispatchEvent(new Event('focus'));
            });
            return refetched;
          },
          { timeout: 20_000, intervals: [1000] },
        )
        .toBe(true);
      await page.getByTestId('org-arrange-save').click();
      await expect(page.getByTestId('org-arrange-tree')).toContainText('刚被别人改过');
      const kept = (await (await page.request.get('/api/oa/org')).json()) as Org;
      expect(kept.departments.find((d) => d.key === 'male')!.parentKey).toBe('gmo');
      await page.getByTestId('org-arrange-cancel').click();

      // Codex 审查 #295 P1：保存没到服务器（网关回 504）→ 记在页面上方「结果待确认」，按原内容重新提交后生效
      await page.reload();
      await page.getByTestId('org-arrange').click();
      await page.getByTestId('org-arrange-move-female').selectOption('front');
      await page.route('**/api/oa/org/layout', (route) => route.fulfill({ status: 504, body: 'gateway timeout' }), { times: 1 });
      await page.getByTestId('org-arrange-save').click();
      const pending = page.getByTestId('erp-pending');
      await expect(pending).toContainText('调整组织架构层级');
      await pending.getByTestId('erp-pending-resend').click();
      await expect(pending).toHaveCount(0);
      const resent = (await (await page.request.get('/api/oa/org')).json()) as Org;
      expect(resent.departments.find((d) => d.key === 'female')!.parentKey).toBe('front');
    } finally {
      // 恢复原来的层级（顺序按原来的列表）
      const now = (await (await page.request.get('/api/oa/org')).json()) as Org;
      const r = await page.request.put('/api/oa/org/layout', {
        data: { clientKey: randomUUID(), items: original, versions: Object.fromEntries(now.departments.map((d) => [d.key, d.version])) },
      });
      expect(r.ok(), await r.text()).toBe(true);
    }
  });
});

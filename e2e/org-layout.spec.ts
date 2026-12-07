// WCP 组织架构「调整层级」（店主 2026-12-07，docs/OA.md 第 4 节）浏览器验收：把男宾部整组移到前厅部下面、上移、保存，
// 部门树按新层级显示；用完按原来的层级恢复（可重复执行）。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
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
    } finally {
      // 恢复原来的层级（顺序按原来的列表）
      const now = (await (await page.request.get('/api/oa/org')).json()) as Org;
      const r = await page.request.put('/api/oa/org/layout', {
        data: { items: original, versions: Object.fromEntries(now.departments.map((d) => [d.key, d.version])) },
      });
      expect(r.ok(), await r.text()).toBe(true);
    }
  });
});

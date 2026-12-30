// 万能卡手牌分类、芯片号录入、前台刷开全部锁柜与独立实时操作日志的浏览器端到端验收（店主 2026-12-21）：
//   ① CRM 设置「手牌与前台 → 万能卡」新增万能卡并录入芯片号，验证同时出现在「手牌池」的万能卡分类中；
//   ② 切到前台发卡台「万能卡」页签（/crm/frontdesk?tab=master），查看万能卡与独立操作日志；
//   ③ 点击「刷开锁柜」模拟万能卡刷开任意锁柜，验证独立操作日志无需手动刷新即实时出现新记录；
//   ④ 清理：软删除本次测试新建的万能卡。只在门店电脑尺寸执行一次。

import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { loginToMain as login } from './portal';

test.describe('万能卡手牌分类与独立实时日志', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会新建并软删万能卡，只在门店电脑尺寸执行一次');
  });

  test('设置页新增万能卡与芯片号 → 手牌池可见 → 前台刷开锁柜实时写入独立操作日志', async ({ page }) => {
    await login(page, 'zhangjl');
    const suffix = String(randomInt(1000, 9999));
    const code = `MT${suffix}`;
    const uid = `E2E${suffix}AA`;
    let createdId: number | null = null;

    try {
      // ① CRM 设置 → 手牌与前台 → 万能卡：新增万能卡并录入芯片号
      await page.goto('/admin/tags/master');
      await expect(page.getByTestId('master-tags-panel')).toBeVisible();
      await page.getByTestId('master-tag-add-btn').click();
      await page.getByTestId('master-create-code').fill(code);
      await page.getByTestId('master-create-name').fill('端到端验收万能卡');
      await page.getByTestId('master-create-uid').fill(uid);
      await page.getByTestId('master-create-submit').click();

      await expect(page.getByTestId(`master-tag-row-${code}`)).toBeVisible();
      await expect(page.getByTestId(`master-tag-uid-${code}`)).toContainText(uid);

      // 查一下刚建的 id 以便 finally 清理
      const listRes = await page.request.get('/api/frontdesk/master-tags');
      expect(listRes.ok()).toBe(true);
      const listJson = (await listRes.json()) as { tags: { id: number; code: string }[] };
      createdId = listJson.tags.find((t) => t.code === code)?.id ?? null;
      expect(createdId).toBeTruthy();

      // 手牌池页签也能看到万能卡手牌分类
      await page.goto('/admin/tags/pool');
      await expect(page.getByTestId('admin-zone-master')).toBeVisible();
      await expect(page.getByTestId(`admin-master-tag-${code}`)).toBeVisible();

      // ② 前台 → 万能卡页签：刷开锁柜并验证独立操作日志实时出现
      await page.goto('/crm/frontdesk?tab=master');
      await expect(page.getByTestId('master-tags-desk')).toBeVisible();
      await expect(page.getByTestId('frontdesk-tab-master')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId(`master-tag-row-${code}`)).toBeVisible();

      await page.getByTestId(`master-tag-open-${code}`).click();
      await expect(page.getByTestId('master-swipe-open-dialog')).toBeVisible();
      await page.getByTestId('master-open-locker').fill('P008');
      await page.getByTestId('master-open-kind').selectOption('phone');
      await page.getByTestId('master-open-reason').fill('端到端验收万能卡刷开手机柜');
      await page.getByTestId('master-open-submit').click();

      // 无需整页刷新，独立操作日志表实时出现该刷开记录
      const logsTable = page.getByTestId('master-logs-table');
      await expect(logsTable).toContainText(code);
      await expect(logsTable).toContainText('P008');
      await expect(logsTable).toContainText('端到端验收万能卡刷开手机柜');
    } finally {
      if (createdId) {
        await page.request.post(`/api/frontdesk/master-tags/${createdId}/delete`).catch(() => undefined);
      }
    }
  });
});

// 餐厅第 2 批浏览器验收（docs/DINING_BUFFET_ROOM.md 第 5.1 节）：后台「档口与出品」建分档口（选上级档口）、列表分层；
// 「传菜单」卡片三选一、各自列出要配的打印机，保存后接口里是新方案。依赖演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。
// 档口名带随机后缀，可重复执行（档口不删，最后停用）；传菜方案最后改回原来的。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { DiningAdmin } from '../src/shared/dining';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

const admin = async (page: Page) => (await (await page.request.get('/api/admin/dining')).json()) as DiningAdmin;

test.describe('餐厅第 2 批 · 总档口与传菜单', () => {
  test('建总档口、挂一个分档口，列表里分层；传菜单选「区域」列出各区域和「其他」，保存后生效', async ({ page }) => {
    await login(page, 'linlan');
    const before = await admin(page);
    const original = before.pass!;
    const tag = randomUUID().slice(0, 4);
    const top = `总${tag}`;
    const child = `分${tag}`;
    await page.goto('/admin/dining/stations');
    try {
      for (const [name, parent] of [
        [top, null],
        [child, top],
      ] as const) {
        await page.getByTestId('dining-station-new').click();
        await page.getByTestId('dining-station-name').fill(name);
        if (parent) await page.getByTestId('dining-station-parent').selectOption({ label: parent });
        await page.getByTestId('dining-station-save').click();
        await expect(page.getByTestId(`dining-station-${name}`)).toBeVisible();
      }
      await expect(page.getByTestId(`dining-station-${child}`)).toContainText(`分档口 · 属于${top}`);
      await expect(page.getByTestId(`dining-station-${top}`)).toContainText('总档口 · 管 1 个分档口');
      // 总档口的上级下拉锁住（只分一层）
      await page.getByTestId(`dining-station-${top}`).getByRole('button', { name: '编辑' }).click();
      await expect(page.getByTestId('dining-station-parent')).toBeDisabled();
      await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();

      const card = page.getByTestId('dining-pass');
      await card.getByRole('radio', { name: '区域' }).click();
      await expect(page.getByTestId('dining-pass-mode-text')).toContainText('这一单全部的菜合成一张');
      await expect(page.getByTestId('dining-pass-area-散桌')).toBeVisible();
      await expect(page.getByTestId('dining-pass-area-other')).toBeVisible();
      await card.getByRole('radio', { name: '传菜口' }).click();
      await expect(page.getByTestId(`dining-pass-pass-${(await admin(page)).stations.find((s) => s.name === top)!.id}`)).toBeVisible();
      await card.getByRole('radio', { name: '区域' }).click();
      await page.getByTestId('dining-pass-save').click();
      await expect.poll(async () => (await admin(page)).pass?.mode).toBe('area');
    } finally {
      // 改回原来的方案；新建的两个档口停用（先停分档口）
      await page.request.put('/api/admin/dining/pass', {
        data: { mode: original.mode, passPrinters: original.passPrinters, areaPrinters: original.areaPrinters },
      });
      const now = await admin(page);
      for (const name of [child, top]) {
        const s = now.stations.find((x) => x.name === name);
        if (s) await page.request.put(`/api/admin/dining/stations/${s.id}`, { data: { name, sortOrder: s.sortOrder, active: false } });
      }
    }
  });
});

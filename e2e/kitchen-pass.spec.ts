// 餐厅第 2 批浏览器验收（docs/DINING_BUFFET_ROOM.md 第 5.1 节）：后台「档口与出品」建分档口（选上级档口）、列表分层；
// 「传菜单」卡片三选一、各自列出要配的打印机，保存后接口里是新方案。依赖演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。
// 档口名带随机后缀，可重复执行（档口不删，最后停用）；传菜方案最后改回原来的。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { DiningAdmin } from '../src/shared/dining';
import { loginToMain as login } from './portal';

const admin = async (page: Page) => (await (await page.request.get('/api/admin/dining')).json()) as DiningAdmin;
type Pass = NonNullable<DiningAdmin['pass']>;
/** 改回原来的传菜方案（带操作编号与现在的版本） */
async function restorePass(page: Page, original: Pass) {
  const r = await page.request.put('/api/admin/dining/pass', {
    data: { clientKey: randomUUID(), expectedVersion: (await admin(page)).pass!.version, mode: original.mode, passPrinters: original.passPrinters, areaPrinters: original.areaPrinters },
  });
  expect(r.ok()).toBe(true);
}

test.describe('餐厅第 2 批 · 总档口与传菜单', () => {
  test('建总档口、挂一个分档口，列表里分层；传菜单选「区域」列出各区域和「其他」，保存后生效', async ({ page }) => {
    await login(page, 'linlan');
    const before = await admin(page);
    const original = before.pass!;
    const tag = randomUUID().slice(0, 4);
    const top = `总${tag}`;
    const child = `分${tag}`;
    await page.goto('/admin/dining/settings');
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
      await restorePass(page, original);
      const now = await admin(page);
      for (const name of [child, top]) {
        const s = now.stations.find((x) => x.name === name);
        if (s) await page.request.put(`/api/admin/dining/stations/${s.id}`, { data: { name, sortOrder: s.sortOrder, active: false } });
      }
    }
  });

  test('档口属于哪一处（菜品 SKU 表第 2 批，SM1）：新建时照名字带出来，能改；列表里写着', async ({ page }) => {
    await login(page, 'linlan');
    const name = `果吧${randomUUID().slice(0, 4)}`;
    await page.goto('/admin/dining/settings');
    try {
      await page.getByTestId('dining-station-new').click();
      await page.getByTestId('dining-station-name').fill(name);
      await expect(page.getByTestId('dining-station-outlet')).toHaveValue('fruit');
      await page.getByTestId('dining-station-save').click();
      const row = page.getByTestId(`dining-station-${name}`);
      await expect(row).toBeVisible();
      const made = (await admin(page)).stations.find((s) => s.name === name)!;
      expect(made.outlet).toBe('fruit');
      await expect(page.getByTestId(`dining-station-outlet-${made.id}`)).toHaveText('果吧');
      await row.getByRole('button', { name: '编辑' }).click();
      await page.getByTestId('dining-station-outlet').selectOption('restaurant');
      await page.getByTestId('dining-station-save').click();
      await expect(page.getByTestId(`dining-station-outlet-${made.id}`)).toHaveText('餐厅');
      await expect.poll(async () => (await admin(page)).stations.find((s) => s.id === made.id)?.outlet).toBe('restaurant');
    } finally {
      const s = (await admin(page)).stations.find((x) => x.name === name);
      if (s) await page.request.put(`/api/admin/dining/stations/${s.id}`, { data: { name, sortOrder: s.sortOrder, active: false } });
    }
  });

  test('保存时服务器存上了、回复丢了：卡片里列出来，不能另存；按原内容重提按存好了算（Codex #288 第 1 轮）', async ({ page }) => {
    await login(page, 'linlan');
    const original = (await admin(page)).pass!;
    const [target, label] = original.mode === 'area' ? (['pass', '传菜口'] as const) : (['area', '区域'] as const);
    await page.goto('/admin/dining/settings');
    try {
      // 只这一次：请求照常交给服务器，回给页面的换成 500（事务可能已经提交）
      await page.route(
        '**/api/admin/dining/pass',
        async (route) => {
          await route.fetch();
          await route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '服务器出错' } } });
        },
        { times: 1 },
      );
      const card = page.getByTestId('dining-pass');
      await card.getByRole('radio', { name: label }).click();
      await page.getByTestId('dining-pass-save').click();
      await expect(page.getByTestId('dining-pass-pending')).toBeVisible();
      // 待重提的那一笔照内容写出要存的方案（不用本机存着的说明）
      await expect(page.getByTestId('dining-pass-pending-detail')).toContainText(`传菜方案改成「${label}」`);
      await expect(page.getByTestId('dining-pass-save')).toBeDisabled();
      expect((await admin(page)).pass).toMatchObject({ mode: target, version: original.version + 1 });
      await page.getByTestId('dining-pass-resend').click();
      await expect(page.getByTestId('dining-pass-pending')).toBeHidden();
      // 重提没有再存一次
      expect((await admin(page)).pass).toMatchObject({ mode: target, version: original.version + 1 });
    } finally {
      await restorePass(page, original);
    }
  });
});

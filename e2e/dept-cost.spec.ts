// 每月使用成本（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.2 节）：店主看全部、点进部门、点一样看是哪张单；手机宽度放得下；没权限的员工进不来。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { logoutByApi } from './session';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

test.describe('每月使用成本', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据，只在门店电脑尺寸执行一次');

  test('部门用掉的进合计，点进去看到这样东西和这张单；库管打不开', async ({ page }) => {
    await login(page, 'linlan');
    await page.waitForLoadState('networkidle');
    const get = async <T>(url: string) => (await (await page.request.get(url)).json()) as T;
    const post = async (url: string, data: unknown) => {
      const r = await page.request.post(url, { data });
      expect(r.ok(), `${url} ${await r.text()}`).toBe(true);
      return r.json();
    };
    const me = await get<{ calendarToday: string }>('/api/auth/me');
    const dept = (await get<{ departments: { id: number; name: string; warehouseId: number }[] }>('/api/erp/dept-stock/meta')).departments.find((d) => d.name === '男宾部')!;
    const code = `DC${Date.now() % 10_000_000}`;
    const m = await post('/api/inventory/materials', { code, name: `成本验收${code}`, inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: 1000, refPriceCents: 1234 });
    const doc = (body: object) => post('/api/inventory/docs', { clientKey: crypto.randomUUID(), docDate: me.calendarToday, approveNow: true, ...body });
    await doc({ docType: 'opening', lines: [{ materialId: m.id, qtyMilli: 10_000 }] });
    await doc({ docType: 'issue', departmentId: dept.id, handler: '男宾部', lines: [{ materialId: m.id, qtyMilli: 5_000 }] });
    const used = await doc({ docType: 'direct_use', warehouseId: dept.warehouseId, purpose: '客用消耗', note: '验收', lines: [{ materialId: m.id, qtyMilli: 2_000 }] });

    await page.goto('/erp/dept-cost');
    await expect(page.getByTestId('dept-cost-total')).toBeVisible();
    await page.getByTestId(`dept-cost-row-${dept.id}`).click();
    const row = page.getByTestId(`dept-cost-material-${m.id}`);
    await expect(row).toContainText('24.68');
    await row.getByRole('button').click();
    await expect(row.getByTestId('dept-cost-docs')).toContainText(used.doc.docNo);

    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await page.getByRole('button', { name: '所有部门' }).click();
    await expect(page.getByTestId('dept-cost-cards')).toContainText('男宾部');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    // 库管（物资经办）看不到部门成本：导航没有、直接打开送回 ERP 首页、接口拒绝
    await logoutByApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page, 'lixiao');
    await page.waitForLoadState('networkidle');
    expect((await page.request.get('/api/erp/dept-cost')).status()).toBe(403);
    await page.goto('/erp/dept-cost');
    await expect(page).toHaveURL(/\/erp$/);
    await expect(page.getByTestId('erp-nav-deptCost')).toHaveCount(0);
  });
});

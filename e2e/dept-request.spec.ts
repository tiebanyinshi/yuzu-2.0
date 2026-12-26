// 一键申购、最低数量、库管直接下单（店主 2026-12-25，docs/DEPT_ASSETS.md 第 7.2 节）：
//   · 搜到、勾上、数量按整箱算好，提交不用审批；照上次再来一单带回同样的东西和地点；
//   · 设最低数量，默认只提醒，页面上看得到；
//   · 没货的常规物资，库管在「物料发配记录」点「下单」就开出采购单。

import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const tag = randomUUID().slice(0, 6);
const q = (n: number) => n * 1000;

async function json<T = any>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const r = await page.request[method](url, data === undefined ? undefined : { data });
  expect(r.ok(), `${method} ${url} ${await r.text()}`).toBe(true);
  return (await r.json()) as T;
}

test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据，只在门店电脑尺寸执行一次');

test('勾上就能申购，照上次再来一单，设最低数量，库管一下买齐', async ({ page }) => {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });

  const before = await json<{ stockHoldEnabled: boolean; approvalFreeDays: number }>(page, 'get', '/api/inventory/purchase-rules');
  await json(page, 'put', '/api/inventory/purchase-rules', { stockHoldEnabled: true, approvalFreeDays: 30 });
  const name = `申购洗手液${tag}`;
  const suppliers = await json<{ id: number; code: string }[]>(page, 'post', '/api/inventory/suppliers', { code: `DQ${tag}`, name: `申购供应商${tag}` });
  const supplierId = suppliers.find((s) => s.code === `DQ${tag}`)!.id;
  const m = await json<{ id: number }>(page, 'post', '/api/inventory/materials', {
    code: `DQ${tag}`,
    name,
    inventoryUnit: '瓶',
    purchaseUnit: '箱',
    purchaseFactorMilli: q(12),
    refPriceCents: 1200,
    defaultSupplierId: supplierId,
  });
  const dept = (await json<{ id: number; name: string }[]>(page, 'get', '/api/inventory/departments'))[0]!;

  await page.goto(`/erp/dept-request?dept=${dept.id}`);
  const pick = async () => {
    await page.getByTestId('dept-request-search').fill(name);
    await page.getByTestId(`dr-item-${m.id}`).getByRole('checkbox').check();
  };
  await pick();
  await expect(page.getByTestId(`dr-qty-${m.id}`)).toHaveValue('1');
  await page.getByRole('button', { name: `${name}加一` }).click();
  await expect(page.getByTestId(`dr-qty-${m.id}`)).toHaveValue('2');
  await page.getByTestId('dr-address').fill('一楼库房');
  await expect(page.getByTestId('route-auto')).toBeVisible();

  // 设最低数量：默认只提醒
  await page.getByTestId(`dr-minimum-${m.id}`).click();
  await page.getByTestId('minimum-low').fill('6');
  await page.getByTestId('minimum-fill').fill('24');
  await expect(page.getByRole('radio', { name: '只提醒' })).toBeChecked();
  await page.getByTestId('minimum-save').click();
  await expect(page.getByTestId(`dr-minimum-${m.id}`)).toHaveText('低于 6 补');
  // 设完最低数量，勾好的还在
  await expect(page.getByTestId(`dr-qty-${m.id}`)).toHaveValue('2');

  await page.getByTestId('dept-request-submit').click();
  await expect(page).toHaveURL(/\/erp\/requests\?request=\d+/);
  await expect(page.getByTestId('request-route-auto')).toContainText('不用审批');
  await expect(page.getByTestId('request-delivery')).toContainText('送到一楼库房');

  // 照上次再来一单：同样的东西、数量、地点；已经在路上的标出来
  await page.goto(`/erp/dept-request?dept=${dept.id}`);
  await page.getByTestId('dept-request-recent').getByRole('button').first().click();
  await expect(page.getByTestId(`dr-qty-${m.id}`)).toHaveValue('2');
  await expect(page.getByTestId(`dr-item-${m.id}`)).toContainText('在路上 24 瓶');
  await expect(page.getByTestId('dr-address')).toHaveValue('一楼库房');

  // 部门资产页上的「申购」进到这里
  await page.goto(`/erp/dept-assets?dept=${dept.id}`);
  await page.getByTestId('dept-request').click();
  await expect(page).toHaveURL(new RegExp(`/erp/dept-request\\?dept=${dept.id}$`));
  // 从某一样进来的已经勾好
  await page.goto(`/erp/dept-request?dept=${dept.id}&item=${m.id}`);
  await expect(page.getByTestId(`dr-item-${m.id}`).getByRole('checkbox')).toBeChecked();

  // 库管：没货要买的，一下开出采购单
  await page.goto('/inventory/dispatch');
  const row = page.getByTestId(`to-buy-${supplierId}`);
  await expect(row).toContainText(`${name} 2 箱`);
  await page.getByTestId(`to-buy-send-${supplierId}`).click();
  await expect(row).toHaveCount(0);
  const pos = await json<{ items?: { supplierName: string }[] }>(page, 'get', `/api/purchase-orders?q=${encodeURIComponent(`申购供应商${tag}`)}`);
  expect(JSON.stringify(pos)).toContain(`申购供应商${tag}`);
  await json(page, 'put', '/api/inventory/purchase-rules', { stockHoldEnabled: before.stockHoldEnabled, approvalFreeDays: before.approvalFreeDays });
});

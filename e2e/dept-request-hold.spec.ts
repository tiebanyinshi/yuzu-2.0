// 部门申购：先提交先留货、常规物资不用审批（店主 2026-12-25，docs/DEPT_ASSETS.md 第 7 节）：
//   · 提需求页写清不用审批，提交就通过、货留好；超过的列出来、要写原因，等店主批；
//   · 库管在「物料发配记录」最上面点「发货」；给别的部门开领料单会用掉留好的货时拦下，写原因放行。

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

async function loginOwner(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据，只在门店电脑尺寸执行一次');

test('不用审批的提交就留好货，库管点一下发货；会用掉别人留的货时拦下', async ({ page }) => {
  await loginOwner(page);
  await json(page, 'put', '/api/inventory/purchase-rules', { stockHoldEnabled: true, approvalFreeDays: 30 });
  const today = (await json<{ calendarToday: string }>(page, 'get', '/api/auth/me')).calendarToday;
  const name = `留货纸巾${tag}`;
  const m = await json<{ id: number }>(page, 'post', '/api/inventory/materials', { code: `HD${tag}`, name, inventoryUnit: '包', purchaseUnit: '箱', purchaseFactorMilli: q(10) });
  await json(page, 'post', '/api/inventory/docs', { clientKey: randomUUID(), docType: 'opening', docDate: today, action: 'submit', approveNow: true, lines: [{ materialId: m.id, qtyMilli: q(20) }] });
  const depts = await json<{ id: number; name: string }[]>(page, 'get', '/api/inventory/departments');
  const [a, b] = [depts[0]!, depts[1]!];
  const made = await json<{ request: { id: number; docNo: string; status: string } }>(page, 'post', '/api/erp/requests', {
    clientKey: randomUUID(),
    departmentId: a.id,
    lines: [{ materialId: m.id, name, purpose: '客用消耗', qtyMilli: q(15), unit: '包' }],
  });
  expect(made.request.status).toBe('approved');

  await page.goto(`/erp/requests?request=${made.request.id}`);
  await expect(page.getByTestId('request-route-auto')).toContainText('不用审批');
  await expect(page.getByTestId('line-hold-1')).toContainText('总仓已留好 15 包');

  // 给别的部门开领料单：剩 5 包，要 8 包就会用掉留好的 3 包
  const issue = (extra: object = {}) =>
    page.request.post('/api/inventory/docs', {
      data: { clientKey: randomUUID(), docType: 'issue', docDate: today, departmentId: b.id, handler: '测试', action: 'submit', lines: [{ materialId: m.id, qtyMilli: q(8) }], ...extra },
    });
  const blocked = await issue();
  expect(blocked.status()).toBe(409);
  expect((await blocked.json()).error.message).toContain(a.name);

  await page.goto('/inventory/dispatch');
  const row = page.getByTestId(`ship-${made.request.id}`);
  await expect(row).toContainText(`${name} 15 包`);
  await row.getByTestId(`ship-send-${made.request.id}`).click();
  await expect(page.getByText(`已发给${a.name}`)).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect.poll(async () => (await json<{ lines: { hold: unknown }[] }>(page, 'get', `/api/erp/requests/${made.request.id}`)).lines[0]!.hold).toBeNull();
});

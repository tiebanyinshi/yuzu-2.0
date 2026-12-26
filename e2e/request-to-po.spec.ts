// 8.3.8 浏览器验收：需求单的「转采购单」入口与「待转采购单」筛选（店主 2026-12-02）。
//   · 「需求单 / 待核库 / 待转采购单」点「待转采购单」切到待转的行；
//   · 状态筛选选「待转采购单」只列已通过、还有待转的行的需求单；列表行与详情上的「转采购单」带这张单待转的行去新建采购单；
//   · 转成采购单后：状态「已转采购单」、写着采购单号、没有「转采购单」按钮、不在筛选里。
// 数据自己备（接口提单、核库都转采购、通过、转采购单），可以重复跑；依赖演示数据的物料与供应商。账号：店主 linlan。只在门店电脑尺寸执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

type Req = { id: number; docNo: string; stockCheck: string; lines: { id: number }[] };

/** 提一张已有物料的需求单，核库都转采购，通过 */
async function approvedRequest(page: Page): Promise<{ req: Req; material: { id: number } }> {
  // 这条看的是审核通过以后转采购单：不用审批、先留货（2026-12-25）先关掉，照旧审批、有货也转采购
  expect((await page.request.put('/api/inventory/purchase-rules', { data: { approvalFreeDays: 0, stockHoldEnabled: false } })).ok()).toBe(true);
  const meta = (await (await page.request.get('/api/erp/requests/meta')).json()) as {
    materials: { id: number; name: string; purchaseUnit: string }[];
    departments: { id: number }[];
    purposes: string[];
  };
  const material = meta.materials[0]!;
  const created = await page.request.post('/api/erp/requests', {
    data: {
      clientKey: randomUUID(),
      departmentId: meta.departments[0]!.id,
      lines: [{ materialId: material.id, name: material.name, purpose: meta.purposes[0], qtyMilli: 2000, unit: material.purchaseUnit }],
    },
  });
  expect(created.status()).toBe(201);
  const req = ((await created.json()) as { request: Req }).request;
  if (req.stockCheck === 'pending') {
    const sc = await page.request.post(`/api/erp/requests/${req.id}/stock-check`, {
      data: { clientKey: randomUUID(), lines: req.lines.map((l) => ({ lineId: l.id, decision: 'purchase' })) },
    });
    expect(sc.status()).toBe(200);
  }
  expect((await page.request.post(`/api/erp/requests/${req.id}/approve`, { data: {} })).status()).toBe(200);
  return { req, material };
}

test.describe('8.3.8 需求单转采购单', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('待转采购单的筛选与视图；列表行、详情的「转采购单」；转完后「已转采购单」、采购单号、不能再转', async ({ page }) => {
    await login(page);
    const { req, material } = await approvedRequest(page);

    // 视图「待转采购单」：点了切到待转的行
    await page.goto('/erp/requests');
    await page.getByRole('radio', { name: '待转采购单' }).click();
    await expect(page).toHaveURL(/view=open/);
    await expect(page.getByTestId(`open-line-${req.lines[0]!.id}`)).toBeVisible();
    await page.getByRole('radio', { name: '需求单' }).click();

    // 状态筛选「待转采购单」：这张单在里面，状态是「已通过」，行内有「转采购单」
    await page.getByTestId('requests-status').selectOption('to_po');
    await expect(page.getByTestId(`request-row-${req.id}`)).toBeVisible();
    await expect(page.getByTestId(`request-status-${req.id}`)).toHaveText('已通过');
    for (const r of (await (await page.request.get('/api/erp/requests?convert=open')).json()).requests as { status: string; openLineIds: number[] }[]) {
      expect(r.status).toBe('approved');
      expect(r.openLineIds.length).toBeGreaterThan(0);
    }
    await page.getByTestId(`request-row-to-po-${req.id}`).click();
    await expect(page).toHaveURL(new RegExp(`/purchasing/new\\?requestLines=${req.lines[0]!.id}$`));
    // 物料与数量带进采购单的明细
    await expect(page.getByTestId('po-from-requests')).toContainText('来自需求单共 1 行');
    await expect(page.getByTestId('po-line-requests')).toHaveCount(1);

    // 详情面板里也有「转采购单」，带同样的行
    await page.goto(`/erp/requests?request=${req.id}`);
    await expect(page.getByTestId('request-to-po')).toHaveAttribute('href', `/purchasing/new?requestLines=${req.lines[0]!.id}`);

    // 转成采购单（接口建，采购单页面的用例在 e2e/requests.spec.ts）
    const suppliers = (await (await page.request.get('/api/inventory/suppliers')).json()) as { id: number }[];
    const po = await page.request.post('/api/purchase-orders', {
      data: {
        clientKey: randomUUID(),
        supplierId: suppliers[0]!.id,
        orderDate: new Date().toISOString().slice(0, 10),
        lines: [{ materialId: material.id, purchaseQtyMilli: 2000, priceCents: 100, requestLineIds: [req.lines[0]!.id] }],
      },
    });
    expect(po.status(), await po.text()).toBe(201);
    const poNo = ((await po.json()) as { po: { docNo: string } }).po.docNo;

    await page.reload();
    await expect(page.getByTestId('request-sheet-status')).toHaveText('已转采购单');
    await expect(page.getByTestId('request-po-numbers')).toContainText(poNo);
    await expect(page.getByTestId('request-to-po')).toHaveCount(0);
    await page.getByRole('button', { name: '关闭' }).click();
    // 不在「待转采购单」筛选里了
    await page.getByTestId('requests-status').selectOption('to_po');
    await expect(page.getByTestId(`request-row-${req.id}`)).toHaveCount(0);
    // 再转一次被拒
    const dup = await page.request.post('/api/purchase-orders', {
      data: {
        clientKey: randomUUID(),
        supplierId: suppliers[0]!.id,
        orderDate: new Date().toISOString().slice(0, 10),
        lines: [{ materialId: material.id, purchaseQtyMilli: 2000, priceCents: 100, requestLineIds: [req.lines[0]!.id] }],
      },
    });
    expect(((await dup.json()) as { error: { code: string } }).error.code).toBe('REQUEST_LINE_ORDERED');
  });
});

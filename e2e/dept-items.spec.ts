// 部门自己的东西（店主 2026-12-23，docs/DEPT_ITEMS.md）浏览器验收：部门档案看成员；虚拟资产登记、续费、停用；
// 部门从领料单上申请退库 → 库管点数收下 → 两边结存变化；已通过的需求单终止不要的几行。
// 依赖 seed-demo 与 seed-inventory-demo（仅独立演示库）。账号：店主 linlan / 物资经办 lixiao，密码 yuzu2026。会改演示数据，断言都用相对变化。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { logoutByApi as logout } from './session';

async function login(page: Page, username: string, landing: RegExp | string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('heading', { name: landing })).toBeVisible({ timeout: 30_000 });
}
const getJson = async <T>(page: Page, url: string) => (await (await page.request.get(url)).json()) as T;
const day = (from: string, n: number) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.describe('部门自己的东西', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('看部门成员；登记虚拟资产、续费、停用', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const bar = (await getJson<{ id: number; name: string }[]>(page, '/api/inventory/departments')).find((d) => d.name === '餐饮部')!;
    await page.goto('/erp/info/departments');
    await page.getByTestId(`department-members-toggle-${bar.id}`).click();
    await expect(page.getByTestId(`department-members-${bar.id}`)).toBeVisible();

    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const name = `E2E 点单会员 ${Date.now()}`;
    await page.goto(`/erp/dept-stock?dept=${bar.id}&view=virtual`);
    await page.getByTestId('virtual-add').click();
    const save = page.getByTestId('virtual-save');
    await expect(save).toBeDisabled();
    await page.getByTestId('virtual-name').fill(name);
    await page.getByTestId('virtual-cost').fill('198');
    await page.getByTestId('virtual-expires').fill(day(me.calendarToday, 5));
    await save.click();
    const row = page.getByTestId('virtual-assets').getByRole('button').filter({ hasText: name });
    await expect(row).toContainText('还有 5 天到期');
    await row.click();
    await expect(page.getByTestId('virtual-status')).toHaveText('在用');
    await page.getByTestId('virtual-renew').click();
    await page.getByTestId('virtual-renew-date').fill(day(me.calendarToday, 370));
    await page.getByTestId('virtual-renew-save').click();
    await expect(page.getByTestId('virtual-detail')).toContainText(`→ ${day(me.calendarToday, 370)}`);
    await page.getByTestId('virtual-stop').click();
    await page.getByTestId('virtual-reason-reason').fill('E2E 不用了');
    await page.getByTestId('virtual-reason-confirm').click();
    await expect(page.getByTestId('virtual-status')).toHaveText('已停用');
  });

  test('从领料单申请退库 → 库管少收一个、写明原因 → 部门减、总仓加', async ({ page }) => {
    await login(page, 'lixiao', '库存');
    const slipper = (await getJson<{ id: number; code: string }[]>(page, '/api/inventory/materials')).find((m) => m.code === 'M001')!;
    const bar = (await getJson<{ id: number; name: string }[]>(page, '/api/inventory/departments')).find((d) => d.name === '餐饮部')!;
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const res = await page.request.post('/api/inventory/docs', {
      data: { clientKey: crypto.randomUUID(), docType: 'issue', docDate: me.calendarToday, departmentId: bar.id, handler: 'E2E 水吧', lines: [{ materialId: slipper.id, qtyMilli: 5000 }] },
    });
    expect(res.status()).toBe(201);
    const issued = (await res.json()).doc as { id: number };
    const central = async () => (await getJson<{ code: string; stockMilli: number }[]>(page, '/api/inventory/materials')).find((m) => m.code === 'M001')!.stockMilli;
    const before = await central();
    await logout(page);

    await login(page, 'linlan', '会员工作台');
    const dept = async () => (await getJson<{ code: string; stockMilli: number }[]>(page, `/api/erp/dept-stock/${bar.id}/stock`)).find((r) => r.code === 'M001')!.stockMilli;
    const deptBefore = await dept();
    await page.goto(`/erp/dept-stock?dept=${bar.id}&view=docs&doc=${issued.id}`);
    await page.getByTestId('dept-doc-return').click();
    await page.getByTestId('return-pick-M001').check();
    await page.getByTestId('return-qty-M001').fill('3');
    await page.getByTestId('return-reason').fill('E2E 领多了');
    await page.getByTestId('return-submit').click();
    await expect(page.getByText('已申请退库，把东西交给库管')).toBeVisible();
    // 申请时库存不动
    expect(await dept()).toBe(deptBefore);
    await logout(page);

    await login(page, 'lixiao', '库存');
    await page.getByTestId('todo-dept-returns').click();
    await page.getByTestId('return-list').getByRole('button').filter({ hasText: 'E2E 领多了' }).first().click();
    await page.getByTestId('return-got-M001').fill('2');
    const receive = page.getByTestId('return-receive-submit');
    await expect(receive).toBeDisabled();
    await page.getByTestId('return-note').fill('少一双');
    await receive.click();
    await expect(page.getByTestId('return-status')).toHaveText('库管已收');
    await expect(page.getByTestId('return-detail')).toContainText('实收 2');
    expect(await central()).toBe(before + 2000);
    await logout(page);
    await login(page, 'linlan', '会员工作台');
    expect(await dept()).toBe(deptBefore - 2000);
  });

  test('已通过的需求单终止两样：没下单的直接终止，已下单的采购问过供应商再确认、采购单跟着关闭', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const slipper = (await getJson<{ id: number; code: string; name: string; purchaseUnit: string }[]>(page, '/api/inventory/materials')).find((m) => m.code === 'M001')!;
    const bar = (await getJson<{ id: number; name: string }[]>(page, '/api/inventory/departments')).find((d) => d.name === '餐饮部')!;
    const supplier = (await getJson<{ id: number; active: boolean }[]>(page, '/api/inventory/suppliers')).find((s) => s.active)!;
    const post = async <T>(url: string, data: Record<string, unknown>) => {
      const r = await page.request.post(url, { data: { clientKey: crypto.randomUUID(), ...data } });
      expect(r.ok(), `${url} ${r.status()} ${await r.text()}`).toBe(true);
      return (await r.json()) as T;
    };
    // 这里要没下单的行留在待采购里、由采购审核：免审批与留货（docs/DEPT_ASSETS.md 第 7 节）先关掉
    expect((await page.request.put('/api/inventory/purchase-rules', { data: { approvalFreeDays: 0, stockHoldEnabled: false } })).ok()).toBe(true);
    const line = { materialId: slipper.id, purpose: '客用消耗', unit: slipper.purchaseUnit };
    const { request } = await post<{ request: { id: number; stockCheck: string; lines: { id: number }[] } }>('/api/erp/requests', {
      departmentId: bar.id,
      lines: [
        { ...line, name: 'E2E 终止一', qtyMilli: 1000 },
        { ...line, name: 'E2E 终止二', qtyMilli: 2000 },
      ],
    });
    if (request.stockCheck === 'pending') await post(`/api/erp/requests/${request.id}/stock-check`, { lines: request.lines.map((l) => ({ lineId: l.id, decision: 'purchase' })) });
    await post(`/api/erp/requests/${request.id}/approve`, {});
    const { po } = await post<{ po: { id: number; status: string } }>('/api/purchase-orders', {
      supplierId: supplier.id,
      orderDate: me.calendarToday,
      lines: [{ materialId: slipper.id, purchaseQtyMilli: 1000, priceCents: 100, requestLineIds: [request.lines[0]!.id] }],
    });
    expect(po.status).toBe('approved');

    await page.goto(`/erp/requests?request=${request.id}`);
    await page.getByTestId('stop-add').click();
    await expect(page.getByTestId('stop-submit')).toBeDisabled();
    for (const name of ['E2E 终止一', 'E2E 终止二']) await page.getByTestId('stop-choices').getByText(name).click();
    await page.getByRole('button', { name: '不需要了' }).click();
    await page.getByTestId('stop-submit').click();
    await expect(page.getByTestId('stop-line-2')).toContainText('已终止');
    await expect(page.getByTestId('stop-line-1')).toContainText('待确认终止');
    await page.getByTestId('stop-approve-1').click();
    const agree = page.getByTestId('stop-approve-submit');
    await expect(agree).toBeDisabled();
    await page.getByText('已经问过供应商，没到的不再送来').click();
    await agree.click();
    await expect(page.getByTestId('stop-line-1')).toContainText('已终止');
    await expect(page.getByTestId('request-sheet-status')).toHaveText('已终止');
    expect(await getJson<{ status: string; closeKind: string }>(page, `/api/purchase-orders/${po.id}`)).toMatchObject({ status: 'closed', closeKind: 'demand_cancelled' });
  });
});

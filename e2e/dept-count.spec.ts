// 部门按位置盘点（docs/DEPT_ASSETS.md 第 5 节）浏览器验收：设备、软件账号和存货一起盘 → 按大类的结果 → 找不到的设备查到了；回复丢了自动查回、只存一次。
// 依赖 seed-demo 与 seed-inventory-demo（仅独立演示库）。账号：店主 linlan，密码 yuzu2026。只存货那一段在 warehouses.spec.ts。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('heading', { name: '会员工作台' })).toBeVisible({ timeout: 30_000 });
}
const getJson = async <T>(page: Page, url: string) => (await (await page.request.get(url)).json()) as T;
async function post<T>(page: Page, url: string, data: Record<string, unknown>) {
  const r = await page.request.post(url, { data: { clientKey: crypto.randomUUID(), ...data } });
  expect(r.ok(), await r.text()).toBe(true);
  return (await r.json()) as T;
}

test.describe('部门盘点', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('设备和软件账号一起盘；存一处时断网，自动查回、只存一次；找不到的设备查到了', async ({ page }) => {
    await login(page);
    const dept = (await getJson<{ id: number; name: string }[]>(page, '/api/inventory/departments')).find((d) => d.name === '男宾部')!;
    const me = await getJson<{ calendarToday: string; staff: { id: number } }>(page, '/api/auth/me');
    const tag = Date.now();
    const { card } = await post<{ card: { id: number; assetNo: string } }>(page, '/api/erp/assets', {
      name: `E2E 加湿器 ${tag}`,
      category: 'fixed',
      departmentId: dept.id,
      originalCents: 30_000,
      acquiredOn: me.calendarToday,
    });
    const { card: broken } = await post<{ card: { id: number; assetNo: string } }>(page, '/api/erp/assets', {
      name: `E2E 吹风机 ${tag}`,
      category: 'fixed',
      departmentId: dept.id,
      originalCents: 10_000,
      acquiredOn: me.calendarToday,
    });
    await post(page, '/api/erp/virtual-assets', {
      departmentId: dept.id,
      name: `E2E 排班软件 ${tag}`,
      kind: 'software',
      platform: '',
      account: '',
      keeperId: me.staff.id,
      costCents: 100,
      boughtOn: me.calendarToday,
      expiresOn: null,
      remindDays: 15,
      note: '',
    });
    const { open } = await getJson<{ open: { id: number } | null }>(page, `/api/erp/dept-count/departments/${dept.id}`);
    if (open) await post(page, `/api/erp/dept-count/${open.id}/cancel`, { reason: 'E2E 重新开始' });

    await page.goto(`/erp/dept-count?dept=${dept.id}`);
    const both = page.getByRole('checkbox', { name: /一起盘设备和软件账号/ });
    if (!(await both.isChecked())) await page.getByText(/一起盘设备和软件账号/).click();
    await page.getByTestId('count-start').click();
    await page.getByTestId('count-next').click();
    const row = page.getByTestId(`count-asset-${card.assetNo}`);
    await row.getByRole('button', { name: '找不到' }).click();
    await row.getByLabel(/的说明/).fill('柜子里没有');
    await page.getByTestId(`count-asset-${broken.assetNo}`).getByRole('button', { name: '坏了' }).click();

    // 请求到了服务端、回复丢了：记在「结果待确认」，页面自己查回，不用重填
    let cut = true;
    await page.route('**/spots/*/save', async (route) => {
      if (!cut) return route.continue();
      cut = false;
      await route.fetch();
      await route.abort('connectionreset');
    });
    await page.getByTestId('count-done').click();
    await expect(page.getByText('已查回：部门盘点已登记').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('count-route')).toBeVisible();
    await page.getByTestId('count-next').click();
    await page.getByTestId('count-assets').getByRole('button', { name: '不用了' }).last().click();
    await page.getByTestId('count-done').click();

    await expect(page.getByTestId('count-groups')).toContainText('虚拟资产');
    await expect(page.getByTestId(`count-asset-diff-${card.assetNo}`)).toContainText('找不到');
    await page.getByTestId('count-submit').click();
    await expect(page.getByTestId('count-record')).toContainText('库管在查');
    // 坏了的直达报损：打开的就是这一件
    await page.getByTestId(`count-asset-scrap-${broken.assetNo}`).click();
    await expect(page.getByRole('dialog')).toContainText(`E2E 吹风机 ${tag}`);

    await page.goto('/erp/dept-count/missing');
    await page.getByTestId(`count-missing-${card.assetNo}`).getByRole('button', { name: '找到了' }).click();
    await page.getByTestId('count-resolve-reason').fill('二楼库房');
    await page.getByTestId('count-resolve-confirm').click();
    await expect(page.getByTestId(`count-missing-${card.assetNo}`)).toHaveCount(0);
    await page.goto(`/erp/assets?asset=${card.id}`);
    await expect(page.getByRole('dialog')).toContainText('二楼库房');
    await page.goto('/erp/dept-count/overview');
    await expect(page.getByTestId(`count-overview-${dept.id}`)).toContainText('看上次结果');
  });
});

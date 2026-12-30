import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function inventory(page: Page, user: 'lixiao' | 'zhouyi') {
  await page.goto('/login');
  await page.fill('#username', user);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.goto('/inventory');
  await expect(page.getByRole('list', { name: '物料库存' })).toBeVisible();
}

test('库管查收货草稿、清空筛选或直接开收货单，今日收发只跳到门店当日', async ({ page }) => {
  await inventory(page, 'lixiao');
  const today = await page.request.get('/api/auth/me');
  expect(today.ok()).toBeTruthy();
  const { calendarToday } = await today.json();
  const lowCard = page.getByRole('button', { name: /低库存提醒/ });
  await expect(lowCard).toHaveAttribute('aria-pressed', 'false');
  await lowCard.click();
  await expect(lowCard).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('stock-filter-low')).toHaveAttribute('aria-pressed', 'true');
  await lowCard.click();
  await expect(lowCard).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('stock-filter-all')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /今日收发/ }).click();
  await expect(page.getByLabel('开始日期')).toHaveValue(calendarToday);
  await expect(page.getByLabel('结束日期')).toHaveValue(calendarToday);
  await page.getByRole('navigation', { name: '库存页签' }).getByRole('link', { name: '库存', exact: true }).click();
  const request = page.waitForRequest((r) => {
    const url = new URL(r.url());
    return url.pathname === '/api/inventory/docs' && url.searchParams.get('type') === 'receipt' && url.searchParams.get('urgent') === '0' && url.searchParams.get('status') === 'draft';
  });
  await page.getByRole('link', { name: '收货草稿' }).click();
  await request;
  await expect(page.getByLabel('单据类型', { exact: true })).toHaveValue('receipt');
  await expect(page.getByLabel('状态', { exact: true })).toHaveValue('draft');
  await expect(page.getByRole('button', { name: '移除急采筛选' })).toContainText('不含急采');
  await page.getByLabel('搜索单据').fill('仓库回归');
  await page.getByRole('button', { name: '清空筛选' }).click();
  await expect(page).toHaveURL(/\/inventory\/docs$/);
  await expect(page.getByLabel('搜索单据')).toHaveValue('');
  await expect(page.getByLabel('状态', { exact: true })).toHaveValue('');
  await page.getByRole('link', { name: '收货入库', exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/new\/receipt$/);
  await expect(page.getByRole('heading', { name: /收货入库/ }).first()).toBeVisible();
});

test('采购经办能看库存和历史，没有库管开单入口，旧 SKU 地址保留参数', async ({ page }) => {
  await inventory(page, 'zhouyi');
  await expect(page.getByRole('link', { name: '收货草稿' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '收货入库', exact: true })).toHaveCount(0);
  await page.getByRole('navigation', { name: '库存页签' }).getByRole('link', { name: '单据', exact: true }).click();
  await expect(page.getByLabel('单据类型', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '收货入库', exact: true })).toHaveCount(0);
  await page.goto('/erp/info/materials?barcode=001234&return=%2Finventory');
  await expect(page).toHaveURL(/\/erp\/info\?barcode=001234&return=%2Finventory$/);
  await expect(page.getByLabel('搜索物品资料')).toBeVisible();
  await page.goto('/erp/info/skus?material=42');
  await expect(page).toHaveURL(/\/erp\/info\?view=quotes&material=42$/);
});

test('库存工作台在窄屏仍能查看物料、清空搜索和进入收货', async ({ page }, testInfo) => {
  await inventory(page, 'lixiao');
  const list = page.getByRole('list', { name: '物料库存' });
  const search = page.getByLabel('搜索物料', { exact: true });
  for (const [width, height] of [
    [1920, 1080],
    [1355, 903],
    [1280, 720],
    [360, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), { message: String(width) }).toBeLessThanOrEqual(width);
    await expect(page.getByRole('link', { name: '收货入库', exact: true })).toBeInViewport();
    await expect(search).toBeInViewport();
    if (width === 1280 || width === 360) await page.screenshot({ path: testInfo.outputPath(`inventory-${width}.png`) });
    await expect(list).toBeInViewport();
  }
  await page.getByRole('button', { name: '更多操作' }).click();
  await expect(page.getByRole('link', { name: '盘点', exact: true })).toHaveAttribute('href', '/inventory/new/count');
  await page.getByRole('button', { name: '收起操作' }).click();
  await search.fill('未匹配的物料编码987654321');
  await page.getByRole('button', { name: '清空筛选' }).click();
  await expect(search).toHaveValue('');
  await expect(list).toBeVisible();
  await page.getByRole('link', { name: '收货入库', exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/new\/receipt$/);
});

test('从 SKU 库存卡按物料编号进入收货，保留选中的物料', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await inventory(page, 'lixiao');
  await page.getByLabel('搜索物料', { exact: true }).fill('M001');
  await page.getByRole('list', { name: '物料库存' }).getByRole('button').filter({ hasText: 'M001' }).click();
  const detail = page.getByRole('dialog', { name: '物料库存详情' });
  await expect(detail).toContainText('M001');
  const material = new URL(page.url()).searchParams.get('m');
  expect(material).toMatch(/^\d+$/);
  await detail.getByRole('link', { name: '收货入库', exact: true }).click();
  await expect(page).toHaveURL(new URL('/inventory/new/receipt?m=' + material, page.url()).href);
  await expect(page.getByText('M001', { exact: true }).first()).toBeVisible();
});

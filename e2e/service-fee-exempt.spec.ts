// 不收服务费的项目（2026-12-18，PENDING_DECISIONS FJ56）的浏览器验收：后台「手牌 → 前台规则」服务费卡片里
// 点「添加项目」，搜一道菜（餐厅的开瓶费）勾上加入，列表里写「菜品 · 餐厅 · 酒水」，再点「移出」拿掉。
// 依赖演示数据（店主 linlan，密码 yuzu2026）；用到的档口与菜名字带「E2E 服务费」，用完把勾选改回去。
// 会改规则，只在门店电脑尺寸跑一次；弹窗与列表在 1280×720、小米平板、平板横竖屏、360 宽都放得下、字不叠、按钮在屏幕里。服务端的规则见 tests/service-fee-exempt.test.ts。
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { ensureDish } from './dish-fixture';
import { expectFits, expectNoTextOverlap } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const STATION = 'E2E 服务费档口';
const DISH = 'E2E 服务费开瓶费';
/** 门店电脑以外要看的几个大小（docs/DEVICES.md；1024×768、820×1180 是平板两组的大小），最后回到 1440×900 接着点 */
const SIZES = [
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 1024, height: 768 },
  { width: 820, height: 1180 },
  { width: 360, height: 800 },
  { width: 1440, height: 900 },
] as const;

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function send<T>(req: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = method === 'get' ? await req.get(url) : await req[method](url, { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 档口在用、这道菜在餐厅 · 酒水，先照收服务费 */
async function prepare(req: APIRequestContext): Promise<number> {
  type Admin = { stations: { id: number; name: string; sortOrder: number; active: boolean }[] };
  let admin = await send<Admin>(req, 'get', '/api/admin/dining');
  const old = admin.stations.find((s) => s.name === STATION);
  if (!old) admin = await send<Admin>(req, 'post', '/api/admin/dining/stations', { name: STATION });
  else if (!old.active) admin = await send<Admin>(req, 'put', `/api/admin/dining/stations/${old.id}`, { name: STATION, sortOrder: old.sortOrder, active: true });
  const stationId = admin.stations.find((s) => s.name === STATION)!.id;
  const id = await ensureDish(req, { name: DISH, category: 'E2E 服务费', price: 50000, slot: 'restaurant:酒水', stationId });
  await send(req, 'put', '/api/admin/service-fee-exempt', { itemIds: [id], noServiceFee: false });
  return id;
}

test.describe('不收服务费的项目（FJ56）', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改规则，只在门店电脑尺寸执行一次');
  });

  test('服务费卡片里把一道菜加进不收服务费、再移出', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const id = await prepare(page.request);
    try {
      await page.goto('/admin/tags/rules');
      const panel = page.getByTestId('fee-exempt');
      await expect(panel).toContainText('不收服务费的项目');
      await expect(panel.getByTestId('fee-exempt-row').filter({ hasText: DISH })).toHaveCount(0);

      await panel.getByTestId('fee-exempt-add').click();
      const dialog = page.getByRole('dialog', { name: '添加不收服务费的项目' });
      await expect(dialog).toBeVisible();
      // 没勾的时候按钮灰着，旁边写为什么
      await expect(dialog.getByTestId('fee-exempt-confirm')).toBeDisabled();
      await expect(dialog).toContainText('先勾要加入的项目');
      await dialog.getByTestId('fee-exempt-search').fill('服务费开瓶');
      const option = dialog.getByTestId('fee-exempt-options').getByText(DISH, { exact: true });
      await expect(option).toBeVisible();
      await expect(dialog.getByTestId('fee-exempt-options')).toContainText('菜品 · 餐厅 · 酒水');
      await option.click();
      // 搜索清空、列表最长的时候量：各个大小下搜索框和「加入」都在屏幕里，长的是中间自己滚的那一段
      await dialog.getByTestId('fee-exempt-search').fill('');
      expect(await dialog.getByTestId('fee-exempt-options').locator('li').count(), '列表够长').toBeGreaterThan(10);
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await expectFits(page);
        await expectNoTextOverlap(dialog, `添加项目弹窗 ${size.width}×${size.height}`);
        await expect(dialog.getByTestId('fee-exempt-search')).toBeInViewport({ ratio: 1 });
        await expect(dialog.getByTestId('fee-exempt-confirm')).toBeInViewport({ ratio: 1 });
      }
      await dialog.getByTestId('fee-exempt-confirm').click();
      await expect(dialog).toBeHidden();

      const row = panel.getByTestId('fee-exempt-row').filter({ hasText: DISH });
      await expect(row).toContainText('菜品 · 餐厅 · 酒水');
      const removeIt = row.getByRole('button', { name: `把${DISH}移出不收服务费` });
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await row.scrollIntoViewIfNeeded();
        await expectFits(page);
        await expectNoTextOverlap(panel, `不收服务费的项目卡片 ${size.width}×${size.height}`);
        await expect(removeIt).toBeInViewport({ ratio: 1 });
      }

      await removeIt.click();
      await expect(panel.getByTestId('fee-exempt-row').filter({ hasText: DISH })).toHaveCount(0);
    } finally {
      await send(page.request, 'put', '/api/admin/service-fee-exempt', { itemIds: [id], noServiceFee: false });
    }
  });
});

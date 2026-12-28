// 本机打印设置（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：账号菜单「本机打印」进设置页，
// 选 50 × 30 标签纸后测试标签按一张标签一页排（@page 尺寸、两张标签），自定义尺寸超范围报错，改回「没设」恢复 80mm。
// 设置只记在这台电脑的浏览器里（localStorage），不写库，各尺寸都能跑；打印页不带 ?auto=1，不调出打印。

import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

test.describe('本机打印', () => {
  test('设标签纸：测试标签一张一页，自定义尺寸校验，改回没设', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '只在门店电脑尺寸执行一次');
    await login(page);
    await page.goto('/print/setup');
    const setup = page.getByTestId('local-print-setup');
    await expect(setup).toBeVisible();
    await expect(page.getByTestId('local-print-label-current')).toContainText('没设');

    // 没设：测试标签按 80mm 小票宽度排，没有标签纸尺寸
    await page.goto('/print/test-label');
    await expect(page.getByTestId('print-paper')).toBeVisible();
    await expect(page.locator('[data-label-paper]')).toHaveCount(0);

    // 选 50 × 30
    await page.goto('/print/setup');
    await page.getByTestId('local-print-label-paper').selectOption('50x30');
    await expect(page.getByTestId('local-print-label-current')).toContainText('50 × 30 毫米');
    await page.goto('/print/test-label');
    await expect(page.locator('[data-label-paper="50x30"]')).toBeVisible();
    await expect(page.getByTestId('print-test-label')).toHaveCount(2);
    const css = await page.evaluate(() => Array.from(document.querySelectorAll('style'), (s) => s.textContent ?? '').join('\n'));
    expect(css).toContain('size: 50mm 30mm');
    const box = await page.getByTestId('print-test-label').first().boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(150);
    expect(box?.width ?? 0).toBeLessThan(230);
    await expect(page.getByTestId('print-label-setup')).toBeVisible();

    // 自定义：超范围报错，合法的保存
    await page.goto('/print/setup');
    await page.getByTestId('local-print-label-paper').selectOption('custom');
    await page.getByTestId('local-print-label-width').fill('300');
    await page.getByTestId('local-print-label-save').click();
    await expect(setup.getByRole('alert')).toBeVisible();
    await page.getByTestId('local-print-label-width').fill('45');
    await page.getByTestId('local-print-label-height').fill('25');
    await page.getByTestId('local-print-label-save').click();
    await expect(page.getByTestId('local-print-label-current')).toContainText('45 × 25 毫米');

    // 改回没设
    await page.getByTestId('local-print-label-paper').selectOption('none');
    await expect(page.getByTestId('local-print-label-current')).toContainText('没设');
    expect(await page.evaluate(() => localStorage.getItem('yuzu.print.labelPaper'))).toBeNull();
  });

  test('账号菜单有入口', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '只在门店电脑尺寸执行一次');
    await login(page);
    // 头像菜单 2026-11-24 起在门户页顶栏
    await page.goto('/');
    await page.getByTestId('user-menu').click();
    await page.getByTestId('user-menu-print').click();
    await expect(page).toHaveURL(/\/print\/setup$/);
    await expect(page.getByTestId('local-print-setup')).toBeVisible();
  });

  test('Mac USB 直连小票：开启、连接检测，测试小票按 576 点宽位图直发而不走浏览器打印', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '只在门店电脑尺寸执行一次');
    await login(page);

    const captured: { body: { slips?: Array<{ width: number; height: number; bitmapBase64: string }>; cut?: boolean } | null } = { body: null };
    await page.route('http://127.0.0.1:17891/**', async (route) => {
      const url = route.request().url();
      if (url.endsWith('/health')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            connected: true,
            printer: { vid: '0x04B8', pid: '0x0E27', manufacturer: 'EPSON', product: 'TM-T83III-S/C', serial: '58355A460116810000', endpointOut: '0x01' },
          }),
        });
        return;
      }
      if (url.endsWith('/print/raster')) {
        captured.body = JSON.parse(route.request().postData() ?? '{}');
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, printed: captured.body?.slips?.length ?? 1 }) });
        return;
      }
      await route.abort();
    });

    await page.goto('/print/setup');
    await page.getByTestId('local-print-mac-usb-toggle').check();
    await expect(page.getByTestId('local-print-mac-usb-panel')).toBeVisible();
    await page.getByTestId('local-print-mac-usb-check').click();
    await expect(page.getByTestId('local-print-mac-usb-status')).toContainText('TM-T83III-S/C');

    // 打开 80mm 测试小票页并点击「USB 直连打印」，确认未调用 window.print 且发出了 576 点宽非空黑白位图
    await page.goto('/print/test-receipt');
    await page.evaluate(() => {
      (window as unknown as { __browserPrintCalled?: boolean }).__browserPrintCalled = false;
      window.print = () => {
        (window as unknown as { __browserPrintCalled?: boolean }).__browserPrintCalled = true;
      };
    });
    await expect(page.getByTestId('print-now')).toContainText('USB 直连打印');
    await page.getByTestId('print-now').click();
    await expect(page.getByTestId('mac-usb-print-status')).toContainText('已通过 USB 直连打印');
    expect(await page.evaluate(() => (window as unknown as { __browserPrintCalled?: boolean }).__browserPrintCalled)).toBe(false);
    expect(captured.body?.cut).toBe(true);
    expect(captured.body?.slips?.length).toBe(1);
    const slip = captured.body!.slips![0]!;
    expect(slip.width).toBe(576);
    expect(slip.height).toBeGreaterThan(200);
    const bytes = Buffer.from(slip.bitmapBase64, 'base64');
    expect(bytes.length).toBe(72 * slip.height);
    // 确认位图确实绘制了黑色文字与分隔线（非全白）
    expect(bytes.some((b) => b !== 0)).toBe(true);
  });
});

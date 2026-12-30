// 本机打印设置（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：账号菜单「本机打印」进设置页，
// 选 50 × 30 标签纸后测试标签按一张标签一页排（@page 尺寸、两张标签），自定义尺寸超范围报错，改回「没设」恢复 80mm。
// 设置只记在这台电脑的浏览器里（localStorage），不写库，各尺寸都能跑；打印页不带 ?auto=1，不调出打印。

import { expect, test } from '@playwright/test';
import { loginToMain as login } from './portal';

test.describe('本机打印', () => {
  test('设标签纸：测试标签一张一页，自定义尺寸校验，改回没设', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '只在门店电脑尺寸执行一次');
    await login(page, 'linlan');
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
    await login(page, 'linlan');
    // 头像菜单 2026-11-24 起在门户页顶栏
    await page.goto('/');
    await page.getByTestId('user-menu').click();
    await page.getByTestId('user-menu-print').click();
    await expect(page).toHaveURL(/\/print\/setup$/);
    await expect(page.getByTestId('local-print-setup')).toBeVisible();
  });

  test('Mac USB 直连小票：默认自动探测免配置直发 576 点宽位图，支持始终直连与关闭切换', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '只在门店电脑尺寸执行一次');
    // 模拟 macOS 桌面 Chrome（让本用例在 Linux CI 与 macOS 均稳定验证自动探测）
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', {
        get: () => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        configurable: true,
      });
      Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 0, configurable: true });
    });
    await login(page, 'linlan');

    const captured: Array<{ slips?: Array<{ width: number; height: number; bitmapBase64: string }>; cut?: boolean }> = [];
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
        const body = JSON.parse(route.request().postData() ?? '{}') as { slips?: Array<{ width: number; height: number; bitmapBase64: string }>; cut?: boolean };
        captured.push(body);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, printed: body.slips?.length ?? 1 }) });
        return;
      }
      await route.abort();
    });

    // 1. 零配置：从未进过「本机打印」页勾选任何开关，打开 80mm 测试小票直接自动识别本机 PyUSB 并直发 576 点宽位图
    await page.goto('/print/test-receipt');
    await page.evaluate(() => {
      (window as unknown as { __browserPrintCalled?: boolean }).__browserPrintCalled = false;
      window.print = () => {
        (window as unknown as { __browserPrintCalled?: boolean }).__browserPrintCalled = true;
      };
    });
    await expect(page.getByTestId('print-now')).toContainText('USB 直连打印');
    await expect(page.getByText('已自动检测到 Mac USB 小票机')).toBeVisible();
    await page.getByTestId('print-now').click();
    await expect(page.getByTestId('mac-usb-print-status')).toContainText('已通过 USB 直连打印');
    expect(await page.evaluate(() => (window as unknown as { __browserPrintCalled?: boolean }).__browserPrintCalled)).toBe(false);
    expect(captured.at(-1)?.cut).toBe(true);
    expect(captured.at(-1)?.slips?.length).toBe(1);
    const slip = captured.at(-1)!.slips![0]!;
    expect(slip.width).toBe(576);
    expect(slip.height).toBeGreaterThan(200);
    const bytes = Buffer.from(slip.bitmapBase64, 'base64');
    expect(bytes.length).toBe(72 * slip.height);
    expect(bytes.some((b) => b !== 0)).toBe(true);
    // 校验左右安全边距：最左 2 列与最右 2 列像素全程保持纯白，避免右对齐金额尾巴被画布边缘裁切
    for (let row = 0; row < slip.height; row++) {
      const leftByte = bytes[row * 72]!;
      const rightByte = bytes[row * 72 + 71]!;
      expect(leftByte & 0xc0).toBe(0);
      expect(rightByte & 0x03).toBe(0);
    }

    // 2. 本机打印设置页：默认自动检测、自动识别连接状态、展示一键安装命令与康美自动出单三态，支持切换「关闭」回到浏览器打印
    await page.goto('/print/setup');
    await expect(page.getByTestId('local-print-mac-usb-panel')).toBeVisible();
    await expect(page.getByTestId('local-print-mac-usb-install-cmd')).toContainText('install-mac-usb-printer.sh');
    await expect(page.getByTestId('local-print-mac-usb-status')).toContainText('TM-T83III-S/C');
    await expect(page.getByTestId('local-print-auto-room')).toBeVisible();
    await expect(page.getByTestId('local-print-auto-room').getByRole('radio', { name: '自动静默出单（推荐）' })).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('local-print-auto-room').getByRole('radio', { name: '弹窗打印' }).click();
    expect(await page.evaluate(() => localStorage.getItem('yuzu.print.autoPrintRoom'))).toBe('popup');
    await page.getByTestId('local-print-auto-room').getByRole('radio', { name: '自动静默出单（推荐）' }).click();
    expect(await page.evaluate(() => localStorage.getItem('yuzu.print.autoPrintRoom'))).toBeNull();

    // 3. 康美静默自动出单（隐藏 iframe + ?auto=1&silent=1）：不调用 window.print、自动直发 576 点宽位图并回传完成事件
    const beforeSilent = captured.length;
    const silentEvent = await page.evaluate(
      () =>
        new Promise<{ ok?: boolean; printed?: number; id?: string }>((resolve, reject) => {
          const id = 'e2e-silent-1';
          const timer = window.setTimeout(() => reject(new Error('silent print timeout')), 12_000);
          window.addEventListener('message', function onMsg(ev) {
            if (ev.origin !== window.location.origin) return;
            const d = ev.data as { type?: string; id?: string; ok?: boolean; printed?: number } | null;
            if (!d || d.type !== 'yuzu:silent-print' || d.id !== id) return;
            window.removeEventListener('message', onMsg);
            window.clearTimeout(timer);
            iframe.remove();
            resolve(d);
          });
          const iframe = document.createElement('iframe');
          iframe.style.position = 'fixed';
          iframe.style.left = '-9999px';
          iframe.style.width = '420px';
          iframe.style.height = '900px';
          iframe.src = `/print/test-receipt?auto=1&silent=1&silentId=${id}`;
          document.body.appendChild(iframe);
        }),
    );
    expect(silentEvent.ok).toBe(true);
    expect(silentEvent.printed).toBe(1);
    expect(captured.length).toBe(beforeSilent + 1);
    expect(captured.at(-1)?.slips?.length).toBe(1);
    expect(captured.at(-1)?.slips?.[0]?.width).toBe(576);

    await page.getByTestId('local-print-mac-usb-mode').getByRole('radio', { name: '始终直连' }).click();
    await page.getByTestId('local-print-mac-usb-check').click();
    await expect(page.getByTestId('local-print-mac-usb-status')).toContainText('TM-T83III-S/C');

    await page.getByTestId('local-print-mac-usb-mode').getByRole('radio', { name: '关闭（浏览器打印）' }).click();
    await expect(page.getByTestId('local-print-mac-usb-panel')).toHaveCount(0);
    await page.goto('/print/test-receipt');
    await expect(page.getByTestId('print-now')).toHaveText('打印');
  });

  test('Design 标签与票据：四大业务分类切换与全店票据画布预览', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '只在门店电脑尺寸执行一次');
    await login(page, 'linlan');
    await page.goto('/admin/print-design');

    const groups = page.getByTestId('print-design-groups');
    await expect(groups).toBeVisible();
    for (const id of ['drinks', 'kitchen', 'frontdesk', 'kangmei']) {
      await expect(page.getByTestId(`print-design-group-${id}`)).toBeVisible();
    }

    // 切到「后厨出品」：核对后厨出品单与后厨变更单
    await page.getByTestId('print-design-group-kitchen').click();
    await expect(page.getByTestId('print-design-tab-kitchen')).toBeVisible();
    await expect(page.getByTestId('print-design-tab-kitchen_change')).toBeVisible();
    await expect(page.locator('.tp-sheet canvas')).toBeVisible();

    // 切到「前厅收银」：核对结账单、预结单、退款单、交班表
    await page.getByTestId('print-design-group-frontdesk').click();
    for (const tab of ['checkout', 'prebill', 'refund', 'shift']) {
      await expect(page.getByTestId(`print-design-tab-${tab}`)).toBeVisible();
    }
    await page.getByTestId('print-design-tab-prebill').click();
    await expect(page.locator('.tp-sheet canvas')).toBeVisible();

    // 切到「康美与包房」：核对 5 类房单与排队单，并验证「康美开房单」逐条细粒度字段均可独立选中、改前缀、隐藏与恢复
    await page.getByTestId('print-design-group-kangmei').click();
    for (const tab of ['room_open', 'room_usage', 'room_wait', 'room_wait_held', 'room_overnight']) {
      await expect(page.getByTestId(`print-design-tab-${tab}`)).toBeVisible();
    }
    await expect(page.getByTestId('print-layer-f-room-code')).toBeVisible();
    await expect(page.getByTestId('print-layer-f-item-guest')).toBeVisible();
    await expect(page.getByTestId('print-layer-f-item-name')).toBeVisible();
    await expect(page.getByTestId('print-layer-f-item-tech')).toBeVisible();
    await expect(page.getByTestId('print-layer-f-room-note')).toBeVisible();
    // 直接在画布上点击「明细 · 技师与状态」并隐藏，验证画布热区消失；再次点击眼睛按钮恢复
    await page.getByTestId('print-hit-f-item-tech').first().click();
    await expect(page.getByTestId('print-inspector-prefix')).toBeVisible();
    await page.getByTestId('print-inspector-toggle-hidden').click();
    await expect(page.getByTestId('print-hit-f-item-tech')).toHaveCount(0);
    await page.getByTestId('print-layer-toggle-f-item-tech').click();
    await expect(page.getByTestId('print-hit-f-item-tech').first()).toBeVisible();

    page.once('dialog', (d) => d.accept());
    await page.getByTestId('print-design-tab-room_usage').click();
    await expect(page.locator('.tp-sheet canvas')).toBeVisible();
    await expect(page.getByTestId('print-layer-f-pricing-plan')).toBeVisible();
    await expect(page.getByTestId('print-layer-toggle-f-pricing-plan')).toHaveAttribute('aria-pressed', 'true');
  });
});

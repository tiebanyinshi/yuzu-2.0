// v0.7.10 浏览器验收（8–10 月旧账只读对照，见 docs/LEGACY_LEDGER.md）：
//   旧账合成样例（seed-legacy-demo）导入后，ERP「费用与备用金 → 旧账对照」常显「不进正式账」；核验的数与
//   src/server/demo/legacy-expected.json 一致；点开第 3 条里不平的日子跳到付款台账并高亮那一行；已下单物料显示原图；
//   品牌清单的链接只放行 http(s)（超链接或格里写的网址；只写了名称的算没有链接）。
//   8.3.23 起旧版收银台删了（店主 2026-12-03 QM9）：在旧版上测的跨日班次提醒随之删掉（收银台新版的跨日提醒见 frontline-cashier.spec.ts）。
// 依赖五套演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。数据流程只在门店电脑尺寸执行。
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const expected = JSON.parse(readFileSync(new URL('../src/server/demo/legacy-expected.json', import.meta.url), 'utf8')) as {
  rules: Record<string, number | null>;
  daily: { unbalanced: number; tail: number; diffs: Record<string, number> };
  ledger: { rows: number };
};

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

test.describe('旧账对照（8–10 月）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '核对流程只在门店电脑尺寸执行一次');

  test('核验与固定预期一致；点开不平的日子跳到付款台账；已下单物料显示原图；只读不进正式账', async ({ page }) => {
    await login(page, 'linlan');
    const audit = (await (await page.request.get('/api/erp/legacy/audit')).json()) as { imported: string[] };
    test.skip(audit.imported.length === 0, '这个演示库没有执行 seed-legacy-demo');

    await page.goto('/erp/expenses');
    await page.getByTestId('legacy-link').click();
    await expect(page).toHaveURL(/\/erp\/legacy$/);
    const root = page.getByTestId('legacy-page');
    await expect(root).toContainText('不进正式账');
    await expect(page.getByTestId('legacy-daily')).toContainText(`${expected.daily.unbalanced} 天不平`);
    // 2026-12-20：核验每条后面读屏用的隐藏条数（sr-only）以整页为准，把整页撑高约 2000 像素，内容区滚到底以后外壳被推走；
    // ERP 内容区 main 做定位参照以后关在内容区里（docs/VERIFICATION.md 第 6 节）
    expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(1);
    for (const [date, diff] of Object.entries(expected.daily.diffs)) {
      const day = page.getByTestId(`legacy-day-${date}`);
      await expect(day).toBeVisible();
      if (diff === 0) await expect(day).toContainText('平');
    }
    for (const [no, count] of Object.entries(expected.rules)) {
      await expect(page.getByTestId(`legacy-rule-${no}`)).toContainText(count === null ? '无法核对' : count === 0 ? '没有问题' : `${count} 条`);
    }

    // 第 3 条点开：差额最大的那天（2026-09-02，+¥100.00）→ 付款台账里高亮那一行
    await page.getByTestId('legacy-rule-row-3').getByRole('button').first().click();
    await page.getByRole('button', { name: /2026-09-02：差额 \+¥100\.00/ }).click();
    await expect(page).toHaveURL(/tab=payments&row=Sheet2%3A4|tab=payments&row=Sheet2:4/);
    await expect(page.getByTestId('legacy-payments')).toContainText('表里自带的合计');
    await expect(page.getByTestId('legacy-row-r-Sheet2:4')).toHaveClass(/bg-yuzu-soft/);

    // 采购台账：推定的打款、合并的金额格；看原表
    await page.getByTestId('legacy-tab-ledger').click();
    const ledger = page.getByTestId('legacy-ledger');
    await expect(ledger.locator('li[data-testid^="legacy-row-"]')).toHaveCount(expected.ledger.rows + 1);
    await expect(page.getByTestId('legacy-row-r-Sheet1:9')).toContainText('金额与第 8 行合并');
    await page.getByTestId('legacy-row-r-Sheet1:15').getByRole('button', { name: '看原表' }).click();
    await expect(page.getByTestId('legacy-row-r-Sheet1:15')).toContainText('=-1500-500');
    // 没存结果的公式按精确的十进制算：=64.005-18.51 是 ¥45.50（不是 ¥45.49）
    await expect(page.getByTestId('legacy-row-r-Sheet1:7')).toContainText('¥45.50');

    // 已下单物料：原图能打开
    await page.getByTestId('legacy-tab-ordered').click();
    const img = page.getByTestId('legacy-ordered').getByRole('img').first();
    await expect(img).toBeVisible();
    // 图片可能还在加载：等到加载完再看尺寸
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    // 已下单物料同样能看原表（图片格是 WPS 的 DISPIMG 公式）
    const orderedRow = page.getByTestId('legacy-row-r-10月:2');
    await orderedRow.getByRole('button', { name: '看原表' }).click();
    await expect(orderedRow).toContainText('DISPIMG("ID_SAMPLE_A",1)');

    // 品牌清单：链接只放行 http(s)，新窗口打开
    await page.getByTestId('legacy-tab-brand').click();
    const link = page.getByTestId('legacy-brand').getByRole('link').first();
    await expect(link).toHaveAttribute('href', /^https:\/\/example\.com\/sample\//);
    await expect(link).toHaveAttribute('rel', /noopener/);
    // 网址写在分享文字里也能点开；只写了店铺名称的标「没有链接」
    await expect(page.getByTestId('legacy-row-r-工作表1:5').getByRole('link')).toHaveAttribute('href', 'https://example.com/sample/3');
    await expect(page.getByTestId('legacy-row-r-工作表1:6')).toContainText('没有链接');
    await expect(page.getByTestId('legacy-row-r-工作表1:6').getByRole('link')).toHaveCount(0);

    // 只读：没有任何改动旧账的接口；正式的采购台账里没有旧账的单
    expect((await page.request.post('/api/erp/legacy/imports', { data: {} })).status()).toBe(404);
    const ledgerApi = (await (await page.request.get('/api/erp/ledger?from=2026-08-01&to=2026-10-31')).json()) as { days: { entries: { description: string }[] }[] };
    expect(ledgerApi.days.flatMap((d) => d.entries).some((e) => e.description.startsWith('样例-'))).toBe(false);
  });

  test('点核验里的行：原表还在加载时也能跳到那一行（Codex PR #26）', async ({ page }) => {
    await login(page, 'linlan');
    const audit = (await (await page.request.get('/api/erp/legacy/audit')).json()) as { imported: string[] };
    test.skip(audit.imported.length === 0, '这个演示库没有执行 seed-legacy-demo');
    // 矮一点的窗口：第 15 行在第一屏之外；原表接口慢一点：点开时那一行还没画出来
    await page.setViewportSize({ width: 1440, height: 520 });
    await page.route('**/api/erp/legacy/rows/purchase_ledger', async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    // 直接打开核验里点出来的链接（刷新页面、转发链接同样）：原表接口返回之前那一行还不存在
    await page.goto('/erp/legacy?tab=ledger&row=Sheet1%3A15');
    const row = page.getByTestId('legacy-row-r-Sheet1:15');
    await expect(row).toHaveClass(/bg-yuzu-soft/);
    await expect(row).toBeInViewport();

    // 已下单物料（带原图的一行）同样
    await page.route('**/api/erp/legacy/rows/ordered_materials', async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    await page.goto('/erp/legacy?tab=ordered&row=10%E6%9C%88%3A6');
    const ordered = page.getByTestId('legacy-row-r-10月:6');
    await expect(ordered).toHaveClass(/bg-yuzu-soft/);
    await expect(ordered).toBeInViewport();
  });
});

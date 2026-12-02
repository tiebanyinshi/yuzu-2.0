// 8.3.14 浏览器验收：ERP 单价与导入（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）。
//   · FR-04 物料批量导入：档案页「批量导入」→ 选 CSV → 预览分「能建 / 跳过 / 有问题」→ 写入，结果写明建了几样、跳过与失败的行号
//   · FR-08 单价保密：库管（lixiao）读到的物料参考价、单据金额为空，收货单详情上不显示「确认货款」；店主看得到
// 导入会建一样物料（编码每次不同），只在门店电脑尺寸执行。账号：店主 linlan、物资 lixiao，密码 yuzu2026。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

test.describe('8.3.14 ERP 单价与导入', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会建物料，只在门店电脑尺寸执行一次');

  test('物料批量导入：预览分能建、跳过、有问题；写入后结果写明行号', async ({ page }) => {
    await login(page, 'linlan');
    const mats = (await (await page.request.get('/api/inventory/materials?all=1')).json()) as { code: string }[];
    const existing = mats[0]!.code;
    const code = `E${Date.now() % 1_000_000_000}`;
    const csv = ['编码,名称,库存单位,采购单位,换算,参考价（元）', `${code},浏览器导入的物料,瓶,箱,12,48`, `${existing},已经有了,瓶,,,`, `${code}X,,瓶,,,`].join('\n');

    await page.goto('/inventory/master');
    await page.getByTestId('material-import-link').click();
    await expect(page).toHaveURL(/\/inventory\/materials\/import/);
    await expect(page.getByTestId('material-import-template')).toHaveAttribute('href', '/api/inventory/material-imports/template');
    await page.getByTestId('material-import-file').setInputFiles({ name: '物料.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByTestId('material-import-preview').click();
    const preview = page.getByTestId('material-import-preview-result');
    await expect(preview).toContainText('共 3 行');
    await expect(preview).toContainText('能建 1');
    await expect(preview).toContainText('跳过 1');
    await expect(preview).toContainText('有问题 1');
    await expect(page.getByTestId('material-import-skipped')).toContainText('第 3 行');
    await expect(page.getByTestId('material-import-failed')).toContainText('第 4 行');

    await page.getByTestId('material-import-apply').click();
    const result = page.getByTestId('material-import-result');
    await expect(result).toContainText('建了 1 样，跳过 1 行，失败 1 行');
    await expect(page.getByTestId('material-import-result-failed')).toContainText('第 4 行');
    const after = (await (await page.request.get('/api/inventory/materials?all=1')).json()) as { code: string; name: string; refPriceCents: number | null }[];
    expect(after.find((m) => m.code === code)).toMatchObject({ name: '浏览器导入的物料', refPriceCents: 4800 });
  });

  test('单价保密：库管读到的参考价与金额为空，收货单详情不显示货款；店主看得到', async ({ page }) => {
    await login(page, 'lixiao');
    const mats = (await (await page.request.get('/api/inventory/materials')).json()) as { refPriceCents: number | null }[];
    expect(mats.length).toBeGreaterThan(0);
    expect(mats.every((m) => m.refPriceCents === null)).toBe(true);
    const docs = (await (await page.request.get('/api/inventory/docs?type=receipt&status=confirmed')).json()) as { id: number; noPo: boolean; amountCents: number | null }[];
    const rc = docs.find((d) => !d.noPo)!;
    expect(rc).toBeTruthy();
    expect(rc.amountCents).toBeNull();
    await page.goto(`/inventory/docs?doc=${rc.id}`);
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog').getByText('确认货款')).toHaveCount(0);

    await page.context().clearCookies();
    await login(page, 'linlan');
    const full = (await (await page.request.get(`/api/inventory/docs/${rc.id}`)).json()) as { amountCents: number | null };
    expect(full.amountCents).toBeGreaterThan(0);
    await page.goto(`/inventory/docs?doc=${rc.id}`);
    await expect(page.getByRole('dialog').getByText('确认货款')).toBeVisible();
  });
});

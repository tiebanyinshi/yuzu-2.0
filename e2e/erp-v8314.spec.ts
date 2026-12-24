// 8.3.14 浏览器验收：ERP 单价与导入（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）。
//   · FR-04 物料批量导入：档案页「批量导入」→ 选 CSV → 预览分「能建 / 跳过 / 有问题」→ 写入，结果写明建了几样、跳过与失败的行号；
//     8.3.60 认 SCM 明细、全部覆盖要勾确认（只预览）；店主 2026-12-10 表里两列编码由导入的人选哪一列当 SKU 编码（会建一样物料）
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

  test('物料导入认 SCM 明细（标题行在上）；全部覆盖要勾确认才能写入（8.3.60，只预览不写，免得停用演示库的物料）', async ({ page }) => {
    await login(page, 'linlan');
    const mats = (await (await page.request.get('/api/inventory/materials')).json()) as { code: string; name: string }[];
    const keep = mats[0]!;
    const code = `9${String(Date.now() % 1_000_000_000).padStart(9, '0')}`;
    const csv = [
      'SCM 商品分类明细',
      '说明：按新大类排序',
      '新物品编号,物资大类,物资子类,原物品编号,物品名称,单位,年采购单价,分类',
      `${code},食品类,蔬菜,,浏览器 SCM 物料,包,13.4721,C`,
      `${keep.code},物料类,办公用品,,${keep.name},,,B`,
    ].join('\n');
    await page.goto('/inventory/materials/import');
    await page.getByRole('radio', { name: '全部覆盖', exact: true }).click();
    await expect(page.getByTestId('material-import-mode-hint')).toContainText('表里没有的物料停用');
    await page.getByTestId('material-import-file').setInputFiles({ name: 'SCM明细.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByTestId('material-import-preview').click();
    const preview = page.getByTestId('material-import-preview-result');
    await expect(preview).toContainText('共 2 行');
    await expect(preview).toContainText('SCM 明细 / 编码总表');
    await expect(preview).toContainText('能建 1');
    await expect(preview).toContainText('按表更新 1');
    await expect(page.getByTestId('material-import-deactivate')).toContainText('要停用的物料');
    const apply = page.getByTestId('material-import-apply');
    await expect(apply).toBeDisabled();
    // 按钮灰着时原因写在按钮下面（店主 2026-12-11 截图：原因在页面下面看不到）
    await expect(page.getByTestId('material-import-blocked')).toContainText('先勾下面的确认');
    await page.getByTestId('material-import-confirm-replace').click();
    await expect(apply).toBeEnabled();
    await expect(page.getByTestId('material-import-blocked')).toHaveCount(0);
    await expect(apply).toContainText('全部覆盖（建 1、更新 1、停用');
    // 换回追加：预览作废，要重新预览
    await page.getByRole('radio', { name: '追加', exact: true }).click();
    await expect(page.getByTestId('material-import-preview-result')).toHaveCount(0);
    await expect(apply).toBeDisabled();
  });

  test('表里两列编码（店主 2026-12-10，ES24）：预览先选哪一列当 SKU 编码，没选不能写入；另一列可以记成条形码', async ({ page }) => {
    await login(page, 'linlan');
    const stamp = Date.now() % 1_000_000_000;
    const [scm, sku] = [`9${String(stamp).padStart(9, '0')}`, `KC${stamp}`];
    const csv = ['SCM编码,物品编码,名称,库存单位', `${scm},${sku},浏览器两列编码的物料,双`].join('\n');
    await page.goto('/inventory/materials/import');
    await page.getByTestId('material-import-file').setInputFiles({ name: '两列编码.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByTestId('material-import-preview').click();
    const box = page.getByTestId('material-import-code-columns');
    await expect(box).toContainText('表里有 2 列像编码，请选哪一列当 SKU 编码');
    await expect(page.getByTestId('material-import-code-column-0')).toContainText(scm);
    const apply = page.getByTestId('material-import-apply');
    await expect(apply).toBeDisabled();

    await page.getByTestId('material-import-code-pick-1').check();
    await expect(page.getByTestId('material-import-preview-result')).toContainText('能建 1');
    await expect(page.getByTestId('material-import-code-column-1')).toContainText('SKU 编码');
    await page.getByTestId('material-import-code-role-0').selectOption('barcode');
    await expect(page.getByTestId('material-import-code-role-0')).toHaveValue('barcode');
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(page.getByTestId('material-import-result')).toContainText('建了 1 样');
    const after = (await (await page.request.get('/api/inventory/materials?all=1')).json()) as { code: string; name: string; barcode: string | null }[];
    expect(after.find((m) => m.code === sku)).toMatchObject({ name: '浏览器两列编码的物料', barcode: scm });
    expect(after.find((m) => m.code === scm)).toBeUndefined();
  });

  test('单价保密：库管读到的参考价与采购单合计为空，只看得到收货单的货款；店主都看得到', async ({ page }) => {
    await login(page, 'lixiao');
    const mats = (await (await page.request.get('/api/inventory/materials')).json()) as { refPriceCents: number | null }[];
    expect(mats.length).toBeGreaterThan(0);
    expect(mats.every((m) => m.refPriceCents === null)).toBe(true);
    const docs = (await (await page.request.get('/api/inventory/docs?type=receipt&status=confirmed')).json()) as { id: number; noPo: boolean; amountCents: number | null }[];
    // 店主 2026-12-25 起库管看得到收货单的价（docs/DEPT_ASSETS.md 第 6.1 节），采购单的合计照旧看不到
    const rc = docs.find((d) => !d.noPo)!;
    expect(rc).toBeTruthy();
    expect(rc.amountCents).toBeGreaterThan(0);
    const po = async () => {
      const doc = (await (await page.request.get(`/api/inventory/docs/${rc.id}`)).json()) as { purchaseOrder: { id: number } };
      return ((await (await page.request.get(`/api/purchase-orders/${doc.purchaseOrder.id}`)).json()) as { totalCents: number | null }).totalCents;
    };
    expect(await po()).toBeNull();
    await page.goto(`/inventory/docs?doc=${rc.id}`);
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog').getByText('确认货款')).toBeVisible();

    await page.context().clearCookies();
    await login(page, 'linlan');
    const full = (await (await page.request.get(`/api/inventory/docs/${rc.id}`)).json()) as { amountCents: number | null };
    expect(full.amountCents).toBe(rc.amountCents);
    expect(await po()).toBeGreaterThan(0);
    await page.goto(`/inventory/docs?doc=${rc.id}`);
    await expect(page.getByRole('dialog').getByText('确认货款')).toBeVisible();
  });
});

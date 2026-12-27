// 8.3.14 浏览器验收：ERP 单价与导入（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）。
//   · FR-04 物料批量导入：档案页「批量导入」→ 选 CSV → 预览分「能建 / 跳过 / 有问题」→ 写入，结果写明建了几样、跳过与失败的行号；
//     8.3.60 认 SCM 明细、全部覆盖要勾确认（只预览）；店主 2026-12-10 表里两列编码由导入的人选哪一列当 SKU 编码（会建一样物料）
//     店主 2026-12-26 编码不同、名称和规格相同的逐行选是不是同一样（ES51，会建五样物料）
//     店主 2026-12-27 全部覆盖能退回（ES85，会建三样物料，表里照原样列上别的，不停用演示库的）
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
    // 名称带上编码：同一个库里重跑，不会和上一次建的同名（同名的要先选是不是同一样）
    const name = `浏览器导入的物料${code}`;
    const csv = ['编码,名称,库存单位,采购单位,换算,参考价（元）', `${code},${name},瓶,箱,12,48`, `${existing},已经有了,瓶,,,`, `${code}X,,瓶,,,`].join('\n');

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
    expect(after.find((m) => m.code === code)).toMatchObject({ name, refPriceCents: 4800 });
  });

  test('几张表里同一样东西编码不同（店主 2026-12-26，ES51）：后一张表预览里逐行选是不是同一样，没选完不能写入，选完只建不是同一样的', async ({ page }) => {
    await login(page, 'linlan');
    const n = `T${Date.now() % 1_000_000_000}`;
    const head = '编码,名称,规格,库存单位';
    const load = async (name: string, rows: string[]) => {
      await page.getByTestId('material-import-file').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from([head, ...rows].join('\n'), 'utf8') });
      await page.getByTestId('material-import-preview').click();
    };
    const apply = page.getByTestId('material-import-apply');
    await page.goto('/inventory/materials/import');
    await load('甲表.csv', [`${n}1,毛巾${n},70*140,条`, `${n}2,浴巾${n},,条`, `${n}3,拖鞋${n},,双`]);
    await apply.click();
    await expect(page.getByTestId('material-import-result')).toContainText('建了 3 样');

    await load('乙表.csv', [`${n}A,毛巾${n},70×140,条`, `${n}B,浴巾${n},,条`, `${n}C,拖鞋${n},,双`, `${n}D,新灯${n},,个`]);
    const box = page.getByTestId('material-import-same');
    await expect(box).toContainText('有 3 行编码不同，但名称和规格与已有的或表里前面的相同');
    await expect(page.getByTestId('material-import-preview-result')).toContainText('能建 1');
    await expect(page.getByTestId('material-import-preview-result')).toContainText('同名待选 3');
    await expect(apply).toBeDisabled();
    await expect(page.getByTestId('material-import-blocked')).toContainText('有 3 行和已有的同名');

    // 先点出不是同一样的那一行，其余一次选完；选完自动再核对，按钮上的数跟着变
    await page.getByTestId('material-import-same-4-new').check();
    await expect(box).toContainText('还有 2 行没选');
    await page.getByTestId('material-import-same-all').click();
    await expect(box).toContainText('都选好了，可以改');
    await expect(apply).toBeEnabled();
    await expect(apply).toContainText('建 2 样物料');
    await expect(page.getByTestId('material-import-skipped')).toContainText('选了是同一样，不新建');
    // 改一行：再核对一次
    await page.getByTestId('material-import-same-3-new').check();
    await expect(apply).toContainText('建 3 样物料');
    await page.getByTestId(`material-import-same-3-${n}2`).check();
    await expect(apply).toContainText('建 2 样物料');
    await apply.click();
    await expect(page.getByTestId('material-import-result')).toContainText('乙表.csv：建了 2 样，跳过 2 行');
    const after = (await (await page.request.get('/api/inventory/materials?all=1')).json()) as { code: string }[];
    expect(
      after
        .map((m) => m.code)
        .filter((c) => c.startsWith(n))
        .sort(),
    ).toEqual([`${n}1`, `${n}2`, `${n}3`, `${n}C`, `${n}D`]);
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
      `${code},食品类,蔬菜,,浏览器 SCM 物料${code},包,13.4721,C`,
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

  test('全部覆盖导错了能退回（店主 2026-12-27，ES85）：先看会动什么，勾了确认才能退；退完记着谁退的', async ({ page }) => {
    await login(page, 'linlan');
    const n = `T${Date.now() % 1_000_000_000}`;
    const [gone, edit, fresh] = [`${n}A`, `${n}B`, `${n}C`];
    for (const code of [gone, edit]) {
      const r = await page.request.post('/api/inventory/materials', { data: { code, name: `退回用的物料${code}`, inventoryUnit: '包', purchaseUnit: '包', purchaseFactorMilli: 1000 } });
      expect(r.status(), await r.text()).toBe(201);
    }
    // 演示库在用的物料照原样都列上，只少一样、改一样、加一样：别的用例要用的不会被停用
    const mats = (await (await page.request.get('/api/inventory/materials')).json()) as { code: string; name: string; inventoryUnit: string; active: boolean }[];
    const cell = (v: string) => `"${v.replaceAll('"', '""')}"`;
    const rows = mats.filter((m) => m.active && m.code !== gone).map((m) => [m.code, m.code === edit ? `改坏的名字${edit}` : m.name, m.inventoryUnit].map(cell).join(','));
    const csv = ['编码,名称,库存单位', ...rows, `${fresh},覆盖时新建的${fresh},包`].join('\n');
    const nameOf = async (code: string) =>
      ((await (await page.request.get('/api/inventory/materials?all=1')).json()) as { code: string; name: string; active: boolean }[]).find((m) => m.code === code)!;

    await page.goto('/inventory/materials/import');
    await page.getByRole('radio', { name: '全部覆盖', exact: true }).click();
    await page.getByTestId('material-import-file').setInputFiles({ name: `导错的${n}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByTestId('material-import-preview').click();
    await expect(page.getByTestId('material-import-deactivate')).toContainText('要停用的物料（1 样）');
    await page.getByTestId('material-import-confirm-replace').click();
    await page.getByTestId('material-import-apply').click();
    const result = page.getByTestId('material-import-result');
    await expect(result).toContainText('建了 1 样');
    expect(await nameOf(gone)).toMatchObject({ active: false });
    expect(await nameOf(edit)).toMatchObject({ name: `改坏的名字${edit}` });

    await result.getByRole('button', { name: '退回', exact: true }).click();
    const dialog = page.getByTestId('material-import-revert-dialog');
    await expect(dialog.getByTestId('material-import-revert-enable')).toContainText(gone);
    await expect(dialog.getByTestId('material-import-revert-restore')).toContainText(`改坏的名字${edit} → 退回用的物料${edit}`);
    await expect(dialog.getByTestId('material-import-revert-deactivate')).toContainText(fresh);
    const confirm = page.getByTestId('material-import-revert-confirm');
    await expect(confirm).toBeDisabled();
    await dialog.getByTestId('material-import-revert-check').click();
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(result).toContainText('已退回：恢复启用 1 样、改回原样 1 样、停用那次新建的 1 样');
    await expect(page.getByRole('listitem').filter({ hasText: `导错的${n}.csv` })).toContainText('已退回');
    expect(await nameOf(gone)).toMatchObject({ active: true });
    expect(await nameOf(edit)).toMatchObject({ name: `退回用的物料${edit}`, active: true });
    expect(await nameOf(fresh)).toMatchObject({ active: false });
  });

  test('表里两列编码（店主 2026-12-10，ES24）：预览先选哪一列当 SKU 编码，没选不能写入；另一列可以记成条形码', async ({ page }) => {
    await login(page, 'linlan');
    const stamp = Date.now() % 1_000_000_000;
    const [scm, sku] = [`9${String(stamp).padStart(9, '0')}`, `KC${stamp}`];
    const csv = ['SCM编码,物品编码,名称,库存单位', `${scm},${sku},浏览器两列编码的物料${sku},双`].join('\n');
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
    expect(after.find((m) => m.code === sku)).toMatchObject({ name: `浏览器两列编码的物料${sku}`, barcode: scm });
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

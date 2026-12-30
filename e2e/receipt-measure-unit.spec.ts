// 收货怎么点数（店主 2026-12-13「按台数、按重量，或者自定义填写单位收货」，docs/ERP_SUPPLY_1209.md 第 24 节）与
// 照票据填价（店主 2026-12-25，docs/DEPT_ASSETS.md 第 6 节）的浏览器验收：
//   库管入库加一行一次性内裤（M007，库存单位「条」）：单价空着按参考价；「怎么点数」有三个选项，
//   选自定义单位、填「袋」与 1 袋 = 10 条，数量框跟着按袋填；送达 2（袋）确认入库 → 库存多 20 条，
//   单据详情写「自定义单位（袋）：1 袋 = 10 条，送达 2 袋、合格实收 2 袋」。
//   另一条（Codex 审查 1875829）：库存单位本身是 kg 的物料、接口按斤登记的草稿，编辑页照原单位与换算带回，只改备注存草稿数量不变。
//   再一条（#549）：同一样物料三行各是各的价的草稿，编辑页删掉中间那行存草稿，剩下两行照旧是自己的价（页面带原明细编号）。
// 依赖演示数据（seed-demo 与 seed-inventory-demo：店主 linlan，密码 yuzu2026）。会登记单据，只在门店电脑尺寸执行；
// 只收一次性内裤（M007，别的用例不看它的结存），重跑不撞。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { addReceiptPhoto } from './receipt-photo';

const getJson = async <T>(page: Page, url: string) => (await (await page.request.get(url)).json()) as T;

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

test.describe('收货怎么点数（2026-12-13）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('按采购单收货：选自定义单位、按袋填数量，入库按库存单位记，单据上写明换算', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    const mats = await getJson<{ id: number; code: string; stockMilli: number }[]>(page, '/api/inventory/materials');
    const m007 = mats.find((m) => m.code === 'M007')!;
    const stockOf = async () => (await getJson<{ code: string; stockMilli: number }[]>(page, '/api/inventory/materials')).find((m) => m.code === 'M007')!.stockMilli;
    const before = m007.stockMilli;
    const supplier = (await getJson<{ id: number; active: boolean; admission: string }[]>(page, '/api/inventory/suppliers')).find((x) => x.active && x.admission === 'approved')!;
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const poRes = await page.request.post('/api/purchase-orders', {
      data: {
        clientKey: crypto.randomUUID(),
        supplierId: supplier.id,
        orderDate: me.calendarToday,
        approveNow: true,
        lines: [{ materialId: m007.id, purchaseQtyMilli: 1_000, priceCents: 2_000 }],
      },
    });
    expect(poRes.status(), await poRes.text()).toBe(201);
    const po = (await poRes.json()).po as { id: number };

    await page.goto(`/inventory/new/receipt?po=${po.id}`);
    await expect(page.getByRole('heading', { name: /新建收货入库/ })).toBeVisible();
    await expect(page.getByTestId('receipt-place')).toHaveCount(1);

    // 三种点数方式；默认按物料推断（条 → 按条数）
    await expect(page.getByTestId('receipt-measure-count')).toHaveText('按条数');
    await expect(page.getByTestId('receipt-measure-count')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('receipt-measure-weight')).toHaveText('按重量');
    await expect(page.getByTestId('receipt-measure-custom')).toHaveText('自定义单位');

    // 自定义单位：单位与换算没填完，行上写明缺什么，不能确认
    await page.getByTestId('receipt-measure-custom').click();
    await expect(page.getByTestId('receipt-measure-unit')).toBeVisible();
    await page.getByTestId('receipt-measure-unit-name').fill('袋');
    await addReceiptPhoto(page);
    const confirm = page.getByRole('button', { name: /确认收货/ });
    // 行上写明缺什么，底部的提示也点出是第几行（两处同一句话，按整句认行上那一处）
    await expect(page.getByText('请填 1 袋折合多少条', { exact: true })).toBeVisible();
    await expect(page.getByText('第 1 行需要修改：请填 1 袋折合多少条')).toBeVisible();
    await expect(confirm).toBeDisabled();
    await page.getByTestId('receipt-measure-factor').fill('10');
    await expect(page.getByTestId('receipt-measure-unit')).toContainText('数量按「袋」填，入库按 1 袋 = 10 条 折成条');
    // 数量框跟着按袋填
    const qty = page.getByRole('textbox', { name: '送达数量（袋）' });
    await expect(qty).toBeVisible();
    await qty.fill('2');
    await page.getByTestId('receipt-po-confirm').click();
    await expect(confirm).toBeEnabled();

    await confirm.click();
    await expect(page.getByRole('heading', { name: '收货入库已生效' })).toBeVisible();
    await page.getByRole('button', { name: '查看单据' }).click();
    await expect(page).toHaveURL(/\/inventory\/docs\?doc=\d+/);
    await expect(page.getByTestId('doc-line-measure').first()).toHaveText('自定义单位（袋）：1 袋 = 10 条，送达 2 袋、合格实收 2 袋');

    // 入库按库存单位记：多 20 条；收货行记下当时的单位与换算
    expect(await stockOf()).toBe(before + 20_000);
    const docId = Number(new URL(page.url()).searchParams.get('doc'));
    const doc = await getJson<{ lines: { qtyMilli: number; measure: string; measureUnit: string | null; measureFactorMilli: number | null }[] }>(page, `/api/inventory/docs/${docId}`);
    expect(doc.lines[0]).toMatchObject({ qtyMilli: 20_000, measure: 'custom', measureUnit: '袋', measureFactorMilli: 10_000 });
  });
  // Codex 审查 1875829：库存单位本身是重量单位的物料（kg），接口按斤登记的草稿；编辑页原来丢掉「斤」，按斤带回的 25 被当成 25 箱
  test('编辑按斤登记的 kg 物料草稿：照原单位与换算带回，只改备注存草稿，数量、单位与换算都不变', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    const run = Date.now().toString(36).slice(-5).toUpperCase();
    const made = await page.request.post('/api/inventory/materials', {
      data: {
        code: `E2E-JIN-${run}`,
        name: `E2E 按斤收的肉 ${run}`,
        category: 'E2E',
        inventoryUnit: 'kg',
        decimals: 2,
        purchaseUnit: '箱',
        purchaseFactorMilli: 10_000,
        weighed: true,
        refPriceCents: 30_000,
      },
    });
    expect(made.status(), await made.text()).toBe(201);
    const materialId = ((await made.json()) as { id: number }).id;
    const supplier = (await getJson<{ id: number; active: boolean; admission: string }[]>(page, '/api/inventory/suppliers')).find((x) => x.active && x.admission === 'approved')!;
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const poRes = await page.request.post('/api/purchase-orders', {
      data: {
        clientKey: crypto.randomUUID(),
        supplierId: supplier.id,
        orderDate: me.calendarToday,
        approveNow: true,
        lines: [{ materialId, purchaseQtyMilli: 2_000, priceCents: 30_000 }],
      },
    });
    expect(poRes.status(), await poRes.text()).toBe(201);
    const po = (await poRes.json()).po as { id: number; lines: { id: number }[] };
    // 12.5 kg 按斤点：25 斤、1 斤 = 0.5 kg
    const created = await page.request.post('/api/inventory/docs', {
      data: {
        clientKey: crypto.randomUUID(),
        docDate: me.calendarToday,
        docType: 'receipt',
        supplierId: supplier.id,
        purchaseOrderId: po.id,
        action: 'save',
        lines: [{ materialId, poLineId: po.lines[0]!.id, deliveredMilli: 12_500, acceptedMilli: 12_500, measure: 'weight', measureUnit: '斤', measureFactorMilli: 500 }],
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const docId = ((await created.json()) as { doc: { id: number } }).doc.id;

    // 修改服务端草稿不应删掉另一张尚未提交的本机新单。
    await page.goto('/inventory/new/receipt');
    await page.locator('#note').fill(`另单 ${run}`);
    await page.goto(`/inventory/docs/${docId}/edit`);
    await expect(page.getByTestId('receipt-measure-weight')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('receipt-measure-unit-name')).toHaveValue('斤');
    await expect(page.getByTestId('receipt-measure-factor')).toHaveValue('0.5');
    await expect(page.getByRole('textbox', { name: '送达数量（斤）' })).toHaveValue('25');
    // 单位下拉里能选回「kg（不换算）」
    await expect(page.getByTestId('receipt-measure-unit-name').locator('option[value=""]')).toHaveText('kg（不换算）');
    await page.locator('#note').fill(`只改备注 ${run}`);
    await page.getByRole('button', { name: '存草稿' }).click();
    await expect.poll(async () => (await getJson<{ note: string }>(page, `/api/inventory/docs/${docId}`)).note, { timeout: 15_000 }).toBe(`只改备注 ${run}`);
    const doc = await getJson<{ lines: { qtyMilli: number; deliveredMilli: number; measure: string; measureUnit: string | null; measureFactorMilli: number | null }[] }>(
      page,
      `/api/inventory/docs/${docId}`,
    );
    expect(doc.lines).toHaveLength(1);
    expect(doc.lines[0]).toMatchObject({ qtyMilli: 12_500, deliveredMilli: 12_500, measure: 'weight', measureUnit: '斤', measureFactorMilli: 500 });
    await page.goto('/inventory/new/receipt');
    await expect(page.locator('#note')).toHaveValue(`另单 ${run}`);
  });

  // #549：页面不带单价、请求里的行原来也不带原明细编号，删掉同一样物料中间的一行，后面那行按顺序对上了中间那行的价
  test('编辑同一样物料三行不同价的草稿：删掉中间那行存草稿，剩下两行照旧是自己的价', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    const run = Date.now().toString(36).slice(-5).toUpperCase();
    const made = await page.request.post('/api/inventory/materials', {
      data: { code: `E2E-549-${run}`, name: `E2E 三行三个价 ${run}`, category: 'E2E', inventoryUnit: '瓶', purchaseUnit: '箱', purchaseFactorMilli: 12_000, refPriceCents: 2_000 },
    });
    expect(made.status(), await made.text()).toBe(201);
    const materialId = ((await made.json()) as { id: number }).id;
    const supplier = (await getJson<{ id: number; active: boolean; admission: string }[]>(page, '/api/inventory/suppliers')).find((x) => x.active && x.admission === 'approved')!;
    const dept = (await getJson<{ id: number; active: boolean }[]>(page, '/api/inventory/departments')).find((x) => x.active)!;
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const line = (boxes: number, priceCents: number) => ({
      materialId,
      deliveredMilli: boxes * 12_000,
      acceptedMilli: boxes * 12_000,
      priceCents,
    });
    const created = await page.request.post('/api/inventory/docs', {
      data: {
        clientKey: crypto.randomUUID(),
        docDate: me.calendarToday,
        docType: 'receipt',
        supplierId: supplier.id,
        urgent: true,
        departmentId: dept.id,
        action: 'save',
        lines: [line(1, 1_800), line(2, 2_200), line(3, 2_600)],
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const docId = ((await created.json()) as { doc: { id: number } }).doc.id;

    await page.goto(`/purchasing/urgent/${docId}/edit`);
    const remove = page.getByRole('button', { name: '删除这一行' });
    const delivered = () => page.getByRole('textbox', { name: /送达数量/ }).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    await expect(remove).toHaveCount(3);
    await expect.poll(delivered).toEqual(['1', '2', '3']);
    await remove.nth(1).click();
    await expect.poll(delivered).toEqual(['1', '3']);
    await page.getByRole('button', { name: '存草稿' }).click();
    const saved = async () => (await getJson<{ lines: { deliveredMilli: number; priceCents: number | null }[] }>(page, `/api/inventory/docs/${docId}`)).lines;
    await expect.poll(async () => (await saved()).length, { timeout: 15_000 }).toBe(2);
    expect((await saved()).map((l) => [l.deliveredMilli, l.priceCents])).toEqual([
      [12_000, 1_800],
      [36_000, 2_600],
    ]);
  });
});

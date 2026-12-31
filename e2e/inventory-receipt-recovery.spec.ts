import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { addReceiptPhoto } from './receipt-photo';

const receipt = '/inventory/new/receipt';
async function mockPo(page: Page, codes: string[], packs = 2, beforeFulfill?: () => Promise<void>) {
  const supplier = (await (await page.request.get('/api/inventory/suppliers')).json())[0];
  const mats = (await (await page.request.get('/api/inventory/materials')).json()) as {
    id: number;
    code: string;
    inventoryUnit: string;
    purchaseUnit: string;
    purchaseFactorMilli: number;
  }[];
  const po = {
    id: 90001,
    docNo: 'CG-90001',
    status: 'approved',
    supplier,
    lines: codes.map((code, idx) => {
      const item = mats.find((m) => m.code === code)!;
      return {
        id: 90001 + idx,
        materialId: item.id,
        inventoryUnit: item.inventoryUnit,
        purchaseUnit: item.purchaseUnit,
        images: [],
        baseQtyMilli: packs * item.purchaseFactorMilli,
        receivedMilli: 0,
        factorMilli: item.purchaseFactorMilli,
        priceCents: 1000,
        breakdown: { reject: { state: 'none' } },
      };
    }),
  };
  await page.route('**/api/purchase-orders/90001', async (route) => {
    await beforeFulfill?.();
    await route.fulfill({ json: po });
  });
  await page.route('**/api/purchase-orders/90001/supplier-portal', (route) => route.fulfill({ json: { notices: [] } }));
  return po;
}
test.describe('收货草稿和送达确认', () => {
  test.beforeEach(async ({ page }) => {
    // 不写验收照片或采购单，数量、查回和本机录入仍走真实页面。
    await page.route('**/api/inventory/receipt-photos', (route) => route.fulfill({ status: 201, json: { id: 90002 } }));
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
  });
  test('先加物料再换仓，手填与主动清空的货架保留', async ({ page }) => {
    let materialsLoaded!: () => void;
    const waitMaterials = new Promise<void>((resolve) => {
      materialsLoaded = resolve;
    });
    await page.route('**/api/inventory/materials?all=1', async (route) => {
      const response = await route.fetch();
      const rows = await response.json();
      for (const row of rows) if (['M006', 'M007', 'M012'].includes(row.code)) row.location = 'A-架';
      await route.fulfill({ response, json: rows });
      materialsLoaded();
    });
    const po = await mockPo(page, ['M006', 'M007', 'M012'], 2, () => waitMaterials);
    await page.goto(receipt + '?po=' + po.id);
    const shelf = page.getByTestId('receipt-shelf');
    await expect(shelf).toHaveCount(3);
    await expect(shelf.first()).toHaveValue('A-架');
    await shelf.nth(1).fill('实放二层');
    await shelf.nth(2).fill('');
    const wh = page.getByTestId('receipt-doc-warehouse');
    await wh.selectOption({ index: 1 });
    await expect(shelf.first()).toHaveValue('');
    await expect(shelf.nth(1)).toHaveValue('实放二层');
    await wh.selectOption('lines');
    await wh.selectOption('1');
    await expect(shelf.first()).toHaveValue('A-架');
    await expect(shelf.nth(1)).toHaveValue('实放二层');
    await expect(shelf.nth(2)).toHaveValue('');
  });

  test('收货和急采不串草稿，清除本机旧版库存草稿并保留其他记录', async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem('yuzu.invDraft.v1.receipt', JSON.stringify({ lines: [], note: '旧版备注', handler: '旧经办人', docDate: '2026-01-01' }));
      localStorage.setItem('yuzu.invDraft.v1.direct', '旧库管入库');
      localStorage.setItem('yuzu.invDraft.v1.dept2.count', '旧部门盘点');
      localStorage.setItem('yuzu.invDraft.v10.receipt', '其他记录');
    });
    await page.goto(receipt);
    await expect(page.locator('#note')).toHaveValue('');
    await page.locator('#note').fill('收货留存');
    await page.goto('/purchasing/urgent/new');
    await expect(page.locator('#note')).toHaveValue('');
    await page.locator('#note').fill('急采留存');
    await page.goto(receipt);
    await expect(page.locator('#note')).toHaveValue('收货留存');
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('yuzu.invDraft.v1.')))).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem('yuzu.invDraft.v10.receipt'))).toBe('其他记录');
  });

  test('采购后换包装，重新打开本机草稿仍按原箱收货，扫码保留条码和手填实收', async ({ page }) => {
    const po = await mockPo(page, ['M006']);
    Object.assign(po.lines[0]!, { inventoryUnit: '瓶', purchaseUnit: '箱', baseQtyMilli: 12000, factorMilli: 12000, priceCents: 12000 });
    const barcode = '690280100001';
    let changed = false;
    await page.route('**/api/inventory/materials?all=1', async (route) => {
      const response = await route.fetch();
      const rows = await response.json();
      for (const m of rows) if (m.code === 'M006') Object.assign(m, { barcode, inventoryUnit: '瓶', purchaseUnit: changed ? '包' : '箱', purchaseFactorMilli: changed ? 6000 : 12000 });
      await route.fulfill({ response, json: rows });
    });
    await page.goto(receipt + '?po=' + po.id);
    const delivered = page.getByRole('textbox', { name: '送达数量（箱）' });
    const accepted = page.getByRole('textbox', { name: '合格实收（箱）' });
    await expect(delivered).toHaveValue('1');
    await accepted.fill('0.5');
    changed = true;
    await page.reload();
    await expect(page.getByTestId('receipt-po-chip')).toContainText(po.docNo);
    await expect(delivered).toHaveValue('1');
    const picker = page.getByLabel('添加物料');
    for (const code of [barcode, 'M006']) {
      await picker.fill(code);
      await picker.press('Enter');
      await expect(delivered).toBeFocused();
      await expect(accepted).toHaveValue('0.5');
    }
    await page.getByTestId('receipt-hold').fill('6');
    await addReceiptPhoto(page);
    await page.route('**/api/inventory/docs', (route) => route.abort());
    const request = page.waitForRequest((req) => req.url().endsWith('/api/inventory/docs') && req.method() === 'POST');
    await page.getByRole('button', { name: '确认收货' }).click();
    expect((await request).postDataJSON().lines).toEqual([expect.objectContaining({ poLineId: po.lines[0]!.id, deliveredMilli: 12000, acceptedMilli: 6000, holdMilli: 6000, barcode })]);
  });

  test('中断后刷新仍先查回，重提遇冲突不换号', async ({ page }) => {
    const po = await mockPo(page, ['M006']);
    await page.goto(receipt + '?po=' + po.id);
    await expect(page.getByTestId('receipt-place')).toHaveCount(1);
    await addReceiptPhoto(page);
    const sent: string[] = [];
    await page.route('**/api/inventory/docs', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      sent.push(route.request().postData()!);
      if (sent.length === 1) return route.abort();
      return route.fulfill({ status: 409, json: { error: { code: 'IDEMPOTENCY_CONFLICT', message: '操作编号冲突' } } });
    });
    const confirm = page.getByRole('button', { name: '确认收货' });
    await confirm.click();
    const lookup = page.getByRole('button', { name: '查回结果' });
    await expect(lookup).toBeVisible();
    await page.reload();
    await expect(lookup).toBeVisible();
    await expect(confirm).toBeDisabled();
    await expect(page.getByRole('button', { name: '清空重填' })).toHaveCount(0);
    await lookup.click();
    await page.getByRole('button', { name: '按原内容重新提交' }).click();
    await expect(lookup).toBeVisible();
    await expect(confirm).toBeDisabled();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
    await page.reload();
    await expect(lookup).toBeVisible();
    await expect(confirm).toBeDisabled();
  });
  test('采购链接不覆盖新单，换供应商先确认，只移出采购单行', async ({ page }) => {
    const supplier = (await (await page.request.get('/api/inventory/suppliers')).json())[0];
    const mats = (await (await page.request.get('/api/inventory/materials')).json()) as { id: number; code: string; inventoryUnit: string }[];
    const item = mats.find((m) => m.code === 'M006')!;
    const po = {
      id: 90001,
      docNo: 'CG-90001',
      status: 'approved',
      supplier,
      lines: [
        {
          id: 90001,
          materialId: item.id,
          inventoryUnit: item.inventoryUnit,
          images: [],
          baseQtyMilli: 1000,
          receivedMilli: 0,
          factorMilli: 1000,
          priceCents: 1000,
          breakdown: { reject: { state: 'none' } },
        },
      ],
    };
    await page.route('**/api/purchase-orders/90001', (route) => route.fulfill({ json: po }));
    await page.route('**/api/purchase-orders/90001/supplier-portal', (route) => route.fulfill({ json: { notices: [] } }));
    await page.goto(receipt);
    await page.locator('#note').fill('先核对这张单');
    await page.goto(receipt + '?po=' + po.id);
    await expect(page.locator('#note')).toHaveValue('先核对这张单');
    await expect(page.getByTestId('receipt-po-chip')).toHaveCount(0);
    await page.getByRole('button', { name: '清空重填' }).click();
    await page.getByRole('button', { name: '确认清空' }).click();
    await expect(page.getByTestId('receipt-place')).toHaveCount(1);
    const picker = page.getByLabel('添加物料');
    await picker.fill('M007');
    await picker.press('Enter');
    await expect(page.getByText('这件物品没有待收的采购行')).toBeVisible();
    await expect(page.getByTestId('receipt-place')).toHaveCount(1);
    // OS21 以前已保存的手填行仍可找回，但勾选差异不能绕过采购单。
    await page.evaluate(
      (materialId) => {
        const key = Object.keys(localStorage).find((k) => k.startsWith('yuzu.invDraft.v2.') && k.endsWith('.receipt'))!;
        const draft = JSON.parse(localStorage.getItem(key)!);
        const manual = { ...draft.form.lines[0], key: crypto.randomUUID(), materialId, poLineId: null, poId: null, poPack: undefined, delivered: { text: '2', unit: 'base' } };
        draft.form.lines.push(manual);
        localStorage.setItem(key, JSON.stringify(draft));
      },
      mats.find((m) => m.code === 'M007')!.id,
    );
    await page.reload();
    await expect(page.getByTestId('receipt-po-diff-extra')).toContainText('按采购单收货');
    await expect(page.getByTestId('receipt-po-confirm')).toHaveCount(0);
    const change = async () => {
      await page.getByTestId('receipt-supplier').click();
      await page.getByTestId('receipt-supplier-other').click();
    };
    await change();
    await page.getByRole('button', { name: '保留原单' }).click();
    await expect(page.getByTestId('receipt-place')).toHaveCount(2);
    await change();
    await page.getByRole('button', { name: '更换并移出采购单' }).click();
    await expect(page.getByTestId('receipt-po-chip')).toHaveCount(0);
    await expect(page.getByTestId('receipt-place')).toHaveCount(1);
    await expect(page.getByText('M007', { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: /^送达数量/ })).toHaveValue('2');
  });

  test('本机写入失败时不发送，原内容仍在', async ({ page }) => {
    const po = await mockPo(page, ['M006']);
    await page.goto(receipt + '?po=' + po.id);
    await expect(page.getByRole('textbox', { name: /^送达数量/ })).toHaveValue('2');
    await addReceiptPhoto(page);
    let requests = 0;
    await page.route('**/api/inventory/docs', async (route) => {
      requests++;
      return route.abort();
    });
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k.startsWith('yuzu.invDraft.v2.')) throw new Error('full');
        return set.call(this, k, v);
      };
    });
    await page.getByRole('button', { name: '确认收货' }).click();
    await expect(page.getByText(/无法保存本机草稿/)).toBeVisible();
    expect(requests).toBe(0);
    await expect(page.getByRole('textbox', { name: /^送达数量/ })).toHaveValue('2');
  });
});

// 入库价格（店主 2026-12-25「库管要管入库价格呀」，docs/DEPT_ASSETS.md 第 6 节）：
//   库管按采购单收货，看得到采购价；送货单上贵了，填实际价再收 → 先按采购价记账；采购在「采购 → 价格确认」点「按送货单的价」→ 差价单补上货款。
// 依赖演示数据（店主 linlan、物资 lixiao、采购 zhouyi，密码 yuzu2026）。会登记单据，只在门店电脑尺寸执行；采购单自己建，重跑不撞。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { addReceiptPhoto } from './receipt-photo';

async function as(browser: Browser, username: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  return page;
}

test.describe('入库价格', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('库管填送货单上的实际价，采购确认后补差价', async ({ browser }) => {
    test.setTimeout(150_000);
    const owner = await as(browser, 'linlan');
    const json = async <T>(p: Page, url: string) => (await (await p.request.get(url)).json()) as T;
    const material = (await json<{ id: number; code: string }[]>(owner, '/api/inventory/materials')).find((m) => m.code === 'M007')!;
    const supplier = (await json<{ id: number }[]>(owner, '/api/inventory/suppliers'))[0]!;
    const today = (await json<{ calendarToday: string }>(owner, '/api/auth/me')).calendarToday;
    const made = await owner.request.post('/api/purchase-orders', {
      data: { clientKey: randomUUID(), supplierId: supplier.id, orderDate: today, approveNow: true, lines: [{ materialId: material.id, purchaseQtyMilli: 1000, priceCents: 1000 }] },
    });
    expect(made.status(), await made.text()).toBe(201);
    const { po } = (await made.json()) as { po: { id: number } };

    const keeper = await as(browser, 'lixiao');
    await keeper.goto(`/inventory/new/receipt?po=${po.id}`);
    const row = keeper.getByTestId('receipt-price-row');
    await expect(row).toContainText('10.00');
    await row.getByText('不一样', { exact: true }).click();
    await addReceiptPhoto(keeper);
    const confirm = keeper.getByRole('button', { name: /确认收货/ });
    await expect(confirm).toBeDisabled();
    await keeper.getByTestId('receipt-price').fill('12');
    await expect(keeper.getByTestId('receipt-price-change')).toHaveText('比采购单贵 20%');
    await confirm.click();
    await expect(keeper.getByText('收货入库已生效')).toBeVisible();
    await keeper.getByRole('button', { name: '查看单据' }).click();
    await expect(keeper.getByTestId('doc-price-diffs')).toContainText('等采购确认');
    await expect(keeper.getByTestId('price-accept')).toHaveCount(0);
    const docId = Number(new URL(keeper.url()).searchParams.get('doc'));

    const buyer = await as(browser, 'zhouyi');
    await buyer.goto('/purchasing/prices');
    const card = buyer.getByTestId(`price-doc-${docId}`);
    await expect(card).toContainText('贵 20%');
    await card.getByTestId('price-accept').click();
    await expect(card).toHaveCount(0);
    const doc = await json<{ amountCents: number; priceDiffs: { status: string; deltaCents: number; adjustDoc: { id: number } }[] }>(buyer, `/api/inventory/docs/${docId}`);
    expect(doc).toMatchObject({ amountCents: 1000, priceDiffs: [{ status: 'accepted', deltaCents: 200 }] });
    await buyer.goto(`/inventory/docs?doc=${doc.priceDiffs[0]!.adjustDoc.id}`);
    await expect(buyer.getByText(/^补 .* 的差价$/)).toBeVisible();
  });
});

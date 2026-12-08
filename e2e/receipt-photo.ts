// 收货验收拍照（8.3.13 ERP V1.1 FR-07）：演示库按默认「确认收货至少 1 张验收照片」；收货页每行的货架位置（fillReceiptShelves）。
// 接口登记收货的用例先传一张小图拿编号（photoImageIds）；页面上登记的用例往「验收照片」里放一张（addReceiptPhoto）。
import type { APIRequestContext, Page } from '@playwright/test';

/** 1×1 的 PNG */
export const RECEIPT_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** 传一张验收照片，返回给收货单 photoImageIds 用的编号 */
export async function receiptPhotoIds(request: APIRequestContext): Promise<number[]> {
  const r = await request.post('/api/inventory/receipt-photos', { data: { mime: 'image/png', data: RECEIPT_PNG } });
  if (!r.ok()) throw new Error(`验收照片没传上：${r.status()} ${await r.text()}`);
  return [((await r.json()) as { id: number }).id];
}

/** 收货单页面上放一张验收照片，等它传完 */
export async function addReceiptPhoto(page: Page): Promise<void> {
  await page.getByTestId('receipt-photos-input').setInputFiles({ name: '验收.png', mimeType: 'image/png', buffer: Buffer.from(RECEIPT_PNG, 'base64') });
  await page.getByTestId('receipt-photos').locator('..').locator('img').first().waitFor();
}

/** 收货单页面上每行都填货架位置（库存入库优化 2026-12-07：收货页每行必填，docs/INBOUND.md 第 2 节） */
export async function fillReceiptShelves(page: Page, shelf = 'E2E 货架'): Promise<void> {
  const inputs = page.getByTestId('receipt-shelf');
  await inputs.first().waitFor();
  for (const input of await inputs.all()) await input.fill(shelf);
}

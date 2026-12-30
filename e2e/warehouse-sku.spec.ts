// 只校验收货草稿。为两种包装准备固定的同名测试档案，不写入库存，不依赖演示库中物料的排序。
import { expect, test, type Page } from '@playwright/test';
import type { Material } from '../src/shared/inventory';
import { passPortal } from './portal';
import { swipe } from './card-reader';

async function openReceipt(page: Page, url: string) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
  await page.route(/\/api\/inventory\/materials(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const rows = (await response.json()) as Material[];
    const seed = rows.find((m) => m.code === 'M006')!;
    const base = { ...seed, name: '山泉饮用水', inventoryUnit: '瓶', purchaseUnit: '箱', location: '', formerCodes: [] };
    await route.fulfill({
      response,
      json: [
        { ...base, id: 90101, code: 'SKU810', brand: '东山', specification: '350 mL', purchaseFactorMilli: 24000, barcode: '690280100001', formerCodes: ['OLD810'] },
        { ...base, id: 90102, code: 'SKU810B', brand: '西山', specification: '550 mL', purchaseFactorMilli: 12000, barcode: '690280100002', formerCodes: ['OLD810', 'OLD550'] },
        ...Array.from({ length: 10 }, (_, i) => ({ ...base, id: 90200 + i, code: `PACK${i}`, name: `独立包装${i}`, barcode: null })),
      ],
    });
  });
  await page.goto(url);
  const picker = page.getByTestId('inbound-picker');
  await picker.scrollIntoViewIfNeeded();
  return picker;
}

test('收货按方向键选择同前缀的另一种包装，回车加入高亮项', async ({ page }) => {
  const picker = await openReceipt(page, '/purchasing/urgent/new');
  const choices = page.getByTestId('inbound-option');
  await picker.fill('PACK');
  await expect(choices).toHaveCount(10);
  for (let i = 1; i < 10; i++) await picker.press('ArrowDown');
  await expect(choices.last()).toHaveAttribute('aria-selected', 'true');
  await expect(choices.last()).toBeInViewport({ ratio: 0.95 });
  await picker.fill('SKU810');
  await expect(choices).toHaveCount(2);
  await expect(choices.first()).toContainText('1 箱 = 24 瓶');
  await expect(choices.nth(1)).toContainText('西山');
  await expect(choices.nth(1)).toContainText('550 mL');
  await expect(choices.nth(1)).toContainText('1 箱 = 12 瓶');
  await picker.press('ArrowDown');
  await expect(choices.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(picker).toHaveAttribute('aria-activedescendant', (await choices.nth(1).getAttribute('id'))!);
  await picker.press('Enter');
  await expect(page.getByTestId('receipt-place')).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: /^送达数量/ }).first()).toBeFocused();
  await expect(page.getByText('SKU810B', { exact: true })).toBeVisible();
});

test('库管入库用中文输入法选字时不会提前加行，按条码连续扫码仍可分多行', async ({ page }) => {
  const picker = await openReceipt(page, '/purchasing/urgent/new');
  await picker.fill('690280100002'.slice(1));
  await picker.press('Enter');
  await expect(page.getByTestId('receipt-place')).toHaveCount(0);
  await picker.fill('西山');
  await expect(page.getByTestId('inbound-option')).toHaveCount(1);
  await picker.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true });
  await expect(picker).toHaveValue('西山');
  await expect(page.getByTestId('receipt-place')).toHaveCount(0);
  await picker.fill('');
  await swipe(page, '690280100002');
  const qty = page.getByRole('textbox', { name: /^送达数量/ });
  await expect(qty.first()).toBeFocused();
  await qty.first().fill('3');
  await swipe(page, '690280100002');
  await expect(qty).toHaveCount(2);
  await expect(qty.nth(1)).toBeFocused();
  await expect(qty.first()).toHaveValue('3');
  await expect(page.getByText('SKU810B', { exact: true })).toHaveCount(2);
  await expect(page.getByText('690280100002', { exact: true })).toHaveCount(2);
  // 曾经查过该物品的条码，焦点回到数量框后扫原编号，应按编号带入，不沿用上次的条码。
  await picker.fill('690280100002');
  await qty.nth(1).focus();
  await swipe(page, 'OLD550');
  await expect(qty.nth(2)).toBeFocused();
  await expect(page.getByText('SKU810B', { exact: true })).toHaveCount(3);
  await expect(page.getByText('690280100002', { exact: true })).toHaveCount(2);
});

test('同名或原编号重叠时不自动加入首行，核对后点选可保留实际编号', async ({ page }) => {
  const picker = await openReceipt(page, '/purchasing/urgent/new');
  await page.setViewportSize({ width: 360, height: 800 });
  await picker.scrollIntoViewIfNeeded();
  const choices = page.getByTestId('inbound-option');
  await picker.fill('山泉');
  await picker.press('Enter');
  await expect(choices).toHaveCount(2);
  await expect(page.getByTestId('receipt-place')).toHaveCount(0);
  await picker.fill('');
  await swipe(page, 'OLD810');
  await expect(choices.nth(1)).toContainText('原编号 OLD810');
  await expect(page.getByTestId('receipt-place')).toHaveCount(0);
  await expect(choices.nth(1)).toBeInViewport({ ratio: 0.95 });
  expect(await choices.nth(1).evaluate((option) => option.scrollWidth <= option.clientWidth)).toBe(true);
  await choices.nth(1).click();
  await expect(page.getByText('SKU810B', { exact: true })).toBeVisible();
  await expect(page.getByText('690280100002', { exact: true })).toHaveCount(0);
});

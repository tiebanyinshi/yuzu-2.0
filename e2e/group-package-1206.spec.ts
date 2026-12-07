// 1206-10（店主 2026-12-06）团队套餐清单：在「团队预订 → 套餐」里加门票、加项目、改数量，底部合计就是每人套餐价；
// 保存后列表写明「含 …」，建预订时选这个套餐，预订弹窗写明每人价与清单。数据库一半在 tests/group-package-1206.test.ts。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { GroupPackageOptions } from '../src/shared/group-reception';
import { formatYuan } from '../src/shared/money';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

test('套餐清单：加门票、加项目、改数量，合计就是每人价；预订弹窗照着写明', async ({ page }) => {
  await login(page);
  const opts = (await (await page.request.get('/api/group-packages/options')).json()) as GroupPackageOptions;
  const ticket = opts.ticketTypes[0]!;
  // 单价项目，且名字搜出来只有它一个（搜索按名字包含找）
  const item = opts.items.find((i) => (i.prices ?? []).length === 1 && opts.items.filter((o) => o.name.includes(i.name) || o.category.includes(i.name)).length === 1)!;
  const code = `E${randomUUID().slice(0, 6)}`;

  await page.goto('/crm/group-bookings');
  await page.getByRole('radio', { name: '套餐' }).click();
  await page.getByTestId('group-package-new').click();
  await page.getByTestId('group-package-code').fill(code);
  await page.getByTestId('group-package-name').fill('清单套餐');
  // 空清单不能存
  await expect(page.getByTestId('group-package-save')).toBeDisabled();

  await page.getByTestId('group-package-add-ticket').selectOption(String(ticket.id));
  await page.getByTestId('group-package-find').fill(item.name);
  await page.getByTestId('group-package-add-item').first().click();
  // 同一个项目再点一次是数量加一，不是多一行
  await page.getByTestId('group-package-add-item').first().click();
  const lines = page.getByTestId('group-package-line');
  await expect(lines).toHaveCount(2);
  await expect(page.getByTestId('group-package-line-qty').nth(1)).toHaveValue('2');
  // 数量直接输
  await page.getByTestId('group-package-line-qty').nth(1).fill('3');
  const total = ticket.price12h! + 3 * item.price;
  await expect(page.getByTestId('group-package-total')).toHaveText(formatYuan(total));

  await page.getByTestId('group-package-save').click();
  const card = page.getByTestId('group-package-list').getByRole('button').filter({ hasText: code });
  await expect(card).toContainText(`每人 ${formatYuan(total)}`);
  await expect(card.getByTestId('group-package-lines-text')).toContainText(`${item.name} ×3`);

  // 建预订选这个套餐：弹窗写明每人价与清单
  await page.getByRole('radio', { name: '预订' }).click();
  await page.getByRole('button', { name: '新建预订' }).click();
  const pick = page.getByTestId('group-booking-package');
  await pick.selectOption({ label: `${code} · 清单套餐` });
  await expect(page.getByTestId('group-booking-quota')).toContainText(`每人 ${formatYuan(total)}`);
  await expect(page.getByTestId('group-booking-quota')).toContainText(`${item.name} ×3`);
});

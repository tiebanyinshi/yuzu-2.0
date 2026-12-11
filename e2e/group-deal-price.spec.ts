// 店主 2026-12-11 团队套餐每人优惠价与预订总价确认单（第一期，docs/GROUP_DEAL_PRICE.md）：
// 套餐里填每人优惠价 → 列表写明门市价与几折；建预订选这个套餐，成交价照优惠价带出、可以改，填保底人数与附加优惠，弹窗写预计总价；
// 列表里点「确认单」生成图片，图片的替代文字里有预计总价与附加优惠，「保存图片」下载一张 PNG；用完取消预订、停用套餐。数据库一半在 tests/group-deal-price.test.ts。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { GroupBookingSummary, GroupPackage, GroupPackageOptions } from '../src/shared/group-reception';
import { formatYuan } from '../src/shared/money';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

test('套餐优惠价 → 预订成交价、保底与预计总价 → 确认单图片', async ({ page }) => {
  await login(page);
  const opts = (await (await page.request.get('/api/group-packages/options')).json()) as GroupPackageOptions;
  const ticket = opts.ticketTypes.find((t) => (t.price12h ?? 0) >= 2000)!;
  const list = ticket.price12h!;
  const deal = list - 1000;
  const code = `Q${randomUUID().slice(0, 6)}`;
  const team = `确认单团${randomUUID().slice(0, 4)}`;

  // 套餐：只放一张门票，门市价就是它的 12 小时价
  await page.goto('/crm/group-bookings');
  await page.getByRole('radio', { name: '套餐' }).click();
  await page.getByTestId('group-package-new').click();
  await page.getByTestId('group-package-code').fill(code);
  await page.getByTestId('group-package-name').fill('优惠套餐');
  await page.getByTestId('group-package-add-ticket').selectOption(String(ticket.id));
  await expect(page.getByTestId('group-package-total')).toHaveText(formatYuan(list));
  // 高于门市价：报在字段下面，不能存
  await page.getByTestId('group-package-deal').fill(String(list / 100 + 1));
  await expect(page.getByText(`不能高于门市价 ${formatYuan(list)}`)).toBeVisible();
  await expect(page.getByTestId('group-package-save')).toBeDisabled();
  await page.getByTestId('group-package-deal').fill(String(deal / 100));
  await expect(page.getByTestId('group-package-deal-hint')).toContainText(`每人省 ${formatYuan(1000)}`);
  await page.getByTestId('group-package-save').click();
  const card = page.getByTestId('group-package-list').getByRole('button').filter({ hasText: code });
  await expect(card).toContainText(`每人 ${formatYuan(deal)}（门市价 ${formatYuan(list)}`);

  // 预订：成交价照优惠价带出（占位字），改成再便宜 5 元；保底 3 人、预计 4 人
  await page.getByRole('radio', { name: '预订' }).click();
  await page.getByRole('button', { name: '新建预订' }).click();
  await page.getByTestId('group-booking-team').fill(team);
  await page.getByTestId('group-booking-leader').fill('王总');
  await page.getByTestId('group-booking-count').fill('4');
  await page.getByTestId('group-booking-package').selectOption({ label: `${code} · 优惠套餐` });
  await expect(page.getByTestId('group-booking-deal')).toHaveValue(String(deal / 100));
  const price = deal - 500;
  await page.getByTestId('group-booking-deal').fill(String(price / 100));
  await page.getByTestId('group-booking-min').fill('5');
  await expect(page.getByText('保底人数不能多于预计人数 4')).toBeVisible();
  await page.getByTestId('group-booking-min').fill('3');
  await page.getByTestId('group-booking-extras').fill('包房 1 间，赠送\nPS5 2 小时');
  await expect(page.getByTestId('group-booking-total')).toContainText(`预计总价 ${formatYuan(price * 4)}`);
  await expect(page.getByTestId('group-booking-total')).toContainText(`最低 ${formatYuan(price * 3)}`);
  await page.getByTestId('group-booking-save').click();

  // 列表写明成交价与预计总价；确认单
  const row = page.getByTestId('group-booking-table').getByRole('row').filter({ hasText: team });
  await expect(row.getByTestId('group-row-quote')).toContainText(`预计 ${formatYuan(price * 4)}`);
  await row.getByRole('button', { name: '确认单' }).click();
  const img = page.getByTestId('group-confirm-image');
  await expect(img).toBeVisible();
  const alt = (await img.getAttribute('alt')) ?? '';
  expect(alt).toContain(`团队：${team}`);
  expect(alt).toContain(`预计总价：${formatYuan(price * 4)}（${formatYuan(price)} × 4 人）`);
  expect(alt).toContain(`最低总价：${formatYuan(price * 3)}（按保底 3 人）`);
  expect(alt).toContain('PS5 2 小时');
  expect(alt).toContain('价格已含服务费');
  // 图片真的画出来了：宽 1440（720 × 2）
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1440);
  // 「保存图片」下载的是一张 PNG（无头浏览器的 suggestedFilename 不一定认中文文件名，只核对内容）
  const download = page.waitForEvent('download');
  await page.getByTestId('group-confirm-save').click();
  const saved = await (await download).createReadStream();
  const head: Buffer = await new Promise((resolve, reject) => {
    saved.once('readable', () => resolve(saved.read(8) as Buffer));
    saved.once('error', reject);
  });
  expect(head.toString('hex')).toBe('89504e470d0a1a0a');

  // 用完恢复：取消这张预订、停用这个套餐（不留给别的用例）
  const listed = (await (await page.request.get('/api/group-bookings?all=1')).json()) as { bookings: GroupBookingSummary[] };
  const booking = listed.bookings.find((b) => b.teamName === team)!;
  const cancel = await page.request.post(`/api/group-bookings/${booking.id}/close`, { data: { clientKey: randomUUID(), action: 'cancel', reason: '浏览器用例收尾' } });
  expect(cancel.status()).toBe(200);
  const pkg = ((await (await page.request.get('/api/group-packages?all=1')).json()) as GroupPackage[]).find((p) => p.code === code)!;
  const off = await page.request.put(`/api/group-packages/${pkg.id}`, {
    data: {
      code,
      name: pkg.name,
      defaultPayMode: pkg.defaultPayMode,
      lines: (pkg.rules.lines ?? []).map((l) => ({ kind: l.kind, refId: l.refId, tier: l.tier, qty: l.qty })),
      dealPriceCents: pkg.dealPriceCents,
      note: pkg.note,
      active: false,
    },
  });
  expect(off.status()).toBe(200);
});

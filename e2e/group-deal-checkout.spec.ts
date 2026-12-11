// 团队套餐第二期（店主 2026-12-11 TD7、TD8，docs/GROUP_DEAL_PRICE.md）：收银台打开套餐团的团员，账单上门票与套餐内的那几行标「套餐内」，
// 列出「团队套餐（1 份）」按成交价；最下面大字写本人应付，转给主手牌的另列；右边小票列出套餐那一份、套餐内抵扣单列；
// 只结团员（没带主手牌）时结账前提醒写明现在还不能结。
// 数据库一半在 tests/group-deal-checkout.test.ts。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { GroupPackage, GroupPackageOptions } from '../src/shared/group-reception';
import { checkoutServiceFee } from '../src/shared/frontdesk-billing';
import { formatYuan } from '../src/shared/money';
import { passPortal } from './portal';
import { ensureShift } from './shift';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

/** 两张空闲的男宾普通柜：从空牌的后四分之一挑（收银台的用例从中间挑，不撞） */
async function freeTags(page: Page) {
  const board = (await (await page.request.get('/api/frontdesk/board')).json()) as {
    tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[];
  };
  const free = board.tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  const at = Math.floor((free.length * 3) / 4);
  return [free[at], free[at + 1]];
}

test('套餐团的团员：门票与套餐内的明细标「套餐内」、列出 1 份成交价，大字写本人应付；只结团员时提醒现在还不能结', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page);
  await ensureShift(page);
  const opts = (await (await page.request.get('/api/group-packages/options')).json()) as GroupPackageOptions;
  const ticket = opts.ticketTypes[0]!;
  const item = opts.items.find((i) => (i.prices ?? []).length === 1 && i.price >= 5000)!;
  const listTotal = ticket.price12h! + item.price;
  const deal = listTotal - 3000;
  const code = `D${randomUUID().slice(0, 6)}`;
  const saved = await page.request.post('/api/group-packages', {
    data: {
      code,
      name: '成交价套餐',
      defaultPayMode: 'partial_self',
      lines: [
        { kind: 'ticket', refId: ticket.id, qty: 1 },
        { kind: 'item', refId: item.id, qty: 1 },
      ],
      dealPriceCents: deal,
    },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  const pkg = ((await saved.json()) as GroupPackage[]).find((p) => p.code === code)!;
  const today = ((await (await page.request.get('/api/group-bookings')).json()) as { date: string }).date;
  const team = `成交价团${code}`;
  const booking = await page.request.post('/api/group-bookings', {
    data: { clientKey: randomUUID(), businessDate: today, teamName: team, leaderName: '负责人', expectedCount: 2, minCount: 2, packageId: pkg.id, payMode: 'partial_self' },
  });
  expect(booking.status(), await booking.text()).toBe(200);
  const [masterTag, memberTag] = await freeTags(page);
  expect(masterTag && memberTag).toBeTruthy();
  const checkin = await page.request.post('/api/frontdesk/checkins', {
    data: { clientKey: randomUUID(), guests: [masterTag, memberTag].map((tagCode) => ({ tagCode, zone: 'male' })), groupBookingId: ((await booking.json()) as { id: number }).id },
  });
  expect(checkin.status(), await checkin.text()).toBe(201);
  const visits = ((await checkin.json()) as { visits: { id: number; tagCode: string }[] }).visits;
  const member = visits.find((v) => v.tagCode === memberTag)!;
  const master = visits.find((v) => v.tagCode === masterTag)!;
  // 团员点了两份：一份在套餐内，一份超出、自付
  const charge = await page.request.post(`/api/frontdesk/visits/${member.id}/charges`, { data: { clientKey: randomUUID(), lines: [{ itemId: item.id, quantity: 2 }], expectedTotal: 2 * item.price } });
  expect(charge.status(), await charge.text()).toBe(200);

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await expect(page.getByTestId('desk-stats')).toBeVisible();
  await page.keyboard.type(memberTag!, { delay: 60 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(memberTag!);

  await expect(page.getByTestId('bill-ticket-deal')).toHaveText('套餐内');
  await expect(page.getByTestId(/^line-\d+-deal$/)).toHaveText('部分套餐内');
  await expect(page.getByTestId('bill-deal')).toContainText('团队套餐（1 份，成交价含服务费）');
  await expect(page.getByTestId('bill-deal')).toContainText(formatYuan(deal));
  const selfDue = page.getByTestId('team-self-due');
  await expect(selfDue).toContainText('本人应付');
  await expect(selfDue).toContainText(formatYuan(item.price));
  await expect(selfDue).toContainText(`转给主手牌 ${masterTag}`);
  await expect(selfDue).toContainText(formatYuan(deal));
  // 右边的预结小票：列出 1 份成交价，套餐内抵掉的单列，不算进单项优惠
  await expect(page.getByTestId(`receipt-deal-${memberTag}`)).toContainText(formatYuan(deal));
  await expect(page.getByTestId('receipt-ticket-deal')).toContainText('套餐内');
  await expect(page.getByTestId('receipt-deal-covered')).toContainText(formatYuan(ticket.price12h! + item.price));
  const notice = page.getByTestId('checkout-group-deal');
  await expect(notice).toContainText('团队套餐：现在还不能结');
  await expect(notice).toContainText(masterTag!);

  // 收尾：主手牌带上团员一起结（照核对收现金），不留在店的牌给别的用例
  const p = (await (await page.request.get(`/api/frontdesk/checkout-preview?ids=${master.id},${member.id}`)).json()) as CheckoutPreview;
  expect(p.groupDeals?.[0]?.blockers ?? []).toEqual([]);
  expect(p.visits.find((v) => v.visitId === member.id)!.deal!.price).toBe(deal);
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  const fee = p.serviceFee ? checkoutServiceFee(p.serviceFee, [{ method: 'cash', amount: due }]).amount : 0;
  const pay = due + fee;
  const settled = await page.request.post('/api/frontdesk/checkouts', {
    data: { clientKey: randomUUID(), visitIds: [master.id, member.id], expectedTotal: p.totalAmount + fee, expectedLineDiscount: p.lineDiscountAmount, payments: [{ method: 'cash', amount: pay }] },
  });
  expect(settled.status(), await settled.text()).toBe(200);
  const off = await page.request.put(`/api/group-packages/${pkg.id}`, {
    data: {
      code,
      name: pkg.name,
      defaultPayMode: pkg.defaultPayMode,
      lines: (pkg.rules.lines ?? []).map((l) => ({ kind: l.kind, refId: l.refId, tier: l.tier, qty: l.qty })),
      dealPriceCents: deal,
      note: pkg.note,
      active: false,
    },
  });
  expect(off.status()).toBe(200);
});

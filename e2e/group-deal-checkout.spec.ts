// 团队套餐第二期（店主 2026-12-11 TD7、TD8，docs/GROUP_DEAL_PRICE.md）：收银台打开套餐团的团员，账单上门票与套餐内的那几行标「套餐内」，
// 列出「团队套餐（1 份）」按成交价；最下面大字写本人应付，转给主手牌的另列；右边小票列出套餐那一份、套餐内抵扣单列；
// 只勾了团员（没带主手牌）是团员离场（店主 2026-12-12 CX78、CX82）：结账区写这次收的、本人应付与转给主手牌，不再写「现在还不能结」；
// 焦点停在主手牌上、勾的是团员时按 F12 也照勾选办团员离场（店主截图那一单）；团员照普通买单收完，中栏不冒「现在还不能结」（CX89）。
// 数据库一半在 tests/group-deal-checkout.test.ts。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { GroupPackage, GroupPackageOptions, TeamLeavePlan } from '../src/shared/group-reception';
import { checkoutServiceFee } from '../src/shared/frontdesk-billing';
import { formatYuan } from '../src/shared/money';
import { loginThroughPortal as login } from './portal';
import { ensureShift } from './shift';

/** 勾的几张此刻的离场核对（与收银台结账区同一个接口） */
async function leavePlan(page: Page, ids: number[]) {
  const r = await page.request.get(`/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`);
  expect(r.status(), await r.text()).toBe(200);
  return ((await r.json()) as { plan: TeamLeavePlan }).plan;
}

/** 左栏勾 / 不勾一张：点外面那层 label（平板、手机上 label 的触控区盖在勾选框上，直接点框会被挡住；收银员点的也是这一层） */
async function tick(page: Page, tag: string) {
  await page.getByTestId(`team-check-${tag}`).locator('..').click();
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

test('套餐团的团员：门票与套餐内的明细标「套餐内」、列出 1 份成交价，大字写本人应付；只勾了团员按勾选办团员离场', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const opts = (await (await page.request.get('/api/group-packages/options')).json()) as GroupPackageOptions;
  const ticket = opts.ticketTypes[0]!;
  // 前台直接能挂的项目（不要技师）：同一条通道里别的用例建的要技师的项目（如 frontline-rooms 的「E2E前端线加钟刮痧」）排在演示项目前面，不能挑它（PR 514 CI）
  const needsTech = new Set(
    ((await (await page.request.get('/api/catalog')).json()) as { items: { id: number; technicianRequired?: boolean }[] }).items.filter((i) => i.technicianRequired).map((i) => i.id),
  );
  const item = opts.items.find((i) => !needsTech.has(i.id) && (i.prices ?? []).length === 1 && i.price >= 5000)!;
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
  // CX94：本人应付 = 套餐外自己付的 + 这部分的服务费（演示库收不收服务费都对）
  const plan = await leavePlan(page, [member.id]);
  expect(plan.selfAmount - (plan.splits[0]!.selfFee ?? 0)).toBe(item.price);
  const selfDue = page.getByTestId('team-self-due');
  await expect(selfDue).toContainText('本人应付');
  await expect(selfDue).toContainText(formatYuan(plan.selfAmount));
  await expect(selfDue).toContainText(`转给主手牌 ${masterTag}`);
  await expect(selfDue).toContainText(formatYuan(deal));
  // 右边的预结小票：列出 1 份成交价（套餐内抵掉的单列在合计里，勾上主手牌整团结时看，见下面）
  await expect(page.getByTestId(`receipt-deal-${memberTag}`)).toContainText(formatYuan(deal));
  await expect(page.getByTestId('receipt-ticket-deal')).toContainText('套餐内');
  // CX78、CX82：只勾了团员是团员离场——结账区大字写这次收的（套餐外自付的），下面写本人应付与转给主手牌；小票换成离场的清单；
  // 套餐的提醒不再写「现在还不能结」，结账区也不出 TD8 的红字
  expect(plan.splits.map((s) => s.tagCode)).toEqual([memberTag]);
  expect(plan.masterAmount).toBe(deal);
  const split = page.getByTestId('checkout-leave-split');
  await expect(split).toContainText(`本人应付 ${formatYuan(plan.selfAmount)}`);
  await expect(split).toContainText(`转给主手牌 ${masterTag} ${formatYuan(deal)}`);
  await expect(page.getByTestId('checkout-due')).toContainText(formatYuan(plan.needPrepay));
  await expect(page.getByTestId(`receipt-leave-${memberTag}`)).toContainText(formatYuan(plan.selfAmount));
  await expect(page.getByTestId('checkout-area')).not.toContainText('把主手牌');
  await expect(page.getByText('团队套餐：现在还不能结')).toHaveCount(0);
  // CX89：大按钮和普通买单一样写「结账」，收多少看大字
  await expect(page.getByTestId('checkout-start')).toContainText('结账');
  await expect(page.getByTestId('checkout-start')).not.toContainText('先走');
  // 店主截图那一单：焦点换到主手牌（点左栏，不算滴），勾的还是团员；按 F12 照勾选直接收款（不问一句），只收套餐外自付的，不被 TD8 拦
  await page.getByTestId(`team-tag-${masterTag}`).click();
  await expect(page.getByTestId('bill-tag')).toHaveText(masterTag!);
  await expect(page.getByTestId(`team-check-${masterTag}`)).not.toBeChecked();
  await expect(page.getByTestId(`team-check-${memberTag}`)).toBeChecked();
  await expect(split).toBeVisible();
  await page.keyboard.press('F12');
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(plan.needPrepay));
  const note = page.getByTestId('pay-leave-note');
  await expect(note).toContainText(`只收 ${memberTag} 自己付的`);
  await expect(note).toContainText(`挂主的 ${formatYuan(deal)} 转给主手牌 ${masterTag}`);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pay-dock')).toHaveCount(0);
  // 勾上主手牌就是整团一起结（CX79）：照常写合计，套餐内抵掉的单列、不算进单项优惠（TD7）
  await tick(page, masterTag!);
  await expect(split).toHaveCount(0);
  await expect(page.getByTestId('checkout-start')).not.toContainText('先走');
  const both = (await (await page.request.get(`/api/frontdesk/checkout-preview?ids=${master.id},${member.id}`)).json()) as CheckoutPreview;
  const covered = both.visits.reduce((n, x) => n + (x.deal?.coveredTotal ?? 0), 0);
  expect(covered).toBeGreaterThanOrEqual(ticket.price12h! + item.price);
  await expect(page.getByTestId('receipt-deal-covered')).toContainText(formatYuan(covered));

  // CX89：去掉主手牌的勾，团员照普通买单收现金结掉；收完写手牌已收回，中栏不冒「现在还不能结」（原来这时冒出来，看着像没结成）
  await tick(page, masterTag!);
  await expect(split).toBeVisible();
  await page.keyboard.press('F12');
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
  await page.getByTestId('cashier-search').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('settle-summary')).toHaveAttribute('data-ripe', 'true');
  await page.keyboard.press('Enter');
  const done = page.getByTestId('pay-done');
  await expect(done).toHaveAttribute('data-route', 'leave');
  await expect(done).toContainText(`手牌 ${memberTag} 已收回，可以发给下一位客人`);
  await expect(done).toContainText(`挂主的 ${formatYuan(deal)} 转给主手牌 ${masterTag}`);
  await expect(page.getByText('团队套餐：现在还不能结')).toHaveCount(0);
  // CX93：页头不再有「团队待结」
  await expect(page.getByTestId('team-leaves-banner')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(done).toHaveCount(0);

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

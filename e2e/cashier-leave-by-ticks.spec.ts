// 按勾选结账、几张团员一起离场（店主 2026-12-12 CX78–CX82，docs/CASHIER_REVAMP.md 第 12.7 节）：
// 只勾了两张团员（主手牌没勾）时结账区写这两张本人应付合计、转给主手牌多少；按 F12 和普通买单一样直接收款（CX89，不再问一句），
// 只收本人应付、一次收齐，两张一起离场，结账区写牌收回了；再打开主手牌：已离场的两张自动算进这次结账（勾着、写「牌已收回，可再发」「这次一起结」）。会收钱、改数据，只在门店电脑尺寸跑一次，用完整团结掉。
// CX100（店主 2026-12-18）：团员自己付的那部分收港元——敲客人给的港元，按后台汇率折、找人民币，核对以后离场；主手牌最后一起结时自动带上「预付抵扣（现金）」、只收剩下的。
// 挂账、团购券同一条：账单上登记的券只抵他自己付的，小票写抵多少；剩下的挂到协议单位、写签单人；主手牌一起结时自动带上「预付抵扣（挂账）」，应收上写两张手牌号。
// CX104（店主 2026-12-25）：会员团员按 F12，小票有「会员折扣」一行、账单上的本人应付写折后的，收的就是大字；主手牌一起结时那一行写优惠，不再打第二次。
// CX103（细节待确认）：刷会员卡——输消费密码、当场从卡里扣；主手牌一起结时自动带上「预付抵扣（会员储值）」，不再问密码、卡里余额不再动，这一笔不能改、不能去掉。
// 数据库一半在 tests/cashier-leave-by-ticks.test.ts、tests/team-leave-tenders-cx100.test.ts、team-leave-account-cx100.test.ts、team-leave-group-buy-cx100.test.ts、
// team-leave-member-discount-cx104.test.ts、team-leave-wallet-cx103.test.ts。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { hkdDue, hkdWorth } from '../src/shared/cashier-v8230';
import type { Benefit } from '../src/shared/benefits';
import type { CheckoutPreview } from '../src/shared/checkout';
import { previewPayable } from '../src/shared/checkout-payable';
import { checkoutServiceFee } from '../src/shared/frontdesk-billing';
import type { GroupPackage, GroupPackageOptions, TeamLeavePlan } from '../src/shared/group-reception';
import { formatYuan } from '../src/shared/money';
import { loginThroughPortal as login } from './portal';
import { ensureShift } from './shift';

/** 三张空闲的男宾普通柜：从空牌的八分之五处挑（套餐用例从四分之三、收银台的从中间挑，不撞） */
async function freeTags(page: Page) {
  const board = (await (await page.request.get('/api/frontdesk/board')).json()) as {
    tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[];
  };
  const free = board.tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  const at = Math.floor((free.length * 5) / 8);
  return free.slice(at, at + 3);
}

async function leavePlan(page: Page, ids: number[]) {
  const r = await page.request.get(`/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`);
  expect(r.status(), await r.text()).toBe(200);
  return ((await r.json()) as { plan: TeamLeavePlan }).plan;
}

/** 两个人的团：门票挂主手牌，团员（能带会员）自己付一项（¥30 以上）；用完把套餐停掉 */
async function pairTeam(page: Page, name: string, memberId?: number) {
  const opts = (await (await page.request.get('/api/group-packages/options')).json()) as GroupPackageOptions;
  const ticket = opts.ticketTypes[0]!;
  const item = opts.items.find((i) => (i.prices ?? []).length === 1 && i.price >= 3000)!;
  const code = `H${randomUUID().slice(0, 6)}`;
  const lines = [{ kind: 'ticket', refId: ticket.id, qty: 1 }];
  const saved = await page.request.post('/api/group-packages', { data: { code, name: '门票挂主', defaultPayMode: 'partial_self', lines } });
  expect(saved.status(), await saved.text()).toBe(200);
  const pkg = ((await saved.json()) as GroupPackage[]).find((p) => p.code === code)!;
  const today = ((await (await page.request.get('/api/group-bookings')).json()) as { date: string }).date;
  const booking = await page.request.post('/api/group-bookings', {
    data: { clientKey: randomUUID(), businessDate: today, teamName: `${name}${code}`, leaderName: '负责人', expectedCount: 2, packageId: pkg.id, payMode: 'partial_self' },
  });
  expect(booking.status(), await booking.text()).toBe(200);
  const [masterTag, aTag] = (await freeTags(page)) as [string, string, string];
  const checkin = await page.request.post('/api/frontdesk/checkins', {
    data: {
      clientKey: randomUUID(),
      guests: [
        { tagCode: masterTag, zone: 'male' },
        { tagCode: aTag, zone: 'male', ...(memberId ? { memberId } : {}) },
      ],
      groupBookingId: ((await booking.json()) as { id: number }).id,
    },
  });
  expect(checkin.status(), await checkin.text()).toBe(201);
  const visits = ((await checkin.json()) as { visits: { id: number; tagCode: string }[] }).visits;
  const idOf = (t: string) => visits.find((v) => v.tagCode === t)!.id;
  const charge = await page.request.post(`/api/frontdesk/visits/${idOf(aTag)}/charges`, { data: { clientKey: randomUUID(), lines: [{ itemId: item.id, quantity: 1 }], expectedTotal: item.price } });
  expect(charge.status(), await charge.text()).toBe(200);
  const retire = async () => {
    const off = await page.request.put(`/api/group-packages/${pkg.id}`, { data: { code, name: pkg.name, defaultPayMode: pkg.defaultPayMode, lines, note: pkg.note, active: false } });
    expect(off.status()).toBe(200);
  };
  return { masterTag, aTag, idOf, retire, item };
}

test('只勾两张团员：结账区写本人应付合计与转给主手牌，F12 一次收齐两张一起离场；再打开主手牌，离场的两张自动带上', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const opts = (await (await page.request.get('/api/group-packages/options')).json()) as GroupPackageOptions;
  const ticket = opts.ticketTypes[0]!;
  const item = opts.items.find((i) => (i.prices ?? []).length === 1 && i.price >= 3000)!;
  // 套餐只含门票：门票挂主，加的项目团员自己付
  const code = `L${randomUUID().slice(0, 6)}`;
  const saved = await page.request.post('/api/group-packages', {
    data: { code, name: '门票挂主', defaultPayMode: 'partial_self', lines: [{ kind: 'ticket', refId: ticket.id, qty: 1 }] },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  const pkg = ((await saved.json()) as GroupPackage[]).find((p) => p.code === code)!;
  const today = ((await (await page.request.get('/api/group-bookings')).json()) as { date: string }).date;
  const booking = await page.request.post('/api/group-bookings', {
    data: { clientKey: randomUUID(), businessDate: today, teamName: `一起走${code}`, leaderName: '负责人', expectedCount: 3, packageId: pkg.id, payMode: 'partial_self' },
  });
  expect(booking.status(), await booking.text()).toBe(200);
  const tags = await freeTags(page);
  expect(tags).toHaveLength(3);
  const [masterTag, aTag, bTag] = tags as [string, string, string];
  const checkin = await page.request.post('/api/frontdesk/checkins', {
    data: { clientKey: randomUUID(), guests: tags.map((tagCode) => ({ tagCode, zone: 'male' })), groupBookingId: ((await booking.json()) as { id: number }).id },
  });
  expect(checkin.status(), await checkin.text()).toBe(201);
  const visits = ((await checkin.json()) as { visits: { id: number; tagCode: string }[] }).visits;
  const idOf = (t: string) => visits.find((v) => v.tagCode === t)!.id;
  for (const t of [aTag, bTag]) {
    const charge = await page.request.post(`/api/frontdesk/visits/${idOf(t)}/charges`, { data: { clientKey: randomUUID(), lines: [{ itemId: item.id, quantity: 1 }], expectedTotal: item.price } });
    expect(charge.status(), await charge.text()).toBe(200);
  }

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await page.keyboard.type(aTag, { delay: 60 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(aTag);
  await page.getByTestId(`team-check-${bTag}`).check();
  await expect(page.getByTestId(`team-check-${masterTag}`)).not.toBeChecked();

  // CX82：结账区大字是这次收的，下面写两张本人应付合计与转给主手牌；小票每张一行
  const plan = await leavePlan(page, [idOf(aTag), idOf(bTag)]);
  expect(plan.splits.map((s) => s.tagCode)).toEqual([aTag, bTag]);
  expect(plan.needPrepay).toBeGreaterThanOrEqual(2 * item.price);
  const split = page.getByTestId('checkout-leave-split');
  await expect(split).toContainText(`本人应付 ${formatYuan(plan.selfAmount)}`);
  await expect(split).toContainText(`转给主手牌 ${masterTag} ${formatYuan(plan.masterAmount)}`);
  await expect(page.getByTestId('checkout-due')).toContainText(formatYuan(plan.needPrepay));
  for (const t of [aTag, bTag]) await expect(page.getByTestId(`receipt-leave-${t}`)).toBeVisible();
  // CX89：大按钮和普通买单一样写「结账」（收多少看大字）
  await expect(page.getByTestId('checkout-start')).toContainText('结账');
  await expect(page.getByTestId('checkout-start')).not.toContainText('先走');

  // CX89：F12 直接进收款（不问），只收两张本人应付的合计；收款方式和普通买单一样（港元、挂账、会员卡 CX100 起都能收）；人民币现金收齐、核对一下再结清
  await page.keyboard.press('F12');
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(plan.needPrepay));
  await expect(page.getByTestId('pay-leave-note')).toContainText(`只收 ${aTag}、${bTag} 自己付的`);
  await expect(page.getByTestId('pay-leave-note')).toContainText(`转给主手牌 ${masterTag}`);
  for (const m of ['wallet', 'hkd', 'account']) await expect(page.locator(`[data-testid="pay-methods"] [data-pay="${m}"]`)).toBeEnabled();
  await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
  await page.getByTestId('cashier-search').focus();
  await page.keyboard.press('Enter');
  const summary = page.getByTestId('settle-summary');
  await expect(summary).toContainText('自己付的');
  await expect(summary).toContainText(formatYuan(plan.needPrepay));
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  // 结清按钮写的也是这次收的，不是整张单的应收
  await expect(page.getByTestId('pay-go')).toContainText(`结清 ${formatYuan(plan.needPrepay)}`);
  await page.keyboard.press('Enter');
  const done = page.getByTestId('pay-done');
  await expect(done).toHaveAttribute('data-route', 'leave');
  await expect(done).toContainText(formatYuan(plan.needPrepay));
  await expect(done).toContainText(`手牌 ${aTag}、${bTag} 已收回，可以发给下一位客人`);
  await expect(done).toContainText(`转给主手牌 ${masterTag}`);
  for (const t of [aTag, bTag]) {
    const s = (await (await page.request.get(`/api/frontdesk/visits/${idOf(t)}/team-split`)).json()) as { split: { leftAt: string | null } };
    expect(s.split.leftAt, t).not.toBeNull();
  }

  // 回车下一位（同普通买单收完）
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('pay-done')).toHaveCount(0);

  // CX79：打开主手牌——已离场的两张自动算进这次结账，点它们不能取消
  await page.keyboard.type(masterTag, { delay: 60 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(masterTag);
  await expect(page.locator('[data-testid^="mate-left-"]').filter({ hasText: '这次一起结' })).toHaveCount(2);
  await expect(page.locator('[data-testid^="mate-released-"]').filter({ hasText: '牌已收回' })).toHaveCount(2);
  await expect(page.getByTestId('checkout-leave-split')).toHaveCount(0);
  await expect(page.getByTestId('checkout-start')).toHaveAttribute('data-route', 'pay');
  // 收尾：主手牌带上离场的两张一起结（照核对收现金），不留在店的牌给别的用例
  const ids = visits.map((v) => v.id);
  const p = (await (await page.request.get(`/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).json()) as CheckoutPreview;
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  const fee = p.serviceFee ? checkoutServiceFee(p.serviceFee, [{ method: 'cash', amount: due }]).amount : 0;
  const settled = await page.request.post('/api/frontdesk/checkouts', {
    data: { clientKey: randomUUID(), visitIds: ids, expectedTotal: p.totalAmount + fee, expectedLineDiscount: p.lineDiscountAmount, payments: [{ method: 'cash', amount: due + fee }] },
  });
  expect(settled.status(), await settled.text()).toBe(200);
  const off = await page.request.put(`/api/group-packages/${pkg.id}`, {
    data: { code, name: pkg.name, defaultPayMode: pkg.defaultPayMode, lines: [{ kind: 'ticket', refId: ticket.id, qty: 1 }], note: pkg.note, active: false },
  });
  expect(off.status()).toBe(200);
});

// Codex 审查 #490：全部挂主的团员自己一分不付——按 F12 进收款区写 ¥0，回车两下就结（不用登记一笔 ¥0 的现金），写「不用收钱」、牌收回
test('全部挂主的团员：只勾他按 F12，应收 ¥0，回车直接结、牌收回', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const opts = (await (await page.request.get('/api/group-packages/options')).json()) as GroupPackageOptions;
  const ticket = opts.ticketTypes[0]!;
  const item = opts.items.find((i) => (i.prices ?? []).length === 1 && i.price >= 3000)!;
  const code = `Z${randomUUID().slice(0, 6)}`;
  const saved = await page.request.post('/api/group-packages', {
    data: { code, name: '全部挂主', defaultPayMode: 'all_master', lines: [{ kind: 'ticket', refId: ticket.id, qty: 1 }] },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  const pkg = ((await saved.json()) as GroupPackage[]).find((p) => p.code === code)!;
  const today = ((await (await page.request.get('/api/group-bookings')).json()) as { date: string }).date;
  const booking = await page.request.post('/api/group-bookings', {
    data: { clientKey: randomUUID(), businessDate: today, teamName: `挂主${code}`, leaderName: '负责人', expectedCount: 3, packageId: pkg.id, payMode: 'all_master' },
  });
  expect(booking.status(), await booking.text()).toBe(200);
  const tags = await freeTags(page);
  expect(tags).toHaveLength(3);
  const [, aTag] = tags as [string, string, string];
  const checkin = await page.request.post('/api/frontdesk/checkins', {
    data: { clientKey: randomUUID(), guests: tags.map((tagCode) => ({ tagCode, zone: 'male' })), groupBookingId: ((await booking.json()) as { id: number }).id },
  });
  expect(checkin.status(), await checkin.text()).toBe(201);
  const visits = ((await checkin.json()) as { visits: { id: number; tagCode: string }[] }).visits;
  const idOf = (t: string) => visits.find((v) => v.tagCode === t)!.id;
  const charge = await page.request.post(`/api/frontdesk/visits/${idOf(aTag)}/charges`, { data: { clientKey: randomUUID(), lines: [{ itemId: item.id, quantity: 1 }], expectedTotal: item.price } });
  expect(charge.status(), await charge.text()).toBe(200);
  const plan = await leavePlan(page, [idOf(aTag)]);
  expect(plan.needPrepay).toBe(0);

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await page.keyboard.type(aTag, { delay: 60 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(aTag);
  await expect(page.getByTestId('checkout-leave-split')).toBeVisible();
  await page.keyboard.press('F12');
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(0));
  await expect(page.getByTestId('pay-go')).toContainText('确认结账');
  await page.getByTestId('cashier-search').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('settle-summary')).toHaveAttribute('data-ripe', 'true');
  await page.keyboard.press('Enter');
  const done = page.getByTestId('pay-done');
  await expect(done).toHaveAttribute('data-route', 'leave');
  await expect(done).toContainText('不用收钱');
  await expect(done).toContainText(`手牌 ${aTag} 已收回，可以发给下一位客人`);
  await page.keyboard.press('Enter');
  await expect(done).toHaveCount(0);

  // 收尾：整团结掉（已走的那张一起），不留在店的牌给别的用例
  const ids = visits.map((v) => v.id);
  const p = (await (await page.request.get(`/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).json()) as CheckoutPreview;
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  const fee = p.serviceFee ? checkoutServiceFee(p.serviceFee, [{ method: 'cash', amount: due }]).amount : 0;
  const settled = await page.request.post('/api/frontdesk/checkouts', {
    data: { clientKey: randomUUID(), visitIds: ids, expectedTotal: p.totalAmount + fee, expectedLineDiscount: p.lineDiscountAmount, payments: [{ method: 'cash', amount: due + fee }] },
  });
  expect(settled.status(), await settled.text()).toBe(200);
  const off = await page.request.put(`/api/group-packages/${pkg.id}`, {
    data: { code, name: pkg.name, defaultPayMode: pkg.defaultPayMode, lines: [{ kind: 'ticket', refId: ticket.id, qty: 1 }], note: pkg.note, active: false },
  });
  expect(off.status()).toBe(200);
});

// CX100（店主 2026-12-18「港元：汇率与找零照普通结账」）：团员结账收港元，再打开主手牌一起结
test('团员结账收港元：敲客人给的港元，找零写人民币，牌收回；主手牌一起结时自动抵、只收剩下的', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const before = ((await (await page.request.get('/api/frontdesk/rules')).json()) as { hkdRatePpm: number | null }).hkdRatePpm;
  const RATE = 920_000;
  expect((await page.request.put('/api/frontdesk/rules', { data: { hkdRatePpm: RATE } })).status()).toBe(200);
  try {
    const { masterTag, aTag, idOf, retire } = await pairTeam(page, '港元');
    const plan = await leavePlan(page, [idOf(aTag)]);
    const due = plan.collect ?? plan.needPrepay;
    // 客人给整十的港元：折下来比应收多一点，找人民币
    const given = Math.ceil(hkdDue(due, RATE) / 1000) * 1000;
    const change = hkdWorth(given, RATE) - due;
    const drawer = async () => ((await (await page.request.get('/api/shifts/current')).json()) as { shift: { summary: { hkd?: { count: number } } } }).shift.summary.hkd?.count ?? 0;
    const hkdBefore = await drawer();

    await page.goto('/crm/cashier');
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await page.keyboard.type(aTag, { delay: 60 });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('bill-tag')).toHaveText(aTag);
    await expect(page.getByTestId('checkout-leave-split')).toBeVisible();
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toBeVisible();
    await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));
    await page.locator('[data-testid="pay-methods"] [data-pay="hkd"]').click();
    const box = page.getByTestId('cashier-search');
    await box.focus();
    await page.keyboard.type(String(given / 100));
    await page.keyboard.press('Enter');
    const summary = page.getByTestId('settle-summary');
    await expect(summary).toContainText('港元');
    await expect(summary).toContainText(formatYuan(change));
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await page.keyboard.press('Enter');
    const done = page.getByTestId('pay-done');
    await expect(done).toHaveAttribute('data-route', 'leave');
    await expect(done).toContainText(formatYuan(due));
    if (change > 0) await expect(done).toContainText(`找零 ${formatYuan(change)}`);
    await expect(done).toContainText(`手牌 ${aTag} 已收回，可以发给下一位客人`);
    expect((await drawer()) - hkdBefore).toBe(1);
    await page.keyboard.press('Enter');
    await expect(done).toHaveCount(0);

    // 主手牌最后一起结：团员付过的那笔自动带上，写「预付抵扣（现金）」；剩下的收人民币现金，结清
    await page.keyboard.type(masterTag, { delay: 60 });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('bill-tag')).toHaveText(masterTag);
    await expect(page.locator('[data-testid^="mate-left-"]').filter({ hasText: '这次一起结' })).toHaveCount(1);
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-got')).toContainText('预付抵扣（现金）');
    await expect(page.getByTestId('pay-got')).toContainText(formatYuan(due));
    await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
    await box.focus();
    await page.keyboard.press('Enter');
    await expect(summary).toContainText('预付抵扣（现金）');
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-done-tag').or(page.getByTestId('pay-done-amount')).first()).toBeVisible();
    expect((await drawer()) - hkdBefore).toBe(1);
    await retire();
  } finally {
    // 汇率改回原来的，不影响别的用例
    expect((await page.request.put('/api/frontdesk/rules', { data: { hkdRatePpm: before } })).status()).toBe(200);
  }
});

// CX100（店主 2026-12-18「团购券：只抵这位团员自己付的部分」「挂账：挂到协议单位，账上记团员的手牌号与团队主手牌」）
test('团员结账用团购券、挂账：券只抵自己付的，剩下的挂到协议单位；主手牌一起结时自动带上、转成应收', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const { masterTag, aTag, idOf, retire } = await pairTeam(page, '挂账');
  const unitCode = `TL${randomUUID().slice(0, 6).toUpperCase()}`;
  const unit = await page.request.post('/api/erp/receivables/accounts', { data: { code: unitCode, name: `团队挂账${unitCode}`, creditLimitCents: 10_000_000 } });
  expect(unit.status(), await unit.text()).toBe(201);
  const unitId = ((await unit.json()) as { id: number; code: string }[]).find((a) => a.code === unitCode)!.id;
  const COUPON = 2000;
  const couponCode = `TL${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
  const hold = await page.request.post(`/api/frontdesk/visits/${idOf(aTag)}/group-buys`, { data: { clientKey: randomUUID(), platform: 'meituan', code: couponCode, faceCents: COUPON } });
  expect(hold.status(), await hold.text()).toBe(200);
  const plan = await leavePlan(page, [idOf(aTag)]);
  expect(plan.groupBuyAmount).toBe(COUPON);
  const due = plan.collect ?? plan.needPrepay;
  expect(due).toBeGreaterThan(0);

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await page.keyboard.type(aTag, { delay: 60 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(aTag);
  // 小票与结账区写券抵多少；账单上那一行写只抵自己付的
  await expect(page.getByTestId(`receipt-leave-coupon-${aTag}`)).toContainText(formatYuan(COUPON));
  await expect(page.getByTestId('checkout-leave-split')).toContainText(`团购券抵 ${formatYuan(COUPON)}`);
  await expect(page.locator('[data-testid^="group-buy-"]').first()).toContainText('只抵自己付的');
  await page.keyboard.press('F12');
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));
  const box = page.getByTestId('cashier-search');
  await page.locator('[data-testid="pay-methods"] [data-pay="account"]').click();
  await box.focus();
  await page.keyboard.press('Enter');
  const ask = page.getByTestId('ask-panel');
  await expect(ask).toContainText('挂到哪个协议单位');
  await page.keyboard.type(unitCode, { delay: 40 });
  await page.keyboard.press('Enter');
  await expect(ask).toContainText('写签单人');
  await page.keyboard.type('张会计');
  await page.keyboard.press('Enter');
  const summary = page.getByTestId('settle-summary');
  await expect(summary).toContainText('挂账');
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  await page.keyboard.press('Enter');
  const done = page.getByTestId('pay-done');
  await expect(done).toHaveAttribute('data-route', 'leave');
  await expect(done).toContainText('已挂账');
  await expect(done).toContainText(formatYuan(due));
  await expect(done).toContainText(`手牌 ${aTag} 已收回，可以发给下一位客人`);
  const detail = async () =>
    (await (await page.request.get(`/api/erp/receivables/accounts/${unitId}`)).json()) as {
      account: { outstandingCents: number; heldCents: number };
      charges: { note: string; signer: string; amountCents: number }[];
    };
  // 先占额度，还没有应收
  expect(await detail()).toMatchObject({ account: { outstandingCents: 0, heldCents: due }, charges: [] });
  await page.keyboard.press('Enter');
  await expect(done).toHaveCount(0);

  // 主手牌最后一起结：挂的账与券都自动带上，剩下的收现金
  await page.keyboard.type(masterTag, { delay: 60 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(masterTag);
  await expect(page.getByTestId('receipt-deposit')).toContainText(`预付 ${formatYuan(due)} 结账时抵`);
  const coupon = page.locator('[data-testid^="group-buy-"]').first();
  await expect(coupon).toContainText('团员结账时抵的');
  await expect(coupon.getByRole('button', { name: '撤掉' })).toHaveCount(0);
  await page.keyboard.press('F12');
  await expect(page.getByTestId('pay-got')).toContainText('预付抵扣（挂账）');
  await expect(page.getByTestId('pay-got')).toContainText('团购券');
  await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
  await box.focus();
  await page.keyboard.press('Enter');
  await expect(summary).toContainText('预付抵扣（挂账）');
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('pay-done-tag').or(page.getByTestId('pay-done-amount')).first()).toBeVisible();
  expect(await detail()).toMatchObject({ account: { outstandingCents: due, heldCents: 0 }, charges: [{ signer: '张会计', amountCents: due, note: `团员 ${aTag} · 主手牌 ${masterTag}` }] });
  // 财务那边：签单人下面写着两张手牌号
  await page.goto('/erp/receivables');
  await page.getByRole('button', { name: `团队挂账${unitCode}` }).click();
  await expect(page.getByTestId('ar-account-detail')).toContainText(`团员 ${aTag} · 主手牌 ${masterTag}`);
  await retire();
});

// CX104（店主 2026-12-25「其他都按照你的来」）：团员结账也打他本人的会员折扣，只打他自己付的那几行，最后不打第二次
test('会员团员结账打会员折扣：小票写省多少，收的就是大字；主手牌一起结时那一行写优惠、不再打第二次', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  // 会员日（QY-054）这一项临时改成整张账单九折、所有会员都有；用完暂缓，不影响别的用例
  const benefit = async () => {
    const list = ((await (await page.request.get('/api/benefits')).json()) as { items: Benefit[] }).items;
    return list.find((b) => b.code === 'QY-054');
  };
  if (!(await benefit())) expect((await page.request.post('/api/benefits/import')).status()).toBe(200);
  const setStatus = async (status: 'published' | 'paused') => {
    const b = (await benefit())!;
    if (b.status === status) return;
    const r = await page.request.post(`/api/benefits/${b.id}/status`, { data: { expectedVersion: b.version, status } });
    expect(r.status(), await r.text()).toBe(200);
  };
  const b = (await benefit())!;
  const saved = await page.request.put(`/api/benefits/${b.id}`, {
    data: {
      ...b,
      expectedVersion: b.version,
      category: 'discount',
      discountTarget: 'bill',
      startGrade: 0,
      startTier: null,
      period: 'none',
      quantity: 90,
      tierQuantities: [],
      weekdays: [],
      monthDays: [],
    },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  await setStatus('published');
  try {
    const made = await page.request.post('/api/members', { data: { name: '折扣团员', phone: `195${String(Date.now()).slice(-8)}` } });
    expect(made.status(), await made.text()).toBe(201);
    const { masterTag, aTag, idOf, retire, item } = await pairTeam(page, '会员', ((await made.json()) as { id: number }).id);
    const plan = await leavePlan(page, [idOf(aTag)]);
    const off = plan.memberDiscountAmount!;
    expect(off).toBe(Math.round(item.price / 10));
    const due = plan.collect!;

    await page.goto('/crm/cashier');
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await page.keyboard.type(aTag, { delay: 60 });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('bill-tag')).toHaveText(aTag);
    // 账单底部的本人应付写折后的，下面写省了多少；小票有一行会员折扣；结账区写怎么来的
    await expect(page.getByTestId('team-self-due')).toContainText(formatYuan(plan.selfAmount - off));
    await expect(page.getByTestId('team-self-member')).toContainText(`已减会员折扣 ${formatYuan(off)}`);
    await expect(page.getByTestId(`receipt-leave-member-${aTag}`)).toContainText('9 折');
    await expect(page.getByTestId(`receipt-leave-member-${aTag}`)).toContainText(formatYuan(off));
    await expect(page.getByTestId('checkout-leave-split')).toContainText(`会员折扣省 ${formatYuan(off)}`);
    await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));

    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toBeVisible();
    await expect(page.getByTestId('pay-leave-note')).toContainText(`会员折扣省 ${formatYuan(off)}`);
    await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
    const box = page.getByTestId('cashier-search');
    await box.focus();
    await page.keyboard.press('Enter');
    const summary = page.getByTestId('settle-summary');
    await expect(summary).toContainText(formatYuan(due));
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await expect(page.getByTestId('pay-go')).toContainText(`结清 ${formatYuan(due)}`);
    await page.keyboard.press('Enter');
    const done = page.getByTestId('pay-done');
    await expect(done).toHaveAttribute('data-route', 'leave');
    await expect(done).toContainText(formatYuan(due));
    await page.keyboard.press('Enter');
    await expect(done).toHaveCount(0);

    // 主手牌最后一起结：团员那一行划掉原价写折后的，大字就是服务端核对的数；照单收现金，结清
    const ids = [idOf(masterTag), idOf(aTag)];
    const p = (await (await page.request.get(`/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).json()) as CheckoutPreview;
    const line = p.visits.find((v) => v.visitId === idOf(aTag))!.lines[0]!;
    expect(line).toMatchObject({ discount: off, discountRule: 'team_member' });
    expect(p.memberDiscounts).toEqual([]);
    await page.keyboard.type(masterTag, { delay: 60 });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('bill-tag')).toHaveText(masterTag);
    await expect(page.getByTestId(`receipt-line-${line.id}`)).toContainText('优惠');
    await expect(page.getByTestId(`receipt-line-${line.id}`)).toContainText(formatYuan(item.price - off));
    const rest = previewPayable(p).payable - due;
    await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(rest));
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-got')).toContainText('预付抵扣（现金）');
    await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
    await box.focus();
    await page.keyboard.press('Enter');
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-done-tag').or(page.getByTestId('pay-done-amount')).first()).toBeVisible();
    await retire();
  } finally {
    await setStatus('paused');
  }
});

/** 页面的全页按键在画完以后才换成新的：等这一拍过去再按，不然按到上一屏的处理上 */
const keysReady = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0))));

// CX100（店主 2026-12-18「四种都照普通结账开」）会员卡那一种，细节 CX103
test('团员结账刷会员卡：输消费密码、当场扣；主手牌一起结时自动抵、不再问密码，卡里余额不再动', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const PIN = '314159';
  const made = await page.request.post('/api/members', { data: { name: '刷卡团员', phone: `196${String(Date.now()).slice(-8)}` } });
  expect(made.status(), await made.text()).toBe(201);
  const memberId = ((await made.json()) as { id: number }).id;
  const top = await page.request.post('/api/recharges', {
    data: { idempotencyKey: randomUUID(), memberId, planId: null, paidAmount: 500_000, bonusAmount: 0, bonusMode: 'auto', paymentMethod: 'cash', paymentConfirmed: true },
  });
  expect(top.status(), await top.text()).toBe(200);
  const pin = await page.request.post(`/api/frontdesk/members/${memberId}/pay-pin`, { data: { clientKey: randomUUID(), pin: PIN, pinAgain: PIN } });
  expect(pin.status(), await pin.text()).toBe(200);
  const balance = async () => ((await (await page.request.get(`/api/members/${memberId}`)).json()) as { principalBalance: number }).principalBalance;
  const { masterTag, aTag, idOf, retire } = await pairTeam(page, '刷卡', memberId);
  const plan = await leavePlan(page, [idOf(aTag)]);
  const due = plan.collect ?? plan.needPrepay;
  expect(due).toBeGreaterThan(0);

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await page.keyboard.type(aTag, { delay: 60 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(aTag);
  await expect(page.getByTestId('checkout-leave-split')).toBeVisible();
  await page.keyboard.press('F12');
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));
  await page.locator('[data-testid="pay-methods"] [data-pay="wallet"]').click();
  const box = page.getByTestId('cashier-search');
  await box.focus();
  await page.keyboard.press('Enter');
  const summary = page.getByTestId('settle-summary');
  await expect(summary).toContainText('会员卡');
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  await page.keyboard.press('Enter');
  // 客人输消费密码以后才扣
  await expect(page.getByTestId('pay-pin')).toBeVisible();
  expect(await balance()).toBe(500_000);
  // 这一刻卡里的余额在别处变了：服务端拒绝，页面马上重取会员的余额（不等 30 秒的定时刷新），再按一次就成
  const leave = '**/api/frontdesk/visits/*/team-leave';
  await page.route(leave, (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'SPLIT_CHANGED', message: '余额刚刚有变化，请重新核对' } }) }));
  await page.getByTestId('pay-pin').fill(PIN);
  // 拒绝后全团和勾选的团员会分别重取，后者还在取时收银台不会接受回车。
  const refetched = page.waitForRequest(
    (r) => {
      const url = new URL(r.url());
      return url.pathname === '/api/frontdesk/checkout-preview' && url.searchParams.get('ids') === String(idOf(aTag));
    },
    { timeout: 5_000 },
  );
  await page.getByTestId('pay-pin-ok').click();
  await expect(page.getByText('余额刚刚有变化，请重新核对').first()).toBeVisible();
  const preview = await (await refetched).response();
  expect(preview?.status()).toBe(200);
  await preview?.finished();
  await page.unroute(leave);
  await expect(page.getByTestId('pay-pin')).toHaveCount(0);
  expect(await balance()).toBe(500_000);
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  await keysReady(page);
  await page.keyboard.press('Enter');
  await page.getByTestId('pay-pin').fill(PIN);
  await page.getByTestId('pay-pin-ok').click();
  const done = page.getByTestId('pay-done');
  await expect(done).toHaveAttribute('data-route', 'leave');
  await expect(done).toContainText('已从会员卡扣');
  await expect(done).toContainText(formatYuan(due));
  await expect(done).toContainText(`手牌 ${aTag} 已收回，可以发给下一位客人`);
  expect(await balance()).toBe(500_000 - due);
  await page.keyboard.press('Enter');
  await expect(done).toHaveCount(0);

  // 主手牌最后一起结：刷卡的那笔自动带上，写是哪位会员、离场时已扣；不能改、不能去掉；不再问密码，卡里余额不动
  await page.keyboard.type(masterTag, { delay: 60 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(masterTag);
  await expect(page.getByTestId('receipt-deposit')).toContainText(`预付 ${formatYuan(due)} 结账时抵`);
  await page.keyboard.press('F12');
  await expect(page.getByTestId('pay-got')).toContainText('预付抵扣（会员储值）');
  await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
  await box.focus();
  await page.keyboard.press('Enter');
  await expect(summary).toContainText('预付抵扣（会员储值）');
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('pay-done-tag').or(page.getByTestId('pay-done-amount')).first()).toBeVisible();
  await expect(page.getByTestId('pay-pin')).toHaveCount(0);
  expect(await balance()).toBe(500_000 - due);
  await retire();
});

/** 建一位充过值、没设消费密码的会员：收会员储值时不用输密码 */
async function walletMember(page: Page, name: string) {
  const made = await page.request.post('/api/members', { data: { name, phone: `195${String(Date.now()).slice(-8)}` } });
  expect(made.status(), await made.text()).toBe(201);
  const memberId = ((await made.json()) as { id: number }).id;
  const top = await page.request.post('/api/recharges', {
    data: { idempotencyKey: randomUUID(), memberId, planId: null, paidAmount: 500_000, bonusAmount: 0, bonusMode: 'auto', paymentMethod: 'cash', paymentConfirmed: true },
  });
  expect(top.status(), await top.text()).toBe(200);
  return memberId;
}

/** 收尾：这几张照核对收现金一起结掉，不留在店的牌给别的用例；团员离场时刷卡付的那笔照页面自动带上 */
async function settleByCash(page: Page, ids: number[]) {
  const p = (await (await page.request.get(`/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).json()) as CheckoutPreview;
  const carried = (p.deposits ?? [])
    .filter((d) => d.method === 'wallet' && d.carried)
    .map((d) => ({ method: 'wallet' as const, memberId: d.memberId, amount: d.amount, expectedSplit: d.split, depositNo: d.depositNo }));
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0) - carried.reduce((n, x) => n + x.amount, 0);
  const fee = p.serviceFee ? checkoutServiceFee(p.serviceFee, [...carried, { method: 'cash', amount: due }]).amount : 0;
  const r = await page.request.post('/api/frontdesk/checkouts', {
    data: {
      clientKey: randomUUID(),
      visitIds: ids,
      expectedTotal: p.totalAmount + fee,
      expectedLineDiscount: p.lineDiscountAmount,
      payments: [...carried, { method: 'cash', amount: due + fee }],
    },
  });
  expect(r.status(), await r.text()).toBe(200);
}

// 内测复盘，2027-01-01：不用输密码的会员储值，结清前要先查一次密码、凭证，这一下连按两下回车就发两笔；
// 钱不会收两遍（服务端拒第二笔），但办成以后又弹「没离场成」，像是没办
test.describe('会员储值收齐、连按两下回车', () => {
  /** 打开这张、会员储值收齐，核对清单停够了连按两下回车；返回发出去的那几笔 */
  async function payTwice(page: Page, code: string, leave = false) {
    const posts: string[] = [];
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname;
      if (r.method() === 'POST' && /\/team-leave$|\/frontdesk\/checkouts$/.test(path)) posts.push(path.split('/').pop()!);
    });
    await page.route('**/api/frontdesk/members/*/pay-pin', async (route) => {
      await new Promise((r) => setTimeout(r, 500));
      await route.continue();
    });
    await page.goto('/crm/cashier');
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await page.keyboard.type(code, { delay: 90 });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('bill-tag')).toHaveText(code);
    if (leave) await expect(page.getByTestId('checkout-leave-split')).toBeVisible(); // 分账取回来才能收
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toBeVisible();
    await page.locator('[data-testid="pay-methods"] [data-pay="wallet"]').click();
    await page.getByTestId('cashier-search').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('settle-summary')).toHaveAttribute('data-ripe', 'true');
    await keysReady(page);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(120);
    await page.keyboard.press('Enter');
    return posts;
  }

  test('团员离场：只发一笔，不弹「没离场成」', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await ensureShift(page);
    const { masterTag, aTag, idOf, retire } = await pairTeam(page, '连按', await walletMember(page, '连按团员'));
    try {
      const posts = await payTwice(page, aTag, true);
      await expect(page.getByTestId('pay-done')).toHaveAttribute('data-route', 'leave');
      await page.waitForTimeout(1_500);
      expect(posts).toEqual(['team-leave']);
      await expect(page.getByText('没离场成')).toHaveCount(0);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await settleByCash(page, [idOf(masterTag), idOf(aTag)]);
      await retire();
    }
  });

  test('普通结账：只发一笔，结清以后没有报错', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await ensureShift(page);
    const memberId = await walletMember(page, '连按散客');
    const [code] = (await freeTags(page)) as [string, string, string];
    const checkin = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male', memberId }] } });
    expect(checkin.status(), await checkin.text()).toBe(201);
    const id = ((await checkin.json()) as { visits: { id: number }[] }).visits[0]!.id;
    const open = async () => ((await (await page.request.get(`/api/frontdesk/visits/${id}`)).json()) as { status: string }).status === 'open';
    try {
      const posts = await payTwice(page, code);
      await expect(page.getByTestId('checkout-done')).toContainText('已结清', { timeout: 30_000 });
      await page.waitForTimeout(1_500);
      expect(posts).toEqual(['checkouts']);
      await expect(page.getByText('结账没完成').or(page.getByText('没有再结'))).toHaveCount(0);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      if (await open()) await settleByCash(page, [id]);
    }
  });
});

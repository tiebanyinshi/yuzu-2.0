// 按摩礼遇（店主 2026-12-12 至 12-13，docs/CASHIER_GIFTS.md；AY7）：收银台点「不用按摩礼遇」以后小票上的礼遇行消失、应收变回原价，
// 再在「权益」里选次卡抵按摩，照常收现金结账（#526 第 1 件）。没点「不用」就用次卡抵得礼遇那张牌的按摩会整笔拒绝，接口那一半在
// tests/massage-gift.test.ts。会收钱、卖次卡、临时打开「售次卡」：只在门店电脑跑一次。全部是合成数据。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { CountCard, CountCardType } from '../src/shared/count-cards';
import { formatYuan } from '../src/shared/money';
import { passPortal } from './portal';
import { ensureShift } from './shift';

/** 按摩单价：两次 ¥1,800，会员满 ¥1,600 得一张 */
const PRICE = 90_000;

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

async function send<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const r = await page.request[method](url, data === undefined ? undefined : { data });
  expect(r.ok(), `${method} ${url}：${await r.text()}`).toBe(true);
  return (await r.json()) as T;
}

/** 一张空闲的男宾普通柜：从空牌的十六分之十三处挑（别的收银台用例挑二分之一、八分之五、四分之三、八分之七处，不撞） */
async function freeTag(page: Page) {
  const board = await send<{ tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[] }>(page, 'get', '/api/frontdesk/board');
  const free = board.tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  return free[Math.floor((free.length * 13) / 16)] ?? null;
}

const preview = (page: Page, id: number, off = false) => send<CheckoutPreview>(page, 'get', `/api/frontdesk/checkout-preview?ids=${id}${off ? '&massageGift=off' : ''}`);

test('按摩礼遇：点「不用按摩礼遇」小票礼遇行消失、应收变回原价；再用次卡抵按摩，收现金结清', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、卖次卡、改设置：只在门店电脑尺寸跑一次');
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page);
  await ensureShift(page);

  // 准备（接口）：一项大堂按摩、抵它的 5 次卡（临时打开「售次卡」，跑完照原样关回去）、一位新会员买一张
  const suffix = randomUUID().slice(0, 6);
  const itemName = `礼遇按摩${suffix}`;
  const made = await send<{ items: { id: number; name: string }[] }>(page, 'post', '/api/items', { name: itemName, category: '大堂按摩', price: PRICE });
  const itemId = made.items.find((i) => i.name === itemName)!.id;
  const sales = (await send<{ countCardSales: boolean }>(page, 'get', '/api/settings')).countCardSales;
  let cardId: number;
  let memberId: number;
  try {
    if (!sales) await send(page, 'put', '/api/settings', { countCardSales: true });
    const typeName = `礼遇次卡${suffix}`;
    const type = (await send<CountCardType[]>(page, 'post', '/api/admin/count-card-types', { name: typeName, itemIds: [itemId], uses: 5, price: 4 * PRICE, validDays: 365 })).find(
      (t) => t.name === typeName,
    )!;
    const member = await send<{ id: number }>(page, 'post', '/api/members', { name: `礼遇会员${suffix}`, phone: `139${String(Date.now()).slice(-8)}` });
    memberId = member.id;
    const sold = await send<{ card: { id: number } }>(page, 'post', '/api/count-cards', {
      clientKey: randomUUID(),
      memberId,
      typeId: type.id,
      expectedVersion: type.version,
      expectedPrice: type.price,
      method: 'cash',
    });
    cardId = sold.card.id;
  } finally {
    if (!sales) await page.request.put('/api/settings', { data: { countCardSales: false } });
  }

  // 会员拿一张「不含餐」的裸票进场，挂两次按摩（¥1,800，满 ¥1,600）
  const tag = await freeTag(page);
  expect(tag, '有一张空闲的男宾普通柜').toBeTruthy();
  const types = await send<{ id: number; name: string; active: boolean }[]>(page, 'get', '/api/frontdesk/ticket-types');
  const bare = types.find((t) => t.name === '不含餐' && t.active);
  expect(bare, '演示数据有「不含餐」门票').toBeTruthy();
  const checkin = await send<{ visits: { id: number }[] }>(page, 'post', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: [{ tagCode: tag!, zone: 'male', ticketTypeId: bare!.id, memberId }],
  });
  const visitId = checkin.visits[0]!.id;
  await send(page, 'post', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 2 }], expectedTotal: 2 * PRICE });

  // 期望的数照核对接口：礼遇开着减一张裸票；点了「不用」不减。新会员没有会员折扣（有的话应收里还要再减，这里先核对没有）
  const on = await preview(page, visitId);
  const off = await preview(page, visitId, true);
  expect(on.memberDiscounts ?? []).toEqual([]);
  const gift = on.massageGift!.plan.total;
  expect(on.massageGift).toMatchObject({ off: false, plan: { earned: 1 } });
  expect(gift).toBeGreaterThan(0);
  expect(on.visits[0]!.ticket!.gift).toMatchObject({ amount: gift });
  expect(off.visits[0]!.ticket!.gift ?? null).toBeNull();
  const dueOn = on.totalAmount - (on.lineDiscountAmount ?? 0);
  const dueOff = off.totalAmount - (off.lineDiscountAmount ?? 0);
  expect(dueOff - dueOn).toBe(gift);

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await page.keyboard.type(tag!, { delay: 60 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(tag!);

  // 礼遇开着：条上写减了多少，小票门票那一行标「按摩礼遇」、下面一行写为什么，应收是减过的
  const bar = page.getByTestId('massage-gift-bar');
  await expect(bar).toContainText(`按摩礼遇 −${formatYuan(gift).replace(/\.00$/, '')}`);
  await expect(page.getByTestId('massage-gift-toggle')).toHaveText('不用按摩礼遇');
  await expect(page.getByTestId('receipt-ticket-gift')).toBeVisible();
  await expect(page.getByTestId(`receipt-massage-gift-${tag}`)).toBeVisible();
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(dueOn));

  // 点「不用按摩礼遇」：礼遇行没了，应收变回原价，按钮换成「恢复按摩礼遇」
  await page.getByTestId('massage-gift-toggle').click();
  await expect(bar).toContainText('这一单不用按摩礼遇');
  await expect(page.getByTestId('massage-gift-toggle')).toHaveText('恢复按摩礼遇');
  await expect(page.getByTestId('receipt-ticket-gift')).toHaveCount(0);
  await expect(page.getByTestId(`receipt-massage-gift-${tag}`)).toHaveCount(0);
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(dueOff));

  // 「权益」里选这张次卡，抵几次直接回车 = 能抵的两次；单上多一行次卡，应收再减两次按摩
  await page.keyboard.press('/');
  await page.keyboard.type('qy', { delay: 60 });
  await expect(page.getByTestId('cmd-matches')).toContainText('权益');
  await page.keyboard.press('Enter');
  const ask = page.getByTestId('ask-panel');
  await expect(ask).toContainText('这次最多抵 2 次');
  await ask.getByRole('button', { name: /次卡 · 礼遇次卡/ }).click();
  await expect(ask).toContainText('这次抵几次');
  await page.keyboard.press('Enter');
  await expect(page.getByText('用上了：礼遇次卡').first()).toBeVisible();
  const adjust = page.getByTestId('bill-adjust');
  await expect(adjust).toContainText('次卡');
  await expect(adjust).toContainText('× 2');
  const due = dueOff - 2 * PRICE;
  expect(due).toBeGreaterThan(0);
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));

  // F12 收现金，核对一下再结清
  await page.keyboard.press('F12');
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
  await page.getByTestId('cashier-search').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('settle-summary')).toHaveAttribute('data-ripe', 'true');
  await page.keyboard.press('Enter');
  const done = page.getByTestId('pay-done');
  await expect(done).toBeVisible();
  await expect(done).toContainText(formatYuan(due));

  // 库里：来访结了、次卡扣了两次
  const visit = await send<{ status: string }>(page, 'get', `/api/frontdesk/visits/${visitId}`);
  expect(visit.status).not.toBe('open');
  const cards = await send<CountCard[]>(page, 'get', `/api/members/${memberId}/count-cards`);
  expect(cards.find((c) => c.id === cardId)?.remaining).toBe(3);
});

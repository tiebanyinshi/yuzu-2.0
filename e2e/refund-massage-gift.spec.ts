// 退按摩默认扣回免掉的门票（店主 2027-01-02，JD8；docs/PENDING_DECISIONS.md）：做按摩满 ¥1,600 免一张门票，结账后把按摩全退，
// 退款区默认金额已经扣掉门票；改回全额要写原因才点得动「确认退款」；照默认退，入账的就是页面上这个数（R36）。
// 算法与服务端核对在 tests/refund-gift-unit.test.ts、tests/refund-massage-gift.test.ts，这里拦的是页面没接上。
// 会收钱、开退款单：只在门店电脑跑一次。全部是合成数据。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { CheckoutPreview } from '../src/shared/checkout';
import { formatYuan } from '../src/shared/money';
import { loginThroughPortal as login } from './portal';
import { ensureShift } from './shift';

/** 按摩单价：两次 ¥1,800，会员满 ¥1,600 得一张 */
const PRICE = 90_000;

async function send<T>(page: Page, method: 'get' | 'post', url: string, data?: unknown): Promise<T> {
  const r = await page.request[method](url, data === undefined ? undefined : { data });
  expect(r.ok(), `${method} ${url}：${await r.text()}`).toBe(true);
  return (await r.json()) as T;
}

/** 一张空闲的男宾普通柜：从空牌的十六分之十一处挑，和别的收银台用例不撞 */
async function freeTag(page: Page) {
  const board = await send<{ tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[] }>(page, 'get', '/api/frontdesk/board');
  const free = board.tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  return free[Math.floor((free.length * 11) / 16)] ?? null;
}

test('按摩免了门票以后全退按摩：默认扣回门票，改回全额要写原因，照默认退的数入账', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、开退款单：只在门店电脑尺寸跑一次');
  test.setTimeout(120_000);
  await login(page, 'linlan');
  await ensureShift(page);

  // 准备（接口）：一项大堂按摩、一位会员拿「不含餐」的裸票进场、挂两次按摩、收现金结账
  const suffix = randomUUID().slice(0, 6);
  const itemName = `退礼遇按摩${suffix}`;
  const made = await send<{ items: { id: number; name: string }[] }>(page, 'post', '/api/items', { name: itemName, category: '大堂按摩', price: PRICE });
  const itemId = made.items.find((i) => i.name === itemName)!.id;
  const member = await send<{ id: number }>(page, 'post', '/api/members', { name: `退礼遇会员${suffix}`, phone: `137${String(Date.now()).slice(-8)}` });
  const tag = await freeTag(page);
  expect(tag, '有一张空闲的男宾普通柜').toBeTruthy();
  const types = await send<{ id: number; name: string; active: boolean }[]>(page, 'get', '/api/frontdesk/ticket-types');
  const bare = types.find((t) => t.name === '不含餐' && t.active);
  expect(bare, '演示数据有「不含餐」门票').toBeTruthy();
  const checkin = await send<{ visits: { id: number }[] }>(page, 'post', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: [{ tagCode: tag!, zone: 'male', ticketTypeId: bare!.id, memberId: member.id }],
  });
  const visitId = checkin.visits[0]!.id;
  await send(page, 'post', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 2 }], expectedTotal: 2 * PRICE });
  const on = await send<CheckoutPreview>(page, 'get', `/api/frontdesk/checkout-preview?ids=${visitId}`);
  const gift = on.massageGift!.plan.total;
  expect(gift, '这一单免了一张门票').toBeGreaterThan(0);
  const checkout = await send<{ id: number }>(page, 'post', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: on.totalAmount,
    expectedLineDiscount: on.lineDiscountAmount,
    payments: [{ method: 'cash', amount: on.totalAmount - (on.lineDiscountAmount ?? 0) }],
    discountReason: '',
  });
  const full = 2 * PRICE;
  const back = full - gift;

  await page.goto(`/crm/cashier?resume=checkout_refund&c=${checkout.id}`);
  const dialog = page.getByRole('dialog', { name: '结账记录' });
  await dialog.getByRole('button', { name: '部分退款（开退款单）' }).click();
  const panel = dialog.getByTestId('refund-panel');
  await panel.getByTestId(`refund-item-${itemName}`).check();
  const amount = panel.getByLabel(`${itemName}退的金额`);
  const notice = panel.getByTestId('refund-gift-notice');
  const confirm = panel.getByTestId('refund-confirm');

  // 默认两份全退，金额已经扣掉门票
  await expect(amount).toHaveValue(String(back / 100));
  await expect(notice).toContainText(`已经扣回门票 ${formatYuan(gift)}`);
  await expect(panel.getByTestId('refund-gift-reason')).toHaveCount(0);
  await panel.getByLabel('退款原因', { exact: true }).fill('客人投诉按摩没做好');
  await expect(confirm).toBeEnabled();
  await expect(confirm).toContainText(formatYuan(back));

  // 改回全额 = 连门票一起送：没写原因点不动，写了才行
  await amount.fill(String(full / 100));
  await expect(notice).toContainText(`还有 ${formatYuan(gift)} 门票没扣回`);
  await expect(confirm).toBeDisabled();
  await panel.getByTestId('refund-gift-reason').fill('投诉安抚，店总同意');
  await expect(confirm).toBeEnabled();
  await expect(confirm).toContainText(formatYuan(full));

  // 改回扣掉门票的金额，照这个数退
  await amount.fill(String(back / 100));
  await expect(panel.getByTestId('refund-gift-reason')).toHaveCount(0);
  await confirm.click();
  await expect(dialog.getByTestId('refunds-list')).toContainText(formatYuan(back));

  // 库里：按摩退了两份，合计正好是页面上的数，不带「连门票送」的原因
  const after = await send<{ items: { name: string; refundedQuantity: number; refundedAmount: number }[] }>(page, 'get', `/api/frontdesk/checkouts/${checkout.id}/refund-options`);
  expect(after.items.find((i) => i.name === itemName)).toMatchObject({ refundedQuantity: 2, refundedAmount: back });
});

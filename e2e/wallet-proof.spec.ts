// 亮会员码结账（店主 2026-12-30 LM1–LM16，docs/CASHIER_REVAMP.md 第 22 节）：后台打开「储值付款要当场凭证」以后，
// 收银台用会员卡结账，按结清以后先请客人亮会员码、刷卡，换到凭证才扣。
// 浏览器验收的环境没配小程序会员码（没有 MP_CODE_SECRET），扫码那一路这里只看「写清楚改刷卡」；真正扣款走经理授权那一路
// （店主自己能给自己授权）。扫会员码、刷卡、一码一付、并发这些服务端的规矩在 tests/wallet-pay-proof.test.ts。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type Page } from '@playwright/test';
import { DEMO_PASSWORD } from '../src/server/seed';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { FrontdeskRules } from '../src/shared/frontdesk';
import { checkoutRoundOff, checkoutServiceFee, withServiceFees } from '../src/shared/frontdesk-billing';
import { formatYuan } from '../src/shared/money';
import { waivedOf } from '../src/shared/tag-deposit';
import { loginThroughPortal as login } from './portal';
import { ensureShift } from './shift';

/** 人手敲字的间隔：快于 50 毫秒的一串会被认成读卡器（同 frontline-cashier.spec.ts 的 HAND_DELAY） */
const HAND_DELAY = 90;

/** 核对清单能按了以后，再等页面把按键处理换成新的（同 cashier-away-f2.spec.ts 的 keysReady） */
const keysReady = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0))));

async function send<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const r = await page.request[method](url, data === undefined ? {} : { data });
  expect(r.ok(), `${url} → ${r.status()} ${await r.text()}`).toBe(true);
  return (await r.json()) as T;
}

/**
 * 用例动过的两样：开关原来的值、开的那张手牌。收尾放在 afterEach、另开一个请求上下文：
 * 用例超时的时候 finally 里的请求发不出去，开关留着会连累后面收储值的用例
 */
let cleanup: { walletProofRequired: boolean; visitId: number | null } | null = null;

test.afterEach(async () => {
  if (!cleanup) return;
  const { walletProofRequired, visitId } = cleanup;
  cleanup = null;
  const owner = await request.newContext({ baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080' });
  try {
    expect((await owner.post('/api/auth/login', { data: { username: 'linlan', password: DEMO_PASSWORD } })).ok()).toBe(true);
    // 开关改回原来的，不影响别的用例
    expect((await owner.put('/api/frontdesk/rules', { data: { walletProofRequired } })).status()).toBe(200);
    // 没结掉的照核对收现金结掉（服务费、自动抹零照收款区的算法，同 cashier-away-f2.spec.ts 的 settle）
    if (visitId !== null && ((await (await owner.get(`/api/frontdesk/visits/${visitId}`)).json()) as { status: string }).status === 'open') {
      const p = (await (await owner.get(`/api/frontdesk/checkout-preview?ids=${visitId}`)).json()) as CheckoutPreview;
      const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
      const pays = [{ method: 'cash', amount: due }];
      const fee = checkoutServiceFee(p.serviceFee, pays);
      const round = checkoutRoundOff(due + fee.amount, pays, withServiceFees(p.roundOff, fee.byVisit), waivedOf(p.deposits)).amount;
      const r = await owner.post('/api/frontdesk/checkouts', {
        data: {
          clientKey: randomUUID(),
          visitIds: [visitId],
          expectedTotal: p.totalAmount + fee.amount,
          expectedLineDiscount: p.lineDiscountAmount,
          payments: [{ method: 'cash', amount: due + fee.amount - round }],
        },
      });
      expect(r.status(), await r.text()).toBe(200);
    }
  } finally {
    await owner.dispose();
  }
});

test('储值付款要当场凭证：后台打开开关，收银台会员卡结账先请客人亮码；都没带的经理授权后才扣，进日报', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  cleanup = { walletProofRequired: (await send<FrontdeskRules>(page, 'get', '/api/frontdesk/rules')).walletProofRequired, visitId: null };
  const phone = `196${String(Date.now()).slice(-8)}`;
  const member = await send<{ id: number }>(page, 'post', '/api/members', { name: '亮码验收', phone });
  await send(page, 'post', '/api/recharges', {
    idempotencyKey: randomUUID(),
    memberId: member.id,
    planId: null,
    paidAmount: 500_000,
    bonusAmount: 0,
    bonusMode: 'auto',
    paymentMethod: 'cash',
    paymentConfirmed: true,
  });
  const balance = async () => (await send<{ principalBalance: number }>(page, 'get', `/api/members/${member.id}`)).principalBalance;
  const board = await send<{ tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[] }>(page, 'get', '/api/frontdesk/board');
  const free = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit).map((t) => t.code);
  // 从空牌的八分之七处挑，不和别的收银台用例撞
  const tag = free[Math.floor((free.length * 7) / 8)]!;
  const { visits } = await send<{ visits: { id: number }[] }>(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', memberId: member.id }] });
  const visitId = visits[0]!.id;
  cleanup.visitId = visitId;
  const { totalAmount: due } = await send<CheckoutPreview>(page, 'get', `/api/frontdesk/checkout-preview?ids=${visitId}`);
  const open = async () => (await send<{ status: string }>(page, 'get', `/api/frontdesk/visits/${visitId}`)).status === 'open';
  test.skip(due <= 0, '这家店入场不收门票、此刻没有应收（结账那一步走不到）');

  // 后台「手牌与前台 → 收银台」打开开关
  await page.goto('/admin/tags/rules');
  const save = page.getByTestId('cashier-rules-save');
  await expect(save).toBeEnabled();
  const toggle = page.getByTestId('rules-wallet-proof');
  if (!(await toggle.isChecked())) {
    await toggle.check();
    const put = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/frontdesk/rules');
    await save.click();
    expect((await put).status()).toBe(200);
  }
  expect((await send<FrontdeskRules>(page, 'get', '/api/frontdesk/rules')).walletProofRequired).toBe(true);

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await page.keyboard.type(tag, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(tag);
  await page.keyboard.press('F12');
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));
  await page.locator('[data-testid="pay-methods"] [data-pay="wallet"]').click();
  await page.getByTestId('cashier-search').focus();
  await page.keyboard.press('Enter');
  const summary = page.getByTestId('settle-summary');
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  await keysReady(page);
  await page.keyboard.press('Enter');

  // 按了结清：先请客人亮会员码，这时还没扣
  const input = page.getByTestId('wallet-proof-input');
  const error = page.getByTestId('wallet-proof-error');
  await expect(input).toBeFocused();
  expect(await balance()).toBe(500_000);
  // 乱敲的不认；框还在
  await input.fill('亮码');
  await page.keyboard.press('Enter');
  await expect(error).toContainText('没认出来');
  // 这个环境没配小程序会员码：扫到的码写清楚改刷卡，不叫人「再试一次」
  await input.fill(`8${String(member.id).padStart(6, '0')}000000000`);
  await page.keyboard.press('Enter');
  await expect(error).toContainText('刷会员卡');
  await expect(page.getByTestId('wallet-proof-retry')).toHaveCount(0);
  await expect(input).toBeFocused();
  // 客人不亮：不用储值，回到核对清单，没有扣
  await page.getByRole('button', { name: '不用储值' }).click();
  await expect(input).toHaveCount(0);
  await expect(page.getByText('储值没核对好，先不结')).toBeVisible();
  expect(await balance()).toBe(500_000);
  expect(await open()).toBe(true);

  // 再按结清：都没带，敲手机后 4 位（先敲错一次）→ 值班经理授权 → 后 4 位对不上，授权没用掉 → 改对了直接换到凭证、扣款
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  await keysReady(page);
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  const last4 = phone.slice(-4);
  const wrong = last4 === '0000' ? '1111' : '0000';
  await input.fill(wrong);
  await page.keyboard.press('Enter');
  const authorize = page.getByRole('dialog', { name: /^当场授权 · 没带手机和会员卡/ });
  await expect(authorize).toContainText(`手机尾号 ${wrong}`);
  const other = authorize.getByTestId('authorize-other');
  await expect(authorize.getByTestId('authorize-submit')).toBeVisible();
  if (await other.isVisible()) await other.click();
  await authorize.locator('#authorize-username').fill('linlan');
  await authorize.locator('#authorize-password').fill(DEMO_PASSWORD);
  await authorize.getByTestId('authorize-submit').click();
  await expect(error).toContainText('手机后 4 位对不上');
  expect(await balance()).toBe(500_000);
  await input.fill(last4);
  const checkout = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/frontdesk/checkouts');
  await page.keyboard.press('Enter');
  // 不再请授权一次：凭证编号随结账请求带上
  const body = (await checkout).postDataJSON() as { payments: { method: string; proofId?: string }[] };
  expect(body.payments.find((p) => p.method === 'wallet')?.proofId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.getByTestId('pay-done-amount')).toHaveText(formatYuan(due));
  expect(await balance()).toBe(500_000 - due);
  expect(await open()).toBe(false);

  // 日报敏感操作：经理授权储值付款
  const { date } = await send<{ date: string }>(page, 'get', '/api/group-bookings');
  const report = await send<{ groups: { kind: string; items: { description: string; amount: number | null }[] }[] }>(page, 'get', `/api/reports/sensitive-ops?date=${date}`);
  const items = report.groups.find((g) => g.kind === 'wallet_pay_grant')?.items ?? [];
  expect(items.some((i) => i.description.includes('亮码验收') && i.amount === due)).toBe(true);
});

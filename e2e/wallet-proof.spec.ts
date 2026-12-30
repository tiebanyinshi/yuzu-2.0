// 亮会员码结账（店主 2026-12-30 LM1–LM16，docs/CASHIER_REVAMP.md 第 22 节）：后台打开「储值付款要当场凭证」以后，
// 收银台用会员卡结账，按结清以后先请客人亮会员码、刷卡，换到凭证才扣。
// 第二批（LM12，docs/CASHIER_REVAMP.md 第 22.6 节）：选「会员卡」回车、记这一笔之前就请客人亮码，结清时不再问；手牌上还没会员的刷卡先挂上；
// 结账区直接扫到会员码也认。
// 开关默认开（LM4），浏览器验收的基线先关上（e2e/global-setup.ts）：这里自己打开、用完改回；别的能用储值收款的入口（会员工作台、桌台、
// 锁牌外出收预付、团员离场）在最后一条里各走一遍。
// 浏览器验收的环境没配小程序会员码（没有 MP_CODE_SECRET），扫码那一路这里只看「写清楚改刷卡」；真正扣款走经理授权那一路
// （店主自己能给自己授权）。扫会员码、刷卡、一码一付、并发这些服务端的规矩在 tests/wallet-pay-proof.test.ts。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type Page } from '@playwright/test';
import { DEMO_PASSWORD } from '../src/server/seed';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { TableSessionDetail, TablesAdmin } from '../src/shared/dining';
import type { FrontdeskRules } from '../src/shared/frontdesk';
import { checkoutRoundOff, checkoutServiceFee, withServiceFees } from '../src/shared/frontdesk-billing';
import type { GroupPackage, GroupPackageOptions } from '../src/shared/group-reception';
import { formatYuan } from '../src/shared/money';
import { waivedOf } from '../src/shared/tag-deposit';
import { ensureDish, ensureStation } from './dish-fixture';
import { loginThroughPortal as login } from './portal';
import { watchPreviews } from './preview-settled';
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
 * 用例动过的几样：开关原来的值、开的那张手牌、餐饮功能原来开没开（只有走桌台的那条记）。收尾放在 afterEach、另开一个请求上下文：
 * 用例超时的时候 finally 里的请求发不出去，开关留着会连累后面收储值的用例
 */
let cleanup: { walletProofRequired: boolean; visitIds: number[]; dining?: DiningSwitches } | null = null;
type DiningSwitches = { enabled: boolean; tablesEnabled: boolean };

test.afterEach(async () => {
  if (!cleanup) return;
  const { walletProofRequired, visitIds, dining } = cleanup;
  cleanup = null;
  const owner = await request.newContext({ baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080' });
  try {
    expect((await owner.post('/api/auth/login', { data: { username: 'linlan', password: DEMO_PASSWORD } })).ok()).toBe(true);
    // 开关改回原来的，不影响别的用例
    expect((await owner.put('/api/frontdesk/rules', { data: { walletProofRequired } })).status()).toBe(200);
    if (dining) expect((await owner.put('/api/admin/dining/rules', { data: dining })).status()).toBe(200);
    // 没结掉的照核对收现金结掉（服务费、自动抹零照收款区的算法，同 cashier-away-f2.spec.ts 的 settle）
    for (const visitId of visitIds) {
      if (((await (await owner.get(`/api/frontdesk/visits/${visitId}`)).json()) as { status: string }).status !== 'open') continue;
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

/** 登录、开班，记下开关原来的值（收尾改回） */
async function begin(page: Page) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  cleanup = { walletProofRequired: (await send<FrontdeskRules>(page, 'get', '/api/frontdesk/rules')).walletProofRequired, visitIds: [] };
}

/** 新建一位充了钱的会员 */
async function newMember(page: Page, name: string) {
  const phone = `196${String(Date.now()).slice(-8)}`;
  const { id } = await send<{ id: number }>(page, 'post', '/api/members', { name, phone });
  await send(page, 'post', '/api/recharges', {
    idempotencyKey: randomUUID(),
    memberId: id,
    planId: null,
    paidAmount: 500_000,
    bonusAmount: 0,
    bonusMode: 'auto',
    paymentMethod: 'cash',
    paymentConfirmed: true,
  });
  return { id, name, phone, balance: async () => (await send<{ principalBalance: number }>(page, 'get', `/api/members/${id}`)).principalBalance };
}

/** 空闲的男宾普通柜，从空牌的八分之七处起（不和别的收银台用例撞） */
async function freeTags(page: Page) {
  const board = await send<{ tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[] }>(page, 'get', '/api/frontdesk/board');
  const free = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit).map((t) => t.code);
  return free.slice(Math.floor((free.length * 7) / 8));
}

/** 挑一张空牌接待；memberId 给了就挂上这位会员 */
async function enter(page: Page, memberId?: number) {
  const tag = (await freeTags(page))[0]!;
  const { visits } = await send<{ visits: { id: number }[] }>(page, 'post', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: [{ tagCode: tag, zone: 'male', ...(memberId ? { memberId } : {}) }],
  });
  const visitId = visits[0]!.id;
  cleanup!.visitIds.push(visitId);
  const due = async () => (await send<CheckoutPreview>(page, 'get', `/api/frontdesk/checkout-preview?ids=${visitId}`)).totalAmount;
  const open = async () => (await send<{ status: string }>(page, 'get', `/api/frontdesk/visits/${visitId}`)).status === 'open';
  return { tag, visitId, due, open };
}

/** 收银台打开这张手牌、按 F12 进收款 */
async function toPay(page: Page, tag: string, due: number) {
  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await page.keyboard.type(tag, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(tag);
  await page.keyboard.press('F12');
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));
}

/** 选「会员卡」按回车（焦点放回命令栏，回车是收这一笔） */
async function payByCard(page: Page) {
  await page.locator('[data-testid="pay-methods"] [data-pay="wallet"]').click();
  await page.getByTestId('cashier-search').focus();
  await page.keyboard.press('Enter');
}

/** 都没带：敲手机后 4 位，店主当场授权（店主能给自己授权） */
async function proveByGrant(page: Page, last4: string) {
  await page.getByTestId('wallet-proof-input').fill(last4);
  await page.keyboard.press('Enter');
  const authorize = page.getByRole('dialog', { name: /^当场授权 · 没带手机和会员卡/ });
  await expect(authorize).toContainText(`手机尾号 ${last4}`);
  await expect(authorize.getByTestId('authorize-submit')).toBeVisible();
  const other = authorize.getByTestId('authorize-other');
  if (await other.isVisible()) await other.click();
  await authorize.locator('#authorize-username').fill('linlan');
  await authorize.locator('#authorize-password').fill(DEMO_PASSWORD);
  await authorize.getByTestId('authorize-submit').click();
}

test('储值付款要当场凭证：后台打开开关，收银台选会员卡回车就请客人亮码；不亮不记这一笔，经理授权后记上、结清时不再问，进日报', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await begin(page);
  const m = await newMember(page, '亮码验收');
  const v = await enter(page, m.id);
  const due = await v.due();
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

  // 选会员卡按回车：记这一笔之前就请客人亮会员码（第二批 LM12）
  await toPay(page, v.tag, due);
  await payByCard(page);
  const input = page.getByTestId('wallet-proof-input');
  const error = page.getByTestId('wallet-proof-error');
  const summary = page.getByTestId('settle-summary');
  await expect(input).toBeFocused();
  // 乱敲的不认；框还在
  await input.fill('亮码');
  await page.keyboard.press('Enter');
  await expect(error).toContainText('没认出来');
  // 这个环境没配小程序会员码：扫到的码写清楚改刷卡，不叫人「再试一次」
  await input.fill(`8${String(m.id).padStart(6, '0')}000000000`);
  await page.keyboard.press('Enter');
  await expect(error).toContainText('刷会员卡');
  await expect(page.getByTestId('wallet-proof-retry')).toHaveCount(0);
  await expect(input).toBeFocused();
  // 客人不亮：不用储值，这一笔没记、还差的没变，没有扣
  await page.getByRole('button', { name: '不用储值' }).click();
  await expect(input).toHaveCount(0);
  await expect(page.getByText('储值没核对好，这一笔没记')).toBeVisible();
  await expect(summary).toHaveCount(0);
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));
  expect(await m.balance()).toBe(500_000);

  // 再按回车：都没带，敲手机后 4 位（先敲错一次）→ 值班经理授权 → 后 4 位对不上，授权没用掉 → 改对了直接换到凭证，这一笔记上、出核对清单
  await page.getByTestId('cashier-search').focus();
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  const last4 = m.phone.slice(-4);
  await proveByGrant(page, last4 === '0000' ? '1111' : '0000');
  await expect(error).toContainText('手机后 4 位对不上');
  await input.fill(last4);
  await page.keyboard.press('Enter');
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  await expect(input).toHaveCount(0);
  expect(await m.balance()).toBe(500_000);

  // 结清是最后一步：不再请客人亮一次，凭证编号随结账请求带上
  await keysReady(page);
  const checkout = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/frontdesk/checkouts');
  await page.keyboard.press('Enter');
  const body = (await checkout).postDataJSON() as { payments: { method: string; proofId?: string }[] };
  expect(body.payments.find((p) => p.method === 'wallet')?.proofId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.getByTestId('pay-done-amount')).toHaveText(formatYuan(due));
  expect(await m.balance()).toBe(500_000 - due);
  expect(await v.open()).toBe(false);

  // 日报敏感操作：经理授权储值付款
  const { date } = await send<{ date: string }>(page, 'get', '/api/group-bookings');
  const report = await send<{ groups: { kind: string; items: { description: string; amount: number | null }[] }[] }>(page, 'get', `/api/reports/sensitive-ops?date=${date}`);
  const items = report.groups.find((g) => g.kind === 'wallet_pay_grant')?.items ?? [];
  expect(items.some((i) => i.description.includes('亮码验收') && i.amount === due)).toBe(true);
});

test('结账区直接扫到会员码：改用会员卡、拿这个码核对；手牌上还没会员的选会员卡回车先刷卡挂上，接着收不用再刷', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await begin(page);
  await send(page, 'put', '/api/frontdesk/rules', { walletProofRequired: true });
  const input = page.getByTestId('wallet-proof-input');
  const summary = page.getByTestId('settle-summary');

  await test.step('等着收款时扫码盒扫到客人的会员码：换到会员卡，框里直接拿这个码核对（这个环境没配会员码，写清楚改刷卡）', async () => {
    const m = await newMember(page, '直接扫码');
    const v = await enter(page, m.id);
    const due = await v.due();
    test.skip(due <= 0, '这家店入场不收门票、此刻没有应收（结账那一步走不到）');
    await toPay(page, v.tag, due);
    // 扫码盒：一串数字连着回车，中间不停
    await page.keyboard.type(`8${String(m.id).padStart(6, '0')}000000000`);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: '请客人亮会员码 · 直接扫码' })).toBeVisible();
    await expect(page.getByTestId('wallet-proof-error')).toContainText('刷会员卡');
    await expect(page.locator('[data-testid="pay-methods"] [data-pay="wallet"]')).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '不用储值' }).click();
    await expect(input).toHaveCount(0);
    await expect(summary).toHaveCount(0);
    expect(await m.balance()).toBe(500_000);
  });

  await test.step('手牌上还没会员：选会员卡回车先挂会员，刷的卡顺手换好凭证；账按会员重新算好再回车，不用再刷、结清也不再问', async () => {
    const m = await newMember(page, '刷卡先挂');
    const cardNo = `LM${String(Date.now()).slice(-8)}`;
    const deposit = (await send<{ rules: { memberForm: { cardDeposit: number } } }>(page, 'get', '/api/auth/me')).rules.memberForm.cardDeposit;
    await send(page, 'post', `/api/members/${m.id}/cards`, { clientKey: randomUUID(), cardNo, ...(deposit > 0 ? { deposit: { amount: deposit, method: 'cash' } } : {}) });
    const v = await enter(page);
    await toPay(page, v.tag, await v.due());
    await payByCard(page);
    const attachAsk = page.getByRole('group', { name: '用会员卡付款：先挂会员' });
    await expect(attachAsk).toBeVisible();
    // 把应收预览按住：挂上以后账还没按会员算好就按回车——写「账还在重新算」，不再问一遍挂会员、也不说没有会员
    const priced = watchPreviews(page);
    const isPreview = (url: URL) => url.pathname === '/api/frontdesk/checkout-preview';
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route(isPreview, async (route) => (await held, route.continue()));
    await page.keyboard.type(cardNo, { delay: HAND_DELAY });
    await page.keyboard.press('Enter');
    await expect(page.getByText(`会员「刷卡先挂」刷卡挂到手牌 ${v.tag}`)).toBeVisible();
    await payByCard(page);
    await expect(page.getByText('账还在重新算')).toBeVisible();
    await expect(attachAsk).toHaveCount(0);
    await expect(summary).toHaveCount(0);
    release();
    await priced(); // 账按会员重新算好了
    await page.unroute(isPreview);
    await expect(page.getByTestId('bill-member-acts')).toBeVisible();
    const due = await v.due();
    test.skip(due <= 0, '这家店会员入场不收门票、此刻没有应收（结账那一步走不到）');
    await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));
    // 手里已经有刚才刷卡换的凭证，这时扫码盒又扫到一个会员码（可能是旁边另一位客人的）：先核对这个码，
    // 不能看都不看就记到挂着的这一位头上（这个环境没配会员码，核对的结果是「改刷卡」）
    await page.getByTestId('cashier-search').focus();
    await page.keyboard.type('8999999000000000');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: '请客人亮会员码 · 刷卡先挂' })).toBeVisible();
    await expect(page.getByTestId('wallet-proof-error')).toContainText('刷会员卡');
    await expect(summary).toHaveCount(0);
    await page.getByRole('button', { name: '不用储值' }).click();
    await expect(input).toHaveCount(0);
    await expect(page.getByText('储值没核对好，这一笔没记')).toBeVisible();
    await expect(summary).toHaveCount(0);
    // 刷卡换的那张凭证还在手里：再按回车用储值收，不再请客人刷卡，直接出核对清单
    await payByCard(page);
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await expect(input).toHaveCount(0);
    await keysReady(page);
    const checkout = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/frontdesk/checkouts');
    await page.keyboard.press('Enter');
    const body = (await checkout).postDataJSON() as { payments: { method: string; proofId?: string }[] };
    expect(body.payments.find((p) => p.method === 'wallet')?.proofId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByTestId('pay-done-amount')).toHaveText(formatYuan(due));
    await expect(input).toHaveCount(0);
    expect(await m.balance()).toBe(500_000 - due);
    expect(await v.open()).toBe(false);
  });
});

test('别的能用储值收款的入口：会员工作台消费、桌台结账、锁牌外出收预付、团员结账离场，都先请客人亮码，授权换到凭证才扣', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  test.setTimeout(150_000);
  await begin(page);
  await send(page, 'put', '/api/frontdesk/rules', { walletProofRequired: true });
  const input = page.getByTestId('wallet-proof-input');
  const summary = page.getByTestId('settle-summary');
  /** 请客人亮码的框出来了、还没扣：都没带，店主授权 */
  const prove = async (m: Awaited<ReturnType<typeof newMember>>) => {
    await expect(page.getByRole('dialog', { name: `请客人亮会员码 · ${m.name}` })).toBeVisible();
    await expect(input).toBeFocused();
    expect(await m.balance()).toBe(500_000);
    await proveByGrant(page, m.phone.slice(-4));
    await expect(input).toHaveCount(0);
  };
  /** 发出去的请求里带着凭证编号 */
  const sent = (path: RegExp) => page.waitForRequest((r) => r.method() === 'POST' && path.test(new URL(r.url()).pathname));
  const PROOF = /"proofId":"[0-9a-f-]{36}"/;

  await test.step('会员工作台「消费」：确认扣款之前问；不亮的不扣，还停在核对页', async () => {
    const m = await newMember(page, '工作台亮码');
    await page.goto(`/crm?m=${m.id}`);
    await page.getByRole('button', { name: /^消费(\s|$)/ }).click();
    await page.getByRole('button', { name: /^柚子气泡水/ }).click();
    await page.getByRole('button', { name: '下一步：核对扣款' }).click();
    const confirm = page.getByRole('button', { name: /^确认扣款/ });
    await confirm.click();
    await expect(input).toBeFocused();
    await page.getByRole('button', { name: '不用储值' }).click();
    await expect(input).toHaveCount(0);
    await expect(confirm).toBeEnabled();
    expect(await m.balance()).toBe(500_000);
    const post = sent(/^\/api\/consumptions$/);
    await confirm.click();
    await prove(m);
    expect((await post).postData()).toMatch(PROOF);
    await expect(page.getByText('扣款完成')).toBeVisible();
    expect(await m.balance()).toBeLessThan(500_000);
  });

  await test.step('桌台：选会员储值以后、结账之前问', async () => {
    const TABLE = 'E2E亮码桌';
    const DISH = { name: 'E2E亮码套餐', price: 30_000 };
    // 要餐饮与桌台开着：同一条 CI 通道里排在前面的用例（dining-817）收尾会把餐饮关掉。先记下原样再打开，收尾还原
    const { enabled, tablesEnabled } = (await send<{ rules: DiningSwitches }>(page, 'get', '/api/admin/dining')).rules;
    if (!enabled || !tablesEnabled) {
      cleanup!.dining = { enabled, tablesEnabled };
      await send(page, 'put', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true });
    }
    const m = await newMember(page, '桌台亮码');
    const tablesOf = async () => (await send<TablesAdmin>(page, 'get', '/api/admin/dining/tables')).tables;
    if (!(await tablesOf()).some((t) => t.name === TABLE)) await send(page, 'post', '/api/admin/dining/tables', { name: TABLE, area: '休闲水吧区', seats: 4 });
    const tableId = (await tablesOf()).find((t) => t.name === TABLE)!.id;
    const itemId = await ensureDish(page.request, { ...DISH, stationId: await ensureStation(page.request, 'E2E亮码档口'), slot: 'restaurant:餐饮' });
    const s = await send<TableSessionDetail>(page, 'post', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2, memberId: m.id });
    await send(page, 'post', `/api/dining/tables/sessions/${s.id}/orders`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: DISH.price });
    await page.goto('/crm/dining/tables');
    await expect(page.getByTestId(`tables-tile-${TABLE}`)).toHaveAttribute('data-state', /^(open|eat|late)$/);
    await page.getByTestId('tables-input').focus();
    await page.keyboard.type(TABLE);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`tables-line-${DISH.name}`)).toBeVisible();
    await page.keyboard.press('F8');
    await page
      .getByTestId('ask-panel')
      .getByRole('button', { name: /^1\s*结账/ })
      .click();
    await page.getByRole('button', { name: `会员储值（${m.name}）` }).click();
    const post = sent(/^\/api\/dining\/tables\/.*checkout/);
    await prove(m);
    expect((await post).postData()).toMatch(PROOF);
    await expect(page.getByTestId('tables-recent')).toContainText(`${TABLE} 已结账`);
    expect(await m.balance()).toBeLessThan(500_000);
    await send(page, 'post', `/api/dining/tables/${tableId}/clear`, { clientKey: randomUUID() }); // 清台：同一个库再跑一次还能开台
  });

  /** 收银台收款区：选会员卡回车 → 亮码 → 记上、出核对清单 → 回车收 */
  const payAtDesk = async (m: Awaited<ReturnType<typeof newMember>>, path: RegExp) => {
    await payByCard(page);
    await prove(m);
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await keysReady(page);
    const post = sent(path);
    await page.keyboard.press('Enter');
    expect((await post).postData()).toMatch(PROOF);
  };
  /** 收银台打开这张手牌 */
  const openTag = async (tag: string) => {
    await page.goto('/crm/cashier');
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await page.keyboard.type(tag, { delay: HAND_DELAY });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('bill-tag')).toHaveText(tag);
  };

  await test.step('锁牌外出收预付', async () => {
    const m = await newMember(page, '外出亮码');
    const v = await enter(page, m.id);
    test.skip((await v.due()) <= 0, '这家店入场不收门票、此刻没有应收（收预付那条走不到）');
    await openTag(v.tag);
    await page.keyboard.press('F2');
    await expect(page.getByTestId('ask-panel')).toContainText('收预付');
    await keysReady(page);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-dock')).toBeVisible();
    await payAtDesk(m, /^\/api\/frontdesk\/.*away/);
    const done = page.getByTestId('pay-done');
    await expect(done).toHaveAttribute('data-route', 'away');
    await expect(done).toContainText('会员卡');
    expect(await m.balance()).toBeLessThan(500_000);
  });

  await test.step('团员结账离场', async () => {
    const m = await newMember(page, '离场亮码');
    // 套餐只含门票：门票挂主，加的一项团员自己付
    const opts = await send<GroupPackageOptions>(page, 'get', '/api/group-packages/options');
    const item = opts.items.find((i) => (i.prices ?? []).length === 1 && i.price >= 3000)!;
    const code = `L${randomUUID().slice(0, 6)}`;
    const lines = [{ kind: 'ticket', refId: opts.ticketTypes[0]!.id, qty: 1 }];
    const pkg = (await send<GroupPackage[]>(page, 'post', '/api/group-packages', { code, name: '亮码离场', defaultPayMode: 'partial_self', lines })).find((p) => p.code === code)!;
    const { date } = await send<{ date: string }>(page, 'get', '/api/group-bookings');
    const booking = await send<{ id: number }>(page, 'post', '/api/group-bookings', {
      clientKey: randomUUID(),
      businessDate: date,
      teamName: `亮码${code}`,
      leaderName: '负责人',
      expectedCount: 2,
      packageId: pkg.id,
      payMode: 'partial_self',
    });
    const [master, guest] = (await freeTags(page)) as [string, string];
    const { visits } = await send<{ visits: { id: number; tagCode: string }[] }>(page, 'post', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [
        { tagCode: master, zone: 'male' },
        { tagCode: guest, zone: 'male', memberId: m.id },
      ],
      groupBookingId: booking.id,
    });
    const idOf = (t: string) => visits.find((v) => v.tagCode === t)!.id;
    cleanup!.visitIds.push(idOf(master));
    await send(page, 'post', `/api/frontdesk/visits/${idOf(guest)}/charges`, { clientKey: randomUUID(), lines: [{ itemId: item.id, quantity: 1 }], expectedTotal: item.price });
    await openTag(guest);
    await expect(page.getByTestId('checkout-leave-split')).toBeVisible();
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toBeVisible();
    await payAtDesk(m, /^\/api\/frontdesk\/visits\/\d+\/team-leave$/);
    const done = page.getByTestId('pay-done');
    await expect(done).toHaveAttribute('data-route', 'leave');
    await expect(done).toContainText('已从会员卡扣');
    const left = await m.balance();
    expect(left).toBeLessThan(500_000);
    // 主手牌最后一起结：离场时刷的那笔自动抵，不再请客人亮码（LM3：人已经走了），卡里余额不再动
    await openTag(master);
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-got')).toContainText('预付抵扣（会员储值）');
    await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
    await page.getByTestId('cashier-search').focus();
    await page.keyboard.press('Enter');
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await keysReady(page);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-done-tag').or(page.getByTestId('pay-done-amount')).first()).toBeVisible();
    await expect(input).toHaveCount(0);
    expect(await m.balance()).toBe(left);
    await send(page, 'put', `/api/group-packages/${pkg.id}`, { code, name: pkg.name, defaultPayMode: pkg.defaultPayMode, lines, note: pkg.note, active: false });
  });
});

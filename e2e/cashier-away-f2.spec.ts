// 外出改版第一版（店主 2026-12-13 AW2–AW7，docs/CASHIER_REVAMP.md 第 16 节）：收银台打开手牌按 F2 就是外出。
// ① 一张、收预付：F2 那一问回车 → 收款区（只收这张此刻的应收，港元、挂账灰着）→ 现金收齐 → 结清汇总写「外出预付」→ 回车锁牌，
//    结账区写已外出锁牌、放在哪；中栏写「外出中 … 按 F2 解锁」；F2 → 回车解锁（AW7）。
// ② 同行两张（勾上另一张）、不收预付：F2 那一问选「不收预付，只锁牌」，两张一起锁（AW6，「几人一起外出」并进 F2）。
// ③ 第二版（AW8–AW11，docs/CASHIER_REVAMP.md 第 17 节）：交班页列外出；左栏「外出」（和「客人待处理」只开一个）；外出记录与导出；左栏点「回来」解锁。
// ④ 第三版（AW12–AW16，第 18 节）：外出满 24 小时没回来——左栏写「在店满 24 小时 · 外出未归 · 待处理」（前台体验 11 起，原「外出满 24 小时 · 待处理」）、三个按钮；锁单以后这一张不再标红；
//    结单打开手牌直接进收款，账单上写待处理。
// ⑤ #537 验收（2026-12-14）的两个 P1：微信收的外出预付结账时自动抵、不要参考号；结完一单、下一张的核对还没回来就按 F12，
//    不能按上一单的核对带出上一单的押金抵扣（拖住下一张的核对请求，去掉修复这一条会红）。
// ⑥ DL3 连着原路退几笔、中途取消（#739）：这次不结、押金都还押着；再结时填过的那一笔写明填过、空着回车沿用（cashierDeskStay.ts 记在本机的参考号），没填的照常问。
// ⑦ 会员卡（AW4，细节 AW19 待确认）：两位一起外出，一位有卡——会员卡只付他自己那张的，差的换现金；输消费密码以后才扣；回来又点了一份、
//    再外出再刷，按卡里真剩下的核对；结账时两笔都退回原卡。
// 会收钱、改数据，只在门店电脑尺寸跑一次；自己发牌，用完都结掉，不留在店的牌给别的用例。数据库一半在 tests/away-prepay-aw3.test.ts、away-prepay-wallet-aw19.test.ts。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { VisitDetail } from '../src/shared/frontdesk';
import { checkoutRoundOff, checkoutServiceFee, withServiceFees } from '../src/shared/frontdesk-billing';
import { formatYuan } from '../src/shared/money';
import { refundsByOrigin, waivedOf, type PrepayQuote } from '../src/shared/tag-deposit';
import { loginThroughPortal as login } from './portal';
import { ensureShift } from './shift';

/** 人手敲字的间隔：快于 50 毫秒的一串会被认成读卡器（同 frontline-cashier.spec.ts 的 HAND_DELAY） */
const HAND_DELAY = 90;

/** 空闲的男宾普通柜：从空牌的八分之三处挑（团员结账用例从八分之五、套餐的从四分之三、收银台的从中间挑，不撞） */
async function freeTags(page: Page, n: number) {
  const board = (await (await page.request.get('/api/frontdesk/board')).json()) as {
    tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[];
  };
  const free = board.tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  const at = Math.floor((free.length * 3) / 8);
  return free.slice(at, at + n);
}

async function checkin(page: Page, tags: string[], memberId?: number) {
  const guests = tags.map((tagCode, i) => ({ tagCode, zone: 'male', ...(memberId && i === 0 ? { memberId } : { guestLabel: 'E2E 外出' }) }));
  const r = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests } });
  expect(r.status(), await r.text()).toBe(201);
  return ((await r.json()) as { visits: { id: number; tagCode: string }[] }).visits;
}

const visitOf = async (page: Page, id: number) => (await (await page.request.get(`/api/frontdesk/visits/${id}`)).json()) as VisitDetail;

/**
 * 收尾：照核对收现金结掉（结账时自动解锁，预付照押金处理）。服务费、自动抹零照收款区的算法（seedPresetsFor）：
 * #537 验收在开了自动抹零的演示库上跑，原来只加服务费、不抹零，多收几毛被 NOT_SETTLED 拒
 */
async function settle(page: Page, ids: number[]) {
  const p = (await (await page.request.get(`/api/frontdesk/checkout-preview?ids=${ids.join(',')}`)).json()) as CheckoutPreview;
  const due = p.totalAmount - (p.lineDiscountAmount ?? 0);
  const pays = [{ method: 'cash', amount: due }];
  const fee = checkoutServiceFee(p.serviceFee, pays);
  const round = checkoutRoundOff(due + fee.amount, pays, withServiceFees(p.roundOff, fee.byVisit), waivedOf(p.deposits)).amount;
  const r = await page.request.post('/api/frontdesk/checkouts', {
    data: {
      clientKey: randomUUID(),
      visitIds: ids,
      expectedTotal: p.totalAmount + fee.amount,
      expectedLineDiscount: p.lineDiscountAmount,
      payments: [{ method: 'cash', amount: due + fee.amount - round }],
      // 收尾不抵押金、押金整笔退：手工登记的微信、支付宝、银行卡收的原路退回，登记参考号（DL3）
      ...withRefundRefs((p.deposits ?? []).filter((d) => d.status === 'held' && refundsByOrigin(d)).map((d) => ({ depositNo: d.depositNo, ref: `E2EREF${d.id}` }))),
    },
  });
  expect(r.status(), await r.text()).toBe(200);
}
const withRefundRefs = (refs: { depositNo: string; ref: string }[]) => (refs.length ? { depositRefundRefs: refs } : {});

/** 补录一位 hours 小时前进店的客人（店主能补录）：那段时间空着的牌才行，被占过的换下一张 */
/**
 * 页面上的时刻：和今天同一天（门店时区）只写「时:分」，不是同一天写「月/日 时:分」（`cashierDeskAway.ts` 的 `dayTime`）。
 * 这里照同一条规矩给出该是哪一种写法。原来一律当跨天写：「下次提醒」是入场（25 小时前）+ 48 小时 = 23 小时后，
 * 门店时间 0 点到 1 点之间跑就和今天同一天、不写日期，用例红（#639 的 CI 北京时间 0:53 跑到；外出刚锁上、跨过 0 点时同理）
 */
async function dayTimeRe(page: Page, atMs: number): Promise<string> {
  const { timezone } = (await (await page.request.get('/api/auth/me')).json()) as { timezone: string };
  const day = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(ms);
  return day(atMs) === day(Date.now()) ? String.raw`\d{2}:\d{2}` : String.raw`\d+\/\d+ \d{2}:\d{2}`;
}

async function checkinAgo(page: Page, hours: number, skip: string[]) {
  const board = (await (await page.request.get('/api/frontdesk/board')).json()) as {
    tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[];
  };
  const free = board.tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit && !skip.includes(t.code))
    .map((t) => t.code)
    .sort()
    .reverse();
  for (const code of free) {
    const at = Date.now() - hours * 3_600_000;
    const res = await page.request.post('/api/frontdesk/checkins', {
      data: {
        clientKey: randomUUID(),
        guests: [{ tagCode: code, zone: 'male', guestLabel: 'E2E 外出满 24' }],
        backfill: { slipNo: `E2E-AW12-${Date.now()}`, at: new Date(at).toISOString() },
      },
    });
    if (res.status() === 201) return { code, id: ((await res.json()) as { visits: { id: number }[] }).visits[0]!.id, at };
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('BACKFILL_TAG_BUSY');
  }
  throw new Error('没有那段时间空着的手牌');
}

async function open(page: Page, tag: string) {
  await page.keyboard.type(tag, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(tag);
}

test('F2 外出收预付：收款区现金收齐了锁牌；中栏写按 F2 解锁，F2 → 回车解锁', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const [tag] = await freeTags(page, 1);
  expect(tag).toBeTruthy();
  const [v] = await checkin(page, [tag!]);
  const quote = (await (await page.request.get(`/api/frontdesk/visits/${v!.id}/prepay-quote`)).json()) as PrepayQuote;
  const due = quote.currentDueCents;
  test.skip(due <= 0, '这家店入场不收门票、此刻没有应收（收预付那条走不到）');

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await open(page, tag!);

  // 压住 F2 的应收查询，确认连按回车、F12 都不会先开普通结账。
  const path = `**/api/frontdesk/visits/${v!.id}/prepay-quote`;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    path,
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  const quoting = page.waitForRequest(path);
  await page.keyboard.press('F2');
  try {
    await quoting;
    await page.keyboard.press('Enter');
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toHaveCount(0);
  } finally {
    release();
  }
  // AW5：F2 那一问一行写时长、放哪、应收；第一项是收预付（回车）
  const ask = page.getByTestId('ask-panel');
  await expect(ask).toContainText('外出');
  await expect(ask).toContainText(`手牌 ${tag}：不限时 · 手牌放前台 · 应收 ${formatYuan(due)}`);
  await expect(ask).toContainText(`收预付 ${formatYuan(due)}`);
  await expect(ask).toContainText('不收预付，只锁牌');
  await expect(ask).not.toContainText('会员储值收预付'); // 会员卡在收款区里收（AW19），不再单列一项
  await page.keyboard.press('Enter');

  // AW3：收款区只收这张此刻的应收；港元、挂账灰着（会员卡 AW19 起能收）；人民币现金收齐
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await expect(page.getByTestId('pay-away-note')).toContainText(`外出收预付 · ${tag} · 不限时 · 手牌放前台 · 收齐了锁牌`);
  await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(due));
  for (const m of ['hkd', 'account']) await expect(page.locator(`[data-testid="pay-methods"] [data-pay="${m}"]`)).toBeDisabled();
  await expect(page.locator('[data-testid="pay-methods"] [data-pay="wallet"]')).toBeEnabled();
  await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
  await page.getByTestId('cashier-search').focus();
  await page.keyboard.press('Enter');
  const summary = page.getByTestId('settle-summary');
  await expect(summary).toContainText('外出预付');
  await expect(summary).toHaveAttribute('data-ripe', 'true');
  await expect(page.getByTestId('pay-go')).toContainText(`收预付并锁牌 ${formatYuan(due)}`);
  await page.keyboard.press('Enter');

  // 锁好了：结账区写收了多少、锁了哪张、放在哪；问打不打保管条（Esc 不打）
  const done = page.getByTestId('pay-done');
  await expect(done).toHaveAttribute('data-route', 'away');
  await expect(done).toContainText(formatYuan(due));
  await expect(page.getByTestId('pay-done-tag')).toContainText(`手牌 ${tag} 已外出锁牌（不限时）`);
  await expect(done).toContainText('手牌放前台');
  await expect(ask).toContainText('打一张保管条？');
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  const locked = await visitOf(page, v!.id);
  expect(locked.awayLock).toMatchObject({ keepAt: '前台', lockUntil: null, deposit: { amount: due, method: 'cash', methods: ['cash'] } });

  // 回车下一位；再打开这张：中栏写外出中、按 F2 解锁（AW7）；F2 → 回车解锁
  await page.keyboard.press('Enter');
  await expect(done).toHaveCount(0);
  await open(page, tag!);
  await expect(page.getByTestId('bill-away')).toContainText('外出中，不限时，手牌放前台 · 按 F2 解锁');
  await page.keyboard.press('F2');
  await expect(ask).toContainText(`手牌 ${tag} 外出中`);
  await expect(ask).toContainText('回来了，解锁');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-away')).toHaveCount(0);
  expect((await visitOf(page, v!.id)).awayLock ?? null).toBeNull();

  await settle(page, [v!.id]);
});

// 试营业前排查（2026-12-31）：发卡台客人卡按 5 跳过来（CX30），冷打开时班次还没查完、被「正在查班次」挡掉，开过收银台的一声不吭
// （打开的这张勾上的那一拍，把刚发出去的询价当成「换了勾选」作废），都得自己再按 F2。「去处理」带来的结账（resume=checkout）同一个毛病
test('发卡台「临时外出」跳过来：班次没查完的等查完就问，手牌、班次都在手上的也问，锁着的问解锁；带着结账过来的直接进收款', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const [a, b] = (await freeTags(page, 2)) as [string, string];
  const [va] = await checkin(page, [a]);
  const [vb] = await checkin(page, [b]);
  const ask = page.getByTestId('ask-panel');
  /** 发卡台敲牌号开客人卡，按 5 */
  const goAway = async (tag: string, act: string) => {
    await page.keyboard.type(tag, { delay: HAND_DELAY });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('card-acts')).toContainText(act);
    await page.keyboard.press('5');
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await expect(page.getByTestId('bill-tag')).toHaveText(tag);
  };
  // 冷打开：压住班次，账先回来——不能说「正在查班次」就算了，查完接着问；等的时候回车、F12 不会先开普通结账
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/shifts/current', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/crm/frontdesk');
  await expect(page.getByTestId('issue-desk')).toBeVisible();
  try {
    await goAway(a, '临时外出');
    await page.keyboard.press('Enter');
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toHaveCount(0);
    await expect(ask).toHaveCount(0);
  } finally {
    release();
  }
  await expect(ask).toContainText(`手牌 ${a}：不限时 · 手牌放前台`);
  await expect(page).toHaveURL(new RegExp(`/crm/cashier\\?v=${va!.id}$`)); // 地址上的 do 去掉了，刷新不再问
  await ask.getByRole('button').filter({ hasText: '只锁牌' }).first().click();
  await expect(page.getByTestId('pay-done')).toHaveAttribute('data-route', 'away');
  await page.keyboard.press('Escape'); // 不打保管条
  await page.keyboard.press('Enter');

  // 不刷新、从侧栏回发卡台：班次、手牌都在手上，照样问得出来
  await page.locator('a[href*="/crm/frontdesk"]').first().click();
  await expect(page.getByTestId('issue-desk')).toBeVisible();
  await goAway(b, '临时外出');
  await expect(ask).toContainText(`手牌 ${b}：不限时 · 手牌放前台`);
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);

  // 锁着的那张：问解锁
  await page.locator('a[href*="/crm/frontdesk"]').first().click();
  await expect(page.getByTestId('issue-desk')).toBeVisible();
  await goAway(a, '外出返回');
  await expect(ask).toContainText(`手牌 ${a} 外出中`);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-away')).toHaveCount(0);
  expect((await visitOf(page, va!.id)).awayLock ?? null).toBeNull();

  // 手牌刚看过（账在手上），带着「去处理」的结账过来：直接在收款，不报「一张手牌都没勾」
  await page.evaluate((id) => {
    window.history.pushState({}, '', `/crm/member`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    window.history.pushState({}, '', `/crm/cashier?v=${id}&resume=checkout`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, vb!.id);
  await expect(page.getByTestId('bill-tag')).toHaveText(b);
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await page.keyboard.press('Escape');

  await settle(page, [va!.id]);
  await settle(page, [vb!.id]);
});

test('同行两张勾上按 F2「不收预付，只锁牌」：两张一起锁', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const tags = await freeTags(page, 2);
  expect(tags).toHaveLength(2);
  const [a, b] = tags as [string, string];
  const visits = await checkin(page, tags);

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await open(page, a);
  // 打开的那张默认勾着，同行的另一张勾上：F2 锁勾上的两张（AW6，照 CX78 按勾选）
  await expect(page.getByTestId(`team-check-${a}`)).toBeChecked();
  await page.getByTestId(`team-check-${b}`).check();
  await expect(page.getByTestId(`team-check-${b}`)).toBeChecked();
  await page.keyboard.press('F2');
  const ask = page.getByTestId('ask-panel');
  await expect(ask).toContainText(`2 张手牌（${a}、${b}）：不限时 · 手牌放前台`);
  // 此刻有应收的是「不收预付，只锁牌」，没有应收的第一项就是「锁牌 · 此刻没有要收的，只锁牌」
  await ask.getByRole('button').filter({ hasText: '只锁牌' }).first().click();

  const done = page.getByTestId('pay-done');
  await expect(done).toHaveAttribute('data-route', 'away');
  await expect(done).toContainText('没收预付');
  await expect(page.getByTestId('pay-done-tag')).toContainText(`手牌 ${a}、${b} 已外出锁牌`);
  await expect(ask).toContainText('打一张保管条？');
  await page.keyboard.press('Escape');
  for (const x of visits) expect((await visitOf(page, x.id)).awayLock, x.tagCode).toMatchObject({ deposit: null, keepAt: '前台' });
  await page.keyboard.press('Enter');
  await expect(done).toHaveCount(0);

  await settle(
    page,
    visits.map((x) => x.id),
  );
});

test('第二版（AW8–AW11）：交班页列着还在外出的；左栏「外出」列着、写放哪；外出记录写还锁着、能导出；左栏点「回来」解锁', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const [tag] = await freeTags(page, 1);
  expect(tag).toBeTruthy();
  const [v] = await checkin(page, [tag!]);
  const r = await page.request.post(`/api/frontdesk/visits/${v!.id}/away-lock`, { data: { clientKey: randomUUID(), minutes: null, deposit: null, keepAt: '前台抽屉 9' } });
  expect(r.status(), await r.text()).toBe(200);
  // 外出记录一把锁一行（同一张牌一天可能锁过几次，按锁认）
  const lockId = ((await r.json()) as VisitDetail).awayLock!.id;

  // AW10：交班表上列着还在外出的（牌号、放哪、预付）
  await page.goto('/crm/shift');
  await expect(page.getByTestId(`shift-away-${tag}`)).toContainText('放前台抽屉 9 · 没收预付');

  // AW8：左栏「客人待处理」（店主 2026-12-27，原来的「风险」）旁的「外出」，只开一个
  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await expect(page.getByTestId('desk-away-list')).toHaveCount(0);
  await page.getByTestId('risk-toggle').click();
  await expect(page.getByTestId('risk-toggle')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('away-toggle').click();
  await expect(page.getByTestId('away-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('risk-toggle')).toHaveAttribute('aria-pressed', 'false');
  const row = page.getByTestId(`away-row-${tag}`);
  await expect(row).toContainText('不限时 · 放前台抽屉 9');
  await expect(row).toContainText('没收预付');

  // AW11：外出记录在中栏打开，写着这一把还锁着；导出是这一天的 CSV
  await page.getByTestId('away-records-open').click();
  await expect(page.getByTestId('away-records')).toBeVisible();
  await expect(page.getByTestId(`away-record-${lockId}`)).toContainText('还锁着');
  await expect(page.getByTestId('away-records-totals')).toContainText('外出');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('away-records-export').click()]);
  const csv = (await readFile((await download.path())!)).toString('utf8');
  expect(csv).toContain('营业日,牌号,客人,锁牌时刻');
  expect(csv).toContain(`,${tag},`);
  // 文件名在响应头里（无头浏览器的 suggestedFilename 不一定认 filename*）
  const head = await page.request.get('/api/frontdesk/away-locks/history.csv');
  expect(decodeURIComponent(head.headers()['content-disposition'] ?? '')).toMatch(/外出记录_\d{4}-\d{2}-\d{2}\.csv/);
  await page.getByTestId('away-records-close').click();
  await expect(page.getByTestId('away-records')).toHaveCount(0);

  // 左栏点「回来」：问一句、回车解锁；左栏不再列它，外出记录写回来解锁
  await row.getByTestId(`away-back-${tag}`).click();
  const ask = page.getByTestId('ask-panel');
  await expect(ask).toContainText(`手牌 ${tag} 的客人回来了？`);
  await page.keyboard.press('Enter');
  await expect(row).toHaveCount(0);
  expect((await visitOf(page, v!.id)).awayLock ?? null).toBeNull();
  await page.getByTestId('away-records-open').click();
  await expect(page.getByTestId(`away-record-${lockId}`)).toContainText('回来解锁');

  await settle(page, [v!.id]);
});

test('第三版（AW12–AW16）：外出满 24 小时没回来——左栏写待处理、三个按钮；锁单以后这一张不再标红；结单打开手牌直接进收款', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const a = await checkinAgo(page, 25, []);
  const b = await checkinAgo(page, 25, [a.code]);
  const lockedAt = Date.now();
  for (const v of [a, b]) {
    const r = await page.request.post(`/api/frontdesk/visits/${v.id}/away-lock`, { data: { clientKey: randomUUID(), minutes: null, deposit: null, keepAt: '前台抽屉 7' } });
    expect(r.status(), await r.text()).toBe(200);
  }
  try {
    await page.goto('/crm/cashier');
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await expect(page.getByTestId('away-toggle')).toHaveAttribute('data-overdue', 'true');
    await page.getByTestId('away-toggle').click();
    const rowA = page.getByTestId(`away-row-${a.code}`);
    // 前台体验 11（店主 2026-12-15）：这条从入场算，改写「在店满 24 小时 · 外出未归 · 待处理」；同一行分开写外出从几点起、已外出多久，入场与在店多久，下次提醒
    await expect(page.getByTestId(`away-alert-${a.code}`)).toContainText('在店满 24 小时 · 外出未归 · 待处理');
    await expect(page.getByTestId(`away-times-${a.code}`)).toContainText(new RegExp(`外出 ${await dayTimeRe(page, lockedAt)} 起 · 已外出 \\d+分`));
    await expect(page.getByTestId(`away-stay-${a.code}`)).toContainText(/入场 \d+\/\d+ \d{2}:\d{2} · 在店 25时\d{2}分（外出也算）/);
    await expect(page.getByTestId(`away-rule-${a.code}`)).toContainText(new RegExp(`提醒：在店每满 24 小时还没回来提醒一次，下次 ${await dayTimeRe(page, a.at + 48 * 3_600_000)}（满 48 小时）`));
    // 店主三样都能做
    await expect(page.getByTestId(`away-dismiss-${a.code}`)).toBeVisible();
    await expect(page.getByTestId(`away-settle-${a.code}`)).toBeVisible();

    // 锁单：问一句、回车；这一张算处理了，不再标红、三个按钮收起；账单锁着（门票照常计时）
    await rowA.getByTestId(`away-lockbill-${a.code}`).click();
    await expect(page.getByTestId('ask-panel')).toContainText(`手牌 ${a.code} 的客人在店满 24 小时（从入场算）、外出还没回来：锁单？`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`away-ticket-${a.code}`)).toHaveCount(0);
    await expect(page.getByTestId(`away-alert-${a.code}`)).toHaveCount(0);
    const va = await visitOf(page, a.id);
    expect(va.billLock).not.toBeNull();
    expect(va.overtimeDismissedHours).toBe(24);

    // 结单：打开这张手牌直接进收款；账单抬头写待处理
    await page.getByTestId(`away-settle-${b.code}`).click();
    await expect(page.getByTestId('bill-tag')).toHaveText(b.code);
    await expect(page.getByTestId('pay-dock')).toBeVisible();
    await expect(page.getByTestId('bill-away-ticket')).toContainText('在店满 24 小时 · 外出未归 · 待处理');
    // 详情抬头与左栏那一行同一套说法
    await expect(page.getByTestId('bill-stay')).toContainText(/入场 \d+\/\d+ \d{2}:\d{2} · 在店 25时\d{2}分（外出也算）/);
    await expect(page.getByTestId('bill-away-times')).toContainText(
      new RegExp(`外出 ${await dayTimeRe(page, lockedAt)} 起 · 已外出 \\d+分 · 提醒：在店每满 24 小时还没回来提醒一次，下次 ${await dayTimeRe(page, a.at + 48 * 3_600_000)}（满 48 小时）`),
    );
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pay-dock')).toHaveCount(0);
  } finally {
    await settle(page, [a.id]);
    await settle(page, [b.id]);
  }
});

test('#537 P1：微信收的外出预付结账时自动抵、不要收款参考号，多出的原路退要退款参考号（DL3）；结完切到下一张、核对没回来就按 F12，不带上一单的押金抵扣', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const tags = await freeTags(page, 2);
  expect(tags).toHaveLength(2);
  const [a, b] = tags as [string, string];
  // 分两次发牌：两位不是同行（换的是另一组，不是同组换焦点）
  const [va] = await checkin(page, [a]);
  const [vb] = await checkin(page, [b]);
  const quote = (await (await page.request.get(`/api/frontdesk/visits/${va!.id}/prepay-quote`)).json()) as PrepayQuote;
  // 手工登记的微信预付（扫码通道没开），多收 ¥100：结账时抵到应收为止，多的原路退回、问退款参考号（DL3）
  const lock = await page.request.post(`/api/frontdesk/visits/${va!.id}/away-lock`, {
    data: { clientKey: randomUUID(), minutes: null, keepAt: '前台', deposit: { amount: quote.currentDueCents + 10_000, method: 'wechat', ref: 'E2E537WX01', kind: 'current_bill_prepay' } },
  });
  expect(lock.status(), await lock.text()).toBe(200);
  let release: () => void = () => {};
  try {
    await page.goto('/crm/cashier');
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await open(page, a);
    // P1-2：F12 自动带出预付抵扣（外出预付写「预付抵扣（微信）」，押金写「押金抵扣」），不要收款参考号，回车就结
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toContainText('预付抵扣（微信）');
    await page.getByTestId('cashier-search').focus();
    await page.keyboard.press('Enter');
    // DL3：多出的 ¥100 在商户后台原路退回，问退款参考号（小写、空格收拾好）。SY 第二批：出核对清单之前就在结账区问，答案写进清单
    const ask = page.getByTestId('checkout-area').getByTestId('ask-panel');
    await expect(ask).toContainText('原路退回');
    await expect(ask).toContainText(`（微信）多 ${formatYuan(10_000)}`);
    await expect(page.getByTestId('settle-summary')).toHaveCount(0);
    await page.keyboard.type('e2e537 rf01');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('settle-summary')).toHaveAttribute('data-ripe', 'true');
    await expect(page.getByTestId('settle-summary')).toContainText('预付抵扣（微信）');
    await expect(page.getByTestId('settle-deposit-return')).toContainText('原路退回 · 参考号 E2E537RF01');
    // 按了结清就是最后一步：不再问
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-done')).toBeVisible();
    const settled = await visitOf(page, va!.id);
    expect(settled.status).not.toBe('open');
    expect((settled.deposits ?? []).map((d) => ({ status: d.status, refundRef: d.refundRef }))).toEqual([{ status: 'refunded', refundRef: 'E2E537RF01' }]);

    // P1-1：下一位；B 的核对拖住不回，打开 B 马上按 F12——不能按 A 的核对带出 A 的押金抵扣
    const held = new Promise<void>((r) => (release = r));
    await page.route(
      (url) => url.pathname === '/api/frontdesk/checkout-preview' && url.searchParams.get('ids') === String(vb!.id),
      async (route) => {
        await held;
        await route.continue();
      },
    );
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-done')).toHaveCount(0);
    await open(page, b);
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toBeVisible();
    // 修之前这一下就按 A 的核对带出了「押金抵扣（微信）」，B 的核对回来以后也一直在（验收时放了 48 秒）
    release();
    const pb = (await (await page.request.get(`/api/frontdesk/checkout-preview?ids=${vb!.id}`)).json()) as CheckoutPreview;
    await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(pb.totalAmount - (pb.lineDiscountAmount ?? 0)));
    await expect(page.getByText(/押金抵扣|预付抵扣/)).toHaveCount(0);
    await page.keyboard.press('Escape');
  } finally {
    release();
    if ((await visitOf(page, va!.id)).status === 'open') await settle(page, [va!.id]);
    await settle(page, [vb!.id]);
  }
});

test('DL3 连着原路退几笔、中途取消（#739）：这次不结、押金都还押着；再结时填过的那一笔写明填过、空着回车沿用，没填的照常问', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const [tag] = await freeTags(page, 1);
  expect(tag).toBeTruthy();
  const [v] = await checkin(page, [tag!]);
  const quote = (await (await page.request.get(`/api/frontdesk/visits/${v!.id}/prepay-quote`)).json()) as PrepayQuote;
  // 手工登记的银行卡两笔：预付比应收多 ¥100（抵到应收为止，多的原路退），押金 ¥50（整笔原路退）——结账时问两个退款参考号
  const collect = async (amount: number, kind: string, reason: string, ref: string) => {
    const r = await page.request.post(`/api/frontdesk/visits/${v!.id}/deposits`, { data: { clientKey: randomUUID(), amount, method: 'bank_card', reason, kind, ref } });
    expect(r.status(), await r.text()).toBe(200);
  };
  await collect(quote.currentDueCents + 10_000, 'current_bill_prepay', '预付当前消费', 'E2E739PAY1');
  await collect(5_000, 'deposit', '外出留牌', 'E2E739PAY2');
  const held = async () => ((await visitOf(page, v!.id)).deposits ?? []).filter((d) => d.status === 'held');
  const deposits = await held();
  expect(deposits).toHaveLength(2);
  try {
    await page.goto('/crm/cashier');
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await open(page, tag!);
    const ask = page.getByTestId('ask-panel');
    const summary = page.getByTestId('settle-summary');
    await page.keyboard.press('F12');
    await expect(page.getByTestId('pay-dock')).toContainText('预付抵扣（银行卡）');
    await page.getByTestId('cashier-search').focus();
    await page.keyboard.press('Enter');

    // 第一笔：照常问（SY 第二批：出核对清单之前问），填好（照提示先在 POS 上退了）
    await expect(ask).toContainText('原路退回');
    await expect(ask).not.toContainText('填过参考号');
    const text = (await ask.textContent()) ?? '';
    const first = deposits.find((d) => text.includes(d.depositNo));
    expect(first, text).toBeTruthy();
    const second = deposits.find((d) => d.depositNo !== first!.depositNo)!;
    await page.keyboard.type('e2e739 rf01');
    await page.keyboard.press('Enter');
    // 第二笔问另一张；这里取消：不出核对清单、这次不结，两笔都还押着，第一笔的参考号记在本机
    await expect(ask).toContainText(second.depositNo);
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(summary).toHaveCount(0);
    await expect(page.getByTestId('pay-done')).toHaveCount(0);
    expect((await held()).map((d) => d.depositNo).sort()).toEqual(deposits.map((d) => d.depositNo).sort());
    const kept = JSON.parse((await page.evaluate(() => localStorage.getItem('yuzu.cashier.originRefunds'))) ?? '{}') as Record<string, { ref: string }>;
    expect(kept[first!.depositNo]?.ref).toBe('E2E739RF01');
    expect(kept[second.depositNo]).toBeUndefined();

    // 再结：第一笔写明填过、按多少退的，空着回车沿用（不再让人在 POS 上退第二次）；第二笔没填过，照常问
    await page.keyboard.press('Enter');
    await expect(ask).toContainText(first!.depositNo);
    await expect(ask).toContainText('这一笔填过参考号 E2E739RF01');
    await expect(ask).toContainText('空着回车沿用');
    await page.keyboard.press('Enter');
    await expect(ask).toContainText(second.depositNo);
    await expect(ask).not.toContainText('填过参考号');
    await page.keyboard.type('e2e739 rf02');
    await page.keyboard.press('Enter');
    // 两笔的退法都写进核对清单，回车结清
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await expect(page.getByTestId('settle-deposit-return')).toHaveCount(2);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-done')).toBeVisible();
    const done = await visitOf(page, v!.id);
    expect(done.status).not.toBe('open');
    const refOf = (no: string) => (done.deposits ?? []).find((d) => d.depositNo === no);
    expect(refOf(first!.depositNo)).toMatchObject({ status: 'refunded', refundRef: 'E2E739RF01' });
    expect(refOf(second.depositNo)).toMatchObject({ status: 'refunded', refundRef: 'E2E739RF02' });
  } finally {
    if ((await visitOf(page, v!.id)).status === 'open') await settle(page, [v!.id]);
  }
});

/**
 * 看到问的那一句、核对清单能按了以后，再等页面把按键处理换成新的：它在画出来以后才换（effect），紧跟着按的回车会按画之前的样子办——
 * 问话还没认、当成按了结账（人手没这么快，机器忙的时候用例会碰上）
 */
const keysReady = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0))));

test('会员卡收外出预付：只付会员自己那张的，差的换现金；输消费密码以后才扣，结账时退回原卡', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await login(page, 'linlan');
  await ensureShift(page);
  const PIN = '314159';
  const made = await page.request.post('/api/members', { data: { name: '外出会员', phone: `195${String(Date.now()).slice(-8)}` } });
  expect(made.status(), await made.text()).toBe(201);
  const memberId = ((await made.json()) as { id: number }).id;
  const top = await page.request.post('/api/recharges', {
    data: { idempotencyKey: randomUUID(), memberId, planId: null, paidAmount: 500_000, bonusAmount: 0, bonusMode: 'auto', paymentMethod: 'cash', paymentConfirmed: true },
  });
  expect(top.status(), await top.text()).toBe(200);
  const pin = await page.request.post(`/api/frontdesk/members/${memberId}/pay-pin`, { data: { clientKey: randomUUID(), pin: PIN, pinAgain: PIN } });
  expect(pin.status(), await pin.text()).toBe(200);
  const balance = async () => ((await (await page.request.get(`/api/members/${memberId}`)).json()) as { principalBalance: number }).principalBalance;
  const tags = await freeTags(page, 2);
  const [a, b] = tags as [string, string];
  const visits = await checkin(page, tags, memberId);
  const idOf = (t: string) => visits.find((v) => v.tagCode === t)!.id;
  const dueOf = async (t: string) => ((await (await page.request.get(`/api/frontdesk/visits/${idOf(t)}/prepay-quote`)).json()) as PrepayQuote).currentDueCents;
  const [mine, theirs] = [await dueOf(a), await dueOf(b)];
  try {
    test.skip(mine <= 0 || theirs <= 0, '这家店入场不收门票、此刻没有应收（收预付那条走不到）');
    await page.goto('/crm/cashier');
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await open(page, a);
    await page.getByTestId(`team-check-${b}`).check();
    await page.keyboard.press('F2');
    const ask = page.getByTestId('ask-panel');
    await expect(ask).toContainText(`应收合计 ${formatYuan(mine + theirs)}`);
    await keysReady(page);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(mine + theirs));

    // 卡里有 ¥5,000，能扣的只写他自己那张的；扣完说清差的换一种方式，不叫他去充值
    const wallet = page.locator('[data-testid="pay-methods"] [data-pay="wallet"]');
    await expect(page.getByTestId('pay-wallet-left')).toHaveAttribute('data-left', String(mine));
    await wallet.click();
    await expect(page.getByTestId('pay-go')).toContainText(`会员卡 收 ${formatYuan(mine)}`); // 按钮写这一下真扣多少，不写两张的合计
    const box = page.getByTestId('cashier-search');
    await box.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(theirs));
    await expect(page.getByTestId('pay-note')).toContainText(`会员卡付 ${formatYuan(mine)}，还差 ${formatYuan(theirs)}`);
    await expect(page.getByTestId('pay-note')).toContainText('会员卡只付会员自己那张手牌的');
    await expect(page.getByTestId('pay-note-action')).toHaveCount(0);
    // 再刷一次：他自己那张付够了
    await wallet.click();
    await box.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('会员卡扣不了：他自己那张的已经付够了')).toBeVisible();
    await page.locator('[data-testid="pay-methods"] [data-pay="cash"]').click();
    await box.focus();
    await page.keyboard.press('Enter');
    const summary = page.getByTestId('settle-summary');
    await expect(summary).toContainText('外出预付');
    await expect(summary).toContainText('会员卡');
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await keysReady(page);
    await page.keyboard.press('Enter');
    // 客人输消费密码以后才扣
    await expect(page.getByTestId('pay-pin')).toBeVisible();
    expect(await balance()).toBe(500_000);
    await page.getByTestId('pay-pin').fill(PIN);
    await page.getByTestId('pay-pin-ok').click();
    const done = page.getByTestId('pay-done');
    await expect(done).toHaveAttribute('data-route', 'away');
    await expect(done).toContainText(`已收预付（其中会员卡 ${formatYuan(mine)}）`);
    await expect(done).toContainText('会员卡付的结账时先退回卡里再收');
    expect(await balance()).toBe(500_000 - mine);
    expect((await visitOf(page, idOf(a))).awayLock?.deposit).toMatchObject({ amount: mine, methods: ['wallet'] });
    expect((await visitOf(page, idOf(b))).awayLock?.deposit).toMatchObject({ amount: theirs, methods: ['cash'] });
    await expect(ask).toContainText('打一张保管条？');
    await keysReady(page);
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await keysReady(page);
    await page.keyboard.press('Enter');
    await expect(done).toHaveCount(0);

    // 回来又点了一份，只有他再出去：卡里押着的还没退回来，按真剩下的核对，照样扣得成
    await open(page, a);
    await page.keyboard.press('F2');
    await expect(ask).toContainText('客人回来了？');
    await keysReady(page);
    // 解锁成功后立即再按 F2。拖住这张来访详情的刷新，不能让旧锁把第二次外出变成再次解锁。
    await page.evaluate((id) => {
      const fetchNow = window.fetch;
      const held = new Promise<void>((resolve) => {
        window.addEventListener(
          'release-visit-detail',
          () => {
            window.fetch = fetchNow;
            resolve();
          },
          { once: true },
        );
      });
      window.fetch = async (input, init) => {
        const response = await fetchNow.call(window, input, init);
        if (new URL(response.url).pathname === `/api/frontdesk/visits/${id}`) await held;
        return response;
      };
    }, idOf(a));
    let more: number;
    try {
      await page.keyboard.press('Enter');
      await expect(page.getByText(`手牌 ${a} 已解锁`)).toBeVisible();
      const items = (
        (await (await page.request.get('/api/catalog')).json()) as { items: { id: number; price: number; active: boolean; technicianRequired: boolean; gender: string | null; prices?: unknown[] }[] }
      ).items;
      const item = items.find((i) => i.active && !i.technicianRequired && !i.gender && (i.prices ?? []).length === 1 && i.price >= 3000)!;
      const charge = await page.request.post(`/api/frontdesk/visits/${idOf(a)}/charges`, { data: { clientKey: randomUUID(), lines: [{ itemId: item.id, quantity: 1 }], expectedTotal: item.price } });
      expect(charge.status(), await charge.text()).toBe(200);
      more = await dueOf(a);
      expect(more).toBeGreaterThan(0);
      await page.keyboard.press('F2');
      await expect(ask).toContainText(`手牌 ${a}：不限时 · 手牌放前台 · 应收 ${formatYuan(more)}`);
    } finally {
      await page.evaluate(() => window.dispatchEvent(new Event('release-visit-detail')));
    }
    await keysReady(page);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-wallet-left')).toHaveAttribute('data-left', String(more));
    await wallet.click();
    await box.focus();
    await page.keyboard.press('Enter');
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await keysReady(page);
    // Esc 回去改这一笔：改大了写最多多少，结不了
    await page.keyboard.press('Escape');
    const row = page.getByTestId('pay-row-wallet');
    await row
      .getByRole('textbox')
      .first()
      .fill(((more + 100) / 100).toFixed(2));
    await expect(row).toContainText(`会员卡只付会员自己那张手牌的，最多 ${formatYuan(more)}`);
    await row
      .getByRole('textbox')
      .first()
      .fill((more / 100).toFixed(2));
    await expect(row).not.toContainText('最多');
    // 不出去了、直接结账：登记的这一笔留着，F12 带回来以后按结账的规矩——押着的退回来，会员卡能付整张单，不再只到外出那时的应收
    await row.getByRole('textbox').first().blur();
    await page.keyboard.press('Escape');
    await ask.getByRole('button', { name: /退回账单/ }).click();
    await expect(page.getByTestId('pay-held')).toContainText(formatYuan(more));
    await page.keyboard.press('F12');
    await page.getByRole('button', { name: '改这几笔' }).click();
    await page.getByTestId('pay-fill-wallet').click();
    await expect(page.getByTestId('checkout-due')).toHaveText(formatYuan(0));
    await expect(row).not.toContainText('最多');
    await page.keyboard.press('Escape');
    await ask.getByRole('button', { name: /放弃登记的/ }).click();
    // 还是出去：重新按 F2 刷卡
    await page.keyboard.press('F2');
    await expect(ask).toContainText(`应收 ${formatYuan(more)}`);
    await keysReady(page);
    await page.keyboard.press('Enter');
    await wallet.click();
    await box.focus();
    await page.keyboard.press('Enter');
    await expect(summary).toHaveAttribute('data-ripe', 'true');
    await keysReady(page);
    // 这一刻卡里的余额在别处变了：服务端拒绝，页面马上重取会员的余额（不等定时刷新），再按一次就成
    const batch = '**/api/frontdesk/away-locks/batch';
    await page.route(batch, (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'SPLIT_CHANGED', message: '余额刚刚有变化，请重新核对' } }) }));
    await page.keyboard.press('Enter');
    await page.getByTestId('pay-pin').fill(PIN);
    const refetched = page.waitForRequest((r) => r.url().includes('/api/frontdesk/visits/batch'), { timeout: 5_000 });
    await page.getByTestId('pay-pin-ok').click();
    await expect(page.getByText('余额刚刚有变化，请重新核对').first()).toBeVisible();
    await refetched;
    await page.unroute(batch);
    expect(await balance()).toBe(500_000 - mine);
    // 核对清单还在，直接再按回车
    await expect(page.getByTestId('pay-pin')).toHaveCount(0);
    await keysReady(page);
    await page.keyboard.press('Enter');
    await page.getByTestId('pay-pin').fill(PIN);
    await page.getByTestId('pay-pin-ok').click();
    await expect(done).toContainText('已收预付 · 从会员卡扣');
    expect(await balance()).toBe(500_000 - mine - more);
    await expect(ask).toContainText('打一张保管条？');
    await keysReady(page);
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await keysReady(page);
    await page.keyboard.press('Enter');
    await expect(done).toHaveCount(0);
  } finally {
    await settle(
      page,
      visits.map((x) => x.id),
    );
  }
  // 结账时两笔都退回原卡（这里收尾用现金结清）
  expect(await balance()).toBe(500_000);
});

test('普通结账会员余额不够时，按钮金额与回车实际登记的储值一致', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会收钱、改数据：只在门店电脑尺寸跑一次');
  await login(page, 'linlan');
  await ensureShift(page);
  const made = await page.request.post('/api/members', { data: { name: '合成低余额会员', phone: `195${String(Date.now()).slice(-8)}` } });
  expect(made.status(), await made.text()).toBe(201);
  const memberId = ((await made.json()) as { id: number }).id;
  const amount = 500_000;
  const top = await page.request.post('/api/recharges', {
    data: { idempotencyKey: randomUUID(), memberId, planId: null, paidAmount: amount, bonusAmount: 0, bonusMode: 'auto', paymentMethod: 'cash', paymentConfirmed: true },
  });
  expect(top.status(), await top.text()).toBe(200);
  const [tag] = await freeTags(page, 1);
  const [v] = await checkin(page, [tag!], memberId);
  try {
    // 遵守演示店的首充下限，用实际消费把应收推到余额上方。
    const items = (
      (await (await page.request.get('/api/catalog')).json()) as { items: { id: number; price: number; active: boolean; technicianRequired: boolean; gender: string | null; prices?: unknown[] }[] }
    ).items;
    const item = items.filter((i) => i.active && !i.technicianRequired && !i.gender && i.prices?.length === 1 && i.price >= 3000).sort((a, b) => b.price - a.price)[0]!;
    const quantity = Math.ceil((amount + 100_000) / item.price);
    const charge = await page.request.post(`/api/frontdesk/visits/${v!.id}/charges`, {
      data: { clientKey: randomUUID(), lines: [{ itemId: item.id, quantity }], expectedTotal: item.price * quantity },
    });
    expect(charge.status(), await charge.text()).toBe(200);
    await page.goto(`/crm/cashier?v=${v!.id}`);
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!);
    await page.keyboard.press('F12');
    const preview = (await (await page.request.get(`/api/frontdesk/checkout-preview?ids=${v!.id}`)).json()) as CheckoutPreview;
    const card = preview.members.find((m) => m.id === memberId)!;
    const allowed = Math.min(card.principalBalance + card.bonusBalance, card.spendQuota?.remaining ?? Infinity);
    expect(allowed).toBeGreaterThan(0);
    expect(allowed).toBeLessThan(preview.totalAmount);
    await expect(page.getByTestId('pay-wallet-left')).toHaveAttribute('data-left', String(allowed));
    await page.locator('[data-testid="pay-methods"] [data-pay="wallet"]').click();
    await expect(page.getByTestId('pay-go')).toContainText(`会员卡 收 ${formatYuan(allowed)}`);
    await page.getByTestId('cashier-search').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pay-dock').getByRole('listitem').filter({ hasText: '会员卡' })).toContainText(formatYuan(allowed));
    await expect(page.getByText(`会员卡先扣 ${formatYuan(allowed)}，还差`, { exact: false })).toBeVisible();
  } finally {
    await settle(page, [v!.id]);
  }
});

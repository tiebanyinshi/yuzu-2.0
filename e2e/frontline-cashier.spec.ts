// 前端线 8.3.0 · 收银台（新版，docs/FRONTLINE.md）：新地址 /crm/new/cashier，旧版照旧在 /crm/cashier。
//   ① 新地址能打开，三栏（团队手牌、消费明细、小票）、命令栏、结账区都在；侧栏最下面「新版」一栏的「收银台（新版）」能进，
//      页头能跳去另外两页新版，「旧版收银台」回原地址、原地址还是旧页面；没有前台权限的账号进不去；
//   ② 只读的操作：敲牌号回车打开一张在店手牌，应收是关键金额（[data-money="key"]）；F4 / F3 就地问一句、Esc 一层层退；
//      F2 促销还没有接口，提示「暂未开放」；「/」敲命令；没打开手牌按 F12、敲库里没有的牌号各有一句提示；
//   ③ 完整流程（会结账，只在宽度 ≥ 1280 的项目里跑）：自己发一张牌、挂一笔 → 敲牌号 → F12 → 人民币现金收刚好 → 已结清、手牌释放；
//   ④ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。
// 只读的几条不发牌、不收款：挑一张此刻在店的手牌打开看。完整流程自己发牌、自己结掉；自己开的班结束时交掉，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { formatYuan } from '../src/shared/money';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const NEW_URL = '/crm/new/cashier';

/** 三台目标设备的四个尺寸（docs/DEVICES.md） */
const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 }, mobile: false },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 }, mobile: false },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 }, mobile: false },
  { name: '商米 V3', viewport: { width: 360, height: 800 }, mobile: true },
] as const;

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

/**
 * 侧栏最下面「新版」一栏里的入口（前端线自己的部件，不在导航的入口表里、不带 data-nav-item，e2e/nav.ts 找不到，按 testid 点）。
 * 侧栏展开时三个都在；收成图标时按窗口高度：高过 940 三个都在，741–940 只留第一个，740 以下整栏不显示。看不到就先展开侧栏。
 */
async function railEntry(page: Page, key: 'frontdesk' | 'cashier' | 'order') {
  const rail = page.getByRole('navigation', { name: '主导航', exact: true });
  const entry = rail.getByTestId(`frontline-nav-${key}`);
  await expect(entry).toBeAttached();
  if (!(await entry.isVisible())) {
    await rail.getByTestId('nav-mode-toggle').click();
    await expect(rail).toHaveAttribute('data-mode', 'expanded');
  }
  await expect(entry).toBeVisible();
  return entry;
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

async function postJson<T>(page: Page, url: string, data: unknown): Promise<T> {
  const res = await page.request.post(url, { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

interface BoardTag {
  code: string;
  zone: 'male' | 'female' | 'child';
  kind: 'normal' | 'vip';
  active: boolean;
  locked: boolean;
  serviceStatus: string;
  visit: { id: number; groupNo: string | null } | null;
}

const boardTags = async (page: Page) => (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags;

/** 此刻在店的一张手牌（只读的用例打开看，不改它）：先挑没有同行的，账单只有它一张 */
async function inStoreTag(page: Page) {
  const inStore = (await boardTags(page)).filter((t) => t.visit);
  return inStore.find((t) => !t.visit!.groupNo) ?? inStore[0] ?? null;
}

/**
 * 挑一张空闲的男宾普通柜给完整流程用：从空牌的中间挑。
 * 别的用例有写死牌号的（A8060、A8066、A8067、A8071，都在最前面），也有挑第一张、挑最后一张的；从中间挑和它们都不撞。
 */
async function freeTag(page: Page) {
  const free = (await boardTags(page))
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  return free[Math.floor(free.length / 2)] ?? null;
}

/** 打开新版收银台，等在店手牌取回来（页头的在店人数是看板取回来以后才有的；按键也是页面挂好以后才接管） */
async function openDesk(page: Page) {
  await page.goto(NEW_URL);
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await expect(page.getByTestId('desk-stats')).toBeVisible();
}

/** 不用先点鼠标，直接敲牌号回车：打开这张在店手牌 */
async function openTag(page: Page, code: string) {
  await page.keyboard.type(code, { delay: 40 });
  await expect(page.getByTestId('cashier-search')).toHaveValue(code);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(code);
}

/** 结账区的应收（关键金额） */
const dueKey = (page: Page) => page.getByTestId('checkout-due').locator('[data-money="key"]');

/** 这些部件整个在屏幕里（不用横着滑就点得到） */
async function expectOnScreen(page: Page, testIds: string[]) {
  const vw = page.viewportSize()!.width;
  for (const id of testIds) {
    const box = await page.getByTestId(id).first().boundingBox();
    expect(box, id).not.toBeNull();
    expect(box!.x, id).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, id).toBeLessThanOrEqual(vw + 1);
  }
}

async function openDevice(browser: Browser, baseURL: string, d: (typeof DEVICES)[number]) {
  const ctx = await browser.newContext({ baseURL, viewport: d.viewport, hasTouch: true, isMobile: d.mobile, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const page = await ctx.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await login(page, 'linlan');
  return { ctx, page };
}

test.describe('前端线 · 收银台（新版）', () => {
  test('新地址能打开：团队手牌、消费明细、小票三栏和底部的命令栏、结账区都在；没打开手牌时结账按钮是灰的', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByRole('heading', { name: '收银台', exact: true })).toBeVisible();
    for (const id of ['team-tags', 'bill-main', 'receipt', 'cashier-command-bar', 'cashier-search', 'checkout-area']) await expect(page.getByTestId(id), id).toBeVisible();
    await expect(page.getByTestId('bill-main')).toContainText('敲牌号开始');
    await expect(page.getByTestId('checkout-area')).toContainText('还没打开手牌');
    await expect(page.getByTestId('checkout-start')).toBeDisabled();
    // 一排 F 键照 demo 的键位（768 宽以上才排出来；这里的三个尺寸都有）
    const fkeys = page.getByTestId('fkey-bar');
    for (const key of ['F1 会员', 'F2 促销', 'F4 减免', 'F9 打单', 'F12 结账']) await expect(fkeys).toContainText(key);
    await expectFits(page);
  });

  test('侧栏最下面「新版」一栏的「收银台（新版）」能进；页头能跳去新版发卡台再跳回来；「旧版收银台」回到原地址，原地址还是旧页面', async ({ page }) => {
    await login(page, 'linlan');
    const entry = await railEntry(page, 'cashier');
    await expect(entry).toHaveAccessibleName('收银台（新版）');
    await entry.click();
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('cashier-desk')).toBeVisible();

    // 页头「新版」互跳：列的是另外几页（不含当前这一页），点了去新版发卡台，再从那边跳回来
    const links = page.getByTestId('frontline-links');
    await expect(links.getByTestId('frontline-link-cashier')).toHaveCount(0);
    await links.getByTestId('frontline-link-frontdesk').click();
    await expect(page).toHaveURL(/\/crm\/new\/frontdesk$/);
    await expect(page.getByTestId('issue-desk')).toBeVisible();
    await page.getByTestId('frontline-links').getByTestId('frontline-link-cashier').click();
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('cashier-desk')).toBeVisible();

    await page.getByTestId('cashier-old').click();
    await expect(page).toHaveURL(/\/crm\/cashier$/);
    // 旧版收银台：「牌号快检」输入框与「待结账」清单的入口都在，没有新版的根节点
    await expect(page.getByRole('textbox', { name: '牌号快检' })).toBeVisible();
    await expect(page.getByTestId('open-queue')).toBeVisible();
    await expect(page.getByTestId('cashier-desk')).toHaveCount(0);
  });

  test('没有前台权限的账号（物资经办）直接打开新地址：进不去，被带回去，侧栏也没有这个入口', async ({ page }) => {
    // 这个账号的首页不在门店导航里，直接用接口登录再开页面
    const res = await page.request.post('/api/auth/login', { data: { username: 'lixiao', password: PASSWORD } });
    expect(res.ok(), await res.text()).toBe(true);
    const me = (await res.json()) as { permissions: string[] };
    test.skip(me.permissions.includes('frontdesk.read'), '演示账号 lixiao 的权限和预期的不一样（应该没有前台权限）');

    await page.goto(NEW_URL);
    await expect(page).not.toHaveURL(/\/crm\/new\//);
    await expect(page.getByTestId('cashier-desk')).toHaveCount(0);
    await expect(page.getByTestId('frontline-nav-cashier')).toHaveCount(0);
  });

  test('敲牌号回车打开一张在店手牌：明细、小票、应收都出来，应收是关键金额；Esc 退回「敲牌号开始」', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await openDesk(page);
    await expect(page.getByTestId(`queue-${tag!.code}`)).toBeVisible();

    await openTag(page, tag!.code);
    await expect(page).toHaveURL(new RegExp(`[?&]v=${tag!.visit!.id}\\b`));
    await expect(page.getByTestId(`team-tag-${tag!.code}`)).toBeVisible();
    await expect(page.getByTestId('bill-lines')).toBeVisible();
    await expect(page.getByTestId(`receipt-${tag!.code}`)).toBeVisible();
    // 应收：结账区与小票各一处，都是关键金额，两处的数一样
    await expect(dueKey(page)).toHaveText(/^¥[\d,]+\.\d{2}$/);
    const due = (await dueKey(page).textContent())!;
    await expect(page.getByTestId('receipt').locator('[data-money="key"]')).toHaveText(due);
    await expect(page.getByTestId('checkout-start')).toBeEnabled();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // 结账中只有一种退出方式（需求方 2026-12-01）：Esc 按一次只提示，再按一次才放下这一组
    await page.keyboard.press('Escape');
    await expect(page.getByText('再按一次 Esc 放下这一组')).toBeVisible();
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('bill-tag')).toHaveCount(0);
    await expect(page.getByTestId('bill-main')).toContainText('敲牌号开始');
    await expect(page).not.toHaveURL(/[?&]v=/);
  });

  test('F 键：F4 减免、F3 打折在命令栏上面就地问一句，Esc 退回；F2 促销提示「暂未开放」；Esc 一层层退', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await openDesk(page);
    await openTag(page, tag!.code);
    await expect(dueKey(page)).toBeVisible();

    // F4 减免：问减多少钱（不弹窗）；Esc 只收起这一句，手牌还开着
    await page.keyboard.press('F4');
    const ask = page.getByTestId('ask-panel');
    await expect(ask).toContainText('整单减免');
    await expect(ask).toContainText('减多少钱');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    // 问的时候焦点进命令栏的输入框（页面晚几十毫秒才把焦点放进去，等它到了再按键，和人手的节奏一样）
    const search = page.getByTestId('cashier-search');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);

    // F3 打折：有选项的问法（数字键选），照样 Esc 退回
    await page.keyboard.press('F3');
    await expect(ask).toContainText('打折');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(search).not.toBeFocused();

    // F2 促销：还没有接口，只提示一句
    await page.keyboard.press('F2');
    await expect(page.getByText('「促销」暂未开放')).toBeVisible();
    await expect(ask).toHaveCount(0);

    // 再按 Esc 两次：退回没打开手牌的样子（上面几步都没有改这张牌）；第一次只提示
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('bill-tag')).toHaveCount(0);
    await expect(page.getByTestId('bill-main')).toContainText('敲牌号开始');
  });

  test('结账中不会意外退出：删字、敲数字、敲项目都还在；滴别组的在店手牌加进这次结账；门票那一行能选中、单项优惠有提示；⇧空格买单不离场暂未开放', async ({ page }) => {
    await login(page, 'linlan');
    const all = (await boardTags(page)).filter((t) => t.visit);
    const tag = all.find((t) => !t.visit!.groupNo) ?? all[0];
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const other = all.find((t) => t.visit!.id !== tag!.visit!.id && (!t.visit!.groupNo || t.visit!.groupNo !== tag!.visit!.groupNo));
    await openDesk(page);
    await openTag(page, tag!.code);
    const url = page.url();

    // 敲字再删光、敲数字：都还开着这一组（需求方 2026-12-01：结账只有 Esc 两次 / 「放下这组」能退出）
    await page.keyboard.type('abc', { delay: 40 });
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await page.keyboard.type('9', { delay: 40 });
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await expect(page.getByTestId('team-scan-hint')).toBeVisible();
    await page.keyboard.press('Backspace');
    expect(page.url()).toBe(url);

    // 滴一张别组的在店手牌：加进这次结账，不换组
    if (other) {
      await page.keyboard.type(other.code, { delay: 40 });
      await page.keyboard.press('Enter');
      await expect(page.getByText(`手牌 ${other.code} 加入这次结账`)).toBeVisible();
      await expect(page.getByTestId(`team-tag-${other.code}`)).toContainText('加入本单');
      await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    }

    // 门票：↑ 选中，F5 赠送提示改用改票种或整单优惠
    const ticket = page.getByTestId('line-ticket');
    if (await ticket.count()) {
      for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
      await expect(ticket).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('F5');
      await expect(page.getByText('门票按票种和在店时长算，不能直接打折、赠送、改价或退')).toBeVisible();
    }
    await page.keyboard.press('Shift+Space');
    await expect(page.getByText('「买单不离场」暂未开放')).toBeVisible();

    // 左栏「放下这组」：清空，回到敲牌号开始
    await page.getByTestId('team-drop').click();
    await expect(page.getByText('放下了这一组，这次不买单')).toBeVisible();
    await expect(page.getByTestId('bill-tag')).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]v=/);
  });

  test('没打开手牌时按 F12 提示先敲牌号；敲一个库里没有的牌号提示没有这张牌', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);
    await page.keyboard.press('F12');
    await expect(page.getByText('先敲牌号打开一张手牌')).toBeVisible();
    await expect(page.getByTestId('pay-dock')).toHaveCount(0);

    await page.keyboard.type('Z9999', { delay: 40 });
    await expect(page.getByTestId('cashier-search')).toHaveValue('Z9999');
    await expect(page.getByTestId('team-tags')).toContainText('在店的手牌里没有「Z9999」');
    await page.keyboard.press('Enter');
    await expect(page.getByText('没有牌号「Z9999」')).toBeVisible();
    await expect(page.getByTestId('bill-tag')).toHaveCount(0);
  });

  test('「/」敲命令：/bd 对上补单、并单，Esc 收起；「更多」里是其余命令', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);
    await page.keyboard.press('/');
    await page.keyboard.type('bd', { delay: 40 });
    await expect(page.getByTestId('cashier-search')).toHaveValue('/bd');
    const matches = page.getByTestId('cmd-matches');
    await expect(matches).toContainText('补单');
    await expect(matches).toContainText('并单');
    await page.keyboard.press('Escape');
    await expect(matches).toHaveCount(0);

    await page.getByTestId('cmd-more').click();
    const more = page.getByTestId('cmd-more-list');
    await expect(more).toContainText('单独结账');
    await expect(more).toContainText('历史账单');
    await page.getByTestId('cmd-more').click();
    await expect(more).toHaveCount(0);
  });
});

test.describe('前端线 · 收银台（新版）· 带着地址参数过来与结果待确认', () => {
  test('v + resume：押金类只打开手牌、用完的参数去掉；退款单在新版打开结账记录；批准反结账去收银申请页；发牌类转去新版发卡台', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const id = tag!.visit!.id;

    // 顶部「结果待确认」的「去处理」带的就是这样的地址：打开这张手牌，resume 用完去掉，v 留着
    await page.goto(`${NEW_URL}?v=${id}&resume=tag_deposit`);
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await expect(page).not.toHaveURL(/resume=/);
    await expect(page).toHaveURL(new RegExp(`[?&]v=${id}\\b`));
    // 没有待确认的操作时，处理区不出现
    await expect(page.getByTestId('desk-pending')).toHaveCount(0);

    // 退款单、收银申请：同旧版，在新版打开结账记录（没带结账单号就是列表），不转回旧版；用完的参数去掉
    await page.goto(`${NEW_URL}?resume=checkout_refund`);
    await expect(page.getByRole('dialog', { name: '结账记录' })).toBeVisible();
    await expect(page).toHaveURL(/\/crm\/new\/cashier/);
    await expect(page).not.toHaveURL(/resume=/);
    await page.keyboard.press('Escape');

    // 批准反结账申请：去「收银申请」页（同页顶横幅）
    await page.goto(`${NEW_URL}?resume=cashier_void_approve`);
    await expect(page).toHaveURL(/\/crm\/cashier-requests(\?|$)/);

    // 发牌、异常登记在发卡台处理
    await page.goto(`${NEW_URL}?resume=checkin`);
    await expect(page).toHaveURL(/\/crm\/new\/frontdesk(\?|$)/);
    await expect(page.getByTestId('issue-desk')).toBeVisible();
  });

  test('押金这一笔没收到结果：页面上出现「结果待确认」处理区（查回 / 重新提交 / 确认作废），确认作废以后消失', async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 1280, '会登记一个作废编号，只在门店电脑尺寸执行一次');
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌');
    await openDesk(page);
    await openTag(page, tag!.code);

    // 这一笔的请求发不出去（断网）：服务端没有收到，手牌上的账不变；本机留下一条待确认的记录
    let cut = true;
    await page.route('**/api/frontdesk/visits/*/deposits', (route) => (cut && route.request().method() === 'POST' ? route.abort('connectionfailed') : route.continue()));
    const ask = page.getByTestId('ask-panel');
    await page.keyboard.press('F8');
    await expect(ask).toContainText('收多少押金');
    await page.keyboard.type('100', { delay: 40 });
    await page.keyboard.press('Enter');
    await expect(ask).toContainText('为什么收');
    await page.keyboard.press('1');
    await expect(ask).toContainText('怎么收');
    await page.keyboard.press('1');

    const block = page.getByTestId('desk-pending-tag_deposit');
    await expect(block).toBeVisible();
    await expect(block).toContainText('押金');
    await expect(block.getByTestId('pending-check')).toBeVisible();
    await expect(block.getByTestId('pending-retry')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // 网络恢复：确认作废（服务端把这个编号登记为作废，原请求以后即使到达也不生效），处理区消失
    cut = false;
    await block.getByTestId('pending-abandon').click();
    await expect(page.getByTestId('desk-pending-tag_deposit')).toHaveCount(0);
  });
});

test.describe('前端线 · 收银台（新版）· 现金结账', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、结账的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('自己发一张牌、挂一笔 → 敲牌号打开 → F12 结账 → 人民币现金收刚好 → 已结清，手牌释放', async ({ page }) => {
    await login(page, 'xiaozhou');
    // 结账是收款，要在班次里：没开班就临时开一个，结束时按应有现金交掉
    const shiftRes = await page.request.post('/api/shifts', { data: { openingCash: 0 } });
    expect([200, 409], await shiftRes.text()).toContain(shiftRes.status());
    const opened = shiftRes.status() === 200;
    let visitId: number | null = null;
    try {
      // 准备（接口）：一张空闲的牌发给「E2E 前端线结账」（默认票种），挂一笔 ¥100 的开瓶费
      const tag = await freeTag(page);
      expect(tag, '有空闲的男宾普通柜').not.toBeNull();
      const types = await getJson<{ id: number; isDefault: boolean; active: boolean }[]>(page, '/api/frontdesk/ticket-types');
      const ticket = types.find((t) => t.isDefault && t.active);
      const checkin = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 前端线结账', ...(ticket ? { ticketTypeId: ticket.id } : {}) }],
      });
      visitId = checkin.visits[0]!.id;
      await postJson(page, `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), customLines: [{ name: 'E2E 开瓶费', amount: 10000 }], expectedTotal: 10000 });
      const preview = await getJson<{ totalAmount: number }>(page, `/api/frontdesk/checkout-preview?ids=${visitId}`);
      const total = formatYuan(preview.totalAmount);

      // 敲牌号回车打开：明细里有这一笔，应收（关键金额）与结账核对的数一样
      await openDesk(page);
      await openTag(page, tag!);
      await expect(page.getByTestId('bill-main')).toContainText('E2E 前端线结账');
      await expect(page.getByTestId('bill-lines')).toContainText('E2E 开瓶费');
      await expect(dueKey(page)).toHaveText(total);
      await expect(page.getByTestId('receipt').locator('[data-money="key"]')).toHaveText(total);

      // F12：就地进收款，不弹窗，明细还在；↓ 换到人民币现金
      await page.keyboard.press('F12');
      const dock = page.getByTestId('pay-dock');
      await expect(dock).toBeVisible();
      await expect(page.getByTestId('cashier-search')).toBeFocused();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('bill-lines')).toBeVisible();
      await expect(page.getByTestId('checkout-due')).toHaveText(total);
      await expect(page.getByTestId('pay-go')).toContainText('扫码支付');
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('pay-methods').locator('[aria-pressed="true"]')).toContainText('人民币现金');
      await expect(page.getByTestId('pay-go')).toContainText(`人民币现金 收 ${total}`);

      // 直接回车 = 收刚好：这一笔正好收齐，不用再按一次就结清
      await page.keyboard.press('Enter');
      const done = page.getByTestId('checkout-done');
      await expect(done).toContainText('已结清', { timeout: 30_000 });
      await expect(done).toContainText(`手牌 ${tag} 已释放`);
      await expect(done.locator('[data-money="key"]')).toHaveText(total);
      await expect(page.getByTestId('pay-done')).toContainText('已收款');
      await expect(page.getByTestId('receipt')).toContainText('结账单');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      // 库里：这张牌空出来了，这次来访已结账，结账单是一笔现金、金额对
      expect((await boardTags(page)).find((t) => t.code === tag)!.visit).toBeNull();
      expect((await getJson<{ status: string }>(page, `/api/frontdesk/visits/${visitId}`)).status).not.toBe('open');
      const list = await getJson<{ id: number; tagCodes: string[]; status: string }[]>(page, '/api/frontdesk/checkouts');
      const mine = list.find((c) => c.status === 'completed' && c.tagCodes.includes(tag!));
      expect(mine, '结账记录里有这张牌').toBeTruthy();
      const detail = await getJson<{ totalAmount: number; payments: { method: string; amount: number }[] }>(page, `/api/frontdesk/checkouts/${mine!.id}`);
      expect(detail.totalAmount).toBe(preview.totalAmount);
      expect(detail.payments.map((p) => [p.method, p.amount])).toEqual([['cash', preview.totalAmount]]);

      // 回车到下一位；再敲这张牌号是「速查」：已经空着、可以发
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('bill-main')).toContainText('敲牌号开始');
      await expect(page).not.toHaveURL(/[?&]v=/);
      await page.keyboard.type(tag!, { delay: 40 });
      await expect(page.getByTestId('cashier-search')).toHaveValue(tag!);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('lookup-card')).toContainText(tag!);
      await expect(page.getByTestId('lookup-card')).toContainText('空着，可以发');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('lookup-card')).toHaveCount(0);
    } finally {
      // 收尾：中途失败、牌还在店的，退掉明细后撤销（不结账、不碰钱箱）；自己开的班按应有现金交掉
      if (visitId !== null) {
        const res = await page.request.get(`/api/frontdesk/visits/${visitId}`);
        const left = res.ok() ? ((await res.json()) as { status: string; lines: { id: number; status: string }[] }) : null;
        if (left?.status === 'open') {
          for (const l of left.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：收尾' } });
          await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：前端线收银台收尾' } });
        }
      }
      if (opened) {
        const { shift } = await getJson<{ shift: { id: number; summary: { cash: { expected: number } } } | null }>(page, '/api/shifts/current');
        if (shift) {
          const expected = shift.summary.cash.expected;
          const closed = await page.request.post(`/api/shifts/${shift.id}/close`, { data: { countedCash: expected, expectedCash: expected, note: 'E2E：前端线收银台临时开的班' } });
          expect(closed.ok(), await closed.text()).toBe(true);
        }
      }
    }
  });
});

test.describe('前端线 · 收银台（新版）· 三台目标设备', () => {
  test.skip(({ viewport }) => viewport?.width !== 1440, '在门店电脑这一组里另开四个尺寸的窗口，只跑一次');
  test.setTimeout(180_000);

  test('1920×1080、1280×720、1355×903、360×800：不横向溢出，命令栏输入框与结账按钮在屏幕里；打开一张手牌以后也一样（只读）', async ({ page, browser, baseURL }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    for (const d of DEVICES) {
      const { ctx, page: p } = await openDevice(browser, baseURL!, d);
      try {
        await test.step(`${d.name} ${d.viewport.width}×${d.viewport.height}`, async () => {
          await openDesk(p);
          await expectFits(p);
          await expectOnScreen(p, ['cashier-search', 'checkout-start']);
          if (!tag) return;
          // 点左栏这张在店手牌：明细、小票、应收排出来以后再量一次
          await p.getByTestId(`queue-${tag.code}`).click();
          await expect(p.getByTestId('bill-tag')).toHaveText(tag.code);
          await expect(dueKey(p)).toBeVisible();
          await expect(p.getByTestId(`receipt-${tag.code}`)).toBeVisible();
          await expectFits(p);
          await expectOnScreen(p, ['cashier-search', 'checkout-start', 'checkout-due']);
        });
      } finally {
        await ctx.close();
      }
    }
  });
});

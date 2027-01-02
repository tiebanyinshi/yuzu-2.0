// 前端线 8.3.0 · 收银台（新版，docs/FRONTLINE.md）：8.3.21 起新版换到原地址 /crm/cashier（/crm/new/cashier 跳过来）；
//   8.3.23 起旧版删了（店主 2026-12-03 QM9），/crm/cashier-old 跳回原地址。
//   ① 原地址能打开，三栏（团队手牌、消费明细、小票）、命令栏、结账区都在；侧栏「新版」一栏不再列，
//      页头能跳去另外两页新版，没有「旧版」按钮、-old 跳回原地址；没有前台权限的账号进不去；
//   ② 只读的操作：敲牌号回车打开一张在店手牌，应收是关键金额（[data-money="key"]）；F4 / F3 就地问一句、Esc 一层层退；
//      F2 外出就地问一句（AW5；促销藏起来了，CX59 G1）；「/」敲命令；没打开手牌按 F12、敲库里没有的牌号各有一句提示；
//   ③ 完整流程（会结账，只在宽度 ≥ 1280 的项目里跑；扫码通道在这一页固定成开着）：自己发一张牌、挂一笔 → 敲牌号 → F12 → 人民币现金收刚好 → 已结清、手牌释放；
//   ④ 刷卡（需求方 2026-12-01，只在宽度 ≥ 1280 的项目里跑）：自己给三张空牌绑芯片号、两张登记进店，键盘式读卡器（快、慢）滴牌 = 敲牌号，
//      重复的「本次已刷」、没绑的、空牌、收款时不读；审稿补的：单项操作时卡号里的数字不选操作、左栏没勾上的牌再滴写清、
//      人手慢敲 8 位金额照常、收款明细里扫券码照常进框；走完退明细、撤销来访、解绑，可重复执行；
//   ⑤ 收款方式与 ⌥ 键（需求方 2026-12-01「修」，只在宽度 ≥ 1280 的项目里跑）：收款收到一半 ⌥数字 选第几种收款方式、不跳页，⌥0 / ⌥N 只提示，
//      退出收款后 ⌥0 照全局；扫码通道没开时（只把这一页取到的通道状态换成没开）扫码支付是灰的、默认人民币现金（空着回车先确认一次）、进不了等待扫码，微信、支付宝手动登记；
//      自己发牌、开班，走完撤销来访、交班，不结账；
//   ⑥ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）。
//   ⑦ 8.3.21 换到原地址之前补的（docs/FRONTLINE_MERGE.md）：会员余额与门票跳档、结账记录、找客人、没权限发签赠（只读）；
//      已结的手牌直接看结账单（接在现金结账那条后面）；会员手牌上发放签赠（会建会员、签赠类型，只在宽度 ≥ 1280 的项目里跑）；
//      第二批：明细行的技师与出菜、结账前提醒（钟单、出菜、客房、计费房间）、备注的经办人与已撤下、没选票种的门票行（只读，接口用改过的固定）；
//      签赠券的来历（接在发放签赠那条后面）；备注选标签与撤下、转项一次转几项（自己发两张牌，只在宽度 ≥ 1280 的项目里跑）。
//      第三批：班次跨营业日的提醒、价目试算、自检、退项前的权限提示（只读）；带 resume=checkout 直接在收款（接在 v + resume 那条里）；
//      押金单号与已退押金、补录纸质单（自己发牌、临时开班，只在宽度 ≥ 1280 的项目里跑；「押金没收到结果」那条也临时开班）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。
// 只读的几条不发牌、不收款：挑一张此刻在店的手牌打开看。完整流程自己发牌、自己结掉；自己开的班结束时交掉，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page, type Route } from '@playwright/test';
import { getJson } from './api';
import type { CheckoutSummary } from '../src/shared/checkout';
import { KITCHEN_STATUS_LABELS } from '../src/shared/dining';
import { formatYuan } from '../src/shared/money';
import { pinyinInitials } from '../src/shared/pinyin-initials';
import { expectFits } from './fits';
import { loginToMain as login } from './portal';
import { closeShiftAtExpected } from './shift';
import { pickStaff } from './pick-staff';

const PASSWORD = 'yuzu2026';
/**
 * 人手敲字的间隔（毫秒）。新版认刷卡（deskCard.ts）把字间隔 50 毫秒以内、至少 4 位的一串认作键盘式读卡器：
 * 原来按 40 毫秒敲牌号，页面画得快的时候会被当成刷卡（后两个字被拦下、回车读成一张卡），所以人手敲按 90 毫秒
 */
const HAND_DELAY = 90;
// 8.3.21 起新版换到原地址（docs/FRONTLINE_MERGE.md），8.3.23 起旧版删了
const NEW_URL = '/crm/cashier';

/** 三台目标设备的四个尺寸（docs/DEVICES.md） */
const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 }, mobile: false },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 }, mobile: false },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 }, mobile: false },
  { name: '商米 V3', viewport: { width: 360, height: 800 }, mobile: true },
] as const;

async function postJson<T>(page: Page, url: string, data: unknown): Promise<T> {
  const res = await page.request.post(url, { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/**
 * 收、退押金和结账都要在班次里（店里要求先开班时）：没开班就临时开一个。
 * 返回收尾时调的交班：只交自己临时开的，按应有现金交（中间收进、退出的钱都对得上）
 */
async function tempShift(page: Page, note: string) {
  const res = await page.request.post('/api/shifts', { data: { openingCash: 0 } });
  expect([200, 409], await res.text()).toContain(res.status());
  const opened = res.status() === 200;
  return async () => {
    if (!opened) return;
    const { shift } = await getJson<{ shift: { id: number; summary: { cash: { expected: number } } } | null }>(page, '/api/shifts/current');
    if (!shift) return;
    const closed = await closeShiftAtExpected(page.request, shift, note);
    expect(closed.ok(), await closed.text()).toBe(true);
  };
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
  await page.keyboard.type(code, { delay: HAND_DELAY });
  await expect(page.getByTestId('cashier-search')).toHaveValue(code);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(code);
}

/** 收齐以后先出结清汇总（CX41），停够了（汇总上 data-ripe）再按回车才结清 */
/**
 * 前台体验 01（店主 2026-12-15，P0）：收款区里还有亲手登记的钱时按 Esc 不再直接退出——先问一句「已登记 …」，
 * 回车 / Esc 都是接着收，选第 3 项「放弃登记」才清掉退出（原来一按就退，登记的那几笔跟着没了）。
 * 这里按 Esc、核对问的是哪几笔、选放弃，再核对收款区关了、登记的没留着。焦点还在收款明细的输入框里时，第一下 Esc 可能只是退出那个框：没问就再按一下
 */
async function dropHeldAndLeave(page: Page, held: string) {
  const ask = page.getByTestId('ask-panel');
  await page.keyboard.press('Escape');
  await ask.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => page.keyboard.press('Escape'));
  await expect(ask).toContainText(`已登记 ${held}`);
  await expect(ask).toContainText('放弃登记的');
  await expect(page.getByTestId('pay-dock')).toBeVisible();
  await page.keyboard.press('3');
  await expect(page.getByText('放弃了登记的').first()).toBeVisible();
  await expect(page.getByTestId('pay-dock')).toHaveCount(0);
  await expect(page.getByTestId('pay-held')).toHaveCount(0);
}

async function settleNow(page: Page) {
  await expect(page.getByTestId('settle-summary')).toHaveAttribute('data-ripe', 'true');
  await page.keyboard.press('Enter');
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

// 看板是定时取的：用例结束时常有一次还在路上，拦截随页面关掉就报「Response has been disposed」。先放开拦截
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test.describe('前端线 · 收银台（新版）', () => {
  test('原地址能打开：团队手牌、消费明细、小票三栏和底部的命令栏、结账区都在；没打开手牌时结账按钮是灰的', async ({ page }) => {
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
    for (const key of ['F1 会员', 'F4 减免', 'F9 打单', 'F12 结账']) await expect(fkeys).toContainText(key);
    // F2 是外出（AW5，店主 2026-12-13）；没接上的促销藏起来了（CX59 G1）
    await expect(fkeys).toContainText('F2 外出');
    for (const gone of ['促销', '暂未开放']) await expect(fkeys).not.toContainText(gone);
    await expectFits(page);
  });

  test('换到原地址：/crm/new/cashier 跳过来，侧栏「新版」一栏不再列；页头没有新版互跳；旧版删了，没有「旧版」按钮，-old 跳回原地址', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/crm/new/cashier');
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-cashier')).toHaveCount(0);

    // 2026-12-04 收银需求 05：页头「新版 收银台 点单 ……」那一行去掉了，各页由侧栏原入口进
    await expect(page.getByTestId('frontline-links')).toHaveCount(0);

    // 8.3.23 起旧版删了（店主 2026-12-03 QM9）：页头没有「旧版」按钮，-old（书签、站内通知里还有）跳回原地址
    await expect(page.getByTestId('cashier-old')).toHaveCount(0);
    await page.goto(`${NEW_URL}-old`);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
  });

  test('没有前台权限的账号（物资经办）直接打开原地址、-old、/crm/new/cashier：都进不去，被带回去，侧栏也没有这个入口', async ({ page }) => {
    // 这个账号的首页不在门店导航里，直接用接口登录再开页面
    const res = await page.request.post('/api/auth/login', { data: { username: 'lixiao', password: PASSWORD } });
    expect(res.ok(), await res.text()).toBe(true);
    const me = (await res.json()) as { permissions: string[] };
    test.skip(me.permissions.includes('frontdesk.read'), '演示账号 lixiao 的权限和预期的不一样（应该没有前台权限）');

    for (const path of [NEW_URL, `${NEW_URL}-old`, '/crm/new/cashier']) {
      await page.goto(path);
      await expect(page, path).not.toHaveURL(/\/crm\/(new\/)?cashier(-old)?(\?|$)/);
    }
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
    // 应收：结账区是关键金额；小票上照打印的样子写一行，数一样（收银台抢救 2026-12-05：关键金额只留结账区一处）
    await expect(dueKey(page)).toHaveText(/^¥[\d,]+\.\d{2}$/);
    const due = (await dueKey(page).textContent())!;
    await expect(page.getByTestId('receipt-due')).toHaveText(due);
    await expect(page.getByTestId('receipt').locator('[data-money="key"]')).toHaveCount(0);
    await expect(page.getByTestId('checkout-start')).toBeEnabled();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // 结账中只有一种退出方式（需求方 2026-12-01）：Esc 按一次只提示，再按一次才放下这一组。提示就写在左栏「放下这组」按钮上（SY1），不弹到屏幕顶上
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('team-drop')).toHaveAttribute('data-armed', 'true');
    await expect(page.getByTestId('team-drop')).toContainText('再按一次 Esc 放下这一组');
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('bill-tag')).toHaveCount(0);
    await expect(page.getByTestId('bill-main')).toContainText('敲牌号开始');
    await expect(page).not.toHaveURL(/[?&]v=/);
  });

  test('F 键：F4 减免、F3 打折、F2 外出在命令栏上面就地问一句，Esc 退回；「?」打开快捷键表；Esc 一层层退', async ({ page }) => {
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

    // F2 外出（AW5；原来空着，促销藏起来了 CX59 G1）：就地问一句（锁着的问回来没有），Esc 退回，什么都没锁。
    // 这条只读、不开班：此刻没开班的只提示「还没开班」（开没开看前面的用例跑过什么）
    await page.keyboard.press('F2');
    const awayAsk = ask.filter({ hasText: '外出' });
    await expect(awayAsk.or(page.locator('[aria-live="polite"]').getByText('还没开班', { exact: true }))).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    if (await awayAsk.isVisible()) await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(page.getByText('暂未开放')).toHaveCount(0);

    // 「?」打开快捷键表（CX59 G5）：F 键跟着命令读，能打印；Esc 关掉
    await page.keyboard.press('?');
    const keys = page.getByTestId('cashier-keys');
    await expect(keys).toContainText('F12');
    await expect(keys).toContainText('全组离场 ↔ 全部不管');
    await expect(page.getByTestId('keys-print')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(keys).toHaveCount(0);
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);

    // 再按 Esc 两次：退回没打开手牌的样子（上面几步都没有改这张牌）；第一次只提示
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('bill-tag')).toHaveCount(0);
    await expect(page.getByTestId('bill-main')).toContainText('敲牌号开始');
  });

  test('结账中不会意外退出：删字、敲数字、敲项目都还在；滴别组的在店手牌加进这次结账；门票那一行能选中、单项优惠有提示；⇧空格标「留下 · 先付到现在」', async ({ page }) => {
    await login(page, 'linlan');
    const all = (await boardTags(page)).filter((t) => t.visit);
    const tag = all.find((t) => !t.visit!.groupNo) ?? all[0];
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const other = all.find((t) => t.visit!.id !== tag!.visit!.id && (!t.visit!.groupNo || t.visit!.groupNo !== tag!.visit!.groupNo));
    await openDesk(page);
    await openTag(page, tag!.code);
    const url = page.url();

    // 敲字再删光、敲数字：都还开着这一组（需求方 2026-12-01：结账只有 Esc 两次 / 「放下这组」能退出）
    await page.keyboard.type('abc', { delay: HAND_DELAY });
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await page.keyboard.type('9', { delay: HAND_DELAY });
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await expect(page.getByTestId('team-scan-hint')).toBeVisible();
    await page.keyboard.press('Backspace');
    expect(page.url()).toBe(url);

    // 滴一张别组的在店手牌：先问一句（CX40），Esc 不加；再滴一次回车加进这次结账，不换组
    if (other) {
      await page.keyboard.type(other.code, { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('ask-panel')).toContainText(`${other.code} 是别组的手牌`);
      await page.keyboard.press('Escape');
      await expect(page.getByText(`没有加 ${other.code}`)).toBeVisible();
      await expect(page.getByTestId(`team-tag-${other.code}`)).toHaveCount(0);
      await page.keyboard.type(other.code, { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('ask-panel')).toContainText(`${other.code} 是别组的手牌`);
      await page.keyboard.press('Enter');
      await expect(page.getByText(`手牌 ${other.code} 加入这次结账`)).toBeVisible();
      await expect(page.getByTestId(`team-tag-${other.code}`)).toContainText('加入本单');
      await expect(page.getByTestId('desk-status-merged')).toHaveText('加入本单 1 张'); // 结账区常驻（CX59 G2）
      await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    }

    // 门票：↑ 选中，F5 赠送打开门票的那一问（8.3.32：门票能打折、赠送、改价），Esc 收起；Del 提示门票不能退项
    const ticket = page.getByTestId('line-ticket');
    if (await ticket.count()) {
      for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
      await expect(ticket).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('F5');
      await expect(page.getByRole('group', { name: '门票' })).toContainText('赠送');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('group', { name: '门票' })).toHaveCount(0);
      await page.keyboard.press('Delete');
      await expect(page.getByText('门票按票种和在店时长算，不能退项')).toBeVisible();
    }
    // 买单不离场（CX11，店主 2026-12-07；12-12 起左栏照这个名字写，原来叫「留下 · 先付到现在」）：⇧空格把焦点这张标上，再按一次回到「这次不管」；
    // 不当场收，F12 / 回车和离场的一起收（下面「⇧空格 买单不离场」那条看收全额）
    const count = page.getByTestId('team-count');
    await page.keyboard.press('Shift+Space');
    await expect(count).toHaveAttribute('data-stay', '1');
    await expect(count).toContainText('买单不离场 1');
    await expect(page.getByTestId('ask-panel')).toHaveCount(0);
    await page.keyboard.press('Shift+Space');
    await expect(count).toHaveAttribute('data-stay', '0');
    await expect(page.getByText('「买单不离场」暂未开放')).toHaveCount(0);
    // 命令栏敲「/买单不离场」（QY5，店主 2026-12-11）：与 ⇧空格 一样只标记、再敲一次改回，不当场弹收款
    for (const stay of ['1', '0']) {
      await page.keyboard.press('/');
      await page.keyboard.type('mdblc', { delay: HAND_DELAY });
      await expect(page.getByTestId('cmd-matches')).toContainText('买单不离场');
      await page.keyboard.press('Enter');
      await expect(count).toHaveAttribute('data-stay', stay);
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
    }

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

    await page.keyboard.type('Z9999', { delay: HAND_DELAY });
    await expect(page.getByTestId('cashier-search')).toHaveValue('Z9999');
    await expect(page.getByTestId('team-tags')).toContainText('在店的手牌里没有「Z9999」');
    await page.keyboard.press('Enter');
    await expect(page.getByText('没有牌号「Z9999」')).toBeVisible();
    await expect(page.getByTestId('bill-tag')).toHaveCount(0);
  });

  // 店主 2026-12-20：收银台分「下单」（出单）与「补单」（不出单）两个入口，一眼分得开、不误操作。只打开看，不挂账
  test('/xd 打开下单台（徽标「出单」、按钮写出单），/bd 打开补单台（徽标「不出单」）；「加东西」只有这两条', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await openDesk(page);
    await openTag(page, tag!.code);
    for (const [word, desk, badge, button] of [
      ['xd', 'cashier-order-desk', '出单', '出单并挂到'],
      ['bd', 'supplement-desk', '不出单', '（不出单）'],
    ] as const) {
      await page.keyboard.press('/');
      await page.keyboard.type(word, { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      const shown = page.getByTestId(desk);
      await expect(shown).toBeVisible();
      await expect(shown.getByTestId('add-items-mode-badge')).toHaveText(badge);
      await expect(shown.getByTestId('add-items-submit')).toContainText(button);
      await page.keyboard.press('Escape');
      await expect(shown).toHaveCount(0);
    }
    await page.getByTestId('cmd-more').click();
    const more = page.getByTestId('cmd-more-list');
    await expect(more).toContainText('下单');
    await expect(more).not.toContainText('买角');
    await expect(more).not.toContainText('补录纸质单');
    await page.getByTestId('cmd-more').click();
  });

  // 试营业前排查（2026-12-31）：原来按整个窗口有多宽分栏，嵌在中栏里时项目格子只剩 50 像素宽，看不见名字、价钱叠在一起。只打开看，不挂账
  test('下单台按自己这一块的宽度分栏：D3 系统缩放、小米平板、iPad 上项目格子两列、看得见名字，1920 照旧三列', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '自己换窗口大小看，只跑一次');
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await openDesk(page);
    await openTag(page, tag!.code);
    await page.keyboard.press('/');
    await page.keyboard.type('xd', { delay: HAND_DELAY });
    await page.keyboard.press('Enter');
    const desk = page.getByTestId('cashier-order-desk');
    // 项目格子（名字带 title 的那一块往上的整张卡片）
    const cards = desk.locator('[data-testid^="item-"]:has([title])');
    await expect(cards.first()).toBeVisible();
    for (const [width, height, columns] of [
      [1280, 720, 2],
      [1355, 903, 2],
      [1194, 834, 2],
      [1920, 1080, 3],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(() => cards.evaluateAll((els) => els.filter((e) => Math.abs(e.getBoundingClientRect().top - els[0]!.getBoundingClientRect().top) < 2).length), { message: `${width}×${height} 一排几张` })
        .toBe(columns);
      const box = (await cards.first().boundingBox())!;
      expect(box.width, `${width}×${height} 项目格子的宽度`).toBeGreaterThanOrEqual(110);
      const cart = (await desk.getByRole('complementary', { name: '本次挂账' }).boundingBox())!;
      expect(cart.x + cart.width, `${width}×${height} 本次下单在左、不盖住项目`).toBeLessThanOrEqual(box.x);
    }
    await page.keyboard.press('Escape');
    await expect(desk).toHaveCount(0);
  });

  test('「/」敲命令：/bd 对上补单、加入本单（旧叫法并单也认），Esc 收起；「更多」里是其余命令', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);
    await page.keyboard.press('/');
    await page.keyboard.type('bd', { delay: HAND_DELAY });
    await expect(page.getByTestId('cashier-search')).toHaveValue('/bd');
    const matches = page.getByTestId('cmd-matches');
    await expect(matches).toContainText('补单');
    await expect(matches).toContainText('加入本单');
    await page.keyboard.press('Escape');
    await expect(matches).toHaveCount(0);
    // 改了叫法的命令敲旧拼音照样找得到（CX59 G4）：ycsp 移除手牌 → 移出同行；
    // XD8（店主 2026-12-20）并掉的敲旧名字到并进去的那条：jdd 仅打单 → 打单，wcjl 外出记录 → 外出清单
    for (const [word, name] of [
      ['ycsp', '移出同行'],
      ['jdd', '打单'],
      ['wcjl', '外出清单'],
    ] as const) {
      await page.keyboard.press('/');
      await page.keyboard.type(word, { delay: HAND_DELAY });
      await expect(matches).toContainText(name);
      await page.keyboard.press('Escape');
      await expect(matches).toHaveCount(0);
    }

    await page.getByTestId('cmd-more').click();
    const more = page.getByTestId('cmd-more-list');
    await expect(more).toContainText('单独结账');
    await expect(more).toContainText('外出清单');
    await expect(more).toContainText('历史账单');
    for (const gone of ['审批中心', '附加费', '操作日志']) await expect(more).not.toContainText(gone);
    // XD8 并掉的不再单列：全组离场、全部不管留在左栏和 Ctrl+A；仅打单、锁单并进 F9 打单；撤下备注并进备注；外出记录并进外出清单
    for (const id of ['together', 'none', 'printonly', 'lock', 'unnote', 'awayRecords']) await expect(more.getByTestId(`cmd-all-${id}`)).toHaveCount(0);
    await expect(more.getByTestId('cmd-all-print')).toContainText('打单');
    await page.getByTestId('cmd-more').click();
    await expect(more).toHaveCount(0);
  });

  // 8.3.21 换到原地址之前补的（docs/FRONTLINE_MERGE.md，第一组）：只读的几条
  test('8.3.21 补：会员手牌的抬头写卡号、手机打码、本金与赠金；门票行写下一次跳档的时刻与金额、会员浴票延迟（只读，金额用改过的接口固定）', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const id = tag!.visit!.id;
    let endAt: string | null = null;
    // 只改这一页取到的这张手牌的账单：记上一位会员（本金 ¥1,234.00、赠金 ¥56.00），门票 1 小时后跳到 ¥998.00、会员浴票延迟 30 分钟
    await page.route(new RegExp(`/api/frontdesk/visits/${id}$`), async (route) => {
      const res = await route.fetch();
      const real = (await res.json()) as Record<string, unknown>;
      await route.fulfill({
        response: res,
        json: {
          ...real,
          member: { id: 990_001, memberNo: 'E2E0001', name: 'E2E 余额会员', phone: '13800001234', gender: null, status: 'active', principalBalance: 123_400, bonusBalance: 5_600 },
          ticket: {
            typeId: 1,
            name: '不含餐',
            price12h: 49_900,
            price24h: 99_800,
            segments: 1,
            tierLabel: '12 小时档',
            amount: 49_900,
            nextJumpAt: new Date(Date.now() + 3_600_000).toISOString(),
            nextAmount: 99_800,
            endAt,
            extension: { minutes: 30, benefitId: 1, code: 'E2E', name: '浴票延迟' },
          },
        },
      });
    });
    await openDesk(page);
    await openTag(page, tag!.code);
    const balance = page.getByTestId('bill-member-balance');
    await expect(balance).toContainText('E2E0001');
    await expect(balance).toContainText('本金 ¥1,234.00');
    await expect(balance).toContainText('赠金 ¥56.00');
    // 手机打码：尾号在，整串不出现
    await expect(balance).toContainText('1234');
    await expect(balance).not.toContainText('13800001234');
    await expect(page.getByTestId('bill-ticket-next')).toContainText(/\d{2}:\d{2} 后 ¥998\.00/);
    await expect(page.getByTestId('bill-ticket-extension')).toContainText('会员浴票延迟 30 分钟');
    const ticket = page.getByTestId('line-ticket');
    await expect(ticket).toContainText('按在店时长计');

    // 反结账后门票已停表，不再同时提示按这一次结账计时。
    endAt = new Date().toISOString();
    await page.reload();
    await expect(page.getByTestId('bill-ticket-next')).toContainText(/按第一次结账 \d{2}:\d{2} 计/);
    await expect(ticket).not.toContainText('结账那一刻为准');
    await expect(ticket).toContainText('会员浴票延迟 30 分钟');
  });

  test('8.3.21 补：结账记录（「/」敲 jzjl，或历史账单里的「换日子 · 搜单 · 汇总」）打开柚子的结账记录，能换营业日、有当天汇总、能搜单（只读）', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);
    await page.keyboard.press('/');
    await page.keyboard.type('jzjl', { delay: HAND_DELAY });
    await expect(page.getByTestId('cmd-matches')).toContainText('结账记录');
    await page.keyboard.press('Enter');
    const records = page.getByRole('dialog').filter({ hasText: '结账记录' });
    await expect(records).toBeVisible();
    await expect(records.getByTestId('checkout-records-date')).toBeVisible();
    await expect(records.getByTestId('checkout-records-summary')).toContainText('营业额（与日结一致）');
    // 今天有结过的单就搜它的牌号：能筛出来
    const today = await getJson<{ checkoutNo: string; tagCodes: string[] }[]>(page, '/api/frontdesk/checkouts');
    const one = today.find((c) => c.tagCodes.length > 0);
    if (one) {
      await records.getByTestId('checkout-records-find').fill(one.tagCodes[0]!);
      await expect(records.getByTestId('checkout-records')).toContainText(one.checkoutNo);
    }
    // 店主有「查往日账」：能看前一晚的单
    await records.getByRole('button', { name: '前一晚的单' }).click();
    await expect(records.getByTestId('checkout-records-summary')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(records).toHaveCount(0);

    // 历史账单页签里也有入口
    await page.getByTestId('mid-tab-hist').click();
    await page.getByTestId('hist-records').click();
    await expect(page.getByRole('dialog').filter({ hasText: '结账记录' }).getByTestId('checkout-records-date')).toBeVisible();
  });

  test('历史账单：选好一张以后别的收银台又结了一单，回车打开的还是选中的那一张（只读）', async ({ page }) => {
    await login(page, 'linlan');
    const at = Date.now() + 3_600_000; // 排在今天真的结账单前面
    const fake = (n: number) => ({
      id: 990800 + n,
      checkoutNo: `E2EJZ${n}`,
      status: 'completed',
      totalAmount: 1000 * n,
      tagCodes: [`A99${n}`],
      tableNames: [],
      methods: ['cash'],
      operatorName: 'E2E',
      createdAt: new Date(at + n * 60_000).toISOString(),
      businessDate: '2027-01-01',
      backfillSlipNo: null,
      refundedAmount: 0,
    });
    let list = [fake(2), fake(1)];
    await page.route(
      (u) => u.pathname === '/api/frontdesk/checkouts',
      async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: [...list, ...((await res.json()) as unknown[])] });
      },
    );
    const opened: string[] = [];
    await page.route(/\/api\/frontdesk\/checkouts\/9908\d\d$/, (route) => {
      opened.push(new URL(route.request().url()).pathname.split('/').pop()!);
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '假的结账单' } } });
    });
    await openDesk(page);
    await page.getByTestId('mid-tab-hist').click();
    await expect(page.getByText('E2EJZ1').first()).toBeVisible();
    await page.getByTestId('mid-tab-hist').evaluate((el) => (el as HTMLElement).blur());
    await page.keyboard.press('ArrowDown');
    list = [fake(3), ...list];
    await expect(page.getByText('E2EJZ3').first()).toBeVisible({ timeout: 70_000 });
    await page.keyboard.press('Enter');
    await expect.poll(() => opened[0]).toBe('990801');
  });

  test('结账记录：↓ 选好一张以后别的收银台又结了一单，回车打开的还是选中的那一张（只读）', async ({ page }) => {
    await login(page, 'linlan');
    const fake = (n: number) => ({
      id: 990900 + n,
      checkoutNo: `E2EJL${n}`,
      status: 'completed',
      totalAmount: 1000 * n,
      tagCodes: [`A98${n}`],
      tableNames: [],
      methods: ['cash'],
      operatorName: 'E2E',
      createdAt: new Date(Date.now() + n * 60_000).toISOString(),
      businessDate: '2027-01-01',
      backfillSlipNo: null,
      refundedAmount: 0,
    });
    let list = [fake(3), fake(2), fake(1)];
    await page.route(
      (u) => u.pathname === '/api/frontdesk/checkouts',
      async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: [...list, ...((await res.json()) as unknown[])] });
      },
    );
    const opened: string[] = [];
    await page.route(/\/api\/frontdesk\/checkouts\/9909\d\d$/, (route) => {
      opened.push(new URL(route.request().url()).pathname.split('/').pop()!);
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '假的结账单' } } });
    });
    await openDesk(page);
    await page.keyboard.press('/');
    await page.keyboard.type('jzjl', { delay: HAND_DELAY });
    await expect(page.getByTestId('cmd-matches')).toContainText('结账记录');
    await page.keyboard.press('Enter');
    const records = page.getByRole('dialog').filter({ hasText: '结账记录' });
    await expect(records.getByTestId('checkout-records')).toContainText('E2EJL1');
    const find = records.getByTestId('checkout-records-find');
    await find.focus();
    await find.press('ArrowDown');
    await find.press('ArrowDown');
    list = [fake(4), ...list];
    await expect(records.getByTestId('checkout-records')).toContainText('E2EJL4', { timeout: 40_000 });
    await find.press('Enter');
    await expect.poll(() => opened[0]).toBe('990901');
  });

  test('敲牌号末几位、↓ 选好一张以后在店手牌变了：回车打开的还是选中的那一张；选中的那张离场了就提示重新选，不开旁边那张（只读）', async ({ page }) => {
    await login(page, 'linlan');
    // 看板里加几张假的在店手牌，末三位一样；打开哪一张看它取哪一次来访
    const ids: Record<string, number> = { A7653: 990701, B7653: 990702, C7653: 990703, D7653: 990704 };
    let shown = ['B7653', 'C7653', 'D7653'];
    await page.route(
      (u) => u.pathname === '/api/frontdesk/board',
      async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as { tags: (BoardTag & { id: number })[] };
        const one = body.tags.find((t) => t.visit && !t.visit.groupNo) ?? body.tags.find((t) => t.visit)!;
        const more = shown.map((code) => ({ ...one, id: ids[code]!, code, visit: { ...one.visit!, id: ids[code]!, groupNo: null } }));
        await route.fulfill({ response: res, json: { ...body, tags: [...body.tags.filter((t) => !t.code.endsWith('653')), ...more] } });
      },
    );
    const opened: number[] = [];
    await page.route(/\/api\/frontdesk\/visits\/9907\d\d$/, (route) => {
      opened.push(Number(new URL(route.request().url()).pathname.split('/').pop()));
      return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '假的来访' } } });
    });
    await openDesk(page);
    const pick = async () => {
      await page.keyboard.type('653', { delay: HAND_DELAY });
      await expect(page.getByTestId('queue-D7653')).toBeVisible();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('queue-C7653')).toHaveAttribute('data-cursor', 'true');
    };
    await pick();
    shown = ['A7653', ...shown];
    await expect(page.getByTestId('queue-A7653')).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Enter');
    await expect.poll(() => opened[0]).toBe(ids.C7653);

    opened.length = 0;
    shown = ['B7653', 'C7653', 'D7653'];
    await openDesk(page);
    await pick();
    shown = ['B7653', 'D7653'];
    await expect(page.getByTestId('queue-C7653')).toHaveCount(0, { timeout: 30_000 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    expect(opened).toEqual([]);
    await expect(page.getByText('刚才选中的那张已经不在店了').first()).toBeVisible();
    // ↓ 选好再按就打开
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('queue-D7653')).toHaveAttribute('data-cursor', 'true');
    await page.keyboard.press('Enter');
    await expect.poll(() => opened[0]).toBe(ids.D7653);
  });

  test('先敲的手牌还在当场重取看板、接着打开了另一张：取回来不切回先敲的；滴牌也一样（只读）', async ({ page }) => {
    await login(page, 'linlan');
    const [first, second] = (await boardTags(page)).filter((t) => t.visit && !t.visit.groupNo).map((t) => t.code);
    expect(second, '要两张没有同行的在店手牌').toBeTruthy();
    // 别处刚发的那张：看板还没跟上时是空着的；按了回车、当场重取的那一次压住
    let fresh = false;
    let reads = 0;
    let gate: Promise<void> | null = null;
    let release = () => {};
    await page.route(
      (u) => u.pathname === '/api/frontdesk/board',
      async (route) => {
        reads += 1;
        if (gate) await gate;
        const res = await route.fetch();
        const body = (await res.json()) as { tags: BoardTag[] };
        await route.fulfill({ response: res, json: fresh ? body : { ...body, tags: body.tags.map((t) => (t.code === first ? { ...t, visit: null } : t)) } }).catch(() => undefined);
      },
    );
    await page.route(
      (u) => u.pathname === '/api/frontdesk/tags/by-card',
      async (route) => {
        const t = (await boardTags(page)).find((x) => x.code === first)!;
        await route.fulfill({ json: { found: true, cardUid: 'E2ELATE01', tag: { ...t, visit: undefined }, state: 'free', visit: null } });
      },
    );
    const late = async (by: () => Promise<void>) => {
      fresh = false;
      gate = null;
      await openDesk(page);
      await expect(page.getByTestId(`queue-${second}`)).toBeVisible();
      await expect(page.getByTestId(`queue-${first}`)).toHaveCount(0);
      const held = new Promise<void>((r) => (release = r));
      gate = held;
      const before = reads;
      await by();
      await expect.poll(() => reads).toBeGreaterThan(before);
      await openTag(page, second!);
      fresh = true;
      gate = null;
      release();
      await expect(page.getByTestId(`queue-${first}`).or(page.getByTestId('bill-tag'))).toBeVisible();
      await page.waitForTimeout(1_500);
      await expect(page.getByTestId('bill-tag')).toHaveText(second!);
    };
    try {
      await late(async () => {
        await page.keyboard.type(first!, { delay: HAND_DELAY });
        await expect(page.getByTestId('cashier-search')).toHaveValue(first!);
        await page.keyboard.press('Enter');
      });
      await late(() => swipeCard(page, 'E2ELATE01', 8));
    } finally {
      release();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  test('8.3.21 补：找客人（「/」敲 zkr）按手机尾号、会员姓名找到在店客人，点一下打开这张手牌（只读）', async ({ page }) => {
    await login(page, 'linlan');
    const tags = (await getJson<{ tags: { code: string; visit: { id: number; memberName: string | null; memberPhoneTail: string | null } | null }[] }>(page, '/api/frontdesk/board')).tags;
    const tag = tags.find((t) => t.visit?.memberPhoneTail && t.visit.memberName);
    test.skip(!tag, '演示库里此刻没有在店的会员');
    await openDesk(page);
    await page.keyboard.press('/');
    await page.keyboard.type('zkr', { delay: HAND_DELAY });
    await expect(page.getByTestId('cmd-matches')).toContainText('找客人');
    await page.keyboard.press('Enter');
    const input = page.getByTestId('find-guest-input');
    await expect(input).toBeVisible();
    await input.fill(tag!.visit!.memberPhoneTail!);
    await expect(page.getByTestId(`find-guest-${tag!.code}`)).toBeVisible();
    await input.fill(tag!.visit!.memberName!);
    await page.getByTestId(`find-guest-${tag!.code}`).click();
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await expect(page).toHaveURL(new RegExp(`[?&]v=${tag!.visit!.id}\\b`));
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  });

  test('8.3.21 补：发放签赠（「/」敲 ffqz）：没有「发放签赠」权限的账号只提示，不打开签赠框（只读）', async ({ page }) => {
    await login(page, 'xiaozhou');
    const me = await getJson<{ permissions: string[] }>(page, '/api/auth/me');
    test.skip(me.permissions.includes('gift.issue'), '演示账号 xiaozhou 有发放签赠的权限（应该没有）');
    await openDesk(page);
    await page.keyboard.press('/');
    await page.keyboard.type('ffqz', { delay: HAND_DELAY });
    await expect(page.getByTestId('cmd-matches')).toContainText('发放签赠');
    await page.keyboard.press('Enter');
    await expect(page.getByText('这个账号没有发放签赠的权限')).toBeVisible();
    await expect(page.getByTestId('gift-issue-dialog')).toHaveCount(0);
  });

  test('8.3.21 补（第二批）：明细行写技师、出菜；明细上面列出钟单、没上齐的菜、客房、计费房间（能就地退房、结束使用、勾没上钟的）；备注写经办人、撤下的折起来；没选票种也有门票行（只读，接口用改过的固定）', async ({
    page,
  }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const id = tag!.visit!.id;
    const code = tag!.code;
    const at = new Date().toISOString();
    const fakeLine = (over: Record<string, unknown>) => ({
      source: 'other',
      itemId: null,
      tier: null,
      unitPrice: 1000,
      quantity: 1,
      amount: 1000,
      status: 'active',
      postKey: 'e2e',
      businessDate: at.slice(0, 10),
      postedById: 1,
      postedByName: 'E2E',
      postedAt: at,
      voidReason: null,
      voidedByName: null,
      voidedAt: null,
      backfill: null,
      technician: null,
      kitchen: null,
      sessionId: null,
      addonOf: null,
      ...over,
    });
    const remark = (over: Record<string, unknown>) => ({ scope: 'single', visitId: id, tagCode: code, groupNo: null, tag: '', createdById: 1, createdAt: at, removed: null, ...over });
    // 只改这一页取到的这张手牌：多两行（一行有技师、一行是还在做的菜）、一条客诉备注和一条撤下的、票种去掉
    await page.route(new RegExp(`/api/frontdesk/visits/${id}$`), async (route) => {
      const res = await route.fetch();
      const real = (await res.json()) as { lines: unknown[] } & Record<string, unknown>;
      await route.fulfill({
        response: res,
        json: {
          ...real,
          ticket: null,
          lines: [
            ...real.lines,
            fakeLine({ id: 990_101, source: 'therapist', name: 'E2E 推拿', technician: { id: 1, techNo: 'E2E1', name: '测试', callType: 'designated' } }),
            fakeLine({ id: 990_102, source: 'dining', name: 'E2E 炒饭', kitchen: { status: 'cooking', note: '少辣', orderNo: 'E2E' } }),
          ],
          remarks: [
            remark({ id: 990_201, tag: '客诉', note: 'E2E 嫌水温低', createdByName: 'E2E 前台' }),
            remark({ id: 990_202, note: 'E2E 写错的一条', createdByName: 'E2E 前台', removed: { byName: 'E2E 经理', at, reason: '内容写错' } }),
          ],
        },
      });
    });
    // 结账核对：这张牌要补票种；一张没上钟的钟单、一道还在做的菜、一间住着的客房、一间按时长收费的派对房
    await page.route(/\/api\/frontdesk\/checkout-preview\?/, async (route) => {
      const res = await route.fetch();
      const real = (await res.json()) as { visits: { visitId: number }[] } & Record<string, unknown>;
      await route.fulfill({
        response: res,
        json: {
          ...real,
          visits: real.visits.map((x) => (x.visitId === id ? { ...x, needsTicket: true } : x)),
          sessions: [{ sessionNo: 'E2E-S1', tagCode: code, techNo: 'E2E1', techName: '测试', itemName: 'E2E 推拿', clocks: 1, status: 'waiting' }],
          dishes: [{ tagCode: code, name: 'E2E 炒饭', quantity: 1, status: 'cooking' }],
          rooms: [{ stayId: 990_301, tagCode: code, roomNo: 'E2E01', stayNo: 'E2E-ST1' }],
          usages: [{ usageId: 990_401, usageNo: 'E2E-U1', tagCode: code, spaceCode: 'E2EP', spaceName: 'E2E 派对房', priced: true, minutes: 90, estimate: 12_000 }],
        },
      });
    });
    await openDesk(page);
    await openTag(page, code);
    // 明细行：技师号与点钟、出菜状态与口味备注
    await expect(page.getByTestId('line-990101-technician')).toContainText('E2E1 号 测试 · 点钟');
    await expect(page.getByTestId('line-990102-kitchen')).toContainText(`${KITCHEN_STATUS_LABELS.cooking}（少辣）`);
    // 结账前的提醒：在明细上面，不用进收款也看得到；有好几类时合成一条「提醒（N）」，默认收起、点开再看（CX59 G3）
    const notices = page.getByTestId('bill-notices');
    const fold = notices.getByTestId('bill-notices-toggle');
    await expect(fold).toContainText('提醒（4）');
    await expect(fold).toContainText('技师没上钟 · 菜没上齐 · 客房没退 · 计时房间没结束');
    await expect(notices.getByTestId('checkout-sessions')).toHaveCount(0);
    await fold.click();
    await expect(notices.getByTestId('checkout-sessions')).toContainText('E2E1 号 测试 · E2E 推拿 × 1 · 还没上钟');
    const confirm = notices.getByTestId('checkout-sessions-confirm');
    await confirm.check();
    await expect(confirm).toBeChecked();
    await expect(notices.getByTestId('checkout-dishes')).toContainText(`E2E 炒饭 × 1 · ${KITCHEN_STATUS_LABELS.cooking}`);
    await expect(notices.getByTestId('checkout-rooms')).toContainText('客房 E2E01（E2E-ST1）');
    await expect(notices.getByTestId('checkout-room-close-E2E01')).toBeVisible();
    await expect(notices.getByTestId('checkout-usages')).toContainText('E2E 派对房');
    await expect(notices.getByTestId('checkout-usages')).toContainText('房费约 ¥120.00');
    await expect(notices.getByTestId('checkout-usage-end-E2EP')).toBeVisible();
    // 备注：标签、内容、谁写的；撤下的不和在用的混在一起，折起来写「已撤下 1 条」
    const remarks = page.getByTestId('bill-remarks');
    await expect(page.getByTestId('bill-remark-990201')).toContainText('客诉');
    await expect(page.getByTestId('bill-remark-990201')).toContainText('E2E 嫌水温低');
    await expect(page.getByTestId('bill-remark-990201')).toContainText('E2E 前台');
    await expect(page.getByTestId('bill-remark-990202')).toHaveCount(0);
    await expect(remarks.getByTestId('bill-remarks-removed')).toContainText('已撤下 1 条');
    // 没选票种：也有门票这一行；结账区写明是哪张牌、去哪选
    await expect(page.getByTestId('line-ticket')).toContainText('还没选票种');
    await expect(page.getByTestId('checkout-area')).toContainText(`有手牌还没选票种（${code}`);
  });

  test('收银台抢救（店主 2026-12-05）：团队手牌锁了单、押着三笔预付，在收银机 1280×720 上中栏的消费明细照样看得到，不被抬头和「整单优惠与调整」挤没（只读，接口用改过的固定）', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const id = tag!.visit!.id;
    const at = new Date().toISOString();
    const line = (n: number) => ({
      id: 990_500 + n,
      source: 'other',
      itemId: null,
      tier: null,
      name: `E2E 项目 ${n}`,
      unitPrice: 26_800,
      quantity: 1,
      amount: 26_800,
      status: 'active',
      postKey: 'e2e',
      businessDate: at.slice(0, 10),
      postedById: 1,
      postedByName: 'E2E',
      postedAt: at,
      voidReason: null,
      voidedByName: null,
      voidedAt: null,
      backfill: null,
      technician: null,
      kitchen: null,
      sessionId: null,
      addonOf: null,
    });
    const prepay = (n: number) => ({
      id: 990_600 + n,
      depositNo: `E2E-P${n}`,
      visitId: id,
      method: 'cash',
      amount: 10_000,
      memberId: null,
      memberName: null,
      split: null,
      reason: '',
      ref: '',
      kind: 'current_bill_prepay',
      staffName: 'E2E',
      createdAt: at,
      status: 'held',
      refundKind: null,
      refundedByName: null,
      refundedAt: null,
    });
    await page.route(new RegExp(`/api/frontdesk/visits/${id}$`), async (route) => {
      const res = await route.fetch();
      const real = (await res.json()) as Record<string, unknown>;
      await route.fulfill({
        response: res,
        json: { ...real, lines: [1, 2, 3, 4, 5].map(line), deposits: [1, 2, 3].map(prepay), billLock: { lockedAt: at, lockedByName: 'E2E 收银', reason: '客人核对过预打单' } },
      });
    });
    await page.route(new RegExp(`/api/frontdesk/visits/${id}/team$`), (route) =>
      route.fulfill({
        json: {
          team: {
            bookingId: 990_700,
            bookingNo: 'E2E-T1',
            teamName: 'E2E 团队',
            leaderName: '张三',
            leaderPhone: '13800000000',
            packageName: 'E2E 套餐',
            packageNote: '套餐说明写得很长，一行放不下的那种，看看会不会把明细挤没',
            perPersonPriceCents: 59_900,
            ticketTypeName: null,
            payMode: 'all_master',
            coverTicket: true,
            coveredCategories: [],
            coveredItems: [],
            selfPayItems: [],
            specialRequirements: '备注也很长：要靠窗、要安静、结账时开一张发票',
            masterTagCode: tag!.code,
            isMaster: true,
          },
        },
      }),
    );
    await openDesk(page);
    await openTag(page, tag!.code);
    await expect(page.getByTestId('bill-adjust')).toContainText('E2E-P1');
    await expect(page.getByTestId('team-card')).toBeVisible();
    // 明细区至少还有几行高；本手牌的明细行能滚到、看得见（原来抬头和下面几块不缩，明细区被挤到只剩一条吸顶的牌头）
    const box = await page.getByTestId('bill-lines').boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(120);
    const first = page.getByTestId('line-990501');
    await first.scrollIntoViewIfNeeded();
    await expect(first).toBeInViewport();
    await expect(first).toContainText('E2E 项目 1');
  });

  // 第三批（只读）
  test('8.3.21 补（第三批）：班次跨营业日有一行提醒（能展开、能关）；「/」敲 jmss 打开价目试算、敲 zj 打开前台账务自检（只读，班次接口用改过的固定）', async ({ page }) => {
    await login(page, 'linlan');
    // 只把这一页取到的当班改成「从很早的营业日开到现在」（不动真的班次）
    await page.route('**/api/shifts/current', async (route) => {
      const res = await route.fetch();
      const real = (await res.json()) as { shift: Record<string, unknown> | null; today?: string };
      await route.fulfill({ response: res, json: { ...real, shift: { ...(real.shift ?? { id: 990_601 }), shiftNo: 'E2E-跨日', status: 'open', businessDate: '2000-01-01' } } });
    });
    await openDesk(page);
    const cross = page.getByTestId('shift-cross-day');
    await expect(cross).toHaveAttribute('data-slim', 'true');
    await expect(cross).toContainText('这个班次从 1 月 1 日开到现在，请先交班');
    // 窄到手机宽（360）：只截标题，「详情」整个看得见、在这一行里，不超出屏幕（#530：以前跟标题截在一起，被截掉、算超出屏幕）
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 360, height: 800 });
    const more = page.getByTestId('shift-cross-day-more');
    await expect(more).toHaveText('详情');
    await expect(more).toBeInViewport({ ratio: 1 });
    const [m, row] = await Promise.all([more.boundingBox(), page.getByTestId('shift-cross-day-toggle').boundingBox()]);
    expect(m!.x + m!.width, '「详情」在这一行里').toBeLessThanOrEqual(row!.x + row!.width + 0.5);
    expect(m!.x + m!.width, '「详情」不超出屏幕').toBeLessThanOrEqual(360);
    await page.setViewportSize(size);
    await page.getByTestId('shift-cross-day-toggle').click();
    await expect(page.getByTestId('shift-cross-day-detail')).toContainText('E2E-跨日');
    await expect(page.getByTestId('shift-cross-day-more')).toHaveText('收起');
    await page.getByTestId('shift-cross-day-close').click();
    await expect(cross).toHaveCount(0);

    // 价目试算：不开单、不写数据
    await page.keyboard.press('/');
    await page.keyboard.type('jmss', { delay: HAND_DELAY });
    await expect(page.getByTestId('cmd-matches')).toContainText('价目试算');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: '价目试算' })).toBeVisible();
    // 柚子原来的价目试算框：库里有生效的价目表就是试算，没有（新建的演示库没导入）就写先去后台导入
    const trial = page.getByRole('dialog', { name: '价目试算' });
    await expect(trial.getByTestId('price-trial').or(trial.getByText('还没有生效的价目表'))).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '价目试算' })).toHaveCount(0);

    // 前台账务自检：每一项写通过或异常
    await page.keyboard.press('/');
    await page.keyboard.type('zj', { delay: HAND_DELAY });
    await expect(page.getByTestId('cmd-matches')).toContainText('自检');
    await page.keyboard.press('Enter');
    const checks = page.getByRole('dialog', { name: '前台账务自检' });
    await expect(checks).toBeVisible();
    await expect(checks.getByText(/✓ 通过|✗ 异常/).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(checks).toHaveCount(0);
  });

  test('8.3.21 补（第三批）：退项前先说权限——没有「前台更正」的账号选中别人挂的（或早挂的）一项选「退项」，按钮是灰的、写明要谁来退，没有确认按钮（只读）', async ({ page }) => {
    await login(page, 'xiaozhou');
    const me = await getJson<{ staff: { id: number }; permissions: string[] }>(page, '/api/auth/me');
    test.skip(me.permissions.includes('frontdesk.correct'), '演示账号 xiaozhou 有「前台更正」（应该没有）');
    const board = await getJson<{ tags: BoardTag[]; rules: { selfVoidMinutes?: number }; serverTime: string }>(page, '/api/frontdesk/board');
    const selfMinutes = board.rules.selfVoidMinutes ?? 10;
    // 找一张在店手牌上不是自己挂的、或超过规定分钟的一项（不是餐饮：餐饮的菜另走退菜）
    let hit: { code: string; lineId: number } | null = null;
    for (const t of board.tags.filter((x) => x.visit).slice(0, 12)) {
      const v = await getJson<{ lines: { id: number; status: string; source: string; postedById: number; postedAt: string }[] }>(page, `/api/frontdesk/visits/${t.visit!.id}`);
      const l = v.lines.find(
        (x) => x.status === 'active' && x.source !== 'dining' && (x.postedById !== me.staff.id || Date.parse(board.serverTime) - Date.parse(x.postedAt) > (selfMinutes + 1) * 60_000),
      );
      if (l) {
        hit = { code: t.code, lineId: l.id };
        break;
      }
    }
    test.skip(!hit, '演示库里此刻没有别人挂的在店明细');
    await openDesk(page);
    await openTag(page, hit!.code);
    // 点两下：第一下选中、第二下展开单项操作（已经选着的话第一下就展开了，第二下不变）；再按 4 选「退项」
    await page.getByTestId(`line-${hit!.lineId}`).click();
    await page.getByTestId(`line-${hit!.lineId}`).click();
    const strip = page.getByTestId('line-op');
    await expect(strip).toBeVisible();
    await page.keyboard.press('4');
    await expect(page.getByTestId('line-op-void')).toBeDisabled();
    await expect(page.getByTestId('line-op-blocked')).toContainText('前台更正');
    await expect(page.getByTestId('line-op-confirm')).toHaveCount(0);
    // Esc 一层层退：先退回选操作，再收起
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('line-op-blocked')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(strip).toHaveCount(0);
  });

  test('收银台退餐饮的菜（QY3，店主 2026-12-11）：不再让去点单页，写原因回车按退菜的规矩提交、加料一起退；要授权的弹「退菜」当场授权，Esc 不退（只读，接口用改过的固定）', async ({ page }) => {
    await login(page, 'xiaozhou');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const id = tag!.visit!.id;
    const at = new Date().toISOString();
    const line = (over: Record<string, unknown>) => ({
      source: 'dining',
      itemId: null,
      tier: null,
      quantity: 1,
      status: 'active',
      postKey: 'e2e',
      businessDate: at.slice(0, 10),
      postedById: 1,
      postedByName: 'E2E',
      postedAt: at,
      voidReason: null,
      voidedByName: null,
      voidedAt: null,
      backfill: null,
      technician: null,
      kitchen: { status: 'served', note: '', orderNo: 'E2E' },
      sessionId: null,
      addonOf: null,
      ...over,
    });
    // 只改这一页取到的这张手牌：多一道别人点的菜（¥88）和挂在它上面的一份加料
    await page.route(new RegExp(`/api/frontdesk/visits/${id}$`), async (route) => {
      const res = await route.fetch();
      const real = (await res.json()) as { lines: unknown[] } & Record<string, unknown>;
      await route.fulfill({
        response: res,
        json: {
          ...real,
          lines: [...real.lines, line({ id: 990_301, name: 'E2E 剁椒鱼头', unitPrice: 8800, amount: 8800 }), line({ id: 990_302, name: 'E2E 加面', unitPrice: 500, amount: 500, addonOf: 990_301 })],
        },
      });
    });
    // 退菜接口不真退：照服务端的说法回「要当场授权」，记下页面提交了什么
    const sent: Record<string, unknown>[] = [];
    await page.route('**/api/frontdesk/lines/990301/void', async (route) => {
      sent.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ status: 403, json: { error: { code: 'VOID_NEEDS_GRANT', message: '「E2E 剁椒鱼头」¥88.00 超过小额退菜上限 ¥50.00，请值班经理及以上当场授权后再退' } } });
    });
    await openDesk(page);
    await openTag(page, tag!.code);
    await page.getByTestId('line-990301').click();
    await page.getByTestId('line-990301').click();
    const strip = page.getByTestId('line-op');
    await expect(strip).toBeVisible();
    await page.keyboard.press('4');
    await expect(strip).not.toContainText('先到餐饮点单页退');
    await expect(strip).toContainText('连同加料「E2E 加面」一起退');
    // 原因只写 1 个字按回车：不提交，写明还差什么；接着写够就能退（cash4-2）
    await page.getByTestId('line-op-reason').fill('退');
    await page.getByTestId('line-op-reason').press('Enter');
    await expect(page.getByTestId('line-op-why')).toContainText('退项原因至少写 2 个字');
    expect(sent).toEqual([]);
    await page.getByTestId('line-op-reason').fill('客人不要了');
    await expect(page.getByTestId('line-op-why')).toHaveCount(0);
    await page.getByTestId('line-op-reason').press('Enter');
    const dialog = page.getByRole('dialog').filter({ hasText: '退菜（超过小额上限）' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('E2E 剁椒鱼头');
    expect(sent).toEqual([{ reason: '客人不要了', withAddons: true }]);
    // 不授权就关掉：这一项照旧在、单项操作还开着，没提示退成
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(strip).toBeVisible();
    await expect(page.getByText('已退「E2E 剁椒鱼头')).toHaveCount(0);
  });
});

test.describe('前端线 · 收银台（新版）· 带着地址参数过来与结果待确认', () => {
  test('v + resume：押金类只打开手牌、用完的参数去掉；退款单在新版打开结账记录；批准反结账去收银申请页；发牌类转去发卡台（原地址）', async ({ page }) => {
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

    // 8.3.21 补（「F9 直接进收款」不改键位，进收款用 F12 / 回车 / 带 resume=checkout）：带 resume=checkout 过来直接在收款，参数去掉
    // 这张牌要是还住着客房、有计费房间没结束、没选票种，就停在账单上写原因（这几种不能直接收款）
    const pre = await getJson<{ visits: { needsTicket: boolean }[]; rooms?: unknown[]; usages?: { priced?: boolean }[] }>(page, `/api/frontdesk/checkout-preview?ids=${id}`);
    const payable = !pre.visits.some((x) => x.needsTicket) && !(pre.rooms ?? []).length && !(pre.usages ?? []).some((u) => u.priced);
    await page.goto(`${NEW_URL}?v=${id}&resume=checkout`);
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    await expect(page).not.toHaveURL(/resume=/);
    if (payable) {
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      // 只进了收款、什么都没收：Esc 退回账单
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('pay-dock')).toHaveCount(0);
    }

    // 退款单、收银申请：同旧版，在新版打开结账记录（没带结账单号就是列表），不转回旧版；用完的参数去掉
    await page.goto(`${NEW_URL}?resume=checkout_refund`);
    await expect(page.getByRole('dialog', { name: '结账记录' })).toBeVisible();
    await expect(page).toHaveURL(/\/crm\/cashier(\?|$)/);
    await expect(page).not.toHaveURL(/resume=/);
    await page.keyboard.press('Escape');

    // 批准反结账申请：去「收银申请」页（同页顶横幅）
    await page.goto(`${NEW_URL}?resume=cashier_void_approve`);
    await expect(page).toHaveURL(/\/crm\/cashier-requests(\?|$)/);

    // 发牌、异常登记在发卡台处理
    await page.goto(`${NEW_URL}?resume=checkin`);
    await expect(page).toHaveURL(/\/crm\/frontdesk(\?|$)/);
    await expect(page.getByTestId('issue-desk')).toBeVisible();
  });

  test('反结账申请没收到回话：结账记录里只出现一块待确认，不打开退款那一块（rel4-1）；确认作废以后还能再申请', async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 1280, '会登记一个作废编号，只在门店电脑尺寸执行一次');
    await login(page, 'ajie');
    const me = await getJson<{ permissions: string[]; today: string }>(page, '/api/auth/me');
    test.skip(me.permissions.includes('frontdesk.checkoutVoid') || !me.permissions.includes('frontdesk.checkout'), '演示账号 ajie 应该能收银、不能直接反结账');
    let id: number | null = null;
    for (const n of [0, 1, 2, 3]) {
      const date = new Date(Date.parse(`${me.today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
      const rows = await getJson<{ id: number; status: string }[]>(page, `/api/frontdesk/checkouts?date=${date}`);
      for (const c of rows.filter((x) => x.status === 'completed')) {
        const d = await getJson<{ refunds?: unknown[] }>(page, `/api/frontdesk/checkouts/${c.id}`);
        if (!(d.refunds ?? []).length) id = c.id;
        if (id) break;
      }
      if (id) break;
    }
    test.skip(!id, '库里最近几天没有结过的账');

    await page.goto(`${NEW_URL}?resume=checkout_refund&c=${id}`);
    const dialog = page.getByRole('dialog', { name: '结账记录' });
    await dialog.getByTestId('checkout-void-request').click();
    await dialog.getByLabel('反结账原因').fill('E2E：收款方式记错');
    // 请求发不出去（断网）：服务端没有收到，本机留下一条待确认的记录
    let cut = true;
    await page.route('**/api/cashier-requests', (route) => (cut && route.request().method() === 'POST' ? route.abort('connectionfailed') : route.continue()));
    await dialog.getByTestId('void-request-submit').click();
    await expect(dialog.getByTestId('void-request-pending')).toBeVisible();
    await expect(dialog.getByText('上一笔收银申请结果待确认')).toHaveCount(1);
    await expect(dialog.getByTestId('refund-pending').or(dialog.getByTestId('refund-panel'))).toHaveCount(0);
    // 关掉再从「去处理」进来，也是这一块
    await page.goto(`${NEW_URL}?resume=cashier_request&c=${id}`);
    await expect(dialog.getByTestId('void-request-pending')).toBeVisible();
    await expect(dialog.getByTestId('refund-pending').or(dialog.getByTestId('refund-panel'))).toHaveCount(0);
    cut = false;
    await dialog.getByTestId('pending-abandon').click();
    await expect(dialog.getByTestId('void-request-pending')).toHaveCount(0);
    await expect(dialog.getByTestId('checkout-void-request')).toBeVisible();
  });

  test('⇧空格 买单不离场（CX11）：标上，F12 问此刻应收的全额，少收不让收、提示改按 F8', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌');
    const closeShift = await tempShift(page, 'E2E：前端线收银台买单不离场临时开的班');
    try {
      await openDesk(page);
      await openTag(page, tag!.code);
      const ask = page.getByTestId('ask-panel');
      await page.keyboard.press('Shift+Space');
      await expect(page.getByTestId('team-count')).toHaveAttribute('data-stay', '1');
      await page.keyboard.press('F12');
      await expect(ask.getByText('买单不离场收全额').or(page.getByText('此刻没有要收的'))).toBeVisible();
      test.skip(!(await ask.count()), '这张手牌此刻没有要收的');
      await expect(ask).toContainText('此刻应收');
      // 只收 1 分钱：不让收（不发请求），提示还差多少、少收改按 F8
      await page.keyboard.type('0.01', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByText(/买单不离场要收全额 ¥[\d,.]+，还差/)).toBeVisible();
      await expect(page.getByText('少收一部分请按 F8 预付当前消费')).toBeVisible();
      await expect(ask).toHaveCount(0);
    } finally {
      await closeShift();
    }
  });

  test('F8 预付当前消费这一笔没收到结果：页面上出现「结果待确认」处理区（查回 / 重新提交 / 确认作废），确认作废以后消失', async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 1280, '会登记一个作废编号，只在门店电脑尺寸执行一次');
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌');
    // 8.3.21：收押金之前先看开没开班（同旧版押金框）：没开班就临时开一个，结束时交掉
    const closeShift = await tempShift(page, 'E2E：前端线收银台押金待确认临时开的班');
    try {
      await openDesk(page);
      await openTag(page, tag!.code);

      // 这一笔的请求发不出去（断网）：服务端没有收到，手牌上的账不变；本机留下一条待确认的记录
      let cut = true;
      await page.route('**/api/frontdesk/visits/*/deposits', (route) => (cut && route.request().method() === 'POST' ? route.abort('connectionfailed') : route.continue()));
      const ask = page.getByTestId('ask-panel');
      // 8.3.28：F8 是「预付当前消费」：先列出此刻应收怎么算的，金额 → 谁付的（选填，回车跳过）→ 怎么收
      await page.keyboard.press('F8');
      await expect(ask).toContainText('此刻应收');
      await page.keyboard.type('100', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('谁付的');
      await page.keyboard.press('Enter');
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
    } finally {
      await closeShift();
    }
  });
});

test.describe('前端线 · 收银台（新版）· 现金结账', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、结账的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  // 试营业前排查，2026-12-31：收款步上点「放下这组」，原来停在收款步，接着敲的牌号变成了金额
  test('收款中点「放下这组」：退出收款、清空；接着敲的牌号进找牌的框，没有收款', async ({ page }) => {
    await login(page, 'xiaozhou');
    const closeShift = await tempShift(page, 'E2E：前端线收银台放下这组临时开的班');
    let visitId: number | null = null;
    try {
      const code = await freeTag(page);
      expect(code, '有空闲的男宾普通柜').not.toBeNull();
      const res = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: code, zone: 'male', guestLabel: 'E2E 放下这组', ...(await defaultTicket(page)) }],
      });
      visitId = res.visits[0]!.id;
      await postJson(page, `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), customLines: [{ name: 'E2E 放下这组', amount: 1200 }], expectedTotal: 1200 });
      const paid: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && /\/checkouts$|\/deposits$/.test(new URL(r.url()).pathname)) paid.push(r.url());
      });
      await openDesk(page);
      await openTag(page, code!);
      await expect(page.getByTestId('checkout-start')).toBeEnabled();
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await page.getByTestId('team-drop').click();
      await expect(page.getByText('放下了这一组，这次不买单')).toBeVisible();
      await expect(page.getByTestId('pay-dock')).toHaveCount(0);
      await expect(page.getByTestId('bill-tag')).toHaveCount(0);
      await page.keyboard.type(code!, { delay: HAND_DELAY });
      await expect(page.getByTestId('cashier-search')).toHaveValue(code!);
      expect(paid).toEqual([]);
    } finally {
      await cancelIfOpen(page, visitId, 'E2E：前端线收银台放下这组收尾');
      await closeShift();
    }
  });

  // 试营业前排查，2026-12-31：点中一项弹出「单项操作」以后按 F8、转项，下面已经在问了，敲的数字还进单项操作（1 赠送 / 2 打折 / 3 改价 / 4 退项）
  test('单项操作开着时按 F8、转项：它先收起来，敲的数字都进问句，明细的价没动，问完也不自己弹出来', async ({ page }) => {
    await login(page, 'xiaozhou');
    const closeShift = await tempShift(page, 'E2E：前端线收银台单项操作让键临时开的班');
    let visitId: number | null = null;
    try {
      const code = await freeTag(page);
      expect(code, '有空闲的男宾普通柜').not.toBeNull();
      const res = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: code, zone: 'male', guestLabel: 'E2E 单项操作让键', ...(await defaultTicket(page)) }],
      });
      visitId = res.visits[0]!.id;
      await postJson(page, `/api/frontdesk/visits/${visitId}/charges`, {
        clientKey: randomUUID(),
        customLines: [
          { name: 'E2E 让键甲', amount: 1200 },
          { name: 'E2E 让键乙', amount: 800 },
        ],
        expectedTotal: 2000,
      });
      const lineId = (await getJson<{ lines: { id: number; name: string }[] }>(page, `/api/frontdesk/visits/${visitId}`)).lines.find((l) => l.name === 'E2E 让键甲')!.id;
      const changed: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && /\/lines\/\d+\/(discount|void|move)/.test(new URL(r.url()).pathname)) changed.push(r.url());
      });
      await openDesk(page);
      await openTag(page, code!);
      const row = page.getByTestId(`line-${lineId}`);
      const strip = page.getByTestId('line-op');
      const ask = page.getByTestId('ask-panel');
      const search = page.getByTestId('cashier-search');
      // 没选中的点两下、已经选中的点一下：单项操作展开
      const openStrip = async () => {
        if ((await row.getAttribute('aria-pressed')) !== 'true') await row.click();
        await row.click();
        await expect(strip).toBeVisible();
      };

      await openStrip();
      await page.keyboard.press('F8');
      await expect(strip).toHaveCount(0);
      await expect(ask).toContainText('此刻应收');
      await page.keyboard.type('100', { delay: HAND_DELAY });
      await expect(search).toHaveValue('100');
      await page.waitForTimeout(400); // 数字键「等一下再选」是 0.2 秒：等过了也没选上
      await expect(row).toContainText('¥12.00');
      await expect(row).not.toContainText(/赠送|改价/);
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      await expect(strip).toHaveCount(0);

      // 全部功能一打开它就收起来；转项问「转几项」「转到哪张」，按 1 选的是问句里的第 1 项
      await openStrip();
      await page.getByTestId('cmd-more').click();
      await expect(strip).toHaveCount(0);
      await page.getByTestId('cmd-all-move').click();
      await expect(ask).toContainText('转几项');
      await page.keyboard.press('1');
      await expect(ask).toContainText('转到哪张手牌');
      await expect(strip).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);

      // 它自己的子步骤照旧：按 3 改价，数字进「改成多少钱」；Esc 一层层退
      await openStrip();
      await page.keyboard.press('3');
      await expect(page.getByTestId('line-op-number')).toBeFocused();
      await page.keyboard.type('10', { delay: HAND_DELAY });
      await expect(page.getByTestId('line-op-number')).toHaveValue('10');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(strip).toHaveCount(0);
      expect(changed).toEqual([]);
    } finally {
      await cancelIfOpen(page, visitId, 'E2E：前端线收银台单项操作让键收尾');
      await closeShift();
    }
  });

  test('现金连续结账：抵预付并找零手动查回，再人民币现金收刚好自动查回，手牌释放', async ({ page }) => {
    // 扫码通道只在这一页固定成开着（不改门店设置）：走通道开着的店的流程，默认扫码支付、↓ 换人民币现金。
    // 不固定的话跟着环境变：CI 没开模拟通道，默认就是人民币现金（通道没开的流程见「扫码通道没开」那一条）
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'mock', enabled: true } }));
    await page.clock.install();
    await login(page, 'xiaozhou');
    const closeShift = await tempShift(page, 'E2E：前端线收银台临时开的班');
    const ids: number[] = [];
    try {
      const ticket = await defaultTicket(page);
      const guest = async () => {
        const tag = await freeTag(page);
        expect(tag, '有空闲的男宾普通柜').not.toBeNull();
        const checkin = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
          clientKey: randomUUID(),
          guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 前端线结账', ...ticket }],
        });
        const visitId = checkin.visits[0]!.id;
        ids.push(visitId);
        await postJson(page, `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), customLines: [{ name: 'E2E 开瓶费', amount: 10000 }], expectedTotal: 10000 });
        const preview = await getJson<{ totalAmount: number }>(page, `/api/frontdesk/checkout-preview?ids=${visitId}`);
        return { tag: tag!, visitId, preview };
      };
      const first = await guest();
      const { tag, visitId, preview } = await guest();
      const total = formatYuan(preview.totalAmount);
      const offset = 1000;
      await postJson(page, `/api/frontdesk/visits/${first.visitId}/deposits`, {
        clientKey: randomUUID(),
        method: 'cash',
        amount: offset,
        reason: '预付当前消费',
        ref: '',
        kind: 'current_bill_prepay',
      });
      await openDesk(page);
      await test.step('上一单抵预付、多给一元，丢回包后在结账区查回，再接下一位', async () => {
        await openTag(page, first.tag);
        const due = first.preview.totalAmount - offset;
        await page.keyboard.press('F12');
        await expect(page.getByTestId('pay-go')).toContainText('扫码支付');
        await page.keyboard.press('ArrowDown');
        await expect(page.getByTestId('pay-go')).toContainText(`人民币现金 收剩下的 ${formatYuan(due)}`);
        await page.getByTestId('cashier-search').fill(String((due + 100) / 100));
        await page.keyboard.press('Enter');
        // 原请求生效后只收到 500，首次查询暂未查到。用结账区的按钮查回真实单号。
        let checkoutNo = '';
        const lookup = '**/api/frontdesk/ops/*?type=checkout';
        let misses = 0;
        await page.route(lookup, (route) => {
          misses++;
          return route.fulfill({ json: { found: false, abandoned: false } });
        });
        await page.route(
          '**/api/frontdesk/checkouts',
          async (route) => {
            const stored = await route.fetch({ maxRedirects: 0 });
            await expect(stored).toBeOK();
            checkoutNo = (await stored.json()).checkoutNo;
            await route.fulfill({ status: 500, json: {} });
          },
          { times: 1 },
        );
        await settleNow(page);
        await expect(page.getByText(/暂未查到已生效的结果/)).toBeVisible();
        await page.clock.fastForward(3000);
        expect(misses, '正常查不到时不追加查询').toBe(1);
        await page.unroute(lookup);
        await page.getByTestId('pay-locked-check').click();
        expect(checkoutNo).toMatch(/^JZ/);
        await expect(page.getByTestId('checkout-done')).toContainText(checkoutNo);
        await expect(page.getByTestId('pay-done-change')).toContainText(formatYuan(100));
        await expect(page.getByTestId('pay-done-amount')).toHaveText(formatYuan(due));
        await expect(page.getByTestId('pay-done-offset')).toContainText(formatYuan(offset));
        await expect(page.getByTestId('checkout-done-offset')).toContainText(`这次收 ${formatYuan(due)}`);
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('bill-main')).toContainText('敲牌号开始');
      });

      // 敲牌号回车打开：明细里有这一笔，应收（关键金额）与结账核对的数一样
      await openTag(page, tag);
      await expect(page.getByTestId('bill-main')).toContainText('E2E 前端线结账');
      await expect(page.getByTestId('bill-lines')).toContainText('E2E 开瓶费');
      await expect(dueKey(page)).toHaveText(total);
      await expect(page.getByTestId('receipt-due')).toHaveText(total);

      // F12：就地进收款，不弹窗，明细还在；↓ 换到人民币现金
      await page.keyboard.press('F12');
      const dock = page.getByTestId('pay-dock');
      await expect(dock).toBeVisible();
      // SY 第二批：输入框跟着搬进结账区（按钮正上方），左下命令栏那一格淡下来写怎么回账单
      await expect(dock.getByTestId('cashier-search')).toBeFocused();
      await expect(page.getByTestId('cmd-paying')).toContainText('正在收款 · Esc 退回账单');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('bill-lines')).toBeVisible();
      await expect(page.getByTestId('checkout-due')).toHaveText(total);
      await expect(page.getByTestId('pay-go')).toContainText('扫码支付');
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('pay-methods').locator('[aria-pressed="true"]')).toContainText('人民币现金');
      await expect(page.getByTestId('pay-go')).toContainText(`人民币现金 收 ${total}`);

      // 直接回车 = 收刚好：这一笔正好收齐，先出结清汇总（CX41）——马上再按回车不结清（连按几下不会结了账）
      const dockH = (await dock.boundingBox())!.height;
      await page.keyboard.press('Enter');
      const summary = page.getByTestId('settle-summary');
      await expect(summary).toContainText('收齐了，核对一下再结清');
      // 核对清单就地换掉收款方式那一排，结账区不变矮（SY1：上面三栏不跳）
      expect((await dock.boundingBox())!.height).toBeGreaterThanOrEqual(dockH - 1);
      await expect(summary).toContainText(total);
      await expect(page.getByTestId('pay-go')).toContainText(`结清 ${total}`);
      // 核对清单就地换掉收款方式那一排（SY1）：核对时点不到、也看不到收款方式，也没有输入框
      await expect(page.getByTestId('pay-methods')).toHaveCount(0);
      await expect(page.getByTestId('cashier-search')).toHaveCount(0);
      // 按住回车不放：刚出来时按下的不算，停够了以后自动连发的那几下也不算（SY1，原来停够 0.6 秒就被按住的回车结掉了）
      await page.keyboard.down('Enter');
      // 刚出来的回车不算：等到停够了（data-ripe）也还没结
      await expect(summary).toHaveAttribute('data-ripe', 'true');
      await page.keyboard.down('Enter'); // 还按着：这一下是连发（repeat）
      await page.keyboard.up('Enter');
      await expect(page.getByTestId('checkout-done')).toHaveCount(0);
      // Esc 回去改收款：收款明细展开着、那一笔还在；再回车回到汇总
      await page.keyboard.press('Escape');
      await expect(summary).toHaveCount(0);
      await expect(page.getByTestId('pay-row-cash')).toBeVisible();
      // 手工收款行的收款方式是下拉（CX50）：记错了能改
      await expect(page.getByTestId('pay-row-cash').getByTestId('pay-row-method')).toHaveValue('cash');
      await page.getByTestId('cashier-search').focus();
      await page.keyboard.press('Enter');
      const checkouts = () => getJson<CheckoutSummary[]>(page, '/api/frontdesk/checkouts');
      const before = new Set((await checkouts()).map((c) => c.id));
      // #1195：先让服务端结清，升级锁住页面后才丢掉回包。写请求和原号查回都走真实接口。
      const posts: Route[] = [];
      const lookups: string[] = [];
      await page.route('**/api/frontdesk/checkouts', (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        posts.push(route);
        if (posts.length > 1) return route.abort();
      });
      page.on('request', (req) => {
        const { pathname, search } = new URL(req.url());
        if (pathname.startsWith('/api/frontdesk/ops/')) lookups.push(`${req.method()} ${pathname}${search}`);
      });
      await settleNow(page);
      await expect.poll(() => posts.length).toBe(1);
      const post = posts[0]!;
      const body = post.request().postDataJSON();
      const stored = await post.fetch({ maxRedirects: 0 });
      await expect(stored).toBeOK();
      const { id } = await stored.json();
      expect(id).toBeGreaterThan(0);

      const pending = () => page.evaluate(() => JSON.parse(localStorage.getItem('yuzu.frontdeskPending.v1') ?? '[]'));
      const original = `GET /api/frontdesk/ops/${body.clientKey}?type=checkout`;
      await test.step('结清后升级、回包丢失，恢复时再次短断，自动查回一次', async () => {
        const screen = page.getByTestId('upgrade-screen');
        const ping = '**/api/ping';
        const probe = async (spread = false) => {
          const response = page.waitForResponse(ping);
          await page.evaluate(() => window.dispatchEvent(new Event('online')));
          if (spread) await page.clock.fastForward(2000); // 暂停的页面时钟也要走完收银首探窗口
          await response;
        };
        const normal = await (await page.request.get('/api/ping')).json();
        await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000));
        await page.route(ping, (route) => route.fulfill({ json: { ...normal, upgradeRemainingMs: 60_000 } }));
        await probe();
        await expect(screen).toBeVisible();
        await Promise.all([page.waitForResponse(ping), post.abort('connectionreset')]);
        await expect(page.getByTestId('pay-locked')).toContainText('先查回，不要再收钱');
        expect(await pending()).toMatchObject([{ key: body.clientKey, type: 'checkout', body }]);

        // 首次恢复后立刻再断。让旧错峰计时（最多 2 秒）在检查中到期，不能靠一分钟后的轮询补救。
        await page.unroute(ping);
        await probe(true);
        await expect(screen).toHaveCount(0);
        await page.route(
          ping,
          async (route) => {
            await page.clock.fastForward(2000);
            await route.abort('connectionreset');
          },
          { times: 1 },
        );
        await Promise.all([page.waitForEvent('requestfailed', (req) => req.url().endsWith('/api/ping')), page.evaluate(() => window.dispatchEvent(new Event('offline')))]);
        expect(lookups).toEqual([]);
        expect(posts).toHaveLength(1);
        // 连续成功也只唤醒一次。第二次心跳发出时，第一次检查已结束，推进完整的错峰窗口。
        await probe();
        await probe();
        await page.route('**/api/frontdesk/ops/*?type=checkout', (route) => route.abort('connectionreset'), { times: 1 });
        await Promise.all([page.waitForResponse(ping), page.clock.fastForward(2000)]);
        expect(lookups, '恢复后只唤醒一次，首次查回自身中断').toEqual([original]);
        expect(await pending()).toMatchObject([{ key: body.clientKey, type: 'checkout', body }]);
        await page.clock.resume();
        await expect.poll(() => lookups, '短断未判离线时仍按原编号补查一次').toEqual([original, original]);
      });
      const done = page.getByTestId('checkout-done');
      await expect(done).toContainText('已结清', { timeout: 30_000 });
      await expect(done).toContainText(`手牌 ${tag} 已释放`);
      await expect(done.locator('[data-money="key"]')).toHaveText(total);
      await expect(page.getByTestId('pay-done')).toContainText('已收款');
      await expect(page.getByTestId('pay-done-change')).toHaveCount(0);
      await expect(page.getByTestId('pay-done-offset')).toHaveCount(0);
      await expect(page.getByTestId('checkout-done-offset')).toHaveCount(0);
      await expect(page.getByTestId('pay-done-amount')).toHaveText(total);
      await expect(page.getByTestId('receipt')).toContainText('结账单');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      // 结清了：输入框回到左下命令栏
      await expect(page.getByTestId('cmd-paying')).toHaveCount(0);
      await expect(page.getByTestId('cashier-command-bar').getByTestId('cashier-search')).toBeVisible();

      // 库里：这张牌空出来了，这次来访已结账，结账单是一笔现金、金额对
      expect((await boardTags(page)).find((t) => t.code === tag)!.visit).toBeNull();
      expect((await getJson<{ status: string }>(page, `/api/frontdesk/visits/${visitId}`)).status).not.toBe('open');
      const list = await checkouts();
      const mine = list.find((c) => c.status === 'completed' && c.tagCodes.includes(tag));
      expect(mine, '结账记录里有这张牌').toBeTruthy();
      const detail = await getJson<{ totalAmount: number; payments: { method: string; amount: number }[] }>(page, `/api/frontdesk/checkouts/${mine!.id}`);
      expect(mine!.id).toBe(id);
      expect(detail.totalAmount).toBe(preview.totalAmount);
      expect(detail.payments.map((p) => [p.method, p.amount])).toEqual([['cash', preview.totalAmount]]);

      expect(list.filter((c) => !before.has(c.id))).toEqual([mine]);
      expect(await pending()).toEqual([]);
      expect(posts).toHaveLength(1);
      expect(lookups).toEqual([original, original]);

      // 回车到下一位；再敲这张牌号是「速查」：已经空着、可以发
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('bill-main')).toContainText('敲牌号开始');
      await expect(page).not.toHaveURL(/[?&]v=/);
      await page.keyboard.type(tag, { delay: HAND_DELAY });
      await expect(page.getByTestId('cashier-search')).toHaveValue(tag);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('lookup-card')).toContainText(tag);
      await expect(page.getByTestId('lookup-card')).toContainText('空着，可以发');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('lookup-card')).toHaveCount(0);

      // 8.3.21 补：带着已结的来访过来（客房、房态的「去收银台看结账单」）：抬头是「结账单」按钮，结账区「看结账单」，回车直接看这张结账单
      // 第二批：已结的手牌在明细上面列这张结账单用了的优惠（这一单没用，只把这一页取到的结账单改成多一笔「优惠 / 免单」）
      await page.route(new RegExp(`/api/frontdesk/checkouts/${mine!.id}$`), async (route) => {
        const res = await route.fetch();
        const real = (await res.json()) as Record<string, unknown>;
        await route.fulfill({
          response: res,
          json: {
            ...real,
            perks: [{ paymentId: 990_501, kind: 'discount', name: '', amount: 500, detail: 'E2E 老客户抹零', channel: '', operators: [{ role: '授权', name: '张经理' }], lineIds: [] }],
          },
        });
      });
      await page.goto(`${NEW_URL}?v=${visitId}`);
      await expect(page.getByTestId('bill-tag')).toHaveText(tag);
      await expect(page.getByTestId('bill-checkout')).toContainText(mine!.checkoutNo);
      const perks = page.getByTestId('bill-perks');
      await expect(perks).toContainText('这张结账单用了的优惠与赠送');
      await expect(perks.getByTestId('checkout-perk-discount')).toContainText('E2E 老客户抹零');
      await expect(perks.getByTestId('checkout-perk-discount')).toContainText('授权 张经理');
      await expect(page.getByTestId('checkout-start')).toHaveCount(0);
      await expect(page.getByTestId('checkout-view')).toBeVisible();
      await expect(page.getByTestId('cashier-command-bar')).toContainText('这张手牌已结账');
      // 已结的牌上用打折、赠送、改价、退项：说已经结过账了，和别的命令同一句（Issue #976；原来打折说「应收还没算出来」，后三样说「先敲牌号打开一张手牌」）
      for (const [i, cmd] of ['F3', 'F5', 'F6', '/tx'].entries()) {
        if (cmd.startsWith('/')) {
          await page.keyboard.type(cmd, { delay: HAND_DELAY });
          await page.keyboard.press('Enter');
        } else await page.keyboard.press(cmd);
        await expect(page.getByText(`${tag} 已经结过账了`), cmd).toHaveCount(i + 1);
      }
      await expect(page.getByText('先敲牌号打开一张手牌')).toHaveCount(0);
      await page.keyboard.press('Enter');
      const histDetail = page.getByTestId('hist-detail');
      await expect(histDetail).toContainText(mine!.checkoutNo);
      await expect(page.getByTestId('hist-print')).toBeVisible();
      await expect(page.getByTestId('hist-refund')).toBeVisible();
      // Esc 回历史账单列表，再回明细；点抬头的「结账单」也一样
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('hist-list')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('bill-lines')).toBeVisible();
      await page.getByTestId('bill-checkout').click();
      await expect(histDetail).toContainText(mine!.checkoutNo);
    } finally {
      for (const id of ids) await cancelIfOpen(page, id, 'E2E：前端线收银台收尾');
      await closeShift();
    }
  });
});

test.describe('前端线 · 收银台（新版）· 发放签赠（8.3.21 补）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会建会员、建签赠类型、发牌、发签赠的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('会员手牌上「/」敲 ffqz 打开签赠框（会员已带上、不能换人）→ 选类型、授权人张经理、写事由 → 发出去以后「权益」里就有这张签赠', async ({ page }) => {
    const stamp = String(Date.now()).slice(-6);
    const memberName = `E2E 签赠${stamp}`;
    const giftName = `E2E 收银签赠 ${stamp}`;
    await login(page, 'linlan');
    let visitId: number | null = null;
    try {
      // 准备（接口）：一位会员、一个签赠券类型（代金券 ¥20），空牌发给这位会员（从八分之三处挑，和别的用例挑的都不撞）
      const member = await postJson<{ id: number }>(page, '/api/members', { name: memberName, phone: `194${String(Date.now()).slice(-8)}`, gender: 'male' });
      const type = await postJson<{ id: number }>(page, '/api/gifts/types', {
        clientKey: randomUUID(),
        name: giftName,
        kind: 'cash',
        faceValue: 2000,
        validity: 'days',
        validDays: 30,
        segment: '浴区',
        content: '抵 20 元消费（E2E）',
        rules: '',
      });
      const free = (await boardTags(page))
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
        .map((t) => t.code)
        .sort();
      const tag = free[Math.floor((free.length * 3) / 8)] ?? null;
      expect(tag, '有空闲的男宾普通柜').not.toBeNull();
      const checkin = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', memberId: member.id }] });
      visitId = checkin.visits[0]!.id;

      await openDesk(page);
      await openTag(page, tag!);
      await expect(page.getByTestId('bill-member-balance')).toContainText('本金');
      await page.keyboard.press('/');
      await page.keyboard.type('ffqz', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      const dialog = page.getByTestId('gift-issue-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('gift-member-picked')).toContainText(memberName);
      await expect(dialog.getByTestId('gift-member-search')).toHaveCount(0);
      await dialog.getByTestId('gift-type').selectOption(String(type.id));
      await pickStaff(dialog, 'gift-authorizer', '张经理');
      await dialog.getByTestId('gift-reason').fill('E2E：前端线收银台签赠');
      // 发完以后的核对慢 2 秒回来：这时候打开「权益」要等它，不能拿发之前的说「没有券」
      await page.route('**/api/frontdesk/checkout-preview*', async (route) => {
        await new Promise((r) => setTimeout(r, 2000));
        await route.continue();
      });
      await page.getByTestId('gift-issue-save').click();
      await expect(page.getByText(`已发给 ${memberName}`)).toBeVisible();
      await expect(dialog).toHaveCount(0);

      // 库里：这位会员这次能用的券里有这张签赠
      const preview = await getJson<{ storeCoupons?: { templateName: string; gift: unknown }[] }>(page, `/api/frontdesk/checkout-preview?ids=${visitId}`);
      expect(preview.storeCoupons?.some((c) => c.templateName === giftName && c.gift)).toBe(true);
      // 「权益」里马上有这张签赠
      await page.keyboard.press('/');
      await page.keyboard.type('qy', { delay: HAND_DELAY });
      await expect(page.getByTestId('cmd-matches')).toContainText('权益');
      await page.keyboard.press('Enter');
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText(`券 · ${giftName}（签赠）`);
      await page.unroute('**/api/frontdesk/checkout-preview*');
      // 第二批：签赠券的来历（渠道、谁发的、谁授权、事由），同旧版权益里那一行
      await expect(ask).toContainText('前台 · 发放');
      await expect(ask).toContainText('授权 张经理 · E2E：前端线收银台签赠');
      // SY5：权益里能扫券码。焦点不在框里时扫，数字照框里一样先进框（原来数字键一律当「选第几项」，开头的 2 当成选「敲券码」吞掉，框里少一位）。
      // 券码照真券的样子：12 位，没有 0、O、1、I（不合样子的服务端直接说「请核对」）
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await swipeCard(page, '234567892345', 8);
      await expect(page.getByText('没找到券 234567892345').first()).toBeVisible();
      await expect(page.getByText(/^用上了：/)).toHaveCount(0);
      await expect(ask).toHaveCount(0);
    } finally {
      // 收尾：撤销来访（没挂消费，不结账、不碰钱箱）；发出去的签赠留在这位 E2E 会员名下
      if (visitId !== null) {
        const res = await page.request.get(`/api/frontdesk/visits/${visitId}`);
        const left = res.ok() ? ((await res.json()) as { status: string }) : null;
        if (left?.status === 'open') await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：前端线收银台签赠收尾' } });
      }
    }
  });
});

test.describe('前端线 · 收银台（新版）· 备注、转项（8.3.21 补）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、记备注、转项的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('「/」敲 bz 记备注选「客诉」标签、「/」敲 cxbz 到备注选「撤下一条」（折起来写「已撤下 1 条」）；「/」敲 zx 选「一次转几项」打开转项框，勾两项转到另一张牌', async ({ page }) => {
    await login(page, 'linlan');
    const visitIds: number[] = [];
    try {
      // 准备（接口）：两张空牌（从八分之五处挑相邻的两张，和别的用例挑的都不撞）各发一位散客，A 挂两笔
      const free = (await boardTags(page))
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
        .map((t) => t.code)
        .sort();
      const at = Math.floor((free.length * 5) / 8);
      const [a, b] = [free[at], free[at + 1]];
      expect(a && b, '有两张空闲的男宾普通柜').toBeTruthy();
      const types = await getJson<{ id: number; isDefault: boolean; active: boolean }[]>(page, '/api/frontdesk/ticket-types');
      const ticket = types.find((t) => t.isDefault && t.active);
      const checkin = async (code: string, label: string) => {
        const r = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
          clientKey: randomUUID(),
          guests: [{ tagCode: code, zone: 'male', guestLabel: label, ...(ticket ? { ticketTypeId: ticket.id } : {}) }],
        });
        visitIds.push(r.visits[0]!.id);
        return r.visits[0]!.id;
      };
      const aId = await checkin(a!, 'E2E 前端线转项 A');
      const bId = await checkin(b!, 'E2E 前端线转项 B');
      await postJson(page, `/api/frontdesk/visits/${aId}/charges`, {
        clientKey: randomUUID(),
        customLines: [
          { name: 'E2E 转项一', amount: 1000 },
          { name: 'E2E 转项二', amount: 2000 },
        ],
        expectedTotal: 3000,
      });

      await openDesk(page);
      await openTag(page, a!);
      const ask = page.getByTestId('ask-panel');

      // 备注：先问带什么标签（数据字典「前台备注的标签」），再敲内容回车
      await page.keyboard.press('/');
      await page.keyboard.type('bz', { delay: HAND_DELAY });
      await expect(page.getByTestId('cmd-matches')).toContainText('备注');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('带什么标签');
      await ask.getByRole('button', { name: /客诉/ }).click();
      await expect(ask).toContainText('写一句备注');
      await page.keyboard.type('E2E 嫌水温低', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('bill-remarks')).toContainText('E2E 嫌水温低');
      const withRemark = await getJson<{ remarks: { id: number; tag: string; note: string; removed: unknown }[] }>(page, `/api/frontdesk/visits/${aId}`);
      const mine = withRemark.remarks.find((r) => r.note === 'E2E 嫌水温低');
      expect(mine?.tag).toBe('客诉');
      await expect(page.getByTestId(`bill-remark-${mine!.id}`)).toContainText('客诉');

      // 撤下备注（XD8 并进「备注」）：敲旧拼音 cxbz 到备注 → 牌上有能撤的，先问写还是撤 → 撤下一条 → 选那一条 → 选原因；撤下的照旧留着，折起来
      await page.keyboard.press('/');
      await page.keyboard.type('cxbz', { delay: HAND_DELAY });
      await expect(page.getByTestId('cmd-matches')).toContainText('备注');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('写一条新的，还是撤下一条');
      await ask.getByRole('button', { name: /撤下一条/ }).click();
      await expect(ask).toContainText('撤下哪一条');
      await ask.getByRole('button', { name: /E2E 嫌水温低/ }).click();
      await expect(ask).toContainText('原因是');
      await ask.getByRole('button', { name: /内容写错/ }).click();
      await expect(page.getByTestId(`bill-remark-${mine!.id}`)).toHaveCount(0);
      await expect(page.getByTestId('bill-remarks-removed')).toContainText('已撤下 1 条');
      const removed = await getJson<{ remarks: { id: number; removed: { reason: string } | null }[] }>(page, `/api/frontdesk/visits/${aId}`);
      expect(removed.remarks.find((r) => r.id === mine!.id)?.removed?.reason).toBe('内容写错');

      // 转项：两项都能转，先问转几项；选「一次转几项」打开柚子原来的转项框，勾两项、填 B、选原因
      await page.keyboard.press('/');
      await page.keyboard.type('zx', { delay: HAND_DELAY });
      await expect(page.getByTestId('cmd-matches')).toContainText('转项');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('转几项');
      await ask.getByRole('button', { name: /一次转几项/ }).click();
      const dialog = page.getByRole('dialog').filter({ has: page.getByTestId('move-lines') });
      await expect(dialog).toBeVisible();
      const lines = (await getJson<{ lines: { id: number; name: string; status: string }[] }>(page, `/api/frontdesk/visits/${aId}`)).lines.filter((l) => l.status === 'active');
      expect(lines).toHaveLength(2);
      for (const l of lines) await dialog.getByTestId(`move-line-${l.id}`).check();
      await dialog.getByTestId('move-to-tag').fill(b!);
      await expect(dialog.getByTestId('move-target')).toContainText('在店');
      await dialog.getByRole('button', { name: '挂错手牌' }).click();
      await expect(dialog.getByTestId('move-summary')).toContainText('转 2 项');
      await dialog.getByTestId('move-submit').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText('转好了')).toBeVisible();

      // 库里：A 上两项都退了，B 上有同样的两项
      const after = await getJson<{ lines: { status: string }[] }>(page, `/api/frontdesk/visits/${aId}`);
      expect(after.lines.every((l) => l.status === 'voided')).toBe(true);
      const onB = await getJson<{ lines: { name: string; status: string }[] }>(page, `/api/frontdesk/visits/${bId}`);
      expect(
        onB.lines
          .filter((l) => l.status === 'active')
          .map((l) => l.name)
          .sort(),
      ).toEqual(['E2E 转项一', 'E2E 转项二']);
    } finally {
      // 收尾：退明细、撤销来访（不结账、不碰钱箱）
      for (const id of visitIds) {
        const res = await page.request.get(`/api/frontdesk/visits/${id}`);
        const left = res.ok() ? ((await res.json()) as { status: string; lines: { id: number; status: string }[] }) : null;
        if (left?.status !== 'open') continue;
        for (const l of left.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：前端线转项收尾' } });
        await page.request.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：前端线转项收尾' } });
      }
    }
  });

  // XD8（店主 2026-12-20「把用不到的指令去掉」）：打单并锁单、仅打单、锁单并成「打单」，F9 先问一句，回车照旧是打单并锁账
  test('F9 打单先问一句：选「只打不锁」开预打单、账不锁；选「只锁不打」锁上账、不开窗口；都锁着再按 F9 不问、直接重打；「/」敲 js 写原因解锁', async ({ page, context }) => {
    await login(page, 'linlan');
    let visitId: number | null = null;
    try {
      // 准备（接口）：一张空牌（从十六分之九处挑，和别的用例挑的都不撞）发一位散客，挂一笔
      const free = (await boardTags(page))
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
        .map((t) => t.code)
        .sort();
      const code = free[Math.floor((free.length * 9) / 16)];
      expect(code, '有一张空闲的男宾普通柜').toBeTruthy();
      const types = await getJson<{ id: number; isDefault: boolean; active: boolean }[]>(page, '/api/frontdesk/ticket-types');
      const ticket = types.find((t) => t.isDefault && t.active);
      const r = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: code!, zone: 'male', guestLabel: 'E2E 打单锁账', ...(ticket ? { ticketTypeId: ticket.id } : {}) }],
      });
      visitId = r.visits[0]!.id;
      await postJson(page, `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), customLines: [{ name: 'E2E 打单一', amount: 1000 }], expectedTotal: 1000 });
      const lockOf = async () => (await getJson<{ billLock: { lockedAt: string } | null }>(page, `/api/frontdesk/visits/${visitId}`)).billLock;

      await openDesk(page);
      await openTag(page, code!);
      const ask = page.getByTestId('ask-panel');

      // F9：先问，三项写着打单并锁账（回车）、只打不锁、只锁不打
      await page.keyboard.press('F9');
      await expect(ask).toContainText(`打 ${code} 的预打单给客人核对`);
      for (const label of ['打单并锁账', '只打不锁', '只锁不打']) await expect(ask).toContainText(label);
      // 只打不锁：开预打单窗口，账不锁
      const pop = context.waitForEvent('page');
      await ask.getByRole('button', { name: /只打不锁/ }).click();
      const printed = await pop;
      await printed.waitForURL(/\/print\/prebill\//);
      expect(new URL(printed.url()).pathname).toBe(`/print/prebill/${visitId}`);
      await printed.close();
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId('bill-lock-strip')).toHaveCount(0);
      expect(await lockOf()).toBeNull();

      // 只锁不打：锁上，抬头出锁单条；不开窗口
      let popped = false;
      const onPage = () => {
        popped = true;
      };
      context.on('page', onPage);
      await page.keyboard.press('F9');
      await expect(ask).toContainText('只锁不打');
      await ask.getByRole('button', { name: /只锁不打/ }).click();
      await expect(page.getByTestId('bill-lock-strip')).toContainText('已锁单');
      expect(await lockOf()).not.toBeNull();
      context.off('page', onPage);
      expect(popped, '只锁不打不开打印窗口').toBe(false);

      // 都锁着了再按 F9：不问，直接再打一张
      const again = context.waitForEvent('page');
      await page.keyboard.press('F9');
      const reprint = await again;
      await reprint.waitForURL(/\/print\/prebill\//);
      await reprint.close();
      await expect(ask).toHaveCount(0);

      // 「/」敲 js 解锁：写原因回车，锁单条没了
      await page.keyboard.press('/');
      await page.keyboard.type('js', { delay: HAND_DELAY });
      await expect(page.getByTestId('cmd-matches')).toContainText('解锁');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('为什么');
      await page.keyboard.type('E2E 客人要加项', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('bill-lock-strip')).toHaveCount(0);
      expect(await lockOf()).toBeNull();
    } finally {
      // 收尾：还锁着的先解开，再退明细、撤销来访（不结账、不碰钱箱）
      if (visitId) {
        const res = await page.request.get(`/api/frontdesk/visits/${visitId}`);
        const left = res.ok() ? ((await res.json()) as { status: string; billLock: unknown; lines: { id: number; status: string }[] }) : null;
        if (left?.status === 'open') {
          if (left.billLock) await page.request.post('/api/frontdesk/visits/bill-unlock', { data: { clientKey: randomUUID(), visitIds: [visitId], reason: 'E2E：打单锁账收尾' } });
          for (const l of left.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：打单锁账收尾' } });
          await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：打单锁账收尾' } });
        }
      }
    }
  });
});

const H = 3_600_000;
/** datetime-local 输入框的值：浏览器按 playwright.config 的时区（Asia/Shanghai）解释，不能用执行用例的机器的本地时间（同 e2e/backfill.spec.ts） */
const localAt = (d: Date) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};

/** 收尾：中途失败、牌还在店的，退掉明细后撤销（不结账、不碰钱箱） */
async function cancelIfOpen(page: Page, visitId: number | null, reason: string) {
  if (visitId === null) return;
  const res = await page.request.get(`/api/frontdesk/visits/${visitId}`);
  const left = res.ok() ? ((await res.json()) as { status: string; lines: { id: number; status: string }[] }) : null;
  if (left?.status !== 'open') return;
  for (const l of left.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason } });
  await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason } });
}

/** 默认票种（有的话接待时带上：没选票种的手牌不能直接收款） */
async function defaultTicket(page: Page) {
  const types = await getJson<{ id: number; isDefault: boolean; active: boolean }[]>(page, '/api/frontdesk/ticket-types');
  const t = types.find((x) => x.isDefault && x.active);
  return t ? { ticketTypeId: t.id } : {};
}

test.describe('前端线 · 收银台（新版）· 押金单号与已退押金、补录纸质单（8.3.21 补，第三批）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、收退押金、补录结账的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('「/yj」押金多问一句单号 / 收款备注（选填）：押金行写上单号；点「退押金」以后照样列着，金额划掉、写「已退 · 退押金」和谁退的', async ({ page }) => {
    await login(page, 'linlan');
    const closeShift = await tempShift(page, 'E2E：前端线收银台押金单号临时开的班');
    let visitId: number | null = null;
    try {
      // 准备（接口）：一张空闲的牌（从八分之七处挑：和别的用例挑的四分之一、八分之三、中间、八分之五、四分之三处都不撞）发给「E2E 前端线押金单号」
      const free = (await boardTags(page))
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
        .map((t) => t.code)
        .sort();
      const tag = free[Math.floor((free.length * 7) / 8)] ?? null;
      expect(tag, '有空闲的男宾普通柜').not.toBeNull();
      const checkin = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 前端线押金单号', ...(await defaultTicket(page)) }],
      });
      visitId = checkin.visits[0]!.id;

      await openDesk(page);
      await openTag(page, tag!);
      const ask = page.getByTestId('ask-panel');
      // 8.3.28 起 F8 是「预付当前消费」，押金在命令栏「/yj 押金」
      await page.keyboard.press('/');
      await page.keyboard.type('yj', { delay: HAND_DELAY });
      await expect(page.getByTestId('cmd-matches')).toContainText('押金');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('收多少押金');
      await page.keyboard.type('100', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('为什么收');
      await page.keyboard.press('1');
      await expect(ask).toContainText('怎么收');
      await page.keyboard.press('1');
      await expect(ask).toContainText('单号');
      await page.keyboard.type('E2E123', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');

      // 押金行写上单号；库里这一笔的收款备注就是它
      await expect(page.getByTestId('bill-adjust')).toContainText('E2E123');
      const v = await getJson<{ deposits: { id: number; ref: string; status: string; method: string; amount: number }[] }>(page, `/api/frontdesk/visits/${visitId}`);
      const d = v.deposits.find((x) => x.ref === 'E2E123');
      expect(d, '押金记上了单号').toBeTruthy();
      expect([d!.status, d!.method, d!.amount]).toEqual(['held', 'cash', 10000]);
      const held = page.getByTestId(`deposit-held-${d!.id}`);
      await expect(held).toContainText('E2E123');

      // 退押金：退过的还列着（同旧版押金框），写怎么退的、谁退的
      await held.getByRole('button', { name: '退押金' }).click();
      const refunded = page.getByTestId(`deposit-refunded-${d!.id}`);
      await expect(refunded).toContainText('已退 · 退押金');
      await expect(refunded).toContainText('E2E123');
      await expect(held).toHaveCount(0);
      const after = await getJson<{ deposits: { id: number; status: string; refundKind: string | null }[] }>(page, `/api/frontdesk/visits/${visitId}`);
      expect(after.deposits.find((x) => x.id === d!.id)).toMatchObject({ status: 'refunded', refundKind: 'manual' });

      // 没有押着的了：「/」退押金写明退过的在哪
      await page.keyboard.press('/');
      await page.keyboard.type('tyf', { delay: HAND_DELAY });
      await expect(page.getByTestId('cmd-matches')).toContainText('退预付 / 退押金');
      await page.keyboard.press('Enter');
      await expect(page.getByText('退过的 1 笔在明细下面列着（已退）')).toBeVisible();
    } finally {
      await cancelIfOpen(page, visitId, 'E2E：前端线押金单号收尾');
      await closeShift();
    }
  });

  test('「/」敲 dwbl 打开断网补录（原补录纸质单）：没填好不能收款；命令栏直接加的一项按纸质单时间挂；收款时会员卡不能用，结账单记着纸质单号', async ({ page }) => {
    // 扫码通道只在这一页固定成开着（同「现金结账」那一条）：默认扫码支付，↓ 是人民币现金、再 ↓ 是会员卡
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'mock', enabled: true } }));
    await login(page, 'zhangjl');
    const me = await getJson<{ permissions: string[]; today: string }>(page, '/api/auth/me');
    test.skip(!me.permissions.includes('frontdesk.backfill'), '演示账号 zhangjl 没有补录纸质单的权限（应该有）');
    const closeShift = await tempShift(page, 'E2E：前端线收银台补录临时开的班');
    let visitId: number | null = null;
    try {
      // 准备（接口）：最近三个营业日没结过账的空闲普通柜（补录的时段不和别的客人重叠；从十六分之十五处挑，避开 e2e/backfill.spec.ts 挑的最后一张），
      // 按纸质单 3 小时前接待
      const used = new Set<string>();
      for (const n of [0, 1, 2]) {
        const date = new Date(Date.parse(`${me.today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
        for (const c of await getJson<{ tagCodes: string[] }[]>(page, `/api/frontdesk/checkouts?date=${date}`)) for (const code of c.tagCodes ?? []) used.add(code);
      }
      const free = (await boardTags(page))
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit && !used.has(t.code))
        .map((t) => t.code)
        .sort();
      const tag = free[Math.floor((free.length * 15) / 16)] ?? null;
      expect(tag, '有最近没结过账的空闲男宾普通柜').not.toBeNull();
      const slip = `E2E-${Date.now().toString(36).toUpperCase()}`;
      const base = Date.now();
      const checkin = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 前端线补录', ...(await defaultTicket(page)) }],
        backfill: { slipNo: slip, at: new Date(base - 3 * H).toISOString() },
      });
      visitId = checkin.visits[0]!.id;
      // 命令栏能直接加的一项（不用选技师、只有一个价格档、男宾能用），敲它名字的拼音首字母时排在第一个
      const items = (
        await getJson<{ items: { id: number; name: string; active: boolean; technicianRequired: boolean; prices: unknown[]; gender: string | null }[] }>(page, '/api/catalog')
      ).items.filter((i) => i.active);
      const firstFor = (w: string) => items.find((j) => j.name.toLowerCase().includes(w) || pinyinInitials(j.name).startsWith(w));
      const item = items.find((i) => {
        const w = pinyinInitials(i.name);
        return !i.technicianRequired && i.prices.length <= 1 && (!i.gender || i.gender === 'male') && /^[a-z]{2,6}$/.test(w) && firstFor(w)?.id === i.id;
      });
      test.skip(!item, '演示库里没有命令栏能直接加的项目');

      await openDesk(page);
      await openTag(page, tag!);
      await page.keyboard.press('/');
      await page.keyboard.type('dwbl', { delay: HAND_DELAY });
      await expect(page.getByTestId('cmd-matches')).toContainText('断网补录');
      await page.keyboard.press('Enter');
      const bar = page.getByTestId('backfill-bar');
      await expect(bar).toContainText('请填写纸质单号');
      await expect(page.getByTestId('cashier-backfill')).toContainText('发卡台的接待不按纸质单时间登记');
      await expect(page.getByTestId('checkout-area')).toContainText('正在补录纸质单');
      await expect(page.getByTestId('desk-status-backfill')).toHaveText('补录中'); // 结账区常驻（CX59 G2）

      // 填好单号与 2 小时前：命令栏直接加一项，按这个时间挂、明细写纸质单号
      await bar.getByTestId('backfill-slip').fill(slip);
      await bar.getByTestId('backfill-at').fill(localAt(new Date(base - 2 * H)));
      await expect(bar).toContainText('接待、补单、结账都按这个时间办理');
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.type(pinyinInitials(item!.name), { delay: HAND_DELAY });
      await page.getByTestId('item-matches').getByRole('button').filter({ hasText: item!.name }).first().click();
      await expect
        .poll(async () => {
          const v = await getJson<{ lines: { name: string; status: string; backfill: { slipNo: string } | null }[] }>(page, `/api/frontdesk/visits/${visitId}`);
          return v.lines.find((l) => l.status === 'active' && l.name === item!.name)?.backfill?.slipNo ?? null;
        })
        .toBe(slip);
      await expect(page.getByTestId('bill-lines')).toContainText(`纸质单 ${slip}`);

      // 结账：离店时间先填早了（4 小时前，早于接待）；收款区写明按纸质单补录；会员卡（储值）不能用；人民币现金收刚好
      await bar.getByTestId('backfill-at').fill(localAt(new Date(base - 4 * H)));
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await expect(page.getByTestId('pay-extra')).toContainText(`补录纸质单 ${slip}`);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('pay-methods').locator('[aria-pressed="true"]')).toContainText('会员卡');
      await page.keyboard.press('Enter');
      await expect(page.getByText('补录的结账不能用会员储值').first()).toBeVisible();
      await page.keyboard.press('ArrowUp');
      await expect(page.getByTestId('pay-methods').locator('[aria-pressed="true"]')).toContainText('人民币现金');
      await page.keyboard.press('Enter');
      await settleNow(page);
      // 结不成，写去哪改；换成 1 小时前离店，光标还停在时间框里，照提示按回车就结（cash4-1）
      await expect(page.getByTestId('pay-dock')).toContainText('改好时间，再按回车');
      // 改完马上按、新的应收还在路上（网慢时）：结清按钮灰着，这一下不结、写明再按一次；应收回来了再按就结
      let counted = () => {};
      const slow = new Promise<void>((r) => (counted = r));
      await page.route('**/api/frontdesk/checkout-preview?*', async (route) => {
        await slow;
        await route.continue();
      });
      await bar.getByTestId('backfill-at').fill(localAt(new Date(base - H)));
      await expect(page.getByTestId('pay-go')).toBeDisabled();
      await bar.getByTestId('backfill-at').press('Enter');
      await expect(page.getByTestId('pay-note')).toContainText('刚才账在重新算，还没结');
      counted();
      await expect(page.getByTestId('settle-summary')).toHaveAttribute('data-ripe', 'true');
      await bar.getByTestId('backfill-at').press('Enter');
      await expect(page.getByTestId('checkout-done')).toContainText('已结清', { timeout: 30_000 });
      // 结账单按纸质单 1 小时前离店记营业日：营业日切换后一小时内跑，它记在上一个营业日，所以今天、上一天两天都查
      const slips: (string | null)[] = [];
      for (const n of [0, 1]) {
        const date = new Date(Date.parse(`${me.today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
        for (const c of await getJson<{ tagCodes: string[]; status: string; backfillSlipNo: string | null }[]>(page, `/api/frontdesk/checkouts?date=${date}`))
          if (c.status === 'completed' && c.tagCodes.includes(tag!)) slips.push(c.backfillSlipNo);
      }
      expect(slips).toContain(slip);

      // 结完这一单补录条自动关（CX44）
      await expect(page.getByTestId('backfill-bar')).toHaveCount(0);
      await expect(page.getByText('补录条关了').first()).toBeVisible();
    } finally {
      await cancelIfOpen(page, visitId, 'E2E：前端线补录收尾');
      await closeShift();
    }
  });
});

/**
 * 收款方式与 ⌥ 键用例的准备：一张空闲男宾牌（从四分之一处挑，和别的用例挑的中间、四分之三处、写死的前几张都不撞）发给「E2E 前端线收款键」、挂一笔 ¥100；
 * 收一笔要在班次里，没开班就临时开一个。cleanup：退明细、撤销来访（不结账、不碰钱箱），自己开的班按应有现金交掉
 */
async function preparePayKeys(page: Page) {
  const shiftRes = await page.request.post('/api/shifts', { data: { openingCash: 0 } });
  expect([200, 409], await shiftRes.text()).toContain(shiftRes.status());
  const opened = shiftRes.status() === 200;
  const free = (await boardTags(page))
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  const tag = free[Math.floor(free.length / 4)] ?? null;
  let visitId: number | null = null;
  const cleanup = async () => {
    if (visitId !== null) {
      const res = await page.request.get(`/api/frontdesk/visits/${visitId}`);
      const left = res.ok() ? ((await res.json()) as { status: string; lines: { id: number; status: string }[] }) : null;
      if (left?.status === 'open') {
        for (const l of left.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：前端线收款键收尾' } });
        await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：前端线收款键收尾' } });
      }
    }
    if (opened) {
      const { shift } = await getJson<{ shift: { id: number; summary: { cash: { expected: number } } } | null }>(page, '/api/shifts/current');
      if (shift) {
        const closed = await closeShiftAtExpected(page.request, shift, 'E2E：前端线收款键临时开的班');
        expect(closed.ok(), await closed.text()).toBe(true);
      }
    }
  };
  const ready = async () => {
    expect(tag, '有空闲的男宾普通柜').not.toBeNull();
    const types = await getJson<{ id: number; isDefault: boolean; active: boolean }[]>(page, '/api/frontdesk/ticket-types');
    const ticket = types.find((t) => t.isDefault && t.active);
    const r = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 前端线收款键', ...(ticket ? { ticketTypeId: ticket.id } : {}) }],
    });
    visitId = r.visits[0]!.id;
    await postJson(page, `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), customLines: [{ name: 'E2E 收款键开瓶费', amount: 10000 }], expectedTotal: 10000 });
  };
  return { tag: tag!, ready, cleanup, visitId: () => visitId };
}

/** 结账区里选着的收款方式 */
const pickedPay = (page: Page) => page.getByTestId('pay-methods').locator('[aria-pressed="true"]');

test.describe('前端线 · 收银台（新版）· 收款方式与 ⌥ 键（需求方 2026-12-01「修」）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、开班的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('还没收款、F8 正问着：⌥2 不跳页，手牌和问句都留着；Esc 不办以后 ⌥1 照全局规矩换页', async ({ page }) => {
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F8');
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText('预付当前消费');
      // 收款时 ⌥2 是现金；这里还没收款，原来会切到别的页面、手里的单放下
      await page.keyboard.press('Alt+Digit2');
      await expect(page.getByText('正在问「预付当前消费」，没有换页')).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${NEW_URL}\\?`));
      await expect(ask).toContainText('预付当前消费');
      await expect(page.getByTestId('bill-tag')).toHaveText(prep.tag);
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId('bill-tag')).toHaveText(prep.tag);
      await page.keyboard.press('Alt+Digit1');
      await expect(page).not.toHaveURL(new RegExp(NEW_URL));
    } finally {
      await prep.cleanup();
    }
  });

  test('收款收到一半：⌥数字 选第几种收款方式、不跳页；⌥0、⌥N 只提示；等 POS 时不换；退出收款以后 ⌥0 照全局规矩打开全部功能', async ({ page }) => {
    // 扫码通道只在这一页固定成开着（不改门店设置；开着时才是 7 种、默认扫码支付）。原来按本机通道跳过，CI 没开模拟通道，这一条一直没跑；
    // 这里只选方式、等 POS，不真扫码收款
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'mock', enabled: true } }));
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      // 通道开着：和原来一样，默认扫码支付，7 种，没有灰的
      await expect(pickedPay(page)).toContainText('扫码支付');
      await expect(page.getByTestId('pay-methods').locator('button')).toHaveCount(7);
      await expect(page.getByTestId('pay-scan-off')).toHaveCount(0);

      // ⌥2 = 人民币现金；先收 ¥1（收到一半）
      await page.keyboard.press('Alt+Digit2');
      await expect(pickedPay(page)).toContainText('人民币现金');
      await expect(page).toHaveURL(new RegExp(`${NEW_URL}\\?`));
      await page.keyboard.type('1', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥1.00');

      // 收到一半按 ⌥1、⌥5：选第几种，页面不切走，已收的那笔还在
      await page.keyboard.press('Alt+Digit1');
      await expect(pickedPay(page)).toContainText('扫码支付');
      await page.keyboard.press('Alt+Digit5');
      await expect(pickedPay(page)).toContainText('POS机');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥1.00');
      await expect(page).toHaveURL(new RegExp(NEW_URL));
      // 没有第 9 种：提示一句，不跳页
      await page.keyboard.press('Alt+Digit9');
      await expect(page.getByText('收款方式只有 7 种').first()).toBeVisible();
      await expect(pickedPay(page)).toContainText('POS机');
      // ⌥0 是「更多方式」（SY2），就地在结账区里问；不打开全部功能。Esc 不加；⌥N 不去通知页
      await page.keyboard.press('Alt+Digit0');
      await expect(page.getByTestId('checkout-area').getByTestId('ask-panel')).toContainText('更多方式');
      await expect(page.getByTestId('command-palette')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      await expect(pickedPay(page)).toContainText('POS机');
      await page.keyboard.press('Alt+KeyN');
      await expect(page.getByText('正在收款：⌥N 先不去系统通知').first()).toBeVisible();
      await expect(page).toHaveURL(new RegExp(NEW_URL));
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥1.00');

      // 等 POS 收款时 ⌥数字 不换方式
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-wait')).toContainText('等待 POS机 收款');
      await page.keyboard.press('Alt+Digit2');
      await expect(page.getByText('正在等 POS机 收款，没有换方式').first()).toBeVisible();
      await expect(page.getByTestId('pay-wait')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(pickedPay(page)).toContainText('POS机');

      // 退出收款（没结账）：登记的 ¥1 要选「放弃登记」才退（前台体验 01）；退出以后 ⌥0 照全局规矩打开「全部功能」
      await dropHeldAndLeave(page, '现金 ¥1.00');
      await page.keyboard.press('Alt+Digit0');
      await expect(page.getByTestId('command-palette')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('command-palette')).toHaveCount(0);
    } finally {
      await prep.cleanup();
    }
  });

  test('2026-12-04 收银需求 01 + 1205-16：第三方支付的交易号必填，空着回车不记不结；输了不对的照旧拦，输对了记下、收齐结清', async ({ page }) => {
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'mock', enabled: true } }));
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      // 改了名：POS机、第三方支付（原来叫星POS、建行支付）
      const methods = page.getByTestId('pay-methods');
      await expect(methods.locator('[data-pay="pos1"]')).toContainText('POS机');
      await expect(methods.locator('[data-pay="pos2"]')).toContainText('第三方支付');
      await expect(methods).not.toContainText('星POS');
      await expect(methods).not.toContainText('建行');
      // 点了「第三方支付」（焦点停在按钮上）→ 回车进等待 → 敲个不对的交易号回车：拦下
      await methods.locator('[data-pay="pos2"]').click();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-wait')).toContainText('等待 第三方支付 收款');
      // 焦点在「改金额」上按回车：是改金额（退回选方式），不是记下这一笔（Codex 审查）
      await page
        .getByTestId('pay-wait')
        .getByRole('button', { name: /改金额/ })
        .focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-wait')).toHaveCount(0);
      await expect(page.getByTestId('pay-got')).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-wait')).toContainText('等待 第三方支付 收款');
      await page.keyboard.type('12', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByText('交易号要 4–32 位').first()).toBeVisible();
      await expect(page.getByTestId('pay-wait')).toBeVisible();
      // 1205-16：第三方支付的交易号必填——清空以后直接回车不记、不结账
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Enter');
      await expect(page.getByText('先输第三方支付的交易号').first()).toBeVisible();
      await expect(page.getByTestId('pay-wait')).toBeVisible();
      await expect(page.getByTestId('checkout-done')).toHaveCount(0);
      // 输了交易号再回车：记下这一笔，收齐了出结清汇总，再回车结清
      await page.keyboard.type('TP20261205', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('ask-panel')).toContainText('第三方支付 到账');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await settleNow(page);
      await expect(page.getByTestId('checkout-done')).toContainText('已结清', { timeout: 30_000 });
    } finally {
      await prep.cleanup();
    }
  });

  test('2026-12-04 收银需求 08：应收 ¥0（门票赠送、没有消费）F12 后回车直接结清，不加一笔 ¥0 的现金', async ({ page }) => {
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'off', enabled: false } }));
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      // 把那一笔开瓶费作废、门票赠送：应收 ¥0
      const visit = await getJson<{ id: number; lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${prep.visitId()}`);
      for (const l of visit.lines.filter((x) => x.status === 'active')) await postJson(page, `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E：应收 ¥0' });
      const pv = await getJson<{ totalAmount: number }>(page, `/api/frontdesk/checkout-preview?ids=${visit.id}`);
      if (pv.totalAmount > 0) {
        const g = await postJson<{ grantId: string }>(page, '/api/auth/authorize', {
          purpose: 'ticket_line_discount',
          scope: { visitId: visit.id, finalAmount: 0, reason: 'E2E 应收零' },
          mode: 'password',
          username: 'linlan',
          password: PASSWORD,
        });
        await postJson(page, `/api/frontdesk/visits/${visit.id}/ticket-discount`, {
          clientKey: randomUUID(),
          expectedAmount: pv.totalAmount,
          finalAmount: 0,
          reason: 'E2E 应收零',
          grantId: g.grantId,
        });
      }
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await expect(page.getByTestId('pay-go')).toContainText('确认结账 ¥0.00');
      await page.keyboard.press('Enter');
      await settleNow(page);
      await expect(page.getByTestId('checkout-done')).toContainText('已结清', { timeout: 30_000 });
      await expect(page.getByTestId('pay-row-cash')).toHaveCount(0);
    } finally {
      await prep.cleanup();
    }
  });

  test('2026-12-04 收银需求 06：选挂账，挂账那一笔旁边能就地新建协议单位，建好自动选上', async ({ page }) => {
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'mock', enabled: true } }));
    await login(page, 'linlan');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await page.keyboard.press('Alt+Digit7');
      await expect(pickedPay(page)).toContainText('挂账');
      // 等应收取回来再回车：取到之前收款按钮写「挂账 收 ¥0.00」，这时回车只提示「应收还没取到 稍等一下再按回车」、不往下走（#713 verify 碰到过一次）
      await expect(page.getByTestId('pay-go')).toContainText(/挂账 收 ¥[1-9]/);
      await page.keyboard.press('Enter');
      // SY 第二批：已经有协议单位的，结账区先问挂到哪个；要当场新建的选「新建协议单位」，照旧在中栏那一笔旁边新建
      const unitAsk = page.getByTestId('checkout-area').getByTestId('ask-panel');
      const row = page.getByTestId('on-account-row');
      await expect(unitAsk.or(row)).toBeVisible();
      if (await unitAsk.isVisible()) await unitAsk.getByRole('button', { name: /新建协议单位/ }).click();
      await expect(row).toBeVisible();
      await row.getByTestId('on-account-new').click();
      const code = `E${Date.now().toString().slice(-7)}`;
      await page.getByTestId('ar-code').fill(code);
      await page.getByTestId('ar-name').fill(`E2E 挂账单位 ${code}`);
      // 收银台改版 CX75：收银台新建的协议单位要填挂账额度，没填不让存
      await page.getByTestId('ar-account-save').click();
      await expect(page.getByText('收银台新建的协议单位要填挂账额度')).toBeVisible();
      await page.getByTestId('ar-limit').fill('5000');
      await page.getByTestId('ar-account-save').click();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(row.getByTestId('on-account-unit').locator('option:checked')).toContainText(code);
      // 不结账：退出收款
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    } finally {
      await prep.cleanup();
    }
  });

  test('收银台结账流程第二批：选挂账回车，结账区里问挂到哪个协议单位、签单人，问完才记；核对清单写挂到哪', async ({ page }) => {
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'mock', enabled: true } }));
    await login(page, 'linlan');
    const code = `S${Date.now().toString().slice(-7)}`;
    const name = `E2E 就地挂账 ${code}`;
    const made = await page.request.post('/api/erp/receivables/accounts', { data: { code, name, creditLimitCents: 100_000_000 } });
    expect(made.status(), await made.text()).toBeLessThan(300);
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      const area = page.getByTestId('checkout-area');
      await expect(area.getByTestId('cashier-search')).toBeVisible();
      await page.keyboard.press('Alt+Digit7');
      await expect(pickedPay(page)).toContainText('挂账');
      // 等应收取回来再回车（同上一条「收银需求 06」）：没取到时回车只提示「应收还没取到」
      await expect(page.getByTestId('pay-go')).toContainText(/挂账 收 ¥[1-9]/);
      await page.keyboard.press('Enter');
      // 不再先记一笔空的挂账、展开中栏：就在结账区问挂到哪个协议单位（数字键选，或敲编号）
      const ask = area.getByTestId('ask-panel');
      await expect(ask).toContainText('挂到哪个协议单位');
      await expect(ask).toContainText('挂账 ¥');
      await expect(ask).not.toContainText('挂账 ¥0.00');
      // 问着不能换方式：收款方式那一排收起来（1280×720 上不把上面三栏挤没）
      await expect(area.getByTestId('pay-methods')).toHaveCount(0);
      await expect(page.getByTestId('on-account-row')).toHaveCount(0);
      await expect(page.getByTestId('pay-got')).toHaveCount(0);
      await page.keyboard.type(code.toLowerCase(), { delay: HAND_DELAY });
      await expect(area.getByTestId('ask-live')).toHaveText(`对上：${code} · ${name}`);
      await page.keyboard.press('Enter');
      // 签单人空着回车不记，写明为什么
      await expect(ask).toContainText(`挂到 ${name}`);
      await page.keyboard.press('Enter');
      await expect(area.getByTestId('pay-note')).toContainText('没写签单人，这一笔没挂');
      await expect(page.getByTestId('pay-got')).toHaveCount(0);
      // 再来一次，写了签单人才记：正好收齐，核对清单写挂到哪
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('挂到哪个协议单位');
      await page.keyboard.type(code, { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(ask).toContainText(`挂到 ${name}`);
      await expect(area.getByTestId('cashier-search')).toBeFocused();
      await page.keyboard.type('E2E 王经理', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      const summary = page.getByTestId('settle-summary');
      await expect(summary).toContainText(`挂账 · ${name}`);
      await expect(page.getByTestId('on-account-row')).toHaveCount(0);
      // 不结账：Esc 回去改收款（中栏那一笔已选好单位、写好签单人），再放弃登记的退出收款
      await page.keyboard.press('Escape');
      await expect(summary).toHaveCount(0);
      await expect(page.getByTestId('on-account-row').getByTestId('on-account-unit').locator('option:checked')).toContainText(code);
      await expect(page.getByTestId('on-account-row').getByTestId('on-account-signer')).toHaveValue('E2E 王经理');
      await dropHeldAndLeave(page, '挂账');
    } finally {
      await prep.cleanup();
    }
  });

  test('2026-12-04 收银需求 07：同行两张手牌都勾了结，F8 预付当前消费按两张此刻应收的合计', async ({ page }) => {
    await login(page, 'xiaozhou');
    const free = (await boardTags(page))
      .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
      .map((t) => t.code)
      .sort();
    const pair = free.slice(Math.floor(free.length / 3), Math.floor(free.length / 3) + 2);
    expect(pair.length, '有两张空闲的男宾普通柜').toBe(2);
    const r = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: pair.map((tagCode) => ({ tagCode, zone: 'male', guestLabel: 'E2E 预付两张' })),
    });
    const ids = r.visits.map((v) => v.id);
    const closeShift = await tempShift(page, 'E2E：预付两张临时开的班');
    let depositId = 0;
    try {
      // 两张一起结算一次（Codex #306：会员折扣、抹零按整单，不是每张算好再相加）
      const sum = (await getJson<{ currentDueCents: number }>(page, `/api/frontdesk/visits/${ids[0]}/prepay-quote?also=${ids[1]}`)).currentDueCents;
      await openDesk(page);
      await openTag(page, pair[0]!);
      // CX10：只有滴过的那张默认结账离场，同组另一张默认「这次不管」；Ctrl+A 全组离场（CX11）
      await expect(page.getByTestId(`mate-head-${pair[1]}`)).toContainText('这次不管');
      await page.keyboard.press('Control+a');
      await expect(page.getByTestId(`mate-head-${pair[1]}`)).not.toContainText('这次不管');
      const ask = page.getByTestId('ask-panel');
      await page.keyboard.press('F8');
      await expect(ask).toContainText('这次结账 2 张手牌');
      await expect(ask).toContainText(pair[1]!);
      await expect(ask).toContainText(`此刻应收 ¥${(sum / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);

      // 记一笔 ¥10 预付在第一张上（CX08）：顶栏、左栏写「已预付 ¥10.00 · 时:分」，结账区写本次补多少
      const after = await postJson<{ deposits: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${ids[0]}/deposits`, {
        clientKey: randomUUID(),
        method: 'cash',
        amount: 1000,
        reason: '预付当前消费',
        ref: '',
        kind: 'current_bill_prepay',
      });
      depositId = after.deposits.find((d) => d.status === 'held')!.id;
      await openDesk(page);
      await openTag(page, pair[0]!);
      await expect(page.getByTestId('bill-prepaid')).toContainText(/已预付 ¥10\.00 · \d{2}:\d{2}/);
      await expect(page.getByTestId(`mate-prepaid-${pair[0]}`)).toContainText('已预付 ¥10.00');
      await expect(page.getByTestId('checkout-delta')).toContainText('本次补');
      // 预付确认单（CX07）：付款人没写就是客人本人、手牌在客人手上、发票离场时开
      await page.goto(`/print/prepay/${ids[0]}/${depositId}`);
      const slip = page.getByTestId('print-prepay');
      await expect(slip).toContainText('客人本人');
      await expect(slip).toContainText('在客人手上，离场时交回');
      await expect(slip).toContainText('发票离场结账时开');
    } finally {
      // 退预付要值班经理授权（CX09）
      if (depositId) {
        const g = await page.request.post('/api/auth/authorize', { data: { username: 'linlan', password: PASSWORD, purpose: 'prepay_refund', scope: { depositId } } });
        const grantId = g.ok() ? ((await g.json()) as { grantId: string }).grantId : undefined;
        await page.request.post(`/api/frontdesk/deposits/${depositId}/refund`, { data: { clientKey: randomUUID(), grantId } });
      }
      for (const id of ids) await page.request.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：预付两张收尾' } });
      await closeShift();
    }
  });

  test('2026-12-04 收银需求 09：收款中账单变了（那一笔打了折，赠送同理）：提示应收变了、已收的留着，不会自动结账', async ({ page }) => {
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'mock', enabled: true } }));
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await expect(page.getByTestId('checkout-due')).toContainText('¥'); // 应收取到以前回车不收
      await page.keyboard.press('Alt+Digit2');
      await page.keyboard.type('1', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥1.00');
      // 别处（或这台在单项操作里）给开瓶费打了九折：应收变了（赠送、恢复原价、退项都一样）
      const visit = await getJson<{ lines: { id: number; status: string; amount: number }[] }>(page, `/api/frontdesk/visits/${prep.visitId()}`);
      const line = visit.lines.find((x) => x.status === 'active')!;
      const finalAmount = Math.round((line.amount * 90) / 100);
      const g = await postJson<{ grantId: string }>(page, '/api/auth/authorize', {
        purpose: 'line_discount',
        scope: { lineId: line.id, finalAmount, reason: 'E2E 收款中打折' },
        mode: 'password',
        username: 'linlan',
        password: PASSWORD,
      });
      await postJson(page, `/api/frontdesk/lines/${line.id}/discount`, { clientKey: randomUUID(), rate: 90, reason: 'E2E 收款中打折', grantId: g.grantId });
      // 结账核对每 30 秒刷新一次：刷到以后退出收款
      await expect(page.getByText(/应收变了：/).first()).toBeVisible({ timeout: 45_000 });
      await expect(page.getByTestId('desk-status-due')).toContainText('应收变了'); // 提示消失以后结账区照样写着（CX59 G2）
      // 停在收款里、已收的那 ¥1 留着（扫码已扣、现金已收的不能清掉重收，Codex 审查），不会自动结账
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥1.00');
      await page.waitForTimeout(1500);
      await expect(page.getByTestId('checkout-done')).toHaveCount(0);
      // 收银需求 15：右边预结小票上，打了折的那一行标「优惠」、原价划掉、写折后价
      const row = page.getByTestId(`receipt-line-${line.id}`);
      await expect(row.getByTestId('receipt-line-discount')).toHaveText('优惠');
      await expect(row).toContainText('¥90.00');
      await expect(row.locator('s')).toContainText('¥100.00');
    } finally {
      await prep.cleanup();
    }
  });

  test('扫码付安全（CX53、CX57）：等客人输密码时 Esc 不退、「撤销这次扫码」；到账的一笔不能删、不能丢下离开，「退回这笔」只认鼠标点', async ({ page }) => {
    // CI 没开模拟通道：通道状态、扫码收款、撤销、退回都在这一页拦下换成假的（不碰真的交易）；结账不做，退回以后整单照旧开着
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'mock', enabled: true, fault: null, manualAllowed: true } }));
    await login(page, 'xiaozhou');
    const me = (await getJson<{ staff: { id: number } }>(page, '/api/auth/me')).staff.id;
    const tx = (id: number, status: string, amountCents: number) => ({
      id,
      outTradeNo: `YZPE2E${id}`,
      provider: 'wechat',
      purpose: 'checkout',
      amountCents,
      status,
      providerTradeNo: status === 'paid' ? `MOCKE2E${id}` : null,
      failReason: status === 'closed' ? '收银员撤销了这次扫码' : null,
      staffId: me,
      staffName: '小周',
      createdAt: new Date().toISOString(),
      consumed: null,
      refundCents: 0,
      refunds: [],
    });
    let nextId = 990_001;
    const charged: { amountCents: number; authCode: string }[] = [];
    const cancels: string[] = [];
    const refunds: string[] = [];
    await page.route('**/api/pay/terminal', (route) => {
      const body = route.request().postDataJSON() as { amountCents: number; authCode: string };
      charged.push(body);
      return route.fulfill({ json: tx(nextId++, body.authCode.endsWith('2222') ? 'paying' : 'paid', body.amountCents) });
    });
    await page.route(/\/api\/pay\/terminal\/\d+$/, (route) => route.fulfill({ json: tx(Number(route.request().url().split('/').pop()), 'paying', 100) }));
    await page.route(/\/api\/pay\/terminal\/\d+\/cancel$/, (route) => {
      cancels.push(route.request().url());
      return route.fulfill({ json: tx(Number(route.request().url().split('/').at(-2)), 'closed', 100) });
    });
    await page.route(/\/api\/pay\/terminal\/\d+\/refund$/, (route) => {
      refunds.push(route.request().url());
      return route.fulfill({ json: { ...tx(Number(route.request().url().split('/').at(-2)), 'paid', 100), refundCents: 100 } });
    });
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await expect(page.getByTestId('pay-go')).toContainText('扫码支付');
      await expect(page.getByTestId('checkout-due')).toContainText('¥'); // 应收取到以前回车不收，机器慢时会抢在前面
      // 只扫 ¥1（不够应收，不会自动结账）
      await page.keyboard.type('1', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');

      // ① 客人还在输密码：Esc 不退，「撤销这次扫码」去撤单，撤了才能换
      await page.keyboard.type('134567890123452222');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('scan-paying')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByText('正在等支付结果').first()).toBeVisible();
      await expect(page.getByTestId('scan-paying')).toBeVisible();
      await page.getByTestId('scan-cancel').click();
      await expect(page.getByTestId('scan-error')).toContainText('已撤销这次扫码');
      expect(cancels).toHaveLength(1);

      // ② 再扫一次，到账：记成一笔锁定的收款
      await page.keyboard.type('134567890123450001');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-got')).toContainText('微信 ¥1.00');
      expect(charged.map((c) => c.amountCents)).toEqual([100, 100]);
      // 收了扫码的钱：Esc 不能丢下这一单
      await page.keyboard.press('Escape');
      await expect(page.getByText('已扫码收了客人的钱，不能丢下这一单').first()).toBeVisible();
      await expect(page.getByTestId('pay-dock')).toBeVisible();

      // ③ 收款明细里：不能删、没有「不用这一笔」，只能「退回这笔」
      await page.getByRole('button', { name: '改这几笔' }).click();
      const row = page.getByTestId('pay-row-wechat');
      await expect(row.getByRole('button', { name: '移除这笔收款' })).toBeDisabled();
      await expect(row.getByRole('button', { name: '不用这一笔' })).toHaveCount(0);
      await row.getByTestId('scan-refund-990002').click();
      await page.getByTestId('scan-refund-reason').fill('客人改付现金');
      const confirm = page.getByTestId('scan-refund-confirm');
      await expect(page.getByText('用鼠标点「退回这笔」确认')).toBeVisible();
      // 键盘回车、空格都不算
      await confirm.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      await page.waitForTimeout(300);
      expect(refunds).toHaveLength(0);
      await expect(confirm).toBeVisible();
      // 鼠标点：退回，这一笔从收款里去掉，之后能离开
      await confirm.click();
      await expect(page.getByText('已提交原路退回').first()).toBeVisible();
      expect(refunds).toHaveLength(1);
      await expect(page.getByTestId('pay-row-wechat')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('pay-dock')).toHaveCount(0);
    } finally {
      await prep.cleanup();
    }
  });

  test('别处收了没入账的钱（防并发 BK2–BK5）：收款区上面写明是谁收的，能请经理放行；接上就记进这次收款、不再提醒', async ({ page }) => {
    // 「没入账的」列表换成假的（不碰真的交易），只核对提醒与接上，不结账
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'mock', enabled: true, fault: null, manualAllowed: true } }));
    let visitId = 0;
    await page.route('**/api/pay/terminal/open', (route) =>
      route.fulfill({
        json: [
          {
            id: 991_001,
            outTradeNo: 'YZPE2E991001',
            provider: 'wechat',
            purpose: 'checkout',
            amountCents: 100,
            status: 'paid',
            providerTradeNo: 'MOCKE2E991001',
            paidAt: new Date().toISOString(),
            failReason: null,
            refundCents: 0,
            consumed: null,
            scope: { visitIds: [visitId], tagCodes: ['E2E'], tableSessionIds: [], tableNames: [] },
            staffId: 990_000,
            staffName: '小王',
            createdAt: new Date().toISOString(),
            refunds: [],
          },
        ],
      }),
    );
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      visitId = prep.visitId()!;
      await openDesk(page);
      await openTag(page, prep.tag);
      // F8 收预付：问金额之前就说清楚，不收
      await page.keyboard.press('F8');
      await expect(page.getByText('小王 的微信 ¥1.00到账了没入账')).toBeVisible();
      await page.keyboard.press('F12');
      const notice = page.getByTestId('pay-conflict');
      await expect(notice).toContainText('小王 的微信 ¥1.00');
      await notice.getByTestId('pay-conflict-pass').click();
      await page.getByTestId('pay-conflict-reason').fill('客人改付现金');
      await page.getByTestId('pay-conflict-confirm').click();
      await expect(page.getByText('还有没处理的扫码 / POS 钱，先结账')).toBeVisible();
      await page.keyboard.press('Escape');
      await notice.getByTestId('pay-conflict-attach-991001').click();
      await expect(page.getByTestId('pay-got')).toContainText('微信 ¥1.00');
      await expect(notice).toHaveCount(0);
    } finally {
      await prep.cleanup();
    }
  });

  test('扫码通道没开：扫码支付是灰的、写明原因，默认人民币现金；↑↓、⌥1、点它都进不了「等待扫码」；微信、支付宝到账后手动登记', async ({ page }) => {
    // 通道没开：只把这一页取到的通道状态换成「没开」（不改门店设置）
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'off', enabled: false } }));
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      const methods = page.getByTestId('pay-methods');
      const scan = methods.locator('[data-pay="scan"]');
      await expect(pickedPay(page)).toContainText('人民币现金');
      await expect(scan).toBeDisabled();
      await expect(scan).toHaveAttribute('title', /扫码通道没开/);
      await expect(page.getByTestId('pay-scan-off')).toHaveText('扫码通道没开：用收款机或扫码牌收，到账后选微信或支付宝登记');
      await expect(methods.locator('button')).toHaveCount(9);
      // 已挂开瓶费，等应收取回再回车，不能把加载中的 ¥0.00 当作准备就绪。
      await expect(page.getByTestId('pay-go')).toContainText(/人民币现金 收 ¥[1-9][\d,]*\.\d{2}/);
      // 没自己选过、空着回车（= 整单按默认现金收齐）：第一次只提示确认，不收（不会「F12、回车」一下结成现金）
      await page.keyboard.press('Enter');
      await expect(page.getByText('确认用「人民币现金」收：再按一次回车').first()).toBeVisible();
      await expect(page.getByTestId('pay-got')).toHaveCount(0);

      // ↑ 跳过扫码支付到最后一种（支付宝），↓ 回到人民币现金
      await page.keyboard.press('ArrowUp');
      await expect(pickedPay(page)).toContainText('支付宝');
      await page.keyboard.press('ArrowDown');
      await expect(pickedPay(page)).toContainText('人民币现金');
      // ⌥1：提示不能用，不换；点也点不动
      await page.keyboard.press('Alt+Digit1');
      await expect(page.getByText('「扫码支付」现在不能用，没有换').first()).toBeVisible();
      await expect(pickedPay(page)).toContainText('人民币现金');
      await scan.click({ force: true });
      await expect(pickedPay(page)).toContainText('人民币现金');
      await expect(page.getByTestId('pay-wait')).toHaveCount(0);

      // ⌥8 = 微信：到账后登记；先登记 ¥1，记成微信
      await page.keyboard.press('Alt+Digit8');
      await expect(pickedPay(page)).toContainText('微信');
      await expect(page.getByTestId('pay-go')).toContainText(/微信 到账登记 ¥[\d,]+\.\d{2}/);
      await page.keyboard.type('1', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      // CX73：手工登记的微信先输支付单号，空着回车不记
      await expect(page.getByTestId('pay-wait')).toContainText('等待 微信 收款');
      await page.keyboard.press('Enter');
      await expect(page.getByText('先输微信的交易号').first()).toBeVisible();
      await expect(page.getByTestId('pay-got')).toHaveCount(0);
      await page.keyboard.type('4200002026120801', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      // 人工登记先问一句到账了没有（CX48）：直接回车 = 还没到账，不记
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText('已看到到账 ¥1.00');
      await page.keyboard.press('Enter');
      await expect(page.getByText('微信 这一笔没记').first()).toBeVisible();
      await expect(page.getByTestId('pay-got')).toHaveCount(0);
      // 再回车、选「已看到到账」才记下
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('已看到到账 ¥1.00');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-got')).toContainText('微信 ¥1.00');
      await expect(page.getByTestId('pay-wait')).toHaveCount(0);

      // 退出收款（没结账，这一笔不入账）：登记的微信 ¥1 要选「放弃登记」才退（前台体验 01）
      await dropHeldAndLeave(page, '微信 ¥1.00');
    } finally {
      await prep.cleanup();
    }
  });

  test('审稿补的：默认选着扫码支付、收款中通道变成没开：提示还没有收，第一次回车不收、再按才收（不会一下记成现金结掉）', async ({ page }) => {
    // 通道状态只在这一页换（不改门店设置）；装上假时钟，快进 61 秒让通道状态过期，再让页面重新查一次（不用真等一分钟）
    let scanMode: 'mock' | 'off' = 'mock';
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: scanMode === 'mock' ? { mode: 'mock', enabled: true } : { mode: 'off', enabled: false } }));
    await page.clock.install();
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await expect(pickedPay(page)).toContainText('扫码支付');
      await expect(page.getByTestId('pay-scan-off')).toHaveCount(0);

      // 收银员没自己选（默认的扫码支付），还没回车：通道变成没开
      scanMode = 'off';
      const refetched = page.waitForResponse('**/api/pay/terminal/status');
      await page.clock.fastForward(61_000);
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
      await refetched;
      await expect(page.getByText('扫码通道没开了，还没有收').first()).toBeVisible();
      await expect(pickedPay(page)).toContainText('人民币现金');
      await expect(page.getByTestId('pay-scan-off')).toBeVisible();

      // 第一次回车只提示、不收；已收里什么都没有，也没有发结账
      let posted = 0;
      await page.route('**/api/frontdesk/checkouts', (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        posted += 1;
        return route.abort();
      });
      await page.keyboard.press('Enter');
      await expect(page.getByText('确认用「人民币现金」收：再按一次回车').first()).toBeVisible();
      await expect(page.getByTestId('pay-got')).toHaveCount(0);
      // 付款码打进金额框：不当金额，也不收。扫码枪打得快（这里约 20 毫秒一个字，用 CDP 发键），和读卡器一样被认刷卡拦下（收款时不读，框里不留字）
      await slowReader(page, '134567890123456789', 20);
      await expect(page.getByText('正在收款：刷卡没有读').first()).toBeVisible();
      await expect(page.getByTestId('cashier-search')).toHaveValue('');
      await expect(page.getByTestId('pay-got')).toHaveCount(0);
      // 人手一个一个敲进框里，回车时认出像付款码。按 150 毫秒一个字敲：18 位、字间隔 120 毫秒以内是慢的读卡器（deskCard），
      // 按 HAND_DELAY 敲在构建版（CI）上量到的间隔只有 95–100 毫秒，会被当成刷卡拦下，走不到这一句
      await page.keyboard.type('134567890123456789', { delay: 150 });
      await expect(page.getByTestId('cashier-search')).toHaveValue('134567890123456789');
      await page.keyboard.press('Enter');
      await expect(page.getByText('这像是付款码，「人民币现金」没有收').first()).toBeVisible();
      await expect(page.getByTestId('pay-got')).toHaveCount(0);
      // 再按一次回车才收（这里只收 ¥1，不结账）
      await page.keyboard.type('1', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥1.00');
      expect(posted).toBe(0);
      await dropHeldAndLeave(page, '现金 ¥1.00');
      expect(posted).toBe(0);
    } finally {
      await prep.cleanup();
    }
  });

  test('收银台结账流程 SY2：「改这几笔」展开以后 ⌥数字 照旧是底部按钮上写的那一种，中栏不再有加方式的按钮；⌥0 是更多方式', async ({ page }) => {
    await page.route('**/api/pay/terminal/status', (route) => route.fulfill({ json: { mode: 'off', enabled: false } }));
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await page.keyboard.press('F12');
      await expect(pickedPay(page)).toContainText('人民币现金');
      // 按钮上写的是 ⌥2，不是光秃秃的 2（光按数字是敲金额）
      await expect(page.getByTestId('pay-methods').locator('[data-pay="cash"]')).toContainText('⌥2');
      await page.keyboard.type('1', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      // 分开收的一笔一行，照按的按钮叫；还差的写「还差」，按钮写「收剩下的」
      await expect(page.getByTestId('pay-got-row')).toHaveCount(1);
      await expect(page.getByTestId('pay-got')).toContainText('人民币现金 ¥1.00');
      await expect(page.getByTestId('pay-go')).toContainText('人民币现金 收剩下的');
      await page.getByTestId('pay-got').getByRole('button', { name: '改这几笔' }).click();
      const extra = page.getByTestId('pay-extra');
      const rows = extra.locator('ul > li');
      await expect(rows).toHaveCount(1);
      await expect(extra.getByTestId('pay-adders-off')).toBeVisible();
      await expect(extra.locator('[data-paykey]')).toHaveCount(0);

      // ⌥1 选底部第一种（扫码支付，通道没开是灰的：只提示、不换），⌥4 选港元；中栏不加行
      await page.keyboard.press('Alt+Digit4');
      await expect(pickedPay(page)).toContainText('港元');
      await expect(rows).toHaveCount(1);
      await page.keyboard.press('Alt+Digit2');
      await expect(pickedPay(page)).toContainText('人民币现金');
      await expect(rows).toHaveCount(1);
      await expect(page).toHaveURL(new RegExp(NEW_URL));

      // ⌥0：更多方式就地问（写在结账区里），选「其他」加一笔，光标落到这一笔上
      await page.keyboard.press('Alt+Digit0');
      const ask = page.getByTestId('checkout-area').getByTestId('ask-panel');
      await expect(ask).toContainText('更多方式');
      // SY5：只剩公司承担、其他；优惠 / 免单、团购券、券写去哪里办
      await expect(ask.getByRole('button', { name: /公司承担|其他/ })).toHaveCount(2);
      await expect(ask).toContainText('会员的券和券码在「权益」');
      await ask.getByRole('button', { name: /其他/ }).click();
      await expect(rows).toHaveCount(2);
      await expect(page.getByTestId('pay-note')).toContainText('加了一笔「其他」');
      await expect(page).toHaveURL(new RegExp(NEW_URL));

      // 登记的现金 ¥1 要选「放弃登记」才退（前台体验 01）；加的「其他」不是亲手收的钱，不算登记
      await dropHeldAndLeave(page, '现金 ¥1.00');
    } finally {
      await prep.cleanup();
    }
  });

  test('收银台结账流程 SY5：收款中按 F4 先退回账单、登记的现金留着；敲「免单」记成整单免掉（扣掉留着的），收款时带成一笔优惠 / 免单，回车请值班经理当场授权，再回车核对、结清', async ({ page }) => {
    await login(page, 'xiaozhou');
    const prep = await preparePayKeys(page);
    try {
      await prep.ready();
      await openDesk(page);
      await openTag(page, prep.tag);
      await expect(dueKey(page)).not.toHaveText('¥0.00');
      const ask = page.getByTestId('ask-panel');
      const { totalAmount } = await getJson<{ totalAmount: number }>(page, `/api/frontdesk/checkout-preview?ids=${prep.visitId()}`);
      const waived = formatYuan(totalAmount - 50);

      // 收款中先现金收 ¥0.50，再按 F4：先退回账单再问（收款时不再新加优惠、团购券、券），登记的现金留着
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await page.keyboard.press('Alt+Digit2');
      await expect(pickedPay(page)).toContainText('人民币现金');
      await page.keyboard.type('0.5', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥0.50');
      await page.keyboard.press('F4');
      await expect(page.getByTestId('pay-dock')).toHaveCount(0);
      await expect(page.getByText('登记的 现金 ¥0.50 留着').first()).toBeVisible();
      await expect(ask).toContainText('整单免掉敲「免单」');

      // 敲「免单」：下面写清收款时授权；选原因以后账单上记一行整单免掉，免的是扣掉留着的 ¥0.50 以后的（Codex #811 P1），应收写 ¥0.50
      await page.keyboard.type('免单', { delay: HAND_DELAY });
      await expect(page.getByTestId('ask-live')).toContainText('整单免掉：收款时带成一笔「优惠 / 免单」');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('原因是？收款时请有授权权限的负责人当场授权');
      await ask.getByRole('button', { name: /客诉补偿/ }).click();
      await expect(page.getByText('整单免掉记下了，还没授权').first()).toBeVisible();
      await expect(page.getByTestId('bill-waive')).toContainText('整单免掉 · 客诉补偿');
      await expect(page.getByTestId('bill-waive')).toContainText(waived);
      await expect(dueKey(page)).toHaveText('¥0.50');

      // F12：带上一笔优惠 / 免单、带回留着的现金 ¥0.50，还差 ¥0；回车先请授权（不出核对清单）
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-got')).toContainText('优惠 / 免单');
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥0.50');
      await page.keyboard.press('Enter');
      const auth = page.getByRole('dialog', { name: /^当场授权/ });
      await expect(auth).toBeVisible();
      await expect(page.getByTestId('settle-summary')).toHaveCount(0);
      await expect(page.getByTestId('pay-note')).toContainText('请有授权权限的负责人当场授权');
      await auth.getByLabel('授权人手机号').fill('linlan');
      await auth.getByLabel('授权人密码').fill('yuzu2026');
      await auth.getByTestId('authorize-submit').click();
      await expect(auth).toBeHidden();

      // 授权好了：回车出核对清单，再回车结清
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('settle-summary')).toContainText('优惠 / 免单');
      await expect(page.getByTestId('settle-summary')).toContainText(waived);
      await settleNow(page);
      await expect(page.getByTestId('checkout-done')).toContainText('已结清', { timeout: 30_000 });
      const v = await getJson<{ status: string }>(page, `/api/frontdesk/visits/${prep.visitId()}`);
      expect(v.status).not.toBe('open');
    } finally {
      await prep.cleanup();
    }
  });
});

/** 键盘式读卡器：很快打出芯片号再回车（delay 8 是一般的读卡器） */
/**
 * 快的读卡器（字间隔 delay 毫秒）：和 slowReader 一样按真读卡器的样子发键、带上按下的时间。
 * 原来用 keyboard.type 的 delay：前一张刚打开、页面正忙时，页面量到的字间隔会超过 120 毫秒，第二次滴卡不被认成刷卡（CI 上「本次已刷」没出来）
 */
async function swipeCard(page: Page, uid: string, delay: number) {
  await slowReader(page, uid, delay);
}
/**
 * 慢的读卡器（字间隔 60–100 毫秒）：按真读卡器的样子发键——每个键带上「按下的时间」（gapMs 一个字排好）、到点才发（CDP 的
 * Input.dispatchKeyEvent 带 timestamp），页面里 KeyboardEvent.timeStamp 就是这个时间，和真 USB 读卡器一样不受页面画得快慢影响。
 * 不用 keyboard.type 的 delay：Playwright 要等页面处理完一个键才发下一个，这一页量到的间隔比 delay 大 20–50 毫秒、机器忙时第一个间隔到 130 以上，
 * 会超过新版认刷卡（deskCard 默认：至少 8 位、字间隔 120 毫秒以内）的上限，用例时好时坏
 */
async function slowReader(page: Page, uid: string, gapMs = 80, splitAt?: number) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const t0 = Date.now() + 20;
    const keys = [...uid, 'Enter'];
    for (let i = 0; i < keys.length; i++) {
      const at = t0 + i * gapMs + (splitAt !== undefined && i >= splitAt ? 200 - gapMs : 0);
      const wait = at - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const k = keys[i]!;
      const key = k === 'Enter' ? { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' } : { key: k, text: k, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) };
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, timestamp: at / 1000 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: key.key, windowsVirtualKeyCode: key.windowsVirtualKeyCode, timestamp: (at + 5) / 1000 });
    }
  } finally {
    await cdp.detach();
  }
}

/** 刷卡用例的准备：三张空闲男宾牌各绑一个芯片号（E2EC2 开头，每次随机），A、B 各自登记进店（不同组），C 留空着；A 上挂一笔 ¥1 */
async function prepareCards(page: Page) {
  const free = (await boardTags(page))
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  // 从四分之三处挑：和「现金结账」挑的中间那张、写死牌号的前几张都不撞
  const at = Math.floor((free.length * 3) / 4);
  const [a, b, c] = free.slice(at, at + 3);
  const pool = await getJson<{ id: number; code: string; cardUid: string | null }[]>(page, '/api/frontdesk/tags');
  const idOf = (code: string) => pool.find((t) => t.code === code)!.id;
  const uid = () => `E2EC2${randomUUID().replace(/-/g, '').slice(0, 5).toUpperCase()}`;
  const cards: Record<string, string> = {};
  const visits: number[] = [];
  const cleanup = async () => {
    // 收尾：两次来访退掉明细再撤销（不结账、不碰钱箱），三张牌解绑
    for (const id of visits) {
      const res = await page.request.get(`/api/frontdesk/visits/${id}`);
      const left = res.ok() ? ((await res.json()) as { status: string; lines: { id: number; status: string }[] }) : null;
      if (left?.status !== 'open') continue;
      for (const l of left.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：前端线收银台刷卡收尾' } });
      await page.request.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：前端线收银台刷卡收尾' } });
    }
    for (const code of Object.keys(cards)) await page.request.put(`/api/frontdesk/tags/${idOf(code)}/card`, { data: { cardUid: null } });
  };
  const ready = async () => {
    for (const code of [a!, b!, c!]) {
      cards[code] = uid();
      const res = await page.request.put(`/api/frontdesk/tags/${idOf(code)}/card`, { data: { cardUid: cards[code] } });
      expect(res.ok(), await res.text()).toBe(true);
    }
    for (const code of [a!, b!]) {
      const r = await postJson<{ visits: { id: number }[] }>(page, '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male', guestLabel: 'E2E 前端线刷卡' }] });
      visits.push(r.visits[0]!.id);
    }
    await postJson(page, `/api/frontdesk/visits/${visits[0]}/charges`, { clientKey: randomUUID(), customLines: [{ name: 'E2E 刷卡开瓶费', amount: 100 }], expectedTotal: 100 });
  };
  return { a, b, c, cards, unbound: uid(), ready, cleanup };
}

test.describe('前端线 · 收银台（新版）· 刷卡', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、绑芯片号的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('滴牌 = 敲牌号：滴在店牌打开、再滴「本次已刷」、慢读卡器滴别组的牌加入本单、空牌不加、没绑的卡提示、收款时不读、没在结账时滴空牌是速查', async ({ page }) => {
    await login(page, 'linlan');
    const { a, b, c, cards, unbound, ready, cleanup } = await prepareCards(page);
    test.skip(!c, '空闲的男宾普通柜不够三张');
    try {
      await ready();
      // 固定未开班，避免前一个用例留下的班次让备用金框没出现。
      await page.route('**/api/shifts/current', (route) => route.fulfill({ json: { shift: null } }));
      await page.route('**/api/shifts/drawers', (route) => route.fulfill({ json: { mode: 'person', drawers: [], mine: null } }));
      const opened: unknown[] = [];
      await page.route('**/api/shifts', (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        opened.push(route.request().postDataJSON());
        return route.fulfill({ status: 409, json: { error: { message: '测试拦截开班' } } });
      });
      await openDesk(page);
      const search = page.getByTestId('cashier-search');

      // 光标不在框里，快的读卡器滴 A：打开 A，读卡器打的字不留在框里
      await swipeCard(page, cards[a!]!, 8);
      await expect(page.getByTestId('bill-tag')).toHaveText(a!);
      await expect(search).toHaveValue('');

      // 再滴 A：本单里已经有了，提示「本次已刷」，不再读
      await swipeCard(page, cards[a!]!, 8);
      await expect(page.getByText(`${a} 本次已刷`).first()).toBeVisible();
      await expect(page.getByTestId('bill-tag')).toHaveText(a!);

      // 慢的读卡器滴 B（别组的在店牌）：照敲牌号的规矩加入本单；回车没跑「在店的手牌里没有」
      await slowReader(page, cards[b!]!);
      await expect(page.getByTestId('ask-panel')).toContainText(`${b} 是别组的手牌`);
      await page.keyboard.press('Enter');
      await expect(page.getByText(`手牌 ${b} 加入这次结账`).first()).toBeVisible();
      await expect(page.getByTestId(`team-tag-${b}`)).toContainText('加入本单');
      await expect(page.getByTestId('bill-tag')).toHaveText(a!);
      await expect(search).toHaveValue('');
      await expect(page.getByText('在店的手牌里没有')).toHaveCount(0);

      // 空着的 C：不在店，不加进来；没绑手牌的卡：提示去手牌池绑定
      await swipeCard(page, cards[c!]!, 8);
      await expect(page.getByText(`手牌 ${c} 不在店`).first()).toBeVisible();
      await expect(page.getByTestId(`team-tag-${c}`)).toHaveCount(0);
      await swipeCard(page, unbound, 8);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      await expect(search).toHaveValue('');

      // 收款时滴卡：不读，卡号不进金额框，还在收款；还没开班的光标在备用金框里，卡号也不进去、读卡器的回车不开班（试营业前排查，2026-12-31）
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      const float = page.getByTestId('shift-opening-cash');
      await expect(float).toBeFocused();
      await float.blur();
      await swipeCard(page, cards[b!]!, 8);
      await expect(page.getByText('正在收款：刷卡没有读').first()).toBeVisible();
      await expect(search).toHaveValue('');
      await float.focus();
      await swipeCard(page, cards[b!]!, 8);
      await expect(page.getByText('还没开班，刷卡没有读').first()).toBeVisible();
      await expect(float).toHaveValue('');
      for (const splitAt of [4, 8, undefined]) {
        await slowReader(page, '9745735168', 8, splitAt);
        await expect(float).toHaveValue('');
      }
      // 读卡器的回车没开班；手输后回车恰好发一次，金额正确。
      await float.fill('300');
      await float.press('Enter');
      await expect.poll(() => opened).toEqual([{ openingCash: 30000 }]);
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await page.keyboard.press('Escape');

      // 放下这一组；慢的读卡器滴空着的 C：同敲了牌号回车，看这张牌的速查
      await page.getByTestId('team-drop').click();
      await expect(page.getByTestId('bill-tag')).toHaveCount(0);
      await slowReader(page, cards[c!]!);
      await expect(page.getByTestId('lookup-card')).toContainText(c!);
      await expect(page.getByTestId('lookup-card')).toContainText('空着，可以发');
      await expect(search).toHaveValue('');
    } finally {
      await cleanup();
    }
  });

  test('审稿补的：单项操作时卡号里的数字不选操作、左栏没勾上的牌再滴写清、人手慢敲 8 位金额照常、收款明细里扫券码照常进框', async ({ page }) => {
    await login(page, 'linlan');
    const { a, b, c, cards, ready, cleanup } = await prepareCards(page);
    test.skip(!c, '空闲的男宾普通柜不够三张');
    // 后面要现金收 ¥0.50，收款要在班次里（演示库里林岚没有开着的班）：没开班就临时开一个（200 是这里开的，409 是本来就开着），收尾只关自己开的
    let opened = false;
    try {
      const shiftRes = await page.request.post('/api/shifts', { data: { openingCash: 0 } });
      expect([200, 409], await shiftRes.text()).toContain(shiftRes.status());
      opened = shiftRes.status() === 200;
      await ready();
      await openDesk(page);
      const search = page.getByTestId('cashier-search');
      await swipeCard(page, cards[a!]!, 8);
      await expect(page.getByTestId('bill-tag')).toHaveText(a!);
      await swipeCard(page, cards[b!]!, 8);
      await expect(page.getByTestId('ask-panel')).toContainText(`${b} 是别组的手牌`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId(`team-tag-${b}`)).toContainText('加入本单');

      // 单项操作展开时：快读卡器卡号第 3 位是 1、慢读卡器卡号最后一位是 1（10 位十进制，不绑牌，这一步本来就不读）——都不选操作
      for (const [uid, delay] of [
        ['0017779412', 8],
        ['0007779411', 80],
      ] as const) {
        await page.getByText('E2E 刷卡开瓶费').first().click();
        await page.keyboard.press('ArrowRight');
        await expect(page.getByTestId('line-op')).toBeVisible();
        if (delay === 8) await swipeCard(page, uid, delay);
        else await slowReader(page, uid, delay);
        await expect(page.getByText('正在做单项操作').first()).toBeVisible();
        await page.waitForTimeout(400); // 数字键「等一下再选」是 0.2 秒：等过了也没选上
        await expect(page.locator('[data-testid^="line-op-"][aria-pressed="true"]')).toHaveCount(0);
        await expect(page.getByTestId('line-op-number')).toHaveCount(0);
        await expect(page.getByTestId('line-op-reason')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('line-op')).toHaveCount(0);
      }
      // 人手按 2 照旧选上「打折」
      await page.getByText('E2E 刷卡开瓶费').first().click();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('2');
      await expect(page.getByTestId('line-op-rate')).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('line-op')).toHaveCount(0);

      // F4 问金额：人手 150 毫秒一个字敲 8 位再回车，照常处理（比能减的还多：SY5 起再问一句要不要整单免掉），不当成刷卡
      await page.keyboard.press('F4');
      await expect(page.getByTestId('ask-panel')).toBeVisible();
      await page.keyboard.type('10000000', { delay: 150 });
      await expect(search).toHaveValue('10000000');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('ask-panel')).toContainText('要整单免掉吗');
      await expect(page.getByText('这一步不认刷卡')).toHaveCount(0);
      // 默认（直接回车）是「敲错了，不免」：什么都不记
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      await expect(page.getByTestId('bill-waive')).toHaveCount(0);

      // 左栏取消勾选 B 再滴 B：不再读，提示里写清左栏没勾上；账单还是 A（离滴 B 加入本单已过了 3 秒：deskCard 自己防同一张报两遍只看 3 秒）
      await page.getByTestId(`team-check-${b}`).click();
      await expect(page.getByTestId(`team-check-${b}`)).not.toBeChecked();
      await swipeCard(page, cards[b!]!, 8);
      await expect(page.getByText('左栏没勾上这张').first()).toBeVisible();
      await expect(page.getByTestId('bill-tag')).toHaveText(a!);
      await page.getByTestId(`team-check-${b}`).click();
      await expect(page.getByTestId(`team-check-${b}`)).toBeChecked();

      // SY5：券码在「权益」里扫（原来在 ⌥0 券抵扣的无记名券码框里）。先现金收 ¥0.50；收款中按「权益」先退回账单，登记的现金留着；
      // 扫码枪扫 12 位券码（带回车）照常进框、不当成刷卡，回车就核对；券码照真券的样子（没有 0、O、1、I）
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      // ⌥2 选人民币现金：通道开着、没开都是第 2 种（↓ 只在通道开着、默认扫码支付时才到人民币现金；没开时默认就是它，↓ 到会员卡）
      await page.keyboard.press('Alt+Digit2');
      await expect(pickedPay(page)).toContainText('人民币现金');
      await page.keyboard.type('0.5', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥0.50');
      // ⌥0 更多方式只剩公司承担、其他：团购券、券抵扣、优惠 / 免单不在收款时加
      await page.keyboard.press('Alt+Digit0');
      const more = page.getByTestId('checkout-area').getByTestId('ask-panel');
      await expect(more).toContainText('公司承担');
      await expect(more).toContainText('优惠、免单按 F4，团购券按 F11');
      await expect(more.getByRole('button', { name: /券抵扣|团购券|优惠/ })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(more).toHaveCount(0);
      await page.getByTestId('cmd-more').click();
      await page.getByTestId('cmd-all-benefit').click();
      await expect(page.getByTestId('pay-dock')).toHaveCount(0);
      await expect(page.getByText('登记的 现金 ¥0.50 留着').first()).toBeVisible();
      const perkAsk = page.getByTestId('ask-panel');
      await expect(perkAsk).toContainText('权益');
      await swipeCard(page, '234567892345', 8);
      await expect(page.getByText('没找到券 234567892345').first()).toBeVisible();
      await expect(page.getByText('这一步不认刷卡')).toHaveCount(0);
      // 回到收款：登记的 ¥0.50 带回来。退出收款（没结账）：现金只在收款区里，没有发结账，不入账；要选「放弃登记」才退（前台体验 01）
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-got')).toContainText('现金 ¥0.50');
      await dropHeldAndLeave(page, '现金 ¥0.50');
    } finally {
      // 收尾：两次来访退明细、撤销，三张牌解绑（prepareCards）；自己开的班按应有现金交掉
      await cleanup();
      if (opened) {
        const { shift } = await getJson<{ shift: { id: number; summary: { cash: { expected: number } } } | null }>(page, '/api/shifts/current');
        if (shift) {
          const closed = await closeShiftAtExpected(page.request, shift, 'E2E：前端线收银台刷卡用例临时开的班');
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
          // F 键那一排只在 768 宽以上排出来；窄屏常显「命令」按钮，点开是全部命令（CX59 G6）
          if (d.viewport.width < 768) {
            await expect(p.getByTestId('fkey-bar')).toBeHidden();
            await p.getByTestId('cmd-narrow').click();
            const all = p.getByTestId('cmd-more-list');
            for (const name of ['会员', '结账', '解锁', '历史账单']) await expect(all).toContainText(name);
            await p.getByTestId('cmd-narrow').click();
            await expect(all).toHaveCount(0);
          } else await expect(p.getByTestId('cmd-narrow')).toBeHidden();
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

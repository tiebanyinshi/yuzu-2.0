// 前端线 8.3.0 · 发卡台（新版，docs/FRONTLINE.md）：8.3.21 起新版换到原地址 /crm/frontdesk（/crm/new/frontdesk 跳过来）；
//   8.3.23 起旧版删了（店主 2026-12-03 QM9），/crm/frontdesk-old 跳回原地址。
//   ① 原地址能打开，四块（手牌区域、在店已登记、输入区与一排 F 键、接待单）都在；侧栏「新版」一栏不再列，
//      页头能跳去另外两页新版，没有「旧版」按钮、-old 跳回原地址；没有前台权限的账号进不去；
//   ② 只读的操作：敲人数页面自动分牌、Tab 换女宾、Esc 清空（没有发牌）；F3 快记就地问一句、Esc 退回；F5 有预约、F6 验券还没有接口，
//      提示「暂未开放」；F7 切手牌 / 区域视图；敲一张在店的牌号，右下就地打开客人卡；
//      连着敲两张纯数字的牌号、再敲人数都从头算；F4 会员那一问刷会员卡认得出人（试营业前排查，2026-12-31；后一条建一位会员、发一张卡）；
//   ③ 完整流程（会发牌，只在宽度 ≥ 1280 的项目里跑）：敲牌号进接待单 → F2 填称呼 → Enter 发牌 → 右边多出这一组 → F8 客人卡 → Delete 取消，手牌回到空闲；
//      一单 14 位点「发牌」只提交一次、14 张同一组（店主 2026-12-16 取消一次 12 张的限制），走完撤销；
//      要当场授权的牌超过 12 张时先提示分两单发、不开授权框（手牌板的回话改成合成的 VIP 柜，不授权、不发牌）；
//   ④ 刷卡（键盘式读卡器，需求方 2026-12-01）：自己绑三张卡、走完解绑；只在宽度 ≥ 1280 的项目里跑，不发牌；
//   ⑤ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）；
//   ⑥ 换到原地址前补的几条（店主 2026-12-02，docs/FRONTLINE_MERGE.md 第 3 节）：页头统计与角标、「手牌」视图的「全部」手牌板与筛选（只读）；
//      客人待处理的红标、清单、点「已处理」一起消（店主 2026-12-27）（值班经理 zhangjl 按纸质单补录 13、25 小时前进店的客人，只在宽度 ≥ 1280 的项目里跑，走完撤销）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。
// 只读的几条不发牌；完整流程自己发一张、自己取消（不产生费用、不碰钱箱），可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import { swipe } from './card-reader';
import { expectFits } from './fits';
import { holdBoard } from './hold-board';
import { loginToMain as login } from './portal';
import { ensureShift } from './shift';

const PASSWORD = 'yuzu2026';
// 8.3.21 起新版换到原地址（docs/FRONTLINE_MERGE.md），8.3.23 起旧版删了
const NEW_URL = '/crm/frontdesk';
const GUEST = 'E2E 前端线发牌';

/** 三台目标设备的四个尺寸（docs/DEVICES.md） */
const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 }, mobile: false },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 }, mobile: false },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 }, mobile: false },
  { name: '商米 V3', viewport: { width: 360, height: 800 }, mobile: true },
] as const;

interface BoardTag {
  code: string;
  zone: 'male' | 'female' | 'child';
  kind: 'normal' | 'vip';
  active: boolean;
  locked: boolean;
  serviceStatus: string;
  visit: { id: number; guestLabel: string; groupId: number | null } | null;
}

const boardOf = (page: Page) => getJson<{ tags: BoardTag[]; stats: { inStore: number; free: number; locked: number; groups: number; toRecover?: number } }>(page, '/api/frontdesk/board');

const digitsOf = (code: string) => code.replace(/[^0-9]/g, '');
/** 数字部分全库只此一张的牌：敲牌号时页面按数字找牌（「敲末几位也行」），数字和别的牌一样的会先问是哪一张 */
const uniqueByDigits = (tags: BoardTag[]) => tags.filter((t) => tags.filter((x) => digitsOf(x.code).endsWith(digitsOf(t.code))).length === 1);

/**
 * 挑一张空闲的男宾普通柜给完整流程用：从空牌的中间挑。
 * 别的用例有写死牌号的（A8060、A8066、A8067、A8071，都在最前面），也有挑第一张、挑最后一张的；从中间挑和它们都不撞。
 * 不按人数让页面自动分：页面分的是推荐区最前面那张，可能正好是别的用例要用的。
 */
function freeTag(tags: BoardTag[]) {
  const free = uniqueByDigits(tags)
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  return free[Math.floor(free.length / 2)] ?? null;
}

/** 打开新版发卡台，等手牌取回来（区域卡片是看板取回来以后才有的；按键也是页面挂好以后才接管） */
async function openDesk(page: Page) {
  await page.goto(NEW_URL);
  await expect(page.getByTestId('issue-desk')).toBeVisible();
  await expect(page.locator('[data-testid^="area-male-"]').first()).toBeVisible();
}

/** 接待单里现在有哪几张牌 */
const orderCodes = (page: Page) => page.locator('[data-testid^="order-tag-"]').evaluateAll((els) => els.map((e) => (e.getAttribute('data-testid') ?? '').slice('order-tag-'.length)));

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

test.describe('前端线 · 发卡台（新版）', () => {
  test('原地址能打开：手牌区域、在店已登记、输入区与一排 F 键、接待单四块都在；没有客人时接待单是空的、没有发牌按钮', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByRole('heading', { name: '发卡台', exact: true })).toBeVisible();
    for (const id of ['issue-areas', 'issue-groups', 'issue-bar', 'issue-order', 'count-male', 'count-female', 'issue-tools']) await expect(page.getByTestId(id), id).toBeVisible();
    await expect(page.getByTestId('issue-order')).toContainText('接待单是空的');
    await expect(page.getByTestId('issue-go')).toHaveCount(0);
    await expect(page.getByTestId('issue-hint')).toContainText('输入人数');
    // 一排 F 键照 demo 的键位（768 宽以上才排出来；这里的三个尺寸都有）
    const fkeys = page.getByTestId('issue-fkeys');
    // 前台体验 12（店主 2026-12-15）：F2 只填称呼（CRMZ3、CRMZ5，原「称呼 / 票种」）；没接上的 F5、F6 在按键旁直接写「未开放」
    for (const key of ['F2 称呼', 'F3 快记客诉', 'F4 会员', 'F5 有预约', 'F6 验券', 'F8 客人卡', 'F9 客人待处理']) await expect(fkeys).toContainText(key);
    await expect(fkeys).not.toContainText('票种');
    for (const key of ['F5', 'F6']) {
      await expect(page.getByTestId(`issue-fkey-${key}`)).toContainText('未开放');
      await expect(page.getByTestId(`issue-fkey-${key}`)).toHaveAttribute('data-off', 'true');
    }
    for (const key of ['F2', 'F3', 'F4', 'F7', 'F8', 'F9']) await expect(page.getByTestId(`issue-fkey-${key}`)).not.toContainText('未开放');
    await expectFits(page);
  });

  test('换到原地址：/crm/new/frontdesk 跳过来，侧栏「新版」一栏不再列；页头没有新版互跳；旧版删了，没有「旧版」按钮，-old 跳回原地址', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/crm/new/frontdesk');
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('issue-desk')).toBeVisible();
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-frontdesk')).toHaveCount(0);

    // 2026-12-04 收银需求 05：页头「新版 收银台 点单 ……」那一行去掉了，各页由侧栏原入口进
    await expect(page.getByTestId('frontline-links')).toHaveCount(0);

    // 8.3.23 起旧版删了（店主 2026-12-03 QM9）：页头没有「旧版」按钮，-old（书签、站内通知里还有）跳回原地址
    await expect(page.getByTestId('issue-old')).toHaveCount(0);
    await page.goto(`${NEW_URL}-old`);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('issue-desk')).toBeVisible();
  });

  test('没有前台权限的账号（物资经办）直接打开原地址、-old、/crm/new/frontdesk：都进不去，被带回去，侧栏也没有这个入口', async ({ page }) => {
    // 这个账号的首页不在门店导航里，直接用接口登录再开页面
    const res = await page.request.post('/api/auth/login', { data: { username: 'lixiao', password: PASSWORD } });
    expect(res.ok(), await res.text()).toBe(true);
    const me = (await res.json()) as { permissions: string[] };
    test.skip(me.permissions.includes('frontdesk.read'), '演示账号 lixiao 的权限和预期的不一样（应该没有前台权限）');

    for (const path of [NEW_URL, `${NEW_URL}-old`, '/crm/new/frontdesk']) {
      await page.goto(path);
      await expect(page, path).not.toHaveURL(/\/crm\/(new\/)?frontdesk(-old)?(\?|$)/);
    }
    await expect(page.getByTestId('issue-desk')).toHaveCount(0);
    await expect(page.getByTestId('frontline-nav-frontdesk')).toHaveCount(0);
  });

  test('同一格连着敲两张带字母的牌号：进了一张以后格子写着人数，再敲字母当下一张牌号，开头字母不丢（#820）；Esc 清空，没有发牌', async ({ page }) => {
    await login(page, 'linlan');
    // 从空牌的 3/8 处挑两张（别的用例挑最前面、1/4、中间附近、2/3），只进接待单、不发牌
    const free = uniqueByDigits((await boardOf(page)).tags)
      .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit && /^[A-Za-z]/.test(t.code))
      .map((t) => t.code)
      .sort();
    const at = Math.floor((free.length * 3) / 8);
    const [first, second] = [free[at], free[at + 1]];
    test.skip(!first || !second, '库里没有两张空闲、带字母的男宾普通柜');
    await openDesk(page);

    await page.keyboard.type(first!, { delay: 40 });
    await expect(page.getByTestId('issue-hint')).toContainText(`回车找这张手牌：${first}`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`order-tag-${first}`)).toBeVisible();
    await expect(page.getByTestId('count-male')).toContainText('1');

    // 不换格接着敲：原来字母被丢、数字接在「1」后面
    await page.keyboard.type(second!, { delay: 40 });
    await expect(page.getByTestId('issue-hint')).toContainText(`回车找这张手牌：${second}`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`order-tag-${second}`)).toBeVisible();
    expect((await orderCodes(page)).sort()).toEqual([first!, second!].sort());
    await expect(page.getByTestId('count-male')).toContainText('2');

    await page.keyboard.press('Escape');
    await expect(page.getByText('已清空这一单，没有发牌')).toBeVisible();
    await expect(page.getByTestId('issue-order')).toContainText('接待单是空的');
  });

  test('同一格连着敲两张纯数字的牌号（VIP 柜）、再敲人数：每次都从头算，不接在页面写的人数后面；Esc 清空，没有发牌', async ({ page }) => {
    await login(page, 'linlan');
    // 从空着的 VIP 柜 3/8 处挑两张，只进接待单、不发牌
    const free = uniqueByDigits((await boardOf(page)).tags)
      .filter((t) => t.zone === 'male' && t.kind === 'vip' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit && /^\d{3,6}$/.test(t.code))
      .map((t) => t.code)
      .sort();
    const at = Math.floor((free.length * 3) / 8);
    const [first, second] = [free[at], free[at + 1]];
    test.skip(!first || !second, '库里没有两张空闲、纯数字的男宾 VIP 柜');
    await openDesk(page);

    for (const [n, code] of [first!, second!].entries()) {
      await page.keyboard.type(code, { delay: 160 });
      // 第二张原来接在「1」后面：8001 进单后敲 8002 成了「没有牌号 18002」（试营业前排查 issue-1）
      await expect(page.getByTestId('issue-hint')).toContainText(`回车找这张手牌：${code}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId(`order-tag-${code}`)).toBeVisible();
      await expect(page.getByTestId('count-male')).toContainText(String(n + 1));
    }
    // 接着敲人数：3 位（两张敲的加页面补的一张），不是 23 位
    await page.keyboard.press('3');
    await expect(page.getByTestId('issue-go')).toContainText('发牌 3 张');
    expect(await orderCodes(page)).toEqual(expect.arrayContaining([first!, second!]));

    await page.keyboard.press('Escape');
    await expect(page.getByText('已清空这一单，没有发牌')).toBeVisible();
    await expect(page.getByTestId('issue-order')).toContainText('接待单是空的');
  });

  test('F4 会员那一问刷会员卡：读卡器打的卡号进这一问、认出会员记在这张牌上，不当成手牌读掉', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '要建会员、发实体卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await ensureShift(page);
    const run = Date.now().toString(36).toUpperCase().slice(-6);
    const made = await page.request.post('/api/members', { data: { name: `E2E 发牌刷卡 ${run}`, phone: `198${String(Date.now()).slice(-8)}` } });
    expect(made.ok(), await made.text()).toBe(true);
    const member = (await made.json()) as { id: number };
    const cardNo = `F${run}01`;
    await page.goto(`/crm?m=${member.id}`);
    await page.getByTestId('member-cards').getByTestId('member-card-issue-open').click();
    await page.getByTestId('member-card-no').fill(cardNo);
    await page.getByTestId('member-card-issue-submit').click();
    await expect(page.getByTestId('member-cards').getByTestId(`member-card-${cardNo}`)).toHaveAttribute('data-status', 'active');

    await openDesk(page);
    await page.keyboard.press('1');
    await expect(page.locator('[data-testid^="order-tag-"]')).toHaveCount(1);
    await page.keyboard.press('F4');
    const ask = page.getByTestId('ask-panel');
    await expect(ask).toContainText('请客人刷会员卡或扫小程序会员码');
    // 原来键盘式读卡器在这一问里一律写「刷卡没有读」，会员发牌记不上（试营业前排查 issue-5）
    await swipe(page, cardNo, 8);
    await expect(ask).toHaveCount(0);
    await expect(page.getByTestId('issue-order')).toContainText(`E2E 发牌刷卡 ${run}`);
    await page.keyboard.press('Escape');
    await expect(page.getByText('已清空这一单，没有发牌')).toBeVisible();
  });

  test('不用先点鼠标，直接敲人数：页面自动分牌；Tab 到女宾再敲；Esc 清空这一单，没有发牌', async ({ page }) => {
    await login(page, 'linlan');
    const before = (await boardOf(page)).stats.inStore;
    await openDesk(page);

    await page.keyboard.press('2');
    await expect(page.getByTestId('count-male')).toContainText('2');
    await expect(page.locator('[data-testid^="order-tag-"]')).toHaveCount(2);
    await expect(page.getByTestId('order-male')).toBeVisible();
    await expect(page.getByTestId('issue-go')).toContainText('发牌 2 张');
    await expect(page.getByTestId('issue-hint')).toContainText('Enter 发牌');

    await page.keyboard.press('Tab');
    await expect(page.getByTestId('count-female')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('1');
    await expect(page.locator('[data-testid^="order-tag-"]')).toHaveCount(3);
    await expect(page.getByTestId('order-female')).toBeVisible();
    await expect(page.getByTestId('issue-go')).toContainText('发牌 3 张');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(page.getByText('已清空这一单，没有发牌')).toBeVisible();
    await expect(page.getByTestId('issue-go')).toHaveCount(0);
    await expect(page.getByTestId('issue-order')).toContainText('接待单是空的');
    // 库里在店的人数没变
    expect((await boardOf(page)).stats.inStore).toBe(before);
  });

  test('F 键：F3 快记就地问一句、Esc 退回；F5 有预约、F6 验券提示「暂未开放」；F7 切到手牌视图再切回区域', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);

    // F3 快记：先问哪张手牌（不弹窗）；Esc 收起
    await page.keyboard.press('F3');
    const ask = page.getByTestId('ask-panel');
    await expect(ask).toContainText('快记');
    await expect(ask).toContainText('哪张手牌');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(page.getByTestId('count-male')).toBeVisible();

    // 还没有接口的两个键：提示一句，带上现在去哪办（前台体验 12）；验券不都引到收银台 F11——F11 只录团购券
    await page.keyboard.press('F5');
    await expect(page.getByText('「有预约」暂未开放')).toBeVisible();
    await expect(page.getByText('团队预订在上面「团队」页签登记到店')).toBeVisible();
    await page.keyboard.press('F6');
    await expect(page.getByText('「验券」暂未开放')).toBeVisible();
    await expect(page.getByText('美团、抖音团购券在收银台结账时按 F11 录；门店券、次卡、签赠券在收银台敲「/权益」；别的券先问值班经理，不要都当团购券录')).toBeVisible();
    await expect(ask).toHaveCount(0);

    // F7：区域 ↔ 手牌
    await expect(page.getByTestId('view-areas')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('F7');
    await expect(page.getByTestId('view-tags')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('tag-grid')).toBeVisible();
    await page.keyboard.press('F7');
    await expect(page.getByTestId('view-areas')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('tag-grid')).toHaveCount(0);
  });

  test('没有手牌时按 Enter 提示先输人数；敲一张在店的牌号回车，右下就地打开它的客人卡，Esc 关掉', async ({ page }) => {
    await login(page, 'linlan');
    const tags = (await boardOf(page)).tags;
    const tag = uniqueByDigits(tags).find((t) => t.visit);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await openDesk(page);

    await page.keyboard.press('Enter');
    await expect(page.getByText('这一单还没有手牌')).toBeVisible();

    await page.keyboard.type(tag!.code, { delay: 40 });
    // 带字母的牌号整张都认（开头的字母不丢）
    await expect(page.getByTestId('issue-hint')).toContainText(`回车找这张手牌：${tag!.code}`);
    await page.keyboard.press('Enter');
    const card = page.getByTestId('guest-card');
    await expect(card).toContainText(tag!.code);
    await expect(page.getByTestId('card-acts')).toBeVisible();
    // 右边定位到它那一组（同行的牌不一定是主牌，只核对这一栏里有这张牌号）
    await expect(page.getByTestId('issue-groups')).toContainText(tag!.code);
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="order-tag-"]')).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId('issue-order')).toContainText('接待单是空的');
  });
});

test.describe('前端线 · 发卡台（新版）· 换到原地址前补的（只读）', () => {
  test('页头一行统计写着在店、空闲、同行（有锁着的写锁定），和接口的数一样；「手牌待处理」角标只数要找回的，挂失、未交回', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);
    const stats = page.getByTestId('desk-stats');
    await expect(stats).toContainText('在店');
    await expect(stats).toContainText('空闲');
    await expect(stats).toContainText('同行');
    // 别的用例同时在发牌、撤牌：每次现取接口的数来比
    await expect
      .poll(
        async () => {
          const b = await boardOf(page);
          const text = (await stats.textContent()) ?? '';
          const badge = page.getByTestId('tag-pending-count');
          const lost = b.stats.toRecover ?? 0;
          const badgeOk = lost === 0 ? (await badge.count()) === 0 : (await badge.textContent()) === String(lost > 99 ? '99+' : lost);
          return text.includes(`在店 ${b.stats.inStore}`) && text.includes(`空闲 ${b.stats.free}`) && (b.stats.locked === 0 || text.includes(`锁定 ${b.stats.locked}`)) && badgeOk;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    // 店主 2026-12-27：三个入口并成两个，「客人待处理」（同 F9）与「手牌待处理」（锁牌也从这里登记）
    for (const id of ['tool-todos', 'tool-exceptions', 'tool-find', 'tool-checks']) await expect(page.getByTestId(id), id).toBeVisible();
    for (const id of ['tool-risks', 'tool-lock']) await expect(page.getByTestId(id), id).toHaveCount(0);
    await page.getByTestId('tool-todos').click();
    const guests = page.getByTestId('todo-panel');
    await expect(guests).toBeVisible();
    await guests.getByRole('radio', { name: '已处理' }).click();
    await expect(page.getByTestId('guest-handled')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByTestId('tool-exceptions').click();
    const tagsDialog = page.getByRole('dialog').filter({ hasText: '手牌待处理' });
    await expect(tagsDialog).toContainText('要找回的');
    await tagsDialog.getByRole('radio', { name: '已处理' }).click();
    await expect(tagsDialog.getByTestId('tag-handled')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  });

  test('「手牌」视图的「全部」：整页手牌板，按分区、状态筛；点锁定的只写原因、不弹解锁框；点空闲的进这一单（Esc 清空，不发牌）；点在店的打开客人卡', async ({ page }) => {
    await login(page, 'linlan');
    const tags = (await boardOf(page)).tags;
    await openDesk(page);
    await page.keyboard.press('F7');
    await page.getByTestId('area-tab-all').click();
    await expect(page.getByTestId('area-tab-all')).toHaveAttribute('aria-pressed', 'true');
    const board = page.getByTestId('issue-board');
    await expect(board).toBeVisible();
    await expect(page.getByTestId('tag-grid')).toHaveCount(0);
    await expect(board.locator('[data-testid^="tag-group-male-"]').first()).toBeVisible();

    // 锁着的牌：小标签带锁定状态；点了只写原因（点锁定牌直接解锁 店主定了不补）
    const locked = tags.find((t) => t.locked);
    if (locked) {
      const chip = board.getByTestId(`tag-${locked.code}`);
      await expect(chip).toHaveAttribute('data-state', 'locked');
      await chip.click();
      await expect(page.getByText(`${locked.code} 现在不能发`).first()).toBeVisible();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.locator('[data-testid^="order-tag-"]')).toHaveCount(0);
    }

    // 状态筛选：锁定 / 暂停维修 → 没有空闲的；在店 → 只有在店的
    await board.getByRole('radio', { name: '锁定 / 暂停维修', exact: true }).click();
    await expect(board.locator('[data-state="free"]')).toHaveCount(0);
    await board.getByRole('radio', { name: '在店', exact: true }).click();
    await expect(board.locator('[data-state="free"]')).toHaveCount(0);
    await expect(board.locator('[data-state="locked"]')).toHaveCount(0);
    await board.getByRole('radio', { name: '全部', exact: true }).click();
    // 分区筛选：只看女宾 → 没有男宾的组
    await board.getByRole('radio', { name: /^女宾/ }).click();
    await expect(board.locator('[data-testid^="tag-group-male-"]')).toHaveCount(0);
    await expect(board.locator('[data-testid^="tag-group-female-"]').first()).toBeVisible();
    await board.getByRole('radio', { name: '全部分区', exact: true }).click();
    await expect(board.locator('[data-testid^="tag-group-male-"]').first()).toBeVisible();

    // 点一张空闲的：进这一单（等于敲了牌号），板上它描了黄边；Esc 清空，没有发牌
    const free = freeTag(tags);
    expect(free, '有空闲的男宾普通柜').not.toBeNull();
    await board.getByTestId(`tag-${free}`).click();
    await expect(page.getByTestId(`order-tag-${free}`)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('已清空这一单，没有发牌')).toBeVisible();
    await expect(page.locator('[data-testid^="order-tag-"]')).toHaveCount(0);

    // 点一张在店的卡片：右下打开它的客人卡（板上这一张描绿边）
    const inStore = tags.find((t) => t.visit && t.zone !== 'child');
    if (inStore) {
      await board.getByTestId(`tag-${inStore.code}`).click();
      await expect(page.getByTestId('guest-card')).toContainText(inStore.code);
      await expect(board.getByTestId(`tag-${inStore.code}`)).toHaveAttribute('aria-pressed', 'true');
      // 改票种、押金、转项、结账不在发卡台的客人卡上（在收银台做），卡上写着去哪做
      const acts = page.getByTestId('card-acts');
      for (const name of ['改票种', '押金', '转项', '结账']) await expect(acts.getByRole('button', { name: new RegExp(name) })).toHaveCount(0);
      await expect(page.getByTestId('card-cashier-hint')).toContainText('收银台');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('guest-card')).toHaveCount(0);
    }
    // F7 还是在区域 / 手牌之间切
    await page.keyboard.press('F7');
    await expect(page.getByTestId('view-areas')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('issue-board')).toHaveCount(0);
  });
});

test.describe('前端线 · 发卡台（新版）· 带着地址参数过来', () => {
  test('v：打开这位客人的客人卡，用完的参数去掉；结账类的 resume 带着参数转去收银台（原地址）', async ({ page }) => {
    await login(page, 'linlan');
    const tag = (await boardOf(page)).tags.find((t) => t.visit);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const id = tag!.visit!.id;

    // 站内通知、收银台「换牌在发卡台」带的就是这样的地址
    await page.goto(`${NEW_URL}?v=${id}`);
    await expect(page.getByTestId('guest-card')).toContainText(tag!.code);
    await expect(page).not.toHaveURL(/[?&]v=/);
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // 结账、挂账、押金、锁牌、单项打折、转项在收银台处理
    await page.goto(`${NEW_URL}?v=${id}&resume=tag_deposit`);
    await expect(page).toHaveURL(new RegExp(`/crm/cashier\\?v=${id}\\b`));
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
    // 明细转手牌也在收银台做（新版发卡台没有转项）：带着原参数转过去
    await page.goto(`${NEW_URL}?v=${id}&resume=line_move`);
    await expect(page).toHaveURL(new RegExp(`/crm/cashier\\?v=${id}\\b`));
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
  });

  test('客人卡上按 7 带到收银台：只带 v，不带 resume（到了不会自动进收款；F9 是客人待处理，不是买单）', async ({ page }) => {
    await login(page, 'linlan');
    const tag = (await boardOf(page)).tags.find((t) => t.visit);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await page.goto(`${NEW_URL}?v=${tag!.visit!.id}`);
    await expect(page.getByTestId('guest-card')).toContainText(tag!.code);
    await page.keyboard.press('7');
    await expect(page).toHaveURL(new RegExp(`/crm/cashier\\?v=${tag!.visit!.id}\\b`));
    expect(new URL(page.url()).searchParams.has('resume')).toBe(false);
  });
});

test.describe('前端线 · 发卡台（新版）· 发牌', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('敲牌号进接待单 → F2 填称呼 → Enter 发牌 → 右边多出这一组，全程没有弹窗 → F8 客人卡 → Delete 取消，手牌回到空闲', async ({ page }) => {
    await login(page, 'xiaozhou');
    const tag = freeTag((await boardOf(page)).tags);
    expect(tag, '有空闲的男宾普通柜').not.toBeNull();
    const code = tag!;
    const visitOf = async () => (await boardOf(page)).tags.find((t) => t.code === code)!.visit;
    try {
      await openDesk(page);

      // 敲完整牌号回车：这张牌进接待单（手里拿的是哪张就发哪张）
      await page.keyboard.type(code, { delay: 40 });
      // 等整张牌号都出来再回车（人看到才按）：只等前几个字就回车，快的机器上就跟读卡器一个样子
      await expect(page.getByTestId('issue-hint')).toContainText(`回车找这张手牌：${code}`);
      await page.keyboard.press('Enter');
      const orderTag = page.getByTestId(`order-tag-${code}`);
      await expect(orderTag).toBeVisible();
      expect(await orderCodes(page)).toEqual([code]);
      await expect(page.getByTestId('issue-go')).toContainText('发牌 1 张');

      // F2 称呼（前台体验 12，CRMZ3、CRMZ5；原来先问「改哪一样」、能选票种）：直接就地敲称呼回车，接待单的牌上看得到；不问票种
      await page.keyboard.press('F2');
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText(`手牌 ${code}：敲称呼回车`);
      await expect(ask).not.toContainText('票种');
      const askInput = page.getByRole('textbox', { name: '称呼', exact: true });
      await askInput.fill(GUEST);
      await askInput.press('Enter');
      await expect(ask).toHaveCount(0);
      await expect(orderTag).toContainText(GUEST);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      // Enter 发牌：提示已发，右边最上面多出这一组
      await page.keyboard.press('Enter');
      await expect(page.getByText(`已发 1 张：${code}`)).toBeVisible({ timeout: 30_000 });
      const group = page.getByTestId(`group-${code}`);
      await expect(group).toBeVisible();
      await expect(page.getByTestId('issue-go')).toHaveCount(0);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      const visit = await visitOf();
      expect(visit, '库里这张牌在店').not.toBeNull();
      expect(visit!.guestLabel).toBe(GUEST);

      // 选中这一组：可以加人、取消；F8 就地打开客人卡（一张牌的组不用再问）
      await group.click();
      await expect(group).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('group-join')).toBeVisible();
      await expect(page.getByTestId('group-cancel')).toBeVisible();
      await page.keyboard.press('F8');
      const card = page.getByTestId('guest-card');
      await expect(card).toContainText(code);
      await expect(card).toContainText(GUEST);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(card).toHaveCount(0);

      // Delete 取消这一组：就地问一句确认（核对问的是这张牌再按 1），手牌回到空闲
      await page.keyboard.press('Delete');
      await expect(ask).toContainText('取消发牌');
      await expect(ask).toContainText(`取消手牌 ${code}`);
      await page.keyboard.press('1');
      await expect(page.getByText(`已取消 ${code}`)).toBeVisible({ timeout: 30_000 });
      await expect(group).toHaveCount(0);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      expect(await visitOf()).toBeNull();
    } finally {
      // 收尾：中途失败、牌还在店的，用接口撤销（这张牌没有消费）
      const res = await page.request.get('/api/frontdesk/board');
      const left = res.ok() ? ((await res.json()) as { tags: BoardTag[] }).tags.find((t) => t.code === code)?.visit : null;
      if (left && left.guestLabel === GUEST) await page.request.post(`/api/frontdesk/visits/${left.id}/cancel`, { data: { reason: 'E2E：前端线发卡台收尾' } });
    }
  });

  // 冷打开时选中的一直是从上往下第 3 组：F3 空着回车、F8、+ 加人、Delete 取消都落在它身上，发过一单才回到第 1 组（试营业前排查，2026-12-31）
  test('刚打开（还没发过牌）：右边选中的是最新发的那一组，F3 空着回车、F8 都是它', async ({ page }) => {
    await login(page, 'linlan');
    const visits: number[] = [];
    let last = '';
    try {
      for (let i = 0; i < 3; i++) {
        last = freeTag((await boardOf(page)).tags)!;
        const res = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests: [{ tagCode: last, zone: 'male' }] } });
        expect(res.status(), await res.text()).toBe(201);
        visits.push(((await res.json()) as { visits: { id: number }[] }).visits[0]!.id);
      }
      await openDesk(page);
      const rows = page.getByTestId('issue-groups').locator('button[aria-pressed]');
      await expect(rows.first()).toHaveAttribute('data-testid', `group-${last}`);
      await expect(rows.first()).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('issue-groups').locator('button[aria-pressed="true"]')).toHaveCount(1);
      await page.keyboard.press('F3');
      await expect(page.getByTestId('ask-panel')).toContainText(`空着回车 = ${last}`);
      await page.keyboard.press('Escape');
      await page.keyboard.press('F8');
      await expect(page.getByTestId('guest-card')).toContainText(last);
    } finally {
      for (const id of visits) await page.request.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：前端线发卡台收尾' } });
    }
  });

  // 店主 2026-12-16「发卡台一次只能发 12 张手牌的限制要取消」（docs/PENDING_DECISIONS.md FQ1；前端线 FD-5 的验收例子：男宾 14 位一次发出，右边是一组 14 人）
  test('一单 14 位：点「发牌」只提交一次（原来超过 12 位分两次），14 张同一组；走完撤销', async ({ page }) => {
    await login(page, 'xiaozhou');
    const free = uniqueByDigits((await boardOf(page)).tags)
      .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
      .map((t) => t.code)
      .sort();
    // 从中间往后第 2 张起挑 14 张：不撞上面那条挑的中间那张、刷卡那条的前四分之一、超时那条从后往前挑的；不让页面按人数自动分（会分到推荐区最前面）
    const start = Math.floor(free.length / 2) + 2;
    const codes = free.slice(start, start + 14);
    expect(codes, '空闲的男宾普通柜够 14 张').toHaveLength(14);
    const posts: number[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/api/frontdesk/checkins')) posts.push((r.postDataJSON() as { guests: unknown[] }).guests.length);
    });
    const ids: number[] = [];
    try {
      await openDesk(page);
      // 在「手牌」视图的「全部」板上点 14 张空牌进这一单（点一张等于敲了牌号）
      await page.keyboard.press('F7');
      await page.getByTestId('area-tab-all').click();
      const board = page.getByTestId('issue-board');
      await expect(board).toBeVisible();
      for (const code of codes) {
        await board.getByTestId(`tag-${code}`).click();
        await expect(page.getByTestId(`order-tag-${code}`)).toBeVisible();
      }
      expect(await orderCodes(page)).toHaveLength(14);
      await expect(page.getByTestId('issue-go')).toContainText('发牌 14 张');

      const sent = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/frontdesk/checkins'));
      await page.getByTestId('issue-go').click();
      const res = await sent;
      expect(res.status()).toBe(201);
      ids.push(...((await res.json()) as { visits: { id: number }[] }).visits.map((v) => v.id));
      await expect(page.getByText(/已发 14 张：/)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('issue-go')).toHaveCount(0);
      expect(posts, '一次提交 14 位').toEqual([14]);
      // 右边是一组：主牌是号最小的那张（页面按数字比，同 issueDeskModel 的 byCode）；库里 14 张同一个同行组
      const lead = [...codes].sort(new Intl.Collator('en', { numeric: true }).compare)[0]!;
      await expect(page.getByTestId(`group-${lead}`)).toBeVisible();
      const after = await getJson<{ tags: { code: string; visit: { groupId: number | null } | null }[] }>(page, '/api/frontdesk/board');
      const groupIds = new Set(after.tags.filter((t) => codes.includes(t.code)).map((t) => t.visit?.groupId ?? null));
      expect(groupIds.size).toBe(1);
      expect([...groupIds][0]).not.toBeNull();
    } finally {
      // 收尾：撤销这一单发出去的（没有消费）
      for (const id of ids) await page.request.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：一单 14 位收尾' } });
    }
  });

  // 试营业前排查，2026-12-31：门店系统其实已经发了、只是回话慢，看板先把这两张刷成在用，接待单就自动换成下两张；回话一到说「还有 2 张没发出去，再按 Enter」，照做会多发 2 张
  test('发牌回话慢、看板先刷成在用：认的还是发的那两张，不说没发出去；走完撤销', async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, 'xiaozhou');
    const ids: number[] = [];
    let sent = 0;
    await page.route(
      (u) => u.pathname === '/api/frontdesk/checkins',
      async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        sent += 1;
        const res = await route.fetch();
        ids.push(...((await res.json()) as { visits: { id: number }[] }).visits.map((v) => v.id));
        // 回话压着，等看板自己刷过一次（这两张变成在用）再放
        const board = await page.waitForResponse((r) => new URL(r.url()).pathname === '/api/frontdesk/board', { timeout: 60_000 });
        await board.finished();
        await route.fulfill({ response: res });
      },
    );
    try {
      await openDesk(page);
      await page.keyboard.press('2');
      await expect(page.getByTestId('issue-go')).toContainText('发牌 2 张');
      const codes = await orderCodes(page);
      await page.keyboard.press('Enter');
      await expect(page.getByText(`已发 2 张：${codes.join('、')}`)).toBeVisible({ timeout: 70_000 });
      await expect(page.getByText(/没发出去/)).toHaveCount(0);
      await expect(page.getByTestId('issue-go')).toHaveCount(0);
      expect([sent, ids.length]).toEqual([1, 2]);
    } finally {
      for (const id of ids) await page.request.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：发牌回话慢收尾' } });
    }
  });

  // 1 月 1 日内测复盘，2027-01-01：发完牌、看板还没取回来的那一小段，F8 打开上一位客人的卡、+ 把下一位并进上一位那一组、Delete 问的是取消上一位
  test('发完牌看板还没刷新就按 F8、Delete、+：认的都是刚发的那一位，加人并进的也是他那一组；走完撤销', async ({ page }) => {
    await login(page, 'xiaozhou');
    const board = await boardOf(page);
    const first = freeTag(board.tags)!;
    const prev = freeTag(board.tags.filter((t) => t.code !== first))!;
    const ids: number[] = [];
    page.on('response', async (r) => {
      if (r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/frontdesk/checkins' && r.ok()) ids.push(...((await r.json()) as { visits: { id: number }[] }).visits.map((v) => v.id));
    });
    const before = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests: [{ tagCode: prev, zone: 'male' }] } });
    expect(before.ok(), await before.text()).toBe(true);
    const prevId = ((await before.json()) as { visits: { id: number }[] }).visits[0]!.id;
    let release = async () => {};
    /** 敲整张牌号进接待单，回车发牌 */
    const issue = async (code: string, hold: boolean) => {
      await page.keyboard.type(code, { delay: 40 });
      await expect(page.getByTestId('issue-hint')).toContainText(`回车找这张手牌：${code}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId(`order-tag-${code}`)).toBeVisible();
      if (hold) release = await holdBoard(page, '/api/frontdesk/board');
      await page.keyboard.press('Enter');
      await expect(page.getByText(`已发 1 张：${code}`)).toBeVisible({ timeout: 30_000 });
    };
    try {
      await openDesk(page);
      await expect(page.getByTestId(`group-${prev}`)).toHaveAttribute('aria-pressed', 'true');
      await issue(first, true);
      await expect(page.getByTestId(`group-${first}`)).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('F8');
      await expect(page.getByTestId('guest-card')).toContainText(first);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('guest-card')).toHaveCount(0);
      await page.keyboard.press('Delete');
      await expect(page.getByTestId('ask-panel')).toContainText(`取消手牌 ${first}？`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      await page.keyboard.press('+');
      await expect(page.getByTestId('issue-hint')).toContainText(`给主牌 ${first} 这一组加人`);
      await release();

      const second = freeTag((await boardOf(page)).tags)!;
      await issue(second, false);
      const now = (await boardOf(page)).tags;
      const groupOf = (code: string) => now.find((t) => t.code === code)!.visit!.groupId;
      expect(groupOf(first)).not.toBeNull();
      expect([groupOf(second), groupOf(prev)]).toEqual([groupOf(first), null]);
    } finally {
      await release();
      for (const id of [...ids, prevId]) await page.request.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：看板没刷新时按键收尾' } });
    }
  });

  // FQ3（docs/PENDING_DECISIONS.md）：当场授权一次最多 12 张。只有 VIP 柜一种就超过时，原来先开授权框、经理输完密码才被接口拒，看不到「分两单发」（#976）。
  // 不改库里的规则：手牌板的回话里把挑好的 13 张空牌改成 VIP 柜，全程不授权、不发牌
  test('要授权的牌超过 12 张：选「店长授权」当场提示分两单发，不开授权框；12 张照常开', async ({ page }) => {
    await login(page, 'xiaozhou');
    const free = uniqueByDigits((await boardOf(page)).tags)
      .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
      .map((t) => t.code)
      .sort();
    // 和上面「一单 14 位」挑的是同一片（那条已经撤销）；这条不发牌，只在接待单里占着、走完清空
    const start = Math.floor(free.length / 2) + 2;
    const codes = free.slice(start, start + 13);
    expect(codes, '空闲的男宾普通柜够 13 张').toHaveLength(13);
    const posts: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/api\/(frontdesk\/checkins|auth\/authorize)$/.test(new URL(r.url()).pathname)) posts.push(r.url());
    });
    await page.route(
      (u) => u.pathname === '/api/frontdesk/board',
      async (route) => {
        const res = await route.fetch();
        const b = (await res.json()) as { tags: { code: string; kind: string; vipLevel: number | null }[]; rules: Record<string, unknown> };
        await route.fulfill({
          response: res,
          json: { ...b, rules: { ...b.rules, vipMemberOnly: true, vipOverrideEnabled: true }, tags: b.tags.map((t) => (codes.includes(t.code) ? { ...t, kind: 'vip', vipLevel: 1 } : t)) },
        });
      },
    );
    try {
      await openDesk(page);
      await page.keyboard.press('F7');
      await page.getByTestId('area-tab-all').click();
      const board = page.getByTestId('issue-board');
      const pick = async (code: string) => {
        await board.getByTestId(`tag-${code}`).click();
        await expect(page.getByTestId(`order-tag-${code}`)).toContainText('要授权');
      };
      const askAuth = async () => {
        await page.getByTestId('issue-go').click();
        await expect(page.getByTestId('ask-panel')).toContainText('是 VIP 柜，客人不是会员');
        await page
          .getByTestId('ask-panel')
          .getByRole('button', { name: /店长授权/ })
          .click();
      };
      // 12 张：照常开授权框；不授权，取消
      for (const code of codes.slice(0, 12)) await pick(code);
      await askAuth();
      const auth = page.getByRole('dialog', { name: /当场授权/ });
      await expect(auth).toBeVisible();
      await auth.getByRole('button', { name: '取消' }).click();
      await expect(auth).toHaveCount(0);
      // 13 张：不开授权框，直接说分两单；这一单还在
      await pick(codes[12]!);
      await askAuth();
      await expect(page.getByText('这一单有 13 张要授权，分两单发').first()).toBeVisible();
      await expect(auth).toHaveCount(0);
      expect(await orderCodes(page)).toHaveLength(13);
      expect(posts, '没有授权、没有发牌').toEqual([]);
      // 清空这一单，占着的牌还回去
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('issue-go')).toHaveCount(0);
    } finally {
      // 离开这一页：中途失败时接待单还开着，占着的 13 张跟着放开，不挡后面的用例
      await page.goto('about:blank');
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  // 店主 2026-12-17：1 米以下儿童免票、不发手牌，只登记人数、分男童女童（docs/KIDS_REGISTRATION.md，docs/PENDING_DECISIONS.md ET 各行）
  test('1 米以下儿童：平时一个小按钮，点开填男童、女童 → 接待单写清记在哪张牌、只发大人的牌 → 右边标「童」→ 客人卡改人数要选原因；走完撤销', async ({ page }) => {
    await login(page, 'xiaozhou');
    const tags = uniqueByDigits((await boardOf(page)).tags).filter((t) => t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit);
    // 男宾从中间往前第 3 张挑（不撞上面几条挑的中间、中间往后、前四分之一与从后往前），女宾挑中间那张
    const males = tags
      .filter((t) => t.zone === 'male')
      .map((t) => t.code)
      .sort();
    const females = tags
      .filter((t) => t.zone === 'female')
      .map((t) => t.code)
      .sort();
    const dad = males[Math.floor(males.length / 2) - 3];
    const mom = females[Math.floor(females.length / 2)];
    expect(dad && mom, '有空闲的男宾、女宾普通柜').toBeTruthy();
    const ids: number[] = [];
    try {
      await openDesk(page);
      // 平时只有一个小按钮，没有人数框
      const toggle = page.getByTestId('kids-toggle');
      await expect(toggle).toHaveText('＋ 儿童');
      await expect(page.getByTestId('kids-pop')).toHaveCount(0);

      // 敲两张牌号进接待单：爸爸的在男宾格，Tab 到女宾格再敲妈妈的（妈妈的是女宾牌，换到女宾格敲）
      for (const code of [dad!, mom!]) {
        if (code === mom) await page.keyboard.press('Tab');
        await page.keyboard.type(code, { delay: 40 });
        await expect(page.getByTestId('issue-hint')).toContainText(`回车找这张手牌：${code}`);
        await page.keyboard.press('Enter');
        await expect(page.getByTestId(`order-tag-${code}`)).toBeVisible();
      }

      // 点开：+ 一位男童；键盘 Tab 到女童敲 2；回车收起，按钮写清几位
      await toggle.click();
      const pop = page.getByTestId('kids-pop');
      await expect(pop).toContainText('1 米以下儿童');
      await expect(pop).toContainText('不发牌 · 不收费');
      await page.getByTestId('kids-male-inc').click();
      await expect(page.getByTestId('kids-male')).toHaveAttribute('data-count', '1');
      await page.keyboard.press('Tab');
      await page.keyboard.press('2');
      await expect(page.getByTestId('kids-female')).toHaveAttribute('data-count', '2');
      await page.keyboard.press('Enter');
      await expect(pop).toHaveCount(0);
      await expect(toggle).toHaveText('儿童 3 · 男童 1 · 女童 2');

      // 接待单：男童记第一张男宾牌、女童记第一张女宾牌；只发大人的两张
      const block = page.getByTestId('order-kids');
      await expect(block).toContainText('儿童 3 位 · 不发牌 · 不收费');
      await expect(block).toContainText(`男童 1 位 → 记在 ${dad}`);
      await expect(block).toContainText(`女童 2 位 → 记在 ${mom}`);
      await expect(page.getByTestId('issue-go')).toContainText('发牌 2 张');

      const sent = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/frontdesk/checkins'));
      await page.keyboard.press('Enter');
      const res = await sent;
      expect(res.status()).toBe(201);
      ids.push(...((await res.json()) as { visits: { id: number }[] }).visits.map((v) => v.id));
      await expect(page.getByText(/已发 2 张：/)).toBeVisible({ timeout: 30_000 });
      await expect(toggle).toHaveText('＋ 儿童');
      const after = await getJson<{ tags: { code: string; visit: { id: number; kids?: { boys: number; girls: number } } | null }[] }>(page, '/api/frontdesk/board');
      const dadVisitId = after.tags.find((t) => t.code === dad)!.visit!.id;
      expect(after.tags.find((t) => t.code === dad)!.visit!.kids).toEqual({ boys: 1, girls: 0 });
      expect(after.tags.find((t) => t.code === mom)!.visit!.kids).toEqual({ boys: 0, girls: 2 });

      // 右边这一组标「童 3」
      const lead = [dad!, mom!].sort(new Intl.Collator('en', { numeric: true }).compare)[0]!;
      await expect(page.getByTestId(`group-kids-${lead}`)).toContainText('童 3（男童 1 · 女童 2）');

      // 客人卡：敲爸爸的牌号打开；男童减一位要选原因才能保存
      await page.keyboard.type(dad!, { delay: 40 });
      await page.keyboard.press('Enter');
      const card = page.getByTestId('guest-card');
      await expect(card).toContainText(dad!);
      await expect(page.getByTestId('card-kids-now')).toHaveText('男童 1');
      await page.getByTestId('card-kids-toggle').click();
      await page.getByTestId('card-kids-male-dec').click();
      await expect(page.getByTestId('card-kids-reasons')).toBeVisible();
      await expect(page.getByTestId('card-kids-save')).toBeDisabled();
      await page.getByTestId('card-kids-reason-left').click();
      await page.getByTestId('card-kids-save').click();
      await expect(page.getByTestId('card-kids-now')).toHaveText('没有', { timeout: 30_000 });
      expect((await getJson<{ kids: { boys: number; girls: number } }>(page, `/api/frontdesk/visits/${dadVisitId}`)).kids).toEqual({ boys: 0, girls: 0 });
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      // 收尾：撤销这一单发出去的（没有消费；记在上面的儿童跟着撤销）
      for (const id of ids) await page.request.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：1 米以下儿童收尾' } });
    }
  });
});

test.describe('前端线 · 发卡台（新版）· 客人待处理', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '要补录、上报，只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  interface Visit {
    status: string;
    lines: { id: number; status: string }[];
  }
  /** 撤销一次来访（先把挂着的明细作废），手牌空出来；这次来访上没处理完的上报写一条处理结果 */
  async function cleanup(page: Page, visitId: number) {
    const todos = (await getJson<{ todos: { id: number; visitId: number }[] }>(page, '/api/frontdesk/incidents/todos')).todos.filter((t) => t.visitId === visitId);
    for (const t of todos) await page.request.post(`/api/frontdesk/incidents/${t.id}/resolve`, { data: { note: '浏览器用例收尾' } });
    const v = await getJson<Visit>(page, `/api/frontdesk/visits/${visitId}`);
    if (v.status !== 'open') return;
    for (const l of v.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: '浏览器用例收尾' } });
    await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: '浏览器用例收尾' } });
  }
  /** 空闲的男宾普通柜，从后往前挑（发牌那条从中间挑、刷卡那条从前四分之一挑，都不撞） */
  const freeFromEnd = async (page: Page) =>
    uniqueByDigits((await boardOf(page)).tags)
      .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
      .map((t) => t.code)
      .sort()
      .reverse();
  /** 按纸质单补录一位 hours 小时前进店的客人（值班经理能补录）：那段时间用过的牌服务端拒绝，换下一张 */
  async function checkinAgo(page: Page, hours: number, skip: string[]): Promise<{ code: string; visitId: number }> {
    for (const code of await freeFromEnd(page)) {
      if (skip.includes(code)) continue;
      const res = await page.request.post('/api/frontdesk/checkins', {
        data: { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'male' }], backfill: { slipNo: `E2E-FL-${Date.now()}-${hours}`, at: new Date(Date.now() - hours * 3_600_000).toISOString() } },
      });
      if (res.status() === 201) return { code, visitId: ((await res.json()) as { visits: { id: number }[] }).visits[0]!.id };
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('BACKFILL_TAG_BUSY');
    }
    throw new Error('没有那段时间空着的手牌');
  }

  // 收银台改版 CX37（店主 2026-12-07）起超时按浴票：满 24 小时（第 2 张浴票）标红「第 2 张浴票」，不满 24 小时的不标（原来的「超 12 小时」黄标、「超 24 小时」橙标去掉）
  test('满 24 小时（第 2 张浴票）在在店已登记、客人卡、「全部」手牌板上标红带字，不满 24 小时的不标；客人待处理点一行打开那位客人，点「已处理」各处红标一起消；上报以后角标加一', async ({ page }) => {
    await login(page, 'zhangjl');
    const visits: number[] = [];
    try {
      const a = await checkinAgo(page, 13, []);
      visits.push(a.visitId);
      const b = await checkinAgo(page, 25, [a.code]);
      visits.push(b.visitId);
      const cCode = (await freeFromEnd(page)).find((x) => x !== a.code && x !== b.code)!;
      const c = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests: [{ tagCode: cCode, zone: 'male' }] } });
      expect(c.status(), await c.text()).toBe(201);
      visits.push(((await c.json()) as { visits: { id: number }[] }).visits[0]!.id);

      await openDesk(page);
      // 在店已登记：有标记的牌列色标（颜色配字、配图标，字不小于 16 像素）；不满 24 小时、刚进店的不标
      const overB = page.getByTestId(`group-tag-${b.code}-pending`);
      await expect(overB).toHaveText('第 2 张浴票');
      await expect(overB).toHaveAttribute('data-tone', 'clay');
      await expect(page.getByTestId(`group-tag-${a.code}-pending`)).toHaveCount(0);
      await expect(page.getByTestId(`group-${cCode}`)).toBeVisible();
      await expect(page.getByTestId(`group-tag-${cCode}-pending`)).toHaveCount(0);
      expect(await overB.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);

      // 「全部」手牌板上的卡片一样
      await page.keyboard.press('F7');
      await page.getByTestId('area-tab-all').click();
      const board = page.getByTestId('issue-board');
      await expect(board.getByTestId(`tag-${b.code}-pending`)).toHaveText('第 2 张浴票');
      await expect(board.getByTestId(`tag-${a.code}-pending`)).toHaveCount(0);

      // 页头「客人待处理」：角标有数，点开清单、点这一位，就地打开他的客人卡
      const count = async () => Number(((await page.getByTestId('guest-pending-count').count()) ? await page.getByTestId('guest-pending-count').textContent() : '0')?.replace('+', ''));
      expect(await count()).toBeGreaterThanOrEqual(1);
      await page.getByTestId('tool-todos').click();
      const rowB = page.getByTestId(`pending-${b.code}`);
      await expect(rowB).toContainText('满 24 小时，开始算第 2 张浴票');
      await rowB.getByRole('button').first().click();
      const card = page.getByTestId('guest-card');
      await expect(card).toContainText(b.code);
      await expect(page.getByTestId('card-pending')).toHaveText('第 2 张浴票');
      await page.keyboard.press('Escape');
      await expect(card).toHaveCount(0);

      // 点「已处理」写一句：清单里、手牌上的红标一起消（浴票那一张改成灰底）；「已处理」里查得到
      await page.keyboard.press('F9');
      await page.getByTestId(`pending-handle-${b.code}`).click();
      await expect(page.getByTestId('ask-panel')).toContainText(`${b.code} 已处理`);
      await page.keyboard.press('1');
      await expect(rowB).toHaveCount(0);
      await expect(overB).toHaveCount(0);
      await expect(page.getByTestId(`group-tag-${b.code}-overstay`)).toHaveAttribute('data-tone', 'neutral');
      await page.getByTestId('todo-panel').getByRole('radio', { name: '已处理' }).click();
      await expect(page.getByTestId(`handled-${b.code}`)).toContainText('人还在店，已提醒结账');
      await page.keyboard.press('Escape');

      // 上报（客人卡 6 → 3）：直接写情况，不选跟进人；角标跟着加一
      const before = await count();
      await board.getByTestId(`tag-${cCode}`).click();
      await expect(card).toContainText(cCode);
      await page.keyboard.press('6');
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText('异常处置');
      await page.keyboard.press('3');
      const note = page.getByRole('textbox', { name: '上报', exact: true });
      await note.fill('E2E 前端线：客人要人陪同');
      await note.press('Enter');
      await expect(page.getByText(`手牌 ${cCode}：上报记下了`)).toBeVisible({ timeout: 30_000 });
      await expect.poll(count, { timeout: 30_000 }).toBeGreaterThanOrEqual(before + 1);
      await expect(page.getByTestId(`group-tag-${cCode}-pending`)).toHaveText('上报');
      // 收银台：左栏同一位、账单抬头带当时写的那句话，没有「已处理」按钮
      await page.goto(`/crm/cashier?v=${visits[2]}`);
      const labels = page.getByTestId('bill-pending');
      await expect(labels).toContainText('上报');
      await expect(labels).toContainText('E2E 前端线：客人要人陪同');
      await expect(labels.getByRole('button')).toHaveCount(0);
    } finally {
      for (const id of visits) await cleanup(page, id);
    }
  });
});

test.describe('前端线 · 发卡台（新版）· 刷卡', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '要绑卡、解绑，只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  // 键盘式读卡器：很快地打出芯片号再回车（Playwright 逐个按键模拟；delay 8 是一般的读卡器，80 是慢的）。芯片号用这条用例专用的，走完解绑
  const CARD = { male: 'E2EC10101', female: 'E2EC10102', inStore: 'E2EC10103', unbound: 'E2EC10109' } as const;
  interface PoolTag {
    id: number;
    code: string;
    cardUid: string | null;
  }
  const poolOf = (page: Page) => getJson<PoolTag[]>(page, '/api/frontdesk/tags');
  const bindCard = async (page: Page, id: number, cardUid: string | null) => {
    const res = await page.request.put(`/api/frontdesk/tags/${id}/card`, { data: { cardUid } });
    expect(res.ok(), `绑卡 ${id} ${cardUid} → ${res.status()} ${await res.text()}`).toBe(true);
  };
  const unbindAll = async (page: Page) => {
    for (const t of (await poolOf(page)).filter((x) => x.cardUid && Object.values(CARD).includes(x.cardUid as (typeof CARD)[keyof typeof CARD]))) await bindCard(page, t.id, null);
  };

  test('男 / 女数量框里滴卡：数量框只记张数、接待单列出刷到的牌；重复的「本次已刷」、在店的写原因、没绑的提示去绑；接待单空着时滴在店的牌打开客人卡，客人卡开着时卡号里的数字不按下卡上的动作；全程没有「没有牌号」', async ({
    page,
  }) => {
    await login(page, 'linlan');
    await unbindAll(page);
    const board = await boardOf(page);
    const pool = await poolOf(page);
    const unboundOf = (code: string) => !pool.find((x) => x.code === code)?.cardUid;
    // 从空牌的前四分之一处挑（发牌那条用例从中间挑，别的用例写死的几张在最前面）
    const pick = (zone: 'male' | 'female') => {
      const free = uniqueByDigits(board.tags)
        .filter((t) => t.zone === zone && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit && unboundOf(t.code))
        .map((t) => t.code)
        .sort();
      return free[Math.floor(free.length / 4)] ?? null;
    };
    const male = pick('male');
    const female = pick('female');
    const inStore = uniqueByDigits(board.tags).find((t) => t.visit && t.zone !== 'child' && unboundOf(t.code))?.code ?? null;
    test.skip(!male || !female || !inStore, '库里此刻挑不出空闲的男宾、女宾普通柜和一张在店的牌');
    const idOf = (code: string) => pool.find((x) => x.code === code)!.id;
    try {
      await bindCard(page, idOf(male!), CARD.male);
      await bindCard(page, idOf(female!), CARD.female);
      await bindCard(page, idOf(inStore!), CARD.inStore);
      await openDesk(page);
      const message = page.getByTestId('reader-message');

      // 男宾数量框里滴一张：数量框只记 1 位，接待单列出这张牌号，卡号没留在框里
      await swipe(page, CARD.male);
      await expect(page.getByTestId(`order-tag-${male}`)).toBeVisible();
      await expect(page.getByTestId('count-male')).toHaveText(/男\s*1\s*位/);
      expect(await orderCodes(page)).toEqual([male]);
      // 同一张接待单里再滴同一张：不再读
      await swipe(page, CARD.male);
      await expect(message).toHaveText(`${male} 本次已刷`);
      expect(await orderCodes(page)).toEqual([male]);
      // 慢的读卡器滴女宾牌：按刷到的牌的分区记在女宾
      await swipe(page, CARD.female, 80);
      await expect(page.getByTestId(`order-tag-${female}`)).toBeVisible();
      await expect(page.getByTestId('count-female')).toHaveText(/女\s*1\s*位/);
      // 正在接待时滴在店的牌：不加，写原因
      await swipe(page, CARD.inStore);
      await expect(message).toContainText(`手牌 ${inStore} 已在店`);
      // 没绑手牌的卡：提示去手牌池绑定
      await swipe(page, CARD.unbound);
      await expect(message).toContainText('这张卡没绑手牌');
      expect((await orderCodes(page)).sort()).toEqual([male, female].sort());
      await expect(page.getByText(/没有牌号/)).toHaveCount(0);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      // Esc 清空（没有发牌）；接待单空着时滴在店的牌 = 敲了在店的牌号：右下打开它的客人卡
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('issue-order')).toContainText('接待单是空的');
      // 读卡器状态那一行跟着接待单清掉：不挂着上一单的「没绑手牌」
      await expect(message).toHaveCount(0);
      await swipe(page, CARD.inStore);
      await expect(page.getByTestId('guest-card')).toContainText(inStore!);
      // 客人卡开着时滴第 3 位是 1–9 的卡（7 = 带到收银台，3 = 换牌），读卡器中速（25、45ms 一个字）：卡上的动作没被按下去（审稿 2026-12-01）
      for (const uid of ['1270000001', '1230000001'])
        for (const delay of [25, 45]) {
          await swipe(page, uid, delay);
          await expect(message).toContainText('这张卡没绑手牌');
          await page.waitForTimeout(300);
          await expect(page).toHaveURL(/\/crm\/frontdesk(\?|$)/);
          await expect(page.getByTestId('ask-panel')).toHaveCount(0);
          await expect(page.getByTestId('guest-card')).toContainText(inStore!);
        }
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('guest-card')).toHaveCount(0);
    } finally {
      await unbindAll(page);
    }
  });
});

test.describe('前端线 · 发卡台（新版）· 三台目标设备', () => {
  test.skip(({ viewport }) => viewport?.width !== 1440, '在门店电脑这一组里另开四个尺寸的窗口，只跑一次');
  test.setTimeout(180_000);

  test('1920×1080、1280×720、1355×903、360×800：不横向溢出，人数格在屏幕里；敲 1 位分好牌以后也一样（只读，Esc 清空）', async ({ browser, baseURL }) => {
    for (const d of DEVICES) {
      const { ctx, page: p } = await openDevice(browser, baseURL!, d);
      try {
        await test.step(`${d.name} ${d.viewport.width}×${d.viewport.height}`, async () => {
          await openDesk(p);
          await expectFits(p);
          await expectOnScreen(p, ['count-male', 'count-female']);
          // 敲 1 位：接待单分好一张牌、出现发牌按钮以后再量一次；然后清空，不发牌
          await p.keyboard.press('1');
          await expect(p.locator('[data-testid^="order-tag-"]')).toHaveCount(1);
          await expect(p.getByTestId('issue-go')).toBeVisible();
          await expectFits(p);
          await expectOnScreen(p, ['count-male', 'issue-go']);
          await p.keyboard.press('Escape');
          await expect(p.getByTestId('issue-go')).toHaveCount(0);
        });
      } finally {
        await ctx.close();
      }
    }
  });
});

test.describe('团队接待 · 滴手牌（2026-12-04 收银需求 02）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会建团队、绑芯片号、发牌，只在门店电脑尺寸执行一次');

  test('连续滴两张卡：按芯片号查到牌号加进这一批，读卡器的卡号不留在框里；再滴同一张不重复；发牌发出去；收银台看得到团队与备注（收银需求 10）', async ({ page }) => {
    await login(page, 'linlan');
    const today = (await getJson<{ today: string }>(page, '/api/auth/me')).today;
    const free = uniqueByDigits((await boardOf(page)).tags)
      .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
      .map((t) => t.code)
      .sort();
    const at = Math.floor((free.length * 2) / 3);
    const pair = free.slice(at, at + 2);
    expect(pair.length, '有两张空闲的男宾普通柜').toBe(2);
    const pool = await getJson<{ id: number; code: string }[]>(page, '/api/frontdesk/tags');
    const idOf = (code: string) => pool.find((t) => t.code === code)!.id;
    const uids = pair.map(() => `E2EG${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`);
    const created = await page.request.post('/api/group-bookings', {
      data: {
        clientKey: randomUUID(),
        source: 'walkin',
        businessDate: today,
        teamName: `E2E 滴牌团 ${uids[0]}`,
        leaderName: '测试',
        leaderPhone: '',
        expectedCount: 5,
        specialRequirements: 'E2E 备注',
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const booking = (await created.json()) as { id: number; bookingNo: string };
    try {
      for (let i = 0; i < 2; i++) {
        const r = await page.request.put(`/api/frontdesk/tags/${idOf(pair[i]!)}/card`, { data: { cardUid: uids[i] } });
        expect(r.ok(), await r.text()).toBe(true);
      }
      await page.goto(`${NEW_URL}?tab=groups`);
      await page.getByTestId(`group-item-${booking.bookingNo}`).click();
      const input = page.getByTestId('group-tag-input');
      await input.click();
      // 读卡器：很快地打一串卡号再回车
      for (const uid of [uids[0]!, uids[1]!, uids[0]!]) {
        await page.keyboard.type(uid, { delay: 8 });
        await page.keyboard.press('Enter');
        await expect(input).toHaveValue('');
      }
      const batch = page.getByTestId('group-batch');
      await expect(batch).toContainText(pair[0]!);
      await expect(batch).toContainText(pair[1]!);
      await expect(batch.getByRole('button', { name: /^拿掉/ })).toHaveCount(2);
      // 1205-05：男宾女宾按手牌自己认，没有男 / 女的切换；1205-06：主手牌要单独点（不默认第一位）
      await expect(batch).toContainText(`${pair[0]} · 男`);
      await page.getByTestId('group-issue').click();
      await expect(page.getByTestId('group-counts')).toContainText('已发 0 张');
      await page.getByTestId(`group-batch-master-${pair[0]}`).click();
      await page.getByTestId('group-issue').click();
      await expect(page.getByTestId('group-counts')).toContainText('已发 2 张');

      // 结束接待先问一次（还差 3 位没发）；点错了能重新打开接着发（试营业前排查，2026-12-31：原来一点就结束、改不回来，后到的人发不进这个团）
      await page.getByTestId('group-complete').click();
      await expect(page.getByText('结束以后，后到的人发不进这个团')).toBeVisible();
      await page.getByTestId('group-complete-yes').click();
      await expect(page.getByTestId('group-complete')).toHaveCount(0);
      // 切去发牌再回来：左边「没结束的」里没有它了，最下面「今天结束的」里还找得到，点开照样能重新打开（front3-1：原来切走就找不到了）
      await page.getByTestId('frontdesk-tab-issue').click();
      await expect(page.getByTestId('group-desk')).toHaveCount(0);
      await page.getByTestId('frontdesk-tab-groups').click();
      await page.getByTestId('group-ended').getByTestId(`group-item-${booking.bookingNo}`).click();
      await page.getByTestId('group-reopen').click();
      await expect(page.getByTestId('group-complete')).toBeVisible();
      await expect(page.getByTestId('group-ended').getByTestId(`group-item-${booking.bookingNo}`)).toHaveCount(0);

      // 收银需求 10：收银台打开团队的牌，看得到团队与备注
      await page.goto('/crm/cashier');
      await expect(page.getByTestId('cashier-desk')).toBeVisible();
      await page.keyboard.type(pair[1]!, { delay: 40 });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('bill-tag')).toHaveText(pair[1]!);
      const card = page.getByTestId('team-card');
      await expect(card).toContainText(`E2E 滴牌团 ${uids[0]}`);
      await expect(card).toContainText(`主手牌 ${pair[0]}`);
      await expect(page.getByTestId('team-card-note')).toContainText('E2E 备注');
    } finally {
      for (let i = 0; i < 2; i++) await page.request.put(`/api/frontdesk/tags/${idOf(pair[i]!)}/card`, { data: { cardUid: null } });
      const visits = (await boardOf(page)).tags.filter((t) => pair.includes(t.code) && t.visit).map((t) => t.visit!.id);
      for (const id of visits) await page.request.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：团队滴牌收尾' } });
      await page.request.post(`/api/group-bookings/${booking.id}/close`, { data: { action: 'complete' } });
    }
  });
});

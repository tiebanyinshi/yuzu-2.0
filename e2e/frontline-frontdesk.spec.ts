// 前端线 8.3.0 · 发卡台（新版，docs/FRONTLINE.md）：新地址 /crm/new/frontdesk，旧版照旧在 /crm/frontdesk。
//   ① 新地址能打开，四块（手牌区域、在店已登记、输入区与一排 F 键、接待单）都在；侧栏最下面「新版」一栏的「发卡台（新版）」能进，
//      页头能跳去另外两页新版，「旧版发卡台」回原地址、原地址还是旧页面；没有前台权限的账号进不去；
//   ② 只读的操作：敲人数页面自动分牌、Tab 换女宾、Esc 清空（没有发牌）；F3 快记就地问一句、Esc 退回；F5 有预约、F6 验券还没有接口，
//      提示「暂未开放」；F7 切手牌 / 区域视图；敲一张在店的牌号，右下就地打开客人卡；
//   ③ 完整流程（会发牌，只在宽度 ≥ 1280 的项目里跑）：敲牌号进接待单 → F2 填称呼 → Enter 发牌 → 右边多出这一组 → F8 客人卡 → Delete 取消，手牌回到空闲；
//   ④ 刷卡（键盘式读卡器，需求方 2026-12-01）：自己绑三张卡、走完解绑；只在宽度 ≥ 1280 的项目里跑，不发牌；
//   ⑤ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。
// 只读的几条不发牌；完整流程自己发一张、自己取消（不产生费用、不碰钱箱），可重复执行。
import { expect, test, type Browser, type Page } from '@playwright/test';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const NEW_URL = '/crm/new/frontdesk';
const GUEST = 'E2E 前端线发牌';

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
 * 「新版」一栏按侧栏实际剩下的高度列几个（frontlineNavFit.ts），放不下从后面少起，可能一个都不列。看不到就先展开侧栏。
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

interface BoardTag {
  code: string;
  zone: 'male' | 'female' | 'child';
  kind: 'normal' | 'vip';
  active: boolean;
  locked: boolean;
  serviceStatus: string;
  visit: { id: number; guestLabel: string } | null;
}

const boardOf = (page: Page) => getJson<{ tags: BoardTag[]; stats: { inStore: number } }>(page, '/api/frontdesk/board');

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
  test('新地址能打开：手牌区域、在店已登记、输入区与一排 F 键、接待单四块都在；没有客人时接待单是空的、没有发牌按钮', async ({ page }) => {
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
    for (const key of ['F2 称呼 / 票种', 'F3 快记客诉', 'F4 会员', 'F5 有预约', 'F6 验券', 'F8 客人卡', 'F9 异常待办']) await expect(fkeys).toContainText(key);
    await expectFits(page);
  });

  test('侧栏最下面「新版」一栏的「发卡台（新版）」能进；页头能跳去新版收银台再跳回来；「旧版发卡台」回到原地址，原地址还是旧页面', async ({ page }) => {
    await login(page, 'linlan');
    const entry = await railEntry(page, 'frontdesk');
    await expect(entry).toHaveAccessibleName('发卡台（新版）');
    await entry.click();
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('issue-desk')).toBeVisible();

    // 页头「新版」互跳：列的是另外几页（不含当前这一页），点了去新版收银台，再从那边跳回来
    const links = page.getByTestId('frontline-links');
    await expect(links.getByTestId('frontline-link-frontdesk')).toHaveCount(0);
    await links.getByTestId('frontline-link-cashier').click();
    await expect(page).toHaveURL(/\/crm\/new\/cashier$/);
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    await page.getByTestId('frontline-links').getByTestId('frontline-link-frontdesk').click();
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('issue-desk')).toBeVisible();

    await page.getByTestId('issue-old').click();
    await expect(page).toHaveURL(/\/crm\/frontdesk$/);
    // 旧版发卡台：手牌墙在，没有新版的根节点
    await expect(page.getByTestId('tag-board')).toBeVisible();
    await expect(page.getByTestId('issue-desk')).toHaveCount(0);
  });

  test('没有前台权限的账号（物资经办）直接打开新地址：进不去，被带回去，侧栏也没有这个入口', async ({ page }) => {
    // 这个账号的首页不在门店导航里，直接用接口登录再开页面
    const res = await page.request.post('/api/auth/login', { data: { username: 'lixiao', password: PASSWORD } });
    expect(res.ok(), await res.text()).toBe(true);
    const me = (await res.json()) as { permissions: string[] };
    test.skip(me.permissions.includes('frontdesk.read'), '演示账号 lixiao 的权限和预期的不一样（应该没有前台权限）');

    await page.goto(NEW_URL);
    await expect(page).not.toHaveURL(/\/crm\/new\//);
    await expect(page.getByTestId('issue-desk')).toHaveCount(0);
    await expect(page.getByTestId('frontline-nav-frontdesk')).toHaveCount(0);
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

    // 还没有接口的两个键：只提示一句
    await page.keyboard.press('F5');
    await expect(page.getByText('「有预约」暂未开放')).toBeVisible();
    await page.keyboard.press('F6');
    await expect(page.getByText('「验券」暂未开放')).toBeVisible();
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

test.describe('前端线 · 发卡台（新版）· 带着地址参数过来', () => {
  test('v：打开这位客人的客人卡，用完的参数去掉；结账类的 resume 带着参数转去新版收银台', async ({ page }) => {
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
    await expect(page).toHaveURL(new RegExp(`/crm/new/cashier\\?v=${id}\\b`));
    await expect(page.getByTestId('bill-tag')).toHaveText(tag!.code);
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

      // F2 称呼 / 票种：就地问改哪一样 → 称呼 → 敲一句回车，接待单的牌上看得到
      await page.keyboard.press('F2');
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText(`手牌 ${code}：改哪一样`);
      await page.keyboard.press('2');
      await expect(ask).toContainText('敲称呼回车');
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
  const swipe = async (page: Page, uid: string, delay = 8) => {
    await page.keyboard.type(uid, { delay });
    await page.keyboard.press('Enter');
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
          await expect(page).toHaveURL(/\/crm\/new\/frontdesk/);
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

// 前端线 8.3.0 · 点单（新版，docs/FRONTLINE.md、docs/FRONTLINE_ORDER.md）：8.3.24 起换进餐饮的「点单」页签 /crm/dining/order（/crm/new/order 跳过来），
// 旧版删了（店主 2026-12-03 QM9、QM10），/crm/dining/order-old 跳回原地址。
//   ① 原地址能打开，四块（菜单、这一单、整页唯一的输入框与一排 F 键、右下「就地问一句」的位置）都在；在餐饮页签行下面画；
//      入口：侧栏「餐饮」点一下落到点单（侧栏「新版」一栏不再列），页头能跳去另外两页新版；页头没有「旧版下单」，-old 与 /crm/new/order 跳回原地址、查询参数照带；
//      没有点单权限的账号（只有厨房出品）打开点单：落到厨房出品；
//   ② 只读的操作：敲手牌号回车选中在店客人，对不上的号有提示；F8 点菜单就地问一句、Esc 退回；F6 临时项目问「名称 价格」、几个档口时问送到哪个，加进这一单，没权限的说清楚；
//      敲菜名首字母搜菜、回车加进这一单、加减份数、F5 口味备注，Esc 按两次才清空（菜单用合成的菜，全程不下单）；
//   ③ 完整流程（会点单，只在宽度 ≥ 1280 的项目里跑）：自己发一张牌、自己建一道专用菜 → 敲牌号 → 敲首字母加菜 → 回车下单 → F8 在点菜单里看到；临时项目自己开一桌，F6 加两份下单，记到桌上、点菜单里看得到；
//   ③' 自助桌与酒水另收费（店主 2027-01-02，只在宽度 ≥ 1280 的项目里跑）：自助桌一单里有酒水先问记到哪张手牌、拆成两张账；按手牌点酒水不用选桌、可以写送到哪张自助桌；
//   ④ 刷卡（需求方 2026-12-01，只在宽度 ≥ 1280 的项目里跑）：自己给三张空牌绑芯片号（E2EC4 开头）、发两张，键盘式读卡器快 / 慢两种滴卡，
//      合成的菜、不下单，结束时撤销来访、解绑；
//   ⑤ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，合成的菜，只读）；
//   ⑥ 8.3.24 照旧版补的（docs/FRONTLINE_ORDER.md 第 8 节）：常用口味点一下加上、再点去掉，菜篮标题行点两下清空，离开再回来菜篮还在、
//      地址带了别的客人不放回（合成的菜，只读，每个尺寸）；商米 V3 360×800 上 F6–F9 排出来、点「整单备注」「点菜单」，点菜单里点一行、
//      下面点上菜、催菜、退菜（点菜单和写请求都在浏览器里拦下，不进库；只在门店电脑跑）；旧版记着的「结果待确认」（挂账、桌台点单各一笔，
//      本机记录照旧版 useFrontdeskOp 存的样子放进去）新版接得住：选到那位客人 / 横幅带来的桌就是那一笔、先锁着，确认作废以后才放开（作废会在演示库登记，只在门店电脑跑）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan、前台 xiaozhou、物资经办 lixiao，密码 yuzu2026；仅独立演示库）。
// 餐饮功能关着的（别的餐饮用例结束时会关）临时打开，结束时恢复原样。完整流程的专用菜与档口（E2E 前端线开头）留在库里下次沿用，
// 但结束时把菜从档口上拿下来并下架、档口停用（菜单里不留），点的菜退掉、这张牌撤销（不结账、不碰钱箱），可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { getJson } from './api';
import type { DiningAdmin, DiningMenu, DiningReceipt, DiningReceiptLine, KitchenBoard, MenuDish, PendingDish } from '../src/shared/dining';
import { formatYuan } from '../src/shared/money';
import { cancelGuest, checkinGuests, clearPlace, patchDining, placeTables, sessionAt, tileOf, visitOf, type TagGuest } from './buffet-drinks';
import { swipe } from './card-reader';
import { closeOrderTable, ensureOrderTable } from './dining-table';
import { ensureDish, ensureStation, offDish, offStation } from './dish-fixture';
import { expectFits } from './fits';
import { navItem } from './nav';
import { useKitchenScreen } from './kitchen-screen';
import { loginToMain as login } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const NEW_URL = '/crm/dining/order';
/** 完整流程的专用菜：拼音首字母里的 qdxsc（前端线试菜）只对得上它 */
const DISH = { name: 'E2E 前端线试菜', initials: 'qdxsc', category: 'E2E 前端线', price: 3600, station: 'E2E 前端线档口', slot: 'restaurant:餐饮' } as const;
/** 只读用例的合成菜（不进库）：首字母 hccym。挂在水吧：餐厅的菜给没开台的手牌点会先问坐哪桌（2026-12-31，见完整流程那条），这些用例看的不是这个 */
const SYN_DISH: MenuDish = { id: 990_801, name: '合成葱油面', category: '合成', price: 2800, stationId: 990_801, stationName: '合成档口', remaining: null, outlet: 'water', group: '手作饮料' };
const SYN_INITIALS = 'hccym';

/** 三台目标设备的四个尺寸（docs/DEVICES.md） */
const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 }, mobile: false },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 }, mobile: false },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 }, mobile: false },
  { name: '商米 V3', viewport: { width: 360, height: 800 }, mobile: true },
] as const;

/** 店主的接口会话（改餐饮开关、建专用菜用；页面上登录的是谁不受影响） */
async function ownerApi(): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL: BASE });
  const r = await api.post('/api/auth/login', { data: { username: 'linlan', password: PASSWORD } });
  if (!r.ok()) throw new Error(`店主登录失败（${r.status()}）`);
  return api;
}

async function send<T>(api: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await api[method](url, data === undefined ? {} : { data });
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

/**
 * 此刻在店的一张手牌（只读的用例选中它看，不给它下单）：挑牌号带字母的普通柜——
 * 新版一个框依次查手牌、桌号、房号，纯数字的牌号可能和房号对上两个、要多问一句
 */
async function inStoreTag(page: Page) {
  const inStore = (await boardTags(page)).filter((t) => t.visit && /^[A-Z]+\d+$/.test(t.code));
  return inStore.find((t) => t.kind === 'normal' && !t.visit!.groupNo) ?? inStore[0] ?? null;
}

/**
 * 挑一张空闲的男宾普通柜给完整流程用：从空牌的中间挑。
 * 别的用例有写死牌号的（A8060、A8066、A8067、A8071，都在最前面），也有挑第一张、挑最后一张的；从中间挑和它们都不撞。
 */
async function freeTag(page: Page) {
  const free = (await boardTags(page))
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit && /^[A-Z]+\d+$/.test(t.code))
    .map((t) => t.code)
    .sort();
  return free[Math.floor(free.length / 2)] ?? null;
}

/** 菜单取真的（规则、营业日照旧），只把菜换成一道合成的：只读，不碰库里的菜 */
async function mockMenu(target: Page | BrowserContext, dishes: MenuDish[] = [SYN_DISH], stations?: DiningMenu['stations']) {
  await target.route('**/api/dining/menu', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...((await res.json()) as DiningMenu), dishes, ...(stations ? { stations } : {}) } });
  });
}

/** 记下页面发出的写请求（只读的用例最后核对一条都没有）。正在操作标签的报到（防并发 BK12）只记在服务器内存里、不写数据，不算 */
function watchWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (r.method() !== 'GET' && pathname.startsWith('/api/') && pathname !== '/api/frontdesk/presence') writes.push(`${r.method()} ${pathname}`);
  });
  return writes;
}

/** 打开新版点单页，等菜单取回来（出品口是菜单取回来以后才有的；按键也是页面挂好以后才接管） */
async function openDesk(page: Page) {
  await page.goto(NEW_URL);
  await expect(page.getByTestId('order-desk')).toBeVisible();
  await expect(page.getByTestId('order-outlets').getByRole('tab').first()).toBeVisible();
}

/** 打开点单页、切到合成菜在的水吧（进来先看餐厅） */
async function openSynDesk(page: Page) {
  await openDesk(page);
  await page.getByTestId('order-outlets').getByRole('tab', { name: '水吧' }).click();
  await expect(page.getByTestId(`dish-${SYN_DISH.id}`)).toBeVisible();
}

/** 不用先点鼠标，直接敲牌号回车：选中这位在店客人 */
async function chooseGuest(page: Page, code: string) {
  await page.keyboard.type(code, { delay: 40 });
  await expect(page.getByTestId('order-input')).toHaveValue(code);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('order-target')).toContainText(`手牌 ${code}`);
  await expect(page.getByTestId('order-input')).toHaveValue('');
}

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
  await mockMenu(ctx);
  const page = await ctx.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await login(page, 'linlan');
  return { ctx, page };
}

// 新版点单页要餐饮功能开着：关着的临时打开，这个文件跑完恢复原样。下单后看「未上」是按厨房屏写的（SM22 起默认停用）：也临时启用
let diningWasOff = false;
let restoreScreen: ((api?: APIRequestContext) => Promise<void>) | null = null;
// 看板是定时取的：用例结束时常有一次还在路上，拦截随页面关掉就报「Response has been disposed」。先放开拦截
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test.beforeAll(async () => {
  const api = await ownerApi();
  diningWasOff = !(await send<DiningAdmin>(api, 'get', '/api/admin/dining')).rules.enabled;
  if (diningWasOff) await send(api, 'put', '/api/admin/dining/rules', { enabled: true });
  restoreScreen = await useKitchenScreen(api);
  await api.dispose();
});
test.afterAll(async () => {
  const api = await ownerApi();
  await restoreScreen?.(api);
  if (diningWasOff) await api.put('/api/admin/dining/rules', { data: { enabled: false } });
  await api.dispose();
});

test.describe('前端线 · 点单（新版）', () => {
  test('原地址能打开：菜单、这一单、输入框与一排 F 键、右下问一句的位置都在；整页只有一个输入框，还没选客人时下单按钮是灰的', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByRole('heading', { name: '下单', exact: true })).toBeVisible();
    for (const id of ['order-menu', 'order-cart', 'order-bar', 'order-input']) await expect(page.getByTestId(id), id).toBeVisible();
    await expect(page.getByTestId('order-ask')).toBeAttached();
    await expect(page.locator('input:visible')).toHaveCount(1);
    await expect(page.getByTestId('order-cart')).toContainText('在底部输入框感应手牌');
    await expect(page.getByTestId('order-go')).toBeDisabled();
    await expect(page.getByTestId('order-go')).toContainText('先感应手牌');
    // 换进了餐饮页签（8.3.24）：上面是餐饮的页签行、「点单」亮着，去厨房出品等几页点页签；一排 F 键照 demo 的键位（768 宽以上才排出来；这里的三个尺寸都有）
    await expect(page.getByTestId('dining-tab-order')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('dining-tab-kitchen')).toBeVisible();
    const fkeys = page.getByTestId('order-fkeys');
    for (const key of ['F6 临时项目', 'F7 整单等叫', 'F8 点菜单', 'F9 整单备注']) await expect(fkeys).toContainText(key);
    await expectFits(page);
  });

  test('入口：侧栏「餐饮」落到点单、「新版」一栏不再列；页头能跳去新版收银台；没有「旧版下单」，-old 与 /crm/new/order 跳回原地址', async ({ page }) => {
    await login(page, 'linlan');
    // 8.3.21 起发卡台、收银台，8.3.24 起点单换到了原地址：侧栏「新版」一栏不再列这三个，「餐饮」点一下落到点单
    const nav = page.getByRole('navigation', { name: '主导航', exact: true });
    for (const key of ['frontdesk', 'cashier', 'order']) await expect(nav.getByTestId(`frontline-nav-${key}`)).toHaveCount(0);
    await expect(navItem(page, '点单（新版）')).toHaveCount(0);
    await nav.getByRole('link', { name: '餐饮', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('order-desk')).toBeVisible();
    await expect(page.getByTestId('order-old')).toHaveCount(0);
    // 新版画在餐饮页签行下面（dining-new-order 是那一块），页签行最右边原来的「点单（新版）」链接没有了
    await expect(page.getByTestId('dining-new-order')).toBeVisible();
    await expect(page.getByRole('link', { name: '点单（新版）' })).toHaveCount(0);

    // 2026-12-04 收银需求 05：页头「新版 收银台 点单 ……」那一行去掉了，各页由侧栏原入口进
    await expect(page.getByTestId('frontline-links')).toHaveCount(0);

    // 8.3.24 起旧版删了（QM10）：-old（书签、站内通知里还有）与原来的新地址都跳回原地址，查询参数照带
    for (const from of [`${NEW_URL}-old?x=1`, '/crm/new/order?x=1']) {
      await page.goto(from);
      await expect(page, from).toHaveURL(new RegExp(`${NEW_URL}\\?x=1$`));
      await expect(page.getByTestId('order-desk')).toBeVisible();
    }
  });

  test('没有点单权限的账号（物资经办，只有厨房出品）打开点单：落到厨房出品，侧栏和页签行上都没有点单', async ({ page }) => {
    // 这个账号的首页不在门店导航里，直接用接口登录再开页面
    const res = await page.request.post('/api/auth/login', { data: { username: 'lixiao', password: PASSWORD } });
    expect(res.ok(), await res.text()).toBe(true);
    const me = (await res.json()) as { permissions: string[] };
    test.skip(me.permissions.includes('dining.order') || !me.permissions.includes('dining.kitchen'), '演示账号 lixiao 的权限和预期的不一样（应该只有厨房出品）');

    for (const from of [NEW_URL, '/crm/new/order']) {
      await page.goto(from);
      await expect(page, from).toHaveURL(/\/crm\/dining\/kitchen$/);
      await expect(page.getByTestId('kitchen-desk')).toBeVisible();
      await expect(page.getByTestId('order-desk')).toHaveCount(0);
      await expect(page.getByTestId('dining-tab-order')).toHaveCount(0);
    }
    await expect(page.getByRole('navigation', { name: '主导航', exact: true })).toBeVisible();
    await expect(page.getByTestId('frontline-nav-order')).toHaveCount(0);
  });

  test('敲手牌号回车选中在店客人；Esc 不给这位点了；敲一个对不上的号提示没找到，不选人', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const writes = watchWrites(page);
    await openDesk(page);

    await chooseGuest(page, tag!.code);
    await expect(page.getByTestId('order-line-keys')).toContainText('F5 口味备注');
    await expect(page.getByTestId('order-go')).toContainText('先点菜');
    await expect(page.getByTestId('order-go')).toBeDisabled();

    await page.keyboard.press('Escape');
    await expect(page.getByText(`不给手牌 ${tag!.code} 点了`)).toBeVisible();
    await expect(page.getByTestId('order-target')).toHaveCount(0);
    await expect(page.getByTestId('order-go')).toContainText('先感应手牌');

    await page.keyboard.type('Z9999', { delay: 40 });
    await expect(page.getByTestId('order-input')).toHaveValue('Z9999');
    await page.keyboard.press('Enter');
    await expect(page.getByText('没找到「Z9999」')).toBeVisible();
    await expect(page.getByTestId('order-target')).toHaveCount(0);
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('F 键：F8 点菜单在右下就地问一句、Esc 退回', async ({ page }) => {
    await login(page, 'linlan');
    await openDesk(page);

    // F8：还没选客人，先问看谁的（不弹窗）；Esc 收起，点菜单没有打开
    await page.keyboard.press('F8');
    const ask = page.getByTestId('order-ask').getByTestId('ask-panel');
    await expect(ask).toContainText('点菜单');
    await expect(ask).toContainText('看谁的点菜单');
    await expect(page.getByTestId('order-input-label')).toHaveText('输入');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(page.getByTestId('order-sheet')).toHaveCount(0);
    await expect(page.getByTestId('order-input-label')).toHaveText('手牌');
  });

  test('F6 临时项目：敲「名称 价格」、几个档口时问送到哪个，加进这一单，改份数、写备注和菜一样；敲错了说怎么写、不加；没有「手动输入消费金额」权限的说清楚（合成的菜，不下单）', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await mockMenu(
      page,
      [SYN_DISH, { ...SYN_DISH, id: 990_803, name: '合成凉菜', stationId: 990_802, stationName: '合成明档' }],
      [
        // 和合成菜一样挂在水吧：送餐厅档口的，没开台的手牌要先问坐哪桌（在下面「临时项目下单」那条里走）
        { id: 990_801, name: '合成档口', outlet: 'water' },
        { id: 990_802, name: '合成明档', outlet: 'water' },
        { id: 990_803, name: '合成空档口', outlet: 'water' },
      ],
    );
    const writes = watchWrites(page);
    await openDesk(page);
    await page.getByTestId('order-outlets').getByRole('tab', { name: '水吧' }).click();
    await chooseGuest(page, tag!.code);
    const ask = page.getByTestId('order-ask').getByTestId('ask-panel');
    const input = page.getByTestId('order-input');

    // 只敲了名称：说怎么写，没有加上
    await page.keyboard.press('F6');
    await expect(ask).toContainText('临时项目');
    await input.fill('加一份米饭');
    await input.press('Enter');
    await expect(page.getByText('没看懂，没有加上')).toBeVisible();
    await expect(page.getByTestId('cart-0')).toHaveCount(0);

    // 点按钮和按 F6 一样；两个挂着菜的档口问送到哪个（没挂菜的不列），选第二个
    await page
      .getByTestId('order-fkeys')
      .getByRole('button', { name: /临时项目/ })
      .click();
    await input.fill('加一份米饭 3 x2');
    await input.press('Enter');
    await expect(ask).toContainText('「加一份米饭」哪个档口做？');
    await expect(ask).not.toContainText('合成空档口');
    await ask.getByRole('button', { name: /合成明档/ }).click();
    const line = page.getByTestId('cart-0');
    await expect(line).toContainText('加一份米饭');
    await expect(line).toContainText('× 2');
    await expect(line).toContainText('临时项目 · 合成明档');
    await expect(page.getByTestId('order-go')).toContainText(`下单 1 道 · ${formatYuan(600)} · 挂手牌 ${tag!.code}`);

    // 加一份、写口味备注、标等叫都和菜一样
    await page.keyboard.press('=');
    await expect(line).toContainText('× 3');
    await page.keyboard.press('F2');
    await expect(line).toContainText('等叫');
    await page.keyboard.press('F5');
    await expect(ask).toContainText('口味备注');
    await input.fill('多一点');
    await input.press('Enter');
    await expect(line).toContainText('多一点');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // 没有权限的：不问，说要什么权限、找谁开
    await page.route('**/api/auth/me', async (route) => {
      const response = await route.fetch();
      const me = (await response.json()) as { permissions: string[] };
      await route.fulfill({ response, json: { ...me, permissions: me.permissions.filter((x) => x !== 'consume.customAmount') } });
    });
    await openDesk(page);
    await page.keyboard.press('F6');
    await expect(page.getByText('你的岗位不能点临时项目')).toBeVisible();
    await expect(ask).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('敲菜名首字母搜菜、回车加进这一单、+ − 改份数、F5 就地写口味备注；Esc 按两次才清空（合成的菜，全程不下单）', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await mockMenu(page);
    const writes = watchWrites(page);
    await openSynDesk(page);
    await chooseGuest(page, tag!.code);

    // 敲首字母：左上只剩对得上的菜，写着「正在搜」；回车加入
    await page.keyboard.type(SYN_INITIALS, { delay: 40 });
    await expect(page.getByTestId('order-groups')).toContainText(`正在搜「${SYN_INITIALS}」`);
    await expect(page.getByTestId('order-dishes').getByRole('button')).toHaveCount(1);
    await page.keyboard.press('Enter');
    const line = page.getByTestId('cart-0');
    await expect(line).toContainText(SYN_DISH.name);
    await expect(line).toContainText('× 1');
    await expect(page.getByTestId('order-input')).toHaveValue('');
    await expect(page.getByTestId('order-go')).toContainText(`下单 1 道 · ${formatYuan(SYN_DISH.price)} · 挂手牌 ${tag!.code}`);
    await expect(page.getByTestId('order-go')).toBeEnabled();

    // + 加一份、− 减一份
    await page.keyboard.press('=');
    await expect(line).toContainText('× 2');
    await expect(page.getByTestId('order-go')).toContainText(formatYuan(SYN_DISH.price * 2));
    await page.keyboard.press('-');
    await expect(line).toContainText('× 1');

    // F5 口味备注：右下就地敲一句，回车后这一行看得到
    await page.keyboard.press('F5');
    const ask = page.getByTestId('ask-panel');
    await expect(ask).toContainText('口味备注');
    await page.getByTestId('order-input').fill('少辣');
    await page.getByTestId('order-input').press('Enter');
    await expect(ask).toHaveCount(0);
    await expect(line).toContainText('少辣');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // Esc：第一次只提示，第二次才清空；再按一次不给这位点了
    await page.keyboard.press('Escape');
    await expect(page.getByText('再按一次 Esc 清空')).toBeVisible();
    await expect(line).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('菜篮清空了，没有下单')).toBeVisible();
    await expect(line).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('order-target')).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('点不了的菜写原因、带「去菜品管理改」：搜到不在出餐时间的；下单被拒的，点过去再回来菜篮还在（合成的菜，下单拦在浏览器里、不进库）', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    /** 不在出餐时间的一道合成菜：首字母 hczc */
    const OFF_DISH: MenuDish = { ...SYN_DISH, id: 990_802, name: '合成早茶', offSale: true, saleWindows: [{ start: 420, end: 600 }] };
    // 水吧的菜只刷手牌也能点（餐厅的要选桌），下单的请求发得出去
    const DRINK = SYN_DISH;
    await mockMenu(page, [DRINK, OFF_DISH]);
    await page.route('**/api/dining/orders', (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: {
            code: 'DISH_NOT_ON_SALE',
            message: '「合成葱油面」现在不在售卖时段（07:00–10:00），到点自动停售，请换一道菜',
            details: { itemId: DRINK.id, saleWindows: [{ start: 420, end: 600 }] },
          },
        },
      }),
    );
    await openDesk(page);
    await chooseGuest(page, tag!.code);

    // 两段字挨着敲：按人手的快慢（150 毫秒一个字），不然连起来像读卡器打的一串
    await page.keyboard.type('hczc', { delay: 150 });
    const hint = page.getByTestId('dish-off-sale-hint');
    await expect(hint).toContainText('「合成早茶」现在不在出餐时间（07:00–10:00 供应）');
    await expect(hint.getByTestId('dish-manage-link')).toHaveAttribute('href', new RegExp(`dish=${OFF_DISH.id}&.*back=`));
    await page.getByTestId('order-input').fill('');
    await expect(hint).toHaveCount(0);

    await page.keyboard.type(SYN_INITIALS, { delay: 150 });
    await page.keyboard.press('Enter');
    const line = page.getByTestId('cart-0');
    await expect(line).toContainText(DRINK.name);
    await page.getByTestId('order-go').click();
    const refused = page.getByTestId('order-cart').getByRole('alert').filter({ hasText: '不在售卖时段' });
    await expect(refused).toBeVisible();
    await refused.getByTestId('dish-manage-link').click();
    await expect(page).toHaveURL(new RegExp(`/admin/dining/dishes\\?dish=${DRINK.id}&`));
    await page.getByTestId('dishes-jump-back').click();
    await expect(page.getByTestId('order-desk')).toBeVisible();
    await expect(line).toContainText(DRINK.name);
  });
});

test.describe('前端线 · 点单（新版）· 下单', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、点单的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('自己发一张牌、建一道专用菜 → 敲牌号 → 敲首字母加菜：餐厅的菜先问坐哪桌（Esc 不加）→ 敲桌号换到桌上、菜加上 → 下单 → F8 在点菜单里看到这道菜（未上）', async ({ page }) => {
    const owner = await ownerApi();
    let visitId: number | null = null;
    let itemId: number | null = null;
    const TABLE = 'E2E前端线点单桌';
    let tableOpened = false;
    try {
      // 准备（店主，接口）：专用档口上的专用菜（菜品管理里没有就建、下架的重新上架），归在餐厅 · 餐饮
      let admin = await send<DiningAdmin>(owner, 'get', '/api/admin/dining');
      const oldStation = admin.stations.find((s) => s.name === DISH.station);
      if (!oldStation) admin = await send<DiningAdmin>(owner, 'post', '/api/admin/dining/stations', { name: DISH.station });
      else if (!oldStation.active) admin = await send<DiningAdmin>(owner, 'put', `/api/admin/dining/stations/${oldStation.id}`, { name: DISH.station, sortOrder: oldStation.sortOrder, active: true });
      itemId = await ensureDish(owner, { name: DISH.name, category: DISH.category, price: DISH.price, slot: DISH.slot, stationId: admin.stations.find((s) => s.name === DISH.station)!.id });
      // 一张专用桌开好台（店主，接口）：餐厅的菜要先开台、在桌上点（菜品 SKU 表第 2 批 SM17）
      const table = await ensureOrderTable(owner, TABLE, { guestLabel: 'E2E 前端线点单桌' });
      tableOpened = true;

      // 前台：一张空闲的牌发给「E2E 前端线点单」（接口）
      await login(page, 'xiaozhou');
      const tag = await freeTag(page);
      expect(tag, '有空闲的男宾普通柜').not.toBeNull();
      const res = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 前端线点单' }] } });
      expect(res.ok(), await res.text()).toBe(true);
      visitId = ((await res.json()) as { visits: { id: number }[] }).visits[0]!.id;

      // 敲牌号回车选中客人；敲首字母搜到专用菜，回车加进这一单
      await openDesk(page);
      await chooseGuest(page, tag!);
      await expect(page.getByTestId('order-target')).toContainText('E2E 前端线点单');
      await page.keyboard.type(DISH.initials, { delay: 40 });
      await expect(page.getByTestId('order-groups')).toContainText(`正在搜「${DISH.initials}」`);
      await expect(page.getByTestId(`dish-${itemId}`)).toBeVisible();
      await expect(page.getByTestId('order-dishes').getByRole('button')).toHaveCount(1);
      // 餐厅的菜只刷手牌下不了单（SM17）：加的时候就问客人坐哪桌（试营业前排查，2026-12-31；原来加得进去、提交才被拒）；按 Esc 这道不加，还是这位客人
      await expect(page.getByTestId('order-no-seat')).toBeVisible();
      await page.keyboard.press('Enter');
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText('客人坐哪桌');
      await expect(ask).toContainText(`「${DISH.name}」是餐厅的菜，手牌 ${tag} 还没有开台`);
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId('cart-0')).toHaveCount(0);
      await expect(page.getByTestId('order-target')).toContainText(`手牌 ${tag}`);

      // 再加一次，敲桌号回车：换到那张桌、这道菜跟着加上；回车下单记到这桌，全程没有弹窗；这一单和桌都清空，等下一位
      await page.getByTestId(`dish-${itemId}`).click();
      await expect(ask).toContainText('客人坐哪桌');
      await page.keyboard.type(TABLE, { delay: 40 });
      await expect(page.getByTestId('order-input')).toHaveValue(TABLE);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('order-target')).toContainText(`桌 ${TABLE}`);
      await expect(page.getByTestId('cart-0')).toContainText(DISH.name);
      await expect(page.getByTestId('cart-0')).toContainText('× 1');
      expect((await getJson<{ lines: unknown[] }>(page, `/api/frontdesk/visits/${visitId}`)).lines).toEqual([]);
      await expect(page.getByTestId('order-go')).toContainText(`下单 1 道 · ${formatYuan(DISH.price)} · 记到桌 ${TABLE}`);
      await page.getByTestId('order-input').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByText(`已下单 1 道，记到桌 ${TABLE}`)).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('order-target')).toHaveCount(0);
      await expect(page.getByTestId('cart-0')).toHaveCount(0);
      await expect(page.getByTestId('order-go')).toContainText('先感应手牌');
      // 库里：这桌的账上多了这一道餐饮
      const lines = (await getJson<{ lines: { name: string; status: string; source: string; amount: number }[] }>(page, `/api/dining/tables/sessions/${table.sessionId}`)).lines;
      expect(lines.map((l) => [l.name, l.status, l.source, l.amount])).toEqual([[DISH.name, 'active', 'dining', DISH.price]]);

      // F8 点菜单：先问看谁的，敲桌号回车；点菜单盖在左边菜单的位置，这道菜在、还没上
      await page.keyboard.press('F8');
      await expect(page.getByTestId('ask-panel')).toContainText('看谁的点菜单');
      await page.keyboard.type(TABLE, { delay: 40 });
      await expect(page.getByTestId('order-input')).toHaveValue(TABLE);
      await page.keyboard.press('Enter');
      const sheet = page.getByTestId('order-sheet');
      await expect(sheet).toContainText(`点菜单 · 桌 ${TABLE}`);
      await expect(sheet).toContainText('一共 1 份 · 没上 1 份');
      await expect(sheet).toContainText(formatYuan(DISH.price));
      await expect(sheet.getByTestId('sheet-0')).toContainText(DISH.name);
      await expect(sheet.getByTestId('sheet-0')).toContainText('未上');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      await expect(page.getByTestId('order-dishes')).toBeVisible();

      // 这张桌撤了台：问桌号时去桌台页开台，问的这一道跟着留下；开好台从那一桌回来，它还在单里、点给那张桌（2027-01-01：原来回来单里是空的）
      await closeOrderTable(owner, TABLE);
      await openDesk(page);
      await chooseGuest(page, tag!);
      await page.getByTestId(`dish-${itemId}`).click();
      await expect(ask).toContainText('客人坐哪桌');
      await page.keyboard.type(TABLE, { delay: 40 });
      await expect(page.getByTestId('order-input')).toHaveValue(TABLE);
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('这张桌还没开台');
      await expect(ask).toContainText(`「${DISH.name}」先留着`);
      await ask.getByRole('button', { name: /去桌台页/ }).click();
      await expect(page).toHaveURL(/\/crm\/dining\/tables\?pick=\d+&tag=/);
      const again = await ensureOrderTable(owner, TABLE, { guestLabel: 'E2E 前端线点单桌' });
      await page.goto(`${NEW_URL}?table=${again.sessionId}`);
      await expect(page.getByTestId('order-target')).toContainText(`桌 ${TABLE}`);
      await expect(page.getByTestId('cart-0')).toContainText(DISH.name);
      await expect(page.getByTestId('order-go')).toContainText(`下单 1 道 · ${formatYuan(DISH.price)} · 记到桌 ${TABLE}`);
    } finally {
      // 收尾（店主，接口；不拦住前面真正的失败）：点的菜退掉、撤台、这张牌撤销；专用菜从档口上拿下来并下架、档口停用，菜单里不留
      if (tableOpened) await closeOrderTable(owner, TABLE);
      if (visitId !== null) {
        const v = await owner.get(`/api/frontdesk/visits/${visitId}`);
        const left = v.ok() ? ((await v.json()) as { status: string; lines: { id: number; status: string }[] }) : null;
        if (left?.status === 'open') {
          for (const l of left.lines.filter((x) => x.status === 'active')) await owner.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：收尾' } });
          await owner.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：前端线点单收尾' } });
        }
      }
      // 收尾不盖住用例本身的失败：下架不成功的不再报
      if (itemId !== null) await offDish(owner, itemId).catch(() => undefined);
      const admin = await owner.get('/api/admin/dining');
      const station = admin.ok() ? ((await admin.json()) as DiningAdmin).stations.find((s) => s.name === DISH.station) : undefined;
      if (station?.active) await owner.put(`/api/admin/dining/stations/${station.id}`, { data: { name: station.name, sortOrder: station.sortOrder, active: false } });
      await owner.dispose();
    }
  });
});

test.describe('前端线 · 点单（新版）· 临时项目下单', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会开台、点单的流程只在门店电脑尺寸执行一次');

  test('只刷手牌按 F6 送餐厅档口：先问坐哪桌，Esc 不加；前台开着的桌上按 F6 加两份临时项目 → 回车下单 → 记到这桌、金额对得上，F8 点菜单里看得到', async ({ page }) => {
    const owner = await ownerApi();
    const TABLE = 'E2E前端线临时项目桌';
    const NAME = 'E2E 加一份米饭';
    /** 专用的餐厅档口：没有就建、停用的启用，结束时停用（演示库里默认一个档口都没有） */
    const STATION = 'E2E 临时项目档口';
    let opened = false;
    let visitId: number | null = null;
    try {
      let admin = await send<DiningAdmin>(owner, 'get', '/api/admin/dining');
      const old = admin.stations.find((s) => s.name === STATION);
      if (!old) admin = await send<DiningAdmin>(owner, 'post', '/api/admin/dining/stations', { name: STATION });
      else if (!old.active) admin = await send<DiningAdmin>(owner, 'put', `/api/admin/dining/stations/${old.id}`, { name: STATION, sortOrder: old.sortOrder, active: true });
      const station = admin.stations.find((s) => s.name === STATION)!;
      // 只列这一个档口：并着跑的别的用例也在建档口，不受它们影响
      await page.route('**/api/dining/menu', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...((await response.json()) as DiningMenu), stations: [{ id: station.id, name: STATION, outlet: 'restaurant' }] } });
      });
      const table = await ensureOrderTable(owner, TABLE, { guestLabel: 'E2E 前端线临时项目' });
      opened = true;
      await login(page, 'xiaozhou');
      const tag = await freeTag(page);
      expect(tag, '有空闲的男宾普通柜').not.toBeNull();
      const guest = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 前端线临时项目' }] } });
      expect(guest.ok(), await guest.text()).toBe(true);
      visitId = ((await guest.json()) as { visits: { id: number }[] }).visits[0]!.id;
      await openDesk(page);
      await page.getByTestId('order-outlets').getByRole('tab', { name: '餐厅' }).click();
      const input = page.getByTestId('order-input');
      const ask = page.getByTestId('ask-panel');

      // 只刷手牌、还没开台：和餐厅的菜一样先问坐哪桌（下单时没有桌服务端不收，SM17）；按 Esc 不加，还是这位客人
      await chooseGuest(page, tag!);
      await page.keyboard.press('F6');
      await expect(ask).toContainText('临时项目');
      await input.fill(`${NAME} 3 x2`);
      await input.press('Enter');
      await expect(ask).toContainText('客人坐哪桌');
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId('cart-0')).toHaveCount(0);
      await expect(page.getByTestId('order-target')).toContainText(`手牌 ${tag}`);

      await input.fill(TABLE);
      await input.press('Enter');
      await expect(page.getByTestId('order-target')).toContainText(`桌 ${TABLE}`);

      await page.keyboard.press('F6');
      await expect(ask).toContainText('临时项目');
      await input.fill(`${NAME} 3 x2`);
      await input.press('Enter');
      // 只有一个档口：不问送到哪个，直接加上
      await expect(page.getByTestId('cart-0')).toContainText(NAME);
      await expect(page.getByTestId('cart-0')).toContainText(`临时项目 · ${STATION}`);
      await expect(page.getByTestId('order-go')).toContainText(`下单 1 道 · ${formatYuan(600)} · 记到桌 ${TABLE}`);
      await page.getByTestId('order-go').click();
      await expect(page.getByText(`已下单 1 道，记到桌 ${TABLE}`)).toBeVisible({ timeout: 30_000 });

      const { lines } = await getJson<{ lines: { name: string; status: string; source: string; quantity: number; amount: number }[] }>(page, `/api/dining/tables/sessions/${table.sessionId}`);
      expect(lines.map((l) => [l.name, l.status, l.source, l.quantity, l.amount])).toEqual([[NAME, 'active', 'dining', 2, 600]]);

      await page.keyboard.press('F8');
      await expect(ask).toContainText('看谁的点菜单');
      await input.fill(TABLE);
      await input.press('Enter');
      const sheet = page.getByTestId('order-sheet');
      await expect(sheet.getByTestId('sheet-0')).toContainText(NAME);
      await expect(sheet).toContainText('一共 2 份 · 没上 2 份');
    } finally {
      if (opened) await closeOrderTable(owner, TABLE);
      if (visitId !== null) await owner.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：前端线临时项目收尾' } });
      const admin = await owner.get('/api/admin/dining');
      const station = admin.ok() ? ((await admin.json()) as DiningAdmin).stations.find((s) => s.name === STATION) : undefined;
      if (station?.active) await owner.put(`/api/admin/dining/stations/${station.id}`, { data: { name: station.name, sortOrder: station.sortOrder, active: false } });
      await owner.dispose();
    }
  });
});

// 店主 2027-01-02（docs/EMENU_BUFFET_DRINKS.md 第 6 节，MX6、MX14）：自助桌上的酒水照原价记客人手牌，按手牌点酒水不用选桌
test.describe('前端线 · 点单（新版）· 自助桌与酒水另收费', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会开台、点单的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);
  const AREA = 'E2E 点单自助区';
  const TABLE = 'E2E自助点单桌';
  const STATION = 'E2E 自助点单档口';
  const FOOD = { name: 'E2E 自助炒时蔬', price: 2600, category: 'E2E 自助', slot: 'restaurant:餐饮' };
  const BEER = { name: 'E2E 自助瓶装啤酒', price: 1800, category: 'E2E 自助酒水', slot: 'restaurant:酒水' };
  let owner: APIRequestContext;
  let restoreRules: (() => Promise<void>) | null = null;
  let guest: TagGuest | null = null;
  let food = 0;
  let beer = 0;

  test.beforeEach(async () => {
    owner = await ownerApi();
    restoreRules = await patchDining(owner, { tablesEnabled: true });
    await placeTables(owner, AREA, [TABLE], true);
    const stationId = await ensureStation(owner, STATION);
    food = await ensureDish(owner, { ...FOOD, stationId });
    beer = await ensureDish(owner, { ...BEER, stationId });
    guest = (await checkinGuests(owner, 1, 'E2E 自助酒水'))[0]!;
  });
  test.afterEach(async () => {
    // 按尺寸跳过的用例不跑上面那一步，这一步照样会来：什么都没建，不用收
    if (!restoreRules) return;
    await clearPlace(owner, AREA, [TABLE]);
    if (guest) await cancelGuest(owner, guest);
    guest = null;
    await offDish(owner, FOOD.name);
    await offDish(owner, BEER.name);
    await offStation(owner, STATION);
    await restoreRules?.();
    restoreRules = null;
    await owner.dispose();
  });

  test('自助桌一单里有菜有酒水：下单键写「自助 ¥0 · 酒水 ¥36.00」，先问记到哪张手牌（Esc 不下），答了才下，带酒水合计，拆成桌上 ¥0 与手牌两张账', async ({ page }) => {
    const g = guest!;
    await send(owner, 'post', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: (await tileOf(owner, TABLE)).id, guests: 2 });
    await login(page, 'xiaozhou');
    const bodies: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/api\/dining\/tables\/sessions\/\d+\/orders$/.test(new URL(r.url()).pathname)) bodies.push(r.postDataJSON() as Record<string, unknown>);
    });
    await openDesk(page);
    const input = page.getByTestId('order-input');
    await input.fill(TABLE);
    await input.press('Enter');
    await expect(page.getByTestId('order-target')).toContainText(`桌 ${TABLE}`);
    await page.getByTestId('order-outlets').getByRole('tab', { name: '餐厅' }).click();
    await page.getByTestId(`dish-${food}`).click();
    const go = page.getByTestId('order-go');
    // 只有菜：不收钱、不问手牌
    await expect(go).toContainText('下单 1 道 · 自助 ¥0');
    await expect(go).not.toContainText('酒水');
    await expect(page.getByTestId('cart-0')).toContainText('自助 ¥0');
    await page.getByTestId(`dish-${beer}`).click();
    await page.getByTestId(`dish-${beer}`).click();
    await expect(go).toContainText('下单 2 道 · 自助 ¥0 · 酒水 ¥36.00 记手牌');
    await expect(page.getByTestId('cart-1')).toContainText(BEER.name);
    await expect(page.getByTestId('cart-1')).not.toContainText('自助 ¥0');

    // 没答记到哪张手牌：不下单，菜篮还在
    const ask = page.getByTestId('ask-panel');
    await go.click();
    await expect(ask).toContainText('酒水记到哪张手牌');
    await expect(ask).toContainText('2 份 ¥36.00');
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(page.getByTestId('cart-1')).toBeVisible();
    expect(bodies).toEqual([]);

    await go.click();
    await expect(ask).toContainText('酒水记到哪张手牌');
    await input.fill(g.tag);
    await input.press('Enter');
    await expect(page.getByText(`自助菜品记到桌 ${TABLE}（¥0），酒水 ¥36.00 记到手牌 ${g.tag}（送桌 ${TABLE}）`)).toBeVisible({ timeout: 30_000 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ visitId: g.visitId, tagCode: g.tag, expectedTotal: FOOD.price + 2 * BEER.price, expectedPaid: 2 * BEER.price });
    await expect(page.getByTestId('cart-0')).toHaveCount(0);

    const session = await sessionAt(owner, TABLE);
    expect(session.amount).toBe(0);
    expect(session.lines.map((l) => [l.name, l.quantity, l.amount, l.discount?.finalAmount])).toEqual([[FOOD.name, 1, FOOD.price, 0]]);
    const tagLines = (await visitOf(owner, g)).lines.filter((l) => l.status === 'active');
    expect(tagLines.map((l) => [l.name, l.quantity, l.discount?.finalAmount ?? l.amount])).toEqual([[BEER.name, 2, 3600]]);
  });

  test('前台按手牌点餐厅的酒水：不问坐哪桌，照价挂手牌；写了送到哪张自助桌的，出品单写那张桌', async ({ page }) => {
    const g = guest!;
    await login(page, 'xiaozhou');
    await openDesk(page);
    await chooseGuest(page, g.tag);
    await page.getByTestId('order-outlets').getByRole('tab', { name: '餐厅' }).click();
    const ask = page.getByTestId('ask-panel');
    const go = page.getByTestId('order-go');
    await page.getByTestId(`dish-${beer}`).click();
    await expect(page.getByTestId('cart-0')).toContainText(BEER.name);
    await expect(ask).toHaveCount(0);
    await expect(go).toContainText(`下单 1 道 · ${formatYuan(BEER.price)} · 挂手牌 ${g.tag}`);
    await go.click();
    await expect(page.getByText(`已下单 1 道，挂到手牌 ${g.tag}`)).toBeVisible({ timeout: 30_000 });

    // 再来一单，写送到自助桌：记的还是这张手牌，出品单写桌名
    await expect(page.getByTestId('order-target')).toHaveCount(0);
    await chooseGuest(page, g.tag);
    await page.getByTestId(`dish-${beer}`).click();
    await page.getByTestId('order-deliver').click();
    await expect(ask).toContainText('酒水送到哪桌');
    await page.getByTestId('order-input').fill(TABLE);
    await page.getByTestId('order-input').press('Enter');
    await expect(page.getByTestId('order-deliver')).toContainText(`酒水送到桌 ${TABLE}`);
    await go.click();
    await expect(page.getByText(`已下单 1 道，挂到手牌 ${g.tag} · 桌 ${TABLE}`)).toBeVisible({ timeout: 30_000 });
    const lines = (await visitOf(owner, g)).lines.filter((l) => l.status === 'active');
    expect(lines.map((l) => [l.name, l.quantity, l.amount])).toEqual([
      [BEER.name, 1, BEER.price],
      [BEER.name, 1, BEER.price],
    ]);
    const kitchen = (await getJson<KitchenBoard>(page, '/api/kitchen')).items.filter((k) => k.visitId === g.visitId);
    expect(kitchen.map((k) => k.deliverTo).sort()).toEqual(['', TABLE]);
  });
});

/** 键盘式读卡器：很快打出芯片号再回车（delay 8 是一般的读卡器，80 是慢的）。人手敲完字到滴卡之间总要停一会儿（拿卡、靠近读卡器） */
async function swipeCard(page: Page, uid: string, delay: number) {
  await page.waitForTimeout(400);
  await swipe(page, uid, delay);
}

test.describe('前端线 · 点单（新版）· 刷卡', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、绑芯片号的流程只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('滴卡 = 敲牌号：滴在店牌选中、再滴「本次已刷」、敲着菜名滴卡框里不留卡号、慢读卡器滴别的牌问换人、空牌和没绑的卡写原因、改份数时不读、「挂到哪张手牌」里滴卡就是答了（合成的菜，不下单）', async ({
    page,
  }) => {
    const owner = await ownerApi();
    await login(page, 'linlan');
    // 准备（店主，接口）：三张空闲男宾牌各绑一个芯片号（E2EC4 开头，每次随机），A、B 各自登记进店，C 留空着；还有一个没绑的芯片号
    const free = (await boardTags(page))
      .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit && /^[A-Z]+\d+$/.test(t.code))
      .map((t) => t.code)
      .sort();
    // 从四分之一处挑：和完整流程挑的中间那张、收银台刷卡挑的四分之三处、写死牌号的前几张都不撞
    const at = Math.floor(free.length / 4);
    const [a, b, c] = free.slice(at, at + 3);
    test.skip(!c, '空闲的男宾普通柜不够三张');
    const pool = await send<{ id: number; code: string }[]>(owner, 'get', '/api/frontdesk/tags');
    const idOf = (code: string) => pool.find((t) => t.code === code)!.id;
    const uid = () => `E2EC4${randomUUID().replace(/-/g, '').slice(0, 5).toUpperCase()}`;
    const cards: Record<string, string> = { [a!]: uid(), [b!]: uid(), [c!]: uid() };
    const unbound = uid();
    const visits: number[] = [];
    try {
      for (const code of [a!, b!, c!]) await send(owner, 'put', `/api/frontdesk/tags/${idOf(code)}/card`, { cardUid: cards[code] });
      for (const code of [a!, b!]) {
        const r = await send<{ visits: { id: number }[] }>(owner, 'post', '/api/frontdesk/checkins', {
          clientKey: randomUUID(),
          guests: [{ tagCode: code, zone: 'male', guestLabel: 'E2E 前端线点单刷卡' }],
        });
        visits.push(r.visits[0]!.id);
      }
      await mockMenu(page);
      const writes = watchWrites(page);
      await openSynDesk(page);
      const input = page.getByTestId('order-input');
      const target = page.getByTestId('order-target');
      const ask = page.getByTestId('ask-panel');

      // 快的读卡器滴 A：选中 A（等于敲了牌号回车），读卡器打的字不留在框里，回车没跑「没找到」
      await swipeCard(page, cards[a!]!, 8);
      await expect(target).toContainText(`手牌 ${a}`);
      await expect(input).toHaveValue('');
      await expect(page.getByText('没找到「')).toHaveCount(0);

      // 再滴 A：点给的就是它，提示「本次已刷」，不再读
      await swipeCard(page, cards[a!]!, 8);
      await expect(page.getByText(`${a} 本次已刷`).first()).toBeVisible();

      // 敲着菜名和份数时滴卡：卡号不进框、不当份数，读卡器的回车不加菜；之后人按回车照样加 2 份
      await page.keyboard.type(`${SYN_INITIALS} 2`, { delay: 150 });
      await swipeCard(page, cards[a!]!, 8);
      await expect(page.getByText(`${a} 本次已刷`).first()).toBeVisible();
      await expect(input).toHaveValue(`${SYN_INITIALS} 2`);
      await expect(page.getByTestId('cart-0')).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('cart-0')).toContainText('× 2');

      // 慢的读卡器滴 B：单里有菜，照敲牌号的规矩问换不换人；按 3 马上回车（人手按得快）还是「不换」，不是回车选了高亮的第一项
      await swipeCard(page, cards[b!]!, 80);
      await expect(ask).toContainText('换人');
      await expect(input).toHaveValue('');
      await page.keyboard.press('3');
      await page.keyboard.press('Enter');
      await expect(ask).toHaveCount(0);
      await expect(target).toContainText(`手牌 ${a}`);
      await expect(page.getByTestId('cart-0')).toContainText('× 2');
      // 刚按了不换，马上再滴 B：B 没点上，不算「本次已刷」，照样再问；Esc 不换
      await swipeCard(page, cards[b!]!, 8);
      await expect(ask).toContainText('换人');
      await expect(page.getByText(`${b} 本次已刷`)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      await expect(target).toContainText(`手牌 ${a}`);

      // 空着的 C：不能点单，写原因；没绑手牌的卡：提示去手牌池绑定
      await swipeCard(page, cards[c!]!, 8);
      await expect(page.getByText(`手牌 ${c} 现在没有在店的客人，不能点单`).first()).toBeVisible();
      await swipeCard(page, unbound, 80);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      await expect(target).toContainText(`手牌 ${a}`);

      // 改份数时滴卡：不读，卡号不当份数
      await page.keyboard.press('*');
      await expect(ask).toContainText('改份数');
      await swipeCard(page, cards[b!]!, 8);
      await expect(page.getByText('正在「改份数」：刷卡没有读').first()).toBeVisible();
      await expect(input).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('cart-0')).toContainText('× 2');

      // 清空、放下 A；还没选人先敲菜名回车 → 就地问「挂到哪张手牌」→ 慢的读卡器滴 B 就是答了 B，菜照样加上
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(target).toHaveCount(0);
      await page.keyboard.type(SYN_INITIALS, { delay: 150 });
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('挂到哪张手牌');
      // 先滴空着的 C：写原因，问句还开着，可以换一张再刷
      await swipeCard(page, cards[c!]!, 8);
      await expect(page.getByText(`手牌 ${c} 现在没有在店的客人，不能点单`).first()).toBeVisible();
      await expect(ask).toContainText('挂到哪张手牌');
      await swipeCard(page, cards[b!]!, 80);
      await expect(target).toContainText(`手牌 ${b}`);
      await expect(page.getByTestId('cart-0')).toContainText(SYN_DISH.name);
      await expect(input).toHaveValue('');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      expect(writes).toEqual([]);
    } finally {
      // 收尾（店主，接口）：两次来访撤销（没下单、不碰钱箱），三张牌解绑
      for (const id of visits) {
        const res = await owner.get(`/api/frontdesk/visits/${id}`);
        const left = res.ok() ? ((await res.json()) as { status: string }) : null;
        if (left?.status === 'open') await owner.post(`/api/frontdesk/visits/${id}/cancel`, { data: { reason: 'E2E：前端线点单刷卡收尾' } });
      }
      for (const code of [a, b, c]) if (code) await owner.put(`/api/frontdesk/tags/${idOf(code)}/card`, { data: { cardUid: null } });
      await owner.dispose();
      // 撤单和解绑会刷新菜单。等 mockMenu 读完在途回包，再由测试框架关闭页面。
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
});

test.describe('前端线 · 点单（新版）· 照旧版补的（8.3.24）', () => {
  test('常用口味点一下加上、再点去掉；菜篮标题行点两下清空；离开再回来菜篮还在，地址带了别的客人不放回（合成的菜，只读）', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await mockMenu(page);
    const writes = watchWrites(page);
    await openDesk(page);
    await chooseGuest(page, tag!.code);
    await page.keyboard.type(SYN_INITIALS, { delay: 40 });
    await expect(page.getByTestId('order-groups')).toContainText(`正在搜「${SYN_INITIALS}」`);
    await page.keyboard.press('Enter');
    const line = page.getByTestId('cart-0');
    await expect(line).toContainText(SYN_DISH.name);

    // 常用口味（照旧版那一排）：点一下加上，用「，」连起来；再点一下去掉
    const notes = page.getByTestId('order-quick-notes');
    await notes.getByRole('button', { name: '少辣', exact: true }).click();
    await expect(line).toContainText('少辣');
    await expect(notes.getByRole('button', { name: '少辣', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await notes.getByRole('button', { name: '不要葱', exact: true }).click();
    await expect(line).toContainText('少辣，不要葱');
    await notes.getByRole('button', { name: '少辣', exact: true }).click();
    await expect(line).not.toContainText('少辣');
    await expect(line).toContainText('不要葱');

    // 离开再回来：点页签去厨房出品再点回来（点单页卸下了），菜篮、点给谁都放回来（核对过还是这位客人）；刷新也一样
    await page.getByTestId('dining-tab-kitchen').click();
    await expect(page.getByTestId('kitchen-desk')).toBeVisible();
    await expect(page.getByTestId('order-desk')).toHaveCount(0);
    await page.getByTestId('dining-tab-order').click();
    await expect(page.getByTestId('order-desk')).toBeVisible();
    await expect(page.getByText(`上次没下单的 1 份放回来了（手牌 ${tag!.code}）`).first()).toBeVisible();
    await expect(page.getByTestId('order-target')).toContainText(`手牌 ${tag!.code}`);
    await expect(line).toContainText('不要葱');
    await page.reload();
    await expect(page.getByTestId('order-target')).toContainText(`手牌 ${tag!.code}`);
    await expect(line).toContainText(SYN_DISH.name);

    // 菜篮标题行「清空」：第一下只提示，第二下才清
    const clear = page.getByTestId('order-clear');
    await clear.click();
    await expect(clear).toHaveText('再点一下清空');
    await expect(line).toBeVisible();
    await clear.click();
    await expect(page.getByText('菜篮清空了，没有下单').first()).toBeVisible();
    await expect(line).toHaveCount(0);
    await expect(clear).toHaveCount(0);

    // 地址带了别的客人（从房态带过来的）：记着的菜篮不放回，写清为什么
    await page.keyboard.type(SYN_INITIALS, { delay: 40 });
    await expect(page.getByTestId('order-groups')).toContainText(`正在搜「${SYN_INITIALS}」`);
    await page.keyboard.press('Enter');
    await expect(line).toContainText(SYN_DISH.name);
    await page.goto(`${NEW_URL}?tag=Z9999`);
    await expect(page.getByText(`上次没下单的 1 份没放回（手牌 ${tag!.code}）`).first()).toBeVisible();
    await expect(line).toHaveCount(0);
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('下单途中换了页签（点单页卸下了），下单成了以后回来：菜篮不放回、不能当成没下单再下一次（下单拦在浏览器里，不进库）', async ({ page }) => {
    // Codex 审查 b2fdde2：原来只有点单页挂着时才清记着的菜篮，卸下以后成了没人清，回来放回、再按一次就换了编号又记一次账
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const guest = await getJson<unknown>(page, `/api/dining/guest?tag=${encodeURIComponent(tag!.code)}`);
    await mockMenu(page);
    const writes = watchWrites(page);
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route('**/api/dining/orders', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await held;
      await route.fulfill({ json: guest });
    });
    await openDesk(page);
    await chooseGuest(page, tag!.code);
    await page.keyboard.type(SYN_INITIALS, { delay: 40 });
    await expect(page.getByTestId('order-groups')).toContainText(`正在搜「${SYN_INITIALS}」`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('cart-0')).toContainText(SYN_DISH.name);
    // 先离开再回来一次：菜篮记下了（下面才看得出来下单以后删掉了）
    await page.getByTestId('dining-tab-kitchen').click();
    await page.getByTestId('dining-tab-order').click();
    await expect(page.getByTestId('cart-0')).toContainText(SYN_DISH.name);

    const posted = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/dining/orders');
    await page.getByTestId('order-go').click();
    await posted;
    // 下单还没回来就点去厨房出品：点单页卸下了
    await page.getByTestId('dining-tab-kitchen').click();
    await expect(page.getByTestId('kitchen-desk')).toBeVisible();
    await expect(page.getByTestId('order-desk')).toHaveCount(0);
    const answered = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/dining/orders');
    release();
    await answered;
    // 下单成了（结果待确认的本机记录也删了）：回到点单，菜篮是空的，不提示「上次没下单的…放回来了」
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem('yuzu.frontdeskPending.v1') ?? '')).not.toContain('/api/dining/orders');
    await page.getByTestId('dining-tab-order').click();
    await expect(page.getByTestId('order-desk')).toBeVisible();
    await expect(page.getByTestId('order-outlets').getByRole('tab').first()).toBeVisible();
    await expect(page.getByTestId('cart-0')).toHaveCount(0);
    await expect(page.getByText(/上次没下单的 \d+ 份放回来了/)).toHaveCount(0);
    expect(await page.evaluate(() => window.sessionStorage.getItem('yuzu.frontline.order.cart'))).toBeNull();
    await page.unroute('**/api/dining/orders');
    expect(writes).toEqual(['POST /api/dining/orders']);
  });

  test('商米 V3 360×800：F6–F9 排出来，点「整单备注」「点菜单」；点菜单里点一行，下面点上菜、催菜、退菜（拦在浏览器里，不进库）', async ({ browser, baseURL }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开 360×800 的触屏窗口，只在门店电脑这一组跑一次');
    const { ctx, page } = await openDevice(browser, baseURL!, DEVICES[3]);
    try {
      const tag = await inStoreTag(page);
      test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
      const at = new Date().toISOString();
      const ln = (billLineId: number, name: string, state: 'done' | 'cooking'): DiningReceiptLine => ({
        billLineId,
        name,
        outlet: 'restaurant',
        group: '餐饮',
        quantity: 1,
        unitPrice: 2800,
        amount: 2800,
        note: '',
        parts: [],
        kitchenStatus: state,
        state,
      });
      const receipt: DiningReceipt = {
        kind: 'tag',
        id: tag!.visit!.id,
        title: tag!.code,
        zone: '',
        guest: 'E2E 合成',
        guests: null,
        openedAt: at,
        closed: false,
        serverTime: at,
        trackServed: true,
        orders: [
          {
            seq: 1,
            orderNo: 'CD-E2E',
            postedAt: at,
            postedByName: '林岚',
            orderNote: '',
            deliverRoom: '',
            pickup: null,
            lines: [ln(990_901, '合成出餐菜', 'done'), ln(990_902, '合成在做菜', 'cooking')],
          },
        ],
        totals: { quantity: 2, served: 0, waiting: 2, voided: 0, amount: 5600 },
      };
      const dishOf = (id: number, billLineId: number, name: string, status: 'done' | 'cooking'): PendingDish => ({
        id,
        billLineId,
        itemId: SYN_DISH.id,
        name,
        quantity: 1,
        note: '',
        status,
        rushCount: 0,
        createdAt: at,
        amount: 2800,
        postedBy: 1,
        postedAt: at,
      });
      const pending = [dishOf(990_911, 990_901, '合成出餐菜', 'done'), dishOf(990_912, 990_902, '合成在做菜', 'cooking')];
      await page.route(/\/api\/dining\/receipt\?/, (route) => route.fulfill({ json: receipt }));
      await page.route(/\/api\/dining\/guest\?/, async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: res.ok() ? { ...((await res.json()) as object), pending } : await res.json() });
      });
      const posted: { url: string; body: unknown }[] = [];
      await page.route(/\/api\/(kitchen\/items\/\d+\/serve|dining\/items\/\d+\/rush)$/, async (route) => {
        posted.push({ url: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
        await route.fulfill({ json: { ok: true } });
      });
      await openDesk(page);
      await chooseGuest(page, tag!.code);
      const fkeys = page.getByTestId('order-fkeys');
      await expect(fkeys).toBeVisible();
      // 整单备注：点 F9 就地问（窄屏也点得到）
      await fkeys.getByRole('button', { name: /F9/ }).tap();
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText('整单备注');
      await page.getByTestId('order-input').fill('一起上');
      await page.getByTestId('order-input').press('Enter');
      await expect(page.getByTestId('order-lines')).toContainText('整单备注：一起上');
      // 点菜单：点 F8，点第一行，下面点「上菜」（出餐了的）；第二行没出餐，只有「催菜」「退菜」
      await fkeys.getByRole('button', { name: /F8/ }).tap();
      const sheet = page.getByTestId('order-sheet');
      await expect(sheet).toContainText(`点菜单 · 手牌 ${tag!.code}`);
      await sheet.getByTestId('sheet-0').tap();
      await expect(sheet.getByTestId('sheet-acts')).toHaveCount(1);
      await sheet.getByTestId('sheet-serve').tap();
      await expect(page.getByText('「合成出餐菜」上菜了').first()).toBeVisible();
      await sheet.getByTestId('sheet-1').tap();
      await expect(sheet.getByTestId('sheet-serve')).toHaveCount(0);
      await sheet.getByTestId('sheet-rush').tap();
      await expect(page.getByText('已催「合成在做菜」').first()).toBeVisible();
      expect(posted).toEqual([
        { url: '/api/kitchen/items/990911/serve', body: { from: 'done' } },
        // 催菜带操作编号（#599 Codex 审查）
        { url: '/api/dining/items/990912/rush', body: { clientKey: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) } },
      ]);
      // 退菜：就地问是谁的原因（和 Enter 一样）；这里 Esc 不退
      await sheet.getByTestId('sheet-void').tap();
      await expect(ask).toContainText('是谁的原因');
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      // 标题行点「只看没上的」换看全部，点「关」
      await sheet.getByTestId('sheet-tab').tap();
      await expect(sheet.getByTestId('sheet-tab')).toContainText('看全部');
      await expectFits(page);
      await sheet.getByTestId('sheet-close').tap();
      await expect(sheet).toHaveCount(0);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });
});

test.describe('前端线 · 点单（新版）· 旧版记着的「结果待确认」', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '确认作废会在演示库里登记一笔作废，只在门店电脑尺寸执行一次');

  test('挂账：选到那位客人就是那一笔、先锁着，确认作废以后才能点；桌台点单：横幅带来的桌已经不在用餐中也进来，只处理那一笔', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌');
    await mockMenu(page);
    await openDesk(page);
    // 照旧版点单页 useFrontdeskOp 存的样子（同一个 hook、同一个本机键）：一笔挂账（手牌）、一笔桌台点单（开台号不存在 = 已经不在用餐中了）
    const bill = randomUUID();
    const table = randomUUID();
    const sid = 990_000_001;
    const at = new Date().toISOString();
    const records = [
      {
        key: bill,
        type: 'bill_post',
        url: '/api/dining/orders',
        body: { clientKey: bill, visitId: tag!.visit!.id, lines: [{ itemId: SYN_DISH.id, quantity: 1 }], expectedTotal: SYN_DISH.price },
        visitId: tag!.visit!.id,
        tagCodes: [tag!.code],
        summary: `点单 1 份（手牌 ${tag!.code}）`,
        amount: SYN_DISH.price,
        staffName: '林岚',
        createdAt: at,
      },
      {
        key: table,
        type: 'table_post',
        url: `/api/dining/tables/sessions/${sid}/orders`,
        body: { clientKey: table, lines: [{ itemId: SYN_DISH.id, quantity: 1 }], expectedTotal: SYN_DISH.price },
        visitId: null,
        sessionIds: [sid],
        tagCodes: ['桌 E2E旧版桌'],
        summary: '点单 1 份（桌 E2E旧版桌）',
        amount: SYN_DISH.price,
        staffName: '林岚',
        createdAt: at,
      },
    ];
    await page.evaluate((list) => localStorage.setItem('yuzu.frontdeskPending.v1', JSON.stringify(list)), records);
    await openDesk(page);

    // 挂账：选到这位客人，右边就是那一笔，自动查回一次（没查到）；处理完之前加不了菜、换不了人、Esc 不放下
    await chooseGuest(page, tag!.code);
    const panel = page.getByTestId('order-cart').getByTestId('pending-op');
    await expect(panel).toContainText(`点单 1 份（手牌 ${tag!.code}）`);
    await expect(page.getByTestId('order-cart')).toContainText('暂未查到已生效的结果');
    await page.keyboard.type(SYN_INITIALS, { delay: 40 });
    await expect(page.getByTestId('order-groups')).toContainText(`正在搜「${SYN_INITIALS}」`);
    await page.keyboard.press('Enter');
    await expect(page.getByText('上一笔点单结果待确认').first()).toBeVisible();
    await expect(page.getByTestId('cart-0')).toHaveCount(0);
    // Esc 只清掉敲的字，不放下这位客人
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('order-input')).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('order-target')).toContainText(`手牌 ${tag!.code}`);
    await page.getByTestId('order-cart').getByTestId('pending-abandon').click();
    await expect(panel).toHaveCount(0);
    await page.keyboard.type(SYN_INITIALS, { delay: 40 });
    await expect(page.getByTestId('order-groups')).toContainText(`正在搜「${SYN_INITIALS}」`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('cart-0')).toContainText(SYN_DISH.name);
    await page.getByTestId('order-clear').click();
    await page.getByTestId('order-clear').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('order-target')).toHaveCount(0);

    // 桌台点单：横幅「去处理」带来的 ?table=（这一桌已经不在用餐中）照样点给这一桌，只为那一笔；作废以后也不能另下新单
    await page.goto(`${NEW_URL}?table=${sid}`);
    await expect(page.getByText('这一桌还有一笔点单结果待确认').first()).toBeVisible();
    await expect(page.getByTestId('order-target')).toContainText('桌 E2E旧版桌');
    await expect(page.getByTestId('order-cart').getByTestId('pending-op')).toContainText('点单 1 份（桌 E2E旧版桌）');
    await expect(page.getByTestId('order-go')).toContainText('只处理');
    await page.getByTestId('order-cart').getByTestId('pending-abandon').click();
    await expect(page.getByTestId('order-cart').getByTestId('pending-op')).toHaveCount(0);
    await expect(page.getByTestId('order-go')).toBeDisabled();
    await expect(page.getByTestId('order-go')).toContainText('只处理');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('order-target')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('yuzu.frontdeskPending.v1'))).toBeNull();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  });
});

// 内测复盘（2027-01-01）：按键接着按、看板慢一点回来，动到的不能换成别的菜、别的人
test.describe('前端线 · 点单（新版）· 接着按键不落到别的菜上', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '合成的菜、不进库；只在门店电脑尺寸跑一次');

  type SynRow = { id: number; name: string; state: DiningReceiptLine['state'] };
  /** 这位客人点过的几道菜全是合成的：催、上、退、标记只改这里，不进库。net.delay 是点菜单过多久才回来；posts 记做了什么、做的是哪一道 */
  async function mockSheet(page: Page, rows: SynRow[]) {
    const net = { delay: 0, posts: [] as string[] };
    const at = new Date().toISOString();
    const stateOf = (r: SynRow) => r.state;
    await page.route(/\/api\/dining\/receipt\?/, async (route) => {
      if (net.delay) await new Promise((done) => setTimeout(done, net.delay));
      const lines = rows.map(
        (r): DiningReceiptLine => ({
          billLineId: r.id,
          name: r.name,
          outlet: 'water',
          group: '手作饮料',
          quantity: 1,
          unitPrice: 2800,
          amount: r.state === 'voided' ? 0 : 2800,
          note: '',
          parts: [],
          kitchenStatus: null,
          state: stateOf(r),
        }),
      );
      const receipt: DiningReceipt = {
        kind: 'tag',
        id: 1,
        title: '合成',
        zone: '',
        guest: 'E2E 合成',
        guests: null,
        openedAt: at,
        closed: false,
        serverTime: at,
        trackServed: true,
        orders: [{ seq: 1, orderNo: 'CD-E2E', postedAt: at, postedByName: '林岚', orderNote: '', deliverRoom: '', pickup: null, lines }],
        totals: { quantity: rows.length, served: 0, waiting: rows.length, voided: 0, amount: rows.length * 2800 },
      };
      await route.fulfill({ json: receipt }).catch(() => undefined);
    });
    const status: Partial<Record<SynRow['state'], PendingDish['status']>> = { waiting: 'queued', cooking: 'cooking', done: 'done' };
    await page.route(/\/api\/dining\/guest\?/, async (route) => {
      const res = await route.fetch();
      const pending = rows.flatMap((r): PendingDish[] =>
        status[r.state]
          ? [
              {
                id: r.id,
                billLineId: r.id,
                itemId: SYN_DISH.id,
                name: r.name,
                quantity: 1,
                note: '',
                status: status[r.state]!,
                rushCount: 0,
                createdAt: at,
                amount: 2800,
                postedBy: 1,
                postedAt: at,
              },
            ]
          : [],
      );
      await route.fulfill({ response: res, json: res.ok() ? { ...((await res.json()) as object), pending } : await res.json() });
    });
    await page.route(/\/api\/(kitchen\/items\/\d+\/serve|dining\/items\/\d+\/rush|frontdesk\/lines\/\d+\/void)$/, async (route) => {
      const [, id, act] = /\/(\d+)\/(\w+)$/.exec(new URL(route.request().url()).pathname)!;
      const row = rows.find((r) => r.id === Number(id))!;
      net.posts.push(`${act} ${row.name}`);
      if (act === 'serve') row.state = 'served';
      if (act === 'void') row.state = 'voided';
      await route.fulfill({ json: { ok: true } });
    });
    return net;
  }
  /** 选中一位在店客人（只看，不给他下单），F8 打开他的点菜单 */
  async function openSheetOf(page: Page, code: string) {
    await openDesk(page);
    await chooseGuest(page, code);
    await page.keyboard.press('F8');
    await expect(page.getByTestId('order-sheet')).toContainText(`点菜单 · 手牌 ${code}`);
    await expect(page.getByTestId('sheet-0')).toHaveAttribute('aria-pressed', 'true');
  }
  /** 按住不放：第二下起是系统自动重复的 */
  async function hold(page: Page, key: string, times: number) {
    for (let i = 0; i < times; i++) {
      await page.keyboard.down(key);
      await page.waitForTimeout(40);
    }
    await page.keyboard.up(key);
  }

  test('点菜单里按住回车不放：只问到第一句，不会一路把菜退掉', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await mockMenu(page);
    const net = await mockSheet(page, [
      { id: 990_921, name: '合成甲菜', state: 'waiting' },
      { id: 990_922, name: '合成乙菜', state: 'waiting' },
    ]);
    await openSheetOf(page, tag!.code);
    await hold(page, 'Enter', 8);
    await page.waitForTimeout(400);
    expect(net.posts, '一道都没退').toEqual([]);
    await expect(page.getByTestId('ask-panel')).toContainText('是谁的原因');
  });

  test('搜到菜按住回车不放：只加一份，不会把没点完的单下了', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const guest = await getJson<unknown>(page, `/api/dining/guest?tag=${encodeURIComponent(tag!.code)}`);
    await mockMenu(page);
    await mockSheet(page, []);
    const orders: string[] = [];
    await page.route('**/api/dining/orders', async (route) => {
      orders.push(route.request().method());
      await route.fulfill({ json: guest });
    });
    await openDesk(page);
    await chooseGuest(page, tag!.code);
    await page.keyboard.type(SYN_INITIALS, { delay: 40 });
    await expect(page.getByTestId('order-groups')).toContainText(`正在搜「${SYN_INITIALS}」`);
    await hold(page, 'Enter', 4);
    await page.waitForTimeout(400);
    expect(orders, '没有下单').toEqual([]);
    await expect(page.getByTestId('cart-0')).toContainText('× 1');
  });

  /** 点菜单重取回来了 */
  const reloaded = (page: Page) => page.waitForResponse((r) => r.url().includes('/api/dining/receipt?'));

  test('点菜单：催完马上按 ↓，光标留在刚选的那一道，再催的就是它', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await mockMenu(page);
    const net = await mockSheet(page, [
      { id: 990_921, name: '合成甲菜', state: 'waiting' },
      { id: 990_922, name: '合成乙菜', state: 'waiting' },
    ]);
    await openSheetOf(page, tag!.code);
    net.delay = 800;
    const back = reloaded(page);
    await page.keyboard.press('c');
    await expect.poll(() => net.posts).toEqual(['rush 合成甲菜']);
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('sheet-1')).toHaveAttribute('aria-pressed', 'true');
    await back;
    await page.waitForTimeout(300);
    await expect(page.getByTestId('sheet-1')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('c');
    await expect.poll(() => net.posts).toEqual(['rush 合成甲菜', 'rush 合成乙菜']);
  });

  test('点菜单：催完马上按 Esc 关掉，不会自己弹回来', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await mockMenu(page);
    const net = await mockSheet(page, [{ id: 990_921, name: '合成甲菜', state: 'waiting' }]);
    await openSheetOf(page, tag!.code);
    net.delay = 800;
    const back = reloaded(page);
    await page.keyboard.press('c');
    await expect.poll(() => net.posts).toEqual(['rush 合成甲菜']);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('order-sheet')).toHaveCount(0);
    await back;
    await page.waitForTimeout(300);
    await expect(page.getByTestId('order-sheet')).toHaveCount(0);
  });

  test('点菜单「只看没上的」：上完一道那一行走了，接着又按一下 S 不会把下一道也记成已上；按 ↓ 选好再按才上', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    await mockMenu(page);
    const net = await mockSheet(page, [
      { id: 990_921, name: '合成甲菜', state: 'done' },
      { id: 990_922, name: '合成乙菜', state: 'done' },
    ]);
    await openSheetOf(page, tag!.code);
    await page.keyboard.press('s');
    await expect(page.getByTestId('sheet-0')).toContainText('合成乙菜');
    await page.waitForTimeout(100);
    await page.keyboard.press('s');
    await page.waitForTimeout(600);
    expect(net.posts, '只上了选中的那一道').toEqual(['serve 合成甲菜']);
    await expect(page.getByTestId('sheet-0')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('刚才选中的那道菜不在这一列里了').first()).toBeVisible();
    // 回车退菜、F2 / F3 标记也一样，不动顶上来的那一道
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('ask-panel')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('sheet-0')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('s');
    await expect.poll(() => net.posts).toEqual(['serve 合成甲菜', 'serve 合成乙菜']);
  });

  test('搜菜：高亮的那道刚好被沽清、排到后面，回车提示它卖完了，不把顶上来的另一道加进单里', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const other: MenuDish = { ...SYN_DISH, id: 990_802, name: '合成葱油米' };
    const dishes = [{ ...SYN_DISH }, other];
    await mockMenu(page, dishes);
    await openDesk(page);
    await chooseGuest(page, tag!.code);
    await page.keyboard.type('hccy', { delay: 40 });
    await expect(page.getByTestId(`dish-${SYN_DISH.id}`)).toHaveClass(/ring-yuzu/);
    // 后厨沽清了高亮的这道，菜单 10 秒取一次：排到最后
    dishes[0]!.remaining = 0;
    await expect(page.getByTestId(`dish-${SYN_DISH.id}`)).toContainText('已售罄', { timeout: 25_000 });
    await expect(page.getByTestId('order-dishes').getByRole('button').first()).toContainText(other.name);
    await page.keyboard.type(' 2', { delay: 40 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    await expect(page.getByTestId('cart-0')).toHaveCount(0);
    await expect(page.getByText(`「${SYN_DISH.name}」已售罄`).first()).toBeVisible();
    // 自己改选另一道，照样加得上
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('cart-0')).toContainText(other.name);
    await expect(page.getByTestId('cart-0')).toContainText('× 2');
  });

  test('下单还没回来就敲下一位的牌号：回来以后敲了的字还在，接着敲得完', async ({ page }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    test.skip(!tag, '库里此刻没有在店的手牌（只读的用例不自己发牌）');
    const guest = await getJson<unknown>(page, `/api/dining/guest?tag=${encodeURIComponent(tag!.code)}`);
    await mockMenu(page);
    const net = await mockSheet(page, []);
    await page.route('**/api/dining/orders', (route) => route.fulfill({ json: guest }));
    await openSynDesk(page);
    await chooseGuest(page, tag!.code);
    await page.keyboard.type(SYN_INITIALS, { delay: 40 });
    await expect(page.getByTestId('order-groups')).toContainText(`正在搜「${SYN_INITIALS}」`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('cart-0')).toContainText(SYN_DISH.name);
    net.delay = 800;
    const posted = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/dining/orders');
    await page.keyboard.press('Enter');
    await posted;
    await page.keyboard.type('A80', { delay: 40 });
    await expect(page.getByText('已下单 1 道').first()).toBeVisible();
    await expect(page.getByTestId('cart-0')).toHaveCount(0);
    await page.keyboard.type('62', { delay: 40 });
    await expect(page.getByTestId('order-input')).toHaveValue('A8062');
  });
});

test.describe('前端线 · 点单（新版）· 三台目标设备', () => {
  test.skip(({ viewport }) => viewport?.width !== 1440, '在门店电脑这一组里另开四个尺寸的窗口，只跑一次');
  test.setTimeout(180_000);

  test('1920×1080、1280×720、1355×903、360×800：不横向溢出，输入框与下单按钮在屏幕里；选了客人、加了菜以后也一样（合成的菜，只读）', async ({ page, browser, baseURL }) => {
    await login(page, 'linlan');
    const tag = await inStoreTag(page);
    for (const d of DEVICES) {
      const { ctx, page: p } = await openDevice(browser, baseURL!, d);
      try {
        await test.step(`${d.name} ${d.viewport.width}×${d.viewport.height}`, async () => {
          const writes = watchWrites(p);
          await openSynDesk(p);
          await expectFits(p);
          await expectOnScreen(p, ['order-input', 'order-go']);
          if (!tag) return;
          // 选中客人、搜到菜加进这一单以后再量一次；然后清空，不下单
          await chooseGuest(p, tag.code);
          await p.keyboard.type(SYN_INITIALS, { delay: 40 });
          // 等整串首字母都进了框再回车（同上面的用例）：只等「正在搜」的话，「正在搜「hcc」」一出来就回车，
          // 快的机器上 5 个字都在 50 毫秒以内、回车又紧跟着，正是读卡器的样子（deskCard 认作刷卡、提示没绑手牌），人不会这样按
          await expect(p.getByTestId('order-groups')).toContainText(`正在搜「${SYN_INITIALS}」`);
          await p.keyboard.press('Enter');
          await expect(p.getByTestId('cart-0')).toContainText(SYN_DISH.name);
          await expectFits(p);
          await expectOnScreen(p, ['order-input', 'order-go', 'cart-0']);
          // 窄屏上这一单排在整张菜单下面：底部固定「这一单 n 道」「下单」，不用滚就按得到，点左边看这一单（试营业前排查，2026-12-31）；两栏并排的尺寸不出这一条
          const bar = p.getByTestId('order-bar-narrow');
          if (d.mobile) {
            await expect(p.getByTestId('order-bar-go')).toBeInViewport({ ratio: 1 });
            await expect(p.getByTestId('order-bar-go')).toBeEnabled();
            await expect(p.getByTestId('order-bar-cart')).toContainText('这一单 1 道');
            await p.getByTestId('order-bar-cart').click();
            await expect(p.getByTestId('cart-0')).toBeInViewport({ ratio: 1 });
            // 不盖住菜单和底部的输入框、F 键
            const [box, foot] = [await bar.boundingBox(), await p.getByTestId('order-bar').boundingBox()];
            expect(box!.y + box!.height).toBeLessThanOrEqual(foot!.y + 1);
            await p.getByTestId('order-input').focus();
          } else await expect(bar).toBeHidden();
          await p.keyboard.press('Escape');
          await p.keyboard.press('Escape');
          await expect(p.getByTestId('cart-0')).toHaveCount(0);
          expect(writes).toEqual([]);
        });
      } finally {
        await ctx.close();
      }
    }
  });
});

// 前端线第三波 · 桌台（新版，docs/FRONTLINE_TABLES.md）：8.3.25 起换进餐饮的「桌台」页签 /crm/dining/tables、旧版删了
// （店主 2026-12-03 QM9、QM10），/crm/new/tables 与 /crm/dining/tables-old 跳过来（查询参数照带）。
//   ① 原地址能打开：左边桌台看板（色标、分区）、右边一栏、底部整页唯一的输入框与一排键（照 demo）都在；在餐饮页签行下面画、页头没有「旧版」；
//      已去结账、待审批写「暂未开放」；别的 F 键提示没有用；敲一样都对不上的有提示；全程没有弹窗；
//   ② 主流程（会开台、点单、结账，只在门店电脑跑）：散桌敲桌号 → 人数回车按座位数 → 问主牌、敲牌号 → 开台（称呼记「主牌 …」）→
//      接口点两份菜 → F3 催菜 → 厨房出餐 → F4 划菜问上了几份、输 1 →「刚刚」写还差 1 份；休闲水吧区开台两步（不问主牌）→ 点菜 → F8 结账 →
//      人民币现金 →「刚刚」写已结账、桌子转待清台 → F9 清台（没开班的库只核到「先开班」那一问）；
//   ②' 试营业前排查（2026-12-31，只在门店电脑跑）：没有手牌的客人问主牌时空着回车两次也能开散桌；挂主牌的点两份菜以后，收银台打开
//      这张手牌提醒「桌上还有餐费没结」，点「去 … 收餐费」、或在收银台敲桌号，都到那张桌；
//   ③ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给一位客人、一张空牌绑专用的芯片号（E2EC81 开头），
//      问主牌时快的读卡器滴空牌写原因、滴客人的牌就填进去开台；平时慢的读卡器滴卡 = 敲牌号（选中它当主牌的那桌）、框里不留卡号；
//      问人数时滴卡不读；没绑的写原因；人手 150 毫秒敲 8 位照旧是敲的字；
//   ③' 原因与预计恢复时间（审稿后补，只在门店电脑跑）：点空桌格子直接开台（照 demo）；维修原因空着回车只提示、不默认选第 1 项；
//      预计恢复时间空着回车只提示，人手每个字 0.2 秒敲「18:30」记成 18:30（头一个「1」不被当成快捷项）；
//   ③'' 自助桌另收费的酒水（店主 2027-01-02，只在门店电脑跑）：详情里「另收费酒水 · 记在手牌」按手牌列着，不算进桌上的金额；
//   ④ 五个尺寸（docs/DEVICES.md 三台目标设备 + 1024×768）下不横向溢出（另开窗口，只读）；
//   ⑤ 8.3.25 换到原地址：开台响应丢失（原来测旧版的 dining-tables.spec.ts 改过来，只在门店电脑跑），横幅「去处理」回到原地址那一笔；
//   ⑥ 餐厅第 4 批 · 包房结单（docs/DINING_BUFFET_ROOM.md 第 5.3 节，只在门店电脑跑）：专用桌挂专用房型（低消 ¥0）→ F9 提示先结单 → 菜没上不能结单 →
//      上齐后 F8 结单（包房没有转挂账）→ 待清台、挂账中标「已结单」→ 撤销结单回到用餐中；用完拿掉房型、房型停用。
// 依赖演示数据（店主 linlan，演示密码取 src/server/seed.ts 的 DEMO_PASSWORD；仅独立演示库）。桌台点单关着的临时打开，结束时恢复原样；
// 专用的两张桌（E2E前端线T1、E2E前端线C1）用完停用（下次启用沿用）；菜退掉、开台撤掉、结过的反结账，来访撤销，芯片号解绑，可重复执行。
// 主流程点的菜不靠库里现成的（CI 的演示库不灌场景块，没有挂档口的菜）：自己建一道专用菜挂到专用档口、归在餐厅（同 frontline-soldout.spec.ts），
// 用完从档口拿下、下架，档口停用（留在库里下次沿用）。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import { DEFAULT_OUTLET_GROUPS, type DiningAdmin, type DiningMenu, type MenuDish, type TableSessionDetail, type TablesAdmin, type TablesBoard } from '../src/shared/dining';
import type { CheckoutDetail } from '../src/shared/checkout';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { formatYuan } from '../src/shared/money';
import { DEMO_PASSWORD } from '../src/server/seed';
import { cancelGuest, checkinGuests, clearPlace, patchDining, placeTables, sessionAt, tileOf, type TagGuest } from './buffet-drinks';
import { ensureDish as fixtureDish, ensureStation, offDish, offStation } from './dish-fixture';
import { expectFits } from './fits';
import { holdBoard } from './hold-board';
import { passPortal } from './portal';
import { useKitchenScreen } from './kitchen-screen';
import { closeShiftAtExpected } from './shift';

const PASSWORD = process.env.YUZU_DEMO_PASSWORD ?? DEMO_PASSWORD;
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const NEW_URL = '/crm/dining/tables';
const T1 = 'E2E前端线T1';
const C1 = 'E2E前端线C1';
/** 照旧版补的（8.3.25）：合并结账要第二张同一结账方式的桌；低消补足、返台也用它 */
const C2 = 'E2E前端线C2';
/** 主流程专用的菜：不用选做法、规格，按价目计价，不设售卖时段、档口时段，挂专用档口、归餐厅 */
const DISH = { name: 'E2E前端线桌台炒饭', category: 'E2E 前端线', price: 3800, station: 'E2E 前端线桌台档口' } as const;
const DEF = [
  { name: T1, area: '散桌', seats: 4 },
  { name: C1, area: '休闲水吧区', seats: 2 },
  { name: C2, area: '休闲水吧区', seats: 2 },
];
const SIZES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 1024, height: 768 },
  { width: 360, height: 800 },
] as const;
/** 人手敲字的间隔：新版认刷卡把 50 毫秒以内至少 4 位、120 毫秒以内满 8 位再回车的认作读卡器；这里敲的不到 8 位，按 90 毫秒一个字 */
const HAND_DELAY = 90;

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

// 这一页要餐饮功能开着：同一条 CI 通道里排在前面的用例（如 dining-817）收尾会把它关掉。
// 关着的就临时打开（只改这一个开关），这个文件跑完恢复原样（照 frontline-order、frontline-soldout 的做法）
let diningWasOff = false;
async function ownerRequest(): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080' });
  const r = await api.post('/api/auth/login', { data: { username: 'linlan', password: PASSWORD } });
  if (!r.ok()) throw new Error(`店主登录失败（${r.status()}）`);
  return api;
}
// 主流程是按厨房屏上开始做、做好写的（SM22 起厨房屏默认停用）：临时启用，跑完恢复
let restoreScreen: ((api?: APIRequestContext) => Promise<void>) | null = null;
// 看板是定时取的：用例结束时常有一次还在路上，拦截随页面关掉就报「Response has been disposed」。先放开拦截
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test.beforeAll(async () => {
  const api = await ownerRequest();
  const res = await api.get('/api/admin/dining');
  expect(res.ok(), `/api/admin/dining → ${res.status()}`).toBe(true);
  diningWasOff = !((await res.json()) as { rules: { enabled: boolean } }).rules.enabled;
  if (diningWasOff) expect((await api.put('/api/admin/dining/rules', { data: { enabled: true } })).ok(), '临时打开餐饮功能').toBe(true);
  restoreScreen = await useKitchenScreen(api);
  await api.dispose();
});
test.afterAll(async () => {
  const api = await ownerRequest();
  await restoreScreen?.(api);
  if (diningWasOff) await api.put('/api/admin/dining/rules', { data: { enabled: false } });
  await api.dispose();
});

/** 在页面上敲字再回车（光标在整页唯一的输入框里） */
async function typeEnter(page: Page, text: string, delay = HAND_DELAY) {
  await page.getByTestId('tables-input').focus();
  await page.keyboard.type(text, { delay });
  await page.keyboard.press('Enter');
}

/**
 * 键盘式读卡器：快的（默认，8 毫秒一个字）用键盘直接打；慢的（80 毫秒）用 CDP 带时间戳发键（同 frontline-leisure.spec.ts），
 * 页面里量到的间隔就是给的值。timed：快的也带时间戳发（一长串用键盘直接打时，测试工具等页面画完才发下一个键，量到的间隔会忽大忽小）
 */
async function swipe(page: Page, uid: string, gapMs = 8, timed = false) {
  if (gapMs <= 20 && !timed) {
    await page.keyboard.type(uid, { delay: gapMs });
    await page.keyboard.press('Enter');
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    const t0 = Date.now() + 20;
    const keys = [...uid, 'Enter'];
    for (let i = 0; i < keys.length; i++) {
      const at = t0 + i * gapMs;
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

/** 这条用例自己的数据：桌台点单原来开没开、登记的客人、结过的账 */
interface Ctx {
  tablesEnabled: boolean | null;
  visits: number[];
  checkouts: number[];
  /** 建过（或要建）专用菜：收尾时拿下、下架，档口停用 */
  dish?: boolean;
}

/** 专用桌上的开台：菜退掉、撤台（并台的先拆）；待清台清掉、维修恢复 */
async function cleanTables(page: Page) {
  const board = await getJson<TablesBoard>(page, '/api/dining/tables');
  const mine = board.tables.filter((t) => DEF.some((d) => d.name === t.name));
  for (const t of mine.filter((x) => x.session?.mergedInto)) await send(page, 'post', `/api/dining/tables/sessions/${t.session!.id}/split`, { clientKey: randomUUID() });
  const ids = mine.flatMap((t) => (t.session ? [t.session.id, ...(t.shared ?? []).map((x) => x.id)] : []));
  for (const id of ids) {
    const d = await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${id}`);
    for (const l of d.lines.filter((x) => x.status === 'active' && !x.addonOf)) await send(page, 'post', `/api/dining/tables/lines/${l.id}/void`, { reason: 'E2E 收拾', withAddons: true });
    await send(page, 'post', `/api/dining/tables/sessions/${id}/cancel`, { reason: 'E2E 收拾' });
  }
  for (const t of (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.filter((x) => DEF.some((d) => d.name === x.name) && !x.session)) {
    if (t.state === 'dirty') await send(page, 'post', `/api/dining/tables/${t.id}/clear`, { clientKey: randomUUID() });
    if (t.state === 'maintenance') await send(page, 'post', `/api/dining/tables/${t.id}/restore`, { clientKey: randomUUID() });
  }
}

/** 桌台点单打开（关着的），两张专用桌建好、启用、收拾干净；登记一位客人当主牌 */
async function setUp(page: Page, ctx: Ctx): Promise<string> {
  const admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  ctx.tablesEnabled = admin.rules.tablesEnabled;
  if (!admin.rules.tablesEnabled) await send(page, 'put', '/api/admin/dining/rules', { tablesEnabled: true });
  const have = (await getJson<TablesAdmin>(page, '/api/admin/dining/tables')).tables;
  for (const [i, d] of DEF.entries()) {
    const t = have.find((x) => x.name === d.name);
    // 不设低消、不收服务费、不挂房型（8.3.25 起核对结账金额：上次没收拾干净的低消也在这里改回去；餐厅第 4 批包房结单用例挂的房型同样拿掉）
    const body = { ...d, sortOrder: 9101 + i, active: true, minSpend: 0, serviceFeeBp: 0, roomTypeId: null };
    if (!t) await send(page, 'post', '/api/admin/dining/tables', body);
    else if (!t.active || t.area !== d.area || t.seats !== d.seats || (t.minSpend ?? 0) !== 0 || t.serviceFeeBp !== 0 || t.roomTypeId)
      await send(page, 'put', `/api/admin/dining/tables/${t.id}`, body);
  }
  await cleanTables(page);
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: 'E2E前端线桌台' }] });
  const visit = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag.code)?.visit;
  if (visit) ctx.visits.push(visit.id);
  return tag.code;
}

/**
 * 专用桌上转了挂账的单（cleanTables 看不到，挂账的单又不能撤台）：返台回到原来的桌，再照常退菜、撤台。
 * 返台要低消没够，所以在把低消改回 0 之前做。包房结单的单不能返台：撤销结单回到原来的包房（不看低消）
 */
async function unpark(page: Page) {
  const { parked } = await getJson<{ parked: { id: number; tableName: string; parkKind?: 'park' | 'close' }[] }>(page, '/api/dining/tables/parked');
  for (const p of parked.filter((x) => DEF.some((d) => d.name === x.tableName))) {
    await cleanTables(page);
    if (p.parkKind === 'close') await send(page, 'post', `/api/dining/tables/sessions/${p.id}/room-reopen`, { clientKey: randomUUID(), reason: 'E2E 收拾' });
    else await send(page, 'post', `/api/dining/tables/sessions/${p.id}/return`, { clientKey: randomUUID(), reason: 'E2E 收拾' });
  }
}

async function tearDown(page: Page, ctx: Ctx) {
  await cleanTables(page);
  await unpark(page);
  for (const id of ctx.checkouts) {
    // 用例里已经反结账的（结账记录里反结账、返台补低消同一笔反结账）不再反结账
    if ((await getJson<{ status: string }>(page, `/api/frontdesk/checkouts/${id}`)).status === 'voided') continue;
    await cleanTables(page);
    await send(page, 'post', `/api/frontdesk/checkouts/${id}/void`, { reason: 'E2E 收拾' });
  }
  await cleanTables(page);
  for (const t of (await getJson<TablesAdmin>(page, '/api/admin/dining/tables')).tables.filter((x) => x.active && DEF.some((d) => d.name === x.name))) {
    await send(page, 'put', `/api/admin/dining/tables/${t.id}`, { name: t.name, area: t.area, seats: t.seats, sortOrder: t.sortOrder, active: false, minSpend: 0 });
  }
  for (const id of ctx.visits) {
    const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${id}`);
    for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
    await send(page, 'post', `/api/frontdesk/visits/${id}/cancel`, { reason: 'E2E 收拾' });
  }
  if (ctx.dish) await dropDish(page);
  if (ctx.tablesEnabled === false) await send(page, 'put', '/api/admin/dining/rules', { tablesEnabled: false });
}

/**
 * 能直接点的一道餐厅的菜：专用档口（没有就建、停用的重新启用）上的专用菜（菜品管理里没有就建、下架的重新上架），归餐厅的第一个小分类，今天不限量；
 * 再从点单页的菜单里取回来，核对能在桌台直接点（餐厅、没沽清、不是套餐 / 时价 / 称重、没有必选做法、只有一档价、在售卖时段里）
 */
async function ensureDish(page: Page, ctx: Ctx): Promise<MenuDish> {
  ctx.dish = true;
  let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  const st = admin.stations.find((s) => s.name === DISH.station);
  if (!st) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name: DISH.station });
  else if (!st.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: DISH.station, sortOrder: st.sortOrder, active: true });
  const group = admin.rules.outletGroups.restaurant[0] ?? DEFAULT_OUTLET_GROUPS.restaurant[0];
  const id = await fixtureDish(page.request, { ...DISH, stationId: admin.stations.find((s) => s.name === DISH.station)!.id, slot: `restaurant:${group}` });
  await send(page, 'put', `/api/kitchen/limits/${id}`, { remaining: null });
  const d = (await getJson<DiningMenu>(page, '/api/dining/menu')).dishes.find((x) => x.id === id);
  expect(d, '专用菜要出现在点单页的菜单里').toBeTruthy();
  expect(d).toMatchObject({ name: DISH.name, price: DISH.price, outlet: 'restaurant', stationName: DISH.station });
  expect(d!.remaining !== 0 && !d!.priceMode && !d!.combo?.length && !d!.methodGroups?.some((g) => g.required) && !d!.offSale, '专用菜要能在桌台直接点').toBe(true);
  return d!;
}

/** 专用菜下架；专用档口停用 */
async function dropDish(page: Page) {
  await offDish(page.request, DISH.name);
  const st = (await getJson<DiningAdmin>(page, '/api/admin/dining')).stations.find((s) => s.name === DISH.station);
  if (st?.active) await send(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: st.name, sortOrder: st.sortOrder, active: false });
}

async function sessionOf(page: Page, name: string) {
  return (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.find((t) => t.name === name)?.session ?? null;
}

test.describe('前端线 · 桌台（新版）', () => {
  test('原地址能打开：看板、右栏、一排键，在餐饮页签行下面、没有「旧版」；暂未开放的写清楚；对不上的有提示；新地址、-old 跳过来', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('tables-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('tables-main')).toBeVisible();
    await expect(page.getByTestId('tables-side')).toBeVisible();
    await expect(page.getByTestId('tables-recent')).toContainText('还没有');
    await expect(page.getByTestId('tables-watch')).toContainText('待审批');
    await expect(page.getByTestId('tables-watch')).toContainText('暂未开放');
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('tables-input')).toBeFocused();
    if (!isMobile) for (const k of ['起菜', '催菜', '划菜', '退菜', '人数备注', '转台', '并台', '更多', '清台', '返回']) await expect(page.getByTestId('tables-keys')).toContainText(k);
    // 8.3.25 换进餐饮页签（QM10）：上面是餐饮的页签行、「桌台」亮着；页头没有「旧版桌台」（QM9 旧版删了）
    await expect(page.getByTestId('dining-tab-tables')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('dining-new-tables')).toBeVisible();
    await expect(page.getByTestId('tables-old')).toHaveCount(0);
    if (await page.getByTestId('tables-legend').count()) await expect(page.getByTestId('tables-legend')).toContainText('已去结账');

    await typeEnter(page, 'zz?');
    await expect(page.getByText('没有「zz?」这张桌')).toBeVisible();
    await page.keyboard.press('F1');
    await expect(page.getByText('F1 在这一页没有用')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 原来的新地址、旧版的 -old（书签、站内通知里还有）都跳回原地址，查询参数照带
    for (const from of ['/crm/new/tables?x=1', `${NEW_URL}-old?x=1`]) {
      await page.goto(from);
      await expect(page, from).toHaveURL(new RegExp(`${NEW_URL}\\?x=1$`));
      await expect(page.getByTestId('tables-desk')).toBeVisible();
    }
  });

  test('主流程：挂手牌的区三步开台 → 催菜 → 出餐后划菜问几份；桌台结账的区两步开台 → F8 结账 → F9 清台', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台、点单、结账，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    page.on('response', async (r) => {
      if (r.request().method() === 'POST' && r.url().endsWith('/api/dining/tables/checkout') && r.ok()) ctx.checkouts.push(((await r.json()) as { id: number }).id);
    });
    try {
      const tag = await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`tables-tile-${T1}`)).toHaveAttribute('data-state', 'free');
      const ask = page.getByTestId('tables-ask');
      const recent = page.getByTestId('tables-recent');

      // 散桌：桌号 → 人数（回车按座位数）→ 主牌
      await typeEnter(page, T1);
      await expect(ask).toContainText(`开台 ${T1} · 散桌（挂手牌）`);
      await expect(ask).toContainText('直接回车按 4 座');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('感应主牌');
      await typeEnter(page, tag);
      await expect(recent).toContainText(`${T1} 已开台，4 位`);
      await expect(recent).toContainText(`主牌 ${tag}`);
      const s1 = await sessionOf(page, T1);
      expect(s1).toMatchObject({ guests: 4, guestLabel: `主牌 ${tag}` });
      await expect(page.getByTestId(`tables-tile-${T1}`)).toHaveAttribute('data-state', 'open');

      // 点两份（照点单页下单），F3 催菜
      await send(page, 'post', `/api/dining/tables/sessions/${s1!.id}/orders`, { clientKey: randomUUID(), lines: [{ itemId: dish.id, quantity: 2 }], expectedTotal: dish.price * 2 });
      const line = page.getByTestId(`tables-line-${dish.name}`);
      await expect(line).toContainText('待做', { timeout: 25_000 });
      await page.keyboard.press('F3');
      await expect(recent).toContainText(`已催 ${dish.name}（第 1 次）`);
      await page.keyboard.press('F4');
      await expect(page.getByText('厨房还没出餐').first()).toBeVisible();
      // 厨房出餐以后：F4 问上了几份，输 1
      const k = (await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s1!.id}`)).pending[0]!;
      await send(page, 'post', `/api/kitchen/items/${k.id}/start`, {});
      await send(page, 'post', `/api/kitchen/items/${k.id}/done`, {});
      await expect(line).toContainText('已出餐，待上', { timeout: 25_000 });
      await page.keyboard.press('F4');
      await expect(ask).toContainText(`划菜 · ${dish.name} · 还差 2 份`);
      await typeEnter(page, '1');
      await expect(recent).toContainText(`${dish.name} 上了 1 份，还差 1 份`);
      await expect(line).toContainText('已上 1/2', { timeout: 25_000 });

      // 休闲水吧区：两步开台（不问主牌），点菜，F8 结账
      await typeEnter(page, C1);
      await expect(ask).toContainText('不用手牌，桌台结账');
      await typeEnter(page, '2');
      await expect(recent).toContainText(`${C1} 已开台，2 位`);
      const s2 = await sessionOf(page, C1);
      await send(page, 'post', `/api/dining/tables/sessions/${s2!.id}/orders`, { clientKey: randomUUID(), lines: [{ itemId: dish.id, quantity: 1 }], expectedTotal: dish.price });
      await expect(page.getByTestId(`tables-line-${dish.name}`)).toBeVisible({ timeout: 25_000 });
      await page.keyboard.press('F8');
      await page
        .getByTestId('ask-panel')
        .getByRole('button', { name: /^1\s*结账/ })
        .click();
      await expect(ask).toContainText(`结账 · ${C1}`);
      if ((await ask.innerText()).includes('人民币现金')) {
        // 序号跟着扫码通道变（没开时「扫码支付」排最后、现金是第 1 项），按名字选（试营业前排查，2026-12-31）
        await ask.getByRole('button', { name: /人民币现金/ }).click();
        await expect(recent).toContainText(`${C1} 已结账`);
        await expect(recent).toContainText('人民币现金');
        await expect(page.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', /^(dirty|free)$/, { timeout: 15_000 });
        if ((await page.getByTestId(`tables-tile-${C1}`).getAttribute('data-state')) === 'dirty') {
          await page.keyboard.press('F9');
          await expect(recent).toContainText(`${C1} 已清台`);
        }
      } else {
        // 这个库要先开班：只核到这一问（打开柚子的结账面板）
        await expect(ask).toContainText('先开班');
        await page.keyboard.press('Escape');
      }
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page, ctx);
    }
  });

  // 1 月 1 日内测复盘，2027-01-01：开完台、看板还没取回来就按 F5，说「没有在用餐」
  test('开完台看板还没刷新就按 F5：认得是刚开的这一桌', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    let release = async () => {};
    try {
      await setUp(page, ctx);
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', 'free');
      await typeEnter(page, C1);
      await expect(page.getByTestId('tables-ask')).toContainText(`开台 ${C1}`);
      release = await holdBoard(page, '/api/dining/tables');
      await typeEnter(page, '2');
      await expect(page.getByTestId('tables-recent')).toContainText(`${C1} 已开台，2 位`);
      await expect(page.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', 'open');
      await page.keyboard.press('F5');
      await expect(page.getByTestId('tables-ask')).toContainText(C1);
      await expect(page.getByText('没有在用餐')).toHaveCount(0);
      await page.keyboard.press('Escape');
    } finally {
      await release();
      await tearDown(page, ctx);
    }
  });

  test('没有手牌的客人也开得了散桌；主牌客人桌上没结的餐费，收银台提醒、点一下（或敲桌号）就到那张桌', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、开台、点单，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    try {
      const tag = await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      await page.goto(NEW_URL);
      const ask = page.getByTestId('tables-ask');
      const recent = page.getByTestId('tables-recent');
      // 没挂手牌的：问主牌时空着回车，再确认一次就开台（试营业前排查 dining-1：原来停在这一问，桌开不了）
      await typeEnter(page, T1);
      await expect(ask).toContainText('直接回车按 4 座');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('没有手牌的直接回车');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('没有手牌？再按一次回车就开台');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`${T1} 已开台，4 位`);
      await expect(recent).toContainText('没挂手牌');
      const bare = await sessionOf(page, T1);
      expect(bare!.guestLabel || '').toBe('');
      await send(page, 'post', `/api/dining/tables/sessions/${bare!.id}/cancel`, { reason: 'E2E 换成主牌开' });

      // 挂主牌的：餐费在桌上，不在手牌的账里。收银台打开这张手牌要提醒，点按钮到那张桌（dining-2、dining-3）
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`tables-tile-${T1}`)).toHaveAttribute('data-state', 'free');
      await typeEnter(page, T1);
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('感应主牌');
      await typeEnter(page, tag);
      await expect(recent).toContainText(`主牌 ${tag}`);
      const s = await sessionOf(page, T1);
      await send(page, 'post', `/api/dining/tables/sessions/${s!.id}/orders`, { clientKey: randomUUID(), lines: [{ itemId: dish.id, quantity: 2 }], expectedTotal: dish.price * 2 });
      await page.goto(`/crm/cashier?v=${ctx.visits[0]}`);
      const notice = page.getByTestId('checkout-tables');
      await expect(notice).toContainText('桌上还有餐费没结');
      await expect(notice).toContainText(`桌台 ${T1} 的餐费 ${formatYuan(dish.price * 2)}`);
      await page.getByTestId(`checkout-table-go-${T1}`).click();
      await expect(page).toHaveURL(new RegExp(NEW_URL));
      await expect(page.getByTestId('tables-detail')).toContainText(T1);
      await expect(page.getByTestId(`tables-line-${dish.name}`)).toBeVisible();

      // 客人只报桌号：收银台敲桌号回车也到那张桌
      await page.goto('/crm/cashier');
      // 手牌板取回来以后再敲：没取回来时按回车，页面只提示「手牌还在取，再按一次回车」，不跳（#537 P2）
      await expect(page.getByTestId('cashier-desk')).toContainText('未结合计');
      await page.getByTestId('cashier-search').fill(T1);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(NEW_URL));
      await expect(page.getByTestId('tables-detail')).toContainText(T1);
    } finally {
      await tearDown(page, ctx);
    }
  });
});

test.describe('前端线 · 桌台（新版）· 原因与预计恢复时间（需求方第 6、7 条 A：必填）', () => {
  test('先占住（防并发 BK24）：别处正在开的桌写着谁；点到当场问，换一桌不动、接手那边停下；转台也占着', async ({ page, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '两处登录对着开台，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080', viewport: { width: 1440, height: 900 } });
    const li = await context.newPage();
    const soon = { timeout: 12_000 };
    try {
      await setUp(page, ctx);
      await login(li, 'zhangjl');
      const nameOf = async (p: Page) => (await getJson<{ staff: { displayName: string } }>(p, '/api/auth/me')).staff.displayName;
      const [wang, zhang] = [await nameOf(page), await nameOf(li)];
      for (const p of [page, li]) {
        await p.goto(NEW_URL);
        await expect(p.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', 'free');
      }
      const [mine, his] = [page.getByTestId('tables-ask'), li.getByTestId('tables-ask')];

      // 甲点了这一桌、正在填人数：别处的格子上写着谁
      await page.getByTestId(`tables-tile-${C1}`).click();
      await expect(mine).toContainText(`开台 ${C1}`);
      await expect(li.getByTestId(`tables-held-${C1}`)).toHaveText(`${wang} 正在开台`, soon);
      await expect(page.getByTestId(`tables-held-${C1}`)).toHaveCount(0);

      // 乙点到同一桌：当场问；换一桌就什么都没动
      await li.getByTestId(`tables-tile-${C1}`).click();
      await expect(his).toContainText(`${C1} 别处先选了`);
      await expect(his).toContainText(`${wang} 正在开这一桌`);
      await his.getByRole('button', { name: /换一桌.*让给他/ }).click();
      await expect(his.getByTestId('ask-panel')).toHaveCount(0);
      await expect(mine).toContainText(`开台 ${C1}`);

      // 乙接手：甲那一步停下、写明谁接手的；乙开成
      await li.getByTestId(`tables-tile-${C1}`).click();
      await his.getByRole('button', { name: /我来接手/ }).click();
      await expect(his).toContainText(`开台 ${C1}`);
      await expect(mine.getByTestId('ask-panel')).toHaveCount(0, soon);
      await expect(page.getByText(`${C1} 被 ${zhang}`).first()).toBeVisible();
      await expect(page.getByTestId(`tables-held-${C1}`)).toHaveText(`${zhang} 正在开台`);
      await typeEnter(li, '2');
      await expect(li.getByTestId('tables-recent')).toContainText(`${C1} 已开台`);
      await expect(page.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', 'open', soon);
      await expect(page.getByTestId(`tables-held-${C1}`)).toHaveCount(0);

      // 转台：选好转到哪一桌、正在写原因时，那一桌也占着；退出就放开
      await li.getByTestId(`tables-tile-${C1}`).click();
      await li.getByRole('button', { name: /转台/ }).first().click();
      await typeEnter(li, C2);
      await expect(page.getByTestId(`tables-held-${C2}`)).toHaveText(`${zhang} 正在转台到这桌`, soon);
      for (let i = 0; i < 5 && (await his.getByTestId('ask-panel').isVisible()); i += 1) await li.keyboard.press('Escape');
      await expect(his.getByTestId('ask-panel')).toHaveCount(0);
      await expect(page.getByTestId(`tables-held-${C2}`)).toHaveCount(0, soon);
    } finally {
      // 关页面之前先离开：占着的马上放开
      for (const p of [page, li]) await p.goto('about:blank');
      await context.close();
      await tearDown(page, ctx);
    }
  });

  test('点空桌直接开台；原因空着回车不提交；预计恢复时间人手逐字敲 18:30 不被「1」选走', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会设维修，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    try {
      await setUp(page, ctx);
      await page.goto(NEW_URL);
      const tile = page.getByTestId(`tables-tile-${C1}`);
      await expect(tile).toHaveAttribute('data-state', 'free');
      const ask = page.getByTestId('tables-ask');
      const recent = page.getByTestId('tables-recent');

      // 照 demo：点空桌格子直接开台；Esc 退回，桌还空着
      await tile.click();
      await expect(ask).toContainText(`开台 ${C1}`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);

      // 维修原因：空着回车只提示，不默认选第 1 项
      await page.keyboard.press('F8');
      await page
        .getByTestId('ask-panel')
        .getByRole('button', { name: /设为维修/ })
        .click();
      await expect(ask).toContainText(`${C1} · 设为维修`);
      await page.keyboard.press('Enter');
      await expect(page.getByText('写原因：按数字键选，或敲至少 2 个字').first()).toBeVisible();
      await expect(ask).toContainText(`${C1} · 设为维修`);
      await page.keyboard.press('1');
      await expect(ask).toContainText('预计什么时候恢复');
      // 预计恢复时间：空着回车只提示；人手每个字 0.2 秒敲 18:30，头一个「1」不当快捷项
      await page.keyboard.press('Enter');
      await expect(page.getByText('预计恢复时间要填').first()).toBeVisible();
      await typeEnter(page, '18:30', 200);
      await expect(recent).toContainText(`${C1} 设为维修中`);
      const t = (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.find((x) => x.name === C1)!;
      expect(t.state).toBe('maintenance');
      expect(new Date(t.maintenanceUntil!).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }).slice(0, 5)).toBe('18:30');
      await expect(page.getByTestId('tables-input')).toHaveValue('');
    } finally {
      await tearDown(page, ctx);
    }
  });
});

test.describe('前端线 · 桌台（新版）· 刷卡', () => {
  test.setTimeout(150_000);
  // 这条用例专用的芯片号，走完解绑
  const CARD = { guest: 'E2EC81001', free: 'E2EC81002', unbound: 'E2EC81009' } as const;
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

  test('问主牌时滴卡就填进去、空牌写原因；平时滴卡找那桌；问人数时不读；没绑的写原因；手敲 8 位照旧', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、开台、绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    try {
      const tag = await setUp(page, ctx);
      const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
      const pool = await poolOf(page);
      const free = board.tags.find((t) => t.kind === 'normal' && t.active && !t.locked && !t.visit && !pool.find((x) => x.code === t.code)?.cardUid)?.code;
      test.skip(!free, '库里此刻挑不出一张没绑卡的空牌');
      const idOf = (code: string) => pool.find((x) => x.code === code)!.id;
      await bindCard(page, idOf(tag), CARD.guest);
      await bindCard(page, idOf(free!), CARD.free);
      await page.goto(NEW_URL);
      // 看板取到以后才收读卡
      await expect(page.getByTestId(`tables-tile-${T1}`)).toBeVisible();
      const input = page.getByTestId('tables-input');
      const ask = page.getByTestId('tables-ask');

      // 平时滴一张还没当主牌的卡：等于敲牌号回车，写「没有在桌台当主牌」；框里没有卡号
      await swipe(page, CARD.guest);
      await expect(page.getByText(`手牌 ${tag} 没有在桌台当主牌`).first()).toBeVisible();
      await expect(input).toHaveValue('');
      // 开台：问人数时滴卡不读
      await typeEnter(page, T1);
      await expect(ask).toContainText(`开台 ${T1}`);
      await swipe(page, CARD.guest);
      await expect(page.getByText('刷卡没有读').first()).toBeVisible();
      await expect(input).toHaveValue('');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('感应主牌');
      // 问主牌时滴空牌：写原因，还在问；滴客人的牌：填进去、开台
      await swipe(page, CARD.free);
      await expect(page.getByText(`手牌 ${free} 现在没有在店的客人，不能当主牌`).first()).toBeVisible();
      await expect(ask).toContainText('感应主牌');
      await swipe(page, CARD.guest);
      await expect(page.getByTestId('tables-recent')).toContainText(`${T1} 已开台`);
      await expect(page.getByTestId('tables-recent')).toContainText(`主牌 ${tag}`);
      // 平时慢的读卡器（80 毫秒一个字）滴这张：选中它当主牌的那桌
      await typeEnter(page, C1);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      await swipe(page, CARD.guest, 80);
      await expect(page.getByText(`手牌 ${tag} 在 ${T1}（主牌）`).first()).toBeVisible();
      await expect(page.getByTestId('tables-detail')).toContainText(T1);
      await expect(input).toHaveValue('');
      // 没绑的卡
      await swipe(page, CARD.unbound);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      // 手输照旧：每个字 150 毫秒敲 8 位回车，是敲的字
      await input.focus();
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await page.keyboard.press('Enter');
      await expect(page.getByText('没有「12345678」这张桌')).toBeVisible();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await tearDown(page, ctx);
    }
  });
});

// ───────────── 8.3.25 照旧版补的（docs/FRONTLINE_TABLES.md 第 7 节） ─────────────

/** 「结果待确认」本机记录（frontdesk/pending.tsx 的 STORAGE_KEY）：只读用例放一笔假的进去，看这一页认不认得 */
const PENDING_KEY = 'yuzu.frontdeskPending.v1';
/** 假的桌台、开台编号：库里没有，横幅「去处理」带过来照样认（只查回、不重提，查不到也不会动库） */
const FAKE_TABLE = 987654301;
const FAKE_SESSION = 987654302;
/** 在用餐的桌（看板色标）：待点菜、用餐中、待催 */
const BUSY = /^(open|eat|late)$/;

/** 收款要在班次里（店里要求先开班时）：没开班就临时开一个；返回收尾时调的交班（只交自己临时开的，按应有现金交） */
async function tempShift(page: Page) {
  const res = await page.request.post('/api/shifts', { data: { openingCash: 0 } });
  expect([200, 409], await res.text()).toContain(res.status());
  const opened = res.status() === 200;
  return async () => {
    if (!opened) return;
    const { shift } = await getJson<{ shift: { id: number; summary: { cash: { expected: number } } } | null }>(page, '/api/shifts/current');
    if (!shift) return;
    const closed = await closeShiftAtExpected(page.request, shift, 'E2E：前端线桌台照旧版补的用例临时开的班');
    expect(closed.ok(), await closed.text()).toBe(true);
  };
}

const tableIdOf = async (page: Page, name: string) => (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.find((t) => t.name === name)!.id;

/** 接口开台（这几条核对的是 F8 之后的事，开台本身主流程已经核过） */
async function openVia(page: Page, name: string, extra: { memberId?: number; guestLabel?: string; share?: boolean } = {}) {
  return send<TableSessionDetail>(page, 'post', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: await tableIdOf(page, name), guests: 2, guestLabel: 'E2E 照旧版', ...extra });
}

/** 接口点菜（照点单页下单） */
async function orderVia(page: Page, sessionId: number, dish: MenuDish, quantity = 1) {
  await send(page, 'post', `/api/dining/tables/sessions/${sessionId}/orders`, { clientKey: randomUUID(), lines: [{ itemId: dish.id, quantity }], expectedTotal: dish.price * quantity });
}

/** 结账成功的记下来（收尾反结账）；返回等下一笔结账的结果 */
function watchCheckouts(page: Page, ctx: Ctx) {
  page.on('response', async (r) => {
    if (r.request().method() === 'POST' && r.url().endsWith('/api/dining/tables/checkout') && r.ok()) ctx.checkouts.push(((await r.json()) as { id: number }).id);
  });
}
const nextCheckout = (page: Page) =>
  page
    .waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/dining/tables/checkout'))
    .then(async (r) => {
      expect(r.ok(), `结账 → ${r.status()} ${await r.text()}`).toBe(true);
      return (await r.json()) as CheckoutDetail;
    });

/** 包房结单用例的专用房型：按低消、低消 ¥0（结账金额只看菜）；停用的重新启用。返回房型编号 */
const ROOM_TYPE = 'E2E前端线包房';
async function ensureRoomType(page: Page): Promise<number> {
  const body = { name: ROOM_TYPE, chargeMode: 'min_spend', minSpend: 0, sortOrder: 9101, active: true };
  const old = (await getJson<TablesAdmin>(page, '/api/admin/dining/tables')).roomTypes.find((r) => r.name === ROOM_TYPE);
  const { roomTypes } = old ? await send<TablesAdmin>(page, 'put', `/api/admin/dining/room-types/${old.id}`, body) : await send<TablesAdmin>(page, 'post', '/api/admin/dining/room-types', body);
  return roomTypes.find((r) => r.name === ROOM_TYPE)!.id;
}

/** 收尾：专用桌拿掉房型（tearDown 停用桌台时不动房型），专用房型停用（留在库里下次沿用） */
async function dropRoomType(page: Page, roomTypeId: number) {
  for (const t of (await getJson<TablesAdmin>(page, '/api/admin/dining/tables')).tables.filter((x) => x.roomTypeId === roomTypeId && DEF.some((d) => d.name === x.name))) {
    await send(page, 'put', `/api/admin/dining/tables/${t.id}`, { name: t.name, area: t.area, seats: t.seats, sortOrder: t.sortOrder, active: t.active, minSpend: 0, roomTypeId: null });
  }
  await send(page, 'put', `/api/admin/dining/room-types/${roomTypeId}`, { name: ROOM_TYPE, chargeMode: 'min_spend', minSpend: 0, sortOrder: 9101, active: false });
}

/** F8 更多，点名字是 label 的那一项（按钮的名字是「序号 + 名称 + 说明」） */
async function more(page: Page, label: RegExp) {
  await page.keyboard.press('F8');
  await page.getByTestId('ask-panel').getByRole('button', { name: label }).click();
}
const pick = (page: Page, label: RegExp) => page.getByTestId('ask-panel').getByRole('button', { name: label }).click();

test.describe('前端线 · 桌台（新版）· 照旧版补的（8.3.25）', () => {
  test('只读：页头「结账记录」、没选桌按 F8 有结账记录；横幅「去处理」带来的五类结果待确认都认得', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('tables-desk')).toBeVisible();
    await expect(page.getByTestId('tables-title')).toHaveText(/^桌台(账单)?$/);
    // 页头「结账记录」：柚子现成的结账记录（补打、反结账、退款单），Esc 关掉
    await page.getByTestId('tables-records').click();
    await expect(page.getByRole('dialog')).toContainText('结账记录');
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    // 没选桌按 F8：挂账中的单（有的话）、结账记录
    await page.getByTestId('tables-input').focus();
    await page.keyboard.press('F8');
    await expect(page.getByTestId('ask-panel')).toContainText('结账记录');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ask-panel')).toHaveCount(0);

    // 横幅「去处理」带过来、已经处理完的：说一句，参数去掉
    await page.goto(`${NEW_URL}?resume=table_open&t=${FAKE_TABLE}`);
    await expect(page.getByText('这一笔结果待确认已经处理完了').first()).toBeVisible();
    await expect(page).toHaveURL(/\/crm\/dining\/tables$/);

    // 五类各放一笔假的（桌、开台都不在看板上）：在别的页点横幅「去处理」，到原地址（8.3.25 起是新版，D5）带 ?resume= 进来，
    // 右下打开那一笔，参数去掉
    const kinds = [
      { type: 'table_open', q: `t=${FAKE_TABLE}`, rec: { tableId: FAKE_TABLE, url: '/api/dining/tables/open' } },
      { type: 'table_state', q: `t=${FAKE_TABLE}`, rec: { tableId: FAKE_TABLE, url: `/api/dining/tables/${FAKE_TABLE}/clear` } },
      { type: 'table_merge', q: `s=${FAKE_SESSION}`, rec: { sessionIds: [FAKE_SESSION], url: `/api/dining/tables/sessions/${FAKE_SESSION}/merge` } },
      { type: 'table_checkout', q: `s=${FAKE_SESSION}`, rec: { sessionIds: [FAKE_SESSION], url: '/api/dining/tables/checkout' } },
      { type: 'table_return', q: `s=${FAKE_SESSION}`, rec: { sessionIds: [FAKE_SESSION], url: `/api/dining/tables/sessions/${FAKE_SESSION}/return` } },
    ] as const;
    try {
      for (const k of kinds) {
        const summary = `E2E 假的一笔 ${k.type}`;
        const op = { key: randomUUID(), type: k.type, body: {}, visitId: null, tagCodes: ['桌 E2E假桌'], summary, amount: null, staffName: 'E2E', createdAt: new Date().toISOString(), ...k.rec };
        await page.evaluate(([key, v]) => localStorage.setItem(key, v), [PENDING_KEY, JSON.stringify([op])] as const);
        await page.goto('/crm/lockers');
        const banner = page.getByTestId('frontdesk-pending-banner');
        await expect(banner, k.type).toContainText('桌 E2E假桌');
        const went = page.waitForURL(new RegExp(`${NEW_URL}\\?resume=${k.type}&${k.q}$`));
        await banner.getByRole('button', { name: '去处理' }).click();
        await went;
        await expect(page.getByTestId('tables-pending'), k.type).toContainText(summary);
        await expect(page).toHaveURL(/\/crm\/dining\/tables$/);
      }
    } finally {
      await page.evaluate((key) => localStorage.removeItem(key), PENDING_KEY);
    }
  });

  test('结 ¥0、结账单反结账；桌台点单关着时页头写「桌台账单」', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台、结账、反结账，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    watchCheckouts(page, ctx);
    const closeShift = await tempShift(page);
    try {
      await setUp(page, ctx);
      // 桌台点单关着（照旧版的「桌台账单」）：页头跟着改
      await send(page, 'put', '/api/admin/dining/rules', { tablesEnabled: false });
      try {
        await page.goto(NEW_URL);
        await expect(page.getByTestId('tables-title')).toHaveText('桌台账单');
        await expect(page.getByTestId('tables-off')).toBeVisible();
      } finally {
        await send(page, 'put', '/api/admin/dining/rules', { tablesEnabled: true });
      }

      await openVia(page, C2);
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`tables-tile-${C2}`)).toHaveAttribute('data-state', 'open');
      await typeEnter(page, C2);
      await more(page, /^1\s*结账/);
      await expect(page.getByTestId('tables-ask')).toContainText('还没点菜');
      const done = nextCheckout(page);
      await pick(page, /结 ¥0\.00/);
      const co = await done;
      expect(co.totalAmount).toBe(0);
      expect(co.payments).toHaveLength(0);
      await expect(page.getByTestId('tables-recent')).toContainText(`${C2} 已结账 ¥0.00（不用收钱）`);

      // 待清台的桌 F8「结账单」：打开刚结的那张，反结账
      await expect(page.getByTestId(`tables-tile-${C2}`)).toHaveAttribute('data-state', 'dirty', { timeout: 15_000 });
      await typeEnter(page, C2);
      await more(page, /结账单（补打、反结账）/);
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText(co.checkoutNo);
      await dialog.getByTestId('checkout-void').click();
      await dialog.getByLabel('反结账原因').fill('E2E 照旧版补的');
      await dialog.getByTestId('checkout-void-confirm').click();
      await expect.poll(async () => (await getJson<CheckoutDetail>(page, `/api/frontdesk/checkouts/${co.id}`)).status, { timeout: 15_000 }).toBe('voided');
      await page.keyboard.press('Escape');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId(`tables-tile-${C2}`)).toHaveAttribute('data-state', 'open', { timeout: 15_000 });
    } finally {
      await tearDown(page, ctx);
      await closeShift();
    }
  });

  test('合并结账两桌一张单；拼台的另一张单单独结；单道菜标记；看小票', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台、点单、结账，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    watchCheckouts(page, ctx);
    const closeShift = await tempShift(page);
    try {
      await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      const recent = page.getByTestId('tables-recent');

      // 单道菜标记：两道还没做的，等叫、加急、打包，整单等叫（只是标记，不动金额）
      const s1 = await openVia(page, C1);
      await orderVia(page, s1.id, dish);
      await orderVia(page, s1.id, dish);
      await page.goto(NEW_URL);
      await typeEnter(page, C1);
      await expect(page.getByTestId(`tables-line-${dish.name}`)).toHaveCount(2, { timeout: 25_000 });
      const flags = async () => (await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s1.id}`)).pending.map((p) => ({ hold: !!p.hold, urgent: !!p.urgent, takeaway: !!p.takeaway }));
      await more(page, /这道菜的标记/);
      await pick(page, /^\d\s*等叫/);
      await expect(recent).toContainText(`${dish.name} 等叫`);
      await expect.poll(async () => (await flags()).filter((f) => f.hold).length).toBe(1);
      await more(page, /这道菜的标记/);
      await pick(page, /^\d\s*加急/);
      await expect.poll(async () => (await flags()).filter((f) => f.urgent).length).toBe(1);
      await more(page, /这道菜的标记/);
      await pick(page, /^\d\s*打包/);
      await expect.poll(async () => (await flags()).filter((f) => f.takeaway).length).toBe(1);
      await more(page, /这道菜的标记/);
      await pick(page, /整单等叫/);
      await expect(recent).toContainText('整单等叫');
      await expect.poll(async () => (await flags()).every((f) => f.hold)).toBe(true);
      expect((await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s1.id}`)).amount, '标记不动金额').toBe(dish.price * 2);

      // 看小票：右栏的点菜单，Esc 关掉
      await more(page, /看小票/);
      await expect(page.getByTestId('tables-receipt')).toBeVisible();
      await expect(page.getByTestId('tables-receipt')).toContainText(dish.name);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('tables-receipt')).toHaveCount(0);

      // 合并结账：C1（两道）+ C2（一道）一张结账单，人民币现金
      const s2 = await openVia(page, C2);
      await orderVia(page, s2.id, dish);
      await expect(page.getByTestId(`tables-tile-${C2}`)).toHaveAttribute('data-state', BUSY, { timeout: 25_000 });
      await typeEnter(page, C1);
      await more(page, /合并结账/);
      await expect(page.getByTestId('tables-ask')).toContainText(`合并结账 · ${C1}`);
      await typeEnter(page, C2);
      await expect(page.getByTestId('tables-ask')).toContainText(`结账 · ${C1} + ${C2}`);
      const merged = nextCheckout(page);
      await pick(page, /人民币现金/);
      const m = await merged;
      expect(m.totalAmount).toBe(dish.price * 3);
      expect(m.bills.map((b) => b.tableSessionId).sort()).toEqual([s1.id, s2.id].sort());
      expect(m.payments.map((p) => [p.method, p.amount])).toEqual([['cash', dish.price * 3]]);
      await expect(recent).toContainText(`${C1} + ${C2} 已结账 ${formatYuan(dish.price * 3)}`);

      // 拼台：两桌收拾好，C1 再开一桌、拼一张单，在拼的那张上点、单独结
      await cleanTables(page);
      const host = await openVia(page, C1);
      await orderVia(page, host.id, dish);
      await expect(page.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', BUSY, { timeout: 25_000 });
      await typeEnter(page, C1);
      await more(page, /^\d\s*拼台/);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`${C1} 已拼台`);
      await expect(page.getByTestId('tables-bills')).toBeVisible();
      const shared = (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.find((t) => t.name === C1)!.shared![0]!;
      await orderVia(page, shared.id, dish);
      await expect(page.getByTestId('tables-detail').getByTestId(`tables-line-${dish.name}`)).toHaveCount(1, { timeout: 25_000 });
      // 拼的那张上按回车加菜：点单页认得是拼的这一张，不说「没有开着的台」（试营业前排查，2026-12-31）
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('order-target')).toContainText(`桌 ${C1}`, { timeout: 25_000 });
      await page.goto(NEW_URL);
      await typeEnter(page, C1);
      await page.getByTestId(`tables-bill-${shared.sessionNo}`).click();
      await expect(page.getByTestId('tables-detail').getByTestId(`tables-line-${dish.name}`)).toHaveCount(1, { timeout: 25_000 });
      await more(page, /^1\s*结账/);
      const one = nextCheckout(page);
      await pick(page, /人民币现金/);
      const c = await one;
      expect(c.totalAmount).toBe(dish.price);
      expect(c.bills.map((b) => b.tableSessionId)).toEqual([shared.id]);
      // 主单照旧在用餐：写清还有一拨没结，不叫他按 F9 清台（试营业前排查，2026-12-31）
      await expect(recent).toContainText(`${C1} 拼台还有 1 拨没结`);
      expect((await sessionOf(page, C1))?.id).toBe(host.id);
    } finally {
      await tearDown(page, ctx);
      await closeShift();
    }
  });

  test('并台以后选中附台那道菜，主台又加了菜：F3 催的还是选中的那一道', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台、点单、并台，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    const closeShift = await tempShift(page);
    try {
      await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      const main = await openVia(page, C1);
      const sub = await openVia(page, C2);
      await orderVia(page, main.id, dish);
      await orderVia(page, sub.id, dish);
      await send(page, 'post', `/api/dining/tables/sessions/${main.id}/merge`, { clientKey: randomUUID(), subSessionIds: [sub.id] });
      await page.goto(NEW_URL);
      await typeEnter(page, C1);
      const rows = page.getByTestId(`tables-line-${dish.name}`);
      await expect(rows).toHaveCount(2, { timeout: 25_000 });
      // 主台一道、附台一道：↓ 选中附台（C2）那道
      await page.keyboard.press('ArrowDown');
      // 平板上又给主台加了一道：排在附台那道前面
      await orderVia(page, main.id, dish);
      await expect(rows).toHaveCount(3, { timeout: 25_000 });
      await page.keyboard.press('F3');
      await expect(page.getByTestId('tables-recent')).toContainText(`已催 ${dish.name}`);
      const rushed = async (id: number) => (await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${id}`)).pending.map((p) => p.rushCount);
      expect(await rushed(sub.id), '催的是附台那道').toEqual([1]);
      expect(await rushed(main.id), '主台新加的没动').toEqual([0, 0]);
    } finally {
      await tearDown(page, ctx);
      await closeShift();
    }
  });

  test('低消补足一起收 → 返台（同一笔反结账）→ 转挂账 → 从挂账中返台', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改低消、结账、返台，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    watchCheckouts(page, ctx);
    const closeShift = await tempShift(page);
    try {
      await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      const t = (await getJson<TablesAdmin>(page, '/api/admin/dining/tables')).tables.find((x) => x.name === C2)!;
      await send(page, 'put', `/api/admin/dining/tables/${t.id}`, { name: t.name, area: t.area, seats: t.seats, sortOrder: t.sortOrder, active: true, minSpend: 10000 });
      const s = await openVia(page, C2);
      await orderVia(page, s.id, dish);
      await page.goto(NEW_URL);
      const ask = page.getByTestId('tables-ask');
      const recent = page.getByTestId('tables-recent');
      await typeEnter(page, C2);
      await expect(page.getByTestId(`tables-line-${dish.name}`)).toBeVisible({ timeout: 25_000 });

      // 低消 ¥100、点了 ¥38：问补足；补足一起收 ¥100
      await more(page, /^1\s*结账/);
      await expect(ask).toContainText(`没到低消，差 ${formatYuan(10000 - dish.price)}`);
      await expect(ask).toContainText(`${C2}：菜 ${formatYuan(dish.price)} · 低消 ¥100.00，还差 ${formatYuan(10000 - dish.price)}`);
      await pick(page, /补足低消一起收/);
      await expect(ask).toContainText('含低消补足');
      const done = nextCheckout(page);
      await pick(page, /人民币现金/);
      const co = await done;
      expect(co.totalAmount).toBe(10000);
      expect(co.payments.map((p) => [p.method, p.amount])).toEqual([['cash', 10000]]);
      await expect(recent).toContainText(`${C2} 已结账 ¥100.00`);

      // 待清台的桌返台：同一笔反结账那张结账单，桌回到用餐中
      await expect(page.getByTestId(`tables-tile-${C2}`)).toHaveAttribute('data-state', 'dirty', { timeout: 15_000 });
      await typeEnter(page, C2);
      await more(page, /返台补低消/);
      await expect(ask).toContainText(`结账单 ${co.checkoutNo}`);
      await page.keyboard.press('1');
      await expect(recent).toContainText(`${C2} 已返台`);
      await expect(recent).toContainText(`结账单 ${co.checkoutNo} 已反结账`);
      expect((await getJson<CheckoutDetail>(page, `/api/frontdesk/checkouts/${co.id}`)).status).toBe('voided');
      const back = await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`);
      expect(back.status).toBe('open');
      expect(back.amount, '低消补足那一行随反结账作废').toBe(dish.price);

      // 转挂账：桌台空出来，单子在右栏「挂账中」
      await expect(page.getByTestId(`tables-tile-${C2}`)).toHaveAttribute('data-state', BUSY, { timeout: 15_000 });
      await more(page, /转挂账/);
      await page.keyboard.press('1');
      await expect(recent).toContainText(`${C2} 已转挂账`);
      const row = page.getByTestId(`tables-parked-${s.sessionNo}`);
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText(formatYuan(dish.price));
      expect(await sessionOf(page, C2)).toBeNull();

      // 从挂账中选这张单，F8 返台补低消：回到 C2
      await row.click();
      await expect(page.getByTestId('tables-detail')).toContainText('挂账中');
      await more(page, /返台补低消/);
      await page.keyboard.press('1');
      await expect(recent).toContainText(`${C2} 已返台`);
      await expect(row).toHaveCount(0, { timeout: 15_000 });
      expect((await sessionOf(page, C2))?.id).toBe(s.id);
    } finally {
      await tearDown(page, ctx);
      await closeShift();
    }
  });

  test('包房结单（餐厅第 4 批）：F9 提示先结单 → 菜没上不能结单 → 上齐后 F8 结单（包房没有转挂账）→ 待清台、挂账中标「已结单」→ 撤销结单回到用餐中', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会挂房型、结单，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    let roomTypeId: number | null = null;
    try {
      await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      roomTypeId = await ensureRoomType(page);
      const t = (await getJson<TablesAdmin>(page, '/api/admin/dining/tables')).tables.find((x) => x.name === C2)!;
      await send(page, 'put', `/api/admin/dining/tables/${t.id}`, { name: t.name, area: t.area, seats: t.seats, sortOrder: t.sortOrder, active: true, minSpend: 0, roomTypeId });
      const s = await openVia(page, C2);
      await orderVia(page, s.id, dish, 2);
      await page.goto(NEW_URL);
      const ask = page.getByTestId('tables-ask');
      const recent = page.getByTestId('tables-recent');
      const panel = page.getByTestId('ask-panel');
      const line = page.getByTestId(`tables-line-${dish.name}`);
      await typeEnter(page, C2);
      await expect(line).toContainText('待做', { timeout: 25_000 });

      // 包房用完餐不直接清台：F9 提示先结单
      await page.keyboard.press('F9');
      await expect(page.getByText(`${C2} 还没结单`).first()).toBeVisible();

      // F8：包房是「结单」，没有「转挂账」；菜还没上，先不能结单
      await page.keyboard.press('F8');
      await expect(panel.getByRole('button', { name: /^\d\s*结单/ })).toBeVisible();
      await expect(panel.getByRole('button', { name: /转挂账/ })).toHaveCount(0);
      await panel.getByRole('button', { name: /^\d\s*结单/ }).click();
      await expect(page.getByText(`${C2} 还有 2 份菜没上，先不能结单`).first()).toBeVisible();
      expect((await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`)).parkKind ?? 'park').toBe('park');

      // 先上一份，再用正常 F8 入口核对包房余量。仍停在提示，不发结单请求。
      const sessionPath = `/api/dining/tables/sessions/${s.id}`;
      const [item] = (await getJson<TableSessionDetail>(page, sessionPath)).pending;
      for (const action of ['start', 'done']) await send(page, 'post', `/api/kitchen/items/${item!.id}/${action}`, {});
      await send(page, 'post', `/api/kitchen/items/${item!.id}/serve`, { from: 'done', quantity: 1, servedQty: 0 });
      await expect(line).toContainText('已上 1/2', { timeout: 25_000 });
      let closeRequests = 0;
      page.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith(`${sessionPath}/room-close`)) closeRequests += 1;
      });
      await more(page, /^\d\s*结单/);
      await expect(page.getByText(`${C2} 还有 1 份菜没上，先不能结单`).first()).toBeVisible();
      expect(closeRequests).toBe(0);
      expect(await getJson<TableSessionDetail>(page, sessionPath)).toMatchObject({ status: 'open', parkKind: 'park', amount: dish.price * 2 });

      // 全上齐后正常结单。包房待清台，单子在挂账中标「已结单」。
      await send(page, 'post', `/api/kitchen/items/${item!.id}/serve`, { from: 'done', quantity: 1, servedQty: 1 });
      await page.reload();
      await expect(page.getByTestId(`tables-tile-${C2}`)).toContainText('上齐了', { timeout: 25_000 });
      await typeEnter(page, C2);
      await expect(line).toContainText('已上', { timeout: 25_000 });
      await more(page, /^\d\s*结单/);
      await expect(ask).toContainText(`结单 · ${C2} · ${formatYuan(dish.price * 2)}`);
      await page.keyboard.press('1');
      await expect(recent).toContainText(`${C2} 已结单，包房待清台`);
      await expect(page.getByTestId(`tables-tile-${C2}`)).toHaveAttribute('data-state', /^(dirty|free)$/, { timeout: 15_000 });
      expect(await sessionOf(page, C2)).toBeNull();
      const row = page.getByTestId(`tables-parked-${s.sessionNo}`);
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText(formatYuan(dish.price * 2));
      await expect(page.getByTestId(`tables-parked-closed-${s.sessionNo}`)).toHaveText('已结单');
      expect(await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`)).toMatchObject({ status: 'open', parkKind: 'close' });

      // 待清台的包房上 F8：直接有「撤销结单（单号）」（看一眼就退出）
      if ((await page.getByTestId(`tables-tile-${C2}`).getAttribute('data-state')) === 'dirty') {
        await typeEnter(page, C2);
        await page.keyboard.press('F8');
        await expect(panel.getByRole('button', { name: new RegExp(`撤销结单（${s.sessionNo}）`) })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(panel).toHaveCount(0);
      }

      // 从挂账中选这张单：标「已结单」，F8 有结账、撤销结单，没有返台补低消；撤销结单选第 1 个原因，回到用餐中
      await row.click();
      await expect(page.getByTestId('tables-detail')).toContainText('已结单');
      await page.keyboard.press('F8');
      await expect(panel.getByRole('button', { name: /^\d\s*结账/ })).toBeVisible();
      await expect(panel.getByRole('button', { name: /返台补低消/ })).toHaveCount(0);
      await panel.getByRole('button', { name: /^\d\s*撤销结单/ }).click();
      await expect(ask).toContainText(`撤销结单 · ${C2}`);
      await page.keyboard.press('1');
      await expect(recent).toContainText(`${C2} 已撤销结单，回到用餐中`);
      await expect(row).toHaveCount(0, { timeout: 15_000 });
      expect((await sessionOf(page, C2))?.id).toBe(s.id);
      await expect(page.getByTestId(`tables-tile-${C2}`)).toHaveAttribute('data-state', BUSY, { timeout: 15_000 });
      const back = await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`);
      expect(back).toMatchObject({ status: 'open', parkKind: 'park' });
    } finally {
      await tearDown(page, ctx);
      if (roomTypeId !== null) await dropRoomType(page, roomTypeId);
    }
  });

  test('用券：会员的券抵 ¥20，余下现金收', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会建会员、发券、结账，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    watchCheckouts(page, ctx);
    const closeShift = await tempShift(page);
    let memberId: number | null = null;
    try {
      await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      // 专用的券（代金券 ¥20，留在库里下次沿用）发给一位新会员
      const name = 'E2E前端线桌台券';
      type Template = { id: number; name: string; active: boolean };
      const template =
        (await getJson<Template[]>(page, '/api/coupons/templates')).find((x) => x.name === name && x.active) ??
        (await send<Template>(page, 'post', '/api/coupons/templates', { clientKey: randomUUID(), name, kind: 'cash', faceValue: 2000, validity: 'days', validDays: 7 }));
      const member = await send<{ id: number }>(page, 'post', '/api/members', { name: `E2E 桌台券${String(Date.now()).slice(-6)}`, phone: `193${String(Date.now()).slice(-8)}`, gender: 'male' });
      memberId = member.id;
      await send(page, 'post', `/api/members/${member.id}/coupons`, { clientKey: randomUUID(), templateId: template.id, quantity: 1, reason: 'E2E 桌台用券' });
      const s = await openVia(page, C1, { memberId: member.id });
      await orderVia(page, s.id, dish);
      await page.goto(NEW_URL);
      await typeEnter(page, C1);
      await expect(page.getByTestId(`tables-line-${dish.name}`)).toBeVisible({ timeout: 25_000 });
      await more(page, /^1\s*结账/);
      await pick(page, /用券/);
      await expect(page.getByTestId('tables-ask')).toContainText(name);
      // 券码可能是数字开头：敲序号再回车
      await typeEnter(page, '1');
      await expect(page.getByTestId('tables-ask')).toContainText(`还差 ${formatYuan(dish.price - 2000)}`);
      const done = nextCheckout(page);
      await pick(page, /人民币现金/);
      const co = await done;
      expect(co.totalAmount).toBe(dish.price);
      expect(co.payments.map((p) => [p.method, p.amount]).sort()).toEqual([
        ['cash', dish.price - 2000],
        ['store_coupon', 2000],
      ]);
      await expect(page.getByTestId('tables-recent')).toContainText(`券「${name}」抵 ¥20.00`);
    } finally {
      await tearDown(page, ctx);
      // 反结账退回来的券作废（会员留在库里）
      if (memberId !== null) {
        const { coupons } = await getJson<{ coupons: { id: number; state: string }[] }>(page, `/api/members/${memberId}/coupons`);
        for (const c of coupons.filter((x) => x.state === 'available')) await send(page, 'post', `/api/coupons/${c.id}/void`, { reason: 'E2E 收拾' });
      }
      await closeShift();
    }
  });
});

// 内测复盘（2027-01-01）：看板自己变了、回话晚了，接着按的键不能落到别的桌、同桌别人的单上
test.describe('前端线 · 桌台（新版）· 接着按键不落到别的桌、别的单上', () => {
  test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== '门店电脑', '会开台、点单、结账，只在门店电脑尺寸跑一次'));
  test.setTimeout(120_000);

  /** 收银在另一台机器上把这张单结了（人民币现金） */
  async function settleVia(page: Page, ctx: Ctx, sessionId: number, amount: number) {
    const body = { clientKey: randomUUID(), sessionIds: [sessionId], expectedTotal: amount, payments: amount ? [{ method: 'cash', amount, ref: '' }] : [], note: '' };
    ctx.checkouts.push((await send<CheckoutDetail>(page, 'post', '/api/dining/tables/checkout', body)).id);
  }

  for (const picked of ['拼台的那张', '主单'] as const) {
    test(`拼台的桌，选中${picked}，别处把它结了：不悄悄换成同桌另一拨的单，提示重选`, async ({ page }) => {
      await login(page, 'linlan');
      const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
      const closeShift = await tempShift(page);
      try {
        await setUp(page, ctx);
        const dish = await ensureDish(page, ctx);
        const main = await openVia(page, C1, { guestLabel: '王先生' });
        const shared = await openVia(page, C1, { guestLabel: '李小姐', share: true });
        for (const s of [main, shared]) await orderVia(page, s.id, dish);
        const [mine, name] = picked === '主单' ? [main, '王先生'] : [shared, '李小姐'];
        await page.goto(NEW_URL);
        await typeEnter(page, C1);
        await page.getByTestId(`tables-bill-${mine.sessionNo}`).click();
        await expect(page.getByTestId('tables-detail-guest')).toContainText(name);
        await expect(page.getByTestId(`tables-line-${dish.name}`)).toHaveCount(1, { timeout: 25_000 });
        await settleVia(page, ctx, mine.id, dish.price);
        // 看板 10 秒取一次：只剩另一拨的那张单了
        await expect(page.getByTestId('tables-bills')).toHaveCount(0, { timeout: 25_000 });
        await page.keyboard.press('Enter');
        await page.waitForTimeout(600);
        await expect(page, '没有去给另一拨加菜').toHaveURL(new RegExp(`${NEW_URL}$`));
        await expect(page.getByText('刚才选中的那张单已经不在这张桌上了').first()).toBeVisible();
        await expect(page.getByTestId('tables-detail')).not.toContainText(formatYuan(dish.price));
        // 自己再选一次，照常加菜
        await typeEnter(page, C1);
        await expect(page.getByTestId('tables-detail-guest')).toContainText(picked === '主单' ? '李小姐' : '王先生');
      } finally {
        await tearDown(page, ctx);
        await closeShift();
      }
    });
  }

  test('拼台两拨先后在这一页结：结完一张谁也不选，剩下那张结完、桌还选着，按 F9 照常清台', async ({ page }) => {
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    watchCheckouts(page, ctx);
    const closeShift = await tempShift(page);
    try {
      await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      const main = await openVia(page, C1, { guestLabel: '王先生' });
      const shared = await openVia(page, C1, { guestLabel: '李小姐', share: true });
      for (const s of [main, shared]) await orderVia(page, s.id, dish);
      await page.goto(NEW_URL);
      const recent = page.getByTestId('tables-recent');
      await typeEnter(page, C1);
      await page.getByTestId(`tables-bill-${shared.sessionNo}`).click();
      await expect(page.getByTestId('tables-detail-guest')).toContainText('李小姐');
      await expect(page.getByTestId(`tables-line-${dish.name}`)).toHaveCount(1, { timeout: 25_000 });
      await more(page, /^1\s*结账/);
      await pick(page, /人民币现金/);
      await expect(recent).toContainText(`${C1} 拼台还有 1 拨没结`);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(600);
      await expect(page, '没有去给主单加菜').toHaveURL(new RegExp(`${NEW_URL}$`));
      expect((await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${main.id}`)).status).toBe('open');

      await typeEnter(page, C1);
      await expect(page.getByTestId('tables-detail-guest')).toContainText('王先生');
      await more(page, /^1\s*结账/);
      await pick(page, /人民币现金/);
      await expect(recent).toContainText('收拾好按 F9 清台');
      await page.keyboard.press('F9');
      await expect(recent).toContainText(`${C1} 已清台`);
    } finally {
      await tearDown(page, ctx);
      await closeShift();
    }
  });

  test('空桌按住回车不放：停在问几位，不会一路答完、开出一张没挂手牌的桌', async ({ page }) => {
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    try {
      await setUp(page, ctx);
      await page.goto(NEW_URL);
      const ask = page.getByTestId('tables-ask');
      await typeEnter(page, T1);
      await expect(ask).toContainText(`开台 ${T1}`);
      await page.keyboard.press('Escape');
      await expect(ask).not.toContainText(`开台 ${T1}`);
      await expect(page.getByTestId('tables-detail')).toContainText(T1);
      // 第二下起是系统自动重复的
      for (let i = 0; i < 12; i++) {
        await page.keyboard.down('Enter');
        await page.waitForTimeout(60);
      }
      await page.keyboard.up('Enter');
      await page.waitForTimeout(600);
      expect(await sessionOf(page, T1), '桌没有开').toBeNull();
      await expect(ask).toContainText('直接回车按 4 座');
      await page.keyboard.press('Escape');
    } finally {
      await tearDown(page, ctx);
    }
  });

  test('F5 改人数问着的时候，别处登记了会员、改了称呼：只改人数，会员和称呼还在', async ({ page }) => {
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    try {
      await setUp(page, ctx);
      const member = await send<{ id: number }>(page, 'post', '/api/members', { name: `E2E 桌台会员${String(Date.now()).slice(-6)}`, phone: `191${String(Date.now()).slice(-8)}`, gender: 'male' });
      const s = await openVia(page, C1);
      const now = () => getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`);
      await page.goto(NEW_URL);
      const ask = page.getByTestId('tables-ask');
      await typeEnter(page, C1);
      await page.keyboard.press('F5');
      await expect(ask).toContainText('改人数');
      await send(page, 'put', `/api/dining/tables/sessions/${s.id}`, { guests: 2, guestLabel: '张先生', memberId: member.id });
      await typeEnter(page, '5');
      await expect(ask).toContainText('桌台备注');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('称呼、会员');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('tables-recent')).toContainText(`${C1} 现在 5 位`);
      expect(await now()).toMatchObject({ guests: 5, guestLabel: '张先生', member: { id: member.id } });

      // 反过来：只登记称呼，别处刚改的人数不写回旧的
      await page.keyboard.press('F5');
      await expect(ask).toContainText('改人数');
      await send(page, 'put', `/api/dining/tables/sessions/${s.id}`, { guests: 8, guestLabel: '张先生', memberId: member.id });
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('桌台备注');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('称呼、会员');
      await typeEnter(page, '靠窗');
      await expect(page.getByTestId('tables-recent')).toContainText(`${C1} 现在 8 位`);
      expect(await now()).toMatchObject({ guests: 8, guestLabel: '靠窗', member: { id: member.id } });
    } finally {
      await tearDown(page, ctx);
    }
  });

  test('敲同组的牌号、看板还没回来就选了别的桌：回来以后还在自己选的那桌，只说牌在哪', async ({ page }) => {
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    let release = async () => {};
    try {
      await setUp(page, ctx);
      const tags = async () => (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags;
      const [main, other] = (await tags()).filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse();
      await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [main!, other!].map((t) => ({ tagCode: t.code, zone: 'male', guestLabel: 'E2E前端线桌台' })) });
      for (const t of await tags()) if (t.visit && [main!.code, other!.code].includes(t.code)) ctx.visits.push(t.visit.id);
      await openVia(page, T1, { guestLabel: `主牌 ${main!.code}` });
      await openVia(page, C1);
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', 'open');
      const title = page.getByTestId('tables-detail').locator('b').first();
      release = await holdBoard(page, '/api/frontdesk/board');
      await typeEnter(page, other!.code);
      await typeEnter(page, C1);
      await expect(title).toContainText(C1);
      await release();
      await expect(page.getByText(`手牌 ${other!.code} 在 ${T1}（同组的牌，主牌 ${main!.code}）`).first()).toBeVisible();
      await page.waitForTimeout(300);
      await expect(title).toContainText(C1);

      // 没选别的桌：照旧跳到那一桌
      await typeEnter(page, other!.code);
      await expect(title).toContainText(T1);
    } finally {
      await release();
      await tearDown(page, ctx);
    }
  });

  test('结完账看板还没刷新就按 F9：认得已经结了，直接清台', async ({ page }) => {
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    watchCheckouts(page, ctx);
    const closeShift = await tempShift(page);
    let release = async () => {};
    try {
      await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      const s = await openVia(page, C1);
      await orderVia(page, s.id, dish);
      await page.goto(NEW_URL);
      const ask = page.getByTestId('tables-ask');
      const recent = page.getByTestId('tables-recent');
      await typeEnter(page, C1);
      await expect(page.getByTestId(`tables-line-${dish.name}`)).toBeVisible({ timeout: 25_000 });
      await more(page, /^1\s*结账/);
      await expect(ask).toContainText(`结账 · ${C1}`);
      release = await holdBoard(page, '/api/dining/tables');
      await pick(page, /人民币现金/);
      await expect(recent).toContainText(`${C1} 已结账`);
      await page.keyboard.press('F9');
      await expect(recent).toContainText(`${C1} 已清台`);
    } finally {
      await release();
      await tearDown(page, ctx);
      await closeShift();
    }
  });

  test('清完台看板还没刷新就按回车：认得已经清了，直接问几位', async ({ page }) => {
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    const closeShift = await tempShift(page);
    let release = async () => {};
    try {
      await setUp(page, ctx);
      const dish = await ensureDish(page, ctx);
      const s = await openVia(page, C1);
      await orderVia(page, s.id, dish);
      await settleVia(page, ctx, s.id, dish.price);
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', 'dirty');
      await typeEnter(page, C1);
      await expect(page.getByTestId('tables-detail').locator('b').first()).toContainText(C1);
      release = await holdBoard(page, '/api/dining/tables');
      await page.keyboard.press('F9');
      await expect(page.getByTestId('tables-recent')).toContainText(`${C1} 已清台`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('tables-ask')).toContainText(`开台 ${C1}`);
      await page.keyboard.press('Escape');
    } finally {
      await release();
      await tearDown(page, ctx);
      await closeShift();
    }
  });

  test('转完台看板还没刷新就按回车：是给转过去的那桌加菜，不问几位', async ({ page }) => {
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    let release = async () => {};
    try {
      await setUp(page, ctx);
      await openVia(page, C1);
      await page.goto(NEW_URL);
      const ask = page.getByTestId('tables-ask');
      await typeEnter(page, C1);
      await expect(page.getByTestId('tables-detail')).toContainText('E2E 照旧版');
      await page.keyboard.press('F6');
      await typeEnter(page, C2);
      await expect(ask).toContainText(`转台：${C1} → ${C2}`);
      release = await holdBoard(page, '/api/dining/tables');
      await page.keyboard.press('1');
      await expect(page.getByTestId('tables-recent')).toContainText(`已转到 ${C2}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('order-target')).toContainText(`桌 ${C2}`);
    } finally {
      await release();
      await tearDown(page, ctx);
    }
  });

  test('转台还没回来就选了别的桌：转完还在自己选的那桌，不拉去转过去的那桌', async ({ page }) => {
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    try {
      await setUp(page, ctx);
      await openVia(page, C1);
      await openVia(page, T1);
      await page.goto(NEW_URL);
      const title = page.getByTestId('tables-detail').locator('b').first();
      await typeEnter(page, C1);
      await expect(title).toContainText(C1);
      await page.keyboard.press('F6');
      await typeEnter(page, C2);
      await expect(page.getByTestId('tables-ask')).toContainText(`转台：${C1} → ${C2}`);
      await page.route(/\/api\/dining\/tables\/sessions\/\d+\/move$/, async (route) => {
        await new Promise((done) => setTimeout(done, 1500));
        await route.continue().catch(() => undefined);
      });
      const posted = page.waitForRequest((r) => r.url().endsWith('/move'));
      await page.keyboard.press('1');
      await posted;
      await typeEnter(page, T1);
      await expect(title).toContainText(T1);
      await expect(page.getByTestId('tables-recent')).toContainText(`已转到 ${C2}`);
      await page.waitForTimeout(300);
      await expect(title).toContainText(T1);
    } finally {
      await tearDown(page, ctx);
    }
  });
});

test.describe('前端线 · 桌台（新版）· F5 会员那一问认会员码（T-M27）', () => {
  test('扫码盒快扫、慢的读卡器打会员码：字进框、交 yuzu 校验，不当刷卡吞掉；认出来登记会员（结账能用储值），过期的写原因', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台、登记会员，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    // 会员码要小程序绑定和签名密钥，演示库没有：拦下校验那一步（GET /api/mp-codes/:code），对上的给这位会员、别的照 yuzu 回过期
    const GOOD = '8000123456789012';
    const STALE = '9000000123456789012';
    const asked: string[] = [];
    try {
      await setUp(page, ctx);
      const created = await send<{ id: number }>(page, 'post', '/api/members', { name: `E2E 桌台会员码${String(Date.now()).slice(-6)}`, phone: `192${String(Date.now()).slice(-8)}`, gender: 'male' });
      const member = await getJson<{ id: number; memberNo: string; name: string }>(page, `/api/members/${created.id}`);
      await page.route('**/api/mp-codes/*', async (route) => {
        const code = new URL(route.request().url()).pathname.split('/').pop()!;
        asked.push(code);
        if (code === GOOD) await route.fulfill({ status: 200, json: { memberId: member.id, memberNo: member.memberNo, name: member.name } });
        else await route.fulfill({ status: 410, json: { error: { code: 'CODE_EXPIRED', message: '会员码过期或不对（或微信已解绑），请让客人刷新后再扫' } } });
      });
      const s = await openVia(page, C1);
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', BUSY);
      const ask = page.getByTestId('tables-ask');
      const recent = page.getByTestId('tables-recent');
      const input = page.getByTestId('tables-input');
      const toMemberAsk = async () => {
        await typeEnter(page, C1);
        await page.keyboard.press('F5');
        await expect(ask).toContainText('改人数');
        await page.keyboard.press('Enter');
        await expect(ask).toContainText('桌台备注');
        await page.keyboard.press('Enter');
        await expect(ask).toContainText(`${C1} · 称呼、会员`);
        await input.focus();
      };

      // 扫码盒（8 毫秒一个字，带时间戳发）：16 位会员码进框、回车交 yuzu 校验，登记这位会员
      await toMemberAsk();
      await swipe(page, GOOD, 8, true);
      await expect(recent).toContainText(`会员 ${member.name}（${member.memberNo}）`);
      expect(asked).toEqual([GOOD]);
      await expect(page.getByText('刷卡没有读')).toHaveCount(0);
      expect((await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`)).member?.id).toBe(member.id);
      // 结账核对里有这位会员（能用储值）
      const pv = await getJson<{ members: { id: number }[] }>(page, `/api/dining/tables/checkout-preview?ids=${s.id}`);
      expect(pv.members.map((m) => m.id)).toContain(member.id);

      // 慢的读卡器（80 毫秒一个字）打 19 位：照样进框、交校验；过期的写原因，会员不变
      await toMemberAsk();
      await swipe(page, STALE, 80);
      await expect(recent).toContainText('会员码没认出来');
      await expect(recent).toContainText('会员码过期或不对');
      expect(asked).toEqual([GOOD, STALE]);
      await expect(page.getByText('刷卡没有读')).toHaveCount(0);
      expect((await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`)).member?.id).toBe(member.id);
    } finally {
      await page.unroute('**/api/mp-codes/*');
      await tearDown(page, ctx);
    }
  });
});

// 8.3.25 换到原地址、旧版删了（QM9、QM10）：旧版 dining-tables.spec.ts 的「开台响应丢失」改到新版
test.describe('前端线 · 桌台（新版）· 平板手牌开的台（#661）', () => {
  test('看板写平板开的台、F7 不并台；F9 问「清台 …（平板开的台 · 手牌 X）」，「还在吃」不发请求，「清台」带这次开台清掉、桌子空出来（只读，看板与清台用改过的接口固定）', async ({ page }) => {
    // 演示库没有平板手牌开的台：只把这一页取到的看板多放一张（不动真的桌台），清台请求在浏览器里接住；服务端的清台见 tests/emenu-tag-open.test.ts
    const TABLE = 990_661;
    const SESSION = 990_662;
    const NAME = 'E2E平板桌';
    const clears: Record<string, unknown>[] = [];
    let cleared = false;
    await login(page, 'linlan');
    await page.route(
      (url) => url.pathname === '/api/dining/tables',
      async (route) => {
        const res = await route.fetch();
        const real = (await res.json()) as TablesBoard;
        const now = new Date().toISOString();
        const session = {
          id: SESSION,
          sessionNo: 'E2E-平板开台',
          tableId: TABLE,
          guests: 3,
          guestLabel: '手牌 T661',
          memberId: null,
          memberName: null,
          openedAt: now,
          openedByName: '开台平板',
          amount: 0,
          lineCount: 0,
          pendingDishes: 0,
          mergedInto: null,
          oldestWaitingAt: null,
          kind: 'tag' as const,
        };
        const tile = {
          id: TABLE,
          name: NAME,
          area: real.tables[0]?.area ?? '',
          seats: 4,
          sortOrder: 0,
          active: true,
          state: 'available' as const,
          maintenanceReason: null,
          maintenanceUntil: null,
          stateSince: now,
          session: cleared ? null : session,
        };
        await route.fulfill({ response: res, json: { ...real, tables: [tile, ...real.tables] } });
      },
    );
    await page.route(`**/api/dining/tables/sessions/${SESSION}`, (route) =>
      route.fulfill({
        json: {
          id: SESSION,
          sessionNo: 'E2E-平板开台',
          status: 'open',
          tableId: TABLE,
          tableName: NAME,
          area: '',
          guests: 3,
          guestLabel: '手牌 T661',
          member: null,
          openedAt: new Date().toISOString(),
          openedByName: '开台平板',
          closedAt: null,
          closeReason: null,
          billId: 0,
          billNo: '',
          amount: 0,
          lines: [],
          pending: [],
          moves: [],
          mergedInto: null,
          merged: [],
        } satisfies TableSessionDetail,
      }),
    );
    await page.route(`**/api/dining/tables/${TABLE}/clear`, async (route) => {
      clears.push(route.request().postDataJSON() as Record<string, unknown>);
      cleared = true;
      await route.fulfill({ json: { eventId: 990_663, tableId: TABLE, kind: 'clear', at: new Date().toISOString(), replayed: false } });
    });
    await page.goto(NEW_URL);
    const tile = page.getByTestId(`tables-tile-${NAME}`);
    await expect(tile).toHaveAttribute('data-state', 'open');
    await tile.click();
    await expect(page.getByTestId('tables-detail')).toContainText('平板开的台：菜记在客人手牌上、离店时在前台一起结，这里不结账，吃完 F9 清台');
    // F7 并台：平板开的台不并，说一句、不问哪桌
    await page.getByTestId('tables-input').focus();
    await page.keyboard.press('F7');
    await expect(page.getByText(`${NAME} 是平板开的台，不用并台`).first()).toBeVisible();
    await expect(page.getByTestId('ask-panel')).toHaveCount(0);
    // F9 先问一句；「还在吃」什么都不发
    const ask = page.getByTestId('tables-ask');
    await page.keyboard.press('F9');
    await expect(ask).toContainText(`清台 ${NAME}（平板开的台 · 手牌 T661）`);
    await page
      .getByTestId('ask-panel')
      .getByRole('button', { name: /还在吃/ })
      .click();
    await expect(page.getByTestId('ask-panel')).toHaveCount(0);
    expect(clears).toEqual([]);
    await expect(tile).toHaveAttribute('data-state', 'open');
    // 再按 F9 选「清台」：只清确认时看到的这一次开台（带开台号），桌子空出来
    await page.keyboard.press('F9');
    await page
      .getByTestId('ask-panel')
      .getByRole('button', { name: /^1?\s*清台/ })
      .click();
    await expect(page.getByTestId('tables-recent')).toContainText(`${NAME} 已清台`);
    expect(clears).toHaveLength(1);
    expect(clears[0]).toMatchObject({ sessionId: SESSION, clientKey: expect.any(String) });
    await expect(tile).toHaveAttribute('data-state', 'free', { timeout: 15_000 });
  });
});

// 店主 2027-01-02（docs/EMENU_BUFFET_DRINKS.md 第 6 节，MX6）：自助桌上的酒水记客人手牌，桌台页只列出来看
test.describe('前端线 · 桌台（新版）· 自助桌另收费的酒水', () => {
  test('自助桌的详情：桌上 ¥0，另有一段「另收费酒水 · 记在手牌」按手牌列名字、份数、上没上、多少钱', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台、点单，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    const AREA = 'E2E 桌台自助区';
    const TABLE = 'E2E桌台自助桌';
    const STATION = 'E2E 桌台自助档口';
    const FOOD = { name: 'E2E 桌台自助烤鱼', price: 6800, category: 'E2E 自助', slot: 'restaurant:餐饮' };
    const BEER = { name: 'E2E 桌台瓶装啤酒', price: 1800, category: 'E2E 自助酒水', slot: 'restaurant:酒水' };
    await login(page, 'linlan');
    const owner = page.request;
    const restoreRules = await patchDining(owner, { tablesEnabled: true });
    let guests: TagGuest[] = [];
    try {
      await placeTables(owner, AREA, [TABLE], true);
      const stationId = await ensureStation(owner, STATION);
      const food = await fixtureDish(owner, { ...FOOD, stationId });
      const beer = await fixtureDish(owner, { ...BEER, stationId });
      guests = await checkinGuests(owner, 2, 'E2E 桌台自助酒水');
      const [a, b] = guests as [TagGuest, TagGuest];
      const session = await send<TableSessionDetail>(page, 'post', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: (await tileOf(owner, TABLE)).id, guests: 2 });
      const order = (g: TagGuest, lines: { itemId: number; quantity: number }[], expectedTotal: number, expectedPaid: number) =>
        send(page, 'post', `/api/dining/tables/sessions/${session.id}/orders`, { clientKey: randomUUID(), lines, expectedTotal, expectedPaid, visitId: g.visitId, tagCode: g.tag });
      await order(
        a,
        [
          { itemId: food, quantity: 1 },
          { itemId: beer, quantity: 3 },
        ],
        FOOD.price + 3 * BEER.price,
        3 * BEER.price,
      );
      await order(b, [{ itemId: beer, quantity: 1 }], BEER.price, BEER.price);

      await page.goto(NEW_URL);
      await page.getByTestId(`tables-tile-${TABLE}`).click();
      const detail = page.getByTestId('tables-detail');
      await expect(detail).toContainText(FOOD.name);
      const drinks = detail.getByTestId('tables-tag-drinks');
      await expect(drinks).toContainText('另收费酒水 · 记在手牌');
      await expect(drinks).toContainText('¥72.00');
      await expect(drinks).not.toContainText(FOOD.name);
      const mine = drinks.getByTestId(`tables-tag-drinks-${a.tag}`);
      await expect(mine).toContainText(`手牌 ${a.tag}`);
      await expect(mine).toContainText(`${BEER.name} ×3`);
      await expect(mine).toContainText('差 3 份没上');
      await expect(mine).toContainText('¥54.00');
      await expect(drinks.getByTestId(`tables-tag-drinks-${b.tag}`)).toContainText('¥18.00');
      await expect(drinks).toContainText('不算在这张桌里');
      await expectFits(page);
      // 桌上的金额里没有酒水
      expect((await sessionAt(owner, TABLE)).amount).toBe(0);
    } finally {
      await clearPlace(owner, AREA, [TABLE]);
      for (const g of guests) await cancelGuest(owner, g);
      await offDish(owner, FOOD.name);
      await offDish(owner, BEER.name);
      await offStation(owner, STATION);
      await restoreRules();
    }
  });
});

test.describe('前端线 · 桌台（新版）· 换到原地址（8.3.25）', () => {
  test('开台响应丢失：右下记着待确认、刷新后横幅还在，在别的页「去处理」回到原地址那一笔；网络恢复查回已生效，只开了一次', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const ctx: Ctx = { tablesEnabled: null, visits: [], checkouts: [] };
    try {
      await setUp(page, ctx);
      // 开台请求真实到达服务器并生效，但浏览器收不到响应；查回也先连不上
      await page.route(
        '**/api/dining/tables/open',
        async (route) => {
          await route.fetch();
          await route.abort('connectionreset');
        },
        { times: 1 },
      );
      await page.route('**/api/frontdesk/ops/*', (route) => route.abort('connectionreset'));
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`tables-tile-${C1}`)).toHaveAttribute('data-state', 'free');
      const ask = page.getByTestId('tables-ask');
      await typeEnter(page, C1);
      await expect(ask).toContainText('不用手牌，桌台结账');
      await typeEnter(page, '2');
      const pending = page.getByTestId('tables-pending');
      await expect(pending).toContainText(`桌 ${C1}`);
      await expect(pending.getByTestId('pending-op')).toBeVisible();

      // 刷新后顶部横幅还在；在别的页点「去处理」回到桌台的原地址（新版），右下打开那一笔
      await page.reload();
      const banner = page.getByTestId('frontdesk-pending-banner');
      await expect(banner).toContainText(`桌 ${C1}`);
      await expect(banner).toContainText('开台');
      await page.goto('/crm/lockers');
      await banner.getByRole('button', { name: '去处理' }).click();
      await expect(page).toHaveURL(/\/crm\/dining\/tables$/);
      await expect(pending).toContainText(`桌 ${C1}`);

      // 网络恢复：查回已生效，只开了一次
      await page.unroute('**/api/frontdesk/ops/*');
      await pending.getByTestId('pending-check').click();
      await expect(page.getByTestId('tables-recent')).toContainText(`${C1} 那一笔核对过了：已经开台`);
      await expect(pending).toHaveCount(0);
      await expect(banner).toHaveCount(0);
      const board = await getJson<TablesBoard>(page, '/api/dining/tables');
      expect(board.tables.filter((t) => t.name === C1 && t.session).map((t) => t.session!.guests)).toEqual([2]);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, ctx);
    }
  });
});

test.describe('前端线 · 桌台（新版）· 三台目标设备', () => {
  test('五个尺寸下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量五个尺寸，只在门店电脑这一组跑一次');
    for (const v of SIZES) await checkSize(browser, v);
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('tables-desk')).toBeVisible();
    await expect(page.getByTestId('tables-input')).toBeVisible();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

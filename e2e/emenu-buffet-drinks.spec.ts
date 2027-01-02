// 平板免密选区点单与酒水另收费（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2、3、9 节）：接真的门店系统，一个接口都不拦。
// ① iPad 横屏 1194×834 走完整条业务：打开平板（不锁、不要密码）→ 选区域 → 选桌 → 手牌和人数 → 菜单（只读，什么都没开）→ 2 份小炒肉、3 份青岛啤酒
//    → 确认框两行数 → 密码错了什么都不丢、对了下成 → 自动回选桌页；桌台账单 ¥0、手牌账单 ¥54.00、两张出品单；第二张手牌接着点、
//    已下单要密码、员工密码直进、返回留着没下的菜；有菜没上清不了台，上齐了清掉、酒水还在手牌上；收费区照菜单价全记手牌；退出要密码。
// ② iPad 竖屏 834×1194 把主要的屏再走一遍。
// 每一屏都量：不横向滚动、主要按键不小于 44 像素、弹窗不出屏幕。设了 E2E_SHOTS 时把每一屏存到那个目录（2 倍清晰度），平时不存。
// 依赖演示数据（店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。专用的桌、位置、菜单、平板账号用完停用，菜下架，菜退掉、来访撤销，
// 餐饮与平板点餐的设置改回原样，可重复执行。
import { expect, request, test, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { KitchenBoard } from '../src/shared/dining';
import { MEAL_PERIOD_KEYS } from '../src/shared/dining-meals';
import type { EmenuAdmin } from '../src/shared/emenu';
import type { EmenuMenuAdmin } from '../src/shared/emenu-menus';
import { formatYuan } from '../src/shared/money';
import type { StaffRecord } from '../src/shared/types';
import { call, cancelGuest, checkinGuests, clearPlace, patchDining, placeTables, serveTable, sessionAt, tileOf, visitOf, type TagGuest } from './buffet-drinks';
import { ensureDish, ensureStation, offDish, offStation } from './dish-fixture';
import { expectDesk, fillSeat } from './emenu-tablet';
import { expectFits, settleAnimations } from './fits';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const SHOTS = process.env.E2E_SHOTS;
const BUFFET = { area: '三楼自助餐厅', tables: ['Z1', 'Z2', 'Z3'] };
const HALL = { area: '二楼餐厅', tables: ['A1', 'A2'] };
const STATION = 'E2E 三楼中厨';
const PORK = { name: '小炒肉', price: 4800, slot: 'restaurant:餐饮', category: 'E2E 三楼热菜' };
const BEER = { name: '青岛啤酒', price: 1800, slot: 'restaurant:酒水', category: 'E2E 三楼酒水' };
const MENU = '三楼与二楼菜单';
const PAD = { username: 'e2ebuffetpad', displayName: '三楼平板', password: 'e2e-buffet-2027' };

let owner: APIRequestContext;
/** 前台（在收银、桌台页那边看账的人） */
let clerk: APIRequestContext;
let pin = '';
let zoneOf: Record<string, number> = {};
let item = { pork: 0, beer: 0 };
/** 平板菜单上的菜（图文卡）编号 */
let card = { pork: 0, beer: 0 };
let menuId = 0;
let guests: TagGuest[] = [];
/** 收尾：先停菜单、撤桌，再撤来访，再倒着改回设置 */
const places: (() => Promise<unknown>)[] = [];
const undo: (() => Promise<unknown>)[] = [];

const signIn = async (username: string) => {
  const api = await request.newContext({ baseURL: BASE });
  await call(api, 'post', '/api/auth/login', { username, password: 'yuzu2026' });
  return api;
};

/** 店主：位置与桌、两道菜、一份两个位置都用的菜单、平板账号、服务员的点单密码 */
async function prepare() {
  undo.push(await patchDining(owner, { enabled: true, tablesEnabled: true, trackServed: true }));
  zoneOf = { [BUFFET.area]: await placeTables(owner, BUFFET.area, BUFFET.tables, true), [HALL.area]: await placeTables(owner, HALL.area, HALL.tables, false) };
  places.push(() => clearPlace(owner, BUFFET.area, BUFFET.tables));
  places.push(() => clearPlace(owner, HALL.area, HALL.tables));
  const stationId = await ensureStation(owner, STATION);
  undo.push(() => offStation(owner, STATION));
  item = { pork: await ensureDish(owner, { ...PORK, stationId }), beer: await ensureDish(owner, { ...BEER, stationId }) };
  undo.push(() => offDish(owner, item.pork));
  undo.push(() => offDish(owner, item.beer));

  const menus = async () => (await call<{ menus: EmenuMenuAdmin[] }>(owner, 'get', '/api/admin/emenu/menus')).menus;
  const fields = { name: MENU, nameEn: 'Menu', zoneIds: Object.values(zoneOf), rooms: false, allZones: false, periods: [...MEAL_PERIOD_KEYS], active: true, sortOrder: 0 };
  const old = (await menus()).find((m) => m.name === MENU);
  if (old) await call(owner, 'put', `/api/admin/emenu/menus/${old.id}`, { ...old, ...fields });
  else await call(owner, 'post', '/api/admin/emenu/menus', fields);
  menuId = (await menus()).find((m) => m.name === MENU)!.id;
  // 位置停用以后菜单就存不了了：先停菜单
  places.unshift(async () => {
    const now = (await menus()).find((m) => m.id === menuId)!;
    await call(owner, 'put', `/api/admin/emenu/menus/${menuId}`, { ...now, active: false });
  });

  let admin = await call<EmenuAdmin>(owner, 'get', '/api/admin/emenu');
  const was = { enabled: admin.rules.enabled, requirePin: admin.rules.requirePin, textSize: admin.rules.textSize };
  undo.push(async () => call(owner, 'put', '/api/admin/emenu/rules', { rev: (await call<EmenuAdmin>(owner, 'get', '/api/admin/emenu')).rulesRev, ...was }));
  admin = await call<EmenuAdmin>(owner, 'put', '/api/admin/emenu/rules', { rev: admin.rulesRev, enabled: true, requirePin: true });
  for (const [name, itemId] of [
    [PORK.name, item.pork],
    [BEER.name, item.beer],
  ] as const) {
    const cur = admin.dishes.find((d) => d.specs.some((s) => s.itemId === itemId));
    const body = { name, specs: [{ itemId }] };
    admin = cur
      ? await call<EmenuAdmin>(owner, 'put', `/api/admin/emenu/dishes/${cur.id}`, { ...body, active: true, version: cur.version })
      : await call<EmenuAdmin>(owner, 'post', '/api/admin/emenu/dishes', body);
  }
  const cardOf = (itemId: number) => admin.dishes.find((d) => d.specs.some((s) => s.itemId === itemId))!.id;
  card = { pork: cardOf(item.pork), beer: cardOf(item.beer) };
  const cat = () => admin.categories.find((c) => c.menuId === menuId && c.name === '家常菜与酒水')!;
  if (!cat()) admin = await call<EmenuAdmin>(owner, 'post', '/api/admin/emenu/categories', { menuId, name: '家常菜与酒水', nameEn: 'HOME STYLE' });
  await call(owner, 'put', `/api/admin/emenu/categories/${cat().id}/pages`, { version: cat().version, pages: [{ layout: 'duo_row', dishIds: [card.pork, card.beer] }] });

  const staff = () => call<StaffRecord[]>(owner, 'get', '/api/staff');
  const pad = (await staff()).find((s) => s.username === PAD.username);
  if (!pad) await call(owner, 'post', '/api/staff', { username: PAD.username, displayName: PAD.displayName, role: 'tablet', duties: [] });
  else if (!pad.active) await call(owner, 'put', `/api/staff/${pad.id}`, { displayName: PAD.displayName, role: 'tablet', duties: [], active: true });
  const all = await staff();
  const padId = all.find((s) => s.username === PAD.username)!.id;
  undo.push(() => call(owner, 'put', `/api/staff/${padId}`, { displayName: PAD.displayName, role: 'tablet', duties: [], active: false }));
  const { temporaryPassword } = await call<{ temporaryPassword: string }>(owner, 'post', `/api/staff/${padId}/reset-password`);
  const first = await request.newContext({ baseURL: BASE });
  await call(first, 'post', '/api/auth/login', { username: PAD.username, password: temporaryPassword });
  await call(first, 'post', '/api/auth/change-password', { currentPassword: temporaryPassword, newPassword: PAD.password });
  await first.dispose();
  pin = (await call<{ pin: string }>(owner, 'post', `/api/staff/${all.find((s) => s.username === 'xiaozhou')!.id}/order-pin`)).pin;

  guests = await checkinGuests(clerk, 3, 'E2E 三楼客人');
}

test.beforeAll(async ({}, info) => {
  if (info.project.name !== '门店电脑') return;
  test.setTimeout(120_000);
  owner = await signIn('linlan');
  clerk = await signIn('xiaozhou');
  await prepare();
});
test.afterAll(async ({}, info) => {
  if (info.project.name !== '门店电脑') return;
  test.setTimeout(120_000);
  // 哪一步没收成照样把别的收完，最后一起报
  const failed: unknown[] = [];
  for (const step of [...places, ...guests.map((g) => () => cancelGuest(owner, g)), ...undo.reverse()]) await step().catch((e: unknown) => failed.push(e));
  await clerk.dispose();
  await owner.dispose();
  expect(failed, '收尾').toEqual([]);
});

// ───────────────────────── 平板上的几步 ─────────────────────────

async function openTablet(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, deviceScaleFactor: 2, hasTouch: true, reducedMotion: 'reduce', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await call(ctx.request, 'post', '/api/auth/login', { username: PAD.username, password: PAD.password });
  const page = await ctx.newPage();
  // 一个接口都不拦，只记下发出去的写请求：下单之前应该一条都没有（构建版的页面带只报告的内容安全策略，浏览器报到 csp-report 的只记日志，不算）
  const writes: string[] = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (r.method() !== 'GET' && pathname.startsWith('/api/') && pathname !== '/api/csp-report') writes.push(pathname);
  });
  return { page, writes };
}

/** 手指点得到的高度：从正中往上往下一格一格试，落在这个键（或键里的东西）上才算。看上去矮、点按区域放大过的键照实际算 */
const tapHeight = (key: Locator) =>
  key.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    const mine = (at: number) => {
      const hit = document.elementFromPoint(x, at);
      return !!hit && el.contains(hit);
    };
    if (!mine(y)) return 0;
    let [up, down] = [0, 0];
    while (up < 60 && mine(y - up - 0.5)) up += 0.5;
    while (down < 60 && mine(y + down + 0.5)) down += 0.5;
    return up + down;
  });

/** 一屏的几样：不横向滚动、主要按键不小于 44、弹窗整个在屏幕里；设了 E2E_SHOTS 就存图 */
async function checkScreen(page: Page, shot: string, { keys = [], dialog, settle = true }: { keys?: (string | Locator)[]; dialog?: Locator; settle?: boolean } = {}) {
  if (settle) await settleAnimations(page);
  const view = page.viewportSize()!;
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${shot}：不横向滚动`).toBeLessThanOrEqual(0);
  if (await page.getByTestId('emenu-desk').isVisible()) await expectFits(page);
  if (dialog) {
    const out = await dialog.evaluate((el) => {
      // 里面能滚的那一块自己裁掉的不算
      const clipped = (x: Element) => {
        for (let p = x.parentElement; p && p !== el.parentElement; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') return true;
        return false;
      };
      return [el, ...el.querySelectorAll('*')]
        .filter((x) => !clipped(x))
        .map((x) => ({ r: x.getBoundingClientRect(), what: `${x.getAttribute('data-testid') ?? x.tagName}「${(x.textContent ?? '').slice(0, 16)}」` }))
        .filter(({ r }) => r.width > 0 && r.height > 0 && (r.left < -1 || r.top < -1 || r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1))
        .map(({ what }) => what)
        .slice(0, 5);
    });
    expect(out, `${shot}：弹窗整个在 ${view.width}×${view.height} 里`).toEqual([]);
  }
  const small: string[] = [];
  for (const k of keys) {
    const at = typeof k === 'string' ? page.getByTestId(k).first() : k;
    await expect(at, `${shot} ${typeof k === 'string' ? k : ''}`).toBeVisible();
    const h = await tapHeight(at);
    if (h < 44) small.push(`${(await at.getAttribute('data-testid')) ?? (await at.innerText())} 只有 ${h}`);
  }
  expect.soft(small, `${shot}：主要按键不小于 44 像素`).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${shot}.png` });
}

const dialogOf = (page: Page) => page.getByRole('dialog');
const desk = (page: Page, id: string) => page.getByTestId(`emenu-desk-${id}`);

/** 选区域；这一餐这个位置有几份菜单的（别的用例留下的全天菜单）选自己这一份 */
async function chooseZone(page: Page, area: string) {
  await expectDesk(page);
  const key = desk(page, `zone-${zoneOf[area]}`);
  if (await desk(page, 'change-zone').isVisible()) await desk(page, 'change-zone').click();
  await key.click();
  const tables = area === BUFFET.area ? BUFFET.tables : HALL.tables;
  await expect(desk(page, `table-${tables[0]}`).or(desk(page, `menu-${menuId}`))).toBeVisible();
  if (await desk(page, `menu-${menuId}`).isVisible()) await desk(page, `menu-${menuId}`).click();
  await expectDesk(page, 'tables');
  await expect(desk(page, 'zone-name')).toHaveText(area);
}

/** 用餐中的桌接着点：填手牌进菜单（人数照桌上记的，不用填） */
async function goOn(page: Page, table: string, g: TagGuest) {
  await desk(page, `table-${table}`).click();
  await desk(page, 'act-continue').click();
  await desk(page, 'seat-tag').fill(g.digits);
  await desk(page, 'seat-ok').click();
  await expect(page.getByTestId('emenu-tag')).toContainText(g.tag);
}

const add = async (page: Page, dish: 'pork' | 'beer', times = 1) => {
  for (let i = 0; i < times; i++) await page.getByTestId(`emenu-add-${card[dish]}`).click();
};
const pressPin = async (at: Locator, digits: string) => {
  for (const d of digits) await at.getByTestId(`emenu-key-${d}`).click();
};
const wrongPin = () => (pin === '135790' ? '135791' : '135790');
const badge = (page: Page, dish: 'pork' | 'beer') => page.getByTestId(`emenu-dish-${card[dish]}`).getByTestId('emenu-paid-badge');
/** 未下单 → 确认框 → 输对密码 → 下好了（停在「下单成功」那一屏） */
async function placeOrder(page: Page) {
  await page.getByTestId('emenu-order-open').click();
  await page.getByTestId('emenu-submit').click();
  await pressPin(page.getByTestId('emenu-confirm'), pin);
  await page.getByTestId('emenu-confirm-go').click();
  await expect(page.getByTestId('emenu-success')).toBeVisible();
}
/** 按住「清台」到清掉 */
async function holdClear(page: Page) {
  const box = (await desk(page, 'clear-ok').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1_800);
  await page.mouse.up();
}
/** 手牌账单上有效的几行：菜名、份数、照价、要付 */
const billOf = async (g: TagGuest) => (await visitOf(clerk, g)).lines.filter((l) => l.status === 'active').map((l) => [l.name, l.quantity, l.amount, l.discount?.finalAmount ?? l.amount]);
const maskOf = (g: TagGuest) => `··${g.tag.slice(-2)}`;

test.describe('平板免密选区点单 · 自助桌酒水另收费（接真的门店系统）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会写数据，自己开 iPad 横竖屏两种窗口，只在门店电脑这一组跑一次');

  test('iPad 横屏 1194×834：从打开平板到退出，一单拆成桌台 ¥0 与手牌 ¥54.00 两张账', async ({ browser }) => {
    test.setTimeout(240_000);
    const [a, b] = guests as [TagGuest, TagGuest];
    const { page, writes } = await openTablet(browser, { width: 1194, height: 834 });
    try {
      // ① 打开就是选区域：没有锁屏、没有密码框
      await page.goto('/emenu');
      await expectDesk(page, 'zones');
      await expect(page.locator('input')).toHaveCount(0);
      await expect(page.getByTestId('emenu-start')).toHaveCount(0);
      await expect(desk(page, `zone-${zoneOf[BUFFET.area]}`)).toContainText('自助菜品 ¥0，酒水另收费');
      await expect(desk(page, `zone-${zoneOf[HALL.area]}`)).toContainText('按菜单价记到手牌');
      await checkScreen(page, '01-zones', { keys: [`emenu-desk-zone-${zoneOf[BUFFET.area]}`, `emenu-desk-zone-${zoneOf[HALL.area]}`, 'emenu-desk-exit'] });

      await chooseZone(page, BUFFET.area);
      await expect(desk(page, 'menu-name')).toContainText(MENU);
      await expect(desk(page, 'table-Z1')).toHaveAttribute('data-state', 'free');
      await expect(desk(page, 'table-A1')).toHaveCount(0);
      const bar = ['emenu-desk-change-zone', 'emenu-desk-clear-mode', 'emenu-desk-exit', 'emenu-desk-group-all', 'emenu-desk-search'];
      await checkScreen(page, '02-tables', { keys: [...bar, 'emenu-desk-table-Z1'] });

      // 空桌填手牌（只输数字）和人数，核对了马上进菜单，不经过欢迎页
      await desk(page, 'table-Z1').click();
      await desk(page, 'seat-tag').fill(a.digits);
      await desk(page, 'seat-guests-3').click();
      await checkScreen(page, '03-seat', { keys: ['emenu-desk-seat-ok', 'emenu-desk-seat-guests-3', 'emenu-desk-key-1', 'emenu-desk-seat-tag', 'emenu-desk-seat-guests'], dialog: dialogOf(page) });
      await desk(page, 'seat-ok').click();
      await expect(page.getByTestId('emenu-header')).toBeVisible();
      await expect(page.getByTestId('emenu-start')).toHaveCount(0);
      await expect(page.getByTestId('emenu-tag')).toContainText(a.tag);

      // ② 啤酒标「另收费」、小炒肉不标；加 2 份、3 份
      await expect(badge(page, 'beer')).toHaveText('另收费');
      await expect(badge(page, 'pork')).toHaveCount(0);
      await checkScreen(page, '04-menu', { keys: [`emenu-add-${card.pork}`, `emenu-add-${card.beer}`, 'emenu-order-open', 'emenu-search-open', 'emenu-leave-key', 'emenu-tag'] });
      await page.getByTestId('emenu-search-open').click();
      await page.getByTestId('emenu-search-input').fill('啤酒');
      await expect(page.getByTestId(`emenu-search-hit-${card.beer}`).getByTestId('emenu-paid-badge')).toHaveText('另收费');
      await checkScreen(page, '05-search', { keys: [`emenu-search-hit-${card.beer}`], dialog: page.getByTestId('emenu-search') });
      await page.getByTestId(`emenu-search-hit-${card.beer}`).click();
      await add(page, 'pork', 2);
      await add(page, 'beer', 3);
      await expect(page.getByTestId('emenu-order-count')).toHaveText('5');
      await page.getByTestId('emenu-order-open').click();
      const drawer = page.getByTestId('emenu-drawer');
      const free = '自助菜品 2 份（结算 ¥0）';
      const paid = `另收费酒水 3 份，合计 ¥54.00，记入手牌 ${a.tag}`;
      await expect(drawer.getByTestId('emenu-split-free')).toHaveText(free);
      await expect(drawer.getByTestId('emenu-split-paid')).toHaveText(paid);
      await expect(drawer.getByTestId(`emenu-cart-${item.beer}`).getByTestId('emenu-paid-badge')).toBeVisible();
      await expect(drawer.getByTestId(`emenu-cart-${item.pork}`).getByTestId('emenu-paid-badge')).toHaveCount(0);
      await checkScreen(page, '06-cart', { keys: ['emenu-submit', 'emenu-tab-cart', 'emenu-tab-ordered', `emenu-plus-${item.beer}`, `emenu-minus-${item.beer}`], dialog: drawer });

      // 确认框：同样两行数，区域、桌、手牌、人数都带出来
      await page.getByTestId('emenu-submit').click();
      const confirm = page.getByTestId('emenu-confirm');
      const sameConfirm = async () => {
        await expect(confirm.getByTestId('emenu-split-free')).toHaveText(free);
        await expect(confirm.getByTestId('emenu-split-paid')).toHaveText(paid);
        await expect(confirm.getByTestId('emenu-confirm-zone')).toHaveText(BUFFET.area);
        await expect(confirm.getByTestId('emenu-field-table')).toHaveAttribute('data-value', 'Z1');
        await expect(confirm.getByTestId('emenu-field-tag')).toHaveAttribute('data-value', a.tag);
        await expect(confirm.getByTestId('emenu-field-guests')).toHaveAttribute('data-value', '3');
      };
      await sameConfirm();
      const confirmKeys = ['emenu-confirm-go', 'emenu-confirm-cancel', 'emenu-key-1', 'emenu-key-0', 'emenu-field-pin'];
      await checkScreen(page, '07-confirm', { keys: confirmKeys, dialog: confirm });

      // 到这一步一个字都没写：平板没发过写请求，收银那边这张桌空着、手牌账单是空的
      expect(writes, '下单之前平板只读').toEqual([]);
      expect((await tileOf(clerk, 'Z1')).session).toBeNull();
      expect(await billOf(a)).toEqual([]);

      // 密码错：留在确认框，只清密码，别的都在，还是什么都没开
      await pressPin(confirm, wrongPin());
      await page.getByTestId('emenu-confirm-go').click();
      await expect(confirm.getByTestId('emenu-error')).toContainText('点单密码不正确');
      await expect(confirm.getByTestId('emenu-field-pin')).toHaveAttribute('data-value', '');
      await sameConfirm();
      await checkScreen(page, '08-wrong-pin', { dialog: confirm });
      expect((await tileOf(clerk, 'Z1')).session).toBeNull();

      // 密码对：下好了那一屏写同一组数（手牌只露末两位），自动回选桌页
      await pressPin(confirm, pin);
      await page.getByTestId('emenu-confirm-go').click();
      const done = page.getByTestId('emenu-success');
      await expect(done.getByTestId('emenu-success-split')).toContainText('自助菜品 2 份 ¥0');
      await expect(done.getByTestId('emenu-success-split')).toContainText(`另收费酒水 3 份 ¥54.00 记入手牌 ${maskOf(a)}`);
      await checkScreen(page, '09-success', { dialog: done, settle: false });
      await expectDesk(page, 'tables');
      await expect(desk(page, 'zone-name')).toHaveText(BUFFET.area);
      const z1 = desk(page, 'table-Z1');
      await expect(z1).toHaveAttribute('data-state', 'dining');
      await expect(z1).toContainText('用餐中');
      await expect(z1).toContainText(`${maskOf(a)} · 3 位`);
      await expect(page.getByTestId('emenu-desk')).not.toContainText(a.tag);
      await checkScreen(page, '10-tables-dining', { keys: [...bar, 'emenu-desk-table-Z1'] });

      // ③ 收银那边：桌台账单 2 份小炒肉照价 ¥96.00、应收 ¥0，酒水只列着；手牌账单 3 份啤酒 ¥54.00；两张出品单，啤酒那张写送到 Z1
      const session = await sessionAt(clerk, 'Z1');
      expect(session).toMatchObject({ kind: 'buffet', guests: 3, amount: 0 });
      expect(session.lines.map((l) => [l.name, l.quantity, l.amount, l.discount?.finalAmount])).toEqual([[PORK.name, 2, 9600, 0]]);
      expect(session.tagDrinks?.map((d) => [d.tagCode, d.name, d.quantity, d.amount, d.status])).toEqual([[a.tag, BEER.name, 3, 5400, 'active']]);
      expect(await billOf(a)).toEqual([[BEER.name, 3, 5400, 5400]]);
      const kitchen = (await call<KitchenBoard>(clerk, 'get', '/api/kitchen')).items;
      const [porkItem, beerItem] = [kitchen.find((k) => k.tableName === 'Z1' && k.name === PORK.name)!, kitchen.find((k) => k.visitId === a.visitId && k.name === BEER.name)!];
      expect(porkItem).toMatchObject({ tagCode: null, quantity: 2 });
      expect(beerItem).toMatchObject({ deliverTo: 'Z1', tagCode: a.tag, quantity: 3 });
      expect(porkItem.orderNo).not.toBe(beerItem.orderNo);

      // ④ 第二张手牌接着点：人数照桌上记的，啤酒记到他自己那张，第一位的账不变
      await z1.click();
      await checkScreen(page, '11-actions', { keys: ['continue', 'direct', 'guests', 'clear'].map((k) => `emenu-desk-act-${k}`), dialog: dialogOf(page) });
      await expect(desk(page, 'act-tag')).toHaveCount(0);
      await desk(page, 'act-continue').click();
      await expect(desk(page, 'seat-guests')).toContainText('3 位');
      await desk(page, 'seat-tag').fill(b.digits);
      await desk(page, 'seat-ok').click();
      await add(page, 'beer');
      await placeOrder(page);
      await expectDesk(page, 'tables');
      expect(await billOf(b)).toEqual([[BEER.name, 1, 1800, 1800]]);
      expect(await billOf(a)).toEqual([[BEER.name, 3, 5400, 5400]]);
      expect((await sessionAt(clerk, 'Z1')).lines).toHaveLength(1);

      // 已下单：先出密码键盘，输对了分两组——本桌自助（¥0）、记在这张手牌上的
      await goOn(page, 'Z1', b);
      await page.getByTestId('emenu-order-open').click();
      await page.getByTestId('emenu-tab-ordered').click();
      const ask = page.getByTestId('emenu-ordered-pin');
      await expect(ask).toBeVisible();
      await expect(drawer).not.toContainText(PORK.name);
      await checkScreen(page, '12-ordered-pin', { keys: ['emenu-key-1', 'emenu-key-0', 'emenu-drawer-close'], dialog: drawer });
      await pressPin(ask, pin);
      await expect(page.getByTestId('emenu-ordered-table')).toContainText('本桌自助已点 · 桌 Z1');
      await expect(page.getByTestId('emenu-ordered-table')).toContainText(PORK.name);
      await expect(page.getByTestId('emenu-ordered-table')).toContainText('¥0');
      await expect(page.getByTestId('emenu-ordered-tag')).toContainText(`记在手牌 ${b.tag} 上的`);
      await expect(page.getByTestId('emenu-ordered-tag')).toContainText('¥18');
      await expect(page.getByTestId('emenu-ordered-total')).toContainText('18');
      await expect(page.getByTestId('emenu-ordered-at')).toBeVisible();
      await checkScreen(page, '13-ordered', { keys: ['emenu-ordered-refresh', 'emenu-drawer-close'], dialog: drawer });
      // 再看再输：点「刷新」丢掉这一份
      await page.getByTestId('emenu-ordered-refresh').click();
      await expect(ask).toBeVisible();
      await page.getByTestId('emenu-drawer-close').click();

      // 返回：不要密码，没下单的 1 道按「桌 + 手牌」留着
      await add(page, 'pork');
      await page.getByTestId('emenu-leave-key').click();
      await expectDesk(page, 'tables');
      await expect(desk(page, 'notice')).toContainText('Z1 还有 1 道没下单');
      await expect(z1).toContainText('未下单 1 道');
      await checkScreen(page, '14-parked', { keys: bar });

      // 员工密码直进：不用问客人；桌上记了两张手牌，先点选。已下单直接有；别人留着的菜不会带出来
      await z1.click();
      await desk(page, 'act-direct').click();
      await desk(page, 'pin').fill(wrongPin());
      await desk(page, 'pin-ok').click();
      await expect(desk(page, 'pin-error')).toContainText('点单密码不正确');
      await checkScreen(page, '15-direct', { keys: ['emenu-desk-pin-ok', 'emenu-desk-pin', 'emenu-desk-key-1'], dialog: dialogOf(page) });
      await desk(page, 'pin').fill(pin);
      await desk(page, 'pin-ok').click();
      await expect(desk(page, `tag-${b.tag}`)).toBeVisible();
      await checkScreen(page, '16-which-tag', { keys: [`emenu-desk-tag-${a.tag}`, `emenu-desk-tag-${b.tag}`], dialog: dialogOf(page) });
      await desk(page, `tag-${a.tag}`).click();
      await expect(page.getByTestId('emenu-tag')).toContainText(a.tag);
      await page.getByTestId('emenu-order-open').click();
      await expect(page.getByTestId('emenu-cart')).toContainText('还没有点菜');
      await page.getByTestId('emenu-tab-ordered').click();
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId('emenu-ordered-table')).toContainText(PORK.name);
      await expect(page.getByTestId('emenu-ordered-total')).toContainText('54');
      await page.getByTestId('emenu-drawer-close').click();
      await page.getByTestId('emenu-leave-key').click();
      await expectDesk(page, 'tables');

      // 同一张手牌再进来，没下单的菜还在；拿掉它再走
      await goOn(page, 'Z1', b);
      await expect(page.getByTestId('emenu-order-count')).toHaveText('1');
      await page.getByTestId('emenu-order-open').click();
      await expect(page.getByTestId(`emenu-cart-${item.pork}`)).toContainText(PORK.name);
      await page.getByTestId(`emenu-minus-${item.pork}`).click();
      await expect(page.getByTestId('emenu-cart')).toContainText('还没有点菜');
      await page.mouse.click(60, 420);
      await expect(drawer).toBeHidden();
      await page.getByTestId('emenu-leave-key').click();
      await expectDesk(page, 'tables');
      await expect(z1).not.toContainText('未下单');

      // ⑤ 清台：还有菜没上，清不了；上齐了输密码、按住才清
      await z1.click();
      await desk(page, 'act-clear').click();
      await expect(desk(page, 'clear-ok')).toBeDisabled();
      await desk(page, 'pin').fill(pin);
      await expect(desk(page, 'clear-ok')).toBeEnabled();
      await checkScreen(page, '17-clear', { keys: ['emenu-desk-clear-ok', 'emenu-desk-pin'], dialog: dialogOf(page) });
      await holdClear(page);
      await expect(desk(page, 'edit-error')).toContainText('还有 1 道菜没上');
      // 键回到「按住清台」，等重新输密码
      await expect(desk(page, 'clear-ok')).toHaveText('按住清台');
      await checkScreen(page, '18-clear-refused', { dialog: dialogOf(page) });
      expect((await tileOf(clerk, 'Z1')).session).not.toBeNull();
      await serveTable(owner, 'Z1');
      await desk(page, 'pin').fill(pin);
      // 点一下不算，只提示要按住
      await desk(page, 'clear-ok').click();
      await expect(desk(page, 'clear-hint')).toContainText('点一下不算');
      expect((await tileOf(clerk, 'Z1')).session).not.toBeNull();
      await holdClear(page);
      await expect(dialogOf(page)).toHaveCount(0);
      await expect(z1).toHaveAttribute('data-state', 'free');
      expect((await tileOf(clerk, 'Z1')).session).toBeNull();
      // 酒水还在手牌上，前台结账算得到
      expect(await billOf(a)).toEqual([[BEER.name, 3, 5400, 5400]]);
      const preview = await call<CheckoutPreview>(clerk, 'get', `/api/frontdesk/checkout-preview?ids=${a.visitId}`);
      expect(preview.visits[0]!.lines.map((l) => [l.name, l.quantity, l.amount, l.discount])).toEqual([[BEER.name, 3, 5400, 0]]);
      expect(preview.totalAmount - (preview.visits[0]!.ticket?.amount ?? 0)).toBe(5400);

      // ⑥ 收费区：同样两样菜都照菜单价记手牌，不拆两行、不标「另收费」
      await chooseZone(page, HALL.area);
      await desk(page, 'table-A1').click();
      await fillSeat(page, { tag: b.digits, guests: '2' });
      await expect(page.getByTestId('emenu-header')).toBeVisible();
      await expect(page.getByTestId(`emenu-dish-${card.beer}`)).toContainText(BEER.name);
      await expect(page.getByTestId('emenu-paid-badge')).toHaveCount(0);
      await checkScreen(page, '19-paid-area-menu');
      await add(page, 'pork');
      await add(page, 'beer');
      await page.getByTestId('emenu-order-open').click();
      await expect(page.getByTestId('emenu-cart-note')).toContainText('¥66');
      await expect(page.getByTestId('emenu-split-free')).toHaveCount(0);
      await expect(page.getByTestId('emenu-split-paid')).toHaveCount(0);
      await page.getByTestId('emenu-submit').click();
      await expect(confirm.getByTestId('emenu-confirm-total')).toHaveText(`合计 ${formatYuan(6600)}，记入手牌 ${b.tag}`);
      await expect(confirm.getByTestId('emenu-confirm-zone')).toHaveText(HALL.area);
      await expect(confirm.getByTestId('emenu-split-paid')).toHaveCount(0);
      await checkScreen(page, '20-paid-area-confirm', { keys: confirmKeys, dialog: confirm });
      await pressPin(confirm, pin);
      await page.getByTestId('emenu-confirm-go').click();
      await expect(done.getByTestId('emenu-success-split')).toHaveText(`合计 ¥66.00 记入手牌 ${maskOf(b)}`);
      await expectDesk(page, 'tables');
      await expect(desk(page, 'table-A1')).toHaveAttribute('data-state', 'dining');
      expect((await billOf(b)).sort()).toEqual(
        [
          [BEER.name, 1, 1800, 1800],
          [PORK.name, 1, 4800, 4800],
          [BEER.name, 1, 1800, 1800],
        ].sort(),
      );
      // 手牌开的台：看板上写的是这一桌记在手牌上的合计，在自助桌点的那一份不算进来
      expect((await tileOf(clerk, 'A1')).session).toMatchObject({ kind: 'tag', amount: 6600 });

      // ⑦ 退出平板点餐：按住，再输点单密码；错的不放行
      await desk(page, 'exit').click();
      const leave = page.getByTestId('emenu-leave');
      await checkScreen(page, '21-leave', { keys: ['emenu-leave-stay', 'emenu-leave-signout'], dialog: leave, settle: false });
      const key = (await page.getByTestId('emenu-leave-signout').boundingBox())!;
      await page.mouse.move(key.x + key.width / 2, key.y + key.height / 2);
      await page.mouse.down();
      const check = page.getByTestId('emenu-leave-check');
      await expect(check).toBeVisible();
      await page.mouse.up();
      await checkScreen(page, '22-leave-pin', { keys: ['emenu-leave-check-ok', 'emenu-leave-check-cancel', 'emenu-key-1'], dialog: check });
      await pressPin(check, wrongPin());
      await page.getByTestId('emenu-leave-check-ok').click();
      await expect(check.getByTestId('emenu-error')).toContainText('点单密码不正确');
      await expect(page).toHaveURL(/\/emenu$/);
      await pressPin(check, pin);
      await page.getByTestId('emenu-leave-check-ok').click();
      await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });

      // 账对得上
      const checks = await call<{ key: string; ok: boolean }[]>(owner, 'get', '/api/frontdesk/checks');
      expect(checks.map((c) => c.key)).toContain('emenu_orders');
      expect(checks.filter((c) => !c.ok)).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  test('iPad 竖屏 834×1194：选区域、选桌、手牌人数、菜单、未下单、确认、下好了、已下单、清台、退出，都放得下、点得到', async ({ browser }) => {
    test.setTimeout(150_000);
    const g = guests[2]!;
    const { page } = await openTablet(browser, { width: 834, height: 1194 });
    try {
      await page.goto('/emenu');
      await expectDesk(page, 'zones');
      await checkScreen(page, 'p01-zones', { keys: [`emenu-desk-zone-${zoneOf[BUFFET.area]}`, 'emenu-desk-exit'] });
      await chooseZone(page, BUFFET.area);
      const bar = ['emenu-desk-change-zone', 'emenu-desk-clear-mode', 'emenu-desk-exit', 'emenu-desk-group-all', 'emenu-desk-search'];
      await checkScreen(page, 'p02-tables', { keys: [...bar, 'emenu-desk-table-Z2'] });
      await desk(page, 'table-Z2').click();
      await desk(page, 'seat-tag').fill(g.digits);
      await desk(page, 'seat-guests-2').click();
      await checkScreen(page, 'p03-seat', { keys: ['emenu-desk-seat-ok', 'emenu-desk-seat-guests-2', 'emenu-desk-key-1', 'emenu-desk-seat-tag'], dialog: dialogOf(page) });
      await desk(page, 'seat-ok').click();
      await expect(badge(page, 'beer')).toBeVisible();
      await checkScreen(page, 'p04-menu', { keys: [`emenu-add-${card.pork}`, `emenu-add-${card.beer}`, 'emenu-order-open', 'emenu-leave-key'] });
      await add(page, 'pork');
      await add(page, 'beer', 2);
      await page.getByTestId('emenu-order-open').click();
      const drawer = page.getByTestId('emenu-drawer');
      await expect(drawer.getByTestId('emenu-split-free')).toHaveText('自助菜品 1 份（结算 ¥0）');
      await expect(drawer.getByTestId('emenu-split-paid')).toHaveText(`另收费酒水 2 份，合计 ¥36.00，记入手牌 ${g.tag}`);
      await checkScreen(page, 'p05-cart', { keys: ['emenu-submit', 'emenu-tab-ordered', `emenu-plus-${item.beer}`, `emenu-minus-${item.beer}`], dialog: drawer });
      await page.getByTestId('emenu-submit').click();
      const confirm = page.getByTestId('emenu-confirm');
      await expect(confirm.getByTestId('emenu-split-paid')).toContainText('¥36.00');
      await checkScreen(page, 'p06-confirm', { keys: ['emenu-confirm-go', 'emenu-confirm-cancel', 'emenu-key-1'], dialog: confirm });
      await pressPin(confirm, pin);
      await page.getByTestId('emenu-confirm-go').click();
      const done = page.getByTestId('emenu-success');
      await expect(done).toBeVisible();
      await checkScreen(page, 'p07-success', { dialog: done, settle: false });
      await expectDesk(page, 'tables');
      await expect(desk(page, 'table-Z2')).toHaveAttribute('data-state', 'dining');
      expect((await sessionAt(clerk, 'Z2')).amount).toBe(0);
      expect(await billOf(g)).toEqual([[BEER.name, 2, 3600, 3600]]);

      await desk(page, 'table-Z2').click();
      await checkScreen(page, 'p08-actions', { keys: ['continue', 'direct', 'guests', 'clear'].map((k) => `emenu-desk-act-${k}`), dialog: dialogOf(page) });
      await desk(page, 'act-direct').click();
      await desk(page, 'pin').fill(pin);
      await checkScreen(page, 'p09-direct', { keys: ['emenu-desk-pin-ok', 'emenu-desk-key-1'], dialog: dialogOf(page) });
      await desk(page, 'pin-ok').click();
      await page.getByTestId('emenu-order-open').click();
      await page.getByTestId('emenu-tab-ordered').click();
      await expect(page.getByTestId('emenu-ordered-tag')).toContainText(BEER.name);
      await checkScreen(page, 'p10-ordered', { keys: ['emenu-ordered-refresh', 'emenu-drawer-close'], dialog: drawer });
      await page.getByTestId('emenu-drawer-close').click();
      await page.getByTestId('emenu-leave-key').click();
      await expectDesk(page, 'tables');
      await desk(page, 'clear-mode').click();
      await desk(page, 'table-Z2').click();
      await desk(page, 'pin').fill(pin);
      await checkScreen(page, 'p11-clear', { keys: ['emenu-desk-clear-ok', 'emenu-desk-key-1'], dialog: dialogOf(page) });
      await dialogOf(page).getByRole('button', { name: '关闭' }).click();
      await desk(page, 'exit').click();
      await checkScreen(page, 'p12-leave', { keys: ['emenu-leave-stay', 'emenu-leave-signout'], dialog: page.getByTestId('emenu-leave'), settle: false });
    } finally {
      await page.context().close();
    }
  });
});

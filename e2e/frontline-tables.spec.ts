// 前端线第三波 · 桌台（新版，docs/FRONTLINE_TABLES.md）：新地址 /crm/new/tables，旧版照旧在 /crm/dining/tables（餐饮页的「桌台」页签）。
//   ① 新地址能打开：左边桌台看板（色标、分区）、右边一栏、底部整页唯一的输入框与一排键（照 demo）都在；页头「旧版桌台」回原地址；
//      已去结账、待审批写「暂未开放」；别的 F 键提示没有用；敲一样都对不上的有提示；全程没有弹窗；
//   ② 主流程（会开台、点单、结账，只在门店电脑跑）：散桌敲桌号 → 人数回车按座位数 → 问主牌、敲牌号 → 开台（称呼记「主牌 …」）→
//      接口点两份菜 → F3 催菜 → 厨房出餐 → F4 划菜问上了几份、输 1 →「刚刚」写还差 1 份；休闲水吧区开台两步（不问主牌）→ 点菜 → F8 结账 →
//      人民币现金 →「刚刚」写已结账、桌子转待清台 → F9 清台（没开班的库只核到「先开班」那一问）；
//   ③ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给一位客人、一张空牌绑专用的芯片号（E2EC81 开头），
//      问主牌时快的读卡器滴空牌写原因、滴客人的牌就填进去开台；平时慢的读卡器滴卡 = 敲牌号（选中它当主牌的那桌）、框里不留卡号；
//      问人数时滴卡不读；没绑的写原因；人手 150 毫秒敲 8 位照旧是敲的字；
//   ③' 原因与预计恢复时间（审稿后补，只在门店电脑跑）：点空桌格子直接开台（照 demo）；维修原因空着回车只提示、不默认选第 1 项；
//      预计恢复时间空着回车只提示，人手每个字 0.2 秒敲「18:30」记成 18:30（头一个「1」不被当成快捷项）；
//   ④ 五个尺寸（docs/DEVICES.md 三台目标设备 + 1024×768）下不横向溢出（另开窗口，只读）。
// 依赖演示数据（店主 linlan，演示密码取 src/server/seed.ts 的 DEMO_PASSWORD；仅独立演示库）。桌台点单关着的临时打开，结束时恢复原样；
// 专用的两张桌（E2E前端线T1、E2E前端线C1）用完停用（下次启用沿用）；菜退掉、开台撤掉、结过的反结账，来访撤销，芯片号解绑，可重复执行。
// 主流程点的菜不靠库里现成的（CI 的演示库不灌场景块，没有挂档口的菜）：自己建一道专用菜挂到专用档口、归在餐厅（同 frontline-soldout.spec.ts），
// 用完从档口拿下、下架，档口停用（留在库里下次沿用）。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { DEFAULT_OUTLET_GROUPS, type DiningAdmin, type DiningMenu, type MenuDish, type TableSessionDetail, type TablesAdmin, type TablesBoard } from '../src/shared/dining';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { DEMO_PASSWORD } from '../src/server/seed';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = process.env.YUZU_DEMO_PASSWORD ?? DEMO_PASSWORD;
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const NEW_URL = '/crm/new/tables';
const T1 = 'E2E前端线T1';
const C1 = 'E2E前端线C1';
/** 主流程专用的菜：不用选做法、规格，按价目计价，不设售卖时段、档口时段，挂专用档口、归餐厅 */
const DISH = { name: 'E2E前端线桌台炒饭', category: 'E2E 前端线', price: 3800, station: 'E2E 前端线桌台档口' } as const;
const DEF = [
  { name: T1, area: '散桌', seats: 4 },
  { name: C1, area: '休闲水吧区', seats: 2 },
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

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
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
test.beforeAll(async () => {
  const api = await ownerRequest();
  const res = await api.get('/api/admin/dining');
  expect(res.ok(), `/api/admin/dining → ${res.status()}`).toBe(true);
  diningWasOff = !((await res.json()) as { rules: { enabled: boolean } }).rules.enabled;
  if (diningWasOff) expect((await api.put('/api/admin/dining/rules', { data: { enabled: true } })).ok(), '临时打开餐饮功能').toBe(true);
  await api.dispose();
});
test.afterAll(async () => {
  if (!diningWasOff) return;
  const api = await ownerRequest();
  await api.put('/api/admin/dining/rules', { data: { enabled: false } });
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
 * 页面里量到的间隔就是给的值
 */
async function swipe(page: Page, uid: string, gapMs = 8) {
  if (gapMs <= 20) {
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
    const body = { ...d, sortOrder: 9101 + i, active: true };
    if (!t) await send(page, 'post', '/api/admin/dining/tables', body);
    else if (!t.active || t.area !== d.area || t.seats !== d.seats) await send(page, 'put', `/api/admin/dining/tables/${t.id}`, body);
  }
  await cleanTables(page);
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: 'E2E前端线桌台' }] });
  const visit = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag.code)?.visit;
  if (visit) ctx.visits.push(visit.id);
  return tag.code;
}

async function tearDown(page: Page, ctx: Ctx) {
  for (const id of ctx.checkouts) {
    await cleanTables(page);
    await send(page, 'post', `/api/frontdesk/checkouts/${id}/void`, { reason: 'E2E 收拾' });
  }
  await cleanTables(page);
  for (const t of (await getJson<TablesAdmin>(page, '/api/admin/dining/tables')).tables.filter((x) => x.active && DEF.some((d) => d.name === x.name))) {
    await send(page, 'put', `/api/admin/dining/tables/${t.id}`, { name: t.name, area: t.area, seats: t.seats, sortOrder: t.sortOrder, active: false });
  }
  for (const id of ctx.visits) {
    const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${id}`);
    for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
    await send(page, 'post', `/api/frontdesk/visits/${id}/cancel`, { reason: 'E2E 收拾' });
  }
  if (ctx.dish) await dropDish(page);
  if (ctx.tablesEnabled === false) await send(page, 'put', '/api/admin/dining/rules', { tablesEnabled: false });
}

type CatalogItem = { id: number; name: string; active: boolean };
const catalogDish = async (page: Page) => (await getJson<{ items: CatalogItem[] }>(page, '/api/catalog?all=1')).items.find((i) => i.name === DISH.name);

/**
 * 能直接点的一道餐厅的菜：专用菜（没有就建、下架的重新上架）挂到专用档口（没有就建、停用的重新启用），归餐厅的第一个小分类，今天不限量；
 * 再从点单页的菜单里取回来，核对能在桌台直接点（餐厅、没沽清、不是套餐 / 时价 / 称重、没有必选做法、只有一档价、在售卖时段里）
 */
async function ensureDish(page: Page, ctx: Ctx): Promise<MenuDish> {
  ctx.dish = true;
  const old = await catalogDish(page);
  const body = { name: DISH.name, category: DISH.category, price: DISH.price };
  if (!old) await send(page, 'post', '/api/items', body);
  else if (!old.active) await send(page, 'put', `/api/items/${old.id}`, { ...body, active: true });
  let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  const st = admin.stations.find((s) => s.name === DISH.station);
  if (!st) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name: DISH.station });
  else if (!st.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: DISH.station, sortOrder: st.sortOrder, active: true });
  const id = admin.items.find((i) => i.name === DISH.name)!.id;
  const group = admin.rules.outletGroups.restaurant[0] ?? DEFAULT_OUTLET_GROUPS.restaurant[0];
  await send(page, 'put', '/api/admin/dining/items', { items: [{ id, stationId: admin.stations.find((s) => s.name === DISH.station)!.id, slot: `restaurant:${group}` }] });
  await send(page, 'put', `/api/kitchen/limits/${id}`, { remaining: null });
  const d = (await getJson<DiningMenu>(page, '/api/dining/menu')).dishes.find((x) => x.id === id);
  expect(d, '专用菜要出现在点单页的菜单里').toBeTruthy();
  expect(d).toMatchObject({ name: DISH.name, price: DISH.price, outlet: 'restaurant', stationName: DISH.station });
  expect(d!.remaining !== 0 && !d!.priceMode && !d!.combo?.length && !d!.methodGroups?.some((g) => g.required) && !d!.prices?.length && !d!.offSale, '专用菜要能在桌台直接点').toBe(true);
  return d!;
}

/** 专用菜从档口拿下、下架；专用档口停用 */
async function dropDish(page: Page) {
  const item = await catalogDish(page);
  if (item) {
    await send(page, 'put', '/api/admin/dining/items', { items: [{ id: item.id, stationId: null }] });
    if (item.active) await send(page, 'put', `/api/items/${item.id}`, { name: DISH.name, category: DISH.category, price: DISH.price, active: false });
  }
  const st = (await getJson<DiningAdmin>(page, '/api/admin/dining')).stations.find((s) => s.name === DISH.station);
  if (st?.active) await send(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: st.name, sortOrder: st.sortOrder, active: false });
}

async function sessionOf(page: Page, name: string) {
  return (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.find((t) => t.name === name)?.session ?? null;
}

test.describe('前端线 · 桌台（新版）', () => {
  test('新地址能打开：看板、右栏、一排键、页头回旧版；暂未开放的写清楚；对不上的有提示', async ({ page, isMobile }) => {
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
    await expect(page.getByTestId('tables-old')).toHaveAttribute('href', '/crm/dining/tables');
    if (await page.getByTestId('tables-legend').count()) await expect(page.getByTestId('tables-legend')).toContainText('已去结账');

    await typeEnter(page, 'zz?');
    await expect(page.getByText('没有「zz?」这张桌')).toBeVisible();
    await page.keyboard.press('F1');
    await expect(page.getByText('F1 在这一页没有用')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 旧版原地址还是旧页面
    await page.getByTestId('tables-old').click();
    await expect(page).toHaveURL(/\/crm\/dining\/tables$/);
    await expect(page.getByTestId('tables-desk')).toHaveCount(0);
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
        await page.keyboard.press('2');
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
});

test.describe('前端线 · 桌台（新版）· 原因与预计恢复时间（需求方第 6、7 条 A：必填）', () => {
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

// 重点观察：经理撤杯后立即取餐时看板仍含已撤的杯；到期 2027-01-16；来源 PR #144
// 前端线第三波 · 吧台（新版，docs/FRONTLINE_BAR.md）：8.3.20 起是餐饮页签「吧台」/crm/dining/bar（/crm/new/bar 跳过去），旧版的「取餐叫号」页签 2026-12-17 删了（水吧功能变更需求第 1 条，/crm/dining/pickup 跳到吧台的待取餐页），叫号屏在待取餐页顶上。
//   ① 新地址能打开：制作、待取餐两栏、右栏、底部整页唯一的输入框与一排键都在；页头「旧版取餐叫号」回原地址；对不上的有提示；
//      没选中单按 F7 提示先选；没有弹窗；
//   ② 主流程（会下单、推进、撤单，只在门店电脑跑；店主自己是经理）：敲手牌号开始点饮 → 点三杯、加急、果吧一份 → 空着回车下单（一杯一行）→
//      Del 撤第 3 杯（排队中直接撤，选原因）→ 空格开始做 → 空格做好了（待取餐）→ F7 开现成的杯贴打印页 →
//      Del 撤第 2 杯（做好的：提交审批暂未开放；经理在场授权 = 店主直接撤）→ 空格已取 → Tab 换果吧；
//   ②a 点不了的饮品（不在出餐时间、出餐位置没勾）：原因下面带「去菜品管理改」，开新标签页，菜篮还在（合成的饮品，下单拦在浏览器里）；
//   ②b 别的岗位（只在门店电脑跑）：收银员 xiaozhou（不是经理）撤做好的饮品，没超过小额退菜上限的「小额直接撤」（柚子不给小额发当场授权）；
//      只有厨房出品的 lixiao 敲牌号 = 本地找他的单、叫号核对，不调要点单权限的接口，F8 看不了点菜单，Del 直接说撤不了；
//   ③ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给客人绑专用芯片号（E2ECE1 开头），
//      有做好待取的滴卡 = 叫号核对（交给客人记已取）；没有的滴卡 = 给他点饮；同一张再滴「本次已刷」；没绑的写原因；人手 150 毫秒一个字敲 8 位不当刷卡。走完解绑；
//   ④ 三台目标设备与平板横屏下不横向溢出（在门店电脑这一组里另开窗口，只读）。
// 数据自己建：档口「E2E前端线吧台档」、水吧「E2E前端线吧台橙子」、果吧「E2E前端线吧台西瓜」；走完明细作废、来访撤销、饮品下架、从档口拿下、档口停用，可重复执行。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test';
import { getJson } from './api';
import type { DiningMenu, DiningReceipt, KitchenBoard, MenuDish } from '../src/shared/dining';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { expectFits } from './fits';
import { useKitchenScreen } from './kitchen-screen';
import { loginToMain as login } from './portal';
import { holdStaleBoard } from './stale-board';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const NEW_URL = '/crm/dining/bar';
const STATION = 'E2E前端线吧台档';
const DRINK = { name: 'E2E前端线吧台橙子', slot: 'water:手作饮料', price: 1800 };
const FRUIT = { name: 'E2E前端线吧台西瓜', slot: 'fruit', price: 2800 };

const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 } },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 } },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 } },
  { name: '平板横屏', viewport: { width: 1024, height: 768 } },
  { name: '商米 V3', viewport: { width: 360, height: 800 } },
] as const;

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

// 这一页要餐饮功能开着：同一条 CI 通道里排在前面的用例（如 dining-817）收尾会把它关掉。
// 关着的就临时打开（只改这一个开关），这个文件跑完恢复原样（照 frontline-tablet、frontline-kitchen 的做法）
let diningWasOff = false;
// 热菜套餐里的炒饭在热菜档口开始做、做好是按厨房屏写的（SM22 起厨房屏默认停用，餐厅的菜出单就算已出餐）：临时启用，跑完恢复
let restoreScreen: ((api?: APIRequestContext) => Promise<void>) | null = null;
async function ownerRequest(): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL: BASE });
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
  restoreScreen = await useKitchenScreen(api);
  await api.dispose();
});
test.afterAll(async () => {
  const api = await ownerRequest();
  await restoreScreen?.(api);
  if (diningWasOff) await api.put('/api/admin/dining/rules', { data: { enabled: false } });
  await api.dispose();
});

interface DishRow {
  id: number;
  name: string;
  rev: string;
  active: boolean;
  deleted?: boolean;
}
const findDish = async (page: Page, name: string) => {
  for (const q of [`q=${encodeURIComponent(name)}&deleted=1`, `q=${encodeURIComponent(name)}`]) {
    const d = (await getJson<{ dishes: DishRow[] }>(page, `/api/dining/dishes?${q}`)).dishes.find((x) => x.name === name);
    if (d) return d;
  }
  return null;
};

type DishDef = { name: string; slot: string; price: number };
type Admin = { stations: { id: number; name: string; active: boolean }[] };

/** 专用档口（启用）：没有的建，停了的启用 */
async function ensureStation(page: Page, name: string, sortOrder: number): Promise<number> {
  let admin = await getJson<Admin>(page, '/api/admin/dining');
  const st = admin.stations.find((s) => s.name === name);
  if (!st) await send(page, 'post', '/api/admin/dining/stations', { name, sortOrder, active: true });
  else if (!st.active) await send(page, 'put', `/api/admin/dining/stations/${st.id}`, { name, sortOrder, active: true });
  admin = await getJson<Admin>(page, '/api/admin/dining');
  return admin.stations.find((s) => s.name === name)!.id;
}

/** 一道菜（上架、挂到这个档口、不限量；套餐带含的几样）；上次收拾时下架的找回来 */
async function ensureDish(page: Page, def: DishDef, stationId: number, combo: { itemId: number; quantity: number }[] = []): Promise<number> {
  let d = await findDish(page, def.name);
  const fields = { name: def.name, category: 'E2E 前端线', slot: def.slot, stationId, methods: [], addons: [], combo };
  if (d?.deleted) d = (await send<{ dish: DishRow }>(page, 'post', `/api/dining/dishes/${d.id}/restore`, { clientKey: randomUUID(), rev: d.rev })).dish;
  if (!d) d = (await send<{ dish: DishRow }>(page, 'post', '/api/dining/dishes', { clientKey: randomUUID(), ...fields, prices: { standard: def.price }, active: true })).dish;
  else {
    d = (await send<{ dish: DishRow }>(page, 'put', `/api/dining/dishes/${d.id}`, { clientKey: randomUUID(), rev: d.rev, ...fields })).dish;
    if (!d.active) d = (await send<{ dish: DishRow }>(page, 'post', `/api/dining/dishes/${d.id}/active`, { clientKey: randomUUID(), active: true, rev: d.rev })).dish;
  }
  await send(page, 'put', `/api/kitchen/limits/${d.id}`, { remaining: null });
  return d.id;
}

/** 专用档口（启用）与两道饮品（上架、挂到这个档口、不限量） */
async function setUp(page: Page): Promise<{ stationId: number; drink: number; fruit: number }> {
  const stationId = await ensureStation(page, STATION, 96);
  return { stationId, drink: await ensureDish(page, DRINK, stationId), fruit: await ensureDish(page, FRUIT, stationId) };
}

/** 收拾另外建的：菜下架；档口停用 */
async function tearDownDishes(page: Page, names: readonly string[], stations: readonly { id: number; name: string; sortOrder: number }[]) {
  for (const name of names) {
    const d = await findDish(page, name);
    if (d?.active) await send(page, 'post', `/api/dining/dishes/${d.id}/active`, { clientKey: randomUUID(), active: false, rev: d.rev });
  }
  for (const st of stations) await send(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: st.name, sortOrder: st.sortOrder, active: false });
}

/** 收拾：明细作废、来访撤销（出品单跟着退）；饮品下架；档口停用 */
async function tearDown(page: Page, visits: number[], ids: { stationId: number; drink: number; fruit: number } | null) {
  for (const id of visits) {
    const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${id}`);
    if (v.status !== 'open') continue;
    for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
    await send(page, 'post', `/api/frontdesk/visits/${id}/cancel`, { reason: 'E2E 收拾' });
  }
  if (!ids) return;
  for (const name of [DRINK.name, FRUIT.name]) {
    const d = await findDish(page, name);
    if (d?.active) await send(page, 'post', `/api/dining/dishes/${d.id}/active`, { clientKey: randomUUID(), active: false, rev: d.rev });
  }
  await send(page, 'put', `/api/admin/dining/stations/${ids.stationId}`, { name: STATION, sortOrder: 96, active: false });
}

/** 接待几位男宾（不结账，留在店里）；返回牌号与来访 */
async function checkin(page: Page, labels: string[]) {
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const free = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit);
  const pick = free.slice(Math.floor(free.length / 3), Math.floor(free.length / 3) + labels.length);
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: labels.map((l, i) => ({ tagCode: pick[i]!.code, zone: 'male', guestLabel: l })) });
  const after = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  return pick.map((t) => ({ code: t.code, visitId: after.tags.find((x) => x.code === t.code)!.visit!.id }));
}

const cupsOf = async (page: Page, visitId: number) => (await getJson<KitchenBoard>(page, '/api/kitchen')).items.filter((k) => k.visitId === visitId);
const lastPickup = async (page: Page, visitId: number) => {
  const r = await getJson<DiningReceipt>(page, `/api/dining/receipt?visit=${visitId}`);
  return `A${String(r.orders[r.orders.length - 1]!.pickup!.no).padStart(3, '0')}`;
};

/** 人手敲字（每个字 150 毫秒）：deskCard 把很快的一串（8 位以上 120 毫秒以内）当读卡器 */
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: 150 });
  await page.keyboard.press('Enter');
}

/** 键盘式读卡器：快的（8 毫秒一个字）直接打；慢的用 CDP 带时间戳发键（同 frontline-leisure.spec.ts） */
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

/**
 * 选中一张票卡（bar-ticket-*、bar-part-*）：点左上角那几个字。卡片底下有一排键，和同一排更高的卡一起被撑高时，正中间会落在键上，
 * 一点就推进一步，再按空格就多推一步（列车 run 50292098987 的轨迹：点卡片后先发 start、按空格再发 done）
 */
const pickCard = (card: Locator) => card.click({ position: { x: 16, y: 14 } });

/** 就地问一句里选写着某个字的那一项（按数字键） */
async function pickOption(page: Page, text: string) {
  const opts = page.getByTestId('ask-panel').locator('button');
  await expect(opts.filter({ hasText: text }).first()).toBeVisible();
  const n = await opts.count();
  for (let i = 0; i < n; i++)
    if ((await opts.nth(i).innerText()).includes(text)) {
      await page.keyboard.press(String(i + 1));
      // 选完换下一问（或问完）：这一项不在了
      await expect(opts.filter({ hasText: text })).toHaveCount(0);
      return;
    }
  throw new Error(`问句里没有「${text}」`);
}

test.describe('前端线 · 吧台（新版）', () => {
  test('新地址能打开：制作中、待取餐分页、右栏、一排键、没有「取餐叫号」页签、在餐饮页签行里；对不上的有提示；没选中按 F7 提示先选', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('bar-desk')).toBeVisible();
    await expect(page.getByTestId('bar-side')).toBeVisible();
    await expect(page.getByTestId('bar-input')).toBeFocused();
    // 水吧功能变更需求第 3 条：制作中、待取餐各是一页，点页签切换，不再并排
    await expect(page.getByTestId('bar-col-make')).toBeVisible();
    await expect(page.getByTestId('bar-col-ready')).toHaveCount(0);
    await page.getByTestId('bar-tab-ready').click();
    await expect(page.getByTestId('bar-col-ready')).toBeVisible();
    await expect(page.getByTestId('bar-col-make')).toHaveCount(0);
    // 第 1 条：取餐叫号收进待取餐页顶上
    await expect(page.getByTestId('bar-pickups')).toBeVisible();
    await page.getByTestId('bar-tab-make').click();
    await expect(page.getByTestId('bar-col-make')).toBeVisible();
    await expect(page.locator('input:visible')).toHaveCount(1);
    await expect(page.getByTestId('bar-keys')).toContainText('下一步');
    await expect(page.getByTestId('bar-keys')).toContainText('打杯贴');
    await expect(page.getByTestId('bar-key-F7')).not.toContainText('暂未开放');
    // 2026-12-15《后厨&吧台功能优化需求》第 2 条：页头不再有「旧版取餐叫号」；水吧功能变更需求第 1 条：「取餐叫号」页签也删了
    await expect(page.getByTestId('bar-old')).toHaveCount(0);
    await expect(page.getByTestId('dining-tab-pickup')).toHaveCount(0);
    // 8.3.20 起在餐饮页签行里，侧栏「新版」一栏不再列
    await expect(page.getByTestId('dining-tab-bar')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-bar')).toHaveCount(0);
    await typeEnter(page, 'zzq');
    await expect(page.getByTestId('bar-list-make')).toContainText('没有对得上「zzq」的单');
    await expect(page.getByText('没有对得上「zzq」的单或饮品').first()).toBeVisible();
    // 筛得一单都没有（没选中）时按 F7：提示先选中水吧的一单
    await page.keyboard.press('F7');
    await expect(page.getByText('先选中水吧的一单再按 F7').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('bar-input')).toHaveValue('');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  });

  test('点不了的饮品写原因、带「去菜品管理改」：搜到不在出餐时间的、下单被拒的；开新标签页，菜篮还在（合成的饮品，下单拦在浏览器里、不进库）', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '要接待一位客人，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const visits: number[] = [];
    try {
      const [g] = await checkin(page, ['E2E 吧台点不了']);
      visits.push(g!.visitId);
      const DEW: MenuDish = { id: 990_811, name: '合成晨露', category: '合成', price: 1800, stationId: 990_811, stationName: '合成档口', remaining: null, outlet: 'water', group: '手作饮料' };
      const DAWN: MenuDish = { ...DEW, id: 990_812, name: '合成破晓', offSale: true, saleWindows: [{ start: 420, end: 600 }] };
      await page.route('**/api/dining/menu', async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: { ...((await res.json()) as DiningMenu), dishes: [DEW, DAWN] } });
      });
      await page.route('**/api/dining/orders', (route) =>
        route.fulfill({
          status: 422,
          json: {
            error: { code: 'DISH_NOT_IN_ZONE', message: '「合成晨露」在「水吧台」不能点（菜品表里这个出餐位置没勾），请换一道菜', details: { items: [DEW.name], itemIds: [DEW.id], zone: '水吧台' } },
          },
        }),
      );
      await page.goto(NEW_URL);
      const input = page.getByTestId('bar-input');
      await expect(input).toBeFocused();
      await typeEnter(page, g!.code);
      await expect(page.getByTestId('bar-cart-who')).toContainText(g!.code);

      // 搜到的不在出餐时间：菜单下面写几点到几点供应
      await page.keyboard.type('hcpx', { delay: 150 });
      const hint = page.getByTestId('dish-off-sale-hint');
      await expect(hint).toContainText('「合成破晓」现在不在出餐时间（07:00–10:00 供应）');
      await expect(hint.getByTestId('dish-manage-link')).toHaveAttribute('href', `/admin/dining/dishes?dish=${DAWN.id}`);
      await expect(hint.getByTestId('dish-manage-link')).toHaveAttribute('target', '_blank');
      await input.fill('');
      await expect(hint).toHaveCount(0);

      // 下单被拒：原因下面带跳转，点了开新标签页，这一单的菜还在
      await page.keyboard.type('hccl', { delay: 150 });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('bar-cart-line')).toContainText(DEW.name);
      await page.keyboard.press('Enter');
      const refused = page.getByTestId('bar-cart').getByRole('alert').filter({ hasText: '这个出餐位置没勾' });
      const [other] = await Promise.all([page.context().waitForEvent('page'), refused.getByTestId('dish-manage-link').click()]);
      await expect(other).toHaveURL(new RegExp(`/admin/dining/dishes\\?dish=${DEW.id}$`));
      await other.close();
      await expect(page.getByTestId('bar-cart-line')).toContainText(DEW.name);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, visits, null);
    }
  });

  test('主流程：敲手牌点饮 → 下单一杯一行 → 排队中直接撤一杯 → 空格开始做、做好了 → F7 杯贴 → 经理撤做好的一杯 → 已取 → Tab 换果吧', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、推进、撤单，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    let ids: Awaited<ReturnType<typeof setUp>> | null = null;
    const visits: number[] = [];
    try {
      ids = await setUp(page);
      const [g] = await checkin(page, ['E2E 前端线吧台']);
      visits.push(g!.visitId);
      await page.goto(NEW_URL);
      await expect(page.getByTestId('bar-desk')).toBeVisible();
      const input = page.getByTestId('bar-input');
      await expect(input).toBeFocused();
      // 敲手牌号回车：开始给他点饮（没有待取的单）
      await typeEnter(page, g!.code);
      await expect(page.getByTestId('bar-title')).toContainText('点饮');
      await expect(page.getByTestId('bar-cart-who')).toContainText(g!.code);
      // 首字母找饮品、写杯数；再到果吧点一份
      await page.getByTestId(`bar-dish-${DRINK.name}`).waitFor();
      await page.getByTestId(`bar-dish-${DRINK.name}`).click();
      await input.focus();
      await page.keyboard.press('+');
      await page.keyboard.press('+');
      await expect(page.getByTestId('bar-cart-line').first()).toContainText('×3');
      await page.keyboard.press('F3');
      await expect(page.getByTestId('bar-cart-line').first()).toContainText('加急');
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('bar-title')).toContainText('果吧');
      await page.getByTestId(`bar-dish-${FRUIT.name}`).click();
      await input.focus();
      // 连按两次回车只下一单（Codex 审查 849d2e8）：下单前先查一次点菜单、下单后查点菜单认这一单，把这两下放慢，期间再按一次回车；
      // 提交中按两次 Esc 也清不了这一单（Codex 审查 8ad0089：原来清了菜篮、提示「没有下单」，回来照样挂了账）
      const slowGuest = (u: URL) => u.pathname === '/api/dining/guest' || u.pathname === '/api/dining/receipt';
      // 8.3.46：标记随下单一起发，下单以后不再补标
      let flagPosts = 0;
      const countFlags = (r: { url: () => string; method: () => string }) => {
        if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/dining/items/flags') flagPosts += 1;
      };
      page.on('request', countFlags);
      await page.route(slowGuest, async (r) => {
        await new Promise((ok) => setTimeout(ok, 800));
        await r.continue();
      });
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('bar-recent')).toContainText(`已下单 手牌 ${g!.code}`, { timeout: 15_000 });
      await expect(page.getByTestId('bar-recent')).not.toContainText('没有下单');
      await page.unroute(slowGuest);
      const no = await lastPickup(page, g!.visitId);
      await expect(page.getByTestId('bar-recent')).toContainText(`取餐号 ${no}`);
      // 一杯一行：三杯拆成三行，加急随下单一起标上了（8.3.46：不再下单以后补标）
      page.off('request', countFlags);
      expect(flagPosts).toBe(0);
      await expect
        .poll(async () => (await cupsOf(page, g!.visitId)).filter((k) => k.name === DRINK.name).map((k) => [k.quantity, !!k.urgent]))
        .toEqual([
          [1, true],
          [1, true],
          [1, true],
        ]);
      await page.getByTestId('bar-outlet-water').click();
      await expect(page.getByTestId(`bar-ticket-${no}`)).toContainText('1/3');
      await expect(page.getByTestId(`bar-ticket-${no}`)).toContainText('3/3');
      await pickCard(page.getByTestId(`bar-ticket-${no}`));
      await input.focus();
      // Del 撤第 3 杯：还没开始做，直接撤（柚子的退菜要原因，按数字选一句）
      await page.keyboard.press('Delete');
      await expect(page.getByTestId('bar-ask')).toContainText(`撤 ${no} 的哪一杯`);
      await page.keyboard.press('3');
      await expect(page.getByTestId('bar-ask')).toContainText('还没开始做');
      await pickOption(page, '客人不要了');
      await expect(page.getByTestId('bar-recent')).toContainText(`已撤 ${no} ${DRINK.name}`);
      await expect(page.getByTestId('bar-recent')).toContainText('没开始做直接撤');
      await expect
        .poll(async () =>
          (await cupsOf(page, g!.visitId))
            .filter((k) => k.name === DRINK.name)
            .map((k) => k.status)
            .sort(),
        )
        .toEqual(['cancelled', 'queued', 'queued']);
      // 空格开始做 → 做好了 → 已取
      await page.keyboard.press(' ');
      await expect(page.getByTestId('bar-recent')).toContainText(`${no} 开始做`);
      await page.keyboard.press(' ');
      await expect(page.getByTestId('bar-recent')).toContainText('请取餐');
      // 做好了进「待取餐」那一页（水吧功能变更需求第 2、3 条）：换过去选中它
      await page.getByTestId('bar-tab-ready').click();
      await expect(page.getByTestId('bar-list-ready')).toContainText(no);
      await pickCard(page.getByTestId(`bar-ticket-${no}`));
      await input.focus();
      // F7：开现成的杯贴打印页（同右栏「打这一单杯贴」）
      const [pop] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('F7')]);
      expect(pop.url()).toContain(`/print/cup-labels/`);
      await pop.close().catch(() => undefined);
      await expect(page.getByTestId('bar-recent')).toContainText(`打 ${no} 的杯贴`);
      await input.focus();
      // Del：两杯的先问撤哪一杯；做好的要经理授权（店主就是经理）
      await page.keyboard.press('Delete');
      await expect(page.getByTestId('bar-ask')).toContainText(`撤 ${no} 的哪一杯`);
      await page.keyboard.press('2');
      await pickOption(page, '水吧');
      await pickOption(page, '做错了');
      await expect(page.getByTestId('bar-ask')).toContainText('提交审批');
      await pickOption(page, '提交审批');
      await expect(page.getByText('提交撤单审批暂未开放').first()).toBeVisible();
      await page.keyboard.press('Delete');
      await expect(page.getByTestId('bar-ask')).toContainText(`撤 ${no} 的哪一杯`);
      await page.keyboard.press('2');
      await pickOption(page, '水吧');
      await pickOption(page, '做错了');
      const kitchenBoard = '**/api/kitchen';
      await page.route(kitchenBoard, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1_200));
        await route.continue();
      });
      await pickOption(page, '经理在场授权');
      // 等这次经理撤杯的反馈，前一次直接撤同名饮品也写「已撤」。
      await expect(page.getByTestId('bar-recent')).toContainText('经理撤的');
      await expect
        .poll(async () =>
          (await cupsOf(page, g!.visitId))
            .filter((k) => k.name === DRINK.name)
            .map((k) => k.status)
            .sort(),
        )
        .toEqual(['cancelled', 'cancelled', 'done']);
      await page.keyboard.press(' ');
      await expect(page.getByTestId('bar-recent')).toContainText(`${no} 已取餐`);
      await expect.poll(async () => (await cupsOf(page, g!.visitId)).filter((k) => k.name === DRINK.name && k.status === 'served').length).toBe(1);
      await page.unroute(kitchenBoard);
      // Tab 换果吧：果吧单不发取餐号（前面在待取餐页取完了水吧那一单，切回「制作中」看果吧单）
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('bar-title')).toContainText('制作屏 · 果吧');
      await page.getByTestId('bar-tab-make').click();
      await expect(page.getByTestId('bar-list-make')).toContainText('果吧单');
      await expect(page.getByTestId('bar-list-make')).toContainText(FRUIT.name);
      await page.keyboard.press('Tab');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page, visits, ids);
    }
  });
});

/** 用别的岗位登录的另一个窗口（门店电脑尺寸） */
async function pageAs(browser: Browser, username: string) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: 1280, height: 720 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const r = await page.request.post('/api/auth/login', { data: { username, password: PASSWORD } });
  expect(r.ok(), `${username} 登录 → ${r.status()}`).toBe(true);
  return { ctx, page };
}

test.describe('前端线 · 吧台（新版）· 别的岗位', () => {
  test('只有厨房出品的敲牌号只列他的单、叫号核对；收银员（不是经理）撤已取的小额饮品直接撤', async ({ page, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、下单、撤单，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    let ids: Awaited<ReturnType<typeof setUp>> | null = null;
    const visits: number[] = [];
    // 柚子的当场授权只给超过小额退菜上限的菜发；这条用例的饮品要在上限以内（上限被别的用例改小了就临时调回，走完恢复）
    const rules = (await getJson<{ rules: { voidFreeCents: number } }>(page, '/api/admin/dining')).rules;
    const freeWas = rules.voidFreeCents;
    if (freeWas < DRINK.price) await send(page, 'put', '/api/admin/dining/rules', { voidFreeCents: 5000 });
    const others: { ctx: { close: () => Promise<void> } }[] = [];
    try {
      ids = await setUp(page);
      const [g] = await checkin(page, ['E2E 前端线吧台岗位']);
      visits.push(g!.visitId);
      // 一单做好待取；另一单标了等叫
      await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId: g!.visitId, lines: [{ itemId: ids.drink, quantity: 1 }], expectedTotal: DRINK.price });
      const done = (await cupsOf(page, g!.visitId)).find((x) => x.name === DRINK.name)!;
      await send(page, 'post', `/api/kitchen/items/${done.id}/done`, { from: 'queued' });
      const noDone = await lastPickup(page, g!.visitId);
      await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId: g!.visitId, lines: [{ itemId: ids.drink, quantity: 1 }], expectedTotal: DRINK.price });
      const held = (await cupsOf(page, g!.visitId)).find((x) => x.name === DRINK.name && x.id !== done.id)!;
      await send(page, 'post', '/api/dining/items/flags', { ids: [held.id], hold: true });
      const noHeld = await lastPickup(page, g!.visitId);

      // 只有厨房出品（lixiao）：不调要「餐饮点单」的接口
      const k = await pageAs(browser, 'lixiao');
      others.push(k);
      const denied: string[] = [];
      k.page.on('response', (r) => {
        if (r.status() === 403) denied.push(r.url());
      });
      await k.page.goto(NEW_URL);
      await expect(k.page.getByTestId('bar-who')).toContainText('不能点饮');
      await expect(k.page.getByTestId('bar-input')).toBeFocused();
      await k.page.getByTestId('bar-tab-ready').click();
      await expect(k.page.getByTestId(`bar-ticket-${noDone}`)).toBeVisible();
      // 敲牌号回车：有做好待取的照样叫号核对，没有「给他点饮」
      await typeEnter(k.page, g!.code);
      await expect(k.page.getByTestId('bar-ask')).toContainText('叫号核对');
      await expect(k.page.getByTestId('bar-ask')).not.toContainText('给他点饮');
      await pickOption(k.page, `交给客人：${noDone}`);
      await expect(k.page.getByTestId('bar-recent')).toContainText(`${noDone} 已取餐`);
      await expect.poll(async () => (await cupsOf(page, g!.visitId)).find((x) => x.id === done.id)!.status).toBe('served');
      // 再敲：只剩等叫的那一单，制作屏只列他的，提示不能下单
      await typeEnter(k.page, g!.code);
      await expect(k.page.getByText('你的岗位不能在水吧、果吧下单').first()).toBeVisible();
      await k.page.getByTestId('bar-tab-make').click();
      await expect(k.page.getByTestId('bar-list-make')).toContainText(noHeld);
      await expect(k.page.getByTestId('bar-title')).toContainText('制作屏');
      // 等叫的单按空格：不给「起做」，提示等点单的同事（先 Esc 清掉框里的牌号，空格才是推进）
      await pickCard(k.page.getByTestId(`bar-ticket-${noHeld}`));
      await k.page.getByTestId('bar-input').focus();
      await k.page.keyboard.press('Escape');
      await expect(k.page.getByTestId('bar-input')).toHaveValue('');
      await k.page.keyboard.press(' ');
      await expect(k.page.getByText('等叫要点单的同事').first()).toBeVisible();
      await expect(k.page.getByTestId('bar-ask')).not.toContainText('起做');
      // F8 看不了点菜单；Del 直接说撤不了（不问撤哪一杯）
      await k.page.keyboard.press('F8');
      await expect(k.page.getByText('你的岗位看不了点菜单').first()).toBeVisible();
      await k.page.keyboard.press('Delete');
      await expect(k.page.getByText('你的岗位撤不了').first()).toBeVisible();
      await expect(k.page.getByTestId('bar-ask')).not.toContainText('哪一杯');
      expect(denied, '只有厨房出品的不该碰到 403').toEqual([]);
      await expect(k.page.locator('[role="dialog"]')).toHaveCount(0);

      // 收银员（不是经理）撤已取的那一杯：没超过小额上限，柚子直接退，不弹当场授权
      const c = await pageAs(browser, 'xiaozhou');
      others.push(c);
      await c.page.goto(NEW_URL);
      await expect(c.page.getByTestId('bar-desk')).toBeVisible();
      await c.page.getByTestId('bar-tab-served').click();
      await c.page.getByTestId(`bar-served-row-${noDone}`).click();
      await c.page.getByTestId('bar-input').focus();
      await c.page.keyboard.press('Delete');
      await pickOption(c.page, '水吧');
      await pickOption(c.page, '做错了');
      await expect(c.page.getByTestId('bar-ask')).toContainText('提交审批');
      await expect(c.page.getByTestId('bar-ask')).not.toContainText('经理在场授权');
      await pickOption(c.page, '小额直接撤');
      await expect(c.page.getByTestId('bar-recent')).toContainText(`已撤 ${noDone} ${DRINK.name}`);
      await expect(c.page.getByTestId('bar-recent')).toContainText('小额直接撤');
      await expect.poll(async () => (await cupsOf(page, g!.visitId)).find((x) => x.id === done.id)!.status).toBe('cancelled');
      await expect(c.page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      for (const o of others) await o.ctx.close();
      if (freeWas < DRINK.price) await send(page, 'put', '/api/admin/dining/rules', { voidFreeCents: freeWas });
      await tearDown(page, visits, ids);
    }
  });
});

// ───────────── 餐饮第 1 步照旧版补的（docs/FRONTLINE_MERGE.md 第 3 节、docs/FRONTLINE_BAR.md 第 9 节） ─────────────
// 另外建的：后厨档口「E2E前端线吧台热菜档」（餐厅的炒饭）、第二个水吧档口「E2E前端线吧台调酒档」（莫吉托）、
// 两个套餐（热菜档的套餐含炒饭和吧台橙子 → 橙子在吧台出子项单；吧台档的饮品套餐含橙子和炒饭 → 卡上写「含」，炒饭在热菜档出子项单）。
// 走完明细作废、来访撤销、菜下架、从档口拿下、档口停用，可重复执行。
const HOT_STATION = 'E2E前端线吧台热菜档';
const MIX_STATION = 'E2E前端线吧台调酒档';
const RICE = { name: 'E2E前端线吧台炒饭', slot: 'restaurant:餐饮', price: 1200 };
const MOJITO = { name: 'E2E前端线吧台莫吉托', slot: 'water:手作饮料', price: 2200 };
const SET_HOT = { name: 'E2E前端线吧台热菜套餐', slot: 'restaurant:餐饮', price: 3000 };
const SET_BAR = { name: 'E2E前端线吧台饮品套餐', slot: 'water:手作饮料', price: 3200 };

type Extra = { base: Awaited<ReturnType<typeof setUp>>; hot: number; mix: number; rice: number; mojito: number; setHot: number; setBar: number; drink: number };
async function setUpExtra(page: Page): Promise<Extra> {
  const base = await setUp(page);
  const hot = await ensureStation(page, HOT_STATION, 97);
  const mix = await ensureStation(page, MIX_STATION, 98);
  const rice = await ensureDish(page, RICE, hot);
  const mojito = await ensureDish(page, MOJITO, mix);
  const setHot = await ensureDish(page, SET_HOT, hot, [
    { itemId: rice, quantity: 1 },
    { itemId: base.drink, quantity: 1 },
  ]);
  const setBar = await ensureDish(page, SET_BAR, base.stationId, [
    { itemId: base.drink, quantity: 1 },
    { itemId: rice, quantity: 1 },
  ]);
  return { base, hot, mix, rice, mojito, setHot, setBar, drink: base.drink };
}
const tearDownExtra = (page: Page, x: Extra | null) =>
  x
    ? tearDownDishes(
        page,
        [SET_HOT.name, SET_BAR.name, RICE.name, MOJITO.name],
        [
          { id: x.hot, name: HOT_STATION, sortOrder: 97 },
          { id: x.mix, name: MIX_STATION, sortOrder: 98 },
        ],
      )
    : Promise.resolve();

/** 刷手牌点一份；deliverRoom：送到客房（点单页只刷手牌不能点餐厅的菜，要开台或送到客房，菜品 SKU 表第 2 批 SM17） */
const order = (page: Page, visitId: number, itemId: number, price: number, deliverRoom?: string) =>
  send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId, lines: [{ itemId, quantity: 1 }], expectedTotal: price, ...(deliverRoom ? { deliverRoom } : {}) });
const statusOf = async (page: Page, id: number) => (await getJson<KitchenBoard>(page, '/api/kitchen')).items.find((k) => k.id === id)?.status;
const partStatus = async (page: Page, id: number) => (await getJson<KitchenBoard>(page, '/api/kitchen')).parts?.find((p) => p.id === id)?.status;

/**
 * 按一下键，等服务端到了这一步、页面自己的请求也回来了（不再「正在提交」）再按下一下：服务端先提交、后组回给页面的看板，
 * 只等服务端的话，页面那一笔可能还没回来，这时再按会被「上一笔正在提交」挡掉
 */
async function stepTo(page: Page, key: string, id: number, status: string, of: (page: Page, id: number) => Promise<string | undefined> = statusOf) {
  await page.keyboard.press(key);
  await expect.poll(() => of(page, id)).toBe(status);
  await expect(page.getByTestId('bar-desk')).not.toHaveAttribute('data-busy');
}

/** 收银员（clerk）默认也有「厨房出品」（src/shared/permissions.ts）：要「只有点单」的，临时从这个岗位拿掉，走完恢复（改完要重新登录才生效） */
async function withoutClerkKitchen<T>(page: Page, run: () => Promise<T>): Promise<T> {
  const clerk = (await getJson<{ effective: Record<string, string[]> }>(page, '/api/admin/permissions')).effective.clerk!;
  const had = clerk.includes('dining.kitchen');
  if (had) await send(page, 'put', '/api/admin/permissions', { roles: { clerk: clerk.filter((p) => p !== 'dining.kitchen') } });
  try {
    return await run();
  } finally {
    if (had) await send(page, 'put', '/api/admin/permissions', { roles: { clerk } });
  }
}

/** 收银员 xiaozhou 另开一个窗口：只有「餐饮点单」、没有「厨房出品」（岗位上另加了的跳过这条用例） */
async function orderOnly(browser: Browser) {
  const c = await pageAs(browser, 'xiaozhou');
  const me = await getJson<{ permissions: string[] }>(c.page, '/api/auth/me');
  if (me.permissions.includes('dining.kitchen') || !me.permissions.includes('dining.order')) {
    await c.ctx.close();
    test.skip(true, '演示账号 xiaozhou 拿掉收银员的「厨房出品」以后权限和预期的不一样（应该只有餐饮点单）');
  }
  return c;
}

/** 后台「出餐即算上菜」关着（要划菜）：已取的才能撤回；走完恢复 */
async function withTrackServed<T>(page: Page, run: () => Promise<T>): Promise<T> {
  const was = (await getJson<{ rules: { trackServed: boolean } }>(page, '/api/admin/dining')).rules.trackServed;
  if (!was) await send(page, 'put', '/api/admin/dining/rules', { trackServed: true });
  try {
    return await run();
  } finally {
    if (!was) await send(page, 'put', '/api/admin/dining/rules', { trackServed: false });
  }
}

test.describe('前端线 · 吧台（新版）· 照旧版补的', () => {
  test('新单高亮、全店今日；F5 待制作直接做好；F4 撤回一步（做好了、在做、已取）；连按两下只撤一步', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、推进、撤回，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    let ids: Awaited<ReturnType<typeof setUp>> | null = null;
    const visits: number[] = [];
    try {
      await withTrackServed(page, async () => {
        ids = await setUp(page);
        const [g] = await checkin(page, ['E2E 前端线吧台撤回']);
        visits.push(g!.visitId);
        const before = (await getJson<KitchenBoard>(page, '/api/kitchen')).today;
        await order(page, g!.visitId, ids.drink, DRINK.price);
        const k = (await cupsOf(page, g!.visitId)).find((x) => x.name === DRINK.name)!;
        const no = await lastPickup(page, g!.visitId);
        await page.goto(NEW_URL);
        const card = page.getByTestId(`bar-ticket-${no}`);
        const input = page.getByTestId('bar-input');
        // 新单（下单 60 秒内）：套一圈黄、写「新单」
        await expect(card).toHaveAttribute('data-fresh', '');
        await expect(card).toContainText('新单');
        // 全店今日：同 GET /api/kitchen 的 today，下了一单多了一单
        const today = (await getJson<KitchenBoard>(page, '/api/kitchen')).today;
        expect(today.orders).toBeGreaterThan(before.orders);
        await expect(page.getByTestId('bar-today')).toContainText('全店今日');
        // 别的用例同时在下单：每次拿接口现在的数比（屏 5 秒刷新一次）
        await expect
          .poll(async () => {
            const t = (await getJson<KitchenBoard>(page, '/api/kitchen')).today;
            return (await page.getByTestId('bar-today').innerText()).includes(`全店今日 ${t.orders} 单 · ${t.dishes} 份`);
          })
          .toBe(true);
        // F5：跳过开始做直接做好（照旧版「待做」栏的「出餐」）
        await pickCard(card);
        await input.focus();
        await page.keyboard.press('F5');
        await expect(page.getByTestId('bar-recent')).toContainText(`${no} 做好了，请取餐`);
        await expect.poll(() => statusOf(page, k.id)).toBe('done');
        // 做好了进「待取餐」那一页（水吧功能变更需求第 2、3 条），叫号屏在那一页顶上
        await expect(page.getByTestId('bar-desk')).not.toHaveAttribute('data-busy');
        await page.getByTestId('bar-tab-ready').click();
        await expect(page.getByTestId('bar-list-ready')).toContainText(no);
        await expect(page.getByTestId('bar-pickups-ready')).toContainText(no);
        await pickCard(card);
        await input.focus();
        // F4：没开始过就做好的 → 回待制作
        await stepTo(page, 'F4', k.id, 'queued');
        await expect(page.getByTestId('bar-recent')).toContainText(`${no} 撤回了一步`);
        await expect(page.getByTestId('bar-list-make')).toContainText(no);
        // 空格开始做 → F4 回待制作
        await stepTo(page, ' ', k.id, 'cooking');
        await stepTo(page, 'F4', k.id, 'queued');
        await expect(card).toContainText('待制作');
        // 空格两下（开始做、做好了）→ 到待取餐页选中它 → F4 回制作中
        await stepTo(page, ' ', k.id, 'cooking');
        await stepTo(page, ' ', k.id, 'done');
        await page.getByTestId('bar-tab-ready').click();
        await pickCard(card);
        await input.focus();
        await stepTo(page, 'F4', k.id, 'cooking');
        await expect(card).toContainText('制作中');
        // 做好了 → 待取餐页 F2 叫号（次数存在服务端）→ 空格已取；在「已取」里 F4 撤回已取 → 回待取餐，叫号屏又写「请取餐」
        await stepTo(page, ' ', k.id, 'done');
        await page.getByTestId('bar-tab-ready').click();
        await pickCard(card);
        await input.focus();
        await page.keyboard.press('F2');
        await expect(page.getByTestId('bar-recent')).toContainText(`叫号 ${no}（第 1 次）`);
        await expect(card).toContainText('叫过 1 次');
        await stepTo(page, ' ', k.id, 'served');
        await page.getByTestId('bar-tab-served').click();
        await page.getByTestId(`bar-served-row-${no}`).click();
        await input.focus();
        await stepTo(page, 'F4', k.id, 'done');
        await expect(page.getByTestId('bar-list-ready')).toContainText(no);
        await expect(page.getByTestId('bar-pickups-ready')).toContainText(no);
        // 连按两下 F4：只撤一步。把第一下的撤回放慢 800 毫秒（同上面连按两次回车），第二下一定落在它回来之前：
        // 「上一笔正在提交」，只发一下（不放慢的话第一下可能已经回来、屏上成了制作中，第二下是正当的再撤一步）
        const undos: string[] = [];
        const slowUndo = '**/api/kitchen/items/*/undo';
        await page.route(slowUndo, async (r) => {
          undos.push(new URL(r.request().url()).pathname);
          await new Promise((ok) => setTimeout(ok, 800));
          await r.continue();
        });
        await page.keyboard.press('F4');
        await page.keyboard.press('F4');
        await expect(page.getByText('上一笔正在提交').first()).toBeVisible();
        await expect.poll(() => statusOf(page, k.id)).toBe('cooking');
        await expect(page.getByTestId('bar-desk')).not.toHaveAttribute('data-busy');
        await page.unroute(slowUndo);
        expect(undos).toEqual([`/api/kitchen/items/${k.id}/undo`]);
        expect(await statusOf(page, k.id)).toBe('cooking');
        await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      });
    } finally {
      await tearDown(page, visits, ids);
    }
  });

  // 试营业前排查，2026-12-31：推完一单选中的自动换成下一单，手快多按的几下原来把排在后面的客人也记成了「已取餐」
  test('待取餐连着按几下空格（不是按住不放）：只推选中的那一单，自动换上来的下一单不动；自己点选了换一单，马上能按', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、推进，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    let ids: Awaited<ReturnType<typeof setUp>> | null = null;
    const visits: number[] = [];
    try {
      await withTrackServed(page, async () => {
        ids = await setUp(page);
        const cups: { id: number; no: string }[] = [];
        for (const g of await checkin(page, ['E2E 吧台连按甲', 'E2E 吧台连按乙'])) {
          visits.push(g.visitId);
          await order(page, g.visitId, ids.drink, DRINK.price);
          const k = (await cupsOf(page, g.visitId)).find((x) => x.name === DRINK.name)!;
          await send(page, 'post', `/api/kitchen/items/${k.id}/done`, { from: 'queued' });
          cups.push({ id: k.id, no: await lastPickup(page, g.visitId) });
        }
        const [a, b] = [cups[0]!, cups[1]!];
        const serves: string[] = [];
        page.on('request', (r) => {
          const path = new URL(r.url()).pathname;
          if (r.method() === 'POST' && /^\/api\/kitchen\/items\/\d+\/serve$/.test(path)) serves.push(path);
        });
        await page.goto(NEW_URL);
        await page.getByTestId('bar-tab-ready').click();
        await pickCard(page.getByTestId(`bar-ticket-${a.no}`));
        const input = page.getByTestId('bar-input');
        await input.focus();
        for (let i = 0; i < 4; i++) await page.keyboard.press(' ', { delay: 100 });
        await expect.poll(() => statusOf(page, a.id)).toBe('served');
        await expect(page.getByTestId('bar-desk')).not.toHaveAttribute('data-busy');
        expect(serves).toEqual([`/api/kitchen/items/${a.id}/serve`]);
        expect(await statusOf(page, b.id)).toBe('done');
        // 自己点了乙那一单：不用等，按一下就取
        await pickCard(page.getByTestId(`bar-ticket-${b.no}`));
        await input.focus();
        await stepTo(page, ' ', b.id, 'served');
        expect(serves).toEqual([a, b].map((x) => `/api/kitchen/items/${x.id}/serve`));
        await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      });
    } finally {
      await tearDown(page, visits, ids);
    }
  });

  test('只有点单权限的：F5、F4 撤回开始做都不让按（不发请求），撤回已取能按；只有厨房出品的 F5 能按', async ({ page, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、推进、撤回、临时改收银员的权限，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    let ids: Awaited<ReturnType<typeof setUp>> | null = null;
    const visits: number[] = [];
    const others: { ctx: { close: () => Promise<void> } }[] = [];
    try {
      await withTrackServed(page, () =>
        withoutClerkKitchen(page, async () => {
          ids = await setUp(page);
          const [g] = await checkin(page, ['E2E 前端线吧台撤回岗位']);
          visits.push(g!.visitId);
          await order(page, g!.visitId, ids.drink, DRINK.price);
          const k = (await cupsOf(page, g!.visitId)).find((x) => x.name === DRINK.name)!;
          const no = await lastPickup(page, g!.visitId);

          // 收银员 xiaozhou：收银员默认也有厨房出品，这条用例临时拿掉，只剩「餐饮点单」
          const c = await orderOnly(browser);
          others.push(c);
          const posts: string[] = [];
          c.page.on('request', (r) => {
            if (r.method() === 'POST' && r.url().includes('/api/kitchen/')) posts.push(new URL(r.url()).pathname);
          });
          await c.page.goto(NEW_URL);
          const card = c.page.getByTestId(`bar-ticket-${no}`);
          await expect(card).toBeVisible();
          await expect(card.getByTestId('bar-act-card-F5')).toHaveAttribute('aria-disabled', 'true');
          await pickCard(card);
          await c.page.getByTestId('bar-input').focus();
          await c.page.keyboard.press('F5');
          await expect(c.page.getByText('开始做、做好了要「厨房出品」权限').first()).toBeVisible();
          // 开始做了（店主在接口上按）：F4 撤回开始做不让按
          await send(page, 'post', `/api/kitchen/items/${k.id}/start`, { from: 'queued' });
          await expect(card).toContainText('制作中');
          await expect(card.getByTestId('bar-act-card-F4')).toHaveAttribute('aria-disabled', 'true');
          await c.page.keyboard.press('F4');
          await expect(c.page.getByText('撤回开始做、做好了要「厨房出品」权限').first()).toBeVisible();
          expect(await statusOf(page, k.id)).toBe('cooking');
          expect(posts, '不能按的不发请求').toEqual([]);
          // 做好了、取走了：撤回已取能按（回待取餐）
          await send(page, 'post', `/api/kitchen/items/${k.id}/done`, { from: 'cooking' });
          await send(page, 'post', `/api/kitchen/items/${k.id}/serve`, { from: 'done' });
          await c.page.getByTestId('bar-tab-served').click();
          await expect(c.page.getByTestId(`bar-served-row-${no}`)).toBeVisible();
          await c.page.getByTestId(`bar-served-row-${no}`).click();
          await c.page.getByTestId('bar-input').focus();
          await c.page.keyboard.press('F4');
          await expect.poll(() => statusOf(page, k.id)).toBe('done');
          await expect(c.page.getByTestId('bar-recent')).toContainText(`${no} 撤回了一步`);
          expect(posts).toEqual([`/api/kitchen/items/${k.id}/undo`]);

          // 只有厨房出品（lixiao）：另一杯 F5 直接做好
          await order(page, g!.visitId, ids.drink, DRINK.price);
          const k2 = (await cupsOf(page, g!.visitId)).find((x) => x.name === DRINK.name && x.id !== k.id)!;
          const no2 = await lastPickup(page, g!.visitId);
          const l = await pageAs(browser, 'lixiao');
          others.push(l);
          await l.page.goto(NEW_URL);
          await pickCard(l.page.getByTestId(`bar-ticket-${no2}`));
          await l.page.getByTestId('bar-input').focus();
          await l.page.keyboard.press('F5');
          await expect.poll(() => statusOf(page, k2.id)).toBe('done');
          await l.page.getByTestId('bar-tab-ready').click();
          await expect(l.page.getByTestId('bar-list-ready')).toContainText(no2);
        }),
      );
    } finally {
      for (const o of others) await o.ctx.close();
      await tearDown(page, visits, ids);
    }
  });

  test('套餐：热菜套餐里的饮品在吧台出子项单（空格推进、F4 撤回）；吧台的饮品套餐卡上写「含」和别的档口做到哪', async ({ page, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会建菜、下单、推进，只在门店电脑尺寸跑一次');
    test.setTimeout(180_000);
    await login(page, 'linlan');
    let x: Extra | null = null;
    const visits: number[] = [];
    const others: { ctx: { close: () => Promise<void> } }[] = [];
    try {
      x = await setUpExtra(page);
      const [g] = await checkin(page, ['E2E 前端线吧台套餐']);
      visits.push(g!.visitId);
      // 热菜套餐是餐厅的菜：送到客房点（还是这张手牌的单）
      await order(page, g!.visitId, x.setHot, SET_HOT.price, 'E2E801');
      await order(page, g!.visitId, x.setBar, SET_BAR.price);
      const barNo = await lastPickup(page, g!.visitId);
      const board = await getJson<KitchenBoard>(page, '/api/kitchen');
      const hotItem = board.items.find((k) => k.visitId === g!.visitId && k.name === SET_HOT.name)!;
      const barItem = board.items.find((k) => k.visitId === g!.visitId && k.name === SET_BAR.name)!;
      const drinkPart = board.parts!.find((p) => p.kitchenItemId === hotItem.id && p.name === DRINK.name)!;
      const ricePart = board.parts!.find((p) => p.kitchenItemId === barItem.id && p.name === RICE.name)!;

      await page.goto(NEW_URL);
      await page.getByTestId('bar-outlet-water').click();
      const part = page.getByTestId(`bar-part-${drinkPart.id}`);
      await expect(page.getByTestId('bar-list-make').getByTestId(`bar-part-${drinkPart.id}`)).toBeVisible();
      await expect(part).toContainText(`套餐「${SET_HOT.name}」里的`);
      await expect(part).toContainText(DRINK.name);
      // 空格开始做 → 空格做好了（随套餐上、不叫号）→ F4 撤回到制作中
      await pickCard(part);
      await page.getByTestId('bar-input').focus();
      await stepTo(page, ' ', drinkPart.id, 'cooking', partStatus);
      await expect(part).toContainText('制作中');
      await stepTo(page, ' ', drinkPart.id, 'done', partStatus);
      await page.getByTestId('bar-tab-ready').click();
      await expect(page.getByTestId('bar-list-ready').getByTestId(`bar-part-${drinkPart.id}`)).toContainText('随套餐上');
      await pickCard(part);
      await page.getByTestId('bar-input').focus();
      await stepTo(page, 'F4', drinkPart.id, 'cooking', partStatus);
      // 子项单不打杯贴、不单独撤
      await page.keyboard.press('F7');
      await expect(page.getByText('子项单不打杯贴').first()).toBeVisible();
      await page.keyboard.press('Delete');
      await expect(page.getByText('套餐里的一样不单独撤').first()).toBeVisible();

      // 吧台的饮品套餐：卡上写「含」，别的档口（热菜档的炒饭）做到哪
      const setCard = page.getByTestId(`bar-ticket-${barNo}`);
      await expect(setCard).toContainText('含 ');
      await expect(setCard).toContainText(`${DRINK.name}×1`);
      const tickets = setCard.getByTestId(`kds-part-tickets-${barItem.id}`);
      await expect(tickets).toContainText(`${RICE.name}×1 · ${HOT_STATION} 待做`);
      await send(page, 'post', `/api/kitchen/parts/${ricePart.id}/start`, { from: 'queued' });
      await send(page, 'post', `/api/kitchen/parts/${ricePart.id}/done`, { from: 'cooking' });
      await expect(tickets).toContainText('已出餐', { timeout: 15_000 });

      // 只有点单权限的（收银员默认也有厨房出品，临时拿掉）：子项单的按钮灰着（接口只给厨房出品）
      await withoutClerkKitchen(page, async () => {
        const c = await orderOnly(browser);
        others.push(c);
        await c.page.goto(NEW_URL);
        await c.page.getByTestId('bar-outlet-water').click();
        await expect(c.page.getByTestId(`bar-part-${drinkPart.id}`).getByTestId('bar-act-card-F4')).toHaveAttribute('aria-disabled', 'true');
        await expect(c.page.getByTestId(`bar-part-${drinkPart.id}`).getByTestId('bar-act-card-空格')).toHaveAttribute('aria-disabled', 'true');
      });
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      for (const o of others) await o.ctx.close();
      await tearDown(page, visits, x?.base ?? null);
      await tearDownExtra(page, x);
    }
  });

  test('按档口看：几个水吧档口时一排档口，点一个只列那个档口的单，刷新还记着；F3 换档口', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会建档口、下单，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    let x: Extra | null = null;
    const visits: number[] = [];
    try {
      x = await setUpExtra(page);
      const [g] = await checkin(page, ['E2E 前端线吧台档口']);
      visits.push(g!.visitId);
      await order(page, g!.visitId, x.drink, DRINK.price);
      const noA = await lastPickup(page, g!.visitId);
      await order(page, g!.visitId, x.mojito, MOJITO.price);
      const noB = await lastPickup(page, g!.visitId);
      await page.goto(NEW_URL);
      await page.getByTestId('bar-outlet-water').click();
      await expect(page.getByTestId('bar-station-全部档口')).toBeVisible();
      await expect(page.getByTestId(`bar-station-${STATION}`)).toBeVisible();
      await expect(page.getByTestId(`bar-station-${MIX_STATION}`)).toBeVisible();
      await expect(page.getByTestId(`bar-ticket-${noA}`)).toBeVisible();
      await expect(page.getByTestId(`bar-ticket-${noB}`)).toBeVisible();
      // 看全部档口时卡上写档口
      await expect(page.getByTestId(`bar-ticket-${noB}`)).toContainText(MIX_STATION);
      const countAll = Number(await page.getByTestId('bar-col-make').locator('h3 .num').innerText());
      // 只看调酒档：吧台橙子那一单不列，数目少了
      await page.getByTestId(`bar-station-${MIX_STATION}`).click();
      await expect(page.getByTestId(`bar-station-${MIX_STATION}`)).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId(`bar-ticket-${noB}`)).toBeVisible();
      await expect(page.getByTestId(`bar-ticket-${noA}`)).toHaveCount(0);
      await expect.poll(async () => Number(await page.getByTestId('bar-col-make').locator('h3 .num').innerText())).toBeLessThan(countAll);
      // 刷新：这台设备还记着看调酒档
      await page.reload();
      await expect(page.getByTestId(`bar-station-${MIX_STATION}`)).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId(`bar-ticket-${noA}`)).toHaveCount(0);
      // F3 一个一个换，换回全部两单都在
      await page.getByTestId('bar-input').focus();
      for (let i = 0; i < 12 && (await page.getByTestId('bar-station-全部档口').getAttribute('aria-checked')) !== 'true'; i++) {
        await page.keyboard.press('F3');
        await expect(page.getByText(/制作屏(只列|列水吧全部档口)/).first()).toBeVisible();
      }
      await expect(page.getByTestId('bar-station-全部档口')).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId(`bar-ticket-${noA}`)).toBeVisible();
      await expect(page.getByTestId(`bar-ticket-${noB}`)).toBeVisible();
    } finally {
      await tearDown(page, visits, x?.base ?? null);
      await tearDownExtra(page, x);
    }
  });
  // 送到哪张桌（小程序扫桌码的 deliverTo、送达房号 deliverRoom）：这份用例下不了小程序的单，由单元用例 tests/frontline-bar-merge.test.ts 覆盖
});

// 内测复盘（2027-01-01）：选中的是哪一单就认哪一单。别处推走了谁也不选；自己推完换到下一单以后，别处加急、来新单都不换人；
// 回话晚到不把人拉回去；按住不放只算一下；推之前发出的那次刷新后到，不把单盖回上一步
test.describe('前端线 · 吧台（新版）· 选中的不被换掉', () => {
  type Cup = { id: number; visitId: number; no: string };
  /** 几位客人各点一杯、各做到要的那一步；用完收拾。posts 是页面自己发的出品、撤单（用例走接口的不算），写成「哪一步 编号」 */
  async function withCups(page: Page, labels: string[], state: 'queued' | 'cooking' | 'done', run: (cups: Cup[], posts: string[]) => Promise<void>) {
    await login(page, 'linlan');
    let ids: Awaited<ReturnType<typeof setUp>> | null = null;
    const visits: number[] = [];
    try {
      await withTrackServed(page, async () => {
        ids = await setUp(page);
        const cups: Cup[] = [];
        for (const g of await checkin(page, labels)) {
          visits.push(g.visitId);
          await order(page, g.visitId, ids.drink, DRINK.price);
          const k = (await cupsOf(page, g.visitId)).find((x) => x.name === DRINK.name)!;
          if (state !== 'queued') await send(page, 'post', `/api/kitchen/items/${k.id}/${state === 'done' ? 'done' : 'start'}`, { from: 'queued' });
          cups.push({ id: k.id, visitId: g.visitId, no: await lastPickup(page, g.visitId) });
        }
        const posts: string[] = [];
        page.on('request', (r) => {
          const path = new URL(r.url()).pathname;
          const step = /^\/api\/kitchen\/items\/(\d+)\/(\w+)$/.exec(path);
          if (r.method() !== 'POST') return;
          if (step) posts.push(`${step[2]} ${step[1]}`);
          else if (path.endsWith('/void')) posts.push(path);
        });
        await page.goto(NEW_URL);
        await run(cups, posts);
        await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      });
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, visits, ids);
    }
  }
  const hint = (page: Page) => page.getByTestId('bar-hint');
  const idle = (page: Page) => expect(page.getByTestId('bar-desk')).not.toHaveAttribute('data-busy');
  /** 点选一单，光标放回输入框（按键才归这一页） */
  async function choose(page: Page, c: Cup) {
    await pickCard(page.getByTestId(`bar-ticket-${c.no}`));
    await page.getByTestId('bar-input').focus();
    await expect(hint(page)).toContainText(`选中 ${c.no}`);
  }
  /** 给接口加一段路：发出去的先等这么久 */
  const slow = (page: Page, url: string, ms: number) =>
    page.route(url, async (r) => {
      await new Promise((ok) => setTimeout(ok, ms));
      await r.continue();
    });

  test('待取餐选中的那一单被别的屏交走了：谁也不选，按空格说一句，不把排第一的客人记成已取餐；↓ 选好再按照常', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、推进，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await withCups(page, ['E2E 吧台别处交甲', 'E2E 吧台别处交乙', 'E2E 吧台别处交丙'], 'done', async ([a, b, c], posts) => {
      await page.getByTestId('bar-tab-ready').click();
      await choose(page, c!);
      await send(page, 'post', `/api/kitchen/items/${c!.id}/serve`, { from: 'done' });
      await expect(page.getByTestId(`bar-ticket-${c!.no}`)).toHaveCount(0, { timeout: 30_000 });
      await page.keyboard.press(' ');
      await page.waitForTimeout(800);
      expect(posts, '别的客人的单不能动').toEqual([]);
      for (const x of [a!, b!]) expect(await statusOf(page, x.id)).toBe('done');
      await expect(page.getByText(`刚才选中的 ${c!.no} 已经不在「待取餐」里了`).first()).toBeVisible();
      // 直接做好、撤回、撤单、叫号、打杯贴也一样
      for (const key of ['F5', 'F4', 'Delete', 'F2', 'F7']) await page.keyboard.press(key);
      await page.waitForTimeout(500);
      expect(posts).toEqual([]);
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      // ↓ 到顶上来的那一单，按空格照常交
      await page.keyboard.press('ArrowDown');
      await expect(hint(page)).toContainText(`选中 ${b!.no}`);
      await stepTo(page, ' ', b!.id, 'served');
      expect(posts).toEqual([`serve ${b!.id}`]);
      // 自己推完的照旧自动换到下一单（SO24）
      await expect(hint(page)).toContainText(`选中 ${a!.no}`);
    });
  });

  test('自己推完换到下一单以后，别处给后面一单点了加急、排到最前面：选中的还是原来那一单', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、推进，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await withCups(page, ['E2E 吧台加急甲', 'E2E 吧台加急乙', 'E2E 吧台加急丙'], 'queued', async ([a, b, c], posts) => {
      await choose(page, a!);
      await stepTo(page, 'F5', a!.id, 'done');
      await expect(hint(page)).toContainText(`选中 ${b!.no}`);
      await send(page, 'post', '/api/dining/items/flags', { ids: [c!.id], urgent: true });
      await expect(page.getByTestId('bar-list-make').locator('[data-testid^="bar-ticket-A"]').first()).toHaveAttribute('data-testid', `bar-ticket-${c!.no}`, { timeout: 30_000 });
      await page.waitForTimeout(1_000);
      await page.keyboard.press(' ');
      await expect.poll(() => posts.length).toBe(2);
      await idle(page);
      expect(posts, '开始做的是选中的那一单，不是刚排到前面的').toEqual([`done ${a!.id}`, `start ${b!.id}`]);
      expect(await statusOf(page, c!.id)).toBe('queued');
    });
  });

  test('按空格推完马上按 ↓ 换了一单：回话晚到不把选中拨走，接着按的推的是自己选的那一单', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、推进，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await withCups(page, ['E2E 吧台晚到甲', 'E2E 吧台晚到乙', 'E2E 吧台晚到丙'], 'cooking', async ([a, b, c], posts) => {
      await slow(page, '**/api/kitchen/items/*/done', 800);
      await choose(page, b!);
      await page.keyboard.press(' ');
      await page.keyboard.press('ArrowDown');
      await expect(hint(page)).toContainText(`选中 ${c!.no}`);
      await expect(page.getByTestId('bar-desk')).toHaveAttribute('data-busy', '');
      await idle(page);
      await expect(page.getByTestId(`bar-ticket-${b!.no}`)).toHaveCount(0);
      await page.waitForTimeout(1_000);
      await page.keyboard.press(' ');
      await expect.poll(() => posts.length).toBe(2);
      await idle(page);
      expect(posts, '推的是自己 ↓ 选的那一单').toEqual([`done ${b!.id}`, `done ${c!.id}`]);
      expect(await statusOf(page, a!.id)).toBe('cooking');
    });
  });

  test('撤回一步还没回来就换到「已取」那一页：回来以后不把人拉回「制作中」', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、撤回，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await withCups(page, ['E2E 吧台撤回换页甲', 'E2E 吧台撤回换页乙'], 'done', async ([a, b]) => {
      await send(page, 'post', `/api/kitchen/items/${b!.id}/serve`, { from: 'done' });
      await slow(page, '**/api/kitchen/items/*/undo', 800);
      await page.getByTestId('bar-tab-ready').click();
      await choose(page, a!);
      await page.keyboard.press('F4');
      await page.getByTestId('bar-tab-served').click();
      await expect(page.getByTestId('bar-desk')).toHaveAttribute('data-busy', '');
      await idle(page);
      await expect.poll(() => statusOf(page, a!.id)).toBe('queued');
      await expect(page.getByTestId('bar-recent')).toContainText(`${a!.no} 撤回了一步`);
      await expect(page.getByTestId('bar-tab-served')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId(`bar-served-row-${b!.no}`)).toHaveAttribute('data-selected', 'true');
      // 没走开的照旧跟着它回去
      await page.getByTestId('bar-input').focus();
      await page.keyboard.press('F4');
      await expect(page.getByTestId('bar-tab-ready')).toHaveAttribute('aria-selected', 'true');
      await expect(hint(page)).toContainText(`选中 ${b!.no}`);
    });
  });

  test('F8 看谁的点菜单，按住回车不放：只答这一句，不把点菜单里的饮品一杯接一杯撤掉', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await withCups(page, ['E2E 吧台按住回车'], 'queued', async ([a], posts) => {
      // 再点一杯：点菜单里两杯待制作的
      const drink = (await cupsOf(page, a!.visitId))[0]!.itemId!;
      await order(page, a!.visitId, drink, DRINK.price);
      await choose(page, a!);
      await page.keyboard.press('F8');
      await expect(page.getByTestId('ask-panel')).toContainText('看谁的点菜单');
      for (let i = 0; i < 40; i++) {
        await page.keyboard.down('Enter');
        await page.waitForTimeout(40);
      }
      await page.keyboard.up('Enter');
      await expect(page.getByTestId('bar-sheet')).toBeVisible();
      await page.waitForTimeout(500);
      expect(posts, '一杯都不能撤').toEqual([]);
      await expect(page.getByTestId('bar-sheet-row')).toHaveCount(2);
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      // 松开再按一下才问撤哪一句
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('ask-panel')).toContainText(`· ${DRINK.name}`);
      await expect(page.getByTestId('ask-panel')).toContainText('撤 A');
      await page.keyboard.press('Escape');
      expect(posts).toEqual([]);
    });
  });

  test('点饮搜着：高亮的那一杯刚好沽清、排到后面，回车说它卖完了，不把顶上来的另一杯加进单里', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会发牌，只在门店电脑尺寸跑一次');
    test.setTimeout(90_000);
    await login(page, 'linlan');
    const visits: number[] = [];
    try {
      const [g] = await checkin(page, ['E2E 吧台搜饮品']);
      visits.push(g!.visitId);
      // 菜单取真的，只把菜换成两杯合成的：不碰库里的菜
      const syn: MenuDish = { id: 990_811, name: '合成葱油茶', category: '合成', price: 2800, stationId: 990_811, stationName: '合成档口', remaining: null, outlet: 'water', group: '手作饮料' };
      const other: MenuDish = { ...syn, id: 990_812, name: '合成葱油奶' };
      const dishes = [{ ...syn }, other];
      await page.route('**/api/dining/menu', async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: { ...((await res.json()) as DiningMenu), dishes } });
      });
      await page.goto(NEW_URL);
      await expect(page.getByTestId('bar-desk')).toBeVisible();
      await typeEnter(page, g!.code);
      await expect(page.getByTestId('bar-title')).toContainText('点饮');
      await page.keyboard.type('hccy', { delay: 40 });
      await expect(page.getByTestId(`bar-dish-${syn.name}`)).toHaveClass(/border-yuzu/);
      // 沽清了高亮的这一杯，菜单 10 秒取一次：排到最后
      dishes[0]!.remaining = 0;
      await expect(page.getByTestId(`bar-dish-${syn.name}`)).toContainText('已沽清', { timeout: 25_000 });
      await expect(page.getByTestId('bar-menu').getByRole('button').first()).toContainText(other.name);
      await page.keyboard.type(' 2', { delay: 40 });
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
      await expect(page.getByTestId('bar-cart-line')).toHaveCount(0);
      await expect(page.getByText(`「${syn.name}」现在不卖`).first()).toBeVisible();
      // 自己改选另一杯，照样加得上
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('bar-cart-line').first()).toContainText(other.name);
      await expect(page.getByTestId('bar-cart-line').first()).toContainText('×2');
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, visits, null);
    }
  });

  test('开始做之前发出的那次刷新后到：屏上不退回「待制作」，接着按空格照样做好', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、推进，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await withCups(page, ['E2E 吧台旧刷新'], 'queued', async ([a], posts) => {
      const card = page.getByTestId(`bar-ticket-${a!.no}`);
      await choose(page, a!);
      const late = await holdStaleBoard(page, '/api/kitchen');
      await late.held;
      await page.keyboard.press(' ');
      await expect(card).toContainText('制作中');
      await idle(page);
      await late.release();
      await page.waitForTimeout(300);
      expect(await card.innerText(), '旧的那一份不能盖回来').toContain('制作中');
      await page.keyboard.press(' ');
      await expect.poll(() => statusOf(page, a!.id)).toBe('done');
      expect(posts).toEqual([`start ${a!.id}`, `done ${a!.id}`]);
    });
  });
});

test.describe('前端线 · 吧台（新版）· 刷卡', () => {
  test.setTimeout(150_000);
  // 这条用例专用的芯片号，走完解绑
  const CARD = { a: 'E2ECE1001', b: 'E2ECE1002', unbound: 'E2ECE1009' } as const;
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

  test('有做好待取的滴卡 = 叫号核对；没有的滴卡 = 给他点饮；重复「本次已刷」；没绑的、人手敲 8 位', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、下单、绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    let ids: Awaited<ReturnType<typeof setUp>> | null = null;
    const visits: number[] = [];
    try {
      ids = await setUp(page);
      const [a, b] = await checkin(page, ['E2E 前端线吧台刷卡甲', 'E2E 前端线吧台刷卡乙']);
      visits.push(a!.visitId, b!.visitId);
      const pool = await poolOf(page);
      await bindCard(page, pool.find((x) => x.code === a!.code)!.id, CARD.a);
      await bindCard(page, pool.find((x) => x.code === b!.code)!.id, CARD.b);
      // 乙的一杯做好了在等取
      await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId: b!.visitId, lines: [{ itemId: ids.drink, quantity: 1 }], expectedTotal: DRINK.price });
      const k = (await cupsOf(page, b!.visitId)).find((x) => x.name === DRINK.name)!;
      await send(page, 'post', `/api/kitchen/items/${k.id}/done`, { from: 'queued' });
      const no = await lastPickup(page, b!.visitId);

      await page.goto(NEW_URL);
      await page.getByTestId('bar-tab-ready').click();
      await expect(page.getByTestId(`bar-ticket-${no}`)).toBeVisible();
      const input = page.getByTestId('bar-input');
      await input.focus();
      // 快的读卡器滴乙：叫号核对，交给客人记已取；框里没有卡号
      await swipe(page, CARD.b);
      await expect(page.getByTestId('bar-ask')).toContainText('叫号核对');
      await expect(input).not.toHaveValue(/E2ECE/);
      await pickOption(page, `交给客人：${no}`);
      await expect(page.getByTestId('bar-recent')).toContainText(`${no} 已取餐`);
      await expect.poll(async () => (await cupsOf(page, b!.visitId)).find((x) => x.id === k.id)!.status).toBe('served');
      // 没绑的卡
      await swipe(page, CARD.unbound);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      // 慢的读卡器（字间隔 80 毫秒）滴甲：没有待取的，开始给他点饮
      await swipe(page, CARD.a, 80);
      await expect(page.getByTestId('bar-cart-who')).toContainText(a!.code);
      await expect(input).toHaveValue('');
      // 同一位再滴：本次已刷
      await swipe(page, CARD.a);
      await expect(page.getByText(`${a!.code} 本次已刷`).first()).toBeVisible();
      // 人手每个字 150 毫秒敲 8 位：照旧是敲的字（找饮品），不当刷卡
      await input.focus();
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('bar-title')).toContainText('制作屏');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await tearDown(page, visits, ids);
    }
  });
});

test.describe('前端线 · 吧台（新版）· 三台目标设备', () => {
  test('五个尺寸下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量几个尺寸，只在门店电脑这一组跑一次');
    for (const d of DEVICES) await checkSize(browser, d.viewport);
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('bar-desk')).toBeVisible();
    await expect(page.getByTestId('bar-input')).toBeVisible();
    await expectFits(page);
    await page.getByTestId('bar-tab-served').click();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

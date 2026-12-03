// 前端线第三波 · 吧台（新版，docs/FRONTLINE_BAR.md）：新地址 /crm/new/bar，旧版照旧在 /crm/dining/pickup（取餐叫号）与厨房出品。
//   ① 新地址能打开：制作、待取餐两栏、右栏、底部整页唯一的输入框与一排键都在；页头「旧版取餐叫号」回原地址；对不上的有提示；
//      没选中单按 F7 提示先选；没有弹窗；
//   ② 主流程（会下单、推进、撤单，只在门店电脑跑；店主自己是经理）：敲手牌号开始点饮 → 点三杯、加急、果吧一份 → 空着回车下单（一杯一行）→
//      Del 撤第 3 杯（排队中直接撤，选原因）→ 空格开始做 → 空格做好了（待取餐）→ F7 开现成的杯贴打印页 →
//      Del 撤第 2 杯（做好的：提交审批暂未开放；经理在场授权 = 店主直接撤）→ 空格已取 → Tab 换果吧；
//   ②b 别的岗位（只在门店电脑跑）：收银员 xiaozhou（不是经理）撤做好的饮品，没超过小额退菜上限的「小额直接撤」（柚子不给小额发当场授权）；
//      只有厨房出品的 lixiao 敲牌号 = 本地找他的单、叫号核对，不调要点单权限的接口，F8 看不了点菜单，Del 直接说撤不了；
//   ③ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给客人绑专用芯片号（E2ECE1 开头），
//      有做好待取的滴卡 = 叫号核对（交给客人记已取）；没有的滴卡 = 给他点饮；同一张再滴「本次已刷」；没绑的写原因；人手 150 毫秒一个字敲 8 位不当刷卡。走完解绑；
//   ④ 三台目标设备与平板横屏下不横向溢出（在门店电脑这一组里另开窗口，只读）。
// 数据自己建：档口「E2E前端线吧台档」、水吧「E2E前端线吧台橙子」、果吧「E2E前端线吧台西瓜」；走完明细作废、来访撤销、饮品下架、从档口拿下、档口停用，可重复执行。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import type { DiningReceipt, KitchenBoard } from '../src/shared/dining';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const NEW_URL = '/crm/new/bar';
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
// 关着的就临时打开（只改这一个开关），这个文件跑完恢复原样（照 frontline-tablet、frontline-kitchen 的做法）
let diningWasOff = false;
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
  await api.dispose();
});
test.afterAll(async () => {
  if (!diningWasOff) return;
  const api = await ownerRequest();
  await api.put('/api/admin/dining/rules', { data: { enabled: false } });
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

/** 专用档口（启用）与两道饮品（上架、挂到这个档口、不限量）；上次收拾时从档口拿下的按价目找回来重新挂上 */
async function setUp(page: Page): Promise<{ stationId: number; drink: number; fruit: number }> {
  type Admin = { stations: { id: number; name: string; active: boolean }[] };
  let admin = await getJson<Admin>(page, '/api/admin/dining');
  const st = admin.stations.find((s) => s.name === STATION);
  if (!st) await send(page, 'post', '/api/admin/dining/stations', { name: STATION, sortOrder: 96, active: true });
  else if (!st.active) await send(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: STATION, sortOrder: 96, active: true });
  admin = await getJson<Admin>(page, '/api/admin/dining');
  const stationId = admin.stations.find((s) => s.name === STATION)!.id;
  const ensure = async (def: typeof DRINK) => {
    let d = await findDish(page, def.name);
    if (!d) {
      const it = (await getJson<{ items: { id: number; name: string }[] }>(page, '/api/catalog?all=1')).items.find((i) => i.name === def.name);
      if (it) {
        await send(page, 'put', '/api/admin/dining/items', { items: [{ id: it.id, stationId, slot: def.slot }] });
        d = await findDish(page, def.name);
      }
    }
    const fields = { name: def.name, category: 'E2E 前端线', slot: def.slot, stationId, methods: [], addons: [], combo: [] };
    if (d?.deleted) d = (await send<{ dish: DishRow }>(page, 'post', `/api/dining/dishes/${d.id}/restore`, { clientKey: randomUUID(), rev: d.rev })).dish;
    if (!d) d = (await send<{ dish: DishRow }>(page, 'post', '/api/dining/dishes', { clientKey: randomUUID(), ...fields, prices: { standard: def.price }, active: true })).dish;
    else {
      d = (await send<{ dish: DishRow }>(page, 'put', `/api/dining/dishes/${d.id}`, { clientKey: randomUUID(), rev: d.rev, ...fields })).dish;
      if (!d.active) d = (await send<{ dish: DishRow }>(page, 'post', `/api/dining/dishes/${d.id}/active`, { clientKey: randomUUID(), active: true, rev: d.rev })).dish;
    }
    await send(page, 'put', `/api/kitchen/limits/${d.id}`, { remaining: null });
    return d.id;
  };
  return { stationId, drink: await ensure(DRINK), fruit: await ensure(FRUIT) };
}

/** 收拾：明细作废、来访撤销（出品单跟着退）；饮品下架、从档口拿下；档口停用 */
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
  await send(page, 'put', '/api/admin/dining/items', {
    items: [
      { id: ids.drink, stationId: null },
      { id: ids.fruit, stationId: null },
    ],
  });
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
  test('新地址能打开：两栏、右栏、一排键、页头回旧版、侧栏有入口；对不上的有提示；没选中按 F7 提示先选', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('bar-desk')).toBeVisible();
    await expect(page.getByTestId('bar-col-make')).toBeVisible();
    await expect(page.getByTestId('bar-col-ready')).toBeVisible();
    await expect(page.getByTestId('bar-side')).toBeVisible();
    await expect(page.getByTestId('bar-input')).toBeFocused();
    await expect(page.locator('input:visible')).toHaveCount(1);
    await expect(page.getByTestId('bar-keys')).toContainText('下一步');
    await expect(page.getByTestId('bar-keys')).toContainText('打杯贴');
    await expect(page.getByTestId('bar-key-F7')).not.toContainText('暂未开放');
    await expect(page.getByTestId('bar-old')).toHaveAttribute('href', '/crm/dining/pickup');
    await expect(page.locator('a[href="/crm/new/bar"]').first()).toBeAttached();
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
      // 连按两次回车只下一单（Codex 审查 849d2e8）：下单前先查一次点菜单、下单后查「还没上的」补标记，把这两下放慢，期间再按一次回车；
      // 提交中按两次 Esc 也清不了这一单（Codex 审查 8ad0089：原来清了菜篮、提示「没有下单」，回来照样挂了账）
      const slowGuest = (u: URL) => u.pathname === '/api/dining/guest' || u.pathname === '/api/dining/receipt';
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
      // 一杯一行：三杯拆成三行，加急补标上了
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
      await page.getByTestId(`bar-ticket-${no}`).click();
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
      await expect(page.getByTestId('bar-list-ready')).toContainText(no);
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
      // 撤完紧接着按空格「已取」：制作屏的单要先取回来再放开按键（主线 8.3.19；原来只发「重新取」不等，
      // 屏上还是旧的单时按空格会对已撤的那杯发请求，CI 里偶尔「没已取餐上」）。把取单放慢 1.5 秒，让这一下一定落在取回来以前
      // 不 unroute：放慢的请求还在等时 unroute 会让它的 continue 报「已经处理过」；用开关收住
      let slow = true;
      await page.route(
        (u: URL) => u.pathname === '/api/kitchen',
        async (r) => {
          if (slow && r.request().method() === 'GET') await new Promise((ok) => setTimeout(ok, 1_500));
          await r.continue();
        },
      );
      await pickOption(page, '经理在场授权');
      // 「已撤 …」第一次撤时已经有一条；这一次的认「经理撤的」
      await expect(page.getByTestId('bar-recent')).toContainText('经理撤的', { timeout: 15_000 });
      slow = false;
      await page.keyboard.press(' ');
      await expect
        .poll(async () =>
          (await cupsOf(page, g!.visitId))
            .filter((k) => k.name === DRINK.name)
            .map((k) => k.status)
            .sort(),
        )
        .toEqual(['cancelled', 'cancelled', 'served']);
      await expect(page.getByTestId('bar-recent')).toContainText(`${no} 已取餐`);
      // Tab 换果吧：果吧单不发取餐号
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('bar-title')).toContainText('制作屏 · 果吧');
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
      await expect(k.page.getByTestId(`bar-ticket-${noDone}`)).toBeVisible();
      await expect(k.page.getByTestId('bar-input')).toBeFocused();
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
      await expect(k.page.getByTestId('bar-list-make')).toContainText(noHeld);
      await expect(k.page.getByTestId('bar-title')).toContainText('制作屏');
      // 等叫的单按空格：不给「起做」，提示等点单的同事（先 Esc 清掉框里的牌号，空格才是推进）
      await k.page.getByTestId(`bar-ticket-${noHeld}`).click();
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
      await c.page.getByTestId(`bar-ticket-${noDone}`).click();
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
      await expect(page.getByTestId(`bar-ticket-${no}`)).toBeVisible();
      const input = page.getByTestId('bar-input');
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

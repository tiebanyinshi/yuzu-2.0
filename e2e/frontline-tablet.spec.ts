// 前端线第三波 · 平板点餐与上菜（新版，docs/FRONTLINE_TABLET.md）：8.3.20（D2）起是餐饮的「上菜」页签 /crm/dining/serve（/crm/new/tablet 跳过来），
// 旧版照旧在 /crm/dining/kitchen（厨房出品）与桌台。
//   ① 新地址能打开：左边「每桌还差几道」、右边一栏、底部整页唯一的输入框与一排键都在；页头「旧版厨房出品」回原地址；在餐饮的「上菜」页签下面画、页签行常在；侧栏「新版」一栏不再列；
//      敲对不上的有提示；F1 提示在这一页没有用；没有弹窗；
//   ② 主流程（会下单、划菜、退菜，只在门店电脑跑）：接待一位客人、点两份简餐一杯奶茶，厨房把简餐出餐 →
//      敲手牌找到这一行 → Enter 划菜，选简餐、上了 1 份 →「刚刚」写还差 1 份；F7 分次上的撤回暂未开放；再 Enter 空着回车上齐；
//      F7 撤回一次上齐的；F4 催菜、F5 加急整桌；F8 退奶茶（责任、原因，小额直接退）；简餐上齐以后 F8 退已上桌的（读点菜单对上明细，记一笔退菜）；
//   ③ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给客人和一张空牌绑专用的芯片号（E2EC91 开头），
//      平时滴卡 = 找这张手牌的菜在哪一桌；F2 平板开台问手牌时只敲数字补成全号、滴卡加进这一桌，同一桌再滴「本次已刷」；空牌、没绑的写原因；
//      人手 150 毫秒一个字敲 8 位回车照旧是敲的字。走完解绑；
//   ④ 三台目标设备与平板横屏、竖屏下不横向溢出（在门店电脑这一组里另开窗口，只读）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库；餐饮菜单有「演示简餐」「演示奶茶」）。
// 来访撤销、明细作废、芯片号解绑，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import type { DiningMenu, KitchenBoard, TablesBoard } from '../src/shared/dining';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.20 起是餐饮的「上菜」页签（docs/FRONTLINE_MERGE.md 第 4 节 D2）
const NEW_URL = '/crm/dining/serve';
const MEAL = '演示简餐';
const TEA = '演示奶茶';

const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 } },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 } },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 } },
  { name: '平板横屏', viewport: { width: 1024, height: 768 } },
  { name: '平板竖屏', viewport: { width: 820, height: 1180 } },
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

/** 发几张男宾牌（不结账，留在店里）；返回牌号与来访 */
async function checkin(page: Page, labels: string[]) {
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const free = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse();
  const codes = labels.map((_, i) => free[i]!.code);
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: labels.map((l, i) => ({ tagCode: codes[i], zone: 'male', guestLabel: l })) });
  const after = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  return codes.map((code) => ({ code, visitId: after.tags.find((t) => t.code === code)!.visit!.id }));
}

/** 收拾：这几位的明细作废、来访撤销 */
async function tearDown(page: Page, visits: number[]) {
  for (const id of visits) {
    const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${id}`);
    if (v.status !== 'open') continue;
    for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
    await send(page, 'post', `/api/frontdesk/visits/${id}/cancel`, { reason: 'E2E 收拾' });
  }
}

/** 人手敲字的间隔（毫秒）：deskCard 把 50 毫秒以内、至少 4 位的一串当读卡器（同 frontline-leisure.spec.ts） */
const HAND_DELAY = 90;
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: HAND_DELAY });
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
  const n = await opts.count();
  for (let i = 0; i < n; i++)
    if ((await opts.nth(i).innerText()).includes(text)) {
      await page.keyboard.press(String(i + 1));
      return;
    }
  throw new Error(`就地问一句里没有「${text}」`);
}

test.describe('前端线 · 平板点餐与上菜（新版）', () => {
  test('新地址能打开：三块都在、一排键、页头回旧版、侧栏有入口；对不上的有提示', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('tablet-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('tablet-main')).toContainText('每桌还差几道');
    await expect(page.getByTestId('tablet-side')).toBeVisible();
    await expect(page.getByTestId('tablet-recent')).toContainText('还没有操作');
    await expect(page.getByTestId('tablet-stuck')).toContainText('卡住了');
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('tablet-input')).toBeFocused();
    if (!isMobile) for (const k of ['划菜', '平板开台', '起菜', '催菜', '加急', '撤回划菜', '退菜', '点单密码']) await expect(page.getByTestId('tablet-keys')).toContainText(k);
    await expect(page.getByTestId('tablet-old')).toHaveAttribute('href', '/crm/dining/kitchen');
    // 搬进了餐饮页签：侧栏「新版」一栏不再列；餐饮的页签行在上面，「上菜」是当前页签；旧地址跳过来
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-tablet')).toHaveCount(0);
    await expect(page.getByTestId('dining-tab-serve')).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.type('zzz', { delay: HAND_DELAY });
    await expect(page.getByTestId('tablet-rows')).toContainText('没有对得上「zzz」的桌');
    await page.keyboard.press('Enter');
    await expect(page.getByText('没有对得上「zzz」的桌').first()).toBeVisible();
    await page.keyboard.press('F1');
    await expect(page.getByText('F1 在这一页没有用')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 旧版原地址还是旧页面
    await page.getByTestId('tablet-old').click();
    await expect(page).toHaveURL(/\/crm\/dining\/kitchen$/);
    await expect(page.getByTestId('kitchen')).toBeVisible();
    await expect(page.getByTestId('tablet-desk')).toHaveCount(0);
  });

  test('主流程：敲手牌找到这一行 → Enter 划菜（上了几份）→ F7 撤回 → F4 催菜、F5 加急 → F8 退菜', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、划菜、退菜，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const menu = await getJson<DiningMenu>(page, '/api/dining/menu');
    const meal = menu.dishes.find((x) => x.name === MEAL);
    const tea = menu.dishes.find((x) => x.name === TEA);
    test.skip(!meal || !tea || tea.remaining === 0, `演示菜单里没有「${MEAL}」「${TEA}」`);
    const visits: number[] = [];
    try {
      const [g] = await checkin(page, ['E2E 前端线平板']);
      visits.push(g!.visitId);
      await send(page, 'post', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId: g!.visitId,
        lines: [
          { itemId: meal!.id, quantity: 2 },
          { itemId: tea!.id, quantity: 1 },
        ],
        expectedTotal: meal!.price * 2 + tea!.price,
      });
      const items = (await getJson<KitchenBoard>(page, '/api/kitchen')).items.filter((k) => k.tagCode === g!.code && k.status !== 'cancelled');
      const mealItem = items.find((k) => k.name === MEAL)!;
      await send(page, 'post', `/api/kitchen/items/${mealItem.id}/done`, { from: 'queued' });

      await page.goto(NEW_URL);
      const row = page.getByTestId(`tablet-row-手牌 ${g!.code}`);
      await expect(row).toContainText('还差 2 道');
      await expect(row).toContainText(MEAL);
      // 敲手牌：选中这一行
      await typeEnter(page, g!.code);
      await expect(row).toHaveAttribute('data-selected', 'true');
      const ask = page.getByTestId('tablet-ask');
      const recent = page.getByTestId('tablet-recent');
      // Enter 划菜：选简餐，问上了几份，上 1 份
      await page.keyboard.press('Enter');
      await expect(ask).toContainText(`划菜 · 手牌 ${g!.code}`);
      await pickOption(page, MEAL);
      await expect(ask).toContainText('上了几份 ·');
      await typeEnter(page, '1');
      await expect(recent).toContainText(`${MEAL} 1 份（还差 1 份） 已上`);
      await expect(page.getByTestId('tablet-detail')).toContainText('已上 1/2');
      // 分次上的撤回暂未开放
      await page.keyboard.press('F7');
      await expect(page.getByText('分次上的撤回暂未开放').first()).toBeVisible();
      // 只剩一道一份没上：回车直接划掉，不再问
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`${MEAL} 1 份 已上`);
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      // F7 撤回一次上齐的：回到已出餐
      await page.keyboard.press('F7');
      await expect(ask).toContainText('撤回划菜');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('撤回了划菜');
      // F4 催菜、F5 加急（整桌：还在等厨房的奶茶）
      await page.keyboard.press('F4');
      await expect(recent).toContainText(`催菜：${TEA}`);
      await page.keyboard.press('F5');
      await expect(recent).toContainText(`加急：${TEA}`);
      await expect(page.getByTestId('tablet-detail')).toContainText('加急');
      // F8 退奶茶：选、责任岗位、原因 → 小额直接退
      await page.keyboard.press('F8');
      await expect(ask).toContainText('退菜 ·');
      await pickOption(page, TEA);
      await expect(ask).toContainText('是谁的原因？');
      await page.keyboard.press('1');
      await expect(ask).toContainText('退菜原因 ·');
      await typeEnter(page, 'E2E 客人不要了');
      await expect(recent).toContainText(`退了 ${TEA}`);
      // 简餐两份一起上齐，再按 F8：已上桌的也列出来，记一笔退菜（本人刚点的，直接退）
      await page.keyboard.press('Enter');
      await expect(ask).toContainText(`划菜 · 手牌 ${g!.code}`);
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('上了几份 ·');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`${MEAL} 2 份 已上`);
      await page.keyboard.press('F8');
      await expect(ask).toContainText('已上桌');
      await expect(ask).toContainText('记一笔退菜');
      await pickOption(page, MEAL);
      await expect(ask).toContainText('（已经上桌）');
      await page.keyboard.press('1');
      await expect(ask).toContainText('退菜原因 ·');
      await typeEnter(page, 'E2E 上错桌了');
      await expect(recent).toContainText(`退了 ${MEAL}`);
      await expect(recent).toContainText('已经上桌的记了一笔退菜');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page, visits);
    }
  });
});

test.describe('前端线 · 平板点餐与上菜（新版）· 刷卡', () => {
  test.setTimeout(120_000);
  // 这条用例专用的芯片号，走完解绑
  const CARD = { a: 'E2EC91001', b: 'E2EC91002', free: 'E2EC91003', unbound: 'E2EC91009' } as const;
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

  test('平时滴卡 = 找桌；平板开台问手牌时滴卡加进这一桌，重复「本次已刷」；空牌、没绑的写原因；手敲 8 位照旧', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会接待、下单、绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    const menu = await getJson<DiningMenu>(page, '/api/dining/menu');
    const meal = menu.dishes.find((x) => x.name === MEAL);
    test.skip(!meal, `演示菜单里没有「${MEAL}」`);
    const tables = (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.filter((t) => t.active);
    test.skip(!tables.length, '演示库没有桌台');
    const visits: number[] = [];
    try {
      const [a, b] = await checkin(page, ['E2E 前端线平板刷卡甲', 'E2E 前端线平板刷卡乙']);
      visits.push(a!.visitId, b!.visitId);
      await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId: a!.visitId, lines: [{ itemId: meal!.id, quantity: 1 }], expectedTotal: meal!.price });
      const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
      const pool = await poolOf(page);
      const free = board.tags.find((t) => t.kind === 'normal' && t.active && !t.locked && !t.visit && !pool.find((x) => x.code === t.code)?.cardUid)?.code;
      test.skip(!free, '库里此刻挑不出一张没绑卡的空牌');
      const idOf = (code: string) => pool.find((x) => x.code === code)!.id;
      await bindCard(page, idOf(a!.code), CARD.a);
      await bindCard(page, idOf(b!.code), CARD.b);
      await bindCard(page, idOf(free!), CARD.free);

      await page.goto(NEW_URL);
      const rowA = page.getByTestId(`tablet-row-手牌 ${a!.code}`);
      await expect(rowA).toBeVisible();
      const input = page.getByTestId('tablet-input');
      const ask = page.getByTestId('tablet-ask');
      // 平时：滴卡 = 敲了牌号，选中这张手牌的那一行；框里没有卡号
      await page.getByTestId('tablet-recent').click();
      await swipe(page, CARD.a);
      await expect(rowA).toHaveAttribute('data-selected', 'true');
      await expect(input).toHaveValue('');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);

      // F2 平板开台：选桌、刷手牌（快的、慢的），重复的不再读
      await page.keyboard.press('F2');
      await expect(ask).toContainText('在哪一桌开台');
      await typeEnter(page, tables[0]!.name);
      // 桌台那边已经开着的先问一句，选 1 接着刷
      if (tables[0]!.session) {
        await expect(ask).toContainText('已经开台了');
        await page.keyboard.press('1');
      }
      await expect(ask).toContainText('刷这一桌客人的手牌');
      // 只敲数字：补成全号
      await typeEnter(page, b!.code.replace(/^[A-Z]+/, ''));
      await expect(ask).toContainText(`已刷 ${b!.code}（1 张）`);
      await swipe(page, CARD.b);
      await expect(page.getByText(`${b!.code} 本次已刷`).first()).toBeVisible();
      await expect(input).toHaveValue('');
      await swipe(page, CARD.a, 80);
      await expect(ask).toContainText(`已刷 ${b!.code}、${a!.code}（2 张）`);
      await swipe(page, CARD.a);
      await expect(page.getByText(`${a!.code} 本次已刷`).first()).toBeVisible();
      // 空牌（没发出去）、没绑手牌的卡：不加进来，写原因
      await swipe(page, CARD.free);
      await expect(page.getByText('没有在店的客人').first()).toBeVisible();
      await swipe(page, CARD.unbound);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      await expect(ask).toContainText('（2 张）');
      // 刷完空着回车：人数默认 2 位；Esc 不开台
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('人数默认 2 位');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);

      // 手输照旧：每个字 150 毫秒敲 8 位数字再回车，走敲字的流程，不当刷卡
      await expect(page.getByText('这张卡没绑手牌')).toHaveCount(0, { timeout: 15_000 });
      await input.focus();
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await page.keyboard.press('Enter');
      await expect(page.getByText('没有对得上「12345678」的桌').first()).toBeVisible();
      await expect(page.getByText('这张卡没绑手牌')).toHaveCount(0);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await tearDown(page, visits);
    }
  });
});

test.describe('前端线 · 平板点餐与上菜（新版）· 目标设备', () => {
  test('六个尺寸下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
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
    await expect(page.getByTestId('tablet-desk')).toBeVisible();
    await expect(page.getByTestId('tablet-input')).toBeVisible();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

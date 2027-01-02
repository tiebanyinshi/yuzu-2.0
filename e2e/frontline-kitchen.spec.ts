// 前端线第三波 · 后厨出品（新版，docs/FRONTLINE_KITCHEN.md）：8.3.24 起换进餐饮的「厨房出品」页签 /crm/dining/kitchen（/crm/new/kitchen 跳过来），
// 旧版删了（店主 2026-12-03 QM9、QM10），/crm/dining/kitchen-old 跳回原地址。
//   ① 原地址能打开：左边档口屏、右边一栏、底部整页唯一的输入框与一排键都在；页头没有「旧版」、-old 与 /crm/new/kitchen 跳回原地址；
//      在餐饮页签行下面画、侧栏「新版」一栏不再列；
//      页签里没有只出水吧饮品的档口；敲对不上的有提示；F4 提示在这一页没有用；没有弹窗；
//   ② 主流程（会下单、开始做、做好，只在门店电脑跑）：自己的档口与菜，接待一位客人点一道 → 进这个档口 → Enter 开始做 → Enter 做好 →
//      F7 撤回最近一步（回到在做）→ F7 再撤（回到待做）→ Alt+2 传菜口里这张手牌一格（齐了 0 / 1）→ 要划菜时再做好、服务员划了菜，F7 不撤「已上」；
//   ③ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给客人的牌绑专用芯片号（E2ECA1 开头），传菜口滴卡 = 敲了这个牌号、
//      筛到那一格；同一张再滴「本次已刷」；档口里慢的读卡器也认；没绑的写原因；就地问一句开着时不读；人手 150 毫秒一个字敲 8 位照旧是敲的字。走完解绑；
//   ④ 三台目标设备与平板横屏下不横向溢出（在门店电脑这一组里另开窗口，只读）；
//   ⑤ 8.3.24 照旧版补的（docs/FRONTLINE_KITCHEN.md 第 7 节）：页签「全部档口」、只出饮品的档口「去吧台」、这台屏记着看水吧的提示去吧台（只读，每个尺寸）；
//      新单写「新单」、「全部档口」里有这道菜和它的档口、传菜口 F6 上菜（店主按键）、只有点单权限的收银员在商米 V3 360×800 上点按钮上菜（只在门店电脑跑；
//      收银员默认也有「厨房出品」，临时从岗位上拿掉，走完恢复）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
// 专用档口、菜留在库里（用完从档口拿下、下架、档口停用，下次再启用）；来访撤销、明细作废、芯片号解绑，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import type { KitchenBoard } from '../src/shared/dining';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { ensureDish, offDish } from './dish-fixture';
import { expectFits } from './fits';
import { loginToMain as login } from './portal';
import { useKitchenScreen } from './kitchen-screen';
import { holdStaleBoard } from './stale-board';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const NEW_URL = '/crm/dining/kitchen';
const STATION = 'E2E前端线后厨档';
const DISH = { name: 'E2E前端线后厨菜', category: 'E2E 前端线', price: 2600 };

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

interface DiningAdmin {
  stations: { id: number; name: string; active: boolean }[];
  items: { id: number; name: string }[];
}

/** 专用档口（启用）与菜（上架、挂到这个档口、不限量）；返回两样的编号 */
async function setUp(page: Page): Promise<{ stationId: number; dishId: number }> {
  let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  const st = admin.stations.find((s) => s.name === STATION);
  if (!st) await send(page, 'post', '/api/admin/dining/stations', { name: STATION, sortOrder: 95, active: true });
  else if (!st.active) await send(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: STATION, sortOrder: 95, active: true });
  admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  const stationId = admin.stations.find((s) => s.name === STATION)!.id;
  const dishId = await ensureDish(page.request, { ...DISH, stationId, slot: 'restaurant:餐饮' });
  await send(page, 'put', `/api/kitchen/limits/${dishId}`, { remaining: null });
  return { stationId, dishId };
}

/** 收拾：明细作废、来访撤销（出品单跟着退）；菜下架；档口停用 */
async function tearDown(page: Page, visits: number[], ids: { stationId: number; dishId: number } | null) {
  for (const id of visits) {
    const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${id}`);
    if (v.status !== 'open') continue;
    for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
    await send(page, 'post', `/api/frontdesk/visits/${id}/cancel`, { reason: 'E2E 收拾' });
  }
  if (!ids) return;
  await offDish(page.request, ids.dishId);
  await send(page, 'put', `/api/admin/dining/stations/${ids.stationId}`, { name: STATION, sortOrder: 95, active: false });
}

/**
 * 发一张女宾牌（不结账，留在店里），点一道专用的菜；返回牌号、来访、出品单、传菜口那一格。
 * 菜品 SKU 表第 2 批（SM17）：点单页只刷手牌不能点餐厅的菜（要开台），这里点成「送到客房」（还是这张手牌的单，
 * 房号用 K + 牌号）；传菜口在「房 K牌号」那一格，敲牌号、滴卡照样筛到这一格（按格里每道菜的手牌筛）
 */
async function guestWithDish(page: Page, dishId: number, label: string) {
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const free = board.tags.filter((t) => t.zone === 'female' && t.kind === 'normal' && t.active && !t.locked && !t.visit);
  const code = free[Math.floor(free.length / 3)]!.code;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: code, zone: 'female', guestLabel: label }] });
  const after = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const visitId = after.tags.find((t) => t.code === code)!.visit!.id;
  const room = `K${code}`;
  await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId, deliverRoom: room, lines: [{ itemId: dishId, quantity: 2 }], expectedTotal: DISH.price * 2 });
  const k = (await getJson<KitchenBoard>(page, '/api/kitchen')).items.find((x) => x.tagCode === code && x.name === DISH.name && x.status === 'queued')!;
  return { code, visitId, itemId: k.id, where: `房 ${room}` };
}

/** 人手敲字的间隔（毫秒）：deskCard 把 50 毫秒以内、至少 4 位的一串当读卡器（同 frontline-leisure.spec.ts） */
const HAND_DELAY = 90;
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
}

/**
 * 键盘式读卡器：快的（默认，8 毫秒一个字）用键盘直接打；慢的（例如 80 毫秒）用 CDP 带时间戳发键，
 * 页面里量到的间隔就是给的值（同 frontline-leisure.spec.ts）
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

/** 进到某个档口的屏（页签点一下） */
async function openStation(page: Page, name: string) {
  await page.getByTestId(`kitchen-screen-station`).click();
  await page.getByTestId(`kitchen-tab-${name}`).click();
  await expect(page.getByTestId('kitchen-title')).toContainText(`档口屏 · ${name}`);
}

test.describe('前端线 · 后厨出品（新版）', () => {
  test('原地址能打开：三块都在、一排键、页头没有旧版、-old 跳回原地址；水吧不在档口屏；对不上的有提示', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('kitchen-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('kitchen-main')).toBeVisible();
    await expect(page.getByTestId('kitchen-side')).toBeVisible();
    await expect(page.getByTestId('kitchen-recent')).toContainText('还没有操作');
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('kitchen-input')).toBeFocused();
    await expect(page.getByTestId('kitchen-old')).toHaveCount(0);
    // 换进了餐饮页签：页签行在、「厨房出品」亮着；侧栏「新版」一栏不再列
    await expect(page.getByTestId('dining-tab-kitchen')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-kitchen')).toHaveCount(0);
    // 演示数据里「演示水吧」只挂水吧的饮品：不在档口屏（需求方第 9 条 A）
    await expect(page.getByTestId('kitchen-tabs')).toContainText('总控');
    await expect(page.getByTestId('kitchen-tabs')).toContainText('设置');
    await expect(page.getByTestId('kitchen-tabs')).not.toContainText('演示水吧');

    await page.getByTestId('kitchen-tab-all').click();
    // 进化线 S2 第 9 条：暂未开放的入口（改传菜口、改标准时长……）先不显示，按键条里只有能用的
    await expect(page.getByTestId('kitchen-key-Enter')).toBeVisible();
    await expect(page.getByTestId('kitchen-keys')).not.toContainText('暂未开放');
    await expect(page.getByTestId('kitchen-key-F2')).toHaveCount(0);
    // 进化线 F3：说明文字（总控表的列、选中档口的详情、页头）也不提「暂未开放」
    await expect(page.getByTestId('kitchen-desk')).toBeVisible();
    await expect(page.getByTestId('kitchen-desk')).not.toContainText('暂未开放');
    await typeEnter(page, 'zzq');
    // 表里写、回车提示也写同一句（表里不再写「还没有后厨档口」）
    await expect(page.getByTestId('kitchen-list')).toContainText('没有对得上「zzq」的档口');
    await expect(page.getByTestId('kitchen-list')).not.toContainText('还没有后厨档口');
    await expect(page.locator('[aria-live="polite"]').getByText('没有对得上「zzq」的档口')).toBeVisible();
    await page.keyboard.press('F4');
    await expect(page.getByText('F4 在这一页没有用')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 8.3.24 起旧版删了（QM10）：-old（书签、站内通知里还有）与原来的新地址都跳回原地址，查询参数照带
    await page.goto(`${NEW_URL}-old?x=1`);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}\\?x=1$`));
    await expect(page.getByTestId('kitchen-desk')).toBeVisible();
    await page.goto('/crm/new/kitchen');
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('kitchen-desk')).toBeVisible();
  });

  test('主流程：进档口 → Enter 开始做 → Enter 做好 → F7 撤回两步 → 传菜口一张手牌一格 → 服务员划了菜 F7 不撤', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、开始做、做好，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    let ids: { stationId: number; dishId: number } | null = null;
    const visits: number[] = [];
    try {
      ids = await setUp(page);
      const g = await guestWithDish(page, ids.dishId, 'E2E 前端线后厨');
      visits.push(g.visitId);
      await page.goto(NEW_URL);
      await openStation(page, STATION);
      const row = page.getByTestId(`kitchen-row-i${g.itemId}`);
      await expect(row).toContainText(DISH.name);
      await expect(row).toContainText(g.where);
      await expect(row).toContainText('待做');
      // 进化线 F3：档口屏（选中这一道的详情、页头说明）不出现「暂未开放」
      await expect(page.getByTestId('kitchen-detail')).toBeVisible();
      await expect(page.getByTestId('kitchen-desk')).not.toContainText('暂未开放');
      const recent = page.getByTestId('kitchen-recent');
      // 敲手牌号筛，Enter 开始做
      await typeEnter(page, g.code);
      await expect(recent).toContainText(`开始做 ${DISH.name} ×2`);
      await expect(row).toContainText('在做');
      // 再 Enter 做好：离开档口屏
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`做好 ${DISH.name} ×2`);
      await expect(row).toHaveCount(0);
      expect((await getJson<KitchenBoard>(page, '/api/kitchen')).items.find((x) => x.id === g.itemId)!.status).toBe('done');
      // F7 撤这块屏最近一步：做好 → 在做；再 F7：开始做 → 待做
      await page.keyboard.press('F7');
      await expect(recent).toContainText(`撤回了「做好 ${DISH.name} ×2」`);
      await expect(row).toContainText('在做');
      await page.keyboard.press('F7');
      await expect(recent).toContainText(`撤回了「开始做 ${DISH.name} ×2」`);
      await expect(row).toContainText('待做');
      // 传菜口：这张手牌的单一格（送到客房的在「房」那一格）
      await page.keyboard.press('Alt+2');
      await expect(page.getByTestId('kitchen-title')).toContainText('传菜口');
      const cell = page.getByTestId(`kitchen-cell-${g.where}`);
      await expect(cell).toBeVisible();
      await expect(cell).toContainText('齐了 0 / 1');
      // 进化线 S2 第 9 条：送出、同区一趟送、撤回上一趟、换传菜口不显示；键盘按到照样提示「暂未开放」
      await expect(page.getByTestId('kitchen-keys')).not.toContainText('暂未开放');
      await expect(page.getByTestId('kitchen-desk')).not.toContainText('暂未开放');
      await expect(page.getByTestId('kitchen-key-F5')).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(page.getByText('送出暂未开放').first()).toBeVisible();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      // 要划菜（默认，需求方第 3 条 B）：做好以后服务员在上菜页划了菜，F7 不撤服务员的「已上」，写原因
      if ((await getJson<KitchenBoard>(page, '/api/kitchen')).rules.trackServed) {
        await page.keyboard.press('Alt+1');
        await expect(row).toContainText('待做');
        await row.click();
        await page.keyboard.press('Enter');
        await expect(row).toContainText('在做');
        await page.keyboard.press('Enter');
        await expect(row).toHaveCount(0);
        await send(page, 'post', `/api/kitchen/items/${g.itemId}/serve`, { from: 'done', servedQty: 0 });
        // 传菜口那一格没了 = 页面已经取到「已上」
        await page.keyboard.press('Alt+2');
        await expect(cell).toHaveCount(0, { timeout: 15_000 });
        await page.keyboard.press('Alt+1');
        await page.keyboard.press('F7');
        await expect(recent).toContainText('已经上桌了（服务员划了菜），没撤');
        expect((await getJson<KitchenBoard>(page, '/api/kitchen')).items.find((x) => x.id === g.itemId)!.status).toBe('served');
      }
    } finally {
      await tearDown(page, visits, ids);
    }
  });
});

test.describe('前端线 · 后厨出品（新版）· 刷卡', () => {
  test.setTimeout(120_000);
  // 这条用例专用的芯片号，走完解绑
  const CARD = { guest: 'E2ECA1001', unbound: 'E2ECA1009' } as const;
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

  test('滴卡 = 敲牌号：传菜口筛到那一格、卡号不留在框里；重复「本次已刷」；档口里慢的读卡器也认；没绑的、问句开着的、手敲 8 位', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、下单、绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    let ids: { stationId: number; dishId: number } | null = null;
    const visits: number[] = [];
    try {
      ids = await setUp(page);
      const g = await guestWithDish(page, ids.dishId, 'E2E 前端线后厨刷卡');
      visits.push(g.visitId);
      const pool = await poolOf(page);
      await bindCard(page, pool.find((x) => x.code === g.code)!.id, CARD.guest);
      await page.goto(NEW_URL);
      await page.getByTestId('kitchen-screen-pass').click();
      await expect(page.getByTestId(`kitchen-cell-${g.where}`)).toBeVisible();
      const input = page.getByTestId('kitchen-input');

      // 快的读卡器：等于敲了牌号，筛到这一格；框里是牌号，不是卡号
      await swipe(page, CARD.guest);
      await expect(input).toHaveValue(g.code);
      await expect(page.locator('[data-testid^="kitchen-cell-"]')).toHaveCount(1);
      await expect(page.getByTestId('kitchen-detail-name')).toContainText(g.code);
      // 同一张再滴：不再读
      await swipe(page, CARD.guest);
      await expect(page.getByText(`${g.code} 本次已刷`).first()).toBeVisible();
      // 没绑的卡：提示去手牌池绑
      await swipe(page, CARD.unbound);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();

      // 档口里，慢的读卡器（字间隔 80 毫秒）：筛出这张手牌的菜
      await page.keyboard.press('Escape');
      await openStation(page, STATION);
      await swipe(page, CARD.guest, 80);
      await expect(input).toHaveValue(g.code);
      await expect(page.getByTestId(`kitchen-row-i${g.itemId}`)).toBeVisible();
      // 就地问一句开着（F8 缺料退回）时滴一张以 1 开头的卡：不读、问句还开着
      await page.keyboard.press('F8');
      const ask = page.getByTestId('kitchen-ask');
      await expect(ask).toContainText(`缺料退回 · ${DISH.name}`);
      await swipe(page, '1357924680');
      await expect(page.getByText('刷卡没有读').first()).toBeVisible();
      await page.waitForTimeout(400);
      await expect(page.getByTestId('ask-panel')).toHaveCount(1);
      expect((await getJson<KitchenBoard>(page, '/api/kitchen')).dishes.find((d) => d.id === ids!.dishId)!.remaining).toBeNull();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      // 手输照旧：8 位数字按人手的速度（每个字 150 毫秒）敲，进框里，不当刷卡
      await page.keyboard.press('Escape');
      await input.focus();
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await tearDown(page, visits, ids);
    }
  });
});

const BAR_URL = '/crm/dining/bar';

test.describe('前端线 · 后厨出品（新版）· 照旧版补的（8.3.24）', () => {
  test('「全部档口」页签、只出饮品的档口写「去吧台」、这台屏记着看水吧的提示去吧台（只读）', async ({ page }) => {
    await login(page, 'linlan');
    const board = await getJson<KitchenBoard>(page, '/api/kitchen');
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET' && new URL(r.url()).pathname.startsWith('/api/')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
    });
    await page.goto(NEW_URL);
    await page.getByTestId('kitchen-screen-station').click();
    const tabs = page.getByTestId('kitchen-tabs');
    await expect(tabs).toContainText('总控');
    // 演示数据里「演示水吧」只挂水吧的饮品：不在页签里，页签下面写「去吧台」，点了去吧台页
    const water = board.stations.find((x) => x.name === '演示水吧' && x.active);
    if (water) {
      await expect(tabs).not.toContainText('演示水吧');
      const link = page.getByTestId(`kitchen-to-bar-${water.name}`);
      await expect(link).toContainText('去吧台');
      await expect(link).toHaveAttribute('href', BAR_URL);
    }
    await expect(page.getByTestId('kitchen-side-bar')).toHaveAttribute('href', BAR_URL);
    // 两个档口以上有「全部档口」：进去以后标题、输入框左边写「全部档口」
    if ((await tabs.getByRole('tab').count()) > 3) {
      await page.getByTestId('kitchen-tab-every').click();
      await expect(page.getByTestId('kitchen-title')).toHaveText('档口屏 · 全部档口');
      await expect(page.getByTestId('kitchen-input-label')).toHaveText('全部档口');
      await expect(page.getByTestId('kitchen-note')).toContainText('新单');
      // 这台屏记住：刷新还在「全部档口」；旧版的键不动
      await page.reload();
      await expect(page.getByTestId('kitchen-title')).toHaveText('档口屏 · 全部档口');
      expect(await page.evaluate(() => localStorage.getItem('yuzu.kitchen.station'))).toBeNull();
    }
    // 旧版那台屏记着看「演示水吧」：新版落到总控，提示去吧台
    if (water) {
      await page.evaluate((id) => localStorage.setItem('yuzu.kitchen.station', String(id)), water.id);
      await page.reload();
      await expect(page.getByTestId('kitchen-title')).toHaveText('档口 · 厨师长总控');
      await expect(page.getByTestId('kitchen-bar-pref')).toContainText('演示水吧');
      await expect(page.getByTestId('kitchen-bar-pref').getByRole('link', { name: '吧台页' })).toHaveAttribute('href', BAR_URL);
      await page.evaluate(() => localStorage.removeItem('yuzu.kitchen.station'));
    }
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);
    expect(writes).toEqual([]);
  });

  test('新单、「全部档口」、传菜口 F6 上菜；只有点单权限的在商米 V3 360×800 上点按钮上菜', async ({ page, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、出餐、上菜，只在门店电脑跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    test.skip(!(await getJson<KitchenBoard>(page, '/api/kitchen')).rules.trackServed, '后台开着「出餐即算上菜」：做好就算已上，没有上菜这一步');
    let ids: { stationId: number; dishId: number } | null = null;
    let second: number | null = null;
    const visits: number[] = [];
    try {
      ids = await setUp(page);
      // 「全部档口」要两个档口以上：另启用一个专用的空档口（走完停用）
      second = await stationOn(page, STATION_B, true);
      const a = await guestWithDish(page, ids.dishId, 'E2E 前端线后厨上菜甲');
      visits.push(a.visitId);
      const b = await guestWithDish(page, ids.dishId, 'E2E 前端线后厨上菜乙');
      visits.push(b.visitId);
      await page.goto(NEW_URL);
      // 新单：下单 1 分钟以内的写「新单」
      await openStation(page, STATION);
      await expect(page.getByTestId(`kitchen-row-i${a.itemId}`).getByTestId('kitchen-fresh')).toHaveText('新单');
      // 全部档口：这道菜在，写着在哪个档口
      await page.getByTestId('kitchen-tab-every').click();
      await expect(page.getByTestId(`kitchen-row-i${a.itemId}`)).toContainText(STATION);
      // 两道都做好（接口），传菜口亮
      for (const id of [a.itemId, b.itemId]) {
        await send(page, 'post', `/api/kitchen/items/${id}/start`, { from: 'queued' });
        await send(page, 'post', `/api/kitchen/items/${id}/done`, { from: 'cooking' });
      }
      // 店主：传菜口选甲那一格，F6 上菜（一道直接上，整道 2 份）
      await page.keyboard.press('Alt+2');
      const cellA = page.getByTestId(`kitchen-cell-${a.where}`);
      await expect(cellA).toContainText('齐了 1 / 1', { timeout: 15_000 });
      await cellA.click();
      await expect(page.getByTestId('kitchen-key-F6')).toContainText('上菜');
      await page.keyboard.press('F6');
      await expect(page.getByTestId('kitchen-recent')).toContainText(`上菜 ${DISH.name} ×2`);
      await expect(cellA).toHaveCount(0);
      expect((await getJson<KitchenBoard>(page, '/api/kitchen')).items.find((x) => x.id === a.itemId)!.status).toBe('served');

      // 只有点单权限的收银员，商米 V3（360×800、触屏）：点传菜口、点乙那一格，格子下面点「上菜」
      await withoutClerkKitchen(page, async () => {
        const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, locale: 'zh-CN' });
        try {
          const v3 = await ctx.newPage();
          const r = await v3.request.post('/api/auth/login', { data: { username: 'xiaozhou', password: PASSWORD } });
          expect(r.ok(), `xiaozhou 登录 → ${r.status()}`).toBe(true);
          const me = (await r.json()) as { permissions: string[] };
          test.skip(me.permissions.includes('dining.kitchen') || !me.permissions.includes('dining.order'), '演示账号 xiaozhou 拿掉「厨房出品」以后权限和预期的不一样（应该只有餐饮点单）');
          await v3.goto(NEW_URL);
          await expect(v3.getByTestId('kitchen-who')).toContainText('只能看');
          await v3.getByTestId('kitchen-screen-pass').tap();
          const cellB = v3.getByTestId(`kitchen-cell-${b.where}`);
          await cellB.tap();
          const act = v3.getByTestId('kitchen-act-cell-F6');
          await expect(act).toBeVisible();
          await act.scrollIntoViewIfNeeded();
          await expect(act).toBeInViewport();
          await act.tap();
          await expect(v3.getByTestId('kitchen-recent')).toContainText(`上菜 ${DISH.name} ×2`);
          await expect(cellB).toHaveCount(0);
          await expectFits(v3);
          await expect(v3.locator('[role="dialog"]')).toHaveCount(0);
        } finally {
          await ctx.close();
        }
      });
      expect((await getJson<KitchenBoard>(page, '/api/kitchen')).items.find((x) => x.id === b.itemId)!.status).toBe('served');
    } finally {
      await tearDown(page, visits, ids);
      if (second !== null) await stationOn(page, STATION_B, false);
    }
  });
});

const STATION_B = 'E2E前端线后厨乙档';
/** 专用的空档口：没有就建；启用 / 停用；返回编号 */
async function stationOn(page: Page, name: string, active: boolean): Promise<number> {
  let st = (await getJson<DiningAdmin>(page, '/api/admin/dining')).stations.find((x) => x.name === name);
  if (!st) {
    await send(page, 'post', '/api/admin/dining/stations', { name, sortOrder: 96, active });
    st = (await getJson<DiningAdmin>(page, '/api/admin/dining')).stations.find((x) => x.name === name)!;
  } else if (st.active !== active) await send(page, 'put', `/api/admin/dining/stations/${st.id}`, { name, sortOrder: 96, active });
  return st.id;
}

/** 收银员（clerk）默认也有「厨房出品」（src/shared/permissions.ts）：要「只有点单」的，临时从这个岗位拿掉，走完恢复（同 frontline-bar.spec.ts；改完重新登录才生效） */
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

// 内测复盘（2027-01-01）：选中的是哪一道（哪一格）就认哪一道。别处划走了谁也不选；自己推完换到下一道以后，别处加急不换人；
// 动作之前发出的那次刷新后到，不把菜盖回上一步
test.describe('前端线 · 后厨出品（新版）· 选中的不被换掉', () => {
  type Dish = Awaited<ReturnType<typeof guestWithDish>>;
  /** 几位客人各点一道专用的菜；用完收拾。posts 是页面自己发的开始做、做好、上菜、撤回（用例走接口的不算），写成「哪一步 编号」 */
  async function withDishes(page: Page, labels: string[], run: (list: Dish[], posts: string[]) => Promise<void>) {
    await login(page, 'linlan');
    let ids: { stationId: number; dishId: number } | null = null;
    const visits: number[] = [];
    try {
      ids = await setUp(page);
      const list: Dish[] = [];
      for (const l of labels) {
        const g = await guestWithDish(page, ids.dishId, l);
        visits.push(g.visitId);
        list.push(g);
      }
      const posts: string[] = [];
      page.on('request', (r) => {
        const step = /^\/api\/kitchen\/items\/(\d+)\/(\w+)$/.exec(new URL(r.url()).pathname);
        if (r.method() === 'POST' && step) posts.push(`${step[2]} ${step[1]}`);
      });
      await page.goto(NEW_URL);
      await expect(page.getByTestId('kitchen-input')).toBeFocused({ timeout: 30_000 });
      await run(list, posts);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, visits, ids);
    }
  }
  const statusOf = async (page: Page, id: number) => (await getJson<KitchenBoard>(page, '/api/kitchen')).items.find((k) => k.id === id)!.status;

  test('传菜口选中的那一格被上菜页先划走了：谁也不选，按 F6 说一句，不把第一格的菜记成已上；↓ 选好再按照常', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、上菜，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await withDishes(page, ['E2E 后厨划走甲', 'E2E 后厨划走乙'], async (list, posts) => {
      for (const g of list) await send(page, 'post', `/api/kitchen/items/${g.itemId}/done`, { from: 'queued' });
      await page.keyboard.press('Alt+2');
      const cell = (g: Dish) => page.getByTestId(`kitchen-cell-${g.where}`);
      for (const g of list) await expect(cell(g)).toContainText('齐了 1 / 1', { timeout: 30_000 });
      // 屏上排在后面的那一格选中，别处把它划掉
      const order = await page.locator('[data-testid^="kitchen-cell-房 K"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
      const [stay, away] = [...list].sort((a, b) => order.indexOf(`kitchen-cell-${a.where}`) - order.indexOf(`kitchen-cell-${b.where}`)) as [Dish, Dish];
      await cell(away).click();
      await page.getByTestId('kitchen-input').focus();
      await expect(cell(away)).toHaveAttribute('aria-pressed', 'true');
      await send(page, 'post', `/api/kitchen/items/${away.itemId}/serve`, { from: 'done', servedQty: 0 });
      await expect(cell(away)).toHaveCount(0, { timeout: 30_000 });
      await page.keyboard.press('F6');
      await page.waitForTimeout(800);
      expect(posts, '别的格子的菜不能动').toEqual([]);
      expect(await statusOf(page, stay.itemId)).toBe('done');
      await expect(page.getByText(`刚才选中的 ${away.where} 已经不在传菜口里了`).first()).toBeVisible();
      await page.keyboard.press('ArrowUp');
      while ((await cell(stay).getAttribute('aria-pressed')) !== 'true') await page.keyboard.press('ArrowDown');
      await page.keyboard.press('F6');
      await expect.poll(() => statusOf(page, stay.itemId)).toBe('served');
      expect(posts).toEqual([`serve ${stay.itemId}`]);
    });
  });

  test('档口屏自己做好一道换到下一道以后，别处给后面一道点了加急、排到最前面：选中的还是原来那一道；F7 撤回就回到刚做的那道', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、开始做，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await withDishes(page, ['E2E 后厨加急甲', 'E2E 后厨加急乙', 'E2E 后厨加急丙'], async (list, posts) => {
      const [a, b, c] = list as [Dish, Dish, Dish];
      await openStation(page, STATION);
      const row = (g: Dish) => page.getByTestId(`kitchen-row-i${g.itemId}`);
      const detail = page.getByTestId('kitchen-detail');
      await row(a).click();
      await page.getByTestId('kitchen-input').focus();
      await page.keyboard.press('F5');
      await expect(row(a)).toHaveCount(0);
      await expect(detail).toContainText(b.where);
      await send(page, 'post', '/api/dining/items/flags', { ids: [c.itemId], urgent: true });
      await expect(page.locator('[data-testid^="kitchen-row-i"]').first()).toHaveAttribute('data-testid', `kitchen-row-i${c.itemId}`, { timeout: 30_000 });
      await page.waitForTimeout(1_000);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('kitchen-recent')).toContainText(`开始做 ${DISH.name} ×2`);
      expect(posts, '开始做的是选中的那一道，不是刚排到前面的').toEqual([`done ${a.itemId}`, `start ${b.itemId}`]);
      expect(await statusOf(page, c.itemId)).toBe('queued');
      // 做好、再撤回：屏停在自动换上来的那一道时，撤回就回到刚做的这一道
      await page.waitForTimeout(1_000);
      await page.keyboard.press('Enter');
      await expect(row(b)).toHaveCount(0);
      await expect(detail).toContainText(c.where);
      await page.keyboard.press('F7');
      await expect(row(b)).toContainText('在做');
      await expect(detail).toContainText(b.where);
    });
  });

  test('开始做之前发出的那次刷新后到：屏上不退回「待做」，接着按回车照样做好', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会下单、开始做，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await withDishes(page, ['E2E 后厨旧刷新'], async ([a], posts) => {
      await openStation(page, STATION);
      const row = page.getByTestId(`kitchen-row-i${a!.itemId}`);
      await row.click();
      await page.getByTestId('kitchen-input').focus();
      const late = await holdStaleBoard(page, '/api/kitchen');
      await late.held;
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('kitchen-recent')).toContainText(`开始做 ${DISH.name} ×2`);
      await expect(row).toContainText('在做');
      await late.release();
      await page.waitForTimeout(300);
      expect(await row.innerText(), '旧的那一份不能盖回来').toContain('在做');
      await page.waitForTimeout(700);
      await page.keyboard.press('Enter');
      await expect.poll(() => statusOf(page, a!.itemId)).toBe('done');
      expect(posts).toEqual([`start ${a!.itemId}`, `done ${a!.itemId}`]);
    });
  });
});

test.describe('前端线 · 后厨出品（新版）· 三台目标设备', () => {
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
    await expect(page.getByTestId('kitchen-desk')).toBeVisible();
    await expect(page.getByTestId('kitchen-input')).toBeVisible();
    await expectFits(page);
    await page.getByTestId('kitchen-screen-pass').click();
    await expect(page.getByTestId('kitchen-title')).toContainText('传菜口');
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

// 前端线第三波 · 餐厅入口（新版，docs/FRONTLINE_MEALGATE.md）：8.3.20 起换进餐饮的「餐厅入口」页签 /crm/dining/entry（/crm/new/mealgate 跳过来），
// 8.3.23 起旧版删了（店主 2026-12-03 QM9），/crm/dining/entry-old 跳回原地址。
//   ① 新地址能打开：左边餐段与今天登记的列表、右边一栏、底部整页唯一的输入框与一排键（照 demo）都在；页头没有「旧版」按钮、-old 跳回原地址；在餐饮页签行下面画、侧栏「新版」一栏不再列；
//      空桌、排队、F9 写「暂未开放」；别的 F 键提示没有用；敲一样都对不上的有提示；全程没有弹窗；
//   ② 主流程（会登记、作废，只在门店电脑跑）：两位走查客人连着敲牌号加进这一组 → Enter 一次登记整组 →「刚刚」写 2 位登记了、列表有这两行 →
//      再敲一位已登记的写「已经登记过了」→ 选中一行 F8 写原因作废（店主有更正权限，直接作废）→ 选中作废的一行写原因、谁、几点；
//      连按两下 Enter 只登记一遍（G-8）；刷完马上按 Enter 等还在查的那一位一起登记（G-9）；
//   ③ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给两位客人、一张空牌绑专用的芯片号（E2EC71 开头），
//      快、慢读卡器滴卡都加进这一组、框里不留卡号；同一组再滴「本次已刷」；空牌、没绑的写原因；问作废原因时滴卡不读；人手 150 毫秒敲 8 位照旧是敲的字；
//   ④ 五个尺寸（docs/DEVICES.md 三台目标设备 + 1024×768）下不横向溢出（另开窗口，只读）。
// 依赖演示数据（店主 linlan，演示密码取 src/server/seed.ts 的 DEMO_PASSWORD；仅独立演示库）。接下来 15 分钟不都在同一个供餐段的，临时把排在最前、有餐费的那一段挪成从现在开始的 1 小时，
// 结束时恢复原样（挪法另有一条不开页面的用例核对，#493）；走查客人的明细作废、来访撤销，芯片号解绑，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import { minuteOfDay } from '../src/shared/business-date';
import type { DiningAdmin } from '../src/shared/dining';
import { DEFAULT_MEAL_PERIODS, mealPeriodAt, type MealEntryRow, type MealPeriod } from '../src/shared/dining-meals';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import type { PingReply } from '../src/shared/resilience';
import { DEMO_PASSWORD } from '../src/server/seed';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = process.env.YUZU_DEMO_PASSWORD ?? DEMO_PASSWORD;
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.20 起换进原页签（docs/FRONTLINE_MERGE.md 第 4 节，餐饮第 1 步）
const NEW_URL = '/crm/dining/entry';
const TZ = 'Asia/Shanghai';

const SIZES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 1024, height: 768 },
  { width: 360, height: 800 },
] as const;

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

/** 门店系统此刻是门店时区一天里的第几分钟：服务端按自己的钟和 APP_TIMEZONE 判餐段，这里照 /api/ping 取同一个钟、同一个时区、同一个算法（skill yuzu-time） */
async function storeMinuteNow(page: Page) {
  const ping = await getJson<PingReply>(page, '/api/ping');
  return minuteOfDay(new Date(ping.time), ping.timezone);
}
/** 一条用例从刷牌预览到按 Enter 登记都要在同一个餐段：中途换了段，服务端按设计回 MEAL_CHANGED（#493） */
const STEADY_MINUTES = 15;
/** 一天里第 m 分钟服务端按哪一段收（同 mealPeriodAt：不供餐的不算，落在几段里取排在前面的）；过了午夜的接着算 */
const periodKeyAt = (periods: readonly MealPeriod[], m: number) => mealPeriodAt(periods, ((m % 1440) + 1440) % 1440)?.key ?? null;

/**
 * 接下来 STEADY_MINUTES 分钟一直是同一个供餐的段就不动（返回 null）；否则把排在最前、有餐费的那一段挪成从现在开始、到 1 小时以后。
 * 只看此刻在不在段里不够：段快到头时刷牌按这一段取价、按 Enter 时已经到了下一段（#493，合并列车北京 11:00 整红过）。
 * 只挪夜宵也不够：夜宵排在最后，挪到两段之间（比如 10:50），下一段一开始服务端就按排在前面的那段收。挪排在最前的，这一小时里没有段抢得走。
 */
function servingPlan(periods: readonly MealPeriod[], m: number): MealPeriod[] | null {
  const now = periodKeyAt(periods, m);
  if (now && Array.from({ length: STEADY_MINUTES }, (_, i) => periodKeyAt(periods, m + i + 1)).every((k) => k === now)) return null;
  const first = periods.find((p) => p.price > 0);
  if (!first) throw new Error('四个餐段的餐费都是 0，挪不出供餐的时间');
  return periods.map((p) => (p === first ? { ...p, start: m, end: (m + 60) % 1440 } : p));
}

/** 接下来不能一直在同一个供餐段里就临时挪一段（见 servingPlan）；返回原来的餐段（用完放回），不用挪的返回 null */
async function ensureServing(page: Page): Promise<MealPeriod[] | null> {
  const admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  test.skip(!admin.rules.enabled, '餐饮功能没开');
  const original = admin.rules.mealPeriods;
  const plan = servingPlan(original, await storeMinuteNow(page));
  if (!plan) return null;
  await send(page, 'put', '/api/admin/dining/rules', { mealPeriods: plan });
  return original;
}

/** 发几张男宾牌（不结账，留在店里）；返回牌号与来访 */
async function checkin(page: Page, labels: string[]) {
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const pool = await getJson<{ code: string; cardUid: string | null }[]>(page, '/api/frontdesk/tags');
  const free = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit && !pool.find((x) => x.code === t.code)?.cardUid).reverse();
  const codes = free.slice(0, labels.length).map((t) => t.code);
  for (let i = 0; i < labels.length; i++) await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: codes[i], zone: 'male', guestLabel: labels[i] }] });
  const after = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  return { codes, visits: codes.map((c) => after.tags.find((t) => t.code === c)!.visit!.id), spare: free[labels.length]?.code ?? null };
}

/** 收拾：走查客人的明细作废、来访撤销；餐段放回 */
async function tearDown(page: Page, visits: number[], periods: MealPeriod[] | null) {
  for (const id of visits) {
    const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${id}`);
    for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
    if (v.status === 'open') await send(page, 'post', `/api/frontdesk/visits/${id}/cancel`, { reason: 'E2E 收拾' });
  }
  if (periods) await send(page, 'put', '/api/admin/dining/rules', { mealPeriods: periods });
}

const entriesOf = async (page: Page, visits: number[]) => (await getJson<{ entries: MealEntryRow[] }>(page, '/api/dining/meal-entries')).entries.filter((e) => visits.includes(e.visitId));

/** 人手敲字（90 毫秒一个字：不到 8 位，不会被认成读卡器） */
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: 90 });
  await page.keyboard.press('Enter');
}

/** 键盘式读卡器：快的用键盘直接打（8 毫秒）；慢的用 CDP 带时间戳发键（同 frontline-leisure.spec.ts） */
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

test.use({ timezoneId: TZ });

test.describe('前端线 · 餐厅入口（新版）', () => {
  test('新地址能打开：三块都在、一排键、页头没有旧版按钮、-old 跳回原地址；空桌、排队、F9 暂未开放；对不上的有提示', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('mealgate-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('mealgate-main')).toBeVisible();
    await expect(page.getByTestId('mealgate-side')).toBeVisible();
    await expect(page.getByTestId('mealgate-recent')).toContainText('还没有操作');
    await expect(page.getByTestId('mealgate-group')).toContainText('0 位');
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('mealgate-input')).toBeFocused();
    if (!isMobile) for (const k of ['登记进餐', 'F8 作废登记', 'F9 叫下一组', '去掉最后一位', '选一行']) await expect(page.getByTestId('mealgate-keys')).toContainText(k);
    await expect(page.getByTestId('mealgate-free-tables')).toContainText('暂未开放');
    await expect(page.getByTestId('mealgate-queue')).toContainText('暂未开放');
    // 合并时照旧版补的：今天共几条（作废的也算）、读卡器连没连上（共用的 ReaderStatusLine；CI 没有设备服务，店主看得到设备）
    await expect(page.getByTestId('mealgate-period')).not.toContainText('正在取');
    await expect(page.getByTestId('mealgate-today-total')).toContainText('今天共');
    await expect(page.getByTestId('reader-status')).toHaveText(/读卡器已连接|读卡器没连上|读卡器状态看不到/);
    if ((await page.getByTestId('reader-status').textContent())?.includes('没连上')) await expect(page.getByTestId('reader-line')).toContainText('请手输牌号');
    await expect(page.getByTestId('mealgate-old')).toHaveCount(0);
    // 换进了餐饮页签：页签行在、「餐厅入口」亮着；侧栏「新版」一栏不再列
    await expect(page.getByTestId('dining-tab-entry')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-mealgate')).toHaveCount(0);

    await typeEnter(page, 'zz?');
    await expect(page.getByText('没有找到「zz?」')).toBeVisible();
    await page.keyboard.press('F2');
    await expect(page.getByText('F2 在这一页没有用')).toBeVisible();
    await page.keyboard.press('F9');
    await expect(page.getByText('叫下一组（排队叫号）暂未开放')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 8.3.23 起旧版删了（店主 2026-12-03 QM9）：页头没有「旧版」按钮，-old（书签、站内通知里还有）跳回原地址
    await page.goto(`${NEW_URL}-old`);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('mealgate-desk')).toBeVisible();
  });

  test('主流程：两位连着敲牌号 → Enter 登记整组 → 已登记的再敲写原因 → F8 写原因作废', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、作废，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    let periods: MealPeriod[] | null = null;
    let visits: number[] = [];
    try {
      periods = await ensureServing(page);
      const g = await checkin(page, ['E2E前端线餐厅1', 'E2E前端线餐厅2']);
      visits = g.visits;
      const [a, b] = g.codes as [string, string];
      await page.goto(NEW_URL);
      await expect(page.getByTestId('mealgate-period')).not.toContainText('正在取');
      await expect(page.getByTestId('mealgate-closed')).toHaveCount(0);
      const group = page.getByTestId('mealgate-group');
      await typeEnter(page, a);
      await expect(group).toContainText(a);
      await typeEnter(page, b);
      await expect(group).toContainText(b);
      await expect(page.getByTestId('mealgate-input-label')).toHaveText('这一组 2 位');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('mealgate-recent')).toContainText('2 位登记了');
      await expect(group).toContainText('0 位');
      const rows = await entriesOf(page, visits);
      expect(rows.filter((e) => !e.voided)).toHaveLength(2);
      await expect(page.getByTestId(`mealgate-row-${rows[0]!.id}`)).toContainText('刚刚');
      // 一位一行写怎么收：含餐的写折 0（2026-12-10 含餐自助：晚餐再写还剩几顿，早午夜宵不限顿数不写；演示票种、餐段不固定，只核开头）
      for (const r of rows) await expect(page.getByTestId('mealgate-recent-lines')).toContainText(r.kind === 'included' ? `${r.tagCode} 含餐折 0` : `${r.tagCode} 照价 ¥`);
      // 今天共几条、作废几条：照接口数（别的用例今天也可能登记、作废过，每次现取再比）
      const totalMatches = async () => {
        const { entries } = await getJson<{ entries: MealEntryRow[] }>(page, '/api/dining/meal-entries');
        const v = entries.filter((e) => e.voided).length;
        const t = (await page.getByTestId('mealgate-today-total').textContent()) ?? '';
        return t.includes(`今天共 ${entries.length} 条`) && (v ? t.includes(`（作废 ${v}）`) : !t.includes('作废'));
      };
      await expect.poll(totalMatches).toBe(true);

      // 已登记的再敲：写已经登记过了，不加进这一组
      await typeEnter(page, a);
      await expect(page.getByText(`手牌 ${a} 今天的`).first()).toBeVisible();
      await expect(group).toContainText('0 位');

      // F8 作废：写原因（1 个字被拦），店主有更正权限直接作废
      const rowA = rows.find((e) => e.tagCode === a)!;
      await page.getByTestId(`mealgate-row-${rowA.id}`).click();
      await page.keyboard.press('F8');
      await expect(page.getByTestId('ask-panel')).toContainText(`作废登记 · 手牌 ${a}`);
      // 原因只敲了 1 个字：留在这一问、写清至少几个字，接着敲就行，不把整句关掉从头来（试营业前排查，2026-12-31）
      await typeEnter(page, 'x');
      await expect(page.getByTestId('ask-hint')).toContainText('作废原因至少写 2 个字');
      await expect(page.getByTestId('ask-panel')).toContainText(`作废登记 · 手牌 ${a}`);
      await typeEnter(page, ' E2E 刷错了');
      await expect(page.getByTestId('mealgate-recent')).toContainText('登记作废了');
      await expect.poll(async () => (await entriesOf(page, visits)).find((e) => e.id === rowA.id)?.voided).toBe(true);
      // 作废的照样算在「今天共 n 条」里，另写作废了几条（这一条作废了，至少 1 条）
      await expect.poll(totalMatches).toBe(true);
      // 选中作废的一行：写作废原因、谁、几点（照 demo）；「这一餐」不再写挂在手牌上
      await page.getByTestId(`mealgate-row-${rowA.id}`).click();
      await expect(page.getByTestId('mealgate-detail-void')).toContainText('E2E 刷错了 · ');
      await expect(page.getByTestId('mealgate-detail')).toContainText('已作废');
      await expect(page.getByTestId('mealgate-detail')).not.toContainText('挂在手牌上');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page, visits, periods);
    }
  });

  // 8.3.23：顶部横幅里「登记进餐」的「去处理」以前去发卡台（接不住），改去餐厅入口
  test('登记响应丢失：别的页顶部横幅「去处理」回到餐厅入口，按原编号查回只登记一次', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    let periods: MealPeriod[] | null = null;
    let visits: number[] = [];
    try {
      periods = await ensureServing(page);
      const g = await checkin(page, ['E2E前端线餐厅横幅']);
      visits = g.visits;
      const [a] = g.codes as [string];
      // 登记真的到了服务器并入账，浏览器收不到响应；查回也先连不上
      let dropped = false;
      await page.route('**/api/dining/meal-entries', async (route) => {
        if (dropped || route.request().method() !== 'POST') return route.fallback();
        dropped = true;
        await route.fetch();
        await route.abort('connectionreset');
      });
      await page.route('**/api/dining/meal-entry-ops/*', (route) => route.abort('connectionreset'));
      await page.goto(NEW_URL);
      await expect(page.getByTestId('mealgate-period')).not.toContainText('正在取');
      await typeEnter(page, a);
      await expect(page.getByTestId('mealgate-group')).toContainText(a);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('mealgate-pending')).toBeVisible();

      // 到发卡台：横幅还在，点「去处理」回到餐厅入口（不是留在发卡台）
      await page.goto('/crm/frontdesk');
      const banner = page.getByTestId('frontdesk-pending-banner');
      await expect(banner).toContainText('登记进餐');
      await banner.getByRole('button', { name: '去处理' }).first().click();
      await expect(page).toHaveURL(/\/crm\/dining\/entry(\?|$)/);
      await expect(page.getByTestId('mealgate-pending')).toBeVisible();

      // 查回连上了：已生效，待确认消失，只登记了一次
      await page.unroute('**/api/dining/meal-entry-ops/*');
      await page.getByTestId('pending-check').click();
      await expect(page.getByTestId('mealgate-pending')).toHaveCount(0);
      await expect(page.getByTestId('frontdesk-pending-banner')).toHaveCount(0);
      expect((await entriesOf(page, visits)).filter((e) => !e.voided)).toHaveLength(1);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, visits, periods);
    }
  });

  test('连按两下 Enter 只登记一遍；刷完马上按 Enter 等还在查的那一位一起登记', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、作废，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    let periods: MealPeriod[] | null = null;
    let visits: number[] = [];
    try {
      periods = await ensureServing(page);
      const g = await checkin(page, ['E2E前端线餐厅连按1', 'E2E前端线餐厅连按2', 'E2E前端线餐厅连按3']);
      visits = g.visits;
      const [a, b, c] = g.codes as [string, string, string];
      await page.goto(NEW_URL);
      await expect(page.getByTestId('mealgate-period')).not.toContainText('正在取');
      const group = page.getByTestId('mealgate-group');
      const recent = page.getByTestId('mealgate-recent');

      // G-9 刷完最后一张、预览还没回来就按 Enter：等它查完一起登记
      await typeEnter(page, a);
      await expect(group).toContainText(a);
      await page.route('**/api/dining/meal-entries/preview**', async (route) => {
        await new Promise((r) => setTimeout(r, 800));
        await route.continue();
      });
      await typeEnter(page, b);
      await page.waitForTimeout(150);
      await page.keyboard.press('Enter');
      await expect(page.getByText(`还在查 ${b}，查完一起登记`).first()).toBeVisible();
      await expect(recent).toContainText('2 位登记了');
      await expect(group).toContainText('0 位');
      await page.unroute('**/api/dining/meal-entries/preview**');
      expect(
        (await entriesOf(page, visits))
          .filter((e) => !e.voided)
          .map((e) => e.tagCode)
          .sort(),
      ).toEqual([a, b].sort());

      // G-8 连按两下 Enter：每位只发一次，「刚刚」照实写登上了
      await typeEnter(page, c);
      await expect(group).toContainText(c);
      let posts = 0;
      await page.route('**/api/dining/meal-entries', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        posts++;
        await new Promise((r) => setTimeout(r, 900));
        await route.continue();
      });
      await page.keyboard.press('Enter');
      await page.waitForTimeout(250);
      await page.keyboard.press('Enter');
      await expect(page.getByText('正在登记这一组，稍等').first()).toBeVisible();
      await expect(recent).toContainText('1 位登记了');
      await expect(recent).not.toContainText('没有人登记上');
      await page.unroute('**/api/dining/meal-entries');
      expect(posts).toBe(1);
      const rows = (await entriesOf(page, visits)).filter((e) => !e.voided);
      expect(rows).toHaveLength(3);
      await expect(page.getByTestId(`mealgate-row-${rows.find((e) => e.tagCode === c)!.id}`)).toContainText('刚刚');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, visits, periods);
    }
  });

  // 内测复盘，2027-01-01：逐位登记用的是按 Enter 那一刻的名单，登到一半按 Esc 只改了页面：说「去掉手牌 X」，X 照样登上、照价的餐费挂到他手牌上
  test('正在逐位登记这一组时按 Esc：不去掉最后一位、写正在登记；三位都登上', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、作废，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    let periods: MealPeriod[] | null = null;
    let visits: number[] = [];
    let release = () => {};
    try {
      periods = await ensureServing(page);
      const g = await checkin(page, ['E2E前端线餐厅Esc1', 'E2E前端线餐厅Esc2', 'E2E前端线餐厅Esc3']);
      visits = g.visits;
      await page.goto(NEW_URL);
      await expect(page.getByTestId('mealgate-period')).not.toContainText('正在取');
      const group = page.getByTestId('mealgate-group');
      for (const code of g.codes) {
        await typeEnter(page, code);
        await expect(group).toContainText(code);
      }
      const held = new Promise<void>((r) => (release = r));
      const posts: string[] = [];
      await page.route('**/api/dining/meal-entries', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        posts.push((route.request().postDataJSON() as { tagCode: string }).tagCode);
        await held;
        await route.continue();
      });
      await page.keyboard.press('Enter');
      await expect.poll(() => posts.length).toBe(1);
      await page.keyboard.press('Escape');
      await expect(page.getByText(/正在登记这一组，登完再改|去掉手牌/).first()).toBeVisible();
      await expect(group).toContainText(g.codes[2]!);
      await expect(page.getByText(`去掉手牌 ${g.codes[2]}`)).toHaveCount(0);
      release();
      await expect(page.getByTestId('mealgate-recent')).toContainText('3 位登记了');
      await expect(group).toContainText('0 位');
      expect(posts).toEqual(g.codes);
    } finally {
      release();
      // 中途失败的也等它把剩下的登完再收拾，不然一边登记一边撤销
      await page
        .getByTestId('mealgate-recent')
        .getByText(/登记了|登上/)
        .first()
        .waitFor({ timeout: 15_000 })
        .catch(() => undefined);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, visits, periods);
    }
  });
});

test.describe('前端线 · 餐厅入口（新版）· 刷卡', () => {
  test.setTimeout(120_000);
  const CARD = { a: 'E2EC71001', b: 'E2EC71002', free: 'E2EC71003', unbound: 'E2EC71009' } as const;
  type PoolTag = { id: number; code: string; cardUid: string | null };
  const poolOf = (page: Page) => getJson<PoolTag[]>(page, '/api/frontdesk/tags');
  const bindCard = async (page: Page, id: number, cardUid: string | null) => {
    const res = await page.request.put(`/api/frontdesk/tags/${id}/card`, { data: { cardUid } });
    expect(res.ok(), `绑卡 ${id} ${cardUid} → ${res.status()} ${await res.text()}`).toBe(true);
  };
  const unbindAll = async (page: Page) => {
    for (const t of (await poolOf(page)).filter((x) => x.cardUid && (Object.values(CARD) as string[]).includes(x.cardUid))) await bindCard(page, t.id, null);
  };

  test('连着滴卡加进这一组、框里不留卡号；重复「本次已刷」；空牌、没绑的写原因；问原因时不读；手敲 8 位照旧', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    let periods: MealPeriod[] | null = null;
    let visits: number[] = [];
    try {
      periods = await ensureServing(page);
      const g = await checkin(page, ['E2E前端线餐厅刷卡1', 'E2E前端线餐厅刷卡2']);
      visits = g.visits;
      const [a, b] = g.codes as [string, string];
      test.skip(!g.spare, '库里此刻挑不出一张没绑卡的空牌');
      const pool = await poolOf(page);
      const idOf = (code: string) => pool.find((x) => x.code === code)!.id;
      await bindCard(page, idOf(a), CARD.a);
      await bindCard(page, idOf(b), CARD.b);
      await bindCard(page, idOf(g.spare!), CARD.free);
      await page.goto(NEW_URL);
      await expect(page.getByTestId('mealgate-period')).not.toContainText('正在取');
      const input = page.getByTestId('mealgate-input');
      const group = page.getByTestId('mealgate-group');

      // 光标不在框里，快的读卡器：加进这一组；框里没有卡号，也没跑「没有找到」
      await page.locator('h1').click();
      await swipe(page, CARD.a);
      await expect(group).toContainText(a);
      await expect(input).toHaveValue('');
      await expect(page.getByText(/没有找到「E2EC/)).toHaveCount(0);
      await expect(page.getByTestId('reader-message')).toHaveText(new RegExp(`读到手牌 ${a}$`));
      await expect(page.getByTestId('reader-message')).toHaveAttribute('data-tone', 'ok');
      // 同一组再滴：不再读
      await swipe(page, CARD.a);
      await expect(page.getByText(`${a} 本次已刷`).first()).toBeVisible();
      // 读卡器那一行写最近一次读到的（同旧版牌号框）
      await expect(page.getByTestId('reader-message')).toContainText('本次已刷');
      await expect(page.getByTestId('reader-message')).toHaveAttribute('data-tone', 'warn');
      // 慢的读卡器（80 毫秒一个字）：照样加进来
      await swipe(page, CARD.b, 80);
      await expect(group).toContainText(b);
      await expect(input).toHaveValue('');
      // 空牌、没绑的：写原因，不加进来
      await swipe(page, CARD.free);
      await expect(page.getByText(`手牌 ${g.spare} 现在没有在店的客人`).first()).toBeVisible();
      // 读卡器那一行不写成绿的：滴卡时先查牌的状态，空牌直接写原因（没加进这一组）
      await expect(page.getByTestId('reader-message')).toContainText(`手牌 ${g.spare} 现在没有在店的客人`);
      await expect(page.getByTestId('reader-message')).not.toHaveAttribute('data-tone', 'ok');
      await swipe(page, CARD.unbound);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      await expect(page.getByTestId('reader-message')).toContainText('这张卡没绑手牌');
      await expect(page.getByTestId('mealgate-input-label')).toHaveText('这一组 2 位');
      // 读卡器的回车不登记整组：Enter 才登记
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('mealgate-recent')).toContainText('2 位登记了');

      // 问作废原因时滴卡：不读，原因框里没有卡号
      const rows = await entriesOf(page, visits);
      await page.getByTestId(`mealgate-row-${rows[0]!.id}`).click();
      await page.keyboard.press('F8');
      await expect(page.getByTestId('ask-panel')).toBeVisible();
      await swipe(page, CARD.b);
      await expect(page.getByText(/刷卡没有读/).first()).toBeVisible();
      await expect(input).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);

      // 手输照旧：8 位数字按人手的速度（每个字 150 毫秒）敲，走敲字的流程
      await input.focus();
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await page.keyboard.press('Enter');
      await expect(page.getByText('没有找到「12345678」')).toBeVisible();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await tearDown(page, visits, periods);
    }
  });
});

test.describe('前端线 · 餐厅入口（新版）· 挪餐段（#493）', () => {
  // 不开页面：核对 ensureServing 的挪法，挪完（或不用挪）接下来这段时间服务端一直按同一段收
  test('段快到头、两段之间、跨午夜、早餐不供餐：接下来一直是同一餐；段中间不动', async () => {
    test.skip(test.info().project.name !== '门店电脑', '不开页面，只在门店电脑这一组跑一次');
    const hm = (h: number, min: number) => h * 60 + min;
    const noBreakfast = DEFAULT_MEAL_PERIODS.map((p) => (p.key === 'breakfast' ? { ...p, price: 0 } : p));
    const earlySupper = DEFAULT_MEAL_PERIODS.map((p) => (p.key === 'supper' ? { ...p, end: hm(23, 40) } : p));
    const cases: { label: string; periods: readonly MealPeriod[]; m: number; moves: boolean }[] = [
      { label: '午餐还剩 1 分钟', periods: DEFAULT_MEAL_PERIODS, m: hm(14, 29), moves: true },
      { label: '早餐结束到午餐开始之间（离午餐 10 分钟）', periods: DEFAULT_MEAL_PERIODS, m: hm(10, 50), moves: true },
      { label: '晚餐结束到夜宵开始之间', periods: DEFAULT_MEAL_PERIODS, m: hm(21, 30), moves: true },
      { label: '夜宵还剩 5 分钟（过了午夜）', periods: DEFAULT_MEAL_PERIODS, m: hm(1, 55), moves: true },
      { label: '夜宵 23:40 就结束、23:35 挪出跨午夜的一小时', periods: earlySupper, m: hm(23, 35), moves: true },
      { label: '早餐不供餐、清早 7 点', periods: noBreakfast, m: hm(7, 0), moves: true },
      { label: '午餐正中间', periods: DEFAULT_MEAL_PERIODS, m: hm(12, 0), moves: false },
      { label: '夜宵跨午夜、离结束还早', periods: DEFAULT_MEAL_PERIODS, m: hm(23, 50), moves: false },
    ];
    for (const c of cases) {
      const plan = servingPlan(c.periods, c.m);
      expect(plan !== null, `${c.label}：要不要挪`).toBe(c.moves);
      const used = plan ?? c.periods;
      const span = plan ? 60 : STEADY_MINUTES + 1;
      const keys = Array.from({ length: span }, (_, i) => periodKeyAt(used, c.m + i));
      expect(keys[0], `${c.label}：此刻要在供餐`).not.toBeNull();
      expect(
        keys.flatMap((k, i) => (k === keys[0] ? [] : [`第 ${i} 分钟是 ${k ?? '不供餐'}`])),
        `${c.label}：接下来 ${span} 分钟一直是 ${keys[0]}`,
      ).toEqual([]);
    }
  });
});

test.describe('前端线 · 餐厅入口（新版）· 尺寸', () => {
  test('五个尺寸下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量五个尺寸，只在门店电脑这一组跑一次');
    for (const s of SIZES) await checkSize(browser, s);
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN', timezoneId: TZ });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('mealgate-desk')).toBeVisible();
    await expect(page.getByTestId('mealgate-input')).toBeVisible();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

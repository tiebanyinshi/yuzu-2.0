// 前端线第三波 · 沽清（新版，docs/FRONTLINE_SOLDOUT.md）：8.3.20 起换进餐饮的「沽清」页签 /crm/dining/limits（/crm/new/soldout 跳过来），
// 8.3.23 起旧版删了（店主 2026-12-03 QM9），/crm/dining/limits-old 跳回原地址。
//   ① 新地址能打开：三块（按「出品口 · 小类」分组的菜品卡片、右边一栏、底部整页唯一的输入框与一排键）都在，键位照 demo（没有演示用的 F8）；页头没有「旧版」按钮、-old 跳回原地址；在餐饮页签行下面画、侧栏「新版」一栏不再列；
//      别的 F 键提示这一页的键位；敲一样都对不上的有提示；全程没有弹窗（只读）；
//   ② 主流程（会改今天的沽清，只在门店电脑跑）：自己建一道专用菜挂到专用档口 → 专用菜在「水吧 · 手作饮料」那张卡片里、
//      卡片标题写几道，筛「水吧」只剩水吧的卡片，↑ ↓ 跟着看到的先后走（店主 2026-12-02 合并新旧版时定，列表改回分组卡片）→ 敲「首字母 + 份数」回车一步改 → 只敲 0 回车沽清 → Del 改回不限量 →
//      敲着首字母按 Del 也改回不限量 → 服务器出错时写「改没改上不确定」和现在几份 → F9 先就地问一句（Esc 不恢复），再按一次 F9 全店恢复；
//      结束时今天所有菜的份数原样改回去；
//   ③ 只有点单权限的康美部：能打开、能看（表里有菜：自己把专用菜挂上档口，不靠库里现成的菜——CI 的演示库没有挂档口的菜），
//      改的时候提示要「厨房出品」权限（需求方 2026-12-01 第 2 条，只在门店电脑跑）；
//   ④ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出、「全部恢复」点得到（在门店电脑这一组里另开窗口，只读）。
// 依赖演示数据（店主 linlan，演示密码取 src/server/seed.ts 的 DEMO_PASSWORD；仅独立演示库）。餐饮功能关着的临时打开，结束时恢复原样。
// 专用菜、档口、康美部账号（E2E 前端线开头）留在库里下次沿用；结束时菜从档口拿下并下架、档口停用，可重复执行。
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { slotKey, slotLabel, type DiningAdmin, type KitchenBoard } from '../src/shared/dining';
import { DEMO_PASSWORD } from '../src/server/seed';
import { ensureDish as fixtureDish, offDish } from './dish-fixture';
import { expectFits } from './fits';
import { passPortal } from './portal';
import { holdStaleBoard } from './stale-board';

const PASSWORD = process.env.YUZU_DEMO_PASSWORD ?? DEMO_PASSWORD;
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.20 起换进原页签（docs/FRONTLINE_MERGE.md 第 4 节，餐饮第 1 步）
const NEW_URL = '/crm/dining/limits';
/** 专用菜：拼音首字母 e2eqdxgqnmc，敲「gqnmc」只对得上它 */
const DISH = { name: 'E2E前端线沽清柠檬茶', word: 'gqnmc', category: 'E2E 前端线', price: 2200, station: 'E2E 前端线沽清档口', slot: 'water:手作饮料' } as const;
const KANGMEI = 'e2eflsoldkm';

const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 } },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 } },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 } },
  { name: '商米 V3', viewport: { width: 360, height: 800 } },
] as const;

async function login(page: Page, username: string, password = PASSWORD) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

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

const kitchen = (api: APIRequestContext) => send<KitchenBoard>(api, 'get', '/api/kitchen');

/** 专用档口（没有就建、停用的重新启用）上的专用菜（菜品管理里没有就建、下架的重新上架），归在水吧 · 手作饮料 */
async function ensureDish(api: APIRequestContext): Promise<number> {
  let admin = await send<DiningAdmin>(api, 'get', '/api/admin/dining');
  const st = admin.stations.find((s) => s.name === DISH.station);
  if (!st) admin = await send<DiningAdmin>(api, 'post', '/api/admin/dining/stations', { name: DISH.station });
  else if (!st.active) admin = await send<DiningAdmin>(api, 'put', `/api/admin/dining/stations/${st.id}`, { name: DISH.station, sortOrder: st.sortOrder, active: true });
  return fixtureDish(api, { name: DISH.name, category: DISH.category, price: DISH.price, slot: DISH.slot, stationId: admin.stations.find((s) => s.name === DISH.station)!.id });
}

async function dropDish(api: APIRequestContext, id: number | null) {
  // 收尾不盖住用例本身的失败：下架不成功的不再报
  if (id !== null) await offDish(api, id).catch(() => undefined);
  const admin = await api.get('/api/admin/dining');
  const st = admin.ok() ? ((await admin.json()) as DiningAdmin).stations.find((s) => s.name === DISH.station) : undefined;
  if (st?.active) await api.put(`/api/admin/dining/stations/${st.id}`, { data: { name: st.name, sortOrder: st.sortOrder, active: false } });
}

/** 页面上的分组卡片标题（DOM 里的先后），和每道菜那一行的编号（看到的先后） */
const groupLabels = (page: Page) => page.locator('[data-testid^="soldout-group-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.slice('soldout-group-'.length)));
const rowIds = (page: Page) => page.locator('li[data-testid^="dish-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
const pressed = (page: Page, rowId: string) => page.getByTestId(rowId).locator('button[aria-pressed]').first();

async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

// 新版沽清要餐饮功能开着：关着的临时打开（只改这一个开关），这个文件跑完恢复原样
let diningWasOff = false;
test.beforeAll(async () => {
  const api = await ownerApi();
  diningWasOff = !(await send<DiningAdmin>(api, 'get', '/api/admin/dining')).rules.enabled;
  if (diningWasOff) await send(api, 'put', '/api/admin/dining/rules', { enabled: true });
  await api.dispose();
});
test.afterAll(async () => {
  if (!diningWasOff) return;
  const api = await ownerApi();
  await api.put('/api/admin/dining/rules', { data: { enabled: false } });
  await api.dispose();
});

test.describe('前端线 · 沽清（新版）', () => {
  test('新地址能打开：三块都在、键位照 demo、页头没有旧版按钮、-old 跳回原地址；别的 F 键提示键位、对不上的有提示；没有弹窗', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('soldout-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('soldout-main')).toBeVisible();
    await expect(page.getByTestId('soldout-side')).toBeAttached();
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('soldout-input')).toBeFocused();
    await expect(page.getByTestId('soldout-stats')).toContainText(/营业日 \d\d-\d\d · 已沽清 \d+ 道 · 限量 \d+ 道/);
    // 页头「门店 · 当班的人」，同别的新版页
    await expect(page.getByTestId('soldout-who')).toContainText(' · 林岚');
    // 窄屏也显示这排键（商米 V3 没有键盘，全部恢复只有这里能点）
    const keys = page.getByTestId('soldout-fkeys');
    await expect(keys).toBeVisible();
    for (const k of ['Enter 改剩几份', 'Del 改回不限量', 'F9 全部恢复', 'Esc 清空 / 返回']) await expect(keys).toContainText(k);
    await expect(keys).not.toContainText('F8');
    await expect(page.getByTestId('soldout-old')).toHaveCount(0);
    // 换进了餐饮页签：页签行在、「沽清」亮着；侧栏「新版」一栏不再列
    await expect(page.getByTestId('dining-tab-limits')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-soldout')).toHaveCount(0);
    await page.keyboard.press('F4');
    await expect(page.getByText('这个键在沽清页没有用')).toBeVisible();
    await typeEnter(page, 'zzqqx');
    await expect(page.getByText('没有首字母或菜名对得上「zzqqx」的菜').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('soldout-input')).toHaveValue('');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 8.3.23 起旧版删了（店主 2026-12-03 QM9）：页头没有「旧版」按钮，-old（书签、站内通知里还有）跳回原地址
    await page.goto(`${NEW_URL}-old`);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('soldout-desk')).toBeVisible();
  });

  test('主流程：首字母 + 份数一步改 → 只敲 0 沽清 → Del 不限量 → F9 两步全店恢复', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改今天的沽清，只在门店电脑跑一次');
    const owner = await ownerApi();
    const before = (await kitchen(owner)).dishes.map((d) => [d.id, d.remaining] as const);
    let id: number | null = null;
    try {
      id = await ensureDish(owner);
      await send(owner, 'put', `/api/kitchen/limits/${id}`, { remaining: null });
      const rem = async () => (await kitchen(owner)).dishes.find((d) => d.id === id)?.remaining;
      await login(page, 'linlan');
      await page.goto(NEW_URL);
      await page.evaluate(() => localStorage.removeItem('yuzu.frontline.soldout.outlet'));
      await page.reload();
      await expect(page.getByTestId(`dish-${id}`)).toBeVisible();

      // 列表按「出品口 · 小类」分组的卡片（店主 2026-12-02）：专用菜在自己那一类的卡片里，卡片标题写这一类几道
      const board = await kitchen(owner);
      const mine = board.dishes.find((d) => d.id === id)!;
      const label = slotLabel(mine);
      expect(label).toBe('水吧 · 手作饮料');
      await expect(page.getByTestId(`soldout-group-${label}`).getByTestId(`dish-${id}`)).toBeVisible();
      await expect(page.getByTestId(`soldout-count-${label}`)).toHaveText(`${board.dishes.filter((d) => slotKey(d) === slotKey(mine)).length} 道`);
      // 卡片按出品口排：餐厅的在水吧前面、水吧的在果吧前面
      const order = (l: string) => ['餐厅', '水吧', '果吧'].findIndex((o) => l.startsWith(o));
      const labels = await groupLabels(page);
      const ranks = labels.map(order);
      expect(ranks).toEqual(labels.map(order).sort((a, b) => a - b));
      // 没敲字时默认选中第一张卡片的第一道；↓ 选到看到的下一行（跨卡片也照看到的先后），↑ 回来
      const rows = await rowIds(page);
      await expect(pressed(page, rows[0]!)).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('ArrowDown');
      await expect(pressed(page, rows[1 % rows.length]!)).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('ArrowUp');
      await expect(pressed(page, rows[0]!)).toHaveAttribute('aria-pressed', 'true');
      // 筛「水吧」：只剩水吧的卡片；回「全部」
      await page.getByTestId('soldout-outlet-water').click();
      await expect.poll(async () => (await groupLabels(page)).every((l) => l.startsWith('水吧'))).toBe(true);
      await expect(page.getByTestId(`soldout-group-${label}`)).toBeVisible();
      await page.getByTestId('soldout-outlet-all').click();
      await expect.poll(async () => (await groupLabels(page)).length).toBe(labels.length);
      // 敲首字母：对上的那道是第一张卡片的第一行，高亮的就是它
      await page.getByTestId('soldout-input').focus();
      await page.keyboard.type(DISH.word);
      await expect.poll(async () => (await rowIds(page))[0]).toBe(`dish-${id}`);
      expect((await groupLabels(page))[0]).toBe(label);
      await expect(pressed(page, `dish-${id}`)).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('soldout-input')).toHaveValue('');

      // 首字母 + 份数：先提示回车要改成什么，回车一步改；「刚刚」写从几份到几份
      await page.keyboard.type(`${DISH.word}3`);
      await expect(page.getByTestId('soldout-preview')).toHaveText(`回车：${DISH.name} 不限量 → 剩 3 份`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText('剩 3 份');
      await expect(page.getByTestId('soldout-recent')).toContainText(`${DISH.name}：不限量 → 剩 3 份`);
      await expect(page.getByTestId('soldout-detail-name')).toHaveText(DISH.name);
      await expect(page.getByTestId('soldout-input')).toHaveValue('');
      expect(await rem()).toBe(3);
      // 8.3.46（沽1）：选中这道写最后一次谁改、几点改的
      await expect(page.getByTestId('soldout-detail-last')).toContainText('改成剩 3 份');

      // 选中后只敲 0 回车：已沽清；Del：改回不限量
      await typeEnter(page, '0');
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText('已沽清');
      expect(await rem()).toBe(0);
      await page.keyboard.press('Delete');
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText('不限量');
      await expect(page.getByTestId('soldout-recent')).toContainText('已沽清 → 不限量');
      expect(await rem()).toBeNull();

      // 照 demo：敲着首字母（光标在末尾）按 Del，也是把对上的那道改回不限量，输入框清空
      await typeEnter(page, '5');
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText('剩 5 份');
      await page.keyboard.type(DISH.word);
      await page.keyboard.press('Delete');
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText('不限量');
      await expect(page.getByTestId('soldout-input')).toHaveValue('');
      expect(await rem()).toBeNull();

      // 请求到了服务器、回应丢了（服务器出错）：不当作没改上，重新取一次，写清现在几份、改没改上不确定
      await page.route('**/api/kitchen/limits/**', async (route) => {
        await (await route.fetch()).body();
        await route.fulfill({ status: 500, body: '' });
      });
      await typeEnter(page, `${DISH.word}4`);
      await expect(page.getByTestId('soldout-recent')).toContainText(`${DISH.name}：改没改上不确定`);
      await expect(page.getByTestId('soldout-recent')).toContainText('现在是「剩 4 份」（跟要改的一样）');
      await expect(page.getByTestId('soldout-recent')).not.toContainText('还没改上');
      await page.unroute('**/api/kitchen/limits/**');
      expect(await rem()).toBe(4);

      // F9：先就地问一句写清全店几道，Esc 不恢复；再按 F9、再按一次 F9 才恢复
      await typeEnter(page, '2');
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText('剩 2 份');
      const n = (await kitchen(owner)).dishes.filter((d) => d.remaining !== null).length;
      await page.keyboard.press('F9');
      await expect(page.getByTestId('ask-panel')).toContainText('全部恢复（全店）');
      await expect(page.getByTestId('ask-panel')).toContainText(`全店 ${n} 道`);
      await page.keyboard.press('Escape');
      await expect(page.getByText('没有恢复').first()).toBeVisible();
      expect(await rem()).toBe(2);
      await page.keyboard.press('F9');
      await expect(page.getByTestId('ask-panel')).toBeVisible();
      await page.keyboard.press('F9');
      await expect(page.getByTestId('soldout-recent')).toContainText(`全店恢复了 ${n} 道`);
      expect((await kitchen(owner)).dishes.every((d) => d.remaining === null)).toBe(true);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      // 今天的份数原样改回去（F9 把全店的都清了）；专用菜从档口拿下、下架，档口停用
      for (const [dishId, r] of before) await owner.put(`/api/kitchen/limits/${dishId}`, { data: { remaining: r } });
      await dropDish(owner, id);
      await owner.dispose();
    }
  });

  test('只有点单权限的康美部：能打开、能看，改的时候提示要「厨房出品」权限', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '要建账号，只在门店电脑跑一次');
    const owner = await ownerApi();
    const found = (await send<{ id: number; username: string }[]>(owner, 'get', `/api/staff?q=${KANGMEI}`)).find((s) => s.username === KANGMEI);
    const temp = found
      ? (await send<{ temporaryPassword: string }>(owner, 'post', `/api/staff/${found.id}/reset-password`)).temporaryPassword
      : (await send<{ temporaryPassword: string }>(owner, 'post', '/api/staff', { username: KANGMEI, displayName: 'E2E 前端线康美', position: 'kangmei.staff' })).temporaryPassword;
    // 表里要有菜：CI 的演示库（seed-demo 等，不灌场景块）没有挂档口的菜，主流程结束时又把专用菜拿下了，所以这里自己挂上
    let id: number | null = null;
    const ctx = await browser.newContext({ baseURL: BASE, locale: 'zh-CN' });
    const page = await ctx.newPage();
    try {
      id = await ensureDish(owner);
      const before = (await kitchen(owner)).dishes.map((d) => [d.id, d.remaining]);
      expect((await page.request.post('/api/auth/login', { data: { username: KANGMEI, password: temp } })).ok()).toBe(true);
      expect((await page.request.post('/api/auth/change-password', { data: { currentPassword: temp, newPassword: `${temp}9` } })).ok()).toBe(true);
      await page.goto(NEW_URL);
      await passPortal(page);
      if (!page.url().includes(NEW_URL)) await page.goto(NEW_URL);
      await expect(page.getByTestId('soldout-desk')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('soldout-readonly')).toContainText('改沽清要「厨房出品」权限');
      await expect(page.getByTestId(`dish-${id}`)).toBeVisible();
      await expect(page.getByTestId(`dish-${id}`)).toContainText(DISH.name);
      // 只敲份数：右边不出「回车：某菜 → 改成」，直接写要权限
      await page.keyboard.type('5');
      await expect(page.getByTestId('soldout-preview')).toHaveText('改沽清要「厨房出品」权限');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Delete');
      await expect(page.getByText('改沽清要「厨房出品」权限').nth(1)).toBeVisible();
      await page.keyboard.press('F9');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      const after = (await send<KitchenBoard>(page.request, 'get', '/api/kitchen')).dishes.map((d) => [d.id, d.remaining]);
      expect(after).toEqual(before);
      // -old 跳回原地址（8.3.23 起旧版删了，QM9）：只有点单的照样回到新版
      await page.goto('/crm/dining/limits-old');
      await expect(page).toHaveURL(/\/crm\/dining\/limits$/);
      await expect(page.getByTestId('soldout-desk')).toBeVisible();
    } finally {
      await ctx.close();
      await dropDish(owner, id);
      await owner.dispose();
    }
  });
});

// 内测复盘（2027-01-01）：数份数的这会儿客人又点了，输的数照改；改之前发出的那次刷新后到，不把刚改的份数盖回去
test.describe('前端线 · 沽清（新版）· 看板在变', () => {
  /** 专用菜先定成几份，打开这一页找到它；puts 是页面自己发的改份数（用例走接口的不算） */
  async function withDish(page: Page, remaining: number, run: (id: number, owner: APIRequestContext, puts: (number | null)[]) => Promise<void>) {
    const owner = await ownerApi();
    let id: number | null = null;
    try {
      id = await ensureDish(owner);
      await send(owner, 'put', `/api/kitchen/limits/${id}`, { remaining });
      const puts: (number | null)[] = [];
      page.on('request', (r) => {
        if (r.method() === 'PUT' && r.url().endsWith(`/api/kitchen/limits/${id}`)) puts.push((r.postDataJSON() as { remaining: number | null }).remaining);
      });
      await login(page, 'linlan');
      await page.goto(NEW_URL);
      // 表出来以后再敲：页面没起来时敲的字会丢，库里有别的菜时选中的就是别的
      await expect(page.getByTestId(`dish-${id}`)).toBeVisible({ timeout: 30_000 });
      await typeEnter(page, DISH.word);
      await expect(pressed(page, `dish-${id}`)).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText(`剩 ${remaining} 份`);
      await run(id, owner, puts);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      if (id !== null) await owner.put(`/api/kitchen/limits/${id}`, { data: { remaining: null } });
      await dropDish(owner, id);
      await owner.dispose();
    }
  }
  const rem = async (api: APIRequestContext, id: number) => (await kitchen(api)).dishes.find((d) => d.id === id)?.remaining;

  test('「改份数」问着的时候客人又点了、剩的少了：输的数和打开时一样也照改，不说「已经是」', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改今天的沽清，只在门店电脑跑一次');
    test.setTimeout(120_000);
    await withDish(page, 3, async (id, owner, puts) => {
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('ask-panel')).toContainText(`改份数 · ${DISH.name}`);
      // 客人点了两份（这里直接改成剩 1 份），表自己刷新出来
      await send(owner, 'put', `/api/kitchen/limits/${id}`, { remaining: 1 });
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText('剩 1 份', { timeout: 30_000 });
      await typeEnter(page, '3');
      await expect(page.getByTestId('soldout-recent')).toContainText(`${DISH.name}：剩 1 份 → 剩 3 份`);
      expect(puts).toEqual([3]);
      expect(await rem(owner, id)).toBe(3);
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText('剩 3 份');
      // 沽清了的再敲 0：照旧说已经是，不重复改
      await typeEnter(page, '0');
      await expect(page.getByTestId(`dish-today-${id}`)).toHaveText('已沽清');
      await typeEnter(page, '0');
      await expect(page.getByText(`${DISH.name}已经是「已沽清」`).first()).toBeVisible();
      expect(puts).toEqual([3, 0]);
    });
  });

  test('客人刚点掉、屏上还没刷新出来：输的数和屏上一样也照改', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改今天的沽清，只在门店电脑跑一次');
    test.setTimeout(120_000);
    await withDish(page, 3, async (id, owner, puts) => {
      // 表每 10 秒刷新一次：压住接下来的刷新，屏上停在 3 份
      await page.route(
        (u) => u.pathname === '/api/kitchen',
        () => undefined,
      );
      await send(owner, 'put', `/api/kitchen/limits/${id}`, { remaining: 1 });
      await typeEnter(page, '3');
      await expect(page.getByTestId('soldout-recent')).toContainText(`${DISH.name}：剩 3 份 → 剩 3 份`);
      expect(puts).toEqual([3]);
      expect(await rem(owner, id)).toBe(3);
    });
  });

  test('改份数之前发出的那次刷新后到：表里不退回改之前的份数', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改今天的沽清，只在门店电脑跑一次');
    test.setTimeout(120_000);
    await withDish(page, 5, async (id, owner) => {
      const late = await holdStaleBoard(page, '/api/kitchen');
      await late.held;
      await typeEnter(page, '2');
      const today = page.getByTestId(`dish-today-${id}`);
      await expect(today).toHaveText('剩 2 份');
      await expect(page.getByTestId('soldout-recent')).toContainText(`${DISH.name}：剩 5 份 → 剩 2 份`);
      await late.release();
      await page.waitForTimeout(300);
      expect(await today.innerText(), '旧的那一份不能盖回来').toBe('剩 2 份');
      expect(await rem(owner, id)).toBe(2);
    });
  });
});

test.describe('前端线 · 沽清（新版）· 三台目标设备', () => {
  test('四个尺寸下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量四个尺寸，只在门店电脑这一组跑一次');
    for (const d of DEVICES) await checkSize(browser, d.viewport);
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('soldout-desk')).toBeVisible();
    await expect(page.getByTestId('soldout-input')).toBeVisible();
    // 每个尺寸都能点到「全部恢复」（360 宽这排键横着滚）
    await page.getByTestId('soldout-key-F9').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('soldout-key-F9')).toBeInViewport();
    await expectFits(page);
    await expectSelectedNotUnderTitle(page);
  } finally {
    await ctx.close();
  }
}

/** 列表自己滚的尺寸：滚到底再 ↓，选中的那行滚回上面时露在卡片标题（粘在顶上）下面，不被盖住 */
async function expectSelectedNotUnderTitle(page: Page) {
  const table = page.getByTestId('soldout-table');
  const scrolls = await table.evaluate((el) => el.scrollHeight > el.clientHeight + 80);
  if (!scrolls) return;
  await table.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.keyboard.press('ArrowDown');
  await expect
    .poll(() =>
      table.evaluate((el) => {
        const li = el.querySelector('button[aria-pressed="true"]')?.closest('li');
        const title = li?.closest('[data-testid^="soldout-group-"]')?.firstElementChild;
        if (!li || !title) return 'none';
        const gap = li.getBoundingClientRect().top - Math.max(title.getBoundingClientRect().bottom, el.getBoundingClientRect().top);
        return gap >= -1 ? 'clear' : `covered ${Math.round(-gap)}px`;
      }),
    )
    .toBe('clear');
}

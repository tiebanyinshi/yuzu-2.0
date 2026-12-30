// 防并发第二期 BK12、BK13（docs/PENDING_DECISIONS.md「防并发」）：正在操作标签的页面。
//   ① 两处登录真的对着同一张手牌（只在门店电脑跑）：前台在「收银台1」开始收款，店主那边打开同一张马上看得到是谁、在哪台；
//      店主加单先问一句，光标在「先不加」上，Esc 不加，点「还是要加」才加；前台退出收款，标签就没了；
//      标签接口整个坏掉，照样打得开手牌、开始收款，也不弹报错；
//   ② 收银台左栏、下单页、桌台的标签（合成报到，不进库），四个尺寸放得下；③ 后台开关。
// 依赖演示数据（店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。自己建的项目、手牌结束时下架、撤销，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import type { DeskPresence } from '../src/shared/desk-presence';
import type { FrontdeskRules } from '../src/shared/frontdesk';
import { expectFits } from './fits';
import { loginAndCheckRedirect as login } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const ITEM = { name: '抢着加单 E2E', category: 'E2E 抢单', price: 5200 } as const;
const INITIALS = 'qzjd';
const API = '**/api/frontdesk/presence';

const DEVICES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 360, height: 800 },
];

async function send<T>(api: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await api[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 店主在另一台机器（另一份登录） */
async function ownerDesk(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await login(page, 'linlan');
  return page;
}

async function openTag(page: Page, tag: string) {
  await page.goto('/crm/cashier');
  await expect(page.getByTestId('desk-stats')).toBeVisible();
  await page.keyboard.type(tag, { delay: 120 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(tag);
}

test.describe('正在操作标签（防并发 BK12、BK13）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、加项目，只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('收银台：别处打开就看得到谁在收，加单先问一句；收完就没了；标签坏了照样收', async ({ page, browser }) => {
    const owner = await ownerDesk(browser);
    let visitId = 0;
    let itemId = 0;
    try {
      type Items = { items: { id: number; name: string }[] };
      const old = (await send<Items>(owner.request, 'get', '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name);
      const saved = old ? await send<Items>(owner.request, 'put', `/api/items/${old.id}`, { ...ITEM, active: true }) : await send<Items>(owner.request, 'post', '/api/items', ITEM);
      itemId = saved.items.find((i) => i.name === ITEM.name)!.id;

      await login(page, 'xiaozhou');
      const me = (await send<{ staff: { displayName: string } }>(page.request, 'get', '/api/auth/me')).staff.displayName;
      type Tag = { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown };
      const free = (await send<{ tags: Tag[] }>(page.request, 'get', '/api/frontdesk/board')).tags
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
        .map((t) => t.code)
        .sort();
      const tag = free[Math.floor(free.length / 2)]!;
      expect(tag, '有空闲的男宾普通柜').toBeTruthy();
      const types = await send<{ id: number; isDefault: boolean; active: boolean }[]>(page.request, 'get', '/api/frontdesk/ticket-types');
      const ticket = types.find((t) => t.isDefault && t.active);
      const made = await send<{ visits: { id: number }[] }>(page.request, 'post', '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 正在操作', ...(ticket ? { ticketTypeId: ticket.id } : {}) }],
      });
      visitId = made.visits[0]!.id;
      const count = async () =>
        (await send<{ lines: { name: string; status: string }[] }>(page.request, 'get', `/api/frontdesk/visits/${visitId}`)).lines.filter((l) => l.name === ITEM.name && l.status === 'active').length;

      // 前台这台起名「收银台1」（头像 → 网络与同步），开始收款
      await page.goto('/network');
      await page.getByTestId('device-name').fill('收银台1');
      await page.getByTestId('device-name-save').click();
      await expect(page.getByTestId('device-name-save')).toHaveText('已保存');
      await openTag(page, tag);

      // 只是打开着：别处写浅灰的「已打开」（BK28）；两台都不弹窗
      await openTag(owner, tag);
      const label = owner.getByTestId('desk-presence');
      await expect(label).toHaveText(`${me} · 收银台1 已打开`, { timeout: 20_000 });
      await expect(label.locator('[data-action="view"]')).toHaveCount(1);

      await expect(page.getByTestId('checkout-start')).toBeEnabled();
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await expect(label).toHaveText(`${me} · 收银台1 正在结账`, { timeout: 20_000 });
      // 自己这边看不到自己，只看得到别处打开着
      await expect(page.getByTestId('desk-presence')).toHaveText(/ 已打开$/, { timeout: 20_000 });

      const add = async () => {
        await owner.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await owner.keyboard.type(INITIALS, { delay: 120 });
        await owner.getByTestId('item-matches').getByRole('button').filter({ hasText: ITEM.name }).first().click();
      };
      const ask = owner.getByRole('dialog').filter({ hasText: '有人正在结账' });
      await add();
      await expect(ask).toContainText(`${me} · 收银台1 正在结账`);
      await expect(owner.getByTestId('repeat-order-no')).toBeFocused();
      const usual = owner.viewportSize()!;
      for (const size of DEVICES) {
        await owner.setViewportSize(size);
        await expectFits(owner);
        for (const id of ['repeat-order-no', 'repeat-order-yes']) await expect(owner.getByTestId(id)).toBeInViewport({ ratio: 1 });
      }
      await owner.setViewportSize(usual);
      await owner.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      expect(await count()).toBe(0);

      await owner.keyboard.press('Escape');
      await add();
      await owner.getByTestId('repeat-order-yes').click();
      await expect(ask).toHaveCount(0);
      await expect.poll(count).toBe(1);

      // 前台退出收款：标签变回「已打开」；离开这张账单才消失
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('pay-dock')).toHaveCount(0);
      await expect(label).toHaveText(`${me} · 收银台1 已打开`, { timeout: 20_000 });
      await page.goto('/network');
      await expect(label).toHaveCount(0, { timeout: 20_000 });

      // 标签接口坏了：照样打开手牌、开始收款，不弹报错
      await page.route(API, (route) => route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: '标签坏了' } } }));
      await openTag(page, tag);
      await expect(page.getByTestId('checkout-start')).toBeEnabled();
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      await expect(page.getByText('标签坏了')).toHaveCount(0);
      await page.keyboard.press('Escape');
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      if (visitId) {
        const v = await owner.request.get(`/api/frontdesk/visits/${visitId}`);
        const left = v.ok() ? ((await v.json()) as { lines: { id: number; status: string }[] }).lines.filter((l) => l.status === 'active') : [];
        for (const l of left) await owner.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：收尾' } });
        await owner.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：正在操作收尾' } });
      }
      if (itemId) await owner.request.put(`/api/items/${itemId}`, { data: { ...ITEM, active: false } });
      await owner.context().close();
    }
  });

  test('收银台左栏、下单页：列表上有小标记，打开写全；四个尺寸放得下', async ({ page }) => {
    await login(page, 'xiaozhou');
    type Tag = { code: string; visit: { id: number } | null };
    const seated = (await send<{ tags: Tag[] }>(page.request, 'get', '/api/frontdesk/board')).tags.find((t) => t.visit);
    expect(seated, '演示数据里有在店的手牌').toBeTruthy();
    const visitId = seated!.visit!.id;
    const other = (id: number, by: string, device: string, action: DeskPresence['action']): DeskPresence => ({ id, by, device, sameStaff: false, action, visitIds: [visitId], sessionIds: [] });
    // 合成的报到：只画标签，不进库
    await page.route(API, (route) =>
      route.fulfill({ json: { on: true, others: [other(1, '名字特别长的收银员小王', '一楼前台收银台一号机', 'add'), other(2, '小李', '', 'settle'), other(3, '小李', '', 'view')] } }),
    );
    await page.goto('/crm/cashier');
    await expect(page.getByTestId(`queue-${seated!.code}`).getByTestId('desk-presence-mark')).toHaveText('小李 结账中');
    await openTag(page, seated!.code);
    const note = page.getByTestId('desk-presence');
    await expect(note).toContainText('小李 正在');
    // 同一处又打开又在结账的只写结账
    await expect(note).not.toContainText('已打开');
    await expect(note).toContainText('名字特别长的收银员小王 · 一楼前台收银台一号机 正在');
    for (const size of DEVICES) {
      await page.setViewportSize(size);
      await expectFits(page);
    }
    await page.setViewportSize(DEVICES[0]!);

    await page.goto(`/crm/dining/order?tag=${seated!.code}`);
    await expect(page.getByTestId('order-target')).toContainText(seated!.code);
    await expect(page.getByTestId('order-target').getByTestId('desk-presence')).toContainText('小李 正在结账');
    for (const size of DEVICES) {
      await page.setViewportSize(size);
      await expectFits(page);
    }
    await page.setViewportSize(DEVICES[0]!);

    // 只是打开着的：加在原来那一行后面，不盖掉它
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.route(API, (route) => route.fulfill({ json: { on: true, others: [other(1, '名字特别长的收银员小王', '一楼前台收银台一号机', 'view')] } }));
    await page.goto('/crm/cashier');
    const row = page.getByTestId(`queue-${seated!.code}`);
    await expect(row.locator('[data-testid="desk-presence-mark"][data-action="view"]')).toHaveText('名字特别长的收银员小王 · 一楼前台收银台一号机 已打开');
    for (const size of DEVICES) {
      await page.setViewportSize(size);
      await expectFits(page);
    }
    await page.setViewportSize(DEVICES[0]!);

    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('登录失效退到登录页：标签不再反复去报', async ({ page }) => {
    await login(page, 'xiaozhou');
    type Tag = { code: string; visit: { id: number } | null };
    const seated = (await send<{ tags: Tag[] }>(page.request, 'get', '/api/frontdesk/board')).tags.find((t) => t.visit)!;
    await openTag(page, seated.code);
    await expect(page.getByTestId('checkout-start')).toBeEnabled();
    const claimed = page.waitForRequest((r) => r.url().endsWith('/api/frontdesk/presence') && (r.postDataJSON() as { items: unknown[] }).items.length > 0);
    await page.keyboard.press('F12');
    await claimed;
    await page.context().clearCookies();
    const refused = page.waitForResponse((r) => r.url().endsWith('/api/frontdesk/presence') && r.status() === 401);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await refused;
    await expect(page.locator('#username')).toBeVisible();
    let reports = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/frontdesk/presence')) reports += 1;
    });
    // 回到窗口、重新联网都会叫醒报到；登录页上没有正在做的事，叫几次都不发
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.waitForTimeout(300);
    }
    expect(reports).toBe(0);
  });

  test('桌台：正在给哪一桌结账，桌子上和右栏都看得到', async ({ page }) => {
    // 演示库里没有桌台：自己建一张、开着，跑完撤台、停用，餐饮的两个开关恢复原样
    const NAME = 'E2E标签桌';
    const owner = await request.newContext({ baseURL: BASE });
    await send(owner, 'post', '/api/auth/login', { username: 'linlan', password: PASSWORD });
    type Table = { id: number; name: string; area: string; seats: number; sortOrder: number };
    const { enabled, tablesEnabled } = (await send<{ rules: { enabled: boolean; tablesEnabled: boolean } }>(owner, 'get', '/api/admin/dining')).rules;
    const body = { name: NAME, area: '', seats: 4, sortOrder: 990, active: true, minSpend: 0 };
    let tableId = 0;
    let sid = 0;
    try {
      await send(owner, 'put', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true });
      const find = async () => (await send<{ tables: Table[] }>(owner, 'get', '/api/admin/dining/tables')).tables.find((t) => t.name === NAME)?.id;
      const old = await find();
      await (old ? send(owner, 'put', `/api/admin/dining/tables/${old}`, body) : send(owner, 'post', '/api/admin/dining/tables', body));
      tableId = (await find())!;
      sid = (await send<{ id: number }>(owner, 'post', '/api/dining/tables/open', { clientKey: randomUUID(), tableId, guests: 2 })).id;

      await login(page, 'xiaozhou');
      const settling: DeskPresence = { id: 3, by: '小李', device: '餐厅收银', sameStaff: false, action: 'settle', visitIds: [], sessionIds: [sid] };
      await page.route(API, (route) => route.fulfill({ json: { on: true, others: [settling] } }));
      await page.goto('/crm/dining/tables');
      const tile = page.getByTestId(`tables-tile-${NAME}`);
      await expect(tile.getByTestId('desk-presence-mark')).toHaveText('小李 · 餐厅收银 结账中');
      await tile.click();
      await expect(page.getByTestId('tables-detail').getByTestId('desk-presence')).toHaveText('小李 · 餐厅收银 正在结账');
      for (const size of DEVICES) {
        await page.setViewportSize(size);
        await expectFits(page);
      }
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      if (sid) await owner.post(`/api/dining/tables/sessions/${sid}/cancel`, { data: { reason: 'E2E：正在操作收尾' } });
      if (tableId) await owner.put(`/api/admin/dining/tables/${tableId}`, { data: { ...body, active: false } });
      await owner.put('/api/admin/dining/rules', { data: { enabled, tablesEnabled } });
      await owner.dispose();
    }
  });

  test('后台「前台规则」能关掉，关了不显示、不问', async ({ page }) => {
    await login(page, 'linlan');
    const rules = async () => (await send<FrontdeskRules>(page.request, 'get', '/api/frontdesk/rules')).deskPresence;
    const before = await rules();
    const api = await request.newContext({ baseURL: BASE, storageState: await page.context().storageState() });
    try {
      await page.goto('/admin/tags/rules');
      const save = page.getByTestId('cashier-rules-save');
      const box = page.getByTestId('rules-presence-on');
      await expect(save).toBeEnabled();
      await expect(box).toBeChecked({ checked: before });
      await box.setChecked(false);
      await save.click();
      await expect.poll(rules).toBe(false);
      expect(await send(page.request, 'post', '/api/frontdesk/presence', { page: randomUUID(), seq: 1, items: [] })).toEqual({
        on: false,
        others: [],
        holdOn: true,
        holds: [],
        clashes: [],
      });
    } finally {
      await send(api, 'put', '/api/frontdesk/rules', { deskPresence: before });
      await api.dispose();
    }
    expect(await rules()).toBe(before);
  });
});

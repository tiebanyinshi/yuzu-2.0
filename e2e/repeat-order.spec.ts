// 防并发第一期 BK7（店主 2026-12-22，docs/PENDING_DECISIONS.md「防并发」）：重复下单提醒的页面。
//   ① 收银台（真提交，只在门店电脑跑）：店主刚给这张手牌加过同一项，前台再加 → 弹窗写谁、几分钟前点过，光标在「先不加」上，
//      Esc / 回车都不加；点「再加一份」才加一份；弹窗在三台目标设备的四个尺寸下放得下；
//   ② 后台「前台规则」的开关与分钟数：乱填存不了，关掉存成 0，改回原样；
//   ③ 平板点餐（合成菜单，不进库）：不写员工姓名；先不加 = 没有下单、菜还在；再加一份 = 换一个操作编号、带着看过的明细再下。
// 依赖演示数据（店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。自己建的项目、手牌结束时下架、撤销，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import type { FrontdeskRules } from '../src/shared/frontdesk';
import type { EmenuMenu } from '../src/shared/emenu';
import { enterViaDesk, mockDesk } from './emenu-tablet';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const ITEM = { name: '双份擦背 E2E', category: 'E2E 双份', price: 6600 } as const;
/** 拼音首字母，只对得上上面这一项（收银台按名字开头对，E2E 写在后面） */
const INITIALS = 'sfcb';

const DEVICES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 360, height: 800 },
];

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

async function send<T>(api: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await api[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

async function ownerApi(): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL: BASE });
  await send(api, 'post', '/api/auth/login', { username: 'linlan', password: PASSWORD });
  return api;
}

const repeat = (lineId: number) => ({ lineId, name: '合成葱油面', quantity: 1, by: '小王', sameStaff: false, minutesAgo: 1 });
const rejection = (ids: number[]) => ({ status: 409, json: { error: { code: 'REPEAT_ORDER', message: '刚点过同样的', details: { repeats: ids.map(repeat) } } } });

test.describe('重复下单提醒（防并发 BK7）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、加项目，只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('收银台：别人刚加过同一项先问一句；先不加就没加，再加一份只多一份', async ({ page }) => {
    const owner = await ownerApi();
    let visitId = 0;
    let itemId = 0;
    try {
      type Items = { items: { id: number; name: string }[] };
      const old = (await send<Items>(owner, 'get', '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name);
      const saved = old ? await send<Items>(owner, 'put', `/api/items/${old.id}`, { ...ITEM, active: true }) : await send<Items>(owner, 'post', '/api/items', ITEM);
      itemId = saved.items.find((i) => i.name === ITEM.name)!.id;

      await login(page, 'xiaozhou');
      type Tag = { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown };
      const free = (await send<{ tags: Tag[] }>(page.request, 'get', '/api/frontdesk/board')).tags
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
        .map((t) => t.code)
        .sort();
      const tag = free[Math.floor(free.length / 3)]!;
      expect(tag, '有空闲的男宾普通柜').toBeTruthy();
      const types = await send<{ id: number; isDefault: boolean; active: boolean }[]>(page.request, 'get', '/api/frontdesk/ticket-types');
      const ticket = types.find((t) => t.isDefault && t.active);
      const made = await send<{ visits: { id: number }[] }>(page.request, 'post', '/api/frontdesk/checkins', {
        clientKey: randomUUID(),
        guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 重复提醒', ...(ticket ? { ticketTypeId: ticket.id } : {}) }],
      });
      visitId = made.visits[0]!.id;
      const count = async () =>
        (await send<{ lines: { name: string; status: string }[] }>(page.request, 'get', `/api/frontdesk/visits/${visitId}`)).lines.filter((l) => l.name === ITEM.name && l.status === 'active').length;
      // 店主（另一处）刚加过一份
      await send(owner, 'post', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal: ITEM.price });

      await page.goto('/crm/cashier');
      await expect(page.getByTestId('desk-stats')).toBeVisible();
      await page.keyboard.type(tag, { delay: 120 });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('bill-tag')).toHaveText(tag);
      const add = async () => {
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.type(INITIALS, { delay: 120 });
        await page.getByTestId('item-matches').getByRole('button').filter({ hasText: ITEM.name }).first().click();
      };
      const ask = page.getByRole('dialog').filter({ hasText: '刚有人点过同样的' });

      await add();
      await expect(ask).toBeVisible();
      await expect(page.getByTestId('repeat-order-ask')).toContainText(`${ITEM.name} ×1`);
      await expect(page.getByTestId('repeat-order-ask')).toContainText(/刚刚|分钟前/);
      await expect(page.getByTestId('repeat-order-no')).toBeFocused();
      // 三台目标设备（docs/DEVICES.md）：不横向溢出，两个按钮都在屏幕里
      const usual = page.viewportSize()!;
      for (const size of DEVICES) {
        await page.setViewportSize(size);
        await expectFits(page);
        for (const id of ['repeat-order-no', 'repeat-order-yes']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
      }
      await page.setViewportSize(usual);
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      expect(await count()).toBe(1);

      // 回车也是先不加
      await page.keyboard.press('Escape');
      await add();
      await expect(page.getByTestId('repeat-order-no')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(ask).toHaveCount(0);
      expect(await count()).toBe(1);

      await page.keyboard.press('Escape');
      await add();
      await page.getByTestId('repeat-order-yes').click();
      await expect(ask).toHaveCount(0);
      await expect.poll(count).toBe(2);
    } finally {
      if (visitId) {
        const v = await owner.get(`/api/frontdesk/visits/${visitId}`);
        const left = v.ok() ? ((await v.json()) as { lines: { id: number; status: string }[] }).lines.filter((l) => l.status === 'active') : [];
        for (const l of left) await owner.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：收尾' } });
        await owner.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：重复提醒收尾' } });
      }
      if (itemId) await owner.put(`/api/items/${itemId}`, { data: { ...ITEM, active: false } });
      await owner.dispose();
    }
  });

  test('后台「前台规则」：开关与分钟数，乱填存不了，关掉存成 0', async ({ page }) => {
    await login(page, 'linlan');
    const before = await send<FrontdeskRules>(page.request, 'get', '/api/frontdesk/rules');
    const saved = async () => (await send<FrontdeskRules>(page.request, 'get', '/api/frontdesk/rules')).repeatOrderMinutes;
    try {
      await page.goto('/admin/tags/rules');
      const minutes = page.getByTestId('rules-repeat-minutes');
      const card = page.getByTestId('cashier-rules');
      const save = page.getByTestId('cashier-rules-save');
      // 设置取回来以前保存是灰的；没等到就填，取回来时会被盖掉
      await expect(save).toBeEnabled();
      await expect(minutes).toHaveValue(String(before.repeatOrderMinutes || 3));
      await minutes.fill('0');
      await expect(card).toContainText('重复下单提醒填 1–30 的整数分钟');
      await expect(save).toBeDisabled();
      await minutes.fill('5');
      const patch = page.waitForRequest((r) => r.method() === 'PUT' && new URL(r.url()).pathname === '/api/frontdesk/rules');
      await save.click();
      // 隐藏的授权开关不应跟着提醒时长写回，避免覆盖其他页面的设置。
      expect((await patch).postDataJSON()).not.toHaveProperty('ticketDowngradeRequireAuth');
      await expect.poll(saved).toBe(5);
      await page.getByTestId('rules-repeat-on').uncheck();
      await expect(minutes).toBeDisabled();
      await save.click();
      await expect.poll(saved).toBe(0);
      await expectFits(page);
    } finally {
      await page.request.put('/api/frontdesk/rules', { data: { repeatOrderMinutes: before.repeatOrderMinutes } });
    }
  });

  test('平板点餐：不写是谁点的；先不加就没有下单、菜还在，再加一份换编号再下', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ baseURL, viewport: { width: 1355, height: 903 }, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    const page = await ctx.newPage();
    const posts: { key: string; seen: string | undefined }[] = [];
    const dish = {
      id: 1,
      name: '合成葱油面',
      nameEn: 'Scallion Noodles',
      tagline: '',
      description: '',
      attrs: [],
      unit: '份',
      taglineEn: '',
      descriptionEn: '',
      attrsEn: [],
      unitEn: '',
      imageUrl: null,
      detailUrl: null,
      specs: [{ itemId: 9001, label: '', labelEn: '', price: 4200, state: 'ok', remaining: null }],
    };
    const menu = {
      serverTime: new Date().toISOString(),
      businessDate: '2026-12-22',
      enabled: true,
      tables: [],
      rules: { footerText: '', avoidOptions: [], serveOptions: ['即起'], idleMinutes: 0, langSwitch: true, optionsEn: {}, motion: false, requirePin: false, textSize: 'design', coverUrl: null },
      categories: [{ id: 1, name: '主食', nameEn: 'NOODLES', open: true, pages: [{ layout: 'trio_row', title: '', titleEn: '', dishes: [dish] }] }],
    } as unknown as EmenuMenu;
    const guest = { visitId: 1, tagCode: 'A8060', ordered: [], orderedTotal: 0 };
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await login(page, 'linlan');
      await page.route('**/api/emenu/**', (route, req) => {
        const path = new URL(req.url()).pathname;
        if (path === '/api/emenu/menu') return route.fulfill({ json: menu });
        if (path === '/api/emenu/guest') return route.fulfill({ json: guest });
        if (path === '/api/emenu/table') return route.fulfill({ json: { tableName: 'A01' } });
        if (path === '/api/emenu/orders' && req.method() === 'POST') {
          const body = req.postDataJSON() as { clientKey: string; expectedTotal: number };
          const seen = req.headers()['x-yuzu-repeat-seen'];
          posts.push({ key: body.clientKey, seen });
          if (seen !== '501') return route.fulfill(rejection([501]));
          return route.fulfill({ json: { orderNo: 'D0001', tableName: 'A01', guests: 2, total: body.expectedTotal, quantity: 1, waiterName: '平板', replayed: false, guest } });
        }
        return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没有' } } });
      });
      await mockDesk(page);
      await page.goto('/emenu');
      await enterViaDesk(page);
      await page.getByTestId('emenu-add-1').click();
      await page.getByTestId('emenu-order-open').click();
      await page.getByTestId('emenu-submit').click();
      await page.getByTestId('emenu-confirm-go').click();

      const ask = page.getByTestId('emenu-repeat');
      await expect(ask).toContainText('合成葱油面');
      await expect(ask).not.toContainText('小王');
      await expect(page.getByTestId('repeat-order-ask')).toHaveCount(0);
      await page.getByTestId('emenu-repeat-no').click();
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId('emenu-success')).toHaveCount(0);
      expect(posts.map((p) => p.seen)).toEqual(['0']);

      await page.getByTestId('emenu-confirm-go').click();
      await page.getByTestId('emenu-repeat-yes').click();
      await expect(page.getByTestId('emenu-success')).toBeVisible();
      expect(posts.map((p) => p.seen)).toEqual(['0', '0', '501']);
      expect(new Set(posts.map((p) => p.key)).size).toBe(3);
    } finally {
      await ctx.close();
    }
  });
});

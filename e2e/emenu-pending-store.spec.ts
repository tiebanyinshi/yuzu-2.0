// 合成双门店回归：实际离线存单、恢复网络、切店、读回和作废。
// 两家临时门店与同号自助桌使用独立的浏览器验收应用和演示库。
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { DiningAdmin, DiningZonesAdmin, KitchenBoard, TableSessionDetail } from '../src/shared/dining';
import type { EmenuAdmin, EmenuMenu, EmenuOpLookup } from '../src/shared/emenu';
import { ensureDish } from './dish-fixture';
import { expectDesk } from './emenu-tablet';
import { afterPasswordChange, passPortal } from './portal';

async function login(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
}

async function request<T>(ctx: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const response = await ctx[method](path, data === undefined ? undefined : { data });
  expect(response.ok(), `${method} ${path} → ${response.status()} ${response.ok() ? '' : await response.text()}`).toBe(true);
  return response.json();
}

type Store = {
  id: number;
  code: string;
  name: string;
  entityId: number;
  version: number;
};
type Stores = { stores: Store[] };
type Scope = { store: { id: number } };
type TableSetup = { tables: { name: string; id: number }[] };
type Attempt = {
  key: string;
  kind: 'post' | 'check' | 'abandon';
  status: number;
  code?: string;
};

test('离线补单被拒后，隔离待确认门店，回原店按原编号查回与作废', async ({ page, browser, baseURL }, info) => {
  test.skip(info.project.name !== '门店电脑', '有实际合成写入的流程只跑一次，另开平板尺寸浏览器');
  test.setTimeout(100_000);
  const app = new URL(baseURL ?? 'http://127.0.0.1');
  expect(['127.0.0.1', 'localhost', '[::1]']).toContain(app.hostname);
  const suffix = randomUUID().slice(0, 6).toUpperCase();
  const name = `E2E 双店菜 ${suffix}`;
  const category = `E2E 双店菜单 ${suffix}`;
  const tableName = 'V931';
  const area = 'E2E 自助区';
  const username = `e2epad${suffix.toLowerCase()}`;
  const password = 'offline-test-synthetic-2026';
  const owner = page.request;
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1024, height: 768 },
    hasTouch: true,
    locale: 'zh-CN',
  });
  const configStore = (storeId: number) => request<Scope>(owner, 'post', '/api/auth/store', { storeId });
  const setupStores: Store[] = [];
  let existingStore = 0;

  try {
    await page.context().route('**/*', (route) => (new URL(route.request().url()).origin === app.origin ? route.continue() : route.abort()));
    await login(page, 'linlan', 'yuzu2026');
    existingStore = (await request<Scope>(owner, 'get', '/api/auth/me')).store.id;
    const { id: entityId } = await request<{ id: number }>(owner, 'post', '/api/admin/entities', { name: `E2E 离线验收主体 ${suffix}` });
    for (const branch of ['A', 'B']) {
      const store = await request<Store>(owner, 'post', '/api/admin/stores', {
        code: `Q${branch}${suffix}`,
        name: `E2E 验收分店 ${branch} ${suffix}`,
        entityId,
      });
      setupStores.push(store);
    }
    const home = setupStores[0]!.id;
    const branch = setupStores[1]!.id;
    // 菜在菜品管理里建（先挂一个专用档口；两家店各自的档口在 configure 里换过去）
    const firstStation = `E2E 出品 ${suffix}`;
    const made = await request<DiningAdmin>(owner, 'post', '/api/admin/dining/stations', { name: firstStation });
    const dish = { name, category: '热菜', price: 5800, slot: 'restaurant:餐饮' };
    const itemId = await ensureDish(owner, { ...dish, stationId: made.stations.find((station) => station.name === firstStation)!.id });
    let menu = await request<EmenuAdmin>(owner, 'post', '/api/admin/emenu/dishes', { name, specs: [{ itemId }] });
    const dishId = menu.dishes.find((dish) => dish.name === name)!.id;
    menu = await request<EmenuAdmin>(owner, 'post', '/api/admin/emenu/categories', { name: category });
    const section = menu.categories.find((item) => item.name === category)!;
    await request(owner, 'put', `/api/admin/emenu/categories/${section.id}/pages`, {
      version: section.version,
      pages: [{ layout: 'trio_row', dishIds: [dishId, null, null] }],
    });

    async function configure(storeId: number) {
      const stationName = `E2E 出品 ${suffix}-${storeId}`;
      await configStore(storeId);
      await request(owner, 'put', '/api/admin/dining/rules', {
        enabled: true,
        tablesEnabled: true,
        clearAfterCheckout: false,
      });
      const tables = await request<TableSetup>(owner, 'post', '/api/admin/dining/tables', { name: tableName, area, seats: 4 });
      const tableId = tables.tables.find((table) => table.name === tableName)!.id;
      const dining = await request<DiningAdmin>(owner, 'post', '/api/admin/dining/stations', { name: stationName });
      const stationId = dining.stations.find((station) => station.name === stationName)!.id;
      expect(await ensureDish(owner, { ...dish, stationId })).toBe(itemId);
      const { rulesRev } = await request<EmenuAdmin>(owner, 'get', '/api/admin/emenu');
      await request(owner, 'put', '/api/admin/emenu/rules', {
        rev: rulesRev,
        enabled: true,
        requirePin: true,
      });
      // 自助餐区（菜单配置第 2 批起在「餐饮设置 → 分区」里开；建桌时区名自动进分区列表）
      const zones = await request<DiningZonesAdmin>(owner, 'get', '/api/admin/dining/zones');
      const zone = zones.zones.find((z) => z.name === area)!;
      await request(owner, 'put', `/api/admin/dining/zones/${zone.id}`, { name: zone.name, active: true, buffet: true });
      return request<{ id: number }>(owner, 'post', '/api/dining/tables/open', {
        clientKey: randomUUID(),
        tableId,
        guests: 2,
      });
    }

    const original = await configure(home);
    const destination = await configure(branch);
    expect(destination.id).not.toBe(original.id);
    await configStore(home);
    // 员工点单密码（店主 2027-01-02 起选桌页不锁，结果待确认谁拿着平板都点得开、能查回；重新提交、作废要输密码）
    const { pin: waiterPin } = await request<{ pin: string }>(owner, 'post', '/api/auth/order-pin');
    const { id: staffId, temporaryPassword } = await request<{
      id: number;
      temporaryPassword: string;
    }>(owner, 'post', '/api/staff', {
      username,
      displayName: `E2E 验收平板 ${suffix}`,
      role: 'tablet',
      duties: [],
    });
    await request(owner, 'put', `/api/staff/${staffId}/stores`, {
      storeIds: [home, branch],
    });

    const pad = await context.newPage();
    let offline = false;
    const attempts: Attempt[] = [];
    await pad.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== app.origin) return route.abort();
      if (offline && (url.pathname === '/api/ping' || url.pathname.startsWith('/api/emenu/'))) return route.abort('internetdisconnected');
      const byKey = /^\/api\/emenu\/orders\/by-key\/([^/]+)(\/abandon)?$/.exec(url.pathname);
      if ((url.pathname === '/api/emenu/orders' && req.method() === 'POST') || byKey) {
        const response = await route.fetch();
        const body = await response.json();
        attempts.push({
          key: byKey?.[1] ?? (req.postDataJSON() as { clientKey: string }).clientKey,
          kind: byKey ? (byKey[2] ? 'abandon' : 'check') : 'post',
          status: response.status(),
          code: body.error?.code,
        });
        return route.fulfill({ response });
      }
      return route.continue();
    });
    await login(pad, username, temporaryPassword);
    await expect(pad.getByRole('heading', { name: '设置你的密码' })).toBeVisible();
    await pad.locator('#cur').fill(temporaryPassword);
    await pad.locator('#new').fill(password);
    await pad.locator('#confirm').fill(password);
    await pad.getByRole('button', { name: '保存新密码' }).click();
    await afterPasswordChange(pad);
    await expect(pad).toHaveURL(/\/emenu$/);
    const switchPad = async (storeId: number) => {
      const scope = await request<Scope>(context.request, 'post', '/api/auth/store', { storeId });
      expect(scope.store.id).toBe(storeId);
    };
    // 断网、补发没成、待确认的那一条：平板打开是选桌页，写在选桌页顶上，能处理的点开
    const warning = pad.getByTestId('emenu-desk-notice');
    const pending = pad.getByTestId('emenu-pending');
    /** 结果待确认里输点单密码 */
    const typePin = async () => {
      for (const digit of waiterPin) await pending.getByTestId(`emenu-key-${digit}`).click();
    };
    const reloadAt = async (storeId: number) => {
      await switchPad(storeId);
      await pad.reload();
      // 平板打开就是选桌页，不输密码；这家店只有一个区域，直接是它的桌
      await expectDesk(pad, 'tables');
      expect((await request<Scope>(context.request, 'get', '/api/auth/me')).store.id).toBe(storeId);
    };
    await reloadAt(home);
    await expect.poll(async () => (await request<EmenuMenu>(context.request, 'get', '/api/emenu/menu')).categories.some((item) => item.name === category)).toBe(true);

    offline = true;
    await pad.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(warning).toContainText('断网了');
    // 断网核对不了手牌：选桌页上点「断网点餐」，只填桌号、人数（ZB21），不要密码（ZB20）
    await pad.getByTestId('emenu-desk-offline').click();
    await expect(pad.getByTestId('emenu-field-tag')).toBeDisabled();
    await pad.getByTestId('emenu-field-table').click();
    await pad.getByTestId('emenu-key-clear').click();
    for (const char of '931') await pad.getByTestId(`emenu-key-${char}`).click();
    await pad.getByTestId('emenu-field-guests').click();
    await pad.getByTestId('emenu-key-clear').click();
    await pad.getByTestId('emenu-key-2').click();
    await pad.getByTestId('emenu-ask-go').click();
    await expect(pad.getByTestId('emenu-header')).toBeVisible();
    await pad.getByTestId(`emenu-cat-${section.id}`).click();
    await pad.getByTestId(`emenu-add-${dishId}`).click();
    await pad.getByTestId('emenu-order-open').click();
    await pad.getByTestId('emenu-submit').click();
    await expect(pad.getByTestId('emenu-confirm')).toBeVisible();
    await expect(pad.getByTestId('emenu-field-pin')).toHaveCount(0);
    await pad.getByTestId('emenu-confirm-go').click();
    await expect(pad.getByTestId('emenu-queued')).toBeVisible();
    await expectDesk(pad);
    const queued = await pad.evaluate(() => {
      return JSON.parse(localStorage.getItem('yuzu.emenu.queue.v1') ?? '[]') as {
        key: string;
        storeId: number;
        staffId: number;
        body: { tableName: string };
      }[];
    });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      storeId: home,
      staffId,
      body: { tableName },
    });
    const key = queued[0]!.key;
    expect(attempts).toHaveLength(0);
    await request(owner, 'post', `/api/dining/tables/sessions/${original.id}/buffet-clear`, { clientKey: randomUUID() });
    offline = false;
    await pad.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(warning).toContainText('1 单补发没成', { timeout: 20_000 });
    expect(attempts).toEqual([{ key, kind: 'post', status: 409, code: 'OFFLINE_TABLE_CLEARED' }]);

    // 同一平板换店并重开页面：B 没有原单的提示或操作入口。
    await reloadAt(branch);
    await expect(warning).toContainText('回到原门店和账号');
    await expect(warning).not.toContainText('清过台');
    await expect(pad.getByRole('button').and(warning)).toHaveCount(0);
    await expect(pending).toBeHidden();
    expect(attempts).toHaveLength(1);

    // 回原店仍使用同一编号查回，失败原因和待确认记录都还在。
    await reloadAt(home);
    await expect(warning).toContainText('1 单补发没成');
    await expect(pad.getByRole('button').and(warning)).toHaveCount(1);
    await warning.click();
    await expect(pending).toContainText('清过台');
    await pending.getByTestId('emenu-pending-check').click();
    await expect.poll(() => attempts.at(-1)).toMatchObject({ key, kind: 'check', status: 200 });

    // 同会话在别处切了 B 店、这里还开着旧对话框。任何收到服务器的待确认请求都应被拒绝。
    const beforeStale = attempts.length;
    await switchPad(branch);
    for (const action of ['check', 'retry', 'abandon']) {
      const button = pending.getByTestId(`emenu-pending-${action}`);
      if (!(await button.isVisible())) continue;
      if (action !== 'check') await typePin();
      await button.click();
      await expect.poll(async () => !(await button.isVisible()) || (await button.isEnabled())).toBe(true);
    }
    const staleAttempts = attempts.slice(beforeStale);
    expect(staleAttempts.map(({ kind }) => kind)).toEqual(['check', 'post', 'abandon']);
    for (const attempt of staleAttempts) {
      expect(attempt).toMatchObject({
        key,
        status: 409,
        code: 'EMENU_PENDING_CONTEXT_CHANGED',
      });
    }
    await configStore(branch);
    const bill = await request<TableSessionDetail>(owner, 'get', `/api/dining/tables/sessions/${destination.id}`);
    expect(bill.lines.filter((line) => line.name === name && line.status === 'active')).toHaveLength(0);
    const kitchen = await request<KitchenBoard>(owner, 'get', '/api/kitchen');
    expect(kitchen.items.filter((entry) => entry.name === name)).toHaveLength(0);

    // 切回 A 按原编号作废。留有服务端记录，不能把 B 的禁止操作当成已经作废。
    await reloadAt(home);
    await expect(warning).toContainText('1 单补发没成');
    await expect(pad.getByRole('button').and(warning)).toHaveCount(1);
    await warning.click();
    // 没输点单密码作废不了：请求不发出去，记录还在
    const beforeAbandon = attempts.length;
    await pending.getByTestId('emenu-pending-abandon').click();
    await expect(pending.getByTestId('emenu-error')).toContainText('点单密码');
    expect(attempts.slice(beforeAbandon).filter(({ kind }) => kind !== 'check')).toEqual([]);
    await typePin();
    const abandoned = pad.waitForResponse((response) => new URL(response.url()).pathname === `/api/emenu/orders/by-key/${key}/abandon` && response.request().method() === 'POST');
    await pending.getByTestId('emenu-pending-abandon').click();
    const response = await abandoned;
    expect(response.status()).toBe(200);
    expect((await response.json()) as EmenuOpLookup).toMatchObject({
      found: false,
      abandoned: true,
    });
    // 作废以后回选桌页：顶上只说一句已作废，没有待确认、补发没成的了，也点不开
    await expectDesk(pad, 'tables');
    await expect(warning).toHaveText('原来那一单已作废，没有下成；要点的话请重新开始点单');
    await expect(pad.getByRole('button').and(warning)).toHaveCount(0);
    await expect(pending).toBeHidden();
    expect(await pad.evaluate(() => localStorage.getItem('yuzu.emenu.pending.v1'))).toBeNull();
    const lookup = await request<EmenuOpLookup>(context.request, 'get', `/api/emenu/orders/by-key/${key}`);
    expect(lookup).toMatchObject({ found: false, abandoned: true });

    // 已升级的平板可能仍存着上一版的离线待确认，归属无法核对时保留原记录。
    const legacyKey = randomUUID();
    const legacy = JSON.stringify({
      key: legacyKey,
      body: { ...queued[0]!.body, clientKey: legacyKey },
      quantity: 1,
      createdAt: new Date().toISOString(),
      refused: '旧版补发失败',
    });
    await pad.evaluate((raw) => localStorage.setItem('yuzu.emenu.pending.v1', raw), legacy);
    const beforeLegacy = attempts.length;
    await reloadAt(home);
    await expect(warning).toContainText('回到原门店和账号');
    await expect(pad.getByRole('button').and(warning)).toHaveCount(0);
    await expect(pending).toBeHidden();
    expect(attempts).toHaveLength(beforeLegacy);
    expect(await pad.evaluate(() => localStorage.getItem('yuzu.emenu.pending.v1'))).toBe(legacy);
  } finally {
    await context.close();
    if (existingStore) {
      await configStore(existingStore);
      const stores = (await request<Stores>(owner, 'get', '/api/admin/stores')).stores;
      for (const store of stores.filter(({ id }) => setupStores.some((active) => active.id === id))) {
        await request(owner, 'put', `/api/admin/stores/${store.id}`, {
          ...store,
          active: false,
        });
      }
    }
  }
});

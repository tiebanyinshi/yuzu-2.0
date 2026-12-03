// S5 餐饮第二步浏览器验收（桌台与不洗浴客人结账）：桌台点单没发出去、之后桌台点单下架，横幅「去处理」照样回到这一桌（新版点单）。
// 8.3.25 起桌台换到原地址、旧版删了（店主 2026-12-03 QM9、QM10）：只测旧版桌台的三条删了——开台到反结账的长流程、开台响应丢失、
// 开台对话框扫会员码，新版的对应用例在 e2e/frontline-tables.spec.ts，服务端规则的对照见 docs/FRONTLINE_TABLES.md 第 7.4 节。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan、前台 xiaozhou，密码 yuzu2026。
// 专用菜品、档口、桌台（E2E 开头）留着下次沿用；开始时收掉上次中断留下的开台，结束时关闭餐饮功能，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { DiningAdmin, DiningMenu, TableSessionDetail, TablesAdmin, TablesBoard } from '../src/shared/dining';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
// 8.1.7：点单页先选一处（餐厅 / 水吧 / 果吧）再点菜；两道菜的点单分类在准备时写明（不靠默认归类）
const DISHES = [
  { name: 'E2E 宫保鸡丁', category: 'E2E 餐饮', price: 4800, station: 'E2E 热菜', outlet: 'restaurant', slot: 'restaurant:餐饮' },
  { name: 'E2E 柠檬茶', category: 'E2E 餐饮', price: 1500, station: 'E2E 水吧', outlet: 'water', slot: 'water:手作饮料' },
] as const;
const TEA = DISHES[1];
/** 8.1.7：桌台分区从四个里选（散桌、景观包厢、休闲水吧区、休息果吧区） */
const AREA = '散桌';
const TABLES = ['E2E-A1', 'E2E-A2', 'E2E-B1', 'E2E-B2'] as const;
const [A1, , B1] = TABLES;

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function relogin(page: Page, username: string) {
  await page.request.post('/api/auth/logout');
  await login(page, username);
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

const sessionOf = async (page: Page, name: string) => (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.find((t) => t.name === name)!.session;

/** 店主：专用菜品、档口、菜品的档口、四张桌台（第一张在后台页面上建）都准备好，开启餐饮；收掉上次中断留下的开台 */
async function prepare(page: Page) {
  for (const d of DISHES) {
    const items = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
    const old = items.find((i) => i.name === d.name);
    const body = { name: d.name, category: d.category, price: d.price };
    if (!old) await send(page, 'post', '/api/items', body);
    else if (!old.active) await send(page, 'put', `/api/items/${old.id}`, { ...body, active: true });
  }
  let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  for (const name of new Set(DISHES.map((d) => d.station))) {
    const old = admin.stations.find((s) => s.name === name);
    if (!old) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name });
    else if (!old.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${old.id}`, { name, sortOrder: old.sortOrder, active: true });
  }
  const items = DISHES.map((d) => ({ id: admin.items.find((i) => i.name === d.name)!.id, stationId: admin.stations.find((s) => s.name === d.station)!.id, slot: d.slot }));
  await send(page, 'put', '/api/admin/dining/items', { items });
  // 8.0.8（A05）起桌台点单默认下架：这组用例测的是桌台，先打开
  // 8.1.15：「结账后先待清台」默认开；这组用例照原来的结账后直接空出来编写，这里关上（新行为在 e2e/dining-v8115.spec.ts）
  await send(page, 'put', '/api/admin/dining/rules', { enabled: true, trackServed: true, warnMinutes: 15, tablesEnabled: true, clearAfterCheckout: false });

  // 桌台：第一张在后台页面上建（还没有时），其余用接口；停用的重新启用
  let tables = await getJson<TablesAdmin>(page, '/api/admin/dining/tables');
  if (!tables.tables.some((t) => t.name === A1)) {
    await page.goto('/admin/dining/tables');
    await page.getByTestId('dining-table-new').click();
    await page.getByTestId('dining-table-name').fill(A1);
    await page.getByTestId('dining-table-area').selectOption(AREA);
    await page.getByTestId('dining-table-seats').fill('4');
    await page.getByTestId('dining-table-save').click();
    await expect(page.getByTestId(`dining-table-${A1}`)).toContainText(AREA);
    tables = await getJson<TablesAdmin>(page, '/api/admin/dining/tables');
  }
  for (const [i, name] of TABLES.entries()) {
    const old = tables.tables.find((t) => t.name === name);
    const body = { name, area: AREA, seats: 4, sortOrder: 9000 + i, active: true };
    if (!old) tables = await send<TablesAdmin>(page, 'post', '/api/admin/dining/tables', body);
    else if (!old.active || old.sortOrder !== body.sortOrder) tables = await send<TablesAdmin>(page, 'put', `/api/admin/dining/tables/${old.id}`, body);
  }
  // 上次中断留下的开台：退掉有效明细后撤台（店主可以作废任何明细）
  for (const name of TABLES) {
    const s = await sessionOf(page, name);
    if (!s) continue;
    const d = await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`);
    for (const l of d.lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/dining/tables/lines/${l.id}/void`, { reason: 'E2E：收掉上次留下的' });
    await send(page, 'post', `/api/dining/tables/sessions/${s.id}/cancel`, { reason: 'E2E：收掉上次留下的' });
  }
}

/** 收尾：两桌的有效明细退掉、撤台（店主）；关闭餐饮功能 */
async function cleanup(page: Page) {
  for (const name of TABLES) {
    const s = await sessionOf(page, name);
    if (!s) continue;
    const d = await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`);
    for (const l of d.lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/dining/tables/lines/${l.id}/void`, { reason: 'E2E：收尾' });
    await send(page, 'post', `/api/dining/tables/sessions/${s.id}/cancel`, { reason: 'E2E：收尾' });
  }
  const res = await page.request.put('/api/admin/dining/rules', { data: { enabled: false, tablesEnabled: false, clearAfterCheckout: true } });
  expect(res.ok(), await res.text()).toBe(true);
}

test.describe('S5 餐饮第二步 · 桌台', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改规则的流程只在门店电脑尺寸执行一次');
  test.setTimeout(240_000);

  // 8.0.8（Codex 审查 d5e0c06）：桌台点单下架以前留下的「结果待确认」，下架以后照样能回到那一桌处理（查回、原样重提或确认作废）
  test('桌台点单没发出去、之后桌台点单下架：「去处理」照样回到这一桌（新版点单），确认作废以后放下这一桌', async ({ page, playwright, baseURL }) => {
    await login(page, 'linlan');
    const owner = await playwright.request.newContext({ baseURL });
    try {
      await prepare(page);
      expect((await owner.post('/api/auth/login', { data: { username: 'linlan', password: PASSWORD } })).ok()).toBe(true);
      const b1 = (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.find((t) => t.name === B1)!;
      await send(page, 'post', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: b1.id, guests: 2 });
      const s = (await sessionOf(page, B1))!;
      await relogin(page, 'xiaozhou');
      // 点单请求没到服务器（断网）：记在「结果待确认」
      await page.route('**/api/dining/tables/sessions/*/orders', (route) => route.abort('connectionreset'));
      // 8.3.24 起点单是新版（店主 2026-12-03 QM10）：带着这一桌进来，搜菜点一下加上，下单
      const teaId = (await getJson<DiningMenu>(page, '/api/dining/menu')).dishes.find((d) => d.name === TEA.name)!.id;
      await page.goto(`/crm/dining/order?table=${s.id}`);
      await expect(page.getByTestId('order-target')).toContainText(`桌 ${B1}`);
      await page.getByTestId('order-input').click();
      await page.keyboard.type('e2enmc', { delay: 40 });
      // 敲得快的几个字先当读卡器的头几个字压着（orderDeskCard.ts），放回框里以后再点菜，免得点完又冒出来
      await expect(page.getByTestId('order-input')).toHaveValue('e2enmc');
      await page.getByTestId(`dish-${teaId}`).click();
      await page.getByTestId('order-go').click();
      const cart = page.getByTestId('order-cart');
      await expect(cart.getByTestId('pending-op')).toContainText(`桌 ${B1}`);
      await page.unroute('**/api/dining/tables/sessions/*/orders');
      // 店主把桌台点单下架（另开会话）
      expect((await owner.put('/api/admin/dining/rules', { data: { tablesEnabled: false } })).ok()).toBe(true);
      // 顶部提醒「去处理」：照样回到这一桌的点单（只为处理这一笔），查不到 → 确认作废
      await page.goto('/crm/dining/tables');
      const banner = page.getByTestId('frontdesk-pending-banner');
      await expect(banner).toContainText(`桌 ${B1}`);
      await banner.getByRole('button', { name: '去处理' }).click();
      // 只认到点单页：点单页选好这一桌以后马上把 ?table= 从地址里拿掉（OrderDeskPage），带没带对桌看下一行
      // （原来连 ?table= 一起认，菜单回得快就认不到；8.3.26 合并 main 以后 CI 上挂过一次）
      await expect(page).toHaveURL(/\/crm\/dining\/order(\?|$)/);
      await expect(page.getByTestId('order-target')).toContainText(`桌 ${B1}`);
      await expect(cart.getByTestId('pending-op')).toContainText(`桌 ${B1}`);
      await cart.getByTestId('pending-abandon').click();
      await expect(cart.getByTestId('pending-op')).toHaveCount(0);
      await expect(banner).toHaveCount(0);
      // 处理完不能再给这一桌下新单（桌台点单关了）；Esc 放下这一桌、回到手牌点单；这一桌的账没多
      await expect(page.getByTestId('order-go')).toBeDisabled();
      await expect(page.getByTestId('order-go')).toContainText('只处理');
      await page.getByTestId('order-input').click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('order-target')).toHaveCount(0);
      expect((await sessionOf(page, B1))!.amount).toBe(0);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await owner.dispose();
      await relogin(page, 'linlan');
      await cleanup(page);
    }
  });
});

// 8.1.7 餐饮分区与点菜单浏览器验收（docs/DINING_V817.md、docs/HANDOFF_V817.md）：
//   后台给菜选点单分类、建桌选分区 → 桌台看板按分区分段 → 从桌台回车加菜进点单（8.3.24 起点单、8.3.25 起桌台是新版：带着这一桌，
//   上面一排餐厅 / 水吧 / 果吧与小分类；开台、点菜用接口，键盘开台见 frontline-tables.spec.ts、键盘点菜见 frontline-order.spec.ts）
//   → 桌台右栏的点菜单（每道菜已上 / 未上 / 制作中 / 已退，只看还没上的）；分区卡片、分区记在地址里是旧版桌台的，8.3.25 随旧版删了
//   → 台账、退菜记录按果吧 / 水吧筛（沽清列表按出品口筛是在旧版沽清上测的，8.3.23 随旧版删了）。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan、前台 xiaozhou，密码 yuzu2026。
// 专用菜品、档口、桌台（E2E 817 开头）留着下次沿用；开始时收掉上次中断留下的开台，结束时退菜撤台、关闭餐饮功能，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { DiningAdmin, DiningMenu, DiningReceipt, KitchenBoard, TableSessionDetail, TablesAdmin, TablesBoard } from '../src/shared/dining';
import { ensureDish } from './dish-fixture';
import { useKitchenScreen } from './kitchen-screen';
import { passPortal } from './portal';
import { logoutByApi } from './session';

const PASSWORD = 'yuzu2026';
const DISHES = [
  { name: 'E2E 817 宫保鸡丁', category: 'E2E 817 餐饮', price: 4800, station: 'E2E 817 热菜', slot: 'restaurant:餐饮' },
  { name: 'E2E 817 青岛啤酒', category: 'E2E 817 餐饮', price: 1800, station: 'E2E 817 吧台', slot: 'restaurant:酒水' },
  { name: 'E2E 817 杨枝甘露', category: 'E2E 817 甜品', price: 3200, station: 'E2E 817 水吧', slot: 'water:糖水' },
  // 莫吉托：准备时放在水吧 · 手作饮料，在菜品管理里改成调酒
  { name: 'E2E 817 莫吉托', category: 'E2E 817 餐饮', price: 6800, station: 'E2E 817 水吧', slot: 'water:手作饮料' },
  { name: 'E2E 817 鲜切果盘', category: 'E2E 817 果吧', price: 3800, station: 'E2E 817 果吧', slot: 'fruit' },
] as const;
const [KUNGPAO, BEER, SAGO, MOJITO, FRUIT] = DISHES;
const BOX = 'E2E 817 观澜';
const BAR = 'E2E 817 W1';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function relogin(page: Page, username: string) {
  await logoutByApi(page);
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

/** 收掉这两张桌上开着的台：退掉有效明细后撤台（店主） */
async function clearTables(page: Page, reason: string) {
  for (const name of [BOX, BAR]) {
    const s = await sessionOf(page, name);
    if (!s) continue;
    const d = await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`);
    for (const l of d.lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/dining/tables/lines/${l.id}/void`, { reason });
    await send(page, 'post', `/api/dining/tables/sessions/${s.id}/cancel`, { reason });
  }
}

/** 店主：专用菜品、档口、菜品的档口与点单分类、两张桌台（观澜在后台页面上建、选分区）都准备好，开启餐饮与桌台点单 */
async function prepare(page: Page) {
  let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  for (const name of new Set(DISHES.map((d) => d.station))) {
    const old = admin.stations.find((s) => s.name === name);
    if (!old) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name });
    else if (!old.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${old.id}`, { name, sortOrder: old.sortOrder, active: true });
  }
  for (const d of DISHES) await ensureDish(page.request, { name: d.name, category: d.category, price: d.price, slot: d.slot, stationId: admin.stations.find((s) => s.name === d.station)!.id });
  await send(page, 'put', '/api/admin/dining/rules', { enabled: true, trackServed: true, warnMinutes: 15, tablesEnabled: true, voidFreeCents: 5000 });

  // 桌台：观澜在后台页面上建（还没有时），分区从四个里选「景观包厢」；W1 用接口建在「休闲水吧区」
  let tables = await getJson<TablesAdmin>(page, '/api/admin/dining/tables');
  if (!tables.tables.some((t) => t.name === BOX)) {
    await page.goto('/admin/dining/tables');
    await page.getByTestId('dining-table-new').click();
    await page.getByTestId('dining-table-name').fill(BOX);
    await expect(page.getByTestId('dining-table-area').locator('option')).toHaveText(['散桌', '景观包厢', '休闲水吧区', '休息果吧区', '不分区']);
    await page.getByTestId('dining-table-area').selectOption('景观包厢');
    await page.getByTestId('dining-table-seats').fill('10');
    await page.getByTestId('dining-table-save').click();
    await expect(page.getByTestId(`dining-table-${BOX}`)).toContainText('景观包厢');
    tables = await getJson<TablesAdmin>(page, '/api/admin/dining/tables');
  }
  for (const [i, t] of [
    { name: BOX, area: '景观包厢', seats: 10 },
    { name: BAR, area: '休闲水吧区', seats: 2 },
  ].entries()) {
    const old = tables.tables.find((x) => x.name === t.name);
    const body = { ...t, sortOrder: 9100 + i, active: true };
    if (!old) tables = await send<TablesAdmin>(page, 'post', '/api/admin/dining/tables', body);
    else if (!old.active || old.area !== t.area || old.sortOrder !== body.sortOrder) tables = await send<TablesAdmin>(page, 'put', `/api/admin/dining/tables/${old.id}`, body);
  }
  await clearTables(page, 'E2E：收掉上次留下的');
}

test.describe('8.1.7 餐饮分区与点菜单', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改规则、写数据的流程只在门店电脑尺寸执行一次');
  test.setTimeout(240_000);

  test('后台选点单分类与分区 → 桌台分区详情 → 先选餐厅 / 水吧 / 果吧再点 → 点菜单标已上未上 → 台账、退菜记录按分类筛', async ({ page }) => {
    await login(page, 'linlan');
    // 啤酒「出餐了没上」、甘露「在做」是厨房屏上点的（2c 起厨房屏默认停用，SM22）
    const restoreScreen = await useKitchenScreen(page.request);
    try {
      await prepare(page);

      // ① 点单分类：莫吉托在菜品管理里从水吧 · 手作饮料改成水吧 · 调酒（菜品 SKU 表第 3 批 3e 起旧的改分类接口删了；
      // 没设分类、按默认归的只剩升级前的旧数据，见 tests/dining-817.test.ts）
      const before = (await getJson<DiningAdmin>(page, '/api/admin/dining')).items;
      const mojito = before.find((i) => i.name === MOJITO.name)!;
      expect(mojito.slot).toEqual({ outlet: 'water', group: '手作饮料' });
      expect(before.find((i) => i.name === SAGO.name)!.slot).toEqual({ outlet: 'water', group: '糖水' });
      const station = (await getJson<DiningAdmin>(page, '/api/admin/dining')).stations.find((s) => s.name === MOJITO.station)!;
      expect(await ensureDish(page.request, { name: MOJITO.name, category: MOJITO.category, price: MOJITO.price, slot: 'water:调酒', stationId: station.id })).toBe(mojito.id);
      const saved = (await getJson<DiningAdmin>(page, '/api/admin/dining')).items.find((i) => i.name === MOJITO.name)!;
      expect([saved.slot, saved.slotAssigned]).toEqual([{ outlet: 'water', group: '调酒' }, true]);
      await relogin(page, 'xiaozhou');

      // ② 桌台（8.3.25 起是新版，店主 2026-12-03 QM9、QM10）：看板按分区分段，两张桌各在自己的区下面
      await page.goto('/crm/dining/tables');
      await expect(page.getByTestId('tables-desk')).toBeVisible();
      for (const z of ['景观包厢', '休闲水吧区']) await expect(page.getByTestId(`tables-zone-head-${z}`)).toBeVisible();
      await expect(page.getByTestId(`tables-tile-${BOX}`)).toBeVisible();
      await expect(page.getByTestId(`tables-tile-${BAR}`)).toBeVisible();

      // ③ 开台 6 人（景观包厢要感应主牌，新版的三步开台见 frontline-tables.spec.ts；这里用接口开）→ 敲桌号选中、回车加菜：
      // 8.3.24 起点单是新版（QM10），带着这一桌到点单页；三处在上面一排，水吧的小分类有糖水、调酒（莫吉托刚改的）。
      // 换一处菜篮还在、搜菜加菜的键盘流程见 frontline-order.spec.ts；这里五道菜用接口点到这一桌
      const boxId = (await getJson<TablesBoard>(page, '/api/dining/tables')).tables.find((t) => t.name === BOX)!.id;
      await send(page, 'post', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: boxId, guests: 6 });
      await page.reload();
      await expect(page.getByTestId(`tables-tile-${BOX}`)).toHaveAttribute('data-state', 'open');
      await page.getByTestId('tables-input').focus();
      await page.keyboard.type(BOX, { delay: 90 });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId(`tables-tile-${BOX}`)).toHaveAttribute('data-selected', 'true');
      await page.keyboard.press('Enter');
      // 只认到点单页：点单页选好这一桌以后马上把 ?table= 从地址里拿掉（OrderDeskPage），带没带对桌看下一行
      // （原来连 ?table= 一起认，菜单回得快就认不到；8.3.26 合并 main 以后 CI 上挂过一次）
      await expect(page).toHaveURL(/\/crm\/dining\/order(\?|$)/);
      await expect(page.getByTestId('order-target')).toContainText(`桌 ${BOX}`);
      const outlets = page.getByTestId('order-outlets');
      await expect(outlets.getByRole('tab')).toHaveText(['餐厅', '水吧', '果吧']);
      await outlets.getByRole('tab', { name: '水吧' }).click();
      await expect(page.getByTestId('order-groups')).toContainText('糖水');
      await expect(page.getByTestId('order-groups')).toContainText('调酒');
      const menu = await getJson<DiningMenu>(page, '/api/dining/menu');
      const dishId = (name: string) => menu.dishes.find((d) => d.name === name)!.id;
      const s = (await sessionOf(page, BOX))!;
      await send(page, 'post', `/api/dining/tables/sessions/${s.id}/orders`, {
        clientKey: randomUUID(),
        lines: DISHES.map((d) => ({ itemId: dishId(d.name), quantity: 1 })),
        expectedTotal: DISHES.reduce((sum, d) => sum + d.price, 0),
      });

      // ④ 出品：宫保鸡丁上了，啤酒出餐了没上，甘露在做，莫吉托待做；果盘退掉（小额直接退）
      const kitchen = (await getJson<KitchenBoard>(page, '/api/kitchen')).items.filter((k) => k.tableSessionId === s.id);
      const kid = (name: string) => kitchen.find((k) => k.name === name)!.id;
      for (const action of ['start', 'done', 'serve']) await send(page, 'post', `/api/kitchen/items/${kid(KUNGPAO.name)}/${action}`);
      for (const action of ['start', 'done']) await send(page, 'post', `/api/kitchen/items/${kid(BEER.name)}/${action}`);
      await send(page, 'post', `/api/kitchen/items/${kid(SAGO.name)}/start`);
      const detail = await getJson<TableSessionDetail>(page, `/api/dining/tables/sessions/${s.id}`);
      await send(page, 'post', `/api/dining/tables/lines/${detail.lines.find((l) => l.name === FRUIT.name)!.id}/void`, { reason: 'E2E 客人不要了' });

      // ⑤ 点菜单：抬头桌号与分区、人数；每道菜一个章；合计只算有效的
      const r = await getJson<DiningReceipt>(page, `/api/dining/receipt?session=${s.id}`);
      const lineId = (name: string) => r.orders.flatMap((o) => o.lines).find((l) => l.name === name)!.billLineId;
      // 点菜单在桌台的右栏看（8.3.25 起是新版桌台：选中这一桌，F8「看小票」）
      await page.goto('/crm/dining/tables');
      await page.getByTestId(`tables-tile-${BOX}`).click();
      await expect(page.getByTestId(`tables-tile-${BOX}`)).toHaveAttribute('data-selected', 'true');
      await page.keyboard.press('F8');
      await page
        .getByTestId('ask-panel')
        .getByRole('button', { name: /看小票/ })
        .click();
      const box = page.getByTestId('tables-receipt');
      const receipt = page.getByTestId('dining-receipt');
      await expect(receipt).toBeVisible();
      await expect(page.getByTestId('dining-receipt-title')).toContainText(BOX);
      await expect(page.getByTestId('dining-receipt-title')).toContainText('景观包厢');
      await expect(receipt).toContainText('6 人');
      const expected: [string, string, string][] = [
        [KUNGPAO.name, 'served', '已上'],
        [BEER.name, 'done', '已出餐'],
        [SAGO.name, 'cooking', '制作中'],
        [MOJITO.name, 'waiting', '未上'],
        [FRUIT.name, 'voided', '已退'],
      ];
      for (const [name, state, label] of expected) {
        await expect(page.getByTestId(`dining-receipt-line-${lineId(name)}`)).toHaveAttribute('data-state', state);
        await expect(page.getByTestId(`dining-receipt-state-${lineId(name)}`)).toHaveText(label);
      }
      await expect(page.getByTestId('dining-receipt-waiting')).toHaveText('3');
      await expect(page.getByTestId('dining-receipt-progress')).toContainText('已上 1 / 共 4 份');
      await expect(page.getByTestId('dining-receipt-amount')).toContainText('166.00');
      // 开着不动：厨房把甘露做好、服务员上了，10 秒内自己刷新成「已上」（定时刷新走 useLivePoll）
      for (const action of ['done', 'serve']) await send(page, 'post', `/api/kitchen/items/${kid(SAGO.name)}/${action}`);
      await expect(page.getByTestId(`dining-receipt-state-${lineId(SAGO.name)}`)).toHaveText('已上', { timeout: 25_000 });
      await expect(page.getByTestId('dining-receipt-waiting')).toHaveText('2');
      await expect(page.getByTestId('dining-receipt-progress')).toContainText('已上 2 / 共 4 份');
      // 只看还没上的（右栏栏头的按钮）：已上、已退的收起来；Esc 关掉
      await box.getByRole('button', { name: '只看没上的' }).click();
      await expect(page.getByTestId(`dining-receipt-line-${lineId(KUNGPAO.name)}`)).toHaveCount(0);
      await expect(page.getByTestId(`dining-receipt-line-${lineId(FRUIT.name)}`)).toHaveCount(0);
      await expect(page.getByTestId(`dining-receipt-line-${lineId(MOJITO.name)}`)).toBeVisible();
      await page.getByTestId('tables-input').focus();
      await page.keyboard.press('Escape');
      await expect(receipt).toHaveCount(0);

      // ⑥ 沽清列表按出品口筛是在旧版沽清上测的，8.3.23 随旧版删了（店主 2026-12-03 QM9）；新版沽清按「出品口 · 小类」分组见 frontline-soldout.spec.ts

      // ⑦ 台账：水吧 · 糖水只有甘露；导出带「价目分类」一列（8.1.37：台账按部门收窄，店员看不到，换店主看）
      await relogin(page, 'linlan');
      await page.goto('/crm/dining/ledger');
      const ledger = page.getByTestId('dining-ledger');
      await page.getByTestId('dining-ledger-outlet-water').click();
      await page.getByTestId('dining-ledger-group-糖水').click();
      await expect(ledger.locator('tbody tr').filter({ hasText: SAGO.name }).first()).toContainText('水吧 · 糖水');
      await expect(ledger.locator('tbody tr').filter({ hasText: MOJITO.name })).toHaveCount(0);
      await expect(ledger.locator('tbody tr').filter({ hasText: KUNGPAO.name })).toHaveCount(0);

      // ⑧ 退菜（8.1.15 起并进台账，旧地址跳到台账的「退菜」）：果吧里有退掉的果盘
      await page.goto('/crm/dining/voids');
      await expect(page).toHaveURL(/\/dining\/ledger\?type=voided/);
      await page.getByTestId('dining-ledger-outlet-fruit').click();
      const voidRow = page.getByTestId('dining-ledger').locator('tbody tr').filter({ hasText: FRUIT.name }).first();
      await expect(voidRow).toContainText('果吧');
      await expect(voidRow).toContainText('E2E 客人不要了');
      await page.getByTestId('dining-ledger-outlet-restaurant').click();
      await expect(page.getByTestId('dining-ledger').locator('tbody tr').filter({ hasText: FRUIT.name })).toHaveCount(0);
    } finally {
      await relogin(page, 'linlan');
      await clearTables(page, 'E2E：收尾');
      // 莫吉托放回手作饮料，下次照样改（准备时也会放回）
      const admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
      const station = admin.stations.find((s) => s.name === MOJITO.station);
      if (station && admin.items.some((i) => i.name === MOJITO.name))
        await ensureDish(page.request, { name: MOJITO.name, category: MOJITO.category, price: MOJITO.price, slot: MOJITO.slot, stationId: station.id });
      const res = await page.request.put('/api/admin/dining/rules', { data: { enabled: false, tablesEnabled: false } });
      expect(res.ok(), await res.text()).toBe(true);
      await restoreScreen();
    }
  });
});

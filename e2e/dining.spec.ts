// S5 餐饮第一步浏览器验收：后台建出品档口、把菜挂到档口、开启餐饮 → 限量（接口设）→ 点单页按手牌点菜（限量写剩几份）
// → 厨房开始做、出餐、上菜、退菜（接口，限量份数加回）→ 沽清（接口设）后点单页点不了 → 账单里出品状态对。
// 8.3.23 起旧版沽清、发卡台、收银台删了（店主 2026-12-03 QM9）：限量与沽清改用接口设，账单与结账核对不再在旧版页面上看。
// 8.3.24 起旧版点单、厨房出品删了（QM10）：点单在新版上点；厨房、上菜、退菜用接口（新版各自的用例见 frontline-kitchen / frontline-tablet.spec.ts），
// 口味备注、出品口切换、已点菜品的列表见 frontline-order.spec.ts；服务端的规则见 tests/dining.test.ts。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan、前台 xiaozhou，密码 yuzu2026。
// 专用菜品与档口（E2E 开头）留着下次沿用；结束时关闭餐饮功能、取消沽清，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { DiningAdmin, DiningMenu, KitchenBoard } from '../src/shared/dining';
import { formatYuan } from '../src/shared/money';
import { clickNav } from './nav';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
// 8.1.7：点单页先选一处（餐厅 / 水吧 / 果吧）再点菜；两道菜的点单分类在准备时写明（不靠默认归类）
const DISHES = [
  { name: 'E2E 宫保鸡丁', category: 'E2E 餐饮', price: 4800, station: 'E2E 热菜', outlet: 'restaurant', slot: 'restaurant:餐饮' },
  { name: 'E2E 柠檬茶', category: 'E2E 餐饮', price: 1500, station: 'E2E 水吧', outlet: 'water', slot: 'water:手作饮料' },
] as const;
const [HOT, TEA] = DISHES;

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

async function send(page: Page, method: 'post' | 'put', url: string, data?: unknown) {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return res;
}

const noHorizontalScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

type Line = { id: number; name: string; status: string; source: string; kitchen: { status: string; note: string } | null };

interface BoardTag {
  code: string;
  zone: 'male' | 'female';
  kind: 'normal' | 'vip';
  active: boolean;
  locked: boolean;
  visit: { id: number } | null;
}

/** 店主：专用菜品、档口、菜品的档口都准备好（接口办理），开启餐饮、规则恢复默认 */
async function prepareByApi(page: Page) {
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
    if (!old) admin = (await (await send(page, 'post', '/api/admin/dining/stations', { name })).json()) as DiningAdmin;
    else if (!old.active) admin = (await (await send(page, 'put', `/api/admin/dining/stations/${old.id}`, { name, sortOrder: old.sortOrder, active: true })).json()) as DiningAdmin;
  }
  const items = DISHES.map((d) => ({ id: admin.items.find((i) => i.name === d.name)!.id, stationId: admin.stations.find((s) => s.name === d.station)!.id, slot: d.slot }));
  await send(page, 'put', '/api/admin/dining/items', { items });
  await send(page, 'put', '/api/admin/dining/rules', { enabled: true, trackServed: true, warnMinutes: 15 });
}

test.describe('S5 餐饮', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改规则的流程只在门店电脑尺寸执行一次');
  test.setTimeout(180_000);

  test('后台建档口、挂菜、开启 → 限量 → 点单 → 厨房出餐 → 上菜 → 退菜 → 沽清 → 账单', async ({ page }) => {
    await login(page, 'linlan');
    try {
      // ① 店主：专用菜品（没有就建）；后台「餐饮」里建档口、把菜挂到档口、开启餐饮（规则先恢复默认）
      for (const d of DISHES) {
        const items = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
        const old = items.find((i) => i.name === d.name);
        const body = { name: d.name, category: d.category, price: d.price };
        if (!old) await send(page, 'post', '/api/items', body);
        else if (!old.active) await send(page, 'put', `/api/items/${old.id}`, { ...body, active: true });
      }
      await send(page, 'put', '/api/admin/dining/rules', { trackServed: true, warnMinutes: 15 });
      await page.goto('/admin');
      await page.getByTestId('admin-nav-dining').click();
      await expect(page.getByTestId('dining-rules-card')).toContainText('餐饮功能');
      await page.getByTestId('subnav-stations').click();
      // 8.0.17：后台「餐饮」分成三个页签——餐饮规则、档口与出品、桌台
      let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
      for (const name of new Set(DISHES.map((d) => d.station))) {
        const old = admin.stations.find((s) => s.name === name);
        if (!old) {
          await page.getByTestId('dining-station-new').click();
          await page.getByTestId('dining-station-name').fill(name);
          await page.getByTestId('dining-station-save').click();
          await expect(page.getByTestId(`dining-station-${name}`)).toBeVisible();
        } else if (!old.active) {
          await send(page, 'put', `/api/admin/dining/stations/${old.id}`, { name, sortOrder: old.sortOrder, active: true });
        }
      }
      await page.reload();
      admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
      // 菜品列表只列挂了档口的菜；价目里的其他项目收在「从价目里添加菜品」里，需要技师的项目两处都不列出（店主 2026-10-30）
      const other = admin.items.find((i) => i.stationId === null && !i.technicianRequired && !DISHES.some((d) => d.name === i.name));
      const tech = admin.items.find((i) => i.technicianRequired);
      if (other) await expect(page.getByTestId(`dining-item-${other.name}`)).toHaveCount(0);
      await page.getByTestId('dining-items-add').click();
      await expect(page.getByTestId('dining-items-candidates')).toBeVisible();
      if (other) await expect(page.getByTestId(`dining-item-${other.name}`)).toHaveCount(1);
      if (tech) await expect(page.getByTestId(`dining-item-${tech.name}`)).toHaveCount(0);
      let changed = 0;
      for (const d of DISHES) {
        const station = admin.stations.find((s) => s.name === d.station)!;
        if (admin.items.find((i) => i.name === d.name)!.stationId === station.id) continue;
        // 还没挂档口的菜在「从价目里添加菜品」里，选了档口就移到上面的菜品里
        await page.getByTestId(`dining-item-station-${d.name}`).selectOption({ label: d.station });
        changed += 1;
      }
      if (changed) {
        await page.getByTestId('dining-items-save').click();
        await expect(page.getByText('菜品的出品档口与点单分类已保存')).toBeVisible();
      }
      // 8.1.7：点单分类写明（宫保鸡丁在餐厅，柠檬茶在水吧）
      admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
      await send(page, 'put', '/api/admin/dining/items', { items: DISHES.map((d) => ({ id: admin.items.find((i) => i.name === d.name)!.id, slot: d.slot })) });
      await page.getByTestId('subnav-rules').click();
      const rules = page.getByTestId('dining-rules-card');
      await rules.getByRole('radiogroup', { name: '餐饮功能' }).getByRole('radio', { name: '开启' }).click();
      const save = page.getByTestId('dining-rules-save');
      if (await save.isEnabled()) {
        await save.click();
        await expect(page.getByText('餐饮规则已保存')).toBeVisible();
      }
      await noHorizontalScroll(page);
      await page.request.post('/api/auth/logout');

      // ② 前台：接待一位男宾；主导航有「餐饮」
      await login(page, 'xiaozhou');
      const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
      const tag = board.tags
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit)
        .map((t) => t.code)
        .reverse()[0]!;
      await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 点单客人' }] });
      const visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;
      // ③ 柠檬茶今天限量 2 份（上一轮留下的先取消）。8.3.23 起旧版沽清删了（店主 2026-12-03 QM9）：限量用接口设，新版沽清页见 frontline-soldout.spec.ts
      const teaId = (await getJson<DiningMenu>(page, '/api/dining/menu')).dishes.find((d) => d.name === TEA.name)!.id;
      await send(page, 'put', `/api/kitchen/limits/${teaId}`, { remaining: null });
      await send(page, 'put', `/api/kitchen/limits/${teaId}`, { remaining: 2 });
      const menu0 = await getJson<DiningMenu>(page, '/api/dining/menu');
      const hotId = menu0.dishes.find((d) => d.name === HOT.name)!.id;

      // ④ 点单（8.3.24 起点单是新版、旧版删了，店主 2026-12-03 QM10；键盘的完整流程见 frontline-order.spec.ts）：侧栏「餐饮」落到点单，
      //    敲牌号回车选中客人，搜菜点一下加进这一单（限量的写着剩几份），下单就是挂账
      await page.goto('/crm');
      await clickNav(page, '餐饮');
      await expect(page).toHaveURL(/\/crm\/dining\/order$/);
      await expect(page.getByTestId('order-desk')).toBeVisible();
      await expect(page.getByTestId('order-outlets').getByRole('tab').first()).toBeVisible();
      const input = page.getByTestId('order-input');
      await input.click();
      await page.keyboard.type(tag, { delay: 40 });
      await expect(input).toHaveValue(tag);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('order-target')).toContainText('E2E 点单客人');
      for (const [id, initials] of [
        [hotId, 'e2egbjd'],
        [teaId, 'e2enmc'],
      ] as const) {
        await input.click();
        await page.keyboard.type(initials, { delay: 40 });
        // 敲得快的几个字先当读卡器的头几个字压着（orderDeskCard.ts），放回框里以后再点菜，免得点完又冒出来
        await expect(page.getByTestId('order-input')).toHaveValue(initials);
        await expect(page.getByTestId(`dish-${id}`)).toBeVisible();
        if (id === teaId) await expect(page.getByTestId(`dish-${id}`)).toContainText('剩 2 份');
        await page.getByTestId(`dish-${id}`).click();
      }
      await expect(page.getByTestId('order-go')).toContainText(`下单 2 道 · ${formatYuan(HOT.price + TEA.price)} · 挂手牌 ${tag}`);
      await page.getByTestId('order-go').click();
      await expect(page.getByText(`已下单 2 道，挂到手牌 ${tag}`)).toBeVisible({ timeout: 30_000 });
      let lines = (await getJson<{ lines: Line[] }>(page, `/api/frontdesk/visits/${visitId}`)).lines;
      expect(lines.filter((l) => l.source === 'dining').map((l) => [l.name, l.kitchen?.status])).toEqual([
        [HOT.name, 'queued'],
        [TEA.name, 'queued'],
      ]);
      // 限量扣了一份：点单页（每 10 秒取一次菜单）写剩 1 份
      await input.click();
      await page.keyboard.type('e2enmc', { delay: 40 });
      // 敲得快的几个字先当读卡器的头几个字压着（orderDeskCard.ts），放回框里以后再点菜，免得点完又冒出来
      await expect(page.getByTestId('order-input')).toHaveValue('e2enmc');
      await expect(page.getByTestId(`dish-${teaId}`)).toContainText('剩 1 份', { timeout: 20_000 });
      await page.keyboard.press('Escape');

      // ⑤–⑥ 厨房开始做 → 出餐 → 上菜、柠檬茶退菜（接口；厨房屏、平板上菜的新版见 frontline-kitchen / frontline-tablet.spec.ts）：退菜按原份数加回
      const kitchenOf = async () => (await getJson<KitchenBoard>(page, '/api/kitchen')).items.filter((k) => k.visitId === visitId);
      const hotItem = (await kitchenOf()).find((k) => k.name === HOT.name)!;
      await page.request.post('/api/auth/logout');
      await login(page, 'linlan');
      for (const action of ['start', 'done', 'serve'] as const) await send(page, 'post', `/api/kitchen/items/${hotItem.id}/${action}`, {});
      const teaLine = lines.find((l) => l.name === TEA.name)!;
      await send(page, 'post', `/api/frontdesk/lines/${teaLine.id}/void`, { reason: 'E2E：客人不要了', blame: 'water' });
      expect((await kitchenOf()).map((k) => [k.name, k.status]).sort()).toEqual(
        [
          [HOT.name, 'served'],
          [TEA.name, 'cancelled'],
        ].sort(),
      );
      expect((await getJson<DiningMenu>(page, '/api/dining/menu')).dishes.find((d) => d.id === teaId)!.remaining).toBe(2);

      // ⑦ 沽清（接口设，同 ③）：柠檬茶卖完了，点单页写「已售罄」、点不了；取消后恢复
      await send(page, 'put', `/api/kitchen/limits/${teaId}`, { remaining: 0 });
      await page.goto('/crm/dining/order');
      await expect(page.getByTestId('order-desk')).toBeVisible();
      await page.getByTestId('order-input').click();
      await page.keyboard.type('e2enmc', { delay: 40 });
      // 敲得快的几个字先当读卡器的头几个字压着（orderDeskCard.ts），放回框里以后再点菜，免得点完又冒出来
      await expect(page.getByTestId('order-input')).toHaveValue('e2enmc');
      await expect(page.getByTestId(`dish-${teaId}`)).toBeDisabled({ timeout: 20_000 });
      await expect(page.getByTestId(`dish-${teaId}`)).toContainText('已售罄');
      await send(page, 'put', `/api/kitchen/limits/${teaId}`, { remaining: null });
      await expect(page.getByTestId(`dish-${teaId}`)).toBeEnabled({ timeout: 20_000 });
      await page.keyboard.press('Escape');
      await noHorizontalScroll(page);

      // ⑧ 账单上的出品状态与结账核对原来在旧版发卡台、收银台上看，8.3.23 随旧版删了（店主 2026-12-03 QM9）；
      // 收银台新版明细行写出菜、列出没上齐的菜见 frontline-cashier.spec.ts。这里按接口核对账单
      lines = (await getJson<{ lines: Line[] }>(page, `/api/frontdesk/visits/${visitId}`)).lines;
      expect(lines.filter((l) => l.source === 'dining').map((l) => [l.name, l.status])).toEqual([
        [HOT.name, 'active'],
        [TEA.name, 'voided'],
      ]);
      // 收尾：还在账上的菜退掉，客人撤销离店（不结账、不碰钱箱）
      for (const l of lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E：收尾' });
      await send(page, 'post', `/api/frontdesk/visits/${visitId}/cancel`, { reason: 'E2E：餐饮流程收尾' });
    } finally {
      // 关闭餐饮功能（不影响其他流程）；档口与专用菜品留着，下次沿用
      await page.request.post('/api/auth/logout');
      await login(page, 'linlan');
      const res = await page.request.put('/api/admin/dining/rules', { data: { enabled: false } });
      expect(res.ok(), await res.text()).toBe(true);
    }
  });

  test('点单响应丢失：刷新后顶部仍提醒待确认，到前台按原内容重新提交只生效一次，页面正常', async ({ page }) => {
    await login(page, 'linlan');
    try {
      await prepareByApi(page);
      await page.request.post('/api/auth/logout');
      await login(page, 'xiaozhou');
      const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
      const tag = board.tags
        .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit)
        .map((t) => t.code)
        .reverse()[0]!;
      await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male' }] });
      const visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;
      // 下单请求真实到达服务器并入账，但浏览器收不到响应；查回也先连不上
      await page.route(
        '**/api/dining/orders',
        async (route) => {
          await route.fetch();
          await route.abort('connectionreset');
        },
        { times: 1 },
      );
      await page.route('**/api/frontdesk/ops/*', (route) => route.abort('connectionreset'));
      // 8.1.15 起点单页下单的查回、作废走餐饮的地址（康美部没有前台权限，Codex 审查 f6327a4）：一样先连不上
      await page.route('**/api/dining/ops/*', (route) => route.abort('connectionreset'));
      // 8.3.24 起点单是新版（店主 2026-12-03 QM10）：敲牌号回车选中客人，搜菜点一下加上，点下单
      const hotId = (await getJson<DiningMenu>(page, '/api/dining/menu')).dishes.find((d) => d.name === HOT.name)!.id;
      await page.goto('/crm/dining/order');
      await expect(page.getByTestId('order-desk')).toBeVisible();
      await expect(page.getByTestId('order-outlets').getByRole('tab').first()).toBeVisible();
      const input = page.getByTestId('order-input');
      await input.click();
      await page.keyboard.type(tag, { delay: 40 });
      await expect(input).toHaveValue(tag);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('order-target')).toContainText(tag);
      await input.click();
      await page.keyboard.type('e2egbjd', { delay: 40 });
      // 敲得快的几个字先当读卡器的头几个字压着（orderDeskCard.ts），放回框里以后再点菜，免得点完又冒出来
      await expect(page.getByTestId('order-input')).toHaveValue('e2egbjd');
      await page.getByTestId(`dish-${hotId}`).click();
      await expect(page.getByTestId('cart-0')).toContainText(HOT.name);
      await page.getByTestId('order-go').click();
      const summary = `点单 1 份（手牌 ${tag}）`;
      await expect(page.getByTestId('order-cart').getByTestId('pending-op')).toContainText(summary);
      // 结果待确认时加不了菜（先查回、原样重提或确认作废）
      await input.click();
      await page.keyboard.type('e2egbjd', { delay: 40 });
      // 敲得快的几个字先当读卡器的头几个字压着（orderDeskCard.ts），放回框里以后再点菜，免得点完又冒出来
      await expect(page.getByTestId('order-input')).toHaveValue('e2egbjd');
      await page.getByTestId(`dish-${hotId}`).click();
      await expect(page.getByText('上一笔点单结果待确认').first()).toBeVisible();
      // 刷新后顶部提醒仍在 → 去前台处理 → 按原内容重新提交（同一编号，只生效一次）
      await page.reload();
      const banner = page.getByTestId('frontdesk-pending-banner');
      await expect(banner).toContainText(tag);
      // 8.3.23 起旧版收银台删了（店主 2026-12-03 QM9）：「去处理」到新版收银台（原地址），这张手牌上面就地列着「加项目」这一笔
      await banner.getByRole('button', { name: '去处理' }).click();
      await expect(page).toHaveURL(/\/crm\/cashier\?/);
      const pendingBox = page.getByTestId('desk-pending-bill_post');
      await expect(pendingBox.getByTestId('pending-op')).toContainText(summary);
      await pendingBox.getByTestId('pending-retry').click();
      await expect(page.getByText('「加项目」处理好了')).toBeVisible();
      await expect(pendingBox).toHaveCount(0);
      await expect(banner).toHaveCount(0);
      await page.unroute('**/api/frontdesk/ops/*');
      await page.unroute('**/api/dining/ops/*');
      const lines = (await getJson<{ lines: Line[] }>(page, `/api/frontdesk/visits/${visitId}`)).lines;
      expect(lines.map((l) => [l.name, l.source, l.status, l.kitchen?.status])).toEqual([[HOT.name, 'dining', 'active', 'queued']]);
      await expect(page.getByRole('main')).toContainText(HOT.name);
      // 收尾：退菜、撤销来访
      for (const l of lines) await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E：收尾' });
      await send(page, 'post', `/api/frontdesk/visits/${visitId}/cancel`, { reason: 'E2E：餐饮流程收尾' });
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.request.post('/api/auth/logout');
      await login(page, 'linlan');
      const res = await page.request.put('/api/admin/dining/rules', { data: { enabled: false } });
      expect(res.ok(), await res.text()).toBe(true);
    }
  });
});

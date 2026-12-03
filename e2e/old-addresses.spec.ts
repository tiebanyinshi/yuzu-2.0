// 新老页面合并第 0 步（底座，docs/FRONTLINE_MERGE.md）与换过去的几页（8.3.18 客诉台账、柜况；8.3.19 休闲娱乐、泡池；8.3.20 餐厅入口、沽清、吧台、上菜）；
// 旧版先能在「原地址-old」打开（以后换页时旧版搬去那里），侧栏的权限照原入口拦；餐饮认 <页签>-old，不带页签的落到第一个能用的页签。
// 8.3.23 起旧版删了（店主 2026-12-03 QM9、QM10）：发卡台、收银台、柜况、客诉台账、休闲娱乐、泡池、餐厅入口、沽清的 -old 跳回原地址（查询参数照带）；
// 房态、钟房换到原地址、旧版也删了，/crm/new/* 与 -old 一样跳回原地址。8.3.24 起点单、厨房出品换进餐饮的原页签、旧版删了（QM10），-old 与 /crm/new/* 跳回原地址。
// 不写业务数据；餐饮没开时那一条先开、结束时恢复，技师没开的那几页只核对没被挡回去。只在「门店电脑」跑一次。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

type Me = { permissions: string[]; dining: boolean; technicians: boolean };
const me = async (page: Page) => (await (await page.request.get('/api/auth/me')).json()) as Me;

test.describe('新老页面合并 · 底座：旧版的 -old 地址', () => {
  test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== '门店电脑', '地址与权限，与尺寸无关'));

  test('店长打开合并页的 -old：旧版删了的 8 页跳回原地址（查询参数照带）；发卡台、收银台侧栏只留图标', async ({ page }) => {
    await login(page, 'linlan');
    const m = await me(page);
    // 8.3.23 删了旧版的（QM9、QM10）：-old 跳回原地址、查询参数照带，画的是新版
    const deleted: { orig: string; root: string; needs?: keyof Me }[] = [
      { orig: '/crm/room-center', root: 'room-desk' },
      { orig: '/crm/clockroom', root: 'clock-desk', needs: 'technicians' },
      { orig: '/crm/lockers', root: 'locker-desk' },
      { orig: '/crm/leisure', root: 'leisure-desk' },
      { orig: '/crm/pool', root: 'pool-desk', needs: 'technicians' },
      { orig: '/crm/complaints', root: 'complaints-desk' },
      { orig: '/crm/frontdesk', root: 'issue-desk' },
      { orig: '/crm/cashier', root: 'cashier-desk' },
    ];
    for (const { orig, root, needs } of deleted) {
      await page.goto(`${orig}-old?x=1`);
      await expect(page, orig).toHaveURL(new RegExp(`${orig}\\?x=1$`));
      if (!needs || m[needs]) await expect(page.getByTestId(root), orig).toBeVisible();
    }
    for (const path of ['/crm/frontdesk', '/crm/cashier']) {
      await page.goto(path);
      await expect(page.getByTestId('store-rail'), path).toHaveAttribute('data-icon-only', 'true');
    }
    // 8.3.18 换过去的两页：原地址是新版，/crm/new/* 跳回原地址（查询参数照带）；没换的原地址照旧是旧版
    await page.goto('/crm/lockers');
    await expect(page.getByTestId('locker-desk')).toBeVisible();
    await page.goto('/crm/new/lockers?x=1');
    await expect(page).toHaveURL(/\/crm\/lockers\?x=1$/);
    await page.goto('/crm/new/complaints');
    await expect(page).toHaveURL(/\/crm\/complaints$/);
    await expect(page.getByTestId('complaints-desk')).toBeVisible();
    // 8.3.19 换过去的两页：休闲娱乐、泡池（泡池要开技师）
    await page.goto('/crm/new/leisure');
    await expect(page).toHaveURL(/\/crm\/leisure$/);
    await expect(page.getByTestId('leisure-desk')).toBeVisible();
    await page.goto('/crm/new/pool');
    await expect(page).toHaveURL(/\/crm\/pool$/);
    if (m.technicians) await expect(page.getByTestId('pool-desk')).toBeVisible();
    // 8.3.21 换过去的两页：发卡台、收银台（一起换）；/crm/new/* 带着 v 跳回原地址
    await page.goto('/crm/frontdesk');
    await expect(page.getByTestId('issue-desk')).toBeVisible();
    await page.goto('/crm/new/frontdesk?v=1');
    await expect(page).toHaveURL(/\/crm\/frontdesk(\?|$)/);
    await expect(page.getByTestId('issue-desk')).toBeVisible();
    await page.goto('/crm/new/cashier');
    await expect(page).toHaveURL(/\/crm\/cashier$/);
    await expect(page.getByTestId('cashier-desk')).toBeVisible();
    // 8.3.23 换过去的两页：房态、钟房（一起换，旧版删了）；/crm/new/* 带着查询参数跳回原地址
    await page.goto('/crm/room-center');
    await expect(page.getByTestId('room-desk')).toBeVisible();
    await page.goto('/crm/new/rooms?status=free');
    await expect(page).toHaveURL(/\/crm\/room-center\?status=free$/);
    await expect(page.getByTestId('room-desk')).toBeVisible();
    await page.goto('/crm/new/clockroom?x=1');
    await expect(page).toHaveURL(/\/crm\/clockroom\?x=1$/);
    if (m.technicians) await expect(page.getByTestId('clock-desk')).toBeVisible();
    // 原来的「客房」页（8.1.16 起并进房态中心）带着页签跳到新版房态
    await page.goto('/crm/rooms');
    await expect(page).toHaveURL(/\/crm\/room-center\?tab=/);
    await expect(page.getByTestId('room-desk')).toBeVisible();
  });

  test('餐饮：不带页签落到第一个能用的页签；认 <页签>-old（旧版删了的跳回原地址）；没有旧版可搬的 -old 回到餐饮', async ({ page }) => {
    await login(page, 'linlan');
    // 演示库默认没开餐饮：没开就先开，结束时恢复成开始时的样子
    const before = ((await (await page.request.get('/api/admin/dining')).json()) as { rules: { enabled: boolean } }).rules.enabled;
    const setDining = async (enabled: boolean) => {
      const res = await page.request.put('/api/admin/dining/rules', { data: { enabled } });
      expect(res.ok(), await res.text()).toBe(true);
    };
    if (!before) await setDining(true);
    try {
      await page.goto('/crm/dining');
      await expect(page).toHaveURL(/\/crm\/dining\/order$/);
      await expect(page.getByTestId('order-desk')).toBeVisible();
      // 8.3.23 起沽清的旧版删了（QM9）：-old 跳回原地址，查询参数照带
      await page.goto('/crm/dining/limits-old?x=1');
      await expect(page).toHaveURL(/\/crm\/dining\/limits\?x=1$/);
      await expect(page.getByTestId('dining-tab-limits')).toHaveAttribute('aria-selected', 'true');
      // 点别的页签去那个页签的原地址
      await page.getByTestId('dining-tab-kitchen').click();
      await expect(page).toHaveURL(/\/crm\/dining\/kitchen$/);
      await expect(page.getByTestId('kitchen-desk')).toBeVisible();
      await page.goto('/crm/dining/pickup-old');
      await expect(page).toHaveURL(/\/crm\/dining\/order$/);
      // 侧栏「餐饮」（补地址）落到点单
      await page.getByTestId('dining-tab-kitchen').click();
      await page.getByTestId('nav-domain-dining').locator('a[href="/crm/dining"]').first().click();
      await expect(page).toHaveURL(/\/crm\/dining\/order$/);
      await expect(page.getByTestId('order-desk')).toBeVisible();

      // 8.3.20 餐饮第 1 步：餐厅入口、沽清换成新版（8.3.23 起旧版删了，-old 跳回原地址）；吧台、上菜是新页签（没有 -old）；取餐叫号不动
      // 8.3.24 第 2、3 步：点单、厨房出品换成新版、旧版删了（QM10）
      const views: [string, RegExp, string][] = [
        ['/crm/dining/order', /\/crm\/dining\/order$/, 'order-desk'],
        ['/crm/dining/order-old?x=1', /\/crm\/dining\/order\?x=1$/, 'order-desk'],
        ['/crm/dining/kitchen', /\/crm\/dining\/kitchen$/, 'kitchen-desk'],
        ['/crm/dining/kitchen-old', /\/crm\/dining\/kitchen$/, 'kitchen-desk'],
        ['/crm/dining/entry', /\/crm\/dining\/entry$/, 'mealgate-desk'],
        ['/crm/dining/entry-old', /\/crm\/dining\/entry$/, 'mealgate-desk'],
        ['/crm/dining/limits', /\/crm\/dining\/limits$/, 'soldout-desk'],
        ['/crm/dining/limits-old', /\/crm\/dining\/limits$/, 'soldout-desk'],
        ['/crm/dining/bar', /\/crm\/dining\/bar$/, 'bar-desk'],
        ['/crm/dining/serve', /\/crm\/dining\/serve$/, 'tablet-desk'],
        // 原来的 /crm/new/* 跳到页签上（查询参数照带）
        ['/crm/new/mealgate', /\/crm\/dining\/entry$/, 'mealgate-desk'],
        ['/crm/new/soldout?x=1', /\/crm\/dining\/limits\?x=1$/, 'soldout-desk'],
        ['/crm/new/bar', /\/crm\/dining\/bar$/, 'bar-desk'],
        ['/crm/new/tablet', /\/crm\/dining\/serve$/, 'tablet-desk'],
        ['/crm/new/order?x=1', /\/crm\/dining\/order\?x=1$/, 'order-desk'],
        ['/crm/new/kitchen', /\/crm\/dining\/kitchen$/, 'kitchen-desk'],
      ];
      for (const [path, url, root] of views) {
        await page.goto(path);
        await expect(page, path).toHaveURL(url);
        await expect(page.getByTestId(root), path).toBeVisible();
      }
      // 新版画在餐饮的页签行下面：页签行在、当前页签亮着；新版有自己的页头，餐饮的页头不画
      await expect(page.getByTestId('dining-tab-kitchen')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('dining-tab-bar')).toBeVisible();
      await page.getByTestId('dining-tab-pickup').click();
      await expect(page).toHaveURL(/\/crm\/dining\/pickup$/);
      await expect(page.getByTestId('bar-desk')).toHaveCount(0);
      // 吧台、上菜生来就是新版，没有 -old：回到餐饮
      for (const path of ['/crm/dining/bar-old', '/crm/dining/serve-old']) {
        await page.goto(path);
        await expect(page, path).toHaveURL(/\/crm\/dining\/order$/);
      }
    } finally {
      if (!before) await setDining(false);
    }
  });

  test('没有权限的账号打开 -old 被挡回去（照原入口的权限；旧版删了的先跳回原地址，在原地址被挡）', async ({ page }) => {
    // 物资经办：没有前台、技师、客诉的权限
    const res = await page.request.post('/api/auth/login', { data: { username: 'lixiao', password: PASSWORD } });
    expect(res.ok(), await res.text()).toBe(true);
    const perms = ((await res.json()) as { permissions: string[] }).permissions;
    test.skip(
      ['frontdesk.read', 'technician.dispatch', 'frontdesk.complaints'].some((p) => perms.includes(p)),
      '演示账号 lixiao 的权限和预期的不一样（应该没有前台、技师、客诉）',
    );
    for (const path of ['/crm/frontdesk-old', '/crm/cashier-old', '/crm/lockers-old', '/crm/complaints-old', '/crm/clockroom-old', '/crm/pool-old', '/crm/clockroom', '/crm/new/clockroom']) {
      await page.goto(path);
      await expect(page, path).not.toHaveURL(/\/crm\/(new\/)?(frontdesk|cashier|lockers|complaints|clockroom|pool)(-old)?(\?|$)/);
    }
    await expect(page.getByTestId('locker-desk')).toHaveCount(0);
    await expect(page.getByTestId('issue-desk')).toHaveCount(0);
    await expect(page.getByTestId('clock-desk')).toHaveCount(0);
  });
});

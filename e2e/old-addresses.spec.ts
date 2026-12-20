// 新老页面合并第 0 步（底座，docs/FRONTLINE_MERGE.md）与换过去的几页（8.3.18 客诉台账、柜况；8.3.19 休闲娱乐、泡池；8.3.20 餐厅入口、沽清、吧台、上菜；
// 8.3.21 发卡台、收银台；8.3.23 房态、钟房；8.3.24 点单、厨房出品；8.3.25 桌台）。换过去的旧版都删了（店主 2026-12-03 QM9、QM10），8.3.25 收掉「原地址-old」那一套：
// 不管哪一页，「原地址-old」与 /crm/dining/<页签>-old 都跳回原地址（一条规则，查询参数照带）。
// /crm/new/* 跳回原地址（站内通知、书签里还有）；餐饮不带页签的落到第一个能用的页签。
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

test.describe('新老页面合并 · 底座：-old 地址跳回原地址', () => {
  test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== '门店电脑', '地址与权限，与尺寸无关'));

  test('店长打开合并页的 -old：都跳回原地址（查询参数照带）、画新版；发卡台、收银台侧栏只留图标', async ({ page }) => {
    await login(page, 'linlan');
    const m = await me(page);
    const pages: { orig: string; root: string; needs?: keyof Me }[] = [
      { orig: '/crm/leisure', root: 'leisure-desk' },
      { orig: '/crm/pool', root: 'pool-desk', needs: 'technicians' },
      { orig: '/crm/complaints', root: 'complaints-desk' },
      { orig: '/crm/frontdesk', root: 'issue-desk' },
      { orig: '/crm/cashier', root: 'cashier-desk' },
      // 8.3.23 换过去的两页（一起换，旧版删了）
      { orig: '/crm/room-center', root: 'room-desk' },
      { orig: '/crm/clockroom', root: 'clock-desk', needs: 'technicians' },
    ];
    for (const { orig, root, needs } of pages) {
      await page.goto(`${orig}-old?x=1#a`);
      await expect(page, orig).toHaveURL(new RegExp(`${orig}\\?x=1#a$`));
      if (!needs || m[needs]) await expect(page.getByTestId(root), orig).toBeVisible();
    }
    for (const path of ['/crm/frontdesk', '/crm/cashier']) {
      await page.goto(path);
      await expect(page.getByTestId('store-rail'), path).toHaveAttribute('data-icon-only', 'true');
    }
    // 收银台抢救（店主 2026-12-05）：从收银台点侧栏「预约」，侧栏照旧只留图标（原来展开成旧样子）；别的组的页不受影响
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '预约', exact: true }).click();
    await expect(page).toHaveURL(/\/crm\/bookings$/);
    // 等预约页画出来再量（地址先变、页面后到，早量量到的还是收银台的侧栏）
    await expect(page.getByTestId('bookings')).toBeVisible();
    await expect(page.getByTestId('store-rail')).toHaveAttribute('data-icon-only', 'true');
    await page.goto('/crm/ledger');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByTestId('store-rail')).not.toHaveAttribute('data-icon-only', 'true');
    // 不是 -old 的照常：收银申请不被当成收银台的旧版
    await page.goto('/crm/cashier-requests');
    await expect(page).toHaveURL(/\/crm\/cashier-requests$/);
    // 柜况 8.3.36（I10）起是发卡台的「柜况」页签：原地址、-old、/crm/new/lockers 都跳过去（别的查询参数与 # 照带）
    await page.goto('/crm/lockers');
    await expect(page).toHaveURL(/\/crm\/frontdesk\?tab=tags$/);
    await expect(page.getByTestId('locker-desk')).toBeVisible();
    await page.goto('/crm/new/lockers?x=1');
    await expect(page).toHaveURL(/\/crm\/frontdesk\?x=1&tab=tags$/);
    await page.goto('/crm/lockers-old?x=1#a');
    await expect(page).toHaveURL(/\/crm\/frontdesk\?x=1&tab=tags#a$/);
    await expect(page.getByTestId('locker-desk')).toBeVisible();
    // 8.3.18 换过去的另一页：原地址是新版，/crm/new/* 跳回原地址（查询参数照带）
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

  test('没登录打开 -old：先跳回原地址再去登录，登录后回到原地址（查询参数照带）', async ({ page }) => {
    await page.goto('/crm/complaints-old?x=1');
    await expect(page).toHaveURL(/\/login$/);
    await page.fill('#username', 'linlan');
    await page.fill('#password', PASSWORD);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page).toHaveURL(/\/crm\/complaints\?x=1$/, { timeout: 30_000 });
    await expect(page.getByTestId('complaints-desk')).toBeVisible();
  });

  test('餐饮：不带页签落到第一个能用的页签；每个页签的 <页签>-old 跳回那个页签（查询参数照带）；/crm/new/* 跳到页签上', async ({ page }) => {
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
      // 点别的页签去那个页签的原地址
      await page.getByTestId('dining-tab-kitchen').click();
      await expect(page).toHaveURL(/\/crm\/dining\/kitchen$/);
      await expect(page.getByTestId('kitchen-desk')).toBeVisible();
      // 侧栏「餐饮」（补地址）落到点单
      await page.getByTestId('nav-domain-dining').locator('a[href="/crm/dining"]').first().click();
      await expect(page).toHaveURL(/\/crm\/dining\/order$/);
      await expect(page.getByTestId('order-desk')).toBeVisible();

      // 8.3.20 餐厅入口、沽清，8.3.24 点单、厨房出品，8.3.25 桌台换成新版、旧版删了；吧台、上菜生来就是新版；取餐叫号不动
      const views: [string, RegExp, string][] = [
        ['/crm/dining/order', /\/crm\/dining\/order$/, 'order-desk'],
        ['/crm/dining/order-old?x=1', /\/crm\/dining\/order\?x=1$/, 'order-desk'],
        ['/crm/dining/tables', /\/crm\/dining\/tables$/, 'tables-desk'],
        ['/crm/dining/tables-old?resume=table_open&t=1', /\/crm\/dining\/tables\?resume=table_open&t=1$/, 'tables-desk'],
        ['/crm/dining/kitchen', /\/crm\/dining\/kitchen$/, 'kitchen-desk'],
        ['/crm/dining/kitchen-old', /\/crm\/dining\/kitchen$/, 'kitchen-desk'],
        ['/crm/dining/entry', /\/crm\/dining\/entry$/, 'mealgate-desk'],
        ['/crm/dining/entry-old', /\/crm\/dining\/entry$/, 'mealgate-desk'],
        ['/crm/dining/limits', /\/crm\/dining\/limits$/, 'soldout-desk'],
        ['/crm/dining/limits-old?x=1', /\/crm\/dining\/limits\?x=1$/, 'soldout-desk'],
        ['/crm/dining/bar', /\/crm\/dining\/bar$/, 'bar-desk'],
        ['/crm/dining/bar-old', /\/crm\/dining\/bar$/, 'bar-desk'],
        ['/crm/dining/serve', /\/crm\/dining\/serve$/, 'tablet-desk'],
        ['/crm/dining/serve-old', /\/crm\/dining\/serve$/, 'tablet-desk'],
        // 原来的 /crm/new/* 跳到页签上（查询参数照带）
        ['/crm/new/mealgate', /\/crm\/dining\/entry$/, 'mealgate-desk'],
        ['/crm/new/soldout?x=1', /\/crm\/dining\/limits\?x=1$/, 'soldout-desk'],
        ['/crm/new/bar', /\/crm\/dining\/bar$/, 'bar-desk'],
        ['/crm/new/tablet', /\/crm\/dining\/serve$/, 'tablet-desk'],
        ['/crm/new/order?x=1', /\/crm\/dining\/order\?x=1$/, 'order-desk'],
        ['/crm/new/kitchen', /\/crm\/dining\/kitchen$/, 'kitchen-desk'],
        ['/crm/new/tables?x=1', /\/crm\/dining\/tables\?x=1$/, 'tables-desk'],
      ];
      for (const [path, url, root] of views) {
        await page.goto(path);
        await expect(page, path).toHaveURL(url);
        await expect(page.getByTestId(root), path).toBeVisible();
      }
      // 新版画在餐饮的页签行下面：页签行在、当前页签亮着；新版有自己的页头，餐饮的页头不画
      await expect(page.getByTestId('dining-tab-tables')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('dining-new-tables')).toBeVisible();
      await expect(page.getByTestId('dining-tab-bar')).toBeVisible();
      // 水吧功能变更需求第 1 条：「取餐叫号」页签删了，原地址跳到吧台的待取餐页（叫号屏在那一页顶上）
      await expect(page.getByTestId('dining-tab-pickup')).toHaveCount(0);
      await page.goto('/crm/dining/pickup');
      await expect(page).toHaveURL(/\/crm\/dining\/bar\?view=ready$/);
      await expect(page.getByTestId('bar-col-ready')).toBeVisible();
      // -old 照样去掉 -old（一条规则，不按页登记），再跳到待取餐页
      await page.goto('/crm/dining/pickup-old');
      await expect(page).toHaveURL(/\/crm\/dining\/bar\?view=ready$/);
    } finally {
      if (!before) await setDining(false);
    }
  });

  test('没有权限的账号打开 -old 被挡回去（先跳回原地址，在原地址照入口的权限挡）', async ({ page }) => {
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

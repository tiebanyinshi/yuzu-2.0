// 8.1.3 网络波动防护（docs/RESILIENCE_V813.md 第 3.2–3.6 节）：断网提示与恢复、断网时提交不发出去、
// 系统忙自动重发、页面代码下载失败自动再试、页面出错不白屏并报给服务器、系统更新提示、「网络与同步」页。
// 依赖演示数据（店主 linlan，密码 yuzu2026）；只在门店电脑这一组跑（只看行为，与尺寸无关）。
import { expect, test, type Page } from '@playwright/test';
import { relaxRechargeMinimum } from './membership';
import { swipe } from './card-reader';
import { ensureShift } from './shift';
import { clickNav } from './nav';
import { passPortal } from './portal';

relaxRechargeMinimum();
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== '门店电脑', '会写数据、只看行为的流程只在门店电脑这一组跑');
});

const PASSWORD = 'yuzu2026';

async function login(page: Page, username = 'linlan') {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('heading', { name: '会员工作台' })).toBeVisible({ timeout: 30_000 });
}

const memberOptions = (page: Page) => page.getByRole('listbox', { name: '会员列表' }).getByRole('option');

async function openMember(page: Page, query: string) {
  await page.getByLabel('搜索会员').fill(query);
  await expect(memberOptions(page).first()).toContainText(query);
  await memberOptions(page).filter({ hasText: query }).first().click();
  await expect(page.getByText('可用余额').first()).toBeVisible();
}

async function availableCents(page: Page): Promise<number> {
  const text = await page.locator('main').getByText('可用余额').locator('xpath=following-sibling::*[1]').innerText();
  return Math.round(Number(text.replace(/[^\d.]/g, '')) * 100);
}

const banner = (page: Page, state: 'offline' | 'recovered' | 'updated') => page.locator(`[data-testid="network-banner"][data-state="${state}"]`);

test('断网：60 秒内静默不弹顶部红条，持续满 60 秒后提示数据截至几点；「网络与同步」实时看得到；恢复后提示已刷新', async ({ page, context }) => {
  await page.clock.install();
  await login(page);
  let failedPings = 0;
  const countPingFail = (r: { url: () => string }) => {
    if (r.url().endsWith('/api/ping')) failedPings += 1;
  };
  page.on('requestfailed', countPingFail);
  await context.setOffline(true);
  // 推进 5 秒让第 2 次探活发出并落定 offline 状态，此时持续断连刚满 0 秒，顶部不弹红条
  await page.clock.fastForward('00:05');
  await expect.poll(() => failedPings, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  page.off('requestfailed', countPingFail);
  await expect(banner(page, 'offline')).toHaveCount(0);
  // 再推进 30 秒：持续断连未满 60 秒，仍保持静默不打扰
  await page.clock.fastForward('00:30');
  await expect(banner(page, 'offline')).toHaveCount(0);
  // 再推进 35 秒（累计离线满 65 秒）：触发持续断网提示条
  await page.clock.fastForward('00:35');
  await expect(banner(page, 'offline')).toBeVisible({ timeout: 15_000 });
  await expect(banner(page, 'offline')).toContainText('页面上的数据截至');
  await expect(banner(page, 'offline')).toContainText('现在提交不会发出去');
  // 断网时在页面里打开「网络与同步」（不重新加载）
  await page.getByTestId('network-open').click();
  await expect(page.getByTestId('network-page')).toBeVisible();
  await expect(page.getByTestId('network-state')).toHaveText('连不上服务器');
  await expect(page.getByTestId('network-problems')).toContainText('连不上服务器');
  await expect(page.getByTestId('network-banner')).toHaveCount(0); // 这一页自己写着，不再盖一条
  await context.setOffline(false);
  await page.clock.fastForward('00:05');
  await expect(page.getByTestId('network-state')).toHaveText('连接正常', { timeout: 20_000 });
  await expect(page.getByTestId('network-problems')).toContainText('网络恢复了');
  // 回到工作台：恢复的提示几秒后收起
  await page.goBack();
  await expect(page.getByRole('heading', { name: '会员工作台' })).toBeVisible();
  await page.clock.fastForward('00:05');
  await expect(page.getByTestId('network-banner')).toHaveCount(0, { timeout: 10_000 });
});

test('断网以前发出去的那次检查，断网以后才成功回来：照样很快判定断网（不等 60 秒的心跳）', async ({ page, context }) => {
  await login(page);
  await page.goto('/network');
  await expect(page.getByTestId('network-state')).toHaveText('连接正常');
  const held: { release?: () => Promise<void> } = {};
  let offline = false;
  await page.route('**/api/ping', async (route) => {
    if (held.release) {
      return offline ? route.abort('internetdisconnected') : route.continue();
    }
    const res = await route.fetch(); // 服务器回了，先扣在路上
    const body = await res.text();
    held.release = () => route.fulfill({ status: 200, contentType: 'application/json', body });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); // 让页面现在检查一次
  await expect.poll(() => held.release !== undefined).toBe(true);
  offline = true;
  await context.setOffline(true);
  await held.release!(); // 断网以前发出去的那一次，这时才成功回来
  await page.unroute('**/api/ping');
  await expect(page.getByTestId('network-state')).toHaveText('连不上服务器', { timeout: 15_000 });
  await context.setOffline(false);
  await expect(page.getByTestId('network-state')).toHaveText('连接正常', { timeout: 20_000 });
});

async function confirmCashPage(page: Page) {
  await page.getByRole('button', { name: /^充值(\s|$)/ }).click();
  await page.getByRole('button', { name: /轻享 300/ }).click();
  await page.getByRole('button', { name: '现金' }).click();
  await page.getByRole('button', { name: '下一步：核对收款' }).click();
  await page.getByText('我已核实').click();
}

test.describe('升级保护', () => {
  test.use({ hasTouch: true });

  test('首次打开就收到升级通知，版本已变且页面空闲也不自动刷新', async ({ page }) => {
    await page.clock.install();
    const normal = await (await page.request.get('/api/ping')).json();
    await page.route('**/api/ping', (route) => route.fulfill({ json: { ...normal, client: '/assets/index-new.js', upgradeRemainingMs: 240_000 } }));
    await page.goto('/login');
    const screen = page.getByTestId('upgrade-screen');
    await expect(screen).toBeVisible();
    const navigations: string[] = [];
    page.on('request', (r) => {
      if (r.isNavigationRequest()) navigations.push(r.url());
    });
    await page.clock.fastForward('02:30');
    await expect(screen).toBeVisible();
    await page.unroute('**/api/ping');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(screen).toHaveCount(0);
    await expect(page.locator('#username')).toBeEditable();
    expect(navigations).toEqual([]);
  });

  test('升级中禁止操作，恢复后断网时点「确认入账」：这笔没发出去、不进「结果待确认」，填的内容还在；恢复后同一笔照常入账、只入账一次', async ({ page, context }) => {
    await login(page);
    await ensureShift(page);
    await openMember(page, '周以安');
    const before = await availableCents(page);
    const sent: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/api/recharges') && r.method() === 'POST') sent.push(r.url());
    });
    await confirmCashPage(page);

    await test.step('切回页面收到升级通知，停服时封住已开的确认窗与扫码，正常心跳恢复原操作', async () => {
      const confirm = page.getByRole('button', { name: /确认入账/ });
      await expect(confirm).toBeEnabled();
      await confirm.focus();
      const box = (await confirm.boundingBox())!;
      const normal = await (await page.request.get('/api/ping')).json();
      let stopped = false;
      await page.route('**/api/ping', (route) => (stopped ? route.fulfill({ status: 502 }) : route.fulfill({ json: { ...normal, upgradeRemainingMs: 60_000 } })));
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      const screen = page.getByTestId('upgrade-screen');
      await expect(screen).toHaveText('系统正在升级中');
      await expect(screen).toBeVisible();
      await expect(page.getByTestId('network-banner')).toHaveCount(0);
      stopped = true;
      const check = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
      for (let i = 0; i < 2; i++) {
        await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/ping') && r.status() === 502), check()]);
      }
      await page.keyboard.press('Escape');
      await swipe(page, '1234567890');
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await expect(screen).toBeVisible();
      await expect(page.getByTestId('network-banner')).toHaveCount(0);
      await page.unroute('**/api/ping');
      await check();
      await expect(screen).toHaveCount(0);
      await expect(confirm).toBeEnabled();
      await expect(confirm).toBeFocused();
      await expect(page.getByTestId('network-banner')).toHaveCount(0);
      expect(sent).toHaveLength(0);
    });

    let failedPings = 0;
    const countPingFail = (r: { url: () => string }) => {
      if (r.url().endsWith('/api/ping')) failedPings += 1;
    };
    page.on('requestfailed', countPingFail);
    await context.setOffline(true);
    // 等待连续 2 次 /api/ping 失败使内部状态进入 offline；60 秒内不弹顶部红条
    await expect.poll(() => failedPings, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    page.off('requestfailed', countPingFail);
    await expect(banner(page, 'offline')).toHaveCount(0);
    await page.getByRole('button', { name: /确认入账/ }).click();
    await expect(page.getByTestId('action-failure-dialog')).toBeVisible();
    await expect(page.getByTestId('action-failure-dialog')).toContainText('充值未成功（没有发出去）');
    await expect(page.getByText(/这次没有发出去/).first()).toBeVisible();
    expect(sent).toHaveLength(0);
    await expect(page.getByText(/笔操作结果待确认/)).toHaveCount(0);
    await expect(page.getByText('结果待确认')).toHaveCount(0);
    await page.getByTestId('action-failure-dismiss').click();
    await expect(page.getByTestId('action-failure-dialog')).toHaveCount(0);

    const pingBack = page.waitForResponse((r) => r.url().endsWith('/api/ping') && r.status() === 200, { timeout: 20_000 });
    await context.setOffline(false);
    await pingBack;
    const res = page.waitForResponse((r) => r.url().endsWith('/api/recharges') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /确认入账/ }).click();
    const bonus = ((await (await res).json()) as { recharge: { bonusAmount: number } }).recharge.bonusAmount;
    await expect(page.getByText('充值已入账')).toBeVisible();
    expect(sent).toHaveLength(1);
    await page.getByRole('button', { name: '完成' }).click();
    await expect.poll(() => availableCents(page)).toBe(before + 30000 + bonus);
  });
});

test('系统忙（等锁超时）：页面原样自动重发，员工不用再点；只入账一次', async ({ page }) => {
  await login(page);
  await ensureShift(page);
  await openMember(page, '陈一禾');
  const before = await availableCents(page);
  const bodies: string[] = [];
  await page.route('**/api/recharges', async (route) => {
    bodies.push(route.request().postData() ?? '');
    if (bodies.length === 1) {
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'BUSY', message: '该会员正在被其他终端操作，本次未生效，请稍后重试' } }) });
      return;
    }
    await route.continue();
  });
  await confirmCashPage(page);
  const res = page.waitForResponse((r) => r.url().endsWith('/api/recharges') && r.status() === 200);
  await page.getByRole('button', { name: /确认入账/ }).click();
  const bonus = ((await (await res).json()) as { recharge: { bonusAmount: number } }).recharge.bonusAmount;
  await expect(page.getByText('充值已入账')).toBeVisible();
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]); // 同一个操作编号、同样的内容
  await page.unroute('**/api/recharges');
  await page.getByRole('button', { name: '完成' }).click();
  await expect.poll(() => availableCents(page)).toBe(before + 30000 + bonus);
  // 「网络与同步」里记着这次自动重发（头像菜单 2026-11-24 起在门户页顶栏）
  await page.getByTestId('portal-back').click();
  await page.getByTestId('user-menu').click();
  await page.getByTestId('user-menu-network').click();
  await expect(page.getByTestId('network-problems')).toContainText('秒后自动重发');
});

test('页面代码第一次没下载下来：再导入一次；浏览器记住了失败就在连得上时重新加载这一页，照常打开', async ({ page }) => {
  await login(page);
  let tries = 0;
  await page.route('**/assets/ClockDeskPage-*.js', async (route) => {
    tries += 1;
    if (tries === 1) await route.abort('connectionreset');
    else await route.continue();
  });
  await page.goto('/crm/clockroom');
  await expect(page.getByRole('heading', { name: '钟房' }).first()).toBeVisible({ timeout: 20_000 });
  expect(tries).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId('page-load-failed')).toHaveCount(0);
  await expect(page.getByTestId('page-error')).toHaveCount(0);
});

test('页面代码一直下载不下来，心跳短暂失败后只自动重新加载一次，之后给「重新加载」按钮', async ({ page }) => {
  await login(page);
  let tries = 0;
  // 代码下载失败后，第一次探测也失败。下一次连通就要恢复，不等第二次失败才算断网。
  let missed = false;
  await page.route('**/api/ping', (route) => {
    if (!tries || missed) return route.continue();
    missed = true;
    return route.fulfill({ status: 502 });
  });
  let loads = 0; // 钟房这一页的整页加载：打开那一次 + 自动重新加载
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame() && new URL(r.url()).pathname === '/crm/clockroom') loads += 1;
  });
  await page.route('**/assets/ClockDeskPage-*.js', async (route) => {
    tries += 1;
    await route.abort('connectionreset');
  });
  await page.goto('/crm/clockroom');
  await expect(page.getByTestId('page-load-failed')).toBeVisible({ timeout: 20_000 });
  expect(missed).toBe(true);
  const seen = { tries, loads };
  await page.waitForTimeout(2_500);
  expect(loads).toBe(2); // 打开 + 只自动重新加载一次
  // 每次加载最多下载两次（第一次 + 1 秒后再导入）。浏览器记住失败的下载时，再导入不去取，一共 2 次（Chromium 153）；
  // 不记住的再导入会重新去取，一共 4 次（8.1.4 验收用的 Chromium 156）。两种都对，这里不认死次数。
  expect(tries).toBeGreaterThanOrEqual(2);
  expect(tries).toBeLessThanOrEqual(4);
  expect({ tries, loads }).toEqual(seen); // 给了按钮以后不再下载、不再刷新
  await expect(page.getByTestId('page-load-failed')).toBeVisible();
});

test('页面出错：只换掉这一块（导航还能用）、报给服务器；店主在「网络与同步」里看得到；换一页就好', async ({ page }) => {
  await login(page);
  await page.route('**/assets/ClockDeskPage-*.js', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: "export function ClockDeskPage() { throw new Error('e2e：故意让这一页出错'); }" }),
  );
  const reported = page.waitForRequest((r) => r.url().endsWith('/api/client-errors') && r.method() === 'POST');
  await page.goto('/crm/clockroom');
  await expect(page.getByTestId('page-error')).toBeVisible();
  await expect(page.getByTestId('page-error')).toContainText('这一块出了点问题');
  const body = JSON.parse((await reported).postData() ?? '{}') as { kind: string; message: string; path: string };
  expect(body).toMatchObject({ kind: 'render', path: '/crm/clockroom' });
  expect(body.message).toContain('故意让这一页出错');
  // 导航还在，换一页就恢复
  await clickNav(page, '会员');
  await expect(page.getByRole('heading', { name: '会员工作台' })).toBeVisible();
  await expect(page.getByTestId('page-error')).toHaveCount(0);
  await page.goto('/network');
  await expect(page.getByTestId('network-store-errors')).toContainText('故意让这一页出错');
});

async function announceUpdate(page: Page) {
  await page.route('**/api/ping', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), version: '9.9.9', client: '/assets/index-e2e-new.js' } });
  });
}

test('系统更新了：提示会自动换成新版、也可以现在刷新，可以先「稍后」', async ({ page }) => {
  await login(page);
  await announceUpdate(page);
  await page.getByTestId('portal-back').click();
  await page.getByTestId('user-menu').click();
  await page.getByTestId('user-menu-network').click();
  await page.getByTestId('network-check').click();
  await expect(page.getByText('更新前打开的旧页面')).toBeVisible();
  await page.goBack();
  await expect(banner(page, 'updated')).toBeVisible();
  await expect(banner(page, 'updated')).toContainText('9.9.9');
  await banner(page, 'updated').getByRole('button', { name: '稍后' }).click();
  await expect(page.getByTestId('network-banner')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});

// 店主 2026-12-20「不要每次更新还要人手动点」（lib/autoRefresh.ts，docs/STORE_APPS.md 第 5 节）：
// 系统更新后页面空闲两分钟自己刷新；敲过字还留着内容的输入框在、光标在输入框里时不刷；同一个新入口只自动刷一次（还是旧页就不再刷）。
test('系统更新了：空闲两分钟自动刷新，有没提交的内容时不刷，只刷一次', async ({ page }) => {
  await page.clock.install();
  await login(page);
  await announceUpdate(page);
  // 先整页打开钟房，再在页面里换到会员工作台（不整页加载）：自动刷新开始看的是钟房这一页
  await page.goto('/crm/clockroom');
  await expect(page.getByRole('heading', { name: '钟房' }).first()).toBeVisible({ timeout: 20_000 });
  await clickNav(page, '会员');
  await expect(page.getByRole('heading', { name: '会员工作台' })).toBeVisible({ timeout: 20_000 });
  // #1119：从浏览器端数主文档请求，旧页面销毁时不轮询它的执行环境。
  const memberUrl = page.url();
  const documents: string[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
  });
  await page.evaluate(() => ((window as unknown as { __beforeReload: number }).__beforeReload = 1));
  const marker = () => page.evaluate(() => (window as unknown as { __beforeReload?: number }).__beforeReload ?? 0);
  // 搜索框里敲了字、还留着，而且是在发现更新以前、换了页面以后敲的（PR #901 审查 P1：发现更新时按换过页面把这一页的也清掉了）：等多久都不刷
  await page.getByLabel('搜索会员').fill('还没提交的字');
  await page.getByLabel('搜索会员').blur();
  // 页面开着时每 60 秒问一次服务器（lib/connection.ts），这一次就知道更新了
  await page.clock.fastForward('01:05');
  await expect(banner(page, 'updated')).toBeVisible({ timeout: 15_000 });
  await expect(banner(page, 'updated')).toContainText('空闲时会自动换成新版');
  await page.clock.fastForward('03:00');
  await page.clock.fastForward('00:20');
  expect(await marker()).toBe(1);
  expect(documents).toEqual([]);

  // 清空以后、没人碰满两分钟：自己刷新
  await page.getByLabel('搜索会员').fill('');
  await page.getByLabel('搜索会员').blur();
  // 刷新由时钟触发，先监听再推进。即使地址不变也要等新文档提交，再检查页面与原标记。
  await Promise.all([page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame() && frame.url() === memberUrl, timeout: 15_000 }), page.clock.fastForward('03:20')]);
  await expect(page.getByRole('heading', { name: '会员工作台' })).toBeVisible({ timeout: 30_000 });
  expect(documents).toEqual([memberUrl]);
  expect(await marker()).toBe(0);

  // 刷新以后服务器还说是那个新入口（例如缓存给回了旧页）：提示照旧在，不再自动刷
  await page.evaluate(() => ((window as unknown as { __beforeReload: number }).__beforeReload = 2));
  await page.clock.fastForward('01:10');
  await expect(banner(page, 'updated')).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('搜索会员').blur();
  await page.clock.fastForward('03:00');
  await page.clock.fastForward('00:20');
  expect(await marker()).toBe(2);
  expect(documents).toEqual([memberUrl]);
  // 快进时钟会再发心跳。先停止拦截并等最后一份响应读完，再让测试关闭页面。
  await page.unrouteAll({ behavior: 'wait' });
});

// #649：页面上的钟点按门店时区显示（docs/CONVENTIONS.md 第 7 节），这台设备的时区设成纽约也一样。
// 「网络与同步」页的「几点起在跑」原来不写 timeZone，按设备时区显示，差 13 个小时。
test.describe('设备时区不是门店时区', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('「网络与同步」页的钟点照门店时区显示，不照这台设备的时区', async ({ page }) => {
    await login(page);
    const ping = (await (await page.request.get('/api/ping')).json()) as { timezone: string };
    const runtime = (await (await page.request.get('/api/admin/runtime')).json()) as { startedAt: string };
    const shown = (timeZone: string) =>
      new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone }).format(
        new Date(runtime.startedAt),
      );
    expect(ping.timezone).not.toBe('America/New_York');
    expect(shown(ping.timezone)).not.toBe(shown('America/New_York')); // 两个时区写出来确实不一样，这条才验得出
    expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('America/New_York');
    await page.goto('/network');
    await expect(page.getByTestId('network-runtime')).toContainText(`${shown(ping.timezone)} 起在跑`);
    await expect(page.getByTestId('network-runtime')).not.toContainText(shown('America/New_York'));
  });
});

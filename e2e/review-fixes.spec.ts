// 首版审查问题的回归验证（依赖演示数据：店主 linlan / 店员 xiaozhou，密码 yuzu2026）。
import { expect, test, type Page } from '@playwright/test';
import type { Catalog } from '../src/shared/types';
import { ensureShift } from './shift';
import { relaxRechargeMinimum } from './membership';
import { passPortal } from './portal';

// 会员体系 v2 的最低充值（默认 5,000 元）在这个文件里设成不限，结束后恢复
relaxRechargeMinimum();

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('heading', { name: '会员工作台' })).toBeVisible({ timeout: 30_000 }); // 刚启动的服务第一次登录可能较慢
  await ensureShift(page); // 收款前必须先开班（R1.2）
}

async function openMember(page: Page, name: string) {
  // 限定在会员列表里：8.0.4 起列表上方「按标签筛选」下拉框的选项也是 option
  const options = page.getByRole('listbox', { name: '会员列表' }).getByRole('option');
  await page.getByLabel('搜索会员').fill(name);
  await expect(options.first()).toContainText(name);
  await options.filter({ hasText: name }).first().click();
  await expect(page.locator('main').getByRole('heading', { name })).toBeVisible();
}

/** 通过接口读取会员余额（分） */
async function balance(page: Page, name: string) {
  const res = await page.request.get(`/api/members?q=${encodeURIComponent(name)}`);
  const [m] = (await res.json()) as { principalBalance: number; bonusBalance: number }[];
  return { principal: m!.principalBalance, bonus: m!.bonusBalance };
}

async function rechargeCount(page: Page, name: string) {
  const res = await page.request.get(`/api/ledger?type=recharge&q=${encodeURIComponent(name)}`);
  return ((await res.json()) as unknown[]).length;
}

/** 走到充值核对页并确认收款，但先不点「确认入账」 */
async function prepareRecharge(page: Page, plan: RegExp, method: string) {
  await page.getByRole('button', { name: /^充值/ }).first().click();
  await fillRecharge(page, plan, method);
}

/** 在已打开的充值面板里填写到核对页 */
async function fillRecharge(page: Page, plan: RegExp, method: string) {
  await page.getByRole('button', { name: plan }).click();
  await page.getByRole('button', { name: method }).click();
  await page.getByRole('button', { name: '下一步：核对收款' }).click();
  await page.getByText('我已核实').click();
}

const pendingBanner = (page: Page) => page.getByRole('status').filter({ hasText: '笔操作结果待确认' });

/** 下一次提交被截下：浏览器以为断网，原请求留待 deliver() 时才原样送到服务器（模拟迟到的原请求） */
async function lateRequest(page: Page, pattern: string) {
  let body: { idempotencyKey: string; memberId: number } | null = null;
  let url = '';
  await page.route(
    pattern,
    async (route) => {
      url = route.request().url();
      body = route.request().postDataJSON();
      await route.abort('connectionreset');
    },
    { times: 1 },
  );
  return {
    key: () => body!.idempotencyKey,
    memberId: () => body!.memberId,
    deliver: async () => {
      const res = await page.request.post(url, { data: body });
      return { status: res.status(), code: ((await res.json()) as { error?: { code: string } }).error?.code };
    },
  };
}

async function lookupOp(page: Page, key: string, type: 'recharge' | 'consume' | 'reversal') {
  return (await page.request.get(`/api/operations/${key}?type=${type}`)).json();
}

test.describe('待确认操作在关闭、刷新、重新登录后仍可处理', () => {
  test('入账后响应丢失：关闭面板后自动查回原单，只入账一次', async ({ page }) => {
    await login(page, 'xiaozhou');
    await openMember(page, '唐果');
    const before = await balance(page, '唐果');
    const countBefore = await rechargeCount(page, '唐果');

    // 请求到达服务器并入账，但浏览器收到 503（模拟成功响应在网络中断时丢失）
    const posts: string[] = [];
    await page.route('**/api/recharges', async (route) => {
      posts.push(route.request().postDataJSON().idempotencyKey);
      await expect(await route.fetch({ maxRedirects: 0 })).toBeOK();
      await route.fulfill({ status: 503, body: 'Service Unavailable' });
    });
    await prepareRecharge(page, /轻享 300/, '现金');
    await page.getByRole('button', { name: /确认入账/ }).click();
    await expect(page.getByText('结果待确认').first()).toBeVisible();

    // 关闭面板，顶部首次查回和紧接着的一次心跳都中断。恢复时没到判离线门槛，也要按原号只读查回。
    const lookups: string[] = [];
    await page.route('**/api/operations/*?type=recharge', async (route) => {
      lookups.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      if (lookups.length > 1) return route.continue();
      await page.route('**/api/ping', (ping) => ping.abort('connectionreset'), { times: 1 });
      await route.abort('connectionreset');
    });
    await Promise.all([page.waitForEvent('requestfailed', (req) => req.url().endsWith('/api/ping')), page.getByRole('button', { name: '关闭' }).first().click()]);
    await expect(pendingBanner(page)).toBeVisible();
    await Promise.all([page.waitForResponse('**/api/ping'), page.evaluate(() => window.dispatchEvent(new Event('online')))]);
    await expect(page.getByTestId('network-banner')).toHaveCount(0);
    await expect(page.getByText('已查回：唐果 的充值已入账')).toBeVisible();
    await expect(pendingBanner(page)).toHaveCount(0);
    const original = `GET /api/operations/${posts[0]}`;
    expect(lookups).toEqual([original, original]);
    expect(posts).toHaveLength(1);
    await page.unroute('**/api/recharges');
    expect(await balance(page, '唐果')).toEqual({ principal: before.principal + 30000, bonus: before.bonus });
    expect(await rechargeCount(page, '唐果')).toBe(countBefore + 1);

    // 之后办理的新一笔是合法的新交易，不应被禁止
    await prepareRecharge(page, /轻享 300/, '现金');
    await page.getByRole('button', { name: /确认入账/ }).click();
    // 认结果页的标题：上一条「已查回：……充值已入账」的提示可能还在（8.1.42 起提示在上方、不挡按钮，点得更快）
    await expect(page.getByRole('heading', { name: '充值已入账' })).toBeVisible();
    expect(await rechargeCount(page, '唐果')).toBe(countBefore + 2);
  });

  test('请求没有到达服务器：刷新后从顶部提醒进入，按原内容重提只入账一次', async ({ page }) => {
    await login(page, 'xiaozhou');
    await openMember(page, '秦朗');
    const before = await balance(page, '秦朗');
    const countBefore = await rechargeCount(page, '秦朗');

    await page.route('**/api/recharges', (route) => route.abort('connectionreset'));
    await prepareRecharge(page, /常泡 500/, '微信');
    await page.getByRole('button', { name: /确认入账/ }).click();
    await expect(page.getByText('结果待确认').first()).toBeVisible();
    await page.unroute('**/api/recharges');

    await page.reload();
    const banner = pendingBanner(page);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('秦朗');
    await banner.getByRole('button', { name: '去处理' }).click();

    await expect(page.getByText('上一笔充值结果待确认')).toBeVisible();
    await expect(page.getByText('暂未查到这笔记录')).toBeVisible();
    await page.getByRole('button', { name: '按原内容重新提交充值' }).click();
    await expect(page.getByText('充值已入账')).toBeVisible();
    await expect(pendingBanner(page)).toHaveCount(0);
    // 会员体系 v2：赠金按充值后所在档的比例（演示会员累计不到 1 万，L0 / L1 不赠），套餐上原来的赠金不再用
    expect(await balance(page, '秦朗')).toEqual({ principal: before.principal + 50000, bonus: before.bonus });
    expect(await rechargeCount(page, '秦朗')).toBe(countBefore + 1);
  });

  test('重提充值时本机读取失败：核对页仍锁定，原请求迟到后按原号查回一次', async ({ page }) => {
    await login(page, 'xiaozhou');
    // 各次登录用不同的合成会员，避免上一页退出时尚未释放的充值占用挡住本次核对。
    const member = '何溪';
    await openMember(page, member);
    const before = await balance(page, member);
    const countBefore = await rechargeCount(page, member);
    const late = await lateRequest(page, '**/api/recharges');
    await prepareRecharge(page, /轻享 300/, '现金');
    const submit = page.getByRole('button', { name: /确认入账/ });
    const check = page.getByRole('button', { name: '查询这笔操作的结果' });
    await submit.click();
    await check.click();
    const saved = () => page.evaluate(() => localStorage.getItem('yuzu.pendingOps.v1'));
    const original = await saved();
    expect(original).toContain(late.key());
    let retries = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/recharges') && r.method() === 'POST') retries++;
    });

    // 只让重提时读取原单失败一次，避免页面其他读取先触发故障。
    await page.getByRole('button', { name: '按原内容重新提交' }).evaluate((button: HTMLButtonElement) => {
      const get = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === 'yuzu.pendingOps.v1') {
          Storage.prototype.getItem = get;
          throw new DOMException('读取失败', 'SecurityError');
        }
        return get.call(this, key);
      };
      button.click();
    });
    await expect(page.getByRole('button', { name: '返回修改' })).toBeDisabled();
    await expect(submit).toBeDisabled();
    await expect(page.getByText(/本机无法核对原单，未重新提交/)).toBeVisible();
    await expect(check).toBeVisible();
    expect(await saved()).toBe(original);
    expect((await late.deliver()).status).toBe(200);
    const lookup = page.waitForResponse(`**/api/operations/${late.key()}?type=recharge`);
    await check.click();
    expect((await lookup).ok()).toBe(true);
    await expect(page.getByRole('heading', { name: '充值已入账' })).toBeVisible();
    expect(retries).toBe(0);
    expect(await saved()).toBeNull();
    expect(await balance(page, member)).toEqual({ principal: before.principal + 30000, bonus: before.bonus });
    expect(await rechargeCount(page, member)).toBe(countBefore + 1);
  });

  test('查不到时确认作废：原请求随后才到达也不入账，重新填写只入账一次', async ({ page }) => {
    await login(page, 'xiaozhou');
    await openMember(page, '姜禾');
    const before = await balance(page, '姜禾');
    const countBefore = await rechargeCount(page, '姜禾');

    // 截下原请求、让浏览器以为断网：稍后再把它原样送到服务器，模拟「迟到的原请求」
    const late = await lateRequest(page, '**/api/recharges');
    await prepareRecharge(page, /轻享 300/, '支付宝');
    await page.getByRole('button', { name: /确认入账/ }).click();
    await expect(page.getByText('结果待确认').first()).toBeVisible();
    await page.unroute('**/api/recharges');
    await page.getByRole('button', { name: '关闭' }).first().click();
    await expect(pendingBanner(page)).toBeVisible();

    // 重新打开充值：先进入待确认处理，而不是直接开新单；查不到不等于没有入账
    await page.getByRole('button', { name: /^充值/ }).first().click();
    await expect(page.getByText('暂未查到这笔记录')).toBeVisible();
    await expect(page.getByText('暂时不能断定没有入账')).toBeVisible();
    await page.getByRole('button', { name: '确认作废，重新填写' }).click();
    await expect(page.getByText('已作废这笔充值，没有入账')).toBeVisible();
    await expect(page.getByRole('button', { name: '下一步：核对收款' })).toBeVisible();
    await expect(pendingBanner(page)).toHaveCount(0);

    // 原请求这时才到达：整笔拒绝，余额不变
    const arrived = await late.deliver();
    expect(arrived.status).toBe(409);
    expect(arrived.code).toBe('OP_ABANDONED');
    expect(await balance(page, '姜禾')).toEqual(before);
    expect(await lookupOp(page, late.key(), 'recharge')).toEqual({ found: false, abandoned: true });

    // 在已打开的面板里重新填写：新的一笔正常入账，只有这一笔
    await fillRecharge(page, /轻享 300/, '支付宝');
    await page.getByRole('button', { name: /确认入账/ }).click();
    await expect(page.getByText('充值已入账')).toBeVisible();
    expect(await rechargeCount(page, '姜禾')).toBe(countBefore + 1);
    expect(await balance(page, '姜禾')).toEqual({ principal: before.principal + 30000, bonus: before.bonus });
  });

  test('核对页里直接确认作废；重提被拒绝时也先作废原编号', async ({ page }) => {
    await login(page, 'xiaozhou');
    await openMember(page, '黎明月');
    const before = await balance(page, '黎明月');

    // ① 消费请求没送达：在核对页查询 → 查不到 → 确认作废，原请求随后到达被拒绝
    const late = await lateRequest(page, '**/api/consumptions');
    await page.getByRole('button', { name: /^消费/ }).first().click();
    await page.getByRole('button', { name: /^搓背/ }).click();
    await page.getByRole('button', { name: '下一步：核对扣款' }).click();
    await page.getByRole('button', { name: /确认扣款/ }).click();
    await expect(page.getByText('结果待确认').first()).toBeVisible();
    await page.unroute('**/api/consumptions');
    await page.getByRole('button', { name: '查询这笔操作的结果' }).click();
    await expect(page.getByText('暂未查到这笔记录')).toBeVisible();
    await page.getByRole('button', { name: '确认作废', exact: true }).click();
    await expect(page.getByText('已作废这笔消费，没有入账')).toBeVisible();
    await expect(page.getByRole('button', { name: '返回修改' })).toBeEnabled();
    expect((await late.deliver()).code).toBe('OP_ABANDONED');
    expect(await balance(page, '黎明月')).toEqual(before);

    // ② 再提交一次又断网；其间另一台终端改动了余额，按原内容重提被明确拒绝（余额已变化）。
    //    之前那次请求仍可能随后到达，所以页面先在服务端作废原编号，再回到填写页
    const late2 = await lateRequest(page, '**/api/consumptions');
    await page.getByRole('button', { name: /确认扣款/ }).click();
    await expect(page.getByText('结果待确认').first()).toBeVisible();
    await page.unroute('**/api/consumptions');
    const other = await page.request.post('/api/recharges', {
      data: { idempotencyKey: crypto.randomUUID(), memberId: late2.memberId(), planId: null, paidAmount: 100, bonusAmount: 0, paymentMethod: 'cash', paymentConfirmed: true },
    });
    expect(other.ok()).toBe(true);
    await page.getByRole('button', { name: '查询这笔操作的结果' }).click();
    await page.getByRole('button', { name: '按原内容重新提交' }).click();
    await expect(page.getByText('会员余额刚刚有变化')).toBeVisible();
    expect(await lookupOp(page, late2.key(), 'consume')).toEqual({ found: false, abandoned: true });
    expect((await late2.deliver()).code).toBe('OP_ABANDONED');
    expect(await balance(page, '黎明月')).toEqual({ principal: before.principal + 100, bonus: before.bonus });
    await expect(pendingBanner(page)).toHaveCount(0);
  });

  test('消费响应丢失：退出并重新登录后自动查回，只扣一次', async ({ page }) => {
    await login(page, 'xiaozhou');
    await openMember(page, '黎明月');
    const before = await balance(page, '黎明月');

    await page.route('**/api/consumptions', async (route) => {
      await route.fetch();
      await route.abort('connectionreset');
    });
    await page.getByRole('button', { name: /^消费/ }).first().click();
    await page.getByRole('button', { name: /^搓背/ }).click();
    await page.getByRole('button', { name: '下一步：核对扣款' }).click();
    await page.getByRole('button', { name: /确认扣款/ }).click();
    await expect(page.getByText('结果待确认').first()).toBeVisible();
    await page.unroute('**/api/consumptions');

    // 不处理就离开：登录失效后重新登录（整页重新加载）
    await page.context().clearCookies();
    await page.goto('/login');
    await login(page, 'xiaozhou');
    await expect(page.getByText('已查回：黎明月 的消费已入账')).toBeVisible();
    await expect(pendingBanner(page)).toHaveCount(0);
    const after = await balance(page, '黎明月');
    expect(before.principal + before.bonus - (after.principal + after.bonus)).toBe(5800);
  });
});

test('核实收款后同一充值套餐改价，必须重新核实新金额', async ({ page }) => {
  await page.clock.install();
  await login(page, 'xiaozhou');
  await openMember(page, '孟夏');
  await prepareRecharge(page, /轻享 300/, '现金');
  const submit = page.getByRole('button', { name: /确认入账/ });
  await expect(submit).toContainText('300.00');
  await expect(submit).toBeEnabled();

  // 模拟另一台电脑调价，触发正常的目录刷新，不改共享套餐。
  await page.route('**/api/catalog', async (route) => {
    const catalog = (await (await route.fetch()).json()) as Catalog;
    catalog.plans.find((plan) => plan.name === '轻享 300')!.payAmount = 50000;
    await route.fulfill({ json: catalog });
  });
  const refreshCatalog = async () => {
    await page.clock.fastForward(61_000);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  };
  await refreshCatalog();
  await expect(submit).toContainText('500.00');
  await expect(submit).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: /我已核实/ })).not.toBeChecked();
  await page.getByText('我已核实').click();
  await expect(submit).toBeEnabled();

  // 按新价提交后断网，目录恢复原价也只能处理已提交的 500 元。
  const late = await lateRequest(page, '**/api/recharges');
  await submit.click();
  await expect(page.getByRole('button', { name: '查询这笔操作的结果' })).toBeVisible();
  await page.unroute('**/api/catalog');
  await refreshCatalog();
  await expect(page.getByText('上一笔充值结果待确认')).toBeVisible();
  await expect(page.getByText('实收金额', { exact: true }).locator('..')).toContainText('500.00');
  await expect(page.getByText(late.key().slice(0, 8), { exact: true })).toBeVisible();
  await expect(submit).toHaveCount(0);
});

test('扣款规则在确认期间被修改：按新构成重新确认后才入账', async ({ page }) => {
  await login(page, 'linlan');
  const settings = await (await page.request.get('/api/settings')).json();
  await page.request.put('/api/settings', { data: { ...settings, deductionRule: 'principal_first' } });
  try {
    await page.reload();
    await openMember(page, '程野');
    const before = await balance(page, '程野');
    await page.getByRole('button', { name: /^消费/ }).first().click();
    await page.getByRole('button', { name: /^山野简餐/ }).click();
    await page.getByRole('button', { name: '下一步：核对扣款' }).click();
    const bonusTile = page.getByText('扣赠金', { exact: true }).locator('xpath=following-sibling::*[1]');
    await expect(bonusTile).toHaveText(/¥\s*0\.00/);

    // 另一位店主把规则改成「先赠金」
    await page.request.put('/api/settings', { data: { ...settings, deductionRule: 'bonus_first' } });
    await page.getByRole('button', { name: /确认扣款/ }).click();
    await expect(page.getByText(/扣款规则刚刚调整为「先赠金，后本金」/)).toBeVisible();
    await expect(bonusTile).toHaveText(/¥\s*48\.00/);
    expect(await balance(page, '程野')).toEqual(before);

    await page.getByRole('button', { name: /确认扣款/ }).click();
    await expect(page.getByText('扣款完成')).toBeVisible();
    expect(await balance(page, '程野')).toEqual({ principal: before.principal, bonus: before.bonus - 4800 });
  } finally {
    await page.request.put('/api/settings', { data: settings });
  }
});

test.describe('1280×720 门店电脑', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('会员余额完整显示，今日概览不被压扁', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '只在门店电脑配置下检查一次');
    await login(page, 'linlan');
    await openMember(page, '许嘉木');

    // 余额卡片里每个金额都完整落在卡片内
    const overflow = await page.evaluate(() => {
      const card = document.querySelector('main .paper-grain') as HTMLElement;
      const box = card.getBoundingClientRect();
      return [...card.querySelectorAll('.num')]
        .map((el) => ({ text: (el as HTMLElement).innerText, rect: el.getBoundingClientRect() }))
        .filter(({ rect }) => rect.width > 0 && (rect.right > box.right + 0.5 || rect.left < box.left - 0.5))
        .map(({ text }) => text);
    });
    expect(overflow).toEqual([]);
    await expect(page.locator('main').getByText('累计赠送')).toBeVisible();

    // 今日概览的汇总卡保持完整高度，可以进入日结
    const summary = page.getByRole('region', { name: '今日概览' }).getByText('充值实收').locator('xpath=ancestor::div[contains(@class,"rounded-lg")][1]');
    const height = (await summary.boundingBox())!.height;
    expect(height).toBeGreaterThan(150);
    await page
      .getByRole('region', { name: '今日概览' })
      .getByRole('link', { name: /查看日结/ })
      .click();
    await expect(page.getByRole('heading', { name: '日结' })).toBeVisible();
  });
});

// 8.0.18 浏览器验收：ERP 的信息架构（docs/IA_V8017.md 第 3.3 节）。只读（不保存任何东西），可重复执行；
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026。
//   · ERP 导航：审批单列、应付货款归财务、合同一组，「ERP 设置」在最后；
//   · 「ERP 设置」的页签写进地址，各页签里是原来那张规则卡片；规则的旧地址都跳到对应的页签；
//   · 采购、费用与备用金的子页顶上是同一排页签，地址没变；
//   · 柚子饭堂、安保巡场在后台「应用工作台」（8.2.42；原在「人员与行政」），营业数据在数据看板；旧地址跳过去；
//   · 规则总表里 ERP 的规则「去 ERP 设置」直达页签。
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { loginAndCheckRedirect as login } from './portal';
import { ALL_PERMISSIONS } from '../src/shared/permissions';
import { positionDefaults } from '../src/shared/positions';
import type { SessionInfo } from '../src/shared/types';

// 只在浏览器里替换合成会话，服务端的岗位和个人权限不动。
test('财务员工可看需求单和应付，采购旧链接回 ERP 首页且不发起采购查询', async ({ page }) => {
  await login(page, 'linlan');
  const session: SessionInfo = await (await page.request.get('/api/auth/me')).json();
  session.permissions = positionDefaults('finance.staff', ALL_PERMISSIONS);
  session.staff = { ...session.staff, role: 'backoffice', position: 'finance.staff', duties: [] };
  session.headOf = [];
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: session }));
  const queries: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/(purchase-|inventory\/(suppliers|settings))/.test(path)) queries.push(path);
  });

  await page.goto('/erp');
  await expect(page.getByTestId('erp-card-payables')).toBeVisible();
  await expect(page.getByTestId('erp-card-requests')).toBeVisible();
  for (const prefix of ['erp-nav', 'erp-tab', 'erp-card']) await expect(page.getByTestId(prefix + '-purchasing')).toHaveCount(0);
  await page.goto('/crm');
  await expect(page.getByRole('heading', { name: '采购需求单', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/erp\/requests$/);

  for (const path of [
    '/purchasing?po=1',
    '/purchasing/ordered',
    '/purchasing/suggestions',
    '/purchasing/sourcing',
    '/purchasing/sourcing/1',
    '/purchasing/urgent',
    '/purchasing/compare',
    '/purchasing/scores',
  ]) {
    await page.goto(path);
    await expect(page.getByTestId('erp-card-requests')).toBeVisible();
    await expect(page).toHaveURL(/\/erp$/);
  }
  await page.getByTestId('erp-card-payables').click();
  await expect(page.getByRole('heading', { name: '货款', exact: true })).toBeVisible();
  session.permissions = ['inventory.cost'];
  await page.goto('/crm');
  await expect(page.getByTestId('cost-export')).toBeVisible();
  await expect(page).toHaveURL(/\/inventory\/cost$/);
  expect(queries).toEqual([]);

  // 单独授权的采购子页仍然能用，不能因为没有库存读取权限就把整个模块封掉。
  session.permissions = ['purchase.manage'];
  await page.goto('/purchasing/compare');
  await expect(page.getByTestId('compare-link')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('purchasing-tab-orders')).toHaveCount(0);
  await page.getByTestId('scores-link').click();
  await expect(page.getByTestId('scores-link')).toHaveAttribute('aria-current', 'page');
});

// 每个岗位都能提采购需求，首页先看「有没有 ERP 的模块」时，一线部门直接打开 /crm 都落到「采购需求单」（试营业前排查，2026-12-31）
test('一线部门直接打开 /crm：落自己部门的门店页，不落采购需求单', async ({ page }) => {
  await login(page, 'linlan');
  const session: SessionInfo = await (await page.request.get('/api/auth/me')).json();
  test.skip(!session.dining || !session.rooms, '这个环境没开餐饮、房间');
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: session }));
  for (const [position, url] of [
    ['ent.staff', /\/crm\/leisure$/],
    ['male.staff', /\/crm\/frontdesk$/],
    ['dining.staff', /\/crm\/dining(\/|$)/],
    ['kitchen.staff', /\/crm\/dining(\/|$)/],
  ] as const) {
    session.permissions = positionDefaults(position, ALL_PERMISSIONS);
    session.staff = { ...session.staff, role: 'clerk', position, duties: [] };
    session.headOf = [];
    await page.goto('/crm');
    await expect(page, position).toHaveURL(url);
  }
});

test.describe('8.0.18 ERP 的信息架构', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '宽屏的侧栏与页签，只在门店电脑尺寸跑一次');

  test('ERP 导航：审批、供应链、财务、合同各一组，应付货款在财务里；「ERP 设置」在最后', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/erp');
    const nav = page.getByRole('navigation', { name: 'ERP 导航' });
    await expect(page.getByTestId('erp-nav-settings')).toBeVisible();
    // 8.0.19：已经挪到后台的三个模块（营业数据、员工食堂、安保巡场）不在 ERP 导航里了
    await expect.poll(async () => nav.locator('p').allTextContents()).toEqual(['概览', '审批', '供应链', '财务', '合同', '设置']);
    for (const name of ['营业数据', '员工食堂', '安保巡场']) await expect(nav.getByRole('link', { name, exact: true })).toHaveCount(0);
    const group = (title: string) => nav.locator('div', { has: page.locator('p', { hasText: new RegExp(`^${title}$`) }) }).getByRole('link');
    // 链接里可能带着待办的数字
    await expect(group('审批')).toHaveText([/^审批中心/]);
    // 8.0.20 加了布草洗涤，8.1.32 加了采购商城（8.1.50 排到第一），2026-12-06 加了成本卡；8.1.9 加的零采备用金 8.1.42 并进了「费用与备用金」；
    // 2026-12-13「用料与扣料」从信息管理拎出来，排在成本卡上面
    await expect(group('供应链')).toHaveText([/^采购商城/, /^库存/, /^信息管理/, /^采购(\d|$)/, /^采购需求单/, /^部门资产/, /^每月使用成本/, /^资产与易耗/, /^布草洗涤/, /^用料与扣料/, /^成本卡/]);
    await expect(group('财务')).toHaveText([/^付款/, /应付货款/, /费用与备用金/, /发票台账/, /^开票/, /应收与挂账/, /银行流水/]);
    await expect(group('合同')).toHaveText([/合同/]);
    await expect(page.getByTestId('erp-nav-settings')).toHaveText('ERP 设置');
    // 设置是最后一组：ERP 设置，后面是原来后台里归 ERP 的分区（店主 2026-11-24，docs/BOARDS.md）
    await expect(group('设置')).toHaveText(['ERP 设置', '门店与主体', '对外接口', '期初与旧账', '操作审计']);
  });

  test('「ERP 设置」：六个页签写进地址、刷新还在；每个页签里是原来那张卡片；旧地址跳到对应的页签', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/erp/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'ERP 设置' })).toBeVisible();
    // 模块开关页 2026-12-09 拿掉（《ERP 供应链模块优化》需求 2），第一个页签是采购规则
    await expect(page.getByTestId('subnav').getByRole('link')).toHaveText(['采购规则', '库存与审批开关', '审批规则与代理人', '付款规则', '报销与备用金', '其他数值']);
    await expect(page.getByTestId('erp-module-switches')).toHaveCount(0);
    await expect(page.getByTestId('purchase-rules')).toBeVisible();
    await expect(page.getByTestId('erp-nav-settings')).toHaveClass(/nav-on/);

    // 采购规则成了第一个页签，它的地址就是 /erp/settings（components/SubNav：第一个页签的地址是 base）；
    // 「页签写进地址、刷新还在」改用第二个页签核对
    await page.getByTestId('subnav-inventory').click();
    await expect(page).toHaveURL(/\/erp\/settings\/inventory$/);
    await expect(page.getByLabel('每月盘点日')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('每月盘点日')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('subnav-inventory')).toHaveAttribute('aria-current', 'page');
    await page.getByTestId('subnav-purchase').click();
    await expect(page).toHaveURL(/\/erp\/settings$/);
    await expect(page.getByTestId('purchase-rules')).toBeVisible();
    await expect(page.getByTestId('subnav-purchase')).toHaveAttribute('aria-current', 'page');

    await page.getByTestId('subnav-approvals').click();
    await expect(page.getByTestId('approval-rules')).toBeVisible();
    await expect(page.getByTestId('approval-delegations')).toBeVisible();
    await page.getByTestId('subnav-payments').click();
    await expect(page.getByTestId('payment-rules')).toBeVisible();
    await page.getByTestId('subnav-expenses').click();
    await expect(page.getByTestId('erp-settings-petty')).toBeVisible();
    await expect(page.getByTestId('erp-settings-budgets')).toBeVisible();
    await page.getByTestId('subnav-inventory').click();
    await expect(page.getByLabel('每月盘点日')).toBeVisible();
    await page.getByTestId('subnav-tunables').click();
    await expect(page.getByTestId('tun-approvalOverdueHours')).toBeVisible();
    await expect(page.getByTestId('tun-slowMovingDays')).toBeVisible();
    // 门店的数值不在这里
    await expect(page.getByTestId('tun-campaignMaxMembers')).toHaveCount(0);
    await expect(page.getByTestId('tun-countCardSales')).toHaveCount(0);

    // 旧地址
    for (const [from, to, testId] of [
      ['/erp/modules', /\/erp\/settings$/, 'purchase-rules'],
      ['/purchasing/rules', /\/erp\/settings\/purchase$/, 'purchase-rules'],
      ['/approvals?tab=rules', /\/erp\/settings\/approvals$/, 'approval-rules'],
      ['/erp/payments?tab=rules', /\/erp\/settings\/payments$/, 'payment-rules'],
      ['/admin/rules/inventory', /\/erp\/settings\/inventory$/, 'erp-settings'],
    ] as const) {
      await page.goto(from);
      await expect(page, from).toHaveURL(to);
      await expect(page.getByTestId(testId), from).toBeVisible({ timeout: 20_000 });
    }
    // 认不得的页签回到第一个
    await page.goto('/erp/settings/no-such-tab');
    await expect(page).toHaveURL(/\/erp\/settings$/);
  });

  test('后台「可调的数值」只留门店的，底下有去 ERP 设置的链接；审批中心、付款、采购页里的规则入口指到 ERP 设置', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/admin/rules/tunables');
    await expect(page.getByTestId('tun-campaignMaxMembers')).toBeVisible();
    await expect(page.getByTestId('tun-slowMovingDays')).toHaveCount(0);
    await page.getByTestId('tunables-erp-link').getByRole('link').click();
    await expect(page).toHaveURL(/\/erp\/settings\/tunables$/);

    await page.goto('/approvals');
    await page.getByTestId('approval-rules-link').click();
    await expect(page).toHaveURL(/\/erp\/settings\/approvals$/);
    await page.goto('/erp/payments');
    await page.getByTestId('payments-tab-rules').click();
    await expect(page).toHaveURL(/\/erp\/settings\/payments$/);
    await page.goto('/purchasing');
    await page.getByTestId('purchase-rules-page-link').click();
    await expect(page).toHaveURL(/\/erp\/settings\/purchase$/);
  });

  test('采购、费用与备用金：子页顶上同一排页签，点了换页、地址没变、当前页签标出来', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/purchasing');
    const tabs = page.getByTestId('purchasing-tabs').getByRole('link');
    await expect(tabs).toHaveText([/^采购单$/, /^询价比价$/, /^补货建议/, /^下单物料$/, /^急采$/, /^价格确认/, /^供应商比价$/, /^供应商评分$/, /^集采导入$/]);
    await expect(page.getByTestId('purchasing-tab-orders')).toHaveAttribute('aria-current', 'page');
    for (const [testId, url] of [
      ['sourcing-link', /\/purchasing\/sourcing$/],
      ['suggestions-link', /\/purchasing\/suggestions$/],
      ['ordered-link', /\/purchasing\/ordered$/],
      ['urgent-link', /\/purchasing\/urgent$/],
      ['prices-link', /\/purchasing\/prices$/],
      ['compare-link', /\/purchasing\/compare$/],
      ['scores-link', /\/purchasing\/scores$/],
      ['request-import-link', /\/purchasing\/import$/],
    ] as const) {
      await page.getByTestId(testId).click();
      await expect(page, testId).toHaveURL(url);
      await expect(page.getByTestId(testId), testId).toHaveAttribute('aria-current', 'page');
      // 每个子页都还有这一排（不用点「返回」）
      await expect(page.getByTestId('purchasing-tabs').getByRole('link')).toHaveCount(9);
    }
    await page.getByTestId('purchasing-tab-orders').click();
    await expect(page).toHaveURL(/\/purchasing$/);

    await page.goto('/erp/expenses');
    await expect(page.getByTestId('subnav').getByRole('link')).toHaveText(['报销', '备用金与每日平账', '备用金申用', '费用预算', '采购台账', '账目自检', '旧账对照']);
    for (const [testId, url] of [
      ['petty-link', /\/erp\/petty$/],
      // 8.1.42 备用金合并：零采的申用并进「备用金申用」
      ['petty-uses-link', /\/erp\/petty\/uses$/],
      ['budgets-link', /\/erp\/expenses\/budgets$/],
      ['ledger-link', /\/erp\/ledger$/],
      ['audit-link', /\/erp\/audit$/],
      ['legacy-link', /\/erp\/legacy$/],
      ['expenses-tab-claims', /\/erp\/expenses$/],
    ] as const) {
      await page.getByTestId(testId).click();
      await expect(page, testId).toHaveURL(url);
      await expect(page.getByTestId(testId), testId).toHaveAttribute('aria-current', 'page');
      await expect(page.getByTestId('subnav').getByRole('link')).toHaveCount(7);
    }
  });

  test('柚子饭堂、安保巡场在后台「应用工作台」（8.2.42；模块关着时提示联系系统管理员），营业数据在数据看板；旧地址跳过去', async ({ page }) => {
    await login(page, 'linlan');
    // 店主 2026-11-24（docs/BOARDS.md）：人员与行政归 WCP 设置
    await page.goto('/admin/staff');
    // 8.2.42（店主 2026-11-30）：移进「应用工作台」，「员工食堂」改叫「柚子饭堂」
    await expect(page.getByTestId('admin-nav-canteen')).toHaveText('柚子饭堂');
    await expect(page.getByTestId('admin-nav-apps')).toHaveText('应用工作台');
    await expect(page.getByTestId('admin-nav-patrol')).toHaveText('安保巡场');
    const modules = ((await (await page.request.get('/api/auth/me')).json()) as { erpModules: string[] }).erpModules;
    for (const [key, testId] of [
      ['canteen', 'canteen-page'],
      ['patrol', 'patrol-admin'],
    ] as const) {
      // 旧地址（ERP 里的）跳到后台
      await page.goto(`/erp/${key}`);
      if (modules.includes(key)) {
        await expect(page).toHaveURL(new RegExp(`/admin/${key}$`));
        await expect(page.getByTestId(testId)).toBeVisible({ timeout: 20_000 });
      }
      await page.goto(`/admin/${key}`);
      await expect(page.getByTestId('admin-shell')).toBeVisible();
      await expect(page.getByTestId(`admin-nav-${key}`)).toHaveClass(/nav-on/);
      if (modules.includes(key)) await expect(page.getByTestId(testId)).toBeVisible({ timeout: 20_000 });
      else {
        // 关着：不画页面，提示联系系统管理员开（模块开关页 2026-12-09 拿掉）
        await expect(page.getByTestId('admin-module-off')).toContainText('联系系统管理员');
        await expect(page.getByTestId(testId)).toHaveCount(0);
      }
    }
    // 营业数据
    await page.goto('/erp/revenue');
    await expect(page).toHaveURL(/\/admin\/dashboard\/revenue$/);
    await expect(page.getByTestId('dashboard-tab-revenue')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('erp-revenue')).toBeVisible();
    await expect(page.getByTestId('erp-revenue-net')).toBeVisible();
  });

  test('规则总表：ERP 的规则「去 ERP 设置」直达页签；补上了固定付款日、部门主管确认、开饭时间、巡场间隔', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/admin/settings');
    await expect(page.getByTestId('rule-catalog')).toBeVisible({ timeout: 20_000 });
    for (const key of ['purchase_rules.deptConfirm', 'purchase_rules.flowStall', 'payment_rules.payDays', 'payment_rules.threeWay', 'expense_rules.threshold', 'canteen.meals', 'patrol.round']) {
      await expect(page.getByTestId(`rule-${key}`), key).toBeVisible();
    }
    await expect(page.getByTestId('rule-payment_rules.payDays')).toContainText(/每月 \d+|没有固定付款日/);
    await page.getByTestId('rule-go-payment_rules.payDays').click();
    await expect(page).toHaveURL(/\/erp\/settings\/payments$/);
    await expect(page.getByTestId('pay-rules-days')).toBeVisible();
    await page.goto('/admin/settings');
    await page.getByTestId('rule-go-inventory_cycle_rules.stocktake').click();
    await expect(page).toHaveURL(/\/erp\/settings\/inventory$/);
    await expect(page.getByLabel('每月盘点日')).toBeVisible();
  });

  test('信息管理（2026-12-09 需求 4）：SKU 维护（物品资料 + 供应商报价）、供应商、部门档案三个页签；库存里没有「档案」「用料与扣料」，旧地址带着参数跳过来；用料与扣料（2026-12-13）是导航里单独一项、排在成本卡上面', async ({
    page,
  }) => {
    await login(page, 'linlan');
    await page.goto('/erp/info');
    await expect(page.getByTestId('erp-nav-info')).toHaveClass(/nav-on/);
    // 店主 2026-12-10：物料档案并进「SKU 维护」，排第一（物品资料）；商城的 SKU 维护是里面的「供应商报价」
    // 店主 2026-12-13：「用料与扣料」拎出去做成导航里单独的一项；2026-12-25 加了「分类与编码」
    await expect(page.getByTestId('subnav').getByRole('link')).toHaveText(['SKU 维护', '分类与编码', '供应商档案', '部门档案']);
    await expect(page.getByTestId('info-materials')).toBeVisible();
    await page.getByRole('radiogroup', { name: 'SKU 维护的视图' }).getByRole('radio', { name: '供应商报价' }).click();
    await expect(page).toHaveURL(/\/erp\/info\?view=quotes$/);
    await expect(page.getByTestId('shop-skus')).toBeVisible({ timeout: 20_000 });
    await page.getByRole('radiogroup', { name: 'SKU 维护的视图' }).getByRole('radio', { name: '物品资料' }).click();
    await expect(page).toHaveURL(/\/erp\/info$/);
    await expect(page.getByTestId('info-materials')).toBeVisible();
    // 原来的物料档案页签地址跳回 SKU 维护
    await page.goto('/erp/info/materials');
    await expect(page).toHaveURL(/\/erp\/info$/);
    await expect(page.getByTestId('info-materials')).toBeVisible();
    for (const [tab, testId] of [
      ['categories', 'info-categories'],
      ['suppliers', 'info-suppliers'],
      ['departments', 'departments'],
    ] as const) {
      await page.getByTestId(`info-tab-${tab}`).click();
      await expect(page).toHaveURL(new RegExp(`/erp/info/${tab}$`));
      await expect(page.getByTestId(testId)).toBeVisible({ timeout: 20_000 });
    }
    // 库存的页签里没有这两个了
    await page.goto('/inventory');
    await expect(page.getByRole('link', { name: '档案', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '用料与扣料', exact: true })).toHaveCount(0);
    // 旧地址：入库页「新建物料」带的参数原样带过去（物料档案的新增对话框预填名称）
    await page.goto('/inventory/master?new=1&name=%E4%BF%A1%E6%81%AF%E7%AE%A1%E7%90%86%E9%AA%8C%E6%94%B6&return=%2Finventory');
    await expect(page.getByRole('dialog', { name: '新增物料' })).toBeVisible();
    await expect(page).toHaveURL(/\/erp\/info(\?|$)/);
    await expect(page.getByRole('dialog', { name: '新增物料' }).getByRole('textbox', { name: '名称', exact: true })).toHaveValue('信息管理验收');
    // 用料与扣料（店主 2026-12-13）：导航里单独一项，紧排在成本卡上面；库存、信息管理的旧地址都跳过来
    await page.goto('/inventory/usage');
    await expect(page).toHaveURL(/\/erp\/usage$/);
    await expect(page.getByTestId('usage-tab')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('erp-nav-usage')).toHaveClass(/nav-on/);
    await expect(page.getByTestId('erp-nav-info')).not.toHaveClass(/nav-on/);
    const navOrder = await page.locator('[data-testid^="erp-nav-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    expect(navOrder.indexOf('erp-nav-usage')).toBeGreaterThanOrEqual(0);
    expect(navOrder.indexOf('erp-nav-usage')).toBe(navOrder.indexOf('erp-nav-costCards') - 1);
    await page.goto('/erp/info/usage');
    await expect(page).toHaveURL(/\/erp\/usage$/);
    await expect(page.getByTestId('usage-tab')).toBeVisible({ timeout: 20_000 });
    // 采购商城原来的「供应商档案」并进来，商城的页签里没有了；店主 2026-12-11（ES33）两个视图合成一个，没有切换
    await page.goto('/erp/shop/suppliers');
    await expect(page).toHaveURL(/\/erp\/info\/suppliers$/);
    await expect(page.getByTestId('info-suppliers')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('radiogroup', { name: '供应商档案的视图' })).toHaveCount(0);
    await page.goto('/erp/shop');
    await expect(page.getByRole('link', { name: '供应商档案', exact: true })).toHaveCount(0);
    // SKU 维护（店主 2026-12-10）：商城的页签里没有了，旧地址跳到信息管理
    await expect(page.getByTestId('shop-tabs')).toBeVisible();
    await expect(page.getByTestId('shop-tabs').getByRole('link', { name: 'SKU 维护', exact: true })).toHaveCount(0);
    await page.goto('/erp/shop/skus');
    await expect(page).toHaveURL(/\/erp\/info\?view=quotes$/);
    await expect(page.getByTestId('shop-skus')).toBeVisible({ timeout: 20_000 });
  });

  test('物品资料按分类筛（店主 2026-12-11，ES31、ES34）：下拉一级一级选一个分类只剩这一种；筛不到给「清除筛选」，搜索与分类一起清', async ({ page }) => {
    await login(page, 'linlan');
    // 别的用例会同时建物品，不核总件数，只核留下的都是选的那一种、别的分类的不在了
    // 列表只列在用的（店主 2026-12-13，LS13）：停用的默认不列，只从在用的里挑
    const all = ((await (await page.request.get('/api/inventory/materials?all=1')).json()) as { code: string; category: string; active: boolean }[]).filter((m) => m.active);
    const counts = new Map<string, number>();
    for (const m of all) if (m.category.trim()) counts.set(m.category.trim(), (counts.get(m.category.trim()) ?? 0) + 1);
    test.skip(counts.size === 0, '演示库里的物品都没填分类');
    const cat = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
    const mine = all.find((m) => m.category.trim() === cat)!;
    const other = all.find((m) => m.category.trim() !== cat);
    await page.goto('/erp/info');
    const box = page.getByTestId('info-materials');
    await expect(box.getByRole('cell', { name: mine.code, exact: true })).toBeVisible({ timeout: 20_000 });
    // 一级一级选（ES34）：「大类/子类」的先点大类、再点子类
    const filter = box.getByTestId('material-category-filter');
    await expect(filter).toHaveText(/全部分类/);
    await filter.click();
    await expect(page.getByTestId('material-category-filter-option-all')).toHaveText(/^全部分类\s*\d+$/);
    const parts = cat.split('/').every((x) => x.trim()) ? cat.split('/') : [cat];
    for (let i = 1; i < parts.length; i++) await page.getByTestId(`material-category-filter-option-major:${parts.slice(0, i).join('/')}`).click();
    await page.getByTestId(`material-category-filter-option-cat:${cat}`).click();
    await expect(filter).toHaveText(cat);
    await expect(box.getByRole('cell', { name: mine.code, exact: true })).toBeVisible();
    if (other) await expect(box.getByRole('cell', { name: other.code, exact: true })).toHaveCount(0);
    const col = await box.locator('thead th').evaluateAll((ths) => ths.findIndex((th) => th.textContent?.trim() === '分类'));
    expect(col).toBeGreaterThan(-1);
    const cats = await box.locator(`tbody tr td:nth-child(${col + 1})`).allTextContents();
    expect(cats.length).toBeGreaterThan(0);
    expect(new Set(cats.map((x) => x.trim()))).toEqual(new Set([cat]));
    // 分类里筛不到的关键词：写明没有符合条件的，「清除筛选」一起清
    await box.getByLabel('搜索物品资料').fill('没有这样的物品-ES31');
    await expect(box.getByText('没有符合条件的物品')).toBeVisible();
    await box.getByTestId('material-filter-clear').click();
    await expect(box.getByLabel('搜索物品资料')).toHaveValue('');
    await expect(filter).toHaveText(/全部分类/);
    if (other) await expect(box.getByRole('cell', { name: other.code, exact: true })).toBeVisible();
  });

  test('物品资料只列在用的（店主 2026-12-13，LS13）：停用的默认不列、分类下拉里没有它，状态筛选「已停用」里单独看，切回「在用」又不列', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建一样停用的物料，只在门店电脑这一组执行一次');
    await login(page, 'linlan');
    const run = Date.now().toString(36).slice(-5).toUpperCase();
    const code = `E2E-OFF-${run}`;
    const category = `E2E停用${run}`;
    const made = await page.request.post('/api/inventory/materials', {
      data: { code, name: `E2E 停用物料 ${run}`, category, inventoryUnit: '包', purchaseUnit: '包', purchaseFactorMilli: 1000, active: false },
    });
    expect(made.status(), await made.text()).toBe(201);
    await page.goto('/erp/info');
    const box = page.getByTestId('info-materials');
    await expect(box.getByLabel('搜索物品资料')).toBeVisible({ timeout: 20_000 });
    // 默认：分类下拉里没有它这一类，搜它的编码搜不到
    const filter = box.getByTestId('material-category-filter');
    await filter.click();
    await expect(page.getByTestId('material-category-filter-option-all')).toBeVisible();
    await expect(page.getByTestId(`material-category-filter-option-cat:${category}`)).toHaveCount(0);
    await page.getByTestId('material-category-filter-option-all').click();
    await box.getByLabel('搜索物品资料').fill(code);
    await expect(box.getByText('没有符合条件的物品')).toBeVisible();
    // 状态筛选「已停用」里单独看（店主 2026-12-27，与供应商档案一样）：搜到了，这一行标着已停用
    const all = (await (await page.request.get('/api/inventory/materials?all=1')).json()) as { active: boolean }[];
    const status = box.getByRole('combobox', { name: '按状态筛选' });
    await expect(status).toHaveValue('active');
    await expect(status.locator('option[value="active"]')).toHaveText(`在用（${all.filter((x) => x.active).length}）`);
    await expect(status.locator('option[value="inactive"]')).toHaveText(`已停用（${all.filter((x) => !x.active).length}）`);
    await status.selectOption('inactive');
    const row = box.getByRole('row').filter({ has: page.getByRole('cell', { name: code, exact: true }) });
    await expect(row).toBeVisible();
    await expect(row).toContainText('已停用');
    // 切回「在用」又不列；「清除筛选」连状态一起清
    await status.selectOption('active');
    await expect(box.getByText('没有符合条件的物品')).toBeVisible();
    await status.selectOption('inactive');
    await box.getByLabel('搜索物品资料').fill('没有这样的物品-LS13');
    await box.getByTestId('material-filter-clear').click();
    await expect(status).toHaveValue('active');
    await expect(box.getByLabel('搜索物品资料')).toHaveValue('');
  });

  test('物品资料按参考价筛（店主 2026-12-27，ES69）：「未设参考价」只剩还没设的，补上参考价就不在里面了', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建一样没有参考价的物料，只在门店电脑这一组执行一次');
    await login(page, 'linlan');
    const run = Date.now().toString(36).slice(-5).toUpperCase();
    const [code, category] = [`E2E-NP-${run}`, `E2E没价${run}`];
    const made = await page.request.post('/api/inventory/materials', {
      data: { code, name: `E2E 没有参考价 ${run}`, category, inventoryUnit: '包', purchaseUnit: '包', purchaseFactorMilli: 1000 },
    });
    expect(made.status(), await made.text()).toBe(201);
    await page.goto('/erp/info');
    const box = page.getByTestId('info-materials');
    const price = box.getByRole('combobox', { name: '按参考价筛选' });
    await expect(price).toBeEnabled({ timeout: 20_000 });
    await expect(price).toHaveValue('');
    // 选了未设的：参考价那一列全是「—」
    await price.selectOption('unset');
    const col = await box.locator('thead th').evaluateAll((ths) => ths.findIndex((th) => th.textContent?.trim() === '参考价'));
    expect(col).toBeGreaterThan(-1);
    const prices = await box.locator(`tbody tr td:nth-child(${col + 1})`).allTextContents();
    expect(prices.length).toBeGreaterThan(0);
    expect(new Set(prices.map((x) => x.trim()))).toEqual(new Set(['—']));
    // 件数跟着选的分类算：这一类只有刚建的这一样
    await box.getByTestId('material-category-filter').click();
    await page.getByTestId(`material-category-filter-option-cat:${category}`).click();
    await expect(price.locator('option[value="unset"]')).toHaveText('未设参考价（1）');
    await expect(price.locator('option[value="set"]')).toHaveText('已设参考价（0）');
    // 点开补上参考价、保存：它不在「未设」里了，写明都设好了；换到「已设」看得到
    await box.getByRole('cell', { name: code, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/参考价/).fill('12.50');
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(box.getByText('参考价都设好了')).toBeVisible();
    await price.selectOption('set');
    await expect(box.getByRole('row').filter({ has: page.getByRole('cell', { name: code, exact: true }) })).toContainText('¥12.50/包');
    // 「清除筛选」连参考价一起清
    await box.getByLabel('搜索物品资料').fill('没有这样的物品-ES69');
    await box.getByTestId('material-filter-clear').click();
    await expect(price).toHaveValue('');
  });

  test('批量导入商品图有模板（店主 2026-12-27）：下载下来在用的物料已经列好；一张图没放就传回来，写明怎么放', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '下载、上传文件只在门店电脑这一组核对');
    await login(page, 'linlan');
    await page.goto('/erp/info');
    await page.getByTestId('shop-img-import-btn').click();
    const box = page.getByRole('dialog', { name: '批量导入商品图' });
    const link = box.getByTestId('shop-img-import-template');
    // 文件名在响应头里，链接上也写明（无头浏览器的 suggestedFilename 不一定认中文文件名）
    await expect(link).toHaveAttribute('download', '商品图导入模板.xlsx');
    const waiting = page.waitForEvent('download');
    await link.click();
    const file = await waiting;
    await box.getByTestId('shop-img-import-file').setInputFiles({
      name: '商品图导入模板.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: await readFile(await file.path()),
    });
    await expect(box.getByText(/表里 \d+ 行都还没放图片/)).toBeVisible({ timeout: 20_000 });
    await expect(box.getByTestId('shop-img-import-apply')).toBeDisabled();
  });

  test('供应商档案只列在用的（店主 2026-12-13，LS13，#549）：停用的默认不列、搜不到，状态筛选「已停用」里单独看，切回「全部在用」又不列', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建一家停用的供应商，只在门店电脑这一组执行一次');
    await login(page, 'linlan');
    const run = Date.now().toString(36).slice(-5).toUpperCase();
    const [code, name] = [`E2EOFF${run}`, `E2E 停用供应商 ${run}`];
    expect((await page.request.post('/api/inventory/suppliers', { data: { code, name } })).status()).toBe(201);
    const sup = ((await (await page.request.get('/api/inventory/suppliers?all=1')).json()) as { id: number; code: string; active: boolean }[]).find((x) => x.code === code)!;
    expect((await page.request.put(`/api/inventory/suppliers/${sup.id}`, { data: { code, name, active: false } })).ok()).toBe(true);
    const all = (await (await page.request.get('/api/inventory/suppliers?all=1')).json()) as { active: boolean }[];
    const [inUse, off] = [all.filter((x) => x.active).length, all.filter((x) => !x.active).length];
    await page.goto('/erp/info/suppliers');
    const box = page.getByTestId('info-suppliers');
    const status = box.getByRole('combobox', { name: '按准入状态筛选' });
    // 默认「全部在用」：件数只算在用的；搜它的名称搜不到
    await expect(status).toHaveValue('all', { timeout: 20_000 });
    await expect(status.locator('option[value="all"]')).toHaveText(`全部在用（${inUse}）`);
    await expect(status.locator('option[value="inactive"]')).toHaveText(`已停用（${off}）`);
    await box.getByTestId('supplier-search').fill(name);
    await expect(box.getByText('没有符合条件的供应商')).toBeVisible();
    // 「已停用」里单独看：搜得到，卡片标着已停用
    await status.selectOption('inactive');
    const card = box.getByTestId('supplier-list').getByRole('button', { name: new RegExp(code) });
    await expect(card).toBeVisible();
    await expect(card).toContainText('已停用');
    // 切回「全部在用」又不列
    await status.selectOption('all');
    await expect(box.getByText('没有符合条件的供应商')).toBeVisible();
  });

  test('供应商档案只留一个视图（店主 2026-12-11，ES33）：搜索、按状态筛，卡片写商城报价，打开一家看得到它的报价与历史采购', async ({ page }) => {
    await login(page, 'linlan');
    // 演示数据不带报价（别的用例会建）：有带报价的挑它，没有就挑一家在用的，看「还没有」
    const rows = (await (await page.request.get('/api/erp/shop/suppliers')).json()) as { id: number; code: string; name: string; active: boolean; totalSkuCount: number }[];
    const pick = rows.find((r) => r.active && r.totalSkuCount > 0) ?? rows.find((r) => r.active);
    test.skip(!pick, '演示库里没有在用的供应商');
    const q = pick!;
    const other = rows.find((r) => r.id !== q.id && !r.name.includes(q.name) && !q.name.includes(r.name));
    const named = (n: string) => new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    await page.goto('/erp/info/suppliers?view=shop');
    const box = page.getByTestId('info-suppliers');
    const list = box.getByTestId('supplier-list');
    await expect(list.getByTestId(`supplier-quotes-${q.id}`)).toContainText(q.totalSkuCount ? `共 ${q.totalSkuCount}` : '商城报价：还没有', { timeout: 20_000 });
    await box.getByTestId('supplier-search').fill(q.name);
    await expect(list.getByRole('button', { name: named(q.name) })).toBeVisible();
    if (other) await expect(list.getByRole('button', { name: named(other.name) })).toHaveCount(0);
    // 按状态筛：在用的这家不在「已停用」里；筛不到给「清除筛选」，搜索与状态一起清
    await box.getByRole('combobox', { name: '按准入状态筛选' }).selectOption('inactive');
    await expect(box.getByRole('button', { name: named(q.name) })).toHaveCount(0);
    await box.getByTestId('supplier-search').fill('没有这一家-ES33');
    await expect(box.getByText('没有符合条件的供应商')).toBeVisible();
    await box.getByTestId('supplier-filter-clear').click();
    await expect(box.getByTestId('supplier-search')).toHaveValue('');
    await expect(box.getByRole('combobox', { name: '按准入状态筛选' })).toHaveValue('all');
    // 打开这家：原来商城视图里的报价、历史采购在对话框里
    await box.getByTestId('supplier-search').fill(q.name);
    await list.getByRole('button', { name: named(q.name) }).click();
    const shop = page.getByRole('dialog').getByTestId('supplier-shop-section');
    await expect(shop).toContainText(`商城报价（${q.totalSkuCount}）`, { timeout: 20_000 });
    await expect(shop).toContainText('历史采购');
  });
});

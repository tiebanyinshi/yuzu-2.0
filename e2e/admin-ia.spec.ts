// 8.0.17 浏览器验收：后台的信息架构（docs/IA_V8017.md）。只读（不保存任何东西），可重复执行；
// 依赖演示数据（仅独立演示库），账号：店主 linlan、值班经理 dutymgr（没有就跳过那一段），密码 yuzu2026。
//   · 侧栏按板块（店主 2026-11-24）：CRM 设置五个分组，ERP、WCP、Design 各自的分组，「设备」在里面；后台首页的分区卡片按同一套分组；
//   · 二级页签写进地址：点页签地址跟着变，刷新还在这个页签，不认识的页签回到第一个；
//   · 换页签不丢填到一半的东西；分区的旧地址、券的旧 ?tab= 地址照旧能用。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

test.describe('8.0.17 后台的信息架构', () => {
  test('侧栏按板块（店主 2026-11-24，docs/BOARDS.md）：CRM 设置五个分组、改过名的分区、「设备」在侧栏；ERP、WCP、Design 的分区各在自己的板块里', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '宽屏的侧栏，只跑一次');
    await login(page, 'linlan');
    await page.goto('/admin');
    const nav = page.getByRole('navigation', { name: '后台导航' });
    await expect(page.getByTestId('admin-board')).toHaveText('CRM 设置');
    await expect(nav.locator('p')).toHaveText(['概览', '规则中心', '会员与营销', '营业项目', '场地、设备与线上']);
    // 规则中心：规则总表、门店基本规则（原「经营规则」）
    await expect(page.getByTestId('admin-nav-settings')).toHaveText('规则总表');
    await expect(page.getByTestId('admin-nav-rules')).toHaveText('门店基本规则');
    // 8.0.19：会员规则、会员权益、渠道与标签合成「会员体系」一个分区
    await expect(page.getByTestId('admin-nav-membership')).toHaveText('会员体系');
    await expect(page.getByTestId('admin-nav-members')).toHaveCount(0);
    await expect(page.getByTestId('admin-nav-benefits')).toHaveCount(0);
    await expect(page.getByTestId('admin-nav-coupons')).toHaveText('券');
    // 别的板块的分区不在 CRM 设置的侧栏里
    for (const k of ['guide', 'opening', 'staff', 'stores', 'studio']) await expect(page.getByTestId(`admin-nav-${k}`)).toHaveCount(0);
    // 设备：8.0.16 以前不在侧栏里
    await page.getByTestId('admin-nav-devices').click();
    await expect(page).toHaveURL(/\/admin\/devices$/);
    await expect(page.getByRole('heading', { level: 1, name: '设备' })).toBeVisible();
    // 设置首页：同一套分组（没有「设置首页」自己）
    await page.goto('/admin');
    const groups = page.getByTestId('admin-home-groups');
    await expect(groups.locator('> div > p')).toHaveText(['概览', '规则中心', '会员与营销', '营业项目', '场地、设备与线上']);
    await groups.getByRole('link', { name: /门店基本规则/ }).click();
    await expect(page).toHaveURL(/\/admin\/rules$/);

    // ERP：门店与主体、对外接口、期初与旧账、操作审计在 ERP 的外壳里（8.3.7，店主 2026-12-02：跟「ERP 设置」一样只换右边的内容区）
    await page.goto('/admin/opening');
    await expect(page.getByTestId('erp-shell')).toBeVisible();
    await expect(page.getByTestId('admin-board')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: '期初与旧账' })).toBeVisible();
    const erpNav = page.getByRole('navigation', { name: 'ERP 导航' });
    await expect(page.getByTestId('erp-nav-admin-opening')).toHaveClass(/nav-on/);
    // 同一个侧栏：点「门店与主体」只换内容区，侧栏不重新挂载（侧栏上做的记号还在）
    await erpNav.evaluate((el) => el.setAttribute('data-kept', '1'));
    for (const [key, heading] of [
      ['stores', '门店与主体'],
      ['integrations', '对外接口'],
      ['audit', '操作审计'],
      ['opening', '期初与旧账'],
    ] as const) {
      await page.getByTestId(`erp-nav-admin-${key}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/${key}(/|$)`));
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await expect(page.getByTestId(`erp-nav-admin-${key}`)).toHaveClass(/nav-on/);
    }
    await page.getByTestId('erp-nav-settings').click();
    await expect(page).toHaveURL(/\/erp\/settings/);
    await page.getByTestId('erp-nav-home').click();
    await expect(page).toHaveURL(/\/erp$/);
    await expect(erpNav).toHaveAttribute('data-kept', '1');
    // WCP：人员与行政
    await page.goto('/admin/staff');
    await expect(page.getByTestId('admin-board')).toHaveText('WCP 设置');
    await expect(nav.locator('p')).toHaveText(['人员与行政', '应用工作台']);
    // 8.2.42（店主 2026-11-30）：网页 WCP 打开就是后台，没有「返回 WCP」；/oa 直接进第一个能进的分区
    await expect(page.getByTestId('admin-exit')).toHaveCount(0);
    await page.goto('/oa');
    await expect(page).toHaveURL(/\/admin\/staff$/);
    // 应用工作台：柚子饭堂、安保巡场两个应用，「设置」直接到设置页签
    await page.goto('/admin/apps');
    await expect(page.getByTestId('admin-board')).toHaveText('WCP 设置');
    await expect(nav.locator('p')).toHaveText(['人员与行政', '应用工作台']);
    await expect(page.getByTestId('apps-card-canteen')).toContainText('柚子饭堂');
    await expect(page.getByTestId('apps-card-patrol')).toContainText('安保巡场');
    await page.getByTestId('apps-settings-patrol').click();
    await expect(page).toHaveURL(/\/admin\/patrol\?tab=settings$/);
    // Design：对客导览在这里；没有「返回」，只回门户
    await page.goto('/admin/guide');
    await expect(page.getByTestId('admin-board')).toHaveText('Design');
    await expect(page.getByTestId('admin-nav-guide')).toHaveText('对客导览');
    await expect(page.getByTestId('admin-exit')).toHaveCount(0);
    // 店主 2026-12-14：电子菜单、标签与票据也在 Design（侧栏与首页卡片）
    await expect(page.getByTestId('admin-nav-emenu')).toHaveText('电子菜单');
    await expect(page.getByTestId('admin-nav-printDesign')).toHaveText('标签与票据');
    await page.getByTestId('admin-nav-design').click();
    await expect(page.getByTestId('design-card-studio')).toBeVisible();
    await expect(page.getByTestId('design-card-emenu')).toBeVisible();
    // 电子菜单自己的早中晚时段删了（MU31），卡片上不再写
    await expect(page.getByTestId('design-card-emenu')).toContainText('几份菜单');
    await expect(page.getByTestId('design-card-emenu')).not.toContainText('早中晚');
    await expect(page.getByTestId('design-card-printDesign')).toBeVisible();
    await expect(page.getByTestId('design-fonts')).toBeVisible();
  });

  test('二级页签写进地址：点页签地址变、刷新还在、不认识的回到第一个；规则在最前、导入在最后', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '后台页面，只跑一次');
    await login(page, 'linlan');
    await page.goto('/admin/technicians');
    const subnav = page.getByTestId('subnav');
    await expect(subnav.getByRole('link')).toHaveText(['规则', '技师名册', '需要技师的项目']);
    await expect(page.getByTestId('subnav-rules')).toHaveAttribute('aria-current', 'page');
    // 第一个页签的内容在，别的页签的内容藏着
    await expect(page.locator('[data-subpane="rules"]')).toBeVisible();
    await expect(page.locator('[data-subpane="roster"]')).toBeHidden();
    await page.getByTestId('subnav-roster').click();
    await expect(page).toHaveURL(/\/admin\/technicians\/roster$/);
    await expect(page.getByTestId('subnav-roster')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('subnav-rules')).not.toHaveAttribute('aria-current', 'page');
    await expect(page.locator('[data-subpane="roster"]')).toBeVisible();
    await expect(page.locator('[data-subpane="rules"]')).toBeHidden();
    // 侧栏里「技师」仍是当前分区
    await expect(page.getByTestId('admin-nav-technicians')).toHaveClass(/nav-on/);
    // 刷新还在这个页签
    await page.reload();
    await expect(page.getByTestId('subnav-roster')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('[data-subpane="roster"]')).toBeVisible();
    // 浏览器的后退回到上一个页签
    await page.getByTestId('subnav-items').click();
    await expect(page).toHaveURL(/\/admin\/technicians\/items$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/admin\/technicians\/roster$/);
    // 不认识的页签：回到第一个
    await page.goto('/admin/technicians/nope');
    await expect(page).toHaveURL(/\/admin\/technicians$/);
    await expect(page.getByTestId('subnav-rules')).toHaveAttribute('aria-current', 'page');

    // 各分区页签的顺序：规则在最前，导入与工具在最后
    const tabs = async (path: string, expected: (string | RegExp)[]) => {
      await page.goto(path);
      await expect(page.getByTestId('subnav').getByRole('link')).toHaveText(expected);
    };
    // 8.0.18：「库存与采购」归了 ERP（ERP 设置 → 库存与审批开关），e2e/erp-ia.spec.ts 核对旧地址的跳转
    await tabs('/admin/rules', ['基本与收款', '交班方式', '可调的数值']);
    await tabs('/admin/tags', ['前台规则', '客人与提醒', '手牌池', '万能卡', '黑名单', '批量添加与导入']);
    // 菜单配置第 1 批（店主 2026-12-10，docs/MENU_CONFIG.md）：「餐饮规则」「档口与出品」合成「餐饮设置」，前台的「菜品管理」搬进来
    // 包房菜品管理（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》第 3 条，docs/DINING_ROOM_SETS.md 第 4 节）
    await tabs('/admin/dining', ['餐饮设置', '菜品管理', '包房菜品管理', '桌台']);
    // 店主 2026-12-15（FJ1，docs/ROOM_BILLING_1215.md 第 2 节）：「客房」改名「房间」，所有房间的配置收在这里；空间台账只管场地
    // 店主 2026-12-16（JG1）：8 个页签收成 4 个，客房、休息大厅、台位、导入导出不画在页签条上（地址照样认）
    await tabs('/admin/rooms', ['价格表', '项目与房间', '规则', '渠道']);
    // 12.08 第 3 批：「技师项目正式表」（正式表核对与分类快捷键）排在全品类价目表后面
    // 店主 2026-12-18（docs/ITEM_ROOM_GROUPS.md）：「按摩项目分类」接在技师项目正式表后面，管「房间 → 项目与房间」的行
    await tabs('/admin/catalog', ['消费项目', '全品类价目表', '技师项目正式表', '按摩项目分类', '门票', '畅玩券', '充值套餐']);
    await tabs('/admin/devices', ['设备登记表', '打印任务与设备事件', '导入']);
    await tabs('/admin/opening', ['会员余额期初', '旧系统逐笔流水']);
    // 8.0.19：批量发券、无记名券挪到门店「会员工作台 → 发券」（e2e/store-entries.spec.ts）
    await tabs('/admin/coupons', ['发券规则', '券模板', '统计', '使用率', '发放台账']);
    await tabs('/admin/spaces', ['楼层与区域', '底图', '实时位置', '导入']);
    // 菜品理顺第 2 批（店主 2026-12-13）：「菜品图文」取消，图文在「餐饮 → 菜品管理」改
    await tabs('/admin/emenu', ['设置', '菜单', /^分类与版面（\d+）$/, '菜品图文']);
  });

  test('换页签不丢填到一半的东西；旧地址照旧能用', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '后台页面，只跑一次');
    await login(page, 'linlan');
    // 门店基本规则：在「基本与收款」里改门店名称（不保存），切到别的页签再回来，改的还在
    await page.goto('/admin/rules');
    const name = page.locator('#r-store');
    await expect(name).toBeVisible();
    const before = await name.inputValue();
    await name.fill(`${before}（没保存）`);
    await page.getByTestId('subnav-tunables').click();
    await expect(page).toHaveURL(/\/admin\/rules\/tunables$/);
    await expect(name).toBeHidden();
    await expect(page.locator('[data-subpane="tunables"]')).toContainText('可调的数值');
    await page.getByTestId('subnav-basic').click();
    await expect(page).toHaveURL(/\/admin\/rules$/);
    await expect(name).toHaveValue(`${before}（没保存）`);
    // 换到别的分区再回来：没保存的不留（重新读服务器上的）
    await page.getByTestId('admin-nav-settings').click();
    await page.getByTestId('admin-nav-rules').click();
    await expect(page.locator('#r-store')).toHaveValue(before);

    // 电子菜单的设置也一样（Codex 2026-11-13 P2：8.0.16 起就会丢，换页签把设置那一块卸掉了）：
    // 改了「中英切换」不保存，切到「分类与版面」再回来，改的还在、保存按钮还能点；不保存，换分区再回来就是服务器上的
    // （原来改的是「点单密码」：菜单配置第 1 批起它搬到「餐饮 → 餐饮设置」，这里换成还在这一块的一行，核对的事不变）
    await page.goto('/admin/emenu');
    const pin = page.getByTestId('emenu-admin-settings').getByRole('radiogroup', { name: '中英切换' });
    const save = page.getByTestId('emenu-admin-settings-save');
    const was = (await pin.getByRole('radio', { name: '关闭' }).getAttribute('aria-checked')) === 'true' ? '关闭' : '开启';
    const now = was === '关闭' ? '开启' : '关闭';
    await expect(save).toBeDisabled();
    await pin.getByRole('radio', { name: now, exact: true }).click();
    await expect(save).toBeEnabled();
    await page.getByTestId('subnav-pages').click();
    await expect(page).toHaveURL(/\/admin\/emenu\/pages$/);
    await expect(save).toBeHidden();
    await page.getByTestId('subnav-settings').click();
    await expect(pin.getByRole('radio', { name: now, exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(save).toBeEnabled();
    // 店主 2026-12-14 起电子菜单在 Design：侧栏只列 Design 的分区，换到「Design 首页」再回来
    await expect(page.getByTestId('admin-board')).toHaveText('Design');
    await page.getByTestId('admin-nav-design').click();
    await page.getByTestId('admin-nav-emenu').click();
    await expect(pin.getByRole('radio', { name: was, exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(save).toBeDisabled();

    // 券的旧地址 ?tab=usage：跳到页签自己的地址
    await page.goto('/admin/coupons?tab=usage');
    await expect(page).toHaveURL(/\/admin\/coupons\/usage$/);
    await expect(page.getByTestId('subnav-usage')).toHaveAttribute('aria-current', 'page');
    // 「会员权益」里的「看使用率」也到这里
    await page.goto('/admin/vip-lockers');
    await expect(page).toHaveURL(/\/admin\/membership\/benefits\?view=vip$/);
    // 深链接：直接打开某个页签
    await page.goto('/admin/spaces/plans');
    await expect(page.getByTestId('subnav-plans')).toHaveAttribute('aria-current', 'page');
    // 空间台账搬走的页签（店主 2026-12-15 FJ1）跳到「房间」里的新位置；客房原来的「房间」页签到「客房」
    for (const [from, to, sub] of [
      ['/admin/spaces/room-categories', /\/admin\/rooms$/, 'types'],
      ['/admin/spaces/room-rules', /\/admin\/rooms\/rules$/, 'rules'],
      ['/admin/rooms/rooms', /\/admin\/rooms\/hotel$/, 'hotel'],
    ] as const) {
      await page.goto(from);
      await expect(page).toHaveURL(to);
      await expect(page.getByTestId(`subnav-${sub}`)).toHaveAttribute('aria-current', 'page');
    }
    await page.goto('/admin/emenu/pages');
    await expect(page.getByTestId('subnav-pages')).toHaveAttribute('aria-current', 'page');
    // 「菜品图文」搬回 Design → 电子菜单（店主 2026-12-14 MU3，docs/EMENU_MENUS.md 第 5 节）：地址不再跳到菜品管理
    await page.goto('/admin/emenu/dishes');
    await expect(page).toHaveURL(/\/admin\/emenu\/dishes$/);
    await expect(page.getByTestId('subnav-dishes')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('dish-media-tab')).toBeVisible();
  });

  // 2026-12-20 技术支持：后台「房间」滚到底以后整页跟着滚，外壳被推上去、侧栏断在半中间、下面只剩底色。
  // 价格表里读屏用的隐藏标题（sr-only，绝对定位）没有定位参照、以整页为准，画在内容区外面把整页撑高了一截（演示库约 270 像素）。
  // 内容区 main 做定位参照以后，里面的东西都关在内容区里：整页不比一屏高，内容区滚到底整页也不动
  test('整屏外壳只让内容区滚：房间页表格的隐藏标题不把整页撑高，内容区滚到底顶栏还在屏幕上', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '宽屏的侧栏，只跑一次');
    await login(page, 'linlan');
    await page.goto('/admin/rooms');
    await expect(page.getByTestId('room-price-table')).toBeVisible();
    await expect(page.getByTestId('room-categories')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(1);
    const main = page.locator('main');
    await main.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await expect.poll(() => main.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    // 到底以后再往下滚：滚轮传到整页也没有可滚的
    await main.hover();
    await page.mouse.wheel(0, 1200);
    expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0);
    await expect(page.locator('header[data-surface="rail"]')).toBeInViewport();
    await expect(page.getByTestId('admin-nav-rooms')).toBeInViewport();
  });

  test('窄屏（平板竖屏）：一级分区横排在顶上、二级页签在标题下面，都能横向滑，页面不横向滚动', async ({ page }, info) => {
    test.skip(info.project.name !== '平板竖屏', '窄屏的排法，只在平板竖屏这一组看');
    await login(page, 'linlan');
    await page.goto('/admin/spaces');
    await expect(page.getByRole('navigation', { name: '后台分区' })).toBeVisible();
    await expect(page.getByTestId('admin-tab-devices')).toBeAttached();
    await expect(page.getByTestId('subnav')).toBeVisible();
    await page.getByTestId('subnav-locations').click();
    await expect(page).toHaveURL(/\/admin\/spaces\/locations$/);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

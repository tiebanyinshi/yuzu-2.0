// 商品库浏览器验收（店主 2026-12-11，docs/PRODUCT_LIBRARY.md）：后台「商品库」四个页签走一遍。
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026。可重复执行：
//   · 第一条只看不改，各个尺寸都跑（清单、搜编码、归类弹窗点得到、档案抽屉）；会改数据的两条只在门店电脑跑。
//   · 归类只在「其他收费」这个一级下面来回换（编码不变，换完放回原处）；新建的类目名带时间，不会重名（类目不能删，只留在一次性演示库里）。
// 拦的缺陷：页面进不去或登记处没接上、清单里没有编码、搜编码搜不到、窄屏上「换类目」按钮被挤出屏幕、归类弹窗发不出去或换二级把编码换了、页签地址不对。
import { expect, type Page } from '@playwright/test';
import type { ProductLibrary } from '../src/shared/product-library';
import { diningTest } from './dining-setup';
import { ensureDish, ensureStation, offDish, offStation } from './dish-fixture';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
// 点到菜品管理去的那一条要餐饮功能开着（用完照原样还回去）
const test = diningTest();

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

/** 清单里的一行（按名称找） */
const rowOf = (page: Page, name: string) => page.getByTestId('product-table').locator('tbody tr').filter({ hasText: name });

test.describe('商品库', () => {
  test('清单：系统收费各有一个 QT 编码；按编码搜得到；归类弹窗点得开；档案抽屉写着编码', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/admin/products');
    await expect(page.getByRole('heading', { name: '商品库' })).toBeVisible();
    await expect(page.getByTestId('admin-nav-products')).toHaveText('商品库');
    const table = page.getByTestId('product-table');
    await expect(table.locator('tbody tr').first()).toBeVisible();

    // 搜编码：系统收费第一样（清单里固定的顺序，第一次同步时取的号）
    await page.getByTestId('product-search').fill('qt0001');
    await expect(table.locator('tbody tr')).toHaveCount(1);
    const row = rowOf(page, '低消补差');
    await expect(row).toContainText('QT0001');
    await expect(row).toContainText('其他收费 / 系统加收');
    await expect(row).toContainText('系统收费');

    // 归类弹窗：每个尺寸上「换类目」都点得到；这一条不提交
    await row.getByRole('button', { name: '换类目' }).click();
    const dialog = page.getByTestId('product-file-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('product-file-category')).toBeVisible();
    await page.getByRole('button', { name: '取消' }).click();
    await expect(dialog).toHaveCount(0);

    // 档案抽屉：编码
    await row.getByText('低消补差').click();
    const sheet = page.getByTestId('product-sheet');
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId('product-sheet-code')).toHaveText('QT0001');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    // 导出是一个下载链接
    await expect(page.getByTestId('product-export')).toHaveAttribute('href', '/api/admin/product-library/export');
  });

  test('菜的「去改名称、价格、上下架」直接打开菜品管理里这道菜的编辑框，能一下回到商品库', async ({ page, diningOwner }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建菜，只在门店电脑这一组执行一次');
    await login(page, 'linlan');
    const NAME = 'E2E 商品库试菜';
    const STATION = 'E2E 商品库档口';
    try {
      const itemId = await ensureDish(diningOwner, { name: NAME, stationId: await ensureStation(diningOwner, STATION), slot: 'restaurant:餐饮', price: 1900 });
      // 新建的菜要同步一次才进商品库（平时每分钟的任务做）
      expect((await diningOwner.post('/api/admin/product-library/sync')).ok()).toBe(true);
      await page.goto('/admin/products');
      const library = (await (await page.request.get('/api/admin/product-library')).json()) as ProductLibrary;
      const product = library.products.find((p) => p.sourceKind === 'service_item' && p.sourceKey === String(itemId));
      expect(product, '新建的菜在商品库里').toBeTruthy();
      await page.getByTestId('product-search').fill(NAME);
      await rowOf(page, NAME).getByText(NAME).first().click();
      const link = page.getByTestId('product-sheet').getByTestId('dish-manage-link');
      await expect(link).toHaveText('去改名称、价格、上下架');
      await link.click();
      await expect(page).toHaveURL(new RegExp(`/admin/dining/dishes\\?dish=${itemId}&`));
      await expect(page.getByRole('dialog', { name: `编辑菜品 · ${NAME}` })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('dishes-jump-back')).toHaveText('← 回到商品库');
    } finally {
      await offDish(diningOwner, NAME);
      await offStation(diningOwner, STATION);
    }
  });

  test('归类：同一个一级下面换二级，编码不变；换完放回原处；档案抽屉里有这样商品的改动记录', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会改数据的只跑一个尺寸');
    await login(page, 'linlan');
    await page.goto('/admin/products');
    await page.getByTestId('product-search').fill('qt0001');
    const row = rowOf(page, '低消补差');
    await expect(row).toContainText('其他收费 / 系统加收');

    await row.getByRole('button', { name: '换类目' }).click();
    const dialog = page.getByTestId('product-file-dialog');
    await expect(dialog).toBeVisible();
    await page.getByTestId('product-file-category').selectOption({ label: 'QT-99　其他收费 / 其他' });
    await page.getByTestId('product-file-submit').click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toContainText('其他收费 / 其他');
    await expect(row).toContainText('QT0001');
    await row.getByRole('button', { name: '换类目' }).click();
    await page.getByTestId('product-file-category').selectOption({ label: 'QT-01　其他收费 / 系统加收' });
    await page.getByTestId('product-file-submit').click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toContainText('其他收费 / 系统加收');

    // 档案抽屉：这样商品的改动记录（建档、归类）
    await row.getByText('低消补差').click();
    const sheet = page.getByTestId('product-sheet');
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId('product-sheet-code')).toHaveText('QT0001');
    await expect(sheet).toContainText('建档');
    await expect(sheet).toContainText('归类');
  });

  test('页签写进地址：类目（十个一级、能加二级）、编码规则、改动记录', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '页签与类目维护只跑一个尺寸');
    await login(page, 'linlan');
    await page.goto('/admin/products/categories');
    const pane = page.getByTestId('category-pane');
    await expect(pane).toBeVisible();
    for (const code of ['MD', 'AM', 'CP', 'FX', 'YL', 'SP', 'HY', 'TG', 'YH', 'QT']) await expect(page.getByTestId(`category-card-${code}`)).toBeVisible();
    await expect(page.getByTestId('category-row-AM-01')).toContainText('康疗');

    // 在「零售商品」下面加一个二级：门店加的从 21 号起自动排
    const name = `验收${String(Date.now()).slice(-8)}`;
    await page.getByTestId('category-add-SP').click();
    await expect(page.getByTestId('category-dialog')).toBeVisible();
    await page.getByTestId('category-name').fill(name);
    await page.getByTestId('category-save').click();
    await expect(page.getByTestId('category-dialog')).toHaveCount(0);
    const added = page.getByTestId('category-card-SP').locator('li').filter({ hasText: name });
    await expect(added).toBeVisible();
    await expect(added).toContainText(/SP-(2[1-9]|[3-9]\d)/);

    await page.getByTestId('subnav-rules').click();
    await expect(page).toHaveURL(/\/admin\/products\/rules$/);
    await expect(page.getByTestId('rules-pane')).toContainText('编码由系统自动发，不能手填、不能改');

    await page.getByTestId('subnav-changes').click();
    await expect(page).toHaveURL(/\/admin\/products\/changes$/);
    await expect(page.getByTestId('changes-table').locator('tbody tr').first()).toBeVisible();
  });
});

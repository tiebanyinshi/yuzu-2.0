// 柚子饭堂后台「导入一周菜单」的浏览器验收（店主 2026-12-12，docs/CANTEEN.md 第 7.1 节）：
// 后台「柚子饭堂 → 菜单」→「导入一周菜单」→ 选老版本的 .xls（tests/fixtures/xls/canteen-week.xls，自己造的样表，不是门店的真表）→ 选第一天 → 预览 → 导入。
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026；打开「员工食堂」模块（与 e2e-canteen 的门口终端一样）。可重复执行：
//   · 第一条只预览不导入，各个尺寸都跑（弹窗在窄屏上放得下、「导入」按钮点得到、一格里换行写的两道拆开、备注带出来）；
//   · 导入的那一条只在门店电脑跑：导到三周后的那一周，先存成草稿、再直接发布——每次跑两步都有要改的（上一次跑完是已发布）。
// 拦的缺陷：按钮或弹窗没接上、.xls 传不上去（文件选择不认 .xls、请求体太大被拒）、预览认错了周或餐次、导入以后菜单页没翻到那一周、草稿与发布没照选的写。
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const FIXTURE = fileURLToPath(new URL('../tests/fixtures/xls/canteen-week.xls', import.meta.url));

/** 店里的今天（上海）往后的第 weeks 个星期一 */
function mondayAfter(weeks: number) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (7 - ((d.getUTCDay() + 6) % 7)) + 7 * (weeks - 1));
  return d.toISOString().slice(0, 10);
}
const plus = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

async function openImport(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  expect((await page.request.put('/api/erp/modules', { data: { modules: { canteen: true } } })).status()).toBe(200);
  await page.goto('/admin/canteen?tab=menus');
  await expect(page.getByTestId('canteen-menus')).toBeVisible();
  await page.getByTestId('canteen-menu-import').click();
  await expect(page.getByTestId('menu-import')).toBeVisible();
}

async function previewWeek(page: Page, monday: string) {
  await page.getByTestId('menu-import-file').setInputFiles(FIXTURE);
  await expect(page.getByTestId('menu-import')).toContainText('canteen-week.xls（Excel 97–2003）');
  await page.getByTestId('menu-import-first-date').fill(monday);
  await page.getByTestId('menu-import-preview').click();
  await expect(page.getByTestId('menu-import-summary')).toBeVisible();
}

test.describe('柚子饭堂：导入一周菜单', () => {
  test('预览：老版本 .xls 认出 7 天午餐晚餐，一格换行写的拆成两道，备注带出来；不导入', async ({ page }) => {
    await openImport(page);
    const monday = mondayAfter(3);
    await previewWeek(page, monday);
    await expect(page.getByTestId('menu-import-summary')).toContainText('14');
    const fri = page.getByTestId(`menu-import-${plus(monday, 4)}-lunch`);
    await expect(fri).toContainText('土豆焖鸡');
    await expect(fri).toContainText('蒜蓉菜心');
    await expect(page.getByTestId(`menu-import-${plus(monday, 5)}-dinner`)).toContainText('酸菜鱼');
    await expect(page.getByTestId(`menu-import-${plus(monday, 6)}-dinner`)).toContainText('粉蒸肉');
    await expect(page.getByTestId('menu-import')).toContainText('如当天食材到货有变化，则菜单会做灵活调整');
    await expect(page.getByTestId('menu-import-issues')).toHaveCount(0);
    // 窄屏上「导入」按钮也点得到（滚得到、没被挤出去）
    const apply = page.getByTestId('menu-import-apply');
    await apply.scrollIntoViewIfNeeded();
    await expect(apply).toBeEnabled();
    await expect(apply).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('menu-import')).toHaveCount(0);
  });

  test('导入：先存成草稿，再直接发布；菜单页翻到那一周、照选的写', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会改数据的只跑一个尺寸');
    await openImport(page);
    const monday = mondayAfter(3);
    const cell = page.getByTestId(`canteen-menu-${plus(monday, 4)}-lunch`);

    await page.getByRole('radio', { name: '存成草稿' }).click();
    await previewWeek(page, monday);
    await expect(page.getByTestId('menu-import-apply')).toHaveText('导入 14 份菜单');
    await page.getByTestId('menu-import-apply').click();
    await expect(page.getByTestId('menu-import')).toHaveCount(0);
    await expect(cell).toContainText('草稿');
    await expect(cell).toContainText('土豆焖鸡');
    await expect(cell).toContainText('林岚');

    await page.getByTestId('canteen-menu-import').click();
    await previewWeek(page, monday);
    await expect(page.getByTestId('menu-import-apply')).toHaveText('导入 14 份菜单');
    await page.getByTestId('menu-import-apply').click();
    await expect(page.getByTestId('menu-import')).toHaveCount(0);
    await expect(cell).toContainText('已发布');
    await expect(page.getByTestId(`canteen-menu-${plus(monday, 6)}-dinner`)).toContainText('已发布');
  });
});

// 信息管理 → 分类与编码（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.1 节）：选小类自动编号、名称相近先提醒、换小类换编码旧编码搜得到、
// 没归类的整批归、没收到结果的不会建出两样。
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page, username: string, landing: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('heading', { name: landing })).toBeVisible({ timeout: 30_000 });
}

const PHONE = { width: 360, height: 800 };
const stamp = () => `${Date.now() % 1_000_000}${Math.floor(Math.random() * 90 + 10)}`;
const openNew = async (page: Page, name: string, category: string) => {
  await page.goto('/erp/info');
  await page.getByRole('button', { name: '新增物料' }).click();
  const dialog = page.getByRole('dialog', { name: '新增物料' });
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill(name);
  // Esc 只收起下拉，窗口和填好的名称都还在
  await dialog.getByTestId('material-category').click();
  await expect(dialog.getByTestId('material-category-search')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog.getByTestId('material-category-search')).toBeHidden();
  await expect(dialog.getByRole('textbox', { name: '名称', exact: true })).toHaveValue(name);
  await dialog.getByTestId('material-category').click();
  await dialog.getByTestId(`material-category-${category}`).click();
  await dialog.getByRole('textbox', { name: '库存单位', exact: true }).fill('个');
  await dialog.getByRole('textbox', { name: '采购单位', exact: true }).fill('个');
  return dialog;
};
const save = (page: Page) => page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();

test.describe('分类与编码', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会建 SKU 的流程只在门店电脑尺寸执行一次');

  test('选小类自动编号；相近的先提醒；换小类换编码，旧编码搜得到', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const name = `验收纸巾${stamp()}`;
    let dialog = await openNew(page, name, '0204');
    await save(page);
    await expect(dialog).toBeHidden();
    const row = page.getByRole('row', { name: new RegExp(name) });
    await expect(row).toContainText(/0204\d{6}/);
    await expect(row).toContainText('日常消耗品/纸制品');
    const code = /0204\d{6}/.exec(await row.innerText())![0];

    // 名字几乎一样：先提醒，写明是哪一样；确认不是同一样才建
    dialog = await openNew(page, `${name}。`, '0204');
    await save(page);
    await expect(dialog.getByTestId('material-similar')).toContainText(code);
    await dialog.getByRole('button', { name: '取消' }).click();

    // 换到另一个小类：默认一起换编码
    await row.click();
    dialog = page.getByRole('dialog', { name: `编辑物料 · ${name}` });
    await dialog.getByTestId('material-category').click();
    await dialog.getByTestId('material-category-0704').click();
    await expect(dialog.getByTestId('material-recode')).toContainText(code);
    await save(page);
    await expect(dialog).toBeHidden();
    await page.getByLabel('搜索物品资料').fill(code);
    await expect(page.getByRole('row', { name: new RegExp(name) })).toContainText(/0704\d{6}/);
  });

  test('断网没收到结果：留在窗口里查回，只建了一样', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const name = `断网验收${stamp()}`;
    const dialog = await openNew(page, name, '0205');
    // 服务端写进去了、回答丢在路上
    await page.route('**/api/inventory/materials', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await route.fetch();
      await route.abort('connectionreset');
    });
    await save(page);
    await expect(dialog).toBeHidden({ timeout: 20_000 });
    const list = (await (await page.request.get('/api/inventory/materials')).json()) as { name: string }[];
    expect(list.filter((m) => m.name === name)).toHaveLength(1);
  });

  test('没归类的按原来的分类整批归，编码不变；手机宽度也放得下', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const text = `旧类${stamp()}`;
    const code = `OLD${stamp()}`;
    const made = await page.request.post('/api/inventory/materials', { data: { code, name: `归类${code}`, category: text, inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: 1000 } });
    expect(made.ok()).toBe(true);
    await page.setViewportSize(PHONE);
    await page.goto('/erp/info/categories');
    await expect(page.getByTestId('category-row-0202')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
    await page.getByTestId('unclassified-start').click();
    const pick = page.getByTestId(`unclassified-pick-${text}`);
    await pick.click();
    await page.getByTestId(`unclassified-pick-${text}-0801`).click();
    await expect(pick).toContainText('0801');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
    // 演示库里别的组可能带着建议：这条用例只写自己那一组
    await page.route('**/material-categories/assign', async (route) => {
      const body = route.request().postDataJSON() as { groups: { text: string }[] };
      await route.continue({ postData: JSON.stringify({ ...body, groups: body.groups.filter((g) => g.text === text) }) });
    });
    await page.getByTestId('unclassified-save').click();
    await expect(page.getByTestId(`unclassified-${text}`)).toHaveCount(0);
    const list = (await (await page.request.get('/api/inventory/materials')).json()) as { code: string; category: string }[];
    expect(list.find((m) => m.code === code)?.category).toBe('办公用品/办公用具类');
  });
});

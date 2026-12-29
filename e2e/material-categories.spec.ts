// 信息管理 → 分类与编码（店主 2026-12-25、2026-12-26，docs/DEPT_ASSETS.md 第 3.1 节）：选小类自动编 8 位编码、名称相近先提醒、改小类编码跟着换、
// 没归类的按名称先分好、人核对以后归类换编码、没收到结果的不会建出两样。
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
  await dialog.getByRole('textbox', { name: '规格', exact: true }).fill('通用');
  await dialog.getByRole('textbox', { name: '库存单位', exact: true }).fill('个');
  await dialog.getByRole('textbox', { name: '采购单位', exact: true }).fill('个');
  return dialog;
};
const save = (page: Page) => page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();

test.describe('分类与编码', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会建 SKU 的流程只在门店电脑尺寸执行一次');

  test('选小类自动编号；相近的先提醒；改到别的小类，编码跟着换、旧编码搜得到', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const name = `验收纸巾${stamp()}`;
    let dialog = await openNew(page, name, '0407');
    await save(page);
    await expect(dialog).toBeHidden();
    const row = page.getByRole('row', { name: new RegExp(name) });
    await expect(row).toContainText(/0407\d{4}/);
    await expect(row).toContainText('客用消耗品/卫生纸品');
    const code = /0407\d{4}/.exec(await row.innerText())![0];

    // 名字几乎一样：先提醒，写明是哪一样；确认不是同一样才建
    dialog = await openNew(page, `${name}。`, '0407');
    await save(page);
    await expect(dialog.getByTestId('material-similar')).toContainText(code);
    await dialog.getByRole('button', { name: '取消' }).click();

    // 换到另一个小类：先写明编码会换，不给手工改；保存后换好，旧编码搜得到
    await row.click();
    dialog = page.getByRole('dialog', { name: `编辑物料 · ${name}` });
    await dialog.getByTestId('material-category').click();
    await dialog.getByTestId('material-category-0907').click();
    await expect(dialog.getByTestId('material-recode')).toHaveCount(0);
    await expect(dialog.getByRole('textbox', { name: '编码', exact: true })).toBeDisabled();
    await expect(dialog.getByTestId('material-code-change')).toContainText(`${code} → 0907 开头的新编码`);
    await save(page);
    await expect(dialog).toBeHidden();
    await page.getByLabel('搜索物品资料').fill(code);
    const moved = page.getByRole('row', { name: new RegExp(name) });
    await expect(moved).toContainText('运营器具及设备/清洁工具及容器');
    await expect(moved).toContainText(/0907\d{4}/);
    // 换回去：写明拿回以前的号
    await moved.click();
    await dialog.getByTestId('material-category').click();
    await dialog.getByTestId('material-category-0407').click();
    await expect(dialog.getByTestId('material-code-change')).toContainText(`→ ${code}（以前在这个小类用过的）`);
    await dialog.getByRole('button', { name: '取消' }).click();
  });

  test('必填的没填齐不让建，写明缺什么；领用单位先跟着库存单位，改成别的要填换算', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const name = `必填验收${stamp()}`;
    const dialog = await openNew(page, name, '0403');
    await dialog.getByTestId('material-spec').fill('');
    await dialog.getByRole('textbox', { name: '采购单位', exact: true }).fill('');
    await save(page);
    await expect(dialog.getByRole('alert')).toContainText('没填规格型号');
    await expect(dialog.getByRole('alert')).toContainText('没填采购单位');
    await dialog.getByTestId('material-spec').fill('5 L/桶');
    await dialog.getByRole('textbox', { name: '库存单位', exact: true }).fill('毫升');
    await expect(dialog.getByTestId('material-issue-unit')).toHaveValue('毫升');
    await dialog.getByRole('textbox', { name: '采购单位', exact: true }).fill('桶');
    await dialog.getByRole('textbox', { name: '1 桶 =', exact: true }).fill('5000');
    await dialog.getByTestId('material-issue-unit').fill('升');
    await save(page);
    await expect(dialog.getByRole('alert')).toContainText('领用换算要填');
    await dialog.getByTestId('material-issue-factor').fill('1000');
    await dialog.getByTestId('material-brand').fill('示例牌');
    await save(page);
    await expect(dialog).toBeHidden();
    const row = page.getByRole('row', { name: new RegExp(name) });
    await expect(row).toContainText('品牌 示例牌');
    await expect(row).toContainText('领用：1 升 = 1,000 毫升');
  });

  test('《SKU 录入》表直接导：不填流水号，系统接着编号；缺的、对不上的逐行写明，好的照建', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const n = stamp();
    const head = '商品名称,规格型号,建档大类,建档小类,库存单位,采购单位,采购换算,领用单位,领用换算,参考采购价,品牌,常用部门';
    const at = '08 工程物资,0802 水质检测耗材';
    const csv = [head, `验收缺项${n},,${at},包,箱,,包,1,,,`, `验收试纸${n},通用,${at},包,箱,24,包,1,48.125,示例牌,前厅`].join('\n');
    await page.goto('/inventory/materials/import');
    await page.getByTestId('material-import-file').setInputFiles({ name: 'SKU录入.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByTestId('material-import-preview').click();
    const preview = page.getByTestId('material-import-preview-result');
    await expect(preview).toContainText('《SKU 录入》表');
    await expect(preview).toContainText('能建 1');
    await expect(page.getByTestId('material-import-not-sku')).toHaveCount(0);
    for (const w of ['没填规格型号', '采购换算']) await expect(page.getByTestId('material-import-failed')).toContainText(w);
    await expect(page.getByTestId('material-import-warnings')).toContainText('按 48.13 元记');
    await expect(page.getByTestId('material-import-numbered')).toContainText(new RegExp(`第 3 行 0802\\d{4} 验收试纸${n}`));
    await page.getByTestId('material-import-apply').click();
    await expect(page.getByTestId('material-import-result')).toContainText('建了 1 样');
    const numbered = page.getByTestId('material-import-result-numbered');
    await expect(numbered).toContainText(new RegExp(`第 3 行 0802\\d{4} 验收试纸${n}`));
    const code = /0802\d{4}/.exec(await numbered.innerText())![0];
    await page.goto('/erp/info');
    await page.getByLabel('搜索物品资料').fill(`验收试纸${n}`);
    const row = page.getByRole('row', { name: new RegExp(`验收试纸${n}`) });
    await expect(row).toContainText('品牌 示例牌');
    await expect(row).toContainText(code);
  });

  test('《SKU 录入》表内有重复项：醒目提醒后支持每组只导入一项并可切换保留行', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const n = stamp();
    const head = '商品名称,规格型号,建档大类,建档小类,库存单位,采购单位,采购换算,领用单位,领用换算,参考采购价';
    const at = '08 工程物资,0802 水质检测耗材';
    const csv = [
      head,
      `重复虫草${n},通用,${at},包,包,1,包,1,10`, // 第 2 行
      `重复小葱${n},通用,${at},包,包,1,包,1,3`, // 第 3 行
      `重复虫草${n},通用,${at},包,包,1,包,1,15`, // 第 4 行（与第 2 行重复，价格不同）
      `重复小葱${n},通用,${at},包,包,1,包,1,4`, // 第 5 行（与第 3 行重复）
    ].join('\n');
    await page.goto('/inventory/materials/import');
    await page.getByTestId('material-import-file').setInputFiles({ name: 'SKU重复.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByTestId('material-import-preview').click();
    // 重复项走独立提醒，不当成失败的问题行
    await expect(page.getByTestId('material-import-problems')).toHaveCount(0);
    await expect(page.getByTestId('material-import-duplicate-notice')).toContainText('表里有 2 项重复');
    await expect(page.getByTestId('material-import-duplicate-notice')).toContainText(`重复虫草${n}`);
    // 没勾确认不能写入
    await expect(page.getByTestId('material-import-apply')).toBeDisabled();
    await expect(page.getByTestId('material-import-blocked')).toContainText('重复项每组只导入一项');
    // 切换第 2 行这组改为保留第 4 行（参考价 15 元）
    await page.getByTestId('material-import-dup-2-4').click();
    await expect(page.getByTestId('material-import-numbered')).toContainText(new RegExp(`第 4 行 0802\\d{4} 重复虫草${n}`));
    await expect(page.getByTestId('material-import-skipped')).toContainText('第 2 行');
    // 勾选确认「重复项每组只导入一项」后写入
    await page.getByTestId('material-import-confirm-dedupe').click();
    const applyBtn = page.getByTestId('material-import-apply');
    await expect(applyBtn).toBeEnabled();
    await expect(applyBtn).toContainText('重复项只导入一项（建 2 样物料）');
    await applyBtn.click();
    await expect(page.getByTestId('material-import-result')).toContainText('建了 2 样，跳过 2 行');
    await expect(page.getByTestId('material-import-result-failed')).toHaveCount(0);
    await page.goto('/erp/info');
    await page.getByLabel('搜索物品资料').fill(`重复虫草${n}`);
    await expect(page.getByRole('row', { name: new RegExp(`重复虫草${n}`) })).toContainText('15.00');
  });

  test('价格那一列的公式坏了：写入按钮上面写明原因和怎么改，不能写入', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const n = stamp();
    const head = '商品名称,规格型号,建档大类,建档小类,库存单位,采购单位,采购换算,领用单位,领用换算,参考采购价';
    const csv = [head, ...[1, 2].map((i) => `公式验收${n}${i},通用,08 工程物资,0802 水质检测耗材,包,包,1,包,1,#REF!`)].join('\n');
    await page.goto('/inventory/materials/import');
    await page.getByTestId('material-import-file').setInputFiles({ name: 'SKU录入.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByTestId('material-import-preview').click();
    const notice = page.getByTestId('material-import-formula-errors');
    for (const w of ['参考采购价 · 2 行', '#REF!', '工作表或格子被删掉了', '粘贴为数值']) await expect(notice).toContainText(w);
    await expect(page.getByTestId('material-import-failed')).toContainText('参考采购价的公式坏了');
    await expect(page.getByTestId('material-import-apply')).toBeDisabled();
  });

  test('断网没收到结果：留在窗口里查回，只建了一样', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const name = `断网验收${stamp()}`;
    const dialog = await openNew(page, name, '0701');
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

  test('没归类的按名称先分好：核对、改到别的小类、确认以后换成新编码，旧编码搜得到；手机宽度也放得下', async ({ page }) => {
    await login(page, 'linlan', '会员工作台');
    const mark = stamp();
    const make = async (name: string) => {
      const code = `OLD${stamp()}`;
      const made = await page.request.post('/api/inventory/materials', { data: { code, name, category: '旧类', inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: 1000 } });
      expect(made.ok()).toBe(true);
      return { id: ((await made.json()) as { id: number }).id, code };
    };
    const mop = await make(`验收${mark}平板拖把`);
    const odd = await make(`验收${mark}说不清`);
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
    await page.setViewportSize(PHONE);
    await page.goto('/erp/info/categories');
    await expect(page.getByTestId('category-row-0202')).toBeVisible();
    await fits();
    await page.getByTestId('unclassified-start').click();
    await page.getByTestId('unclassified-search').fill(mark);
    await expect(page.getByTestId('unclassified-0907')).toContainText('平板拖把');
    // 没把握的改到人选的小类
    await page.getByTestId(`unclassified-item-${odd.id}`).check();
    await page.getByTestId('unclassified-move-none').click();
    await page.getByTestId('unclassified-move-none-0801').click();
    await expect(page.getByTestId('unclassified-0801')).toContainText('说不清');
    await fits();
    await page.getByTestId('unclassified-check-0907').check();
    await page.getByTestId('unclassified-check-0801').check();
    // 演示库里别的 SKU 可能也分在这两组：这条用例只写自己那两样
    await page.route('**/material-categories/assign', async (route) => {
      const body = route.request().postDataJSON() as { groups: { categoryId: number; materialIds: number[] }[] };
      const groups = body.groups.map((g) => ({ ...g, materialIds: g.materialIds.filter((id) => id === mop.id || id === odd.id) })).filter((g) => g.materialIds.length);
      await route.continue({ postData: JSON.stringify({ ...body, groups }) });
    });
    await page.getByTestId('unclassified-save').click();
    await page.getByTestId('unclassified-confirm').click();
    await expect(page.getByTestId(`unclassified-item-${mop.id}`)).toHaveCount(0);
    const list = (await (await page.request.get('/api/inventory/materials')).json()) as { id: number; code: string; category: string; formerCodes: string[] }[];
    const of = (id: number) => list.find((m) => m.id === id)!;
    expect(of(mop.id)).toMatchObject({ category: '运营器具及设备/清洁工具及容器', formerCodes: [mop.code] });
    expect(of(mop.id).code).toMatch(/^0907\d{4}$/);
    expect(of(odd.id).code).toMatch(/^0801\d{4}$/);
    await page.goto('/erp/info');
    await page.getByLabel('搜索物品资料').fill(mop.code);
    await expect(page.getByText(of(mop.id).code).first()).toBeVisible();
  });
});

test('SKU 待核对列出旧档案缺项，能与搜索及停用筛选一起用，触屏看得全', async ({ page }) => {
  await login(page, 'linlan', '会员工作台');
  const code = `AUD${stamp()}`;
  const made = await page.request.post('/api/inventory/materials', { data: { code, name: `验收档案${code}`, category: '旧类', inventoryUnit: '个', purchaseUnit: '个', purchaseFactorMilli: 1000 } });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: number };
  await page.goto('/erp/info');
  const filter = page.getByTestId('material-review-filter');
  await expect(filter).toBeEnabled({ timeout: 20_000 });
  const q = page.getByLabel('搜索物品资料');
  await q.fill(code);
  await filter.focus();
  await page.keyboard.press('Enter');
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
  const reason = page.getByTestId(`material-review-${id}`);
  await expect(reason).toContainText('没选建档小类');
  await expect(reason).toContainText('没填规格型号');
  await expect(reason).toContainText('领用单位');
  for (const [width, height] of [
    [1920, 1080],
    [1280, 720],
    [1355, 903],
    [360, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(reason).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.getByTestId('material-status-filter').selectOption('inactive');
  await expect(reason).toHaveCount(0);
  await page.getByTestId('material-filter-clear').click();
  await expect(filter).toHaveAttribute('aria-pressed', 'false');
  await expect(q).toHaveValue('');
});

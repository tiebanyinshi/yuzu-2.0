// SKU 维护：导出、按表更新、表里带商品图、列表小图（店主 2026-12-27「三样都做」，docs/ERP_V11.md 第 4.7 节）。
//   · 两种导出是两个入口、两份文件；没图的那一份补上图导回来，列表上就看得到图，「没有图」里不再有它；
//   · 全部的那一份改一格，按表更新导回来，预览写明改了什么，别的不动；
//   · 有图传不上去：先停下来写明是哪一行，可以不带它继续。
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { png, wpsSheet, type WpsCell } from '../tests/wps-sheet';
import { passPortal } from './portal';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

/** 建几样归好类的物料，返回编码；名称带上这一次的记号，好搜 */
async function addMaterials(page: Page, mark: string, n: number): Promise<{ id: number; code: string; name: string }[]> {
  const cats = (await (await page.request.get('/api/inventory/material-categories')).json()) as { rows: { id: number; code: string }[] };
  const categoryId = cats.rows.find((c) => c.code === '0907')!.id;
  const out: { id: number; code: string; name: string }[] = [];
  for (let i = 1; i <= n; i++) {
    const unit = { inventoryUnit: '把', purchaseUnit: '把', purchaseFactorMilli: 1000, issueUnit: '把', issueFactorMilli: 1000 };
    const r = await page.request.post('/api/inventory/materials', {
      data: { clientKey: crypto.randomUUID(), confirmSimilar: true, name: `${mark}拖把${i}`, specification: `${i} 号`, categoryId, ...unit },
    });
    expect(r.status(), await r.text()).toBe(201);
    out.push((await r.json()) as { id: number; code: string; name: string });
  }
  return out;
}

/** 点「导出」里的一样，读回来：第 3 行起是表头和数据 */
async function exported(page: Page, kind: 'all' | 'no-image'): Promise<WpsCell[][]> {
  await page.getByTestId('material-export-btn').click();
  const waiting = page.waitForEvent('download');
  await page.getByTestId(`material-export-${kind}`).click();
  const cells = readXlsx(await readFile(await (await waiting).path())).sheets[0]!.rows;
  await page.keyboard.press('Escape');
  const width = Math.max(...cells.get(3)!.keys()) + 1;
  return Array.from({ length: Math.max(...cells.keys()) }, (_, r) => Array.from({ length: width }, (__, c) => cells.get(r + 1)?.get(c)?.value as WpsCell));
}

async function importSheet(page: Page, name: string, buffer: Buffer, mode?: string) {
  await page.getByTestId('material-import-link').click();
  if (mode) await page.getByRole('radiogroup', { name: '导入方式' }).getByRole('radio', { name: mode }).click();
  await page.getByTestId('material-import-file').setInputFiles({ name, mimeType: XLSX, buffer });
  await page.getByTestId('material-import-preview').click();
  await expect(page.getByTestId('material-import-preview-result')).toBeVisible({ timeout: 30_000 });
}

test.describe('SKU 导出、带图导入', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建物料、上传图片，只在门店电脑这一组跑一次');
  });

  test('未有商品图的导出来，补上图导回去：列表上看得到图，「没有图」里不再有它', async ({ page }) => {
    await login(page);
    const mark = `图${Date.now().toString(36).slice(-5)}`;
    const [a, b] = await addMaterials(page, mark, 2);
    await page.goto('/erp/info');
    const box = page.getByTestId('info-materials');
    await box.getByLabel('搜索物品资料').fill(mark);
    const filter = box.getByTestId('material-photo-filter');
    await filter.selectOption('without');
    await expect(box.getByTestId(`material-thumb-none-${a!.id}`)).toBeVisible();
    await expect(box.getByTestId(`material-thumb-none-${b!.id}`)).toBeVisible();

    const rows = await exported(page, 'no-image');
    const head = rows[2]!;
    const row = rows.find((r) => r[0] === a!.code)!;
    row[head.indexOf('商品图1（封面）')] = 'ID_A';
    await importSheet(page, '未有商品图物料信息.xlsx', wpsSheet(rows, { ID_A: png(1) }));
    await expect(page.getByTestId('material-import-preview-result')).toContainText('商品图 1 张（1 样）');
    await expect(page.getByTestId('material-import-pictures')).toContainText(a!.code);
    await page.getByTestId('material-import-apply').click();
    await expect(page.getByTestId('material-import-result')).toContainText('加了 1 张商品图（1 样）', { timeout: 20_000 });

    await page.goto('/erp/info');
    await box.getByLabel('搜索物品资料').fill(mark);
    const thumb = box.getByTestId(`material-thumb-${a!.id}`);
    await expect(thumb).toBeVisible();
    // 点小图是看大图，不会打开编辑
    await thumb.click();
    const photo = page.getByRole('dialog', { name: a!.name });
    await expect(photo.getByTestId('material-photo')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await filter.selectOption('without');
    await expect(box.getByTestId(`material-thumb-none-${b!.id}`)).toBeVisible();
    await expect(thumb).toHaveCount(0);
    await filter.selectOption('with');
    await expect(thumb).toBeVisible();
    await expect(box.getByTestId(`material-thumb-none-${b!.id}`)).toHaveCount(0);
  });

  test('全部的导出来改一格，按表更新导回去：预览写明改了什么，没改的不动；选追加时说该选哪个', async ({ page }) => {
    await login(page);
    const mark = `改${Date.now().toString(36).slice(-5)}`;
    const [a] = await addMaterials(page, mark, 2);
    await page.goto('/erp/info');
    const rows = await exported(page, 'all');
    const head = rows[2]!;
    const mine = rows.filter((r) => String(r[1] ?? '').startsWith(mark));
    expect(mine).toHaveLength(2);
    mine.find((r) => r[0] === a!.code)![head.indexOf('规格型号')] = '加厚';
    const file = wpsSheet([...rows.slice(0, 3), ...mine], {});
    await importSheet(page, 'SKU物料信息.xlsx', file);
    await expect(page.getByTestId('material-import-blocked')).toContainText('导入方式选「按表更新」');
    await page.getByRole('radiogroup', { name: '导入方式' }).getByRole('radio', { name: '按表更新' }).click();
    await page.getByTestId('material-import-preview').click();
    const changes = page.getByTestId('material-import-changes');
    await expect(changes).toContainText('规格 1 号 → 加厚');
    await expect(changes.getByRole('listitem')).toHaveCount(1);
    await expect(page.getByTestId('material-import-preview-result')).toContainText('和现在一样 1');
    await page.getByTestId('material-import-apply').click();
    await expect(page.getByTestId('material-import-result')).toContainText('按表更新：建了 0 样、改了 1 样', { timeout: 20_000 });
    const now = (await (await page.request.get(`/api/inventory/materials/${a!.id}`)).json()) as { specification: string; name: string };
    expect(now).toMatchObject({ specification: '加厚', name: a!.name });
  });

  test('有图传不上去：先不写，写明是哪一行；可以不带它继续', async ({ page }) => {
    await login(page);
    const mark = `断${Date.now().toString(36).slice(-5)}`;
    const [a] = await addMaterials(page, mark, 1);
    await page.goto('/erp/info');
    let writes = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/api/inventory/material-imports')) writes += 1;
    });
    await page.route('**/api/erp/images', (route) => route.fulfill({ status: 400, json: { error: { code: 'IMAGE_BAD', message: '图片存不下' } } }));
    const rows: WpsCell[][] = [
      ['编码', '名称', '库存单位', '商品图'],
      [a!.code, a!.name, '把', 'ID_A'],
      [`E2E${mark.slice(1).toUpperCase()}`, `${mark}新拖把`, '把', 'ID_B'],
    ];
    await importSheet(page, '带图.xlsx', wpsSheet(rows, { ID_A: png(1), ID_B: png(2) }));
    await page.getByTestId('material-import-apply').click();
    const lost = page.getByTestId('material-import-lost');
    await expect(lost).toContainText('有 2 张图没传上去，还没写入');
    await expect(lost).toContainText('第 2 行');
    await expect(lost).toContainText('图片存不下');
    expect(writes).toBe(0);
    await page.getByTestId('material-import-skip-lost').click();
    await expect(page.getByTestId('material-import-result')).toContainText('建了 1 样', { timeout: 20_000 });
    await expect(page.getByTestId('material-import-result-warnings')).toContainText('没传上来');
    expect(writes).toBe(1);
  });
});

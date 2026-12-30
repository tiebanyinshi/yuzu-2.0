// 店主 2026-12-15 转来《工作台优化需求》（docs/EMENU_STUDIO_1215.md 第 6 节验收）的浏览器验收：只在「门店电脑」这一组执行。
//   工作台「版式 → 两菜 · 错落」看示例菜：
//     第 3 条 选第 1 道的图、Ctrl 点第 2 道的图，「顶对齐」：第 2 道的图上边对到第 1 道的；撤回；
//     第 1 条 选第 1 道的菜名价格 Ctrl + C，选第 2 道的 Ctrl + V：第 2 道的宽变成第 1 道的；撤回；
//     第 4 条「+ 添加版式」照现有的复制一份，列表里多一种、选中它；「导出版式文件」下载下来，再「上传版式文件」加进来，多出第二种；
//   第 2 条 普通画布插入文字：字少框窄、字多框宽（宽高跟着字）。
//   2026-12-16 自定义版式（docs/EMENU_STUDIO_1216.md 第 6 节）：「+ 添加版式」新建两道、每道两张图，列表里多一种、画布上有第 2 张图。
// 会写工作台的草稿（用完放回内置的默认版面，不发布）。只在独立演示库。可重复执行。
import { expect, test, type Page } from '@playwright/test';
import type { EmenuAdmin } from '../src/shared/emenu';
import { defaultStudioDoc, type StudioState } from '../src/shared/studio';
import { loginThroughPortal as login } from './portal';

async function resetDraft(page: Page): Promise<boolean> {
  const res0 = await page.request.get('/api/studio/emenu');
  expect(res0.ok()).toBe(true);
  const s = (await res0.json()) as StudioState;
  const res = await page.request.put('/api/studio/emenu/draft', { data: { rev: s.draft.rev, doc: defaultStudioDoc('emenu') } });
  return res.ok();
}

const CATEGORY = 'E2E 版式下拉';

/** 后台「分类与版面」要有一个分类才有版式下拉：一个都没有时建一个，返回收尾（停用它）。不靠同一通道里先跑的用例留下的分类 */
async function ensureCategory(page: Page): Promise<() => Promise<void>> {
  const read = async () => {
    const res = await page.request.get('/api/admin/emenu');
    expect(res.ok(), await res.text()).toBe(true);
    return ((await res.json()) as EmenuAdmin).categories;
  };
  if ((await read()).length) return async () => {};
  const made = await page.request.post('/api/admin/emenu/categories', { data: { name: CATEGORY, nameEn: '', periods: [], window: null, sortOrder: 0, active: true } });
  expect(made.ok(), await made.text()).toBe(true);
  return async () => {
    const c = (await read()).find((x) => x.name === CATEGORY)!;
    const res = await page.request.put(`/api/admin/emenu/categories/${c.id}`, {
      data: { name: CATEGORY, nameEn: c.nameEn, periods: [], window: null, sortOrder: c.sortOrder, active: false, version: c.version },
    });
    expect(res.ok(), await res.text()).toBe(true);
  };
}

test.describe('2026-12-15 工作台：顶对齐、复制粘贴、添加版式、文本框跟着字', () => {
  test.use({ actionTimeout: 10_000 });
  test('版式里顶对齐与复制粘贴、添加 / 导出 / 上传版式；普通画布文本框跟着字（会写草稿，不发布）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '整套流程只跑一次');
    test.setTimeout(180_000);
    await login(page, 'linlan');
    expect(await resetDraft(page)).toBe(true);
    const canvas = page.getByTestId('studio-template-canvas');
    const slotBox = async (key: string) => (await canvas.locator(`[data-studio-slot="${key}"]`).first().boundingBox())!;
    try {
      await page.goto('/studio/emenu');
      await expect(page.getByTestId('studio-canvas')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('studio-tab-templates').click();
      await page.getByTestId('studio-layout-duo_stagger').click();
      // 示例菜（整页）：改的是整种版式，与演示库排了哪些页无关
      await page.getByTestId('studio-template-page').selectOption('-1');

      // 第 3 条：顶对齐
      const a0 = await slotBox('a.photo');
      const b0 = await slotBox('b.photo');
      expect(Math.abs(b0.y - a0.y)).toBeGreaterThan(50);
      await page.getByTestId('studio-slot-item-a.photo').click();
      await page.keyboard.down('Control');
      await page.mouse.click(b0.x + b0.width / 2, b0.y + b0.height * 0.75);
      await page.keyboard.up('Control');
      await expect(page.getByTestId('studio-align')).toBeVisible();
      await page.getByTestId('studio-align-top').click();
      await expect.poll(async () => Math.abs((await slotBox('b.photo')).y - a0.y)).toBeLessThan(1);
      expect(Math.abs((await slotBox('a.photo')).y - a0.y)).toBeLessThan(1);
      await page.getByTestId('studio-edit-undo').click();
      await expect.poll(async () => Math.abs((await slotBox('b.photo')).y - b0.y)).toBeLessThan(1);

      // 第 1 条：复制第 1 道的菜名价格，贴到第 2 道：宽照第 1 道的，位置照第 2 道原来的
      const at = await slotBox('a.text');
      const bt = await slotBox('b.text');
      expect(Math.abs(at.width - bt.width)).toBeGreaterThan(10);
      await page.getByTestId('studio-slot-item-a.text').click();
      await page.keyboard.press('Control+c');
      await page.getByTestId('studio-slot-item-b.text').click();
      await page.keyboard.press('Control+v');
      await expect.poll(async () => Math.abs((await slotBox('b.text')).width - at.width)).toBeLessThan(1);
      expect(Math.abs((await slotBox('b.text')).x - bt.x)).toBeLessThan(1);
      await page.getByTestId('studio-edit-undo').click();
      await expect.poll(async () => Math.abs((await slotBox('b.text')).width - bt.width)).toBeLessThan(1);

      // 第 4 条：添加版式（照现有的复制一份）
      await page.getByTestId('studio-layout-add').click();
      await expect(page.getByTestId('studio-layout-add-dialog')).toBeVisible();
      // 2026-12-16 起打开时是「新建」（自定义版式）：点「照现有的复制一份」
      await page.getByTestId('studio-layout-copy').click();
      await page.getByTestId('studio-layout-name').fill('E2E 宽图');
      await page.getByTestId('studio-layout-add-confirm').click();
      const customs = page.locator('[data-testid="studio-layout-grids"] [data-testid^="studio-layout-custom-"]');
      await expect(customs).toHaveCount(1);
      await expect(customs.first()).toContainText('E2E 宽图');
      await expect(customs.first()).toHaveClass(/bg-pine-tint/);
      // 两套入口已统一到一个「自定义」分组，不再单独出现「新增的」分组与右侧旧切换入口
      await expect(page.getByTestId('studio-layout-customs')).toHaveCount(0);
      await expect(page.getByTestId('studio-page-variant')).toHaveCount(0);
      // 导出版式文件，再上传加进来：多出第二种（名字不撞）
      const download = page.waitForEvent('download');
      await page.getByTestId('studio-layout-export').click();
      const file = await (await download).path();
      await page.getByTestId('studio-layout-add').click();
      await page.getByTestId('studio-layout-file').setInputFiles(file);
      await expect(page.getByTestId('studio-layout-file-info')).toContainText('两菜');
      await page.getByTestId('studio-layout-add-confirm').click();
      await expect(customs).toHaveCount(2);
      await expect(page.getByTestId('studio-templates')).toContainText('E2E 宽图 2');
      // 不是版式文件的说清楚
      await page.getByTestId('studio-layout-add').click();
      await page.getByTestId('studio-layout-file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"hello":1}') });
      await expect(page.getByTestId('studio-layout-add-error')).toContainText('不是工作台导出的版式文件');
      await page.keyboard.press('Escape');

      // 第 2 条：普通画布插入文字，宽高跟着字
      await page.getByTestId('studio-tab-insert').click();
      await page.getByTestId('studio-insert-text').click();
      const zh = page.getByTestId('studio-text-zh');
      await zh.fill('E2E短');
      // 只找这段文字自己：画布上有真实的菜单页时（CI 同一通道里先跑的用例留下的页），新插入的文字钉在这一页、画在页里，
      // 外层的功能块（data-studio-block，例如整页的 menu.pages）也包着它，不能算进来
      const node = (text: string) => page.locator('[data-testid="studio-canvas"] [data-studio-node]:not([data-studio-block])').filter({ has: page.locator('[data-studio-text]', { hasText: text }) });
      await expect(node('E2E短')).toBeVisible();
      const short = (await node('E2E短').boundingBox())!;
      await zh.fill('E2E 这是一段长一点的文字，框的宽要跟着长');
      await expect.poll(async () => (await node('E2E 这是一段长一点的文字').boundingBox())!.width).toBeGreaterThan(short.width * 3);
      await zh.fill('E2E短');
      await expect.poll(async () => Math.abs((await node('E2E短').boundingBox())!.width - short.width)).toBeLessThan(2);
      await expect(page.getByTestId('studio-text-autosize')).toHaveValue('wh');

      // 2026-12-16 自定义版式（docs/EMENU_STUDIO_1216.md 第 6 节）：新建两道、每道两张图；列表里多一种并选中，画布上有第 2 张图那一块
      await page.getByTestId('studio-tab-templates').click();
      await page.getByTestId('studio-layout-add').click();
      await expect(page.getByTestId('studio-layout-new-form')).toBeVisible();
      await page.getByTestId('studio-grid-dishes-2').click();
      await page.getByTestId('studio-grid-photos-2').click();
      await expect(page.getByTestId('studio-layout-name')).toHaveAttribute('placeholder', '两菜 · 一排 · 两图');
      const firstSaved = page.waitForResponse((r) => r.url().includes('/api/studio/emenu/draft') && r.request().method() === 'PUT' && r.ok());
      await page.getByTestId('studio-layout-add-confirm').click();
      const grids = page.locator('[data-testid="studio-layout-grids"] [data-testid^="studio-layout-grid-"]');
      await expect(grids).toHaveCount(1);
      await expect(grids.first()).toContainText('两菜 · 一排 · 两图');
      await expect(grids.first()).toHaveClass(/bg-pine-tint/);
      await expect(page.getByTestId('studio-slot-item-b.detail')).toBeVisible();
      await expect(canvas.locator('[data-studio-slot="b.detail"]').first()).toBeVisible();

      // 2026-12-22 统一入口 + 实时同步（UL1–UL3）：等工作台草稿存上，后台「电子菜单 → 分类与版面」下拉同时看到衍生版式与网格自定义版式
      await firstSaved;
      const dropCategory = await ensureCategory(page);
      const adminPage = await page.context().newPage();
      try {
        await adminPage.goto('/admin/emenu/pages');
        await expect(adminPage.getByTestId('emenu-admin')).toBeVisible({ timeout: 30_000 });
        const layoutSelect = adminPage.getByTestId('emenu-admin-page-layout-0');
        if (!(await layoutSelect.isVisible())) {
          const addPageBtn = adminPage.getByTestId('emenu-admin-page-add');
          if (await addPageBtn.isVisible()) await addPageBtn.click();
        }
        await expect(layoutSelect).toBeVisible({ timeout: 15_000 });
        await expect(layoutSelect.locator('optgroup[label="工作台里新建的"]')).toContainText('E2E 宽图');
        await expect(layoutSelect.locator('optgroup[label="工作台里新建的"]')).toContainText('两菜 · 一排 · 两图');
        // 同浏览器双标签页实时同步：在工作台再复制内置「分类封面」，后台页面无需手动刷新即自动出现
        await page.bringToFront();
        await page.getByTestId('studio-layout-add').click();
        await page.getByTestId('studio-layout-copy').click();
        await page.getByTestId('studio-layout-copy-from').selectOption('cover');
        await page.getByTestId('studio-layout-name').fill('E2E 实时封面');
        const nextSaved = page.waitForResponse((r) => r.url().includes('/api/studio/emenu/draft') && r.request().method() === 'PUT' && r.ok());
        await page.getByTestId('studio-layout-add-confirm').click();
        await nextSaved;
        await adminPage.bringToFront();
        await expect(adminPage.getByTestId('emenu-admin-page-layout-0').locator('optgroup[label="工作台里新建的"]')).toContainText('E2E 实时封面', { timeout: 10_000 });
      } finally {
        await adminPage.close();
        await dropCategory();
      }
    } finally {
      expect(await resetDraft(page)).toBe(true);
    }
  });
});

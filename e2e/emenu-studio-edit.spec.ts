// 品牌部《电子菜单工作台需求汇总》（店主 2026-12-11，docs/EMENU_STUDIO_1211.md 第 7 节验收）的浏览器验收：只在「门店电脑」这一组执行。
//   店主排一个专用分类（一页「两菜 · 并排」，两道菜都有图）→
//   工作台：选第 1 道的菜名，Ctrl 点第 2 道的菜名，右边「对齐」左对齐：第 2 道的菜名对到第 1 道的，第 1 道不动；「撤回」回去；
//          英文名「删除」藏起来、「撤回」回来，菜名也能删（2026-12-12 起任何元素都能删，docs/EMENU_STUDIO_1212.md）；「更多 → 返回上一版」打得开（验收 1、3、4）→
//   后台「分类与版面」：这一页「预览」照平板画、能放大缩小；点左边预览里第 1 道的图，右边换成裁切，挪焦点「保存」，右边回到原来的样子、存进这一页（验收 6、7）→
//   「菜品图文」删第 2 道：从这一页撤下，第 1 道的裁切留着（验收 5）。
// 会写工作台的草稿（用完放回内置的默认版面，不发布）；专用分类用完停用。只在独立演示库。可重复执行（删掉的菜下一轮照价目项目重新建）。
import { expect, test, type Page } from '@playwright/test';
import type { EmenuAdmin } from '../src/shared/emenu';
import { defaultStudioDoc, type StudioState } from '../src/shared/studio';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const CATEGORY = 'E2E 1211';
const STATION = 'E2E 1211 档口';
const NAMES = ['E2E 对齐甲', 'E2E 对齐乙'];
/** 1×1 的 PNG（两张内容不同，按内容去重时各存一张） */
const PNGS = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
];

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data: unknown = {}): Promise<T> {
  const res = await page.request[method](url, { data });
  expect(res.ok(), `${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

async function resetDraft(page: Page): Promise<boolean> {
  const s = await getJson<StudioState>(page, '/api/studio/emenu');
  const res = await page.request.put('/api/studio/emenu/draft', { data: { rev: s.draft.rev, doc: defaultStudioDoc('emenu') } });
  return res.ok();
}

/** 专用的价目项目、档口、两道有图的菜、分类（一页「两菜 · 并排」），分类开着、全天供应；返回分类编号 */
async function prepare(page: Page): Promise<number> {
  let catalog = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
  for (const [i, name] of NAMES.entries()) {
    const old = catalog.find((x) => x.name === name);
    const body = { name, category: CATEGORY, price: 3200 + i * 400 };
    if (!old) await send(page, 'post', '/api/items', body);
    else if (!old.active) await send(page, 'put', `/api/items/${old.id}`, { ...body, active: true });
  }
  catalog = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
  const itemId = (name: string) => catalog.find((x) => x.name === name)!.id;
  let dining = await getJson<{ stations: { id: number; name: string; sortOrder: number; active: boolean }[] }>(page, '/api/admin/dining');
  const station = dining.stations.find((s) => s.name === STATION);
  if (!station) dining = await send(page, 'post', '/api/admin/dining/stations', { name: STATION });
  else if (!station.active) dining = await send(page, 'put', `/api/admin/dining/stations/${station.id}`, { name: STATION, sortOrder: station.sortOrder, active: true });
  const stationId = dining.stations.find((s) => s.name === STATION)!.id;
  await send(page, 'put', '/api/admin/dining/items', { items: NAMES.map((n) => ({ id: itemId(n), stationId })) });
  await send(page, 'put', '/api/admin/dining/rules', { enabled: true, trackServed: true, warnMinutes: 15 });
  const images: number[] = [];
  for (const data of PNGS) images.push((await send<{ id: number }>(page, 'post', '/api/admin/emenu/images', { mime: 'image/png', data })).id);
  let admin = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
  for (const [i, name] of NAMES.entries()) {
    const body = { name, nameEn: `Align ${i + 1}`, tagline: '', description: '', attrs: [], unit: '份', imageId: images[i], detailImageId: null, specs: [{ itemId: itemId(name), label: '' }] };
    const old = admin.dishes.find((d) => d.name === name);
    admin = old ? await send(page, 'put', `/api/admin/emenu/dishes/${old.id}`, { ...body, active: true, version: old.version }) : await send(page, 'post', '/api/admin/emenu/dishes', body);
  }
  let cat = admin.categories.find((c) => c.name === CATEGORY);
  const catBody = { name: CATEGORY, nameEn: 'E2E 1211', periods: [], window: null, active: true };
  if (!cat) admin = await send(page, 'post', '/api/admin/emenu/categories', { ...catBody, sortOrder: 0 });
  else admin = await send(page, 'put', `/api/admin/emenu/categories/${cat.id}`, { ...catBody, sortOrder: cat.sortOrder, version: cat.version });
  cat = admin.categories.find((c) => c.name === CATEGORY)!;
  const dish = (name: string) => admin.dishes.find((d) => d.name === name)!.id;
  await send(page, 'put', `/api/admin/emenu/categories/${cat.id}/pages`, { version: cat.version, pages: [{ layout: 'duo_row', title: '', titleEn: '', dishIds: NAMES.map(dish) }] });
  return cat.id;
}

async function retire(page: Page) {
  const admin = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
  const cat = admin.categories.find((c) => c.name === CATEGORY);
  if (cat?.active)
    await send(page, 'put', `/api/admin/emenu/categories/${cat.id}`, { name: CATEGORY, nameEn: cat.nameEn, periods: [], window: null, sortOrder: cat.sortOrder, active: false, version: cat.version });
}

test.describe('2026-12-11 工作台多选对齐与后台删菜、预览、裁切', () => {
  // 点不到的按钮 10 秒内报出是哪一步（默认一直等到整条用例超时）
  test.use({ actionTimeout: 10_000 });
  test('工作台 Ctrl 多选按参考对齐、删除与撤回、返回上一版；后台页面预览、点图裁切、删菜（会写草稿，不发布）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '整套流程只跑一次');
    test.setTimeout(180_000);
    await login(page);
    expect(await resetDraft(page)).toBe(true);
    const catId = await prepare(page);
    const canvas = page.getByTestId('studio-template-canvas');
    const partBox = async (id: string) => (await canvas.locator(`[data-studio-part="${id}"]`).boundingBox())!;
    try {
      await page.goto('/studio/emenu');
      await expect(page.getByTestId('studio-canvas')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('studio-tab-templates').click();
      await page.getByTestId('studio-period').selectOption('all');
      await page.getByTestId('studio-layout-duo_row').click();
      await page.getByTestId('studio-template-page').selectOption({ label: `${CATEGORY} · 第 1 页` });

      // 验收 1：选第 1 道的菜名，按住 Ctrl 点第 2 道的菜名：两个都选上，1 号是参考
      await page.getByTestId('studio-slot-item-a.text').click();
      await page.getByTestId('studio-part-item-name').click();
      const a0 = await partBox('a.text/name');
      const b0 = await partBox('b.text/name');
      expect(Math.abs(b0.x - a0.x)).toBeGreaterThan(50);
      await page.keyboard.down('Control');
      await page.mouse.click(b0.x + b0.width / 2, b0.y + b0.height / 2);
      await page.keyboard.up('Control');
      const align = page.getByTestId('studio-align');
      await expect(align).toBeVisible();
      await expect(align).toContainText('第 1 道的文字 · 菜名');
      await expect(align).toContainText('第 2 道的文字 · 菜名');
      await expect(page.getByTestId('studio-pick-ref')).toBeVisible();
      // 左对齐：第 2 道的菜名左边对到第 1 道的，第 1 道不动
      await page.getByTestId('studio-align-left').click();
      await expect.poll(async () => Math.abs((await partBox('b.text/name')).x - a0.x)).toBeLessThan(1);
      expect(Math.abs((await partBox('a.text/name')).x - a0.x)).toBeLessThan(1);
      // 验收 3：「撤回」回到原来的位置
      await page.getByTestId('studio-edit-undo').click();
      await expect.poll(async () => Math.abs((await partBox('b.text/name')).x - b0.x)).toBeLessThan(1);

      // 英文名「删除」= 藏起来，「撤回」回来；菜名也能删（2026-12-12 起，原来删不了）
      await page.getByTestId('studio-slot-item-a.text').click();
      await page.getByTestId('studio-part-item-en').click();
      await expect(canvas.locator('[data-studio-part="a.text/en"]')).toBeVisible();
      await page.getByTestId('studio-edit-delete').click();
      await expect(canvas.locator('[data-studio-part="a.text/en"]')).toBeHidden();
      await page.getByTestId('studio-edit-undo').click();
      await expect(canvas.locator('[data-studio-part="a.text/en"]')).toBeVisible();
      // 藏起来时选中的那个没了，撤回以后重新选
      await page.getByTestId('studio-slot-item-a.text').click();
      await page.getByTestId('studio-part-item-name').click();
      await expect(page.getByTestId('studio-edit-delete')).toBeEnabled();

      // 验收 4：「更多 → 返回上一版」打得开，写清现在用的、上一版是哪一版（演示库没发布过时写没有上一版）
      await page.getByTestId('studio-more').click();
      await page.getByTestId('studio-open-previous').click();
      await expect(page.getByTestId('studio-prev')).toBeVisible();
      await expect(page.getByTestId('studio-prev-target').or(page.getByTestId('studio-prev-none'))).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('studio-prev')).toHaveCount(0);

      // 验收 6：后台「分类与版面」这一页的「预览」：照平板画、能放大缩小
      await page.goto('/admin/emenu/pages');
      await page.getByTestId(`emenu-admin-category-${CATEGORY}`).click();
      const card = page.getByTestId('emenu-admin-page-0');
      await expect(card.getByTestId('emenu-admin-preview')).toContainText(NAMES[0]!);
      await card.getByTestId('emenu-admin-page-preview-0').click();
      const dialog = page.getByTestId('emenu-admin-preview-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(NAMES[1]!);
      await expect(dialog.getByTestId('emenu-admin-preview-zoom')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);

      // 验收 7：点左边预览里第 1 道的图，右边换成裁切；挪焦点「保存」以后右边回到原来的样子、存进这一页
      await card.getByTestId('emenu-admin-crop-0-a.photo').click();
      const panel = card.getByTestId('emenu-admin-crop-panel-0');
      await expect(panel).toBeVisible();
      await expect(card.getByTestId('emenu-admin-slot-0-0')).toHaveCount(0);
      await panel.getByTestId('emenu-admin-crop-0-x').fill('20');
      await panel.getByTestId('emenu-admin-crop-save-0').click();
      await expect(page.getByText(`「${CATEGORY}」的版面已保存`)).toBeVisible();
      await expect(panel).toHaveCount(0);
      await expect(card.getByTestId('emenu-admin-slot-0-0')).toBeVisible();
      const saved = (await getJson<EmenuAdmin>(page, '/api/admin/emenu')).categories.find((c) => c.id === catId)!;
      expect(saved.pages[0]!.crops?.['a.photo']).toMatchObject({ x: 20 });
      // 取消不改
      await card.getByTestId('emenu-admin-crop-0-b.photo').click();
      await card.getByTestId('emenu-admin-crop-0-x').fill('80');
      await card.getByTestId('emenu-admin-crop-cancel-0').click();
      await expect(card.getByTestId('emenu-admin-crop-panel-0')).toHaveCount(0);
      expect((await getJson<EmenuAdmin>(page, '/api/admin/emenu')).categories.find((c) => c.id === catId)!.pages[0]!.crops?.['b.photo']).toBeUndefined();

      // 验收 5：「菜品图文」删第 2 道：问一句、删掉，列表里没了；这一页上第 2 道撤下，第 1 道的裁切留着
      await page.getByTestId('subnav-dishes').click();
      await page.getByTestId(`emenu-admin-dish-delete-${NAMES[1]}`).click();
      await expect(page.getByTestId('emenu-admin-dish-delete')).toContainText(`${CATEGORY} 第 1 页`);
      await page.getByTestId('emenu-admin-dish-delete-go').click();
      await expect(page.getByText(`已删除「${NAMES[1]}」`)).toBeVisible();
      await expect(page.getByTestId(`emenu-admin-dish-${NAMES[1]}`)).toHaveCount(0);
      const after = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
      expect(after.dishes.map((d) => d.name)).not.toContain(NAMES[1]);
      const pg = after.categories.find((c) => c.id === catId)!.pages[0]!;
      expect(pg.dishIds).toEqual([after.dishes.find((d) => d.name === NAMES[0])!.id]);
      expect(pg.crops?.['a.photo']).toMatchObject({ x: 20 });
    } finally {
      await retire(page);
      if (!(await resetDraft(page))) expect(await resetDraft(page)).toBe(true);
    }
  });
});

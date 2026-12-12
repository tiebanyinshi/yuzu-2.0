// 8.4.x 工作台元素自由编辑（品牌部《工作台元素自由编辑需求》，docs/STUDIO_FREE_EDIT.md 第 9 节验收）的浏览器验收：只在「门店电脑」这一组执行。
//   店主排一个专用分类（三页「两菜 · 并排」）→ 打开工作台的「版式」：
//   菜名、英文名、价格、单位、加号……各自选中，改菜名字号画布上马上变、元素恢复默认（验收 1、2、9）→
//   只改这一页：第 2 页不受影响；「应用到同版式的所有页」先列出三页，确认后第 3 页也变（验收 4）→
//   拖到安全边附近出「安全边」吸附提示（验收 3）；拖出安全边，画布与检查都说出是哪一块、哪个方向，点检查选中那一块，这一页恢复默认（验收 8、9）→
//   两档联动：原样一档挪 20，放大一档也挪 20（验收 5）→ 图片定裁切焦点与放大，铺满不拉伸（验收 7）→ 顶栏一键等距，两档都等距（验收 6）→
//   字标拉下边等比放大、输宽高按比例跟着（《工作台需求汇总 1.3》需求 2）。
// 会写工作台的草稿（用完放回内置的默认版面，不发布）；专用分类用完停用。只在独立演示库。可重复执行。
import { expect, test, type Page } from '@playwright/test';
import type { EmenuAdmin } from '../src/shared/emenu';
import { defaultStudioDoc, type StudioState } from '../src/shared/studio';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const CATEGORY = 'E2E 自由编辑';
const STATION = 'E2E 自由编辑档口';
const NAMES = ['E2E 自由甲', 'E2E 自由乙', 'E2E 自由丙', 'E2E 自由丁', 'E2E 自由戊', 'E2E 自由己'];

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

/** 草稿放回内置的默认版面；草稿的版本号对不上（离开编辑器时还有一次自动保存在路上）时返回 false，读最新的再放一次 */
async function resetDraft(page: Page): Promise<boolean> {
  const s = await getJson<StudioState>(page, '/api/studio/emenu');
  const res = await page.request.put('/api/studio/emenu/draft', { data: { rev: s.draft.rev, doc: defaultStudioDoc('emenu') } });
  return res.ok();
}

/** 专用的价目项目、档口、菜品与分类（三页「两菜 · 并排」），分类开着、全天供应 */
async function prepare(page: Page) {
  let catalog = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
  for (const [i, name] of NAMES.entries()) {
    const old = catalog.find((x) => x.name === name);
    const body = { name, category: CATEGORY, price: 2800 + i * 400 };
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
  let admin = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
  for (const name of NAMES) {
    const body = { name, nameEn: `Free ${name.slice(-1)}`, tagline: '', description: '', attrs: [], unit: '份', imageId: null, detailImageId: null, specs: [{ itemId: itemId(name), label: '' }] };
    const old = admin.dishes.find((d) => d.name === name);
    admin = old ? await send(page, 'put', `/api/admin/emenu/dishes/${old.id}`, { ...body, active: true, version: old.version }) : await send(page, 'post', '/api/admin/emenu/dishes', body);
  }
  let cat = admin.categories.find((c) => c.name === CATEGORY);
  if (!cat) {
    admin = await send(page, 'post', '/api/admin/emenu/categories', { name: CATEGORY, nameEn: 'E2E FREE', periods: [], window: null, sortOrder: 0, active: true });
    cat = admin.categories.find((c) => c.name === CATEGORY)!;
  } else {
    admin = await send(page, 'put', `/api/admin/emenu/categories/${cat.id}`, {
      name: CATEGORY,
      nameEn: 'E2E FREE',
      periods: [],
      window: null,
      sortOrder: cat.sortOrder,
      active: true,
      version: cat.version,
    });
    cat = admin.categories.find((c) => c.name === CATEGORY)!;
  }
  const dish = (name: string) => admin.dishes.find((d) => d.name === name)!.id;
  await send(page, 'put', `/api/admin/emenu/categories/${cat.id}/pages`, {
    version: cat.version,
    pages: [0, 2, 4].map((i) => ({ layout: 'duo_row', title: '', titleEn: '', dishIds: [dish(NAMES[i]!), dish(NAMES[i + 1]!)] })),
  });
}

/** 专用分类停用（平板上不再出现） */
async function retire(page: Page) {
  const admin = await getJson<EmenuAdmin>(page, '/api/admin/emenu');
  const cat = admin.categories.find((c) => c.name === CATEGORY);
  if (cat?.active)
    await send(page, 'put', `/api/admin/emenu/categories/${cat.id}`, { name: CATEGORY, nameEn: cat.nameEn, periods: [], window: null, sortOrder: cat.sortOrder, active: false, version: cat.version });
}

test.describe('8.4.x 工作台元素自由编辑', () => {
  test('元素各自选中改样子、只改这一页与应用到同版式的所有页、吸附与越界检查、两档联动、顶栏等距、恢复默认（会写草稿，不发布）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '整套流程只跑一次');
    test.setTimeout(180_000);
    await login(page);
    expect(await resetDraft(page)).toBe(true);
    await prepare(page);
    const canvas = page.getByTestId('studio-template-canvas');
    const nameSize = () => canvas.locator('[data-studio-part="a.text/name"]').evaluate((e) => getComputedStyle(e).fontSize);
    const pickPage = (n: number) => page.getByTestId('studio-template-page').selectOption({ label: `${CATEGORY} · 第 ${n} 页` });
    try {
      await page.goto('/studio/emenu');
      await expect(page.getByTestId('studio-canvas')).toBeVisible({ timeout: 30_000 });
      // 「版式」里才有时段：看全部分类（专用分类没限定时段，「现在」也看得到，这里只是不靠当前时刻）
      await page.getByTestId('studio-tab-templates').click();
      await page.getByTestId('studio-period').selectOption('all');
      await page.getByTestId('studio-layout-duo_row').click();
      await pickPage(1);
      // 真实的一页：默认只改这一页
      await expect(canvas).toHaveAttribute('data-scope', 'page');
      await expect(page.getByTestId('studio-scope-page')).toHaveClass(/border-pine/);

      // 验收 1：选中第 1 道的文字，菜名、英文名、货币符号、价格、单位、加号各有一个框，点了单独选中
      await page.getByTestId('studio-slot-item-a.text').click();
      for (const k of ['name', 'en', 'cur', 'price', 'unit', 'plus']) await expect(page.getByTestId(`studio-part-${k}`)).toBeVisible();
      await page.getByTestId('studio-part-price').click();
      await expect(page.getByTestId('studio-part-panel')).toContainText('第 1 道的文字 · 价格');
      // 验收 2：菜名字号改 22，画布上马上变（价格、英文名不动）
      await page.getByTestId('studio-part-item-name').click();
      const priceSize = await canvas.locator('[data-studio-part="a.text/price"]').evaluate((e) => getComputedStyle(e).fontSize);
      await page.getByTestId('studio-part-size').fill('22');
      await page.getByTestId('studio-part-size').press('Enter');
      await expect.poll(nameSize).toBe('22px');
      expect(await canvas.locator('[data-studio-part="a.text/price"]').evaluate((e) => getComputedStyle(e).fontSize)).toBe(priceSize);
      // 验收 9：元素恢复默认，再改回 22
      await page.getByTestId('studio-part-reset').click();
      await expect.poll(nameSize).not.toBe('22px');
      const defaultSize = await nameSize();
      await page.getByTestId('studio-part-size').fill('22');
      await page.getByTestId('studio-part-size').press('Enter');
      await expect.poll(nameSize).toBe('22px');

      // 验收 4：第 2 页不受影响；「应用到同版式的所有页」先列出三页，确认后第 3 页也是 22
      await pickPage(2);
      await expect.poll(nameSize).toBe(defaultSize);
      await pickPage(1);
      await page.getByTestId('studio-apply-all').click();
      const list = page.getByTestId('studio-apply-list');
      for (const n of [1, 2, 3]) await expect(list).toContainText(`${CATEGORY} 第 ${n} 页`);
      await page.getByTestId('studio-apply-confirm').click();
      await pickPage(3);
      await expect.poll(nameSize).toBe('22px');
      await expect(page.getByTestId('studio-layout-duo_row')).toContainText('改过 1 块');

      // 验收 3：拖着第 1 道的图靠近安全边，出「安全边」的吸附提示
      await page.getByTestId('studio-slot-item-a.photo').click();
      const layer = (await page.getByTestId('studio-template-layer').boundingBox())!;
      const k = layer.width / 1024;
      const ph = (await page.getByTestId('studio-slot-a.photo').boundingBox())!;
      await page.mouse.move(ph.x + 60, ph.y + 60);
      await page.mouse.down();
      await page.mouse.move(ph.x + 60 + 3 * k, ph.y + 60, { steps: 3 });
      await page.mouse.move(ph.x + 60 + 2 * k, ph.y + 60, { steps: 2 });
      await expect(page.getByTestId('studio-snap-safe').first()).toBeVisible();
      await page.mouse.up();

      // 验收 8：第 2 道的图挪出右边的安全边：画布上标出来，检查里报是哪一块、哪个方向；点检查选中那一块
      await page.getByTestId('studio-slot-item-b.photo').click();
      await page.getByTestId('studio-slot-x').fill('700');
      await page.getByTestId('studio-slot-x').press('Enter');
      await expect(page.getByTestId('studio-safe-hint')).toContainText('超出安全边：右');
      // 先选中别的一块，再从检查点回来
      await page.getByTestId('studio-slot-item-a.text').click();
      await page.getByTestId('studio-open-checks').click();
      const check = page.getByTestId('studio-check-target').filter({ hasText: '「第 2 道的图」' }).filter({ hasText: '超出页面安全边' }).first();
      await expect(check).toContainText(`${CATEGORY} 第 3 页`);
      await check.click();
      await expect(page.getByTestId('studio-slot-panel')).toContainText('第 2 道的图');
      // 验收 9：这一页恢复默认：越界没了
      await page.getByTestId('studio-page-reset').click();
      await expect(page.getByTestId('studio-safe-hint')).toHaveCount(0);

      // 验收 5：两档联动（默认开）：整种版式里第 1 道的图在这一档挪 20，另一档也挪 20
      await page.getByTestId('studio-scope-layout').click();
      await page.getByTestId('studio-slot-item-a.photo').click();
      await expect(page.getByTestId('studio-sync')).toBeChecked();
      const x = async () => Number(await page.getByTestId('studio-slot-x').inputValue());
      await page.getByTestId('studio-slot-mode').click();
      const otherX = await x();
      await page.getByTestId('studio-slot-mode').click();
      const hereX = await x();
      await page.getByTestId('studio-slot-x').fill(String(hereX + 20));
      await page.getByTestId('studio-slot-x').press('Enter');
      await expect.poll(x).toBeCloseTo(hereX + 20, 1);
      await page.getByTestId('studio-slot-mode').click();
      await expect.poll(x).toBeCloseTo(otherX + 20, 1);
      await page.getByTestId('studio-slot-mode').click();

      // 验收 3（多选）：Shift 加选第 2 道的图，拖第 1 道的图分好几下挪，两块挪得一样多（每一下都从拖之前算，不累加；Codex #262 第 1 轮）
      await page.getByTestId('studio-slot-item-b.photo').click();
      const bx0 = await x();
      await page.getByTestId('studio-slot-item-a.photo').click();
      const ax0 = await x();
      await page.getByTestId('studio-slot-b.photo').click({ modifiers: ['Shift'] });
      await expect(page.getByTestId('studio-align')).toBeVisible();
      const pa = (await page.getByTestId('studio-slot-a.photo').boundingBox())!;
      const tk = (await page.getByTestId('studio-template-layer').boundingBox())!.width / 1024;
      await page.mouse.move(pa.x + pa.width / 2, pa.y + pa.height / 2);
      await page.keyboard.down('Alt'); // 按住 Alt 不吸附，挪多少是多少
      await page.mouse.down();
      await page.mouse.move(pa.x + pa.width / 2 + 30 * tk, pa.y + pa.height / 2, { steps: 6 });
      await page.mouse.up();
      await page.keyboard.up('Alt');
      await page.getByTestId('studio-slot-item-a.photo').click();
      await expect.poll(x).toBeGreaterThan(ax0 + 20);
      const da = (await x()) - ax0;
      await page.getByTestId('studio-slot-item-b.photo').click();
      await expect.poll(async () => (await x()) - bx0).toBeCloseTo(da, 0);

      // 验收 7：图片定裁切焦点、放大：按框的比例铺满（cover），不拉伸；「单菜 · 左图」没有排进分类，画布上是示例菜的图
      await page.getByTestId('studio-layout-single_left').click();
      await page.getByTestId('studio-slot-item-photo').click();
      const photo = canvas.locator('[data-testid="studio-slot-photo"] img, [data-studio-slot="photo"] img').first();
      await page.getByTestId('studio-slot-focus-x').fill('20');
      await page.getByTestId('studio-slot-focus-zoom').fill('1.6');
      await expect
        .poll(() => photo.evaluate((e) => `${getComputedStyle(e).objectFit} ${getComputedStyle(e).objectPosition} ${getComputedStyle(e).transform}`))
        .toBe('cover 20% 50% matrix(1.6, 0, 0, 1.6, 0, 0)');
      await page.getByTestId('studio-slot-focus-reset').click();
      await expect.poll(() => photo.evaluate((e) => getComputedStyle(e).transform)).toBe('none');

      // 验收 6：顶栏一键「右上角几样等距均分」：这一档与另一档都等距
      await page.getByTestId('studio-layout-header').click();
      await expect(page.getByTestId('studio-head-gaps')).toBeVisible();
      const gaps = async () => Promise.all([3, 4, 5].map(async (i) => Number(await page.getByTestId(`studio-head-gap-${i}`).inputValue())));
      const spread = async () => {
        const g = await gaps();
        return Math.max(...g) - Math.min(...g);
      };
      await page.getByTestId('studio-head-distribute').click();
      await expect.poll(spread).toBeLessThanOrEqual(0.2);
      await page.getByTestId('studio-text-size').click();
      await expect.poll(spread).toBeLessThanOrEqual(0.2);
      await page.getByTestId('studio-text-size').click();

      // 《工作台需求汇总 1.3》需求 2：字标拉下边等比放大（上沿、左边不动，字形不变形）；编辑栏有宽、高，改一个另一个按比例跟着
      await page.getByTestId('studio-slot-item-logo').click();
      const logoW = page.getByTestId('studio-slot-w');
      const logoH = page.getByTestId('studio-slot-h');
      const w0 = Number(await logoW.inputValue());
      const h0 = Number(await logoH.inputValue());
      const ratio = w0 / h0;
      // 2026-12-12 起字标是品牌部给的原图（遮罩画的一块，不再是 svg；docs/EMENU_STUDIO_1212.md 第 2 节），量它画出来的宽高比
      const svgRatio = () =>
        page
          .getByTestId('studio-template-canvas')
          .getByTestId('emenu-logo')
          .locator('[data-logo="row"]')
          .evaluate((e) => e.getBoundingClientRect().width / e.getBoundingClientRect().height);
      const handle = (await page.getByTestId('studio-slot-handle-s').boundingBox())!;
      const lk = (await page.getByTestId('studio-template-layer').boundingBox())!.width / 1024;
      await page.mouse.move(handle.x + 5, handle.y + 5);
      await page.mouse.down();
      await page.mouse.move(handle.x + 5, handle.y + 5 + 10 * lk, { steps: 5 });
      await page.mouse.up();
      await expect.poll(async () => Number(await logoH.inputValue())).toBeCloseTo(h0 + 10, 0);
      expect(Number(await logoW.inputValue()) / Number(await logoH.inputValue())).toBeCloseTo(ratio, 1);
      expect(await svgRatio()).toBeCloseTo(ratio, 1);
      await logoW.fill(String(Math.round(w0 * 1.5)));
      await logoW.press('Enter');
      await expect.poll(async () => Number(await logoH.inputValue())).toBeCloseTo(h0 * 1.5, 0);
      expect(await svgRatio()).toBeCloseTo(ratio, 1);
      await expect(page.getByTestId('studio-save-status')).toHaveAttribute('data-status', 'saved', { timeout: 15_000 });
    } finally {
      // 先离开编辑器（不再自动保存），再把草稿放回默认、停用专用分类。路上那次自动保存的版本号旧了，落不到放回默认之后
      await page.goto('about:blank');
      await login(page);
      await expect.poll(() => resetDraft(page), { timeout: 15_000 }).toBe(true);
      await retire(page);
    }
  });
});

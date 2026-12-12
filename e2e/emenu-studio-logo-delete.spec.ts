// 品牌部《工作台优化需求》（店主 2026-12-12 转来，docs/EMENU_STUDIO_1212.md 第 5 节验收）的浏览器验收：只在「门店电脑」这一组执行。
//   平板（小米平板 6S Pro 12.4 大小的窗口，预览码，只读；菜单、找客人、桌号用合成的）：
//     ① 左上角字标是品牌部给的原图、按原图 827 : 155 一比一；旧版面里按原来比例拉过大小的字标，读出来照高重算宽、不变形；
//     ② 版权行删掉（藏起来）了：字不显示，那一块还在（长按照样能退出）；
//     ③ 顶栏「订单」删掉了：右上角没有订单按钮；
//     ④ 「两菜 · 并排」第 1 道的价格、加号删掉了：这一道看不到价、没有加号，第 2 道照旧。
//   工作台（会写草稿，用完放回内置的默认版面，不发布）：
//     ⑤ 卡片模板：选第 1 道的菜名，Ctrl 点第 2 道的价格，右边「删除」两个一起藏起来；「撤回」回来；选加号按 Delete 键也能删；
//     ⑥ 顶栏的字标也能删；
//     ⑦ 起始页的版权行（必需的功能块）「删除」：藏起来、提示一句，草稿里是 hidden。
// 只要 seed-demo 的店主 linlan（密码 yuzu2026）。可重复执行。
import { expect, test, type Browser, type Page } from '@playwright/test';
import { DEFAULT_EMENU_PERIODS, type EmenuMenu } from '../src/shared/emenu';
import { defaultStudioDoc, EMENU_HEADER_LAYOUT, EMENU_LOGO_RATIO_V1, type StudioDoc, type StudioState } from '../src/shared/studio';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
/** 小米平板 6S Pro 12.4：HyperOS 默认显示大小下网页看到 1355 × 903 */
const XIAOMI = { width: 1355, height: 903 };
/** 品牌部给的原图 827 × 155 */
const RATIO = 827 / 155;

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

async function resetDraft(page: Page): Promise<boolean> {
  const s = await getJson<StudioState>(page, '/api/studio/emenu');
  const res = await page.request.put('/api/studio/emenu/draft', { data: { rev: s.draft.rev, doc: defaultStudioDoc('emenu') } });
  return res.ok();
}

/** 合成的菜单：一个分类，一页「两菜 · 并排」；不要点单密码 */
function syntheticMenu(): EmenuMenu {
  const dish = (id: number, name: string, nameEn: string) => ({
    id,
    name,
    nameEn,
    tagline: '',
    description: '',
    attrs: [],
    unit: '份',
    taglineEn: '',
    descriptionEn: '',
    attrsEn: [],
    unitEn: '',
    imageUrl: null,
    detailUrl: null,
    specs: [{ itemId: 9000 + id, label: '', labelEn: '', price: 4200, state: 'ok' as const, remaining: null }],
  });
  return {
    serverTime: new Date().toISOString(),
    businessDate: '2026-12-12',
    enabled: true,
    rules: {
      footerText: 'COPYRIGHT©2026 汤崎 ALL RIGHTS RESERVED',
      avoidOptions: [],
      serveOptions: [],
      idleMinutes: 0,
      offHours: 'hide',
      langSwitch: true,
      optionsEn: {},
      motion: false,
      requirePin: false,
      textSize: 'large',
      periods: [...DEFAULT_EMENU_PERIODS],
      coverUrl: null,
    },
    period: { ...DEFAULT_EMENU_PERIODS[1]!, end: DEFAULT_EMENU_PERIODS[2]!.start },
    nextChangeAt: null,
    categories: [
      {
        id: 1,
        name: '中式午餐',
        nameEn: 'CHINESE LUNCH',
        periods: [],
        window: null,
        open: true,
        pages: [{ layout: 'duo_row', title: '', titleEn: '', dishes: [dish(1, '和牛牛肉汉堡', 'Wagyu Beef Burger'), dish(2, '重庆辣子鸡', 'Chongqing Spicy Chicken')] }],
      },
    ],
    later: [],
    tables: [],
  };
}

/** 删掉了几样的版面：版权行、待确认提示、顶栏的订单、两菜并排第 1 道的价格与加号；字标按原来的比例拉大过 */
function deletedDoc(): StudioDoc {
  const doc: StudioDoc = JSON.parse(JSON.stringify(defaultStudioDoc('emenu')));
  for (const n of doc.screens.start!.nodes) if (n.id === 'start-footer' || n.id === 'start-pending') n.hidden = true;
  doc.templates = {
    [EMENU_HEADER_LAYOUT]: {
      logo: { design: { w: 24 * EMENU_LOGO_RATIO_V1, h: 24 }, big: { w: 24 * EMENU_LOGO_RATIO_V1, h: 24 } },
      order: { hidden: true },
    },
    duo_row: { 'a.text': { parts: { price: { hidden: true }, plus: { hidden: true } } } },
  };
  return doc;
}

async function xiaomiPad(browser: Browser, baseURL: string | undefined) {
  const ctx = await browser.newContext({ baseURL, viewport: XIAOMI, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const page = await ctx.newPage();
  await login(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/emenu/**', (route, request) => {
    const url = new URL(request.url());
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname === '/api/emenu/menu') return route.fulfill({ json: syntheticMenu() });
    if (url.pathname === '/api/emenu/guest') return route.fulfill({ json: { visitId: 1, tagCode: 'A8060', ordered: [], orderedTotal: 0 } });
    if (url.pathname === '/api/emenu/table') return route.fulfill({ json: { tableName: 'A01' } });
    if (url.pathname.startsWith('/api/emenu/orders/by-key/')) return route.fulfill({ json: { found: false, abandoned: false } });
    return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没有' } } });
  });
  await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith('yuzu.emenu.'))
      .forEach((k) => localStorage.removeItem(k)),
  );
  return { ctx, page };
}

async function enterMenu(page: Page) {
  await page.getByTestId('emenu-start').click();
  for (const d of '8060') await page.getByTestId(`emenu-key-${d}`).click();
  await page.getByTestId('emenu-field-table').click();
  await page.getByTestId('emenu-key-clear').click();
  for (const d of '01') await page.getByTestId(`emenu-key-${d}`).click();
  await page.getByTestId('emenu-field-guests').click();
  await page.getByTestId('emenu-key-2').click();
  await page.getByTestId('emenu-ask-go').click();
  await expect(page.getByTestId('emenu-header')).toBeVisible();
}

test.describe('2026-12-12 品牌部工作台优化：左上角字标换原图、任何元素都能删', () => {
  test.use({ actionTimeout: 10_000 });

  test('小米平板 6S Pro 12.4：字标按原图一比一，删掉的版权行、订单、价格、加号客人看不到（预览码，只读）', async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '另开小米平板大小的窗口，只跑一次');
    test.setTimeout(120_000);
    const { ctx, page } = await xiaomiPad(browser, baseURL);
    try {
      const res = await page.request.post('/api/studio/emenu/preview-code', { data: { doc: deletedDoc() } });
      expect(res.ok(), `preview-code → ${res.status()} ${await res.text()}`).toBe(true);
      const { code } = (await res.json()) as { code: string };
      await page.goto(`/emenu?studio=${code}`);
      await expect(page.getByTestId('emenu-studio-preview')).toBeVisible();
      // ② 版权行：那一块还在（长按退出照旧），看不见
      const footer = page.locator('[data-studio-block="start.footer"]');
      await expect(footer).toHaveCount(1);
      await expect(footer).toHaveAttribute('data-still', 'invisible');
      expect(await footer.evaluate((e) => getComputedStyle(e).opacity)).toBe('0');
      await enterMenu(page);
      // ① 字标：品牌部的原图、按原图的比例；旧比例拉大过的照高重算宽
      const logo = page.locator('[data-logo="row"]');
      await expect(logo).toHaveCount(1);
      const box = (await logo.boundingBox())!;
      expect(box.width / box.height).toBeCloseTo(RATIO, 1);
      const mask = await logo.evaluate((e) => getComputedStyle(e).webkitMaskImage || getComputedStyle(e).maskImage);
      expect(mask).toMatch(/logo-row/);
      expect(await logo.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(75, 57, 42)');
      // ③ 订单删掉了：没有订单按钮；搜索、手牌照旧
      await expect(page.getByTestId('emenu-order-open')).toHaveCount(0);
      await expect(page.getByTestId('emenu-search-open')).toBeVisible();
      await expect(page.getByTestId('emenu-tag')).toBeVisible();
      // ④ 第 1 道没有价、没有加号；第 2 道照旧
      await expect(page.getByTestId('emenu-add-1')).toHaveCount(0);
      await expect(page.getByTestId('emenu-add-2')).toBeVisible();
      await expect(page.getByTestId('emenu-dish-1')).toContainText('和牛牛肉汉堡');
      expect(await page.getByTestId('emenu-dish-1').evaluate((e) => (e as HTMLElement).innerText)).not.toContain('42');
      expect(await page.getByTestId('emenu-dish-2').evaluate((e) => (e as HTMLElement).innerText)).toContain('42');
    } finally {
      await ctx.close();
    }
  });

  test('工作台：卡片模板多选一起删、撤回、Delete 键删；顶栏字标能删；起始页的版权行删了是藏起来（会写草稿，不发布）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '只跑一次');
    test.setTimeout(150_000);
    await login(page);
    expect(await resetDraft(page)).toBe(true);
    const canvas = page.getByTestId('studio-template-canvas');
    const part = (id: string) => canvas.locator(`[data-studio-part="${id}"]`);
    try {
      await page.goto('/studio/emenu');
      await expect(page.getByTestId('studio-canvas')).toBeVisible({ timeout: 30_000 });

      // ⑤ 两菜并排（示例菜，改整种版式）：第 1 道的菜名 + Ctrl 点第 2 道的价格 → 「删除」两个一起藏起来
      await page.getByTestId('studio-tab-templates').click();
      await page.getByTestId('studio-layout-duo_row').click();
      await page.getByTestId('studio-template-page').selectOption('-1');
      await page.getByTestId('studio-slot-item-a.text').click();
      await page.getByTestId('studio-part-item-name').click();
      const price = (await part('b.text/price').boundingBox())!;
      await page.keyboard.down('Control');
      await page.mouse.click(price.x + price.width / 2, price.y + price.height / 2);
      await page.keyboard.up('Control');
      await expect(page.getByTestId('studio-align')).toContainText('第 2 道的文字 · 价格');
      const del = page.getByTestId('studio-edit-delete');
      await expect(del).toBeEnabled();
      await del.click();
      await expect(part('a.text/name')).toHaveCount(0);
      await expect(part('b.text/price')).toHaveCount(0);
      await expect(part('b.text/name')).toBeVisible();
      await page.getByTestId('studio-edit-undo').click();
      await expect(part('a.text/name')).toBeVisible();
      await expect(part('b.text/price')).toBeVisible();
      // 加号：选中按 Delete 键也删掉（藏起来）
      await page.getByTestId('studio-slot-item-a.text').click();
      await page.getByTestId('studio-part-item-plus').click();
      await expect(del).toBeEnabled();
      await page.keyboard.press('Delete');
      await expect(part('a.text/plus')).toHaveCount(0);
      await expect(part('b.text/plus')).toBeVisible();

      // ⑥ 顶栏的字标也能删：画布上变成虚线框
      await page.getByTestId(`studio-layout-${EMENU_HEADER_LAYOUT}`).click();
      await page.getByTestId('studio-slot-item-logo').click();
      await expect(del).toBeEnabled();
      await del.click();
      await expect(page.getByTestId('studio-slot-logo')).toHaveAttribute('data-hidden', 'true');

      // ⑦ 起始页的版权行（必需的功能块）：「删除」是藏起来，提示一句；草稿里存的是 hidden
      await page.getByTestId('studio-screen-start').click();
      await page.getByTestId('studio-tab-layers').click();
      await page.getByTestId('studio-layer-start-footer').click();
      await expect(del).toBeEnabled();
      await del.click();
      await expect(page.getByText('「版权行」藏起来了')).toBeVisible();
      await expect(page.getByTestId('studio-layer-start-footer')).toBeVisible();
      await expect
        .poll(
          async () => {
            const s = await getJson<StudioState>(page, '/api/studio/emenu');
            const doc = s.draft.doc;
            return {
              footer: doc.screens.start?.nodes.find((n) => n.id === 'start-footer')?.hidden,
              logo: doc.templates?.[EMENU_HEADER_LAYOUT]?.logo?.hidden,
              plus: doc.templates?.duo_row?.['a.text']?.parts?.plus?.hidden,
              name: doc.templates?.duo_row?.['a.text']?.parts?.name?.hidden ?? false,
            };
          },
          { timeout: 15_000 },
        )
        .toEqual({ footer: true, logo: true, plus: true, name: false });
    } finally {
      if (!(await resetDraft(page))) expect(await resetDraft(page)).toBe(true);
    }
  });
});

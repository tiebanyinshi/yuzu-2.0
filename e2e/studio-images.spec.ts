// 品牌部《电子菜单工作台需求汇总》4（8.4.x，docs/STUDIO_IMAGES.md、docs/EMENU.md 第 23 节）的浏览器验收。只在「门店电脑」这一组跑。
//   ① 导入图片：工作台顶上「导入图片」→ 选电脑里的一张图 → 只在这一页、垫在菜下面、铺满整页 → 放进版面：画布上这一页有、换一页没有；
//      右边能换成「盖在菜上面」、改成每一页都有；用完把草稿放回内置的默认版面（会写草稿，不发布）；
//   ② 平板上（预览码打开草稿，合成的菜单，只读）：嵌在第 1 页的图只在第 1 页、跟着翻走；切到英文以后整个点餐页没有一个汉字
//      （分类页签、菜名下面、预览条、设计师只写了中文的字都不留），版权行是英文；切回中文照旧。
// 只要 seed-demo 的店主 linlan（密码 yuzu2026）。可重复执行。
import { expect, test, type Browser, type Page } from '@playwright/test';
import { DEFAULT_EMENU_PERIODS, type EmenuMenu } from '../src/shared/emenu';
import { defaultStudioDoc, DocSchema, type StudioAssetView, type StudioDoc, type StudioState } from '../src/shared/studio';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const XIAOMI = { width: 1355, height: 903 };
/** 汉字（连同中文标点、全角字符）：与 @shared/emenu 的 emenuHasZh 同一套 */
const ZH = /[　-〿㐀-䶿一-鿿豈-﫿！-｠]/;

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

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 草稿放回内置的默认版面（版本号对不上时读最新的再放一次） */
async function resetDraft(page: Page) {
  for (let i = 0; i < 3; i++) {
    const s = await getJson<StudioState>(page, '/api/studio/emenu');
    const res = await page.request.put('/api/studio/emenu/draft', { data: { rev: s.draft.rev, doc: defaultStudioDoc('emenu') } });
    if (res.ok()) return;
  }
  throw new Error('草稿放不回默认');
}

/** 在浏览器里画一张 PNG（每次颜色不同也没关系：素材按内容存） */
async function pngBytes(page: Page, w = 480, h = 320, color = '#c86b3c'): Promise<Buffer> {
  const b64 = await page.evaluate(
    ([w, h, color]) => {
      const c = document.createElement('canvas');
      c.width = w as number;
      c.height = h as number;
      const g = c.getContext('2d')!;
      g.fillStyle = color as string;
      g.fillRect(0, 0, w as number, h as number);
      g.fillStyle = '#fff';
      g.fillRect(20, 20, 60, 60);
      return c.toDataURL('image/png').replace(/^data:[^,]*,/, '');
    },
    [w, h, color] as const,
  );
  return Buffer.from(b64, 'base64');
}

/** 合成的菜单：西式午餐两页（「两菜 · 并排」）、中式午餐一页封面；第 2 道没有英文介绍、单位没有英文 */
function syntheticMenu(): EmenuMenu {
  const dish = (id: number, name: string, nameEn: string, description = '', descriptionEn = '', unit = '份') => ({
    id,
    name,
    nameEn,
    tagline: id === 2 ? '例份' : '',
    description,
    attrs: id === 1 ? ['产地：法国'] : [],
    unit,
    taglineEn: '',
    descriptionEn,
    attrsEn: [],
    unitEn: '',
    imageUrl: null,
    detailUrl: null,
    specs: [{ itemId: 9000 + id, label: '', labelEn: '', price: 4200, state: id === 4 ? ('sold_out' as const) : ('ok' as const), remaining: null }],
  });
  return {
    serverTime: new Date().toISOString(),
    businessDate: '2026-12-10',
    enabled: true,
    rules: {
      footerText: 'COPYRIGHT©2026 汤崎 ALL RIGHTS RESERVED',
      avoidOptions: ['不加香菜'],
      serveOptions: ['即起'],
      idleMinutes: 0,
      offHours: 'hide',
      langSwitch: true,
      optionsEn: {},
      motion: false,
      requirePin: false,
      textSize: 'design',
      periods: [...DEFAULT_EMENU_PERIODS],
      coverUrl: null,
    },
    period: { ...DEFAULT_EMENU_PERIODS[1]!, end: DEFAULT_EMENU_PERIODS[2]!.start },
    nextChangeAt: null,
    categories: [
      {
        id: 1,
        name: '西式午餐',
        nameEn: 'WESTERN LUNCH',
        periods: [],
        window: null,
        open: true,
        pages: [
          {
            layout: 'duo_row',
            title: '',
            titleEn: '',
            dishes: [dish(1, '温泉蛋黑松露奶油意粉', 'Hot Spring Egg Spaghetti', '慢火熬煮。', 'Slow cooked.'), dish(2, '和牛牛肉汉堡', 'Wagyu Beef Burger', '黄椒酱的加入，让汉堡更香。', '', '尾')],
          },
          { layout: 'duo_row', title: '', titleEn: '', dishes: [dish(4, '香煎三文鱼', 'Pan-seared Salmon'), dish(5, '凯撒沙拉', 'Caesar Salad')] },
        ],
      },
      {
        id: 2,
        name: '中式午餐',
        nameEn: 'CHINESE LUNCH',
        periods: [],
        window: null,
        open: true,
        pages: [{ layout: 'cover', title: '', titleEn: '', dishes: [dish(3, '广式猪脚姜浸花胶', 'Cantonese Pork Trotter', '猪脚姜。', '')] }],
      },
    ],
    later: [],
    tables: [],
  };
}

/** 小米平板大小的窗口：菜单、找客人、桌号用合成的，写请求掐掉 */
async function pad(browser: Browser, baseURL: string | undefined) {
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

/** 屏幕上看得到的字里的汉字（找出来好报是哪几个字） */
const zhIn = (text: string) => [...new Set(text.match(new RegExp(ZH.source, 'g')) ?? [])].join('');

test.describe('8.4.x 电子菜单工作台需求汇总 4', () => {
  test('工作台导入图片：只在这一页、垫在菜下面、铺满整页；换一页看不到；右边改上下、改成每一页都有（会写草稿，不发布）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '整套流程只跑一次');
    test.setTimeout(120_000);
    await login(page);
    await resetDraft(page);
    // 画布上的菜单用合成的（演示库的电子菜单不一定有两页）：只读，不改后台
    await page.route('**/api/studio/emenu/menu*', (route) => route.fulfill({ json: syntheticMenu() }));
    try {
      await page.goto('/studio/emenu');
      await expect(page.getByTestId('studio-canvas')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('studio-screen-menu').click();
      await page.getByTestId('studio-period').selectOption('all');
      const pages = page.getByTestId('studio-canvas-page');
      await expect(pages.locator('option')).toHaveCount(3);
      await pages.selectOption({ index: 0 });

      // 打开「导入图片」，选电脑里的一张图：看得到预览与大小
      await page.getByTestId('studio-import-image').click();
      const dialog = page.getByTestId('studio-image-import');
      await expect(dialog).toBeVisible();
      await page.getByTestId('studio-image-file').setInputFiles({ name: 'E2E 底图.png', mimeType: 'image/png', buffer: await pngBytes(page) });
      await expect(page.getByTestId('studio-image-preview')).toBeVisible();
      // 本机选的图画在小画布上（不把本机文件的地址放进 <img src>）：画出来是原图的大小
      await expect.poll(() => page.getByTestId('studio-image-preview').evaluate((c) => (c as HTMLCanvasElement).width)).toBe(480);
      await expect(page.getByTestId('studio-image-info')).toContainText('480×320');
      // 默认只在这一页；选「垫在菜下面」「铺满整页」
      await expect(page.getByTestId('studio-image-place-hint')).toContainText('跟着这一页左右滑');
      await dialog.getByRole('radio', { name: '垫在菜下面' }).click();
      await page.getByTestId('studio-image-size-cover').click();
      await page.getByTestId('studio-image-confirm').click();
      await expect(dialog).toBeHidden();

      // 画布上这一页有（嵌在这一页那一层里），右边说只在这一页、垫在菜下面
      const canvas = page.getByTestId('studio-canvas');
      const layer = canvas.locator('[data-page-images]');
      await expect(layer).toHaveCount(1);
      await expect(layer.locator('img')).toHaveCount(1);
      const key = await layer.getAttribute('data-page-images');
      expect(key).toMatch(/^\d+-\d+$/);
      await expect(page.getByTestId('studio-image-page')).toHaveAttribute('data-page', key!);
      await expect(page.getByTestId('studio-image-under')).toHaveClass(/border-pine/);
      // 填满整页：右边的位置与大小是 0、0、1024、768
      await expect(page.getByTestId('studio-prop-x')).toHaveValue('0');

      // 换一页：看不到；换回来：还在
      await pages.selectOption({ index: 1 });
      await expect(canvas.locator('[data-page-images]')).toHaveCount(0);
      await pages.selectOption({ index: 0 });
      await expect(canvas.locator('[data-page-images]')).toHaveCount(1);

      // 选中它，改成盖在菜上面、每一页都有：嵌在这一页的那一层没有了（成了每一页都有的装饰）
      await page.getByTestId('studio-tab-layers').click();
      await page.locator('[data-testid^="studio-layer-page-"]').first().click();
      await page.getByTestId('studio-image-over').click();
      await expect(page.getByTestId('studio-image-over')).toHaveClass(/border-pine/);
      await page.getByTestId('studio-image-unpin').click();
      await expect(page.getByTestId('studio-image-page')).toHaveAttribute('data-page', '');
      await expect(canvas.locator('[data-page-images]')).toHaveCount(0);
      await pages.selectOption({ index: 1 });
      await expect(canvas.locator('img[src*="/api/studio/assets/"]').first()).toBeVisible();
      // 等自动保存存上，草稿里这张图没有 page
      await expect(page.getByTestId('studio-save-status')).toHaveAttribute('data-status', 'saved', { timeout: 15_000 });
      const draft = await getJson<StudioState>(page, '/api/studio/emenu');
      const imgs = draft.draft.doc.screens.menu!.nodes.filter((n) => n.type === 'image');
      expect(imgs).toHaveLength(1);
      expect(imgs[0]).not.toHaveProperty('page');
    } finally {
      await page.goto('/');
      await resetDraft(page);
    }
  });

  test('平板：嵌在第 1 页的图只在第 1 页；切到英文整个点餐页没有汉字，切回中文照旧（预览码打开草稿，合成菜单，只读）', async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '另开小米平板大小的窗口，只跑一次');
    test.setTimeout(120_000);
    const { ctx, page } = await pad(browser, baseURL);
    try {
      const asset = await send<StudioAssetView>(page, 'post', '/api/studio/assets', { name: 'E2E 嵌页图.png', data: (await pngBytes(page, 300, 200, '#2f6b4f')).toString('base64') });
      const doc: StudioDoc = JSON.parse(JSON.stringify(defaultStudioDoc('emenu')));
      const extra = DocSchema.shape.screens.parse({
        s: {
          nodes: [
            { type: 'image', id: 'i-e2e-page', x: 700, y: 140, w: 240, h: 160, asset: asset.id, page: '1-0' },
            // 设计师只写了中文的一行字：切到英文不显示
            { type: 'text', id: 't-e2e-zh', x: 60, y: 700, w: 300, h: 30, text: { zh: 'E2E 只有中文' } },
          ],
        },
      }).s!.nodes;
      doc.screens.menu!.nodes.push(...extra);
      const { code } = await send<{ code: string }>(page, 'post', '/api/studio/emenu/preview-code', { doc });
      await page.goto(`/emenu?studio=${code}`);
      await expect(page.getByTestId('emenu-studio-preview')).toBeVisible();

      // 起始页切到英文：版权行没有汉字（汤崎写成 TANGQI）
      await page.getByTestId('emenu-lang').click();
      await expect(page.getByTestId('emenu-footer')).toHaveText('COPYRIGHT©2026 TANGQI ALL RIGHTS RESERVED');
      await page.getByTestId('emenu-lang').click();
      await expect(page.getByTestId('emenu-footer')).toContainText('汤崎');

      await enterMenu(page);
      // 第 1 页有嵌着的图，在屏幕上；第 2 页、第 3 页没有
      const pinned = page.locator('[data-page-images="1-0"]');
      await expect(pinned.locator('img')).toBeVisible();
      await expect(pinned).toBeInViewport();
      await expect(page.locator('[data-page-images="1-1"]')).toHaveCount(0);
      await expect(page.locator('[data-page-images="2-0"]')).toHaveCount(0);
      await expect(page.getByText('E2E 只有中文', { exact: true })).toBeVisible();
      // 翻到中式午餐：第 1 页的图跟着翻走，不在屏幕上
      await page.getByTestId('emenu-cat-2').click();
      await expect(pinned).not.toBeInViewport();

      // 切到英文：点餐页上一个汉字也没有（分类页签、菜名下面、售罄、预览条、设计师的字）
      await page.getByTestId('emenu-lang').click();
      await expect(page.getByTestId('emenu')).toHaveAttribute('data-lang', 'en');
      await expect(page.getByTestId('emenu-cat-2')).toHaveText('CHINESE LUNCH');
      for (const cat of ['emenu-cat-2', 'emenu-cat-1']) {
        await page.getByTestId(cat).click();
        const text = await page.getByTestId('emenu').innerText();
        expect(zhIn(text), `${cat} 那一页上的汉字`).toBe('');
      }
      await expect(page.getByTestId('emenu-name-2')).toContainText('Wagyu Beef Burger');
      await expect(page.getByText('E2E 只有中文', { exact: true })).toHaveCount(0);
      // 菜品大图（没有英文介绍的不显示中文介绍）、订单抽屉
      await page.getByTestId('emenu-photo-2').click();
      await expect(page.getByTestId('emenu-detail')).toBeVisible();
      await expect(page.getByTestId('emenu-detail-desc')).not.toContainText('黄椒酱');
      expect(zhIn(await page.getByTestId('emenu').innerText()), '菜品大图上的汉字').toBe('');
      await page.getByTestId('emenu-detail-close').click();
      await page.getByTestId('emenu-order-open').click();
      await expect(page.getByTestId('emenu-drawer')).toContainText('DISH INFORMATION');
      expect(zhIn(await page.getByTestId('emenu').innerText()), '订单抽屉里的汉字').toBe('');
      await page.mouse.click(100, 400);
      await expect(page.getByTestId('emenu-drawer')).toBeHidden();

      // 切回中文：中文照旧（分类、菜名下面的英文小字、介绍、设计师的字）
      await page.getByTestId('emenu-lang').click();
      await expect(page.getByTestId('emenu-cat-1')).toContainText('西式午餐');
      await expect(page.getByTestId('emenu-dish-1')).toContainText('温泉蛋黑松露奶油意粉');
      await expect(page.getByText('E2E 只有中文', { exact: true })).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
});

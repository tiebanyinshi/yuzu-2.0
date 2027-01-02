// 8.1.6 平板电子菜单与工作台的二次整改（docs/EMENU.md 第 15 节，docs/HANDOFF_V816.md）的浏览器验收。只在「门店电脑」这一组跑，
// 平板那一段另开小米平板 6S Pro 12.4 大小的窗口（1355 × 903，3:2，HyperOS 默认显示大小）：
//   ① 铺满屏幕（出血）：欢迎页的底（2027-01-02 起只有工作台预览有，在 ③ 里核对）、压暗层、抽屉、菜品大图铺到屏幕边，点两边与点压暗层一样；菜单页左右不露出相邻的页；
//      大图开着时右上角四样照常能点、能切语言（合成菜单，只读）；
//   ② 英文补齐：服务员那一步英文在上、中文在下；门店系统的拒绝按拒绝码给英文（合成接口，写请求不到门店系统）；
//   ③ 菜品大图单独一层：设计师在菜单页上加的装饰压不到大图上（预览码打开草稿，只读）；
//   ④ 工作台编辑顶栏：拖着一块时标出与左右两块的间距、在「间距」里改一条只动那一条；预览码打开平板，顶栏照改过的画；
//      用完把草稿放回内置的默认版面（会写草稿，不发布）。工作台与平板都按门店「字与按钮的大小」那一档（默认放大；
//      别的用例改成设计稿原样时按原样），用例读出是哪一档再核对，不靠用例的先后。
// 只要 seed-demo 的店主 linlan（密码 yuzu2026）。可重复执行。
import { expect, test, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import type { EmenuMenu } from '../src/shared/emenu';
import { defaultStudioDoc, DocSchema, EMENU_HEADER_LAYOUT, findSlotDef, resolveSlot, slotDefault, slotSpot, type EmenuSlotMode, type StudioDoc, type StudioState } from '../src/shared/studio';
import { enterPreview, enterViaDesk, expectDesk, fillSeat, mockDesk } from './emenu-tablet';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
/** 小米平板 6S Pro 12.4：屏幕 3048 × 2032，HyperOS 默认显示大小下网页看到 1355 × 903 */
const XIAOMI = { width: 1355, height: 903 };
const SCALE = Math.min(XIAOMI.width / 1024, XIAOMI.height / 768);
const LEFT = (XIAOMI.width - 1024 * SCALE) / 2;

async function login(page: Page, username = 'linlan') {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 合成的菜单：两个分类（一页「两菜 · 并排」、一页「分类封面」），不要点单密码；字的大小默认照设计稿原样（textSize 可以另给） */
function syntheticMenu(textSize: EmenuMenu['rules']['textSize'] = 'design', images?: Record<number, string>): EmenuMenu {
  const dish = (id: number, name: string, nameEn: string, description = '', descriptionEn = '') => ({
    id,
    name,
    nameEn,
    tagline: '',
    description,
    attrs: [],
    unit: '份',
    taglineEn: '',
    descriptionEn,
    attrsEn: [],
    unitEn: '',
    imageUrl: images?.[id] ?? null,
    detailUrl: null,
    specs: [{ itemId: 9000 + id, label: '', labelEn: '', price: 4200, state: 'ok' as const, remaining: null }],
  });
  return {
    serverTime: new Date().toISOString(),
    businessDate: '2026-11-17',
    enabled: true,
    rules: {
      footerText: 'COPYRIGHT©2026 汤崎 ALL RIGHTS RESERVED',
      avoidOptions: ['不加香菜'],
      serveOptions: ['即起'],
      idleMinutes: 0,
      langSwitch: true,
      optionsEn: {},
      motion: false,
      requirePin: false,
      textSize,
      coverUrl: null,
    },
    categories: [
      {
        id: 1,
        name: '西式午餐',
        nameEn: 'WESTERN LUNCH',
        open: true,
        pages: [
          {
            layout: 'duo_row',
            title: '',
            titleEn: '',
            dishes: [dish(1, '温泉蛋黑松露奶油意粉', 'Hot Spring Egg And Black Truffle Cream Spaghetti', '慢火熬煮。', 'Slow cooked.'), dish(2, '和牛牛肉汉堡', 'Wagyu Beef Burger')],
          },
        ],
      },
      {
        id: 2,
        name: '中式午餐',
        nameEn: 'CHINESE LUNCH',
        open: true,
        pages: [{ layout: 'cover', title: '', titleEn: '', dishes: [dish(3, '广式猪脚姜浸花胶', 'Cantonese Pork Trotter')] }],
      },
    ],
    tables: [],
  };
}

/** 小米平板大小的窗口，用店主登录（店主有「打开平板点餐」）；菜单、找客人、桌号用合成的，写请求交给 onWrite（不给就掐掉） */
async function xiaomiPad(
  browser: Browser,
  baseURL: string | undefined,
  onWrite?: Parameters<Page['route']>[1],
  textSize?: EmenuMenu['rules']['textSize'],
  opts?: { viewport?: { width: number; height: number }; images?: Record<number, string> },
) {
  const ctx = await browser.newContext({ baseURL, viewport: opts?.viewport ?? XIAOMI, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const page = await ctx.newPage();
  await login(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/emenu/**', (route, request) => {
    const url = new URL(request.url());
    if (request.method() !== 'GET') return onWrite ? onWrite(route, request) : route.abort();
    if (url.pathname === '/api/emenu/menu') return route.fulfill({ json: syntheticMenu(textSize, opts?.images) });
    if (url.pathname === '/api/emenu/guest') return route.fulfill({ json: { visitId: 1, tagCode: 'A8060', ordered: [], orderedTotal: 0 } });
    if (url.pathname === '/api/emenu/table') return route.fulfill({ json: { tableName: 'A01' } });
    if (url.pathname.startsWith('/api/emenu/orders/by-key/')) return route.fulfill({ json: { found: false, abandoned: false } });
    return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: '没有' } } });
  });
  // 工作台预览（设计师 2026-12-17 起凭预览码另取菜单 /api/studio/preview/<码>/menu，docs/EMENU_STUDIO_1217.md）：同一份合成菜单
  await page.route(
    (u) => /^\/api\/studio\/preview\/[^/]+\/menu$/.test(u.pathname),
    (route) => route.fulfill({ json: syntheticMenu(textSize, opts?.images) }),
  );
  await mockDesk(page);
  await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith('yuzu.emenu.'))
      .forEach((k) => localStorage.removeItem(k)),
  );
  return { ctx, page };
}

/** 平板：选桌页点桌、填手牌和人数，马上进菜单；工作台预览（?studio=）是欢迎页点一下 */
async function enterMenu(page: Page) {
  if (new URL(page.url()).searchParams.has('studio')) await enterPreview(page);
  else await enterViaDesk(page);
}

/** 屏幕上这一点最上面是哪一块（往上找第一个带 data-testid 的） */
const topAt = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([px, py]) => {
      let el: Element | null = document.elementFromPoint(px!, py!);
      while (el && !el.getAttribute('data-testid')) el = el.parentElement;
      return el?.getAttribute('data-testid') ?? null;
    },
    [x, y],
  );
const within = (page: Page, x: number, y: number, testId: string) =>
  page.evaluate(([px, py, id]) => !!document.elementFromPoint(px as number, py as number)?.closest(`[data-testid="${id}"]`), [x, y, testId] as const);

/**
 * 一屏（不给 testId 就是开着的弹窗）放不放得下：整页与里面能滚的每一块都不出滚动条，按钮、输入框都完整在屏幕里、
 * 不小于 44 像素、字不被截，输入框的字不小于 16 像素（小了 iPad 一点就自动放大）。答复不对的地方，空的就是都对
 */
const layoutProblems = (page: Page, testId?: string) =>
  page.evaluate((id) => {
    const root = document.querySelector<HTMLElement>(id ? `[data-testid="${id}"]` : '[role=dialog]');
    if (!root) return ['没有这一屏'];
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > innerWidth + 1 || doc.scrollHeight > innerHeight + 1 || scrollX || scrollY) out.push(`整页能滚：${doc.scrollWidth}×${doc.scrollHeight}`);
    if ((window.visualViewport?.scale ?? 1) !== 1) out.push('页面被放大');
    for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
      const style = getComputedStyle(el);
      const name = el.dataset.testid ?? el.getAttribute('aria-label') ?? (el.getAttribute('class') ?? el.tagName).slice(0, 40);
      if (/auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1) out.push(`${name} 上下能滚`);
      if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1) out.push(`${name} 左右能滚`);
      if (!el.matches('button, input')) continue;
      const r = el.getBoundingClientRect();
      if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) out.push(`${name} 出了屏幕`);
      // 看着小的（弹窗的「关闭」）把接手指的范围往外放了：按中心往外 21 像素四个方向真的点得到才算
      const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
      const hit = [
        [cx - 21, cy],
        [cx + 21, cy],
        [cx, cy - 21],
        [cx, cy + 21],
      ].every(([x, y]) => el.contains(document.elementFromPoint(x!, y!)));
      if ((r.width < 43.5 || r.height < 43.5) && !hit) out.push(`${name} 太小：${Math.round(r.width)}×${Math.round(r.height)}`);
      const text = document.createRange();
      text.selectNodeContents(el);
      const t = text.getBoundingClientRect();
      if (el.matches('button') && (t.left < r.left - 1 || t.right > r.right + 1 || t.top < r.top - 1 || t.bottom > r.bottom + 1)) out.push(`${name} 的字被截`);
      if (el.matches('input') && parseFloat(style.fontSize) < 16) out.push(`${name} 字号 ${style.fontSize}`);
    }
    return out;
  }, testId);

/** 把工作台的草稿放回内置的默认版面 */
async function resetDraft(page: Page) {
  const s = await getJson<StudioState>(page, '/api/studio/emenu');
  await send(page, 'put', '/api/studio/emenu/draft', { rev: s.draft.rev, doc: defaultStudioDoc('emenu') });
}

test.describe('8.1.6 平板电子菜单与工作台的二次整改', () => {
  test('小米平板 6S Pro 12.4：底色、压暗层、抽屉、大图铺到屏幕边，两边不露相邻的页；大图开着时右上角四样照常能点、能切语言（合成菜单，只读）', async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '另开小米平板大小的窗口，只跑一次');
    const { ctx, page } = await xiaomiPad(browser, baseURL);
    try {
      await page.goto('/emenu');
      await enterViaDesk(page);
      // 舞台照旧是 1024 × 768 等比放大、居中；左右各多出约 64 设计像素（出血）
      const stage = (await page.locator('[data-emenu-stage]').boundingBox())!;
      expect(stage.x).toBeCloseTo(LEFT, 0);
      expect(stage.width).toBeCloseTo(1024 * SCALE, 0);
      expect(Number(await page.locator('[data-emenu-stage]').getAttribute('data-bleed-x'))).toBeCloseTo(LEFT / SCALE, 0);

      // 菜单页：两边是底色，不露出相邻的页
      expect(await page.evaluate(() => !!document.elementFromPoint(8, 450)?.closest('[data-page]'))).toBe(false);
      expect(await page.evaluate(([w]) => !!document.elementFromPoint(w! - 8, 450)?.closest('[data-page]'), [XIAOMI.width])).toBe(false);

      // 搜索：压暗层铺到屏幕边；点左边空出来的地方关掉
      await page.getByTestId('emenu-search-open').click();
      const fill = (await page.getByTestId('emenu-backdrop-fill').boundingBox())!;
      expect(fill.x).toBeLessThanOrEqual(0.5);
      expect(fill.x + fill.width).toBeGreaterThanOrEqual(XIAOMI.width - 0.5);
      await page.mouse.click(20, 600);
      await expect(page.getByTestId('emenu-backdrop-fill')).toHaveCount(0);

      // 订单抽屉：底铺到屏幕右边
      await page.getByTestId('emenu-order-open').click();
      await expect(page.getByTestId('emenu-drawer')).toBeVisible();
      expect(await within(page, XIAOMI.width - 4, 450, 'emenu-drawer')).toBe(true);
      await page.mouse.click(20, 600);
      await expect(page.getByTestId('emenu-drawer')).toHaveCount(0);

      // 菜品大图（BQ2：点击图片不再放大详情，由菜名打开）：铺到屏幕边；顶栏的中英切换、搜索照常能点
      await page.getByTestId('emenu-photo-1').click();
      await expect(page.getByTestId('emenu-detail')).toHaveCount(0);
      await page.getByTestId('emenu-name-1').click();
      const photo = (await page.getByTestId('emenu-detail-photo').boundingBox())!;
      expect(photo.x).toBeLessThanOrEqual(0.5);
      expect(photo.x + photo.width).toBeGreaterThanOrEqual(XIAOMI.width - 0.5);
      await expect(page.getByTestId('emenu-detail-name')).toHaveText('温泉蛋黑松露奶油意粉');
      await page.getByTestId('emenu-lang').click();
      await expect(page.getByTestId('emenu-detail-name')).toHaveText('Hot Spring Egg And Black Truffle Cream Spaghetti');
      await expect(page.getByTestId('emenu-detail-desc')).toHaveText('Slow cooked.');
      for (const id of ['emenu-lang', 'emenu-search-open', 'emenu-order-open', 'emenu-tag']) {
        const b = (await page.getByTestId(id).boundingBox())!;
        expect(await topAt(page, b.x + b.width / 2, b.y + b.height / 2), id).toBe(id);
      }
      await page.getByTestId('emenu-search-open').click();
      await expect(page.getByTestId('emenu-backdrop-fill')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('英文：服务员那一步只写英文（8.4.x EE4）；门店系统的拒绝按拒绝码给英文（合成接口，写请求不到门店系统）', async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '另开小米平板大小的窗口，只跑一次');
    let posts = 0;
    const { ctx, page } = await xiaomiPad(browser, baseURL, (route, request) => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/emenu/orders') {
        posts += 1;
        // 第一次：服务器出错（结果不明 → 结果待确认）；重新提交：沽清（明确拒绝 → 先作废编号再说没有下成）
        if (posts === 1) return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: '服务器内部错误' } } });
        return route.fulfill({ status: 409, json: { error: { code: 'DISH_SOLD_OUT', message: '「和牛牛肉汉堡」今天已沽清（卖完了），请换一道菜' } } });
      }
      if (path.endsWith('/abandon')) return route.fulfill({ json: { found: false, abandoned: true } });
      return route.abort();
    });
    try {
      await page.goto('/emenu');
      await enterViaDesk(page);
      await page.getByTestId('emenu-lang').click();
      await page.getByTestId('emenu-add-2').click();
      await page.getByTestId('emenu-order-open').click();
      await page.getByTestId('emenu-submit').click();
      await expect(page.getByTestId('emenu-confirm')).toContainText('CONFIRM INFORMATION');
      await page.getByTestId('emenu-confirm-go').click();

      // 结果待确认：按钮、说明都是英文；8.4.x 起英文页面不留中文（EE4），下面不再有门店系统的中文
      const pending = page.getByTestId('emenu-pending');
      await expect(pending).toContainText('ORDER NOT CONFIRMED YET');
      await expect(pending.getByTestId('emenu-pending-check')).toHaveText('Check result');
      await expect(pending.getByTestId('emenu-error')).toContainText('The store system ran into a problem');
      await expect(pending.getByTestId('emenu-error').getByTestId('emenu-zh-line')).toHaveCount(0);
      await pending.getByTestId('emenu-pending-check').click();
      await expect(pending.getByTestId('emenu-hint')).toContainText('No placed order found yet');
      await expect(pending.getByTestId('emenu-hint').getByTestId('emenu-zh-line')).toHaveCount(0);
      expect(await pending.innerText()).not.toMatch(/[\u3400-\u9fff]/);

      // 重新提交被拒（沽清）：先作废编号，再说没有下成——英文按拒绝码，不带门店系统原来的中文
      await pending.getByTestId('emenu-pending-retry').click();
      const notice = page.getByTestId('emenu-notice');
      await expect(notice).toContainText('This order was not placed: A dish has just sold out');
      await expect(notice.getByTestId('emenu-zh-line')).toHaveCount(0);
      await expect(notice.getByTestId('emenu-notice-ok')).toHaveText('OK');
      expect(await notice.innerText()).not.toMatch(/[\u3400-\u9fff]/);
      // 弹窗没有超出屏幕
      const box = (await notice.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(XIAOMI.height);
      expect(posts).toBe(2);
      // 明确没下成：菜还在「未下单」里，改了再下
      await notice.getByTestId('emenu-notice-ok').click();
      await expect(page.getByTestId('emenu-drawer')).toBeVisible();
      await expect(page.getByTestId('emenu-order-count')).toHaveText('1');
    } finally {
      await ctx.close();
    }
  });

  test('菜品大图单独一层：设计师在菜单页上加的装饰压不到大图上（预览码打开草稿，只读）', async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '另开小米平板大小的窗口，只跑一次');
    const { ctx, page } = await xiaomiPad(browser, baseURL);
    try {
      // 菜单页上加一行字（压在菜单页中间），做成预览码
      const doc: StudioDoc = JSON.parse(JSON.stringify(defaultStudioDoc('emenu')));
      const deco = DocSchema.shape.screens.parse({ s: { nodes: [{ type: 'text', id: 't-e2e-deco', x: 300, y: 330, w: 420, h: 60, text: { zh: 'E2E 装饰' } }] } }).s!.nodes[0]!;
      doc.screens.menu!.nodes.push(deco);
      const { code } = await send<{ code: string }>(page, 'post', '/api/studio/emenu/preview-code', { doc });
      await page.goto(`/emenu?studio=${code}`);
      await expect(page.getByTestId('emenu-studio-preview')).toBeVisible();
      // 欢迎页铺到屏幕边：点两边空出来的地方与点中间一样
      await expect(page.getByTestId('emenu-start')).toBeVisible();
      expect(await within(page, 8, 450, 'emenu-start')).toBe(true);
      await enterMenu(page);
      // 装饰本来不接点按（点下去落到下面的菜上）；量叠放的先后时只让这一行字接点按
      const decoText = page.getByText('E2E 装饰', { exact: true });
      await expect(decoText).toBeVisible();
      await decoText.evaluate((el) => ((el as HTMLElement).style.pointerEvents = 'auto'));
      const d = (await decoText.boundingBox())!;
      const at = { x: d.x + d.width / 2, y: d.y + d.height / 2 };
      // 没开大图时装饰在最上面
      expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.textContent === 'E2E 装饰', [at.x, at.y])).toBe(true);
      // 开着大图（BQ2：点图不再放大，点菜名打开）：同一点上是大图，装饰被盖住
      await page.getByTestId('emenu-photo-1').click();
      await expect(page.getByTestId('emenu-detail')).toHaveCount(0);
      await page.getByTestId('emenu-name-1').click();
      await expect(page.getByTestId('emenu-detail')).toBeVisible();
      expect(await within(page, at.x, at.y, 'emenu-detail')).toBe(true);
    } finally {
      await ctx.close();
    }
  });

  test('菜品详情：全屏氛围背景铺满屏幕，主图按原比例完整落在简介卡片上方不被遮挡（竖图与超宽图，宽屏与平板两档）', async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '另开宽屏与小米平板窗口验证，只跑一次');
    const svgImg = (w: number, h: number, fill: string) =>
      `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${fill}"/></svg>`)}`;
    const images = { 1: svgImg(900, 1200, '#5a3d2b'), 2: svgImg(2400, 800, '#3a4a3b') };
    const cases: { label: string; viewport: { width: number; height: number }; textSize: EmenuMenu['rules']['textSize'] }[] = [
      { label: '宽屏 1920×977 · 原样档', viewport: { width: 1920, height: 977 }, textSize: 'design' },
      { label: '小米平板 1355×903 · 放大档', viewport: XIAOMI, textSize: 'large' },
    ];
    for (const c of cases) {
      const { ctx, page } = await xiaomiPad(browser, baseURL, undefined, c.textSize, { viewport: c.viewport, images });
      try {
        await page.goto('/emenu');
        await enterViaDesk(page);
        await page.getByTestId('emenu-photo-1').click();
        await expect(page.getByTestId('emenu-detail')).toHaveCount(0);
        await page.getByTestId('emenu-name-1').click();
        await expect(page.getByTestId('emenu-detail')).toBeVisible();

        // 全屏背景照旧铺满整个屏幕宽度
        const backdrop = (await page.getByTestId('emenu-detail-photo').boundingBox())!;
        expect(backdrop.x, c.label).toBeLessThanOrEqual(0.5);
        expect(backdrop.x + backdrop.width, c.label).toBeGreaterThanOrEqual(c.viewport.width - 0.5);

        // 竖图（3:4）：完整落在简介卡片上方且保持原始宽高比，不压关闭与下一道按钮
        const detail = (await page.getByTestId('emenu-detail').boundingBox())!;
        const card = (await page.getByTestId('emenu-detail-card').boundingBox())!;
        const closeBtn = (await page.getByTestId('emenu-detail-close').boundingBox())!;
        const nextBtn = (await page.getByTestId('emenu-detail-next').boundingBox())!;
        const imgLoc = page.getByTestId('emenu-detail-image');
        await expect.poll(() => imgLoc.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(900);
        await expect(imgLoc).toHaveAttribute('data-fitted', 'true');
        const portrait = (await imgLoc.boundingBox())!;
        expect(portrait.y, `${c.label} 竖图上沿`).toBeGreaterThan(detail.y);
        expect(portrait.y + portrait.height, `${c.label} 竖图下沿在卡片上方`).toBeLessThan(card.y - 1);
        expect(portrait.width / portrait.height, `${c.label} 竖图宽高比`).toBeCloseTo(900 / 1200, 2);
        expect(portrait.x + portrait.width, `${c.label} 竖图不压关闭按钮`).toBeLessThan(closeBtn.x);
        expect(portrait.x + portrait.width, `${c.label} 竖图不压下一道按钮`).toBeLessThan(nextBtn.x);

        // 切到下一道超宽图（3:1）：按原比例收宽，仍严格在卡片上方且让开左右圆按钮
        await page.getByTestId('emenu-detail-next').click();
        await expect.poll(() => imgLoc.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2400);
        await expect(imgLoc).toHaveAttribute('data-fitted', 'true');
        const prevBtn = (await page.getByTestId('emenu-detail-prev').boundingBox())!;
        const wide = (await imgLoc.boundingBox())!;
        expect(wide.y, `${c.label} 超宽图上沿`).toBeGreaterThan(detail.y);
        expect(wide.y + wide.height, `${c.label} 超宽图下沿在卡片上方`).toBeLessThan(card.y - 1);
        expect(wide.width / wide.height, `${c.label} 超宽图宽高比`).toBeCloseTo(2400 / 800, 1);
        expect(wide.x, `${c.label} 超宽图不压上一道按钮`).toBeGreaterThan(prevBtn.x + prevBtn.width);
        expect(wide.x + wide.width, `${c.label} 超宽图不压关闭按钮`).toBeLessThan(closeBtn.x);
      } finally {
        await ctx.close();
      }
    }
  });

  test('工作台编辑顶栏：拖着时标出与左右两块的间距、改一条间距只动那一条；预览码打开平板，顶栏照改过的画；用完草稿放回默认（会写草稿，不发布）', async ({ page, browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '整套流程只跑一次');
    test.setTimeout(120_000);
    await login(page);
    await resetDraft(page);
    try {
      await page.goto('/studio/emenu');
      await expect(page.getByTestId('studio-canvas')).toBeVisible({ timeout: 30_000 });
      // 工作台照门店「字与按钮的大小」打开（8.1.4）：拖动、改间距改的是这一档的位置；平板也按这一档画（下面合成的平板菜单照它给）
      const rules = (await getJson<EmenuMenu>(page, '/api/studio/emenu/menu')).rules;
      const mode: EmenuSlotMode = rules.textSize === 'design' ? 'design' : 'big';
      await expect(page.getByTestId('studio-text-size')).toContainText(mode === 'big' ? '放大' : '原样');
      await page.getByTestId('studio-tab-templates').click();
      await page.getByTestId('studio-layout-header').click();
      await expect(page.getByTestId('studio-template-canvas')).toBeVisible();
      for (const k of ['logo', 'cats', 'lang', 'search', 'order', 'tag']) await expect(page.getByTestId(`studio-slot-${k}`)).toBeVisible();
      // 没选中时右边就列出间距：左页边 40、字标 ↔ 分类……
      const gaps = page.getByTestId('studio-head-gaps');
      await expect(gaps).toBeVisible();
      await expect(page.getByTestId('studio-head-gap-0')).toHaveValue('40');
      const before = async () => Promise.all([0, 1, 2, 3, 4, 5, 6].map((i) => page.getByTestId(`studio-head-gap-${i}`).inputValue()));
      const start = await before();

      // 拖着搜索往右挪一点：左右两边的间距线标着数，随手指变
      const s = (await page.getByTestId('studio-slot-search').boundingBox())!;
      await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
      await page.mouse.down();
      await page.mouse.move(s.x + s.width / 2 + 3, s.y + s.height / 2, { steps: 3 });
      await expect(page.getByTestId('studio-gap-left')).toBeVisible();
      await expect(page.getByTestId('studio-gap-right')).toBeVisible();
      const l1 = Number(await page.getByTestId('studio-gap-left').getAttribute('data-gap'));
      // 8.4.x 起拖动有「等距」吸附（离两边一样宽差 5 像素以内会吸住），再往右拖过吸附的范围
      await page.mouse.move(s.x + s.width / 2 + 14, s.y + s.height / 2, { steps: 4 });
      await expect.poll(async () => Number(await page.getByTestId('studio-gap-left').getAttribute('data-gap'))).toBeGreaterThan(l1);
      await page.mouse.up();
      await expect.poll(async () => Number(await page.getByTestId('studio-head-gap-3').inputValue())).toBeGreaterThan(Number(start[3]));
      const moved = await before();
      expect(Number(moved[4])).toBeLessThan(Number(start[4]));

      // 「间距」里把「订单 ↔ 手牌」改成 30：只动这一条（右边一组靠右贴住，左边几块一起挪、分类收放）
      await page.getByTestId('studio-head-gap-5').fill('30');
      await page.getByTestId('studio-head-gap-5').press('Enter');
      await expect(page.getByTestId('studio-head-gap-5')).toHaveValue('30');
      const after = await before();
      for (const i of [0, 1, 2, 3, 4, 6]) expect(Math.abs(Number(after[i]) - Number(moved[i])), `第 ${i} 条间距`).toBeLessThanOrEqual(0.1);

      // 自动保存以后：预览码打开平板，顶栏的搜索照改过的位置画（只改了工作台开着的那一档）
      await expect.poll(async () => (await getJson<StudioState>(page, '/api/studio/emenu')).draft.doc.templates?.header?.search?.[mode] ?? null, { timeout: 15_000 }).not.toBeNull();
      const draft = (await getJson<StudioState>(page, '/api/studio/emenu')).draft.doc;
      const searchDef = findSlotDef(EMENU_HEADER_LAYOUT, 'search')!;
      const searchX = slotSpot(resolveSlot(searchDef, draft.templates?.header?.search), mode).x;
      expect(searchX).not.toBeCloseTo(slotDefault(searchDef, mode).x, 1);
      const { code } = await send<{ code: string }>(page, 'post', '/api/studio/emenu/preview-code', { doc: draft });
      const pad = await xiaomiPad(browser, baseURL, undefined, rules.textSize);
      try {
        await pad.page.goto(`/emenu?studio=${code}`);
        // 预览的版面取回来了才量：欢迎页先按默认版面画，点得快时量到的是没改过的顶栏
        await expect(pad.page.getByTestId('emenu-studio-preview')).toBeVisible();
        await enterMenu(pad.page);
        const b = (await pad.page.getByTestId('emenu-search-open').boundingBox())!;
        expect(b.x).toBeCloseTo(LEFT + searchX * SCALE, 0);
      } finally {
        await pad.ctx.close();
      }
    } finally {
      // 先离开编辑器（不再自动保存），再把草稿放回默认
      await page.goto('about:blank');
      await page.waitForTimeout(1500);
      await login(page);
      await resetDraft(page);
    }
  });

  // 重点观察：iPad Pro 11 英寸（第一代，1194×834 / Safari 1194×760 / 竖屏 834×1194）电子菜单与选桌页（选区域、选桌、手牌和人数）自适应不回归；到期 2027-02-26
  test('iPad Pro 11 英寸（第一代）：横屏全屏、Safari 矮视口、竖屏引导，选区域、选桌、手牌和人数三屏不缩放、不滚、不裁切（合成菜单，只读）', async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '另开 iPad Pro 11 英寸（第一代）窗口验证，只跑一次');
    const IPAD_LAND = { width: 1194, height: 834 };
    const IPAD_SAFARI = { width: 1194, height: 760 };
    const IPAD_PORT = { width: 834, height: 1194 };
    const scale11 = Math.min(IPAD_LAND.width / 1024, IPAD_LAND.height / 768);
    const left11 = (IPAD_LAND.width - 1024 * scale11) / 2;

    const { ctx, page } = await xiaomiPad(browser, baseURL, undefined, 'large', { viewport: IPAD_LAND });
    try {
      await mockDesk(page, ['A01', 'A02', 'Z1'], { buffet: ['Z1'] });
      await page.goto('/emenu');
      // 打开就是选区域，不输密码。选区域 → 选桌 → 手牌和人数：三种视口各看一遍，都不出滚动条、不裁切、手指按得准，
      // 输入框字号 >= 16px（不触发 iPadOS Safari 自动放大）
      for (const viewport of [IPAD_LAND, IPAD_SAFARI, IPAD_PORT]) {
        const size = `${viewport.width}×${viewport.height}`;
        await page.setViewportSize(viewport);
        await expectDesk(page, 'zones');
        await expect(page.getByTestId('emenu-desk-zone-2')).toBeVisible();
        expect(await layoutProblems(page, 'emenu-desk'), `${size} 选区域`).toEqual([]);

        await page.getByTestId('emenu-desk-zone-1').click();
        await expectDesk(page, 'tables');
        await expect(page.getByTestId('emenu-desk-table-A02')).toBeVisible();
        expect(await layoutProblems(page, 'emenu-desk'), `${size} 选桌`).toEqual([]);

        await page.getByTestId('emenu-desk-table-A01').click();
        await expect(page.getByTestId('emenu-desk-seat')).toBeVisible();
        expect(await layoutProblems(page), `${size} 手牌和人数`).toEqual([]);
        // 没填就点：提示出来以后照样放得下
        await page.getByTestId('emenu-desk-seat-ok').click();
        await expect(page.getByTestId('emenu-desk-seat-error')).toBeVisible();
        expect(await layoutProblems(page), `${size} 手牌和人数（有提示）`).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('emenu-desk-seat')).toHaveCount(0);
        await page.getByTestId('emenu-desk-change-zone').click();
      }

      // 填手牌人数直接进菜单页：舞台按 1194×834 精确居中，左右出血约 37.8 设计像素，不显示竖屏提示
      await page.setViewportSize(IPAD_LAND);
      await page.getByTestId('emenu-desk-zone-1').click();
      await page.getByTestId('emenu-desk-table-A01').click();
      await fillSeat(page);
      await expect(page.getByTestId('emenu-header')).toBeVisible();
      await expect(page.getByTestId('emenu')).toHaveAttribute('data-orientation', 'landscape');
      await expect(page.getByTestId('emenu-portrait-hint')).toHaveCount(0);
      const stage = (await page.locator('[data-emenu-stage]').boundingBox())!;
      expect(stage.x).toBeCloseTo(left11, 0);
      expect(stage.width).toBeCloseTo(1024 * scale11, 0);
      expect(Number(await page.locator('[data-emenu-stage]').getAttribute('data-bleed-x'))).toBeCloseTo(left11 / scale11, 0);

      // 菜单页：全屏锁定禁止上下滑动（仅允许左右翻页），订单抽屉铺到 1194 右沿，自定义备注与搜索框字号均 >= 16px
      expect(await page.evaluate(() => document.documentElement.classList.contains('emenu-page-lock'))).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1 && window.scrollY === 0)).toBe(true);
      expect(await page.getByTestId('emenu-strip').evaluate((el) => getComputedStyle(el).touchAction)).toBe('none');
      await page.getByTestId('emenu-search-open').click();
      const emenuSearchFont = await page.getByTestId('emenu-search-input').evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
      expect(emenuSearchFont).toBeGreaterThanOrEqual(16);
      await page.mouse.click(12, 400);
      await expect(page.getByTestId('emenu-search')).toHaveCount(0);

      await page.getByTestId('emenu-order-open').click();
      expect(await within(page, IPAD_LAND.width - 4, 420, 'emenu-drawer')).toBe(true);
      await page.getByTestId('emenu-remark-open').click();
      await page.getByTestId('emenu-remark-custom-open').click();
      const remarkFont = await page.getByTestId('emenu-remark-custom').evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
      expect(remarkFont).toBeGreaterThanOrEqual(16);
      await page.getByTestId('emenu-remark-done').click();
      await page.mouse.click(12, 400);
      await expect(page.getByTestId('emenu-drawer')).toHaveCount(0);

      // Safari 横屏矮视口（1194 × 760）：左下角返回键与翻页点完整落在 760 高度内
      await page.setViewportSize(IPAD_SAFARI);
      await expect
        .poll(async () => {
          const b = await page.getByTestId('emenu-leave-key').boundingBox();
          return b ? b.y + b.height : Infinity;
        })
        .toBeLessThanOrEqual(IPAD_SAFARI.height + 1);
      await expect
        .poll(async () => {
          const b = await page.getByTestId('emenu-dots').boundingBox();
          return b ? b.y + b.height : Infinity;
        })
        .toBeLessThanOrEqual(IPAD_SAFARI.height + 1);

      // 竖屏拿持（834 × 1194）：展示非阻断横屏建议提示且可关闭，舞台仍完整显示
      await page.setViewportSize(IPAD_PORT);
      await expect(page.getByTestId('emenu')).toHaveAttribute('data-orientation', 'portrait');
      await expect(page.getByTestId('emenu-portrait-hint')).toBeVisible();
      await page.getByTestId('emenu-portrait-hint-close').click();
      await expect(page.getByTestId('emenu-portrait-hint')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });
});

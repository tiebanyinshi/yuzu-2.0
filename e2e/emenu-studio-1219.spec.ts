// 店主 2026-12-19 转来《工作台优化需求 222》（docs/EMENU_STUDIO_1219.md 第 8 节验收）的浏览器验收：只在「门店电脑」这一组执行。
//   工作台「版式 → 两菜 · 错落」看示例菜：
//     第 1 条 选中菜名价格那一块、里面的菜名：框画在字的外面，菜名不再被裁掉上缘；
//     第 2 条 右边「段间距」改成 40：价格往下走、蓝框跟着变大、价格还在框里；恢复默认回到原位；
//     第 3 条「大图 + 文字」的竖排小标题：「段间距」把中文、英文两列拉开；
//     第 4 条 左边「新增文字」：马上能打字，画布上多一段、能拖到别处，钉在这种版式；
//     第 5 条「编辑文案」：在第 1 道菜下面新加一段、能拖；选中它再点改的是它；
//     第 6 条 新增的文字 Ctrl + C / V 多出一份、能拖、方向键能挪、Delete 删掉；在右边改过数再点画布，Ctrl + C 仍然有反应；
//            版式里的块贴到另一块算「贴上了」，贴回它自己说清楚。
//   平板上（预览码打开草稿，合成的菜单，只读）：跟着「两菜 · 并排」的文案在用它的两页都有、别的版式的页没有；段间距生效。
// 会写工作台的草稿（用完放回内置的默认版面，不发布）。只在独立演示库。可重复执行。
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { EmenuMenu } from '../src/shared/emenu';
import { defaultStudioDoc, DocSchema, type StudioDoc, type StudioState } from '../src/shared/studio';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const XIAOMI = { width: 1355, height: 903 };

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

async function draftOf(page: Page): Promise<StudioDoc> {
  const res = await page.request.get('/api/studio/emenu');
  expect(res.ok()).toBe(true);
  return ((await res.json()) as StudioState).draft.doc;
}

/** 草稿放回内置的默认版面（版本号对不上时读最新的再放一次） */
async function resetDraft(page: Page) {
  for (let i = 0; i < 3; i++) {
    const s = (await (await page.request.get('/api/studio/emenu')).json()) as StudioState;
    const res = await page.request.put('/api/studio/emenu/draft', { data: { rev: s.draft.rev, doc: defaultStudioDoc('emenu') } });
    if (res.ok()) return;
  }
  throw new Error('草稿放不回默认');
}

/** 合成的菜单：西式午餐两页（「两菜 · 并排」）、中式午餐一页封面 */
function syntheticMenu(): EmenuMenu {
  const dish = (id: number, name: string, nameEn: string, description = '') => ({
    id,
    name,
    nameEn,
    tagline: '',
    description,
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
    businessDate: '2026-12-19',
    enabled: true,
    rules: {
      footerText: 'COPYRIGHT©2026 汤崎 ALL RIGHTS RESERVED',
      avoidOptions: [],
      serveOptions: [],
      idleMinutes: 0,
      langSwitch: true,
      optionsEn: {},
      motion: false,
      requirePin: false,
      textSize: 'design',
      coverUrl: null,
    },
    categories: [
      {
        id: 1,
        name: '西式午餐',
        nameEn: 'WESTERN LUNCH',
        open: true,
        pages: [
          { layout: 'duo_row', title: '', titleEn: '', dishes: [dish(1, '温泉蛋黑松露奶油意粉', 'Hot Spring Egg Spaghetti', '慢火熬煮。'), dish(2, '和牛牛肉汉堡', 'Wagyu Beef Burger', '黄椒酱。')] },
          { layout: 'duo_row', title: '', titleEn: '', dishes: [dish(4, '香煎三文鱼', 'Pan-seared Salmon'), dish(5, '凯撒沙拉', 'Caesar Salad')] },
        ],
      },
      {
        id: 2,
        name: '中式午餐',
        nameEn: 'CHINESE LUNCH',
        open: true,
        pages: [{ layout: 'cover', title: '', titleEn: '', dishes: [dish(3, '广式猪脚姜浸花胶', 'Cantonese Pork Trotter', '猪脚姜。')] }],
      },
    ],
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
  await page.route(
    (u) => /^\/api\/studio\/preview\/[^/]+\/menu$/.test(u.pathname),
    (route) => route.fulfill({ json: syntheticMenu() }),
  );
  return { ctx, page };
}

test.describe('2026-12-19 工作台：选中框不压字、段间距、版式里新增图文与文案、复制粘贴', () => {
  test.use({ actionTimeout: 10_000 });

  test('版式里六条走一遍（示例菜；会写草稿，不发布）', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '整套流程只跑一次');
    test.setTimeout(180_000);
    await login(page);
    await resetDraft(page);
    const canvas = page.getByTestId('studio-template-canvas');
    const layer = page.getByTestId('studio-template-layer');
    const frame = (key: string) => page.getByTestId(`studio-slot-${key}`);
    const partBox = async (id: string, last = false) => {
      const all = canvas.locator(`[data-studio-part="${id}"]`);
      return (await (last ? all.last() : all.first()).boundingBox())!;
    };
    const added = layer.locator('[data-node-type]');
    const active = () => page.evaluate(() => document.activeElement?.tagName ?? '');
    try {
      await page.goto('/studio/emenu');
      await expect(page.getByTestId('studio-canvas')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('studio-tab-templates').click();
      await page.getByTestId('studio-layout-duo_stagger').click();
      await page.getByTestId('studio-template-page').selectOption('-1');

      // ── 第 1 条：选中框画在字的外面 ──
      await page.getByTestId('studio-slot-item-a.text').click();
      const name = await partBox('a.text/name');
      const f1 = (await frame('a.text').boundingBox())!;
      // 框的线宽 2：线的里沿在菜名的上面、左面
      expect(f1.y + 2).toBeLessThanOrEqual(name.y);
      expect(f1.x + 2).toBeLessThanOrEqual(name.x);
      await page.mouse.click(name.x + name.width / 2, name.y + name.height / 2);
      const pf = (await page.getByTestId('studio-part-name').boundingBox())!;
      expect(pf.y + 2).toBeLessThanOrEqual(name.y);
      expect(pf.x + 2).toBeLessThanOrEqual(name.x + 0.5);
      // 菜名自己不再用 overflow: hidden 裁上缘
      const clamp = await canvas
        .locator('[data-studio-part="a.text/name"]')
        .first()
        .evaluate((el) => ({ overflow: getComputedStyle(el).overflow, clip: getComputedStyle(el).clipPath }));
      expect(clamp.overflow).toBe('visible');
      expect(clamp.clip).toContain('inset');

      // ── 第 2 条：段间距，蓝框跟着内容 ──
      await page.keyboard.press('Escape');
      await page.getByTestId('studio-slot-item-a.text').click();
      const price0 = await partBox('a.text/price');
      const frame0 = (await frame('a.text').boundingBox())!;
      const pgap = page.getByTestId('studio-slot-pgap');
      await pgap.fill('40');
      await pgap.press('Enter');
      await expect.poll(async () => (await partBox('a.text/price')).y).toBeGreaterThan(price0.y + 10);
      const price1 = await partBox('a.text/price');
      const frame1 = (await frame('a.text').boundingBox())!;
      expect(frame1.height).toBeGreaterThan(frame0.height + 10);
      expect(price1.y + price1.height).toBeLessThanOrEqual(frame1.y + frame1.height + 0.5);
      await page.getByTestId('studio-slot-pgap-reset').click();
      await expect.poll(async () => Math.abs((await partBox('a.text/price')).y - price0.y)).toBeLessThan(0.6);
      // 选中里面的一个元素（价格）时右边也有「段间距」
      await page.mouse.click(price0.x + price0.width / 2, price0.y + price0.height / 2);
      await expect(page.getByTestId('studio-part-panel')).toBeVisible();
      await expect(pgap).toBeVisible();
      // 单独把价格拖出去：蓝框跟着框住它
      await page.mouse.move(price0.x + price0.width / 2, price0.y + price0.height / 2);
      await page.mouse.down();
      await page.mouse.move(price0.x + price0.width / 2 + 10, price0.y + price0.height / 2 + 60, { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => (await partBox('a.text/price', true)).y).toBeGreaterThan(price0.y + 30);
      const moved = await partBox('a.text/price', true);
      const frame2 = (await frame('a.text').boundingBox())!;
      expect(moved.y + moved.height).toBeLessThanOrEqual(frame2.y + frame2.height + 0.5);
      await page.getByTestId('studio-edit-undo').click();

      // ── 第 3 条：竖排小标题的段间距 ──
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.getByTestId('studio-layout-list_image').click();
      await page.getByTestId('studio-slot-item-title').click();
      const gapOf = async () => Math.abs((await partBox('title/zh')).x - (await partBox('title/en')).x);
      const cols0 = await gapOf();
      await pgap.fill('24');
      await pgap.press('Enter');
      await expect.poll(gapOf).toBeGreaterThan(cols0 + 15);
      const ft = (await frame('title').boundingBox())!;
      const zh = await partBox('title/zh');
      const en = await partBox('title/en');
      expect(Math.min(zh.x, en.x)).toBeGreaterThanOrEqual(ft.x - 0.5);
      expect(Math.max(zh.x + zh.width, en.x + en.width)).toBeLessThanOrEqual(ft.x + ft.width + 0.5);
      await page.getByTestId('studio-slot-pgap-reset').click();

      // ── 第 4 条：新增文字 ──
      await page.keyboard.press('Escape');
      await page.getByTestId('studio-layout-duo_stagger').click();
      await expect(page.getByTestId('studio-tpl-add-image')).toBeVisible();
      await page.getByTestId('studio-tpl-add-text').click();
      await expect.poll(active).toBe('TEXTAREA');
      // 原生文本框在 macOS 用 ⌘A 全选，Ctrl+A 会把光标移到开头。
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('E2E 今日主厨推荐');
      await page.keyboard.press('Escape');
      await expect(added).toHaveCount(1);
      await expect(canvas.getByText('E2E 今日主厨推荐', { exact: true })).toBeVisible();
      const t0 = (await added.first().boundingBox())!;
      await page.keyboard.down('Alt'); // 按住 Alt 不吸附，挪多少是多少
      await page.mouse.move(t0.x + t0.width / 2, t0.y + t0.height / 2);
      await page.mouse.down();
      await page.mouse.move(t0.x + t0.width / 2 - 200, t0.y + t0.height / 2 + 160, { steps: 8 });
      await page.mouse.up();
      await page.keyboard.up('Alt');
      await expect.poll(async () => Math.abs((await added.first().boundingBox())!.x - (t0.x - 200))).toBeLessThan(6);
      expect(Math.abs((await added.first().boundingBox())!.y - (t0.y + 160))).toBeLessThan(6);
      // 右边是这段文字的属性：「放在哪」写着跟着这种版式
      await expect(page.getByTestId('studio-place-page')).toHaveAttribute('data-layout', 'duo_stagger');
      await expect(page.getByTestId('studio-tpl-node-size')).toContainText('这种版式的每一页');

      // ── 第 5 条：编辑文案 ──
      await page.keyboard.press('Escape');
      await page.getByTestId('studio-tpl-edit-copy').click();
      await expect.poll(active).toBe('TEXTAREA');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('E2E 每日现做');
      await page.keyboard.press('Escape');
      await expect(added).toHaveCount(2);
      const copy = layer.locator('[data-node-type][data-selected]');
      await expect(copy).toHaveCount(1);
      const c0 = (await copy.boundingBox())!;
      const dishBottom = Math.max(...(await Promise.all(['a.photo', 'a.text'].map(async (k) => (await frame(k).boundingBox())!))).map((b) => b.y + b.height));
      // 放在第 1 道菜的下面（框各往外画了几个像素）
      expect(c0.y).toBeGreaterThanOrEqual(dishBottom - 8);
      await page.mouse.move(c0.x + c0.width / 2, c0.y + c0.height / 2);
      await page.mouse.down();
      await page.mouse.move(c0.x + c0.width / 2 + 300, c0.y + c0.height / 2 - 40, { steps: 8 });
      await page.mouse.up();
      await expect.poll(async () => (await copy.boundingBox())!.x).toBeGreaterThan(c0.x + 250);
      // 选中着再点「编辑文案」：改的是它
      await page.getByTestId('studio-tpl-edit-copy').click();
      await expect.poll(active).toBe('TEXTAREA');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('E2E 改过的文案');
      await page.keyboard.press('Escape');
      await expect(added).toHaveCount(2);
      await expect(canvas.getByText('E2E 改过的文案', { exact: true })).toBeVisible();

      // ── 第 6 条：复制粘贴 ──
      const c1 = (await copy.boundingBox())!;
      await page.mouse.click(c1.x + c1.width / 2, c1.y + c1.height / 2);
      await page.keyboard.press('Control+c');
      await page.keyboard.press('Control+v');
      await expect(added).toHaveCount(3);
      await expect(copy).toHaveCount(1);
      const p0 = (await copy.boundingBox())!;
      expect(p0.x).toBeGreaterThan(c1.x + 5);
      expect(p0.y).toBeGreaterThan(c1.y + 5);
      await page.mouse.move(p0.x + p0.width / 2, p0.y + p0.height / 2);
      await page.mouse.down();
      await page.mouse.move(p0.x + p0.width / 2 - 120, p0.y + p0.height / 2 + 90, { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => (await copy.boundingBox())!.x).toBeLessThan(p0.x - 80);
      const p1 = (await copy.boundingBox())!;
      await page.keyboard.press('Shift+ArrowDown');
      await expect.poll(async () => (await copy.boundingBox())!.y).toBeGreaterThan(p1.y + 3);
      await page.keyboard.press('Delete');
      await expect(added).toHaveCount(2);

      // 原来的病根：在右边改过数再点画布上的块，焦点留在输入框里，快捷键全落空
      await page.keyboard.press('Escape');
      await page.getByTestId('studio-slot-item-a.photo').click();
      await page.getByTestId('studio-slot-x').click();
      await expect.poll(active).toBe('INPUT');
      const bp = (await frame('b.photo').boundingBox())!;
      await page.mouse.click(bp.x + bp.width / 2, bp.y + bp.height / 2);
      await expect.poll(active).not.toBe('INPUT');
      await page.getByTestId('studio-slot-item-a.text').click();
      await pgap.fill('30');
      await page.mouse.click(bp.x + bp.width / 2, bp.y + bp.height / 2);
      await page.getByTestId('studio-slot-item-a.text').click();
      await page.keyboard.press('Control+c');
      await expect(page.getByText('复制了 第 1 道的文字')).toBeVisible();
      await page.getByTestId('studio-slot-item-b.text').click();
      await page.keyboard.press('Control+v');
      await expect(page.getByText('贴上了 1 项')).toBeVisible();
      await expect.poll(async () => (await draftOf(page)).templates?.duo_stagger?.['b.text']?.pgap, { timeout: 15_000 }).toBe(30);
      // 贴回它自己：不再说「贴上了」
      await page.getByTestId('studio-slot-item-a.text').click();
      await page.keyboard.press('Control+v');
      await expect(page.getByText('已经是复制的那个样子')).toBeVisible();

      // 存进草稿的：两段新增的文字都钉在这种版式
      await expect.poll(async () => (await draftOf(page)).screens.menu!.nodes.filter((n) => n.type === 'text' && 'onLayout' in n && n.onLayout === 'duo_stagger').length, { timeout: 15_000 }).toBe(2);
    } finally {
      await resetDraft(page);
    }
  });

  test('平板：跟着版式的文案只在用这种版式的页上；段间距生效（预览码打开草稿，合成菜单，只读）', async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== '门店电脑', '另开小米平板大小的窗口，只跑一次');
    test.setTimeout(120_000);
    const { ctx, page } = await pad(browser, baseURL);
    try {
      const doc: StudioDoc = JSON.parse(JSON.stringify(defaultStudioDoc('emenu')));
      const extra = DocSchema.shape.screens.parse({
        s: {
          nodes: [
            { type: 'text', id: 't-e2e-layout', x: 60, y: 690, w: 300, h: 30, text: { zh: 'E2E 跟着两菜并排' }, onLayout: 'duo_row' },
            { type: 'text', id: 't-e2e-page', x: 500, y: 690, w: 300, h: 30, text: { zh: 'E2E 只在第一页' }, page: '1-0' },
          ],
        },
      }).s!.nodes;
      doc.screens.menu!.nodes.push(...extra);
      doc.templates = { duo_row: { 'a.text': { pgap: 30 } } };
      const res = await page.request.post('/api/studio/emenu/preview-code', { data: { doc } });
      expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
      const { code } = (await res.json()) as { code: string };
      await page.goto(`/emenu?studio=${code}`);
      await expect(page.getByTestId('emenu-studio-preview')).toBeVisible();
      await page.getByTestId('emenu-start').click();
      await expect(page.getByTestId('emenu-header')).toBeVisible();

      const p0 = page.locator('[data-page-images="1-0"]');
      const p1 = page.locator('[data-page-images="1-1"]');
      await expect(p0.getByText('E2E 跟着两菜并排', { exact: true })).toBeVisible();
      await expect(p0.getByText('E2E 只在第一页', { exact: true })).toBeVisible();
      await expect(p1.getByText('E2E 跟着两菜并排', { exact: true })).toHaveCount(1);
      await expect(p1.getByText('E2E 只在第一页', { exact: true })).toHaveCount(0);
      // 中式午餐那一页是「分类封面」：没有
      await expect(page.locator('[data-page-images="2-0"]')).toHaveCount(0);

      // 段间距：第 1 道的价格行上面比第 2 道的多出 30（设计稿像素，平板上按比例）
      const tops = await p0.locator('[data-studio-para="price"]').evaluateAll((els) => els.slice(0, 2).map((e) => Number.parseFloat(getComputedStyle(e).marginTop)));
      expect(tops).toHaveLength(2);
      expect(tops[0]! - tops[1]!).toBeGreaterThan(20);
    } finally {
      await ctx.close();
    }
  });
});

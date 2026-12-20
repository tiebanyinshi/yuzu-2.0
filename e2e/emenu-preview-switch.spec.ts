// 工作台预览的第二步（设计师 2026-12-17，docs/EMENU_STUDIO_1217.md 第 4 节）：在预览页里直接换条件，不回工作台。
// 点顶上那一条打开「预览条件」：换菜品、时间原地刷新（未下单的菜还在）；换一份菜单回到欢迎页、清空未下单；条件写回地址栏，刷新不丢。
// 预览码是真生成的；菜单、能选的菜单与餐段用合成的（只读，写请求掐掉）。只在「门店电脑」这一组跑，另开小米平板大小的窗口。
// 只要 seed-demo 的店主 linlan（密码 yuzu2026）。可重复执行。
import { expect, test, type Page } from '@playwright/test';
import type { EmenuMenu } from '../src/shared/emenu';
import { defaultStudioDoc, type StudioMenuList } from '../src/shared/studio';
import { enterPreview } from './emenu-tablet';
import { passPortal } from './portal';

const XIAOMI = { width: 1355, height: 903 };

/** 合成的「能选什么」：午市、晚市两份启用的，一份停用的；餐段照餐饮设置的默认 */
const LIST: StudioMenuList = {
  menus: [
    { id: 101, name: '午市菜单', active: true, periods: ['lunch'] },
    { id: 102, name: '晚市菜单', active: true, periods: ['dinner'] },
    { id: 103, name: '旧菜单', active: false, periods: ['lunch'] },
  ],
  tabletMenuId: 101,
  meals: [
    { key: 'breakfast', name: '早餐', start: 360, end: 630 },
    { key: 'lunch', name: '午餐', start: 660, end: 870 },
    { key: 'dinner', name: '晚餐', start: 1020, end: 1260 },
    { key: 'supper', name: '夜宵', start: 1320, end: 120 },
  ],
};

/** 合成的菜单：一页两道菜；live（照这个时间）时第二道 17:00 才开卖 */
function syntheticMenu(menuId: number, live: boolean): EmenuMenu {
  const name = LIST.menus.find((m) => m.id === menuId)!.name;
  const dish = (id: number, closed: boolean) => ({
    id,
    name: `${name}${id}号菜`,
    nameEn: `Dish ${id}`,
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
    specs: [{ itemId: 9000 + id, label: '', labelEn: '', price: 4200, remaining: null, ...(closed ? { state: 'closed' as const, opensAt: 1020 } : { state: 'ok' as const }) }],
  });
  return {
    serverTime: new Date().toISOString(),
    businessDate: '2026-12-17',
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
    categories: [{ id: 1, name: '热菜', nameEn: 'HOT', open: true, pages: [{ layout: 'duo_row', title: '', titleEn: '', dishes: [dish(1, false), dish(2, live)] }] }],
    tables: [],
    menuId,
  };
}

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

const param = (page: Page, key: string) => new URL(page.url()).searchParams.get(key);

test('预览页里直接换条件：菜品、时间原地刷新，换菜单回欢迎页，条件写回地址栏（预览码，合成菜单，只读）', async ({ browser, baseURL }, info) => {
  test.skip(info.project.name !== '门店电脑', '另开小米平板大小的窗口，只跑一次');
  test.setTimeout(90_000);
  const ctx = await browser.newContext({ baseURL, viewport: XIAOMI, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const page = await ctx.newPage();
  try {
    await login(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // 平板的实时接口用不到；万一取了也给合成的，写请求一律掐掉
    await page.route('**/api/emenu/**', (route, request) => (request.method() === 'GET' ? route.fulfill({ json: syntheticMenu(101, false) }) : route.abort()));
    const asked: URL[] = [];
    await page.route(
      (u) => /^\/api\/studio\/preview\/[^/]+\/menus$/.test(u.pathname),
      (route) => route.fulfill({ json: LIST }),
    );
    await page.route(
      (u) => /^\/api\/studio\/preview\/[^/]+\/menu$/.test(u.pathname),
      (route, request) => {
        const url = new URL(request.url());
        asked.push(url);
        const at = url.searchParams.get('at');
        const minute = at ? Number(at.slice(0, 2)) * 60 + Number(at.slice(3)) : 12 * 60;
        // 按时间自动：15:00 以前午市，以后晚市（够这条用例用）
        const menuId = Number(url.searchParams.get('menu')) || (minute < 900 ? 101 : 102);
        return route.fulfill({ json: syntheticMenu(menuId, url.searchParams.get('dishes') === 'live') });
      },
    );
    const res = await page.request.post('/api/studio/emenu/preview-code', { data: { doc: defaultStudioDoc('emenu') } });
    expect(res.ok(), await res.text()).toBe(true);
    const { code } = (await res.json()) as { code: string };

    // 工作台弹窗里选好的：午市菜单、12:00、照这个时间
    await page.goto(`/emenu?studio=${code}&menu=101&at=12:00&dishes=live`);
    const band = page.getByTestId('emenu-studio-preview');
    await expect(band).toContainText('午市菜单 · 门店 12:00 · 照这个时间灰显');
    await enterPreview(page);
    await expect(page.getByTestId('emenu-add-2')).toBeDisabled();
    await page.getByTestId('emenu-add-1').click();
    await expect(page.getByTestId('emenu-order-count')).toHaveText('1');

    // ① 换成全部能点：原地刷新（还在菜单里、未下单的那道还在），17:00 才开卖的那道能点了；地址栏跟着变
    await band.click();
    const panel = page.getByTestId('emenu-preview-panel');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('emenu-preview-menu-101')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('emenu-preview-time-custom')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('emenu-preview-clock')).toHaveValue('12:00');
    await expect(page.getByTestId('emenu-preview-hint')).toContainText('按 12:00 算');
    await page.getByTestId('emenu-preview-dishes-all').click();
    await expect(panel).toBeHidden();
    await expect(band).toContainText('午市菜单 · 门店 12:00 · 全部能点');
    await expect(page.getByTestId('emenu-add-2')).toBeEnabled();
    await expect(page.getByTestId('emenu-header')).toBeVisible();
    await expect(page.getByTestId('emenu-order-count')).toHaveText('1');
    await expect.poll(() => param(page, 'dishes')).toBeNull();
    expect([param(page, 'menu'), param(page, 'at')]).toEqual(['101', '12:00']);

    // ② 换一份菜单（晚市）：回到欢迎页、未下单的清掉，画的是晚市那一份
    await band.click();
    await page.getByTestId('emenu-preview-menu-102').click();
    await expect(page.getByTestId('emenu-start')).toBeVisible();
    await expect(band).toContainText('晚市菜单 · 门店 12:00 · 全部能点');
    expect(param(page, 'menu')).toBe('102');
    await enterPreview(page);
    await expect(page.getByText('晚市菜单1号菜')).toBeVisible();
    await expect(page.getByTestId('emenu-order-count')).toBeHidden();

    // ③ 刷新不丢
    await page.reload();
    await expect(band).toContainText('晚市菜单 · 门店 12:00 · 全部能点');

    // ④ 按时间自动：写着这个时间用哪份；选了以后不再带菜单，画的换回午市那一份（又回欢迎页）
    await band.click();
    await expect(page.getByTestId('emenu-preview-menu-auto')).toContainText('按时间自动（用「午市菜单」）');
    await expect(page.getByTestId('emenu-preview-menu-103')).toContainText('旧菜单（停用）');
    await page.getByTestId('emenu-preview-menu-auto').click();
    await expect(band).toContainText('午市菜单 · 门店 12:00');
    await expect.poll(() => param(page, 'menu')).toBeNull();
    const last = asked.at(-1)!;
    expect([last.searchParams.get('menu'), last.searchParams.get('at'), last.searchParams.get('dishes')]).toEqual([null, '12:00', 'all']);

    // ⑤ 晚餐开始的时刻：按时间自动换成晚市；语言切 EN，这一条也是英文
    await band.click();
    await page.getByTestId('emenu-preview-time-dinner').click();
    await expect(band).toContainText('晚市菜单 · 门店 17:00');
    expect(param(page, 'at')).toBe('17:00');
    await band.click();
    await page.getByTestId('emenu-preview-lang-en').click();
    await expect(band).toContainText('Studio preview');
    await expect(band).toContainText('store time 17:00');
    expect(param(page, 'lang')).toBe('en');
  } finally {
    await ctx.close();
  }
});

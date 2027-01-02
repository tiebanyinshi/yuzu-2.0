// 平板免密选区点单的选桌页（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2 节，MX2–MX5、MX11、MX12、MX17）：
//   打开 /emenu 就是选区域，不输密码、不锁屏 → 选桌（按首字母分区、直接搜）→ 空桌填手牌和人数，马上进菜单，没有欢迎页；
//   用餐中的桌：继续点餐、员工密码直进、改人数、换手牌、清台（后四样每次都当场输点单密码，清台另要按住约 1.5 秒，MU42）；
//   到「下单」才写库；返回、下完单都自动回到同一个区域的选桌页，没下单的菜按「桌 + 手牌」留在这台平板上。
// 离开平板点餐总要密码的用例在 e2e/exit.spec.ts；接真门店系统的整条流程在 e2e/emenu-buffet-drinks.spec.ts；
// 判断本身（先看哪一屏、点一张桌做什么、拒绝写在哪一格）逐条在 tests/emenu-desk-model.test.ts。
// 只在「门店电脑」这一组跑，另开 11 寸 iPad 大小的窗口（横屏 1194 × 834，尺寸那一条另跑竖屏 834 × 1194、小米平板 1355 × 903）；
// 区域、桌、核对手牌、下单都是拦在浏览器里的合成数据（不进库）。只要 seed-demo 的店主 linlan（密码 yuzu2026）。可重复执行。
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { EmenuDishView, EmenuLayout, EmenuMenu, EmenuOrderBody } from '../src/shared/emenu';
import type { TabletResume, TabletSeatCheck, TabletTable, TabletZone, TabletZones } from '../src/shared/emenu-menus';
import { DESK_PIN, expectDesk, fillSeat } from './emenu-tablet';
import { loginThroughPortal } from './portal';

const LANDSCAPE = { width: 1194, height: 834 };
const PORTRAIT = { width: 834, height: 1194 };
/** 小米平板 6S Pro 12.4（docs/DEVICES.md） */
const XIAOMI = { width: 1355, height: 903 };
const WRONG_PIN = '111111';
/** 一张完整的手牌号（列表、别人的桌上只许露末两位「··61」） */
const FULL_TAG = /[A-Z]\d{4}/;

function syntheticMenu(buffet: boolean): EmenuMenu {
  const dish = (id: number, name: string, nameEn: string) => ({
    id,
    name,
    nameEn,
    tagline: '',
    description: '',
    attrs: ['产地：中国广东'],
    unit: '份',
    taglineEn: '',
    descriptionEn: '',
    attrsEn: ['Origin: Guangdong'],
    unitEn: '',
    imageUrl: null,
    detailUrl: null,
    specs: [{ itemId: 9000 + id, label: '', labelEn: '', price: 4200, state: 'ok' as const, remaining: null }],
  });
  const short = dish(1, '牛肉面', 'Beef Noodles');
  const long = dish(2, '清蒸鱼', 'Steamed Fish');
  // 不在 SKU 表出餐时间的（第 E4 批，MU30）：灰显、写「11:00 开卖」，加号点不了
  const later = { ...dish(3, '白粥', 'Congee'), specs: [{ ...dish(3, '白粥', 'Congee').specs[0]!, state: 'closed' as const, opensAt: 660 }] };

  // 自助桌的菜单上要另收费的酒水（MX6）
  const beer = { ...dish(4, '青岛啤酒', 'Tsingtao'), specs: [{ ...dish(4, '', '').specs[0]!, price: 1800, extraCharge: true as const }] };

  const page = (layout: EmenuLayout, dishes: (EmenuDishView | null)[]) => ({ layout, title: '精品推荐', titleEn: 'BEST SELLERS', dishes });
  return {
    serverTime: new Date().toISOString(),
    businessDate: '2026-12-15',
    enabled: true,
    rules: {
      footerText: '',
      avoidOptions: [],
      serveOptions: ['即起'],
      idleMinutes: 0,
      langSwitch: true,
      optionsEn: {},
      motion: false,
      requirePin: true,
      textSize: 'design',
      coverUrl: null,
      buffetAreas: ['自助区'],
    },
    categories: [
      {
        id: 1,
        name: '主菜',
        nameEn: 'MAINS',
        open: true,
        // 一键导入的排法：两行的后面空一格（第三格放一道不在出餐时间的）
        pages: [page('trio_row', [short, buffet ? beer : long, later])],
      },
    ],
    tables: [],
    meal: 'lunch',
  } as unknown as EmenuMenu;
}

// ───────────────────────── 合成的门店系统 ─────────────────────────

/** 一次答复：给回数据；明确拒绝；drop 没有回话（断网、超时） */
type Reply = { json: unknown } | { status: number; code: string; message: string; details?: Record<string, unknown> } | 'drop';
const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): Reply => ({ status, code, message, details });
const PIN_INVALID = refuse(403, 'PIN_INVALID', '点单密码不正确');

const HALL: TabletZone = { id: 1, name: '大厅', buffet: false, tables: 6, menus: [{ id: 7, name: '大厅午餐', nameEn: '' }] };
const BUFFET: TabletZone = {
  id: 2,
  name: '自助区',
  buffet: true,
  tables: 2,
  menus: [
    { id: 8, name: '自助午餐', nameEn: '' },
    { id: 9, name: '亲子午餐', nameEn: '' },
  ],
};
const LUNCH: TabletZones['meal'] = { key: 'lunch', name: '午餐', until: 870 };

const table = (id: number, name: string, patch: Partial<TabletTable> = {}): TabletTable => ({
  id,
  name,
  area: '大厅',
  group: /^[A-Z]/.test(name) ? name[0]! : '其他',
  state: 'free',
  buffet: false,
  guests: null,
  tags: [],
  since: null,
  orders: 0,
  ...patch,
});
const since = () => new Date(Date.now() - 45 * 60_000).toISOString();
const hallTables = (): TabletTable[] => [
  table(1, 'A1'),
  table(2, 'A2', { state: 'dining', guests: 3, tags: ['··61'], since: since(), orders: 1, tablet: true, sessionId: 22 }),
  table(3, 'B1', { state: 'cashier', guests: 2 }),
  table(4, '8号'),
  table(5, 'A3', { state: 'dirty', guests: 2, tags: ['··62'], tablet: true, sessionId: 55 }),
  // 平板开的台、还没下过单：能换手牌
  table(6, 'A4', { state: 'dining', guests: 2, tags: ['··63'], since: since(), tablet: true, sessionId: 66 }),
];
const buffetTables = (): TabletTable[] => [
  table(8, 'Z1', { area: '自助区', buffet: true }),
  table(9, 'Z2', { area: '自助区', buffet: true, state: 'dining', guests: 4, since: since(), orders: 2, sessionId: 99 }),
];

/** 在店的手牌。别的都是「不在店」 */
const IN_STORE: Record<string, number> = { A8060: 1, B8061: 2, A8061: 21, A8063: 31 };

interface Desk {
  zones: TabletZones;
  tables: Record<number, TabletTable[]>;
  /** 收到的请求：查询（GET）、写库的（别的都算，发了什么在 body 里） */
  reads: string[];
  writes: { path: string; body: Record<string, unknown> }[];
  /** 核对手牌与桌时给过的那一份：下单要原样带回它的时刻与桌台版本 */
  seats: TabletSeatCheck[];
  /** 下一次（或每一次）怎么答；不设的照合成数据答 */
  verify?: (tag: string, tableId: number) => Reply | undefined;
  /** 改人数、换手牌、清台、直进：密码对了以后怎么答 */
  act: Partial<Record<'edit' | 'clear' | 'resume', (body: Record<string, unknown>, tableId: number) => Reply>>;
  /** 桌单先扣住不回 */
  hold?: Promise<void>;
}
const newDesk = (patch: Partial<Desk> = {}): Desk => ({
  zones: { meal: LUNCH, zones: [HALL] },
  tables: { 1: hallTables(), 2: buffetTables() },
  reads: [],
  writes: [],
  seats: [],
  act: {},
  ...patch,
});

/** 照合成数据核对：数字对得上就认（8060 → A8060） */
function defaultSeat(desk: Desk, tag: string, tableId: number): Reply {
  const hits = Object.keys(IN_STORE).filter((code) => code === tag.toUpperCase() || code.slice(1) === tag);
  const t = Object.values(desk.tables)
    .flat()
    .find((x) => x.id === tableId);
  if (!t) return refuse(404, 'NOT_FOUND', '这张桌不存在，请刷新选桌页');
  if (hits.length !== 1) return refuse(404, 'TAG_NOT_IN_STORE', `手牌 ${tag} 现在没有在店客人，请核对牌号`);
  const seat: TabletSeatCheck = {
    visitId: IN_STORE[hits[0]!]!,
    tagCode: hits[0]!,
    tableId,
    tableName: t.name,
    buffet: t.buffet,
    open: t.sessionId !== undefined,
    guests: t.sessionId === undefined ? null : t.guests,
    checkedAt: new Date(1_700_000_000_000 + desk.seats.length).toISOString(),
    tableRevision: (desk.seats.length + 1).toString(16).padStart(64, '0'),
  };
  desk.seats.push(seat);
  return { json: seat };
}

function answer(desk: Desk, method: string, url: URL, body: Record<string, unknown>): Reply {
  const path = url.pathname;
  if (method === 'GET') {
    desk.reads.push(path + url.search);
    if (path === '/api/emenu/zones') return { json: desk.zones };
    if (path === '/api/emenu/tables') {
      const zone = desk.zones.zones.find((z) => z.id === Number(url.searchParams.get('zone')))!;
      return { json: { zone: { id: zone.id, name: zone.name, buffet: zone.buffet }, tables: desk.tables[zone.id] ?? [] } };
    }
    if (path === '/api/emenu/guest/verify') {
      const tag = url.searchParams.get('tag')!;
      const tableId = Number(url.searchParams.get('tableId'));
      return desk.verify?.(tag, tableId) ?? defaultSeat(desk, tag, tableId);
    }
    if (path === '/api/emenu/guest') {
      const tag = url.searchParams.get('tag')!;
      const visitId = IN_STORE[tag];
      if (tag === '8060') return refuse(409, 'TAG_AMBIGUOUS', '有 2 张在店的手牌数字是 8060，请点选是哪一张', { candidates: ['A8060', 'B8060'] });
      return visitId
        ? { json: { visitId, tagCode: tag, checkedInAt: new Date().toISOString(), ordered: [], orderedTotal: 0 } }
        : refuse(404, 'TAG_NOT_IN_STORE', `手牌 ${tag} 现在没有在店客人，请核对牌号`);
    }
    if (path === '/api/emenu/menu') return { json: syntheticMenu((url.searchParams.get('table') ?? '').startsWith('Z')) };
    if (path.startsWith('/api/emenu/orders/by-key/')) return { json: { found: false, abandoned: false } };
    return refuse(404, 'NOT_FOUND', '没有');
  }
  desk.writes.push({ path, body });
  if (body.pin !== DESK_PIN) return PIN_INVALID;
  if (path === '/api/emenu/orders') {
    const order = body as unknown as EmenuOrderBody;
    const quantity = order.lines.reduce((n, l) => n + l.quantity, 0);
    const paid = order.expectedPaid;
    const guest = { visitId: order.visitId, tagCode: order.tagCode, checkedInAt: new Date().toISOString(), ordered: [], orderedTotal: 0 };
    const split = paid === undefined ? {} : { split: { freeQuantity: quantity - (paid ? 1 : 0), paidQuantity: paid ? 1 : 0, paidTotal: paid, drinksOrderNo: paid ? 'D0002' : null } };
    return { json: { orderNo: 'D0001', tableName: order.tableName, guests: order.guests, total: order.expectedTotal, quantity, waiterName: '服务员', replayed: false, guest, ...split } };
  }
  const act = /^\/api\/emenu\/tables\/(\d+)\/(edit|clear|resume)$/.exec(path);
  const reply = act && desk.act[act[2] as 'edit' | 'clear' | 'resume'];
  return reply ? reply(body, Number(act[1])) : refuse(404, 'NOT_FOUND', '没有');
}

/** 店主登录一次，后面的用例接着用这份登录（每条另开一个干净的窗口：平板上存的东西互不相干） */
let login: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;

/** 打开平板：合成的门店系统接好，停在选区域（只有一个区域的直接在选桌） */
async function withTablet(browser: Browser, baseURL: string | undefined, desk: Desk, run: (page: Page) => Promise<void>, { viewport = LANDSCAPE, clock = false } = {}) {
  if (!login) {
    const first = await browser.newContext({ baseURL });
    await loginThroughPortal(await first.newPage(), 'linlan');
    login = await first.storageState();
    login.origins = [];
    await first.close();
  }
  const ctx = await browser.newContext({ baseURL, viewport, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', storageState: login });
  try {
    const page = await ctx.newPage();
    // 点不到的早点说是哪一步，不等到整条超时
    page.setDefaultTimeout(15_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // 要拨钟的：一分钟没人动、到了下一餐、十秒刷新
    if (clock) await page.clock.install();
    await page.route('**/api/emenu/**', async (route, request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/emenu/tables' && desk.hold) await desk.hold;
      const reply = answer(desk, request.method(), url, (request.postDataJSON() ?? {}) as Record<string, unknown>);
      if (reply === 'drop') return route.abort('connectionreset');
      if ('json' in reply) return route.fulfill({ json: reply.json });
      return route.fulfill({ status: reply.status, json: { error: { code: reply.code, message: reply.message, ...(reply.details ? { details: reply.details } : {}) } } });
    });
    await page.goto('/emenu');
    await expectDesk(page);
    await run(page);
  } finally {
    await ctx.close();
  }
}

// ───────────────────────── 共用的步骤 ─────────────────────────

const card = (page: Page, name: string) => page.getByTestId(`emenu-desk-table-${name}`);
const seat = (page: Page) => page.getByTestId('emenu-desk-seat');
const stored = (page: Page, kind: 'clear' | 'edit') =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null') as { key: string; body: Record<string, unknown> } | null, `yuzu.emenu.${kind}.v1`);
/** 屏幕上写着的字（带输入框里填的） */
const screenText = (page: Page) => page.evaluate(() => [document.body.innerText, ...Array.from(document.querySelectorAll('input'), (i) => i.value)].join('\n'));
const sent = (desk: Desk, path: string) => desk.writes.filter((w) => w.path === path).map((w) => w.body);

/** 左下角「返回」：不弹窗、不要密码，直接回选桌页 */
async function goBack(page: Page) {
  const back = page.getByTestId('emenu-leave-key');
  await expect(back).toHaveAttribute('data-kind', 'back');
  await expect(back).toContainText('返回');
  await back.click();
  await expectDesk(page, 'tables');
  await expect(page.getByTestId('emenu-leave')).toHaveCount(0);
  await expect(page.getByTestId('emenu-desk-pin')).toHaveCount(0);
}

/** 菜单页里：订单 → 下单 → 确认框输点单密码 → 下单 */
async function placeOrder(page: Page) {
  await page.getByTestId('emenu-order-open').click();
  await page.getByTestId('emenu-submit').click();
  await expect(page.getByTestId('emenu-confirm')).toBeVisible();
  await page.keyboard.type(DESK_PIN);
  await expect(page.getByTestId('emenu-field-pin')).toHaveAttribute('data-value', '******');
  await page.getByTestId('emenu-confirm-go').click();
}

/** 按住「清台」走满：进度条跟着走，done 看到结果了再松手 */
async function holdClear(page: Page, done: () => Promise<void>) {
  const ok = page.getByTestId('emenu-desk-clear-ok');
  await expect(ok).toBeEnabled();
  await ok.hover();
  await page.mouse.down();
  await expect(ok).toHaveAttribute('data-holding', '');
  // 键上的进度条跟着走（每帧改宽度的那条带着过渡时一直停在 0）
  const width = (btn: Locator) =>
    btn.evaluate((el) =>
      Math.max(
        0,
        ...Array.from(el.querySelectorAll('span'))
          .filter((sp) => sp.style.width.endsWith('%'))
          .map((sp) => sp.getBoundingClientRect().width),
      ),
    );
  await expect.poll(() => width(ok)).toBeGreaterThan(10);
  await done();
  await page.mouse.up();
}

test.beforeEach(({ browserName: _ }, info) => {
  test.skip(info.project.name !== '门店电脑', '平板窗口只在门店电脑这一组另开一次');
});

// ───────────────────────── 选区域、选菜单 ─────────────────────────

test('选区域：打开不输密码；没菜单、没桌的灰着写原因；上次选的排最前并标出来', async ({ browser, baseURL }) => {
  const desk = newDesk({ zones: { meal: LUNCH, zones: [HALL, { ...HALL, id: 3, name: '露台', menus: [] }, { ...HALL, id: 4, name: '后院', tables: 0 }, BUFFET] } });
  await withTablet(browser, baseURL, desk, async (page) => {
    await expectDesk(page, 'zones');
    // 不锁屏、不要密码、没有欢迎页；角上只有一个退出键
    for (const id of ['emenu-desk-pin', 'emenu-start', 'emenu-leave-key']) await expect(page.getByTestId(id)).toHaveCount(0);
    await expect(page.getByTestId('emenu-desk-exit')).toBeVisible();
    const order = () => page.locator('[data-testid^="emenu-desk-zone-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.split('-').at(-1)));
    expect(await order()).toEqual(['1', '3', '4', '2']);
    await expect(page.getByText('上次选的')).toHaveCount(0);
    await expect(page.getByTestId('emenu-desk-zone-1')).toContainText('按菜单价记到手牌');
    await expect(page.getByTestId('emenu-desk-zone-2')).toContainText('自助菜品 ¥0，酒水另收费');
    await expect(page.getByTestId('emenu-desk-zone-3')).toBeDisabled();
    await expect(page.getByTestId('emenu-desk-zone-3')).toContainText('午餐没有能用的菜单');
    await expect(page.getByTestId('emenu-desk-zone-4')).toBeDisabled();
    await expect(page.getByTestId('emenu-desk-zone-4')).toContainText('还没有能点的桌');
    // 选大厅：这一餐只有一份菜单，不问，直接到它的桌；顶上写着在哪、用哪份
    await page.getByTestId('emenu-desk-zone-1').click();
    await expectDesk(page, 'tables');
    await expect(page.getByTestId('emenu-desk-zone-name')).toHaveText('大厅');
    await expect(page.getByTestId('emenu-desk-menu-name')).toHaveText('大厅午餐 · 午餐');
    await expect(page.getByTestId('emenu-desk-change-menu')).toHaveCount(0);
    // 换区域选自助区，关了平板再打开：从选区域开始，自助区在最前
    await page.getByTestId('emenu-desk-change-zone').click();
    await expectDesk(page, 'zones');
    expect(await order()).toEqual(['1', '3', '4', '2']);
    await expect(page.getByTestId('emenu-desk-zone-1')).toContainText('上次选的');
    await page.getByTestId('emenu-desk-zone-2').click();
    await expectDesk(page, 'menus');
    await page.reload();
    await expectDesk(page, 'zones');
    await expect(page.getByTestId('emenu-desk-zone-2')).toContainText('上次选的');
    await expect(page.getByText('上次选的')).toHaveCount(1);
    expect(await order()).toEqual(['2', '1', '3', '4']);
    expect(desk.writes).toEqual([]);
  });
});

test('只有一个区域、它又能点：跳过选区域，直接到它的桌', async ({ browser, baseURL }) => {
  await withTablet(browser, baseURL, newDesk(), async (page) => {
    await expectDesk(page, 'tables');
    await expect(page.getByTestId('emenu-desk-zone-name')).toHaveText('大厅');
    await expect(page.getByTestId('emenu-desk-change-zone')).toHaveCount(0);
    await expect(card(page, 'A1')).toBeEnabled();
  });
});

test('两份菜单：进区域先选；「换菜单」标出正在用的；到了下一餐重新选，只有一份的自己换', async ({ browser, baseURL }) => {
  const desk = newDesk({ zones: { meal: LUNCH, zones: [HALL, BUFFET] } });
  await withTablet(
    browser,
    baseURL,
    desk,
    async (page) => {
      const name = page.getByTestId('emenu-desk-menu-name');
      await page.getByTestId('emenu-desk-zone-2').click();
      await expectDesk(page, 'menus');
      await expect(page.getByTestId('emenu-desk-menus')).toContainText('请选午餐的菜单');
      await expect(page.getByText('正在用')).toHaveCount(0);
      await page.getByTestId('emenu-desk-menu-9').click();
      await expectDesk(page, 'tables');
      await expect(name).toHaveText('亲子午餐 · 午餐');
      await page.getByTestId('emenu-desk-change-menu').click();
      await expectDesk(page, 'menus');
      await expect(page.getByTestId('emenu-desk-menu-9')).toContainText('正在用');
      await page.getByTestId('emenu-desk-menu-8').click();
      await expect(name).toHaveText('自助午餐 · 午餐');
      // 记住这一餐选的：重新打开、选这个区域，不再问
      await page.reload();
      await page.getByTestId('emenu-desk-zone-2').click();
      await expectDesk(page, 'tables');
      await expect(name).toHaveText('自助午餐 · 午餐');
      // 到了晚餐（一分钟取一次）：同一份菜单也管晚餐，照样重新选
      const dinner = { key: 'dinner' as const, name: '晚餐', until: 1260 };
      desk.zones = { meal: dinner, zones: [HALL, { ...BUFFET, menus: [BUFFET.menus[0]!, { id: 10, name: '自助晚餐', nameEn: '' }] }] };
      await page.clock.fastForward(61_000);
      await expectDesk(page, 'menus');
      await expect(page.getByTestId('emenu-desk-meal-ended')).toContainText('午餐已结束，请选晚餐的菜单');
      await expect(page.getByText('正在用')).toHaveCount(0);
      await page.getByTestId('emenu-desk-menu-10').click();
      await expect(name).toHaveText('自助晚餐 · 晚餐');
      // 下一餐只有一份：不问，自己换上
      desk.zones = { meal: { key: 'supper', name: '夜宵', until: 120 }, zones: [HALL, { ...BUFFET, menus: [{ id: 11, name: '自助夜宵', nameEn: '' }] }] };
      await page.clock.fastForward(61_000);
      await expect(name).toHaveText('自助夜宵 · 夜宵');
      await expectDesk(page, 'tables');
    },
    { clock: true },
  );
});

// ───────────────────────── 选桌 ─────────────────────────

test('选桌：按首字母分区并记住上次点的；直接搜桌号不分区；10 秒跟上别处的变化', async ({ browser, baseURL }) => {
  const desk = newDesk();
  await withTablet(
    browser,
    baseURL,
    desk,
    async (page) => {
      const group = (g: string) => page.getByTestId(`emenu-desk-group-${g}`);
      for (const g of ['all', 'A', 'B', '其他']) await expect(group(g)).toBeVisible();
      await expect(group('all')).toHaveAttribute('aria-selected', 'true');
      await group('B').click();
      await expect(card(page, 'A1')).toHaveCount(0);
      await expect(card(page, 'B1')).toBeVisible();
      await page.reload();
      await expect(group('B')).toHaveAttribute('aria-selected', 'true');
      await expect(card(page, 'A1')).toHaveCount(0);
      // 搜：不管停在哪个分区，大小写都行
      await page.getByTestId('emenu-desk-search').fill('a1');
      await expect(card(page, 'A1')).toBeVisible();
      await expect(card(page, 'B1')).toHaveCount(0);
      await expect(group('B')).toHaveAttribute('aria-selected', 'false');
      await page.getByTestId('emenu-desk-search').fill('Q9');
      await expect(page.getByTestId('emenu-desk')).toContainText('大厅没有这个桌号');
      await group('其他').click();
      await expect(page.getByTestId('emenu-desk-search')).toHaveValue('');
      await expect(card(page, '8号')).toBeVisible();
      await expect(card(page, 'A1')).toHaveCount(0);
      await group('all').click();
      // 别的平板下了单：十秒以后这里跟着变
      await expect(card(page, 'A1')).toHaveAttribute('data-state', 'free');
      desk.tables[1]![0] = table(1, 'A1', { state: 'dining', guests: 2, tags: ['··60'], since: since(), orders: 1, tablet: true, sessionId: 11 });
      await page.clock.fastForward(10_500);
      await expect(card(page, 'A1')).toHaveAttribute('data-state', 'dining');
    },
    { clock: true },
  );
});

test('四种桌：空闲、用餐中、收银开的台（点不了）、待清台；顶上「清台」只认能清的；手牌只露末两位', async ({ browser, baseURL }) => {
  const desk = newDesk();
  // 认不出是哪次开台的待清台：到收银桌台页清
  desk.tables[1]!.push(table(7, 'A6', { state: 'dirty' }));
  await withTablet(browser, baseURL, desk, async (page) => {
    await expect(card(page, 'A1')).toHaveAttribute('data-state', 'free');
    await expect(card(page, 'A1')).toContainText('空闲');
    await expect(card(page, 'A2')).toHaveAttribute('data-state', 'dining');
    await expect(card(page, 'A2')).toContainText('··61 · 3 位 · 45 分钟 · 1 单');
    await expect(card(page, 'B1')).toHaveAttribute('data-state', 'cashier');
    await expect(card(page, 'B1')).toBeDisabled();
    await expect(card(page, 'B1')).toContainText('收银开的台');
    await expect(card(page, 'B1')).toContainText('请在点单页点');
    await expect(card(page, 'A6')).toBeDisabled();
    await expect(card(page, 'A6')).toContainText('在收银桌台页清台');
    await expect(card(page, 'A3')).toHaveAttribute('data-state', 'dirty');
    await expect(card(page, 'A3')).toContainText('客人已离店，点一下清台');
    // 待清台的直接问清台
    await card(page, 'A3').click();
    await expect(page.getByRole('dialog', { name: '桌 A3：清台' })).toContainText('客人已经结账离店');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 顶上的「清台」：空桌、收银开的、认不出开台的点不了；再点一下退出
    const mode = page.getByTestId('emenu-desk-clear-mode');
    await mode.click();
    await expect(mode).toHaveAttribute('aria-pressed', 'true');
    for (const name of ['A1', 'B1', '8号', 'A6']) await expect(card(page, name)).toBeDisabled();
    await card(page, 'A2').click();
    await expect(page.getByRole('dialog', { name: '桌 A2：清台' })).toContainText('客人还在店');
    await page.keyboard.press('Escape');
    await mode.click();
    await expect(mode).toHaveAttribute('aria-pressed', 'false');
    await expect(card(page, 'A1')).toBeEnabled();
    // 手牌只露末两位（#615 安全审查 P1）
    expect(await screenText(page)).not.toMatch(FULL_TAG);
    expect(desk.writes).toEqual([]);
  });
});

// ───────────────────────── 手牌和人数 ─────────────────────────

test('空桌填手牌和人数：快捷键或自己按；没填齐不核对；对上了马上进菜单，没有欢迎页，什么都没写库', async ({ browser, baseURL }) => {
  const desk = newDesk();
  await withTablet(browser, baseURL, desk, async (page) => {
    const tag = page.getByTestId('emenu-desk-seat-tag');
    const guests = page.getByTestId('emenu-desk-seat-guests');
    const error = page.getByTestId('emenu-desk-seat-error');
    const verified = () => desk.reads.filter((r) => r.startsWith('/api/emenu/guest/verify'));
    // 关掉：什么都不发
    await card(page, 'A1').click();
    await expect(page.getByRole('dialog', { name: '桌 A1：手牌和人数' })).toContainText('按菜单价记到这张手牌');
    await page.keyboard.press('Escape');
    await expect(seat(page)).toHaveCount(0);
    // 没填手牌、没填人数：写在那一格，不核对
    await card(page, 'A1').click();
    await page.getByTestId('emenu-desk-seat-ok').click();
    await expect(error).toContainText('请填客人的手牌号');
    // 弹窗里的数字键盘按手牌（读卡器、外接键盘的回车：人数还没填就去填人数，不先报错）
    for (const d of '8060') await page.getByTestId(`emenu-desk-key-${d}`).click();
    await expect(tag).toHaveValue('8060');
    await tag.press('Enter');
    await expect(error).toHaveCount(0);
    await expect(guests).toBeFocused();
    await page.getByTestId('emenu-desk-seat-ok').click();
    await expect(error).toContainText('请选人数');
    expect(verified()).toEqual([]);
    // 快捷键 2；接着在键盘上按 1、2 是 12 位，不是 212
    await page.getByTestId('emenu-desk-seat-guests-2').click();
    await expect(guests).toHaveValue('2');
    await expect(page.getByTestId('emenu-desk-seat-guests-2')).toHaveAttribute('aria-pressed', 'true');
    for (const d of '12') await page.getByTestId(`emenu-desk-key-${d}`).click();
    await expect(guests).toHaveValue('12');
    await page.getByTestId('emenu-desk-seat-ok').click();
    // 直接是菜单：不经过欢迎页
    await expect(page.getByTestId('emenu-header')).toBeVisible();
    await expect(page.getByTestId('emenu-start')).toHaveCount(0);
    await expect(page.getByTestId('emenu-tag')).toContainText('A8060');
    expect(verified()).toEqual(['/api/emenu/guest/verify?tag=8060&tableId=1']);
    expect(desk.reads.filter((r) => r.startsWith('/api/emenu/menu?')).at(-1)).toBe('/api/emenu/menu?menu=7&table=A1');
    // 不在出餐时间的菜：写几点开卖、加号点不了（MU30）
    await expect(page.getByTestId('emenu-dish-3')).toContainText('11:00 开卖');
    await expect(page.getByTestId('emenu-add-3').first()).toBeDisabled();
    // 台是下单那一刻才开的（MX3）：到这里一样都没写，也没去查客人点过什么
    expect(desk.writes).toEqual([]);
    expect(desk.reads.filter((r) => /^\/api\/emenu\/(guest|table)\?/.test(r))).toEqual([]);
    // 直接在输入框里敲（8 位以上）
    await goBack(page);
    await card(page, '8号').click();
    await tag.fill('a8060');
    await guests.fill('10');
    await guests.press('Enter');
    await expect(page.getByTestId('emenu-header')).toBeVisible();
    await expect(page.getByTestId('emenu-tag')).toContainText('A8060');
  });
});

test('手牌对不上的留在弹窗里改：不在店、开着另一张桌、锁牌外出、没连上；数字对上两张的点一张', async ({ browser, baseURL }) => {
  const desk = newDesk();
  await withTablet(browser, baseURL, desk, async (page) => {
    const tag = page.getByTestId('emenu-desk-seat-tag');
    const error = page.getByTestId('emenu-desk-seat-error');
    const cases: [string, Reply, string][] = [
      ['9999', refuse(404, 'TAG_NOT_IN_STORE', '手牌 9999 现在没有在店客人，请核对牌号'), '手牌 9999 现在没有在店客人'],
      ['8061', refuse(409, 'TAG_SEATED', '手牌 B8061 还开着另一张桌：先把那张桌清台，或请前台换台'), '还开着另一张桌：先把那张桌清台，或请前台换台'],
      ['8062', refuse(409, 'TAG_AWAY_LOCKED', '手牌 A8062 的客人外出、牌锁着，不能挂账；客人回来先在收银台解锁'), '外出、牌锁着'],
      ['8060', 'drop', '没连上门店系统。还没开台、没记账'],
    ];
    await card(page, 'A1').click();
    await page.getByTestId('emenu-desk-seat-guests-3').click();
    for (const [typed, reply, text] of cases) {
      desk.verify = () => reply;
      await tag.fill(typed);
      await expect(error).toHaveCount(0);
      await page.getByTestId('emenu-desk-seat-ok').click();
      await expect(error).toContainText(text);
      // 还在弹窗里，填的都在，桌单没动
      await expect(tag).toHaveValue(typed);
      await expect(page.getByTestId('emenu-desk-seat-guests')).toHaveValue('3');
      await expect(page.getByTestId('emenu-desk-message')).toHaveCount(0);
    }
    // 数字对上两张在店的牌：列出来点一张，点了就按它核对、进菜单
    desk.verify = (typed, tableId) =>
      typed === '8060'
        ? refuse(409, 'TAG_AMBIGUOUS', '有 2 张在店的手牌数字是 8060，请点选是哪一张', { candidates: ['A8060', 'B8060'] })
        : { json: { visitId: 5, tagCode: 'B8060', tableId, tableName: 'A1', buffet: false, open: false, guests: null, checkedAt: new Date().toISOString(), tableRevision: 'b'.repeat(64) } };
    await page.getByTestId('emenu-desk-seat-ok').click();
    await expect(error).toContainText('有 2 张在店的手牌是这个数字，点一张');
    await expect(page.getByTestId('emenu-desk-seat-tag-A8060')).toBeVisible();
    await page.getByTestId('emenu-desk-seat-tag-B8060').click();
    await expect(page.getByTestId('emenu-header')).toBeVisible();
    await expect(page.getByTestId('emenu-tag')).toContainText('B8060');
    expect(desk.writes).toEqual([]);
  });
});

test('桌用不了了的关掉弹窗、写在选桌页上、桌单重新取：别的手牌开的、收银开的、待清台', async ({ browser, baseURL }) => {
  const desk = newDesk();
  await withTablet(browser, baseURL, desk, async (page) => {
    const message = page.getByTestId('emenu-desk-message');
    const cases: [Partial<TabletTable>, string, string][] = [
      [{ state: 'dining', guests: 2, tags: ['··63'], since: since(), tablet: true, sessionId: 71 }, 'TABLE_TAG_CHANGED', '桌 A1 现在是别的手牌在用，不是 A8060：请核对手牌，或请服务员换手牌、清台'],
      [{ state: 'cashier', guests: 2 }, 'TABLE_CASHIER_OPENED', '桌 A1 是收银开的收费台，平板上不能点：请在点单页点'],
      [{ state: 'dirty' }, 'TABLE_DIRTY', '桌台「A1」待清台，请先清台再开台'],
    ];
    for (const [now, code, text] of cases) {
      desk.tables[1]![0] = table(1, 'A1');
      await page.reload();
      await card(page, 'A1').click();
      // 填的这会儿桌变了
      desk.tables[1]![0] = table(1, 'A1', now);
      desk.verify = () => refuse(409, code, text);
      await fillSeat(page);
      await expect(message).toHaveText(text);
      await expect(seat(page)).toHaveCount(0);
      await expect(page.getByTestId('emenu-header')).toHaveCount(0);
      // 不等十秒：当场就是新的样子
      await expect(card(page, 'A1')).toHaveAttribute('data-state', now.state!);
    }
    // 再点一张桌，上一句就收起来
    await card(page, '8号').click();
    await page.keyboard.press('Escape');
    await expect(message).toHaveCount(0);
    expect(desk.writes).toEqual([]);
  });
});

// ───────────────────────── 用餐中的桌 ─────────────────────────

test('用餐中 · 继续点餐：人数照桌上记的、不给改；收费区的桌要填它自己的手牌；没有密码', async ({ browser, baseURL }) => {
  const desk = newDesk();
  await withTablet(browser, baseURL, desk, async (page) => {
    await card(page, 'A2').click();
    const sheet = page.getByRole('dialog', { name: '桌 A2' });
    await expect(sheet.getByTestId('emenu-desk-act-continue')).toContainText('继续点餐');
    await expect(sheet.getByTestId('emenu-desk-act-direct')).toContainText('员工密码直进');
    await expect(sheet.getByTestId('emenu-desk-act-guests')).toContainText('现在 3 位');
    await expect(sheet.getByTestId('emenu-desk-act-clear')).toBeVisible();
    // 下过单的桌不能换手牌，写去哪办
    await expect(sheet.getByTestId('emenu-desk-act-tag')).toHaveCount(0);
    await expect(sheet).toContainText('下过单的桌不能换手牌，要改请到前台转单');
    await expect(sheet).toContainText('另收费的酒水记在客人手牌上，清台不影响');
    await sheet.getByTestId('emenu-desk-act-continue').click();
    await expect(seat(page)).toContainText('要填这张桌自己的 ··61');
    await expect(page.getByTestId('emenu-desk-seat-guests')).toContainText('3 位');
    await expect(seat(page).locator('input')).toHaveCount(1);
    await expect(page.getByTestId('emenu-desk-seat-guests-2')).toHaveCount(0);
    expect(await screenText(page), '别人的手牌只露末两位').not.toMatch(FULL_TAG);
    await page.getByTestId('emenu-desk-seat-tag').fill('A8061');
    await page.getByTestId('emenu-desk-seat-tag').press('Enter');
    await expect(page.getByTestId('emenu-tag')).toContainText('A8061');
    // 确认框里人数也不给改
    await page.getByTestId('emenu-add-1').first().click();
    await page.getByTestId('emenu-order-open').click();
    await page.getByTestId('emenu-submit').click();
    await expect(page.getByTestId('emenu-confirm-guests-fixed')).toBeVisible();
    await expect(page.getByTestId('emenu-field-guests')).toHaveAttribute('data-value', '3');
    await expect(page.getByTestId('emenu-field-guests')).toBeDisabled();
    expect(desk.writes).toEqual([]);
  });
});

test('用餐中 · 员工密码直进：密码错留在弹窗；一张手牌直接进、带着已下单；几张的先点选；自助桌没记过手牌的接着填手牌', async ({ browser, baseURL }) => {
  const line = { lineId: 501, itemId: 1, name: '牛肉面', nameEn: '', quantity: 2, amount: 8400, due: 8400 };
  const resume = (patch: Partial<TabletResume>): Reply => ({
    json: { tableName: 'A2', buffet: false, guests: 3, tags: [], checkedAt: '2026-12-16T04:00:00.000Z', tableRevision: 'c'.repeat(64), ...patch },
  });
  const one = { visitId: 21, code: 'A8061', ordered: { at: new Date().toISOString(), table: null, tag: { visitId: 21, tagCode: 'A8061', lines: [line], total: 8400, due: 8400 } } };
  const desk = newDesk({ zones: { meal: LUNCH, zones: [HALL, { ...BUFFET, menus: [BUFFET.menus[0]!] }] } });
  await withTablet(browser, baseURL, desk, async (page) => {
    const pin = page.getByTestId('emenu-desk-pin');
    const ok = page.getByTestId('emenu-desk-pin-ok');
    const error = page.getByTestId('emenu-desk-pin-error');
    const direct = async (name: string) => {
      await card(page, name).click();
      await page.getByTestId('emenu-desk-act-direct').click();
    };
    await page.getByTestId('emenu-desk-zone-1').click();
    // ① 没输满不发；输错的清掉重输，弹窗还在
    desk.act.resume = () => resume({ tags: [one] });
    await direct('A2');
    await expect(pin).toHaveAttribute('type', 'password');
    await pin.fill('123');
    await ok.click();
    await expect(error).toContainText('请输 6 位点单密码');
    expect(desk.writes).toEqual([]);
    await pin.fill(WRONG_PIN);
    await ok.click();
    await expect(error).toContainText('点单密码不正确');
    await expect(pin).toHaveValue('');
    await expect(page.getByTestId('emenu-header')).toHaveCount(0);
    // ② 一张手牌：直接进菜单，不再填手牌、人数；已下单不用再输密码
    await pin.fill(DESK_PIN);
    await ok.click();
    await expect(page.getByTestId('emenu-tag')).toContainText('A8061');
    await expect(seat(page)).toHaveCount(0);
    await page.getByTestId('emenu-order-open').click();
    await page.getByTestId('emenu-tab-ordered').click();
    await expect(page.getByTestId('emenu-ordered-pin')).toHaveCount(0);
    await expect(page.getByTestId('emenu-ordered-tag')).toContainText('牛肉面');
    await page.getByTestId('emenu-drawer-close').click();
    // 下单照这张桌的手牌、人数，带着直进那一刻的时刻与桌台版本（#332）
    await page.getByTestId('emenu-add-1').first().click();
    await placeOrder(page);
    await expect(page.getByTestId('emenu-success')).toBeVisible();
    expect(sent(desk, '/api/emenu/orders')[0]).toMatchObject({
      tableName: 'A2',
      visitId: 21,
      tagCode: 'A8061',
      guests: 3,
      menuId: 7,
      seenAt: '2026-12-16T04:00:00.000Z',
      tableRevision: 'c'.repeat(64),
    });
    await expectDesk(page, 'tables');
    // ③ 记了几张手牌的：点给哪一位接着点
    desk.act.resume = () => resume({ tags: [one, { visitId: 31, code: 'A8063' }] });
    await direct('A2');
    await expect(pin, '密码用一次输一次').toHaveValue('');
    await pin.fill(DESK_PIN);
    await pin.press('Enter');
    await expect(page.getByRole('dialog', { name: '桌 A2：给哪张手牌点？' })).toBeVisible();
    await page.getByTestId('emenu-desk-tag-A8063').click();
    await expect(page.getByTestId('emenu-tag')).toContainText('A8063');
    await goBack(page);
    // ④ 自助桌还没记过手牌：接着填手牌，说明为什么；人数照桌上的
    await page.getByTestId('emenu-desk-change-zone').click();
    await page.getByTestId('emenu-desk-zone-2').click();
    desk.act.resume = () => resume({ tableName: 'Z2', buffet: true, guests: 4, tags: [] });
    await direct('Z2');
    await pin.fill(DESK_PIN);
    await ok.click();
    await expect(seat(page)).toContainText('这张桌还没记过手牌，先填客人的手牌');
    await expect(page.getByTestId('emenu-desk-seat-guests')).toContainText('4 位');
    // 自助桌在店的手牌都行（MX12）：不说要填这张桌自己的
    await expect(seat(page)).not.toContainText('这张桌自己的');
    await page.getByTestId('emenu-desk-seat-tag').fill('8060');
    await page.getByTestId('emenu-desk-seat-ok').click();
    await expect(page.getByTestId('emenu-tag')).toContainText('A8060');
    await goBack(page);
    // ⑤ 客人刚走：关掉、写在选桌页上
    desk.act.resume = () => refuse(409, 'TABLE_NOT_DINING', '桌 Z2 现在没有客人在用餐，请刷新选桌页');
    await direct('Z2');
    await pin.fill(DESK_PIN);
    await ok.click();
    await expect(page.getByTestId('emenu-desk-message')).toContainText('现在没有客人在用餐');
    await expect(pin).toHaveCount(0);
  });
});

test('改人数：每次都要密码，错了弹窗还在；没回话的原样重提同一个编号，确认了才许改别的', async ({ browser, baseURL }) => {
  const desk = newDesk();
  const edits = () => sent(desk, '/api/emenu/tables/6/edit');
  await withTablet(browser, baseURL, desk, async (page) => {
    const value = page.getByTestId('emenu-desk-edit-value');
    const pin = page.getByTestId('emenu-desk-pin');
    const ok = page.getByTestId('emenu-desk-edit-ok');
    const open = async () => {
      await card(page, 'A4').click();
      await page.getByTestId('emenu-desk-act-guests').click();
    };
    await open();
    await expect(value).toHaveValue('2');
    // 没输密码：不发
    await page.getByTestId('emenu-desk-edit-guests-4').click();
    await expect(value).toHaveValue('4');
    await expect(pin).toBeFocused();
    await ok.click();
    await expect(page.getByTestId('emenu-desk-pin-error')).toContainText('请输 6 位点单密码');
    expect(desk.writes).toEqual([]);
    // 密码错：弹窗还在，人数还在，密码清掉
    await pin.fill(WRONG_PIN);
    await ok.click();
    await expect(page.getByTestId('emenu-desk-pin-error')).toContainText('点单密码不正确');
    await expect(value).toHaveValue('4');
    await expect(pin).toHaveValue('');
    await expect.poll(() => stored(page, 'edit')).toBeNull();
    // 没回话：留在弹窗里说明，原请求存在平板上（不带密码）
    desk.act.edit = () => 'drop';
    await pin.fill(DESK_PIN);
    await ok.click();
    await expect(page.getByTestId('emenu-desk-edit-error')).toContainText('不知道这次修改成没成');
    expect(edits().at(-1)).toMatchObject({ sessionId: 66, guests: 4, pin: DESK_PIN });
    const key = edits().at(-1)!.clientKey;
    expect(String(key)).toMatch(/^[0-9a-f-]{36}$/);
    expect(await stored(page, 'edit')).toMatchObject({ key, body: { sessionId: 66, guests: 4 } });
    expect(JSON.stringify(await stored(page, 'edit'))).not.toContain(DESK_PIN);
    // #643 审查 P1：改成 5 再确定——先把没确认的「4 位」原样重提（同一个编号），确认了停下让服务员看一眼，「5 位」没发
    desk.act.edit = (body) => {
      desk.tables[1]!.find((t) => t.name === 'A4')!.guests = Number(body.guests);
      return { json: { tableName: 'A4' } };
    };
    await value.fill('5');
    await pin.fill(DESK_PIN);
    const before = edits().length;
    await ok.click();
    await expect(page.getByTestId('emenu-desk-message')).toContainText('已经确认生效了，这一次还没做');
    await expect(value).toHaveCount(0);
    expect(edits()).toHaveLength(before + 1);
    expect(edits().at(-1)).toMatchObject({ clientKey: key, guests: 4 });
    await expect.poll(() => stored(page, 'edit')).toBeNull();
    await expect(card(page, 'A4')).toContainText('4 位');
    // 再来一次才发「5 位」：新编号，密码重新输
    await open();
    await expect(pin).toHaveValue('');
    await value.fill('5');
    await pin.fill(DESK_PIN);
    await pin.press('Enter');
    await expect(value).toHaveCount(0);
    await expect(card(page, 'A4')).toContainText('5 位');
    expect(edits()).toHaveLength(before + 2);
    expect(edits().at(-1)).toMatchObject({ sessionId: 66, guests: 5 });
    expect(edits().at(-1)!.clientKey).not.toBe(key);
  });
});

test('换手牌：只有还没下过单的才有；要密码；数字对上两张的点一张；刚下过单的关掉、写明', async ({ browser, baseURL }) => {
  const desk = newDesk();
  const edits = () => sent(desk, '/api/emenu/tables/6/edit');
  await withTablet(browser, baseURL, desk, async (page) => {
    const value = page.getByTestId('emenu-desk-edit-value');
    const pin = page.getByTestId('emenu-desk-pin');
    const ok = page.getByTestId('emenu-desk-edit-ok');
    const tagError = page.getByTestId('emenu-desk-edit-tag-error');
    await card(page, 'A4').click();
    await page.getByTestId('emenu-desk-act-tag').click();
    // 原来那张只露末两位
    await expect(page.getByRole('dialog', { name: '桌 A4：换手牌' })).toContainText('现在是 ··63');
    expect(await screenText(page)).not.toMatch(FULL_TAG);
    await value.fill('B8061');
    await ok.click();
    await expect(page.getByTestId('emenu-desk-pin-error')).toContainText('请输 6 位点单密码');
    await pin.fill(WRONG_PIN);
    await ok.click();
    await expect(page.getByTestId('emenu-desk-pin-error')).toContainText('点单密码不正确');
    await expect(value).toHaveValue('B8061');
    await expect(pin).toHaveValue('');
    // 不在店：写在手牌那一格，没发修改
    const before = edits().length;
    await value.fill('9999');
    await pin.fill(DESK_PIN);
    await ok.click();
    await expect(tagError).toContainText('手牌 9999 现在没有在店客人');
    // 数字对上两张：点一张接着换，不用再输一遍密码
    await value.fill('8060');
    await ok.click();
    await expect(tagError).toContainText('有 2 张在店的手牌是这个数字');
    await expect(page.getByTestId('emenu-desk-edit-tag-B8060')).toBeVisible();
    expect(edits()).toHaveLength(before);
    desk.act.edit = () => refuse(409, 'TAG_LOCKED', '桌「A4」已经下过 1 单，菜记在原来那张手牌上，不能换手牌：请清台后用新手牌重新开台');
    await page.getByTestId('emenu-desk-edit-tag-A8060').click();
    await expect(page.getByTestId('emenu-desk-message')).toContainText('已经下过 1 单');
    await expect(value).toHaveCount(0);
    expect(edits().at(-1)).toMatchObject({ sessionId: 66, visitId: 1, tagCode: 'A8060', pin: DESK_PIN });
    // 换成了：关掉，桌上是新手牌的末两位
    desk.act.edit = () => {
      desk.tables[1]!.find((t) => t.name === 'A4')!.tags = ['··61'];
      return { json: { tableName: 'A4' } };
    };
    await card(page, 'A4').click();
    await page.getByTestId('emenu-desk-act-tag').click();
    await value.fill('B8061');
    await pin.fill(DESK_PIN);
    await ok.click();
    await expect(value).toHaveCount(0);
    await expect(card(page, 'A4')).toContainText('··61');
    expect(edits().at(-1)).toMatchObject({ visitId: 2, tagCode: 'B8061' });
    await expect.poll(() => stored(page, 'edit')).toBeNull();
  });
});

test('清台：先输密码、再按住约 1.5 秒；点一下不算；密码错还在；没回话再按是同一个编号', async ({ browser, baseURL }) => {
  const desk = newDesk();
  const clears = () => sent(desk, '/api/emenu/tables/5/clear');
  await withTablet(browser, baseURL, desk, async (page) => {
    const ok = page.getByTestId('emenu-desk-clear-ok');
    const pin = page.getByTestId('emenu-desk-pin');
    const hint = page.getByTestId('emenu-desk-clear-hint');
    await card(page, 'A3').click();
    // 没输密码按不了
    await expect(ok).toHaveText('按住清台');
    await expect(ok).toBeDisabled();
    await expect(hint).toContainText('先输密码');
    // 怕误触（MU42）：连点两下不清，只提示要按住
    await pin.fill(WRONG_PIN);
    await ok.dblclick();
    await expect(hint).toContainText('要按住');
    expect(desk.writes).toEqual([]);
    await holdClear(page, () => expect(page.getByTestId('emenu-desk-pin-error')).toContainText('点单密码不正确'));
    await expect(pin).toHaveValue('');
    await expect(ok).toBeDisabled();
    // 被拒绝了：键收回来，不停在「继续按住…」
    await expect(ok).toHaveText('按住清台');
    await expect(ok).not.toHaveAttribute('data-holding', '');
    await expect.poll(() => stored(page, 'clear')).toBeNull();
    // 没回话：不知道成没成，再输密码按一次是同一个编号，不会清两遍
    desk.act.clear = () => 'drop';
    await pin.fill(DESK_PIN);
    await holdClear(page, () => expect(page.getByTestId('emenu-desk-edit-error')).toContainText('不知道这次清台成没成'));
    const first = clears().at(-1)!;
    // 清的是点开时看到的那次开台（#634 审查 P1）
    expect(first).toMatchObject({ sessionId: 55, pin: DESK_PIN });
    expect(await stored(page, 'clear')).toMatchObject({ key: first.clientKey });
    expect(JSON.stringify(await stored(page, 'clear'))).not.toContain(DESK_PIN);
    desk.act.clear = () => {
      desk.tables[1]![4] = table(5, 'A3');
      return { json: { tableName: 'A3' } };
    };
    await pin.fill(DESK_PIN);
    await holdClear(page, () => expect(ok).toHaveCount(0));
    expect(clears()).toHaveLength(3);
    expect(clears().at(-1)).toEqual(first);
    await expect(card(page, 'A3')).toHaveAttribute('data-state', 'free');
    await expect.poll(() => stored(page, 'clear')).toBeNull();
  });
});

test('自助桌清台：还有没上的菜清不了，写在弹窗里，桌还是用餐中', async ({ browser, baseURL }) => {
  const desk = newDesk({ zones: { meal: LUNCH, zones: [{ ...BUFFET, menus: [BUFFET.menus[0]!] }] } });
  desk.act.clear = () => refuse(409, 'BUFFET_UNSERVED', '桌「Z2」还有 1 道菜没上：先去上菜，或到收银桌台页写原因退掉再清台', { dishes: [{ name: '牛肉面', quantity: 1, status: 'queued' }] });
  await withTablet(browser, baseURL, desk, async (page) => {
    await card(page, 'Z2').click();
    // 自助桌没有换手牌；改人数、清台有（不管谁开的）
    await expect(page.getByTestId('emenu-desk-act-guests')).toBeVisible();
    await expect(page.getByTestId('emenu-desk-act-tag')).toHaveCount(0);
    await page.getByTestId('emenu-desk-act-clear').click();
    await expect(page.getByRole('dialog', { name: '桌 Z2：清台' })).toContainText('还有没上的菜清不了');
    await expect(page.getByRole('dialog')).toContainText('另收费的酒水记在客人手牌上，清台不影响');
    await page.getByTestId('emenu-desk-pin').fill(DESK_PIN);
    await holdClear(page, () => expect(page.getByTestId('emenu-desk-edit-error')).toContainText('还有 1 道菜没上'));
    await expect(page.getByTestId('emenu-desk-edit-error')).toContainText('收银桌台页');
    expect(sent(desk, '/api/emenu/tables/9/clear')).toHaveLength(1);
    expect(desk.writes[0]!.body).toMatchObject({ sessionId: 99, pin: DESK_PIN });
    // 明确拒绝了：不留待确认的
    await expect.poll(() => stored(page, 'clear')).toBeNull();
    await page.keyboard.press('Escape');
    await expect(card(page, 'Z2')).toHaveAttribute('data-state', 'dining');
  });
});

// ───────────────────────── 没人动、回到选桌页 ─────────────────────────

test('一分钟没人动：关掉弹窗、清掉填了一半的，留在选桌页，不锁屏、不用密码', async ({ browser, baseURL }) => {
  const desk = newDesk();
  await withTablet(
    browser,
    baseURL,
    desk,
    async (page) => {
      const tag = page.getByTestId('emenu-desk-seat-tag');
      await card(page, 'A1').click();
      await tag.fill('8060');
      await page.getByTestId('emenu-desk-seat-guests-2').click();
      // 50 秒还在；碰一下重新算
      await page.clock.fastForward(50_000);
      await expect(tag).toHaveValue('8060');
      await page.getByTestId('emenu-desk-seat-guests-3').click();
      await page.clock.fastForward(50_000);
      await expect(tag).toHaveValue('8060');
      await page.clock.fastForward(12_000);
      await expect(seat(page)).toHaveCount(0);
      await expectDesk(page, 'tables');
      await expect(page.getByTestId('emenu-desk-zone-name')).toHaveText('大厅');
      await expect(page.getByTestId('emenu-desk-pin')).toHaveCount(0);
      // 桌照样能点；再打开是空的
      await card(page, 'A1').click();
      await expect(tag).toHaveValue('');
      await expect(page.getByTestId('emenu-desk-seat-guests')).toHaveValue('');
      await page.keyboard.press('Escape');
      // 输了一半的密码、搜了一半的桌号、清台模式：一样清掉
      await page.getByTestId('emenu-desk-search').fill('A');
      await page.getByTestId('emenu-desk-clear-mode').click();
      await card(page, 'A2').click();
      await page.getByTestId('emenu-desk-pin').fill(DESK_PIN);
      await page.clock.fastForward(62_000);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByTestId('emenu-desk-clear-mode')).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('emenu-desk-search')).toHaveValue('');
      await card(page, 'A2').click();
      await page.getByTestId('emenu-desk-act-clear').click();
      await expect(page.getByTestId('emenu-desk-pin')).toHaveValue('');
      expect(desk.writes).toEqual([]);
    },
    { clock: true },
  );
});

test('从菜单返回：同一个区域的桌，没下单的按「桌 + 手牌」留着；同一张手牌拿得回，别的手牌、别的桌都没有；清了台就扔掉', async ({ browser, baseURL }) => {
  const desk = newDesk({ zones: { meal: LUNCH, zones: [BUFFET, HALL] } });
  await withTablet(browser, baseURL, desk, async (page) => {
    const note = page.getByTestId('emenu-desk-notice');
    const count = page.getByTestId('emenu-order-count');
    const enter = async (name: string, tag: string) => {
      await card(page, name).click();
      await fillSeat(page, { tag });
      await expect(page.getByTestId('emenu-header')).toBeVisible();
    };
    await page.getByTestId('emenu-desk-zone-1').click();
    await enter('A1', '8060');
    await page.getByTestId('emenu-add-1').first().click();
    await page.getByTestId('emenu-add-1').first().click();
    await page.getByTestId('emenu-add-2').first().click();
    await expect(count).toHaveText('3');
    await goBack(page);
    // 直接是大厅的桌，不从选区域开始
    await expect(page.getByTestId('emenu-desk-zone-name')).toHaveText('大厅');
    await expect(note).toContainText('A1 还有 3 道没下单，留在这台平板上 3 小时，同一张手牌再进来还在');
    await expect(card(page, 'A1')).toContainText('未下单 3 道');
    await expect(card(page, '8号')).not.toContainText('未下单');
    expect(await screenText(page), '客人走了，选桌页上不留完整手牌').not.toMatch(FULL_TAG);
    // 另一张手牌进同一张桌：是空的；那份还留着
    await enter('A1', 'B8061');
    await expect(page.getByTestId('emenu-tag')).toContainText('B8061');
    await expect(count).toHaveCount(0);
    await goBack(page);
    await expect(note).toHaveCount(0);
    await expect(card(page, 'A1')).toContainText('未下单 3 道');
    // 同一张手牌进别的桌：也是空的
    await enter('8号', '8060');
    await expect(count).toHaveCount(0);
    await goBack(page);
    // 同一张手牌回到 A1：都在，拿回来以后选桌页不再写
    await enter('A1', '8060');
    await expect(count).toHaveText('3');
    await page.getByTestId('emenu-order-open').click();
    await expect(page.getByTestId('emenu-cart-9001')).toContainText('牛肉面');
    await expect(page.getByTestId('emenu-qty-9001')).toHaveText('2');
    await expect(page.getByTestId('emenu-cart-9002')).toContainText('清蒸鱼');
    // 点抽屉外面收起
    await page.mouse.click(150, 420);
    await expect(page.getByTestId('emenu-drawer')).toHaveCount(0);
    await goBack(page);
    expect(desk.writes).toEqual([]);
    // 这张桌清了台：留着的是上一拨客人的，扔掉
    desk.tables[1]![0] = table(1, 'A1', { state: 'dirty', tablet: true, sessionId: 77 });
    desk.act.clear = () => {
      desk.tables[1]![0] = table(1, 'A1');
      return { json: { tableName: 'A1' } };
    };
    await page.reload();
    await page.getByTestId('emenu-desk-zone-1').click();
    await expect(card(page, 'A1')).toContainText('未下单 3 道');
    await card(page, 'A1').click();
    await page.getByTestId('emenu-desk-pin').fill(DESK_PIN);
    await holdClear(page, () => expect(page.getByTestId('emenu-desk-clear-ok')).toHaveCount(0));
    await expect(card(page, 'A1')).toHaveAttribute('data-state', 'free');
    await expect(card(page, 'A1')).not.toContainText('未下单');
  });
});

test('下单才写库：带着菜单、核对手牌那一刻、另收费合计；下好了自动回同一个区域，新桌单回来以前点不到旧的空桌', async ({ browser, baseURL }) => {
  const desk = newDesk({ zones: { meal: LUNCH, zones: [HALL, { ...BUFFET, menus: [BUFFET.menus[0]!] }] } });
  await withTablet(browser, baseURL, desk, async (page) => {
    await page.getByTestId('emenu-desk-zone-1').click();
    await card(page, 'A1').click();
    await fillSeat(page);
    await page.getByTestId('emenu-add-1').first().click();
    let release = () => {};
    desk.hold = new Promise<void>((done) => (release = done));
    await placeOrder(page);
    await expect(page.getByTestId('emenu-success')).toBeVisible();
    const [hall] = sent(desk, '/api/emenu/orders');
    expect(hall).toMatchObject({ tableName: 'A1', visitId: 1, tagCode: 'A8060', guests: 2, menuId: 7, seenAt: desk.seats[0]!.checkedAt, tableRevision: desk.seats[0]!.tableRevision, pin: DESK_PIN });
    // 收费区的桌不拆：没有另收费合计
    expect(hall).not.toHaveProperty('expectedPaid');
    expect(Date.now() - new Date(String(hall!.menuSince)).getTime()).toBeLessThan(5 * 60_000);
    expect(desk.writes).toHaveLength(1);
    // 两秒以后自动回大厅的桌，不用密码。新桌单还没回来：旧的 A1 空桌不在屏幕上
    await expectDesk(page, 'tables');
    await expect(page.getByTestId('emenu-desk-zone-name')).toHaveText('大厅');
    await expect(page.getByTestId('emenu-desk-pin')).toHaveCount(0);
    await expect(page.getByTestId('emenu-desk-loading')).toBeVisible();
    expect(await card(page, 'A1').count(), '新桌单还没回来，旧的 A1 空桌不能操作').toBe(0);
    desk.tables[1]![0] = table(1, 'A1', { state: 'dining', guests: 2, tags: ['··60'], since: since(), orders: 1, tablet: true, sessionId: 11 });
    desk.hold = undefined;
    release();
    await expect(card(page, 'A1')).toHaveAttribute('data-state', 'dining');
    await expect(card(page, 'A1')).toContainText('··60');
    // 下了的不算没下单的
    await expect(card(page, 'A1')).not.toContainText('未下单');

    // 自助桌：带上这一次核对的时刻（不是上一张桌的）与另收费合计
    await page.getByTestId('emenu-desk-change-zone').click();
    await page.getByTestId('emenu-desk-zone-2').click();
    await card(page, 'Z1').click();
    await expect(page.getByRole('dialog')).toContainText('自助菜品 ¥0，酒水另收费，记到这张手牌');
    await fillSeat(page, { guests: '4' });
    await page.getByTestId('emenu-add-1').first().click();
    await page.getByTestId('emenu-add-4').first().click();
    await placeOrder(page);
    await expect(page.getByTestId('emenu-success')).toBeVisible();
    const last = desk.seats.at(-1)!;
    expect(last.tableName).toBe('Z1');
    expect(sent(desk, '/api/emenu/orders')[1]).toMatchObject({
      tableName: 'Z1',
      visitId: 1,
      tagCode: 'A8060',
      guests: 4,
      menuId: 8,
      expectedTotal: 6000,
      expectedPaid: 1800,
      seenAt: last.checkedAt,
      tableRevision: last.tableRevision,
    });
    await expectDesk(page, 'tables');
    await expect(page.getByTestId('emenu-desk-zone-name')).toHaveText('自助区');
  });
});

// ───────────────────────── 尺寸 ─────────────────────────

/** 这一屏（开着弹窗的量弹窗）：能点的都不矮于 44，没有横着的滚动条，没有超出屏幕的 */
async function expectFits(page: Page, where: string) {
  // 弹窗是从 0.98 倍长到原大的：长完再量
  await page.evaluate(() => Promise.all(Array.from(document.querySelectorAll('[role="dialog"]')).flatMap((el) => el.getAnimations().map((a) => a.finished))));
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    const layers = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
    const root = layers.at(-1) ?? document.querySelector<HTMLElement>('[data-testid="emenu-desk"]')!;
    for (const el of root.querySelectorAll<HTMLElement>('button, input')) {
      const r = el.getBoundingClientRect();
      // 公共的图标键看上去 36，触屏上点按区域由 ::after 补到 44（styles.css 的 .tap）：按点得到的量
      const after = getComputedStyle(el, '::after');
      const height = after.content !== 'none' && after.position === 'absolute' ? Math.max(r.height, parseFloat(after.height) || 0) : r.height;
      const name = el.dataset.testid ?? el.getAttribute('aria-label') ?? el.innerText;
      if (height < 43.9) out.push(`${name} 高 ${height}`);
      if (r.left < -0.5 || r.right > innerWidth + 0.5) out.push(`${name} 超出屏幕 ${r.left}–${r.right}`);
    }
    for (const el of [document.documentElement, root, ...root.querySelectorAll<HTMLElement>('*')]) {
      const scrolls = el === document.documentElement || /auto|scroll/.test(getComputedStyle(el).overflowX);
      if (scrolls && el.scrollWidth > el.clientWidth + 1) out.push(`${el.dataset.testid ?? el.tagName} 横着能滚 ${el.scrollWidth} > ${el.clientWidth}`);
    }
    // 弹窗里的都看得到，不用滚（左边填、右边按键盘）
    for (const el of layers.at(-1)?.querySelectorAll<HTMLElement>('*') ?? []) {
      if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1) out.push(`弹窗要竖着滚 ${el.scrollHeight} > ${el.clientHeight}`);
    }
    return out;
  });
  expect(bad, where).toEqual([]);
}

for (const [label, viewport] of [
  ['横屏 1194 × 834', LANDSCAPE],
  ['竖屏 834 × 1194', PORTRAIT],
  ['小米平板 1355 × 903', XIAOMI],
] as const) {
  test(`${label}：选区域、选菜单、选桌、每个弹窗的键都不矮于 44，没有横着的滚动条`, async ({ browser, baseURL }) => {
    const desk = newDesk({ zones: { meal: LUNCH, zones: [HALL, { ...HALL, id: 3, name: '露台', menus: [] }, BUFFET] } });
    // 分区多、桌多的店
    for (const [i, g] of [...'CDEFGHJK'].entries()) for (const n of [1, 2, 3]) desk.tables[1]!.push(table(100 + i * 10 + n, `${g}${n}`));
    desk.verify = () => refuse(409, 'TAG_AMBIGUOUS', '有 2 张在店的手牌数字是 8060，请点选是哪一张', { candidates: ['A8060', 'B8060'] });
    desk.act.resume = () => ({
      json: {
        tableName: 'A4',
        buffet: false,
        guests: 2,
        tags: [
          { visitId: 21, code: 'A8061' },
          { visitId: 31, code: 'A8063' },
        ],
        checkedAt: new Date().toISOString(),
        tableRevision: 'c'.repeat(64),
      },
    });
    await withTablet(
      browser,
      baseURL,
      desk,
      async (page) => {
        await expect(page.getByTestId('emenu-desk-zone-1')).toBeVisible();
        await expectFits(page, '选区域');
        await page.getByTestId('emenu-desk-zone-2').click();
        await expectDesk(page, 'menus');
        await expectFits(page, '选菜单');
        await page.getByTestId('emenu-desk-menu-8').click();
        await expect(card(page, 'Z1')).toBeVisible();
        await expectFits(page, '自助区的桌（顶栏的键最多）');
        await page.getByTestId('emenu-desk-change-zone').click();
        await page.getByTestId('emenu-desk-zone-1').click();
        await expect(card(page, 'A1')).toBeVisible();
        await expectFits(page, '大厅的桌');
        await card(page, 'A1').click();
        await expectFits(page, '手牌和人数');
        await fillSeat(page);
        await expect(page.getByTestId('emenu-desk-seat-tag-A8060')).toBeVisible();
        await expectFits(page, '手牌和人数 · 点一张手牌');
        await page.keyboard.press('Escape');
        for (const [act, ready] of [
          ['direct', 'emenu-desk-pin-ok'],
          ['guests', 'emenu-desk-edit-ok'],
          ['tag', 'emenu-desk-edit-ok'],
          ['clear', 'emenu-desk-clear-ok'],
        ] as const) {
          await card(page, 'A4').click();
          await expect(page.getByTestId(`emenu-desk-act-${act}`)).toBeVisible();
          if (act === 'direct') await expectFits(page, '用餐中的桌');
          await page.getByTestId(`emenu-desk-act-${act}`).click();
          await expect(page.getByTestId(ready)).toBeVisible();
          await expectFits(page, `弹窗 ${act}`);
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog')).toHaveCount(0);
        }
        await card(page, 'A4').click();
        await page.getByTestId('emenu-desk-act-direct').click();
        await page.getByTestId('emenu-desk-pin').fill(DESK_PIN);
        await page.getByTestId('emenu-desk-pin-ok').click();
        await expect(page.getByTestId('emenu-desk-tag-A8063')).toBeVisible();
        await expectFits(page, '给哪张手牌点');
      },
      { viewport },
    );
  });
}

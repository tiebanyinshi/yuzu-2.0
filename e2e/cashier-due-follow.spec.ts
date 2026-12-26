// 防并发 BK18（docs/PENDING_DECISIONS.md「防并发」）：这台正在收款，别处改了同一张账单，收款区跟着走。真的两处登录，只在门店电脑跑。
//   ① 打折又撤销：「应收变了」跟着出来、跟着没有（店主 2026-12-23 在测试服发现撤销以后还留着）；
//   ② 整单减免、撤销减免，押金在别处退掉：自动带的那几笔跟着换，还差的数是对的，照着收得了账；
//   ③ 买单不离场的那一张在别处加了单，一起收的应收跟着变；
//   ④ 桌台结账框：开着的时候别处加了菜、退了菜，写出应收变了多少，退掉就没了。
// 依赖演示数据（店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。自己发的牌、开的桌结束时收掉，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { DEFAULT_OUTLET_GROUPS, type DiningAdmin } from '../src/shared/dining';
import { closeOrderTable, ensureOrderTable, orderAtTable } from './dining-table';
import { ensureDish, offDish } from './dish-fixture';
import { passPortal } from './portal';
import { closeShiftAtExpected } from './shift';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const DISH = { name: 'E2E应收汤面', category: 'E2E 应收', price: 3000 } as const;
const STATION = 'E2E 应收档口';
const TABLE = 'E2E应收桌';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

async function send<T>(api: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await api[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 店主在另一台机器（另一份登录） */
async function otherDesk(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await login(page, 'linlan');
  return page;
}

/** 核对每 30 秒自己重取一次，切回窗口时放久了的也重取：用例里隔几秒切回一次，等到新结果回来 */
async function recheck(page: Page, path: string) {
  const got = page.waitForResponse((r) => r.url().includes(path) && r.request().method() === 'GET', { timeout: 35_000 });
  const poke = setInterval(() => void page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))).catch(() => undefined), 1000);
  try {
    await (await got).finished();
  } finally {
    clearInterval(poke);
  }
}

/** 发几张空闲的男宾手牌（一起进店算同组） */
async function checkin(api: APIRequestContext, n: number): Promise<{ id: number; tag: string }[]> {
  type Tag = { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown };
  const free = (await send<{ tags: Tag[] }>(api, 'get', '/api/frontdesk/board')).tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  const from = Math.floor(free.length / 3);
  const tags = free.slice(from, from + n);
  expect(tags, '有空闲的男宾普通柜').toHaveLength(n);
  const ticket = (await send<{ id: number; isDefault: boolean; active: boolean }[]>(api, 'get', '/api/frontdesk/ticket-types')).find((t) => t.isDefault && t.active);
  const guests = tags.map((tagCode, i) => ({ tagCode, zone: 'male', guestLabel: `E2E 应收变了 ${i + 1}`, ...(ticket ? { ticketTypeId: ticket.id } : {}) }));
  const made = await send<{ visits: { id: number }[] }>(api, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests });
  return made.visits.map((v, i) => ({ id: v.id, tag: tags[i]! }));
}

const addFee = (api: APIRequestContext, visitId: number, amount: number) =>
  send(api, 'post', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), customLines: [{ name: 'E2E 开瓶费', amount }], expectedTotal: amount });

/** 收尾：退押金、作废明细、撤销手牌 */
async function dropVisit(api: APIRequestContext, visitId: number) {
  const res = await api.get(`/api/frontdesk/visits/${visitId}`);
  const seen = res.ok() ? ((await res.json()) as { lines: { id: number; status: string }[]; deposits: { id: number; status: string }[] }) : { lines: [], deposits: [] };
  for (const d of seen.deposits.filter((x) => x.status === 'held')) await api.post(`/api/frontdesk/deposits/${d.id}/refund`, { data: { clientKey: randomUUID() } });
  for (const l of seen.lines.filter((x) => x.status === 'active')) await api.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：收尾' } });
  await api.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：应收变了收尾' } });
}

/** 桌台结账用的那张桌：没有就在「散桌」里建，用完停用 */
async function setTable(api: APIRequestContext, active: boolean) {
  const body = { name: TABLE, area: '散桌', seats: 4, active };
  const old = (await send<{ tables: { id: number; name: string }[] }>(api, 'get', '/api/admin/dining/tables')).tables.find((t) => t.name === TABLE);
  if (old) await send(api, 'put', `/api/admin/dining/tables/${old.id}`, body);
  else if (active) await send(api, 'post', '/api/admin/dining/tables', body);
}

/** 收银台上打开一张手牌 */
async function openTag(page: Page, tag: string) {
  await page.goto('/crm/cashier');
  await expect(page.getByTestId('desk-stats')).toBeVisible();
  await page.keyboard.type(tag, { delay: 120 });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-tag')).toHaveText(tag);
}

const centsOf = async (page: Page) => Math.round(Number((await page.getByTestId('checkout-due').innerText()).replace(/[^\d.]/g, '')) * 100);
const yuan = (cents: number) => `¥${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

test.describe('收款中账单在别处变了（防并发 BK18）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、收款、开台，只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  test('收银台：打折又撤销，「应收变了」跟着没有；整单减免、押金在别处变了，抵扣跟着换，照还差的收得了账', async ({ page, browser }) => {
    const other = await otherDesk(browser);
    const owner = other.request;
    await login(page, 'xiaozhou');
    const opened = (await page.request.post('/api/shifts', { data: { openingCash: 0 } })).status() === 200;
    let visitId = 0;
    try {
      const [guest] = await checkin(page.request, 1);
      const tag = guest!.tag;
      visitId = guest!.id;
      await addFee(page.request, visitId, 10000);
      type Visit = { lines: { id: number; name: string }[]; deposits: { id: number; status: string }[] };
      const v = await send<Visit>(page.request, 'post', `/api/frontdesk/visits/${visitId}/deposits`, { clientKey: randomUUID(), method: 'cash', amount: 2000, reason: 'E2E 押金', ref: '' });
      const line = (await send<Visit>(page.request, 'get', `/api/frontdesk/visits/${visitId}`)).lines.find((l) => l.name === 'E2E 开瓶费')!;

      await openTag(page, tag);
      await expect(page.getByTestId('checkout-start')).toBeEnabled();
      await page.keyboard.press('F12');
      const got = page.getByTestId('pay-got');
      await expect(got).toContainText('¥20.00');
      const left = page.getByTestId('checkout-due');
      const start = await centsOf(page);
      expect(start).toBeGreaterThan(5000);
      const status = page.getByTestId('desk-status-due');
      const refresh = () => recheck(page, '/api/frontdesk/checkout-preview');

      // ① 别处打九折 → 写出应收变了；撤销 → 提示一次，常驻的那一句没了
      await send(owner, 'post', `/api/frontdesk/lines/${line.id}/discount`, { clientKey: randomUUID(), rate: 90, reason: 'E2E 别处打折' });
      await refresh();
      await expect(status).toContainText('应收变了');
      await expect(left).toHaveText(yuan(start - 1000));
      await send(owner, 'post', `/api/frontdesk/lines/${line.id}/discount/revoke`, { clientKey: randomUUID(), reason: 'E2E 别处撤销' });
      await refresh();
      await expect(left).toHaveText(yuan(start));
      await expect(status).toHaveCount(0);
      await expect(page.getByText(/又和开始收款时一样了/).first()).toBeVisible();

      // ② 别处记整单减免 ¥50：带进收款，还差的少 ¥50；撤销：去掉，还差的回来
      const waive = async () => {
        const pv = await send<{ totalAmount: number; lineDiscountAmount?: number }>(owner, 'get', `/api/frontdesk/checkout-preview?ids=${visitId}`);
        const amount = 5000;
        const scope = { visitIds: [visitId], amount, reason: 'E2E 别处减免' };
        const { grantId } = await send<{ grantId: string }>(owner, 'post', '/api/auth/authorize', { purpose: 'checkout_discount', scope, mode: 'password', username: 'linlan', password: PASSWORD });
        const base = pv.totalAmount - (pv.lineDiscountAmount ?? 0);
        await send(owner, 'post', '/api/frontdesk/bill-adjustments', { clientKey: randomUUID(), visitIds: [visitId], kind: 'bill_waiver', base, amount, grantId });
        return (await send<{ billAdjustments: { id: number; status?: string }[] }>(owner, 'get', `/api/frontdesk/checkout-preview?ids=${visitId}`)).billAdjustments.at(-1)!.id;
      };
      const adjustment = await waive();
      await refresh();
      await expect(status).toContainText('应收变了');
      await expect(got).toContainText('¥50.00');
      await expect(left).toHaveText(yuan(start - 5000));
      await send(owner, 'post', `/api/frontdesk/bill-adjustments/${adjustment}/revoke`, { clientKey: randomUUID(), reason: 'E2E 别处撤销减免' });
      await refresh();
      await expect(left).toHaveText(yuan(start));
      await expect(got).not.toContainText('¥50.00');
      await expect(status).toHaveCount(0);

      // 押金在别处退掉了（退押金要当班，借前台自己的登录）：抵扣去掉、说一声，还差的加回来
      await send(page.request, 'post', `/api/frontdesk/deposits/${v.deposits.find((d) => d.status === 'held')!.id}/refund`, { clientKey: randomUUID() });
      await refresh();
      await expect(page.getByText('押金在别处退掉了').first()).toBeVisible();
      await expect(left).toHaveText(yuan(start + 2000));

      // 再减免一次，照还差的收现金：收得了账（原来最后才拒绝「有一条整单调整没算进这次收款」）
      await waive();
      await refresh();
      await expect(left).toHaveText(yuan(start - 3000));
      // 「应收变了」写出来的同时停下「收齐就出核对清单」：等它出来再按键，抢在前面按的回车收了钱却不往下走（CI 上红过）
      await expect(status).toContainText('应收变了');
      await page.keyboard.press('Alt+Digit2');
      await page.keyboard.press('Enter');
      const go = page.getByTestId('pay-go');
      await expect(go).toContainText('结清');
      await expect(go).toBeEnabled();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pay-done')).toBeVisible();
      visitId = 0;
    } finally {
      if (visitId) await dropVisit(page.request, visitId);
      if (opened) {
        const { shift } = await send<{ shift: Parameters<typeof closeShiftAtExpected>[1] | null }>(page.request, 'get', '/api/shifts/current');
        if (shift) expect((await closeShiftAtExpected(page.request, shift, 'E2E：应收变了临时开的班')).ok()).toBe(true);
      }
      await other.context().close();
    }
  });

  test('买单不离场的那一张在别处加了单：收款中的应收跟着变', async ({ page, browser }) => {
    const other = await otherDesk(browser);
    await login(page, 'xiaozhou');
    const visits: { id: number; tag: string }[] = [];
    try {
      visits.push(...(await checkin(page.request, 2)));
      const [leave, stay] = visits as [(typeof visits)[0], (typeof visits)[0]];
      await openTag(page, leave.tag);
      const row = page.getByTestId(`team-tag-${stay.tag}`);
      await row.click();
      await expect(row).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Shift+Space');
      await expect(page.getByTestId('team-count')).toHaveAttribute('data-stay', '1');
      await expect(page.getByTestId('checkout-start')).toBeEnabled();
      // 买单不离场的那张单独取应收：两张的都到了再开始收，开始时的数才是两张一起的
      await expect(page.getByTestId('checkout-due')).toHaveAttribute('data-stays', /^[1-9]/);
      await page.keyboard.press('F12');
      await expect(page.getByTestId('pay-dock')).toBeVisible();
      const left = page.getByTestId('checkout-due');
      const start = await centsOf(page);
      await expect(page.getByTestId('desk-status-due')).toHaveCount(0);
      await addFee(other.request, stay.id, 5000);
      await recheck(page, `/api/frontdesk/visits/${stay.id}/prepay-quote`);
      await expect(page.getByTestId('desk-status-due')).toHaveText(`应收变了 ${yuan(start)} → ${yuan(start + 5000)}`);
      await expect(left).toHaveText(yuan(start + 5000));
      await page.keyboard.press('Escape');
    } finally {
      for (const v of visits) await dropVisit(other.request, v.id);
      await other.context().close();
    }
  });

  test('桌台结账框：开着的时候别处加了菜，写出应收变了多少；退掉就没了', async ({ page }) => {
    await login(page, 'linlan');
    const api = page.request;
    let dishId = 0;
    try {
      let admin = await send<DiningAdmin>(api, 'get', '/api/admin/dining');
      const st = admin.stations.find((x) => x.name === STATION);
      if (!st) admin = await send<DiningAdmin>(api, 'post', '/api/admin/dining/stations', { name: STATION });
      else if (!st.active) admin = await send<DiningAdmin>(api, 'put', `/api/admin/dining/stations/${st.id}`, { name: STATION, sortOrder: st.sortOrder, active: true });
      dishId = await ensureDish(api, {
        ...DISH,
        stationId: admin.stations.find((x) => x.name === STATION)!.id,
        slot: `restaurant:${admin.rules.outletGroups.restaurant[0] ?? DEFAULT_OUTLET_GROUPS.restaurant[0]}`,
      });
      // 桌子建在原有的分区里：不留下新的分区（e2e/dining-817.spec.ts 核对后台那几个分区一个不多）
      await setTable(api, true);
      const table = await ensureOrderTable(api, TABLE);
      const one = [{ itemId: dishId, quantity: 1 }];
      await orderAtTable(api, table.sessionId, one, DISH.price);

      await page.goto('/crm/dining/tables');
      await page.getByTestId(`tables-tile-${TABLE}`).click();
      await page.keyboard.press('F8');
      const ask = page.getByTestId('ask-panel');
      await ask.getByRole('button', { name: /^1\s*结账/ }).click();
      await expect(ask).toContainText(`结账 · ${TABLE}`);
      await ask.getByRole('button', { name: /组合收款|打开柚子的结账面板/ }).click();
      const review = page.getByTestId('table-checkout-total');
      await expect(review).toContainText('¥30.00');
      const changed = page.getByTestId('table-checkout-due-changed');
      await expect(changed).toHaveCount(0);
      const refresh = () => recheck(page, '/api/dining/tables/checkout-preview');

      const more = await orderAtTable(api, table.sessionId, one, DISH.price);
      await refresh();
      await expect(changed).toHaveText('应收变了 ¥30.00 → ¥60.00');
      await expect(review).toContainText('¥60.00');
      const last = more.lines.filter((l) => l.status === 'active').at(-1)!;
      await send(api, 'post', `/api/dining/tables/lines/${last.id}/void`, { reason: 'E2E：别处退菜', withAddons: true });
      await refresh();
      await expect(review).toContainText('¥30.00');
      await expect(changed).toHaveCount(0);
      await page.keyboard.press('Escape');
    } finally {
      await closeOrderTable(api, TABLE);
      await setTable(api, false);
      if (dishId) await offDish(api, dishId);
    }
  });
});

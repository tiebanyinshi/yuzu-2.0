// 防并发第三期第 3 步（店主 2026-12-23「可以接手 按方案开工」，docs/PENDING_DECISIONS.md「防并发」BK28–BK30）：全部是两处登录真的对着做，只在门店电脑跑一次。
//   ① 账单：别处只是打开着，写浅灰的「已打开」，不弹窗；
//   ② 同一位客人：别处正在给这位安排项目的，房态、项目安排选上就问，「先不安排」只拿掉这一位，「照样安排」两边都留着、先来的那边不问；
//   ③ 预约、客诉、会员充值：别处打开着的，列表上写谁在处理；点到当场问，「先不处理」收起来，「我来接手」那边马上收起来、写明是谁；
//      退出就放开。排队等房的在 room-waits-page.spec.ts。
// 依赖演示数据（店主 linlan、值班经理 zhangjl，密码 yuzu2026；仅独立演示库）。发的牌、建的预约、记的客诉结束时收拾掉，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { BookingSlot } from '../src/shared/bookings';
import type { BoardTag } from '../src/shared/frontdesk';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const ITEM = { name: 'E2E先占住预约足疗', category: 'E2E 先占住', price: 9900, durationMinutes: 60, technicianRequired: true };
const TECH = { techNo: 'R95', name: 'E2E 先占住技师丙' };
/** 别处最多 10 秒报到一次 */
const SOON = { timeout: 20_000 };
const DEVICES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 1024, height: 768 },
  { width: 360, height: 800 },
];

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}
/** 另一台机器（另一份登录） */
async function another(browser: Browser, username: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await login(page, username);
  return page;
}
async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}
const nameOf = async (page: Page) => (await call<{ staff: { displayName: string } }>(page, 'get', '/api/auth/me')).staff.displayName;
async function checkin(page: Page, label: string): Promise<{ code: string; visitId: number }> {
  const { tags } = await call<{ tags: BoardTag[] }>(page, 'get', '/api/frontdesk/board');
  const free = tags.filter((t) => t.zone === 'female' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit);
  const tag = free[free.length - 1]!;
  const made = await call<{ visits: { id: number }[] }>(page, 'post', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: [{ tagCode: tag.code, zone: 'female', guestLabel: label }],
  });
  return { code: tag.code, visitId: made.visits[0]!.id };
}
/** 人手敲字的间隔：50 毫秒以内的一串会当成读卡器 */
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: 90 });
  await page.keyboard.press('Enter');
}
/** 关页面之前先离开：占着的马上放开，不用等 45 秒 */
async function leave(...pages: Page[]) {
  for (const p of pages) await p.goto('about:blank');
}
const fitsAll = async (page: Page, check: () => Promise<void>) => {
  const usual = page.viewportSize()!;
  for (const size of DEVICES) {
    await page.setViewportSize(size);
    await expectFits(page);
    await check();
  }
  await page.setViewportSize(usual);
};

test.describe('提前知道别处在做什么（防并发 BK28–BK31）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、建预约，只在门店电脑尺寸执行一次');
  test.setTimeout(150_000);

  test('同一位客人：别处打开着账单写「已打开」；正在给这位安排项目的，选上就问', async ({ page, browser }) => {
    await login(page, 'linlan');
    const li = await another(browser, 'zhangjl');
    const guest = await checkin(page, 'E2E 同一位客人');
    try {
      const [wang, zhang] = [await nameOf(page), await nameOf(li)];
      // 那边先在房态选上这位客人
      await li.goto('/crm/room-center');
      await expect(li.getByTestId('room-desk')).toBeVisible();
      await typeEnter(li, guest.code);
      await expect(li.getByTestId('room-order')).toContainText(guest.code);

      // 这边收银台打开着账单：写谁正在安排项目，不弹窗；那边写「已打开」，不问
      await page.goto('/crm/cashier');
      await expect(page.getByTestId('desk-stats')).toBeVisible();
      await typeEnter(page, guest.code);
      await expect(page.getByTestId('bill-tag')).toHaveText(guest.code);
      await expect(page.getByTestId('desk-presence')).toHaveText(`${zhang} 正在安排项目`, SOON);
      const note = li.getByTestId('room-order').getByTestId('desk-presence');
      await expect(note).toHaveText(`${wang} 已打开`, SOON);
      await expect(li.getByTestId('guest-plan')).toHaveCount(0);

      // 这边也去房态选同一位：当场问；先不安排，这一单放下
      await page.goto('/crm/room-center');
      await expect(page.getByTestId('room-desk')).toBeVisible();
      await typeEnter(page, guest.code);
      const ask = page.getByTestId('guest-plan');
      await expect(ask).toContainText(`${zhang} 正在安排项目`);
      await expect(page.getByTestId('guest-plan-swap')).toHaveText('先不安排');
      await fitsAll(page, async () => {
        for (const id of ['guest-plan-swap', 'guest-plan-take']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
      });
      await page.getByTestId('guest-plan-swap').click();
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId('room-order')).toHaveCount(0);

      // 项目安排：同一位也问；照样安排，两边都留着，先来的那边只写着、不问
      await page.goto('/crm/room-arrange');
      await expect(page.getByTestId('arrange-columns')).toBeVisible();
      const fill = async () => {
        await page.getByTestId('arrange-tag-1').fill(guest.code);
        await page.getByTestId('arrange-tag-1').press('Enter');
        await expect(ask).toContainText(`${zhang} 正在安排项目`);
      };
      await fill();
      await page.getByTestId('guest-plan-swap').click();
      await expect(page.getByTestId('arrange-tag-1')).toHaveValue('');
      await fill();
      await page.getByTestId('guest-plan-take').click();
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId('arrange-guest-1')).toContainText('E2E 同一位客人');
      await expect(note).toHaveText(`${wang} 正在安排项目`, SOON);
      await expect(li.getByTestId('guest-plan')).toHaveCount(0);
      await expect(li.getByTestId('room-order')).toContainText(guest.code);
    } finally {
      await leave(page, li);
      await page.request.post(`/api/frontdesk/visits/${guest.visitId}/cancel`, { data: { reason: 'E2E 收尾' } });
      await li.context().close();
    }
  });

  test('预约：别处正在处理的写着谁；点到当场问，先不处理、接手都行', async ({ page, browser }) => {
    await login(page, 'linlan');
    const li = await another(browser, 'zhangjl');
    const today = (await call<{ today: string }>(page, 'get', '/api/business-day')).today;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    // 专用的项目和技师（留在库里下次沿用，技师做完停用）
    const items = async () => (await call<{ items: { id: number; name: string }[] }>(page, 'get', '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name);
    const old = await items();
    await (old ? call(page, 'put', `/api/items/${old.id}`, { ...ITEM, active: true }) : call(page, 'post', '/api/items', ITEM));
    const itemId = (await items())!.id;
    type Tech = { id: number; techNo: string };
    const techOf = async () => (await call<{ technicians: Tech[] }>(page, 'get', '/api/admin/technicians')).technicians.find((t) => t.techNo === TECH.techNo);
    const body = { name: TECH.name, gender: 'female', grade: 'professional' };
    const had = await techOf();
    await (had ? call(page, 'put', `/api/admin/technicians/${had.id}`, { ...body, kind: '', active: true }) : call(page, 'post', '/api/admin/technicians', { ...body, techNo: TECH.techNo }));
    const technicianId = (await techOf())!.id;
    const slots = await call<BookingSlot[]>(page, 'get', `/api/bookings/slots?kind=technician&date=${tomorrow}&itemId=${itemId}&technicianId=${technicianId}`);
    const booking = await call<{ id: number; bookingNo: string }>(page, 'post', '/api/tech-bookings', {
      clientKey: randomUUID(),
      bookingType: 'store',
      technicianId,
      itemId,
      guestName: 'E2E 先占住预约',
      guestPhone: '13900000597',
      startsAt: slots.filter((s) => s.free > 0).at(-1)!.startsAt,
    });
    const no = booking.bookingNo;
    try {
      const [wang, zhang] = [await nameOf(page), await nameOf(li)];
      for (const p of [page, li]) {
        await p.goto('/crm/tech-bookings');
        await p.getByRole('button', { name: '后一天' }).click();
        await expect(p.getByTestId(`tb-row-${no}`)).toBeVisible();
      }
      await li.getByTestId(`tb-reschedule-${no}`).click();
      const mark = page.getByTestId(`tb-held-${no}`);
      await expect(mark).toHaveText(`${zhang} 正在处理`, SOON);
      await fitsAll(page, async () => expect(mark).toBeVisible());

      // 点到：当场问；先不处理，窗口收起来，那边照旧
      await page.getByTestId(`tb-cancel-${no}`).click();
      const ask = page.getByTestId('record-held');
      await expect(ask).toContainText(zhang);
      await page.getByTestId('record-held-swap').click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(li.getByRole('dialog')).toHaveCount(1);

      // 接手：那边的窗口收起来，写明是谁
      await page.getByTestId(`tb-cancel-${no}`).click();
      await page.getByTestId('record-held-take').click();
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId('tb-action-submit')).toBeVisible();
      await expect(li.getByText(`预约 ${no} 被 ${wang} 接手了`)).toBeVisible(SOON);
      await expect(li.getByRole('dialog')).toHaveCount(0);
      await expect(li.getByTestId(`tb-held-${no}`)).toHaveText(`${wang} 正在处理`, SOON);
      // 关上就放开
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(li.getByTestId(`tb-held-${no}`)).toHaveCount(0, SOON);
    } finally {
      await leave(page, li);
      await page.request.post(`/api/bookings/${booking.id}/change`, { data: { clientKey: randomUUID(), action: 'cancel', reason: 'E2E 收尾' } });
      await page.request.put(`/api/admin/technicians/${technicianId}`, { data: { ...body, kind: '', active: false } });
      await li.context().close();
    }
  });

  test('客诉、会员充值：同一条、同一位会员别处正在处理的当场问；接手以后那边停下', async ({ page, browser }) => {
    await login(page, 'linlan');
    const li = await another(browser, 'zhangjl');
    const guest = await checkin(page, 'E2E 先占住客诉');
    let remarkId = 0;
    try {
      const [wang, zhang] = [await nameOf(page), await nameOf(li)];
      const tags = (await call<{ complaintTags: string[] }>(page, 'get', '/api/frontdesk/guest-rules')).complaintTags;
      await call(page, 'post', `/api/frontdesk/visits/${guest.visitId}/remarks`, { clientKey: randomUUID(), scope: 'single', tag: tags[0], note: 'E2E 先占住：水不够热' });
      const today = (await call<{ today: string }>(page, 'get', '/api/business-day')).today;
      const ledger = await call<{ rows: { remarkId: number; visitId: number }[] }>(page, 'get', `/api/frontdesk/complaints?from=${today}&to=${today}&status=all`);
      remarkId = ledger.rows.find((r) => r.visitId === guest.visitId)!.remarkId;

      for (const p of [li, page]) {
        await p.goto('/crm/complaints');
        await expect(p.getByTestId(`complaint-${remarkId}`)).toBeVisible();
      }
      const start = async (p: Page) => {
        await p.getByTestId(`complaint-${remarkId}`).click();
        await p.keyboard.press('Enter');
      };
      await start(li);
      await expect(li.getByTestId('ask-panel')).toContainText('怎么处理的');
      const mark = page.getByTestId(`complaint-held-${remarkId}`);
      await expect(mark).toHaveText(`${zhang} 正在处理`, SOON);
      await fitsAll(page, async () => expect(mark).toBeVisible());
      await start(page);
      const panel = page.getByTestId('ask-panel');
      await expect(panel).toContainText(zhang);
      await expect(panel).toContainText('先不处理');
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await start(page);
      await panel.getByRole('button', { name: /我来接手/ }).click();
      await expect(panel).toContainText('怎么处理的');
      await expect(li.getByTestId('ask-panel')).toHaveCount(0, SOON);
      await expect(li.getByTestId(`complaint-held-${remarkId}`)).toHaveText(`${wang} 正在处理`, SOON);
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);

      // 会员充值：同一位会员两处一起充，后打开的先问
      const recharge = async (p: Page) => {
        await p.goto('/crm');
        const search = p.getByLabel('搜索会员');
        await search.fill('19900001003');
        const options = p.getByRole('listbox', { name: '会员列表' }).getByRole('option');
        await expect(options).toHaveCount(1);
        await options.first().click();
        await expect(p.locator('main').getByRole('heading', { name: '陈一禾' })).toBeVisible();
        await p.getByRole('button', { name: /^充值(\s|$)/ }).click();
        await expect(p.getByRole('heading', { name: '会员充值' })).toBeVisible();
      };
      await recharge(li);
      await expect(li.getByTestId('record-held')).toHaveCount(0);
      await recharge(page);
      const ask = page.getByTestId('record-held');
      await expect(ask).toContainText(`${zhang}`);
      await expect(ask).toContainText('多的要人工退');
      await fitsAll(page, async () => {
        for (const id of ['record-held-swap', 'record-held-take']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
      });
      await page.getByTestId('record-held-take').click();
      await expect(ask).toHaveCount(0);
      await expect(page.getByRole('heading', { name: '会员充值' })).toBeVisible();
      await expect(li.getByText(`被 ${wang} 接手了`).first()).toBeVisible(SOON);
      await expect(li.getByRole('heading', { name: '会员充值' })).toHaveCount(0);
      // 先不充：收起来
      await li.getByRole('button', { name: /^充值(\s|$)/ }).click();
      await expect(li.getByTestId('record-held')).toContainText(wang);
      await li.getByTestId('record-held-swap').click();
      await expect(li.getByRole('heading', { name: '会员充值' })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: '会员充值' })).toBeVisible();
    } finally {
      await leave(page, li);
      if (remarkId) await page.request.post(`/api/frontdesk/remarks/${remarkId}/remove`, { data: { visitId: guest.visitId, reason: 'E2E 收尾' } });
      await page.request.post(`/api/frontdesk/visits/${guest.visitId}/cancel`, { data: { reason: 'E2E 收尾' } });
      await li.context().close();
    }
  });

  test('后台「撞单统计」：最近七天哪里撞得最多、提前拦下多少；换一段看；四个尺寸放得下', async ({ page }) => {
    await login(page, 'linlan');
    const none = { asked: 0, taken: 0, dodged: 0, late: 0 };
    const week = (from: string, to: string, places: { place: string; counts: typeof none }[], total: typeof none) => ({ from, to, places, total });
    // 次数按固定的一份看页面怎么写；怎么记、怎么加在 tests/desk-conflict-stats.test.ts
    await page.route('**/api/frontdesk/conflict-stats**', (route) =>
      route.fulfill({
        json: {
          since: '2026-12-10',
          weeks: [
            week(
              '2026-12-17',
              '2026-12-23',
              [
                { place: 'room', counts: { asked: 1206, taken: 118, dodged: 342, late: 86 } },
                { place: 'guest', counts: { ...none, asked: 7 } },
              ],
              { asked: 1213, taken: 118, dodged: 342, late: 86 },
            ),
            week('2026-12-10', '2026-12-16', [], none),
            // 页面要的是四周：选哪七天的那一排在 360 宽放得下，要照四个按钮量
            week('2026-12-03', '2026-12-09', [], none),
            week('2026-11-26', '2026-12-02', [], none),
          ],
        },
      }),
    );
    await page.goto('/admin/tags/rules');
    const card = page.getByTestId('conflict-stats');
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByTestId('conflict-stats-total')).toHaveText('提前拦下 1555 次，提交才退回 86 次，95% 不用等到提交才知道');
    await expect(card.getByTestId('conflict-stats-room')).toContainText('1206');
    await fitsAll(page, () => expect(card.getByTestId('conflict-stats-guest')).toBeVisible());
    await card.getByText('12/10–12/16').click();
    await expect(card.getByTestId('conflict-stats-total')).toHaveText('这七天没有撞上的');
    await expect(card.getByTestId('conflict-stats-room')).toHaveCount(0);
  });
});

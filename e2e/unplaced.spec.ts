// 防并发第二期 BK15、BK16、BK17（docs/PENDING_DECISIONS.md「防并发」）：加单被拒绝时说清楚谁刚做了什么，没加上的单一直列在顶上。
//   ① 收银台：店主在别处锁了这张账单，前台加项目被拒绝——写明是谁锁的；提示消失、刷新、换页都还在；「去处理」回到这张手牌；
//      解锁以后加上了自己消失；「不用加了」点掉就没有；
//   ② 点单页：被拒绝时菜篮还在、顶上不重复列；离开点单页才列到顶上，写着是哪几样；「去处理」回来菜篮放回，下了单就没了；
//   ③ 四个尺寸放得下，另一家店的、改坏的不列（合成记录，不进库）；④ 后台关掉就不列。
// 依赖演示数据（店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。自己建的项目、菜、手牌结束时下架、撤销，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import type { DiningAdmin } from '../src/shared/dining';
import type { FrontdeskRules } from '../src/shared/frontdesk';
import { ensureDish, offDish } from './dish-fixture';
import { expectFits } from './fits';
import { loginAndCheckRedirect as login } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const ITEM = { name: '漏单提醒 E2E', category: 'E2E 漏单', price: 4300 } as const;
const INITIALS = 'ldtx';
const DISH = { name: 'E2E漏单凉茶', price: 1700, slot: 'water:手作饮料', category: 'E2E 漏单' } as const;
const STATION = 'E2E 漏单档口';
const STORE = 'yuzu.frontdeskUnplaced.v1';
const DEVICES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 360, height: 800 },
];

async function send<T>(api: APIRequestContext, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await api[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}
async function ownerApi(): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL: BASE });
  await send(api, 'post', '/api/auth/login', { username: 'linlan', password: PASSWORD });
  return api;
}

/** 前台发一张空闲的男宾普通牌 */
async function checkIn(page: Page): Promise<{ tag: string; visitId: number }> {
  type Tag = { code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown };
  const free = (await send<{ tags: Tag[] }>(page.request, 'get', '/api/frontdesk/board')).tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)
    .map((t) => t.code)
    .sort();
  const tag = free[Math.floor((free.length * 2) / 5)]!;
  expect(tag, '有空闲的男宾普通柜').toBeTruthy();
  const types = await send<{ id: number; isDefault: boolean; active: boolean }[]>(page.request, 'get', '/api/frontdesk/ticket-types');
  const ticket = types.find((t) => t.isDefault && t.active);
  const made = await send<{ visits: { id: number }[] }>(page.request, 'post', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 漏单提醒', ...(ticket ? { ticketTypeId: ticket.id } : {}) }],
  });
  return { tag, visitId: made.visits[0]!.id };
}
async function cleanUp(owner: APIRequestContext, visitId: number) {
  await owner.post('/api/frontdesk/visits/bill-unlock', { data: { clientKey: randomUUID(), visitIds: [visitId], reason: 'E2E：收尾' } });
  const v = await owner.get(`/api/frontdesk/visits/${visitId}`);
  const left = v.ok() ? ((await v.json()) as { lines: { id: number; status: string }[] }).lines.filter((l) => l.status === 'active') : [];
  for (const l of left) await owner.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：收尾' } });
  await owner.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：漏单提醒收尾' } });
}
const countOf = async (page: Page, visitId: number, name: string) =>
  (await send<{ lines: { name: string; status: string }[] }>(page.request, 'get', `/api/frontdesk/visits/${visitId}`)).lines.filter((l) => l.name === name && l.status === 'active').length;

test.describe('没加上的单（防并发 BK15–BK17）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会发牌、加项目，只在门店电脑尺寸执行一次');
  test.setTimeout(120_000);

  let owner: APIRequestContext;
  let ownerName = '';
  let diningWasOff = false;
  test.beforeAll(async () => {
    owner = await ownerApi();
    ownerName = (await send<{ staff: { displayName: string } }>(owner, 'get', '/api/auth/me')).staff.displayName;
    diningWasOff = !(await send<DiningAdmin>(owner, 'get', '/api/admin/dining')).rules.enabled;
    if (diningWasOff) await send(owner, 'put', '/api/admin/dining/rules', { enabled: true });
  });
  test.afterAll(async () => {
    if (diningWasOff) await owner.put('/api/admin/dining/rules', { data: { enabled: false } });
    await owner.dispose();
  });
  const lock = (visitId: number) => send(owner, 'post', '/api/frontdesk/visits/bill-lock', { clientKey: randomUUID(), visitIds: [visitId] });
  const unlock = (visitId: number) => send(owner, 'post', '/api/frontdesk/visits/bill-unlock', { clientKey: randomUUID(), visitIds: [visitId], reason: 'E2E：客人加点' });

  test('收银台：写明谁锁了单，一直列着；去处理回到这张手牌，加上了自己没；不用加了点掉', async ({ page }) => {
    let itemId = 0;
    let visitId = 0;
    try {
      type Items = { items: { id: number; name: string }[] };
      const old = (await send<Items>(owner, 'get', '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name);
      const saved = old ? await send<Items>(owner, 'put', `/api/items/${old.id}`, { ...ITEM, active: true }) : await send<Items>(owner, 'post', '/api/items', ITEM);
      itemId = saved.items.find((i) => i.name === ITEM.name)!.id;
      await login(page, 'xiaozhou');
      const guest = await checkIn(page);
      visitId = guest.visitId;
      const { tag } = guest;

      await page.goto('/crm/cashier');
      await expect(page.getByTestId('desk-stats')).toBeVisible();
      await page.keyboard.type(tag, { delay: 120 });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('bill-tag')).toHaveText(tag);
      const banner = page.getByTestId('unplaced-banner');
      const row = page.getByTestId('unplaced-row');
      /** 敲好项目名，点下去之前先在别处做一件事 */
      const add = async (meanwhile?: () => Promise<unknown>) => {
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.type(INITIALS, { delay: 120 });
        const match = page.getByTestId('item-matches').getByRole('button').filter({ hasText: ITEM.name }).first();
        await expect(match).toBeVisible();
        await meanwhile?.();
        await match.click();
      };
      await expect(banner).toHaveCount(0);
      await add(() => lock(visitId));
      const why = `${ownerName}刚锁了手牌 ${tag} 的账单（客人核对过预打单），这次没有加上；要加先在收银台解锁`;
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(why);
      await expect(row).toContainText(ITEM.name);
      expect(await countOf(page, visitId, ITEM.name)).toBe(0);

      // 刷新、换到别的页都还在
      await page.reload();
      await expect(row).toContainText(why);
      await page.goto('/crm/dining/order');
      await expect(row).toContainText(tag);
      await page.getByTestId('unplaced-open').click();
      await expect(page).toHaveURL(/\/crm\/cashier/);
      await expect(page.getByTestId('bill-tag')).toHaveText(tag);
      await expect(row).toHaveCount(1);

      // 解锁以后再加：加上了自己没
      await unlock(visitId);
      await page.reload();
      await page.getByTestId('unplaced-open').click();
      await expect(page.getByTestId('bill-tag')).toHaveText(tag);
      await add();
      await expect.poll(() => countOf(page, visitId, ITEM.name)).toBe(1);
      await expect(banner).toHaveCount(0);

      // 不用加了：点掉，刷新也不再列
      await page.keyboard.press('Escape');
      await add(() => lock(visitId));
      await expect(row).toHaveCount(1);
      await page.getByTestId('unplaced-drop').click();
      await expect(banner).toHaveCount(0);
      await expect(page.getByText('不再提醒这一笔')).toBeVisible();
      await page.reload();
      await expect(page.getByTestId('desk-stats')).toBeVisible();
      await expect(banner).toHaveCount(0);
      expect(await countOf(page, visitId, ITEM.name)).toBe(1);
    } finally {
      if (visitId) await cleanUp(owner, visitId);
      if (itemId) await owner.put(`/api/items/${itemId}`, { data: { ...ITEM, active: false } });
    }
  });

  test('点单页：被拒绝菜篮还在；离开才列到顶上，去处理回来菜篮放回，下了单就没了', async ({ page }) => {
    type Stations = { stations: { id: number; name: string; active: boolean }[] };
    let dishId = 0;
    let stationId = 0;
    let visitId = 0;
    try {
      const find = async () => (await send<Stations>(owner, 'get', '/api/admin/dining')).stations.find((s) => s.name === STATION)?.id;
      const body = { name: STATION, sortOrder: 98, active: true };
      const old = await find();
      await (old ? send(owner, 'put', `/api/admin/dining/stations/${old}`, body) : send(owner, 'post', '/api/admin/dining/stations', body));
      stationId = (await find())!;
      dishId = await ensureDish(owner, { ...DISH, stationId });
      await login(page, 'xiaozhou');
      const guest = await checkIn(page);
      visitId = guest.visitId;

      await page.goto(`/crm/dining/order?tag=${guest.tag}`);
      await expect(page.getByTestId('order-target')).toContainText(guest.tag);
      const input = page.getByTestId('order-input');
      const lines = page.getByTestId('order-lines');
      await input.fill('E2E漏单凉茶');
      await input.press('Enter');
      await expect(lines).toContainText(DISH.name);
      await lock(visitId);
      await page.getByTestId('order-go').click();
      const banner = page.getByTestId('unplaced-banner');
      await expect(page.getByTestId('order-desk').getByText(`${ownerName}刚锁了手牌 ${guest.tag} 的账单`)).toBeVisible();
      // 菜还在，页面自己写着；顶上不重复列
      await expect(lines).toContainText(DISH.name);
      await expect(banner).toHaveCount(0);

      // 从侧栏离开点单页：列到顶上，写着是哪几样
      await page.goto('/crm/cashier');
      await expect(page.getByTestId('unplaced-row')).toContainText(`${DISH.name} ×1`);
      await page.getByTestId('unplaced-open').click();
      await expect(page).toHaveURL(/\/crm\/dining\/order/);
      await expect(page.getByTestId('order-target')).toContainText(guest.tag);
      await expect(lines).toContainText(DISH.name);
      await expect(banner).toHaveCount(0);

      await unlock(visitId);
      await page.getByTestId('order-go').click();
      await expect.poll(() => countOf(page, visitId, DISH.name)).toBe(1);
      await expect(lines).not.toContainText(DISH.name);
      await page.goto('/crm/cashier');
      await expect(page.getByTestId('desk-stats')).toBeVisible();
      await expect(banner).toHaveCount(0);
    } finally {
      if (visitId) await cleanUp(owner, visitId);
      if (dishId) await offDish(owner, dishId);
      if (stationId) await owner.put(`/api/admin/dining/stations/${stationId}`, { data: { name: STATION, sortOrder: 98, active: false } });
    }
  });

  /** 合成的几条（不进库） */
  const seed = async (page: Page) => {
    const storeId = (await send<{ store: { id: number } }>(page.request, 'get', '/api/auth/me')).store.id;
    const one = (n: number, more: object = {}) => ({
      key: `e2e-${n}`,
      storeId,
      target: `v99000${n}`,
      wants: { i1: 1 },
      href: '/crm/cashier',
      tagCodes: [`A99${n}`],
      summary: `点单 ${n} 份`,
      detail: `名字特别特别长的手打柠檬茶 ×${n}、名字特别特别长的水果拼盘 ×2、葱油拌面 ×1`,
      amount: 128800 * n,
      message: `名字特别长的收银员小王刚给手牌 A99${n} 结了账，这次没有加上`,
      staffName: '名字特别长的收银员小李',
      at: new Date().toISOString(),
      ...more,
    });
    const all = [one(1), one(2), one(3), one(4), one(5, { storeId: storeId + 1 }), one(6, { href: 'https://example.com/' })];
    await page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [STORE, JSON.stringify(all)]);
    await page.reload();
  };

  test('四个尺寸放得下：列两笔、其余写还有几笔；另一家店的、改坏的不列；大屏上不列', async ({ page }) => {
    await login(page, 'xiaozhou');
    await page.goto('/crm/cashier');
    await seed(page);
    const row = page.getByTestId('unplaced-row');
    await expect(row).toHaveCount(2);
    await expect(row.first()).toContainText('A994'); // 最近的在前
    const more = page.getByTestId('unplaced-banner').getByText(/^还有 \d 笔没加上/);
    for (const path of ['/crm/cashier', '/crm/dining/order']) {
      await page.goto(path);
      for (const size of DEVICES) {
        await page.setViewportSize(size);
        // 手持机上只列最近的一笔
        const wide = size.width >= 768;
        await expect(row.filter({ visible: true })).toHaveCount(wide ? 2 : 1);
        await expect(more.filter({ visible: true })).toContainText(wide ? '还有 2 笔' : '还有 3 笔');
        await expectFits(page);
        for (const id of ['unplaced-open', 'unplaced-drop']) await expect(page.getByTestId(id).first()).toBeInViewport({ ratio: 1 });
      }
    }
    await page.setViewportSize(DEVICES[0]!);
    // 大屏客人看得到，不列
    await page.goto('/crm/announcer');
    await expect(page.getByTestId('screens-desk')).toBeVisible();
    await expect(page.getByTestId('unplaced-banner')).toHaveCount(0);
    await page.goto('/crm/cashier');
    await expect(row).toHaveCount(2);
    for (let n = 4; n > 0; n--) await page.getByTestId('unplaced-drop').first().click();
    await expect(page.getByTestId('unplaced-banner')).toHaveCount(0);
  });

  test('后台「前台规则」关掉就不列', async ({ page }) => {
    await login(page, 'linlan');
    const rules = async () => (await send<FrontdeskRules>(owner, 'get', '/api/frontdesk/rules')).unplacedReminder;
    const before = await rules();
    try {
      await page.goto('/crm/cashier');
      await seed(page);
      await expect(page.getByTestId('unplaced-row')).toHaveCount(2);
      await page.goto('/admin/tags/rules');
      const save = page.getByTestId('cashier-rules-save');
      const box = page.getByTestId('rules-unplaced-on');
      await expect(save).toBeEnabled();
      await expect(box).toBeChecked({ checked: before });
      await box.setChecked(false);
      await save.click();
      await expect.poll(rules).toBe(false);
      await page.goto('/crm/cashier');
      await expect(page.getByTestId('desk-stats')).toBeVisible();
      await expect(page.getByTestId('unplaced-banner')).toHaveCount(0);
    } finally {
      await send(owner, 'put', '/api/frontdesk/rules', { unplacedReminder: before });
    }
    expect(await rules()).toBe(before);
  });
});

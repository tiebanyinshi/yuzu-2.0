// 8.0.8 前台整改的浏览器验收（docs/FRONTDESK_V808.md）：
//   · 餐饮（A05、B02、B06）：桌台点单下架时点单页只有手牌；服务员退小额的菜写原因直接退，大额的请值班经理当场授权（弹窗里看得到菜名、金额与原因）
//     → 「退菜记录」写明怎么批的 →「台账」按分类筛；
//   · 后台新建项目（A01）：名称或分类含「护理」默认「需要技师」，手动改过的按选的保存（拦下保存请求，不写演示库）。
// 8.3.23 起旧版房态、钟房删了（店主 2026-12-03 QM9、QM10）：旧版客房改房态框（B04、B07）、旧版钟房停牌对话框（B01）那两条随之删掉——
//   新版房态的客房改房态与撤回在 frontline-rooms.spec.ts（R-19），新版钟房停牌等的「结果待确认」在 frontline-clockroom.spec.ts（C-8），
//   服务端规则见 tests/rooms-808.test.ts、tests/clockroom-808.test.ts。
// 8.3.23 起旧版收银台删了（店主 2026-12-03 QM9）：从旧版补单台「交给钟房派钟」的那一条随之删掉（服务端规则见 tests/clockroom-808.test.ts）。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan、前台 xiaozhou、值班经理 zhangjl，密码 yuzu2026。
// 专用项目、技师、房型、房间（E2E 808 开头）留着下次沿用；开始时收掉上次中断留下的，结束时把技师、餐饮、客房功能恢复关闭，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { ClockroomBoard } from '../src/shared/clockroom';
import type { DiningAdmin } from '../src/shared/dining';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function relogin(page: Page, username: string) {
  await page.request.post('/api/auth/logout');
  await login(page, username);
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

interface BoardTag {
  code: string;
  zone: 'male' | 'female';
  kind: 'normal' | 'vip';
  active: boolean;
  locked: boolean;
  visit: { id: number } | null;
}

/** 前台接待一位客人（接口办理，按默认票种），返回手牌与来访 */
async function checkinGuest(page: Page, zone: 'male' | 'female', label: string) {
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const tag = board.tags
    .filter((t) => t.zone === zone && t.kind === 'normal' && t.active && !t.locked && !t.visit)
    .map((t) => t.code)
    .reverse()[0]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone, guestLabel: label }] });
  const visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;
  return { tag, visitId };
}

/** 收掉一位客人（店主）：钟单退钟、作废有效明细后撤销来访；已离店的不动 */
async function clearVisit(page: Page, visitId: number, reason: string) {
  const clock = await page.request.get('/api/clockroom');
  if (clock.ok()) {
    for (const s of ((await clock.json()) as ClockroomBoard).sessions.filter((x) => x.visitId === visitId)) {
      await send(page, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason });
    }
  }
  const v = await getJson<{ status: string; lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${visitId}`);
  if (v.status !== 'open') return;
  for (const l of v.lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason });
  await send(page, 'post', `/api/frontdesk/visits/${visitId}/cancel`, { reason });
}

/** 还开着的、带这个标签的客人（上一轮中断留下的）都收掉 */
async function clearGuests(page: Page, label: string) {
  const board = await getJson<{ tags: { visit: { id: number; guestLabel: string } | null }[] }>(page, '/api/frontdesk/board');
  for (const t of board.tags.filter((x) => x.visit?.guestLabel === label)) await clearVisit(page, t.visit!.id, 'E2E：收掉上次留下的');
}

async function ensureItem(page: Page, body: { name: string; category: string; price: number }) {
  type Items = { items: { id: number; name: string; active: boolean }[] };
  let item = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === body.name);
  if (!item || !item.active) {
    await (item ? send(page, 'put', `/api/items/${item.id}`, { ...body, active: true }) : send(page, 'post', '/api/items', body));
    item = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === body.name)!;
  }
  return item.id;
}

test.describe('8.0.8 前台整改', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改规则的流程只在门店电脑尺寸执行一次');
  test.setTimeout(240_000);

  test('餐饮：桌台点单下架只剩手牌；小额直接退、大额请值班经理当场授权；退菜记录写明怎么批的；台账按分类筛（A05、B02、B06）', async ({ page }) => {
    const JUICE = { name: 'E2E 808 鲜榨橙汁', category: 'E2E 808 饮品', price: 2800 };
    const SEAFOOD = { name: 'E2E 808 海鲜拼盘', category: 'E2E 808 热菜', price: 16800 };
    const STATION = 'E2E 808 厨房';
    const LABEL = 'E2E 808 点单客人';
    await login(page, 'linlan');
    // 收尾恢复成开始时的样子：同一组里排在后面的用例（如 frontdesk-v8223 的点单页）要餐饮开着
    const { enabled, trackServed, warnMinutes, tablesEnabled, voidFreeCents } = (await getJson<DiningAdmin>(page, '/api/admin/dining')).rules;
    try {
      const juiceId = await ensureItem(page, JUICE);
      const seafoodId = await ensureItem(page, SEAFOOD);
      let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
      const st = admin.stations.find((s) => s.name === STATION);
      if (!st) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name: STATION });
      else if (!st.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: STATION, sortOrder: st.sortOrder, active: true });
      const stationId = admin.stations.find((s) => s.name === STATION)!.id;
      // 8.1.7：台账按点单分类筛——果汁归果吧、海鲜归餐厅 · 餐饮
      await send(page, 'put', '/api/admin/dining/items', {
        items: [
          { id: juiceId, stationId, slot: 'fruit' },
          { id: seafoodId, stationId, slot: 'restaurant:餐饮' },
        ],
      });
      await send(page, 'put', '/api/admin/dining/rules', { enabled: true, trackServed: true, warnMinutes: 15, tablesEnabled: false, voidFreeCents: 5000 });
      await clearGuests(page, LABEL);
      // 店主替客人点了两道（不是服务员自己点的，服务员不能按「本人 15 分钟内」退）
      const guest = await checkinGuest(page, 'male', LABEL);
      await send(page, 'post', '/api/dining/orders', {
        clientKey: randomUUID(),
        visitId: guest.visitId,
        lines: [
          { itemId: juiceId, quantity: 1 },
          { itemId: seafoodId, quantity: 1 },
        ],
        expectedTotal: JUICE.price + SEAFOOD.price,
      });
      await relogin(page, 'xiaozhou');

      // ① 点单页：桌台点单下架，只有手牌下单
      await page.goto('/crm/dining/order');
      await expect(page.getByTestId('dining-tag-only')).toBeVisible();
      await page.getByTestId('dining-tag').fill(guest.tag);
      await page.getByTestId('dining-find').click();
      await expect(page.getByTestId('dining-guest')).toContainText(LABEL);
      const pending = page.getByTestId('dining-pending');

      // ② ¥28 的果汁：小额，写原因直接退
      await pending.getByTestId(`dining-pending-${JUICE.name}`).getByRole('button', { name: '退菜' }).click();
      const v1 = page.getByRole('dialog').filter({ hasText: `退菜 · ${JUICE.name}` });
      await expect(v1.getByTestId('dish-void-tier')).toContainText('小额');
      await v1.locator('#reason-text').fill('E2E 客人点错了');
      // 8.1.15（块 B2）：退菜时选责任岗位
      await v1.getByTestId('dish-void-blame-waiter').click();
      await v1.getByTestId('dish-void-confirm').click();
      await expect(page.getByText(`${JUICE.name} 已退`)).toBeVisible();

      // ③ ¥168 的海鲜：要值班经理当场授权，授权弹窗里看得到菜名、金额与原因
      await pending.getByTestId(`dining-pending-${SEAFOOD.name}`).getByRole('button', { name: '退菜' }).click();
      const v2 = page.getByRole('dialog').filter({ hasText: `退菜 · ${SEAFOOD.name}` });
      await expect(v2.getByTestId('dish-void-tier')).toContainText('请值班经理及以上当场授权');
      await expect(v2.getByTestId('dish-void-confirm')).toHaveCount(0);
      await v2.locator('#reason-text').fill('E2E 等太久不要了');
      await v2.getByTestId('dish-void-blame-kitchen').click();
      await v2.getByTestId('dish-void-authorize').click();
      const auth = page.getByRole('dialog').filter({ hasText: '当场授权 · 退菜（超过小额上限）' });
      await expect(auth).toContainText(SEAFOOD.name);
      await expect(auth).toContainText('金额 ¥168.00');
      await expect(auth).toContainText('原因：E2E 等太久不要了');
      await auth.getByLabel('授权人手机号').fill('zhangjl');
      await auth.getByLabel('授权人密码').fill(PASSWORD);
      await auth.getByTestId('authorize-submit').click();
      await expect(page.getByText(`${SEAFOOD.name} 已退`)).toBeVisible();
      await expect(pending.locator(`[data-testid="dining-pending-${SEAFOOD.name}"]`)).toHaveCount(0);

      // ③b 改单：服务端已经退掉、回复丢了（Codex 审查 b4a83d9）——再点一次就完成，菜放回购物车，不会卡在「已作废」
      await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId: guest.visitId, lines: [{ itemId: juiceId, quantity: 1 }], expectedTotal: JUICE.price });
      await page.getByTestId('dining-find').click();
      const again = pending.getByTestId(`dining-pending-${JUICE.name}`);
      await again.getByRole('button', { name: '改', exact: true }).click();
      const v3 = page.getByRole('dialog').filter({ hasText: `改单 · ${JUICE.name}` });
      await v3.getByTestId('dish-void-blame-guest').click();
      await page.route(
        '**/api/frontdesk/lines/*/void',
        async (route) => {
          await route.fetch();
          await route.abort('failed');
        },
        { times: 1 },
      );
      await v3.getByTestId('dish-void-confirm').click();
      await expect(v3).toContainText('可能已经生效');
      await v3.getByTestId('dish-void-confirm').click();
      await expect(page.getByText(`${JUICE.name} 已退，放回了购物车`)).toBeVisible();
      await expect(page.getByTestId('dining-cart')).toContainText(JUICE.name);

      // ④ 退菜（8.1.15 起在台账里按「退菜」看）：两条，分别是「小额直接退」「当场授权（张经理）」
      //    （8.1.37：台账按部门收窄，店员看不到，换店主看）
      await relogin(page, 'linlan');
      await page.goto('/crm/dining/ledger');
      await page.getByTestId('dining-ledger-type').getByRole('radio', { name: '退菜' }).click();
      const voids = page.getByTestId('dining-ledger');
      await expect(voids.locator('tr').filter({ hasText: JUICE.name }).first()).toContainText('小额直接退');
      await expect(voids.locator('tr').filter({ hasText: SEAFOOD.name }).first()).toContainText('当场授权（');
      await expect(voids.locator('tr').filter({ hasText: SEAFOOD.name }).first()).toContainText('E2E 等太久不要了');

      // ⑤ 台账：只看果吧（8.1.7 起按点单分类筛），退了的标「已退」；导出与页面同样的条件、最后一行是合计
      await page.goto('/crm/dining/ledger');
      const ledger = page.getByTestId('dining-ledger');
      await ledger.getByTestId('dining-ledger-outlet-fruit').click();
      await expect(ledger.locator('tbody tr').filter({ hasText: JUICE.name }).first()).toContainText('已退');
      await expect(ledger.locator('tbody tr').filter({ hasText: SEAFOOD.name })).toHaveCount(0);
      const today = (await getJson<{ today: string }>(page, '/api/business-day')).today;
      const csv = await page.request.get(`/api/dining/ledger/export?from=${today}&to=${today}&status=all&outlet=fruit`);
      expect(csv.ok()).toBe(true);
      const rows = (await csv.text()).replace(/^﻿/, '').trim().split(/\r?\n/);
      expect(rows[0]).toContain('价目分类');
      expect(rows.at(-1)!.startsWith('合计')).toBe(true);
      expect(rows.some((r) => r.includes(JUICE.name) && r.includes(JUICE.category))).toBe(true);
      expect(rows.slice(1, -1).every((r) => r.includes('果吧') && !r.includes(SEAFOOD.name))).toBe(true);

      await relogin(page, 'linlan');
      await clearVisit(page, guest.visitId, 'E2E：收尾');
    } finally {
      await page.request.post('/api/auth/logout');
      await login(page, 'linlan');
      const res = await page.request.put('/api/admin/dining/rules', { data: { enabled, trackServed, warnMinutes, tablesEnabled, voidFreeCents } });
      expect(res.ok(), await res.text()).toBe(true);
    }
  });

  test('后台新建项目：名称或分类含「护理」默认「需要技师」，手动改成「不需要」照样按选的保存（A01，Codex 审查 f14210c）', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/admin/catalog');
    // 只核对表单发出去的内容：拦下保存请求，不往演示库里写
    const sent: { name: string; technicianRequired: boolean }[] = [];
    await page.route('**/api/items', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      sent.push(route.request().postDataJSON() as { name: string; technicianRequired: boolean });
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'E2E_STOP', message: '浏览器用例拦下，不保存' } }) });
    });
    await page.getByRole('button', { name: '新增项目' }).click();
    const dialog = page.getByRole('dialog');
    const needs = dialog.getByRole('radiogroup', { name: '需要技师' });
    // 名称还没写：默认不需要
    await expect(needs.getByRole('radio', { name: '不需要' })).toHaveAttribute('aria-checked', 'true');
    await dialog.locator('#c-name').fill('E2E 808 头部护理');
    await expect(needs.getByRole('radio', { name: '需要技师' })).toHaveAttribute('aria-checked', 'true');
    await expect(dialog).toContainText('名称或分类含「护理」，默认需要技师');
    await dialog.getByLabel('标准价').fill('128');
    await dialog.getByTestId('item-save').click();
    await expect(dialog).toContainText('浏览器用例拦下，不保存');
    expect(sent.at(-1)).toMatchObject({ name: 'E2E 808 头部护理', technicianRequired: true });
    // 手动改成「不需要」：照选的发出去，改名也不再跟着变
    await needs.getByRole('radio', { name: '不需要' }).click();
    await dialog.locator('#c-name').fill('E2E 808 足部护理');
    await expect(needs.getByRole('radio', { name: '不需要' })).toHaveAttribute('aria-checked', 'true');
    await dialog.getByTestId('item-save').click();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent.at(-1)).toMatchObject({ name: 'E2E 808 足部护理', technicianRequired: false });
    await page.unroute('**/api/items');
  });
});

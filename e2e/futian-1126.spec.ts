// 福田店整改（2026-11-26《福田店餐饮与房态中心整改需求文档》，docs/FUTIAN_1126.md）浏览器验收：
//   批次 1：CY-03 点单页右侧边栏能滚、「下单」一直看得到；CY-02（已点菜品）在 e2e/dining.spec.ts 里核对（那条用例自己建档口与菜）。
//   批次 2：后台房态中心规则（撤房时限改了看板跟着变）；CY-01 同组汇总。
// 8.3.23 起旧版房态删了（店主 2026-12-03 QM9、QM10）：在旧版房态上做的那几条（FT-01 至 FT-19 的页面部分）随之删掉——
//   新版房态的输编号即选、括单、换技师、撤房、补单、留宿、大厅开单、加项目、零售与点餐、右键改房态在 frontline-rooms.spec.ts；
//   时限、房费、同类型换房、业绩归属、括单、补单、留宿确认单、康美部只看房态、分区与大厅开单、虫洞的服务端规则在 tests/futian-1126.test.ts。
// 只在独立演示库跑，数据自己备、可以重复跑。账号：店主 linlan，密码 yuzu2026。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { DiningAdmin } from '../src/shared/dining';
import type { BoardTag } from '../src/shared/frontdesk';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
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

/** CY-03 用的 8 道菜（都在一个水吧档口上，直接能点） */
const DRINKS = Array.from({ length: 8 }, (_, i) => ({ name: `E2E 福田饮品 ${i + 1}`, category: 'E2E 福田', price: 1000 + i * 100 }));
const DRINK_STATION = 'E2E 福田水吧';

/** 店主：建好 8 道饮品并挂在水吧档口上，开启餐饮（结束时关回去） */
async function ensureDrinks(page: Page) {
  const items = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
  for (const d of DRINKS) {
    const old = items.find((i) => i.name === d.name);
    if (!old) await send(page, 'post', '/api/items', d);
    else if (!old.active) await send(page, 'put', `/api/items/${old.id}`, { ...d, active: true });
  }
  let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  const st = admin.stations.find((x) => x.name === DRINK_STATION);
  if (!st) admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name: DRINK_STATION });
  else if (!st.active) admin = await send<DiningAdmin>(page, 'put', `/api/admin/dining/stations/${st.id}`, { name: DRINK_STATION, sortOrder: st.sortOrder, active: true });
  const stationId = admin.stations.find((x) => x.name === DRINK_STATION)!.id;
  await send(page, 'put', '/api/admin/dining/items', { items: DRINKS.map((d) => ({ id: admin.items.find((i) => i.name === d.name)!.id, stationId, slot: 'water:手作饮料' })) });
  await send(page, 'put', '/api/admin/dining/rules', { enabled: true });
}

/** 前台接待（接口办理）；backdateHours：按纸质单补录成几小时前入场的（补单要补在入场以后） */
async function checkin(page: Page, labels: string[], backdateHours = 0) {
  const board = await getJson<{ tags: (BoardTag & { id: number })[] }>(page, '/api/frontdesk/board');
  const tags = board.tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit)
    .reverse()
    .slice(0, labels.length);
  await send(page, 'post', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: labels.map((guestLabel, i) => ({ tagCode: tags[i]!.code, zone: 'male', guestLabel })),
    ...(backdateHours ? { backfill: { slipNo: 'E2E-FT', at: new Date(Date.now() - backdateHours * 3_600_000).toISOString() } } : {}),
  });
  const after = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  return tags.map((t) => ({ tag: t.code, visitId: after.tags.find((x) => x.code === t.code)!.visit!.id }));
}

test.describe('福田店整改 2026-11-26', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会写数据的流程只在门店电脑尺寸执行一次');
  test.setTimeout(180_000);

  test('批次 1：CY-03 点单页选了很多菜，侧边栏能往下翻、「下单」一直在屏幕里', async ({ page }) => {
    await login(page, 'linlan');
    await ensureDrinks(page);
    const board = await getJson<{ tags: (BoardTag & { id: number })[] }>(page, '/api/frontdesk/board');
    const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!.code;
    await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', guestLabel: 'E2E 福田点单' }] });
    await page.goto('/crm/dining');
    await page.getByTestId('dining-tag').fill(tag);
    await page.getByTestId('dining-find').click();
    await expect(page.getByTestId('dining-guest')).toContainText('E2E 福田点单');
    await page.getByTestId('dining-outlet-water').click();
    for (const d of DRINKS) await page.getByTestId(`dining-dish-${d.name}`).click();
    const added = await page.locator('[data-testid^="dining-line-"]').count();
    expect(added).toBe(DRINKS.length);
    const submit = page.getByTestId('dining-submit');
    const inView = async () => {
      const b = await submit.boundingBox();
      const vh = page.viewportSize()!.height;
      return !!b && b.y >= 0 && b.y + b.height <= vh;
    };
    expect(await inView(), '选了很多菜，「下单」照样在屏幕里').toBe(true);
    // 侧边栏自己能滚到底（最后一行菜看得到）
    const sidebar = page.getByTestId('dining-sidebar');
    expect(await sidebar.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto');
    await page.locator('[data-testid^="dining-line-"]').last().scrollIntoViewIfNeeded();
    await expect(page.locator('[data-testid^="dining-line-"]').last()).toBeInViewport();
    expect(await inView(), '翻到最后一行，「下单」照样在屏幕里').toBe(true);
    await page.getByTestId('dining-cart-clear').click();
    await send(page, 'put', '/api/admin/dining/rules', { enabled: false });
  });

  test('批次 2：后台规则——撤房时限改了，房态中心看板跟着变', async ({ page }) => {
    await login(page, 'linlan');

    // 后台「房态中心规则」：默认 15 分钟；改成 20 保存，房态中心看板跟着变；再改回 15
    await page.goto('/admin/spaces/room-categories');
    const rulesCard = page.getByTestId('room-center-rules');
    await expect(rulesCard).toBeVisible();
    await expect(rulesCard.getByTestId('rc-rule-revokeMinutes')).toHaveValue('15');
    await rulesCard.getByTestId('rc-rule-revokeMinutes').fill('20');
    await rulesCard.getByTestId('rc-rules-save').click();
    await expect(page.getByText('房态中心规则已保存')).toBeVisible();
    expect((await getJson<RoomCenterBoard>(page, '/api/room-center')).limits.revokeMinutes).toBe(20);
    await rulesCard.getByTestId('rc-rule-revokeMinutes').fill('15');
    await rulesCard.getByTestId('rc-rules-save').click();
    await expect.poll(async () => (await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules')).revokeMinutes).toBe(15);
  });

  test('批次 2：CY-01 同组客人的点单一屏汇总（单价、份数、合计）', async ({ page }) => {
    await login(page, 'linlan');
    await ensureDrinks(page);
    const [a, b] = await checkin(page, ['E2E 同组甲', 'E2E 同组乙']);
    const menu = (await getJson<{ items: { id: number; name: string; price: number }[] }>(page, '/api/catalog')).items;
    const d1 = menu.find((i) => i.name === DRINKS[0]!.name)!;
    await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId: a!.visitId, lines: [{ itemId: d1.id, quantity: 2 }], expectedTotal: d1.price * 2 });
    await send(page, 'post', '/api/dining/orders', { clientKey: randomUUID(), visitId: b!.visitId, lines: [{ itemId: d1.id, quantity: 1 }], expectedTotal: d1.price });
    await page.goto('/crm/dining');
    await page.getByTestId('dining-tag').fill(a!.tag);
    await page.getByTestId('dining-find').click();
    await expect(page.getByTestId('dining-guest')).toContainText('E2E 同组甲');
    await page.getByTestId('dining-group-open').click();
    const grp = page.getByTestId('dining-group');
    await expect(grp.getByTestId(`dining-group-${a!.tag}`)).toContainText('×2');
    await expect(grp.getByTestId(`dining-group-${b!.tag}`)).toContainText('×1');
    await expect(grp.getByTestId('dining-group-total')).toContainText('3');
    await expect(grp.getByTestId('dining-group-total')).toContainText(((d1.price * 3) / 100).toFixed(2));
    await page.keyboard.press('Escape');
    await send(page, 'put', '/api/admin/dining/rules', { enabled: false });
  });
});

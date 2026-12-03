// 8.2.33 发卡台 / 收银台布局主次（docs/V8233_DESK_LAYOUT.md；店主 2026-11-29）：页头一行、工具图标化、导航只留图标；
// 收银台只留牌号框、在店清单收进抽屉、项目操作作用在点选的明细上、补单台（餐饮不出厨房单）。
// 依赖 seed-demo、seed-frontdesk-demo（仅独立演示库）；账号店主 linlan，密码 yuzu2026。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

test('两个台的页头一行、工具是图标（停上去出全名）、导航只留图标；1280×800 不横向滚动', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== '门店电脑', '只读，门店电脑尺寸执行一次');
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, 'linlan');
  for (const [url, title] of [
    ['/crm/frontdesk-old', '发卡台'],
    ['/crm/cashier-old', '收银台'],
  ] as const) {
    await page.goto(url);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    const header = page.getByTestId('page-header');
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(56);
    await expect(page.getByTestId('business-day')).toBeVisible();
    // 工具图标：读屏名是原来的按钮文字，停上去出提示
    const find = page.getByTestId('desk-tools').getByRole('button', { name: '找客人' });
    await find.hover();
    await expect(page.getByTestId('tip')).toHaveText('找客人');
    // 导航只留图标：名字在读屏里、悬浮提示里
    await expect(page.getByTestId('store-rail')).toHaveAttribute('data-icon-only', 'true');
    expect((await page.getByTestId('store-rail').boundingBox())!.width).toBeLessThanOrEqual(64);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  // 别的页面导航照旧
  await page.goto('/crm');
  await expect(page.getByTestId('store-rail')).not.toHaveAttribute('data-icon-only', 'true');
});

test('收银台：牌号框打开账单；在店清单在抽屉里；点选明细再改价；补单台挂的菜不进厨房', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== '门店电脑', '会登记单据，只在门店电脑尺寸执行一次');
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, 'linlan');
  const board = (await (await page.request.get('/api/frontdesk/board')).json()) as {
    tags: { code: string; zone: string; active: boolean; locked: boolean; serviceStatus: string; kind: string; visit: unknown }[];
  };
  const free = board.tags.find((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit)!;
  const checkin = await page.request.post('/api/frontdesk/checkins', { data: { clientKey: randomUUID(), guests: [{ tagCode: free.code, zone: 'male', guestLabel: 'E2E 布局' }] } });
  expect(checkin.ok(), await checkin.text()).toBe(true);
  const visitId = ((await checkin.json()) as { visits: { id: number }[] }).visits[0]!.id;
  try {
    await page.goto('/crm/cashier-old');
    await expect(page.getByTestId('cashier-empty')).toBeVisible();
    // 在店清单在抽屉里，点一行打开账单
    await page.getByTestId('open-queue').click();
    await page.getByTestId(`queue-${free.code}`).click();
    await expect(page.getByRole('dialog', { name: '在店清单' })).toHaveCount(0);
    const panel = page.getByTestId('bill-panel');
    await expect(panel.getByTestId('bill-tag')).toHaveText(free.code);
    // 补单台：整块换掉账单，挂一个项目
    await panel.getByTestId('action-add').click();
    const desk = page.getByTestId('supplement-desk');
    await expect(desk).toBeVisible();
    await desk.getByTestId('item-搓背').click();
    await desk.getByTestId('add-items-submit').click();
    await expect(desk).toHaveCount(0);
    await expect(panel.getByTestId('bill-total')).toContainText('58.00');
    // 项目操作：先点选一行，「改价」打开的是填折后价
    await expect(page.getByTestId('op-price')).toBeDisabled();
    await panel.locator('[data-line-row]').first().click();
    await expect(panel.locator('[data-picked]')).toHaveCount(1);
    await expect(page.getByTestId('line-ops-picked')).toContainText('搓背');
    await page.getByTestId('op-price').click();
    await expect(page.getByRole('dialog').filter({ hasText: '改价 · 搓背' })).toBeVisible();
    await page.keyboard.press('Escape');
    // 应收与买单固定在账单卡片底下，一屏之内
    for (const id of ['bill-due', 'action-checkout', 'action-add']) await expect(panel.getByTestId(id), id).toBeInViewport();
    // 补单台挂账带 noKitchen（餐饮的菜不出厨房单）：看请求体
    await panel.getByTestId('action-add').click();
    const posted = page.waitForRequest((r) => r.url().includes(`/api/frontdesk/visits/${visitId}/charges`) && r.method() === 'POST');
    await desk.getByTestId('item-搓背').click();
    await desk.getByTestId('add-items-submit').click();
    expect(((await posted).postDataJSON() as { noKitchen?: boolean }).noKitchen).toBe(true);
    await expect(panel.getByTestId('bill-total')).toContainText('116.00');
    // 补单台开着、点了项目以后换一位客人：点了的不跟过去，「挂到」也是那一位（Codex 审查 d421a13 的 P1）
    const other = board.tags.find((t) => t.visit && t.code !== free.code)!;
    await panel.getByTestId('action-add').click();
    await desk.getByTestId('item-搓背').click();
    await expect(desk.getByTestId('add-items-submit')).toBeEnabled();
    await page.getByTestId('open-queue').click();
    await page.getByTestId(`queue-${other.code}`).click();
    await expect(desk).toHaveAttribute('aria-label', `补单台 · ${other.code}`);
    await expect(desk.getByTestId('add-items-submit')).toBeDisabled();
    await expect(desk.getByTestId('add-items-submit')).toContainText(other.code);
    await desk.getByTestId('supplement-back').click();
  } finally {
    const v = (await (await page.request.get(`/api/frontdesk/visits/${visitId}`)).json()) as { lines: { id: number; status: string }[] };
    for (const l of v.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E：收尾' } });
    await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E：收尾' } });
  }
});

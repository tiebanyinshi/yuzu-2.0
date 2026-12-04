// 回测整改 P09（docs/YUZU_REQ_V820.md 第 10 节，回测 4-2）：技师上钟轮播——技师组里有入口；按项目 / 按区域切换；
// 筛选生效的条件写成小标签、能逐个去掉、能一键重置；暂停与继续、轮播间隔本机记住；全屏投屏只留看板，Esc 退出。只读，没有改钟的按钮。
// 只在独立演示库跑（CI 的五套 seed 或 demo-prepare 都行），数据自己备、可以重复跑：技师功能关着的打开，专用的技师项目（E2E 轮播足疗）、
// 技师（R96，与 frontline-clockroom、frontline-rooms 共用）没有就建、停用了就启用；开始时技师上牌、接待一位客人点钟上钟，结束时下钟、下牌、客人结账离店。只在门店电脑跑。
// 账号：店主 linlan，密码 yuzu2026。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { BoardTag } from '../src/shared/frontdesk';
import { passPortal } from './portal';

const ITEM = { name: 'E2E 轮播足疗', category: 'E2E 轮播', price: 9800, durationMinutes: 60, technicianRequired: true };
const TECH = { techNo: 'R96', name: 'E2E 轮播技师' };

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|后台/ }).first()).toBeVisible({ timeout: 30_000 });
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

interface Board {
  technicians: { id: number; techNo: string; state: string; busy: { sessionId?: number; status: string } | null }[];
  sessions: { id: number; technicianId: number; visitId: number; status: string }[];
}
const techOf = async (page: Page) => {
  const b = await getJson<Board>(page, '/api/clockroom');
  const t = b.technicians.find((x) => x.techNo === TECH.techNo)!;
  return { tech: t, sessions: b.sessions.filter((s) => s.technicianId === t.id && (s.status === 'serving' || s.status === 'waiting')) };
};

/** 店主：技师功能、专用项目与技师；技师上牌，接待一位客人点钟上钟。返回技师功能原来开没开、来访 */
async function prepare(page: Page): Promise<{ wasEnabled: boolean; visitIds: number[] }> {
  const items = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
  const item = items.find((i) => i.name === ITEM.name);
  if (!item) await send(page, 'post', '/api/items', ITEM);
  else if (!item.active) await send(page, 'put', `/api/items/${item.id}`, { ...ITEM, active: true });
  const itemId = (await getJson<{ items: { id: number; name: string }[] }>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name)!.id;
  type AdminTech = { id: number; techNo: string; name: string; gender: string; grade: string; kind: string; active: boolean };
  const admin = await getJson<{ rules: { enabled: boolean }; technicians: AdminTech[] }>(page, '/api/admin/technicians');
  if (!admin.rules.enabled) await send(page, 'put', '/api/admin/technicians/rules', { enabled: true });
  const old = admin.technicians.find((t) => t.techNo === TECH.techNo);
  if (!old) await send(page, 'post', '/api/admin/technicians', { ...TECH, gender: 'female', grade: 'standard' });
  // R96 与 frontline-clockroom、frontline-rooms 共用（frontline-clockroom 收尾时停用、改成专业技师；同 frontline-rooms 的做法）：
  // 停用了的不上看板，先照这里要的改回来（CI 分组换了以后两个用例排在一组，后跑的这一个找不到技师）
  else if (!old.active || old.grade !== 'standard' || old.kind !== '')
    await send(page, 'put', `/api/admin/technicians/${old.id}`, { name: old.name, gender: old.gender, grade: 'standard', kind: '', active: true });
  // 上次中断留下的：下钟
  for (const s of (await techOf(page)).sessions) {
    if (s.status === 'serving') await send(page, 'post', `/api/clockroom/sessions/${s.id}/finish`);
    else await send(page, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E：收掉上次留下的' });
  }
  const { tech } = await techOf(page);
  if (tech.state !== 'on') await send(page, 'post', `/api/clockroom/technicians/${tech.id}/state`, { action: tech.state === 'rest' ? 'back' : 'sign_in' });

  // 两位客人都点这位技师：第一位现在上钟，第二位点两个钟、等钟（同一格里一张上钟中、一张已派待上）
  const visitIds: number[] = [];
  for (const [i, quantity] of [1, 2].entries()) {
    const board = await getJson<{ tags: (BoardTag & { id: number })[] }>(page, '/api/frontdesk/board');
    const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
    await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: `E2E 上钟轮播 ${i + 1}` }] });
    const visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag.code)!.visit!.id;
    visitIds.push(visitId);
    await send(page, 'post', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId,
      itemId,
      quantity,
      technicianId: tech.id,
      callType: 'designated',
      startNow: true,
      expectedTotal: ITEM.price * quantity,
    });
  }
  expect((await techOf(page)).sessions.map((s) => s.status).sort()).toEqual(['serving', 'waiting']);
  return { wasEnabled: admin.rules.enabled, visitIds };
}

/** 收尾：下钟、下牌；客人结账离店（没开班的临时开一个，结完交掉）；技师功能原来关着的关回去 */
async function release(page: Page, { wasEnabled, visitIds }: { wasEnabled: boolean; visitIds: number[] }) {
  for (const s of (await techOf(page)).sessions) {
    if (s.status === 'serving') await send(page, 'post', `/api/clockroom/sessions/${s.id}/finish`);
    else await send(page, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E：收尾' });
  }
  const { tech } = await techOf(page);
  if (tech.state === 'on' || tech.state === 'rest') await send(page, 'post', `/api/clockroom/technicians/${tech.id}/state`, { action: 'sign_out' });
  const open: number[] = [];
  for (const id of visitIds) if ((await getJson<{ status: string }>(page, `/api/frontdesk/visits/${id}`)).status === 'open') open.push(id);
  if (open.length) {
    const opened = (await page.request.post('/api/shifts', { data: { openingCash: 0 } })).status() === 200;
    for (const id of open) {
      const preview = await getJson<{ totalAmount: number; sessions?: { sessionNo: string; status: string }[] }>(page, `/api/frontdesk/checkout-preview?ids=${id}`);
      await send(page, 'post', '/api/frontdesk/checkouts', {
        clientKey: randomUUID(),
        visitIds: [id],
        expectedTotal: preview.totalAmount,
        payments: [{ method: 'cash', amount: preview.totalAmount }],
        confirmUnstarted: (preview.sessions ?? []).filter((x) => x.status === 'waiting').map((x) => x.sessionNo),
      });
    }
    if (opened) {
      const { shift } = await getJson<{ shift: { id: number; summary: { cash: { expected: number } } } }>(page, '/api/shifts/current');
      const expected = shift.summary.cash.expected;
      await send(page, 'post', `/api/shifts/${shift.id}/close`, { countedCash: expected, expectedCash: expected, note: 'E2E：上钟轮播临时开的班' });
    }
  }
  if (!wasEnabled) await send(page, 'put', '/api/admin/technicians/rules', { enabled: false });
}

test.describe('技师上钟轮播', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '只在门店电脑尺寸跑');

  test('入口、维度切换、筛选标签、暂停、间隔、全屏投屏', async ({ page }) => {
    await login(page);
    const prepared = await prepare(page);
    try {
      await page.goto('/crm/tech-board');
      const board = page.getByTestId('tech-board');
      await expect(board).toHaveAttribute('data-mode', 'item');
      await expect(page.getByTestId('tech-board-order')).toBeVisible();
      await expect(page.getByTestId('tech-board-col').first()).toBeVisible();
      await expect(page.getByTestId('tech-board-card').first()).toBeVisible();
      await expect(page.getByTestId('tech-board-next')).toContainText('下一位排钟');
      // 同一位技师同一个项目上一张上钟中、一张已派待上：放在同一格里并排，待上的两个钟写合计的 120 分钟（不再乘钟数）
      const cell = page.locator(`[data-testid="tech-board-cell"][data-count="2"]`).filter({ hasText: '已派待上' });
      await expect(cell).toHaveCount(1);
      await expect(cell.locator('[data-testid="tech-board-card"][data-status="serving"]')).toHaveCount(1);
      await expect(cell.locator('[data-testid="tech-board-card"][data-status="waiting"]')).toContainText('已派待上 · 120 分钟');
      // 只读：看板上没有改钟的按钮
      await expect(board.getByRole('button', { name: /上钟|下钟|派钟|叫号/ })).toHaveCount(0);

      // 按区域
      await page.getByRole('radio', { name: '按区域' }).click();
      await expect(board).toHaveAttribute('data-mode', 'area');
      await expect(page).toHaveURL(/mode=area/);
      await page.getByRole('radio', { name: '按项目' }).click();
      await expect(board).toHaveAttribute('data-mode', 'item');

      // 筛选：状态 + 项目两条生效，逐个去掉、一键重置
      await page.getByTestId('tech-board-status').selectOption('serving');
      const item = await page.getByTestId('tech-board-item').locator('option').nth(1).getAttribute('value');
      await page.getByTestId('tech-board-item').selectOption(item!);
      await expect(page.getByTestId('tech-board-active')).toContainText('状态：上钟');
      await expect(page.getByTestId('tech-board-active')).toContainText(`项目：${item}`);
      await expect(page.locator('[data-testid^="tech-board-row-"]:not([data-status="serving"])')).toHaveCount(0);
      await page.getByTestId('tech-board-chip-status').click();
      await expect(page.getByTestId('tech-board-chip-status')).toHaveCount(0);
      await expect(page.getByTestId('tech-board-chip-item')).toBeVisible();
      await page.getByTestId('tech-board-reset').click();
      await expect(page.getByTestId('tech-board-active')).toHaveCount(0);

      // 暂停与继续；间隔记在本机
      await page.mouse.move(5, 5);
      await page.getByTestId('tech-board-pause').click();
      await expect(page.getByTestId('tech-board-pause')).toHaveText('继续');
      await expect(board).toHaveAttribute('data-paused', 'true');
      await page.getByTestId('tech-board-pause').click();
      await expect(page.getByTestId('tech-board-pause')).toHaveText('暂停');
      await page.getByTestId('tech-board-interval').selectOption('15');
      await page.reload();
      await expect(page.getByTestId('tech-board-interval')).toHaveValue('15');
      await page.getByTestId('tech-board-interval').selectOption('8');

      // 全屏投屏：只留看板，Esc 退出
      await page.getByTestId('tech-board-full').click();
      await expect(board).toHaveAttribute('data-full', 'true');
      await expect(page.getByTestId('tech-board-controls')).toHaveCount(0);
      // 全屏时鼠标停在看板上不算暂停（看板占满整屏）
      await page.mouse.move(400, 400);
      await expect(board).not.toHaveAttribute('data-paused', 'true');
      const box = await board.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual((page.viewportSize()?.width ?? 0) - 1);
      await page.keyboard.press('Escape');
      await expect(board).not.toHaveAttribute('data-full', 'true');
      await expect(page.getByTestId('tech-board-controls')).toBeVisible();
    } finally {
      await release(page, prepared);
    }
  });
});

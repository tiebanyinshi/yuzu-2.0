// 重点观察：全品类价目表导入分类存疑确认、切换生效自动同步「按摩项目分类」与「房间 → 项目与房间」（保留首选），
// 以及在房间面板手动放宽后实时双向同步回写价目表与前台排房；到期 2027-02-19；来源 PR #868
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { buildWorkbook, type WbSheet } from '../src/server/lib/xlsx';
import type { BoardTag } from '../src/shared/frontdesk';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { restoreItemRoomGroupsAfterEach } from './item-room-groups-restore';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const sheet = (name: string, rows: (string | number | null)[][], merges: string[] = []): WbSheet => ({
  name,
  widths: [10],
  rows: rows.map((cells) => ({ cells })),
  merges,
});

const syncBook = () =>
  buildWorkbook([
    sheet(
      'Sheet1',
      [
        ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'],
        ['康养', 1, 'E2E同步古法中式', 'SPA 按摩 头疗房间', '60min', 380, '', '', '', '', '', '', 'SPA 按摩 头疗房间'],
        ['SPA', 2, 'E2E同步头疗入静', '头疗房间', '120', 1280, 1480, '', '', '', '', '', '头疗房间'],
        ['面护', 3, 'E2E同步法尔曼', 'SPA 按摩 头疗房间', '50min', 780, 980, '', '', '', '', '', 'SPA 按摩 头疗房间'],
        ['足疗', 4, 'E2E同步足部疗愈', '大堂/足浴房间', '40min', 300, 380, '', '', '', '', '', '大堂/足浴房间'],
        [null, 5, 'E2E同步伊索足浴', '足浴房间', '60min', 500, 580, '', '', '', '', '', '足浴房间'],
        ['助浴', 6, 'E2E同步经络搓背', '浴区', '45min', 300, '男/女', '', '', '', '', '', '浴区'],
      ],
      ['A5:A6'],
    ),
  ]);

async function login(page: Page, username: string, password = PASSWORD) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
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

test.describe('全品类价目表 ↔ 按摩项目分类 ↔ 房间板块双向同步', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会切换演示库价目表与房间面板，只在门店电脑尺寸执行一次');
  restoreItemRoomGroupsAfterEach();

  test('导入存疑拦截与手改分类 → 生效同步分类与房间面板（保留首选）→ 面板放宽实时双向生效', async ({ page }) => {
    await login(page, 'linlan');
    await expect(page.getByRole('navigation', { name: /主导航|后台/ }).first()).toBeVisible({ timeout: 30_000 });

    // 记录原始状态用于 R29 用完恢复
    const beforeOverview = await getJson<{ active: { id: number } | null }>(page, '/api/admin/price-catalog');
    const hadActive = !!beforeOverview.active;
    const beforeRoomsAdmin = await getJson<RoomCategoriesAdmin>(page, '/api/admin/room-categories');
    const savedMatrixBackup = beforeRoomsAdmin.categories
      .filter((c) => c.active && (c.source === 'service' || c.source === 'hall'))
      .map((c) => ({
        categoryId: c.id,
        categories: beforeRoomsAdmin.itemCategories[String(c.id)] ?? null,
        preferred: beforeRoomsAdmin.itemPreferred[String(c.id)] ?? [],
      }));

    // 确保有隔离房号用于验证前台排房
    const ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
    const needed = [
      ['F982', '足浴', 'E2E同步足浴房'],
      ['S982', 'SPA', 'E2E同步SPA房'],
      ['M982', '按摩', 'E2E同步按摩房'],
    ].filter(([code]) => !ledger.spaces.some((s) => s.code === code));
    if (needed.length) {
      const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...needed.map(([code, type, name]) => `L3,${code![0]},${code},${type},1,${name},,${code},E2E`)].join('\r\n');
      await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-sync-rooms.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    }
    const adminTech = await getJson<{ rules: { enabled: boolean } }>(page, '/api/admin/technicians');
    if (!adminTech.rules.enabled) await send(page, 'put', '/api/admin/technicians/rules', { enabled: true });

    const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
    const freeTag = board.tags.find((t) => t.zone === 'female' && t.kind === 'normal' && t.active && !t.locked && !t.visit)?.code;
    expect(freeTag).toBeTruthy();
    await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: freeTag!, zone: 'female' }] });

    try {
      // 1. 后台「全品类价目表」预览新版按摩表：检测存疑项并阻断导入
      await page.goto('/admin/catalog/full');
      const root = page.getByTestId('price-catalog');
      await expect(root.getByTestId('price-catalog-import')).toBeVisible();
      await root.getByTestId('price-catalog-target').selectOption('massage');
      await root.getByTestId('price-catalog-file').setInputFiles({
        name: '双向同步验证表.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: syncBook(),
      });
      await root.getByTestId('price-catalog-preview').click();
      await expect(root.getByTestId('price-room-sync-warning')).toBeVisible();
      await expect(root.getByTestId('price-catalog-apply')).toBeDisabled();
      await expect(root.getByTestId('price-room-matrix-preview')).toBeVisible();

      // 手动确认全部存疑项后，导入按钮放行 → 导入草稿 → 点击切换生效看到同步回执
      await root.getByTestId('price-room-sync-confirm-all').click();
      await expect(root.getByTestId('price-room-sync-confirmed')).toBeVisible();
      await expect(root.getByTestId('price-catalog-apply')).toBeEnabled();
      await root.getByTestId('price-catalog-apply').click();
      await expect(root.getByTestId('price-catalog-done')).toContainText('已导入草稿');

      await root.getByTestId('price-catalog-activate').click();
      const dialog = page.getByRole('dialog');
      const reasonInput = dialog.locator('input, textarea').first();
      if (await reasonInput.isVisible().catch(() => false)) await reasonInput.fill('E2E 双向同步验收');
      await dialog.getByTestId('price-catalog-activate-confirm').click();
      await expect(root.getByTestId('price-catalog-room-sync')).toContainText('已同步');

      // 2. 切到「价目与套餐 → 按摩项目分类」核对自动同步的分类
      await page.goto('/admin/catalog/groups');
      await expect(page.getByTestId('item-groups')).toBeVisible();
      await expect(page.getByTestId('item-groups')).toContainText('E2E同步古法中式');
      await expect(page.getByTestId('item-groups')).toContainText('E2E同步法尔曼');

      // 3. 切到「房间 → 项目与房间」核对同步后的矩阵，并手动放宽「足浴房 · 面护」为「能做」后保存
      await page.goto('/admin/rooms/items');
      const matrix = page.getByTestId('room-item-matrix');
      await expect(matrix).toBeVisible();
      // 找到「足浴」那一列的「面护」格（刚同步完时是「不能做」no），手动改为「能做」ok
      const roomsNow = await getJson<RoomCategoriesAdmin>(page, '/api/admin/room-categories');
      const footCatName = roomsNow.categories.find((c) => c.active && c.businessTypes.includes('足浴'))?.name;
      expect(footCatName).toBeTruthy();
      const footFacialCell = matrix.locator('[aria-label*="足浴"][aria-label*="面护"]').first();
      await expect(footFacialCell).toHaveValue('no');
      await footFacialCell.selectOption('ok');
      await matrix.getByTestId('rim-save').click();
      await expect(matrix.getByTestId('rim-save')).toBeDisabled();

      // 4. 核对双向回写：回到「全品类价目表」看「E2E同步法尔曼」支持房型已包含「足浴房」；前台「项目安排」选房直接可见足浴房 F982
      await page.goto('/admin/catalog/full');
      await root.getByRole('radio', { name: '按摩及助浴' }).click();
      await expect(root.getByTestId('price-entry').filter({ hasText: 'E2E同步法尔曼' })).toContainText('足浴房');

      await page.goto('/crm/room-arrange');
      await expect(page.getByTestId('room-arrange')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('arrange-tag-1').fill(freeTag!);
      await page.getByTestId('arrange-tag-1').press('Enter');
      await expect(page.getByTestId('arrange-guest-1')).toContainText('女');
      await page.getByTestId('arrange-item-1').click();
      await page.getByTestId('arrange-item-search').fill('E2E同步法尔曼');
      await page.getByTestId('arrange-item-search').press('Enter');
      await page.getByTestId('arrange-room-1').click();
      // 不需要点「显示其他非客房房型」，F982 直接显示在支持房型中！
      await expect(page.getByTestId('arrange-room-picker').getByTestId('arrange-room-option-F982')).toBeVisible();
    } finally {
      // R29 用完恢复：撤销测试手牌、回滚价目表与房间面板设置
      const visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === freeTag)?.visit?.id;
      if (visitId) {
        const v = await getJson<{ status: string; lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${visitId}`);
        if (v.status === 'open') {
          for (const l of v.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E 收尾' } });
          await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E 收尾' } });
        }
      }
      if (hadActive) {
        const afterOv = await getJson<{ active: { id: number } | null; previous: { id: number } | null }>(page, '/api/admin/price-catalog');
        if (afterOv.active && afterOv.previous) {
          await page.request.post('/api/admin/price-catalog/rollback', { data: { activeId: afterOv.active.id, reason: 'E2E 用完恢复原价目表', opKey: randomUUID() } });
        }
      }
      if (savedMatrixBackup.length > 0) {
        await page.request.put('/api/admin/room-item-matrix', { data: { types: savedMatrixBackup } });
      }
    }
  });
});

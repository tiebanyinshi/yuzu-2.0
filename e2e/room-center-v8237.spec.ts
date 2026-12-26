// 8.2.37 房态中心改造（店主 2026-11-30《房态中心改造》，docs/V8237_ROOM_CENTER.md）浏览器验收：
//   第二项 休息大厅按分区筛选（店主 2026-12-14 起分区是床位号的排，自己建分区、删分区那一套去掉了）；第三项 床位改编号（重复的拦下写明是哪张）；
//   第六项 房型点单开关。8.3.23 起旧版房态删了（店主 2026-12-03 QM9、QM10）：分区筛选改在新版房态（原地址）上看；
//   第五项（轮钟先开房候排 → 排技师 → 到房核对手牌）的旧版那一条删了，新版在 frontline-rooms.spec.ts（完整流程、F9 补排），服务端见 tests/room-center-v8237.test.ts。
// 只在独立演示库跑，数据自己备、可以重复跑：空间台账里没有专用的三个空间（三层的 Q371、Q372、Q373）就导入。
// 账号：店主 linlan，密码 yuzu2026。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const [B1, B2, SPA] = ['Q371', 'Q372', 'Q373'] as const;
const SPACES = [
  [B1, '休息大厅', '1', 'E2E 8237 床位一'],
  [B2, '休息大厅', '1', 'E2E 8237 床位二'],
  [SPA, 'SPA', '1', 'E2E 8237 SPA'],
] as const;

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

const boardOf = (page: Page) => getJson<RoomCenterBoard>(page, '/api/room-center');
const cardBySpace = async (page: Page, spaceId: number) => (await boardOf(page)).rooms.find((r) => r.spaceId === spaceId)!;

async function ensureSpaces(page: Page): Promise<Record<string, number>> {
  let ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
  const missing = SPACES.filter(([code]) => !ledger.spaces.some((s) => s.code === code));
  if (missing.length) {
    const rows = missing.map(([code, type, cap, name]) => `L3,Q,${code},${type},${cap},${name},,${name},E2E`);
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...rows].join('\r\n');
    await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-8237-spaces.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
  }
  const ids = Object.fromEntries(SPACES.map(([code]) => [code, ledger.spaces.find((s) => s.code === code)!.id]));
  // 上次中断留下的：床位号改回、清掉单间点单开关
  for (const code of [B1, B2]) await page.request.put(`/api/admin/hall-zones/beds/${ids[code]}/no`, { data: { bedNo: null } });
  await page.request.put(`/api/admin/room-categories/spaces/${ids[SPA]}/order-outlets`, { data: { outlets: null } });
  return ids;
}

test.describe('8.2.37 房态中心改造', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改后台设置与登记单据，只在门店电脑尺寸跑一次');
  });

  test('第二、三项：大厅按排筛选（店主 2026-12-14：按床位号的排，不再自己建分区）；床位改编号（重复拦下）', async ({ page }) => {
    await login(page, 'linlan');
    const ids = await ensureSpaces(page);

    // 后台：分区按床位号的排自动分（Q371 在 Q3 排），自己建分区、勾床位放进分区的那一套没有了
    await page.goto('/admin/rooms/hall');
    const card = page.getByTestId('hall-zones');
    await expect(card.getByTestId(`hall-bed-${B1}`)).toHaveAttribute('data-row', 'Q3');
    await expect(card.getByTestId('hall-zone-add')).toHaveCount(0);
    await expect(card.getByTestId('hall-beds-bulk')).toHaveCount(0);
    // 床位二改编号——和床位一的编码重复拦下；换一个能保存，换到 E8 排，房态中心按新编号显示
    await card.getByTestId(`hall-bed-edit-${B2}`).click();
    const dlg = page.getByTestId('hall-bed-no-dialog');
    await dlg.getByTestId('hall-bed-no-input').fill(B1.toLowerCase());
    await page.getByTestId('hall-bed-no-save').click();
    await expect(dlg.getByTestId('hall-bed-no-error')).toContainText(`编号 ${B1} 已存在`);
    await dlg.getByTestId('hall-bed-no-input').fill('e8237');
    await page.getByTestId('hall-bed-no-save').click();
    await expect(dlg).toHaveCount(0);
    await expect(card.getByTestId(`hall-bed-no-${B2}`)).toHaveText('E8237');
    await expect(card.getByTestId(`hall-bed-${B2}`)).toHaveAttribute('data-row', 'E8');
    await expect(card.getByTestId('hall-row-E8')).toBeVisible();
    const b2 = await cardBySpace(page, ids[B2]!);
    expect(b2.code).toBe('E8237');
    expect(b2.hallZone).toEqual({ id: 'E8', name: 'E8排' });

    // 房态（8.3.23 起新版在原地址，验收单 R-13）：休息大厅的分区条按排，选一排只看那一排的床位。
    // 店主 2026-12-11：分区条只在休息大厅那个页签里出，「全部」和别的页签不出（docs/CRM_ROOM_FLOW.md 第 31 节）
    await page.goto('/crm/room-center');
    await expect(page.getByTestId(`room-${B1}`)).toBeVisible();
    await expect(page.getByTestId('room-zones')).toHaveCount(0);
    await page
      .getByTestId('room-tabs')
      .getByRole('tab', { name: /^休息大厅/ })
      .click();
    const zoneBar = page.getByTestId('room-zones');
    await zoneBar.getByRole('button', { name: /^Q3排/ }).click();
    await expect(page).toHaveURL(/zone=Q3/);
    await expect(page.getByTestId(`room-${B1}`)).toBeVisible();
    await expect(page.getByTestId('room-E8237')).toHaveCount(0);
    // 店主 2026-12-14：床位卡片不写第几排
    await expect(page.getByTestId(`room-${B1}`).getByTestId('rc-area')).not.toContainText('排');
    // 店主 2026-12-12：「未分区」这个筛选不要了；「全部」看回所有床位
    await expect(zoneBar.getByRole('button', { name: /^未分区/ })).toHaveCount(0);
    await zoneBar.getByRole('button', { name: /^全部/ }).click();
    await expect(page.getByTestId(`room-${B1}`)).toBeVisible();
    await expect(page.getByTestId('room-E8237')).toBeVisible();

    await send(page, 'put', `/api/admin/hall-zones/beds/${ids[B2]}/no`, { bedNo: null });
  });

  test('第六项：房型点单开关——SPA 默认关闭，单间打开水吧后看板开放，改回跟房型恢复关闭', async ({ page }) => {
    await login(page, 'linlan');
    const ids = await ensureSpaces(page);
    const cats = await getJson<RoomCategoriesAdmin>(page, '/api/admin/room-categories');
    const spaCat = cats.categories.find((c) => c.active && c.businessTypes.includes('SPA'));
    test.skip(!spaCat, '演示库没有管 SPA 的房型');
    const wasOpen = (await cardBySpace(page, ids[SPA]!)).orderOutlets.includes('water');
    await page.goto('/admin/rooms');
    // 2026-12-10 起房态房型是左树右详情：先在树上点这个房型，「点单开关」在右边
    await page.getByTestId(`room-category-${spaCat!.name}`).click();
    await page.getByTestId(`room-category-order-${spaCat!.name}`).click();
    const dlg = page.getByTestId('order-switch-dialog');
    // 房间里能点哪些菜不在这里定：跳到菜品管理、按「其他包房」那一列筛好（docs/DISH_SKU_MATRIX.md 第 3.1 节；只看地址，不点走）
    await expect(dlg.getByTestId('order-switch-dishes').getByTestId('dish-manage-link')).toHaveAttribute('href', /^\/admin\/dining\/dishes\?zone=rooms&from=.+&back=/);
    await dlg.getByTestId(`order-switch-room-${SPA}-own`).click();
    await expect(dlg.getByTestId(`order-switch-room-${SPA}-follow`)).toBeVisible();
    await dlg.getByTestId(`order-switch-room-${SPA}-water`).click();
    await expect(dlg.getByTestId(`order-switch-room-${SPA}-water`)).toHaveAttribute('aria-pressed', wasOpen ? 'false' : 'true');
    await expect.poll(async () => (await cardBySpace(page, ids[SPA]!)).orderOutlets.includes('water')).toBe(!wasOpen);
    await dlg.getByTestId(`order-switch-room-${SPA}-follow`).click();
    await expect(dlg.getByTestId(`order-switch-room-${SPA}-own`)).toBeVisible();
    await expect.poll(async () => (await cardBySpace(page, ids[SPA]!)).orderOutlets.includes('water')).toBe(wasOpen);
  });
});

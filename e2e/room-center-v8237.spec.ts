// 8.2.37 房态中心改造（店主 2026-11-30《房态中心改造》，docs/V8237_ROOM_CENTER.md）浏览器验收：
//   第二项 休息大厅按分区筛选、删分区二次确认（床位转未分区 / 取消）；第三项 床位改编号（重复的拦下写明是哪张）；
//   第六项 房型点单开关。8.3.23 起旧版房态删了（店主 2026-12-03 QM9、QM10）：分区筛选改在新版房态（原地址）上看；
//   第五项（轮钟先开房候排 → 排技师 → 到房核对手牌）的旧版那一条删了，新版在 frontline-rooms.spec.ts（完整流程、F9 补排），服务端见 tests/room-center-v8237.test.ts。
// 只在独立演示库跑，数据自己备、可以重复跑：空间台账里没有专用的三个空间（三层的 Q371、Q372、Q373）就导入。
// 账号：店主 linlan，密码 yuzu2026。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { HallZonesAdmin, RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const [B1, B2, SPA] = ['Q371', 'Q372', 'Q373'] as const;
const SPACES = [
  [B1, '休息大厅', '1', 'E2E 8237 床位一'],
  [B2, '休息大厅', '1', 'E2E 8237 床位二'],
  [SPA, 'SPA', '1', 'E2E 8237 SPA'],
] as const;
const ZONE = 'E2E8237区';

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

  test('第二、三项：大厅按分区筛选；床位改编号（重复拦下）；删分区先确认', async ({ page }) => {
    await login(page, 'linlan');
    const ids = await ensureSpaces(page);
    // 准备一个分区，把床位一放进去（床位二不分区）
    let zones = await getJson<HallZonesAdmin>(page, '/api/admin/hall-zones');
    if (!zones.zones.some((z) => z.name === ZONE && z.active)) zones = await send<HallZonesAdmin>(page, 'post', '/api/admin/hall-zones', { name: ZONE, sortOrder: 99 });
    const zoneId = zones.zones.find((z) => z.name === ZONE && z.active)!.id;
    await send(page, 'put', '/api/admin/hall-zones/beds', {
      beds: [
        { spaceId: ids[B1], zoneId },
        { spaceId: ids[B2], zoneId: null },
      ],
    });

    // 房态（8.3.23 起新版在原地址，验收单 R-13）：休息大厅的分区条，选分区只看那个分区的床位。
    // 店主 2026-12-11：分区条只在休息大厅那个页签里出，「全部」和别的页签不出（docs/CRM_ROOM_FLOW.md 第 31 节）
    await page.goto('/crm/room-center');
    await expect(page.getByTestId(`room-${B1}`)).toBeVisible();
    await expect(page.getByTestId('room-zones')).toHaveCount(0);
    await page
      .getByTestId('room-tabs')
      .getByRole('tab', { name: /^休息大厅/ })
      .click();
    const zoneBar = page.getByTestId('room-zones');
    await zoneBar.getByRole('button', { name: new RegExp(`^${ZONE}`) }).click();
    await expect(page).toHaveURL(/zone=/);
    await expect(page.getByTestId(`room-${B1}`)).toBeVisible();
    await expect(page.getByTestId(`room-${B2}`)).toHaveCount(0);
    await zoneBar.getByRole('button', { name: /^未分区/ }).click();
    await expect(page.getByTestId(`room-${B2}`)).toBeVisible();
    await expect(page.getByTestId(`room-${B1}`)).toHaveCount(0);
    await zoneBar.getByRole('button', { name: /^全部/ }).click();
    await expect(page.getByTestId(`room-${B1}`)).toBeVisible();

    // 后台：床位二改编号——和床位一的编码重复拦下；换一个能保存，房态中心按新编号显示
    await page.goto('/admin/spaces/room-rules');
    const card = page.getByTestId('hall-zones');
    await card.getByTestId(`hall-bed-edit-${B2}`).click();
    const dlg = page.getByTestId('hall-bed-no-dialog');
    await dlg.getByTestId('hall-bed-no-input').fill(B1.toLowerCase());
    await page.getByTestId('hall-bed-no-save').click();
    await expect(dlg.getByTestId('hall-bed-no-error')).toContainText(`编号 ${B1} 已存在`);
    await dlg.getByTestId('hall-bed-no-input').fill('e8237');
    await page.getByTestId('hall-bed-no-save').click();
    await expect(dlg).toHaveCount(0);
    await expect(card.getByTestId(`hall-bed-no-${B2}`)).toHaveText('E8237');
    expect((await cardBySpace(page, ids[B2]!)).code).toBe('E8237');

    // 店主 2026-12-11：多选床位一次放进分区——两张都勾上放进去，再只勾床位二移出分区（Shift 选一段见 tests/hall-bed-select.test.ts）
    const zoneOf = async (code: string) => (await getJson<HallZonesAdmin>(page, '/api/admin/hall-zones')).beds.find((b) => b.code === code)!.zoneId;
    await card.getByTestId(`hall-bed-pick-${B1}`).check();
    await card.getByTestId(`hall-bed-pick-${B2}`).check();
    await expect(card.getByTestId('hall-beds-picked')).toContainText('已选 2 张');
    await card.getByTestId('hall-beds-target').selectOption({ label: ZONE });
    await card.getByTestId('hall-beds-move').click();
    await expect(card.getByTestId('hall-beds-picked')).toContainText('已选 0 张');
    await expect.poll(() => zoneOf(B2)).toBe(zoneId);
    expect(await zoneOf(B1)).toBe(zoneId);
    await card.getByTestId(`hall-bed-pick-${B2}`).check();
    await card.getByTestId('hall-beds-target').selectOption('none');
    await card.getByTestId('hall-beds-move').click();
    await expect.poll(() => zoneOf(B2)).toBeNull();

    // 删分区：写明还有几张床位；选「取消删除」不能确认；选「转为未分区」确认后床位还在、不在分区里
    await card.getByTestId(`hall-zone-remove-${ZONE}`).click();
    const rm = page.getByTestId('hall-zone-remove-dialog');
    await expect(page.getByRole('dialog').filter({ hasText: `确认删除分区【${ZONE}】？` })).toContainText('该分区还有 1 个床位');
    await rm.getByTestId('hall-zone-remove-cancel').check();
    await expect(page.getByTestId('hall-zone-remove-confirm')).toBeDisabled();
    await rm.getByTestId('hall-zone-remove-unzone').check();
    await page.getByTestId('hall-zone-remove-confirm').click();
    await expect(rm).toHaveCount(0);
    await expect(card.getByTestId(`hall-zone-${ZONE}`)).toHaveCount(0);
    const after = await getJson<HallZonesAdmin>(page, '/api/admin/hall-zones');
    expect(after.beds.find((b) => b.code === B1)).toMatchObject({ zoneId: null, active: true });

    await send(page, 'put', `/api/admin/hall-zones/beds/${ids[B2]}/no`, { bedNo: null });
  });

  test('第六项：房型点单开关——单间关掉水吧，看板不再开放；改回跟房型', async ({ page }) => {
    await login(page, 'linlan');
    const ids = await ensureSpaces(page);
    const cats = await getJson<RoomCategoriesAdmin>(page, '/api/admin/room-categories');
    const spaCat = cats.categories.find((c) => c.active && c.businessTypes.includes('SPA'));
    test.skip(!spaCat, '演示库没有管 SPA 的房型');
    expect((await cardBySpace(page, ids[SPA]!)).orderOutlets).toContain('water');
    await page.goto('/admin/spaces/room-categories');
    // 2026-12-10 起房态房型是左树右详情：先在树上点这个房型，「点单开关」在右边
    await page.getByTestId(`room-category-${spaCat!.name}`).click();
    await page.getByTestId(`room-category-order-${spaCat!.name}`).click();
    const dlg = page.getByTestId('order-switch-dialog');
    await dlg.getByTestId(`order-switch-room-${SPA}-own`).click();
    await expect(dlg.getByTestId(`order-switch-room-${SPA}-follow`)).toBeVisible();
    await dlg.getByTestId(`order-switch-room-${SPA}-water`).click();
    await expect(dlg.getByTestId(`order-switch-room-${SPA}-water`)).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await cardBySpace(page, ids[SPA]!)).orderOutlets).not.toContain('water');
    await dlg.getByTestId(`order-switch-room-${SPA}-follow`).click();
    await expect(dlg.getByTestId(`order-switch-room-${SPA}-own`)).toBeVisible();
    await expect.poll(async () => (await cardBySpace(page, ids[SPA]!)).orderOutlets).toContain('water');
  });
});

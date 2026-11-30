// 8.2.37 房态中心改造（店主 2026-11-30《房态中心改造》，docs/V8237_ROOM_CENTER.md）浏览器验收：
//   第二项 休息大厅按分区筛选、删分区二次确认（床位转未分区 / 取消）；第三项 床位改编号（重复的拦下写明是哪张）；
//   第五项 轮钟先开房候排 → 排技师 → 技师到房核对手牌（填错拦下、前台看到异常并标已处理；填对开始计时）；第六项 房型点单开关。
// 只在独立演示库跑，数据自己备、可以重复跑：空间台账里没有专用的三个空间（三层的 Q371、Q372、Q373）就导入。
// 账号：店主 linlan，密码 yuzu2026。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { BoardTag } from '../src/shared/frontdesk';
import type { HallZonesAdmin, RoomCategoriesAdmin, RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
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
const ITEM = { name: 'E2E 8237 足疗', category: 'E2E 8237', price: 8800, durationMinutes: 60, technicianRequired: true };
const TECH = { techNo: 'R95', name: 'E2E 8237 技师' };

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

/** 把这间房收拾成空闲：钟下掉 / 取消、退房、清洁完成 */
async function clearRoom(page: Page, spaceId: number) {
  let r = await cardBySpace(page, spaceId);
  for (const s of r.guests.flatMap((g) => g.sessions)) {
    if (s.status === 'serving') await send(page, 'post', `/api/clockroom/sessions/${s.id}/finish`);
    if (s.status === 'waiting') await send(page, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E：收掉上次留下的' });
  }
  r = await cardBySpace(page, spaceId);
  if (r.guests.some((g) => g.registrationId !== null)) {
    const p = await getJson<RoomCheckoutPreview>(page, `/api/room-center/rooms/${spaceId}/checkout-preview`);
    await send(page, 'post', `/api/room-center/rooms/${spaceId}/checkout`, { clientKey: randomUUID(), expectedVersion: p.version, seenUnpaid: p.unpaidTotal, inHouse: true });
  }
  r = await cardBySpace(page, spaceId);
  if (r.status === 'dirty') await send(page, 'post', `/api/room-center/rooms/${spaceId}/cleaned`, { clientKey: randomUUID(), expectedVersion: r.version });
  if (r.status === 'maintenance') await send(page, 'post', `/api/room-center/rooms/${spaceId}/restore`, { clientKey: randomUUID(), expectedVersion: r.version, note: '' });
}

async function ensureService(page: Page) {
  const items = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
  const old = items.find((i) => i.name === ITEM.name);
  if (!old) await send(page, 'post', '/api/items', ITEM);
  else if (!old.active) await send(page, 'put', `/api/items/${old.id}`, { ...ITEM, active: true });
  const admin = await getJson<{ rules: { enabled: boolean }; technicians: { id: number; techNo: string }[] }>(page, '/api/admin/technicians');
  if (!admin.rules.enabled) await send(page, 'put', '/api/admin/technicians/rules', { enabled: true });
  if (!admin.technicians.some((x) => x.techNo === TECH.techNo)) await send(page, 'post', '/api/admin/technicians', { ...TECH, gender: 'female', grade: 'standard' });
  const clock = await getJson<{ technicians: { id: number; techNo: string; state: string }[] }>(page, '/api/clockroom');
  const t = clock.technicians.find((c) => c.techNo === TECH.techNo)!;
  if (t.state !== 'on') await send(page, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: 'sign_in' });
  const rules = await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules');
  if (!rules.tagCheck) await send(page, 'put', '/api/admin/room-center-rules', { ...rules, tagCheck: true });
}

async function checkin(page: Page, label: string) {
  const board = await getJson<{ tags: (BoardTag & { id: number })[] }>(page, '/api/frontdesk/board');
  const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: label }] });
  const after = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  return { tag: tag.code, visitId: after.tags.find((x) => x.code === tag.code)!.visit!.id };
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

    // 房态中心：这一组的分区条，选分区只看那个分区的床位
    await page.goto('/room-center');
    await expect(page.getByTestId('rc-stats')).toHaveCount(0);
    const zoneChip = page.getByTestId(`rc-zone-${ZONE}`).first();
    await expect(zoneChip).toBeVisible();
    await zoneChip.click();
    await expect(page).toHaveURL(/zone=/);
    await expect(page.getByTestId(`rc-room-${B1}`)).toBeVisible();
    await expect(page.getByTestId(`rc-room-${B2}`)).toHaveCount(0);
    await page.getByTestId('rc-zone-none').first().click();
    await expect(page.getByTestId(`rc-room-${B2}`)).toBeVisible();
    await expect(page.getByTestId(`rc-room-${B1}`)).toHaveCount(0);
    await page.getByTestId('rc-zone-all').first().click();
    await expect(page.getByTestId(`rc-room-${B1}`)).toBeVisible();

    // 后台：床位二改编号——和床位一的编码重复拦下；换一个能保存，房态中心按新编号显示
    await page.goto('/admin/spaces/room-categories');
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

  test('第五项：轮钟先开房候排 → 排技师 → 技师到房核对手牌（填错拦下记异常，填对开始计时）', async ({ page }) => {
    await login(page, 'linlan');
    const ids = await ensureSpaces(page);
    await ensureService(page);
    await clearRoom(page, ids[SPA]!);
    const g = await checkin(page, 'E2E 8237 候排');
    try {
      await page.goto('/room-center');
      await page.getByTestId('rc-search').fill(SPA);
      await page.getByTestId(`rc-open-${SPA}`).click();
      await page.getByTestId('rc-act-register').click();
      const reg = page.getByRole('dialog').filter({ hasText: `登记 · ${SPA}` });
      await reg.getByTestId('rc-register-tag').fill(g.tag);
      await expect(reg.getByTestId('rc-register-guest')).toContainText('E2E 8237 候排');
      await reg.getByTestId('rc-register-categories').getByRole('button', { name: /^全部/ }).click();
      await reg.getByTestId(`rc-register-item-${ITEM.name}`).click();
      // 到房核对开着：不选开始时间
      await expect(reg.getByTestId('rc-register-tagcheck')).toBeVisible();
      await reg.getByTestId('rc-register-await').click();
      await expect(reg.getByTestId('rc-register-await-hint')).toBeVisible();
      await reg.getByTestId('rc-register-submit').click();
      await expect(page.getByText(`${SPA} 已登记`)).toBeVisible();
      const room = page.getByTestId(`rc-room-${SPA}`);
      await expect(room).toHaveAttribute('data-status', 'in_use');
      await expect(room.getByTestId('rc-await')).toContainText('待排钟');

      // 排技师：改成点钟指定这位技师
      await page.getByTestId(`rc-detail-${SPA}`).click();
      await page.getByTestId('rc-room-dialog').getByTestId(`rc-assign-${g.tag}`).click();
      const asg = page.getByTestId('rc-assign');
      await asg.getByRole('radio', { name: /点钟/ }).click();
      await asg.getByTestId(`rc-assign-tech-${TECH.techNo}`).click();
      await expect(page.getByTestId('rc-assign-total')).toContainText('88.00');
      await page.getByTestId('rc-assign-submit').click();
      await expect(page.getByText(`${SPA} 已排技师`)).toBeVisible();
      await expect(room.getByTestId('rc-elapsed')).toContainText('待技师到房核对');
      const s = (await cardBySpace(page, ids[SPA]!)).guests[0]!.sessions[0]!;

      // 到房核对：填错拦下、不开始，前台看到异常
      await page.getByTestId(`rc-detail-${SPA}`).click();
      await page.getByTestId('rc-room-dialog').getByTestId(`rc-arrive-${s.sessionNo}`).click();
      await expect(page.getByTestId('rc-arrive-tag')).toHaveValue('');
      await page.getByTestId('rc-arrive-tag').fill('Z999');
      await page.getByTestId('rc-arrive-submit').click();
      await expect(page.getByTestId('rc-arrive-mismatch')).toContainText('手牌号对不上');
      expect((await cardBySpace(page, ids[SPA]!)).guests[0]!.sessions[0]!.status).toBe('waiting');
      // 填对：开始计时
      await page.getByTestId('rc-arrive-tag').fill(g.tag);
      await page.getByTestId('rc-arrive-submit').click();
      await expect(page.getByText(`${TECH.techNo} 号核对通过，开始计时`)).toBeVisible();
      await expect(room.getByTestId('rc-elapsed')).toContainText('已用');
      // 前台：异常列在顶上，核实后点「已处理」
      const alerts = page.getByTestId('rc-tag-alerts');
      await expect(alerts).toContainText('Z999');
      const alert = (await boardOf(page)).tagAlerts.find((a) => a.enteredTag === 'Z999' && a.expectedTag === g.tag)!;
      await page.getByTestId(`rc-tag-alert-handle-${alert.id}`).click();
      await expect(page.getByTestId(`rc-tag-alert-${alert.id}`)).toHaveCount(0);
    } finally {
      await clearRoom(page, ids[SPA]!);
    }
  });

  test('第六项：房型点单开关——单间关掉水吧，看板不再开放；改回跟房型', async ({ page }) => {
    await login(page, 'linlan');
    const ids = await ensureSpaces(page);
    const cats = await getJson<RoomCategoriesAdmin>(page, '/api/admin/room-categories');
    const spaCat = cats.categories.find((c) => c.active && c.businessTypes.includes('SPA'));
    test.skip(!spaCat, '演示库没有管 SPA 的房型');
    expect((await cardBySpace(page, ids[SPA]!)).orderOutlets).toContain('water');
    await page.goto('/admin/spaces/room-categories');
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

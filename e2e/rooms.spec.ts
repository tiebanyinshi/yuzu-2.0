// S7 客房浏览器验收（v0.7.4；店主 2026-10-31 定：住客都是洗浴客人，门票必选，房价不含门票）：
//   入住响应丢失：刷新后顶部仍提醒待确认，「去处理」回到那间房的入住对话框，查回已生效、只入住一次；
//   房价刚改过（v0.7.5）：入住被拒绝后对话框里的房价跟着刷新，再确认就按新房价入住。
// 接待 → 入住收押金 → 换房 → 前台结账时退房 → 改房态 → 夜审 → 看板的完整流程是在旧版发卡台上结账的，8.3.22 起旧版发卡台删了
// （店主 2026-12-03 QM9），随之删掉（服务端规则见 tests/rooms.test.ts）。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan、前台 xiaozhou，密码 yuzu2026。
// 专用房型、房间（E2E 开头）留着下次沿用；开始时收掉上次中断留下的入住，结束时关闭客房功能，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { RoomBoard, RoomsAdmin, StayDetail } from '../src/shared/rooms';
import { ensureShift } from './shift';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const DAILY = { name: 'E2E 标准间', kind: 'daily', price: 28800, blockMinutes: null } as const;
const HOURLY = { name: 'E2E 钟点房', kind: 'hourly', price: 9800, blockMinutes: 180 } as const;
const FLOOR = 'E2E';
const R1 = 'E2E-01';
const R2 = 'E2E-02';
const R3 = 'E2E-03';
const ROOMS = [
  { roomNo: R1, type: DAILY.name },
  { roomNo: R2, type: DAILY.name },
  { roomNo: R3, type: DAILY.name },
  { roomNo: 'E2E-08', type: HOURLY.name },
] as const;
const RULES = { enabled: true, checkoutMinute: 720, lateFullMinute: 1080, hourlyGraceMinutes: 15, defaultDeposit: 0 };

interface BoardTag {
  code: string;
  zone: 'male' | 'female';
  kind: 'normal' | 'vip';
  active: boolean;
  locked: boolean;
  visit: { id: number } | null;
}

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

const tileOf = async (page: Page, roomNo: string) => (await getJson<RoomBoard>(page, '/api/rooms')).rooms.find((r) => r.roomNo === roomNo)!;
const openCard = async (page: Page, roomNo: string) => {
  await page.getByTestId(`rc-open-${roomNo}`).click();
};

/** 收掉洗浴客人的来访（店主）：作废有效明细后撤销；已离店的不动 */
async function clearVisit(page: Page, visitId: number, reason: string) {
  const v = await getJson<{ status: string; lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${visitId}`);
  if (v.status !== 'open') return;
  for (const l of v.lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason });
  await send(page, 'post', `/api/frontdesk/visits/${visitId}/cancel`, { reason });
}

/** 收掉一间房上还在住的入住单（店主）：在手牌账单上作废房费、退押金后撤销入住，来访一并撤销 */
async function clearStay(page: Page, roomNo: string, reason: string) {
  const t = await tileOf(page, roomNo);
  if (!t?.stay) return;
  const s = await getJson<StayDetail>(page, `/api/rooms/stays/${t.stay.id}`);
  for (const c of s.charges.filter((x) => x.lineStatus === 'active')) await send(page, 'post', `/api/frontdesk/lines/${c.lineId}/void`, { reason });
  // 退押金和收款一样要先开班（现金从当班的钱箱退）
  if (s.depositBalance > 0) await ensureShift(page);
  for (const m of s.depositByMethod.filter((x) => x.balance > 0)) {
    await send(page, 'post', `/api/rooms/stays/${s.id}/refunds`, { clientKey: randomUUID(), method: m.method, amount: m.balance, reason });
  }
  await send(page, 'post', `/api/rooms/stays/${s.id}/cancel`, { reason });
  await clearVisit(page, s.visitId, reason);
}

/** 前台接待一位男宾（接口办理，按默认票种），返回手牌与来访 */
async function checkinGuest(page: Page, label: string) {
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const tag = board.tags
    .filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit)
    .map((t) => t.code)
    .reverse()[0]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag, zone: 'male', guestLabel: label }] });
  const visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;
  return { tag, visitId };
}

/** 店主：专用房型（第一个在后台页面上建）、房间都准备好，开启客房、规则恢复默认；收掉上次中断留下的入住，房间都打扫好 */
async function prepare(page: Page) {
  let admin = await getJson<RoomsAdmin>(page, '/api/admin/rooms');
  if (!admin.types.some((t) => t.name === DAILY.name)) {
    await page.goto('/admin/rooms');
    await expect(page.getByTestId('rooms-rules-card')).toContainText('客房功能');
    await page.getByTestId('subnav-types').click();
    await page.getByTestId('rooms-type-new').click();
    await page.getByTestId('rooms-type-name').fill(DAILY.name);
    await page.getByTestId('rooms-type-price').fill(String(DAILY.price / 100));
    await page.getByTestId('rooms-type-save').click();
    await expect(page.getByTestId(`rooms-type-${DAILY.name}`)).toContainText('¥288 / 晚');
    admin = await getJson<RoomsAdmin>(page, '/api/admin/rooms');
  }
  for (const [i, t] of [DAILY, HOURLY].entries()) {
    const old = admin.types.find((x) => x.name === t.name);
    const body = { name: t.name, kind: t.kind, price: t.price, blockMinutes: t.blockMinutes, sortOrder: 9000 + i, active: true };
    if (!old) admin = await send<RoomsAdmin>(page, 'post', '/api/admin/rooms/types', body);
    else if (!old.active || old.price !== t.price || old.sortOrder !== body.sortOrder) admin = await send<RoomsAdmin>(page, 'put', `/api/admin/rooms/types/${old.id}`, body);
  }
  for (const [i, r] of ROOMS.entries()) {
    const old = admin.rooms.find((x) => x.roomNo === r.roomNo);
    const body = { roomNo: r.roomNo, floor: FLOOR, roomTypeId: admin.types.find((t) => t.name === r.type)!.id, sortOrder: i, active: true };
    if (!old) admin = await send<RoomsAdmin>(page, 'post', '/api/admin/rooms/rooms', body);
    else if (!old.active || old.roomTypeId !== body.roomTypeId || old.floor !== FLOOR) admin = await send<RoomsAdmin>(page, 'put', `/api/admin/rooms/rooms/${old.id}`, body);
  }
  await send(page, 'put', '/api/admin/rooms/rules', RULES);
  for (const r of ROOMS) {
    await clearStay(page, r.roomNo, 'E2E：收掉上次留下的');
    const t = await tileOf(page, r.roomNo);
    if (t.status !== 'vacant') await send(page, 'put', `/api/rooms/${t.id}/housekeeping`, { status: 'clean' });
  }
}

/** 收尾：收掉还在住的入住单、房间打扫好（店主）；关闭客房功能 */
async function cleanup(page: Page) {
  for (const r of ROOMS) {
    await clearStay(page, r.roomNo, 'E2E：收尾');
    const t = await tileOf(page, r.roomNo);
    if (t && t.status !== 'vacant') await send(page, 'put', `/api/rooms/${t.id}/housekeeping`, { status: 'clean' });
  }
  const res = await page.request.put('/api/admin/rooms/rules', { data: { ...RULES, enabled: false } });
  expect(res.ok(), await res.text()).toBe(true);
}

test.describe('S7 客房', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改规则的流程只在门店电脑尺寸执行一次');
  test.setTimeout(300_000);

  test('入住响应丢失：刷新后顶部仍提醒待确认，「去处理」回到入住对话框，查回已生效、只入住一次', async ({ page }) => {
    let visit: number | null = null;
    await login(page, 'linlan');
    try {
      await prepare(page);
      await relogin(page, 'xiaozhou');
      await ensureShift(page);
      const g = await checkinGuest(page, 'E2E 断网');
      visit = g.visitId;
      // 入住请求真实到达服务器并生效，但浏览器收不到响应；查回也先连不上
      await page.route(
        '**/api/rooms/checkin',
        async (route) => {
          await route.fetch();
          await route.abort('connectionreset');
        },
        { times: 1 },
      );
      await page.route('**/api/frontdesk/ops/*', (route) => route.abort('connectionreset'));
      await page.goto('/crm/rooms');
      await openCard(page, R1);
      const dialog = page.getByRole('dialog').filter({ hasText: `入住 · ${R1}` });
      await dialog.getByTestId('room-checkin-tag').fill(g.tag);
      await dialog.getByTestId('room-checkin-label').fill('E2E 断网');
      await dialog.getByTestId('room-checkin-submit').click();
      await expect(dialog.getByTestId('pending-op')).toContainText(`房 ${R1}`);
      await expect(dialog.getByTestId('room-checkin-submit')).toBeDisabled();
      // 刷新后顶部提醒仍在 → 去处理：回到 E2E-01 的入住对话框
      await page.reload();
      const banner = page.getByTestId('frontdesk-pending-banner');
      await expect(banner).toContainText(`房 ${R1}`);
      await expect(banner).toContainText('客房入住');
      await banner.getByRole('button', { name: '去处理' }).click();
      await expect(page).toHaveURL(/\/room-center/);
      const again = page.getByRole('dialog').filter({ hasText: `入住 · ${R1}` });
      await expect(again.getByTestId('pending-op')).toContainText(`房 ${R1}`);
      // 网络恢复：查回已生效，只入住一次
      await page.unroute('**/api/frontdesk/ops/*');
      await again.getByTestId('pending-check').click();
      await expect(page.getByText(`${R1} 已入住`)).toBeVisible();
      await expect(page.getByTestId('stay-detail')).toBeVisible();
      await expect(banner).toHaveCount(0);
      const board = await getJson<RoomBoard>(page, '/api/rooms');
      expect(board.rooms.filter((r) => r.roomNo === R1 && r.stay).map((r) => [r.stay!.guestLabel, r.stay!.tagCode])).toEqual([['E2E 断网', g.tag]]);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await relogin(page, 'linlan');
      await cleanup(page);
      if (visit !== null) await clearVisit(page, visit, 'E2E：收尾');
    }
  });

  test('房价刚改过：入住被拒绝后对话框里的房价跟着刷新，填的内容还在，再确认就按新房价入住（v0.7.5）', async ({ page }) => {
    let visit: number | null = null;
    await login(page, 'linlan');
    const typeOf = async () => (await getJson<RoomsAdmin>(page, '/api/admin/rooms')).types.find((x) => x.name === DAILY.name)!;
    const setPrice = async (price: number) => {
      const t = await typeOf();
      await send(page, 'put', `/api/admin/rooms/types/${t.id}`, { name: t.name, kind: t.kind, price, blockMinutes: t.blockMinutes, sortOrder: t.sortOrder, active: true });
    };
    try {
      await prepare(page);
      const g = await checkinGuest(page, 'E2E 改价');
      visit = g.visitId;
      await page.goto('/crm/rooms');
      await openCard(page, R1);
      const dialog = page.getByRole('dialog').filter({ hasText: `入住 · ${R1}` });
      await expect(dialog).toContainText('¥288 / 晚');
      await dialog.getByTestId('room-checkin-tag').fill(g.tag);
      await dialog.getByTestId('room-checkin-label').fill('E2E 改价');
      // 对话框开着时后台把房价改成 ¥300：确认被拒绝，对话框里的房价跟着刷新，不用关掉重开
      await setPrice(30000);
      await dialog.getByTestId('room-checkin-submit').click();
      await expect(dialog).toContainText('房价刚刚改为 ¥300.00');
      await expect(dialog).toContainText('¥300 / 晚');
      await expect(dialog.getByTestId('room-checkin-tag')).toHaveValue(g.tag);
      await dialog.getByTestId('room-checkin-submit').click();
      await expect(page.getByText(`${R1} 已入住`)).toBeVisible();
      const tile = await tileOf(page, R1);
      expect(tile.stay).toMatchObject({ guestLabel: 'E2E 改价', tagCode: g.tag });
      expect((await getJson<StayDetail>(page, `/api/rooms/stays/${tile.stay!.id}`)).rate).toBe(30000);
    } finally {
      await setPrice(DAILY.price);
      await cleanup(page);
      if (visit !== null) await clearVisit(page, visit, 'E2E：收尾');
    }
  });
});

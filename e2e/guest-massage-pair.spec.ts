// 对客按摩电视的绑定（店主 2026-12-23，docs/ROOM_TERMINAL.md 第 11 节，GM10–GM14）：电视不登录，打开就大字显示 6 位终端号；
// 管理员在后台「包房终端」页输入终端号、选房间确认，电视几秒内自动进入对客页面；刷新页面照样进（不用登录）；后台解绑后电视重新出号。
// 用例自己建一间客房 Q392（空间台账里没有就导入）与一个终端号账号，开头先解绑这间房上在用的电视与终端（重跑不受上一次影响）。
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { GuestMassageDevicesView, GuestMassagePositions } from '../src/shared/guest-massage-device';
import type { TerminalAdminView } from '../src/shared/room-terminal';
import type { SpaceLedger } from '../src/shared/spaces';
import { passPortal } from './portal';

const ROOM = 'Q392';

async function request<T>(ctx: APIRequestContext, method: 'get' | 'post', path: string, data?: unknown): Promise<T> {
  const response = await ctx[method](path, data === undefined ? undefined : { data });
  expect(response.ok(), `${method} ${path} → ${response.status()} ${response.ok() ? '' : await response.text()}`).toBe(true);
  return response.json();
}

async function login(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

/** 专用的客房：空间台账里没有就导入；这间房上在用的电视、终端先解绑 */
async function prepareRoom(owner: APIRequestContext) {
  const ledger = await request<SpaceLedger>(owner, 'get', '/api/admin/spaces');
  if (!ledger.spaces.some((s) => s.code === ROOM)) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${ROOM},客房,2,E2E 对客按摩电视,,E2E 对客按摩电视,E2E`].join('\r\n');
    await request(owner, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-guest-massage-pair.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
  }
  const tvs = await request<GuestMassageDevicesView>(owner, 'get', '/api/guest-massage/devices');
  for (const d of tvs.devices.filter((x) => x.spaceLabel.startsWith(ROOM))) await request(owner, 'post', `/api/guest-massage/devices/${d.id}/unbind`, {});
  const terminals = await request<TerminalAdminView>(owner, 'get', '/api/room-terminals');
  for (const t of terminals.terminals.filter((x) => x.room.code === ROOM)) await request(owner, 'post', `/api/room-terminals/${t.id}/unbind`, {});
}

test('对客按摩电视：电视出终端号，后台输入选房间，电视自动进入、刷新不用登录、解绑后重新出号', async ({ page, browser, baseURL }, info) => {
  test.skip(info.project.name !== '门店电脑', '有写入的流程只跑一次，电视另开一个 1280 × 720 的浏览器');
  test.setTimeout(90_000);
  const owner = page.request;
  await login(page, 'linlan', 'yuzu2026');
  await passPortal(page);
  await prepareRoom(owner);
  // 本店要有一个终端号账号（电视背后的经办人；电视不用它登录）
  await request(owner, 'post', '/api/staff', { username: `e2egm${randomUUID().slice(0, 6)}`, displayName: 'E2E 对客终端号', role: 'room_terminal', duties: [] });

  const tv = await browser.newContext({ baseURL, viewport: { width: 1280, height: 720 }, hasTouch: true, locale: 'zh-CN' });
  try {
    const screen = await tv.newPage();
    // 电视：不登录，直接出终端号
    await screen.goto('/guest-massage/room');
    await expect(screen.getByTestId('gm-pair-screen')).toContainText('这台电视还没绑位置');
    const code = (await screen.getByTestId('gm-pair-code').innerText()).replace(/\s+/g, '');
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);

    // 后台：输入终端号（小写、带空格也认）→ 看到是哪只 APK → 选房型、房间 → 确认
    await page.goto('/crm/room-terminals');
    const card = page.getByTestId('gm-devices-card');
    await card.getByTestId('gm-device-code').fill(`${code.slice(0, 3).toLowerCase()} ${code.slice(3)}`);
    await card.getByTestId('gm-device-lookup').click();
    await expect(card.getByTestId('gm-device-found')).toContainText('包房按摩');
    const positions = await request<GuestMassagePositions>(owner, 'get', '/api/guest-massage/devices/positions');
    const type = positions.types.find((t) => t.rooms.some((r) => r.code === ROOM));
    expect(type, `${ROOM} 要在能绑的位置里`).toBeTruthy();
    await card.getByTestId(`gm-device-type-${type!.key}`).click();
    await card.getByTestId(`gm-device-room-${ROOM}`).click();
    await card.getByTestId('gm-device-bind').click();
    await expect(card).toContainText('电视几秒内自动进入');
    const row = card.getByTestId('gm-devices').getByRole('row').filter({ hasText: ROOM });
    await expect(row).toContainText('包房按摩');

    // 黄色操作区按位置搜索已绑设备：支持房号大小写、空态提示与清空恢复
    const searchInput = card.getByTestId('gm-device-location-search');
    await searchInput.fill(ROOM.toLowerCase());
    await expect(row).toBeVisible();
    await searchInput.fill('NO_SUCH_ROOM_999');
    await expect(card.getByTestId('gm-devices-empty-search')).toBeVisible();
    await card.getByTestId('gm-device-location-clear').click();
    await expect(row).toBeVisible();

    // 同房再绑一台包房钟控（6 位免登设备码）：另开免登录页面 /room-terminal?panel=1（APK 云端热页入口），
    // 自动出 6 位设备码 → 后台查到「包房钟控」并绑定 → 面板热页免登录自动进入钟控主屏 → 后台解绑自动退回 6 位设备码页
    const panelPage = await tv.newPage();
    await panelPage.goto('/room-terminal?panel=1');
    await expect(panelPage.getByTestId('rt-panel-pair-screen')).toContainText('这台包房钟控面板还没绑房间');
    const panelCode = (await panelPage.getByTestId('rt-panel-pair-code').innerText()).replace(/\s+/g, '');
    expect(panelCode).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);

    await card.getByTestId('gm-device-code').fill(panelCode);
    await card.getByTestId('gm-device-lookup').click();
    await expect(card.getByTestId('gm-device-found')).toContainText('包房钟控');
    await card.getByTestId('gm-device-position-search').fill(ROOM);
    await card.getByTestId(`gm-device-room-${ROOM}`).click();
    await card.getByTestId('gm-device-bind').click();
    await expect(card).toContainText('面板几秒内自动进入');
    await searchInput.fill(`${ROOM} 包房钟控`);
    const panelRow = card.getByTestId('gm-devices').getByRole('row').filter({ hasText: '包房钟控' });
    await expect(panelRow).toContainText(ROOM);
    await expect(card.getByTestId('gm-devices').getByRole('row').filter({ hasText: '包房按摩' })).toHaveCount(0);

    // 包房钟控热页免账号自动进入主屏（绝不跳 /login，且隐藏自助换房与退出登录按钮），刷新不掉绑
    await expect(panelPage.getByTestId('room-terminal')).toBeVisible({ timeout: 15_000 });
    await expect(panelPage.getByTestId('room-terminal')).toContainText(ROOM);
    await expect(panelPage.getByTestId('rt-change-room')).toHaveCount(0);
    await expect(panelPage.getByRole('button', { name: '退出登录' })).toHaveCount(0);
    await panelPage.reload();
    await expect(panelPage.getByTestId('room-terminal')).toContainText(ROOM);
    await expect(panelPage).toHaveURL(/\/room-terminal/);

    await panelRow.getByRole('button', { name: '解绑' }).click();
    await expect(panelRow).toHaveCount(0);
    await expect(card).toContainText('那台面板会重新显示 6 位设备码');
    await panelPage.reload();
    await expect(panelPage.getByTestId('rt-panel-pair-code')).toBeVisible({ timeout: 15_000 });
    await panelPage.close();
    await card.getByTestId('gm-device-location-clear').click();
    await expect(row).toBeVisible();

    // 电视：几秒内自动进入对客页面；刷新照样进，不出登录页
    await expect(screen.getByTestId('guest-massage-room')).toBeVisible({ timeout: 15_000 });
    await screen.reload();
    await expect(screen.getByTestId('guest-massage-room')).toBeVisible();
    await expect(screen).toHaveURL(/\/guest-massage\/room$/);

    // 后台解绑：电视刷新后重新出号（新号）
    await row.getByRole('button', { name: '解绑' }).click();
    await expect(card).toContainText('已解绑');
    await screen.reload();
    await expect(screen.getByTestId('gm-pair-code')).toBeVisible();
    expect((await screen.getByTestId('gm-pair-code').innerText()).replace(/\s+/g, '')).not.toBe(code);
  } finally {
    await tv.close();
  }
});

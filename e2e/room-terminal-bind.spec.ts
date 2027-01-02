// 包房终端在设备上绑房间（店主 2026-12-14《技师板块包房终端需求》，docs/ROOM_TERMINAL.md 第 2 节，BT13–BT15）：
// 全店一个终端号，两台设备用它登录，在设备上 ① 选房型 ② 选房号 ③ 确认；第二台选到已经有终端的房间，确认框写「换成这台」，
// 确认后第一台回到选房间。用例自己建终端号与一间足浴房 Q391（空间台账里没有就导入），开头先解绑这间上在用的终端（重跑不受上一次影响）。
// 另有一条只读的（假数据，不写库）：一间房两位技师都在钟上，框开着时先开框的那一钟在别处结束了，框不换成同房另一位（内测复盘，2027-01-01）。
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import type { TerminalAdminView, TerminalBindOptions, TerminalSession, TerminalView } from '../src/shared/room-terminal';
import type { SpaceLedger } from '../src/shared/spaces';
import { loginToMain, passPortal } from './portal';

const ROOM = 'Q391';
const PASSWORD = 'room-terminal-e2e-2026';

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

/** 专用的足浴房：空间台账里没有就导入 */
async function ensureRoom(owner: APIRequestContext) {
  const ledger = await request<SpaceLedger>(owner, 'get', '/api/admin/spaces');
  if (ledger.spaces.some((s) => s.code === ROOM)) return;
  const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${ROOM},足浴,1,E2E 包房终端,,E2E 包房终端,E2E`].join('\r\n');
  await request(owner, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-room-terminal-bind.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
}

/** 小维面板的大小（BT12：先按 1024 × 600 横屏） */
async function device(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL, viewport: { width: 1024, height: 600 }, hasTouch: true, locale: 'zh-CN' });
  return { context, page: await context.newPage() };
}

/** 在设备上：① 选 V312 所在的房型 ② 点 V312，打开确认框 */
async function pickRoom(page: Page) {
  await expect(page.getByTestId('rt-bind')).toBeVisible();
  const options = await request<TerminalBindOptions>(page.request, 'get', '/api/room-terminal/rooms');
  expect(options.device.canBind).toBe(true);
  const type = options.types.find((t) => t.rooms.some((r) => r.code === ROOM));
  expect(type, `${ROOM} 要在可绑的房间里`).toBeTruthy();
  await page.getByTestId(`rt-bind-type-${type!.key}`).click();
  await page.getByTestId(`rt-bind-room-${ROOM}`).click();
  await expect(page.getByTestId('rt-bind-summary')).toContainText(type!.label);
  await expect(page.getByTestId('rt-bind-summary')).toContainText(ROOM);
}

test('一个终端号绑两台设备：设备上选房型房号确认，第二台换成这台以后第一台回到选房间', async ({ page, browser, baseURL }, info) => {
  test.skip(info.project.name !== '门店电脑', '有写入的流程只跑一次，设备另开 1024 × 600 的浏览器');
  test.setTimeout(90_000);
  const owner = page.request;
  const username = `e2ert${randomUUID().slice(0, 6)}`;
  await login(page, 'linlan', 'yuzu2026');
  await passPortal(page);

  await ensureRoom(owner);
  const before = await request<TerminalAdminView>(owner, 'get', '/api/room-terminals');
  for (const t of before.terminals.filter((x) => x.room.code === ROOM)) await request(owner, 'post', `/api/room-terminals/${t.id}/unbind`, {});
  const { temporaryPassword } = await request<{ id: number; temporaryPassword: string }>(owner, 'post', '/api/staff', {
    username,
    displayName: `E2E 终端号 ${username}`,
    role: 'room_terminal',
    duties: [],
  });

  const first = await device(browser, baseURL);
  const second = await device(browser, baseURL);
  try {
    // 第一台：首次登录改密码，直接进终端页；没绑房间只出选房间
    await login(first.page, username, temporaryPassword);
    await expect(first.page.getByRole('heading', { name: '设置你的密码' })).toBeVisible();
    await first.page.locator('#cur').fill(temporaryPassword);
    await first.page.locator('#new').fill(PASSWORD);
    await first.page.locator('#confirm').fill(PASSWORD);
    await first.page.getByRole('button', { name: '保存新密码' }).click();
    await expect(first.page).toHaveURL(/\/room-terminal$/, { timeout: 30_000 });
    await pickRoom(first.page);
    await expect(first.page.getByTestId('rt-bind-confirm')).toContainText('绑到');
    await first.page.getByTestId('rt-bind-confirm').click();
    await expect(first.page.getByTestId('rt-bind')).toHaveCount(0);
    await expect(first.page.getByTestId('rt-change-room')).toBeVisible();
    await expect(first.page.getByTestId('room-terminal').locator('header')).toContainText(ROOM);

    // 第二台：同一个终端号登录，看不到第一台的房间；选 V312 要「换成这台」
    await login(second.page, username, PASSWORD);
    await expect(second.page).toHaveURL(/\/room-terminal$/, { timeout: 30_000 });
    await pickRoom(second.page);
    await expect(second.page.getByTestId('rt-bind-confirm')).toContainText('换成这台');
    await second.page.getByTestId('rt-bind-confirm').click();
    await expect(second.page.getByTestId('rt-bind')).toHaveCount(0);
    await expect(second.page.getByTestId('room-terminal').locator('header')).toContainText(ROOM);

    // 第一台被换下来：再取数据就回到选房间。没绑房间时默认翻在第一个房型上，别的用例导入的样例房间（locations 先跑时的「按摩房」）
    // 可能排在 Q391 那一类前面：先翻到 Q391 那一类再看（#695 的 CI 与 main 上 locations → room-terminal-bind 连跑都红过）
    await first.page.reload();
    await expect(first.page.getByTestId('rt-bind')).toBeVisible();
    const again = await request<TerminalBindOptions>(first.page.request, 'get', '/api/room-terminal/rooms');
    const backType = again.types.find((t) => t.rooms.some((r) => r.code === ROOM));
    expect(backType, `${ROOM} 要在可绑的房间里`).toBeTruthy();
    await first.page.getByTestId(`rt-bind-type-${backType!.key}`).click();
    await expect(first.page.getByTestId(`rt-bind-room-${ROOM}`)).toContainText('已有终端 · 在线'); // 现在是第二台的

    // 后台：只剩一台绑着 V312，按设备绑的；终端号一栏写着 1 台设备
    const after = await request<TerminalAdminView>(owner, 'get', '/api/room-terminals');
    const rows = after.terminals.filter((t) => t.room.code === ROOM);
    expect(rows.map((t) => [t.account, t.byDevice])).toEqual([[username, true]]);
    expect(after.accounts?.find((a) => a.username === username)?.devices).toBe(1);
    await page.goto('/crm/room-terminals');
    await expect(page.getByTestId(`rta-account-${username}`)).toBeVisible();
    for (const t of rows) await request(owner, 'post', `/api/room-terminals/${t.id}/unbind`, {});
  } finally {
    await first.context.close();
    await second.context.close();
  }
});

/** 一张上钟中的假钟单（只在页面里，不进库） */
function fakeServing(id: number, techNo: string): TerminalSession {
  const now = Date.now();
  return {
    id,
    sessionNo: `E2ERT${id}`,
    technicianId: id + 1000,
    techNo,
    techName: `E2E 终端技师${techNo}`,
    visitId: id + 2000,
    tagHint: `*${id % 100}`,
    itemId: 990500,
    itemName: 'E2E 终端足疗',
    callType: 'rotation',
    clocks: 1,
    minutes: 60,
    status: 'serving',
    createdAt: new Date(now - 20 * 60_000).toISOString(),
    startedAt: new Date(now - 15 * 60_000).toISOString(),
    pausedAt: null,
    pauseId: null,
    pausedSeconds: 0,
    plannedEnd: new Date(now + 45 * 60_000).toISOString(),
    unitPrice: 19800,
    perClockMinutes: 60,
    clockCategory: 'single',
  };
}

test('一间房两位技师都在钟上：「下钟 / 加钟 / 暂停 / 换人」框开着时那一钟在别处结束了，框关上、说一句，不换成同房另一位的钟', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '假数据、只读，门店电脑跑一次');
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1024, height: 600 });
  await loginToMain(page, 'linlan');
  const a = fakeServing(990318, 'T18');
  const b = fakeServing(990326, 'T26');
  let sessions = [a, b];
  const sent: string[] = [];
  const view = (): TerminalView => ({
    serverTime: new Date().toISOString(),
    terminal: { id: 990001, note: '', byDevice: true },
    room: { id: 990002, code: 'E2ERT', displayName: 'E2E 终端房', label: 'E2E 终端房', businessType: '足浴', capacity: 2, floorCode: 'L3' },
    sessions,
    requests: [],
    calls: [],
  });
  await page.route('**/api/room-terminal', (route) => route.fulfill({ json: view() }));
  for (const url of ['**/api/room-terminal/sessions/*/*', '**/api/room-terminal/requests']) {
    await page.route(url, async (route) => {
      sent.push(new URL(route.request().url()).pathname);
      await route.fulfill({ json: view() });
    });
  }
  await page.goto('/room-terminal');
  const rowOf = (s: TerminalSession) => page.getByTestId(`rt-session-${s.id}`);
  const dialog = page.getByRole('dialog');
  await expect(rowOf(a)).toBeVisible({ timeout: 30_000 });

  for (const what of ['finish', 'extend', 'pause', 'more'] as const) {
    sessions = [a, b];
    await expect(rowOf(a)).toBeVisible({ timeout: 15_000 });
    await rowOf(a).click();
    await expect(page.getByTestId('rt-serving')).toContainText('T18 号');
    await page.getByTestId(`rt-${what}`).click();
    // 框里写着是哪位技师（原来暂停计时那一框没写）
    await expect(dialog, `${what}：框里写是谁`).toContainText('T18 号');
    // 钟房把 T18 这一钟下了：下一次取数（5 秒一次）就没有这一张了
    sessions = [b];
    await expect(rowOf(a)).toHaveCount(0, { timeout: 15_000 });
    expect((await dialog.allInnerTexts()).join(), `${what}：框里不能换成 T26 号`).not.toContain('T26 号');
    await expect(dialog, `${what}：框关上`).toHaveCount(0);
    await expect(page.getByTestId('rt-notice')).toContainText('T18 号');
    await expect(page.getByTestId('rt-notice')).toContainText('已经结束了');
    // 中间也不替人换成 T26 号（手指正要点的「恢复计时」「下钟」会落到他那一钟上）：点左边选了才是他
    await expect(page.getByTestId('rt-serving')).toHaveCount(0);
    await expect(page.getByTestId('rt-pick')).toContainText('点左边');
    await rowOf(b).click();
    await expect(page.getByTestId('rt-serving')).toContainText('T26 号');
  }
  expect(sent, '一笔都没发').toEqual([]);

  // 正常的照旧：给 T26 号下钟，框一直是他，确认后 5 秒发的是他那一钟；T18 又在也不换
  await page.getByTestId('rt-finish').click();
  await expect(dialog).toContainText('T26 号');
  sessions = [a, b];
  await expect(rowOf(a)).toBeVisible({ timeout: 15_000 });
  await expect(dialog).toContainText('T26 号');
  await page.getByTestId('rt-finish-confirm').click();
  await expect(page.getByTestId('rt-undo')).toContainText('T26 号');
  await expect(page.getByTestId('rt-notice')).toContainText('T26 号已下钟', { timeout: 15_000 });
  expect(sent).toEqual([`/api/room-terminal/sessions/${b.id}/finish`]);
});

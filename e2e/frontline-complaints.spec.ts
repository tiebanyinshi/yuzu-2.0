// 前端线第三波 · 客诉台账（新版，docs/FRONTLINE_COMPLAINTS.md）：8.3.18 起新版换到原地址 /crm/complaints（/crm/new/complaints 跳过来），旧版在 /crm/complaints-old。
//   ① 新地址能打开：台账、右边一栏、底部整页唯一的输入框与一排键都在；页头「旧版客诉台账」回原地址；侧栏「新版」一栏有「客诉台账」；
//      别的 F 键提示键位；全程没有弹窗（只读）；
//   ② 主流程（会登记、处理，只在门店电脑跑）：自己登记一位客人 → F2 → 敲牌号 → 1 客诉 → 写内容回车 → 「刚刚」写清、台账多一行「待处理」→
//      Enter 写处理结果 → 「刚刚」写「处理完了」、接口里这一条已处理；
//   ③ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给这位客人的牌绑专用芯片号（E2EC61 开头），
//      没在问的时候滴卡 = 敲了牌号（筛出这张牌的），再滴「本次已刷」；F2 问手牌时滴卡填进去；问类型时以 1 开头的卡号不把第 1 项按下去；
//      没绑的写「没绑手牌」；人手 150 毫秒一个字敲 8 位回车照旧是敲的字。走完解绑；
//   ④ 三台目标设备与 1024×768（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）。
//   ⑤ 结果待确认（只在门店电脑跑）：登记时服务器出错 → 右下那一问里敲字回车不发请求（审稿 must），选 1 查回核对过了、台账只有一条；
// 依赖演示数据（店主 linlan，演示密码取 src/server/seed.ts 的 DEMO_PASSWORD；仅独立演示库）。
// 记的备注收尾时撤下（备注只追加，台账「全部」里划掉显示），来访撤销，芯片号解绑，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { BoardTag } from '../src/shared/frontdesk';
import type { ComplaintLedger } from '../src/shared/frontdesk-v8223';
import { DEMO_PASSWORD } from '../src/server/seed';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = process.env.YUZU_DEMO_PASSWORD ?? DEMO_PASSWORD;
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.18 起新版换到原地址（docs/FRONTLINE_MERGE.md），旧版在 /crm/complaints-old
const NEW_URL = '/crm/complaints';
const SIZES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 } },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 } },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 } },
  { name: '1024×768', viewport: { width: 1024, height: 768 } },
  { name: '商米 V3', viewport: { width: 360, height: 800 } },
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

/** 登记一位女宾（不结账，留在店里）；挑没绑芯片号的空牌，随机挑，免得和别的用例撞 */
async function checkin(page: Page, label: string): Promise<{ code: string; visitId: number; tagId: number }> {
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const pool = await getJson<{ id: number; code: string; cardUid: string | null }[]>(page, '/api/frontdesk/tags');
  const free = board.tags.filter(
    (t) => t.zone === 'female' && t.kind === 'normal' && t.active && !t.locked && !t.visit && t.serviceStatus === 'normal' && !pool.find((x) => x.code === t.code)?.cardUid,
  );
  const tag = free[Math.floor(Math.random() * free.length)]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'female', guestLabel: label }] });
  const visit = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag.code)!.visit!;
  return { code: tag.code, visitId: visit.id, tagId: pool.find((x) => x.code === tag.code)!.id };
}

/** 收尾：这位客人身上用例记的备注撤下（备注只追加），来访撤销 */
async function tearDown(page: Page, visitId: number | null, prefix: string) {
  if (visitId === null) return;
  const day = (await getJson<{ today: string }>(page, '/api/business-day')).today;
  const ledger = await getJson<ComplaintLedger>(page, `/api/frontdesk/complaints?from=${day}&to=${day}&status=all`);
  for (const r of ledger.rows.filter((x) => x.visitId === visitId && x.note.startsWith(prefix) && !x.removed))
    await send(page, 'post', `/api/frontdesk/remarks/${r.remarkId}/remove`, { visitId, reason: 'E2E 收拾' });
  const res = await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E 收拾' } });
  expect([200, 409]).toContain(res.status());
}

/** 人手敲字的间隔：比读卡器慢（deskCard.ts 认 50 毫秒以内、或 8 位以上 120 毫秒以内的一串加回车） */
const HAND_DELAY = 150;
async function typeHand(page: Page, text: string) {
  await page.keyboard.type(text, { delay: HAND_DELAY });
}
/** 中文内容一次打进去（输入法上屏），再回车 */
async function typeNote(page: Page, text: string) {
  await page.getByTestId('complaints-input').focus();
  await page.keyboard.insertText(text);
  await page.keyboard.press('Enter');
}

/** 键盘式读卡器：快的 8 毫秒一个字；慢的用 CDP 带时间戳发（同 frontline-leisure.spec.ts） */
async function swipe(page: Page, uid: string, gapMs = 8) {
  if (gapMs <= 20) {
    await page.keyboard.type(uid, { delay: gapMs });
    await page.keyboard.press('Enter');
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    const t0 = Date.now() + 20;
    const keys = [...uid, 'Enter'];
    for (let i = 0; i < keys.length; i++) {
      const at = t0 + i * gapMs;
      const wait = at - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const k = keys[i]!;
      const key = k === 'Enter' ? { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' } : { key: k, text: k, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) };
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, timestamp: at / 1000 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: key.key, windowsVirtualKeyCode: key.windowsVirtualKeyCode, timestamp: (at + 5) / 1000 });
    }
  } finally {
    await cdp.detach();
  }
}

test.describe('前端线 · 客诉台账（新版）', () => {
  test('新地址能打开：三块都在、一排键、页头回旧版、侧栏有入口；别的 F 键有提示', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('complaints-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('complaints-main')).toBeVisible();
    await expect(page.getByTestId('complaints-side')).toBeVisible();
    await expect(page.getByTestId('complaints-recent')).toContainText('还没有登记、处理');
    await expect(page.getByTestId('complaints-filters')).toContainText('没处理');
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('complaints-input')).toBeFocused();
    if (!isMobile) for (const k of ['处理', 'F2 登记', 'F9 打印台账', '选一条', 'Tab 换状态']) await expect(page.getByTestId('complaints-keys')).toContainText(k);
    await expect(page.getByTestId('complaints-old')).toHaveAttribute('href', '/crm/complaints-old');
    // 换过去了：侧栏「新版」一栏不再列，由主导航的「客诉台账」进
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-complaints')).toHaveCount(0);
    await page.keyboard.press('F4');
    await expect(page.getByText('F4 在这一页没有用')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 旧版在 -old
    await page.getByTestId('complaints-old').click();
    await expect(page).toHaveURL(/\/crm\/complaints-old$/);
    await expect(page.getByTestId('complaints-print')).toBeVisible();
    await expect(page.getByTestId('complaints-desk')).toHaveCount(0);
  });

  test('主流程：F2 → 牌号 → 客诉 → 内容回车 → 台账多一行「待处理」→ Enter 写处理结果 → 已处理', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、处理，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const prefix = `E2E前端线客诉${randomUUID().slice(0, 6)}`;
    let visitId: number | null = null;
    try {
      const g = await checkin(page, 'E2E前端线客诉');
      visitId = g.visitId;
      await page.goto(NEW_URL);
      await expect(page.getByTestId('complaints-desk')).toBeVisible();
      const ask = page.getByTestId('complaints-ask');

      await page.keyboard.press('F2');
      await expect(ask).toContainText('登记 · 1/3 手牌');
      await typeHand(page, g.code);
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('登记 · 2/3 类型');
      await expect(ask).toContainText(`手牌 ${g.code} · E2E前端线客诉 · 在店`);
      await page.keyboard.press('1');
      await expect(ask).toContainText('登记 · 3/3 内容');
      const note = `${prefix} 嫌水温低`;
      await typeNote(page, note);
      await expect(page.getByTestId('complaints-recent')).toContainText(`登记了客诉：手牌 ${g.code}`);
      const day = (await getJson<{ today: string }>(page, '/api/business-day')).today;
      const row = (await getJson<ComplaintLedger>(page, `/api/frontdesk/complaints?from=${day}&to=${day}&status=all`)).rows.find((r) => r.note === note)!;
      expect(row).toMatchObject({ tag: '客诉', scope: 'single', visitId: g.visitId, resolved: null });
      await expect(page.getByTestId(`complaint-status-${row.remarkId}`)).toHaveText(/待处理/);
      await expect(page.getByTestId('complaints-detail-name')).toContainText(g.code);

      // Enter 处理：写结果，标了不能改
      await page.getByTestId(`complaint-${row.remarkId}`).click();
      await page.keyboard.press('Enter');
      await expect(ask).toContainText(`处理客诉 · 手牌 ${g.code}`);
      await typeNote(page, `${prefix} 调了水温，已道歉`);
      await expect(page.getByTestId('complaints-recent')).toContainText(`客诉处理完了：手牌 ${g.code}`);
      await expect(page.getByTestId(`complaint-${row.remarkId}`)).toHaveCount(0);
      const after = (await getJson<ComplaintLedger>(page, `/api/frontdesk/complaints?from=${day}&to=${day}&status=resolved`)).rows.find((r) => r.remarkId === row.remarkId);
      expect(after?.resolved?.note).toBe(`${prefix} 调了水温，已道歉`);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page, visitId, prefix);
    }
  });

  test('结果待确认：那一问里敲字回车不提交（只认 1 查回、2 按原内容重提），选 1 查回核对过了', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const prefix = `E2E前端线客诉${randomUUID().slice(0, 6)}`;
    let visitId: number | null = null;
    try {
      const g = await checkin(page, 'E2E前端线客诉');
      visitId = g.visitId;
      await page.goto(NEW_URL);
      await expect(page.getByTestId('complaints-desk')).toBeVisible();
      const ask = page.getByTestId('complaints-ask');
      // 请求到了服务器、回应丢了：服务器其实记上了，页面收到 500
      await page.route('**/api/frontdesk/visits/*/remarks', async (route) => {
        await route.fetch();
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'E2E：服务器出错' } }) });
      });
      await page.keyboard.press('F2');
      await typeHand(page, g.code);
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('登记 · 2/3 类型');
      await page.keyboard.press('1');
      await expect(ask).toContainText('登记 · 3/3 内容');
      const note = `${prefix} 断网那一笔`;
      await typeNote(page, note);
      await expect(ask).toContainText('结果待确认', { timeout: 20_000 });
      await page.unroute('**/api/frontdesk/visits/*/remarks');

      let posts = 0;
      page.on('request', (r) => {
        if (r.method() === 'POST' && /\/api\/frontdesk\/visits\/\d+\/remarks/.test(r.url())) posts++;
      });
      await typeNote(page, '查回');
      await expect(page.getByText('没有「查回」这一项')).toBeVisible();
      await expect(ask).toContainText('结果待确认');
      expect(posts).toBe(0);

      await page.keyboard.press('1');
      await expect(page.getByTestId('complaints-recent')).toContainText('核对过了');
      expect(posts).toBe(0);
      const day = (await getJson<{ today: string }>(page, '/api/business-day')).today;
      const rows = (await getJson<ComplaintLedger>(page, `/api/frontdesk/complaints?from=${day}&to=${day}&status=all`)).rows.filter((r) => r.note === note);
      expect(rows).toHaveLength(1);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, visitId, prefix);
    }
  });
});

test.describe('前端线 · 客诉台账（新版）· 刷卡', () => {
  test.setTimeout(120_000);
  const CARD = { guest: 'E2EC61001', unbound: 'E2EC61009' } as const;
  const poolOf = (page: Page) => getJson<{ id: number; code: string; cardUid: string | null }[]>(page, '/api/frontdesk/tags');
  const bindCard = async (page: Page, id: number, cardUid: string | null) => {
    const res = await page.request.put(`/api/frontdesk/tags/${id}/card`, { data: { cardUid } });
    expect(res.ok(), `绑卡 ${id} ${cardUid} → ${res.status()} ${await res.text()}`).toBe(true);
  };
  const unbindAll = async (page: Page) => {
    for (const t of (await poolOf(page)).filter((x) => x.cardUid && Object.values(CARD).includes(x.cardUid as (typeof CARD)[keyof typeof CARD]))) await bindCard(page, t.id, null);
  };

  test('滴卡 = 敲牌号：筛出这张牌、重复「本次已刷」；登记问手牌时填进去；数字开头的卡号不选项；没绑的写原因；手敲 8 位照旧', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    let visitId: number | null = null;
    try {
      const g = await checkin(page, 'E2E前端线客诉刷卡');
      visitId = g.visitId;
      await bindCard(page, g.tagId, CARD.guest);
      await page.goto(NEW_URL);
      await expect(page.getByTestId('complaints-filters')).toBeVisible();
      const input = page.getByTestId('complaints-input');
      const ask = page.getByTestId('complaints-ask');

      // 没在问：滴卡 = 敲了牌号，输入框是牌号（不是卡号）；再滴「本次已刷」
      await page.getByRole('heading', { name: '客诉台账' }).click();
      await swipe(page, CARD.guest);
      await expect(input).toHaveValue(g.code);
      await swipe(page, CARD.guest);
      await expect(page.getByText(`${g.code} 本次已刷`).first()).toBeVisible();

      // F2：问手牌，空着回车就是这张；没绑的卡写原因、还在问
      await page.keyboard.press('F2');
      await expect(ask).toContainText(`空着回车 = ${g.code}`);
      await swipe(page, CARD.unbound);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      await expect(ask).toContainText('登记 · 1/3 手牌');
      // 慢的读卡器（80 毫秒一个字）滴这张：填进去，问类型
      await swipe(page, CARD.guest, 80);
      await expect(ask).toContainText(`登记 · 2/3 类型`);
      await expect(ask).toContainText(`手牌 ${g.code}`);
      await expect(input).toHaveValue('');
      // 同一次登记再滴：本次已刷；以 1 开头的卡号不把第 1 项按下去
      await swipe(page, CARD.guest);
      await expect(page.getByText(`${g.code} 本次已刷`).first()).toBeVisible();
      await swipe(page, '1357924680');
      await page.waitForTimeout(400);
      await expect(ask).toContainText('登记 · 2/3 类型');
      await expect(input).toHaveValue('');
      // Esc 一步步退出，不记
      await page.keyboard.press('Escape');
      await expect(ask).toContainText('登记 · 1/3 手牌');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);

      // 手输照旧：每个字 150 毫秒敲 8 位回车，是敲的字（当筛），不当刷卡
      await page.keyboard.press('Escape');
      await input.focus();
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await page.keyboard.press('Enter');
      await expect(page.getByText('没有对得上「12345678」的', { exact: true })).toBeVisible();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await tearDown(page, visitId, 'E2E前端线客诉');
    }
  });
});

test.describe('前端线 · 客诉台账（新版）· 尺寸', () => {
  test('三台目标设备与 1024×768 下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量五个尺寸，只在门店电脑这一组跑一次');
    for (const d of SIZES) await checkSize(browser, d.viewport);
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('complaints-desk')).toBeVisible();
    await expect(page.getByTestId('complaints-input')).toBeVisible();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

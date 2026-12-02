// 前端线第三波 · 泡池（新版，docs/FRONTLINE_POOL.md）：新地址 /crm/new/pool，旧版照旧在 /crm/pool。
//   ① 新地址能打开：左边队的页签与排位表、右边一栏、底部整页唯一的输入框与一排键都在；页头「旧版泡池」回原地址；侧栏「新版」一栏有「泡池」；
//      敲一样都对不上的有提示；F9（等候）提示暂未开放；F2 提示在这一页没有用；
//   ② 完整流程（会派钟、下钟，只在门店电脑跑）：自己建的技师类型「E2E前端线·男汤」「E2E前端线·女汤」、技师、价目表「泡池」分类的项目 →
//      敲手牌 → 输首字母 → 不刷工牌直接回车 = 轮钟派给轮到的 → 点「刚刚」选中他按 F5 下钟 → 再开一单输工号 = 点钟 → 回车下钟；
//      女宾手牌在男汤：右下问一句，Esc 不下单；再来一次回车确认能接着下单；
//   ③ 刷卡（需求方 2026-12-01，只在门店电脑跑）：给这条用例的客人、另一位在店客人和一位技师绑专用的芯片号（E2ECC 开头），
//      键盘式读卡器（快、慢）：第一步滴手牌 = 敲牌号，框里不留卡号；同一单再滴「本次已刷」；还没选项目滴工牌提示先输项目；
//      第三步滴别的手牌「这是手牌，不是工牌」、滴没绑的卡「没绑技师工牌」、滴工牌 = 点钟派给他；人手 150 毫秒一个字敲 8 位照旧是敲的字。走完解绑；
//   ③′ 锁牌外出（只在门店电脑跑）：收预售锁住一位客人的手牌 → 第一步敲牌号就拦下、写锁到几点；解锁以后能开单。没开班的临时开、收尾交掉；
//   ④ 三台目标设备与平板横屏的五个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
// CI 的浏览器验收每条通道一个新库、只灌五块演示数据：用到的技师类型、技师、项目都自己建，名字带 E2E前端线；技师功能关着就临时打开，跑完恢复；
// 技师类型的清单跑完放回原样，技师停用、项目停用；钟下掉，挂的项目作废、来访撤销，可重复执行（cli check 能过）。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import type { ClockroomBoard } from '../src/shared/clockroom';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const NEW_URL = '/crm/new/pool';
const KIND_M = 'E2E前端线·男汤';
const KIND_F = 'E2E前端线·女汤';
/** 价目表「泡池」分类的项目（需求方 5 C：页面只列这个分类）；首字母 e2eqdxcb，敲「qdxcb」只对得上它 */
const ITEM = { name: 'E2E前端线搓背', category: '泡池', price: 8800, durationMinutes: 40, technicianRequired: true };
const TECHS = [
  { techNo: 'P71', name: 'E2E前端线搓背甲', gender: 'male', kind: KIND_M },
  { techNo: 'P72', name: 'E2E前端线搓背乙', gender: 'male', kind: KIND_M },
  { techNo: 'P75', name: 'E2E前端线搓背丙', gender: 'female', kind: KIND_F },
] as const;

const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 } },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 } },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 } },
  { name: '平板横屏', viewport: { width: 1024, height: 768 } },
  { name: '商米 V3', viewport: { width: 360, height: 800 } },
] as const;

// 这一页要技师功能开着（侧栏入口、页面都看 session.technicians）：关着的就临时打开，这个文件跑完恢复原样（照 frontline-tablet 的 diningWasOff）
let techWasOff = false;
async function ownerRequest(): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL: BASE });
  const r = await api.post('/api/auth/login', { data: { username: 'linlan', password: PASSWORD } });
  if (!r.ok()) throw new Error(`店主登录失败（${r.status()}）`);
  return api;
}
test.beforeAll(async () => {
  const api = await ownerRequest();
  const res = await api.get('/api/admin/technicians');
  expect(res.ok(), `/api/admin/technicians → ${res.status()}`).toBe(true);
  techWasOff = !((await res.json()) as { rules: { enabled: boolean } }).rules.enabled;
  if (techWasOff) expect((await api.put('/api/admin/technicians/rules', { data: { enabled: true } })).ok(), '临时打开技师功能').toBe(true);
  await api.dispose();
});
test.afterAll(async () => {
  if (!techWasOff) return;
  const api = await ownerRequest();
  await api.put('/api/admin/technicians/rules', { data: { enabled: false } });
  await api.dispose();
});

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

type AdminTech = { id: number; techNo: string; name: string; gender: 'male' | 'female'; grade: string; kind: string; active: boolean };
const clockOf = (page: Page) => getJson<ClockroomBoard>(page, '/api/clockroom');

/** 建好要用的：技师类型（加进清单）、三位技师（启用、上牌）、泡池项目；返回原来的类型清单，用完放回 */
async function setUp(page: Page): Promise<string[]> {
  const { kinds } = await getJson<{ kinds: string[] }>(page, '/api/technician-admin');
  const want = [...kinds.filter((k) => k !== KIND_M && k !== KIND_F), KIND_M, KIND_F];
  await send(page, 'put', '/api/technician-admin/kinds', { kinds: want });
  const admin = await getJson<{ technicians: AdminTech[] }>(page, '/api/admin/technicians');
  for (const t of TECHS) {
    const old = admin.technicians.find((x) => x.techNo === t.techNo);
    const body = { name: t.name, gender: t.gender, grade: 'standard', kind: t.kind, active: true };
    if (!old) await send(page, 'post', '/api/admin/technicians', { ...body, techNo: t.techNo });
    else if (!old.active || old.kind !== t.kind) await send(page, 'put', `/api/admin/technicians/${old.id}`, body);
  }
  const clock = await clockOf(page);
  for (const t of TECHS) {
    const c = clock.technicians.find((x) => x.techNo === t.techNo)!;
    if (c.state !== 'on') await send(page, 'post', `/api/clockroom/technicians/${c.id}/state`, { action: 'sign_in' });
  }
  type Items = { items: { id: number; name: string; active: boolean }[] };
  const item = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name);
  if (!item) await send(page, 'post', '/api/items', ITEM);
  else if (!item.active) await send(page, 'put', `/api/items/${item.id}`, { ...ITEM, active: true });
  return kinds;
}

/** 收拾：这几位技师手上的钟下掉；客人挂的项目作废、来访撤销；技师停用、项目停用、类型清单放回 */
async function tearDown(page: Page, kinds: string[] | null, tags: string[]) {
  const clock = await clockOf(page);
  const ours = new Set(clock.technicians.filter((t) => TECHS.some((x) => x.techNo === t.techNo)).map((t) => t.id));
  for (const s of clock.sessions.filter((x) => ours.has(x.technicianId))) {
    if (s.status === 'serving') await send(page, 'post', `/api/clockroom/sessions/${s.id}/finish`);
    else await send(page, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E 收拾' });
  }
  const fb = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  for (const tag of tags) {
    const visit = fb.tags.find((t) => t.code === tag)?.visit;
    if (!visit) continue;
    const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${visit.id}`);
    if (v.status !== 'open') continue;
    for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
    await send(page, 'post', `/api/frontdesk/visits/${visit.id}/cancel`, { reason: 'E2E 收拾' });
  }
  const admin = await getJson<{ technicians: AdminTech[] }>(page, '/api/admin/technicians');
  for (const t of TECHS) {
    const a = admin.technicians.find((x) => x.techNo === t.techNo);
    if (a?.active) await send(page, 'put', `/api/admin/technicians/${a.id}`, { name: a.name, gender: a.gender, grade: a.grade, kind: a.kind, active: false });
  }
  type Items = { items: { id: number; name: string; active: boolean }[] };
  const item = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name);
  if (item?.active) await send(page, 'put', `/api/items/${item.id}`, { ...ITEM, active: false });
  if (kinds) await send(page, 'put', '/api/technician-admin/kinds', { kinds: kinds.filter((k) => k !== KIND_M && k !== KIND_F) });
}

/** 发几张牌（不结账，留在店里） */
async function checkin(page: Page, zone: 'male' | 'female', label: string) {
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const tag = board.tags.filter((t) => t.zone === zone && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone, guestLabel: label }] });
  return tag.code;
}

/**
 * 人手敲字的间隔（毫秒）。新版认刷卡（deskCard.ts）把字间隔 50 毫秒以内、至少 4 位、回车结束的一串认作键盘式读卡器，
 * 至少 8 位的一串间隔放宽到 120 毫秒；这里敲的都不到 8 位，按 90 毫秒一个字（同 frontline-rooms.spec.ts）
 */
const HAND_DELAY = 90;
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
}

/**
 * 键盘式读卡器：快的（默认，8 毫秒一个字）用键盘直接打；慢的（例如 80 毫秒）用 CDP 带时间戳发键，
 * 页面里量到的间隔就是给的值（同 frontline-leisure.spec.ts）
 */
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

/** 打开新版泡池、换到男汤那一队（E2E前端线·男汤） */
async function openMale(page: Page) {
  await page.goto(NEW_URL);
  await expect(page.getByTestId('pool-desk')).toBeVisible();
  const tab = page.getByTestId(`pool-tab-${KIND_M}`);
  await expect(tab).toBeVisible();
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('pool-title')).toHaveText('泡池 · 男汤');
}

test.describe('前端线 · 泡池（新版）', () => {
  test('新地址能打开：三块都在、一排键、页头回旧版、侧栏有入口；对不上的有提示；等候暂未开放', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('pool-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('pool-main')).toBeVisible();
    await expect(page.getByTestId('pool-side')).toBeVisible();
    await expect(page.getByTestId('pool-recent')).toContainText('还没有操作');
    await expect(page.getByTestId('pool-wait')).toContainText('暂未开放');
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('pool-input')).toBeFocused();
    if (!isMobile) for (const k of ['Enter', 'F5 下钟', 'F9 派等候', 'Esc 退一步', '选师傅']) await expect(page.getByTestId('pool-keys')).toContainText(k);
    await expect(page.getByTestId('pool-old')).toHaveAttribute('href', '/crm/pool');
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-pool')).toBeAttached();

    await typeEnter(page, 'zz?');
    await expect(page.getByTestId('pool-hint')).toContainText('没有找到「zz?」');
    await page.keyboard.press('F9');
    await expect(page.getByTestId('pool-hint')).toContainText('暂未开放');
    await page.keyboard.press('F2');
    await expect(page.getByTestId('pool-hint')).toContainText('F2 在这一页没有用');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 旧版原地址还是旧页面
    await page.getByTestId('pool-old').click();
    await expect(page).toHaveURL(/\/crm\/pool$/);
    await expect(page.getByTestId('pool-page')).toBeVisible();
  });

  test('完整流程：手牌 → 首字母 → 回车轮钟派给轮到的 → 下钟；输工号点钟；女宾手牌在男汤先问一句', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会派钟、下钟，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    let kinds: string[] | null = null;
    const tags: string[] = [];
    try {
      kinds = await setUp(page);
      tags.push(await checkin(page, 'male', 'E2E 前端线泡池甲'), await checkin(page, 'male', 'E2E 前端线泡池乙'), await checkin(page, 'female', 'E2E 前端线泡池丙'));
      const [tagA, tagB, tagF] = tags as [string, string, string];
      await openMale(page);
      await expect(page.getByTestId('pool-rule')).toContainText('钟房规则，全店一条');
      await expect(page.getByTestId('pool-row-P71')).toBeVisible();
      await expect(page.getByTestId('pool-row-P72')).toBeVisible();
      await expect(page.locator('[data-state="轮到"]')).toHaveCount(1);
      const nextNo = (await page.locator('[data-state="轮到"]').getAttribute('data-testid'))!.replace('pool-row-', '');

      // 一 手牌 → 二 首字母 → 三 不刷工牌直接回车：轮钟派给轮到的
      await typeEnter(page, tagA);
      await expect(page.getByTestId('pool-order-tag')).toContainText(tagA);
      await typeEnter(page, 'qdxcb');
      await expect(page.getByTestId('pool-order-item')).toContainText(ITEM.name);
      await expect(page.getByTestId('pool-order-tech')).toContainText(`轮到 ${nextNo}`);
      await page.keyboard.press('Enter');
      const recent = page.getByTestId('pool-recent');
      await expect(recent).toContainText(`手牌 ${tagA} ${ITEM.name} 派给 ${nextNo}`);
      await expect(recent).toContainText('轮钟');
      await expect(recent).toContainText('¥88.00 挂到手牌');
      await expect(page.getByTestId(`pool-row-${nextNo}`)).toHaveAttribute('data-state', '在做');
      await expect(page.getByTestId('pool-order-tag')).toContainText('刷手牌或输牌号');

      // 点「刚刚」选中他，F5 下钟
      await recent.click();
      await expect(page.getByTestId('pool-tech')).toContainText(nextNo);
      await page.keyboard.press('F5');
      await expect(recent).toContainText(`${nextNo} ${TECHS.find((t) => t.techNo === nextNo)!.name} 下钟（手牌 ${tagA}`);
      await expect(page.getByTestId(`pool-row-${nextNo}`)).not.toHaveAttribute('data-state', '在做');
      // 「今天做了 n 个」照服务端（派钟挂账那一刻已经算进去，下钟不再加）
      const today = (await clockOf(page)).technicians.find((t) => t.techNo === nextNo)!.todayClocks;
      await expect(recent).toContainText(`今天做了 ${today} 个`);

      // 输工号 = 点钟（需求方 2 A）；选中在做的回车下钟（需求方 4 A）
      await typeEnter(page, tagB);
      await typeEnter(page, 'qdxcb');
      await typeEnter(page, 'P72');
      await expect(recent).toContainText(`手牌 ${tagB} ${ITEM.name} 派给 P72`);
      await expect(recent).toContainText('点钟');
      await expect(page.getByTestId('pool-tech')).toContainText('P72');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('P72 E2E前端线搓背乙 下钟');

      // 女宾手牌在男汤：问一句，Esc 不下单；再来一次回车确认能接着下单，Esc 两下退掉
      await typeEnter(page, tagF);
      const ask = page.getByTestId('pool-ask');
      await expect(ask).toContainText(`手牌 ${tagF} 是女宾，这里是男汤`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('pool-hint')).toContainText('重新刷客人手牌');
      await expect(page.getByTestId('pool-order-tag')).toContainText('刷手牌或输牌号');
      await typeEnter(page, tagF);
      await expect(ask).toContainText('是女宾');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pool-order-tag')).toContainText('不是男汤的客人');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('pool-hint')).toContainText('已取消这一单');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page, kinds, tags);
    }
  });
});

test.describe('前端线 · 泡池（新版）· 锁牌外出', () => {
  test('锁牌外出的手牌第一步就拦下、写锁到几点；解锁以后能开单', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会收预售、锁牌，只在门店电脑尺寸跑一次');
    test.setTimeout(90_000);
    await login(page, 'linlan');
    let kinds: string[] | null = null;
    const tags: string[] = [];
    // 锁牌前要收预售（现金 ¥1.00），收款要在班次里：没开班就临时开一个（200 是这里开的，409 是本来就开着），收尾只关自己开的
    const shiftRes = await page.request.post('/api/shifts', { data: { openingCash: 0 } });
    expect([200, 409], await shiftRes.text()).toContain(shiftRes.status());
    const opened = shiftRes.status() === 200;
    let visitId: number | null = null;
    try {
      kinds = await setUp(page);
      tags.push(await checkin(page, 'male', 'E2E 前端线泡池锁牌'));
      const tag = tags[0]!;
      visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;
      await send(page, 'post', `/api/frontdesk/visits/${visitId}/away-lock`, { clientKey: randomUUID(), minutes: 60, deposit: { amount: 100, method: 'cash' } });
      await openMale(page);
      await typeEnter(page, tag);
      await expect(page.getByTestId('pool-hint')).toContainText(`手牌 ${tag} 锁牌外出中（锁到`);
      await expect(page.getByTestId('pool-hint')).toContainText('客人回来先到收银台解锁');
      await expect(page.getByTestId('pool-order-tag')).toContainText('刷手牌或输牌号');
      await send(page, 'post', `/api/frontdesk/visits/${visitId}/away-unlock`, { clientKey: randomUUID() });
      await typeEnter(page, tag);
      await expect(page.getByTestId('pool-order-tag')).toContainText(tag);
      await page.keyboard.press('Escape');
    } finally {
      // 收拾：还锁着的解锁，预售（押金）退掉，再撤来访；临时开的班交掉
      if (visitId !== null) {
        const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${visitId}`);
        if (v.awayLock) await send(page, 'post', `/api/frontdesk/visits/${visitId}/away-unlock`, { clientKey: randomUUID() });
        for (const d of (v.deposits ?? []).filter((x) => x.status === 'held')) await send(page, 'post', `/api/frontdesk/deposits/${d.id}/refund`, { clientKey: randomUUID() });
      }
      await tearDown(page, kinds, tags);
      if (opened) {
        const { shift } = await getJson<{ shift: { id: number; summary: { cash: { expected: number } } } | null }>(page, '/api/shifts/current');
        if (shift) {
          const expected = shift.summary.cash.expected;
          const closed = await page.request.post(`/api/shifts/${shift.id}/close`, { data: { countedCash: expected, expectedCash: expected, note: 'E2E：前端线泡池锁牌用例临时开的班' } });
          expect(closed.ok(), await closed.text()).toBe(true);
        }
      }
    }
  });
});

test.describe('前端线 · 泡池（新版）· 刷卡', () => {
  // 这条用例专用的芯片号（前缀 E2ECC），走完解绑
  const CARD = { guest: 'E2ECC0001', other: 'E2ECC0002', badge: 'E2ECC0101', unbound: 'E2ECC0009' } as const;
  type PoolTag = { id: number; code: string; cardUid: string | null };
  const poolOf = (page: Page) => getJson<PoolTag[]>(page, '/api/frontdesk/tags');
  const unbindAll = async (page: Page) => {
    for (const t of (await poolOf(page)).filter((x) => x.cardUid && Object.values(CARD).includes(x.cardUid as (typeof CARD)[keyof typeof CARD])))
      await send(page, 'put', `/api/frontdesk/tags/${t.id}/card`, { cardUid: null });
    const clock = await clockOf(page);
    const p72 = clock.technicians.find((t) => t.techNo === 'P72');
    if (p72) await send(page, 'put', `/api/technicians/${p72.id}/card`, { uid: null });
  };

  test('第一步滴手牌 = 敲牌号；重复「本次已刷」；第三步滴手牌「不是工牌」、没绑的「没绑技师工牌」、滴工牌 = 点钟；人手敲 8 位照旧', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会派钟、绑卡，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    let kinds: string[] | null = null;
    const tags: string[] = [];
    try {
      kinds = await setUp(page);
      await unbindAll(page);
      tags.push(await checkin(page, 'male', 'E2E 前端线泡池刷卡甲'), await checkin(page, 'male', 'E2E 前端线泡池刷卡乙'));
      const [tagA, tagB] = tags as [string, string];
      const pool = await poolOf(page);
      await send(page, 'put', `/api/frontdesk/tags/${pool.find((x) => x.code === tagA)!.id}/card`, { cardUid: CARD.guest });
      await send(page, 'put', `/api/frontdesk/tags/${pool.find((x) => x.code === tagB)!.id}/card`, { cardUid: CARD.other });
      const p72 = (await clockOf(page)).technicians.find((t) => t.techNo === 'P72')!;
      await send(page, 'put', `/api/technicians/${p72.id}/card`, { uid: CARD.badge });

      await openMale(page);
      await expect(page.getByTestId('pool-row-P72')).toBeVisible();
      const input = page.getByTestId('pool-input');
      const hint = page.getByTestId('pool-hint');
      const orderTag = page.getByTestId('pool-order-tag');

      // 人手 150 毫秒一个字敲 8 位再回车：照旧是敲的字（没有找到），不当刷卡
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await page.keyboard.press('Enter');
      await expect(hint).toContainText('没有找到「12345678」');
      // 第一步滴客人的手牌（快）：开一单，框里没有卡号
      await swipe(page, CARD.guest);
      await expect(orderTag).toContainText(tagA);
      await expect(input).toHaveValue('');
      // 同一单再滴：不再读
      await swipe(page, CARD.guest);
      await expect(hint).toHaveText(`${tagA} 本次已刷`);
      // 还没选项目就滴工牌（慢）：先输项目
      await swipe(page, CARD.badge, 80);
      await expect(hint).toContainText('先输项目首字母，第三步再刷工牌');
      await expect(input).toHaveValue('');
      await typeEnter(page, 'qdxcb');
      await expect(page.getByTestId('pool-order-item')).toContainText(ITEM.name);
      // 第三步滴别的客人的手牌：这是手牌，不是工牌；没绑的卡：没绑技师工牌
      await swipe(page, CARD.other);
      await expect(hint).toContainText(`这是手牌 ${tagB}，不是工牌`);
      await swipe(page, CARD.unbound, 80);
      await expect(hint).toContainText('没绑技师工牌');
      await expect(orderTag).toContainText(tagA);
      await expect(input).toHaveValue('');
      // 滴工牌（慢的读卡器）= 点钟派给他
      await swipe(page, CARD.badge, 80);
      const recent = page.getByTestId('pool-recent');
      await expect(recent).toContainText(`手牌 ${tagA} ${ITEM.name} 派给 P72`);
      await expect(recent).toContainText('点钟');
      await expect(input).toHaveValue('');
      await page.keyboard.press('F5');
      await expect(recent).toContainText('P72 E2E前端线搓背乙 下钟');
      await expect(page.getByText(/没有找到「E2ECC/)).toHaveCount(0);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await tearDown(page, kinds, tags);
    }
  });
});

test.describe('前端线 · 泡池（新版）· 三台目标设备', () => {
  test('五个尺寸下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量五个尺寸，只在门店电脑这一组跑一次');
    for (const d of DEVICES) await checkSize(browser, d.viewport);
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('pool-desk')).toBeVisible();
    await expect(page.getByTestId('pool-input')).toBeVisible();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

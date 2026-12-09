// 前端线第三波 · 泡池（新版，docs/FRONTLINE_POOL.md）：8.3.19 起新版换到原地址 /crm/pool（/crm/new/pool 跳过来）；
// 8.3.23 起旧版删了（店主 2026-12-03 QM9），/crm/pool-old 跳回原地址。
//   ① 新地址能打开：左边队的页签与排位表、右边一栏、底部整页唯一的输入框与一排键都在；页头没有「旧版」按钮、-old 跳回原地址；侧栏「新版」一栏不再列；
//      敲一样都对不上的有提示；F9（等候）提示暂未开放；F2 提示在这一页没有用；
//   ② 完整流程（会派钟、下钟，只在门店电脑跑）：自己建的技师类型「E2E前端线·男汤」「E2E前端线·女汤」、技师、价目表「泡池」分类的项目 →
//      敲手牌 → 输首字母 → 不刷工牌直接回车 = 轮钟派给轮到的 → 点「刚刚」选中他按 F5 下钟 → 再开一单输工号 = 点钟 → 回车下钟；
//      （12.08 第 2 批：门店开着泡池准备期时派的钟先「准备中」，下钟之前先按一下 F5 / 回车确认到岗上钟）
//      女宾手牌在男汤：右下问一句，Esc 不下单；再来一次回车确认能接着下单；
//   ③ 刷卡（需求方 2026-12-01，只在门店电脑跑）：给这条用例的客人、另一位在店客人和一位技师绑专用的芯片号（E2ECC 开头），
//      键盘式读卡器（快、慢）：第一步滴手牌 = 敲牌号，框里不留卡号；同一单再滴「本次已刷」；还没选项目滴工牌提示先输项目；
//      第三步滴别的手牌「这是手牌，不是工牌」、滴没绑的卡「没绑技师工牌」、滴工牌 = 点钟派给他；人手 150 毫秒一个字敲 8 位照旧是敲的字。走完解绑；
//   ③′ 锁牌外出（只在门店电脑跑）：收预售锁住一位客人的手牌 → 第一步敲牌号就拦下、写锁到几点；解锁以后能开单。没开班的临时开、收尾交掉；
//   ④ 三台目标设备与平板横屏的五个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）；
//   ⑤ 换到原地址之前补的（店主 2026-12-02，docs/FRONTLINE_MERGE.md 第 3 节「泡池」）：点选项目、「需要技师」的项目都能下（不只「泡池」分类）、
//      男汤 / 女汤两个常驻按钮（没建泡池的队也能换边、点钟照样能派）、F6 绑工牌 / 解绑、点钟派给别队 / 别类型的技师（问一句）、读卡器连接状态那一行。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
// CI 的浏览器验收每条通道一个新库、只灌五块演示数据：用到的技师类型、技师、项目都自己建，名字带 E2E前端线；技师功能关着就临时打开，跑完恢复；
// 技师类型的清单跑完放回原样，技师停用、项目停用；钟下掉，挂的项目作废、来访撤销，可重复执行（cli check 能过）。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import type { ClockroomBoard } from '../src/shared/clockroom';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import { expectFits } from './fits';
import { passPortal } from './portal';
import { closeShiftAtExpected } from './shift';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.19 起新版换到原地址（docs/FRONTLINE_MERGE.md），8.3.23 起旧版删了
const NEW_URL = '/crm/pool';
const KIND_M = 'E2E前端线·男汤';
const KIND_F = 'E2E前端线·女汤';
/** 不是泡池的队（类型名不带男汤、女汤）：点钟派给别类型的技师用 */
const KIND_X = 'E2E前端线·足疗';
const OUR_KINDS: string[] = [KIND_M, KIND_F, KIND_X];
/** 价目表「泡池」分类的项目；首字母 e2eqdxcb，敲「qdxcb」只对得上它 */
const ITEM = { name: 'E2E前端线搓背', category: '泡池', price: 8800, durationMinutes: 40, technicianRequired: true };
/** 不在「泡池」分类、需要技师的项目（合并前补的：需要技师的都能下） */
const ITEM_FOOT = { name: 'E2E前端线修脚', category: '足疗', price: 6800, durationMinutes: 30, technicianRequired: true };
/** 两档价的泡池项目（价格不跟技师等级时点了要问档） */
const ITEM_TWO = { name: 'E2E前端线盐浴', category: '泡池', prices: { standard: 9800, professional: 12800 }, durationMinutes: 30, technicianRequired: true };
/** 只限女宾的泡池项目（换到男汤时被清掉） */
const ITEM_LADY = { name: 'E2E前端线牛奶浴', category: '泡池', price: 10800, durationMinutes: 30, gender: 'female', technicianRequired: true };
const ITEMS = [ITEM, ITEM_FOOT, ITEM_TWO, ITEM_LADY] as const;
const TECHS = [
  { techNo: 'P71', name: 'E2E前端线搓背甲', gender: 'male', kind: KIND_M },
  { techNo: 'P72', name: 'E2E前端线搓背乙', gender: 'male', kind: KIND_M },
  { techNo: 'P75', name: 'E2E前端线搓背丙', gender: 'female', kind: KIND_F },
  { techNo: 'P73', name: 'E2E前端线足疗丁', gender: 'male', kind: KIND_X },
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

/**
 * 建好要用的：技师类型（加进清单）、四位技师（启用、上牌）、几样项目；返回原来的类型清单，用完放回。
 * only 给了的只建那几位技师、只加他们的类型（「没有泡池的队」那一条只建别类型的 P73）
 */
async function setUp(page: Page, only?: readonly string[]): Promise<string[]> {
  const techs = TECHS.filter((t) => !only || only.includes(t.techNo));
  const { kinds } = await getJson<{ kinds: string[] }>(page, '/api/technician-admin');
  const want = [...kinds.filter((k) => !OUR_KINDS.includes(k)), ...new Set(techs.map((t) => t.kind))];
  await send(page, 'put', '/api/technician-admin/kinds', { kinds: want });
  const admin = await getJson<{ technicians: AdminTech[] }>(page, '/api/admin/technicians');
  for (const t of techs) {
    const old = admin.technicians.find((x) => x.techNo === t.techNo);
    const body = { name: t.name, gender: t.gender, grade: 'professional', kind: t.kind, active: true };
    if (!old) await send(page, 'post', '/api/admin/technicians', { ...body, techNo: t.techNo });
    else if (!old.active || old.kind !== t.kind) await send(page, 'put', `/api/admin/technicians/${old.id}`, body);
  }
  const clock = await clockOf(page);
  for (const t of techs) {
    const c = clock.technicians.find((x) => x.techNo === t.techNo)!;
    if (c.state !== 'on') await send(page, 'post', `/api/clockroom/technicians/${c.id}/state`, { action: 'sign_in' });
  }
  const all = (await getJson<Items>(page, '/api/catalog?all=1')).items;
  for (const it of ITEMS) {
    const item = all.find((i) => i.name === it.name);
    if (!item) await send(page, 'post', '/api/items', it);
    else if (!item.active) await send(page, 'put', `/api/items/${item.id}`, { ...it, active: true });
  }
  return kinds;
}
type Items = { items: { id: number; name: string; active: boolean }[] };
/** 价目表里这一项的编号（点选项目的按钮 pool-item-<编号>） */
const itemIdOf = async (page: Page, name: string) => (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === name)!.id;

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
  const all = (await getJson<Items>(page, '/api/catalog?all=1')).items;
  for (const it of ITEMS) {
    const item = all.find((i) => i.name === it.name);
    if (item?.active) await send(page, 'put', `/api/items/${item.id}`, { ...it, active: false });
  }
  if (kinds) await send(page, 'put', '/api/technician-admin/kinds', { kinds: kinds.filter((k) => !OUR_KINDS.includes(k)) });
}

/**
 * 12.08 第 2 批（docs/TECH_COMMISSION_1208.md 第 5 节）：门店开着泡池准备期时，泡池派的钟先「准备中」，
 * 选中他按一下（F5 或回车）= 确认到岗上钟，再按一下才下钟；关着的照旧派了就在做
 */
async function confirmArrival(page: Page, key: 'F5' | 'Enter' = 'F5') {
  if (!(await clockOf(page)).rules.prepEnabled) return;
  await expect(page.getByTestId('pool-recent')).toContainText('到了选中他回车确认才上钟计时');
  await page.keyboard.press(key);
  await expect(page.getByTestId('pool-recent')).toContainText('到岗上钟');
}

/** 看板上这一边（男汤 / 女汤）有没有泡池的队：类型清单或在职技师的类型里带「男汤」「女汤」的 */
const hasPoolQueue = (clock: ClockroomBoard, side: '男汤' | '女汤') => [...clock.kinds, ...clock.technicians.filter((t) => t.active).map((t) => t.kind)].some((k) => k.includes(side));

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
  test('新地址能打开：三块都在、一排键、页头没有旧版按钮、-old 跳回原地址、侧栏有入口；对不上的有提示；等候暂未开放', async ({ page, isMobile }) => {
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
    if (!isMobile) for (const k of ['Enter', 'F5 下钟', 'F6 绑工牌', 'F9 派等候', 'Esc 退一步', '选师傅']) await expect(page.getByTestId('pool-keys')).toContainText(k);
    // 读卡器连接状态那一行（合并前补的，共用的 ReaderStatusLine）：CI 没有本机设备服务，店主看得到设备状态，写「读卡器没连上」
    await expect(page.getByTestId('reader-status')).toBeVisible();
    await expect(page.getByTestId('reader-status')).toHaveText(/读卡器已连接|读卡器没连上|读卡器状态看不到/);
    if ((await page.getByTestId('reader-status').textContent())?.includes('没连上')) await expect(page.getByTestId('reader-line')).toContainText('请手输牌号');
    // 男汤 / 女汤两个常驻按钮（合并前补的）：不靠技师类型，没建泡池的队也能换边；Tab 也换
    await expect(page.getByTestId('pool-side-male')).toBeVisible();
    await expect(page.getByTestId('pool-side-female')).toBeVisible();
    const clock = await clockOf(page);
    await page.getByTestId('pool-side-female').click();
    await expect(page.getByTestId('pool-title')).toHaveText('泡池 · 女汤');
    await expect(page.getByTestId('pool-side-female')).toHaveAttribute('aria-checked', 'true');
    if (!hasPoolQueue(clock, '女汤')) await expect(page.getByTestId('pool-empty')).toContainText('这一边还没有泡池的技师队');
    await expect(page.getByTestId('pool-input')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('pool-title')).toHaveText('泡池 · 男汤');
    await expect(page.getByTestId('pool-old')).toHaveCount(0);
    // 换过去了：侧栏「新版」一栏不再列，由主导航的「泡池」进
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-pool')).toHaveCount(0);

    await typeEnter(page, 'zz?');
    await expect(page.getByTestId('pool-hint')).toContainText('没有找到「zz?」');
    await page.keyboard.press('F9');
    await expect(page.getByTestId('pool-hint')).toContainText('暂未开放');
    await page.keyboard.press('F2');
    await expect(page.getByTestId('pool-hint')).toContainText('F2 在这一页没有用');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(desk.locator('input')).toHaveCount(1);
    await expectFits(page);

    // 8.3.23 起旧版删了（店主 2026-12-03 QM9）：页头没有「旧版」按钮，-old（书签、站内通知里还有）跳回原地址
    await page.goto(`${NEW_URL}-old`);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('pool-desk')).toBeVisible();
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
      const prep = (await clockOf(page)).rules.prepEnabled;
      await expect(page.getByTestId(`pool-row-${nextNo}`)).toHaveAttribute('data-state', prep ? '准备中' : '在做');
      await expect(page.getByTestId('pool-order-tag')).toContainText('刷手牌或输牌号');

      // 点「刚刚」选中他；开着准备期的先 F5 确认到岗（上钟计时），再 F5 下钟
      await recent.click();
      await expect(page.getByTestId('pool-tech')).toContainText(nextNo);
      await confirmArrival(page);
      await expect(page.getByTestId(`pool-row-${nextNo}`)).toHaveAttribute('data-state', '在做');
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
      await confirmArrival(page, 'Enter');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('P72 E2E前端线搓背乙 下钟');

      // 点选项目（触屏，合并前补的）：没刷手牌点了写「先刷客人手牌」；刷了手牌点项目 = 输首字母，焦点留在输入框，回车照样轮钟派
      const hint = page.getByTestId('pool-hint');
      const itemBtn = async (name: string) => page.getByTestId(`pool-item-${await itemIdOf(page, name)}`);
      // 没刷手牌时项目按钮标着 aria-disabled（变淡），Playwright 会一直等它能点：强点一下看提示
      await (await itemBtn(ITEM.name)).click({ force: true });
      await expect(hint).toContainText('先刷客人手牌');
      await typeEnter(page, tagA);
      await (await itemBtn(ITEM.name)).click();
      await expect(page.getByTestId('pool-order-item')).toContainText(ITEM.name);
      await expect(page.getByTestId('pool-input')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`手牌 ${tagA} ${ITEM.name} 派给`);
      await confirmArrival(page);
      await page.keyboard.press('F5');
      await expect(recent).toContainText(`下钟（手牌 ${tagA} ${ITEM.name}`);

      // 不在「泡池」分类、需要技师的项目也能下（合并前补的）：点它 → 回车轮钟派 → 下钟
      await typeEnter(page, tagA);
      await (await itemBtn(ITEM_FOOT.name)).click();
      await expect(page.getByTestId('pool-order-item')).toContainText(ITEM_FOOT.name);
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`手牌 ${tagA} ${ITEM_FOOT.name} 派给`);
      await confirmArrival(page);
      await page.keyboard.press('F5');
      await expect(recent).toContainText(`下钟（手牌 ${tagA} ${ITEM_FOOT.name}`);

      // 两档价的项目：价格不跟技师等级时点了问选哪一档（选项能点），跟等级的不问
      const tierByGrade = (await clockOf(page)).techRules.tierByGrade;
      await typeEnter(page, tagA);
      await (await itemBtn(ITEM_TWO.name)).click();
      if (!tierByGrade) {
        await expect(page.getByTestId('pool-ask')).toContainText(`${ITEM_TWO.name} · 选价格档`);
        await page.getByTestId('ask-panel').getByRole('button').nth(1).click();
        await expect(page.getByTestId('pool-order-item')).toContainText('（专业）');
      }
      await expect(page.getByTestId('pool-order-item')).toContainText(ITEM_TWO.name);
      // 已经选了的再点别的项目就换掉（同旧版）
      await (await itemBtn(ITEM.name)).click();
      await expect(page.getByTestId('pool-order-item')).toContainText(ITEM.name);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(hint).toContainText('已取消这一单');
      await expect(page.getByTestId('pool-desk').locator('input')).toHaveCount(1);

      // 男汤 / 女汤按钮：女汤这一边只限女宾的项目能选；点回男汤，选好的女宾项目被清掉
      await page.getByTestId('pool-side-female').click();
      await expect(page.getByTestId('pool-title')).toHaveText('泡池 · 女汤');
      await typeEnter(page, tagF);
      await expect(page.getByTestId('pool-order-tag')).toContainText(tagF);
      await (await itemBtn(ITEM_LADY.name)).click();
      await expect(page.getByTestId('pool-order-item')).toContainText(ITEM_LADY.name);
      await page.getByTestId('pool-side-male').click();
      await expect(page.getByTestId('pool-title')).toHaveText('泡池 · 男汤');
      await expect(hint).toContainText('不在男汤这一边');
      await expect(page.getByTestId('pool-order-item')).not.toContainText(ITEM_LADY.name);
      await expect(await itemBtn(ITEM_LADY.name)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(hint).toContainText('已取消这一单');
      await page.getByTestId(`pool-tab-${KIND_M}`).click();
      await expect(page.getByTestId(`pool-tab-${KIND_M}`)).toHaveAttribute('aria-selected', 'true');

      // 点钟派给别类型的技师（合并前补的）：P73 是「E2E前端线·足疗」的，问一句；Esc 不派，回车按点钟派；选中他按 F5 下钟
      await typeEnter(page, tagB);
      await typeEnter(page, 'qdxcb');
      await typeEnter(page, 'P73');
      await expect(page.getByTestId('pool-ask')).toContainText(`P73 E2E前端线足疗丁 是「${KIND_X}」的，不在这一队`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      expect((await clockOf(page)).technicians.find((t) => t.techNo === 'P73')!.busy).toBeNull();
      await typeEnter(page, 'P73');
      await expect(page.getByTestId('pool-ask')).toContainText('不在这一队');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`手牌 ${tagB} ${ITEM.name} 派给 P73`);
      await expect(recent).toContainText('点钟');
      await expect(page.getByTestId('pool-tech')).toContainText('P73');
      await expect(page.getByTestId('pool-tech')).toContainText(KIND_X);
      const p73 = (await clockOf(page)).technicians.find((t) => t.techNo === 'P73')!;
      expect((await clockOf(page)).sessions.find((x) => x.technicianId === p73.id)?.callType).toBe('designated');
      await confirmArrival(page);
      await page.keyboard.press('F5');
      await expect(recent).toContainText('P73 E2E前端线足疗丁 下钟');
      // 女汤那一队的 P75 在男汤也能点钟派（问同一句）
      await typeEnter(page, tagB);
      await typeEnter(page, 'qdxcb');
      await typeEnter(page, 'P75');
      await expect(page.getByTestId('pool-ask')).toContainText(`P75 E2E前端线搓背丙 是「${KIND_F}」的，不在这一队`);
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`手牌 ${tagB} ${ITEM.name} 派给 P75`);
      await confirmArrival(page);
      await page.keyboard.press('F5');
      await expect(recent).toContainText('P75 E2E前端线搓背丙 下钟');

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

test.describe('前端线 · 泡池（新版）· 没有泡池的队', () => {
  test('这一边没建泡池的技师类型：轮钟派不了，输工号点钟照样能派给别类型的技师', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会派钟、下钟，只在门店电脑尺寸跑一次');
    test.setTimeout(90_000);
    await login(page, 'linlan');
    let kinds: string[] | null = null;
    const tags: string[] = [];
    try {
      // 只建别类型的 P73（「E2E前端线·足疗」，不是泡池的队）；挑一边没有泡池的队的（演示库两边都有就跳过）
      kinds = await setUp(page, ['P73']);
      const clock = await clockOf(page);
      const side = !hasPoolQueue(clock, '男汤') ? 'male' : !hasPoolQueue(clock, '女汤') ? 'female' : null;
      test.skip(side === null, '演示库男汤、女汤都有泡池的技师类型');
      tags.push(await checkin(page, side!, 'E2E 前端线泡池无队'));
      const tag = tags[0]!;
      await page.goto(NEW_URL);
      await expect(page.getByTestId('pool-desk')).toBeVisible();
      await page.getByTestId(`pool-side-${side}`).click();
      await expect(page.getByTestId('pool-title')).toHaveText(`泡池 · ${side === 'male' ? '男汤' : '女汤'}`);
      await expect(page.getByTestId('pool-empty')).toContainText('这一边还没有泡池的技师队');
      await expect(page.getByTestId('pool-empty')).toContainText('点钟可以派给任何在岗技师');
      await typeEnter(page, tag);
      await expect(page.getByTestId('pool-order-tag')).toContainText(tag);
      await page.getByTestId(`pool-item-${await itemIdOf(page, ITEM.name)}`).click();
      await expect(page.getByTestId('pool-order-item')).toContainText(ITEM.name);
      // 直接回车：轮钟派不了
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('pool-hint')).toContainText('轮钟派不了');
      // 输工号：问一句（别类型），回车按点钟派
      await typeEnter(page, 'P73');
      await expect(page.getByTestId('pool-ask')).toContainText(`是「${KIND_X}」的，不在这一队`);
      await page.keyboard.press('Enter');
      const recent = page.getByTestId('pool-recent');
      await expect(recent).toContainText(`手牌 ${tag} ${ITEM.name} 派给 P73 E2E前端线足疗丁（点钟）`);
      await expect(page.getByTestId('pool-tech')).toContainText('P73');
      await confirmArrival(page);
      await page.keyboard.press('F5');
      await expect(recent).toContainText('P73 E2E前端线足疗丁 下钟');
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
          const closed = await closeShiftAtExpected(page.request, shift, 'E2E：前端线泡池锁牌用例临时开的班');
          expect(closed.ok(), await closed.text()).toBe(true);
        }
      }
    }
  });
});

// 刷卡、绑工牌两组用例专用的芯片号（前缀 E2ECC），走完解绑
const CARD = { guest: 'E2ECC0001', other: 'E2ECC0002', badge: 'E2ECC0101', unbound: 'E2ECC0009' } as const;
type PoolTag = { id: number; code: string; cardUid: string | null };
const poolOf = (page: Page) => getJson<PoolTag[]>(page, '/api/frontdesk/tags');
const unbindAll = async (page: Page) => {
  for (const t of (await poolOf(page)).filter((x) => x.cardUid && Object.values(CARD).includes(x.cardUid as (typeof CARD)[keyof typeof CARD])))
    await send(page, 'put', `/api/frontdesk/tags/${t.id}/card`, { cardUid: null });
  const clock = await clockOf(page);
  for (const t of clock.technicians.filter((x) => x.techNo === 'P71' || x.techNo === 'P72')) await send(page, 'put', `/api/technicians/${t.id}/card`, { uid: null });
};

test.describe('前端线 · 泡池（新版）· 刷卡', () => {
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
      await confirmArrival(page);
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

test.describe('前端线 · 泡池（新版）· 绑工牌', () => {
  test('选中师傅按 F6：刷卡填进框里、回车绑上；绑给别人的、手牌的芯片被拒；解绑；芯片号不对重问；不弹窗', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会绑卡，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    let kinds: string[] | null = null;
    try {
      kinds = await setUp(page);
      await unbindAll(page);
      // 一张手牌绑上 E2ECC0001：拿它去绑工牌要被拒（CARD_IS_TAG）
      const tagRow = (await poolOf(page)).find((x) => !x.cardUid)!;
      await send(page, 'put', `/api/frontdesk/tags/${tagRow.id}/card`, { cardUid: CARD.guest });
      const p72 = (await clockOf(page)).technicians.find((t) => t.techNo === 'P72')!;

      await openMale(page);
      await expect(page.getByTestId('pool-keys')).toContainText('F6 绑工牌');
      const ask = page.getByTestId('pool-ask');
      const input = page.getByTestId('pool-input');
      const hint = page.getByTestId('pool-hint');
      const recent = page.getByTestId('pool-recent');

      // 绑上：P72 → F6 → 1 → 刷卡（慢的键盘式读卡器）→ 芯片号填进框里、还没提交 → 回车
      await page.getByTestId('pool-row-P72').click();
      await expect(page.getByTestId('pool-tech')).toContainText('P72');
      await page.keyboard.press('F6');
      await expect(ask).toContainText('工牌 · P72 E2E前端线搓背乙');
      await page.keyboard.press('1');
      await expect(ask).toContainText('刷 P72 E2E前端线搓背乙 的工牌');
      await swipe(page, CARD.badge, 80);
      await expect(input).toHaveValue(CARD.badge);
      await expect(hint).toContainText('刷到芯片号，回车绑上');
      await expect(hint).toHaveAttribute('data-tone', 'ok');
      await expect(page.getByTestId('ask-panel')).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('P72 E2E前端线搓背乙 的工牌已绑上');
      await expect(recent).toHaveAttribute('data-tone', 'ok');
      expect((await getJson<{ id: number }>(page, `/api/pool/technician?uid=${CARD.badge}`)).id).toBe(p72.id);

      // 同一张卡给 P71：服务端拒（已经绑给别的技师），照原话写
      await page.getByTestId('pool-row-P71').click();
      await page.keyboard.press('F6');
      await expect(ask).toContainText('工牌 · P71');
      await page.keyboard.press('1');
      await expect(ask).toContainText('刷 P71');
      await swipe(page, CARD.badge, 80);
      await expect(input).toHaveValue(CARD.badge);
      await page.keyboard.press('Enter');
      await expect(recent).toHaveAttribute('data-tone', 'error');
      await expect(recent).toContainText('已经绑给别的技师');

      // 手牌的芯片：服务端拒（是手牌 … 的芯片）
      await page.keyboard.press('F6');
      await page.keyboard.press('1');
      await expect(ask).toContainText('刷 P71');
      await swipe(page, CARD.guest, 80);
      await expect(input).toHaveValue(CARD.guest);
      await page.keyboard.press('Enter');
      await expect(recent).toHaveAttribute('data-tone', 'error');
      await expect(recent).toContainText(`是手牌 ${tagRow.code} 的芯片`);

      // 手输的芯片号不对：重问；Esc 不绑
      await page.keyboard.press('F6');
      await page.keyboard.press('1');
      await expect(ask).toContainText('刷 P71');
      await typeEnter(page, 'ab');
      await expect(hint).toContainText('芯片号要是 4–32 位数字或字母');
      await expect(ask).toContainText('刷 P71');
      await page.keyboard.press('Escape');
      await expect(hint).toContainText('没绑工牌');

      // 在第一问里输 #工号 换一位
      await page.keyboard.press('F6');
      await expect(ask).toContainText('工牌 · P71');
      await typeEnter(page, '#P72');
      await expect(ask).toContainText('工牌 · P72');

      // 解绑：2 → 确认（回车）→ 已解绑；这张卡不再认 P72
      await page.keyboard.press('2');
      await expect(ask).toContainText('确认解绑 P72 E2E前端线搓背乙 的工牌');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('P72 E2E前端线搓背乙 的工牌已解绑');
      expect((await page.request.get(`/api/pool/technician?uid=${CARD.badge}`)).status()).toBe(404);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('pool-desk').locator('input')).toHaveCount(1);
    } finally {
      await unbindAll(page);
      await tearDown(page, kinds, []);
    }
  });

  test('没有「维护技师名册」权限的岗位（前台 xiaozhou）按 F6：写要店长权限', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '只在门店电脑尺寸跑一次');
    await login(page, 'xiaozhou');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('pool-desk')).toBeVisible();
    await page.keyboard.press('F6');
    await expect(page.getByTestId('pool-hint')).toContainText('绑工牌要「维护技师名册」权限');
    await expect(page.getByTestId('ask-panel')).toHaveCount(0);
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
    await expect(page.getByTestId('reader-status')).toBeVisible();
    await expect(page.getByTestId('pool-side-male')).toBeVisible();
    await expect(page.getByTestId('pool-side-female')).toBeVisible();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

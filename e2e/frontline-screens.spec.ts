// 前端线第三波 · 大屏（新版，docs/FRONTLINE_SCREENS.md）。8.3.55 换到旧版三页的原地址、旧版删了（店主 2026-12-04 QM15）：
// 上钟播报 /crm/announcer、上钟轮播 /crm/tech-board、对客导览 /crm/guide 各是这一页的一块屏，选哪块看地址。
//   ① 原地址能打开：三张屏卡片、整页唯一的输入框、demo 的 F 键；换屏地址跟着换；页头没有「旧版」、侧栏「新版」一栏没有「大屏」（侧栏原入口进）；
//      /crm/new/screens 跳到这台电脑上次看的那块，旧版大屏模式 /guide/screen、钟房里的老地址 /crm/clockroom/announcer 跳到对应的屏；
//      敲一样都对不上的写「没有对得上」；F6 播一条暂未开放；轮播 F2 提示在细调里；导览 F9 待机照柚子；没有「门店设置」的按 F8 被拦；
//   ② 主流程（会派一个钟、重叫、改全店的导览秒数，只在门店电脑跑）：自己建的技师（S81）、项目、在店客人，派钟不马上上钟（叫了还没到）→
//      播报记录写「还没到」→ 输技师号重叫 → Enter 菜单列着重叫 → 休息区屏顶上大字是他、带手牌 → 全屏投屏进退（F10 紧跟 Esc 也退干净、光标回输入框）→ 细调输状态筛、Esc 先清筛选 →
//      导览 F8 就地问改每层秒数（跑完改回原来的）→ F10 全屏投屏、Esc 退出；没有终端在念时另走一遍「由本机播报」、调音量、「本机不再播报」；
//   ③ 刷卡（只在门店电脑跑）：这一页没有敲手牌号的地方，不认刷卡——快、慢两种读卡器打卡号回车：不重叫、不改音量，提示「这一页不认刷卡」；
//      Enter 菜单开着时刷以 1 开头的卡号，不会把第 1 项选上；改秒数那一问里刷卡，不当秒数；
//   ④ 三台目标设备与平板横屏的五个尺寸（docs/DEVICES.md）下三块屏都不横向溢出、轮播排钟顺序最后一行滚得到（在门店电脑这一组里另开窗口，只读）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan、店员 xiaozhou，密码 yuzu2026；仅独立演示库）。
// CI 的浏览器验收每条通道一个新库、只灌五块演示数据：技师、项目自己建，名字带 E2E前端线；技师功能关着就临时打开，跑完恢复；
// 钟作废、挂的项目作废、来访撤销，技师停用、项目停用，导览秒数改回原样，可重复执行（cli check 能过）。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import type { ClockroomBoard } from '../src/shared/clockroom';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import type { GuideData } from '../src/shared/guide';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
/** 三块屏的地址（旧版三页的原地址，frontlinePaths.ts 的 SCREEN_PATHS） */
const AT = { call: '/crm/announcer', rest: '/crm/tech-board', guide: '/crm/guide' } as const;
const ITEM = { name: 'E2E前端线大屏足疗', category: 'E2E前端线', price: 8800, durationMinutes: 60, technicianRequired: true };
const TECH = { techNo: 'S81', name: 'E2E前端线大屏甲', gender: 'female' as const };

const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 } },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 } },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 } },
  { name: '平板横屏', viewport: { width: 1024, height: 768 } },
  { name: '商米 V3', viewport: { width: 360, height: 800 } },
] as const;

// 播报、轮播要技师功能开着（页面看 session.technicians）：关着的就临时打开，这个文件跑完恢复原样（照 frontline-tablet 的 diningWasOff）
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
type Items = { items: { id: number; name: string; active: boolean }[] };
const clockOf = (page: Page) => getJson<ClockroomBoard>(page, '/api/clockroom');

/** 建好要用的：技师（启用、上牌）、要技师的项目；发一张牌、派一个钟（不马上上钟 = 叫了还没到）。返回手牌号与钟单 */
async function setUp(page: Page) {
  const admin = await getJson<{ technicians: AdminTech[] }>(page, '/api/admin/technicians');
  const old = admin.technicians.find((x) => x.techNo === TECH.techNo);
  const body = { name: TECH.name, gender: TECH.gender, grade: 'professional', kind: '', active: true };
  if (!old) await send(page, 'post', '/api/admin/technicians', { ...body, techNo: TECH.techNo });
  else if (!old.active || old.kind !== '') await send(page, 'put', `/api/admin/technicians/${old.id}`, body);
  let clock = await clockOf(page);
  const t = clock.technicians.find((x) => x.techNo === TECH.techNo)!;
  if (t.state !== 'on') await send(page, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: 'sign_in' });
  const found = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name);
  if (!found) await send(page, 'post', '/api/items', ITEM);
  else if (!found.active) await send(page, 'put', `/api/items/${found.id}`, { ...ITEM, active: true });
  const item = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name)!;
  const fb = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const tag = fb.tags.filter((x) => x.zone === 'female' && x.kind === 'normal' && x.active && !x.locked && !x.visit).reverse()[0]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'female', guestLabel: 'E2E 前端线大屏' }] });
  const visit = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((x) => x.code === tag.code)!.visit!;
  await send(page, 'post', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    visitId: visit.id,
    itemId: item.id,
    tier: 'standard',
    quantity: 1,
    technicianId: t.id,
    callType: 'designated',
    startNow: false,
    expectedTotal: ITEM.price,
  });
  clock = await clockOf(page);
  const session = clock.sessions.find((s) => s.technicianId === t.id && s.status === 'waiting')!;
  expect(session, '派了钟、还没上钟').toBeTruthy();
  return { tag: tag.code, techId: t.id, sessionId: session.id };
}

/** 收拾：这位技师手上的钟作废；客人挂的项目作废、来访撤销；技师下牌、停用；项目停用 */
async function tearDown(page: Page, tags: string[]) {
  const clock = await clockOf(page);
  const t = clock.technicians.find((x) => x.techNo === TECH.techNo);
  if (t) {
    for (const s of clock.sessions.filter((x) => x.technicianId === t.id)) {
      if (s.status === 'serving') await send(page, 'post', `/api/clockroom/sessions/${s.id}/finish`);
      else await send(page, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E 收拾' });
    }
  }
  const fb = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  for (const tag of tags) {
    const visit = fb.tags.find((x) => x.code === tag)?.visit;
    if (!visit) continue;
    const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${visit.id}`);
    if (v.status !== 'open') continue;
    for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
    await send(page, 'post', `/api/frontdesk/visits/${visit.id}/cancel`, { reason: 'E2E 收拾' });
  }
  const after = await clockOf(page);
  const me = after.technicians.find((x) => x.techNo === TECH.techNo);
  if (me?.state === 'on') await send(page, 'post', `/api/clockroom/technicians/${me.id}/state`, { action: 'sign_out' });
  const admin = await getJson<{ technicians: AdminTech[] }>(page, '/api/admin/technicians');
  const a = admin.technicians.find((x) => x.techNo === TECH.techNo);
  if (a?.active) await send(page, 'put', `/api/admin/technicians/${a.id}`, { name: a.name, gender: a.gender, grade: a.grade, kind: a.kind, active: false });
  const item = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name);
  if (item?.active) await send(page, 'put', `/api/items/${item.id}`, { ...ITEM, active: false });
}

/** 人手敲字（每个字 90 毫秒，同 frontline-pool.spec.ts） */
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: 90 });
  await page.keyboard.press('Enter');
}

/** 键盘式读卡器：快的 8 毫秒一个字直接打；慢的（80 毫秒）用 CDP 带时间戳发键（同 frontline-leisure.spec.ts） */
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

async function openDesk(page: Page) {
  await page.goto(AT.call);
  await expect(page.getByTestId('screens-desk')).toBeVisible();
  await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'call');
  await expect(page.getByTestId('screens-call')).toBeVisible();
  await page.getByTestId('screens-input').focus();
}

test.describe('前端线 · 大屏（新版）', () => {
  test('原地址能打开：三块屏、一个输入框、demo 的 F 键；换屏地址跟着换、老地址跳过来；没有旧版了；对不上的有提示；暂未开放的写明', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await openDesk(page);
    const desk = page.getByTestId('screens-desk');
    for (const s of ['call', 'rest', 'guide']) await expect(page.getByTestId(`screens-tab-${s}`)).toBeVisible();
    await expect(page.getByTestId('screens-recent')).toContainText('还没有操作');
    await expect(desk.locator('input')).toHaveCount(1);
    if (!isMobile) for (const k of ['F2', '由本机', 'F3 试音', 'F6 播一条', 'F10 全屏投屏', 'Esc 退一步']) await expect(page.getByTestId('screens-keys')).toContainText(k);
    // 旧版删了：页头没有「旧版」；换到原地址的页侧栏「新版」一栏不再列，由侧栏原入口进
    await expect(page.locator('[data-testid^="screens-old"]')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-screens')).toHaveCount(0);

    const hint = page.getByTestId('screens-hint');
    await typeEnter(page, 'zz?');
    await expect(hint).toContainText('没有对得上「zz?」');
    await page.keyboard.press('F6');
    await expect(hint).toContainText('暂未开放');
    // 轮播：F2 在细调里
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'rest');
    await expect(page).toHaveURL(new RegExp(`${AT.rest}$`));
    await expect(page.getByTestId('screens-board-call')).toBeVisible();
    await page.keyboard.press('F2');
    await expect(hint).toContainText('细调里：按 F9');
    // 导览：F9 待机照柚子；输对不上的楼层
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'guide');
    await expect(page).toHaveURL(new RegExp(`${AT.guide}$`));
    await page.keyboard.press('F9');
    await expect(hint).toContainText('只在没有在用的底图时自动放待机视频');
    await typeEnter(page, 'L99');
    await expect(hint).toContainText('没有对得上「L99」的楼层');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 换屏不添浏览记录：后退回到打开大屏以前的那一页
    await page.goBack();
    await expect(page).not.toHaveURL(/\/crm\/(announcer|tech-board|guide)$/);
    // /crm/new/screens 跳到这台电脑上次看的那块（导览）；旧版大屏模式、钟房里的老地址跳到对应的屏
    await page.goto('/crm/new/screens');
    await expect(page).toHaveURL(new RegExp(`${AT.guide}$`));
    await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'guide');
    await page.goto('/guide/screen');
    await expect(page).toHaveURL(new RegExp(`${AT.guide}$`));
    await page.goto('/crm/clockroom/announcer');
    await expect(page).toHaveURL(new RegExp(`${AT.call}$`));
    await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'call');
    // 侧栏原入口：「上钟轮播」进休息区那块屏
    await page.goto(AT.rest);
    await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'rest');
  });

  test('只有店员权限：三块屏都看得到；导览按 F8 改每层秒数被拦（要「门店设置」）', async ({ page }) => {
    await login(page, 'xiaozhou');
    await page.goto(AT.call);
    await expect(page.getByTestId('screens-desk')).toBeVisible();
    await page.getByTestId('screens-tab-guide').click();
    await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'guide');
    await expect(page).toHaveURL(new RegExp(`${AT.guide}$`));
    await page.keyboard.press('F8');
    await expect(page.getByTestId('screens-hint')).toContainText('要「门店设置」权限');
    await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  });

  test('主流程：叫了还没到 → 输技师号重叫 → 休息区大字 → 细调筛选 → 改每层秒数 → 全屏投屏', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会派钟、重叫、改全店设置，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const tags: string[] = [];
    const guide0 = await getJson<GuideData>(page, '/api/guide');
    try {
      const { tag, sessionId } = await setUp(page);
      tags.push(tag);
      await openDesk(page);
      const recent = page.getByTestId('screens-recent');
      const hint = page.getByTestId('screens-hint');
      // 播报记录：派钟自动叫号，后面写「还没到」
      const row = page
        .getByTestId('screens-call-row')
        .filter({ hasText: `${TECH.techNo} 号` })
        .first();
      await expect(row).toContainText('自动叫号');
      await expect(row.getByTestId('screens-call-arrive')).toContainText('还没到，已叫');
      await expect(page.getByTestId('screens-call-waiting')).toContainText(`${TECH.techNo} 号`);

      // 输技师号重叫（需求方第 2 条 B）
      const before = (await clockOf(page)).calls.filter((c) => c.sessionId === sessionId).length;
      await typeEnter(page, TECH.techNo.toLowerCase());
      await expect(recent).toContainText(`已重叫：请 ${TECH.techNo} 号`);
      await expect(recent).toContainText(`手牌 ${tag}`);
      await expect.poll(async () => (await clockOf(page)).calls.filter((c) => c.sessionId === sessionId).length).toBe(before + 1);
      // 叫了没到的技师之外，输别人的号不叫
      await typeEnter(page, 'D99');
      await expect(hint).toContainText('没有对得上「D99」');

      // Enter 菜单（照 demo）：先是能做的事，后面接叫了还没到的
      await page.keyboard.press('Enter');
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText('全屏投屏');
      await expect(ask).toContainText(`重叫 ${TECH.techNo} 号`);
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);

      // 没有终端在念时：由本机播报 → 调音量 → 本机不再播报（别的终端在念的不动它）
      if ((await clockOf(page)).announcer === null) {
        await page.keyboard.press('F2');
        await expect(recent).toContainText('由本机播报叫号了');
        await expect(page.getByTestId('screens-call-state')).toHaveAttribute('data-announcer', /on|muted/);
        await typeEnter(page, '60');
        await expect(page.getByTestId('screens-call-volume')).toHaveText('60');
        await page.keyboard.press('F8');
        await expect(page.getByTestId('screens-call-volume')).toHaveText('70');
        // 本机在念时能做的事有 8 样：菜单最多 9 项，能做的事一项不截（F10 还在），重叫只占剩下的位置，放不下的写「还有 n 位」
        const waiting = (await clockOf(page)).sessions.filter((x) => x.status === 'waiting').length;
        await page.keyboard.press('Enter');
        for (const k of ['音量 −10', '音量 +10', '全屏投屏']) await expect(ask).toContainText(k);
        await expect(ask.getByText(/^重叫 /)).toHaveCount(Math.min(1, waiting));
        if (waiting > 1) await expect(ask).toContainText(`还有 ${waiting - 1} 位放不下，输技师号重叫`);
        await page.keyboard.press('Escape');
        await expect(ask).toHaveCount(0);
        await page.keyboard.press('F2');
        await expect(recent).toContainText('本机不再播报了');
        await expect.poll(async () => (await clockOf(page)).announcer).toBeNull();
      }

      // 休息区屏：顶上大字最新叫号，带手牌（需求方第 1 条 B）
      await page.keyboard.press('ArrowDown');
      const big = page.getByTestId('screens-board-call');
      await expect(big).toContainText(`${TECH.techNo} 号`);
      await expect(big).toContainText(`手牌 ${tag}`);
      await expect(big).toContainText(ITEM.name);
      await expect(page.getByTestId(`screens-board-row-${TECH.techNo}`)).toBeVisible();
      // 排钟顺序每一行都看得到或能滚到（这一块竖着滚，同旧版）；全屏投屏时按行翻页，画出来的每一行都整行在屏里
      await expectRowsReachable(page);
      // 浏览器进、退全屏是异步的：数 fullscreenchange，进一回、退一回才算退干净（data-full 是页面自己的，比浏览器先变）
      const fsState = () => page.evaluate(() => ({ changes: (window as unknown as { fsChanges: number }).fsChanges, inFull: document.fullscreenElement !== null }));
      await page.evaluate(() => {
        const w = window as unknown as { fsChanges: number };
        w.fsChanges = 0;
        document.addEventListener('fullscreenchange', () => void w.fsChanges++);
      });
      await page.keyboard.press('F10');
      await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-full', 'true');
      await expect.poll(() => rowsOutside(page)).toBe(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('screens-stage')).not.toHaveAttribute('data-full', 'true');
      await expect.poll(fsState).toEqual({ changes: 2, inFull: false });
      // 手快：F10 紧跟着 Esc（浏览器还没真铺满）——浏览器进去了也马上退出来，不会页面回来了屏还全着；
      // 退出来光标回到输入框（进全屏时浏览器把光标拿走了），接着敲字就进框
      await page.keyboard.press('F10');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('screens-stage')).not.toHaveAttribute('data-full', 'true');
      await expect.poll(fsState).toEqual({ changes: 4, inFull: false });
      await expect(page.getByTestId('screens-input')).toBeFocused();
      // 细调：输状态筛；Esc 先清筛选，再回到三块屏
      await page.keyboard.press('F9');
      await expect(page.getByTestId('screens-flow')).toContainText('细调轮播');
      await typeEnter(page, '待上钟');
      await expect(recent).toContainText('只看 状态 待中');
      await expect(page.getByTestId('screens-key-Escape')).toContainText('清筛选');
      await page.keyboard.press('Escape');
      await expect(recent).toContainText('筛选清掉了');
      await expect(page.getByTestId('screens-flow')).toContainText('细调轮播');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('screens-flow')).not.toContainText('细调轮播');

      // 导览：F8 就地问改每层秒数（需求方第 4 条 B，改全店那一份）
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', 'guide');
      const want = guide0.carouselSeconds === 20 ? 25 : 20;
      await page.keyboard.press('F8');
      await expect(ask).toContainText('导览每层停几秒');
      await expect(page.getByTestId('screens-input')).toHaveValue('');
      await typeEnter(page, '3');
      await expect(hint).toContainText('输 5 到 300 之间的整数秒');
      await typeEnter(page, String(want));
      await expect(recent).toContainText(`导览每层停 ${guide0.carouselSeconds} → ${want} 秒`);
      await expect.poll(async () => (await getJson<GuideData>(page, '/api/guide')).carouselSeconds).toBe(want);

      // 全屏投屏时按 F8：先退出全屏再就地问（问句在页面右下，全屏时看不见）。
      // 浏览器进、退全屏是异步的：等它真进去了再按 F8、真退出来了再往下（手快的那种另有上面一段核对）；
      // 不等的话进全屏落地时页面再退，退的那一下会落在后面的 F10 之后，把刚进的全屏带出来
      await page.keyboard.press('F10');
      await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-full', 'true');
      await expect.poll(async () => (await fsState()).inFull).toBe(true);
      await page.keyboard.press('F8');
      await expect(page.getByTestId('screens-stage')).not.toHaveAttribute('data-full', 'true');
      await expect.poll(async () => (await fsState()).inFull).toBe(false);
      await expect(ask).toContainText('导览每层停几秒');
      await expect(ask).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      // F10 全屏投屏（按了 F 键提示在屏底下亮一下），Esc 退出
      await page.keyboard.press('F10');
      await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-full', 'true');
      await page.keyboard.press('F7');
      await expect(page.getByTestId('screens-full-hint')).toBeVisible();
      await page.keyboard.press('F7');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('screens-stage')).not.toHaveAttribute('data-full', 'true');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      const g = await getJson<GuideData>(page, '/api/guide');
      if (g.carouselSeconds !== guide0.carouselSeconds) await send(page, 'put', '/api/admin/guide/rules', { carouselSeconds: guide0.carouselSeconds });
      await tearDown(page, tags);
    }
  });
});

test.describe('前端线 · 大屏（新版）· 刷卡', () => {
  test('这一页不认刷卡：快、慢读卡器打卡号回车不重叫、不改音量；菜单、改秒数那一问里刷卡不选、不当秒数', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会派一个钟，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const tags: string[] = [];
    const guide0 = await getJson<GuideData>(page, '/api/guide');
    try {
      const { tag, sessionId } = await setUp(page);
      tags.push(tag);
      await openDesk(page);
      const hint = page.getByTestId('screens-hint');
      const calls = async () => (await clockOf(page)).calls.filter((c) => c.sessionId === sessionId).length;
      const before = await calls();
      const vol = await page.getByTestId('screens-call-volume').textContent();
      // 快的（8 毫秒）：光标在框里
      await swipe(page, 'E2ECD00001');
      await expect(hint).toContainText('这一页不认刷卡');
      await expect(page.getByTestId('screens-input')).toHaveValue('');
      // 慢的（80 毫秒）：点过页头（光标不在框里）
      await page.getByTestId('screens-who').click();
      await swipe(page, 'E2ECD00002', 80);
      await expect(hint).toContainText('这一页不认刷卡');
      // 以 1 开头的数字卡号（像音量、像选项）
      await swipe(page, '1270000001');
      await expect(hint).toContainText('这一页不认刷卡');
      expect(await calls()).toBe(before);
      await expect(page.getByTestId('screens-call-volume')).toHaveText(vol ?? '');

      // Enter 菜单开着时刷以 1 开头的卡：第 1 项（由本机播报 / 接管）没被选上，也没有重叫
      const announcer = (await clockOf(page)).announcer?.clientId ?? null;
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('ask-panel')).toContainText(`重叫 ${TECH.techNo} 号`);
      await swipe(page, '1270000001');
      await expect(hint).toContainText('这一页不认刷卡，菜单里什么也没选');
      expect(await calls()).toBe(before);
      expect((await clockOf(page)).announcer?.clientId ?? null).toBe(announcer);

      // 改秒数那一问里刷卡：不当秒数，还在问
      await page.getByTestId('screens-tab-guide').click();
      await page.getByTestId('screens-input').focus();
      await page.keyboard.press('F8');
      await expect(page.getByTestId('ask-panel')).toContainText('导览每层停几秒');
      await swipe(page, '1270000001');
      await expect(hint).toContainText('这像是刷到的卡号，不是秒数');
      await expect(page.getByTestId('ask-panel')).toContainText('导览每层停几秒');
      await page.keyboard.press('Escape');
      expect((await getJson<GuideData>(page, '/api/guide')).carouselSeconds).toBe(guide0.carouselSeconds);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      const g = await getJson<GuideData>(page, '/api/guide');
      if (g.carouselSeconds !== guide0.carouselSeconds) await send(page, 'put', '/api/admin/guide/rules', { carouselSeconds: guide0.carouselSeconds });
      await tearDown(page, tags);
    }
  });
});

test.describe('前端线 · 大屏（新版）· 三台目标设备', () => {
  test('五个尺寸下三块屏都不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量五个尺寸，只在门店电脑这一组跑一次');
    test.setTimeout(120_000);
    for (const d of DEVICES) await checkSize(browser, d.viewport);
  });
});

/** 轮播排钟顺序里，没整行露在看板那一块里的行数（全屏投屏按行翻页时应该是 0） */
async function rowsOutside(page: Page) {
  return page.evaluate(() => {
    const body = document.querySelector('[data-testid="screens-board-body"]');
    if (!body) return 0;
    const b = body.getBoundingClientRect();
    return [...body.querySelectorAll('[data-testid^="screens-board-row-"]')].filter((r) => {
      const x = r.getBoundingClientRect();
      return x.top < b.top - 1 || x.bottom > b.bottom + 1;
    }).length;
  });
}

/** 不全屏时：排钟顺序最后一行滚得到、滚过去整行露出来（toBeVisible 对被裁掉的行也算看得到，所以量位置） */
async function expectRowsReachable(page: Page) {
  const rows = page.locator('[data-testid="screens-board-body"] [data-testid^="screens-board-row-"]');
  const n = await rows.count();
  if (!n) return;
  await rows.nth(n - 1).scrollIntoViewIfNeeded();
  const inside = await page.evaluate(() => {
    const body = document.querySelector('[data-testid="screens-board-body"]')!;
    const all = body.querySelectorAll('[data-testid^="screens-board-row-"]');
    const b = body.getBoundingClientRect();
    const x = all[all.length - 1]!.getBoundingClientRect();
    return x.top >= b.top - 1 && x.bottom <= b.bottom + 1 && b.height >= x.height;
  });
  expect(inside, '排钟顺序最后一行滚过去整行看得到').toBe(true);
}

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    await page.goto(AT.call);
    await expect(page.getByTestId('screens-desk')).toBeVisible();
    for (const s of ['call', 'rest', 'guide']) {
      await page.getByTestId(`screens-tab-${s}`).click();
      await expect(page.getByTestId('screens-stage')).toHaveAttribute('data-screen', s);
      await expect(page.getByTestId('screens-input')).toBeVisible();
      if (s === 'rest') await expectRowsReachable(page);
      await expectFits(page);
    }
  } finally {
    await ctx.close();
  }
}

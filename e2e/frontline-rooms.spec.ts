// 重点观察：选房时读卡器首位停顿导致误选；到期 2027-01-16；来源 PR #115
// 前端线第二波 · 房态（新版，docs/FRONTLINE_ROOMS.md）：新地址 /crm/new/rooms，旧版照旧在 /crm/room-center。
//   ① 新地址能打开：三块（房型页签与卡片、右边一栏、底部整页唯一的输入框与一排 F 键）都在，F 键是 demo 的键位；页头「旧版房态」回原地址；
//      侧栏「新版」一栏有「房态」；敲一样都对不上的有提示；jl（安排记录）提示「暂未开放」（只读）；
//   ② 完整流程（会登记、派钟，只在门店电脑跑）：自己的空间、项目、技师 → 敲手牌 → 敲项目 → 选房间（敲房号）→ #工号点钟 → 回车派钟 →
//      F5 到房核对（先填错：不开始、顶上出异常条，点「已处理」；再填对：开始计时）→ F5 下钟 → F6 退房（确认）→ 回车清洁完成；
//   ③ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）；
//   ④ 刷卡（需求方 2026-12-01，只在门店电脑跑）：自己发一张男宾牌、给它和一张空牌绑这条用例专用的芯片号，键盘式读卡器（快、慢）滴卡 = 敲牌号：
//      开一单、卡号不留在框里、没有「没有找到」；同一单再滴「本次已刷」；问房间时滴卡不读（以 1 开头的卡号慢滴也不按下选项）；
//      空牌写「没有在店的客人」；没绑的提示去手牌池绑；8 位数字按人手的速度敲照旧走敲字的流程；
//      派钟后 F5 到房核对时滴客人的牌（快的读卡器）= 填对牌号，开始计时；走完解绑、房间收拾成空闲、这位客人撤销来访，可重复执行。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
// 专用的空间（三层 Q381）、项目、技师（R96）留在库里下次沿用；这间房结束时收拾成空闲，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { BoardTag } from '../src/shared/frontdesk';
import type { RoomCenterBoard, RoomCheckoutPreview } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { SpaceLedger } from '../src/shared/spaces';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const NEW_URL = '/crm/new/rooms';
const ROOM = 'Q381';
/** 项目名里没有空格（输入框按空格拆成几样）；敲「前端线房态」只对得上它 */
const ITEM = { name: 'E2E前端线房态足疗', category: 'E2E 前端线', price: 9900, durationMinutes: 60, technicianRequired: true };
const TECH = { techNo: 'R96', name: 'E2E 前端线技师' };

const DEVICES = [
  { name: '商米 D3 Pro', viewport: { width: 1920, height: 1080 } },
  { name: '商米 D3 Pro（系统缩放 1.5 倍）', viewport: { width: 1280, height: 720 } },
  { name: '小米平板 6S Pro 12.4', viewport: { width: 1355, height: 903 } },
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

const boardOf = (page: Page) => getJson<RoomCenterBoard>(page, '/api/room-center');
const cardBySpace = async (page: Page, spaceId: number) => (await boardOf(page)).rooms.find((r) => r.spaceId === spaceId)!;

/** 专用的技师房：空间台账里没有就导入 */
async function ensureRoom(page: Page): Promise<number> {
  let ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
  if (!ledger.spaces.some((s) => s.code === ROOM)) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${ROOM},SPA,1,E2E 前端线房态,,E2E 前端线房态,E2E`].join('\r\n');
    await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-frontline-rooms.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
  }
  return ledger.spaces.find((s) => s.code === ROOM)!.id;
}

/** 把这间房收拾成空闲：钟下掉 / 取消、退房、清洁完成、恢复使用 */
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

/** 专用项目、专用技师（上牌）、技师功能与到房核对打开 */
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

/** 发一张男宾牌（不结账，留在店里） */
async function checkin(page: Page, label: string) {
  const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: label }] });
  return tag.code;
}

/**
 * 人手敲字的间隔（毫秒）。新版认刷卡（deskCard.ts）把字间隔 50 毫秒以内、至少 4 位、回车结束的一串认作键盘式读卡器，
 * 至少 8 位的一串间隔放宽到 120 毫秒；这里敲的都不到 8 位，按 90 毫秒一个字
 */
const HAND_DELAY = 90;

/** 在页面上敲字再回车（焦点不在输入框也行：页面全局监听按键） */
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
}

/** 慢刷按读卡器的时间戳发键（同 frontline-tables），避免浏览器繁忙时把 80 毫秒拉长到识别范围外。 */
async function swipe(page: Page, uid: string, gapMs = 8, firstGapMs = gapMs) {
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
      const at = i === 0 ? t0 : t0 + firstGapMs + (i - 1) * gapMs;
      const wait = at - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      // 在第二个字符到来前核对首位没有选房。断言耗时不能算进卡号间隔。
      if (i === 1 && firstGapMs !== gapMs) await expect(page.getByTestId('room-ask')).toContainText('选房间');
      const k = keys[i]!;
      const key = k === 'Enter' ? { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' } : { key: k, text: k, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) };
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, timestamp: at / 1000 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: key.key, windowsVirtualKeyCode: key.windowsVirtualKeyCode, timestamp: (at + 5) / 1000 });
    }
  } finally {
    await cdp.detach();
  }
}

test.describe('前端线 · 房态（新版）', () => {
  test('新地址能打开：三块都在、F 键是 demo 的键位、页头回旧版、侧栏有入口；对不上的有提示；安排记录暂未开放', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('room-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('room-main')).toBeVisible();
    await expect(page.getByTestId('room-side')).toBeVisible();
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('room-input')).toBeFocused();
    if (!isMobile) {
      const fkeys = page.getByTestId('room-fkeys');
      for (const k of ['F2 加钟 / 选技师', 'F5 上钟 / 下钟', 'F6 退房', 'F9 排候排的技师', 'F12 按状态筛']) await expect(fkeys).toContainText(k);
    }
    await expect(page.getByTestId('room-old')).toHaveAttribute('href', '/crm/room-center');
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-rooms')).toBeAttached();

    await typeEnter(page, 'zzqqx');
    await expect(page.getByText('没有找到「zzqqx」')).toBeVisible();
    await typeEnter(page, 'jl');
    await expect(page.getByText('安排记录暂未开放')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 旧版原地址还是旧页面
    await page.getByTestId('room-old').click();
    await expect(page).toHaveURL(/\/crm\/room-center/);
    await expect(page.getByTestId('room-desk')).toHaveCount(0);
  });

  test('完整流程：敲手牌 → 项目 → 房间 → #工号点钟 → 派钟 → 到房核对（填错记异常、填对计时）→ 下钟 → 退房 → 清洁完成', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureRoom(page);
    await ensureService(page);
    await clearRoom(page, spaceId);
    const tag = await checkin(page, 'E2E 前端线房态');
    try {
      await page.goto(NEW_URL);
      await expect(page.getByTestId('room-desk')).toBeVisible();
      await typeEnter(page, tag);
      const order = page.getByTestId('room-order');
      await expect(order).toContainText(tag);
      await typeEnter(page, '前端线房态');
      await expect(page.getByTestId('room-ask')).toContainText('选房间');
      await typeEnter(page, ROOM);
      await expect(page.getByTestId('room-order-房间')).toContainText(ROOM);
      await typeEnter(page, `#${TECH.techNo}`);
      await expect(page.getByTestId('room-order-技师')).toContainText(`${TECH.techNo} 号`);
      await expect(page.getByTestId('room-order-技师')).toContainText('点钟');
      await expect(page.getByTestId('room-go')).toContainText(`派钟 · 通知 ${TECH.techNo} 号到 ${ROOM}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('已派钟');
      await expect(page.getByTestId('room-detail')).toContainText('还没到房核对');

      // 到房核对：先填错，不开始计时，顶上出异常条，点「已处理」
      await page.keyboard.press('F5');
      await expect(page.getByTestId('room-ask')).toContainText('到房核对');
      await expect(page.getByTestId('room-input')).toHaveValue('');
      await typeEnter(page, 'Z998');
      await expect(page.getByText('手牌号对不上，没有开始计时', { exact: true })).toBeVisible();
      const alerts = page.getByTestId('room-tag-alerts');
      await expect(alerts).toContainText('Z998');
      const alert = (await boardOf(page)).tagAlerts.find((a) => a.enteredTag === 'Z998' && a.expectedTag === tag)!;
      await page.getByTestId(`room-tag-alert-${alert.id}`).click();
      await expect(page.getByTestId(`room-tag-alert-${alert.id}`)).toHaveCount(0);
      // 再填对：开始计时
      await typeEnter(page, ROOM);
      await page.keyboard.press('F5');
      await typeEnter(page, tag);
      await expect(page.getByTestId('room-recent')).toContainText('到房核对通过，开始计时');
      await expect(page.getByTestId('room-detail')).toContainText(/剩 \d+ 分钟/);

      // 下钟、退房（再确认一次）、清洁完成
      await page.keyboard.press('F5');
      await expect(page.getByTestId('room-detail')).toContainText('已下钟');
      await page.keyboard.press('F6');
      await expect(page.getByTestId('room-ask')).toContainText(`退房 · ${ROOM}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-detail-status')).toHaveText('待清');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-detail-status')).toHaveText('空闲');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await clearRoom(page, spaceId);
    }
  });
});

test.describe('前端线 · 房态（新版）· 刷卡', () => {
  test.setTimeout(120_000);
  // 这条用例专用的芯片号，走完解绑
  const CARD = { guest: 'E2EC30001', free: 'E2EC30002', unbound: 'E2EC30009' } as const;
  interface PoolTag {
    id: number;
    code: string;
    cardUid: string | null;
    zone: string;
    active: boolean;
    locked: boolean;
  }
  const poolOf = (page: Page) => getJson<PoolTag[]>(page, '/api/frontdesk/tags');
  const bindCard = async (page: Page, id: number, cardUid: string | null) => {
    const res = await page.request.put(`/api/frontdesk/tags/${id}/card`, { data: { cardUid } });
    expect(res.ok(), `绑卡 ${id} ${cardUid} → ${res.status()} ${await res.text()}`).toBe(true);
  };
  const unbindAll = async (page: Page) => {
    for (const t of (await poolOf(page)).filter((x) => x.cardUid && Object.values(CARD).includes(x.cardUid as (typeof CARD)[keyof typeof CARD]))) await bindCard(page, t.id, null);
  };

  test('滴卡 = 敲牌号：开一单、卡号不留在框里；重复「本次已刷」；问房间时不读；空牌、没绑的写原因；手敲 8 位照旧；到房核对滴客人的牌开始计时', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟、绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    const spaceId = await ensureRoom(page);
    await ensureService(page);
    await clearRoom(page, spaceId);
    const tag = await checkin(page, 'E2E 前端线房态刷卡');
    const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
    const pool = await poolOf(page);
    const free = board.tags.find((t) => t.kind === 'normal' && t.active && !t.locked && !t.visit && !pool.find((x) => x.code === t.code)?.cardUid)?.code;
    test.skip(!free, '库里此刻挑不出一张没绑卡的空牌');
    const idOf = (code: string) => pool.find((x) => x.code === code)!.id;
    try {
      await bindCard(page, idOf(tag), CARD.guest);
      await bindCard(page, idOf(free!), CARD.free);
      await page.goto(NEW_URL);
      // 看板取到以后才收读卡（还没取到时读卡器打的字照常进框）
      await expect(page.getByTestId(`room-${ROOM}`)).toBeVisible();
      const input = page.getByTestId('room-input');
      const message = page.getByTestId('reader-message');
      const order = page.getByTestId('room-order');
      await typeEnter(page, ROOM); // 明确推荐哪间，其他演示房间的数量与排序不固定

      // 快的读卡器：开一单（= 敲了这个牌号），卡号没留在框里，也没跑「没有找到」
      await swipe(page, CARD.guest);
      await expect(order).toContainText(tag);
      await expect(message).toHaveText(`刷到手牌 ${tag}`);
      await expect(input).toHaveValue('');
      // 同一单再滴：不再读
      await swipe(page, CARD.guest);
      await expect(message).toHaveText(`${tag} 本次已刷`);
      // Esc 退掉这一单；慢的读卡器（字间隔 80 毫秒）再滴一次：照样开一单
      await page.keyboard.press('Escape');
      await expect(order).toHaveCount(0);
      await swipe(page, CARD.guest, 80);
      await expect(order).toContainText(tag);
      await expect(input).toHaveValue('');
      // 空牌（没发出去）：不开单，写原因；没绑手牌的卡：提示去手牌池绑
      await swipe(page, CARD.free);
      await expect(message).toContainText(`手牌 ${free} 没有在店的客人`);
      await swipe(page, CARD.unbound);
      await expect(message).toContainText('这张卡没绑手牌');
      await expect(order).toContainText(tag);
      await expect(page.getByText(/没有找到「/)).toHaveCount(0);
      // 手输照旧：8 位数字按人手的速度（每个字 150 毫秒）敲再回车，走敲字的流程（「没有找到」），不当刷卡、框里的字不被抹掉
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await page.keyboard.press('Enter');
      await expect(page.getByText('没有找到「12345678」')).toBeVisible();
      await expect(message).toContainText('这张卡没绑手牌');

      // 敲项目 → 问房间（不是问手牌）：滴卡不读，框里也没有卡号
      await typeEnter(page, '前端线房态');
      await expect(page.getByTestId('room-ask')).toContainText('选房间');
      await swipe(page, CARD.guest);
      await expect(message).toContainText('刷卡没有读');
      await expect(input).toHaveValue('');
      await expect(page.getByTestId('room-ask')).toContainText('选房间');
      // 以 1 开头的卡号、慢的读卡器（字间隔 80 毫秒，刚好在认得出的范围里）：数字键不会把第 1 项按下去
      await swipe(page, '1357924680', 80);
      await expect(input).toHaveValue('');
      await page.waitForTimeout(400);
      await expect(page.getByTestId('room-ask')).toContainText('选房间');
      // 第一位后停顿，焦点起初在输入框外。慢刷仍须留在选房，不留下卡号。
      await input.evaluate((el: HTMLInputElement) => el.blur());
      await swipe(page, '1357924680', 60, 180);
      await expect(input).toHaveValue('');
      await expect(page.getByTestId('room-ask')).toContainText('选房间');

      // 这次人为选择推荐的专用房间，完整流程用例另测直接输入房号。
      const options = page.getByTestId('room-ask').getByRole('button');
      const index = (await options.allTextContents()).findIndex((label) => label.includes(ROOM));
      expect(index).toBeGreaterThanOrEqual(0);
      await page.keyboard.press(String(index + 1));
      await expect(page.getByTestId('room-ask')).toContainText('选房间');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-order-房间')).toContainText(ROOM);
      await typeEnter(page, `#${TECH.techNo}`);
      await expect(page.getByTestId('room-go')).toContainText(`派钟 · 通知 ${TECH.techNo} 号到 ${ROOM}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('已派钟');

      // 到房核对：滴客人的手牌 = 填了对的牌号，开始计时。这里用快的读卡器：派钟以后看板、钟房陆续刷新，本机开发服务（React 开发版）
      // 数据一到整页重画要几十毫秒，Playwright 的按键时间跟着被拉长，慢读卡器（delay 80）偶尔超过 120 毫秒认不出；真读卡器的按键时间由系统记，
      // 不受重画影响。慢的读卡器在上面输入框空着、问房间时各滴过（本机走查脚本另在这一步慢滴过）
      await page.keyboard.press('F5');
      await expect(page.getByTestId('room-ask')).toContainText('到房核对');
      await swipe(page, CARD.guest);
      await expect(page.getByTestId('room-recent')).toContainText('到房核对通过，开始计时');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await clearRoom(page, spaceId);
      // 这条用例的客人不留在店里：退掉挂的项目、撤销这次来访
      const visit = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)?.visit;
      if (visit) {
        const v = await getJson<{ status: string; lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${visit.id}`);
        if (v.status === 'open') {
          for (const l of v.lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收尾' });
          await send(page, 'post', `/api/frontdesk/visits/${visit.id}/cancel`, { reason: 'E2E 收尾' });
        }
      }
    }
  });
});

test.describe('前端线 · 房态（新版）· 三台目标设备', () => {
  test('四个尺寸下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量四个尺寸，只在门店电脑这一组跑一次');
    for (const d of DEVICES) await checkSize(browser, d.viewport);
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('room-desk')).toBeVisible();
    await expect(page.getByTestId('room-input')).toBeVisible();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

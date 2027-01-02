// 前端线第三波 · 柜况（新版，docs/FRONTLINE_LOCKER.md）：8.3.18 起新版换到原地址 /crm/lockers（/crm/new/lockers 跳过来）；
// 8.3.23 起旧版删了（店主 2026-12-03 QM9），/crm/lockers-old 跳回原地址。
//   ① 新地址能打开：左边分区页签与柜子、右边一栏、底部整页唯一的输入框与一排键都在；页头没有「旧版」按钮（-old 与原地址跳过来由 old-addresses.spec.ts 验）；
//      敲一样都对不上的写「没有对得上」；F2 提示在这一页没有用；
//   ② 主流程（会锁柜、报修、暂停，只在门店电脑跑）：自己按清单导入两张女宾柜 EZ96101、EZ96102（「EZ 区」）→ 只输数字找到它 →
//      Enter 锁定（输 1 回车选常用原因）→ Enter 解锁（打字写原因）→ F3 报修 → F3 修好了 → F4 暂停 → F4 恢复；
//      没接柜锁控制器的库上 F5 写「还没有接智能柜锁控制器」，F6 写暂未开放；
//   ②b 柜子三类型（上柜 / 下柜 / 通柜，8.3.36 I10 + 店主 2026-12-04 + 2026-12-30 改为单号上柜双号下柜；只在门店电脑跑）：默认单号上柜双号下柜规则下，普通柜按单双号标、VIP 柜标通柜；单牌设为通柜优先于规则、按类型筛选生效，清掉回到规则，不提示时不标；
//      先等找到的柜子卡片出来、选中了再看（测试会话 8.3.36 验收的提议），规则与单牌设置用完改回去；
//   ③ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给 EZ96101 绑专用芯片号（E2ECB 开头），
//      快的、慢的读卡器滴卡 = 找到这张牌的柜；再滴「本次已刷」；没绑的卡写去手牌池绑；问原因时滴卡不读、原因框里没有卡号；
//      人手 150 毫秒一个字敲 8 位回车照旧是敲的字；
//   ④ 确认问句开着时点右栏、底部一排键的「Enter」不把确认按下去（审稿：点了写着「锁定」的灰按钮就开了在用的柜）：
//      拦下 /api/lockers/* 模拟接了控制器、拦下手牌板把 EZ96101 改成在用（只改浏览器拿到的，库里没动）；确认那一下再取一次手牌板，
//      客人已经退牌（不再改）→ 不开；
//   ④b 选中与连按（内测复盘，2027-01-01，只在门店电脑跑）：筛着状态时选中的柜离开清单就谁也不选，回车、F5 不落到清单里第一个柜
//      （衣柜、手机柜）；写完原因回车按重了，「客人在场，确认开柜」不自己答「是」；写原因时柜发给了客人，照样要确认；
//   ⑤ 三台目标设备与平板的五个尺寸下不横向溢出（在门店电脑这一组里另开窗口，只读）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
// 专用的两张柜用完解绑、解锁、恢复正常并删除（删除是软删，下次按清单导入同一个号会恢复），可重复执行。
import { expect, test, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import type { BoardTag } from '../src/shared/frontdesk';
import type { LockerControllerInfo } from '../src/shared/lockers';
import { expectFits } from './fits';
import { loginToMain as login } from './portal';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.18 起新版换到原地址（docs/FRONTLINE_MERGE.md），8.3.23 起旧版删了
// 8.3.36（I10）起柜况是发卡台的「柜况」页签，原地址 /crm/lockers 跳过来
const NEW_URL = '/crm/frontdesk?tab=tags';
const CODES = ['EZ96101', 'EZ96102'] as const;
const CARD = { a: 'E2ECB1001', unbound: 'E2ECB1009' } as const;

const DEVICES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 1024, height: 768 },
  { width: 360, height: 800 },
] as const;

/** 人手敲字的间隔：慢于读卡器（deskCard.ts：8 位以下的一串要 50 毫秒以内才当刷卡） */
const HAND_DELAY = 90;

async function send(page: Page, method: 'post' | 'put', url: string, data: unknown = {}) {
  const res = await page.request[method](url, { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
}

const board = async (page: Page) => (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags;
const tagOf = async (page: Page, code: string) => (await board(page)).find((t) => t.code === code);

interface PoolTag {
  id: number;
  code: string;
  cardUid: string | null;
}

/** 按清单导入两张专用柜（女宾普通柜，「EZ 区」）；删过的同号会恢复 */
async function setUp(page: Page) {
  await tearDown(page);
  await send(page, 'post', '/api/frontdesk/tags/import', { rows: CODES.map((code) => ({ code, zone: 'female', kind: 'normal', vipLevel: null })), dryRun: false });
  const mine = (await board(page)).filter((t) => (CODES as readonly string[]).includes(t.code));
  expect(mine.map((t) => t.code).sort()).toEqual([...CODES]);
  return Object.fromEntries(mine.map((t) => [t.code, t.id])) as Record<(typeof CODES)[number], number>;
}

/** 收拾：解绑专用芯片号；专用柜解锁、恢复正常、删除 */
async function tearDown(page: Page) {
  for (const t of (await getJson<PoolTag[]>(page, '/api/frontdesk/tags')).filter((x) => x.cardUid?.startsWith('E2ECB1')))
    await send(page, 'put', `/api/frontdesk/tags/${t.id}/card`, { cardUid: null });
  for (const t of await board(page)) {
    if (!(CODES as readonly string[]).includes(t.code)) continue;
    if (t.locked) await send(page, 'post', `/api/frontdesk/tags/${t.id}/unlock`, { reason: '用例收尾' });
    if (t.serviceStatus !== 'normal') await send(page, 'post', `/api/frontdesk/tags/${t.id}/service`, { status: 'normal' });
    if (!t.visit) await send(page, 'post', `/api/frontdesk/tags/${t.id}/delete`);
  }
}

/**
 * 打开柜况、等柜子卡片出来、输入框拿到焦点（8.3.40，测试会话 8.3.36 验收的提议：按卡片就绪判断）。
 * 页面没就绪就敲柜号，前几个字会丢（只剩后面的，「没有对得上」）。
 */
async function openLockers(page: Page) {
  await page.goto(NEW_URL);
  await expect(page.getByTestId('locker-grid').locator('[data-testid^="locker-card-"]').first()).toBeVisible();
  await expect(page.getByTestId('locker-input')).toBeFocused();
}

async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
}

/**
 * 键盘式读卡器：快的 8 毫秒一个字、慢的 80 毫秒一个字，都用 CDP 带时间戳发键（同 frontline-leisure.spec.ts 的慢读卡器）。
 * 快的也带时间戳：keyboard.type 的按键时间是浏览器收到的时刻，页面正在重画（手牌板 750 张牌）时两个字之间会被拉开，本机连跑偶尔被当成手敲
 */
async function swipe(page: Page, uid: string, gapMs = 8) {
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

test.describe('前端线 · 柜况（新版）', () => {
  test('新地址能打开：三块都在、一排键、页头没有旧版按钮、-old 跳回原地址、侧栏有入口；对不上的有提示', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('locker-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('locker-grid')).toBeVisible();
    await expect(page.getByTestId('locker-side')).toBeVisible();
    await expect(page.getByTestId('locker-recent')).toContainText('还没有锁柜');
    await expect(page.getByTestId('locker-detail')).toBeVisible();
    await expect(page.getByTestId('locker-tabs')).toContainText('VIP 柜');
    await expect(page.getByTestId('locker-tabs')).toContainText('手机柜');
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('locker-input')).toBeFocused();
    if (!isMobile) for (const k of ['锁 / 解锁', '报修', '暂停', '开柜', '开空柜打扫', '读卡', '写卡', '按状态筛', '换区']) await expect(page.getByTestId('locker-keys')).toContainText(k);
    await expect(page.getByTestId('locker-old')).toHaveCount(0);
    // 换过去了：侧栏「新版」一栏不再列；8.3.36（I10）起店长由发卡台页头的「柜况」页签进，主导航不再单列
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-locker')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByRole('link', { name: '柜况', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('frontdesk-tab-tags')).toHaveAttribute('aria-selected', 'true');

    await typeEnter(page, 'zz?');
    await expect(page.getByTestId('locker-hint')).toContainText('没有对得上「zz?」');
    await page.keyboard.press('F2');
    await expect(page.getByTestId('locker-hint')).toContainText('F2 在这一页没有用');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 8.3.23 起旧版删了（店主 2026-12-03 QM9）：-old 与原地址（书签、站内通知里还有）跳过来、参数与页签照带，
    // 由 e2e/old-addresses.spec.ts 在同一次登录里一起验（8.3.40 测试会话提议：柜况入口与旧书签复用同一登录准备，这里不再另开一次）
    // 两个页签来回切：发牌 ↔ 柜况
    await page.getByTestId('frontdesk-tab-issue').click();
    await expect(page.getByTestId('issue-desk')).toBeVisible();
    await expect(page).toHaveURL(/\/crm\/frontdesk$/);
    await page.getByTestId('frontdesk-tab-tags').click();
    await expect(page.getByTestId('locker-desk')).toBeVisible();
  });

  test('主流程：找柜 → 锁定 → 解锁 → 报修 → 修好了 → 暂停 → 恢复，都写原因、「刚刚」写结果', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会锁柜、报修，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    try {
      await setUp(page);
      await openLockers(page);
      const recent = page.getByTestId('locker-recent');
      const ask = page.getByTestId('locker-ask');

      // 只输数字找柜：换到女宾 EZ 区、选中它
      await typeEnter(page, '96101');
      await expect(page.getByTestId('locker-zone-title')).toContainText('女宾 EZ 区');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-selected', 'true');
      await expect(page.getByTestId('locker-detail')).toContainText('EZ96101');

      // Enter 锁定：输 1 不马上选（留在框里），回车才选第 1 条常用原因
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('锁定 EZ96101');
      await page.keyboard.type('1', { delay: HAND_DELAY });
      await expect(page.getByTestId('locker-input')).toHaveValue('1');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('EZ96101 锁定了（客人反映打不开，已换别的柜）');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-state', 'locked');
      expect((await tagOf(page, 'EZ96101'))?.lockReason).toBe('客人反映打不开，已换别的柜');

      // Enter 解锁：空着回车不选第 1 项；打字写原因（数字开头也整句当原因）
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('解锁 EZ96101');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('ask-panel')).toBeVisible();
      await typeEnter(page, '12点交班查过能用');
      await expect(recent).toContainText('EZ96101 解锁了（12点交班查过能用）');
      await expect.poll(async () => (await tagOf(page, 'EZ96101'))?.locked).toBe(false);

      // F3 报修 → F3 修好了；F4 暂停 → F4 恢复
      await page.keyboard.press('F3');
      await expect(ask).toContainText('报修 EZ96101');
      await typeEnter(page, '柜门关不上');
      await expect(recent).toContainText('EZ96101 报修了（柜门关不上）');
      await expect(recent).toContainText('推给工程部：暂未开放');
      await expect(page.getByTestId('locker-detail')).toContainText('谁标的');
      await page.keyboard.press('F3');
      await expect(ask).toContainText('修好了 · EZ96101');
      await typeEnter(page, '1');
      await expect.poll(async () => (await tagOf(page, 'EZ96101'))?.serviceStatus).toBe('normal');
      await page.keyboard.press('F4');
      await expect(ask).toContainText('暂停使用 EZ96101');
      await typeEnter(page, '2');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-state', 'paused');
      await page.keyboard.press('F4');
      await expect(ask).toContainText('恢复 EZ96101');
      await typeEnter(page, '1');
      await expect(recent).toContainText('EZ96101 恢复使用了');
      await expect.poll(async () => (await tagOf(page, 'EZ96101'))?.serviceStatus).toBe('normal');

      // 开柜：没接控制器的库写清楚；一键开空柜暂未开放
      const ctl = await getJson<LockerControllerInfo>(page, '/api/lockers/controller');
      if (!ctl.canOpen) {
        await page.keyboard.press('F5');
        await expect(page.getByTestId('locker-hint')).toContainText('还没有接智能柜锁控制器');
      }
      await page.keyboard.press('F6');
      await expect(page.getByTestId('locker-hint')).toContainText('本区一键开空柜打扫：暂未开放');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page);
    }
  });

  test('柜子三类型（上柜 / 下柜 / 通柜）：默认普通柜单上双下、VIP 默认通柜、单牌设通柜与按类型筛选', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '改前台规则与手牌，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const before = (await getJson<{ cabinetParity: string }>(page, '/api/frontdesk/rules')).cabinetParity;
    let ids: Record<(typeof CODES)[number], number> | null = null;
    const tier = (id: number, code: string, cabinetTier: 'upper' | 'lower' | 'full' | null) => send(page, 'put', `/api/frontdesk/tags/${id}`, { code, zone: 'female', active: true, cabinetTier });
    try {
      ids = await setUp(page);
      // 默认即为单号上柜、双号下柜（VIP 柜为通柜）；EZ96102（双号）先单牌设成通柜
      expect(before).toBe('odd_upper');
      await tier(ids.EZ96102, 'EZ96102', 'full');
      // 8.3.36 验收时脚本在卡片出来以前取数落空（测试会话提议）：先等柜子卡片出来再敲柜号，找到的选中了再看柜子类型
      await openLockers(page);
      // 演示库里的男宾 VIP 柜 8001（单号）默认显示「通柜」
      await typeEnter(page, '8001');
      await expect(page.getByTestId('locker-card-8001')).toHaveAttribute('data-selected', 'true');
      await expect(page.getByTestId('locker-tier-8001')).toHaveText('通柜');
      await expect(page.getByTestId('locker-detail-tier')).toContainText('通柜');
      // 演示库里的男宾 A 区普通柜：单号 A8061 上柜、双号 A8060 下柜
      await typeEnter(page, '8061');
      await expect(page.getByTestId('locker-card-A8061')).toHaveAttribute('data-selected', 'true');
      await expect(page.getByTestId('locker-tier-A8061')).toHaveText('上柜');
      await expect(page.getByTestId('locker-tier-A8060')).toHaveText('下柜');
      // 普通柜 EZ96101（单号）显示「上柜」，EZ96102 单牌设成「通柜」
      await typeEnter(page, '96101');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-selected', 'true');
      await expect(page.getByTestId('locker-tier-EZ96101')).toHaveText('上柜');
      await expect(page.getByTestId('locker-tier-EZ96102')).toHaveText('通柜');
      // 按柜子类型筛选：点「通柜」只剩 EZ96102，点「全部」恢复
      await page.getByTestId('locker-tier-filter-full').click();
      await expect(page.getByTestId('locker-card-EZ96102')).toBeVisible();
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveCount(0);
      await page.getByTestId('locker-tier-filter-all').click();
      await expect(page.getByTestId('locker-card-EZ96101')).toBeVisible();
      // 单牌清掉：回到单号上柜、双号下柜
      await tier(ids.EZ96102, 'EZ96102', null);
      await openLockers(page);
      await typeEnter(page, '96102');
      await expect(page.getByTestId('locker-card-EZ96102')).toHaveAttribute('data-selected', 'true');
      await expect(page.getByTestId('locker-tier-EZ96102')).toHaveText('下柜');
      await expect(page.getByTestId('locker-tier-EZ96101')).toHaveText('上柜');
      // 切到双号上柜、单号下柜也照常生效
      await send(page, 'put', '/api/frontdesk/rules', { cabinetParity: 'even_upper' });
      await openLockers(page);
      await typeEnter(page, '96102');
      await expect(page.getByTestId('locker-card-EZ96102')).toHaveAttribute('data-selected', 'true');
      await expect(page.getByTestId('locker-tier-EZ96102')).toHaveText('上柜');
      await expect(page.getByTestId('locker-tier-EZ96101')).toHaveText('下柜');
      // 不提示：没设的不标
      await send(page, 'put', '/api/frontdesk/rules', { cabinetParity: 'none' });
      await openLockers(page);
      await typeEnter(page, '96101');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-selected', 'true');
      await expect(page.getByTestId('locker-tier-EZ96101')).toHaveCount(0);
      await expect(page.getByTestId('locker-tier-EZ96102')).toHaveCount(0);
    } finally {
      await send(page, 'put', '/api/frontdesk/rules', { cabinetParity: before });
      // 删了的牌按清单导入会恢复，柜子类型一起恢复：先清掉再收拾
      if (ids) await tier(ids.EZ96102, 'EZ96102', null);
      await tearDown(page);
    }
  });

  test('结果待确认：重提被明确拒绝、柜子还没变时这一笔留着（不能断定上一笔没生效），点「已核对」才去掉', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会锁柜，只在门店电脑尺寸跑一次');
    test.setTimeout(90_000);
    await login(page, 'linlan');
    try {
      await setUp(page);
      await openLockers(page);
      const recent = page.getByTestId('locker-recent');
      await typeEnter(page, '96101');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-selected', 'true');
      // 第一次锁定：服务器出错（5xx），结果待确认
      const lockUrl = (u: URL) => /^\/api\/frontdesk\/tags\/\d+\/lock$/.test(u.pathname);
      await page.route(lockUrl, (r) => r.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: '服务器出错' } } }));
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('locker-ask')).toContainText('锁定 EZ96101');
      await typeEnter(page, '1');
      await expect(recent).toContainText('结果待确认：锁定 EZ96101');
      await expect(page.getByTestId('locker-pending')).toContainText('EZ96101');
      // 按原内容重提：这次被明确拒绝，柜子也没锁上 → 这一笔留着，写清不能断定没生效（Codex 审查 849d2e8）
      await page.unroute(lockUrl);
      await page.route(lockUrl, (r) => r.fulfill({ status: 422, json: { error: { code: 'TAG_STATE', message: '这个柜现在不能锁' } } }));
      await page.getByTestId('locker-pending-resend').click();
      await expect(recent).toContainText('重提没做成：锁定 EZ96101');
      await expect(recent).toContainText('不能断定上一笔没生效');
      await expect(page.getByTestId('locker-pending')).toContainText('EZ96101');
      expect((await tagOf(page, 'EZ96101'))?.locked).toBe(false);
      // 核对过了点「已核对」才去掉
      await page.unroute(lockUrl);
      await page.getByTestId('locker-pending-dismiss').click();
      await expect(recent).toContainText('已核对：锁定 EZ96101');
      await expect(page.getByTestId('locker-pending')).toHaveCount(0);
      // 本机记录谁都能改：塞进去的一笔（写着是别人记的）列出来、挡着写操作，但不能按原内容重提，只能查回或「已核对」（Codex 安全审查）。
      // 用「锁定」：柜子没锁，手牌板刷新核对不会把它当做成了去掉
      const tagId = (await tagOf(page, 'EZ96101'))!.id;
      const me = (await (await page.request.get('/api/auth/me')).json()) as { store: { id: number } };
      await page.evaluate(
        ([id, store, at]) =>
          localStorage.setItem(
            'yuzu.frontline.lockerDesk.pending',
            JSON.stringify([{ id: '9d1e28ba-2fa1-11d2-883f-0016d3cca427', storeId: store, staffId: 1, staffName: '店主', tagId: id, code: 'EZ96101', op: 'lock', reason: '别人塞的', at }]),
          ),
        [tagId, me.store.id, new Date().toISOString()] as const,
      );
      await page.reload();
      await expect(page.getByTestId('locker-pending')).toContainText('锁定 EZ96101（别人塞的）');
      await expect(page.getByTestId('locker-pending-resend')).toBeDisabled();
      await page.getByTestId('locker-pending-dismiss').click();
      await expect(page.getByTestId('locker-pending')).toHaveCount(0);
    } finally {
      await tearDown(page);
    }
  });

  test('刷卡：滴手牌 = 找到这张牌的柜；再滴「本次已刷」；没绑的写去绑；问原因时不读；手敲 8 位照旧', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会绑卡，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    try {
      const ids = await setUp(page);
      await send(page, 'put', `/api/frontdesk/tags/${ids.EZ96101}/card`, { cardUid: CARD.a });
      await openLockers(page);
      // 手牌板取到以后才收读卡（卡片出来了）
      const input = page.getByTestId('locker-input');

      // 快的读卡器：换到女宾 EZ 区、选中 EZ96101；卡号不留在框里，也没跑「没有对得上」
      await swipe(page, CARD.a);
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-selected', 'true');
      await expect(page.getByTestId('locker-zone-title')).toContainText('女宾 EZ 区');
      await expect(input).toHaveValue('');
      await expect(page.getByTestId('locker-hint')).not.toContainText('没有对得上');
      // 还选着它时再滴：本次已刷
      await swipe(page, CARD.a);
      await expect(page.getByText('EZ96101 本次已刷').first()).toBeVisible();
      // 换个区再用慢的读卡器（80 毫秒一个字）滴：又找到
      await typeEnter(page, '男a');
      await expect(page.getByTestId('locker-zone-title')).toContainText('男宾 A 区');
      await swipe(page, CARD.a, 80);
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-selected', 'true');
      await expect(input).toHaveValue('');
      // 没绑的卡
      await swipe(page, CARD.unbound);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      // 问原因时滴卡：不读，原因框里没有卡号
      await typeEnter(page, 'EZ96102');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('locker-ask')).toContainText('锁定 EZ96102');
      await swipe(page, CARD.a);
      await expect(page.getByText('正在「锁定 EZ96102」这一步，刷卡没有读').first()).toBeVisible();
      await expect(input).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      expect((await tagOf(page, 'EZ96102'))?.locked).toBe(false);
      // 手输照旧：人手每个字 150 毫秒敲 8 位回车 → 当敲的字找柜，不当刷卡
      await input.focus();
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('locker-hint')).toContainText('没有对得上「12345678」');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page);
    }
  });
});

test.describe('前端线 · 柜况（新版）· 确认问句', () => {
  test('柜况 · 人工验收逐张勾选并按区恢复，缺报扫牌提示试锁', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '独占这两张专用手牌');
    await login(page, 'linlan');
    const ids = await setUp(page);
    try {
      for (const code of CODES) await send(page, 'post', `/api/frontdesk/tags/${ids[code]}/service`, { status: 'repair', note: '柜门铰链松动' });
      await send(page, 'put', `/api/frontdesk/tags/${ids.EZ96101}/card`, { cardUid: CARD.a });
      const items = CODES.map((code) => ({
        code,
        tagId: ids[code],
        issues: [],
        syncStatus: 'synced',
        remoteRunStatus: null,
        remoteReportedAt: code === CODES[0] ? null : new Date(Date.now() - 3600000).toISOString(),
      }));
      const snapshot = { enabled: true, summary: { needsCleaning: 0 }, items };
      await page.route('**/api/lockers/controller', (r) => r.fulfill({ json: { driver: 'mock', canSync: true } }));
      await page.route('**/api/lockers/sync', (r) => r.fulfill({ json: snapshot }));
      await page.route('**/api/lockers/sync/reconcile', (r) => r.fulfill({ json: { ...snapshot, items: [...items].reverse() } }));
      await openLockers(page);
      await expect(page.getByTestId('locker-sync-stale')).toContainText('未回报 1 · 已过期 1');
      await page.getByTestId('locker-sync-reconcile').click();
      await expect(page.getByTestId('locker-recent')).toContainText('指令已同步 2 · 锁正常 0 · 未回报 1 · 已过期 1');
      await page.getByTestId('locker-triage-toggle').click();
      await page.getByTestId('triage-tab-manual').click();
      const restore = page.getByTestId('triage-restore-female:EZ');
      await expect(restore).toBeDisabled();
      await page.getByRole('checkbox', { name: 'EZ96101 已验收' }).check();
      await expect(restore).toContainText('（1）');
      await page.setViewportSize({ width: 360, height: 800 });
      await expectFits(page);
      await restore.click();
      await expect(page.getByTestId('locker-ask')).toContainText('EZ96101');
      await page.keyboard.press('Escape');
      expect((await tagOf(page, CODES[0]))?.serviceStatus).toBe('repair');
      await page.getByRole('checkbox', { name: 'EZ96102 已验收' }).check();
      await expect(restore).toContainText('（2）');
      await restore.click();
      await expect(page.getByTestId('locker-ask')).toContainText('EZ96102');
      await send(page, 'post', `/api/frontdesk/tags/${ids.EZ96102}/service`, { status: 'repair', note: '新报修，门关不上' });
      await page.getByTestId('locker-ask').getByText('确认恢复可用（2 个）').click();
      const results = page.getByTestId('triage-restore-results');
      await expect(results).toContainText('EZ96101 已恢复');
      await expect(results).toContainText('EZ96102 未恢复');
      expect((await tagOf(page, CODES[1]))?.serviceNote).toBe('新报修，门关不上');
      await page.getByTestId('triage-tab-scan').click();
      await page.getByTestId('locker-input').focus();
      await swipe(page, CARD.a);
      await expect(page.getByTestId('triage-scan-banner')).toContainText('请先试锁');
      await expectFits(page);
    } finally {
      await tearDown(page);
    }
  });

  test('确认开在用的柜时，点右栏、底部的 Enter 不按下确认；确认那一下再取手牌板，已经退牌的不开', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '要建柜，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    try {
      const ids = await setUp(page);
      const ctl: LockerControllerInfo & { reasons: string[]; cardReasons: string[]; selectReasons: string[] } = {
        driver: 'mock',
        canOpen: true,
        canDoors: false,
        canCard: false,
        canSelect: false,
        canSync: false,
        reasons: ['客人忘带手牌', '手牌失灵', '清洁、检修', '客人遗留物品'],
        cardReasons: [],
        selectReasons: [],
      };
      let opened = 0;
      await page.route('**/api/lockers/controller', (r) => r.fulfill({ json: ctl }));
      await page.route('**/api/lockers/*/open', (r) => {
        opened++;
        return r.fulfill({ json: { code: 'EZ96101', opened: true, uncertain: false, message: '用例：模拟开了' } });
      });
      // 浏览器拿到的手牌板里，EZ96101 有客人（库里没动）
      let inUse = true;
      await page.route('**/api/frontdesk/board', async (r) => {
        const res = await r.fetch();
        const json = (await res.json()) as { tags: BoardTag[] };
        if (inUse)
          for (const t of json.tags)
            if (t.id === ids.EZ96101)
              t.visit = {
                id: -1,
                visitNo: 'E2E前端线',
                billId: -1,
                checkedInAt: new Date(Date.now() - 3_600_000).toISOString(),
                memberId: null,
                memberName: null,
                memberPhoneTail: null,
                guestLabel: 'E2E前端线 客人',
                groupId: null,
                groupNo: null,
                groupOpenCount: 1,
                amountCents: 0,
                lineCount: 0,
                memberGradeLabel: null,
                coupons: 0,
                gifts: 0,
                awaySince: null,
                awayLockUntil: null,
                openTodos: 0,
                remarkTags: [],
              } as unknown as NonNullable<BoardTag['visit']>;
        await r.fulfill({ response: res, json });
      });
      await openLockers(page);
      await typeEnter(page, '96101');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-state', 'in_use');

      const ask = page.getByTestId('locker-ask');
      const askOpen = async () => {
        await page.keyboard.press('F5');
        await expect(ask).toContainText('开在用的柜 EZ96101');
        await typeEnter(page, '1');
        await expect(ask).toContainText('开在用的柜 EZ96101 · 再确认');
        // 看过再按：刚弹出 0.3 秒内的空回车当连按，不算答（deskKit.tsx 的 settle）
        await page.waitForTimeout(400);
      };
      await askOpen();
      // 点右栏那颗灰掉的「Enter 锁定 · 客人在用」、底部一排键的 Enter、按 Tab：确认都不被按下去
      await page.getByTestId('locker-act-Enter').click({ force: true }); // 灰掉的（aria-disabled）照样点得到
      await expect(page.getByText('先完成右下这一步，或按 Esc 返回').first()).toBeVisible();
      await page
        .getByTestId('locker-keys')
        .getByRole('button', { name: /^Enter/ })
        .click();
      await page.getByTestId('locker-input').focus();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('locker-input')).toBeFocused();
      await expect(ask).toContainText('再确认');
      expect(opened).toBe(0);
      // 底部的 Esc 照样能退
      await page.getByTestId('locker-keys').getByRole('button', { name: /^Esc/ }).click();
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      expect(opened).toBe(0);

      // 客人在写原因、确认期间退了牌：确认那一下再取手牌板，不开
      await askOpen();
      inUse = false;
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('locker-recent')).toContainText('EZ96101 现在不是在用了（客人已经退牌），没有开');
      expect(opened).toBe(0);

      // 还在用：确认就开
      inUse = true;
      await page.reload();
      await expect(page.getByTestId('locker-grid')).toBeVisible();
      await typeEnter(page, '96101');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-state', 'in_use');
      await askOpen();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('locker-recent')).toContainText('EZ96101 已开（客人忘带手牌）');
      expect(opened).toBe(1);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page);
    }
  });
});

test.describe('前端线 · 柜况（新版）· 选中与连按（内测复盘，2027-01-01）', () => {
  /** 模拟接了柜锁控制器；记下发出去的开柜（不真的发） */
  async function mockLocks(page: Page, over: Partial<LockerControllerInfo> = {}) {
    const ctl: LockerControllerInfo & { reasons: string[]; cardReasons: string[]; selectReasons: string[] } = {
      driver: 'mock',
      canOpen: true,
      canDoors: false,
      canCard: false,
      canSelect: false,
      canSync: false,
      reasons: ['客人忘带手牌', '手牌失灵'],
      cardReasons: [],
      selectReasons: ['客人忘带手牌', '手牌失灵'],
      ...over,
    };
    const opened: string[] = [];
    await page.route('**/api/lockers/controller', (r) => r.fulfill({ json: ctl }));
    await page.route('**/api/lockers/*/open', (r) => {
      opened.push(new URL(r.request().url()).pathname);
      return r.fulfill({ json: { code: 'EZ96101', opened: true, uncertain: false, message: '用例：模拟开了' } });
    });
    return opened;
  }
  /** 浏览器拿到的手牌板里给这几张牌加上客人（库里没动）；返回的表随时可改，下一次取手牌板就照着来 */
  async function mockGuests(page: Page) {
    const guests = new Map<number, number>();
    await page.route('**/api/frontdesk/board', async (r) => {
      const res = await r.fetch();
      const json = (await res.json()) as { tags: BoardTag[] };
      for (const t of json.tags) {
        const id = guests.get(t.id);
        if (id === undefined) continue;
        t.visit = {
          id,
          visitNo: 'E2E前端线',
          billId: id,
          checkedInAt: new Date(Date.now() - 3_600_000).toISOString(),
          memberId: null,
          memberName: null,
          memberPhoneTail: null,
          guestLabel: 'E2E前端线 客人',
          groupId: null,
          groupNo: null,
          groupOpenCount: 1,
          amountCents: 0,
          lineCount: 0,
          memberGradeLabel: null,
          coupons: 0,
          gifts: 0,
          awaySince: null,
          awayLockUntil: null,
          openTodos: 0,
          remarkTags: [],
        } as unknown as NonNullable<BoardTag['visit']>;
      }
      await r.fulfill({ response: res, json });
    });
    return guests;
  }
  async function withLockers(page: Page, run: (ids: Record<(typeof CODES)[number], number>) => Promise<void>) {
    test.setTimeout(120_000);
    await login(page, 'linlan');
    try {
      await run(await setUp(page));
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page);
    }
  }
  /** 收着状态筛：点那一颗，再点中这个柜 */
  async function pickIn(page: Page, filter: 'free' | 'in_use', code: string) {
    await typeEnter(page, code.slice(2));
    await expect(page.getByTestId(`locker-card-${code}`)).toBeVisible();
    await page.getByTestId(`locker-filter-${filter}`).click();
    await page.getByTestId(`locker-card-${code}`).click();
    await expect(page.getByTestId(`locker-card-${code}`)).toHaveAttribute('data-selected', 'true');
    await expect(page.getByTestId('locker-input')).toBeFocused();
  }

  test('筛着「空闲」锁定了选中的柜，照提示再按回车：不去锁定清单里的第一个柜', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '要建柜、锁柜，只在门店电脑尺寸跑一次');
    await withLockers(page, async () => {
      await openLockers(page);
      const ask = page.getByTestId('locker-ask');
      await pickIn(page, 'free', 'EZ96102');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('锁定 EZ96102');
      await typeEnter(page, '1');
      await expect(page.getByTestId('locker-recent')).toContainText('EZ96102 锁定了');
      await expect(page.getByTestId('locker-card-EZ96102')).toHaveCount(0);
      for (const key of ['Enter', 'F3', 'F4']) {
        await page.keyboard.press(key);
        await page.waitForTimeout(200);
        await expect(ask).not.toContainText('EZ96101');
        await expect(ask.getByTestId('ask-panel')).toHaveCount(0);
      }
      await expect(page.getByTestId('locker-hint')).toContainText('刚才选中的柜子已经不在这份清单里了');
      expect((await tagOf(page, 'EZ96101'))!.locked).toBe(false);
      // 方向键选好了再按才问
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('锁定 EZ96101');
      await page.keyboard.press('Escape');
    });
  });

  test('筛着「在用」时选中的客人退了牌：F5 不去开另一位客人的柜', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '要建柜，只在门店电脑尺寸跑一次');
    await withLockers(page, async (ids) => {
      const opened = await mockLocks(page);
      const guests = await mockGuests(page);
      guests.set(ids.EZ96101, -1).set(ids.EZ96102, -2);
      await openLockers(page);
      await pickIn(page, 'in_use', 'EZ96102');
      guests.delete(ids.EZ96102);
      // 手牌板 10 秒取一次
      await expect(page.getByTestId('locker-card-EZ96102')).toHaveCount(0, { timeout: 30_000 });
      await page.keyboard.press('F5');
      await page.waitForTimeout(300);
      await expect(page.getByTestId('locker-ask')).not.toContainText('EZ96101');
      await expect(page.getByTestId('locker-hint')).toContainText('刚才选中的柜子已经不在这份清单里了');
      expect(opened).toEqual([]);
    });
  });

  test('手机柜筛着「占用」时选中的那个放掉了：F5、回车不落到另一位客人的手机柜', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const opened = await mockLocks(page, { canSelect: true });
    const held = new Set(['P901', 'P902', 'P903']);
    await page.route('**/api/lockers/select', (r) =>
      r.fulfill({ json: { slots: ['P901', 'P902', 'P903'].map((no) => ({ no, uid: held.has(no) ? `E2EP${no}` : null, holder: null, issue: held.has(no) ? 'unknown' : null })) } }),
    );
    await openLockers(page);
    await page.getByTestId('locker-tab-phone').click();
    await expect(page.getByTestId('locker-phone-P901')).toBeVisible();
    await page.getByTestId('locker-filters').getByRole('button', { name: /^占用/ }).click();
    await page.getByTestId('locker-phone-P902').click();
    held.delete('P902');
    await expect(page.getByTestId('locker-phone-P902')).toHaveCount(0, { timeout: 30_000 });
    for (const key of ['F5', 'Enter']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(300);
      await expect(page.getByTestId('locker-ask')).not.toContainText(/P90[13]/);
      await expect(page.getByTestId('locker-ask').getByTestId('ask-panel')).toHaveCount(0);
      await expect(page.getByTestId('locker-hint')).toContainText('刚才选中的柜子已经不在这份清单里了');
    }
    expect(opened).toEqual([]);
  });

  test('开在用的柜写完原因回车按重了：「客人在场，确认开柜」不自己答，看过以后再按才开', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '要建柜，只在门店电脑尺寸跑一次');
    await withLockers(page, async (ids) => {
      const opened = await mockLocks(page);
      (await mockGuests(page)).set(ids.EZ96101, -1);
      await openLockers(page);
      await typeEnter(page, '96101');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-state', 'in_use');
      const ask = page.getByTestId('locker-ask');
      await page.keyboard.press('F5');
      await expect(ask).toContainText('开在用的柜 EZ96101');
      await page.keyboard.press('1');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(600);
      expect(opened).toEqual([]);
      await expect(ask).toContainText('开在用的柜 EZ96101 · 再确认');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('locker-recent')).toContainText('EZ96101 已开');
      expect(opened).toEqual([`/api/lockers/${ids.EZ96101}/open`]);
    });
  });

  test('F5 开空柜、写原因这会儿柜发给了客人：先问「客人在场」，不直接开', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '要建柜，只在门店电脑尺寸跑一次');
    await withLockers(page, async (ids) => {
      const opened = await mockLocks(page);
      const guests = await mockGuests(page);
      await openLockers(page);
      await typeEnter(page, '96101');
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-selected', 'true');
      const ask = page.getByTestId('locker-ask');
      await page.keyboard.press('F5');
      await expect(ask).toContainText('开柜 EZ96101');
      guests.set(ids.EZ96101, -1);
      await typeEnter(page, '1');
      await expect(ask).toContainText('开在用的柜 EZ96101 · 再确认');
      expect(opened).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('locker-recent')).toContainText('没有开 EZ96101');
      expect(opened).toEqual([]);
      // 真的是空柜的照旧：写了原因就开，不多问
      guests.delete(ids.EZ96101);
      await expect(page.getByTestId('locker-card-EZ96101')).toHaveAttribute('data-state', 'free', { timeout: 30_000 });
      await page.keyboard.press('F5');
      await expect(ask).toContainText('开柜 EZ96101');
      await typeEnter(page, '1');
      await expect(page.getByTestId('locker-recent')).toContainText('EZ96101 已开');
      expect(opened).toHaveLength(1);
    });
  });
});

test.describe('前端线 · 柜况（新版）· 目标设备', () => {
  test('五个尺寸下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量五个尺寸，只在门店电脑这一组跑一次');
    for (const d of DEVICES) await checkSize(browser, d);
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    await expect(page.getByTestId('locker-grid')).toBeVisible();
    await expect(page.getByTestId('locker-input')).toBeVisible();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

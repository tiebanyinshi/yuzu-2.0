// 前端线第三波 · 休闲娱乐（新版，docs/FRONTLINE_LEISURE.md）：8.3.19 起新版换到原地址 /crm/leisure（/crm/new/leisure 跳过来），旧版在 /crm/leisure-old。
//   ① 新地址能打开：左边页签与台位、右边一栏、底部整页唯一的输入框与一排键都在；页头「旧版休闲娱乐」去 /crm/leisure-old；侧栏「新版」一栏不再列；
//      敲一样都对不上的有提示；F2 提示在这一页没有用；
//   ② 完整流程（会开台、结束，只在门店电脑跑）：自己的业态、台位、计费 → 刷手牌（敲牌号）→ 右下问开哪一台，回车开第一台 →
//      问备注（选填）→ 再刷一次 → 问结束计时（写人数、收费项目、金额、备注）→ 选 1 结束 → 「今天结束的」有这一条；再开一台按 F8 撤单（写原因，不收费）；
//      没设计费的一类：写去哪设（后台「客房 → 派对房等」），结束不收费、提醒场次费到收银台挂（新老页面合并补的，docs/FRONTLINE_MERGE.md）；
//      底部常显读卡器连没连上（共用的 ReaderStatusLine）；
//   ③ 只能看的岗位（后勤 lixiao：有「客房打扫、维修」，没有「客房入住、退房」）：输一张开在第二台上的手牌能选中那一台，
//      开台、F6 都提示要权限（R-1，审稿抓到过按手牌定位不了）；
//   ④ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）；
//   ⑤ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给这条用例的客人和一张空牌绑专用的芯片号（E2EC5 开头），
//      键盘式读卡器（快、慢）滴卡 = 敲牌号；同一次操作再滴「本次已刷」；问开哪一台时以 1 开头的卡号不把第 1 项按下去；
//      空牌、没绑的写原因；人手 150 毫秒一个字敲 8 位回车照旧是敲的字。走完解绑。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
// 专用的业态、台位（三层 V951、V952）、计费项目留在库里下次沿用；「开单即占用」的规则用完恢复原样，「待清」点掉，来访撤销，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import type { SpaceLedger } from '../src/shared/spaces';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { UsageBoard, UsageRules } from '../src/shared/usages';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.19 起新版换到原地址（docs/FRONTLINE_MERGE.md），旧版在 /crm/leisure-old
const NEW_URL = '/crm/leisure';
const TYPE = 'E2E前端线网吧';
const SPACES = ['V951', 'V952'];
const ITEM = { name: 'E2E前端线网吧计时', category: 'E2E 前端线', price: 3900 };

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

/** 专用的台位、计费项目（没有就建），把专用业态加进「开单即占用」和休闲娱乐页；返回原来的规则，用完原样放回 */
async function setUp(page: Page): Promise<UsageRules> {
  const original = await getJson<UsageRules>(page, '/api/admin/usage-rules');
  const ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
  const miss = SPACES.filter((c) => !ledger.spaces.some((s) => s.code === c));
  if (miss.length) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...miss.map((c) => `L3,V,${c},${TYPE},1,E2E 前端线 ${c},,E2E 前端线 ${c},E2E`)].join('\r\n');
    await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-frontline-leisure.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
  }
  type Items = { items: { id: number; name: string; active: boolean }[] };
  let item = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name);
  if (!item || !item.active) {
    await (item ? send(page, 'put', `/api/items/${item.id}`, { ...ITEM, active: true }) : send(page, 'post', '/api/items', ITEM));
    item = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM.name)!;
  }
  const base = original.businessTypes.filter((t) => t !== TYPE);
  await send(page, 'put', '/api/admin/usage-rules', {
    businessTypes: [...base, TYPE],
    pricing: { ...original.pricing, [TYPE]: { feeItemId: item.id, minMinutes: 120, stepMinutes: 60, openFeeItemId: null, extraPrice: 1990 } },
    leisureTypes: [TYPE],
  });
  return original;
}

/** 收拾：专用台位上开着的撤单、结束以后房态记的「待清」点清洁完成；规则放回原样；这位客人的明细作废、来访撤销 */
async function tearDown(page: Page, original: UsageRules | null, tag: string | null) {
  const board = await getJson<UsageBoard>(page, '/api/usages/board');
  for (const s of board.spaces) if (SPACES.includes(s.code) && s.usage) await send(page, 'post', `/api/usages/${s.usage.id}/cancel`, { clientKey: randomUUID(), reason: 'E2E 收拾' });
  const rc = await getJson<RoomCenterBoard>(page, '/api/room-center');
  for (const r of rc.rooms)
    if (SPACES.includes(r.code) && r.status === 'dirty' && r.spaceId !== null)
      await send(page, 'post', `/api/room-center/rooms/${r.spaceId}/cleaned`, { clientKey: randomUUID(), expectedVersion: r.version });
  if (original) {
    const pricing = Object.fromEntries(Object.entries(original.pricing).filter(([t]) => t !== TYPE));
    await send(page, 'put', '/api/admin/usage-rules', {
      businessTypes: original.businessTypes.filter((t) => t !== TYPE),
      pricing,
      ...(original.leisureTypes ? { leisureTypes: original.leisureTypes } : {}),
    });
  }
  if (!tag) return;
  const fb = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const visit = fb.tags.find((t) => t.code === tag)?.visit;
  if (!visit) return;
  const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${visit.id}`);
  for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
  await send(page, 'post', `/api/frontdesk/visits/${visit.id}/cancel`, { reason: 'E2E 收拾' });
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
 * 至少 8 位的一串间隔放宽到 120 毫秒；这里敲的都不到 8 位，按 90 毫秒一个字（同 frontline-rooms.spec.ts）
 */
const HAND_DELAY = 90;

/** 在页面上敲字再回车（焦点不在输入框也行：页面全局监听按键） */
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
}

/** 键盘式读卡器：很快地打出芯片号再回车（delay 8 是一般的读卡器，80 是慢的） */
/**
 * 键盘式读卡器：快的（默认，8 毫秒一个字）用键盘直接打；慢的（例如 80 毫秒）用 CDP 带时间戳发键，
 * 页面里量到的间隔就是给的值（同 frontline-cashier.spec.ts 的 slowReader）。不用 keyboard.type 的 delay：
 * 它要等页面处理完一个键才发下一个，开发版上 delay 80 量到的间隔会超过 120 毫秒，偶尔认不出来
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

test.describe('前端线 · 休闲娱乐（新版）', () => {
  test('新地址能打开：三块都在、一排键、页头回旧版、侧栏有入口；对不上的有提示', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('leisure-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('leisure-main')).toBeVisible();
    await expect(page.getByTestId('leisure-side')).toBeVisible();
    await expect(page.getByTestId('leisure-recent')).toContainText('还没有操作');
    await expect(page.getByTestId('leisure-today')).toBeVisible();
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('leisure-input')).toBeFocused();
    // 读卡器连没连上常显在输入框下面（CI 上没有本机设备服务；店主有「看设备状态」）
    await expect(page.getByTestId('reader-status')).toContainText('读卡器没连上');
    await expect(page.getByTestId('reader-line')).toContainText('请手输牌号');
    if (!isMobile) for (const k of ['开台 / 结束', 'F6 结束计时', 'F8 撤单', '选台', '换一类']) await expect(page.getByTestId('leisure-keys')).toContainText(k);
    await expect(page.getByTestId('leisure-old')).toHaveAttribute('href', '/crm/leisure-old');
    // 换过去了：侧栏「新版」一栏不再列，由主导航的「休闲娱乐」进
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-leisure')).toHaveCount(0);

    await typeEnter(page, 'zz?');
    await expect(page.getByText('没有找到「zz?」')).toBeVisible();
    await page.keyboard.press('F2');
    await expect(page.getByText('F2 在这一页没有用')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 旧版在 -old
    await page.getByTestId('leisure-old').click();
    await expect(page).toHaveURL(/\/crm\/leisure-old$/);
    await expect(page.getByTestId('leisure-page')).toBeVisible();
    await expect(page.getByTestId('leisure-desk')).toHaveCount(0);
  });

  test('完整流程：刷手牌 → 就地问开哪一台 → 回车开 → 再刷 → 确认金额结束 → 今天结束的；F8 撤单', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台、结束、撤单，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    let original: UsageRules | null = null;
    let tag: string | null = null;
    try {
      original = await setUp(page);
      await tearDown(page, null, null);
      tag = await checkin(page, 'E2E 前端线休闲');
      await page.goto(NEW_URL);
      await expect(page.getByTestId('leisure-tabs')).toContainText(`${TYPE} 0/2`);
      await expect(page.getByTestId('leisure-info')).toContainText('2 小时 ¥39.00');

      // 刷手牌：右下问开哪一台，第一项最近的空台；回车再问备注（选填），写了回车就开；不问人数
      await typeEnter(page, tag);
      const ask = page.getByTestId('leisure-ask');
      await expect(ask).toContainText(`开台 · 手牌 ${tag}`);
      await expect(ask).toContainText('最近的空台（推荐）');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('备注（选填');
      await typeEnter(page, 'E2E 生日会');
      await expect(page.getByTestId('leisure-recent')).toContainText(`开台了：手牌 ${tag}`);
      const opened = (await getJson<UsageBoard>(page, '/api/usages/board')).spaces.find((s) => SPACES.includes(s.code) && s.usage?.tagCode === tag)!;
      expect(opened.usage).toMatchObject({ guests: 1, note: 'E2E 生日会' });
      const card = page.getByTestId(`leisure-space-${opened.code}`);
      await expect(card).toHaveAttribute('data-status', 'in_use');
      await expect(card).toContainText('刚刚');
      await expect(page.getByTestId('leisure-detail')).toContainText('E2E 生日会');

      // 再刷一次：问结束计时（写人数、收费项目、金额、备注），选 1 结束；「今天结束的」有这一条
      await typeEnter(page, tag);
      await expect(ask).toContainText(`结束计时 · ${opened.code}`);
      await expect(ask).toContainText('结束，挂到手牌 ¥39.00');
      await expect(ask).toContainText('1 人 · ');
      await expect(ask).toContainText(ITEM.name);
      await expect(ask).toContainText('备注 E2E 生日会');
      await page.keyboard.press('1');
      await expect(page.getByTestId('leisure-recent')).toContainText(`${opened.code} 结束了`);
      // 结束以后是空闲，「开单即占用」的业态房态随即记「待清」（照样能开台，卡片写「可开台 · 还没收拾」），两样都对
      await expect(card).toHaveAttribute('data-status', /^(free|dirty)$/);
      await expect(page.getByTestId('leisure-today')).toContainText(`${opened.code} · 手牌 ${tag}`);

      // 再开一台（备注直接回车不写），F8 撤单：写原因，不收费
      await typeEnter(page, tag);
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('备注（选填');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('leisure-recent')).toContainText('开台了');
      const again = (await getJson<UsageBoard>(page, '/api/usages/board')).spaces.find((s) => SPACES.includes(s.code) && s.usage?.tagCode === tag)!;
      expect(again.usage).toMatchObject({ guests: 1, note: '' });
      await page.keyboard.press('F8');
      await expect(ask).toContainText('撤单 ·');
      await typeEnter(page, 'E2E 开错了');
      await expect(page.getByTestId('leisure-recent')).toContainText('撤单了');
      await expect(page.getByTestId('leisure-today')).toContainText('撤单 不收费');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page, original, tag);
    }
  });

  test('没设计费的一类：写去哪设；开台那一问也写；结束不收费、提醒场次费到收银台挂', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台、结束，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    let original: UsageRules | null = null;
    let tag: string | null = null;
    try {
      original = await setUp(page);
      await tearDown(page, null, null);
      // 专用业态去掉计费（tearDown 把规则放回原样）
      await send(page, 'put', '/api/admin/usage-rules', {
        businessTypes: [...original.businessTypes.filter((t) => t !== TYPE), TYPE],
        pricing: Object.fromEntries(Object.entries(original.pricing).filter(([t]) => t !== TYPE)),
        leisureTypes: [TYPE],
      });
      tag = await checkin(page, 'E2E 前端线休闲没计费');
      await page.goto(NEW_URL);
      const unpriced = page.getByTestId('leisure-unpriced');
      await expect(unpriced).toContainText(`${TYPE}还没有设定计费`);
      await expect(unpriced).toContainText('客房 → 派对房等');
      // 店主另写「按价目表一键建」，并能点去后台
      await expect(unpriced).toContainText('按价目表一键建');
      await expect(page.getByTestId('leisure-unpriced-link')).toHaveAttribute('href', '/admin/rooms/rules');

      await typeEnter(page, tag);
      const ask = page.getByTestId('leisure-ask');
      await expect(ask).toContainText(`开台 · 手牌 ${tag}`);
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('备注（选填');
      await expect(ask).toContainText('还没有设定计费');
      await expect(ask).toContainText('客房 → 派对房等');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('leisure-recent')).toContainText(`开台了：手牌 ${tag}`);

      // 结束：不收费，提醒场次费另到收银台挂到这张手牌
      await typeEnter(page, tag);
      await expect(ask).toContainText('结束计时 ·');
      await expect(ask).toContainText('场次费');
      await expect(ask).toContainText(`手牌 ${tag}`);
      await expect(ask).toContainText('结束（不收费）');
      await page.keyboard.press('1');
      await expect(page.getByTestId('leisure-recent')).toContainText('场次费');
      await expect(page.getByTestId('leisure-today')).toContainText('结束，不收费');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page, original, tag);
    }
  });
});

test.describe('前端线 · 休闲娱乐（新版）· 进入权限', () => {
  // 8.3.19 换到原地址以后照原入口的权限（「客房入住、退房」）：只有「客房打扫、维修」的后勤打开原地址、-old、/crm/new/leisure 都被带走。
  // 换过去以前新地址给后勤留的「只能看」进不来了，同柜况、客诉台账换过去时一样（进入权限照原来，FRONTLINE_MERGE.md 第 1 节）
  test('后勤打开休闲娱乐被带走，不画新版也不画旧版', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '地址与权限，与尺寸无关');
    // 后勤的首页在 ERP、不在门店导航里：直接用接口登录再开页面（照 frontline-cashier.spec.ts）
    const res = await page.request.post('/api/auth/login', { data: { username: 'lixiao', password: PASSWORD } });
    expect(res.ok(), await res.text()).toBe(true);
    const me = (await res.json()) as { permissions: string[] };
    test.skip(!me.permissions.includes('room.housekeep') || me.permissions.includes('room.operate'), '演示账号 lixiao 的权限和预期的不一样（应该只有「客房打扫、维修」）');
    for (const path of [NEW_URL, `${NEW_URL}-old`, '/crm/new/leisure']) {
      await page.goto(path);
      await expect(page, path).not.toHaveURL(/\/crm\/(new\/)?leisure(-old)?$/);
      await expect(page.getByTestId('leisure-desk'), path).toHaveCount(0);
      await expect(page.getByTestId('leisure-page'), path).toHaveCount(0);
    }
  });
});

test.describe('前端线 · 休闲娱乐（新版）· 刷卡', () => {
  test.setTimeout(120_000);
  // 这条用例专用的芯片号，走完解绑
  const CARD = { guest: 'E2EC51001', free: 'E2EC51002', unbound: 'E2EC51009' } as const;
  interface PoolTag {
    id: number;
    code: string;
    cardUid: string | null;
  }
  const poolOf = (page: Page) => getJson<PoolTag[]>(page, '/api/frontdesk/tags');
  const bindCard = async (page: Page, id: number, cardUid: string | null) => {
    const res = await page.request.put(`/api/frontdesk/tags/${id}/card`, { data: { cardUid } });
    expect(res.ok(), `绑卡 ${id} ${cardUid} → ${res.status()} ${await res.text()}`).toBe(true);
  };
  const unbindAll = async (page: Page) => {
    for (const t of (await poolOf(page)).filter((x) => x.cardUid && Object.values(CARD).includes(x.cardUid as (typeof CARD)[keyof typeof CARD]))) await bindCard(page, t.id, null);
  };

  test('滴卡 = 敲牌号：问开哪一台、卡号不留在框里；重复「本次已刷」；数字开头的卡号不选项；空牌、没绑的写原因；手敲 8 位照旧', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、开台、绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    let original: UsageRules | null = null;
    let tag: string | null = null;
    try {
      original = await setUp(page);
      await tearDown(page, null, null);
      tag = await checkin(page, 'E2E 前端线休闲刷卡');
      const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
      const pool = await poolOf(page);
      const free = board.tags.find((t) => t.kind === 'normal' && t.active && !t.locked && !t.visit && !pool.find((x) => x.code === t.code)?.cardUid)?.code;
      test.skip(!free, '库里此刻挑不出一张没绑卡的空牌');
      const idOf = (code: string) => pool.find((x) => x.code === code)!.id;
      await bindCard(page, idOf(tag), CARD.guest);
      await bindCard(page, idOf(free!), CARD.free);
      await page.goto(NEW_URL);
      // 看板取到以后才收读卡（还没取到时读卡器打的字照常进框）
      await expect(page.getByTestId(`leisure-space-${SPACES[0]}`)).toBeVisible();
      const input = page.getByTestId('leisure-input');
      const ask = page.getByTestId('leisure-ask');

      // 快的读卡器：等于敲了牌号回车 → 问开哪一台；卡号没留在框里，也没跑「没有找到」
      await swipe(page, CARD.guest);
      await expect(ask).toContainText(`开台 · 手牌 ${tag}`);
      await expect(input).toHaveValue('');
      await expect(page.getByText(/没有找到「/)).toHaveCount(0);
      // 同一次操作再滴：不再读
      await swipe(page, CARD.guest);
      await expect(page.getByText(`${tag} 本次已刷`).first()).toBeVisible();
      await expect(page.getByTestId('reader-message')).toContainText('本次已刷');
      await expect(page.getByTestId('reader-message')).toHaveAttribute('data-tone', 'warn');
      // 有选项的问句里滴一张以 1 开头的卡（第 3 位是 5）：不会把第 1 项按下去，框里没有字
      await swipe(page, '1357924680');
      await page.waitForTimeout(400);
      await expect(ask).toContainText(`开台 · 手牌 ${tag}`);
      await expect(input).toHaveValue('');
      // 人手按 1：选第一台，再问备注；问备注时滴这一张只提示「本次已刷」，卡号不进备注
      await page.keyboard.press('1');
      await expect(ask).toContainText('备注（选填');
      await swipe(page, CARD.guest);
      await expect(page.getByTestId('reader-message')).toContainText('本次已刷');
      await expect(input).toHaveValue('');
      await expect(ask).toContainText('备注（选填');
      // 比认得出的还慢的读卡器（同人手，每个字 150 毫秒）打进 8 位回车：不当备注，重新问
      await page.keyboard.type('12345678', { delay: 150 });
      await page.keyboard.press('Enter');
      await expect(page.getByText('这像是刷到的卡号，不是备注').first()).toBeVisible();
      await expect(ask).toContainText('备注（选填');
      await expect(input).toHaveValue('');
      // 直接回车不写备注：开台
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('leisure-recent')).toContainText(`开台了：手牌 ${tag}`);

      // 慢的读卡器（字间隔 80 毫秒）滴在用的牌：问结束计时；Esc 不结束
      await swipe(page, CARD.guest, 80);
      await expect(ask).toContainText(`结束计时 · ${SPACES[0]} · 手牌 ${tag}`);
      await expect(input).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);

      // 空牌（没发出去）：不问开台，写原因；没绑手牌的卡：提示去手牌池绑
      await swipe(page, CARD.free);
      await expect(page.getByText(`手牌 ${free} 没有在店的客人`).first()).toBeVisible();
      await swipe(page, CARD.unbound);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      await expect(page.getByTestId('reader-message')).toContainText('这张卡没绑手牌');
      await expect(page.getByTestId('reader-message')).toHaveAttribute('data-tone', 'error');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      // 手输照旧：8 位数字按人手的速度（每个字 150 毫秒）敲再回车，走敲字的流程（「没有找到」），不当刷卡、框里的字不被抹掉
      await input.focus();
      await page.keyboard.type('12345678', { delay: 150 });
      await expect(input).toHaveValue('12345678');
      await page.keyboard.press('Enter');
      await expect(page.getByText('没有找到「12345678」')).toBeVisible();
      await expect(page.getByTestId(`leisure-space-${SPACES[0]}`)).toHaveAttribute('data-status', 'in_use');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await tearDown(page, original, tag);
    }
  });
});

test.describe('前端线 · 休闲娱乐（新版）· 三台目标设备', () => {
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
    await expect(page.getByTestId('leisure-desk')).toBeVisible();
    await expect(page.getByTestId('leisure-input')).toBeVisible();
    await expectFits(page);
  } finally {
    await ctx.close();
  }
}

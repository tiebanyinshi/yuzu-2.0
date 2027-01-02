// 前端线第三波 · 休闲娱乐（新版，docs/FRONTLINE_LEISURE.md）：8.3.19 起新版换到原地址 /crm/leisure（/crm/new/leisure 跳过来）；
// 8.3.23 起旧版删了（店主 2026-12-03 QM9），/crm/leisure-old 跳回原地址。
//   ① 新地址能打开：左边页签与台位、右边一栏、底部整页唯一的输入框与一排键都在；页头没有「旧版」按钮、-old 跳回原地址；侧栏「新版」一栏不再列；
//      敲一样都对不上的有提示；F2 提示在这一页没有用；
//   ② 完整流程（会开台、结束，只在门店电脑跑）：自己的业态、台位、计费 → 刷手牌（敲牌号）→ 右下问开哪一台，回车开第一台 →
//      问备注（选填）→ 再刷一次 → 问结束计时（写人数、收费项目、金额、备注）→ 选 1 结束 → 「今天结束的」有这一条；再开一台按 F8 撤单（写原因，不收费）；
//      没设计费的一类：写去哪设（后台「房间 → 规则 → 派对房等」），结束不收费、提醒场次费到收银台挂（新老页面合并补的，docs/FRONTLINE_MERGE.md）；
//      底部常显读卡器连没连上（共用的 ReaderStatusLine）；
//      结束以后的「待清」选中按 F9 清洁完成，台位不走待查、直接空闲（店主 2026-12-15）；
//   ③ 只能打扫的岗位（后勤 lixiao：有「客房打扫、维修」，没有「客房入住、退房」）：店主 2026-12-15 起进得去台位页，只能改房态——
//      开台提示要权限，F10 标待清、F9 清洁完成照做；
//   ④ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）；
//   ⑤ 刷卡（需求方 2026-12-01，共用部件 deskCard.ts，只在门店电脑跑）：给这条用例的客人和一张空牌绑专用的芯片号（E2EC5 开头），
//      键盘式读卡器（快、慢）滴卡 = 敲牌号；同一次操作再滴「本次已刷」；问开哪一台时以 1 开头的卡号不把第 1 项按下去；
//      空牌、没绑的写原因；人手 150 毫秒一个字敲 8 位回车照旧是敲的字。走完解绑。
//   ⑥ 台位改房态（店主 2026-12-15，只在门店电脑跑）：空闲的台 F9 用不上写为什么；F10 标待清 → F9 清洁完成（不走待查）；
//      F11 维修写原因、选几时修好 → 维修中开不了台 → F9 恢复使用。
//   ⑦ 回车多按几下、按住不放（内测复盘，2027-01-01，只在门店电脑跑）：开台还在路上时不落到停着的另一台上；
//      选中在用的台按住、连按两下，「结束计时」那一问留着等人看过再按，不自己结束。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
// 专用的业态、台位（三层 V951、V952）、计费项目留在库里下次沿用；「开单即占用」的规则用完恢复原样，「待清」点掉，来访撤销，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import type { SpaceLedger } from '../src/shared/spaces';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { UsageBoard, UsageRules } from '../src/shared/usages';
import { expectFits } from './fits';
import { loginToMain as login } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.19 起新版换到原地址（docs/FRONTLINE_MERGE.md），8.3.23 起旧版删了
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

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 台位台账里没有这几个就建（台账删不掉，建一次以后都用它） */
async function ensureSpaces(page: Page, codes: readonly string[], type: string) {
  const ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
  const miss = codes.filter((c) => !ledger.spaces.some((s) => s.code === c));
  if (!miss.length) return;
  const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...miss.map((c) => `L3,V,${c},${type},1,E2E 前端线 ${c},,E2E 前端线 ${c},E2E`)].join('\r\n');
  await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-frontline-leisure.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
}

/** 专用的台位、计费项目（没有就建），把专用业态加进「开单即占用」和休闲娱乐页；返回原来的规则，用完原样放回 */
async function setUp(page: Page): Promise<UsageRules> {
  const original = await getJson<UsageRules>(page, '/api/admin/usage-rules');
  await ensureSpaces(page, SPACES, TYPE);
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

/** 收拾：专用台位上开着的撤单、结束以后房态记的「待清」点清洁完成（待查的再查房完成）；规则放回原样；这位客人的明细作废、来访撤销 */
async function tearDown(page: Page, original: UsageRules | null, tag: string | null) {
  const board = await getJson<UsageBoard>(page, '/api/usages/board');
  for (const s of board.spaces) if (SPACES.includes(s.code) && s.usage) await send(page, 'post', `/api/usages/${s.usage.id}/cancel`, { clientKey: randomUUID(), reason: 'E2E 收拾' });
  // 店主 2026-12-15：台位页能设维修（F11），半路失败留下的维修先恢复使用
  const maint = await getJson<RoomCenterBoard>(page, '/api/room-center');
  for (const r of [...maint.tables, ...maint.rooms])
    if (SPACES.includes(r.code) && r.maintenance && r.spaceId !== null)
      await send(page, 'post', `/api/room-center/rooms/${r.spaceId}/restore`, { clientKey: randomUUID(), expectedVersion: r.version, note: 'E2E 收拾' });
  const rc = await getJson<RoomCenterBoard>(page, '/api/room-center');
  // 店主 2026-12-10：台位单独列在 tables（不算房间）
  for (const r of [...rc.tables, ...rc.rooms])
    if (SPACES.includes(r.code) && r.status === 'dirty' && r.spaceId !== null)
      await send(page, 'post', `/api/room-center/rooms/${r.spaceId}/cleaned`, { clientKey: randomUUID(), expectedVersion: r.version });
  // 店主 2026-12-14：后台开着「先待查」（演示库默认开）的清洁完成以后待查，再点查房完成回到空闲
  const after = await getJson<RoomCenterBoard>(page, '/api/room-center');
  for (const r of [...after.tables, ...after.rooms])
    if (SPACES.includes(r.code) && r.status === 'inspect' && r.spaceId !== null)
      await send(page, 'post', `/api/room-center/rooms/${r.spaceId}/inspected`, { clientKey: randomUUID(), expectedVersion: r.version });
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
  test('新地址能打开：三块都在、一排键、页头没有旧版按钮、-old 跳回原地址、侧栏有入口；对不上的有提示', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await page.goto(NEW_URL);
    const desk = page.getByTestId('leisure-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('leisure-main')).toBeVisible();
    if ((page.viewportSize()?.width ?? 1440) >= 1024) {
      await expect(page.getByTestId('leisure-side')).toBeVisible();
      await expect(page.getByTestId('leisure-recent')).toContainText('还没有操作');
      await expect(page.getByTestId('leisure-today')).toBeVisible();
    } else {
      await expect(page.getByTestId('leisure-side')).toBeHidden();
      await page.getByTestId('leisure-side-toggle').click();
      await expect(page.getByTestId('leisure-side')).toBeVisible();
      await expect(page.getByTestId('leisure-recent')).toContainText('还没有操作');
      await expect(page.getByTestId('leisure-today')).toBeVisible();
      await page.getByTestId('leisure-side-close').click();
      await expect(page.getByTestId('leisure-side')).toBeHidden();
    }
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('leisure-input')).toBeFocused();
    // 读卡器连没连上常显在输入框下面（CI 上没有本机设备服务；店主有「看设备状态」）
    await expect(page.getByTestId('reader-status')).toContainText('读卡器没连上');
    await expect(page.getByTestId('reader-line')).toContainText('请手输牌号');
    if (!isMobile) for (const k of ['开台 / 结束', 'F6 结束计时', 'F8 撤单', '选台', '换一类']) await expect(page.getByTestId('leisure-keys')).toContainText(k);
    await expect(page.getByTestId('leisure-old')).toHaveCount(0);
    // 换过去了：侧栏「新版」一栏不再列，由主导航的「休闲娱乐」进
    await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-leisure')).toHaveCount(0);

    await typeEnter(page, 'zz?');
    await expect(page.getByText('没有找到「zz?」')).toBeVisible();
    await page.keyboard.press('F2');
    await expect(page.getByText('F2 在这一页没有用')).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 8.3.23 起旧版删了（店主 2026-12-03 QM9）：页头没有「旧版」按钮，-old（书签、站内通知里还有）跳回原地址
    await page.goto(`${NEW_URL}-old`);
    await expect(page).toHaveURL(new RegExp(`${NEW_URL}$`));
    await expect(page.getByTestId('leisure-desk')).toBeVisible();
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
      // 店主 2026-12-15：结束以后的「待清」就在这一页收拾——选中按 F9 清洁完成；台位不走待查（演示库开着「先待查」），直接空闲
      await expect(card).toHaveAttribute('data-status', 'dirty');
      await card.click();
      await expect(page.getByTestId('leisure-detail')).toContainText('F9「清洁完成」');
      await page.keyboard.press('F9');
      await expect(page.getByTestId('leisure-recent')).toContainText(`${opened.code} 清洁完成`);
      await expect(card).toHaveAttribute('data-status', 'free');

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

  test('先占住（防并发 BK24）：别处正在开的台写着谁；敲手牌时排到后面；点到当场问，换一台接着选、接手那边停下', async ({ page, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '两处登录对着开台，只在门店电脑尺寸跑一次');
    test.setTimeout(150_000);
    await login(page, 'linlan');
    const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080', viewport: { width: 1440, height: 900 } });
    const li = await context.newPage();
    const soon = { timeout: 12_000 };
    let original: UsageRules | null = null;
    let tag: string | null = null;
    try {
      original = await setUp(page);
      await tearDown(page, null, null);
      tag = await checkin(page, 'E2E 前端线占台');
      await login(li, 'zhangjl');
      const nameOf = async (p: Page) => (await getJson<{ staff: { displayName: string } }>(p, '/api/auth/me')).staff.displayName;
      const [wang, zhang] = [await nameOf(page), await nameOf(li)];
      const [A, B] = SPACES;
      for (const p of [page, li]) {
        await p.goto(NEW_URL);
        await expect(p.getByTestId(`leisure-space-${A}`)).toHaveAttribute('data-status', 'free');
      }
      const [mine, his] = [page.getByTestId('leisure-ask'), li.getByTestId('leisure-ask')];

      // 甲选了一台、正在问手牌：别处的卡片上写着谁
      await page.getByTestId(`leisure-space-${A}`).click();
      await page.keyboard.press('Enter');
      await expect(mine).toContainText(`开台 · ${A}`);
      await expect(li.getByTestId(`leisure-held-${A}`)).toHaveText(`${wang} 正在开台`, soon);
      await expect(page.getByTestId(`leisure-held-${A}`)).toHaveCount(0);

      // 乙敲手牌：没人占着的那台排第一；硬选甲那一台就当场问，换一台回到选台
      await typeEnter(li, tag);
      await expect(his).toContainText(`开台 · 手牌 ${tag}`);
      await expect(his.getByRole('button').first()).toContainText(B!);
      await expect(his.getByRole('button', { name: new RegExp(A!) })).toContainText(`${wang} 正在开台`);
      await his.getByRole('button', { name: new RegExp(A!) }).click();
      await expect(his).toContainText(`${A} 别处先选了`);
      await his.getByRole('button', { name: /换一台.*让给他/ }).click();
      await expect(his).toContainText(`开台 · 手牌 ${tag}`);

      // 再选它、接手：甲那一步停下，写明谁接手的；乙开成
      await his.getByRole('button', { name: new RegExp(A!) }).click();
      await his.getByRole('button', { name: /我来接手/ }).click();
      await expect(his).toContainText('备注（选填');
      await expect(mine.getByTestId('ask-panel')).toHaveCount(0, soon);
      await expect(page.getByText(`${A} 被 ${zhang}`).first()).toBeVisible();
      await li.keyboard.press('Enter');
      await expect(li.getByTestId('leisure-recent')).toContainText(`开台了：手牌 ${tag}`);
      await expect(page.getByTestId(`leisure-space-${A}`)).toHaveAttribute('data-status', 'in_use', soon);
      await expect(page.getByTestId(`leisure-held-${A}`)).toHaveCount(0, soon);
    } finally {
      // 关页面之前先离开：占着的马上放开
      for (const p of [page, li]) await p.goto('about:blank');
      await context.close();
      await tearDown(page, original, tag);
    }
  });

  // 店主 2027-01-02，JD13：改的时候「保存」上面列出这一台、已开多久，改回原价就不写；照常点一次保存，提示里再写一句。只在门店电脑跑
  test('开着的台，后台规则页改价：保存前列出这一台，改回去就不写；保存不多一步，提示里再写一句', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台、改规则，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    let original: UsageRules | null = null;
    let tag: string | null = null;
    try {
      original = await setUp(page);
      await tearDown(page, null, null);
      tag = await checkin(page, 'E2E 前端线休闲改价');
      const board = await getJson<UsageBoard>(page, '/api/usages/board');
      await send(page, 'post', '/api/usages', { clientKey: randomUUID(), spaceId: board.spaces.find((s) => s.code === SPACES[0])!.id, tagCode: tag });

      await page.goto('/admin/rooms/rules');
      const card = page.getByTestId('usage-rules');
      await card.locator('summary').click();
      const price = card.getByTestId(`usage-pricing-price-${TYPE}`);
      const notice = card.getByTestId('usage-rules-open');
      await expect(price).toBeVisible();
      await expect(notice).toHaveCount(0);
      const line = `这几间还开着，会按新价收：${TYPE} ${SPACES[0]}（已开 `;
      await price.fill('49');
      await expect(notice).toContainText(line);
      await price.fill('');
      await expect(notice).toHaveCount(0);
      await price.fill('49');
      await expect(notice).toContainText(line);
      await card.getByTestId('usage-rules-save').click();
      const toast = page.locator('[data-mo-out="toast"]').filter({ hasText: '开单即占用的业态与计费已保存' });
      await expect(toast).toContainText(line);
      await expect(notice).toHaveCount(0);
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
      await expect(unpriced).toContainText('房间 → 规则 → 派对房等');
      // 去后台链接还在
      await expect(page.getByTestId('leisure-unpriced-link')).toHaveAttribute('href', '/admin/rooms/rules');

      await typeEnter(page, tag);
      const ask = page.getByTestId('leisure-ask');
      await expect(ask).toContainText(`开台 · 手牌 ${tag}`);
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('备注（选填');
      await expect(ask).toContainText('还没有设定计费');
      await expect(ask).toContainText('房间 → 规则 → 派对房等');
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

test.describe('前端线 · 休闲娱乐（新版）· 回车多按（内测复盘，2027-01-01）', () => {
  /** 第一台（V951）有客人甲在用、打开页面就选着它；另发一张牌给客人乙。发出去的结束计时记在 ended 里（拦下，不真的结束） */
  async function withUsed(page: Page, run: (x: { used: string; tagB: string; ended: string[] }) => Promise<void>) {
    await login(page, 'linlan');
    let original: UsageRules | null = null;
    const tags: string[] = [];
    try {
      original = await setUp(page);
      await tearDown(page, null, null);
      tags.push(await checkin(page, 'E2E 前端线休闲甲'), await checkin(page, 'E2E 前端线休闲乙'));
      const space = (await getJson<UsageBoard>(page, '/api/usages/board')).spaces.find((s) => s.code === SPACES[0])!;
      await send(page, 'post', '/api/usages', { clientKey: randomUUID(), spaceId: space.id, tagCode: tags[0], guests: 1, note: '' });
      const ended: string[] = [];
      await page.route('**/api/usages/*/end', async (route) => {
        ended.push(new URL(route.request().url()).pathname);
        await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'E2E', message: '用例：没有真的结束' } }) });
      });
      await page.goto(NEW_URL);
      const card = page.getByTestId(`leisure-space-${SPACES[0]}`);
      await expect(card).toHaveAttribute('data-status', 'in_use');
      await expect(page.getByTestId('leisure-detail')).toContainText(`手牌 ${tags[0]}`);
      await run({ used: SPACES[0]!, tagB: tags[1]!, ended });
      await expect(card).toHaveAttribute('data-status', 'in_use');
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await tearDown(page, original, tags[0] ?? null);
      await tearDown(page, null, tags[1] ?? null);
    }
  }
  const askOf = (page: Page) => page.getByTestId('leisure-ask');

  test('给另一位客人开台、还没回来时多按两下回车：停着的那一台（别的客人在用）不结束计时', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台，只在门店电脑尺寸跑一次');
    await withUsed(page, async ({ used, tagB, ended }) => {
      await page.route(
        (u) => u.pathname === '/api/usages',
        async (route) => {
          if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 1_500));
          await route.continue();
        },
      );
      await typeEnter(page, tagB);
      await expect(askOf(page)).toContainText(`开台 · 手牌 ${tagB}`);
      await page.keyboard.press('Enter');
      await expect(askOf(page)).toContainText('备注（选填');
      const sent = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/usages');
      await page.keyboard.press('Enter');
      await sent;
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('leisure-recent')).toContainText(`开台了：手牌 ${tagB}`, { timeout: 15_000 });
      expect(ended).toEqual([]);
      // 也没有留下一句「结束计时」，被当成刚才那一步的确认
      await expect(askOf(page).getByTestId('ask-panel')).toHaveCount(0);
      await expect(page.getByTestId(`leisure-space-${used}`)).toHaveAttribute('data-status', 'in_use');
    });
  });

  test('开台还没回来时员工换到别的类别：回来以后停在那一类，不拉回刚开的台', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台，只在门店电脑尺寸跑一次');
    await withUsed(page, async ({ tagB }) => {
      // 第二类可换的自己建（库里不一定有别的台位）；收拾时规则放回原样
      const second = 'E2E前端线棋牌';
      await ensureSpaces(page, ['V953'], second);
      const rules = await getJson<UsageRules>(page, '/api/admin/usage-rules');
      await send(page, 'put', '/api/admin/usage-rules', { businessTypes: [...rules.businessTypes.filter((t) => t !== second), second], pricing: rules.pricing, leisureTypes: [TYPE, second] });
      await page.reload();
      await expect(page.getByTestId(`leisure-space-${SPACES[0]}`)).toHaveAttribute('data-status', 'in_use');
      let back = () => {};
      const gate = new Promise<void>((r) => (back = r));
      await page.route(
        (u) => u.pathname === '/api/usages',
        async (route) => {
          if (route.request().method() === 'POST') await gate;
          await route.continue();
        },
      );
      await typeEnter(page, tagB);
      await expect(askOf(page)).toContainText(`开台 · 手牌 ${tagB}`);
      await page.keyboard.press('Enter');
      await expect(askOf(page)).toContainText('备注（选填');
      const sent = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/usages');
      await page.keyboard.press('Enter');
      await sent;
      const other = page.getByTestId('leisure-tabs').getByRole('tab').filter({ hasText: second });
      await other.click();
      await expect(other).toHaveAttribute('aria-selected', 'true');
      back();
      await expect(page.getByTestId('leisure-recent')).toContainText(`开台了：手牌 ${tagB}`, { timeout: 15_000 });
      await expect(other).toHaveAttribute('aria-selected', 'true');
      // 换回来，收尾时核对甲那一台还在用
      await page.getByTestId('leisure-tabs').getByRole('tab').filter({ hasText: TYPE }).click();
    });
  });

  test('选中在用的台按住回车不放：停在「结束计时」那一问，不自己结束', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台，只在门店电脑尺寸跑一次');
    await withUsed(page, async ({ used, ended }) => {
      for (let i = 0; i < 15; i++) {
        await page.keyboard.down('Enter');
        await page.waitForTimeout(40);
      }
      await page.keyboard.up('Enter');
      expect(ended).toEqual([]);
      await expect(askOf(page)).toContainText(`结束计时 · ${used}`);
      await page.keyboard.press('Escape');
    });
  });

  test('选中在用的台连按两下回车：第二下不当作答，看过以后再按才结束', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开台，只在门店电脑尺寸跑一次');
    await withUsed(page, async ({ used, ended }) => {
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(500);
      expect(ended).toEqual([]);
      await expect(askOf(page)).toContainText(`结束计时 · ${used}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('leisure-recent')).toContainText('结束没成');
      expect(ended).toHaveLength(1);
    });
  });
});

test.describe('前端线 · 休闲娱乐（新版）· 台位改房态', () => {
  // 店主 2026-12-15：台位（网吧、桌球）的待清、维修在台位页上改——F9 收拾好了（清洁完成 / 查房完成 / 恢复使用）、F10 标待清、F11 维修
  test('空闲的台 F10 标待清 → F9 清洁完成（不走待查）；F11 维修写原因、选几时修好 → 开不了台 → F9 恢复使用', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改房态，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    let original: UsageRules | null = null;
    try {
      original = await setUp(page);
      await tearDown(page, null, null);
      await page.goto(NEW_URL);
      await expect(page.getByTestId('leisure-keys')).toContainText('F9 清洁完成');
      await expect(page.getByTestId('leisure-keys')).toContainText('F11 维修');
      const code = SPACES[1]!;
      const card = page.getByTestId(`leisure-space-${code}`);
      await expect(card).toHaveAttribute('data-status', 'free');
      await card.click();
      const ask = page.getByTestId('leisure-ask');
      const recent = page.getByTestId('leisure-recent');

      // 空闲的台按 F9：用不上，写为什么
      await page.keyboard.press('F9');
      await expect(page.getByText(`${code} 现在不能清洁完成`)).toBeVisible();

      // F10 标待清：说明选填，回车
      await page.keyboard.press('F10');
      await expect(ask).toContainText(`标待清 · ${code}`);
      await typeEnter(page, 'E2E 洒了饮料');
      await expect(recent).toContainText(`${code} 标待清`);
      await expect(card).toHaveAttribute('data-status', 'dirty');

      // F9 清洁完成：台位直接空闲，不走待查
      await page.keyboard.press('F9');
      await expect(recent).toContainText(`${code} 清洁完成`);
      await expect(card).toHaveAttribute('data-status', 'free');

      // F11 维修：写原因、按 1 选「1小时」；维修中开不了台
      await page.keyboard.press('F11');
      await expect(ask).toContainText(`维修 · ${code}`);
      await typeEnter(page, 'E2E 键盘坏了');
      await expect(ask).toContainText(`预计多久修好 · ${code}`);
      await page.keyboard.press('1');
      await expect(recent).toContainText(`${code} 设为维修：E2E 键盘坏了`);
      await expect(card).toHaveAttribute('data-status', 'maintenance');
      await expect(page.getByTestId('leisure-detail')).toContainText('F9 恢复使用');
      await page.keyboard.press('Enter');
      await expect(page.getByText(`${code} 维修中（E2E 键盘坏了），不能开台`)).toBeVisible();

      // F9 恢复使用：说明选填，回车；回到空闲
      await page.keyboard.press('F9');
      await expect(ask).toContainText(`恢复使用 · ${code}`);
      await typeEnter(page, 'E2E 换好了');
      await expect(recent).toContainText(`${code} 恢复使用`);
      await expect(card).toHaveAttribute('data-status', 'free');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await tearDown(page, original, null);
    }
  });
});

test.describe('前端线 · 休闲娱乐（新版）· 进入权限', () => {
  // 8.3.19 换到原地址以后照原入口的权限（「客房入住、退房」），只能打扫的后勤进不来。
  // 店主 2026-12-15：收拾、报修台位要在台位页上做，只有「客房打扫、维修」的后勤也进得去，只能改房态（开台、结束照旧要「客房入住、退房」）；
  // 侧栏上照旧是「房间」那一个，从「房间」页头的「台位」过来
  test('后勤打开休闲娱乐进得去：只能改房态——开台要权限，F10 标待清、F9 清洁完成', async ({ page, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '地址与权限，与尺寸无关');
    // 店主另开一个窗口建专用的台位、收拾
    const ownerCtx = await browser.newContext({ baseURL: BASE, locale: 'zh-CN' });
    const owner = await ownerCtx.newPage();
    let original: UsageRules | null = null;
    try {
      await login(owner, 'linlan');
      original = await setUp(owner);
      await tearDown(owner, null, null);
      // 后勤的首页在 ERP、不在门店导航里：直接用接口登录再开页面（照 frontline-cashier.spec.ts）
      const res = await page.request.post('/api/auth/login', { data: { username: 'lixiao', password: PASSWORD } });
      expect(res.ok(), await res.text()).toBe(true);
      const me = (await res.json()) as { permissions: string[] };
      test.skip(!me.permissions.includes('room.housekeep') || me.permissions.includes('room.operate'), '演示账号 lixiao 的权限和预期的不一样（应该只有「客房打扫、维修」）');
      for (const path of [`${NEW_URL}-old`, '/crm/new/leisure']) {
        await page.goto(path);
        await expect(page, path).toHaveURL(new RegExp(`${NEW_URL}$`));
      }
      await page.goto(NEW_URL);
      await expect(page.getByTestId('leisure-desk')).toBeVisible();
      await expect(page.getByTestId('leisure-desk')).toContainText('只能改房态');
      const code = SPACES[0]!;
      const card = page.getByTestId(`leisure-space-${code}`);
      await expect(card).toHaveAttribute('data-status', 'free');
      await card.click();
      // 开台要「客房入住、退房」
      await page.keyboard.press('Enter');
      await expect(page.getByText('客房入住、退房').first()).toBeVisible();
      await page.keyboard.press('Escape');
      // 改房态照房态页要「客房打扫、维修」：标待清、清洁完成
      await page.keyboard.press('F10');
      await expect(page.getByTestId('leisure-ask')).toContainText(`标待清 · ${code}`);
      await page.keyboard.press('Enter');
      await expect(card).toHaveAttribute('data-status', 'dirty');
      await page.keyboard.press('F9');
      await expect(page.getByTestId('leisure-recent')).toContainText(`${code} 清洁完成`);
      await expect(card).toHaveAttribute('data-status', 'free');
    } finally {
      await tearDown(owner, original, null);
      await ownerCtx.close();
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

// 尚未启用机位报到入口。这个用例只模拟服务端已判定的状态，数据库与使用单的实际关联另在 leisure-v8210.test.ts 里验。
test('网吧电脑提醒不替换台位状态，桌球等其他业态不显示电脑', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== '门店电脑', '合成看板在门店电脑上验证');
  await login(page, 'linlan');
  const base = { floorCode: 'L1', capacity: 1, usage: null, priced: false, pricing: null };
  const board: UsageBoard = {
    businessTypes: ['网吧', '桌球'],
    leisureTypes: ['网吧', '桌球'],
    spaces: [
      { ...base, id: 99001, businessType: '网吧', code: 'NC01', displayName: '网吧一号', machine: 'idle_unlocked' },
      { ...base, id: 99002, businessType: '网吧', code: 'NC02', displayName: '网吧二号', machine: 'unbound' },
      { ...base, id: 99003, businessType: '桌球', code: 'TQ03', displayName: '桌球三号' },
    ],
  };
  await page.route('**/api/usages/board', async (route) => route.fulfill({ json: board }));
  await page.goto(NEW_URL);
  const first = page.getByTestId('leisure-space-NC01');
  await expect(first).toHaveAttribute('data-status', 'free');
  await expect(first).toContainText('未开台，电脑已解锁');
  await expect(page.getByTestId('leisure-space-NC02')).toContainText('电脑未绑定');
  await expectFits(page);
  await page.getByRole('tab', { name: /桌球/ }).click();
  await expect(page.getByTestId('leisure-space-TQ03')).toBeVisible();
  await expect(page.getByTestId('leisure-space-TQ03')).not.toContainText('电脑');
});

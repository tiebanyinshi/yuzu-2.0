// 防并发第三期第 1 步 BK19（店主 2026-12-23「要提前告诉操作员有其他人正在进行操作」「可以接手」，docs/PENDING_DECISIONS.md「防并发」）：
//   先占住房间、手牌。全部是两处登录真的对着做，会发牌、开房，只在门店电脑跑一次。
//   ① 房态：别处选中一间，这边的卡片写谁在开房、自动排房跳过；点到了当场问，「换一间」客人、项目都留着，「我来接手」那边马上收到、只空出房间；
//      退出、开完都放开；只开房（一问一答）做到一半也占着，被接手了停下来；
//   ② 发卡台：两台同时敲人数，不会分到同一张；一台手点了另一台自动分的，那台自动换一张、称呼跟过去；两台都手点同一张当场问；
//   ③ 项目安排：选房里写着谁在用，自动排房排开；手选了别处的先问；被接手的那一位只空出房间；
//      核对框已经打开时才问到这位客人别处正在安排：选「先不安排」，核对框跟着收起来，不给他出单（内测复盘，2027-01-01；别处那一份是假的）；
//   ④ 窗口切到后台照旧占着；报到接口整个坏掉：照样选房、发牌，不弹报错；
//   ⑤ 技师（第 2 步 BK25）：点名选了谁，别处的钟房、选技师都写着；点到当场问，换一位、接手都不丢已填的；点了正忙的先说前面还有几位。
// 依赖演示数据（店主 linlan、值班经理 zhangjl、前台 xiaozhou，密码 yuzu2026；仅独立演示库）。
// 专用的空间（三层 Q361–Q363）、项目留在库里下次沿用；发的牌、开的房结束时收拾掉，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { ClockroomBoard } from '../src/shared/clockroom';
import type { DeskPresenceReply } from '../src/shared/desk-presence';
import type { BoardTag } from '../src/shared/frontdesk';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { loginToMain as login } from './portal';

pinBusinessDayAwayFromNow();

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
/** 两间单人的、一间双人的 */
const [ONE, TWO, PAIR] = ['Q361', 'Q362', 'Q363'] as const;
const ITEM = { name: 'E2E先占住足疗', category: 'E2E 先占住', price: 9900, durationMinutes: 60, technicianRequired: true };
/** 专用的两位技师，平时停用，不占别的用例的轮钟 */
const TECHS = [
  { techNo: 'R93', name: 'E2E 先占住技师甲' },
  { techNo: 'R94', name: 'E2E 先占住技师乙' },
] as const;
const PRESENCE = '**/api/frontdesk/presence';
/** 别处 3 秒报到一次 */
const SOON = { timeout: 12_000 };

/** 另一台机器（另一份登录） */
async function another(browser: Browser, username: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await login(page, username);
  return page;
}
async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}
const nameOf = async (page: Page) => (await call<{ staff: { displayName: string } }>(page, 'get', '/api/auth/me')).staff.displayName;
const tagsOf = async (page: Page) => (await call<{ tags: BoardTag[] }>(page, 'get', '/api/frontdesk/board')).tags;
const roomOf = async (page: Page, code: string) => (await call<RoomCenterBoard>(page, 'get', '/api/room-center')).rooms.find((r) => r.code === code)!;

/** 人手敲字的间隔：50 毫秒以内的一串会当成读卡器 */
async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: 90 });
  await page.keyboard.press('Enter');
}
async function checkin(page: Page, label: string) {
  const tag = (await tagsOf(page)).filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit).reverse()[0]!;
  await call(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: label }] });
  return tag.code;
}
/** 关页面之前先离开：占着的马上放开，不用等 45 秒（浏览器被直接关掉时发不出去） */
async function leave(...pages: Page[]) {
  for (const p of pages) await p.goto('about:blank');
}
async function release(page: Page, codes: readonly string[]) {
  for (const t of await tagsOf(page)) if (codes.includes(t.code) && t.visit) await page.request.post(`/api/frontdesk/visits/${t.visit.id}/cancel`, { data: { reason: 'E2E 收尾' } });
}
/** 收拾成空闲：撤掉开着的单、清洁、查房 */
async function clearRoom(page: Page, code: string) {
  let r = await roomOf(page, code);
  const id = r.spaceId!;
  if (r.guests.length || r.status === 'in_use') {
    const p = await call<{ version: number; unpaidTotal: number; roomFee: { amount: number } | null }>(page, 'get', `/api/room-center/rooms/${id}/checkout-preview`);
    const fee = p.roomFee && p.roomFee.amount > 0 ? p.roomFee.amount : null;
    await call(page, 'post', `/api/room-center/rooms/${id}/checkout`, { clientKey: randomUUID(), expectedVersion: p.version, seenUnpaid: p.unpaidTotal, inHouse: true, seenRoomFee: fee });
    r = await roomOf(page, code);
  }
  for (const [status, act] of [
    ['dirty', 'cleaned'],
    ['inspect', 'inspected'],
  ] as const) {
    r = await roomOf(page, code);
    if (r.status === status) await call(page, 'post', `/api/room-center/rooms/${id}/${act}`, { clientKey: randomUUID(), expectedVersion: r.version });
  }
}
async function prepare(page: Page) {
  let ledger = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
  const missing = [ONE, TWO, PAIR].filter((c) => !ledger.spaces.some((s) => s.code === c));
  if (missing.length) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...missing.map((c) => `L3,Q,${c},SPA,${c === PAIR ? 2 : 1},E2E 先占住 ${c},,E2E 先占住 ${c},E2E`)].join(
      '\r\n',
    );
    await call(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-desk-holds.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    ledger = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
  }
  const items = async () => (await call<{ items: { id: number; name: string; active: boolean }[] }>(page, 'get', '/api/catalog?all=1')).items;
  if (!(await items()).some((i) => i.name === ITEM.name)) await call(page, 'post', '/api/items', ITEM);
  // 这个项目只在这三间做：自动排房只在它们里挑，别的用例留下的空房不掺进来
  const itemId = (await items()).find((i) => i.name === ITEM.name)!.id;
  const roomSpaceIds = [ONE, TWO, PAIR].map((c) => ledger.spaces.find((s) => s.code === c)!.id);
  await call(page, 'put', `/api/items/${itemId}`, { ...ITEM, active: true, roomSpaceIds });
  for (const c of [ONE, TWO, PAIR]) await clearRoom(page, c);
  return itemId;
}

type AdminTech = { id: number; techNo: string; allItems?: boolean; active: boolean };
/** 两位专用技师上牌；off：做完停用 */
async function prepareTechs(page: Page): Promise<[number, number]> {
  const admin = await call<{ rules: { enabled: boolean }; technicians: AdminTech[] }>(page, 'get', '/api/admin/technicians');
  if (!admin.rules.enabled) await call(page, 'put', '/api/admin/technicians/rules', { enabled: true });
  for (const t of TECHS) {
    const old = admin.technicians.find((x) => x.techNo === t.techNo);
    const body = { name: t.name, gender: 'female', grade: 'professional', allItems: true };
    if (!old) await call(page, 'post', '/api/admin/technicians', { ...body, techNo: t.techNo });
    else if (!old.active || !old.allItems) await call(page, 'put', `/api/admin/technicians/${old.id}`, { ...body, kind: '', active: true });
  }
  const clock = await call<ClockroomBoard>(page, 'get', '/api/clockroom');
  const mine = TECHS.map((t) => clock.technicians.find((c) => c.techNo === t.techNo)!);
  for (const t of mine) if (t.state !== 'on') await call(page, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: 'sign_in' });
  return [mine[0]!.id, mine[1]!.id];
}
async function techsOff(page: Page) {
  const admin = await call<{ technicians: AdminTech[] }>(page, 'get', '/api/admin/technicians');
  for (const t of TECHS) {
    const old = admin.technicians.find((x) => x.techNo === t.techNo && x.active);
    if (!old) continue;
    await page.request.post(`/api/clockroom/technicians/${old.id}/state`, { data: { action: 'sign_out' } });
    await call(page, 'put', `/api/admin/technicians/${old.id}`, { name: t.name, gender: 'female', grade: 'professional', kind: '', active: false });
  }
}
/** 挂上的项目退掉（派出去的钟跟着撤） */
async function voidLines(page: Page, codes: readonly string[]) {
  for (const t of await tagsOf(page)) {
    if (!codes.includes(t.code) || !t.visit) continue;
    const v = await call<{ lines: { id: number; status: string }[] }>(page, 'get', `/api/frontdesk/visits/${t.visit.id}`);
    for (const l of v.lines.filter((x) => x.status === 'active')) await call(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收尾' });
  }
}

/** 两间派对房（休闲娱乐的开房登记） */
async function prepareParty(page: Page): Promise<readonly [string, string]> {
  const codes = ['Q364', 'Q365'] as const;
  const ledger = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
  const missing = codes.filter((c) => !ledger.spaces.some((s) => s.code === c));
  if (missing.length) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...missing.map((c) => `L3,Q,${c},派对房,,E2E 先占住 ${c},,E2E 先占住 ${c},E2E`)].join('\r\n');
    await call(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-desk-holds-party.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
  }
  return codes;
}

// 看板是定时取的：用例结束时常有一次还在路上，拦截随页面关掉就报「Response has been disposed」。先放开拦截
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test.describe('先占住房间、手牌（防并发 BK19）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '两处登录对着开房、发牌，只在门店电脑尺寸执行一次');
  test.setTimeout(150_000);

  test('房态：别处选中的写谁在开房；点到当场问，换一间、接手都不丢已填的；做完、退出就放开', async ({ page, browser }) => {
    await login(page, 'linlan');
    await prepare(page);
    const li = await another(browser, 'zhangjl');
    const [a, b] = [await checkin(page, 'E2E 先占住 甲'), await checkin(page, 'E2E 先占住 乙')];
    try {
      const [wang, zhang] = [await nameOf(page), await nameOf(li)];
      for (const p of [page, li]) {
        await p.goto('/crm/room-center');
        await expect(p.getByTestId(`room-${ONE}`)).toBeVisible();
      }
      const roomRow = (p: Page) => p.getByTestId('room-order-房间');

      // 甲：选中一间、刷手牌、敲项目；别处的卡片上写着谁在开
      await typeEnter(page, ONE);
      await typeEnter(page, a);
      await expect(roomRow(page)).toContainText(ONE);
      await typeEnter(page, '先占住足疗');
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
      await expect(li.getByTestId(`rc-held-${ONE}`)).toHaveText(`${wang} 正在开房`, SOON);
      await expect(page.getByTestId(`rc-held-${ONE}`)).toHaveCount(0);

      // 乙：点到同一间，当场问；换一间，客人还在、房间空出来
      await typeEnter(li, ONE);
      await expect(li.getByTestId('room-held-note')).toContainText(wang);
      await typeEnter(li, b);
      const ask = li.getByTestId('room-ask');
      await expect(ask).toContainText(`别处先选了`);
      await expect(ask).toContainText(wang);
      await ask.getByRole('button', { name: /换一间/ }).click();
      await expect(li.getByTestId('room-order')).toContainText(b);
      await expect(roomRow(li)).not.toContainText(ONE);
      await expect(roomRow(page)).toContainText(ONE);

      // 乙：再选这一间，接手；甲那边马上收到，只空出房间，客人、项目都在
      await typeEnter(li, '先占住足疗');
      await expect(li.getByTestId('room-order-项目')).toContainText(ITEM.name);
      const auto = li.getByTestId('room-ask');
      if (await auto.isVisible()) await expect(auto).toContainText('房间');
      await typeEnter(li, ONE);
      await expect(ask).toContainText('别处先选了');
      await ask.getByRole('button', { name: /我来接手/ }).click();
      await expect(roomRow(li)).toContainText(ONE);
      await expect(page.getByText(`${ONE} 被 ${zhang}`).first()).toBeVisible(SOON);
      await expect(roomRow(page)).not.toContainText(ONE);
      await expect(page.getByTestId('room-order')).toContainText(a);
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
      await expect(page.getByTestId(`rc-held-${ONE}`)).toHaveText(`${zhang} 正在开房`);

      // 甲换到另一间；乙退出这一单，这间马上放开
      await typeEnter(page, TWO);
      await expect(roomRow(page)).toContainText(TWO);
      await expect(li.getByTestId(`rc-held-${TWO}`)).toHaveText(`${wang} 正在开房`, SOON);
      for (let i = 0; i < 8 && (await li.getByTestId('room-order').isVisible()); i += 1) await li.keyboard.press('Escape');
      await expect(li.getByTestId('room-order')).toHaveCount(0);
      await expect(page.getByTestId(`rc-held-${ONE}`)).toHaveCount(0, SOON);
    } finally {
      await leave(page, li);
      await release(page, [a, b]);
      for (const c of [ONE, TWO, PAIR]) await clearRoom(page, c);
      await li.context().close();
    }
  });

  test('一问一答做到一半也占着：设维修问原因时别处看得到；被接手了那一句收起、这一步停下；开房登记被接手，刷过的手牌带到下一间', async ({ page, browser }) => {
    await login(page, 'linlan');
    await prepare(page);
    const party = await prepareParty(page);
    const li = await another(browser, 'zhangjl');
    const tag = await checkin(page, 'E2E 先占住 戊');
    try {
      const [wang, zhang] = [await nameOf(page), await nameOf(li)];
      for (const p of [page, li]) {
        await p.goto('/crm/room-center');
        await expect(p.getByTestId(`room-${TWO}`)).toBeVisible();
      }
      const ask = page.getByTestId('room-ask');
      await typeEnter(page, TWO);
      await expect(page.getByTestId('room-detail').locator('h2')).toContainText(TWO);
      await page.keyboard.press('F11');
      await expect(ask).toContainText('哪里坏了');
      await expect(li.getByTestId(`rc-held-${TWO}`)).toHaveText(`${wang} 正在停用`, SOON);
      await typeEnter(li, TWO);
      await typeEnter(li, tag);
      await li
        .getByTestId('room-ask')
        .getByRole('button', { name: /我来接手/ })
        .click();
      await expect(li.getByTestId('room-order-房间')).toContainText(TWO);
      await expect(page.getByText(`${TWO} 被 ${zhang}`).first()).toBeVisible(SOON);
      await expect(ask).not.toContainText('哪里坏了');
      expect((await roomOf(page, TWO)).status).toBe('free');
      for (let i = 0; i < 8 && (await li.getByTestId('room-order').isVisible()); i += 1) await li.keyboard.press('Escape');

      // 休闲娱乐：右栏开房登记开着就占着；别处接手，登记收起，刷过的手牌带到下一间
      const [one, two] = party;
      for (const p of [page, li]) {
        await p.goto('/crm/leisure/rooms');
        await expect(p.getByTestId(`room-${one}`)).toBeVisible();
      }
      const reg = (p: Page) => p.getByTestId('open-reg');
      const open = async (p: Page, code: string) => {
        await typeEnter(p, code);
        await expect(p.getByTestId('room-detail').locator('h2')).toContainText(code);
        await p.getByTestId('room-primary').click();
      };
      await open(page, one);
      await expect(reg(page)).toContainText(one);
      await page.getByTestId('open-reg-tag').fill(tag);
      await page.getByTestId('open-reg-tag').press('Enter');
      await expect(page.getByTestId(`open-reg-row-${tag}`)).toBeVisible();
      await expect(li.getByTestId(`rc-held-${one}`)).toHaveText(`${wang} 正在开房`, SOON);
      await open(li, one);
      await expect(li.getByTestId('room-ask')).toContainText('别处先选了');
      await li
        .getByTestId('room-ask')
        .getByRole('button', { name: /我来接手/ })
        .click();
      await expect(reg(li)).toContainText(one);
      await expect(page.getByText(`${one} 被 ${zhang}`).first()).toBeVisible(SOON);
      await expect(reg(page)).toHaveCount(0);
      await open(page, two);
      await expect(reg(page)).toContainText(two);
      await expect(page.getByTestId(`open-reg-row-${tag}`)).toBeVisible();
    } finally {
      await leave(page, li);
      await release(page, [tag]);
      await li.context().close();
    }
  });

  test('发卡台：两台同时敲人数不会分到同一张；手点了另一台自动分的，那台换一张、称呼跟过去；都手点同一张当场问', async ({ page, browser }) => {
    await login(page, 'xiaozhou');
    const li = await another(browser, 'linlan');
    const sent: string[] = [];
    try {
      const li9 = await nameOf(li);
      const codes = (p: Page) => p.locator('[data-testid^="order-tag-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.slice('order-tag-'.length)));
      for (const p of [page, li]) {
        await p.goto('/crm/frontdesk');
        await expect(p.locator('[data-testid^="area-male-"]').first()).toBeVisible();
      }
      // 两台一起敲：男宾 2 位、男宾 3 位
      await Promise.all([page.keyboard.press('2'), li.keyboard.press('3')]);
      await expect.poll(async () => (await codes(page)).length).toBe(2);
      await expect.poll(async () => (await codes(li)).length).toBe(3);
      await expect.poll(async () => (await codes(page)).filter((c) => sent.includes(c)).length).toBe(0);
      await expect(async () => {
        const [x, y] = [await codes(page), await codes(li)];
        expect(x.filter((c) => y.includes(c))).toEqual([]);
      }).toPass(SOON);

      // 前台给第一张填了称呼；另一台手里拿的正是这一张：敲牌号要走，前台自动换一张，称呼跟过去
      const [first] = await codes(page);
      await page.keyboard.press('F2');
      const name = page.getByRole('textbox', { name: '称呼', exact: true });
      if (await page.getByTestId('ask-panel').getByText('哪一张').isVisible()) await typeEnter(page, first!);
      await name.fill('王先生');
      await name.press('Enter');
      await expect(page.getByTestId(`order-tag-${first}`)).toContainText('王先生');
      await li.keyboard.press('Escape');
      await expect.poll(async () => (await codes(li)).length).toBe(0);
      await li.keyboard.type(first!, { delay: 90 });
      await li.keyboard.press('Enter');
      await expect(li.getByTestId(`order-tag-${first}`)).toBeVisible();
      await expect(page.getByText(`手牌 ${first} 别处先拿去发了`).first()).toBeVisible(SOON);
      const mine = await codes(page);
      expect(mine).toHaveLength(2);
      expect(mine).not.toContain(first);
      await expect(page.getByTestId('issue-order')).toContainText('王先生');

      // 前台也要这一张：当场问；先换一张，再要一次、接手
      const ask = page.getByTestId('ask-panel');
      await page.keyboard.press('F7');
      const chip = page.getByTestId(`tag-${first}`);
      await expect(chip).toContainText('在发');
      await chip.click();
      await expect(ask).toContainText(`手牌 ${first} 别处也在发`);
      await expect(ask).toContainText(li9);
      await page.keyboard.press('Enter');
      await expect(ask).toHaveCount(0);
      expect(await codes(page)).not.toContain(first);
      await chip.click();
      await ask.getByRole('button', { name: /我来接手/ }).click();
      await expect(li.getByText(`手牌 ${first} 别处先拿去发了`).first()).toBeVisible(SOON);
      expect(await codes(li)).not.toContain(first);

      // 两台都发出去：谁都没有失败
      const [x, y] = [await codes(page), await codes(li)];
      sent.push(...x, ...y);
      expect(new Set(sent).size).toBe(sent.length);
      expect(x).toContain(first);
      await Promise.all([page.keyboard.press('Enter'), li.keyboard.press('Enter')]);
      await expect(page.getByText(`已发 ${x.length} 张`).first()).toBeVisible();
      await expect(li.getByText(`已发 ${y.length} 张`).first()).toBeVisible();
    } finally {
      await leave(page, li);
      await release(li, sent);
      await li.context().close();
    }
  });

  test('项目安排：选房里写着谁在用、自动排房排开；手选别处的先问；被接手只空出房间', async ({ page, browser }) => {
    await login(page, 'linlan');
    const itemId = await prepare(page);
    const li = await another(browser, 'zhangjl');
    const tag = await checkin(page, 'E2E 先占住 丙');
    try {
      const [wang, zhang] = [await nameOf(page), await nameOf(li)];
      await li.goto('/crm/room-arrange');
      await expect(li.getByTestId('arrange-columns')).toBeVisible();
      const pick = async (p: Page, n: number, code: string) => {
        await p.getByTestId(`arrange-room-${n}`).click();
        await p.getByTestId('arrange-room-search').fill(code);
        await p.getByTestId(`arrange-room-option-${code}`).click();
      };
      await pick(li, 1, ONE);
      await expect(li.getByTestId('arrange-room-1')).toContainText(ONE);

      await page.goto('/crm/room-arrange');
      await expect(page.getByTestId('arrange-columns')).toBeVisible();
      await page.getByTestId('arrange-tag-1').fill(tag);
      await page.getByTestId('arrange-tag-1').press('Enter');
      await expect(page.getByTestId('arrange-guest-1')).toContainText('E2E 先占住 丙');
      await page.getByTestId('arrange-item-1').click();
      await page.getByTestId(`arrange-item-option-${itemId}`).click();
      await page.getByTestId('arrange-room-1').click();
      await expect(page.getByTestId(`arrange-room-held-${ONE}`)).toHaveText(`${zhang} 正在开房`, SOON);
      await page.keyboard.press('Escape');
      // 自动排房：两间单人的，别处占着的那间不排
      await page.getByTestId('arrange-auto').click();
      await expect(page.getByTestId('arrange-room-1')).toContainText(TWO);

      // 双人间别处占了一位也不自动排（不然两拨客人排到一间，几位一起排时还会超）；没排上写哪间谁在用
      await page.getByTestId('arrange-room-clear-1').click();
      await pick(li, 2, TWO);
      await li.getByTestId('arrange-add').click();
      await pick(li, 3, PAIR);
      await page.getByTestId('arrange-room-1').click();
      for (const code of [TWO, PAIR]) await expect(page.getByTestId(`arrange-room-held-${code}`)).toContainText(zhang, SOON);
      await page.keyboard.press('Escape');
      await page.getByTestId('arrange-auto').click();
      const note = page.getByTestId('arrange-auto-note');
      await expect(note).toContainText('1 位都没排上');
      await expect(note).toContainText('别处正在用、没有排的');
      for (const code of [ONE, TWO, PAIR]) await expect(note).toContainText(code);
      await expect(page.getByTestId('arrange-auto-confirm')).toHaveCount(0);

      // 手选别处占着的：先问；接手以后那边只空出房间
      await pick(page, 1, ONE);
      await expect(page.getByTestId('arrange-held')).toContainText(zhang);
      await page.getByTestId('arrange-held-take').click();
      await expect(page.getByTestId('arrange-held')).toHaveCount(0);
      await expect(page.getByTestId('arrange-room-1')).toContainText(ONE);
      await expect(li.getByTestId('arrange-auto-note')).toContainText(`被 ${wang}`, SOON);
      await expect(li.getByTestId('arrange-room-1')).not.toContainText(ONE);
      // 那边再选回来：问，换一间就打开选房
      await pick(li, 1, ONE);
      await expect(li.getByTestId('arrange-held')).toContainText(wang);
      await li.getByTestId('arrange-held-swap').click();
      await expect(li.getByTestId('arrange-room-search')).toBeVisible();
      await expect(page.getByTestId('arrange-room-1')).toContainText(ONE);
    } finally {
      await leave(page, li);
      await release(page, [tag]);
      await li.context().close();
    }
  });

  test('项目安排：核对框开着时才问到别处正在安排这位客人，选「先不安排」，核对框也收起来，不会接着给他出单', async ({ page }) => {
    // 选上客人 1.5 秒以内问到的才问：机器忙时赶不及打开核对框，页面上算「过了多久」的钟放慢十倍
    await page.addInitScript(() => {
      const real = performance.now.bind(performance);
      performance.now = () => real() / 10;
    });
    await login(page, 'linlan');
    const itemId = await prepare(page);
    const tag = await checkin(page, 'E2E 先占住 己');
    const visitId = (await tagsOf(page)).find((t) => t.code === tag)!.visit!.id;
    try {
      let gate: Promise<void> | null = null;
      let open = () => {};
      await page.route(PRESENCE, async (route) => {
        if (!gate) return route.continue();
        await gate;
        const res = await route.fetch();
        const r = (await res.json()) as DeskPresenceReply;
        r.others = [{ id: 990001, by: 'E2E 小王', device: '', sameStaff: false, action: 'plan', visitIds: [visitId], sessionIds: [] }];
        await route.fulfill({ response: res, json: r });
      });
      const sent: unknown[] = [];
      await page.route('**/api/room-center/arrange-batch', (route) => {
        sent.push(route.request().postDataJSON());
        return route.abort();
      });
      await page.goto('/crm/room-arrange');
      await expect(page.getByTestId('arrange-columns')).toBeVisible();
      await page.getByTestId('arrange-item-1').click();
      await page.getByTestId(`arrange-item-option-${itemId}`).click();
      await page.getByTestId('arrange-room-1').click();
      await page.getByTestId('arrange-room-search').fill(ONE);
      await page.getByTestId(`arrange-room-option-${ONE}`).click();
      await expect(page.getByTestId('arrange-room-1')).toContainText(ONE);

      // 手牌最后刷，马上按 Ctrl+Enter 打开核对框；别处正在安排的消息这才到
      gate = new Promise<void>((resolve) => (open = resolve));
      await page.getByTestId('arrange-tag-1').fill(tag);
      await page.getByTestId('arrange-tag-1').press('Enter');
      await expect(page.getByTestId('arrange-guest-1')).toContainText('E2E 先占住 己');
      await page.keyboard.press('Control+Enter');
      await expect(page.getByTestId('arrange-review-1')).toContainText(tag);
      open();
      await expect(page.getByTestId('guest-plan')).toContainText('E2E 小王 正在安排项目');
      await page.getByTestId('guest-plan-swap').click();
      await expect(page.getByTestId('guest-plan')).toHaveCount(0);
      await expect(page.getByTestId('arrange-tag-1')).toHaveValue('');
      expect(await page.getByTestId('arrange-review').allInnerTexts(), '先不安排的那一位不能还在核对框里').toEqual([]);
      await expect(page.getByTestId('arrange-confirm')).toHaveCount(0);
      // 项目、房间还在，少的是手牌：再出单先说要补
      await expect(page.getByTestId('arrange-room-1')).toContainText(ONE);
      await page.getByTestId('arrange-submit').click();
      await expect(page.getByTestId('arrange-problems')).toBeVisible();
      expect(sent).toEqual([]);
    } finally {
      await leave(page);
      await release(page, [tag]);
    }
  });

  test('技师：点名选了谁别处看得到；点到当场问，换一位、接手都不丢已填的；点了正忙的先说前面还有几位，等不等都行', async ({ page, browser }) => {
    await login(page, 'linlan');
    await prepare(page);
    const [first] = await prepareTechs(page);
    const li = await another(browser, 'zhangjl');
    const [a, b] = [await checkin(page, 'E2E 先占住 丁'), await checkin(page, 'E2E 先占住 戊')];
    const [T1, T2] = [TECHS[0].techNo, TECHS[1].techNo];
    try {
      const [wang, zhang] = [await nameOf(page), await nameOf(li)];
      const techRow = (p: Page) => p.getByTestId('room-order-技师');
      const order = async (p: Page, code: string, tag: string) => {
        await expect(p.getByTestId(`room-${code}`)).toBeVisible();
        await typeEnter(p, code);
        await typeEnter(p, tag);
        await expect(p.getByTestId('room-order-房间')).toContainText(code);
        await typeEnter(p, '先占住足疗');
        await expect(p.getByTestId('room-order-项目')).toContainText(ITEM.name);
      };

      // 甲点名一位；钟房的卡片上写着谁在安排
      await page.goto('/crm/room-center');
      await order(page, ONE, a);
      await typeEnter(page, `#${T1}`);
      await expect(techRow(page)).toContainText(`${T1} 号`);
      await expect(techRow(page)).toContainText('点钟');
      await li.goto('/crm/clockroom');
      await expect(li.getByTestId(`board-held-${first}`)).toHaveText(`${wang} 正在安排`, SOON);

      // 乙也点这一位：当场问；换一位，客人、项目、房间都在，接着选
      await li.goto('/crm/room-center');
      await order(li, TWO, b);
      const ask = li.getByTestId('room-ask');
      await typeEnter(li, `#${T1}`);
      await expect(ask).toContainText(`${T1} 号 ${TECHS[0].name} 别处先选了`);
      await expect(ask).toContainText(`${wang} 正在安排这位技师`);
      await ask.getByRole('button', { name: /换一位/ }).click();
      await expect(ask).toContainText('选技师');
      await typeEnter(li, `#${T2}`);
      await expect(techRow(li)).toContainText(`${T2} 号`);
      await expect(li.getByTestId('room-order-房间')).toContainText(TWO);

      // 乙改主意要接手：甲那边马上收到，只空出技师，客人、项目、房间都在
      await typeEnter(li, `#${T1}`);
      await expect(ask).toContainText('别处先选了');
      await ask.getByRole('button', { name: /我来接手/ }).click();
      await expect(techRow(li)).toContainText(`${T1} 号`);
      await expect(page.getByText(`${T1} 号 ${TECHS[0].name} 被 ${zhang} 接手了`).first()).toBeVisible(SOON);
      await expect(techRow(page)).not.toContainText('点钟');
      await expect(page.getByTestId('room-order-房间')).toContainText(ONE);
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);

      // 乙派出去；甲再点这一位：先说前面还有几位，不愿意等就换一位，愿意等就排上
      await expect(li.getByTestId('room-go')).toContainText(`派钟 · 通知 ${T1} 号到 ${TWO}`);
      await li.keyboard.press('Enter');
      await expect(li.getByTestId('room-recent')).toContainText('已派钟');
      await expect(page.getByTestId('room-order')).toBeVisible();
      const mine = page.getByTestId('room-ask');
      await expect.poll(async () => (await call<ClockroomBoard>(page, 'get', '/api/clockroom')).technicians.find((t) => t.id === first)?.busy?.status ?? null).toBe('waiting');
      await expect(async () => {
        await typeEnter(page, `#${T1}`);
        await expect(mine).toContainText(`${T1} 号 ${TECHS[0].name} 现在不空`, { timeout: 3_000 });
      }).toPass({ timeout: 20_000 });
      await expect(mine).toContainText('前面还有 1 位');
      await mine.getByRole('button', { name: /换一位/ }).click();
      await expect(mine).toContainText('选技师');
      await typeEnter(page, `#${T1}`);
      await expect(mine).toContainText('现在不空');
      await mine.getByRole('button', { name: /客人愿意等/ }).click();
      await expect(techRow(page)).toContainText(`${T1} 号`);
      await expect(techRow(page)).toContainText('要等钟');

      // 项目安排页同一套：选项上写谁在安排；点到先问；换一位光标回到技师框
      await li.goto('/crm/room-arrange');
      const box = li.getByTestId('arrange-tech-1');
      await box.fill(T1);
      await expect(li.getByTestId(`arrange-tech-opt-1-${T1}`)).toContainText(`${wang} 正在安排`, SOON);
      await box.press('Enter');
      const dialog = li.getByTestId('arrange-tech-held');
      await expect(dialog).toContainText('前面还有 1 位');
      await li.getByTestId('arrange-tech-held-swap').click();
      await expect(dialog).toHaveCount(0);
      await expect(box).toBeFocused();
      await box.fill(T1);
      await box.press('Enter');
      await li.getByTestId('arrange-tech-held-take').click();
      await expect(dialog).toContainText(`${wang} 正在安排这位技师`);
      await li.getByTestId('arrange-tech-held-take').click();
      await expect(li.getByTestId('arrange-tech-picked-1')).toContainText(`${T1} 号`);
      await expect(li.getByTestId('arrange-tech-state-1')).toContainText('前面还有 1 位');
      await expect(page.getByText(`${T1} 号 ${TECHS[0].name} 被 ${zhang} 接手了`).first()).toBeVisible(SOON);
      await expect(techRow(page)).not.toContainText('点钟');
    } finally {
      await leave(page, li);
      await voidLines(page, [a, b]);
      for (const c of [ONE, TWO, PAIR]) await clearRoom(page, c);
      await release(page, [a, b]);
      await techsOff(page);
      await li.context().close();
    }
  });

  test('窗口切到后台：正占着房间的照旧报到，别处还看得到；没在做什么的不报', async ({ page }) => {
    await login(page, 'linlan');
    await prepare(page);
    let sent = 0;
    let held = 0;
    page.on('request', (r) => {
      if (!r.url().endsWith('/api/frontdesk/presence')) return;
      sent += 1;
      if (r.postData()?.includes('"act":"close"')) held += 1;
    });
    await page.clock.install();
    const hide = (hidden: boolean) =>
      page.evaluate((v) => {
        Object.defineProperty(document, 'hidden', { value: v, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    await page.goto('/crm/room-center');
    await expect(page.getByTestId(`room-${ONE}`)).toBeVisible();
    await expect.poll(() => sent).toBeGreaterThan(0);
    await hide(true);
    const idle = sent;
    await page.clock.runFor(30_000);
    expect(sent).toBe(idle);
    await hide(false);
    await typeEnter(page, ONE);
    await expect(page.getByTestId('room-detail').locator('h2')).toContainText(ONE);
    await page.keyboard.press('F11');
    await expect(page.getByTestId('room-ask')).toContainText('哪里坏了');
    await expect.poll(() => held).toBeGreaterThan(0);
    await hide(true);
    const busy = held;
    await expect.poll(() => held, SOON).toBeGreaterThan(busy + 1);
    await hide(false);
    await page.keyboard.press('Escape');
    await leave(page);
  });

  test('报到接口整个坏掉：照样选房、发牌，不弹报错', async ({ page }) => {
    await login(page, 'linlan');
    await prepare(page);
    const tag = await checkin(page, 'E2E 先占住 丁');
    let sent: string[] = [];
    try {
      await page.route(PRESENCE, (r) => r.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: '坏了' } } }));
      await page.goto('/crm/room-center');
      await expect(page.getByTestId(`room-${ONE}`)).toBeVisible();
      await typeEnter(page, ONE);
      await typeEnter(page, tag);
      await expect(page.getByTestId('room-order-房间')).toContainText(ONE);
      await expect(page.getByTestId('room-ask')).not.toContainText('别处');
      await page.goto('/crm/frontdesk');
      await expect(page.locator('[data-testid^="area-male-"]').first()).toBeVisible();
      await page.keyboard.press('1');
      const code = page.locator('[data-testid^="order-tag-"]');
      await expect(code).toHaveCount(1);
      sent = [(await code.getAttribute('data-testid'))!.slice('order-tag-'.length)];
      await page.keyboard.press('Enter');
      await expect(page.getByText(`已发 1 张：${sent[0]}`)).toBeVisible();
      await expect(page.getByText('坏了')).toHaveCount(0);
    } finally {
      await release(page, [tag, ...sent]);
    }
  });
});

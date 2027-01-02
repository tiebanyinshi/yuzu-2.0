// 清房员、查房员（店主 2026-12-14，docs/CRM_ROOM_FLOW.md 第 49、50 节）浏览器验收，可重复跑；改数据，只在门店电脑跑：
//   状态小块点「待清」，下面一行写待清几间、还没派清房员几间，点「清房员」打开窗口，列本店康美部的员工与今天清了几间，勾上保存就是今天的清房员；
//   待清的房间输 qs 只在清房员里选、选项写着今天清完几间；派了以后卡片写「某某 清房中」。
//   清洁完成以后转待查（后台规则默认开）：「待查」小块下面一行写待查几间，回车「查房完成」转空闲。
//   不靠别的用例留下的数据：康美部的账号（E2E 清房员）没有就建，专用的技师房 Q389 没有就导入；跑完收拾回空闲、把这位从今天的名单里撤掉。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { InspectorBoard } from '../src/shared/room-center-1211';
import type { SpaceLedger } from '../src/shared/spaces';
import { expectFits } from './fits';
import { loginToMain as login } from './portal';

const DESK_URL = '/crm/room-center';
/** 这条用例专用的技师房（三层；别的用例用 Q371–Q373、Q381–Q384、Q387、Q396） */
const ROOM = 'Q389';
const KM = 'e2e-inspector';
const KM_NAME = 'E2E 清房员';
const HAND_DELAY = 90;
/** 同一间刚做完一步，不到一秒的回车不往下推（roomDeskSel.ts 的 justDone） */
const PRESS_AGAIN_MS = 1100;

async function command(page: Page, text: string) {
  await page.getByTestId('room-input').focus();
  await page.keyboard.type(text, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
}

async function json<T>(page: Page, method: 'get' | 'post', url: string, data?: unknown): Promise<T> {
  const res = method === 'get' ? await page.request.get(url) : await page.request.post(url, { data });
  expect(res.ok(), `${method} ${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 专用的技师房：空间台账里没有就导入，返回空间编号 */
async function ensureRoom(page: Page): Promise<number> {
  let spaces = (await json<SpaceLedger>(page, 'get', '/api/admin/spaces')).spaces;
  if (!spaces.some((s) => s.code === ROOM)) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${ROOM},SPA,2,E2E 清房员,,E2E 清房员,E2E`].join('\r\n');
    await json(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-room-inspectors.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    spaces = (await json<SpaceLedger>(page, 'get', '/api/admin/spaces')).spaces;
  }
  return spaces.find((s) => s.code === ROOM)!.id;
}

/** 康美部的账号：没有就建（不用登录，只当清房员） */
async function ensureKangmei(page: Page): Promise<number> {
  const find = async () => (await json<{ id: number; username: string }[]>(page, 'get', `/api/staff?q=${KM}`)).find((s) => s.username === KM);
  if (!(await find())) await json(page, 'post', '/api/staff', { username: KM, displayName: KM_NAME, position: 'kangmei.staff' });
  return (await find())!.id;
}

const card = async (page: Page, spaceId: number) => (await json<RoomCenterBoard>(page, 'get', '/api/room-center')).rooms.find((r) => r.spaceId === spaceId && r.kind !== 'hotel')!;
const roomAct = async (page: Page, spaceId: number, action: string) =>
  json(page, 'post', `/api/room-center/rooms/${spaceId}/${action}`, { clientKey: randomUUID(), expectedVersion: (await card(page, spaceId)).version });

/** 这间弄成待清、没人在清（上一次跑剩下的先收拾回空闲：待清的清洁完成、待查的查房完成） */
async function settle(page: Page, spaceId: number) {
  for (let i = 0; i < 3; i += 1) {
    const st = (await card(page, spaceId)).status;
    if (st === 'dirty') await roomAct(page, spaceId, 'cleaned');
    else if (st === 'inspect') await roomAct(page, spaceId, 'inspected');
    else break;
  }
}
async function freshDirty(page: Page, spaceId: number) {
  await settle(page, spaceId);
  expect((await card(page, spaceId)).status, `${ROOM} 要是空闲的才能转待清`).toBe('free');
  await roomAct(page, spaceId, 'dirty');
}

/** 今天的清房员里去掉 / 加上这一位 */
async function setMine(page: Page, staffId: number, on: boolean) {
  const b = await json<InspectorBoard>(page, 'get', '/api/room-center/inspectors?duty=clean');
  const seen = b.staff.filter((s) => s.inspector).map((s) => s.id);
  const staffIds = seen.filter((id) => id !== staffId).concat(on ? [staffId] : []);
  await json(page, 'post', '/api/room-center/inspectors', { clientKey: randomUUID(), duty: 'clean', staffIds, seen });
}

test.describe('前端线 · 房态 · 清房员与查房员（店主 2026-12-14）', () => {
  test('「待清」下面一行写几间、还没派几间，点「清房员」设今天的清房员；qs 只在清房员里选；派了卡片写「清房中」；清洁完成转待查、回车查房完成', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '要建账号、导入专用房间、改房态，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureRoom(page);
    const staffId = await ensureKangmei(page);
    await setMine(page, staffId, false);
    await freshDirty(page, spaceId);
    try {
      await page.goto(DESK_URL);
      await expect(page.getByTestId('room-desk')).toBeVisible();

      // 本机存储谁都能改（R15）：别人的、格式不对的「结果待确认」记录不认，不变「再试一次」
      await page.evaluate(([k, id]) => localStorage.setItem(k, JSON.stringify({ clientKey: crypto.randomUUID(), staffId: 999999, storeId: 1, date: '2026-12-14', staffIds: [id], seen: [] })), [
        'yuzu.roomCleaners.pending.v1',
        staffId,
      ] as const);

      // 不选「待清」「待查」时不常驻一行；页头「清房员」上写待派几间
      await expect(page.getByTestId('room-assign-clean')).toHaveCount(0);
      await expect(page.getByTestId('room-roster-head-clean')).toContainText('待派');
      // 店主 2026-12-14：「待清」后面是「待查」；点「待清」，下面一行写待清几间、还没派清房员几间
      const chips = page.getByTestId('room-chips');
      await expect(chips.getByTestId('chip-dirty')).toBeVisible();
      await expect(chips.getByTestId('chip-inspect')).toContainText('待查');
      const order = await chips.locator('[data-testid^="chip-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
      expect(order.indexOf('chip-inspect')).toBe(order.indexOf('chip-dirty') + 1);
      await chips.getByTestId('chip-dirty').click();
      const bar = page.getByTestId('room-assign-clean');
      await expect(bar).toContainText('待清');
      await expect(bar).toContainText('还没派清房员');
      await expect(page.getByTestId('room-assign-auto-clean')).toBeVisible();

      // 「清房员」：最上面是还没派的待清房（有这间）与一键分配，下面列本店康美部的员工，勾上保存
      await page.getByTestId('room-assign-roster-clean').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('inspectors-dialog')).toBeVisible();
      await expect(dialog.getByTestId('inspectors-dialog')).toHaveAttribute('data-duty', 'clean');
      await expect(dialog.getByTestId('insp-waiting')).toContainText(ROOM);
      const row = dialog.getByTestId(`insp-row-${staffId}`);
      await expect(row).toContainText(KM_NAME);
      await expect(row).toContainText('今天清完');
      await expect(dialog.getByTestId(`insp-check-${staffId}`)).not.toBeChecked();
      await expect(dialog.getByTestId(`insp-check-${staffId}`)).toBeEnabled();
      await dialog.getByTestId(`insp-check-${staffId}`).check();
      await expect(dialog.getByTestId('insp-save')).toContainText('保存');
      // 勾了还没保存：一键分配先不让点（按库里存着的名单分）
      await expect(dialog.getByTestId('room-clean-auto')).toBeDisabled();
      await expect(dialog.getByTestId('insp-waiting')).toContainText('先保存清房员');
      await expectFits(page);
      // 回应丢了（服务端已经设好、页面没收到）：窗口不关，勾选锁住、按钮变「再试一次」；刷新页面回来照样在（R14，存在本机）
      let lost = 0;
      await page.route('**/api/room-center/inspectors', async (route) => {
        if (route.request().method() !== 'POST' || lost) return route.fallback();
        lost += 1;
        await route.fetch();
        await route.abort('connectionreset');
      });
      await dialog.getByTestId('insp-save').click();
      await expect(dialog.getByTestId('insp-save')).toContainText('再试一次');
      await expect(dialog.getByTestId(`insp-check-${staffId}`)).toBeDisabled();
      await page.reload();
      await expect(page.getByTestId('room-desk')).toBeVisible();
      await page.getByTestId('room-roster-head-clean').click();
      await expect(dialog.getByTestId('insp-save')).toContainText('再试一次');
      await expect(dialog.getByTestId(`insp-check-${staffId}`)).toBeChecked();
      await expect(dialog.getByTestId(`insp-check-${staffId}`)).toBeDisabled();
      // 再试一次：同一个编号原样重提，服务端只返回、不再设
      const replay = page.waitForResponse((r) => r.url().endsWith('/api/room-center/inspectors') && r.request().method() === 'POST');
      await dialog.getByTestId('insp-save').click();
      expect(await (await replay).json()).toMatchObject({ replayed: true, duty: 'clean' });
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      expect(lost).toBe(1);

      // 再打开「清房员」：这位是今天的清房员，这间还在待派里，一键分配能点了（这里不点，不动演示库里别的待清房）
      await page.getByTestId('room-roster-head-clean').click();
      await expect(dialog.getByTestId(`insp-row-${staffId}`)).toContainText('今天的清房员');
      await expect(dialog.getByTestId('insp-waiting')).toContainText(ROOM);
      await expect(dialog.getByTestId('room-clean-auto')).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      // 选中这间输 qs：只在清房员里选，选项写今天清了几间
      await page.getByTestId(`room-${ROOM}`).click();
      await expect(page.getByTestId('room-detail').locator('h2')).toContainText(ROOM);
      await command(page, 'qs');
      const ask = page.getByTestId('ask-panel');
      await expect(ask).toContainText('指派清房员');
      const pick = ask.getByRole('button').filter({ hasText: KM_NAME });
      await expect(pick).toContainText('今天清完');
      await pick.click();
      await expect(page.getByTestId(`room-${ROOM}`)).toContainText(`${KM_NAME} 清房中`);
      expect((await card(page, spaceId)).cleanTask).toMatchObject({ assigneeId: staffId, kind: 'clean', mode: 'manual' });

      // 清洁完成（回车）：后台开着「先待查」的转待查，卡片与详情写待查；再回车查房完成转空闲
      const step = (await json<RoomCenterBoard>(page, 'get', '/api/room-center')).inspectStep !== false;
      await page.getByTestId(`room-${ROOM}`).click();
      await page.getByTestId('room-input').focus();
      // 刚派完清房员，一秒内的回车当连按、不算清洁完成（NC9）：用例按得比人快，停一下再按
      await page.waitForTimeout(PRESS_AGAIN_MS);
      await page.keyboard.press('Enter');
      if (step) {
        await expect.poll(async () => (await card(page, spaceId)).status).toBe('inspect');
        await expect(page.getByTestId('room-detail-status')).toHaveText('待查');
        await expect(page.getByTestId('room-detail-inspect')).toContainText('查房完成');
        await page.getByTestId('room-chips').getByTestId('chip-inspect').click();
        await expect(page.getByTestId('room-assign-inspect')).toContainText('还没派查房员');
        await page.getByTestId(`room-${ROOM}`).click();
        await page.getByTestId('room-input').focus();
        await page.waitForTimeout(PRESS_AGAIN_MS);
        await page.keyboard.press('Enter');
      }
      await expect.poll(async () => (await card(page, spaceId)).status).toBe('free');
    } finally {
      // 收尾：收拾回空闲，从今天的清房员里撤掉
      await settle(page, spaceId);
      await setMine(page, staffId, false);
    }
  });
});

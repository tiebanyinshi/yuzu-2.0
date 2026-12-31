// 防并发第一期 BK8（店主 2026-12-22，docs/PENDING_DECISIONS.md「防并发」）：钟房选房间时的提醒与放行（房态「没有房间的钟」）。
//   ① 双人间里已经有客人：问一句要不要排在一起，选「换一间」不排、选「排在一起」照常排；
//   ② 单人间已经满了：前台要写原因、请值班经理以上当场授权，授权以后排进去；中途关掉授权框就没排。
//   ③ 价格表把一组改成「派」技师（#854，JG57）：钟房能选的房里有这组、能派进去，房里还有钟时改不回「不派」。
// 另核对（Issue #975）：房态比钟房晚到时，这一行等房态到了再画，按钮画出来以后不再被上面的提醒往下推。
// 会派钟，只在门店电脑跑。依赖演示数据（店主 linlan、前台 xiaozhou，密码 yuzu2026；仅独立演示库）；房间、技师、项目用自己的，结束时收掉，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, request, test, type APIRequestContext } from '@playwright/test';
import type { RoomCenterBoard, RoomTagAlert } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { expectFits } from './fits';
import { loginToMain as login } from './portal';
import { dropPriceRow, makePriceRow, priceTag } from './price-room';
import { allowCategoryInRoomMatrix } from './room-matrix-helper';

pinBusinessDayAwayFromNow();

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
/** 只有这份用例用的房号、工号（Q381–Q389 是 frontline-rooms 的，Q371–Q373 是 room-center-v8237 的） */
const SOLO = 'Q376';
const TWIN = 'Q377';
const ITEM = { name: 'E2E选房间足疗', category: 'E2E 选房间', price: 9900, durationMinutes: 60, technicianRequired: true };
/** 像人一样敲：太快会被当成刷卡（deskCard.ts） */
const HAND_DELAY = 90;
const TECHS = ['R871', 'R872', 'R873'];

type Session = { id: number; visitId: number; status: string; space: { code: string } | null; spaceVersion: number };
type Clock = { sessions: Session[]; technicians: { id: number; techNo: string; state: string }[] };

const get = async <T>(ctx: APIRequestContext, url: string) => {
  const r = await ctx.get(url);
  expect(r.ok(), `${url} → ${r.status()}`).toBe(true);
  return (await r.json()) as T;
};
const send = async <T>(ctx: APIRequestContext, method: 'post' | 'put', url: string, data: unknown = {}) => {
  const r = await ctx[method](url, { data });
  expect(r.ok(), `${url} → ${r.status()} ${await r.text()}`).toBe(true);
  return (await r.json()) as T;
};

const clockOf = (ctx: APIRequestContext) => get<Clock>(ctx, '/api/clockroom');
const sessionOf = async (ctx: APIRequestContext, visitId: number) => (await clockOf(ctx)).sessions.find((s) => s.visitId === visitId)!;

async function prepare(ctx: APIRequestContext) {
  const ledger = () => get<SpaceLedger>(ctx, '/api/admin/spaces');
  if (!(await ledger()).spaces.some((s) => s.code === TWIN)) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${SOLO},SPA,1,E2E 选房间单人,,E2E,E2E`, `L3,Q,${TWIN},SPA,2,E2E 选房间双人,,E2E,E2E`].join('\r\n');
    await send(ctx, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-clock-rooms.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
  }
  const spaces = (await ledger()).spaces;
  const items = async () => (await get<{ items: { id: number; name: string; active: boolean }[] }>(ctx, '/api/catalog?all=1')).items;
  const old = (await items()).find((i) => i.name === ITEM.name);
  if (!old) await send(ctx, 'post', '/api/items', ITEM);
  else if (!old.active) await send(ctx, 'put', `/api/items/${old.id}`, { ...ITEM, active: true });
  await allowCategoryInRoomMatrix(ctx, ITEM.category, ['SPA']);
  const admin = await get<{ rules: { enabled: boolean }; technicians: { id: number; techNo: string; name: string; gender: string; grade: string; allItems?: boolean; active: boolean }[] }>(
    ctx,
    '/api/admin/technicians',
  );
  if (!admin.rules.enabled) await send(ctx, 'put', '/api/admin/technicians/rules', { enabled: true });
  for (const techNo of TECHS) {
    const tOld = admin.technicians.find((t) => t.techNo === techNo);
    if (!tOld) await send(ctx, 'post', '/api/admin/technicians', { techNo, name: `E2E ${techNo}`, gender: 'female', grade: 'professional', allItems: true });
    else if (!tOld.active || !tOld.allItems) await send(ctx, 'put', `/api/admin/technicians/${tOld.id}`, { name: tOld.name, gender: tOld.gender, grade: tOld.grade, allItems: true, active: true });
  }
  const clock = await clockOf(ctx);
  for (const techNo of TECHS) {
    const t = clock.technicians.find((x) => x.techNo === techNo)!;
    if (t.state !== 'on') await send(ctx, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: 'sign_in' });
  }
  const idOf = (code: string) => spaces.find((s) => s.code === code)!.id;
  return {
    itemId: (await items()).find((i) => i.name === ITEM.name)!.id,
    techIds: TECHS.map((no) => clock.technicians.find((t) => t.techNo === no)!.id),
    solo: idOf(SOLO),
    twin: idOf(TWIN),
  };
}

test('选房间：里面有人先问一句，满了要写原因、请经理授权', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== '门店电脑', '会派钟，只在门店电脑尺寸跑一次');
  const boss = await request.newContext({ baseURL: BASE });
  await send(boss, 'post', '/api/auth/login', { username: 'linlan', password: PASSWORD });
  const { itemId, techIds, solo, twin } = await prepare(boss);
  const visits: number[] = [];
  /** 一位新客人、一个还没上钟的钟；给了房间的直接派在那间 */
  const guest = async (tech: number, spaceId?: number) => {
    const board = await get<{ tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; visit: unknown }[] }>(boss, '/api/frontdesk/board');
    const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
    const r = await send<{ visits: { id: number }[] }>(boss, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: 'E2E 选房间' }] });
    const visitId = r.visits[0]!.id;
    visits.push(visitId);
    await send(boss, 'post', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId,
      itemId,
      quantity: 1,
      technicianId: tech,
      callType: 'designated',
      startNow: false,
      expectedTotal: ITEM.price,
      ...(spaceId ? { spaceId } : {}),
    });
    return { visitId, tag: tag.code };
  };
  try {
    const inSolo = await guest(techIds[0]!, solo);
    const inTwin = await guest(techIds[1]!, twin);
    const me = await guest(techIds[2]!);
    const s = await sessionOf(boss, me.visitId);

    await login(page, 'xiaozhou');
    // ⓪ 房态比钟房晚到（Issue #975）：房态到了才知道上面有没有提醒，这一行也等到那时一起画。
    //    早画的话提醒一出来「选房间」就往下移，按下、松开之间点空（列车里红过一次）。提醒是用例放进回复里的，不写库
    let boardIn = () => {};
    const held = new Promise<void>((done) => (boardIn = done));
    await page.route(/\/api\/room-center(\?|$)/, async (route) => {
      await held;
      const res = await route.fetch();
      const alert: RoomTagAlert = {
        id: 9_750_001,
        spaceId: solo,
        room: SOLO,
        sessionNo: 'E2E',
        techNo: TECHS[0]!,
        techName: 'E2E',
        expectedTag: 'A001',
        enteredTag: 'A002',
        staffName: 'E2E',
        at: new Date().toISOString(),
      };
      await route.fulfill({ response: res, json: { ...((await res.json()) as RoomCenterBoard), tagAlerts: [alert] } });
    });
    const row = page.getByTestId(`room-loose-room-${s.id}`);
    const clockIn = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/clockroom');
    await page.goto('/crm/room-center');
    await (await clockIn).finished();
    // 钟房的数据已经到了：等页面再画 20 帧（足够把它画出来），这一行仍不该出现
    await page.evaluate(async () => {
      for (let i = 0; i < 20; i += 1) await new Promise((next) => requestAnimationFrame(next));
    });
    expect(await row.count(), '房态还没到，「没有房间的钟」就画出来了').toBe(0);
    boardIn();
    await expect(page.getByTestId('room-tag-alerts')).toBeVisible();
    await expect(row).toBeVisible();
    await page.unrouteAll({ behavior: 'wait' });
    await page.goto('/crm/room-center');
    const ask = page.getByTestId('room-ask');
    const recent = page.getByTestId('room-recent');
    const pick = async (code: string) => {
      await row.click();
      await expect(ask).toContainText('选房间');
      await page.keyboard.type(code, { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
    };

    // ① 双人间里有一位：先问；换一间 = 没排，排在一起 = 排进去
    await pick(TWIN);
    await expect(ask).toContainText('里已经有客人');
    await expect(ask).toContainText(`核定 2 人，现在 1 位：手牌 ${inTwin.tag}`);
    await ask.getByRole('button', { name: /换一间/ }).click();
    await expect(ask).toBeHidden();
    expect((await sessionOf(boss, me.visitId)).space).toBeNull();
    await pick(TWIN);
    await ask.getByRole('button', { name: /排在一起/ }).click();
    await expect(recent).toContainText(`的钟排进 ${TWIN}`);
    const placed = await sessionOf(boss, me.visitId);
    expect(placed.space?.code).toBe(TWIN);

    // ② 单人间满了：写原因 → 请经理授权；关掉授权框没排，授权了排进去
    await send(boss, 'post', `/api/clockroom/sessions/${s.id}/space`, { spaceId: null, expectedVersion: placed.spaceVersion });
    await page.reload();
    const auth = page.getByRole('dialog', { name: /^当场授权/ });
    const askManager = async () => {
      await pick(SOLO);
      await expect(ask).toContainText('已经满了');
      await expect(ask).toContainText(`核定 1 人，现在 1 位：手牌 ${inSolo.tag}`);
      await page.keyboard.type('一家人要在一起', { delay: HAND_DELAY });
      await page.keyboard.press('Enter');
      await expect(auth).toContainText('一家人要在一起');
    };
    await askManager();
    await expectFits(page);
    await page.keyboard.press('Escape');
    await expect(page.getByText('没有授权，没有排进去').first()).toBeVisible();
    expect((await sessionOf(boss, me.visitId)).space).toBeNull();
    await askManager();
    await auth.getByLabel('授权人手机号').fill('linlan');
    await auth.getByLabel('授权人密码').fill(PASSWORD);
    await auth.getByTestId('authorize-submit').click();
    await expect(recent).toContainText(`的钟排进 ${SOLO}`);
    expect((await sessionOf(boss, me.visitId)).space?.code).toBe(SOLO);
    const cards = (await get<RoomCenterBoard>(boss, '/api/room-center')).rooms;
    expect(
      cards
        .find((r) => r.spaceId === solo)!
        .guests.map((g) => g.visitId)
        .sort(),
    ).toEqual([inSolo.visitId, me.visitId].sort());
  } finally {
    for (const visitId of visits) {
      const s = await sessionOf(boss, visitId);
      if (s) await send(boss, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E 收尾' });
      const v = await get<{ lines: { id: number; status: string }[] }>(boss, `/api/frontdesk/visits/${visitId}`);
      for (const l of v.lines.filter((x) => x.status === 'active')) await send(boss, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收尾' });
      await send(boss, 'post', `/api/frontdesk/visits/${visitId}/cancel`, { reason: 'E2E 收尾' });
    }
    // 下牌：不留在轮钟队列里，别的用例排轮钟不会排到这几位
    for (const id of techIds) await send(boss, 'post', `/api/clockroom/technicians/${id}/state`, { action: 'sign_out' });
    await boss.dispose();
  }
});

// 只核对后台改组头到钟房接口这一段：房态「没有房间的钟 → 选房间」现在只看业态，不列组头「派」、业态不是那几个词的房，
// 等 #977 [14] 第 1 批（docs/ROOM_CONFIG_1218.md 第 7 节）两边合成一条以后，在这里补上页面选房
test('价格表把一组改成「派」：钟房能选的房里有这组、能派进去；房里有钟时改回「不派」拦下（#854）', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== '门店电脑', '会改价格表、派钟，只在门店电脑尺寸跑一次');
  test.setTimeout(120_000);
  const boss = await request.newContext({ baseURL: BASE });
  await send(boss, 'post', '/api/auth/login', { username: 'linlan', password: PASSWORD });
  const { itemId, techIds } = await prepare(boss);
  const s = priceTag();
  const [group, code] = [`E2E泰式${s}`, `Q${s}3`];
  let visitId: number | null = null;
  const codes = async () => (await get<{ code: string }[]>(boss, '/api/clockroom/spaces')).map((x) => x.code);
  try {
    const { categoryId, spaceId } = await makePriceRow(boss, {
      group,
      row: `E2E泰式单人${s}`,
      businessType: `泰式${s}`,
      plan: { mode: 'massage', freeMinutes: 30, hourPrice: 8800 },
      room: code,
    });
    expect(await codes(), '业态不是技师服务类、组头「不派」').not.toContain(code);

    // 后台「房间 → 房型与价格」：改组头，选「派」
    await login(page, 'linlan');
    await page.goto('/admin/rooms/types');
    const section = page.getByTestId('room-price-table-card').getByTestId(`rpt-group-${group}`);
    const dialog = page.getByTestId('rpt-group-dialog');
    const setDispatch = async (label: '派' | '不派') => {
      await section.getByTestId(`rpt-group-edit-${group}`).click();
      await dialog.getByRole('radio', { name: label, exact: true }).click();
      await page.getByTestId('rpt-group-save').click();
    };
    await expect(section).not.toContainText('派技师');
    await setDispatch('派');
    await expect(dialog).toHaveCount(0);
    await expect(section).toContainText('派技师');

    // 钟房能选的房里有它了；把测试项目分类配置给该新房型后派一个钟进去，房态上这间是使用中
    expect(await codes()).toContain(code);
    await allowCategoryInRoomMatrix(boss, ITEM.category, undefined, [categoryId]);
    const board = await get<{ tags: { code: string; zone: string; kind: string; active: boolean; locked: boolean; visit: unknown }[] }>(boss, '/api/frontdesk/board');
    const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
    const r = await send<{ visits: { id: number }[] }>(boss, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: 'E2E 泰式房' }] });
    visitId = r.visits[0]!.id;
    await send(boss, 'post', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId,
      itemId,
      quantity: 1,
      technicianId: techIds[0],
      callType: 'designated',
      startNow: false,
      expectedTotal: ITEM.price,
      spaceId,
    });
    expect((await sessionOf(boss, visitId)).space?.code).toBe(code);
    expect((await get<RoomCenterBoard>(boss, '/api/room-center')).rooms.find((x) => x.spaceId === spaceId)!.status).toBe('in_use');

    // 房里还有钟：改回「不派」会让这张钟单落在派不了钟的房里，整笔不改，窗口留着、写原因
    await setDispatch('不派');
    await expect(dialog).toContainText('派不了钟');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(section).toContainText('派技师');
    expect(await codes()).toContain(code);
  } finally {
    if (visitId) {
      const live = await sessionOf(boss, visitId);
      if (live) await send(boss, 'post', `/api/clockroom/sessions/${live.id}/void`, { reason: 'E2E 收尾' });
      const v = await get<{ lines: { id: number; status: string }[] }>(boss, `/api/frontdesk/visits/${visitId}`);
      for (const l of v.lines.filter((x) => x.status === 'active')) await send(boss, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收尾' });
      await send(boss, 'post', `/api/frontdesk/visits/${visitId}/cancel`, { reason: 'E2E 收尾' });
    }
    for (const id of techIds) await send(boss, 'post', `/api/clockroom/technicians/${id}/state`, { action: 'sign_out' });
    await dropPriceRow(boss, group);
    await boss.dispose();
  }
});

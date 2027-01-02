// 店主 2026-12-15（docs/CRM_ROOM_FLOW.md 第 57 节，RF95–RF99）：康美部账号（店主在 iPad 上碰到「没有找到手牌」，原因是权限、不是设备）——
//   ① 侧栏只有康美养生、项目安排（餐饮、休闲娱乐不显示），餐饮的地址照旧进得去；
//   ② 店主 2026-12-16（第 58 节）& 2026-12-19（VIP 优先服务）：康美养生里就地开这一单，不跳项目安排——选中空房敲手牌，这一单就在右边打开、房间是这间（支持加入 VIP 队列）；
//      Esc 退掉；再点这间房的「开房」问手牌，项目 → #工号点钟 → 回车出单（照项目安排一位出），开单员记这个康美部账号；
//   ③ 有客人的房间点「点单」：到点单页，桌号默认这间房；点水吧的饮品下单，记成这间房的点单，回到康美养生，卡片的点单数加一；
//   ④ 店主 2026-12-16（第 60 节）：钟做完了，康美部在康美养生点「退房」——预览只写手牌与房费（没有账上多少），确认以后房间转待清；
//   ⑤ 同日（第 61 节）：康美部自己点「清洁完成」（先待查的再点「查房完成」），房间回到空闲。
// ⑥ #635（店主 2026-12-15，第 55 节，FT-13）：康美部看平面图只有房态与手牌号——技师、项目、钟单号不出现；娱乐室开着的使用单只写在用与手牌，
//    开单人、开单备注、使用单号、开单时刻不出现。在康美养生敲一位会员的手牌：「这一单」上没有手机号、消费金额与前台备注。
//    演示库没有启用的底图：平面图的底图（只画 Q398、Q397 两间）由用例给，房态、钟单、使用单照服务端给康美部的（裁剪过的）。
// ⑦ 同上，项目安排：刷一位有等级、这次有消费、前台写了备注的会员手牌，页面与页面收到的回复都没有电话、会员等级、消费、前台备注、技师备注。
// 店主（接口）准备专用的技师房（三层 Q398，SPA）、项目、技师、水吧饮品，发一张牌、派一个钟把客人放进这间房；新建一个康美部员工账号（每次一个新手机号）。
// 依赖演示数据（店主 linlan，密码 yuzu2026；仅独立演示库）。会写数据，只在门店电脑跑一次；走完撤掉钟、点单与来访，房间收拾成空闲。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import type { ClockroomBoard } from '../src/shared/clockroom';
import type { DiningAdmin } from '../src/shared/dining';
import type { BoardTag } from '../src/shared/frontdesk';
import type { ActiveFloorplan } from '../src/shared/floorplans';
import type { RoomCenterBoard, RoomGuestLookup } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { ensureDish } from './dish-fixture';
import { clickNav, navItem } from './nav';
import { afterPasswordChange, loginThroughPortal as login } from './portal';
import { allowCategoryInRoomMatrix } from './room-matrix-helper';
import { ensureShift } from './shift';

const ROOM = 'Q398';
const ITEM = { name: 'E2E康美部开房足疗', category: 'E2E 康美部', price: 8800, durationMinutes: 60, technicianRequired: true };
const TECH = { techNo: 'R98', name: 'E2E 康美部技师' };
/** 名字里的「康美部柠檬」只对得上它 */
const DRINK = { name: 'E2E康美部柠檬水', category: '手作饮料', price: 1600 };
/** 看不到消费（#635）：这位客人这次点过的一项，不要技师 */
const SPEND = { name: 'E2E康美部看消费', category: 'E2E 康美部', price: 6600, technicianRequired: false };

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const boardOf = (page: Page) => getJson<RoomCenterBoard>(page, '/api/room-center');
const cardOf = async (page: Page, spaceId: number) => (await boardOf(page)).rooms.find((r) => r.spaceId === spaceId && r.kind !== 'hotel')!;

/** 专用项目（没有就建、停用了就启用） */
async function ensureItem(page: Page, def: { name: string }): Promise<number> {
  const list = async () => (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
  const old = (await list()).find((i) => i.name === def.name);
  if (!old) await send(page, 'post', '/api/items', def);
  else if (!old.active) await send(page, 'put', `/api/items/${old.id}`, { ...def, active: true });
  return (await list()).find((i) => i.name === def.name)!.id;
}

/** 店主准备：专用技师房、项目、技师（上牌）、水吧饮品；上次中断留下的钟收掉、房间收拾成空闲 */
async function prepare(owner: Page) {
  let ledger = await getJson<SpaceLedger>(owner, '/api/admin/spaces');
  if (!ledger.spaces.some((s) => s.code === ROOM)) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${ROOM},足浴,1,E2E 康美部开房,,E2E 康美部开房,E2E`].join('\r\n');
    await send(owner, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-kangmei-room.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    ledger = await getJson<SpaceLedger>(owner, '/api/admin/spaces');
  }
  const spaceId = ledger.spaces.find((s) => s.code === ROOM)!.id;
  // 2026-12-19 起仅足浴房、客房与轰趴房默认开放点单；若旧演示库里 Q398 已建为 SPA，显式打开其水吧开关以便重复执行
  if (!(await cardOf(owner, spaceId)).orderOutlets.includes('water')) {
    await send(owner, 'put', `/api/admin/room-categories/spaces/${spaceId}/order-outlets`, { outlets: ['restaurant', 'water', 'fruit'] });
  }
  const itemId = await ensureItem(owner, ITEM);
  await allowCategoryInRoomMatrix(owner.request, ITEM.category, ['足浴', 'SPA']);
  type AdminTech = { id: number; techNo: string; name: string; gender: string; grade: string; kind: string; allItems?: boolean; active: boolean };
  const admin = await getJson<{ rules: { enabled: boolean }; technicians: AdminTech[] }>(owner, '/api/admin/technicians');
  if (!admin.rules.enabled) await send(owner, 'put', '/api/admin/technicians/rules', { enabled: true });
  const old = admin.technicians.find((x) => x.techNo === TECH.techNo);
  if (!old) await send(owner, 'post', '/api/admin/technicians', { ...TECH, gender: 'female', grade: 'professional', allItems: true });
  else if (!old.active || !old.allItems)
    await send(owner, 'put', `/api/admin/technicians/${old.id}`, { name: old.name, gender: old.gender, grade: old.grade, kind: old.kind, allItems: true, active: true });
  const clock = await getJson<{ technicians: { id: number; techNo: string; state: string }[] }>(owner, '/api/clockroom');
  const tech = clock.technicians.find((c) => c.techNo === TECH.techNo)!;
  if (tech.state !== 'on') await send(owner, 'post', `/api/clockroom/technicians/${tech.id}/state`, { action: 'sign_in' });
  // 水吧饮品：挂到水吧档口（水吧的菜默认能在房间里点）
  let dining = await getJson<DiningAdmin>(owner, '/api/admin/dining');
  if (!dining.rules.enabled) await send(owner, 'put', '/api/admin/dining/rules', { enabled: true });
  let station = dining.stations.find((s) => s.name.includes('水吧'));
  if (!station) {
    dining = await send<DiningAdmin>(owner, 'post', '/api/admin/dining/stations', { name: '水吧' });
    station = dining.stations.find((s) => s.name === '水吧')!;
  }
  // 菜品 SKU 表第 3 批 3e 删了旧的挂档口接口（PUT /api/admin/dining/items）：饮品在菜品管理里建好、挂水吧（e2e/dish-fixture.ts）
  const drinkId = await ensureDish(owner.request, { ...DRINK, slot: 'water:手作饮料', stationId: station.id });
  await clearRoom(owner, spaceId);
  return { spaceId, itemId, techId: tech.id, drinkId };
}

/** 收掉这间房里的钟（还没上的作废、上了的下钟），待清的清洁完成、待查的查房完成 */
async function clearRoom(owner: Page, spaceId: number) {
  let r = await cardOf(owner, spaceId);
  for (const s of r.guests.flatMap((g) => g.sessions)) {
    if (s.status === 'serving') await send(owner, 'post', `/api/clockroom/sessions/${s.id}/finish`);
    if (s.status === 'waiting') await send(owner, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E：收掉' });
  }
  r = await cardOf(owner, spaceId);
  if (r.status === 'dirty') await send(owner, 'post', `/api/room-center/rooms/${spaceId}/cleaned`, { clientKey: randomUUID(), expectedVersion: r.version });
  r = await cardOf(owner, spaceId);
  if (r.status === 'inspect') await send(owner, 'post', `/api/room-center/rooms/${spaceId}/inspected`, { clientKey: randomUUID(), expectedVersion: r.version });
}

/** 店主把这间房的钟做完：要到房核对的先核对，没上的上钟，再下钟（康美部没有钟房派钟，F5 不归它） */
async function finishRoom(owner: Page, spaceId: number, tag: string) {
  const sessions = async () => (await cardOf(owner, spaceId)).guests.flatMap((g) => g.sessions);
  for (const s of await sessions()) {
    if (s.status === 'waiting' && s.needsTagCheck) await send(owner, 'post', `/api/clockroom/sessions/${s.id}/arrive`, { tagCode: tag });
    if ((await sessions()).find((x) => x.id === s.id)?.status === 'waiting') await send(owner, 'post', `/api/clockroom/sessions/${s.id}/start`);
    await send(owner, 'post', `/api/clockroom/sessions/${s.id}/finish`);
  }
}

/** 发一张男宾牌（不结账）；带会员的记到这位会员名下 */
async function checkin(owner: Page, label: string, memberId?: number) {
  const board = await getJson<{ tags: BoardTag[] }>(owner, '/api/frontdesk/board');
  const tag = board.tags.filter((t) => t.zone === 'male' && t.kind === 'normal' && t.active && !t.locked && !t.visit).reverse()[0]!;
  await send(owner, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: label, ...(memberId ? { memberId } : {}) }] });
  return tag.code;
}

/** 退掉挂的、撤销这次来访 */
async function releaseGuest(owner: Page, tag: string) {
  const visit = (await getJson<{ tags: BoardTag[] }>(owner, '/api/frontdesk/board')).tags.find((t) => t.code === tag)?.visit?.id;
  if (!visit) return;
  const v = await getJson<{ status: string; lines: { id: number; status: string }[] }>(owner, `/api/frontdesk/visits/${visit}`);
  if (v.status !== 'open') return;
  for (const l of v.lines.filter((x) => x.status === 'active')) await send(owner, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收尾' });
  await send(owner, 'post', `/api/frontdesk/visits/${visit}/cancel`, { reason: 'E2E 收尾' });
}

/** 店主建一个康美部员工账号，用临时密码登录、改好密码，停在门店里 */
async function kangmeiPage(owner: Page, browser: Browser) {
  const phone = `1${String(Date.now()).slice(-10)}`;
  const { temporaryPassword } = await send<{ temporaryPassword: string }>(owner, 'post', '/api/staff', { phone, displayName: 'E2E 康美小美', position: 'kangmei.staff' });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, phone, temporaryPassword);
  await page.fill('#cur', temporaryPassword);
  await page.fill('#new', 'Kangmei2026');
  await page.fill('#confirm', 'Kangmei2026');
  await page.getByRole('button', { name: '保存新密码' }).click();
  await afterPasswordChange(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
  return { page, ctx };
}

async function typeEnter(page: Page, text: string) {
  await page.keyboard.type(text, { delay: 90 });
  await page.keyboard.press('Enter');
}

/** 娱乐室（开单即占用的业态，默认就有）：专用的一间 Q397，上次中断留下的使用单撤掉 */
const PLAY = { code: 'Q397', type: '娱乐室' };
async function preparePlay(owner: Page) {
  const rules = await getJson<{ businessTypes: string[] }>(owner, '/api/admin/usage-rules');
  expect(rules.businessTypes, `「${PLAY.type}」要是开单即占用的业态`).toContain(PLAY.type);
  let ledger = await getJson<SpaceLedger>(owner, '/api/admin/spaces');
  if (!ledger.spaces.some((s) => s.code === PLAY.code)) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${PLAY.code},${PLAY.type},6,E2E 康美部看平面图,,E2E 康美部看平面图,E2E`].join('\r\n');
    await send(owner, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-kangmei-play.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    ledger = await getJson<SpaceLedger>(owner, '/api/admin/spaces');
  }
  const playId = ledger.spaces.find((s) => s.code === PLAY.code)!.id;
  await closePlay(owner, playId);
  return playId;
}

/** 撤掉娱乐室开着的使用单；撤单以后记的待清点清洁完成（待查的再查房完成） */
async function closePlay(owner: Page, playId: number) {
  const fm = await getJson<{ usages: { id: number; spaceId: number }[] }>(owner, '/api/floormap');
  for (const u of fm.usages.filter((x) => x.spaceId === playId)) await send(owner, 'post', `/api/usages/${u.id}/cancel`, { clientKey: randomUUID(), reason: 'E2E：收掉' });
  const board = await boardOf(owner);
  let r = [...board.tables, ...board.rooms].find((x) => x.spaceId === playId);
  if (r?.status === 'dirty') await send(owner, 'post', `/api/room-center/rooms/${playId}/cleaned`, { clientKey: randomUUID(), expectedVersion: r.version });
  r = [...(await boardOf(owner)).tables, ...(await boardOf(owner)).rooms].find((x) => x.spaceId === playId);
  if (r?.status === 'inspect') await send(owner, 'post', `/api/room-center/rooms/${playId}/inspected`, { clientKey: randomUUID(), expectedVersion: r.version });
}

/**
 * 平面图的底图：演示库没有启用的底图，用例只给一层、画两间（服务端的空间编号对上）；
 * 平面图的数据（房态、钟单、使用单）照服务端给这个账户的，只把底图的批次号对上
 */
async function mockPlan(page: Page, rooms: { code: string; spaceId: number }[]) {
  const BATCH = 900_635;
  const [W, H] = [1500, 700];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><rect x="20" y="20" width="${W - 40}" height="${H - 40}" fill="none" stroke="#333" stroke-width="10"/></svg>`;
  const plan: ActiveFloorplan = {
    batchId: BATCH,
    activatedAt: new Date().toISOString(),
    outlineRev: 0,
    floors: [{ code: 'L3', title: '三层', width: W, height: H, svgBytes: svg.length, pathCount: 1, svgUrl: `/api/floorplans/${BATCH}/floors/L3/svg` }],
    rooms: rooms.map((r, i) => {
      const x = 100 + i * 700;
      return {
        floorCode: 'L3',
        code: r.code,
        label: r.code,
        status: 'ok',
        mergedWith: [],
        closeMm: 600,
        polygon: [
          [x, 100],
          [x + 600, 100],
          [x + 600, 600],
          [x, 600],
        ],
        labelAt: [x + 300, 350],
        areaM2: 24,
        spaceId: r.spaceId,
        displayName: null,
      };
    }),
  };
  await page.route('**/api/floormap', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...((await res.json()) as object), floorplanBatchId: BATCH, floorplanRev: 0 } });
  });
  await page.route('**/api/floorplans/active', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(plan) }));
  await page.route(`**/api/floorplans/${BATCH}/floors/L3/svg`, (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg }));
}

test.describe('康美部开房、在房间里点单（店主 2026-12-15）', () => {
  test.setTimeout(180_000);

  test('侧栏只有康美养生、项目安排；在康美养生敲手牌、点空房「开房」就地开单；房间里「点单」到点单页，桌号是这间房，水吧下单记进这间房；下了钟自己退房、清洁完成', async ({
    page: owner,
    browser,
  }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建账号、派钟、点单，只在门店电脑跑一次');
    await login(owner, 'linlan');
    const { spaceId, drinkId } = await prepare(owner);
    const tag = await checkin(owner, 'E2E 康美部开房');
    const km = await kangmeiPage(owner, browser);
    const page = km.page;
    try {
      // ① 侧栏：康美养生、项目安排在；发卡台、餐饮、休闲娱乐不在；餐饮的地址照旧进得去
      await expect(navItem(page, '康美养生')).toHaveCount(1, { timeout: 30_000 });
      await expect(navItem(page, '项目安排')).toHaveCount(1);
      await expect(navItem(page, '发卡台')).toHaveCount(0);
      await expect(navItem(page, '餐饮')).toHaveCount(0);
      await expect(navItem(page, '休闲娱乐')).toHaveCount(0);
      await page.goto('/crm/dining/order');
      await expect(page.getByTestId('order-desk')).toBeVisible({ timeout: 30_000 });

      // ② 侧栏点康美养生，选中空房敲手牌：这一单就在这一页打开（店主 2026-12-16：不跳项目安排；2026-12-19 开放 VIP 优先服务），房间是这间
      await clickNav(page, '康美养生');
      await expect(page).toHaveURL(/\/crm\/room-center/);
      await page.getByTestId(`room-${ROOM}`).click();
      await typeEnter(page, tag);
      const order = page.getByTestId('room-order');
      await expect(order).toContainText(tag, { timeout: 30_000 });
      await expect(page).toHaveURL(/\/crm\/room-center/);
      await expect(page.getByTestId('room-order-房间')).toContainText(ROOM);
      await expect(page.getByTestId('room-order-VIP')).toBeVisible();
      await expect(page.getByTestId('room-order-acts')).toContainText('VIP');
      // Esc 退掉（还没定项目）；再点这间房的「开房」：问手牌（iPad 上不用刷卡器也能开），这一单照样就地打开
      await page.keyboard.press('Escape');
      await expect(order).toHaveCount(0);
      await page.getByTestId('room-open-tag').click();
      await expect(page.getByTestId('room-ask')).toContainText('刷手牌或敲牌号');
      await typeEnter(page, tag);
      await expect(page.getByTestId('room-order-房间')).toContainText(ROOM, { timeout: 30_000 });
      // 项目 → #工号点钟 → 回车出单：照项目安排一位出，挂账、派钟照常，开单员没填记这个康美部账号
      await typeEnter(page, ITEM.name.replace('E2E', ''));
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
      await typeEnter(page, `#${TECH.techNo}`);
      await expect(page.getByTestId('room-order-技师')).toContainText(`${TECH.techNo} 号`);
      await expect(page.getByTestId('room-order-技师')).toContainText('点钟');
      await expect(page.getByTestId('room-go')).toContainText(`派钟 · 通知 ${TECH.techNo} 号到 ${ROOM}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('已派钟', { timeout: 30_000 });
      await expect(page).toHaveURL(/\/crm\/room-center/);
      await expect.poll(async () => (await cardOf(owner, spaceId)).guests[0]?.tagCode).toBe(tag);
      expect((await cardOf(owner, spaceId)).guests[0]).toMatchObject({ tagCode: tag, sellerName: 'E2E 康美小美' });
      const { count: before, amount: paidBefore } = (await cardOf(owner, spaceId)).orders ?? { count: 0, amount: 0 };

      // ③ 房间里「点单」：到点单页，桌号是这间房；只列能在房间点的
      await page.goto('/crm/room-center');
      await page.getByTestId(`room-${ROOM}`).click();
      await page.getByTestId('room-act-dd').click();
      await expect(page.getByTestId('order-desk')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('order-target')).toContainText(`房 ${ROOM}`);
      await expect(page.getByTestId('order-target')).toContainText(tag);
      await page.keyboard.type('康美部柠檬', { delay: 40 });
      await expect(page.getByTestId(`dish-${drinkId}`)).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('cart-0')).toContainText(DRINK.name);
      await expect(page.getByTestId('order-go')).toContainText(`记到房 ${ROOM}（手牌 ${tag}）`);
      await page.getByTestId('order-go').click();
      await expect(page.getByText(`已下单 1 道，记到房 ${ROOM}（手牌 ${tag}）`)).toBeVisible({ timeout: 30_000 });
      // 入场第一杯是赠的：写明没收钱（din5-2，试营业前排查 2026-12-31）；原来只写已下单，房间上又写菜单价，客人问价会报多
      await expect(page.getByText('赠的、免费的，不收钱')).toBeVisible();
      // 回到康美养生；这间房的点单多了一单
      await expect(page).toHaveURL(/\/crm\/room-center/, { timeout: 30_000 });
      await expect.poll(async () => (await cardOf(owner, spaceId)).orders).toEqual({ count: before + 1, amount: paidBefore });
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      // ④ 店主 2026-12-16（第 60 节）：钟做完了，康美部自己退房——预览只写手牌与房费，不写账上多少；确认以后房间转待清
      await finishRoom(owner, spaceId, tag);
      await page.goto('/crm/room-center');
      await page.getByTestId(`room-${ROOM}`).click();
      await page.getByTestId('room-act-F6').click();
      const ask = page.getByTestId('room-ask');
      await expect(ask).toContainText(`退房 · ${ROOM}`, { timeout: 30_000 });
      await expect(ask).toContainText(`手牌 ${tag}`);
      await expect(ask).toContainText('前厅收银台');
      await expect(ask).not.toContainText('账上');
      await expect(ask).not.toContainText('免房费（已达过夜标准）并退房');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('退房，转待清', { timeout: 30_000 });
      await expect.poll(async () => (await cardOf(owner, spaceId)).status).toBe('dirty');

      // ⑤ 店主 2026-12-16（第 61 节「关于房间的行为都要拥有这些操作权限」）：康美部自己点「清洁完成」（后台开着先待查的再点「查房完成」），房间回到空闲
      const step = (await boardOf(owner)).inspectStep !== false;
      await expect(page.getByTestId('room-primary')).toContainText('清洁完成', { timeout: 30_000 });
      await page.getByTestId('room-primary').click();
      if (step) {
        await expect(page.getByTestId('room-detail-status')).toHaveText('待查', { timeout: 30_000 });
        await expect(page.getByTestId('room-primary')).toContainText('查房完成');
        await page.getByTestId('room-primary').click();
      }
      await expect(page.getByTestId('room-detail-status')).toHaveText('空闲', { timeout: 30_000 });
      await expect.poll(async () => (await cardOf(owner, spaceId)).status).toBe('free');
    } finally {
      await km.ctx.close();
      await clearRoom(owner, spaceId);
      await releaseGuest(owner, tag);
    }
  });

  // 试营业前排查 2026-12-31：康美部没有「钟房派钟」，候排的房间右栏写着点「排技师」却没有这个按钮；选项里工号名字旁边写男女
  test('候排的客人：选中那间，右栏点「排技师」就给这位排，标题写明房间，选项写男女', async ({ page: owner, browser }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建账号、派钟，只在门店电脑跑一次');
    await login(owner, 'linlan');
    const { spaceId, itemId } = await prepare(owner);
    const tag = await checkin(owner, 'E2E 康美部候排');
    let km: Awaited<ReturnType<typeof kangmeiPage>> | undefined;
    try {
      const wait = { clientKey: randomUUID(), tagCode: tag, itemId, callType: 'rotation', awaitTech: true, start: 'later', expectedTotal: ITEM.price };
      await send(owner, 'post', `/api/room-center/rooms/${spaceId}/register`, wait);
      km = await kangmeiPage(owner, browser);
      const page = km.page;
      await page.goto('/crm/room-center');
      await page.getByTestId(`room-${ROOM}`).click();
      await expect(page.getByTestId('room-detail-await')).toContainText(tag, { timeout: 30_000 });
      await expect(page.getByTestId('room-primary')).toContainText('排技师');
      await page.getByTestId('room-primary').click();
      const ask = page.getByTestId('room-ask');
      await expect(ask).toContainText(`排技师 · ${ROOM}`);
      await expect(ask).toContainText(`手牌 ${tag}`);
      await expect(ask.getByRole('button', { name: /轮到 .+ · [男女]/ })).toBeVisible();
      await typeEnter(page, `#${TECH.techNo}`);
      await expect(page.getByTestId('room-recent')).toContainText(`已排技师：${TECH.techNo} 号`, { timeout: 30_000 });
      await expect.poll(async () => (await cardOf(owner, spaceId)).guests[0]).toMatchObject({ tagCode: tag, pending: null, sessions: [{ techNo: TECH.techNo, callType: 'designated' }] });
    } finally {
      await km?.ctx.close();
      await clearRoom(owner, spaceId);
      await releaseGuest(owner, tag);
    }
  });

  test('#635 康美部只看房态与手牌号：平面图上没有技师、项目、钟单号，使用单没有开单人与备注；「这一单」可见前台备注、没有手机号与消费金额', async ({ page: owner, browser }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建账号、会员，派钟、开单，只在门店电脑跑一次');
    await login(owner, 'linlan');
    const { spaceId, itemId, techId } = await prepare(owner);
    const playId = await preparePlay(owner);
    const ownerName = (await getJson<{ staff: { displayName: string } }>(owner, '/api/auth/me')).staff.displayName;
    const phone = `196${String(Date.now()).slice(-8)}`;
    const member = await send<{ id: number }>(owner, 'post', '/api/members', { name: 'E2E 康美部看会员', phone });
    const tag = await checkin(owner, 'E2E 康美部看会员', member.id);
    const visitId = (await getJson<{ tags: BoardTag[] }>(owner, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;
    const REMARK = 'E2E康美部不该看到的前台备注';
    const USAGE_NOTE = 'E2E康美部不该看到的开单备注';
    await send(owner, 'post', `/api/frontdesk/visits/${visitId}/remarks`, { clientKey: randomUUID(), scope: 'single', tag: '偏好', note: REMARK });
    // 店主看得到的：手机号（打码）、前台备注都在（不然下面「看不到」不算数）；新会员还没有档阶，档阶由集成测试核对
    const full = await getJson<RoomGuestLookup>(owner, `/api/room-center/guest?tag=${tag}`);
    expect(full.profile.phone).toContain('****');
    expect(full.profile.remark).toContain(REMARK);
    const km = await kangmeiPage(owner, browser);
    const page = km.page;
    try {
      // 「这一单」：2027-01-02 店主确认全康美部员工安排项目时可看客人前台备注与偏好；手机号、消费金额仍继续隐藏
      await clickNav(page, '康美养生');
      await page.getByTestId(`room-${ROOM}`).click();
      await typeEnter(page, tag);
      const head = page.getByTestId('room-order-guest');
      await expect(page.getByTestId('room-order-手牌')).toContainText(tag, { timeout: 30_000 });
      await expect(page.getByTestId('room-order-手牌')).not.toContainText('没有联系方式');
      await expect(page.getByTestId('room-guest-remark')).toContainText(REMARK);
      await expect(head).not.toContainText('****');
      await expect(head).not.toContainText('¥');
      await expect(page.getByTestId('room-guest-spend-按摩项目')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('room-order')).toHaveCount(0);

      // 店主派钟进 Q398（指定 R98，还没上钟），在娱乐室 Q397 开一张使用单（2 人、带备注）
      await send(owner, 'post', '/api/clockroom/dispatch', {
        clientKey: randomUUID(),
        visitId,
        itemId,
        quantity: 1,
        technicianId: techId,
        callType: 'designated',
        startNow: false,
        expectedTotal: ITEM.price,
        spaceId,
      });
      const session = (await getJson<{ sessions: { visitId: number; sessionNo: string }[] }>(owner, '/api/clockroom')).sessions.find((x) => x.visitId === visitId)!;
      const usage = await send<{ usageNo: string }>(owner, 'post', '/api/usages', { clientKey: randomUUID(), spaceId: playId, tagCode: tag, guests: 2, note: USAGE_NOTE });

      // 平面图：Q398 只写「手牌 X · 待上钟」；技师工号、名字，项目，钟单号都没有
      await mockPlan(page, [
        { code: ROOM, spaceId },
        { code: PLAY.code, spaceId: playId },
      ]);
      await page.goto('/crm/room-center');
      await page.getByTestId('room-view-map').click();
      await expect(page.getByTestId('floormap')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId(`map-space-${ROOM}`)).toHaveAttribute('data-state', 'waiting', { timeout: 30_000 });
      await page.getByTestId(`map-space-${ROOM}`).click();
      const panel = page.getByTestId('floormap-panel');
      await expect(panel).toHaveAttribute('data-code', ROOM);
      await expect(panel.getByTestId('floormap-sessions')).toContainText(`手牌 ${tag}`);
      await expect(panel.getByTestId('floormap-sessions')).toContainText('待上钟');
      for (const hidden of [TECH.techNo, TECH.name, ITEM.name, session.sessionNo, '派钟']) await expect(panel).not.toContainText(hidden);

      // Q397 娱乐室：只写「使用中 · 手牌 X」；开单人、开单备注、使用单号、开单时刻与人数、结束和撤单的按钮都没有
      await expect(page.getByTestId(`map-space-${PLAY.code}`)).toHaveAttribute('data-state', 'in_use');
      await page.getByTestId(`map-space-${PLAY.code}`).click();
      await expect(panel).toHaveAttribute('data-code', PLAY.code);
      await expect(panel.getByTestId('floormap-usage-info')).toContainText('使用中');
      await expect(panel.getByTestId('floormap-usage-info')).toContainText(`手牌 ${tag}`);
      for (const hidden of [ownerName, USAGE_NOTE, usage.usageNo, '开单 ·', '2 人', '房费']) await expect(panel).not.toContainText(hidden);
      await expect(panel.getByTestId('floormap-usage-end')).toHaveCount(0);
      await expect(panel.getByTestId('floormap-usage-cancel')).toHaveCount(0);
    } finally {
      await km.ctx.close();
      await closePlay(owner, playId);
      await clearRoom(owner, spaceId);
      await releaseGuest(owner, tag);
    }
  });

  // 2027-01-02 店主确认：全康美部员工在项目安排可查看会员档阶与前台备注（力度/偏好等），但手机号、消费金额、技师备注仍保持隐藏
  test('#635 康美部在项目安排刷会员手牌：可见会员档阶与前台备注，页面与收到的数据仍没有电话、消费与技师备注', async ({ page: owner, browser }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建账号、会员，充值、挂账，只在门店电脑跑一次');
    await login(owner, 'linlan');
    const { spaceId, techId } = await prepare(owner);
    const NAME = 'E2E 项目安排看会员';
    const REMARK = 'E2E项目安排不该看到的前台备注';
    const TECH_NOTE = 'E2E技师备注不该看到';
    // 一位有等级的会员（累计充值 5,000 元到第一级，不送），这次在店点过一项 ¥66 的，前台写了备注
    const phone = `196${String(Date.now()).slice(-8)}`;
    const member = await send<{ id: number }>(owner, 'post', '/api/members', { name: NAME, phone });
    await ensureShift(owner);
    await send(owner, 'post', '/api/recharges', {
      idempotencyKey: randomUUID(),
      memberId: member.id,
      planId: null,
      paidAmount: 500_000,
      bonusAmount: 0,
      paymentMethod: 'wechat',
      paymentConfirmed: true,
      bonusMode: 'auto',
    });
    const spendId = await ensureItem(owner, SPEND);
    const tag = await checkin(owner, NAME, member.id);
    const visitId = (await getJson<{ tags: BoardTag[] }>(owner, '/api/frontdesk/board')).tags.find((t) => t.code === tag)!.visit!.id;
    type AdminTech = { id: number; name: string; gender: string; grade: string; kind: string; note: string };
    const tech = (await getJson<{ technicians: AdminTech[] }>(owner, '/api/admin/technicians')).technicians.find((t) => t.id === techId)!;
    const setTechNote = (note: string) =>
      send(owner, 'put', `/api/admin/technicians/${techId}`, { name: tech.name, gender: tech.gender, grade: tech.grade, kind: tech.kind, allItems: true, active: true, note });
    let km: Awaited<ReturnType<typeof kangmeiPage>> | null = null;
    try {
      await send(owner, 'post', `/api/frontdesk/visits/${visitId}/remarks`, { clientKey: randomUUID(), scope: 'single', tag: '偏好', note: REMARK });
      await send(owner, 'post', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId: spendId, quantity: 1 }], expectedTotal: SPEND.price });
      await setTechNote(TECH_NOTE);
      // 店主看得到这几样（不然下面「看不到」不算数）
      const full = await getJson<RoomGuestLookup>(owner, `/api/room-center/guest?tag=${tag}`);
      expect(full.profile.phone).toContain('****');
      expect(full.memberGradeLabel).toBeTruthy();
      expect(full.profile.dining.amount).toBe(SPEND.price);
      expect(full.profile.remark).toContain(REMARK);
      const noteOf = (b: ClockroomBoard) => b.technicians.find((t) => t.techNo === TECH.techNo)!.note;
      expect(noteOf(await getJson<ClockroomBoard>(owner, '/api/clockroom'))).toBe(TECH_NOTE);

      km = await kangmeiPage(owner, browser);
      const page = km.page;
      // 页面取的钟房看板：没有钟单（别的客人的手牌、金额），技师备注是空的
      await page.goto('/crm/room-arrange', { waitUntil: 'commit' });
      const clock = (await (await page.waitForResponse((r) => new URL(r.url()).pathname === '/api/clockroom' && r.ok())).json()) as ClockroomBoard;
      expect(clock.sessions).toEqual([]);
      expect(noteOf(clock)).toBe('');
      // 刷手牌：保留会员档阶与前台备注，电话、账单与消费保持隐藏并标明 spendHidden
      const guestRes = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/room-center/guest');
      await page.getByTestId('arrange-tag-1').fill(tag);
      await page.getByTestId('arrange-tag-1').press('Enter');
      const got = (await (await guestRes).json()) as RoomGuestLookup;
      const none = { amount: 0, count: 0, lastAt: null };
      expect(got).toMatchObject({
        tagCode: tag,
        memberGradeLabel: full.memberGradeLabel,
        billAmount: 0,
        profile: { spendHidden: true, phone: null, remark: expect.stringContaining(REMARK), dining: none, massage: none },
      });

      // 页面上：带出姓名、会员档阶与前台备注；整页没有电话、消费金额与技师备注
      await expect(page.getByTestId('arrange-guest-1')).toContainText(NAME);
      await expect(page.getByTestId('arrange-guest-1')).toContainText(full.memberGradeLabel!);
      await expect(page.getByTestId('arrange-front-remark-1')).toContainText(REMARK);
      await page.getByTestId('arrange-tech-1').fill(TECH.techNo);
      const option = page.getByTestId(`arrange-tech-opt-1-${TECH.techNo}`);
      await expect(option).toBeVisible();
      const arrange = page.getByTestId('room-arrange');
      for (const hidden of ['****', phone, '¥66', TECH_NOTE]) await expect(arrange).not.toContainText(hidden);
      await option.click();
      await expect(page.getByTestId('arrange-tech-picked-1')).toContainText(TECH.techNo);
      await expect(arrange).not.toContainText(TECH_NOTE);
    } finally {
      await km?.ctx.close();
      await setTechNote(tech.note);
      await clearRoom(owner, spaceId);
      await releaseGuest(owner, tag);
    }
  });
});

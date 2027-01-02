// 重点观察：选房时读卡器首位停顿导致误选；到期 2027-01-16；来源 PR #115
// 前端线第二波 · 房态（新版，docs/FRONTLINE_ROOMS.md）：8.3.23 起换到原地址 /crm/room-center、旧版删了（店主 2026-12-03 QM9、QM10），
//   /crm/new/rooms 与 /crm/room-center-old 跳回原地址。
//   ① 原地址能打开：三块（房型页签与卡片、右边一栏、底部整页唯一的输入框与一排 F 键）都在，F 键是 demo 的键位；页头没有「旧版」按钮；
//      侧栏「新版」一栏不再列；敲一样都对不上的有提示；jl 打开安排记录（8.3.57 起，只看不改）；
//   ② 完整流程（会登记、派钟，只在门店电脑跑）：自己的空间、项目、技师 → 敲手牌 → 敲项目 → 选房间（敲房号）→ #工号点钟 → 回车派钟 →
//      F5 到房核对（先填错：不开始、顶上出异常条，点「已处理」；再填对：开始计时）→ F5 下钟 → F6 退房（确认）→ 回车清洁完成；
//   ③ 三台目标设备的四个尺寸（docs/DEVICES.md）下不横向溢出（在门店电脑这一组里另开窗口，只读）；
//   ④ 刷卡（需求方 2026-12-01，只在门店电脑跑）：自己发一张男宾牌、给它和一张空牌绑这条用例专用的芯片号，键盘式读卡器（快、慢）滴卡 = 敲牌号：
//      开一单、卡号不留在框里、没有「没有找到」；同一单再滴「本次已刷」；问房间时滴卡不读（以 1 开头的卡号慢滴也不按下选项）；
//      空牌写「没有在店的客人」；没绑的提示去手牌池绑；8 位数字按人手的速度敲照旧走敲字的流程；
//      派钟后 F5 到房核对时滴客人的牌（快的读卡器）= 填对牌号，开始计时；走完解绑、房间收拾成空闲、这位客人撤销来访，可重复执行。
//   ⑤ 8.3.23 换到原地址之前补的（docs/FRONTLINE_ROOMS.md 第 2.10 节，只在门店电脑跑；这条用例里先关到房核对，走完恢复）：
//      这一单里看得到客人的前台备注；F6「已经开始了 · 5 分钟前」带着开始时刻提交（客人刚入场，柚子按「比入场还早」拒绝）、
//      F6「现在开始」派钟即计时；F2 加钟只能加正在做的项目（敲别的项目名拦下、指去 F3）、问过夜；候排（接口登记、带登记备注）的详情写备注，回车排技师敲 #工号 = 点钟；
//   ⑥ 同上：专用派对房（三层 Q396）回车开单填人数、备注；dd 点水吧写每样备注与整单备注；dj 点单记录、cd 撤这一行；cf 撤单回到空闲。
//   ⑦ 8.3.23 第二批（第 2.10 节 R-8 起）：只读的每个尺寸都跑——「去处理」：本机放 11 类待确认记录（假的编号，只查回不提交），带横幅的参数进来，
//      右栏列出这一笔、地址上的参数去掉，选中那间房的详情里已经列着的不重复列，进来时已经没有这一笔的提示一句；地址上的 ?status= ?tab=party 照旧版认、
//      点掉写回地址；房间历史带日期、「看全部」；有预订的房间详情里有「去预约看板」（库里此刻有才查）。
//      改数据的只在门店电脑跑：右键改房态（选了马上生效、说明写「右键设置房态」）、ft 清洁完成、F10 标待清写说明、F11 维修后回车恢复使用写说明、ft 占用后回车取消占用，
//      房间历史里有这两句说明；专用派对房今天订一场看「去预约看板」（走完取消）；「去处理」里确认作废（会在库里记一条作废的编号）。完整流程里到房核对异常的房号点了选中那间（被状态筛选挡住的放开）。
//      占用、取消占用另在平板横屏、竖屏用手点走一遍（「改房态」与主按钮「取消占用」）。
//   ⑧ 8.3.23 第三批（第 2.10 节 R-17 起）：只读的每个尺寸都跑——?view=map 是平面图、写回地址、pm 与「房间卡片 / 平面图」来回换（卡片视图整页一个输入框）；
//      房号倒序记在这台设备上（刷新还是倒序，点回恢复）；地址上的 ?booking= 对不上的提示并从地址上去掉；
//      刷卡不按半截卡号误选（v8.3.21 体检）：卡号前几位正好是一张在店客人的牌号，快的（8 毫秒）、慢的（80 毫秒）读卡器在房间卡片、平面图（含平面图的搜索框）
//      各滴一次，都只说「这张卡没绑手牌」：不开单、不问、选中的房间不变、框里没有字。④ 里另在平面图上用快、慢的读卡器滴绑好的卡 = 这张牌的一单。
//      改数据的只在门店电脑跑：专用客房（E8322，没有就建）ft 改待打扫写备注、ch 撤回、F11 维修写原因、ft 改回已打扫；没到店的预约 ?booking= 提示不能入住，
//      点到店以后 ?booking= 标出预约、回车按预约入住（入住记到预约）；ls 客房详情列入住、房费、房态记录，按类别筛、近 30 天、换日子（看不懂的写原因）。
//      走完作废房费、撤销入住与来访、房间打扫好，客房功能原来关着的关回去。
//   ⑨ 没有房间的钟（QM13，第 2.11 节，只在门店电脑跑）：接口派一个不选房间的钟 → 房间卡片上方列出来 → 点「上钟」不选房间开始计时 →
//      输 wf（库里还有别的没房间的钟时先敲手牌号选这一个）→ 选房间、敲房号 → 钟出现在那间房里 → F5 下钟、待清、回车清洁完成；走完撤销来访。
//   ⑩ 补单不填手工单号（8.3.43，只在门店电脑跑）：选中技师房输 bd → 手牌、项目、技师、点钟、0 分钟前 → 手工单号空着回车 → 补上，
//      房间历史写「单号 BD-月日-时分（没填手工单号）」；走完作废这一笔、撤销来访。
//   ⑪ #976 补的（只在门店电脑跑）：康美养生的棋牌房开房登记、换主手牌、移出、结束；娱乐部员工账号开派对房；打开「新房费计价」以后
//      足浴包房只开房、客房选钟点或过夜（E8323）；技师预约带进康美养生、钟房直派。用到的规则、价格表、全店开关收尾时放回去。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
// 专用的空间（三层 Q381）、项目、技师（R96）、客房（E8322、E8323）留在库里下次沿用；这间房结束时收拾成空闲，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import type { DiningAdmin } from '../src/shared/dining';
import type { BookingDetail } from '../src/shared/bookings';
import type { BoardTag } from '../src/shared/frontdesk';
import type { RoomCenterBoard, RoomCheckoutPreview, RoomSellerLookup } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { RoomOrderHistory } from '../src/shared/room-orders';
import type { RoomBoard, RoomRules, RoomsAdmin, StayDetail } from '../src/shared/rooms';
import type { SpaceLedger } from '../src/shared/spaces';
import type { TechBookingRow } from '../src/shared/tech-bookings';
import type { UsageRules } from '../src/shared/usages';
import { solidPng } from '../src/server/modules/legacy/samples';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { swipe } from './card-reader';
import { ensureDish, ensureStation, offDish } from './dish-fixture';
import { confirmEarlyFinish } from './early-finish';
import { expectFits } from './fits';
import { holdBoard } from './hold-board';
import { clickNav } from './nav';
import { passPortal, loginToMain as login } from './portal';
import { dropPriceRow, makePriceRow, priceTag, setNewRoomFee } from './price-room';
import { allowCategoryInRoomMatrix } from './room-matrix-helper';
import { logoutByApi } from './session';

// 用例里先给技师上牌、再派钟：跑到一半碰上营业日切换就算「今天还没上牌」（#925），每条用例跑的时候把切换点挪开
pinBusinessDayAwayFromNow();

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.23 起换到原地址、旧版删了
const NEW_URL = '/crm/room-center';
const ROOM = 'Q381';
/** 项目名里没有空格（输入框按空格拆成几样）；敲「前端线房态」只对得上它 */
const ITEM = { name: 'E2E前端线房态足疗', category: 'E2E 前端线', price: 9900, durationMinutes: 60, technicianRequired: true };
const TECH = { techNo: 'R96', name: 'E2E 前端线技师' };
/** 店主 2026-12-12 自动排房（docs/CRM_ROOM_FLOW.md 第 43 节）：只在两间专用双人房里做的项目（名字里没有「前端线房态」），自动排房只会在这两间里挑 */
// 不需要技师的普通项目（S2 流程测试 #1）：在这里敲到它，要说清是普通项目、去后台哪里勾
const PLAIN_ITEM = { name: 'E2E前端线普通项目搓背', category: 'E2E 前端线', price: 3800, technicianRequired: false };
const AUTO_ITEM = { name: 'E2E前端线自动排房泡脚', category: 'E2E 前端线', price: 8800, durationMinutes: 60, technicianRequired: true };
/** 8.3.23：派对房开单、房内点单用的专用派对房与水吧饮品（名字里没有「房态奶茶」，旧版点单用例搜它只对上自己的） */
const PARTY = 'Q396';
const DRINK = { name: 'E2E前端线柠檬茶', category: '手作饮料', price: 1800 };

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
    // 店主 2026-12-11 追加第 2 条：有房费的退房要带看过的房费金额（退房时记进客人的消费）
    const fee = p.roomFee && p.roomFee.amount > 0 ? p.roomFee.amount : null;
    await send(page, 'post', `/api/room-center/rooms/${spaceId}/checkout`, {
      clientKey: randomUUID(),
      expectedVersion: p.version,
      seenUnpaid: p.unpaidTotal,
      inHouse: true,
      seenRoomFee: fee,
    });
  }
  r = await cardBySpace(page, spaceId);
  if (r.status === 'dirty') await send(page, 'post', `/api/room-center/rooms/${spaceId}/cleaned`, { clientKey: randomUUID(), expectedVersion: r.version });
  if (r.status === 'maintenance') await send(page, 'post', `/api/room-center/rooms/${spaceId}/restore`, { clientKey: randomUUID(), expectedVersion: r.version, note: '' });
  if (r.status === 'blocked') await send(page, 'post', `/api/room-center/rooms/${spaceId}/unblock`, { clientKey: randomUUID(), expectedVersion: r.version, note: '' });
  await passInspect(page, spaceId);
}

/** 待查的（清洁完成以后，后台「先待查」开着时；店主 2026-12-14）点查房完成，回到空闲 */
async function passInspect(page: Page, spaceId: number) {
  const r = await cardBySpace(page, spaceId);
  if (r.status === 'inspect') await send(page, 'post', `/api/room-center/rooms/${spaceId}/inspected`, { clientKey: randomUUID(), expectedVersion: r.version });
}

/** 同一间刚做完一步，不到一秒的回车当连按、不往下推：用例按得比人快，接着按之前停一下 */
const PRESS_AGAIN_MS = 1100;

/** 选中的待清房回车清洁完成：后台开着「先待查」（演示库默认开）的先转待查，再回车查房完成才空闲 */
async function enterClean(page: Page) {
  const step = (await getJson<RoomCenterBoard>(page, '/api/room-center')).inspectStep !== false;
  await page.waitForTimeout(PRESS_AGAIN_MS);
  await page.keyboard.press('Enter');
  if (step) {
    await expect(page.getByTestId('room-detail-status')).toHaveText('待查');
    await page.waitForTimeout(PRESS_AGAIN_MS);
    await page.keyboard.press('Enter');
  }
  await expect(page.getByTestId('room-detail-status')).toHaveText('空闲');
}

/** 专用的项目（价目表里没有就建、停用了就启用），返回它的编号 */
async function ensureItem(page: Page, def: { name: string }): Promise<number> {
  const list = async () => (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items;
  const old = (await list()).find((i) => i.name === def.name);
  if (!old) await send(page, 'post', '/api/items', def);
  else if (!old.active) await send(page, 'put', `/api/items/${old.id}`, { ...def, active: true });
  return (await list()).find((i) => i.name === def.name)!.id;
}

/** 专用项目、专用技师（上牌）、技师功能与到房核对打开；返回专用项目的编号 */
async function ensureService(page: Page): Promise<number> {
  const itemId = await ensureItem(page, ITEM);
  await allowCategoryInRoomMatrix(page.request, ITEM.category, ['SPA']);
  type AdminTech = { id: number; techNo: string; name: string; gender: string; grade: string; kind: string; allItems?: boolean; active: boolean };
  const admin = await getJson<{ rules: { enabled: boolean }; technicians: AdminTech[] }>(page, '/api/admin/technicians');
  if (!admin.rules.enabled) await send(page, 'put', '/api/admin/technicians/rules', { enabled: true });
  const old = admin.technicians.find((x) => x.techNo === TECH.techNo);
  if (!old) await send(page, 'post', '/api/admin/technicians', { ...TECH, gender: 'female', grade: 'professional', allItems: true });
  // R96 与 frontline-clockroom 共用（那边收尾时停用、改成专业技师）：停用了、等级不对的照这里要的改回来
  else if (!old.active || old.grade !== 'professional' || old.kind !== '' || !old.allItems)
    await send(page, 'put', `/api/admin/technicians/${old.id}`, { name: old.name, gender: old.gender, grade: 'professional', kind: '', allItems: true, active: true });
  const clock = await getJson<{ technicians: { id: number; techNo: string; state: string }[] }>(page, '/api/clockroom');
  const t = clock.technicians.find((c) => c.techNo === TECH.techNo)!;
  if (t.state !== 'on') await send(page, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: 'sign_in' });
  const rules = await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules');
  if (!rules.tagCheck) await send(page, 'put', '/api/admin/room-center-rules', { ...rules, tagCheck: true });
  return itemId;
}

/** 开着、关上到房核对（后台「房态中心规则」） */
async function setTagCheck(page: Page, on: boolean) {
  const rules = await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules');
  if (rules.tagCheck !== on) await send(page, 'put', '/api/admin/room-center-rules', { ...rules, tagCheck: on });
}

/** 这张手牌这次来访的编号 */
const visitOf = async (page: Page, tag: string) => (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === tag)?.visit?.id ?? null;

/** 用例的客人不留在店里：退掉挂的项目、撤销这次来访 */
async function releaseGuest(page: Page, tag: string) {
  const id = await visitOf(page, tag);
  if (!id) return;
  const v = await getJson<{ status: string; lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${id}`);
  if (v.status !== 'open') return;
  for (const l of v.lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收尾' });
  await send(page, 'post', `/api/frontdesk/visits/${id}/cancel`, { reason: 'E2E 收尾' });
}

/** 专用的派对房（空间台账里没有就导入）、水吧档口与专用饮品；上次中断留下的单撤掉、清洁完成。返回空间编号 */
async function ensureParty(page: Page): Promise<number> {
  let ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
  if (!ledger.spaces.some((s) => s.code === PARTY)) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${PARTY},派对房,,E2E 前端线派对房,,E2E 前端线派对房,E2E`].join('\r\n');
    await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-frontline-rooms-party.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
  }
  const spaceId = ledger.spaces.find((s) => s.code === PARTY)!.id;
  let admin = await getJson<DiningAdmin>(page, '/api/admin/dining');
  if (!admin.rules.enabled) await send(page, 'put', '/api/admin/dining/rules', { enabled: true });
  let station = admin.stations.find((s) => s.name.includes('水吧'));
  if (!station) {
    admin = await send<DiningAdmin>(page, 'post', '/api/admin/dining/stations', { name: '水吧' });
    station = admin.stations.find((s) => s.name === '水吧')!;
  }
  await ensureDish(page.request, { ...DRINK, slot: 'water:手作饮料', stationId: station.id });
  // 房间里能点什么：菜品 SKU 表第 2 批起看每道菜的出餐位置「其他包房」（水吧的菜默认能点），「房态点单能点的分类」设置第 3 批 3a 删掉
  let r = await cardBySpace(page, spaceId);
  if (r.usage) await send(page, 'post', `/api/usages/${r.usage.id}/cancel`, { clientKey: randomUUID(), reason: 'E2E：收掉上次留下的' });
  r = await cardBySpace(page, spaceId);
  if (r.status === 'dirty') await send(page, 'post', `/api/room-center/rooms/${spaceId}/cleaned`, { clientKey: randomUUID(), expectedVersion: r.version });
  await passInspect(page, spaceId);
  return spaceId;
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

// 退出登录，占着的房间马上放开（防并发 BK19）：浏览器直接被关掉时要等 45 秒，下一条用例会被问「别处先选了」
test.afterEach(({ page }) => logoutByApi(page));

test.describe('前端线 · 房态（新版）', () => {
  test('原地址能打开：三块都在、F 键是 demo 的键位、没有「旧版」按钮、侧栏「新版」不再列；对不上的有提示；jl 打开安排记录', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    await ensureItem(page, PLAIN_ITEM);
    await page.goto(NEW_URL);
    const desk = page.getByTestId('room-desk');
    await expect(desk).toBeVisible();
    await expect(page.getByTestId('room-main')).toBeVisible();
    if ((page.viewportSize()?.width ?? 1440) >= 1024) {
      await expect(page.getByTestId('room-side')).toBeVisible();
    } else {
      await expect(page.getByTestId('room-side')).toBeHidden();
      await page.getByTestId('room-side-toggle').click();
      await expect(page.getByTestId('room-side')).toBeVisible();
      await page.getByTestId('room-side-close').click();
      await expect(page.getByTestId('room-side')).toBeHidden();
    }
    await expect(desk.locator('input')).toHaveCount(1);
    await expect(page.getByTestId('room-input')).toBeFocused();
    if (!isMobile) {
      const fkeys = page.getByTestId('room-fkeys');
      for (const k of ['F2 加钟 / 选技师', 'F5 上钟 / 下钟', 'F6 退房', 'F9 排候排的技师', 'F12 按状态筛']) await expect(fkeys).toContainText(k);
    }
    await expect(page.getByTestId('room-old')).toHaveCount(0);
    await expect(page.getByTestId('frontline-nav-rooms')).toHaveCount(0);

    await typeEnter(page, 'zzqqx');
    await expect(page.getByText('没有找到「zzqqx」')).toBeVisible();
    // 价目里有、但不是「需要技师的项目」：不只说「没有找到」，说清原因与去处（S2 流程测试 #1）
    await typeEnter(page, PLAIN_ITEM.name);
    await expect(page.getByText(`「${PLAIN_ITEM.name}」是普通项目，这里派不了技师`)).toBeVisible();
    await expect(page.getByText('要派技师，先在后台「技师 → 需要技师的项目」把它勾上')).toBeVisible();
    // 8.3.57（FL4，房4）：jl 打开安排记录（默认今天，第一项看别的营业日：回车 = 前一天），Esc 关掉
    await typeEnter(page, 'jl');
    const records = page.getByRole('group', { name: /^安排记录 · 今天/ });
    await expect(records).toBeVisible();
    await expect(records.getByRole('button', { name: /看别的营业日/ })).toBeVisible();
    await page.keyboard.press('1');
    await expect(page.getByRole('group', { name: /^安排记录 · 看哪一个营业日/ })).toBeVisible();
    await page.keyboard.press('Enter');
    const other = page.getByRole('group', { name: /^安排记录 · 营业日 \d{4}-\d{2}-\d{2}/ });
    await expect(other).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(other).toHaveCount(0);
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expectFits(page);

    // 8.3.23 起旧版删了：/crm/new/rooms 与 -old（书签、站内通知里还有）跳回原地址，查询参数照带
    for (const from of ['/crm/new/rooms', `${NEW_URL}-old`]) {
      await page.goto(`${from}?status=free`);
      await expect(page, from).toHaveURL(new RegExp(`${NEW_URL}\\?status=free$`));
      await expect(page.getByTestId('room-desk')).toBeVisible();
    }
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
      // 店主 2026-12-10：手牌、入场、这次的消费、前台备注合成一块在最上面；刚入场没消费写「0 件」「0 项」，没有备注写「无」
      const guestBlock = order.getByTestId('room-order-guest');
      await expect(guestBlock.getByTestId('room-order-手牌')).toContainText(tag);
      await expect(guestBlock.getByTestId('room-order-入场')).toContainText('在场');
      await expect(guestBlock.getByTestId('room-guest-spend-餐饮娱乐')).toContainText('0 件');
      await expect(guestBlock.getByTestId('room-guest-spend-按摩项目')).toContainText('0 项');
      await expect(guestBlock.getByTestId('room-guest-remark')).toHaveText('无');
      await expect(order).not.toContainText('暂无消费');
      await typeEnter(page, '前端线房态');
      await expect(page.getByTestId('room-ask')).toContainText('选房间');
      await typeEnter(page, ROOM);
      await expect(page.getByTestId('room-order-房间')).toContainText(ROOM);
      await typeEnter(page, `#${TECH.techNo}`);
      await expect(page.getByTestId('room-order-技师')).toContainText(`${TECH.techNo} 号`);
      await expect(page.getByTestId('room-order-技师')).toContainText('点钟');
      // 店主 2026-12-14：开单员写在这一单最下面、选填；没填的记这次登录的系统账号
      await expect(order.locator('ul > li').last()).toHaveAttribute('data-testid', 'room-order-开单员');
      await expect(page.getByTestId('room-order-开单员')).toContainText('没填：记登录账号 linlan');
      await expect(page.getByTestId('room-go')).toContainText(`派钟 · 通知 ${TECH.techNo} 号到 ${ROOM}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('已派钟');
      await expect(page.getByTestId('room-detail')).toContainText('还没到房核对');
      expect((await cardBySpace(page, spaceId)).guests[0]).toMatchObject({ tagCode: tag, sellerNo: 'linlan' });

      // 到房核对：先填错，不开始计时，顶上出异常条，点「已处理」
      await page.keyboard.press('F5');
      await expect(page.getByTestId('room-ask')).toContainText('到房核对');
      await expect(page.getByTestId('room-input')).toHaveValue('');
      await typeEnter(page, 'Z998');
      await expect(page.getByText('手牌号对不上，没有开始计时', { exact: true })).toBeVisible();
      const alerts = page.getByTestId('room-tag-alerts');
      await expect(alerts).toContainText('Z998');
      const alert = (await boardOf(page)).tagAlerts.find((a) => a.enteredTag === 'Z998' && a.expectedTag === tag)!;
      // R-15：异常的房号点了选中那间（只看空闲时这间被挡住，点了放开）
      await page.getByTestId('chip-free').click();
      await expect(page.getByTestId(`room-${ROOM}`)).toHaveCount(0);
      await page.getByTestId(`room-tag-alert-room-${alert.id}`).click();
      await expect(page.getByTestId(`room-${ROOM}`)).toBeVisible();
      await expect(page.getByTestId('chip-free')).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('room-detail').locator('h2')).toContainText(ROOM);
      await page.getByTestId(`room-tag-alert-${alert.id}`).click();
      await expect(page.getByTestId(`room-tag-alert-${alert.id}`)).toHaveCount(0);
      // 再填对：开始计时
      await typeEnter(page, ROOM);
      await page.keyboard.press('F5');
      await typeEnter(page, tag);
      await expect(page.getByTestId('room-recent')).toContainText('到房核对通过，开始计时');
      await expect(page.getByTestId('room-detail')).toContainText(/剩 \d+ 分钟/);

      // 下钟（没到钟的先问一句）、退房（再确认一次）、清洁完成（先待查的再查房完成）
      await page.keyboard.press('F5');
      await confirmEarlyFinish(page, 'room-ask');
      await expect(page.getByTestId('room-detail')).toContainText('已下钟');
      await page.keyboard.press('F6');
      await expect(page.getByTestId('room-ask')).toContainText(`退房 · ${ROOM}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-detail-status')).toHaveText('待清');
      await enterClean(page);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await clearRoom(page, spaceId);
    }
  });
});

type ClockView = { technicians: { id: number; techNo: string; name: string }[]; sessions: { id: number; visitId: number; status: string }[] };

test.describe('前端线 · 房态（新版）· 没有房间的钟（QM13）', () => {
  test('派的时候没选房间的钟列在房间卡片上方：不选房间上钟；wf 选房间以后在那间房里 F5 下钟、清洁完成', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会派钟、上钟，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureRoom(page);
    const itemId = await ensureService(page);
    await clearRoom(page, spaceId);
    const tag = await checkin(page, 'E2E 前端线没房间');
    const visitId = (await visitOf(page, tag))!;
    const clockOf = () => getJson<ClockView>(page, '/api/clockroom');
    const sessionOf = async () => (await clockOf()).sessions.find((s) => s.visitId === visitId) ?? null;
    // R96 与 frontline-clockroom 共用，那边会改名字：名字照看板上的
    const { id: techId, name: techName } = (await clockOf()).technicians.find((t) => t.techNo === TECH.techNo)!;
    // 收银台加项目带技师、钟房派钟时没选房间（不带 spaceId）
    await send(page, 'post', '/api/clockroom/dispatch', {
      clientKey: randomUUID(),
      visitId,
      itemId,
      quantity: 1,
      technicianId: techId,
      callType: 'designated',
      startNow: false,
      expectedTotal: ITEM.price,
    });
    const id = (await sessionOf())!.id;
    try {
      await page.goto(NEW_URL);
      const row = page.getByTestId(`room-loose-${id}`);
      await expect(row).toContainText(`手牌 ${tag} · ${TECH.techNo} 号 ${techName} · ${ITEM.name}`);
      await expect(row).toContainText('还没上钟');
      // 不选房间直接上钟
      await page.getByTestId(`room-loose-clock-${id}`).click();
      const recent = page.getByTestId('room-recent');
      await expect(recent).toContainText(`${TECH.techNo} 号 ${techName}上钟，开始计时`);
      await expect(row).toContainText(/剩 \d+ 分钟/);
      await expect(page.getByTestId(`room-loose-clock-${id}`)).toHaveText('下钟');
      expect((await sessionOf())!.status).toBe('serving');

      // 输 wf：库里还有别的没房间的钟时先问哪一个（敲手牌号选这一个），再选「选房间」、敲房号
      await page.getByTestId('room-input').focus();
      await typeEnter(page, 'wf');
      const ask = page.getByTestId('room-ask');
      await expect(ask).toContainText('没有房间的钟');
      if ((await ask.textContent())?.includes('哪一个钟')) await typeEnter(page, tag);
      await expect(ask).toContainText(`没有房间的钟 · ${TECH.techNo} 号`);
      await expect(ask).toContainText('选房间');
      await page.keyboard.press('1');
      await expect(ask).toContainText(`选房间 · ${TECH.techNo} 号`);
      await typeEnter(page, ROOM);
      await expect(recent).toContainText(`的钟排进 ${ROOM}`);
      await expect(row).toHaveCount(0);
      await expect(page.getByTestId('room-detail').locator('h2')).toContainText(ROOM);
      await expect(page.getByTestId('room-detail')).toContainText(/剩 \d+ 分钟/);
      expect((await cardBySpace(page, spaceId)).guests.flatMap((g) => g.sessions).map((s) => s.id)).toEqual([id]);

      // 排进房间以后就是那间房里的钟：F5 下钟，房间待清，回车清洁完成
      await page.keyboard.press('F5');
      await confirmEarlyFinish(page, 'room-ask');
      await expect(recent).toContainText(`${TECH.techNo} 号 ${techName}下钟`);
      await expect(page.getByTestId('room-detail-status')).toHaveText('待清');
      await enterClean(page);
      expect(await sessionOf()).toBeNull();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      const left = await sessionOf();
      if (left?.status === 'serving') await send(page, 'post', `/api/clockroom/sessions/${left.id}/finish`);
      if (left?.status === 'waiting') await send(page, 'post', `/api/clockroom/sessions/${left.id}/void`, { reason: 'E2E：收掉没房间的钟' });
      await clearRoom(page, spaceId);
      await releaseGuest(page, tag);
    }
  });
});

test.describe('前端线 · 房态（新版）· 补单不填手工单号（8.3.43）', () => {
  test('选中技师房输 bd：手牌 → 项目 → 技师 → 点钟 → 0 分钟前 → 手工单号空着回车 → 备注空着回车，补上；房间历史写「没填手工单号」', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会挂账，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureRoom(page);
    await ensureService(page);
    await clearRoom(page, spaceId);
    const tag = await checkin(page, 'E2E 前端线补单');
    try {
      await page.goto(NEW_URL);
      await page.getByTestId(`room-${ROOM}`).click();
      await expect(page.getByTestId('room-detail').locator('h2')).toContainText(ROOM);
      await page.getByTestId('room-input').focus();
      await typeEnter(page, 'bd');
      const ask = page.getByTestId('room-ask');
      await expect(ask).toContainText('补的是哪张手牌');
      await typeEnter(page, tag);
      await expect(ask).toContainText('做的什么项目');
      await typeEnter(page, '前端线房态');
      if ((await ask.textContent())?.includes('选项目')) await page.keyboard.press('1');
      await expect(ask).toContainText('哪位技师做的');
      await typeEnter(page, TECH.techNo);
      await expect(ask).toContainText('轮钟还是点钟');
      await page.keyboard.press('2');
      await expect(ask).toContainText('实际几点开始的');
      // 客人刚入场：开始时间不能比入场早，记「0 分钟前」
      await typeEnter(page, '0');
      await expect(ask).toContainText('手工单号');
      await expect(ask).toContainText('没有纸质单直接回车');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('备注');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText(`已补单：手牌 ${tag}`);
      // 补单不占房：房间还是空闲；房间历史这一条写自动的单号
      expect((await cardBySpace(page, spaceId)).status).toBe('free');
      const h = await getJson<{ rows: { text: string }[] }>(page, `/api/room-center/rooms/${spaceId}/history`);
      expect(h.rows.some((x) => x.text.includes(`补单 · 手牌 ${tag}`) && /单号 BD-\d{4}-\d{4}（没填手工单号）/.test(x.text))).toBe(true);
    } finally {
      await clearRoom(page, spaceId);
      await releaseGuest(page, tag);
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

      // 平面图（R-17）也认刷卡：快、慢的读卡器各滴一次，都是这张牌的一单，卡号不留在框里；选中的房间不变（不按半截卡号选别的房、别的牌）
      await typeEnter(page, 'pm');
      await expect(page.getByTestId('room-map')).toBeVisible();
      for (const gap of [8, 80]) {
        await swipe(page, CARD.guest, gap);
        await expect(order, `平面图 ${gap} 毫秒`).toContainText(tag);
        await expect(message).toHaveText(`刷到手牌 ${tag}`);
        await expect(input).toHaveValue('');
        await expect(page.getByTestId('room-map')).toBeVisible();
        // 同一单再滴「本次已刷」（Esc 以后 3 秒内再滴同一张也当读卡器报了两遍，所以先在这一单里滴一次）
        await swipe(page, CARD.guest);
        await expect(message).toHaveText(`${tag} 本次已刷`);
        await page.keyboard.press('Escape');
        await expect(order).toHaveCount(0);
        await expect(page.getByTestId('room-detail').locator('h2')).toContainText(ROOM);
      }
      await typeEnter(page, 'pm');
      await expect(page.getByTestId('room-grid')).toBeVisible();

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

      // 敲项目：选中的这间空房就是这一单的房间（CRM 房态 P01 需求 5）；F8 自动排房问房间（不是问手牌），
      // 推荐的房号先填在框里：滴卡不读，框里还是推荐的房号、没有卡号
      await typeEnter(page, '前端线房态');
      await expect(page.getByTestId('room-order-房间')).toContainText(ROOM);
      await page.keyboard.press('F8');
      await expect(page.getByTestId('room-ask')).toContainText('选房间');
      await expect(input).toHaveValue(ROOM);
      await swipe(page, CARD.guest);
      await expect(message).toContainText('刷卡没有读');
      await expect(input).toHaveValue(ROOM);
      await expect(page.getByTestId('room-ask')).toContainText('选房间');
      // 以 1 开头的卡号、慢的读卡器（字间隔 80 毫秒，刚好在认得出的范围里）：数字键不会把第 1 项按下去
      await swipe(page, '1357924680', 80);
      await expect(input).toHaveValue(ROOM);
      await page.waitForTimeout(400);
      await expect(page.getByTestId('room-ask')).toContainText('选房间');
      // 第一位后停顿，焦点起初在输入框外。慢刷仍须留在选房，不留下卡号。
      await input.evaluate((el: HTMLInputElement) => el.blur());
      await swipe(page, '1357924680', 60, {
        gapMs: 180,
        beforeSecondKey: () => expect(page.getByTestId('room-ask')).toContainText('选房间'),
      });
      await expect(input).toHaveValue(ROOM);
      await expect(page.getByTestId('room-ask')).toContainText('选房间');

      // 这次人为选择推荐的专用房间，完整流程用例另测直接输入房号。
      // 「确定」也是按钮、排在选项前面，不数进去：别的用例留下几间房时会按成另一间
      const options = page.getByTestId('room-ask').locator('button:not([data-testid="ask-confirm"])');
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
      await releaseGuest(page, tag);
    }
  });

  // 内测复盘（2027-01-01）：查客人快慢不一，先敲的那张后回来，盖掉了已经开着的那一单
  /** 压住查这张牌的那一次；release 放开、等页面收到回话 */
  async function holdGuest(page: Page, tag: string) {
    let open!: () => void;
    const gate = new Promise<void>((done) => (open = done));
    const on = (u: URL) => u.pathname === '/api/room-center/guest' && u.searchParams.get('tag') === tag;
    const asked = page.waitForRequest((r) => on(new URL(r.url())));
    const back = page.waitForResponse((r) => on(new URL(r.url())));
    await page.route(on, async (route) => {
      await gate;
      await route.continue();
    });
    return {
      asked,
      release: async () => {
        open();
        await (await back).finished();
        await page.waitForTimeout(300);
      },
    };
  }

  test('敲了甲的牌号还没查回来就刷了乙的手牌：后回来的甲不盖掉乙这一单', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    const [a, b] = [await checkin(page, 'E2E 先敲后到 甲'), await checkin(page, 'E2E 先敲后到 乙')];
    const who = page.getByTestId('room-order').getByTestId('room-order-手牌');
    try {
      await bindCard(page, (await poolOf(page)).find((x) => x.code === b)!.id, CARD.guest);
      await page.goto(NEW_URL);
      await expect(page.getByTestId('room-grid')).toBeVisible();
      const late = await holdGuest(page, a);
      await typeEnter(page, a);
      await late.asked;
      await swipe(page, CARD.guest);
      await expect(who).toContainText(b);
      await late.release();
      expect(await who.textContent()).toContain(b);
      await expect(page.getByText(`正在给手牌 ${b} 安排`).first()).toBeVisible();
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await unbindAll(page);
      await releaseGuest(page, a);
      await releaseGuest(page, b);
    }
  });

  test('排队等房点「安排」，还在查那位客人时先开了乙的一单：查回来不盖掉乙这一单', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会发牌，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureRoom(page);
    const itemId = await ensureService(page);
    const [a, b] = [await checkin(page, 'E2E 排队安排 甲'), await checkin(page, 'E2E 排队安排 乙')];
    const who = page.getByTestId('room-order').getByTestId('room-order-手牌');
    const at = new Date().toISOString();
    // 看板上放一位留到这间房的甲（不真的排队），地址带着排队等房那一页「安排」跳过来的参数
    const wait = {
      id: 990001,
      position: 1,
      visitId: await visitOf(page, a),
      tagCode: a,
      guest: 'E2E',
      itemId,
      itemName: ITEM.name,
      tier: null,
      status: 'held',
      heldSpaceId: spaceId,
      heldAt: at,
      createdAt: at,
    };
    try {
      await page.route(
        (u) => u.pathname === '/api/room-center',
        async (route) => {
          const response = await route.fetch();
          await route.fulfill({ response, json: { ...((await response.json()) as RoomCenterBoard), waits: [wait] } });
        },
      );
      const late = await holdGuest(page, a);
      await page.goto(`${NEW_URL}?arrangeWait=${wait.id}`);
      await late.asked;
      await expect(page.getByTestId('room-grid')).toBeVisible();
      await typeEnter(page, b);
      await expect(who).toContainText(b);
      await late.release();
      expect(await who.textContent()).toContain(b);
      await expect(page.getByText(`正在给手牌 ${b} 安排`).first()).toBeVisible();
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await releaseGuest(page, a);
      await releaseGuest(page, b);
    }
  });
});

// 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 62 节，PENDING_DECISIONS DV8、DV9）：「项目安排也要改可以支持刷手牌，光标在哪列就填入哪列」。
// 拦的是：项目安排的手牌框只认牌号，刷进去的芯片号报「牌号格式不正确」；光标在第 2 位却填进第 1 位；芯片号留在技师框里；
// 光标不在哪一位时把已经填好的那一位换掉。只查客人、不出单。
test.describe('前端线 · 项目安排 · 刷手牌', () => {
  test.setTimeout(120_000);
  // 这条用例专用的芯片号，走完解绑。读卡器一次滴卡报两遍的 3 秒防重（deskCard 的 SWIPE_RECENT_MS）里同一张再刷是「本次已刷」：
  // 每一步刷的卡都是 3 秒内没被收下过的（c 先手敲芯片号放进第 3 位，不经过刷卡），不靠等
  const CARD = { a: 'E2EC3A001', b: 'E2EC3A002', c: 'E2EC3A003', d: 'E2EC3A004', unbound: 'E2EC3A009' } as const;
  const poolOf = (page: Page) => getJson<{ id: number; code: string; cardUid: string | null }[]>(page, '/api/frontdesk/tags');
  const bindCard = async (page: Page, id: number, cardUid: string | null) => {
    const res = await page.request.put(`/api/frontdesk/tags/${id}/card`, { data: { cardUid } });
    expect(res.ok(), `绑卡 ${id} ${cardUid} → ${res.status()} ${await res.text()}`).toBe(true);
  };
  const unbindAll = async (page: Page) => {
    for (const t of (await poolOf(page)).filter((x) => x.cardUid && Object.values(CARD).includes(x.cardUid as (typeof CARD)[keyof typeof CARD]))) await bindCard(page, t.id, null);
  };

  test('光标在哪一位就填哪一位（技师框里也算）；光标不在哪一位时填第一位空着的；没绑的卡写原因、不动已查到的客人；手敲芯片号回车照样查到；已在别的一位不填；换牌写出来；开着窗口时不读；焦点在按钮上不算光标', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记客人、绑卡，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    await unbindAll(page);
    const tagA = await checkin(page, 'E2E 项目安排刷卡 甲');
    const tagB = await checkin(page, 'E2E 项目安排刷卡 乙');
    const tagC = await checkin(page, 'E2E 项目安排刷卡 丙');
    const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
    const pool = await poolOf(page);
    // d 绑在一张没发出去的空牌上：只看填进哪一位（查客人写「没有在店客人」），不用再登记一位
    const tagD = board.tags.find((t) => t.kind === 'normal' && t.active && !t.locked && !t.visit && !pool.find((x) => x.code === t.code)?.cardUid)?.code;
    test.skip(!tagD, '库里此刻挑不出一张没绑卡的空牌');
    const idOf = (code: string) => pool.find((x) => x.code === code)!.id;
    try {
      await bindCard(page, idOf(tagA), CARD.a);
      await bindCard(page, idOf(tagB), CARD.b);
      await bindCard(page, idOf(tagC), CARD.c);
      await bindCard(page, idOf(tagD!), CARD.d);
      await page.goto('/crm/room-arrange');
      await expect(page.getByTestId('arrange-columns')).toBeVisible();
      const tag = (n: number) => page.getByTestId(`arrange-tag-${n}`);
      const guest = (n: number) => page.getByTestId(`arrange-guest-${n}`);

      // ① 光标在第 2 位的技师框：填第 2 位，第 1 位还空着；芯片号不留在技师框里
      await page.getByTestId('arrange-tech-2').click();
      await swipe(page, CARD.a);
      await expect(tag(2)).toHaveValue(tagA);
      await expect(guest(2)).toContainText('E2E 项目安排刷卡 甲');
      await expect(page.getByText(`第 2 位：手牌 ${tagA}`)).toBeVisible();
      await expect(page.getByTestId('arrange-tech-2')).toHaveValue('');
      await expect(tag(1)).toHaveValue('');

      // ② 光标不在哪一位里（点了标题），慢的读卡器（字间隔 80 毫秒）：刚点过的第 2 位已经有手牌，不换它，填第一位空着的第 1 位
      await page.getByRole('heading', { name: '项目安排', exact: true }).click();
      await swipe(page, CARD.b, 80);
      await expect(tag(1)).toHaveValue(tagB);
      await expect(guest(1)).toContainText('E2E 项目安排刷卡 乙');
      await expect(tag(2)).toHaveValue(tagA);

      // ③ 光标在第 2 位的手牌框，刷一张没绑的卡：写原因；读卡器打进框的头几个字恢复掉，已经查到的客人还在
      await tag(2).click();
      await swipe(page, CARD.unbound);
      await expect(page.getByText('这张卡没绑手牌').first()).toBeVisible();
      await expect(tag(2)).toHaveValue(tagA);
      await expect(guest(2)).toContainText('E2E 项目安排刷卡 甲');

      // ④ 加一位，在它的手牌框里按人手的速度敲芯片号（不认作刷卡）回车：按芯片号查到手牌、带出客人
      await page.getByTestId('arrange-add').click();
      await tag(3).click();
      await page.keyboard.type(CARD.c, { delay: 150 });
      await expect(tag(3)).toHaveValue(CARD.c);
      await page.keyboard.press('Enter');
      await expect(tag(3)).toHaveValue(tagC);
      await expect(guest(3)).toContainText('E2E 项目安排刷卡 丙');

      // ⑤ 光标在第 1 位，刷第 3 位的那张：不填，说在第 3 位
      await tag(1).click();
      await swipe(page, CARD.c);
      await expect(page.getByText(`手牌 ${tagC} 已经在第 3 位`)).toBeVisible();
      await expect(tag(1)).toHaveValue(tagB);

      // ⑥ 删掉第 3 位，光标在第 1 位再刷那张：第 1 位换成它，写出换了
      await page.getByTestId('arrange-del-3').click();
      await tag(1).click();
      await swipe(page, CARD.c);
      await expect(tag(1)).toHaveValue(tagC);
      await expect(guest(1)).toContainText('E2E 项目安排刷卡 丙');
      await expect(page.getByText(`第 1 位的手牌 ${tagB} 换成了 ${tagC}`)).toBeVisible();

      // ⑦ 开着「选房间」窗口时刷：不读、提示一句；窗口的搜索框里不留卡号，后面的几位不动
      await page.getByTestId('arrange-room-1').click();
      await page.getByTestId('arrange-room-search').click();
      await swipe(page, CARD.d);
      await expect(page.getByText('刷卡没有读').first()).toBeVisible();
      await expect(page.getByTestId('arrange-room-search')).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(tag(1)).toHaveValue(tagC);
      await expect(tag(2)).toHaveValue(tagA);

      // ⑧ 焦点在第 1 位的「房间」按钮上（iPad 上选完房间，窗口把焦点还给这个按钮；按钮不是能敲字的框，不算光标）：
      // 刷新的一张不换掉第 1 位，两位都有手牌就加一位填上（这张是空牌，第 3 位写没有在店客人）
      await page.getByTestId('arrange-room-1').focus();
      await expect(page.getByTestId('arrange-room-1')).toBeFocused();
      await swipe(page, CARD.d);
      await expect(tag(3)).toHaveValue(tagD!);
      await expect(guest(3)).toContainText('没有在店客人');
      await expect(tag(1)).toHaveValue(tagC);
      // 一单都没出
      await expect(page.getByTestId('arrange-done')).toHaveCount(0);
    } finally {
      await unbindAll(page);
      await releaseGuest(page, tagA);
      await releaseGuest(page, tagB);
      await releaseGuest(page, tagC);
    }
  });
});

test.describe('前端线 · 房态（新版）· 8.3.23 换到原地址之前补的', () => {
  test.setTimeout(150_000);

  test('F6 开始时间、F2 加钟只能加原项目并问过夜、客人的前台备注与登记备注、候排补排时敲 #工号点钟', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟、加钟，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureRoom(page);
    const itemId = await ensureService(page);
    // 「现在开始」「已经开始了」只在没开到房核对时能选：这条用例里先关掉，走完恢复
    await setTagCheck(page, false);
    await clearRoom(page, spaceId);
    const tag = await checkin(page, 'E2E 前端线房态补');
    try {
      await send(page, 'post', `/api/frontdesk/visits/${await visitOf(page, tag)}/remarks`, { clientKey: randomUUID(), scope: 'single', note: 'E2E 前端线：力度轻' });
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${ROOM}`)).toBeVisible();
      const ask = page.getByTestId('room-ask');
      const recent = page.getByTestId('room-recent');
      // R-2：这一单里看得到客人的前台备注（店主 2026-12-10 起写在最上面客人信息块的「备注」一行，偏好那一条不再重复写备注）
      await typeEnter(page, tag);
      const order = page.getByTestId('room-order');
      await expect(order.getByTestId('room-order-guest').getByTestId('room-guest-remark')).toContainText('E2E 前端线：力度轻');
      await expect(order.getByText('E2E 前端线：力度轻')).toHaveCount(1);
      await typeEnter(page, '前端线房态');
      await expect(ask).toContainText('选房间');
      await typeEnter(page, ROOM);
      await typeEnter(page, `#${TECH.techNo}`);
      const startRow = page.getByTestId('room-order-开始');
      await expect(startRow).toContainText('稍后上钟');

      // R-3：F6「已经开始了 · 5 分钟前」带着开始时刻提交；客人刚入场，柚子核对「比入场还早」拒绝（开始时刻送到了）
      await page.keyboard.press('F6');
      await expect(ask).toContainText('开始时间');
      // 数字键选项先等一下（读卡器打的头一个字不能把选项按下去）：等下一句问出来再按下一个数字
      await page.keyboard.press('3');
      await expect(ask).toContainText('已经开始了 · 几分钟前');
      await page.keyboard.press('1');
      await expect(startRow).toContainText('5 分钟前');
      await page.keyboard.press('Enter');
      await expect(order).toContainText('开始时间比这位客人入场还早');
      // F6「现在开始」：派钟同时开始计时，不用再按 F5
      await page.keyboard.press('F6');
      await expect(ask).toContainText('开始时间');
      await page.keyboard.press('2');
      await expect(startRow).toContainText('现在开始');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('已经开始计时');
      const detail = page.getByTestId('room-detail');
      await expect(detail).toContainText(/剩 \d+ 分钟/);
      await expect(page.getByTestId(`room-detail-guest-${tag}`).getByTestId('guest-notes')).toContainText('E2E 前端线：力度轻');

      // R-4：F2 加钟只能加客人正在做的项目（店主 2026-12-15 做法二，取代 8.3.23 敲别的项目名换项目加钟）：敲别的项目名拦下、指去 F3，什么都没挂
      await page.keyboard.press('F2');
      await expect(ask).toContainText(`只能加「${ITEM.name}」`);
      await expect(ask).toContainText('F3 加项目');
      await typeEnter(page, '刮痧');
      await expect(page.locator('[aria-live="polite"]').getByText(`加钟只能加客人正在做的「${ITEM.name}」`)).toBeVisible();
      expect((await cardBySpace(page, spaceId)).guests.find((x) => x.tagCode === tag)!.amount).toBe(ITEM.price);
      // 60 分钟、没标钟型 = 单钟，只有整个加一样：回车加上；SPA 房问过不过夜，选「改成过夜」
      await page.keyboard.press('F2');
      await expect(ask).toContainText('单钟项目只能整个加');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('过不过夜');
      await page.keyboard.press('2');
      await expect(recent).toContainText(`手牌 ${tag} 加钟：${ITEM.name}`);
      await expect(recent).toContainText('记为过夜');
      const g = (await cardBySpace(page, spaceId)).guests.find((x) => x.tagCode === tag)!;
      expect(g.overnight).toBe(true);
      expect(g.amount).toBe(ITEM.price * 2);
      await expect(detail).toContainText('· 过夜');

      // 下钟、退房、清洁完成（先待查的再查房完成）
      await page.keyboard.press('F5');
      await confirmEarlyFinish(page, 'room-ask');
      await expect(detail).toContainText('已下钟');
      await page.keyboard.press('F6');
      await expect(ask).toContainText(`退房 · ${ROOM}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-detail-status')).toHaveText('待清');
      await enterClean(page);

      // R-5：候排（接口先开房、暂不指定技师，带登记备注）→ 详情写备注 → 回车排技师，敲 #工号 = 点钟
      const seller = await getJson<RoomSellerLookup>(page, '/api/room-center/seller?no=linlan');
      await send(page, 'post', `/api/room-center/rooms/${spaceId}/register`, {
        clientKey: randomUUID(),
        tagCode: tag,
        itemId,
        callType: 'rotation',
        awaitTech: true,
        sellerNo: seller.no,
        note: 'E2E 候排备注',
        start: 'later',
        expectedTotal: ITEM.price,
      });
      // 页面先拿到没有这位技师的名单，外机刚刚签到，回车就能排，不用等下一轮刷新。
      const tech = (await getJson<ClockView>(page, '/api/clockroom')).technicians.find((t) => t.techNo === TECH.techNo)!;
      await send(page, 'post', `/api/clockroom/technicians/${tech.id}/state`, { action: 'sign_out' });
      const loaded = page.waitForResponse('**/api/clockroom');
      await page.reload();
      await (await loaded).finished();
      await expect(page.getByTestId(`room-${ROOM}`)).toBeVisible();
      await typeEnter(page, ROOM);
      await expect(page.getByTestId(`room-detail-guest-${tag}`)).toContainText('备注：E2E 候排备注');
      await expect(page.getByTestId('room-detail-await')).toBeVisible();
      await send(page, 'post', `/api/clockroom/technicians/${tech.id}/state`, { action: 'sign_in' });
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('排技师');
      await expect(ask).toContainText('轮钟');
      await typeEnter(page, `#${TECH.techNo}`);
      await expect(recent).toContainText(`已排技师：${TECH.techNo} 号`);
      await expect(recent).toContainText('点钟');
      const after = (await cardBySpace(page, spaceId)).guests.find((x) => x.tagCode === tag)!;
      expect(after.pending).toBeNull();
      expect(after.sessions.some((s) => s.callType === 'designated' && s.techNo === TECH.techNo)).toBe(true);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await setTagCheck(page, true);
      await clearRoom(page, spaceId);
      await releaseGuest(page, tag);
    }
  });

  test('派对房开单填人数、备注；点单弹出点选窗口写每样备注与整单备注；dj 点单记录、cd 逐行撤单；cf 撤单', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开单、点单、撤单，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureParty(page);
    const card = await cardBySpace(page, spaceId);
    expect(card.status, `${PARTY} 收拾好了`).toBe('free');
    test.skip(!card.orderOutlets.includes('water'), `${PARTY} 这一类房间没开水吧点单`);
    const tag = await checkin(page, 'E2E 前端线派对房');
    try {
      // CRM 房态 P02 需求 11 起派对房归「休闲娱乐」；第二份文档需求 3 起休闲娱乐的房间是另一页（侧栏「休闲娱乐」→ 房间）
      await page.goto('/crm/leisure/rooms');
      await expect(page.getByTestId('room-desk-title')).toHaveText('休闲娱乐');
      await expect(page.getByTestId(`room-${PARTY}`)).toBeVisible();
      const ask = page.getByTestId('room-ask');
      const recent = page.getByTestId('room-recent');
      // R-6：空闲的派对房开房。店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 71 节）：跟客房一样右栏有「开房」按钮，点它与回车同一个；
      // 12-21（第 76 节）起右栏变成「开房登记」：刷手牌 → 人数 → 主手牌（回车 = 第一位）→ 备注，没填齐「开房」灰着、写还差什么
      await typeEnter(page, PARTY);
      await expect(page.getByTestId('room-detail').locator('h2')).toContainText(PARTY);
      await expect(page.getByTestId('room-primary')).toContainText('开房');
      await expect(page.getByTestId('room-techs')).toBeVisible();
      await page.getByTestId('room-primary').click();
      const reg = page.getByTestId('open-reg');
      await expect(reg).toContainText('开房登记');
      await expect(reg).toContainText(PARTY);
      // 店主 12-21：开房登记时不列技师牌（安排康美项目才有）；人数框旁边平时不写「1 到 99 位」，少了、超了才提醒
      await expect(page.getByTestId('room-techs')).toHaveCount(0);
      await expect(page.getByTestId('open-reg-guests-note')).toHaveCount(0);
      await expect(page.getByTestId('open-reg-go')).toBeDisabled();
      await expect(page.getByTestId('open-reg-missing')).toContainText('还差：客人手牌、人数、主手牌');
      await page.getByTestId('open-reg-tag').fill(tag);
      await page.getByTestId('open-reg-tag').press('Enter');
      await expect(page.getByTestId(`open-reg-row-${tag}`)).toBeVisible();
      await page.getByTestId('open-reg-tag').press('Enter');
      await expect(page.getByTestId('open-reg-guests')).toBeFocused();
      await page.keyboard.type('2');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId(`open-reg-primary-${tag}`)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('open-reg-missing')).toContainText(`主手牌 ${tag} · 2 人`);
      await page.getByTestId('open-reg-note').fill('E2E生日会');
      await expect(page.getByTestId('open-reg-go')).toBeEnabled();
      await page.getByTestId('open-reg-go').click();
      await expect(recent).toContainText(`主手牌 ${tag} · 2 位`);
      await expect(reg).toHaveCount(0);
      await expect(page.getByTestId('room-techs')).toBeVisible();
      const usage = page.getByTestId('room-detail-usage');
      await expect(usage).toContainText('2 人');
      await expect(usage).toContainText('备注：E2E生日会');
      // 房内登记名单：主手牌第一位、挂房费；能刷手牌加登记
      await expect(page.getByTestId(`room-roster-${tag}`)).toContainText('主手牌');
      await expect(page.getByTestId('room-roster-join')).toBeVisible();
      // 第 71 节：开着的轰趴房「安排康美项目」「点单」提到「操作」上面做成两个大按钮，「操作」里不再重复；开着的不再有「开房」
      await expect(page.getByTestId('room-lead-F8')).toContainText('安排康美项目');
      await expect(page.getByTestId('room-lead-dd')).toContainText('点单');
      await expect(page.getByTestId('room-acts').getByTestId('room-act-dd')).toHaveCount(0);
      // 第 76 节：「安排康美项目」右栏直接列出房里登记的客人（主手牌第一行），按数字键或点一下选人，不用再刷卡；Esc 返回
      await page.getByTestId('room-lead-F8').click();
      const pick = page.getByTestId('arrange-pick');
      await expect(pick).toContainText('房里登记的客人 1 位');
      await expect(page.getByTestId(`arrange-pick-${tag}`)).toContainText('主手牌');
      await page.keyboard.press('Escape');
      await expect(pick).toHaveCount(0);
      // 开着的不再有「开房」；店主 2026-12-20（第 75 节）起右栏主按钮是「登记客人 / 主手牌」（与回车同一个：登记客人、换主手牌、移出）
      await expect(page.getByTestId('room-primary')).toContainText('登记客人 / 主手牌');

      // R-1：dd 点水吧（店主 2026-12-15 起弹出点选窗口，roomCartPicker.tsx）：电脑上照旧能敲名字跟数量回车加；点格子加一份、± 改数量；
      // 写这一样的备注、整单备注，点「下单」
      await typeEnter(page, 'dd');
      const picker = page.getByTestId('cart-picker');
      await expect(ask.getByText('点哪一处').or(picker)).toBeVisible();
      if ((await ask.getByText('点哪一处').count()) > 0) {
        const labels = await ask.getByRole('button').allTextContents();
        await page.keyboard.press(String(labels.findIndex((l) => l.includes('水吧')) + 1));
      }
      await expect(picker).toBeVisible();
      await expect(page.getByTestId('cart-search')).toBeFocused();
      await page.getByTestId('cart-search').fill('前端线柠檬茶 2');
      await page.getByTestId('cart-search').press('Enter');
      const line = picker.getByTestId(/^cart-line-/);
      await expect(line).toHaveCount(1);
      await expect(line).toContainText(DRINK.name);
      const qty = picker.getByTestId(/^cart-qty-/);
      await expect(qty).toHaveValue('2');
      await picker
        .getByTestId(/^cart-pick-/)
        .filter({ hasText: DRINK.name })
        .click();
      await expect(qty).toHaveValue('3');
      await picker.getByTestId(/^cart-minus-/).click();
      await expect(qty).toHaveValue('2');
      // 数量框能直接改（components/QtyInput）：改成 4 合计跟着变，再改回 2
      await qty.fill('4');
      await expect(page.getByTestId('cart-total')).toContainText('4 份');
      await qty.fill('2');
      await picker.getByTestId(/^cart-note-/).fill('少冰');
      await page.getByTestId('cart-order-note').fill('E2E整单');
      await expect(page.getByTestId('cart-total')).toContainText('2 份');
      // 防并发 BK17：被拒绝的那一单（窗口一确认就关了）再点的时候放回来，份数、备注都在；顶上列着没加上的单
      const orders = `**/api/room-center/rooms/${card.key}/orders`;
      await page.route(orders, (route) =>
        route.request().method() === 'POST' ? route.fulfill({ status: 409, json: { error: { code: 'PRICE_CHANGED', message: 'E2E：价格刚变了' } } }) : route.continue(),
      );
      await page.getByTestId('cart-confirm').click();
      await expect(picker).toHaveCount(0);
      await expect(page.getByTestId('unplaced-row')).toContainText('E2E：价格刚变了');
      await page.unroute(orders);
      await page.getByTestId('unplaced-open').click();
      await expect(page.getByTestId('room-detail-status')).toBeVisible();
      await typeEnter(page, 'dd');
      await expect(ask.getByText('点哪一处').or(picker)).toBeVisible();
      if ((await ask.getByText('点哪一处').count()) > 0) {
        const labels = await ask.getByRole('button').allTextContents();
        await page.keyboard.press(String(labels.findIndex((l) => l.includes('水吧')) + 1));
      }
      await expect(page.getByTestId('cart-again')).toBeVisible();
      await expect(qty).toHaveValue('2');
      await expect(picker.getByTestId(/^cart-note-/)).toHaveValue('少冰');
      await expect(page.getByTestId('cart-order-note')).toHaveValue('E2E整单');
      await page.getByTestId('cart-confirm').click();
      await expect(picker).toHaveCount(0);
      await expect(page.getByTestId('unplaced-banner')).toHaveCount(0);
      await expect(recent).toContainText('已下单');
      const placed = (await getJson<RoomOrderHistory>(page, `/api/room-center/rooms/${card.key}/orders`)).orders[0]!;
      expect(placed.tagCode).toBe(tag);
      expect(placed.note).toBe('E2E整单');
      // 水吧的饮品一杯记一行（一杯一张贴纸、撤哪杯撤哪杯；需求方 2026-11-30 第 3 条，试营业前排查 2026-12-31 起房态点单也一样）
      expect(placed.lines.map((l) => [l.name, l.quantity, l.note])).toEqual([
        [DRINK.name, 1, '少冰'],
        [DRINK.name, 1, '少冰'],
      ]);

      // R-7：dj 点单记录（写着备注）；cd 撤这一行（要原因），记录里写已退
      await typeEnter(page, 'dj');
      const box = page.getByTestId('room-orders-box');
      await expect(box).toContainText('整单备注：E2E整单');
      await expect(box).toContainText('（少冰）');
      for (const l of placed.lines) await expect(box.getByTestId(`room-orders-void-${l.lineId}`)).toBeVisible();
      // 两杯两行：先问撤哪一样；剩最后一行就不用再问
      await typeEnter(page, 'cd');
      await expect(ask).toContainText('撤哪一样？');
      await page.keyboard.press('1');
      await expect(ask).toContainText(`撤点单 · ${DRINK.name} × 1`);
      await typeEnter(page, 'E2E撤单');
      await expect(recent).toContainText(`已撤单：${DRINK.name} × 1`);
      await expect(box).toContainText('已退：E2E撤单');
      await expect(box.getByTestId(/^room-orders-void-/)).toHaveCount(1);
      await typeEnter(page, 'cd');
      await expect(ask).toContainText(`撤点单 · ${DRINK.name} × 1`);
      await typeEnter(page, 'E2E撤单');
      await expect(box.getByTestId(/^room-orders-void-/)).toHaveCount(0);
      const voided = (await getJson<RoomOrderHistory>(page, `/api/room-center/rooms/${card.key}/orders`)).orders.find((o) => o.id === placed.id)!;
      expect(voided.lines.map((l) => [l.status, l.voidReason])).toEqual([
        ['voided', 'E2E撤单'],
        ['voided', 'E2E撤单'],
      ]);

      // R-6：cf 撤单（要原因）：房间回到空闲
      await typeEnter(page, 'cf');
      await expect(ask).toContainText(`撤单 · ${PARTY}`);
      await typeEnter(page, 'E2E开错了');
      await expect(recent).toContainText('撤单了，回到空闲');
      await expect(page.getByTestId('room-detail-status')).toHaveText('空闲');
      expect((await cardBySpace(page, spaceId)).usage).toBeNull();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      const r = await cardBySpace(page, spaceId);
      if (r.usage) await send(page, 'post', `/api/usages/${r.usage.id}/cancel`, { clientKey: randomUUID(), reason: 'E2E 收尾' });
      await releaseGuest(page, tag);
    }
  });

  /** 用接口开这间派对房：第一张是主手牌，别的一并登记；返回使用单编号 */
  async function openParty(page: Page, spaceId: number, tags: string[]): Promise<number> {
    await send(page, 'post', '/api/usages', { clientKey: randomUUID(), spaceId, tagCode: tags[0], otherTags: tags.slice(1), guests: tags.length, note: '' });
    return (await cardBySpace(page, spaceId)).usage!.id;
  }
  /** 别的机器把主手牌换成这位、把这位移出 */
  const usageGuest = (page: Page, usageId: number, act: 'payer' | 'guests/leave', visitId: number) => send(page, 'post', `/api/usages/${usageId}/${act}`, { clientKey: randomUUID(), visitId });
  async function closeParty(page: Page, spaceId: number, tags: string[]) {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    for (const t of tags) {
      // 点的饮品先退掉：还挂着点单的使用单撤不了
      const id = await visitOf(page, t);
      const v = id ? await getJson<{ lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${id}`) : null;
      for (const l of v?.lines.filter((x) => x.status === 'active') ?? []) await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收尾' });
    }
    const r = await cardBySpace(page, spaceId);
    if (r.usage) await send(page, 'post', `/api/usages/${r.usage.id}/cancel`, { clientKey: randomUUID(), reason: 'E2E 收尾' });
    for (const t of tags) await releaseGuest(page, t);
  }

  // 内测复盘（2027-01-01）：窗口标题写着手牌 A，提交却没带是哪位，服务端挂给了提交那一刻的主手牌 B
  test('房里点水吧：选饮品的窗口开着时别处换了主手牌，照窗口写的那位挂；那位移出了不让下，不挂到别人账上', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开单、点单，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureParty(page);
    const { key, orderOutlets } = await cardBySpace(page, spaceId);
    test.skip(!orderOutlets.includes('water'), `${PARTY} 这一类房间没开水吧点单`);
    const [a, b] = [await checkin(page, 'E2E 派对房点单 甲'), await checkin(page, 'E2E 派对房点单 乙')];
    const ask = page.getByTestId('room-ask');
    const picker = page.getByTestId('cart-picker');
    const ordersOf = async () => (await getJson<RoomOrderHistory>(page, `/api/room-center/rooms/${key}/orders`)).orders;
    /** 输 dd 选水吧，窗口里加一份饮品，停在「下单」之前 */
    const pickDrink = async (tag: string) => {
      await typeEnter(page, 'dd');
      await expect(ask.getByText('点哪一处').or(picker)).toBeVisible();
      if ((await ask.getByText('点哪一处').count()) > 0) {
        const labels = await ask.getByRole('button').allTextContents();
        await page.keyboard.press(String(labels.findIndex((l) => l.includes('水吧')) + 1));
      }
      await expect(page.getByRole('dialog')).toContainText(`手牌 ${tag}`);
      await page.getByTestId('cart-search').fill('前端线柠檬茶');
      await page.getByTestId('cart-search').press('Enter');
      await expect(picker.getByTestId(/^cart-line-/)).toHaveCount(1);
    };
    try {
      const usageId = await openParty(page, spaceId, [a, b]);
      const [va, vb] = [(await visitOf(page, a))!, (await visitOf(page, b))!];
      const before = (await ordersOf()).length;
      await page.goto('/crm/leisure/rooms');
      await expect(page.getByTestId(`room-${PARTY}`)).toBeVisible();
      await typeEnter(page, PARTY);
      await expect(page.getByTestId(`room-roster-${a}`)).toContainText('主手牌');

      await pickDrink(a);
      await usageGuest(page, usageId, 'payer', vb);
      await page.getByTestId('cart-confirm').click();
      await expect(picker).toHaveCount(0);
      await expect.poll(async () => (await ordersOf()).length).toBe(before + 1);
      expect((await ordersOf())[0]!.tagCode, '窗口写的是谁就挂谁').toBe(a);
      await expect(page.getByTestId('room-recent')).toContainText(a);

      // 主手牌是乙：窗口开着时换回甲、把乙移出，下单被拒，一单也没多
      await page.reload();
      await expect(page.getByTestId(`room-${PARTY}`)).toBeVisible();
      await typeEnter(page, PARTY);
      await expect(page.getByTestId(`room-roster-${b}`)).toContainText('主手牌');
      await pickDrink(b);
      await usageGuest(page, usageId, 'payer', va);
      await usageGuest(page, usageId, 'guests/leave', vb);
      await page.getByTestId('cart-confirm').click();
      await expect(page.getByText('里已经没有这位客人了').first()).toBeVisible();
      expect((await ordersOf()).length).toBe(before + 1);
    } finally {
      await closeParty(page, spaceId, [a, b]);
    }
  });

  // 内测复盘（2027-01-01）：名单按第几行记选中，别处换了主手牌名单重排，回车选成了另一位
  test('安排康美项目：名单重排以后选中的还是原来那位；选中的移出了谁也不选，回车提示重新选', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开单，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureParty(page);
    const tags = [await checkin(page, 'E2E 安排选人 甲'), await checkin(page, 'E2E 安排选人 乙'), await checkin(page, 'E2E 安排选人 丙')];
    const [, b, c] = tags as [string, string, string];
    const rowOf = (tag: string) => page.getByTestId(`arrange-pick-${tag}`);
    const picked = page.getByTestId('arrange-pick').locator('li[aria-selected="true"]');
    try {
      const usageId = await openParty(page, spaceId, tags);
      await page.goto('/crm/leisure/rooms');
      await expect(page.getByTestId(`room-${PARTY}`)).toBeVisible();
      await typeEnter(page, PARTY);
      await page.getByTestId('room-lead-F8').click();
      await expect(rowOf(tags[0]!)).toContainText('主手牌');
      await page.keyboard.press('ArrowDown');
      await expect(picked).toContainText(b);
      await usageGuest(page, usageId, 'payer', (await visitOf(page, c))!);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(rowOf(c)).toContainText('主手牌');
      await page.keyboard.press('Enter');
      const order = page.getByTestId('room-order');
      await expect(order.getByTestId('room-order-手牌')).toContainText(b);

      // 选中的那位被移出：没有哪一行选中，回车不替人另选一位；↑ ↓ 选好再按才算
      await page.keyboard.press('Escape');
      await expect(order).toHaveCount(0);
      await page.getByTestId('room-lead-F8').click();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await expect(picked).toContainText(b);
      await usageGuest(page, usageId, 'guests/leave', (await visitOf(page, b))!);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(rowOf(b)).toHaveCount(0);
      await expect(picked).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('arrange-pick-problem')).toContainText('已经不在名单里了');
      await expect(order).toHaveCount(0);
      await page.keyboard.press('ArrowDown');
      await expect(picked).toContainText(tags[0]!);
      await page.keyboard.press('Enter');
      await expect(order.getByTestId('room-order-手牌')).toContainText(tags[0]!);
    } finally {
      await closeParty(page, spaceId, tags);
    }
  });

  // 内测复盘（2027-01-01）：第三张还在查，回车就开了房，这张没登记进去，读卡那一行照样写「登记了手牌」
  test('开房登记：刷上的手牌还在查，回车不开房、写等查完；查完再按，几张都登记进去', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会开单，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureParty(page);
    const tags = [await checkin(page, 'E2E 开房登记 甲'), await checkin(page, 'E2E 开房登记 乙'), await checkin(page, 'E2E 开房登记 丙')];
    const [a, b, c] = tags as [string, string, string];
    const sent: string[][] = [];
    let open!: () => void;
    const gate = new Promise<void>((done) => (open = done));
    try {
      await page.route(
        (u) => u.pathname === '/api/room-center/guest' && u.searchParams.get('tag') === c,
        async (route) => {
          await gate;
          await route.continue();
        },
      );
      page.on('request', (r) => {
        if (r.method() === 'POST' && new URL(r.url()).pathname === `/api/room-center/rooms/${spaceId}/usage`) sent.push((r.postDataJSON() as { otherTags?: string[] }).otherTags ?? []);
      });
      await page.goto('/crm/leisure/rooms');
      await expect(page.getByTestId(`room-${PARTY}`)).toBeVisible();
      await typeEnter(page, PARTY);
      await page.getByTestId('room-primary').click();
      const tagBox = page.getByTestId('open-reg-tag');
      for (const t of [a, b]) {
        await tagBox.fill(t);
        await tagBox.press('Enter');
        await expect(page.getByTestId(`open-reg-row-${t}`)).toBeVisible();
      }
      await page.getByTestId('open-reg-guests').fill('3');
      await page.getByTestId(`open-reg-primary-${a}`).click();
      await expect(page.getByTestId('open-reg-go')).toBeEnabled();
      await tagBox.fill(c);
      await tagBox.press('Enter');
      await expect(page.getByText(`正在查手牌 ${c}`)).toBeVisible();
      await tagBox.press('Enter');
      const problem = page.getByTestId('open-reg-problem');
      await expect.poll(async () => sent.length + (await problem.count())).toBeGreaterThan(0);
      expect(sent, '还在查的那张没登记进去，不能开房').toEqual([]);
      await expect(problem).toContainText('还在查');
      await expect(page.getByTestId('open-reg-go')).toBeDisabled();
      open();
      await expect(page.getByTestId(`open-reg-row-${c}`)).toBeVisible();
      await expect(problem).toHaveCount(0);
      await tagBox.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText(`主手牌 ${a} · 另登记 2 位 · 3 位`);
      expect(sent).toEqual([[b, c]]);
      const people = (await cardBySpace(page, spaceId)).usage!.people!;
      expect(people.map((x) => x.tagCode).sort()).toEqual([...tags].sort());
    } finally {
      open();
      await closeParty(page, spaceId, tags);
    }
  });

  // 店主 2026-12-21（docs/CRM_ROOM_FLOW.md 第 75、76 节）：棋牌房归康美养生，只开房计时。「棋牌房」不在默认的开单即占用业态里，
  // 用例里临时加、用完放回原来的；价格走价格表（起开 1 小时 ¥88），开着换过主手牌的，结束时房费挂新的那位
  test('康美养生的棋牌房：开房登记 → 加登记第二张手牌 → 设为主手牌 → 移出原来那位 → F6 结束，房费只挂新主手牌', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改规则、价格表，开单、结束，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const s = priceTag();
    const [group, code] = [`E2E棋牌${s}`, `Q${s}4`];
    const original = await getJson<UsageRules>(page, '/api/admin/usage-rules');
    const [a, b] = [await checkin(page, 'E2E 棋牌房 甲'), await checkin(page, 'E2E 棋牌房 乙')];
    let spaceId: number | null = null;
    try {
      await send(page, 'put', '/api/admin/usage-rules', { ...original, businessTypes: [...new Set([...original.businessTypes, '棋牌房'])] });
      const plan = { mode: 'hourly', startPrice: 8800, startHours: 1, hourPrice: 6000 } as const;
      spaceId = (await makePriceRow(page.request, { group, row: `E2E棋牌四人${s}`, businessType: '棋牌房', capacity: 4, plan, room: code })).spaceId!;

      // 开房登记：手牌 → 人数 → 主手牌（回车 = 第一位）→ 开房
      await page.goto(NEW_URL);
      await expect(page.getByTestId('room-desk-title')).toHaveText('康美养生');
      await page.getByTestId(`room-${code}`).click();
      const primary = page.getByTestId('room-primary');
      const recent = page.getByTestId('room-recent');
      const ask = page.getByTestId('room-ask');
      await expect(primary).toContainText('开房');
      await primary.click();
      await expect(page.getByTestId('open-reg-kind')).toContainText('棋牌房只开房计时');
      await page.getByTestId('open-reg-tag').fill(a);
      await page.getByTestId('open-reg-tag').press('Enter');
      await expect(page.getByTestId(`open-reg-row-${a}`)).toBeVisible();
      await page.getByTestId('open-reg-tag').press('Enter');
      await expect(page.getByTestId('open-reg-guests')).toBeFocused();
      await page.keyboard.type('2');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId(`open-reg-primary-${a}`)).toBeFocused();
      await page.keyboard.press('Enter');
      await page.getByTestId('open-reg-go').click();
      await expect(recent).toContainText(`主手牌 ${a} · 2 位`);

      // 加登记第二张：不是主手牌、不挂房费
      const roster = page.getByTestId('room-roster');
      await expect(page.getByTestId(`room-roster-${a}`)).toContainText('主手牌');
      await page.getByTestId('room-roster-join').click();
      await expect(ask).toContainText('登记客人');
      await typeEnter(page, b);
      const rowB = page.getByTestId(`room-roster-${b}`);
      await expect(rowB).toBeVisible();
      await expect(rowB).not.toContainText('挂房费');
      // 设为主手牌：当场再确认一次；换完排到第一位
      await page.getByTestId(`room-roster-primary-${b}`).click();
      await expect(page.getByTestId(`room-roster-confirm-${b}`)).toContainText(`主手牌从 ${a} 换成 ${b}`);
      await page.getByTestId(`room-roster-confirm-go-${b}`).click();
      await expect(rowB).toContainText('挂房费');
      await expect(roster.locator('li').first()).toHaveAttribute('data-testid', `room-roster-${b}`);
      // 原来那位换下来以后能移出
      await page.getByTestId(`room-roster-leave-${a}`).click();
      await expect(page.getByTestId(`room-roster-${a}`)).toHaveCount(0);
      await expect(roster).toContainText('1 张手牌');
      const usage = (await cardBySpace(page, spaceId)).usage!;
      expect(usage.payerTagCode).toBe(b);
      expect(usage.people!.filter((x) => !x.leftAt).map((x) => x.tagCode)).toEqual([b]);

      // F6 结束：写明挂哪张手牌；房费 ¥88 只在新主手牌的账上
      await page.keyboard.press('F6');
      await expect(ask).toContainText(`挂到主手牌 ${b}`);
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('结束计费，转待清');
      await expect(page.getByTestId('room-detail-status')).toHaveText('待清');
      await enterClean(page);
      const amounts = async (tag: string) =>
        (await getJson<{ lines: { status: string; amount: number }[] }>(page, `/api/frontdesk/visits/${(await visitOf(page, tag))!}`)).lines.filter((l) => l.status === 'active').map((l) => l.amount);
      expect(await amounts(b)).toEqual([8800]);
      expect(await amounts(a)).toEqual([]);
    } finally {
      try {
        if (spaceId !== null) {
          const r = await cardBySpace(page, spaceId);
          if (r.usage) await send(page, 'post', `/api/usages/${r.usage.id}/cancel`, { clientKey: randomUUID(), reason: 'E2E 收尾' });
          await clearRoom(page, spaceId);
        }
        await dropPriceRow(page.request, group);
        await releaseGuest(page, a);
        await releaseGuest(page, b);
      } finally {
        // 开单即占用的业态是全店的：前面收拾失败也一定放回去
        await send(page, 'put', '/api/admin/usage-rules', original);
      }
    }
  });

  // RF135（docs/CRM_ROOM_FLOW.md 第 71 节）：娱乐部员工自己开、自己撤派对房，不用找前台
  test('娱乐部员工账号（RF135）：侧栏「休闲娱乐」→「房间」，空着的派对房点「开房」开上，自己撤单', async ({ page: owner, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '新建岗位账号、开单、撤单，只在门店电脑尺寸跑一次');
    await login(owner, 'linlan');
    const spaceId = await ensureParty(owner);
    const tag = await checkin(owner, '合成客人');
    const username = 'ent' + randomUUID().replaceAll('-', '').slice(0, 10);
    const temp = (await send<{ temporaryPassword: string }>(owner, 'post', '/api/staff', { username, displayName: '合成娱乐部员工', position: 'ent.staff' })).temporaryPassword;
    const ctx = await browser.newContext({ baseURL: BASE, locale: 'zh-CN', viewport: { width: 1500, height: 960 } });
    const page = await ctx.newPage();
    try {
      expect((await page.request.post('/api/auth/login', { data: { username, password: temp } })).ok()).toBe(true);
      expect((await page.request.post('/api/auth/change-password', { data: { currentPassword: temp, newPassword: temp + '9' } })).ok()).toBe(true);
      expect((await getJson<{ permissions: string[] }>(page, '/api/auth/me')).permissions).toContain('room.operate');
      // 照员工自己的走法：门户点 CRM 进门店，再点侧栏
      await page.goto('/');
      await page.getByTestId('portal-board-crm').click();
      await clickNav(page, '休闲娱乐');
      await page.getByTestId('leisure-switch-rooms').click();
      await expect(page).toHaveURL(/\/crm\/leisure\/rooms/);
      await page.getByTestId(`room-${PARTY}`).click();
      const primary = page.getByTestId('room-primary');
      await expect(primary).toContainText('开房');
      await primary.click();
      await page.getByTestId('open-reg-tag').fill(tag);
      await page.getByTestId('open-reg-tag').press('Enter');
      await expect(page.getByTestId(`open-reg-row-${tag}`)).toBeVisible();
      await page.getByTestId('open-reg-tag').press('Enter');
      await expect(page.getByTestId('open-reg-guests')).toBeFocused();
      await page.keyboard.type('2');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId(`open-reg-primary-${tag}`)).toBeFocused();
      await page.keyboard.press('Enter');
      await page.getByTestId('open-reg-go').click();
      const recent = page.getByTestId('room-recent');
      await expect(recent).toContainText(`主手牌 ${tag} · 2 位`);
      expect((await cardBySpace(owner, spaceId)).usage?.tagCode).toBe(tag);
      // 开错了自己撤单（要原因），房间回到空闲
      await typeEnter(page, 'cf');
      await expect(page.getByTestId('room-ask')).toContainText(`撤单 · ${PARTY}`);
      await typeEnter(page, 'E2E开错了');
      await expect(recent).toContainText('撤单了，回到空闲');
      await expect(page.getByTestId('room-detail-status')).toHaveText('空闲');
    } finally {
      await ctx.close();
      const r = await cardBySpace(owner, spaceId);
      if (r.usage) await send(owner, 'post', `/api/usages/${r.usage.id}/cancel`, { clientKey: randomUUID(), reason: 'E2E 收尾' });
      await releaseGuest(owner, tag);
    }
  });

  // 店主 2026-12-31（issue #1230）：娱乐部员工在餐厅只点酒水——轰趴房点单多一项「酒水」，点单页停在「酒水」页签、餐品不列也搜不到，下完自动回到轰趴房；
  // 从侧栏「水吧果吧 → 点单」进来也多「酒水」页签，默认停在水吧；
  // 同步核对 iPad 竖屏右侧滑出抽屉与免回车开房登记（手牌「加入」按钮、自动首张主手牌、快捷人数、底部「确定」按钮）
  test('iPad 竖屏与娱乐部轰趴房点酒水：右侧滑出抽屉、免回车开房登记、只见酒水不见餐品、下完自动回房', async ({ page: owner, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开 iPad 竖屏窗口并新建娱乐部账号，只在门店电脑尺寸跑一次');
    await login(owner, 'linlan');
    const spaceId = await ensureParty(owner);
    const tag = await checkin(owner, '合成轰趴酒水客人');
    // 准备餐厅的一样酒水、一道名字里带「啤酒」的热菜（按小分类认，热菜算餐品）
    const dining = await getJson<DiningAdmin>(owner, '/api/admin/dining');
    const restStationId = dining.stations.find((s) => s.active && !s.name.includes('水吧') && !s.name.includes('果吧'))?.id ?? (await ensureStation(owner.request, 'E2E热菜档'));
    const drinkId = await ensureDish(owner.request, { name: 'E2E轰趴精酿啤酒', category: '酒水', slot: 'restaurant:酒水', stationId: restStationId, price: 2800 });
    const foodId = await ensureDish(owner.request, { name: 'E2E轰趴啤酒鸭', category: '中式零点', slot: 'restaurant:餐饮', stationId: restStationId, price: 5800 });
    // 确保专用轰趴房开放了餐饮点单
    if (!(await cardBySpace(owner, spaceId)).orderOutlets.includes('restaurant')) {
      await send(owner, 'put', `/api/admin/room-categories/spaces/${spaceId}/order-outlets`, { outlets: ['restaurant', 'water', 'fruit'] });
    }
    const username = 'entipad' + randomUUID().replaceAll('-', '').slice(0, 8);
    const temp = (await send<{ temporaryPassword: string }>(owner, 'post', '/api/staff', { username, displayName: '合成娱乐iPad', position: 'ent.staff' })).temporaryPassword;
    const ctx = await browser.newContext({ baseURL: BASE, locale: 'zh-CN', viewport: { width: 834, height: 1194 }, hasTouch: true });
    await ctx.addInitScript(() => localStorage.setItem('yuzu.keys', 'off'));
    const page = await ctx.newPage();
    try {
      expect((await page.request.post('/api/auth/login', { data: { username, password: temp } })).ok()).toBe(true);
      expect((await page.request.post('/api/auth/change-password', { data: { currentPassword: temp, newPassword: temp + '9' } })).ok()).toBe(true);
      await page.goto('/crm/leisure/rooms');
      await expect(page.getByTestId(`room-${PARTY}`)).toBeVisible();
      // iPad 竖屏初始不把详情压在下面
      await expect(page.getByTestId('room-side')).toBeHidden();
      // 点击房间立刻滑出右侧抽屉，且在视口内可见
      await page.getByTestId(`room-${PARTY}`).click();
      const side = page.getByTestId('room-side');
      await expect(side).toBeVisible();
      await expect
        .poll(async () => {
          const b = await side.boundingBox();
          return b ? { y: Math.round(b.y), right: Math.round(b.x + b.width) } : null;
        })
        .toEqual({ y: expect.any(Number), right: expect.any(Number) });
      await expect.poll(async () => (await side.boundingBox())?.y ?? 9999).toBeLessThan(200);
      await expect
        .poll(async () => {
          const b = await side.boundingBox();
          return b ? b.x + b.width : 9999;
        })
        .toBeLessThanOrEqual(835);
      // 免回车开房：点「开房」→ 填手牌后点「加入」（自动选首张为主手牌）→ 点快捷「4人」→ 直接点「开房」
      await page.getByTestId('room-primary').click();
      await page.getByTestId('open-reg-tag').fill(tag);
      await page.getByTestId('open-reg-tag-add').click();
      await expect(page.getByTestId(`open-reg-row-${tag}`)).toBeVisible();
      await expect(page.getByTestId(`open-reg-primary-${tag}`)).toHaveAttribute('aria-checked', 'true');
      await page.getByTestId('open-reg-guests-quick-4').click();
      await expect(page.getByTestId('open-reg-go')).toBeEnabled();
      await page.getByTestId('open-reg-go').click();
      await expect(page.getByTestId('room-recent')).toContainText(`主手牌 ${tag} · 4 位`);
      // 点「点单」→ 选「酒水」（没有「餐饮」）→ 到点单页：默认停在「酒水」页签，只有酒水
      await page.getByTestId('room-lead-dd').click();
      const ask = page.getByTestId('room-ask');
      await expect(ask).toContainText('点哪一处');
      await ask.getByRole('button', { name: /餐饮酒水 · 去点单页/ }).click();
      await expect(page.getByTestId('order-desk')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('order-back-room')).toBeVisible();
      const tabs = page.getByTestId('order-outlets').getByRole('tab');
      await expect(tabs).toHaveText(['酒水', '水吧', '果吧']);
      await expect(tabs.filter({ hasText: '酒水' })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('order-target')).toContainText(tag);
      await expect(page.getByTestId(`dish-${drinkId}`)).toBeVisible();
      await expect(page.getByTestId(`dish-${foodId}`)).toHaveCount(0);
      // 搜菜不分出品口，餐品照样搜不到
      await page.getByTestId('order-input').fill('轰趴啤酒鸭');
      await expect(page.getByTestId('order-groups')).toContainText('正在搜');
      await expect(page.getByTestId(`dish-${foodId}`)).toHaveCount(0);
      await page.getByTestId('order-input').fill('轰趴精酿');
      await expect(page.getByTestId(`dish-${drinkId}`)).toBeVisible();
      await page.getByTestId('order-input').fill('');
      await page.getByTestId(`dish-${drinkId}`).click();
      await page.getByTestId('order-go').click();
      // 下单成功后自动回到轰趴房页并打开这间房的右侧抽屉
      await expect(page).toHaveURL(/\/crm\/leisure\/rooms/, { timeout: 30_000 });
      await expect(page.getByTestId('room-detail').locator('h2')).toContainText(PARTY);
      // 抽屉可收起，底部输入框点「确定」也能重新打开这间房
      await page.getByTestId('room-side-close').click();
      await expect(page.getByTestId('room-side')).toBeHidden();
      await page.getByTestId('room-input').fill(PARTY);
      await page.getByTestId('room-input-go').click();
      await expect(page.getByTestId('room-side')).toBeVisible();
      // 侧栏「水吧果吧 → 点单」：默认停在水吧，换到「酒水」只有酒水
      await page.goto('/crm/dining/order');
      await expect(tabs).toHaveText(['酒水', '水吧', '果吧']);
      await expect(tabs.filter({ hasText: '水吧' })).toHaveAttribute('aria-selected', 'true');
      await tabs.filter({ hasText: '酒水' }).click();
      await expect(page.getByTestId(`dish-${drinkId}`)).toBeVisible();
      await expect(page.getByTestId(`dish-${foodId}`)).toHaveCount(0);
    } finally {
      await ctx.close();
      const r = await cardBySpace(owner, spaceId);
      if (r.usage) await send(owner, 'post', `/api/usages/${r.usage.id}/cancel`, { clientKey: randomUUID(), reason: 'E2E 收尾' });
      await offDish(owner.request, 'E2E轰趴精酿啤酒');
      await offDish(owner.request, 'E2E轰趴啤酒鸭');
      await releaseGuest(owner, tag);
    }
  });
});

/** 本机「结果待确认」记录（frontdesk/pending.tsx）；用例里放假的编号，只查回、不提交 */
const PENDING_KEY = 'yuzu.frontdeskPending.v1';
type FakeOp = { type: string; query: string; summary: string; extra: Record<string, unknown> };
const fakeRecord = (op: FakeOp, key: string) => ({
  key,
  type: op.type,
  url: typeof op.extra.url === 'string' ? op.extra.url : '/api/e2e/never-sent',
  body: op.extra.body ?? {},
  visitId: null,
  tagCodes: ['E2E'],
  summary: op.summary,
  amount: null,
  staffName: 'E2E',
  createdAt: new Date().toISOString(),
  ...Object.fromEntries(Object.entries(op.extra).filter(([k]) => k !== 'url' && k !== 'body')),
});
async function putPending(page: Page, list: unknown[]) {
  await page.evaluate(([k, v]) => (v ? localStorage.setItem(k!, v) : localStorage.removeItem(k!)), [PENDING_KEY, list.length ? JSON.stringify(list) : ''] as const);
}

test.describe('前端线 · 房态（新版）· 8.3.23 第二批', () => {
  test.setTimeout(180_000);

  test('「去处理」11 类都列出这一笔、参数去掉；地址上的筛选照旧版认、改了写回；房间历史带日期、看全部；预订的「去预约看板」（只读）', async ({ page }) => {
    await login(page, 'linlan');
    const board = await boardOf(page);
    const side = page.getByTestId('room-side');
    // R-12：横幅送到房态的 11 类；假的编号都对不上房间（右栏顶上单独列），space_state 用一间真的房间（选中它，详情里列着，不重复列）。
    // 这个库里还没有房间时（CI 上平板那几组只跑只读的，没人建房间）space_state 那一类不查，别的 10 类照查
    const real = board.rooms.find((r) => r.kind !== 'hotel' && r.spaceId !== null);
    const ops: FakeOp[] = [
      { type: 'room_checkin', query: 'r=990001', summary: 'E2E 去处理 入住', extra: { roomId: 990001 } },
      { type: 'room_extend', query: 's=990002', summary: 'E2E 去处理 续住', extra: { stayIds: [990002] } },
      { type: 'room_deposit', query: 's=990003', summary: 'E2E 去处理 押金', extra: { stayIds: [990003] } },
      { type: 'room_refund', query: 's=990004', summary: 'E2E 去处理 退押金', extra: { stayIds: [990004] } },
      { type: 'room_close', query: 's=990005', summary: 'E2E 去处理 退房', extra: { stayIds: [990005] } },
      { type: 'usage_open', query: 'sp=990006', summary: 'E2E 去处理 开单', extra: { spaceId: 990006 } },
      { type: 'usage_end', query: 'sp=990006&u=990007', summary: 'E2E 去处理 结束', extra: { usageIds: [990007] } },
      { type: 'usage_cancel', query: 'sp=990006&u=990008', summary: 'E2E 去处理 撤单', extra: { usageIds: [990008] } },
      { type: 'space_dispatch', query: 'sp=990010', summary: 'E2E 去处理 换房', extra: { spaceId: 990010, spaceIds: [990010, 990011] } },
      { type: 'room_order', query: 'rk=s990012', summary: 'E2E 去处理 点单', extra: { url: '/api/room-center/rooms/s990012/orders', body: { outlet: 'water' } } },
      ...(real ? [{ type: 'space_state' as const, query: `sp=${real.spaceId}`, summary: 'E2E 去处理 改房态', extra: { spaceId: real.spaceId } }] : []),
    ];
    try {
      for (const op of ops) {
        await putPending(page, [fakeRecord(op, randomUUID())]);
        await page.goto(`${NEW_URL}?resume=${op.type}&${op.query}`);
        // 看板取到以前右栏顶上先列着，选中那间以后挪到详情里：先等出来，再等只剩一处
        await expect(side.getByTestId('pending-op').filter({ hasText: op.summary }).first(), op.type).toBeVisible();
        await expect(side.getByTestId('pending-op').filter({ hasText: op.summary })).toHaveCount(1);
        await expect(page).not.toHaveURL(/resume=/);
        if (op.type === 'space_state') {
          await expect(page.getByTestId('room-detail').getByTestId('pending-op')).toContainText(op.summary);
          await expect(page.getByTestId('room-resume')).toHaveCount(0);
        } else await expect(page.getByTestId('room-resume')).toContainText(op.summary);
      }
      // 进来时这一笔已经没有了：提示一句
      await putPending(page, []);
      await page.goto(`${NEW_URL}?resume=room_close&s=990099`);
      await expect(page.getByText('这一笔已经处理过了')).toBeVisible();
      await expect(page.getByTestId('room-resume')).toHaveCount(0);
    } finally {
      await putPending(page, []);
    }

    // R-13：地址上的筛选照旧版认；点掉写回地址
    await page.goto(`${NEW_URL}?status=free`);
    await expect(page.getByTestId('chip-free')).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/status=free/);
    await page.getByTestId('chip-free').click();
    await expect(page).not.toHaveURL(/status=/);
    const party = board.categories.find((c) => c.source === 'party');
    if (party) {
      // 第二份文档需求 3：派对房归休闲娱乐，旧链接带着页签跳到那一页
      await page.goto(`${NEW_URL}?tab=party`);
      const partyRooms = board.rooms.filter((r) => r.categoryKey === party.key);
      if (partyRooms.length === 0) {
        // 店主 2026-12-14：一间房都没有的房型哪一页都不出页签，不跳；旧链接上的页签当没写（看全部）
        await expect(page).not.toHaveURL(/tab=/);
        await expect(page).toHaveURL(/\/crm\/room-center/);
        await expect(page.getByTestId('room-tabs').getByRole('tab', { name: party.name })).toHaveCount(0);
      } else {
        if (partyRooms.every((r) => r.department === 'leisure')) await expect(page).toHaveURL(/\/crm\/leisure\/rooms/);
        await expect(page.getByTestId('room-tabs').getByRole('tab', { selected: true })).toContainText(party.name);
        await expect(page).toHaveURL(new RegExp(`tab=${party.key}`));
      }
    }

    // R-14：房间历史带日期；多于 8 条的先列 8 条，「看全部」列出取到的全部
    await page.goto(NEW_URL);
    await expect(page.getByTestId('room-desk')).toBeVisible();
    let pick: { code: string; n: number } | null = null;
    for (const r of board.rooms.filter((x) => x.kind !== 'hotel' && x.spaceId !== null).slice(0, 20)) {
      const n = (await getJson<{ rows: unknown[] }>(page, `/api/room-center/rooms/${r.spaceId}/history`)).rows.length;
      if (n > (pick?.n ?? 0)) pick = { code: r.code, n };
      if (n > 8) break;
    }
    if (pick) {
      await page.getByTestId(`room-${pick.code}`).click();
      await expect(page.getByTestId('room-detail').locator('h2')).toContainText(pick.code);
      await typeEnter(page, 'ls');
      const rows = page.getByTestId('room-history').getByTestId('room-history-row');
      await expect(rows.first()).toContainText(/\d{1,2}\/\d{1,2} \d{2}:\d{2}/);
      await expect(rows).toHaveCount(Math.min(pick.n, 8));
      if (pick.n > 8) {
        await page.getByTestId('room-history-more').click();
        await expect(rows).toHaveCount(pick.n);
      }
    }

    // R-16：今天有预订的房间（库里此刻有才查）：详情里写预约号，「去预约看板」去预约页
    const booked = board.rooms.find((r) => r.booking && r.kind !== 'hotel');
    if (booked) {
      const closeBtn = page.getByTestId('room-side-close');
      if (await closeBtn.isVisible()) await closeBtn.click();
      await page.getByTestId(`room-${booked.code}`).click();
      await expect(page.getByTestId('room-detail-booking')).toContainText(booked.booking!.bookingNo);
      await expect(page.getByTestId('room-detail-booking-go')).toHaveAttribute('href', '/crm/bookings');
    }
  });

  test('右键改房态、ft 清洁完成、F10 标待清与回车恢复使用写说明；预订的「去预约看板」；「去处理」确认作废', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改房态、作废编号，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureRoom(page);
    await clearRoom(page, spaceId);
    try {
      await page.goto(NEW_URL);
      const card = page.getByTestId(`room-${ROOM}`);
      await expect(card).toBeVisible();
      const ask = page.getByTestId('room-ask');
      const status = page.getByTestId('room-detail-status');
      const detail = page.getByTestId('room-detail');

      // R-11：右键 = 选中那间、问改成什么；选了马上生效，说明写「右键设置房态」
      await card.locator(`[data-testid="rc-room-${ROOM}"]`).click({ button: 'right' });
      await expect(ask).toContainText(`改房态 · ${ROOM}`);
      await expect(ask).toContainText('选了马上生效');
      await expect(ask).toContainText('维修…');
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('待清');
      await expect(detail).toContainText('右键设置房态');
      // ft：待清的选项是清洁完成、维修；清洁完成不问说明。店主 2026-12-14：后台开着「先待查」（演示库默认开）的清洁完成转待查，
      // 待查的 ft 选项是查房完成（空闲）、标回待清
      const step = (await getJson<RoomCenterBoard>(page, '/api/room-center')).inspectStep !== false;
      await typeEnter(page, 'ft');
      await expect(ask).toContainText(step ? '待查（清洁完成）' : '空闲（清洁完成）');
      await page.keyboard.press('Enter');
      if (step) {
        await expect(status).toHaveText('待查');
        await typeEnter(page, 'ft');
        await expect(ask).toContainText('空闲（查房完成）');
        await expect(ask).toContainText('待清（查房没过，标回去）');
        await page.keyboard.press('Enter');
      }
      await expect(status).toHaveText('空闲');

      // R-8：F10 标待清先问一句说明
      await page.keyboard.press('F10');
      await expect(ask).toContainText(`标待清 · ${ROOM}`);
      await typeEnter(page, 'E2E打翻了茶');
      await expect(status).toHaveText('待清');
      await expect(detail).toContainText('E2E打翻了茶');
      await enterClean(page);
      // F11 维修，再回车恢复使用：先问一句说明（S-4）
      await page.keyboard.press('F11');
      await typeEnter(page, 'E2E空调不凉');
      await expect(ask).toContainText('预计多久修好');
      await page.keyboard.press('Enter');
      await expect(status).toContainText('维修');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText(`恢复使用 · ${ROOM}`);
      await expect(ask).toContainText('E2E空调不凉');
      await typeEnter(page, 'E2E配件换好了');
      await expect(status).toHaveText('空闲');
      // 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 70 节）：ft 改房态第 3 项「占用…」（1 待清、2 维修不变），必须写原因；
      // 卡片与详情写原因；回车是取消占用，先确认一次
      await typeEnter(page, 'ft');
      await expect(ask).toContainText('占用…');
      await page.keyboard.press('3');
      await expect(ask).toContainText(`占用 · ${ROOM}`);
      await typeEnter(page, 'E2E留给老板的朋友');
      await expect(status).toHaveText('占用');
      await expect(card.getByTestId('rc-blocked')).toContainText('E2E留给老板的朋友');
      await expect(page.getByTestId('room-detail-blocked')).toContainText('E2E留给老板的朋友');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText(`取消占用 · ${ROOM}`);
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('空闲');
      // 房间历史里有这两句说明
      await typeEnter(page, 'ls');
      const hist = page.getByTestId('room-history');
      if (await page.getByTestId('room-history-more').isVisible()) await page.getByTestId('room-history-more').click();
      await expect(hist).toContainText('E2E打翻了茶');
      await expect(hist).toContainText('E2E配件换好了');

      // R-16：专用派对房今天订一场（库里有这间才做，走完取消）：详情里写预约号，「去预约看板」去预约页
      const party = (await getJson<SpaceLedger>(page, '/api/admin/spaces')).spaces.find((x) => x.code === PARTY);
      // 按营业日订（房态列的是营业日的预约；凌晨还没换营业日时日历日期已经是第二天，不能按日历取）
      const today = (await getJson<{ businessDate: string }>(page, '/api/room-center')).businessDate;
      const slot = party
        ? (await getJson<{ startsAt: string; free: number }[]>(page, `/api/bookings/slots?kind=space&date=${today}&spaceId=${party.id}&durationMinutes=60`)).find(
            (x) => x.free > 0 && new Date(x.startsAt).getTime() > Date.now() + 10 * 60_000,
          )
        : undefined;
      if (party && slot && !(await cardBySpace(page, party.id)).usage) {
        const bk = await send<{ id: number; bookingNo: string }>(page, 'post', '/api/bookings', {
          clientKey: randomUUID(),
          kind: 'space',
          spaceId: party.id,
          startsAt: slot.startsAt,
          durationMinutes: 60,
          guests: 2,
          guestName: 'E2E 前端线预订',
          guestPhone: '13900000096',
        });
        try {
          // 派对房归「休闲娱乐」（CRM 房态 P02 需求 11）；第一份文档时的旧地址（?dept=leisure）跳到休闲娱乐的「房间」（第二份文档需求 3）
          await page.goto(`${NEW_URL}?dept=leisure`);
          await expect(page).toHaveURL(/\/crm\/leisure\/rooms/);
          await page.getByTestId(`room-${PARTY}`).click();
          await expect(page.getByTestId('room-detail-booking')).toContainText(bk.bookingNo);
          await expect(page.getByTestId('room-detail-booking-go')).toHaveAttribute('href', '/crm/bookings');
        } finally {
          await send(page, 'post', `/api/bookings/${bk.id}/change`, { clientKey: randomUUID(), action: 'cancel', reason: 'E2E 收尾' });
        }
      }

      // R-12：「去处理」里确认作废：这一笔没有了，右栏收起
      const op: FakeOp = { type: 'room_extend', query: 's=990021', summary: 'E2E 去处理 作废', extra: { stayIds: [990021] } };
      await putPending(page, [fakeRecord(op, randomUUID())]);
      await page.goto(`${NEW_URL}?resume=${op.type}&${op.query}`);
      const box = page.getByTestId('room-resume');
      await expect(box).toContainText(op.summary);
      await box.getByTestId('pending-abandon').click();
      await expect(box).toHaveCount(0);
      expect(await page.evaluate((k) => localStorage.getItem(k), PENDING_KEY)).toBeNull();
    } finally {
      await putPending(page, []);
      await clearRoom(page, spaceId);
    }
  });

  // 上面那条用键盘走（ft、数字、回车），平板没有键盘：同一件事用手点。平板每条通道有自己的库，用完恢复，不影响门店电脑那条通道
  test('平板：右栏点「改房态」占用、写原因，点「取消占用」放开', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === '门店电脑', '门店电脑在上面那条里用键盘走过；这条给平板横屏、竖屏用手点');
    await login(page, 'linlan');
    const spaceId = await ensureRoom(page);
    await clearRoom(page, spaceId);
    try {
      await page.goto(NEW_URL);
      const card = page.getByTestId(`room-${ROOM}`);
      await card.click();
      const ask = page.getByTestId('room-ask');
      const status = page.getByTestId('room-detail-status');
      const primary = page.getByTestId('room-primary');
      await expect(status).toHaveText('空闲');
      await page.getByTestId('room-act-ft').click();
      await ask.getByRole('button', { name: /占用…/ }).click();
      await expect(ask).toContainText(`占用 · ${ROOM}`);
      await typeEnter(page, 'E2E平板占用');
      await expect(status).toHaveText('占用');
      await expect(page.getByTestId('room-detail-blocked')).toContainText('E2E平板占用');
      await expect(card.getByTestId('rc-blocked')).toContainText('E2E平板占用');
      await expectFits(page);
      // 主按钮就是「取消占用」，点了先确认一次
      await expect(primary).toContainText('取消占用');
      await primary.click();
      await expect(ask).toContainText(`取消占用 · ${ROOM}`);
      await ask.getByRole('button', { name: /取消占用/ }).click();
      await expect(status).toHaveText('空闲');
      expect((await cardBySpace(page, spaceId)).status).toBe('free');
    } finally {
      await clearRoom(page, spaceId);
    }
  });
});

/** 8.3.23 第三批：这条用例专用的客房（房型、房间都以「E2E 前端线」开头，留在库里下次沿用） */
const HOTEL_TYPE = { name: 'E2E 前端线大床房', kind: 'daily', price: 18800, blockMinutes: null, sortOrder: 9810, active: true } as const;
const HOTEL_NO = 'E8322';
/** 「新房费计价」那条用例专用的客房与房型：价格表的一行接到这个房型上，不动 E8322 */
const FEE_HOTEL_TYPE = { name: 'E2E 前端线新计价房', kind: 'daily', price: 30000, blockMinutes: null, sortOrder: 9811, active: true } as const;
const FEE_HOTEL_NO = 'E8323';

/** 专用客房：没有就建（客房功能关着的先打开，返回原来的规则好关回去）；上次中断留下的入住撤掉，打扫好 */
async function ensureHotel(page: Page, type: typeof HOTEL_TYPE | typeof FEE_HOTEL_TYPE = HOTEL_TYPE, roomNo: string = HOTEL_NO): Promise<{ roomId: number; typeId: number; rules: RoomRules | null }> {
  let admin = await getJson<RoomsAdmin>(page, '/api/admin/rooms');
  const rules = admin.rules.enabled ? null : admin.rules;
  if (rules) await send(page, 'put', '/api/admin/rooms/rules', { ...rules, enabled: true });
  if (!admin.rooms.some((r) => r.roomNo === roomNo)) {
    test.skip(admin.spaceRequired, '台账里有客房空间的库新建客房要选空间，这条用例不借别的房');
    let typeId = admin.types.find((t) => t.name === type.name)?.id;
    if (!typeId) typeId = (await send<RoomsAdmin>(page, 'post', '/api/admin/rooms/types', type)).types.find((t) => t.name === type.name)!.id;
    await send(page, 'post', '/api/admin/rooms/rooms', { roomNo, floor: 'E2E', roomTypeId: typeId, sortOrder: type.sortOrder, active: true });
    admin = await getJson<RoomsAdmin>(page, '/api/admin/rooms');
  }
  const room = admin.rooms.find((r) => r.roomNo === roomNo)!;
  await clearHotel(page, room.id);
  return { roomId: room.id, typeId: room.roomTypeId, rules };
}

/** 收拾专用客房：在住的作废房费、撤销入住与来访；打扫好 */
async function clearHotel(page: Page, roomId: number) {
  const reason = 'E2E 收尾';
  const r = (await getJson<RoomBoard>(page, '/api/rooms')).rooms.find((x) => x.id === roomId);
  if (r?.stay) {
    const s = await getJson<StayDetail>(page, `/api/rooms/stays/${r.stay.id}`);
    for (const c of s.charges.filter((x) => x.lineStatus === 'active')) await send(page, 'post', `/api/frontdesk/lines/${c.lineId}/void`, { reason });
    await send(page, 'post', `/api/rooms/stays/${s.id}/cancel`, { reason });
    const v = await getJson<{ status: string; lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${s.visitId}`);
    if (v.status === 'open') {
      for (const l of v.lines.filter((x) => x.status === 'active')) await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason, blame: 'other' });
      await send(page, 'post', `/api/frontdesk/visits/${s.visitId}/cancel`, { reason });
    }
  }
  const now = (await getJson<RoomBoard>(page, '/api/rooms')).rooms.find((x) => x.id === roomId);
  if (now && now.housekeeping !== 'clean') await send(page, 'put', `/api/rooms/${roomId}/housekeeping`, { status: 'clean' });
}

test.describe('前端线 · 房态（新版）· 8.3.23 第三批', () => {
  test.setTimeout(180_000);

  test('平面图 ?view=map 与 pm、房号倒序记在这台设备上、?booking= 对不上的提示并去掉（只读）', async ({ page }) => {
    await login(page, 'linlan');
    const grid = page.getByTestId('room-grid');
    const map = page.getByTestId('room-map');
    // 看板还没取到就点「平面图」：看板到了不能又照地址改回房间卡片（CI 上服务器刚起来、看板取得慢，点了被冲掉过）
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route('**/api/room-center', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(NEW_URL);
    await page.getByTestId('room-view-map').click();
    await expect(page.getByTestId('room-view-map')).toHaveAttribute('aria-pressed', 'true');
    release();
    await expect(page).toHaveURL(/view=map/);
    await page.unroute('**/api/room-center');
    await expect(map).toBeVisible();
    await expect(page.getByTestId('room-view-map')).toHaveAttribute('aria-pressed', 'true');

    // R-17：?view=map 进来是平面图，地址上留着 view=map；pm 回到房间卡片（整页一个输入框），地址上去掉；点「平面图」「房间卡片」也来回换
    await page.goto(`${NEW_URL}?view=map`);
    await expect(map).toBeVisible();
    await expect(map.getByTestId('floormap').or(map.getByTestId('floormap-empty'))).toBeVisible();
    await expect(grid).toHaveCount(0);
    await expect(page.getByTestId('room-view-map')).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/view=map/);
    await typeEnter(page, 'pm');
    await expect(grid).toBeVisible();
    await expect(page).not.toHaveURL(/view=/);
    await expect(page.getByTestId('room-desk').locator('input')).toHaveCount(1);
    await page.getByTestId('room-view-map').click();
    await expect(map).toBeVisible();
    await expect(page).toHaveURL(/view=map/);
    await page.getByTestId('room-view-cards').click();
    await expect(grid).toBeVisible();
    await expect(page).not.toHaveURL(/view=/);

    // R-18：房号倒序（与旧版房态同一个键，记在这台设备上）：刷新还是倒序；点回从小到大，记的删掉
    const codes = () => grid.locator('[data-testid^="rc-room-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    const toggle = page.getByTestId('room-order-toggle');
    try {
      // 房间卡片画出来了再取顺序（这个库里还没有房间时等「还没有房间」那一句：照样核对倒序记在这台设备上）
      if ((await boardOf(page)).rooms.length) await expect(grid.locator('[data-testid^="rc-room-"]').first()).toBeVisible();
      else await expect(page.getByText('这一类里还没有房间')).toBeVisible();
      const asc = await codes();
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      if (asc.length > 1) await expect.poll(codes).not.toEqual(asc);
      const desc = await codes();
      expect(await page.evaluate(() => localStorage.getItem('yuzu.roomCenter.order'))).toBe('desc');
      await page.reload();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(codes).toEqual(desc);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(codes).toEqual(asc);
      expect(await page.evaluate(() => localStorage.getItem('yuzu.roomCenter.order'))).toBeNull();
    } finally {
      await page.evaluate(() => localStorage.removeItem('yuzu.roomCenter.order'));
    }

    // R-20：地址上的预约对不上：提示一句，从地址上去掉，不标预约
    await page.goto(`${NEW_URL}?booking=990322`);
    await expect(page.getByText('预约没取到').first()).toBeVisible();
    await expect(page).not.toHaveURL(/booking=/);
    await expect(page.getByTestId('room-for-booking')).toHaveCount(0);
  });

  test('刷卡不按半截卡号误选：快、慢的读卡器在房间卡片、平面图上滴没绑的卡，只说没绑手牌（只读）', async ({ page }) => {
    await login(page, 'linlan');
    // 卡号的前几位正好是一张在店客人的牌号：半截认成牌号就会给那位客人开一单（v8.3.21 体检要一直查）
    const tags = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags;
    const near = tags.find((t) => t.visit && t.kind === 'normal')?.code ?? '8001';
    const uid = `${near}7F3E9C1D`.slice(0, Math.max(8, near.length + 3));
    // 选中一间、滴卡以后还是那一间；这个库里还没有房间时（CI 上平板那几组只跑只读的，没人建房间）不选，照样核对不开单、不留卡号
    // 只挑康美养生这一页上的（CRM 房态 P02 需求 11 起，派对房、轰趴房在「休闲娱乐」那一页，这一页点不到）
    const pick = (await boardOf(page)).rooms.find((r) => r.kind !== 'hotel' && r.department === 'kangmei');
    const input = page.getByTestId('room-input');
    const message = page.getByTestId('reader-message');
    const h2 = page.getByTestId('room-detail').locator('h2');
    // 每一下都从头来（刷新、选中同一间），读卡器那一行是这一下的
    const prep = async (view: 'cards' | 'map') => {
      await page.goto(NEW_URL);
      if (pick) {
        await page.getByTestId(`room-${pick.code}`).click();
        await expect(h2).toContainText(pick.code);
      } else await expect(page.getByText('这一类里还没有房间')).toBeVisible();
      if (view === 'map') {
        await typeEnter(page, 'pm');
        await expect(page.getByTestId('room-map')).toBeVisible();
      }
    };
    const unmoved = async (where: string) => {
      await expect(message, where).toContainText('这张卡没绑手牌');
      await expect(input, where).toHaveValue('');
      await expect(page.getByTestId('room-order'), where).toHaveCount(0);
      await expect(page.getByTestId('ask-panel'), where).toHaveCount(0);
      if (pick) await expect(h2, where).toContainText(pick.code);
      await expect(page.getByText(`刷到手牌 ${near}`), where).toHaveCount(0);
    };
    for (const view of ['cards', 'map'] as const)
      for (const gap of [8, 80]) {
        await prep(view);
        await swipe(page, uid, gap);
        await unmoved(`${view} ${gap} 毫秒`);
      }
    // 平面图的搜索框里有光标时慢的读卡器滴：搜索框里不留卡号（有平面图的库才有这个框）
    const search = page.getByTestId('floormap-search');
    if (await search.isVisible()) {
      await prep('map');
      await search.focus();
      await swipe(page, uid, 80);
      await expect(search).toHaveValue('');
      await unmoved('平面图搜索框');
    }
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  });

  test('客房：ft 改房态、ch 撤回、F11 维修；按预约入住（?booking=）；ls 客房详情时间线与换日子', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会建专用客房、改房态、入住，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const h = await ensureHotel(page);
    let tag: string | null = null;
    let booking: BookingDetail | null = null;
    try {
      await page.goto(NEW_URL);
      const ask = page.getByTestId('room-ask');
      const recent = page.getByTestId('room-recent');
      const detail = page.getByTestId('room-detail');
      const status = page.getByTestId('room-detail-status');
      // 看板取到以后再敲房号（还没取到时敲的对不上房间）
      await expect(page.getByTestId(`room-${HOTEL_NO}`)).toBeVisible();
      await typeEnter(page, HOTEL_NO);
      await expect(detail.locator('h2')).toContainText(HOTEL_NO);
      await expect(status).toHaveText('空闲');
      // 进化线 S2 第 2 条：空闲客房右栏有「入住（回车）」大按钮（D3 Pro 用手点，热区不小于 44）
      const go = page.getByTestId('room-checkin');
      await expect(go).toContainText('入住（回车）');
      expect((await go.boundingBox())!.height).toBeGreaterThanOrEqual(44);

      // R-19：ft 问改成什么（已打扫的：待打扫、维修…）；选待打扫写一句备注
      await typeEnter(page, 'ft');
      await expect(ask).toContainText(`改房态 · `);
      await expect(ask).toContainText('维修…');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('待打扫 · ');
      await typeEnter(page, 'E2E前端线换床品');
      await expect(status).toHaveText('待清');
      await expect(recent).toContainText('改为待打扫');
      // ch 撤回上一次（确认一次）：回到已打扫
      await typeEnter(page, 'ch');
      await expect(ask).toContainText('撤回房态 · ');
      await expect(ask).toContainText('撤回到「已打扫（空闲）」');
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('空闲');
      await expect(recent).toContainText('撤回到「已打扫（空闲）」');
      // F11 维修：要写原因；ft 改回已打扫（备注选填，直接回车）
      await page.keyboard.press('F11');
      await expect(ask).toContainText('维修 · ');
      await typeEnter(page, 'E2E空调不凉');
      await expect(status).toContainText('维修');
      await typeEnter(page, 'ft');
      await expect(ask).toContainText('已打扫（空闲）');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('已打扫（空闲） · ');
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('空闲');

      // R-20：没到店的预约提示不能入住；点到店以后 ?booking= 标出预约，回车按预约入住
      tag = await checkin(page, 'E2E 前端线订房');
      booking = await send<BookingDetail>(page, 'post', '/api/bookings', {
        clientKey: randomUUID(),
        kind: 'room',
        roomTypeId: h.typeId,
        startsAt: new Date(Date.now() + 20 * 60_000).toISOString(),
        guests: 2,
        guestName: 'E2E 前端线订房',
        guestPhone: '13900000322',
      });
      await page.goto(`${NEW_URL}?booking=${booking.id}`);
      await expect(page.getByText(`预约 ${booking.bookingNo} 不是已到店的客房预约`).first()).toBeVisible();
      await expect(page).not.toHaveURL(/booking=/);
      booking = await send<BookingDetail>(page, 'post', `/api/bookings/${booking.id}/change`, { clientKey: randomUUID(), action: 'arrive', tagCode: tag });
      await page.goto(`${NEW_URL}?booking=${booking.id}`);
      const box = page.getByTestId('room-for-booking');
      await expect(box).toContainText(booking.bookingNo);
      await expect(page).not.toHaveURL(/booking=/);
      await typeEnter(page, HOTEL_NO);
      await expect(detail.locator('h2')).toContainText(HOTEL_NO);
      // 点「按预约入住（回车）」和回车走同一条路（mainAct）：一样问「按预约入住」
      await expect(go).toContainText('按预约入住（回车）');
      await go.click();
      await expect(ask).toContainText('按预约入住 · ');
      await expect(go).toBeDisabled();
      await expect(ask).toContainText(`预约 ${booking.bookingNo}：手牌 ${tag} · 2 人`);
      await page.keyboard.press('Enter');
      await expect(recent).toContainText(`挂到手牌 ${tag}`);
      await expect(box).toHaveCount(0);
      await expect(go).toHaveCount(0);
      expect((await getJson<BookingDetail>(page, `/api/bookings/${booking.id}`)).service?.kind).toBe('stay');

      // R-21：ls 客房详情：入住、房费、房态记录；按类别筛；近 30 天；换日子（看不懂的写原因）
      await typeEnter(page, 'ls');
      const tl = page.getByTestId('room-timeline');
      await expect(tl).toContainText(`客房详情 · `);
      await expect(page.getByTestId('room-timeline-totals')).toContainText('188');
      await expect(page.getByTestId('room-timeline-entry').filter({ hasText: '入住' }).first()).toBeVisible();
      await page.getByTestId('room-timeline-kind-housekeeping').click();
      await expect(tl).toContainText('E2E空调不凉');
      await expect(page.getByTestId('room-timeline-entry').filter({ hasText: '房费' })).toHaveCount(0);
      await page.getByTestId('room-timeline-kind-all').click();
      const range = page.getByTestId('room-timeline-range');
      const to = (await range.textContent())!.match(/\d{4}-\d{2}-\d{2}/g)![1]!;
      await page.getByTestId('room-timeline-days-30').click();
      await expect(range).not.toContainText(`${to} 至 ${to}`);
      await page.getByTestId('room-timeline-pick').click();
      await expect(ask).toContainText('客房详情 · 换日子');
      await typeEnter(page, 'abc');
      await expect(page.getByText('日期看不懂').first()).toBeVisible();
      // 这一问里不认刷卡：10 个字的日期按 90 毫秒一个字敲（像慢的读卡器）照样是敲的日期
      await page.getByTestId('room-timeline-pick').click();
      await typeEnter(page, to);
      await expect(range).toContainText(`${to} 至 ${to}`);
      await expect(page.getByTestId('room-timeline-entry').filter({ hasText: '入住' }).first()).toBeVisible();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await clearHotel(page, h.roomId);
      if (tag) await releaseGuest(page, tag);
      if (booking && (booking.status === 'pending' || booking.status === 'confirmed'))
        await send(page, 'post', `/api/bookings/${booking.id}/change`, { clientKey: randomUUID(), action: 'cancel', reason: 'E2E 收尾' });
      if (h.rules) await send(page, 'put', '/api/admin/rooms/rules', h.rules);
    }
  });
});

// 1 月 1 日内测复盘，2027-01-01：入住完、看板还没取回来就按 F6，说「现在空闲」
test('客房入住完看板还没刷新就按 F6：问的是刚入住的这一位退房', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== '门店电脑', '会建专用客房、入住，只在门店电脑尺寸跑一次');
  test.setTimeout(90_000);
  await login(page, 'linlan');
  const h = await ensureHotel(page);
  const tag = await checkin(page, 'E2E 入住马上退');
  let release = async () => {};
  try {
    await page.goto(NEW_URL);
    await expect(page.getByTestId(`room-${HOTEL_NO}`)).toBeVisible();
    await typeEnter(page, HOTEL_NO);
    await expect(page.getByTestId('room-detail-status')).toHaveText('空闲');
    await page.getByTestId('room-checkin').click();
    await expect(page.getByTestId('room-ask')).toContainText('入住 · ');
    release = await holdBoard(page, '/api/room-center');
    await typeEnter(page, tag);
    await expect(page.getByTestId('room-recent')).toContainText(`挂到手牌 ${tag}`);
    await expect(page.getByTestId('room-detail-status')).toHaveText('在用');
    await page.keyboard.press('F6');
    await expect(page.getByTestId('room-ask')).toContainText('退房 · ');
    await expect(page.getByTestId('room-ask')).toContainText(`手牌 ${tag}`);
    await page.keyboard.press('Escape');
  } finally {
    await release();
    await clearHotel(page, h.roomId);
    await releaseGuest(page, tag);
    if (h.rules) await send(page, 'put', '/api/admin/rooms/rules', h.rules);
  }
});

// 「新房费计价」（docs/ROOM_PRICE_TABLE.md 第 4 节）默认关、是全店的开关：每条用例里打开、收尾时一定关回去（前面收拾失败也关）
test.describe('前端线 · 房态（新版）· 打开「新房费计价」（用例里开、用完关）', () => {
  test.setTimeout(150_000);

  /** 这位客人账上有效的几笔金额 */
  const amountsOf = async (page: Page, tag: string) =>
    (await getJson<{ lines: { status: string; amount: number }[] }>(page, `/api/frontdesk/visits/${(await visitOf(page, tag))!}`)).lines.filter((l) => l.status === 'active').map((l) => l.amount);

  test('足浴包房：开关关着没有「开房」；打开以后点「开房（回车）」刷手牌开上，接着问开始计费', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改全店开关、价格表，开房计费，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const s = priceTag();
    const [group, code] = [`E2E足浴${s}`, `Q${s}5`];
    const tag = await checkin(page, 'E2E 足浴只开房');
    let spaceId: number | null = null;
    try {
      const plan = { mode: 'hourly', startPrice: 18800, startHours: 2, hourPrice: 8800 } as const;
      spaceId = (await makePriceRow(page.request, { group, row: `E2E足浴双人${s}`, businessType: '足浴', capacity: 2, plan, room: code })).spaceId!;
      const primary = page.getByTestId('room-primary');
      const ask = page.getByTestId('room-ask');
      const recent = page.getByTestId('room-recent');
      // ① 开关关着：选中这间空房，右栏没有「开房」（刷手牌只能安排项目）
      await setNewRoomFee(page.request, false);
      await page.goto(NEW_URL);
      await page.getByTestId(`room-${code}`).click();
      await expect(page.getByTestId('room-detail-status')).toHaveText('空闲');
      await expect(primary).toHaveCount(0);
      // ② 打开以后按小时收的足浴包房能只开房：刷手牌开上，接着就问开始计费（起开价照价格表那一行）
      await setNewRoomFee(page.request, true);
      await page.reload();
      await page.getByTestId(`room-${code}`).click();
      await expect(primary).toContainText('开房（回车）');
      await primary.click();
      await expect(ask).toContainText('只开房');
      await typeEnter(page, tag);
      await expect(ask).toContainText('开始计费 · ');
      await expect(ask).toContainText('起开 2 小时 ¥188');
      await page.keyboard.press('Enter');
      // 开房那一句里也有「开始计费」四个字，认挂进手牌的这一句
      await expect(recent).toContainText(`起开 2 小时 ¥188 先挂进手牌 ${tag}`);
      // ③ 房里登记着这位客人、在计费，起开价挂在他账上
      const r = await cardBySpace(page, spaceId);
      expect([r.status, r.fee?.status, r.guests.map((g) => g.tagCode)]).toEqual(['in_use', 'running', [tag]]);
      expect(await amountsOf(page, tag)).toEqual([18800]);
      // ④ 撤销计费：起开价作废，回到未计费（计费单挂的房费不能单条作废，收尾也要先走这一步）
      await typeEnter(page, 'cj');
      await expect(ask).toContainText('撤销计费 · ');
      await typeEnter(page, 'E2E收尾');
      await expect(recent).toContainText('撤销计费');
      expect((await cardBySpace(page, spaceId)).fee?.status).toBe('off');
      expect(await amountsOf(page, tag)).toEqual([]);
    } finally {
      try {
        if (spaceId !== null) {
          const r = await cardBySpace(page, spaceId);
          if (r.fee?.status === 'running')
            await send(page, 'post', `/api/room-center/rooms/${spaceId}/fee-revoke`, { clientKey: randomUUID(), expectedVersion: r.version, runId: r.fee.runId, reason: 'E2E 收尾' });
          await clearRoom(page, spaceId);
        }
        await releaseGuest(page, tag);
        await dropPriceRow(page.request, group);
      } finally {
        await setNewRoomFee(page.request, false);
      }
    }
  });

  // 退房补差要住满 3 小时才有，用例改不了入住时刻：补多少的算法由 tests/room-stay-price-table.test.ts 核对，
  // 这里把退房预览的应补改成 ¥99，只核对页面照预览写补多少、照预览的数提交（提交时换回真的 0，服务端照样核对）
  test('客房：入住选钟点或过夜，没选不入住；退房照预览写补多少', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改全店开关、价格表，入住、退房，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const h = await ensureHotel(page, FEE_HOTEL_TYPE, FEE_HOTEL_NO);
    const s = priceTag();
    const group = `E2E客房${s}`;
    const tag = await checkin(page, 'E2E 新计价客房');
    try {
      // 不放房号：建一间业态「客房」的空间会让台账变成「新建客房要选空间」，别的客房用例就建不了自己的房
      const plan = { mode: 'hotel', startPrice: 49900, startHours: 3, hourPrice: 9900, overnightPrice: 69900, graceMinutes: 15 } as const;
      const row = await makePriceRow(page.request, { group, row: `E2E新计价房${s}`, businessType: '', plan });
      await send(page, 'put', `/api/admin/room-categories/${row.categoryId}/hotel-room-type`, { roomTypeId: h.typeId, version: row.version });
      await setNewRoomFee(page.request, true);
      // 拦截在打开页面之前就装好：开着的页面上第一次装拦截、马上按 F6，浏览器偶尔来不及拦到（本机试下来约二十次漏一次）
      const due = 9900;
      let sentDue: number | null = null;
      await page.route('**/api/rooms/stays/*/checkout-preview', async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: { ...((await res.json()) as object), dueAmount: due } });
      });
      await page.route('**/api/rooms/stays/*/close', async (route) => {
        const body = route.request().postDataJSON() as { expectedDue: number };
        sentDue = body.expectedDue;
        await route.continue({ postData: JSON.stringify({ ...body, expectedDue: 0 }) });
      });

      await page.goto(NEW_URL);
      const ask = page.getByTestId('room-ask');
      const recent = page.getByTestId('room-recent');
      const status = page.getByTestId('room-detail-status');
      const go = page.getByTestId('room-checkin');
      /** 点「入住」、刷手牌，走到「钟点还是过夜」 */
      const askStay = async () => {
        await go.click();
        await expect(ask).toContainText('入住 · ');
        await typeEnter(page, tag);
        await expect(ask).toContainText('钟点还是过夜');
      };
      await page.getByTestId(`room-${FEE_HOTEL_NO}`).click();
      await expect(status).toHaveText('空闲');

      // ① 没选就退出：没入住；接口不带选的那一项也不让入住
      await askStay();
      await expect(ask).toContainText('钟点 3 小时');
      await expect(ask).toContainText('过夜');
      await page.keyboard.press('Escape');
      await expect(ask).toBeHidden();
      await expect(status).toHaveText('空闲');
      await expect(go).toBeVisible();
      const bare = await page.request.post('/api/rooms/checkin', { data: { clientKey: randomUUID(), roomId: h.roomId, tagCode: tag, guests: 1, expectedRate: 49900 } });
      expect(bare.status()).toBe(422);
      expect(((await bare.json()) as { error: { code: string } }).error.code).toBe('STAY_CHOICE');
      expect(await amountsOf(page, tag)).toEqual([]);

      // ② 选钟点 3 小时：照价格表 ¥499 挂上
      await askStay();
      await ask.getByRole('button', { name: /钟点 3 小时/ }).click();
      await expect(recent).toContainText('入住（钟点）');
      await expect(recent).toContainText('¥499');
      expect(await amountsOf(page, tag)).toEqual([49900]);

      // ③ 退房：照预览写要补 ¥99，提交的应补也是预览的数
      await page.keyboard.press('F6');
      await expect(ask).toContainText('要补房费 ¥99');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('退房，转待清');
      await expect(recent).toContainText('补的房费 ¥99');
      expect(sentDue).toBe(due);
      await page.unrouteAll({ behavior: 'wait' });
      await expect(status).toHaveText('待清');

      // ④ 打扫好再入住，选过夜：¥699
      await send(page, 'put', `/api/rooms/${h.roomId}/housekeeping`, { status: 'clean' });
      await page.reload();
      await page.getByTestId(`room-${FEE_HOTEL_NO}`).click();
      await askStay();
      await ask.getByRole('button', { name: /过夜/ }).click();
      await expect(recent).toContainText('入住（过夜）');
      await expect(recent).toContainText('¥699');
      expect((await amountsOf(page, tag)).sort((x, y) => x - y)).toEqual([49900, 69900]);
    } finally {
      try {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await clearHotel(page, h.roomId);
        await releaseGuest(page, tag);
        await dropPriceRow(page.request, group);
      } finally {
        await setNewRoomFee(page.request, false);
        if (h.rules) await send(page, 'put', '/api/admin/rooms/rules', h.rules);
      }
    }
  });
});

test.describe('前端线 · 房态（新版）· CRM 房态流程优化 P01（店主 2026-12-08，docs/CRM_ROOM_FLOW.md）', () => {
  /** 这条用例专用的两间双人房（与 ROOM 同一房型 SPA）、第二位技师 */
  const PAIR = ['Q382', 'Q383'] as const;
  const TECH2 = { techNo: 'R97', name: 'E2E 前端线技师二' };

  /**
   * 店主 2026-12-12（第 45 节）：另一类房（足浴）的专用房，放进后台「不加入自动排房」——只让自动排房的勾选框多列一类，
   * 别的用例的自动排房都不会排进它
   */
  const OTHER_ROOM = 'Q384';
  async function ensureOtherType(page: Page): Promise<number> {
    let ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
    if (!ledger.spaces.some((x) => x.code === OTHER_ROOM)) {
      const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${OTHER_ROOM},足浴,1,E2E 前端线足浴 ${OTHER_ROOM},,E2E ${OTHER_ROOM},E2E`].join('\r\n');
      await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-auto-types.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
      ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
    }
    const id = ledger.spaces.find((x) => x.code === OTHER_ROOM)!.id;
    // 本用例需要另一类房型参与自动排房以验证手动改勾；结束后在 finally 放回不参加自动排房，避免影响同文件其他用例
    const rules = await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules');
    if (rules.autoExcluded.includes(id)) await send(page, 'put', '/api/admin/room-center-rules', { ...rules, autoExcluded: rules.autoExcluded.filter((x) => x !== id) });
    return id;
  }

  /** 两间双人房、两位技师（上牌）、按核定人数拦打开；房间收拾成空闲。返回两间房的空间编号 */
  async function preparePair(page: Page): Promise<number[]> {
    await login(page, 'linlan');
    await ensureRoom(page);
    let ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
    const missing = PAIR.filter((c) => !ledger.spaces.some((x) => x.code === c));
    if (missing.length) {
      const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...missing.map((c) => `L3,Q,${c},SPA,2,E2E 前端线双人 ${c},,E2E ${c},E2E`)].join('\r\n');
      await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-crm-room-flow.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
      ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
    }
    const ids = PAIR.map((c) => ledger.spaces.find((x) => x.code === c)!.id);
    await ensureService(page);
    const admin = await getJson<{ technicians: { id: number; techNo: string; active: boolean; allItems?: boolean; name: string; gender: string }[] }>(page, '/api/admin/technicians');
    const t2 = admin.technicians.find((x) => x.techNo === TECH2.techNo);
    if (!t2) await send(page, 'post', '/api/admin/technicians', { ...TECH2, gender: 'female', grade: 'professional', allItems: true });
    else if (!t2.active || !t2.allItems)
      await send(page, 'put', `/api/admin/technicians/${t2.id}`, { name: t2.name, gender: t2.gender, grade: 'professional', kind: '', allItems: true, active: true });
    const clock = await getJson<{ technicians: { id: number; techNo: string; state: string }[] }>(page, '/api/clockroom');
    const c2 = clock.technicians.find((x) => x.techNo === TECH2.techNo)!;
    if (c2.state !== 'on') await send(page, 'post', `/api/clockroom/technicians/${c2.id}/state`, { action: 'sign_in' });
    const rules = await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules');
    if (!rules.capacityCheck) await send(page, 'put', '/api/admin/room-center-rules', { ...rules, capacityCheck: true });
    for (const id of ids) await clearRoom(page, id);
    return ids;
  }

  test('点房默认该房、一单一位不写人数、Esc 上一步留着已填的、F8 自动排房后可手动指定原房、F8 同房加人刷第二位、卡片 2/2 人、满了不让加人、F7 只换一位', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟、换房，只在门店电脑尺寸跑一次');
    const ids = await preparePair(page);
    const a = await checkin(page, 'E2E 房态 P01 甲');
    const b = await checkin(page, 'E2E 房态 P01 乙');
    try {
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
      const ask = page.getByTestId('room-ask');
      const order = page.getByTestId('room-order');
      // 需求 5：选中一间空房再刷手牌，这一单的房间就是这间
      await typeEnter(page, PAIR[0]);
      await typeEnter(page, a);
      await expect(order).toContainText(a);
      await expect(page.getByTestId('room-order-房间')).toContainText(PAIR[0]);
      // 店主 2026-12-14：一单就是一位——「这一单」不写人数，下面的键里没有 F10 人数
      await expect(page.getByTestId('room-order-人数')).toHaveCount(0);
      await expect(order).not.toContainText('F10');
      await typeEnter(page, '前端线房态');
      await typeEnter(page, `#${TECH.techNo}`);
      await expect(page.getByTestId('room-go')).toContainText(`派钟 · 通知 ${TECH.techNo} 号到 ${PAIR[0]}`);
      // 需求 7：Esc 一步步回到「项目」，填过的都留着；回车保留往下走，回到确认
      for (let i = 0; i < 3; i += 1) await page.keyboard.press('Escape');
      await expect(page.getByTestId('room-order-项目')).toHaveAttribute('aria-current', 'step');
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
      await expect(page.getByTestId('room-order-房间')).toContainText(PAIR[0]);
      await expect(page.getByTestId('room-order-技师')).toContainText(`${TECH.techNo} 号`);
      await expect((await cardBySpace(page, ids[0]!)).status).toBe('free');
      for (let i = 0; i < 3; i += 1) await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-go')).toContainText(`派钟 · 通知 ${TECH.techNo} 号到 ${PAIR[0]}`);
      // F8 进入自动排房，保留手动选择。
      await page.keyboard.press('F8');
      await expect(ask).toContainText('自动排房');
      // 手选过的双人间仍可指定；有合适单人间时自动推荐单人间。
      await typeEnter(page, PAIR[0]);
      await expect(ask).not.toContainText('自动排房');
      await expect(page.getByTestId('room-order-房间')).toContainText(PAIR[0]);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('已派钟');
      // 第二位单独一单：选中这间按 F8 同房加人，再刷第二位的手牌（店主 2026-12-14：一单一位，不再连着刷）
      await typeEnter(page, PAIR[0]);
      await page.keyboard.press('F8');
      await typeEnter(page, b);
      await expect(page.getByTestId('room-order-房间')).toContainText(PAIR[0]);
      await typeEnter(page, '前端线房态');
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
      await typeEnter(page, `#${TECH2.techNo}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText(`已派钟：${TECH2.techNo} 号`);
      // 卡片（店主 2026-12-11）：标题行照旧写「2 人间」，右下角房态标签旁写「2/2」（满了标红）；满了 F8 同房加人说「已达房间人数上限」
      const pairCard = page.getByTestId(`room-${PAIR[0]}`);
      await expect(pairCard.getByTestId('rc-capacity')).toHaveText('2 人间');
      await expect(pairCard.getByTestId('rc-occupancy')).toHaveText('2/2');
      await expect(pairCard.getByTestId('rc-occupancy')).toHaveAttribute('data-full', 'true');
      const [badge, chip] = [(await pairCard.getByTestId('rc-occupancy').boundingBox())!, (await pairCard.getByTestId('rc-status').boundingBox())!];
      expect(badge.x + badge.width).toBeLessThanOrEqual(chip.x);
      expect(Math.abs(badge.y + badge.height / 2 - (chip.y + chip.height / 2))).toBeLessThan(4);
      await typeEnter(page, PAIR[0]);
      await page.keyboard.press('F8');
      await expect(page.getByText('已达房间人数上限').first()).toBeVisible();
      // 需求 1：F7 只换一位，去同房型的另一间；钟和计时不变
      await page.keyboard.press('F7');
      await expect(ask).toContainText('房里有 2 位');
      // 数字键选项先等一下（读卡器打的头一个字不能把选项按下去）：等下一句问出来再敲手牌
      await page.keyboard.press('2');
      await expect(ask).toContainText('换哪一位');
      await typeEnter(page, b);
      await expect(ask).toContainText(`换房 · 手牌 ${b}`);
      await typeEnter(page, PAIR[1]);
      await expect(ask).toContainText('为什么换');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText(`手牌 ${b} 从`);
      const [from, to] = [await cardBySpace(page, ids[0]!), await cardBySpace(page, ids[1]!)];
      expect(from.guests.map((g) => g.tagCode)).toEqual([a]);
      expect(to.guests.map((g) => g.tagCode)).toEqual([b]);
      await expect(page.getByTestId(`room-${PAIR[0]}`).getByTestId('rc-occupancy')).toHaveText('1/2');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      for (const id of ids) await clearRoom(page, id);
      await releaseGuest(page, a);
      await releaseGuest(page, b);
    }
  });

  /** 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 68 节）：休息大厅的床位换位置用的两张专用床位 */
  const BEDS = ['Q385', 'Q386'] as const;
  test('休息大厅的床位 F7 换位置（店主 2026-12-18 第 68 节）：问的是「换位置」、列同类的空床位；换过去以后原来那张照离开床位转待清', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会安排休息、换床位，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    let ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
    const missing = BEDS.filter((c) => !ledger.spaces.some((x) => x.code === c));
    if (missing.length) {
      const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...missing.map((c) => `L3,Q,${c},休息大厅,1,E2E 换位置床位 ${c},,E2E ${c},E2E`)].join('\r\n');
      await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-lobby-bed-move.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
      ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
    }
    const ids = BEDS.map((c) => ledger.spaces.find((x) => x.code === c)!.id);
    for (const id of ids) await clearRoom(page, id);
    const a = await checkin(page, 'E2E 床位换位置');
    try {
      await send(page, 'post', `/api/room-center/rooms/${ids[0]}/rest`, { clientKey: randomUUID(), tagCode: a });
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${BEDS[0]}`)).toBeVisible();
      const ask = page.getByTestId('room-ask');
      // 以前这里说「没有同类的空房或有位置的房间可以换」：床位一张都不列
      await typeEnter(page, BEDS[0]);
      // 等右边详情换成这张床位再按 F7（敲完房号马上按，页面还没选中会说「先选中一间房」）
      await expect(page.getByTestId('room-detail').locator('h2')).toContainText(BEDS[0]);
      await page.keyboard.press('F7');
      await expect(ask).toContainText('换位置 · ');
      await expect(ask).toContainText('换去哪张床位');
      await typeEnter(page, BEDS[1]);
      await expect(ask).toContainText('为什么换');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('换到');
      const [from, to] = [await cardBySpace(page, ids[0]!), await cardBySpace(page, ids[1]!)];
      expect(to.guests.map((g) => g.tagCode)).toEqual([a]);
      expect(from.status).toBe('dirty');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      for (const id of ids) await clearRoom(page, id);
      await releaseGuest(page, a);
    }
  });

  test('项目安排（需求 12，第二份文档 P03 改成一列一位）：敲字、按分类两种选法；满了的房间在选房里置灰写原因；第 3 位没选项目先在页面上标出、一单不出；删掉那一位一次出单，确认框写出点钟与轮钟派给谁', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟，只在门店电脑尺寸跑一次');
    const ids = await preparePair(page);
    const itemId = await ensureItem(page, ITEM);
    const tech = (await getJson<{ technicians: { id: number; techNo: string }[] }>(page, '/api/clockroom')).technicians.find((t) => t.techNo === TECH.techNo)!;
    const tags = [await checkin(page, 'E2E 项目安排 甲'), await checkin(page, 'E2E 项目安排 乙'), await checkin(page, 'E2E 项目安排 丙')];
    try {
      await page.goto('/crm/room-arrange');
      await expect(page.getByTestId('arrange-columns')).toBeVisible();
      await page.getByTestId('arrange-add').click();
      for (const [i, tag] of tags.entries()) {
        const n = i + 1;
        await page.getByTestId(`arrange-tag-${n}`).fill(tag);
        await page.getByTestId(`arrange-tag-${n}`).press('Enter');
        await expect(page.getByTestId(`arrange-guest-${n}`)).toContainText('E2E 项目安排');
      }
      // 第 1 位敲字：项目敲名称回车、房间敲房号回车
      await page.getByTestId('arrange-item-1').click();
      await page.getByTestId('arrange-item-search').fill(ITEM.name);
      await page.getByTestId('arrange-item-search').press('Enter');
      await expect(page.getByTestId('arrange-item-1')).toContainText(ITEM.name);
      await page.getByTestId('arrange-room-1').click();
      await page.getByTestId('arrange-room-search').fill(PAIR[0]);
      await page.getByTestId('arrange-room-search').press('Enter');
      await expect(page.getByTestId('arrange-room-1')).toContainText(PAIR[0]);
      // 第 2 位按列表点：同一间（双人间还有一个位置）
      await page.getByTestId('arrange-item-2').click();
      await page.getByTestId(`arrange-item-option-${itemId}`).click();
      await page.getByTestId('arrange-room-2').click();
      await page.getByTestId(`arrange-room-option-${PAIR[0]}`).click();
      // 店主 2026-12-14：一列就是一位，不写人数
      await expect(page.getByTestId('arrange-party-2')).toHaveCount(0);
      // 第 3 位：这间满了，选房里置灰写原因、点不了；改选另一间，项目先不选
      await page.getByTestId('arrange-room-3').click();
      await expect(page.getByTestId(`arrange-room-option-${PAIR[0]}`)).toBeDisabled();
      await expect(page.getByTestId(`arrange-room-why-${PAIR[0]}`)).toContainText('已满：核定 2 人');
      await page.getByTestId(`arrange-room-option-${PAIR[1]}`).click();
      // 店主 2026-12-10：点钟在技师框里敲工号回车（不填就轮排）
      await page.getByTestId('arrange-tech-1').fill(tech.techNo);
      await page.getByTestId('arrange-tech-1').press('Enter');
      await expect(page.getByTestId('arrange-tech-picked-1')).toContainText(`${TECH.techNo} 号`);
      // 出单前核对：第 3 位没选项目，页面先拦、标出第几位，一单都没出
      await page.getByTestId('arrange-submit').click();
      await expect(page.getByTestId('arrange-problems')).toContainText('第 3 位');
      await expect(page.getByTestId('arrange-problem-3')).toContainText('请选项目');
      await expect(page.getByTestId('arrange-review')).toHaveCount(0);
      expect((await cardBySpace(page, ids[0]!)).guests).toEqual([]);
      // 删掉第 3 位，再出单：确认框里第 1 位是点钟的 R96，第 2 位轮钟写出排到了谁；开单员（店主 2026-12-14，选填）：
      // 最下面空着、第 2 位填了自己的——第 1 位记登录账号，第 2 位记填的那一个
      await expect(page.getByTestId('arrange-seller')).toHaveValue('');
      await expect(page.getByTestId('arrange-seller-1')).toHaveAttribute('placeholder', /不填记 linlan/);
      await page.getByTestId('arrange-seller-2').fill('xiaozhou');
      await page.getByTestId('arrange-del-3').click();
      // 删完光标不在哪个框里，页脚写着的 Ctrl + Enter 照样管用（试营业前排查 2026-12-31：原来没反应，要改用鼠标）
      await page.keyboard.press('Control+Enter');
      await expect(page.getByTestId('arrange-review-1')).toContainText(`${TECH.techNo} 号`);
      await expect(page.getByTestId('arrange-review-1')).toContainText('点钟');
      await expect(page.getByTestId('arrange-review-2')).toContainText('轮钟');
      await expect(page.getByTestId('arrange-review-seller-1')).toHaveText('开单员 linlan');
      await expect(page.getByTestId('arrange-review-seller-2')).toHaveText('开单员 xiaozhou');
      await page.getByTestId('arrange-confirm').click();
      await expect(page.getByTestId('arrange-done')).toContainText('2');
      const room = await cardBySpace(page, ids[0]!);
      expect(room.guests.map((g) => g.tagCode).sort()).toEqual(tags.slice(0, 2).sort());
      expect(room.guests.find((g) => g.tagCode === tags[0])!.sessions.map((x) => x.techNo)).toEqual([TECH.techNo]);
      expect(room.guests.find((g) => g.tagCode === tags[0])!.sellerNo).toBe('linlan');
      expect(room.guests.find((g) => g.tagCode === tags[1])!.sellerNo).toBe('xiaozhou');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      for (const id of ids) await clearRoom(page, id);
      for (const tag of tags) await releaseGuest(page, tag);
    }
  });

  // 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 42 节）
  test('开单点选：项目、房间两行点开弹窗（与敲字并存）；有人在用的双人间没满能选，点了再确认一次按同房加人开单；项目安排同样', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟，只在门店电脑尺寸跑一次');
    const ids = await preparePair(page);
    const itemId = await ensureItem(page, ITEM);
    const [a, b] = [await checkin(page, 'E2E 点选 甲'), await checkin(page, 'E2E 点选 乙')];
    try {
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
      // 甲：选中一间空房刷手牌，项目一行点开弹窗，按分类点选
      await typeEnter(page, PAIR[0]);
      await typeEnter(page, a);
      await expect(page.getByTestId('room-order-房间')).toContainText(PAIR[0]);
      await page.getByTestId('room-order-项目-pick').click();
      await expect(page.getByTestId('arrange-item-picker')).toBeVisible();
      await page.getByTestId(`arrange-item-option-${itemId}`).click();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
      await typeEnter(page, `#${TECH.techNo}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('已派钟');
      // 乙：这间有人了，这一单不带房间；房间一行点开选房：双人间写已有甲、还能进 1 位，能点，点了先问一次（返回不改）
      await typeEnter(page, b);
      await expect(page.getByTestId('room-order')).toContainText(b);
      await page.getByTestId('room-order-房间-pick').click();
      await expect(page.getByTestId(`arrange-room-join-${PAIR[0]}`)).toContainText(`已有手牌 ${a} · 还能进 1 位`);
      await page.getByTestId(`arrange-room-option-${PAIR[0]}`).click();
      await expect(page.getByTestId('arrange-room-join-ask')).toContainText(`手牌 ${b}`);
      await page.getByTestId('arrange-room-join-back').click();
      await expect(page.getByTestId('arrange-room-join-ask')).toHaveCount(0);
      await expect(page.getByTestId('arrange-room-picker')).toBeVisible();
      await page.getByTestId(`arrange-room-option-${PAIR[0]}`).click();
      await page.getByTestId('arrange-room-join-confirm').click();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('room-order-房间')).toContainText(`同房加人（已有手牌 ${a}）`);
      // 项目照旧能敲字
      await typeEnter(page, '前端线房态');
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
      await typeEnter(page, `#${TECH2.techNo}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText(`已派钟：${TECH2.techNo} 号`);
      expect((await cardBySpace(page, ids[0]!)).guests.map((g) => g.tagCode).sort()).toEqual([a, b].sort());
      await clearRoom(page, ids[0]!);

      // 项目安排：甲先进另一间，再给乙选这间——写已有甲，点了确认同房加人，核对框写「同房加人」
      await page.goto('/crm/room-arrange');
      await expect(page.getByTestId('arrange-columns')).toBeVisible();
      const one = async (tag: string, join: boolean) => {
        await page.getByTestId('arrange-tag-1').fill(tag);
        await page.getByTestId('arrange-tag-1').press('Enter');
        await expect(page.getByTestId('arrange-guest-1')).toContainText('E2E 点选');
        await page.getByTestId('arrange-room-1').click();
        await page.getByTestId(`arrange-room-option-${PAIR[1]}`).click();
        if (join) {
          await expect(page.getByTestId('arrange-room-join-ask')).toContainText(`已有手牌 ${a}`);
          await page.getByTestId('arrange-room-join-confirm').click();
          await expect(page.getByTestId('arrange-room-1')).toContainText('同房加人');
        }
        await page.getByTestId('arrange-item-1').click();
        await page.getByTestId(`arrange-item-option-${itemId}`).click();
        await page.getByTestId('arrange-submit').click();
        if (join) await expect(page.getByTestId('arrange-review-1')).toContainText('同房加人');
        await page.getByTestId('arrange-confirm').click();
        await expect(page.getByTestId('arrange-done')).toBeVisible();
      };
      await one(a, false);
      await one(b, true);
      expect((await cardBySpace(page, ids[1]!)).guests.map((g) => g.tagCode).sort()).toEqual([a, b].sort());
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      for (const id of ids) await clearRoom(page, id);
      await releaseGuest(page, a);
      await releaseGuest(page, b);
    }
  });

  // 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 43 节）
  test('自动排房：项目安排点「自动排房」两位排进同一间双人间；选房弹窗里的「自动排房」跟同一批的同房；出单记「自动排房」；开单单人仅有双人间要再次确认', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟，只在门店电脑尺寸跑一次');
    const ids = await preparePair(page);
    const otherId = await ensureOtherType(page);
    const itemId = await ensureItem(page, AUTO_ITEM);
    await send(page, 'put', `/api/items/${itemId}`, { ...AUTO_ITEM, active: true, roomSpaceIds: ids });
    const [a, b] = [await checkin(page, 'E2E 自动排房 甲'), await checkin(page, 'E2E 自动排房 乙')];
    try {
      await page.goto('/crm/room-arrange');
      await expect(page.getByTestId('arrange-columns')).toBeVisible();
      for (const [i, tag] of [a, b].entries()) {
        const n = i + 1;
        await page.getByTestId(`arrange-tag-${n}`).fill(tag);
        await page.getByTestId(`arrange-tag-${n}`).press('Enter');
        await expect(page.getByTestId(`arrange-guest-${n}`)).toContainText('E2E 自动排房');
        await page.getByTestId(`arrange-item-${n}`).click();
        await page.getByTestId(`arrange-item-option-${itemId}`).click();
        if (n === 1) {
          await page.getByTestId('arrange-auto').click();
          await expect(page.getByTestId('arrange-auto-confirm')).toContainText('没有合适的单人间');
          await page.getByTestId('arrange-auto-cancel').click();
          for (const code of PAIR) await expect(page.getByTestId('arrange-room-1')).not.toContainText(code);
        }
      }
      // 店主 2026-12-12（第 45 节）：「自动排房」前面的房型勾选——没动过按项目勾（项目只在两间专用房做，勾的是它们那一类）
      const board = await boardOf(page);
      const pairType = board.rooms.find((r) => r.spaceId === ids[0])!.categoryKey;
      const otherKey = board.rooms.find((r) => r.code === OTHER_ROOM)!.categoryKey;
      expect(otherKey).not.toBe(pairType);
      const other = board.categories.find((c) => c.key === otherKey)!;
      const hint = page.getByTestId('arrange-auto-types-hint');
      const tick = (key: string) => page.getByTestId(`arrange-auto-types-${key}`).getByRole('checkbox');
      await expect(hint).toHaveText('按项目勾的，可以改');
      await expect(tick(pairType)).toBeChecked();
      await expect(tick(otherKey)).not.toBeChecked();
      // 只勾别的房型：这个项目不在那一类做，排不上，写勾的房型；「按项目重勾」回到按项目
      await tick(pairType).uncheck();
      await expect(hint).toHaveText('都没勾：不限房型');
      await tick(otherKey).check();
      await expect(hint).toHaveText('只排进勾的房型');
      await page.getByTestId('arrange-auto').click();
      await expect(page.getByTestId('arrange-auto-note')).toContainText(`勾的房型（${other.name}）没有能做「${AUTO_ITEM.name}」的空房`);
      await expect(page.getByTestId('arrange-room-1')).not.toContainText(PAIR[0]);
      await page.getByTestId('arrange-auto-types-reset').click();
      await expect(hint).toHaveText('按项目勾的，可以改');
      await expect(tick(pairType)).toBeChecked();
      await expect(tick(otherKey)).not.toBeChecked();
      // 整批：两位排进同一间双人间（刚好两位），写为什么
      await page.getByTestId('arrange-auto').click();
      await expect(page.getByTestId('arrange-auto-note')).toContainText('2 人间，刚好 2 位');
      const documentCode = await page.getByTestId('arrange-room-1').innerText();
      const assigned = PAIR.find((code) => documentCode.includes(code));
      if (!assigned) throw new Error('没有排进可选的双人房');
      const assignedId = ids[PAIR.indexOf(assigned)]!;
      await expect(page.getByTestId('arrange-room-1')).toContainText(assigned);
      await expect(page.getByTestId('arrange-room-2')).toContainText(assigned);
      await expect(page.getByTestId('arrange-auto-note')).toContainText('2 人间，刚好 2 位 · 第 1、2 位排在一起');
      // 第 2 位清掉房间，选房弹窗里的「自动排房」：推荐第 1 位那间（同房），卡片标「推荐」，点了就定
      await page.getByTestId('arrange-room-clear-2').click();
      await page.getByTestId('arrange-room-2').click();
      // 选房弹窗里「自动排房」前面也有同一份勾选
      await expect(page.getByTestId(`arrange-room-auto-types-${pairType}`).getByRole('checkbox')).toBeChecked();
      await expect(page.getByTestId('arrange-room-auto-text')).toContainText(assigned);
      await expect(page.getByTestId('arrange-room-auto-text')).toContainText('和第 1 位同房');
      await expect(page.getByTestId(`arrange-room-best-${assigned}`)).toBeVisible();
      await page.getByTestId('arrange-room-auto').click();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('arrange-room-2')).toContainText(assigned);
      await page.getByTestId('arrange-submit').click();
      await page.getByTestId('arrange-confirm').click();
      await expect(page.getByTestId('arrange-done')).toBeVisible();
      expect((await cardBySpace(page, assignedId)).guests.map((g) => g.tagCode).sort()).toEqual([a, b].sort());
      // 房间历史最新的两条登记（甲、乙）都写「自动排房」（新的在前）
      const h = await getJson<{ rows: { kind: string; text: string }[] }>(page, `/api/room-center/rooms/${assignedId}/history`);
      const regs = h.rows.filter((x) => x.kind === 'register').slice(0, 2);
      expect(regs.map((x) => [a, b].some((t) => x.text.includes(`手牌 ${t}`)) && x.text.includes('自动排房'))).toEqual([true, true]);
      await clearRoom(page, assignedId);

      // 开单：刷甲的手牌（没选中房间），点选项目；房间一行点开，只有双人间时先确认，返回再点不会换一间
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
      await typeEnter(page, a);
      await expect(page.getByTestId('room-order')).toContainText(a);
      await page.getByTestId('room-order-项目-pick').click();
      await page.getByTestId(`arrange-item-option-${itemId}`).click();
      await expect(page.getByTestId('room-order-项目')).toContainText(AUTO_ITEM.name);
      await page.getByTestId('room-order-房间-pick').click();
      const notice = page.getByTestId('arrange-room-auto-text');
      await expect(notice).toContainText('没有合适的单人间');
      const proposal = await notice.innerText();
      const alt = PAIR.find((code) => proposal.includes(code));
      if (!alt) throw new Error('未推荐一间合适的双人房');
      await page.getByTestId('arrange-room-auto').click();
      await page.getByTestId('arrange-alt-cancel').click();
      await expect(notice).toHaveText(proposal);
      await page.getByTestId('arrange-room-auto').click();
      await page.getByTestId('arrange-alt-ok').click();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('room-order-房间')).toContainText(alt);
    } finally {
      const rules = await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules');
      if (!rules.autoExcluded.includes(otherId)) await send(page, 'put', '/api/admin/room-center-rules', { ...rules, autoExcluded: [...rules.autoExcluded, otherId] });
      for (const id of ids) await clearRoom(page, id);
      await releaseGuest(page, a);
      await releaseGuest(page, b);
    }
  });

  test('详情里每一单下面的换房、换技师、换项目（需求 6）与退项目（店主 12-18）；动作栏 hx；过夜开关（需求 8）', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟、换房，只在门店电脑尺寸跑一次');
    const ids = await preparePair(page);
    const itemId = await ensureItem(page, ITEM);
    const techs = (await getJson<{ technicians: { id: number; techNo: string }[] }>(page, '/api/clockroom')).technicians;
    const [t1, t2] = [techs.find((t) => t.techNo === TECH.techNo)!, techs.find((t) => t.techNo === TECH2.techNo)!];
    const [a, b] = [await checkin(page, 'E2E 房态 需求6 甲'), await checkin(page, 'E2E 房态 需求6 乙')];
    try {
      const row = (tagCode: string, technicianId: number) => ({ tagCode, spaceId: ids[0], itemId, technicianId, callType: 'designated', expectedTotal: ITEM.price });
      await send(page, 'post', '/api/room-center/arrange-batch', { clientKey: randomUUID(), sellerNo: 'linlan', start: 'later', rows: [row(a, t1.id), row(b, t2.id)] });
      const before = await cardBySpace(page, ids[0]!);
      const sa = before.guests.find((g) => g.tagCode === a)!.sessions[0]!;
      const sb = before.guests.find((g) => g.tagCode === b)!.sessions[0]!;
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
      await typeEnter(page, PAIR[0]);
      await expect(page.getByTestId('room-acts')).toContainText('换项目');
      // 需求 8：详情里每位客人过夜 / 不过夜（店主 2026-12-10 改成两个按钮，默认不过夜；带操作编号，与改房态同一类）
      await expect(page.getByTestId(`room-detail-overnight-${a}-no`)).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId(`room-detail-overnight-${a}-yes`)).toHaveAttribute('aria-checked', 'false');
      await page.getByTestId(`room-detail-overnight-${a}-yes`).click();
      await expect(page.getByTestId(`room-detail-overnight-${a}-yes`)).toHaveAttribute('aria-checked', 'true');
      expect((await cardBySpace(page, ids[0]!)).guests.find((g) => g.tagCode === a)!.overnight).toBe(true);
      const ask = page.getByTestId('room-ask');
      // 店主 2026-12-19（第 73 节）：待上钟时行内不显示「加钟」，按 F2 仍提示先上钟
      await expect(page.getByTestId(`room-detail-extend-${sa.id}`)).toHaveCount(0);
      await page.keyboard.press('F2');
      await expect(page.getByText(/还没上钟，暂时不能加钟/).first()).toBeVisible();
      // 换技师、换项目：打开的就是原来 F4、回车菜单里的那一步，带着这一单（不用再选哪一位）
      await page.getByTestId(`room-detail-swap-${sa.id}`).click();
      await expect(ask).toContainText(`换技师 · 手牌 ${a}`);
      await page.keyboard.press('Escape');
      await expect(ask).not.toContainText('换技师');
      await page.getByTestId(`room-detail-change-${sa.id}`).click();
      await expect(ask).toContainText(`换项目 · 手牌 ${a}`);
      await page.keyboard.press('Escape');
      await expect(ask).not.toContainText('换项目');
      // 换房：房里两位，点乙那一单下面的「换房」直接只换乙
      await page.getByTestId(`room-detail-move-${sb.id}`).click();
      await expect(ask).toContainText(`换房 · 手牌 ${b}`);
      await typeEnter(page, PAIR[1]);
      await expect(ask).toContainText('为什么换');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText(`手牌 ${b} 从`);
      const [from, to] = [await cardBySpace(page, ids[0]!), await cardBySpace(page, ids[1]!)];
      expect(from.guests.map((g) => g.tagCode)).toEqual([a]);
      expect(to.guests.map((g) => g.tagCode)).toEqual([b]);
      expect(to.guests[0]!.sessions.map((x) => [x.id, x.techNo])).toEqual([[sb.id, TECH2.techNo]]);
      // 回放超时的卡片，按钮仍能点击，明确指出门店时限。实际写入的时限由集成测试覆盖。
      const snapshot = await boardOf(page);
      const old = snapshot.rooms.find((r) => r.spaceId === ids[0])!.guests[0]!.sessions[0]!;
      Object.assign(old, { status: 'serving', startedAt: new Date(Date.parse(snapshot.serverTime) - 16 * 60000).toISOString() });
      Object.assign(snapshot.limits, { swapTechMinutes: 15 });
      await page.route('**/api/room-center', (route) => route.fulfill({ json: snapshot }));
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
      await typeEnter(page, PAIR[0]);
      await page.getByTestId(`room-detail-swap-${sa.id}`).click();
      await expect(page.getByText(/已超过换技师时限，不能更换/).first()).toBeVisible();
      await expect(page.getByText(/门店规定上钟后 15 分钟内可换/).first()).toBeVisible();
      await page.unroute('**/api/room-center');
      // 店主 2026-12-18（第 67 节，RF126）：派了没上钟、不做了的，那一单下面直接「退项目」（原来要回车选客人再选），没上钟的原因可以不写、回车就退。
      // 上面换技师那一步回放的是假的看板，这里重开页面，按真的看板（甲那一单还没上钟）来退
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
      await typeEnter(page, PAIR[0]);
      await page.getByTestId(`room-detail-void-${sa.id}`).click();
      await expect(ask).toContainText(`退项目 · 手牌 ${a}`);
      await expect(ask).toContainText('还没上钟');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText(`退了手牌 ${a} 的${ITEM.name}`);
      await expect(page.getByTestId(`room-detail-void-${sa.id}`)).toHaveCount(0);
      expect((await cardBySpace(page, ids[0]!)).guests.flatMap((g) => g.sessions.map((x) => x.id))).not.toContain(sa.id);
    } finally {
      for (const id of ids) await clearRoom(page, id);
      await releaseGuest(page, a);
      await releaseGuest(page, b);
    }
  });

  test('康美部新账号能在房内核对上钟、立即加钟、下钟，打开换技师和加换项目，未授予派钟或补单', async ({ page: owner, browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '新建岗位账号并操作钟单，只在门店电脑跑一次');
    test.setTimeout(120_000);
    const ids = await preparePair(owner);
    const username = 'km' + randomUUID().replaceAll('-', '').slice(0, 10);
    const created = await send<{ temporaryPassword: string }>(owner, 'post', '/api/staff', { username, displayName: '合成康美员工', position: 'kangmei.staff' });
    const temp = created.temporaryPassword;
    const itemId = await ensureItem(owner, ITEM);
    const techs = (await getJson<{ technicians: { id: number; techNo: string }[] }>(owner, '/api/clockroom')).technicians;
    const tagCode = await checkin(owner, '合成客人');
    const spaceId = ids[0]!;
    const row = { tagCode, spaceId, itemId, technicianId: techs.find((t) => t.techNo === TECH.techNo)!.id, callType: 'designated', expectedTotal: ITEM.price };
    await send(owner, 'post', '/api/room-center/arrange-batch', { clientKey: randomUUID(), sellerNo: 'linlan', start: 'later', rows: [row] });
    const ctx = await browser.newContext({ baseURL: BASE, locale: 'zh-CN', viewport: { width: 1500, height: 960 } });
    const page = await ctx.newPage();
    try {
      expect((await page.request.post('/api/auth/login', { data: { username, password: temp } })).ok()).toBe(true);
      expect((await page.request.post('/api/auth/change-password', { data: { currentPassword: temp, newPassword: temp + '9' } })).ok()).toBe(true);
      const me = await getJson<{ permissions: string[] }>(page, '/api/auth/me');
      expect(me.permissions).toContain('room.session');
      for (const perm of ['technician.dispatch', 'frontdesk.backfill']) expect(me.permissions).not.toContain(perm);
      await page.goto(NEW_URL);
      await passPortal(page);
      if (!page.url().includes(NEW_URL)) await page.goto(NEW_URL);
      await expect(page.getByTestId('room-' + PAIR[0])).toBeVisible({ timeout: 30000 });
      await typeEnter(page, PAIR[0]);
      const g = async () => (await cardBySpace(page, spaceId)).guests.find((g) => g.tagCode === tagCode)!;
      const s = (await g()).sessions[0]!;
      const ask = page.getByTestId('room-ask');
      const recent = page.getByTestId('room-recent');
      await expect(page.getByTestId('room-detail')).toContainText(ITEM.name);
      // 店主 2026-12-19（第 73 节）：待上钟时行内不显示「加钟」，按 F2 仍提示先上钟；上钟后行内出现「加钟」
      await expect(page.getByTestId('room-detail-extend-' + s.id)).toHaveCount(0);
      await page.keyboard.press('F2');
      await expect(page.getByText(/还没上钟，暂时不能加钟/).first()).toBeVisible();
      await page.keyboard.press('F5');
      await expect(ask).toContainText('到房核对');
      await typeEnter(page, tagCode);
      await expect(recent).toContainText('到房核对通过，开始计时');
      await page.getByTestId('room-detail-extend-' + s.id).click();
      await expect(ask).toContainText('只能加');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('过不过夜');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('加钟');
      expect((await g()).amount).toBe(ITEM.price * 2);
      await page.getByTestId('room-detail-swap-' + s.id).click();
      await expect(ask).toContainText('换技师');
      await page.keyboard.press('Escape');
      await page.getByTestId('room-detail-change-' + s.id).click();
      await expect(ask).toContainText('换项目');
      await page.keyboard.press('Escape');
      await page.keyboard.press('F3');
      await expect(ask).toContainText('加项目');
      await page.keyboard.press('Escape');
      await page.keyboard.press('F5');
      await confirmEarlyFinish(page, 'room-ask');
      await expect(page.getByTestId('room-detail')).toContainText('已下钟');
      expect((await g()).sessions[0]!.status).toBe('done');
      // 全部下钟未退房时无进行中项目：顶部出「安排项目」大按钮，按 F3 拦截提示改点「安排项目」
      await expect(page.getByTestId('room-lead-arrange')).toContainText('安排项目');
      await page.keyboard.press('F3');
      await expect(page.getByText(/还没有进行中的项目，不能加项目/).first()).toBeVisible();
    } finally {
      await ctx.close();
      await clearRoom(owner, spaceId);
      await releaseGuest(owner, tagCode);
    }
  });

  test('留夜确认单（店主 2026-12-11）：这一单选了过夜拍照，派钟以后挂到这位客人；详情里补传；项目安排的一列选了过夜拍照，出单以后挂上', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟、传照片，只在门店电脑尺寸跑一次');
    const ids = await preparePair(page);
    const [a, b] = [await checkin(page, 'E2E 留夜确认单 甲'), await checkin(page, 'E2E 留夜确认单 乙')];
    const photo = (n: number) => ({ name: `留夜确认单${n}.png`, mimeType: 'image/png', buffer: solidPng(40 * n, 90, 160) });
    const photosOf = async (spaceId: number, tag: string) => (await cardBySpace(page, spaceId)).guests.find((g) => g.tagCode === tag)?.overnightPhotos.length ?? -1;
    try {
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
      await typeEnter(page, PAIR[0]);
      await typeEnter(page, a);
      await typeEnter(page, '前端线房态');
      await typeEnter(page, `#${TECH.techNo}`);
      await expect(page.getByTestId('room-go')).toContainText(`派钟 · 通知 ${TECH.techNo} 号到 ${PAIR[0]}`);
      // 不过夜时没有留夜确认单；选了过夜才出来，选填
      await expect(page.getByTestId('room-order-slip')).toHaveCount(0);
      await page.getByTestId('room-order-night-yes').click();
      await expect(page.getByTestId('room-order-slip')).toContainText('选填');
      await page.getByTestId('room-order-slip-add-input').setInputFiles(photo(1));
      await expect(page.getByTestId('room-order-slip').locator('img')).toHaveCount(1);
      await expect(page.getByTestId('room-order-slip')).toContainText('已拍 1 张');
      await page.getByTestId('room-input').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('留夜确认单 1 张');
      await expect.poll(() => photosOf(ids[0]!, a)).toBe(1);
      expect((await cardBySpace(page, ids[0]!)).guests.find((g) => g.tagCode === a)!.overnight).toBe(true);
      // 详情里写已传几张，能补传（传好就挂上）
      await expect(page.getByTestId(`room-detail-slip-${a}-state`)).toContainText('已传 1 张');
      await page.getByTestId(`room-detail-slip-${a}-add-input`).setInputFiles(photo(2));
      await expect(page.getByTestId(`room-detail-slip-${a}-state`)).toContainText('已传 2 张');
      expect(await photosOf(ids[0]!, a)).toBe(2);

      // 项目安排：第 1 位选了过夜才有留夜确认单，拍一张，出单以后挂到这一位的登记单上
      await page.goto('/crm/room-arrange');
      await expect(page.getByTestId('arrange-columns')).toBeVisible();
      await page.getByTestId('arrange-tag-1').fill(b);
      await page.getByTestId('arrange-tag-1').press('Enter');
      await expect(page.getByTestId('arrange-guest-1')).toContainText('E2E 留夜确认单');
      await page.getByTestId('arrange-item-1').click();
      await page.getByTestId('arrange-item-search').fill(ITEM.name);
      await page.getByTestId('arrange-item-search').press('Enter');
      await page.getByTestId('arrange-room-1').click();
      await page.getByTestId('arrange-room-search').fill(PAIR[1]);
      await page.getByTestId('arrange-room-search').press('Enter');
      await expect(page.getByTestId('arrange-slip-1')).toHaveCount(0);
      await page.getByTestId('arrange-overnight-1-yes').click();
      await page.getByTestId('arrange-slip-1-add-input').setInputFiles(photo(3));
      await expect(page.getByTestId('arrange-slip-1').locator('img')).toHaveCount(1);
      await page.getByTestId('arrange-submit').click();
      await page.getByTestId('arrange-confirm').click();
      await expect(page.getByTestId('arrange-done')).toContainText('1');
      await expect.poll(() => photosOf(ids[1]!, b)).toBe(1);
      await expect(page.getByTestId('arrange-slip-error')).toHaveCount(0);
    } finally {
      for (const id of ids) await clearRoom(page, id);
      await releaseGuest(page, a);
      await releaseGuest(page, b);
    }
  });

  /** 两间专用房标成待清，打开房态、选中第一间；记下页面发出去的改房态动作（哪间、哪个动作） */
  async function openDirty(page: Page): Promise<{ ids: [number, number]; acts: string[] }> {
    const ids = (await preparePair(page)) as [number, number];
    for (const id of ids) await send(page, 'post', `/api/room-center/rooms/${id}/dirty`, { clientKey: randomUUID(), expectedVersion: (await cardBySpace(page, id)).version, note: 'E2E' });
    expect((await boardOf(page)).inspectStep, '演示库默认开着查房这一步').not.toBe(false);
    const acts: string[] = [];
    page.on('request', (r) => {
      const m = /\/api\/room-center\/rooms\/(\d+)\/(cleaned|inspected)$/.exec(r.url());
      if (m && r.method() === 'POST') acts.push(`${PAIR[ids.indexOf(Number(m[1]))]} ${m[2]}`);
    });
    await page.goto(NEW_URL);
    await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
    await typeEnter(page, PAIR[0]);
    await expect(page.getByTestId('room-detail-status')).toHaveText('待清');
    return { ids, acts };
  }

  // 内测复盘（2027-01-01）：上一间的回话把选中拉了回去，接着的回车给没查过的上一间「查房完成」
  test('连着清两间：上一间的回话到了，选中的还是员工走到的那一间，回车清的是它', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改房态，只在门店电脑尺寸跑一次');
    const { ids, acts } = await openDirty(page);
    let open!: () => void;
    const gate = new Promise<void>((done) => (open = done));
    try {
      await page.route(`**/api/room-center/rooms/${ids[0]}/cleaned`, async (route) => {
        const response = await route.fetch();
        await gate;
        await route.fulfill({ response });
      });
      await page.keyboard.press('Enter');
      await expect.poll(() => acts).toEqual([`${PAIR[0]} cleaned`]);
      const title = page.getByTestId('room-detail').locator('h2');
      await typeEnter(page, PAIR[1]);
      await expect(title).toContainText(PAIR[1]);
      open();
      await expect(page.getByTestId('room-recent')).toContainText(`${PAIR[0]}清洁完成`);
      await page.keyboard.press('Enter');
      await expect.poll(() => acts.length).toBe(2);
      expect(acts).toEqual([`${PAIR[0]} cleaned`, `${PAIR[1]} cleaned`]);
      await expect(title).toContainText(PAIR[1]);
      await expect(page.getByTestId('room-detail-status')).toHaveText('待查');
      expect((await cardBySpace(page, ids[0])).status).toBe('inspect');
    } finally {
      open();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      for (const id of ids) await clearRoom(page, id);
    }
  });

  // 内测复盘（2027-01-01）：清洁完成之后，按住的、多按的那一下成了「查房完成」，没查的房变空闲
  test('待清的房按住回车：只清洁完成，不接着查房完成；松开以后再按才是查房完成', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改房态，只在门店电脑尺寸跑一次');
    const { ids, acts } = await openDirty(page);
    const status = page.getByTestId('room-detail-status');
    try {
      await page.keyboard.down('Enter');
      // 一直按到回话以后 2 秒：过了「刚做完不到一秒」还在重复
      const back = page.waitForResponse((r) => r.url().endsWith('/cleaned') && r.request().method() === 'POST').then(() => Date.now());
      let until = Infinity;
      void back.then((at) => (until = at + 2000));
      while (Date.now() < until) {
        await page.waitForTimeout(50);
        await page.keyboard.down('Enter');
      }
      await page.keyboard.up('Enter');
      expect(acts).toEqual([`${PAIR[0]} cleaned`]);
      await expect(status).toHaveText('待查');
      expect((await cardBySpace(page, ids[0])).status).toBe('inspect');
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('空闲');
    } finally {
      for (const id of ids) await clearRoom(page, id);
    }
  });

  test('待清的房回车以后手快又按一下：不算查房完成，写一句；过一秒再按才是', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改房态，只在门店电脑尺寸跑一次');
    const { ids, acts } = await openDirty(page);
    const status = page.getByTestId('room-detail-status');
    try {
      // 一画出「待查」就跟着来一下回车（人手连按的第二下正好落在回话以后），不靠测试机跑得多快
      await page.evaluate(() => {
        new MutationObserver((_, o) => {
          if (document.querySelector('[data-testid="room-detail-status"]')?.textContent !== '待查') return;
          o.disconnect();
          document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      await page.keyboard.press('Enter');
      await expect(page.getByText('多按的这一下没算').or(status.getByText('空闲')).first()).toBeVisible();
      expect(acts).toEqual([`${PAIR[0]} cleaned`]);
      expect((await cardBySpace(page, ids[0])).status).toBe('inspect');
      await page.waitForTimeout(PRESS_AGAIN_MS);
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('空闲');
    } finally {
      for (const id of ids) await clearRoom(page, id);
    }
  });

  /** 右栏一写成这个状态就跟着来一下（人手连按的第二下正好落在回话以后），不靠测试机跑得多快 */
  const followUp = (page: Page, when: string, how: 'enter' | 'click') =>
    page.evaluate(
      ([want, act]) => {
        new MutationObserver((_, o) => {
          if (document.querySelector('[data-testid="room-detail-status"]')?.textContent !== want) return;
          const button = document.querySelector<HTMLButtonElement>('[data-testid="room-primary"]');
          if (act === 'click' && (!button || button.disabled)) return;
          o.disconnect();
          if (act === 'click') button!.click();
          else document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      },
      [when, how] as const,
    );

  test('刚标了待清，手快又按一下回车：不算清洁完成；点右栏按钮的马上就做', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改房态，只在门店电脑尺寸跑一次');
    const { ids, acts } = await openDirty(page);
    const status = page.getByTestId('room-detail-status');
    try {
      // 点「清洁完成」，一转待查按钮就变「查房完成」，接着点：马上做，不说「多按的没算」
      await followUp(page, '待查', 'click');
      await page.getByTestId('room-primary').click();
      await expect(status).toHaveText('空闲');
      expect(acts).toEqual([`${PAIR[0]} cleaned`, `${PAIR[0]} inspected`]);
      // F10 标待清，说明那一问回车两下是「不写说明、确认」；再多按的一下不能当成清洁完成
      await page.keyboard.press('F10');
      await expect(page.getByTestId('room-ask')).toContainText('标待清');
      await followUp(page, '待清', 'enter');
      await typeEnter(page, 'E2E多按一下');
      await expect(page.getByText('多按的这一下没算').or(status.getByText('待查')).first()).toBeVisible();
      expect(acts).toHaveLength(2);
      expect((await cardBySpace(page, ids[0])).status).toBe('dirty');
    } finally {
      for (const id of ids) await clearRoom(page, id);
    }
  });

  // 内测复盘（2027-01-01）：清洁完成之前就发出的那次取看板后到，这间又变回待清，接着按被拒「状态刚刚变了」
  test('清洁完成以后，动作之前发出的那次取看板才回来：不盖回旧的，接着能查房完成', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改房态，只在门店电脑尺寸跑一次');
    const { ids } = await openDirty(page);
    const status = page.getByTestId('room-detail-status');
    let [openOld, openRest]: (() => void)[] = [];
    const [old, rest] = [new Promise<void>((done) => (openOld = done)), new Promise<void>((done) => (openRest = done))];
    try {
      // 第一次取到的是动作之前的，压住；后面再取的也压住（10 秒一次的会把它纠正过来，看不出来）
      let n = 0;
      let read!: () => void;
      const taken = new Promise<void>((done) => (read = done));
      await page.route(
        (u) => u.pathname === '/api/room-center',
        async (route) => {
          if (n++ > 0) {
            await rest;
            return route.continue().catch(() => undefined);
          }
          const response = await route.fetch();
          read();
          await old;
          await route.fulfill({ response });
        },
      );
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await taken;
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('待查');
      const late = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/room-center');
      openOld!();
      await (await late).finished();
      await page.waitForTimeout(300);
      expect(await status.textContent()).toBe('待查');
      await page.waitForTimeout(PRESS_AGAIN_MS);
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('空闲');
    } finally {
      openOld!();
      openRest!();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      for (const id of ids) await clearRoom(page, id);
    }
  });

  /** 给这一单拍一张留夜确认单、压住不让传完；返回的函数放开并等它写进这一单 */
  async function slipUpload(page: Page): Promise<() => Promise<void>> {
    let open!: () => void;
    const gate = new Promise<void>((done) => (open = done));
    await page.route('**/api/oa/attachments', async (route) => {
      await gate;
      await route.continue();
    });
    const asked = page.waitForRequest('**/api/oa/attachments');
    await page.getByTestId('room-order-slip-add-input').setInputFiles({ name: '留夜确认单.png', mimeType: 'image/png', buffer: solidPng(60, 90, 160) });
    await asked;
    await page.getByTestId('room-input').focus();
    return async () => {
      open();
      await expect(page.getByTestId('room-order-slip')).toContainText('已拍 1 张');
      await page.unroute('**/api/oa/attachments');
    };
  }

  // 内测复盘（2027-01-01）：问句开着时照片传完，答完问句把弹问句以前的那一份写了回去，照片没了也不说
  test('留夜确认单在选技师的问句开着时传完：选完技师照片还在这一单里，派钟以后挂上', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、派钟、传照片，只在门店电脑尺寸跑一次');
    const ids = await preparePair(page);
    const tag = await checkin(page, 'E2E 留夜确认单 选技师');
    try {
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
      await typeEnter(page, PAIR[0]);
      await typeEnter(page, tag);
      await typeEnter(page, '前端线房态');
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
      await page.getByTestId('room-order-night-yes').click();
      const finish = await slipUpload(page);
      await page.keyboard.press('F2');
      await expect(page.getByTestId('room-ask')).toContainText('选技师');
      await finish();
      await typeEnter(page, `#${TECH.techNo}`);
      await expect(page.getByTestId('room-go')).toContainText(`派钟 · 通知 ${TECH.techNo} 号到 ${PAIR[0]}`);
      expect(await page.getByTestId('room-order-slip').textContent()).toContain('已拍 1 张');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('留夜确认单 1 张');
      await expect.poll(async () => (await cardBySpace(page, ids[0]!)).guests.find((g) => g.tagCode === tag)?.overnightPhotos.length).toBe(1);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      for (const id of ids) await clearRoom(page, id);
      await releaseGuest(page, tag);
    }
  });

  test('留夜确认单在「专业价 / 资深价」的问句开着时传完：选完档次照片还在这一单里', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会发牌，只在门店电脑尺寸跑一次');
    await preparePair(page);
    const tag = await checkin(page, 'E2E 留夜确认单 选档次');
    try {
      // 专用项目在页面上改成双价的，选它时会先问一句；只看这一单、不派钟
      await page.route(/\/api\/catalog(\?|$)/, async (route) => {
        const response = await route.fetch();
        const json = (await response.json()) as { items: { name: string; catalogCategory: string | null; prices: object[] }[] };
        const it = json.items.find((x) => x.name === ITEM.name)!;
        Object.assign(it, { catalogCategory: it.catalogCategory ?? 'E2E', prices: ['professional', 'premium'].map((tier) => ({ ...it.prices[0], tier })) });
        await route.fulfill({ response, json });
      });
      await page.goto(NEW_URL);
      await expect(page.getByTestId(`room-${PAIR[0]}`)).toBeVisible();
      await typeEnter(page, PAIR[0]);
      await typeEnter(page, tag);
      await page.getByTestId('room-order-night-yes').click();
      const finish = await slipUpload(page);
      await typeEnter(page, '前端线房态');
      await expect(page.getByTestId('room-ask')).toContainText('专业价 / 资深价');
      await finish();
      await page.keyboard.press('1');
      await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
      expect(await page.getByTestId('room-order-slip').textContent()).toContain('已拍 1 张');
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await releaseGuest(page, tag);
    }
  });

  // 技师预约（TB10，docs/TECH_1213.md 第 11 节）：到店以后两个入口各派一次。价目、钟房各有一次故意比房态晚到：
  // 预约要等这两样都到了再套用，早了项目、技师带不进来、技师邀约记不成扩钟（docs/VERIFICATION.md 第 6 节）
  test('技师预约（TB10）：点「到店」去康美选房派钟、「钟房直派」各一次，回技师预约页都写「已派钟」', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记、下预约、派钟，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    const ids = await preparePair(page);
    const itemId = await ensureItem(page, ITEM);
    type Clock = { technicians: { id: number; techNo: string }[]; sessions: { id: number; visitId: number; status: string; sessionNo: string; callType: string }[] };
    const clockOf = () => getJson<Clock>(page, '/api/clockroom');
    const techs = (await clockOf()).technicians;
    const [t1, t2] = [techs.find((t) => t.techNo === TECH.techNo)!.id, techs.find((t) => t.techNo === TECH2.techNo)!.id];
    const [a, b] = [await checkin(page, 'E2E 技师预约 甲'), await checkin(page, 'E2E 技师预约 乙')];
    const [va, vb] = [(await visitOf(page, a))!, (await visitOf(page, b))!];
    const booked: TechBookingRow[] = [];
    // 订在明天下午 2 点：能约的第一格是 11:00、半小时一格，不随这会儿几点变
    const { today } = await getJson<{ today: string }>(page, '/api/auth/me');
    const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    /** 下一张技师预约，走到「待使用」（到店的：技师接单、钟房确认；技师邀约跳过接单） */
    const book = async (bookingType: 'store' | 'invite', technicianId: number, guestName: string) => {
      const slots = await getJson<{ startsAt: string; free: number }[]>(page, `/api/bookings/slots?kind=technician&date=${tomorrow}&itemId=${itemId}&technicianId=${technicianId}`);
      let row = await send<TechBookingRow>(page, 'post', '/api/tech-bookings', {
        clientKey: randomUUID(),
        bookingType,
        technicianId,
        itemId,
        startsAt: slots[6]!.startsAt,
        guestName,
        guestPhone: '13900000397',
      });
      const at = booked.push(row) - 1;
      for (const action of bookingType === 'store' ? ['accept', 'confirm'] : ['confirm'])
        booked[at] = row = await send<TechBookingRow>(page, 'post', `/api/tech-bookings/${row.id}/step`, { clientKey: randomUUID(), action, expectedVersion: row.version });
      expect(row.stage).toBe('ready');
      return row;
    };
    /** 技师预约页翻到明天 */
    const openTomorrow = async () => {
      await page.goto('/crm/tech-bookings');
      await page.getByRole('button', { name: '后一天' }).click();
    };
    try {
      const store = await book('store', t1, 'E2E 预约到店');
      const invite = await book('invite', t2, 'E2E 技师邀约');

      // 指定的那一样比房态晚到 1.5 秒；拦截在打开页面之前装好，用到时才拖
      let late = '';
      await page.route(/\/api\/(catalog|clockroom)(\?|$)/, async (route) => {
        if (late && route.request().url().includes(late)) await new Promise((done) => setTimeout(done, 1500));
        await route.continue();
      });
      /** 康美养生「这一单」照预约带好了项目、技师、点钟，只差选房间 */
      const carried = async () => {
        await expect(page).toHaveURL(/\/crm\/room-center/);
        await expect(page.getByTestId('room-order-booking-active')).toContainText(store.bookingNo);
        await expect(page.getByTestId('room-order-项目')).toContainText(ITEM.name);
        await expect(page.getByTestId('room-order-技师')).toContainText(`${TECH.techNo} 号`);
        await expect(page.getByTestId('room-order-技师')).toContainText('点钟');
      };

      // ① 点「到店」、填手牌，转到康美养生（价目晚到）；退回去再点「去康美选房」（钟房晚到）；两次都带得全，选房派钟
      await openTomorrow();
      late = '/api/catalog';
      await page.getByTestId(`tb-arrive-${store.bookingNo}`).click();
      await page.getByTestId('tb-arrive-tag').fill(a);
      await page.getByTestId('tb-action-submit').click();
      await carried();
      late = '';
      await openTomorrow();
      late = '/api/clockroom';
      await page.getByTestId(`tb-go-dispatch-${store.bookingNo}`).click();
      await carried();
      late = '';
      await page.unrouteAll({ behavior: 'wait' });
      await typeEnter(page, PAIR[0]);
      await expect(page.getByTestId('room-go')).toContainText(`派钟 · 通知 ${TECH.techNo} 号到 ${PAIR[0]}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('room-recent')).toContainText('已派钟');

      // ② 「钟房直派」：到店用接口点（页面上点了到店就转去康美养生），第一项就是预约的那位、技师邀约记扩钟
      await send(page, 'post', `/api/bookings/${invite.id}/change`, { clientKey: randomUUID(), action: 'arrive', tagCode: b });
      await openTomorrow();
      await page.getByTestId(`tb-go-clockroom-${invite.bookingNo}`).click();
      const ask = page.getByTestId('clock-ask');
      await expect(ask).toContainText(`按预约派钟 · 手牌 ${b}`);
      const first = ask.getByRole('button', { name: `预约的 ${TECH2.techNo} 号` });
      await expect(first).toContainText('扩钟');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('clock-recent')).toContainText(`已按预约 ${invite.bookingNo} 派钟`);

      // ③ 技师预约页：两张都写派了哪一钟，不再有「去康美选房」
      const sessions = (await clockOf()).sessions;
      await openTomorrow();
      for (const [row, visitId, callType] of [
        [store, va, 'designated'],
        [invite, vb, 'call'],
      ] as const) {
        const s = sessions.find((x) => x.visitId === visitId)!;
        expect(s.callType, `${row.bookingNo} 的上钟方式`).toBe(callType);
        await expect(page.getByTestId(`tb-session-${row.bookingNo}`)).toHaveText(`已派钟 ${s.sessionNo}`);
        await expect(page.getByTestId(`tb-go-dispatch-${row.bookingNo}`)).toHaveCount(0);
      }
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      // 钟房直派的那一钟没有房间，收拾房间收不到它：两位的钟都退掉
      for (const s of (await clockOf()).sessions.filter((x) => [va, vb].includes(x.visitId) && ['waiting', 'serving'].includes(x.status)))
        await send(page, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E 收尾' });
      for (const id of ids) await clearRoom(page, id);
      await releaseGuest(page, a);
      await releaseGuest(page, b);
      // 还没点到店的预约取消，不占技师明天的时段
      for (const x of booked) {
        const now = await getJson<BookingDetail>(page, `/api/bookings/${x.id}`);
        if (now.status === 'pending' || now.status === 'confirmed') await send(page, 'post', `/api/bookings/${x.id}/change`, { clientKey: randomUUID(), action: 'cancel', reason: 'E2E 收尾' });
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
    await ensureRoom(page);
    await page.goto(NEW_URL);
    await expect(page.getByTestId('room-desk')).toBeVisible();
    await expect(page.getByTestId('room-input')).toBeVisible();
    await expectFits(page);
    await expectCodesVisible(page);
  } finally {
    await ctx.close();
  }
}

/**
 * 第二份文档需求 2：每张卡片的房号整个看得到——不被外面截掉的框挡住、不被压窄（v8.4.63 卡片 160px 宽时房号、人数、状态挤一行，
 * 房号被截没了；改前改后预览图对比与店主试用截图发现，docs/VERIFICATION.md 第 6 节）
 */
async function expectCodesVisible(page: Page) {
  await expect(page.getByTestId(`room-${ROOM}`).getByTestId('rc-code')).toHaveText(ROOM);
  const clipped = await page.$$eval('[data-testid="rc-code"]', (els) =>
    els.flatMap((e) => {
      const r = e.getBoundingClientRect();
      let cut = e.scrollWidth > Math.ceil(r.width);
      for (let a = e.parentElement; a && !cut && !a.matches('[data-testid^="rc-room-"]'); a = a.parentElement) {
        const st = getComputedStyle(a);
        const box = a.getBoundingClientRect();
        if ((st.overflowX !== 'visible' || st.overflow !== 'visible') && (r.left < box.left - 0.5 || r.right > box.right + 0.5)) cut = true;
      }
      const card = e.closest('[data-testid^="rc-room-"]')!.getBoundingClientRect();
      if (r.right > card.right + 0.5) cut = true;
      return cut ? [`${e.textContent}（${Math.round(r.width)}px）`] : [];
    }),
  );
  expect(clipped, `房号被截：${clipped.join('、')}`).toEqual([]);
  // 店主 2026-12-10：房号在「几人间」左边（同一行，房号字号大一点），房态标签在卡片右下角
  const card = page.getByTestId(`rc-room-${ROOM}`);
  const boxOf = async (id?: string) => (await (id ? card.getByTestId(id) : card).boundingBox())!;
  const box = await boxOf();
  const code = await boxOf('rc-code');
  const occ = await boxOf('rc-capacity');
  const chip = await boxOf('rc-status');
  expect(code.x + code.width).toBeLessThanOrEqual(occ.x);
  expect(Math.abs(code.y + code.height - (occ.y + occ.height))).toBeLessThan(8);
  expect(code.height).toBeGreaterThan(occ.height);
  expect(box.x + box.width - (chip.x + chip.width)).toBeLessThan(20);
  expect(box.y + box.height - (chip.y + chip.height)).toBeLessThan(20);
  // 店主 2026-12-10：卡片外面不套框（原来下钟超时的外面一圈红框），各种房态都和空闲的一样
  const framed = await page.$$eval('[data-testid="room-cards"] > [data-room]', (els) =>
    els.flatMap((e) => {
      const st = getComputedStyle(e);
      return st.boxShadow !== 'none' || st.outlineStyle !== 'none' ? [e.getAttribute('data-room')] : [];
    }),
  );
  expect(framed, `卡片外面有框：${framed.join('、')}`).toEqual([]);
}

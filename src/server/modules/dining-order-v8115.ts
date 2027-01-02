// 8.1.15《浴族系统需求汇总》块 B3 · 按出品口下单、房号、整单备注（docs/DINING_V8115.md 第 4 节）：
//   · 下单权限按出品口分三项（在餐厅 / 水吧 / 果吧下单），服务端逐行核对（按菜现在的点单分类，后台没设的按默认归）；
//     「在餐厅下单（仅酒水）」（店主 2026-12-31，issue #1230，娱乐部）只放行餐厅的酒水类小分类，餐品照拦；
//   · 点单时手牌号、房号至少填一项：只填房号的按 findGuestByRoom 找这间房现在的客人（在住的客房在前，再找房态中心里这间房的客人，8.1.16），
//     下单时在挂账的事务里（锁住来访以后）再核对一次这间房还是这位客人；都填时账记在手牌上、房号写在送达位置；
//   · 整单备注写进这一单每道菜的出品单（厨房出品屏、点菜单）；退菜时选的责任岗位记在审计里。
// 都不另加锁：权限与菜的分类只读；挂账照旧（来访 → 账单 → 沽清 → 出品单）。

import { z } from 'zod';
import { DINING_OUTLET_LABELS, diningSlotOf, isRestaurantDrinkSlot, type DiningOutlet, type DiningRules, type DiningSlot } from '@shared/dining';
import { loadDiningOutlets } from './dining-v8139';
import { assertBarLocations, assertDishLocations } from './dish-locations';
import { extraChargeItems } from './extra-charge';
import { loadCustomStations } from './custom-dishes';
import { openTagTableOf } from './tag-tables';
import { canOrderSlot, MAX_DELIVER_ROOM, MAX_ORDER_NOTE, orderDrinksOnly, VOID_BLAMES } from '@shared/dining-v8115';
import { DEFAULT_ORDER_ROOMS_TEXT, ORDER_SWITCH_LABELS, ORDER_SWITCHES, type OrderSwitch } from '@shared/room-orders';
import { ROOM_BUSINESS_TYPE } from '@shared/spaces';
import { can, type Permission } from '@shared/permissions';
import type { Db, Tx } from '../db';
import type { Actor } from '../lib/context';
import { AppError, badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { settingRow } from '../lib/store-settings';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import type { DeliverTable, PostOptions } from './frontdesk/bills';
import { currentGuestOfSpace, roomSwitchesByCode, roomSwitchesOf } from './room-state';

/** 整单备注（选填）：空的当没带，请求摘要与升级前一样 */
export const OrderNoteField = z
  .string()
  .trim()
  .max(MAX_ORDER_NOTE, `整单备注最多 ${MAX_ORDER_NOTE} 字`)
  .nullish()
  .transform((v) => v || undefined)
  .optional();

/** 送达房号（选填）：去空白、字母大写；空的当没带 */
export const DeliverRoomField = z
  .string()
  .trim()
  .max(MAX_DELIVER_ROOM, `房号最多 ${MAX_DELIVER_ROOM} 个字`)
  .nullish()
  .transform((v) => (v ? v.toUpperCase() : undefined))
  .optional();

/** 退菜的责任岗位（选填：点单页、桌台退菜时选，前台作废别的明细不带） */
export const VoidBlameField = z.enum(VOID_BLAMES, '责任岗位不正确').optional();

/**
 * 只填房号时找客人：这间房现在的客人——这次来访（visitId）与他的手牌号（tagCode）；找不到为 null。只读、不加锁。
 * 先后（8.1.16，docs/ROOM_CENTER_V8115.md FT 默认做法）：
 *   ① 在住的客房（房号是客房的房号；客房的入住单在住、来访在店）——与以前一样；
 *   ② 房态中心里这间房现在的客人（房号是空间台账的编码，本店在用的空间，「客房」业态的不算——客房按 ① 找）：
 *      派对房等取开着的使用单的使用人（轰趴房里有人登记了康美项目也一样），登记了的取先登记的那位，钟房直接派进来的取最早那张钟的客人（room-state.ts 的 currentGuestOfSpace）。
 * 签名与返回值不变，调用方（点单页找客人、下单时在挂账的事务里再核对一次）只认 visitId 与 tagCode。
 */
export async function findGuestByRoom(tx: Db, room: string): Promise<{ visitId: number; tagCode: string } | null> {
  const [stay] = await tx<{ visitId: number; tagCode: string }[]>`
    SELECT s.visit_id, h.code AS tag_code
    FROM room_stays s JOIN rooms r ON r.id = s.room_id JOIN visits v ON v.id = s.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE s.status = 'open' AND v.status = 'open' AND r.store_id = ${currentStoreId()} AND upper(btrim(r.room_no)) = upper(btrim(${room}))
    ORDER BY s.id LIMIT 1`;
  if (stay) return { visitId: Number(stay.visitId), tagCode: stay.tagCode };
  const [space] = await tx<{ id: number }[]>`
    SELECT id FROM spaces WHERE store_id = ${currentStoreId()} AND active AND business_type <> ${ROOM_BUSINESS_TYPE} AND upper(btrim(code)) = upper(btrim(${room}))`;
  const guest = space ? await currentGuestOfSpace(tx, Number(space.id)) : null;
  return guest ? { visitId: guest.visitId, tagCode: guest.tagNo } : null;
}

/** 按手牌号找在店客人（只认手牌，不当房号找）；找不到为 null */
export async function findGuestByTag(db: Db, tag: string): Promise<number | null> {
  const [v] = await db<{ visitId: number }[]>`
    SELECT v.id AS visit_id FROM visits v JOIN hand_tags h ON h.id = v.tag_id
    WHERE v.status = 'open' AND h.store_id = ${currentStoreId()} AND upper(h.code) = upper(btrim(${tag}))`;
  return v?.visitId ?? null;
}

/**
 * 按出品口逐行核对下单权限：这几道菜在哪个出品口（按菜现在的点单分类），没有那个出品口「下单」权限的整单拒绝。
 * 不进厨房的项目不在这里核对（点单页只能点进厨房的菜，挂账时照旧拒绝）
 */
export async function assertOrderOutlets(db: Db, actor: Actor, itemIds: number[]) {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return;
  const rows = await db<{ name: string; category: string; diningOutlet: string | null; diningGroup: string; stationName: string }[]>`
    SELECT i.name, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
    FROM service_items i JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${db(ids)} ORDER BY i.id`;
  const slots = await loadDiningOutlets(db);
  denyOutlets(
    actor,
    rows.map((r) => ({ name: r.name, slot: diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, slots) })),
  );
}

/**
 * 餐厅的菜要选桌（菜品 SKU 表第 2 批 SM17，常开；原来「餐厅点单必须填桌号」的开关删掉，迁移 1041 去掉存着的值）：
 * 点单页只刷手牌的单不能有餐厅的菜。桌台功能关着的店开不了台，不要求（待确认，SM17）
 */
async function tablesOn(db: Db): Promise<boolean> {
  // 直接读设置（dining.ts 引用本文件，不反过来引用 loadDiningRules）；没设过的桌台为开（与 DEFAULT_DINING_RULES 一样）
  const row = await settingRow<Partial<DiningRules>>(db, 'dining_rules');
  return row?.value?.tablesEnabled !== false;
}

/** 临时项目（点单页 F6）：名称、进哪个档口（custom-dishes.ts 核对过格式） */
type CustomDish = { name: string; stationId: number };
/** 临时项目与它的档口属于哪一处 */
type CustomSlot = { name: string; outlet: DiningOutlet };

/**
 * 单里要选桌的餐厅的菜（菜名），送到餐厅档口的临时项目也算。
 * 餐厅的酒水不用选桌：刷手牌照原价记、离店一起结（店主 2026-12-31 issue #1230 先给了只能点酒水的岗位，2027-01-02 MX14 起谁都一样）
 */
async function dishesNeedingTable(db: Db, itemIds: number[], customs: readonly CustomSlot[]): Promise<string[]> {
  const custom = customs.filter((c) => c.outlet === 'restaurant').map((c) => c.name);
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return custom;
  const rows = await db<{ name: string; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null }[]>`
    SELECT i.name, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${db(ids)} ORDER BY i.id`;
  const slots = await loadDiningOutlets(db);
  const hits = rows.filter((r) => {
    const slot = diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, slots);
    return slot.outlet === 'restaurant' && !isRestaurantDrinkSlot(slot);
  });
  return [...hits.map((r) => r.name), ...custom];
}

/** 送到这张手牌开着的桌：来访锁住以后再核对一次开着的还是那次开台，返回现在的桌名（刚转了台的写新桌） */
const tagTableName =
  (visitId: number, sessionId: number) =>
  async (tx: Tx): Promise<DeliverTable> => {
    const t = await openTagTableOf(tx, visitId);
    if (t?.sessionId !== sessionId) throw tagTableChanged();
    return { name: t.name };
  };

/** 酒水送到的自助桌（店主 2027-01-02 MX14）：启用、不是包房、在自助位置的桌；开着自助台的带上是哪一次（转挂账的不算，拼台时是先开的那一张） */
async function drinksTableOf(db: Db, tableId: number): Promise<DeliverTable & { area: string }> {
  const [t] = await db<{ name: string; area: string; buffet: boolean; sessionId: number | null }[]>`
    SELECT d.name, d.area, coalesce(z.buffet AND z.active, false) AS buffet,
           (SELECT s.id FROM table_sessions s WHERE s.table_id = d.id AND s.status = 'open' AND s.parked_at IS NULL AND s.kind = 'buffet' ORDER BY s.shared, s.id LIMIT 1) AS session_id
      FROM dining_tables d LEFT JOIN dining_zones z ON z.store_id = d.store_id AND z.name = d.area
     WHERE d.id = ${tableId} AND d.store_id = ${currentStoreId()} AND d.active AND d.deleted_at IS NULL AND d.room_type_id IS NULL`;
  if (!t) throw notFound('要送到的桌台不存在或已停用，请重新选');
  if (!t.buffet) throw unprocessable('TABLE_NOT_BUFFET', `桌「${t.name}」不在自助位置：刷手牌点的酒水只能送到自助桌，别的桌请选那张桌点`);
  return { name: t.name, area: t.area, buffetSessionId: t.sessionId === null ? null : Number(t.sessionId) };
}
const tagTableChanged = () => conflict('TAG_TABLE_CHANGED', '这张手牌开的台刚刚变了（清了台，或者换了手牌），请重新刷手牌再下单');

/**
 * 临时项目选了档口进厨房（8.2.4）也按出品口核对下单权限（8.2.5，Codex 审查）：没有菜品，看档口属于哪一处
 * （后台档口上设的，没设的照名字；custom-dishes.ts 的 loadCustomStations）。没有小分类，当餐品算：只能点酒水的岗位不能往餐厅的档口下临时项目
 */
export function assertStationOutlets(actor: Actor, lines: { name: string; outlet: DiningOutlet }[]) {
  denyOutlets(
    actor,
    lines.map((l) => ({ name: l.name, slot: { outlet: l.outlet, group: '' } })),
  );
}

function denyOutlets(actor: Actor, lines: { name: string; slot: DiningSlot }[]) {
  const has = (p: Permission) => can(actor, p);
  const denied = lines.filter((l) => !canOrderSlot(has, l.slot));
  if (denied.length === 0) return;
  const names = denied.map((d) => `「${d.name}」`).join('');
  const items = denied.map((d) => d.name);
  // 只能点酒水的岗位点到餐品：说清楚能点什么（水吧、果吧也被拦的，照下面那句说）
  if (orderDrinksOnly(has) && denied.every((d) => d.slot.outlet === 'restaurant')) {
    throw new AppError(403, 'OUTLET_FORBIDDEN', `你的岗位在餐厅只能点酒水，不能点餐品（${names}），请删掉或请有权限的同事点`, { items });
  }
  const outlets = [...new Set(denied.map((d) => DINING_OUTLET_LABELS[d.slot.outlet]))].join('、');
  throw new AppError(403, 'OUTLET_FORBIDDEN', `你的岗位不能在${outlets}下单（${names}），请删掉或请有权限的同事点`, { items });
}

/** 这个操作编号已经有结果了（原样重提）：照原样返回第一次的结果，不再按此刻的权限核对 */
async function replayed(db: Db, key: unknown): Promise<boolean> {
  if (!z.uuid().safeParse(key).success) return false;
  const rows = await db`SELECT 1 FROM idempotency_keys WHERE key = ${key as string}`;
  return rows.length > 0;
}

const OrderBody = z
  .object({
    clientKey: z.unknown().optional(),
    visitId: z.number('请先选客人').int().positive('请先选客人'),
    lines: z.array(z.object({ itemId: z.unknown() }).passthrough()).optional(),
    deliverRoom: DeliverRoomField,
    /** 只填了房号：按房号找到的客人，挂账时再核对一次这间房还是他 */
    roomOnly: z.boolean().optional(),
    toRoom: z.boolean().optional(),
    tagTable: z.number('桌台不正确').int().positive().optional(),
    /** 刷手牌点的酒水送到哪张自助桌（店主 2027-01-02 MX14，桌台编号）；不带就是客人自己在吧台拿 */
    deliverTable: z.number('桌台不正确').int().positive().optional(),
  })
  .passthrough();

/**
 * 房间点单开关核对（店主 2026-12-19，迁移 1033）：点单页送到房间（deliverRoom 或 toRoom）时，若匹配到本店实际空间或客房，
 * 必须校验本次所有菜品的出品口（餐饮/水吧/果吧）均在该房间的有效点单开关内，避免按摩/SPA/大厅等关闭点单的房型通过点单页绕过。
 */
async function assertRoomDiningSwitches(db: Db, target: { deliverRoom?: string; toRoom?: boolean; visitId: number }, itemIds: number[], customs: readonly CustomSlot[]): Promise<void> {
  if (itemIds.length + customs.length === 0) return;
  let room: { code: string; outlets: OrderSwitch[] } | null = null;
  if (target.toRoom) {
    const [stay] = await db<{ roomId: number; roomNo: string }[]>`
      SELECT s.room_id, r.room_no FROM room_stays s JOIN rooms r ON r.id = s.room_id
      WHERE s.visit_id = ${target.visitId} AND s.status = 'open' AND r.store_id = ${currentStoreId()} ORDER BY s.id LIMIT 1`;
    if (stay) room = { code: stay.roomNo, outlets: await roomSwitchesOf(db, { roomId: Number(stay.roomId) }) };
  } else if (target.deliverRoom) {
    room = await roomSwitchesByCode(db, target.deliverRoom);
  }
  if (!room) return;
  const ids = [...new Set(itemIds)];
  const rows = ids.length
    ? await db<{ name: string; category: string; diningOutlet: string | null; diningGroup: string; stationName: string }[]>`
        SELECT i.name, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
        FROM service_items i JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${db(ids)} ORDER BY i.id`
    : [];
  const slots = await loadDiningOutlets(db);
  const closed = new Set<OrderSwitch>(customs.map((c) => c.outlet).filter((o) => !room.outlets.includes(o)));
  for (const r of rows) {
    const outlet = diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, slots).outlet;
    if (!room.outlets.includes(outlet)) closed.add(outlet);
  }
  if (closed.size > 0) {
    const names = [...closed].map((o) => ORDER_SWITCH_LABELS[o]).join('、');
    throw conflict('ROOM_ORDER_CLOSED', `${room.code} 没有开放${names}点单（默认只有${DEFAULT_ORDER_ROOMS_TEXT}开放，可在后台「房型配置」调整），请核对房间`);
  }
}

/** 送到哪：挂账事务里再核对一次的钩子（frontdesk/bills.ts 的 PostOptions.toRoom、toTable） */
interface OrderPlace {
  toRoom?: (tx: Tx) => Promise<string>;
  toTable?: PostOptions['toTable'];
}

/**
 * 按房号选客人那一刻就给页面的（试营业前排查，2026-12-31）：这间房没开放的几处点单，和下单时的核对（assertRoomDiningSwitches）认同一处；
 * byTag 是改按手牌点能不能下——桌台开着时餐厅的菜要选桌台（dishesNeedingTable），只能点酒水的岗位不用。不是本店登记的房号下单也不核对，给空的
 */
export async function closedOutletsOfRoom(db: Db, actor: Actor, roomCode: string) {
  const room = await roomSwitchesByCode(db, roomCode);
  if (!room) return [];
  const needTable = (await tablesOn(db)) && !orderDrinksOnly((p) => can(actor, p));
  return ORDER_SWITCHES.filter((o) => !room.outlets.includes(o)).map((outlet) => ({ outlet, byTag: outlet !== 'restaurant' || !needTable }));
}

/**
 * 点单页下单之前（不在事务里）：按出品口核对下单权限；只填房号的给出挂账事务里再核对一次的钩子（PostOptions.toRoom，
 * 出品单的「送到哪」写「房 W301」）。同一编号已有结果的照原样返回第一次的结果，不再核对
 */
export async function prepareDiningOrder(db: Db, actor: Actor, raw: unknown, customDishes: readonly CustomDish[] = []): Promise<OrderPlace> {
  const body = parse(OrderBody, raw);
  if ((body.tagTable || body.deliverTable) && (body.toRoom || body.roomOnly || body.deliverRoom)) throw badRequest('送到房间与送到桌只能选一样，请刷新后重新下单');
  if (body.tagTable && body.deliverTable) throw badRequest('送到桌只能选一张，请刷新后重新下单');
  // 平板刷手牌开的台（试营业前排查，2026-12-31）：点单页选了开着台的手牌，会带上那次开台，菜送到那张桌
  let toTable: OrderPlace['toTable'] = body.tagTable ? { sessionId: body.tagTable, at: tagTableName(body.visitId, body.tagTable) } : undefined;
  const drinksTable = body.deliverTable;
  if (drinksTable) toTable = { buffetTableId: drinksTable, at: (tx) => drinksTableOf(tx, drinksTable) };
  if (body.roomOnly && body.toRoom) throw badRequest('「送到客房」与「按房号点单」只能选一样，请刷新后重新下单');
  if (body.roomOnly && !body.deliverRoom) throw badRequest('按房号点单要填房号');
  if (!(await replayed(db, body.clientKey))) {
    const itemIds = (body.lines ?? []).flatMap((l) => (typeof l.itemId === 'number' && Number.isInteger(l.itemId) ? [l.itemId] : []));
    // 临时项目（F6）没有菜品：看它进的档口属于哪一处，与菜同样核对下单权限、房间开关、要不要选桌
    const stations = await loadCustomStations(
      db,
      customDishes.map((c) => c.stationId),
    );
    const customs = customDishes.map((c) => ({ name: c.name, outlet: stations.get(c.stationId)!.outlet }));
    await assertOrderOutlets(db, actor, itemIds);
    assertStationOutlets(actor, customs);
    if (body.toRoom || body.deliverRoom) {
      await assertRoomDiningSwitches(db, { deliverRoom: body.deliverRoom, toRoom: body.toRoom, visitId: body.visitId }, itemIds, customs);
    }
    // 菜品 SKU 表第 2 批：餐厅的菜要选桌台再点（SM17）；送到客房、按房号点的不算（客人不在餐厅坐）。
    // 吧台刷手牌点的水吧、果吧按「水吧台」「果吧台」那一列核对（SM18）
    if (!body.toRoom && !body.roomOnly && !body.deliverRoom && (await tablesOn(db))) {
      const dishes = await dishesNeedingTable(db, itemIds, customs);
      // 没带桌、单里有餐厅的菜的（换版前打开的页面）：这张手牌开着台就是那张桌，不再叫人去选桌台——桌台页的单又叫人回来选手牌，两边互相推
      const table = body.tagTable || dishes.length ? await openTagTableOf(db, body.visitId) : null;
      if (body.tagTable && table?.sessionId !== body.tagTable) throw tagTableChanged();
      // 酒水送自助桌的单里夹着餐厅的菜：菜要记在那张桌上（¥0），刷手牌记会照价收，所以不收（MX14）
      if (dishes.length && (!table || drinksTable)) throw unprocessable('TABLE_REQUIRED', `${dishes.map((n) => `「${n}」`).join('')}是餐厅的菜，要选桌台再点`, { items: dishes });
      if (drinksTable) {
        const { area } = await drinksTableOf(db, drinksTable);
        const { isExtra } = await extraChargeItems(db, itemIds);
        await assertDishLocations(db, { area, buffet: true }, itemIds.filter(isExtra));
        await assertBarLocations(db, itemIds);
      } else if (table) {
        // 与平板给这张桌点同一个核对：按桌所在的出餐位置（SM28）
        await assertDishLocations(db, { area: table.area, buffet: false }, itemIds);
        toTable ??= { at: tagTableName(body.visitId, table.sessionId) };
      } else await assertBarLocations(db, itemIds);
    }
  }
  if (!body.roomOnly) return toTable ? { toTable } : {};
  const room = body.deliverRoom!;
  return {
    toRoom: async (tx) => {
      const hit = await findGuestByRoom(tx, room);
      if (!hit || hit.visitId !== body.visitId) {
        throw conflict('ROOM_GUEST_CHANGED', `房号 ${room} 现在不是这位客人了（刚刚换房、退房或换了客人），请重新找客人`);
      }
      return `房 ${room}`;
    },
  };
}

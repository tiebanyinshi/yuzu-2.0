// 餐饮（S5 第一步）：出品档口、点单、厨房出品屏（KDS）与沽清。
//
// 钱只在账单明细里：点单就是给客人挂账（与前台挂账同一条路径 frontdesk/bills.ts 的 postCharges，同一个事务里建出品单），
// 退菜就是作废明细（voidLine，同一个事务里把出品单改为已退、按原份数加回沽清）。出品单只记出品状态与时间。
//
// 并发：挂账、作废的加锁顺序是「来访 → 账单 → 明细 → （技师队列 → 钟单 → 技师状态）→ 沽清 → 出品单」；
// 厨房屏的开始 / 出餐 / 上菜只锁出品单一行，设沽清只锁沽清一行，都不反向加锁。

import type { PriceMode } from '@shared/dish-price-mode';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_DINING_RULES,
  OWNER_ONLY_DINING_RULES,
  mealPriceChanges,
  KITCHEN_STATUSES,
  MAX_STATION_NAME,
  MAX_VOID_FREE_CENTS,
  diningOutletsOf,
  diningSlotOf,
  isDiningOutlet,
  parseSlotKey,
  splitSlotKey,
  slotLabel,
  type DiningAdmin,
  type DiningGuest,
  type DiningMenu,
  type DiningOutlet,
  type DiningOutletDef,
  type DiningRules,
  type KitchenBoard,
  type KitchenItem,
  type KitchenPartItem,
  type KitchenPartStatus,
  type KitchenPartTicket,
  type KitchenStation,
  type KitchenStatus,
  type MenuDish,
} from '@shared/dining';
import { MAX_DIRTY_ALERT_MINUTES } from '@shared/frontdesk-v8117';
import { assertGroupsUnused, OutletGroupsInput, registerDiningV8139Routes, stationWindowsOf } from './dining-v8139';
import { groupStationOverrides, pinnedForStation, registerDiningV8224Routes } from './dining-v8224';
import { MAX_SERVICE_FEE_BP } from '@shared/table-charges';
import { MAX_RETURN_WINDOW_MINUTES } from '@shared/dining-v8224';
import { minuteOfDay } from '@shared/business-date';
import { inWindow, notOnSaleText, onSaleAt, stationAt, type DishStationWindow, type DishWindow } from '@shared/dining-v8139';
import { defaultTier, sortTiers, type TierPrice } from '@shared/catalog';
import type { DishPart } from '@shared/dishes';
import { can } from '@shared/permissions';
import type { FrontdeskOpLookup } from '@shared/frontdesk';
import type { Db, Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps, OpContext } from '../lib/context';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { idParam, parse } from '../lib/validate';
import { businessDate, loadFrontdeskRules, nextDocNo, setTxTimeouts } from './frontdesk/common';
import { pricesColumn } from './pricing';
import { ctxOf } from '../lib/context';
import { saveRuleSetting } from '../lib/rule-settings';
import { recordPartUsage, recordRecipeUsage, reversePartUsage, reverseRecipeUsage } from './stock-usage';
import { settingRow } from '../lib/store-settings';
import { currentStoreId } from '../lib/store-context';
import { DeliverRoomField, findGuestByRoom, findGuestByTag, prepareDiningOrder } from './dining-order-v8115';
import { comboPartsOf, withDishOptions } from './dish-options';
import { loadDishZoneLimits, storeZones } from './dish-zones';
import { loadRoomSets } from './room-sets';
import type { ComboPartPlan, KitchenFlags } from './dish-lines';
import { pendingAddonsColumn } from './dish-addon-void';
import { pendingPartsColumn, releaseHeldParts } from './part-hold';
import { dishLimitChanges } from './dining-limit-log';
import { loadSettings } from './settings';
import { assertStationPrinter, kitchenPrintAlerts, kitchenPrinterOptions, registerKitchenChanges, registerKitchenTickets } from './kitchen-print';
import { MEAL_PERIOD_KEYS, MEAL_PERIOD_LABELS, type MealPeriod } from '@shared/dining-meals';
import { effectiveSaleWindows, isSalePeriod, normalizeSalePeriods, notInPeriodText, onSaleNow, salePeriodWindows, type SalePeriod } from '@shared/menu-rules';
import { kitchenPassConfig, lockStationForParent, saveKitchenPass } from './kitchen-pass';
import { cupLabelConfig, labelPrinterOptions, registerCupLabels, saveCupLabelConfig } from './cup-label-print';

export async function loadDiningRules(db: Db): Promise<DiningRules> {
  const row = await settingRow<Partial<DiningRules>>(db, 'dining_rules');
  const rules = { ...DEFAULT_DINING_RULES, ...row?.value };
  // 1205-00 以前存的餐段没有「单独卖」：照以前的做法都能单买
  return { ...rules, mealPeriods: rules.mealPeriods.map((p) => ({ ...p, sellAlone: p.sellAlone ?? true })) };
}

// ───────────────────────── 挂账时建出品单（frontdesk/bills.ts 调用） ─────────────────────────

/** 下单的这一刻与门店时区（8.1.39）：售卖时段、档口时段都按它算「现在是一天里的第几分钟」 */
export interface DiningClock {
  at: Date;
  timeZone: string;
}

/**
 * 进厨房的菜品：餐饮功能开启、挂在启用的档口上的项目 → 档口（需要技师的项目不进厨房）。
 * 8.1.39：设了档口时段的，这一刻落在哪一段就到那一段的档口（那个档口停用了的照菜品自己的档口）；出品单记的就是这里给的档口。
 * 8.2.4：没单独设档口的菜，分组设了默认档口的按分组走（档口时段优先）
 */
export async function kitchenStationsOf(db: Db, itemIds: number[], clock: DiningClock): Promise<Map<number, number>> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0 || !(await loadDiningRules(db)).enabled) return new Map();
  const rows = await db<{ id: number; stationId: number }[]>`
    SELECT i.id, i.station_id FROM service_items i JOIN kitchen_stations s ON s.id = i.station_id AND s.active
    WHERE i.id IN ${db(unique)} AND NOT i.technician_required`;
  const windows = rows.length
    ? await stationWindowsOf(
        db,
        rows.map((r) => r.id),
        { activeOnly: true },
      )
    : new Map<number, DishStationWindow[]>();
  const minute = minuteOfDay(clock.at, clock.timeZone);
  const byGroup = await groupStationOverrides(
    db,
    rows.map((r) => r.id),
  );
  return new Map(rows.map((r) => [r.id, stationAt(byGroup.get(r.id)?.id ?? r.stationId, windows.get(r.id), minute)]));
}

export interface DishLine {
  itemId: number;
  name: string;
  quantity: number;
  /** 套餐的子项（8.1.17 BW7）：哪个套餐里的（提示写「「午餐套餐」里的「可乐」」） */
  within?: string;
}

/**
 * 沽清：这几道菜今天还剩的份数够不够，够就扣掉（按项目 id 升序锁沽清行）。没有当天记录的不限量。
 * 返回扣过沽清的项目（退菜时按原份数加回）。套餐的子项（8.1.17）与单点的同一道菜合起来算
 */
export async function takeDishLimits(tx: Tx, lines: DishLine[], date: string, clock: DiningClock): Promise<Set<number>> {
  const wanted = new Map<number, { label: string; quantity: number }>();
  for (const l of lines) {
    const cur = wanted.get(l.itemId);
    // 提示用单点的菜名；只在套餐里点了的写哪个套餐里的
    const label = l.within ? (cur?.label ?? `「${l.within}」里的「${l.name}」`) : `「${l.name}」`;
    wanted.set(l.itemId, { label, quantity: (cur?.quantity ?? 0) + l.quantity });
  }
  if (wanted.size === 0) return new Set();
  // 8.1.39（R3）：售卖时段——不在时段里的菜整笔拒绝（手牌、桌台、电子菜单、小程序、房态点单都走这里；补录纸质单的不走）。只读、不加锁
  await assertOnSale(tx, wanted, clock);
  const rows = await tx<{ itemId: number; remaining: number }[]>`
    SELECT item_id, remaining FROM dish_limits WHERE item_id IN ${tx([...wanted.keys()])} AND business_date = ${date}
    ORDER BY item_id FOR UPDATE`;
  for (const r of rows) {
    const w = wanted.get(r.itemId)!;
    if (r.remaining < w.quantity) {
      throw conflict('DISH_SOLD_OUT', r.remaining === 0 ? `${w.label}今天已沽清（卖完了），请换一道菜` : `${w.label}今天只剩 ${r.remaining} 份，请改份数或换一道菜`, {
        itemId: r.itemId,
        remaining: r.remaining,
      });
    }
    await tx`UPDATE dish_limits SET remaining = remaining - ${w.quantity} WHERE item_id = ${r.itemId}`;
  }
  return new Set(rows.map((r) => r.itemId));
}

/** 售卖时段（8.1.39 R3）：这几道菜（含套餐的子项）此刻都要在时段里，有一道不在整笔拒绝（409 DISH_NOT_ON_SALE） */
async function assertOnSale(db: Db, wanted: Map<number, { label: string }>, clock: DiningClock) {
  // 菜单配置第 3a 批（MC8）：勾了餐段的按餐段卖（时间读餐饮规则的餐段，两餐之间的空档不卖），没勾的照旧看售卖时段
  const rows = await db<{ id: number; saleWindows: DishWindow[] | null; salePeriods: string[] | null }[]>`
    SELECT id, sale_windows, sale_periods FROM service_items
    WHERE id IN ${db([...wanted.keys()])} AND (sale_windows IS NOT NULL OR sale_periods IS NOT NULL) ORDER BY id`;
  if (rows.length === 0) return;
  const minute = minuteOfDay(clock.at, clock.timeZone);
  const { mealPeriods } = await loadDiningRules(db);
  for (const r of rows) {
    const salePeriods = normalizeSalePeriods((r.salePeriods ?? []).filter(isSalePeriod));
    if (onSaleNow({ salePeriods, saleWindows: r.saleWindows }, mealPeriods, minute)) continue;
    const label = wanted.get(r.id)!.label;
    if (salePeriods) {
      const windows = salePeriodWindows(salePeriods, mealPeriods);
      throw conflict('DISH_NOT_ON_SALE', notInPeriodText(label, salePeriods, windows), { itemId: r.id, salePeriods, saleWindows: windows });
    }
    throw conflict('DISH_NOT_ON_SALE', notOnSaleText(label, r.saleWindows!), { itemId: r.id, saleWindows: r.saleWindows });
  }
}

export interface KitchenLine {
  billLineId: number;
  /** 菜品；手工下的临时项目（8.2.4）为空 */
  itemId: number | null;
  stationId: number;
  quantity: number;
  note: string;
  limitTaken: boolean;
  /**
   * 套餐这一份含的几样（8.1.17 BW7，dish-lines.ts 的 planDishLines 给的，换过的是换成的那一样）；limitTaken：下单时扣过它的沽清。
   * 不带的照 8.1.15 只在出品单上记下含哪几样
   */
  parts?: (ComboPartPlan & { limitTaken: boolean })[];
  /** 8.3.46：下单时标的等叫、加急、打包（不带为都没标）；补录、补单的菜一建就是已上菜，等叫不记（库里只许待做的等叫） */
  flags?: KitchenFlags;
}

/**
 * 一次下单建一张出品单（同一个出品单号）：手牌客人的（visitId）或桌台的（tableSessionId）；补录纸质单的菜早已上过，直接记为已上菜。
 * deliverTo：小程序扫了桌上的码点的菜送到哪张桌（v0.7.28，桌台名称；空为送到客人手里）
 * orderNote、deliverRoom（8.1.15 块 B3）：整单备注写进这一单每道菜的出品单；送到房间的记房号，「送到哪」没有别的时写「房 W301」
 */
export async function createKitchenItems(
  tx: Tx,
  args: {
    visitId: number | null;
    tableSessionId?: number | null;
    deliverTo?: string;
    lines: KitchenLine[];
    date: string;
    at: Date;
    actor: Actor;
    backfill: boolean;
    orderNote?: string;
    deliverRoom?: string;
  },
): Promise<string | null> {
  if (args.lines.length === 0) return null;
  const orderNo = await nextDocNo(tx, 'kitchen_order', 'CD', args.date);
  const done = args.backfill ? args.at : null;
  const deliverTo = args.deliverTo || (args.deliverRoom ? `房 ${args.deliverRoom}` : '');
  const made: number[] = [];
  // 套餐（8.1.15 菜品管理）：下单当时含哪几样记在出品单上（只读、不加锁；以后改了套餐，已经下的单还是当时的）
  const combos = await comboPartsOf(
    tx,
    args.lines.flatMap((l) => (l.itemId === null ? [] : [l.itemId])),
  );
  const madeParts: number[] = [];
  // 包房套餐（第 3 批，RS4）：套餐里每道菜都单独一张子项单（与套餐同一个档口的也单独出），能一道道等叫。下单时写定（split），只读、不加锁
  const roomSets = await loadRoomSets(
    tx,
    args.lines.flatMap((l) => (l.itemId !== null && l.parts?.length ? [l.itemId] : [])),
  );
  for (const l of args.lines) {
    const roomSet = l.itemId !== null && roomSets.has(l.itemId);
    const holdParts = new Set(args.backfill ? [] : (l.flags?.holdParts ?? []));
    if (holdParts.size && !roomSet) throw unprocessable('PART_HOLD_NOT_ROOM_SET', '只有包房套餐能单独等叫套餐里的菜，请刷新后重新选');
    const stray = [...holdParts].find((id) => !(l.parts ?? []).some((p) => p.fromItemId === id));
    if (stray !== undefined) throw unprocessable('PART_HOLD_INVALID', '要等叫的菜不在这份包房套餐里了，请刷新后重新选');
    // 套餐内容的快照（8.1.17：换过的记原来是哪一样）
    const snapshot: DishPart[] = l.parts
      ? l.parts.map((p) => ({ name: p.name, quantity: p.perCombo, ...(p.swappedFrom ? { from: p.swappedFrom } : {}) }))
      : l.itemId === null
        ? []
        : (combos.get(l.itemId) ?? []);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO kitchen_items (order_no, bill_line_id, visit_id, table_session_id, item_id, station_id, quantity, note, status, business_date,
                                 limit_taken, created_by, created_at, done_by, done_at, served_by, served_at, deliver_to, parts, order_note, deliver_room,
                                 hold, urgent, takeaway)
      VALUES (${orderNo}, ${l.billLineId}, ${args.visitId}, ${args.tableSessionId ?? null}, ${l.itemId}, ${l.stationId}, ${l.quantity}, ${l.note},
              ${args.backfill ? 'served' : 'queued'}, ${args.date}, ${l.limitTaken}, ${args.actor.id}, ${args.at},
              ${done ? args.actor.id : null}, ${done}, ${done ? args.actor.id : null}, ${done}, ${deliverTo},
              ${tx.json(snapshot as never)}, ${args.orderNote ?? ''}, ${args.deliverRoom ?? ''},
              ${!args.backfill && !!l.flags?.hold}, ${!!l.flags?.urgent}, ${!!l.flags?.takeaway})
      RETURNING id`;
    made.push(Number(row!.id));
    // 套餐按子项出品（8.1.17 BW7）：每一样一行子项单；档口与套餐的不一样的在那个档口单独出（split），一样的跟着套餐那一张；
    // 包房套餐每一样都单独出，下单时勾了等叫的那几道先等着（2026-12-12，RS4）
    for (const p of l.parts ?? []) {
      const stationId = p.stationId ?? l.stationId;
      const split = roomSet || stationId !== l.stationId;
      const [part] = await tx<{ id: number }[]>`
        INSERT INTO kitchen_item_parts (kitchen_item_id, item_id, name, swapped_from, per_combo, quantity, station_id, split, limit_taken, status,
                                        business_date, created_at, done_by, done_at, hold)
        VALUES (${row!.id}, ${p.itemId}, ${p.name.slice(0, 48)}, ${p.swappedFrom?.slice(0, 48) ?? null}, ${p.perCombo}, ${l.quantity * p.perCombo}, ${stationId}, ${split},
                ${p.limitTaken}, ${done ? 'done' : 'queued'}, ${args.date}, ${args.at}, ${done ? args.actor.id : null}, ${done}, ${split && holdParts.has(p.fromItemId)})
        RETURNING id`;
      madeParts.push(Number(part!.id));
    }
  }
  // 扣库存（8.0.20）：补录的一建就是已上桌，这时按用料记「该扣多少」；正常下单的等出品完成时记（套餐的子项也一样，8.1.17）
  if (args.backfill) {
    await recordRecipeUsage(tx, made);
    await recordPartUsage(tx, madeParts);
  } else {
    // 餐厅第 1、2 批（docs/DINING_BUFFET_ROOM.md 第 4、5 节）：这一单要出的厨房单（独立档口、总单、分档口一道菜一张、传菜口、区域），
    // 配了打印机的各登记一张；补录纸质单的菜早已上过，不出单
    await registerKitchenTickets(tx, { orderNo, date: args.date, at: args.at, actorId: args.actor.id });
    // 水吧下单自动出杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节）：这一单有水吧的饮品、店里选了杯贴标签机的登记一张杯贴
    await registerCupLabels(tx, { orderNo, date: args.date, at: args.at, actorId: args.actor.id });
  }
  return orderNo;
}

/**
 * 一次退几行菜（8.1.17：退主菜带加料）：明细锁住以后，先把这几行的出品单（id 升序）、子项单（id 升序）与扣过的沽清（项目 id 升序，
 * 与下单时同一个顺序）一起锁上，之后一行一行 cancelKitchenItem 不再另外等锁——几行的沽清不按明细的先后锁，不和下单、别的退菜反着锁
 */
export async function lockKitchenForVoid(tx: Tx, billLineIds: number[]) {
  if (billLineIds.length === 0) return;
  const items = await tx<{ id: number; itemId: number; limitTaken: boolean }[]>`
    SELECT id, item_id, limit_taken FROM kitchen_items WHERE bill_line_id IN ${tx(billLineIds)} AND status <> 'cancelled' ORDER BY id FOR NO KEY UPDATE`;
  if (items.length === 0) return;
  const parts = await tx<{ itemId: number; limitTaken: boolean }[]>`
    SELECT item_id, limit_taken FROM kitchen_item_parts WHERE kitchen_item_id IN ${tx(items.map((k) => k.id))} AND status <> 'cancelled' ORDER BY id FOR NO KEY UPDATE`;
  const ids = [...new Set([...items, ...parts].filter((x) => x.limitTaken).map((x) => Number(x.itemId)))].sort((a, b) => a - b);
  if (ids.length) await tx`SELECT item_id FROM dish_limits WHERE item_id IN ${tx(ids)} ORDER BY item_id FOR UPDATE`;
}

/**
 * 退菜（作废餐饮明细之后，来访、账单、明细已锁）：出品单改为已退；扣过沽清的把**还没上桌**的份数加回（同一营业日的沽清）——
 * 已经上桌的不加回（前端线沽清第 2 项，需求方 2026-12-01 已定；分次上菜的按 served_qty 算剩下没上的，#332 buffet-clear-partially-served），
 * 出餐了还没点上菜的照旧算没上、加回。
 * 套餐（8.1.17 BW7）：子项单一起改已退，子项扣过的沽清按同样没上的套餐份数（× 每份几份）加回。锁的顺序：出品单 → 子项单（id 升序）→ 沽清（项目 id 升序，与下单一样）；
 * 出品单、子项单用 FOR NO KEY UPDATE（只改状态），不挡厨房屏子项单出餐时记扣料对它们的外键检查
 */
export async function cancelKitchenItem(tx: Tx, billLineId: number, reason: string, actor: Actor, at: Date) {
  const [k] = await tx<{ id: number; itemId: number; quantity: number; servedQty: number; status: KitchenStatus; businessDate: string; limitTaken: boolean }[]>`
    SELECT id, item_id, quantity, served_qty, status, business_date::text AS business_date, limit_taken FROM kitchen_items WHERE bill_line_id = ${billLineId} FOR NO KEY UPDATE`;
  if (!k || k.status === 'cancelled') return;
  const parts = await tx<{ id: number; itemId: number; perCombo: number; limitTaken: boolean }[]>`
    SELECT id, item_id, per_combo, limit_taken FROM kitchen_item_parts WHERE kitchen_item_id = ${k.id} AND status <> 'cancelled' ORDER BY id FOR NO KEY UPDATE`;
  const unserved = unservedPortions(k);
  const back = new Map<number, number>();
  if (k.limitTaken && unserved > 0) back.set(k.itemId, unserved);
  for (const p of parts) if (p.limitTaken && unserved > 0) back.set(p.itemId, (back.get(p.itemId) ?? 0) + p.perCombo * unserved);
  if (back.size) {
    const ids = [...back.keys()].sort((a, b) => a - b);
    await tx`SELECT item_id FROM dish_limits WHERE item_id IN ${tx(ids)} AND business_date = ${k.businessDate} ORDER BY item_id FOR UPDATE`;
    for (const id of ids) await tx`UPDATE dish_limits SET remaining = remaining + ${back.get(id)!} WHERE item_id = ${id} AND business_date = ${k.businessDate}`;
  }
  await tx`
    UPDATE kitchen_items SET status = 'cancelled', cancelled_at = ${at}, cancelled_by = ${actor.id}, cancel_reason = ${reason.slice(0, 200)}
    WHERE id = ${k.id}`;
  if (parts.length) {
    await tx`UPDATE kitchen_item_parts SET status = 'cancelled', cancelled_at = ${at}, cancelled_by = ${actor.id} WHERE id IN ${tx(parts.map((p) => p.id))}`;
  }
  // 餐厅第 2 批（ZB17）：这道菜打到过的每张厨房单各补一张退菜单（出品单已锁；原单还没交给打印机的不补）
  await registerKitchenChanges(tx, { kitchenItemIds: [Number(k.id)], kind: 'void', note: reason.replace(/^退菜：/, ''), at, actorId: actor.id });
}

/** 出品单还没上桌的份数：已上菜的为 0；分次上菜上了几份的减掉（出餐了还没点上菜的算没上） */
export const unservedPortions = (k: { quantity: number; servedQty: number; status: KitchenStatus }) => (k.status === 'served' ? 0 : Math.max(0, Number(k.quantity) - Number(k.servedQty)));

/** 结账前核对（只读）：这几位客人还没上的菜，结账页列出来提醒 */
export async function unservedDishesOf(db: Db, visitIds: number[]) {
  return db<{ tagCode: string; name: string; quantity: number; status: KitchenStatus }[]>`
    SELECT h.code AS tag_code, i.name, k.quantity, k.status
    FROM kitchen_items k JOIN bill_lines i ON i.id = k.bill_line_id JOIN visits v ON v.id = k.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE k.visit_id IN ${db(visitIds)} AND k.status IN ('queued', 'cooking', 'done') ORDER BY k.id`;
}

// ───────────────────────── 厨房屏、点单页 ─────────────────────────

const guestName = (memberName: string | null, label: string) => memberName ?? (label || '散客');
/** 默认价格档（标准 → 专业 → 优选中第一个提供的）的单价 */
const defaultPrice = (prices: TierPrice[]) => {
  const tier = defaultTier(prices);
  return prices.find((p) => p.tier === tier)?.price ?? prices[0]!.price;
};

/** 这家店给档口配出单打印机（一店一档口一行；已核对过是本店能用的小票机） */
async function setStationPrinter(tx: Tx, stationId: number, deviceId: number, staffId: number) {
  await tx`
    INSERT INTO kitchen_station_printers (store_id, station_id, device_id, updated_by) VALUES (${currentStoreId()}, ${stationId}, ${deviceId}, ${staffId})
    ON CONFLICT (store_id, station_id) DO UPDATE SET device_id = EXCLUDED.device_id, updated_by = EXCLUDED.updated_by, updated_at = now()`;
}

async function stationsWithCount(db: Db): Promise<KitchenStation[]> {
  // 餐厅第 1 批：带上这家店给档口配的出单打印机与它现在怎样（后台档口页、厨房屏用；档口全公司一套，打印机各店各配）
  return db<KitchenStation[]>`
    SELECT s.id, s.name, s.sort_order, s.active, s.parent_id,
           (SELECT count(*) FROM service_items i WHERE i.station_id = s.id AND i.active)::int AS item_count,
           sp.device_id AS printer_device_id, d.name AS printer_name, d.enabled AS printer_enabled, d.status AS printer_status, d.status_code AS printer_status_code
    FROM kitchen_stations s
    LEFT JOIN kitchen_station_printers sp ON sp.station_id = s.id AND sp.store_id = ${currentStoreId()}
    LEFT JOIN devices d ON d.id = sp.device_id
    ORDER BY s.sort_order, s.id`;
}

/**
 * 菜品的售卖时间（点单页灰显、写几点卖）：菜单配置第 3a 批（MC8）起勾了餐段的按餐段算（勾了全天的不带），
 * 没勾的照旧带自己设的售卖时段（没设的不带）
 */
function saleFields(item: { salePeriods: SalePeriod[] | null; saleWindows: DishWindow[] | null }, mealPeriods: MealPeriod[], minute: number | null) {
  if (item.salePeriods) {
    if (item.salePeriods.includes('all')) return { salePeriods: item.salePeriods };
    const windows = effectiveSaleWindows(item, mealPeriods);
    return { salePeriods: item.salePeriods, saleWindows: windows, offSale: minute !== null && !onSaleNow(item, mealPeriods, minute) };
  }
  if (!item.saleWindows || item.saleWindows.length === 0) return {};
  return { saleWindows: item.saleWindows, offSale: minute !== null && !onSaleAt(item.saleWindows, minute) };
}

/**
 * 进厨房的在售菜品、默认价格档的单价、今天的沽清与点单分类（8.1.7：后台没设的按默认归；8.1.39 按后台设的小分类）。
 * 带了 clock 的（点单页、厨房屏）：设了售卖时段的标出此刻卖不卖（offSale），设了档口时段的写此刻到哪个档口（8.1.39）
 */
export async function kitchenDishes(db: Db, today: string, clock?: DiningClock): Promise<MenuDish[]> {
  const rows = await db<
    {
      id: number;
      name: string;
      category: string;
      prices: TierPrice[];
      stationId: number;
      stationName: string;
      remaining: number | null;
      diningOutlet: string | null;
      diningGroup: string;
      catalogCategory: MenuDish['catalogCategory'];
      priceMode: PriceMode;
      saleWindows: DishWindow[] | null;
      salePeriods: string[] | null;
    }[]
  >`
    SELECT i.id, i.name, i.category, i.station_id, s.name AS station_name, ${pricesColumn(db)} AS prices, i.sale_windows, i.sale_periods,
           (SELECT d.remaining FROM dish_limits d WHERE d.item_id = i.id AND d.business_date = ${today}) AS remaining,
           i.dining_outlet, i.dining_group, i.price_mode,
           CASE WHEN i.catalog_category_code IS NULL THEN NULL
                ELSE json_build_object('code', i.catalog_category_code, 'name', i.catalog_category_name, 'group', coalesce(i.catalog_group, ''), 'sort', coalesce(i.catalog_sort, 0)) END AS catalog_category
    FROM service_items i JOIN kitchen_stations s ON s.id = i.station_id AND s.active
    WHERE i.active AND NOT i.technician_required ORDER BY i.dish_sort NULLS LAST, s.sort_order, s.id, i.sort_order, i.id`;
  const rules = await loadDiningRules(db);
  const outlets = diningOutletsOf(rules);
  const minute = clock ? minuteOfDay(clock.at, clock.timeZone) : null;
  const windows = clock
    ? await stationWindowsOf(
        db,
        rows.map((r) => r.id),
        { activeOnly: true },
      )
    : new Map<number, DishStationWindow[]>();
  // 8.2.4：跟分组默认档口走的菜
  const byGroup = await groupStationOverrides(
    db,
    rows.map((r) => r.id),
  );
  // 8.1.17（BW10）：菜品表里排过的按排的先后（同一个小类挨在一起），没排过的在后面、照原来的顺序
  return rows.map(({ prices, diningOutlet, diningGroup, catalogCategory, saleWindows, salePeriods: rawPeriods, priceMode, ...r }) => {
    const slot = diningSlotOf({ outlet: diningOutlet, group: diningGroup, category: r.category, stationName: r.stationName }, outlets);
    // 8.1.39：此刻落在哪一段档口时段的，写那个档口
    const timed = minute === null ? undefined : windows.get(r.id)?.find((w) => inWindow(w, minute));
    // 8.1.17（BW5）：多档的菜带上各档的价，点单时弹出来选；只有一档的不带。价目表来的菜带上「餐段 → 分类」（重做第三批）
    const grouped = byGroup.get(r.id);
    return {
      ...r,
      ...(grouped ? { stationId: grouped.id, stationName: grouped.name } : {}),
      ...(timed ? { stationId: timed.stationId, stationName: timed.stationName ?? r.stationName } : {}),
      ...saleFields({ salePeriods: normalizeSalePeriods((rawPeriods ?? []).filter(isSalePeriod)), saleWindows }, rules.mealPeriods, minute),
      price: defaultPrice(prices),
      outlet: slot.outlet,
      group: slot.group,
      ...(prices.length > 1 ? { prices: sortTiers(prices) } : {}),
      ...(catalogCategory ? { catalogCategory } : {}),
      // 8.1.39：时价 / 杂项、称重的菜才带（点单页点的时候弹出来填价、斤数）
      ...(priceMode !== 'fixed' ? { priceMode } : {}),
    };
  });
}

// 手牌客人的菜显示牌号；桌台的菜（第二步）显示桌号。8.3.46：带取餐号（单号在 pickup_tickets 里唯一，一单最多一行，不会多出行）与退菜时间
const ITEM_COLUMNS = (db: Db) => db`
  k.id, k.bill_line_id, k.order_no, k.visit_id, h.code AS tag_code, v.zone, k.table_session_id, dt.name AS table_name,
  coalesce(m.name, nullif(v.guest_label, ''), tm.name, nullif(ts.guest_label, ''), '散客') AS guest, k.item_id, bl.name,
  k.quantity, k.note, k.deliver_to, k.parts, k.status, k.station_id, s.name AS station_name, k.rush_count, k.created_at, k.started_at, k.done_at, k.served_at,
  p.display_name AS posted_by_name, coalesce(v.status, ts.status) <> 'open' AS visit_closed, k.order_note, k.deliver_room,
  k.hold, k.urgent, k.takeaway, k.served_qty, k.cancelled_at, pt.pickup_no,
  si.dining_outlet AS item_outlet, si.dining_group AS item_group, si.category AS item_category, iss.name AS item_station`;
const ITEM_FROM = (db: Db) => db`
  kitchen_items k JOIN kitchen_stations s ON s.id = k.station_id
  LEFT JOIN service_items si ON si.id = k.item_id LEFT JOIN kitchen_stations iss ON iss.id = si.station_id
  JOIN bill_lines bl ON bl.id = k.bill_line_id
  LEFT JOIN visits v ON v.id = k.visit_id LEFT JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
  LEFT JOIN table_sessions ts ON ts.id = k.table_session_id LEFT JOIN dining_tables dt ON dt.id = ts.table_id
  LEFT JOIN members tm ON tm.id = ts.member_id
  LEFT JOIN pickup_tickets pt ON pt.order_no = k.order_no
  JOIN staff p ON p.id = k.created_by`;

/** 出品单查出来的菜品信息（点单分类没设的按分类、档口推断，见 diningSlotOf） */
interface ItemOutletRaw {
  itemOutlet: string | null;
  itemGroup: string | null;
  itemCategory: string | null;
  itemStation: string | null;
}

/**
 * 出品单的点单分类（8.2.30 杯贴；Codex 审查 e383bf9）：与点单页、取餐号同一个算法——设了点单分类的照设的，没设的按「调酒」分类、
 * 「水吧」档口等推断（diningSlotOf）；手工的临时项目（没有菜品）为空
 */
export function resolveItemOutlet(r: ItemOutletRaw & { itemId: number | null }, outlets: readonly DiningOutletDef[]): DiningOutlet | null {
  if (r.itemId === null) return null;
  return diningSlotOf({ outlet: r.itemOutlet, group: r.itemGroup, category: r.itemCategory, stationName: r.itemStation }, outlets).outlet;
}

const withOutlet = (rows: (KitchenItem & ItemOutletRaw)[], outlets: readonly DiningOutletDef[]): KitchenItem[] =>
  rows.map(({ itemOutlet, itemGroup, itemCategory, itemStation, ...k }) => ({ ...k, outlet: resolveItemOutlet({ itemId: k.itemId, itemOutlet, itemGroup, itemCategory, itemStation }, outlets) }));

export async function kitchenBoard(db: Db, deps: Deps): Promise<KitchenBoard> {
  const now = new Date();
  const today = await businessDate(db as Tx, deps, now);
  const rules = await loadDiningRules(db);
  const [stations, dishes, changes] = await Promise.all([stationsWithCount(db), kitchenDishes(db, today, { at: now, timeZone: deps.config.timezone }), dishLimitChanges(db, today)]);
  // 今天还在做的、出了餐还没上的，以及最近上过 / 退过的 30 道（核对用）
  const outlets = diningOutletsOf(rules);
  const open = withOutlet(
    await db<(KitchenItem & ItemOutletRaw)[]>`
      SELECT ${ITEM_COLUMNS(db)} FROM ${ITEM_FROM(db)}
      WHERE k.status IN ('queued', 'cooking', 'done') AND k.store_id = ${currentStoreId()} ORDER BY k.created_at, k.id`,
    outlets,
  );
  const recent = withOutlet(
    await db<(KitchenItem & ItemOutletRaw)[]>`
      SELECT ${ITEM_COLUMNS(db)} FROM ${ITEM_FROM(db)}
      WHERE k.business_date = ${today} AND k.status IN ('served', 'cancelled') AND k.store_id = ${currentStoreId()} ORDER BY coalesce(k.served_at, k.cancelled_at) DESC, k.id DESC LIMIT 30`,
    outlets,
  );
  // 套餐的子项单（8.1.17 BW7）：在别的档口出的。套餐那一张（屏上列着的）带上各子项做到哪了；子项单在自己的档口列到出了餐
  // （出了餐的列到套餐那一张上菜为止；「出餐即算上菜」的套餐先出了，没做完的子项照旧列着，退菜时一起退）
  const items = [...open, ...recent];
  const rawParts = await db<(KitchenPartItem & { ownHold: boolean })[]>`
    SELECT p.id, p.kitchen_item_id, k.order_no, bl.name AS combo_name, p.name, p.swapped_from, p.quantity, p.station_id, s.name AS station_name, p.status,
           h.code AS tag_code, dt.name AS table_name,
           coalesce(m.name, nullif(v.guest_label, ''), tm.name, nullif(ts.guest_label, ''), '散客') AS guest,
           k.note, k.order_note, p.created_at, p.started_at, p.done_at, coalesce(v.status, ts.status) <> 'open' AS visit_closed,
           (k.hold OR p.hold) AS hold, p.hold AS own_hold
    FROM kitchen_item_parts p JOIN kitchen_items k ON k.id = p.kitchen_item_id JOIN bill_lines bl ON bl.id = k.bill_line_id
    JOIN kitchen_stations s ON s.id = p.station_id
    LEFT JOIN visits v ON v.id = k.visit_id LEFT JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
    LEFT JOIN table_sessions ts ON ts.id = k.table_session_id LEFT JOIN dining_tables dt ON dt.id = ts.table_id LEFT JOIN members tm ON tm.id = ts.member_id
    WHERE p.split AND p.store_id = ${currentStoreId()} AND (p.status IN ('queued', 'cooking') OR p.kitchen_item_id IN ${db(items.length ? items.map((k) => k.id) : [0])})
    ORDER BY p.created_at, p.id`;
  const parts: KitchenPartItem[] = rawParts.map(({ ownHold: _own, ...p }) => p);
  const openMain = new Set(open.map((k) => k.id));
  const withTickets = (k: KitchenItem): KitchenItem => {
    const tickets = rawParts
      .filter((p) => p.kitchenItemId === k.id)
      .map((p): KitchenPartTicket => ({ id: p.id, name: p.name, quantity: p.quantity, stationId: p.stationId, stationName: p.stationName, status: p.status, ...(p.ownHold ? { hold: true } : {}) }));
    return tickets.length ? { ...k, partTickets: tickets } : k;
  };
  const [t] = await db<{ orders: number; dishes: number; served: number; cancelled: number; avgMinutes: number | null }[]>`
    SELECT count(DISTINCT order_no)::int AS orders, coalesce(sum(quantity) FILTER (WHERE status <> 'cancelled'), 0)::int AS dishes,
           coalesce(sum(quantity) FILTER (WHERE status = 'served'), 0)::int AS served,
           coalesce(sum(quantity) FILTER (WHERE status = 'cancelled'), 0)::int AS cancelled,
           round(avg(extract(epoch FROM done_at - created_at) / 60) FILTER (WHERE done_at IS NOT NULL AND status <> 'cancelled'))::int AS avg_minutes
    FROM kitchen_items WHERE business_date = ${today} AND store_id = ${currentStoreId()}`;
  return {
    serverTime: now.toISOString(),
    businessDate: today,
    rules,
    stations,
    items: items.map(withTickets),
    dishes: dishes.map((d) => ({ ...d, limitChange: changes.get(d.id) ?? null })),
    today: t!,
    parts: parts.filter((p) => p.status === 'queued' || p.status === 'cooking' || (p.status === 'done' && openMain.has(p.kitchenItemId))),
    // 餐厅第 1 批：没打出来的厨房单、档口打印机的问题（厨房屏顶上的横幅）
    print: await kitchenPrintAlerts(db, now),
  };
}

export async function diningMenu(db: Db, deps: Deps): Promise<DiningMenu> {
  const now = new Date();
  const today = await businessDate(db as Tx, deps, now);
  const { selfVoidMinutes } = await loadFrontdeskRules(db);
  // 点单页的菜单带上做法、加料、套餐内容（8.1.15 菜品管理；厨房屏 5 秒取一次的沽清列表不带）
  const dishes = await withDishOptions(db, await kitchenDishes(db, today, { at: now, timeZone: deps.config.timezone }), today);
  // 餐饮菜单与包房套餐第 1 批（RS1、RS2，docs/DINING_ROOM_SETS.md 第 3.2 节）：分区就是楼层；限了分区的菜带上分区编号，点单页按楼层只列这一层的
  const zones = await storeZones(db);
  const limits = await loadDishZoneLimits(db, zones);
  // 第 2 批：包房套餐带人数范围（套餐才查）
  const sets = await loadRoomSets(
    db,
    dishes.filter((d) => d.combo?.length).map((d) => d.id),
  );
  const extra = (d: MenuDish) => ({ ...(limits.has(d.id) ? { zoneIds: limits.get(d.id)! } : {}), ...(sets.has(d.id) ? { roomSet: sets.get(d.id)! } : {}) });
  return {
    rules: await loadDiningRules(db),
    businessDate: today,
    dishes: limits.size || sets.size ? dishes.map((d) => ({ ...d, ...extra(d) })) : dishes,
    selfVoidMinutes,
    zones: zones.map((z) => ({ id: z.id, name: z.name, active: z.active })),
  };
}

/** 点单页按手牌找在店客人：只给点单需要的信息（不含会员手机号、余额与账单） */
export async function diningGuest(db: Db, tagCode: string): Promise<DiningGuest> {
  const [v] = await db<{ visitId: number }[]>`
    SELECT v.id AS visit_id FROM visits v JOIN hand_tags h ON h.id = v.tag_id
    WHERE v.status = 'open' AND upper(h.code) = upper(${tagCode})`;
  if (v) return { ...(await diningGuestOf(db, v.visitId)), via: 'tag' };
  // 客房点餐（8.0.20）：不是手牌号的话当房号找在住的客人（住客本来就有手牌与账单，点的菜挂在那张账单上、退房时一起结）
  const [stay] = await db<{ visitId: number }[]>`
    SELECT s.visit_id FROM room_stays s JOIN rooms r ON r.id = s.room_id JOIN visits vv ON vv.id = s.visit_id
    WHERE s.status = 'open' AND vv.status = 'open' AND upper(r.room_no) = upper(${tagCode})`;
  if (stay) return { ...(await diningGuestOf(db, stay.visitId)), via: 'room' };
  throw notFound(`手牌 ${tagCode} 现在没有在店客人（也没有这个房号的在住客人），请核对`);
}

/**
 * 点单页找客人（8.1.15 块 B3）：手牌号、房号至少一样。都填时按手牌找、房号是送到哪；只填房号的按 findGuestByRoom 找这间房现在的客人；
 * 只填手牌号的照旧（手牌找不到时当房号找在住的客人）
 */
async function diningGuestFor(db: Db, q: { tag?: string; room?: string }): Promise<DiningGuest> {
  if (q.tag && q.room) {
    const visitId = await findGuestByTag(db, q.tag);
    if (!visitId) throw notFound(`手牌 ${q.tag} 现在没有在店客人，请核对`);
    return { ...(await diningGuestOf(db, visitId)), via: 'tag', deliverRoom: q.room };
  }
  if (q.room) {
    const hit = await findGuestByRoom(db, q.room);
    if (!hit) throw notFound(`房号 ${q.room} 现在没有登记的客人，请核对房号，或填手牌号`);
    return { ...(await diningGuestOf(db, hit.visitId)), via: 'room', deliverRoom: q.room };
  }
  const g = await diningGuest(db, q.tag!);
  return g.via === 'room' ? { ...g, deliverRoom: q.tag!.toUpperCase() } : g;
}

/** 这位客人在住的客房（没住店是 null） */
export async function openRoomOf(db: Db, visitId: number): Promise<string | null> {
  const [r] = await db<{ roomNo: string }[]>`
    SELECT r.room_no FROM room_stays s JOIN rooms r ON r.id = s.room_id WHERE s.visit_id = ${visitId} AND s.status = 'open' ORDER BY s.id LIMIT 1`;
  return r?.roomNo ?? null;
}

/**
 * 按来访取点单页的客人信息。下单后的回复用它：点单已经生效，不再要求客人此刻仍在店
 * （下单与回复之间客人刚好结账离店时，不能把已生效的点单说成失败；Codex 审查 PR #18）
 */
export async function diningGuestOf(db: Db, visitId: number): Promise<DiningGuest> {
  const [v] = await db<{ visitId: number; tagCode: string; zone: 'male' | 'female'; memberName: string | null; guestLabel: string; checkedInAt: string }[]>`
    SELECT v.id AS visit_id, h.code AS tag_code, v.zone, m.name AS member_name, v.guest_label, v.checked_in_at
    FROM visits v JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
    WHERE v.id = ${visitId} AND v.store_id = ${currentStoreId()}`;
  if (!v) throw notFound('来访不存在');
  const pending = await db<DiningGuest['pending']>`
    SELECT k.id, k.bill_line_id, k.item_id, l.name, k.quantity, k.note, k.status, k.rush_count, k.created_at, l.amount, l.posted_by, l.posted_at,
           l.addon_of, ${pendingAddonsColumn(db)}, k.hold, k.urgent, k.takeaway, k.served_qty, ${pendingPartsColumn(db)}
    FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id
    WHERE k.visit_id = ${v.visitId} AND k.status IN ('queued', 'cooking', 'done') ORDER BY k.id`;
  return {
    visitId: v.visitId,
    tagCode: v.tagCode,
    zone: v.zone,
    guest: guestName(v.memberName, v.guestLabel),
    checkedInAt: v.checkedInAt,
    pending,
    roomNo: await openRoomOf(db, v.visitId),
  };
}

const KITCHEN_ACTIONS = ['start', 'done', 'serve', 'undo'] as const;
type KitchenAction = (typeof KITCHEN_ACTIONS)[number];

/**
 * 厨房屏：开始做、出餐、上菜、撤回一步（点错了）；规则「出餐即算上菜」时出餐直接记为已上菜。
 * from：页面上看到的状态，与现在不同就拒绝（连点两下「撤回」不会退两步）；
 * servedOnly：只有点单权限的服务员只能上菜、撤回上菜（在锁内判断，不会被别人刚撤回的状态带过去）。
 */
export async function kitchenAction(
  deps: Deps,
  id: number,
  action: KitchenAction,
  ctx: OpContext,
  opts: {
    from?: KitchenStatus;
    servedOnly?: boolean;
    /** 8.2.30 分次上菜：这次上几份；不带 = 上齐 */
    quantity?: number;
    /** 8.2.30 分次上菜：页面看到的已上份数，与现在不同就拒绝（回复丢了重提、连点两下不会多上一份；Codex 审查 06b2eee） */
    servedQty?: number;
  } = {},
) {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    const [k] = await tx<{ status: KitchenStatus; startedAt: string | null; orderNo: string; hold: boolean; quantity: number; servedQty: number }[]>`
      SELECT status, started_at, order_no, hold, quantity, served_qty FROM kitchen_items WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!k) throw notFound('出品单不存在');
    if (k.status === 'cancelled') throw conflict('DISH_CANCELLED', '这道菜已经退了，请刷新');
    const rules = await loadDiningRules(tx);
    const stale = () => conflict('DISH_CHANGED', '这道菜的状态刚刚变了，请刷新');
    if (opts.from && opts.from !== k.status) throw stale();
    // 撤回已出餐的（Codex 审查 1d6d77e）：同样按看到的已上份数核对——两台终端都拿着「已上 1 份」点撤回，第一下撤回上的份数，
    // 第二下不能接着把整道退回制作中（还冲回扣料）。没带已上份数的当作看到 0 份（老页面没先上过几份，照旧撤回出餐）
    const seenServed = opts.servedQty ?? (action === 'undo' && opts.from === 'done' ? 0 : undefined);
    if (seenServed !== undefined && seenServed !== k.servedQty) throw stale();
    if (opts.servedOnly && (action === 'start' || action === 'done' || (action === 'undo' && k.status !== 'served'))) {
      throw new AppError(403, 'KITCHEN_ONLY', action === 'undo' ? '撤回出餐、撤回开始做由厨房在出品屏上操作' : '开始做、出餐由厨房在出品屏上操作');
    }
    // 8.2.30 等叫：服务员点「起菜」之前厨房不做
    if (k.hold && (action === 'start' || action === 'done')) throw conflict('DISH_HELD', '这道菜在等叫，服务员点「起菜」以后再做');
    if (action === 'start') {
      if (k.status !== 'queued') throw stale();
      await tx`UPDATE kitchen_items SET status = 'cooking', started_at = ${at}, started_by = ${ctx.actor.id} WHERE id = ${id}`;
    } else if (action === 'done') {
      if (k.status !== 'queued' && k.status !== 'cooking') throw stale();
      await tx`UPDATE kitchen_items SET status = 'done', done_at = ${at}, done_by = ${ctx.actor.id} WHERE id = ${id}`;
      // 规则「出餐即算上菜」：不用服务员再点上菜（包房套餐里单独等叫着的随之起菜，2026-12-12 RS4）
      if (!rules.trackServed) {
        await tx`UPDATE kitchen_items SET status = 'served', served_at = ${at}, served_by = ${ctx.actor.id} WHERE id = ${id}`;
        await releaseHeldParts(tx, id, at, ctx.actor.id);
      }
      // 套餐跟着这一张出的子项（8.1.17：与套餐同一个档口）一起算出餐
      const following = await tx<{ id: number }[]>`
        UPDATE kitchen_item_parts SET status = 'done', done_at = ${at}, done_by = ${ctx.actor.id}
        WHERE kitchen_item_id = ${id} AND NOT split AND status IN ('queued', 'cooking') RETURNING id`;
      // 扣库存（8.0.20）：出品完成时按用料记「该扣多少」（只插入；每分钟的任务再开耗用单）；跟着出的子项按各自的用料（8.1.17）
      await recordRecipeUsage(tx, [id]);
      await recordPartUsage(
        tx,
        following.map((p) => Number(p.id)),
      );
    } else if (action === 'serve') {
      if (k.status !== 'done') throw stale();
      // 8.2.30 分次上菜：一行几份可以先上几份，上齐了才算已上菜
      const left = k.quantity - k.servedQty;
      const q = opts.quantity ?? left;
      if (q < 1 || q > left) throw unprocessable('SERVE_QTY', `这道菜还有 ${left} 份没上，这次上 1–${left} 份`);
      if (q < left) await tx`UPDATE kitchen_items SET served_qty = served_qty + ${q} WHERE id = ${id}`;
      else {
        await tx`UPDATE kitchen_items SET status = 'served', served_qty = quantity, served_at = ${at}, served_by = ${ctx.actor.id} WHERE id = ${id}`;
        // 包房套餐上齐了：单独等叫着的那几道随之起菜（2026-12-12 RS4）
        await releaseHeldParts(tx, id, at, ctx.actor.id);
      }
    } else {
      // 撤回一步：已上菜 → 已出餐 → 制作中（开始过）/ 待做 → 待做；分次上了几份的先撤回上的份数（8.2.30）
      if (k.status === 'served') {
        await tx`UPDATE kitchen_items SET status = 'done', served_qty = 0, served_at = NULL, served_by = NULL WHERE id = ${id}`;
      } else if (k.status === 'done' && k.servedQty > 0) {
        await tx`UPDATE kitchen_items SET served_qty = 0 WHERE id = ${id}`;
      } else if (k.status === 'done') {
        await tx`
          UPDATE kitchen_items SET status = ${k.startedAt ? 'cooking' : 'queued'}, done_at = NULL, done_by = NULL WHERE id = ${id}`;
        // 跟着出的子项（8.1.17）也回到待做
        await tx`
          UPDATE kitchen_item_parts SET status = 'queued', done_at = NULL, done_by = NULL, started_at = NULL, started_by = NULL
          WHERE kitchen_item_id = ${id} AND NOT split AND status = 'done'`;
        // 扣库存（8.0.20）：撤回出品完成，记一条冲回（套餐自己的与跟着出的子项）
        await reverseRecipeUsage(tx, id);
      } else if (k.status === 'cooking') {
        await tx`UPDATE kitchen_items SET status = 'queued', started_at = NULL, started_by = NULL WHERE id = ${id}`;
      } else {
        throw conflict('DISH_CHANGED', '还没开始做，没有可以撤回的');
      }
    }
  });
}

const PART_ACTIONS = ['start', 'done', 'undo'] as const;
type PartAction = (typeof PART_ACTIONS)[number];

/**
 * 套餐在别的档口出的子项单（8.1.17 BW7）：开始做、出餐、撤回一步（只有厨房的岗位）。只锁这一张子项单一行；
 * 出餐时按这一样的用料记「该扣多少」，撤回出餐记一条冲回。上菜在套餐那一张（主档口）上点
 */
export async function kitchenPartAction(deps: Deps, id: number, action: PartAction, ctx: OpContext, opts: { from?: KitchenPartStatus } = {}) {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    // 8.2.30 等叫（Codex 审查 06b2eee）：套餐那一张在等叫时，别的档口的子项也不做。按「出品单 → 子项单」的顺序先给套餐那一张加 KEY SHARE
    // （与标等叫的 FOR UPDATE 串行：标等叫时核对子项都还没开始做；不挡退菜的 FOR NO KEY UPDATE），再锁子项单
    const [parent] = await tx<{ hold: boolean }[]>`
      SELECT k.hold FROM kitchen_items k WHERE k.id = (SELECT kitchen_item_id FROM kitchen_item_parts WHERE id = ${id} AND store_id = ${currentStoreId()}) FOR KEY SHARE OF k`;
    if (parent?.hold && (action === 'start' || action === 'done')) throw conflict('DISH_HELD', '这份套餐在等叫，服务员点「起菜」以后再做');
    const [p] = await tx<{ status: KitchenPartStatus; startedAt: string | null; split: boolean; hold: boolean }[]>`
      SELECT status, started_at, split, hold FROM kitchen_item_parts WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!p || !p.split) throw notFound('子项单不存在');
    if (p.status === 'cancelled') throw conflict('DISH_CANCELLED', '这道菜已经退了，请刷新');
    // 包房套餐拆分等叫（2026-12-12，RS4）：这一道单独等叫着的，起菜以后再做
    if (p.hold && (action === 'start' || action === 'done')) throw conflict('DISH_HELD', '这道菜在等叫，服务员点「起菜」以后再做');
    const stale = () => conflict('DISH_CHANGED', '这道菜的状态刚刚变了，请刷新');
    if (opts.from && opts.from !== p.status) throw stale();
    if (action === 'start') {
      if (p.status !== 'queued') throw stale();
      await tx`UPDATE kitchen_item_parts SET status = 'cooking', started_at = ${at}, started_by = ${ctx.actor.id} WHERE id = ${id}`;
    } else if (action === 'done') {
      if (p.status === 'done') throw stale();
      await tx`UPDATE kitchen_item_parts SET status = 'done', done_at = ${at}, done_by = ${ctx.actor.id} WHERE id = ${id}`;
      await recordPartUsage(tx, [id]);
    } else if (p.status === 'done') {
      await tx`UPDATE kitchen_item_parts SET status = ${p.startedAt ? 'cooking' : 'queued'}, done_at = NULL, done_by = NULL WHERE id = ${id}`;
      await reversePartUsage(tx, id);
    } else if (p.status === 'cooking') {
      await tx`UPDATE kitchen_item_parts SET status = 'queued', started_at = NULL, started_by = NULL WHERE id = ${id}`;
    } else {
      throw conflict('DISH_CHANGED', '还没开始做，没有可以撤回的');
    }
  });
}

/** 催单：服务员按客人催，厨房屏上这道菜标出催了几次 */
export async function rushDish(deps: Deps, id: number, ctx: OpContext) {
  const at = ctx.at ?? new Date();
  const [k] = await deps.sql<{ id: number }[]>`
    UPDATE kitchen_items SET rush_count = rush_count + 1, rushed_at = ${at} WHERE id = ${id} AND status IN ('queued', 'cooking') RETURNING id`;
  if (!k) throw conflict('DISH_CHANGED', '这道菜已经出餐或退了，不用催了');
}

const LimitInput = z.object({
  /** 今天还剩几份；0 为沽清，null 为不限量（取消沽清） */
  remaining: z.number('份数必须是整数').int('份数必须是整数').min(0, '份数不能为负').max(9999, '份数最多 9999').nullable(),
});

/** 设沽清：今天还剩几份（0 为沽清）；取消后不限量。记审计 */
export async function setDishLimit(deps: Deps, itemId: number, raw: unknown, ctx: OpContext) {
  const { remaining } = parse(LimitInput, raw);
  await deps.sql.begin(async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const [item] = await tx<{ name: string; stationId: number | null }[]>`SELECT name, station_id FROM service_items WHERE id = ${itemId}`;
    if (!item) throw notFound('菜品不存在');
    if (item.stationId === null) throw unprocessable('DISH_NOT_KITCHEN', `「${item.name}」不进厨房，不用沽清`);
    if (remaining === null) {
      await tx`DELETE FROM dish_limits WHERE item_id = ${itemId}`;
    } else {
      await tx`
        INSERT INTO dish_limits (item_id, business_date, remaining, updated_at, updated_by) VALUES (${itemId}, ${today}, ${remaining}, ${at}, ${ctx.actor.id})
        ON CONFLICT (item_id) DO UPDATE SET business_date = EXCLUDED.business_date, remaining = EXCLUDED.remaining,
          updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'dish_limit_set',
      targetType: 'item',
      targetId: itemId,
      detail: { name: item.name, remaining, summary: remaining === null ? `取消「${item.name}」的沽清` : remaining === 0 ? `「${item.name}」沽清` : `「${item.name}」限量 ${remaining} 份` },
      ip: ctx.ip,
      businessDate: today,
    });
  });
}

// ───────────────────────── 后台「餐饮」 ─────────────────────────

export async function diningAdmin(db: Db): Promise<DiningAdmin> {
  const [meta] = await db<{ updatedAt: string; updatedBy: string | null }[]>`
    SELECT s.updated_at, st.display_name AS updated_by FROM settings s LEFT JOIN staff st ON st.id = s.updated_by WHERE s.key = 'dining_rules'`;
  const items = await db<
    {
      id: number;
      name: string;
      category: string;
      prices: TierPrice[];
      stationId: number | null;
      technicianRequired: boolean;
      stationName: string | null;
      diningOutlet: string | null;
      diningGroup: string;
    }[]
  >`
    SELECT i.id, i.name, i.category, i.station_id, i.technician_required, ${pricesColumn(db)} AS prices,
           s.name AS station_name, i.dining_outlet, i.dining_group
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id
    WHERE i.active ORDER BY i.sort_order, i.id`;
  const rules = await loadDiningRules(db);
  const outlets = diningOutletsOf(rules);
  return {
    // 餐厅第 1 批：档口可以选的出单打印机、打印方式（本机打印时厨房单不出）
    printers: await kitchenPrinterOptions(db),
    printMode: (await loadSettings(db)).printMode,
    rules,
    rulesUpdatedAt: meta?.updatedAt ? new Date(meta.updatedAt).toISOString() : null,
    rulesUpdatedBy: meta?.updatedBy ?? null,
    stations: await stationsWithCount(db),
    // 餐厅第 2 批：这家店的传菜方案与传菜口、区域打印机
    pass: await kitchenPassConfig(db),
    // 水吧下单自动出杯贴（店主 2026-12-12）：这家店选的杯贴标签机、可以选的标签打印机
    cupLabels: await cupLabelConfig(db),
    labelPrinters: await labelPrinterOptions(db),
    items: items.map(({ prices, stationName, diningOutlet, diningGroup, ...r }) => {
      const { assigned, ...slot } = diningSlotOf({ outlet: diningOutlet, group: diningGroup, category: r.category, stationName }, outlets);
      return { ...r, price: defaultPrice(prices), slot, slotAssigned: assigned };
    }),
  };
}

/** 和钱有关的几项的叫法（拒绝时的提示用） */
const OWNER_ONLY_RULE_LABELS: Record<(typeof OWNER_ONLY_DINING_RULES)[number], string> = {
  enabled: '餐饮功能开关',
  voidFreeCents: '小额退菜上限',
  serviceFeeBp: '服务费',
  serviceFeeScope: '服务费用在哪些桌',
  returnWindowMinutes: '返台时限',
  firstCupFree: '水吧首杯免费',
};
const RulesInput = z.object({
  enabled: z.boolean(),
  trackServed: z.boolean(),
  warnMinutes: z.number('分钟数必须是整数').int('分钟数必须是整数').min(1, '至少 1 分钟').max(180, '最多 180 分钟'),
  // 8.0.8：桌台点单开关（A05）、小额退菜上限（B02）
  tablesEnabled: z.boolean(),
  voidFreeCents: z
    .number('金额必须是整数（分）')
    .int('金额必须是整数（分）')
    .min(0, '不能小于 0')
    .max(MAX_VOID_FREE_CENTS, `最多 ¥${MAX_VOID_FREE_CENTS / 100}`),
  // 8.1.15（块 B1）：结账以后桌台先待清台
  clearAfterCheckout: z.boolean(),
  // 8.1.17（BW-2）：维修到点自动恢复、待清台多久算久了
  autoRestore: z.boolean(),
  dirtyAlertMinutes: z.number('分钟数必须是整数').int('分钟数必须是整数').min(1, '至少 1 分钟').max(MAX_DIRTY_ALERT_MINUTES, `最多 ${MAX_DIRTY_ALERT_MINUTES} 分钟`),
  // 8.1.39（R4）：餐厅、水吧的小分类
  outletGroups: OutletGroupsInput,
  // 8.2.4：门店的服务费默认、用在哪些桌；已结账的包房单多久以内能返台
  serviceFeeBp: z.number('服务费比例不正确').int('服务费比例不正确').min(0, '服务费比例不能是负数').max(MAX_SERVICE_FEE_BP, '服务费最多 30%'),
  serviceFeeScope: z.enum(['rooms', 'all'], '服务费用在哪些桌不正确'),
  returnWindowMinutes: z.number('分钟数必须是整数').int('分钟数必须是整数').min(1, '至少 1 分钟').max(MAX_RETURN_WINDOW_MINUTES, `最多 ${MAX_RETURN_WINDOW_MINUTES} 分钟`),
  // 8.2.19：水吧首杯免费
  firstCupFree: z.boolean(),
  // 菜单配置第 3a 批（MC16）：餐厅点单必须填桌号
  requireTable: z.boolean(),
  // 8.2.8：餐厅的餐段与裸票餐费（四段各一条，价钱 0 = 这一段不供餐）
  mealPeriods: z
    .array(
      z.object({
        key: z.enum(MEAL_PERIOD_KEYS, '餐段不正确'),
        start: z.number('时间不正确').int('时间不正确').min(0, '时间不正确').max(1439, '时间不正确'),
        end: z.number('时间不正确').int('时间不正确').min(0, '时间不正确').max(1439, '时间不正确'),
        price: z.number('餐费必须是整数（分）').int('餐费必须是整数（分）').min(0, '餐费不能是负数').max(1_000_000, '餐费最多 ¥10,000'),
        // 1205-00：票不含这一餐的能不能照价单买（false =「不单独计费」）；旧页面不带的照以前都能单买
        sellAlone: z.boolean('单独卖不正确').default(true),
      }),
    )
    .length(MEAL_PERIOD_KEYS.length, '四个餐段都要填')
    .refine((ps) => new Set(ps.map((p) => p.key)).size === ps.length, '餐段重复了')
    .refine((ps) => ps.every((p) => p.start !== p.end), '餐段的开始和结束不能是同一时间'),
});
const StationInput = z.object({
  name: z.string().trim().min(1, '请填写档口名称').max(MAX_STATION_NAME, `档口名称最多 ${MAX_STATION_NAME} 字`),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  active: z.boolean().default(true),
  /** 餐厅第 1 批：出单打印机（null 为不出纸单；不带为不改） */
  printerDeviceId: z.number().int().positive().nullable().optional(),
  /** 餐厅第 2 批：上级档口（只一层；null 为没有上级；不带为不改） */
  parentId: z.number().int().positive().nullable().optional(),
});
/**
 * 菜品的出品档口与点单分类（8.1.7）：两样都可以不带（不带的不改），至少带一样。
 * slot 是点单分类的编码（restaurant:餐饮、water:调酒、fruit……），null 为「按默认归」（清掉设过的）
 */
const ItemsInput = z.object({
  items: z
    .array(
      z
        .object({
          id: z.number().int().positive(),
          stationId: z.number().int().positive().nullable().optional(),
          slot: z
            .string()
            .max(40)
            .nullable()
            .optional()
            // 8.1.39：小分类按后台设的名单，在事务里核对（这里只看样子）
            .refine((v) => v === undefined || v === null || isDiningOutlet(splitSlotKey(v).outlet), '点单分类不对，请刷新后重试'),
        })
        .refine((i) => i.stationId !== undefined || i.slot !== undefined, '没有要调整的内容'),
    )
    .min(1, '没有要调整的菜品')
    .max(500),
});

export function registerDiningRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 8.1.39（餐饮 B）：小分类名单、前台结账核对的只看餐饮
  registerDiningV8139Routes(app, deps);
  // 8.2.4：菜单分组的默认档口、菜品「单独设档口」
  registerDiningV8224Routes(app, deps);

  // 后台「餐饮 → 餐饮设置」：规则（店主；菜单配置第 1 批起「餐饮设置」也能改不碰钱的那些项）、出品档口与菜品的档口（管理价目或餐饮设置）
  app.get('/api/admin/dining', { preHandler: guardAny('settings.manage', 'catalog.manage', 'dining.settings') }, async () => diningAdmin(sql));

  app.put('/api/admin/dining/rules', { preHandler: guardAny('settings.manage', 'dining.settings') }, async (req) => {
    const ownerOnly = !can(req.actor, 'settings.manage');
    await saveRuleSetting(
      sql,
      'dining_rules',
      loadDiningRules,
      async (before, tx) => {
        const parsed = parse(RulesInput, { ...before, ...parse(RulesInput.partial(), req.body) });
        // 菜单配置第 1 批（MC24）：只有「餐饮设置」的人改到和钱有关的项一律拒绝（照存进来的值比，没改的照常带着）
        if (ownerOnly) {
          const was = parse(RulesInput, before);
          const touched = OWNER_ONLY_DINING_RULES.filter((k) => JSON.stringify(parsed[k]) !== JSON.stringify(was[k]));
          if (touched.length) throw forbidden(`${touched.map((k) => OWNER_ONLY_RULE_LABELS[k]).join('、')}只有能「修改经营规则设置」的人能改`);
          // 菜单配置第 2 批（MC9、MC24）：餐段的起止时间归「餐饮设置」，餐费与「单独卖」照旧只有店主
          const priced = mealPriceChanges(was.mealPeriods, parsed.mealPeriods);
          if (priced.length) throw forbidden(`${priced.map((k) => MEAL_PERIOD_LABELS[k]).join('、')}的餐费、单独卖只有能「修改经营规则设置」的人能改（起止时间可以改）`);
        }
        // 8.1.39（R4）：删掉、改名的小分类还有菜在用的不让存
        await assertGroupsUnused(tx, before, parsed);
        // 8.2.4：分组默认档口在「档口与出品」里单独改，保存餐饮规则不动它
        return { ...parsed, groupStations: before.groupStations };
      },
      ctxOf(req),
    );
    return diningAdmin(sql);
  });

  app.post('/api/admin/dining/stations', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    const s = parse(StationInput, req.body);
    await sql.begin(async (tx) => {
      const [dup] = await tx<{ id: number }[]>`SELECT id FROM kitchen_stations WHERE lower(btrim(name)) = lower(${s.name})`;
      if (dup) throw conflict('STATION_NAME_TAKEN', `已有档口「${s.name}」`);
      // 餐厅第 2 批：挂到哪个总档口下面（先锁住上级，核对只一层）
      await lockStationForParent(tx, null, s.parentId ?? null);
      await assertStationPrinter(tx, s.printerDeviceId ?? null);
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO kitchen_stations (name, sort_order, active, created_by, parent_id)
        VALUES (${s.name}, ${s.sortOrder}, ${s.active}, ${req.actor.id}, ${s.parentId ?? null}) RETURNING id`;
      if (s.printerDeviceId) await setStationPrinter(tx, row!.id, s.printerDeviceId, req.actor.id);
      await writeAudit(tx, { staffId: req.actor.id, action: 'kitchen_station_saved', targetType: 'kitchen_station', targetId: row!.id, detail: { summary: `新建出品档口「${s.name}」` }, ip: req.ip });
    });
    return diningAdmin(sql);
  });

  app.put('/api/admin/dining/stations/:id', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const s = parse(StationInput, req.body);
    await sql.begin(async (tx) => {
      // 档口行（自己和新的上级，按 id 升序）锁住以后核对只一层（餐厅第 2 批）
      const { parentId: curParent } = await lockStationForParent(tx, id, s.parentId ?? null);
      const [cur] = await tx<{ name: string }[]>`SELECT name FROM kitchen_stations WHERE id = ${id}`;
      if (!cur) throw notFound('档口不存在');
      const parent = s.parentId === undefined ? curParent : s.parentId;
      // 这家店给这个档口配的出单打印机（档口行锁住以后读；各店各一行）
      const [had] = await tx<{ deviceId: number; printerName: string }[]>`
        SELECT sp.device_id, d.name AS printer_name FROM kitchen_station_printers sp JOIN devices d ON d.id = sp.device_id
        WHERE sp.store_id = ${currentStoreId()} AND sp.station_id = ${id} FOR UPDATE OF sp`;
      const curPrinter = had ? Number(had.deviceId) : null;
      const [dup] = await tx<{ id: number }[]>`SELECT id FROM kitchen_stations WHERE lower(btrim(name)) = lower(${s.name}) AND id <> ${id}`;
      if (dup) throw conflict('STATION_NAME_TAKEN', `已有档口「${s.name}」`);
      // 餐厅第 1 批：出单打印机（不带的不改）
      const printer = s.printerDeviceId === undefined ? curPrinter : s.printerDeviceId;
      const printerChanged = printer !== curPrinter;
      if (printerChanged) {
        await assertStationPrinter(tx, printer);
        if (printer === null) await tx`DELETE FROM kitchen_station_printers WHERE store_id = ${currentStoreId()} AND station_id = ${id}`;
        else await setStationPrinter(tx, id, printer, req.actor.id);
      }
      await tx`
        UPDATE kitchen_stations SET name = ${s.name}, sort_order = ${s.sortOrder}, active = ${s.active}, parent_id = ${parent}, updated_at = now() WHERE id = ${id}`;
      const [next] = printerChanged && printer !== null ? await tx<{ name: string }[]>`SELECT name FROM devices WHERE id = ${printer}` : [];
      const printerText = printerChanged ? `，本店出单打印机 ${had?.printerName ?? '不出纸单'} → ${next?.name ?? '不出纸单'}` : '';
      const parentNames = new Map(
        (await tx<{ id: number; name: string }[]>`SELECT id, name FROM kitchen_stations WHERE id IN ${tx([curParent ?? 0, parent ?? 0])}`).map((r) => [Number(r.id), r.name]),
      );
      const parentText = parent !== curParent ? `，上级档口 ${curParent ? parentNames.get(curParent) : '没有'} → ${parent ? parentNames.get(parent) : '没有'}` : '';
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'kitchen_station_saved',
        targetType: 'kitchen_station',
        targetId: id,
        detail: { summary: `修改出品档口「${cur.name}」${cur.name !== s.name ? ` → 「${s.name}」` : ''}${s.active ? '' : '（停用）'}${printerText}${parentText}`.slice(0, 200) },
        ip: req.ip,
      });
    });
    return diningAdmin(sql);
  });

  // 餐厅第 2 批：这家店的传菜方案（不出 / 传菜口 / 区域）与各自配的打印机，整份换掉（与档口的出单打印机同一个权限）
  app.put('/api/admin/dining/pass', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    await sql.begin(async (tx) => saveKitchenPass(tx, req.body, ctxOf(req)));
    return diningAdmin(sql);
  });

  // 水吧下单自动出杯贴（店主 2026-12-12）：这家店的杯贴打到哪台标签机（与传菜方案同一个权限）
  app.put('/api/admin/dining/cup-printer', { preHandler: guardAny('catalog.manage', 'dining.settings') }, async (req) => {
    await sql.begin(async (tx) => saveCupLabelConfig(tx, req.body, ctxOf(req)));
    return diningAdmin(sql);
  });

  // 菜品的出品档口与点单分类（8.1.7）：只提交要改的菜品（按项目 id 升序加锁）
  app.put('/api/admin/dining/items', { preHandler: guard('catalog.manage') }, async (req) => {
    const { items } = parse(ItemsInput, req.body);
    const ids = [...new Set(items.map((i) => i.id))];
    if (ids.length !== items.length) throw unprocessable('DUPLICATE_ITEM', '同一道菜提交了两次');
    await sql.begin(async (tx) => {
      const rows = await tx<{ id: number; name: string; category: string; stationId: number | null; technicianRequired: boolean; diningOutlet: string | null; diningGroup: string }[]>`
        SELECT id, name, category, station_id, technician_required, dining_outlet, dining_group FROM service_items WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
      if (rows.length !== ids.length) throw notFound('有菜品不存在，请刷新后重试');
      const tech = rows.find((r) => r.technicianRequired && items.some((i) => i.id === r.id && i.stationId !== undefined && i.stationId !== null));
      if (tech) throw unprocessable('ITEM_NEEDS_TECHNICIAN', `「${tech.name}」需要技师，不进厨房；要进厨房请先在「技师」里取消「需要技师」`);
      const stationIds = [...new Set(items.flatMap((i) => (i.stationId === undefined || i.stationId === null ? [] : [i.stationId])))];
      const stations = stationIds.length ? await tx<{ id: number; name: string }[]>`SELECT id, name FROM kitchen_stations WHERE id IN ${tx(stationIds)}` : [];
      if (stations.length !== stationIds.length) throw notFound('有档口不存在，请刷新后重试');
      const byId = new Map(items.map((i) => [i.id, i]));
      const outlets = diningOutletsOf(await loadDiningRules(tx));

      // 出品档口：带了而且变了的
      const wantStation = (r: (typeof rows)[number]) => byId.get(r.id)!.stationId;
      const stationChanged = rows.filter((r) => wantStation(r) !== undefined && r.stationId !== wantStation(r));
      for (const r of stationChanged) {
        const to = wantStation(r)!;
        // 8.2.4：换到的不是分组的默认档口就记成「单独设」，是分组默认（或分组没设）的跟分组
        const slot = diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: stations.find((x) => x.id === to)?.name ?? null }, outlets);
        await tx`UPDATE service_items SET station_id = ${to}, station_pinned = ${to === null ? false : await pinnedForStation(tx, slot, to)}, updated_at = now() WHERE id = ${r.id}`;
      }
      if (stationChanged.length) {
        const name = (sid: number | null) => (sid === null ? '不进厨房' : stations.find((s) => s.id === sid)!.name);
        await writeAudit(tx, {
          staffId: req.actor.id,
          action: 'items_station_updated',
          targetType: 'item',
          detail: {
            summary: stationChanged
              .map((r) => `${r.name} → ${name(wantStation(r)!)}`)
              .join('；')
              .slice(0, 500),
          },
          ip: req.ip,
        });
      }

      // 点单分类（8.1.7）：带了而且变了的；null 为清掉、按默认归
      const wantSlot = (r: (typeof rows)[number]) => {
        const v = byId.get(r.id)!.slot;
        if (v === undefined || v === null) return v;
        const slot = parseSlotKey(v, outlets);
        if (!slot) throw new AppError(400, 'DINING_SLOT_UNKNOWN', `点单分类不对：「${v}」不在现在的小分类名单里，请刷新后重试`);
        return slot;
      };
      const slotChanged = rows.filter((r) => {
        const w = wantSlot(r);
        if (w === undefined) return false;
        return w === null ? r.diningOutlet !== null : r.diningOutlet !== w.outlet || r.diningGroup !== w.group;
      });
      for (const r of slotChanged) {
        const w = wantSlot(r)!;
        await tx`UPDATE service_items SET dining_outlet = ${w?.outlet ?? null}, dining_group = ${w?.group ?? ''}, updated_at = now() WHERE id = ${r.id}`;
      }
      if (slotChanged.length) {
        await writeAudit(tx, {
          staffId: req.actor.id,
          action: 'items_slot_updated',
          targetType: 'item',
          detail: {
            summary: slotChanged
              .map((r) => {
                const w = wantSlot(r);
                return `${r.name} → ${w ? slotLabel(w) : '按默认'}`;
              })
              .join('；')
              .slice(0, 500),
          },
          ip: req.ip,
        });
      }
    });
    return diningAdmin(sql);
  });

  // 点单页：菜单与沽清、按手牌找客人、下单（挂账）、催单
  // 8.0.8：前台「加项目」看余量（B03）、退菜看小额上限（B02）、收银与看日结的看桌台点单开没开（A05），都读这一份
  app.get('/api/dining/menu', { preHandler: guardAny('dining.order', 'dining.kitchen', 'frontdesk.operate', 'frontdesk.checkout', 'ledger.export', 'report.executive') }, async () =>
    diningMenu(sql, deps),
  );

  // 8.1.15（块 B3）：手牌号（tag）、房号（room）至少带一样；只带 tag 的照旧
  app.get('/api/dining/guest', { preHandler: guard('dining.order') }, async (req) => {
    const q = parse(
      z.object({ tag: z.string().trim().max(16).optional(), room: DeliverRoomField }).refine((v) => !!v.tag || !!v.room, '请输入手牌号或房号'),
      req.query ?? {},
    );
    return diningGuestFor(sql, { ...(q.tag ? { tag: q.tag } : {}), ...(q.room ? { room: q.room } : {}) });
  });

  // 下单就是挂账（断网后的「结果待确认」按前台的操作编号查回、作废）。8.1.15（块 B3）起按出品口逐行核对「在某个出品口下单」，
  // 不再另要「前台挂账」（康美部只有水吧、果吧的下单权限）；只填房号找到的客人在挂账的事务里再核对一次这间房还是他
  app.post('/api/dining/orders', { preHandler: guard('dining.order') }, async (req) => {
    const body = parse(z.object({ visitId: z.number('请先选客人').int().positive('请先选客人'), toRoom: z.boolean().optional() }).passthrough(), req.body);
    const { postCharges } = await import('./frontdesk/bills');
    const order = await prepareDiningOrder(sql, req.actor, req.body);
    // 客房点餐（8.0.20）：送到客房的，出品单上写房号。住哪间在挂账的事务里、核对完操作编号之后才查（见 PostOptions.toRoom）
    const visitId = body.visitId;
    const toRoom = body.toRoom
      ? async (tx: Tx) => {
          const roomNo = await openRoomOf(tx, visitId);
          if (!roomNo) throw unprocessable('ROOM_NOT_STAYING', '这位客人现在没有在住的客房，不能送到客房');
          return `客房 ${roomNo}`;
        }
      : order.toRoom;
    const { toRoom: _toRoom, ...rest } = req.body as Record<string, unknown>;
    // 点单页只能点进厨房的菜（其他项目、手动金额请到前台登记）
    await postCharges(deps, visitId, { ...rest, customLines: [] } as never, ctxOf(req), { dining: { onlyKitchen: true }, buffet: true, ...(toRoom ? { toRoom } : {}) });
    return diningGuestOf(sql, body.visitId);
  });

  // 点单页下单「结果待确认」的查回与确认作废（8.1.15，Codex 审查 f6327a4）：下单只要「餐饮点单」+ 出品口权限（康美部没有前台权限），
  // 查回、作废也照这个来——有「餐饮点单」，或有前台原来那一项（查回要「查看在店手牌」、作废要「接待发牌、挂账、换牌」，同一台设备上
  // 前台的同事也能处理）。只认点单用的业务类型（挂账 bill_post）；查回只说生效没生效、记在哪次来访上，不给整张账单；
  // 编号属于别的前台业务的，这里只答「没查到」、不作废（作废登记绑定业务类型，只拦同类型的原请求，见 lib/fences.ts）
  const DiningOpKey = z.object({ key: z.uuid('操作编号格式不正确') });
  const diningOpResult = (r: FrontdeskOpLookup): FrontdeskOpLookup => {
    if (!r.found) return r;
    if (r.type !== 'bill_post') return { found: false, abandoned: false };
    return { found: true, type: 'dining_order', visitId: r.visit.id };
  };
  app.get('/api/dining/ops/:key', { preHandler: guardAny('dining.order', 'frontdesk.read') }, async (req) => {
    const { key } = parse(DiningOpKey, req.params);
    const { lookupFrontdeskOp } = await import('./frontdesk/visits');
    return diningOpResult((await lookupFrontdeskOp(sql, key, deps.config.timezone, 'bill_post')) as FrontdeskOpLookup);
  });
  app.post('/api/dining/ops/:key/abandon', { preHandler: guardAny('dining.order', 'frontdesk.operate') }, async (req) => {
    const { key } = parse(DiningOpKey, req.params);
    const { abandonFrontdeskOp } = await import('./frontdesk/visits');
    return diningOpResult((await abandonFrontdeskOp(deps, key, 'bill_post', ctxOf(req))) as FrontdeskOpLookup);
  });

  app.post('/api/dining/items/:id/rush', { preHandler: guard('dining.order') }, async (req) => {
    await rushDish(deps, parse(idParam, req.params).id, ctxOf(req));
    return { ok: true };
  });

  // 厨房屏：出品状态、沽清
  app.get('/api/kitchen', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async () => kitchenBoard(sql, deps));

  app.post('/api/kitchen/items/:id/:action', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) => {
    const { id, action } = parse(z.object({ id: z.coerce.number().int().positive(), action: z.enum(KITCHEN_ACTIONS, '操作不正确') }), req.params);
    const { from, quantity, servedQty } = parse(
      z
        .object({
          from: z.enum(KITCHEN_STATUSES).optional(),
          quantity: z.number('份数要是整数').int('份数要是整数').positive('份数要大于 0').optional(),
          servedQty: z.number('已上份数要是整数').int('已上份数要是整数').min(0, '已上份数不能为负').optional(),
        })
        // 分次上菜要带上看到的已上份数：同一个请求到了两次只算一次（第二次已上份数对不上，DISH_CHANGED）
        .refine((x) => x.quantity === undefined || x.servedQty !== undefined, '分次上菜要带上页面看到的已上份数，请刷新后重试'),
      req.body ?? {},
    );
    // 服务员（只有点单权限）只能点「上菜」与撤回上菜；开始做、出餐要厨房的岗位
    await kitchenAction(deps, id, action, ctxOf(req), { from, quantity, servedQty, servedOnly: !can(req.actor, 'dining.kitchen') });
    return kitchenBoard(sql, deps);
  });

  // 套餐在别的档口出的子项单（8.1.17 BW7）：开始做、出餐、撤回（厨房的岗位）
  app.post('/api/kitchen/parts/:id/:action', { preHandler: guard('dining.kitchen') }, async (req) => {
    const { id, action } = parse(z.object({ id: z.coerce.number().int().positive(), action: z.enum(PART_ACTIONS, '操作不正确') }), req.params);
    const { from } = parse(z.object({ from: z.enum(['queued', 'cooking', 'done', 'cancelled']).optional() }), req.body ?? {});
    await kitchenPartAction(deps, id, action, ctxOf(req), { from });
    return kitchenBoard(sql, deps);
  });

  app.put('/api/kitchen/limits/:id', { preHandler: guard('dining.kitchen') }, async (req) => {
    await setDishLimit(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return kitchenBoard(sql, deps);
  });
}

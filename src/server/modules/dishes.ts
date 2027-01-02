// 菜品管理（8.1.15，店主 2026-11-19《浴族系统需求汇总》餐饮第 4 条，docs/DISHES_V8115.md）。
//
// 菜品就是现有的餐饮价目项目（service_items 里挂了出品档口、不需要技师的），不另建「菜品表」：这里给它一个统一的维护入口——
// 一张表看全部菜品，新增 / 编辑（名称、分类、出品口与小类、档口、图片、做法、加料、套餐内容），上下架，改价（单独一项权限、写改价记录），
// Excel 导出（dishes-export.ts；导入在全品类价目表，菜品理顺第 4c 批）。点单那一头怎么读做法、加料、套餐在 dish-options.ts。
//
// 权限：看 = 有任一项菜品权限；维护按出品口分三项（这道菜现在所在的出品口、要挪去的出品口都要有）；定价、改价再要「定价与改价」。
// 都在锁住这道菜以后按库里的出品口核对，页面上看到的不算数。
//
// 结果待确认（8.1.16，Codex 审查 d12390f 的 P1）：编辑、上下架、改价都带页面打开时看到的版本（rev），在锁里核对，对不上整笔拒绝——
// 延迟到达的旧请求不会再把菜改回去（上架以后别人又下架了，晚到的那笔上架被拒绝）；导入的预览摘要里带上要改的那几道菜的版本。
// 页面在结果不明时把原编号与原请求存在本机，只能按编号查回、按原内容重提或确认作废（作废记在 dish_ops：原请求之后再到也整笔不做）。
//
// 加锁（docs/LOCKING.md 第 1 节）：操作编号的咨询锁 →「菜品维护」咨询锁（菜品管理的写入全部串行）→ 这道菜与它引用的加料、套餐子项
// （service_items，id 升序，FOR NO KEY UPDATE；与后台价目、后台「出品档口与菜品」同一批行、同一个顺序）→ 做法 / 加料 / 套餐子表 → 改价记录 → 操作记录。
// 导入锁全部价目项目（id 升序，与价目表导入相同）。不碰来访、账单、出品单的锁；点单读价目与做法都不加锁。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { defaultTier, sortTiers, tierPrice, type TierPrice } from '@shared/catalog';
import { EMENU_IMAGE_BODY_LIMIT } from '@shared/emenu';
import { DINING_OUTLET_LABELS, dishSlotOf, isDiningOutlet, MAX_DINING_ZONES, parseSlotKey, slotLabel, splitSlotKey, type DiningOutlet, type DiningOutletDef, type DiningSlot } from '@shared/dining';
import {
  DISH_OP_LABELS,
  DISH_OP_TYPES,
  DISH_OUTLET_PERMISSIONS,
  DISH_PERMISSIONS,
  DISH_PRICE_PERMISSION,
  filterDishes,
  isDishStatusFilter,
  MAX_COMBO_ITEM_QUANTITY,
  MAX_COMBO_SWAP_DIFF,
  MAX_COMBO_SWAPS,
  MAX_DISH_BATCH,
  MAX_DISH_ADDONS,
  MAX_DISH_CATEGORY,
  MAX_DISH_METHOD_GROUP_LENGTH,
  DISH_MEDIA_LIMITS,
  MAX_DISH_METHOD_GROUPS,
  MAX_DISH_METHOD_LENGTH,
  DISH_PRICE_TIER,
  MAX_DISH_METHOD_PRICE,
  MAX_DISH_METHODS,
  MAX_DISH_NAME,
  MAX_DISH_SPEC,
  MAX_PRICE_REASON,
  methodsCellText,
  partsText,
  plusYuan,
  priceChangeText,
  priceDiff,
  pricesText,
  type DishAddonRef,
  type DishComboRef,
  type DishFilter,
  type DishMethodGroup,
  type DishMethodOption,
  type DishOpLookup,
  type DishOpType,
  type DishPriceSource,
  type DishMedia,
  type DishRow,
  type DishSaveResult,
  type DishesBoard,
  type DishOnePriceNotice,
} from '@shared/dishes';
import { can } from '@shared/permissions';
import type { Db, Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { withTx } from '../lib/tx';
import { cents, idParam, parse, positiveCents } from '../lib/validate';
import { productWrite } from './product-library-hook';
import { recordPriceChanges } from './dish-prices';
import { emenuImage, saveEmenuImage } from './emenu/core';
import { abandonedError, businessDate } from './frontdesk/common';
import { pricesColumn } from './pricing';
import { setDishPriceMode } from './dish-price-mode';
import type { PriceMode } from '@shared/dish-price-mode';
import { MAX_ROOM_SET_ITEMS, maxComboItems, type RoomSet } from '@shared/room-sets';
import { loadRoomSets, RoomSetInput, writeRoomSet } from './room-sets';
import { isSalePeriod, normalizeSalePeriods, SALE_PERIOD_KEYS } from '@shared/menu-rules';
import { loadDiningRules } from './dining';
import { loadDiningOutlets, SaleWindowsInput, StationWindowsInput, stationWindowsOf, writeDishWindows } from './dining-v8139';
import { PrintStationsInput, printStationsOf, writePrintStations } from './dish-print-stations';
import { lockZones } from './dining-zones';
import { writeDishSpec, writeDishUnit, writeSalePeriods, writeWaterGift } from './dish-sale-fields';
import { checkZoneIds, storeZones, zonesText } from './dish-zones';
import { explicitZoneIds, loadDishLocations, writeDishLocations } from './dish-locations';
import { assertDraftComplete, clearDishDraft, effectiveDraft, loadDishDrafts, writeDishDrafts } from './dish-drafts';
import { dishesXlsx, dishPriceChanges } from './dishes-export';
import { addDishGroup, addDishGroups, SheetGroupInput, SheetLocationsInput, sheetSlot, stationWithOutlet, writeSheetLocations } from './dish-sheet-fields';
import { loadSheetState } from './dish-sheet-state';
import { NEW_DISH_CATEGORY } from '@shared/dish-sheet';
import { settingRow } from '../lib/store-settings';
import { xlsxReply } from '../lib/xlsx-reply';

/** 菜品的图片地址（图存在电子菜单的图片表里；这个地址给有菜品权限的人看） */
const dishImageUrl = (id: number | null | undefined) => (id ? `/api/dining/dishes/images/${id}` : null);

/** 版本：这一行最后一次修改的时刻（微秒）。后台价目、出品档口那几处改这一行时也会动它 */
const REV = (db: Db) => db`(extract(epoch FROM i.updated_at) * 1000000)::bigint::text`;

const defaultPrice = (prices: readonly TierPrice[]) => tierPrice(prices, defaultTier(prices)!)!;

// ───────────────────────── 读：菜品表 ─────────────────────────

interface DishBase {
  id: number;
  name: string;
  category: string;
  active: boolean;
  stationId: number;
  stationName: string;
  stationActive: boolean;
  diningOutlet: string | null;
  diningGroup: string;
  dishImageId: number | null;
  dishNameEn: string;
  dishUnit: string;
  dishSpec: string;
  dishMenuName: string;
  dishTagline: string;
  dishTaglineEn: string;
  dishIntro: string;
  dishIntroEn: string;
  dishAttrs: string[];
  dishAttrsEn: string[];
  dishUnitEn: string;
  dishDetailImageId: number | null;
  prices: TierPrice[];
  remaining: number | null;
  emenuName: string | null;
  dishSort: number | null;
  deletedAt: string | null;
  priceMode: PriceMode;
  rev: string;
  updatedAt: string;
  saleWindows: DishRow['saleWindows'] | null;
  salePeriods: string[] | null;
  waterGift: boolean;
}

/** 草稿还缺的（没缺的不带这一项） */
const draftOf = (...args: Parameters<typeof effectiveDraft>): { draft?: DishRow['draft'] } => {
  const left = effectiveDraft(...args);
  return left.length ? { draft: left } : {};
};

/** 平板上的图文那几列（菜品理顺第 2 批，迁移 929；表别名 i） */
export const DISH_MEDIA_COLUMNS = 'i.dish_menu_name, i.dish_tagline, i.dish_tagline_en, i.dish_intro, i.dish_intro_en, i.dish_attrs, i.dish_attrs_en, i.dish_unit_en, i.dish_detail_image_id';

export const mediaOf = (
  r: Pick<DishBase, 'dishMenuName' | 'dishTagline' | 'dishTaglineEn' | 'dishIntro' | 'dishIntroEn' | 'dishAttrs' | 'dishAttrsEn' | 'dishUnitEn' | 'dishDetailImageId'>,
): DishMedia => {
  const detailImageId = r.dishDetailImageId === null ? null : Number(r.dishDetailImageId);
  return {
    menuName: r.dishMenuName,
    tagline: r.dishTagline,
    taglineEn: r.dishTaglineEn,
    intro: r.dishIntro,
    introEn: r.dishIntroEn,
    attrs: r.dishAttrs,
    attrsEn: r.dishAttrsEn,
    unitEn: r.dishUnitEn,
    detailImageId,
    detailImageUrl: dishImageUrl(detailImageId),
  };
};

/** 全部菜品（或给定的几道）：挂了出品档口、不需要技师的价目项目，含下架的、档口停用的 */
async function loadDishRows(db: Db, today: string, onlyIds?: number[]): Promise<DishRow[]> {
  if (onlyIds && onlyIds.length === 0) return [];
  const rows = await db<DishBase[]>`
    SELECT i.id, i.name, i.category, i.active, i.station_id, s.name AS station_name, s.active AS station_active, i.dining_outlet, i.dining_group,
           i.dish_image_id, i.dish_name_en, i.dish_unit, i.dish_spec, ${db.unsafe(DISH_MEDIA_COLUMNS)}, ${pricesColumn(db, { base: true })} AS prices,
           (SELECT d.remaining FROM dish_limits d WHERE d.item_id = i.id AND d.business_date = ${today}) AS remaining,
           ed.name AS emenu_name, ${REV(db)} AS rev, i.updated_at, i.dish_sort, i.dish_deleted_at AS deleted_at,
           i.price_mode, i.sale_windows, i.sale_periods, i.water_gift
    FROM service_items i JOIN kitchen_stations s ON s.id = i.station_id
    LEFT JOIN emenu_dish_specs sp ON sp.item_id = i.id LEFT JOIN emenu_dishes ed ON ed.id = sp.dish_id
    -- 已清理的菜（LS17，迁移 763）哪里都不列，「已删除的菜」里也没有
    WHERE NOT i.technician_required AND i.dish_purged_at IS NULL ${onlyIds ? db`AND i.id IN ${db(onlyIds)}` : db``}
    ORDER BY i.active DESC, i.dish_sort NULLS LAST, s.sort_order, s.id, i.sort_order, i.id`;
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const methods = await db<{ itemId: number; name: string; groupName: string | null; price: number }[]>`
    SELECT item_id, name, group_name, price FROM dish_methods WHERE item_id IN ${db(ids)} ORDER BY item_id, sort_no, name`;
  // 做法的分组（8.1.17）
  const groups = await db<{ itemId: number; name: string; required: boolean }[]>`
    SELECT item_id, name, required FROM dish_method_groups WHERE item_id IN ${db(ids)} ORDER BY item_id, sort_no, name`;
  // 加料、套餐：自己的（按这道菜找）与被谁用（按加料、子项找）一次取回来
  const addons = await db<{ itemId: number; addonItemId: number; name: string; ownerName: string; prices: TierPrice[]; available: boolean }[]>`
    SELECT a.item_id, a.addon_item_id, i.name, o.name AS owner_name, ${pricesColumn(db, { base: true })} AS prices,
           (i.active AND NOT i.technician_required AND coalesce(s.active, false)) AS available
    FROM dish_addons a JOIN service_items i ON i.id = a.addon_item_id JOIN service_items o ON o.id = a.item_id
    LEFT JOIN kitchen_stations s ON s.id = i.station_id
    WHERE a.item_id IN ${db(ids)} OR a.addon_item_id IN ${db(ids)} ORDER BY a.item_id, a.sort_no, a.addon_item_id`;
  const combos = await db<{ comboItemId: number; itemId: number; name: string; ownerName: string; quantity: number; available: boolean; swappable: boolean }[]>`
    SELECT c.combo_item_id, c.item_id, i.name, o.name AS owner_name, c.quantity, i.active AS available, c.swappable
    FROM dish_combo_items c JOIN service_items i ON i.id = c.item_id JOIN service_items o ON o.id = c.combo_item_id
    WHERE c.combo_item_id IN ${db(ids)} OR c.item_id IN ${db(ids)} ORDER BY c.combo_item_id, c.sort_no, c.item_id`;
  // 套餐里可以换成的（8.1.17 BW7）：自己的（按套餐找）与被谁当换成的（按换成的菜找）
  const swaps = await db<{ comboItemId: number; itemId: number; toItemId: number; name: string; ownerName: string; priceDiff: number; available: boolean }[]>`
    SELECT w.combo_item_id, w.item_id, w.to_item_id, i.name, o.name AS owner_name, w.price_diff,
           (i.active AND NOT i.technician_required AND coalesce(s.active, false)) AS available
    FROM dish_combo_swaps w JOIN service_items i ON i.id = w.to_item_id JOIN service_items o ON o.id = w.combo_item_id
    LEFT JOIN kitchen_stations s ON s.id = i.station_id
    WHERE w.combo_item_id IN ${db(ids)} OR w.to_item_id IN ${db(ids)} ORDER BY w.combo_item_id, w.item_id, w.sort_no, w.to_item_id`;
  // 8.1.39：小分类按后台设的名单；售卖时段、档口时段
  const outlets = await loadDiningOutlets(db);
  const stationWindows = await stationWindowsOf(db, ids);
  // 同时出单档口（店主 2026-12-14，docs/DINING_BUFFET_ROOM.md 第 5.4 节）
  const printStations = await printStationsOf(db, ids);
  // 菜品 SKU 表第 2 批（SM28）：菜自己写了的出餐位置（没写的照默认，这里为空）
  const locations = await loadDishLocations(db);
  const zoneLimits = new Map([...locations].flatMap(([id, l]) => (l.zones ? [[id, explicitZoneIds(locations, id)] as const] : [])));
  // 2026-12-11：导入成的草稿还缺什么（dish-drafts.ts；价格、默认档口按现在的样子算）
  const drafts = await loadDishDrafts(db);
  // 2026-12-12：包房套餐的人数范围（room-sets.ts）
  const roomSets = await loadRoomSets(db, ids);
  return rows.map((r) => {
    // 停售的菜存的分类已经不在名单里（没有在售的菜用、去掉了）的照存的写，不归到第一个分类（DISH_SKU_MATRIX 第 4.2 节）
    const { assigned, ...slot } = dishSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName, active: r.active }, outlets);
    const prices = sortTiers(r.prices);
    return {
      id: r.id,
      name: r.name,
      nameEn: r.dishNameEn,
      unit: r.dishUnit,
      spec: r.dishSpec,
      category: r.category,
      outlet: slot.outlet,
      group: slot.group,
      slotAssigned: assigned,
      stationId: r.stationId,
      stationName: r.stationName,
      stationActive: r.stationActive,
      prices,
      price: defaultPrice(prices),
      priceMode: r.priceMode,
      active: r.active,
      remaining: r.remaining,
      imageId: r.dishImageId,
      imageUrl: dishImageUrl(r.dishImageId),
      media: mediaOf(r),
      emenuDish: r.emenuName,
      methods: methods.filter((m) => m.itemId === r.id).map((m) => m.name),
      methodOptions: methods.filter((m) => m.itemId === r.id).map((m) => ({ name: m.name, group: m.groupName ?? '', price: m.price })),
      methodGroups: groups.filter((g) => g.itemId === r.id).map((g) => ({ name: g.name, required: g.required })),
      addons: addons.filter((a) => a.itemId === r.id).map((a): DishAddonRef => ({ itemId: a.addonItemId, name: a.name, price: defaultPrice(sortTiers(a.prices)), available: a.available })),
      combo: combos
        .filter((c) => c.comboItemId === r.id)
        .map(
          (c): DishComboRef => ({
            itemId: c.itemId,
            name: c.name,
            quantity: c.quantity,
            available: c.available,
            swappable: c.swappable,
            swaps: swaps.filter((w) => w.comboItemId === r.id && w.itemId === c.itemId).map((w) => ({ itemId: w.toItemId, name: w.name, priceDiff: w.priceDiff, available: w.available })),
          }),
        ),
      usedBy: [
        ...addons.filter((a) => a.addonItemId === r.id).map((a) => `「${a.ownerName}」的加料`),
        ...combos.filter((c) => c.itemId === r.id).map((c) => `套餐「${c.ownerName}」`),
        ...[...new Set(swaps.filter((w) => w.toItemId === r.id).map((w) => w.ownerName))].map((owner) => `套餐「${owner}」里可换成的菜`),
      ],
      sort: r.dishSort,
      saleWindows: r.saleWindows ?? [],
      stationWindows: stationWindows.get(r.id) ?? [],
      printStations: printStations.get(Number(r.id)) ?? [],
      salePeriods: normalizeSalePeriods((r.salePeriods ?? []).filter(isSalePeriod)),
      zoneIds: zoneLimits.get(r.id) ?? [],
      waterGift: r.waterGift,
      ...(roomSets.has(r.id) ? { roomSet: roomSets.get(r.id)! } : {}),
      ...draftOf(drafts.get(r.id), { prices }),
      deleted: r.deletedAt !== null,
      rev: r.rev,
      updatedAt: new Date(r.updatedAt).toISOString(),
    };
  });
}

async function dishesBoard(db: Db, deps: Deps, filter?: DishFilter): Promise<DishesBoard> {
  const today = await businessDate(db, deps, new Date());
  const rows = await loadDishRows(db, today);
  // 菜品 SKU 表第 3 批 3b：编辑框照导出的表那一行勾出餐时间、出餐位置；档口带上属于哪一处（分类跟着档口1 走）
  const sheet = await loadSheetState(db);
  const cells = new Map(sheet.dishes.map((d) => [d.id, { meals: d.meals, zones: d.zoneIds, rooms: d.rooms }]));
  const all = rows.map((d) => (cells.has(d.id) ? { ...d, sheet: cells.get(d.id)! } : d));
  const stations = sheet.stations.map((x) => ({ id: x.id, name: x.name, active: x.active, outlet: x.outlet }));
  const categories = await db<{ category: string }[]>`SELECT DISTINCT category FROM service_items WHERE category <> '' ORDER BY category`;
  // 菜单配置第 3a 批：表单里「按餐段卖」旁边写每个餐段的起止
  const { mealPeriods, barHours, fruitFree } = await loadDiningRules(db);
  return {
    businessDate: today,
    dishes: filter ? filterDishes(all, filter) : all,
    stations,
    categories: categories.map((c) => c.category),
    mealPeriods: mealPeriods.map((p) => ({ key: p.key, start: p.start, end: p.end })),
    // SM40：水吧、果吧的供应时间（表单里水吧、果吧的菜在出餐时间下面写一句）
    barHours,
    fruitFree: Boolean(fruitFree),
    zones: sheet.allZones.map((z) => ({ id: z.id, name: z.name, active: z.active, buffet: z.buffet })),
    onePriceNotice: await onePriceNotice(db),
  };
}

/**
 * 3d（SM11，店主 2026-12-15「只留标准价」）：升级 918 把几档价并成一个售价的菜，清单存在全公司的设置 dish_one_price_notice 里，
 * 菜品管理顶上列一次；有「定价与改价」权限的人点「知道了」清空（不删审计与改价记录）。没有受影响的菜、已经点过的为 null
 */
const ONE_PRICE_NOTICE_KEY = 'dish_one_price_notice';
async function onePriceNotice(db: Db): Promise<DishOnePriceNotice | null> {
  const row = await settingRow<Partial<DishOnePriceNotice> | null>(db, ONE_PRICE_NOTICE_KEY);
  const items = row?.value?.items ?? [];
  return items.length ? { items: items.map((i) => ({ ...i, id: Number(i.id), keptPrice: Number(i.keptPrice), dropped: sortTiers(i.dropped ?? []) })) } : null;
}

async function ackOnePriceNotice(deps: Deps, ctx: OpContext) {
  return deps.sql.begin(async (tx) => {
    const [row] = await tx<{ value: Partial<DishOnePriceNotice> | null }[]>`SELECT value FROM settings WHERE key = ${ONE_PRICE_NOTICE_KEY} FOR UPDATE`;
    const items = row?.value?.items ?? [];
    // 已经点过（或别人刚点过）：什么都不做，照样回 ok
    if (!items.length) return { ok: true, cleared: 0 };
    await tx`UPDATE settings SET value = ${tx.json({ items: [] })}, updated_at = now(), updated_by = ${ctx.actor.id} WHERE key = ${ONE_PRICE_NOTICE_KEY}`;
    await auditOp(tx, ctx, { action: 'dish_one_price_notice_ack', targetType: 'setting', targetId: ONE_PRICE_NOTICE_KEY, detail: { count: items.length } });
    return { ok: true, cleared: items.length };
  });
}

export async function getDish(db: Db, deps: Deps, id: number): Promise<DishRow> {
  const [dish] = await loadDishRows(db, await businessDate(db, deps, new Date()), [id]);
  if (!dish) throw notFound('菜品不存在（或不是菜品：没挂出品档口、需要技师的项目不在这里维护）');
  return dish;
}

// ───────────────────────── 锁与现状 ─────────────────────────

/** 菜品管理的写入全部串行（新增、编辑、上下架、改价、导入）：同名、套餐不套套餐这些核对不会被另一笔同时的保存绕过 */
export const lockDishLedger = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtextextended('yuzu.dishes', 0))`;

export interface ItemState {
  id: number;
  name: string;
  category: string;
  active: boolean;
  stationId: number | null;
  stationName: string | null;
  technicianRequired: boolean;
  diningOutlet: string | null;
  diningGroup: string;
  dishImageId: number | null;
  prices: TierPrice[];
  /** 删除了（8.1.17：下架并从菜品表隐藏） */
  deleted: boolean;
  /** 已清理（LS17，升级 763 一次清掉的「已删除的菜」）：不能恢复、上架、再改 */
  purged: boolean;
  rev: string;
  /** 现在算在哪个点单分类（8.1.39：按后台设的小分类名单，读的时候算好） */
  slot: DiningSlot;
}

export const isDishState = (s: ItemState) => s.stationId !== null && !s.technicianRequired;
export const slotOfState = (s: ItemState): DiningSlot => s.slot;

/**
 * 按 id 升序锁住这几个价目项目，返回锁住以后的样子（不存在的不在返回里）。
 * 用 FOR NO KEY UPDATE：与后台价目、后台「出品档口与菜品」锁这一行的 FOR UPDATE 互相排队，但不挡点单写明细时对这一行的外键检查
 * （这里只改名称、档口、价格这些，不动主键）——营业中维护菜品、预览导入不会让下单等着
 */
export async function lockItems(tx: Tx, itemIds: number[]): Promise<Map<number, ItemState>> {
  const ids = [...new Set(itemIds)].sort((a, b) => a - b);
  if (ids.length === 0) return new Map();
  await tx`SELECT id FROM service_items WHERE id IN ${tx(ids)} ORDER BY id FOR NO KEY UPDATE`;
  return readItems(tx, ids);
}

export async function readItems(db: Db, ids: number[]): Promise<Map<number, ItemState>> {
  if (ids.length === 0) return new Map();
  const rows = await db<Omit<ItemState, 'slot'>[]>`
    SELECT i.id, i.name, i.category, i.active, i.station_id, s.name AS station_name, i.technician_required, i.dining_outlet, i.dining_group,
           i.dish_image_id, ${pricesColumn(db, { base: true })} AS prices, ${REV(db)} AS rev, i.dish_deleted_at IS NOT NULL AS deleted,
           i.dish_purged_at IS NOT NULL AS purged
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${db(ids)}`;
  const outlets = await loadDiningOutlets(db);
  return new Map(
    rows.map((r) => {
      // 停售的菜存的分类不在名单里的照存的（dishSlotOf）：编辑、上架都按它，上架时加回名单
      const { assigned: _assigned, ...slot } = dishSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName, active: r.active }, outlets);
      return [r.id, { ...r, prices: sortTiers(r.prices), slot }];
    }),
  );
}

export function assertOutlet(actor: Actor, outlet: DiningOutlet, what: string) {
  if (!can(actor, DISH_OUTLET_PERMISSIONS[outlet])) throw forbidden(`没有${DINING_OUTLET_LABELS[outlet]}的菜品维护权限，不能${what}`);
}

const notDish = () => notFound('菜品不存在（或不是菜品：没挂出品档口、需要技师的项目不在这里维护）');
/** 已清理的菜（LS17）：哪里都不列，不能恢复、上架、改；绕过页面直接调接口的也拒绝（数据库的 CHECK 再兜一层） */
export const purgedDish = (s: Pick<ItemState, 'name'>) => notFound(`「${s.name}」已经清理掉了，不能恢复、上架或修改；要卖请新建一道菜`);

// ───────────────────────── 入参 ─────────────────────────

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const unique = <T>(list: T[]) => new Set(list).size === list.length;

/**
 * 售价（分）：一道菜一个售价，记在「标准」那一档（菜品 SKU 表第 3 批 3d，SM11）。字段名照旧叫 standard（页面、操作编号里存的原请求都这样带）；
 * 带了专业、优选价的（升级前打开的页面、待确认的旧请求）明确拒绝，不悄悄只收标准价
 */
const PricesInput = z
  .object({ standard: positiveCents('售价').nullish(), professional: z.unknown().optional(), premium: z.unknown().optional() })
  .refine((p) => (p.professional ?? null) === null && (p.premium ?? null) === null, '一道菜只有一个售价，专业价、优选价已经去掉：请刷新页面后重填')
  .transform((p): TierPrice[] => (p.standard ? [{ tier: DISH_PRICE_TIER, price: p.standard }] : []));

/** 新建菜品时的售价：果吧开启「果吧免费供应」时允许填 0（在事务里核对后按名义价 ¥1.00 落库并在下单时自动免单）；其余照旧要求大于 0 */
const CreatePricesInput = z
  .object({ standard: cents('售价').nullish(), professional: z.unknown().optional(), premium: z.unknown().optional() })
  .refine((p) => (p.professional ?? null) === null && (p.premium ?? null) === null, '一道菜只有一个售价，专业价、优选价已经去掉：请刷新页面后重填')
  .transform((p): TierPrice[] => (p.standard != null ? [{ tier: DISH_PRICE_TIER, price: p.standard }] : []));

/** 做法、组名里不能带的字：分隔做法的标点、Excel 一格里表示分组（冒号）与加价（加号）的写法、空格 */
const METHOD_FORBIDDEN = /[，,、;；/\s+＋:：]/;
const methodName = z
  .string()
  .trim()
  .min(1, '做法不能是空的')
  .max(MAX_DISH_METHOD_LENGTH, `一种做法最多 ${MAX_DISH_METHOD_LENGTH} 个字`)
  .refine((m) => !METHOD_FORBIDDEN.test(m), '做法里不要带逗号、顿号、斜杠、冒号、加号或空格（一种做法写一个）');
/** 一种做法：只写名字（8.1.15 的写法），或带上所在的组与加价（8.1.17） */
const MethodInput = z.union([
  methodName,
  z.object({
    name: methodName,
    group: z.string().trim().max(MAX_DISH_METHOD_GROUP_LENGTH, `组名最多 ${MAX_DISH_METHOD_GROUP_LENGTH} 个字`).default(''),
    price: z
      .number('加价必须是数字')
      .int('加价必须精确到分')
      .min(0, '加价不能是负数')
      .max(MAX_DISH_METHOD_PRICE, `一种做法最多加价 ¥${MAX_DISH_METHOD_PRICE / 100}`)
      .default(0),
  }),
]);
const methodNameOf = (m: z.output<typeof MethodInput>) => (typeof m === 'string' ? m : m.name);
const GroupInput = z.object({
  name: z
    .string('请填写做法的组名')
    .trim()
    .min(1, '请填写做法的组名')
    .max(MAX_DISH_METHOD_GROUP_LENGTH, `组名最多 ${MAX_DISH_METHOD_GROUP_LENGTH} 个字`)
    .refine((g) => !METHOD_FORBIDDEN.test(g) && !/[（）()]/.test(g), '组名里不要带标点、括号或空格'),
  required: z.boolean().default(false),
});

const DishFields = z.object({
  name: z.string('请填写菜名').trim().min(1, '请填写菜名').max(MAX_DISH_NAME, `菜名最多 ${MAX_DISH_NAME} 个字`),
  category: z.string().trim().max(MAX_DISH_CATEGORY, `分类最多 ${MAX_DISH_CATEGORY} 个字`).default(''),
  /** 菜品 SKU 表第 3 批 3b：编辑框交分类（表里的「分类」），出品口跟着档口1（dish-sheet-fields.ts 的 sheetSlot） */
  group: SheetGroupInput,
  /** 出品口与小类的编码：只给还没换掉的测试、演示数据与菜品表上传用（与 group 交一个；8.1.39 小类在事务里核对 slotIn） */
  slot: z
    .string('请选择出品口与小类')
    .max(40)
    .refine((v) => isDiningOutlet(splitSlotKey(v).outlet), '出品口与小类不对，请刷新后重试')
    .optional(),
  stationId: z.number('请选择出品档口').int().positive('请选择出品档口'),
  imageId: z.number().int().positive().nullable().default(null),
  methods: z
    .array(MethodInput)
    .max(MAX_DISH_METHODS, `一道菜最多 ${MAX_DISH_METHODS} 种做法`)
    .refine((list) => unique(list.map(methodNameOf)), '做法重复了')
    .default([]),
  /** 做法的分组（8.1.17）：不带时，只写名字的做法保留原来的分组与加价（旧页面、旧导入） */
  methodGroups: z
    .array(GroupInput)
    .max(MAX_DISH_METHOD_GROUPS, `做法最多分 ${MAX_DISH_METHOD_GROUPS} 组`)
    .refine((list) => unique(list.map((g) => g.name)), '做法的组重复了')
    .optional(),
  addons: z.array(z.number().int().positive()).max(MAX_DISH_ADDONS, `一道菜最多 ${MAX_DISH_ADDONS} 种加料`).refine(unique, '加料重复了').default([]),
  combo: z
    .array(
      z.object({
        itemId: z.number().int().positive(),
        quantity: z.number('份数必须是整数').int('份数必须是整数').min(1, '份数至少 1').max(MAX_COMBO_ITEM_QUANTITY, `份数最多 ${MAX_COMBO_ITEM_QUANTITY}`),
        /** 8.1.17（BW7）：这一样点单时能不能换、能换成哪几样（每份套餐补的差价，分）；都不带的（8.1.15 的页面、导入）保留原来的 */
        swappable: z.boolean().optional(),
        swaps: z
          .array(
            z.object({
              itemId: z.number().int().positive(),
              priceDiff: z
                .number('差价必须是整数（分）')
                .int('差价必须是整数（分）')
                .min(0, '差价不能为负')
                .max(MAX_COMBO_SWAP_DIFF, `差价最多 ¥${MAX_COMBO_SWAP_DIFF / 100}`),
            }),
          )
          .max(MAX_COMBO_SWAPS, `一样最多能换成 ${MAX_COMBO_SWAPS} 样`)
          .refine((list) => unique(list.map((w) => w.itemId)), '能换成的菜重复了')
          .optional(),
      }),
    )
    // 包房套餐最多 MAX_ROOM_SET_ITEMS 样，普通套餐 MAX_COMBO_ITEMS 样（知道是不是包房套餐以后在事务里核对，checkRoomSet）
    .max(MAX_ROOM_SET_ITEMS, `一个包房套餐最多含 ${MAX_ROOM_SET_ITEMS} 样`)
    .refine((list) => unique(list.map((c) => c.itemId)), '套餐里同一道菜写了两次')
    .default([]),
  /** 8.1.39：售卖时段、档口时段（不带的不改：旧页面、导入） */
  saleWindows: SaleWindowsInput,
  stationWindows: StationWindowsInput,
  /** 同时出单档口（店主 2026-12-14，TS7）：不带的不改（旧页面、导入）；空数组为没有 */
  printStations: PrintStationsInput,
  /** 菜单配置第 3a 批（MC8）：按餐段卖（全天 / 早午晚夜宵）；null 为不按餐段；不带的不改 */
  salePeriods: z.array(z.enum(SALE_PERIOD_KEYS, '售卖餐段不正确')).max(SALE_PERIOD_KEYS.length).nullable().optional(),
  /** 2026-12-11：限定能点的分区（这家店的分区编号）；空数组为哪个分区都能点；不带的不改 */
  zoneIds: z
    .array(z.number().int().positive())
    .max(MAX_DINING_ZONES, `一道菜最多限 ${MAX_DINING_ZONES} 个分区`)
    .refine((list) => unique(list), '分区重复了')
    .optional(),
  /** 出餐位置（菜品 SKU 表第 3 批 3b，与表里那几列一样）：不带的不改；与 zoneIds 交一个 */
  locations: SheetLocationsInput,
  /** 包房套餐（店主 2026-12-12，docs/DINING_ROOM_SETS.md 第 4 节）：适合几个人；null 为不是包房套餐；不带的不改 */
  roomSet: RoomSetInput,
  /** 参与水吧赠送（店主 2026-12-13 WG5，docs/CASHIER_GIFTS.md）：不带的不改；新建的默认参与 */
  waterGift: z.boolean('参与水吧赠送不正确').optional(),
  /** 中文单位（店主 2026-12-14 MU33）：不带的不改 */
  unit: z.string().trim().max(DISH_MEDIA_LIMITS.unit, `单位最多 ${DISH_MEDIA_LIMITS.unit} 个字`).optional(),
  /** 基础规格/容量（如 550ml、330ml/瓶；店主 2027-01-02，迁移 1207）：不带的不改 */
  spec: z.string().trim().max(MAX_DISH_SPEC, `规格/容量最多 ${MAX_DISH_SPEC} 个字`).optional(),
});
export type DishFieldsData = z.output<typeof DishFields>;

/**
 * 这一次的出品口与点单分类：编辑框交的分类按档口1 定出品口（sheetSlot），交 slot 的照旧按名单核对；返回读到的档口（交分类时）
 */
async function slotOfInput(tx: Tx, f: DishFieldsData, cur: { stationId: number | null; outlet: DiningOutlet } | null, outlets: readonly DiningOutletDef[]) {
  if (f.group !== undefined && f.slot !== undefined) throw new AppError(400, 'DISH_SLOT_TWICE', '分类与出品口只交一个，请刷新后重试');
  if (f.locations !== undefined && f.zoneIds !== undefined) throw new AppError(400, 'DISH_ZONES_TWICE', '出餐位置与能点的分区只交一个，请刷新后重试');
  if (f.group !== undefined) {
    const station = await stationWithOutlet(tx, f.stationId);
    return { slot: sheetSlot(f.group, station, cur), byGroup: true };
  }
  if (f.slot === undefined) throw new AppError(400, 'DISH_GROUP_REQUIRED', '请填写分类');
  return { slot: slotIn(f.slot, outlets), byGroup: false };
}

/** 交上来的出品口与小类：要在现在的小分类名单里（8.1.39 名单可以在后台改；与格式不对一样是 400） */
function slotIn(key: string, outlets: readonly DiningOutletDef[], what = '出品口与小类'): DiningSlot {
  const slot = parseSlotKey(key, outlets);
  if (!slot) throw new AppError(400, 'DINING_SLOT_UNKNOWN', `${what}不对：「${splitSlotKey(key).group || key}」不在现在的小类名单里，请刷新后重试`);
  return slot;
}

const CreateInput = DishFields.extend({
  clientKey,
  prices: CreatePricesInput.refine((p) => p.length > 0, '请填写售价'),
  active: z.boolean().default(true),
});
/**
 * 页面打开时看到的版本（这一行最后一次修改的时刻）：编辑、上下架、改价都带，在锁里核对，别人先改过就拒绝。
 * 只比状态（上架 / 下架、改前的价）挡不住「改过去又改回来」：晚到的旧请求看到的还是原样，会把菜又改一遍（Codex 审查 d12390f 的 P1）
 */
const revInput = z.string('缺少版本，请刷新后重试').regex(/^[0-9]{1,20}$/, '版本不对，请刷新后重试');
const UpdateInput = DishFields.extend({ clientKey, rev: revInput });
const ActiveInput = z.object({ clientKey, active: z.boolean('请指明上架还是下架'), rev: revInput });
const reasonInput = z.string('请填写改价原因').trim().min(2, '请填写改价原因（至少 2 个字）').max(MAX_PRICE_REASON, `原因最多 ${MAX_PRICE_REASON} 个字`);
const PriceInput = z.object({
  clientKey,
  prices: PricesInput.refine((p) => p.length > 0, '请填写售价'),
  /** 改价时页面上看到的售价：与现在的不一样（别人刚改过）就拒绝 */
  expected: PricesInput,
  rev: revInput,
  reason: reasonInput,
});

/** 页面看到的版本与锁住以后的不一样：别人（或晚到的另一笔）先改过这道菜 */
const changedSince = (cur: ItemState, what: string) =>
  conflict('DISH_CHANGED', `「${cur.name}」刚刚被改过（现在${cur.active ? '上架' : '下架'}、${pricesText(cur.prices)}），没有${what}；请刷新后再操作`, {
    active: cur.active,
    prices: cur.prices,
  });

// ───────────────────────── 写：事务里的几步（单道保存与导入共用） ─────────────────────────

interface FieldChange {
  label: string;
  before: string;
  after: string;
}

const listText = (list: readonly string[]) => (list.length ? list.join('、') : '（没有）');

/** 核对档口、图片、同名、加料、套餐内容（这道菜与引用的菜都已锁住）；返回引用的菜现在的样子 */
async function checkFields(tx: Tx, cur: ItemState | null, f: DishFieldsData, refs: Map<number, ItemState>) {
  const id = cur?.id ?? null;
  const [station] = await tx<{ id: number; name: string; active: boolean }[]>`SELECT id, name, active FROM kitchen_stations WHERE id = ${f.stationId}`;
  if (!station) throw notFound('出品档口不存在，请刷新后重试');
  if (!station.active && cur?.stationId !== station.id) throw unprocessable('STATION_INACTIVE', `档口「${station.name}」已停用，请换一个`);
  if (f.imageId !== null && f.imageId !== cur?.dishImageId) {
    const [img] = await tx<{ id: number }[]>`SELECT id FROM emenu_images WHERE id = ${f.imageId}`;
    if (!img) throw notFound('图片不存在，请重新上传');
  }
  if (cur?.name !== f.name) {
    // 清理掉的菜（LS17）不占名字：店主「要卖请新建一道菜」，同名的新菜照建（清理掉的那一行留着名字给老账单）
    const [dup] = await tx<{ id: number }[]>`
      SELECT id FROM service_items WHERE lower(btrim(name)) = lower(${f.name}) AND id IS DISTINCT FROM ${id} AND dish_purged_at IS NULL LIMIT 1`;
    if (dup) throw conflict('DISH_NAME_TAKEN', `价目里已经有「${f.name}」了（菜品或别的项目），请换一个名字`);
  }
  // 8.1.17（BW7）：可换成的菜与套餐子项一样要是菜品、不是套餐、不是这道菜自己；可换的至少能换成一样、不换成它自己
  const swapIds = swapTargetsOf(f);
  for (const c of f.combo) {
    if (c.swaps?.some((w) => w.itemId === c.itemId)) throw unprocessable('DISH_SWAP_SAME', `套餐里的「${refs.get(c.itemId)?.name ?? '这一样'}」不用换成它自己`);
  }
  const refIds = [...f.addons, ...f.combo.map((c) => c.itemId), ...swapIds];
  if (id !== null && refIds.includes(id)) throw unprocessable('DISH_SELF_REF', '加料、套餐内容、可换成的菜里不能选这道菜自己');
  for (const refId of refIds) {
    const r = refs.get(refId);
    if (!r) throw notFound('选的加料或套餐内容里有菜已经不存在，请刷新后重试');
    if (r.purged) throw purgedDish(r);
    if (!isDishState(r)) throw unprocessable('DISH_REF_NOT_DISH', `「${r.name}」不是菜品（没挂出品档口，或需要技师），不能当加料、放进套餐或当可换成的菜`);
  }
  if (refIds.length) {
    const nested = await tx<{ id: number; name: string }[]>`
      SELECT DISTINCT i.id, i.name FROM dish_combo_items c JOIN service_items i ON i.id = c.combo_item_id WHERE c.combo_item_id IN ${tx(refIds)} ORDER BY i.id LIMIT 1`;
    if (nested[0]) {
      const n = nested[0];
      throw unprocessable(
        'DISH_COMBO_NESTED',
        f.addons.includes(n.id)
          ? `「${n.name}」是套餐，不能当加料`
          : f.combo.some((c) => c.itemId === n.id)
            ? `「${n.name}」本身是套餐，套餐里不能再放套餐`
            : `「${n.name}」本身是套餐，不能当套餐里可换成的菜`,
      );
    }
  }
  if (f.combo.length && id !== null) {
    const [inCombo] = await tx<{ name: string }[]>`
      SELECT i.name FROM dish_combo_items c JOIN service_items i ON i.id = c.combo_item_id WHERE c.item_id = ${id} ORDER BY i.id LIMIT 1`;
    if (inCombo) throw unprocessable('DISH_COMBO_NESTED', `这道菜已经在套餐「${inCombo.name}」里，不能再做成套餐`);
    const [asSwap] = await tx<{ name: string }[]>`
      SELECT i.name FROM dish_combo_swaps w JOIN service_items i ON i.id = w.combo_item_id WHERE w.to_item_id = ${id} ORDER BY i.id LIMIT 1`;
    if (asSwap) throw unprocessable('DISH_COMBO_NESTED', `这道菜是套餐「${asSwap.name}」里可换成的菜，不能做成套餐`);
    const [asAddon] = await tx<{ name: string }[]>`
      SELECT i.name FROM dish_addons a JOIN service_items i ON i.id = a.item_id WHERE a.addon_item_id = ${id} ORDER BY i.id LIMIT 1`;
    if (asAddon) throw unprocessable('DISH_COMBO_NESTED', `这道菜是「${asAddon.name}」的加料，不能做成套餐`);
  }
  return station;
}

export interface MethodSet {
  options: DishMethodOption[];
  groups: DishMethodGroup[];
}

/**
 * 交上来的做法换成「做法 + 分组」（8.1.17）：只写名字、没带分组的（8.1.15 的页面与导入）——同名的做法保留原来的分组与加价、
 * 新的不分组不加钱，原来的组里还有做法的照留；带了分组的照交的来。做法的组要写在分组里，每一组至少一种做法
 */
function normalizeMethods(f: Pick<DishFieldsData, 'methods' | 'methodGroups'>, current: MethodSet | null): MethodSet {
  const legacy = f.methodGroups === undefined && f.methods.every((m) => typeof m === 'string');
  if (legacy) {
    const options = f.methods.map((m) => {
      const name = methodNameOf(m);
      return current?.options.find((o) => o.name === name) ?? { name, group: '', price: 0 };
    });
    return { options, groups: (current?.groups ?? []).filter((g) => options.some((o) => o.group === g.name)) };
  }
  const options = f.methods.map((m) => (typeof m === 'string' ? { name: m, group: '', price: 0 } : { name: m.name, group: m.group, price: m.price }));
  const groups = f.methodGroups ?? [];
  const stray = options.find((o) => o.group && !groups.some((g) => g.name === o.group));
  if (stray) throw unprocessable('DISH_METHOD_GROUP_UNKNOWN', `做法「${stray.name}」所在的组「${stray.group}」没有写在分组里，请刷新后重试`);
  const empty = groups.find((g) => !options.some((o) => o.group === g.name));
  if (empty) throw unprocessable('DISH_METHOD_GROUP_EMPTY', `做法的组「${empty.name}」里还没有做法：加一种，或者把这一组去掉`);
  return { options, groups };
}

async function writeMethods(tx: Tx, id: number, set: MethodSet, fresh = false) {
  if (!fresh) {
    await tx`DELETE FROM dish_methods WHERE item_id = ${id}`;
    await tx`DELETE FROM dish_method_groups WHERE item_id = ${id}`;
  }
  if (set.groups.length) {
    await tx`
      INSERT INTO dish_method_groups (item_id, name, required, sort_no)
      SELECT ${id}, g, r::boolean, (ord - 1)::int
      FROM unnest(${set.groups.map((g) => g.name)}::text[], ${set.groups.map((g) => (g.required ? 'true' : 'false'))}::text[]) WITH ORDINALITY AS t(g, r, ord)`;
  }
  if (set.options.length) {
    await tx`
      INSERT INTO dish_methods (item_id, name, group_name, price, sort_no)
      SELECT ${id}, m, nullif(g, ''), p, (ord - 1)::int
      FROM unnest(${set.options.map((o) => o.name)}::text[], ${set.options.map((o) => o.group)}::text[], ${set.options.map((o) => o.price)}::bigint[]) WITH ORDINALITY AS t(m, g, p, ord)`;
  }
}

/**
 * 整套做法换成算好的（菜品表上传改水吧饮品的温度、糖度，dish-sheet.ts，docs/WATER_DRINKS.md）：调用方已锁菜品行，
 * 并用 @shared/water-drinks 的 mergeWater 核对过上限与重名；这里再照编辑框的规矩核对组（每一组至少一种、做法的组写在分组里）
 */
export async function replaceDishMethodsTx(tx: Tx, id: number, set: MethodSet): Promise<void> {
  await writeMethods(tx, id, normalizeMethods({ methods: set.options, methodGroups: set.groups }, null));
}

async function writeAddons(tx: Tx, id: number, addons: number[], fresh = false) {
  if (!fresh) await tx`DELETE FROM dish_addons WHERE item_id = ${id}`;
  if (addons.length) {
    await tx`INSERT INTO dish_addons (item_id, addon_item_id, sort_no) SELECT ${id}, a, (ord - 1)::int FROM unnest(${addons}::bigint[]) WITH ORDINALITY AS t(a, ord)`;
  }
}

/** 套餐的一样要写成的样子（8.1.17 BW7：带能不能换、能换成哪几样） */
interface ComboWrite {
  itemId: number;
  quantity: number;
  swappable: boolean;
  swaps: { itemId: number; priceDiff: number }[];
}

/** 套餐现在的一样（带菜名，审计用） */
interface ComboKid extends ComboWrite {
  name: string;
  swaps: { itemId: number; name: string; priceDiff: number }[];
}

/** 交上来的可换成的菜（要锁、要核对的；没带的保留原来的，不再核对） */
const swapTargetsOf = (f: Pick<DishFieldsData, 'combo'>) => f.combo.flatMap((c) => (c.swappable === false ? [] : (c.swaps ?? []).map((w) => w.itemId)));

/**
 * 交上来的套餐内容换成要写的（8.1.17）：swappable、swaps 都没带的（8.1.15 的页面、导入）同一样保留原来的可换设置，新加的不可换；
 * 只带了 swaps 的按有没有换成的菜算可不可换；标了不可换的不留换成的菜
 */
function resolveCombo(combo: DishFieldsData['combo'], current: readonly ComboKid[], refs: Map<number, ItemState>): ComboWrite[] {
  return combo.map((c) => {
    const was = current.find((k) => k.itemId === c.itemId);
    const swappable = c.swappable ?? (c.swaps ? c.swaps.length > 0 : (was?.swappable ?? false));
    const swaps = swappable ? (c.swaps ?? (was?.swaps ?? []).map((w) => ({ itemId: w.itemId, priceDiff: w.priceDiff }))) : [];
    if (swappable && swaps.length === 0) {
      throw unprocessable('DISH_SWAP_EMPTY', `套餐里的「${refs.get(c.itemId)?.name ?? '这一样'}」标了可换，请至少选一样能换成的菜`);
    }
    return { itemId: c.itemId, quantity: c.quantity, swappable, swaps };
  });
}

/** 比较套餐内容有没有变：份数、先后、可不可换、换成的菜与差价变了都算 */
const comboKey = (c: ComboWrite) => `${c.itemId}×${c.quantity}${c.swappable ? `[${c.swaps.map((w) => `${w.itemId}+${w.priceDiff}`).join(',')}]` : ''}`;

/** 审计里的套餐内容：「宫保鸡丁×1、可乐×1（可换：橙汁 +¥3、雪碧）」 */
const comboText = (parts: readonly { name: string; quantity: number; swappable: boolean; swaps: readonly { name: string; priceDiff: number }[] }[]) =>
  parts.length
    ? parts.map((p) => `${partsText([p])}${p.swappable ? `（可换：${p.swaps.map((w) => `${w.name}${w.priceDiff > 0 ? ` ${plusYuan(w.priceDiff)}` : ''}`).join('、')}）` : ''}`).join('、')
    : '（没有）';

async function writeCombo(tx: Tx, id: number, combo: ComboWrite[], fresh = false) {
  // 删套餐子项时，可换成的跟着删（197 的外键）
  if (!fresh) await tx`DELETE FROM dish_combo_items WHERE combo_item_id = ${id}`;
  if (combo.length) {
    await tx`
      INSERT INTO dish_combo_items (combo_item_id, item_id, quantity, sort_no, swappable)
      SELECT ${id}, c, q, (ord - 1)::int, w::boolean
      FROM unnest(${combo.map((c) => c.itemId)}::bigint[], ${combo.map((c) => c.quantity)}::int[], ${combo.map((c) => String(c.swappable))}::text[])
        WITH ORDINALITY AS t(c, q, w, ord)`;
  }
  const swaps = combo.flatMap((c) => c.swaps.map((w) => ({ from: c.itemId, ...w })));
  if (swaps.length) {
    await tx`
      INSERT INTO dish_combo_swaps (combo_item_id, item_id, to_item_id, price_diff, sort_no)
      SELECT ${id}, f, t, d, (ord - 1)::int
      FROM unnest(${swaps.map((w) => w.from)}::bigint[], ${swaps.map((w) => w.itemId)}::bigint[], ${swaps.map((w) => w.priceDiff)}::bigint[])
        WITH ORDINALITY AS x(f, t, d, ord)`;
  }
}

/** 这道菜现在的做法、加料、套餐内容（比较有没有变、写审计用） */
async function childrenOf(db: Db, id: number) {
  const methods = await db<{ name: string; groupName: string | null; price: number }[]>`SELECT name, group_name, price FROM dish_methods WHERE item_id = ${id} ORDER BY sort_no, name`;
  const groups = await db<DishMethodGroup[]>`SELECT name, required FROM dish_method_groups WHERE item_id = ${id} ORDER BY sort_no, name`;
  const addons = await db<{ id: number; name: string }[]>`
    SELECT i.id, i.name FROM dish_addons a JOIN service_items i ON i.id = a.addon_item_id WHERE a.item_id = ${id} ORDER BY a.sort_no, i.id`;
  const parts = await db<{ itemId: number; name: string; quantity: number; swappable: boolean }[]>`
    SELECT i.id AS item_id, i.name, c.quantity, c.swappable FROM dish_combo_items c JOIN service_items i ON i.id = c.item_id WHERE c.combo_item_id = ${id} ORDER BY c.sort_no, i.id`;
  const swaps = await db<{ itemId: number; toItemId: number; name: string; priceDiff: number }[]>`
    SELECT w.item_id, w.to_item_id, i.name, w.price_diff FROM dish_combo_swaps w JOIN service_items i ON i.id = w.to_item_id
    WHERE w.combo_item_id = ${id} ORDER BY w.item_id, w.sort_no, w.to_item_id`;
  const combo = parts.map((c): ComboKid => ({ ...c, swaps: swaps.filter((w) => w.itemId === c.itemId).map((w) => ({ itemId: w.toItemId, name: w.name, priceDiff: w.priceDiff })) }));
  return { methods: { options: methods.map((m) => ({ name: m.name, group: m.groupName ?? '', price: m.price })), groups } satisfies MethodSet, addons, combo };
}

const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * 限定能点的分区（2026-12-11）：不带的不改；有变化的取门店的「分区」锁（在菜品的锁之后）核对分区、写设置，返回改了什么。
 * 新建的菜没有旧的限制
 */
async function writeZoneLimits(tx: Tx, id: number, raw: number[] | undefined, staffId: number, opts: { fresh?: boolean } = {}): Promise<FieldChange[]> {
  if (raw === undefined || (opts.fresh && raw.length === 0)) return [];
  await lockZones(tx);
  const zones = await storeZones(tx);
  const next = await checkZoneIds(tx, raw, zones);
  // 菜品 SKU 表第 2 批（SM28）：写进菜自己的出餐位置（空的回到默认），与上传菜品表写的是同一份
  const cur = opts.fresh ? [] : explicitZoneIds(await loadDishLocations(tx), id);
  if (sameList(cur, next)) return [];
  await writeDishLocations(tx, new Map([[id, { zones: next.length ? next : null }]]), staffId);
  return [{ label: '能点的分区', before: zonesText(cur, zones), after: zonesText(next, zones) }];
}

/** 包房套餐（2026-12-12）：要是套餐（至少含一道菜）；普通套餐最多 MAX_COMBO_ITEMS 样、包房套餐最多 MAX_ROOM_SET_ITEMS 样 */
function checkRoomSet(cur: RoomSet | null, next: RoomSet | null | undefined, comboCount: number) {
  const after = next === undefined ? cur : next;
  if (after && comboCount === 0) throw unprocessable('ROOM_SET_EMPTY', '包房套餐至少要含一道菜');
  const max = maxComboItems(after);
  if (comboCount > max) throw unprocessable('DISH_COMBO_TOO_MANY', `一个${after ? '包房' : ''}套餐最多含 ${max} 样`);
}

/**
 * 新建一道菜（事务里；「菜品维护」锁已取）：要目标出品口的维护权限与定价权限；定价记进改价记录。
 * 返回新菜的编号。
 */
export async function createDishTx(tx: Tx, ctx: OpContext, f: DishFieldsData & { prices: TierPrice[]; active: boolean }, opts: { reason: string; source: DishPriceSource }): Promise<number> {
  const { slot, byGroup } = await slotOfInput(tx, f, null, await loadDiningOutlets(tx));
  assertOutlet(ctx.actor, slot.outlet, '在这里新建菜品');
  if (!can(ctx.actor, DISH_PRICE_PERMISSION)) throw forbidden('新建菜品要定价，需要「菜品管理：定价与改价」的权限');
  let prices = f.prices;
  if (prices.some((p) => p.price <= 0)) {
    if (slot.outlet === 'fruit' && (await loadDiningRules(tx)).fruitFree) {
      prices = [{ tier: DISH_PRICE_TIER, price: 100 }];
    } else {
      throw badRequest('售价必须大于 0', { field: 'prices.standard' });
    }
  }
  const refs = await lockItems(tx, [...f.addons, ...f.combo.map((c) => c.itemId), ...swapTargetsOf(f)]);
  await checkFields(tx, null, f, refs);
  // 新分类加进这一处的名单（规则锁，在菜品行之后、分区锁之前）
  if (byGroup) await addDishGroup(tx, slot, ctx.actor.id);
  // 价目分类（券、部门营业额按它）编辑框不显示：新菜按出品口给（SM12）
  const category = f.category || NEW_DISH_CATEGORY[slot.outlet];
  checkRoomSet(null, f.roomSet, f.combo.length);
  const methods = normalizeMethods(f, null);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO service_items (name, category, price, technician_required, station_id, dining_outlet, dining_group, dish_image_id, active, sort_order)
    VALUES (${f.name}, ${category}, ${defaultPrice(prices)}, false, ${f.stationId}, ${slot.outlet}, ${slot.group}, ${f.imageId}, ${f.active},
            (SELECT coalesce(max(sort_order), 0) + 1 FROM service_items))
    RETURNING id`;
  const id = row!.id;
  await tx`
    INSERT INTO service_item_prices (item_id, tier, price)
    SELECT ${id}, unnest(${prices.map((p) => p.tier)}::text[]), unnest(${prices.map((p) => p.price)}::bigint[])`;
  // 新建的菜：做法、加料、套餐内容直接写（没有旧的要先删）
  await writeMethods(tx, id, methods, true);
  await writeAddons(tx, id, f.addons, true);
  await writeCombo(tx, id, resolveCombo(f.combo, [], refs), true);
  await writeDishWindows(tx, id, f, { fresh: true });
  await writePrintStations(tx, id, f.printStations, f.stationId, ctx.actor.id, { fresh: true });
  await writeSalePeriods(tx, id, f.salePeriods, { fresh: true });
  await writeWaterGift(tx, id, f.waterGift, { fresh: true });
  await writeDishUnit(tx, id, f.unit, { fresh: true });
  await writeDishSpec(tx, id, f.spec, { fresh: true });
  await writeZoneLimits(tx, id, f.zoneIds, ctx.actor.id, { fresh: true });
  await writeSheetLocations(tx, id, f.locations, null, ctx.actor.id);
  await writeRoomSet(tx, id, null, f.roomSet, ctx.actor.id);
  await recordPriceChanges(tx, { itemId: id, itemName: f.name, before: [], after: prices, reason: opts.reason, source: opts.source, staffId: ctx.actor.id });
  return id;
}

/**
 * 改一道菜的名称、分类、出品口与小类、档口、图片、做法、加料、套餐内容（事务里；「菜品维护」锁已取）。
 * 要这道菜现在所在出品口的维护权限，挪到另一个出品口还要那一个的。返回改了什么（什么都没改返回空，不动这一行）
 */
export async function updateDishTx(tx: Tx, ctx: OpContext, id: number, f: DishFieldsData, opts: { rev?: string } = {}): Promise<FieldChange[]> {
  const locked = await lockItems(tx, [id, ...f.addons, ...f.combo.map((c) => c.itemId), ...swapTargetsOf(f)]);
  const cur = locked.get(id);
  if (!cur || !isDishState(cur)) throw notDish();
  if (cur.purged) throw purgedDish(cur);
  if (opts.rev !== undefined && opts.rev !== cur.rev) throw conflict('DISH_CHANGED', `「${cur.name}」刚刚被别人改过，请刷新后再改`);
  const outlets = await loadDiningOutlets(tx);
  const from = slotOfState(cur);
  const { slot: to, byGroup } = await slotOfInput(tx, f, { stationId: cur.stationId, outlet: from.outlet }, outlets);
  assertOutlet(ctx.actor, from.outlet, `改「${cur.name}」`);
  if (to.outlet !== from.outlet) assertOutlet(ctx.actor, to.outlet, `把「${cur.name}」挪到${DINING_OUTLET_LABELS[to.outlet]}`);
  const station = await checkFields(tx, cur, f, locked);
  // 新分类加进这一处的名单（规则锁，在菜品行之后、分区锁之前）
  if (byGroup) await addDishGroup(tx, to, ctx.actor.id);
  const kids = await childrenOf(tx, id);

  // 菜品 SKU 表第 3 批（3c）：价目表不再管菜，名称、分类只在这里（与《菜品SKU》表）改，不写回价目表
  const changes: FieldChange[] = [];
  if (cur.name !== f.name) changes.push({ label: '名称', before: cur.name, after: f.name });
  if (cur.category !== f.category) changes.push({ label: '分类', before: cur.category || '（空）', after: f.category || '（空）' });
  // 出品口与小类：原来按默认归的、现在选的与默认一样，不算改（不把「按默认」写成设过）
  const slotChanged = from.outlet !== to.outlet || from.group !== to.group;
  if (slotChanged) changes.push({ label: '出品口与小类', before: slotLabel(from), after: slotLabel(to) });
  // 但按默认归的菜，默认归到哪是看分类与档口的：这次改了分类或档口，不写明的话保存以后会跟着跑到另一处——
  // 页面上选的是哪一处就写明哪一处（也免得没有另一处权限的人借换档口把菜挪过去）
  const kept = dishSlotOf({ outlet: cur.diningOutlet, group: cur.diningGroup, category: f.category, stationName: station.name, active: cur.active }, outlets);
  const writeSlot = kept.outlet !== to.outlet || kept.group !== to.group;
  if (cur.stationId !== f.stationId) changes.push({ label: '档口', before: cur.stationName ?? '', after: station.name });
  if (cur.dishImageId !== f.imageId) changes.push({ label: '图片', before: cur.dishImageId ? '有' : '没有', after: f.imageId ? (cur.dishImageId ? '换了一张' : '有') : '没有' });
  // 做法（8.1.17 带分组、加价、必选）：按 Excel 一格的写法比较，分组、加价、必选、先后变了都算改
  const methods = normalizeMethods(f, kids.methods);
  const methodsBefore = methodsCellText(kids.methods.options, kids.methods.groups);
  const methodsAfter = methodsCellText(methods.options, methods.groups);
  const methodsChanged = methodsBefore !== methodsAfter;
  if (methodsChanged) changes.push({ label: '做法', before: methodsBefore || '（没有）', after: methodsAfter || '（没有）' });
  const addonsChanged = !sameList(
    kids.addons.map((a) => a.id),
    f.addons,
  );
  if (addonsChanged) {
    changes.push({ label: '加料', before: listText(kids.addons.map((a) => a.name)), after: listText(f.addons.map((a) => locked.get(a)!.name)) });
  }
  // 套餐内容（8.1.17 带可换成的菜与差价）
  const combo = resolveCombo(f.combo, kids.combo, locked);
  const roomSet = (await loadRoomSets(tx, [id])).get(id) ?? null;
  checkRoomSet(roomSet, f.roomSet, combo.length);
  const comboChanged = !sameList(kids.combo.map(comboKey), combo.map(comboKey));
  if (comboChanged) {
    const nameOf = (itemId: number) => locked.get(itemId)?.name ?? kids.combo.flatMap((k) => k.swaps).find((w) => w.itemId === itemId)?.name ?? '';
    changes.push({
      label: '套餐内容',
      before: comboText(kids.combo),
      after: comboText(combo.map((c) => ({ ...c, name: nameOf(c.itemId), swaps: c.swaps.map((w) => ({ ...w, name: nameOf(w.itemId) })) }))),
    });
  }
  // 8.1.39：售卖时段、档口时段（不带的不改）：有变化的直接写，下面跟别的改动一起改版本
  changes.push(...(await writeDishWindows(tx, id, f)));
  changes.push(...(await writePrintStations(tx, id, f.printStations, f.stationId, ctx.actor.id)));
  changes.push(...(await writeSalePeriods(tx, id, f.salePeriods)));
  changes.push(...(await writeWaterGift(tx, id, f.waterGift)));
  changes.push(...(await writeDishUnit(tx, id, f.unit)));
  changes.push(...(await writeDishSpec(tx, id, f.spec)));
  changes.push(...(await writeZoneLimits(tx, id, f.zoneIds, ctx.actor.id)));
  changes.push(...(await writeSheetLocations(tx, id, f.locations, from.outlet, ctx.actor.id)));
  changes.push(...(await writeRoomSet(tx, id, roomSet, f.roomSet, ctx.actor.id)));
  if (changes.length === 0) return [];

  await tx`
    UPDATE service_items SET name = ${f.name}, category = ${f.category}, station_id = ${f.stationId}, dish_image_id = ${f.imageId},
           ${writeSlot ? tx`dining_outlet = ${to.outlet}, dining_group = ${to.group},` : tx``}
           ${/* 挪到别的小类：原来排的先后不再算（排在新小类的最后，8.1.17） */ slotChanged ? tx`dish_sort = NULL,` : tx``} updated_at = clock_timestamp()
    WHERE id = ${id}`;
  if (methodsChanged) await writeMethods(tx, id, methods);
  if (addonsChanged) await writeAddons(tx, id, f.addons);
  if (comboChanged) await writeCombo(tx, id, combo);
  return changes;
}

/**
 * 上架 / 下架（事务里）：要这道菜所在出品口的维护权限；带了页面看到的版本（rev）的，与锁住以后的不一样整笔拒绝。
 * 本来就是这个状态返回 false、不动这一行
 */
export async function setDishActiveTx(tx: Tx, ctx: OpContext, id: number, active: boolean, opts: { rev?: string } = {}): Promise<{ name: string; changed: boolean }> {
  const cur = (await lockItems(tx, [id])).get(id);
  if (!cur || !isDishState(cur)) throw notDish();
  if (cur.purged) throw purgedDish(cur);
  assertOutlet(ctx.actor, slotOfState(cur).outlet, `把「${cur.name}」${active ? '上架' : '下架'}`);
  if (opts.rev !== undefined && opts.rev !== cur.rev) throw changedSince(cur, active ? '上架' : '下架');
  if (cur.active === active) return { name: cur.name, changed: false };
  // 2026-12-11：导入的草稿补齐以前不能上架。补齐了、有人上架了：草稿的标记去掉（菜品理顺第 4 批：价目表切换生效只按标记不上架草稿，
  // 不去掉的话切换一次又下架了）
  if (active) {
    await assertDraftComplete(tx, id);
    // 停售期间它的分类没有在售的菜用、从名单里去掉了：加回来（规则锁，在菜品行之后、草稿标记之前；第 4.2 节）
    await addDishGroup(tx, cur.slot, ctx.actor.id);
    if ((await loadDishDrafts(tx)).has(id)) await writeDishDrafts(tx, new Map([[id, null]]), ctx.actor.id);
  }
  await tx`UPDATE service_items SET active = ${active}, updated_at = clock_timestamp() WHERE id = ${id}`;
  return { name: cur.name, changed: true };
}

/**
 * 改价（事务里）：要「定价与改价」与这道菜所在出品口的维护权限；改的是全公司的价目（各档），默认档的价同步到 service_items.price；
 * 每一档的变化记一条改价记录。以前的订单不动（明细上留着当时的单价）。返回改了哪几档（没变返回空）
 */
export async function changeDishPriceTx(
  tx: Tx,
  ctx: OpContext,
  id: number,
  prices: TierPrice[],
  opts: { reason: string; source: DishPriceSource; expected?: TierPrice[]; rev?: string },
): Promise<{ name: string; diff: ReturnType<typeof priceDiff> }> {
  const cur = (await lockItems(tx, [id])).get(id);
  if (!cur || !isDishState(cur)) throw notDish();
  if (cur.purged) throw purgedDish(cur);
  const outlet = slotOfState(cur).outlet;
  if (!can(ctx.actor, DISH_PRICE_PERMISSION)) throw forbidden('没有「菜品管理：定价与改价」的权限');
  assertOutlet(ctx.actor, outlet, `改「${cur.name}」的价格`);
  if (opts.expected && priceDiff(opts.expected, cur.prices).length > 0) {
    throw conflict('DISH_PRICE_STALE', `「${cur.name}」的价格刚刚被别人改过（现在是 ${pricesText(cur.prices)}），请刷新后再改`, { prices: cur.prices });
  }
  // 价格看着一样也可能是「改过去又改回来」：再核对版本，晚到的旧改价不会把价又改一遍
  if (opts.rev !== undefined && opts.rev !== cur.rev) throw changedSince(cur, '改价');
  const diff = priceDiff(cur.prices, prices);
  if (diff.length === 0) return { name: cur.name, diff };
  // 菜品 SKU 表第 3 批（3c）：价目表不再管菜，菜价只在菜品管理（与《菜品SKU》表）改
  for (const d of diff) {
    if (d.newPrice === null) {
      await tx`DELETE FROM service_item_prices WHERE item_id = ${id} AND tier = ${d.tier}`;
    } else {
      await tx`
        INSERT INTO service_item_prices (item_id, tier, price) VALUES (${id}, ${d.tier}, ${d.newPrice})
        ON CONFLICT (item_id, tier) DO UPDATE SET price = EXCLUDED.price`;
    }
  }
  await tx`UPDATE service_items SET price = ${defaultPrice(prices)}, updated_at = clock_timestamp() WHERE id = ${id}`;
  await recordPriceChanges(tx, { itemId: id, itemName: cur.name, before: cur.prices, after: prices, reason: opts.reason, source: opts.source, staffId: ctx.actor.id });
  return { name: cur.name, diff };
}

// ───────────────────────── 操作编号 ─────────────────────────

/** dish_ops 里一个编号的记录：result.abandoned 为真的是「确认作废」登记的（没办，原请求之后再到也不办） */
interface DishOpRow {
  opType: DishOpType;
  requestHash: string;
  itemId: number | null;
  result: Record<string, unknown>;
  createdAt: string;
}
const isAbandonedRow = (row: DishOpRow) => row.result?.abandoned === true;
const readDishOp = async (db: Db, key: string) => (await db<DishOpRow[]>`SELECT op_type, request_hash, item_id, result, created_at FROM dish_ops WHERE client_key = ${key}`)[0];

/**
 * 带操作编号的一笔菜品维护：同一个编号排队（操作编号的咨询锁，与「确认作废」同一把），已经办过的——内容一样返回第一次的结果，
 * 内容不同拒绝；已经确认作废的整笔不做（OP_ABANDONED）；没办过的取「菜品维护」锁、办理、记下编号
 */
export async function runDishOp<R extends Record<string, unknown>>(
  deps: Deps,
  opts: { key: string; opType: DishOpType; requestHash: string; staffId: number },
  body: (tx: Tx) => Promise<{ itemId: number | null; result: R }>,
): Promise<{ itemId: number | null; result: R; replayed: boolean }> {
  return withTx(deps.sql, async (tx) => {
    await lockOpKey(tx, opts.key);
    const seen = (await readDishOp(tx, opts.key)) as (DishOpRow & { result: R }) | undefined;
    if (seen) {
      if (isAbandonedRow(seen)) throw abandonedError();
      if (seen.opType !== opts.opType || seen.requestHash !== opts.requestHash) {
        throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次不同的操作，请刷新页面后重新发起');
      }
      return { itemId: seen.itemId, result: seen.result, replayed: true };
    }
    await lockDishLedger(tx);
    const done = await body(tx);
    await tx`
      INSERT INTO dish_ops (client_key, op_type, request_hash, item_id, result, staff_id)
      VALUES (${opts.key}, ${opts.opType}, ${opts.requestHash}, ${done.itemId}, ${tx.json(done.result as never)}, ${opts.staffId})`;
    return { ...done, replayed: false };
  }) as Promise<{ itemId: number | null; result: R; replayed: boolean }>;
}

// ───────────────────────── 新增、编辑、上下架、改价 ─────────────────────────

async function createDish(deps: Deps, raw: unknown, ctx: OpContext): Promise<DishSaveResult> {
  const { clientKey: key, ...input } = parse(CreateInput, raw);
  const run = await runDishOp(deps, { key, opType: 'create', requestHash: hashRequest(input), staffId: ctx.actor.id }, async (tx) => {
    const id = await createDishTx(tx, ctx, input, { reason: '新建菜品', source: 'dishes' });
    // 实际归到的出品口与分类（编辑框交的分类按档口1 定出品口）
    const [made] = await tx<{ diningOutlet: DiningOutlet; diningGroup: string }[]>`SELECT dining_outlet, dining_group FROM service_items WHERE id = ${id}`;
    const slot: DiningSlot = { outlet: made!.diningOutlet, group: made!.diningGroup };
    await auditOp(tx, ctx, {
      action: 'dish_saved',
      targetType: 'item',
      targetId: id,
      detail: {
        name: input.name,
        summary: `新建菜品「${input.name}」（${slotLabel(slot)}，${pricesText(input.prices)}）${input.active ? '' : '，先不上架'}`,
      },
    });
    return { itemId: id, result: {} };
  });
  return { dish: await getDish(deps.sql, deps, run.itemId!), replayed: run.replayed };
}

async function updateDish(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<DishSaveResult> {
  const { clientKey: key, rev, ...input } = parse(UpdateInput, raw);
  const run = await runDishOp(deps, { key, opType: 'update', requestHash: hashRequest({ id, rev, ...input }), staffId: ctx.actor.id }, async (tx) => {
    const changes = await updateDishTx(tx, ctx, id, input, { rev });
    // 2026-12-11：草稿在编辑里看过、保存了，小类、出品档口、分区就算补齐（价格要改价）
    await clearDishDraft(tx, id, ['小类', '出品档口', '分区'], ctx.actor.id);
    if (changes.length) {
      await auditOp(tx, ctx, {
        action: 'dish_saved',
        targetType: 'item',
        targetId: id,
        detail: {
          name: input.name,
          changes,
          summary: `修改菜品「${input.name}」：${changes.map((c) => `${c.label} ${c.before} → ${c.after}`).join('；')}`.slice(0, 500),
        },
      });
    }
    return { itemId: id, result: {} };
  });
  return { dish: await getDish(deps.sql, deps, run.itemId!), replayed: run.replayed };
}

async function setDishActive(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<DishSaveResult> {
  const { clientKey: key, active, rev } = parse(ActiveInput, raw);
  const run = await runDishOp(deps, { key, opType: 'active', requestHash: hashRequest({ id, active, rev }), staffId: ctx.actor.id }, async (tx) => {
    const r = await setDishActiveTx(tx, ctx, id, active, { rev });
    if (r.changed) {
      await auditOp(tx, ctx, {
        action: 'dish_active_set',
        targetType: 'item',
        targetId: id,
        detail: { name: r.name, active, summary: `菜品「${r.name}」${active ? '上架' : '下架'}` },
      });
    }
    return { itemId: id, result: {} };
  });
  return { dish: await getDish(deps.sql, deps, run.itemId!), replayed: run.replayed };
}

async function changeDishPrice(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<DishSaveResult> {
  const { clientKey: key, ...input } = parse(PriceInput, raw);
  const run = await runDishOp(deps, { key, opType: 'price', requestHash: hashRequest({ id, ...input }), staffId: ctx.actor.id }, async (tx) => {
    const r = await changeDishPriceTx(tx, ctx, id, input.prices, { reason: input.reason, source: 'dishes', expected: input.expected, rev: input.rev });
    if (r.diff.length === 0) throw unprocessable('DISH_PRICE_SAME', '价格没有变，不用改');
    await auditOp(tx, ctx, {
      action: 'dish_price_changed',
      targetType: 'item',
      targetId: id,
      detail: {
        name: r.name,
        changes: r.diff,
        reason: input.reason,
        summary: `菜品「${r.name}」改价：${r.diff.map(priceChangeText).join('；')}（${input.reason}）`.slice(0, 500),
      },
    });
    return { itemId: id, result: {} as { note?: unknown } };
  });
  // 3c 以前的改价可能带一句价目表草稿的提示（原样重提时照旧给回）
  const note = typeof run.result.note === 'string' ? run.result.note : undefined;
  return { dish: await getDish(deps.sql, deps, run.itemId!), replayed: run.replayed, ...(note ? { note } : {}) };
}

// ───────────────────────── 8.1.17：批量上下架、删除与恢复（BW10，docs/DISHES_V8117.md 第 6 节） ─────────────────────────

const idList = z.array(z.number().int().positive(), '请选菜品').min(1, '请选菜品').max(MAX_DISH_BATCH, `一次最多 ${MAX_DISH_BATCH} 道`).refine(unique, '同一道菜选了两次');
/** 批量上下架：每一道带页面看到的版本（revs 与 ids 一一对应），在锁里核对，有一道对不上整批拒绝（与单道上下架同一个道理） */
const BulkActiveInput = z
  .object({ clientKey, ids: idList, revs: z.array(revInput, '缺少版本，请刷新后重试'), active: z.boolean('请指明上架还是下架') })
  .refine((v) => v.revs.length === v.ids.length, '版本与菜品对不上，请刷新后重试');
/** 删除、恢复：带页面看到的版本，晚到的旧请求不会把别人刚恢复 / 删除的菜又改回去 */
const KeyInput = z.object({ clientKey, rev: revInput });

/** 批量上架 / 下架：每一道照它的出品口核对维护权限（有一道不行整批拒绝）；本来就是这个状态的不动 */
async function setDishesActive(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ changed: number; replayed: boolean }> {
  const { clientKey: key, ids, revs, active } = parse(BulkActiveInput, raw);
  const revOf = new Map(ids.map((id, i) => [id, revs[i]!]));
  const sorted = [...ids].sort((a, b) => a - b);
  const requestHash = hashRequest({ ids: sorted, revs: sorted.map((id) => revOf.get(id)), active });
  const run = await runDishOp(deps, { key, opType: 'bulk_active', requestHash, staffId: ctx.actor.id }, async (tx) => {
    const locked = await lockItems(tx, ids);
    const denied: string[] = [];
    for (const id of sorted) {
      const cur = locked.get(id);
      if (!cur || !isDishState(cur)) throw notDish();
      if (cur.purged) throw purgedDish(cur);
      if (!can(ctx.actor, DISH_OUTLET_PERMISSIONS[slotOfState(cur).outlet])) denied.push(`「${cur.name}」`);
    }
    if (denied.length) throw forbidden(`没有这几道菜所在出品口的维护权限，不能批量${active ? '上架' : '下架'}：${denied.join('')}`);
    // 权限都有再核对版本：有一道被别人（或晚到的另一笔）先改过，整批不做
    for (const id of sorted) {
      const cur = locked.get(id)!;
      if (revOf.get(id) !== cur.rev) throw changedSince(cur, `批量${active ? '上架' : '下架'}`);
    }
    const changed = sorted.filter((id) => locked.get(id)!.active !== active);
    // 2026-12-11：导入的草稿补齐以前不能上架（有一道是草稿整批拒绝）。补齐了、成批上架的：草稿的标记一起去掉，与单道上架一样
    // （价目表切换生效只按标记不上架草稿，不去掉的话切换一次又下架了，Codex 审查 c4392a3 的 P1）
    if (active && changed.length) {
      for (const id of changed) await assertDraftComplete(tx, id);
      // 分类已经从名单里去掉了的（停售期间没有在售的菜用）一起加回来，与单道上架一样
      await addDishGroups(
        tx,
        changed.map((id) => locked.get(id)!.slot),
        ctx.actor.id,
      );
      const drafts = await loadDishDrafts(tx);
      const done = changed.filter((id) => drafts.has(id));
      if (done.length) await writeDishDrafts(tx, new Map(done.map((id) => [id, null])), ctx.actor.id);
    }
    if (changed.length) {
      // 删除了的重新上架就不再算删除（迁移 196 的触发器清掉标记）
      await tx`UPDATE service_items SET active = ${active}, updated_at = clock_timestamp() WHERE id IN ${tx(changed)}`;
      await auditOp(tx, ctx, {
        action: 'dishes_active_bulk',
        targetType: 'dishes',
        detail: { active, count: changed.length, summary: `批量${active ? '上架' : '下架'} ${changed.length} 道：${changed.map((id) => locked.get(id)!.name).join('、')}`.slice(0, 500) },
      });
    }
    return { itemId: null, result: { changed: changed.length } };
  });
  return { changed: Number(run.result.changed), replayed: run.replayed };
}

/**
 * 删除 = 下架并从菜品表默认隐藏（价目项目不删：以前的订单、账单、报表照旧）；恢复 = 回到菜品表（还是下架的，要卖再点上架）。
 * 要这道菜所在出品口的维护权限；本来就是这个样子的不动
 */
async function setDishDeleted(deps: Deps, id: number, raw: unknown, ctx: OpContext, deleted: boolean): Promise<DishSaveResult> {
  const { clientKey: key, rev } = parse(KeyInput, raw);
  const run = await runDishOp(deps, { key, opType: deleted ? 'delete' : 'restore', requestHash: hashRequest({ id, rev }), staffId: ctx.actor.id }, async (tx) => {
    const cur = (await lockItems(tx, [id])).get(id);
    if (!cur || !isDishState(cur)) throw notDish();
    // 已清理的：再删一次照旧不动（原样重提拿回原结果在锁之前就返回了），恢复明确拒绝
    if (cur.purged && !deleted) throw purgedDish(cur);
    assertOutlet(ctx.actor, slotOfState(cur).outlet, `${deleted ? '删除' : '恢复'}「${cur.name}」`);
    if (rev !== cur.rev) throw changedSince(cur, deleted ? '删除' : '恢复');
    if (cur.deleted === deleted) return { itemId: id, result: {} };
    if (deleted) {
      await tx`
        UPDATE service_items SET active = false, dish_deleted_at = clock_timestamp(), dish_deleted_by = ${ctx.actor.id}, updated_at = clock_timestamp() WHERE id = ${id}`;
    } else {
      await tx`UPDATE service_items SET dish_deleted_at = NULL, dish_deleted_by = NULL, updated_at = clock_timestamp() WHERE id = ${id}`;
    }
    await auditOp(tx, ctx, {
      action: deleted ? 'dish_deleted' : 'dish_restored',
      targetType: 'item',
      targetId: id,
      detail: { name: cur.name, summary: deleted ? `删除菜品「${cur.name}」（下架并从菜品表隐藏${cur.active ? '' : '；删除前已经下架'}）` : `恢复菜品「${cur.name}」（回到菜品表，仍是下架）` },
    });
    return { itemId: id, result: {} };
  });
  return { dish: await getDish(deps.sql, deps, run.itemId!), replayed: run.replayed };
}

// ───────────────────────── 结果待确认：按编号查回、确认作废 ─────────────────────────

const OpTypeInput = z.enum(DISH_OP_TYPES, '操作类型不对，请刷新后重试');
const OpKeyParam = z.object({ key: z.uuid('操作编号不对') });
const AbandonInput = z.object({ type: OpTypeInput, itemId: z.number().int().positive().nullish() });

/** 编号已有的记录 → 查回的结果（声明的类型与记下的不一样：这个编号是别的操作的，原请求不会按声明的那种生效） */
async function lookupOf(db: Db, deps: Deps, row: DishOpRow | undefined, type: DishOpType): Promise<DishOpLookup> {
  if (!row) return { found: false, abandoned: false };
  if (row.opType !== type) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号属于另一种菜品操作，请刷新后核对');
  if (isAbandonedRow(row)) return { found: false, abandoned: true };
  const dish = row.itemId === null ? null : await getDish(db, deps, row.itemId).catch(() => null);
  return { found: true, type: row.opType, itemId: row.itemId, dish, result: row.result, at: new Date(row.createdAt).toISOString() };
}

/** 按编号只读查回：查不到只说明此刻还没有已提交的结果（原请求可能还在路上或在等锁），不能据此断定没有生效 */
const lookupDishOp = async (deps: Deps, key: string, type: DishOpType) => lookupOf(deps.sql, deps, await readDishOp(deps.sql, key), type);

/**
 * 确认作废一个结果不明的编号：按声明的类型检查权限（改价要「定价与改价」，其余要任一处的维护权限；带了菜的再要这道菜所在出品口的），
 * 与原请求写编号取同一把咨询锁——
 *   · 编号已经办过：返回查回的结果，不作废；
 *   · 还没办：在 dish_ops 记一条作废（result.abandoned），原请求之后即使到达也整笔不做（runDishOp 抛 OP_ABANDONED）；
 *   · 原请求恰好正在办：等它提交（最多 5 秒）再答，等不到这一次失败、仍是待确认。
 */
async function abandonDishOp(deps: Deps, key: string, raw: unknown, ctx: OpContext): Promise<DishOpLookup> {
  const { type, itemId } = parse(AbandonInput, raw);
  // 改价、新增（新增要定价）本身要「定价与改价」：作废它们也要
  if ((type === 'price' || type === 'create') && !can(ctx.actor, DISH_PRICE_PERMISSION)) throw forbidden(`作废${DISH_OP_LABELS[type]}要有「菜品管理：定价与改价」的权限`);
  // 清理单删除（菜品理顺 LS12）、合并同名菜（LS4）只给能管价目的人（店主、店总）：作废它们也要
  if ((type === 'cleanup' || type === 'merge') && !can(ctx.actor, 'catalog.manage')) throw forbidden(`作废${DISH_OP_LABELS[type]}要有「管理充值套餐与消费项目」的权限`);
  // 菜品 SKU 表（店主 2026-12-14）：上传、退回要「导入菜品表」或能管价目的权限，作废它们也要
  if ((type === 'sheet' || type === 'sheet_rollback') && !can(ctx.actor, 'dish.import') && !can(ctx.actor, 'catalog.manage')) {
    throw forbidden(`作废${DISH_OP_LABELS[type]}要有「导入菜品表」的权限`);
  }
  // 作废的接口也放「维护电子菜单」的人（只改图文，LS3）、「导入菜品表」的人（上传、退回菜品表，上面已核对）进来：别的类型照旧要任一处的菜品维护权限
  const ownCheck = type === 'media' || type === 'media_bulk' || type === 'sheet' || type === 'sheet_rollback';
  if (!ownCheck && !Object.values(DISH_OUTLET_PERMISSIONS).some((p) => can(ctx.actor, p))) throw forbidden(`作废${DISH_OP_LABELS[type]}要有菜品维护权限`);
  const row = await withTx(deps.sql, async (tx) => {
    await lockOpKey(tx, key);
    const seen = await readDishOp(tx, key);
    if (seen) return seen;
    const dish = itemId ? (await readItems(tx, [itemId])).get(itemId) : undefined;
    // 改图文（菜品理顺 LS3）：「维护电子菜单」的人也能改，作废也能
    if (dish && isDishState(dish) && !(type === 'media' && can(ctx.actor, 'emenu.manage'))) assertOutlet(ctx.actor, slotOfState(dish).outlet, `作废「${dish.name}」的${DISH_OP_LABELS[type]}`);
    const ref = dish && isDishState(dish) ? dish.id : null;
    await tx`
      INSERT INTO dish_ops (client_key, op_type, request_hash, item_id, result, staff_id)
      VALUES (${key}, ${type}, ${hashRequest({ abandoned: key })}, ${ref}, ${tx.json({ abandoned: true })}, ${ctx.actor.id})`;
    await auditOp(tx, ctx, {
      action: 'dish_op_abandoned',
      targetType: 'operation',
      targetId: key,
      detail: { key, type, itemId: ref, summary: `作废结果待确认的${DISH_OP_LABELS[type]}${dish ? `（「${dish.name}」）` : ''}：原请求之后再到也不生效` },
    });
    return undefined;
  });
  if (!row) return { found: false, abandoned: true };
  return lookupOf(deps.sql, deps, row, type);
}

// ───────────────────────── 路由 ─────────────────────────

const BoardQuery = z.object({
  q: z.string().max(40).default(''),
  outlet: z.enum(['restaurant', 'water', 'fruit'], '出品口不对').optional(),
  status: z.string().refine(isDishStatusFilter, '状态不对').default('all'),
  /** 8.1.17：带筛选条件时也列出删除了的 */
  deleted: z.enum(['0', '1']).optional(),
});

export function registerDishRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 菜品理顺 LS3：「维护电子菜单」的人看得到菜品表（只改图文）；菜品 SKU 表第 3 批（3c）：「导入菜品表」的看得到（在这里导出、上传表）
  const view = guardAny(...DISH_PERMISSIONS, 'emenu.manage', 'dish.import');
  // 维护：三个出品口有任一项才进得来；具体到哪道菜在事务里按库里的出品口核对
  const manage = guardAny(...Object.values(DISH_OUTLET_PERMISSIONS));
  // 传图：「维护电子菜单」的人只改图文也要用（LS3）
  const mediaToo = guardAny(...Object.values(DISH_OUTLET_PERMISSIONS), 'emenu.manage');

  app.get('/api/dining/dishes', { preHandler: view }, async (req) => {
    const q = parse(BoardQuery, req.query ?? {});
    const filtered = q.q.trim() !== '' || q.outlet !== undefined || q.status !== 'all' || q.deleted !== undefined;
    return dishesBoard(sql, deps, filtered ? { q: q.q, outlet: q.outlet ?? null, status: q.status as DishFilter['status'], showDeleted: q.deleted === '1' } : undefined);
  });
  app.post('/api/dining/dishes', { preHandler: manage, ...productWrite(deps, '新建菜品') }, async (req, reply) => {
    const r = await createDish(deps, req.body, ctxOf(req));
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
  app.put('/api/dining/dishes/:id', { preHandler: manage, ...productWrite(deps, '改菜品') }, async (req) => updateDish(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/dining/dishes/:id/active', { preHandler: manage }, async (req) => setDishActive(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/dining/dishes/one-price-notice/ack', { preHandler: guard(DISH_PRICE_PERMISSION) }, async (req) => ackOnePriceNotice(deps, ctxOf(req)));
  app.post('/api/dining/dishes/:id/price', { preHandler: guard(DISH_PRICE_PERMISSION) }, async (req) => changeDishPrice(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  // 8.1.39：计价方式（按价目 / 时价、杂项 / 称重），与改价同一项权限
  app.post('/api/dining/dishes/:id/price-mode', { preHandler: guard(DISH_PRICE_PERMISSION) }, async (req) => setDishPriceMode(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  // 8.1.17（BW10）：批量上下架、删除（下架并隐藏）与恢复；排序、批量改档口餐段分区在菜品 SKU 表第 3 批删掉（表里行的先后、上传菜品表，SM15）
  app.post('/api/dining/dishes/active-bulk', { preHandler: manage }, async (req) => setDishesActive(deps, req.body, ctxOf(req)));
  app.post('/api/dining/dishes/:id/delete', { preHandler: manage, ...productWrite(deps, '删除菜品') }, async (req) => setDishDeleted(deps, parse(idParam, req.params).id, req.body, ctxOf(req), true));
  app.post('/api/dining/dishes/:id/restore', { preHandler: manage, ...productWrite(deps, '恢复菜品') }, async (req) =>
    setDishDeleted(deps, parse(idParam, req.params).id, req.body, ctxOf(req), false),
  );
  app.get('/api/dining/dishes/price-changes', { preHandler: view }, async (req) => dishPriceChanges(sql, req.query));
  // 结果待确认（8.1.16）：按编号查回（看得到菜品的都能查）、确认作废（按声明的类型核对权限）
  app.get('/api/dining/dishes/ops/:key', { preHandler: view }, async (req) => {
    const { key } = parse(OpKeyParam, req.params);
    const { type } = parse(z.object({ type: OpTypeInput }), req.query ?? {});
    return lookupDishOp(deps, key, type);
  });
  // 作废上传菜品表的结果待确认：「导入菜品表」的也要用（类型在 abandonDishOp 里再核对）
  app.post('/api/dining/dishes/ops/:key/abandon', { preHandler: guardAny(...Object.values(DISH_OUTLET_PERMISSIONS), 'emenu.manage', 'dish.import') }, async (req) =>
    abandonDishOp(deps, parse(OpKeyParam, req.params).key, req.body, ctxOf(req)),
  );

  app.get('/api/dining/dishes/export.xlsx', { preHandler: view }, async (req, reply) => {
    const file = await dishesXlsx(sql, await dishesBoard(sql, deps));
    await auditOp(sql, req, { action: 'export', targetType: 'dishes', detail: { count: file.count } });
    return xlsxReply(reply, file.fileName, file.buffer);
  });

  // 图片：原图 Base64 直传，单张最大 10 MB；存在电子菜单的图片表里（按内容去重、只追加）
  app.post('/api/dining/dishes/images', { preHandler: mediaToo, bodyLimit: EMENU_IMAGE_BODY_LIMIT }, async (req, reply) => {
    const img = await saveEmenuImage(sql, deps.config, req.body, req.actor);
    reply.code(201);
    return { id: img.id, url: dishImageUrl(img.id)! };
  });
  app.get('/api/dining/dishes/images/:id', { preHandler: view }, async (req, reply) => {
    const img = await emenuImage(sql, deps.config, parse(idParam, req.params).id, req.actor.id);
    reply.header('content-type', img.mime).header('cache-control', 'private, max-age=31536000, immutable');
    return reply.send(img.data);
  });
}

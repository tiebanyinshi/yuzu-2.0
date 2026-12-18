// 房态中心（8.1.15，《浴族系统需求汇总》房态中心 1–4，见 docs/ROOM_CENTER_V8115.md）：
//   · 房型（后台可配）与看板：按房型分页签，每个页签的总数与空闲 / 在用 / 待清 / 维修 / 已预订各几间，房间卡片（房号、状态、客人、技师、已用时长、金额）；
//   · 房间历史：房态中心自己的事件，加上这间房里的钟单、使用单；
//   · 登记表单要问的两样：手牌上的客人（会员与档阶）、出单员的工号；
//   · 「结果待确认」：房间动作（space_state / space_dispatch）按编号查回、确认作废（按原业务的权限；只管打扫的后勤没有前台权限也能处理）。
// 给别的模块的只读入口 currentGuestOfSpace（这间房里现在是哪位客人——餐饮「只填房号」点单用）在 room-state.ts。
// 状态怎么算在 room-center-core.ts，写操作在 room-center-ops.ts；客房的卡片直接用客房的房态看板（rooms.ts），不另算一遍。
// 谁能看：看得到客房、钟房、派对房其中一样的岗位。没有前台、钟房、客房操作权限的（只管打扫的后勤）只看得到手牌号，不显示客人姓名。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { maskPhone } from '@shared/mask';
import { normalizeTagCode, TAG_CODE_PATTERN, ZONE_LABELS, type FrontdeskOpLookup } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import {
  categoryProblem,
  compareLobbyRows,
  defaultCategoriesWithout,
  EMPTY_ROOM_COUNTS,
  MAX_CATEGORY_GROUP,
  MAX_CATEGORY_NAME,
  MAX_CATEGORY_TYPES,
  OTHER_CATEGORY_KEY,
  ROOM_COUNT_KEY,
  ROOM_EVENT_LABELS,
  ROOM_GUEST_NOTES_MAX,
  isLobbyBusinessType,
  isPartyHostType,
  isRoomStatusOnly,
  lobbyRowName,
  lobbyRowOf,
  ROOM_SOURCES,
  ROOM_START_LABELS,
  roomKindOf,
  type RoomCard,
  type RoomCategoriesAdmin,
  type RoomSource,
  type RoomCategory,
  type RoomCategoryView,
  type RoomCenterBoard,
  type RoomCenterBooking,
  type RoomCounts,
  type RoomEventKind,
  type RoomGuestItemNote,
  type RoomGuestLookup,
  type RoomGuestProfile,
  type RoomGuestView,
  type RoomHistory,
  type RoomHistoryRow,
  type RoomSessionView,
  type RoomTagAlert,
  type RoomStartMode,
  type RoomStatus,
} from '@shared/room-center';
import { dutyOfStatus, type RoomCreditView } from '@shared/room-center-1211';
import type { RoomBoardStatus } from '@shared/rooms';
import { MAX_BUSINESS_TYPE, ROOM_BUSINESS_TYPE, SPACE_BATCH_PREFIX_RE, SPACE_BUSINESS_TYPES } from '@shared/spaces';
import { durationText } from '@shared/usages';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { monthDayTime, readBookings } from './bookings';
import { openCleanTasks, registerCleanRoutes } from './room-clean';
import { findGuestPendingBookings } from './room-center-bookings';
import { itemCategoryOptions } from './item-room-groups';
import { loadCredits, registerCreditRoutes } from './room-credits';
import { loadOpenReminders, registerReminderRoutes } from './room-reminders';
import { businessDate, FRONTDESK_OP_PERMISSIONS, setTxTimeouts } from './frontdesk/common';
import { memberGradeBadges } from './membership';
import { queuedClocksOf, queueEventText, registerQueueRoutes } from './room-center-queue';
import { registerRoomSessionRoutes, roomSessionGuard, roomSessionCard } from './room-session-actions';
import { itemSlotsOf, loadWaitViews, registerRoomWaitRoutes, settleQuietly } from './room-waits';
import { registerAmendRoutes } from './room-center-amend';
import { blockEventText, blockOf, registerBlockRoutes } from './room-block';
import { autoDirtyLastEnd, guestName, loadRoomFacts, maintenanceView, roomLabel, statusOfFacts, type GuestFact, type SessionFact } from './room-center-core';
import {
  assignTechnician,
  checkoutRoom,
  extendRoom,
  setRoomOvernight,
  findSeller,
  finishedLobbyRegSql,
  markCleaned,
  markDirty,
  markInspected,
  mergeRooms,
  moveRoom,
  openRoomUsage,
  registerRoom,
  restoreRoom,
  roomCheckoutPreview,
  setMaintenance,
  unmergeRoom,
} from './room-center-ops';
import { moveGuest } from './room-center-guest-move';
import { loadRoomRules, roomsBoard } from './rooms';
import { loadUsageRules, usageBoard } from './usages';
import { lockCategories } from './table-types';
import { loadFeePlans, saveFeePlan, saveFeePlans } from './room-fee-plans';
import { feeEventText, registerRoomFeeRoutes, roomFeeCards } from './room-fee-board';
import { arrangeOnlyGuest, orderOnlyCard, statusOnlyCard, statusOnlyCheckoutPreview } from './room-center-cards';
import { hotelRoomHomes, loadHotelLink } from './room-hotel-link';
import { hotelCategoryOf } from '@shared/room-hotel-link';
import { feeConvertPreview } from './room-fee-convert';
import { effectiveOrderSwitches, ORDER_SWITCHES, type OrderSwitch, type RoomOrderSummary } from '@shared/room-orders';
import { roomOrderSums } from './room-orders';
import { addRoomItem, leaveWormhole, openWormhole, openWormholeStays, postRoomGoods, registerHallZoneRoutes, wormholeStatus } from './room-center-hall';
import { attachOvernightPhoto, backfillRoom, overnightPhotos, registerRoomCenterRulesRoutes, revokeRoom, swapTechnician } from './room-center-futian';
import { restOnBed } from './room-center-rest';
import { registerBatch } from './room-center-batch';
import { loadRoomCenterRules, loadStoredRoomCenterRules } from './room-center-fees';
import {
  autoDirtyDue,
  categoryDepartmentOf,
  DEPARTMENT_NAMES,
  departmentOfModule,
  isWormholeType,
  MAX_ITEM_CATEGORY_LENGTH,
  MAX_ROOM_ITEM_CATEGORIES,
  MAX_ROOM_ITEM_CATEGORY_ROOMS,
  normalizeRoomCenterRules,
  ROOM_CENTER_RULES_KEY,
  ROOM_DEPARTMENTS,
  roomDepartmentOf,
  type RoomDepartment,
} from '@shared/room-center-rules';
import { saveRuleSetting } from '../lib/rule-settings';
import { EXTEND_MODE_LABELS, plannedEndIso, type ExtendMode } from '@shared/clockroom';

// ───────────────────────── 房型（后台） ─────────────────────────

async function loadCategories(db: Db): Promise<RoomCategory[]> {
  const rows = await db<(Omit<RoomCategory, 'department'> & { crmModule: string })[]>`
    SELECT id, name, source, business_types, sort_order, active, version, order_outlets, code_prefix, group_name, crm_module, hotel_room_type_id FROM room_categories
    WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL ORDER BY sort_order, id`;
  return rows.map(({ crmModule, ...c }) => ({
    ...c,
    hotelRoomTypeId: c.hotelRoomTypeId === null ? null : Number(c.hotelRoomTypeId),
    department: departmentOfModule(crmModule),
  }));
}

/** 房间归哪个房型：房型台账按房号直接指定的（那个房型在用）在先，没指定的照旧按业态归第一个管它的在用房型（迁移 910，docs/SPACES.md 第 13 节） */
function categoryOfRoom<C extends Pick<RoomCategory, 'id' | 'businessTypes'>>(active: readonly C[], businessType: string, roomCategoryId: number | null): C | undefined {
  return (roomCategoryId === null ? undefined : active.find((x) => x.id === Number(roomCategoryId))) ?? active.find((x) => x.businessTypes.includes(businessType));
}

export async function roomCategoriesAdmin(db: Db): Promise<RoomCategoriesAdmin> {
  const categories = await loadCategories(db);
  const used = await db<{ type: string; spaces: number }[]>`
    SELECT business_type AS type, count(*)::int AS spaces FROM spaces WHERE active AND store_id = ${currentStoreId()} GROUP BY 1 ORDER BY 1`;
  const counts = new Map(used.map((u) => [u.type, u.spaces]));
  // 台账里用到的业态在前（按间数），常用业态、房型里已经写了的跟在后面——没有空间的也能先配好
  const all = [...new Set([...used.map((u) => u.type), ...SPACE_BUSINESS_TYPES, ...categories.flatMap((c) => c.businessTypes)])];
  const mapped = new Set(categories.filter((c) => c.active).flatMap((c) => c.businessTypes));
  const spaces = await db<
    { id: number; code: string; spaceCode: string; bedNo: string | null; displayName: string; businessType: string; roomCategoryId: number | null; orderOutlets: OrderSwitch[] | null }[]
  >`
    SELECT id, coalesce(bed_no, code) AS code, code AS space_code, bed_no, display_name, business_type, room_category_id, order_outlets FROM spaces
    WHERE active AND store_id = ${currentStoreId()} AND business_type <> ${ROOM_BUSINESS_TYPE} ORDER BY business_type, coalesce(bed_no, code)`;
  // 每个房型有几间、在哪个板块（店主 2026-12-10：后台按板块、大类列房型；按房号直接指定的房间也算上）
  const rules = await loadRoomCenterRules(db);
  const usageRules = await loadUsageRules(db);
  const tableTypes = usageRules.leisureTypes ?? [];
  // 台位（PS5、台球……）不是房间：与房态看板一样不算进任何房型的间数，后台树上列在「休闲娱乐 → 台位」下（店主 2026-12-10 第二次）
  const isTable = (businessType: string) => tableTypes.includes(businessType);
  const active = categories.filter((c) => c.active);
  const homes = await db<{ businessType: string; roomCategoryId: number | null }[]>`
    SELECT business_type, room_category_id FROM spaces WHERE active AND store_id = ${currentStoreId()}`;
  const placed = new Map<number, Set<'kangmei' | 'leisure'>>();
  const roomsOf = new Map<number, number>();
  const unplaced = new Set<string>();
  // 客房（第 2 批 2e）：按客房房间挂的客房房型归房型（hotelCategoryOf），还没建房间的「客房」空间按房号或业态归
  const hotel = await loadHotelLink(db, categories);
  for (const h of [...hotel.rooms, ...hotel.bare]) {
    if (h.categoryId === null) unplaced.add(ROOM_BUSINESS_TYPE);
    else {
      roomsOf.set(h.categoryId, (roomsOf.get(h.categoryId) ?? 0) + 1);
      placed.set(h.categoryId, (placed.get(h.categoryId) ?? new Set()).add('kangmei'));
    }
  }
  for (const h of homes) {
    if (isTable(h.businessType) || h.businessType === ROOM_BUSINESS_TYPE) continue;
    const c = categoryOfRoom(active, h.businessType, h.roomCategoryId);
    if (!c) {
      unplaced.add(h.businessType);
      continue;
    }
    roomsOf.set(c.id, (roomsOf.get(c.id) ?? 0) + 1);
    const dept = roomDepartmentOf(rules, { businessType: h.businessType, categoryId: c.id, categoryDepartment: c.department });
    placed.set(c.id, (placed.get(c.id) ?? new Set()).add(dept));
  }
  return {
    categories,
    spaces: spaces.map((s) => ({
      spaceId: Number(s.id),
      code: s.code,
      spaceCode: s.spaceCode,
      bedNo: s.bedNo,
      name: s.displayName,
      businessType: s.businessType,
      categoryId: isTable(s.businessType) ? null : (categoryOfRoom(active, s.businessType, s.roomCategoryId)?.id ?? null),
      roomCategoryId: s.roomCategoryId === null ? null : Number(s.roomCategoryId),
      table: isTable(s.businessType),
      orderOutlets: s.orderOutlets,
    })),
    businessTypes: all.map((type) => ({ type, spaces: counts.get(type) ?? 0 })),
    usageTypes: usageRules.businessTypes,
    // 台位不是房间（店主 2026-12-10），不提醒「还没归到房型」
    unmapped: used.filter((u) => !mapped.has(u.type) && unplaced.has(u.type)).map((u) => u.type),
    placement: categories.map((c) => {
      const depts = placed.get(c.id);
      const home: RoomDepartment = c.source === 'hotel' ? 'kangmei' : categoryDepartmentOf(rules, c);
      const department = c.source === 'hotel' ? 'kangmei' : depts && depts.size > 1 ? 'split' : depts ? [...depts][0]! : home;
      return { id: c.id, rooms: roomsOf.get(c.id) ?? 0, department, home };
    }),
    leisureTypes: rules.leisure.businessTypes,
    tableTypes,
    itemCategories: rules.itemCategories,
    itemPreferred: rules.itemPreferred,
    itemCategoryOptions: await itemCategoryOptions(db),
    feePlans: await loadFeePlans(db),
    hotel,
  };
}

const categoryList = () =>
  z
    .array(z.string().trim().min(1, '分类不能为空').max(MAX_ITEM_CATEGORY_LENGTH, `分类最长 ${MAX_ITEM_CATEGORY_LENGTH} 个字`))
    .max(MAX_ROOM_ITEM_CATEGORIES, `一个房型最多勾 ${MAX_ROOM_ITEM_CATEGORIES} 类`)
    .transform((list) => [...new Set(list)]);

const ItemCategoriesInput = z.object({
  /** 这个房型能做的项目分类；null = 不限（恢复升级前的样子），空 = 一样都不做 */
  categories: categoryList().nullable(),
});

/**
 * 「房间 → 项目与房间」那张表（店主 2026-12-15 FJ24、FJ35）：一次存几个房型（一列一个）——能做的分类（null = 不限）与首选的分类。
 * 只改送来的房型，别的房型照旧；首选的一定要能做
 */
const ItemMatrixInput = z.object({
  types: z
    .array(z.object({ categoryId: z.number().int().positive(), categories: categoryList().nullable(), preferred: categoryList() }))
    .min(1, '没有要保存的房型')
    .max(MAX_ROOM_ITEM_CATEGORY_ROOMS, `一次最多存 ${MAX_ROOM_ITEM_CATEGORY_ROOMS} 个房型`)
    .refine((list) => new Set(list.map((t) => t.categoryId)).size === list.length, '同一个房型只能写一次'),
});

async function saveRoomItemMatrix(deps: Deps, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const { types } = parse(ItemMatrixInput, raw);
  await saveRuleSetting(
    deps.sql,
    ROOM_CENTER_RULES_KEY,
    loadStoredRoomCenterRules,
    async (before, tx) => {
      const ids = types.map((t) => t.categoryId);
      const found = await tx<{ id: number; name: string; source: RoomSource }[]>`
        SELECT id, name, source FROM room_categories WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
      const byId = new Map(found.map((c) => [Number(c.id), c]));
      const allowed = { ...before.itemCategories };
      const preferred = { ...before.itemPreferred };
      for (const t of types) {
        const c = byId.get(t.categoryId);
        if (!c) throw notFound('有房型已经删了，请刷新');
        const key = String(t.categoryId);
        if ((t.categories !== null || t.preferred.length > 0) && c.source !== 'service' && c.source !== 'hall') {
          throw unprocessable('ROOM_CATEGORY_NO_ITEMS', `「${c.name}」不是技师服务的房间、休息大厅，不设能做的项目`);
        }
        const off = t.categories === null ? [] : t.preferred.filter((p) => !t.categories!.includes(p));
        if (off.length) throw unprocessable('PREFERRED_NOT_ALLOWED', `「${c.name}」首选的「${off.join('、')}」要先能做`);
        if (t.categories === null) delete allowed[key];
        else allowed[key] = t.categories;
        if (t.preferred.length === 0) delete preferred[key];
        else preferred[key] = t.preferred;
      }
      return normalizeRoomCenterRules({ ...before, itemCategories: allowed, itemPreferred: preferred });
    },
    ctx,
  );
  return roomCategoriesAdmin(deps.sql);
}

/**
 * 店主 2026-12-15 需求 4：房型能做哪几类康美项目（存在房态中心规则里，按房型编号）。只管以后新登记、加的项目，已经在做的不动；
 * 项目自己配了可用房型、房间的照项目的
 */
async function saveRoomItemCategories(deps: Deps, categoryId: number, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const { categories } = parse(ItemCategoriesInput, raw);
  await saveRuleSetting(
    deps.sql,
    ROOM_CENTER_RULES_KEY,
    loadStoredRoomCenterRules,
    async (before, tx) => {
      const [c] = await tx<{ source: RoomSource }[]>`SELECT source FROM room_categories WHERE id = ${categoryId} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
      if (!c) throw notFound('房型不存在，请刷新');
      if (categories !== null && c.source !== 'service' && c.source !== 'hall') throw unprocessable('ROOM_CATEGORY_NO_ITEMS', '只有技师服务的房间、休息大厅能设能做的项目');
      const next = { ...before.itemCategories };
      if (categories === null) delete next[String(categoryId)];
      else next[String(categoryId)] = categories;
      return normalizeRoomCenterRules({ ...before, itemCategories: next });
    },
    ctx,
  );
  return roomCategoriesAdmin(deps.sql);
}

const OrderSwitchInput = z.object({
  /** 开放的几样；null 为恢复默认（房型）/ 跟房型（单间） */
  outlets: z
    .array(z.enum(ORDER_SWITCHES, '点单开关不正确'))
    .max(ORDER_SWITCHES.length)
    .transform((list) => ORDER_SWITCHES.filter((o) => list.includes(o)))
    .nullable(),
});

/** 改房型或单间的点单开关：只管以后新下的单，已挂未结的照常结账 */
async function saveOrderSwitches(deps: Deps, target: { categoryId: number } | { spaceId: number }, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const { outlets } = parse(OrderSwitchInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    if ('categoryId' in target) {
      await lockCategories(tx);
      const [c] = await tx<{ name: string }[]>`
        UPDATE room_categories SET order_outlets = ${outlets}, updated_at = now() WHERE id = ${target.categoryId} AND store_id = ${currentStoreId()} RETURNING name`;
      if (!c) throw notFound('房型不存在，请刷新');
      await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_category', targetType: 'room_category', targetId: target.categoryId, detail: { name: c.name, orderOutlets: outlets }, ip: ctx.ip });
    } else {
      const [sp] = await tx<{ code: string; businessType: string }[]>`
        UPDATE spaces SET order_outlets = ${outlets} WHERE id = ${target.spaceId} AND store_id = ${currentStoreId()} AND business_type <> ${ROOM_BUSINESS_TYPE}
        RETURNING coalesce(bed_no, code) AS code, business_type`;
      if (!sp) throw notFound('房间不存在，请刷新');
      await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_category', targetType: 'space', targetId: target.spaceId, detail: { room: sp.code, orderOutlets: outlets }, ip: ctx.ip });
    }
  });
  return roomCategoriesAdmin(deps.sql);
}

const CategoryInput = z.object({
  name: z.string('请填写房型名称').trim().min(1, '请填写房型名称').max(MAX_CATEGORY_NAME, `房型名称最多 ${MAX_CATEGORY_NAME} 字`),
  source: z.enum(ROOM_SOURCES, '请选择房型的种类'),
  businessTypes: z
    .array(z.string('业态不正确').trim().min(1, '业态不能为空').max(MAX_BUSINESS_TYPE, `业态最多 ${MAX_BUSINESS_TYPE} 字`), '请选择业态')
    .max(MAX_CATEGORY_TYPES, `一个房型最多管 ${MAX_CATEGORY_TYPES} 种业态`)
    .transform((list) => [...new Set(list)]),
  sortOrder: z.number('排序不正确').int('排序要是整数').min(0, '排序不能是负数').max(9999, '排序最大 9999').default(0),
  active: z.boolean().default(true),
  /** 大类（店主 2026-12-10）：空字符串 = 自己就是一个大类；不带这个字段时修改保留原来的 */
  groupName: z.string('大类不正确').trim().max(MAX_CATEGORY_GROUP, `大类最多 ${MAX_CATEGORY_GROUP} 字`).optional(),
  /** 板块：康美养生 / 休闲娱乐；null = 不单独设（按业态分）；不带这个字段时修改保留原来的 */
  department: z.enum(ROOM_DEPARTMENTS, '板块不正确').nullable().optional(),
  /** 房间编号开头字母（8.3.11）：1–4 个字母，空字符串 = 不设；不带这个字段时修改保留原来的 */
  codePrefix: z
    .string('开头字母不正确')
    .trim()
    .toUpperCase()
    .refine((v) => v === '' || SPACE_BATCH_PREFIX_RE.test(v), '开头字母是 1–4 个英文字母，例如 U')
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional(),
  /** 修改时带上看到的版本号 */
  version: z.number().int().min(1).optional(),
});

/**
 * 改房型时「CRM模块」（板块）写什么：不带 = 不动；选了板块写板块的名字；null（不单独设）把单独设的两个名字清掉，
 * 房型台账导入写的别的字（旧默认「房态中心」）照留——它们本来就按业态分
 */
function moduleSql(tx: Tx, department: RoomDepartment | null | undefined) {
  if (department === undefined) return tx`crm_module`;
  if (department) return tx`${DEPARTMENT_NAMES[department]}`;
  return tx`CASE WHEN btrim(crm_module) IN (${DEPARTMENT_NAMES.kangmei}, ${DEPARTMENT_NAMES.leisure}) THEN '' ELSE crm_module END`;
}

/** 新建（id 为 null）或修改一个房型：名称不重复；来源与业态对得上；同一种业态同时只在一个在用的房型里 */
async function saveCategory(deps: Deps, id: number | null, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const input = parse(CategoryInput, raw);
  // 停用的（多半是一间房都没有的房型）不要求选业态（店主 2026-12-14）
  const problem = categoryProblem(input.source, input.businessTypes, false, !input.active);
  // 房型台账导入建的房型按房号直接管房间（迁移 910），可以一种业态都不管：有直接指定的房间时不要求选业态
  const direct = async () =>
    id !== null && input.businessTypes.length === 0 && (await deps.sql`SELECT 1 FROM spaces WHERE room_category_id = ${id} AND store_id = ${currentStoreId()} LIMIT 1`).length > 0;
  if (problem && !(await direct())) throw unprocessable('CATEGORY_TYPES', problem);
  try {
    await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockCategories(tx);
      const all = await loadCategories(tx);
      const others = all.filter((c) => c.id !== id);
      // 台位的业态（PS5、台球……）不归房型（店主 2026-12-10）：新加进来的拒绝；以前就在这个房型里的不拦，免得改别的几样也存不了
      const had = all.find((c) => c.id === id)?.businessTypes ?? [];
      const usageRules = await loadUsageRules(tx);
      const tables = usageRules.leisureTypes ?? [];
      const asTable = input.active ? input.businessTypes.filter((t) => tables.includes(t) && !had.includes(t)) : [];
      if (asTable.length) {
        throw conflict('CATEGORY_TYPE_IS_TABLE', `「${asTable.join('」「')}」是台位，不归房型；要当房间用，先在「休闲娱乐 → 台位」里去掉它`);
      }
      // 虫洞（2d）：开单即占用的业态在门店里按开房计时开，不能当虫洞位
      const timed = input.active && input.source === 'wormhole' ? input.businessTypes.filter((t) => usageRules.businessTypes.includes(t)) : [];
      if (timed.length) {
        throw conflict('CATEGORY_TYPE_IS_USAGE', `「${timed.join('」「')}」在「开单即占用」的业态里，门店里按开房计时开；要当虫洞位，先在「房间 → 规则」的「派对房等」里把它去掉`);
      }
      if (input.active) {
        for (const c of others.filter((o) => o.active)) {
          const both = c.businessTypes.filter((t) => input.businessTypes.includes(t));
          if (both.length) throw conflict('CATEGORY_TYPE_TAKEN', `业态「${both.join('」「')}」已经在房型「${c.name}」里：一种业态只归一个房型，先从那边去掉`);
        }
      }
      const at = ctx.at ?? new Date();
      let targetId = id;
      if (id === null) {
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO room_categories (name, source, business_types, sort_order, active, code_prefix, group_name, crm_module, created_by, created_at, updated_by, updated_at)
          VALUES (${input.name}, ${input.source}, ${input.businessTypes}, ${input.sortOrder}, ${input.active}, ${input.codePrefix ?? null}, ${input.groupName ?? ''},
                  ${input.department ? DEPARTMENT_NAMES[input.department] : ''}, ${ctx.actor.id}, ${at}, ${ctx.actor.id}, ${at})
          RETURNING id`;
        targetId = Number(row!.id);
      } else {
        // 删掉的房型（迁移 987）不再改，也不能改回在用
        const [cur] = await tx<{ version: number; hotelRoomTypeId: number | null }[]>`
          SELECT version, hotel_room_type_id FROM room_categories WHERE id = ${id} AND store_id = ${currentStoreId()} AND deleted_at IS NULL FOR UPDATE`;
        if (!cur) throw notFound('房型不存在或已删除，请刷新后重试');
        if (input.version !== cur.version) throw conflict('CATEGORY_STALE', '这个房型刚被别人改过，请刷新后再改');
        // 客房房型（2e）：一个只给一个在用的房型——停用时被别的房型选了的，再启用要先换掉
        const linked = input.source === 'hotel' ? cur.hotelRoomTypeId : null;
        const twin = input.active && linked !== null ? others.find((o) => o.active && o.hotelRoomTypeId === Number(linked)) : undefined;
        if (twin) throw conflict('HOTEL_TYPE_TAKEN', `这个房型选的客房房型已经给了房型「${twin.name}」：先在那边换掉，或在这个房型详情里换一个`);
        await tx`
          UPDATE room_categories SET name = ${input.name}, source = ${input.source}, business_types = ${input.businessTypes}, sort_order = ${input.sortOrder},
                 hotel_room_type_id = ${linked},
                 active = ${input.active}, code_prefix = ${input.codePrefix === undefined ? tx`code_prefix` : input.codePrefix},
                 group_name = ${input.groupName === undefined ? tx`group_name` : input.groupName},
                 crm_module = ${moduleSql(tx, input.department)},
                 version = version + 1, updated_by = ${ctx.actor.id}, updated_at = ${at}
          WHERE id = ${id}`;
      }
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'room_category',
        targetType: 'room_category',
        targetId: targetId!,
        detail: {
          change: id === null ? 'create' : 'update',
          name: input.name,
          source: input.source,
          businessTypes: input.businessTypes,
          sortOrder: input.sortOrder,
          active: input.active,
          codePrefix: input.codePrefix,
          groupName: input.groupName,
          department: input.department,
        },
        ip: ctx.ip,
      });
    });
  } catch (e) {
    if (isUniqueViolation(e, 'room_categories_name_uq')) throw conflict('CATEGORY_NAME_TAKEN', `已经有叫「${input.name}」的房型了，换一个名称`);
    throw e;
  }
  return roomCategoriesAdmin(deps.sql);
}

/** 这家店一个房型都没有时按默认的建一份（迁移 190 给当时已有的门店建过；之后新开的门店在后台点一下） */
async function createDefaultCategories(deps: Deps, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockCategories(tx);
    if ((await loadCategories(tx)).length > 0) throw conflict('CATEGORY_EXISTS', '已经有房型了，不用再按默认的建；要改直接改现有的');
    const at = ctx.at ?? new Date();
    // 一种业态只能是房间或台位（店主 2026-12-10）：已经设成台位的业态不进默认房型
    const defaults = defaultCategoriesWithout((await loadUsageRules(tx)).leisureTypes ?? []);
    for (const d of defaults) {
      await tx`
        INSERT INTO room_categories (name, source, business_types, sort_order, created_by, created_at, updated_by, updated_at)
        VALUES (${d.name}, ${d.source}, ${d.businessTypes}, ${d.sortOrder}, ${ctx.actor.id}, ${at}, ${ctx.actor.id}, ${at})`;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_category',
      targetType: 'room_category',
      detail: { change: 'defaults', names: defaults.map((d) => d.name) },
      ip: ctx.ip,
    });
  });
  return roomCategoriesAdmin(deps.sql);
}

// ───────────────────────── 看板 ─────────────────────────

const HOTEL_STATUS: Record<RoomBoardStatus, RoomStatus> = { vacant: 'free', occupied: 'in_use', dirty: 'dirty', maintenance: 'maintenance' };

const sessionView = (s: SessionFact): RoomSessionView => ({
  id: Number(s.id),
  sessionNo: s.sessionNo,
  visitId: Number(s.visitId),
  technicianId: Number(s.technicianId),
  techNo: s.techNo,
  techName: s.techName,
  itemId: Number(s.itemId),
  itemName: s.itemName,
  callType: s.callType,
  clocks: s.clocks,
  minutes: s.minutes,
  status: s.status,
  startedAt: s.startedAt,
  // 包房终端暂停计时（迁移 990）：计划下钟顺延暂停的时长（正在暂停的算到此刻）
  plannedEnd: s.status === 'serving' ? plannedEndIso(s, Date.now()) : null,
  endedAt: s.endedAt,
  amount: s.amount,
  unitPrice: s.unitPrice,
  tier: s.tier,
  needsTagCheck: s.needsTagCheck,
});

const earliest = (list: (string | null)[]) => list.filter((x): x is string => x !== null).sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0] ?? null;
const latest = (list: (string | null)[]) => list.filter((x): x is string => x !== null).sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] ?? null;

/** 能不能看客人是谁（姓名、档阶、备注）：前台、钟房、客房的操作岗位；只管打扫的只看得到手牌号 */
/** 看房态中心全部内容要其中一样（客房、打扫、钟房、收银）；只有水吧 / 果吧下单权限的只看精简的卡片 */
const ROOM_CENTER_READ = ['room.operate', 'room.housekeep', 'technician.dispatch', 'frontdesk.checkout'] as const;

const seesGuests = (actor: Actor) => can(actor, 'technician.dispatch') || can(actor, 'frontdesk.read') || can(actor, 'room.operate');

export async function roomCenterBoard(deps: Deps, actor: Actor): Promise<RoomCenterBoard> {
  const db = deps.sql;
  const [now] = await db<{ now: string }[]>`SELECT now() AS now`;
  const at = new Date(now!.now);
  const today = await businessDate(db, deps, at);
  const categories = (await loadCategories(db)).filter((c) => c.active);
  const usages = await usageBoard(db);
  const usageOf = new Map(usages.spaces.map((s) => [Number(s.id), s]));
  const facts = await loadRoomFacts(db, today);
  const rules = await loadRoomCenterRules(db);
  const itemSlot = await itemSlotsOf(db, rules);
  const hotelOn = (await loadRoomRules(db)).enabled;
  const hotel = hotelOn ? await roomsBoard(deps) : null;
  const roomActions = can(actor, 'room.session');
  const showGuests = seesGuests(actor) || roomActions;
  const memberIds = [...facts.values()].flatMap((f) => f.guests.flatMap((g) => (g.visit.memberId === null ? [] : [Number(g.visit.memberId)])));
  const grades = showGuests ? await memberGradeBadges(db, memberIds, today) : new Map();

  // 休息大厅分区（FT-15）：店主 2026-12-14 起按床位号的排（L1排、L2排……），不再用后台建的分区（hall_zones 照存、不再出在房态上）；虫洞（FT-18）
  const rowOf = (businessType: string, code: string) => (isLobbyBusinessType(businessType) ? lobbyRowOf(code) : null);
  const stays = await openWormholeStays(db);
  const [feeItem] = rules.wormhole.feeItemId
    ? await db<{ id: number; name: string; price: number }[]>`SELECT id, name, price FROM service_items WHERE id = ${rules.wormhole.feeItemId} AND active`
    : [];
  // 过夜的留夜确认单照片（FT-03）：挂在登记单上的附件
  const regIds = [...facts.values()].flatMap((f) => f.guests.flatMap((g) => (g.registration ? [Number(g.registration.id)] : [])));
  const photos = await overnightPhotos(db, regIds);
  // 房态功能优化（店主 2026-12-11）：提成人 / 扩钟人（需求 3）、待清房上谁在扫（需求 7）
  const credits = showGuests ? await loadCredits(db, regIds) : new Map<number, RoomCreditView[]>();
  const cleanTasks = await openCleanTasks(db);
  // 排队的钟（8.3.57 FL3，房2）
  const queuedOf = await queuedClocksOf(
    db,
    [...facts.values()].flatMap((f) => f.guests.map((g) => Number(g.visit.id))),
  );
  // 待清的房间上次的客人过没过夜（FT-04）：上次清洁完成以后结束的登记单里有过夜的（撤房、补单、撤销来访的不算）
  const dirtyOvernight = new Set(
    (
      await db<{ spaceId: number }[]>`
        SELECT DISTINCT r.space_id FROM room_registrations r JOIN space_room_states st ON st.space_id = r.space_id
        WHERE r.store_id = ${currentStoreId()} AND r.status = 'closed' AND r.overnight AND r.closed_at > st.cleaned_at
          AND r.close_kind NOT IN ('visit_cancel', 'revoked', 'backfill')`
    ).map((r) => Number(r.spaceId)),
  );

  const categoryOf = (businessType: string, roomCategoryId: number | null) => categoryOfRoom(categories, businessType, roomCategoryId);
  const categoryKeyOf = (businessType: string, roomCategoryId: number | null = null) => {
    const c = categoryOf(businessType, roomCategoryId);
    return c ? `c${c.id}` : OTHER_CATEGORY_KEY;
  };
  // 房间点单能力开关（8.2.37 第六项）：单间覆盖 → 房型 → 默认
  const spaceSwitches = new Map(
    (await db<{ id: number; orderOutlets: OrderSwitch[] }[]>`SELECT id, order_outlets FROM spaces WHERE store_id = ${currentStoreId()} AND order_outlets IS NOT NULL`).map((r) => [
      Number(r.id),
      r.orderOutlets,
    ]),
  );
  const switchesOf = (businessType: string, spaceId: number | null, roomCategoryId: number | null = null) =>
    effectiveOrderSwitches(categoryOf(businessType, roomCategoryId)?.orderOutlets ?? null, spaceId === null ? null : (spaceSwitches.get(spaceId) ?? null), businessType);
  const guestView = (g: GuestFact): RoomGuestView => {
    const badge = g.visit.memberId === null ? undefined : grades.get(Number(g.visit.memberId));
    const sessions = g.sessions.map(sessionView);
    return {
      registrationId: g.registration ? Number(g.registration.id) : null,
      visitId: Number(g.visit.id),
      tagCode: g.visit.tagCode,
      guest: showGuests ? guestName(g.visit) : `手牌 ${g.visit.tagCode}`,
      memberGradeLabel: badge && badge.grade > 0 ? badge.label : null,
      sellerNo: showGuests ? (g.registration?.sellerNo ?? '') : '',
      sellerName: showGuests ? (g.registration?.sellerName ?? '') : '',
      note: showGuests ? (g.registration?.note ?? '') : '',
      overnight: g.registration?.overnight ?? false,
      overnightPhotos: g.registration ? (photos.get(Number(g.registration.id)) ?? []) : [],
      kind: g.registration?.kind ?? 'normal',
      since: g.registration?.openedAt ?? g.sessions[0]?.createdAt ?? at.toISOString(),
      sessions,
      amount: sessions.reduce((n, s) => n + s.amount, 0),
      billAmount: g.visit.billAmount,
      // 候排（8.2.37）：还没排技师
      pending:
        g.registration && g.registration.sessionId === null && g.registration.pendingItemId !== null
          ? {
              itemId: Number(g.registration.pendingItemId),
              itemName: g.registration.pendingItemName ?? '',
              tier: g.registration.pendingTier,
              quantity: g.registration.pendingQuantity ?? 1,
            }
          : null,
      queued: queuedOf.get(Number(g.visit.id)) ?? [],
      vip: g.registration?.vip ?? false,
      vipLevel: g.registration?.vip ? Number(g.registration.vipLevel) : 0,
      credits: g.registration ? (credits.get(Number(g.registration.id)) ?? []) : [],
    };
  };

  // 并房：两头都在用的才算（一头已经空了的旧关系不显示）
  const inUse = (id: number) => (facts.has(id) ? statusOfFacts(facts.get(id)!).inUse : false);
  const groups = new Map<number, number[]>();
  for (const [id, f] of facts) {
    const main = f.state?.mergedInto ?? null;
    if (main !== null && inUse(id) && inUse(Number(main))) groups.set(Number(main), [...(groups.get(Number(main)) ?? [Number(main)]), id]);
  }
  const groupOf = new Map<number, number[]>();
  for (const members of groups.values()) for (const id of members) groupOf.set(id, members);

  // 房态点单（回测整改 P07）：在店客人从房态点的单数与金额，按房里现在的客人加起来
  const orderSums = await roomOrderSums(db, [
    ...[...facts.values()].flatMap((f) => f.guests.map((g) => Number(g.visit.id))),
    ...usages.spaces.flatMap((s) => (s.usage ? [s.usage.visitId] : [])),
    ...(hotel?.rooms ?? []).flatMap((r) => (r.stay ? [r.stay.visitId] : [])),
  ]);
  const sumOrders = (visitIds: number[]): RoomOrderSummary | null => {
    let count = 0;
    let amount = 0;
    for (const v of new Set(visitIds)) {
      const s = orderSums.get(v);
      if (s) {
        count += s.count;
        amount += s.amount;
      }
    }
    return count > 0 || amount > 0 ? { count, amount } : null;
  };

  // 能开始、撤销计费的（钟房派钟或房间调度）卡片上有房费：康美部的账户（FT-13）也给（店主 2026-12-16「计费也给康美部」，第 64 节）
  const billsRooms = can(actor, 'technician.dispatch') || can(actor, 'room.dispatch');
  const fees = await roomFeeCards(db, rules, facts, at, showGuests || billsRooms); // 第 3 批 3b：卡片上的房费、计费中不自动转待清

  const rooms: RoomCard[] = [];
  for (const [id, f] of facts) {
    const sp = f.space;
    // 「客房」业态的空间不在这里出卡片：客房按房间（rooms）出，见下
    if (sp.businessType === ROOM_BUSINESS_TYPE) continue;
    const st0 = statusOfFacts(f);
    // 虫洞位（FT-18）：有人在用 / 清洁时段或手动标的待清 / 空闲，用过不自动转待清
    const wormholeSpace = isWormholeType(rules, sp.businessType);
    const stay = wormholeSpace ? stays.get(id) : undefined;
    const manualDirty = !!f.state?.dirtyAt && new Date(f.state.dirtyAt).getTime() > new Date(f.state.cleanedAt).getTime();
    const st = wormholeSpace
      ? { ...st0, status: wormholeStatus(st0.status, stay, manualDirty, rules, at, deps.config.timezone), inUse: !!stay, dirtySince: manualDirty ? f.state!.dirtyAt : null }
      : st0;
    // 停用、不可售的空间不营业，不出卡片；还有人用着的照样显示到用完
    if (!(sp.active && sp.sellable) && !st.inUse) continue;
    const kind = roomKindOf(sp.businessType, usages.businessTypes);
    const guests = f.guests.map(guestView);
    const all = guests.flatMap((g) => g.sessions);
    const usage = usageOf.get(id)?.usage ?? null;
    const awaiting = guests.filter((g) => g.pending !== null);
    // 只登记休息的客人占着床位，还没有钟单，不能显示为已下钟。
    const phase = all.some((s) => s.status === 'serving') ? 'serving' : all.some((s) => s.status === 'waiting') ? 'waiting' : awaiting.length ? 'await' : all.length ? 'done' : null;
    const techs = [...new Set((all.some((s) => s.status !== 'done') ? all.filter((s) => s.status !== 'done') : all).map((s) => `${s.techNo} 号 ${s.techName}`))];
    const categoryKey = categoryKeyOf(sp.businessType, sp.roomCategoryId);
    // CRM 房态 P02 需求 2：钟都做完了的倒计时（还有排队的钟不算：到点要派进来）
    const lastEnd = st.status === 'in_use' && !guests.some((g) => g.queued.length > 0) ? autoDirtyLastEnd(f, kind === 'service') : null;
    rooms.push({
      key: `s${id}`,
      categoryKey,
      kind,
      spaceId: id,
      code: sp.code,
      name: sp.displayName,
      floor: sp.floorCode,
      businessType: sp.businessType,
      capacity: sp.capacity,
      status: st.status,
      version: f.state?.version ?? 0,
      guests,
      usage,
      usageOpen: f.usageOpen,
      usagePriced: usageOf.get(id)?.priced ?? false,
      partyTiers: usageOf.get(id)?.partyTiers ?? null,
      hotel: null,
      maintenance: maintenanceView(f, st),
      blocked: blockOf(f.state),
      dirtySince: st.dirtySince,
      dirtyNote: st.status === 'dirty' ? (f.state?.dirtyNote ?? '') : '',
      dirtyOvernight: st.status === 'dirty' && dirtyOvernight.has(id),
      // 待清的看打扫的指派（清房员），待查的看查房的指派（查房员，店主 2026-12-14）
      cleanTask: (() => {
        const duty = dutyOfStatus(st.status);
        const t = duty ? cleanTasks.get(id) : undefined;
        return t && t.kind === duty ? t : null;
      })(),
      inspectSince: st.inspectSince,
      booking: f.booking
        ? {
            id: Number(f.booking.id),
            bookingNo: f.booking.bookingNo,
            guest: showGuests ? (f.booking.memberName ?? (f.booking.guestName || '客人')) : '客人',
            guests: f.booking.guests,
            startsAt: f.booking.startsAt,
            endsAt: f.booking.endsAt,
          }
        : null,
      merged: (groupOf.get(id) ?? []).map((m) => ({ spaceId: m, code: facts.get(m)!.space.code })),
      // 轰趴房（店主 2026-12-16）开着使用单、里面又有客人在做康美项目的：客人、时长、金额照使用单写，技师照常写在下一行
      guestText: usage ? `手牌 ${usage.tagCode} · ${usage.guests} 人` : guests.length ? guests.map((g) => g.guest).join('、') : stay ? `手牌 ${stay.tagCode}` : null,
      hallZone: (() => {
        const row = kind === 'hall' ? rowOf(sp.businessType, sp.code) : null;
        return row ? { id: row, name: lobbyRowName(row) } : null;
      })(),
      wormhole: wormholeSpace
        ? { stay: stay ? { id: stay.id, tagCode: stay.tagCode, gender: stay.gender, fee: showGuests ? stay.feeCents : 0, openedAt: new Date(stay.openedAt).toISOString() } : null }
        : null,
      techText: techs.length ? techs.join('、') : awaiting.length ? '待排钟' : null,
      // 待排钟的从开房起算（候排等了多久）
      since: usage ? usage.openedAt : guests.length ? (earliest(all.map((s) => s.startedAt)) ?? (phase === 'await' ? earliest(awaiting.map((g) => g.since)) : null)) : null,
      amount: !usage && guests.length ? guests.reduce((n, g) => n + g.amount, 0) : null,
      phase,
      plannedEnd: latest(all.map((s) => s.plannedEnd)),
      autoDirtyAt: fees.billing(id) ? null : autoDirtyDue(lastEnd, rules.autoDirtyMinutes, { from: f.state?.autoDirtyFrom ?? null, at: f.state?.autoDirtyAt ?? null }),
      department: roomDepartmentOf(rules, {
        businessType: sp.businessType,
        categoryId: categoryKey === OTHER_CATEGORY_KEY ? null : Number(categoryKey.slice(1)),
        categoryDepartment: categoryOf(sp.businessType, sp.roomCategoryId)?.department ?? null,
      }),
      orders: sumOrders([...guests.map((g) => g.visitId), ...(usage ? [usage.visitId] : [])]),
      orderOutlets: switchesOf(sp.businessType, id, sp.roomCategoryId),
      ...itemSlot(categoryKey === OTHER_CATEGORY_KEY ? null : Number(categoryKey.slice(1))),
      fee: fees.cardOf(f, kind, categoryKey),
      corkage: kind === 'service' && fees.corkage(categoryKey),
      openOnly: kind === 'service' && fees.openOnly(categoryKey),
      moveKey: fees.moveKey(categoryKey),
    });
  }
  // 客房归哪个房型（第 2 批 2e）：按房号直接指定的、选了这间客房房型的、管「客房」业态的，依次找
  const hotelHomes = hotel ? await hotelRoomHomes(db) : new Map<number, { roomTypeId: number; roomCategoryId: number | null }>();
  const hotelKeyOf = (roomId: number) => {
    const home = hotelHomes.get(roomId);
    const c = hotelCategoryOf(categories, { roomTypeId: home?.roomTypeId ?? null, roomCategoryId: home?.roomCategoryId ?? null });
    return c ? `c${c.id}` : OTHER_CATEGORY_KEY;
  };
  for (const r of hotel?.rooms ?? []) {
    rooms.push({
      key: `r${r.id}`,
      categoryKey: hotelKeyOf(r.id),
      kind: 'hotel',
      spaceId: r.spaceId,
      code: r.roomNo,
      name: r.spaceName && r.spaceName !== r.roomNo ? r.spaceName : r.typeName,
      floor: r.floor,
      businessType: ROOM_BUSINESS_TYPE,
      capacity: null,
      status: HOTEL_STATUS[r.status],
      version: 0,
      guests: [],
      usage: null,
      usageOpen: false,
      usagePriced: false,
      hotel: showGuests ? r : r.stay ? { ...r, stay: { ...r.stay, memberName: null, guestLabel: '', memberId: null } } : r,
      maintenance: null,
      dirtySince: null,
      dirtyNote: '',
      dirtyOvernight: false,
      cleanTask: null,
      booking: null,
      merged: [],
      guestText: r.stay ? (showGuests ? (r.stay.memberName ?? (r.stay.guestLabel || `手牌 ${r.stay.tagCode}`)) : `手牌 ${r.stay.tagCode}`) : null,
      hallZone: null,
      wormhole: null,
      techText: null,
      since: r.stay?.checkedInAt ?? null,
      amount: r.stay ? r.stay.chargedAmount : null,
      phase: null,
      plannedEnd: null,
      autoDirtyAt: null,
      department: 'kangmei',
      orders: sumOrders(r.stay ? [r.stay.visitId] : []),
      orderOutlets: switchesOf(ROOM_BUSINESS_TYPE, null),
      itemCategories: null,
      preferredCategories: [],
    });
  }

  // 店主 2026-12-10：台位（PS5、台球、乒乓球……休闲娱乐页「台位」里开台的）不是房间——不进房型的页签与数量，
  // 康美养生、休闲娱乐房间、项目安排都不列；单独给台位页看维修、待清与预订
  const tableTypes = new Set(usages.leisureTypes);
  const tables = rooms.filter((r) => r.kind !== 'hotel' && tableTypes.has(r.businessType));
  const roomCards = rooms.filter((r) => !tables.includes(r));
  const count = (list: RoomCard[]): RoomCounts => {
    const c = { ...EMPTY_ROOM_COUNTS, total: list.length };
    for (const r of list) c[ROOM_COUNT_KEY[r.status]] += 1;
    return c;
  };
  const [pendingRooms] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM bookings WHERE kind = 'room' AND status IN ('pending', 'confirmed') AND business_date = ${today} AND store_id = ${currentStoreId()}`;
  const hotelHint = !hotelOn
    ? '客房功能没有开启：店主在「后台 → 客房」建好房型与房间并开启后，这里看客房的房态'
    : pendingRooms!.n > 0
      ? `今天有 ${pendingRooms!.n} 张客房预约还没到店（按房型订，不占具体哪一间）`
      : null;
  // 店主 2026-12-10：不再出「其他」页签——没归到房型的房间只在「全部」里（照样看得见、能操作），后台房型那里列出来、就地归类
  const views: RoomCategoryView[] = categories.map((c) => ({
    key: `c${c.id}`,
    id: c.id,
    name: c.name,
    source: c.source,
    group: c.groupName || c.name,
    department: c.source === 'hotel' ? 'kangmei' : categoryDepartmentOf(rules, c),
    counts: count(roomCards.filter((r) => r.categoryKey === `c${c.id}`)),
    hint: c.source === 'hotel' ? hotelHint : null,
  }));
  const fullRead = ROOM_CENTER_READ.some((p) => can(actor, p));
  const statusOnly = isRoomStatusOnly(actor);
  const shown = (list: RoomCard[]) =>
    list.map((r) => {
      if (roomActions && roomSessionCard(r)) return billsRooms || !statusOnly ? r : { ...r, fee: null };
      return statusOnly ? statusOnlyCard(r, billsRooms) : fullRead ? r : orderOnlyCard(r);
    });
  return {
    serverTime: at.toISOString(),
    businessDate: today,
    categories: views,
    total: count(roomCards),
    rooms: shown(roomCards),
    tables: shown(tables),
    todayBookings: fullRead && !statusOnly ? await todayBookings(db, today, showGuests) : [],
    limits: { swapTechMinutes: rules.swapTechMinutes, revokeMinutes: rules.revokeMinutes, freeAfterClockOffMinutes: rules.freeAfterClockOffMinutes },
    statusOnly,
    hallZones: [...new Set(roomCards.flatMap((r) => (r.hallZone ? [r.hallZone.id] : [])))].sort(compareLobbyRows).map((id) => ({ id, name: lobbyRowName(id) })),
    wormholeFee: feeItem ? { itemId: Number(feeItem.id), name: feeItem.name, price: Number(feeItem.price) } : null,
    goodsCategories: rules.goodsCategories,
    tagCheck: rules.tagCheck,
    awaitTechAlertMinutes: rules.awaitTechAlertMinutes,
    capacityCheck: rules.capacityCheck,
    inspectStep: rules.inspectStep,
    autoDirtyMinutes: rules.autoDirtyMinutes,
    designatedIdleOnly: rules.designatedIdleOnly,
    tagAlerts: fullRead && !statusOnly ? await openTagAlerts(db) : [],
    // 1206-05 排队等房：只看房态的岗位看得到哪间留给了谁（手牌号），看不到客人称呼
    waits: fullRead ? await loadWaitViews(db, !statusOnly && showGuests) : [],
    // 房态功能优化（店主 2026-12-11）需求 2、6、10
    reminders: fullRead && !statusOnly ? await loadOpenReminders(db) : [],
    vipQueue: rules.vipQueue,
    autoExcluded: rules.autoExcluded,
  };
}

/** 到房核对的异常（8.2.37 5.2）：填错了手牌、还没处理的，最近的在前 */
async function openTagAlerts(db: Db): Promise<RoomTagAlert[]> {
  const rows = await db<(Omit<RoomTagAlert, 'room'> & { roomCode: string | null; roomName: string | null })[]>`
    SELECT c.id, c.space_id, coalesce(sp.bed_no, sp.code) AS room_code, sp.display_name AS room_name, s.session_no, t.tech_no, t.name AS tech_name,
           c.expected_tag, c.entered_tag, st.display_name AS staff_name, c.at
    FROM room_tag_checks c JOIN technician_sessions s ON s.id = c.session_id JOIN technicians t ON t.id = s.technician_id JOIN staff st ON st.id = c.staff_id
    LEFT JOIN spaces sp ON sp.id = c.space_id
    WHERE c.store_id = ${currentStoreId()} AND NOT c.ok AND c.handled_at IS NULL
    ORDER BY c.at DESC LIMIT 50`;
  return rows.map(({ roomCode, roomName, ...r }) => ({
    ...r,
    id: Number(r.id),
    spaceId: r.spaceId === null ? null : Number(r.spaceId),
    room: roomCode ? roomLabel({ code: roomCode, displayName: roomName ?? '' }) : '没选房间',
    at: new Date(r.at).toISOString(),
  }));
}

const HandleTagAlertInput = z.object({ note: z.string().trim().max(100, '说明最多 100 字').default('') });

/** 前台核实了一条到房核对的异常：标已处理（记谁、什么时候、说明） */
async function handleTagAlert(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<{ ok: true }> {
  const { note } = parse(HandleTagAlertInput, raw);
  await deps.sql.begin(async (tx) => {
    const [row] = await tx<{ id: number }[]>`
      UPDATE room_tag_checks SET handled_at = now(), handled_by = ${ctx.actor.id}, handled_note = ${note || null}
      WHERE id = ${id} AND store_id = ${currentStoreId()} AND NOT ok AND handled_at IS NULL RETURNING id`;
    if (!row) throw conflict('TAG_ALERT_HANDLED', '这条异常已经处理过了，请刷新');
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'clock_change', targetType: 'room_tag_check', targetId: id, detail: { tagCheck: 'handled', note }, ip: ctx.ip });
  });
  return { ok: true };
}

/** 当天的预约单（8.1.44）：与预约看板同一个读法，取消的不列；看不到客人信息的岗位不给名字 */
async function todayBookings(db: Db, date: string, showGuests: boolean): Promise<RoomCenterBooking[]> {
  return (await readBookings(db, { date }))
    .filter((b) => b.status !== 'cancelled')
    .map((b) => ({
      id: b.id,
      bookingNo: b.bookingNo,
      kind: b.kind,
      status: b.status,
      source: b.source,
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      holdUntil: b.holdUntil,
      guest: showGuests ? b.memberName || b.guestName || '客人' : '客人',
      guests: b.guests,
      target:
        b.kind === 'technician'
          ? [b.itemName, b.technicianText === '不指定' ? '不指定技师' : b.technicianText].filter(Boolean).join(' · ')
          : b.kind === 'space'
            ? `${b.spaceCode ?? ''} ${b.spaceName ?? ''}`.trim()
            : (b.roomTypeName ?? '客房'),
      arrivalTagCode: b.arrivalTagCode,
      serviceNo: b.service?.no ?? null,
    }));
}

// ───────────────────────── 房间历史 ─────────────────────────

const START_TEXT = (d: Record<string, unknown>, tz: string) =>
  d.start === 'at' && typeof d.startedAt === 'string'
    ? `补记 ${monthDayTime(new Date(d.startedAt), tz)} 开始`
    : typeof d.start === 'string' && d.start in ROOM_START_LABELS
      ? ROOM_START_LABELS[d.start as RoomStartMode]
      : '';

/** 房间事件说成一句话（房间历史、房态记录页共用） */
export function eventText(kind: RoomEventKind, d: Record<string, unknown>, tz: string): string {
  const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
  const n = (k: string) => (typeof d[k] === 'number' ? (d[k] as number) : 0);
  const list = (k: string) => (Array.isArray(d[k]) ? (d[k] as unknown[]).filter((x): x is string => typeof x === 'string') : []);
  const parts = (xs: string[]) => xs.filter(Boolean).join(' · ');
  switch (kind) {
    case 'register':
      // 8.3.57 FL5：休息大厅床位上休息（不挂账、不派钟）
      if (d.rest) return parts([`手牌 ${s('tag')} 在床位上休息`, `经办 ${s('seller') || '—'}`, s('note') ? `备注：${s('note')}` : '']);
      if (d.roomOnly) return parts([`手牌 ${s('tag')} 只开房（不做项目）`, `经办 ${s('seller') || '—'}`, s('note') ? `备注：${s('note')}` : '']);
      return parts([
        `手牌 ${s('tag')}${d.join ? '（同房加人）' : ''}`,
        `${s('item')}${s('tier') ? `（${s('tier')}）` : ''} × ${n('clocks') || 1}`,
        s('technician'),
        `开单员 ${s('seller')}`,
        d.awaitTech ? '先开房，补排技师时挂账' : formatYuan(n('amount')),
        // 房态功能优化（迁移 985）：VIP 队列、自动排的房间
        d.vip ? `VIP 队列${n('vipLevel') > 0 ? ` L${n('vipLevel')}` : ''}` : '',
        d.autoRoom ? '自动排房' : '',
        s('bookingNo') ? `按预约 ${s('bookingNo')}` : '',
        START_TEXT(d, tz),
        s('note') ? `备注：${s('note')}` : '',
      ]);
    case 'extend':
      // picked：2026-12-15 以前加钟另选的项目（PC27，留下的旧记录）；extendMode：单双钟加钟（加单钟 = 双钟项目的半个）
      return parts([
        `手牌 ${s('tag')}`,
        d.picked
          ? `加钟：${s('item')}`
          : d.extendMode === 'single' || d.extendMode === 'double'
            ? `${s('item')} ${EXTEND_MODE_LABELS[d.extendMode as ExtendMode]} ${n('minutes')} 分钟`
            : `${s('item')} 加 ${n('clocks') || 1} 钟`,
        s('technician'),
        formatYuan(n('amount')),
      ]);
    case 'move_out':
      return parts([`换到 ${s('to')}`, `手牌 ${list('tags').join('、')}`, '单与计时不变', s('note')]);
    case 'move_in':
      return parts([`从 ${s('from')} 换来`, `手牌 ${list('tags').join('、')}`, '单与计时不变', s('note')]);
    case 'checkout':
      if (d.auto === 'checkout') return `手牌 ${s('tag')} 结账离店，房间自动腾出`;
      if (d.auto === 'visit_cancel') return `手牌 ${s('tag')} 的来访被撤销，登记一起结束`;
      return parts([`手牌 ${s('tag')}`, `这间房 ${formatYuan(n('roomAmount'))}`, n('unpaid') > 0 ? `账单未结 ${formatYuan(n('unpaid'))}，客人带手牌继续在店` : '账单没有未结金额']);
    case 'merge':
      return `${s('room')} 并入 ${s('into')}（手牌 ${list('tags').join('、')}）；账各在各的手牌上`;
    case 'unmerge':
      return `解除并房：${list('rooms').filter(Boolean).join('、')}`;
    case 'dirty':
      return parts([d.fromInspect ? '查房没过，标回待清' : '', s('note') || (d.fromInspect ? '' : '手动标为待清')]);
    case 'cleaned':
      return `${typeof d.since === 'string' ? `${monthDayTime(new Date(d.since), tz)} 起待清，现在清洁完成` : '清洁完成'}${d.inspect ? '，转待查' : ''}`;
    case 'inspected':
      return typeof d.since === 'string' ? `${monthDayTime(new Date(d.since), tz)} 起待查，现在查房完成` : '查房完成';
    case 'maintenance':
      return parts([d.update ? '改维修信息' : '', s('reason'), typeof d.expectedAt === 'string' ? `预计 ${monthDayTime(new Date(d.expectedAt), tz)} 完成` : '']);
    case 'restore':
      return parts([`维修结束${s('reason') ? `（${s('reason')}）` : ''}`, s('note')]);
    case 'block':
    case 'unblock': // 店主 2026-12-18：占用、取消占用（room-block.ts）
      return blockEventText(kind, d, (iso) => monthDayTime(new Date(iso), tz));
    // 福田店整改（2026-11-26）
    case 'revoke':
      return parts([`手牌 ${s('tag')} 撤房，不收费`, n('voided') > 0 ? `作废 ${formatYuan(n('voided'))}` : '', `原因：${s('reason')}`]);
    case 'backfill':
      return parts([
        `补单 · 手牌 ${s('tag')}`,
        s('item'),
        typeof d.startedAt === 'string' ? `${monthDayTime(new Date(d.startedAt), tz)}–${typeof d.endedAt === 'string' ? monthDayTime(new Date(d.endedAt), tz) : ''}` : '',
        formatYuan(n('amount')),
        `出单员 ${s('seller')}`,
        // 没填手工单号的（8.3.43 起记 BD-月日-时分）写「单号」，不写「手工单」
        s('slipNo') ? (d.slipAuto === true ? `单号 ${s('slipNo')}（没填手工单号）` : `手工单 ${s('slipNo')}`) : '',
        s('commission') ? `提成人 ${s('commission')}` : '',
        s('extender') ? `扩钟人 ${s('extender')}` : '',
        s('note'),
      ]);
    case 'room_fee':
      return feeEventText(d) ?? parts([`手牌 ${s('tag')} 房费 ${formatYuan(n('amount'))}`, `下钟后 ${n('freeMinutes')} 分钟内不计，计 ${n('chargedMinutes')} 分钟${d.capped ? '（封顶）' : ''}`]);
    case 'add_item':
      return parts([`手牌 ${s('tag')} 加项目 ${s('item')}`, s('technician'), formatYuan(n('amount')), s('bookingNo') ? `按预约 ${s('bookingNo')}` : '']);
    case 'goods':
      return parts([`手牌 ${s('tag')} ${Array.isArray(d.items) ? (d.items as string[]).join('、') : ''}`, formatYuan(n('amount'))]);
    case 'wormhole_in':
      return parts([`手牌 ${s('tag')} 入住（${d.gender === 'female' ? '女' : '男'}）`, n('fee') ? `费用 ${formatYuan(n('fee'))}` : '不收费']);
    case 'wormhole_out':
      return parts([`手牌 ${s('tag')} 离开`]);
    case 'assign':
      return parts([`手牌 ${s('tag')}`, `补排技师 ${s('technician')}`, s('item'), formatYuan(n('amount')), n('waitedMinutes') ? `候排 ${n('waitedMinutes')} 分钟` : '']);
    case 'tag_check':
      return parts([`${s('technician')} 到房核对手牌 ${s('tag')}`, '开始计时']);
    case 'queue':
      return queueEventText(d, s, n('amount') ? formatYuan(n('amount')) : '');
    case 'amend':
      return parts([`手牌 ${s('tag')} 改安排：${s('summary')}`, s('reason') ? `原因：${s('reason')}` : '']);
    // 房态功能优化（店主 2026-12-11，迁移 985）
    case 'remind':
      return parts([`手牌 ${s('tag')}`, typeof d.remindAt === 'string' ? `${monthDayTime(new Date(d.remindAt), tz)} 提醒` : '', s('content')]);
    case 'remind_end':
      return parts([`手牌 ${s('tag')} 的提醒「${s('content')}」${d.status === 'done' ? '已完成' : '已取消'}`, s('note')]);
    case 'credit':
      return parts([
        `手牌 ${s('tag')} ${s('kindLabel')}${s('session') ? `（${s('session')}）` : ''}：${s('person') || '清掉'}`,
        s('from') ? `原来 ${s('from')}` : '',
        s('note') ? `原因：${s('note')}` : '',
      ]);
    case 'clean_assign':
      return parts([`${d.mode === 'auto' ? '一键分配' : '指派'}给 ${s('assignee')} 打扫`, s('from') ? `原来 ${s('from')}` : '']);
  }
}

/** 房间历史：房态中心的事件 + 这间房里的钟单（派钟、上钟、下钟）+ 使用单（开单、结束），按时间倒排，最近 200 条 */
export async function roomHistory(deps: Deps, spaceId: number): Promise<RoomHistory> {
  const db = deps.sql;
  const tz = deps.config.timezone;
  const [sp] = await db<{ code: string; displayName: string }[]>`SELECT code, display_name FROM spaces WHERE id = ${spaceId} AND store_id = ${currentStoreId()}`;
  if (!sp) throw notFound('房间不存在，请刷新后重试');
  const events = await db<{ id: number; kind: RoomEventKind; detail: Record<string, unknown>; createdAt: string; staffName: string }[]>`
    SELECT e.id, e.kind, e.detail, e.created_at, st.display_name AS staff_name
    FROM space_room_events e JOIN staff st ON st.id = e.staff_id WHERE e.space_id = ${spaceId} ORDER BY e.id DESC LIMIT 200`;
  const rows: RoomHistoryRow[] = events.map((e) => ({
    key: `e${e.id}`,
    at: e.createdAt,
    label: ROOM_EVENT_LABELS[e.kind],
    text: eventText(e.kind, e.detail ?? {}, tz),
    staffName: e.staffName,
    kind: e.kind,
  }));
  // 钟单：现在记着这间房的（换走的钟单跟着去了新房间，这间房留有「换房（换出）」一条）。登记时建的那张，派钟已经写在「登记」里，不重复
  const sessions = await db<
    {
      id: number;
      sessionNo: string;
      status: string;
      createdAt: string;
      startedAt: string | null;
      endedAt: string | null;
      voidReason: string | null;
      tagCode: string;
      techNo: string;
      techName: string;
      itemName: string;
      clocks: number;
      registered: boolean;
      createdBy: string;
      startedBy: string | null;
      endedBy: string | null;
    }[]
  >`
    SELECT s.id, s.session_no, s.status, s.created_at, s.started_at, s.ended_at, s.void_reason, h.code AS tag_code, t.tech_no, t.name AS tech_name, i.name AS item_name, s.clocks,
           EXISTS (SELECT 1 FROM room_registrations r WHERE r.session_id = s.id) AS registered,
           cb.display_name AS created_by, sb.display_name AS started_by, eb.display_name AS ended_by
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id JOIN hand_tags h ON h.id = v.tag_id JOIN technicians t ON t.id = s.technician_id
    JOIN service_items i ON i.id = s.item_id JOIN staff cb ON cb.id = s.created_by LEFT JOIN staff sb ON sb.id = s.started_by LEFT JOIN staff eb ON eb.id = s.ended_by
    WHERE s.space_id = ${spaceId} ORDER BY s.id DESC LIMIT 100`;
  for (const s of sessions) {
    const what = `${s.sessionNo} · 手牌 ${s.tagCode} · ${s.itemName} × ${s.clocks} · ${s.techNo} 号 ${s.techName}`;
    if (!s.registered) rows.push({ key: `sd${s.id}`, at: s.createdAt, label: '派钟', text: `${what}（钟房派进这间房）`, staffName: s.createdBy, kind: null });
    // 登记时就上钟的（开始时刻就是建钟单的时刻，补记的更早）不另列；「稍后上钟」的，之后点的上钟要列出来
    const startedLater = s.startedAt !== null && new Date(s.startedAt).getTime() > new Date(s.createdAt).getTime();
    if (s.startedAt && (!s.registered || startedLater)) rows.push({ key: `ss${s.id}`, at: s.startedAt, label: '上钟', text: what, staffName: s.startedBy ?? '', kind: null });
    if (s.endedAt) {
      const label = s.status === 'done' ? '下钟' : s.status === 'rejected' ? '退钟' : '取消派钟';
      const minutes = s.startedAt ? Math.max(0, Math.round((new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()) / 60_000)) : 0;
      const tail = s.status === 'done' ? `，实际 ${durationText(minutes)}` : s.voidReason ? `：${s.voidReason}` : '';
      rows.push({ key: `se${s.id}`, at: s.endedAt, label, text: `${what}${tail}`, staffName: s.endedBy ?? '', kind: null });
    }
  }
  const usages = await db<
    {
      id: number;
      usageNo: string;
      tagCode: string;
      guests: number;
      status: string;
      openedAt: string;
      closedAt: string | null;
      closeKind: string | null;
      closeReason: string | null;
      openedBy: string;
      closedBy: string | null;
    }[]
  >`
    SELECT u.id, u.usage_no, h.code AS tag_code, u.guests, u.status, u.opened_at, u.closed_at, u.close_kind, u.close_reason, so.display_name AS opened_by, sc.display_name AS closed_by
    FROM space_usages u JOIN visits v ON v.id = u.visit_id JOIN hand_tags h ON h.id = v.tag_id JOIN staff so ON so.id = u.opened_by LEFT JOIN staff sc ON sc.id = u.closed_by
    WHERE u.space_id = ${spaceId} AND u.store_id = ${currentStoreId()} ORDER BY u.id DESC LIMIT 100`;
  const CLOSE_LABEL: Record<string, string> = { end: '结束使用', checkout: '结账时结束', visit_cancel: '撤销来访时结束', cancel: '撤单' };
  for (const u of usages) {
    const what = `${u.usageNo} · 手牌 ${u.tagCode} · ${u.guests} 人`;
    rows.push({ key: `uo${u.id}`, at: u.openedAt, label: '开单', text: what, staffName: u.openedBy, kind: null });
    if (u.closedAt) {
      const minutes = Math.max(0, Math.floor((new Date(u.closedAt).getTime() - new Date(u.openedAt).getTime()) / 60_000));
      rows.push({
        key: `uc${u.id}`,
        at: u.closedAt,
        label: CLOSE_LABEL[u.closeKind ?? 'end'] ?? '结束使用',
        text: `${what}${u.status === 'cancelled' ? `：${u.closeReason ?? ''}` : `，用了 ${durationText(minutes)}`}`,
        staffName: u.closedBy ?? '',
        kind: null,
      });
    }
  }
  rows.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime() || (a.key < b.key ? 1 : -1));
  return { spaceId, code: sp.code, name: sp.displayName, rows: rows.slice(0, 200) };
}

// ───────────────────────── 登记表单要问的：手牌上的客人 ─────────────────────────

const TagQuery = z.object({
  tag: z
    .string('请填写手牌号')
    .transform((v) => normalizeTagCode(v))
    .pipe(z.string().regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）')),
});

/** 手牌上的在店客人：会员与档阶、账单此刻的合计、已经登记在哪间房（只读） */
export async function lookupGuest(deps: Deps, raw: unknown): Promise<RoomGuestLookup> {
  const { tag } = parse(TagQuery, raw);
  const db = deps.sql;
  const [v] = await db<
    {
      id: number;
      zone: RoomGuestLookup['zone'];
      memberId: number | null;
      memberName: string | null;
      memberPhone: string | null;
      guestLabel: string;
      billAmount: number;
      checkedInAt: string;
    }[]
  >`
    SELECT v.id, v.zone, v.member_id, m.name AS member_name, m.phone AS member_phone, v.guest_label, b.amount_cents AS bill_amount, v.checked_in_at
    FROM visits v JOIN hand_tags t ON t.id = v.tag_id JOIN bills b ON b.id = v.bill_id LEFT JOIN members m ON m.id = v.member_id
    WHERE t.code = ${tag} AND v.status = 'open' AND t.store_id = ${currentStoreId()}`;
  if (!v) throw conflict('TAG_NOT_IN_STORE', `手牌 ${tag} 没有在店客人，请核对牌号；客人要先在发卡台接待、领手牌`);
  const today = await businessDate(db, deps, new Date());
  const badge = v.memberId === null ? undefined : (await memberGradeBadges(db, [Number(v.memberId)], today)).get(Number(v.memberId));
  const [found] = await db<{ code: string; displayName: string; businessType: string; finished: boolean }[]>`
    SELECT sp.code, sp.display_name, sp.business_type, ${finishedLobbyRegSql(db)} AS finished
    FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id WHERE r.visit_id = ${v.id} AND r.status = 'open'`;
  // 休息大厅的床位、轰趴房（店主 2026-12-16）上钟都下了的（FT-12）不算还登记着：再登记时那张自动收尾
  const reg = found && !((isLobbyBusinessType(found.businessType) || isPartyHostType(found.businessType)) && found.finished) ? found : undefined;
  const memberId = v.memberId === null ? null : Number(v.memberId);
  const [profile, pendingBookings, itemNotes] = await Promise.all([
    guestProfile(db, Number(v.id), v.zone, memberId),
    findGuestPendingBookings(db, { visitId: Number(v.id), tagCode: tag, memberId, memberPhone: v.memberPhone, today }),
    guestItemNotes(db, Number(v.id)),
  ]);
  return {
    visitId: Number(v.id),
    tagCode: tag,
    zone: v.zone,
    guest: v.memberName ?? (v.guestLabel || `${ZONE_LABELS[v.zone].title}散客`),
    memberGradeLabel: badge && badge.grade > 0 ? badge.label : null,
    billAmount: v.billAmount,
    registeredIn: reg ? roomLabel(reg) : null,
    checkedInAt: v.checkedInAt,
    profile,
    ...(pendingBookings.length > 0 ? { pendingBookings } : {}),
    itemNotes,
  };
}

/**
 * 店主 2026-12-16「只要客人没离场，这个手牌的项目备注信息到另外房间二次安排项目也需要可以看到这个上次的备注信息」：
 * 这次来访派过技师的项目登记（房态登记、项目安排、补单；换过房的记在换去的那间）上写的备注，新的在前。
 * 撤房撤掉的不算（可能刷错了手牌）；安排休息、候排还没派上技师就退了的没做项目，不算。
 * 按这位客人的钟单找登记（钟单按来访、登记按钟单都有索引），不按来访扫整张登记表
 */
async function guestItemNotes(db: Db, visitId: number): Promise<RoomGuestItemNote[]> {
  const rows = await db<{ at: Date; code: string; displayName: string; item: string; note: string }[]>`
    SELECT r.opened_at AS at, sp.code, sp.display_name, i.name AS item, r.note
    FROM technician_sessions s
    JOIN room_registrations r ON r.session_id = s.id
    JOIN spaces sp ON sp.id = r.space_id
    JOIN service_items i ON i.id = s.item_id
    WHERE s.visit_id = ${visitId} AND r.visit_id = ${visitId} AND r.note <> '' AND r.close_kind IS DISTINCT FROM 'revoked'
    ORDER BY r.opened_at DESC, r.id DESC
    LIMIT ${ROOM_GUEST_NOTES_MAX}`;
  return rows.map((r) => ({ at: new Date(r.at).toISOString(), room: roomLabel(r), item: r.item, note: r.note }));
}

/**
 * CRM 房态 P03 需求 4（店主 2026-12-08）：刷手牌后的客人信息——只读，只看这次来访（手牌上这一张账单）的单。
 * 性别按入场的区（男宾、女宾、儿童）；联系方式是会员的手机号（打码，散客没有）；消费分两类：按摩项目（技师的项目）、餐饮娱乐（其余，门票不算），
 * 各写金额、件数、最近一笔的时刻；备注是前台写的备注（单人的与同组的，撤掉的不算）原样连起来
 */
async function guestProfile(db: Db, visitId: number, zone: RoomGuestLookup['zone'], memberId: number | null): Promise<RoomGuestProfile> {
  const [lines, remarks, member] = await Promise.all([
    db<{ massage: boolean; amount: number; count: number; lastAt: Date | null }[]>`
      SELECT (l.source = 'therapist' OR l.session_id IS NOT NULL) AS massage, coalesce(sum(l.amount), 0)::bigint AS amount,
             coalesce(sum(l.quantity), 0)::int AS count, max(l.posted_at) AS last_at
      FROM visits v JOIN bill_lines l ON l.bill_id = v.bill_id
      WHERE v.id = ${visitId} AND l.status = 'active' AND l.ticket_type_id IS NULL
      GROUP BY 1`,
    db<{ tag: string; note: string }[]>`
      SELECT r.tag, r.note FROM visit_remarks r JOIN visits v ON v.id = ${visitId}
      WHERE ((r.scope = 'single' AND r.visit_id = v.id) OR (r.scope = 'group' AND r.group_id = v.group_id))
        AND NOT EXISTS (SELECT 1 FROM visit_remark_removals x WHERE x.remark_id = r.id)
      ORDER BY r.id`,
    memberId === null ? Promise.resolve([]) : db<{ phone: string | null }[]>`SELECT phone FROM members WHERE id = ${memberId}`,
  ]);
  const spend = (massage: boolean) => {
    const r = lines.find((l) => l.massage === massage);
    return { amount: r ? Number(r.amount) : 0, count: r ? Number(r.count) : 0, lastAt: r?.lastAt ? new Date(r.lastAt).toISOString() : null };
  };
  return {
    gender: zone === 'child' ? '儿童' : ZONE_LABELS[zone].short,
    phone: member[0]?.phone ? maskPhone(member[0].phone) : null,
    dining: spend(false),
    massage: spend(true),
    remark: remarks.map((r) => (r.tag ? `【${r.tag}】${r.note}` : r.note)).join('；'),
  };
}

/** 房间里一个都不该看到别家店的：路由上的房间编号先核对是本店的空间 */
async function assertSpace(db: Db, spaceId: number) {
  const [sp] = await db<{ id: number }[]>`SELECT id FROM spaces WHERE id = ${spaceId} AND store_id = ${currentStoreId()}`;
  if (!sp) throw notFound('房间不存在，请刷新后重试');
}

// ───────────────────────── 路由 ─────────────────────────

export function registerRoomCenterRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 看：看得到客房、钟房、派对房其中一样的岗位
  const read = guardAny(...ROOM_CENTER_READ);
  // 看板（回测整改 P07）：能在水吧、果吧下单的（康美部）也能取，好在「在用」的房间上点单——但只给精简的卡片（orderOnlyCard），房间历史等照旧要上面那几样
  const boardRead = guardAny(...ROOM_CENTER_READ, 'room.session', 'dining.orderWater', 'dining.orderFruit');
  // 登记、续钟要挂账、派钟：与钟房派钟同一组权限；换房、退房、撤房、并房是调度；改房态（待清、清洁完成、维修、恢复）是打扫与维修；
  // 派对房开单沿用「客房入住、退房」（与平面图、派对房看板上的开单一样）
  const post = guard('technician.dispatch', 'frontdesk.operate');
  // 「项目安排」（店主 2026-12-15，docs/CRM_ROOM_FLOW.md 第 55 节）：有钟房派钟的照旧；没有的（康美部）靠「项目安排」（room.arrange）
  const arranger = guardAny('technician.dispatch', 'room.arrange');
  // 退房、换房（店主 2026-12-16，docs/CRM_ROOM_FLOW.md 第 60 节）、撤房、并房、拆并（同日「关于房间的行为都要拥有这些操作权限」，第 61 节）：
  // 有钟房派钟的照旧；没有的（康美部）靠「房间调度」（room.dispatch）
  const turnover = guardAny('technician.dispatch', 'room.dispatch');
  const roomAction = roomSessionGuard(deps);
  // 改房态（待清、清洁完成、查房完成、维修、恢复）：客房打扫、维修，或房间调度（康美部，第 61 节；客房不在这里改）
  const housekeep = guardAny('room.housekeep', 'room.dispatch');
  const board = (req: { actor: Actor }) => roomCenterBoard(deps, req.actor);
  const space = async (req: { params: unknown }) => {
    const { id } = parse(idParam, req.params);
    await assertSpace(sql, id);
    return id;
  };

  registerRoomSessionRoutes(app, deps, roomAction, board);
  app.get('/api/room-center', { preHandler: boardRead }, async (req) => board(req));
  // 康美部的账户（FT-13）只看房态与手牌号：房间历史、结账预览、手牌上的客人（都带项目、技师、金额）一律不给
  const notStatusOnly = async (req: { actor: Actor }) => {
    if (isRoomStatusOnly(req.actor)) throw forbidden('康美部的账户在房态中心只看房态与客人的手牌号');
  };
  app.get('/api/room-center/rooms/:id/history', { preHandler: [read, notStatusOnly] }, async (req) => roomHistory(deps, await space(req)));
  // 退房预览：康美部的账户（FT-13）只拿到房费与还有几个项目没做完（statusOnlyCheckoutPreview），客人的账、技师、按摩合计不给
  app.get('/api/room-center/rooms/:id/checkout-preview', { preHandler: turnover }, async (req) => {
    const p = await roomCheckoutPreview(deps, await space(req));
    return isRoomStatusOnly(req.actor) ? statusOnlyCheckoutPreview(p) : p;
  });
  // 按手牌查客人：钟房派钟的岗位照旧看全部；只靠「项目安排」来查的、与康美部的账户（FT-13，要有「项目安排」）只给出单要的（arrangeOnlyGuest）
  const guestRead = async (req: { actor: Actor }) => {
    if (isRoomStatusOnly(req.actor) && !can(req.actor, 'room.arrange')) throw forbidden('康美部的账户在房态中心只看房态与客人的手牌号');
  };
  app.get('/api/room-center/guest', { preHandler: [arranger, guestRead] }, async (req) => {
    const g = await lookupGuest(deps, req.query);
    return isRoomStatusOnly(req.actor) || !can(req.actor, 'technician.dispatch') ? arrangeOnlyGuest(g) : g;
  });
  // 福田店批次 4：同一工位加项目（FT-14）、零售与杂项（FT-17）、虫洞下单与离开（FT-18）
  app.post('/api/room-center/rooms/:id/add-item', { preHandler: roomAction }, async (req) => {
    await addRoomItem(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  // 8.3.57 FL3（房2）排队的钟：排进去、退掉、现在就派
  registerQueueRoutes(app, deps, { post, roomAction, board, space });
  registerRoomWaitRoutes(app, deps, { post, board });
  // 房态功能优化（店主 2026-12-11）：客人提醒（需求 2）、提成人 / 扩钟人（需求 3）、待清指排（需求 7）；记录查询（需求 9）在 app.ts 里挂（room-records.ts 引这个文件的 eventText）
  registerReminderRoutes(app, deps, { board, space });
  registerCreditRoutes(app, deps, { board, space });
  registerCleanRoutes(app, deps, { board, space });
  registerRoomFeeRoutes(app, deps, { board, space }); // 第 3 批 3b：开始计费、撤销计费
  registerBlockRoutes(app, deps, { housekeep, board, space }); // 店主 2026-12-18：占用、取消占用
  // 8.3.57 FL4（房4 / 房5）安排记录、改已做完的安排
  registerAmendRoutes(app, deps);
  app.post('/api/room-center/rooms/:id/goods', { preHandler: guard('frontdesk.operate') }, async (req) => {
    await postRoomGoods(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/wormhole', { preHandler: guard('frontdesk.operate') }, async (req) => {
    await openWormhole(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/wormhole-leave', { preHandler: guardAny('frontdesk.operate', 'technician.dispatch') }, async (req) => {
    await leaveWormhole(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  registerHallZoneRoutes(app, deps);
  // 过夜的留夜确认单照片（FT-03，店主 2026-12-11 开单时就能拍）：先传附件（/api/oa/attachments），再挂到这间房的登记单上；可以开房以后补传
  app.post('/api/room-center/rooms/:id/overnight-photo', { preHandler: [guardAny('technician.dispatch', 'frontdesk.operate', 'room.housekeep'), notStatusOnly] }, async (req) => {
    await attachOvernightPhoto(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  // 开单员按工号查名字：康美部在康美养生开单（店主 2026-12-16，第 58 节）也要查，与项目安排同一组岗位
  app.get('/api/room-center/seller', { preHandler: arranger }, async (req) =>
    findSeller(sql, parse(z.object({ no: z.string('请填写开单员的工号').trim().min(1, '请填写开单员的工号').max(32) }), req.query).no),
  );

  app.post('/api/room-center/rooms/:id/register', { preHandler: post }, async (req) => {
    await registerRoom(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  // CRM 房态 P04 需求 12「项目安排」：几位客人一次出单（每一行就是一次登记，同一组岗位；任何一行不过整批不出）
  // 店主 2026-12-15：没有钟房派钟的康美部有「项目安排」也能出单；挂账照旧要「前台操作」
  app.post('/api/room-center/arrange-batch', { preHandler: [guard('frontdesk.operate'), arranger] }, async (req) => {
    await registerBatch(deps, req.body, ctxOf(req));
    return board(req);
  });
  // 8.3.57 FL5（房11）：休息大厅的床位上安排客人休息（不挂账、不派钟：发卡台、钟房都能做）
  app.post('/api/room-center/rooms/:id/rest', { preHandler: guardAny('frontdesk.operate', 'technician.dispatch') }, async (req) => {
    await restOnBed(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  // 8.2.37 5.1：候排的客人补排技师（与登记同一组岗位）
  app.post('/api/room-center/rooms/:id/assign', { preHandler: post }, async (req) => {
    await assignTechnician(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  // 8.2.37 5.2：到房核对的异常标已处理（前台、钟房）
  app.post('/api/room-center/tag-alerts/:id/handle', { preHandler: guardAny('room.operate', 'frontdesk.operate', 'technician.dispatch') }, async (req) => {
    await handleTagAlert(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/extend', { preHandler: roomAction }, async (req) => {
    await extendRoom(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  // CRM 房态 第二份文档 需求 8：详情里直接切换过夜 / 不过夜（与登记同一组岗位）
  app.post('/api/room-center/rooms/:id/overnight', { preHandler: post }, async (req) => {
    await setRoomOvernight(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/usage', { preHandler: guard('room.operate') }, async (req) => openRoomUsage(deps, await space(req), req.body, ctxOf(req)));
  app.post('/api/room-center/rooms/:id/move', { preHandler: turnover }, async (req) => {
    await moveRoom(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  // CRM 房态 P01 需求 1：房里几位时单独换一位（room-center-guest-move.ts）
  app.post('/api/room-center/rooms/:id/move-guest', { preHandler: turnover }, async (req) => {
    await moveGuest(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/checkout', { preHandler: turnover }, async (req) => {
    await checkoutRoom(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/merge', { preHandler: turnover }, async (req) => {
    await mergeRooms(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/unmerge', { preHandler: turnover }, async (req) => {
    await unmergeRoom(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/maintenance', { preHandler: housekeep }, async (req) => {
    await setMaintenance(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/restore', { preHandler: housekeep }, async (req) => {
    await restoreRoom(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/dirty', { preHandler: housekeep }, async (req) => {
    await markDirty(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/cleaned', { preHandler: housekeep }, async (req) => {
    await markCleaned(deps, await space(req), req.body, ctxOf(req));
    // 1206-05：清洁完成就空了，接着按排队等房的先后留一次房（留不成不影响清洁完成，每分钟还会再留）
    await settleQuietly(deps);
    return board(req);
  });
  // 店主 2026-12-14：查房完成（待查 → 空闲），与清洁完成同一个权限；空了接着给排队等房的留一次房（清洁完成转待查时还没空，留不上）
  app.post('/api/room-center/rooms/:id/inspected', { preHandler: housekeep }, async (req) => {
    await markInspected(deps, await space(req), req.body, ctxOf(req));
    await settleQuietly(deps);
    return board(req);
  });
  // 福田店整改（2026-11-26，docs/FUTIAN_1126.md）：撤房（FT-09，调度那一类，第 61 节起也认房间调度）、换技师（FT-06，就是转钟：挂账那一类）、补单（FT-19，补录纸质单的权限）
  app.post('/api/room-center/rooms/:id/revoke', { preHandler: turnover }, async (req) => {
    await revokeRoom(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/swap-tech', { preHandler: roomAction }, async (req) => {
    await swapTechnician(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });
  app.post('/api/room-center/rooms/:id/backfill', { preHandler: guard('technician.dispatch', 'frontdesk.operate', 'frontdesk.backfill') }, async (req) => {
    await backfillRoom(deps, await space(req), req.body, ctxOf(req));
    return board(req);
  });

  // 「结果待确认」（8.1.16）：房间动作按编号只读查回（GET）、确认作废（POST abandon；之后原请求即使到达也整笔不做）。
  // 只认房态中心的两类，按原业务的权限（改房态要「客房打扫、维修」，换房、退房、撤房、并房要「钟房派钟」）——只管打扫的后勤没有前台权限，
  // 走前台的 /api/frontdesk/ops 查不了自己改房态的那一笔，所以在这里另开一个。查到的是别的业务的编号按查不到回（不给别的业务的内容）。
  // 店主 2026-12-16：康美部靠「房间调度」退房、换房、撤房、并房、改房态，自己那一笔也要查得回、作废得了（两类都认房间调度：第 60、61 节）
  const SpaceOpQuery = z.object({ type: z.enum(['space_state', 'space_dispatch'], '缺少原操作的业务类型') });
  const OpKey = z.object({ key: z.uuid('操作编号格式不正确') });
  const spaceOp = (req: { actor: Actor; params: unknown }, raw: unknown) => {
    const { key } = parse(OpKey, req.params);
    const { type } = parse(SpaceOpQuery, raw ?? {});
    const allowed = can(req.actor, 'room.dispatch') || FRONTDESK_OP_PERMISSIONS[type].every((p) => can(req.actor, p));
    if (!allowed) throw forbidden('处理这笔要有原业务的权限，请由有权限的员工处理');
    return { key, type };
  };
  const onlySpace = (type: 'space_state' | 'space_dispatch', r: FrontdeskOpLookup): FrontdeskOpLookup => (r.found && r.type !== type ? { found: false, abandoned: false } : r);
  // 查回、作废：能看房态中心的，或有「房间调度」的（康美部只看房态，不在 read 里）；具体哪一类再按 spaceOp 核对
  const opRead = guardAny(...ROOM_CENTER_READ, 'room.dispatch');
  app.get('/api/room-center/ops/:key', { preHandler: opRead }, async (req) => {
    const { key, type } = spaceOp(req, req.query);
    const { lookupFrontdeskOp } = await import('./frontdesk/visits');
    return onlySpace(type, (await lookupFrontdeskOp(sql, key, deps.config.timezone, type)) as FrontdeskOpLookup);
  });
  app.post('/api/room-center/ops/:key/abandon', { preHandler: opRead }, async (req) => {
    const { key, type } = spaceOp(req, req.body);
    const { abandonFrontdeskOp } = await import('./frontdesk/visits');
    return onlySpace(type, (await abandonFrontdeskOp(deps, key, type, ctxOf(req))) as FrontdeskOpLookup);
  });

  // 后台：房型（与空间台账同一组岗位）
  const admin = guardAny('settings.manage', 'catalog.manage');
  app.get('/api/admin/room-categories', { preHandler: admin }, async () => roomCategoriesAdmin(sql));
  app.post('/api/admin/room-categories', { preHandler: admin }, async (req) => saveCategory(deps, null, req.body, ctxOf(req)));
  app.put('/api/admin/room-categories/:id', { preHandler: admin }, async (req) => saveCategory(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.post('/api/admin/room-categories/defaults', { preHandler: admin }, async (req) => createDefaultCategories(deps, ctxOf(req)));
  // 房间点单能力开关（8.2.37 第六项）：按房型批量设、单间覆盖；与房型的其他设置分开存，不动房型的版本号
  app.put('/api/admin/room-categories/:id/item-categories', { preHandler: guard('settings.manage') }, async (req) => saveRoomItemCategories(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.put('/api/admin/room-item-matrix', { preHandler: guard('settings.manage') }, async (req) => saveRoomItemMatrix(deps, req.body, ctxOf(req)));
  // 房型的收费方案（第 2 批）：跟房型同一道门，管价目的也能改
  app.put('/api/admin/room-categories/:id/fee-plan', { preHandler: admin }, async (req) => {
    await saveFeePlan(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return roomCategoriesAdmin(sql);
  });
  // 旧设置换算（第 2 批 2c）：只读的预览；店主勾选确认后一次写几个房型（同一把锁、按版本号，整批要么都写要么都不写）
  app.get('/api/admin/room-fee-plans/convert', { preHandler: admin }, async () => feeConvertPreview(sql, await roomCategoriesAdmin(sql)));
  app.put('/api/admin/room-fee-plans', { preHandler: admin }, async (req) => {
    await saveFeePlans(deps, req.body, ctxOf(req));
    return roomCategoriesAdmin(sql);
  });
  app.put('/api/admin/room-categories/:id/order-outlets', { preHandler: guard('settings.manage') }, async (req) =>
    saveOrderSwitches(deps, { categoryId: parse(idParam, req.params).id }, req.body, ctxOf(req)),
  );
  app.put('/api/admin/room-categories/spaces/:id/order-outlets', { preHandler: guard('settings.manage') }, async (req) =>
    saveOrderSwitches(deps, { spaceId: parse(idParam, req.params).id }, req.body, ctxOf(req)),
  );
  registerRoomCenterRulesRoutes(app, deps);
}

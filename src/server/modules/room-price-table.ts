// 房间价格表 5d-1「库与服务端」（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 2、3 节，JG1、JG2；迁移 1000）：
// 后台价格表的读与写——组头（房间类型，room_groups）、行（房型 room_categories + 收费方案的新收法）、一起改、改动记录与改回去。
// 不动钱：新收法这一批只存（price_mode 那几格），旧计费照旧读旧的 mode 那几格（room-fee-plans.ts 的 loadFeePlans），接计费是 5e 的事。
// 配置类写入，不带操作编号：带页面上看到的版本号，在锁住行以后核对，对不上整笔拒绝（与房型、收费方案的保存一样）。
//   · 断网重提：那一次其实生效了的，版本号已经变了，再提会被挡住、不会做两遍；页面没收到结果时重新读价格表再决定。
// 锁顺序（docs/LOCKING.md「房间价格表」）：房型的咨询锁（lockCategories，与房型的新建、修改同一把）→ 房间类型那几行（id 升序 FOR UPDATE）
//   → 房型那几行（id 升序 FOR UPDATE）→ 收费方案那几行（房型 id 升序 FOR UPDATE）→ 写入 → 改动记录与审计。只读的价格表不加锁。
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { feePlanText, OPEN_ASKS, type RoomFeePlan } from '@shared/room-fees';
import { ORDER_SWITCHES, type OrderSwitch } from '@shared/room-orders';
import { DEPARTMENT_NAMES, normalizeRoomCenterRules, ROOM_CENTER_RULES_KEY, type RoomDepartment } from '@shared/room-center-rules';
import type { RoomCategoriesAdmin, RoomSource } from '@shared/room-center';
import { ROOM_BUSINESS_TYPE } from '@shared/spaces';
import { fullPricePlan, MAX_PLAN_HOURS, ROOM_PRICE_MODES, roomPricePlanProblem, samePricePlan, type RoomPricePlan, type RoomPricePlanFull } from '@shared/room-price-plan';
import {
  boardTabOf,
  priceRowOfSpace,
  DEFAULT_PRICE_MORE,
  defaultProductCategory,
  groupBusinessTypeProblem,
  MAX_BATCH_ROWS,
  MAX_BOARD_TAB,
  MAX_REVENUE_ITEM,
  MAX_ROOM_GROUP_NAME,
  MAX_ROOM_ROW_NAME,
  MAX_ROW_CAPACITY,
  MAX_ROW_REMARK,
  planText,
  ROOM_PRICE_CHANGES_PAGE,
  roomGroupProblem,
  roomRowProblem,
  sourceOfMode,
  type RoomGroupHead,
  type RoomGroupView,
  type RoomPriceChangeAction,
  type RoomPriceChangeView,
  type RoomPriceField,
  type RoomPriceMore,
  type RoomPriceRowView,
  type RoomPriceTableView,
  type RoomPriceValues,
} from '@shared/room-groups';
import type { Db } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { ctxOf } from '../lib/context';
import { guardAny } from '../auth/guard';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { productWrite } from './product-library-hook';
import { roomCategoriesAdmin } from './room-center';
import { loadRoomCenterRules, loadStoredRoomCenterRules } from './room-center-fees';
import { saveRuleSetting } from '../lib/rule-settings';
import { takenAs } from '../lib/taken';
import { writeThen } from '../lib/write-then';
import { busySpaceIds } from './room-types';
import { lockCategories } from './table-types';
import { scanLegacyRoomPrices } from './room-legacy-scan';
import { lockLedger } from './spaces';
import { assertSessionsKept, groupDispatchIds } from './room-dispatch';
import { loadUsageRules } from './usages';

// ───────────────────────── 读 ─────────────────────────

interface GroupRow {
  id: number;
  name: string;
  department: string;
  dispatchTechnician: boolean;
  businessType: string;
  boardTab: string;
  productCategoryCode: string;
  sortOrder: number;
  version: number;
}

export interface CategoryRow {
  id: number;
  name: string;
  source: RoomSource;
  groupId: number | null;
  capacity: number | null;
  feeNote: string;
  sortOrder: number;
  version: number;
  orderOutlets: OrderSwitch[] | null;
  updatedAt: Date | string;
  updatedByName: string | null;
}

export interface PlanCols {
  categoryId: number;
  mode: RoomFeePlan['mode'] | null;
  priceMode: RoomPricePlan['mode'] | null;
  freeMinutes: number | null;
  startPrice: number | null;
  startHours: number | null;
  planHourPrice: number | null;
  capPrice: number | null;
  capHours: number | null;
  overnightPrice: number | null;
  tiers: { hours: number; price: number }[] | null;
  planGraceMinutes: number | null;
  revenueItem: string;
  openAsk: RoomPriceMore['openAsk'];
  freeForService: boolean;
  corkage: boolean;
  capacityBlock: boolean;
  version: number;
}

const num = (v: number | string | null) => (v === null ? null : Number(v));

export const planOfCols = (p: PlanCols): RoomPricePlanFull | null =>
  p.priceMode === null
    ? null
    : fullPricePlan({
        mode: p.priceMode,
        freeMinutes: num(p.freeMinutes),
        hourPrice: num(p.planHourPrice),
        startPrice: num(p.startPrice),
        startHours: num(p.startHours),
        capPrice: num(p.capPrice),
        capHours: num(p.capHours),
        overnightPrice: num(p.overnightPrice),
        tiers: (p.tiers ?? []).map((t) => ({ hours: Number(t.hours), price: Number(t.price) })),
        graceMinutes: num(p.planGraceMinutes),
      });

const moreOf = (p: PlanCols | undefined, c: Pick<CategoryRow, 'orderOutlets'>): RoomPriceMore =>
  p
    ? { openAsk: p.openAsk, freeForService: p.freeForService, corkage: p.corkage, capacityBlock: p.capacityBlock, orderOutlets: c.orderOutlets, revenueItem: p.revenueItem }
    : { ...DEFAULT_PRICE_MORE, orderOutlets: c.orderOutlets };

const selectPlanCols = (db: Db) => db`
  category_id, mode, price_mode, free_minutes, start_price, start_hours, plan_hour_price, cap_price, cap_hours, overnight_price, tiers,
  plan_grace_minutes, revenue_item, open_ask, free_for_service, corkage, capacity_block, version`;

/** 价格表上的一间房归哪一行；客房另带挂着的客房房间（没有为 null：前台还不能入住） */
export interface PriceTableSpace {
  spaceId: number;
  code: string;
  name: string;
  orderOutlets: OrderSwitch[] | null;
  categoryId: number;
  /** 「客房」业态的（照客房的归法归行） */
  hotel: boolean;
  /** 挂着的在用客房房间：有人住（inUse）的不能停、不能移 */
  hotelRoom: { roomId: number; inUse: boolean } | null;
}

/**
 * 价格表上每间房归哪一行（读，不加锁）。别的业态照房态页的归法（roomCategoriesAdmin：按房号直接指定的在先，其次按业态；台位只认直接指定的，priceRowOfSpace）；
 * 「客房」业态照客房的归法（loadHotelLink 的 hotelCategoryOf：按房号直接指定的在先，其次客房房型连着的那一行，再其次管「客房」业态的）。
 * 原来只看 admin.spaces（那里不列「客房」），客房那几行一直「待补充」，改房号写进去了也看不见、再改说「从别的行移过来」（店主 2026-12-18 截图）
 */
export async function priceTableSpaces(db: Db, admin: RoomCategoriesAdmin): Promise<PriceTableSpace[]> {
  const out: PriceTableSpace[] = [];
  for (const s of admin.spaces) {
    const categoryId = priceRowOfSpace(s);
    if (categoryId !== null) out.push({ spaceId: s.spaceId, code: s.code, name: s.name, orderOutlets: s.orderOutlets, categoryId, hotel: false, hotelRoom: null });
  }
  const homes = new Map<number, { categoryId: number; hotelRoom: PriceTableSpace['hotelRoom'] }>();
  for (const r of admin.hotel.rooms) if (r.spaceId !== null && r.categoryId !== null) homes.set(r.spaceId, { categoryId: r.categoryId, hotelRoom: { roomId: r.roomId, inUse: r.inUse } });
  for (const b of admin.hotel.bare) if (b.categoryId !== null && !homes.has(b.spaceId)) homes.set(b.spaceId, { categoryId: b.categoryId, hotelRoom: null });
  if (!homes.size) return out;
  // 客房房间挂的空间也可能停用了、改了业态：只列在用的「客房」空间（与 admin.spaces 不重）
  const rows = await db<{ id: number; code: string; displayName: string; orderOutlets: OrderSwitch[] | null }[]>`
    SELECT id, coalesce(bed_no, code) AS code, display_name, order_outlets FROM spaces
    WHERE id IN ${db([...homes.keys()])} AND store_id = ${currentStoreId()} AND active AND deleted_at IS NULL AND business_type = ${ROOM_BUSINESS_TYPE}
    ORDER BY coalesce(bed_no, code)`;
  for (const s of rows) {
    const h = homes.get(Number(s.id))!;
    out.push({ spaceId: Number(s.id), code: s.code, name: s.displayName, orderOutlets: s.orderOutlets, categoryId: h.categoryId, hotel: true, hotelRoom: h.hotelRoom });
  }
  return out;
}

async function loadGroups(db: Db): Promise<GroupRow[]> {
  return db<GroupRow[]>`
    SELECT id, name, department, dispatch_technician, business_type, board_tab, product_category_code, sort_order, version
    FROM room_groups WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL ORDER BY sort_order, id`;
}

/**
 * 价格表：一组一个房间类型、一行一个房型、每行的房号。只读、不加锁。
 * 房间归哪个房型照房态页的归法（按房号直接指定的在先，其次按业态；客房照客房的归法，priceTableSpaces）；有人在用的标出来（不能移、不能停）。
 */
export async function loadRoomPriceTable(deps: Deps, db: Db = deps.sql): Promise<RoomPriceTableView> {
  const groups = await loadGroups(db);
  const cats = await db<CategoryRow[]>`
    SELECT c.id, c.name, c.source, c.group_id, c.capacity, c.fee_note, c.sort_order, c.version, c.order_outlets, c.updated_at, s.display_name AS updated_by_name
    FROM room_categories c LEFT JOIN staff s ON s.id = c.updated_by
    WHERE c.store_id = ${currentStoreId()} AND c.deleted_at IS NULL AND c.active ORDER BY c.sort_order, c.id`;
  const plans = new Map((await db<PlanCols[]>`SELECT ${selectPlanCols(db)} FROM room_category_fee_plans WHERE store_id = ${currentStoreId()}`).map((p) => [Number(p.categoryId), p]));
  const admin = await roomCategoriesAdmin(db);
  const legacy = new Map(admin.feePlans.map((p) => [p.categoryId, p]));
  const spaces = await priceTableSpaces(db, admin);
  const ids = spaces.map((s) => s.spaceId);
  const busy = await busySpaceIds(db, deps, ids);
  const detail = new Map(
    (ids.length
      ? await db<{ id: number; capacity: number; floorId: number; zoneId: number | null; version: number }[]>`
          SELECT id, capacity, floor_id, zone_id, version FROM spaces WHERE id IN ${db(ids)}`
      : []
    ).map((d) => [Number(d.id), d]),
  );
  const centerRules = await loadRoomCenterRules(db);
  const excluded = new Set(centerRules.autoExcluded);
  // 第 69 节：组头的业态让这一组开不了房时，价格表上提示怎么改（与房态同一套认法）
  const usageTypes = (await loadUsageRules(db)).businessTypes;
  const roomsOf = new Map<number, RoomPriceRowView['rooms']>();
  for (const s of spaces) {
    const list = roomsOf.get(s.categoryId!) ?? [];
    const d = detail.get(s.spaceId);
    list.push({
      spaceId: s.spaceId,
      code: s.code,
      displayName: s.name && s.name !== s.code ? s.name : '',
      inUse: busy.has(s.spaceId),
      orderOutlets: s.orderOutlets,
      capacity: Number(d?.capacity ?? 1),
      floorId: Number(d?.floorId ?? 0),
      zoneId: d?.zoneId == null ? null : Number(d.zoneId),
      version: Number(d?.version ?? 1),
      autoExcluded: excluded.has(s.spaceId),
      noHotelRoom: s.hotel && s.hotelRoom === null,
    });
    roomsOf.set(s.categoryId!, list);
  }
  const rowOf = (c: CategoryRow): RoomPriceRowView => {
    const p = plans.get(Number(c.id));
    const old = legacy.get(Number(c.id));
    return {
      categoryId: Number(c.id),
      groupId: num(c.groupId),
      name: c.name,
      source: c.source,
      capacity: num(c.capacity),
      remark: c.feeNote,
      version: Number(c.version),
      plan: p ? planOfCols(p) : null,
      planVersion: p ? Number(p.version) : null,
      more: moreOf(p, c),
      legacyText: old ? feePlanText(old) : null,
      rooms: roomsOf.get(Number(c.id)) ?? [],
      updatedAt: new Date(c.updatedAt).toISOString(),
      updatedByName: c.updatedByName,
    };
  };
  const rows = cats.map(rowOf);
  const known = new Set(groups.map((g) => Number(g.id)));
  return {
    groups: groups.map((g): RoomGroupView => {
      const members = rows.filter((r) => r.groupId === Number(g.id));
      return {
        id: Number(g.id),
        name: g.name,
        department: (g.department || null) as RoomDepartment | null,
        dispatchTechnician: g.dispatchTechnician,
        businessType: g.businessType,
        boardTab: g.boardTab,
        productCategoryCode: g.productCategoryCode,
        defaultProductCategoryCode: defaultProductCategory(
          g.name,
          members.flatMap((r) => (r.plan ? [r.plan.mode] : [])),
        ),
        businessTypeProblem: groupBusinessTypeProblem(g.businessType, usageTypes, centerRules.wormhole.businessTypes),
        sortOrder: Number(g.sortOrder),
        version: Number(g.version),
        rows: members,
      };
    }),
    ungrouped: rows.filter((r) => r.groupId === null || !known.has(r.groupId)),
  };
}

// ───────────────────────── 输入 ─────────────────────────

const cents = (label: string) => z.number(`${label}不正确`).int(`${label}要是整数分`).nullable().optional();
const wholeHours = (label: string) => z.number(`${label}不正确`).int(`${label}要是整数小时`).min(1).max(MAX_PLAN_HOURS).nullable().optional();

const PlanInput = z.object({
  mode: z.enum(ROOM_PRICE_MODES, '请选择怎么收'),
  freeMinutes: z.number('免费分钟不正确').int('免费分钟要是整数').nullable().optional(),
  hourPrice: cents('之后每小时'),
  startPrice: cents('起开价'),
  startHours: wholeHours('起开小时'),
  capPrice: cents('封顶价'),
  capHours: wholeHours('封顶小时'),
  overnightPrice: cents('过夜价'),
  tiers: z
    .array(z.object({ hours: z.number('套餐时长不正确').int('套餐时长要是整数小时'), price: z.number('套餐价不正确').int('套餐价要是整数分') }), '套餐不正确')
    .max(6, '套餐最多 6 档')
    .nullable()
    .optional(),
  graceMinutes: z.number('不加收的分钟不正确').int('不加收的分钟要是整数').nullable().optional(),
});

const MoreInput = z.object({
  openAsk: z.enum(OPEN_ASKS, '请选择开房时怎么问'),
  freeForService: z.boolean(),
  corkage: z.boolean(),
  capacityBlock: z.boolean(),
  orderOutlets: z.array(z.enum(ORDER_SWITCHES, '点单开关不正确')).max(3).nullable(),
  revenueItem: z.string('营业额项不正确').trim().max(MAX_REVENUE_ITEM, `营业额项最多 ${MAX_REVENUE_ITEM} 个字`),
});

const GroupInput = z.object({
  name: z.string('请填房间类型').trim().min(1, '请填房间类型').max(MAX_ROOM_GROUP_NAME, `房间类型最多 ${MAX_ROOM_GROUP_NAME} 个字`),
  department: z.enum(['kangmei', 'leisure'], '板块不正确').nullable(),
  dispatchTechnician: z.boolean(),
  businessType: z.string().trim().max(8, '业态最多 8 个字'),
  boardTab: z.string().trim().max(MAX_BOARD_TAB, `房态页签最多 ${MAX_BOARD_TAB} 个字`),
  productCategoryCode: z.string().trim().toUpperCase().max(8),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  /** 改已有的组带上看到的版本号；新建不带 */
  version: z.number().int().min(1).optional(),
});

const RowFields = {
  name: z.string('请填房间名称').trim().min(1, '请填房间名称').max(MAX_ROOM_ROW_NAME, `房间名称最多 ${MAX_ROOM_ROW_NAME} 个字`),
  capacity: z.number('人数不正确').int('人数要是整数').min(1).max(MAX_ROW_CAPACITY).nullable(),
  remark: z.string('备注不正确').max(MAX_ROW_REMARK, `备注最多 ${MAX_ROW_REMARK} 个字`),
  plan: PlanInput.nullable(),
  more: MoreInput,
};
const RowCreateInput = z.object({ groupId: z.number('请选房间类型').int().positive('请选房间类型'), ...RowFields, plan: PlanInput, more: MoreInput.optional() });
const RowEditInput = z.object({
  ...RowFields,
  /** 归哪一组（还没归组的旧房型归进来、换组）；不改带原来的 */
  groupId: z.number().int().positive().nullable(),
  version: z.number('缺少版本号，请刷新').int().min(1),
  /** 收费方案那一行看到的版本号；还没有那一行为 null */
  planVersion: z.number().int().min(1).nullable(),
});

/** 一起改：勾几行，一次改同一列（第 3 节） */
const BATCH_COLUMNS = ['capacity', 'remark', 'plan', 'more'] as const;
const BatchInput = z.object({
  column: z.enum(BATCH_COLUMNS, '请选要改哪一列'),
  capacity: RowFields.capacity.optional(),
  remark: RowFields.remark.optional(),
  plan: PlanInput.optional(),
  /** 只改「更多设置」里写了的几样 */
  more: MoreInput.partial().optional(),
  rows: z
    .array(z.object({ categoryId: z.number().int().positive(), version: z.number().int().min(1), planVersion: z.number().int().min(1).nullable() }), '请至少勾一行')
    .min(1, '请至少勾一行')
    .max(MAX_BATCH_ROWS, `一次最多改 ${MAX_BATCH_ROWS} 行`),
});

// ───────────────────────── 写：共用 ─────────────────────────

type Values = RoomPriceValues;

/** 这一行在改动记录里的几格（金额是分） */
function rowValues(r: { name: string; capacity: number | null; remark: string; plan: RoomPricePlanFull | null; more: RoomPriceMore; group: string }): Values {
  return {
    房间名称: r.name,
    人数: r.capacity,
    备注: r.remark,
    收费: r.plan,
    开房时问不问计费: r.more.openAsk,
    做按摩免房费: r.more.freeForService,
    开瓶费: r.more.corkage,
    超人数拦住: r.more.capacityBlock,
    点单开关: r.more.orderOutlets,
    营业额项: r.more.revenueItem,
    房间类型: r.group,
  };
}

const groupValues = (g: RoomGroupHead): Values => ({
  房间类型: g.name,
  板块: g.department ? DEPARTMENT_NAMES[g.department] : '',
  派技师: g.dispatchTechnician,
  业态: g.businessType,
  房态页签: g.boardTab,
  商品类目: g.productCategoryCode,
});

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** 两份值里变了的格子：改前、改后各留变了的那几格 */
function diffValues(before: Values, after: Values): { fields: RoomPriceField[]; before: Values; after: Values } {
  const fields = (Object.keys(after) as RoomPriceField[]).filter((f) => !same(before[f], after[f]));
  return { fields, before: Object.fromEntries(fields.map((f) => [f, before[f] ?? null])), after: Object.fromEntries(fields.map((f) => [f, after[f] ?? null])) };
}

export async function recordRoomPriceChange(
  tx: Db,
  c: { groupId: number | null; categoryId: number | null; action: RoomPriceChangeAction; fields: RoomPriceField[]; before: Values | null; after: Values; note?: string; revertedChangeId?: number },
  by: OpContext,
): Promise<number> {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO room_price_changes (group_id, category_id, action, fields, before, after, note, reverted_change_id, created_by, created_at)
    VALUES (${c.groupId}, ${c.categoryId}, ${c.action}, ${c.fields}, ${c.before === null ? null : tx.json(c.before as never)}, ${tx.json(c.after as never)},
            ${c.note ?? ''}, ${c.revertedChangeId ?? null}, ${by.actor.id}, ${by.at ?? new Date()})
    RETURNING id`;
  return Number(row!.id);
}

function checkPlan(plan: RoomPricePlan, rowName: string): RoomPricePlanFull {
  const full = fullPricePlan(plan);
  const problem = roomPricePlanProblem(full);
  if (problem) throw unprocessable('ROOM_PRICE_PLAN_INVALID', `「${rowName}」：${problem}`);
  return full;
}

/** 写收费方案的新收法与更多设置（这一行可能还没有：新建一行，旧的 mode 为空，旧计费不读） */
export async function writePlanCols(tx: Db, categoryId: number, plan: RoomPricePlanFull | null, more: RoomPriceMore, exists: boolean, by: OpContext): Promise<void> {
  const at = by.at ?? new Date();
  const p = plan ?? null;
  const tiers = tx.json((p?.tiers ?? []) as never);
  if (exists) {
    await tx`
      UPDATE room_category_fee_plans SET price_mode = ${p?.mode ?? null}, free_minutes = ${p?.freeMinutes ?? null}, start_price = ${p?.startPrice ?? null},
             start_hours = ${p?.startHours ?? null}, plan_hour_price = ${p?.hourPrice ?? null}, cap_price = ${p?.capPrice ?? null}, cap_hours = ${p?.capHours ?? null},
             overnight_price = ${p?.overnightPrice ?? null}, tiers = ${tiers}, plan_grace_minutes = ${p?.graceMinutes ?? null}, revenue_item = ${more.revenueItem},
             open_ask = ${more.openAsk}, free_for_service = ${more.freeForService}, corkage = ${more.corkage}, capacity_block = ${more.capacityBlock},
             version = version + 1, updated_by = ${by.actor.id}, updated_at = ${at}
      WHERE category_id = ${categoryId} AND store_id = ${currentStoreId()}`;
    return;
  }
  if (!p) throw unprocessable('ROOM_PRICE_PLAN_REQUIRED', '这一行还没设收费，先选「怎么收」再改更多设置');
  await tx`
    INSERT INTO room_category_fee_plans (category_id, mode, price_mode, free_minutes, start_price, start_hours, plan_hour_price, cap_price, cap_hours,
                                         overnight_price, tiers, plan_grace_minutes, revenue_item, open_ask, free_for_service, corkage, capacity_block, updated_by, updated_at)
    VALUES (${categoryId}, NULL, ${p.mode}, ${p.freeMinutes}, ${p.startPrice}, ${p.startHours}, ${p.hourPrice}, ${p.capPrice}, ${p.capHours},
            ${p.overnightPrice}, ${tiers}, ${p.graceMinutes}, ${more.revenueItem}, ${more.openAsk}, ${more.freeForService}, ${more.corkage}, ${more.capacityBlock},
            ${by.actor.id}, ${at})`;
}

/** 在锁里读几个房型与它们的收费方案（已取房型的咨询锁；id 升序 FOR UPDATE） */
export async function lockRows(tx: Db, ids: number[]): Promise<{ cats: Map<number, CategoryRow>; plans: Map<number, PlanCols> }> {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  if (!sorted.length) return { cats: new Map(), plans: new Map() };
  const cats = await tx<CategoryRow[]>`
    SELECT id, name, source, group_id, capacity, fee_note, sort_order, version, order_outlets, updated_at, NULL::text AS updated_by_name
    FROM room_categories WHERE id IN ${tx(sorted)} AND store_id = ${currentStoreId()} AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
  const plans = await tx<PlanCols[]>`
    SELECT ${selectPlanCols(tx)} FROM room_category_fee_plans WHERE category_id IN ${tx(sorted)} AND store_id = ${currentStoreId()} ORDER BY category_id FOR UPDATE`;
  return { cats: new Map(cats.map((c) => [Number(c.id), c])), plans: new Map(plans.map((p) => [Number(p.categoryId), p])) };
}

async function lockGroups(tx: Db, ids: number[]): Promise<Map<number, GroupRow>> {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  if (!sorted.length) return new Map();
  const rows = await tx<GroupRow[]>`
    SELECT id, name, department, dispatch_technician, business_type, board_tab, product_category_code, sort_order, version
    FROM room_groups WHERE id IN ${tx(sorted)} AND store_id = ${currentStoreId()} AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
  return new Map(rows.map((g) => [Number(g.id), g]));
}

const headOf = (g: GroupRow): RoomGroupHead => ({
  name: g.name,
  department: (g.department || null) as RoomDepartment | null,
  dispatchTechnician: g.dispatchTechnician,
  businessType: g.businessType,
  boardTab: g.boardTab,
  productCategoryCode: g.productCategoryCode,
});

/** 组头的板块、房态页签带到组里的房型（房态页按房型的大类、板块分页签，room_categories.group_name / crm_module） */
async function syncMembers(tx: Db, groupId: number, g: RoomGroupHead, by: OpContext): Promise<void> {
  await tx`
    UPDATE room_categories SET group_name = ${boardTabOf(g)}, crm_module = ${g.department ? DEPARTMENT_NAMES[g.department] : ''},
           version = version + 1, updated_by = ${by.actor.id}, updated_at = ${by.at ?? new Date()}
    WHERE group_id = ${groupId} AND store_id = ${currentStoreId()} AND deleted_at IS NULL
      AND (group_name IS DISTINCT FROM ${boardTabOf(g)} OR crm_module IS DISTINCT FROM ${g.department ? DEPARTMENT_NAMES[g.department] : ''})`;
}

/**
 * 业态跟着房间类型走（JG16，第 7 节）：组头设了业态的，组里房型的在用房间都改成这个业态（钟房、预约、休闲娱乐、团购都按空间的业态认房）。
 * 调用方已取台账咨询锁、房型咨询锁；这里按 id 升序锁住这些空间，有人在用的、挂着客房房间改成别的业态的整笔拒绝（开着的单按业态结账，不中途换）
 */
async function syncGroupBusinessType(tx: Db, deps: Deps, groupId: number, businessType: string): Promise<number> {
  if (!businessType) return 0;
  const rows = await tx<{ id: number; code: string }[]>`
    SELECT s.id, coalesce(s.bed_no, s.code) AS code FROM spaces s JOIN room_categories c ON c.id = s.room_category_id
    WHERE c.group_id = ${groupId} AND c.deleted_at IS NULL AND s.active AND s.business_type IS DISTINCT FROM ${businessType}
    ORDER BY s.id FOR UPDATE OF s`;
  if (!rows.length) return 0;
  // 挂着客房房间的只能是「客房」（JG62，与空间台账改业态同一条）：改了业态客房房间还挂着，客房里就看不见了。先取消挂接才能改，等客人退房也没用，
  // 所以排在「有人在用」前面；不分客房房间停没停用，每日自检的挂接一致也不分。挂接要锁空间一行（rooms.ts 的 lockLinkableSpace），与这里排队
  if (businessType !== ROOM_BUSINESS_TYPE) {
    const linked = await tx<{ spaceId: number }[]>`SELECT space_id FROM rooms WHERE space_id IN ${tx(rows.map((r) => Number(r.id)))}`;
    const hotel = rows.filter((r) => linked.some((l) => Number(l.spaceId) === Number(r.id))).map((r) => r.code);
    if (hotel.length) {
      throw conflict(
        'SPACE_HAS_ROOM',
        `${hotel.slice(0, 10).join('、')}${hotel.length > 10 ? ` 等 ${hotel.length} 间` : ''} 挂着客房房间，业态不能改成「${businessType}」：先在后台「房间 → 客房」里取消挂接再改`,
        { rooms: hotel },
      );
    }
  }
  const busy = await busySpaceIds(
    tx,
    deps,
    rows.map((r) => Number(r.id)),
  );
  const inUse = rows.filter((r) => busy.has(Number(r.id))).map((r) => r.code);
  if (inUse.length) throw conflict('ROOM_GROUP_IN_USE', `${inUse.join('、')} 有人在用，业态先不改：等这几间空了再改（开着的单照原来的业态结账）`, { rooms: inUse });
  await tx`UPDATE spaces SET business_type = ${businessType}, version = version + 1, updated_at = now() WHERE id IN ${tx(rows.map((r) => Number(r.id)))}`;
  return rows.length;
}

// ───────────────────────── 写：组头 ─────────────────────────

/** 新建或改一个房间类型（组头）。改了板块、房态页签的，组里的房型跟着改 */
export async function saveRoomGroup(deps: Deps, id: number | null, raw: unknown, ctx: OpContext): Promise<number> {
  const { version, sortOrder, ...input } = parse(GroupInput, raw);
  const head: RoomGroupHead = { ...input };
  const problem = roomGroupProblem(head);
  if (problem) throw unprocessable('ROOM_GROUP_INVALID', problem);
  return withTx(deps.sql, async (tx) => {
    // 业态要带到组里的房间（JG16）：照「台账咨询锁 → 房型咨询锁 → 空间」的顺序
    await lockLedger(tx);
    await lockCategories(tx);
    const at = ctx.at ?? new Date();
    if (id === null) {
      if (version !== undefined) throw unprocessable('ROOM_GROUP_INVALID', '新建的房间类型不带版本号');
      const [next] = await tx<{ n: number }[]>`SELECT coalesce(max(sort_order) + 1, 0)::int AS n FROM room_groups WHERE store_id = ${currentStoreId()} AND deleted_at IS NULL`;
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO room_groups (name, department, dispatch_technician, business_type, board_tab, product_category_code, sort_order, created_by, created_at, updated_by, updated_at)
        VALUES (${head.name}, ${head.department ?? ''}, ${head.dispatchTechnician}, ${head.businessType}, ${head.boardTab}, ${head.productCategoryCode},
                ${sortOrder ?? Math.min(next!.n, 9999)}, ${ctx.actor.id}, ${at}, ${ctx.actor.id}, ${at})
        RETURNING id`;
      const gid = Number(row!.id);
      await recordRoomPriceChange(tx, { groupId: gid, categoryId: null, action: 'create', fields: Object.keys(groupValues(head)) as RoomPriceField[], before: null, after: groupValues(head) }, ctx);
      await auditOp(tx, ctx, { action: 'room_price_table', targetType: 'room_group', targetId: gid, detail: { summary: `价格表新建房间类型「${head.name}」` } });
      return gid;
    }
    const cur = (await lockGroups(tx, [id])).get(id);
    if (!cur) throw notFound('房间类型不存在或已删除，请刷新');
    if (version !== Number(cur.version)) throw conflict('ROOM_GROUP_STALE', `房间类型「${cur.name}」刚被别人改过，请刷新后再改`);
    const d = diffValues(groupValues(headOf(cur)), groupValues(head));
    if (!d.fields.length && (sortOrder === undefined || sortOrder === Number(cur.sortOrder))) return id;
    // 改成「不派」技师、改业态以后房归到别的组（JG57）：写完再看，不再算派技师的房里还有派不了钟的钟单整笔拒绝（room-dispatch.ts）
    const dispatching = await groupDispatchIds(tx);
    await tx`
      UPDATE room_groups SET name = ${head.name}, department = ${head.department ?? ''}, dispatch_technician = ${head.dispatchTechnician},
             business_type = ${head.businessType}, board_tab = ${head.boardTab}, product_category_code = ${head.productCategoryCode},
             sort_order = ${sortOrder ?? Number(cur.sortOrder)}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = ${at}
      WHERE id = ${id}`;
    await syncMembers(tx, id, head, ctx);
    if (head.businessType !== cur.businessType) await syncGroupBusinessType(tx, deps, id, head.businessType);
    await assertSessionsKept(tx, dispatching);
    if (d.fields.length) {
      await recordRoomPriceChange(tx, { groupId: id, categoryId: null, action: 'edit', ...d }, ctx);
      await auditOp(tx, ctx, {
        action: 'room_price_table',
        targetType: 'room_group',
        targetId: id,
        detail: { summary: `价格表改房间类型「${cur.name}」：${d.fields.join('、')}`, before: d.before, after: d.after },
      });
    }
    return id;
  }).catch(takenAs(null, () => conflict('ROOM_GROUP_DUPLICATE', `已经有叫「${head.name}」的房间类型了`)));
}

/** 删一个房间类型：组里还有房型的不能删（先把房型挪走或删掉）；删 = 停用 + 删除标记 */
export async function deleteRoomGroup(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { version } = parse(z.object({ version: z.number('缺少版本号，请刷新').int().min(1) }), raw);
  await withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const cur = (await lockGroups(tx, [id])).get(id);
    if (!cur) throw notFound('房间类型不存在或已删除，请刷新');
    if (version !== Number(cur.version)) throw conflict('ROOM_GROUP_STALE', `房间类型「${cur.name}」刚被别人改过，请刷新后再删`);
    const [left] = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM room_categories WHERE group_id = ${id} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
    if (left!.n > 0) throw conflict('ROOM_GROUP_NOT_EMPTY', `「${cur.name}」里还有 ${left!.n} 行房型，先挪走或删掉再删这个房间类型`);
    const at = ctx.at ?? new Date();
    await tx`
      UPDATE room_groups SET active = false, deleted_at = ${at}, deleted_by = ${ctx.actor.id}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = ${at}
      WHERE id = ${id}`;
    await recordRoomPriceChange(tx, { groupId: id, categoryId: null, action: 'delete', fields: ['房间类型'], before: { 房间类型: cur.name }, after: { 房间类型: null } }, ctx);
    await auditOp(tx, ctx, { action: 'room_price_table', targetType: 'room_group', targetId: id, detail: { summary: `价格表删房间类型「${cur.name}」` } });
  });
}

// ───────────────────────── 写：行 ─────────────────────────

/**
 * 在一组里新建一行（房型）：收法必填；更多设置没给的照这一组第一行带好（第 3 节），组里还没有行的用默认。
 * 新建的房型照收法定房间种类（按摩后计时 → 技师房、客房 → 客房、不收 → 大厅、别的 → 开单即占用），房态页签、板块跟组头。
 */
export async function createRoomPriceRow(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(RowCreateInput, raw);
  return withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const g = (await lockGroups(tx, [input.groupId])).get(input.groupId);
    if (!g) throw notFound('房间类型不存在或已删除，请刷新');
    const plan = checkPlan(input.plan, input.name);
    const [first] = await tx<{ id: number }[]>`
      SELECT id FROM room_categories WHERE group_id = ${input.groupId} AND store_id = ${currentStoreId()} AND deleted_at IS NULL ORDER BY sort_order, id LIMIT 1`;
    let more: RoomPriceMore = input.more ?? DEFAULT_PRICE_MORE;
    if (!input.more && first) {
      const { cats, plans } = await lockRows(tx, [Number(first.id)]);
      const c = cats.get(Number(first.id));
      if (c) more = moreOf(plans.get(Number(first.id)), c);
    }
    const problem = roomRowProblem({ name: input.name, capacity: input.capacity, remark: input.remark, more });
    if (problem) throw unprocessable('ROOM_PRICE_ROW_INVALID', problem);
    const head = headOf(g);
    const at = ctx.at ?? new Date();
    const [next] = await tx<{ n: number }[]>`SELECT coalesce(max(sort_order) + 1, 0)::int AS n FROM room_categories WHERE store_id = ${currentStoreId()}`;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO room_categories (name, source, sort_order, group_id, capacity, fee_note, group_name, crm_module, order_outlets, created_by, created_at, updated_by, updated_at)
      VALUES (${input.name}, ${sourceOfMode(plan.mode)}, ${Math.min(next!.n, 9999)}, ${input.groupId}, ${input.capacity}, ${input.remark}, ${boardTabOf(head)},
              ${head.department ? DEPARTMENT_NAMES[head.department] : ''}, ${more.orderOutlets}, ${ctx.actor.id}, ${at}, ${ctx.actor.id}, ${at})
      RETURNING id`;
    const cid = Number(row!.id);
    await writePlanCols(tx, cid, plan, more, false, ctx);
    const after = rowValues({ name: input.name, capacity: input.capacity, remark: input.remark, plan, more, group: g.name });
    await recordRoomPriceChange(tx, { groupId: input.groupId, categoryId: cid, action: 'create', fields: Object.keys(after) as RoomPriceField[], before: null, after }, ctx);
    await auditOp(tx, ctx, {
      action: 'room_price_table',
      targetType: 'room_category',
      targetId: cid,
      detail: { summary: `价格表「${g.name}」新建一行「${input.name}」：${planText(plan)}` },
    });
    return cid;
  }).catch(takenAs(null, () => conflict('ROOM_PRICE_ROW_DUPLICATE', `已经有叫「${input.name}」的房型了，同组重名的按人数补成「· 单人 / 双人」`)));
}

interface RowNext {
  name: string;
  capacity: number | null;
  remark: string;
  plan: RoomPricePlanFull | null;
  more: RoomPriceMore;
  groupId: number | null;
}

/** 写一行的变化（已锁好、版本号已核对）：房型几格、收费方案、改动记录；返回变了的格子 */
async function applyRow(
  tx: Db,
  c: CategoryRow,
  p: PlanCols | undefined,
  next: RowNext,
  groups: Map<number, GroupRow>,
  action: RoomPriceChangeAction,
  ctx: OpContext,
  note?: string,
  revertedChangeId?: number,
): Promise<RoomPriceField[]> {
  const cid = Number(c.id);
  const curGroup = c.groupId === null ? '' : (groups.get(Number(c.groupId))?.name ?? '');
  const nextGroup = next.groupId === null ? '' : (groups.get(next.groupId)?.name ?? '');
  const before = rowValues({ name: c.name, capacity: num(c.capacity), remark: c.feeNote, plan: p ? planOfCols(p) : null, more: moreOf(p, c), group: curGroup });
  const after = rowValues({ ...next, group: nextGroup });
  const d = diffValues(before, after);
  if (!d.fields.length) return [];
  const problem = roomRowProblem(next);
  if (problem) throw unprocessable('ROOM_PRICE_ROW_INVALID', `「${c.name}」：${problem}`);
  if (next.plan === null && p?.priceMode) throw unprocessable('ROOM_PRICE_PLAN_REQUIRED', `「${c.name}」已经设了收费，不能清空，改成「不收」`);
  const at = ctx.at ?? new Date();
  const g = next.groupId === null ? null : groups.get(next.groupId);
  const head = g ? headOf(g) : null;
  await tx`
    UPDATE room_categories SET name = ${next.name}, capacity = ${next.capacity}, fee_note = ${next.remark}, order_outlets = ${next.more.orderOutlets},
           group_id = ${next.groupId},
           group_name = ${head ? boardTabOf(head) : tx`group_name`}, crm_module = ${head ? (head.department ? DEPARTMENT_NAMES[head.department] : '') : tx`crm_module`},
           version = version + 1, updated_by = ${ctx.actor.id}, updated_at = ${at}
    WHERE id = ${cid}`;
  const planTouched = d.fields.some((f) => ['收费', '开房时问不问计费', '做按摩免房费', '开瓶费', '超人数拦住', '营业额项'].includes(f));
  if (planTouched) await writePlanCols(tx, cid, next.plan, next.more, !!p, ctx);
  await recordRoomPriceChange(tx, { groupId: next.groupId, categoryId: cid, action, ...d, note, revertedChangeId }, ctx);
  return d.fields;
}

/** 改一行：名称、人数、备注、收费、更多设置、归哪一组。带房型与收费方案两个版本号 */
export async function saveRoomPriceRow(deps: Deps, categoryId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(RowEditInput, raw);
  await withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const peek = await tx<{ groupId: number | null }[]>`SELECT group_id FROM room_categories WHERE id = ${categoryId} AND store_id = ${currentStoreId()}`;
    const groupIds = [input.groupId, num(peek[0]?.groupId ?? null)].filter((x): x is number => x !== null);
    const groups = await lockGroups(tx, groupIds);
    if (input.groupId !== null && !groups.has(input.groupId)) throw notFound('房间类型不存在或已删除，请刷新');
    const { cats, plans } = await lockRows(tx, [categoryId]);
    const c = cats.get(categoryId);
    if (!c) throw notFound('这一行不存在或已删除，请刷新');
    const p = plans.get(categoryId);
    if (input.version !== Number(c.version) || input.planVersion !== (p ? Number(p.version) : null)) {
      throw conflict('ROOM_PRICE_ROW_STALE', `「${c.name}」刚被别人改过，请刷新后再改`);
    }
    const plan = input.plan ? checkPlan(input.plan, input.name) : null;
    // 从派技师的组换到不派的组、不归组（JG57）：写完再看，不再算派技师的房里还有派不了钟的钟单整笔拒绝
    const dispatching = await groupDispatchIds(tx);
    const fields = await applyRow(tx, c, p, { name: input.name, capacity: input.capacity, remark: input.remark, plan, more: input.more, groupId: input.groupId }, groups, 'edit', ctx);
    await assertSessionsKept(tx, dispatching);
    if (fields.length)
      await auditOp(tx, ctx, {
        action: 'room_price_table',
        targetType: 'room_category',
        targetId: categoryId,
        detail: { summary: `价格表改「${c.name}」：${fields.join('、')}${fields.includes('收费') ? `（${planText(p ? planOfCols(p) : null)} → ${planText(plan)}）` : ''}` },
      });
  }).catch(takenAs(null, () => conflict('ROOM_PRICE_ROW_DUPLICATE', `已经有叫「${input.name}」的房型了`)));
}

/** 一起改：勾的几行一次改同一列；每行照单独改一样核对，有一行不对整批不写、写明是哪一行 */
export async function batchRoomPriceRows(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const input = parse(BatchInput, raw);
  const ids = input.rows.map((r) => r.categoryId);
  if (new Set(ids).size !== ids.length) throw unprocessable('ROOM_PRICE_BATCH_DUPLICATE', '同一行勾了两次，请刷新后重新勾');
  if (input.column === 'plan' && !input.plan) throw unprocessable('ROOM_PRICE_BATCH_INVALID', '请填要改成的收费');
  if (input.column === 'remark' && input.remark === undefined) throw unprocessable('ROOM_PRICE_BATCH_INVALID', '请填要改成的备注');
  if (input.column === 'capacity' && input.capacity === undefined) throw unprocessable('ROOM_PRICE_BATCH_INVALID', '请填要改成的人数');
  if (input.column === 'more' && !Object.keys(input.more ?? {}).length) throw unprocessable('ROOM_PRICE_BATCH_INVALID', '请选要改的设置');
  return withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const peek = await tx<{ groupId: number | null }[]>`SELECT DISTINCT group_id FROM room_categories WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()}`;
    const groups = await lockGroups(
      tx,
      peek.flatMap((r) => (r.groupId === null ? [] : [Number(r.groupId)])),
    );
    const { cats, plans } = await lockRows(tx, ids);
    let changed = 0;
    for (const w of [...input.rows].sort((a, b) => a.categoryId - b.categoryId)) {
      const c = cats.get(w.categoryId);
      if (!c) throw notFound('有一行不存在或已删除，请刷新后重新勾');
      const p = plans.get(w.categoryId);
      if (w.version !== Number(c.version) || w.planVersion !== (p ? Number(p.version) : null)) {
        throw conflict('ROOM_PRICE_ROW_STALE', `「${c.name}」刚被别人改过，请刷新后重新勾`);
      }
      const cur = { name: c.name, capacity: num(c.capacity), remark: c.feeNote, plan: p ? planOfCols(p) : null, more: moreOf(p, c), groupId: num(c.groupId) };
      const next: RowNext = { ...cur };
      if (input.column === 'capacity') next.capacity = input.capacity ?? null;
      if (input.column === 'remark') next.remark = input.remark ?? '';
      if (input.column === 'plan') next.plan = checkPlan(input.plan!, c.name);
      if (input.column === 'more') next.more = { ...cur.more, ...input.more };
      const fields = await applyRow(tx, c, p, next, groups, 'batch', ctx, `一起改 ${input.rows.length} 行`);
      if (fields.length) changed += 1;
    }
    if (changed)
      await auditOp(tx, ctx, {
        action: 'room_price_table',
        targetType: 'room_category',
        detail: { summary: `价格表一起改 ${changed} 行：${{ capacity: '人数', remark: '备注', plan: `收费改成 ${input.plan ? planText(input.plan) : ''}`, more: '更多设置' }[input.column]}` },
      });
    return changed;
  });
}

// ───────────────────────── 改动记录 ─────────────────────────

interface ChangeRow {
  id: number;
  groupId: number | null;
  categoryId: number | null;
  action: RoomPriceChangeAction;
  fields: RoomPriceField[];
  before: Values | null;
  after: Values;
  note: string;
  revertedChangeId: number | null;
  reverted: boolean;
  createdAt: Date | string;
  createdByName: string | null;
  target: string | null;
}

/** 改动记录：按一行、一组或全部，新的在前；beforeId 往前翻 */
export async function listRoomPriceChanges(db: Db, raw: unknown): Promise<RoomPriceChangeView[]> {
  const q = parse(
    z.object({
      categoryId: z.coerce.number().int().positive().optional(),
      groupId: z.coerce.number().int().positive().optional(),
      beforeId: z.coerce.number().int().positive().optional(),
    }),
    raw,
  );
  const rows = await db<ChangeRow[]>`
    SELECT ch.id, ch.group_id, ch.category_id, ch.action, ch.fields, ch.before, ch.after, ch.note, ch.reverted_change_id, ch.created_at,
           s.display_name AS created_by_name, coalesce(c.name, g.name) AS target,
           EXISTS (SELECT 1 FROM room_price_changes r WHERE r.reverted_change_id = ch.id) AS reverted
    FROM room_price_changes ch
    LEFT JOIN staff s ON s.id = ch.created_by
    LEFT JOIN room_categories c ON c.id = ch.category_id
    LEFT JOIN room_groups g ON g.id = ch.group_id
    WHERE ch.store_id = ${currentStoreId()}
      ${q.categoryId ? db`AND ch.category_id = ${q.categoryId}` : db``}
      ${q.groupId ? db`AND ch.group_id = ${q.groupId}` : db``}
      ${q.beforeId ? db`AND ch.id < ${q.beforeId}` : db``}
    ORDER BY ch.id DESC LIMIT ${ROOM_PRICE_CHANGES_PAGE}`;
  return rows.map((r) => ({
    id: Number(r.id),
    groupId: num(r.groupId),
    categoryId: num(r.categoryId),
    target: r.target ?? '',
    action: r.action,
    fields: r.fields,
    before: r.before,
    after: r.after,
    note: r.note,
    revertedChangeId: num(r.revertedChangeId),
    reverted: r.reverted,
    createdAt: new Date(r.createdAt).toISOString(),
    createdByName: r.createdByName,
  }));
}

/** 能改回去的格子：一行的这几格（组头的改回去在组头上直接改） */
const REVERTIBLE: RoomPriceField[] = ['房间名称', '人数', '备注', '收费', '开房时问不问计费', '做按摩免房费', '开瓶费', '超人数拦住', '点单开关', '营业额项'];

/**
 * 改回去：把一条「改一行 / 一起改 / 导入 / 改回去」的改动记录里那几格放回改前的值。
 * 那几格现在还得是那一次改成的样子（之后又被改过的拒绝，免得把别人后来的改动冲掉）；记一条「改回去」，指向原来那一条。
 */
export async function revertRoomPriceChange(deps: Deps, changeId: number, ctx: OpContext): Promise<void> {
  await withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const [ch] = await tx<ChangeRow[]>`
      SELECT id, group_id, category_id, action, fields, before, after, note, reverted_change_id, created_at, NULL::text AS created_by_name, NULL::text AS target, false AS reverted
      FROM room_price_changes WHERE id = ${changeId} AND store_id = ${currentStoreId()}`;
    if (!ch) throw notFound('这条改动记录不存在，请刷新');
    if (ch.categoryId === null || ch.before === null || !['edit', 'batch', 'import', 'revert'].includes(ch.action)) {
      throw unprocessable('ROOM_PRICE_REVERT_UNSUPPORTED', '这一条不能改回去（新建、删除、组头的改动在价格表上直接改）');
    }
    const fields = ch.fields.filter((f) => REVERTIBLE.includes(f));
    if (!fields.length) throw unprocessable('ROOM_PRICE_REVERT_UNSUPPORTED', '这一条没有能改回去的格子（房号、换组请在价格表上直接改）');
    const [done] = await tx<{ id: number }[]>`SELECT id FROM room_price_changes WHERE reverted_change_id = ${changeId} LIMIT 1`;
    if (done) throw conflict('ROOM_PRICE_REVERTED', '这一条已经改回去过了');
    const cid = Number(ch.categoryId);
    const peek = await tx<{ groupId: number | null }[]>`SELECT group_id FROM room_categories WHERE id = ${cid} AND store_id = ${currentStoreId()}`;
    const groups = await lockGroups(
      tx,
      peek.flatMap((r) => (r.groupId === null ? [] : [Number(r.groupId)])),
    );
    const { cats, plans } = await lockRows(tx, [cid]);
    const c = cats.get(cid);
    if (!c) throw notFound('这一行已经删了，不能改回去');
    const p = plans.get(cid);
    const cur = { name: c.name, capacity: num(c.capacity), remark: c.feeNote, plan: p ? planOfCols(p) : null, more: moreOf(p, c), groupId: num(c.groupId) };
    const now = rowValues({ ...cur, group: '' });
    const moved = fields.filter((f) => (f === '收费' ? !samePlanValue(now[f], ch.after[f]) : !same(now[f], ch.after[f])));
    if (moved.length) throw conflict('ROOM_PRICE_REVERT_STALE', `「${c.name}」的${moved.join('、')}之后又被改过，不能直接改回去，请在价格表上改`);
    const b = ch.before;
    const next: RowNext = {
      name: fields.includes('房间名称') ? String(b['房间名称'] ?? cur.name) : cur.name,
      capacity: fields.includes('人数') ? ((b['人数'] as number | null) ?? null) : cur.capacity,
      remark: fields.includes('备注') ? String(b['备注'] ?? '') : cur.remark,
      plan: fields.includes('收费') ? (b['收费'] ? checkPlan(b['收费'] as RoomPricePlan, c.name) : null) : cur.plan,
      more: {
        openAsk: fields.includes('开房时问不问计费') ? (b['开房时问不问计费'] as RoomPriceMore['openAsk']) : cur.more.openAsk,
        freeForService: fields.includes('做按摩免房费') ? Boolean(b['做按摩免房费']) : cur.more.freeForService,
        corkage: fields.includes('开瓶费') ? Boolean(b['开瓶费']) : cur.more.corkage,
        capacityBlock: fields.includes('超人数拦住') ? Boolean(b['超人数拦住']) : cur.more.capacityBlock,
        orderOutlets: fields.includes('点单开关') ? ((b['点单开关'] as OrderSwitch[] | null) ?? null) : cur.more.orderOutlets,
        revenueItem: fields.includes('营业额项') ? String(b['营业额项'] ?? '') : cur.more.revenueItem,
      },
      groupId: cur.groupId,
    };
    if (fields.includes('收费') && next.plan === null && cur.plan !== null) {
      throw unprocessable('ROOM_PRICE_REVERT_UNSUPPORTED', '改前还没设收费，不能改回「没设」；请在价格表上改成要的收法');
    }
    await applyRow(tx, c, p, next, groups, 'revert', ctx, `改回第 ${changeId} 条`, changeId).catch(
      takenAs(null, () => conflict('ROOM_PRICE_ROW_DUPLICATE', `改回去的名字「${next.name}」已经被别的房型用了`)),
    );
    await auditOp(tx, ctx, {
      action: 'room_price_table',
      targetType: 'room_category',
      targetId: cid,
      detail: { summary: `价格表「${c.name}」改回第 ${changeId} 条改动：${fields.join('、')}` },
    });
  });
}

const samePlanValue = (a: unknown, b: unknown) => (a && b ? samePricePlan(a as RoomPricePlan, b as RoomPricePlan) : !a && !b);

/**
 * 新加的房型跟着它那一列（JG9，第 5 节）：照组里第一行的「能做 / 首选的项目分类」抄一份（存在房态规则里，按房型编号）。
 * 另起一个事务、取规则设置的锁（与「项目与房间」保存同一把），不跟建行的锁叠在一起；抄不成只记日志，这一行照旧建好（没设 = 不限）
 */
export async function followGroupItems(deps: Deps, categoryId: number, ctx: OpContext): Promise<void> {
  const [sib] = await deps.sql<{ id: number }[]>`
    SELECT s.id FROM room_categories c JOIN room_categories s ON s.group_id = c.group_id AND s.id <> c.id AND s.deleted_at IS NULL AND s.active
    WHERE c.id = ${categoryId} AND c.store_id = ${currentStoreId()} ORDER BY s.sort_order, s.id LIMIT 1`;
  if (!sib) return;
  const from = String(sib.id);
  const to = String(categoryId);
  await saveRuleSetting(
    deps.sql,
    ROOM_CENTER_RULES_KEY,
    loadStoredRoomCenterRules,
    (before) => {
      const allowedIds = { ...before.itemCategoryIds };
      const preferredIds = { ...before.itemPreferredIds };
      const allowed = { ...before.itemCategories };
      const preferred = { ...before.itemPreferred };
      if (allowedIds[from] === undefined && preferredIds[from] === undefined && allowed[from] === undefined && preferred[from] === undefined) return before;
      if (allowedIds[from] !== undefined) allowedIds[to] = [...allowedIds[from]!];
      if (preferredIds[from] !== undefined) preferredIds[to] = [...preferredIds[from]!];
      if (allowed[from] !== undefined) allowed[to] = [...allowed[from]!];
      if (preferred[from] !== undefined) preferred[to] = [...preferred[from]!];
      return normalizeRoomCenterRules({ ...before, itemCategoryIds: allowedIds, itemPreferredIds: preferredIds, itemCategories: allowed, itemPreferred: preferred });
    },
    ctx,
  );
}

// ───────────────────────── 路由 ─────────────────────────

const idParam = z.object({ id: z.coerce.number().int().positive() });

/** 权限照现在（第 3 节）：房型、房价由能管价目的岗位改，与「房间」后台的房型、收费方案同一道门（settings.manage 或 catalog.manage）；不新增、不放宽 */
export function registerRoomPriceTableRoutes(app: FastifyInstance, deps: Deps): void {
  const admin = guardAny('settings.manage', 'catalog.manage');
  // 房间类型、房型也是商品库的来源
  const write = { preHandler: admin, ...productWrite(deps, '改房间价格表') };
  app.get('/api/admin/room-price-table', { preHandler: admin }, async () => loadRoomPriceTable(deps));
  app.post('/api/admin/room-price-table/groups', write, async (req) => {
    const id = await saveRoomGroup(deps, null, req.body, ctxOf(req));
    return { id, table: await loadRoomPriceTable(deps) };
  });
  const thenTable = writeThen(deps, () => loadRoomPriceTable(deps));
  app.put('/api/admin/room-price-table/groups/:id', write, thenTable.byId(saveRoomGroup));
  app.post('/api/admin/room-price-table/groups/:id/delete', write, thenTable.byId(deleteRoomGroup));
  app.post('/api/admin/room-price-table/rows', write, async (req) => {
    const id = await createRoomPriceRow(deps, req.body, ctxOf(req));
    try {
      await followGroupItems(deps, id, ctxOf(req));
    } catch (e) {
      req.log.warn({ err: e, categoryId: id }, '新加的房型没抄到组里的「项目与房间」：这一行先不限，到「项目与房间」里再设');
    }
    return { id, table: await loadRoomPriceTable(deps) };
  });
  app.put('/api/admin/room-price-table/rows/:id', write, thenTable.byId(saveRoomPriceRow));
  app.put('/api/admin/room-price-table/batch', write, async (req) => {
    const changed = await batchRoomPriceRows(deps, req.body, ctxOf(req));
    return { changed, table: await loadRoomPriceTable(deps) };
  });
  // 店主 2026-12-26：哪些房还按旧「房间价格」收（只读；命令行 room-legacy-prices 是同一份）
  app.get('/api/admin/room-price-table/legacy-fallback', { preHandler: admin }, async () => scanLegacyRoomPrices(deps.sql));
  app.get('/api/admin/room-price-table/changes', { preHandler: admin }, async (req) => listRoomPriceChanges(deps.sql, req.query));
  app.post('/api/admin/room-price-table/changes/:id/revert', write, async (req) => {
    await revertRoomPriceChange(deps, parse(idParam, req.params).id, ctxOf(req));
    return loadRoomPriceTable(deps);
  });
}

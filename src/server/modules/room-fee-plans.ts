// 房型的收费方案（店主 2026-12-15，docs/ROOM_BILLING_1215.md 第 3.2 节，迁移 688）：后台「房间 → 房型与房价」里一个房型存一份。
// 第 2 批只存、只看（价格总览），结账照旧走原来的房费设置；第 3 批「新房费计价」打开后才按它收。
// 锁顺序（docs/LOCKING.md）：房型清单的咨询锁 → 这个房型的收费方案行 FOR UPDATE → 写入 → 操作记录（改前、改后）。
// 5d（迁移 1000）起同一行还存价格表的新收法（price_mode 那几格，room-price-table.ts 写）：只由价格表设过的行旧的 mode 为空，
// 这里读的旧方案（loadFeePlans / feePlansByCategory，旧计费也用它）不含这种行；旧的保存碰到这种行当作「第一次设」、只改旧的那几格。
import { z } from 'zod';
import { feePlanProblem, feePlanText, FEE_MODES, MAX_FEE_PACKAGES, OPEN_ASKS, type RoomFeePlan, type RoomFeePlanView } from '@shared/room-fees';
import type { RoomSource } from '@shared/room-center';
import { fullPricePlan, type RoomPricePlan, type RoomPricePlanFull } from '@shared/room-price-plan';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { withTx } from '../lib/tx';
import { lockCategories } from './table-types';

interface PlanRow {
  categoryId: number;
  mode: RoomFeePlan['mode'] | null;
  hourPrice: number | null;
  minHours: number;
  graceMinutes: number;
  autoPackage: boolean;
  nightPrice: number | null;
  packages: RoomFeePlan['packages'];
  openAsk: RoomFeePlan['openAsk'];
  freeForService: boolean;
  corkage: boolean;
  capacityBlock: boolean;
  version: number;
  updatedAt: Date | string;
  updatedByName: string | null;
}

const viewOf = (r: PlanRow & { mode: RoomFeePlan['mode'] }): RoomFeePlanView => ({
  categoryId: Number(r.categoryId),
  mode: r.mode,
  hourPrice: r.hourPrice === null ? null : Number(r.hourPrice),
  minHours: Number(r.minHours),
  graceMinutes: Number(r.graceMinutes),
  autoPackage: r.autoPackage,
  nightPrice: r.nightPrice === null ? null : Number(r.nightPrice),
  packages: (r.packages ?? []).map((p) => ({ hours: Number(p.hours), price: Number(p.price) })),
  openAsk: r.openAsk,
  freeForService: r.freeForService,
  corkage: r.corkage,
  capacityBlock: r.capacityBlock,
  version: Number(r.version),
  updatedAt: new Date(r.updatedAt).toISOString(),
  updatedByName: r.updatedByName,
});

/** 本店每个房型的收费方案（没设的房型不在里面） */
export async function loadFeePlans(db: Db): Promise<RoomFeePlanView[]> {
  const rows = await db<PlanRow[]>`
    SELECT p.category_id, p.mode, p.hour_price, p.min_hours, p.grace_minutes, p.auto_package, p.night_price, p.packages, p.open_ask,
           p.free_for_service, p.corkage, p.capacity_block, p.version, p.updated_at, s.display_name AS updated_by_name
    FROM room_category_fee_plans p LEFT JOIN staff s ON s.id = p.updated_by
    WHERE p.store_id = ${currentStoreId()} AND p.mode IS NOT NULL ORDER BY p.category_id`;
  return rows.map((r) => viewOf(r as PlanRow & { mode: RoomFeePlan['mode'] }));
}

/** 只由价格表设过的行（旧的 mode 为空）当作还没设旧方案 */
const legacyOf = (r: PlanRow | undefined): (PlanRow & { mode: RoomFeePlan['mode'] }) | undefined => (r && r.mode !== null ? (r as PlanRow & { mode: RoomFeePlan['mode'] }) : undefined);

const yuanCents = (label: string) => z.number(`${label}不正确`).int(`${label}要是整数分`);

const FeePlanInput = z.object({
  mode: z.enum(FEE_MODES, '请选择收费方式'),
  hourPrice: yuanCents('每小时价').nullable(),
  minHours: z.number('起开时长不正确').int('起开时长要是整数小时'),
  graceMinutes: z.number('不加收的分钟数不正确').int('不加收的分钟数要是整数'),
  autoPackage: z.boolean(),
  nightPrice: yuanCents('过夜价').nullable(),
  packages: z.array(z.object({ hours: z.number('套餐时长不正确').int('套餐时长要是整数小时'), price: yuanCents('套餐价') }), '套餐不正确').max(MAX_FEE_PACKAGES, `套餐最多 ${MAX_FEE_PACKAGES} 档`),
  openAsk: z.enum(OPEN_ASKS, '请选择开房时怎么问'),
  freeForService: z.boolean(),
  corkage: z.boolean(),
  capacityBlock: z.boolean(),
  /** 改已有的方案时带上看到的版本号；第一次设不带 */
  version: z.number().int().min(1).optional(),
});

const planOf = (p: RoomFeePlan): RoomFeePlan => ({
  mode: p.mode,
  hourPrice: p.hourPrice,
  minHours: p.minHours,
  graceMinutes: p.graceMinutes,
  autoPackage: p.autoPackage,
  nightPrice: p.nightPrice,
  packages: p.packages.map((x) => ({ hours: x.hours, price: x.price })),
  openAsk: p.openAsk,
  freeForService: p.freeForService,
  corkage: p.corkage,
  capacityBlock: p.capacityBlock,
});

/**
 * 设或改一个房型的收费：按房间种类核对收费方式与几样数字；版本号对不上（别人刚改过）拒绝；
 * 改前、改后都记进操作记录（价格改动留痕，第 3.2 节）。路由存好以后回整份房型后台（room-center.ts）
 */
export async function saveFeePlan(deps: Deps, categoryId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { version, ...input } = parse(FeePlanInput, raw);
  // 套餐按小时数排好再核对、再存：几档的先后不该因为填的顺序不同而变
  const plan = planOf({ ...input, packages: [...input.packages].sort((a, b) => a.hours - b.hours) });
  await withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const [c] = await tx<{ name: string; source: RoomSource }[]>`
      SELECT name, source FROM room_categories WHERE id = ${categoryId} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
    if (!c) throw notFound('房型不存在或已删除，请刷新');
    const problem = feePlanProblem(plan, c.source);
    if (problem) throw unprocessable('FEE_PLAN_INVALID', problem);
    const [cur] = await tx<PlanRow[]>`
      SELECT category_id, mode, hour_price, min_hours, grace_minutes, auto_package, night_price, packages, open_ask,
             free_for_service, corkage, capacity_block, version, updated_at, NULL::text AS updated_by_name
      FROM room_category_fee_plans WHERE category_id = ${categoryId} AND store_id = ${currentStoreId()} FOR UPDATE`;
    const legacy = legacyOf(cur);
    if (legacy ? version !== Number(legacy.version) : version !== undefined) {
      throw conflict('FEE_PLAN_STALE', '这个房型的收费刚被别人改过，请刷新后再改');
    }
    await writeFeePlan(tx, { id: categoryId, name: c.name }, plan, legacy ? planOf(viewOf(legacy)) : null, { staffId: ctx.actor.id, at: ctx.at, ip: ctx.ip });
  });
}

/** 一次最多写几个房型（价格总览「从旧设置换算」勾选的） */
export const MAX_FEE_PLAN_BATCH = 200;

const FeePlansInput = z.object({
  /** 写在每条操作记录后面（「旧设置换算」） */
  note: z.string('请写明是哪一次改的').trim().min(1, '请写明是哪一次改的').max(60, '说明最多 60 字'),
  items: z
    .array(FeePlanInput.extend({ categoryId: z.number('房型不正确').int().positive('房型不正确') }), '请至少选一个房型')
    .min(1, '请至少选一个房型')
    .max(MAX_FEE_PLAN_BATCH, `一次最多 ${MAX_FEE_PLAN_BATCH} 个房型`),
});

/**
 * 一次写几个房型的收费（第 2 批 2c，价格总览「从旧设置换算」勾选后确认）：同一个事务、同一把锁，整批要么都写、要么都不写。
 * 每个房型照单个保存一样核对：房型在、收费方式合这一类、版本号与看到的一样（没设过的不带版本号）；有一个不对整批拒绝、写明是哪个房型。
 * 锁顺序：房型清单的咨询锁 → 这几个房型的收费方案行按房型编号 FOR UPDATE → 写入与留痕
 */
export async function saveFeePlans(deps: Deps, raw: unknown, ctx: OpContext): Promise<number> {
  const { note, items } = parse(FeePlansInput, raw);
  const ids = items.map((i) => i.categoryId);
  if (new Set(ids).size !== ids.length) throw unprocessable('FEE_PLAN_DUPLICATE', '同一个房型选了两次，请刷新后重新勾选');
  const wanted = items
    .map(({ categoryId, version, ...input }) => ({ categoryId, version, plan: planOf({ ...input, packages: [...input.packages].sort((a, b) => a.hours - b.hours) }) }))
    .sort((a, b) => a.categoryId - b.categoryId);
  return withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const cats = await tx<{ id: number; name: string; source: RoomSource }[]>`
      SELECT id, name, source FROM room_categories WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
    const catOf = new Map(cats.map((c) => [Number(c.id), c]));
    const missing = wanted.filter((w) => !catOf.has(w.categoryId));
    if (missing.length) throw notFound(`有 ${missing.length} 个房型不存在或已删除，请刷新后重新换算`);
    for (const w of wanted) {
      const c = catOf.get(w.categoryId)!;
      const problem = feePlanProblem(w.plan, c.source);
      if (problem) throw unprocessable('FEE_PLAN_INVALID', `房型「${c.name}」：${problem}`);
    }
    const rows = await tx<PlanRow[]>`
      SELECT category_id, mode, hour_price, min_hours, grace_minutes, auto_package, night_price, packages, open_ask,
             free_for_service, corkage, capacity_block, version, updated_at, NULL::text AS updated_by_name
      FROM room_category_fee_plans WHERE category_id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY category_id FOR UPDATE`;
    const curOf = new Map(rows.flatMap((r) => (legacyOf(r) ? [[Number(r.categoryId), legacyOf(r)!] as const] : [])));
    for (const w of wanted) {
      const cur = curOf.get(w.categoryId);
      if (cur ? w.version !== Number(cur.version) : w.version !== undefined) {
        throw conflict('FEE_PLAN_STALE', `房型「${catOf.get(w.categoryId)!.name}」的收费刚被改过，请刷新后重新换算`);
      }
    }
    for (const w of wanted) {
      const cur = curOf.get(w.categoryId);
      const c = catOf.get(w.categoryId)!;
      await writeFeePlan(tx, { id: w.categoryId, name: c.name }, w.plan, cur ? planOf(viewOf(cur)) : null, { staffId: ctx.actor.id, at: ctx.at, ip: ctx.ip, note });
    }
    return wanted.length;
  });
}

/**
 * 写一个房型的收费方案并留痕（改前、改后）。调用方已经取了房型清单的咨询锁、读过（锁过）这一行；before 为 null 是第一次设。
 * 后台「改收费」与房型台账导入（room-types.ts，第 2 批 2b）共用；note 写在操作记录的一句话后面（导入时写文件名）
 */
export async function writeFeePlan(
  tx: Db,
  category: { id: number; name: string },
  plan: RoomFeePlan,
  before: RoomFeePlan | null,
  by: { staffId: number; at?: Date; ip?: string; note?: string },
): Promise<void> {
  const at = by.at ?? new Date();
  const packages = tx.json(plan.packages as never);
  // 这一行可能只由价格表设过（旧的 mode 为空、before 为 null）：有就只改旧的那几格，价格表的新收法不动
  await tx`
    INSERT INTO room_category_fee_plans (category_id, mode, hour_price, min_hours, grace_minutes, auto_package, night_price, packages, open_ask,
                                         free_for_service, corkage, capacity_block, updated_by, updated_at)
    VALUES (${category.id}, ${plan.mode}, ${plan.hourPrice}, ${plan.minHours}, ${plan.graceMinutes}, ${plan.autoPackage}, ${plan.nightPrice}, ${packages},
            ${plan.openAsk}, ${plan.freeForService}, ${plan.corkage}, ${plan.capacityBlock}, ${by.staffId}, ${at})
    ON CONFLICT (category_id) DO UPDATE SET mode = EXCLUDED.mode, hour_price = EXCLUDED.hour_price, min_hours = EXCLUDED.min_hours,
           grace_minutes = EXCLUDED.grace_minutes, auto_package = EXCLUDED.auto_package, night_price = EXCLUDED.night_price, packages = EXCLUDED.packages,
           open_ask = EXCLUDED.open_ask, free_for_service = EXCLUDED.free_for_service, corkage = EXCLUDED.corkage, capacity_block = EXCLUDED.capacity_block,
           version = room_category_fee_plans.version + 1, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`;
  await writeAudit(tx, {
    staffId: by.staffId,
    action: 'room_fee_plan',
    targetType: 'room_category',
    targetId: category.id,
    detail: {
      name: category.name,
      summary: `房型「${category.name}」收费：${before ? `${feePlanText(before)} → ` : ''}${feePlanText(plan)}${by.note ? `（${by.note}）` : ''}`,
      before,
      after: plan,
    },
    ip: by.ip,
  });
}

/** 本店房型的收费方案，在事务里读（房型台账导入算计划时；调用方已取房型清单的咨询锁） */
export async function feePlansByCategory(db: Db): Promise<Map<number, RoomFeePlan>> {
  return new Map((await loadFeePlans(db)).map((p) => [p.categoryId, planOf(p)]));
}

/**
 * 勾了「能挂开瓶费」的房型（FJ26，3d-3）：旧收费方案里勾的、价格表「更多设置」里勾的都算。价格表建的行没有旧收费方式（mode 为空），
 * 不在 feePlansByCategory 里，原来从那里读，轰趴房勾了也挂不上（试营业前排查，2026-12-31）。只读
 */
export async function corkageCategories(db: Db): Promise<Set<number>> {
  const rows = await db<{ categoryId: number }[]>`SELECT category_id FROM room_category_fee_plans WHERE store_id = ${currentStoreId()} AND corkage`;
  return new Set(rows.map((r) => Number(r.categoryId)));
}

/** 价格表那一行的收法与营业额项（5e-1）：门店开关「新房费计价」打开以后开始计费的房按它收 */
export interface CategoryPrice {
  plan: RoomPricePlanFull;
  /** 房费记哪项营业额（JG21）：这一行的「营业额项」，没填用房间类型名，再没有用房型名 */
  department: string;
}

/** 本店每个房型在价格表里设的收法（price_mode 不为空的；在用的、没删的房型）。只读 */
export async function pricePlansByCategory(db: Db): Promise<Map<number, CategoryPrice>> {
  const rows = await db<{ categoryId: number; plan: RoomPricePlan; department: string }[]>`
    SELECT p.category_id,
           json_build_object('mode', p.price_mode, 'freeMinutes', p.free_minutes, 'hourPrice', p.plan_hour_price, 'startPrice', p.start_price, 'startHours', p.start_hours,
                             'capPrice', p.cap_price, 'capHours', p.cap_hours, 'overnightPrice', p.overnight_price, 'tiers', p.tiers, 'graceMinutes', p.plan_grace_minutes) AS plan,
           coalesce(nullif(btrim(p.revenue_item), ''), g.name, c.name) AS department
    FROM room_category_fee_plans p JOIN room_categories c ON c.id = p.category_id LEFT JOIN room_groups g ON g.id = c.group_id AND g.deleted_at IS NULL
    WHERE p.store_id = ${currentStoreId()} AND p.price_mode IS NOT NULL AND c.deleted_at IS NULL
    ORDER BY p.category_id`;
  return new Map(rows.map((r) => [Number(r.categoryId), { plan: fullPricePlan(r.plan), department: r.department.slice(0, 12).trim() }]));
}

/**
 * 这几间房在价格表里归哪一行（空间编号 → 房型编号；归不上的不在里面）。tableTypes 是台位的业态（开单即占用规则的 leisureTypes）：台位只认直接指定的
 */
export async function priceRowsOfSpaces(db: Db, spaceIds: readonly number[], tableTypes: readonly string[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!spaceIds.length) return out;
  const rows = await db<{ id: number; categoryId: number | null }[]>`
    SELECT sp.id,
           coalesce((SELECT c.id FROM room_categories c WHERE c.id = sp.room_category_id AND c.active AND c.deleted_at IS NULL),
                    CASE WHEN sp.business_type = ANY(${[...tableTypes]}::text[]) THEN NULL ELSE
                    (SELECT c.id FROM room_categories c WHERE c.store_id = sp.store_id AND c.active AND c.deleted_at IS NULL AND sp.business_type = ANY(c.business_types)
                     ORDER BY c.sort_order, c.id LIMIT 1) END) AS category_id
    FROM spaces sp WHERE sp.id IN ${db([...new Set(spaceIds)])} AND sp.store_id = ${currentStoreId()}`;
  for (const r of rows) if (r.categoryId !== null) out.set(Number(r.id), Number(r.categoryId));
  return out;
}

/**
 * 这几间房里哪几间「已纳入价格表」：归到的那一行设过收法（只归了组、还没设收法的不算，JG35）。空间编号 → 那一行。
 * 旧「房间价格」还能不能读只看这一处（room-price.ts），别处不另写判断
 */
export async function pricedRowsOfSpaces(db: Db, spaceIds: readonly number[], tableTypes: readonly string[]): Promise<Map<number, CategoryPrice & { categoryId: number }>> {
  const homes = await priceRowsOfSpaces(db, spaceIds, tableTypes);
  const prices = homes.size ? await pricePlansByCategory(db) : new Map<number, CategoryPrice>();
  return new Map(
    [...homes].flatMap(([spaceId, categoryId]) => {
      const price = prices.get(categoryId);
      return price ? [[spaceId, { ...price, categoryId }] as const] : [];
    }),
  );
}

/** 一个房型开始计费照什么收：价格表的收法（price）或第 3 批的旧收费方案（legacy）；都没有为 null */
export type FeeSource = { kind: 'price'; price: CategoryPrice } | { kind: 'legacy'; plan: RoomFeePlan } | null;

/**
 * 「新房费计价」打开以后开始计费的房照什么收（5e-1）——这一处是唯一的分支：价格表设了收法的照价格表；
 * 还没设的照第 3 批的旧收费方案（待确认，默认做法 a：不漏收）。店主改选「不收、提示先设收法」或「打开开关前先核对」时只改这里
 */
export function feeSourceOf(categoryId: number | null, prices: ReadonlyMap<number, CategoryPrice>, plans: ReadonlyMap<number, RoomFeePlan>): FeeSource {
  if (categoryId === null) return null;
  const price = prices.get(categoryId);
  if (price) return { kind: 'price', price };
  const plan = plans.get(categoryId);
  return plan ? { kind: 'legacy', plan } : null;
}

/**
 * 按价格表收的房费会记成哪几个部门（营业额项，没填用房间类型名，JG21）：券、赠送选「适用的部门」时列出来（5e-1）。只读。
 * 券、赠送全公司一套，这里不按店过滤（各店的房间类型都列）
 */
export async function roomFeeDepartments(db: Db): Promise<string[]> {
  const rows = await db<{ department: string }[]>`
    SELECT DISTINCT left(coalesce(nullif(btrim(p.revenue_item), ''), g.name, c.name), 12) AS department
    FROM room_category_fee_plans p JOIN room_categories c ON c.id = p.category_id LEFT JOIN room_groups g ON g.id = c.group_id AND g.deleted_at IS NULL
    WHERE p.price_mode IS NOT NULL AND p.price_mode <> 'free' AND c.deleted_at IS NULL
    ORDER BY 1`;
  return rows.map((r) => r.department.trim());
}

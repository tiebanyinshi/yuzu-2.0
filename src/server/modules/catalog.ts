// 充值套餐与消费项目。停用而不删除，保证历史单据可追溯。
// 消费项目的「删除」（店主 2026-12-11）也不真删：停用并打上删除标记、从消费项目隐藏，能恢复（setDeleted）。
//
// 消费项目（Batch 2.3，店主 2026-10-27 #8）：同一项目可设「标准 / 专业 / 优选」多档价格（service_item_prices），
// 另有时长、仅限某一性别、力道、精油、热疗、「超人气」等属性，属性不影响计价。
// service_items.price 始终等于默认档（标准 → 专业 → 优选中第一个提供的）的价格，保存项目时一并维护。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CATEGORY_HOTKEYS, CLOCK_KINDS, defaultTier, isCareItem, PRICE_TIERS, sortTiers, STRENGTHS, tierPrice, type CategoryHotkeys, type PriceTier, type TierPrice } from '@shared/catalog';
import { MAX_PREP_MINUTES } from '@shared/clockroom';
import { saveRuleSetting } from '../lib/rule-settings';
import { settingRow } from '../lib/store-settings';
import { ctxOf } from '../lib/context';
import type { Catalog, RechargePlan, ServiceItem } from '@shared/types';
import type { Db, Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Deps } from '../lib/context';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { cents, idParam, parse, positiveCents } from '../lib/validate';
import { afterProductWrite } from './product-library-hook';
import { pricesColumn } from './pricing';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { dishPriceState, recordPriceChanges, recordStorePriceChange } from './dish-prices';
import { assertDraftComplete } from './dish-drafts';
import { assertNotPriceLinked } from './price-catalog/linked';
import { inferGroupDefaults, MAX_ITEM_ROOM_GROUP_NAME, MAX_ITEM_ROOM_GROUPS } from '@shared/item-room-groups';
import { lockGroups } from './item-room-groups';
import { MAX_STORE_PRICE_REASON } from '@shared/frontdesk-v8117';
import { formatYuan } from '@shared/money';
import { MAX_ITEM_ROOMS } from '@shared/room-waits';
import { skuCodesOf } from './product-sku-codes';
import { wakeGuestMassageCatalogWatchers } from './guest-massage-live';

const PlanInput = z.object({
  name: z.string().trim().min(1, '请填写套餐名称').max(32, '名称最多 32 个字'),
  payAmount: positiveCents('实收金额'),
  bonusAmount: cents('赠金'),
  /** 赠金有效期（天，店主 #2）；null 为长期有效；编辑时不带则保持原值 */
  bonusValidDays: z.number().int('赠金有效期按整天填写').min(1, '赠金有效期至少 1 天').max(3650, '赠金有效期最多 3650 天').nullable().optional(),
  note: z.string().trim().max(100).default(''),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});

const tierPriceInput = positiveCents('价格').nullable().optional();
const genderInput = z.enum(['male', 'female'], '性别限定应为男宾或女宾').nullable();
const durationInput = z.number().int().min(1, '时长至少 1 分钟').max(1440, '时长最多 1440 分钟').nullable();

/** 删除、恢复（CY2）：页面看到的这一行的版本 */
const DeleteInput = z.object({ rev: z.string().regex(/^\d{1,20}$/) });

const ItemInput = z
  .object({
    name: z.string().trim().min(1, '请填写项目名称').max(32, '名称最多 32 个字'),
    category: z.string().trim().max(MAX_ITEM_ROOM_GROUP_NAME, `分类最多 ${MAX_ITEM_ROOM_GROUP_NAME} 个字`).default(''),
    /** 唯一项目分类 ID（按摩及助浴项目，MC3） */
    roomGroupId: z.number().int().positive().nullable().optional(),
    /** 只有一个价格的写法：记为「标准」档 */
    price: positiveCents('价格').optional(),
    /** 各档价格；某一档不提供时为 null 或不填 */
    prices: z.object({ standard: tierPriceInput, professional: tierPriceInput, premium: tierPriceInput }).optional(),
    durationMinutes: durationInput.default(null),
    /** 钟型、准备分钟（12.08）：不带时新建为空、编辑时保持原值（旧页面不带这两项） */
    clockKind: z.enum(CLOCK_KINDS, '钟型应为单钟或双钟').nullable().optional(),
    prepMinutes: z.number().int('准备时长要写整数分钟').min(1, '准备时长至少 1 分钟').max(MAX_PREP_MINUTES, `准备时长最多 ${MAX_PREP_MINUTES} 分钟`).nullable().optional(),
    gender: genderInput.default(null),
    strength: z.enum(STRENGTHS, '力道应为轻柔、适中或强劲').nullable().default(null),
    essentialOil: z.boolean().default(false),
    heatTherapy: z.boolean().default(false),
    popular: z.boolean().default(false),
    /** 需要技师（v0.7.0）；不带时新建为否、编辑时保持原值（旧页面不带这一项） */
    technicianRequired: z.boolean().optional(),
    /** 不收服务费（3d-3，FJ26：开瓶费、赔偿费）：结账算服务费时不进基数；不带时新建为否、编辑时保持原值（旧页面、商品库导入不带这一项） */
    noServiceFee: z.boolean('不收服务费应为是或否').optional(),
    /** 项目编号（福田店 FT-02）：开单时输入编号直接带出项目；空串清掉；不带时保持原值（旧页面不带这一项）；对接了价目表的以价目表为准 */
    code: z
      .string()
      .trim()
      .max(12, '编号最多 12 个字符')
      .regex(/^[0-9A-Za-z-]*$/, '编号只能用字母、数字与「-」')
      .transform((v) => v.toUpperCase() || null)
      .optional(),
    note: z.string().trim().max(100, '说明最多 100 字').default(''),
    active: z.boolean().default(true),
    sortOrder: z.number().int().default(0),
    /** 可用房型、可用房间（1206-05）：两样都空 = 不限房；不带时新建为空、编辑时保持原值（旧页面不带这两项） */
    roomCategoryIds: z.array(z.number().int().positive()).max(MAX_ITEM_ROOMS, `可用房型最多 ${MAX_ITEM_ROOMS} 个`).optional(),
    roomSpaceIds: z.array(z.number().int().positive()).max(MAX_ITEM_ROOMS, `可用房间最多 ${MAX_ITEM_ROOMS} 间`).optional(),
  })
  .transform(({ price, prices, ...rest }) => ({
    ...rest,
    tiers: prices ? PRICE_TIERS.flatMap((tier) => (prices[tier] ? [{ tier, price: prices[tier]! }] : [])) : price !== undefined ? [{ tier: 'standard' as const, price }] : [],
  }))
  .refine((v) => v.tiers.length > 0, '请至少填写一档价格');
export type ItemData = z.output<typeof ItemInput>;

/** 只改项目的可用房型、房间（「房间 → 项目与房间」里单个项目的例外）：两样都空 = 跟分类（照房型能做的项目） */
const ItemRoomsInput = z.object({
  roomCategoryIds: z.array(z.number().int().positive()).max(MAX_ITEM_ROOMS, `可用房型最多 ${MAX_ITEM_ROOMS} 个`),
  roomSpaceIds: z.array(z.number().int().positive()).max(MAX_ITEM_ROOMS, `可用房间最多 ${MAX_ITEM_ROOMS} 间`),
});

const ITEM_COLUMNS = (db: Db, base = false) => db`
  i.id, i.name, i.category, i.price, i.duration_minutes, i.clock_kind, i.prep_minutes, i.gender, i.strength, i.essential_oil, i.heat_therapy, i.popular,
  i.technician_required, i.no_service_fee, i.room_category_ids, i.room_space_ids, i.massage_room_types, i.room_group_id::int AS room_group_id,
  g.name AS room_group, g.venue_scope AS room_group_venue_scope, g.sort_order AS room_group_sort_order, g.hotkey AS room_group_hotkey,
  g.guest_display_name AS room_group_guest_display_name, g.gift_eligible AS room_group_gift_eligible,
  i.note, i.active, i.sort_order, i.catalog_code, i.catalog_managed,
  i.dish_deleted_at IS NOT NULL AS deleted, (i.station_id IS NOT NULL AND NOT i.technician_required) AS dish, (extract(epoch FROM i.updated_at) * 1000000)::bigint::text AS rev,
  EXISTS (SELECT 1 FROM price_catalog_links l WHERE l.item_id = i.id AND l.store_id = ${DEFAULT_STORE_ID}) AS catalog_linked, ${pricesColumn(db, { base })} AS prices,
  CASE WHEN i.catalog_category_code IS NULL THEN NULL
       ELSE json_build_object('code', i.catalog_category_code, 'name', i.catalog_category_name, 'group', coalesce(i.catalog_group, ''), 'sort', coalesce(i.catalog_sort, 0)) END AS catalog_category`;

/** base：全公司的价目（后台维护价目表用）；不给时第二家店按本店价（前台挂账、点单用，8.0.22） */
export async function loadItems(db: Db, includeInactive = false, base = false): Promise<ServiceItem[]> {
  const rows = await db<ServiceItem[]>`
    SELECT ${ITEM_COLUMNS(db, base)} FROM service_items i
    LEFT JOIN item_room_groups g ON g.id = i.room_group_id
    ${includeInactive ? db`` : db`WHERE i.active`} ORDER BY i.active DESC, i.sort_order, i.id`;
  return rows.map((r) => ({ ...r, prices: sortTiers(r.prices), roomCategoryIds: (r.roomCategoryIds ?? []).map(Number), roomSpaceIds: (r.roomSpaceIds ?? []).map(Number) }));
}

export async function loadCatalog(db: Db, includeInactive = false, base = includeInactive): Promise<Catalog> {
  const plans = await db<RechargePlan[]>`
    SELECT id, name, pay_amount, bonus_amount, bonus_valid_days, note, active, sort_order FROM recharge_plans
    ${includeInactive ? db`` : db`WHERE active`} ORDER BY active DESC, sort_order, pay_amount, id`;
  // 商品库的 SKU 编码（店主 2026-12-11）：前台加项目按它也搜得到
  const skus = await skuCodesOf(db, 'service_item');
  const items = (await loadItems(db, includeInactive, base)).map((i) => ({ ...i, skuCode: skus.get(String(i.id)) ?? null }));
  return { plans, items, categoryKeys: await loadCategoryKeys(db) };
}

/** 为新建/编辑的技师项目解析或自动绑定唯一项目分类（MC3：需技师项目必绑 room_group_id，镜像 category = g.name） */
export async function resolveItemRoomGroup(tx: Tx, i: { category: string; roomGroupId?: number | null }, isTech: boolean): Promise<{ roomGroupId: number | null; category: string }> {
  if (!isTech) return { roomGroupId: null, category: i.category };
  if (i.roomGroupId !== undefined && i.roomGroupId !== null) {
    const [g] = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups WHERE id = ${i.roomGroupId} FOR SHARE`;
    if (!g) throw notFound('所选项目分类不存在，请刷新');
    return { roomGroupId: g.id, category: g.name };
  }
  const trimmed = i.category.trim().slice(0, MAX_ITEM_ROOM_GROUP_NAME) || '按摩';
  const [found] = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups WHERE name = ${trimmed} FOR SHARE`;
  if (found) return { roomGroupId: found.id, category: found.name };
  await lockGroups(tx);
  const [again] = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups WHERE name = ${trimmed}`;
  if (again) return { roomGroupId: again.id, category: again.name };
  const [cnt] = await tx<{ n: number; next: number }[]>`SELECT count(*)::int AS n, coalesce(max(sort_order), 0)::int + 1 AS next FROM item_room_groups`;
  if (cnt!.n >= MAX_ITEM_ROOM_GROUPS) {
    const [fallback] = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups ORDER BY sort_order, id LIMIT 1`;
    if (fallback) return { roomGroupId: fallback.id, category: fallback.name };
    throw badRequest(`项目分类已达上限（${MAX_ITEM_ROOM_GROUPS} 个），请先在「价目与套餐 → 项目分类」指定所属分类`);
  }
  const def = inferGroupDefaults(trimmed);
  const [created] = await tx<{ id: number; name: string }[]>`
    INSERT INTO item_room_groups (name, sort_order, venue_scope, guest_display_name, gift_eligible, product_category_code)
    VALUES (${trimmed}, ${cnt!.next}, ${def.venueScope}, ${def.guestDisplayName}, true, ${def.productCategoryCode})
    ON CONFLICT (name) DO NOTHING RETURNING id::int AS id, name`;
  if (created) return { roomGroupId: created.id, category: created.name };
  const [final] = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups WHERE name = ${trimmed}`;
  return final ? { roomGroupId: final.id, category: final.name } : { roomGroupId: null, category: trimmed };
}

/** 写入项目与各档价格（调用方开事务）；默认档价格同步写入 service_items.price */
export async function writeItem(tx: Tx, id: number | null, i: Omit<ItemData, 'tiers'> & { tiers: TierPrice[] }): Promise<number> {
  const price = tierPrice(i.tiers, defaultTier(i.tiers)!)!;
  let itemId = id;
  if (itemId === null) {
    const isTech = i.technicianRequired ?? isCareItem(i.category, i.name);
    const resolved = await resolveItemRoomGroup(tx, i, isTech);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO service_items (name, category, room_group_id, price, duration_minutes, clock_kind, prep_minutes, gender, strength, essential_oil, heat_therapy, popular,
                                 technician_required, note, active, sort_order, catalog_code, room_category_ids, room_space_ids, no_service_fee)
      VALUES (${i.name}, ${resolved.category}, ${resolved.roomGroupId}, ${price}, ${i.durationMinutes}, ${i.clockKind ?? null}, ${i.prepMinutes ?? null}, ${i.gender}, ${i.strength}, ${i.essentialOil},
              ${i.heatTherapy}, ${i.popular}, ${isTech}, ${i.note}, ${i.active}, ${i.sortOrder}, ${i.code ?? null},
              ${i.roomCategoryIds ?? []}::bigint[], ${i.roomSpaceIds ?? []}::bigint[], ${i.noServiceFee ?? false})
      RETURNING id`;
    itemId = row!.id;
  } else {
    const [cur] = await tx<{ technicianRequired: boolean; category: string; durationMinutes: number | null; roomGroupId: number | null }[]>`
      SELECT technician_required, category, duration_minutes, room_group_id::int AS room_group_id FROM service_items WHERE id = ${itemId}`;
    if (!cur) throw notFound('项目不存在');
    const nextTech = i.technicianRequired ?? cur.technicianRequired;
    let nextRoomGroupId = i.roomGroupId === undefined ? cur.roomGroupId : i.roomGroupId;
    let nextCategory = i.category;
    if (nextTech && ((i.roomGroupId !== undefined && i.roomGroupId !== null) || (i.active && nextRoomGroupId === null))) {
      const resolved = await resolveItemRoomGroup(tx, { category: i.category, roomGroupId: nextRoomGroupId }, true);
      nextRoomGroupId = resolved.roomGroupId;
      nextCategory = resolved.category;
    }
    // 保护已生效单据的历史提成与规格归属：技师项目变更分类、分类 ID 或时长前，先向 service_item_spec_history 追加只读旧快照
    if (cur.technicianRequired && (cur.category !== nextCategory || cur.durationMinutes !== i.durationMinutes || cur.roomGroupId !== nextRoomGroupId)) {
      await tx`
        INSERT INTO service_item_spec_history (item_id, category, duration_minutes, room_group_id, until_at)
        VALUES (${itemId}, ${cur.category}, ${cur.durationMinutes}, ${cur.roomGroupId}, now())`;
    }
    const rows = await tx`
      UPDATE service_items SET name = ${i.name}, category = ${nextCategory}, price = ${price}, duration_minutes = ${i.durationMinutes},
             room_group_id = ${nextRoomGroupId},
             gender = ${i.gender}, strength = ${i.strength}, essential_oil = ${i.essentialOil}, heat_therapy = ${i.heatTherapy},
             popular = ${i.popular}, ${i.technicianRequired === undefined ? tx`` : tx`technician_required = ${i.technicianRequired},`}
             ${i.code === undefined ? tx`` : tx`catalog_code = ${i.code},`}
             ${i.clockKind === undefined ? tx`` : tx`clock_kind = ${i.clockKind},`}
             ${i.prepMinutes === undefined ? tx`` : tx`prep_minutes = ${i.prepMinutes},`}
             ${i.roomCategoryIds === undefined ? tx`` : tx`room_category_ids = ${i.roomCategoryIds}::bigint[],`}
             ${i.roomSpaceIds === undefined ? tx`` : tx`room_space_ids = ${i.roomSpaceIds}::bigint[],`}
             ${i.noServiceFee === undefined ? tx`` : tx`no_service_fee = ${i.noServiceFee},`}
             note = ${i.note}, active = ${i.active}, sort_order = ${i.sortOrder}, updated_at = now()
      WHERE id = ${itemId} RETURNING id`;
    if (rows.length === 0) throw notFound('项目不存在');
    await tx`DELETE FROM service_item_prices WHERE item_id = ${itemId}`;
  }
  await tx`
    INSERT INTO service_item_prices (item_id, tier, price)
    SELECT ${itemId}, unnest(${i.tiers.map((t) => t.tier)}::text[]), unnest(${i.tiers.map((t) => t.price)}::bigint[])`;
  wakeGuestMassageCatalogWatchers();
  return itemId;
}

/** 新建一个消费项目（后台价目的「新增」、商品库导入共用，调用方开事务）：编号不重、可用房间是本店的，写审计。返回新项目的编号 */
export async function createItemTx(tx: Tx, i: ItemData, by: { staffId: number; ip?: string }): Promise<number> {
  await assertCodeFree(tx, i.code, null, i.active);
  await assertItemRooms(tx, i, null);
  const id = await writeItem(tx, null, i);
  await writeAudit(tx, { staffId: by.staffId, action: 'item_saved', targetType: 'item', targetId: id, detail: i, ip: by.ip });
  return id;
}

/**
 * 改一个消费项目（后台价目的保存、商品库导入共用，调用方开事务；reason 是菜品改价记录里的原因）。
 * 锁：这个项目一行（FOR UPDATE；商品库导入已经按编号升序先锁好，这里再锁一次不用等）→ 查对接 → 写项目与各档价格 → 改价记录、审计。
 */
export async function updateItemTx(tx: Tx, id: number, i: ItemData, by: { staffId: number; ip?: string; reason: string }): Promise<void> {
  // 严格锁序（docs/LOCKING.md）：可能补建/读取 item_room_groups 时，先取项目分类咨询锁再锁 service_items，绝不反向等待
  if (i.active && (i.technicianRequired !== false || (i.roomGroupId !== undefined && i.roomGroupId !== null))) await lockGroups(tx);
  await tx`SELECT id FROM service_items WHERE id = ${id} FOR UPDATE`;
  // 价目表第四批：对接了「全品类价目表」的项目改价拒绝（别的字段照常能改）
  const [cur] = await tx<{ prices: TierPrice[]; name: string; category: string; roomGroupId: number | null; durationMinutes: number | null; gender: string | null; catalogCode: string | null }[]>`
    SELECT ${pricesColumn(tx, { base: true })} AS prices, i.name, i.category, i.room_group_id::int AS room_group_id, i.duration_minutes, i.gender, i.catalog_code FROM service_items i WHERE i.id = ${id}`;
  // FT-02：编号对接了价目表的以价目表为准
  if (cur && i.code !== undefined && (i.code ?? null) !== (cur.catalogCode ?? null)) {
    await assertNotPriceLinked(tx, [id], { what: '编号', managedOnly: true });
  }
  await assertCodeFree(tx, i.code === undefined ? cur?.catalogCode : i.code, id, i.active);
  await assertItemRooms(tx, i, id);
  if (cur && !samePrices(cur.prices, i.tiers)) await assertNotPriceLinked(tx, [id]);
  // 8.1.34：对接了的项目，名称、分类、时长、性别限定也以价目表为准（力道、精油、说明、排序、停用照常能改）
  if (
    cur &&
    (cur.name !== i.name || cur.category !== i.category || (i.roomGroupId !== undefined && i.roomGroupId !== cur.roomGroupId) || cur.durationMinutes !== i.durationMinutes || cur.gender !== i.gender)
  ) {
    await assertNotPriceLinked(tx, [id], { what: '名称、分类、时长与性别限定', managedOnly: true });
  }
  // 菜品的改价进改价记录（8.1.15 菜品管理）：这道是菜品、价格有变化的，每一档记一条
  const before = await dishPriceState(tx, id);
  await writeItem(tx, id, i);
  // 2026-12-11：导入的菜品草稿补齐以前不能上架（在这里改价、上架也一样）
  if (i.active) await assertDraftComplete(tx, id);
  if (before) await recordPriceChanges(tx, { itemId: id, itemName: before.name, before: before.prices, after: i.tiers, reason: by.reason, source: 'catalog', staffId: by.staffId });
  await writeAudit(tx, { staffId: by.staffId, action: 'item_saved', targetType: 'item', targetId: id, detail: i, ip: by.ip });
}

/**
 * 可用房型、可用房间（1206-05）：房型要是本店在用的、房间要是本店在用的空间，去重。项目是全公司的、房型与房间按店分：
 * 页面只列本店的，保存时别的店勾的照旧留着（多门店时互不覆盖）。改 i 里的两个数组（调用方接着写库）
 */
async function assertItemRooms(tx: Tx, i: { roomCategoryIds?: number[]; roomSpaceIds?: number[] }, itemId: number | null) {
  const store = currentStoreId();
  const [cur] = itemId === null ? [] : await tx<{ roomCategoryIds: number[]; roomSpaceIds: number[] }[]>`SELECT room_category_ids, room_space_ids FROM service_items WHERE id = ${itemId}`;
  if (i.roomCategoryIds) {
    const ids = [...new Set(i.roomCategoryIds)];
    const found = ids.length ? await tx<{ id: number }[]>`SELECT id FROM room_categories WHERE id IN ${tx(ids)} AND active AND store_id = ${store}` : [];
    if (found.length !== ids.length) throw badRequest('可用房型里有已经停用或删掉的房型，请刷新页面后重新勾选', { field: 'roomCategoryIds' });
    const old = (cur?.roomCategoryIds ?? []).map(Number);
    const others = old.length ? await tx<{ id: number }[]>`SELECT id FROM room_categories WHERE id IN ${tx(old)} AND store_id <> ${store}` : [];
    i.roomCategoryIds = [...others.map((r) => Number(r.id)), ...ids];
  }
  if (i.roomSpaceIds) {
    const ids = [...new Set(i.roomSpaceIds)];
    const found = ids.length ? await tx<{ id: number }[]>`SELECT id FROM spaces WHERE id IN ${tx(ids)} AND active AND store_id = ${store}` : [];
    if (found.length !== ids.length) throw badRequest('可用房间里有已经停用或不在本店的房间，请刷新页面后重新勾选', { field: 'roomSpaceIds' });
    const old = (cur?.roomSpaceIds ?? []).map(Number);
    const others = old.length ? await tx<{ id: number }[]>`SELECT id FROM spaces WHERE id IN ${tx(old)} AND store_id <> ${store}` : [];
    i.roomSpaceIds = [...others.map((r) => Number(r.id)), ...ids];
  }
}

/**
 * 编号不能与别的在用项目重复（FT-02：输入编号要能唯一带出一个项目）；停用的不算。
 * 并发两个人同时设同一个编号的极少，这里不加锁（重复了前台搜编号会列出两个，照样能点选）
 */
async function assertCodeFree(tx: Tx, code: string | null | undefined, selfId: number | null, active: boolean) {
  if (!code || !active) return;
  const [dup] = await tx<{ name: string }[]>`
    SELECT name FROM service_items WHERE active AND upper(catalog_code) = ${code} ${selfId === null ? tx`` : tx`AND id <> ${selfId}`} LIMIT 1`;
  if (dup) throw conflict('ITEM_CODE_TAKEN', `编号 ${code} 已经给了「${dup.name}」，换一个编号`);
}

const samePrices = (a: TierPrice[], b: TierPrice[]) => a.length === b.length && sortTiers(a).every((p, k) => p.tier === sortTiers(b)[k]!.tier && p.price === sortTiers(b)[k]!.price);

/** 分类的数字快捷键（12.08 第 3 批，全公司一份）：分类名 → '1'–'9'，一个数字只给一个分类；空 = 按分类先后 1–9 */
const CategoryKeysInput = z
  .record(z.string().trim().min(1).max(16, '分类最多 16 个字'), z.enum(CATEGORY_HOTKEYS, '快捷键是 1–9 的一个数字'))
  .refine((v) => Object.keys(v).length <= CATEGORY_HOTKEYS.length, '最多设 9 个分类')
  .refine((v) => new Set(Object.values(v)).size === Object.values(v).length, '一个数字只能给一个分类');
export async function loadCategoryKeys(db: Db): Promise<CategoryHotkeys> {
  const [stored, groups] = await Promise.all([
    settingRow<CategoryHotkeys>(db, 'item_category_keys'),
    db<{ name: string; hotkey: string }[]>`SELECT name, hotkey FROM item_room_groups WHERE hotkey IS NOT NULL ORDER BY sort_order, id`,
  ]);
  const out: CategoryHotkeys = { ...stored?.value };
  for (const g of groups) out[g.name] = g.hotkey;
  return out;
}

export function registerCatalogRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  /** 商品库先跟上再回整份价目：新项目的编码当场就在里面 */
  const saved = async (req: FastifyRequest, what: string) => {
    await afterProductWrite(deps, ctxOf(req), what);
    return loadCatalog(sql, true);
  };
  app.put('/api/admin/catalog/category-keys', { preHandler: guard('catalog.manage') }, async (req) => ({
    categoryKeys: await saveRuleSetting(sql, 'item_category_keys', loadCategoryKeys, () => parse(CategoryKeysInput, req.body ?? {}), ctxOf(req)),
  }));

  // 价目（充值套餐、项目与价格档）：会员与收银的岗位；钟房、泡池派钟要按价目挂账（店主 2026-12-16 男宾部、女宾部用泡池，
  // 娱乐部的钟房同样没有「查找与查看会员」），有「钟房派钟」或「泡池」的也给
  app.get('/api/catalog', { preHandler: guardAny('member.read', 'technician.dispatch', 'technician.pool') }, async (req) => {
    const all = (req.query as { all?: string }).all === '1';
    return loadCatalog(sql, all);
  });

  app.post('/api/plans', { preHandler: guard('catalog.manage') }, async (req) => {
    const p = parse(PlanInput, req.body);
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO recharge_plans (name, pay_amount, bonus_amount, bonus_valid_days, note, active, sort_order)
      VALUES (${p.name}, ${p.payAmount}, ${p.bonusAmount}, ${p.bonusValidDays ?? null}, ${p.note}, ${p.active}, ${p.sortOrder}) RETURNING id`;
    await writeAudit(sql, { staffId: req.actor.id, action: 'plan_saved', targetType: 'plan', targetId: row!.id, detail: p, ip: req.ip });
    return saved(req, '新建充值套餐');
  });

  app.put('/api/plans/:id', { preHandler: guard('catalog.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const p = parse(PlanInput, req.body);
    const rows = await sql`
      UPDATE recharge_plans SET name = ${p.name}, pay_amount = ${p.payAmount}, bonus_amount = ${p.bonusAmount},
             ${p.bonusValidDays === undefined ? sql`` : sql`bonus_valid_days = ${p.bonusValidDays},`}
             note = ${p.note}, active = ${p.active}, sort_order = ${p.sortOrder}, updated_at = now()
      WHERE id = ${id} RETURNING id`;
    if (rows.length === 0) throw notFound('套餐不存在');
    await writeAudit(sql, { staffId: req.actor.id, action: 'plan_saved', targetType: 'plan', targetId: id, detail: p, ip: req.ip });
    return saved(req, '改充值套餐');
  });

  app.post('/api/items', { preHandler: guard('catalog.manage') }, async (req) => {
    const i = parse(ItemInput, req.body);
    await sql.begin(async (tx) => createItemTx(tx, i, { staffId: req.actor.id, ip: req.ip }));
    return saved(req, '新建消费项目');
  });

  app.put('/api/items/:id', { preHandler: guard('catalog.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const i = parse(ItemInput, req.body);
    await sql.begin(async (tx) => {
      await assertNotDish(tx, id);
      await updateItemTx(tx, id, i, { staffId: req.actor.id, ip: req.ip, reason: '在后台价目里修改' });
    });
    return saved(req, '改消费项目');
  });

  /**
   * 店主 2026-12-15（FJ24，docs/ROOM_BILLING_1215.md 第 5 节）：项目的可用房型、房间（单个项目的例外）改到「房间 → 项目与房间」里配，
   * 只改这两列、别的字段不带也不动。锁：这个项目一行（FOR UPDATE，与保存同一个顺序）→ 核对房型、房间是本店在用的 → 写这两列、审计
   */
  app.put('/api/items/:id/rooms', { preHandler: guard('catalog.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    const rooms = parse(ItemRoomsInput, req.body);
    await sql.begin(async (tx) => {
      const [cur] = await tx<{ name: string; technicianRequired: boolean; venueScope: string | null }[]>`
        SELECT i.name, i.technician_required, g.venue_scope
        FROM service_items i LEFT JOIN item_room_groups g ON g.id = i.room_group_id
        WHERE i.id = ${id} FOR UPDATE OF i`;
      if (!cur) throw notFound('项目不存在，请刷新');
      if (!cur.technicianRequired) throw unprocessable('ITEM_NO_ROOMS', `「${cur.name}」不要技师，不用配能在哪些房间做`);
      if (cur.venueScope && cur.venueScope !== 'room' && (rooms.roomCategoryIds.length > 0 || rooms.roomSpaceIds.length > 0)) {
        throw unprocessable('ITEM_VENUE_BATH_ONLY', `「${cur.name}」是仅浴区项目，不能配置到房间`);
      }
      await assertItemRooms(tx, rooms, id);
      await tx`UPDATE service_items SET room_category_ids = ${rooms.roomCategoryIds}::bigint[], room_space_ids = ${rooms.roomSpaceIds}::bigint[], updated_at = now() WHERE id = ${id}`;
      await writeAudit(tx, { staffId: req.actor.id, action: 'item_saved', targetType: 'item', targetId: id, detail: { name: cur.name, ...rooms }, ip: req.ip });
    });
    return loadCatalog(sql, true);
  });

  /**
   * 菜品理顺第 3b 批（店主 2026-12-13 LS1、LS13，docs/DISH_UNIFY.md 第 5 节）：菜（挂了出品档口、不要技师的）只在「餐饮 → 菜品管理」改，
   * 消费项目的保存、删除、恢复拒绝。先锁这一行（与保存同一把锁，保存里再锁一次不用等），锁住以后再看是不是菜
   */
  const assertNotDish = async (tx: Tx, id: number) => {
    const [r] = await tx<{ name: string; dish: boolean }[]>`
      SELECT name, station_id IS NOT NULL AND NOT technician_required AS dish FROM service_items WHERE id = ${id} FOR UPDATE`;
    if (r?.dish) throw unprocessable('ITEM_IS_DISH', `「${r.name}」是菜，在「餐饮 → 菜品管理」里改：改价、改名、上下架、删除都在那里`);
  };

  // 删除、恢复（店主 2026-12-11《餐饮后台管理需求汇总》第 1 条，PENDING_DECISIONS CY2、CY3）：与菜品管理的删除同一个标记
  // （迁移 196 的 dish_deleted_at：删了的一定是停用的，从哪里重新启用都自动清掉）。项目不真删，以前的单据、报表照旧；
  // 恢复后仍是停用。对接了全品类价目表的不在这里删（PRICE_LINKED，在价目表里停用）。本来就是这个样子的不动（再点一次不会多记一条）；
  // 不是的要带页面看到的版本（rev），别人先改过（恢复、启用、保存）就拒绝（VERSION_CONFLICT）：晚到的旧请求不会把别人刚改的又改回去。
  // 锁：这个项目一行（FOR UPDATE，与上面的保存同一个顺序）→ 查对接 → 改这一行、写审计
  const setDeleted = async (req: FastifyRequest, deleted: boolean) => {
    const { id } = parse(idParam, req.params);
    const { rev } = parse(DeleteInput, req.body ?? {});
    await sql.begin(async (tx) => {
      const [cur] = await tx<{ name: string; active: boolean; deleted: boolean; rev: string }[]>`
        SELECT name, active, dish_deleted_at IS NOT NULL AS deleted, (extract(epoch FROM updated_at) * 1000000)::bigint::text AS rev
        FROM service_items WHERE id = ${id} FOR UPDATE`;
      if (!cur) throw notFound('项目不存在');
      await assertNotDish(tx, id);
      if (cur.deleted === deleted) return;
      if (cur.rev !== rev) throw conflict('VERSION_CONFLICT', `「${cur.name}」刚被别人改过，刷新后看一下现在的样子再操作`);
      if (deleted) {
        await assertNotPriceLinked(tx, [id], { what: '删除' });
        await tx`
          UPDATE service_items SET active = false, dish_deleted_at = clock_timestamp(), dish_deleted_by = ${req.actor.id}, updated_at = clock_timestamp() WHERE id = ${id}`;
      } else {
        await tx`UPDATE service_items SET dish_deleted_at = NULL, dish_deleted_by = NULL, updated_at = clock_timestamp() WHERE id = ${id}`;
      }
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: deleted ? 'item_deleted' : 'item_restored',
        targetType: 'item',
        targetId: id,
        detail: { name: cur.name, wasActive: cur.active },
        ip: req.ip,
      });
    });
    wakeGuestMassageCatalogWatchers();
    return saved(req, deleted ? '删除消费项目' : '恢复消费项目');
  };
  app.post('/api/items/:id/delete', { preHandler: guard('catalog.manage') }, (req) => setDeleted(req, true));
  app.post('/api/items/:id/restore', { preHandler: guard('catalog.manage') }, (req) => setDeleted(req, false));

  // 本店价（8.0.22，价目按店覆盖）：第二家店里打开时，每个项目每一档的全公司价与本店价；本店不用
  app.get('/api/admin/catalog/store-prices', { preHandler: guard('catalog.manage') }, async () => {
    const storeId = currentStoreId();
    if (storeId === DEFAULT_STORE_ID) throw badRequest('本店用全公司的价目表；本店价在第二家店里设');
    return sql<{ itemId: number; name: string; category: string; active: boolean; technicianRequired: boolean; tier: PriceTier; price: number; storePrice: number | null }[]>`
      SELECT i.id AS item_id, i.name, i.category, i.active, i.technician_required, p.tier, p.price, sp.price AS store_price
      FROM service_items i JOIN service_item_prices p ON p.item_id = i.id
      LEFT JOIN service_item_store_prices sp ON sp.item_id = i.id AND sp.tier = p.tier AND sp.store_id = ${storeId}
      ORDER BY i.active DESC, i.sort_order, i.id, p.tier`.then((rows) =>
      rows.map((r) => ({ ...r, itemId: Number(r.itemId), price: Number(r.price), storePrice: r.storePrice === null ? null : Number(r.storePrice) })),
    );
  });

  // 改本店价（8.1.17 BW-11，docs/FRONTDESK_V8117.md 第 6 节）：权限照旧，另要写原因（与菜品改价一样）；菜品的改价写进改价记录（门店、改前改后、谁、原因）。
  // 锁：这个价目项目一行（FOR NO KEY UPDATE，与菜品维护、后台价目同一批行）→ 本店价一行 → 改价记录，在锁里读改前的本店价与全公司价。
  // 改成的价与现在一样的什么都不做（照样回 ok：上一次的回复丢了再点一次不会多记一条）；带了打开时看到的价（expected）而别人刚改过的拒绝
  app.put('/api/admin/catalog/store-prices', { preHandler: guard('catalog.manage') }, async (req) => {
    const storeId = currentStoreId();
    if (storeId === DEFAULT_STORE_ID) throw badRequest('本店用全公司的价目表；本店价在第二家店里设');
    const input = parse(
      z.object({
        itemId: z.number().int().positive(),
        tier: z.enum(['standard', 'professional', 'premium']),
        // null：取消本店价，按全公司的
        price: z.number().int().positive().max(100_000_000).nullable(),
        // 打开时看到的本店价（null = 同全公司）；不带不核对
        expected: z.number().int().positive().nullable().optional(),
        reason: z.string('请填写改价的原因').trim().min(2, '请填写改价的原因（至少 2 个字）').max(MAX_STORE_PRICE_REASON, `原因最多 ${MAX_STORE_PRICE_REASON} 字`),
      }),
      req.body,
    );
    return sql.begin(async (tx) => {
      const [item] = await tx<{ name: string }[]>`SELECT name FROM service_items WHERE id = ${input.itemId} FOR NO KEY UPDATE`;
      const [p] = await tx<{ price: number }[]>`SELECT price FROM service_item_prices WHERE item_id = ${input.itemId} AND tier = ${input.tier}`;
      if (!item || !p) throw notFound('这个项目没有这一档价格');
      const [cur] = await tx<{ price: number }[]>`
        SELECT price FROM service_item_store_prices WHERE store_id = ${storeId} AND item_id = ${input.itemId} AND tier = ${input.tier} FOR UPDATE`;
      const before = cur ? Number(cur.price) : null;
      if (before === input.price) return { ok: true, changed: false };
      await assertNotPriceLinked(tx, [input.itemId], { storeId });
      if (input.expected !== undefined && input.expected !== before) {
        throw conflict('STORE_PRICE_STALE', `「${item.name}」的本店价刚刚被改过（现在是${before === null ? '同全公司' : ` ${formatYuan(before)}`}），请刷新后再改`);
      }
      if (input.price === null) await tx`DELETE FROM service_item_store_prices WHERE store_id = ${storeId} AND item_id = ${input.itemId} AND tier = ${input.tier}`;
      else
        await tx`
          INSERT INTO service_item_store_prices (store_id, item_id, tier, price, updated_by) VALUES (${storeId}, ${input.itemId}, ${input.tier}, ${input.price}, ${req.actor.id})
          ON CONFLICT (store_id, item_id, tier) DO UPDATE SET price = EXCLUDED.price, updated_by = EXCLUDED.updated_by, updated_at = now()`;
      const recorded = await recordStorePriceChange(tx, {
        storeId,
        itemId: input.itemId,
        itemName: item.name,
        tier: input.tier,
        oldPrice: before,
        newPrice: input.price,
        basePrice: Number(p.price),
        reason: input.reason,
        staffId: req.actor.id,
      });
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'store_price_changed',
        targetType: 'item',
        targetId: input.itemId,
        detail: { name: item.name, tier: input.tier, before, after: input.price, basePrice: Number(p.price), reason: input.reason, dish: recorded },
        ip: req.ip,
      });
      wakeGuestMassageCatalogWatchers();
      return { ok: true, changed: true };
    });
  });
}

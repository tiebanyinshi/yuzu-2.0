// 唯一按摩及助浴项目分类主表（店主 2026-12-31 统一收口 MC1–MC5，设计见 docs/MASSAGE_CATEGORY_UNIFICATION.md，迁移 1022 / 1194–1195）：
//   · 全公司维护唯一一套「项目分类」（item_room_groups），以 id 为主键；下游（房间矩阵、对客双 APK、各店按分钟提成、券适用分类、
//     前台点单 Tab 与快捷键、按摩礼遇、商品库归类）一律按 id 关联，改名零断链；
//   · 改名或项目换分类时，同事务向 service_item_spec_history 追加快照并自动刷新 service_items.category / catalog_category_name / catalog_sort 只读镜像列，
//     同时刷新生效/草稿价目表对应条目的 section 与对接键，零侵入兼容小程序线、预约、旧报表与加钟规则；
//   · 场所属性三档隔离（MC2）：room 房厅可排房 / pool_bath 泡池助浴 / bath_care 浴区护理；仅 room 进「项目与房间」矩阵和房态；
//
// 加锁顺序（docs/LOCKING.md「按摩项目分类」与设计稿第 5 节）：
//   pg_advisory_xact_lock(hashtext('item_room_groups')) → item_room_groups 行（id 升序 FOR UPDATE / 归类 FOR SHARE）
//   → 涉及的 service_items 行（id 升序 FOR UPDATE，写 spec_history 与只读镜像列）
//   →（仅删除空分类或把分类从 room 改为浴区需清理各店矩阵残余时）lockSettings → settings / store_settings FOR UPDATE。
//   分类改名不再锁 settings / store_settings！

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CATEGORY_HOTKEYS } from '@shared/catalog';
import { GUEST_MASSAGE_CONFIG_KEY } from '@shared/guest-massage';
import {
  inferGroupDefaults,
  ITEM_VENUE_SCOPES,
  listsMention,
  listsMentionId,
  MAX_ITEM_ROOM_GROUP_ASSIGN,
  MAX_ITEM_ROOM_GROUP_NAME,
  MAX_ITEM_ROOM_GROUPS,
  PRODUCT_MASSAGE_CODE_PATTERN,
  removeIdFromCategoryLists,
  renameInCategoryLists,
  type ItemRoomGroup,
  type ItemRoomGroupItem,
  type ItemRoomGroupOption,
  type ItemRoomGroupsAdmin,
  type ItemVenueScope,
} from '@shared/item-room-groups';
import { priceCategoryOf, priceNameKey, type PriceCatalogEntry } from '@shared/price-catalog';
import { ROOM_CENTER_RULES_KEY } from '@shared/room-center-rules';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { wakeGuestMassageCatalogWatchers } from './guest-massage-live';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { lockSettings } from '../lib/rule-settings';
import { DEFAULT_STORE_ID, runInStore } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { entriesOf, lockStoreCatalog, usageItemIds } from './price-catalog';
import { productWrite } from './product-library-hook';

/** 项目分类的保存（加、改、排序、删除、归类）串行：全公司一把 */
export const lockGroups = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtext('item_room_groups'))`;

const GroupName = z.string('请填写项目分类名称').trim().min(1, '请填写项目分类名称').max(MAX_ITEM_ROOM_GROUP_NAME, `项目分类名称最多 ${MAX_ITEM_ROOM_GROUP_NAME} 个字`);
const GuestDisplayName = z
  .string()
  .trim()
  .max(MAX_ITEM_ROOM_GROUP_NAME, `对客展示名最多 ${MAX_ITEM_ROOM_GROUP_NAME} 个字`)
  .transform((v) => v || null)
  .nullable();
const HotkeyField = z
  .string()
  .trim()
  .transform((v) => v || null)
  .nullable()
  .refine((v) => v === null || (CATEGORY_HOTKEYS as readonly string[]).includes(v), '快捷键只能是 1–9 的数字');
const ProductCodeField = z.string().trim().regex(PRODUCT_MASSAGE_CODE_PATTERN, '商品库康美类目编码格式应为 AM-01–AM-99');

const AddInput = z.object({
  name: GroupName,
  venueScope: z.enum(ITEM_VENUE_SCOPES, '请选择场所属性').optional(),
  guestDisplayName: GuestDisplayName.optional(),
  giftEligible: z.boolean().optional(),
  hotkey: HotkeyField.optional(),
  productCategoryCode: ProductCodeField.optional(),
});

const UpdateInput = z.object({
  name: GroupName,
  /** 改名时带页面上看到的原名（乐观防并发；仅改元数据不改名时可省略） */
  from: z.string().trim().min(1).optional(),
  venueScope: z.enum(ITEM_VENUE_SCOPES, '请选择场所属性').optional(),
  guestDisplayName: GuestDisplayName.optional(),
  giftEligible: z.boolean().optional(),
  hotkey: HotkeyField.optional(),
  productCategoryCode: ProductCodeField.optional(),
});

const OrderInput = z.object({ ids: z.array(z.number().int().positive()).min(1, '没有要排的项目分类').max(MAX_ITEM_ROOM_GROUPS) });

const AssignInput = z.object({
  itemIds: z
    .array(z.number().int().positive())
    .min(1, '请选择项目')
    .max(MAX_ITEM_ROOM_GROUP_ASSIGN, `一次最多改 ${MAX_ITEM_ROOM_GROUP_ASSIGN} 个项目`)
    .transform((ids) => [...new Set(ids)]),
  /** 归属的唯一项目分类 ID（MC3：在用技师项目必归属一个分类） */
  groupId: z.number('请选择项目分类').int().positive('项目分类不正确'),
});

const StopOutsideInput = z.object({
  itemIds: z
    .array(z.number().int().positive())
    .min(1, '请选择要停用的项目')
    .max(MAX_ITEM_ROOM_GROUP_ASSIGN, `一次最多停用 ${MAX_ITEM_ROOM_GROUP_ASSIGN} 个项目`)
    .transform((ids) => [...new Set(ids)]),
});

interface PriceList {
  id: number;
  title: string;
  byItem: Map<number, PriceCatalogEntry>;
}

async function priceListOf(db: Db): Promise<PriceList | null> {
  const [set] = await db<{ id: number; title: string }[]>`SELECT id::int AS id, title FROM price_catalog_sets WHERE store_id = ${DEFAULT_STORE_ID} AND status = 'active'`;
  if (!set) return null;
  const entries = new Map((await entriesOf(db, set.id)).filter((e) => e.sheet === 'massage' && e.active).map((e) => [priceNameKey(e), e]));
  const links = await db<{ entryKey: string; itemId: number }[]>`SELECT entry_key, item_id::int AS item_id FROM price_catalog_links WHERE store_id = ${DEFAULT_STORE_ID}`;
  const byItem = new Map<number, PriceCatalogEntry>();
  for (const l of links) {
    const e = entries.get(l.entryKey);
    if (e) byItem.set(l.itemId, e);
  }
  return { id: set.id, title: set.title, byItem };
}

/** 唯一项目分类精简列表（供房间矩阵、对客双 APK、提成、券、价目表共用） */
export async function itemRoomGroupOptions(db: Db, opts: { onlyRoom?: boolean } = {}): Promise<ItemRoomGroupOption[]> {
  return db<ItemRoomGroupOption[]>`
    SELECT id::int AS id, name, sort_order, venue_scope, guest_display_name, gift_eligible, hotkey, product_category_code
    FROM item_room_groups
    ${opts.onlyRoom ? db`WHERE venue_scope = 'room'` : db``}
    ORDER BY sort_order, id`;
}

/**
 * 后台「价目与套餐 → 项目分类」主数据：唯一项目分类（含全部扩展字段）与在用、要技师、没删的项目。
 */
export async function itemRoomGroupsAdmin(db: Db): Promise<ItemRoomGroupsAdmin> {
  const groups = await db<ItemRoomGroup[]>`
    SELECT g.id::int AS id, g.name, g.sort_order, g.venue_scope, g.guest_display_name, g.gift_eligible, g.hotkey, g.product_category_code,
      (SELECT count(*)::int FROM service_items i WHERE i.room_group_id = g.id AND i.active AND i.technician_required AND i.dish_deleted_at IS NULL) AS items
    FROM item_room_groups g ORDER BY g.sort_order, g.id`;
  const rows = await db<{ id: number; name: string; category: string; groupId: number | null; section: string | null }[]>`
    SELECT i.id::int AS id, i.name, btrim(i.category) AS category, i.room_group_id::int AS group_id,
      coalesce(g.name, CASE WHEN i.catalog_category_code LIKE 'massage.%' THEN i.catalog_category_name END) AS section
    FROM service_items i
    LEFT JOIN item_room_groups g ON g.id = i.room_group_id
    WHERE i.active AND i.technician_required AND i.dish_deleted_at IS NULL
    ORDER BY coalesce(g.sort_order, 9999), coalesce(i.catalog_sort, i.sort_order), i.sort_order, i.id`;
  const list = await priceListOf(db);
  if (!list) return { groups, items: rows.map((r) => ({ ...r, entryName: null })), priceList: null, outside: [] };
  const items: ItemRoomGroupItem[] = [];
  const out: (typeof rows)[number][] = [];
  for (const r of rows) {
    const e = list.byItem.get(r.id);
    if (e) items.push({ ...r, section: r.section || e.section, entryName: e.name });
    else out.push(r);
  }
  const kept = await usageItemIds(db);
  const sold = out.length
    ? new Map(
        (
          await db<{ itemId: number; at: Date }[]>`
            SELECT item_id::int AS item_id, max(posted_at) AS at FROM bill_lines WHERE item_id = ANY(${out.map((r) => r.id)}::bigint[]) GROUP BY item_id`
        ).map((x) => [x.itemId, new Date(x.at).toISOString()]),
      )
    : new Map<number, string>();
  return {
    groups,
    items,
    priceList: { id: list.id, title: list.title },
    outside: out.map((r) => ({ id: r.id, name: r.name, category: r.category, groupId: r.groupId, lastSoldAt: sold.get(r.id) ?? null, kept: kept.has(r.id) })),
  };
}

type StoredRules = { storeId: number | null; value: unknown };

const listsOf = (raw: unknown): Record<string, string[]> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
  return out;
};

const idListsOf = (raw: unknown): Record<string, number[]> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) out[k] = v.map(Number).filter((x) => Number.isInteger(x) && x > 0);
  }
  return out;
};

/**
 * 仅删除空分类或将分类改为非 room（浴区）时，清理各店房态中心规则与对客按摩配置中该分类 ID / 旧名残余（调用方已持 lockGroups 与项目行）。
 * 分类改名绝不调此函数（改名零锁 settings / store_settings）！
 */
async function removeGroupFromStoreConfigs(tx: Tx, groupId: number, groupName: string, staffId: number): Promise<number> {
  await lockSettings(tx);
  const rows = [
    ...(await tx<StoredRules[]>`SELECT NULL::bigint AS store_id, value FROM settings WHERE key = ${ROOM_CENTER_RULES_KEY} FOR UPDATE`),
    ...(await tx<StoredRules[]>`SELECT store_id, value FROM store_settings WHERE key = ${ROOM_CENTER_RULES_KEY} ORDER BY store_id FOR UPDATE`),
  ];
  let stores = 0;
  for (const row of rows) {
    const v = row.value;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    const allowedIds = idListsOf(rec.itemCategoryIds);
    const prefIds = idListsOf(rec.itemPreferredIds);
    const allowedNames = listsOf(rec.itemCategories);
    const prefNames = listsOf(rec.itemPreferred);
    const hit = listsMentionId(allowedIds, groupId) || listsMentionId(prefIds, groupId) || listsMention(allowedNames, groupName) || listsMention(prefNames, groupName);
    if (!hit) continue;
    const nextAllowedIds = removeIdFromCategoryLists(allowedIds, groupId);
    const nextPrefIds = Object.fromEntries(Object.entries(removeIdFromCategoryLists(prefIds, groupId)).filter(([, l]) => l.length > 0));
    const nextAllowedNames = renameInCategoryLists(allowedNames, groupName, null);
    const nextPrefNames = Object.fromEntries(Object.entries(renameInCategoryLists(prefNames, groupName, null)).filter(([, l]) => l.length > 0));
    const next = { ...rec, itemCategoryIds: nextAllowedIds, itemPreferredIds: nextPrefIds, itemCategories: nextAllowedNames, itemPreferred: nextPrefNames };
    if (row.storeId === null) {
      await tx`UPDATE settings SET value = ${tx.json(next as never)}, updated_at = now(), updated_by = ${staffId} WHERE key = ${ROOM_CENTER_RULES_KEY}`;
    } else {
      await tx`UPDATE store_settings SET value = ${tx.json(next as never)}, updated_at = now(), updated_by = ${staffId} WHERE store_id = ${row.storeId} AND key = ${ROOM_CENTER_RULES_KEY}`;
    }
    stores += 1;
  }
  // 顺手清理对客按摩双 APK 配置里的被删/转浴区分类
  const gmRows = [
    ...(await tx<StoredRules[]>`SELECT NULL::bigint AS store_id, value FROM settings WHERE key = ${GUEST_MASSAGE_CONFIG_KEY} FOR UPDATE`),
    ...(await tx<StoredRules[]>`SELECT store_id, value FROM store_settings WHERE key = ${GUEST_MASSAGE_CONFIG_KEY} ORDER BY store_id FOR UPDATE`),
  ];
  for (const row of gmRows) {
    const v = row.value;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    const rIds = Array.isArray(rec.roomGroupIds) ? rec.roomGroupIds.map(Number) : [];
    const lIds = Array.isArray(rec.loungeGroupIds) ? rec.loungeGroupIds.map(Number) : [];
    const rNames = Array.isArray(rec.roomGroups) ? rec.roomGroups.filter((x): x is string => typeof x === 'string') : [];
    const lNames = Array.isArray(rec.loungeGroups) ? rec.loungeGroups.filter((x): x is string => typeof x === 'string') : [];
    if (!rIds.includes(groupId) && !lIds.includes(groupId) && !rNames.includes(groupName) && !lNames.includes(groupName)) continue;
    const next = {
      ...rec,
      roomGroupIds: rIds.filter((x) => x !== groupId),
      loungeGroupIds: lIds.filter((x) => x !== groupId),
      roomGroups: rNames.filter((x) => x !== groupName),
      loungeGroups: lNames.filter((x) => x !== groupName),
    };
    if (row.storeId === null) {
      await tx`UPDATE settings SET value = ${tx.json(next as never)}, updated_at = now(), updated_by = ${staffId} WHERE key = ${GUEST_MASSAGE_CONFIG_KEY}`;
    } else {
      await tx`UPDATE store_settings SET value = ${tx.json(next as never)}, updated_at = now(), updated_by = ${staffId} WHERE store_id = ${row.storeId} AND key = ${GUEST_MASSAGE_CONFIG_KEY}`;
    }
  }
  return stores;
}

type LockedItem = { id: number; name: string; active: boolean; category: string; durationMinutes: number | null; roomGroupId: number | null };

async function lockGroupItems(tx: Tx, groupId: number, names: readonly string[]): Promise<LockedItem[]> {
  return tx<LockedItem[]>`
    SELECT id::int AS id, name, active AND dish_deleted_at IS NULL AS active, btrim(category) AS category, duration_minutes, room_group_id::int AS room_group_id
    FROM service_items
    WHERE room_group_id = ${groupId}
       OR (room_group_id IS NULL AND technician_required AND dish_deleted_at IS NULL AND btrim(category) IN ${tx(names)})
    ORDER BY id FOR UPDATE`;
}

const fallbackOf = (items: readonly LockedItem[], name: string) => items.filter((i) => i.roomGroupId === null && i.category === name);

const namesText = (rows: readonly { name: string }[]) =>
  `${rows
    .slice(0, 5)
    .map((r) => `「${r.name}」`)
    .join('')}${rows.length > 5 ? ` 等 ${rows.length} 个项目` : ''}`;

async function assertHotkeyFree(tx: Tx, hotkey: string | null, selfId: number | null) {
  if (!hotkey) return;
  const [dup] = await tx<{ id: number; name: string }[]>`
    SELECT id::int AS id, name FROM item_room_groups WHERE hotkey = ${hotkey} ${selfId === null ? tx`` : tx`AND id <> ${selfId}`} LIMIT 1`;
  if (dup) throw conflict('ITEM_GROUP_HOTKEY_TAKEN', `数字快捷键「${hotkey}」已被「${dup.name}」占用，请先释放或换一个数字`);
}

async function addGroup(deps: Deps, raw: unknown, ctx: OpContext) {
  const input = parse(AddInput, raw);
  const defaults = inferGroupDefaults(input.name);
  const venueScope: ItemVenueScope = input.venueScope ?? defaults.venueScope;
  const guestDisplayName = input.guestDisplayName === undefined ? defaults.guestDisplayName : input.guestDisplayName;
  const giftEligible = input.giftEligible ?? true;
  const hotkey = input.hotkey ?? null;
  const productCategoryCode = input.productCategoryCode ?? defaults.productCategoryCode;
  await deps.sql.begin(async (tx) => {
    // 严格遵守全局锁序（docs/LOCKING.md）：price_catalog_sets (FOR SHARE) → item_room_groups → service_items → settings
    await tx`SELECT id FROM price_catalog_sets WHERE status IN ('active', 'draft') ORDER BY id FOR SHARE`;
    await lockGroups(tx);
    const [dup] = await tx<{ id: number }[]>`SELECT id FROM item_room_groups WHERE name = ${input.name}`;
    if (dup) throw conflict('ITEM_GROUP_NAME_TAKEN', `已有项目分类「${input.name}」`);
    await assertHotkeyFree(tx, hotkey, null);
    const [n] = await tx<{ n: number; next: number }[]>`SELECT count(*)::int AS n, coalesce(max(sort_order), 0)::int + 1 AS next FROM item_room_groups`;
    if (n!.n >= MAX_ITEM_ROOM_GROUPS) throw unprocessable('ITEM_GROUP_LIMIT', `项目分类最多 ${MAX_ITEM_ROOM_GROUPS} 个，不用的请删掉`);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO item_room_groups (name, sort_order, venue_scope, guest_display_name, gift_eligible, hotkey, product_category_code)
      VALUES (${input.name}, ${n!.next}, ${venueScope}, ${guestDisplayName}, ${giftEligible}, ${hotkey}, ${productCategoryCode})
      RETURNING id`.catch((e) => {
      if (isUniqueViolation(e)) throw conflict('ITEM_GROUP_HOTKEY_TAKEN', '名称或快捷键已被占用，请刷新重试');
      throw e;
    });
    await auditOp(tx, ctx, {
      action: 'item_room_group_saved',
      targetType: 'item_room_group',
      targetId: Number(row!.id),
      detail: { summary: `新加项目分类「${input.name}」`, venueScope, guestDisplayName, giftEligible, hotkey, productCategoryCode },
    });
  });
}

/**
 * 编辑 / 改名项目分类（MC2 / MC3）：
 *   · 改名同事务记录 service_item_spec_history 并刷新 service_items.category / catalog_category_name 只读镜像列，
 *     以及在用/草稿价目表对应条目的 section 与对接键，不再锁 settings / store_settings；
 *   · 若 venue_scope 从 room 改为浴区（pool_bath / bath_care），顺手从各店房间矩阵和对客双 APK 清理该分类 ID。
 */
async function updateGroup(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const input = parse(UpdateInput, raw);
  await deps.sql.begin(async (tx) => {
    // 严格遵守全局锁序（docs/LOCKING.md）：price_catalog_sets (FOR SHARE) → item_room_groups → service_items → settings
    await tx`SELECT id FROM price_catalog_sets WHERE status IN ('active', 'draft') ORDER BY id FOR SHARE`;
    await lockGroups(tx);
    const [cur] = await tx<
      {
        name: string;
        sortOrder: number;
        venueScope: ItemVenueScope;
        guestDisplayName: string | null;
        giftEligible: boolean;
        hotkey: string | null;
        productCategoryCode: string;
      }[]
    >`
      SELECT name, sort_order, venue_scope, guest_display_name, gift_eligible, hotkey, product_category_code
      FROM item_room_groups WHERE id = ${id} FOR UPDATE`;
    if (!cur) throw notFound('项目分类不存在，请刷新');

    const renamed = cur.name !== input.name;
    if (renamed && input.from !== undefined && cur.name !== input.from) {
      throw conflict('VERSION_CONFLICT', `这个项目分类刚被改成「${cur.name}」了，请刷新后再改`);
    }
    const nextVenue = input.venueScope ?? cur.venueScope;
    const nextGuestDisplay = input.guestDisplayName === undefined ? cur.guestDisplayName : input.guestDisplayName;
    const nextGift = input.giftEligible ?? cur.giftEligible;
    const nextHotkey = input.hotkey === undefined ? cur.hotkey : input.hotkey;
    const nextProductCode = input.productCategoryCode ?? cur.productCategoryCode;

    if (
      !renamed &&
      nextVenue === cur.venueScope &&
      nextGuestDisplay === cur.guestDisplayName &&
      nextGift === cur.giftEligible &&
      nextHotkey === cur.hotkey &&
      nextProductCode === cur.productCategoryCode
    ) {
      return;
    }

    if (renamed) {
      const [dup] = await tx<{ id: number }[]>`SELECT id FROM item_room_groups WHERE name = ${input.name} AND id <> ${id}`;
      if (dup) throw conflict('ITEM_GROUP_NAME_TAKEN', `已有项目分类「${input.name}」`);
    }
    if (nextHotkey !== cur.hotkey) await assertHotkeyFree(tx, nextHotkey, id);

    const locked = await lockGroupItems(tx, id, renamed ? [input.name, cur.name] : [cur.name]);
    if (renamed) {
      const others = fallbackOf(locked, input.name).filter((i) => i.active);
      if (others.length) {
        throw conflict('ITEM_GROUP_NAME_IN_USE', `已有未归类项目「${namesText(others)}」占用了「${input.name}」，请先为它们归类或换个名字`);
      }
    }

    const followers = fallbackOf(locked, cur.name);
    const affected = [...locked.filter((i) => i.roomGroupId === id), ...followers];

    await tx`
      UPDATE item_room_groups
      SET name = ${input.name}, venue_scope = ${nextVenue}, guest_display_name = ${nextGuestDisplay},
          gift_eligible = ${nextGift}, hotkey = ${nextHotkey}, product_category_code = ${nextProductCode}, updated_at = now()
      WHERE id = ${id}`;

    if (affected.length) {
      const affectedIds = affected.map((i) => i.id);
      if (renamed) {
        // 先写规格快照，保证迁移前历史提成规则版本按旧名称回放
        const needSpec = affected.filter((i) => i.category !== input.name);
        if (needSpec.length) {
          await tx`
            INSERT INTO service_item_spec_history (item_id, category, duration_minutes, until_at, room_group_id)
            SELECT id, btrim(category), duration_minutes, clock_timestamp(), ${id}
            FROM service_items WHERE id IN ${tx(needSpec.map((i) => i.id))} AND technician_required`;
        }
        const nextCode = priceCategoryOf({ sheet: 'massage', kind: 'massage', section: input.name, category: '', name: '' }).code;
        await tx`
          UPDATE service_items
          SET room_group_id = ${id},
              category = ${input.name},
              catalog_category_code = CASE WHEN catalog_category_code LIKE 'massage.%' THEN ${nextCode} ELSE catalog_category_code END,
              catalog_category_name = CASE WHEN catalog_category_code LIKE 'massage.%' THEN ${input.name} ELSE catalog_category_name END,
              catalog_sort = CASE WHEN catalog_category_code LIKE 'massage.%' THEN ${3000 + cur.sortOrder} ELSE catalog_sort END,
              updated_at = clock_timestamp()
          WHERE id IN ${tx(affectedIds)}`;
      } else if (followers.length) {
        await tx`UPDATE service_items SET room_group_id = ${id}, updated_at = clock_timestamp() WHERE id IN ${tx(followers.map((f) => f.id))}`;
      }
    }

    // 同步刷新生效/草稿价目表按摩条目的 section 镜像（不改 item_code，不改 service_items.id）
    if (renamed) {
      const updatedEntries = await tx<{ storeId: number; oldSection: string; category: string; name: string; itemCode: string | null }[]>`
        UPDATE price_catalog_entries e
        SET section = ${input.name}, updated_at = clock_timestamp()
        FROM price_catalog_sets s
        WHERE e.set_id = s.id AND s.status IN ('active', 'draft') AND e.sheet = 'massage'
          AND e.room_group_id = ${id} AND e.section IS DISTINCT FROM ${input.name}
        RETURNING s.store_id::int AS store_id, ${cur.name}::text AS old_section, e.category, e.name, e.item_code`;
      for (const u of updatedEntries) {
        const oldKey = priceNameKey({ sheet: 'massage', section: u.oldSection, category: u.category, name: u.name });
        const newKey = priceNameKey({ sheet: 'massage', section: input.name, category: u.category, name: u.name });
        if (oldKey !== newKey) {
          await tx`
            UPDATE price_catalog_links SET entry_key = ${newKey}
            WHERE store_id = ${u.storeId} AND entry_key = ${oldKey}
              AND NOT EXISTS (SELECT 1 FROM price_catalog_links WHERE store_id = ${u.storeId} AND entry_key = ${newKey})`;
          if (u.itemCode) {
            await tx`
              INSERT INTO price_item_codes (store_id, entry_key, sheet, item_code, source, created_by)
              VALUES (${u.storeId}, ${newKey}, 'massage', ${u.itemCode}, 'rename', ${ctx.actor.id})
              ON CONFLICT (store_id, entry_key) DO UPDATE SET item_code = EXCLUDED.item_code, source = 'rename', updated_at = now()`;
          }
        }
      }
      // 同步 service_items.catalog_key（让价目表导出/再导入保持对接不断；避免与已有同键托管行撞唯一索引）
      if (affected.length) {
        await tx`
          UPDATE service_items i SET catalog_key = l.entry_key, updated_at = clock_timestamp()
          FROM price_catalog_links l
          WHERE l.store_id = ${DEFAULT_STORE_ID} AND l.item_id = i.id AND i.id IN ${tx(affected.map((x) => x.id))} AND i.catalog_key IS DISTINCT FROM l.entry_key
            AND NOT EXISTS (SELECT 1 FROM service_items x WHERE x.catalog_managed AND x.catalog_key = l.entry_key AND x.id <> i.id)`;
      }
    }

    // 仅当场所属性从 room 改为浴区（pool_bath / bath_care）时，清理各店房间矩阵与对客双 APK 残余
    let cleanedStores = 0;
    if (cur.venueScope === 'room' && nextVenue !== 'room') {
      cleanedStores = await removeGroupFromStoreConfigs(tx, id, input.name, ctx.actor.id);
    }

    await auditOp(tx, ctx, {
      action: 'item_room_group_saved',
      targetType: 'item_room_group',
      targetId: id,
      detail: {
        summary: renamed
          ? `项目分类「${cur.name}」改名为「${input.name}」（同步 ${affected.length} 个项目镜像，下游按 ID 自动联动）`
          : `修改项目分类「${input.name}」配置${cleanedStores ? `，已从 ${cleanedStores} 家店房间矩阵移出` : ''}`,
        before: cur,
        after: { name: input.name, venueScope: nextVenue, guestDisplayName: nextGuestDisplay, giftEligible: nextGift, hotkey: nextHotkey, productCategoryCode: nextProductCode },
      },
    });
  });
}

/** 删除：还有在用项目归在这一类的不能删；清理各店矩阵与对客屏残余 */
async function deleteGroup(deps: Deps, id: number, ctx: OpContext) {
  await deps.sql.begin(async (tx) => {
    // 严格遵守全局锁序（docs/LOCKING.md）：price_catalog_sets (FOR SHARE) → item_room_groups → service_items → settings
    await tx`SELECT id FROM price_catalog_sets WHERE status IN ('active', 'draft') ORDER BY id FOR SHARE`;
    await lockGroups(tx);
    const [cur] = await tx<{ name: string }[]>`SELECT name FROM item_room_groups WHERE id = ${id} FOR UPDATE`;
    if (!cur) return;
    const locked = await lockGroupItems(tx, id, [cur.name]);
    const items = locked.filter((i) => i.roomGroupId === id);
    const live = items.filter((i) => i.active);
    if (live.length) throw conflict('ITEM_GROUP_HAS_ITEMS', `项目分类「${cur.name}」里还有 ${namesText(live)}，先把它们归到别的项目分类再删`);
    if (items.length) await tx`UPDATE service_items SET room_group_id = NULL, updated_at = now() WHERE id IN ${tx(items.map((i) => i.id))}`;
    await tx`DELETE FROM item_room_groups WHERE id = ${id}`;
    const stores = await removeGroupFromStoreConfigs(tx, id, cur.name, ctx.actor.id);
    await auditOp(tx, ctx, {
      action: 'item_room_group_deleted',
      targetType: 'item_room_group',
      targetId: id,
      detail: {
        summary: `删掉项目分类「${cur.name}」${items.length ? `（${items.length} 个停用项目解除绑定）` : ''}${stores ? `，已清理 ${stores} 家店矩阵配置` : ''}`,
      },
    });
  });
}

/** 排先后：更新 sort_order 并同步归属项目的 catalog_sort */
async function reorderGroups(deps: Deps, raw: unknown, ctx: OpContext) {
  const { ids } = parse(OrderInput, raw);
  await deps.sql.begin(async (tx) => {
    // 严格遵守全局锁序（docs/LOCKING.md）：price_catalog_sets (FOR SHARE) → item_room_groups → service_items → settings
    await tx`SELECT id FROM price_catalog_sets WHERE status IN ('active', 'draft') ORDER BY id FOR SHARE`;
    await lockGroups(tx);
    const have = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups ORDER BY sort_order, id`;
    const same = new Set(ids).size === ids.length && ids.length === have.length && have.every((h) => ids.includes(h.id));
    if (!same) throw conflict('ITEM_GROUPS_CHANGED', '项目分类刚被别人加过或删过，请刷新后再排');
    for (const [i, gid] of ids.entries()) {
      await tx`UPDATE item_room_groups SET sort_order = ${i + 1}, updated_at = now() WHERE id = ${gid} AND sort_order <> ${i + 1}`;
      await tx`
        UPDATE service_items SET catalog_sort = ${3000 + i + 1}, updated_at = clock_timestamp()
        WHERE room_group_id = ${gid} AND catalog_category_code LIKE 'massage.%' AND catalog_sort IS DISTINCT FROM ${3000 + i + 1}`;
    }
    const names = ids.map((gid) => have.find((h) => h.id === gid)!.name);
    await auditOp(tx, ctx, { action: 'item_room_group_saved', targetType: 'item_room_group', detail: { summary: `项目分类排先后：${names.join('、')}` } });
  });
}

/** 把几个在用技师项目归到目标唯一项目分类（MC3：同事务记 spec_history 保护旧提成，刷齐只读镜像与价目表条目，不破技师 skill_item_ids） */
async function assignItems(deps: Deps, raw: unknown, ctx: OpContext) {
  const { itemIds, groupId } = parse(AssignInput, raw);
  await deps.sql.begin(async (tx) => {
    // 严格遵守全局锁序（docs/LOCKING.md）：price_catalog_sets (FOR SHARE) → item_room_groups → service_items → settings
    await tx`SELECT id FROM price_catalog_sets WHERE status IN ('active', 'draft') ORDER BY id FOR SHARE`;
    await lockGroups(tx);
    const [g] = await tx<{ id: number; name: string; sortOrder: number }[]>`
      SELECT id::int AS id, name, sort_order FROM item_room_groups WHERE id = ${groupId} FOR SHARE`;
    if (!g) throw notFound('这个项目分类已经删了，请刷新');
    const items = await tx<{ id: number; name: string; category: string; technicianRequired: boolean; roomGroupId: number | null }[]>`
      SELECT id::int AS id, name, btrim(category) AS category, technician_required, room_group_id::int AS room_group_id
      FROM service_items
      WHERE id IN ${tx(itemIds)} AND dish_deleted_at IS NULL ORDER BY id FOR UPDATE`;
    if (items.length !== itemIds.length) throw notFound('有项目已经删了，请刷新');
    const notTech = items.filter((i) => !i.technicianRequired);
    if (notTech.length) throw unprocessable('ITEM_GROUP_NOT_TECH', `${namesText(notTech)}不要技师，不用归项目分类`);
    const changed = items.filter((i) => i.roomGroupId !== groupId || i.category !== g.name);
    if (!changed.length) return;
    const changedIds = changed.map((i) => i.id);
    // 先记录变更前快照（category + duration_minutes + room_group_id），确保改类前挂的单按旧提成板块算
    await tx`
      INSERT INTO service_item_spec_history (item_id, category, duration_minutes, until_at, room_group_id)
      SELECT id, btrim(category), duration_minutes, clock_timestamp(), room_group_id
      FROM service_items WHERE id IN ${tx(changedIds)} AND technician_required`;
    const nextCode = priceCategoryOf({ sheet: 'massage', kind: 'massage', section: g.name, category: '', name: '' }).code;
    await tx`
      UPDATE service_items
      SET room_group_id = ${g.id},
          category = ${g.name},
          catalog_category_code = CASE WHEN catalog_category_code LIKE 'massage.%' THEN ${nextCode} ELSE catalog_category_code END,
          catalog_category_name = CASE WHEN catalog_category_code LIKE 'massage.%' THEN ${g.name} ELSE catalog_category_name END,
          catalog_sort = CASE WHEN catalog_category_code LIKE 'massage.%' THEN ${3000 + g.sortOrder} ELSE catalog_sort END,
          updated_at = clock_timestamp()
      WHERE id IN ${tx(changedIds)}`;
    // 同步刷新生效/草稿价目表中对接这些项目的条目的 room_group_id 与 section 镜像（保 item_code 与 service_items.id 不变）
    const linked = await tx<{ storeId: number; entryKey: string; itemId: number }[]>`
      SELECT store_id::int AS store_id, entry_key, item_id::int AS item_id FROM price_catalog_links WHERE item_id IN ${tx(changedIds)}`;
    for (const l of linked) {
      const entries = await tx<{ id: number; section: string; category: string; name: string; itemCode: string | null }[]>`
        SELECT e.id::int AS id, e.section, e.category, e.name, e.item_code
        FROM price_catalog_entries e JOIN price_catalog_sets s ON s.id = e.set_id
        WHERE s.store_id = ${l.storeId} AND s.status IN ('active', 'draft') AND e.sheet = 'massage'`;
      const hit = entries.find((e) => priceNameKey({ sheet: 'massage', section: e.section, category: e.category, name: e.name }) === l.entryKey);
      if (!hit) continue;
      await tx`UPDATE price_catalog_entries SET room_group_id = ${g.id}, section = ${g.name}, updated_at = clock_timestamp() WHERE id = ${hit.id}`;
      const newKey = priceNameKey({ sheet: 'massage', section: g.name, category: hit.category, name: hit.name });
      if (newKey !== l.entryKey) {
        await tx`
          UPDATE price_catalog_links SET entry_key = ${newKey}
          WHERE store_id = ${l.storeId} AND entry_key = ${l.entryKey}
            AND NOT EXISTS (SELECT 1 FROM price_catalog_links WHERE store_id = ${l.storeId} AND entry_key = ${newKey})`;
        if (l.storeId === DEFAULT_STORE_ID) {
          await tx`
            UPDATE service_items SET catalog_key = ${newKey}
            WHERE id = ${l.itemId}
              AND NOT EXISTS (SELECT 1 FROM service_items x WHERE x.catalog_managed AND x.catalog_key = ${newKey} AND x.id <> ${l.itemId})`;
        }
        if (hit.itemCode) {
          await tx`
            INSERT INTO price_item_codes (store_id, entry_key, sheet, item_code, source, created_by)
            VALUES (${l.storeId}, ${newKey}, 'massage', ${hit.itemCode}, 'rename', ${ctx.actor.id})
            ON CONFLICT (store_id, entry_key) DO UPDATE SET item_code = EXCLUDED.item_code, source = 'rename', updated_at = now()`;
        }
      }
    }
    await auditOp(tx, ctx, {
      action: 'item_room_group_assigned',
      targetType: 'item_room_group',
      targetId: g.id,
      detail: {
        summary: `${namesText(changed)}归到项目分类「${g.name}」`,
        items: changed.map((i) => ({ id: i.id, from: i.roomGroupId })),
        to: g.id,
      },
    });
  });
}

async function stopOutside(deps: Deps, raw: unknown, ctx: OpContext): Promise<void> {
  const { itemIds } = parse(StopOutsideInput, raw);
  const ids = [...itemIds].sort((a, b) => a - b);
  await runInStore(DEFAULT_STORE_ID, () =>
    deps.sql.begin(async (tx) => {
      await lockStoreCatalog(tx);
      const rows = await tx<{ id: number; name: string; active: boolean; technicianRequired: boolean }[]>`
        SELECT id::int AS id, name, active, technician_required FROM service_items WHERE id IN ${tx(ids)} AND dish_deleted_at IS NULL ORDER BY id FOR NO KEY UPDATE`;
      if (rows.length !== ids.length) throw notFound('有项目已经删了，请刷新');
      const list = await priceListOf(tx);
      if (!list) throw conflict('PRICE_LIST_NOT_ACTIVE', '全品类价目表还没有生效，认不出哪些不在价目表里；先在「全品类价目表」切换生效');
      const live = rows.filter((r) => r.active);
      const inList = live.filter((r) => list.byItem.has(r.id) || !r.technicianRequired);
      if (inList.length) throw conflict('ITEM_OUTSIDE_CHANGED', `${namesText(inList)}已经在价目表里或不要技师了，请刷新后再选`);
      const kept = await usageItemIds(tx);
      const held = live.filter((r) => kept.has(r.id));
      if (held.length) throw unprocessable('ITEM_OUTSIDE_KEPT', `${namesText(held)}在「开单即占用」规则里当房费、开台费用着，不停用`);
      if (!live.length) return;
      await tx`UPDATE service_items SET active = false, catalog_stop_at = NULL, updated_at = clock_timestamp() WHERE id IN ${tx(live.map((r) => r.id))}`;
      await auditOp(tx, ctx, {
        action: 'price_catalog',
        targetType: 'price_catalog_set',
        targetId: String(list.id),
        detail: {
          action: 'outside_stop',
          label: `项目分类：停用 ${live.length} 个不在价目表里的技师项目（${namesText(live)}）`,
          items: live.map((r) => ({ itemId: r.id, name: r.name })),
        },
      });
    }),
  );
}

export function registerItemRoomGroupRoutes(app: FastifyInstance, deps: Deps) {
  // 权限收口（设计稿第 3 节）：查看 settings.manage / catalog.manage / technician.manage；改分类 settings.manage；调项目归类 catalog.manage
  const read = { preHandler: guardAny('settings.manage', 'catalog.manage', 'technician.manage') };
  const writeGroup = { preHandler: guard('settings.manage') };
  const writeAssign = { preHandler: guard('catalog.manage') };
  app.get('/api/admin/item-room-groups', read, async () => itemRoomGroupsAdmin(deps.sql));
  app.post('/api/admin/item-room-groups', writeGroup, async (req) => {
    await addGroup(deps, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  app.put('/api/admin/item-room-groups/order', writeGroup, async (req) => {
    await reorderGroups(deps, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  app.put('/api/admin/item-room-groups/items', { preHandler: writeAssign.preHandler, ...productWrite(deps, '调整项目归类') }, async (req) => {
    await assignItems(deps, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  app.put('/api/admin/item-room-groups/:id', { preHandler: writeGroup.preHandler, ...productWrite(deps, '修改项目分类') }, async (req) => {
    await updateGroup(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  app.post('/api/admin/item-room-groups/stop-outside', { preHandler: guard('catalog.manage'), ...productWrite(deps, '停用不在价目表里的项目') }, async (req) => {
    await stopOutside(deps, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  app.post('/api/admin/item-room-groups/:id/delete', writeGroup, async (req) => {
    await deleteGroup(deps, parse(idParam, req.params).id, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
}

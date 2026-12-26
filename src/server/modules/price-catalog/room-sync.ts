// 全品类价目表 ↔ 按摩项目分类（item_room_groups）↔ 房间板块（价格表 / 项目与房间矩阵）双向同步。
//
// 锁顺序（严格遵守 docs/LOCKING.md，绝不嵌套反锁）：
//   · 预览（buildImportRoomSyncPreview）：纯只读，不加锁；
//   · 保存 / 清理草稿分类确认（updateDraftRoomSyncPlan / clearDraftRoomSyncPlan）：独立小事务，只取 lockSettings；
//   · 价目表生效 / 回滚 / 单条编辑正向同步（syncPriceCatalogRooms）：在价目表主事务提交后另起事务，
//     按 item-room-groups.ts 的标准顺序：lockGroups → item_room_groups → service_items（id 升序 FOR UPDATE）→ lockSettings → settings/store_settings；
//     通过 settings 里的操作完成表（price_catalog_room_sync_ops_<storeId>）保证同 opKey 原样重提 100% 幂等，且保留已确认草稿方案以防半途失败重提丢失。
//   · 房间面板 / 单项单独设 / 改归类反向同步（syncMatrixToMassageItems / syncItemRoomsToMassageTypes / syncGroupAssignToMassageTypes）：
//     在原事务提交后另起事务，按 price-catalog 的标准顺序：lockStoreCatalog → price_catalog_sets（FOR SHARE）→ price_catalog_entries（id 升序 FOR UPDATE）→ service_items（id 升序 FOR NO KEY UPDATE）。

import { MAX_ITEM_ROOM_GROUPS } from '@shared/item-room-groups';
import { isBathMassageSection } from '@shared/massage-rooms';
import { priceNameKey, type PriceCatalogEntry } from '@shared/price-catalog';
import {
  columnMatchesMassageScope,
  deriveMassageRoomTypesFromColumns,
  normalizeGroupName,
  planMassageGroupMatch,
  type PriceImportRoomSyncPreview,
  type PriceRoomMatrixColumn,
  type PriceRoomSyncResult,
} from '@shared/price-room-sync';
import { normalizeRoomCenterRules, ROOM_CENTER_RULES_KEY } from '@shared/room-center-rules';
import { roomGroupOf } from '@shared/room-waits';
import type { Db, Sql, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { lockSettings } from '../../lib/rule-settings';
import { currentStoreId, DEFAULT_STORE_ID } from '../../lib/store-context';
import { settingRow, upsertSetting } from '../../lib/store-settings';
import { withTx } from '../../lib/tx';
import { loadStoredRoomCenterRules } from '../room-center-fees';
import { lockStoreCatalog } from './links';
import { entriesOf } from './read';

const lockGroups = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtext('item_room_groups'))`;
const draftPlanKey = () => `price_catalog_draft_room_sync_${currentStoreId()}`;
const syncOpsKey = () => `price_catalog_room_sync_ops_${currentStoreId()}`;
const MAX_SYNC_OPS = 50;
const normName = (s: string) => s.replace(/\s+/g, '').toLowerCase();
const sameTypes = (a: readonly string[] | null | undefined, b: readonly string[] | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

interface DraftRoomSyncPlan {
  setId: number;
  assignments: Record<string, string>;
}

interface RecordedRoomSyncOp {
  opKey: string;
  setId: number;
  result: PriceRoomSyncResult;
}

/** 读取当前门店「房间 → 项目与房间」面板的全部列（与 RoomItemMatrixCard 保持同一分组口径） */
export async function loadRoomMatrixColumns(db: Db | Tx): Promise<PriceRoomMatrixColumn[]> {
  const storeId = currentStoreId();
  const [cats, groups, spaceTypes, rules] = await Promise.all([
    db<{ id: number; name: string; source: string; businessTypes: string[]; groupId: number | null }[]>`
      SELECT id::int AS id, name, source, business_types, group_id::int AS group_id
      FROM room_categories
      WHERE store_id = ${storeId} AND active AND deleted_at IS NULL AND source IN ('service', 'hall')
      ORDER BY sort_order, id`,
    db<{ id: number; name: string; businessType: string }[]>`
      SELECT id::int AS id, name, business_type
      FROM room_groups
      WHERE store_id = ${storeId}
      ORDER BY sort_order, id`,
    db<{ roomCategoryId: number; businessType: string }[]>`
      SELECT DISTINCT room_category_id::int AS room_category_id, business_type
      FROM spaces
      WHERE store_id = ${storeId} AND active AND deleted_at IS NULL AND room_category_id IS NOT NULL`,
    loadStoredRoomCenterRules(db),
  ]);

  const spaceTypesByCat = new Map<number, string[]>();
  for (const s of spaceTypes) {
    const list = spaceTypesByCat.get(s.roomCategoryId) ?? [];
    list.push(s.businessType);
    spaceTypesByCat.set(s.roomCategoryId, list);
  }
  const byId = new Map(cats.map((c) => [c.id, c]));
  const used = new Set<number>();
  const out: PriceRoomMatrixColumn[] = [];

  for (const g of groups) {
    const mine = cats.filter((c) => c.groupId === g.id);
    if (mine.length === 0) continue;
    const categoryIds = mine.map((c) => c.id);
    categoryIds.forEach((id) => used.add(id));
    const first = mine[0]!;
    const businessTypes = [...new Set([...(g.businessType ? [g.businessType] : []), ...mine.flatMap((c) => [...c.businessTypes, ...(spaceTypesByCat.get(c.id) ?? [])])])].filter(Boolean);
    const firstKey = String(first.id);
    out.push({
      key: `g${g.id}`,
      name: g.name,
      categoryIds,
      businessTypes,
      source: first.source,
      currentAllowed: rules.itemCategories[firstKey] ?? null,
      currentPreferred: rules.itemPreferred[firstKey] ?? [],
    });
  }
  for (const c of cats) {
    if (used.has(c.id)) continue;
    const firstKey = String(c.id);
    const businessTypes = [...new Set([...c.businessTypes, ...(spaceTypesByCat.get(c.id) ?? [])])].filter(Boolean);
    out.push({
      key: `c${c.id}`,
      name: c.name,
      categoryIds: [c.id],
      businessTypes,
      source: c.source,
      currentAllowed: rules.itemCategories[firstKey] ?? null,
      currentPreferred: rules.itemPreferred[firstKey] ?? [],
    });
  }
  void byId;
  return out;
}

/** 按摩条目里认「按摩项目分类」要看的几项 */
const matchInput = (e: PriceCatalogEntry) => ({ entryKey: priceNameKey(e), row: e.sourceRow, name: e.name, section: e.section, massageRoomTypes: e.massageRoomTypes ?? null });

/** 一份价目表里在用的按摩条目，按对接用的名称键 */
async function activeMassageEntries(tx: Tx, setId: number): Promise<Map<string, PriceCatalogEntry>> {
  return new Map((await entriesOf(tx, setId)).filter((e) => e.sheet === 'massage' && e.active).map((e) => [priceNameKey(e), e]));
}

/** 对接到价目表、在用、要技师的项目现在的分类与房间范围；给了 itemId 只取那一个 */
const linkedMassageItems = (tx: Tx, itemId?: number) => tx<
  {
    entryKey: string;
    itemId: number;
    category: string;
    roomGroup: string | null;
    itemTypes: string[] | null;
    roomCategoryIds: number[] | null;
    roomSpaceIds: number[] | null;
  }[]
>`
  SELECT l.entry_key, i.id::int AS item_id, i.category, g.name AS room_group,
    i.massage_room_types AS item_types, i.room_category_ids, i.room_space_ids
  FROM price_catalog_links l
  JOIN service_items i ON i.id = l.item_id
  LEFT JOIN item_room_groups g ON g.id = i.room_group_id
  WHERE l.store_id = ${DEFAULT_STORE_ID} AND i.active AND i.technician_required AND i.dish_deleted_at IS NULL
  ${itemId === undefined ? tx`ORDER BY i.id` : tx`AND i.id = ${itemId} LIMIT 1`}`;

/** 预览阶段：生成按摩及助浴项目的「按摩项目分类」自动匹配、存疑提醒与房间面板列 */
export async function buildImportRoomSyncPreview(db: Db, entries: readonly PriceCatalogEntry[]): Promise<PriceImportRoomSyncPreview | undefined> {
  const massage = entries.filter((e) => e.sheet === 'massage' && e.active);
  if (massage.length === 0) return undefined;
  const [groupRows, linkRows, itemRows, columns] = await Promise.all([
    db<{ name: string }[]>`SELECT name FROM item_room_groups ORDER BY sort_order, id`,
    db<{ entryKey: string; groupName: string | null }[]>`
      SELECT l.entry_key, g.name AS group_name
      FROM price_catalog_links l
      JOIN service_items i ON i.id = l.item_id
      LEFT JOIN item_room_groups g ON g.id = i.room_group_id
      WHERE l.store_id = ${DEFAULT_STORE_ID} AND i.dish_deleted_at IS NULL`,
    db<{ name: string; groupName: string | null }[]>`
      SELECT i.name, g.name AS group_name
      FROM service_items i
      LEFT JOIN item_room_groups g ON g.id = i.room_group_id
      WHERE i.active AND i.technician_required AND i.dish_deleted_at IS NULL AND i.room_group_id IS NOT NULL`,
    loadRoomMatrixColumns(db),
  ]);
  const existingByKey = new Map<string, string | null>();
  for (const r of linkRows) existingByKey.set(r.entryKey, r.groupName);
  const existingByName = new Map<string, string | null>();
  for (const r of itemRows) existingByName.set(normName(r.name), r.groupName);
  return planMassageGroupMatch({
    entries: massage.map(matchInput),
    existingGroups: groupRows.map((g) => g.name),
    existingByKey,
    existingByName,
    columns,
  });
}

/**
 * 保存 / 沿用 / 合并草稿阶段人工确认过的「按摩项目分类」分配方案（独立事务，只取设置锁）：
 *   - 单表导入非按摩表或追加导入替换草稿编号时，将旧草稿保留下来的按摩条目确认结果结转到新草稿编号并合并新确认项；
 *   - 整本替换或替换按摩表时，以本次确认结果为准（为空则清掉旧草稿暂存）。
 */
export async function updateDraftRoomSyncPlan(
  sql: Sql,
  opts: {
    setId: number;
    replacedDraftId: number | null;
    carryExisting: boolean;
    validEntryKeys: readonly string[];
    assignments?: Record<string, string>;
    staffId: number;
  },
): Promise<void> {
  const valid = new Set(opts.validEntryKeys);
  await withTx(sql, async (tx) => {
    await lockSettings(tx);
    // 导入提交以后才来记：这中间另一次导入已经把这份草稿换掉的，不记也不删（新草稿的确认方案由那一次自己记）
    const [still] = await tx<{ id: number }[]>`SELECT id FROM price_catalog_sets WHERE id = ${opts.setId} AND status = 'draft'`;
    if (!still) return;
    const prev = await settingRow<DraftRoomSyncPlan>(tx, draftPlanKey());
    const merged: Record<string, string> = {};
    if (opts.carryExisting && opts.replacedDraftId !== null && prev?.value?.setId === opts.replacedDraftId) {
      for (const [k, v] of Object.entries(prev.value.assignments ?? {})) {
        const n = normalizeGroupName(v);
        if (n && valid.has(k)) merged[k] = n;
      }
    }
    for (const [k, v] of Object.entries(opts.assignments ?? {})) {
      const n = normalizeGroupName(v);
      if (n && valid.has(k)) merged[k] = n;
    }
    if (Object.keys(merged).length > 0) {
      await upsertSetting(tx, draftPlanKey(), { setId: opts.setId, assignments: merged } satisfies DraftRoomSyncPlan, opts.staffId);
    } else {
      await tx`DELETE FROM settings WHERE key = ${draftPlanKey()}`;
    }
  });
}

/** 这份价目表导入时人工确认过的分类（按数据集编号记，换了草稿就取不到） */
export async function savedRoomAssignments(db: Db, setId: number): Promise<Record<string, string> | undefined> {
  const row = await settingRow<DraftRoomSyncPlan>(db, draftPlanKey());
  return row?.value?.setId === setId ? row.value.assignments : undefined;
}

/** 放弃草稿或导入无按摩项时清理暂存方案 */
export async function clearDraftRoomSyncPlan(sql: Sql, setId?: number): Promise<void> {
  await withTx(sql, async (tx) => {
    await lockSettings(tx);
    const row = await settingRow<DraftRoomSyncPlan>(tx, draftPlanKey());
    if (!row?.value) return;
    if (setId !== undefined && row.value.setId !== setId) return;
    await tx`DELETE FROM settings WHERE key = ${draftPlanKey()}`;
  });
}

/**
 * 正向同步（切换生效、整体回滚、或修改生效中的按摩条目后调用）：
 *   1. 本店（编号 1）：自动创建缺失的「按摩项目分类」，将生效中按摩项目归入确认的分类（若同分类混有窄房型例外项，记单项可用房型）；
 *   2. 当前门店：将「房间 → 项目与房间」面板各列按表格支持房型同步为「能做 / 不能做」，保留原有「首选」。
 */
export async function syncPriceCatalogRooms(
  deps: Deps,
  ctx: OpContext,
  opts: {
    setId: number;
    useSavedDraftPlan?: boolean;
    /** 重新同步用：上一次没成时抄下来的人工确认分类（草稿方案每店只有一份，再导一次就被换掉） */
    assignments?: Record<string, string>;
    onlyEntryKeys?: readonly string[];
    opKey?: string;
    /** 重新同步：不看这个编号做没做过，照做一遍再记上 */
    redo?: boolean;
    /** 这次什么都没做：拿回的是第一次的结果，或者那份价目表已经不生效了 */
    onReplay?: () => void;
  },
): Promise<PriceRoomSyncResult | null> {
  const storeId = currentStoreId();
  const onlyKeys = opts.onlyEntryKeys ? new Set(opts.onlyEntryKeys) : null;

  return withTx(deps.sql, async (tx) => {
    await lockGroups(tx);

    // 同一 opKey 原样重提直接返回首次结果，绝不重跑自动匹配覆盖已确认分类或后续人工改过的面板
    const opsRow = opts.opKey ? await settingRow<RecordedRoomSyncOp[]>(tx, syncOpsKey()) : undefined;
    const recorded = Array.isArray(opsRow?.value) ? opsRow.value : [];
    if (opts.opKey) {
      const hit = recorded.find((r) => r.opKey === opts.opKey);
      if (hit && !opts.redo) {
        opts.onReplay?.();
        return hit.result;
      }
    }

    // 仅同步当前仍处于生效中的这一版价目表，防止晚到重提误写新版本
    const [activeSet] = await tx<{ id: number }[]>`
      SELECT id::int AS id FROM price_catalog_sets WHERE id = ${opts.setId} AND store_id = ${storeId} AND status = 'active'`;
    if (!activeSet) {
      opts.onReplay?.();
      return null;
    }

    const entries = (await entriesOf(tx, opts.setId)).filter((e) => e.sheet === 'massage' && e.active);
    if (entries.length === 0) return null;

    const savedAssignments = opts.assignments ?? (opts.useSavedDraftPlan ? await savedRoomAssignments(tx, opts.setId) : undefined) ?? {};

    const groupRows = await tx<{ id: number; name: string; sortOrder: number }[]>`SELECT id::int AS id, name, sort_order FROM item_room_groups ORDER BY sort_order, id`;
    const groupByName = new Map(groupRows.map((g) => [g.name, g.id]));
    const groupById = new Map(groupRows.map((g) => [g.id, g.name]));
    let nextSort = groupRows.reduce((m, g) => Math.max(m, g.sortOrder), 0) + 1;

    const links = await tx<{ entryKey: string; itemId: number; roomGroupId: number | null }[]>`
      SELECT l.entry_key, l.item_id::int AS item_id, i.room_group_id::int AS room_group_id
      FROM price_catalog_links l
      JOIN service_items i ON i.id = l.item_id
      WHERE l.store_id = ${DEFAULT_STORE_ID} AND i.active AND i.technician_required AND i.dish_deleted_at IS NULL`;
    const itemByKey = new Map(links.map((l) => [l.entryKey, l]));

    const columns = await loadRoomMatrixColumns(tx);
    const existingByKey = new Map<string, string | null>();
    for (const l of links) existingByKey.set(l.entryKey, l.roomGroupId === null ? null : (groupById.get(l.roomGroupId) ?? null));

    const matchedPreview = planMassageGroupMatch({
      entries: entries.map(matchInput),
      existingGroups: groupRows.map((g) => g.name),
      existingByKey,
      existingByName: new Map(),
      columns,
    });
    const suggestedByKey = new Map(matchedPreview.items.map((i) => [i.entryKey, i.suggestedGroup]));

    // 决定每一条按摩条目归属哪个「按摩项目分类」
    const targetEntries = entries.map((e) => {
      const key = priceNameKey(e);
      const linked = itemByKey.get(key);
      let groupName: string;
      if (onlyKeys) {
        // 单条编辑生效条目：沿用该项目当前已归的分类（没归的按板块）
        groupName = (linked?.roomGroupId ? groupById.get(linked.roomGroupId) : null) ?? normalizeGroupName(e.section);
      } else {
        const picked = savedAssignments[key] ? normalizeGroupName(savedAssignments[key]!) : '';
        groupName = picked || suggestedByKey.get(key) || normalizeGroupName(e.section);
      }
      return { entry: e, key, linked, groupName };
    });

    // 若是单条编辑，只同步被编辑条目所在的分组
    const activeGroupNames = new Set(onlyKeys ? targetEntries.filter((t) => onlyKeys.has(t.key)).map((t) => t.groupName) : targetEntries.map((t) => t.groupName));

    const createdGroups: string[] = [];
    const skippedGroups: string[] = [];
    let assignedItems = 0;
    const exceptionItems: string[] = [];

    if (storeId === DEFAULT_STORE_ID) {
      // 1. 创建尚未存在的按摩项目分类（守住上限 40）
      for (const name of activeGroupNames) {
        if (!name || groupByName.has(name)) continue;
        if (groupByName.size >= MAX_ITEM_ROOM_GROUPS) {
          skippedGroups.push(name);
          continue;
        }
        const [ins] = await tx<{ id: number }[]>`INSERT INTO item_room_groups (name, sort_order) VALUES (${name}, ${nextSort++}) RETURNING id::int AS id`;
        groupByName.set(name, ins!.id);
        groupById.set(ins!.id, name);
        createdGroups.push(name);
      }
    }

    // 按分组聚合条目，算出每组在房间面板上的支持列集合与单项例外
    const byGroup = new Map<string, typeof targetEntries>();
    for (const t of targetEntries) {
      if (!activeGroupNames.has(t.groupName)) continue;
      const list = byGroup.get(t.groupName) ?? [];
      list.push(t);
      byGroup.set(t.groupName, list);
    }

    const groupAllowedColKeys = new Map<string, Set<string>>();
    const itemUpdates: { itemId: number; name: string; groupId: number | null; roomCategoryIds: number[] }[] = [];

    for (const [groupName, list] of byGroup) {
      const unionColKeys = new Set<string>();
      const perItemCols = list.map((t) => {
        const matchedCols = columns.filter((col) => columnMatchesMassageScope(col, t.entry));
        matchedCols.forEach((c) => unionColKeys.add(c.key));
        return { ...t, matchedCols };
      });
      groupAllowedColKeys.set(groupName, unionColKeys);

      const groupId = groupByName.get(groupName) ?? null;
      for (const t of perItemCols) {
        if (!t.linked) continue;
        // 单条编辑（onlyKeys）仅更新本次明确改过房型范围的条目，不动同组其他项目的人工单项房间限制
        if (onlyKeys && !onlyKeys.has(t.key)) continue;
        const isException = !isBathMassageSection(t.entry.section) && unionColKeys.size > 0 && t.matchedCols.length < unionColKeys.size;
        const roomCategoryIds = isException ? [...new Set(t.matchedCols.flatMap((c) => c.categoryIds))].sort((a, b) => a - b) : [];
        if (isException) exceptionItems.push(t.entry.name);
        itemUpdates.push({ itemId: t.linked.itemId, name: t.entry.name, groupId, roomCategoryIds });
      }
    }

    if (storeId === DEFAULT_STORE_ID && itemUpdates.length > 0) {
      const ids = [...new Set(itemUpdates.map((u) => u.itemId))].sort((a, b) => a - b);
      await tx`SELECT id FROM service_items WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
      for (const u of itemUpdates) {
        if (!onlyKeys && u.groupId !== null) {
          await tx`
            UPDATE service_items
            SET room_group_id = ${u.groupId}, room_category_ids = ${u.roomCategoryIds}::bigint[], room_space_ids = '{}'::bigint[], updated_at = clock_timestamp()
            WHERE id = ${u.itemId}`;
          assignedItems += 1;
        } else if (onlyKeys) {
          await tx`
            UPDATE service_items
            SET room_category_ids = ${u.roomCategoryIds}::bigint[], room_space_ids = '{}'::bigint[], updated_at = clock_timestamp()
            WHERE id = ${u.itemId}`;
        }
      }
    }

    // 2. 同步「房间 → 项目与房间」面板（room_center_rules.itemCategories / itemPreferred）
    await lockSettings(tx);
    const beforeRules = await loadStoredRoomCenterRules(tx);
    const nextAllowed: Record<string, string[]> = { ...beforeRules.itemCategories };
    const nextPreferred: Record<string, string[]> = { ...beforeRules.itemPreferred };
    const allKnownGroups = [...new Set([...groupByName.keys(), ...activeGroupNames])];
    const syncedColumns: string[] = [];
    let preservedPreferred = 0;

    for (const col of columns) {
      const firstId = col.categoryIds[0];
      if (firstId === undefined) continue;
      const baseAllowed = beforeRules.itemCategories[String(firstId)];
      const basePref = beforeRules.itemPreferred[String(firstId)] ?? [];
      const allowedSet = new Set<string>(baseAllowed === undefined ? allKnownGroups : baseAllowed);
      const prefSet = new Set<string>(basePref);

      for (const groupName of activeGroupNames) {
        const allow = groupAllowedColKeys.get(groupName)?.has(col.key) ?? false;
        if (allow) {
          allowedSet.add(groupName);
          if (prefSet.has(groupName)) preservedPreferred += 1;
        } else {
          allowedSet.delete(groupName);
          prefSet.delete(groupName);
        }
      }
      const allowedArr = [...allowedSet];
      const prefArr = [...prefSet].filter((p) => allowedSet.has(p));
      for (const catId of col.categoryIds) {
        nextAllowed[String(catId)] = allowedArr;
        if (prefArr.length > 0) nextPreferred[String(catId)] = prefArr;
        else delete nextPreferred[String(catId)];
      }
      syncedColumns.push(col.name);
    }

    const result: PriceRoomSyncResult = { createdGroups, assignedItems, syncedColumns, preservedPreferred, exceptionItems, ...(skippedGroups.length ? { skippedGroups } : {}) };
    if (syncedColumns.length > 0) {
      const nextRules = normalizeRoomCenterRules({ ...beforeRules, itemCategories: nextAllowed, itemPreferred: nextPreferred });
      await upsertSetting(tx, ROOM_CENTER_RULES_KEY, nextRules, ctx.actor.id);
    }
    if (opts.opKey) {
      // 记下本次 opKey 对应的同步结果（不删草稿暂存：按 setId 隔离，既防中断重试丢失，也保后续重提 100% 幂等）
      const nextOps = [...recorded.filter((r) => r.opKey !== opts.opKey), { opKey: opts.opKey, setId: opts.setId, result }].slice(-MAX_SYNC_OPS);
      await upsertSetting(tx, syncOpsKey(), nextOps, ctx.actor.id);
    }

    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'price_catalog',
      targetType: 'price_catalog_set',
      targetId: String(opts.setId),
      detail: {
        action: 'room_sync',
        label: `同步按摩项目分类与房间面板：新建 ${createdGroups.length} 类、归类 ${assignedItems} 项、同步 ${syncedColumns.length} 个房间类型`,
        createdGroups,
        assignedItems,
        syncedColumns,
        preservedPreferred,
        exceptionItems,
      },
      ip: ctx.ip,
    });

    return result;
  });
}

/**
 * 算出本次保存「房间 → 项目与房间」中实际发生「能做 ↔ 不能做」变化的分组，以及从「未设/不限」首次设为受限的房型编号：
 *   - 原来已设且现在已设：取两者对称差（新增或取消允许的分组）；
 *   - 原来未设（不限）且现在已设：仅把未列入现在允许列表的已有分组算作收窄变动，不借初始化全选把其余项目误扩宽；
 *   - 改回不限（null）或只改「首选」：不扩宽价目表支持房型，返回空。
 */
export function diffTouchedMatrixGroups(
  submitted: readonly { categoryId: number; categories: readonly string[] | null }[],
  beforeAllowed: Readonly<Record<string, readonly string[]>>,
  knownGroups: readonly string[],
): { touchedGroups: string[]; newlyConfiguredCategoryIds: number[] } {
  const touched = new Set<string>();
  const newlyConfigured: number[] = [];
  for (const item of submitted) {
    const prev = beforeAllowed[String(item.categoryId)];
    const next = item.categories;
    if (next === null) continue;
    if (prev === undefined) {
      newlyConfigured.push(item.categoryId);
      const nextSet = new Set(next);
      for (const g of knownGroups) if (!nextSet.has(g)) touched.add(g);
    } else {
      const prevSet = new Set(prev);
      const nextSet = new Set(next);
      for (const g of prevSet) if (!nextSet.has(g)) touched.add(g);
      for (const g of nextSet) if (!prevSet.has(g)) touched.add(g);
    }
  }
  return { touchedGroups: [...touched], newlyConfiguredCategoryIds: newlyConfigured };
}

/**
 * 反向同步（一）：在「房间 → 项目与房间」保存后，将改动后的支持房型同步回写到生效中的全品类价目表与收银项目，
 * 确保前台放宽 / 收窄立即一致生效，且价目表展示与面板同步。
 */
export async function syncMatrixToMassageItems(
  deps: Deps,
  ctx: OpContext,
  opts?: { touchedGroups?: readonly string[]; onlyItemIds?: readonly number[]; newlyConfiguredCategoryIds?: readonly number[] },
): Promise<number> {
  if (currentStoreId() !== DEFAULT_STORE_ID) return 0;
  const touched = opts?.touchedGroups ? new Set(opts.touchedGroups) : null;
  const onlyItems = opts?.onlyItemIds ? new Set(opts.onlyItemIds) : null;
  const newlyConfiguredCats = opts?.newlyConfiguredCategoryIds ? new Set(opts.newlyConfiguredCategoryIds) : null;
  if (touched && touched.size === 0) return 0;
  if (onlyItems && onlyItems.size === 0) return 0;
  return withTx(deps.sql, async (tx) => {
    await lockStoreCatalog(tx);
    const [active] = await tx<{ id: number }[]>`SELECT id::int AS id FROM price_catalog_sets WHERE store_id = ${DEFAULT_STORE_ID} AND status = 'active' FOR SHARE`;
    if (!active) return 0;

    const columns = await loadRoomMatrixColumns(tx);
    if (columns.length === 0) return 0;

    const entryByKey = await activeMassageEntries(tx, active.id);

    const rows = await linkedMassageItems(tx);

    const updates: { itemId: number; entryId: number; nextTypes: string[] }[] = [];
    for (const r of rows) {
      if (onlyItems && !onlyItems.has(r.itemId)) continue;
      const e = entryByKey.get(r.entryKey);
      if (!e || e.id === undefined || isBathMassageSection(e.section)) continue;
      // 单项「单独设」过的项目不随整行覆盖
      if ((r.roomCategoryIds?.length ?? 0) > 0 || (r.roomSpaceIds?.length ?? 0) > 0) continue;
      const gName = roomGroupOf({ category: r.category, roomGroup: r.roomGroup });
      if (touched && !touched.has(gName)) continue;
      // 未配置列（currentAllowed === null）沿用项目现有价目支持范围，绝不把未设的大厅/其他房型误扩宽成新授权；
      // 本次刚从「未设/不限」首次设为受限的列同理：只做收窄，不借初始化全选把未改动项目扩宽到该房型；
      // 若计算前后的匹配列集合完全一致，则跳过回写，保留条目原有的精确支持房型（避免同列多业态带入未改动的标签）
      const beforeCols = columns.filter((col) => columnMatchesMassageScope(col, e));
      const allowedCols = columns.filter((col) => {
        if (col.currentAllowed === null) return columnMatchesMassageScope(col, e);
        if (!col.currentAllowed.includes(gName)) return false;
        if (newlyConfiguredCats && col.categoryIds.some((id) => newlyConfiguredCats.has(id))) return columnMatchesMassageScope(col, e);
        return true;
      });
      if (beforeCols.length === allowedCols.length && beforeCols.every((c, idx) => allowedCols[idx]?.key === c.key)) continue;
      const nextTypes = deriveMassageRoomTypesFromColumns(allowedCols);
      if (!nextTypes) continue;
      if (sameTypes(r.itemTypes, nextTypes) && sameTypes(e.massageRoomTypes, nextTypes)) continue;
      updates.push({ itemId: r.itemId, entryId: e.id, nextTypes });
    }
    if (updates.length === 0) return 0;

    const entryIds = [...new Set(updates.map((u) => u.entryId))].sort((a, b) => a - b);
    const itemIds = [...new Set(updates.map((u) => u.itemId))].sort((a, b) => a - b);
    await tx`SELECT id FROM price_catalog_entries WHERE id IN ${tx(entryIds)} ORDER BY id FOR UPDATE`;
    await tx`SELECT id FROM service_items WHERE id IN ${tx(itemIds)} ORDER BY id FOR NO KEY UPDATE`;

    for (const u of updates) {
      await tx`UPDATE price_catalog_entries SET massage_room_types = ${u.nextTypes}::text[], version = version + 1, updated_at = clock_timestamp() WHERE id = ${u.entryId}`;
      await tx`UPDATE service_items SET massage_room_types = ${u.nextTypes}::text[], updated_at = clock_timestamp() WHERE id = ${u.itemId}`;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'price_catalog',
      targetType: 'price_catalog_set',
      targetId: String(active.id),
      detail: { action: 'matrix_sync_back', label: `「房间 → 项目与房间」同步回写 ${updates.length} 个项目的支持房型`, count: updates.length },
      ip: ctx.ip,
    });
    return updates.length;
  });
}

/**
 * 反向同步（二）：在「房间 → 项目与房间」给单个项目「单独设」或「改回跟分类」后，
 * 若该项目属于生效中的按摩价目表，则同步更新其 `massage_room_types`（非价目表项目不动）。
 */
export async function syncItemRoomsToMassageTypes(deps: Pick<Deps, 'sql'>, ctx: OpContext, itemId: number): Promise<void> {
  if (currentStoreId() !== DEFAULT_STORE_ID) return;
  await withTx(deps.sql, async (tx) => {
    await lockStoreCatalog(tx);
    const [active] = await tx<{ id: number }[]>`SELECT id::int AS id FROM price_catalog_sets WHERE store_id = ${DEFAULT_STORE_ID} AND status = 'active' FOR SHARE`;
    if (!active) return;

    const entryByKey = await activeMassageEntries(tx, active.id);

    const [row] = await linkedMassageItems(tx, itemId);
    const entry = row ? entryByKey.get(row.entryKey) : undefined;
    if (!row || !entry || entry.id === undefined || isBathMassageSection(entry.section)) return;

    const catIds = (row.roomCategoryIds ?? []).map(Number);
    const spaceIds = (row.roomSpaceIds ?? []).map(Number);
    let nextTypes: string[] | null = null;
    if (catIds.length > 0 || spaceIds.length > 0) {
      const pickedCols: Pick<PriceRoomMatrixColumn, 'name' | 'businessTypes' | 'source'>[] = [];
      if (catIds.length > 0) {
        const cats = await tx<{ id: number; name: string; source: string; businessTypes: string[] }[]>`
          SELECT id::int AS id, name, source, business_types FROM room_categories WHERE id IN ${tx(catIds)} AND store_id = ${DEFAULT_STORE_ID} AND deleted_at IS NULL`;
        const catSpaces = await tx<{ roomCategoryId: number; businessType: string }[]>`
          SELECT DISTINCT room_category_id::int AS room_category_id, business_type FROM spaces WHERE room_category_id IN ${tx(catIds)} AND store_id = ${DEFAULT_STORE_ID} AND active AND deleted_at IS NULL`;
        for (const c of cats) {
          const extra = catSpaces.filter((s) => s.roomCategoryId === c.id).map((s) => s.businessType);
          pickedCols.push({ name: c.name, source: c.source, businessTypes: [...new Set([...c.businessTypes, ...extra])] });
        }
      }
      if (spaceIds.length > 0) {
        const sps = await tx<{ name: string; businessType: string; source: string | null }[]>`
          SELECT coalesce(s.display_name, s.code) AS name, s.business_type, c.source
          FROM spaces s LEFT JOIN room_categories c ON c.id = s.room_category_id
          WHERE s.id IN ${tx(spaceIds)} AND s.store_id = ${DEFAULT_STORE_ID} AND s.deleted_at IS NULL`;
        for (const s of sps) {
          pickedCols.push({ name: s.name, source: s.source ?? (s.businessType.includes('大厅') ? 'hall' : 'service'), businessTypes: [s.businessType] });
        }
      }
      nextTypes = deriveMassageRoomTypesFromColumns(pickedCols);
    } else {
      // 改回跟分类：已配置列按所属分类在面板的勾选，未配置列（null）沿用现有范围，不把未设列误扩宽为大堂/全房型
      const columns = await loadRoomMatrixColumns(tx);
      const gName = roomGroupOf({ category: row.category, roomGroup: row.roomGroup });
      const beforeCols = columns.filter((col) => columnMatchesMassageScope(col, entry));
      const allowedCols = columns.filter((col) => (col.currentAllowed === null ? columnMatchesMassageScope(col, entry) : col.currentAllowed.includes(gName)));
      if (beforeCols.length === allowedCols.length && beforeCols.every((c, idx) => allowedCols[idx]?.key === c.key)) return;
      nextTypes = deriveMassageRoomTypesFromColumns(allowedCols);
    }
    if (!nextTypes || (sameTypes(row.itemTypes, nextTypes) && sameTypes(entry.massageRoomTypes, nextTypes))) return;

    await tx`SELECT id FROM price_catalog_entries WHERE id = ${entry.id} FOR UPDATE`;
    await tx`SELECT id FROM service_items WHERE id = ${row.itemId} FOR NO KEY UPDATE`;
    await tx`UPDATE price_catalog_entries SET massage_room_types = ${nextTypes}::text[], version = version + 1, updated_at = clock_timestamp() WHERE id = ${entry.id}`;
    await tx`UPDATE service_items SET massage_room_types = ${nextTypes}::text[], updated_at = clock_timestamp() WHERE id = ${row.itemId}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'price_catalog',
      targetType: 'price_catalog_set',
      targetId: String(active.id),
      detail: { action: 'item_rooms_sync_back', label: `「${entry.name}」单独设的房间写回价目表的支持房型`, itemId: row.itemId, before: entry.massageRoomTypes ?? null, after: nextTypes },
      ip: ctx.ip,
    });
  });
}

/**
 * 反向同步（三）：在「按摩项目分类」调整项目归类后，若门店已配置「房间 → 项目与房间」面板，
 * 将调整后的项目按新分类的面板设置同步回写支持房型。
 */
export async function syncGroupAssignToMassageTypes(deps: Deps, ctx: OpContext, itemIds: readonly number[]): Promise<void> {
  if (currentStoreId() !== DEFAULT_STORE_ID || itemIds.length === 0) return;
  const cols = await loadRoomMatrixColumns(deps.sql);
  // 只有当门店已在房间面板配过规则时，归类才按面板同步支持房型，避免未配面板的新店误扩宽
  if (!cols.some((c) => c.currentAllowed !== null)) return;
  await syncMatrixToMassageItems(deps, ctx, { onlyItemIds: itemIds });
}

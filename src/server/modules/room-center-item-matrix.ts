// 后台「房间 → 项目与房间」矩阵与单房型能做项目分类的保存与双向回写（由 room-center.ts 拆出以保持单文件职责清晰）。

import { z } from 'zod';
import type { RoomSource } from '@shared/room-center';
import { MAX_ITEM_CATEGORY_LENGTH, MAX_ROOM_ITEM_CATEGORIES, MAX_ROOM_ITEM_CATEGORY_ROOMS, normalizeRoomCenterRules, ROOM_CENTER_RULES_KEY } from '@shared/room-center-rules';
import { itemsColumnSource } from '@shared/room-waits';
import type { Deps, OpContext } from '../lib/context';
import { notFound, unprocessable } from '../lib/errors';
import { saveRuleSetting } from '../lib/rule-settings';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { itemCategoryOptions } from './item-room-groups';
import { diffTouchedMatrixGroups, runMassageTypesSync } from './price-catalog';
import { loadStoredRoomCenterRules } from './room-center-fees';

/** 这几种房型的设置回写价目表的支持房型（与 price-catalog/room-sync.ts 的 loadRoomMatrixColumns 同一范围） */
const isSyncedSource = (source: RoomSource) => source === 'service' || source === 'hall';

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

export async function saveRoomItemMatrixRules(deps: Deps, raw: unknown, ctx: OpContext): Promise<void> {
  const { types } = parse(ItemMatrixInput, raw);
  let diff: { touchedGroups: string[]; newlyConfiguredCategoryIds: number[] } = { touchedGroups: [], newlyConfiguredCategoryIds: [] };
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
        if ((t.categories !== null || t.preferred.length > 0) && !itemsColumnSource(c.source)) {
          throw unprocessable('ROOM_CATEGORY_NO_ITEMS', `「${c.name}」不是技师服务的房间、休息大厅、开单即占用的房，不设能做的项目`);
        }
        const off = t.categories === null ? [] : t.preferred.filter((p) => !t.categories!.includes(p));
        if (off.length) throw unprocessable('PREFERRED_NOT_ALLOWED', `「${c.name}」首选的「${off.join('、')}」要先能做`);
        if (t.categories === null) delete allowed[key];
        else allowed[key] = t.categories;
        if (t.preferred.length === 0) delete preferred[key];
        else preferred[key] = t.preferred;
      }
      // 回写价目表的支持房型只看技师服务的房间、休息大厅（#868）；开单即占用的（轰趴房、按小时收的足浴包房）只管排房，不回写（RF136）
      const syncTypes = types.filter((t) => isSyncedSource(byId.get(t.categoryId)!.source));
      const needKnown = syncTypes.some((t) => t.categories !== null && before.itemCategories[String(t.categoryId)] === undefined);
      const knownGroups = needKnown ? await itemCategoryOptions(tx) : [];
      diff = diffTouchedMatrixGroups(syncTypes, before.itemCategories, knownGroups);
      return normalizeRoomCenterRules({ ...before, itemCategories: allowed, itemPreferred: preferred });
    },
    ctx,
  );
  if (diff.touchedGroups.length > 0) await runMassageTypesSync(deps, ctx, '存「项目与房间」', diff);
}

/**
 * 店主 2026-12-15 需求 4：房型能做哪几类康美项目（存在房态中心规则里，按房型编号）。只管以后新登记、加的项目，已经在做的不动；
 * 项目自己配了可用房型、房间的照项目的
 */
export async function saveRoomItemCategoriesRules(deps: Deps, categoryId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { categories } = parse(ItemCategoriesInput, raw);
  let diff: { touchedGroups: string[]; newlyConfiguredCategoryIds: number[] } = { touchedGroups: [], newlyConfiguredCategoryIds: [] };
  await saveRuleSetting(
    deps.sql,
    ROOM_CENTER_RULES_KEY,
    loadStoredRoomCenterRules,
    async (before, tx) => {
      const [c] = await tx<{ source: RoomSource }[]>`SELECT source FROM room_categories WHERE id = ${categoryId} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
      if (!c) throw notFound('房型不存在，请刷新');
      if (categories !== null && !itemsColumnSource(c.source)) throw unprocessable('ROOM_CATEGORY_NO_ITEMS', '只有技师服务的房间、休息大厅、开单即占用的房能设能做的项目');
      const next = { ...before.itemCategories };
      if (categories === null) delete next[String(categoryId)];
      else next[String(categoryId)] = categories;
      if (isSyncedSource(c.source)) {
        const knownGroups = categories !== null && before.itemCategories[String(categoryId)] === undefined ? await itemCategoryOptions(tx) : [];
        diff = diffTouchedMatrixGroups([{ categoryId, categories }], before.itemCategories, knownGroups);
      }
      return normalizeRoomCenterRules({ ...before, itemCategories: next });
    },
    ctx,
  );
  if (diff.touchedGroups.length > 0) await runMassageTypesSync(deps, ctx, '存「项目与房间」', diff);
}

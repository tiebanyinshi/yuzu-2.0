// 后台「房间 → 项目与房间」矩阵与单房型能做项目分类的保存（MC2 / MC3 / MC4，店主 2026-12-31）：
//   · 按唯一项目分类 ID（item_room_groups.id）保存 itemCategoryIds 与 itemPreferredIds，同时刷齐 itemCategories / itemPreferred 名称镜像；
//   · 取消「不限 / 照价目表」隐式状态（MC4），每列显式存为数组（空数组 = 全部不能做）；
//   · 仅允许 venue_scope = 'room' 的分类进矩阵，拒绝浴区（pool_bath / bath_care）；
//   · 彻底移除双向回写价目表支持房型（runMassageTypesSync），排房唯一以各店矩阵为准。

import { z } from 'zod';
import type { RoomSource } from '@shared/room-center';
import { MAX_ITEM_CATEGORY_LENGTH, MAX_ROOM_ITEM_CATEGORIES, MAX_ROOM_ITEM_CATEGORY_ROOMS, normalizeRoomCenterRules, ROOM_CENTER_RULES_KEY } from '@shared/room-center-rules';
import { itemsColumnSource } from '@shared/room-waits';
import type { Deps, OpContext } from '../lib/context';
import { notFound, unprocessable } from '../lib/errors';
import { saveRuleSetting } from '../lib/rule-settings';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { itemRoomGroupOptions } from './item-room-groups';
import { loadStoredRoomCenterRules } from './room-center-fees';

const idList = () =>
  z
    .array(z.number().int().positive())
    .max(MAX_ROOM_ITEM_CATEGORIES, `一个房型最多勾 ${MAX_ROOM_ITEM_CATEGORIES} 类`)
    .transform((list) => [...new Set(list)]);

const nameList = () =>
  z
    .array(z.string().trim().min(1, '分类不能为空').max(MAX_ITEM_CATEGORY_LENGTH, `分类最长 ${MAX_ITEM_CATEGORY_LENGTH} 个字`))
    .max(MAX_ROOM_ITEM_CATEGORIES, `一个房型最多勾 ${MAX_ROOM_ITEM_CATEGORIES} 类`)
    .transform((list) => [...new Set(list)]);

const ItemCategoriesInput = z
  .object({
    categoryIds: idList().optional(),
    categories: nameList().optional(),
  })
  .refine((v) => v.categoryIds !== undefined || v.categories !== undefined, '请提供项目分类列表');

const MatrixColumnInput = z
  .object({
    categoryId: z.number().int().positive(),
    /** MC3 / MC4 主格式：按唯一项目分类 ID 显式列表 */
    categoryIds: idList().optional(),
    preferredIds: idList().optional(),
    /** 兼容过渡格式：按项目分类名称列表（自动解析为唯一 ID，不再接受 null 不限） */
    categories: nameList().optional(),
    preferred: nameList().optional(),
  })
  .refine((v) => v.categoryIds !== undefined || v.categories !== undefined, '请提供该房型可做的项目分类列表');

const ItemMatrixInput = z.object({
  types: z
    .array(MatrixColumnInput)
    .min(1, '没有要保存的房型')
    .max(MAX_ROOM_ITEM_CATEGORY_ROOMS, `一次最多存 ${MAX_ROOM_ITEM_CATEGORY_ROOMS} 个房型`)
    .refine((list) => new Set(list.map((t) => t.categoryId)).size === list.length, '同一个房型只能写一次'),
});

/** 解析一列的允许 ID 与首选 ID：校验全部属于在用且 venue_scope = 'room' 的唯一分类，且首选是允许的子集 */
function resolveColumnIds(
  roomName: string,
  t: { categoryIds?: number[]; preferredIds?: number[]; categories?: string[]; preferred?: string[] },
  groups: Awaited<ReturnType<typeof itemRoomGroupOptions>>,
): { allowedIds: number[]; preferredIds: number[]; allowedNames: string[]; preferredNames: string[] } {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const byName = new Map(groups.map((g) => [g.name, g]));

  const resolveList = (ids: number[] | undefined, names: string[] | undefined): number[] => {
    if (ids !== undefined) {
      for (const gid of ids) {
        const g = byId.get(gid);
        if (!g) throw notFound('有项目分类不存在或已删除，请刷新');
        if (g.venueScope !== 'room') throw unprocessable('ROOM_MATRIX_BATH_FORBIDDEN', `「${g.name}」是仅浴区分类，不能配置到房间矩阵`);
      }
      return ids;
    }
    const out: number[] = [];
    for (const name of names ?? []) {
      const g = byName.get(name);
      if (!g) throw notFound(`项目分类「${name}」不存在，请刷新`);
      if (g.venueScope !== 'room') throw unprocessable('ROOM_MATRIX_BATH_FORBIDDEN', `「${g.name}」是仅浴区分类，不能配置到房间矩阵`);
      if (!out.includes(g.id)) out.push(g.id);
    }
    return out;
  };

  const allowedIds = resolveList(t.categoryIds, t.categories);
  const preferredIds = resolveList(t.preferredIds, t.preferred);
  const off = preferredIds.filter((gid) => !allowedIds.includes(gid));
  if (off.length) {
    throw unprocessable('PREFERRED_NOT_ALLOWED', `「${roomName}」首选的「${off.map((gid) => byId.get(gid)!.name).join('、')}」要先能做`);
  }
  return {
    allowedIds,
    preferredIds,
    allowedNames: allowedIds.map((gid) => byId.get(gid)!.name),
    preferredNames: preferredIds.map((gid) => byId.get(gid)!.name),
  };
}

export async function saveRoomItemMatrixRules(deps: Deps, raw: unknown, ctx: OpContext): Promise<void> {
  const { types } = parse(ItemMatrixInput, raw);
  await saveRuleSetting(
    deps.sql,
    ROOM_CENTER_RULES_KEY,
    loadStoredRoomCenterRules,
    async (before, tx) => {
      const ids = types.map((t) => t.categoryId);
      const [found, groups] = await Promise.all([
        tx<{ id: number; name: string; source: RoomSource; groupDispatch: boolean }[]>`
          SELECT c.id, c.name, c.source, coalesce(g.dispatch_technician, false) AS group_dispatch
          FROM room_categories c
          LEFT JOIN room_groups g ON g.id = c.group_id AND g.active AND g.deleted_at IS NULL
          WHERE c.id IN ${tx(ids)} AND c.store_id = ${currentStoreId()} AND c.deleted_at IS NULL`,
        itemRoomGroupOptions(tx),
      ]);
      const byId = new Map(found.map((c) => [Number(c.id), c]));
      const allowedIdsMap = { ...before.itemCategoryIds };
      const prefIdsMap = { ...before.itemPreferredIds };
      const allowedNamesMap = { ...before.itemCategories };
      const prefNamesMap = { ...before.itemPreferred };

      for (const t of types) {
        const c = byId.get(t.categoryId);
        if (!c) throw notFound('有房型已经删了，请刷新');
        if (!itemsColumnSource(c.source, c.groupDispatch)) {
          throw unprocessable('ROOM_CATEGORY_NO_ITEMS', `「${c.name}」不是技师服务的房间、休息大厅、开单即占用的房，不设能做的项目`);
        }
        const resolved = resolveColumnIds(c.name, t, groups);
        const key = String(t.categoryId);
        allowedIdsMap[key] = resolved.allowedIds;
        allowedNamesMap[key] = resolved.allowedNames;
        if (resolved.preferredIds.length === 0) {
          delete prefIdsMap[key];
          delete prefNamesMap[key];
        } else {
          prefIdsMap[key] = resolved.preferredIds;
          prefNamesMap[key] = resolved.preferredNames;
        }
      }
      return normalizeRoomCenterRules({
        ...before,
        itemCategoryIds: allowedIdsMap,
        itemPreferredIds: prefIdsMap,
        itemCategories: allowedNamesMap,
        itemPreferred: prefNamesMap,
      });
    },
    ctx,
  );
}

export async function saveRoomItemCategoriesRules(deps: Deps, categoryId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(ItemCategoriesInput, raw);
  await saveRuleSetting(
    deps.sql,
    ROOM_CENTER_RULES_KEY,
    loadStoredRoomCenterRules,
    async (before, tx) => {
      const [[c], groups] = await Promise.all([
        tx<{ name: string; source: RoomSource; groupDispatch: boolean }[]>`
          SELECT c.name, c.source, coalesce(g.dispatch_technician, false) AS group_dispatch
          FROM room_categories c
          LEFT JOIN room_groups g ON g.id = c.group_id AND g.active AND g.deleted_at IS NULL
          WHERE c.id = ${categoryId} AND c.store_id = ${currentStoreId()} AND c.deleted_at IS NULL`,
        itemRoomGroupOptions(tx),
      ]);
      if (!c) throw notFound('房型不存在，请刷新');
      if (!itemsColumnSource(c.source, c.groupDispatch)) throw unprocessable('ROOM_CATEGORY_NO_ITEMS', '只有技师服务的房间、休息大厅、开单即占用的房能设能做的项目');
      const key = String(categoryId);
      const prevPrefIds = before.itemPreferredIds[key] ?? [];
      const resolved = resolveColumnIds(c.name, { categoryIds: input.categoryIds, categories: input.categories, preferredIds: [] }, groups);
      const keptPrefIds = prevPrefIds.filter((id) => resolved.allowedIds.includes(id));
      const groupMap = new Map(groups.map((g) => [g.id, g.name]));
      const allowedIdsMap = { ...before.itemCategoryIds, [key]: resolved.allowedIds };
      const allowedNamesMap = { ...before.itemCategories, [key]: resolved.allowedNames };
      const prefIdsMap = { ...before.itemPreferredIds };
      const prefNamesMap = { ...before.itemPreferred };
      if (keptPrefIds.length === 0) {
        delete prefIdsMap[key];
        delete prefNamesMap[key];
      } else {
        prefIdsMap[key] = keptPrefIds;
        prefNamesMap[key] = keptPrefIds.map((id) => groupMap.get(id) ?? '').filter(Boolean);
      }
      return normalizeRoomCenterRules({
        ...before,
        itemCategoryIds: allowedIdsMap,
        itemPreferredIds: prefIdsMap,
        itemCategories: allowedNamesMap,
        itemPreferred: prefNamesMap,
      });
    },
    ctx,
  );
}

// 物品分类与管法的公用取法（店主 2026-12-25，docs/DEPT_ASSETS.md 第 2.1 节）。
// 各处要按管法分开走的（耗用只列消耗的、耐用的盘点差异只看金额、商品的成本单列……）都从这里取，不自己拼。

import { DEFAULT_MANAGE_MODE, type ManageMode, type MaterialCategory } from '@shared/material-categories';
import type { Db, Fragment } from '../../db';

/**
 * 一样物料实际的管法：单独改的 → 小类的 → 消耗。
 * material、category 是查询里 materials 与 material_categories（LEFT JOIN … ON 小类.id = 物料.category_id）的别名。
 */
export function manageModeSql(db: Db, material = 'm', category = 'mc'): Fragment {
  return db`coalesce(${db(material)}.manage_mode, ${db(category)}.manage_mode, ${DEFAULT_MANAGE_MODE})`;
}

/** 几样物料实际的管法；没有的编号不在结果里 */
export async function manageModesOf(db: Db, materialIds: readonly number[]): Promise<Map<number, ManageMode>> {
  const ids = [...new Set(materialIds)];
  if (ids.length === 0) return new Map();
  const rows = await db<{ id: number; mode: ManageMode }[]>`
    SELECT m.id, ${manageModeSql(db)} AS mode
    FROM materials m LEFT JOIN material_categories mc ON mc.id = m.category_id WHERE m.id IN ${db(ids)}`;
  return new Map(rows.map((r) => [Number(r.id), r.mode]));
}

/** 分类表：按编码排；默认只要在用的 */
export async function listMaterialCategories(db: Db, opts: { withInactive?: boolean } = {}): Promise<MaterialCategory[]> {
  const rows = await db<MaterialCategory[]>`
    SELECT id, code, major_name, name, definition, contents, manage_mode, active, version
    FROM material_categories ${opts.withInactive ? db`` : db`WHERE active`} ORDER BY code`;
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

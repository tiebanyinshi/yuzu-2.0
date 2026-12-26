// 菜品草稿（店主 2026-12-11：门店模板「不用填完也能导，识别到多少导多少，导成草稿」，shared/dishes.ts 的 DISH_DRAFT_FIELDS）：
//   · 存在全公司的设置 dish_drafts：{ "菜的编号": ["价格", "出品档口", …] }（菜品是全公司的；不加表，
//     924 以后的三位迁移号都已有人预留）；
//   · 价格看菜现在的样子算：改了价（不再是先记的 1 分）就不算缺了；
//     小类、出品档口、分区在菜品编辑里保存一次就算补齐（页面上看得到这几样），导入时这一行写了那一项也算；
//   · 还缺东西的不能上架（单道、批量、导入的「售卖状态」、后台价目都一样）。
//
// 加锁：写的人都已持「菜品维护」咨询锁（导入、单道编辑、上架都在 runDishOp 里），读改写这一项设置不会两笔同时做；
// 后台价目上架时只读这一项（那一行项目已经 FOR UPDATE 锁住，草稿的标记只在「菜品维护」锁里删）。

import { sortTiers, type TierPrice } from '@shared/catalog';
import { dishDraftHowTo, dishDraftText, isDishDraftField, isDraftPrice, type DishDraftField } from '@shared/dishes';
import type { Db, Tx } from '../db';
import { unprocessable } from '../lib/errors';
import { settingRow, upsertSetting } from '../lib/store-settings';
import { pricesColumn } from './pricing';

export const DISH_DRAFTS_KEY = 'dish_drafts';

/** 存着的标记（没算价格、默认档口）：菜的编号 → 缺的几样 */
export async function loadDishDrafts(db: Db): Promise<Map<number, DishDraftField[]>> {
  const row = await settingRow<unknown>(db, DISH_DRAFTS_KEY);
  const value = row?.value;
  const out = new Map<number, DishDraftField[]>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[1-9][0-9]*$/.test(k) || !Array.isArray(v)) continue;
    const fields = [...new Set(v.filter(isDishDraftField))];
    if (fields.length) out.set(Number(k), fields);
  }
  return out;
}

/**
 * 改几道菜的标记：空数组或 null 的去掉（不再是草稿）；没给的菜原样。
 * 读改写之前锁住这一行设置（菜品理顺第 4 批起价目表切换生效建菜也写这一项，不持「菜品维护」锁，两边都在这一行上排队；
 * 这一行总是最后锁：菜品维护 → 价目表 → 菜 → 这一行）。还没有这一行的先插一条空的再锁
 */
export async function writeDishDrafts(tx: Tx, changes: ReadonlyMap<number, readonly DishDraftField[] | null>, staffId: number | null): Promise<void> {
  if (changes.size === 0) return;
  await tx`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (${DISH_DRAFTS_KEY}, '{}'::jsonb, now(), ${staffId}) ON CONFLICT (key) DO NOTHING`;
  await tx`SELECT key FROM settings WHERE key = ${DISH_DRAFTS_KEY} FOR UPDATE`;
  const now = await loadDishDrafts(tx);
  let changed = false;
  for (const [id, fields] of changes) {
    const before = now.get(id);
    if (fields && fields.length) {
      if (before && before.join() === fields.join()) continue;
      now.set(id, [...fields]);
      changed = true;
    } else if (before) {
      now.delete(id);
      changed = true;
    }
  }
  if (!changed) return;
  await upsertSetting(tx, DISH_DRAFTS_KEY, Object.fromEntries([...now].map(([id, fields]) => [String(id), fields])), staffId);
}

/** 去掉一道菜的几样标记（导入这一行写了、菜品编辑保存了）；这道菜本来不是草稿的什么都不做 */
export async function clearDishDraft(tx: Tx, id: number, fields: readonly DishDraftField[], staffId: number): Promise<void> {
  const before = (await loadDishDrafts(tx)).get(id);
  if (!before) return;
  const left = before.filter((f) => !fields.includes(f));
  if (left.length !== before.length) await writeDishDrafts(tx, new Map([[id, left]]), staffId);
}

/** 现在还缺的：价格改过了的不算（分组默认档口在第 3 批 3a 落到菜上，迁移 1041 起不再有） */
export function effectiveDraft(stored: readonly DishDraftField[] | undefined, dish: { prices: readonly { price: number }[] }): DishDraftField[] {
  if (!stored || stored.length === 0) return [];
  return stored.filter((f) => (f === '价格' ? isDraftPrice(dish.prices) : true));
}

/** 上架前（这道菜已锁住）：还缺东西的拒绝；不是草稿的什么都不查 */
export async function assertDraftComplete(db: Db, id: number): Promise<void> {
  const stored = (await loadDishDrafts(db)).get(id);
  if (!stored) return;
  const [row] = await db<{ name: string; prices: TierPrice[] }[]>`
    SELECT i.name, ${pricesColumn(db, { base: true })} AS prices FROM service_items i WHERE i.id = ${id}`;
  if (!row) return;
  const dish = { name: row.name, prices: sortTiers(row.prices) };
  const left = effectiveDraft(stored, dish);
  if (left.length) throw unprocessable('DISH_DRAFT', `「${dish.name}」是导入的${dishDraftText(left)}，补齐以前不能上架：${dishDraftHowTo(left)}`, { draft: left });
}

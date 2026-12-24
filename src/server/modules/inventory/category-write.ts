// 物品分类与 SKU 归类的共用写法（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.1 节）：操作编号、锁小类、取新编码、按 id 锁物料。
//
// 加锁（docs/LOCKING.md「物品分类与编码」）：操作编号的咨询锁 → 分类表的咨询锁（只有增改、导入小类要）→ 小类行（id 升序）→ 物料行（id 升序）。
// 库存收发只锁物料、不锁小类，所以小类一律排在物料前面。取新编码锁小类一行 FOR NO KEY UPDATE：两个人同时在一个小类里建 SKU 排队取号，
// 又不挡别的物料写入时外键要的 KEY SHARE。

import { CATEGORY_TEXT_MAX, categoryText, MATERIAL_SERIAL_DIGITS, type ManageMode } from '@shared/material-categories';
import type { Db, Tx } from '../../db';
import type { Actor } from '../../lib/context';
import { conflict, unprocessable } from '../../lib/errors';
import { assertNotFenced } from '../../lib/fences';
import { erpOpAbandoned } from '../erp-ops';

export type MaterialOpType = 'material_category' | 'material_save';

/**
 * 按编号查回：已经写过、内容一样的返回原来那条的编号；内容不一样或是别人的拒绝；没写过返回 null（编号的锁已经拿到）。
 * 排在所有会变的核对前面
 */
export async function replayOf(tx: Tx, key: string, opType: MaterialOpType, requestHash: string, actor: Actor): Promise<number | null> {
  await assertNotFenced(tx, key, opType, erpOpAbandoned);
  const [seen] = await tx<{ opType: string; requestHash: string; refId: number; staffId: number }[]>`
    SELECT op_type, request_hash, ref_id, staff_id FROM idempotency_keys WHERE key = ${key}`;
  if (!seen) return null;
  if (seen.opType !== opType || seen.requestHash !== requestHash || Number(seen.staffId) !== actor.id)
    throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一笔内容不同的修改上，请刷新页面后重新填写');
  return Number(seen.refId);
}

export const keepKey = (tx: Tx, key: string, opType: MaterialOpType, requestHash: string, refId: number, actor: Actor) =>
  tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${key}, ${opType}, ${requestHash}, ${refId}, ${actor.id})`;

export interface LockedCategory {
  id: number;
  code: string;
  majorName: string;
  name: string;
  manageMode: ManageMode;
  active: boolean;
  /** 归类以后写进物料文字分类的「大类/小类」 */
  text: string;
}

/** 锁小类（id 升序）：numbering = 要在里面取新编码；只归类的拿共享锁，挡住同时改名、停用 */
export async function lockCategories(tx: Tx, ids: readonly number[], numbering = false): Promise<Map<number, LockedCategory>> {
  const want = [...new Set(ids)].sort((a, b) => a - b);
  if (!want.length) return new Map();
  const rows = await tx<Omit<LockedCategory, 'text'>[]>`
    SELECT id, code, major_name, name, manage_mode, active FROM material_categories WHERE id IN ${tx(want)} ORDER BY id ${numbering ? tx`FOR NO KEY UPDATE` : tx`FOR SHARE`}`;
  if (rows.length !== want.length) throw unprocessable('CATEGORY_INVALID', '选的小类不存在，请刷新后重新选');
  return new Map(rows.map((r) => [Number(r.id), { ...r, id: Number(r.id), text: categoryText(r) }]));
}

export const inactiveCategory = (c: LockedCategory) => unprocessable('CATEGORY_INACTIVE', `小类「${c.code} ${c.name}」已经停用，请换一个`);

/** 「大类/小类」放得进物料的文字分类（数据库里最多 16 个字） */
export const categoryTextProblem = (majorName: string, name: string): string | null =>
  [...categoryText({ majorName, name })].length > CATEGORY_TEXT_MAX ? `大类和小类的名称加起来最多 ${CATEGORY_TEXT_MAX - 1} 个字` : null;

/**
 * 这个小类的下一个编码：接着用过的最大流水往下编，换过的旧编码也算用过。调用前已经锁住小类一行。
 * 流水到头了（旧表里可能有 999999 这样的号）就找中间最小的空号
 */
export async function nextMaterialCode(tx: Tx, category: LockedCategory): Promise<string> {
  const pattern = `^${category.code}[0-9]{${MATERIAL_SERIAL_DIGITS}}$`;
  const limit = 10 ** MATERIAL_SERIAL_DIGITS - 1;
  const used = tx`
    SELECT code FROM materials WHERE code ~ ${pattern}
    UNION SELECT f.code FROM materials m CROSS JOIN LATERAL unnest(m.former_codes) AS f (code) WHERE m.former_codes <> '{}' AND f.code ~ ${pattern}`;
  const [top] = await tx<{ n: number }[]>`SELECT coalesce(max(right(u.code, ${MATERIAL_SERIAL_DIGITS})::int), 0) AS n FROM (${used}) AS u`;
  let next = Number(top!.n) + 1;
  if (next > limit) {
    const [gap] = await tx<{ n: number }[]>`
      SELECT n FROM generate_series(1, ${limit}) AS n
      WHERE NOT EXISTS (SELECT 1 FROM (${used}) AS u WHERE right(u.code, ${MATERIAL_SERIAL_DIGITS})::int = n) ORDER BY n LIMIT 1`;
    if (!gap) throw unprocessable('CATEGORY_CODES_FULL', `小类「${category.code} ${category.name}」的流水号用完了，请另建一个小类`);
    next = Number(gap.n);
  }
  return `${category.code}${String(next).padStart(MATERIAL_SERIAL_DIGITS, '0')}`;
}

/** 换编码之前用过的旧编码不再给别的物品：不然按旧编码搜会搜出两样 */
export async function assertCodeNotFormer(db: Db, code: string, selfId: number | null) {
  const [other] = await db<{ code: string; name: string }[]>`
    SELECT code, name FROM materials WHERE former_codes <> '{}' AND former_codes @> ARRAY[${code}]::text[] AND id IS DISTINCT FROM ${selfId} ORDER BY id LIMIT 1`;
  if (other) throw conflict('CODE_FORMER', `编码 ${code} 是「${other.name}」（现在是 ${other.code}）换编码之前用过的，不能再给别的物品`);
}

/** 小类改了名：归在里面的物料，文字分类跟着写成新的「大类/小类」。先按 id 锁物料，返回改了几样 */
export async function syncCategoryText(tx: Tx, categoryIds: readonly number[]): Promise<number> {
  if (!categoryIds.length) return 0;
  const rows = await tx<{ id: number }[]>`
    SELECT m.id FROM materials m JOIN material_categories c ON c.id = m.category_id
    WHERE m.category_id IN ${tx([...categoryIds])} AND m.category <> c.major_name || '/' || c.name ORDER BY m.id FOR NO KEY UPDATE OF m`;
  if (!rows.length) return 0;
  await tx`
    UPDATE materials m SET category = c.major_name || '/' || c.name, updated_at = now()
    FROM material_categories c WHERE c.id = m.category_id AND m.id = ANY(${rows.map((r) => Number(r.id))}::bigint[])`;
  return rows.length;
}

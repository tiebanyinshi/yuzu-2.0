// 物品分类与 SKU 归类的共用写法（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.1 节）：操作编号、锁小类、取新编码、按 id 锁物料。
//
// 加锁（docs/LOCKING.md「物品分类与编码」）：操作编号的咨询锁 → 分类表的咨询锁（只有增改、导入小类要）→ 小类行（id 升序）→ 物料行（id 升序）。
// 库存收发只锁物料、不锁小类，所以小类一律排在物料前面。取新编码锁小类一行 FOR NO KEY UPDATE（整批归类换编码的锁好几行，也按 id 升序）：两个人同时在一个小类里建 SKU 排队取号，
// 又不挡别的物料写入时外键要的 KEY SHARE。

import { CATEGORY_TEXT_MAX, categoryText, isIssuedCode, MATERIAL_SERIAL_DIGITS, ownCodeIn, type ManageMode } from '@shared/material-categories';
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

/** 接着用过的最大流水往下给 count 个编码，编到头了从头找空号 */
export function codesAfter(category: Pick<LockedCategory, 'code' | 'name'>, used: ReadonlySet<number>, count: number): string[] {
  const limit = 10 ** MATERIAL_SERIAL_DIGITS - 1;
  const top = Math.max(0, ...used);
  const free: number[] = [];
  for (let n = top + 1; n <= limit && free.length < count; n += 1) free.push(n);
  for (let n = 1; n < top && free.length < count; n += 1) if (!used.has(n)) free.push(n);
  if (free.length < count) throw unprocessable('CATEGORY_CODES_FULL', `小类「${category.code} ${category.name}」的流水号不够用了，请另建一个小类`);
  return free.map((n) => `${category.code}${String(n).padStart(MATERIAL_SERIAL_DIGITS, '0')}`);
}

/**
 * 这个小类接下来的 count 个编码：停用的、换过的旧编码都算用过。调用前已经锁住小类一行。
 * 只看八位的，原来十位的不算
 */
export async function nextMaterialCodes(tx: Tx, category: LockedCategory, count: number): Promise<string[]> {
  const pattern = `^${category.code}[0-9]{${MATERIAL_SERIAL_DIGITS}}$`;
  const rows = await tx<{ n: number }[]>`
    SELECT right(u.code, ${MATERIAL_SERIAL_DIGITS})::int AS n FROM (
      SELECT code FROM materials WHERE code ~ ${pattern}
      UNION SELECT f.code FROM materials m CROSS JOIN LATERAL unnest(m.former_codes) AS f (code) WHERE m.former_codes <> '{}' AND f.code ~ ${pattern}
    ) AS u`;
  return codesAfter(category, new Set(rows.map((r) => Number(r.n))), count);
}
export const nextMaterialCode = async (tx: Tx, category: LockedCategory): Promise<string> => (await nextMaterialCodes(tx, category, 1))[0]!;

/** 分类表里有哪些小类编码（连停用的）：判断一个编码是不是已经按现在的规则发过（isIssuedCode） */
export const categoryCodes = async (db: Db): Promise<ReadonlySet<string>> => new Set((await db<{ code: string }[]>`SELECT code FROM material_categories`).map((c) => c.code));

/**
 * 改完小类以后的编码（店主 2026-12-27「修改分类就生成新的SKU编码」）：换了小类、或点了换编码的，用这个小类的编码——
 * 自己在这个小类用过的拿回来，没有就发新号；小类没动的照旧。category 要先锁住（numbering）
 */
export async function codeAfterClassify(
  tx: Tx,
  before: { code: string; formerCodes: string[]; categoryId: number | null },
  category: LockedCategory | null | undefined,
  recode: boolean,
): Promise<string> {
  if (!category || (!recode && Number(before.categoryId) === category.id)) return before.code;
  return ownCodeIn(before, category.code) ?? (await nextMaterialCode(tx, category));
}

/** 发过的八位编码不能手工改；多半是页面打开以后别人刚换了小类，编码跟着换了 */
export async function assertCodeNotIssued(db: Db, current: string) {
  if (isIssuedCode(current, await categoryCodes(db))) throw conflict('CODE_ISSUED', `编码 ${current} 是系统按小类编的，不能手工改；刚换过小类的请刷新页面再改别的`);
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

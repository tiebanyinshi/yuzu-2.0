/** 入库台账、出入库台账两种导入：表里写的供应商、物料对到档案 */
import type { Db } from '../../db';

/** 按编码（不分大小写）找物料的表：换过编码的，表里写旧编码照样对得上；现在的编码优先 */
export function byMaterialCode<T extends { code: string; formerCodes?: readonly string[] }>(rows: readonly T[]): Map<string, T> {
  const key = (code: string) => code.trim().toUpperCase();
  return new Map([...rows.flatMap((r) => (r.formerCodes ?? []).map((c) => [key(c), r] as const)), ...rows.map((r) => [key(r.code), r] as const)]);
}

/** 按编号（不分大小写）、名称查；同名的都给出来，由调用处按规格分或请填表的人写编号 */
export function codeNameIndex<T extends { code: string; name: string; formerCodes?: readonly string[] }>(rows: T[]) {
  const byCode = byMaterialCode(rows);
  const byName = new Map<string, T[]>();
  for (const r of rows) byName.set(r.name.trim(), [...(byName.get(r.name.trim()) ?? []), r]);
  return { code: (text: string) => byCode.get(text.toUpperCase()) ?? null, named: (text: string) => byName.get(text) ?? [] };
}

/** 表里的「供应商」可以写编号或名称；查不到、有重名的把话写进这一行的问题里（missingHint 接在「不在供应商档案里」后面） */
export async function supplierMatcher(db: Db, missingHint = '') {
  const index = codeNameIndex(await db<{ id: number; code: string; name: string }[]>`SELECT id, code, name FROM suppliers WHERE active`);
  return (text: string, issues: string[]) => {
    const exact = index.code(text);
    if (exact) return exact;
    const found = index.named(text);
    if (found.length === 1) return found[0]!;
    if (found.length > 1) issues.push(`供应商：档案里有 ${found.length} 个「${text}」，请写供应商编号（${found.map((s) => s.code).join('、')}）`);
    else issues.push(`供应商：「${text}」不在供应商档案里（或已停用）${missingHint}`);
    return null;
  };
}

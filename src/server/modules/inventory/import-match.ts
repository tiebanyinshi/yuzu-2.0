/** 表格导入：表里写的物料对到档案 */

/** 按编码（不分大小写）找物料的表：换过编码的，表里写旧编码照样对得上；现在的编码优先 */
export function byMaterialCode<T extends { code: string; formerCodes?: readonly string[] }>(rows: readonly T[]): Map<string, T> {
  const key = (code: string) => code.trim().toUpperCase();
  return new Map([...rows.flatMap((r) => (r.formerCodes ?? []).map((c) => [key(c), r] as const)), ...rows.map((r) => [key(r.code), r] as const)]);
}

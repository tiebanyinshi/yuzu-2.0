// 物料导入：表里公式坏了的格子（#REF!、#N/A……）单独说清楚（店主 2026-12-26「把提示改清楚」，docs/ERP_V11.md 第 4.4 节）。
// 原来当成普通文字去核对：价格的说「#REF!」不对，名称的真的建出一样叫「#REF!」的东西。
//   · 说明性质的列（品牌、备注、默认供应商……）坏了：这一格当没填，照导，提醒；
//   · 其余的列坏了：这一行不导，写明哪一列的公式坏了，由它带出来的别的问题不再重复。
// 系统不读的列（库存单位成本这类）坏了不管。只做纯函数，不碰数据库。

import { formulaError } from '@shared/formula-errors';
import { MATERIAL_QUOTE_COLUMNS, type MaterialImportFormulaError } from '@shared/inventory';
import type { Sheet } from '../../lib/sheet-read';
import type { ImportLine, MaterialSheetFormat } from '../../spreadsheets/inventory/material-import-format';

/** 坏了不拦这一行的列（规范名） */
const SOFT = new Set('品牌 管理类型 默认供应商 库位 备注 常用部门 默认仓库 是否可售 采购周期（天） 最小采购量 会计科目 使用对象 采购状态 区域 用途 处理结果'.split(' '));
const QUOTE = new Set<string>(MATERIAL_QUOTE_COLUMNS);

interface BadCell {
  /** 表头写的列名 */
  column: string;
  /** 认列用的规范名（一列可能对着几个） */
  names: string[];
  error: string;
  blocks: boolean;
  quote: boolean;
}
export interface FormulaErrors {
  /** 不拦的那几格清空以后的行 */
  rows: Sheet['rows'];
  byRow: Map<number, BadCell[]>;
}

export function findFormulaErrors(sheet: Pick<Sheet, 'header' | 'rows'>, fmt: MaterialSheetFormat, quoteMode: boolean): FormulaErrors {
  const reads = new Map<number, string[]>();
  // 《SKU 录入》表的编码、流水号多半是公式，系统不按它们编号（ES79）：坏了不管
  const unread = (name: string) => (!quoteMode && QUOTE.has(name)) || (fmt.kind === 'sku' && (name === '编码' || name === '流水号'));
  for (const [name, i] of fmt.col) if (!unread(name)) reads.set(i, [...(reads.get(i) ?? []), name]);
  const byRow: FormulaErrors['byRow'] = new Map();
  const rows = sheet.rows.map((r) => {
    const bad: BadCell[] = [];
    const cells = [...r.cells];
    for (const [i, names] of reads) {
      const error = formulaError(r.cells[i]);
      if (!error) continue;
      const column = (sheet.header[i] ?? '').replace(/[\s*＊]/g, '');
      const blocks = !names.every((n) => SOFT.has(n));
      bad.push({ column, names, error, blocks, quote: names.some((n) => QUOTE.has(n)) });
      cells[i] = blocks ? error : '';
    }
    if (!bad.length) return r;
    byRow.set(r.row, bad);
    return { ...r, cells };
  });
  return { rows, byRow };
}

/** 按列、按哪一种坏法合起来，给页面写一次怎么改；已经有了、跳过的行不算（它们本来就不看资料） */
export function sumFormulaErrors(byRow: FormulaErrors['byRow'], skipped: ReadonlySet<number>): MaterialImportFormulaError[] {
  const sums = new Map<string, MaterialImportFormulaError>();
  for (const [row, bad] of byRow) {
    if (skipped.has(row)) continue;
    for (const { column, error, blocks } of bad) {
      const key = `${column}|${error}`;
      sums.set(key, { column, error, blocks, rows: (sums.get(key)?.rows ?? 0) + 1 });
    }
  }
  return [...sums.values()];
}

const say = (b: BadCell) => `${b.column}的公式坏了，表里是 ${b.error}`;

/** 一行的问题：先说坏了的格子，由它带出来的（「#REF!」不对、没这个小类……）去掉。同一行可以再过一遍，不会重复 */
export function sayFormulaErrors(problems: readonly string[], bad: readonly BadCell[] | undefined): string[] {
  const hard = (bad ?? []).filter((b) => b.blocks);
  if (!hard.length) return [...problems];
  const own = hard.map(say);
  // 坏了的名称、单位清掉以后，再核一遍会说「请填写物料名称」：也是它带出来的
  const caused = (p: string) => hard.some((b) => p.includes(b.error) || [b.column, ...b.names].some((n) => p.startsWith(n) || (p.startsWith('请填写') && p.includes(n))));
  return [...own, ...problems.filter((p) => !own.includes(p) && !caused(p))];
}
/** 只看报价那几列（编码已有、物品不动的行，只剩报价要核对） */
export const sayQuoteFormulaErrors = (problems: readonly string[], bad: readonly BadCell[] | undefined) =>
  sayFormulaErrors(
    problems,
    bad?.filter((b) => b.quote),
  );

/** 读完一行以后：写明坏了的格子；坏的编码、名称、单位这些清掉，免得几行都是「#REF!」被当成同一样、重复的编码 */
export function markFormulaErrors(l: ImportLine, bad: readonly BadCell[] | undefined) {
  if (!bad) return;
  l.problems = sayFormulaErrors(l.problems, bad);
  l.warnings.push(...bad.filter((b) => !b.blocks).map((b) => `${say(b)}，没带进来`));
  for (const k of ['code', 'oldCode', 'name'] as const) if (formulaError(l[k])) l[k] = '';
  for (const k of ['category', 'specification', 'inventoryUnit', 'purchaseUnit', 'issueUnit', 'barcode'] as const) if (formulaError(l.patch[k])) l.patch[k] = null;
}

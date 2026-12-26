// 旧货的表里公式坏了的格子（#REF!、#N/A……，店主 2026-12-26「旧货入库、旧货出库的导入也加上这个提示」，docs/OLD_STOCK.md 第 2 节）。
// 格子里照样留着 #REF! 给库管看，改掉就好了：不另外记状态。
//   · 名称、规格、单位、数量、日期、部门坏了：这一行要改；
//   · 单价、存放位置、小类、SKU 编码、备注坏了：当没填，不挡这一行。
import { formulaError } from '@shared/formula-errors';
import type { MaterialImportFormulaError } from '@shared/inventory';
import { OLD_STOCK_COL_LABELS, OLD_STOCK_COLS, type OldStockCol, type OldStockWay } from '@shared/old-stock';
import type { ColumnMap, JudgedRow, OldRow } from './rows';

const BLOCKS: readonly OldStockCol[] = ['name', 'spec', 'unit', 'qty', 'date', 'dept'];

export interface BrokenCell {
  col: OldStockCol;
  /** #REF! 这样的统一写法 */
  error: string;
  blocks: boolean;
}
const textOf = (r: OldRow, col: OldStockCol): string => {
  if (col === 'category') return r.categoryId === undefined ? r.categoryText : '';
  // 部门选过了就不看表里写的
  if (col === 'dept') return r.dept === null ? r.deptText : '';
  return r[col];
};
/** 这一行哪几格的公式坏了 */
export const brokenCells = (r: OldRow, way: OldStockWay): BrokenCell[] =>
  OLD_STOCK_COLS[way].flatMap((col) => {
    const error = formulaError(textOf(r, col));
    return error ? [{ col, error, blocks: BLOCKS.includes(col) }] : [];
  });
/** 公式坏了的当没填 */
export const unlessBroken = (text: string) => (formulaError(text) ? '' : text.trim());

/** 「单位、数量的公式坏了，表里是 #REF!」 */
export const sayBroken = (cells: readonly BrokenCell[]) => `${cells.map((c) => OLD_STOCK_COL_LABELS[c.col]).join('、')}的公式坏了，表里是 ${[...new Set(cells.map((c) => c.error))].join('、')}`;

export interface BrokenColumn extends MaterialImportFormulaError {
  col: OldStockCol;
}
/** 还没改掉的按列合起来，给明细上面写一次为什么、怎么改；列名照表头写 */
export function sumBroken(rows: readonly JudgedRow[], header: readonly string[], map: ColumnMap): BrokenColumn[] {
  const sums = new Map<string, BrokenColumn>();
  for (const { judged } of rows) {
    for (const { col, error, blocks } of judged.broken) {
      const column = (map[col] === null ? '' : (header[map[col]] ?? '').replace(/[\s*＊]/g, '')) || OLD_STOCK_COL_LABELS[col];
      const key = `${column}|${error}`;
      sums.set(key, { col, column, error, blocks, rows: (sums.get(key)?.rows ?? 0) + 1 });
    }
  }
  return [...sums.values()];
}

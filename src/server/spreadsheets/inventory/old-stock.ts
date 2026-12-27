import { guessColumns, isTotalRow, looksLikeHeader, OLD_STOCK_MAX_ROWS, type OldStockSheet, type OldStockTable, type OldStockWay } from '@shared/old-stock';
import { unprocessable } from '../../lib/errors';
import { openExcel, readSheets } from '../../lib/sheet-read';
import type { ImportFile } from '../import-sheets';

// ───────────────────────── 读表格 ─────────────────────────

/** 单元格是数字的，表里常存成 12.300000000000001 这样的浮点尾巴：收成最多 6 位小数再给页面 */
const cleanNumber = (t: string) => (/^-?\d+\.\d{7,}$/.test(t) || /^-?\d+(\.\d+)?e[+-]?\d+$/i.test(t) ? String(Math.round(Number(t) * 1e6) / 1e6) : t);

/** 读库管的表格：各工作表的表头与行原样给页面，列由页面按表头猜好、库管可以改。认不出表头的表当第一行就是表头 */
export function readOldStockTable(f: ImportFile, way: OldStockWay): OldStockTable {
  const isHeader = (cells: string[]) => looksLikeHeader(cells, way);
  const excel = f.csv === undefined ? openExcel(f.xlsxBase64!, { maxRow: 20_000, maxCols: 200, maxCells: 200_000 }) : null;
  const read = (findHeader: (cells: string[]) => boolean) => (excel ? excel.all({ findHeader }) : readSheets(f, { findHeader }));
  // 有一张认得出表头，就只看认得出的（空白表格里的「小类」那张不是要录的货）；都认不出才把第一行有字的当表头，让库管自己选列
  const titled = read(isHeader).filter((s) => isHeader(s.header));
  const sheetsOf = titled.length ? titled : read((cells) => cells.filter(Boolean).length >= 2);
  // 「录入示例」里是演示的行，不是仓库里的货
  const found = sheetsOf.filter((s) => s.header.length > 0 && s.rows.length > 0 && !/示例|样例/.test(s.name));
  if (found.length === 0) throw unprocessable('IMPORT_EMPTY', '表格里没有找到要录的行：第一行放表头（名称、单位、数量），下面一行一样');
  const sheets: OldStockSheet[] = found.map((s) => {
    const guess = guessColumns(s.header, way);
    return {
      name: s.name,
      header: s.header,
      guess,
      rows: s.rows
        .map((r) => ({ row: r.row, cells: r.cells.map(cleanNumber) }))
        .filter((r) => r.cells.some((c) => c !== '') && !(guess.name !== null && isTotalRow(r.cells[guess.name] ?? '')) && !r.cells.some((c) => isTotalRow(c))),
    };
  });
  const most = Math.max(...sheets.map((s) => s.rows.length));
  if (most > OLD_STOCK_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一次最多录 ${OLD_STOCK_MAX_ROWS} 行，这张表有 ${most} 行：请分成几个文件`);
  return { sheets };
}

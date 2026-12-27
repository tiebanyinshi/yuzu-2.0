import { DISH_SHEET_HEAD, DISH_SHEET_NAME, DISH_SHEET_NOTES_NAME, MAX_DISH_SHEET_ROWS } from '@shared/dish-sheet';
import { DRINK_IMPORT_COLUMNS, MAX_DRINK_IMPORT_ROWS, type DrinkImportField } from '@shared/drink-card';
import { importHeadKey } from '@shared/space-import';
import { TABLE_IMPORT_ALIASES } from '@shared/tables-import';
import { unprocessable } from '../lib/errors';
import { readSheet } from '../lib/sheet-read';
import type { ImportFile } from './import-sheets';

export const EXPORT_STAMP = '导出时间（上传时核对用，不要改）';

export function readDishSheet(f: ImportFile) {
  let exportedAt: string | null = null;
  const sheet = readSheet(f, {
    sheetName: DISH_SHEET_NAME,
    anySheet: true,
    findHeader: (cells) => cells.includes(DISH_SHEET_HEAD.code) && cells.includes(DISH_SHEET_HEAD.name),
    xlsxLimits: { maxRow: MAX_DISH_SHEET_ROWS + 20, maxCols: 80, maxSheets: 4 },
    onWorkbook: (book) => {
      const ws = book.sheets.find((x) => x.name.trim() === DISH_SHEET_NOTES_NAME);
      for (const line of ws?.rows.values() ?? []) {
        if ((line.get(0)?.value ?? '').trim() === EXPORT_STAMP) exportedAt = (line.get(1)?.value ?? '').trim() || null;
      }
    },
  });
  return { sheet, exportedAt };
}

const tableNames = TABLE_IMPORT_ALIASES['桌号'].map(importHeadKey);
export const readTables = (f: ImportFile) => readSheet(f, { findHeader: (cells) => cells.some((c) => tableNames.includes(importHeadKey(c))), anySheet: true });

/** 表头比对：去掉空格、星号，不分大小写 */
const headKey = (s: string) => s.replace(/[\s*＊]/g, '').toLowerCase();
const columnKeys = (c: (typeof DRINK_IMPORT_COLUMNS)[number]) => [c.name, ...(c.aliases ?? [])].map(headKey);
const ID_KEYS = DRINK_IMPORT_COLUMNS.filter((c) => c.key === 'sku' || c.key === 'menu').flatMap(columnKeys);
export interface SheetRow {
  row: number;
  values: Partial<Record<DrinkImportField, string>>;
}
export interface DrinkSheet {
  /** 表里有哪几列（没有的列不改那一项） */
  columns: Set<DrinkImportField>;
  rows: SheetRow[];
}

/** 读表（纯计算，事务外）：认表头、按列取格子 */
export function readDrinkSheet(f: ImportFile): DrinkSheet {
  const sheet = readSheet(f, { findHeader: (cells) => cells.some((c) => ID_KEYS.includes(headKey(c))), anySheet: true });
  const at = new Map<DrinkImportField, number>();
  for (const c of DRINK_IMPORT_COLUMNS) {
    const i = sheet.header.findIndex((h) => columnKeys(c).includes(headKey(h)));
    if (i >= 0) at.set(c.key, i);
  }
  if (!at.has('menu') && !at.has('sku')) {
    throw unprocessable('IMPORT_COLUMNS', '表头里找不到「菜单名称」或「SKU编码」：请用「下载模板」的表，表头在填写须知下面一行');
  }
  if ([...at.keys()].every((k) => k === 'menu' || k === 'sku')) {
    throw unprocessable(
      'IMPORT_COLUMNS',
      `表里只有饮品名称、没有要导入的资料列（${DRINK_IMPORT_COLUMNS.slice(2)
        .map((c) => c.name)
        .join('、')}）`,
    );
  }
  if (sheet.rows.length === 0) throw unprocessable('IMPORT_EMPTY', '表里没有饮品：表头下面一行起，一行写一款');
  if (sheet.rows.length > MAX_DRINK_IMPORT_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一次最多导入 ${MAX_DRINK_IMPORT_ROWS} 款，这份有 ${sheet.rows.length} 行，请分成几份`);
  return {
    columns: new Set(at.keys()),
    rows: sheet.rows.map((r) => ({ row: r.row, values: Object.fromEntries([...at].map(([k, i]) => [k, (r.cells[i] ?? '').trim()])) })),
  };
}

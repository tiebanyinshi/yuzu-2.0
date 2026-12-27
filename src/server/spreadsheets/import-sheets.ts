// 表头识别、日期列和公式检查依赖函数，只在子进程里运行，主进程只拿最后选中的行。
import { isRoomListHeader } from '@shared/room-list-import';
import { isTableListHeader, retiredImportOf, spaceImportKindOf } from '@shared/space-import';
import { PAYROLL_MAX_ROWS, PAYSLIP_MAX_FIELDS } from '@shared/oa-payroll';
import { unprocessable } from '../lib/errors';
import { readSheet, type Sheet } from '../lib/sheet-read';
import { skuOptions, productOptions } from './product-columns';
import type { XlsxWorkbook } from '../lib/xlsx-read';
import { pictureSha, sheetPictures, type SheetPictures } from './inventory/material-pictures';
import { colName } from '../lib/xlsx';
import { isMaterialHeader, materialFormat } from './inventory/material-import-format';

export type ImportFile = { csv?: string; xlsxBase64?: string };
export type ImportLayout =
  | 'space'
  | 'room-list'
  | 'product'
  | 'sku'
  | {
      /** 每项都要找到。一个名字有多种写法时把这些写法放在同一项里。 */
      required?: readonly (string | readonly string[])[];
      dateColumns?: string[];
      headerScan?: number;
      anySheet?: boolean;
    };

export function readImportSheet(file: ImportFile, layout: ImportLayout): Sheet {
  if (layout === 'space') return readSheet(file, { findHeader: (cells) => spaceImportKindOf(cells) !== null || retiredImportOf(cells) !== null || isTableListHeader(cells), anySheet: true });
  if (layout === 'room-list') return readSheet(file, { findHeader: isRoomListHeader, anySheet: true });
  if (layout === 'product') return readSheet(file, productOptions);
  if (layout === 'sku') return readSheet(file, skuOptions);
  const { required, ...options } = layout;
  return readSheet(file, {
    ...options,
    findHeader: required ? (cells) => required.every((names) => (typeof names === 'string' ? cells.includes(names) : names.some((name) => cells.includes(name)))) : undefined,
  });
}

/** 读表；带图的一起找出每一行放了哪几张 */
export function readMaterialSheet(f: { csv?: string; xlsxBase64?: string; mediaKey?: string }): Sheet & { pics: SheetPictures } {
  let book: XlsxWorkbook | null = null;
  const sheet = readSheet(f, {
    findHeader: isMaterialHeader,
    headerScan: 12,
    anySheet: true,
    xlsxLimits: { floatingImages: true },
    onWorkbook: (b) => {
      book = b;
    },
    // 报价的有效期在 Excel 里多半是日期格子：按日期读成 2026-12-31
    dateColumnsFor: (header) => {
      const i = materialFormat(header).col.get('价格有效期至');
      return [i === undefined ? null : header[i]];
    },
  });
  return { ...sheet, sha256: pictureSha(sheet.sha256, f.mediaKey ?? ''), pics: sheetPictures(book, sheet) };
}

const isHeader = (cells: string[]) => cells.includes('姓名') && cells.includes('工号');
const PAYROLL_XLSX_LIMITS = {
  // 解压后 12 MiB：2000 行 × 40 多列的正常工资表也就几 MB
  maxTotal: 12 * 1024 * 1024,
  maxCells: (PAYROLL_MAX_ROWS + 20) * (PAYSLIP_MAX_FIELDS + 20),
  // 坐标也限住：读表按行号、列号铺成数组，稀疏的大坐标会把内存撑爆（Codex 审查 6190bd4）
  maxRow: PAYROLL_MAX_ROWS + 20,
  maxCols: PAYSLIP_MAX_FIELDS + 20,
  // 解析前先数结构（元素 + 属性），空行、无关属性都算（Codex 安全审查 503f199、f6c14e7）；只读第一张表。
  // 30 万：2000 行 × 60 列、带 WPS 常见行属性的正常工资表约 19 万（复核 139c8f5：80 万时最坏情况一次要算约 1.8 秒）
  maxNodes: 300_000,
  maxSheets: 1,
};

/**
 * 读上传的工资表。有公式却没存计算结果的单元格整份拒绝（Codex 审查 940087b）：读出来会是空的，整张替换时就把原来的金额清掉了；
 * 请先在 Excel 里重新计算、保存（Excel、WPS 保存时都会存结果）
 */
export function readPayrollSheet(f: { xlsxBase64: string }): Sheet {
  // 只解析一次，在同一份解析结果里查公式；工资表用更紧的上限（解压后 12 MiB、表头加 2000 行 × 60 列以内），
  // 不让一份异常文件把整个服务的内存撑爆（Codex 安全审查 a205c7f）
  return readSheet(f, {
    findHeader: isHeader,
    xlsxLimits: PAYROLL_XLSX_LIMITS,
    onWorkbook: (book) => {
      for (const line of book.sheets[0]?.rows.values() ?? [])
        for (const c of line.values())
          // 没有存结果时读出来是 null；算出空字符串（t="str" 配 <v></v>）是存了结果的，照常读（Codex 审查 2601251）
          if (c.formula !== null && c.value === null)
            throw unprocessable('IMPORT_FILE_INVALID', `${colName(c.col)}${c.row} 是公式、文件里没有算好的结果：请在 Excel 里重新计算（或打开后直接保存）再上传`);
    },
  });
}

// 导入文件读取（v0.7.12 起供应商与期初未付导入用，v0.7.14 抽出来给空间台账导入共用）：
// CSV（浏览器已按 UTF-8 / GBK 识别成文字）或 Excel（.xlsx 原文件，读第一个工作表）；第一行是表头，按列名找。
// 供应链二次整改（docs/ERP_ROUND2.md）：表头上面有标题行的（集采最终版）可以给 findHeader，在前几行里找表头；
// Excel 单元格带的超链接一起读出来（links，与 cells 一一对应）。

import { createHash } from 'node:crypto';
import { parseCsvRecords, unclosedQuoteMessage, type CsvRecord } from '@shared/csv-read';
import { unprocessable } from './errors';
import { colName } from './xlsx';
import { readXlsx, serialToDate, XlsxReadError, type XlsxLimits, type XlsxWorkbook } from './xlsx-read';

/** 与导入批次留存的摘要一致。CSV 包含原始 BOM，Excel 取解码后的文件字节。 */
export const sheetDigest = (raw: string | Buffer) => createHash('sha256').update(raw).digest('hex');

export interface Sheet {
  sha256: string;
  /** Excel 读的是哪一张工作表（CSV 没有） */
  name?: string;
  header: string[];
  /** 表头在文件里的第几行 */
  headerRow: number;
  /** 文件行号（表头是第 1 行）→ 单元格；links：单元格带的超链接地址（CSV 没有） */
  rows: { row: number; cells: string[]; links: (string | null)[] }[];
}

export interface SheetOptions {
  /** 这几列是日期：Excel 存成序号的换成 YYYY-MM-DD */
  dateColumns?: string[];
  /**
   * 读出表头以后再定哪几列是日期（与 dateColumns 合在一起）：列是按同义词认的、页面上手动对的、或这个账户记住的，
   * 表头写法不一定在固定的名单里（如「交易日期（年/月/日）」「Txn Date」）——8.0.21 Codex 审查后补
   */
  dateColumnsFor?: (header: string[]) => (string | null | undefined)[];
  /** 表头是哪一行：在前 headerScan 行（默认 10）里找第一行满足的；不给就是第一行有内容的 */
  findHeader?: (cells: string[]) => boolean;
  headerScan?: number;
  /** Excel 不只看第一张：用第一张在前 headerScan 行里找得到表头（findHeader）的工作表 */
  anySheet?: boolean;
  /** Excel 有这个名字（去首尾空格）的工作表就读它，没有再照 anySheet / 第一张（供应商模版导入：一个文件两张表分别读） */
  sheetName?: string;
  /** Excel 的读表上限（不给用默认的） */
  xlsxLimits?: XlsxLimits;
  /** 拿到解析好的工作簿再看一眼（如核对公式有没有存结果），不用再解析一遍 */
  onWorkbook?: (book: XlsxWorkbook) => void;
}

/** 按 RFC 4180 读 CSV（实现在 @shared/csv-read，页面预览与服务端共用）；引号没有配对时整份拒绝 */
export function parseCsv(text: string): CsvRecord[] {
  const { records, unclosedQuoteLine } = parseCsvRecords(text);
  if (unclosedQuoteLine !== null) throw unprocessable('IMPORT_FILE_INVALID', unclosedQuoteMessage(unclosedQuoteLine));
  return records;
}

function isHeaderRow(opts: SheetOptions, cells: string[], index: number) {
  return !opts.findHeader || (index < (opts.headerScan ?? 10) && opts.findHeader(cells.map((c) => c.trim())));
}

export function readSheet(f: { csv?: string; xlsxBase64?: string }, options: string[] | SheetOptions = []): Sheet {
  const opts: SheetOptions = Array.isArray(options) ? { dateColumns: options } : options;
  if (f.csv !== undefined) {
    // 空行（包括只有逗号的行）不算数据，与 Excel 一样跳过
    const records = parseCsv(f.csv.replace(/^\ufeff/, '')).filter((r) => r.cells.some((c) => c !== ''));
    if (records.length === 0) throw unprocessable('IMPORT_EMPTY', '文件是空的');
    const at = records.findIndex((r, i) => isHeaderRow(opts, r.cells, i));
    const head = records[at < 0 ? 0 : at]!;
    const rest = records.slice((at < 0 ? 0 : at) + 1);
    return {
      sha256: sheetDigest(f.csv),
      header: head.cells.map((c) => c.trim()),
      headerRow: head.line,
      rows: rest.map((r) => ({ row: r.line, cells: r.cells, links: r.cells.map(() => null) })),
    };
  }
  return openExcel(f.xlsxBase64!, opts.xlsxLimits).first(opts);
}

/** 同一份 Excel 可按几种表头取表（供应商两张表、旧库存手动对列）。只解压一次，整份共用同一个读取上限。 */
export function openExcel(xlsxBase64: string, limits?: XlsxLimits) {
  const buf = Buffer.from(xlsxBase64, 'base64');
  let book;
  try {
    book = readXlsx(buf, limits);
  } catch (error) {
    if (error instanceof XlsxReadError) throw unprocessable('IMPORT_FILE_INVALID', error.message);
    throw error;
  }

  const sha256 = sheetDigest(buf);

  return {
    names: book.sheets.map((sheet) => sheet.name.trim()),
    first(opts: Omit<SheetOptions, 'xlsxLimits'>): Sheet {
      opts.onWorkbook?.(book);
      const dateColumns = opts.dateColumns ?? [];
      const isHeader = (cells: string[], index: number) => isHeaderRow(opts, cells, index);
      const first = book.sheets[0];
      if (!first) throw unprocessable('IMPORT_EMPTY', 'Excel 文件里没有工作表');
      // anySheet：从第一张起找第一张认得出表头的（物资编码总表这类，前面可能有说明页）；都认不出照旧用第一张
      const named = opts.sheetName === undefined ? undefined : book.sheets.find((ws) => ws.name.trim() === opts.sheetName);
      let sheet = named ?? first;
      let scanned = scanSheet(sheet, isHeader, opts.headerScan);
      if (!named && opts.anySheet && opts.findHeader && scanned.found === undefined) {
        for (const ws of book.sheets.slice(1)) {
          const candidate = scanSheet(ws, isHeader, opts.headerScan);
          if (candidate.found === undefined) continue;
          sheet = ws;
          scanned = candidate;
          break;
        }
      }
      if (scanned.filled.length === 0) throw unprocessable('IMPORT_EMPTY', '文件是空的');
      return { sha256, name: sheet.name, ...sheetRows(sheet, scanned, dateColumns, opts) };
    },
    all(opts: Omit<SheetOptions, 'xlsxLimits'> & { findHeader: (cells: string[]) => boolean }): (Sheet & { name: string })[] {
      opts.onWorkbook?.(book);
      if (!book.sheets.length) throw unprocessable('IMPORT_EMPTY', 'Excel 文件里没有工作表');
      const isHeader = (cells: string[], index: number) => isHeaderRow(opts, cells, index);
      return book.sheets.map((ws) => {
        const scanned = scanSheet(ws, isHeader, opts.headerScan);
        if (scanned.found === undefined) return { name: ws.name, sha256, header: [], headerRow: 0, rows: [] };
        return { name: ws.name, sha256, ...sheetRows(ws, scanned, opts.dateColumns ?? [], opts) };
      });
    },
  };
}

type Ws = XlsxWorkbook['sheets'][number];
type Scanned = ReturnType<typeof scanSheet>;

function scanSheet(ws: Ws, isHeader: (cells: string[], index: number) => boolean, headerScan = 10) {
  const rowNos = [...ws.rows.keys()].sort((a, b) => a - b);
  const filled = rowNos.filter((r) => [...(ws.rows.get(r)?.values() ?? [])].some((c) => (c.value ?? '').trim() !== ''));
  const lineOf = (r: number) => {
    const line = ws.rows.get(r)!;
    return Array.from({ length: Math.max(...line.keys()) + 1 }, (_, c) => (ws.rows.get(r)?.get(c)?.value ?? '').trim());
  };
  return { rowNos, filled, lineOf, found: filled.slice(0, headerScan).find((r, i) => isHeader(lineOf(r), i)) };
}

/** 一张工作表：表头（找到的那一行，没找到用第一行有内容的）与下面的数据行 */
function sheetRows(sheet: Ws, { rowNos, filled, lineOf, found }: Scanned, dateColumns: string[], opts: SheetOptions): Omit<Sheet, 'sha256'> {
  const headerRow = found ?? filled[0]!;
  const header = lineOf(headerRow);
  const width = header.length;
  const dateNames = [...dateColumns, ...(opts.dateColumnsFor?.(header) ?? [])].filter((x): x is string => !!x);
  const dateCols = new Set(dateNames.map((name) => header.indexOf(name)).filter((i) => i >= 0));
  const rows: Sheet['rows'] = [];
  for (const r of rowNos) {
    if (r <= headerRow) continue;
    const cells = Array.from({ length: width }, (_, c) => {
      const cell = sheet.rows.get(r)?.get(c);
      const text = (cell?.value ?? '').trim();
      // Excel 的日期存成序号
      if (dateCols.has(c) && cell?.type === 'number' && /^\d+(\.\d+)?$/.test(text)) return serialToDate(Number(text)) ?? text;
      return text;
    });
    const links = Array.from({ length: width }, (_, c) => sheet.hyperlinks.get(`${colName(c)}${r}`) ?? null);
    if (cells.every((c) => c === '') && links.every((l) => l === null)) continue;
    rows.push({ row: r, cells, links });
  }
  return { header, headerRow, rows };
}

/**
 * 每张工作表各读一份（设备按表格导入：一个部门一张表，店主 2026-12-16）：在每张的前 headerScan 行里找表头（findHeader），
 * 找不到的（说明页、空表）header 为空、rows 为空，name 照列出来。CSV 只有一张，name 为空。
 */
export function readSheets(f: { csv?: string; xlsxBase64?: string }, opts: SheetOptions & { findHeader: (cells: string[]) => boolean }): (Sheet & { name: string })[] {
  if (f.csv !== undefined) return [{ name: '', ...readSheet(f, opts) }];
  return openExcel(f.xlsxBase64!, opts.xlsxLimits).all(opts);
}

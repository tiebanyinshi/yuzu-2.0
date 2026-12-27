import { stripInvisible } from '@shared/supplier-profile';
import { AppError, unprocessable } from '../../lib/errors';
import { openExcel, readSheet, type Sheet } from '../../lib/sheet-read';

export const MAIN = '供应商主档';
export const SETTLE = '结算资料';
export const LICENSE_UNTIL = '营业执照有效期至';
const isLicenseUntil = (header: string[]) => header.filter((h) => headName(h) === LICENSE_UNTIL);

/** 表头写法放宽：去空格、半角括号当全角、去掉标必填的星号 */
export const headName = (h: string) =>
  stripInvisible(h)
    .replace(/\s+/g, '')
    .replace(/\(/g, '（')
    .replace(/\)/g, '）')
    .replace(/^\*+|\*+$/g, '');
const isMainHeader = (cells: string[]) => {
  const h = cells.map(headName);
  return h.includes('供应商全称') && h.includes('主体类型');
};
const isSettleHeader = (cells: string[]) => {
  const h = cells.map(headName);
  return h.includes('供应商全称') && (h.includes('结算方式') || h.includes('银行账号'));
};

export interface Book {
  sha256: string;
  main: Sheet | null;
  settle: Sheet | null;
}

/** 两张表：Excel 按工作表名读（没有这个名字的按表头找）；CSV 只有一张，按表头认是主档还是结算资料 */
export function readSuppliers(f: { csv?: string; xlsxBase64?: string }): Book {
  if (f.csv !== undefined) {
    const sheet = readSheet(f, { findHeader: (c) => isMainHeader(c) || isSettleHeader(c), dateColumnsFor: isLicenseUntil });
    const main = isMainHeader(sheet.header);
    if (!main && !isSettleHeader(sheet.header)) throw unprocessable('IMPORT_COLUMNS', '认不出表头：第一行要有「供应商全称」「主体类型」（主档）或「供应商全称」「结算方式」（结算资料）');
    return { sha256: sheet.sha256, main: main ? sheet : null, settle: main ? null : sheet };
  }
  const excel = openExcel(f.xlsxBase64!);
  const names = excel.names;
  // 一张表整张空着（只交结算资料、或只交主档）当没交
  const tryRead = (opts: Parameters<typeof excel.first>[0]) => {
    try {
      return excel.first(opts);
    } catch (error) {
      if (error instanceof AppError && error.code === 'IMPORT_EMPTY') return null;
      throw error;
    }
  };
  const first = tryRead({ sheetName: MAIN, findHeader: isMainHeader, anySheet: true, dateColumnsFor: isLicenseUntil });
  if (names.includes(MAIN) && first && !isMainHeader(first.header)) throw unprocessable('IMPORT_COLUMNS', `「${MAIN}」认不出表头：第 1 行要有「供应商全称」「主体类型」（照模板，不要改列名）`);
  const named = names.includes(SETTLE) ? tryRead({ sheetName: SETTLE, findHeader: isSettleHeader }) : null;
  if (named && !isSettleHeader(named.header)) throw unprocessable('IMPORT_COLUMNS', `「${SETTLE}」认不出表头：第 1 行要有「供应商全称」「结算方式」（照模板，不要改列名）`);
  const main = first && isMainHeader(first.header) ? first : null;
  // 没有「结算资料」这个名字的表、但读到的那张是结算资料（只交结算资料、表名改了）
  const settle = named ?? (first && !main && isSettleHeader(first.header) ? first : null);
  const any = main ?? settle;
  if (!any) {
    if (!first) throw unprocessable('IMPORT_EMPTY', '文件是空的');
    throw unprocessable('IMPORT_COLUMNS', `认不出表头：要有「${MAIN}」或「${SETTLE}」工作表（照模板，第 1 行是表头）`);
  }
  return { sha256: any.sha256, main, settle };
}

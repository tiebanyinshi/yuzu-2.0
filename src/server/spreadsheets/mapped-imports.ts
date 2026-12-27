// 网银与渠道订单只把表头和已识别的流水、订单送回去。账户、渠道、房型、勾对与入库仍由主进程核对。
import { createHash } from 'node:crypto';
import { columnMapProblem, detectColumns, parseStatementRows, type ColumnMap } from '@shared/bank';
import { detectOtaColumns, otaColumnProblem, parseOtaRows, type OtaColumnMap } from '@shared/ota';
import { readSheet } from '../lib/sheet-read';
import { checkReadResult } from './result-limit';
import type { ImportFile } from './import-sheets';

// 手动指定优先，其次是该账户或渠道记住的映射（表头都还在），最后按同义词识别。
// 读 Excel 日期序号与取业务字段要用相同的映射。
function chooseColumns<T extends Record<string, string | undefined>>(manual: T | undefined, saved: T, detect: (header: string[]) => T) {
  return (header: string[]) => {
    const savedFits = Object.keys(saved).length > 0 && Object.values(saved).every((h) => !h || header.includes(h));
    return manual ?? (savedFits ? saved : detect(header));
  };
}

const DATE_HEADERS = ['交易日期', '记账日期', '交易时间', '入账日期', '日期', '交易日'];
/** 表头里像表头的那一行：有日期列、又有金额类的列 */
const looksLikeHeader = (cells: string[]) => {
  const m = detectColumns(cells);
  return !!m.date && !!(m.in || m.out || m.amount);
};

export function readStatement(f: ImportFile, manual: ColumnMap | undefined, saved: ColumnMap) {
  const mapFor = chooseColumns(manual, saved, detectColumns);
  const sheet = readSheet({ csv: f.csv, xlsxBase64: f.xlsxBase64 }, { dateColumns: DATE_HEADERS, dateColumnsFor: (header) => [mapFor(header).date], findHeader: looksLikeHeader, headerScan: 30 });
  checkReadResult(sheet); // 对列、取值以前先拦住重复长文字。
  const map = mapFor(sheet.header);
  const problem = columnMapProblem(map);
  const parsed = problem ? { lines: [], problems: [] } : parseStatementRows(sheet.header, sheet.rows, map);
  return { header: sheet.header, sha256: sheet.sha256, map, problem, ...parsed };
}

export function readOrders(f: ImportFile, manual: OtaColumnMap | undefined, saved: OtaColumnMap) {
  const mapFor = chooseColumns(manual, saved, detectOtaColumns);
  const sheet = readSheet(
    { csv: f.csv, xlsxBase64: f.xlsxBase64 },
    {
      dateColumns: ['入住日期', '入住日', '离店日期', '离店日', '到店日期'],
      dateColumnsFor: (header) => [mapFor(header).checkin, mapFor(header).checkout],
      findHeader: (cells) => !!detectOtaColumns(cells).orderNo,
      headerScan: 20,
    },
  );
  checkReadResult(sheet); // 对列、取值以前先拦住重复长文字。
  const map = mapFor(sheet.header);
  const problem = otaColumnProblem(map);
  const parsed = problem ? { orders: [], problems: [] } : parseOtaRows(sheet.header, sheet.rows, map);
  const hash = createHash('sha256')
    .update(f.csv ?? f.xlsxBase64 ?? '')
    .digest('hex');
  return { header: sheet.header, map, problem, hash, ...parsed };
}

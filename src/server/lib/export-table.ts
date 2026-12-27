// 导出成一张 Excel 表：表头、列宽和每行取什么写在同一列里，加一列、挪一列只动一处。
import type { XlsxSheet } from './xlsx';
import { writeXlsx } from '../spreadsheets/run';

export type ExportColumn<T> = [header: string, width: number, value: (row: T) => XlsxSheet['rows'][number][number]];

export const exportTable = <T>(name: string, rows: readonly T[], columns: ExportColumn<T>[], signal?: AbortSignal): Promise<Buffer> =>
  writeXlsx(
    {
      name,
      columns: columns.map(([header, width]) => ({ header, width })),
      rows: rows.map((r) => columns.map(([, , value]) => value(r))),
    },
    signal,
  );

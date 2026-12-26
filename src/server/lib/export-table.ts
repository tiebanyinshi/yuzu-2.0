// 导出成一张 Excel 表：表头、列宽和每行取什么写在同一列里，加一列、挪一列只动一处。
import { buildXlsx, type XlsxSheet } from './xlsx';

export type ExportColumn<T> = [header: string, width: number, value: (row: T) => XlsxSheet['rows'][number][number]];

export const exportTable = <T>(name: string, rows: readonly T[], columns: ExportColumn<T>[]): Buffer =>
  buildXlsx({
    name,
    columns: columns.map(([header, width]) => ({ header, width })),
    rows: rows.map((r) => columns.map(([, , value]) => value(r))),
  });

/** 导出表里的时间：门店时区的年月日、时分秒 */
export const exportTime = (at: Date | string, timeZone: string): string => new Date(at).toLocaleString('zh-CN', { timeZone, hour12: false });

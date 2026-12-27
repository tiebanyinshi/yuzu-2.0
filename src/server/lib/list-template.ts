// 门店给的「列表导入模板」的样子（店主 2026-12-13 的《房间列表》《桌台列表》，docs/SPACES.md 第 14 节；《娱乐设备》第 4 批起不收）：
// 一张表，第一行合并的「填写须知」（换行、垂直居中），第二行表头——必填深红底、选填深灰底，白色宋体 15 号；冻结前两行。
import type { ImportColumn } from '@shared/space-import';
import { colName } from './xlsx';
import { writeWorkbook } from '../spreadsheets/run';

export function listTemplate(columns: readonly ImportColumn[], notes: string, notesHeight: number): Promise<Buffer> {
  return writeWorkbook([
    {
      name: 'Sheet1',
      widths: columns.map((c) => c.width),
      rows: [
        { height: notesHeight, cells: [{ v: notes, style: 'body' as const }, ...columns.slice(1).map(() => null)] },
        { height: 26, cells: columns.map((c) => ({ v: c.name, style: c.required ? ('banner' as const) : ('bannerGrey' as const) })) },
      ],
      merges: [`A1:${colName(columns.length - 1)}1`],
      freezeRows: 2,
      active: true,
    },
  ]);
}

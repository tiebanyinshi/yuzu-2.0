/**
 * 导入页交上来的表格文件：Excel 原文件（base64）或浏览器认好编码的 CSV 文字，二选一。
 * 读表在 lib/sheet-read.ts；这里只管请求里的字段和「表里有行要先改好」的提示。
 */
import { z } from 'zod';
import { unprocessable } from './errors';

/** 文件的三个字段；要带操作编号、导入方式等的在后面接 extend，再用 oneFile 核对恰好交了一个文件 */
export const sheetFile = (nameMax: number) =>
  z.object({
    fileName: z.string().trim().min(1, '缺少文件名').max(nameMax, '文件名太长'),
    csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
    xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
  });
export const oneFile = (f: { csv?: string; xlsxBase64?: string }) => !!f.csv !== !!f.xlsxBase64;
/** CSV 按哪种编码读的（浏览器认的 UTF-8 / GBK），只记进导入记录 */
export const encoding = z.string().max(16).default('');

/** 有行不对就整份不导：提示里写前三行，全部问题放在 rows 里给页面逐行标出来 */
export function badRows(rows: { row: number; issues: string[] }[], todo: string) {
  const bad = rows.filter((x) => x.issues.length);
  const first = bad.slice(0, 3).map((x) => `第 ${x.row} 行 ${x.issues[0]}`);
  return unprocessable('IMPORT_INVALID', `有 ${bad.length} 行要先改好才能${todo}：${first.join('；')}`, { rows: bad.map((x) => ({ row: x.row, issues: x.issues })) });
}

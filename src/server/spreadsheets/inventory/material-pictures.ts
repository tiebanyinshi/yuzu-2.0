// 从工作簿定位商品图。只传行号和路径，图片归属与写入由物料模块处理。
import { createHash } from 'node:crypto';
import type { MaterialImportIssue } from '@shared/inventory';
import { isImageHeader } from '@shared/material-rules';
import { unprocessable } from '../../lib/errors';
import { colName } from '../../lib/xlsx';
import { dispImgId, type XlsxWorkbook } from '../../lib/xlsx-read';

const HOW_TO_EMBED = '请用 WPS「插入 → 图片 → 嵌入单元格」放进「商品图」那几列';

export interface SheetPictures {
  /** 行号 → 这一行的图（文件里的路径），按列的先后 */
  byRow: Map<number, string[]>;
  issues: MaterialImportIssue[];
}

/** 从认出表头的那张工作表里找图；CSV 没有图 */
export function sheetPictures(book: XlsxWorkbook | null, sheet: { name?: string; headerRow: number; header: string[] }): SheetPictures {
  const out: SheetPictures = { byRow: new Map(), issues: [] };
  const ws = book?.sheets.find((s) => s.name === sheet.name);
  if (!book || !ws) return out;
  // 图片路径和误填表头也可能反复出现。回传前按摊开的文字总量限制。
  let remaining = 16 * 1024 * 1024;
  const count = (text: string) => {
    remaining -= 2 * text.length + 32;
    if (remaining < 0) throw unprocessable('IMPORT_TOO_LARGE', '表格里图片或提示太多，请分成几份再导入');
  };
  const say = (row: number, message: string) => {
    count(message);
    out.issues.push({ row, code: '', message });
  };
  const floating = new Set((ws.floatingImageRows ?? []).filter((r) => r > sheet.headerRow));
  for (const row of [...new Set([...ws.rows.keys(), ...floating])].sort((a, b) => a - b)) {
    if (row <= sheet.headerRow) continue;
    if (floating.has(row)) say(row, `有图片浮在格子上面，没带进来：${HOW_TO_EMBED}`);
    const paths = new Set<string>();
    for (const [c, cell] of [...(ws.rows.get(row) ?? [])].sort((a, b) => a[0] - b[0])) {
      const id = dispImgId(cell.formula);
      const header = (sheet.header[c] ?? '').trim();
      if (!id) {
        // Excel 的「放置在单元格中」存成一个出错的格子，图片读不出来
        if (cell.type === 'error' && isImageHeader(header)) say(row, `「${header}」这一格读不出图片，没带进来：${HOW_TO_EMBED}`);
        continue;
      }
      if (!isImageHeader(header)) {
        say(row, `${header ? `「${header}」` : `${colName(c)} `}列里有图片，没带进来：把这一列的表头改成「商品图」再导`);
        continue;
      }
      const path = book.cellImageTargets.get(id);
      if (!path) say(row, `「${header}」这一格的图片在文件里找不到，没带进来：${HOW_TO_EMBED}`);
      else if (!paths.has(path)) {
        count(path);
        paths.add(path);
      }
    }
    if (paths.size) out.byRow.set(row, [...paths]);
  }
  return out;
}

/** 表格一样、图换过的算另一份文件：查重的摘要带上图片的指纹（浏览器按各张图的校验码算的） */
export const pictureSha = (sheetSha: string, mediaKey: string) => (mediaKey ? createHash('sha256').update(`${sheetSha}\n${mediaKey}`).digest('hex') : sheetSha);

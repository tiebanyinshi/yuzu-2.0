// 成本卡和价目表的文件校验、格式识别与摘要。读出的行在主进程里对照最新资料。
import { createHash } from 'node:crypto';
import { COST_IMPORT_XLS_HINT } from '@shared/cost-card-import';
import { priceCounts, type PriceImportMode, type PriceImportPreview, type PriceSheet } from '@shared/price-catalog';
import { unprocessable } from '../lib/errors';
import { readXlsx, XlsxReadError } from '../lib/xlsx-read';
import { CostImportParseError, readCostCardBook, type RawCard } from './cost-card-import/parse';
import { parsePriceCatalog, PriceFileError } from './price-catalog/parse';

/** 老版 Excel（.xls，OLE 复合文档）的文件头 */
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** 上传的文件读成成本卡（事务外做：解压、读表是计算，不占数据库连接）；老版 .xls、读不出来、认不出表头的直接拒绝 */
export function readCostCards(f: { fileName: string; xlsxBase64: string }): { raw: RawCard[]; sha256: string; bytes: number } {
  const buf = Buffer.from(f.xlsxBase64, 'base64');
  if (buf.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC) || /\.xls$/i.test(f.fileName)) throw unprocessable('IMPORT_XLS', COST_IMPORT_XLS_HINT);
  try {
    return { raw: readCostCardBook(buf), sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
  } catch (e) {
    if (e instanceof CostImportParseError || e instanceof XlsxReadError) throw unprocessable('IMPORT_FILE_INVALID', e.message);
    throw e;
  }
}

// ───────────────────────── 读文件 ─────────────────────────

export function readCatalog(f: { fileName: string; xlsxBase64: string; sheet?: PriceSheet; mode: PriceImportMode }): PriceImportPreview & { digest: string } {
  const buf = Buffer.from(f.xlsxBase64, 'base64');
  if (!/\.xlsx$/i.test(f.fileName)) throw unprocessable('IMPORT_FILE_INVALID', '只能导入 Excel（.xlsx）；老版本的 .xls 请另存为 .xlsx');
  let book;
  let parsed;
  try {
    book = readXlsx(buf);
    parsed = parsePriceCatalog(book, { only: f.sheet, fileName: f.fileName });
  } catch (error) {
    if (error instanceof XlsxReadError || error instanceof PriceFileError) throw unprocessable('IMPORT_FILE_INVALID', error.message);
    throw error;
  }
  // 只导一张表：条数对照只列这一张（别的表照旧，不算差了几项）
  const all = priceCounts(parsed.entries);
  const counts = f.sheet ? all.counts.filter((c) => c.sheet === f.sheet) : all.counts;
  const total = f.sheet ? { expected: counts[0]!.expected, actual: counts[0]!.actual } : all.total;
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const errorCount = parsed.issues.filter((i) => i.level === 'error').length;
  const preview: PriceImportPreview = {
    fileName: f.fileName,
    sha256,
    entries: parsed.entries,
    issues: parsed.issues,
    errorCount,
    warningCount: parsed.issues.length - errorCount,
    counts,
    total,
    notes: parsed.notes,
    ...(f.sheet ? { sheet: f.sheet } : {}),
  };
  // 导入方式也算进摘要：预览时选的「只追加」，导入时换成「以新表为准」的拒绝（要重新预览、看清楚再导）
  const digest = createHash('sha256')
    .update(JSON.stringify({ sheet: f.sheet ?? null, mode: f.mode, entries: parsed.entries, notes: parsed.notes }))
    .digest('hex');
  return { ...preview, digest };
}

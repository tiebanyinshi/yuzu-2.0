import type { TrainingSheetBook } from '@shared/training';
import { readXlsx, XlsxReadError } from '../lib/xlsx-read';

const SHEET_MAX_ROWS = 500;
const SHEET_MAX_COLS = 40;
/**
 * 防撑爆（Codex 安全审查 57dd2f6）：解压后整份最多 8 MB（工作表、共享字符串都算）、最多读 20 张表、
 * 每格最多 2000 个字、整份预览最多 50 万个字（超了后面的格子留空、标「表格太大」）
 */
const SHEET_MAX_UNZIPPED = 8 * 1024 * 1024;
const SHEET_MAX_SHEETS = 20;
const SHEET_MAX_CELL_CHARS = 2000;
/** 整份预览：所有表加起来最多 6 万格、50 万个字（Codex 安全审查 e9daa1c：40 万格的预览一份 3 MB） */
const SHEET_MAX_TOTAL_CHARS = 500_000;
const SHEET_MAX_TOTAL_CELLS = 60_000;

export function trainingPreview(bytes: Buffer): TrainingSheetBook {
  let book;
  try {
    // maxNodes 限住整份 XML 的结构规模（空行、无关属性也算），免得几 KB 的文件解析出几十万个节点（Codex 审查 e1d8be3，同工资表的读法）
    book = readXlsx(bytes, {
      maxRow: 5000,
      maxCols: 200,
      maxCells: 200_000,
      // 结构规模上限从 30 万降到 12 万（Codex 安全审查 f2dbf5a：29.5 万个空行解析一次要 280 毫秒、多占 130 MB）
      maxNodes: 120_000,
      maxTotal: SHEET_MAX_UNZIPPED,
      overlappingMerges: 'discard',
      // 多读一张：读到了就知道后面还有表，标「表格太大」（Codex 审查 ec38502）
      maxSheets: SHEET_MAX_SHEETS + 1,
    });
  } catch (e) {
    // 同一份坏文件不反复解析。只有读表本身出错才记下来，排队、超时不算。
    if (e instanceof XlsxReadError) throw e;
    throw new XlsxReadError('文件内容有问题');
  }
  const moreSheets = book.sheets.length > SHEET_MAX_SHEETS;
  const sheetsShown = book.sheets.slice(0, SHEET_MAX_SHEETS);
  let budget = SHEET_MAX_TOTAL_CHARS;
  let clipped = moreSheets;
  // 读表时已去掉重叠的合并区，裁到显示范围后也不会重叠，总面积最多是显示的格子数。
  const keepMerges = (merges: { r1: number; c1: number; r2: number; c2: number }[], maxRow: number, cols: number) => {
    const out: typeof merges = [];
    for (const m0 of merges) {
      if (out.length >= 2000) {
        clipped = true;
        break;
      }
      if (m0.r1 < 1 || m0.c1 < 0 || m0.r1 > maxRow || m0.c1 >= cols) continue;
      const m = { r1: m0.r1, c1: m0.c1, r2: Math.min(m0.r2, maxRow), c2: Math.min(m0.c2, cols - 1) };
      if (m.r2 <= m.r1 && m.c2 <= m.c1) continue;
      out.push(m);
    }
    return out;
  };
  let cellBudget = SHEET_MAX_TOTAL_CELLS;
  const cellText = (value: string) => {
    let t = value.length > SHEET_MAX_CELL_CHARS ? ((clipped = true), `${value.slice(0, SHEET_MAX_CELL_CHARS)}…`) : value;
    if (t.length > budget) {
      clipped = true;
      t = '';
    }
    budget -= t.length;
    return t;
  };
  return {
    sheets: sheetsShown.map((sh) => {
      const rowNos = [...sh.rows.keys()].sort((a, b) => a - b);
      let maxCol = 0;
      for (const cells of sh.rows.values()) for (const c of cells.keys()) maxCol = Math.max(maxCol, c + 1);
      const cols = Math.min(maxCol, SHEET_MAX_COLS);
      // 格子数的预算：这张表能铺几行取决于前面的表用掉了多少
      const rowsAllowed = cols > 0 ? Math.floor(cellBudget / cols) : SHEET_MAX_ROWS;
      const maxRow = Math.min(rowNos.at(-1) ?? 0, SHEET_MAX_ROWS, rowsAllowed);
      if (maxRow < Math.min(rowNos.at(-1) ?? 0, SHEET_MAX_ROWS)) clipped = true;
      cellBudget -= maxRow * cols;
      const rows: string[][] = [];
      for (let r = 1; r <= maxRow; r++) {
        const cells = sh.rows.get(r);
        rows.push(Array.from({ length: cols }, (_, c) => cellText(cells?.get(c)?.value ?? '')));
      }
      return {
        name: sh.name,
        rows,
        // 合并单元格裁到显示的范围里（右下角可以写到 XFD1048576，不裁的话页面要铺几十亿格，Codex 审查 e1d8be3）
        merges: keepMerges(sh.merges, maxRow, cols),
        truncated: clipped || (rowNos.at(-1) ?? 0) > SHEET_MAX_ROWS || maxCol > SHEET_MAX_COLS,
      };
    }),
  };
}

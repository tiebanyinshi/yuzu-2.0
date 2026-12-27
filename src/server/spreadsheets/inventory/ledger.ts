import { unprocessable } from '../../lib/errors';
import { parseCsv, sheetDigest } from '../../lib/sheet-read';
import { readXlsx, XlsxReadError } from '../../lib/xlsx-read';

// ───────────────────────── 读文件 ─────────────────────────

export interface Cell {
  text: string;
  /** Excel 里存成数字（日期序号、数量） */
  number: boolean;
  /** 公式算错了（#REF! 之类） */
  error: boolean;
}

interface LedgerSheet {
  sha256: string;
  title: string;
  /** 列：名字 → 列号；入库、出库按组 */
  cols: Map<string, number>;
  ins: { date: number; qty: number }[];
  outs: { date: number; qty: number; who: number }[];
  rows: { row: number; cells: Cell[] }[];
}

const SYNONYM: Record<string, string> = {
  物品名称: '物料名称',
  名称: '物料名称',
  规格型号: '规格',
  接手存量: '上期库存量',
  上月库存量: '上期库存量',
  期初库存量: '上期库存量',
  结存: '库存量',
  期末库存量: '库存量',
  '单价（元）': '单价',
  部门及领料人: '领料人及部门',
  领料人: '领料人及部门',
  出库数量: '数量',
  入库数量: '数量',
  '备注（部门）': '备注',
};
const norm = (t: string) => {
  const s = t.replace(/\s+/g, '').trim();
  return SYNONYM[s] ?? s;
};

type Grid = { row: number; cells: Cell[] }[];

/** 表头：前 10 行里第一行同时有「序号」「物料名称」的；twoRows：下一行有「日期」「数量」（分组的第二行表头） */
function headerOf(grid: Grid): { at: number; twoRows: boolean } | null {
  const at = grid.slice(0, 10).findIndex((r) => {
    const names = r.cells.map((c) => norm(c.text));
    return names.includes('序号') && names.includes('物料名称');
  });
  if (at < 0) return null;
  const sub = (grid[at + 1]?.cells ?? []).map((c) => norm(c.text));
  return { at, twoRows: sub.includes('日期') && sub.includes('数量') };
}

/**
 * 认表头与入库、出库的组。两种版式都认：
 *   - 两行表头（8.1.20 的模板、门店当月的「仓库库位表郑」）：上一行「入库」「出库」是分组，下一行是组里的「日期」「数量」「领料人及部门」；
 *   - 一行表头（门店给的模板「仓库库位表」，2026-11-22）：「出库数量」「日期」「部门及领料人 / 领料人及部门」三列一组；
 *     「入库」一列是入库数量，后面紧跟着「日期」的算它的日期，没有的话入库日期取这一行第 2 列的「日期」（groupless，date = -1）
 */
function parseGrid(grid: Grid): Omit<LedgerSheet, 'sha256'> | null {
  const head = headerOf(grid);
  if (!head) return null;
  const { at, twoRows } = head;
  const raw = grid[at]!.cells.map((c) => c.text.replace(/\s+/g, ''));
  const top = grid[at]!.cells.map((c) => norm(c.text));
  const subCells = (grid[at + 1]?.cells ?? []).map((c) => norm(c.text));
  const width = Math.max(top.length, twoRows ? subCells.length : 0);
  const cols = new Map<string, number>();
  const ins: LedgerSheet['ins'] = [];
  const outs: LedgerSheet['outs'] = [];
  let group = '';
  let current: { kind: 'in' | 'out'; date: number; qty: number; who: number } | null = null;
  const flush = () => {
    if (!current) return;
    if (current.kind === 'in' && current.qty >= 0 && (current.date >= 0 || !twoRows)) ins.push({ date: current.date, qty: current.qty });
    if (current.kind === 'out' && current.date >= 0 && current.qty >= 0) outs.push({ date: current.date, qty: current.qty, who: current.who });
    current = null;
  };
  for (let c = 0; c < width; c++) {
    const t = top[c] ?? '';
    if (twoRows) {
      const s = subCells[c] ?? '';
      if (t) group = t;
      if (s && (group === '入库' || group === '出库')) {
        const kind = group === '入库' ? 'in' : 'out';
        if (s === '日期') {
          flush();
          current = { kind, date: c, qty: -1, who: -1 };
        } else if (current && current.kind === kind) {
          if (s === '数量') current.qty = c;
          else if (s === '领料人及部门') current.who = c;
        }
        continue;
      }
    } else {
      const r = raw[c] ?? '';
      if (r === '入库' || r === '入库数量' || r === '出库' || r === '出库数量') {
        flush();
        current = { kind: r.startsWith('入库') ? 'in' : 'out', date: -1, qty: c, who: -1 };
        continue;
      }
      if (current && t === '日期' && current.date < 0) {
        current.date = c;
        continue;
      }
      if (current?.kind === 'out' && t === '领料人及部门' && current.who < 0) {
        current.who = c;
        continue;
      }
    }
    flush();
    if (t && !cols.has(t)) cols.set(t, c);
  }
  flush();
  const title =
    at > 0
      ? grid
          .slice(0, at)
          .map((r) =>
            r.cells
              .map((c) => c.text)
              .filter(Boolean)
              .join(' '),
          )
          .join(' ')
      : '';
  return { title, cols, ins, outs, rows: grid.slice(at + (twoRows ? 2 : 1)) };
}

export function readLedger(f: { csv?: string; xlsxBase64?: string }): LedgerSheet {
  let grids: Grid[];
  let sha256: string;
  if (f.csv !== undefined) {
    sha256 = sheetDigest(f.csv);
    grids = [
      parseCsv(f.csv.replace(/^\uFEFF/, ''))
        .map((r) => ({ row: r.line, cells: r.cells.map((c) => ({ text: c.trim(), number: false, error: false })) }))
        .filter((r) => r.cells.some((c) => c.text !== '')),
    ];
  } else {
    const buf = Buffer.from(f.xlsxBase64!, 'base64');
    sha256 = sheetDigest(buf);
    let book;
    try {
      book = readXlsx(buf);
    } catch (error) {
      if (error instanceof XlsxReadError) throw unprocessable('IMPORT_FILE_INVALID', error.message);
      throw error;
    }
    if (book.sheets.length === 0) throw unprocessable('IMPORT_EMPTY', 'Excel 文件里没有工作表');
    grids = book.sheets.map((sheet) =>
      [...sheet.rows.keys()]
        .sort((a, b) => a - b)
        .map((r) => {
          const line = sheet.rows.get(r)!;
          const width = line.size ? Math.max(...line.keys()) + 1 : 0;
          return {
            row: r,
            cells: Array.from({ length: width }, (_, c) => {
              const cell = line.get(c);
              return { text: (cell?.value ?? '').trim(), number: cell?.type === 'number', error: cell?.type === 'error' };
            }),
          };
        })
        .filter((r) => r.cells.some((c) => c.text !== '')),
    );
  }
  if (grids.every((g) => g.length === 0)) throw unprocessable('IMPORT_EMPTY', '文件是空的');
  // 门店的《库管出入库明细及库位表》一个文件好几张表（入库登记表格、仓库库位表、物品借出备忘表、各月的仓库库位表……）：
  // 只读出入库记录——有入库、出库的组、而且填了物料的第一张；都没填时取第一张有入库出库组的；再退回第一张有表头的
  // （店主 2026-11-22：入库登记表格不导入）
  const parsed = grids.map(parseGrid);
  const hasGroups = (p: ReturnType<typeof parseGrid>) => !!p && p.ins.length + p.outs.length > 0;
  const filled = (p: ReturnType<typeof parseGrid>) => {
    const i = p?.cols.get('物料名称');
    return i !== undefined && p!.rows.some((r) => (r.cells[i]?.text ?? '') !== '');
  };
  const sheet = parsed.find((p) => hasGroups(p) && filled(p)) ?? parsed.find(hasGroups) ?? parsed.find((p) => !!p);
  if (!sheet) {
    throw unprocessable('IMPORT_COLUMNS', '没找到出入库记录的表头（要有「序号」「物料名称」两列）。请用「下载模板」里的出入库台账（仓库库位表）');
  }
  return { sha256, ...sheet };
}

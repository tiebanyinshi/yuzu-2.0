// 读表的默认上限（src/server/lib/xlsx-read.ts、xls-read.ts）：不传上限的入口也受保护，结构过大的文件被拒绝；正常的大表格照常读。不要数据库。

import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { readSheet, readSheets } from '../src/server/lib/sheet-read';
import { readWorkbook, readXls } from '../src/server/lib/xls-read';
import { buildWorkbook, buildXlsx, zip } from '../src/server/lib/xlsx';
import { parseXml, ReadBudget, readXlsx, unzip, type XlsxMerge } from '../src/server/lib/xlsx-read';

const TOO_BIG = 'Excel 文件的结构太大（空行、空格子太多），请删掉多余的行列后另存再传';

/** 一份明细：表头加 rows 行，文字、编号、数字混着，每格的内容按行列对得出来 */
const cellOf = (r: number, c: number) => (c % 3 === 0 ? `CG-2026-${r}-${c}` : c % 3 === 1 ? `一次性浴巾 & 毛巾 ${r % 997}` : r * 100 + c);
const detail = (rows: number, cols: number) =>
  buildXlsx({
    name: '明细',
    columns: Array.from({ length: cols }, (_, c) => ({ header: `列${c + 1}`, width: 14 })),
    rows: Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => cellOf(r, c))),
  });

describe('读表的默认上限', () => {
  it('结构过大的文件被拒绝：每个入口都一样，不用各自传上限', { timeout: 60_000 }, () => {
    const file = detail(30_000, 25);
    expect(() => readXlsx(file)).toThrow(TOO_BIG);
    expect(() => readWorkbook(file)).toThrow(TOO_BIG);
    const xlsxBase64 = file.toString('base64');
    const refused = expect.objectContaining({ code: 'IMPORT_FILE_INVALID', message: TOO_BIG });
    expect(() => readSheet({ xlsxBase64 })).toThrow(refused);
    expect(() => readSheets({ xlsxBase64 }, { findHeader: () => true })).toThrow(refused);
  });

  it('正常的大表格照常读：5000 行 × 25 列、2.7 万行 × 18 列', { timeout: 60_000 }, () => {
    for (const [rows, cols] of [
      [5_000, 25],
      [27_000, 18],
    ] as const) {
      const sheet = readSheet({ xlsxBase64: detail(rows, cols).toString('base64') });
      expect([sheet.rows.length, sheet.header.length]).toEqual([rows, cols]);
      expect(sheet.rows.at(-1)).toMatchObject({ row: rows + 1, cells: Array.from({ length: cols }, (_, c) => String(cellOf(rows - 1, c))) });
    }
  });

  it('调用方可以收得更紧；.xls 按记录数同样受限', () => {
    expect(() => readXlsx(detail(50, 10), { maxNodes: 1_000 })).toThrow(TOO_BIG);
    const xls = readFileSync(new URL('./fixtures/xls/sample.xls', import.meta.url));
    expect(readXls(xls).sheets.length).toBeGreaterThan(0);
    expect(() => readXls(xls, { maxNodes: 100 })).toThrow(TOO_BIG);
  });

  it('调用方不能放宽默认上限，超一格、一个节点都不行', () => {
    const budget = new ReadBudget({ maxNodes: 4_000_001, maxCells: 500_001 });
    budget.nodes(4_000_000);
    expect(() => budget.nodes(1)).toThrow(TOO_BIG);
    for (let row = 1; row <= 500_000; row++) budget.cell(row, 0);
    expect(() => budget.cell(500_001, 0)).toThrow('单元格太多');
    expect(() => new ReadBudget({ maxNodes: Infinity }).nodes(4_000_001)).toThrow(TOO_BIG);
    expect(() => new ReadBudget({ maxNodes: NaN }).nodes(4_000_001)).toThrow(TOO_BIG);
    expect(() => readXlsx(detail(2, 3), { maxTotal: 100 })).toThrow('解压后太大');
    const stored = zip(['a', 'b'].map((name) => ({ name, data: Buffer.alloc(12), store: true })));
    expect(unzip(stored, 24).size).toBe(2);
    expect(() => unzip(stored, 23)).toThrow('解压后太大');
  });

  it('合并区域按实际位置判相交，顺序不变，紧挨着的、跨很多行的也能读', () => {
    const menu = (merges: string[]) => readXlsx(buildWorkbook([{ name: '菜单', widths: [10], rows: [{ cells: ['x'] }], merges }])).sheets[0]!;
    const ok = menu(['B3:C5', 'A1:B2', 'D1:XFD1048576']);
    expect(ok.merges.map((m) => m.r1)).toEqual([3, 1, 1]);
    expect(() => menu(['B2:A1'])).toThrow('合并单元格范围不对');
    for (const refs of [
      ['A1:B2', 'B2:C3'],
      ['C3:D4', 'A1:E5'],
      ['B1:B6', 'A4:D4'],
      ['A4:D4', 'C4:E5'],
    ]) {
      expect(() => menu(refs)).toThrow('合并单元格互相重叠');
    }
  });

  it('小块局部交叠、互相包含、空白区域交叠也要报错；预览只保留互不重叠的区域', () => {
    const book = (merges: string[]) => buildWorkbook([{ name: '明细', widths: [10, 10, 10, 10], rows: [{ cells: ['x'] }, { cells: ['', '', '', 'y'] }], merges }]);
    for (const ranges of [
      ['B2:C3', 'A1:B2'],
      ['C2:C4', 'A1:D5'],
      ['D20:E30', 'C24:F24'],
      ['A1:XFD1048576', 'XFC1048576:XFD1048576'],
    ]) {
      expect(() => readXlsx(book(ranges))).toThrow('合并单元格互相重叠');
    }
    const ranges = ['A1:B2', 'B2:C3', 'A3:B4', 'C1:D4'];
    expect(readXlsx(book(ranges), { overlappingMerges: 'discard' }).sheets[0]!.merges).toEqual(readXlsx(book([ranges[0]!, ...ranges.slice(2)])).sheets[0]!.merges);
    expect(readXlsx(book(['A1:XFC1048576', 'XFD1:XFD1048576'])).sheets[0]!.merges).toHaveLength(2);
  });

  it('合并区乱序时与逐对比较的结果一致', () => {
    const n = fc.integer({ min: 1, max: 40 });
    const rect = fc.tuple(n, n, n, n).map(([a, b, c, d]): XlsxMerge => ({ r1: a, r2: a + (b % 5), c1: c, c2: c + (d % 7) }));
    fc.assert(
      fc.property(fc.array(rect, { maxLength: 30 }), (merges) => {
        const overlap = merges.some((m, i) => merges.slice(i + 1).some((o) => m.r1 <= o.r2 && o.r1 <= m.r2 && m.c1 <= o.c2 && o.c1 <= m.c2));
        const check = () => new ReadBudget({}).sheet({ name: '表', rows: new Map(), rowElements: 0, merges, hyperlinks: new Map() });
        if (overlap) expect(check).toThrow('合并单元格互相重叠');
        else expect(check).not.toThrow();
      }),
      { seed: 1046, numRuns: 250 },
    );
  });

  it('内容太稀疏、工作表太多、压缩内容坏了、标签对不上：都说得清是哪不对', () => {
    const wide = buildXlsx({ name: '明细', columns: Array.from({ length: 1_000 }, (_, c) => ({ header: `${c}`, width: 9 })), rows: Array.from({ length: 5_000 }, () => ['x']) });
    expect(() => readXlsx(wide)).toThrow('工作表「明细」太稀疏（5001 行，最右写到 ALL 列），请删掉右边多余的列后另存再传');

    const sheets = Array.from({ length: 1_001 }, (_, i) => ({ name: `表${i}`, widths: [10], rows: [{ cells: ['x'] }] }));
    expect(readXlsx(buildWorkbook(sheets.slice(1))).sheets).toHaveLength(1_000);
    expect(() => readXlsx(buildWorkbook(sheets))).toThrow('Excel 文件的工作表太多（最多 1000 张）');

    const rows = Array.from({ length: 6 }, () => ({ cells: ['x', 'x', 'x', 'x'] }));
    const menu = (merges: string[]) => buildWorkbook([{ name: '菜单', widths: [10, 10, 10, 10], rows, merges }]);
    expect(readXlsx(menu(['A1:D3', 'A4:D6', 'E1:Z9'])).sheets[0]!.merges).toHaveLength(3);
    expect(() => readXlsx(menu(['A1:D6', 'A1:D6']))).toThrow('工作表「菜单」的合并单元格互相重叠，请取消合并后另存再传');

    const broken = detail(200, 5);
    broken.fill(0xff, 200, 400);
    expect(() => readSheet({ xlsxBase64: broken.toString('base64') })).toThrow(expect.objectContaining({ code: 'IMPORT_FILE_INVALID', message: 'Excel 文件已损坏（内容解不开）' }));

    for (const xml of ['<a><b/></a></a>', '<a><b></a></b>', '<a><b/>', '<x:a></y:a>']) expect(() => parseXml(xml)).toThrow('Excel 文件里的 XML 不完整');
  });
});

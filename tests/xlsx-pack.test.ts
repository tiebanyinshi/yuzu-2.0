import { expect, it } from 'vitest';
import { buildWorkbook, crc32 } from '../src/server/lib/xlsx';
import { unzip } from '../src/server/lib/xlsx-read';

it('行数超过函数实参上限也能写出，最后一行的列宽和跨工作表的链接不能丢', () => {
  const rows: { cells: string[] }[] = Array(160_000).fill({ cells: [] });
  rows[159_999] = { cells: ['甲', '乙', '末列'] };
  const sheets = [
    { name: '大表', widths: [10], rows },
    { name: '链接', widths: [], rows: [{ cells: [{ v: '查看', link: 'https://example.com/?a=1&b=2' }] }] },
    { name: '空表', widths: [], rows: [] },
  ];
  const files = unzip(buildWorkbook(sheets));
  const xml = files.get('xl/worksheets/sheet1.xml')!.toString();
  expect(xml).toContain('<dimension ref="A1:C160000"/>');
  expect(xml).toContain('<c r="C160000"');
  expect(files.get('xl/worksheets/_rels/sheet2.xml.rels')!.toString()).toContain('?a=1&amp;b=2');
  expect(files.has('xl/worksheets/_rels/sheet1.xml.rels')).toBe(false);
  expect(files.get('xl/worksheets/sheet3.xml')!.toString()).toContain('<dimension ref="A1:A1"/>');
  expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
});

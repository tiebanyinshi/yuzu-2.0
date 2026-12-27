// 读老版本的 Excel（src/server/lib/xls-read.ts，店主 2026-12-12：厨房每周发的员工餐菜单是 WPS 存的 .xls）。不要数据库。
//
// tests/fixtures/xls/sample.xls 是 LibreOffice 存的「Excel 97」文件（内容是编的，不是门店的数据）：合并格、整数小数负数、
// 公式（文字结果在后面的 STRING 记录里、数字结果、除以 0 的错误）、勾选框；第二张「长文字」400 行，共享字符串表分在好几条
// CONTINUE 里，有几条字符串断在记录边界上（单字节、双字节两种都有）。边角情况（小扇区、扇区链有环、加密、Excel 95、太多格子）
// 用下面手拼的最小文件核对。

import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { test } from './steps';
import { zip } from '../src/server/lib/xlsx';
import { XlsxReadError } from '../src/server/lib/xlsx-read';
import { isCfb, readWorkbook, readXls } from '../src/server/lib/xls-read';

const sample = () => readFileSync(new URL('./fixtures/xls/sample.xls', import.meta.url));
const cell = (wb: ReturnType<typeof readXls>, sheet: number, row: number, col: number) => wb.sheets[sheet]!.rows.get(row)?.get(col) ?? null;
const val = (wb: ReturnType<typeof readXls>, sheet: number, row: number, col: number) => cell(wb, sheet, row, col)?.value ?? null;

// ── 手拼一个最小的 .xls：BIFF8 记录 + 复合文档 ──

const rec = (type: number, data: Buffer) => {
  const h = Buffer.alloc(4);
  h.writeUInt16LE(type, 0);
  h.writeUInt16LE(data.length, 2);
  return Buffer.concat([h, data]);
};
const u16 = (...v: number[]) => {
  const b = Buffer.alloc(v.length * 2);
  v.forEach((x, i) => b.writeUInt16LE(x, i * 2));
  return b;
};
const u32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
};
const bof = (dt: number, version = 0x0600) => rec(0x0809, Buffer.concat([u16(version, dt), Buffer.alloc(12)]));
const eof = () => rec(0x000a, Buffer.alloc(0));
const ucs = (s: string) => Buffer.concat([u16(s.length), Buffer.from([1]), Buffer.from(s, 'utf16le')]);

/** 一个工作簿流：一张表，cells 是这张表里的记录 */
function workbook(sheetName: string, strings: string[], cells: Buffer[], extraGlobals: Buffer[] = []): Buffer {
  const sheetNameBytes = Buffer.concat([Buffer.from([sheetName.length, 1]), Buffer.from(sheetName, 'utf16le')]);
  const sst = rec(0x00fc, Buffer.concat([u32(strings.length), u32(strings.length), ...strings.map(ucs)]));
  const boundsheet = (pos: number) => rec(0x0085, Buffer.concat([u32(pos), Buffer.from([0, 0]), sheetNameBytes]));
  const globalsLen = bof(5).length + extraGlobals.reduce((n, b) => n + b.length, 0) + boundsheet(0).length + sst.length + eof().length;
  return Buffer.concat([bof(5), ...extraGlobals, boundsheet(globalsLen), sst, eof(), bof(0x10), ...cells, eof()]);
}
const labelSst = (r: number, c: number, i: number) => rec(0x00fd, Buffer.concat([u16(r, c, 15), u32(i)]));
const rk = (r: number, c: number, raw: number) => rec(0x027e, Buffer.concat([u16(r, c, 15), u32(raw)]));
const mulrk = (r: number, c: number, raws: number[]) => rec(0x00bd, Buffer.concat([u16(r, c), ...raws.map((x) => Buffer.concat([u16(15), u32(x)])), u16(c + raws.length - 1)]));

const FREE = 0xffffffff;
const END = 0xfffffffe;
const FATSECT = 0xfffffffd;

/** 复合文档（512 字节扇区）：只有一个流；不到 4096 字节的放进小扇区 */
function cfb(stream: Buffer, name = 'Workbook'): Buffer {
  const S = 512;
  const sectors: Buffer[] = [];
  const fat: number[] = [];
  const pad = (b: Buffer, n: number) => Buffer.concat([b, Buffer.alloc((n - (b.length % n)) % n)]);
  const addChain = (data: Buffer) => {
    const start = sectors.length;
    const padded = pad(data, S);
    for (let i = 0; i < padded.length / S; i++) {
      sectors.push(padded.subarray(i * S, (i + 1) * S));
      fat.push(i === padded.length / S - 1 ? END : start + i + 1);
    }
    return start;
  };
  const mini = stream.length < 4096;
  let rootStart = END;
  let rootSize = 0;
  let miniFatStart = END;
  let streamStart: number;
  if (mini) {
    const miniData = pad(stream, 64);
    const n = miniData.length / 64;
    rootStart = addChain(miniData);
    rootSize = miniData.length;
    const miniFat = Buffer.alloc(S, 0xff);
    for (let i = 0; i < n; i++) miniFat.writeUInt32LE(i === n - 1 ? END : i + 1, i * 4);
    miniFatStart = addChain(miniFat);
    streamStart = 0;
  } else streamStart = addChain(stream);
  const entry = (n: string, type: number, start: number, size: number) => {
    const e = Buffer.alloc(128);
    if (n) {
      e.write(n, 0, 'utf16le');
      e.writeUInt16LE((n.length + 1) * 2, 0x40);
    }
    e[0x42] = type;
    e.writeUInt32LE(FREE, 0x44);
    e.writeUInt32LE(FREE, 0x48);
    e.writeUInt32LE(n === 'Root Entry' ? 1 : FREE, 0x4c);
    e.writeUInt32LE(start >>> 0, 0x74);
    e.writeUInt32LE(size, 0x78);
    return e;
  };
  const dirStart = addChain(Buffer.concat([entry('Root Entry', 5, rootStart, rootSize), entry(name, 2, streamStart, stream.length), entry('', 0, FREE, 0), entry('', 0, FREE, 0)]));
  const fatSector = sectors.length;
  sectors.push(Buffer.alloc(S));
  fat.push(FATSECT);
  const fatBuf = Buffer.alloc(S, 0xff);
  fat.forEach((v, i) => fatBuf.writeUInt32LE(v, i * 4));
  sectors[fatSector] = fatBuf;
  const header = Buffer.alloc(S);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header, 0);
  header.writeUInt16LE(0x3e, 0x18);
  header.writeUInt16LE(3, 0x1a);
  header.writeUInt16LE(0xfffe, 0x1c);
  header.writeUInt16LE(9, 0x1e);
  header.writeUInt16LE(6, 0x20);
  header.writeUInt32LE(1, 0x2c);
  header.writeUInt32LE(dirStart, 0x30);
  header.writeUInt32LE(4096, 0x38);
  header.writeUInt32LE(miniFatStart >>> 0, 0x3c);
  header.writeUInt32LE(mini ? 1 : 0, 0x40);
  header.writeUInt32LE(END, 0x44);
  header.writeUInt32LE(0, 0x48);
  for (let i = 0; i < 109; i++) header.writeUInt32LE(i === 0 ? fatSector : FREE, 0x4c + i * 4);
  return Buffer.concat([header, ...sectors]);
}

test('读 .xls：LibreOffice 存的样例', async ({ step }) => {
  await step('工作表、合并格、数字、公式的结果、错误', () => {
    const buf = sample();
    expect(isCfb(buf)).toBe(true);
    const wb = readXls(buf);
    expect(wb.sheets.map((s) => s.name)).toEqual(['菜单', '长文字', '空表']);
    expect(wb.sheets[0]!.merges).toEqual(
      expect.arrayContaining([
        { r1: 1, r2: 1, c1: 0, c2: 1 },
        { r1: 4, r2: 6, c1: 0, c2: 0 },
      ]),
    );
    expect(val(wb, 0, 1, 0)).toBe('合并标题');
    expect([1, 2, 3, 4, 5].map((c) => val(wb, 0, 2, c))).toEqual(['3.14', '-1924.04', '123456789', '0.07', '46005']);
    expect(cell(wb, 0, 2, 0)).toEqual({ row: 2, col: 0, type: 'number', value: '42', formula: null });
    // 文字结果的公式（结果在 STRING 记录里）、数字结果的公式、勾选框（LibreOffice 存成数字 1）、空文字的公式不算格子、除以 0
    expect(cell(wb, 0, 3, 1)).toMatchObject({ type: 'string', value: '排骨汤' });
    expect(cell(wb, 0, 3, 2)).toMatchObject({ type: 'number', value: '3' });
    expect(val(wb, 0, 3, 3)).toBe('1');
    expect(cell(wb, 0, 3, 4)).toBeNull();
    expect(cell(wb, 0, 3, 5)).toMatchObject({ type: 'error', value: '#DIV/0!' });
    expect([val(wb, 0, 4, 0), val(wb, 0, 5, 0), val(wb, 0, 5, 1)]).toEqual(['午餐', null, '半荤']);
    expect([val(wb, 0, 7, 0), val(wb, 0, 7, 1)]).toEqual(['hello', 'Mixed 中文 text']);
    expect(wb.sheets[2]!.rows.size).toBe(0);
  });
  await step('共享字符串表分在几条 CONTINUE 里、字符串断在记录边界上也一字不差', () => {
    const wb = readXls(sample());
    const s = wb.sheets[1]!;
    expect(s.rows.size).toBe(400);
    for (let i = 0; i < 400; i++) {
      const no = String(i).padStart(3, '0');
      expect(val(wb, 1, i + 1, 0)).toBe(`柚子饭堂今天的午餐有红烧排骨清蒸鲈鱼和时令蔬菜汤${no}号`);
      expect(val(wb, 1, i + 1, 1)).toBe(String(i));
      expect(val(wb, 1, i + 1, 2)).toBe(`latin text number ${i} only ascii`);
    }
  });
  await step('上限：格子太多、行太多拒绝', () => {
    expect(() => readXls(sample(), { maxCells: 100 })).toThrow('单元格太多');
    expect(() => readXls(sample(), { maxRow: 50 })).toThrow('行太多');
    expect(() => readXls(sample(), { maxCols: 2 })).toThrow('列太多');
    expect(readXls(sample(), { maxSheets: 1 }).sheets).toHaveLength(1);
  });
});

test('读 .xls：手拼的边角情况', async ({ step }) => {
  await step('工作簿、工作表头尾和跨记录的文字各记一次，不多算也不漏算', () => {
    // 工作簿 BOF、BOUNDSHEET、SST、EOF，工作表 BOF、一个单元格、EOF。
    const simple = cfb(workbook('表', ['a'], [labelSst(0, 0, 0)]));
    expect(() => readXls(simple, { maxTotal: 20 })).toThrow('工作簿太大');
    expect(() => readXls(simple, { maxNodes: 6 })).toThrow('结构太大');
    expect(val(readXls(simple, { maxNodes: 7 }), 0, 1, 0)).toBe('a');

    // 公式的结果是文字，STRING 里只有 A，CONTINUE 里接上 B。
    const formula = rec(0x0006, Buffer.concat([u16(0, 0, 15), Buffer.alloc(6), u16(0xffff), Buffer.alloc(8)]));
    const start = rec(0x0207, Buffer.from([2, 0, 0, 65]));
    const more = rec(0x003c, Buffer.from([0, 66]));
    const continued = cfb(workbook('表', [], [formula, start, more]));
    expect(() => readXls(continued, { maxNodes: 8 })).toThrow('结构太大');
    expect(val(readXls(continued, { maxNodes: 9 }), 0, 1, 0)).toBe('AB');
  });
  await step('旧表里的合并格也不能局部交叠', () => {
    const merges = rec(0x00e5, u16(2, 0, 1, 0, 1, 1, 2, 1, 2));
    expect(() => readXls(cfb(workbook('表', [], [merges])))).toThrow('合并单元格互相重叠');
  });
  await step('不到 4096 字节的工作簿放在小扇区里；RK、MULRK 的数', () => {
    // RK：整数 42（42<<2|2）、0.07 按「除以 100」的整数 7（7<<2|3）；MULRK 一行三格：1、-5、3.5（双精度高 30 位）
    const half = Buffer.alloc(8);
    half.writeDoubleLE(3.5, 0);
    const rk35 = half.readUInt32LE(4);
    const wbStream = workbook(
      '一周',
      ['周一', '红烧肉'],
      [labelSst(0, 0, 0), labelSst(1, 0, 1), rk(2, 0, (42 << 2) | 2), rk(2, 1, (7 << 2) | 3), mulrk(3, 1, [(1 << 2) | 2, ((-5 << 2) | 2) >>> 0, rk35])],
    );
    expect(wbStream.length).toBeLessThan(4096);
    const wb = readXls(cfb(wbStream));
    expect(wb.sheets.map((s) => s.name)).toEqual(['一周']);
    expect([val(wb, 0, 1, 0), val(wb, 0, 2, 0), val(wb, 0, 3, 0), val(wb, 0, 3, 1)]).toEqual(['周一', '红烧肉', '42', '0.07']);
    expect([1, 2, 3].map((c) => val(wb, 0, 4, c))).toEqual(['1', '-5', '3.5']);
  });
  await step('大的工作簿放在普通扇区里', () => {
    const many = Array.from({ length: 300 }, (_, i) => `第${i}道菜`);
    const wb = readXls(
      cfb(
        workbook(
          '大表',
          many,
          many.map((_, i) => labelSst(i, 0, i)),
        ),
      ),
    );
    expect(wb.sheets[0]!.rows.size).toBe(300);
    expect(val(wb, 0, 300, 0)).toBe('第299道菜');
  });
  await step('坏文件、加密、老格式、不是表格：都报 XlsxReadError，不死循环', () => {
    const good = cfb(
      workbook(
        '大表',
        Array.from({ length: 300 }, (_, i) => `第${i}道菜`),
        [labelSst(0, 0, 0)],
      ),
    );
    // 扇区链有环：第 0 个扇区指回自己
    const loop = Buffer.from(good);
    const fatSector = loop.readUInt32LE(0x4c);
    loop.writeUInt32LE(0, 512 + fatSector * 512);
    expect(() => readXls(loop)).toThrow(XlsxReadError);
    // 截短
    expect(() => readXls(good.subarray(0, 1024))).toThrow(XlsxReadError);
    // 加了密码（工作簿里有 FILEPASS）
    expect(() => readXls(cfb(workbook('表', ['a'], [], [rec(0x002f, Buffer.alloc(6))])))).toThrow('加了密码');
    // Excel 95（BIFF5 的版本号）
    expect(() => readXls(cfb(Buffer.concat([bof(5, 0x0500), eof()])))).toThrow('老格式');
    // 复合文档里没有工作簿（比如 Word 文件）
    expect(() => readXls(cfb(Buffer.alloc(100), 'WordDocument'))).toThrow('不是 Excel 表格');
    expect(() => readXls(Buffer.from('not an excel file at all'))).toThrow(XlsxReadError);
  });
  await step('readWorkbook 按文件内容分新老：.xls 与 .xlsx 都读得出', () => {
    expect(readWorkbook(sample()).sheets[0]!.name).toBe('菜单');
    const xlsx = zip([
      { name: 'xl/workbook.xml', data: Buffer.from('<workbook xmlns:r="w"><sheets><sheet name="新表" sheetId="1" r:id="rId1"/></sheets></workbook>') },
      { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
      { name: 'xl/worksheets/sheet1.xml', data: Buffer.from('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>周一</t></is></c></row></sheetData></worksheet>') },
    ]);
    const wb = readWorkbook(xlsx);
    expect(wb.sheets[0]!.name).toBe('新表');
    expect(val(wb, 0, 1, 0)).toBe('周一');
  });
});

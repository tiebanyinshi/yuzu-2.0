// 读老版本的 Excel（.xls：Excel 97–2003 / WPS 存的 BIFF8）（店主 2026-12-12：厨房每周发的员工餐菜单是 WPS 存的 .xls，
// 后台「柚子饭堂 → 菜单」直接导入，不用先另存）。只用 Node 自带的，不加依赖；读出来与 readXlsx 同一个样子（XlsxWorkbook）。
//
// 读：复合文档（CFB，扇区 512 / 4096 字节，含小扇区）里的 Workbook 流；工作表名、共享字符串（跨 CONTINUE 记录）、
// 文字、数字（NUMBER / RK / MULRK）、布尔与错误、公式存的结果（公式原文不读，formula 一律为 null）、合并格。
// 不读：样式、图、超链接、批注。加了密码的、Excel 95 以前的老格式报错，请另存为 .xlsx 再传。
// 坏文件、恶意文件：扇区链有环、越界、记录不完整、单元格太多都报错（XlsxReadError），不死循环、不按文件里写的大小先开内存。

import { colName } from './xlsx';
import { readXlsx, XlsxReadError, type XlsxCell, type XlsxLimits, type XlsxSheet, type XlsxWorkbook } from './xlsx-read';

const CFB_SIGNATURE = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const END_OF_CHAIN = 0xfffffffe;
/** 比这个大的扇区号都是特殊值（空、链尾、FAT 扇区、DIFAT 扇区） */
const MAX_REG_SECT = 0xfffffffa;
const DIR_ENTRY = 128;

/** 默认上限：与 .xlsx 一样 50 万个单元格；共享字符串最多 100 万条 */
const MAX_CELLS = 500_000;
const MAX_SST = 1_000_000;

const corrupt = (what: string) => new XlsxReadError(`Excel 文件已损坏（${what}），请用 Excel 或 WPS 打开后另存再传`);

/** 文件头是不是复合文档（.xls、加了密码的 .xlsx、.doc 都是这个头） */
export const isCfb = (buf: Buffer) => buf.length >= 8 && buf.subarray(0, 8).equals(CFB_SIGNATURE);

// ───────────────────────── 复合文档（CFB） ─────────────────────────

interface DirEntry {
  name: string;
  type: number;
  start: number;
  size: number;
}

/** 从复合文档里取出名字是 names 之一（不分大小写，按 names 的先后）的流；没有返回 null */
function readCfbStream(buf: Buffer, names: readonly string[]): { name: string; data: Buffer } | null {
  if (buf.length < 512 || !isCfb(buf)) throw new XlsxReadError('不是有效的 Excel 文件（.xls）');
  const shift = buf.readUInt16LE(0x1e);
  if (shift !== 9 && shift !== 12) throw corrupt('扇区大小不对');
  if (buf.readUInt16LE(0x20) !== 6) throw corrupt('小扇区大小不对');
  const size = 1 << shift;
  const sectors = Math.ceil((buf.length - size) / size);
  if (sectors <= 0) throw corrupt('没有内容');
  const sector = (n: number) => {
    if (n >= sectors) throw corrupt('扇区越界');
    return buf.subarray((n + 1) * size, (n + 2) * size);
  };
  const perSector = size / 4;

  // FAT 扇区的位置：文件头里 109 个，再沿 DIFAT 扇区链往下
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = buf.readUInt32LE(0x4c + i * 4);
    if (s <= MAX_REG_SECT) fatSectors.push(s);
  }
  let difat = buf.readUInt32LE(0x44);
  const difatCount = buf.readUInt32LE(0x48);
  const seenDifat = new Set<number>();
  for (let i = 0; i < difatCount && difat <= MAX_REG_SECT; i++) {
    if (seenDifat.has(difat) || seenDifat.size >= sectors) throw corrupt('DIFAT 链有环');
    seenDifat.add(difat);
    const s = sector(difat);
    for (let j = 0; j < perSector - 1 && (j + 1) * 4 <= s.length; j++) {
      const f = s.readUInt32LE(j * 4);
      if (f <= MAX_REG_SECT) fatSectors.push(f);
    }
    difat = s.length >= perSector * 4 ? s.readUInt32LE((perSector - 1) * 4) : END_OF_CHAIN;
  }
  if (fatSectors.length > sectors) throw corrupt('FAT 太大');
  const fat = new Uint32Array(fatSectors.length * perSector).fill(END_OF_CHAIN);
  fatSectors.forEach((f, k) => {
    const s = sector(f);
    for (let j = 0; j < perSector && (j + 1) * 4 <= s.length; j++) fat[k * perSector + j] = s.readUInt32LE(j * 4);
  });

  /** 沿扇区链读：每个扇区只许走一次（有环、越界都算坏文件）；limit 是最多要几个字节 */
  const chain = (start: number, table: Uint32Array, count: number, read: (n: number) => Buffer, limit: number): Buffer => {
    const parts: Buffer[] = [];
    let got = 0;
    const seen = new Set<number>();
    for (let s = start; s !== END_OF_CHAIN && got < limit; s = table[s]!) {
      if (s > MAX_REG_SECT || s >= table.length || s >= count || seen.has(s)) throw corrupt('扇区链不对');
      seen.add(s);
      const part = read(s);
      parts.push(part);
      got += part.length;
    }
    return Buffer.concat(parts);
  };
  const readBig = (start: number, bytes: number) => {
    const data = chain(start, fat, sectors, sector, bytes);
    if (data.length < bytes) throw corrupt('流比写的短');
    return data.subarray(0, bytes);
  };

  // 目录：一项 128 字节
  const dirData = chain(buf.readUInt32LE(0x30), fat, sectors, sector, Infinity);
  const entries: DirEntry[] = [];
  for (let off = 0; off + DIR_ENTRY <= dirData.length; off += DIR_ENTRY) {
    const nameLen = Math.min(dirData.readUInt16LE(off + 0x40), 64);
    const high = shift === 12 ? dirData.readUInt32LE(off + 0x7c) : 0;
    entries.push({
      name: dirData.toString('utf16le', off, off + Math.max(0, nameLen - 2)),
      type: dirData[off + 0x42]!,
      start: dirData.readUInt32LE(off + 0x74),
      // 版本 3（512 字节扇区）的大小只看低 32 位；版本 4 高 32 位不为 0 的（超过 4 GB）不收
      size: high ? Number.MAX_SAFE_INTEGER : dirData.readUInt32LE(off + 0x78),
    });
  }
  const root = entries[0];
  if (!root || root.type !== 5) throw corrupt('没有根目录');
  if (entries.some((e) => e.type === 2 && e.name === 'EncryptedPackage')) throw new XlsxReadError('Excel 文件加了密码，请去掉密码后再导入');

  let found: DirEntry | undefined;
  for (const want of names) {
    found = entries.find((e) => e.type === 2 && e.name.toLowerCase() === want.toLowerCase());
    if (found) break;
  }
  if (!found) return null;
  if (found.size > buf.length * 2) throw corrupt('流的大小不对');

  const cutoff = buf.readUInt32LE(0x38);
  if (found.size >= cutoff) return { name: found.name, data: readBig(found.start, found.size) };
  // 小于 4096 字节的流放在小扇区里：小扇区（64 字节）在根目录的流里，按小 FAT 串起来
  if (root.size > buf.length * 2) throw corrupt('小扇区流的大小不对');
  const miniStream = readBig(root.start, root.size);
  const miniFatData = chain(buf.readUInt32LE(0x3c), fat, sectors, sector, buf.readUInt32LE(0x40) * size);
  const miniFat = new Uint32Array(Math.floor(miniFatData.length / 4));
  for (let j = 0; j < miniFat.length; j++) miniFat[j] = miniFatData.readUInt32LE(j * 4);
  const miniCount = Math.floor(miniStream.length / 64);
  const data = chain(found.start, miniFat, miniCount, (n) => miniStream.subarray(n * 64, n * 64 + 64), found.size);
  if (data.length < found.size) throw corrupt('流比写的短');
  return { name: found.name, data: data.subarray(0, found.size) };
}

// ───────────────────────── BIFF8 记录 ─────────────────────────

const R = {
  BOF: 0x0809,
  EOF: 0x000a,
  FILEPASS: 0x002f,
  BOUNDSHEET: 0x0085,
  SST: 0x00fc,
  CONTINUE: 0x003c,
  LABELSST: 0x00fd,
  LABEL: 0x0204,
  RSTRING: 0x00d6,
  NUMBER: 0x0203,
  RK: 0x027e,
  MULRK: 0x00bd,
  BOOLERR: 0x0205,
  FORMULA: 0x0006,
  STRING: 0x0207,
  MERGECELLS: 0x00e5,
  ROW: 0x0208,
} as const;

class Cursor {
  constructor(
    private readonly s: Buffer,
    public pos: number,
  ) {}
  peekType(): number | null {
    return this.pos + 4 <= this.s.length ? this.s.readUInt16LE(this.pos) : null;
  }
  next(): { type: number; data: Buffer } | null {
    if (this.pos + 4 > this.s.length) return null;
    const type = this.s.readUInt16LE(this.pos);
    const len = this.s.readUInt16LE(this.pos + 2);
    if (this.pos + 4 + len > this.s.length) throw corrupt('记录不完整');
    const data = this.s.subarray(this.pos + 4, this.pos + 4 + len);
    this.pos += 4 + len;
    return { type, data };
  }
  /** 紧跟着的 CONTINUE 记录（长字符串、共享字符串表接在后面） */
  continues(): Buffer[] {
    const out: Buffer[] = [];
    while (this.peekType() === R.CONTINUE) out.push(this.next()!.data);
    return out;
  }
}

/**
 * 跨记录读：共享字符串表与长字符串分在几条 CONTINUE 里。字符在记录边界断开时，下一条记录的第一个字节是新的「是不是双字节」标记；
 * 别的字节（字符串头、富文本格式、注音）断开时直接接着读。
 */
class Segments {
  private i = 0;
  private p = 0;
  constructor(private readonly segs: Buffer[]) {}
  private settle() {
    while (this.i < this.segs.length && this.p >= this.segs[this.i]!.length) {
      this.i++;
      this.p = 0;
    }
  }
  get done(): boolean {
    this.settle();
    return this.i >= this.segs.length;
  }
  skip(n: number) {
    let left = n;
    while (left > 0) {
      this.settle();
      const seg = this.segs[this.i];
      if (!seg) throw corrupt('字符串表不完整');
      const take = Math.min(left, seg.length - this.p);
      this.p += take;
      left -= take;
    }
  }
  private bytes(n: number): Buffer {
    const out = Buffer.alloc(n);
    let got = 0;
    while (got < n) {
      this.settle();
      const seg = this.segs[this.i];
      if (!seg) throw corrupt('字符串表不完整');
      const take = Math.min(n - got, seg.length - this.p);
      seg.copy(out, got, this.p, this.p + take);
      this.p += take;
      got += take;
    }
    return out;
  }
  u8 = () => this.bytes(1)[0]!;
  u16 = () => this.bytes(2).readUInt16LE(0);
  u32 = () => this.bytes(4).readUInt32LE(0);
  chars(count: number, highByte: boolean): string {
    let high = highByte;
    let left = count;
    let out = '';
    while (left > 0) {
      const seg = this.segs[this.i];
      if (!seg) throw corrupt('字符串不完整');
      if (this.p >= seg.length) {
        // 字符在这里断开：下一条记录先是一个标记字节
        this.i++;
        const nextSeg = this.segs[this.i];
        if (!nextSeg || nextSeg.length < 1) throw corrupt('字符串不完整');
        high = (nextSeg[0]! & 1) === 1;
        this.p = 1;
        continue;
      }
      const width = high ? 2 : 1;
      const avail = Math.floor((seg.length - this.p) / width);
      if (avail === 0) {
        // 记录末尾只剩半个双字节字：当作在这里断开（与 xlrd 一样宽松）
        this.p = seg.length;
        continue;
      }
      const take = Math.min(left, avail);
      out += seg.toString(high ? 'utf16le' : 'latin1', this.p, this.p + take * width);
      this.p += take * width;
      left -= take;
    }
    return out;
  }
  /** XLUnicodeRichExtendedString（共享字符串表里的一条）或带 16 位长度的 XLUnicodeString（rich=false） */
  unicodeString(rich: boolean): string {
    const cch = this.u16();
    const flags = this.u8();
    const runs = rich && flags & 0x08 ? this.u16() : 0;
    const ext = rich && flags & 0x04 ? this.u32() : 0;
    const text = this.chars(cch, (flags & 1) === 1);
    this.skip(runs * 4);
    this.skip(ext);
    return text;
  }
}

function readSst(segs: Buffer[]): string[] {
  const r = new Segments(segs);
  r.u32(); // 总共引用了几次，用不着
  const unique = r.u32();
  if (unique > MAX_SST) throw new XlsxReadError('Excel 文件的文字太多');
  const out: string[] = [];
  for (let k = 0; k < unique && !r.done; k++) out.push(r.unicodeString(true));
  return out;
}

/** 单元格里的 RK 数：低两位是「除以 100」与「是整数」 */
function rkValue(rk: number): number {
  let v: number;
  if (rk & 2) v = rk >> 2;
  else {
    const b = Buffer.alloc(8);
    b.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4);
    v = b.readDoubleLE(0);
  }
  return rk & 1 ? v / 100 : v;
}

const ERROR_TEXT: Record<number, string> = { 0x00: '#NULL!', 0x07: '#DIV/0!', 0x0f: '#VALUE!', 0x17: '#REF!', 0x1d: '#NAME?', 0x24: '#NUM!', 0x2a: '#N/A' };

/** 记录开头的「是不是 BIFF8」：Excel 97 以后版本号是 0x0600 */
function checkBof(data: Buffer) {
  if (data.length < 4 || data.readUInt16LE(0) !== 0x0600) throw new XlsxReadError('这是 Excel 95 以前的老格式，请用 Excel 或 WPS 另存为 .xlsx 再导入');
}

export function readXls(buf: Buffer, limits: XlsxLimits = {}): XlsxWorkbook {
  const stream = readCfbStream(buf, ['Workbook', 'Book']);
  if (!stream) throw new XlsxReadError('这个文件不是 Excel 表格（里面没有工作簿）');
  if (stream.name.toLowerCase() === 'book') throw new XlsxReadError('这是 Excel 95 以前的老格式，请用 Excel 或 WPS 另存为 .xlsx 再导入');
  const wb = stream.data;
  const maxCells = limits.maxCells ?? MAX_CELLS;

  // 工作簿那一段：工作表在流里的位置与名字、共享字符串表
  const cur = new Cursor(wb, 0);
  const first = cur.next();
  if (!first || first.type !== R.BOF) throw corrupt('开头不是工作簿');
  checkBof(first.data);
  const boundSheets: { pos: number; name: string }[] = [];
  let sst: string[] = [];
  for (let rec = cur.next(); rec && rec.type !== R.EOF; rec = cur.next()) {
    if (rec.type === R.FILEPASS) throw new XlsxReadError('Excel 文件加了密码，请去掉密码后再导入');
    if (rec.type === R.BOUNDSHEET) {
      if (rec.data.length < 8) throw corrupt('工作表名不完整');
      // 只要普通工作表（图表页、宏表跳过）
      if (rec.data[5] !== 0) continue;
      const cch = rec.data[6]!;
      const high = (rec.data[7]! & 1) === 1;
      const name = rec.data.toString(high ? 'utf16le' : 'latin1', 8, 8 + cch * (high ? 2 : 1));
      boundSheets.push({ pos: rec.data.readUInt32LE(0), name });
    } else if (rec.type === R.SST) {
      sst = readSst([rec.data, ...cur.continues()]);
    }
  }

  const sheets: XlsxSheet[] = [];
  let cells = 0;
  for (const bs of boundSheets) {
    if (limits.maxSheets !== undefined && sheets.length >= limits.maxSheets) break;
    const sheet: XlsxSheet = { name: bs.name, rows: new Map(), rowElements: 0, merges: [], hyperlinks: new Map() };
    const sc = new Cursor(wb, bs.pos);
    const bof = sc.next();
    if (!bof || bof.type !== R.BOF) throw corrupt(`工作表「${bs.name}」的位置不对`);
    checkBof(bof.data);
    let depth = 1;
    let pendingFormula: { row: number; col: number } | null = null;
    const put = (r: number, c: number, type: XlsxCell['type'], value: string) => {
      if (type === 'string' && value === '') return;
      const row = r + 1;
      if (++cells > maxCells) throw new XlsxReadError('Excel 文件的单元格太多');
      if (limits.maxRow !== undefined && row > limits.maxRow) throw new XlsxReadError(`Excel 文件的行太多（第 ${row} 行有内容，最多 ${limits.maxRow} 行）`);
      if (limits.maxCols !== undefined && c >= limits.maxCols) throw new XlsxReadError(`Excel 文件的列太多（${colName(c)} 列有内容，最多 ${limits.maxCols} 列）`);
      let line = sheet.rows.get(row);
      if (!line) sheet.rows.set(row, (line = new Map()));
      line.set(c, { row, col: c, type, value, formula: null });
    };
    for (let rec = sc.next(); rec; rec = sc.next()) {
      const d = rec.data;
      if (rec.type === R.BOF) {
        depth++;
        continue;
      }
      if (rec.type === R.EOF) {
        if (--depth === 0) break;
        continue;
      }
      // 工作表里嵌的图表等：里面的记录不算这张表的格子
      if (depth > 1) continue;
      if (rec.type === R.STRING) {
        if (pendingFormula) {
          const text = new Segments([d, ...sc.continues()]).unicodeString(false);
          put(pendingFormula.row, pendingFormula.col, 'string', text);
        }
        pendingFormula = null;
        continue;
      }
      if (rec.type === R.ROW) {
        sheet.rowElements += 1;
        continue;
      }
      if (rec.type === R.MERGECELLS) {
        const n = d.length >= 2 ? d.readUInt16LE(0) : 0;
        for (let k = 0; k < n && 2 + (k + 1) * 8 <= d.length; k++) {
          const o = 2 + k * 8;
          sheet.merges.push({ r1: d.readUInt16LE(o) + 1, r2: d.readUInt16LE(o + 2) + 1, c1: d.readUInt16LE(o + 4), c2: d.readUInt16LE(o + 6) });
        }
        continue;
      }
      const isCell =
        rec.type === R.LABELSST ||
        rec.type === R.LABEL ||
        rec.type === R.RSTRING ||
        rec.type === R.NUMBER ||
        rec.type === R.RK ||
        rec.type === R.MULRK ||
        rec.type === R.BOOLERR ||
        rec.type === R.FORMULA;
      if (!isCell) continue;
      pendingFormula = null;
      if (d.length < 6) throw corrupt('单元格不完整');
      const r = d.readUInt16LE(0);
      const c = d.readUInt16LE(2);
      switch (rec.type) {
        case R.LABELSST:
          if (d.length < 10) throw corrupt('单元格不完整');
          put(r, c, 'string', sst[d.readUInt32LE(6)] ?? '');
          break;
        case R.LABEL:
        case R.RSTRING:
          put(r, c, 'string', new Segments([d.subarray(6)]).unicodeString(false));
          break;
        case R.NUMBER:
          if (d.length < 14) throw corrupt('单元格不完整');
          put(r, c, 'number', String(d.readDoubleLE(6)));
          break;
        case R.RK:
          if (d.length < 10) throw corrupt('单元格不完整');
          put(r, c, 'number', String(rkValue(d.readUInt32LE(6))));
          break;
        case R.MULRK: {
          const n = Math.floor((d.length - 6) / 6);
          for (let k = 0; k < n; k++) put(r, c + k, 'number', String(rkValue(d.readUInt32LE(4 + k * 6 + 2))));
          break;
        }
        case R.BOOLERR:
          if (d.length < 8) throw corrupt('单元格不完整');
          if (d[7]) put(r, c, 'error', ERROR_TEXT[d[6]!] ?? '#N/A');
          else put(r, c, 'boolean', d[6] ? '1' : '0');
          break;
        case R.FORMULA: {
          if (d.length < 14) throw corrupt('公式不完整');
          // 存的结果：后两个字节是 0xFFFF 时不是数字——0 文字（在后面的 STRING 记录里）、1 布尔、2 错误、3 空文字
          if (d.readUInt16LE(12) !== 0xffff) put(r, c, 'number', String(d.readDoubleLE(6)));
          else if (d[6] === 0) pendingFormula = { row: r, col: c };
          else if (d[6] === 1) put(r, c, 'boolean', d[8] ? '1' : '0');
          else if (d[6] === 2) put(r, c, 'error', ERROR_TEXT[d[8]!] ?? '#N/A');
          break;
        }
      }
    }
    sheets.push(sheet);
  }
  return { sheets, cellImages: new Map(), cellImageTargets: new Map() };
}

/** Excel 文件不管新老：复合文档头的按 .xls 读，别的按 .xlsx 读（看文件内容，不看文件名：改过扩展名的也认得） */
export function readWorkbook(buf: Buffer, limits: XlsxLimits = {}): XlsxWorkbook {
  return isCfb(buf) ? readXls(buf, limits) : readXlsx(buf, limits);
}

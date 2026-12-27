// 读 .xlsx（v0.7.10，8–10 月旧账只读对照）：只用 Node 自带的 zlib，不加依赖，也不读样式表
// （WPS 存的样式表有些表格库都读不了）。
//
// 读：工作表名、共享字符串、内联文字、数字、布尔、公式原文与文件里存的计算结果、合并格、超链接、
// WPS 的单元格图（`DISPIMG("ID_…",1)` 指向 xl/cellimages.xml）。只读需要的部分，认不出的结构直接报错。

import { inflateRawSync } from 'node:zlib';
import { colName } from './xlsx';

export class XlsxReadError extends Error {}

// ───────────────────────── 上限 ─────────────────────────
// 上传的文件不可信，文件小不等于内容少：解压、结构、单元格每一层都先量、再开内存。.xls（xls-read.ts）用同一套。

/** 包里单个部件解压后最大多少字节 */
const MAX_ENTRY = 64 * 1024 * 1024;
/** 整份解压后最大多少字节（含图片） */
const MAX_TOTAL = 256 * 1024 * 1024;
/** 交给 XML 解析的合计最大多少字节（不含图片；一个部件读几次算几次） */
const MAX_XML = 128 * 1024 * 1024;
/**
 * 文件的结构最大多大（XML 的元素加属性、.xls 的记录）：2.7 万行 × 18 列的明细约 300 万。
 * 这个数对应的内存要装得进门店机应用进程的堆（约 1 GB），调大以前先量
 */
const MAX_NODES = 4_000_000;
/** 有内容的单元格最多多少个 */
const MAX_CELLS = 500_000;
/** 各张工作表「有内容的行数 × 最宽写到第几列」合计最多多少：读表的人按这个大小铺成一行一个数组，正常的明细不到 50 万 */
const MAX_GRID = 5_000_000;
const MAX_SHEETS = 1_000;
/** Excel 的上限：XFD 列（16384 列）、1048576 行 */
const EXCEL_MAX_COL = 16383;
const EXCEL_MAX_ROW = 1_048_576;

/** 调用方只能收紧上限。未设置、NaN 或更大的值仍用默认上限。 */
const capped = (value: number | undefined, ceiling: number) => (value !== undefined && value < ceiling ? value : ceiling);

/** 读表的上限：不给的用上面的默认值；用途单一的导入（如工资表）可以收得更紧 */
export interface XlsxLimits {
  maxTotal?: number;
  maxCells?: number;
  /** 有内容的单元格最大行号（从 1 起）、最多多少列（Codex 审查 6190bd4） */
  maxRow?: number;
  maxCols?: number;
  /** 结构规模：没有内容的空行、空格子、无关属性也算在内（Codex 安全审查 503f199、f6c14e7） */
  maxNodes?: number;
  /** 只读前几张工作表（工资表只要第一张） */
  maxSheets?: number;
  /** 顺便看哪几行有浮在格子上面的图片（商品图导入要提醒「没嵌进单元格」）；别的导入不用，不读 */
  floatingImages?: boolean;
  /** 培训预览只显示不相交的合并区。导入默认整份拒绝，不能悄悄改掉表格的含义。 */
  overlappingMerges?: 'discard';
}

/** 读一份文件时一路累计用了多少，超了就拒绝：.xlsx 与 .xls 同一套上限、同一句提示 */
export class ReadBudget {
  private nodeCount = 0;
  private cellCount = 0;
  private gridCount = 0;
  private sheetCount = 0;
  private readonly maxNodes: number;
  private readonly maxCells: number;
  private readonly maxRow: number;
  private readonly maxCols: number;
  readonly maxTotal: number;
  private readonly discardOverlaps: boolean;
  constructor(limits: XlsxLimits) {
    this.discardOverlaps = limits.overlappingMerges === 'discard';
    this.maxNodes = capped(limits.maxNodes, MAX_NODES);
    this.maxCells = capped(limits.maxCells, MAX_CELLS);
    this.maxRow = capped(limits.maxRow, EXCEL_MAX_ROW);
    this.maxCols = capped(limits.maxCols, EXCEL_MAX_COL + 1);
    this.maxTotal = capped(limits.maxTotal, MAX_TOTAL);
  }
  nodes(n: number) {
    this.nodeCount += n;
    if (this.nodeCount > this.maxNodes) throw new XlsxReadError('Excel 文件的结构太大（空行、空格子太多），请删掉多余的行列后另存再传');
  }
  /** 一个有内容的单元格：row 从 1 起，col 从 0 起 */
  cell(row: number, col: number) {
    const { maxCells, maxRow, maxCols } = this;
    if (++this.cellCount > maxCells) throw new XlsxReadError('Excel 文件的单元格太多');
    if (row > maxRow) throw new XlsxReadError(`Excel 文件的行太多（第 ${row} 行有内容，最多 ${maxRow} 行）`);
    if (col >= maxCols) throw new XlsxReadError(`Excel 文件的列太多（${colName(col)} 列有内容，最多 ${maxCols} 列）`);
  }
  /** 一张读完的工作表 */
  sheet({ name, rows, merges }: XlsxSheet) {
    if (++this.sheetCount > MAX_SHEETS) throw new XlsxReadError(`Excel 文件的工作表太多（最多 ${MAX_SHEETS} 张）`);
    let width = 0;
    for (const line of rows.values()) {
      for (const col of line.keys()) width = Math.max(width, col + 1);
    }
    checkMerges(name, merges, this.discardOverlaps);
    this.gridCount += rows.size * width;
    if (this.gridCount > MAX_GRID) throw new XlsxReadError(`工作表「${name}」太稀疏（${rows.size} 行，最右写到 ${colName(width - 1)} 列），请删掉右边多余的列后另存再传`);
  }
}

/** 按起始行往下扫，记每段列已被合并到哪一行。按列二分，只查相交的段，不逐格展开，也不把合并区域两两比较。 */
function checkMerges(name: string, merges: XlsxMerge[], discard: boolean): void {
  if (!merges.length) return;
  let width = 1;
  for (const m of merges) {
    if (m.r1 > m.r2 || m.c1 > m.c2 || m.c2 > EXCEL_MAX_COL) throw new XlsxReadError(`工作表「${name}」的合并单元格范围不对，请取消合并后另存再传`);
    while (width <= m.c2) width *= 2;
  }
  if (merges.length === 1) return;
  // full 是整段被占到的末行，any 是段内任一列被占到的最晚一行。只要有一格在旧区域内就重叠。
  const full = new Uint32Array(2 * width);
  const any = new Uint32Array(2 * width);
  function overlaps(m: XlsxMerge, i: number, left: number, right: number): boolean {
    if (any[i]! < m.r1) return false;
    if (full[i]! >= m.r1 || (m.c1 <= left && right <= m.c2)) return true;
    const mid = (left + right) >> 1;
    return (m.c1 <= mid && overlaps(m, 2 * i, left, mid)) || (m.c2 > mid && overlaps(m, 2 * i + 1, mid + 1, right));
  }
  function add(m: XlsxMerge, i: number, left: number, right: number): void {
    any[i] = Math.max(any[i]!, m.r2);
    if (m.c1 <= left && right <= m.c2) {
      full[i] = m.r2;
      return;
    }
    const mid = (left + right) >> 1;
    if (m.c1 <= mid) add(m, 2 * i, left, mid);
    if (m.c2 > mid) add(m, 2 * i + 1, mid + 1, right);
  }
  // 检查顺序按起始行，返回仍按文件顺序。丢弃的合并区不占格子。
  const dropped = new Set<XlsxMerge>();
  for (const m of merges.toSorted((a, b) => a.r1 - b.r1)) {
    if (!overlaps(m, 1, 0, width - 1)) add(m, 1, 0, width - 1);
    else if (discard) dropped.add(m);
    else throw new XlsxReadError(`工作表「${name}」的合并单元格互相重叠，请取消合并后另存再传`);
  }
  if (dropped.size) {
    let count = 0;
    for (const m of merges) if (!dropped.has(m)) merges[count++] = m;
    merges.length = count;
  }
}

// ───────────────────────── ZIP ─────────────────────────

export function unzip(buf: Buffer, limit?: number): Map<string, Buffer> {
  const maxTotal = capped(limit, MAX_TOTAL);
  const sig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const end = buf.lastIndexOf(sig);
  if (end < 0 || end + 22 > buf.length) throw new XlsxReadError('不是有效的 Excel 文件（.xlsx）');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  if (count === 0xffff || p === 0xffffffff) throw new XlsxReadError('文件太大（ZIP64），请另存为普通的 .xlsx');
  const out = new Map<string, Buffer>();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new XlsxReadError('Excel 文件已损坏（目录不完整）');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? 'utf8' : 'latin1');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new XlsxReadError('Excel 文件加了密码，请去掉密码后再导入');
    if (usize > MAX_ENTRY) throw new XlsxReadError(`文件里的「${name}」太大`);
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new XlsxReadError('Excel 文件已损坏（文件头不对）');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + csize);
    let data: Buffer;
    if (method === 0) {
      if (body.length > MAX_ENTRY || total + body.length > maxTotal) throw new XlsxReadError('Excel 文件解压后太大');
      data = Buffer.from(body);
    }
    // 解压时就按剩下的额度封顶：额度小的（如培训的 Excel 预览）不会先解出 64 MB 再判太大（Codex 安全审查 57dd2f6）
    else if (method === 8) {
      try {
        data = inflateRawSync(body, { maxOutputLength: Math.max(1, Math.min(MAX_ENTRY, maxTotal - total + 1)) });
      } catch (e) {
        throw new XlsxReadError((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'Excel 文件解压后太大' : 'Excel 文件已损坏（内容解不开）');
      }
    } else throw new XlsxReadError(`不支持的压缩方式（${method}）`);
    total += data.length;
    if (total > maxTotal) throw new XlsxReadError('Excel 文件解压后太大');
    out.set(name, data);
  }
  return out;
}

// ───────────────────────── XML（只认元素、属性、文字） ─────────────────────────

export interface XmlNode {
  /** 去掉前缀的标签名 */
  name: string;
  attrs: Readonly<Record<string, string>>;
  children: readonly XmlNode[];
  /** 直接在这个元素里的文字（不含子元素） */
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      // 超出 Unicode 范围的字符引用（&#1114112; 等）原样留着，不让 String.fromCodePoint 抛错（Codex 安全审查 ed6178f）
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

/** 没有属性、没有子元素的共用这两份：大表格里一半以上的元素是这样，各自新建一份要多占一半内存 */
const NO_ATTRS: XmlNode['attrs'] = Object.freeze({});
const NO_CHILDREN: XmlNode['children'] = Object.freeze([]);

const local = (name: string) => name.slice(name.indexOf(':') + 1);

const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/** 一个元素最多几个属性（正常的 Excel 不过十来个）：超了拒绝，不建几十万个键（复核 139c8f5 的 P2） */
const XML_MAX_ATTRS = 64;

/**
 * 读一个标签里的属性：从左往右一次扫完，名字后面不是「=」的跳过、引号没配对的拒绝。
 * 不用正则逐个找「名字 = 值」：没有等号的长片段会每个字符重试一遍（二次方耗时，Codex 审查 8e1514e）
 */
function readAttrs(tag: string, start: number): XmlNode['attrs'] {
  let out: Record<string, string> | undefined;
  let j = start;
  const n = tag.length;
  let count = 0;
  while (j < n) {
    while (j < n && isSpace(tag[j])) j++;
    const nameStart = j;
    while (j < n && !isSpace(tag[j]) && tag[j] !== '=') j++;
    const name = tag.slice(nameStart, j);
    while (j < n && isSpace(tag[j])) j++;
    if (tag[j] !== '=') continue;
    j++;
    while (j < n && isSpace(tag[j])) j++;
    const q = tag[j];
    if (q !== '"' && q !== "'") continue;
    const end = tag.indexOf(q, j + 1);
    if (end < 0) throw new XlsxReadError('Excel 文件里的 XML 不完整');
    if (name) {
      if (++count > XML_MAX_ATTRS) throw new XlsxReadError('Excel 文件里的 XML 一个元素的属性太多，请另存后再传');
      (out ??= {})[name] = decode(tag.slice(j + 1, end));
    }
    j = end + 1;
  }
  return out ?? NO_ATTRS;
}

/** XML 元素最多套多少层 */
const XML_MAX_DEPTH = 64;

/**
 * 不建树，先数这段 XML 的结构规模：元素、注释、声明各算一个（「<」后面不是「/」的），属性大约一个「=」一个。
 * 只数元素不够：带一串无关属性的空行一样占内存（Codex 安全审查 f6c14e7）
 */
function countNodes(xml: Buffer): number {
  let n = 0;
  for (let i = 0; i < xml.length; i++) {
    const c = xml[i];
    if (c === 0x3d || (c === 0x3c && xml[i + 1] !== 0x2f)) n++;
  }
  return n;
}

export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '#root', attrs: NO_ATTRS, children: NO_CHILDREN, text: '' };
  const stack: XmlNode[] = [root];
  const names: string[] = [];
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) {
      stack[stack.length - 1]!.text += decode(xml.slice(i));
      break;
    }
    if (lt > i) stack[stack.length - 1]!.text += decode(xml.slice(i, lt));
    if (xml.startsWith('<?', lt)) {
      const e = xml.indexOf('?>', lt);
      i = e < 0 ? n : e + 2;
      continue;
    }
    if (xml.startsWith('<!--', lt)) {
      const e = xml.indexOf('-->', lt);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const e = xml.indexOf(']]>', lt);
      stack[stack.length - 1]!.text += xml.slice(lt + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const e = xml.indexOf('>', lt);
      i = e < 0 ? n : e + 1;
      continue;
    }
    const gt = xml.indexOf('>', lt);
    if (gt < 0) throw new XlsxReadError('Excel 文件里的 XML 不完整');
    if (xml[lt + 1] === '/') {
      if (stack.length === 1 || names.pop() !== xml.slice(lt + 2, gt).trimEnd()) throw new XlsxReadError('Excel 文件里的 XML 不完整');
      stack.pop();
      i = gt + 1;
      continue;
    }
    const selfClosing = xml[gt - 1] === '/';
    const inner = xml.slice(lt + 1, selfClosing ? gt - 1 : gt);
    const m = /^([^\s/>]+)/.exec(inner);
    if (!m) throw new XlsxReadError('Excel 文件里的 XML 不完整');
    const node: XmlNode = { name: local(m[1]!), attrs: readAttrs(inner, m[1]!.length), children: NO_CHILDREN, text: '' };
    const parent = stack[stack.length - 1]!;
    if (parent.children === NO_CHILDREN) parent.children = [node];
    else (parent.children as XmlNode[]).push(node);
    if (!selfClosing) {
      // 正常的 Excel 嵌套不过十几层；限住深度，免得几层套几千层的小文件让后面的递归取文字、找后代反复遍历（Codex 审查 f6c14e7）
      if (stack.length >= XML_MAX_DEPTH) throw new XlsxReadError('Excel 文件里的 XML 嵌套太深');
      names.push(m[1]!);
      stack.push(node);
    }
    i = gt + 1;
  }
  if (stack.length !== 1) throw new XlsxReadError('Excel 文件里的 XML 不完整');
  return root;
}

/** 按去掉前缀的名称取属性；同名时取带前缀的（r:id、r:embed） */
export function attr(node: XmlNode, name: string): string | undefined {
  let plain: string | undefined;
  for (const [k, v] of Object.entries(node.attrs)) {
    if (k === name) plain = v;
    else if (local(k) === name) return v;
  }
  return plain;
}

export function* descendants(node: XmlNode, name: string): Generator<XmlNode> {
  for (const c of node.children) {
    if (c.name === name) yield c;
    yield* descendants(c, name);
  }
}

const child = (node: XmlNode, name: string) => node.children.find((c) => c.name === name);

/** 元素下所有文字（共享字符串的富文本里多段 <t> 拼起来；注音 <rPh> 不算） */
function textOf(node: XmlNode): string {
  if (node.name === 'rPh' || node.name === 'phoneticPr') return '';
  return node.text + node.children.map(textOf).join('');
}

// ───────────────────────── 工作簿 ─────────────────────────

export interface XlsxCell {
  /** 从 1 起 */
  row: number;
  /** 从 0 起（A = 0） */
  col: number;
  type: 'number' | 'string' | 'boolean' | 'error';
  /** 文件里存的值（数字是原文，如「-1924.04」）；公式没有存结果时为 null */
  value: string | null;
  /** 公式原文（不带「=」）；不是公式为 null */
  formula: string | null;
}

export interface XlsxMerge {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface XlsxSheet {
  name: string;
  /** 行号 → 列号 → 单元格（只含有值或有公式的单元格） */
  rows: Map<number, Map<number, XlsxCell>>;
  /** 工作表里写出来的行数（含没有值的空行，WPS 常带很多格式行） */
  rowElements: number;
  merges: XlsxMerge[];
  /** 单元格引用（如「J3」）→ 超链接网址 */
  hyperlinks: Map<string, string>;
  /** 浮在格子上面的图片（没有嵌进单元格）左上角在第几行（从 1 起）；只在 limits.floatingImages 时读 */
  floatingImageRows?: number[];
}

export interface XlsxWorkbook {
  sheets: XlsxSheet[];
  /** WPS 单元格图：图片编号（ID_…）→ 图片 */
  cellImages: Map<string, { data: Buffer; ext: string }>;
  /**
   * WPS 单元格图：图片编号 → 图片在文件里的路径（xl/media/image13.jpeg）。图片本体不在文件里也有：
   * 很大的表格（几百 MB 的菜单图）先在浏览器里去掉图片本体再上传、图片另外逐张压缩上传，按路径对回每一格（价目表零点菜品，docs/PRICE_CATALOG.md 第 11 节）
   */
  cellImageTargets: Map<string, string>;
}

export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** 行号要在 1–1048576 之间（超长、非数字的拒绝，免得算出 Infinity / NaN 再拿去铺数组、拼列名，Codex 安全审查 ba6fbf3） */
function checkRow(row: number, text: string): number {
  if (!Number.isSafeInteger(row) || row < 1 || row > EXCEL_MAX_ROW) throw new XlsxReadError(`单元格引用不对：${text.slice(0, 20)}`);
  return row;
}

export function parseRef(ref: string): { row: number; col: number } {
  // 列最多 3 个字母、行最多 7 位数字（Excel 本身的上限），超了直接拒绝
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(ref.toUpperCase());
  if (!m) throw new XlsxReadError(`单元格引用不对：${ref.slice(0, 20)}`);
  const col = colIndex(m[1]!);
  if (col > EXCEL_MAX_COL) throw new XlsxReadError(`单元格引用不对：${ref.slice(0, 20)}`);
  return { row: checkRow(Number(m[2]), ref), col };
}

function resolve(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

function rels(files: Map<string, Buffer>, partPath: string, xml: (raw: Buffer) => XmlNode): Map<string, { target: string; external: boolean }> {
  const dir = partPath.split('/').slice(0, -1).join('/');
  const relsPath = `${dir ? `${dir}/` : ''}_rels/${partPath.split('/').pop()}.rels`;
  const out = new Map<string, { target: string; external: boolean }>();
  const raw = files.get(relsPath);
  if (!raw) return out;
  for (const r of descendants(xml(raw), 'Relationship')) {
    const id = attr(r, 'Id');
    const target = attr(r, 'Target');
    if (!id || target === undefined) continue;
    const external = attr(r, 'TargetMode') === 'External';
    out.set(id, { target: external ? target : resolve(partPath, target), external });
  }
  return out;
}

export function readXlsx(buf: Buffer, limits: XlsxLimits = {}): XlsxWorkbook {
  const files = unzip(buf, limits.maxTotal);
  const budget = new ReadBudget(limits);
  // 每个部件真正交给 parseXml 以前先量、累计（不看文件名：工作表的路径由关系文件指定，可以叫任何名字，Codex 审查 ba6fbf3）
  let bytes = 0;
  const xml = (raw: Buffer): XmlNode => {
    bytes += raw.length;
    if (bytes > MAX_XML) throw new XlsxReadError('Excel 文件解压后太大');
    budget.nodes(countNodes(raw));
    return parseXml(raw.toString('utf8'));
  };
  const wbPath = 'xl/workbook.xml';
  const wbRaw = files.get(wbPath);
  if (!wbRaw) throw new XlsxReadError('不是 Excel 工作簿（缺 xl/workbook.xml）');
  const wbRels = rels(files, wbPath, xml);

  const shared: string[] = [];
  const ssRaw = files.get('xl/sharedStrings.xml');
  if (ssRaw) for (const si of descendants(xml(ssRaw), 'si')) shared.push(textOf(si));

  const sheets: XlsxSheet[] = [];
  for (const s of descendants(xml(wbRaw), 'sheet')) {
    const name = attr(s, 'name') ?? '';
    const rid = attr(s, 'id');
    const rel = rid ? wbRels.get(rid) : undefined;
    if (!rel || rel.external) continue;
    const raw = files.get(rel.target);
    if (!raw) throw new XlsxReadError(`工作表「${name}」缺内容`);
    const root = xml(raw);
    const sheet: XlsxSheet = { name, rows: new Map(), rowElements: 0, merges: [], hyperlinks: new Map() };
    let nextRow = 1;
    for (const row of descendants(root, 'row')) {
      sheet.rowElements += 1;
      const rAttr = attr(row, 'r');
      const r = rAttr === undefined ? checkRow(nextRow, String(nextRow)) : checkRow(Number(rAttr), rAttr);
      nextRow = r + 1;
      let nextCol = 0;
      for (const c of row.children) {
        if (c.name !== 'c') continue;
        const ref = attr(c, 'r');
        const pos = ref ? parseRef(ref) : { row: r, col: nextCol };
        nextCol = pos.col + 1;
        const t = attr(c, 't') ?? 'n';
        const f = child(c, 'f');
        const v = child(c, 'v');
        let value: string | null = null;
        let type: XlsxCell['type'] = 'number';
        if (t === 's') {
          type = 'string';
          value = v ? (shared[Number(v.text)] ?? '') : null;
        } else if (t === 'inlineStr') {
          type = 'string';
          const is = child(c, 'is');
          value = is ? textOf(is) : '';
        } else if (t === 'str') {
          type = 'string';
          value = v ? v.text : null;
        } else if (t === 'b') {
          type = 'boolean';
          value = v ? v.text : null;
        } else if (t === 'e') {
          type = 'error';
          value = v ? v.text : null;
        } else {
          value = v && v.text.trim() !== '' ? v.text.trim() : null;
        }
        const formula = f && f.text.trim() !== '' ? f.text.trim() : null;
        if (value === null && formula === null) continue;
        if (value !== null && type === 'string' && value === '' && formula === null) continue;
        budget.cell(pos.row, pos.col);
        let line = sheet.rows.get(pos.row);
        if (!line) sheet.rows.set(pos.row, (line = new Map()));
        line.set(pos.col, { row: pos.row, col: pos.col, type, value, formula });
      }
    }
    for (const m of descendants(root, 'mergeCell')) {
      const ref = attr(m, 'ref');
      if (!ref) continue;
      const [a, b] = ref.split(':');
      const p1 = parseRef(a!);
      const p2 = parseRef(b ?? a!);
      sheet.merges.push({ r1: p1.row, c1: p1.col, r2: p2.row, c2: p2.col });
    }
    const sheetRels = rels(files, rel.target, xml);
    for (const h of descendants(root, 'hyperlink')) {
      const ref = attr(h, 'ref');
      const id = attr(h, 'id');
      const target = id ? sheetRels.get(id) : undefined;
      if (ref && target?.external) sheet.hyperlinks.set(ref.split(':')[0]!.toUpperCase(), target.target);
    }
    if (limits.floatingImages) {
      sheet.floatingImageRows = [];
      for (const d of descendants(root, 'drawing')) {
        const id = attr(d, 'id');
        const part = id ? sheetRels.get(id) : undefined;
        const drawing = part && !part.external ? files.get(part.target) : undefined;
        if (!drawing) continue;
        // 锚点（oneCellAnchor / twoCellAnchor）的 from 是图片左上角，行号从 0 起；文本框、图表不是图片，不算
        for (const anchor of xml(drawing).children.flatMap((c) => c.children)) {
          const from = child(anchor, 'from');
          const row = from && child(from, 'row');
          if (row && !descendants(anchor, 'pic').next().done) sheet.floatingImageRows.push(checkRow(Number(row.text) + 1, row.text));
        }
      }
    }
    budget.sheet(sheet);
    sheets.push(sheet);
    if (limits.maxSheets !== undefined && sheets.length >= limits.maxSheets) break;
  }

  const cellImages = new Map<string, { data: Buffer; ext: string }>();
  const cellImageTargets = new Map<string, string>();
  const ciPath = 'xl/cellimages.xml';
  const ciRaw = files.get(ciPath);
  if (ciRaw) {
    const ciRels = rels(files, ciPath, xml);
    for (const pic of descendants(xml(ciRaw), 'pic')) {
      const nv = [...descendants(pic, 'cNvPr')][0];
      const blip = [...descendants(pic, 'blip')][0];
      const name = nv ? attr(nv, 'name') : undefined;
      const embed = blip ? attr(blip, 'embed') : undefined;
      const target = embed ? ciRels.get(embed) : undefined;
      if (name && target && !target.external) cellImageTargets.set(name, target.target);
      const data = target && !target.external ? files.get(target.target) : undefined;
      if (name && data) cellImages.set(name, { data, ext: (target!.target.split('.').pop() ?? '').toLowerCase() });
    }
  }
  return { sheets, cellImages, cellImageTargets };
}

/** WPS 单元格图的公式：`_xlfn.DISPIMG("ID_…",1)` → 图片编号 */
export function dispImgId(formula: string | null): string | null {
  if (!formula) return null;
  const m = /DISPIMG\(\s*"([^"]+)"/i.exec(formula);
  return m ? m[1]! : null;
}

/** Excel 日期序号（1900 日期系统）→ YYYY-MM-DD */
export function serialToDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return null;
  const ms = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

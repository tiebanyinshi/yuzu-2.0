// 很大的 Excel（品牌部的《厨房零点总表》带 61 张原图，三百多 MB）在浏览器里拆开（docs/PRICE_CATALOG.md 第 11 节）：
//   · slimXlsx：去掉 xl/media/ 下的图片本体，其余部件（工作表、共享字符串、单元格图的编号与路径）原样拷进一份新的 .xlsx，
//     几百 KB，走原来的导入接口；
//   · readZipEntry：按路径取出其中一张图（一张一张取，不把整份文件读进内存），再压缩上传。
// 只读 ZIP 的中央目录，按偏移用 Blob.slice 取需要的那几段；压缩数据原样拷贝（不解压、不重算校验）。不支持 ZIP64（四 GB 以上的文件）。

export interface ZipEntry {
  name: string;
  /** 0 不压缩，8 deflate */
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  modTime: number;
  modDate: number;
}

export class ZipReadError extends Error {}

const u16 = (v: DataView, at: number) => v.getUint16(at, true);
const u32 = (v: DataView, at: number) => v.getUint32(at, true);
const bytesOf = async (blob: Blob, start: number, end: number) => new Uint8Array(await blob.slice(start, end).arrayBuffer());

/** 读中央目录：文件尾部找「目录结束」记录，再按它给的偏移读整个目录 */
export async function zipEntries(file: Blob): Promise<ZipEntry[]> {
  const tailSize = Math.min(file.size, 22 + 0xffff);
  const tail = await bytesOf(file, file.size - tailSize, file.size);
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tv, i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ZipReadError('不是有效的 Excel 文件（.xlsx）');
  const count = u16(tv, end + 10);
  const cdSize = u32(tv, end + 12);
  const cdOffset = u32(tv, end + 16);
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipReadError('文件太大（ZIP64），请在 WPS 里压缩图片后另存再导入');
  if (cdOffset + cdSize > file.size) throw new ZipReadError('Excel 文件已损坏（目录不完整）');
  const cd = await bytesOf(file, cdOffset, cdOffset + cdSize);
  const v = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const out: ZipEntry[] = [];
  let p = 0;
  const utf8 = new TextDecoder('utf-8');
  const latin1 = new TextDecoder('latin1');
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || u32(v, p) !== 0x02014b50) throw new ZipReadError('Excel 文件已损坏（目录不完整）');
    const flags = u16(v, p + 8);
    const nameLen = u16(v, p + 28);
    const extraLen = u16(v, p + 30);
    const commentLen = u16(v, p + 32);
    const name = (flags & 0x800 ? utf8 : latin1).decode(cd.subarray(p + 46, p + 46 + nameLen));
    const e: ZipEntry = {
      name,
      method: u16(v, p + 10),
      flags,
      modTime: u16(v, p + 12),
      modDate: u16(v, p + 14),
      crc: u32(v, p + 16),
      compressedSize: u32(v, p + 20),
      size: u32(v, p + 24),
      localOffset: u32(v, p + 42),
    };
    if (e.compressedSize === 0xffffffff || e.size === 0xffffffff || e.localOffset === 0xffffffff) throw new ZipReadError('文件太大（ZIP64），请在 WPS 里压缩图片后另存再导入');
    if (flags & 1) throw new ZipReadError('Excel 文件加了密码，请去掉密码后再导入');
    p += 46 + nameLen + extraLen + commentLen;
    if (!name.endsWith('/')) out.push(e);
  }
  return out;
}

/** 这一项压缩数据在文件里的起止（本地文件头的名字、附加字段长度以本地头为准） */
async function dataRange(file: Blob, e: ZipEntry): Promise<[number, number]> {
  const head = await bytesOf(file, e.localOffset, e.localOffset + 30);
  const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.length < 30 || u32(hv, 0) !== 0x04034b50) throw new ZipReadError('Excel 文件已损坏（文件头不对）');
  const start = e.localOffset + 30 + u16(hv, 26) + u16(hv, 28);
  if (start + e.compressedSize > file.size) throw new ZipReadError('Excel 文件已损坏（内容不完整）');
  return [start, start + e.compressedSize];
}

/** 取出一项（解压）：图片一张一张取 */
export async function readZipEntry(file: Blob, e: ZipEntry): Promise<Blob> {
  const [start, end] = await dataRange(file, e);
  const raw = file.slice(start, end);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new ZipReadError(`不支持的压缩方式（${e.method}）`);
  if (typeof DecompressionStream === 'undefined') throw new ZipReadError('这个浏览器解不开 Excel 里的图片，请用新版 Chrome 或 Edge');
  return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
}

/** 图片本体都在 xl/media/ 下（单元格图、浮动图都是）；去掉它们，表格照样读得出每一格的图片编号与路径 */
export const isMediaPart = (name: string) => /^xl\/media\//i.test(name);

/**
 * 去掉图片本体的一份 .xlsx：其余每一项的压缩数据原样拷过来，重写本地文件头与中央目录（偏移变了）。
 * 返回新文件的字节与去掉了几项、几字节
 */
export async function slimXlsx(file: Blob, drop: (name: string) => boolean = isMediaPart): Promise<{ bytes: Uint8Array; dropped: number; droppedBytes: number; entries: ZipEntry[] }> {
  const entries = await zipEntries(file);
  const keep = entries.filter((e) => !drop(e.name));
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of keep) {
    const [start, end] = await dataRange(file, e);
    const data = await bytesOf(file, start, end);
    const name = enc.encode(e.name);
    // 名字一律按 UTF-8 写（第 11 位）；数据描述符（第 3 位）去掉：大小与校验写在文件头里
    const flags = (e.flags & ~0x8) | 0x800;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, e.method, true);
    lv.setUint16(10, e.modTime, true);
    lv.setUint16(12, e.modDate, true);
    lv.setUint32(14, e.crc, true);
    lv.setUint32(18, e.compressedSize, true);
    lv.setUint32(22, e.size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, e.method, true);
    cv.setUint16(12, e.modTime, true);
    cv.setUint16(14, e.modDate, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, e.compressedSize, true);
    cv.setUint32(24, e.size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const tail = new Uint8Array(22);
  const ev = new DataView(tail.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, keep.length, true);
  ev.setUint16(10, keep.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const bytes = new Uint8Array(offset + cdSize + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, tail]) {
    bytes.set(part, at);
    at += part.length;
  }
  const dropped = entries.filter((e) => drop(e.name));
  return { bytes, dropped: dropped.length, droppedBytes: dropped.reduce((n, e) => n + e.compressedSize, 0), entries };
}

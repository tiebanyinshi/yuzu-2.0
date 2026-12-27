// 表格里嵌着图片的导入（SKU 物料信息导入，docs/ERP_V11.md 第 4.7 节）：
//   · 选文件时先把图片本体去掉（lib/xlsx-slim.ts），只把表格交给服务端核对；文件多大都行，图片不占表格的大小；
//   · 点写入时按预览说的那几张从原文件里取出来，压缩后一张张传上去，换回图片编号。传过的记着，再点一次只传没传上的。
// 传图只是把图放进图片库（同一张自动认出来），真正加到物料上的是后面那一次写入。

import { bytesToBase64, loadTableFile, type LoadedTable } from '../../lib/import-file';
import { api, errorMessage } from '../../lib/api';
import { isMediaPart, readZipEntry, slimXlsx, type ZipEntry } from '../../lib/xlsx-slim';
import { imagePayload } from '../../components/Images';

export interface SheetMedia {
  file: File;
  entries: Map<string, ZipEntry>;
  /** 图片的指纹：表格一样、图换过的不算同一个文件 */
  key: string;
  uploaded: Map<string, number>;
}
export type PictureTable = LoadedTable & { media?: SheetMedia };
export interface LostPicture {
  path: string;
  reason: string;
}

/** 按每张图的名字、校验码、大小算的指纹（两段 32 位拼起来）；门店内网不是 https，用不了浏览器自带的摘要 */
function mediaKey(entries: readonly ZipEntry[]): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (const e of [...entries].sort((x, y) => (x.name < y.name ? -1 : 1))) {
    for (const ch of `${e.name}|${e.crc}|${e.size};`) {
      const c = ch.codePointAt(0)!;
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return `${entries.length}-${hex(a ^ (a >>> 16))}${hex(b ^ (b >>> 13))}`;
}

/** 选好的文件：表里没有图片的和别的导入页一样原样交上去 */
export async function loadPictureTable(file: File): Promise<PictureTable> {
  if (!/\.xlsx$/i.test(file.name)) return loadTableFile(file);
  const slim = await slimXlsx(file).catch(() => null);
  // 拆不开的照原样交上去，由服务端说哪里不对
  if (!slim || slim.dropped === 0) return loadTableFile(file);
  const media = slim.entries.filter((e) => isMediaPart(e.name));
  return {
    fileName: file.name,
    xlsxBase64: bytesToBase64(slim.bytes.buffer as ArrayBuffer),
    encoding: 'Excel',
    media: { file, entries: new Map(media.map((e) => [e.name, e])), key: mediaKey(media), uploaded: new Map() },
  };
}

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' };
/** 同时传几张：再多门店的上行会堵，别的页面跟着慢 */
const AT_ONCE = 4;

async function uploadOne(media: SheetMedia, path: string): Promise<number> {
  const entry = media.entries.get(path);
  if (!entry) throw new Error('文件里找不到这张图');
  const mime = MIME[path.split('.').at(-1)!.toLowerCase()];
  if (!mime) throw new Error('图片格式不支持，请换成 JPG 或 PNG');
  const blob = await readZipEntry(media.file, entry);
  const payload = await imagePayload(new File([blob], path.split('/').at(-1)!, { type: mime }));
  return (await api.post<{ id: number }>('/api/erp/images', payload, { timeoutMs: 60_000 })).id;
}

/** 把这几张传上去；传不上去的写明原因，不影响别的 */
export async function uploadPictures(
  media: SheetMedia,
  paths: readonly string[],
  onProgress: (done: number, total: number) => void,
): Promise<{ images: { path: string; imageId: number }[]; lost: LostPicture[] }> {
  const all = [...new Set(paths)];
  const todo = all.filter((p) => !media.uploaded.has(p));
  const lost: LostPicture[] = [];
  let done = all.length - todo.length;
  onProgress(done, all.length);
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const path = todo[next++]!;
      try {
        media.uploaded.set(path, await uploadOne(media, path));
      } catch (e) {
        lost.push({ path, reason: errorMessage(e) });
      }
      onProgress((done += 1), all.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, todo.length) }, worker));
  return { images: all.flatMap((path) => (media.uploaded.has(path) ? [{ path, imageId: media.uploaded.get(path)! }] : [])), lost };
}

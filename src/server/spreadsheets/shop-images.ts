import { createHash } from 'node:crypto';
import { MAX_IMAGE_BYTES } from '@shared/requests';
import { unprocessable } from '../lib/errors';
import { sniffImage } from '../lib/image-type';
import { dispImgId, readXlsx, XlsxReadError, type XlsxSheet } from '../lib/xlsx-read';

const CODE_HEADERS = ['物料编码', '编码', '物料编号', 'SKU编码'];
const NAME_HEADERS = ['物料名称', '名称', '品名', '物料', '商品名称'];
const isImageHeader = (h: string) => /图/.test(h) && !/图片说明|备注/.test(h);

export interface Parsed {
  row: number;
  code: string;
  name: string;
  images: { sha: string; mime: string; data: Buffer }[];
  issues: string[];
}

const HOW_TO_EMBED = '请用 WPS「插入 → 图片」里的「嵌入单元格」放进图片那几列';

function readRows(sheet: XlsxSheet, cellImages: Map<string, { data: Buffer; ext: string }>): { rows: Parsed[]; skipped: number } {
  const rowNos = [...sheet.rows.keys()].sort((a, b) => a - b);
  const text = (r: number, c: number) => (sheet.rows.get(r)?.get(c)?.value ?? '').trim();
  let headerRow = -1;
  let codeCol = -1;
  let nameCol = -1;
  let imageCols: number[] = [];
  for (const r of rowNos.slice(0, 10)) {
    const cells = [...(sheet.rows.get(r)?.keys() ?? [])].map((c) => ({ c, h: text(r, c) }));
    const code = cells.find((x) => CODE_HEADERS.includes(x.h));
    const name = cells.find((x) => NAME_HEADERS.includes(x.h));
    const imgs = cells.filter((x) => isImageHeader(x.h)).map((x) => x.c);
    if ((code || name) && imgs.length) {
      headerRow = r;
      codeCol = code?.c ?? -1;
      nameCol = name?.c ?? -1;
      imageCols = imgs.sort((a, b) => a - b);
      break;
    }
  }
  if (headerRow < 0) throw unprocessable('IMPORT_HEADER', '前 10 行里没找到表头：要有一列「物料编码」（或「物料名称」）和至少一列名字里带「图」的图片列');
  const out: Parsed[] = [];
  // 多格共用一张原图只验一次、跨进程只传一次，不为重复的图反复算摘要。
  const verified = new Map<Buffer, Parsed['images'][number]>();
  let skipped = 0;
  // 浮在格子上面的图读不进来：所在的行（哪怕那一行一个字也没写）都要点出来
  const floating = new Set((sheet.floatingImageRows ?? []).filter((n) => n > headerRow));
  for (const r of [...new Set([...rowNos.filter((n) => n > headerRow), ...floating])].sort((a, b) => a - b)) {
    const code = codeCol >= 0 ? text(r, codeCol) : '';
    const name = nameCol >= 0 ? text(r, nameCol) : '';
    const issues: string[] = [];
    const images: Parsed['images'] = [];
    let notImage = false;
    if (floating.has(r)) issues.push(`有图片浮在格子上面，没有嵌进单元格，${HOW_TO_EMBED}`);
    for (const c of imageCols) {
      const cell = sheet.rows.get(r)?.get(c);
      const key = dispImgId(cell?.formula ?? null);
      if (!key) {
        // Excel 的「放置在单元格中」存成一个出错的格子，图片读不出来
        if (cell?.type === 'error') issues.push(`「${text(headerRow, c)}」这一格读不出图片，${HOW_TO_EMBED}`);
        else if (text(r, c)) notImage = true;
        continue;
      }
      const img = cellImages.get(key);
      if (!img) {
        issues.push('有一格图片在文件里找不到（请用 WPS「嵌入单元格」插入图片后另存）');
        continue;
      }
      const known = verified.get(img.data);
      if (known) {
        images.push(known);
        continue;
      }
      const mime = sniffImage(img.data);
      if (!mime) issues.push('有一张图不是 JPEG、PNG 或 WebP');
      else if (img.data.length > MAX_IMAGE_BYTES) issues.push('有一张图超过 1 MB，请压缩后再放进表里');
      else {
        const image = { sha: createHash('sha256').update(img.data).digest('hex'), mime, data: img.data };
        verified.set(img.data, image);
        images.push(image);
      }
    }
    if (images.length === 0 && issues.length === 0) {
      if (!notImage) {
        if (code || name) skipped += 1;
        continue;
      }
      issues.push(`图片那几列里写的是字，不是图片，${HOW_TO_EMBED}`);
    }
    out.push({ row: r, code, name, images, issues });
  }
  if (out.length === 0) {
    if (skipped) throw unprocessable('IMPORT_NO_IMAGES', `表里 ${skipped} 行都还没放图片，${HOW_TO_EMBED}，保存后重新选文件`);
    throw unprocessable('IMPORT_EMPTY', '表头下面没有数据行');
  }
  return { rows: out, skipped };
}

export function readShopImages(xlsxBase64: string) {
  let book;
  try {
    book = readXlsx(Buffer.from(xlsxBase64, 'base64'), { floatingImages: true });
  } catch (error) {
    if (error instanceof XlsxReadError) throw unprocessable('IMPORT_FILE_INVALID', error.message);
    throw error;
  }
  const sheet = book.sheets[0];
  if (!sheet) throw unprocessable('IMPORT_EMPTY', 'Excel 文件里没有工作表');
  return readRows(sheet, book.cellImages);
}

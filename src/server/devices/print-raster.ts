import { EscPos } from './escpos';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PRINT_PAYLOAD_MAX_BYTES } from '@shared/devices';
import type { PrintLayout, PaperData } from '@shared/print-design';
import { rectangles, paint } from '@shared/print-painter';

// 只有启用定制版式时才加载绘图引擎，短缺字体或过长单据继续使用原生指令。
const load = createRequire(import.meta.url);
// 朱雀网页字体每 256 个码位一个文件。同名字体在 Canvas 中不会按 unicode-range
// 自动拼成一套，量得出字宽也可能画不出字。每片用独立别名，按行选取并复用。
type CanvasModule = typeof import('@napi-rs/canvas');
type FontRegistry = CanvasModule['GlobalFonts'];
export type FontResolver = ((text: string) => string) | null;

function fontResolver(fonts: FontRegistry): FontResolver {
  if (fonts.has('Heiti TC') || fonts.has('Noto Sans CJK SC')) return null;
  const dir = join(dirname(load.resolve('@free-fonts/zhuque-fangsong/package.json')), 'fonts');
  const aliases = new Map<number, string>();
  return (text: string) => {
    const names = new Set<string>();
    for (const char of text) {
      const page = char.codePointAt(0)! & ~255;
      let alias = aliases.get(page);
      if (!alias) {
        const suffix = page.toString(16).padStart(6, '0');
        alias = 'Zhuque' + suffix;
        // 缺片时让光栅引擎回到原生指令，避免把缺字位图当成成功。
        if (!fonts.registerFromPath(join(dir, 'ZhuqueFangsong-400-' + suffix + '.woff2'), alias)) throw new Error('缺少打印字体分片 ' + suffix);
        aliases.set(page, alias);
      }
      names.add(alias);
    }
    return [...names].join(', ');
  };
}
let resolveFont: FontResolver | undefined;

export function loadCanvasEngine(): { canvas: CanvasModule; resolveFont: FontResolver } {
  const canvas = load('@napi-rs/canvas') as CanvasModule;
  if (resolveFont === undefined) resolveFont = fontResolver(canvas.GlobalFonts);
  return { canvas, resolveFont };
}

export function rgbaToMono(rgba: Uint8ClampedArray, width: number, height: number, threshold = 150): { width: number; height: number; bytes: Uint8Array } {
  const bytes = new Uint8Array((width * height) / 8);
  for (let j = 0; j < bytes.length; j++) {
    let val = 0;
    for (let k = 0; k < 8; k++) if (rgba[j * 32 + k * 4]! < threshold) val |= 128 >> k;
    bytes[j] = val;
  }
  return { width, height, bytes };
}

/** 在单色位图左侧补白字节列（1 字节 = 8 点 = 1 毫米，兼容不认 GS L 的光栅固件） */
export function padRasterLeft(img: { width: number; height: number; bytes: Uint8Array }, leftBytes: number) {
  const pad = Math.max(0, Math.round(leftBytes));
  if (pad === 0) return img;
  const stride = img.width / 8;
  const nextStride = stride + pad;
  const bytes = new Uint8Array(nextStride * img.height);
  for (let row = 0; row < img.height; row++) {
    bytes.set(img.bytes.subarray(row * stride, (row + 1) * stride), row * nextStride + pad);
  }
  return { width: nextStride * 8, height: img.height, bytes };
}

// 空白行转走纸，带内容的行按条带送出，不截断超过任务上限的票据。
export function encodeRasterEscPos(
  img: { width: number; height: number; bytes: Uint8Array },
  opts: { topFeedDots?: number; leftMarginBytes?: number; trimRight?: boolean; maxBytes?: number } = {},
): EscPos | null {
  const target = opts.leftMarginBytes ? padRasterLeft(img, opts.leftMarginBytes) : img;
  const { bytes, width, height } = target;
  const p = new EscPos().init();
  if (opts.topFeedDots && opts.topFeedDots > 0) p.feedDots(opts.topFeedDots);
  const stride = width / 8;
  const blank = (row: number) => !bytes.subarray(row * stride, (row + 1) * stride).some(Boolean);
  for (let start = 0; start < height; ) {
    const skip = blank(start);
    let end = start + 1;
    while (end < height && end - start < 255 && blank(end) === skip) end++;
    if (skip) p.feedDots(end - start);
    else if (opts.trimRight) {
      let usedStride = 1;
      for (let row = start; row < end; row++) {
        const base = row * stride;
        for (let col = stride - 1; col >= usedStride; col--) {
          if (bytes[base + col]) {
            usedStride = col + 1;
            break;
          }
        }
      }
      if (usedStride === stride) p.bitmap({ width, height: end - start, bytes: bytes.subarray(start * stride, end * stride) });
      else {
        const rows = end - start;
        const trimmed = new Uint8Array(usedStride * rows);
        for (let r = 0; r < rows; r++) trimmed.set(bytes.subarray((start + r) * stride, (start + r) * stride + usedStride), r * usedStride);
        p.bitmap({ width: usedStride * 8, height: rows, bytes: trimmed });
      }
    } else p.bitmap({ width, height: end - start, bytes: bytes.subarray(start * stride, end * stride) });
    start = end;
  }
  const limit = opts.maxBytes ?? PRINT_PAYLOAD_MAX_BYTES - 2048;
  return p.bytes().length <= limit ? p : null;
}

export function printRaster(layout: PrintLayout, values: PaperData) {
  const { width, height } = rectangles(layout, values);
  const trim = layout.type === 'portrait' ? 8 : 0;
  const printable = width - 2 * trim;
  if (height > 4096) return null;
  try {
    const {
      canvas: { createCanvas, Path2D },
      resolveFont: fontFn,
    } = loadCanvasEngine();
    const ctx = createCanvas(width, height).getContext('2d');
    const issue = paint(ctx as unknown as CanvasRenderingContext2D, layout, values, Path2D as unknown as typeof globalThis.Path2D, fontFn);
    if (issue) return null;
    const rgba = ctx.getImageData(trim, 0, printable, height).data;
    return rgbaToMono(rgba, printable, height);
  } catch {
    return null;
  }
}

export function renderReceipt(layout: PrintLayout, values: PaperData) {
  const img = printRaster(layout, values);
  return img ? encodeRasterEscPos(img) : null;
}

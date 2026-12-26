// 电子菜单与菜品图片上传准备（店主 2026-12-24 拍板方案 A，迁移 1092）：
//   · JPG / PNG / WebP 且大小不超过 10 MB（EMENU_MAX_IMAGE_BYTES）时直接读取原图字节上传，不经 canvas 缩放或二次有损编码，
//     完整还原品牌部原图清晰度；
//   · 仅当文件超过 10 MB 或为浏览器可解码的其他图片格式（如 BMP / GIF）时，才按高质量兜底转码并在必要时温和缩小到 10 MB 以内。

import { EMENU_IMAGE_MAX_PIXELS, EMENU_IMAGE_MAX_SIDE, EMENU_MAX_IMAGE_BYTES, type EmenuImageMime } from '@shared/emenu';

/** 按文件头魔数识别 JPG / PNG / WebP（与服务端 sniffImage 完全一致） */
export function sniffImageBytes(head: Uint8Array): EmenuImageMime | null {
  if (head.length > 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) {
    return 'image/png';
  }
  if (head.length >= 12 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) {
    return 'image/webp';
  }
  return null;
}

/** 是否满足原图直传条件：格式为 JPG / PNG / WebP 且未超过 10 MB */
export function shouldPassThroughDishImage(mime: EmenuImageMime | null, sizeBytes: number): mime is EmenuImageMime {
  return mime !== null && sizeBytes > 0 && sizeBytes <= EMENU_MAX_IMAGE_BYTES;
}

/** 超过像素上限时算出等比收敛后的目标尺寸；未超限时保持原图分辨率 */
export function fitDishImageDims(w: number, h: number): { w: number; h: number } {
  if (w <= 0 || h <= 0) return { w: 1, h: 1 };
  const sideScale = Math.min(1, EMENU_IMAGE_MAX_SIDE / Math.max(w, h));
  const pixelScale = Math.min(1, Math.sqrt(EMENU_IMAGE_MAX_PIXELS / (w * h)));
  const k = Math.min(sideScale, pixelScale);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => {
        const res = String(r.result ?? '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      r.onerror = () => reject(new Error('读取图片失败'));
      r.readAsDataURL(blob);
    });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

const canvasToBlob = (canvas: HTMLCanvasElement, mime: string, quality?: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));

async function sniffBlob(blob: Blob): Promise<EmenuImageMime | null> {
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  return sniffImageBytes(head);
}

interface Decoded {
  src: CanvasImageSource;
  w: number;
  h: number;
  close: () => void;
}

async function decodeImage(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file);
      return { src: bmp, w: bmp.width, h: bmp.height, close: () => bmp.close() };
    } catch {
      // 退回 <img> 解码
    }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('图片无法打开，请导出为 JPG、PNG 或 WebP 后重试');
  }
  return { src: img, w: img.naturalWidth, h: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
}

/** 仅当原图超过 10 MB、分辨率超限或为非 JPG/PNG/WebP 格式时做高保真转码/温和收敛 */
async function fallbackEncode(file: File, alpha: boolean): Promise<{ blob: Blob; mime: EmenuImageMime }> {
  const decoded = await decodeImage(file);
  try {
    let { w, h } = fitDishImageDims(decoded.w, decoded.h);
    for (let round = 0; round < 6; round++) {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext('2d');
      if (!g) throw new Error('浏览器画布不可用，无法处理该图片');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      if (!alpha) {
        g.fillStyle = 'white';
        g.fillRect(0, 0, w, h);
      }
      g.drawImage(decoded.src, 0, 0, w, h);
      const tries: readonly [EmenuImageMime, number | undefined][] = alpha
        ? [
            ['image/png', undefined],
            ['image/webp', 0.96],
            ['image/webp', 0.92],
            ['image/webp', 0.86],
          ]
        : [
            ['image/jpeg', 0.95],
            ['image/jpeg', 0.9],
            ['image/jpeg', 0.84],
          ];
      for (const [mime, q] of tries) {
        const blob = await canvasToBlob(canvas, mime, q);
        if (!blob || blob.size === 0 || blob.size > EMENU_MAX_IMAGE_BYTES) continue;
        const actual = await sniffBlob(blob);
        if (actual) return { blob, mime: actual };
      }
      w = Math.max(1, Math.round(w * 0.85));
      h = Math.max(1, Math.round(h * 0.85));
    }
    throw new Error('图片超过 10 MB，请适当压缩后再上传');
  } finally {
    decoded.close();
  }
}

/** 生成上传给电子菜单 / 菜品图片接口的 { mime, data }：10 MB 以内原图直传，不降分辨率、不二次压缩 */
export async function dishImagePayload(file: File): Promise<{ mime: EmenuImageMime; data: string }> {
  if (file.size === 0) throw new Error('图片内容为空');
  const sniffed = await sniffBlob(file);
  if (shouldPassThroughDishImage(sniffed, file.size)) {
    // 只有分辨率超过服务端保护上限时才收敛；正常高清原图直接原样传字节
    let oversizedDims = false;
    try {
      const decoded = await decodeImage(file);
      oversizedDims = decoded.w > EMENU_IMAGE_MAX_SIDE || decoded.h > EMENU_IMAGE_MAX_SIDE || decoded.w * decoded.h > EMENU_IMAGE_MAX_PIXELS;
      decoded.close();
    } catch {
      oversizedDims = false;
    }
    if (!oversizedDims) {
      return { mime: sniffed, data: await blobToBase64(file) };
    }
  }
  if (!sniffed && file.type && !file.type.startsWith('image/')) {
    throw new Error('只能上传 JPEG、PNG 或 WebP 图片');
  }
  const alpha = sniffed ? sniffed !== 'image/jpeg' : file.type !== 'image/jpeg';
  const out = await fallbackEncode(file, alpha);
  return { mime: out.mime, data: await blobToBase64(out.blob) };
}

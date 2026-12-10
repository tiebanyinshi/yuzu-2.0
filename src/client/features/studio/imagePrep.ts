/**
 * 导入图片之前在浏览器里把图准备好（8.4.x，品牌部「电子菜单工作台」第 1 条，docs/STUDIO_IMAGES.md）：
 * 素材库只收 PNG、JPG、WebP、SVG，单张最大 5 MB（服务端 `STUDIO_ASSET_MAX`）。别的格式（GIF、BMP、AVIF……）、
 * 超过 5 MB 或长边超过 MAX_SIDE 的大图在这里转好、缩小再传，设计师不用先开别的软件压图。
 * 平板是 1024×768 的设计稿按 2 倍左右的像素显示，长边 2560 已经够整页铺满。
 */

/** 与服务端 `STUDIO_ASSET_MAX`（src/server/modules/studio/assets.ts）一致 */
export const ASSET_MAX_BYTES = 5 * 1024 * 1024;
/** 长边超过这个就缩小（整页 1024 宽的 2.5 倍） */
export const MAX_SIDE = 2560;
/** 素材库原样收的格式 */
export const DIRECT_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

export interface PreparedImage {
  blob: Blob;
  /** 传给素材库的名字（≤80 字；转了格式的换成对应的扩展名） */
  name: string;
  width: number | null;
  height: number | null;
  /** 原文件的大小（字节） */
  origBytes: number;
  /** 转过、缩过时给设计师看的一句话；原样的为空 */
  note: string | null;
}

/** 要不要重新编码、缩到多大（纯函数，单元测试用） */
export function shrinkPlan(w: number, h: number, bytes: number, type: string): { redo: boolean; w: number; h: number } {
  const long = Math.max(w, h);
  const k = long > MAX_SIDE ? MAX_SIDE / long : 1;
  const redo = !DIRECT_TYPES.includes(type) || bytes > ASSET_MAX_BYTES || k < 1;
  return { redo, w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** 文件名：去掉路径与扩展名里的怪字符，换扩展名，≤80 字 */
export function assetName(name: string, ext?: string): string {
  const raw = name.trim() || '粘贴的图片';
  const base = ext ? raw.replace(/\.[A-Za-z0-9]{1,5}$/, '') : raw;
  const full = ext ? `${base}.${ext}` : base;
  return full.length <= 80 ? full : ext ? `${base.slice(0, 79 - ext.length)}.${ext}` : full.slice(0, 80);
}

export const formatBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export const blobToBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error ?? new Error('读不了这个文件'));
    r.readAsDataURL(blob);
  });

const isHeic = (f: File) => /heic|heif/i.test(f.type) || /\.(heic|heif)$/i.test(f.name);

interface Decoded {
  src: CanvasImageSource;
  w: number;
  h: number;
  close: () => void;
}

async function decode(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const b = await createImageBitmap(file);
      return { src: b, w: b.width, h: b.height, close: () => b.close() };
    } catch {
      // 退回到 <img>（Safari 的 SVG 等）
    }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('DECODE');
  }
  return { src: img, w: img.naturalWidth, h: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
}

/**
 * 本机选的图画到窗口里的小画布上看（预览长边最多 1200）：不把本机文件的地址放进 <img src>
 * （粘贴、拖进来的图 CodeQL 当成页面上的不可信内容，`js/xss-through-dom`）。画不出来的留空白，不报错。
 */
export async function drawPreview(canvas: HTMLCanvasElement, blob: Blob, isLive: () => boolean = () => true): Promise<void> {
  let d: Decoded;
  try {
    d = await decode(blob);
  } catch {
    return;
  }
  try {
    if (!isLive() || d.w <= 0 || d.h <= 0) return;
    const k = Math.min(1, 1200 / Math.max(d.w, d.h));
    canvas.width = Math.max(1, Math.round(d.w * k));
    canvas.height = Math.max(1, Math.round(d.h * k));
    const g = canvas.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.drawImage(d.src, 0, 0, canvas.width, canvas.height);
  } finally {
    d.close();
  }
}

const toBlob = (c: HTMLCanvasElement, type: string, q?: number) => new Promise<Blob | null>((r) => c.toBlob(r, type, q));

/** 画到画布上重新编码：可能有透明的用 WebP（浏览器不会编 WebP 时用 PNG），照片用 JPG；还是大于 5 MB 就再缩 */
async function encode(d: Decoded, w0: number, h0: number, alpha: boolean): Promise<{ blob: Blob; w: number; h: number }> {
  let w = w0;
  let h = h0;
  for (let round = 0; round < 6; round++) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    if (!g) throw new Error('这台电脑的浏览器画不了图，换 Chrome 再试');
    g.imageSmoothingQuality = 'high';
    if (!alpha) {
      // JPG 没有透明：透明的地方垫白（不然是黑的）
      g.fillStyle = 'white';
      g.fillRect(0, 0, w, h);
    }
    g.drawImage(d.src, 0, 0, w, h);
    const tries: [string, number | undefined][] = alpha
      ? [
          ['image/webp', 0.9],
          ['image/webp', 0.8],
          ['image/png', undefined],
        ]
      : [
          ['image/jpeg', 0.88],
          ['image/jpeg', 0.78],
        ];
    for (const [type, q] of tries) {
      const blob = await toBlob(c, type, q);
      // 不会编这种格式的浏览器（比如 Safari 编 WebP）给的是 PNG：照样看大小
      if (blob && DIRECT_TYPES.includes(blob.type) && blob.size <= ASSET_MAX_BYTES) return { blob, w, h };
    }
    w = Math.max(1, Math.round(w * 0.8));
    h = Math.max(1, Math.round(h * 0.8));
  }
  throw new Error('这张图压不到 5 MB 以下：先在别的软件里缩小再传');
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** 看一下这张图、需要时转好缩小；打不开的给一句设计师看得懂的话（Error.message） */
export async function prepareImage(file: File): Promise<PreparedImage> {
  if (file.type && !file.type.startsWith('image/') && !isHeic(file)) throw new Error(`「${file.name}」不是图片`);
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
    if (file.size > ASSET_MAX_BYTES) throw new Error('这张 SVG 大于 5 MB：导出时去掉内嵌的大图，或者导出成 PNG');
    // SVG 原样传（服务端会查脚本与外链）；量不到宽高的放进版面时按 300×200
    let size: { w: number; h: number } | null = null;
    try {
      const d = await decode(file);
      size = d.w > 0 && d.h > 0 ? { w: d.w, h: d.h } : null;
      d.close();
    } catch {
      size = null;
    }
    return { blob: file, name: assetName(file.name), width: size?.w ?? null, height: size?.h ?? null, origBytes: file.size, note: null };
  }
  let d: Decoded;
  try {
    d = await decode(file);
  } catch {
    throw new Error(
      isHeic(file)
        ? '这台电脑的浏览器打不开 HEIC（iPhone 照片）：在相册里「导出」成 JPG，或者手机设置成「兼容性最佳」再传'
        : `「${file.name || '这张图'}」打不开：图坏了，或者是浏览器不认的格式。导出成 PNG 或 JPG 再传`,
    );
  }
  try {
    const type = file.type || 'application/octet-stream';
    const plan = shrinkPlan(d.w, d.h, file.size, type);
    if (!plan.redo) return { blob: file, name: assetName(file.name), width: d.w, height: d.h, origBytes: file.size, note: null };
    const alpha = type !== 'image/jpeg' && !isHeic(file);
    const out = await encode(d, plan.w, plan.h, alpha);
    const ext = EXT[out.blob.type] ?? 'png';
    const what = [
      !DIRECT_TYPES.includes(type) ? `转成了 ${ext.toUpperCase()}${type === 'image/gif' ? '（动图只留第一帧）' : ''}` : null,
      out.w !== d.w ? `从 ${d.w}×${d.h} 缩到 ${out.w}×${out.h}` : null,
      `${formatBytes(file.size)} → ${formatBytes(out.blob.size)}`,
    ].filter(Boolean);
    return { blob: out.blob, name: assetName(file.name, ext), width: out.w, height: out.h, origBytes: file.size, note: `已自动${what.join('，')}` };
  } finally {
    d.close();
  }
}

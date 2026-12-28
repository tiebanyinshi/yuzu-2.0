// Mac 端 USB 直连小票打印（TM-T83III PyUSB 自适应切纸，docs/HARDWARE.md 第 11.5 节）共用常量与纯函数。
// 80mm 热敏纸 / 203dpi 有效打印宽度为 72mm = 576 点（72 字节/行），不设固定纸张高度。

export const MAC_USB_PRINT_DEFAULT_PORT = 17891;
export const MAC_USB_PRINT_DEFAULT_URL = `http://127.0.0.1:${MAC_USB_PRINT_DEFAULT_PORT}`;
export const MAC_USB_RECEIPT_WIDTH_DOTS = 576;
export const MAC_USB_PRINT_MAX_HEIGHT_DOTS = 16_384;

export interface MacUsbRasterSlip {
  width: number;
  height: number;
  bitmapBase64: string;
}

export interface MacUsbPrinterDetails {
  vid: string;
  pid: string;
  manufacturer: string;
  product: string;
  serial: string;
  endpointOut: string;
}

export interface MacUsbHealthResponse {
  ok: boolean;
  service?: string;
  version?: string;
  connected: boolean;
  dryRun?: boolean;
  error?: string;
  printer?: MacUsbPrinterDetails;
}

/** 仅允许本机回环 HTTP 地址（127.0.0.1 / localhost），防止把单据内容发往外部主机 */
export function normalizeMacUsbUrl(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (!s.includes('://')) s = `http://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') return null;
    const port = u.port ? Number(u.port) : MAC_USB_PRINT_DEFAULT_PORT;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return `http://${host}:${port}`;
  } catch {
    return null;
  }
}

/**
 * 将 RGBA 像素数组转为 1-bit MSB 优先黑白位图（1=黑点，0=白底），与 ESC/POS GS v 0 逐位对齐。
 * 透明像素按白底混合后再做灰度阈值判定。
 */
export function rgbaToMonoBytes(rgba: Uint8ClampedArray, width: number, height: number, threshold = 165): Uint8Array {
  if (width <= 0 || width % 8 !== 0) throw new Error(`位图宽度须为 8 的整数倍：${width}`);
  if (height <= 0 || height > MAC_USB_PRINT_MAX_HEIGHT_DOTS) throw new Error(`位图高度超出范围：${height}`);
  if (rgba.length < width * height * 4) throw new Error('RGBA 像素长度不足');
  const stride = width / 8;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowPx = y * width * 4;
    const rowOut = y * stride;
    for (let bx = 0; bx < stride; bx++) {
      let byte = 0;
      const base = rowPx + bx * 32;
      for (let bit = 0; bit < 8; bit++) {
        const idx = base + bit * 4;
        const alpha = rgba[idx + 3]!;
        if (alpha === 0) continue;
        const lum = 0.299 * rgba[idx]! + 0.587 * rgba[idx + 1]! + 0.114 * rgba[idx + 2]!;
        const blended = alpha === 255 ? lum : 255 - ((255 - lum) * alpha) / 255;
        if (blended < threshold) byte |= 128 >> bit;
      }
      out[rowOut + bx] = byte;
    }
  }
  return out;
}

/** 分块转 Base64（避免大位图触发参数栈溢出，同时兼容浏览器与 Node） */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    let part = '';
    for (let j = 0; j < slice.length; j++) part += String.fromCharCode(slice[j]!);
    binary += part;
  }
  return btoa(binary);
}

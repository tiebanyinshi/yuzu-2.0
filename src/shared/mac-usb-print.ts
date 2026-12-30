// Mac 端 USB 直连小票打印（TM-T83III PyUSB 自适应切纸，docs/HARDWARE.md 第 11.5 节）共用常量与纯函数。
// 80mm 热敏纸 / 203dpi 有效打印宽度为 72mm = 576 点（72 字节/行），不设固定纸张高度。

export const MAC_USB_PRINT_DEFAULT_PORT = 17891;
export const MAC_USB_PRINT_DEFAULT_URL = `http://127.0.0.1:${MAC_USB_PRINT_DEFAULT_PORT}`;
export const MAC_USB_RECEIPT_WIDTH_DOTS = 576;
/** 576 点宽热敏位图左右各留 4 点（约 0.5mm）安全边距，防止右对齐金额/边框贴边被画布硬裁切 */
export const MAC_USB_HORIZONTAL_INSET_DOTS = 4;
export const MAC_USB_PRINT_MAX_HEIGHT_DOTS = 16_384;

/** Mac USB 直连打印模式：auto（默认，macOS 桌面端自动探测本机服务在线即直连）、on（始终直连）、off（关闭，走浏览器打印） */
export type MacUsbReceiptMode = 'auto' | 'on' | 'off';

export function parseMacUsbReceiptMode(raw: string | null): MacUsbReceiptMode {
  if (raw === '1' || raw === 'on') return 'on';
  if (raw === '0' || raw === 'off') return 'off';
  return 'auto';
}

/** 康美开房与排队自动出单模式：auto（默认，接了 Mac USB 小票机自动静默出单）、popup（弹窗打印，适合 Windows）、off（关闭自动出单） */
export type AutoPrintRoomMode = 'auto' | 'popup' | 'off';

export function parseAutoPrintRoomMode(raw: string | null): AutoPrintRoomMode {
  if (raw === 'popup') return 'popup';
  if (raw === 'off' || raw === '0') return 'off';
  return 'auto';
}

/** 是否为 macOS 桌面浏览器（排除 iPhone / iPad / iPadOS 伪装 Mac） */
export function isMacDesktopUserAgent(ua: string, maxTouchPoints = 0): boolean {
  if (!ua) return false;
  if (/iPhone|iPad|iPod/i.test(ua)) return false;
  if (maxTouchPoints > 1) return false;
  return /Macintosh|Mac OS X/i.test(ua);
}

/** 是否为 Safari / Safari 添加到程序坞（WebKit 会拦 https 访问本机 http://127.0.0.1） */
export function isSafariUserAgent(ua: string): boolean {
  if (!ua) return false;
  return /Safari\//i.test(ua) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|CriOS\/|FxiOS\/|Firefox\//i.test(ua);
}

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

export interface TextDrawPlacementInput {
  align: 'left' | 'center' | 'right';
  boxLeft: number;
  boxRight: number;
  measuredWidth: number;
  canvasWidth: number;
  insetX: number;
  rightOverhang?: number;
  leftOverhang?: number;
}

export interface TextDrawPlacement {
  align: 'left' | 'center' | 'right';
  x: number;
  maxWidth?: number;
}

/** 根据 CSS textAlign 与是否贴近右边缘确定 Canvas 绘制锚点方向（右对齐与靠右文本以右边界向左绘制，避免 Canvas 字体略宽时戳出右边界被截断） */
export function resolveTextDrawAlign(cssAlign: string, boxLeft: number, boxRight: number, canvasWidth: number, insetX: number): 'left' | 'center' | 'right' {
  const normalized = cssAlign.trim().toLowerCase();
  if (normalized === 'right' || normalized === 'end') return 'right';
  if (normalized === 'center') return 'center';
  const minX = Math.max(0, insetX);
  const maxX = Math.max(minX + 1, canvasWidth - insetX);
  const availW = maxX - minX;
  if (boxRight >= maxX - 8 && boxLeft >= minX + availW * 0.4) return 'right';
  return 'left';
}

/** 计算文字在 576 点宽画布上的安全绘制坐标与最大宽度，确保左右墨点永不越过安全内边距且右对齐金额不向左撞击品名 */
export function computeTextDrawPlacement(input: TextDrawPlacementInput): TextDrawPlacement {
  const minX = Math.max(0, input.insetX);
  const maxX = Math.max(minX + 1, input.canvasWidth - input.insetX);
  const availW = maxX - minX;
  const boxW = Math.max(1, input.boxRight - input.boxLeft);
  const measured = Math.max(0, input.measuredWidth);
  const rightPad = Math.max(0, input.rightOverhang ?? 0);
  const leftPad = Math.max(0, input.leftOverhang ?? 0);

  if (input.align === 'right') {
    const x = Math.max(minX + 1, Math.min(input.boxRight, maxX - rightPad));
    const roomLeft = Math.max(1, x - minX);
    if (measured > roomLeft) return { align: 'right', x, maxWidth: roomLeft };
    if (measured > boxW * 1.03) return { align: 'right', x, maxWidth: Math.min(roomLeft, Math.max(1, boxW * 1.02)) };
    return { align: 'right', x };
  }

  if (input.align === 'center') {
    if (measured >= availW) return { align: 'center', x: (minX + maxX) / 2, maxWidth: availW };
    const half = measured / 2;
    let x = (input.boxLeft + input.boxRight) / 2;
    if (x + half > maxX) x = maxX - half;
    if (x - half < minX) x = minX + half;
    return { align: 'center', x };
  }

  const x = Math.min(maxX - 1, Math.max(input.boxLeft, minX + leftPad));
  const roomRight = Math.max(1, maxX - x);
  if (measured > roomRight) return { align: 'left', x, maxWidth: roomRight };
  return { align: 'left', x };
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

// 将浏览器里已排版的 80mm 小票 DOM 原样光栅化为 576 点宽（203dpi）1-bit 黑白位图：
// · 完整保留汤崎极简高定排版（黑底反白胶囊、全宽黑顶横幅、45° 斜纹提醒带、虚线/双线分隔、表格、SVG 二维码、中文字体）；
// · 高度严格跟随单据实际内容，不设固定纸张高度、绝不分页截断；
// · 多联单（如多人跨房开房单带 print:break-after-page）按联拆分，每联独立自适应切纸。

import {
  bytesToBase64,
  computeTextDrawPlacement,
  MAC_USB_HORIZONTAL_INSET_DOTS,
  MAC_USB_PRINT_MAX_HEIGHT_DOTS,
  MAC_USB_RECEIPT_WIDTH_DOTS,
  resolveTextDrawAlign,
  rgbaToMonoBytes,
  type MacUsbRasterSlip,
} from '@shared/mac-usb-print';

const WHITE = 'rgb(255, 255, 255)';
const BLACK = 'rgb(0, 0, 0)';

interface ParsedColor {
  r: number;
  g: number;
  b: number;
  a: number;
  lum: number;
}

function parseCssColor(raw: string): ParsedColor | null {
  const m = raw.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  const a = m[4] !== undefined ? Number(m[4]) : 1;
  return { r, g, b, a, lum: 0.299 * r + 0.587 * g + 0.114 * b };
}

function isHiddenElement(el: Element, style: CSSStyleDeclaration): boolean {
  if (el instanceof HTMLElement && el.hidden) return true;
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return true;
  if (el.classList.contains('print:hidden')) return true;
  return false;
}

function drawRoundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  if (radius <= 0.5) {
    ctx.rect(x, y, w, h);
  } else {
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
  }
  ctx.closePath();
}

function drawDiagonalStripes(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number, scale: number) {
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, radius);
  ctx.clip();
  ctx.fillStyle = BLACK;
  const step = Math.max(4, 7 * scale);
  const stripeW = Math.max(2, 3.5 * scale);
  for (let start = -h - step; start < w + h + step; start += step) {
    ctx.beginPath();
    ctx.moveTo(x + start, y + h);
    ctx.lineTo(x + start + stripeW, y + h);
    ctx.lineTo(x + start + stripeW + h, y);
    ctx.lineTo(x + start + h, y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawBorderSide(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, width: number, borderStyle: string, color: ParsedColor | null) {
  if (width <= 0.05 || borderStyle === 'none' || borderStyle === 'hidden') return;
  if (!color || color.a < 0.15 || color.lum > 220) return;
  const w = Math.max(1, width);
  ctx.save();
  ctx.strokeStyle = BLACK;
  ctx.lineWidth = w;
  if (borderStyle === 'dashed') ctx.setLineDash([Math.max(4, w * 4), Math.max(3, w * 3)]);
  else if (borderStyle === 'dotted') ctx.setLineDash([Math.max(1.5, w * 1.5), Math.max(2, w * 2)]);
  if (borderStyle === 'double' && w >= 2) {
    const lineW = Math.max(1, w / 3);
    ctx.lineWidth = lineW;
    const horizontal = Math.abs(y1 - y2) < 0.1;
    const offset = w / 2 - lineW / 2;
    ctx.beginPath();
    if (horizontal) {
      ctx.moveTo(x1, y1 - offset);
      ctx.lineTo(x2, y2 - offset);
      ctx.moveTo(x1, y1 + offset);
      ctx.lineTo(x2, y2 + offset);
    } else {
      ctx.moveTo(x1 - offset, y1);
      ctx.lineTo(x2 - offset, y2);
      ctx.moveTo(x1 + offset, y1);
      ctx.lineTo(x2 + offset, y2);
    }
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawElementChrome(ctx: CanvasRenderingContext2D, rect: DOMRect, rootRect: DOMRect, scale: number, insetX: number, style: CSSStyleDeclaration) {
  const x = insetX + (rect.left - rootRect.left) * scale;
  const y = (rect.top - rootRect.top) * scale;
  const w = rect.width * scale;
  const h = rect.height * scale;
  if (w <= 0.2 || h <= 0.2) return;

  const radius = (parseFloat(style.borderTopLeftRadius) || 0) * scale;
  const bg = parseCssColor(style.backgroundColor);
  if (bg && bg.a > 0.2 && bg.lum < 190) {
    ctx.save();
    ctx.fillStyle = BLACK;
    drawRoundedRectPath(ctx, x, y, w, h, radius);
    ctx.fill();
    ctx.restore();
  }

  if (style.backgroundImage && style.backgroundImage.includes('repeating-linear-gradient')) {
    drawDiagonalStripes(ctx, x, y, w, h, radius, scale);
  }

  const bt = (parseFloat(style.borderTopWidth) || 0) * scale;
  const br = (parseFloat(style.borderRightWidth) || 0) * scale;
  const bb = (parseFloat(style.borderBottomWidth) || 0) * scale;
  const bl = (parseFloat(style.borderLeftWidth) || 0) * scale;

  if (bt > 0) drawBorderSide(ctx, x, y + bt / 2, x + w, y + bt / 2, bt, style.borderTopStyle, parseCssColor(style.borderTopColor));
  if (bb > 0) drawBorderSide(ctx, x, y + h - bb / 2, x + w, y + h - bb / 2, bb, style.borderBottomStyle, parseCssColor(style.borderBottomColor));
  if (bl > 0) drawBorderSide(ctx, x + bl / 2, y, x + bl / 2, y + h, bl, style.borderLeftStyle, parseCssColor(style.borderLeftColor));
  if (br > 0) drawBorderSide(ctx, x + w - br / 2, y, x + w - br / 2, y + h, br, style.borderRightStyle, parseCssColor(style.borderRightColor));
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function drawSvgElement(ctx: CanvasRenderingContext2D, svg: SVGSVGElement, rect: DOMRect, rootRect: DOMRect, scale: number, insetX: number) {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const w = Math.max(1, Math.round(rect.width * scale));
  const h = Math.max(1, Math.round(rect.height * scale));
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(h));
  const xml = new XMLSerializer().serializeToString(clone);
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`);
  if (img) ctx.drawImage(img, insetX + (rect.left - rootRect.left) * scale, (rect.top - rootRect.top) * scale, rect.width * scale, rect.height * scale);
}

/** 按浏览器真实换行切片：单行 O(1)，多行用二分法按 Range.getClientRects 精确切出每行文字与坐标 */
function extractTextSegments(textNode: Text): Array<{ text: string; rect: DOMRect }> {
  const raw = textNode.nodeValue ?? '';
  if (!raw.trim()) return [];
  const range = document.createRange();
  range.selectNodeContents(textNode);
  const fullRects = Array.from(range.getClientRects()).filter((r) => r.width > 0.2 && r.height > 0.2);
  if (fullRects.length === 0) return [];
  if (fullRects.length === 1) {
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    return cleaned ? [{ text: cleaned, rect: fullRects[0]! }] : [];
  }

  const out: Array<{ text: string; rect: DOMRect }> = [];
  let start = 0;
  const len = raw.length;
  while (start < len) {
    while (start < len && /\s/.test(raw[start]!)) start++;
    if (start >= len) break;
    let lo = start + 1;
    let hi = len;
    let best = lo;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      range.setStart(textNode, start);
      range.setEnd(textNode, mid);
      const rs = Array.from(range.getClientRects()).filter((r) => r.width > 0.2 && r.height > 0.2);
      if (rs.length <= 1) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    range.setStart(textNode, start);
    range.setEnd(textNode, best);
    const rs = Array.from(range.getClientRects()).filter((r) => r.width > 0.2 && r.height > 0.2);
    const cleaned = raw.slice(start, best).replace(/\s+/g, ' ').trim();
    if (cleaned && rs[0]) out.push({ text: cleaned, rect: rs[0] });
    start = best;
  }
  return out;
}

function drawTextNode(ctx: CanvasRenderingContext2D, node: Text, parentStyle: CSSStyleDeclaration, rootRect: DOMRect, scale: number, insetX: number, targetWidth: number) {
  const segments = extractTextSegments(node);
  if (segments.length === 0) return;
  const fontSize = (parseFloat(parentStyle.fontSize) || 12) * scale;
  const color = parseCssColor(parentStyle.color);
  ctx.save();
  ctx.font = `${parentStyle.fontStyle || 'normal'} ${parentStyle.fontWeight || '400'} ${fontSize.toFixed(2)}px ${parentStyle.fontFamily || 'sans-serif'}`;
  const rawLetterSpacing = parseFloat(parentStyle.letterSpacing);
  if (Number.isFinite(rawLetterSpacing) && rawLetterSpacing !== 0 && 'letterSpacing' in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${(rawLetterSpacing * scale).toFixed(2)}px`;
  }
  ctx.fillStyle = color && color.lum > 180 ? WHITE : BLACK;
  ctx.textBaseline = 'middle';
  for (const seg of segments) {
    const boxLeft = insetX + (seg.rect.left - rootRect.left) * scale;
    const boxRight = insetX + (seg.rect.right - rootRect.left) * scale;
    const align = resolveTextDrawAlign(parentStyle.textAlign || 'left', boxLeft, boxRight, targetWidth, insetX);
    ctx.textAlign = align;
    const metrics = ctx.measureText(seg.text);
    const bboxWidth = typeof metrics.actualBoundingBoxLeft === 'number' && typeof metrics.actualBoundingBoxRight === 'number' ? metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight : 0;
    const measuredWidth = Math.max(metrics.width, bboxWidth);
    const placement = computeTextDrawPlacement({
      align,
      boxLeft,
      boxRight,
      measuredWidth,
      canvasWidth: targetWidth,
      insetX,
      rightOverhang: align === 'right' && typeof metrics.actualBoundingBoxRight === 'number' ? Math.max(0, metrics.actualBoundingBoxRight) : 0,
      leftOverhang: align === 'left' && typeof metrics.actualBoundingBoxLeft === 'number' ? Math.max(0, metrics.actualBoundingBoxLeft) : 0,
    });
    ctx.textAlign = placement.align;
    const y = (seg.rect.top + seg.rect.height / 2 - rootRect.top) * scale;
    if (placement.maxWidth !== undefined) {
      ctx.fillText(seg.text, placement.x, y, placement.maxWidth);
    } else {
      ctx.fillText(seg.text, placement.x, y);
    }
  }
  ctx.restore();
}

/** 将现有 <canvas>（如自定义版式 PaperCanvas / 试打样张）按 576 点宽无分页转为 1-bit 黑白位图 */
export function canvasToMonoSlip(source: HTMLCanvasElement, targetWidth = MAC_USB_RECEIPT_WIDTH_DOTS): MacUsbRasterSlip {
  if (source.width <= 0 || source.height <= 0) throw new Error('画布尺寸为空，无法打印');
  const height = Math.min(MAC_USB_PRINT_MAX_HEIGHT_DOTS, Math.max(1, Math.round((source.height * targetWidth) / source.width)));
  const out = document.createElement('canvas');
  out.width = targetWidth;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 2D 画布');
  ctx.fillStyle = WHITE;
  ctx.fillRect(0, 0, targetWidth, height);
  ctx.drawImage(source, 0, 0, targetWidth, height);
  const rgba = ctx.getImageData(0, 0, targetWidth, height).data;
  const mono = rgbaToMonoBytes(rgba, targetWidth, height, 165);
  return { width: targetWidth, height, bitmapBase64: bytesToBase64(mono) };
}

/** 识别显式按联分切的多联单（例如多人跨房批量开房单 print:break-after-page）；单联超长单据绝不分页 */
export function collectSlipRoots(paperEl: HTMLElement): HTMLElement[] {
  const breakNodes = Array.from(paperEl.querySelectorAll<HTMLElement>('.print\\:break-after-page, .break-after-page'));
  if (breakNodes.length === 0) return [paperEl];
  const parent = breakNodes[0]!.parentElement;
  if (!parent) return [paperEl];
  const siblings = Array.from(parent.children).filter((child): child is HTMLElement => child instanceof HTMLElement && !child.hidden);
  return siblings.length > 1 ? siblings : [paperEl];
}

async function renderSingleElementToMonoSlip(root: HTMLElement, targetWidth = MAC_USB_RECEIPT_WIDTH_DOTS): Promise<MacUsbRasterSlip> {
  const rootStyle = getComputedStyle(root);
  const rawRect = root.getBoundingClientRect();
  const padL = parseFloat(rootStyle.paddingLeft) || 0;
  const padR = parseFloat(rootStyle.paddingRight) || 0;
  const padT = parseFloat(rootStyle.paddingTop) || 0;
  const padB = parseFloat(rootStyle.paddingBottom) || 0;
  const innerW = rawRect.width - padL - padR;
  const innerH = rawRect.height - padT - padB;
  const rootRect = innerW > 20 && innerH > 10 ? new DOMRect(rawRect.left + padL, rawRect.top + padT, innerW, innerH) : rawRect;
  if (rootRect.width <= 0 || rootRect.height <= 0) throw new Error('单据内容尚未渲染完成');
  const insetX = targetWidth >= 64 ? MAC_USB_HORIZONTAL_INSET_DOTS : 0;
  const innerTargetWidth = Math.max(1, targetWidth - insetX * 2);
  const scale = innerTargetWidth / rootRect.width;
  const height = Math.min(MAC_USB_PRINT_MAX_HEIGHT_DOTS, Math.max(1, Math.ceil(rootRect.height * scale)));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 2D 画布');
  ctx.fillStyle = WHITE;
  ctx.fillRect(0, 0, targetWidth, height);

  const walk = async (node: Node, parentStyle: CSSStyleDeclaration) => {
    if (node.nodeType === Node.TEXT_NODE) {
      drawTextNode(ctx, node as Text, parentStyle, rootRect, scale, insetX, targetWidth);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const style = getComputedStyle(el);
    if (isHiddenElement(el, style)) return;
    const rect = el.getBoundingClientRect();
    if (el !== root) drawElementChrome(ctx, rect, rootRect, scale, insetX, style);

    if (el instanceof HTMLCanvasElement) {
      if (el.width > 0 && el.height > 0) ctx.drawImage(el, insetX + (rect.left - rootRect.left) * scale, (rect.top - rootRect.top) * scale, rect.width * scale, rect.height * scale);
      return;
    }
    if (el instanceof HTMLImageElement) {
      if (el.complete && el.naturalWidth > 0) ctx.drawImage(el, insetX + (rect.left - rootRect.left) * scale, (rect.top - rootRect.top) * scale, rect.width * scale, rect.height * scale);
      return;
    }
    if (el instanceof SVGSVGElement) {
      await drawSvgElement(ctx, el, rect, rootRect, scale, insetX);
      return;
    }

    for (const child of Array.from(el.childNodes)) {
      await walk(child, style);
    }
  };

  await walk(root, getComputedStyle(root));
  const rgba = ctx.getImageData(0, 0, targetWidth, height).data;
  const mono = rgbaToMonoBytes(rgba, targetWidth, height, 165);
  return { width: targetWidth, height, bitmapBase64: bytesToBase64(mono) };
}

export async function renderPaperToMonoSlips(paperEl: HTMLElement, targetWidth = MAC_USB_RECEIPT_WIDTH_DOTS): Promise<MacUsbRasterSlip[]> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }
  const roots = collectSlipRoots(paperEl);
  const slips: MacUsbRasterSlip[] = [];
  for (const el of roots) {
    slips.push(await renderSingleElementToMonoSlip(el, targetWidth));
  }
  return slips;
}

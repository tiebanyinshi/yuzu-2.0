// 杯贴打到标签打印机（店主 2026-12-12，docs/HARDWARE.md 第 11.3 节）：一杯一张，内容与浏览器打印的杯贴同一份
// （取餐号或手牌桌号、第几杯、品名、做法与备注、时刻与单号），按后台登记的标签宽高排。
//
// · ESC/POS 标签机（得力 GE231 等）：每张先初始化、按标签宽排字，打完发 GS FF 走到下一张标签开头。打印机要设成间隙纸、学过纸，
//   不然 GS FF 不起作用，几张会连着打（docs/HARDWARE.md 第 11.3 节）。
// · TSPL 标签机（芯烨等）：每张 SIZE / GAP / CLS / TEXT / PRINT，打印机自己按标签走纸。
// 两种都不切纸、不补走纸（devices.ts 发送时不给杯贴补 finishSlip）。

import { clockTextOf } from '@shared/business-date';
import { labelType, cupFields, originalLayout, type PrintLayout } from '@shared/print-design';
import { encodeRasterEscPos, printRaster } from './print-raster';
import { PRINT_PAYLOAD_MAX_BYTES, type LabelCutMode } from '@shared/devices';
import { touchillCup, cupDestination } from '@shared/touchill-print';
import type { CupLabels } from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { EscPos, encodeGb18030, textWidth } from './escpos';

/** 热敏标签机常见 203 dpi：每毫米 8 点 */
const DOTS_PER_MM = 8;
/** 一行占的高度：24 点的字 + 6 点行距 */
const LINE_DOTS = 30;
/** 半角字宽 12 点（ESC/POS Font A、TSPL TSS24.BF2 都是），汉字 24 点 */
const HALF_DOTS = 12;
/** TSPL 字的左右边距（点） */
const TSPL_MARGIN = 16;
/** GS FF：走到下一张标签的开头（ESC/POS 标签模式） */
export const NEXT_LABEL = Buffer.from([0x1d, 0x0c]);
/** ESC/POS 黑标寻标切纸指令（爱普生 TM-L100：FS ( L fn=66 + GS V 1） */
export const BLACK_MARK_CUT = Buffer.from([0x1c, 0x28, 0x4c, 0x02, 0x00, 0x42, 0x31, 0x1d, 0x56, 0x01]);

export interface CupLabelPrintOptions {
  touchill?: boolean;
  labelLanguage: 'tspl' | 'escpos';
  labelWidthMm: number;
  labelHeightMm: number;
  labelCut?: LabelCutMode;
  labelLeftMarginMm?: number;
  labelGapMm?: number;
  timeZone: string;
}

/** 标签打印机登记的标签（devices.options）：没填的按登记时的默认（TSPL、40 × 30 毫米，devices.ts）。打到标签机（print.ts）与下单自动出杯贴共用 */
export function labelSpecOf(o: { labelLanguage?: 'tspl' | 'escpos'; labelWidthMm?: number; labelHeightMm?: number }) {
  return { widthMm: o.labelWidthMm ?? 40, heightMm: o.labelHeightMm ?? 30, language: o.labelLanguage === 'escpos' ? ('escpos' as const) : ('tspl' as const) };
}

/** 按那台标签机登记的标签排杯贴的设置 */
export function cupLabelOptionsOf(
  o: { touchill?: boolean; labelLanguage?: 'tspl' | 'escpos'; labelWidthMm?: number; labelHeightMm?: number; labelCut?: LabelCutMode; labelLeftMarginMm?: number; labelGapMm?: number },
  timeZone: string,
): CupLabelPrintOptions {
  const l = labelSpecOf(o);
  return {
    ...(o.touchill ? { touchill: true } : {}),
    labelLanguage: l.language,
    labelWidthMm: l.widthMm,
    labelHeightMm: l.heightMm,
    ...(o.labelCut && o.labelCut !== 'none' ? { labelCut: o.labelCut } : {}),
    ...(o.labelLeftMarginMm ? { labelLeftMarginMm: o.labelLeftMarginMm } : {}),
    ...(o.labelGapMm ? { labelGapMm: o.labelGapMm } : {}),
    timeZone,
  };
}

export interface CupLabelLine {
  text: string;
  /** 同一行右边的字（第几杯） */
  right?: string;
  /** 倍高（取餐号、短的品名） */
  tall?: boolean;
  bold?: boolean;
}

/** 按显示宽度切成几行（汉字 2、半角 1） */
export function wrapByWidth(text: string, cols: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of text) {
    if (textWidth(cur + ch) > cols) {
      out.push(cur);
      cur = '';
    }
    cur += ch;
  }
  if (cur || !out.length) out.push(cur);
  return out;
}

/** 截到 cols 宽，截掉了的末尾加「…」 */
export function clipByWidth(text: string, cols: number): string {
  if (textWidth(text) <= cols) return text;
  let cur = '';
  for (const ch of text) {
    if (textWidth(`${cur}${ch}…`) > cols) break;
    cur += ch;
  }
  return `${cur}…`;
}

/** 最多 n 行：多出来的并进最后一行、截掉加「…」 */
const takeLines = (lines: string[], n: number, cols: number) => (lines.length <= n ? lines : [...lines.slice(0, n - 1), clipByWidth(lines.slice(n - 1).join(''), cols)]);

/** 一张标签能写几行半角字、几行 */
export function labelGrid(opts: Pick<CupLabelPrintOptions, 'labelLanguage' | 'labelWidthMm' | 'labelHeightMm'>) {
  // ESC/POS 标签机的打印宽度一般比纸窄 2 mm（GE231：50 mm 纸、48 mm 打印宽），最宽按 72 mm（80 mm 纸）
  const widthDots = opts.labelLanguage === 'tspl' ? opts.labelWidthMm * DOTS_PER_MM - TSPL_MARGIN * 2 : Math.min(opts.labelWidthMm - 2, 72) * DOTS_PER_MM;
  const cols = Math.max(12, Math.floor(widthDots / HALF_DOTS));
  const rows = Math.max(3, Math.floor(((opts.labelHeightMm - 2) * DOTS_PER_MM) / LINE_DOTS));
  return { cols, rows };
}

/** 一杯的版面：头一行取餐号（没有取餐号写手牌、桌号）与第几杯，品名，做法与备注，末行时刻与单号；按标签的行数取舍 */
export function cupLabelLines(d: CupLabels, label: CupLabels['labels'][number], grid: { cols: number; rows: number }, timeZone: string): CupLabelLine[] {
  const { cols, rows } = grid;
  const seq = `${label.seq}/${d.total}`;
  const head = d.pickupNo !== null ? `取餐号 ${pickupLabel(d.pickupNo)}` : [d.deliverRoom ? `房 ${d.deliverRoom}` : '', d.where].filter(Boolean).join(' ') || d.orderNo;
  const out: CupLabelLine[] = [];
  const tallHead = rows >= 6;
  out.push({ text: clipByWidth(head, cols - textWidth(seq) - 1), right: seq, tall: tallHead, bold: true });
  let left = rows - (tallHead ? 2 : 1) - 1;
  const note = label.note.trim();
  const nameLines = wrapByWidth(label.name, cols);
  const noteRoom = note ? 1 : 0;
  if (nameLines.length === 1 && left - 2 >= noteRoom) {
    out.push({ text: nameLines[0]!, tall: true, bold: true });
    left -= 2;
  } else {
    const take = takeLines(nameLines, Math.max(1, Math.min(2, left - noteRoom)), cols);
    for (const t of take) out.push({ text: t, bold: true });
    left -= take.length;
  }
  if (note && left > 0) {
    const take = takeLines(wrapByWidth(note, cols), Math.min(2, left), cols);
    for (const t of take) out.push({ text: t, bold: true });
  }
  const time = clockTextOf(d.createdAt, timeZone);
  const full = [d.pickupNo !== null ? d.where : '', time, d.orderNo].filter(Boolean).join(' ');
  out.push({ text: clipByWidth(textWidth(full) <= cols ? full : `${time} ${d.orderNo}`, cols) });
  return out;
}

/** 整单杯贴的 TSPL 品牌/已发布版式打印内容：一杯一张 */
function brandedLabels(data: CupLabels, opts: CupLabelPrintOptions, custom: PrintLayout | undefined): Buffer | null {
  const buffers: Buffer[] = [];
  const command = (value: string) => buffers.push(Buffer.from(encodeGb18030(value + '\r\n')));
  const type = labelType(opts.labelWidthMm, opts.labelHeightMm);
  const fits = data.labels.length * (type === 'compact' ? 9728 : 27008) <= PRINT_PAYLOAD_MAX_BYTES;
  for (const label of data.labels) {
    const image = custom && fits ? printRaster(custom, cupFields(data, label, opts.timeZone, custom.type)) : null;
    const layout = image
      ? { parts: [{ kind: 'image' as const, left: 0, top: 0, image }] }
      : opts.touchill
        ? touchillCup(data, label, { widthMm: opts.labelWidthMm, heightMm: opts.labelHeightMm }, opts.timeZone)
        : null;
    if (!layout) return null;
    command(`SIZE ${opts.labelWidthMm} mm,${opts.labelHeightMm} mm`);
    command('GAP 2 mm,0 mm');
    command('DIRECTION 1');
    command('CLS');
    for (const part of layout.parts) {
      const at = `${part.left},${part.top}`;
      if (part.kind === 'image') {
        const { width, height, bytes } = part.image;
        buffers.push(Buffer.from(`BITMAP ${at},${width / 8},${height},0,`), Buffer.from(bytes.map((value) => value ^ 255)), Buffer.from('\r\n'));
      } else if (part.kind === 'ink') command(`${part.reverse ? 'REVERSE' : 'BAR'} ${at},${part.width},${part.height}`);
      else command(`TEXT ${at},"${part.number ? '2' : 'TSS24.BF2'}",0,${part.scale},${part.height / (part.number ? 20 : 24)},"${part.content}"`);
    }
    command('PRINT 1,1');
  }
  return Buffer.concat(buffers);
}

/** ESC/POS 标签收尾：走纸不切（GS FF，默认）/ 定长切纸（补齐高度+间隙后 GS V 66 0）/ 黑标寻标切纸 */
function finishEscPosLabel(p: EscPos, opts: CupLabelPrintOptions, printedDots: number): Buffer {
  const cutMode = opts.labelCut ?? 'none';
  if (cutMode === 'black_mark') return p.blackMarkCut().bytes();
  if (cutMode === 'cut') {
    const gapDots = Math.max(0, Math.round((opts.labelGapMm ?? 0) * DOTS_PER_MM));
    let rest = Math.max(0, opts.labelHeightMm * DOTS_PER_MM + gapDots - printedDots);
    while (rest > 0) {
      const step = Math.min(255, rest);
      p.feedDots(step);
      rest -= step;
    }
    return p.cutAt(0).bytes();
  }
  return Buffer.concat([p.bytes(), NEXT_LABEL]);
}

/** 整单杯贴的 ESC/POS 光栅打印内容（已发布版式或汤崎样式，支持 TM-L100 左边距校正与切纸） */
function escPosRasterLabels(data: CupLabels, opts: CupLabelPrintOptions, layout: PrintLayout): Buffer | null {
  const leftMm = Math.max(0, Math.round(opts.labelLeftMarginMm ?? 0));
  const chunks: Buffer[] = [];
  let total = 0;
  for (const label of data.labels) {
    const img = printRaster(layout, cupFields(data, label, opts.timeZone, layout.type));
    if (!img) return null;
    const p = encodeRasterEscPos(img, { leftMarginBytes: leftMm, trimRight: true, maxBytes: PRINT_PAYLOAD_MAX_BYTES });
    if (!p) return null;
    const chunk = finishEscPosLabel(p, opts, img.height);
    total += chunk.length;
    if (total > PRINT_PAYLOAD_MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function buildCupLabels(d: CupLabels, opts: CupLabelPrintOptions): Buffer {
  const grid = labelGrid(opts);
  const type = labelType(opts.labelWidthMm, opts.labelHeightMm);
  const custom = type ? d.prints?.[type] : undefined;
  if (opts.labelLanguage === 'tspl') {
    if (custom || opts.touchill) {
      const branded = brandedLabels(d, opts, custom);
      if (branded && branded.length <= PRINT_PAYLOAD_MAX_BYTES) return branded;
    }
    const destination = opts.touchill ? cupDestination(d) : null;
    const fallback = destination ? { ...d, pickupNo: null, where: destination.head } : d;
    const quote = (s: string) => s.replace(/[\r\n\0]/g, ' ').replace(/"/g, "'");
    const parts: string[] = [];
    for (const label of d.labels) {
      parts.push(`SIZE ${opts.labelWidthMm} mm,${opts.labelHeightMm} mm`, 'GAP 2 mm,0 mm', 'DIRECTION 1', 'CLS');
      let y = TSPL_MARGIN;
      for (const l of cupLabelLines(fallback, label, grid, opts.timeZone)) {
        const h = l.tall ? 2 : 1;
        parts.push(`TEXT ${TSPL_MARGIN},${y},"TSS24.BF2",0,1,${h},"${quote(l.text)}"`);
        if (l.right) {
          const x = opts.labelWidthMm * DOTS_PER_MM - TSPL_MARGIN - textWidth(l.right) * HALF_DOTS;
          parts.push(`TEXT ${x},${y},"TSS24.BF2",0,1,1,"${quote(l.right)}"`);
        }
        y += LINE_DOTS * h;
      }
      parts.push('PRINT 1,1');
    }
    parts.push('');
    return Buffer.from(encodeGb18030(parts.join('\r\n')));
  }
  if (type && (custom || opts.touchill)) {
    const raster = escPosRasterLabels(d, opts, custom ?? originalLayout(type));
    if (raster) return raster;
  }
  const leftDots = Math.max(0, Math.round((opts.labelLeftMarginMm ?? 0) * DOTS_PER_MM));
  const chunks: Buffer[] = [];
  for (const label of d.labels) {
    const p = new EscPos().init();
    if (leftDots > 0) p.leftMargin(leftDots);
    p.lineSpacing(LINE_DOTS).align(0);
    let usedDots = 0;
    for (const l of cupLabelLines(d, label, grid, opts.timeZone)) {
      p.bold(!!l.bold).size(1, l.tall ? 2 : 1);
      if (l.right) p.pair(l.text, l.right, grid.cols);
      else p.line(l.text);
      usedDots += l.tall ? 48 : LINE_DOTS;
    }
    p.size(1, 1).bold(false);
    chunks.push(finishEscPosLabel(p, opts, usedDots));
  }
  return Buffer.concat(chunks);
}

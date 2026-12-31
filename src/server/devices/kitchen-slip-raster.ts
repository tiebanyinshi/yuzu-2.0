// 汤崎极简高定版 V2（风格 A）：80mm 厨房/水吧单 203 dpi 单色光栅排版（72mm = 576 dots）。
// 覆盖 5 类单据：总单/厨房单/传菜单/区域单、分单、退菜/加急/起菜/催单变更小单、缺纸/中断/人工/断网补打单、水吧/果吧制作单。
// 高度超 4096 dots、字节数超 PRINT_PAYLOAD_MAX_BYTES - 2048 或缺字分片时返回 null，由调用方平滑回退原生 ESC/POS 文本版式。

import type { SKRSContext2D } from '@napi-rs/canvas';
import { clockTextOf } from '@shared/business-date';
import { copyLineName, copyLineNote } from '@shared/dish-print-stations';
import { pickupLabel } from '@shared/dining-meals';
import type { KitchenChangeKind } from '@shared/kitchen-print';
import { formatYuan } from '@shared/money';
import type { EscPos } from './escpos';
import type { KitchenSlipMeta, KitchenTicketDoc } from './kitchen-slip';
import { encodeRasterEscPos, loadCanvasEngine, rgbaToMono, type FontResolver } from './print-raster';

const WIDTH = 576;
const PAD_X = 16;
const CONTENT_W = WIDTH - PAD_X * 2;
/** 顶部预留 8mm 夹单留白（用 ESC J 走纸，不占点阵字节） */
const TOP_CLIP_FEED_DOTS = 64;
const MAX_HEIGHT = 4096;

const SANS_CJK = '"PingFang SC", "Heiti TC", "Noto Sans CJK SC", sans-serif';
const SANS_NUM = '"SF Pro Display", "Helvetica Neue", Arial, "PingFang SC", "Heiti TC", "Noto Sans CJK SC", sans-serif';

const CHANGE_BAR_TITLES: Record<KitchenChangeKind, string> = {
  void: '退 菜 · 停 做',
  rush: '催 单 · 尽 快 出',
  urgent: '加 急 · 优 先 做',
  fire: '起 菜 · 现 在 做',
};

const CHANGE_CALLOUT_KICKERS: Record<KitchenChangeKind, string> = {
  void: '退菜原因 · 请停止制作',
  rush: '催单提示 · 请尽快出菜',
  urgent: '加急通知 · 请优先制作',
  fire: '起菜通知 · 现在可以做',
};

const CHANGE_DEFAULT_LEADS: Record<KitchenChangeKind, string> = {
  void: '下面这几样退了，不用做了',
  rush: '下面这几样客人在催，请尽快出',
  urgent: '下面这几样加急，先做',
  fire: '下面这几样起菜，可以做了',
};

export interface KitchenSlipV2Line {
  showCheckbox: boolean;
  chips: string[];
  name: string;
  qtyText: string;
  qtyStyle: 'normal' | 'hi' | 'void';
  subLines: string[];
  hold: boolean;
  takeaway: boolean;
  giftLine: string | null;
}

export interface KitchenSlipV2Model {
  nonProdBanner: string | null;
  alertStrip: {
    primary: string;
    secondary: string | null;
    delayLabel: string | null;
  } | null;
  header: { kind: 'change'; barTitle: string; stationName: string } | { kind: 'pill'; pillText: string; pillStyle: 'dark' | 'outline'; stationName: string };
  hero: {
    kicker: string;
    code: string;
    subWhere: string | null;
    clock: string;
    summary: string;
  };
  callouts: { kicker: string; body: string }[];
  lines: KitchenSlipV2Line[];
  footerLeft: string;
  footerRight: string;
  /** 店主 2026-12-31：整单备注只显示在最下面一行说明 */
  orderNote: string | null;
}

function delayMinutesLabel(from: Date, to: Date): string | null {
  const mins = Math.floor((to.getTime() - from.getTime()) / 60_000);
  return mins >= 1 ? `晚 ${mins} 分钟` : null;
}

function parseDestination(d: KitchenTicketDoc, isBar: boolean): { kicker: string; code: string; subWhere: string | null; mergeSubIntoSummary: boolean } {
  if (isBar && d.pickupNo != null && /水吧/.test(d.stationName) && !/^(桌 |房 |客房)/.test(d.where)) {
    return { kicker: '取餐号 · PICKUP', code: pickupLabel(d.pickupNo), subWhere: d.where || null, mergeSubIntoSummary: true };
  }
  const where = d.where.trim();
  if (where.startsWith('桌 ')) return { kicker: '桌台 · TABLE', code: where.slice(2).trim() || where, subWhere: null, mergeSubIntoSummary: false };
  if (where.startsWith('房 ')) return { kicker: '包房 · ROOM', code: where.slice(2).trim() || where, subWhere: null, mergeSubIntoSummary: false };
  const comboIdx = where.indexOf(' · 手牌 ');
  if (comboIdx > 0) {
    const place = where.slice(0, comboIdx).trim();
    const tag = where.slice(comboIdx + ' · 手牌 '.length).trim();
    const isRoom = place.startsWith('客房');
    const cleanPlace = isRoom ? place.replace(/^客房\s*/, '').trim() || place : place.replace(/\s*桌$/, '').trim() || place;
    return { kicker: isRoom ? '客房 · ROOM' : '桌台 · TABLE', code: cleanPlace, subWhere: tag ? `手牌 ${tag}` : null, mergeSubIntoSummary: false };
  }
  if (where.startsWith('客房')) return { kicker: '客房 · ROOM', code: where.replace(/^客房\s*/, '').trim() || where, subWhere: null, mergeSubIntoSummary: false };
  if (where.startsWith('手牌 ')) return { kicker: '手牌 · TAG', code: where.slice(3).trim() || where, subWhere: null, mergeSubIntoSummary: false };
  if (where.endsWith(' 桌')) return { kicker: '桌台 · TABLE', code: where.slice(0, -2).trim() || where, subWhere: null, mergeSubIntoSummary: false };
  return { kicker: '位置 · GUEST', code: where || '散客', subWhere: null, mergeSubIntoSummary: false };
}

/** 构造 V2 风格 A 结构化版面数据（供渲染器与单测共用） */
export function buildKitchenSlipV2Model(d: KitchenTicketDoc, meta: KitchenSlipMeta): KitchenSlipV2Model {
  const isBar = !d.change && ['厨房单', '总单', '分单'].includes(d.title) && /水吧|果吧/.test(d.stationName);
  const nonProdBanner = meta.production ? null : `【${meta.instanceLabel} · 不是正式服】`;

  let alertStrip: KitchenSlipV2Model['alertStrip'] = null;
  if (d.reason !== 'first' || d.offlineAt) {
    const offlineText = d.offlineAt ? `断网补单 · 平板 ${clockTextOf(d.offlineAt, meta.timeZone)} 下的` : null;
    const reasonText = d.reason === 'paper_out' ? '缺纸自动补打 · 请核对是否已做' : d.reason === 'interrupted' ? '补打 · 上一次可能没打完' : d.reason === 'manual' ? '人工补打' : null;
    const primary = reasonText ?? offlineText!;
    const secondary = reasonText && offlineText ? offlineText : null;
    const delayLabel = d.reason !== 'first' && meta.printedAt ? delayMinutesLabel(d.orderedAt, meta.printedAt) : d.offlineAt ? delayMinutesLabel(d.offlineAt, meta.printedAt ?? d.orderedAt) : null;
    alertStrip = { primary, secondary, delayLabel };
  }

  const header: KitchenSlipV2Model['header'] = d.change
    ? { kind: 'change', barTitle: CHANGE_BAR_TITLES[d.change.kind], stationName: d.stationName }
    : {
        kind: 'pill',
        pillText: isBar ? '制作单' : d.title,
        pillStyle: !isBar && d.title === '分单' ? 'outline' : 'dark',
        stationName: isBar && d.title !== '厨房单' ? `${d.stationName} · ${d.title}` : d.stationName,
      };

  const dest = parseDestination(d, isBar);
  const portions = d.lines.reduce((s, l) => s + l.quantity, 0);
  const orderClock = clockTextOf(d.orderedAt, meta.timeZone);
  const changeMoment = d.change ? (d.changedAt ?? meta.printedAt ?? null) : null;
  const printClock = meta.printedAt ? clockTextOf(meta.printedAt, meta.timeZone) : null;

  let clock = orderClock;
  let summary = `${d.lines.length}道 · 共${portions}份`;
  let subWhere = dest.subWhere;
  if (d.change) {
    clock = changeMoment ? clockTextOf(changeMoment, meta.timeZone) : orderClock;
    summary = `原单 ${orderClock}`;
  } else if (d.reason !== 'first' && printClock) {
    clock = orderClock;
    summary = `补打 ${printClock}`;
  } else if (isBar) {
    const unit = /果吧/.test(d.stationName) ? '份' : '杯';
    if (dest.mergeSubIntoSummary && dest.subWhere) {
      summary = `共 ${portions} ${unit} · ${dest.subWhere}`;
      subWhere = null;
    } else {
      summary = `共 ${portions} ${unit}`;
    }
  } else if (d.title === '分单') {
    summary = d.lines.length === 1 && portions === 1 ? '分档口单' : `分档口单 · 共${portions}份`;
  }

  const callouts: { kicker: string; body: string }[] = [];
  if (d.change) {
    callouts.push({
      kicker: CHANGE_CALLOUT_KICKERS[d.change.kind],
      body: d.change.note.trim() || CHANGE_DEFAULT_LEADS[d.change.kind],
    });
  }
  const orderNote = d.orderNote.trim() || null;

  const showCheckbox = !d.change && d.title !== '分单';
  const lines: KitchenSlipV2Line[] = d.lines.map((l) => {
    const chips: string[] = [];
    if (l.gift) chips.push('赠');
    if (l.urgent) chips.push('加急');
    const name = l.copy ? copyLineName(l.name, l.copy.task) : l.name;
    const isVoid = d.change?.kind === 'void';
    const qtyText = isVoid ? `-${l.quantity}` : `×${l.quantity}`;
    const qtyStyle: KitchenSlipV2Line['qtyStyle'] = isVoid ? 'void' : l.quantity >= 2 ? 'hi' : 'normal';

    const subLines: string[] = [];
    const noteText = l.note.trim();
    const comboText = l.comboOf?.trim() ?? '';
    if (comboText && noteText && !noteText.includes('\n')) {
      subLines.push(`${comboText} · ${noteText}`);
    } else {
      if (comboText) subLines.push(comboText);
      if (noteText)
        subLines.push(
          ...noteText
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
        );
    }
    if (l.copy) subLines.push(copyLineNote(l.copy.main));
    if (l.parts.length) subLines.push(`含：${l.parts.map((p) => `${p.name} ×${p.quantity}`).join('、')}`);

    const giftLine = l.gift ? `原价 ${formatYuan(l.gift.amount)} · 实收 ${formatYuan(l.gift.finalAmount)}` : null;

    return { showCheckbox, chips, name, qtyText, qtyStyle, subLines, hold: l.hold, takeaway: l.takeaway, giftLine };
  });

  const footerRight = d.change ? (d.guest ? `${d.guest} · 经办 ${d.postedBy}` : `经办 ${d.postedBy}`) : d.guest ? `${d.guest} · ${d.postedBy}` : d.postedBy;

  return {
    nonProdBanner,
    alertStrip,
    header,
    hero: { kicker: dest.kicker, code: dest.code, subWhere, clock, summary },
    callouts,
    lines,
    footerLeft: d.orderNo,
    footerRight,
    orderNote,
  };
}

class Painter {
  constructor(
    readonly ctx: SKRSContext2D,
    readonly resolveFont: FontResolver,
    readonly dryRun: boolean,
  ) {}

  setFont(text: string, size: number, bold: boolean, numeric = false) {
    const family = this.resolveFont ? this.resolveFont(text || ' ') : numeric ? SANS_NUM : SANS_CJK;
    this.ctx.font = `${bold ? 700 : 400} ${size}px ${family}`;
  }

  measure(text: string, size: number, bold: boolean, numeric = false): number {
    if (!text) return 0;
    this.setFont(text, size, bold, numeric);
    return this.ctx.measureText(text).width;
  }

  drawText(text: string, x: number, y: number, size: number, opts: { bold?: boolean; numeric?: boolean; align?: 'left' | 'center' | 'right'; baseline?: 'top' | 'middle'; white?: boolean } = {}) {
    if (!text || this.dryRun) return;
    const bold = !!opts.bold;
    const white = !!opts.white;
    this.setFont(text, size, bold, !!opts.numeric);
    this.ctx.textAlign = opts.align ?? 'left';
    this.ctx.textBaseline = opts.baseline ?? 'top';
    this.ctx.fillStyle = white ? '#ffffff' : '#000000';
    this.ctx.fillText(text, x, y);
    // 朱雀仿宋仅含 400 字重，在 203 dpi 黑白热敏纸上用分层轻描边合成粗体；小号黑底白字不加粗描边，防止细孔糊死。
    if (this.resolveFont && bold) {
      const stroke = white ? (size >= 26 ? size * 0.022 : 0) : size >= 30 ? size * 0.032 : size >= 24 ? 0.65 : 0.42;
      if (stroke > 0) {
        this.ctx.strokeStyle = white ? '#ffffff' : '#000000';
        this.ctx.lineWidth = stroke;
        this.ctx.lineJoin = 'round';
        this.ctx.strokeText(text, x, y);
      }
    }
  }

  wrap(text: string, maxWidth: number, size: number, bold: boolean, firstLineWidth = maxWidth): string[] {
    const out: string[] = [];
    for (const para of text.split('\n')) {
      let cur = '';
      for (const ch of para) {
        const limit = out.length === 0 ? firstLineWidth : maxWidth;
        if (cur && this.measure(cur + ch, size, bold) > limit) {
          out.push(cur);
          cur = ch;
        } else {
          cur += ch;
        }
      }
      if (cur || out.length === 0) out.push(cur);
    }
    return out;
  }

  fitSize(text: string, maxWidth: number, maxSize: number, minSize: number, bold: boolean, numeric = false): number {
    let size = maxSize;
    while (size > minSize && this.measure(text, size, bold, numeric) > maxWidth) size -= 2;
    return size;
  }

  fillRect(x: number, y: number, w: number, h: number, color = '#000000') {
    if (this.dryRun) return;
    this.ctx.fillStyle = color;
    this.ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  roundBox(x: number, y: number, w: number, h: number, radius: number, style: 'fill' | 'stroke', lineWidth = 2.5) {
    if (this.dryRun) return;
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, w, h, radius);
    if (style === 'fill') {
      this.ctx.fillStyle = '#000000';
      this.ctx.fill();
    } else {
      this.ctx.strokeStyle = '#000000';
      this.ctx.lineWidth = lineWidth;
      this.ctx.stroke();
    }
  }

  drawDiagonalStripe(x: number, y: number, w: number, h: number) {
    if (this.dryRun) return;
    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, w, h, 4);
    this.ctx.clip();
    this.ctx.fillStyle = '#000000';
    for (let sx = x - h; sx < x + w + h; sx += 16) {
      this.ctx.beginPath();
      this.ctx.moveTo(sx, y + h);
      this.ctx.lineTo(sx + 8, y + h);
      this.ctx.lineTo(sx + 8 + h, y);
      this.ctx.lineTo(sx + h, y);
      this.ctx.closePath();
      this.ctx.fill();
    }
    this.ctx.restore();
  }

  drawDashedLine(x: number, y: number, w: number, dash: number, gap: number, thickness: number) {
    if (this.dryRun) return;
    this.ctx.fillStyle = '#000000';
    for (let cx = x; cx < x + w; cx += dash + gap) {
      this.ctx.fillRect(Math.round(cx), Math.round(y), Math.round(Math.min(dash, x + w - cx)), thickness);
    }
  }
}

function layoutAndPaint(p: Painter, m: KitchenSlipV2Model): number {
  let y = 8;

  // 0. 非正式服水印
  if (m.nonProdBanner) {
    const fs = p.fitSize(m.nonProdBanner, CONTENT_W, 21, 16, true);
    p.drawText(m.nonProdBanner, WIDTH / 2, y, fs, { bold: true, align: 'center' });
    y += Math.ceil(fs * 1.45) + 8;
  }

  // 1. 补打 / 断网补单建筑风斜纹细带
  if (m.alertStrip) {
    p.drawDiagonalStripe(PAD_X, y, CONTENT_W, 10);
    y += 18;
    const delayW = m.alertStrip.delayLabel ? p.measure(m.alertStrip.delayLabel, 22, true, true) + 14 : 0;
    const leftLines = p.wrap(m.alertStrip.primary, CONTENT_W - delayW, 22, true);
    for (let i = 0; i < leftLines.length; i++) {
      p.drawText(leftLines[i]!, PAD_X, y, 22, { bold: true });
      if (i === 0 && m.alertStrip.delayLabel) {
        p.drawText(m.alertStrip.delayLabel, PAD_X + CONTENT_W, y, 22, { bold: true, numeric: true, align: 'right' });
      }
      y += 30;
    }
    if (m.alertStrip.secondary) {
      for (const l of p.wrap(m.alertStrip.secondary, CONTENT_W, 21, true)) {
        p.drawText(l, PAD_X, y, 21, { bold: true });
        y += 28;
      }
    }
    y += 6;
    p.drawDashedLine(PAD_X, y, CONTENT_W, 10, 8, 2);
    y += 16;
  }

  // 2. 顶栏（变更全宽圆角黑横幅 / 胶囊 + 档口名）
  if (m.header.kind === 'change') {
    const barH = 62;
    p.roundBox(PAD_X, y, CONTENT_W, barH, 12, 'fill');
    const titleFs = 29;
    const titleW = p.measure(m.header.barTitle, titleFs, true);
    p.drawText(m.header.barTitle, PAD_X + 22, y + barH / 2 - 1, titleFs, { bold: true, white: true, baseline: 'middle' });
    const rightMaxW = Math.max(80, CONTENT_W - titleW - 60);
    const stFs = p.fitSize(m.header.stationName, rightMaxW, 23, 17, true);
    p.drawText(m.header.stationName, PAD_X + CONTENT_W - 22, y + barH / 2 - 1, stFs, { bold: true, white: true, align: 'right', baseline: 'middle' });
    y += barH + 14;
  } else {
    const pillFs = 24;
    const pillTextW = p.measure(m.header.pillText, pillFs, true);
    const pillW = Math.ceil(pillTextW + 38);
    const pillH = 42;
    if (m.header.pillStyle === 'dark') {
      p.roundBox(PAD_X, y, pillW, pillH, 10, 'fill');
      p.drawText(m.header.pillText, PAD_X + pillW / 2, y + pillH / 2 - 1, pillFs, { bold: true, white: true, align: 'center', baseline: 'middle' });
    } else {
      p.roundBox(PAD_X + 1.5, y + 1.5, pillW - 3, pillH - 3, 10, 'stroke', 3);
      p.drawText(m.header.pillText, PAD_X + pillW / 2, y + pillH / 2 - 1, pillFs, { bold: true, align: 'center', baseline: 'middle' });
    }
    const rightAvail = CONTENT_W - pillW - 18;
    const stFs = p.fitSize(m.header.stationName, rightAvail, 30, 21, true);
    if (p.measure(m.header.stationName, stFs, true) <= rightAvail) {
      p.drawText(m.header.stationName, PAD_X + CONTENT_W, y + pillH / 2, stFs, { bold: true, align: 'right', baseline: 'middle' });
      y += pillH + 18;
    } else {
      y += pillH + 10;
      for (const l of p.wrap(m.header.stationName, CONTENT_W, 26, true)) {
        p.drawText(l, PAD_X + CONTENT_W, y, 26, { bold: true, align: 'right' });
        y += 34;
      }
      y += 10;
    }
    p.fillRect(PAD_X, y, CONTENT_W, 2);
    y += 2;
  }

  // 3. 黄金信息带（左超大桌号/取餐号，右时刻与汇总）
  const heroTopPad = m.header.kind === 'change' ? 10 : 22;
  y += heroTopPad;
  const clockFs = 38;
  const sumFs = 22;
  const rightW = Math.min(250, Math.max(p.measure(m.hero.clock, clockFs, true, true), p.measure(m.hero.summary, sumFs, true)));
  const leftMaxW = Math.max(180, CONTENT_W - rightW - 20);

  const kickerH = 26;
  p.drawText(m.hero.kicker, PAD_X, y, 20, { bold: true, numeric: true });
  const heroCodeY = y + kickerH + 4;
  const heroFs = p.fitSize(m.hero.code, leftMaxW, 72, 38, true, true);
  const heroLines = p.measure(m.hero.code, heroFs, true, true) <= leftMaxW ? [m.hero.code] : p.wrap(m.hero.code, leftMaxW, heroFs, true);
  const heroLineH = Math.ceil(heroFs * 1.06);
  for (let i = 0; i < heroLines.length; i++) {
    p.drawText(heroLines[i]!, PAD_X, heroCodeY + i * heroLineH, heroFs, { bold: true, numeric: true });
  }
  let leftEndY = heroCodeY + heroLines.length * heroLineH;
  if (m.hero.subWhere) {
    leftEndY += 6;
    for (const l of p.wrap(m.hero.subWhere, leftMaxW, 22, false)) {
      p.drawText(l, PAD_X, leftEndY, 22, { bold: false });
      leftEndY += 29;
    }
  }

  // 右侧时刻 + 汇总与左侧底端对齐
  const sumLines = p.wrap(m.hero.summary, rightW, sumFs, true);
  const rightBlockH = clockFs + 10 + sumLines.length * 28;
  const rightStartY = Math.max(y + 4, leftEndY - rightBlockH);
  p.drawText(m.hero.clock, PAD_X + CONTENT_W, rightStartY, clockFs, { bold: true, numeric: true, align: 'right' });
  let rightCurY = rightStartY + clockFs + 10;
  for (const sl of sumLines) {
    p.drawText(sl, PAD_X + CONTENT_W, rightCurY, sumFs, { bold: true, align: 'right' });
    rightCurY += 28;
  }
  y = Math.max(leftEndY, rightCurY) + 18;

  // 4. 左侧粗竖线引文块（变更指令/原因、整单备注，一律置于菜品列表上方，大号加粗便于后厨一眼辨识）
  for (const c of m.callouts) {
    const bodyLines = p.wrap(c.body, CONTENT_W - 22, 29, true);
    const blockH = 26 + bodyLines.length * 39 + 6;
    p.roundBox(PAD_X, y + 2, 7, blockH - 4, 2, 'fill');
    p.drawText(c.kicker, PAD_X + 21, y, 21, { bold: true });
    let cy = y + 28;
    for (const bl of bodyLines) {
      p.drawText(bl, PAD_X + 21, cy, 29, { bold: true });
      cy += 39;
    }
    y += blockH + 16;
  }

  // 5. 菜品明细区
  p.fillRect(PAD_X, y, CONTENT_W, 2);
  y += 8;

  for (let idx = 0; idx < m.lines.length; idx++) {
    const line = m.lines[idx]!;
    y += 14;
    const nameFs = line.showCheckbox ? 31 : 34;
    const nameLineH = line.showCheckbox ? 41 : 44;

    // 计算右侧份数胶囊/文字宽度
    const qtyFs = line.qtyStyle === 'normal' ? 31 : 28;
    const qtyTextW = p.measure(line.qtyText, qtyFs, true, true);
    const qtyBoxW = line.qtyStyle === 'normal' ? Math.ceil(qtyTextW) : Math.max(66, Math.ceil(qtyTextW + 26));
    const qtyBoxH = 40;
    const qtyRightX = PAD_X + CONTENT_W;

    // 左侧前缀：勾选框 + 黑底圆角微标（赠 / 加急）
    const subIndent = line.showCheckbox ? 38 : 0;
    let prefixW = subIndent;
    const chipSpecs = line.chips.map((label) => {
      const tw = p.measure(label, 21, true);
      const w = Math.ceil(tw + 22);
      return { label, w };
    });
    for (const cs of chipSpecs) prefixW += cs.w + 10;

    const mainMaxW = CONTENT_W - qtyBoxW - 18;
    const firstLineAvail = Math.max(120, mainMaxW - prefixW);
    const restLineAvail = Math.max(120, mainMaxW - subIndent);
    const nameLines = p.wrap(line.name, restLineAvail, nameFs, true, firstLineAvail);

    const firstRowMid = y + nameLineH / 2;
    if (line.showCheckbox) {
      p.roundBox(PAD_X + 1.5, firstRowMid - 12, 23, 23, 5, 'stroke', 3);
    }
    let cx = PAD_X + subIndent;
    for (const cs of chipSpecs) {
      p.roundBox(cx, firstRowMid - 16, cs.w, 32, 7, 'fill');
      p.drawText(cs.label, cx + cs.w / 2, firstRowMid - 1, 21, { bold: true, white: true, align: 'center', baseline: 'middle' });
      cx += cs.w + 10;
    }

    // 绘制菜名
    for (let i = 0; i < nameLines.length; i++) {
      const tx = i === 0 ? cx : PAD_X + subIndent;
      p.drawText(nameLines[i]!, tx, y + i * nameLineH + (nameLineH - nameFs) / 2, nameFs, { bold: true });
    }

    // 绘制右侧份数
    if (line.qtyStyle === 'hi') {
      p.roundBox(qtyRightX - qtyBoxW, firstRowMid - qtyBoxH / 2, qtyBoxW, qtyBoxH, 10, 'fill');
      p.drawText(line.qtyText, qtyRightX - qtyBoxW / 2, firstRowMid, qtyFs, { bold: true, numeric: true, white: true, align: 'center', baseline: 'middle' });
    } else if (line.qtyStyle === 'void') {
      p.roundBox(qtyRightX - qtyBoxW + 1.5, firstRowMid - qtyBoxH / 2 + 1.5, qtyBoxW - 3, qtyBoxH - 3, 10, 'stroke', 3);
      p.drawText(line.qtyText, qtyRightX - qtyBoxW / 2, firstRowMid, qtyFs, { bold: true, numeric: true, align: 'center', baseline: 'middle' });
    } else {
      p.drawText(line.qtyText, qtyRightX, firstRowMid, qtyFs, { bold: true, numeric: true, align: 'right', baseline: 'middle' });
    }

    y += nameLines.length * nameLineH;

    // 副行：做法/备注、套餐归属、同时出单主档口、套餐子项（28px 加粗放大，便于后厨看清忌口）
    const subMaxW = CONTENT_W - subIndent;
    for (const sl of line.subLines) {
      y += 5;
      for (const wrapped of p.wrap(sl, subMaxW, 28, true)) {
        p.drawText(wrapped, PAD_X + subIndent, y, 28, { bold: true });
        y += 37;
      }
    }

    // 等叫 / 打包 描边微标行
    if (line.hold) {
      y += 6;
      const chipW = Math.ceil(p.measure('等叫', 20, true) + 20);
      p.roundBox(PAD_X + subIndent + 1, y + 1, chipW - 2, 28, 7, 'stroke', 2.5);
      p.drawText('等叫', PAD_X + subIndent + chipW / 2, y + 15, 20, { bold: true, align: 'center', baseline: 'middle' });
      const holdNote = '服务员起菜后再做';
      const holdStart = PAD_X + subIndent + chipW + 10;
      p.drawText(holdNote, holdStart, y + 15, 23, { bold: true, baseline: 'middle' });
      y += 32;
    }
    if (line.takeaway) {
      y += 6;
      const chipW = Math.ceil(p.measure('打包', 20, true) + 20);
      p.roundBox(PAD_X + subIndent + 1, y + 1, chipW - 2, 28, 7, 'stroke', 2.5);
      p.drawText('打包', PAD_X + subIndent + chipW / 2, y + 15, 20, { bold: true, align: 'center', baseline: 'middle' });
      y += 32;
    }

    // 赠饮原价与实收
    if (line.giftLine) {
      y += 4;
      for (const wrapped of p.wrap(line.giftLine, subMaxW, 21, false)) {
        p.drawText(wrapped, PAD_X + subIndent, y, 21, { bold: false });
        y += 28;
      }
    }

    y += 12;
    if (idx < m.lines.length - 1) {
      p.drawDashedLine(PAD_X, y, CONTENT_W, 3, 6, 2);
      y += 2;
    }
  }

  // 6. 底部落款
  y += 10;
  p.fillRect(PAD_X, y, CONTENT_W, 2);
  y += 14;
  const footFs = 21;
  const leftFootW = p.measure(m.footerLeft, footFs, false, true);
  const rightFootW = p.measure(m.footerRight, footFs, false);
  if (leftFootW + rightFootW + 16 <= CONTENT_W) {
    p.drawText(m.footerLeft, PAD_X, y, footFs, { numeric: true });
    p.drawText(m.footerRight, PAD_X + CONTENT_W, y, footFs, { align: 'right' });
    y += 28;
  } else {
    p.drawText(m.footerLeft, PAD_X, y, footFs, { numeric: true });
    y += 28;
    for (const l of p.wrap(m.footerRight, CONTENT_W, footFs, false)) {
      p.drawText(l, PAD_X + CONTENT_W, y, footFs, { align: 'right' });
      y += 28;
    }
  }

  // 7. 整单备注（店主 2026-12-31：统一显示在最下面一行说明）
  if (m.orderNote) {
    y += 8;
    p.drawDashedLine(PAD_X, y, CONTENT_W, 3, 6, 2);
    y += 12;
    for (const line of p.wrap(`整单备注：${m.orderNote}`, CONTENT_W, 28, true)) {
      p.drawText(line, PAD_X, y, 28, { bold: true });
      y += 37;
    }
  }

  return Math.ceil(y + 12);
}

/** 渲染单色 1-bit 位图（宽度恒为 576 dots = 72mm），失败或超长返回 null */
export function renderKitchenSlipV2Mono(d: KitchenTicketDoc, meta: KitchenSlipMeta): { width: number; height: number; bytes: Uint8Array } | null {
  try {
    const {
      canvas: { createCanvas },
      resolveFont,
    } = loadCanvasEngine();
    const model = buildKitchenSlipV2Model(d, meta);
    const measureCtx = createCanvas(16, 16).getContext('2d');
    const height = layoutAndPaint(new Painter(measureCtx, resolveFont, true), model);
    if (height <= 0 || height > MAX_HEIGHT) return null;

    const canvas = createCanvas(WIDTH, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, WIDTH, height);
    layoutAndPaint(new Painter(ctx, resolveFont, false), model);

    const rgba = ctx.getImageData(0, 0, WIDTH, height).data;
    return rgbaToMono(rgba, WIDTH, height);
  } catch {
    return null;
  }
}

/** 渲染 V2 风格 A 的完整 ESC/POS 指令（含顶部夹单留白与空白行压缩），超长或渲染失败返回 null */
export function renderKitchenSlipV2(d: KitchenTicketDoc, meta: KitchenSlipMeta): EscPos | null {
  const mono = renderKitchenSlipV2Mono(d, meta);
  return mono ? encodeRasterEscPos(mono, { topFeedDots: TOP_CLIP_FEED_DOTS }) : null;
}

// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房单的 ESC/POS 版式。
// 一张单一个档口、一次下单：档口名（大字）、送到哪（大字）、单号与下单时间、一道道菜（份数大字，加急、等叫、打包写明，套餐写含什么）、整单备注。
// 补打的单头写为什么补（缺纸前后可能重复、上一次可能没打完、人点的补打）；末尾的走纸、切纸与「打印机恢复后补打」在发送时补上（finishSlip）。
// 第 2 批：单头小字写哪一种单（厨房单 / 总单 / 分单 / 传菜单 / 区域单 / 退菜单 / 加急单 / 起菜单）；小单（退菜、加急、起菜）单头加粗，写原因。
// 第 3b 批：断网存在平板上、网通后补发的单，单头加一行「断网补单 · 平板 12:03 下的」。

import { KITCHEN_CHANGE_LABELS, KITCHEN_REPRINT_TITLES, type KitchenChangeKind, type KitchenPrintReason } from '@shared/kitchen-print';
import { columnsOf, EscPos, textWidth } from './escpos';
import { slipStamp, wrapByWidth } from './slips';

export interface KitchenTicketLine {
  name: string;
  quantity: number;
  note: string;
  urgent: boolean;
  hold: boolean;
  takeaway: boolean;
  /** 套餐跟着这一张出的几样（不在别的档口单独出的） */
  parts: { name: string; quantity: number }[];
  /** 套餐里在这个档口单独出的一样：写是哪个套餐的 */
  comboOf?: string;
}

export interface KitchenTicketDoc {
  /** 单头大字：档口名（区域单是区域名） */
  stationName: string;
  /** 单头小字：哪一种单（第 1 批的独立档口是「厨房单」） */
  title: string;
  /** 退菜、加急、起菜的小单（第 2 批，ZB17）：为什么出、原因（退菜写退菜原因） */
  change?: { kind: KitchenChangeKind; note: string };
  where: string;
  guest: string | null;
  orderNo: string;
  orderedAt: Date;
  postedBy: string;
  orderNote: string;
  /** 断网时存在平板上、网通后补发的单（餐厅第 3b 批）：平板上点下单的那一刻；当场下的为 null */
  offlineAt?: Date | null;
  reason: KitchenPrintReason;
  lines: KitchenTicketLine[];
}

export interface KitchenSlipMeta {
  instanceLabel: string;
  production: boolean;
  timeZone: string;
  paperWidth?: 58 | 80;
}

/** 送到哪（与厨房屏的 whereOf 同一个说法）：桌号、房号、手牌号 */
export function kitchenWhere(x: { tableName: string | null; tagCode: string | null; deliverRoom: string; deliverTo: string }): string {
  if (x.tableName !== null) return `桌 ${x.tableName}`;
  if (x.deliverRoom) return `房 ${x.deliverRoom}`;
  if (x.tagCode) return `手牌 ${x.tagCode}`;
  if (x.deliverTo) return x.deliverTo.startsWith('客房') ? x.deliverTo : `${x.deliverTo} 桌`;
  return '散客';
}

const time = (at: Date, timeZone: string) => slipStamp(at, timeZone).slice(11);

export function buildKitchenTicket(d: KitchenTicketDoc, meta: KitchenSlipMeta): Buffer {
  const cols = columnsOf(meta.paperWidth);
  const p = new EscPos().init();
  const text = (s: string, indent = 0) => {
    for (const l of wrapByWidth(s, cols - indent)) p.line(`${' '.repeat(indent)}${l}`);
  };
  // 抬头：档口名大字居中；补打的写为什么补
  p.align(1).bold(true).size(2, 2);
  for (const l of wrapByWidth(d.stationName, Math.floor(cols / 2))) p.line(l);
  p.size(1, 1);
  const spaced = [...d.title].join(' ');
  if (d.change) p.size(2, 1).line(`【${spaced}】`).size(1, 1);
  // 第 1 批的独立档口单补打时只写为什么补（同第 1 批）；第 2 批的几种单补打时也写是哪一种
  else if (d.reason === 'first' || d.title !== '厨房单') p.bold(false).line(spaced).bold(true);
  if (d.reason !== 'first') p.line(`【${KITCHEN_REPRINT_TITLES[d.reason]}】`);
  // 断网补单：客人早就点了，厨房先看到这一句（断网期间可能已经按手写单做了，对一下）
  if (d.offlineAt) p.line(`【断网补单 · 平板 ${time(d.offlineAt, meta.timeZone)} 下的】`);
  p.bold(false);
  if (!meta.production) p.bold(true).line(`【${meta.instanceLabel} · 不是正式服】`).bold(false);
  p.align(0);
  // 送到哪：大字
  p.bold(true).size(2, 2);
  for (const l of wrapByWidth(d.where, Math.floor(cols / 2))) p.line(l);
  p.size(1, 1).bold(false);
  if (d.guest) text(d.guest);
  text(`单号 ${d.orderNo}`);
  text(`下单 ${time(d.orderedAt, meta.timeZone)} · ${d.postedBy}`);
  p.rule(cols, '-');
  if (d.change) {
    p.bold(true);
    text(d.change.kind === 'void' ? '下面这几样退了，不用做了' : d.change.kind === 'urgent' ? '下面这几样加急，先做' : '下面这几样起菜，可以做了');
    if (d.change.note) text(`${KITCHEN_CHANGE_LABELS[d.change.kind]}原因：${d.change.note}`);
    p.bold(false);
  }
  for (const l of d.lines) {
    const qty = `×${l.quantity}`;
    const name = `${l.urgent ? '【加急】' : ''}${l.comboOf ? `（${l.comboOf}）` : ''}${l.name}`;
    // 菜名与份数：倍高加粗，份数靠右；放不下时菜名折行、份数单独一行靠右
    p.bold(true).size(1, 2);
    if (textWidth(name) + 1 + textWidth(qty) <= cols) p.pair(name, qty, cols);
    else {
      for (const w of wrapByWidth(name, cols)) p.line(w);
      p.line(`${' '.repeat(Math.max(0, cols - textWidth(qty)))}${qty}`);
    }
    p.size(1, 1).bold(false);
    if (l.note) text(l.note, 2);
    const marks = [l.hold ? '【等叫：服务员起菜后再做】' : '', l.takeaway ? '【打包】' : ''].filter(Boolean).join(' ');
    if (marks) {
      p.bold(true);
      text(marks, 2);
      p.bold(false);
    }
    if (l.parts.length) text(`含：${l.parts.map((x) => `${x.name} ×${x.quantity}`).join('、')}`, 2);
  }
  p.rule(cols, '-');
  if (d.orderNote) {
    p.bold(true);
    text(`整单备注：${d.orderNote}`);
    p.bold(false);
  }
  const portions = d.lines.reduce((s, l) => s + l.quantity, 0);
  p.align(1).line(`共 ${d.lines.length} 道 ${portions} 份`).align(0);
  return p.bytes();
}

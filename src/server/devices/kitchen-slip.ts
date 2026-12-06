// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房单的 ESC/POS 版式。
// 一张单一个档口、一次下单：档口名（大字）、送到哪（大字）、单号与下单时间、一道道菜（份数大字，加急、等叫、打包写明，套餐写含什么）、整单备注。
// 补打的单头写为什么补（缺纸前后可能重复、上一次可能没打完、人点的补打）；末尾的走纸、切纸与「打印机恢复后补打」在发送时补上（finishSlip）。

import { KITCHEN_REPRINT_TITLES, type KitchenPrintReason } from '@shared/kitchen-print';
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
  stationName: string;
  where: string;
  guest: string | null;
  orderNo: string;
  orderedAt: Date;
  postedBy: string;
  orderNote: string;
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
  if (d.reason === 'first') p.bold(false).line('厨 房 单');
  else p.line(`【${KITCHEN_REPRINT_TITLES[d.reason]}】`).bold(false);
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

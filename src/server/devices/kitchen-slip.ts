// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房单的 ESC/POS 版式。
// 一张单一个档口、一次下单：档口名（大字）、送到哪（大字）、单号与下单时间、一道道菜（份数大字，加急、等叫、打包写明，套餐写含什么）、整单备注。
// 补打的单头写为什么补（缺纸前后可能重复、上一次可能没打完、人点的补打）；末尾的走纸、切纸与「打印机恢复后补打」在发送时补上（finishSlip）。
// 第 2 批：单头小字写哪一种单（厨房单 / 总单 / 分单 / 传菜单 / 区域单 / 退菜单 / 加急单 / 起菜单）；小单（退菜、加急、起菜）单头加粗，写原因。
// 第 3b 批：断网存在平板上、网通后补发的单，单头加一行「断网补单 · 平板 12:03 下的」。

import { renderKitchenSlipV2 } from './kitchen-slip-raster';
import { renderReceipt } from './print-raster';
import { clockTextOf } from '@shared/business-date';
import { pickupLabel } from '@shared/dining-meals';
import { KITCHEN_CHANGE_LABELS, KITCHEN_REPRINT_TITLES, type KitchenChangeKind, type KitchenPrintReason } from '@shared/kitchen-print';

/** 小单第一行：这几样怎么了（催单：厨房屏停用时服务员催的，SM22） */
const CHANGE_LEADS: Record<KitchenChangeKind, string> = {
  void: '下面这几样退了，不用做了',
  urgent: '下面这几样加急，先做',
  fire: '下面这几样起菜，可以做了',
  rush: '下面这几样客人在催，请尽快出',
};
import { copyLineName, copyLineNote } from '@shared/dish-print-stations';
import { formatYuan } from '@shared/money';
import { columnsOf, EscPos, textWidth } from './escpos';
import { wrapByWidth } from './slips';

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
  /** 同时出单档口的那一行（店主 2026-12-14，docs/DINING_BUFFET_ROOM.md 第 5.4 节）：这边做什么（菜名后面写）、主档口（下面一行小字） */
  copy?: { task: string; main: string };
  /**
   * 水吧赠饮（WG3；升级前的首杯赠）：这一行的原价与实收（分）。出品单上菜名前标【赠】、下面写「原价 · 实收」
   * （店主 2026-12-14 验收：水吧出品单缺【赠】、原价和实收）；没赠的不带
   */
  gift?: { amount: number; finalAmount: number };
}

export interface KitchenTicketDoc {
  /** 单头大字：档口名（区域单是区域名） */
  stationName: string;
  /** 单头小字：哪一种单（第 1 批的独立档口是「厨房单」） */
  title: string;
  /** 退菜、加急、起菜的小单（第 2 批，ZB17）：为什么出、原因（退菜写退菜原因） */
  change?: { kind: KitchenChangeKind; note: string };
  /** 变更小单的发起时刻（用于 V2 样式与原单时刻对照；未传时回退 printedAt / orderedAt） */
  changedAt?: Date | null;
  where: string;
  pickupNo?: number;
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
  touchill?: boolean;
  layout?: import('@shared/print-design').PrintLayout;
  /** 本次排单打印的时刻（按门店时区显示补打/变更时刻与延迟分钟） */
  printedAt?: Date;
  /** 显式要求回退原生 ESC/POS 文本版式（测试与诊断用） */
  plainText?: boolean;
}

/** 送到哪（与厨房屏的 whereOf 同一个说法）：桌号、房号、手牌号 */
export function kitchenWhere(x: { tableName: string | null; tagCode: string | null; deliverRoom: string; deliverTo: string }): string {
  if (x.tableName !== null) return `桌 ${x.tableName}`;
  if (x.deliverRoom) return `房 ${x.deliverRoom}`;
  // 刷手牌、又写了送到哪张桌的（平板刷手牌下单、小程序扫桌码）：桌号和手牌都写，后厨知道端到哪（店主 2026-12-15「平板系统点餐要保证厨房档口能出单」）
  if (x.tagCode && x.deliverTo) return `${x.deliverTo.startsWith('客房') ? x.deliverTo : `${x.deliverTo} 桌`} · 手牌 ${x.tagCode}`;
  if (x.tagCode) return `手牌 ${x.tagCode}`;
  if (x.deliverTo) return x.deliverTo.startsWith('客房') ? x.deliverTo : `${x.deliverTo} 桌`;
  return '散客';
}

/** 构造「标签与票据」自定义版面所需的 80mm 票据字段（同时提供细粒度 fields/rows 与旧版兼容区块） */
function buildKitchenDesignFields(d: KitchenTicketDoc, meta: KitchenSlipMeta): import('@shared/print-design').PaperData {
  const isBar = !d.change && ['厨房单', '总单', '分单'].includes(d.title) && /水吧|果吧/.test(d.stationName);
  const station = d.stationName + (d.title === '厨房单' ? '' : ' · ' + d.title);
  const clock = clockTextOf(d.orderedAt, meta.timeZone);
  const changedClock = d.changedAt ? clockTextOf(d.changedAt, meta.timeZone) : clock;
  const destination = isBar && d.pickupNo != null && /水吧/.test(d.stationName) && !/^(桌 |房 |客房)/.test(d.where) ? '取餐 ' + pickupLabel(d.pickupNo) : d.where;
  const noticeParts = [
    d.reason !== 'first' ? KITCHEN_REPRINT_TITLES[d.reason] : '',
    d.offlineAt ? `断网补单 · 平板 ${clockTextOf(d.offlineAt, meta.timeZone)} 下的` : '',
    meta.production ? '' : `${meta.instanceLabel} · 不是正式服`,
  ].filter(Boolean);

  const metaRows = [
    station,
    d.reason !== 'first' ? '【' + KITCHEN_REPRINT_TITLES[d.reason] + '】' : '',
    d.offlineAt ? '【断网补单 · 平板 ' + clockTextOf(d.offlineAt, meta.timeZone) + ' 下的】' : '',
    meta.production ? '' : '【' + meta.instanceLabel + ' · 不是正式服】',
    destination + '\t' + clock,
    destination !== d.where ? d.where : '',
    d.guest ?? '',
    d.change ? CHANGE_LEADS[d.change.kind] : '',
    d.change?.note ? `${KITCHEN_CHANGE_LABELS[d.change.kind]}原因：${d.change.note}` : '',
  ].filter(Boolean);

  const items: string[] = [];
  const rows: Array<Record<string, string | string[]>> = [];
  for (const l of d.lines) {
    const qty = d.change?.kind === 'void' ? `-${l.quantity}` : `×${l.quantity}`;
    const baseName = `${isBar ? '□  ' : ''}${l.comboOf ? `（${l.comboOf}）` : ''}${l.copy ? copyLineName(l.name, l.copy.task) : l.name}`;
    const fullName = `${isBar ? '□  ' : ''}${l.gift ? '【赠】' : ''}${l.urgent ? '【加急】' : ''}${l.comboOf ? `（${l.comboOf}）` : ''}${l.copy ? copyLineName(l.name, l.copy.task) : l.name}`;
    const gift = l.gift ? `原价 ${formatYuan(l.gift.amount)} · 实收 ${formatYuan(l.gift.finalAmount)}` : '';
    const copyNote = l.copy ? copyLineNote(l.copy.main) : '';
    const flags = [
      l.gift ? '【赠】' : '',
      l.urgent ? '【加急】' : '',
      l.hold ? '【等叫：服务员起菜后再做】' : '',
      l.takeaway ? '【打包】' : '',
      copyNote,
      gift,
      l.parts.length ? '含：' + l.parts.map((x) => `${x.name} ×${x.quantity}`).join('、') : '',
    ].filter(Boolean);
    const marks = [l.hold ? '【等叫：服务员起菜后再做】' : '', l.takeaway ? '【打包】' : ''].filter(Boolean).join(' ');
    const parts = l.parts.length ? '含：' + l.parts.map((x) => `${x.name} ×${x.quantity}`).join('、') : '';
    items.push(...[fullName + '\t' + qty, l.note ? `备注：${l.note}` : '', copyNote, gift, marks, parts].filter(Boolean));
    rows.push({
      item_name: `${baseName}\t${qty}`,
      item_note: l.note.trim(),
      item_flags: flags.join(' '),
    });
  }

  const portions = d.lines.reduce((s, l) => s + l.quantity, 0);
  const total = isBar ? `共 ${portions} ${/果吧/.test(d.stationName) ? '份' : '杯'}` : `共 ${d.lines.length} 道 ${portions} 份`;
  // 店主 2026-12-31：整单备注统一只显示在最下面一行说明
  const summary = [`${d.orderNo}\t${total}`, `下单 ${clock} · ${d.postedBy}`, d.orderNote ? `整单备注：${d.orderNote}` : ''].filter(Boolean);

  return {
    notice: noticeParts.length ? `【${noticeParts.join(' · ')}】` : undefined,
    fields: {
      station,
      pickup_no: destination,
      where: d.where,
      guest: d.guest ?? '',
      ordered_at: clock,
      changed_at: changedClock,
      posted_by: d.postedBy,
      order_no: d.orderNo,
      change_note: d.change ? [CHANGE_LEADS[d.change.kind], d.change.note].filter(Boolean).join(' · ') : '',
      order_note: d.orderNote.trim(),
      total_count: total,
    },
    rows,
    meta: metaRows,
    items,
    summary,
  };
}

export function buildKitchenTicket(d: KitchenTicketDoc, meta: KitchenSlipMeta): Buffer {
  const branded = meta.touchill && meta.paperWidth !== 58 && !d.change && ['厨房单', '总单', '分单'].includes(d.title) && /水吧|果吧/.test(d.stationName);
  // 门店在「标签与票据」发布了对应自定义版面时优先走自定义光栅版（水吧 / 果吧 / 后厨出品单 / 后厨变更单），超长自动平滑回退。
  if (meta.layout && meta.paperWidth !== 58 && !meta.plainText) {
    const image = renderReceipt(meta.layout, buildKitchenDesignFields(d, meta));
    if (image) return image.bytes();
  }
  // 汤崎 80mm 高定版 V2：覆盖全部 5 类厨房与水吧/果吧单据。
  if (meta.touchill && meta.paperWidth !== 58 && !meta.plainText) {
    const v2 = renderKitchenSlipV2(d, meta);
    if (v2) return v2.bytes();
  }
  const cols = columnsOf(meta.paperWidth);
  const p = new EscPos().init();
  const text = (s: string, indent = 0) => {
    for (const l of wrapByWidth(s, cols - indent)) p.line(`${' '.repeat(indent)}${l}`);
  };
  if (branded) {
    const badge = ' 制作单 ';
    const station = d.stationName + (d.title === '厨房单' ? '' : ' · ' + d.title);
    p.bold(true).reverse(true).text(badge).reverse(false);
    const gap = cols - textWidth(badge) - textWidth(station);
    if (gap > 0) p.line(' '.repeat(gap) + station);
    else {
      p.newline();
      text(station);
    }
    if (d.reason !== 'first') text('【' + KITCHEN_REPRINT_TITLES[d.reason] + '】');
    if (d.offlineAt) text('【断网补单 · 平板 ' + clockTextOf(d.offlineAt, meta.timeZone) + ' 下的】');
    if (!meta.production) text('【' + meta.instanceLabel + ' · 不是正式服】');
    const clock = clockTextOf(d.orderedAt, meta.timeZone);
    const half = Math.floor(cols / 2);
    const destination = d.pickupNo != null && /水吧/.test(d.stationName) && !/^(桌 |房 |客房)/.test(d.where) ? '取餐 ' + pickupLabel(d.pickupNo) : d.where;
    p.size(2, 2);
    if (textWidth(destination) + clock.length < half) p.pair(destination, clock, half);
    else {
      for (const row of wrapByWidth(destination, half)) p.line(row);
      p.align(2).line(clock).align(0);
    }
    p.size(1, 1).bold(false);
    if (destination !== d.where) text(d.where);
    if (d.guest) text(d.guest);
    p.rule(cols, '=');
  } else {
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
    if (d.offlineAt) p.line(`【断网补单 · 平板 ${clockTextOf(d.offlineAt, meta.timeZone)} 下的】`);
    p.bold(false);
    if (!meta.production) p.bold(true).line(`【${meta.instanceLabel} · 不是正式服】`).bold(false);
    p.align(0);
    // 送到哪：大字
    p.bold(true).size(2, 2);
    for (const l of wrapByWidth(d.where, Math.floor(cols / 2))) p.line(l);
    p.size(1, 1).bold(false);
    if (d.guest) text(d.guest);
    text(`单号 ${d.orderNo}`);
    text(`下单 ${clockTextOf(d.orderedAt, meta.timeZone)} · ${d.postedBy}`);
    p.rule(cols, '-');
  }
  if (d.change) {
    p.bold(true);
    text(CHANGE_LEADS[d.change.kind]);
    if (d.change.note) {
      p.size(1, 2);
      text(`${KITCHEN_CHANGE_LABELS[d.change.kind]}原因：${d.change.note}`);
      p.size(1, 1);
    }
    p.bold(false);
  }
  for (const l of d.lines) {
    const qty = `×${l.quantity}`;
    if (branded && l !== d.lines[0]) p.rule(cols, '-');
    const name = `${branded ? '□  ' : ''}${l.gift ? '【赠】' : ''}${l.urgent ? '【加急】' : ''}${l.comboOf ? `（${l.comboOf}）` : ''}${l.copy ? copyLineName(l.name, l.copy.task) : l.name}`;
    const gift = l.gift ? `原价 ${formatYuan(l.gift.amount)} · 实收 ${formatYuan(l.gift.finalAmount)}` : '';
    const copyNote = l.copy ? copyLineNote(l.copy.main) : '';
    // 菜名与份数：倍高加粗，份数靠右；放不下时菜名折行、份数单独一行靠右
    p.bold(true).size(1, 2);
    if (textWidth(name) + 1 + textWidth(qty) <= cols) p.pair(name, qty, cols);
    else {
      for (const w of wrapByWidth(name, cols)) p.line(w);
      p.line(`${' '.repeat(Math.max(0, cols - textWidth(qty)))}${qty}`);
    }
    p.size(1, 1).bold(false);
    if (copyNote) text(copyNote, branded ? 4 : 2);
    if (gift) text(gift, branded ? 4 : 2);
    if (l.note) {
      // 后厨单品备注（如「不加辣椒」）：倍高加粗醒目展示，便于厨师一眼辨识忌口（店主 2026-12-30）
      p.bold(true).size(1, 2);
      text(l.note, branded ? 4 : 2);
      p.size(1, 1).bold(false);
    }
    const marks = [l.hold ? '【等叫：服务员起菜后再做】' : '', l.takeaway ? '【打包】' : ''].filter(Boolean).join(' ');
    if (marks) {
      p.bold(true);
      text(marks, 2);
      p.bold(false);
    }
    if (l.parts.length) text(`含：${l.parts.map((x) => `${x.name} ×${x.quantity}`).join('、')}`, 2);
  }
  p.rule(cols, '-');
  const portions = d.lines.reduce((s, l) => s + l.quantity, 0);
  if (branded) {
    const total = '共 ' + portions + (/果吧/.test(d.stationName) ? ' 份' : ' 杯');
    if (textWidth(d.orderNo) + textWidth(total) < cols) p.bold(true).pair(d.orderNo, total, cols).bold(false);
    else {
      text(d.orderNo);
      p.bold(true).line(total).bold(false);
    }
    p.rule(cols, '-');
    text('下单 ' + clockTextOf(d.orderedAt, meta.timeZone) + ' · ' + d.postedBy);
  } else p.align(1).line(`共 ${d.lines.length} 道 ${portions} 份`).align(0);
  // 店主 2026-12-31：整单备注只显示在最下面一行说明（不再重复印到每道菜下）
  if (d.orderNote) {
    p.bold(true).size(1, 2);
    text(`整单备注：${d.orderNote}`);
    p.size(1, 1).bold(false);
  }
  return p.bytes();
}

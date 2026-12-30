// 前厅收银与康美 / 包房 80mm 票据的「标签与票据」自定义版式读取与字段组装：
// · 门店未发布自定义版式时（layout === null），前端打印页照常使用内置汤崎极简高定排版；
// · 门店在「Design → 标签与票据」发布自定义版式后，打印页自动按已发布版式绘制，超出高度上限或绘制异常时静默回退内置版式。

import { useQuery } from '@tanstack/react-query';
import { clockTextOf, stampTextOf } from '@shared/business-date';
import { PRICE_TIER_LABELS } from '@shared/catalog';
import { CHECKOUT_METHOD_LABELS, type CheckoutMethod, type CheckoutPreview, type RefundDetail, type ShiftRecord, type ShiftSummary } from '@shared/checkout';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { prebillLineView, prebillTicketView } from '@shared/print';
import type { PaperData, PrintLayout, PrintType } from '@shared/print-design';
import { rectangles } from '@shared/print-painter';
import { previewPayable } from '@shared/checkout-payable';
import type { RoomOpenPrintRoom, RoomOvernightPrintData, RoomUsagePrintData, RoomWaitPrintData } from '@shared/room-print';
import { serviceFeeText } from '@shared/table-charges';
import { CALL_TYPE_LABELS } from '@shared/technicians';
import { ticketExtraLines, ticketPassSuffix } from '@shared/ticket-pick';
import { api } from '../../lib/api';

const MAX_CUSTOM_HEIGHT_DOTS = 12_000;
const pad2 = (n: number) => String(n).padStart(2, '0');

export function usePublishedPrintDesign(type: PrintType, enabled = true): { layout: PrintLayout | null; loaded: boolean } {
  const q = useQuery({
    queryKey: ['print', 'design', type],
    queryFn: () => api.get<{ layout: PrintLayout | null }>(`/api/print/design/${type}`).catch(() => ({ layout: null })),
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  return { layout: q.data?.layout ?? null, loaded: !enabled || !q.isPending };
}

export function canRenderCustomLayout(layout: PrintLayout | null, values: PaperData): layout is PrintLayout {
  return !!layout && rectangles(layout, values).height < MAX_CUSTOM_HEIGHT_DOTS;
}

function instanceLines(instance?: string): string[] {
  if (!instance || instance === 'prod') return [];
  return [instance === 'demo' ? '【演示服 · 非正式单据】' : '【测试服 · 非正式单据】'];
}

export function prebillDesignFields(d: CheckoutPreview, opts: { storeName: string; staffName: string; tz: string; instance?: string }): PaperData {
  const pay = previewPayable(d);
  const noTicket = d.visits.some((v) => v.needsTicket);
  const dealCovered = d.visits.reduce((s, v) => s + (v.deal?.coveredTotal ?? 0), 0);
  const due = noTicket ? pay.payable + pay.roundOff : pay.payable;

  const items: string[] = [];
  for (const v of d.visits) {
    items.push(`手牌 ${v.tagCode}\t${v.memberName ? `会员 ${v.memberName}` : v.guestLabel || '散客'}`);
    for (const l of v.lines) {
      const view = prebillLineView(l);
      items.push(`${view.mark ?? ''}${l.name} ×${l.quantity}\t${formatYuan(view.amount)}`);
    }
    if (v.ticket) {
      const tv = prebillTicketView(v.ticket);
      items.push(`${tv.mark ?? ''}门票 · ${v.ticket.name}${ticketPassSuffix(v.ticket)}\t${formatYuan(tv.amount)}`);
    } else {
      items.push('门票（结账时选）\t—');
    }
    for (const e of ticketExtraLines(v.ticket)) items.push(`${e.name}\t${formatYuan(e.amount)}`);
    if (v.deal) items.push(`团队套餐\t${formatYuan(v.deal.price)}`);
    if (v.deal && v.deal.shortfall > 0) items.push(`团队套餐保底差额\t${formatYuan(v.deal.shortfall)}`);
  }

  const summary: string[] = [`消费合计\t${formatYuan(d.totalAmount)}`];
  if (dealCovered > 0) summary.push(`团队套餐抵扣\t-${formatYuan(dealCovered)}`);
  if (pay.lineDiscount - dealCovered > 0) summary.push(`单项打折\t-${formatYuan(pay.lineDiscount - dealCovered)}`);
  if (pay.groupBuy > 0) summary.push(`团购券\t-${formatYuan(pay.groupBuy)}`);
  if (pay.adjustment > 0) summary.push(`整单调整\t-${formatYuan(pay.adjustment)}`);
  if (pay.memberDiscount > 0) summary.push(`会员折扣\t-${formatYuan(pay.memberDiscount)}`);
  if (pay.serviceFee > 0) summary.push(`${serviceFeeText(d.serviceFeeBp ?? 0)}\t${formatYuan(pay.serviceFee)}`);
  if (!noTicket && pay.roundOff > 0) summary.push(`自动抹零\t-${formatYuan(pay.roundOff)}`);
  summary.push(`预估应付\t${formatYuan(due)}`);

  return {
    brand: opts.storeName,
    meta: [...instanceLines(opts.instance), `手牌 ${d.visits.map((v) => v.tagCode).join('、')}\t共 ${d.visits.length} 张`, `计价时刻\t${stampTextOf(d.pricedAt, opts.tz)}`, `收银\t${opts.staffName}`],
    items,
    summary,
    footer: '预结单 · 不是结账单，未收款',
  };
}

export function refundDesignFields(d: RefundDetail, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const target = [...d.tagCodes, ...d.tableNames].join('、');
  return {
    brand: opts.storeName,
    meta: [
      ...instanceLines(opts.instance),
      ...(d.status === 'voided' ? ['【已作废 · 本单不算】'] : []),
      `退款单号\t${d.refundNo}`,
      `原结账单\t${d.checkoutNo}`,
      ...(target ? [`${d.tableNames.length ? '桌台' : '手牌'}\t${target}`] : []),
      `退款时间\t${stampTextOf(d.createdAt, opts.tz)}`,
      `经办\t${d.operatorName}`,
    ],
    items: d.items.map((i) => `${i.name}${i.quantity > 0 ? ` ×${i.quantity}` : '（只退钱）'}\t${formatYuan(i.amount)}`),
    summary: [`退款合计\t-${formatYuan(d.amount)}`],
    payments: [...d.payments.map((p) => `${PAYMENT_METHOD_LABELS[p.method]}\t${formatYuan(p.amount)}`), ...(d.reason ? [`原因：${d.reason}`] : [])],
    footer: '客人签字 / 经办签字',
  };
}

export function shiftDesignFields(s: ShiftRecord, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const sum = s.summary as ShiftSummary;
  const closed = s.status === 'closed';
  const expectedCash = s.expectedCash ?? sum.cash.expected;
  const diff = closed && s.countedCash !== null && s.expectedCash !== null ? s.countedCash - s.expectedCash : null;

  const items: string[] = [
    `备用金\t${formatYuan(s.openingCash)}`,
    `前台结账 ${sum.checkouts.count} 张\t${formatYuan(sum.checkouts.total)}`,
    ...sum.checkoutByMethod.map((m) => `  ${CHECKOUT_METHOD_LABELS[m.method as CheckoutMethod] ?? m.method} ${m.count}笔\t${formatYuan(m.amount)}`),
    `会员充值 ${sum.recharges.count} 笔\t${formatYuan(sum.recharges.paid)}`,
    `储值消费 ${sum.walletConsumes.count} 笔\t${formatYuan(sum.walletConsumes.total)}`,
  ];

  const summary: string[] = [`应有现金\t${formatYuan(expectedCash)}`];
  if (closed && s.countedCash !== null) {
    summary.push(`实点现金\t${formatYuan(s.countedCash)}`);
    summary.push(`核对结论\t${diff === 0 ? '账实相符' : diff! > 0 ? `长款 +${formatYuan(diff!)}` : `短款 -${formatYuan(-diff!)}`}`);
  }
  if (s.note) summary.push(`备注：${s.note}`);

  return {
    brand: opts.storeName,
    meta: [
      ...instanceLines(opts.instance),
      `班次\t${s.shiftNo}`,
      `营业日\t${s.businessDate}`,
      s.drawerName ? `钱箱\t${s.drawerName}` : `交班人\t${s.staffName}`,
      `开班\t${stampTextOf(s.startedAt, opts.tz)}`,
      `交班\t${s.endedAt ? stampTextOf(s.endedAt, opts.tz) : '当班中（预览）'}`,
    ],
    items,
    summary,
    footer: '交班人签字 / 接班人签字',
  };
}

export function roomOpenDesignFields(room: RoomOpenPrintRoom, opts: { storeName: string; tz: string; hidePrice: boolean; instance?: string }): PaperData {
  const showPrice = !opts.hidePrice && room.totalAmount !== null;
  const items: string[] = [];
  for (const g of room.guests) {
    const tags = [g.overnight ? '过夜' : '', g.vip ? 'VIP' : g.priorityProtected ? '优先保护' : ''].filter(Boolean).join('/');
    items.push(`手牌 ${g.tagCode}${tags ? ` [${tags}]` : ''}\t${g.guestName || '在店客人'}`);
    for (const s of g.sessions) {
      const tier = s.tier && s.tier !== 'standard' ? `（${PRICE_TIER_LABELS[s.tier]}）` : '';
      items.push(`${s.itemName}${tier} ×${s.clocks}\t${showPrice && s.amount !== null ? formatYuan(s.amount) : CALL_TYPE_LABELS[s.callType]}`);
      items.push(`技师 ${s.techNo}${s.techName ? ` ${s.techName}` : ''}\t${s.needsTagCheck ? '待核牌计时' : s.status === 'serving' ? '服务中' : '待上钟'}`);
    }
    if (g.pending) {
      const tier = g.pending.tier && g.pending.tier !== 'standard' ? `（${PRICE_TIER_LABELS[g.pending.tier]}）` : '';
      items.push(`${g.pending.itemName}${tier} ×${g.pending.quantity}\t候排待派`);
    }
    if (g.sessions.length === 0 && !g.pending) {
      items.push(g.kind === 'rest' ? '休息大厅床位休息' : g.kind === 'room' ? '只开房（暂未安排项目）' : '已登记进房');
    }
  }
  const notes = room.guests.filter((g) => g.note.trim()).map((g) => (room.guests.length > 1 ? `手牌 ${g.tagCode}：${g.note.trim()}` : g.note.trim()));
  const summary: string[] = [];
  if (showPrice) summary.push(`项目挂账参考合计\t${formatYuan(room.totalAmount!)}`);
  for (const n of notes) summary.push(`备注：${n}`);
  if (summary.length === 0) summary.push(`共 ${room.guests.length} 位客人`);

  return {
    brand: opts.storeName,
    meta: [
      ...instanceLines(opts.instance),
      `房间号 ${room.code}\t开房 ${clockTextOf(room.openedAt, opts.tz)}`,
      [room.floor ? `${room.floor}F` : '', room.categoryName, `${room.guests.length} 位`].filter(Boolean).join(' · '),
      `开单员\t${room.sellerText}`,
    ],
    items,
    summary,
    footer: `领位核对 · ${room.docNo}`,
  };
}

export function roomUsageDesignFields(d: RoomUsagePrintData, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const roomTypeLabel = d.categoryName.trim() || d.businessType.trim() || '包房';
  const items: string[] = [];
  if (d.plannedEnd) items.push(`预计截止\t${stampTextOf(d.plannedEnd, opts.tz)}`);
  items.push(`开单经办\t${d.operatorName}`);
  if (d.note.trim()) items.push(`备注：${d.note.trim()}`);
  return {
    brand: opts.storeName,
    meta: [
      ...instanceLines(opts.instance),
      `房间号 ${d.roomCode}\t主账手牌 ${d.tagCode}`,
      [d.floor ? `${d.floor}F` : '', roomTypeLabel, `${d.guestsCount} 人`].filter(Boolean).join(' · '),
      `开房时刻 ${clockTextOf(d.openedAt, opts.tz)}${d.feeLabel ? `\t标准 ${d.feeLabel}` : ''}`,
    ],
    items,
    footer: `客人开房确认 · ${d.docNo}`,
  };
}

export function roomWaitDesignFields(d: RoomWaitPrintData, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const tierText = d.tier && d.tier !== 'standard' ? PRICE_TIER_LABELS[d.tier] : null;
  const priorityLabel = d.vip ? 'VIP 2:1 优先' : d.priorityProtected ? '优先保护（满 20 分钟）' : '普通队列';
  return {
    brand: opts.storeName,
    meta: [
      ...instanceLines(opts.instance),
      `当前排位 第 ${pad2(d.position)} 位\t手牌 ${d.tagCode}`,
      `${d.targetCategoryName} · 队列共 ${d.queueTotal} 位`,
      `取号 ${clockTextOf(d.createdAt, opts.tz)}\t编号 ${d.waitNo}`,
    ],
    items: [`目标房型\t${d.targetCategoryName}`, `意向项目\t${d.itemName}${tierText ? `（${tierText}）` : ''}`, `排队队列\t${priorityLabel}`],
    footer: `房间空出自动留房 · 经办 ${d.createdByName}`,
  };
}

export function roomWaitHeldDesignFields(d: RoomWaitPrintData, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const tierText = d.tier && d.tier !== 'standard' ? PRICE_TIER_LABELS[d.tier] : null;
  return {
    brand: opts.storeName,
    meta: [
      ...instanceLines(opts.instance),
      `已留房间 ${d.heldRoom?.code ?? '已留房'}\t手牌 ${d.tagCode}`,
      [d.heldRoom?.floor ? `${d.heldRoom.floor}F` : '', d.heldRoom?.categoryName ?? d.targetCategoryName, '仅限本手牌'].filter(Boolean).join(' · '),
      `取号 ${clockTextOf(d.createdAt, opts.tz)}${d.heldAt ? `\t留房 ${clockTextOf(d.heldAt, opts.tz)}` : ''}`,
    ],
    items: [`预约项目\t${d.itemName}${tierText ? `（${tierText}）` : ''}`, `已等时长\t${d.waitedMinutes} 分钟`, '请礼宾尽快通知客人并引导进房'],
    footer: `领位员签收 · 排队单 ${d.waitNo}`,
  };
}

export function roomOvernightDesignFields(d: RoomOvernightPrintData, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  return {
    brand: opts.storeName,
    meta: [
      ...instanceLines(opts.instance),
      `过夜房间 ${d.roomCode}\t手牌 ${d.tagCode}`,
      [d.floor ? `${d.floor}F` : '', d.categoryName, `登记 ${d.businessDate}`].filter(Boolean).join(' · '),
      `开房 ${clockTextOf(d.openedAt, opts.tz)}\t开单员 ${d.sellerText}`,
    ],
    items: [`已开项目\t${d.itemSummary}`, '1. 请出示本人有效身份证件核验', '2. 贵重物品请寄存前台保险箱', '3. 离房结账请交还手牌'],
    footer: `客人本人签字 / 联系手机 · ${d.docNo}`,
  };
}

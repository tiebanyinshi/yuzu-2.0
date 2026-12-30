// 前厅收银与康美 / 包房 80mm 票据的「标签与票据」自定义版式读取与字段组装：
// · 同时输出细粒度 fields / rows（逐条信息独立编辑）与旧版兼容区块（meta / items / summary / payments）；
// · 门店未发布自定义版式时（layout === null），前端打印页照常使用内置汤崎极简高定排版；
// · 门店发布自定义版式后自动按已发布版式绘制，超出高度上限或绘制异常时静默回退内置版式。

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

function instanceNotice(instance?: string): string | undefined {
  if (!instance || instance === 'prod') return undefined;
  return instance === 'demo' ? '【演示服 · 非正式单据】' : '【测试服 · 非正式单据】';
}

function instanceLines(instance?: string): string[] {
  const n = instanceNotice(instance);
  return n ? [n] : [];
}

export function prebillDesignFields(d: CheckoutPreview, opts: { storeName: string; staffName: string; tz: string; instance?: string }): PaperData {
  const pay = previewPayable(d);
  const noTicket = d.visits.some((v) => v.needsTicket);
  const dealCovered = d.visits.reduce((s, v) => s + (v.deal?.coveredTotal ?? 0), 0);
  const due = noTicket ? pay.payable + pay.roundOff : pay.payable;

  const items: string[] = [];
  const rows: Array<Record<string, string | string[]>> = [];
  for (const v of d.visits) {
    items.push(`手牌 ${v.tagCode}\t${v.memberName ? `会员 ${v.memberName}` : v.guestLabel || '散客'}`);
    for (const l of v.lines) {
      const view = prebillLineView(l);
      const label = `${view.mark ?? ''}${l.name} ×${l.quantity}${l.dealCovered ? (l.dealCovered < l.amount ? '（部分套餐内）' : '（套餐内）') : ''}\t${formatYuan(view.amount)}`;
      items.push(label);
      rows.push({ item_name: label, item_detail: view.detail ?? '' });
    }
    if (v.ticket) {
      const tv = prebillTicketView(v.ticket);
      const label = `${tv.mark ?? ''}门票 · ${v.ticket.name}${ticketPassSuffix(v.ticket)}\t${formatYuan(tv.amount)}`;
      items.push(label);
      rows.push({ item_name: label, item_detail: [v.ticket.tierLabel, tv.detail ?? '', tv.note ?? ''].filter(Boolean).join(' · ') });
    } else {
      items.push('门票（结账时选）\t—');
      rows.push({ item_name: '门票（还没选票种）\t—', item_detail: '结账时选票种' });
    }
    for (const e of ticketExtraLines(v.ticket)) {
      items.push(`${e.name}\t${formatYuan(e.amount)}`);
      rows.push({ item_name: `${e.name}\t${formatYuan(e.amount)}`, item_detail: '' });
    }
    if (v.deal) {
      items.push(`团队套餐\t${formatYuan(v.deal.price)}`);
      rows.push({ item_name: `团队套餐（1 份，含服务费）\t${formatYuan(v.deal.price)}`, item_detail: '' });
    }
    if (v.deal && v.deal.shortfall > 0) {
      items.push(`团队套餐保底差额\t${formatYuan(v.deal.shortfall)}`);
      rows.push({ item_name: `团队套餐保底差额\t${formatYuan(v.deal.shortfall)}`, item_detail: '' });
    }
  }

  const discountLines: string[] = [];
  if (dealCovered > 0) discountLines.push(`团队套餐抵扣\t-${formatYuan(dealCovered)}`);
  if (pay.lineDiscount - dealCovered > 0) discountLines.push(`单项打折\t-${formatYuan(pay.lineDiscount - dealCovered)}`);
  if (pay.groupBuy > 0) discountLines.push(`团购券\t-${formatYuan(pay.groupBuy)}`);
  if (pay.adjustment > 0) discountLines.push(`整单调整\t-${formatYuan(pay.adjustment)}`);
  if (pay.memberDiscount > 0) discountLines.push(`会员折扣\t-${formatYuan(pay.memberDiscount)}`);
  if (pay.serviceFee > 0) discountLines.push(`${serviceFeeText(d.serviceFeeBp ?? 0)}\t${formatYuan(pay.serviceFee)}`);
  if (!noTicket && pay.roundOff > 0) discountLines.push(`自动抹零\t-${formatYuan(pay.roundOff)}`);

  const summary: string[] = [`消费合计\t${formatYuan(d.totalAmount)}`, ...discountLines, `预估应付\t${formatYuan(due)}`];
  const guestsSummary = `共 ${d.visits.length} 张手牌 · ${d.visits.map((v) => v.memberName || v.guestLabel || '散客').join('、')}`;

  return {
    brand: opts.storeName,
    notice: instanceNotice(opts.instance),
    fields: {
      tag_codes: d.visits.map((v) => v.tagCode).join('、'),
      guest_count: guestsSummary,
      priced_at: stampTextOf(d.pricedAt, opts.tz),
      operator: opts.staffName,
      total_amount: formatYuan(d.totalAmount),
      discount_lines: discountLines,
      payable_amount: formatYuan(due),
      prebill_notice: '预结单不是结账单，实际金额以结账为准',
    },
    rows,
    meta: [...instanceLines(opts.instance), `手牌 ${d.visits.map((v) => v.tagCode).join('、')}\t共 ${d.visits.length} 张`, `计价时刻\t${stampTextOf(d.pricedAt, opts.tz)}`, `收银\t${opts.staffName}`],
    items,
    summary,
    footer: '预结单 · 不是结账单，未收款',
  };
}

export function refundDesignFields(d: RefundDetail, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const target = [...d.tagCodes, ...d.tableNames].join('、');
  const notice = instanceNotice(opts.instance) ?? (d.status === 'voided' ? '【已作废 · 本单不算】' : undefined);
  return {
    brand: opts.storeName,
    notice,
    fields: {
      refund_no: d.refundNo,
      checkout_no: d.checkoutNo,
      target_code: target,
      refund_time: stampTextOf(d.createdAt, opts.tz),
      operator: d.operatorName,
      refund_total: `-${formatYuan(d.amount)}`,
      refund_payments: d.payments.map((p) => `${PAYMENT_METHOD_LABELS[p.method]}\t${formatYuan(p.amount)}`),
      refund_reason: d.reason,
    },
    rows: d.items.map((i) => ({
      item_name: `${i.name}\t${formatYuan(i.amount)}`,
      item_detail: `${i.category} · ${i.quantity > 0 ? `退 ${i.quantity} 份` : '只退钱、不退份数'}`,
    })),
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

  const checkoutLines = [
    `前台结账 ${sum.checkouts.count} 张\t${formatYuan(sum.checkouts.total)}`,
    ...sum.checkoutByMethod.map((m) => `  ${CHECKOUT_METHOD_LABELS[m.method as CheckoutMethod] ?? m.method} ${m.count}笔\t${formatYuan(m.amount)}`),
  ];
  const rechargeLines = [
    `会员充值 ${sum.recharges.count} 笔\t${formatYuan(sum.recharges.paid)}`,
    ...sum.recharges.byMethod.map((m) => `  ${PAYMENT_METHOD_LABELS[m.method] ?? m.method} ${m.count}笔\t${formatYuan(m.amount)}`),
  ];
  const depositLines = [...(sum.cash.deposit ? [`押金现金净额\t${formatYuan(sum.cash.deposit)}`] : []), ...(sum.cash.countCard ? [`次卡现金净额\t${formatYuan(sum.cash.countCard)}`] : [])];
  const walletLines = [`储值消费 ${sum.walletConsumes.count} 笔\t${formatYuan(sum.walletConsumes.total)}`];

  const items: string[] = [`备用金\t${formatYuan(s.openingCash)}`, ...checkoutLines, ...rechargeLines, ...walletLines];
  const summary: string[] = [`应有现金\t${formatYuan(expectedCash)}`];
  if (closed && s.countedCash !== null) {
    summary.push(`实点现金\t${formatYuan(s.countedCash)}`);
    summary.push(`核对结论\t${diff === 0 ? '账实相符' : diff! > 0 ? `长款 +${formatYuan(diff!)}` : `短款 -${formatYuan(-diff!)}`}`);
  }
  if (s.note) summary.push(`备注：${s.note}`);

  return {
    brand: opts.storeName,
    notice: instanceNotice(opts.instance) ?? (!closed ? '当班中，尚未交班（预览）' : undefined),
    fields: {
      shift_no: s.shiftNo,
      business_date: s.businessDate,
      staff_or_drawer: s.drawerName ?? s.staffName,
      shift_period: `${stampTextOf(s.startedAt, opts.tz)} – ${s.endedAt ? stampTextOf(s.endedAt, opts.tz) : '当班中'}`,
      opening_cash: formatYuan(s.openingCash),
      checkout_summary: checkoutLines,
      recharge_summary: rechargeLines,
      deposit_summary: depositLines,
      wallet_summary: walletLines,
      cash_expected: formatYuan(expectedCash),
      cash_counted: closed && s.countedCash !== null ? formatYuan(s.countedCash) : '',
      cash_diff: diff !== null ? (diff === 0 ? '账实相符' : diff > 0 ? `长款 +${formatYuan(diff)}` : `短款 -${formatYuan(-diff)}`) : '',
      shift_note: s.note ?? '',
    },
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
  const anyOvernight = room.guests.some((g) => g.overnight);
  const items: string[] = [];
  const rows: Array<Record<string, string | string[]>> = [];

  for (const g of room.guests) {
    const tags = [g.overnight ? '过夜' : '', g.vip ? 'VIP' : g.priorityProtected ? '优先保护' : ''].filter(Boolean).join('/');
    const guestLine = `手牌 ${g.tagCode}${g.guestName ? ` · ${g.guestName}` : ''}${tags ? ` [${tags}]` : ''}`;
    items.push(`手牌 ${g.tagCode}${tags ? ` [${tags}]` : ''}\t${g.guestName || '在店客人'}`);
    let emittedGuest = false;
    for (const s of g.sessions) {
      const tier = s.tier && s.tier !== 'standard' ? `（${PRICE_TIER_LABELS[s.tier]}）` : '';
      const status = s.needsTagCheck ? '待核牌计时' : s.status === 'serving' ? '服务中' : s.status === 'done' ? '已下钟' : '待上钟';
      items.push(`${s.itemName}${tier} ×${s.clocks}\t${showPrice && s.amount !== null ? formatYuan(s.amount) : CALL_TYPE_LABELS[s.callType]}`);
      items.push(`技师 ${s.techNo}${s.techName ? ` ${s.techName}` : ''}\t${status}`);
      rows.push({
        item_guest: emittedGuest ? '' : guestLine,
        item_name: `${s.itemName}${tier}\t×${s.clocks}`,
        item_tech: `${CALL_TYPE_LABELS[s.callType]} · 技师 ${s.techNo}${s.techName ? ` ${s.techName}` : ''} · ${status}`,
        item_price: showPrice && s.amount !== null ? formatYuan(s.amount) : '',
      });
      emittedGuest = true;
    }
    if (g.pending) {
      const tier = g.pending.tier && g.pending.tier !== 'standard' ? `（${PRICE_TIER_LABELS[g.pending.tier]}）` : '';
      items.push(`${g.pending.itemName}${tier} ×${g.pending.quantity}\t候排待派`);
      rows.push({
        item_guest: emittedGuest ? '' : guestLine,
        item_name: `${g.pending.itemName}${tier}\t×${g.pending.quantity}`,
        item_tech: '候排待派 · 钟房补排技师后上钟',
        item_price: '',
      });
      emittedGuest = true;
    }
    if (g.sessions.length === 0 && !g.pending) {
      const fallbackText = g.kind === 'rest' ? '休息大厅床位休息' : g.kind === 'room' ? '只开房（暂未安排项目）' : '已登记进房';
      items.push(fallbackText);
      rows.push({
        item_guest: guestLine,
        item_name: fallbackText,
        item_tech: '',
        item_price: '',
      });
    }
  }

  const notes = room.guests.filter((g) => g.note.trim()).map((g) => (room.guests.length > 1 ? `手牌 ${g.tagCode}：${g.note.trim()}` : g.note.trim()));
  const summary: string[] = [];
  if (showPrice) summary.push(`项目挂账参考合计\t${formatYuan(room.totalAmount!)}`);
  for (const n of notes) summary.push(`备注：${n}`);
  if (summary.length === 0) summary.push(`共 ${room.guests.length} 位客人`);

  const roomSpec = [room.floor ? `${room.floor}F` : '', room.categoryName, `${room.guests.length} 位`].filter(Boolean).join(' · ');

  return {
    brand: opts.storeName,
    notice: instanceNotice(opts.instance),
    fields: {
      room_code: room.code,
      room_spec: roomSpec,
      opened_at: clockTextOf(room.openedAt, opts.tz),
      seller: room.sellerText,
      total_amount: showPrice ? formatYuan(room.totalAmount!) : '',
      room_note: notes,
      overnight_tip: anyOvernight ? '本房含过夜客人，请引导签署《留夜确认单》' : '',
      doc_no: `${room.docNo}\t${stampTextOf(room.openedAt, opts.tz)}`,
    },
    rows,
    meta: [...instanceLines(opts.instance), `房间号 ${room.code}\t开房 ${clockTextOf(room.openedAt, opts.tz)}`, roomSpec, `开单员\t${room.sellerText}`],
    items,
    summary,
    footer: '领位 / 房间核对',
  };
}

export function roomUsageDesignFields(d: RoomUsagePrintData, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const roomTypeLabel = d.categoryName.trim() || d.businessType.trim() || '包房';
  const roomSpec = [d.floor ? `${d.floor}F` : '', roomTypeLabel, `${d.guestsCount} 人`].filter(Boolean).join(' · ');
  const items: string[] = [];
  if (d.plannedEnd) items.push(`预计截止\t${stampTextOf(d.plannedEnd, opts.tz)}`);
  items.push(`开单经办\t${d.operatorName}`);
  if (d.note.trim()) items.push(`备注：${d.note.trim()}`);
  return {
    brand: opts.storeName,
    notice: instanceNotice(opts.instance),
    fields: {
      room_code: d.roomCode,
      tag_code: d.tagCode,
      room_spec: roomSpec,
      opened_at: clockTextOf(d.openedAt, opts.tz),
      fee_label: d.feeLabel ?? '',
      planned_end: d.plannedEnd ? stampTextOf(d.plannedEnd, opts.tz) : '',
      operator: d.operatorName,
      room_note: d.note.trim(),
      pricing_plan: d.pricingLabel,
      co_tags: d.coTags.join('、'),
      overtime_hint: d.overtimeHint ?? '',
      doc_no: `${d.docNo}\t${stampTextOf(d.openedAt, opts.tz)}`,
    },
    meta: [...instanceLines(opts.instance), `房间号 ${d.roomCode}\t主账手牌 ${d.tagCode}`, roomSpec, `开房时刻 ${clockTextOf(d.openedAt, opts.tz)}${d.feeLabel ? `\t标准 ${d.feeLabel}` : ''}`],
    items,
    footer: '客人开房确认',
  };
}

export function roomWaitDesignFields(d: RoomWaitPrintData, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const tierText = d.tier && d.tier !== 'standard' ? PRICE_TIER_LABELS[d.tier] : null;
  const priorityLabel = d.vip ? 'VIP 2:1 优先' : d.priorityProtected ? '优先保护（满 20 分钟）' : '普通队列';
  const guestInfo = [d.vip ? 'VIP 优先' : d.priorityProtected ? '优先保护' : '', d.guestName, d.memberGradeLabel].filter(Boolean).join(' · ') || '在店客人';
  return {
    brand: opts.storeName,
    notice: instanceNotice(opts.instance),
    fields: {
      position: `第 ${pad2(d.position)} 位`,
      tag_code: d.tagCode,
      guest_info: guestInfo,
      target_category: d.targetCategoryName,
      queue_total: `队列共 ${d.queueTotal} 位`,
      item_name: `${d.itemName}${tierText ? `（${tierText}）` : ''}`,
      priority_label: priorityLabel,
      created_at: clockTextOf(d.createdAt, opts.tz),
      wait_no: d.waitNo,
      operator: d.createdByName,
      notice: '空房查房完成后系统自动为您留房，请留意叫号领位',
    },
    meta: [
      ...instanceLines(opts.instance),
      `当前排位 第 ${pad2(d.position)} 位\t手牌 ${d.tagCode}`,
      `${d.targetCategoryName} · 队列共 ${d.queueTotal} 位`,
      `取号 ${clockTextOf(d.createdAt, opts.tz)}\t编号 ${d.waitNo}`,
    ],
    items: [`目标房型\t${d.targetCategoryName}`, `意向项目\t${d.itemName}${tierText ? `（${tierText}）` : ''}`, `排队队列\t${priorityLabel}`],
    footer: `康美接待台 · ${stampTextOf(d.createdAt, opts.tz)}`,
  };
}

export function roomWaitHeldDesignFields(d: RoomWaitPrintData, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const tierText = d.tier && d.tier !== 'standard' ? PRICE_TIER_LABELS[d.tier] : null;
  const roomSpec = [d.heldRoom?.floor ? `${d.heldRoom.floor}F` : '', d.heldRoom?.categoryName ?? d.targetCategoryName, '仅限本手牌'].filter(Boolean).join(' · ');
  const guestInfo = [d.vip ? 'VIP 优先' : d.priorityProtected ? '优先保护' : '', d.guestName].filter(Boolean).join(' · ') || '在店客人';
  return {
    brand: opts.storeName,
    notice: instanceNotice(opts.instance),
    fields: {
      held_room: d.heldRoom?.code ?? '已留房',
      room_spec: roomSpec,
      tag_code: d.tagCode,
      guest_info: guestInfo,
      item_name: `${d.itemName}${tierText ? `（${tierText}）` : ''}`,
      created_at: clockTextOf(d.createdAt, opts.tz),
      held_at: d.heldAt ? clockTextOf(d.heldAt, opts.tz) : '',
      waited_minutes: `${d.waitedMinutes} 分钟`,
      wait_no: d.waitNo,
      escort_tip: `系统已自动留房给手牌 ${d.tagCode}，请礼宾尽快通知领位进房`,
    },
    meta: [
      ...instanceLines(opts.instance),
      `已留房间 ${d.heldRoom?.code ?? '已留房'}\t手牌 ${d.tagCode}`,
      roomSpec,
      `取号 ${clockTextOf(d.createdAt, opts.tz)}${d.heldAt ? `\t留房 ${clockTextOf(d.heldAt, opts.tz)}` : ''}`,
    ],
    items: [`预约项目\t${d.itemName}${tierText ? `（${tierText}）` : ''}`, `已等时长\t${d.waitedMinutes} 分钟`, '请礼宾尽快通知客人并引导进房'],
    footer: `领位员签收 · 排队单 ${d.waitNo}`,
  };
}

export function roomOvernightDesignFields(d: RoomOvernightPrintData, opts: { storeName: string; tz: string; instance?: string }): PaperData {
  const roomSpec = [d.floor ? `${d.floor}F` : '', d.categoryName].filter(Boolean).join(' · ');
  const guestInfo = [d.guestName, d.memberGradeLabel].filter(Boolean).join(' · ') || '在店客人';
  return {
    brand: opts.storeName,
    notice: instanceNotice(opts.instance),
    fields: {
      room_code: d.roomCode,
      room_spec: roomSpec,
      tag_code: d.tagCode,
      guest_info: guestInfo,
      business_date: d.businessDate,
      opened_at: clockTextOf(d.openedAt, opts.tz),
      item_summary: d.itemSummary,
      seller: d.sellerText,
      terms: ['1. 请出示本人有效身份证件配合办理过夜核验', '2. 贵重物品请寄存前台保险箱，离房随身携带', '3. 离房结账请交还手牌，如需协助联系楼层管家'],
      doc_no: d.docNo,
    },
    meta: [...instanceLines(opts.instance), `过夜房间 ${d.roomCode}\t手牌 ${d.tagCode}`, `${roomSpec} · 登记 ${d.businessDate}`, `开房 ${clockTextOf(d.openedAt, opts.tz)}\t开单员 ${d.sellerText}`],
    items: [`已开项目\t${d.itemSummary}`, '1. 请出示本人有效身份证件核验', '2. 贵重物品请寄存前台保险箱', '3. 离房结账请交还手牌'],
    footer: `客人本人签字 / 联系手机 · ${d.docNo}`,
  };
}

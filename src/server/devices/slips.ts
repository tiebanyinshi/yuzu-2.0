// 业务单据打到小票机（v0.7.28 ⑥，docs/SCHEDULE_FINISH.md 第 7 节，N7）：结账单、退款单、交班表、日结单（80mm 汇总）的 ESC/POS 版式。
// 内容与浏览器打印的 80mm 单据同一份数据（CheckoutPrint、RefundDetail、ShiftRecord、SettlementSummary），提交时排好、存在打印任务上；
// 末尾的走纸与切纸在发送时补上（finishSlip：等过打印机恢复的注明补打）。完整的 A4 日结单照旧用浏览器打印。

import { clockTextOf, stampTextOf } from '@shared/business-date';
import type { PaperData } from '@shared/print-design';
import { renderReceipt } from './print-raster';
import { businessBreakdown, COUPON_PLATFORM_LABELS, type RefundDetail, type ShiftRecord, type ShiftSummary } from '@shared/checkout';
import { describeDate, PAYMENT_METHOD_LABELS, PAYMENT_METHODS } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { formatHkd } from '@shared/cashier-v8230';
import { drawerDelegate, shiftCashConclusion, shiftHandBy, shiftPrintOwner, shiftVoidedCounts } from '@shared/shift-cash';
import type { CheckoutPrint } from '@shared/print';
import type { SettlementSummary } from '@shared/types';
import { EscPos } from './escpos';

import { checkoutReceipt, methodLabel, ReceiptSlip, type SlipMeta } from '@shared/checkout-receipt';
export { wrapByWidth, type SlipMeta } from '@shared/checkout-receipt';

const yuan = formatYuan;
const payLabel = (m: string) => PAYMENT_METHOD_LABELS[m as keyof typeof PAYMENT_METHOD_LABELS] ?? m;

class Slip extends ReceiptSlip {
  bytes(): Buffer {
    return Buffer.from(this.p.data());
  }
}

/** 发送时补上末尾：等过打印机恢复的注明补打与补打时间，然后走纸、切纸 */
export function finishSlip(body: Buffer, opts: { waitedSince: Date | null; now: Date; timeZone: string }): Buffer {
  const tail = new EscPos();
  if (opts.waitedSince)
    tail
      .align(1)
      .line(`（打印机恢复后补打 ${stampTextOf(opts.now, opts.timeZone)}）`)
      .align(0);
  return Buffer.concat([body, tail.feed(4).cut().bytes()]);
}

// ───────────────────────── 结账单 ─────────────────────────

export function buildCheckoutSlip(d: CheckoutPrint, meta: SlipMeta, capture?: PaperData): Buffer {
  return Buffer.from(checkoutReceipt(d, meta, { capture, renderReceipt }).data());
}

// ───────────────────────── 退款单 ─────────────────────────

export function buildRefundSlip(d: RefundDetail, meta: SlipMeta): Buffer {
  const tz = meta.timeZone;
  if (meta.layout && meta.paperWidth !== 58) {
    const target = [...d.tagCodes, ...d.tableNames].join('、');
    const fields: PaperData = {
      brand: meta.storeName,
      notice: !meta.production ? `【${meta.instanceLabel} · 不是正式服】` : d.status === 'voided' ? '【已作废 · 本单不算】' : undefined,
      fields: {
        refund_no: d.refundNo,
        checkout_no: d.checkoutNo,
        target_code: target,
        refund_time: stampTextOf(d.createdAt, tz),
        operator: d.operatorName,
        refund_total: `-${yuan(d.amount)}`,
        refund_payments: d.payments.map((p) => `${payLabel(p.method)}\t${yuan(p.amount)}`),
        refund_reason: d.reason,
      },
      rows: d.items.map((i) => ({
        item_name: `${i.name}\t${yuan(i.amount)}`,
        item_detail: `${i.category} · ${i.quantity > 0 ? `退 ${i.quantity} 份` : '只退钱、不退份数'}`,
      })),
      meta: [
        ...(!meta.production ? [`【${meta.instanceLabel} · 不是正式服】`] : []),
        ...(d.status === 'voided' ? ['【已作废 · 本单不算】'] : []),
        `单号\t${d.refundNo}`,
        `原结账单\t${d.checkoutNo}`,
        ...(target ? [`${d.tableNames.length ? '桌台' : '手牌'}\t${target}`] : []),
        `营业日\t${d.businessDate}`,
        `退款时间\t${stampTextOf(d.createdAt, tz)}`,
        `经办\t${d.operatorName}`,
      ],
      items: d.items.flatMap((i) => [`${i.name}\t${yuan(i.amount)}`, `${i.category} · ${i.quantity > 0 ? `退 ${i.quantity} 份` : '只退钱、不退份数'}`]),
      summary: [`退款合计\t-${yuan(d.amount)}`],
      payments: [...d.payments.flatMap((p) => [`${payLabel(p.method)}\t${yuan(p.amount)}`, ...(p.ref ? [p.method === 'other' ? p.ref : `退款单号 ${p.ref}`] : [])]), `原因：${d.reason}`],
    };
    const image = renderReceipt(meta.layout, fields);
    if (image) {
      const custom = new Slip(meta);
      custom.p = image.newline();
      return custom.rule().sign('客人签字').sign('经办签字', d.operatorName).footer().bytes();
    }
  }
  const s = new Slip(meta).header('退 款 单');
  s.pair('单号', d.refundNo).pair('原结账单', d.checkoutNo);
  if (d.tagCodes.length > 0 || d.tableNames.length > 0) s.pair(d.tableNames.length ? '桌台' : '手牌', [...d.tagCodes, ...d.tableNames].join('、'));
  s.pair('营业日', d.businessDate).pair('退款时间', stampTextOf(d.createdAt, tz)).pair('经办', d.operatorName);
  if (d.status === 'voided') {
    s.rule(true)
      .strong('已作废（本单不算）')
      .text(`${d.voidedByName ?? ''} ${d.voidedAt ? stampTextOf(d.voidedAt, tz) : ''}`.trim())
      .text(`原因：${d.voidReason ?? ''}`)
      .rule(true);
  }
  s.rule().strong('退的项目');
  for (const i of d.items) {
    s.pair(i.name, yuan(i.amount));
    s.text(`${i.category} · ${i.quantity > 0 ? `退 ${i.quantity} 份` : '只退钱、不退份数'}`, 2);
  }
  s.rule(true).pair('退款合计', yuan(d.amount), { big: true }).strong('退款方式');
  for (const p of d.payments) {
    s.pair(payLabel(p.method), yuan(p.amount));
    if (p.ref) s.text(p.method === 'other' ? p.ref : `退款单号 ${p.ref}`, 2);
    if (p.method === 'cash' && d.shift) s.text(`从 ${d.shift.drawerName ?? `${d.shift.staffName} 的钱箱`}退（班次 ${d.shift.shiftNo}）`, 2);
  }
  s.text(`原因：${d.reason}`).rule().sign('客人签字').sign('经办签字', d.operatorName);
  return s.footer().bytes();
}

// ───────────────────────── 交班表 ─────────────────────────

type Summary = ShiftSummary & { refunds?: ShiftSummary['refunds']; cash: ShiftSummary['cash'] };

/** 按钱箱交班的班次上待过的人：张三 09:00–12:30、李四 10:15 起 */
function shiftPeople(r: ShiftRecord, tz: string): string {
  return r.members.map((m) => `${m.staffName} ${clockTextOf(m.joinedAt, tz)}${m.leftAt ? `–${clockTextOf(m.leftAt, tz)}` : ' 起'}`).join('、') || '—';
}

export function buildShiftSlip(r: ShiftRecord, meta: SlipMeta): Buffer {
  const closed = r.status === 'closed';
  const tz = meta.timeZone;
  const sum = r.summary as Summary;
  if (meta.layout && meta.paperWidth !== 58) {
    const expectedCash = r.expectedCash ?? sum.cash.expected;
    const conclusion = shiftCashConclusion(r);
    const owner = shiftPrintOwner(r);
    const fields: PaperData = {
      brand: meta.storeName,
      notice: !meta.production ? `【${meta.instanceLabel} · 不是正式服】` : !closed ? '当班中，尚未交班（预览）' : undefined,
      fields: {
        shift_no: r.shiftNo,
        business_date: r.businessDate,
        staff_or_drawer: owner.field,
        shift_period: `${stampTextOf(r.startedAt, tz)} – ${r.endedAt ? stampTextOf(r.endedAt, tz) : '当班中'}`,
        opening_cash: yuan(r.openingCash),
        checkout_summary: [`前台结账 ${sum.checkouts.count} 张\t${yuan(sum.checkouts.total)}`, ...sum.checkoutByMethod.map((m) => `  ${methodLabel(m.method)} ${m.count}笔\t${yuan(m.amount)}`)],
        recharge_summary: [`会员充值 ${sum.recharges.count} 笔\t${yuan(sum.recharges.paid)}`, ...sum.recharges.byMethod.map((m) => `  ${payLabel(m.method)} ${m.count}笔\t${yuan(m.amount)}`)],
        deposit_summary: [...(sum.cash.deposit ? [`押金现金净额\t${yuan(sum.cash.deposit)}`] : []), ...(sum.cash.countCard ? [`次卡现金净额\t${yuan(sum.cash.countCard)}`] : [])],
        wallet_summary: [`储值消费 ${sum.walletConsumes.count} 笔\t${yuan(sum.walletConsumes.total)}`],
        cash_expected: yuan(expectedCash),
        cash_counted: closed && r.countedCash !== null ? yuan(r.countedCash) : '',
        cash_diff: conclusion,
        shift_note: r.note ?? '',
      },
      meta: [
        ...(!meta.production ? [`【${meta.instanceLabel} · 不是正式服】`] : []),
        ...(!closed ? ['当班中，尚未交班（预览）'] : []),
        `班次\t${r.shiftNo}`,
        ...owner.meta,
        `营业日\t${r.businessDate}`,
        `开班\t${stampTextOf(r.startedAt, tz)}`,
        `交班\t${r.endedAt ? stampTextOf(r.endedAt, tz) : '—'}`,
      ],
      items: [
        `备用金\t${yuan(r.openingCash)}`,
        `前台结账 ${sum.checkouts.count} 张\t${yuan(sum.checkouts.total)}`,
        ...sum.checkoutByMethod.map((m) => `${methodLabel(m.method)} · ${m.count} 笔\t${yuan(m.amount)}`),
        `会员充值 ${sum.recharges.count} 笔\t${yuan(sum.recharges.paid)}`,
        ...sum.recharges.byMethod.map((m) => `${payLabel(m.method)} · ${m.count} 笔\t${yuan(m.amount)}`),
      ],
      summary: [
        `应有现金\t${yuan(expectedCash)}`,
        ...(closed && r.countedCash !== null ? [`实点现金\t${yuan(r.countedCash)}`] : []),
        ...conclusion.map((text) => `核对结论\t${text}`),
        ...shiftVoidedCounts(r, tz),
        ...(r.note ? [`备注：${r.note}`] : []),
      ],
    };
    const image = renderReceipt(meta.layout, fields);
    if (image) {
      const custom = new Slip(meta);
      custom.p = image.newline();
      return custom.rule().sign('交班人签字').sign('接班人签字', r.handedToName).footer().bytes();
    }
  }
  const s = new Slip(meta).header(closed ? '交 班 表' : '交班表（预览）');
  if (!closed) s.strong('当班中，尚未交班');
  s.pair('班次', r.shiftNo);
  // 按钱箱交班：钱箱名与在上面待过的人；按人交班：交班人
  if (r.drawerName) s.pair('钱箱', r.drawerName).text(`当班：${shiftPeople(r, tz)}`);
  else s.pair('交班人', shiftHandBy(r));
  const delegate = drawerDelegate(r);
  if (delegate) s.pair('代交', delegate);
  s.pair('营业日', r.businessDate)
    .pair('开班', stampTextOf(r.startedAt, tz))
    .pair('交班', r.endedAt ? stampTextOf(r.endedAt, tz) : '—');
  s.rule().pair('备用金', yuan(r.openingCash), { strong: true });
  s.strong(`前台结账 ${sum.checkouts.count} 张`);
  if (sum.checkoutByMethod.length === 0) s.text('无');
  for (const m of sum.checkoutByMethod) s.pair(`${methodLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
  s.pair('结账合计', yuan(sum.checkouts.total), { strong: true });
  if (sum.coupons.length > 0) s.text(`团购：${sum.coupons.map((c) => `${COUPON_PLATFORM_LABELS[c.platform]} ${c.count} 张 ${yuan(c.amount)}`).join('、')}`);
  s.strong(`会员充值 ${sum.recharges.count} 笔`);
  if (sum.recharges.byMethod.length === 0) s.text('无');
  for (const m of sum.recharges.byMethod) s.pair(`${payLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
  s.pair('充值实收', yuan(sum.recharges.paid), { strong: true }).pair('赠送赠金（不是收款）', yuan(sum.recharges.bonus));
  if (sum.deposits) {
    s.strong('客房押金（不算营业额）');
    for (const m of sum.deposits.received) s.pair(`收 ${payLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
    for (const m of sum.deposits.refunded) s.pair(`退 ${payLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
  }
  if (sum.cardDeposits) {
    s.strong('会员卡押金（不算营业额）');
    for (const m of sum.cardDeposits.received) s.pair(`收 ${payLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
    for (const m of sum.cardDeposits.refunded) s.pair(`退 ${payLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
  }
  if (sum.countCards) {
    s.strong('次卡（收款，不算营业额）');
    for (const m of sum.countCards.sales.byMethod) s.pair(`卖 ${payLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
    for (const m of sum.countCards.refunds.byMethod) s.pair(`退 ${payLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
  }
  s.text(`会员工作台储值消费 ${sum.walletConsumes.count} 笔 ${yuan(sum.walletConsumes.total)}（不是现金）`);
  if (sum.byOperator && sum.byOperator.length > 0) {
    s.strong('各人经办（结账 / 充值）');
    for (const o of sum.byOperator) s.pair(`${o.staffName} · ${o.checkouts.count} 张 / ${o.recharges.count} 笔`, yuan(o.checkouts.total + o.recharges.paid));
  }
  s.rule().strong('现金');
  s.pair('备用金', yuan(sum.cash.opening)).pair('+ 结账现金', yuan(sum.cash.checkout)).pair('+ 充值现金', yuan(sum.cash.recharge));
  if (sum.cash.refund) s.pair('− 反结账退现金', yuan(sum.cash.refund));
  if (sum.cash.deposit) s.pair(sum.cash.deposit > 0 ? '+ 押金现金（收 − 退）' : '− 押金现金（退 − 收）', yuan(Math.abs(sum.cash.deposit)));
  if (sum.cash.refundSlip) s.pair('− 退款单退现金', yuan(sum.cash.refundSlip));
  if (sum.cash.memberRefund) s.pair('− 储值退回的现金', yuan(sum.cash.memberRefund));
  if (sum.cash.countCard) s.pair(sum.cash.countCard > 0 ? '+ 次卡现金（卖 − 退）' : '− 次卡现金（退 − 卖）', yuan(Math.abs(sum.cash.countCard)));
  if (sum.cash.cardDeposit) s.pair(sum.cash.cardDeposit > 0 ? '+ 会员卡押金现金（收 − 退）' : '− 会员卡押金现金（退 − 收）', yuan(Math.abs(sum.cash.cardDeposit)));
  // 港元（8.2.30，Codex 审查 e7132c4）：港元收款折的人民币（收款 + 找零）不在钱箱里，从应有现金扣掉，港元另点；与浏览器打印的交班表同一份
  if (sum.cash.hkd) s.pair('− 收港元折的人民币（港元另点）', yuan(sum.cash.hkd));
  s.pair('= 应有现金', yuan(r.expectedCash ?? sum.cash.expected), { strong: true });
  if (closed && r.countedCash !== null) {
    const diff = r.countedCash - (r.expectedCash ?? sum.cash.expected);
    s.pair('实点现金', yuan(r.countedCash), { strong: true }).pair(diff === 0 ? '长短款' : diff > 0 ? '长款' : '短款', diff === 0 ? '无' : yuan(Math.abs(diff)), { big: true });
    if (r.expectedHkd !== null) {
      const counted = r.countedHkd ?? 0;
      s.pair(`港元应有（${sum.hkd?.count ?? 0} 笔）`, formatHkd(r.expectedHkd)).pair('港元实点', formatHkd(counted), { strong: true });
      if (counted !== r.expectedHkd) s.pair(counted > r.expectedHkd ? '港元长款' : '港元短款', formatHkd(Math.abs(counted - r.expectedHkd)));
    }
    for (const text of shiftVoidedCounts(r, tz)) s.text(text);
    if ((r.expectedCash ?? 0) < 0) s.text(`应有现金为负：反结账退的现金比本班收的多 ${yuan(-(r.expectedCash ?? 0))}，这部分从别的钱箱或保险柜拿出，记成长款，与出钱那个钱箱的短款相抵。`);
  }
  if (sum.voids.length > 0) {
    s.rule().strong(`本班次反结账 ${sum.voids.length} 张${sum.refunds ? ` · 退款 ${yuan(sum.refunds.total)}` : '（提醒）'}`);
    for (const v of sum.voids) s.text(`${v.checkoutNo} ${yuan(v.amount)} · ${v.reason}${v.voidedByName ? ` · ${v.voidedByName}反结账、从本班钱箱退` : ''}`);
    if (sum.refunds) s.text(`退款按原收款方式：${sum.refunds.byMethod.map((m) => `${methodLabel(m.method)} ${yuan(m.amount)}`).join('、')}。现金从本班钱箱退，已从应有现金里扣掉。`);
    else s.text('原单收过的现金不计入应有现金，请核对是否已退还或已重新收取。');
  }
  if (sum.refundSlips) {
    s.rule().strong(`退款单 ${sum.refundSlips.count} 张 · ${yuan(sum.refundSlips.total)}`);
    for (const x of sum.refundSlips.list) {
      const refs = x.refs
        .filter((f) => f.method !== 'cash')
        .map((f) => ` · ${payLabel(f.method)} ${f.ref}`)
        .join('');
      s.text(`${x.refundNo}（原单 ${x.checkoutNo}）${yuan(x.amount)} · ${x.reason}${x.operatorName ? ` · ${x.operatorName}从本班钱箱退` : ''}${refs}`);
    }
  }
  if (sum.memberRefunds) {
    s.rule().strong(`储值退回 ${sum.memberRefunds.count} 张 · ${yuan(sum.memberRefunds.total)}`);
    for (const x of sum.memberRefunds.list) s.text(`${x.refundNo} ${x.memberName} ${yuan(x.amount)} · ${x.reason}${x.operatorName ? ` · ${x.operatorName}从本班钱箱退` : ''}`);
  }
  if (r.note) s.text(`备注：${r.note}`);
  s.rule().sign('交班人签字').sign('接班人签字', r.handedToName);
  return s.footer().bytes();
}

// ───────────────────────── 日结单（80mm 汇总） ─────────────────────────

/** 实收合计按收款方式：充值 + 结账 − 退款单（与日结页、A4 日结单同一算法） */
export function receivedRows(s: SettlementSummary) {
  const rows = PAYMENT_METHODS.map((m) => {
    const recharge = s.recharge.byMethod.find((x) => x.method === m)?.amount ?? 0;
    const checkout = s.business.byMethod.find((x) => x.method === m)?.amount ?? 0;
    const refund = s.business.refunds?.byMethod.find((x) => x.method === m)?.amount ?? 0;
    return { method: m, recharge, checkout, refund, total: recharge + checkout - refund };
  }).filter((r) => r.recharge || r.checkout || r.refund);
  return { rows, total: rows.reduce((sum, r) => sum + r.total, 0) };
}

export function buildSettlementSlip(st: SettlementSummary, meta: SlipMeta): Buffer {
  const s = new Slip(meta).header('日 结 单');
  const tz = meta.timeZone;
  const b = st.business;
  const biz = businessBreakdown(b);
  const failed = st.checks.filter((c) => !c.ok);
  const d = describeDate(st.businessDate);
  s.p.align(1);
  s.text(`营业日 ${st.businessDate}（${d.weekday}）`);
  s.p.align(0);
  const status = st.closed
    ? st.closed.changedSinceClose
      ? `已确认日结（第 ${st.closed.revision} 次，${st.closed.closedByName} ${stampTextOf(st.closed.closedAt, tz)}）· 确认后又有新的业务，需重新确认`
      : `已确认日结 · ${st.closed.closedByName} ${stampTextOf(st.closed.closedAt, tz)}（第 ${st.closed.revision} 次）`
    : st.isToday
      ? '未确认日结 · 营业日尚未结束，是截至出单时的数'
      : '未确认日结';
  s.strong(status);
  if (st.closed?.note) s.text(`日结备注：${st.closed.note}`);
  s.strong(failed.length ? `✗ ${failed.length} 项核对不一致（见下方）` : `✓ ${st.checks.length} 项核对全部一致`);

  s.rule().strong('营业口径 · 前台结账');
  s.pair(`结账 ${b.checkouts.count} 张`, yuan(b.checkouts.total));
  if (b.voids.count > 0) s.pair(`反结账 ${b.voids.count} 张`, yuan(-b.voids.total));
  s.pair('应收（结账 − 反结账）', yuan(biz.receivable), { strong: true });
  s.pair('优惠 / 免单', yuan(-biz.discount));
  if (biz.coupon !== 0) s.pair('券抵扣', yuan(-biz.coupon));
  if (biz.memberDiscount !== 0) s.pair('会员折扣', yuan(-biz.memberDiscount));
  if (biz.refund !== 0) s.pair(`退款（退款单 ${b.refunds?.count ?? 0} 张）`, yuan(-biz.refund));
  s.pair('净营业额', yuan(biz.netRevenue), { strong: true });
  s.pair('实收（减去退款）', yuan(biz.received));
  s.pair('其中门票', yuan(b.ticket)).pair('其中项目与其他', yuan(b.items));
  s.strong('收款方式');
  if (b.byMethod.length === 0) s.text('无');
  for (const m of b.byMethod) s.pair(`${methodLabel(m.method)} · ${m.count} 笔${m.voidCount ? `，反结账 ${m.voidCount}` : ''}`, yuan(m.amount));
  for (const c of b.coupons) s.text(`团购 ${COUPON_PLATFORM_LABELS[c.platform]} ${c.count} 张 ${yuan(c.amount)}${c.voidCount ? `（作废 ${c.voidCount} 张）` : ''}`, 2);

  const received = receivedRows(st);
  s.rule().strong('实收合计 · 充值 + 结账 − 退款');
  if (received.rows.length === 0) s.text('无');
  for (const r of received.rows) s.pair(payLabel(r.method), yuan(r.total));
  s.pair('合计', yuan(received.total), { strong: true });

  s.rule().strong('会员储值');
  s.pair(`充值实收 · ${st.recharge.count} 笔`, yuan(st.recharge.paid), { strong: true });
  s.pair('赠送赠金（不是收款）', yuan(st.recharge.bonus));
  s.pair(`储值消费 · ${st.consume.count} 笔${st.consume.reversedCount ? `（已撤销 ${st.consume.reversedCount}）` : ''}`, yuan(st.consume.total));
  if (st.memberRefund.count > 0) s.pair(`储值退回 · ${st.memberRefund.count} 张（退本金）`, `-${yuan(st.memberRefund.principal)}`);
  if (st.memberRefund.converted) s.pair('退款结清转收入', `-${yuan(st.memberRefund.converted)}`);
  s.pair('期末本金 / 赠金', `${yuan(st.balances.closing.principal)} / ${yuan(st.balances.closing.bonus)}`);

  if (st.deposits && (st.deposits.received.length > 0 || st.deposits.refunded.length > 0 || st.deposits.held !== 0)) {
    s.rule().strong('客房押金（负债，不算营业额）');
    for (const m of st.deposits.received) s.pair(`收 ${payLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
    for (const m of st.deposits.refunded) s.pair(`退 ${payLabel(m.method)} · ${m.count} 笔`, yuan(-m.amount));
    s.pair('当天结束时在住押金', yuan(st.deposits.held), { strong: true });
  }
  const cd = st.cardDeposits;
  if (cd && (cd.received.length > 0 || cd.refunded.length > 0 || cd.held !== 0)) {
    s.rule().strong('会员卡押金（负债，不算营业额）');
    for (const m of cd.received) s.pair(`收 ${payLabel(m.method)} · ${m.count} 笔`, yuan(m.amount));
    for (const m of cd.refunded) s.pair(`退 ${payLabel(m.method)} · ${m.count} 笔`, yuan(-m.amount));
    s.pair('当天结束时押着的押金', yuan(cd.held), { strong: true });
  }
  const cc = st.countCards;
  if (cc && (cc.sales.count || cc.refunds.count || cc.uses.count)) {
    s.rule().strong('次卡（卖卡是收款，用卡算营业额）');
    if (cc.sales.count) s.pair(`卖卡 ${cc.sales.count} 张`, yuan(cc.sales.amount));
    if (cc.refunds.count) s.pair(`退卡 ${cc.refunds.count} 张`, yuan(-cc.refunds.amount));
    if (cc.uses.count) s.pair(`结账使用 ${cc.uses.count} 次`, yuan(cc.uses.amount));
  }
  const pr = st.platformRedemptions;
  if (pr && (pr.count || pr.voidCount)) {
    s.rule().strong('平台核销补录（不结账，不算营业额）');
    s.pair(`补登记 ${pr.count} 张${pr.voidCount ? `，作废 ${pr.voidCount}` : ''}`, yuan(pr.face));
    s.pair('平台应结', yuan(pr.settle));
  }
  if (failed.length > 0) {
    s.rule().strong('核对不一致');
    for (const c of failed) s.text(`✗ ${c.label}：${c.detail}`);
  }
  s.rule().text(`异常与提醒 ${st.anomalies.length} 条${st.anomalies.length ? '（明细见日结页或 A4 日结单）' : ''}`);
  s.rule().sign('日结人', st.closed?.closedByName).sign('值班经理');
  return s.footer().bytes();
}

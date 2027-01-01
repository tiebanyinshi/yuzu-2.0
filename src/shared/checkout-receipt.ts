// 收银小票共用模板。服务端可注入自定义版面渲染器，本机直连用文字版。
import { stampTextOf } from './business-date';
import type { PaperData, PrintLayout } from './print-design';
import { checkoutLineView, receiptPaid, type CheckoutPrint } from './print';
import { minutesText } from './benefits';
import { CHECKOUT_METHOD_LABELS, COUPON_PLATFORM_LABELS, PERK_MARKS, perkOperatorsText, perksTotal, perkTitle, ticketTierLabel, type CheckoutMethod, type PerkKind } from './checkout';
import { PAYMENT_METHOD_LABELS } from './labels';
import { formatYuan } from './money';
import { touchillMark } from './touchill-print';
import { columnsOf, EscPosWriter, textWidth } from './escpos';

export interface SlipMeta {
  storeName: string;
  /** 实例标识（不是正式服时醒目标出：测试、影子、演示打出来的单不能当真） */
  instanceLabel: string;
  production: boolean;
  timeZone: string;
  paperWidth?: 58 | 80;
  touchill?: boolean;
  layout?: PrintLayout;
  /** 出单时间与经办（提交打印的人） */
  issuedAt: Date;
  issuedBy: string;
  /** 日结单：每天几点切换营业日 */
  businessDayStartHour?: number;
}

const yuan = formatYuan;
export const methodLabel = (m: string) => CHECKOUT_METHOD_LABELS[m as CheckoutMethod] ?? PAYMENT_METHOD_LABELS[m as keyof typeof PAYMENT_METHOD_LABELS] ?? m;
/** 按显示宽度（半角 1、全角 2）折行 */
export function wrapByWidth(text: string, cols: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    let w = 0;
    for (const ch of para) {
      const cw = textWidth(ch);
      if (w + cw > cols && line) {
        out.push(line);
        line = '';
        w = 0;
      }
      line += ch;
      w += cw;
    }
    out.push(line);
  }
  return out;
}

/** 一张小票：抬头、左右两栏、折行、分隔线、签字栏、出单信息 */
export class ReceiptSlip {
  record?: string[];
  p: EscPosWriter;
  readonly cols: number;
  constructor(
    readonly meta: SlipMeta,
    columns?: number,
    writer = new EscPosWriter(),
  ) {
    this.p = writer.init();
    this.cols = columns ?? columnsOf(meta.paperWidth);
  }
  header(title: string) {
    this.p.align(1).bold(true).size(1, 2);
    for (const l of wrapByWidth(this.meta.storeName, this.cols)) this.p.line(l);
    this.p.size(1, 1).line(title).bold(false);
    if (!this.meta.production) this.p.bold(true).line(`【${this.meta.instanceLabel} · 不是正式服】`).bold(false);
    this.p.align(0);
    return this;
  }
  text(s: string, indent = 0) {
    this.record?.push(...s.split('\n').map((line) => ' '.repeat(indent) + line));
    for (const l of wrapByWidth(s, this.cols - indent)) this.p.line(`${' '.repeat(indent)}${l}`);
    return this;
  }
  strong(s: string) {
    this.p.bold(true);
    this.text(s);
    this.p.bold(false);
    return this;
  }
  /** 左边说明、右边取值；放不下时左边折行、右边单独一行靠右 */
  pair(left: string, right: string, opts: { strong?: boolean; big?: boolean; indent?: number } = {}) {
    const indent = opts.indent ?? 0;
    this.record?.push(' '.repeat(indent) + left + '\t' + right);
    const pad = ' '.repeat(indent);
    if (opts.strong || opts.big) this.p.bold(true);
    if (opts.big) this.p.size(1, 2);
    if (indent + textWidth(left) + 1 + textWidth(right) <= this.cols) this.p.pair(`${pad}${left}`, right, this.cols);
    else {
      for (const l of wrapByWidth(left, this.cols - indent)) this.p.line(`${pad}${l}`);
      this.p.line(`${' '.repeat(Math.max(0, this.cols - textWidth(right)))}${right}`);
    }
    if (opts.big) this.p.size(1, 1);
    if (opts.strong || opts.big) this.p.bold(false);
    return this;
  }
  rule(double = false) {
    this.p.rule(this.cols, double ? '=' : '-');
    return this;
  }
  /** 居中的二维码，上下各一行说明（8.3.35 I20 开票码）；58mm 纸模块小一号 */
  qr(data: string, above: string, below?: string) {
    this.p.newline().align(1).bold(true).line(above).bold(false);
    this.p.qr(data, { size: this.meta.paperWidth === 58 ? 5 : 6, ecc: 'M' }).newline();
    if (below) for (const l of wrapByWidth(below, this.cols)) this.p.line(l);
    this.p.align(0);
    return this;
  }
  sign(label: string, name?: string | null) {
    this.p
      .line(`${label}：${name ?? ''}`)
      .newline()
      .newline()
      .rule(this.cols, '_');
    return this;
  }
  /** 出单信息（打印时间在发送时另记：补打的注明） */
  footer(jobNote?: string) {
    this.p
      .newline()
      .align(1)
      .line(`出单 ${stampTextOf(this.meta.issuedAt, this.meta.timeZone)} · ${this.meta.issuedBy}`);
    if (jobNote) this.p.line(jobNote);
    this.p.align(0);
    return this;
  }
}

/** 明细行上的权益标记：「 [赠]」「 [券折]」；没有为空 */
const perkMarks = (kinds: readonly PerkKind[]) => (kinds.length ? ` [${kinds.map((k) => PERK_MARKS[k]).join('')}]` : '');

export function checkoutReceipt(
  d: CheckoutPrint,
  meta: SlipMeta,
  options: {
    columns?: number;
    writer?: EscPosWriter;
    capture?: PaperData;
    renderReceipt?: (layout: PrintLayout, fields: PaperData) => EscPosWriter | null;
  } = {},
) {
  const { capture, renderReceipt, columns } = options;
  const branded = meta.touchill && meta.paperWidth !== 58;
  let s = new ReceiptSlip(meta, columns, options.writer);
  const rows: { meta: string[]; items: string[]; summary: string[]; payments: string[] } = {
    meta: meta.production ? [] : ['【' + meta.instanceLabel + ' · 不是正式服】'],
    items: [],
    summary: [],
    payments: [],
  };
  const custom = branded && (meta.layout || capture);
  if (custom) s.record = rows.meta;
  if (branded) s.p.align(1).bitmap(touchillMark).newline();
  s.header('结 账 单');
  if (branded) s.rule(true);
  const itemRow = (name: string, quantity: string, amount: string) => {
    if (!branded) {
      s.pair(name, amount);
      return;
    }
    const nameCols = s.cols - 22;
    if (textWidth(quantity) > 6 || textWidth(amount) > 14) {
      s.pair(name + ' ×' + quantity, amount);
      return;
    }
    const rows = wrapByWidth(name, nameCols);
    const first = rows.shift() ?? '';
    s.record?.push(name + (quantity === '数量' ? ' / ' : ' × ') + quantity + '\t' + amount);
    s.p.line(first + ' '.repeat(nameCols - textWidth(first) + 1) + quantity + ' '.repeat(21 - textWidth(quantity) - textWidth(amount)) + amount);
    for (const row of rows) s.p.line(row);
  };
  const tz = meta.timeZone;
  s.pair('单号', d.checkoutNo).pair('营业日', d.businessDate).pair('结账时间', stampTextOf(d.createdAt, tz)).pair('收银', d.operatorName);
  if (d.backfill) s.strong(`补录 · 纸质单 ${d.backfill.slipNo}（${d.backfill.enteredByName} ${stampTextOf(d.backfill.enteredAt, tz)} 补录）`);
  if (d.status === 'voided') {
    s.rule(true)
      .strong('已反结账（本单作废）')
      .text(`${d.voidedByName ?? ''} ${d.voidedAt ? stampTextOf(d.voidedAt, tz) : ''}`.trim())
      .text(`原因：${d.voidReason ?? ''}`)
      .rule(true);
  }
  s.rule();
  if (custom) s.record = rows.items;
  d.bills.forEach((b, i) => {
    if (i > 0) s.rule();
    s.pair(b.tableName !== null ? `桌台 ${b.tableName}` : `手牌 ${b.tagCode}`, b.memberName ? `会员 ${b.memberName}` : b.guestLabel || '散客', { strong: true });
    let stay = `${b.tableName !== null ? `用餐 ${b.guests} 人 · ` : '在店 '}${Math.floor(b.stayMinutes / 60)} 小时 ${b.stayMinutes % 60} 分`;
    if (b.ticketAmount === 0 && b.ticketSegments !== null) stay += ` · ${b.ticketName}（${ticketTierLabel(b.ticketSegments)}，免票）`;
    if (b.ticketExtensionMinutes > 0) stay += ` · 会员浴票延迟 ${minutesText(b.ticketExtensionMinutes)}`;
    s.text(stay);
    if (branded && b.lines.length) {
      s.rule();
      itemRow('品名', '数量', '金额（元）');
      s.rule();
    }
    for (const l of b.lines) {
      // 被签赠、券、会员折扣抵到的行标出来（8.1.15）：「足疗 [赠]」
      // 单项打折（8.2.1）与含餐、自助、首杯赠、水吧赠饮（8.2.8 / 8.2.19 / WG3）：前面标【赠】（折到 0、首杯或赠饮）/【折】，写原价、实收
      const ld = l.lineDiscount;
      if (ld) {
        // 团队套餐（店主 2026-12-11 TD7）：套餐内的标【套餐内】，不当赠送；别的与浏览器结账单同一个写法（checkoutLineView）
        const view = checkoutLineView(l);
        itemRow(`${view.mark ?? '【套餐内】'}${l.name}${perkMarks(l.perks)}`, String(l.quantity), yuan(view.amount));
        s.text(view.detail!, 2);
        // 按摩礼遇（AY14）：写减了多少、为什么
        if (ld.note) s.text(ld.note, 2);
      } else itemRow(`${l.name}${perkMarks(l.perks)}`, String(l.quantity), yuan(l.amount));
      if (l.technician) s.text(`技师 ${l.technician}`, 2);
      if (l.quantity > 1) s.text(`${l.quantity} × ${yuan(l.unitPrice)}`, 2);
    }
    if (b.lines.length === 0) s.text('（无消费）');
    if (b.linesTotal !== b.amount) s.strong(`明细合计 ${yuan(b.linesTotal)} 与结账金额不同，以结账金额为准`);
    s.pair('小计', yuan(b.amount), { strong: true });
  });
  if (custom) s.record = rows.summary;
  s.rule(true).pair('应收合计', yuan(d.totalAmount), { big: true });
  // 优惠与赠送（8.1.15）：签赠、券、会员折扣、优惠 / 免单各一笔，写明经办人；下面的「收款」只列真收的钱与预付抵扣
  if (custom) s.record = rows.payments;
  const perkPayments = new Set(d.perks.map((p) => p.paymentId));
  if (d.perks.length > 0) {
    s.strong('优惠与赠送');
    for (const k of d.perks) {
      s.pair(perkTitle(k), `-${yuan(k.amount)}`);
      // 8.1.40：券号（对账、核销追溯）
      if (k.code) s.text(`券号 ${k.code}`, 2);
      const who = perkOperatorsText(k);
      if (who) s.text(who, 2);
      if (k.detail) s.text(k.detail, 2);
    }
    s.pair('共优惠', yuan(perksTotal(d.perks)), { strong: true }).pair('优惠后应付', yuan(d.totalAmount - perksTotal(d.perks)), { strong: true });
  }
  const paid = receiptPaid(d);
  if (custom) s.record = rows.summary;
  if (branded && paid !== null) s.rule().pair('本次实付', yuan(paid), { big: true }).rule(true);
  if (custom) s.record = rows.payments;
  s.strong('收款');
  const tenders = d.payments.filter((p) => !perkPayments.has(p.id));
  if (tenders.length === 0) s.text(d.perks.length > 0 ? '优惠后应付为 0，未收款' : '应收为 0，未收款');
  for (const p of tenders) {
    s.pair(`${methodLabel(p.method)}${p.method === 'wallet' && p.memberName ? ` · ${p.memberName}` : ''}`, yuan(p.amount));
    if (p.method === 'wallet' && p.consumption) {
      s.text(`扣本金 ${yuan(p.consumption.principal)} · 扣赠金 ${yuan(p.consumption.bonus)}`, 2);
      if (p.balance) {
        s.text(`扣前 本金 ${yuan(p.balance.before.principal)} / 赠金 ${yuan(p.balance.before.bonus)}`, 2);
        s.text(`扣后 本金 ${yuan(p.balance.after.principal)} / 赠金 ${yuan(p.balance.after.bonus)}`, 2);
      }
      if (p.consumption.status === 'reversed') s.text('已随反结账撤销，储值已退回', 2);
    }
    if (p.method === 'coupon' && p.coupon) {
      s.text(
        `${COUPON_PLATFORM_LABELS[p.coupon.platform]}${p.coupon.dealName ? ` ${p.coupon.dealName}` : ''} · 券码尾号 ${p.coupon.code.slice(-4)}${p.coupon.status === 'voided' ? '（已作废）' : ''}`,
        2,
      );
    }
    if (p.method !== 'wallet' && p.method !== 'coupon' && p.ref) s.text(p.ref, 2);
    const approver = (p as { approvedByName?: string | null }).approvedByName;
    if (approver) s.text(`${approver} 当场授权`, 2);
  }
  if (d.note) s.text(`备注：${d.note}`);
  if (d.status === 'completed' && d.remainingMates.length > 0) s.text(`同行仍在店：${d.remainingMates.join('、')}（另行结账）`);
  if (custom) {
    const granularRows: Array<Record<string, string | string[]>> = [];
    for (const b of d.bills) {
      for (const l of b.lines) {
        const view = l.lineDiscount ? checkoutLineView(l) : null;
        const details = [view?.detail ?? '', l.lineDiscount?.note ?? '', l.technician ? `技师 ${l.technician}` : '', l.quantity > 1 ? `${l.quantity} × ${yuan(l.unitPrice)}` : ''].filter(Boolean);
        granularRows.push({
          item_name: `${view ? (view.mark ?? '【套餐内】') : ''}${l.name}${perkMarks(l.perks)} ×${l.quantity}\t${yuan(view ? view.amount : l.amount)}`,
          item_detail: details.join(' · '),
        });
      }
    }
    const guestHead = d.bills.map((b) => `${b.tableName !== null ? `桌台 ${b.tableName}` : `手牌 ${b.tagCode}`}\t${b.memberName ? `会员 ${b.memberName}` : b.guestLabel || '散客'}`);
    const stayInfo = d.bills.map((b) => `${b.tableName !== null ? `用餐 ${b.guests} 人 · ` : '在店 '}${Math.floor(b.stayMinutes / 60)} 小时 ${b.stayMinutes % 60} 分`);
    const perksLines = d.perks.map((k) => `${perkTitle(k)}\t-${yuan(k.amount)}`);
    const paymentLines = tenders.map((p) => `${methodLabel(p.method)}${p.method === 'wallet' && p.memberName ? ` · ${p.memberName}` : ''}\t${yuan(p.amount)}`);
    const walletBalances = tenders.filter((p) => p.method === 'wallet' && p.balance).map((p) => `扣后 本金 ${yuan(p.balance!.after.principal)} / 赠金 ${yuan(p.balance!.after.bonus)}`);
    const fields: PaperData = {
      brand: meta.storeName,
      notice: meta.production ? undefined : `【${meta.instanceLabel} · 不是正式服】`,
      fields: {
        checkout_no: d.checkoutNo,
        business_date: d.businessDate,
        checkout_time: stampTextOf(d.createdAt, tz),
        operator: d.operatorName,
        guest_head: guestHead,
        stay_info: stayInfo,
        total_amount: yuan(d.totalAmount),
        perks_detail: perksLines,
        paid_amount: paid !== null ? yuan(paid) : '',
        payments_list: paymentLines.length ? paymentLines : [d.perks.length > 0 ? '优惠后应付为 0，未收款' : '应收为 0，未收款'],
        wallet_balance: walletBalances,
        checkout_note: [d.note ?? '', d.status === 'voided' ? `已反结账作废：${d.voidReason ?? ''}` : ''].filter(Boolean).join(' · '),
      },
      rows: granularRows,
      ...rows,
    };
    if (capture) Object.assign(capture, fields);
    const image = meta.layout && renderReceipt?.(meta.layout, fields);
    if (image) {
      s = new ReceiptSlip(meta, columns);
      s.p = image.newline();
    }
  }
  s.rule().sign('客人签字');
  // 开票码（8.3.35 I20）：已结清、能开票的金额大于 0、后台填了对外地址才有；预打单不走这里
  if (d.invoiceQr) {
    // 通联的码（TL28）：客人在微信里填抬头，发票进微信卡包
    const allinpay = d.invoiceQr.provider === 'allinpay';
    s.qr(
      d.invoiceQr.url,
      allinpay ? '微信扫码开具电子发票' : '扫码开具电子发票',
      `可开票 ${yuan(d.invoiceQr.invoiceableCents)}（现金、微信、支付宝、银行卡的实收；储值在充值时开）${allinpay ? '；发票进微信卡包，31 天内有效' : ''}`,
    );
  }
  return s.footer().p;
}

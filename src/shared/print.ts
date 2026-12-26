import { isCashLike, lineDiscountMark, type CheckoutDetail, type CheckoutPayment } from './checkout';
import { formatYuan } from './money';

// 打印用的数据：80mm 结账单。交班表直接用班次记录（ShiftRecord）。

/** 结账单上的一行明细（结账那一刻账单上的有效明细，含门票） */
export interface CheckoutPrintLine {
  /** 明细编号（8.1.15）：与结账单的「优惠与赠送」对得上是哪几行 */
  id: number;
  /** 这一行被哪几类权益抵到了（签赠、券、会员折扣）；没有为空 */
  perks: import('./checkout').PerkKind[];
  name: string;
  unitPrice: number;
  quantity: number;
  amount: number;
  /** 技师与点钟 / 轮钟，例如「08 号 小李 · 点钟」（v0.7.0）；没有技师时为 null */
  technician: string | null;
  /** 商品库的 SKU 编码（店主 2026-12-11，docs/PRODUCT_LIBRARY.md）：对不上的、还没编码的为 null；升级前的服务端没有这一项 */
  skuCode?: string | null;
  /** 「流水」的订单详情才带（8.1.17 BW-12）：所属部门（与看板、对账包同一个归法）、摊到这一行的优惠（分） */
  category?: string;
  discount?: number;
  /**
   * 结账那一刻这一行的单项打折（8.2.1；8.2.8 / 8.2.19 的含餐、自助、水吧赠饮也是）：折后收多少、哪条规则；没打折为 null。
   * note：按摩礼遇那一句（「按摩礼遇 −¥499（按摩 ¥1,640，满 ¥1,600）」，AY14）、团员离场时打的会员折扣（CX104，哪位会员、几折），别的规则不带
   */
  lineDiscount?: { finalAmount: number; rule: import('./dining-meals').AutoDiscountRule | null; note?: string } | null;
}

/**
 * 结账单上一行明细怎么写（小票 ESC/POS 与浏览器结账单的品牌版、通用版共用；店主 2026-12-14 验收：浏览器结账单漏标【赠】、通用版缺赠饮行的实收）：
 * mark 是名称前的【赠】/【折】（团队套餐不标，由调用方写「套餐内」），amount 是右边那一栏（打了折的写实收），
 * detail 是下面那一句「原价 ¥56.00 · 实收 ¥28.00」；没打折的 mark、detail 为 null、amount 是原价
 */
export function checkoutLineView(l: Pick<CheckoutPrintLine, 'amount' | 'lineDiscount'>): { mark: '【赠】' | '【折】' | null; amount: number; detail: string | null } {
  const ld = l.lineDiscount;
  if (!ld) return { mark: null, amount: l.amount, detail: null };
  return {
    mark: ld.rule === 'group_package' ? null : lineDiscountMark(ld),
    amount: ld.finalAmount,
    detail: `原价 ${formatYuan(l.amount)} · 实收 ${formatYuan(ld.finalAmount)}`,
  };
}

/**
 * 预结单上的一行已挂明细（店主 2026-12-14「按你推荐」：与结账单同一个标法）：按结账核对接口给的这一行折掉多少（discount）与哪条规则，
 * 照结账单那一行写。团队套餐抵掉的（dealCovered）不在 discount 里，由预结单照旧写「套餐内」
 */
export function prebillLineView(l: { amount: number; discount: number; discountRule?: import('./dining-meals').AutoDiscountRule | null }): ReturnType<typeof checkoutLineView> {
  return checkoutLineView({ amount: l.amount, lineDiscount: l.discount > 0 ? { finalAmount: l.amount - l.discount, rule: l.discountRule ?? null } : null });
}

/**
 * 预结单上的门票那一行：按摩礼遇（结账时记成这一行的 massage_gift 折扣，AY14）、团员离场时打的会员折扣（CX104）或门票打折 / 赠送 / 改价
 * （8.3.32，失效的改价按不打折）照结账单那一行写；note 是按摩礼遇、会员折扣那一句，没有为 null
 */
export function prebillTicketView(t: {
  amount: number;
  discount?: import('./ticket-discount').TicketDiscountView | null;
  gift?: { amount: number; note: string } | null;
  leaveCut?: { amount: number; note: string } | null;
}): ReturnType<typeof checkoutLineView> & { note: string | null } {
  if (t.gift && t.gift.amount > 0) return { ...checkoutLineView({ amount: t.amount, lineDiscount: { finalAmount: t.amount - t.gift.amount, rule: 'massage_gift' } }), note: t.gift.note };
  if (t.leaveCut && t.leaveCut.amount > 0)
    return { ...checkoutLineView({ amount: t.amount, lineDiscount: { finalAmount: t.amount - t.leaveCut.amount, rule: 'team_member' } }), note: t.leaveCut.note };
  const d = t.discount;
  if (d && !d.stale && d.discount > 0) return { ...checkoutLineView({ amount: t.amount, lineDiscount: { finalAmount: t.amount - d.discount, rule: null } }), note: null };
  return { ...checkoutLineView({ amount: t.amount, lineDiscount: null }), note: null };
}

export interface WalletBalance {
  principal: number;
  bonus: number;
}

export interface CheckoutPrint extends Omit<CheckoutDetail, 'bills' | 'payments'> {
  design?: { layout: import('./print-design').PrintLayout; values: import('./print-design').PaperData };
  bills: (CheckoutDetail['bills'][number] & { lines: CheckoutPrintLine[]; linesTotal: number })[];
  /** 储值支付带上这笔消费前后的会员余额 */
  payments: (CheckoutPayment & { balance: { before: WalletBalance; after: WalletBalance } | null })[];
  /** 开票二维码（8.3.35 I20）：结账单已完成、能开票的金额大于 0、后台填了对外地址才有；预打单（结账核对）没有 */
  invoiceQr: import('./sales-invoices').CheckoutInvoiceQr | null;
}

export function receiptPaid(data: { status: CheckoutPrint['status']; payments: readonly Pick<CheckoutPayment, 'method' | 'amount'>[] }) {
  if (data.status !== 'completed') return null;
  const cash = data.payments.filter((payment) => isCashLike(payment.method));
  if (!cash.length) return null;
  return cash.reduce((sum, payment) => sum + payment.amount, 0);
}

// ── 业务单据打到小票机（v0.7.28 ⑥，docs/SCHEDULE_FINISH.md 第 7 节，N7）──

/**
 * 要打的单据：结账单、退款单、交班表（按编号），日结单（按营业日；80mm 汇总，完整的 A4 日结单照旧用浏览器打印）；
 * 杯贴（按点单号，店主 2026-12-12）打到标签打印机，一杯一张
 */
export type PrintDoc =
  | { type: 'checkout'; id: number }
  | { type: 'refund'; id: number }
  | { type: 'shift'; id: number }
  | { type: 'settlement'; date: string }
  | { type: 'cup_labels'; orderNo: string };
export const PRINT_DOC_TYPES = ['checkout', 'refund', 'shift', 'settlement', 'cup_labels'] as const;
export type PrintDocType = (typeof PRINT_DOC_TYPES)[number];
export const PRINT_DOC_LABELS: Record<PrintDocType, string> = { checkout: '结账单', refund: '退款单', shift: '交班表', settlement: '日结单', cup_labels: '杯贴' };
/** 这种单据打到哪种打印机：杯贴打到标签打印机，别的打到小票打印机 */
export const printerKindOf = (type: PrintDocType): PrintPrinterKind => (type === 'cup_labels' ? 'label_printer' : 'printer');

export const PRINT_PRINTER_KINDS = ['printer', 'label_printer'] as const;
export type PrintPrinterKind = (typeof PRINT_PRINTER_KINDS)[number];

/** 「打到小票机 / 标签机」能选的打印机：启用的、配好了地址的小票打印机（或标签打印机） */
export interface PrintPrinter {
  id: number;
  code: string;
  name: string;
  area: string;
  status: 'unknown' | 'online' | 'offline' | 'error';
  statusCode: string | null;
  paperWidth: 58 | 80;
  /** 标签打印机才有：后台登记的标签宽高（毫米）与指令 */
  label?: { widthMm: number; heightMm: number; language: 'tspl' | 'escpos' };
  /** 这台排队、等恢复的单子有几张 */
  waiting: number;
}

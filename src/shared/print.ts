import type { CheckoutDetail, CheckoutPayment } from './checkout';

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
  /** 结账那一刻这一行的单项打折（8.2.1；8.2.8 / 8.2.19 的含餐、自助、首杯赠也是）：折后收多少、哪条规则；没打折为 null */
  lineDiscount?: { finalAmount: number; rule: import('./dining-meals').AutoDiscountRule | null } | null;
}

export interface WalletBalance {
  principal: number;
  bonus: number;
}

export interface CheckoutPrint extends Omit<CheckoutDetail, 'bills' | 'payments'> {
  bills: (CheckoutDetail['bills'][number] & { lines: CheckoutPrintLine[]; linesTotal: number })[];
  /** 储值支付带上这笔消费前后的会员余额 */
  payments: (CheckoutPayment & { balance: { before: WalletBalance; after: WalletBalance } | null })[];
  /** 开票二维码（8.3.35 I20）：结账单已完成、能开票的金额大于 0、后台填了对外地址才有；预打单（结账核对）没有 */
  invoiceQr: import('./sales-invoices').CheckoutInvoiceQr | null;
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

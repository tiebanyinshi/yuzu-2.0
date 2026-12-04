// 8.0.21 开票申请（销项，docs/FINANCE_V8021.md 第 3 节，CW-B / CW2 / CW13–CW15）：前后端共用。

export const INVOICE_SOURCE_TYPES = ['checkout', 'recharge', 'ar_collection'] as const;
export type InvoiceSourceType = (typeof INVOICE_SOURCE_TYPES)[number];
export const INVOICE_SOURCE_LABELS: Record<InvoiceSourceType, string> = { checkout: '结账单', recharge: '会员充值', ar_collection: '协议单位回款' };

export const SALES_INVOICE_STATUSES = ['requested', 'issued', 'rejected', 'voided'] as const;
export type SalesInvoiceStatus = (typeof SALES_INVOICE_STATUSES)[number];
export const SALES_INVOICE_STATUS_LABELS: Record<SalesInvoiceStatus, string> = { requested: '申请中', issued: '已开', rejected: '已驳回', voided: '已作废' };

export type InvoiceTitleType = 'personal' | 'company';
export const INVOICE_TITLE_TYPE_LABELS: Record<InvoiceTitleType, string> = { personal: '个人', company: '单位' };
export type SalesInvoiceKind = 'normal' | 'special';
export const SALES_INVOICE_KIND_LABELS: Record<SalesInvoiceKind, string> = { normal: '普通发票', special: '增值税专用发票' };

/** 税号：统一社会信用代码 18 位，老税号 15、17、20 位，数字与大写字母 */
export const TAX_NO_PATTERN = /^[0-9A-Z]{15,20}$/;

export interface SalesInvoice {
  id: number;
  requestNo: string;
  sourceType: InvoiceSourceType;
  sourceId: number;
  sourceNo: string;
  amountCents: number;
  titleType: InvoiceTitleType;
  title: string;
  taxNo: string;
  email: string;
  phone: string;
  invoiceKind: SalesInvoiceKind;
  note: string;
  status: SalesInvoiceStatus;
  invoiceNo: string | null;
  invoiceDate: string | null;
  hasFile: boolean;
  /** manual 手工开好登记；sending 已交给服务商、还没回来；其余是服务商（mock 为模拟） */
  issuedVia: string | null;
  providerRef: string | null;
  rejectReason: string | null;
  voidReason: string | null;
  version: number;
  requestedByName: string;
  requestedAt: string;
  handledByName: string | null;
  handledAt: string | null;
  voidedByName: string | null;
  voidedAt: string | null;
  /** 来源已反结账、作废（已开的要红冲：作废后重新申请，CW15） */
  sourceVoided: boolean;
  /** 结账单在申请或开票以后退了款，这张的金额超过现在可开的（没开的处理时拦下、要驳回重申；已开的要红冲后重开，Codex 审查 0edd8df 后补） */
  sourceReduced: boolean;
  /** 谁申请的（8.3.35 I20）：staff 前台、财务在系统里 / qr 客人扫结账单上的开票码 */
  requestedVia: InvoiceRequestedVia;
}

export type InvoiceRequestedVia = 'staff' | 'qr';
export const INVOICE_REQUESTED_VIA_LABELS: Record<InvoiceRequestedVia, string> = { staff: '前台申请', qr: '客人扫码' };

/** 申请页要的：来源的情况、可开金额、这一笔现在的申请与历史 */
export interface InvoiceSourceInfo {
  type: InvoiceSourceType;
  id: number;
  no: string;
  date: string;
  /** 来源的实收里能开票的部分（CW13） */
  invoiceableCents: number;
  /** 说明可开金额怎么来的（例如「去掉储值 ¥30.00」） */
  basis: string[];
  voided: boolean;
  /** 会员姓名、协议单位名称（单位抬头可以带出来） */
  partyName: string;
  active: SalesInvoice | null;
  history: SalesInvoice[];
}

export interface SalesInvoiceList {
  rows: SalesInvoice[];
  counts: { requested: number; issued: number; sending: number; redFlag: number };
  /** 开票服务商：off 没接；mock 模拟；live 正式（8.0.21 没有） */
  providerMode: 'off' | 'mock' | 'live';
}

// ── 结账单开票二维码（8.3.35 I20、D5，docs/CASHIER_V8326.md 第 23 节）──

/** 扫码页的路径：对外地址 + 这一段 + 令牌 */
export const INVOICE_QR_PATH = '/p/invoice/';
/** 令牌：32 位十六进制（迁移 816 的默认值） */
export const INVOICE_QR_TOKEN = /^[0-9a-f]{32}$/;
/** 后台填的对外地址：http(s)://主机[:端口][/路径]，不带问号、井号 */
export const INVOICE_QR_BASE_URL = /^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/;
export const INVOICE_QR_BASE_URL_MAX = 200;

/** 开票码的内容；对外地址没填的不出码 */
export function invoiceQrUrl(base: string, token: string): string {
  return `${base.replace(/\/+$/, '')}${INVOICE_QR_PATH}${token}`;
}

/** 客人扫码页看到的这一笔（只有门店、单号、时间与可开金额；不给消费明细、会员与手机号） */
export interface InvoiceQrView {
  storeName: string;
  checkoutNo: string;
  checkoutAt: string;
  businessDate: string;
  /** 已反结账：不能开 */
  voided: boolean;
  /** 现在能开多少（现金类实收减退款，与前台申请同一个口径） */
  invoiceableCents: number;
  /** 这一笔现在的申请（申请中、已开）；只给抬头与进度，邮箱、手机号、税号不回给页面 */
  active: InvoiceQrRequest | null;
  /** 最近一张被驳回的（客人改了重新申请） */
  lastRejected: { requestNo: string; reason: string } | null;
}

export interface InvoiceQrRequest {
  requestNo: string;
  status: 'requested' | 'issued';
  titleType: InvoiceTitleType;
  title: string;
  invoiceKind: SalesInvoiceKind;
  amountCents: number;
  invoiceNo: string | null;
  invoiceDate: string | null;
  /** 开好的发票文件能下载 */
  hasFile: boolean;
  requestedAt: string;
}

/** 打印结账单带的开票码（已反结账、能开的金额是 0、后台没填对外地址、8.3.35 以前的结账单都没有） */
export interface CheckoutInvoiceQr {
  url: string;
  invoiceableCents: number;
}

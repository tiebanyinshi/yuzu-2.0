// 8.0.21 开票申请（销项，docs/FINANCE_V8021.md 第 3 节，CW-B / CW2 / CW13–CW15）：前后端共用。

import type { VoidTrail } from './doc-trail';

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

export interface SalesInvoice extends VoidTrail {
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
  version: number;
  requestedByName: string;
  requestedAt: string;
  handledByName: string | null;
  handledAt: string | null;
  /** 来源已反结账、作废（已开的要红冲：作废后重新申请，CW15） */
  sourceVoided: boolean;
  /** 结账单在申请或开票以后退了款、充值退了储值，这张的金额超过现在可开的（没开的处理时拦下、要驳回重申；已开的要红冲后重开，Codex 审查 0edd8df 后补） */
  sourceReduced: boolean;
  /** 谁申请的（8.3.35 I20）：staff 前台、财务在系统里 / qr 客人扫柚子的开票码 / allinpay_qr 客人扫小票上的通联开票码（TL28） */
  requestedVia: InvoiceRequestedVia;
  /** 交给通联开的（TL28）：通联那边的进度；没交过通联的是 null */
  allinpay: SalesInvoiceAllinpay | null;
}

export type InvoiceRequestedVia = 'staff' | 'qr' | 'allinpay_qr';
export const INVOICE_REQUESTED_VIA_LABELS: Record<InvoiceRequestedVia, string> = { staff: '前台申请', qr: '客人扫码', allinpay_qr: '客人扫通联码' };

/** 一张申请在通联那边的进度（docs/ALLINPAY.md 第 13 节） */
export interface SalesInvoiceAllinpay {
  /** 交给通联时的单号 */
  orderNo: string | null;
  /** 通联最近回的状态（ISSUE_ACCEPTED、ISSUED、ISSUE_FAILED……；queued 等交、submitted 交了还不知道收到没有） */
  status: string | null;
  /** 页面上的说法（「通联开票中」「通联开失败」「冲红中」……） */
  label: string;
  /** 开失败、冲红失败的原因 */
  error: string | null;
  /** 冲红中：申请了冲红、通联还没回已冲红 */
  reversing: boolean;
  reverseReason: string | null;
}

/** 通联状态 → 页面上的说法 */
export function allinpayStateLabel(a: { status: string | null; reversing: boolean; sending: boolean; issued: boolean }): string {
  if (a.reversing) return a.status === 'REVERSE_ACCEPTED' ? '冲红中（通联已受理）' : '冲红中（已交通联）';
  if (a.status === 'REVERSE_FAILED') return '通联冲红失败';
  if (a.status === 'REVERSED') return '通联已冲红';
  if (a.issued) return '通联已开';
  if (a.status === 'ISSUE_FAILED') return '通联开失败';
  if (a.status === 'none' && !a.sending) return '通联没收到';
  if (!a.sending) return '没交通联';
  if (a.status === 'queued') return '马上交通联';
  if (a.status === 'ISSUE_ACCEPTED') return '通联开票中';
  return '已交通联，等回话';
}

// ── 通联开票设置（TL29–TL31、TL34，财务 → 开票 → 通联开票设置）──

/** 一类开票内容（3.11 商品行）：名称、税收分类编码、税率（万分之一）、优惠政策、单位 */
export interface EinvoiceItem {
  goodsName: string;
  taxCode: string;
  /** 税率，万分之一（600 = 6%）；null 是还没填（不交通联） */
  ratePermyriad: number | null;
  /** 优惠政策标识（4 不征税、3 免税……）；没有是 null */
  policyCode: number | null;
  unit: string;
}

export interface EinvoiceRules {
  /** 总开关：开了才交通联开、才在小票上印通联开票码（还要运行环境 ALLINPAY_EINVOICE=on） */
  enabled: boolean;
  /** 结账小票印通联开票码（客人自助） */
  printQr: boolean;
  /** 前台登记抬头以后自动交通联开（记「等交」，一分钟以内由每分钟任务交；不用财务点） */
  autoIssue: boolean;
  /** 结账单、协议单位回款开的内容 */
  service: EinvoiceItem;
  /** 会员充值开的内容（预付卡销售，不征税，TL30） */
  recharge: EinvoiceItem;
  /** 发票备注（最多 100 字，可空） */
  remark: string;
}

/** 通联支持的税率（万分之一）：0、1%、1.5%、3%、5%、6%、9%、10%、11%、13%、16%、17% */
export const EINVOICE_RATES = [0, 100, 150, 300, 500, 600, 900, 1000, 1100, 1300, 1600, 1700] as const;
/** 优惠政策标识（通联 3.11）：常用的几种 */
export const EINVOICE_POLICY_LABELS: Record<number, string> = { 1: '简易征收', 3: '免税', 4: '不征税', 8: '按 3% 简易征收', 9: '按 5% 简易征收' };
/** 税收分类编码：19 位数字 */
export const EINVOICE_TAX_CODE = /^\d{19}$/;

/** 默认（待确认 TL29、TL30）：洗浴服务按「其他居民日常服务」，税率不预设；充值按「预付卡销售」不征税 */
export const DEFAULT_EINVOICE_RULES: EinvoiceRules = {
  enabled: false,
  printQr: true,
  autoIssue: true,
  service: { goodsName: '洗浴服务', taxCode: '3070599000000000000', ratePermyriad: null, policyCode: null, unit: '次' },
  recharge: { goodsName: '预付卡销售', taxCode: '6010000000000000000', ratePermyriad: 0, policyCode: 4, unit: '' },
  remark: '',
};

/** 设置页要的：设置本身 + 运行环境接没接（ALLINPAY_EINVOICE）+ 能不能交 */
export interface EinvoiceSettingsView {
  rules: EinvoiceRules;
  /** 运行环境接了通联开票（ALLINPAY_EINVOICE=on 且门店收银的通联参数配齐） */
  configured: boolean;
  /** 通联环境：prod 正式（真开票）/ test 测试 */
  env: 'prod' | 'test' | null;
  /** 现在会不会交通联：configured、总开关开、两类内容的税率都填了 */
  active: boolean;
  /** 不会交的原因（给页面显示） */
  blockers: string[];
  /** 客人扫码开了、但这张结账单已有发票的（重复开票，TL32） */
  duplicates: EinvoiceDuplicate[];
  /** 超时退回后旧号又查到已开，尚未查到冲红 */
  lateIssues: { orderNo: string; requestNo: string; detectedAt: string }[];
}

export interface EinvoiceDuplicate {
  qrId: number;
  checkoutId: number;
  checkoutNo: string;
  invoiceNo: string;
  issuedCents: number;
  /** 这张结账单现在那张申请（申请中 / 已开） */
  activeRequestNo: string | null;
  createdAt: string;
}

/**
 * 结账单、充值上直接显示的开票状态（CZT13）：none 未开票；requested 申请中；sending 已交服务商等结果；issued 已开；
 * red 已开、来源后来反结账或退了款（要红冲）；reversing 已交通联冲红、还没回
 */
export type InvoiceMarkState = 'none' | 'requested' | 'sending' | 'issued' | 'red' | 'reversing';
export const INVOICE_MARK_LABELS: Record<InvoiceMarkState, string> = {
  none: '未开票',
  requested: '开票申请中',
  sending: '开票中',
  issued: '已开票',
  red: '已开票，要红冲',
  reversing: '冲红中',
};
export interface InvoiceMark {
  state: InvoiceMarkState;
  requestNo: string | null;
  invoiceNo: string | null;
  /** 申请 / 开出的金额 */
  amountCents: number | null;
}
/**
 * 放不放「开票」按钮：null 是没有能开的、也没申请过（反结账、作废、整单免单、退完了的），不放——点开只有「不能申请开票」
 * （试营业前排查，2026-12-31）；申请过、开过的照旧能看；这个列表没带开票状态（undefined）的照旧放
 */
export const canOpenInvoice = (mark: InvoiceMark | null | undefined): boolean => mark !== null;

// ── 开票对账表（CZT13，财务 → 开票 → 对账表）──

/** 一次最多看几天 */
export const INVOICE_RECON_MAX_DAYS = 92;

/** 一天或合计。可开 = 充值实收 − 退储值 + 结账可开 = 已开 − 多开 + 没开 */
export interface InvoiceReconSums {
  /** 充值实收 */
  rechargeCents: number;
  /** 其中退储值退掉的（记在充值那一天） */
  rechargeRefundedCents: number;
  /** 结账单可开的：现金类收款减去退款，反结账的不算；储值付的不在这里（充值时开） */
  checkoutCents: number;
  invoiceableCents: number;
  /** 已开的发票金额（记在充值、结账那一天，不按开票日） */
  issuedCents: number;
  /** 已开里超过现在可开的（要红冲的） */
  overCents: number;
  /** 还没开的；其中申请中的 */
  uninvoicedCents: number;
  requestedCents: number;
  redCount: number;
}
export interface InvoiceReconDay extends InvoiceReconSums {
  date: string;
}
/** 对账表里的一笔 */
export interface InvoiceReconItem {
  type: 'checkout' | 'recharge';
  id: number;
  no: string;
  date: string;
  receivedCents: number;
  refundedCents: number;
  invoiceableCents: number;
  issuedCents: number;
  overCents: number;
  uninvoicedCents: number;
  requestedCents: number;
  /** 反结账的结账单 */
  voided: boolean;
  mark: InvoiceMark | null;
  invoiceDate: string | null;
  title: string | null;
}
/** 同一个号码登记在几张有效的发票上（升级前登记的、服务商回来的），要核对 */
export interface InvoiceNoDuplicate {
  invoiceNo: string;
  requests: { requestNo: string; sourceType: InvoiceSourceType; sourceNo: string; amountCents: number }[];
}
export interface InvoiceRecon {
  from: string;
  to: string;
  days: InvoiceReconDay[];
  totals: InvoiceReconSums;
  /** 区间里要红冲的逐笔 */
  red: InvoiceReconItem[];
  /** 全部有效发票里号码重复的（不限区间） */
  duplicates: InvoiceNoDuplicate[];
}

/** 数电票号码：20 位数字，全国唯一；老的纸票、电子票号码（8 位）只在同一个开票主体里比 */
export const DIGITAL_INVOICE_NO = /^\d{20}$/;

/**
 * 一笔充值还有效的发票（docs/WALLET_LOTS.md 第 11 节）：已开、没作废、没红冲的。退储值前核对用。
 * issued 已开；reversing 已交通联冲红、还没回已冲红（这时发票仍然有效）；sending 已交给服务商、结果没回来（可能已经开出，按有效算）
 */
export interface ActiveRechargeInvoice {
  rechargeId: number;
  requestId: number;
  requestNo: string;
  state: 'issued' | 'reversing' | 'sending';
  /** 发票号码；sending 时还没有 */
  invoiceNo: string | null;
  invoiceDate: string | null;
  amountCents: number;
}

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
  /** providerFailed：交通联开失败、一直查不到，改回了申请中的；reversing：冲红中（TL28） */
  counts: { requested: number; issued: number; sending: number; redFlag: number; providerFailed: number; reversing: number };
  /** 开票服务商：off 没接；mock 模拟；live 正式 */
  providerMode: 'off' | 'mock' | 'live';
  /** 交给哪家开：allinpay 通联全电发票（TL28，异步：交了以后柚子每分钟查回）/ mock 模拟 / null 没接 */
  provider: 'allinpay' | 'mock' | null;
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
  /** yuzu 柚子自己的开票页（8.3.35）/ allinpay 通联的开票码（TL28，客人微信扫、发票进卡包） */
  provider: 'yuzu' | 'allinpay';
}

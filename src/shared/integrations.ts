// 对外接口（8.0.21，docs/INTEGRATIONS_V8021.md）：前后端共用的类型与门店开关。
// 模式（off / mock / live）只由运行环境决定（服务端 integrations/config.ts）；门店开关在后台「对外接口」里改，默认开（功能开关默认开，店主 2026-11-14）。

export type IntegrationMode = 'off' | 'mock' | 'live';
export const INTEGRATION_MODE_LABELS: Record<IntegrationMode, string> = { off: '没配置', mock: '模拟（只在开发、测试）', live: '已配置，等联调' };

export interface IntegrationSwitches {
  /** 结账、充值的「扫码收款」 */
  payTerminal: boolean;
  /** 结账登记团购券时向平台验券 */
  platformVoucher: boolean;
  /** 平台验券每天自动对账的时间（HH:MM，营业日切换之后） */
  voucherReconcileAt: string;
}
export const DEFAULT_INTEGRATION_SWITCHES: IntegrationSwitches = { payTerminal: true, platformVoucher: true, voucherReconcileAt: '06:10' };

// ── 扫码收款（CW-G） ──
export type PayProvider = 'wechat' | 'alipay';
/** 交易记录上的收款方式：扫付款码的微信、支付宝，加上推到通联 POS 刷卡的银行卡（docs/ALLINPAY.md 第 7 节，迁移 1031） */
export type PayTxProvider = PayProvider | 'bank_card';
export type PayPurpose = 'checkout' | 'recharge';
/**
 * 扫码收款被什么用掉：结账、充值；团员结账离场（店主 2026-12-13 CX89，迁移 943）、锁牌外出收预付（AW3，迁移 956）收的记成各张牌的预付，
 * 交易记成被这次离场 / 外出用掉
 */
export type PayConsumeKind = PayPurpose | 'team_leave' | 'away_lock';
export type PayTxStatus = 'paying' | 'paid' | 'failed' | 'closed';
export const PAY_TX_STATUS_LABELS: Record<PayTxStatus, string> = { paying: '支付中', paid: '已到账', failed: '没付成', closed: '已撤单' };
export type PayRefundStatus = 'pending' | 'done' | 'failed' | 'offline';
export const PAY_REFUND_STATUS_LABELS: Record<PayRefundStatus, string> = { pending: '退款中', done: '已原路退回', failed: '退款失败', offline: '线下已退' };

export interface PayRefundView {
  id: number;
  txId: number;
  outRefundNo: string;
  amountCents: number;
  reason: string;
  status: PayRefundStatus;
  providerRefundNo: string | null;
  failReason: string | null;
  offlineNote: string | null;
  /** 收银台改版 CX56：线下已退时实际怎么退的（8.4 以前的为空） */
  offlineMethod: PayOfflineMethod | null;
  refundNo: string | null;
  staffName: string;
  createdAt: string;
}

/** POS 刷卡那一笔推到了哪台 POS、POS 回来的凭证（卡号只有后四位） */
export interface PayTxPos {
  cashId: string;
  /** 这台 POS 在店里怎么叫；配置里已经没有这台的是 null */
  terminalName: string | null;
  /** 门店系统还在等 POS 回结果（推单的那次调用还没回来，最长约 90 秒） */
  waiting: boolean;
  cardTail: string | null;
  traceNo: string | null;
  issuer: string | null;
}

export interface PayTxView {
  id: number;
  outTradeNo: string;
  provider: PayTxProvider;
  purpose: PayPurpose;
  amountCents: number;
  status: PayTxStatus;
  providerTradeNo: string | null;
  paidAt: string | null;
  failReason: string | null;
  refundCents: number;
  /** 用在哪：结账单号 / 充值单号；没入账为空 */
  consumed: { kind: PayConsumeKind; id: number; docNo: string } | null;
  /**
   * 收银台改版 CX54：扫码时为哪几张手牌（桌）收的；入账时要结其中的，别的要值班经理授权（pay_tx_reuse）。
   * 空 = 不限（8.4.44 以前的、充值的）
   */
  scope?: { visitIds: number[]; tagCodes: string[]; tableSessionIds: number[]; tableNames: string[] } | null;
  /** 谁扫的（CX55：收银员 30 分钟内、本班内能退自己扫的） */
  staffId: number;
  staffName: string;
  createdAt: string;
  refunds: PayRefundView[];
  /** POS 刷卡的（provider 是 bank_card）才有 */
  pos?: PayTxPos | null;
}

/** 收银台推单到 POS（通联云MIS）现在能不能用、能推到哪几台 */
export interface PayPosStatus {
  mode: IntegrationMode;
  /** 有能用的实现（模拟的，或配好了云MIS 的） */
  usable: boolean;
  terminals: { cashId: string; name: string }[];
}

/**
 * POS 推单没结果的一笔，「确认没收」最早在推单以后多久（推单那次调用最长等约 95 秒，没回来之前不能断定）。
 * 确认没收要先去 POS 查一次，查到刷成了的照到账记，不作废
 */
export const POS_VOID_AFTER_MS = 100_000;

/** 通联每天对账（docs/ALLINPAY.md 第 9 节）：本店记的没收成、通联那边对不上的一笔 */
export interface PayReconcileMismatch {
  id: number;
  outTradeNo: string;
  provider: PayTxProvider;
  amountCents: number;
  /** 本店记的状态 */
  ours: string;
  /** 通联查回的状态 */
  theirs: string;
  note: string;
}

/** 通联每天对账一个营业日的结果 */
export interface PayReconcileDay {
  date: string;
  /** 对完的时刻 */
  at: string;
  /** 本店记到账的，按收款方式：笔数、金额（分）、已退（分），对通联结算单用 */
  paid: { provider: PayTxProvider; count: number; cents: number; refundCents: number }[];
  /** 去通联查了几笔（本店记没收成、还在支付中的） */
  checked: number;
  /** 查了 3 次通联都没回话（断网、超时、回包验不过）的笔数 */
  unreachable: number;
  mismatchCount: number;
  /** 最多 50 笔 */
  mismatches: PayReconcileMismatch[];
}

export interface PayTerminalStatus {
  mode: IntegrationMode;
  /** 现在有能用的实现（模拟的，或配好了通联的）；只配了还没接的（「已配置，等联调」）是 false。平台验券的状态不带这一项 */
  usable?: boolean;
  enabled: boolean;
  /** 收银台改版 CX74：通道能用时此刻的故障（调用失败、支付中卡住）；没有是 null */
  fault?: string | null;
  /** 收银台改版 CX74：此刻能不能手工登记微信 / 支付宝（结账、充值；通道正常且后台开关开着时不能） */
  manualAllowed?: boolean;
}

/** 扫码收款现在能不能用（按钮显不显示）：门店开着，并且有能用的实现 */
export function scanPayUsable(s: PayTerminalStatus | undefined | null): boolean {
  return !!s && s.enabled && (s.usable ?? s.mode === 'mock');
}

/** 收银台改版 CX55：收银员能退自己扫的扫码收款的时限（还要在扫码时的那个班次里）；其余要「原路退回」权限（值班经理以上） */
export const SCAN_SELF_REFUND_MINUTES = 30;
/** 收银台改版 CX56：原路退回失败、改成「线下已退」时实际怎么退的 */
export const PAY_OFFLINE_METHODS = ['cash', 'wechat', 'alipay', 'bank_card', 'other'] as const;
export type PayOfflineMethod = (typeof PAY_OFFLINE_METHODS)[number];
/** CX56：原路退回失败时的提示——钱还在支付方，不要另给客人现金 */
export const PAY_REFUND_FAILED_HINT = '原路退回没成功：钱还在支付方那边，不要另给客人现金；稍后点「重试」，或请值班经理在商户后台退了以后登记「线下已退」';

/** 付款码：微信 18 位（10–15 开头）、支付宝 16–24 位（25–30 开头）；这里只核对是数字、长度合理 */
export const AUTH_CODE_PATTERN = /^\d{16,24}$/;

// ── 平台验券（CW-H） ──
export type VoucherPlatform = 'meituan' | 'douyin';
export const VOUCHER_PLATFORMS: readonly VoucherPlatform[] = ['meituan', 'douyin'];
export type VerificationStatus = 'verifying' | 'verified' | 'failed' | 'cancelled' | 'recorded';
export const VERIFICATION_STATUS_LABELS: Record<VerificationStatus, string> = { verifying: '核销中', verified: '已核销', failed: '没核销成', cancelled: '已撤销核销', recorded: '已转补录' };

export interface VoucherPreview {
  platform: VoucherPlatform;
  code: string;
  dealName: string;
  faceCents: number;
  settleCents: number;
  quantity: number;
}

export interface VerificationView {
  id: number;
  platform: VoucherPlatform;
  code: string;
  dealName: string;
  faceCents: number;
  settleCents: number;
  quantity: number;
  status: VerificationStatus;
  verifyNo: string | null;
  failReason: string | null;
  /** 用在哪张结账单；没用为空 */
  checkout: { id: number; checkoutNo: string } | null;
  redemptionNo: string | null;
  staffName: string;
  createdAt: string;
  verifiedAt: string | null;
  /** 撤销核销已经占住、还没有结果（正在问平台，或上一次平台没回应）：不能用、不能转补录，可以再点撤销 */
  cancelling: boolean;
}

export type ReconIssueKind = 'platform_only' | 'system_only' | 'amount_diff';
export const RECON_ISSUE_LABELS: Record<ReconIssueKind, string> = { platform_only: '平台有、系统没有', system_only: '系统有、平台没有', amount_diff: '金额不同' };
export interface PlatformReconIssue {
  id: number;
  platform: VoucherPlatform;
  businessDate: string;
  kind: ReconIssueKind;
  code: string;
  dealName: string;
  platformCents: number | null;
  systemCents: number | null;
  systemRef: string;
  resolvedByName: string | null;
  resolvedAt: string | null;
  resolveNote: string | null;
}
export interface PlatformReconRun {
  id: number;
  platform: VoucherPlatform;
  businessDate: string;
  ok: boolean;
  error: string | null;
  platformLines: number;
  systemLines: number;
  issues: number;
  staffName: string | null;
  createdAt: string;
}

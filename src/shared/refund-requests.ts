// 退储值审批（店主 2026-12-24、12-25；docs/WALLET_LOTS.md 第 6 节；CZT7、CZT8）。前后端共用。
//
//   · 超过界限、不能原路退、开过发票要放行的，走申请单：收银员提交 → 财务核对 → 店主批准 → 办理；三步不能是同一个人；
//   · 不能原路退的批准以后是「待打款」：财务从公司账户转账，填流水号、传凭证才算退完。

import type { PaymentMethod } from './labels';
import type { LotRefundReasonKind } from './lot-refunds';
import type { RefundPlanLine } from './member-refunds';
import type { OaAttachment } from './oa';

export const REFUND_REQUEST_STATUSES = ['submitted', 'reviewed', 'approved', 'awaiting_payment', 'done', 'rejected', 'withdrawn'] as const;
export type RefundRequestStatus = (typeof REFUND_REQUEST_STATUSES)[number];
export const REFUND_REQUEST_STATUS_LABELS: Record<RefundRequestStatus, string> = {
  submitted: '待财务核对',
  reviewed: '待店主批准',
  approved: '待办理',
  awaiting_payment: '待打款',
  done: '已退完',
  rejected: '已驳回',
  withdrawn: '已撤回',
};
/** 还没办完的：锁着要退的余额，同一位会员只能有一张 */
export const OPEN_REFUND_REQUEST_STATUSES = ['submitted', 'reviewed', 'approved', 'awaiting_payment'] as const satisfies readonly RefundRequestStatus[];

export const REFUND_REQUEST_EVENTS = ['submit', 'review', 'approve', 'reject', 'withdraw', 'complete', 'pay'] as const;
export type RefundRequestEventKind = (typeof REFUND_REQUEST_EVENTS)[number];
export const REFUND_REQUEST_EVENT_LABELS: Record<RefundRequestEventKind, string> = {
  submit: '提交申请',
  review: '财务核对',
  approve: '店主批准',
  reject: '驳回',
  withdraw: '撤回',
  complete: '办理退款',
  pay: '打款',
};

/** 照原收款方式退；财务从公司账户转账 */
export type RefundRequestRoute = 'original' | 'transfer';

/** 为什么要审批：累计超过界限、不能原路退、开过发票没红冲要店主放行 */
export interface ApprovalNeed {
  kind: 'amount' | 'route' | 'invoice';
  text: string;
}

const DAY = 86_400_000;
/** 累计从哪个营业日算起（含当天）：30 天就是今天和前 29 天，第 31 天不算 */
export function refundWindowStart(businessDate: string, days: number): string {
  return new Date(Date.parse(`${businessDate}T00:00:00Z`) - (Math.max(1, days) - 1) * DAY).toISOString().slice(0, 10);
}
/** 从充值那天到今天过了几天（按营业日） */
export function daysSince(date: string, today: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / DAY);
}
/** 累计超没超：界限以内（含刚好等于）当场授权；0 = 每笔都审批 */
export const overApprovalLimit = (total: number, limit: number): boolean => limit === 0 || total > limit;

/** 收款人和付款人是不是同一个名字（去掉空格再比） */
export const samePerson = (a: string, b: string): boolean => a.replace(/\s/g, '') === b.replace(/\s/g, '');
/** 银行账号只露后四位：不负责核对、打款的人看这个 */
export const maskAccount = (account: string): string => (account.length <= 4 ? account : `**** ${account.slice(-4)}`);

/** 申请单上存的退款明细（提交时算好的） */
export interface RefundRequestLot {
  lotId: number;
  docNo: string;
  date: string;
  /** 充了多少、花了多少、退多少、转收入、作废赠金（分） */
  paid: number;
  spent: number;
  out: number;
  converted: number;
  bonusVoid: number;
}
export interface RefundRequestPlan {
  lots: RefundRequestLot[];
  lines: RefundPlanLine[];
  out: number;
  converted: number;
  clawback: number;
  bonusVoid: number;
  /** 客人原因、门店原因，和花掉的赠金有没有从退款里扣：核对、批准的人看得懂金额怎么来的 */
  reasonKind: LotRefundReasonKind;
  bonusDeducted: boolean;
}

/** 此刻这个人能对这张单做什么（服务端算，页面照着显示按钮；提交时服务端再核对一次） */
export type RefundRequestAction = 'review' | 'approve' | 'reject' | 'withdraw' | 'complete' | 'pay';

export interface RefundRequestView {
  id: number;
  requestNo: string;
  memberId: number;
  memberNo: string;
  memberName: string;
  mode: 'latest' | 'all';
  reasonName: string;
  note: string;
  amount: number;
  plan: RefundRequestPlan;
  needs: ApprovalNeed[];
  route: RefundRequestRoute;
  payerName: string;
  payeeName: string;
  payeeBank: string;
  /** 只有提交人、财务、店主看得到全部，别人只看后四位 */
  payeeAccount: string;
  payeeReason: string;
  status: RefundRequestStatus;
  requestedByName: string;
  requestedAt: string;
  businessDate: string;
  bankRef: string;
  refundId: number | null;
  refundNo: string | null;
  actions: RefundRequestAction[];
  /** 轮到这个人处理，但因为前面的步骤是他做的不能处理：写明原因 */
  notice: string | null;
  events: { id: number; kind: RefundRequestEventKind; actorName: string; note: string; createdAt: string }[];
  vouchers: OaAttachment[];
  /** 线上充值的那一行此刻能不能交给门店系统原路退回（待办理时才查） */
  onlineRoute: boolean;
}
export interface RefundRequestList {
  /** 新规则启用了没有（没启用时没有申请单） */
  enabled: boolean;
  /** 等我处理的 */
  todo: RefundRequestView[];
  /** 其余最近的 100 张 */
  others: RefundRequestView[];
}

/** 每日核对：当场授权退的一张 */
export interface RefundCheckRow {
  refundId: number;
  refundNo: string;
  memberId: number;
  memberNo: string;
  memberName: string;
  principal: number;
  bonus: number;
  reason: string;
  operatorName: string;
  approverName: string;
  createdAt: string;
  lines: { method: PaymentMethod; amount: number; ref: string }[];
  /** 最近一次核对；没核对过为空 */
  check: { result: 'ok' | 'issue'; note: string; byName: string; at: string } | null;
  /** 自己办的、自己授权的不能自己核对 */
  mine: boolean;
}
export interface RefundCheckList {
  enabled: boolean;
  /** 门店系统此刻的营业日（选日期最晚到这一天） */
  today: string;
  date: string;
  /** 启用以来，这一天以外还没核对完的日子（最早的在前，最多 31 天） */
  otherDates: { date: string; count: number }[];
  rows: RefundCheckRow[];
}

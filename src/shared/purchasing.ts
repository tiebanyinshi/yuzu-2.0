// 采购单、供应商货款与付款：前后端共用的类型与中文名称。金额为分，数量为 milli。

import type { ApprovalBrief } from './approvals';
import type { ContractCheckResult } from './contracts';
import type { ApprovalLog, DocRef, Ref, ReplenishMode } from './inventory';
import type { DocTrail, VoidTrail } from './doc-trail';
import type { ImageRef } from './requests';

export const PO_STATUSES = ['draft', 'submitted', 'returned', 'approved', 'cancelled', 'closed'] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

export const PO_STATUS_LABELS: Record<PoStatus, string> = {
  draft: '草稿',
  submitted: '待确认',
  returned: '已退回修改',
  approved: '已确认',
  cancelled: '已撤回',
  closed: '已关闭',
};

/** 到货进度（按合格实收计算，拒收与未到不算） */
export type ReceivingState = 'none' | 'partial' | 'full';
export const RECEIVING_LABELS: Record<ReceivingState, string> = { none: '未到货', partial: '部分到货', full: '已到齐' };

/** 与最近一次同口径成交价的比较 */
export interface PriceCompare {
  /** 比较对象：同物料（即同规格）、同采购单位与换算、同价格口径的最近一次已生效收货 */
  baseline: { priceCents: number; docId: number; docNo: string; docDate: string; supplierName: string } | null;
  /** 变化百分比（两位小数）；没有可比历史时为 null，不计算 */
  changePercent: number | null;
}

/** 采购单行还算数的订购量（库存单位）：订购减去部门已经终止的；还要到的 = 这个数 − 已收 */
export const poLineDue = (l: { baseQtyMilli: number; stoppedMilli?: number }) => l.baseQtyMilli - (l.stoppedMilli ?? 0);

export interface PoLine {
  id: number;
  lineNo: number;
  materialId: number;
  materialCode: string;
  materialName: string;
  specification: string;
  decimals: number;
  purchaseQtyMilli: number;
  purchaseUnit: string;
  inventoryUnit: string;
  factorMilli: number;
  baseQtyMilli: number;
  /** 部门终止、不再要的（库存单位，docs/DEPT_ITEMS.md 第 4 节）：还要到的 = 订购 − 已终止 − 已收；数量、金额照原来的不改 */
  stoppedMilli: number;
  priceCents: number;
  amountCents: number;
  note: string;
  /** 规格（v0.7.8） */
  spec: string;
  /** 来自哪几行需求（v0.7.8，转采购单时带上；同一物料的几行需求可以合并成一行） */
  requests: PoLineRequest[];
  /** 图片（v0.7.8） */
  images: ImageRef[];
  /** 已合格实收（库存单位）；称重物料可以比订购数量多出容差（v0.7.13） */
  receivedMilli: number;
  /** 称重物料（#14，v0.7.13） */
  weighed: boolean;
  compare: PriceCompare;
  /** 数量拆解（8.2.32 R3，docs/V8232_PROCUREMENT.md 第 2 节）：订 / 已收 / 拒收 / 已领 / 未到，各段点开看单据；只在详情接口里有 */
  breakdown: PoLineBreakdown;
  /** 到货待补发（8.2.32 R1）：这一行合并的需求行里到了货、还没补发给部门的（数量是需求行的单位）；只在详情接口里有 */
  pendingReissue: PoLinePendingReissue[];
}

export interface PoLinePendingReissue {
  lineId: number;
  requestId: number;
  requestNo: string;
  departmentName: string;
  pendingMilli: number;
  unit: string;
}

/** 采购单行的一张收货单（只算已生效的）：合格实收、拒收与原因、其中供应商要补发的（待补）、待判（库存单位） */
export interface PoLineReceiptRef {
  id: number;
  docNo: string;
  docDate: string;
  qtyMilli: number;
  rejectedMilli: number;
  rejectReason: string;
  redeliverMilli: number;
  holdMilli: number;
}

/** 采购单行到货后补发给部门的领料单（只算已生效的；数量按库存单位） */
export interface PoLineIssueRef {
  id: number;
  docNo: string;
  docDate: string;
  qtyMilli: number;
  requestId: number;
  requestNo: string;
  /** 部门签收了 */
  signed: boolean;
}

/**
 * 采购单行的数量拆解（8.2.32 R3）。数量都是库存单位（千分之一）。
 *   · 已收 = 合格实收；拒收 = 各收货单拒收合计（原因列在 rejectReasons）；已领 = 到货补发给部门的领料单（LY）合计（是已收里的一部分）；
 *   · 未到 = 订 − 已收 −（拒收 − 还要再来的），见 notArrivedMilli（待判不减，Codex 审查 4acb976 的 P2（待判））；采购单关闭了为 0（剩下的不再到，closedShortMilli 记着关掉了多少）。
 */
export interface PoLineBreakdown {
  orderedMilli: number;
  /** 部门终止、不再要的（docs/DEPT_ITEMS.md 第 4 节）：未到里已经减掉 */
  stoppedMilli: number;
  receivedMilli: number;
  rejectedMilli: number;
  /** 拒收原因（去重，按第一次出现的先后） */
  rejectReasons: string[];
  /** 拒收里还要再来的：收货时记的待补（8.1.51）加上 8.2.32 第二批「要求补发」的 */
  expectedAgainMilli: number;
  /** 其中收货时记的待补 */
  redeliverMilli: number;
  /** 待判 / 待检、暂不入库的（8.2.6） */
  holdMilli: number;
  issuedMilli: number;
  notArrivedMilli: number;
  /** 采购单关闭时没到、也不再到的 */
  closedShortMilli: number;
  receipts: PoLineReceiptRef[];
  issues: PoLineIssueRef[];
  /** 拒收后处理（8.2.32 R2）：拒收待处理、补发中、按实收关闭 */
  reject: PoLineRejectState;
}

export const REJECT_FOLLOWUP_KINDS = ['reissue_requested', 'closed_as_rejected'] as const;
export type RejectFollowUpKind = (typeof REJECT_FOLLOWUP_KINDS)[number];
export const REJECT_FOLLOWUP_LABELS: Record<RejectFollowUpKind, string> = { reissue_requested: '要求补发', closed_as_rejected: '按实收关闭' };

/** 一次拒收后处理（要求补发 / 按实收关闭），只追加 */
export interface PoLineRejectFollowUp {
  id: number;
  kind: RejectFollowUpKind;
  /** 这一次处理的拒收数量（库存单位） */
  qtyMilli: number;
  summary: string;
  receipt: { id: number; docNo: string };
  byName: string;
  at: string;
}

/**
 * 采购单行拒收后的状态（8.2.32 R2）：
 *   · pending 拒收待处理：有还没处理的拒收（拒收 − 收货时记的待补 − 处理过的），采购单还开着；
 *   · reissue_pending 补发中：要求过补发、还没到齐；
 *   · closed_as_rejected：按实收关闭了；none：没有要处理的。
 */
export interface PoLineRejectState {
  state: 'none' | 'pending' | 'reissue_pending' | 'closed_as_rejected';
  /** 拒收待处理的数量（库存单位） */
  pendingMilli: number;
  /** 拒收待处理的摘要（要求补发、按实收关闭预填，不可改）：物料 拒收 N 单位（原因），关联 RK… */
  pendingSummary: string;
  /** 待处理的拒收在哪几张收货单上 */
  pendingReceipts: { id: number; docNo: string }[];
  /** 要求补发的合计（库存单位）：算回「未到」 */
  reissueRequestedMilli: number;
  followUps: PoLineRejectFollowUp[];
}

/** 关闭原因类别（8.2.32 R2）；以前关的单为空，照原来的文字显示 */
export const PO_CLOSE_KINDS = ['out_of_stock', 'rejected', 'demand_cancelled', 'other'] as const;
export type PoCloseKind = (typeof PO_CLOSE_KINDS)[number];
export const PO_CLOSE_KIND_LABELS: Record<PoCloseKind, string> = { out_of_stock: '缺货', rejected: '拒收不合格-按实收结束', demand_cancelled: '需求取消', other: '其他' };

/**
 * 未到（8.2.32 R3）：订 − 已收 −（拒收 − 还要再来的），不小于 0。
 * 拒收了、供应商不再补的不算「未到」（店主文档 R3 的例子：已收 900 / 拒收 100 / 未到 0）；记了待补（或第二批「要求补发」）的那部分照样算未到。
 * 待判不减（Codex 审查 4acb976 的 P2（待判））：待判验完合格的是另做一张收货单入库，那张单和原来的待判之间没有关联，
 * 分不出哪些待判已经处理了；减掉历史待判会把验完入库的那部分算两遍、未到少算（订 100、50 全待判、再收 50 合格 → 未到 0，其实还有 50 没到）。
 * 所以待判在入库以前照样算在未到里（未到只会多算、不会少算），待判一段另外写出来提示。
 * 采购单按单收货「还能收多少」照旧是 订 − 已收，不受这里影响。
 */
export function notArrivedMilli(b: { orderedMilli: number; receivedMilli: number; rejectedMilli: number; expectedAgainMilli: number }): number {
  const settledReject = Math.max(0, b.rejectedMilli - b.expectedAgainMilli);
  return Math.max(0, b.orderedMilli - b.receivedMilli - settledReject);
}

/** 采购单行对应的需求行（v0.7.8） */
export interface PoLineRequest {
  lineId: number;
  requestId: number;
  requestNo: string;
  departmentName: string;
  name: string;
  qtyMilli: number;
  unit: string;
  /** 部门终止这一行：等采购确认、或已经终止（少要多少，需求行的单位）；没有为 null */
  stop: { status: 'pending' | 'approved'; reason: string; qtyMilli: number } | null;
}

export interface PoRevision {
  revision: number;
  changedByName: string;
  changedAt: string;
  snapshot: {
    supplierName: string;
    channel?: string | null;
    totalCents: number;
    lines: { materialName: string; spec?: string; purchaseQtyMilli: number; purchaseUnit: string; priceCents: number; amountCents: number; imageIds?: number[] }[];
    /** 自购信息与票据（8.2.13 Codex 审查后补：改版会换掉票据，旧版的凭证留在这里；8.2.13 以前的版本、供应商采购没有） */
    self?: {
      reason: SelfReason;
      reasonNote: string;
      channel: string;
      handlerId: number;
      handlerName: string;
      payMethod: SelfPayMethod;
      boughtOn: string | null;
      receiptImageIds: number[];
    } | null;
  };
}

// ───────────────────────── 自购（8.2.13，《采购模块需求补充》R3，docs/V8213_SELF_PURCHASE.md） ─────────────────────────

export const PURCHASE_METHODS = ['supplier', 'self'] as const;
export type PurchaseMethod = (typeof PURCHASE_METHODS)[number];
export const PURCHASE_METHOD_LABELS: Record<PurchaseMethod, string> = { supplier: '供应商采购', self: '自购' };
export const SELF_REASONS = ['no_supplier', 'urgent', 'petty', 'other'] as const;
export type SelfReason = (typeof SELF_REASONS)[number];
export const SELF_REASON_LABELS: Record<SelfReason, string> = { no_supplier: '无供应商可供', urgent: '应急', petty: '零星采购', other: '其他' };
export const SELF_PAY_METHODS = ['employee_advance', 'petty', 'company_transfer', 'other'] as const;
export type SelfPayMethod = (typeof SELF_PAY_METHODS)[number];
export const SELF_PAY_METHOD_LABELS: Record<SelfPayMethod, string> = { employee_advance: '员工垫付后报销', petty: '备用金', company_transfer: '对公转账', other: '其他' };
/**
 * 自购超过这个金额（分）加一级店主复核的默认值（PS5：文档没给金额，先按报销原来的门槛 2,000 元）。
 * 8.2.13 之后（不改版本号）在「采购规则」里可改（`PurchaseRules.selfOwnerReviewCents`），这里只作默认
 */
export const SELF_REVIEW_CENTS = 200_000;

export interface SelfPurchaseInfo {
  reason: SelfReason;
  reasonNote: string;
  /** 购买渠道 / 商家名称（不是供应商档案） */
  channel: string;
  handler: Ref;
  payMethod: SelfPayMethod;
  boughtOn: string | null;
  receiptImages: { id: number; url: string }[];
}

/** 列表、详情上「供应商」那一栏：自购写「自购 · 渠道」 */
export const partyLabel = (supplierName: string | null, self: { channel: string } | null) => (self ? `自购 · ${self.channel}` : (supplierName ?? ''));

export interface PurchaseOrder {
  id: number;
  docNo: string;
  status: PoStatus;
  /** 供应商采购的供应商；自购为空（8.2.13） */
  supplier: Ref | null;
  purchaseMethod: PurchaseMethod;
  /** 自购信息（供应商采购为空） */
  self: SelfPurchaseInfo | null;
  /** 采购途径（v0.7.29，E1）；v0.7.29 以前的单据为空 */
  channel: ChannelRef | null;
  /** 从哪张询价单转来的（v0.7.29，E5） */
  sourcing: { id: number; docNo: string; status: 'open' | 'awarded' | 'cancelled' } | null;
  /** 挂的合同（v0.7.31，C9）与超价、超量时写的原因；按合同单价表核对的结果（没挂合同为空） */
  contract: { id: number; contractNo: string; title: string } | null;
  contractNote: string;
  contractCheck: ContractCheckResult | null;
  orderDate: string;
  expectedDate: string | null;
  note: string;
  priceBasis: string;
  revision: number;
  backfill: boolean;
  backfillReceipt: DocRef | null;
  /** 补单采购单事后补合同的人与时刻（8.1.10，CK20） */
  contractAddedByName: string | null;
  contractAddedAt: string | null;
  /** 急采要补合同、还没补上时的期限（8.1.10，CK19）：只在详情接口里有 */
  contractDue?: { dueOn: string; daysLeft: number } | null;
  createdBy: number;
  createdByName: string;
  /** 系统建的（自动补货的草稿）：还是草稿时，能编制采购单的人都可以撤掉 */
  createdBySystem: boolean;
  createdAt: string;
  approvedByName: string | null;
  approvedAt: string | null;
  returnedReason: string | null;
  closedByName: string | null;
  closedAt: string | null;
  closeReason: string | null;
  /** 关闭原因类别（8.2.32 R2）；以前关的单为空 */
  closeKind: PoCloseKind | null;
  isSynthetic: boolean;
  lines: PoLine[];
  receiving: ReceivingState;
  /** 下单金额（采购承诺） */
  totalCents: number;
  /** 已确认收货金额 */
  receivedCents: number;
  /** 退货抵了本单收货的部分（v0.7.12 起：挂账的按 return_applied_cents，现付的整笔） */
  returnCreditCents: number;
  /** 本单退货里没抵到收货、还可以抵扣 / 退款的退货余额（在供应商的可抵扣里，不从本单扣；v0.7.12） */
  returnBalanceCents: number;
  /** 已登记付款：核销到本单收货的已确认付款，加上预付款、退货余额核销到本单收货的（v0.7.12） */
  paidCents: number;
  /** 本单未付 = 已确认收货 − 退货抵扣 − 已付（与应付未结清一致） */
  unpaidCents: number;
  receipts: (DocRef & { docDate: string; amountCents: number; priceFix?: boolean })[];
  revisions: PoRevision[];
  approvals: ApprovalLog[];
  /** 审批中心（v0.7.30）：在审的审批单，没有在审的取最近一张；从没走过审批中心的为空 */
  approval: ApprovalBrief | null;
  /** 报销情况（v0.7.29）：现付的采购单在费用报销里报，这里列报在哪几张、还有几行没报 */
  reimbursement: import('./expenses').PoReimbursement;
  /**
   * 现在能不能撤回（8.0.1）：草稿、待确认、退回的，与提交即确认（没经过人审批）的已确认采购单，都要还没有收货、报销、发票、三单放行
   * （8.0.2 起待确认、退回的也核对发票与三单放行）；撤回的人还要是创建人或能确认采购单的
   */
  withdrawable: boolean;
}

export interface PoSummary extends Pick<
  PurchaseOrder,
  'id' | 'docNo' | 'status' | 'purchaseMethod' | 'channel' | 'orderDate' | 'expectedDate' | 'totalCents' | 'receivedCents' | 'revision' | 'backfill' | 'receiving' | 'createdByName' | 'createdAt'
> {
  /** 自购的写「自购 · 渠道」（8.2.13） */
  supplierName: string;
  supplierId: number | null;
  lineCount: number;
  summary: string;
  /** 紧急程度（8.2.12 R2）：关联需求单里最急的那张；没关联需求单的为空 */
  priority: 'urgent' | 'high' | 'normal' | null;
  /** 有拒收待处理（8.2.32 R2）：列表标「拒收待处理」 */
  rejectPending: boolean;
}

// ───────────────────────── 货款与付款 ─────────────────────────

export const PAYMENT_METHODS = ['bank_transfer', 'wechat', 'alipay', 'cash', 'other'] as const;
export type PayMethod = (typeof PAYMENT_METHODS)[number];
export const PAY_METHOD_LABELS: Record<PayMethod, string> = {
  bank_transfer: '银行转账',
  wechat: '微信',
  alipay: '支付宝',
  cash: '现金',
  other: '其他',
};

export type PayableStatus = 'submitted' | 'returned' | 'confirmed' | 'cancelled' | 'voided';
export const PAYABLE_STATUS_LABELS: Record<PayableStatus, string> = {
  submitted: '待确认',
  returned: '已退回修改',
  confirmed: '已确认',
  cancelled: '已撤回',
  voided: '已冲销',
};

/** 一笔可以付款核销的货款：已生效收货单或已确认的期初未付 */
export interface OpenItem {
  kind: 'receipt' | 'opening';
  id: number;
  docNo: string;
  date: string;
  /** 货款（收货确认金额 / 期初未付金额） */
  amountCents: number;
  /** 退货扣款抵到这笔货款的部分（v0.7.12 起只算抵到的，多出来的是退货单的退货余额） */
  creditCents: number;
  /** 预付款、退货余额核销到这笔货款的（v0.7.12） */
  offsetCents: number;
  /** 已确认付款核销 */
  paidCents: number;
  /** 待确认付款占用（防止两笔付款同时核销同一货款） */
  pendingCents: number;
  /** 还可以核销的金额 = 货款 − 退货抵扣 − 核销 − 已付 − 待确认占用 */
  openCents: number;
  purchaseOrderNo: string | null;
  summary: string;
}

export interface PaymentAllocation {
  id: number;
  kind: 'receipt' | 'opening';
  targetId: number;
  docNo: string;
  amountCents: number;
}

export interface PaymentDoc extends DocTrail {
  id: number;
  docNo: string;
  status: PayableStatus;
  supplier: Ref;
  payDate: string;
  amountCents: number;
  method: PayMethod;
  evidence: string;
  allocations: PaymentAllocation[];
  /** 没核销到具体货款的部分：预付款（v0.7.12） */
  prepaidCents: number;
  /** 预付款已核销、已退款与还可以用的（已确认的付款才有意义） */
  prepayOffsetCents: number;
  prepayRefundedCents: number;
  prepayAvailableCents: number;
  approvals: ApprovalLog[];
  /** 审批中心（v0.7.30）：在审的审批单，没有在审的取最近一张；从没走过审批中心的为空 */
  approval: ApprovalBrief | null;
}

export interface OpeningPayableDoc extends DocTrail {
  id: number;
  docNo: string;
  status: PayableStatus;
  supplier: Ref;
  asOfDate: string;
  amountCents: number;
  /** 已核销金额（已确认付款） */
  paidCents: number;
  /** 预付款、退货余额核销到这笔期初未付的（v0.7.12） */
  offsetCents: number;
  /** 批量导入的（v0.7.12） */
  importId: number | null;
  approvals: ApprovalLog[];
  /** 审批中心（v0.7.30）：在审的审批单，没有在审的取最近一张；从没走过审批中心的为空 */
  approval: ApprovalBrief | null;
}

/** 供应商余额：期初未付 + 已确认收货货款 − 已确认退货扣款 − 净付款 */
export interface SupplierBalance {
  supplierId: number;
  code: string;
  name: string;
  active: boolean;
  openingCents: number;
  receivedCents: number;
  returnCreditCents: number;
  paidCents: number;
  /** 供应商退款（v0.7.12，冲减付款） */
  refundedCents: number;
  balanceCents: number;
  /** 可抵扣合计：预付款与退货余额还没核销、没退款的（v0.7.12） */
  creditCents: number;
  /** 待确认的付款（不计入余额） */
  pendingPaymentCents: number;
  /** 其中没到期的质保金（v0.7.32，P9）：这家的采购合同里质保段还没到可付、没付清的部分（不超过余额），不算现在该付 */
  warrantyHeldCents: number;
  /** 未结清货款张数 */
  openItemCount: number;
  lastActivity: string | null;
}

export type ApEntryKind = 'opening' | 'receipt' | 'supplier_return' | 'payment' | 'refund';

export interface StatementRow {
  id: number;
  date: string;
  kind: ApEntryKind;
  /** 冲销行：原单类型同上，isVoid 为 true */
  isVoid: boolean;
  docKind: 'inv_doc' | 'payment' | 'opening_payable' | 'supplier_refund';
  docId: number;
  docNo: string;
  amountDeltaCents: number;
  balanceCents: number;
  note: string;
  operatorName: string;
}

export interface Statement {
  supplier: Ref & { code: string };
  from: string;
  to: string;
  priceBasis: string;
  /** 期间开始前的结余 */
  beginCents: number;
  /** 本期净额（冲销已并入对应类别） */
  openingCents: number;
  receivedCents: number;
  returnCreditCents: number;
  paidCents: number;
  refundedCents: number;
  endCents: number;
  rows: StatementRow[];
  openItems: OpenItem[];
  /** 期末还可以核销或退款的预付款、退货余额（v0.7.12） */
  credits: SupplierCredit[];
}

export interface PayablesOverview {
  totals: { openingCents: number; receivedCents: number; returnCreditCents: number; paidCents: number; refundedCents: number; balanceCents: number; creditCents: number; warrantyHeldCents: number };
  suppliers: SupplierBalance[];
  pending: { payments: number; openings: number; purchaseOrders: number };
}

// ───────────────────────── 可抵扣、核销与供应商退款（v0.7.12，docs/SUPPLIER_SETTLEMENT.md） ─────────────────────────

/**
 * 可抵扣：预付款（已确认的付款没核销到具体货款的部分）或退货余额（已生效退货单没抵到原收货单的部分）。
 * 挂账的可以核销到以后的应付或登记退款；现付供应商的退货不记应付，只能登记退款（canOffset 为 false）。
 */
export interface SupplierCredit {
  kind: 'prepayment' | 'return';
  id: number;
  docNo: string;
  date: string;
  /** 付款金额 / 退货扣款 */
  amountCents: number;
  /** 付款核销到货款的 / 退货抵到原收货单的 */
  usedCents: number;
  offsetCents: number;
  refundedCents: number;
  availableCents: number;
  canOffset: boolean;
  summary: string;
}

export type SettlementStatus = 'confirmed' | 'voided';
export const SETTLEMENT_STATUS_LABELS: Record<SettlementStatus, string> = { confirmed: '已生效', voided: '已冲销' };

export interface ApOffsetLine {
  id: number;
  kind: 'receipt' | 'opening';
  targetId: number;
  docNo: string;
  amountCents: number;
}

/** 核销单、供应商退款共同的部分：都是用一笔预付款或退货余额 */
interface ApSettlementDoc extends VoidTrail {
  id: number;
  docNo: string;
  status: SettlementStatus;
  supplier: Ref;
  credit: { kind: 'prepayment' | 'return'; id: number; docNo: string };
  amountCents: number;
  note: string;
  createdByName: string;
  createdAt: string;
  isSynthetic: boolean;
}

/** 核销单：用一笔预付款或退货余额抵扣同一供应商的若干笔应付；不动钱、不记应付流水 */
export interface ApOffsetDoc extends ApSettlementDoc {
  offsetDate: string;
  lines: ApOffsetLine[];
}

/** 供应商退款：供应商把预付款或退货的钱退回来；挂账的记应付流水「供应商退款」 */
export interface SupplierRefundDoc extends ApSettlementDoc {
  refundDate: string;
  method: PayMethod;
  evidence: string;
  postsAp: boolean;
}

// ───────────────────────── 供应商与期初未付批量导入（#16，v0.7.12） ─────────────────────────

/** 物料（8.3.14 FR-04）走自己的导入页（库存 → 物料档案），记录与这两类记在同一张表 */
export type ErpImportKind = 'suppliers' | 'opening_payables' | 'materials';
export const ERP_IMPORT_LABELS: Record<ErpImportKind, string> = { suppliers: '供应商', opening_payables: '期初未付', materials: '物料' };

/** 导入模板的列（第一行是表头，顺序不限，按名称找） */
export const SUPPLIER_IMPORT_COLUMNS = ['编码', '名称', '联系人', '电话', '结算方式', '备注'] as const;
export const OPENING_IMPORT_COLUMNS = ['供应商编码', '金额', '截至日期', '备注'] as const;

export interface ErpImportRowIssue {
  /** 文件里的行号（表头是第 1 行） */
  row: number;
  message: string;
}

export interface ErpImportPreview {
  kind: ErpImportKind;
  fileName: string;
  fileSha256: string;
  encoding: string;
  rowCount: number;
  totalCents: number;
  /** 有问题的行（有任何一行有问题整份不能写入） */
  issues: ErpImportRowIssue[];
  /** 已经导入过同一个文件 */
  duplicateOf: { id: number; createdAt: string; createdByName: string } | null;
  /** 前 20 行预览 */
  sample: Record<string, string>[];
}

export interface ErpImportRecord {
  id: number;
  kind: ErpImportKind;
  fileName: string;
  rowCount: number;
  totalCents: number;
  createdByName: string;
  createdAt: string;
}

// ───────────────────────── 采购规则（v0.7.29 ERP 采购五项，docs/ERP_PURCHASING.md） ─────────────────────────

/** 采购途径：needsNote 的要写途径说明（平台与店铺、市场或门店……） */
export interface PurchaseChannelDef {
  key: string;
  label: string;
  needsNote: boolean;
}

/**
 * 采购途径固定三类（8.0.1 采购组整改 08，CG08，docs/PURCHASING_V801.md）：网购、自采（现采 / 零采）、供应商；
 * 名称不能改、不能加。v0.7.29 起的途径字典（可改名、可加）在迁移 083 里并成这三类，数据库也只认这三个键。
 */
export const PURCHASE_CHANNEL_KEYS = ['online', 'self', 'supplier'] as const;
export type PurchaseChannelKey = (typeof PURCHASE_CHANNEL_KEYS)[number];
export const PURCHASE_CHANNELS: PurchaseChannelDef[] = [
  { key: 'online', label: '网购', needsNote: true },
  { key: 'self', label: '自采（现采/零采）', needsNote: true },
  { key: 'supplier', label: '供应商', needsNote: false },
];
/**
 * 旧的途径键（v0.7.29 的字典：供应商配送 supplier、网购平台 online、批发市场 wholesale、商超门店 store、其他 other 与自加的）按三类算（CG08）：
 * supplier、online 照旧，其余都算自采。已经生效的单据只追加、不改历史，记的还是当时的名称；按三类统计、筛选，
 * 以及供应商档案里旧的默认途径都按这个对应（档案下次保存时存成三类之一）。
 */
export const channelCategory = (key: string | null | undefined): PurchaseChannelKey | null => (!key ? null : key === 'supplier' || key === 'online' ? key : 'self');

/** 没选途径、供应商档案也没设默认途径时按「供应商」 */
export const DEFAULT_CHANNEL_KEY: PurchaseChannelKey = 'supplier';
export const channelLabel = (key: string | null | undefined): string => PURCHASE_CHANNELS.find((c) => c.key === key)?.label ?? '—';

/** 急采分级审批的一档（05，CG05）：合计不超过 maxCents 的由这一档的审批人审（1–5 人或签；没指定的由负责人审） */
export const DEPT_CONFIRM_RULES = ['off', 'threshold', 'all'] as const;
export type DeptConfirmRule = (typeof DEPT_CONFIRM_RULES)[number];
export const DEPT_CONFIRM_RULE_LABELS: Record<DeptConfirmRule, string> = { off: '不要', threshold: '估价达到询价门槛的', all: '全部需求单' };

export interface UrgentTier {
  maxCents: number;
  approverIds: number[];
}
export const URGENT_TIERS_MAX = 3;

export interface PurchaseRules {
  /** 固定三类（读出来总是 PURCHASE_CHANNELS，改不了） */
  channels: PurchaseChannelDef[];
  /** 询价门槛（分，E5）：合计 ≥ 这个金额的采购单第一次提交时要来自已定标的询价单；0 = 不要求 */
  quoteThresholdCents: number;
  /** 定标至少要几家有效报价（E6）；不够的标「单一来源」、由负责人定标 */
  minQuotes: number;
  /** 补货触发天数（E4）：物料没设提醒天数时，可用天数（含在途）少于它就建议补货 */
  reorderDays: number;
  /** 补货目标天数（E4）：建议补到能用这么多天 */
  targetDays: number;
  /**
   * 常用天数（E11，店主 2026-11-14）：补货方式是「自动识别」、又没设提醒的物料，近 REPLENISH_LOOKBACK_DAYS 天里有领用的天数
   * 少于它的看作一次性采购、不提补货。1 = 不按领用次数识别（领过一次就算，同原来）
   */
  regularUseDays: number;
  /** 下单后几天没到货算超期（采购单没填预计到货日时用；账目自检第 9 条）。8.0.1 从费用报销规则挪过来（CG01） */
  arrivalOverdueDays: number;
  /** 每日截单（03，CG03）：开着时截单时间以后（含）提交的需求单当天不能审核通过 */
  cutoffEnabled: boolean;
  /** 截单时间（门店时区，HH:MM） */
  cutoffTime: string;
  /** 需求单转的采购单（04，CG04）：每一行都来自已通过的需求单的，提交即确认，不再走「负责人确认」的默认规则 */
  requestPoDirect: boolean;
  /** 急采分级审批（05，CG05）：按金额从小到大；最高一档就是急采上限 */
  urgentTiers: UrgentTier[];
  /**
   * 部门主管确认（8.0.17，店主 2026-11-13，LC1、LC11）：哪些需求单要部门主管先确认、采购才能审核通过。
   * off 不要；threshold 估价（各行参考价 × 数量，没填参考价的行不算）达到询价门槛的；all 全部。部门没设主管的不拦。
   */
  deptConfirm: DeptConfirmRule;
  /** 采购流程图（8.0.17，LC4）：一个环节等了几天标红；0 = 不标。到货另按预计到货日 / arrivalOverdueDays，审批另认审批中心的超时 */
  flowStallDays: number;
  /** 提需核库（8.1.10，CK8–CK13）：开着时，选了物料、总仓有结存的需求单先由库管核库再进采购审核 */
  stockCheckEnabled: boolean;
  /** 核库时限（小时，CK10）：进「待核库」超过这么久没核完的自动转采购；部门没回替代提议的也按它 */
  stockCheckHours: number;
  /** 急采补合同金额（分，CK18）：急采生效时合计达到它的要补合同；0 = 不要求 */
  urgentContractMinCents: number;
  /** 补合同期限（天，CK19）：从急采生效那天算 */
  contractDueDays: number;
  /** 收货时比上次进价贵多少（%）提醒采购和财务（DA20）；0 = 不提醒 */
  priceAlertPct: number;
  /** 自购店主复核（分，PS5）：自购采购单合计超过它的，负责人之后加一级店主；提交时按当时的值定审批级数 */
  selfOwnerReviewCents: number;
  /** 申购先提交先留货（DA6，docs/DEPT_ASSETS.md 第 7 节）：开着时一提交就按先后留总仓的货；关掉以后已经留的都放出来 */
  stockHoldEnabled: boolean;
  /** 免审批天数（DA7）：常规物资连现有的、在路上的一起不超过这么多天的用量，申购不用审批；0 = 都照原来审批 */
  approvalFreeDays: number;
  /** 备好货几天没领提醒一次，之后库管能放掉（DA6） */
  holdRemindDays: number;
}

/** 默认规则（待确认，E1、E4–E6、CG01、CG03–CG05）：在「采购 → 采购规则」里改 */
export const DEFAULT_PURCHASE_RULES: PurchaseRules = {
  channels: PURCHASE_CHANNELS,
  // 8.0.17 起默认 ¥1,000（店主 2026-11-13，LC2；原来 ¥5,000，迁移 124 把存着旧默认的一起改）
  quoteThresholdCents: 100_000,
  minQuotes: 2,
  reorderDays: 7,
  targetDays: 14,
  regularUseDays: 2,
  arrivalOverdueDays: 7,
  // 截单默认关着（打开后默认 17:00）：升级后审核照旧，采购或店主在「采购 → 采购规则」里打开（CG03）
  cutoffEnabled: false,
  cutoffTime: '17:00',
  requestPoDirect: true,
  urgentTiers: [
    { maxCents: 500_000, approverIds: [] },
    { maxCents: 3_000_000, approverIds: [] },
  ],
  flowStallDays: 2,
  deptConfirm: 'threshold',
  // 8.1.10（店主 2026-11-18，CK10、CK12、CK18、CK19；功能开关默认开）
  stockCheckEnabled: true,
  stockCheckHours: 24,
  urgentContractMinCents: 2_000_000,
  contractDueDays: 15,
  // 自购超过 ¥2,000 加店主复核（PS5，8.2.13 起；之后在采购规则里可改）
  selfOwnerReviewCents: SELF_REVIEW_CENTS,
  priceAlertPct: 10,
  // 部门资产 E 线（店主 2026-12-25，DA6、DA7）
  stockHoldEnabled: true,
  approvalFreeDays: 30,
  holdRemindDays: 3,
};

/** 急采上限：分级的最高一档 */
export const urgentCapOf = (rules: Pick<PurchaseRules, 'urgentTiers'>): number => rules.urgentTiers[rules.urgentTiers.length - 1]?.maxCents ?? 0;
/** 急采合计落在哪一档（第几档，从 0 起）；超过最高一档返回 -1 */
export const urgentTierIndex = (rules: Pick<PurchaseRules, 'urgentTiers'>, amountCents: number): number => rules.urgentTiers.findIndex((t) => amountCents <= t.maxCents);

/** 单据上记的采购途径：键与当时的名称、途径说明 */
export interface ChannelRef {
  key: string;
  label: string;
  note: string;
}

/** 「网购平台 · 某某旗舰店」；没记的显示「—」 */
export function channelText(c: ChannelRef | null | undefined): string {
  if (!c) return '—';
  return c.note ? `${c.label} · ${c.note}` : c.label;
}

// ───────────────────────── 补货建议（v0.7.29 ERP 采购五项④，docs/ERP_PURCHASING.md 第 5 节） ─────────────────────────

export interface ReplenishLine {
  materialId: number;
  code: string;
  name: string;
  specification: string;
  inventoryUnit: string;
  purchaseUnit: string;
  factorMilli: number;
  decimals: number;
  /** 总仓结存（库存单位） */
  stockMilli: number;
  /** 在途：没撤回、没关闭的采购单还没收到的（补单除外） */
  inTransitMilli: number;
  /** 欠着没扣的（8.0.20：销售 / 出品扣料库存不够时留着的净数，总仓）：算可用数量时已经减掉 */
  owedMilli: number;
  /** 在途来自哪几张采购单 */
  openPos: string[];
  /** 日均用量（库存单位，近 N 天）；没有用量为 null */
  dailyUsageMilli: number | null;
  /** (结存 + 在途 − 欠着没扣的) ÷ 日均用量，一位小数 */
  daysOfCover: number | null;
  /** 档案里的补货方式（迁移 161；建议里的只会是自动识别或常备）与它的版本号：改补货方式时带上版本号，对不上拒绝 */
  mode: ReplenishMode;
  modeRev: number;
  /** cover：可用天数不足；low_stock：没有用量、低于提醒数量 */
  reason: 'cover' | 'low_stock';
  /** 触发天数（物料的提醒天数，或规则的补货触发天数）与补到的天数 */
  triggerDays: number | null;
  targetDays: number | null;
  lowStockMilli: number | null;
  /** 建议采购数量（采购单位，整包装）与折成的库存数量 */
  suggestedPurchaseMilli: number;
  suggestedBaseMilli: number;
  /** 单价（每采购单位）：最近一次同口径成交价，没有用参考价 */
  priceCents: number | null;
  priceSource: 'last' | 'ref' | null;
  amountCents: number | null;
}

/** 自动识别看近多少天的领用（E11）：固定 90 天，每月领一次的耗材也认得出来；日均用量照旧按「可用天数的用量统计」 */
export const REPLENISH_LOOKBACK_DAYS = 90;

/** 没提补货的原因：on_demand 档案里定了按需采购；asset 建过资产卡片；sporadic 近期只领过一两次、看作一次性采购 */
export type ReplenishSkipWhy = 'on_demand' | 'asset' | 'sporadic';

/**
 * 这个物料要不要提补货（E9、E10）：返回 null = 照常按用量 / 提醒数量算；否则是不提的原因。
 * 常备的一直提；按需采购的不提；自动识别依次看——设了提醒天数或提醒数量的算常备（人已经说了要备货），
 * 档案里已经标明是消耗品的算常备（consumable：台面日耗品、管效期、称重；8.0.20 起挂了在用用料的也算），
 * 建过资产卡片的不提，近期有领用的天数不到「常用天数」的不提。
 */
export function replenishSkipWhy(
  m: { replenishMode: ReplenishMode; coverDays: number | null; lowStockMilli: number | null; consumable: boolean; hasAsset: boolean; useDays: number },
  regularUseDays: number,
): ReplenishSkipWhy | null {
  if (m.replenishMode === 'on_demand') return 'on_demand';
  if (m.replenishMode === 'stock') return null;
  if (m.coverDays !== null || (m.lowStockMilli !== null && m.lowStockMilli > 0)) return null;
  if (m.consumable) return null;
  if (m.hasAsset) return 'asset';
  return m.useDays < regularUseDays ? 'sporadic' : null;
}

/** 本来会提、识别为不用补的物料（E12）：页面列在「没提补货的」里，可以一键改补货方式 */
export interface ReplenishSkipped {
  materialId: number;
  code: string;
  name: string;
  specification: string;
  inventoryUnit: string;
  stockMilli: number;
  inTransitMilli: number;
  /** 欠着没扣的（同建议行） */
  owedMilli: number;
  /** 档案里的补货方式与它的版本号（改补货方式时带上版本号，对不上拒绝） */
  mode: ReplenishMode;
  modeRev: number;
  why: ReplenishSkipWhy;
  /** 近 lookbackDays 天里有领用的天数与最近一次的日期 */
  useDays: number;
  lastUsedOn: string | null;
  /** 建过的资产卡片：编号最小的一张与张数 */
  assetNo: string | null;
  assetCount: number;
}

export interface ReplenishGroup {
  /** 物料的默认供应商，没设的取最近一次收货的供应商；都没有为空（要先选供应商） */
  supplier: Ref | null;
  lines: ReplenishLine[];
  /** 看不到单价的人为空（8.3.14 FR-08） */
  totalCents: number | null;
}

export interface ReplenishSuggestions {
  windowDays: number;
  reorderDays: number;
  targetDays: number;
  /** 常用天数与识别窗口（E11） */
  regularUseDays: number;
  lookbackDays: number;
  /** 真正建议的种数（不含 skipped） */
  count: number;
  groups: ReplenishGroup[];
  /** 本来会提、识别为不用补的（E12） */
  skipped: ReplenishSkipped[];
}

// ───────────────────────── 询价比价与定标（v0.7.29 ERP 采购五项⑤，docs/ERP_PURCHASING.md 第 6 节） ─────────────────────────

export type SourcingStatus = 'open' | 'awarded' | 'cancelled';
export const SOURCING_STATUS_LABELS: Record<SourcingStatus, string> = { open: '询价中', awarded: '已定标', cancelled: '已撤销' };

export interface SourcingLine {
  id: number;
  lineNo: number;
  materialId: number;
  materialCode: string;
  materialName: string;
  specification: string;
  purchaseUnit: string;
  inventoryUnit: string;
  factorMilli: number;
  purchaseQtyMilli: number;
  baseQtyMilli: number;
  spec: string;
  /** 最近一次同口径成交价（比价用） */
  baseline: PriceCompare['baseline'];
  /** 来自哪几行需求（v0.7.30：从需求单发起的询价；定标转采购单时一起带到采购单行上） */
  requests: SourcingLineRequest[];
}

/** 单价与它的包装（一个采购单位合多少库存单位，千分之一） */
interface PricedUnit {
  priceCents: number;
  factorMilli: number;
}

/**
 * 采购单这一行是不是超出了中标结果：单价比中标价高（各自折到库存单位再比，换了包装也不比错），或询价单里没有这个物料（award 为空）。
 * 服务端决定要不要负责人确认、编制页提示「提交即确认」用同一处。金额乘换算会超过整数的安全范围，用大整数比。
 */
export const beyondAward = (line: PricedUnit, award: PricedUnit | null | undefined): boolean =>
  !award || BigInt(line.priceCents) * BigInt(award.factorMilli) > BigInt(award.priceCents) * BigInt(line.factorMilli);

/** 询价单行来自的需求行：与采购单行的需求关联同一形状 */
export type SourcingLineRequest = PoLineRequest;

export interface SourcingQuote {
  id: number;
  supplier: Ref;
  status: 'active' | 'withdrawn';
  goodsCents: number;
  freightCents: number;
  /** 综合到价 = 货款合计 + 运费（E7） */
  landedCents: number;
  payTerms: string;
  creditDays: number;
  deliveryDays: number | null;
  validUntil: string | null;
  note: string;
  prices: { lineId: number; priceCents: number; amountCents: number; changePercent: number | null }[];
  /** 有效报价里按综合到价的名次（1 = 最低）；撤下的为空 */
  rank: number | null;
  /** 供应商在报价链接里自己报的（8.0.21 供应商门户）；员工登记的为 false */
  viaLink: boolean;
  /** 采购登记时附的报价截图（店主 2027-01-02，JD6）；图上有价，只有看得到单价的人能打开 */
  images: ImageRef[];
  createdByName: string;
  createdAt: string;
  withdrawReason: string | null;
  withdrawnByName: string | null;
}

/** 一份报价最多附几张截图（与商城成交方案一样） */
export const QUOTE_IMAGES_MAX = 9;

/**
 * 这几份有效报价该由谁定标（店主 2027-01-02，JD6；页面与服务端同一个结论）。数家数时只数有凭据的：供应商自己在报价链接里报的，或采购登记时附了截图的。
 * - open：有凭据的够店里要求的家数，采购、负责人都能定；
 * - lead：报价够家数、有凭据的不够，由负责人定标，不用标「单一来源」；
 * - single：一共就不够家数，照旧标「单一来源」、写原因，由负责人定标。
 * bare 是没有凭据的几家，提示与定标记录里写明。
 */
export function awardGate(
  quotes: readonly { supplier: { name: string }; viaLink: boolean; images: readonly unknown[] }[],
  minQuotes: number,
): { route: 'open' | 'lead' | 'single'; proved: number; bare: string[] } {
  const bare = quotes.filter((q) => !q.viaLink && q.images.length === 0).map((q) => q.supplier.name);
  const proved = quotes.length - bare.length;
  return { route: quotes.length < minQuotes ? 'single' : proved < minQuotes ? 'lead' : 'open', proved, bare };
}

/** 采购想定标、有凭据的报价不够时怎么说：哪里不够，两条路 */
export const noProofText = (g: { proved: number; bare: string[] }, minQuotes: number) =>
  `供应商自己在链接里报的、附了报价截图的只有 ${g.proved} 家，至少要 ${minQuotes} 家。给${g.bare.map((n) => `「${n}」`).join('')}补附报价截图，或请负责人来定标`;

export interface SourcingEvent {
  id: number;
  docNo: string;
  title: string;
  status: SourcingStatus;
  needBy: string | null;
  note: string;
  singleSource: boolean;
  awardedQuoteId: number | null;
  awardReason: string | null;
  awardedByName: string | null;
  awardedAt: string | null;
  cancelReason: string | null;
  createdByName: string;
  createdAt: string;
  lines: SourcingLine[];
  quotes: SourcingQuote[];
  /** 每行最低的有效报价：行 → 报价 */
  lowest: Record<number, number>;
  /** 转出的、没撤回的采购单 */
  purchaseOrder: { id: number; docNo: string; status: PoStatus } | null;
  /** 定标至少要几家有效报价（规则） */
  minQuotes: number;
}

export interface SourcingSummary {
  id: number;
  docNo: string;
  title: string;
  status: SourcingStatus;
  needBy: string | null;
  lineCount: number;
  quoteCount: number;
  summary: string;
  awardedSupplierName: string | null;
  lowestLandedCents: number | null;
  purchaseOrder: { id: number; docNo: string } | null;
  createdByName: string;
  createdAt: string;
}

/** 价格曲线（E8）：近 12 个月的成交价与报价，按日期 */
export interface PriceHistory {
  materialId: number;
  materialName: string;
  points: { date: string; source: 'receipt' | 'quote'; docNo: string; supplierName: string; priceCents: number; purchaseUnit: string; qtyMilli: number | null }[];
}

// ───────────────────────── 供应商比价看板（8.0.1 采购组整改 07，CG07） ─────────────────────────

/** 默认看近多少天 */
export const COMPARE_DEFAULT_DAYS = 90;

/** 一个物料 × 一家供应商：这段时间的价格、品质；单价都按物料现在的采购单位折算 */
export interface SupplierCompareRow {
  materialId: number;
  materialCode: string;
  materialName: string;
  category: string;
  purchaseUnit: string;
  inventoryUnit: string;
  supplierId: number;
  supplierName: string;
  /** 采购次数（已生效的收货单张数）、收货数量（库存单位）、金额 */
  receipts: number;
  receivedMilli: number;
  amountCents: number;
  /** 最近一次的单价与日期 */
  lastPriceCents: number | null;
  lastDate: string | null;
  /** 加权平均、最低、最高单价 */
  avgPriceCents: number | null;
  minPriceCents: number | null;
  maxPriceCents: number | null;
  /** 上一个同样长的时段的平均单价，与比上一个时段涨跌（百分比，两位小数） */
  prevAvgPriceCents: number | null;
  changePercent: number | null;
  /** 退供应商的数量（库存单位）与退货率（百分比，两位小数） */
  returnedMilli: number;
  returnRatePct: number | null;
}

export interface SupplierCompare {
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  rows: SupplierCompareRow[];
  /** 这家供应商合同验收登记的质量问题数（这段时间发现的、没作废的） */
  quality: { supplierId: number; issues: number }[];
  /** 物料这段时间的耗用：领用（总仓发到部门）、直接耗用（库存单位） */
  consumption: { materialId: number; issuedMilli: number; directUsedMilli: number }[];
  /** 能选的品类 */
  categories: string[];
}

/** 待补合同清单的一行（8.1.10 急采后补合同，CK19）：要补合同、还没补上的急采；还没补采购单的 poId 为空 */
export interface UrgentContractDueRow {
  receiptId: number;
  docNo: string;
  docDate: string;
  supplierName: string;
  departmentName: string | null;
  amountCents: number;
  poId: number | null;
  poNo: string | null;
  /** 期限：急采生效那天 + 补合同期限 */
  dueOn: string;
  /** 还剩几天；负数是超期几天 */
  daysLeft: number;
}

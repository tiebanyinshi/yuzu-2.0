// 物料发配记录（8.2.6，《汤崎 ERP｜采购商城模块 需求变更文档 v0.2》第 5、6 章，docs/MALL_V826.md）：
// 部门申请的物料一次给不完的，先给库存里有的（核库领用），剩下的采购到货以后在这里「补发物料」，直到待发配量为 0。

import { formatQty } from './quantity';

export const DISPATCH_TABS = ['open', 'unissued', 'done', 'ended', 'all'] as const;
export type DispatchTab = (typeof DISPATCH_TABS)[number];
export const DISPATCH_TAB_LABELS: Record<DispatchTab, string> = {
  open: '未完成',
  unissued: '未发配申请',
  done: '已完成',
  ended: '已终止',
  all: '全部',
};

export const DISPATCH_RANGES = ['today', 'week', 'month', 'all', 'custom'] as const;
export type DispatchRange = (typeof DISPATCH_RANGES)[number];
export const DISPATCH_RANGE_LABELS: Record<DispatchRange, string> = { today: '今天', week: '近一周', month: '本月', all: '全部', custom: '自定义' };

/** 申请行的发配状态：pending 待发配（库存没有、也没在途）、partial 部分发配、awaiting 待到货（在途）、ready 可发配（库存有）、done 已完成、ended 已终止 */
export const DISPATCH_STATUSES = ['pending', 'partial', 'awaiting', 'ready', 'done', 'ended'] as const;
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number];
export const DISPATCH_STATUS_LABELS: Record<DispatchStatus, string> = {
  pending: '待发配',
  partial: '部分发配',
  awaiting: '待到货',
  ready: '可发配',
  done: '已完成',
  ended: '已终止',
};

export const DISPATCH_KIND_LABELS = { stock: '库存发配', arrival: '到货后发配' } as const;
export type DispatchKind = keyof typeof DISPATCH_KIND_LABELS;

export interface DispatchIssue {
  id: number;
  docId: number;
  docNo: string;
  /** 这一次发配的数量（需求行的单位） */
  qtyMilli: number;
  kind: DispatchKind;
  note: string;
  at: string;
  byName: string;
  /** 领料单作废了：这一条不算已发配 */
  voided: boolean;
}

export interface DispatchRow {
  lineId: number;
  requestId: number;
  docNo: string;
  source: string;
  departmentId: number;
  departmentName: string;
  requesterName: string;
  submittedAt: string;
  name: string;
  details: string;
  /** 申请行的单位 */
  unit: string;
  materialId: number | null;
  materialName: string | null;
  /** 物料的库存单位（库存可发量、在途量按它写） */
  inventoryUnit: string | null;
  /** 申请行的单位能换算成库存单位：inventory 一样、purchase 是采购单位、null 换不了（补发时另填库存单位的数量） */
  unitMode: 'inventory' | 'purchase' | null;
  /** 1 采购单位 = 多少库存单位（千分之一）：下了单的是下单时的，没下单的是物料档案现在的 */
  factorMilli: number | null;
  /** 下单以后物料档案改过采购单位或装箱数：补发照 factorMilli（下单时的）出库 */
  packChanged: boolean;
  appliedMilli: number;
  issuedMilli: number;
  pendingMilli: number;
  /** 总仓按先申请先给分到这一行的可发量（库存单位） */
  availableMilli: number;
  /** 给这一行留好的（库存单位，docs/DEPT_ASSETS.md 第 7 节）；没排队的（以前的单、单位换不成的）为空 */
  heldMilli: number | null;
  /** released 没来领、放掉了；buy 等自己的采购到货 */
  holdPaused: 'released' | 'buy' | null;
  /** 关联采购单还没到的（库存单位） */
  inTransitMilli: number;
  expectedDate: string | null;
  lastIssue: DispatchIssue | null;
  issueCount: number;
  status: DispatchStatus;
  /** 时间筛选用的时间：最近一次发配，没发过的按申请提交时间 */
  activityAt: string;
}

export interface DispatchBoard {
  rows: DispatchRow[];
  counts: Record<DispatchTab, number>;
  /** 从哪天起记（升级到 8.2.6 那天；之前的需求单照原来手工开领料单） */
  since: string | null;
  truncated: boolean;
}

export interface DispatchDetail {
  row: DispatchRow;
  issues: DispatchIssue[];
}

// ───────────────────────── 到货补发（8.2.32 R1，docs/V8232_PROCUREMENT.md 第 3 节） ─────────────────────────

/** 部门领料单的来源：需求单从总仓原有库存发（核库领用等）/ 采购到货后补发 / 库管手工开的 */
export const ISSUE_SOURCE_TYPES = ['stock_check', 'arrival_reissue', 'manual'] as const;
export type IssueSourceType = (typeof ISSUE_SOURCE_TYPES)[number];
export const ISSUE_SOURCE_LABELS: Record<IssueSourceType, string> = { stock_check: '需求单从库存发（核库领用）', arrival_reissue: '采购到货补发', manual: '手工开单' };

/** 一张领料单的来源（单据详情里显示） */
export interface IssueSource {
  type: IssueSourceType;
  request: { id: number; docNo: string } | null;
  receipt: { id: number; docNo: string } | null;
}

export interface ReissueReceipt {
  id: number;
  docNo: string;
  docDate: string;
}

/**
 * 一行需求的到货与补发（数量都是需求行的单位）：
 * 到货 = 对应采购单行的合格实收分到这一行的（只算采购腿，合并下单按先申请先给）；待补发 = min(到货 − 已补发，申请 − 已发配)。
 */
export interface ReissueLine {
  lineId: number;
  lineNo: number;
  requestId: number;
  docNo: string;
  name: string;
  unit: string;
  departmentId: number;
  departmentName: string;
  requesterName: string;
  /** 需求单的收货地点（商城来的单才有） */
  deliveryAddress: string;
  materialId: number | null;
  materialName: string | null;
  inventoryUnit: string | null;
  unitMode: 'inventory' | 'purchase' | null;
  /** 1 采购单位 = 多少库存单位（千分之一）：下了单的是下单时的（采购单行上存的） */
  factorMilli: number | null;
  /** 下单以后物料档案改过采购单位或装箱数：到货、补发都照 factorMilli（下单时的）算 */
  packChanged: boolean;
  /** 总仓现在的结存（库存单位） */
  stockMilli: number | null;
  appliedMilli: number;
  /** 核库腿：从原有库存发的 */
  stockLegMilli: number;
  arrivedMilli: number;
  reissuedMilli: number;
  /** 已发配（核库腿 + 补发，领料单作废的不算） */
  issuedMilli: number;
  pendingMilli: number;
  po: { id: number; docNo: string; lineId: number } | null;
  /** 对应采购单行已生效的收货单（先后顺序，最后一张是最近的） */
  receipts: ReissueReceipt[];
  /** 发齐了、领料单都签收了 */
  completed: boolean;
  /** 还没签收的领料单张数 */
  unsignedCount: number;
}

/** 装箱数改过时写给库管看的一句：照下单时的换算，这次一共出多少（没改过的不用写，返回空串） */
export function orderedPackText(l: Pick<ReissueLine, 'unit' | 'inventoryUnit' | 'factorMilli' | 'packChanged'>, qtyMilli: number | null): string {
  if (!l.packChanged || !l.factorMilli) return '';
  const total = qtyMilli ? `，这次出 ${formatQty(Math.ceil((qtyMilli * l.factorMilli) / 1000))} ${l.inventoryUnit}` : '';
  return `下单时 1 ${l.unit} = ${formatQty(l.factorMilli)} ${l.inventoryUnit}，物料档案后来改过：照下单时的算${total}。`;
}

export interface ReissueResult {
  doc: { id: number; docNo: string };
  line: ReissueLine;
}

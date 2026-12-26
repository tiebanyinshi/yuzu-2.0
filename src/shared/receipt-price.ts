// 入库价格（店主 2026-12-25「库管要管入库价格呀」，docs/DEPT_ASSETS.md 第 6 节）：前后端共用的规则与类型。
//
// 谁看得到：原来看得到单价的人（seesPrices）照旧；另有「看、核对入库价格」的人（库管）只看得到收货单据上的价。
// 按采购单收：和采购单不一样的，先按采购价入账，采购确认后另开一张差价单补差；没有采购单：库管按票据填，空着按参考价。

import { PRICE_VIEW_PERMISSIONS, seesPrices } from './inventory';

export type ReceiptPricePermission = (typeof PRICE_VIEW_PERMISSIONS)[number] | 'inventory.receiptPrice';
/** 收货时看得到、填得了入库价格 */
export const seesReceiptPrices = (has: (p: ReceiptPricePermission) => boolean): boolean => seesPrices(has) || has('inventory.receiptPrice');

export const PRICE_DIFF_STATUSES = ['pending', 'accepted', 'rejected', 'cancelled', 'voided'] as const;
export type PriceDiffStatus = (typeof PRICE_DIFF_STATUSES)[number];
export const PRICE_DIFF_STATUS_LABELS: Record<PriceDiffStatus, string> = {
  pending: '等采购确认',
  accepted: '已按实际价',
  rejected: '按采购价',
  cancelled: '已撤回',
  voided: '差价已冲销',
};

/** 一行收货的价格差；看不到价格的人金额是空的 */
export interface ReceiptPriceDiff {
  id: number;
  docId: number;
  lineId: number;
  materialName: string;
  purchaseUnit: string;
  /** 采购单价与送货单上的实际价（分 / 采购单位） */
  poPriceCents: number | null;
  actualPriceCents: number | null;
  status: PriceDiffStatus;
  note: string;
  raisedByName: string;
  raisedAt: string;
  handledByName: string | null;
  handledAt: string | null;
  handleNote: string;
  /** 已确认：差额（涨为正、降为负）与差价单 */
  deltaCents: number | null;
  adjustDoc: { id: number; docNo: string } | null;
  /** 当前的人能不能确认、撤回 */
  can: { decide: boolean; cancel: boolean };
}

/** 有等确认的价格差的收货单（采购的待办） */
export interface PendingPriceDoc {
  docId: number;
  docNo: string;
  docDate: string;
  supplierName: string | null;
  purchaseOrderNo: string | null;
  diffs: ReceiptPriceDiff[];
}

/** 收货时给没有采购单的行参考的价：上一次的进价与物料参考价（分 / 现在的采购单位） */
export interface ReceiptPriceHint {
  materialId: number;
  refPriceCents: number | null;
  last: { priceCents: number; docDate: string; supplierName: string } | null;
}

/** 比上次贵到要提醒的程度了吗：0 = 不提醒 */
export const isPriceAlert = (changePercent: number | null, alertPct: number): boolean => alertPct > 0 && changePercent !== null && changePercent >= alertPct;

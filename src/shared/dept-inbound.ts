// 部门入库（店主 2026-12-25 放行，docs/DEPT_ASSETS.md 第 6.2 节）：直接送到部门的、自己买的。前后端共用的类型与规则。

export const DEPT_INBOUND_KINDS = ['direct', 'self'] as const;
export type DeptInboundKind = (typeof DEPT_INBOUND_KINDS)[number];
export const DEPT_INBOUND_KIND_LABELS: Record<DeptInboundKind, string> = { direct: '直接送到部门', self: '自己买的' };

export const DEPT_INBOUND_STATUSES = ['submitted', 'received', 'rejected', 'cancelled'] as const;
export type DeptInboundStatus = (typeof DEPT_INBOUND_STATUSES)[number];
export const DEPT_INBOUND_STATUS_LABELS: Record<DeptInboundStatus, string> = { submitted: '等库管签字', received: '已入库', rejected: '被退回', cancelled: '已撤回' };

/** 一次最多几样、几张照片 */
export const DEPT_INBOUND_MAX_LINES = 50;
export const DEPT_INBOUND_MAX_PHOTOS = 9;

export interface DeptInboundLine {
  id: number;
  /** 空 = 系统里搜不到，等采购建好物料补上 */
  material: {
    id: number;
    code: string;
    name: string;
    specification: string;
    inventoryUnit: string;
    decimals: number;
    purchaseUnit: string;
    purchaseFactorMilli: number;
    expiryTracked: boolean;
  } | null;
  poLineId: number | null;
  /** 部门写的名称与单位（搜不到时） */
  itemName: string;
  itemUnit: string;
  qtyMilli: number;
  /** 自己买的：这一行花了多少（分） */
  amountCents: number | null;
  receivedMilli: number | null;
  /** 采购单价（分 / 采购单位）：只给看得到入库价格的人 */
  poPriceCents: number | null;
}

export interface DeptInbound {
  id: number;
  inboundNo: string;
  kind: DeptInboundKind;
  department: { id: number; name: string };
  supplier: { id: number; name: string } | null;
  purchaseOrder: { id: number; docNo: string } | null;
  shop: string;
  gotOn: string;
  note: string;
  status: DeptInboundStatus;
  createdBy: { id: number; name: string };
  createdAt: string;
  handledByName: string | null;
  handledAt: string | null;
  handleNote: string;
  photos: { id: number; url: string }[];
  lines: DeptInboundLine[];
  /** 签字后开的收货单 */
  receipt: { id: number; docNo: string; voided: boolean } | null;
  can: { cancel: boolean; sign: boolean; link: boolean };
}

export interface DeptInboundPage {
  items: DeptInbound[];
  nextBefore: number | null;
}

/** 直接送到部门、接着采购单收：给本部门买的、还没到齐的采购单（没有价格） */
export interface DeptInboundPo {
  id: number;
  docNo: string;
  supplier: { id: number; name: string };
  lines: { id: number; materialId: number; materialName: string; specification: string; inventoryUnit: string; decimals: number; dueMilli: number }[];
}

/** 还有几样系统里没有、等采购建物料 */
export const missingItems = (x: { lines: { material: unknown }[] }): number => x.lines.filter((l) => !l.material).length;

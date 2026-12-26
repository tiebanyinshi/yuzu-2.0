// 部门自己的东西（店主 2026-12-23，docs/DEPT_ITEMS.md）：虚拟资产登记、部门退库、部门成员。前后端共用的类型与名称。

// ───────────────────────── 虚拟资产 ─────────────────────────

export const VIRTUAL_ASSET_KINDS = ['software', 'membership', 'account', 'domain', 'other'] as const;
export type VirtualAssetKind = (typeof VIRTUAL_ASSET_KINDS)[number];
export const VIRTUAL_ASSET_KIND_LABELS: Record<VirtualAssetKind, string> = {
  software: '软件',
  membership: '会员',
  account: '账号',
  domain: '域名',
  other: '其他',
};

export const VIRTUAL_ASSET_STATUSES = ['pending', 'returned', 'active', 'stopped', 'cancelled'] as const;
export type VirtualAssetStatus = (typeof VIRTUAL_ASSET_STATUSES)[number];
export const VIRTUAL_ASSET_STATUS_LABELS: Record<VirtualAssetStatus, string> = {
  pending: '待主管确认',
  returned: '退回修改',
  active: '在用',
  stopped: '已停用',
  cancelled: '已撤回',
};

/** 到期前几天开始提醒：默认与上限（天） */
export const VIRTUAL_ASSET_REMIND_DEFAULT = 15;
export const VIRTUAL_ASSET_REMIND_MAX = 90;

export type VirtualAssetEventKind = 'create' | 'edit' | 'confirm' | 'return' | 'cancel' | 'renew' | 'stop';
export const VIRTUAL_ASSET_EVENT_LABELS: Record<VirtualAssetEventKind, string> = {
  create: '登记',
  edit: '修改',
  confirm: '主管确认',
  return: '退回修改',
  cancel: '撤回登记',
  renew: '续费',
  stop: '停用',
};

/** 到期情况：long 长期有效 / ok 还早 / soon 快到期 / expired 已过期 */
export type ExpiryState = 'long' | 'ok' | 'soon' | 'expired';

/** 离到期还有几天（负数是过期几天）；按门店日历日算，两头都是 YYYY-MM-DD */
export function daysUntil(expiresOn: string, today: string): number {
  return Math.round((Date.parse(`${expiresOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export function expiryState(expiresOn: string | null, remindDays: number, today: string): ExpiryState {
  if (expiresOn === null) return 'long';
  const left = daysUntil(expiresOn, today);
  return left < 0 ? 'expired' : left <= remindDays ? 'soon' : 'ok';
}

/** 看着像把密码写进来了：「密码：xxx」「pwd=xxx」（只拦明显的，账号、备注都查） */
export const looksLikePassword = (text: string): boolean => /(密码|口令|password|passwd|pwd)\s*(是|为|[:：=])\s*\S+/i.test(text);

export interface VirtualAsset {
  id: number;
  assetNo: string;
  department: { id: number; name: string };
  name: string;
  kind: VirtualAssetKind;
  platform: string;
  account: string;
  keeper: { id: number; name: string; active: boolean };
  /** 最近一次购买或续费的费用；看不到价格的人（库管等别的部门的人）为 null */
  costCents: number | null;
  boughtOn: string;
  expiresOn: string | null;
  /** 长期有效的打算用几个月（每月使用成本按这么久摊），null = 没填 */
  plannedMonths: number | null;
  remindDays: number;
  expiry: ExpiryState;
  /** 离到期还有几天，负数是过期几天；长期有效为 null */
  daysLeft: number | null;
  note: string;
  status: VirtualAssetStatus;
  returnedReason: string;
  stopReason: string;
  version: number;
  createdBy: { id: number; name: string };
  createdAt: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
  /** 当前账号能做的 */
  can: { edit: boolean; decide: boolean; cancel: boolean; renew: boolean; stop: boolean };
}

export interface VirtualAssetEvent {
  id: number;
  kind: VirtualAssetEventKind;
  detail: Record<string, unknown>;
  costCents: number | null;
  note: string;
  createdByName: string;
  createdAt: string;
}

export type VirtualAssetDetail = VirtualAsset & { events: VirtualAssetEvent[] };

export interface VirtualAssetList {
  items: VirtualAsset[];
  canAdd: boolean;
  /** 登记以后要谁确认：部门主管的名字；没设主管为 null（店主确认） */
  headName: string | null;
  /** 当前账号登记的直接生效（自己就是主管或店主） */
  selfConfirm: boolean;
}

// ───────────────────────── 部门退库 ─────────────────────────

export const DEPT_RETURN_STATUSES = ['submitted', 'received', 'rejected', 'cancelled'] as const;
export type DeptReturnStatus = (typeof DEPT_RETURN_STATUSES)[number];
export const DEPT_RETURN_STATUS_LABELS: Record<DeptReturnStatus, string> = {
  submitted: '等库管收货',
  received: '库管已收',
  rejected: '库管退回',
  cancelled: '部门撤回',
};
export type DeptReturnNextStep = 'keep' | 'supplier';
export const DEPT_RETURN_NEXT_LABELS: Record<DeptReturnNextStep, string> = { keep: '留在总仓', supplier: '准备退供应商' };
/** 一张退库申请最多几样 */
export const DEPT_RETURN_MAX_LINES = 50;

export interface DeptReturnLine {
  id: number;
  materialId: number;
  materialCode: string;
  materialName: string;
  specification: string;
  inventoryUnit: string;
  decimals: number;
  qtyMilli: number;
  receivedMilli: number | null;
  note: string;
  /** 部门小仓现在的结存 */
  stockMilli: number;
}

export interface DeptReturn {
  id: number;
  returnNo: string;
  department: { id: number; name: string };
  status: DeptReturnStatus;
  reason: string;
  issueDoc: { id: number; docNo: string } | null;
  nextStep: DeptReturnNextStep | null;
  handleNote: string;
  createdBy: { id: number; name: string };
  createdAt: string;
  handledByName: string | null;
  handledAt: string | null;
  /** 收下以后开的领料退回单 */
  returnDoc: { id: number; docNo: string; voided: boolean } | null;
  lines: DeptReturnLine[];
  can: { cancel: boolean; handle: boolean };
}

export interface DeptReturnPage {
  items: DeptReturn[];
  /** 还有更早的：下一页带 before = 这个编号；没有为 null */
  nextBefore: number | null;
}

/** 库管准备退供应商时，这样物料最近从谁那里收过（只列还有得退的） */
export interface DeptReturnSupplierHint {
  materialId: number;
  receipts: { docId: number; docNo: string; docDate: string; supplierName: string; returnableMilli: number; inCentral: boolean }[];
}

// ───────────────────────── 部门成员 ─────────────────────────

export interface DepartmentMember {
  id: number;
  name: string;
  positionLabel: string;
  /** 领料小仓就是这个部门 */
  usesWarehouse: boolean;
  /** 领料小仓设成了别的部门：那个部门的名称；没设为 null */
  otherWarehouse: string | null;
  /** 这个部门的主管 */
  isHead: boolean;
}
export interface DepartmentMembers {
  /** 能用这个部门小仓的人，加上组织架构里同名部门的人 */
  members: DepartmentMember[];
  /** 组织架构里有没有同名的部门（没有的话只列领料小仓的人） */
  orgMatched: boolean;
}

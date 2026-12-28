// 库存与采购：前后端共用的类型与中文名称。数量为 milli（千分之一库存单位），金额为分。

import type { ApprovalBrief } from './approvals';
import type { ManageMode } from './material-categories';
import type { ExpiryLot } from './supply';
import type { PriceCompare } from './purchasing';
import type { DocTrail, VoidTrail } from './doc-trail';

// 调出、调入（8.0.22，门店间调拨）：由调拨单生成、一建就生效，不能单独新建或冲销（在「调拨」里撤回）
export const INV_DOC_TYPES = ['opening', 'receipt', 'issue', 'issue_return', 'direct_use', 'damage', 'count', 'supplier_return', 'transfer_out', 'transfer_in'] as const;
export type InvDocType = (typeof INV_DOC_TYPES)[number];

export const INV_DOC_META: Record<InvDocType, { title: string; prefix: string; verb: string; direction: 'in' | 'out' | 'both' }> = {
  opening: { title: '初始库存', prefix: 'QC', verb: '录入初始库存', direction: 'in' },
  receipt: { title: '收货入库', prefix: 'RK', verb: '收货', direction: 'in' },
  issue: { title: '部门领料', prefix: 'LY', verb: '领料', direction: 'out' },
  issue_return: { title: '领料退回', prefix: 'LT', verb: '退回', direction: 'in' },
  direct_use: { title: '直接耗用', prefix: 'HY', verb: '耗用', direction: 'out' },
  damage: { title: '报损', prefix: 'BS', verb: '报损', direction: 'out' },
  count: { title: '盘点', prefix: 'PD', verb: '盘点', direction: 'both' },
  supplier_return: { title: '退供应商', prefix: 'TG', verb: '退货', direction: 'out' },
  transfer_out: { title: '调拨调出', prefix: 'DC', verb: '调出', direction: 'out' },
  transfer_in: { title: '调拨调入', prefix: 'DR', verb: '调入', direction: 'in' },
};

// 待供应商确认：退供应商单确认后先等供应商同意，库存、货款都不动（#20，v0.7.12）
export const INV_DOC_STATUSES = ['draft', 'submitted', 'returned', 'awaiting_supplier', 'confirmed', 'cancelled', 'voided'] as const;
export type InvDocStatus = (typeof INV_DOC_STATUSES)[number];

/**
 * 单价保密（8.3.14 FR-08，ERP V1.1）：有这三个权限之一的人看得到单价与金额（看成本、编采购单、看供应商货款）；
 * 别的人在物料、单据、台账导出、补货建议里看到的单价与金额为空。服务端与页面用同一条规则。
 * 库管另有「看、核对入库价格」（店主 2026-12-25，shared/receipt-price.ts）：只看得到收货单据上的价。
 */
export const PRICE_VIEW_PERMISSIONS = ['inventory.cost', 'purchase.manage', 'payable.read'] as const;
export function seesPrices(has: (p: (typeof PRICE_VIEW_PERMISSIONS)[number]) => boolean): boolean {
  return PRICE_VIEW_PERMISSIONS.some(has);
}

export const INV_STATUS_LABELS: Record<InvDocStatus, string> = {
  draft: '草稿',
  submitted: '待确认',
  returned: '已退回修改',
  awaiting_supplier: '待供应商确认',
  confirmed: '已生效',
  cancelled: '已撤回',
  voided: '已冲销',
};

export const MOVE_TYPES = ['opening', 'receipt', 'issue', 'issue_return', 'direct_use', 'damage', 'count_adjust', 'supplier_return', 'void', 'transfer_out', 'transfer_in'] as const;
export type MoveType = (typeof MOVE_TYPES)[number];

export const MOVE_TYPE_LABELS: Record<MoveType, string> = {
  opening: '初始库存',
  receipt: '收货入库',
  issue: '部门领料',
  issue_return: '领料退回',
  direct_use: '直接耗用',
  damage: '报损',
  count_adjust: '盘点调整',
  supplier_return: '退供应商',
  void: '冲销',
  transfer_out: '调拨调出',
  transfer_in: '调拨调入',
};

/** 盘点差异原因：确认前一律为「待核差异」，不自动认定为浪费或失窃；部门小仓默认「耗用」（v0.7.11） */
export const COUNT_REASONS = ['unrecorded', 'measurement', 'damaged', 'unknown', 'consumed'] as const;
export type CountReason = (typeof COUNT_REASONS)[number];
export const COUNT_REASON_LABELS: Record<CountReason | 'pending', string> = {
  pending: '待核差异',
  unrecorded: '漏记',
  measurement: '计量错误',
  damaged: '损坏',
  unknown: '不明差异',
  consumed: '耗用',
};

// ───────────────────────── 补货方式（店主 2026-11-14，迁移 161，docs/ERP_PURCHASING.md 第 5.1 节） ─────────────────────────

/**
 * 物料的补货方式：auto 自动识别（默认）；stock 常备（一直按用量 / 提醒数量提补货）；
 * on_demand 按需采购（不提补货、也不做低库存提醒——手机、设备这类部门提了需求才买的）。
 */
export const REPLENISH_MODES = ['auto', 'stock', 'on_demand'] as const;
export type ReplenishMode = (typeof REPLENISH_MODES)[number];
export const REPLENISH_MODE_LABELS: Record<ReplenishMode, { title: string; hint: string }> = {
  auto: { title: '自动识别', hint: '设了提醒的、台面日耗品这类消耗品、经常领用的才提补货；只领过一次的、建过资产卡片的不提' },
  stock: { title: '常备', hint: '一直备着的耗材：按用量或提醒数量提补货' },
  on_demand: { title: '按需采购', hint: '手机、设备这类不是消耗品的：部门提需求才买，不提补货、不做低库存提醒' },
};

// ───────────────────────── 两级库存（v0.7.11，docs/WAREHOUSES.md） ─────────────────────────

/** 总仓固定是 1 号仓；每个部门一个小仓 */
export const CENTRAL_WAREHOUSE_ID = 1;

export interface Warehouse {
  id: number;
  /** store_main：第二家店的主仓（8.0.22） */
  kind: 'central' | 'department' | 'store_main';
  departmentId: number | null;
  /** 总仓用「库存范围名称」，部门小仓是「部门名 + 小仓」，门店主仓是「门店名 + 主仓」 */
  name: string;
  /** 部门停用后它的小仓也停用（停用前要清空） */
  active: boolean;
  /** 所在门店（8.0.22；只有一家店时都是本店） */
  storeId: number;
  storeName: string;
}

/** 门店间调拨单（8.0.22，docs/MULTISTORE_V8022.md 第 8 节） */
export type StockTransferStatus = 'in_transit' | 'received' | 'cancelled';
export const STOCK_TRANSFER_STATUS_LABELS: Record<StockTransferStatus, string> = { in_transit: '在途', received: '已调入', cancelled: '已撤回' };
export interface StockTransferLine {
  materialId: number;
  code: string;
  name: string;
  inventoryUnit: string;
  decimals: number;
  qtyMilli: number;
  receivedMilli: number | null;
  varianceReason: string | null;
}
export interface StockTransfer {
  id: number;
  transferNo: string;
  fromWarehouseId: number;
  fromName: string;
  toWarehouseId: number;
  toName: string;
  status: StockTransferStatus;
  note: string;
  outDocId: number;
  inDocId: number | null;
  sentByName: string;
  sentAt: string;
  receivedByName: string | null;
  receivedAt: string | null;
  cancelledByName: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  version: number;
  lines: StockTransferLine[];
}

/** 部门小仓里一个物料的结存 */
export interface WarehouseStockRow {
  materialId: number;
  code: string;
  name: string;
  specification: string;
  category: string;
  inventoryUnit: string;
  decimals: number;
  stockMilli: number;
  lastMoveAt: string | null;
  /** 提醒天数与这个仓近期的日均用量、可用天数（#22，v0.7.12）；没有用量时可用天数为空 */
  coverDays: number | null;
  dailyUsageMilli: number;
  daysOfCover: number | null;
  /** 可用天数少于提醒天数 */
  isLow: boolean;
  /** 台面日耗品（v0.7.13）：领到即耗用，部门小仓结存始终为 0、不提醒 */
  counterUse: boolean;
  /** 补货方式（迁移 161）：按需采购的不提醒 */
  replenishMode: ReplenishMode;
  /** 实际的管法与归到的小类（docs/DEPT_ASSETS.md 第 2.1 节）；还没归类的小类为空、管法按消耗 */
  manageMode: ManageMode;
  categoryCode: string | null;
  /** 换过的旧编码、条码：搜索认得出 */
  formerCodes: string[];
  barcode: string | null;
  purchaseUnit: string;
  purchaseFactorMilli: number;
}

/** 领料单的部门签收（#17 第二次验收） */
export interface DeptSign {
  signedByName: string;
  signedAt: string;
  note: string;
}

/** 领料超过这么多天没签收，在待办与自检里标出（待确认） */
export const ISSUE_SIGN_DUE_DAYS = 3;

/** 「本部门小仓」页面用的基础资料（部门的员工没有「查看库存」，这里只给需要的字段，不含参考价与总仓结存） */
export interface DeptStockMeta {
  /** 能看的部门：店主与成本岗是所有在用部门，部门申购只有自己所属的部门 */
  departments: { id: number; name: string; warehouseId: number }[];
  /** 员工档案里的所属部门 */
  myDepartmentId: number | null;
  /** 能登记本部门的急采、初始库存、报损、签收（部门申购或店主） */
  canOperate: boolean;
  /** 能给所有部门盘点、登记耗用（财务成本岗） */
  canAudit: boolean;
  urgentCapCents: number;
  signDueDays: number;
  /** 初始库存、报损要不要负责人确认（与库存规则一致） */
  approvalRules: ApprovalRules;
  /** 盘点大差异（v0.7.30，A8）：差异超过账面的百分比、差异金额（分） */
  countBigPct: number;
  countBigCents: number;
  materials: {
    id: number;
    code: string;
    name: string;
    category: string;
    specification: string;
    inventoryUnit: string;
    decimals: number;
    purchaseUnit: string;
    purchaseFactorMilli: number;
    /** 台面日耗品（v0.7.13）：部门小仓不登记它的初始库存、耗用、报损、盘点 */
    counterUse: boolean;
    weighed: boolean;
  }[];
  suppliers: { id: number; code: string; name: string }[];
  /** 耗用的用途（8.0.7 2.3，「门店基本规则 → 可调的数值」里改） */
  purposes: string[];
  /** 经办人能选的员工（在职的） */
  staff: { id: number; name: string }[];
}

/** 需要负责人确认的单据（模拟规则，待店主确认）。盘点调整固定需要确认。 */
export interface ApprovalRules {
  purchase_order: boolean;
  damage: boolean;
  supplier_return: boolean;
  payment: boolean;
  opening: boolean;
}

export const APPROVAL_RULE_LABELS: Record<keyof ApprovalRules, string> = {
  purchase_order: '采购单',
  damage: '报损',
  supplier_return: '退供应商',
  payment: '付款登记',
  opening: '初始库存与期初未付',
};

export interface InventorySettings {
  scopeName: string;
  priceBasis: string;
  /** 急采上限（分，#19：默认 2000 元，可调）；没有采购单的收货只能走急采 */
  urgentCapCents: number;
  /** 免确认门槛（分，#18：默认 2000 元，可调）：设为需要确认的单据，金额不超过门槛的提交即生效（v0.7.12） */
  approvalThresholdCents: number;
  /** 可用天数按近多少天的用量算（#22，默认 28 天，v0.7.12） */
  usageWindowDays: number;
  /** 称重收货容差（%，#14，默认 10，v0.7.13）：称重物料的实收可以比采购单这一行的订购数量多出这么多 */
  weighTolerancePct: number;
  /** 每月盘点日（1–28，#23，默认 1 号）与宽限天数（默认 3 天，过了标红） */
  stocktakeDay: number;
  stocktakeGraceDays: number;
  /** 月结供应商的对账日（1–28，#23，默认次月 1 号）与宽限天数（默认 5 天） */
  monthlyReconDay: number;
  monthlyReconGraceDays: number;
  /** 按批次供应商：收货后几天没对账标红（#23，默认 3 天） */
  batchReconGraceDays: number;
  /** 盘点大差异（v0.7.30，A8）：差异数量超过账面的这个百分比（默认 2），或差异金额超过这个金额（分，默认 ¥500） */
  countBigPct: number;
  countBigCents: number;
  /** 部门的设备、虚拟资产几个月盘一次（docs/DEPT_ASSETS.md 第 5.2 节，默认 3） */
  assetCountMonths: number;
  approvalRules: ApprovalRules;
  /** 库管入库（8.1.9，KR6）：不选采购单的收货入口，默认开；关掉以后入口隐藏、接口拒绝，已经入的照旧 */
  directReceipt: boolean;
  /** 旧货入库的临时入口（docs/OLD_STOCK.md）：正式营业时关掉 */
  oldStock: boolean;
}

/** 盘点大差异（v0.7.30，A8）的默认：差异超过账面的 2%，或差异金额超过 ¥500 */
export const DEFAULT_COUNT_BIG_PCT = 2;
export const DEFAULT_COUNT_BIG_CENTS = 50_000;

/**
 * 盘点这一行是不是「大差异」（v0.7.30，A8）：差异数量超过账面数的 countBigPct%（账面是 0 的有差异就算），
 * 或差异金额（差异数量 × 参考价，取绝对值）超过 countBigCents。没有参考价的只按比例看。
 * 耐用的（扫把、椅子，DA17）只看金额、不看比例；没有参考价的耐用品看不出金额，照旧按比例。
 */
export function isBigVariance(
  bookMilli: number,
  diffMilli: number,
  diffAmountCents: number | null,
  rules: Pick<InventorySettings, 'countBigPct' | 'countBigCents'>,
  mode: ManageMode = 'consume',
): boolean {
  if (diffMilli === 0) return false;
  if (mode === 'durable' && diffAmountCents !== null) return Math.abs(diffAmountCents) > rules.countBigCents;
  if (bookMilli === 0) return true;
  if (Math.abs(diffMilli) * 100 > Math.abs(bookMilli) * rules.countBigPct) return true;
  return diffAmountCents !== null && Math.abs(diffAmountCents) > rules.countBigCents;
}

/** 盘点差异占账面的百分比（保留一位小数）；账面是 0 的为空 */
export function variancePct(bookMilli: number, diffMilli: number): number | null {
  if (bookMilli === 0) return null;
  return Math.round((diffMilli * 1000) / bookMilli) / 10;
}

export interface Department {
  id: number;
  name: string;
  active: boolean;
  sortOrder: number;
  /** 部门主管（8.0.17，LC1）：需求单要主管确认时由他确认；没设为空 */
  head: { id: number; name: string; active: boolean } | null;
  /** 对应组织架构里的哪个部门（docs/DEPT_ORG.md）：名称、顺序跟着它；null = 不在组织架构里 */
  orgKey: string | null;
  /** 员工食堂（docs/DEPT_ORG.md 第 6 节）：员工餐的食材领到这里，不进组织架构 */
  canteen: boolean;
  /** 组织架构里设的主管和这里不一样时：那边是谁 */
  orgHead: { id: number; name: string } | null;
}

export interface Supplier {
  id: number;
  code: string;
  name: string;
  contact: string;
  phone: string;
  note: string;
  /** 结算方式（v0.7.7）：挂账（收货记应付）/ 现付（收货不记应付，货款走费用报销） */
  settlement: import('./expenses').SupplierSettlement;
  /** 挂账供应商的对账方式（#23，v0.7.13）：月结（默认）/ 按批次；现付供应商不对账 */
  reconcileCycle: ReconcileCycle;
  /** 改成按批次的日期：之前的收货不提醒对账 */
  reconcileSince: string | null;
  /** 默认采购途径（v0.7.29，E1；8.0.1 起只有三类）：新建采购单按它带出；没设的按「供应商」 */
  defaultChannel: string | null;
  /** 签约 / 未签约（8.0.1 采购组整改 08，CG08）：签约的可以上传合同 PDF */
  contracted: boolean;
  /** 在用的合同 PDF 份数 */
  contractFiles: number;
  /** 准入状态（8.0.7 A2，@shared/supply）：待准入 / 已准入 / 暂停 */
  admission: import('./supply').SupplierAdmission;
  /** 准入、暂停时写的说明 */
  admissionNote: string;
  /** 在用的证照里最早到期的（没有或都长期的为空）；过期的也算 */
  licenseDue: string | null;
  /** 收款账户（8.0.21 批量付款）：户名、开户行、账号后四位（完整账号不发到页面；没填为空） */
  bankPayee: string;
  bankName: string;
  bankAccountTail: string;
  /** 收款账户的复核（8.0.21 安全审查后补，CW28）：没有账户 / 待复核 / 已复核；只有已复核的能进批量付款 */
  bankStatus: 'none' | 'pending' | 'verified';
  bankChangedBy: number | null;
  bankChangedByName: string | null;
  bankChangedAt: string | null;
  bankVerifiedByName: string | null;
  bankVerifiedAt: string | null;
  /** 这一行的版本（改了任何一项都会变）：复核收款账户时带回去 */
  rowVersion: string;
  /** 入库资料与结算资料（ERP 供应链模块优化需求 10，供应商入库模版） */
  profile: import('./supplier-profile').SupplierProfile;
  active: boolean;
  isSynthetic: boolean;
}

/** 签约供应商的合同 PDF（8.0.1，CG08） */
export interface SupplierContractFile {
  id: number;
  name: string;
  sizeBytes: number;
  uploadedByName: string;
  uploadedAt: string;
  /** 下载地址（要登录） */
  url: string;
}
/** 合同 PDF 每份最多 10 MB */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

/** 收货单的附件（8.0.1 采购组整改 11，CG11）：货物、送货单、小票的照片（≤ 1 MB）或 PDF（≤ 10 MB） */
export interface ReceiptAttachment {
  id: number;
  kind: 'image' | 'pdf';
  name: string;
  /** 看图、下载的地址（要登录） */
  url: string;
  sizeBytes: number;
  uploadedByName: string;
  uploadedAt: string;
}
/** 每张收货单最多几份附件 */
export const MAX_RECEIPT_ATTACHMENTS = 9;

export const RECONCILE_CYCLES = ['monthly', 'batch'] as const;
export type ReconcileCycle = (typeof RECONCILE_CYCLES)[number];
export const RECONCILE_CYCLE_LABELS: Record<ReconcileCycle, { title: string; hint: string }> = {
  monthly: { title: '月结', hint: '次月初与供应商对上个月的账' },
  batch: { title: '按批次', hint: '每批货到后对一次账' },
};

export interface Material {
  id: number;
  code: string;
  name: string;
  category: string;
  specification: string;
  inventoryUnit: string;
  decimals: number;
  purchaseUnit: string;
  purchaseFactorMilli: number;
  refPriceCents: number | null;
  /**
   * 物料档案里有没有参考价（2026-12-13）：看不到单价的人参考价是空的，但登记没有采购单的收货时要先知道「这样东西系统取不取得到价」，
   * 所以另给一个只说有没有、不带金额的标记。旧接口与部门小仓的物料不带这一项
   */
  hasRefPrice?: boolean;
  defaultSupplierId: number | null;
  defaultSupplierName: string | null;
  lowStockMilli: number | null;
  /** 提醒天数（#22，v0.7.12）：可用天数少于它时提醒；为空时按固定的低库存提醒数量 */
  coverDays: number | null;
  /** 台面日耗品（#14，v0.7.13）：领到部门即算耗用，部门小仓不留结存、不再清点 */
  counterUse: boolean;
  /** 称重（#14，v0.7.13）：按实际称重记数量，收货可以比采购单多出容差 */
  weighed: boolean;
  /** 效期管理（8.0.7 3.3）：收货要填到期日；保质期天数（可空） */
  expiryTracked: boolean;
  shelfLifeDays: number | null;
  /** 库位（8.1.20，迁移 200），如 J-1；出入库台账导入会写、导出会带出 */
  location: string;
  /** 低库存提醒时间（8.3.16 FR-09，迁移 792）：'HH:MM' = 每天这个时间提醒，null = 实时 */
  lowStockRemindAt: string | null;
  /** 保质期提前几天提醒（8.3.16 FR-10）：null = 按全店默认 */
  expiryRemindDays: number | null;
  /** 对外条形码（8.3.12 FR-05，迁移 789）：商城等外部渠道用的条码，扫码或手填；与内部编码 code 指同一样物料，不填为 null */
  barcode: string | null;
  /** 封面图（8.3.12 FR-06）：采购商城物料档案里传的第 1 张图（erp_images），没有为 null */
  coverImageId: number | null;
  /** 补货方式（迁移 161）：按需采购的不提补货、不做低库存提醒 */
  replenishMode: ReplenishMode;
  /** 补货方式的版本号（每改一次加一）：只改补货方式时带上，对不上拒绝 */
  replenishRev: number;
  tracked: boolean;
  active: boolean;
  /** 总仓结存 */
  stockMilli: number;
  /** 各部门小仓合计（v0.7.11） */
  deptStockMilli: number;
  /** 总仓低于提醒线：设了提醒天数且有用量的按可用天数，否则按人工设定的数量；补货方式是按需采购的不提醒 */
  isLow: boolean;
  /** 总仓近期日均用量（milli/天，按「用量统计天数」算；没有用量为 0） */
  dailyUsageMilli: number;
  /** 总仓可用天数（结存 ÷ 日均用量，一位小数；没有用量为空） */
  daysOfCover: number | null;
  /** 总仓已有库存流水（总仓的初始库存只能在没有流水时录入） */
  hasMoves: boolean;
  /** 任何一个仓已有流水（库存单位、精度不能再改，也不能改成候选物料；v0.7.11） */
  anyMoves: boolean;
  lastMoveAt: string | null;
  note: string;
  isSynthetic: boolean;
  /** 归到哪个小类（material_categories，迁移 1097），null = 还没归类；部门小仓的物料、旧接口不带这四项 */
  categoryId?: number | null;
  /** 这一样单独改的管法，null = 照小类 */
  manageMode?: ManageMode | null;
  /** 实际怎么管：单独改的 → 小类的 → 消耗 */
  effectiveMode?: ManageMode;
  /** 换过的旧编码：按旧编码照样搜得到 */
  formerCodes?: string[];
  /** 品牌（选填）；领用单位空着 = 按库存单位领，换算是 1 个领用单位合多少库存单位（迁移 1153） */
  brand?: string;
  issueUnit?: string;
  issueFactorMilli?: number;
  /** 旧货入库时新建的（docs/OLD_STOCK.md）；infoPending = 小类、参考价、供应商还没填齐，等采购补 */
  fromOldStock?: boolean;
  infoPending?: boolean;
  /** 并到了哪一样：并过的停用，不能再启用 */
  mergedIntoId?: number | null;
}

export interface Ref {
  id: number;
  name: string;
}

export interface DocRef {
  id: number;
  docNo: string;
  docType: InvDocType;
  status: InvDocStatus;
}

export interface InvDocLine {
  id: number;
  lineNo: number;
  materialId: number;
  materialCode: string;
  materialName: string;
  specification: string;
  decimals: number;
  qtyMilli: number;
  inventoryUnit: string;
  purchaseUnit: string;
  factorMilli: number;
  enteredQtyMilli: number | null;
  enteredUnit: string | null;
  deliveredMilli: number | null;
  rejectedMilli: number | null;
  rejectReason: string;
  /** 拒收里供应商要补发的（待补，8.1.51） */
  redeliverMilli: number;
  /** 待判 / 待检、暂不入库的（8.2.6；与待补分开，不算拒收） */
  holdMilli: number;
  priceCents: number | null;
  /** 收货：送货单上的实际价，和采购单不一样时才有（docs/DEPT_ASSETS.md 第 6 节） */
  paperPriceCents?: number | null;
  amountCents: number | null;
  poLineId: number | null;
  bookMilli: number | null;
  countedMilli: number | null;
  diffReason: CountReason | 'pending' | null;
  /** 差异说明（v0.7.30：大差异的行提交时写） */
  diffNote: string;
  /** 盘点：记录账面数之后该物料又有收发，需要重新核对 */
  stale: boolean;
  sourceLineId: number | null;
  /** 领用 / 收货行已被退回或退货的数量（已生效 + 待确认） */
  returnedMilli: number;
  /** 单据所在仓的当前结存（详情展示用） */
  stockMilli: number;
  /** 台面日耗品：这一行领到部门（或急采）时已自动记为部门耗用（#14，v0.7.13） */
  autoConsumed: boolean;
  /** 物料现在是台面日耗品 / 称重（单据表单的提示用） */
  counterUse: boolean;
  weighed: boolean;
  /** 批号、生产日期、到期日（8.0.7 3.3，收货行）；物料管不管效期 */
  batchNo: string | null;
  producedOn: string | null;
  expiresOn: string | null;
  /** 收货的计量方式（8.3.13 FR-02）：旧行为空（按物料推断，见 measureOf） */
  measure?: ReceiptMeasure | null;
  /** 收货时点数用的单位与 1 个折合多少库存单位（milli）（2026-12-13）：自定义单位，或按重量收、库存单位不是重量单位的；其余为空 */
  measureUnit?: string | null;
  measureFactorMilli?: number | null;
  /** 收货行的货架位置（2026-12-07 库存入库优化，docs/INBOUND.md）：放在哪的一段说明；别的单据与旧行为空字符串 */
  shelf?: string;
  expiryTracked: boolean;
  note: string;
  /** 收货行：与此前同口径成交价的比较 */
  compare?: PriceCompare;
}

export interface ApprovalLog {
  id: number;
  action: 'create' | 'submit' | 'approve' | 'return' | 'cancel' | 'void' | 'close' | 'revise' | 'sign' | 'supplier_agree' | 'supplier_reject' | 'reissue_request';
  actorName: string;
  reason: string;
  revision: number | null;
  createdAt: string;
}

/** 同一次验收一起生成的一张收货单（2026-12-12，docs/INBOUND.md 第 7 节） */
export interface ReceiptGroupDoc {
  id: number;
  docNo: string;
  status: InvDocStatus;
  purchaseOrderNo: string | null;
  warehouseName: string | null;
}

export interface InvDoc extends DocTrail {
  id: number;
  docNo: string;
  /** 急采要补合同、还没补上时的期限（8.1.10，CK19）：只在详情接口里有 */
  contractDue?: { dueOn: string; daysLeft: number } | null;
  docType: InvDocType;
  status: InvDocStatus;
  docDate: string;
  /** 到货日期（8.3.12 FR-06，收货单选填）：只在详情接口里有；与入库日期 docDate 分开记 */
  arrivedOn?: string | null;
  /** 盘点单这次盘的库位（2026-12-09 需求 8）：物料档案的库位，空字符串 = 没填库位的；空数组 = 全部库位。只在详情接口里有 */
  countLocations?: string[];
  supplier: Ref | null;
  purchaseOrder: { id: number; docNo: string } | null;
  department: Ref | null;
  handler: string;
  sourceDoc: DocRef | null;
  /** 耗用的用途与经办人（8.0.7 2.3）：之前的耗用单与别的单据为空 */
  usePurpose: string | null;
  useHandler: Ref | null;
  /** 看不到单价的人为空（8.3.14 FR-08） */
  amountCents: number | null;
  noPo: boolean;
  /** 这张单动的仓；领料与退回是部门小仓（另一头是总仓）；迁移前的领料、退回为空（没进部门小仓） */
  warehouse: { id: number; name: string; kind: Warehouse['kind'] } | null;
  /** 急采收货（#19）：没有采购单，进部门小仓，合计不超过登记时的上限 */
  urgent: boolean;
  urgentCapCents: number | null;
  /** 急采按金额分级审批通过的时间（8.0.1，CG05）：为空且已提交 = 还在审批中；不为空且已提交 = 等仓库到部门验收 */
  urgentApprovedAt: string | null;
  /** 库管入库（8.1.9）：不选采购单的收货；台账导入的记着是哪一次导入 */
  direct: boolean;
  importId: number | null;
  /** 一起验收的采购经办（#17 第一次验收） */
  coAcceptor: Ref | null;
  /**
   * 同一次验收一起生成的其他收货单（2026-12-12，迁移 952，docs/INBOUND.md 第 7 节）：几张采购单一起验收、逐行选仓时，
   * 一次提交按「采购单 × 入库仓库」拆成几张收货单。不含这一张；只生成一张的、以前的单据为空数组。只在详情接口里有
   */
  receiptGroup?: ReceiptGroupDoc[];
  /** 入库差价单：补的是哪张收货单的价（数量都是 0，只动货款和成本） */
  priceFixOf?: { id: number; docNo: string } | null;
  /** 收货单：和采购单不一样的价，等采购确认的与处理过的；只在详情接口里有 */
  priceDiffs?: import('./receipt-price').ReceiptPriceDiff[];
  /** 领料：部门签收（#17 第二次验收）；没签收为空 */
  deptSign: DeptSign | null;
  /** 旧货入库、旧货出库补录的（docs/OLD_STOCK.md）：领料单不用部门签收，冲销看录进来的那个月 */
  fromOldStock: boolean;
  /** 退供应商：供应商的答复（#20，v0.7.12）；还没答复为空 */
  supplierAnswer: SupplierAnswer | null;
  /** 退供应商（已生效）：退货扣款抵了原收货单多少、退货余额核销与退款的情况（v0.7.12） */
  returnCredit: ReturnCredit | null;
  submittedByName: string | null;
  submittedAt: string | null;
  lines: InvDocLine[];
  /** 由本单派生的退回、退货单 */
  children: DocRef[];
  approvals: ApprovalLog[];
  /** 审批中心（v0.7.30）：在审的审批单，没有在审的取最近一张；从没走过审批中心的为空 */
  approval: ApprovalBrief | null;
  /** 收货单的附件（8.0.1，CG11）；不是收货单的为空 */
  attachments: ReceiptAttachment[];
  /** 是否允许冲销及原因 */
  voidable: { ok: boolean; reason: string | null };
  /**
   * 采购链路（8.2.32 R1）：收货单列出来源需求行（收货行 → 采购单行 → 需求行）与各行的到货待补发；
   * 领料单写来源（核库领用 / 到货补发 / 手工）。别的单据为空
   */
  procurement: { requests: import('./dispatch').ReissueLine[]; issueSource: import('./dispatch').IssueSource | null } | null;
}

export interface InvDocSummary extends Pick<InvDoc, 'id' | 'docNo' | 'docType' | 'status' | 'docDate' | 'amountCents' | 'noPo' | 'urgent' | 'direct'> {
  partyName: string | null;
  lineCount: number;
  summary: string;
  warehouseName: string | null;
  /** 入库差价单（docs/DEPT_ASSETS.md 第 6 节） */
  priceFix: boolean;
  /** 急采已生效、还没补采购单 */
  needsBackfill: boolean;
  /** 急采已经按金额分级审批通过（8.0.1）：已提交的急采据此分「审批中」与「待验收」 */
  urgentApproved: boolean;
  /** 领料：部门是否已签收（其他单据为空） */
  deptSigned: boolean | null;
  createdByName: string;
  createdAt: string;
}

/** 退供应商的供应商答复（#20） */
export interface SupplierAnswer {
  agreed: boolean;
  /** 对方同意的日期（不同意时为空） */
  date: string | null;
  note: string;
  byName: string;
  at: string;
}

/**
 * 已生效退货的扣款去向（v0.7.12）：挂账的先抵原收货单还没付的部分（appliedCents），多出来的是退货余额，
 * 可以核销到以后的应付或登记供应商退款；现付供应商的退货不记应付，整笔等供应商退款（迁移前的视为已了结）。
 */
export interface ReturnCredit {
  settlement: import('./expenses').SupplierSettlement;
  appliedCents: number;
  offsetCents: number;
  refundedCents: number;
  /** 还可以核销或退款的余额 */
  availableCents: number;
}

/** 退供应商单在「待供应商确认」超过这么多天时在工作台标红（待确认） */
export const SUPPLIER_ANSWER_DUE_DAYS = 7;

/** 库存卡：一个物料在一个仓的流水（v0.7.11 起按仓） */
export interface StockCard {
  material: Material;
  warehouse: { id: number; name: string; kind: Warehouse['kind'] };
  /** 这个物料在各仓的结存：总仓在前，部门小仓只列有过收发的 */
  balances: { warehouseId: number; name: string; kind: Warehouse['kind']; stockMilli: number }[];
  moves: StockMoveRow[];
  pending: { id: number; docNo: string; docType: InvDocType; status: InvDocStatus; docDate: string; qtyMilli: number }[];
  /** 总仓剩下的批次与有效期（8.3.12 FR-01）：先进先出推算，入库时填过有效期的才有，按剩余天数升序 */
  expiryLots: ExpiryLot[];
}

/** 报表选的仓：某一个仓，或「全部合计」 */
export type WarehouseSel = number | 'all';

export interface StockMoveRow {
  id: number;
  moveType: MoveType;
  qtyDeltaMilli: number;
  qtyAfterMilli: number;
  docDate: string;
  createdAt: string;
  docId: number;
  docNo: string;
  docType: InvDocType;
  partyName: string | null;
  operatorName: string;
  note: string;
}

/**
 * 期间收发汇总；出库类为正数，盘点调整与冲销带正负号。begin + 各项 = closing。
 * 总仓与「全部合计」：issued 是领料出、issueReturned 是退回进；部门小仓反过来：issued 是从总仓领进、issueReturned 是退回总仓（v0.7.11）。
 */
export interface StockSummaryRow {
  materialId: number;
  code: string;
  name: string;
  specification: string;
  inventoryUnit: string;
  active: boolean;
  /** 期间开始前的结存 */
  begin: number;
  /** 本期录入的初始库存 */
  opening: number;
  received: number;
  issued: number;
  issueReturned: number;
  directUsed: number;
  damaged: number;
  countAdjusted: number;
  supplierReturned: number;
  voided: number;
  closing: number;
}

export interface InventoryOverview {
  scopeName: string;
  /** 领料超过 ISSUE_SIGN_DUE_DAYS 天部门没签收 */
  unsignedIssues: number;
  /** 部门退库等库管收货的（迁移 1083） */
  deptReturnsWaiting: number;
  /** 入库价格和采购单不一样、等采购确认的收货单（迁移 1112） */
  priceDiffsPending: number;
  /** 部门入库：等库管签字的、等采购建物料的（迁移 1114） */
  deptInboundsToSign: number;
  deptInboundsMissing: number;
  /** 急采待仓库验收、待补采购单 */
  urgentToVerify: number;
  urgentToBackfill: number;
  /** 退货待供应商确认的张数，其中超过 SUPPLIER_ANSWER_DUE_DAYS 天的（v0.7.12） */
  awaitingSupplier: number;
  awaitingSupplierOverdue: number;
  materialCount: number;
  lowCount: number;
  pendingCounts: number;
  pendingApprovals: number;
  todayIn: number;
  todayOut: number;
}

export interface CheckItem {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

/** 赠品入库台账（8.0.1 采购组整改 09，CG09）：只记台账，不进库存结存、不记成本 */
export interface GiftReceipt extends VoidTrail {
  id: number;
  docNo: string;
  receivedOn: string;
  material: { id: number; code: string; name: string } | null;
  name: string;
  qtyMilli: number;
  unit: string;
  supplier: { id: number; name: string } | null;
  receipt: { id: number; docNo: string } | null;
  note: string;
  status: 'valid' | 'voided';
  createdByName: string;
  createdAt: string;
}

/** 收货时能一起验收的采购经办（#17；8.2.32 R8 带岗位与有没有仓库验收的权限） */
export interface CoAcceptor {
  id: number;
  displayName: string;
  /** 岗位（没有新岗位的老账号写原来的角色） */
  positionLabel: string;
  /** 采购 / 仓库的验收角色（职责有采购经办或物资经办、或外联部岗位）：页面默认只列这些；店主账号不算，「显示全部」里有 */
  receiving: boolean;
}

/**
 * 收货的计量方式（8.3.13 ERP V1.1 FR-02；店主 2026-12-13 加自定义单位，docs/ERP_SUPPLY_1209.md 第 24 节）：
 * 按台 / 件数（count，整数）、按重量（weight，可有小数）、自定义单位（custom，库管自己填单位名称与折合多少库存单位）；同一条收货不混用。
 * 入库数量一律按库存单位记；按重量（库存单位不是重量单位的）与自定义单位另记「用什么单位点的、1 个折合多少库存单位」
 */
export const RECEIPT_MEASURES = ['count', 'weight', 'custom'] as const;
export type ReceiptMeasure = (typeof RECEIPT_MEASURES)[number];
export const RECEIPT_MEASURE_LABELS: Record<ReceiptMeasure, string> = { count: '按台/件数', weight: '按重量', custom: '自定义单位' };
/** 算重量单位的库存单位（按重量登记要库存单位是其中之一，或另选一个重量单位并填换算） */
export const WEIGHT_UNITS = ['kg', 'KG', '公斤', '千克', 'g', '克', '斤', '两', '吨'] as const;
export const isWeightUnit = (unit: string) => (WEIGHT_UNITS as readonly string[]).includes(unit.trim());
/** 按重量收、库存单位不是重量单位时，页面给选的重量单位 */
export const WEIGHT_UNIT_CHOICES = ['kg', '斤', 'g', '两', '吨'] as const;
/** 收货的录入单位（自定义单位的名称）最多几个字；换算最大到 1 个单位 = 100 万库存单位 */
export const MEASURE_UNIT_MAX = 8;
export const MEASURE_FACTOR_MAX_MILLI = 1_000_000_000;
/** 收货行没记计量方式（旧行）时：称重的物料或库存单位是重量单位的按重量，其余按台 / 件数 */
export const measureOf = (line: { measure?: ReceiptMeasure | null; inventoryUnit: string }, weighed = false): ReceiptMeasure =>
  line.measure ?? (weighed || isWeightUnit(line.inventoryUnit) ? 'weight' : 'count');
/**
 * 计量方式写给人看的说法：按台 / 件数的带上库存单位（「按台数」「按瓶数」；单位长或本身是重量单位的写「按件数」），
 * 按重量与自定义单位的带上点数用的单位
 */
export function receiptMeasureText(measure: ReceiptMeasure, inventoryUnit: string, measureUnit?: string | null): string {
  const unit = inventoryUnit.trim();
  if (measure === 'count') return unit && unit.length <= 2 && !isWeightUnit(unit) ? `按${unit}数` : '按件数';
  if (measure === 'weight') return `按重量（${measureUnit || unit}）`;
  return measureUnit ? `自定义单位（${measureUnit}）` : '自定义单位';
}

// ───────────────────────── 物料批量导入（8.3.14 ERP V1.1 FR-04，docs/ERP_V11.md 第 4 节） ─────────────────────────

/** 模板的列（第一行是表头，顺序不限，按名称找；带 * 的必填） */
export const MATERIAL_IMPORT_COLUMNS = [
  '编码',
  '名称',
  '分类',
  '规格',
  '库存单位',
  '小数位',
  '采购单位',
  '换算',
  '参考价（元）',
  '默认供应商编码',
  '低库存提醒',
  '条形码',
  '库位',
  '管效期',
  '保质期天数',
  '备注',
] as const;
export const MATERIAL_IMPORT_REQUIRED = ['编码', '名称', '库存单位'] as const;
/** 一份文件最多多少行（8.3.60 起 5000：SCM 商品分类明细一份 4300 行） */
export const MATERIAL_IMPORT_MAX_ROWS = 10_000;
/** SCM 表「处理结果：待确认」、新编号还没定、先用原物品编号导入的物料，备注开头记这几个字（店主 2026-12-11，ES35）；物品资料按它筛 */
export const PENDING_CODE_NOTE = '新编号待确认';
export const hasPendingCode = (note: string | null | undefined) => (note ?? '').startsWith(PENDING_CODE_NOTE);

/**
 * 导入方式（8.3.60，店主 2026-12-05）：
 *   · append 追加：只建新编码的物料，编码已有的跳过；原物品编号已有的预览里问要不要覆盖（覆盖 = 原物料改成新编号、按表更新，不覆盖 = 跳过）；
 *   · replace 全部覆盖：只保留这次导入的物料——编码已有的按表更新、原物品编号已有的改成新编号再更新、没有的新建，
 *     表里没有的物料一律停用（有库存流水，不能删，停用后档案里默认看不到，要用再启用）。
 *   · update 按表更新（店主 2026-12-27，docs/ERP_V11.md 第 4.7 节）：导出来改完再导回来用。编码已有的只改表里和现在不一样的，
 *     空着的格子不改，没有的新建，表里没有的物料不动、不停用。
 */
export const MATERIAL_IMPORT_MODES = ['append', 'update', 'replace'] as const;
/** 导入认出来的是哪种表：门店《SKU 录入》表（现在的模板，按必填选填逐行核对）、SCM 明细与编码总表、原来的模板 */
export type MaterialSheetKind = 'sku' | 'scm' | 'plain';
export type MaterialImportMode = (typeof MATERIAL_IMPORT_MODES)[number];
export const MATERIAL_IMPORT_MODE_LABELS: Record<MaterialImportMode, string> = { append: '追加', update: '按表更新', replace: '全部覆盖' };
/** SKU 表里的商品图一次最多几张（一张一张传，太多了分几份） */
export const MATERIAL_IMPORT_MAX_IMAGES = 1000;

/**
 * SKU 物料信息导入（店主 2026-12-11「从同一张表格导入商品和报价」，ES28，docs/ERP_SUPPLY_1209.md 第 17 节）：
 * 物品资料的表里多带这几列（列名同商城 SKU 导入模板），同一行一并建这一家供应商的报价（草稿，或勾了「一并提交审核」建成待审核）。
 * 表头有「未税单价（元）」才算带报价；一行写了供应商或单价的才建报价，没写的照旧只导物品资料。
 * 报价编码自动编成「物品编码-供应商编码」；这家供应商已有这样物品的报价的不重复建（提醒，改价到「供应商报价」里改）。
 */
export const MATERIAL_QUOTE_COLUMNS = ['供应商编码', '供应商名称', '未税单价（元）', '税率（%）', '起订量', '交期（天）', '运费（元）', '价格有效期至', '适用门店'] as const;

export interface MaterialImportIssue {
  /** 文件里的行号（Excel 的行号；CSV 表头是第 1 行） */
  row: number;
  code: string;
  message: string;
  /** 表里这一行的名称（编码空着时页面用它认是哪一样；以前的记录没有） */
  name?: string;
}

/** 表里公式坏了的一列（#REF!、#N/A……）：rows 是坏了几行，blocks 是这几行不导（false = 当没填、照导） */
export interface MaterialImportFormulaError {
  column: string;
  error: string;
  rows: number;
  blocks: boolean;
}

/** 全部覆盖时按表更新的一样：from 有值 = 原物品编号改成新编号 */
export interface MaterialImportUpdate {
  row: number;
  code: string;
  name: string;
  from: string | null;
  /** 按表更新：这一样改了什么（「参考价 ¥36.00 → ¥38.00」）；全部覆盖不列 */
  changes?: string[];
}

/** 表里带了商品图的一行：图加到哪一样物料上（existing = 物料已有，false = 这次新建的） */
export interface MaterialImportPicture {
  row: number;
  code: string;
  name: string;
  existing: boolean;
  /** 图片在文件里的路径（xl/media/…），页面照它从文件里取图、传上来 */
  paths: string[];
}

/** 追加时原物品编号已有的一行（店主 2026-12-05「需要提醒是否覆盖」）：from / fromName 是已有的那样物料 */
export interface MaterialImportOldMatch {
  row: number;
  code: string;
  name: string;
  from: string;
  fromName: string;
}

/** 全部覆盖时要停用的一样（表里没有）；hasStock：还有库存 */
export interface MaterialImportDeactivate {
  code: string;
  name: string;
  hasStock: boolean;
}

/**
 * 名称和规格与已有物料（或表里前面一行）相同、编码不同的一行，逐行问是不是同一样（店主 2026-12-26「加上同名提醒」，ES51）：
 * 是同一样的不新建（追加：原物料不改；全部覆盖：原物料按这一行更新、改成表里的编码），不是的照建。没选完不能写入
 */
export interface MaterialImportSameMatch {
  code: string;
  name: string;
  specification: string;
  unit: string;
  active: boolean;
  /** true = 物品资料里已有的；false = 这份表里前面一行（也是要新建的） */
  existing: boolean;
  /** 表里也对上它的那一行（没有的为 null）；existing 为 false 时就是那一行 */
  row: number | null;
}
export interface MaterialImportSameName {
  row: number;
  code: string;
  name: string;
  specification: string;
  unit: string;
  matches: MaterialImportSameMatch[];
  /** 选过了没有；选过的 same = 是哪一样的编码，null = 不是同一样、照建 */
  decided: boolean;
  same: string | null;
}
/** 导入的人选的：seen 是选的时候列出来的那几样的编码（之后又多了一样同名的，要重新选） */
export interface MaterialImportSamePick {
  row: number;
  same: string | null;
  seen: string[];
}
/** 选的还算不算数（页面与服务端同一条）：选的那一样还在列；选「不是」的，现在列出来的几样当时都看过 */
export const samePickFits = (matches: readonly MaterialImportSameMatch[], pick: MaterialImportSamePick | undefined): pick is MaterialImportSamePick =>
  !!pick && (pick.same === null ? matches.every((m) => pick.seen.includes(m.code)) : matches.some((m) => m.code === pick.same));

/** 预览：能建的、要更新的、要停用的、要跳过的、有问题的（写入时不建、不改），以及只提醒不拦的 */
/**
 * 编码列（店主 2026-12-10「表格的标题可能是SCM编码或者其他之类的，如表格出现多个编码，需要手动选择使用哪一个作为SKU编码」，
 * docs/ERP_SUPPLY_1209.md 第 14 节）：表头像编码的列都列出来；一列当 SKU 编码（就是物料编码），其余的可以记成原编码、条形码，或者不导
 */
export type MaterialCodeRole = 'code' | 'oldCode' | 'barcode';
export const MATERIAL_CODE_ROLE_LABELS: Record<MaterialCodeRole, string> = { code: 'SKU 编码', oldCode: '原编码', barcode: '条形码' };
export interface MaterialCodeColumn {
  /** 表头里的第几列（从 0 起） */
  index: number;
  header: string;
  /** 前几行的值，给导入的人认是哪一种编码 */
  samples: string[];
  /** 按表头的名字猜的用途 */
  suggested: MaterialCodeRole;
}
/** 导入的人选的：哪一列当 SKU 编码、哪一列记原编码、哪一列记条形码（null = 不导） */
export interface MaterialCodeChoice {
  code: number;
  oldCode: number | null;
  barcode: number | null;
}

/** 一并建的一条报价：existingMaterial 为 true 的挂在物品资料里已有的那一样上（物品资料不改） */
export interface MaterialImportQuote {
  row: number;
  code: string;
  materialName: string;
  supplierName: string;
  skuCode: string;
  priceCents: number;
  taxRateBp: number;
  existingMaterial: boolean;
}

/** 表内重复项中的一行（名称、规格、品牌都一样，提醒后支持每组只导入其中一行） */
export interface MaterialImportDuplicateRow {
  row: number;
  code: string;
  category: string;
  unit: string;
  refPriceCents: number | null;
  hasQuote: boolean;
  hasPictures: boolean;
}
/** 表内名称、规格、品牌都一样的一组重复行（至少 2 行） */
export interface MaterialImportDuplicateGroup {
  /** 这一组最先出现的那一行（稳定标识） */
  firstRow: number;
  name: string;
  specification: string;
  brand: string;
  /** 按表里先后排的全部重复行 */
  rows: MaterialImportDuplicateRow[];
  /** 当前计划保留导入的那一行（默认 firstRow） */
  keepRow: number;
}
/** 重复组指定保留哪一行 */
export interface MaterialImportDuplicatePick {
  firstRow: number;
  keepRow: number;
}

export interface MaterialImportPreview {
  fileName: string;
  fileSha256: string;
  encoding: string;
  rowCount: number;
  mode: MaterialImportMode;
  /** 认出来的表：scm = SCM 商品分类明细 / 物资编码总表这类，plain = 原来的模板 */
  format: MaterialSheetKind;
  ready: { row: number; code: string; name: string }[];
  updates: MaterialImportUpdate[];
  deactivate: MaterialImportDeactivate[];
  skipped: MaterialImportIssue[];
  failed: MaterialImportIssue[];
  warnings: MaterialImportIssue[];
  /** 公式坏了的列，页面上统一写怎么改（逐行的在 failed、warnings 里） */
  formulaErrors: MaterialImportFormulaError[];
  /** 追加时原物品编号已有的行（不管勾没勾覆盖都列出来，页面上问要不要覆盖） */
  oldMatches: MaterialImportOldMatch[];
  /** 这次预览是不是按「覆盖原编号的物料」算的 */
  overwriteOld: boolean;
  /** 名称和规格相同、编码不同的行（ES51）；没选的不算在 ready、updates 里，选过的照选的算 */
  sameNames: MaterialImportSameName[];
  /** 表内名称、规格、品牌都一样的重复项（提醒后可确认每组只导入其中一行，其余跳过） */
  duplicateGroups: MaterialImportDuplicateGroup[];
  /** 表里像编码的列（两列以上时页面上让导入的人定每一列的用途） */
  codeColumns: MaterialCodeColumn[];
  /** 这次预览按的用途（导入的人选的，或按表头猜的）；needsCodeChoice 时为 null */
  codeChoice: MaterialCodeChoice | null;
  /** 两列以上都像 SKU 编码、导入的人还没选：这时不逐行核对，选好再预览 */
  needsCodeChoice: boolean;
  /** 表里带了报价几列（有「未税单价（元）」列，ES28） */
  quoteMode: boolean;
  /** 一并建的报价（有问题的行不建物品、也不建报价） */
  quotes: MaterialImportQuote[];
  /** 报价建成待审核（预览里勾「一并提交审核」）；false 建成草稿 */
  submitQuotes: boolean;
  /** 同一个文件这种方式最近一次写入；按表更新、全部覆盖可以多确认一次再写（店主 2026-12-11，ES36），repeatNo 是那一次是第几次重写（第一次是 0） */
  duplicateOf: { id: number; createdAt: string; createdByName: string; repeatNo: number; mode: MaterialImportMode } | null;
  /** 按表更新时表里和现在一样、不用改的几行 */
  unchanged: number;
  /** 表里带的商品图：写入时加到已有图的后面 */
  pictures: MaterialImportPicture[];
}

export interface MaterialImportResult {
  id: number;
  fileName: string;
  rowCount: number;
  mode: MaterialImportMode;
  createdCount: number;
  updatedCount: number;
  /** 其中按原物品编号改了编码的 */
  renamedCount: number;
  deactivatedCount: number;
  /** 停用的物料（导入记录列表里最多带 200 样，看单次记录是全部） */
  deactivated: { code: string; name: string }[];
  /** 《SKU 录入》表里由系统编的号（店主 2026-12-27，ES79；同上，列表里最多带 200 样） */
  numberedCount: number;
  numbered: { row: number; code: string; name: string }[];
  skipped: MaterialImportIssue[];
  failed: MaterialImportIssue[];
  warnings: MaterialImportIssue[];
  /** 一并建的报价几条（ES28）；quoteSubmitted 建成待审核还是草稿 */
  quoteCount: number;
  quoteSubmitted: boolean;
  /** 预览之后才没建成的报价（物品没建成、报价编码刚被别人用了） */
  quoteLost: MaterialImportIssue[];
  /** 同一个文件第几次重写（第一次是 0；追加不能重写，ES36） */
  repeatNo: number;
  /** 加了几张商品图、加到几样物料上 */
  imageCount: number;
  imageMaterials: number;
  createdByName: string;
  createdAt: string;
  /** 退回过的：谁、几点、退了什么（店主 2026-12-27，ES85） */
  revert: MaterialImportRevert | null;
  /** 这次全部覆盖能不能退回；不能的写为什么（追加导入、退回过的两个都是空） */
  canRevert: boolean;
  revertBlocked: string | null;
}

/** 退回时没动的一样：导入以后又改过、已经用上了……写明为什么 */
export interface MaterialImportKept {
  code: string;
  name: string;
  reason: string;
}

/** 退回以后留着的结果（导入记录列表里 kept 最多带 200 样，看单次记录是全部） */
export interface MaterialImportRevert {
  createdByName: string;
  createdAt: string;
  /** 恢复启用、改回原样、停用（那次新建的）各几样；报价退回草稿几条、已经上架不动的几条 */
  enabled: number;
  restored: number;
  deactivated: number;
  quotesToDraft: number;
  quotesKept: number;
  keptCount: number;
  kept: MaterialImportKept[];
}

/** 退回之前先看一遍会动什么；digest 是看到的这一份的摘要，退回时对不上（期间资料又变了）要重新看 */
export interface MaterialImportRevertPreview {
  importId: number;
  fileName: string;
  createdByName: string;
  createdAt: string;
  digest: string;
  enable: { code: string; name: string }[];
  /** 改回原样的：现在的编码与名称，改回哪几项；编码、名称变了的写改回成什么 */
  restore: { code: string; name: string; toCode: string | null; toName: string | null; fields: string[] }[];
  deactivate: { code: string; name: string }[];
  quotesToDraft: number;
  quotesKept: number;
  kept: MaterialImportKept[];
}

// ───────────────────────── 库存预警记录（8.3.16 ERP V1.1 FR-09） ─────────────────────────

export interface StockAlert {
  id: number;
  materialId: number;
  code: string;
  name: string;
  inventoryUnit: string;
  decimals: number;
  /** 物料现在的提醒时间：'HH:MM' 每天，null 实时 */
  remindAt: string | null;
  raisedAt: string;
  /** 记预警时的总仓结存与下限 */
  stockMilli: number;
  thresholdMilli: number;
  notifyAt: string;
  /** 到了提醒时间 */
  due: boolean;
  /** 自动解除的时间与当时结存；没解除为空 */
  resolvedAt: string | null;
  resolvedStockMilli: number | null;
  currentStockMilli: number;
}

/** 预警记录一页（游标分页：nextCursor 是这一页最后一条的编号，空 = 没有了） */
export interface StockAlertPage {
  items: StockAlert[];
  nextCursor: number | null;
}

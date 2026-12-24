// 部门采购需求单与图片（v0.7.8，飞书需求 RQ-005 第二步，见 docs/REQUISITIONS.md）。

import type { RequestLineHold, RequestReviewRoute } from './request-route';

export type RequestStatus = 'submitted' | 'returned' | 'approved' | 'rejected' | 'cancelled' | 'issued';
export const REQUEST_STATUS_LABELS: Record<RequestStatus, string> = {
  submitted: '待审核',
  returned: '已退回',
  approved: '已通过',
  rejected: '不采购',
  cancelled: '已撤回',
  // 8.1.10 核库转领用（CK16）：每一行都从库存领用了，不再进采购
  issued: '已转领用',
};

/**
 * 核库（8.1.10，docs/ERP_V8110.md 第 2 节）：none 不用核 / 还没到（等主管确认）；pending 待核库；confirming 待部门确认替代；
 * done 核完；skipped 不用核（标了急、集采导入、总仓都没有、开关关着）；timeout 超时转采购。
 */
export type StockCheckState = 'none' | 'pending' | 'confirming' | 'done' | 'skipped' | 'timeout';
export const STOCK_CHECK_LABELS: Record<StockCheckState, string> = {
  none: '',
  pending: '待核库',
  confirming: '待部门确认替代',
  done: '已核库',
  skipped: '不用核库',
  timeout: '超时转采购',
};
/** 核库还没完：采购不能审核通过 */
export const stockCheckOpen = (s: StockCheckState) => s === 'pending' || s === 'confirming';

/** 一行的核库结果（8.1.10） */
export interface RequestLineStock {
  decision: 'issue' | 'substitute' | 'purchase';
  /** 领用了多少（这一行的单位，千分之一） */
  issuedQtyMilli: number;
  substitute: { materialId: number; materialName: string; qtyMilli: number; unit: string; state: 'pending' | 'accepted' | 'declined' | 'expired' | 'failed' } | null;
  /** 开的部门领料单；领料单冲销了的（voided）这一行不再算领用，照原来买 */
  issueDoc: { id: number; docNo: string; voided: boolean } | null;
  decidedByName: string;
  decidedAt: string;
  answeredByName: string | null;
}

/** 所需物品在总仓的结存（8.1.10，CK9、CK17）：只给选了物料的行；部门也看得到这几样 */
export interface RequestLineCentralStock {
  /** 总仓结存（库存单位，千分之一） */
  stockMilli: number;
  inventoryUnit: string;
  purchaseUnit: string;
  factorMilli: number;
  /** 这一行的单位能换算成库存单位（是库存单位或采购单位）；能换算时 lineQtyMilli 是结存换成这一行单位的数量 */
  convertible: boolean;
  lineQtyMilli: number | null;
  /** 物品的分类（ES38：核库时同类、有货的排前面推荐平替）；旧接口、演示里没有的按空 */
  category?: string;
}

/** 库管核库时每一行的处理（8.1.10）：领用的数量按这一行的单位，这一行的单位不能换算时按库存单位、整行领用；替代按替代品的库存单位 */
export type StockCheckLineInput =
  | { lineId: number; decision: 'issue'; qtyMilli: number }
  | { lineId: number; decision: 'substitute'; materialId: number; qtyMilli: number }
  | { lineId: number; decision: 'purchase' };

/** 替代品能选的物料（8.1.10）：库存物料、在用、总仓有结存的 */
export interface StockMaterialOption {
  id: number;
  code: string;
  name: string;
  specification: string;
  /** 分类（ES38：核库时同类的排前面，当平替推荐） */
  category: string;
  inventoryUnit: string;
  decimals: number;
  stockMilli: number;
}

/** 部门答复替代的结果（8.1.10）：同意时总仓不够了，这一行改成转采购（failed，message 写原因） */
export interface SubstituteAnswerResult {
  request: PurchaseRequest;
  outcome: 'accepted' | 'declined' | 'failed';
  message: string | null;
}

/**
 * 采购优先级（8.0.1 采购组整改 02，CG02）：紧急标红点、普通标绿点。
 * 8.1.31（采购商城对接，店主 2026-11-24 定三档）：加「较急」黄点——商城的红 / 黄 / 绿对应紧急 / 较急 / 普通；
 * 只有「紧急」不核库（较急照常核库），待审核按紧急 → 较急 → 普通排
 */
export type RequestPriority = 'urgent' | 'high' | 'normal';
export const REQUEST_PRIORITIES = ['urgent', 'high', 'normal'] as const satisfies readonly RequestPriority[];
export const PRIORITY_LABELS: Record<RequestPriority, string> = { urgent: '紧急', high: '较急', normal: '普通' };

/** 每一行最多挂几张图 */
export const MAX_LINE_IMAGES = 9;
/** 压缩后单张图片的上限（字节） */
export const MAX_IMAGE_BYTES = 1024 * 1024;
/** 浏览器压缩：最长边与 JPEG 质量 */
export const IMAGE_MAX_EDGE = 1600;
export const IMAGE_QUALITY = 0.8;

export interface ImageRef {
  id: number;
  /** 图片地址（要登录才能看） */
  url: string;
}

/** 需求行的进度：由采购单与收货单算出来（不手填） */
export interface RequestLineProgress {
  /** 对应的有效采购单行（撤回的采购单不算） */
  po: { id: number; docNo: string; status: string; supplierName: string } | null;
  /** 下单数量（采购单行的库存数量）与单位 */
  orderedMilli: number;
  /** 已生效的收货数量 */
  receivedMilli: number;
  /** 已生效的退供应商数量 */
  returnedMilli: number;
  /** 收货时拒收的数量与其中供应商要补发的（待补，8.1.51） */
  rejectedMilli: number;
  redeliverMilli: number;
  inventoryUnit: string | null;
  /** 这一行采购单合并了几行需求（1 就是只有这一行）；合并时下单、到货数量是整行的 */
  mergedLines: number;
  /** 还没下单、在没撤销的询价单里（v0.7.30）：询价、定标之后转采购单 */
  sourcing: { id: number; docNo: string } | null;
  /** 部门终止、不再要的数量（需求行的单位，docs/DEPT_ITEMS.md 第 4 节）；没终止为 0 */
  stoppedMilli: number;
  /** none 未下单；sourcing 询价中（v0.7.30）；ordered 已下单；partial 部分到货；received 已到货；closed 采购单已关闭、没到齐的不再到（v0.7.11）；issued 整行从库存领用（8.1.10）；stopped 整行终止、一点没到 */
  state: 'none' | 'sourcing' | 'ordered' | 'partial' | 'received' | 'closed' | 'issued' | 'stopped';
}

export interface RequestLine {
  id: number;
  lineNo: number;
  materialId: number | null;
  materialName: string | null;
  name: string;
  purpose: string;
  qtyMilli: number;
  unit: string;
  link: string;
  details: string;
  refPriceCents: number | null;
  note: string;
  images: ImageRef[];
  progress: RequestLineProgress;
  /** 集采导入（06）带进来的：申请人、采购途径、供应商；2026-12-09 需求 5 起填单的申请人也能选供应商 */
  applicant: string;
  channel: string | null;
  supplier: { id: number; name: string } | null;
  /** 申请人写的供应商信息（2026-12-09 需求 5）：档案里没有的名称、联系人、电话，没写为空字符串 */
  supplierInfo: string;
  /** 核库结果（8.1.10）：没核过的为空 */
  stock: RequestLineStock | null;
  /** 所需物品的总仓结存（8.1.10）：手填的新品为空 */
  centralStock: RequestLineCentralStock | null;
  /** 采购商城带来的（8.1.31）：SKU 编码与价格版本、品牌型号、预期分类、采购理由、运费、税率（填单的都为空） */
  mall: RequestLineMallInfo | null;
  /** 到货与补发（8.2.32 R1）：下了采购单的行才有；待补发大于 0 时库管能「去补发」 */
  reissue: import('./dispatch').ReissueLine | null;
  /** 在总仓留着的货（docs/DEPT_ASSETS.md 第 7 节）；发齐了、没排队的为空 */
  hold: RequestLineHold | null;
}

/** 采购商城提来的需求单多记的几项（8.1.31） */
export interface RequestMallInfo {
  externalNo: string;
  /** 部门共用账号提交时的实际经办人 */
  contactName: string;
  store: { id: number; name: string } | null;
  entity: { id: number; name: string } | null;
  budgetProject: string;
  deliveryAddress: string;
  paymentIntent: MallPaymentIntent | null;
}
export type MallPaymentIntent = 'company_direct' | 'dept_petty';
export const PAYMENT_INTENT_LABELS: Record<MallPaymentIntent, string> = { company_direct: '公司直付', dept_petty: '部门备用金' };

export interface RequestLineMallInfo {
  skuCode: string;
  priceVersion: string;
  brandModel: string;
  expectedCategory: string;
  reasonText: string;
  freightCents: number | null;
  /** 税率（基点，1300 = 13%） */
  taxRateBp: number | null;
  /** 自主申请（8.1.51）：standard 非定制 / custom 定制；选品的行为空 */
  customKind: MallCustomKind | null;
  /** 定制的结构化要求（8.1.51） */
  customSpec: MallCustomSpec | null;
}

/** 商城自主申请分两种（店主 2026-11-26）：非定制（商城里没有的现成品）、定制（按要求做的：印刷品、工服、物料定做……） */
export type MallCustomKind = 'standard' | 'custom';
export const MALL_CUSTOM_KIND_LABELS: Record<MallCustomKind, string> = { standard: '非定制', custom: '定制' };
/** 定制的要求：尺寸规格、材质工艺、使用场景、要不要先打样、预算（含税总价，分；不知道的空着） */
export interface MallCustomSpec {
  size: string;
  /** 8.2.6 起叫「工艺要求」（之前的单写的是「材质工艺」，原样显示） */
  craft: string;
  scene: string;
  sample: boolean;
  budgetCents: number | null;
  /** 8.2.6（需求变更文档 v0.2 图 1）：材质、允许误差、颜色 / 表面、图纸链接、设计版本；之前的单没有这几项 */
  material?: string;
  tolerance?: string;
  color?: string;
  drawingUrl?: string;
  designVersion?: string;
}

/**
 * 部门主管确认（8.0.17，LC1）：none 不用确认；pending 等主管确认（确认后采购才能通过）；confirmed 已确认。
 * head 是提交时这个部门的主管（要他确认；不用确认的为空）。
 */
export interface RequestDeptConfirm {
  state: 'none' | 'pending' | 'confirmed';
  head: { id: number; name: string } | null;
  confirmedByName: string | null;
  confirmedAt: string | null;
}

/**
 * 已通过的需求单都转成了采购单（8.3.8，店主 2026-12-02）：要买的行都在有效的采购单里（整行领用的不用买），至少一行下了单。
 * 还在询价单里的行不算转完（Codex 审查 b4ab05b）。只是显示上的状态（库里仍是 approved，到货、退货照旧按采购单回写）；
 * 还有没下单的行时照旧写「已通过」。
 */
export const requestConverted = (r: { status: RequestStatus; unorderedLines?: number; orderedLines?: number }): boolean =>
  r.status === 'approved' && r.unorderedLines === 0 && (r.orderedLines ?? 0) > 0;

/** 列表、详情上显示的状态：待审核的需求单还在等主管确认时写「待主管确认」；已通过、都转了采购单的写「已转采购单」 */
export const requestStatusLabel = (r: {
  status: RequestStatus;
  deptConfirm: Pick<RequestDeptConfirm, 'state'>;
  stockCheck?: StockCheckState;
  unorderedLines?: number;
  orderedLines?: number;
  lineCount?: number;
  stoppedLines?: number;
  reviewRoute?: RequestReviewRoute;
}): string =>
  r.status === 'submitted' && r.reviewRoute === 'gmo'
    ? '待总经办批'
    : r.status === 'submitted' && r.deptConfirm.state === 'pending'
      ? '待主管确认'
      : r.status === 'submitted' && r.stockCheck && stockCheckOpen(r.stockCheck)
        ? STOCK_CHECK_LABELS[r.stockCheck]
        : requestStopped(r)
          ? '已终止'
          : requestConverted(r)
            ? '已转采购单'
            : REQUEST_STATUS_LABELS[r.status];

/** 每一行都终止了（库里仍是 approved，docs/DEPT_ITEMS.md 第 4 节） */
export const requestStopped = (r: { status: RequestStatus; lineCount?: number; stoppedLines?: number }): boolean => r.status === 'approved' && !!r.lineCount && r.stoppedLines === r.lineCount;

export interface PurchaseRequestSummary {
  id: number;
  docNo: string;
  status: RequestStatus;
  /** 部门主管确认（8.0.17） */
  deptConfirm: RequestDeptConfirm;
  /** 核库（8.1.10） */
  stockCheck: StockCheckState;
  /** 进待核库的时刻（24 小时从这里算；不核库的为空） */
  stockCheckSince: string | null;
  department: { id: number; name: string };
  requester: { id: number; name: string };
  needBy: string | null;
  createdAt: string;
  /** 采购优先级（02） */
  priority: RequestPriority;
  /** 这一轮提交的时间（退回后再提交、修改都算重新提交） */
  submittedAt: string;
  /** 每日截单（03）：截单后提交的最早哪天能通过；截单前提交或没开截单的为空 */
  approvableOn: string | null;
  /** 截单后提交、今天还不能通过 */
  lockedToday: boolean;
  /** 填单的、集采导入的（06），部门表格导入的（供应链二次整改 02），还是采购商城提来的（8.1.31） */
  source: 'form' | 'import' | 'sheet' | 'mall';
  /** 商城申请单号（商城来的才有，8.1.31） */
  externalNo: string | null;
  /** 最近一次改动（提交、审核、退回、主管确认、核库……） */
  updatedAt: string;
  lineCount: number;
  /** 前几行的名称 */
  summary: string;
  /** 已下单的行数 */
  orderedLines: number;
  /** 已通过、还没下单（也没在询价单里、没整行领用）的行（8.3.8）：列表行与详情上的「转采购单」带这些行去新建采购单；别的状态为空 */
  openLineIds: number[];
  /** 还要买、还没在有效的采购单里的行数（询价中的也算，8.3.8）：为 0 且下过单的显示「已转采购单」 */
  unorderedLines: number;
  /** 终止了的行数、还在等终止确认的行数（docs/DEPT_ITEMS.md 第 4 节） */
  stoppedLines: number;
  pendingStops: number;
  /** 已到货的行数 */
  receivedLines: number;
  /** 提交时定的路（docs/DEPT_ASSETS.md 第 7 节）：照常审批、不用审批、超量由总经办批；为什么 */
  reviewRoute: RequestReviewRoute;
  routeNote: string;
}

export interface PettySource {
  key: string;
  entityId: number;
  storeId: number;
  supplier: string;
  items: string;
  qty: number;
  amountCents: number;
  quoteNote: string;
  necessityNote: string;
  splitNote: string;
  kind: string;
  urgent: boolean;
  departmentId: number;
  imageIds: number[];
  link: string;
}
export interface PurchaseRequest extends PurchaseRequestSummary {
  pettySource?: PettySource | null;
  /** 看的人现在能不能做主管确认 / 主管退回（这张单在等主管确认，而且我是它的主管、这个部门现在的主管或店主） */
  canDeptConfirm: boolean;
  /** 看的人现在能不能核库（8.1.10：有「核库」权限，这张单待核库） */
  canStockCheck: boolean;
  /** 看的人现在能不能答复替代提议（8.1.10：提单人、这个部门的主管或店主，这张单待部门确认替代） */
  canAnswerSubstitute: boolean;
  /** 核库的人与时刻（超时转采购的没有人） */
  stockCheckedByName: string | null;
  stockCheckedAt: string | null;
  note: string;
  /** 超过免审批天数时提单人写的原因 */
  overReason: string;
  /** 超量申购在审批中心走到哪了；不走总经办的为空 */
  overApproval: import('./approvals').ApprovalBrief | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reason: string | null;
  isSynthetic: boolean;
  /** 采购商城提来的单多记的几项（8.1.31，docs/MALL_V8131.md）；别的来源为空 */
  mall: RequestMallInfo | null;
  lines: RequestLine[];
  approvals: { id: number; action: string; actorName: string; reason: string; createdAt: string }[];
}

export interface RequestsList {
  requests: PurchaseRequestSummary[];
  /**
   * 当前账号：所属部门、能不能审核；headOf 是我当主管的部门（8.0.17）。
   * seesPrices（店主 2026-12-13，shared/request-prices.ts）：看不看得到参考单价与金额；看不到的人拿到的这些字段是空的，填单页没有「参考单价」
   */
  me: { departmentId: number | null; departmentName: string | null; canReview: boolean; canCreate: boolean; headOf: number[]; canStock: boolean; seesPrices: boolean };
}

/** 已通过、还没下单的需求行（转采购单用） */
export interface OpenRequestLine {
  id: number;
  requestId: number;
  requestNo: string;
  department: { id: number; name: string };
  requesterName: string;
  materialId: number | null;
  materialName: string | null;
  name: string;
  purpose: string;
  qtyMilli: number;
  unit: string;
  link: string;
  details: string;
  refPriceCents: number | null;
  images: ImageRef[];
  /** 排序用（CG02）：所在需求单的优先级、期望到货日期、提交时间 */
  priority: RequestPriority;
  needBy: string | null;
  submittedAt: string;
  /** 集采导入带进来的申请人、采购途径、供应商（转采购单时按供应商分组） */
  applicant: string;
  channel: string | null;
  supplier: { id: number; name: string } | null;
  /** 申请人写的供应商信息（2026-12-09 需求 5） */
  supplierInfo: string;
  /** 已经从库存领用的数量（这一行的单位，8.1.10）：转采购单时默认买剩下的 */
  issuedQtyMilli: number;
  /** 总仓已经给它留着的数量（这一行的单位）：等库管发，不用买 */
  heldQtyMilli: number;
  /** 商城需求选定的成交方案（8.1.51）：供应商（没建档的只有名字）、含税单价、交期；没选定的为空 */
  plan: { supplierId: number | null; supplierName: string; unitPriceCents: number; taxRateBp: number; leadDays: number } | null;
}

/** 提需求单要用的选项：用途、部门、可选的物料（部门申购没有库存查看权限，也能从这里选物料） */
export interface RequestMeta {
  purposes: string[];
  departments: { id: number; name: string }[];
  materials: { id: number; code: string; name: string; category: string; specification: string; purchaseUnit: string; inventoryUnit: string }[];
  /** 在用的供应商（2026-12-09 需求 5：申请人选供应商；只有编号与名称） */
  suppliers: { id: number; code: string; name: string }[];
  me: RequestsList['me'];
  /** 每日截单（03）：开着时截单时间（门店时区） */
  cutoff: { enabled: boolean; time: string };
}

export const imageUrl = (id: number) => `/api/erp/images/${id}`;

// ───────────────────────── 集采导入（8.0.1 采购组整改 06，CG06；供应链二次整改 01 改成最终版） ─────────────────────────

/** 集采模板就是采购组的最终版收集表（供应链二次整改 01，GY12）：第 1 行是标题、第 2 行是表头，名字与顺序都不动 */
export const REQUEST_IMPORT_TITLE = '品牌新增寻款采购清单';
export const REQUEST_IMPORT_COLUMNS = ['序号', '是否下单', '是否到货', '是否退货', '产品名称', '用途', '采购数量', '备注', '产品详情', '参考链接渠道'] as const;
/** 必填（表头橙色）；表头按名字认，这两列也认 8.0.1 旧模板的「物品名称」「数量」 */
export const REQUEST_IMPORT_REQUIRED = ['产品名称', '采购数量'] as const;
/** 线下跟踪的三列：只能填是、否或空着；标了「是」的行默认不导入（GY15） */
export const REQUEST_IMPORT_OFFLINE_COLUMNS = ['是否下单', '是否到货', '是否退货'] as const;
/** 一份文件最多多少行 */
export const REQUEST_IMPORT_MAX_ROWS = 500;

export interface RequestImportRow {
  /** 文件里的行号（表头是第 1 行） */
  row: number;
  seq: string;
  department: { id: number; name: string } | null;
  departmentText: string;
  applicant: string;
  name: string;
  /** 用途：最终版里自由填写，原样记在需求行上（空着记「其他」） */
  purpose: string;
  unit: string;
  qtyMilli: number | null;
  priority: RequestPriority;
  needBy: string | null;
  channel: 'online' | 'self' | 'supplier' | null;
  supplier: { id: number; name: string } | null;
  note: string;
  details: string;
  link: string;
  /** 物品名称与物料档案里的名称一样的：带上物料；不一样的按新产品 */
  material: { id: number; name: string } | null;
  /** 表里标了「是」的线下跟踪列（是否下单、是否到货、是否退货） */
  offline: string[];
  /** 这一行不导入（线下已经下单、到货或退货，又没勾「线下已下单的也导入」） */
  skipped: boolean;
  /** 这一行的问题（空 = 可以导入）；不导入的行有问题也不挡 */
  issues: string[];
}

export interface RequestImportPreview {
  fileName: string;
  sha256: string;
  rows: RequestImportRow[];
  /** 合成几张需求单：部门 + 优先级 + 期望到货日期 */
  groups: { department: string; priority: RequestPriority; needBy: string | null; lines: number }[];
  /** 要导入的行里有问题的行数 */
  issueCount: number;
  /** 不导入的行数（线下已下单的） */
  skippedCount: number;
  /** 这份文件已经导入过 */
  duplicate: { id: number; createdAt: string; createdByName: string } | null;
}

export interface RequestImportResult {
  import: { id: number; fileName: string; rowCount: number; requestCount: number; skippedCount: number; createdAt: string; createdByName: string };
  requests: { id: number; docNo: string; department: string; priority: RequestPriority; needBy: string | null; lineCount: number }[];
  replayed: boolean;
}

// ───────────────────────── 部门表格导入（供应链二次整改 02，docs/ERP_ROUND2.md 第 3 节） ─────────────────────────

/** 部门需求表的列（表头一行、不合并）；列按名字认，顺序可以换，多出来的列不管 */
export const DEPT_SHEET_COLUMNS = ['序号', '申请部门', '物品名称', '物料编号', '用途', '数量', '单位', '采购优先级', '期望到货日期', '参考单价', '参考链接', '产品详情', '备注'] as const;
/** 必填（表头橙色） */
export const DEPT_SHEET_REQUIRED = ['物品名称', '用途', '数量'] as const;
/** 一份文件最多多少行；一张需求单最多 50 行，超过的按顺序拆成几张 */
export const DEPT_SHEET_MAX_ROWS = 500;
export const DEPT_SHEET_LINES_PER_REQUEST = 50;

export interface DeptSheetRow {
  row: number;
  seq: string;
  department: { id: number; name: string } | null;
  departmentText: string;
  material: { id: number; code: string; name: string } | null;
  name: string;
  code: string;
  purpose: string;
  qtyMilli: number | null;
  unit: string;
  priority: RequestPriority;
  needBy: string | null;
  refPriceCents: number | null;
  link: string;
  details: string;
  note: string;
  /** 这一行的问题：「哪一列：为什么」（空 = 可以导入） */
  issues: string[];
}

export interface DeptSheetPreview {
  fileName: string;
  sha256: string;
  rows: DeptSheetRow[];
  /** 合成几张需求单（部门 + 优先级 + 期望到货日期，一张最多 50 行） */
  groups: { department: string; priority: RequestPriority; needBy: string | null; lines: number }[];
  issueCount: number;
  /** 这份文件以前导入过（最近一次）：要勾「确认再导入一次」 */
  previous: { id: number; createdAt: string; createdByName: string; requestCount: number } | null;
}

export interface DeptSheetResult {
  import: { id: number; fileName: string; rowCount: number; requestCount: number; createdAt: string; createdByName: string };
  requests: { id: number; docNo: string; department: string; priority: RequestPriority; needBy: string | null; lineCount: number }[];
  /** 第一张需求单（「结果待确认」查回时按它找） */
  request: { id: number; docNo: string };
  replayed: boolean;
}

// ───────────────────────── 草稿箱（供应链二次整改 03，docs/ERP_ROUND2.md） ─────────────────────────

/** 填单页每隔多少秒自动存一次草稿 */
export const DRAFT_AUTOSAVE_SECONDS = 30;
/** 草稿多少天没再保存就自动清理 */
export const DRAFT_KEEP_DAYS = 30;
/** 每人最多几份草稿 */
export const DRAFT_MAX_PER_STAFF = 20;
/** 草稿里各栏最多多少个字（比提交时宽：草稿不按提交的规则核对，页面上填到哪存到哪） */
export const DRAFT_LIMITS = { name: 80, purpose: 40, qty: 30, unit: 20, refPrice: 30, link: 600, details: 300, lineNote: 200, note: 300, supplierInfo: 200 } as const;

/** 草稿里的一行：就是填单页上的一行 */
export interface RequestDraftLine {
  kind: 'material' | 'new';
  materialId: number | null;
  name: string;
  purpose: string;
  qty: string;
  unit: string;
  refPrice: string;
  link: string;
  details: string;
  note: string;
  images: ImageRef[];
  /** 供应商（2026-12-09 需求 5）：升级前存的草稿没有这两项 */
  supplierId?: number | null;
  supplierInfo?: string;
}

export interface RequestDraftBody {
  departmentId: number | null;
  needBy: string;
  priority: RequestPriority;
  note: string;
  lines: RequestDraftLine[];
}

export interface RequestDraftSummary {
  /** 草稿编号（页面生成的 UUID） */
  key: string;
  /** 修改哪张需求单的草稿；新提的为空 */
  request: { id: number; docNo: string } | null;
  departmentName: string | null;
  /** 前几行的名称 */
  title: string;
  lineCount: number;
  /** 版本号：保存时带上，对不上说明在别处改过 */
  rev: number;
  createdAt: string;
  updatedAt: string;
  /** 什么时候过期（最后一次保存之后 DRAFT_KEEP_DAYS 天） */
  expiresAt: string;
}

export interface RequestDraft extends RequestDraftSummary {
  pettySource?: PettySource | null;
  body: RequestDraftBody;
}

export interface RequestDraftsList {
  drafts: RequestDraftSummary[];
  max: number;
  keepDays: number;
}

/** 保存草稿时发的一行（图片只发编号） */
export type RequestDraftLineInput = Omit<RequestDraftLine, 'images'> & { imageIds: number[] };
export interface RequestDraftSaveInput {
  /** 看到的版本；第一次保存是 0 */
  rev: number;
  /** 这一次保存的编号：没收到回复、再发一次的同一次保存只算一次 */
  saveId: string;
  requestId: number | null;
  body: Omit<RequestDraftBody, 'lines'> & { lines: RequestDraftLineInput[] };
}

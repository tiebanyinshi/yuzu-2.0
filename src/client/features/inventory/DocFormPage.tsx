import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { ArrowLeft, CircleAlert, CircleCheck, CloudOff, Eraser, ListPlus, RotateCw, Search, Trash2 } from 'lucide-react';
import {
  CENTRAL_WAREHOUSE_ID,
  COUNT_REASON_LABELS,
  COUNT_REASONS,
  DEFAULT_COUNT_BIG_CENTS,
  DEFAULT_COUNT_BIG_PCT,
  INV_DOC_META,
  isBigVariance,
  isWeightUnit,
  MEASURE_FACTOR_MAX_MILLI,
  MEASURE_UNIT_MAX,
  measureOf,
  RECEIPT_MEASURE_LABELS,
  RECEIPT_MEASURES,
  receiptMeasureText,
  WEIGHT_UNIT_CHOICES,
  type CountReason,
  type DeptStockMeta,
  type InvDoc,
  type InvDocSummary,
  type InvDocType,
  type Material,
  type ReceiptMeasure,
  type WarehouseStockRow,
} from '@shared/inventory';
import { centsToInput, parseYuan } from '@shared/money';
import { conversionText, formatQty, lineAmountCents, parseQty } from '@shared/quantity';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { TakeHeldDialog, takenHolds } from '../dept-request/holds';
import { useCan, useReasons, useSession } from '../../lib/session';
import { ReasonChips } from '../../components/ReasonChips';
import { cn, uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { EmptyState } from '../../components/EmptyState';
import { ImagePicker, ImageThumbs } from '../../components/Images';
import type { ImageRef } from '@shared/requests';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, IconButton, Input, MoneyInput, Notice, Select, Skeleton, Spinner } from '../../components/ui';
import { emptyQty, MaterialPicker, qtyEntryFromMilli, QtyInput, resolveQty, type QtyEntry } from './inputs';
import { DOC_VISUAL, Qty, SimRule, StatusChip } from './parts';
import { poLineDue, type PoLine, type PurchaseOrder } from '@shared/purchasing';
import { usePoList, usePos } from '../purchasing/queries';
import { useDeptDoc, useDeptMeta, useDeptStock, useInvalidateDept } from '../dept-stock/queries';
import { useDepartments, useInvDoc, useInvDocs, useInvSettings, useInvalidateInventory, useMaterials, useShelfStock, useSuppliers, useUsual, useWarehouses } from './queries';
import { InboundPicker, readPendingQuery, useScanCapture, type InboundPickerHandle } from './InboundPicker';
import { RECEIPT_BATCH_MAX_POS, receiptDiffKey, receiptDiffs, SHELF_MAX, type ReceiptDiff } from '@shared/inbound';
import { DeliveryNoticesHint } from '../purchasing/SupplierLinks';
import { ReissueReceiptHint } from '../purchasing/PoLineReject';
import { CoAcceptorSelect } from './CoAcceptorSelect';
import { ReceiptPoCheck, ReceiptPoPicker } from './ReceiptPos';
import { LedgerActions } from './LedgerActions';
import { StockFill } from './StockFill';
import { consumptionNoteMissing } from '@shared/supply';
import { ReceiptPriceRow, type PriceMode } from './ReceiptPriceRow';
import { useReceiptPriceHints } from './receipt-price-queries';
import { seesReceiptPrices, type ReceiptPriceHint } from '@shared/receipt-price';

// ───────────────────────── 表单状态 ─────────────────────────

interface LineDraft {
  key: string;
  materialId: number;
  /** 领料 / 耗用 / 报损 / 初始库存 / 退回数量；盘点为实盘数 */
  qty: QtyEntry;
  delivered: QtyEntry;
  accepted: QtyEntry;
  /** 合格实收是否手动改过（否则跟随送达数量） */
  acceptedTouched: boolean;
  rejectReason: string;
  /** 拒收里供应商要补发的（待补，8.1.51；库存单位，空 = 0） */
  redeliver: string;
  /** 待判 / 待检、暂不入库的（8.2.6；库存单位，空 = 0）：送达 = 合格实收 + 待判 + 拒收 */
  hold?: string;
  /** 批次与效期（8.0.7 3.3）：管效期的物料收货时填 */
  batchNo?: string;
  producedOn?: string;
  expiresOn?: string;
  /** 收货的计量方式（8.3.13 FR-02）：不选按物料推断 */
  measure?: ReceiptMeasure;
  /**
   * 点数用的单位与换算（2026-12-13，docs/ERP_SUPPLY_1209.md 第 24 节）：自定义单位，或按重量收、库存单位不是重量单位的才填。
   * measureFactor 是「1 个单位 = 多少库存单位」填的那个数
   */
  measureUnit?: string;
  measureFactor?: string;
  /** 每采购单位价格（元）：急采的成交价；没有采购单的行按票据填（空着按参考价）；按采购单收的行是送货单上的实际价 */
  price: string;
  /** 按采购单收的行：和送货单核对过，价不一样（docs/DEPT_ASSETS.md 第 6 节）。没有 = 一样 */
  priceMode?: PriceMode;
  sourceLineId: number | null;
  /** 改单时这一行原来的明细编号（#549）：收货没有采购单的行由服务端按它沿用原来那一行的单价；新加的行、新建的单没有 */
  lineId?: number | null;
  /** 按采购单收货：对应的采购单行（按采购单收货时另加的物料为空，2026-12-07 IB7） */
  poLineId: number | null;
  /** 那一行采购单行属于哪张采购单（几张一起收，2026-12-12）；升级前的草稿没有，按取回的采购单查 */
  poId?: number | null;
  /** 这一行进哪个仓（2026-12-12）：表头「入库仓库」不选、逐行选时才看；空 = 总仓 */
  warehouseId?: number | null;
  /** 货架位置（2026-12-07 库存入库优化 P02，docs/INBOUND.md）：放在哪的一段说明，默认带物料档案的库位（进总仓的） */
  shelf?: string;
  /** 扫码带入时扫到的条形码：保存时服务端核对与物料档案一致（IB12），不另存 */
  barcode?: string | null;
  /** 盘点：已记下的账面数（编辑草稿时） */
  bookMilli: number | null;
  stale: boolean;
  note: string;
  /** 盘点差异的原因类别与说明（v0.7.30：大差异的行提交时必须写） */
  diffReason?: CountReason | '';
  diffNote?: string;
}

interface FormState {
  clientKey: string;
  docDate: string;
  /** 到货日期（8.3.12 FR-06，收货单选填） */
  arrivedOn: string;
  /** 验收照片（8.3.13 FR-07）：已经传好的图片，随收货单一起交 */
  photos?: ImageRef[];
  supplierId: number | null;
  departmentId: number | null;
  sourceDocId: number | null;
  purchaseOrderId: number | null;
  /** 一起验收的几张采购单（2026-12-12，同一供应商）：第一张同时记在 purchaseOrderId；本机草稿升级前没有这一项，按 purchaseOrderId */
  purchaseOrderIds?: number[];
  /** 表头「入库仓库」不选、在明细里逐行选（2026-12-12）。本机草稿升级前没有这一项 */
  perLineWarehouse?: boolean;
  /** 收货：一起验收的采购经办（#17，v0.7.11） */
  coAcceptorId: number | null;
  /** 收货的入库仓库（2026-12-09 需求 3）：空 = 总仓；急采不看这一项（进给哪个部门买的那个小仓）。本机草稿升级前没有这一项 */
  warehouseId?: number | null;
  /** 盘点库位（2026-12-09 需求 8）：物料档案的库位，空字符串 = 没填库位的；空数组 = 全部库位。本机草稿升级前没有这一项 */
  countLocations?: string[];
  handler: string;
  note: string;
  /** 耗用的用途与经办人（8.0.7 2.3）：用途从「门店基本规则 → 可调的数值」的列表选，经办人默认自己 */
  usePurpose: string;
  useHandlerId: number | null;
  lines: LineDraft[];
}

/** 表单关联的采购单（2026-12-12 起可以几张，按选的先后） */
const formPoIds = (f: Pick<FormState, 'purchaseOrderId' | 'purchaseOrderIds'>) => f.purchaseOrderIds ?? (f.purchaseOrderId ? [f.purchaseOrderId] : []);

/** 拒收原因快捷选项（8.2.6，需求变更文档 v0.2 第 8 章）：点一下填进去，仍可手改 */
const RECEIPT_REJECT_REASONS = ['质量不合格', '规格不符', '破损', '数量短缺'] as const;

const blankLine = (materialId: number, over: Partial<LineDraft> = {}): LineDraft => ({
  key: uuid(),
  materialId,
  qty: emptyQty(),
  delivered: emptyQty('pack'),
  accepted: emptyQty('pack'),
  acceptedTouched: false,
  rejectReason: '',
  redeliver: '',
  hold: '',
  price: '',
  sourceLineId: null,
  poLineId: null,
  bookMilli: null,
  stale: false,
  note: '',
  diffReason: '',
  diffNote: '',
  ...over,
});

const blankForm = (date: string): FormState => ({
  clientKey: uuid(),
  docDate: date,
  arrivedOn: '',
  photos: [],
  supplierId: null,
  departmentId: null,
  sourceDocId: null,
  purchaseOrderId: null,
  coAcceptorId: null,
  handler: '',
  note: '',
  usePurpose: '',
  useHandlerId: null,
  lines: [],
});

// ───────────────────────── 收货的计量方式与点数单位（2026-12-13） ─────────────────────────

type UnitTier = Pick<Material, 'inventoryUnit' | 'purchaseUnit' | 'purchaseFactorMilli' | 'decimals'>;

/**
 * 收货行怎么点数（店主 2026-12-13「按台数、按重量，或者自定义填写单位收货」，docs/ERP_SUPPLY_1209.md 第 24 节）：
 * 自定义单位，或按重量收、库存单位又不是重量单位的，库管填单位与「1 个单位 = 多少库存单位」；
 * 这个单位放在数量框「大单位」那一档（与采购单位同一套换算），入库照旧按库存单位记。
 */
function receiptMeasureInfo(m: Pick<Material, 'inventoryUnit' | 'weighed'>, l: Pick<LineDraft, 'measure' | 'measureUnit' | 'measureFactor'>) {
  const measure = l.measure ?? measureOf({ inventoryUnit: m.inventoryUnit }, m.weighed);
  /** 库存单位本身就是重量单位（或称重的物料）：按重量不用另填单位 */
  const weightNative = m.weighed || isWeightUnit(m.inventoryUnit);
  // 这样的物料明细上已经记了另一个重量单位的（接口登记的，如 kg 的肉按斤收）：照原单位与换算，不丢——丢了以后按斤带回来的数
  // 会被当成采购单位的数（Codex 审查 1875829）；单位下拉里选回「kg（不换算）」才去掉
  const otherWeightUnit = measure === 'weight' && weightNative && !!(l.measureUnit ?? '').trim();
  const needsUnit = measure === 'custom' || (measure === 'weight' && (!weightNative || otherWeightUnit));
  if (!needsUnit) return { measure, weightNative, needsUnit, unit: null as string | null, factorMilli: null as number | null, error: null as string | null };
  const unit = (l.measureUnit ?? '').trim();
  const factorText = (l.measureFactor ?? '').trim();
  const factorMilli = factorText ? parseQty(factorText, 3) : null;
  let error: string | null = null;
  if (!unit) error = measure === 'weight' ? '请选重量单位' : '请填单位名称（如 包、托、桶）';
  else if (unit.length > MEASURE_UNIT_MAX) error = `单位最多 ${MEASURE_UNIT_MAX} 个字`;
  else if (measure === 'weight' && !isWeightUnit(unit)) error = '按重量登记要选重量单位';
  else if (unit === m.inventoryUnit) error = weightNative ? `单位和库存单位一样，请选「${m.inventoryUnit}（不换算）」` : `单位和库存单位一样（${m.inventoryUnit}），不用换算：请直接选按台/件数`;
  else if (!factorText) error = `请填 1 ${unit}折合多少${m.inventoryUnit}`;
  else if (factorMilli === null || factorMilli <= 0 || factorMilli > MEASURE_FACTOR_MAX_MILLI) error = '换算要是大于 0 的数，最多 3 位小数';
  return { measure, weightNative, needsUnit, unit: unit || null, factorMilli: error ? null : factorMilli, error };
}
type MeasureInfo = ReturnType<typeof receiptMeasureInfo>;

/** 这一行数量框用的两档单位：有点数单位的换成「库存单位 / 点数单位」，还没填完整的只留库存单位，其余照物料档案（库存单位 / 采购单位） */
function receiptUnitTier(m: UnitTier, info: MeasureInfo): UnitTier {
  if (!info.needsUnit) return m;
  if (info.unit && info.factorMilli) return { inventoryUnit: m.inventoryUnit, purchaseUnit: info.unit, purchaseFactorMilli: info.factorMilli, decimals: m.decimals };
  return { inventoryUnit: m.inventoryUnit, purchaseUnit: m.inventoryUnit, purchaseFactorMilli: 1000, decimals: m.decimals };
}

// ───────────────────────── 入口：库存（总仓）或本部门小仓（v0.7.11） ─────────────────────────

/**
 * 表单服务于哪个入口：库存页（总仓、领料与退回、按采购单收货）、本部门小仓（部门的初始库存、耗用、报损、盘点），
 * 或急采（8.0.1 起由采购在「采购 → 急采」登记，CG05：数据按总仓，给哪个部门买的在表头选）
 */
export interface FormScope {
  /** direct：库管入库（8.1.9，docs/ERP_V819.md 第 3 节）：与总仓收货一样，只是不选采购单、直接选物料（单价由系统取，页面不填，2026-12-13） */
  kind: 'central' | 'dept' | 'urgent' | 'direct';
  dept: { id: number; name: string; warehouseId: number } | null;
  /** 单据接口 */
  api: string;
  home: string;
  docLink: (id: number) => string;
  newLink: (type: InvDocType) => string;
}

const CENTRAL_SCOPE: FormScope = {
  kind: 'central',
  dept: null,
  api: '/api/inventory/docs',
  home: '/inventory',
  docLink: (id) => `/inventory/docs?doc=${id}`,
  newLink: (t) => `/inventory/new/${t}`,
};

/** 急采（8.0.1，CG05）：走库存单据接口（带 urgent 与部门），回到「采购 → 急采」 */
export const URGENT_SCOPE: FormScope = {
  kind: 'urgent',
  dept: null,
  api: '/api/inventory/docs',
  home: '/purchasing/urgent',
  docLink: (id) => `/purchasing/urgent?doc=${id}`,
  newLink: () => '/purchasing/urgent/new',
};

/** 库管入库（8.1.9，KR1）：走库存单据接口（带 direct），回到库存 */
export const DIRECT_SCOPE: FormScope = {
  kind: 'direct',
  dept: null,
  api: '/api/inventory/docs',
  home: '/inventory',
  docLink: (id) => `/inventory/docs?doc=${id}`,
  newLink: () => '/inventory/direct/new',
};

export function deptScope(dept: { id: number; name: string; warehouseId: number }): FormScope {
  return {
    kind: 'dept',
    dept,
    api: '/api/erp/dept-stock/docs',
    home: `/erp/dept-assets?dept=${dept.id}`,
    docLink: (id) => `/erp/dept-assets?dept=${dept.id}&doc=${id}`,
    newLink: (t) => `/erp/dept-assets/new/${t}?dept=${dept.id}`,
  };
}

/** 部门小仓能登记的单据：耗用、报损、盘点、初始库存（领料与退回由仓库登记；急采 8.0.1 起由采购登记） */
export const DEPT_DOC_TYPES: InvDocType[] = ['direct_use', 'damage', 'count', 'opening'];

/** 部门小仓的物料：部门的员工看不到总仓结存与参考价，库存按本部门小仓 */
export function deptMaterial(m: DeptStockMeta['materials'][number], row: WarehouseStockRow | undefined): Material {
  return {
    ...m,
    refPriceCents: null,
    lowStockRemindAt: null,
    expiryRemindDays: null,
    defaultSupplierId: null,
    defaultSupplierName: null,
    lowStockMilli: null,
    coverDays: row?.coverDays ?? null,
    tracked: true,
    active: true,
    stockMilli: row?.stockMilli ?? 0,
    deptStockMilli: 0,
    effectiveMode: row?.manageMode,
    formerCodes: row?.formerCodes,
    isLow: row?.isLow ?? false,
    dailyUsageMilli: row?.dailyUsageMilli ?? 0,
    daysOfCover: row?.daysOfCover ?? null,
    hasMoves: !!row,
    anyMoves: !!row,
    lastMoveAt: row?.lastMoveAt ?? null,
    note: '',
    location: '',
    barcode: null,
    coverImageId: null,
    isSynthetic: false,
    // 部门小仓不分批（V17）
    expiryTracked: false,
    shelfLifeDays: null,
    replenishMode: row?.replenishMode ?? 'auto',
    replenishRev: 0,
  };
}

/** 按入口取表单要的数据：总仓走库存接口；部门小仓走 /api/erp/dept-stock（部门的员工没有「查看库存」） */
function useScopeData(scope: FormScope) {
  // 急采按总仓的数据（采购有「查看库存」）
  const central = scope.kind !== 'dept';
  const materialsQ = useMaterials(true, central);
  const suppliersQ = useSuppliers(false, central);
  const settingsQ = useInvSettings(central);
  const meta = useDeptMeta(!central);
  const stock = useDeptStock(central ? null : scope.dept!.id);
  const deptMaterials = useMemo(() => {
    if (central || !meta.data || !stock.data) return undefined;
    const rows = new Map(stock.data.map((r) => [r.materialId, r]));
    return meta.data.materials.map((m) => deptMaterial(m, rows.get(m.id)));
  }, [central, meta.data, stock.data]);
  return {
    materials: central ? materialsQ.data : deptMaterials,
    refetchMaterials: () => (central ? materialsQ.refetch() : stock.refetch()),
    suppliers: central ? suppliersQ.data : meta.data?.suppliers,
    approvalRules: central ? settingsQ.data?.approvalRules : meta.data?.approvalRules,
    urgentCapCents: central ? settingsQ.data?.urgentCapCents : meta.data?.urgentCapCents,
    /** 称重收货容差（%，v0.7.13）：按采购单收货只在总仓 */
    weighTolerancePct: central ? (settingsQ.data?.weighTolerancePct ?? 10) : 10,
    /** 库管入库开着（8.1.9）：总仓收货可以不关联采购单（2026-12-07 P02，IB8） */
    directReceipt: central ? settingsQ.data?.directReceipt === true : false,
    /** 耗用经办人能选的员工（8.0.7 2.3，部门小仓；总仓的耗用默认是自己） */
    staff: central ? undefined : meta.data?.staff,
    /** 盘点大差异（v0.7.30，A8） */
    countBig: {
      countBigPct: (central ? settingsQ.data?.countBigPct : meta.data?.countBigPct) ?? DEFAULT_COUNT_BIG_PCT,
      countBigCents: (central ? settingsQ.data?.countBigCents : meta.data?.countBigCents) ?? DEFAULT_COUNT_BIG_CENTS,
    },
  };
}

const DRAFT_KEY = (type: InvDocType, scope: FormScope) =>
  scope.dept ? `yuzu.invDraft.v1.dept${scope.dept.id}.${type}` : scope.kind === 'direct' ? 'yuzu.invDraft.v1.direct' : `yuzu.invDraft.v1.${type}`;
function readDraft(type: InvDocType, scope: FormScope): FormState | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY(type, scope));
    if (!raw) return null;
    // v0.7.11 以前存下的草稿没有「一起验收的采购」
    const draft = JSON.parse(raw) as Partial<FormState>;
    // 8.1.51 以前存下的草稿，收货行没有「其中待补」（Codex 审查）：补成空的，不然页面渲染时读不了
    const lines = Array.isArray(draft.lines) ? draft.lines.map((l) => ({ ...l, redeliver: l.redeliver ?? '' })) : draft.lines;
    return { ...draft, lines, coAcceptorId: draft.coAcceptorId ?? null, usePurpose: draft.usePurpose ?? '', useHandlerId: draft.useHandlerId ?? null } as FormState;
  } catch {
    return null;
  }
}
function writeDraft(type: InvDocType, scope: FormScope, form: FormState | null) {
  try {
    if (form) localStorage.setItem(DRAFT_KEY(type, scope), JSON.stringify(form));
    else localStorage.removeItem(DRAFT_KEY(type, scope));
  } catch {
    /* 不可写时忽略 */
  }
}

const priceText = (cents: number | null | undefined) => (cents == null ? '' : centsToInput(cents));

function formFromDoc(doc: InvDoc, materials: Map<number, Material>): FormState {
  return {
    clientKey: uuid(),
    docDate: doc.docDate,
    arrivedOn: doc.arrivedOn ?? '',
    photos: [],
    supplierId: doc.supplier?.id ?? null,
    departmentId: doc.department?.id ?? null,
    sourceDocId: doc.sourceDoc?.id ?? null,
    purchaseOrderId: doc.purchaseOrder?.id ?? null,
    coAcceptorId: doc.coAcceptor?.id ?? null,
    warehouseId: doc.docType === 'receipt' && !doc.urgent && doc.warehouse && doc.warehouse.id !== CENTRAL_WAREHOUSE_ID ? doc.warehouse.id : null,
    countLocations: doc.countLocations ?? [],
    handler: doc.handler,
    note: doc.note,
    usePurpose: doc.usePurpose ?? '',
    useHandlerId: doc.useHandler?.id ?? null,
    lines: doc.lines.map((l) => {
      const m = materials.get(l.materialId) ?? { purchaseFactorMilli: l.factorMilli };
      const enteredPack = l.enteredUnit && l.enteredUnit === l.purchaseUnit && l.enteredUnit !== l.inventoryUnit;
      // 按自定义单位（或另选的重量单位）点的收货行（2026-12-13）：数量按当时的单位带回来
      const tier = l.measureUnit && l.measureFactorMilli ? { purchaseFactorMilli: Number(l.measureFactorMilli) } : m;
      return blankLine(l.materialId, {
        qty: qtyEntryFromMilli(doc.docType === 'count' ? l.countedMilli : l.qtyMilli, m, enteredPack ? 'pack' : 'base'),
        delivered: qtyEntryFromMilli(l.deliveredMilli, tier, 'pack'),
        accepted: qtyEntryFromMilli(l.qtyMilli, tier, 'pack'),
        acceptedTouched: true,
        rejectReason: l.rejectReason,
        redeliver: l.redeliverMilli ? formatQty(Number(l.redeliverMilli)).replace(/,/g, '') : '',
        hold: l.holdMilli ? formatQty(Number(l.holdMilli)).replace(/,/g, '') : '',
        batchNo: l.batchNo ?? '',
        producedOn: l.producedOn ?? '',
        expiresOn: l.expiresOn ?? '',
        // 按采购单收的行带的是送货单上的实际价（和采购单不一样才有），别的行带单价
        price: priceText(l.poLineId !== null ? l.paperPriceCents : l.priceCents),
        ...(l.poLineId !== null && l.paperPriceCents != null ? { priceMode: 'differs' as const } : {}),
        sourceLineId: l.sourceLineId,
        lineId: l.id,
        poLineId: l.poLineId,
        shelf: l.shelf ?? '',
        bookMilli: l.bookMilli,
        stale: l.stale,
        note: l.note,
        diffReason: l.diffReason && l.diffReason !== 'pending' ? l.diffReason : '',
        diffNote: l.diffNote ?? '',
        // 收货登记过的计量方式（8.3.13 FR-02）照原样带回，不按物料重新推断（Codex 审查 b0dc8e4）
        ...(l.measure ? { measure: l.measure } : {}),
        ...(l.measureUnit && l.measureFactorMilli ? { measureUnit: l.measureUnit, measureFactor: formatQty(Number(l.measureFactorMilli)).replace(/,/g, '') } : {}),
      });
    }),
  };
}

// ───────────────────────── 每类单据的说明 ─────────────────────────

const INTRO: Record<InvDocType, string> = {
  opening: '开始用系统管库存时仓里实际有多少：经确认后是这项物料库存流水的起点；每项物料只能录入一次。',
  receipt: '按实际合格数量入库。拒收部分不入库、不形成货款；未到的货不能提前入库。',
  issue: '仓库登记领给哪个部门、谁来领：总仓出、进这个部门的小仓（当面交接即生效）；部门在「部门资产」签收，有差异写明。',
  issue_return: '部门小仓把没用完的东西退回总仓，关联原领料单：部门小仓出、总仓进。',
  direct_use: '总仓的东西直接在仓库区域用掉。领给部门的东西由部门在「部门资产」登记耗用。',
  damage: '已知损坏单独登记并注明原因；与盘点差异分开处理。',
  count: '先记下账面数，再填实盘数。差异先叫「待核差异」，负责人确认后才调整库存。',
  supplier_return: '已验收入库后退回供应商，关联原收货单，同时扣减库存与该批货款。',
  // 调出、调入由「调拨」生成，不在这里新建（8.0.22）
  transfer_out: '门店间调拨的调出：在「调拨」里新建，调出仓扣减、记在途。',
  transfer_in: '门店间调拨的调入：在「调拨」里按实收登记，调入仓增加。',
};

/** 本部门小仓的说明（v0.7.11） */
const DIRECT_INTRO =
  '库管入库：没有采购单的到货直接入库（直接选物料、填数量，照票据填价；看不到价格的不用填，按参考价记账），其余与收货入库一样：按合格数量入库、挂账供应商记应付、现付的货款走报销。之后可以在单据上「补采购单」。';
const URGENT_INTRO = '急采：没有采购单、临时给部门买的东西，由采购登记。合计不超过急采上限；提交后按金额分级审批，批了以后仓库到部门验收、进部门小仓，之后补采购单（提交即确认）。';

const DEPT_INTRO: Partial<Record<InvDocType, string>> = {
  direct_use: '用掉的在后面填数量，没用的不用管。耐用的东西和商品不在这里填。',
  damage: '坏了、丢了的在后面填数量，写明原因；报损要负责人确认。',
  count: '本部门小仓的盘点：差异由部门自己管，提交即生效，差异原因默认「耗用」（客用、日耗品用掉的）。',
  opening: '本部门小仓现有的存货：每项物料只能录入一次初始库存，要负责人确认。',
};

const QTY_LABEL: Partial<Record<InvDocType, string>> = {
  opening: '初始库存数量',
  issue: '领料数量',
  issue_return: '退回数量',
  direct_use: '耗用数量',
  damage: '报损数量',
  supplier_return: '退货数量',
};

const OUTBOUND: InvDocType[] = ['issue', 'direct_use', 'damage', 'supplier_return'];

/** 表头备注框占的列数：让每类单据的表头刚好排满 */
const NOTE_SPAN: Record<InvDocType, string> = {
  opening: 'lg:col-span-3',
  count: 'lg:col-span-3',
  direct_use: 'lg:col-span-4',
  damage: 'col-span-2 lg:col-span-3',
  receipt: 'sm:col-span-2 lg:col-span-4',
  transfer_out: 'lg:col-span-3',
  transfer_in: 'lg:col-span-3',
  issue: 'sm:col-span-2 lg:col-span-4',
  issue_return: 'sm:col-span-2 lg:col-span-4',
  supplier_return: 'sm:col-span-2 lg:col-span-1',
};

// ───────────────────────── 页面 ─────────────────────────

/** 急采的登记与修改（8.0.1，「采购 → 急采」） */
export function UrgentDocFormPage() {
  return <DocFormPage scope={URGENT_SCOPE} />;
}

/** 库管入库的登记与修改（8.1.9，库存页「库管入库」） */
export function DirectDocFormPage() {
  return <DocFormPage scope={DIRECT_SCOPE} />;
}

export function DocFormPage({ scope = CENTRAL_SCOPE }: { scope?: FormScope }) {
  const params = useParams();
  const editId = params.id ? Number(params.id) : null;
  const type = scope.kind === 'urgent' || scope.kind === 'direct' ? 'receipt' : (params.type as InvDocType | undefined);
  const can = useCan();
  // 急采与总仓用库存单据接口
  const central = scope.kind !== 'dept';
  const invDoc = useInvDoc(central ? editId : null);
  const deptDoc = useDeptDoc(central ? null : editId);
  const doc = central ? invDoc : deptDoc;
  const data = useScopeData(scope);

  if (editId) {
    if (doc.error) return <PageError error={doc.error} />;
    if (!doc.data || !data.materials) return <FormSkeleton />;
    if (doc.data.status !== 'draft' && doc.data.status !== 'returned') return <Navigate to={scope.docLink(editId)} replace />;
    const map = new Map(data.materials.map((m) => [m.id, m]));
    return <DocForm key={editId} scope={scope} type={doc.data.docType} editing={doc.data} initial={formFromDoc(doc.data, map)} />;
  }
  if (!type || !(type in INV_DOC_META)) return <Navigate to={scope.home} replace />;
  if (scope.kind === 'urgent') {
    if (!can('purchase.manage')) return <Navigate to="/purchasing" replace />;
  } else if (scope.kind === 'direct') {
    if (!can('inventory.operate')) return <Navigate to="/inventory" replace />;
  } else if (central) {
    const perm = type === 'supplier_return' ? 'supplierReturn.create' : 'inventory.operate';
    if (!can(perm)) return <Navigate to="/inventory" replace />;
  } else if (!DEPT_DOC_TYPES.includes(type)) {
    return <Navigate to={scope.home} replace />;
  }
  return <NewDoc key={type} type={type} scope={scope} />;
}

function NewDoc({ type, scope }: { type: InvDocType; scope: FormScope }) {
  const session = useSession();
  const [params] = useSearchParams();
  // 从库存卡或原单进入时带上物料 / 原单
  const prefillMaterial = Number(params.get('m')) || null;
  const prefillSource = Number(params.get('src')) || null;
  const prefillPo = type === 'receipt' ? Number(params.get('po')) || null : null;
  // 「再录一张」时换一轮：清空表单、生成新的操作编号
  const [round, setRound] = useState(0);
  const initial = useMemo(() => {
    const draft = round === 0 && !prefillSource && !prefillPo ? readDraft(type, scope) : null;
    if (draft) return { form: { ...draft, purchaseOrderId: draft.purchaseOrderId ?? null }, restored: true };
    return {
      form: { ...blankForm(session.calendarToday), sourceDocId: round === 0 ? prefillSource : null, purchaseOrderId: round === 0 ? prefillPo : null },
      restored: false,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round, type, session.calendarToday, prefillSource, prefillPo]);
  return (
    <DocForm key={round} scope={scope} type={type} initial={initial.form} restored={initial.restored} prefillMaterialId={round === 0 ? prefillMaterial : null} onAgain={() => setRound((r) => r + 1)} />
  );
}

function PageError({ error }: { error: unknown }) {
  return (
    <>
      <PageHeader title="库存单据" dateMode="calendar" />
      <div className="p-7">
        <Notice tone="error" title={errorMessage(error)} />
      </div>
    </>
  );
}

function FormSkeleton() {
  return (
    <>
      <PageHeader title="库存单据" dateMode="calendar" />
      <div className="mx-auto w-full max-w-[1180px] space-y-4 p-7">
        <Skeleton className="h-28" />
        <Skeleton className="h-64" />
      </div>
    </>
  );
}

type Phase =
  | { kind: 'edit' }
  | { kind: 'submitting' }
  | { kind: 'uncertain'; reason: UncertainError['reason']; body: unknown; checking?: boolean; notFound?: boolean }
  | { kind: 'done'; doc: InvDoc; replayed: boolean; docs?: InvDoc[] };

function DocForm({
  scope,
  type,
  initial,
  editing,
  restored,
  onAgain,
  prefillMaterialId,
}: {
  scope: FormScope;
  type: InvDocType;
  initial: FormState;
  editing?: InvDoc;
  restored?: boolean;
  onAgain?: () => void;
  prefillMaterialId?: number | null;
}) {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const navigate = useNavigate();
  const invalidateInv = useInvalidateInventory();
  const invalidateDept = useInvalidateDept();
  const central = scope.kind === 'central';
  // 急采（8.0.1 起由采购登记）：总仓的数据，给哪个部门买的在表头选
  const urgent = scope.kind === 'urgent';
  // 库管入库（8.1.9）：与总仓收货一样（一起验收的采购、收货人），只是不选采购单
  const direct = scope.kind === 'direct';
  const invalidate = () => (scope.kind === 'dept' ? invalidateDept() : invalidateInv());
  const data = useScopeData(scope);
  const departments = useDepartments(false, (central && type === 'issue') || urgent);
  // 按采购单收货：一起验收的采购经办（#17）
  const [form, setForm] = useState<FormState>(initial);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'edit' });
  const [error, setError] = useState<ApiError | null>(null);
  const [approveNow, setApproveNow] = useState(false);
  const [showRestored, setShowRestored] = useState(!!restored);
  const qtyRefs = useRef(new Map<string, HTMLInputElement | null>());
  const pickerRef = useRef<HTMLInputElement>(null);
  const meta = INV_DOC_META[type];
  const visual = DOC_VISUAL[type];
  const Icon = visual.icon;
  const locked = phase.kind !== 'edit';

  /**
   * 总仓盘点「没填的当作一致」（docs/DEPT_ASSETS.md 第 5.1 节）：勾的时候没填的是哪几样就只管那几样，
   * 之后又带出来的要重新勾；部门小仓走按位置盘点，不在这里
   */
  const [sameIds, setSameIds] = useState<ReadonlySet<number>>(() => new Set());

  const materials = useMemo(() => new Map((data.materials ?? []).map((m) => [m.id, m])), [data.materials]);

  // ── 入库的仓库与货架位置（2026-12-07 库存入库优化 P02，docs/INBOUND.md 第 2 节） ──
  // 每行的仓库就是这张单进的仓（IB4：收货进总仓，急采进给哪个部门买的那个小仓）；货架位置是一段说明（店主 2026-12-08：不建档案，IB3），
  // 选填（店主 2026-12-08，IB5），默认带物料档案的库位；输入时提示这个仓入库时填过的位置
  const receiptForm = type === 'receipt';
  const location = useLocation();
  const warehouses = useWarehouses(receiptForm && scope.kind !== 'dept');
  /** 收货可以选的仓（2026-12-09 需求 3）：总仓与在用的部门小仓；门店主仓走门店间调拨，不在这里 */
  const receiptWarehouses = useMemo(() => (warehouses.data ?? []).filter((w) => w.kind === 'department' && w.active), [warehouses.data]);
  const chosenWarehouse = form.warehouseId ? (receiptWarehouses.find((w) => w.id === form.warehouseId) ?? warehouses.data?.find((w) => w.id === form.warehouseId) ?? null) : null;
  const docWarehouse = urgent
    ? (warehouses.data?.find((w) => w.kind === 'department' && w.departmentId === form.departmentId) ?? null)
    : form.warehouseId
      ? chosenWarehouse
      : { id: CENTRAL_WAREHOUSE_ID, name: '总仓' };
  /** 进的是部门小仓（急采，或库管收货时选了部门小仓）：物料档案的库位是总仓的，不带 */
  const intoDept = urgent || (!!form.warehouseId && form.warehouseId !== CENTRAL_WAREHOUSE_ID);
  // 盘点库位（2026-12-09 需求 8）：只有总仓的盘点能选（物料档案的库位是总仓的）；空 = 全部库位
  const countLocationsOn = type === 'count' && scope.kind !== 'dept';
  const countLocations = countLocationsOn ? (form.countLocations ?? []) : [];
  const locationOptions = useMemo(() => {
    if (!countLocationsOn) return [];
    const set = new Set((data.materials ?? []).filter((m) => m.tracked && m.active).map((m) => m.location.trim()));
    return [...set].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'zh-CN')));
  }, [countLocationsOn, data.materials]);
  const inCountLocations = (m: Pick<Material, 'location'> | undefined) => countLocations.length === 0 || (!!m && countLocations.includes(m.location.trim()));
  const shelfStockQ = useShelfStock(docWarehouse?.id ?? null, receiptForm && scope.kind !== 'dept');
  const knownShelves = useMemo(() => {
    const set = new Set((shelfStockQ.data ?? []).map((r) => r.shelf).filter(Boolean));
    if (!intoDept) for (const m of data.materials ?? []) if (m.location.trim()) set.add(m.location.trim().slice(0, SHELF_MAX));
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [shelfStockQ.data, data.materials, intoDept]);
  const shelfListId = useId();
  /** 物料档案的库位（总仓的）：进总仓的行默认放这里，进部门小仓的不带 */
  const defaultShelfIn = (m: Pick<Material, 'location'> | undefined, wh: number) => (wh !== CENTRAL_WAREHOUSE_ID || !m ? '' : m.location.trim().slice(0, SHELF_MAX));
  const defaultShelf = (m: Pick<Material, 'location'> | undefined) => defaultShelfIn(m, intoDept ? -1 : CENTRAL_WAREHOUSE_ID);
  // ── 逐行选仓（店主 2026-12-12，docs/INBOUND.md 第 7 节）：表头「入库仓库」不选，每行自己选；提交后服务端按仓拆成几张收货单 ──
  const perLine = receiptForm && !urgent && !editing && !!form.perLineWarehouse;
  /** 这一行进哪个仓：逐行选的按行（没选是总仓），否则就是表头的仓 */
  const lineWh = (l: LineDraft): number | null => (perLine ? (l.warehouseId ?? CENTRAL_WAREHOUSE_ID) : (docWarehouse?.id ?? null));
  const whName = (id: number) => (id === CENTRAL_WAREHOUSE_ID ? '总仓' : (warehouses.data?.find((w) => w.id === id)?.name ?? '部门小仓'));
  /** 明细里能选的仓（修改已有的单、急采不能逐行选） */
  const lineWhChoices = receiptForm && (central || direct) && !editing ? [{ id: CENTRAL_WAREHOUSE_ID, name: '总仓' }, ...receiptWarehouses.map((w) => ({ id: w.id, name: w.name }))] : undefined;
  /** 表头换仓：选了仓的每行都进它；选「不选」的每行先记成原来表头的仓，再逐行改 */
  const chooseDocWarehouse = (v: number | 'lines') =>
    setForm((f) => {
      if (v !== 'lines') return { ...f, perLineWarehouse: false, warehouseId: v !== CENTRAL_WAREHOUSE_ID ? v : null, lines: f.lines.map((l) => ({ ...l, warehouseId: null })) };
      if (f.perLineWarehouse) return f;
      return { ...f, perLineWarehouse: true, warehouseId: null, lines: f.lines.map((l) => ({ ...l, warehouseId: f.warehouseId ?? CENTRAL_WAREHOUSE_ID })) };
    });
  /** 某一行换仓：表头原来选了仓的改成逐行选（别的行照旧进原来的仓）；货架还是原来那个仓默认库位的跟着换 */
  const setLineWarehouse = (key: string, wh: number) =>
    setForm((f) => {
      const from = f.perLineWarehouse ? null : (f.warehouseId ?? CENTRAL_WAREHOUSE_ID);
      return {
        ...f,
        perLineWarehouse: true,
        warehouseId: null,
        lines: f.lines.map((l) => {
          const cur = from ?? l.warehouseId ?? CENTRAL_WAREHOUSE_ID;
          if (l.key !== key) return { ...l, warehouseId: cur };
          const m = materials.get(l.materialId);
          return { ...l, warehouseId: wh, shelf: (l.shelf ?? '') === defaultShelfIn(m, cur) ? defaultShelfIn(m, wh) : l.shelf };
        }),
      };
    });
  /** 勾选了要批量指定货架的行 */
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const inboundRef = useRef<InboundPickerHandle>(null);
  const [pendingQuery] = useState(() => (receiptForm ? readPendingQuery() : ''));
  // 扫码防串（P01、IB11）：焦点在数量、单价等框里时扫进来的码撤回原样，交给物品输入栏查
  useScanCapture((code) => inboundRef.current?.scan(code), receiptForm && !locked);
  const setShelf = (keys: Set<string>, shelf: string) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (keys.has(l.key) ? { ...l, shelf } : l)) }));

  // 新建单据的内容随手保存在本机：刷新或误关页面后可以接着填，操作编号不变
  useEffect(() => {
    if (editing || phase.kind === 'done') return;
    const t = setTimeout(() => {
      const empty = form.lines.length === 0 && !form.note && !form.handler && !form.supplierId && !form.departmentId && !form.sourceDocId;
      writeDraft(type, scope, empty ? null : form);
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, type, editing, phase.kind]);

  const patch = (p: Partial<FormState>) => setForm((f) => ({ ...f, ...p }));
  const damageReasons = useReasons('damageReasons');
  /** 耗用、报损的数量：清空了又没写备注的那一行去掉（换成按箱填的先留着单位） */
  const fillQty = (m: Material, qty: QtyEntry) =>
    setForm((f) => {
      const old = f.lines.find((l) => l.materialId === m.id);
      if (!old) return { ...f, lines: [...f.lines, blankLine(m.id, { qty })] };
      if (!qty.text.trim() && qty.unit === 'base') return { ...f, lines: f.lines.filter((l) => l !== old) };
      return { ...f, lines: f.lines.map((l) => (l === old ? { ...l, qty } : l)) };
    });
  const patchLine = (key: string, p: Partial<LineDraft>) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...p } : l)) }));
  const removeLine = (key: string) => setForm((f) => ({ ...f, lines: f.lines.filter((l) => l.key !== key) }));

  // 加入物料后把焦点交给新行的数量框：在提交渲染后同步移动，连续快速输入也不会落回搜索框
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!focusNext.current) return;
    const el = qtyRefs.current.get(focusNext.current);
    if (el) {
      el.focus();
      focusNext.current = null;
    }
  });
  const addMaterial = (m: Material, over: Partial<LineDraft> = {}) => {
    const line = blankLine(m.id, {
      // 急采带出参考价当成交价的起点；别的收货由库管照票据填
      price: urgent && m.refPriceCents !== null ? centsToInput(m.refPriceCents) : '',
      ...over,
    });
    focusNext.current = line.key;
    setForm((f) => ({ ...f, lines: [...f.lines, line] }));
  };

  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !prefillMaterialId || !data.materials) return;
    prefilled.current = true;
    const m = materials.get(prefillMaterialId);
    if (!m || !m.tracked || !m.active || form.lines.some((l) => l.materialId === m.id)) return;
    if (type === 'opening' && m.hasMoves) return;
    addMaterial(m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillMaterialId, data.materials]);

  // ── 来源单据（领料退回 / 退供应商） ──
  const sourceType = type === 'issue_return' ? 'issue' : type === 'supplier_return' ? 'receipt' : null;
  const source = useInvDoc(sourceType ? form.sourceDocId : null);
  const chooseSource = (docId: number | null) => {
    patch({ sourceDocId: docId, lines: [] });
  };
  useEffect(() => {
    if (!source.data || !sourceType || form.lines.length > 0 || source.data.id !== form.sourceDocId) return;
    setForm((f) => ({
      ...f,
      supplierId: source.data!.supplier?.id ?? null,
      departmentId: source.data!.department?.id ?? null,
      lines: source.data!.lines.map((l) => blankLine(l.materialId, { sourceLineId: l.id })),
    }));
  }, [source.data, sourceType, form.lines.length, form.sourceDocId]);

  // ── 按采购单收货（2026-12-12 起同一供应商的几张可以一起收，docs/INBOUND.md 第 7 节） ──
  // 自购（8.2.13）：采购单没有供应商；供应商选「自购（不选供应商）」时列自购的采购单
  const poIds = formPoIds(form);
  const poQs = usePoList(central && type === 'receipt' ? poIds : []);
  /** 取回来的采购单（按选的先后） */
  const pos = poQs.map((q) => q.data).filter((p): p is PurchaseOrder => !!p && poIds.includes(p.id));
  const posReady = poIds.length > 0 && pos.length === poIds.length;
  const [selfMode, setSelfMode] = useState(false);
  const selfReceipt = selfMode || pos[0]?.purchaseMethod === 'self';
  // 采购方式在服务端筛（8.2.13 Codex 审查后补）：不在取回的前 300 张里再筛，自购的单不会被挤掉
  const openPos = usePos(
    { open: '1', method: selfReceipt ? 'self' : 'supplier', supplierId: form.supplierId ? String(form.supplierId) : undefined },
    central && type === 'receipt' && (!!form.supplierId || selfReceipt),
  );
  // 入库价格（店主 2026-12-25，docs/DEPT_ASSETS.md 第 6 节）：看得到的人核对采购价、按票据填价；看不到的照旧没有价格
  const showPrice = receiptForm && scope.kind !== 'dept' && !urgent && seesReceiptPrices(can);
  const priceHints = useReceiptPriceHints(showPrice ? form.lines.filter((l) => l.poLineId === null).map((l) => l.materialId) : []);
  const poLines = new Map(pos.flatMap((p) => p.lines.map((l) => [l.id, l] as const)));
  const poOfLine = new Map(pos.flatMap((p) => p.lines.map((l) => [l.id, p] as const)));
  /** 采购单的一行带进明细：送达默认按剩余数量（能整箱时按箱），单价取采购单 */
  const poDraftLine = (p: PurchaseOrder, l: PoLine) => {
    const m = materials.get(l.materialId) ?? { purchaseFactorMilli: l.factorMilli };
    const remaining = qtyEntryFromMilli(poLineDue(l) - l.receivedMilli, m, 'pack');
    return blankLine(l.materialId, {
      poLineId: l.id,
      poId: p.id,
      delivered: remaining,
      accepted: remaining,
      shelf: defaultShelf(materials.get(l.materialId)),
    });
  };
  // 每张采购单只带出一次：删掉的行不会因为重新取回采购单又冒出来；移出一张只清掉它带出的行，手工加的行留着（2026-12-07 P02：关联采购单后还能另加物料）
  const filledPos = useRef(new Set<number>(initial.lines.length > 0 ? formPoIds(initial) : []));
  const addPo = (id: number) =>
    setForm((f) => {
      const ids = formPoIds(f);
      if (ids.includes(id) || ids.length >= RECEIPT_BATCH_MAX_POS) return f;
      return { ...f, purchaseOrderIds: [...ids, id], purchaseOrderId: ids[0] ?? id };
    });
  const removePo = (id: number) => {
    filledPos.current.delete(id);
    setForm((f) => {
      const ids = formPoIds(f).filter((x) => x !== id);
      const owner = (l: LineDraft) => l.poId ?? (l.poLineId === null ? null : (poOfLine.get(l.poLineId)?.id ?? null));
      return { ...f, purchaseOrderIds: ids, purchaseOrderId: ids[0] ?? null, lines: f.lines.filter((l) => l.poLineId === null || (ids.length > 0 && owner(l) !== id)) };
    });
  };
  const posKey = pos.map((p) => p.id).join(',');
  useEffect(() => {
    if (pos.length === 0) return;
    // 自购（8.2.13）的采购单没有供应商：收货单也不选供应商
    if (!form.supplierId && pos[0]!.supplier) patch({ supplierId: pos[0]!.supplier.id });
    const fresh = pos.filter((p) => !filledPos.current.has(p.id));
    for (const p of fresh) filledPos.current.add(p.id);
    // 恢复的草稿里已经有这张采购单的行的不再带
    const have = new Set(form.lines.map((l) => l.poLineId));
    const lines = fresh.filter((p) => !p.lines.some((l) => have.has(l.id))).flatMap((p) => p.lines.filter((l) => poLineDue(l) > l.receivedMilli).map((l) => poDraftLine(p, l)));
    // 排在已经带出的采购单行后面、手工另加的行前面
    if (lines.length) setForm((f) => ({ ...f, lines: [...f.lines.filter((l) => l.poLineId !== null), ...lines, ...f.lines.filter((l) => l.poLineId === null)] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posKey]);

  /** 选的物品在关联的采购单里、那一行还没在单上（删掉后又想收）：接回采购单那一行，按采购单单价 */
  const poLineFor = (m: Material): Partial<LineDraft> => {
    for (const p of pos) {
      const pl = p.lines.find((x) => x.materialId === m.id && !form.lines.some((l) => l.poLineId === x.id));
      if (pl) return { poLineId: pl.id, poId: p.id };
    }
    return {};
  };
  /** 核对提醒里的「加回来」：接回删掉的采购单行 */
  const restorePoLine = (d: Extract<ReceiptDiff, { kind: 'missing' }>) => {
    const p = pos.find((x) => x.id === d.poId);
    const l = p?.lines.find((x) => x.id === d.poLineId);
    if (p && l) setForm((f) => (f.lines.some((x) => x.poLineId === l.id) ? f : { ...f, lines: [...f.lines, poDraftLine(p, l)] }));
  };

  // ── 逐行计算 ──
  const rows: Row[] = form.lines.map((l): Row => {
    const m = materials.get(l.materialId);
    const srcLine = source.data?.lines.find((s) => s.id === l.sourceLineId);
    if (!m) return { line: l, m: undefined, error: '物料不存在', ready: false };
    const qty = resolveQty(l.qty, m);
    let errorText: string | null = qty.error;
    let ready = false;
    let after: number | null = null;
    let amount: number | null = null;
    let rejected: number | null = null;
    /** 送达减合格实收：待判 + 拒收（8.2.6） */
    let gap: number | null = null;
    let maxReturn: number | null = null;
    let book: number | null = null;
    let diff: number | null = null;
    let big = false;
    let same = false;
    let accepted: ReturnType<typeof resolveQty> | null = null;
    let delivered: ReturnType<typeof resolveQty> | null = null;
    let price: number | null = null;

    switch (type) {
      case 'opening':
        ready = qty.milli !== null;
        after = qty.milli;
        break;
      case 'issue':
      case 'direct_use':
      case 'damage':
        ready = qty.milli !== null && qty.milli > 0;
        if (qty.milli !== null) {
          after = m.stockMilli - qty.milli;
          if (after < 0) errorText = `库存不足，当前 ${formatQty(m.stockMilli)} ${m.inventoryUnit}`;
        }
        if (qty.milli === 0) errorText = '数量必须大于 0';
        break;
      case 'issue_return':
      case 'supplier_return':
        // 台面日耗品领到部门即算耗用，不能退回（v0.7.13）
        // 迁移前的领料没进部门小仓，退回只进总仓，不受限制
        if (type === 'issue_return' && m.counterUse && source.data?.warehouse?.kind === 'department' && qty.milli !== null && qty.milli > 0) {
          errorText = '台面日耗品领到即算耗用，不能退回';
        }
        if (srcLine) {
          maxReturn = srcLine.qtyMilli - srcLine.returnedMilli;
          if (qty.milli !== null && qty.milli > maxReturn) errorText = errorText ?? `最多 ${formatQty(Math.max(0, maxReturn))} ${m.inventoryUnit}`;
          if (qty.milli !== null) {
            after = m.stockMilli + (type === 'issue_return' ? qty.milli : -qty.milli);
            if (after < 0) errorText = errorText ?? `库存不足，当前 ${formatQty(m.stockMilli)} ${m.inventoryUnit}`;
          }
          if (type === 'supplier_return' && qty.milli !== null && srcLine.priceCents !== null) {
            amount = lineAmountCents(qty.milli, srcLine.priceCents, srcLine.factorMilli);
          }
        }
        ready = qty.milli !== null && qty.milli > 0;
        break;
      case 'count':
        book = l.bookMilli ?? m.stockMilli;
        same = scope.kind !== 'dept' && !l.qty.text.trim() && sameIds.has(l.materialId);
        if (same) diff = 0;
        else if (qty.milli !== null) diff = qty.milli - book;
        ready = same || qty.milli !== null;
        if (l.stale) errorText = '盘点后又有收发，需重新核对账面';
        // 大差异（v0.7.30）：差异超过账面的 2% 或差异金额超过 ¥500，要写原因类别与说明（部门小仓看不到参考价，只按比例；服务端照两样核对）
        big = diff !== null && isBigVariance(book, diff, m.refPriceCents === null ? null : lineAmountCents(Math.abs(diff), m.refPriceCents, m.purchaseFactorMilli), data.countBig);
        if (big && (!l.diffReason || (l.diffNote ?? '').trim().length < 2)) errorText = errorText ?? '大差异：请选原因类别并写说明（至少 2 个字）';
        break;
      case 'receipt': {
        const pl = l.poLineId ? poLines.get(l.poLineId) : undefined;
        // 点数单位（2026-12-13）：自定义单位、另选的重量单位放在数量框「大单位」那一档
        const mi = receiptMeasureInfo(m, l);
        const tier = receiptUnitTier(m, mi);
        delivered = resolveQty(l.delivered, tier);
        accepted = l.acceptedTouched ? resolveQty(l.accepted, tier) : delivered;
        // 单价：急采填成交价；看得到入库价格的，没有采购单的按票据填（空着按参考价），按采购单收的只在和送货单不一样时填实际价
        price = urgent || (showPrice && (!pl || l.priceMode === 'differs')) ? parseYuan(l.price) : null;
        errorText = mi.error ?? delivered.error ?? accepted.error;
        // 关联采购单后另加的行（IB7）：不能是采购单里有的物料（绕过采购单价与未到数量），库管入库关着时不能另加（服务端同样核对）
        if (!pl && posReady) {
          if (pos.some((p) => p.lines.some((x) => x.materialId === m.id))) errorText = '这个物品在采购单里，请在采购单带出的那一行收';
          else if (!data.directReceipt) errorText = '库管入库已关：采购单以外的物品不能另加，请让采购补开采购单';
        }
        if (pl) {
          // 称重物料按实际称重收货，可以比订购数量多出容差（v0.7.13）
          const due = poLineDue(pl);
          const cap = m.weighed ? due + Math.floor((due * data.weighTolerancePct) / 100) : due;
          maxReturn = cap - pl.receivedMilli;
          if (accepted.milli !== null && accepted.milli > maxReturn) {
            errorText = m.weighed
              ? `超出称重容差 ${data.weighTolerancePct}%（最多还能收 ${formatQty(Math.max(0, maxReturn))} ${m.inventoryUnit}）`
              : `超出采购单未到数量（还差 ${formatQty(Math.max(0, maxReturn))} ${m.inventoryUnit}）`;
          }
        }
        if (delivered.milli !== null && accepted.milli !== null) {
          gap = delivered.milli - accepted.milli;
          const hold = l.hold?.trim() ? parseQty(l.hold) : 0;
          rejected = gap - (hold ?? 0);
          if (gap < 0) errorText = '合格实收不能多于送达';
          else if (hold === null || rejected < 0) errorText = errorText ?? '待判不能多于送达减合格实收';
          else if (rejected > 0 && !l.rejectReason.trim()) errorText = errorText ?? '请填写拒收原因';
          else if (l.redeliver.trim() && (parseQty(l.redeliver) === null || parseQty(l.redeliver)! > rejected)) errorText = errorText ?? '待补不能多于拒收数量';
          // 管效期的物料（8.0.7 3.3）：到期日必填，填了生产日期、有保质期的可以不填
          else if (m.expiryTracked && !l.expiresOn && !(l.producedOn && m.shelfLifeDays)) errorText = errorText ?? `「${m.name}」管效期，请填到期日`;
          // 按台 / 件数登记要整数（8.3.13 FR-02）
          else if (mi.measure === 'count' && (delivered.milli % 1000 !== 0 || accepted.milli % 1000 !== 0))
            errorText = errorText ?? `${receiptMeasureText('count', m.inventoryUnit)}登记要填整数（${m.inventoryUnit}）；有小数的请选按重量或自定义单位`;
          after = m.stockMilli + accepted.milli;
        }
        // 货架（P02、P03）：这个仓有货架档案时每行必选；选的货架停用了或不属于这个仓要重选（服务端同样逐行核对）
        if (urgent) {
          if (l.price.trim() && price === null) errorText = errorText ?? '单价格式不正确';
          if (!l.price.trim()) errorText = errorText ?? `请填写单价（元/${m.purchaseUnit}）`;
          if (accepted.milli !== null && price !== null) amount = lineAmountCents(accepted.milli, price, m.purchaseFactorMilli);
        } else if (showPrice && (!pl || l.priceMode === 'differs')) {
          if (l.price.trim() && price === null) errorText = errorText ?? '价格格式不正确';
          else if (pl && price === null) errorText = errorText ?? '请填送货单上的价，或选「一样」';
          else if (!pl && !editing && price === null && m.hasRefPrice === false) errorText = errorText ?? `请照票据填单价（元/${m.purchaseUnit}）：这样东西没有参考价`;
        } else if (!pl && !editing && m.hasRefPrice === false) {
          // 没有采购单的行按物料参考价记账：没有参考价的服务端会拒绝，这里先说明（修改已有的单沿用原来的单价，由服务端核对）
          errorText = errorText ?? '这个物料没有采购单、也没有参考价，系统不知道按什么价入账：请让采购先开采购单，或在物料档案里填参考价';
        }
        if (showPrice && accepted.milli !== null) {
          // 金额照入账的价算：按采购单收的一律按采购价，不一样的等采购确认
          const charge = pl ? pl.priceCents : (price ?? priceHints.get(m.id)?.refPriceCents ?? null);
          if (charge != null) amount = lineAmountCents(accepted.milli, charge, pl?.factorMilli ?? m.purchaseFactorMilli);
        }
        ready = delivered.milli !== null && delivered.milli > 0 && accepted.milli !== null && (!urgent || price !== null) && !errorText;
        break;
      }
    }
    return {
      line: l,
      m,
      qty,
      error: errorText,
      ready: ready && !errorText,
      after,
      amount,
      rejected,
      gap,
      maxReturn,
      book,
      diff,
      big,
      same,
      accepted,
      delivered,
      price,
      srcLine,
      poLine: l.poLineId ? poLines.get(l.poLineId) : undefined,
    };
  });

  const isReturn = type === 'issue_return' || type === 'supplier_return';
  // 总仓收货（#19）原来一律按采购单；2026-12-07 起库管入库开着时可以不关联采购单（按库管入库登记，IB8），关联了也能另加物料（IB7）
  const noPoDirect = type === 'receipt' && central && !form.purchaseOrderId && data.directReceipt;
  const poReceipt = type === 'receipt' && central && !data.directReceipt;
  // 退回类单据：没填数量的行不提交
  // 耗用、报损（2026-12-25）：打开就列出现有的东西，填了数量的才算一行
  const fill = type === 'direct_use' || type === 'damage';
  const activeRows = isReturn || fill ? rows.filter((r) => r.line.qty.text.trim() !== '') : rows;
  const lineErrors = activeRows.filter((r) => r.error);
  const unfilled = activeRows.filter((r) => !r.ready && !r.error);
  /** 有问题的是第几行（P03：整单保存前逐行核对，列出行号） */
  const rowNumbers = (list: Row[]) => list.map((r) => rows.indexOf(r) + 1).join('、');
  const totalAmount = activeRows.reduce((sum, r) => sum + (r.amount ?? 0), 0);
  const blankCounts = type === 'count' ? rows.filter((r) => !r.error && !r.line.qty.text.trim()) : [];
  const countDiffs = type === 'count' ? rows.filter((r) => r.diff != null && r.diff !== 0).length : 0;

  const rules = data.approvalRules;
  // 部门小仓的盘点只有小差异的提交即生效，有大差异的要审批（v0.7.30）；急采要仓库到部门验收（v0.7.11）
  // 只是页面提示：命中审批规则的（审批中心）以服务端为准
  const needsApproval = urgent
    ? true
    : type === 'count'
      ? central
        ? countDiffs > 0
        : rows.some((r) => r.big)
      : type === 'opening'
        ? !!rules?.opening
        : type === 'damage'
          ? !!rules?.damage
          : type === 'supplier_return'
            ? !!rules?.supplier_return
            : false;
  // 急采不能一步确认（要另一个人验收；店主除外，也不在这里一步确认）
  const canApprove = can('inventory.approve') && !urgent;
  const urgentOver = urgent && data.urgentCapCents != null && totalAmount > data.urgentCapCents;

  // ── 表头校验 ──
  const headerError =
    type === 'receipt' && !form.supplierId && !selfReceipt
      ? '请选择供应商'
      : urgent && !form.departmentId
        ? '请选给哪个部门买的'
        : type === 'receipt' && central && !form.purchaseOrderId && !data.directReceipt
          ? '请选择采购单（库管入库已在库存设置里关掉，没有采购单不能收货；没有采购单的临时采购由采购在「采购 → 急采」登记）'
          : urgentOver
            ? `急采合计超过上限 ¥${((data.urgentCapCents ?? 0) / 100).toFixed(2)}，请先开采购单`
            : type === 'issue' && !form.departmentId
              ? '请选择领料部门'
              : type === 'issue' && !form.handler.trim()
                ? '请填写领料人'
                : isReturn && !form.sourceDocId
                  ? type === 'issue_return'
                    ? '请选择原领料单'
                    : '请选择原收货单'
                  : type === 'direct_use' && !form.usePurpose
                    ? '请选择用途'
                    : (type === 'direct_use' ? consumptionNoteMissing(form.usePurpose || null, form.note) : (type === 'damage' || type === 'supplier_return') && form.note.trim().length < 2)
                      ? type === 'direct_use'
                        ? '请填写说明'
                        : type === 'damage'
                          ? '请填写报损原因'
                          : '请填写退货原因'
                      : form.docDate > session.calendarToday
                        ? '单据日期不能晚于今天'
                        : null;
  const noLines = activeRows.length === 0;
  // 验收照片（8.3.13 FR-07）：新登记的收货单按门店规则至少几张；修改已有的单由服务端按已挂的附件核对
  const photosMin = session.rules.receiptPhotosMin;
  const photosShort = type === 'receipt' && !editing && (form.photos ?? []).length < photosMin;
  // 盘点库位（需求 8）：选了库位以后，已经加进来的不在这几个库位的行要去掉（服务端同样核对，不串库位）
  const outsideCount = countLocations.length ? rows.filter((r) => !inCountLocations(r.m)) : [];
  // 与关联的采购单对不上（2026-12-12，IB16）：另加、删掉、送达数量不同的列出来，勾「已核对」才能确认收货；对不上的地方变了要重新勾
  // 比送达不比合格实收：送齐了、拒收或待判的那一行自己写了数量与原因，不再要勾
  const poDiffs =
    receiptForm && posReady && !urgent
      ? receiptDiffs(
          pos,
          rows.map((r, i) => ({ row: i + 1, materialId: r.line.materialId, poLineId: r.line.poLineId, deliveredMilli: r.delivered?.milli ?? null })),
        )
      : [];
  const poDiffKey = receiptDiffKey(poDiffs);
  const [poCheckedKey, setPoCheckedKey] = useState<string | null>(null);
  const poChecked = poDiffs.length === 0 || poCheckedKey === poDiffKey;
  const blocking =
    headerError ??
    (photoUploading ? '照片还在上传' : null) ??
    (outsideCount.length ? `第 ${rowNumbers(outsideCount)} 行不在选的盘点库位里` : null) ??
    (noLines
      ? isReturn
        ? '请至少填写一行退回数量'
        : fill
          ? '请至少填一样的数量'
          : '请至少添加一项物料'
      : lineErrors.length
        ? type === 'receipt'
          ? `第 ${rowNumbers(lineErrors)} 行需要修改：${lineErrors[0]!.error}${lineErrors.length > 1 ? ' 等' : ''}`
          : `有 ${lineErrors.length} 行需要修改`
        : unfilled.length
          ? type === 'receipt'
            ? `第 ${rowNumbers(unfilled)} 行没填完整`
            : type === 'count'
              ? scope.kind === 'dept'
                ? `还有 ${unfilled.length} 项没填实盘数`
                : `还有 ${unfilled.length} 项没填：和账面一样的，勾上确认就不用填`
              : `还有 ${unfilled.length} 行没填完整`
          : !poChecked
            ? '明细与采购单有不一致的地方：核对后勾选「已核对」'
            : photosShort
              ? `请拍至少 ${photosMin} 张验收照片`
              : null);

  const buildBody = (action: 'save' | 'submit') => {
    // 部门小仓的初始库存、耗用、报损、盘点记在本部门小仓（v0.7.11）
    const wh = scope.dept && type !== 'receipt' ? { warehouseId: scope.dept.warehouseId } : {};
    const base = { docType: type, docDate: form.docDate, note: form.note.trim(), action, ...wh };
    const lines = activeRows;
    switch (type) {
      case 'opening':
        return { ...base, lines: lines.map((r) => ({ materialId: r.line.materialId, qtyMilli: r.qty!.milli, note: r.line.note })) };
      case 'issue':
      case 'direct_use':
      case 'damage':
        return {
          ...base,
          ...(type === 'issue' ? { departmentId: form.departmentId, handler: form.handler.trim() } : {}),
          ...(type === 'direct_use' ? { purpose: form.usePurpose || null, handlerId: form.useHandlerId } : {}),
          lines: lines.map((r) => ({
            materialId: r.line.materialId,
            qtyMilli: r.qty!.milli,
            enteredQtyMilli: r.qty!.entered,
            enteredUnit: r.line.qty.unit === 'pack' ? r.m!.purchaseUnit : r.m!.inventoryUnit,
            note: r.line.note,
          })),
        };
      case 'count':
        return {
          ...base,
          // 盘点库位（需求 8）：没选（全部）的不带，与升级前的请求一样
          ...(countLocations.length ? { locations: countLocations } : {}),
          lines: lines.map((r) => ({
            materialId: r.line.materialId,
            countedMilli: r.same ? r.book : r.qty!.milli,
            expectedBookMilli: r.book ?? null,
            note: r.same ? r.line.note || '没填，按账面一致' : r.line.note,
            ...(r.diff ? { diffReason: r.line.diffReason || null, diffNote: (r.line.diffNote ?? '').trim() } : {}),
          })),
        };
      case 'issue_return':
      case 'supplier_return':
        return {
          ...base,
          sourceDocId: form.sourceDocId,
          ...(type === 'issue_return' ? { handler: form.handler.trim() } : {}),
          lines: lines.map((r) => ({ sourceLineId: r.line.sourceLineId, qtyMilli: r.qty!.milli, note: r.line.note })),
        };
      case 'receipt': {
        // 几张采购单一起收（2026-12-12）：一张的照旧写 purchaseOrderId（与升级前的请求一样），几张的写 purchaseOrderIds
        const ids = urgent || direct || noPoDirect ? [] : poIds;
        // 入库仓库（2026-12-09 需求 3）：选了部门小仓才带；总仓不带（与升级前的请求一样）。
        // 表头不选、逐行选的（2026-12-12）：都进同一个仓的照选了那个仓；进了几个仓的表头不带、每行带自己的仓，服务端按仓拆
        const whs = [...new Set(lines.map((r) => lineWh(r.line)))];
        const headerWh = urgent ? null : perLine ? (whs.length === 1 ? whs[0]! : null) : (form.warehouseId ?? null);
        return {
          ...base,
          supplierId: form.supplierId,
          purchaseOrderId: ids.length === 1 ? ids[0]! : null,
          ...(ids.length > 1 ? { purchaseOrderIds: ids } : {}),
          coAcceptorId: urgent ? null : form.coAcceptorId,
          ...(urgent ? { urgent: true, departmentId: form.departmentId } : {}),
          ...(direct || noPoDirect ? { direct: true } : {}),
          ...(headerWh && headerWh !== CENTRAL_WAREHOUSE_ID ? { warehouseId: headerWh } : {}),
          arrivedOn: form.arrivedOn || null,
          photoImageIds: (form.photos ?? []).map((p) => p.id),
          handler: form.handler.trim(),
          lines: lines.map((r) => ({
            materialId: r.line.materialId,
            poLineId: ids.length ? r.line.poLineId : null,
            warehouseId: lineWh(r.line),
            shelf: (r.line.shelf ?? '').trim(),
            barcode: r.line.barcode ?? null,
            deliveredMilli: r.delivered!.milli,
            acceptedMilli: r.accepted!.milli,
            rejectReason: r.rejected && r.rejected > 0 ? r.line.rejectReason.trim() : '',
            redeliverMilli: r.rejected && r.rejected > 0 && r.line.redeliver.trim() ? (parseQty(r.line.redeliver) ?? 0) : 0,
            holdMilli: r.gap && r.gap > 0 && r.line.hold?.trim() ? (parseQty(r.line.hold) ?? 0) : 0,
            // 没填价的由服务端取（采购单价 / 物料参考价 / 改单时原来的单价）；按采购单收、和送货单不一样的另带实际价
            priceCents: urgent || (showPrice && (!ids.length || r.line.poLineId === null)) ? (r.price ?? null) : null,
            ...(showPrice && ids.length && r.line.poLineId !== null && r.line.priceMode === 'differs' ? { paperPriceCents: r.price ?? null } : {}),
            // 改单时带上原明细编号（#549）：服务端按它对上原来那一行的单价；新建的单没有、不带（与升级前的请求一样）
            ...(editing && r.line.lineId ? { lineId: r.line.lineId } : {}),
            batchNo: r.line.batchNo?.trim() || null,
            producedOn: r.line.producedOn || null,
            expiresOn: r.line.expiresOn || null,
            ...measureFields(r.m!, r.line),
            note: r.line.note,
          })),
        };
      }
    }
  };

  /** 收货行交给服务端的计量方式、点数单位与换算（没有点数单位的不带后两项，与升级前的请求一样） */
  function measureFields(m: Material, l: LineDraft) {
    const mi = receiptMeasureInfo(m, l);
    return { measure: mi.measure, ...(mi.unit && mi.factorMilli ? { measureUnit: mi.unit, measureFactorMilli: mi.factorMilli } : {}) };
  }

  const finish = (doc: InvDoc, replayed: boolean, docs?: InvDoc[]) => {
    writeDraft(type, scope, null);
    void invalidate();
    setPhase({ kind: 'done', doc, replayed, docs });
  };

  const send = async (body: unknown) => {
    setError(null);
    setPhase({ kind: 'submitting' });
    try {
      if (editing) {
        const doc = await api.put<InvDoc>(`${scope.api}/${editing.id}`, { ...(body as object), approveNow });
        finish(doc, false);
      } else {
        const res = await api.post<{ doc: InvDoc; docs?: InvDoc[]; replayed: boolean }>(scope.api, body, { timeoutMs: 20_000 });
        finish(res.doc, res.replayed, res.docs);
      }
    } catch (e) {
      if (e instanceof UncertainError && !editing) {
        setPhase({ kind: 'uncertain', reason: e.reason, body });
        return;
      }
      setPhase({ kind: 'edit' });
      if (e instanceof ApiError) {
        setError(e);
        if (e.code === 'IDEMPOTENCY_CONFLICT') patch({ clientKey: uuid() });
        if (e.code === 'COUNT_STALE' || e.code === 'INSUFFICIENT_STOCK') void data.refetchMaterials();
      } else {
        toast({ tone: 'error', title: errorMessage(e) });
      }
    }
  };

  const submit = (action: 'save' | 'submit') => {
    if (action === 'submit' && blocking) return;
    void send({ ...buildBody(action), clientKey: form.clientKey, approveNow: action === 'submit' && needsApproval && approveNow });
  };

  const checkResult = async () => {
    if (phase.kind !== 'uncertain') return;
    setPhase({ ...phase, checking: true });
    try {
      const res = await api.get<{ found: boolean; doc?: InvDoc; docs?: InvDoc[] }>(`${scope.api}/by-key/${form.clientKey}`);
      if (res.found && res.doc) finish(res.doc, true, res.docs);
      else setPhase({ ...phase, checking: false, notFound: true });
    } catch {
      setPhase({ ...phase, checking: false });
      toast({ tone: 'error', title: '暂时连不上服务器', body: '请检查网络后再查一次。' });
    }
  };

  const refreshBook = async () => {
    if (!editing) return;
    try {
      const doc = await api.post<InvDoc>(`${scope.api}/${editing.id}/refresh-book`);
      const book = new Map(doc.lines.map((l) => [l.materialId, l.bookMilli]));
      setForm((f) => ({ ...f, lines: f.lines.map((l) => (book.has(l.materialId) ? { ...l, bookMilli: book.get(l.materialId) ?? null, stale: false } : l)) }));
      setError(null);
      void invalidate();
      toast({ tone: 'info', title: '已按最新账面记下账面数', body: '请对照新的账面数，再核对一遍实盘数。' });
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    }
  };

  if (phase.kind === 'done') {
    return <DoneView scope={scope} type={type} doc={phase.doc} docs={phase.docs} replayed={phase.replayed} onAgain={onAgain ?? (() => navigate(scope.newLink(type)))} />;
  }

  const takenMaterials = new Set(form.lines.map((l) => l.materialId));
  const lineCount = activeRows.length;

  return (
    <>
      <PageHeader
        dateMode="calendar"
        title={
          // 返回按钮与图标不被压缩；标题放不下就换行，不在半个字处切掉（2026-12-14，360 宽的部门小仓单据页）
          <span className="flex min-w-0 items-center gap-2.5">
            <Link
              to={scope.home}
              className="tap relative -ml-1 flex size-8 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink"
              aria-label={central || direct ? '返回库存' : urgent ? '返回急采' : '返回部门资产'}
            >
              <ArrowLeft className="size-[18px]" />
            </Link>
            <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full', visual.tone)}>
              <Icon className="size-4" />
            </span>
            <span className="min-w-0 leading-tight whitespace-normal">
              {scope.dept && `${scope.dept.name}小仓 · `}
              {editing ? `修改${urgent ? '急采' : direct ? '库管入库' : meta.title} · ${editing.docNo}` : urgent ? '新建急采' : direct ? '库管入库' : `新建${meta.title}`}
            </span>
          </span>
        }
        subtitle={urgent ? URGENT_INTRO : direct ? DIRECT_INTRO : (scope.dept && DEPT_INTRO[type]) || INTRO[type]}
        actions={direct && !editing ? <LedgerActions /> : undefined}
      />

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] space-y-4 px-5 py-5 md:px-7">
          {showRestored && (
            <Notice
              tone="info"
              title="已恢复上次没有提交的内容"
              action={
                <>
                  <Button size="sm" variant="secondary" onClick={() => setShowRestored(false)}>
                    继续填写
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Eraser className="size-4" />}
                    onClick={() => {
                      writeDraft(type, scope, null);
                      setForm(blankForm(session.calendarToday));
                      setShowRestored(false);
                    }}
                  >
                    清空重填
                  </Button>
                </>
              }
            >
              内容只保存在这台电脑的浏览器里，提交后自动清除。
            </Notice>
          )}
          {editing?.status === 'returned' && editing.returnedReason && (
            <Notice tone="warning" title="负责人退回修改" icon={<CircleAlert className="size-5" />}>
              {editing.returnedReason}
            </Notice>
          )}

          {/* ── 表头 ── */}
          <section className={cn('grid gap-4 rounded-lg border border-line bg-card p-5 shadow-card sm:grid-cols-2 lg:grid-cols-4', fill && 'grid-cols-2 gap-3 p-4 md:p-5')}>
            <Field label={type === 'receipt' ? '入库日期' : '单据日期'} htmlFor="docDate">
              <Input id="docDate" type="date" value={form.docDate} max={session.calendarToday} disabled={locked} onChange={(e) => patch({ docDate: e.target.value })} className="h-10" />
            </Field>
            {type === 'receipt' && (
              <Field
                label={photosMin > 0 ? `验收照片（至少 ${photosMin} 张）` : '验收照片（选填）'}
                className="sm:col-span-2 lg:col-span-4"
                hint="货物、送货单、小票都可以拍；手机上点了直接打开相机，也能从相册选。确认收货以后还能在单据里补传，不能删"
              >
                <ImagePicker
                  value={form.photos ?? []}
                  onChange={(photos) => patch({ photos })}
                  max={session.rules.receiptAttachmentsMax}
                  disabled={locked}
                  onBusyChange={setPhotoUploading}
                  uploadUrl="/api/inventory/receipt-photos"
                  testId="receipt-photos"
                />
              </Field>
            )}
            {type === 'receipt' && (
              <Field label="到货日期（选填）" htmlFor="arrivedOn" hint="不能晚于入库日期">
                <Input
                  id="arrivedOn"
                  type="date"
                  value={form.arrivedOn ?? ''}
                  max={form.docDate}
                  disabled={locked}
                  onChange={(e) => patch({ arrivedOn: e.target.value })}
                  className="h-10"
                  data-testid="receipt-arrived-on"
                />
              </Field>
            )}

            {type === 'receipt' && (
              <>
                <Field label="供应商" htmlFor="supplier">
                  <Select
                    id="supplier"
                    value={selfReceipt ? 'self' : (form.supplierId ?? '')}
                    disabled={locked}
                    onChange={(e) => {
                      setSelfMode(e.target.value === 'self');
                      if (poIds.length) filledPos.current.clear();
                      patch({ supplierId: Number(e.target.value) || null, ...(poIds.length ? { purchaseOrderId: null, purchaseOrderIds: [], lines: [] } : {}) });
                    }}
                  >
                    <option value="">选择供应商</option>
                    {central && <option value="self">自购（不选供应商）</option>}
                    {data.suppliers?.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                {central && (
                  <ReceiptPoPicker
                    chosen={poIds.map((id) => {
                      const o = openPos.data?.find((x) => x.id === id);
                      return { id, docNo: pos.find((x) => x.id === id)?.docNo ?? o?.docNo ?? '…', summary: o?.summary };
                    })}
                    options={(openPos.data ?? []).filter((p) => p.receiving !== 'full' && !poIds.includes(p.id)).map((p) => ({ id: p.id, docNo: p.docNo, summary: p.summary }))}
                    directReceipt={data.directReceipt}
                    hasSupplier={!!form.supplierId || selfReceipt}
                    disabled={locked}
                    editing={!!editing}
                    max={RECEIPT_BATCH_MAX_POS}
                    onAdd={addPo}
                    onRemove={removePo}
                  />
                )}
                {(central || direct) && (
                  <Field
                    label="入库仓库"
                    htmlFor="receipt-doc-warehouse"
                    hint={perLine ? '在明细里逐行选进哪个仓；进了几个仓的，提交后按仓各生成一张收货单' : '默认总仓；选了部门小仓，入库数量记到那个小仓；也可以不选，在明细里逐行选'}
                  >
                    <Select
                      id="receipt-doc-warehouse"
                      value={perLine ? 'lines' : (form.warehouseId ?? CENTRAL_WAREHOUSE_ID)}
                      disabled={locked}
                      onChange={(e) => chooseDocWarehouse(e.target.value === 'lines' ? 'lines' : Number(e.target.value) || CENTRAL_WAREHOUSE_ID)}
                      data-testid="receipt-doc-warehouse"
                    >
                      <option value={CENTRAL_WAREHOUSE_ID}>总仓</option>
                      {receiptWarehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                      {/* 编辑时原来选的小仓已经停用：照样列出来，保存时服务端会拒 */}
                      {form.warehouseId && !receiptWarehouses.some((w) => w.id === form.warehouseId) && <option value={form.warehouseId}>{chosenWarehouse?.name ?? '已停用的仓'}</option>}
                      {/* 不选（2026-12-12）：明细逐行选；修改已有的单不能分到几个仓 */}
                      {!editing && <option value="lines">不选（在明细里逐行选）</option>}
                    </Select>
                  </Field>
                )}
                {(central || direct) && <CoAcceptorSelect value={form.coAcceptorId} disabled={locked} enabled={type === 'receipt'} onChange={(id) => patch({ coAcceptorId: id })} />}
                {urgent && (
                  <Field label="给哪个部门买的" htmlFor="urgent-dept" hint="验收后进这个部门的小仓">
                    <Select id="urgent-dept" value={form.departmentId ?? ''} disabled={locked} onChange={(e) => patch({ departmentId: Number(e.target.value) || null })} data-testid="urgent-dept">
                      <option value="">选择部门</option>
                      {departments.data?.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                <Field label={urgent ? '经手人' : '收货人'} htmlFor="handler">
                  <Input
                    id="handler"
                    value={form.handler}
                    disabled={locked}
                    onChange={(e) => patch({ handler: e.target.value })}
                    placeholder={urgent ? '实际去买的人' : '默认为当前账号'}
                    className="h-10"
                  />
                </Field>
              </>
            )}

            {type === 'issue' && (
              <>
                <Field label="领料部门" className="sm:col-span-2 lg:col-span-2" hint="领到这个部门的小仓">
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="领料部门">
                    {departments.data?.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        role="radio"
                        aria-checked={form.departmentId === d.id}
                        disabled={locked}
                        onClick={() => patch({ departmentId: d.id })}
                        className={cn(
                          'tap relative h-10 rounded-md border px-3.5 text-[14px] font-semibold transition-colors',
                          form.departmentId === d.id ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink-2 hover:border-ink-3',
                        )}
                      >
                        {d.name}
                      </button>
                    ))}
                  </div>
                </Field>
                <Field label="领料人" htmlFor="handler">
                  <Input id="handler" value={form.handler} disabled={locked} onChange={(e) => patch({ handler: e.target.value })} placeholder="实际来领的人" className="h-10" />
                </Field>
              </>
            )}

            {sourceType && (
              <>
                <SourcePicker type={sourceType} value={form.sourceDocId} disabled={locked || !!editing} onChange={chooseSource} className="sm:col-span-2 lg:col-span-2" />
                {type === 'issue_return' && (
                  <Field label="退回人" htmlFor="handler">
                    <Input id="handler" value={form.handler} disabled={locked} onChange={(e) => patch({ handler: e.target.value })} className="h-10" />
                  </Field>
                )}
              </>
            )}

            {type === 'direct_use' && (
              <>
                <Field label="用途" htmlFor="use-purpose" hint={scope.dept ? undefined : '在经营规则「可调的数值」里改'}>
                  <Select id="use-purpose" value={form.usePurpose} disabled={locked} onChange={(e) => patch({ usePurpose: e.target.value })} className="h-10" data-testid="use-purpose">
                    <option value="">选择用途</option>
                    {session.rules.consumptionPurposes.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </Select>
                </Field>
                {data.staff && (
                  <Field label="经办人" htmlFor="use-handler">
                    <Select
                      id="use-handler"
                      value={form.useHandlerId ?? session.staff.id}
                      disabled={locked}
                      onChange={(e) => patch({ useHandlerId: Number(e.target.value) || null })}
                      className="h-10"
                      data-testid="use-handler"
                    >
                      {data.staff.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
              </>
            )}
            {countLocationsOn && locationOptions.length > 0 && (
              <Field label="盘点库位" className="sm:col-span-2 lg:col-span-4" hint="默认全部；可以只盘一个或几个库位（按物料档案的库位），带出物料只带这几个库位的">
                <CountLocationPicker
                  options={locationOptions}
                  value={countLocations}
                  disabled={locked}
                  onChange={(next) => patch({ countLocations: next })}
                  outside={outsideCount.length}
                  onDropOutside={() => setForm((f) => ({ ...f, lines: f.lines.filter((l) => inCountLocations(materials.get(l.materialId))) }))}
                />
              </Field>
            )}
            <Field
              label={type === 'direct_use' ? (form.usePurpose === '其他' ? '说明' : '说明（选填）') : type === 'damage' ? '报损原因' : type === 'supplier_return' ? '退货原因' : '备注'}
              htmlFor="note"
              className={NOTE_SPAN[type]}
            >
              {type === 'damage' && !locked && <ReasonChips reasons={damageReasons} value={form.note} onPick={(r) => patch({ note: r })} testId="damage-reason-chips" />}
              <Input
                id="note"
                value={form.note}
                disabled={locked}
                onChange={(e) => patch({ note: e.target.value })}
                placeholder={type === 'direct_use' ? '用在哪了' : type === 'damage' ? '例如：搬运摔裂' : type === 'supplier_return' ? '例如：开胶、批次不合格' : '可选'}
                maxLength={200}
                className="h-10"
              />
            </Field>
          </section>

          {urgent && (
            <Notice tone={urgentOver ? 'error' : 'warning'} title={`急采：合计不超过 ¥${((data.urgentCapCents ?? 0) / 100).toFixed(2)}`} icon={<CircleAlert className="size-5" />}>
              没有采购单的临时采购登记成急采：提交后按金额分级审批，批了以后仓库到部门验收、确认后才进部门小仓；之后在「采购 → 急采」里补采购单（提交即确认）。上限是采购规则里急采分级的最高一档{' '}
              <SimRule className="align-middle" />
            </Notice>
          )}
          {type === 'receipt' && pos.length > 0 && (
            <Notice tone="info" title={`按采购单 ${pos.map((p) => p.docNo).join('、')} 收货`}>
              {showPrice ? '照送货单核对每一样的价：一样的直接收，不一样的填实际价，采购确认后才改货款和成本。' : '价格与包装换算以采购单为准（这里不用填价格）；'}
              本次合格实收不能超过未到数量，拒收部分不入库、不计货款。数量可以按实际改，没到的行可以删掉；采购单以外另加的物品{showPrice ? '照票据填价' : '按物料档案的参考价入账'}
              ，不算这张采购单的到货。
              {pos.length > 1 && <> 几张一起验收：提交后按采购单和入库仓库各生成一张收货单，一起生效（有一张不过，整次都不保存）；另加的物品记在同一个仓里排在最前面的那张采购单的收货单上。</>}
              {pos.some((p) => p.lines.some((l) => l.weighed)) && <> 称重的物料按实际称重填，可以比订购数量多出 {data.weighTolerancePct}%，货款按实收重量算。</>}
            </Notice>
          )}
          {/* 8.0.21 供应商门户：供应商的承诺到货日与发货预告 */}
          {type === 'receipt' && pos.map((p) => <DeliveryNoticesHint key={p.id} po={p} />)}
          {type === 'receipt' && pos.map((p) => <ReissueReceiptHint key={p.id} po={p} />)}

          {/* ── 明细 ── */}
          <section className="@container rounded-lg border border-line bg-card shadow-card">
            <div className={cn('flex flex-wrap items-center gap-3 border-b border-line px-5 py-3', fill && 'hidden')}>
              <h2 className="text-[14px] font-bold">明细</h2>
              <span className="num text-[12.5px] text-ink-3">{lineCount} 行</span>
              <div className="flex-1" />
              {type === 'issue' && (
                <UsualChips departmentId={form.departmentId} materials={materials} taken={takenMaterials} disabled={locked} onAdd={(m, qty) => addMaterial(m, { qty: qtyEntryFromMilli(qty, m) })} />
              )}
              {type === 'count' && !locked && (
                <CountFillMenu
                  materials={scope.kind !== 'dept' ? (data.materials ?? []).filter((m) => inCountLocations(m)) : (data.materials ?? []).filter((m) => m.hasMoves && !m.counterUse)}
                  taken={takenMaterials}
                  onAdd={(list) => setForm((f) => ({ ...f, lines: [...f.lines, ...list.map((m) => blankLine(m.id))] }))}
                />
              )}
              {receiptForm && !locked && rows.length > 0 && (
                <BatchShelf
                  listId={shelfListId}
                  total={rows.length}
                  picked={rows.filter((r) => picked.has(r.line.key)).length}
                  onPickAll={(all) => setPicked(all ? new Set(rows.map((r) => r.line.key)) : new Set())}
                  onApply={(shelf) => {
                    setShelf(picked, shelf);
                    setPicked(new Set());
                  }}
                />
              )}
              {type === 'count' && editing && form.lines.some((l) => l.stale) && (
                <Button size="sm" variant="accent" icon={<RotateCw className="size-4" />} onClick={refreshBook}>
                  按最新账面重新核对
                </Button>
              )}
            </div>

            {fill ? (
              <StockFill
                key={data.materials ? 'ready' : 'loading'}
                kind={type}
                dept={scope.kind === 'dept'}
                materials={data.materials}
                locked={locked}
                lines={
                  new Map(
                    rows.map((r) => [
                      r.line.materialId,
                      { qty: r.line.qty, note: r.line.note, error: r.error, after: r.after ?? null, inputRef: (el: HTMLInputElement | null) => void qtyRefs.current.set(r.line.key, el) },
                    ]),
                  )
                }
                onQty={fillQty}
                onNote={(m, note) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.materialId === m.id ? { ...l, note } : l)) }))}
              />
            ) : (
              <LineHeader type={type} priced={urgent} />
            )}

            {!fill && rows.length === 0 && (isReturn ? !form.sourceDocId : true) && (
              <EmptyState
                art="leaf"
                title={isReturn ? (type === 'issue_return' ? '先选择原领料单' : '先选择原收货单') : poReceipt ? '先选择采购单' : '还没有物料'}
                description={
                  isReturn
                    ? '选好原单后，这里会列出可退的物料与数量上限。'
                    : poReceipt
                      ? '收货必须按已确认的采购单；选好采购单后，这里会列出还没到齐的物料，也可以在下方另加物品。'
                      : receiptForm
                        ? '在下方输入名称 / 编号查找，或直接扫条形码：每扫一次加一行，整单一起保存。'
                        : '在下方搜索框输入编码或名称，回车加入；可以连续录入多行。'
                }
                className="py-8"
              />
            )}
            {isReturn && form.sourceDocId && source.isPending && (
              <div className="flex justify-center py-8">
                <Spinner />
              </div>
            )}

            <ul className="divide-y divide-line/70">
              {(fill ? [] : rows).map((r, i) => (
                <LineRow
                  key={r.line.key}
                  type={type}
                  row={r}
                  locked={locked}
                  qtyRef={(el) => qtyRefs.current.set(r.line.key, el)}
                  priced={urgent}
                  showPrice={showPrice}
                  priceHint={priceHints.get(r.line.materialId)}
                  onPatch={(p) => patchLine(r.line.key, p)}
                  onRemove={isReturn ? undefined : () => removeLine(r.line.key)}
                  place={
                    receiptForm
                      ? {
                          index: i + 1,
                          warehouseName: perLine ? whName(lineWh(r.line)!) : (docWarehouse?.name ?? (urgent ? '先选部门' : '总仓')),
                          warehouseId: lineWh(r.line),
                          warehouses: lineWhChoices,
                          onWarehouse: (wh) => setLineWarehouse(r.line.key, wh),
                          poNo: pos.length > 1 && r.line.poLineId !== null ? (poOfLine.get(r.line.poLineId)?.docNo ?? null) : null,
                          extra: pos.length > 0 && r.line.poLineId === null,
                          listId: shelfListId,
                          picked: picked.has(r.line.key),
                          onPick: (on) =>
                            setPicked((cur) => {
                              const next = new Set(cur);
                              if (on) next.add(r.line.key);
                              else next.delete(r.line.key);
                              return next;
                            }),
                        }
                      : undefined
                  }
                />
              ))}
            </ul>

            {receiptForm && (
              <datalist id={shelfListId}>
                {knownShelves.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
            )}
            {receiptForm && !locked && (!poReceipt || !!form.purchaseOrderId) && (
              <div className="border-t border-line px-5 py-3.5">
                <InboundPicker
                  ref={inboundRef}
                  materials={data.materials ?? []}
                  countOf={(id) => form.lines.filter((l) => l.materialId === id).length}
                  canCreate={can('inventory.master')}
                  returnTo={location.pathname + location.search}
                  initialQuery={pendingQuery}
                  onPick={(m, o) => addMaterial(m, { barcode: o.barcode, shelf: defaultShelf(m), ...poLineFor(m) })}
                />
              </div>
            )}
            {!isReturn && !fill && !locked && !receiptForm && (
              <div className="border-t border-line px-5 py-3.5">
                <MaterialPicker
                  ref={pickerRef}
                  materials={data.materials ?? []}
                  taken={takenMaterials}
                  disabledReason={(m) => {
                    // 台面日耗品领到部门即算耗用，部门小仓不登记它的初始库存、耗用、报损、盘点（急采是收货，走上面的物品输入栏，v0.7.13）
                    if (!central && m.counterUse) return '台面日耗品，领到即耗用';
                    if (type === 'opening') return m.hasMoves ? '已有库存记录' : null;
                    if (OUTBOUND.includes(type)) return m.stockMilli <= 0 ? '无库存' : null;
                    return null;
                  }}
                  onPick={(m) => addMaterial(m)}
                  placeholder={type === 'opening' ? '搜索还没有录入初始库存的物料' : '搜索物料：编码 / 名称 / 规格，回车加入'}
                />
              </div>
            )}
          </section>

          {receiptForm && (
            <ReceiptPoCheck
              diffs={poDiffs}
              nameOf={(id) => materials.get(id)?.name ?? '物品'}
              confirmed={poChecked}
              onConfirm={(v) => setPoCheckedKey(v ? poDiffKey : null)}
              onRestore={restorePoLine}
              disabled={locked}
            />
          )}

          {error && (
            <Notice tone="error" title={error.message} icon={<CircleAlert className="size-5" />}>
              {error.code === 'COUNT_STALE' ? '期间有新的收发，账面数已更新。请按新的账面重新核对实盘数后再提交。' : '单据没有生效，内容仍保留在页面上，可修改后再提交。'}
            </Notice>
          )}

          {/* 开领料单会用掉留给别的部门的货（docs/DEPT_ASSETS.md 第 7 节）：写了原因照开，用原来的操作编号 */}
          {takenHolds(error) && (
            <TakeHeldDialog
              holds={takenHolds(error)!}
              busy={false}
              onClose={() => setError(null)}
              onConfirm={(takeHeldReason) => void send({ ...buildBody('submit'), clientKey: form.clientKey, approveNow: needsApproval && approveNow, takeHeldReason })}
            />
          )}
          {phase.kind === 'uncertain' && (
            <Notice
              tone="warning"
              title={phase.reason === 'timeout' ? '服务器长时间没有响应，结果待确认' : phase.reason === 'server' ? '服务器出了点问题，结果待确认' : '网络中断，结果待确认'}
              icon={<CloudOff className="size-5" />}
              action={
                <>
                  <Button size="sm" variant="primary" loading={phase.checking} icon={<Search className="size-4" />} onClick={checkResult}>
                    查回结果
                  </Button>
                  {phase.notFound && (
                    <Button size="sm" variant="secondary" icon={<RotateCw className="size-4" />} onClick={() => void send(phase.body)}>
                      按原内容重新提交
                    </Button>
                  )}
                </>
              }
            >
              {phase.notFound ? '服务器上没有这张单，可以按原内容重新提交（使用同一操作编号，不会重复生效）。' : '单据可能已经生效。请先查回结果，不要重新填写，以免重复记账。'}
            </Notice>
          )}
        </div>
      </div>

      {/* ── 底部操作条 ── */}
      <footer className="shrink-0 border-t border-line bg-card/95 px-5 py-3 backdrop-blur md:px-7">
        <div className="mx-auto flex w-full max-w-[1180px] flex-wrap items-center gap-x-5 gap-y-2.5">
          {/* 起始宽 basis-56：手机宽度放不下时整组换到按钮上面一行，不被按钮挤成一列一个字（2026-12-14） */}
          <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-x-4 gap-y-1">
            {/* 合计货款：急采（要对上限）、看得到入库价格的收货、退供应商 */}
            {(urgent || showPrice || type === 'supplier_return') && (
              <span className="flex items-baseline gap-2">
                <span className="text-[12.5px] font-semibold text-ink-3">{urgent ? '确认货款' : type === 'receipt' ? '入库金额' : '退货扣款'}</span>
                <Money cents={totalAmount} className={cn('text-[20px] font-bold', type === 'receipt' ? 'text-pine' : 'text-clay')} />
              </span>
            )}
            {type === 'count' && (
              <span className="text-[13px] text-ink-2">
                <b className="num">{countDiffs}</b> 项有差异
                {countDiffs > 0 && <span className="ml-1.5 text-ink-3">· 确认前按「{COUNT_REASON_LABELS.pending}」处理，不改库存</span>}
              </span>
            )}
            <span className="flex items-center gap-2 text-[12.5px]">
              {urgent ? (
                <span className="font-semibold text-yuzu-deep">提交后按金额分级审批，批了以后仓库到部门验收、进部门小仓</span>
              ) : needsApproval ? (
                <>
                  <span className="font-semibold text-yuzu-deep">提交后需负责人确认</span>
                  {type !== 'count' && <SimRule />}
                </>
              ) : (
                <span className="font-semibold text-pine">提交即生效，库存立即更新</span>
              )}
            </span>
            {blocking && phase.kind === 'edit' && <span className="text-[12.5px] font-semibold text-clay">{blocking}</span>}
          </div>
          {type === 'count' && scope.kind !== 'dept' && blankCounts.length > 0 && (
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-ink-2">
              <input
                type="checkbox"
                className="size-4 accent-[var(--color-pine)]"
                checked={blankCounts.every((r) => r.same)}
                disabled={locked}
                onChange={(e) => setSameIds(new Set(e.target.checked ? blankCounts.map((r) => r.line.materialId) : []))}
                data-testid="count-blank-same"
              />
              没填的 {blankCounts.length} 项都点过，和账面一样
            </label>
          )}
          {needsApproval && canApprove && (
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-ink-2">
              <input type="checkbox" className="size-4 accent-[var(--color-pine)]" checked={approveNow} disabled={locked} onChange={(e) => setApproveNow(e.target.checked)} />
              同时以负责人身份确认
            </label>
          )}
          {(type === 'count' || editing || type === 'opening') && (
            <Button
              variant="secondary"
              // 照片还在上传时不能存（Codex 审查 b0dc8e4）：照片传完才进表单，这时存会漏掉它们
              disabled={locked || noLines || !!headerError || photoUploading}
              loading={phase.kind === 'submitting'}
              onClick={() => submit('save')}
            >
              存草稿
            </Button>
          )}
          <Button variant="primary" size="lg" disabled={locked || !!blocking} loading={phase.kind === 'submitting'} icon={<CircleCheck className="size-[18px]" />} onClick={() => submit('submit')}>
            {urgent ? '提交急采' : needsApproval ? (approveNow ? '提交并确认' : '提交确认') : `确认${meta.verb}`}
          </Button>
        </div>
      </footer>
    </>
  );
}

// ───────────────────────── 明细行 ─────────────────────────

type Resolved = ReturnType<typeof resolveQty>;
interface Row {
  line: LineDraft;
  m: Material | undefined;
  qty?: Resolved;
  error: string | null;
  ready: boolean;
  after?: number | null;
  amount?: number | null;
  rejected?: number | null;
  gap?: number | null;
  maxReturn?: number | null;
  book?: number | null;
  diff?: number | null;
  /** 盘点大差异（v0.7.30） */
  big?: boolean;
  /** 没填、勾了「和账面一样」的（总仓盘点） */
  same?: boolean;
  accepted?: Resolved | null;
  delivered?: Resolved | null;
  price?: number | null;
  srcLine?: InvDoc['lines'][number];
  poLine?: PoLine;
}

/** 各类单据的列布局（容器足够宽时一行展示，平板上自动折行） */
const GRID: Record<InvDocType, string> = {
  opening: '@3xl:grid-cols-[minmax(0,1fr)_200px_minmax(0,0.6fr)_40px]',
  issue: '@3xl:grid-cols-[minmax(0,1fr)_110px_200px_110px_minmax(0,0.5fr)_40px]',
  direct_use: '@3xl:grid-cols-[minmax(0,1fr)_110px_200px_110px_minmax(0,0.5fr)_40px]',
  damage: '@3xl:grid-cols-[minmax(0,1fr)_110px_200px_110px_minmax(0,0.5fr)_40px]',
  issue_return: '@3xl:grid-cols-[minmax(0,1fr)_120px_200px_110px_minmax(0,0.5fr)_40px]',
  supplier_return: '@3xl:grid-cols-[minmax(0,1fr)_120px_200px_110px_110px_40px]',
  count: '@3xl:grid-cols-[minmax(0,1fr)_120px_200px_130px_minmax(0,0.5fr)_40px]',
  // 收货列多：容器足够宽（≥1024px）才排成一行，平板上分两行并显示字段名。价格在明细下面单独一行核对（docs/DEPT_ASSETS.md 第 6 节），没有单价、金额两列
  receipt: '@lg:grid-cols-3 @5xl:grid-cols-[minmax(0,1fr)_190px_190px_170px_40px]',
  transfer_out: '@3xl:grid-cols-[minmax(0,1fr)_200px_minmax(0,0.6fr)_40px]',
  transfer_in: '@3xl:grid-cols-[minmax(0,1fr)_200px_minmax(0,0.6fr)_40px]',
};

/** 急采（采购登记）的收货明细带单价、金额两列 */
const RECEIPT_PRICED_GRID = '@lg:grid-cols-3 @5xl:grid-cols-[minmax(0,1fr)_170px_170px_130px_140px_100px_40px]';
const RECEIPT_PRICED_HEADERS = ['物料', '送达数量', '合格实收', '拒收', '单价', '金额', ''];
const gridOf = (type: InvDocType, priced?: boolean) => (type === 'receipt' && priced ? RECEIPT_PRICED_GRID : GRID[type]);

const HEADERS: Record<InvDocType, string[]> = {
  opening: ['物料', '初始库存数量', '备注', ''],
  issue: ['物料', '总仓库存', '领料数量', '领料后', '备注', ''],
  direct_use: ['物料', '当前库存', '耗用数量', '耗用后', '备注', ''],
  damage: ['物料', '当前库存', '报损数量', '报损后', '备注', ''],
  issue_return: ['物料（原领料）', '可退', '退回数量', '退回后总仓', '备注', ''],
  supplier_return: ['物料（原收货）', '可退', '退货数量', '退货后库存', '扣款', ''],
  count: ['物料', '账面数', '实盘数', '差异', '备注', ''],
  receipt: ['物料', '送达数量', '合格实收', '拒收', ''],
  transfer_out: ['物料', '调出数量', '备注', ''],
  transfer_in: ['物料', '调入数量', '备注', ''],
};

function LineHeader({ type, priced }: { type: InvDocType; priced?: boolean }) {
  return (
    <div className={cn('hidden gap-3 border-b border-line bg-paper-2/60 px-5 py-2 text-[12px] font-bold text-ink-3', type === 'receipt' ? '@5xl:grid' : '@3xl:grid', gridOf(type, priced))}>
      {(type === 'receipt' && priced ? RECEIPT_PRICED_HEADERS : HEADERS[type]).map((h, i) => (
        <span key={i} className={cn(i > 0 && h && !['备注'].includes(h) && 'text-right')}>
          {h}
        </span>
      ))}
    </div>
  );
}

function MaterialCell({ m, sub, type }: { m: Material; sub?: ReactNode; type?: InvDocType }) {
  return (
    <div className="min-w-0">
      <p className="line-clamp-2 text-[14px] leading-snug font-bold" title={m.name}>
        {m.name}
        {m.counterUse && (type === 'issue' || type === 'receipt') && (
          <Badge tone="lake" className="ml-1.5 align-middle">
            领到即耗用
          </Badge>
        )}
        {m.weighed && (type === 'receipt' || type === 'count') && (
          <Badge tone="lake" className="ml-1.5 align-middle">
            称重
          </Badge>
        )}
      </p>
      <p className="truncate text-[12px] text-ink-3">
        <span className="num font-semibold">{m.code}</span>
        {m.specification && <> · {m.specification}</>}
      </p>
      {sub && <p className="text-[12px] text-ink-3">{sub}</p>}
    </div>
  );
}

function Cell({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 items-baseline justify-between gap-2 @3xl:block @3xl:text-right', className)}>
      <span className="text-[12px] font-semibold text-ink-3 @3xl:hidden">{label}</span>
      {children}
    </div>
  );
}

function LineRow({
  type,
  row,
  locked,
  priced,
  showPrice,
  priceHint,
  qtyRef,
  onPatch,
  onRemove,
  place,
}: {
  type: InvDocType;
  row: Row;
  locked: boolean;
  /** 收货明细带不带单价、金额两列（只有急采带） */
  priced?: boolean;
  /** 收货明细下面带一行入库价格（看得到入库价格的人） */
  showPrice?: boolean;
  priceHint?: ReceiptPriceHint;
  qtyRef: (el: HTMLInputElement | null) => void;
  onPatch: (p: Partial<LineDraft>) => void;
  onRemove?: () => void;
  /** 收货：第几行、仓库与货架（2026-12-07 P02） */
  place?: Place;
}) {
  const { line, m } = row;
  if (!m) return <li className="px-5 py-3 text-[13px] text-clay">物料不存在（可能已删除档案）</li>;
  const qtyLabel = QTY_LABEL[type] ?? '数量';
  const remove = onRemove && (
    <IconButton label="删除这一行" onClick={onRemove} disabled={locked} className="justify-self-end text-ink-3 hover:text-clay">
      <Trash2 className="size-4" />
    </IconButton>
  );
  const note = <Input value={line.note} onChange={(e) => onPatch({ note: e.target.value })} disabled={locked} placeholder="备注" aria-label="行备注" maxLength={100} className="h-10 text-[13px]" />;

  return (
    <li className={cn('grid grid-cols-1 items-start gap-x-3 gap-y-2 px-5 py-3', type !== 'receipt' && '@lg:grid-cols-2', gridOf(type, priced), row.error && line.qty.text && 'bg-clay-soft/25')}>
      {type === 'receipt' ? (
        <ReceiptCells row={row} locked={locked} priced={!!priced} showPrice={!!showPrice} priceHint={priceHint} qtyRef={qtyRef} onPatch={onPatch} remove={remove} place={place} />
      ) : (
        <>
          <div className="flex items-start justify-between gap-2 @lg:col-span-2 @3xl:col-span-1">
            <MaterialCell
              m={m}
              type={type}
              sub={
                row.srcLine && (
                  <>
                    原{type === 'issue_return' ? '领' : '收'} <Qty milli={row.srcLine.qtyMilli} unit={row.srcLine.inventoryUnit} />
                    {row.srcLine.returnedMilli > 0 && (
                      <>
                        {' '}
                        · 已退 <Qty milli={row.srcLine.returnedMilli} unit={row.srcLine.inventoryUnit} />
                      </>
                    )}
                    {type === 'supplier_return' && (
                      <>
                        {' '}
                        · 现库存 <Qty milli={m.stockMilli} unit={m.inventoryUnit} />
                      </>
                    )}
                  </>
                )
              }
            />
            <span className="@3xl:hidden">{remove}</span>
          </div>

          {type === 'count' ? (
            <Cell label="账面数">
              <Qty milli={row.book ?? 0} unit={m.inventoryUnit} className="text-[14px] font-semibold text-ink-2 @3xl:pt-2.5" />
            </Cell>
          ) : type === 'opening' ? null : row.maxReturn !== undefined && row.maxReturn !== null ? (
            <Cell label="可退">
              <Qty milli={Math.max(0, row.maxReturn)} unit={m.inventoryUnit} className="text-[14px] font-semibold text-ink-2 @3xl:pt-2.5" />
            </Cell>
          ) : (
            <Cell label="当前库存">
              <Qty milli={m.stockMilli} unit={m.inventoryUnit} className={cn('text-[14px] font-semibold @3xl:pt-2.5', m.isLow ? 'text-clay' : 'text-ink-2')} />
            </Cell>
          )}

          <QtyInput
            label={type === 'count' ? '实盘数' : qtyLabel}
            material={m}
            value={line.qty}
            onChange={(v) => onPatch({ qty: v })}
            inputRef={qtyRef}
            allowPack={type !== 'count'}
            invalid={!!row.error && !!line.qty.text}
          />

          {type === 'count' ? (
            <Cell label="差异">
              <span className="@3xl:pt-2 @3xl:block">
                {row.diff === null || row.diff === undefined ? (
                  <span className="text-ink-4">—</span>
                ) : row.diff === 0 ? (
                  <span className="text-[13px] font-semibold text-pine">无差异</span>
                ) : (
                  <span className="inline-flex flex-col items-end">
                    <Qty milli={row.diff} unit={m.inventoryUnit} signed className={cn('text-[15px] font-bold', row.diff < 0 ? 'text-clay' : 'text-lake')} />
                    <span className="text-[12px] font-semibold text-yuzu-deep">{COUNT_REASON_LABELS.pending}</span>
                  </span>
                )}
              </span>
            </Cell>
          ) : type === 'opening' ? null : (
            <Cell label={HEADERS[type][3]!}>
              {row.after === null || row.after === undefined ? (
                <span className="text-ink-4 @3xl:block @3xl:pt-2.5">—</span>
              ) : (
                <Qty milli={row.after} unit={m.inventoryUnit} className={cn('text-[14px] font-bold @3xl:pt-2.5', row.after < 0 ? 'text-clay' : 'text-ink')} />
              )}
            </Cell>
          )}

          {type === 'supplier_return' ? (
            <Cell label="扣款">{row.amount != null ? <Money cents={row.amount} className="text-[14px] font-bold text-clay @3xl:pt-2.5" /> : <span className="text-ink-4">—</span>}</Cell>
          ) : (
            note
          )}
          <span className="hidden @3xl:block">{remove}</span>
          {row.error && line.qty.text && <p className="text-[12px] font-semibold text-clay @lg:col-span-2 @3xl:col-span-full">{row.error}</p>}
          {type === 'count' && line.stale && <p className="text-[12px] font-semibold text-clay @3xl:col-span-full">盘点后这项物料又有收发，需要按最新账面重新核对</p>}
          {type === 'count' && row.diff !== null && row.diff !== undefined && row.diff !== 0 && (
            <div className="flex flex-wrap items-center gap-2 @lg:col-span-2 @3xl:col-span-full" data-testid={`count-reason-${m.id}`}>
              <span className={cn('text-[12.5px] font-semibold', row.big ? 'text-clay' : 'text-ink-3')}>{row.big ? '大差异，必须写原因' : '差异原因（选填）'}</span>
              <Select
                fullWidth={false}
                value={line.diffReason ?? ''}
                onChange={(e) => onPatch({ diffReason: e.target.value as CountReason | '' })}
                disabled={locked}
                className="h-8 text-[12.5px]"
                aria-label={`${m.name}差异原因`}
              >
                <option value="">原因类别</option>
                {COUNT_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {COUNT_REASON_LABELS[r]}
                  </option>
                ))}
              </Select>
              <Input
                value={line.diffNote ?? ''}
                onChange={(e) => onPatch({ diffNote: e.target.value })}
                disabled={locked}
                maxLength={100}
                placeholder={row.big ? '说明（至少 2 个字）' : '说明（选填）'}
                className="h-8 min-w-0 flex-1 text-[12.5px]"
                aria-label={`${m.name}差异说明`}
              />
            </div>
          )}
        </>
      )}
    </li>
  );
}

/** 收货行的存放位置（2026-12-07 库存入库优化 P02、P03，docs/INBOUND.md 第 2 节） */
interface Place {
  /** 第几行（整单核对不过时按行号提示） */
  index: number;
  warehouseName: string;
  /** 这一行进的仓（2026-12-12）；warehouses 不空时可以逐行选，选了交 onWarehouse */
  warehouseId?: number | null;
  warehouses?: { id: number; name: string }[];
  onWarehouse?: (warehouseId: number) => void;
  /** 几张采购单一起收时，这一行是哪张采购单的 */
  poNo?: string | null;
  /** 关联了采购单、这一行是采购单以外另加的 */
  extra?: boolean;
  /** 货架位置输入时的提示列表（datalist 的 id）：这个仓入库时填过的位置、物料档案的库位 */
  listId: string;
  picked: boolean;
  onPick: (on: boolean) => void;
}

/** 表头的「批量填货架」：勾选几行后一起填同一个位置；也可以每行单独填 */
function BatchShelf({ listId, total, picked, onPickAll, onApply }: { listId: string; total: number; picked: number; onPickAll: (all: boolean) => void; onApply: (shelf: string) => void }) {
  const [text, setText] = useState('');
  const apply = () => {
    if (!text.trim() || picked === 0) return;
    onApply(text.trim());
    setText('');
  };
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="batch-shelf">
      <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px] font-semibold text-ink-2">
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-pine)]"
          checked={picked > 0 && picked === total}
          ref={(el) => {
            if (el) el.indeterminate = picked > 0 && picked < total;
          }}
          onChange={(e) => onPickAll(e.target.checked)}
          aria-label="全选明细行"
        />
        {picked > 0 ? `已选 ${picked} 行` : '全选'}
      </label>
      <Input
        fullWidth={false}
        value={text}
        list={listId}
        maxLength={SHELF_MAX}
        disabled={picked === 0}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            apply();
          }
        }}
        placeholder={picked === 0 ? '先勾选行，再批量填货架' : '货架位置，如 J-1'}
        className="h-9 w-48 text-[13px]"
        aria-label="给选中的行填货架位置"
        data-testid="batch-shelf-input"
      />
      <Button size="sm" variant="secondary" disabled={picked === 0 || !text.trim()} onClick={apply} data-testid="batch-shelf-apply">
        填入选中的行
      </Button>
    </div>
  );
}

function ReceiptCells({
  row,
  locked,
  priced,
  showPrice,
  priceHint,
  qtyRef,
  onPatch,
  remove,
  place,
}: {
  row: Row;
  locked: boolean;
  /** 带单价、金额两格（只有急采） */
  priced: boolean;
  showPrice: boolean;
  priceHint?: ReceiptPriceHint;
  qtyRef: (el: HTMLInputElement | null) => void;
  onPatch: (p: Partial<LineDraft>) => void;
  remove: ReactNode;
  place?: Place;
}) {
  const { line, m } = row;
  if (!m) return null;
  const caption = (text: string) => <span className="mb-1 block text-[12px] font-semibold text-ink-3 @5xl:hidden">{text}</span>;
  // 计量方式与点数单位（2026-12-13）：数量框的两档单位跟着走
  const mi = receiptMeasureInfo(m, line);
  const tier = receiptUnitTier(m, mi);
  // 换了点数单位：按原来的大单位填的数不能当成新单位的数，清掉重填（与数量框换单位先问一句是同一个顾虑，8.2.32 R9）
  const clearPack = (q: QtyEntry): QtyEntry => (q.unit === 'pack' && q.text.trim() ? { text: '', unit: 'pack' } : q);
  const pickMeasure = (k: ReceiptMeasure) => {
    if (k === mi.measure) return;
    const nextNeedsUnit = k === 'custom' || (k === 'weight' && !mi.weightNative);
    const tierChanges = mi.needsUnit || nextNeedsUnit;
    const clear = (q: QtyEntry): QtyEntry => (tierChanges ? clearPack(q) : q);
    onPatch({
      measure: k,
      measureUnit: nextNeedsUnit && k === 'weight' ? WEIGHT_UNIT_CHOICES[0] : '',
      measureFactor: '',
      delivered: clear(line.delivered),
      accepted: clear(line.accepted),
      ...(tierChanges ? { acceptedTouched: false } : {}),
    });
  };
  return (
    <>
      {place && (
        <div className="flex flex-wrap items-center gap-2 @lg:col-span-3 @5xl:col-span-full" data-testid="receipt-place">
          <label className="flex cursor-pointer items-center gap-1.5 text-[12px] font-bold text-ink-3">
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-pine)]"
              checked={place.picked}
              disabled={locked}
              onChange={(e) => place.onPick(e.target.checked)}
              aria-label={`选中第 ${place.index} 行`}
            />
            第 {place.index} 行
          </label>
          <span className="text-[12px] font-semibold text-ink-3">入库位置</span>
          {/* 仓库（IB4、IB14）：表头「入库仓库」选了的每行都进它；这里换了某一行，表头改成「不选」、逐行选（2026-12-12）；急采与修改已有的单只显示 */}
          {place.warehouses ? (
            <Select
              fullWidth={false}
              value={place.warehouseId ?? ''}
              disabled={locked}
              onChange={(e) => place.onWarehouse?.(Number(e.target.value))}
              className="h-9 w-32 text-[13px]"
              aria-label={`第 ${place.index} 行入库仓库`}
              data-testid="receipt-warehouse"
            >
              {place.warehouseId != null && !place.warehouses.some((w) => w.id === place.warehouseId) && <option value={place.warehouseId}>{place.warehouseName}</option>}
              {place.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          ) : (
            <Select fullWidth={false} value="0" disabled className="h-9 w-32 text-[13px]" aria-label="仓库" data-testid="receipt-warehouse">
              <option value="0">{place.warehouseName}</option>
            </Select>
          )}
          <Input
            fullWidth={false}
            value={line.shelf ?? ''}
            list={place.listId}
            maxLength={SHELF_MAX}
            disabled={locked}
            onChange={(e) => onPatch({ shelf: e.target.value })}
            placeholder="货架位置（选填），如 J-1、冷库二层"
            className="h-9 w-56 text-[13px]"
            aria-label="货架位置"
            data-testid="receipt-shelf"
          />
          {line.barcode && (
            <span className="text-[12px] text-ink-3">
              扫码 <span className="num">{line.barcode}</span>
            </span>
          )}
          {place.poNo && (
            <span className="text-[12px] font-semibold text-lake">
              采购单 <span className="num">{place.poNo}</span>
            </span>
          )}
          {place.extra && (
            <Badge tone="yuzu" className="h-6">
              采购单以外另加
            </Badge>
          )}
        </div>
      )}
      <div className="flex items-start justify-between gap-2 @lg:col-span-3 @5xl:col-span-1">
        <MaterialCell
          m={m}
          type="receipt"
          sub={
            <>
              {row.poLine && (
                <span className="block font-semibold text-lake">
                  订 <Qty milli={row.poLine.baseQtyMilli} unit={row.poLine.inventoryUnit} />
                  {row.poLine.stoppedMilli > 0 && (
                    <>
                      {' '}
                      · 已终止 <Qty milli={row.poLine.stoppedMilli} unit={row.poLine.inventoryUnit} />
                    </>
                  )}{' '}
                  · 已收 <Qty milli={row.poLine.receivedMilli} unit={row.poLine.inventoryUnit} /> ·{' '}
                  {row.poLine.receivedMilli > poLineDue(row.poLine) ? (
                    <>
                      称重多到 <Qty milli={row.poLine.receivedMilli - poLineDue(row.poLine)} unit={row.poLine.inventoryUnit} />
                    </>
                  ) : (
                    <>
                      未到 <Qty milli={poLineDue(row.poLine) - row.poLine.receivedMilli} unit={row.poLine.inventoryUnit} />
                    </>
                  )}
                </span>
              )}
              {/* 按单收货（v0.7.8）：采购单行的规格与图片，库管核对实物 */}
              {row.poLine?.spec && <span className="block font-semibold text-ink-2">规格：{row.poLine.spec}</span>}
              {row.poLine && row.poLine.images.length > 0 && <ImageThumbs images={row.poLine.images} size={36} className="my-1" />}
              现库存 <Qty milli={m.stockMilli} unit={m.inventoryUnit} />
              {row.after != null && (
                <>
                  {' '}
                  → 入库后 <Qty milli={row.after} unit={m.inventoryUnit} className="font-semibold text-pine" />
                </>
              )}
            </>
          }
        />
        <span className="@5xl:hidden">{remove}</span>
      </div>
      <div className="min-w-0">
        {caption('送达数量')}
        <QtyInput label="送达数量" material={tier} value={line.delivered} inputRef={qtyRef} onChange={(v) => onPatch(line.acceptedTouched ? { delivered: v } : { delivered: v, accepted: v })} />
      </div>
      <div className="min-w-0">
        {caption('合格实收')}
        <QtyInput label="合格实收" material={tier} value={line.acceptedTouched ? line.accepted : line.delivered} onChange={(v) => onPatch({ accepted: v, acceptedTouched: true })} />
      </div>
      <div className="min-w-0">
        {caption('拒收')}
        {row.gap ? (
          <>
            {/* 待判 / 待检（8.2.6，Q10）：还没判定合格与否、暂不入库的，与拒收、待补分开记 */}
            <Input
              value={line.hold ?? ''}
              disabled={locked}
              inputMode="decimal"
              onChange={(e) => onPatch({ hold: e.target.value })}
              placeholder={`其中待判 / 待检（${m.inventoryUnit}，选填）`}
              aria-label="其中待判、待检的数量"
              className="mb-1 h-9 text-[13px]"
              data-testid="receipt-hold"
            />
            {row.rejected ? (
              <>
                <Qty milli={row.rejected} unit={m.inventoryUnit} className="block text-right text-[14px] font-bold text-clay @5xl:pt-1" />
                <ReasonChips reasons={RECEIPT_REJECT_REASONS} value={line.rejectReason} onPick={(r) => onPatch({ rejectReason: r })} disabled={locked} testId="receipt-reject-chips" />
                <Input
                  value={line.rejectReason}
                  disabled={locked}
                  onChange={(e) => onPatch({ rejectReason: e.target.value })}
                  placeholder="拒收原因"
                  aria-label="拒收原因"
                  maxLength={100}
                  invalid={!line.rejectReason.trim()}
                  className="mt-1 h-9 text-[13px]"
                />
                <Input
                  value={line.redeliver}
                  disabled={locked}
                  inputMode="decimal"
                  onChange={(e) => onPatch({ redeliver: e.target.value })}
                  placeholder={`其中待补（${m.inventoryUnit}，选填）`}
                  aria-label="其中供应商待补的数量"
                  className="mt-1 h-9 text-[13px]"
                  data-testid="receipt-redeliver"
                />
              </>
            ) : (
              <span className="block text-ink-4 @5xl:text-right">都待判，无拒收</span>
            )}
          </>
        ) : (
          <span className="block text-ink-4 @5xl:pt-2.5 @5xl:text-right">无</span>
        )}
      </div>
      {/* 单价、金额两格只有急采（采购登记）有；别的收货在下面单独一行核对 */}
      {priced && (
        <>
          <div className="min-w-0">
            {caption(`单价（元/${m.purchaseUnit}）`)}
            <MoneyInput value={line.price} disabled={locked} onChange={(e) => onPatch({ price: e.target.value })} aria-label={`单价（元/${m.purchaseUnit}）`} className="h-10 text-right" />
            <p className="mt-1 hidden text-right text-[12px] text-ink-3 @5xl:block">元 / {m.purchaseUnit}</p>
          </div>
          <div className="min-w-0 @5xl:text-right">
            {caption('金额')}
            {row.amount != null ? <Money cents={row.amount} className="text-[15px] font-bold text-pine @5xl:pt-2" /> : <span className="text-ink-4 @5xl:block @5xl:pt-2.5">—</span>}
          </div>
        </>
      )}
      <span className="hidden justify-self-end @5xl:block">{remove}</span>
      {showPrice && (
        <ReceiptPriceRow
          purchaseUnit={row.poLine?.purchaseUnit ?? m.purchaseUnit}
          poPriceCents={row.poLine ? row.poLine.priceCents : undefined}
          mode={line.priceMode ?? 'same'}
          price={line.price}
          priceCents={row.price ?? null}
          amountCents={row.amount ?? null}
          hint={priceHint}
          locked={locked}
          onChange={onPatch}
        />
      )}
      {/* 有效期（8.3.12 FR-01）：每行都能填；管效期的物料必填，其余选填 */}
      {/* 计量方式（8.3.13 FR-02；店主 2026-12-13 加自定义单位）：按台 / 件数（整数）、按重量、自定义单位，同一条不混用 */}
      <div className="flex flex-wrap items-center gap-2 @lg:col-span-3 @5xl:col-span-full" data-testid="receipt-measure">
        <span className="text-[12px] font-semibold text-ink-3">怎么点数</span>
        {RECEIPT_MEASURES.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={mi.measure === k}
            disabled={locked}
            onClick={() => pickMeasure(k)}
            className={cn('tap relative h-8 rounded-full px-3 text-[12.5px] font-semibold', mi.measure === k ? 'bg-ink text-paper' : 'border border-line-strong bg-card text-ink-2')}
            data-testid={`receipt-measure-${k}`}
          >
            {k === 'count' || (k === 'weight' && mi.weightNative) ? receiptMeasureText(k, m.inventoryUnit) : RECEIPT_MEASURE_LABELS[k]}
          </button>
        ))}
        {mi.needsUnit && (
          <span className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-2" data-testid="receipt-measure-unit">
            <span className="font-semibold">1</span>
            {mi.measure === 'weight' ? (
              <Select
                fullWidth={false}
                value={line.measureUnit ?? ''}
                disabled={locked}
                onChange={(e) =>
                  // 选回库存单位本身（不换算）：数量框换回物料档案的两档单位，按原来的重量单位填的数清掉重填
                  e.target.value
                    ? onPatch({ measureUnit: e.target.value })
                    : onPatch({ measureUnit: '', measureFactor: '', delivered: clearPack(line.delivered), accepted: clearPack(line.accepted), acceptedTouched: false })
                }
                className={cn('h-9 text-[13px]', mi.weightNative ? 'w-32' : 'w-20')}
                aria-label="重量单位"
                data-testid="receipt-measure-unit-name"
              >
                {mi.weightNative && <option value="">{m.inventoryUnit}（不换算）</option>}
                {line.measureUnit && !(WEIGHT_UNIT_CHOICES as readonly string[]).includes(line.measureUnit) && <option value={line.measureUnit}>{line.measureUnit}</option>}
                {WEIGHT_UNIT_CHOICES.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                fullWidth={false}
                value={line.measureUnit ?? ''}
                disabled={locked}
                maxLength={MEASURE_UNIT_MAX}
                onChange={(e) => onPatch({ measureUnit: e.target.value })}
                placeholder="单位，如 包"
                className="h-9 w-28 text-[13px]"
                aria-label="自定义单位的名称"
                data-testid="receipt-measure-unit-name"
              />
            )}
            <span>=</span>
            <Input
              fullWidth={false}
              value={line.measureFactor ?? ''}
              disabled={locked}
              inputMode="decimal"
              onChange={(e) => onPatch({ measureFactor: e.target.value })}
              placeholder="多少"
              className="h-9 w-24 text-right text-[13px]"
              aria-label={`1 个单位折合多少${m.inventoryUnit}`}
              data-testid="receipt-measure-factor"
            />
            <span className="font-semibold">{m.inventoryUnit}</span>
            <span className="text-[12px] text-ink-3">
              {mi.unit && mi.factorMilli
                ? `数量按「${mi.unit}」填，入库按 ${conversionText(mi.unit, mi.factorMilli, m.inventoryUnit)} 折成${m.inventoryUnit}`
                : `填好单位和换算，再按这个单位填数量；库存仍按${m.inventoryUnit}记`}
            </span>
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 @lg:col-span-3 @5xl:col-span-full" data-testid="receipt-expiry">
        <span className="text-[12px] font-semibold text-ink-3">{m.expiryTracked ? '效期（必填）' : '有效期（选填）'}</span>
        <Input
          fullWidth={false}
          value={line.batchNo ?? ''}
          disabled={locked}
          onChange={(e) => onPatch({ batchNo: e.target.value })}
          placeholder="批号（选填）"
          maxLength={40}
          className="h-9 w-36 text-[13px]"
          aria-label="批号"
        />
        <label className="flex items-center gap-1 text-[12px] text-ink-3">
          生产日期
          <Input
            fullWidth={false}
            type="date"
            value={line.producedOn ?? ''}
            disabled={locked}
            onChange={(e) => onPatch({ producedOn: e.target.value })}
            className="h-9 w-36 text-[13px]"
            aria-label="生产日期"
          />
        </label>
        <label className="flex items-center gap-1 text-[12px] text-ink-3">
          {m.expiryTracked ? '到期日' : '有效期至'}
          <Input
            fullWidth={false}
            type="date"
            value={line.expiresOn ?? ''}
            disabled={locked}
            onChange={(e) => onPatch({ expiresOn: e.target.value })}
            className="h-9 w-36 text-[13px]"
            aria-label="到期日"
            data-testid="receipt-expires-on"
          />
        </label>
        {m.shelfLifeDays && <span className="text-[12px] text-ink-3">保质期 {m.shelfLifeDays} 天（只填生产日期的按它算）</span>}
      </div>
      {row.error && (line.delivered.text || line.price || mi.needsUnit) && <p className="text-[12px] font-semibold text-clay @lg:col-span-3 @5xl:col-span-full">{row.error}</p>}
    </>
  );
}

// ───────────────────────── 辅助选择 ─────────────────────────

function SourcePicker({
  type,
  value,
  onChange,
  disabled,
  className,
}: {
  type: 'issue' | 'receipt';
  value: number | null;
  onChange: (id: number | null) => void;
  disabled?: boolean;
  className?: string;
}) {
  const docs = useInvDocs({ type, status: 'confirmed' });
  const [q, setQ] = useState('');
  const list = (docs.data ?? []).filter((d: InvDocSummary) => !d.priceFix && (!q || `${d.docNo} ${d.partyName ?? ''} ${d.summary}`.includes(q.trim())));
  return (
    <Field label={type === 'issue' ? '原领料单' : '原收货单'} className={className} hint={value ? undefined : '只列出已生效的单据'}>
      <div className="flex gap-2">
        <Input
          fullWidth={false}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="单号 / 部门 / 物料"
          aria-label="搜索原单"
          disabled={disabled}
          className="h-10 w-40 shrink-0 text-[13px]"
        />
        <Select value={value ?? ''} onChange={(e) => onChange(Number(e.target.value) || null)} disabled={disabled} aria-label="选择原单" className="min-w-0 flex-1">
          <option value="">{docs.isPending ? '加载中…' : `选择（${list.length}）`}</option>
          {list.map((d) => (
            <option key={d.id} value={d.id}>
              {d.docNo} · {d.docDate.slice(5)} · {d.partyName ?? ''} · {d.summary}
            </option>
          ))}
        </Select>
      </div>
    </Field>
  );
}

function UsualChips({
  departmentId,
  materials,
  taken,
  onAdd,
  disabled,
}: {
  departmentId: number | null;
  materials: Map<number, Material>;
  taken: Set<number>;
  onAdd: (m: Material, qty: number) => void;
  disabled?: boolean;
}) {
  const usual = useUsual(departmentId);
  const items = (usual.data ?? []).map((u) => ({ ...u, m: materials.get(u.materialId) })).filter((u) => u.m && !taken.has(u.materialId));
  if (!departmentId || items.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="text-[12px] font-semibold text-ink-3">常用</span>
      {items.slice(0, 6).map((u) => (
        <button
          key={u.materialId}
          type="button"
          disabled={disabled}
          onClick={() => onAdd(u.m!, u.lastQtyMilli)}
          title={`上次领料 ${formatQty(u.lastQtyMilli)} ${u.m!.inventoryUnit}，点击按上次数量加入`}
          className="tap relative flex h-7 items-center gap-1 rounded-full border border-line-strong bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-pine hover:text-pine"
        >
          <ListPlus className="size-3.5" />
          {u.m!.name}
          <Qty milli={u.lastQtyMilli} unit={u.m!.inventoryUnit} className="text-ink-3" />
        </button>
      ))}
    </div>
  );
}

/** 盘点库位（2026-12-09 需求 8）：「全部」或点选几个库位（多选）；空字符串是没填库位的物料 */
function CountLocationPicker({
  options,
  value,
  disabled,
  onChange,
  outside,
  onDropOutside,
}: {
  options: string[];
  value: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
  outside: number;
  onDropOutside: () => void;
}) {
  const chip = (on: boolean) =>
    cn('tap relative h-8 rounded-full border px-3 text-[13px] font-semibold transition-colors', on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink-2 hover:border-ink-3');
  const toggle = (loc: string) => onChange(value.includes(loc) ? value.filter((v) => v !== loc) : [...value, loc].sort());
  return (
    <div className="space-y-2" data-testid="count-locations">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="盘点库位">
        <button type="button" aria-pressed={value.length === 0} disabled={disabled} onClick={() => onChange([])} className={chip(value.length === 0)} data-testid="count-location-all">
          全部库位
        </button>
        {options.map((loc) => (
          <button
            key={loc || '__none__'}
            type="button"
            aria-pressed={value.includes(loc)}
            disabled={disabled}
            onClick={() => toggle(loc)}
            className={chip(value.includes(loc))}
            data-testid={`count-location-${loc || 'none'}`}
          >
            {loc || '没填库位'}
          </button>
        ))}
      </div>
      {outside > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-clay">
          已经加进来的有 {outside} 行不在选的库位里
          <Button size="sm" variant="secondary" disabled={disabled} onClick={onDropOutside} data-testid="count-location-drop">
            去掉这 {outside} 行
          </Button>
        </p>
      )}
    </div>
  );
}

function CountFillMenu({ materials, taken, onAdd }: { materials: Material[]; taken: Set<number>; onAdd: (list: Material[]) => void }) {
  const tracked = materials.filter((m) => m.tracked && m.active && !taken.has(m.id));
  const categories = [...new Set(tracked.map((m) => m.category || '未分类'))];
  if (tracked.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[12px] font-semibold text-ink-3">带出物料</span>
      <button type="button" onClick={() => onAdd(tracked)} className="tap relative h-7 rounded-full bg-pine px-3 text-[12.5px] font-bold text-paper hover:bg-pine-hover">
        全部 {tracked.length}
      </button>
      {categories.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => onAdd(tracked.filter((m) => (m.category || '未分类') === c))}
          className="tap relative h-7 rounded-full border border-line-strong bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-pine hover:text-pine"
        >
          {c}
        </button>
      ))}
    </div>
  );
}

// ───────────────────────── 完成 ─────────────────────────

function DoneView({ scope, type, doc, docs, replayed, onAgain }: { scope: FormScope; type: InvDocType; doc: InvDoc; docs?: InvDoc[]; replayed: boolean; onAgain: () => void }) {
  const navigate = useNavigate();
  const meta = doc.urgent ? { ...INV_DOC_META[type], title: '急采' } : doc.direct ? { ...INV_DOC_META[type], title: '库管入库' } : INV_DOC_META[type];
  const effective = doc.status === 'confirmed';
  return (
    <>
      <PageHeader dateMode="calendar" title={meta.title} />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-lg flex-col items-center px-6 py-14 text-center">
          <span className={cn('flex size-16 animate-pop items-center justify-center rounded-full', effective ? 'bg-pine text-paper' : 'bg-yuzu text-ink')}>
            <svg viewBox="0 0 24 24" className="size-8" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
              <path className="draw-check" d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          </span>
          <h2 className="mt-5 text-[22px] font-bold">
            {effective
              ? `${meta.title}已生效`
              : doc.status === 'draft'
                ? '草稿已保存'
                : doc.urgent
                  ? doc.urgentApprovedAt
                    ? '已批准，等仓库到部门验收'
                    : '已提交，按金额分级审批'
                  : '已提交，等待负责人确认'}
          </h2>
          {docs && docs.length > 1 ? (
            <>
              {/* 几张采购单一起收、逐行选仓（2026-12-12）：按采购单和入库仓库生成的几张，一起生效 */}
              <p className="mt-1 text-[13.5px] text-ink-3">这次一起验收，按采购单和入库仓库生成了 {docs.length} 张收货单：</p>
              <ul className="mt-2 w-full space-y-1.5 text-left" data-testid="receipt-done-docs">
                {docs.map((d) => (
                  <li key={d.id}>
                    <button
                      type="button"
                      onClick={() => navigate(scope.docLink(d.id))}
                      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border border-line bg-card px-4 py-2 text-[13.5px] transition-colors hover:border-ink-4"
                    >
                      <span className="num font-semibold text-ink-2">{d.docNo}</span>
                      <span className="min-w-0 truncate text-ink-3">
                        {d.purchaseOrder ? `采购单 ${d.purchaseOrder.docNo}` : '库管入库'} · {d.warehouse?.name ?? '总仓'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="num mt-1 text-[15px] font-semibold text-ink-2">{doc.docNo}</p>
          )}
          <div className="mt-3">
            <StatusChip status={doc.status} />
          </div>
          <p className="mt-4 text-[13.5px] leading-relaxed text-ink-3">
            {replayed
              ? '这是同一次操作的结果，服务器只记录了一次。'
              : effective
                ? '库存与库存卡已经更新。'
                : doc.status === 'draft'
                  ? '草稿不影响库存，可以稍后继续修改再提交。'
                  : doc.urgent
                    ? '审批人在审批中心批了以后，仓库到部门验收；验收确认前不影响库存或货款，确认后进部门小仓，再由采购补采购单（提交即确认）。'
                    : '确认前不影响库存或货款。负责人可以在「待办」里确认或退回修改。'}
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-2.5">
            <Button variant="secondary" onClick={() => navigate(scope.docLink(doc.id))}>
              查看单据
            </Button>
            <Button variant="secondary" onClick={() => navigate(scope.home)}>
              {scope.dept ? '回到部门资产' : scope.kind === 'urgent' ? '回到急采' : '回到库存'}
            </Button>
            <Button variant="primary" onClick={onAgain}>
              再录一张{meta.title}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}

import { emptyQty, qtyEntryFromMilli, type QtyEntry } from './qtyEntry';
import { CENTRAL_WAREHOUSE_ID, type CountReason, type InvDoc, type InvDocType, type Material, type ReceiptMeasure } from '@shared/inventory';
import type { PriceMode } from './ReceiptPriceRow';
import type { ImageRef } from '@shared/requests';
import { uuid } from '../../lib/utils';
import type { FormScope } from './docFormScope';
import { centsToInput } from '@shared/money';
import { formatQty } from '@shared/quantity';

// ───────────────────────── 表单状态 ─────────────────────────

export interface LineDraft {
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

export interface FormState {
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
export const formPoIds = (f: Pick<FormState, 'purchaseOrderId' | 'purchaseOrderIds'>) => f.purchaseOrderIds ?? (f.purchaseOrderId ? [f.purchaseOrderId] : []);

export const blankLine = (materialId: number, over: Partial<LineDraft> = {}): LineDraft => ({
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

export const blankForm = (date: string): FormState => ({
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

const DRAFT_KEY = (type: InvDocType, scope: FormScope) =>
  scope.dept ? `yuzu.invDraft.v1.dept${scope.dept.id}.${type}` : scope.kind === 'direct' ? 'yuzu.invDraft.v1.direct' : `yuzu.invDraft.v1.${type}`;

export function readDraft(type: InvDocType, scope: FormScope): FormState | null {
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

export function writeDraft(type: InvDocType, scope: FormScope, form: FormState | null) {
  try {
    if (form) localStorage.setItem(DRAFT_KEY(type, scope), JSON.stringify(form));
    else localStorage.removeItem(DRAFT_KEY(type, scope));
  } catch {
    /* 不可写时忽略 */
  }
}

const priceText = (cents: number | null | undefined) => (cents == null ? '' : centsToInput(cents));

export function formFromDoc(doc: InvDoc, materials: Map<number, Material>): FormState {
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

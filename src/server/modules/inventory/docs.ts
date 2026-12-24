// 库存单据：初始库存、收货、领用、领用退回、直接耗用、报损、盘点、退供应商。
//
// 生命周期：草稿 → 提交 →（需要时）负责人确认 → 已生效；负责人可退回修改；生效后只能冲销。
// 退供应商（#20，v0.7.12）：确认后先进「待供应商确认」，采购登记「供应商已同意」才生效（出库、扣款），「不同意」则撤回。
// 免确认门槛（#18，v0.7.12）：设为需要确认的单据，金额不超过门槛的提交即生效（报损、初始库存按物料参考价估算）。
// 只有「已生效」才写库存流水和应付流水；草稿、待确认、已退回都不影响库存或货款。
// 新建单据带操作编号（幂等键），重复提交只得到同一张单；提交、确认、退回、冲销按状态幂等。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  CENTRAL_WAREHOUSE_ID,
  COUNT_REASONS,
  INV_DOC_META,
  isBigVariance,
  isWeightUnit,
  MEASURE_FACTOR_MAX_MILLI,
  MEASURE_UNIT_MAX,
  measureOf,
  RECEIPT_MEASURES,
  type CountReason,
  type InvDoc,
  type ReceiptGroupDoc,
  type InvDocSummary,
  type InvDocType,
  type ReceiptMeasure,
} from '@shared/inventory';
import type { SupplierSettlement } from '@shared/expenses';
import type { ManageMode } from '@shared/material-categories';
import { can, type Permission } from '@shared/permissions';
import { consumptionNoteMissing } from '@shared/supply';
import { fitsDecimals, formatQty, lineAmountCents, priceChangePercent, toBaseQty } from '@shared/quantity';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard } from '../../auth/guard';
import { SYSTEM_STOCK_USERNAME } from '../system-staff';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { idParam, parse } from '../../lib/validate';
import {
  actualPriceSql,
  applyMove,
  assertEnoughDeptStock,
  assertEnoughStock,
  assertNotFuture,
  assertSameMonth,
  canOperateDept,
  departmentWarehouse,
  deptBalances,
  docDateSchema,
  loadInventorySettings,
  lockDeptWarehouse,
  overThreshold,
  lockMaterials,
  logApproval,
  nextDocNo,
  poSettlement,
  priceBaseline,
  setTxTimeouts,
  todayIn,
  warehouseInfo,
  weighedCapMilli,
} from './common';
import { storeTimeZone } from '../../lib/dates';
import { hashRequest } from '../../lib/idempotency';
import { approvalBrief, approveCurrent, closeApproval, returnCurrent, submitForApproval } from '../approvals/engine';
import { docProcurement } from '../request-reissue';
import { manageModeSql } from './categories';
import { urgentPlan } from './urgent';
import { lockDirectLines, lockStock, recordDirectReceipt, resumeBoughtHolds, settleHolds } from './holds';
import { docPriceGuard as priceGuard } from './price-guard';
import { afterDocVoided, afterReceiptConfirmed, assertCanFillPrices, assertReturnPrices, priceVoidBlock, withPriceDiffs } from './receipt-price';
import { attachReceiptPhotos, receiptAttachments } from './attachments';
import { currentMonths, loadSettings } from '../settings';
import { loadPurchaseRules } from './purchase-rules';
import { receiptContractDue } from './contract-due';
import { SHELF_MAX } from '@shared/inbound';
import { receiptLineProblems, rowProblemsError } from './inbound';
import { isReceiptBatch, lineWarehouses, planReceiptBatch, RECEIPT_BATCH_MAX_POS, receiptPoIds, type BatchPoLine } from './receipt-batch';

// ───────────────────────── 输入 ─────────────────────────

const qty = (label: string) => z.number(`${label}必须是数字`).int(`${label}格式不正确`).min(0, `${label}不能为负数`).max(1_000_000_000_000, `${label}过大`);
const positiveQty = (label: string) => qty(label).positive(`${label}必须大于 0`);
const note = (max = 100) => z.string().trim().max(max, `备注最多 ${max} 字`).default('');
const id = z.number().int().positive();

const Entered = {
  enteredQtyMilli: z.number().int().positive().nullable().default(null),
  enteredUnit: z.string().trim().max(8).nullable().default(null),
};
const QtyLine = z.object({ materialId: id, qtyMilli: positiveQty('数量'), ...Entered, note: note() });
const OpeningLine = z.object({ materialId: id, qtyMilli: qty('初始库存数量'), note: note() });
const CountLine = z.object({
  materialId: id,
  countedMilli: qty('实盘数量'),
  /** 员工填实盘时页面上显示的账面数；与服务端记下的账面不一致说明期间有收发 */
  expectedBookMilli: z.number().int().nullable().default(null),
  note: note(),
  /** 差异原因（v0.7.30，A8）：大差异的行提交时必须写原因类别与说明；小差异的可以不写（确认时按默认） */
  diffReason: z.enum(COUNT_REASONS).nullable().default(null),
  diffNote: z.string().trim().max(100, '差异说明最多 100 字').default(''),
});
const SourceLine = z.object({ sourceLineId: id, qtyMilli: positiveQty('数量'), note: note() });
const ReceiptLine = z.object({
  materialId: id,
  poLineId: id.nullable().default(null),
  deliveredMilli: positiveQty('送达数量'),
  acceptedMilli: qty('合格实收数量'),
  rejectReason: z.string().trim().max(100).default(''),
  /** 拒收里供应商要补发的（待补，8.1.51）：不超过拒收数；其余是退回不补 */
  redeliverMilli: qty('待补数量').default(0),
  /** 待判 / 待检、暂不入库的（8.2.6，需求变更文档 v0.2 Q10：与供应商待补分开）：送达 = 合格实收 + 待判 + 拒收 */
  holdMilli: qty('待判数量').default(0),
  /**
   * 每采购单位价格（分）；关联采购单时以采购单价格为准。
   * 没有采购单的行库管按票据填（店主 2026-12-25，docs/DEPT_ASSETS.md 第 6 节）；不带时由系统取（prepare 里收货那一段：改单沿用原价，其余取物料参考价）
   */
  priceCents: z.number().int().nonnegative().max(100_000_000).nullable().default(null),
  /** 按采购单收的行：送货单上的价和采购单不一样时填（分 / 采购单位）。照采购价入账，生效后等采购确认（receipt-price.ts） */
  paperPriceCents: z.number().int().nonnegative().max(100_000_000).nullable().default(null),
  /** 批次与效期（8.0.7 3.3）：管效期的物料到期日必填（填了生产日期、物料有保质期的可以不填，按生产日期 + 保质期算），批号选填 */
  batchNo: z.string().trim().max(40, '批号最多 40 个字').nullable().default(null),
  producedOn: docDateSchema.nullable().default(null),
  expiresOn: docDateSchema.nullable().default(null),
  /** 计量方式（8.3.13 FR-02；2026-12-13 加自定义单位）：按台 / 件数（整数）、按重量或自定义单位；不填按物料推断（旧页面、导入） */
  measure: z.enum(RECEIPT_MEASURES, '计量方式只能是按台 / 件数、按重量或自定义单位').nullable().default(null),
  /**
   * 点数用的单位与 1 个折合多少库存单位（milli）（2026-12-13，迁移 953）：自定义单位一定带；按重量、库存单位不是重量单位的要带（单位是 kg、斤等）；
   * 送达、合格实收等数量照旧按库存单位传，这两项只记当时怎么点的
   */
  measureUnit: z.string().trim().min(1, '请填单位名称').max(MEASURE_UNIT_MAX, `单位最多 ${MEASURE_UNIT_MAX} 个字`).nullable().default(null),
  measureFactorMilli: z.number().int().positive('换算要大于 0').max(MEASURE_FACTOR_MAX_MILLI, '换算过大').nullable().default(null),
  /**
   * 入到哪个仓、放在哪个货架（2026-12-07 库存入库优化，docs/INBOUND.md，IB3–IB5）：仓库要是这张单进的仓（不填按这张单的仓）；
   * 货架位置是一段说明文字（店主 2026-12-08：不建货架档案），选填（店主 2026-12-08，IB5）；台账导入与旧接口调用不带这一项，记空
   */
  warehouseId: id.nullable().default(null),
  shelf: z.string().trim().max(SHELF_MAX, `货架位置最多 ${SHELF_MAX} 个字`).optional(),
  /** 扫码加入的行扫到的条形码（IB12）：保存时逐行核对仍与物料档案的条码一致；不另存 */
  barcode: z.string().trim().min(1).max(32, '条形码最多 32 位').nullable().default(null),
  /**
   * 改单时这一行原来的明细编号（#549）：没有采购单、不带单价的行按它沿用原来那一行的单价，删掉同一样物料中间的一行，后面的行不会对上前一行的价。
   * 只认这张单上、同一样物料、没有采购单的明细；对不上的（别人先改过、换了物料）、新加的行和升级前的页面、导入不带，照旧按第几行对上。不另存
   */
  lineId: id.nullable().default(null),
  note: note(),
});

const lines = <T extends z.ZodType>(schema: T) => z.array(schema).min(1, '请至少添加一行').max(100, '单据最多 100 行');

const Header = {
  docDate: docDateSchema,
  note: note(200),
};
/** 盘点库位的长度上限（物料档案的库位最多 20 个字，留余量） */
const COUNT_LOCATION_MAX = 40;
/** 初始库存、耗用、报损、盘点动哪个仓（v0.7.11 两级库存；不填是总仓） */
const WarehouseField = { warehouseId: id.default(CENTRAL_WAREHOUSE_ID) };

const DocBody = z.discriminatedUnion('docType', [
  z.object({ docType: z.literal('opening'), ...Header, ...WarehouseField, lines: lines(OpeningLine) }),
  z.object({
    docType: z.literal('receipt'),
    ...Header,
    /** 挂自购采购单（8.2.13）的收货单没有供应商，不传或传 null */
    supplierId: id.nullable().default(null),
    purchaseOrderId: id.nullable().default(null),
    /**
     * 一次验收同一供应商的几张采购单（店主 2026-12-12，docs/INBOUND.md 第 7 节）：几张的写在这里（purchaseOrderId 为空），
     * 按「采购单 × 入库仓库」拆成几张收货单一起生效；只有一张的照升级前写在 purchaseOrderId（写在这里也按一张处理）
     */
    purchaseOrderIds: z.array(id).max(RECEIPT_BATCH_MAX_POS, `一次最多关联 ${RECEIPT_BATCH_MAX_POS} 张采购单`).default([]),
    handler: z.string().trim().max(32).default(''),
    /** 一起验收的采购经办（#17 第一次验收；按采购单收货必选） */
    coAcceptorId: id.nullable().default(null),
    /** 急采（#19）：没有采购单，进这个部门的小仓，合计不超过急采上限 */
    urgent: z.boolean().default(false),
    departmentId: id.nullable().default(null),
    /** 库管入库（8.1.9，docs/ERP_V819.md 第 3 节，KR1）：不选采购单，其余与按采购单收货一样 */
    direct: z.boolean().default(false),
    /**
     * 入库仓库（店主 2026-12-09《ERP 供应链模块优化》需求 3，docs/ERP_SUPPLY_1209.md 第 8 节）：不是急采的收货可以选进哪个仓——
     * 总仓或在用的部门小仓；不传（升级前的页面、台账导入）是总仓。急采照旧进给哪个部门买的那个小仓，不能另选
     */
    warehouseId: id.nullable().default(null),
    /** 到货日期（8.3.12 FR-06，迁移 789）：选填，与入库日期（docDate）分开记，不能晚于入库日期 */
    arrivedOn: docDateSchema.nullable().default(null),
    /**
     * 验收照片（8.3.13 FR-07）：先传到 /api/erp/images 拿编号，随收货单一起交；挂成收货单的附件（只追加，保存草稿时也挂上）。
     * 确认收货时按「门店基本规则 → 确认收货至少几张验收照片」核对（默认 1，0 = 可以免拍）
     */
    photoImageIds: z.array(id).max(30, '照片太多了').default([]),
    lines: lines(ReceiptLine),
  }),
  z.object({ docType: z.literal('issue'), ...Header, departmentId: id, handler: z.string().trim().min(1, '请填写领料人').max(32), lines: lines(QtyLine) }),
  z.object({ docType: z.literal('issue_return'), ...Header, sourceDocId: id, handler: z.string().trim().max(32).default(''), lines: lines(SourceLine) }),
  z.object({
    docType: z.literal('direct_use'),
    ...Header,
    ...WarehouseField,
    // 8.0.7 起原来的「耗用用途」文字叫「说明」；用途从列表选、经办人选员工（2.3，迁移 098），自动生成的耗用不带。
    // 2026-12-25 起选了用途的可以不写说明，用途是「其他」或没带用途的照旧要写（consumptionNoteMissing）
    note: z.string().trim().max(200).default(''),
    purpose: z.string().trim().min(1, '请选择用途').max(12, '用途最多 12 个字').nullable().default(null),
    handlerId: id.nullable().default(null),
    lines: lines(QtyLine),
  }),
  z.object({ docType: z.literal('damage'), ...Header, ...WarehouseField, note: z.string().trim().min(2, '请填写报损原因').max(200), lines: lines(QtyLine) }),
  z.object({
    docType: z.literal('count'),
    ...Header,
    ...WarehouseField,
    /**
     * 这次盘哪些库位（店主 2026-12-09《ERP 供应链模块优化》需求 8，docs/ERP_SUPPLY_1209.md 第 11 节）：物料档案的「库位」文字，
     * 空字符串 = 没填库位的物料；不传或空数组 = 全部库位。只有总仓有库位；每一行的物料要在选的库位里（不串库位）
     */
    locations: z
      .array(z.string().trim().max(COUNT_LOCATION_MAX, `库位最多 ${COUNT_LOCATION_MAX} 个字`))
      .max(50, '一次最多选 50 个库位')
      .default([])
      .transform((ls) => [...new Set(ls)].sort()),
    lines: lines(CountLine),
  }),
  z.object({ docType: z.literal('supplier_return'), ...Header, note: z.string().trim().min(2, '请填写退货原因').max(200), sourceDocId: id, lines: lines(SourceLine) }),
]);
export type DocBodyInput = z.input<typeof DocBody>;

const CreateInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** save = 存草稿；submit = 提交（不需要确认的单据直接生效） */
  action: z.enum(['save', 'submit']).default('submit'),
  /** 提交人本身有确认权限时，可一步「提交并确认」 */
  approveNow: z.boolean().default(false),
});
/** 开领料单会用掉留给别的部门的货时写的原因（DA6）：不算进请求摘要——补写原因用的是同一张单、同一个编号 */
const TakeInput = z.object({ takeHeldReason: z.string().trim().min(2, '请写为什么要调用别人留的货（至少 2 个字）').max(200).optional() });
const takeReasonOf = (raw: unknown) => parse(TakeInput, raw ?? {}).takeHeldReason;
export type CreateDocInput = DocBodyInput & z.input<typeof CreateInput> & z.input<typeof TakeInput>;

const ReasonInput = z.object({ reason: z.string().trim().min(2, '请填写原因（至少 2 个字）').max(200) });
/** 供应商对退货的答复（#20）：同意写同意的日期，不同意写原因 */
const AnswerInput = z.discriminatedUnion('agreed', [
  z.object({ agreed: z.literal(true), date: docDateSchema, note: z.string().trim().max(200, '说明最多 200 字').default('') }),
  z.object({ agreed: z.literal(false), note: z.string().trim().min(2, '请写明供应商不同意的原因（至少 2 个字）').max(200, '说明最多 200 字') }),
]);
/** 审批（v0.7.30）：页面看到的审批单与级别（审批单已经变了、走到别的级别时拒绝） */
const ApprovalFence = z.object({
  requestId: z.number().int().positive().optional(),
  level: z.number().int().min(1).max(3).optional(),
  /** 审批中心的批量同意（记在审批记录上） */
  batch: z.boolean().optional(),
});
const ApproveInput = ApprovalFence.extend({
  /** 盘点：每行差异的确认原因 */
  countReasons: z.record(z.string(), z.enum(COUNT_REASONS)).default({}),
  /** 同意时的意见（选填） */
  comment: z.string().trim().max(200, '意见最多 200 个字').default(''),
});
const ReturnInput = ReasonInput.extend(ApprovalFence.shape);

/** 走审批中心的物资单据（v0.7.30）：报损、退供应商、初始库存、盘点；急采的验收（仓库到部门验收）不在审批中心 */
const APPROVAL_INV_TYPES: readonly InvDocType[] = ['damage', 'supplier_return', 'opening', 'count'];
const inApprovalCenter = (doc: { docType: InvDocType; urgent: boolean }) => !doc.urgent && APPROVAL_INV_TYPES.includes(doc.docType);

// ───────────────────────── 权限 ─────────────────────────

const OPERATE_PERMISSION: Record<InvDocType, Permission> = {
  opening: 'inventory.operate',
  receipt: 'inventory.operate',
  issue: 'inventory.operate',
  issue_return: 'inventory.operate',
  direct_use: 'inventory.operate',
  damage: 'inventory.operate',
  count: 'inventory.operate',
  supplier_return: 'supplierReturn.create',
  // 调拨（8.0.22）：调出、调入由「调拨」生成
  transfer_out: 'inventory.operate',
  transfer_in: 'inventory.operate',
};

/** 单据动的仓（领料、退回是部门小仓那一头；迁移前的领料、退回为空） */
export interface WarehouseRef {
  id: number;
  kind: 'central' | 'department' | 'store_main';
  departmentId: number | null;
  name: string;
  active: boolean;
}

/**
 * 谁能登记（v0.7.11 两级库存，见 docs/WAREHOUSES.md）：总仓的单据与领料、退回要「物资经办」（退供应商：物资经办或采购经办）；
 * 部门小仓：本部门的部门申购（初始库存、耗用、报损、盘点、退供应商），财务成本岗可给任何部门盘点、登记耗用；店主不限。
 * 急采（进部门小仓的收货）8.0.1 起收拢到采购（采购组整改 05，CG05）：只有「编制与提交采购单」的（与店主）能登记，部门、仓库都不能。
 */
export async function assertCanOperate(db: Db, actor: Actor, type: InvDocType, wh: WarehouseRef | null, urgent?: boolean) {
  // 收货进部门小仓但不是急采（2026-12-09 需求 3：库管收货时选了部门小仓）：与进总仓的收货一样要「物资经办」
  const central = !wh || wh.kind === 'central' || type === 'issue' || type === 'issue_return' || (type === 'receipt' && urgent === false);
  if (central) {
    if (!can(actor, OPERATE_PERMISSION[type])) throw forbidden(`当前账号没有「${INV_DOC_META[type].title}」的职责`);
    return;
  }
  if (actor.role === 'owner') return;
  if (type === 'receipt') {
    if (can(actor, 'purchase.manage')) return;
    throw forbidden('急采统一由采购在「采购 → 急采」登记（8.0.1 起部门、仓库不再登记急采）');
  }
  if ((type === 'count' || type === 'direct_use') && can(actor, 'deptStock.audit')) return;
  if (type === 'supplier_return' && can(actor, 'supplierReturn.create')) return;
  if (await canOperateDept(db, actor, wh.departmentId, wh.id)) return;
  throw forbidden(`只有${wh.name}所属部门的部门申购${type === 'count' || type === 'direct_use' ? '或财务成本岗' : ''}可以登记`);
}

export async function warehouseRef(db: Db, warehouseId: number | null): Promise<WarehouseRef | null> {
  if (warehouseId === null) return null;
  const w = await warehouseInfo(db, warehouseId);
  if (!w) throw unprocessable('WAREHOUSE_NOT_FOUND', '仓库不存在，请刷新后重试');
  return w;
}

/**
 * 收货可以进的仓（2026-12-09 需求 3）：总仓或在用的部门小仓。门店主仓（第二家店）不收供应商的货，走门店间调拨（8.0.22）；
 * 停用的部门小仓不能再进货
 */
async function receiptWarehouse(db: Db, warehouseId: number): Promise<WarehouseRef> {
  const w = await warehouseRef(db, warehouseId);
  if (w!.kind === 'store_main') throw unprocessable('RECEIPT_WAREHOUSE_INVALID', `${w!.name}不收供应商的货，请用门店间调拨`);
  if (!w!.active) throw unprocessable('RECEIPT_WAREHOUSE_INVALID', `${w!.name}已停用，不能入库`);
  return w!;
}

/** 盘点单记下的库位（别的单据是空数组） */
const countLocationsOf = (body: z.infer<typeof DocBody>): string[] => (body.docType === 'count' ? body.locations : []);

/** 收货是不是急采（别的单据不看这一项） */
const urgentOf = (body: z.infer<typeof DocBody>) => (body.docType === 'receipt' ? body.urgent : undefined);

/** 新建、编辑时按输入算这张单动的仓 */
async function warehouseOfBody(db: Db, body: z.infer<typeof DocBody>): Promise<WarehouseRef | null> {
  switch (body.docType) {
    case 'opening':
    case 'direct_use':
    case 'damage':
    case 'count':
      return warehouseRef(db, body.warehouseId);
    case 'receipt': {
      if (!body.urgent) return receiptWarehouse(db, body.warehouseId ?? CENTRAL_WAREHOUSE_ID);
      if (!body.departmentId) throw badRequest('急采要选是哪个部门买的');
      const w = await departmentWarehouse(db, body.departmentId);
      if (!w) throw unprocessable('WAREHOUSE_NOT_FOUND', '这个部门还没有小仓，请刷新后重试');
      if (body.warehouseId !== null && body.warehouseId !== w.id) throw badRequest('急采进给哪个部门买的那个小仓，不能另选仓库');
      return warehouseRef(db, w.id);
    }
    case 'issue': {
      const w = await departmentWarehouse(db, body.departmentId);
      if (!w) throw unprocessable('WAREHOUSE_NOT_FOUND', '这个部门还没有小仓，请刷新后重试');
      return warehouseRef(db, w.id);
    }
    case 'issue_return':
    case 'supplier_return': {
      const [src] = await db<{ warehouseId: number | null }[]>`SELECT warehouse_id FROM inv_docs WHERE id = ${body.sourceDocId}`;
      return warehouseRef(db, src?.warehouseId ?? null);
    }
  }
}

// ───────────────────────── 读取 ─────────────────────────

interface DocRow {
  id: number;
  docType: InvDocType;
  status: InvDoc['status'];
  docDate: string;
  supplierId: number | null;
  purchaseOrderId: number | null;
  departmentId: number | null;
  sourceDocId: number | null;
  warehouseId: number | null;
  urgent: boolean;
  /** 急采按金额分级审批通过的时间（8.0.1）；批了以后才能验收 */
  urgentApprovedAt?: string | null;
  createdBy: number;
  submittedBy: number | null;
  /** 退供应商：供应商同意的日期（生效日期，v0.7.12） */
  supplierAnswerDate?: string | null;
  /** 由哪张部门退库申请开出的领料退回单（迁移 1083）：没有原领料单，数量按库管实收 */
  deptReturnId?: number | null;
}

/** 仓的显示名（总仓用「库存范围名称」） */
const WAREHOUSE_NAME_SQL = (db: Db) => db`CASE WHEN w.kind = 'central'
  THEN coalesce((SELECT value #>> '{}' FROM settings WHERE key = 'inventory_scope_name'), '后勤总库')
  ELSE wd.name || '小仓' END`;

export async function getDoc(db: Db, docId: number, timeZone?: string): Promise<InvDoc> {
  const [d] = await db<(InvDoc & Record<string, unknown>)[]>`
    SELECT d.id, d.doc_no, d.doc_type, d.status, d.doc_date, d.arrived_on::text AS arrived_on, d.handler, d.note, d.amount_cents, d.no_po, d.is_synthetic, d.created_by,
           d.created_at, d.submitted_at, d.confirmed_at, d.returned_reason, d.voided_at, d.void_reason,
           d.warehouse_id, d.urgent, d.urgent_cap_cents, d.urgent_approved_at, d.use_purpose, d.direct, d.import_id, d.count_locations,
           d.receipt_group::text AS receipt_group_key,
           CASE WHEN d.price_fix_of IS NULL THEN NULL ELSE json_build_object('id', src.id, 'docNo', src.doc_no) END AS price_fix_of,
           CASE WHEN uh.id IS NULL THEN NULL ELSE json_build_object('id', uh.id, 'name', uh.display_name) END AS use_handler,
           CASE WHEN w.id IS NULL THEN NULL ELSE json_build_object('id', w.id, 'name', ${WAREHOUSE_NAME_SQL(db)}, 'kind', w.kind) END AS warehouse,
           CASE WHEN ca.id IS NULL THEN NULL ELSE json_build_object('id', ca.id, 'name', ca.display_name) END AS co_acceptor,
           CASE WHEN d.dept_signed_at IS NULL THEN NULL
                ELSE json_build_object('signedByName', sg.display_name, 'signedAt', d.dept_signed_at, 'note', coalesce(d.dept_sign_note, '')) END AS dept_sign,
           CASE WHEN d.supplier_answer_at IS NULL THEN NULL
                ELSE json_build_object('agreed', d.supplier_answer_date IS NOT NULL, 'date', d.supplier_answer_date, 'note', coalesce(d.supplier_answer_note, ''),
                                       'byName', sa.display_name, 'at', d.supplier_answer_at) END AS supplier_answer,
           d.return_applied_cents, coalesce(src.settlement, 'credit') AS source_settlement,
           CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object('id', s.id, 'name', s.name) END AS supplier,
           CASE WHEN po.id IS NULL THEN NULL ELSE json_build_object('id', po.id, 'docNo', po.doc_no) END AS purchase_order,
           CASE WHEN dep.id IS NULL THEN NULL ELSE json_build_object('id', dep.id, 'name', dep.name) END AS department,
           CASE WHEN src.id IS NULL THEN NULL ELSE json_build_object('id', src.id, 'docNo', src.doc_no, 'docType', src.doc_type, 'status', src.status) END AS source_doc,
           cb.display_name AS created_by_name, sb.display_name AS submitted_by_name,
           ob.display_name AS confirmed_by_name, vb.display_name AS voided_by_name
    FROM inv_docs d
    LEFT JOIN suppliers s ON s.id = d.supplier_id
    LEFT JOIN purchase_orders po ON po.id = d.purchase_order_id
    LEFT JOIN departments dep ON dep.id = d.department_id
    LEFT JOIN inv_docs src ON src.id = d.source_doc_id
    JOIN staff cb ON cb.id = d.created_by
    LEFT JOIN staff sb ON sb.id = d.submitted_by
    LEFT JOIN staff ob ON ob.id = d.confirmed_by
    LEFT JOIN staff vb ON vb.id = d.voided_by
    LEFT JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN departments wd ON wd.id = w.department_id
    LEFT JOIN staff ca ON ca.id = d.co_acceptor_id
    LEFT JOIN staff sg ON sg.id = d.dept_signed_by
    LEFT JOIN staff sa ON sa.id = d.supplier_answer_by
    LEFT JOIN staff uh ON uh.id = d.use_handler_id
    WHERE d.id = ${docId}`;
  if (!d) throw notFound('单据不存在');
  // 行上的「当前结存」与盘点的账面：按这张单出库的那个仓（领料从总仓出，退回从部门小仓出）
  const docWarehouseId = (d.warehouseId as number | null) ?? null;
  const stockWarehouseId = d.docType === 'issue' || docWarehouseId === null ? CENTRAL_WAREHOUSE_ID : docWarehouseId;
  const isDept = stockWarehouseId !== CENTRAL_WAREHOUSE_ID;

  const lines = await db<InvDoc['lines']>`
    SELECT l.id, l.line_no, l.material_id, m.code AS material_code, m.name AS material_name, m.specification, m.decimals,
           l.qty_milli, l.inventory_unit, l.purchase_unit, l.factor_milli, l.entered_qty_milli, l.entered_unit,
           l.delivered_milli, l.rejected_milli, l.reject_reason, l.redeliver_milli, l.hold_milli, l.price_cents, l.paper_price_cents, l.amount_cents, l.po_line_id,
           l.book_milli, l.counted_milli, l.diff_reason, l.diff_note, l.source_line_id, l.note, m.counter_use, m.weighed,
           l.batch_no, l.produced_on::text AS produced_on, l.expires_on::text AS expires_on, l.measure, m.expiry_tracked,
           l.shelf, l.measure_unit, l.measure_factor_milli,
           CASE WHEN ${isDept} THEN coalesce(ws.stock_milli, 0) ELSE m.stock_milli END AS stock_milli,
           -- 台面日耗品（#14，v0.7.13）：领料、急采生效时在部门小仓自动记的耗用
           EXISTS (SELECT 1 FROM stock_moves am WHERE am.doc_line_id = l.id AND am.move_type = 'direct_use'
                   AND ${d.docType === 'issue' || d.docType === 'receipt'}) AS auto_consumed,
           (${d.docType === 'count' && ['draft', 'submitted', 'returned'].includes(d.status)}
            AND l.book_move_id IS DISTINCT FROM CASE WHEN ${isDept} THEN ws.last_move_id ELSE m.last_move_id END) AS stale,
           coalesce((SELECT sum(rl.qty_milli) FROM inv_doc_lines rl JOIN inv_docs rd ON rd.id = rl.doc_id
                     WHERE rl.source_line_id = l.id AND rd.status IN ('confirmed', 'submitted', 'awaiting_supplier')), 0) AS returned_milli
    FROM inv_doc_lines l JOIN materials m ON m.id = l.material_id
    LEFT JOIN warehouse_stock ws ON ws.warehouse_id = ${stockWarehouseId} AND ws.material_id = l.material_id
    WHERE l.doc_id = ${docId} ORDER BY l.line_no`;

  if (d.docType === 'receipt') {
    const [basis] = await db<{ priceBasis: string }[]>`SELECT price_basis FROM inv_docs WHERE id = ${docId}`;
    for (const l of lines) {
      if (l.priceCents === null || l.qtyMilli === 0) continue;
      const base = await priceBaseline(
        db,
        { materialId: l.materialId, purchaseUnit: l.purchaseUnit, factorMilli: l.factorMilli, priceBasis: basis!.priceBasis },
        { onOrBefore: d.docDate, beforeDoc: { date: d.docDate, id: docId } },
      );
      l.compare = { baseline: base, changePercent: base ? priceChangePercent(base.priceCents, l.priceCents) : null };
    }
  }

  const children = await db<InvDoc['children']>`
    SELECT id, doc_no, doc_type, status FROM inv_docs WHERE source_doc_id = ${docId} ORDER BY id`;
  const approvals = await db<InvDoc['approvals']>`
    SELECT a.id, a.action, s.display_name AS actor_name, a.reason, a.revision, a.created_at
    FROM approval_logs a JOIN staff s ON s.id = a.actor_id
    WHERE a.doc_kind = 'inv_doc' AND a.doc_id = ${docId} ORDER BY a.id`;

  // 已生效的退货：扣款抵了原收货单多少，退货余额的核销与退款（v0.7.12）
  let returnCredit: InvDoc['returnCredit'] = null;
  if (d.docType === 'supplier_return' && d.status === 'confirmed') {
    const [used] = await db<{ offsetCents: number; refundedCents: number }[]>`
      SELECT coalesce((SELECT sum(amount_cents) FROM ap_offsets WHERE credit_return_id = ${docId} AND status = 'confirmed'), 0) AS offset_cents,
             coalesce((SELECT sum(amount_cents) FROM supplier_refunds WHERE credit_return_id = ${docId} AND status = 'confirmed'), 0) AS refunded_cents`;
    const total = d.amountCents ?? 0;
    const applied = (d.returnAppliedCents as number | null) ?? total;
    returnCredit = {
      settlement: d.sourceSettlement as NonNullable<InvDoc['returnCredit']>['settlement'],
      appliedCents: applied,
      offsetCents: used!.offsetCents,
      refundedCents: used!.refundedCents,
      availableCents: total - applied - used!.offsetCents - used!.refundedCents,
    };
  }
  const { warehouseId: _w, returnAppliedCents: _a, sourceSettlement: _s, receiptGroupKey, ...rest } = d;
  // 同一次验收一起生成的其他收货单（2026-12-12，迁移 952）
  const receiptGroup =
    typeof receiptGroupKey === 'string'
      ? await db<ReceiptGroupDoc[]>`
          SELECT g.id, g.doc_no, g.status, po.doc_no AS purchase_order_no, CASE WHEN w.id IS NULL THEN NULL ELSE ${WAREHOUSE_NAME_SQL(db)} END AS warehouse_name
          FROM inv_docs g LEFT JOIN purchase_orders po ON po.id = g.purchase_order_id
          LEFT JOIN warehouses w ON w.id = g.warehouse_id LEFT JOIN departments wd ON wd.id = w.department_id
          WHERE g.receipt_group = ${receiptGroupKey}::uuid AND g.id <> ${docId} ORDER BY g.id`
      : [];
  const approval = await approvalBrief(db, 'inv_doc', docId);
  // 收货单的附件（8.0.1，CG11）
  const attachments = d.docType === 'receipt' ? ((await receiptAttachments(db, [docId])).get(docId) ?? []) : [];
  // 采购链路（8.2.32 R1）：收货单的来源需求行与到货待补发、领料单的来源
  const procurement = d.docType === 'receipt' || d.docType === 'issue' ? await docProcurement(db, docId, d.docType) : null;
  const doc = { ...rest, returnCredit, lines, children, approvals, approval, attachments, procurement, receiptGroup, voidable: { ok: false, reason: null } } as InvDoc;
  doc.voidable = await voidability(db, doc, timeZone);
  return doc;
}

export async function listDocs(
  db: Db,
  f: {
    type?: InvDocType;
    status?: string;
    from?: string;
    to?: string;
    materialId?: number;
    q?: string;
    supplierId?: number;
    /** 只看动这个仓的单据（领料、退回按部门小仓那一头） */
    warehouseId?: number;
    /** 领料：只看部门还没签收的 */
    unsigned?: boolean;
    urgent?: boolean;
    limit?: number;
  },
): Promise<InvDocSummary[]> {
  const like = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  return db<InvDocSummary[]>`
    SELECT d.id, d.doc_no, d.doc_type, d.status, d.doc_date, d.amount_cents, d.no_po, d.created_at, d.urgent, d.direct, (d.price_fix_of IS NOT NULL) AS price_fix,
           coalesce(s.name, dep.name) AS party_name, cb.display_name AS created_by_name,
           CASE WHEN w.id IS NULL THEN NULL ELSE ${WAREHOUSE_NAME_SQL(db)} END AS warehouse_name,
           CASE WHEN d.doc_type = 'issue' AND d.warehouse_id IS NOT NULL THEN d.dept_signed_at IS NOT NULL END AS dept_signed,
           (d.urgent AND d.status = 'confirmed' AND d.purchase_order_id IS NULL) AS needs_backfill,
           (d.urgent_approved_at IS NOT NULL) AS urgent_approved,
           (SELECT count(*) FROM inv_doc_lines WHERE doc_id = d.id) AS line_count,
           coalesce((SELECT string_agg(m.name, '、' ORDER BY l.line_no) FROM (
              SELECT * FROM inv_doc_lines WHERE doc_id = d.id ORDER BY line_no LIMIT 3) l
              JOIN materials m ON m.id = l.material_id), '') AS summary
    FROM inv_docs d
    LEFT JOIN suppliers s ON s.id = d.supplier_id
    LEFT JOIN departments dep ON dep.id = d.department_id
    LEFT JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN departments wd ON wd.id = w.department_id
    JOIN staff cb ON cb.id = d.created_by
    WHERE true
      ${f.type ? db`AND d.doc_type = ${f.type}` : db``}
      ${
        !f.warehouseId
          ? db``
          : f.warehouseId === CENTRAL_WAREHOUSE_ID
            ? // 领料、退回一头是总仓，按总仓筛也列出
              db`AND (d.warehouse_id IS NULL OR d.warehouse_id = ${CENTRAL_WAREHOUSE_ID} OR d.doc_type IN ('issue', 'issue_return'))`
            : db`AND d.warehouse_id = ${f.warehouseId}`
      }
      ${f.unsigned ? db`AND d.doc_type = 'issue' AND d.status = 'confirmed' AND d.warehouse_id IS NOT NULL AND d.dept_signed_at IS NULL` : db``}
      ${f.urgent !== undefined ? db`AND d.urgent = ${f.urgent}` : db``}
      ${f.status ? db`AND d.status = ${f.status}` : db``}
      ${f.from ? db`AND d.doc_date >= ${f.from}` : db``}
      ${f.to ? db`AND d.doc_date <= ${f.to}` : db``}
      ${f.supplierId ? db`AND d.supplier_id = ${f.supplierId}` : db``}
      ${f.materialId ? db`AND EXISTS (SELECT 1 FROM inv_doc_lines WHERE doc_id = d.id AND material_id = ${f.materialId})` : db``}
      ${like ? db`AND (d.doc_no ILIKE ${like} OR s.name ILIKE ${like} OR dep.name ILIKE ${like} OR d.handler ILIKE ${like} OR d.note ILIKE ${like})` : db``}
    ORDER BY d.doc_date DESC, d.id DESC
    LIMIT ${f.limit ?? 200}`;
}

/** 冲销条件：有后续业务的原单不能冲销，需先处理后续单据；#21 跨月不能冲销（给了门店时区才判断，冲销时一定判断） */
async function voidability(db: Db, doc: InvDoc, timeZone?: string): Promise<InvDoc['voidable']> {
  if (doc.status !== 'confirmed') return { ok: false, reason: '只有已生效的单据可以冲销' };
  if (doc.docType === 'count') return { ok: false, reason: '盘点调整不能冲销，如有错误请重新盘点' };
  // 调拨生成的调出、调入（8.0.22）：在途的在「调拨」里撤回；调入以后要退回，另开一张反方向的调拨单
  if (doc.docType === 'transfer_out' || doc.docType === 'transfer_in') return { ok: false, reason: '调拨生成的单据不能单独冲销：在途的到「调拨」里撤回，调入以后要退回请另开一张反方向的调拨单' };
  // 退供应商按供应商同意（生效）那天算月份（v0.7.12）
  const effectiveDate = effectiveDateOf(doc);
  // 「当月」按营业日算（8.2.46）
  if (timeZone && !(await currentMonths(db, timeZone)).has(effectiveDate.slice(0, 7))) {
    return { ok: false, reason: `单据日期在 ${Number(effectiveDate.slice(5, 7))} 月，跨月不能冲销；请用本月的单据更正` };
  }
  const activeChildren = doc.children.filter((c) => c.status === 'confirmed' || c.status === 'submitted' || c.status === 'awaiting_supplier');
  if (activeChildren.length > 0) {
    return { ok: false, reason: `已有后续单据 ${activeChildren.map((c) => c.docNo).join('、')}，需先冲销或撤回后续单据` };
  }
  if (doc.docType === 'receipt') {
    const [petty] = await db`SELECT 1 FROM gf_petty_receipts WHERE receipt_id=${doc.id}`;
    if (petty) return { ok: false, reason: '已关联自购验收和原备用金，不能单独冲销库存' };
    const [paid] = await db<{ count: number }[]>`
      SELECT count(*) AS count FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
      WHERE pa.receipt_doc_id = ${doc.id} AND p.status IN ('confirmed', 'submitted')`;
    if (paid && paid.count > 0) return { ok: false, reason: '这张收货单已有付款核销，需先冲销付款' };
    const [offset] = await db<{ docNo: string }[]>`
      SELECT o.doc_no FROM ap_offset_lines ol JOIN ap_offsets o ON o.id = ol.offset_id
      WHERE ol.receipt_doc_id = ${doc.id} AND o.status = 'confirmed' ORDER BY o.id LIMIT 1`;
    if (offset) return { ok: false, reason: `这张收货单已有核销（${offset.docNo}），需先冲销核销单` };
    // 现付的采购单按采购单报销了这几行（到货数量取自收货）：先冲销或撤回报销（测试服回归报告，v0.7.11）
    const [claimed] = await db<{ docNo: string }[]>`
      SELECT c.doc_no FROM expense_claim_lines cl JOIN expense_claims c ON c.id = cl.claim_id
      WHERE c.status IN ('submitted', 'returned', 'confirmed')
        AND cl.po_line_id IN (SELECT po_line_id FROM inv_doc_lines WHERE doc_id = ${doc.id} AND po_line_id IS NOT NULL)
      ORDER BY c.id LIMIT 1`;
    if (claimed) return { ok: false, reason: `这张收货单的采购单已按采购单报销（${claimed.docNo}），需先冲销或撤回报销` };
    // 拒收后处理（8.2.32 R2，Codex 审查 4acb976 的 P2）：这张单的拒收（没记待补的部分）生效以后，同一采购单行做过「要求补发」或「按实收关闭」，
    // 那次处理的数量里就有这张单的拒收。处理记录只追加、撤不回，冲销这张单以后拒收合计少了、处理过的照旧扣，之后新的拒收会被盖住（待处理成 0）。
    // 所以这样的收货单不能冲销。锁：冲销先锁采购单一行再算这里，与拒收后处理（同一把锁）串行
    const [handled] = await db<{ docNo: string; kind: string }[]>`
      SELECT po.doc_no, f.kind FROM po_line_reject_followups f JOIN purchase_orders po ON po.id = f.po_id
      WHERE f.po_line_id IN (SELECT po_line_id FROM inv_doc_lines WHERE doc_id = ${doc.id} AND po_line_id IS NOT NULL
                               AND coalesce(rejected_milli, 0) - coalesce(redeliver_milli, 0) > 0)
        AND (f.receipt_doc_id = ${doc.id} OR f.created_at >= (SELECT confirmed_at FROM inv_docs WHERE id = ${doc.id}))
      ORDER BY f.id LIMIT 1`;
    if (handled) {
      const kind = handled.kind === 'closed_as_rejected' ? '按实收关闭' : '要求补发';
      return {
        ok: false,
        reason: `这张收货单的拒收已在采购单 ${handled.docNo} 上做过拒收后处理（${kind}），处理记录撤不回，冲销会让拒收待处理算错，不能冲销；数量记错的请另开单据更正`,
      };
    }
  }
  if (doc.docType === 'supplier_return' || doc.priceFixOf) {
    const reason = await priceVoidBlock(db, { id: doc.id, isFix: !!doc.priceFixOf });
    if (reason) return { ok: false, reason };
  }
  if (doc.docType === 'supplier_return') {
    // 退货余额已经核销到别的货款或退了款：先冲销那一笔（v0.7.12）
    const [used] = await db<{ docNo: string }[]>`
      SELECT doc_no FROM (
        SELECT doc_no, id FROM ap_offsets WHERE credit_return_id = ${doc.id} AND status = 'confirmed'
        UNION ALL SELECT doc_no, id FROM supplier_refunds WHERE credit_return_id = ${doc.id} AND status = 'confirmed'
      ) x ORDER BY id LIMIT 1`;
    if (used) return { ok: false, reason: `这张退货单的退货余额已核销或退款（${used.docNo}），需先冲销那一笔` };
  }
  return { ok: true, reason: null };
}

/** 单据的生效日期：退供应商按供应商同意的日期（v0.7.12），其他按单据日期 */
function effectiveDateOf(doc: Pick<InvDoc, 'docType' | 'docDate' | 'supplierAnswer'>): string {
  return doc.docType === 'supplier_return' && doc.supplierAnswer?.agreed && doc.supplierAnswer.date ? doc.supplierAnswer.date : doc.docDate;
}

// ───────────────────────── 准备：校验并生成行快照 ─────────────────────────

interface PreparedLine {
  materialId: number;
  qtyMilli: number;
  inventoryUnit: string;
  purchaseUnit: string;
  factorMilli: number;
  enteredQtyMilli: number | null;
  enteredUnit: string | null;
  deliveredMilli: number | null;
  rejectedMilli: number | null;
  rejectReason: string;
  redeliverMilli: number;
  holdMilli: number;
  priceCents: number | null;
  /** 送货单上的实际价，和采购单不一样时才有 */
  paperPriceCents?: number | null;
  amountCents: number | null;
  poLineId: number | null;
  bookMilli: number | null;
  countedMilli: number | null;
  bookMoveId: number | null;
  sourceLineId: number | null;
  note: string;
  /** 盘点：提交时写的差异原因与说明（v0.7.30） */
  diffReason?: CountReason | null;
  diffNote?: string;
  /** 收货的批号、生产日期、到期日（8.0.7 3.3） */
  batchNo?: string | null;
  producedOn?: string | null;
  expiresOn?: string | null;
  /** 收货的计量方式（8.3.13 FR-02），点数用的单位与换算（2026-12-13） */
  measure?: ReceiptMeasure | null;
  measureUnit?: string | null;
  measureFactorMilli?: number | null;
  /** 收货行的货架位置（2026-12-07 库存入库优化） */
  shelf?: string;
}

interface Prepared {
  supplierId: number | null;
  purchaseOrderId: number | null;
  departmentId: number | null;
  sourceDocId: number | null;
  handler: string;
  amountCents: number;
  noPo: boolean;
  priceBasis: string;
  /** 动的仓（领料、退回记部门小仓那一头；迁移前的领料的退回为空） */
  warehouseId: number | null;
  urgent: boolean;
  urgentCapCents: number | null;
  /** 库管入库（8.1.9） */
  direct: boolean;
  coAcceptorId: number | null;
  /** 耗用的用途与经办人（8.0.7 2.3）；别的单据为空 */
  usePurpose: string | null;
  useHandlerId: number | null;
  lines: PreparedLine[];
}

interface MaterialInfo {
  id: number;
  name: string;
  inventoryUnit: string;
  decimals: number;
  purchaseUnit: string;
  purchaseFactorMilli: number;
  tracked: boolean;
  active: boolean;
  stockMilli: number;
  lastMoveId: number | null;
  counterUse: boolean;
  weighed: boolean;
  expiryTracked: boolean;
  shelfLifeDays: number | null;
  /** 参考价（分 / 采购单位）：没有采购单的收货行不带单价时用它（2026-12-13） */
  refPriceCents: number | null;
}

/**
 * 收货行的计量方式（8.3.13 FR-02；店主 2026-12-13 加自定义单位，docs/ERP_SUPPLY_1209.md 第 24 节）：
 * · 按台 / 件数（count）：送达、实收、待判、待补都要是整数（库存单位），不带换算单位。
 * · 按重量（weight）：库存单位本身是重量单位（或称重的物料）时不用带单位；不是的要带一个重量单位和 1 个折合多少库存单位。
 * · 自定义单位（custom）：一定带单位名称和换算。
 * 数量一律按库存单位传进来、按库存单位入账，单位与换算只记当时怎么点的。
 * 不填计量方式的按物料推断（称重或重量单位的按重量，其余按台 / 件数），不做整数核对，与旧页面、导入一样。
 */
function measureFor(
  m: MaterialInfo,
  l: { measure: ReceiptMeasure | null; measureUnit: string | null; measureFactorMilli: number | null; deliveredMilli: number; acceptedMilli: number; holdMilli: number; redeliverMilli: number },
): { measure: ReceiptMeasure; measureUnit: string | null; measureFactorMilli: number | null } {
  const plain = { measureUnit: null, measureFactorMilli: null };
  const hasUnit = l.measureUnit !== null || l.measureFactorMilli !== null;
  if (l.measure === null) {
    if (hasUnit) throw badRequest(`「${m.name}」带了换算单位，请同时选计量方式（按重量或自定义单位）`);
    return { measure: measureOf({ inventoryUnit: m.inventoryUnit }, m.weighed), ...plain };
  }
  if (l.measure === 'count') {
    if (hasUnit) throw unprocessable('MEASURE_UNIT_NOT_ALLOWED', `「${m.name}」按台 / 件数登记不带换算单位；要按别的单位收请选「自定义单位」`);
    if ([l.deliveredMilli, l.acceptedMilli, l.holdMilli, l.redeliverMilli].some((v) => v % 1000 !== 0)) {
      throw unprocessable('MEASURE_COUNT_INTEGER', `「${m.name}」按台 / 件数登记要填整数（${m.inventoryUnit}）；有小数的请选按重量或自定义单位`);
    }
    return { measure: 'count', ...plain };
  }
  if (!hasUnit) {
    if (l.measure === 'custom') throw unprocessable('MEASURE_UNIT_REQUIRED', `「${m.name}」按自定义单位登记：请填单位名称，和 1 个单位折合多少${m.inventoryUnit}`);
    if (!m.weighed && !isWeightUnit(m.inventoryUnit)) {
      throw unprocessable('MEASURE_NOT_WEIGHT', `「${m.name}」的库存单位是「${m.inventoryUnit}」，不是重量单位：按重量收请选一个重量单位（kg、斤等），并填 1 个单位折合多少${m.inventoryUnit}`);
    }
    return { measure: 'weight', ...plain };
  }
  if (l.measureUnit === null || l.measureFactorMilli === null) {
    throw unprocessable('MEASURE_UNIT_REQUIRED', `「${m.name}」的单位名称和「1 个单位折合多少${m.inventoryUnit}」要一起填`);
  }
  if (l.measure === 'weight' && !isWeightUnit(l.measureUnit)) {
    throw unprocessable('MEASURE_NOT_WEIGHT', `「${m.name}」按重量登记，单位要是重量单位（kg、斤等）；别的单位请选「自定义单位」`);
  }
  if (l.measureUnit === m.inventoryUnit) {
    throw unprocessable('MEASURE_UNIT_SAME', `「${m.name}」填的单位和库存单位一样（${m.inventoryUnit}），不用换算：请直接按台 / 件数或按重量登记`);
  }
  return { measure: l.measure, measureUnit: l.measureUnit, measureFactorMilli: l.measureFactorMilli };
}

/**
 * 收货行的批号与效期（8.0.7 3.3，V16）：管效期的物料到期日必填——没填的按生产日期 + 保质期算，都没有的拒绝；
 * 不管效期的物料填了也照记（批号可以用来追溯）。
 */
function expiryOf(m: MaterialInfo, l: { batchNo: string | null; producedOn: string | null; expiresOn: string | null }) {
  let expiresOn = l.expiresOn;
  if (!expiresOn && l.producedOn && m.shelfLifeDays) {
    expiresOn = new Date(Date.parse(`${l.producedOn}T00:00:00Z`) + m.shelfLifeDays * 86_400_000).toISOString().slice(0, 10);
  }
  if (m.expiryTracked && !expiresOn) {
    throw unprocessable('EXPIRY_REQUIRED', `「${m.name}」管效期：请填到期日（或生产日期${m.shelfLifeDays ? '' : '，并在物料档案里填保质期'}）`);
  }
  if (l.producedOn && expiresOn && l.producedOn > expiresOn) throw badRequest(`「${m.name}」的生产日期晚于到期日`);
  return { batchNo: l.batchNo || null, producedOn: l.producedOn, expiresOn };
}

/**
 * 盘点库位（2026-12-09 需求 8）：选了库位的，每一行的物料要在这几个库位里（按物料档案现在的库位，空 = 没填库位），列出不在的行、整单不保存。
 * 只有总仓的物料有库位（档案的库位是总仓的），部门小仓的盘点只能盘全部。盘点差异、盈亏的算法不变
 */
async function assertCountLocations(db: Db, locations: string[], wh: WarehouseRef | null, lines: readonly { materialId: number }[]) {
  if (locations.length === 0) return;
  if (wh && wh.kind !== 'central') throw badRequest('部门小仓的物料没有库位，盘点范围只能是全部');
  const want = new Set(locations);
  const rows = await db<{ id: number; name: string; location: string }[]>`
    SELECT id, name, location FROM materials WHERE id IN ${db([...new Set(lines.map((l) => l.materialId))])}`;
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const problems = lines.flatMap((l, i) => {
    const m = byId.get(l.materialId);
    const loc = (m?.location ?? '').trim();
    return m && !want.has(loc) ? [{ row: i + 1, message: `「${m.name}」的库位是${loc ? `「${loc}」` : '空的'}，不在这次盘点的库位里` }] : [];
  });
  if (problems.length > 0) {
    throw unprocessable('COUNT_LOCATION_MISMATCH', `第 ${problems.map((p) => p.row).join('、')} 行不在这次盘点的库位里，整单没有保存：${problems.map((p) => p.message).join('；')}`, {
      rows: problems.map((p) => p.row),
    });
  }
}

async function loadMaterials(db: Db, ids: number[]): Promise<Map<number, MaterialInfo>> {
  const unique = [...new Set(ids)];
  const rows = unique.length
    ? await db<MaterialInfo[]>`
        SELECT id, name, inventory_unit, decimals, purchase_unit, purchase_factor_milli, tracked, active, stock_milli, last_move_id,
               counter_use, weighed, expiry_tracked, shelf_life_days, ref_price_cents
        FROM materials WHERE id IN ${db(unique)}`
    : [];
  const map = new Map(rows.map((r) => [r.id, r]));
  for (const mid of unique) {
    const m = map.get(mid);
    if (!m) throw unprocessable('MATERIAL_NOT_FOUND', '有物料不存在，请刷新后重试');
    if (!m.tracked) throw unprocessable('MATERIAL_NOT_TRACKED', `「${m.name}」是候选物料，尚未纳入库存管理`);
    if (!m.active) throw unprocessable('MATERIAL_INACTIVE', `「${m.name}」已停用`);
  }
  return map;
}

function checkDecimals(m: MaterialInfo, milli: number, label: string) {
  if (!fitsDecimals(milli, m.decimals)) {
    throw badRequest(`「${m.name}」的${label}最多 ${m.decimals} 位小数（单位：${m.inventoryUnit}）`);
  }
}

function enteredFields(m: MaterialInfo, line: { qtyMilli: number; enteredQtyMilli: number | null; enteredUnit: string | null }) {
  if (!line.enteredUnit || line.enteredQtyMilli === null) return { enteredQtyMilli: null, enteredUnit: null };
  // 录入单位只能是库存单位或采购单位，且换算后必须与数量一致（「10 箱」与「10 瓶」不会混淆）
  if (line.enteredUnit === m.inventoryUnit && line.enteredQtyMilli === line.qtyMilli) {
    return { enteredQtyMilli: line.enteredQtyMilli, enteredUnit: line.enteredUnit };
  }
  if (line.enteredUnit === m.purchaseUnit && toBaseQty(line.enteredQtyMilli, m.purchaseFactorMilli) === line.qtyMilli) {
    return { enteredQtyMilli: line.enteredQtyMilli, enteredUnit: line.enteredUnit };
  }
  throw badRequest(`「${m.name}」录入的数量与单位换算不一致，请刷新后重试`);
}

function baseLine(m: MaterialInfo): Omit<PreparedLine, 'qtyMilli' | 'note'> {
  return {
    materialId: m.id,
    inventoryUnit: m.inventoryUnit,
    purchaseUnit: m.purchaseUnit,
    factorMilli: m.purchaseFactorMilli,
    enteredQtyMilli: null,
    enteredUnit: null,
    deliveredMilli: null,
    rejectedMilli: null,
    rejectReason: '',
    redeliverMilli: 0,
    holdMilli: 0,
    priceCents: null,
    amountCents: null,
    poLineId: null,
    bookMilli: null,
    countedMilli: null,
    bookMoveId: null,
    sourceLineId: null,
  };
}

function assertUniqueMaterials(lines: { materialId: number }[], what: string) {
  const seen = new Set<number>();
  for (const l of lines) {
    if (seen.has(l.materialId)) throw badRequest(`同一物料在${what}中只能出现一次`);
    seen.add(l.materialId);
  }
}

/**
 * 台面日耗品（#14，v0.7.13）领到部门即算耗用，部门小仓始终没有结存：部门小仓不登记它的初始库存、耗用、报损、盘点，
 * 也不能退回总仓（领错了冲销整张领料单再重新登记）。
 */
export function assertNoCounterUse(mats: Map<number, { name: string; counterUse: boolean }>, what: 'dept' | 'return', status: 'prepare' | 'confirm' = 'prepare') {
  const hit = [...mats.values()].filter((m) => m.counterUse);
  if (hit.length === 0) return;
  const names = hit.map((m) => `「${m.name}」`).join('');
  const msg =
    what === 'return'
      ? `${names}是台面日耗品，领到部门时已经算耗用，不能退回；数量登记错了请冲销原领料单后重新登记`
      : `${names}是台面日耗品，领到部门即算耗用，部门小仓不登记初始库存、耗用、报损、盘点；请从单据里去掉`;
  if (status === 'confirm') throw conflict('COUNTER_USE_NOT_ALLOWED', msg);
  throw unprocessable('COUNTER_USE_NOT_ALLOWED', msg);
}

/** 称重物料（#14，v0.7.13）按实际称重收货，可以比订购数量多出容差；其他物料不能超过订购数量 */
function receiptRoom(m: { weighed: boolean }, orderedMilli: number, receivedMilli: number, tolerancePct: number): number {
  return (m.weighed ? weighedCapMilli(orderedMilli, tolerancePct) : orderedMilli) - receivedMilli;
}
function receiptExceedsMessage(m: { name: string; weighed: boolean }, unit: string, orderedMilli: number, receivedMilli: number, room: number, tolerancePct: number) {
  if (m.weighed) {
    return `「${m.name}」超出采购单数量的称重容差：订 ${formatQty(orderedMilli)} ${unit}，已收 ${formatQty(receivedMilli)} ${unit}，容差 ${tolerancePct}%，最多还能收 ${formatQty(Math.max(0, room))} ${unit}`;
  }
  return `「${m.name}」超出采购单未到数量（还差 ${formatQty(Math.max(0, room))} ${unit}）`;
}

/** 已退回 / 已退货数量：只统计已生效与待确认的单据，排除正在编辑的这张 */
async function returnedBySourceLine(db: Db, sourceLineIds: number[], excludeDocId: number | null) {
  if (sourceLineIds.length === 0) return new Map<number, number>();
  const rows = await db<{ sourceLineId: number; qty: number }[]>`
    SELECT l.source_line_id, sum(l.qty_milli) AS qty FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
    WHERE l.source_line_id IN ${db(sourceLineIds)} AND d.status IN ('confirmed', 'submitted', 'awaiting_supplier')
      ${excludeDocId ? db`AND d.id <> ${excludeDocId}` : db``}
    GROUP BY l.source_line_id`;
  return new Map(rows.map((r) => [r.sourceLineId, r.qty]));
}

/** 采购单各行已合格实收数量（只算已生效的收货单） */
export async function receivedByPoLine(db: Db, poId: number, excludeDocId: number | null = null) {
  const rows = await db<{ poLineId: number; qty: number }[]>`
    SELECT l.po_line_id, sum(l.qty_milli) AS qty FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
    WHERE d.purchase_order_id = ${poId} AND d.doc_type = 'receipt' AND d.status = 'confirmed' AND l.po_line_id IS NOT NULL
      ${excludeDocId ? db`AND d.id <> ${excludeDocId}` : db``}
    GROUP BY l.po_line_id`;
  return new Map(rows.map((r) => [r.poLineId, r.qty]));
}

/**
 * 耗用的用途与经办人（8.0.7 2.3）：用途要在「门店基本规则 → 可调的数值」的列表里；经办人要是在职员工，没选的默认是自己。
 * 没带用途的（旧的调用、自动生成的）两样都不记。
 */
async function prepareUse(
  db: Db,
  { purpose, handlerId, note }: { purpose: string | null; handlerId: number | null; note: string },
  actor: Actor,
): Promise<{ usePurpose: string | null; useHandlerId: number | null }> {
  if (consumptionNoteMissing(purpose, note)) throw badRequest('请填写说明');
  if (purpose === null) {
    if (handlerId !== null) throw badRequest('请选择用途');
    return { usePurpose: null, useHandlerId: null };
  }
  const { consumptionPurposes } = await loadSettings(db);
  if (!consumptionPurposes.includes(purpose)) {
    throw unprocessable('PURPOSE_INVALID', `用途只能选：${consumptionPurposes.join('、')}（在「门店基本规则 → 可调的数值」里改）`);
  }
  const who = handlerId ?? actor.id;
  const [st] = await db<{ active: boolean }[]>`SELECT active FROM staff WHERE id = ${who}`;
  if (!st || !st.active) throw unprocessable('HANDLER_INVALID', '经办人不存在或已停用');
  return { usePurpose: purpose, useHandlerId: who };
}

/**
 * 扫码加入的行（2026-12-07 IB12）：扫到的条码要仍等于物料档案里的条码（档案在录入后改过条码的拒收）。
 * 一物一码：条码在档案里唯一（8.3.12 FR-05），这里只核对，不另建物品。
 */
async function barcodeProblems(db: Db, lines: readonly { materialId: number; barcode: string | null }[]) {
  const scanned = lines.map((l, i) => ({ ...l, row: i + 1 })).filter((l) => l.barcode !== null);
  if (scanned.length === 0) return [];
  const rows = await db<{ id: number; barcode: string | null }[]>`SELECT id, barcode FROM materials WHERE id IN ${db([...new Set(scanned.map((l) => l.materialId))])}`;
  const codes = new Map(rows.map((r) => [Number(r.id), r.barcode]));
  return scanned
    .filter((l) => (codes.get(l.materialId) ?? '').toLowerCase() !== l.barcode!.toLowerCase())
    .map((l) => ({ row: l.row, message: `扫到的条码「${l.barcode}」与物料档案不一致，请重新扫码或手工选择` }));
}

async function prepare(
  db: Db,
  deps: Deps,
  body: z.infer<typeof DocBody>,
  existing: {
    id: number;
    lines: { materialId: number; bookMilli: number | null; bookMoveId: number | null }[];
    /** 修改收货单：这张单上没有采购单的行原来的单价，按行号排（2026-12-13：页面不再带单价，没带的沿用原来的）；没记单价的是 null */
    noPoPrices?: { id: number; materialId: number; priceCents: number | null }[];
  } | null,
  wh: WarehouseRef | null,
  actor: Actor,
): Promise<Prepared> {
  assertNotFuture(body.docDate, deps.config.timezone);
  if (body.docType === 'receipt' && body.arrivedOn && body.arrivedOn > body.docDate) {
    throw unprocessable('ARRIVED_AFTER_DOC', `到货日期 ${body.arrivedOn} 晚于入库日期 ${body.docDate}：先到货再入库，请改一下`);
  }
  if (wh && !wh.active && body.docType !== 'issue_return' && body.docType !== 'supplier_return') {
    throw unprocessable('WAREHOUSE_INACTIVE', `${wh.name}所属的部门已停用`);
  }
  const empty: Prepared = {
    supplierId: null,
    purchaseOrderId: null,
    // 部门小仓的单据记下部门（列表、库存卡的「对象」显示部门）
    departmentId: wh?.kind === 'department' ? wh.departmentId : null,
    sourceDocId: null,
    handler: '',
    amountCents: 0,
    noPo: false,
    priceBasis: '',
    warehouseId: wh?.id ?? null,
    urgent: false,
    urgentCapCents: null,
    direct: false,
    coAcceptorId: null,
    usePurpose: null,
    useHandlerId: null,
    lines: [],
  };

  switch (body.docType) {
    case 'opening': {
      assertUniqueMaterials(body.lines, '初始库存单');
      const mats = await loadMaterials(
        db,
        body.lines.map((l) => l.materialId),
      );
      if (wh?.kind === 'department') assertNoCounterUse(mats, 'dept');
      return {
        ...empty,
        lines: body.lines.map((l) => {
          const m = mats.get(l.materialId)!;
          checkDecimals(m, l.qtyMilli, '初始库存数量');
          return { ...baseLine(m), qtyMilli: l.qtyMilli, note: l.note };
        }),
      };
    }

    case 'issue':
    case 'direct_use':
    case 'damage': {
      if (body.docType === 'issue') {
        const [dep] = await db<{ active: boolean }[]>`SELECT active FROM departments WHERE id = ${body.departmentId}`;
        if (!dep || !dep.active) throw unprocessable('DEPARTMENT_INACTIVE', '领用部门不存在或已停用');
      }
      const mats = await loadMaterials(
        db,
        body.lines.map((l) => l.materialId),
      );
      if (body.docType !== 'issue' && wh?.kind === 'department') assertNoCounterUse(mats, 'dept');
      const use = body.docType === 'direct_use' ? await prepareUse(db, body, actor) : { usePurpose: null, useHandlerId: null };
      return {
        ...empty,
        ...use,
        departmentId: body.docType === 'issue' ? body.departmentId : empty.departmentId,
        handler: body.docType === 'issue' ? body.handler : '',
        lines: body.lines.map((l) => {
          const m = mats.get(l.materialId)!;
          checkDecimals(m, l.qtyMilli, '数量');
          return { ...baseLine(m), qtyMilli: l.qtyMilli, ...enteredFields(m, l), note: l.note };
        }),
      };
    }

    case 'count': {
      assertUniqueMaterials(body.lines, '盘点单');
      const mats = await loadMaterials(
        db,
        body.lines.map((l) => l.materialId),
      );
      if (wh?.kind === 'department') assertNoCounterUse(mats, 'dept');
      await assertCountLocations(db, body.locations, wh, body.lines);
      // 账面按盘点的仓：总仓在物料上，部门小仓在 warehouse_stock（v0.7.11）
      if (wh && wh.kind === 'department') {
        const dept = await deptBalances(
          db,
          wh.id,
          body.lines.map((l) => l.materialId),
        );
        for (const [mid, b] of dept) {
          const m = mats.get(mid)!;
          m.stockMilli = b.stockMilli;
          m.lastMoveId = b.lastMoveId;
        }
      }
      // 账面数在开始盘点时记下；修改草稿时已有物料沿用原快照，新增物料取当前账面
      const previous = new Map(existing?.lines.map((l) => [l.materialId, l]) ?? []);
      const changed = body.lines.filter((l) => {
        const prev = previous.get(l.materialId);
        const book = prev?.bookMilli ?? mats.get(l.materialId)!.stockMilli;
        return l.expectedBookMilli !== null && l.expectedBookMilli !== book;
      });
      if (changed.length > 0) {
        throw conflict('COUNT_STALE', `账面数已变化：${changed.map((l) => mats.get(l.materialId)!.name).join('、')}，请按最新账面核对实盘数后再提交`, {
          materialIds: changed.map((l) => l.materialId),
        });
      }
      return {
        ...empty,
        lines: body.lines.map((l) => {
          const m = mats.get(l.materialId)!;
          checkDecimals(m, l.countedMilli, '实盘数量');
          const prev = previous.get(m.id);
          const bookMilli = prev?.bookMilli ?? m.stockMilli;
          const bookMoveId = prev ? prev.bookMoveId : m.lastMoveId;
          const diff = l.countedMilli - bookMilli;
          return {
            ...baseLine(m),
            qtyMilli: diff,
            countedMilli: l.countedMilli,
            bookMilli,
            bookMoveId,
            note: l.note,
            // 没有差异的行不记原因
            diffReason: diff === 0 ? null : l.diffReason,
            diffNote: diff === 0 ? '' : l.diffNote,
          };
        }),
      };
    }

    case 'issue_return':
    case 'supplier_return': {
      const sourceType = body.docType === 'issue_return' ? 'issue' : 'receipt';
      const [src] = await db<{ id: number; docType: string; status: string; supplierId: number | null; departmentId: number | null }[]>`
        SELECT id, doc_type, status, supplier_id, department_id FROM inv_docs WHERE id = ${body.sourceDocId}`;
      if (!src || src.docType !== sourceType) throw unprocessable('SOURCE_INVALID', body.docType === 'issue_return' ? '请选择原领用单' : '请选择原收货单');
      if (src.status !== 'confirmed') throw unprocessable('SOURCE_NOT_CONFIRMED', '原单未生效或已冲销，不能退回');
      if (body.docType === 'supplier_return' && (await db`SELECT 1 FROM gf_petty_receipts WHERE receipt_id=${src.id}`).length)
        throw conflict('GF_PETTY_LINKED', '自购验收关联原备用金，不能单独退供应商');
      const srcLines = await db<{ id: number; materialId: number; qtyMilli: number; priceCents: number | null; factorMilli: number; inventoryUnit: string; purchaseUnit: string }[]>`
        SELECT l.id, l.material_id, l.qty_milli, ${actualPriceSql(db)} AS price_cents, l.factor_milli, l.inventory_unit, l.purchase_unit FROM inv_doc_lines l WHERE l.doc_id = ${src.id}`;
      const byId = new Map(srcLines.map((l) => [l.id, l]));
      const mats = await loadMaterials(
        db,
        srcLines.filter((l) => body.lines.some((b) => b.sourceLineId === l.id)).map((l) => l.materialId),
      );
      // 迁移 029 以前的领料没进部门小仓，退回只进总仓，不受台面日耗品的限制
      if (body.docType === 'issue_return' && wh?.kind === 'department') assertNoCounterUse(mats, 'return');
      const already = await returnedBySourceLine(
        db,
        body.lines.map((l) => l.sourceLineId),
        existing?.id ?? null,
      );
      const seen = new Set<number>();
      let amount = 0;
      const prepared = body.lines.map((l) => {
        const s = byId.get(l.sourceLineId);
        if (!s) throw unprocessable('SOURCE_LINE_INVALID', '退回明细与原单不符，请刷新后重试');
        if (seen.has(s.id)) throw badRequest('同一原单行只能出现一次');
        seen.add(s.id);
        const m = mats.get(s.materialId)!;
        checkDecimals(m, l.qtyMilli, '数量');
        const remaining = s.qtyMilli - (already.get(s.id) ?? 0);
        if (l.qtyMilli > remaining) {
          throw unprocessable('RETURN_EXCEEDS_SOURCE', `「${m.name}」最多还能${body.docType === 'issue_return' ? '退回' : '退货'} ${formatQty(Math.max(0, remaining))} ${s.inventoryUnit}`, {
            materialId: m.id,
            remainingMilli: remaining,
          });
        }
        const line: PreparedLine = {
          ...baseLine(m),
          inventoryUnit: s.inventoryUnit,
          purchaseUnit: s.purchaseUnit,
          factorMilli: s.factorMilli,
          qtyMilli: l.qtyMilli,
          sourceLineId: s.id,
          note: l.note,
        };
        if (body.docType === 'supplier_return') {
          // 退货扣款按原收货价格与换算计算；采购确认过实际价的按实际价
          line.priceCents = s.priceCents ?? 0;
          line.amountCents = lineAmountCents(l.qtyMilli, line.priceCents, s.factorMilli);
          amount += line.amountCents;
        }
        return line;
      });
      return {
        ...empty,
        sourceDocId: src.id,
        supplierId: body.docType === 'supplier_return' ? src.supplierId : null,
        departmentId: body.docType === 'issue_return' ? src.departmentId : null,
        handler: body.docType === 'issue_return' ? body.handler : '',
        amountCents: amount,
        lines: prepared,
      };
    }

    case 'receipt': {
      // 自购采购单（8.2.13）：没有供应商，收货单也不选供应商；别的收货照旧要选在用的供应商
      const [selfPo] = body.purchaseOrderId ? await db<{ self: boolean }[]>`SELECT purchase_method = 'self' AS self FROM purchase_orders WHERE id = ${body.purchaseOrderId}` : [];
      if (selfPo?.self) {
        // 自购的采购单价就是票据上的价，不用再核对
        if (body.lines.some((l) => l.paperPriceCents !== null)) throw badRequest('自购的采购单按票据价，不用另填送货单上的价');
        if (body.supplierId !== null) throw unprocessable('PO_SUPPLIER_MISMATCH', '自购的采购单没有供应商，收货单不选供应商');
      } else {
        if (body.supplierId === null) throw badRequest('请选择供应商');
        const [sup] = await db<{ active: boolean }[]>`SELECT active FROM suppliers WHERE id = ${body.supplierId}`;
        if (!sup || !sup.active) throw unprocessable('SUPPLIER_INACTIVE', '供应商不存在或已停用');
      }
      const settings = await loadInventorySettings(db);
      const capText = `¥${(settings.urgentCapCents / 100).toFixed(2)}`;
      // #19：不允许没开采购单先收货；没有采购单只能由部门登记急采（进部门小仓，不超过上限）
      if (body.urgent && (body.purchaseOrderId || body.purchaseOrderIds.length > 0)) throw badRequest('急采是没有采购单的收货；有采购单请按采购单收货');
      // 库管入库（8.1.9，KR1、KR6）：不选采购单，其余与按采购单收货一样；库存设置里关掉以后不能再用
      if (body.direct) {
        if (body.urgent) throw badRequest('库管入库不是急采；急采请在「采购 → 急采」登记');
        if (body.purchaseOrderId || body.purchaseOrderIds.length > 0) throw badRequest('库管入库不选采购单；有采购单请按采购单收货');
        if (!settings.directReceipt) throw unprocessable('DIRECT_RECEIPT_OFF', '库管入库已在库存设置里关掉，请按采购单收货');
      }
      // 几张采购单一起收（2026-12-12）在 insertReceiptBatch 里先拆成一张一张再到这里；走到这里还带着几张的是拆单以外的路径（修改、导入）
      if (body.purchaseOrderIds.length > 0) throw badRequest('几张采购单一起收货要新建时一次提交；修改收货单时不能再加采购单');
      if (!body.urgent && !body.direct && !body.purchaseOrderId) {
        throw unprocessable('PO_REQUIRED', `收货必须对应已确认的采购单；没有采购单的用「库管入库」，或由采购登记急采（合计不超过 ${capText}）`);
      }
      // #17：按采购单收货，采购和仓库一起第一次验收。店主 2026-11-10（CG10）：采购不参与库管收货——一起验收的采购改成选填，
      // 仓库自己验收即可；选了的照旧核对（在职的采购经办、不能选自己）
      let coAcceptorId: number | null = null;
      if (!body.urgent && body.coAcceptorId) {
        if (body.coAcceptorId === actor.id) throw badRequest('一起验收的采购要另一个人，不能选自己');
        const [co] = await db<{ active: boolean; role: string; duties: string[] }[]>`
          SELECT active, role, duties FROM staff WHERE id = ${body.coAcceptorId}`;
        if (!co || !co.active || (co.role !== 'owner' && !co.duties.includes('purchase'))) {
          throw unprocessable('CO_ACCEPTOR_INVALID', '一起验收的人要是在职的采购经办');
        }
        coAcceptorId = body.coAcceptorId;
      }
      const mats = await loadMaterials(
        db,
        body.lines.map((l) => l.materialId),
      );
      let poLines = new Map<number, { id: number; materialId: number; baseQtyMilli: number; priceCents: number; factorMilli: number; purchaseUnit: string; inventoryUnit: string }>();
      let received = new Map<number, number>();
      /** 这张采购单里有的物料：另加的行不能是它们，不然绕过采购单的单价与未到数量 */
      let poMaterialIds = new Set<number>();
      let priceBasis = (await loadInventorySettings(db)).priceBasis;
      if (body.purchaseOrderId) {
        const [po] = await db<{ supplierId: number | null; status: string; docNo: string; priceBasis: string }[]>`
          SELECT supplier_id, status, doc_no, price_basis FROM purchase_orders WHERE id = ${body.purchaseOrderId}`;
        if (!po) throw unprocessable('PO_NOT_FOUND', '采购单不存在');
        if (po.status !== 'approved') throw unprocessable('PO_NOT_APPROVED', `采购单 ${po.docNo} 尚未确认或已关闭，不能收货`);
        if ((po.supplierId === null ? null : Number(po.supplierId)) !== body.supplierId) throw unprocessable('PO_SUPPLIER_MISMATCH', '收货供应商与采购单不一致');
        priceBasis = po.priceBasis;
        const rows = await db<{ id: number; materialId: number; baseQtyMilli: number; priceCents: number; factorMilli: number; purchaseUnit: string; inventoryUnit: string }[]>`
          -- 还能收的按「订购 − 部门终止」算（docs/DEPT_ITEMS.md 第 4 节）
          SELECT id, material_id, base_qty_milli - stopped_milli AS base_qty_milli, price_cents, factor_milli, purchase_unit, inventory_unit
          FROM purchase_order_lines WHERE po_id = ${body.purchaseOrderId}`;
        poLines = new Map(rows.map((r) => [r.id, r]));
        received = await receivedByPoLine(db, body.purchaseOrderId, existing?.id ?? null);
        // 另加采购单以外的物品（IB7）等于这几行按库管入库收：库存设置里关掉库管入库后不能另加（基线 #332 ib7-po-extra-line）
        if (!settings.directReceipt && body.lines.some((l) => l.poLineId === null)) {
          throw unprocessable('DIRECT_RECEIPT_OFF', '库管入库已在库存设置里关掉：采购单以外的物品不能另加，请让采购补开采购单后按采购单收货');
        }
        poMaterialIds = new Set(rows.map((r) => Number(r.materialId)));
      }
      // 逐行核对仓库、货架位置与扫到的条码（2026-12-07 库存入库优化 P02、P03）：有问题的行一起列出行号，整单不保存
      const problems = [...receiptLineProblems(wh?.id ?? CENTRAL_WAREHOUSE_ID, body.lines), ...(await barcodeProblems(db, body.lines))].sort((a, b) => a.row - b.row);
      if (problems.length > 0) throw rowProblemsError(problems);
      // 没有采购单的行、请求里没带单价的（店主 2026-12-13：登记收货的页面不填、不显示单价，docs/ERP_SUPPLY_1209.md 第 22 节）：
      // 修改已有的单沿用这张单上同一样物料原来的单价（采购登记或导入时带的成交价不被冲掉），其余取物料档案的参考价；
      // 都没有的拒绝，不按 0 入账（应付与成本会记错）。
      // 同一样物料可以有几行、各是各的价（导入、采购登记的）：编辑页带着原明细编号（lineId，#549）的按编号对上原来那一行，
      // 删掉同一样物料中间的一行，后面的行照旧是自己的价；不带编号或对不上的，按「这样物料没有采购单的第几行」对上原来的第几行，不合成一个价
      // （Codex 审查 1875829：只改备注再保存，两行都变成第一行的价）；比原来多出来的行沿用这样物料原来最后一行的价。
      const priorPrices = new Map<number, (number | null)[]>();
      for (const x of existing?.noPoPrices ?? []) priorPrices.set(x.materialId, [...(priorPrices.get(x.materialId) ?? []), x.priceCents]);
      const priorLines = new Map((existing?.noPoPrices ?? []).map((x) => [x.id, x]));
      /** 按原明细编号对上的原来那一行：只认这张单上、同一样物料、没有采购单的 */
      const priorLineOf = (l: { lineId: number | null; materialId: number }) => {
        const x = l.lineId === null ? undefined : priorLines.get(l.lineId);
        return x && x.materialId === l.materialId ? x : undefined;
      };
      const nthNoPo = new Map<number, number>();
      const noPoOrdinal = body.lines.map((l) => {
        if (l.poLineId !== null) return -1;
        const k = nthNoPo.get(l.materialId) ?? 0;
        nthNoPo.set(l.materialId, k + 1);
        return k;
      });
      const priorPriceOf = (materialId: number, k: number): number | null => {
        const list = priorPrices.get(materialId) ?? [];
        return list.length && k >= 0 ? (list[Math.min(k, list.length - 1)] ?? null) : null;
      };
      let amount = 0;
      const prepared = body.lines.map((l, i) => {
        const m = mats.get(l.materialId)!;
        checkDecimals(m, l.deliveredMilli, '送达数量');
        checkDecimals(m, l.acceptedMilli, '合格实收数量');
        if (l.acceptedMilli > l.deliveredMilli) throw badRequest(`「${m.name}」合格实收不能多于送达数量`);
        checkDecimals(m, l.holdMilli, '待判数量');
        if (l.acceptedMilli + l.holdMilli > l.deliveredMilli) throw badRequest(`「${m.name}」合格实收加待判不能多于送达数量`);
        const rejected = l.deliveredMilli - l.acceptedMilli - l.holdMilli;
        if (rejected > 0 && !l.rejectReason) throw badRequest(`「${m.name}」有拒收，请填写拒收原因`);
        checkDecimals(m, l.redeliverMilli, '待补数量');
        if (l.redeliverMilli > rejected) throw badRequest(`「${m.name}」待补不能多于拒收数量`);
        let price = l.priceCents;
        let paperPrice: number | null = null;
        let factor = m.purchaseFactorMilli;
        let purchaseUnit = m.purchaseUnit;
        let inventoryUnit = m.inventoryUnit;
        // 关联采购单时也能追加采购单以外的物品（2026-12-07 库存入库优化 IB7）：不带采购单行的不占采购单的未到数量，
        // 单价带了按带的（急采、导入），没带按参考价（2026-12-13）
        if (body.purchaseOrderId && l.poLineId !== null) {
          const pl = poLines.get(l.poLineId);
          if (!pl || pl.materialId !== m.id) throw unprocessable('PO_LINE_MISMATCH', `「${m.name}」不在这张采购单里，请另做直接收货`);
          const got = received.get(pl.id) ?? 0;
          const remaining = receiptRoom(m, pl.baseQtyMilli, got, settings.weighTolerancePct);
          if (l.acceptedMilli > remaining) {
            throw unprocessable('RECEIPT_EXCEEDS_ORDER', receiptExceedsMessage(m, pl.inventoryUnit, pl.baseQtyMilli, got, remaining, settings.weighTolerancePct), {
              materialId: m.id,
              remainingMilli: remaining,
            });
          }
          // 关联采购单时，价格、单位与换算以采购单为准
          price = pl.priceCents;
          paperPrice = l.paperPriceCents === pl.priceCents ? null : l.paperPriceCents;
          factor = pl.factorMilli;
          purchaseUnit = pl.purchaseUnit;
          inventoryUnit = pl.inventoryUnit;
        } else if (poMaterialIds.has(m.id)) {
          throw unprocessable('PO_LINE_REQUIRED', `「${m.name}」在这张采购单里，请在采购单带出的那一行收（按采购单的单价、不超过未到数量）`, { materialId: m.id });
        } else if (price === null) {
          // 急采是采购登记的，照旧要填成交价；别的没填的由系统取
          if (body.urgent) throw badRequest(`「${m.name}」请填写成交价（每${m.purchaseUnit}）`);
          const prior = priorLineOf(l);
          price = (prior ? prior.priceCents : priorPriceOf(m.id, noPoOrdinal[i]!)) ?? m.refPriceCents;
          if (price === null) {
            throw unprocessable(
              'RECEIPT_PRICE_UNKNOWN',
              `「${m.name}」没有采购单，物料档案里也没有参考价，系统不知道按什么价入账：请让采购先开采购单、再按采购单收货，或在「信息管理 → SKU 维护」里给它填上参考价`,
              { materialId: m.id },
            );
          }
        }
        const amountCents = lineAmountCents(l.acceptedMilli, price!, factor);
        amount += amountCents;
        return {
          ...baseLine(m),
          inventoryUnit,
          purchaseUnit,
          factorMilli: factor,
          qtyMilli: l.acceptedMilli,
          deliveredMilli: l.deliveredMilli,
          rejectedMilli: rejected,
          rejectReason: rejected > 0 ? l.rejectReason : '',
          redeliverMilli: l.redeliverMilli,
          holdMilli: l.holdMilli,
          priceCents: price,
          paperPriceCents: paperPrice,
          amountCents,
          poLineId: body.purchaseOrderId ? l.poLineId : null,
          note: l.note,
          ...expiryOf(m, l),
          ...measureFor(m, l),
          shelf: l.shelf ?? '',
        };
      });
      if (body.purchaseOrderId) {
        const seen = new Set<number>();
        for (const l of prepared) {
          if (l.poLineId === null) continue;
          if (seen.has(l.poLineId)) throw badRequest('同一采购单行在一张收货单里只能出现一次');
          seen.add(l.poLineId);
        }
      }
      if (body.urgent && amount > settings.urgentCapCents) {
        throw unprocessable('URGENT_OVER_CAP', `急采合计 ¥${(amount / 100).toFixed(2)} 超过上限 ${capText}，请先开采购单`, {
          amountCents: amount,
          capCents: settings.urgentCapCents,
        });
      }
      return {
        ...empty,
        supplierId: body.supplierId,
        purchaseOrderId: body.purchaseOrderId,
        handler: body.handler,
        amountCents: amount,
        noPo: !body.purchaseOrderId,
        priceBasis,
        urgent: body.urgent,
        urgentCapCents: body.urgent ? settings.urgentCapCents : null,
        direct: body.direct,
        coAcceptorId,
        lines: prepared,
      };
    }
  }
}

async function insertLines(tx: Tx, docId: number, lines: PreparedLine[], staffId: number) {
  // 送货单上的价是谁填的：别人改草稿时价没动，还算原来填的人
  const filled = new Map(
    (
      await tx<{ poLineId: number; paperPriceCents: number; paperPriceBy: number }[]>`
        SELECT po_line_id, paper_price_cents, paper_price_by FROM inv_doc_lines WHERE doc_id = ${docId} AND paper_price_cents IS NOT NULL`
    ).map((l) => [Number(l.poLineId), l]),
  );
  const filledBy = (l: PreparedLine) => {
    if (l.paperPriceCents === null || l.paperPriceCents === undefined) return null;
    const old = filled.get(Number(l.poLineId));
    return old && Number(old.paperPriceCents) === l.paperPriceCents ? old.paperPriceBy : staffId;
  };
  await tx`DELETE FROM inv_doc_lines WHERE doc_id = ${docId}`;
  for (const [i, l] of lines.entries()) {
    await tx`
      INSERT INTO inv_doc_lines (doc_id, line_no, material_id, qty_milli, inventory_unit, purchase_unit, factor_milli,
                                 entered_qty_milli, entered_unit, delivered_milli, rejected_milli, reject_reason, redeliver_milli, hold_milli, price_cents,
                                 amount_cents, po_line_id, book_milli, counted_milli, book_move_id, source_line_id, note, diff_reason, diff_note,
                                 batch_no, produced_on, expires_on, measure, shelf, measure_unit, measure_factor_milli, paper_price_cents, paper_price_by)
      VALUES (${docId}, ${i + 1}, ${l.materialId}, ${l.qtyMilli}, ${l.inventoryUnit}, ${l.purchaseUnit}, ${l.factorMilli},
              ${l.enteredQtyMilli}, ${l.enteredUnit}, ${l.deliveredMilli}, ${l.rejectedMilli}, ${l.rejectReason}, ${l.redeliverMilli}, ${l.holdMilli ?? 0}, ${l.priceCents},
              ${l.amountCents}, ${l.poLineId}, ${l.bookMilli}, ${l.countedMilli}, ${l.bookMoveId}, ${l.sourceLineId}, ${l.note},
              ${l.diffReason ?? null}, ${l.diffNote ?? ''}, ${l.batchNo ?? null}, ${l.producedOn ?? null}, ${l.expiresOn ?? null}, ${l.measure ?? null},
              ${l.shelf ?? ''}, ${l.measureUnit ?? null}, ${l.measureFactorMilli ?? null}, ${l.paperPriceCents ?? null}, ${filledBy(l)})`;
  }
}

// ───────────────────────── 生效 ─────────────────────────

/**
 * 单据金额（#18 免确认门槛用）：有金额的按金额；初始库存、报损没有价格，按物料参考价估算；有一行没有参考价返回 null（照旧要确认）。
 */
async function approvalAmount(db: Db, docId: number): Promise<number | null> {
  const lines = await db<{ qtyMilli: number; factorMilli: number; amountCents: number | null; refPriceCents: number | null }[]>`
    SELECT l.qty_milli, l.factor_milli, l.amount_cents, m.ref_price_cents
    FROM inv_doc_lines l JOIN materials m ON m.id = l.material_id WHERE l.doc_id = ${docId}`;
  let total = 0;
  for (const l of lines) {
    if (l.amountCents !== null) total += l.amountCents;
    else if (l.refPriceCents !== null) total += lineAmountCents(Math.abs(l.qtyMilli), l.refPriceCents, l.factorMilli);
    else return null;
  }
  return total;
}

/** 盘点单里的「大差异」行（v0.7.30，A8）：差异超过账面的 2% 或差异金额超过 ¥500（「库存规则」里可改） */
async function bigCountLines(db: Db, docId: number) {
  const settings = await loadInventorySettings(db);
  const lines = await db<
    { id: number; name: string; qtyMilli: number; bookMilli: number | null; factorMilli: number; refPriceCents: number | null; diffReason: string | null; diffNote: string; mode: ManageMode }[]
  >`
    SELECT l.id, m.name, l.qty_milli, l.book_milli, l.factor_milli, m.ref_price_cents, l.diff_reason, l.diff_note, ${manageModeSql(db)} AS mode
    FROM inv_doc_lines l JOIN materials m ON m.id = l.material_id LEFT JOIN material_categories mc ON mc.id = m.category_id
    WHERE l.doc_id = ${docId} AND l.qty_milli <> 0 ORDER BY l.line_no`;
  return lines.filter((l) =>
    isBigVariance(Number(l.bookMilli ?? 0), l.qtyMilli, l.refPriceCents === null ? null : lineAmountCents(Math.abs(l.qtyMilli), Number(l.refPriceCents), l.factorMilli), settings, l.mode),
  );
}

/** 有大差异的行，提交时必须写原因类别与说明（v0.7.30，A8；COUNT_REASON_REQUIRED） */
async function assertCountReasons(db: Db, docId: number) {
  const missing = (await bigCountLines(db, docId)).filter((l) => !l.diffReason || l.diffReason === 'pending' || l.diffNote.trim().length < 2);
  if (missing.length === 0) return;
  const settings = await loadInventorySettings(db);
  throw unprocessable(
    'COUNT_REASON_REQUIRED',
    `「${missing.map((l) => l.name).join('、')}」是大差异（超过账面的 ${settings.countBigPct}% 或差异金额超过 ¥${(settings.countBigCents / 100).toFixed(0)}），请选原因类别并写说明（至少 2 个字）`,
    { lineIds: missing.map((l) => Number(l.id)) },
  );
}

async function countHasDiffs(db: Db, docId: number): Promise<boolean> {
  const [row] = await db<{ diffs: number }[]>`SELECT count(*) AS diffs FROM inv_doc_lines WHERE doc_id = ${docId} AND qty_milli <> 0`;
  return (row?.diffs ?? 0) > 0;
}

async function needsApproval(db: Db, docId: number, type: InvDocType, doc?: { warehouseId: number | null; urgent: boolean }): Promise<boolean> {
  const settings = await loadInventorySettings(db);
  const rules = settings.approvalRules;
  // 急采：仓库到部门验收、确认后才生效（#19）
  if (type === 'receipt' && doc?.urgent) return true;
  // 部门小仓的盘点差异由部门自己管：提交即生效（#17，待确认）；有「大差异」行的要审批（v0.7.30，A8）
  if (type === 'count' && doc?.warehouseId && doc.warehouseId !== CENTRAL_WAREHOUSE_ID) return (await bigCountLines(db, docId)).length > 0;
  switch (type) {
    // #18：设为需要确认的单据，金额不超过免确认门槛的提交即生效（v0.7.12）
    case 'opening':
      return rules.opening && overThreshold(settings, await approvalAmount(db, docId));
    case 'damage':
      return rules.damage && overThreshold(settings, await approvalAmount(db, docId));
    case 'supplier_return':
      return rules.supplier_return && overThreshold(settings, await approvalAmount(db, docId));
    case 'count':
      // 没有差异的盘点不需要调整，直接生效
      return countHasDiffs(db, docId);
    default:
      return false;
  }
}

interface LineRow {
  id: number;
  materialId: number;
  qtyMilli: number;
  amountCents: number | null;
  poLineId: number | null;
  sourceLineId: number | null;
  bookMoveId: number | null;
  diffReason: CountReason | 'pending' | null;
}

/** 总仓的货变了以后怎么重算申购留的货（docs/DEPT_ASSETS.md 第 7 节） */
interface HoldMode {
  /** 库管自己开领料单：会用掉留给别人的就拦下，写了原因的照办 */
  strict?: boolean;
  takeReason?: string;
  /** 从申购发的货：调用方记完发配再结算 */
  defer?: boolean;
}
interface ConfirmOptions {
  countReasons?: Record<string, CountReason>;
  holds?: HoldMode;
}

/** 让单据生效：写库存流水（与应付流水），状态改为已生效。调用方已锁定单据行。 */
async function confirmDoc(tx: Tx, doc: DocRow & { docNo: string; amountCents: number }, actor: Actor, opts: ConfirmOptions = {}) {
  // 验收拍照（8.3.13 FR-07）：确认收货时至少几张照片（门店基本规则，默认 1、0 = 免拍）；导入的历史收货单不要
  if (doc.docType === 'receipt') {
    const [r] = await tx<{ imported: boolean; photos: number }[]>`
      SELECT (import_id IS NOT NULL OR ledger_import_id IS NOT NULL) AS imported,
             (SELECT count(*)::int FROM inv_doc_attachments a WHERE a.doc_id = ${doc.id} AND a.image_id IS NOT NULL) AS photos
      FROM inv_docs WHERE id = ${doc.id}`;
    const { receiptPhotosMin } = await loadSettings(tx);
    if (r && !r.imported && r.photos < receiptPhotosMin) {
      throw unprocessable('RECEIPT_PHOTOS_REQUIRED', `确认收货要至少 ${receiptPhotosMin} 张验收照片（现在 ${r.photos} 张）：拍照或从相册传好再确认`);
    }
  }
  const lines = await tx<LineRow[]>`
    SELECT id, material_id, qty_milli, amount_cents, po_line_id, source_line_id, book_move_id, diff_reason
    FROM inv_doc_lines WHERE doc_id = ${doc.id} ORDER BY line_no`;

  // 锁顺序：原单 / 采购单 → 物料（与其他单据一致，避免死锁）
  if (doc.sourceDocId) {
    const [src] = await tx<{ status: string; warehouseId: number | null }[]>`SELECT status, warehouse_id FROM inv_docs WHERE id = ${doc.sourceDocId} FOR UPDATE`;
    if (src?.status !== 'confirmed') throw conflict('SOURCE_NOT_CONFIRMED', '原单已冲销或未生效，不能继续');
    // 领料退回、退供应商动的仓跟原单走（迁移前的领料没进部门小仓，退回只进总仓）
    if ((src.warehouseId ?? null) !== (doc.warehouseId ?? null)) {
      throw conflict('SOURCE_WAREHOUSE_MISMATCH', '这张单与原单不在同一个仓，请撤回后按原单重新登记');
    }
  }
  if (doc.purchaseOrderId) {
    const [po] = await tx<{ status: string }[]>`SELECT status FROM purchase_orders WHERE id = ${doc.purchaseOrderId} FOR UPDATE`;
    if (po?.status !== 'approved') throw conflict('PO_NOT_APPROVED', '采购单已关闭或未确认，不能收货');
    // prepare 读取后，采购可能已完成改版。取得采购单锁后复核完整快照，不能只检查余量。
    const [stale] = await tx<{ changed: boolean }[]>`
      SELECT (d.supplier_id IS DISTINCT FROM p.supplier_id OR d.price_basis IS DISTINCT FROM p.price_basis
        OR EXISTS (
          SELECT 1 FROM inv_doc_lines l LEFT JOIN purchase_order_lines pl ON pl.id = l.po_line_id AND pl.po_id = p.id
          WHERE l.doc_id = d.id AND l.po_line_id IS NOT NULL AND (pl.id IS NULL OR
            (l.material_id, l.price_cents, l.factor_milli, l.purchase_unit, l.inventory_unit)
            IS DISTINCT FROM (pl.material_id, pl.price_cents, pl.factor_milli, pl.purchase_unit, pl.inventory_unit))
        )) AS changed
      FROM inv_docs d JOIN purchase_orders p ON p.id = d.purchase_order_id WHERE d.id = ${doc.id}`;
    if (stale?.changed) throw conflict('PO_RECEIPT_STALE', '采购单内容已变化，请重新打开收货单，按最新采购单核对后再提交');
  }
  // 直接收进部门小仓的：对应的申购行在锁物料之前锁好，生效以后算给到了部门
  const direct = doc.docType === 'receipt' && doc.purchaseOrderId && doc.warehouseId !== null ? await lockDirectLines(tx, doc.id) : [];
  const mats = await lockMaterials(
    tx,
    lines.map((l) => l.materialId),
  );
  // v0.7.11 两级库存：这张单动的仓（迁移前的领料、退回为空，只动总仓）
  const wh = doc.warehouseId === null ? null : await warehouseRef(tx, doc.warehouseId);
  const whId = wh?.id ?? CENTRAL_WAREHOUSE_ID;
  const isDept = whId !== CENTRAL_WAREHOUSE_ID;
  if (isDept) await lockDeptWarehouse(tx, whId);
  const ref = (l: LineRow, moveType: Parameters<typeof applyMove>[3]['moveType'], warehouseId = whId) => ({
    moveType,
    docId: doc.id,
    lineId: l.id,
    docDate: doc.docDate,
    operatorId: actor.id,
    warehouseId,
    warehouseName: warehouseId === CENTRAL_WAREHOUSE_ID ? '总仓' : wh?.name,
  });
  const assertEnough = async (warehouseId: number, outs: { materialId: number; qtyMilli: number }[]) => {
    if (warehouseId === CENTRAL_WAREHOUSE_ID) assertEnoughStock(mats, outs);
    else await assertEnoughDeptStock(tx, warehouseId, wh?.name ?? '部门小仓', mats, outs);
  };
  // 台面日耗品（#14，v0.7.13）：部门小仓不登记它的初始库存、耗用、报损、盘点，也不能退回（物料可能在单据提交后才改成台面日耗品）
  if (isDept && ['opening', 'direct_use', 'damage', 'count'].includes(doc.docType)) assertNoCounterUse(mats, 'dept', 'confirm');
  if (doc.docType === 'issue_return' && isDept) assertNoCounterUse(mats, 'return', 'confirm');
  /** 领料、急采进部门小仓的台面日耗品，在同一张单里接着记一笔部门小仓的「耗用」流水，结存回到 0 */
  const consumeCounterUse = async (ls: LineRow[]) => {
    for (const l of ls) {
      const m = mats.get(l.materialId)!;
      if (m.counterUse && l.qtyMilli > 0) await applyMove(tx, m, -l.qtyMilli, ref(l, 'direct_use', whId));
    }
  };
  // 收货与退货记下结算方式（v0.7.7）：挂账记应付；现付的货款走费用报销，不记应付
  let settlement: SupplierSettlement | null = null;
  // 退供应商：扣款抵了原收货单多少（v0.7.12）
  let returnApplied: number | null = null;

  switch (doc.docType) {
    case 'opening': {
      // 每个仓每个物料只能录入一次初始库存（这个仓已有流水或结存时用盘点调整）
      const dept = isDept
        ? await deptBalances(
            tx,
            whId,
            lines.map((l) => l.materialId),
          )
        : null;
      for (const l of lines) {
        const [other] = await tx<{ count: number }[]>`
          SELECT count(*) AS count FROM stock_moves sm JOIN inv_docs d ON d.id = sm.doc_id
          WHERE sm.material_id = ${l.materialId} AND sm.warehouse_id = ${whId} AND NOT (d.doc_type = 'opening' AND d.status = 'voided')`;
        const m = mats.get(l.materialId)!;
        const balance = dept ? dept.get(l.materialId)!.stockMilli : m.stockMilli;
        if ((other?.count ?? 0) > 0 || balance !== 0) {
          throw conflict('OPENING_EXISTS', `「${m.name}」在${isDept ? wh!.name : '总仓'}已有库存记录，不能再录入初始库存；请用盘点调整`);
        }
        await applyMove(tx, m, l.qtyMilli, ref(l, 'opening'));
      }
      break;
    }
    case 'receipt': {
      if (doc.purchaseOrderId) {
        const poRows = await tx<{ id: number; materialId: number; baseQtyMilli: number }[]>`
          SELECT id, material_id, base_qty_milli - stopped_milli AS base_qty_milli FROM purchase_order_lines WHERE po_id = ${doc.purchaseOrderId}`;
        const ordered = new Map(poRows.map((r) => [r.id, r.baseQtyMilli]));
        const poMaterialIds = new Set(poRows.map((r) => Number(r.materialId)));
        const received = await receivedByPoLine(tx, doc.purchaseOrderId, doc.id);
        const { weighTolerancePct } = await loadInventorySettings(tx);
        // 采购单以外追加的行（2026-12-07 IB7）不占采购单的未到数量；但不能是采购单里有的物料（保存后采购单改版加了它也一样）
        for (const l of lines) {
          if (l.poLineId === null) {
            if (poMaterialIds.has(l.materialId)) {
              throw conflict('PO_RECEIPT_STALE', `「${mats.get(l.materialId)!.name}」在这张采购单里，不能当采购单以外的物品另收；请重新打开收货单，在采购单带出的那一行收`);
            }
            continue;
          }
          const m = mats.get(l.materialId)!;
          const orderedMilli = ordered.get(l.poLineId) ?? 0;
          const got = received.get(l.poLineId) ?? 0;
          const remaining = receiptRoom(m, orderedMilli, got, weighTolerancePct);
          if (l.qtyMilli > remaining) {
            throw conflict('RECEIPT_EXCEEDS_ORDER', receiptExceedsMessage(m, m.inventoryUnit, orderedMilli, got, remaining, weighTolerancePct));
          }
        }
      }
      if (doc.urgent) {
        // 急采：仓库确认时按当时的上限再核对一次（#19）
        const cap = (await loadInventorySettings(tx)).urgentCapCents;
        if (doc.amountCents > cap) {
          throw conflict('URGENT_OVER_CAP', `急采合计 ¥${(doc.amountCents / 100).toFixed(2)} 超过现在的上限 ¥${(cap / 100).toFixed(2)}，请退回部门改开采购单`);
        }
        // 8.1.10 急采后补合同（CK18）：生效时合计达到「急采补合同金额」的记下要补合同；生效时定下，以后改金额线不影响
        const minCents = (await loadPurchaseRules(tx)).urgentContractMinCents;
        if (minCents > 0 && doc.amountCents >= minCents) await tx`UPDATE inv_docs SET needs_contract = true WHERE id = ${doc.id}`;
      }
      // 按采购单收货进总仓；急采进部门小仓
      // 成本（8.0.20）：按这一行的金额入库，重算平均成本
      for (const l of lines) await applyMove(tx, mats.get(l.materialId)!, l.qtyMilli, { ...ref(l, 'receipt'), valueCents: l.amountCents });
      // 急采的台面日耗品：进部门小仓即算耗用（#14，v0.7.13）
      if (isDept) await consumeCounterUse(lines);
      // 按采购单收货：跟着这张采购单的结算方式（第一张收货或已有的报销定下的，供应商改了设置也不变）
      if (doc.purchaseOrderId) settlement = await poSettlement(tx, doc.purchaseOrderId);
      else {
        const [sup] = await tx<{ settlement: SupplierSettlement }[]>`SELECT settlement FROM suppliers WHERE id = ${doc.supplierId}`;
        // 部门自己买的没有供应商（部门入库，迁移 1114）：按现付，不记应付，钱走报销
        settlement = sup?.settlement ?? 'cash';
      }
      if (doc.amountCents > 0 && settlement === 'credit') {
        await tx`
          INSERT INTO ap_entries (supplier_id, entry_type, amount_delta_cents, inv_doc_id, entry_date, operator_id)
          VALUES (${doc.supplierId}, 'receipt', ${doc.amountCents}, ${doc.id}, ${doc.docDate}, ${actor.id})`;
      }
      break;
    }
    case 'issue': {
      // 领料（#13、#17）：总仓出、部门小仓进；迁移前的领料（没有仓）只出总仓
      assertEnoughStock(mats, lines);
      for (const l of lines) {
        await applyMove(tx, mats.get(l.materialId)!, -l.qtyMilli, ref(l, 'issue', CENTRAL_WAREHOUSE_ID));
        if (wh) await applyMove(tx, mats.get(l.materialId)!, l.qtyMilli, ref(l, 'issue', wh.id));
      }
      // 台面日耗品：领到部门即算耗用（#14，v0.7.13）；迁移前的领料没有仓，不动
      if (wh) await consumeCounterUse(lines);
      break;
    }
    case 'direct_use':
    case 'damage': {
      await assertEnough(whId, lines);
      const moveType = doc.docType;
      for (const l of lines) await applyMove(tx, mats.get(l.materialId)!, -l.qtyMilli, ref(l, moveType));
      break;
    }
    case 'issue_return':
    case 'supplier_return': {
      // 在原单锁内复核可退数量（只算已生效的退回 / 退货）
      const srcLines = new Map((await tx<{ id: number; qtyMilli: number }[]>`SELECT id, qty_milli FROM inv_doc_lines WHERE doc_id = ${doc.sourceDocId}`).map((r) => [r.id, r.qtyMilli]));
      const done = await tx<{ sourceLineId: number; qty: number }[]>`
        SELECT l.source_line_id, sum(l.qty_milli) AS qty FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id
        WHERE d.source_doc_id = ${doc.sourceDocId} AND d.status = 'confirmed' AND d.id <> ${doc.id}
        GROUP BY l.source_line_id`;
      const doneMap = new Map(done.map((r) => [r.sourceLineId, r.qty]));
      // 部门退库开出的没有原领料单（东西可能是初始库存、急采、自购来的）：只核对部门小仓够不够
      for (const l of doc.deptReturnId ? [] : lines) {
        const remaining = (srcLines.get(l.sourceLineId!) ?? 0) - (doneMap.get(l.sourceLineId!) ?? 0);
        if (l.qtyMilli > remaining) {
          const m = mats.get(l.materialId)!;
          throw conflict('RETURN_EXCEEDS_SOURCE', `「${m.name}」最多还能退 ${formatQty(Math.max(0, remaining))} ${m.inventoryUnit}`);
        }
      }
      if (doc.docType === 'issue_return') {
        // 退回：部门小仓出、总仓进；迁移前的领料没进部门小仓，退回只进总仓
        if (wh) await assertEnough(wh.id, lines);
        for (const l of lines) {
          if (wh) await applyMove(tx, mats.get(l.materialId)!, -l.qtyMilli, ref(l, 'issue_return', wh.id));
          await applyMove(tx, mats.get(l.materialId)!, l.qtyMilli, ref(l, 'issue_return', CENTRAL_WAREHOUSE_ID));
        }
      } else {
        await assertReturnPrices(tx, doc.id, false);
        // 退供应商：从原收货单的仓出（急采的从部门小仓出）
        await assertEnough(whId, lines);
        for (const l of lines) await applyMove(tx, mats.get(l.materialId)!, -l.qtyMilli, { ...ref(l, 'supplier_return'), valueCents: l.amountCents });
        // 退货跟着原收货单的结算方式：现付的收货没记应付，退货也不记应付扣款（供应商退款在 RQ-002 做）
        const [src] = await tx<{ settlement: SupplierSettlement | null }[]>`SELECT settlement FROM inv_docs WHERE id = ${doc.sourceDocId}`;
        settlement = src?.settlement ?? 'credit';
        if (doc.amountCents > 0 && settlement === 'credit') {
          await tx`
            INSERT INTO ap_entries (supplier_id, entry_type, amount_delta_cents, inv_doc_id, entry_date, operator_id)
            VALUES (${doc.supplierId}, 'supplier_return', ${-doc.amountCents}, ${doc.id}, ${doc.docDate}, ${actor.id})`;
          // 先抵原收货单还没付、也没在待确认付款里的部分（原单已在上面锁住，与付款、核销串行）；多出来的是退货余额（#20、#25）
          const [open] = await tx<{ openCents: number }[]>`
            SELECT x.amount_cents
              - coalesce((SELECT sum(r.return_applied_cents) FROM inv_docs r
                          WHERE r.source_doc_id = x.id AND r.doc_type = 'supplier_return' AND r.status = 'confirmed' AND r.id <> ${doc.id}), 0)
              - coalesce((SELECT sum(pa.amount_cents) FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
                          WHERE pa.receipt_doc_id = x.id AND p.status IN ('confirmed', 'submitted')), 0)
              - coalesce((SELECT sum(ol.amount_cents) FROM ap_offset_lines ol JOIN ap_offsets o ON o.id = ol.offset_id
                          WHERE ol.receipt_doc_id = x.id AND o.status = 'confirmed'), 0) AS open_cents
            FROM inv_docs x WHERE x.id = ${doc.sourceDocId}`;
          returnApplied = Math.max(0, Math.min(doc.amountCents, open?.openCents ?? 0));
        } else {
          // 现付供应商的退货不记应付，整笔等供应商退款；金额为 0 的没有可退的
          returnApplied = 0;
        }
      }
      break;
    }
    case 'count': {
      // 记下账面数之后又有收发：不能用旧盘点结果覆盖新变动，需要重新核对（按盘点的仓）
      const dept = isDept
        ? await deptBalances(
            tx,
            whId,
            lines.map((l) => l.materialId),
          )
        : null;
      const lastMove = (mid: number) => (dept ? dept.get(mid)!.lastMoveId : mats.get(mid)!.lastMoveId);
      const stale = lines.filter((l) => l.bookMoveId !== lastMove(l.materialId));
      if (stale.length > 0) {
        throw conflict('COUNT_STALE', `盘点后又有收发：${stale.map((l) => mats.get(l.materialId)!.name).join('、')}，请重新核对账面数后再确认`, {
          materialIds: stale.map((l) => l.materialId),
        });
      }
      for (const l of lines) {
        if (l.qtyMilli === 0) continue;
        // 确认时选的原因 → 提交时写的原因（v0.7.30）→ 部门小仓的差异默认算「耗用」（客用、日耗品用掉的），总仓默认「不明差异」
        const submitted = l.diffReason && l.diffReason !== 'pending' ? l.diffReason : null;
        const reason = opts.countReasons?.[String(l.id)] ?? submitted ?? (isDept ? 'consumed' : 'unknown');
        await tx`UPDATE inv_doc_lines SET diff_reason = ${reason} WHERE id = ${l.id}`;
        await applyMove(tx, mats.get(l.materialId)!, l.qtyMilli, ref(l, 'count_adjust'));
      }
      break;
    }
  }

  await tx`
    UPDATE inv_docs SET status = 'confirmed', confirmed_by = ${actor.id}, confirmed_at = now(), settlement = ${settlement},
           return_applied_cents = coalesce(${returnApplied}::bigint, return_applied_cents),
           submitted_by = coalesce(submitted_by, ${actor.id}), submitted_at = coalesce(submitted_at, now()), updated_at = now()
    WHERE id = ${doc.id}`;
  if (doc.docType === 'receipt') await afterReceiptConfirmed(tx, doc.id, actor);
  if (direct.length) {
    await recordDirectReceipt(tx, doc.id, direct, actor.id);
    await settleHolds(tx, [...mats.keys()], { cause: 'issue', actorId: actor.id, touched: direct });
  }
  // 申购留的货（docs/DEPT_ASSETS.md 第 7 节）：到货先补给先申请的；货被用掉的从最后提交的往前减
  if (!opts.holds?.defer && (!isDept || doc.docType === 'issue' || doc.docType === 'issue_return')) {
    if (doc.docType === 'receipt' && doc.purchaseOrderId) await resumeBoughtHolds(tx, doc.purchaseOrderId);
    await settleHolds(tx, [...mats.keys()], {
      cause: 'stock',
      actorId: actor.id,
      strict: doc.docType === 'issue' && opts.holds?.strict,
      takeReason: opts.holds?.takeReason,
    });
  }
}

async function lockDoc(tx: Tx, docId: number) {
  const [doc] = await tx<(DocRow & { docNo: string; amountCents: number })[]>`
    SELECT id, doc_no, doc_type, status, doc_date, supplier_id, purchase_order_id, department_id, source_doc_id,
           warehouse_id, urgent, urgent_approved_at, amount_cents, created_by, submitted_by, supplier_answer_date, dept_return_id
    FROM inv_docs WHERE id = ${docId} FOR UPDATE`;
  if (!doc) throw notFound('单据不存在');
  return doc;
}

/**
 * 提交：不需要确认的单据直接生效；需要确认时进入待确认，提交人有确认权限且选择 approveNow 时一并确认。
 * v0.7.30 起报损、退供应商、初始库存、盘点走审批中心：命中审批规则的按规则的审批链，没有命中按现在的开关与门槛（默认规则）。
 */
async function submitLocked(tx: Tx, doc: DocRow & { docNo: string; amountCents: number }, actor: Actor, approveNow: boolean, timeZone: string, holds?: HoldMode) {
  if (doc.status === 'submitted' || doc.status === 'awaiting_supplier' || doc.status === 'confirmed') return; // 幂等
  if (doc.status !== 'draft' && doc.status !== 'returned') throw conflict('INVALID_STATE', '单据当前状态不能提交');
  if (doc.urgent) {
    // 急采（8.0.1 采购组整改 05，CG05）：按金额分级审批（审批中心「急采」），批了以后仓库到部门验收才进小仓
    if (approveNow) throw badRequest('急采要按金额分级审批，不能提交时一并确认');
    const plan = await urgentPlan(tx, Number(doc.amountCents));
    await tx`
      UPDATE inv_docs SET status = 'submitted', submitted_by = ${actor.id}, submitted_at = now(), returned_reason = NULL, urgent_approved_at = NULL, updated_at = now()
      WHERE id = ${doc.id}`;
    await logApproval(tx, 'inv_doc', doc.id, 'submit', actor.id);
    const r = await submitForApproval(tx, 'inv_doc', doc.id, { actor, timeZone }, { fallback: true, defaultPlan: plan });
    if (r.outcome === 'effective') await tx`UPDATE inv_docs SET urgent_approved_at = now() WHERE id = ${doc.id}`;
    return;
  }
  if (doc.docType === 'count') {
    const whId = doc.warehouseId ?? CENTRAL_WAREHOUSE_ID;
    const stale = await tx<{ name: string }[]>`
      SELECT m.name FROM inv_doc_lines l JOIN materials m ON m.id = l.material_id
      LEFT JOIN warehouse_stock ws ON ws.warehouse_id = ${whId} AND ws.material_id = l.material_id
      WHERE l.doc_id = ${doc.id}
        AND l.book_move_id IS DISTINCT FROM CASE WHEN ${whId !== CENTRAL_WAREHOUSE_ID} THEN ws.last_move_id ELSE m.last_move_id END`;
    if (stale.length) {
      throw conflict('COUNT_STALE', `盘点后又有收发：${stale.map((s) => s.name).join('、')}。请先「按最新账面重新核对」，确认实盘数后再提交`);
    }
    await assertCountReasons(tx, doc.id);
  }
  if (doc.docType === 'supplier_return') {
    // 锁住原收货单再核对价：与采购确认入库价格串行
    await tx`SELECT id FROM inv_docs WHERE id = ${doc.sourceDocId} FOR UPDATE`;
    await assertReturnPrices(tx, doc.id, true);
  }
  const approval = await needsApproval(tx, doc.id, doc.docType, doc);
  await tx`UPDATE inv_docs SET status = 'submitted', submitted_by = ${actor.id}, submitted_at = now(), returned_reason = NULL, updated_at = now() WHERE id = ${doc.id}`;
  await logApproval(tx, 'inv_doc', doc.id, 'submit', actor.id);
  if (inApprovalCenter(doc) && !(doc.docType === 'count' && !(await countHasDiffs(tx, doc.id)))) {
    // 没有差异的盘点不用调整，直接生效（不看审批规则）
    if (approveNow && !can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认这类单据，请提交给负责人');
    const r = await submitForApproval(tx, 'inv_doc', doc.id, { actor, timeZone }, { fallback: approval, approveNow });
    if (r.outcome === 'effective') {
      await afterApproval(tx, { ...doc, status: 'submitted' }, actor);
      if (!r.skipped) await logApproval(tx, 'inv_doc', doc.id, 'approve', actor.id);
    }
  } else if (!approval) {
    await afterApproval(tx, { ...doc, status: 'submitted' }, actor, { holds });
  } else if (approveNow) {
    if (!can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认这类单据，请提交给负责人');
    if (doc.urgent && actor.role !== 'owner') throw forbidden('急采要由另一个人（仓库）到部门验收后确认');
    await afterApproval(tx, { ...doc, status: 'submitted' }, actor);
    await logApproval(tx, 'inv_doc', doc.id, 'approve', actor.id);
  }
}

/** 不用确认或负责人确认之后：退供应商先等供应商同意（#20，v0.7.12），其他单据直接生效 */
async function afterApproval(tx: Tx, doc: DocRow & { docNo: string; amountCents: number }, actor: Actor, opts: ConfirmOptions = {}) {
  if (doc.docType === 'supplier_return') {
    // 原收货单还得有效；可退数量在供应商同意、真正出库时再核对一次
    const [src] = await tx<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${doc.sourceDocId}`;
    if (src?.status !== 'confirmed') throw conflict('SOURCE_NOT_CONFIRMED', '原收货单已冲销或未生效，不能退货');
    await tx`UPDATE inv_docs SET status = 'awaiting_supplier', updated_at = now() WHERE id = ${doc.id}`;
    return;
  }
  await confirmDoc(tx, doc, actor, opts);
}

/** 新建单据的那一行（草稿）：新建单据与库管入库台账导入（8.1.9）共用 */
async function insertDocRow(
  tx: Tx,
  body: z.infer<typeof DocBody>,
  prepared: Prepared,
  o: { docNo: string; clientKey: string; staffId: number; importId: number | null; ledgerImportId?: number | null; receiptGroup?: string | null; deptInboundId?: number | null },
) {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, supplier_id, purchase_order_id, department_id, handler,
                          source_doc_id, note, amount_cents, no_po, price_basis, warehouse_id, urgent, urgent_cap_cents,
                          co_acceptor_id, use_purpose, use_handler_id, client_key, created_by, direct, import_id, ledger_import_id, arrived_on, count_locations,
                          receipt_group, dept_inbound_id)
    VALUES (${o.docNo}, ${body.docType}, 'draft', ${body.docDate}, ${prepared.supplierId}, ${prepared.purchaseOrderId},
            ${prepared.departmentId}, ${prepared.handler}, ${prepared.sourceDocId}, ${body.note}, ${prepared.amountCents},
            ${prepared.noPo}, ${prepared.priceBasis}, ${prepared.warehouseId}, ${prepared.urgent}, ${prepared.urgentCapCents},
            ${prepared.coAcceptorId}, ${prepared.usePurpose}, ${prepared.useHandlerId}, ${o.clientKey}, ${o.staffId}, ${prepared.direct}, ${o.importId},
            ${o.ledgerImportId ?? null}, ${body.docType === 'receipt' ? body.arrivedOn : null}, ${countLocationsOf(body)}::text[],
            ${o.receiptGroup ?? null}::uuid, ${o.deptInboundId ?? null})
    RETURNING id`;
  return Number(row!.id);
}

/** 收货单的单号（库管入库台账导入先按日期把单号取好，再锁物料，与新建单据的加锁顺序一致：单号计数 → 物料） */
export const nextReceiptNo = (tx: Tx, docDate: string) => nextDocNo(tx, 'inv_receipt', INV_DOC_META.receipt.prefix, docDate);

/**
 * 库管入库台账导入（8.1.9，docs/ERP_V819.md 第 3.2 节）：在调用方的事务里建一张库管入库并确认入库。
 * 调用方已经取了操作编号与文件的锁、按日期取好单号、按 id 升序锁住这次要动的全部物料（之后每张单再锁同一批物料不会等）。
 */
export async function createImportedReceipt(tx: Tx, deps: Deps, raw: DocBodyInput, actor: Actor, o: { docNo: string; importId: number; note: string }) {
  const body = parse(DocBody, raw);
  if (body.docType !== 'receipt' || !body.direct) throw badRequest('台账导入只生成库管入库');
  const wh = await warehouseOfBody(tx, body);
  await assertCanOperate(tx, actor, body.docType, wh, urgentOf(body));
  const prepared = await prepare(tx, deps, body, null, wh, actor);
  const newId = await insertDocRow(tx, body, prepared, { docNo: o.docNo, clientKey: randomUUID(), staffId: actor.id, importId: o.importId });
  await insertLines(tx, newId, prepared.lines, actor.id);
  await logApproval(tx, 'inv_doc', newId, 'create', actor.id, o.note);
  await submitLocked(tx, await lockDoc(tx, newId), actor, false, deps.config.timezone);
  const [d] = await tx<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${newId}`;
  if (d?.status !== 'confirmed') throw conflict('IMPORT_NOT_CONFIRMED', `${o.docNo} 没能直接入库（按审批规则要确认），台账导入整份没写`);
  return { id: newId, docNo: o.docNo, amountCents: prepared.amountCents };
}

/** 部门领料的单号（出入库台账导入先按日期把单号取好，再锁物料） */
export const nextIssueNo = (tx: Tx, docDate: string) => nextDocNo(tx, 'inv_issue', INV_DOC_META.issue.prefix, docDate);

/**
 * 出入库台账导入（8.1.20，docs/ERP_V8120.md 第 3 节）：在调用方的事务里建一张库管入库或部门领料并马上生效。
 * 调用方已经取了操作编号与文件的锁、按日期取好单号、按 id 升序锁住这次要动的全部物料（之后每张单再锁同一批物料不会等；
 * 部门领料再锁部门小仓的结存行与部门行，与平时登记领料同一顺序）。要审批的（按审批规则）整份不写。
 */
export async function createLedgerDoc(tx: Tx, deps: Deps, raw: DocBodyInput, actor: Actor, o: { docNo: string; ledgerImportId: number; note: string }) {
  const body = parse(DocBody, raw);
  if (!((body.docType === 'receipt' && body.direct) || body.docType === 'issue')) throw badRequest('出入库台账导入只生成库管入库与部门领料');
  const wh = await warehouseOfBody(tx, body);
  await assertCanOperate(tx, actor, body.docType, wh, urgentOf(body));
  const prepared = await prepare(tx, deps, body, null, wh, actor);
  const newId = await insertDocRow(tx, body, prepared, { docNo: o.docNo, clientKey: randomUUID(), staffId: actor.id, importId: null, ledgerImportId: o.ledgerImportId });
  await insertLines(tx, newId, prepared.lines, actor.id);
  await logApproval(tx, 'inv_doc', newId, 'create', actor.id, o.note);
  await submitLocked(tx, await lockDoc(tx, newId), actor, false, deps.config.timezone);
  const [d] = await tx<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${newId}`;
  if (d?.status !== 'confirmed') throw conflict('IMPORT_NOT_CONFIRMED', `${o.docNo} 没能直接生效（按审批规则要负责人确认），出入库台账整份没导入`);
  return { id: newId, docNo: o.docNo, amountCents: prepared.amountCents };
}

/**
 * 核库转领用（8.1.10，docs/ERP_V8110.md 第 2 节）：在调用方的事务里开一张部门领料单并马上生效（总仓出、申请部门的小仓进），
 * 与库管平时登记领料一样，部门之后签收。调用方已经取了操作编号的咨询锁、锁住需求单一行，核对过「核库」权限；
 * 这里照库存单据原来的锁（单号 → 物料按 id 升序 → 部门小仓）。staff 是登记人：核库的库管（部门同意替代时也记提议的库管）。
 */
export async function createRequestIssue(
  tx: Tx,
  deps: Deps,
  o: {
    departmentId: number;
    handler: string;
    note: string;
    lines: { materialId: number; qtyMilli: number; enteredQtyMilli: number | null; enteredUnit: string | null; note: string }[];
    /** 领料单的来源（8.2.32 R1）：核库领用 / 到货补发，来源需求单、需求行与收货单 */
    source: { type: 'stock_check' | 'arrival_reissue'; requestId: number; requestLineId: number | null; receiptDocId: number | null };
    /** 调用方之后还要动留货的别的物料（被替代的、定了转采购的）：和领的一起按 id 升序锁齐，免得和同时提交的申购互相等 */
    alsoLock?: readonly number[];
  },
  staff: Actor,
): Promise<{ id: number; docNo: string }> {
  const docDate = todayIn(deps.config.timezone);
  const body = parse(DocBody, { docType: 'issue', docDate, note: o.note, departmentId: o.departmentId, handler: o.handler.slice(0, 32) || '部门', lines: o.lines });
  if (body.docType !== 'issue') throw badRequest('核库只开部门领料单');
  const wh = await warehouseOfBody(tx, body);
  const prepared = await prepare(tx, deps, body, null, wh, staff);
  const docNo = await nextDocNo(tx, 'inv_issue', INV_DOC_META.issue.prefix, docDate);
  if (o.alsoLock?.length) await lockStock(tx, [...o.alsoLock, ...o.lines.map((l) => l.materialId)]);
  const newId = await insertDocRow(tx, body, prepared, { docNo, clientKey: randomUUID(), staffId: staff.id, importId: null });
  await insertLines(tx, newId, prepared.lines, staff.id);
  await tx`
    INSERT INTO inv_issue_sources (inv_doc_id, source_type, request_id, request_line_id, receipt_doc_id)
    VALUES (${newId}, ${o.source.type}, ${o.source.requestId}, ${o.source.requestLineId}, ${o.source.receiptDocId})`;
  await logApproval(tx, 'inv_doc', newId, 'create', staff.id, o.note);
  // 留货由调用方记完发配以后再结算：这里还不知道发的是哪一行，先算会把它自己的留货当成被别人用掉
  await submitLocked(tx, await lockDoc(tx, newId), staff, false, deps.config.timezone, { defer: true });
  const [d] = await tx<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${newId}`;
  if (d?.status !== 'confirmed') throw conflict('ISSUE_NOT_CONFIRMED', `${docNo} 没能直接生效，核库没有记下，请刷新后重试`);
  return { id: newId, docNo };
}

/**
 * 部门退库（迁移 1083，docs/DEPT_ITEMS.md 第 3 节）：在调用方的事务里开一张领料退回单并马上生效（部门小仓出、总仓进）。
 * 没有原领料单，数量是库管实收的。调用方已经取了操作编号的咨询锁、锁住退库申请一行、核对过库管权限；
 * 这里照库存单据原来的锁（单号 → 物料按 id 升序 → 部门小仓）。以后要改走单据冲销，与平时的领料退回一样。
 */
export async function createDeptReturnDoc(
  tx: Tx,
  deps: Deps,
  o: { returnId: number; departmentId: number; warehouseId: number; handler: string; note: string; lines: { materialId: number; qtyMilli: number; note: string }[] },
  staff: Actor,
): Promise<{ id: number; docNo: string }> {
  const docDate = todayIn(deps.config.timezone);
  const mats = await loadMaterials(
    tx,
    o.lines.map((l) => l.materialId),
  );
  assertUniqueMaterials(o.lines, '退库申请');
  const docNo = await nextDocNo(tx, 'inv_issue_return', INV_DOC_META.issue_return.prefix, docDate);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO inv_docs (doc_no, doc_type, status, doc_date, department_id, handler, note, amount_cents, no_po, price_basis, warehouse_id, client_key, created_by, dept_return_id)
    VALUES (${docNo}, 'issue_return', 'draft', ${docDate}, ${o.departmentId}, ${o.handler.slice(0, 32)}, ${o.note.slice(0, 200)}, 0, false, '', ${o.warehouseId},
            ${randomUUID()}, ${staff.id}, ${o.returnId})
    RETURNING id`;
  const newId = Number(row!.id);
  await insertLines(
    tx,
    newId,
    o.lines.map((l) => ({ ...baseLine(mats.get(l.materialId)!), qtyMilli: l.qtyMilli, note: l.note })),
    staff.id,
  );
  await logApproval(tx, 'inv_doc', newId, 'create', staff.id, o.note);
  await submitLocked(tx, await lockDoc(tx, newId), staff, false, deps.config.timezone);
  const [d] = await tx<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${newId}`;
  if (d?.status !== 'confirmed') throw conflict('RETURN_NOT_CONFIRMED', `${docNo} 没能直接生效，退库没有记下，请刷新后重试`);
  return { id: newId, docNo };
}

/** 部门盘点生成的一张单：有差异的开盘点单，账上没有、补进来的开初始库存单 */
export type CountDocDraft =
  | { docType: 'count'; note: string; lines: { materialId: number; countedMilli: number; expectedBookMilli: number; diffReason: CountReason | null; diffNote: string }[] }
  | { docType: 'opening'; note: string; lines: { materialId: number; qtyMilli: number }[] };

/**
 * 部门按位置盘点的提交（docs/DEPT_ASSETS.md 第 5.1 节）：在调用方的事务里把差异开成盘点单、初始库存单并提交，
 * 谁能登记、大差异要写原因、要不要审批、账面变动（COUNT_STALE）都走这两种单据原来的那一套。
 * 调用方已经取了操作编号的咨询锁、锁住盘点一行；这里照库存单据原来的锁：单号 → 物料（id 升序）→ 部门小仓。
 * materialIds 是这次盘过的全部物料（对得上的也锁）；锁齐以后先 recheck（调用方核对有没有收发），再逐张提交。
 */
export async function createCountDocs(
  tx: Tx,
  deps: Deps,
  o: { warehouseId: number; docs: CountDocDraft[]; materialIds: number[]; approveNow: boolean; recheck: () => Promise<void> },
  actor: Actor,
): Promise<{ id: number; docNo: string; materialIds: number[] }[]> {
  const docDate = todayIn(deps.config.timezone);
  const saved: { id: number; docNo: string; materialIds: number[] }[] = [];
  for (const d of o.docs) {
    const body = parse(DocBody, { ...d, docDate, warehouseId: o.warehouseId });
    const doc = await insertNewDoc(tx, deps, body, randomUUID(), '', actor, undefined, { idempotency: false });
    saved.push({ ...doc, materialIds: d.lines.map((l) => l.materialId) });
  }
  await lockMaterials(tx, o.materialIds);
  await lockDeptWarehouse(tx, o.warehouseId);
  await o.recheck();
  for (const s of saved) await submitLocked(tx, await lockDoc(tx, s.id), actor, o.approveNow, deps.config.timezone);
  return saved;
}

/**
 * 部门入库（迁移 1114，docs/DEPT_ASSETS.md 第 6.2 节）：库管签字，在调用方的事务里开一张进部门小仓的收货单并马上生效。
 * 直接送到部门的照登记收货核对（采购单的未到数量、单价、供应商）；自己买的没有供应商，按登记的金额入账，不记应付。
 * 调用方已经取了操作编号的咨询锁、锁住登记一行、核对过库管权限；这里照库存单据原来的锁（单号 → 采购单 → 物料按 id 升序 → 部门小仓）。
 */
export async function createDeptInboundDoc(
  tx: Tx,
  deps: Deps,
  o: {
    inboundId: number;
    warehouseId: number;
    departmentId: number;
    supplierId: number | null;
    purchaseOrderId: number | null;
    handler: string;
    note: string;
    /** amountCents 只有自己买的有：这一行实收的花了多少 */
    lines: { materialId: number; poLineId: number | null; qtyMilli: number; expiresOn: string | null; priceCents: number | null; paperPriceCents: number | null; amountCents: number | null }[];
  },
  staff: Actor,
): Promise<{ id: number; docNo: string }> {
  const docDate = todayIn(deps.config.timezone);
  const self = o.supplierId === null;
  const body = parse(DocBody, {
    docType: 'receipt',
    docDate,
    note: o.note.slice(0, 200),
    // 自己买的不选供应商：下面不走 prepare 里的供应商核对
    supplierId: o.supplierId,
    purchaseOrderId: o.purchaseOrderId,
    direct: o.purchaseOrderId === null,
    warehouseId: o.warehouseId,
    handler: o.handler.slice(0, 32),
    lines: o.lines.map((l) => ({
      materialId: l.materialId,
      poLineId: l.poLineId,
      deliveredMilli: l.qtyMilli,
      acceptedMilli: l.qtyMilli,
      priceCents: l.priceCents,
      paperPriceCents: l.paperPriceCents,
      expiresOn: l.expiresOn,
    })),
  });
  if (body.docType !== 'receipt') throw badRequest('部门入库只开收货单');
  const wh = await warehouseOfBody(tx, body);
  await assertCanOperate(tx, staff, 'receipt', wh, false);
  let prepared: Prepared;
  if (self) {
    const settings = await loadInventorySettings(tx);
    if (!settings.directReceipt) throw unprocessable('DIRECT_RECEIPT_OFF', '库管入库已在库存设置里关掉，自己买的不能补入库');
    const mats = await loadMaterials(
      tx,
      o.lines.map((l) => l.materialId),
    );
    const lines = body.lines.map((l, i): PreparedLine => {
      const m = mats.get(l.materialId)!;
      checkDecimals(m, l.acceptedMilli, '数量');
      const amountCents = o.lines[i]!.amountCents ?? 0;
      return {
        ...baseLine(m),
        qtyMilli: l.acceptedMilli,
        deliveredMilli: l.deliveredMilli,
        rejectedMilli: 0,
        // 单价只作参考（按采购单位折算、四舍五入），入账按这一行的金额
        priceCents: Number((BigInt(amountCents) * BigInt(m.purchaseFactorMilli) * 2n + BigInt(l.acceptedMilli)) / (BigInt(l.acceptedMilli) * 2n)),
        amountCents,
        note: '',
        ...expiryOf(m, l),
        ...measureFor(m, l),
      };
    });
    prepared = {
      supplierId: null,
      purchaseOrderId: null,
      departmentId: o.departmentId,
      sourceDocId: null,
      handler: body.handler,
      amountCents: lines.reduce((s, l) => s + (l.amountCents ?? 0), 0),
      noPo: true,
      priceBasis: settings.priceBasis,
      warehouseId: o.warehouseId,
      urgent: false,
      urgentCapCents: null,
      direct: true,
      coAcceptorId: null,
      usePurpose: null,
      useHandlerId: null,
      lines,
    };
  } else prepared = await prepare(tx, deps, body, null, wh, staff);
  const docNo = await nextReceiptNo(tx, docDate);
  const newId = await insertDocRow(tx, body, prepared, { docNo, clientKey: randomUUID(), staffId: staff.id, importId: null, deptInboundId: o.inboundId });
  await insertLines(tx, newId, prepared.lines, staff.id);
  // 照片是部门登记时自己传的（登记时核对过），原样挂到收货单上
  await tx`
    INSERT INTO inv_doc_attachments (doc_id, image_id, name, uploaded_by)
    SELECT ${newId}, p.image_id, '照片', b.created_by FROM dept_inbound_photos p JOIN dept_inbounds b ON b.id = p.inbound_id WHERE p.inbound_id = ${o.inboundId} ORDER BY p.sort_no`;
  await logApproval(tx, 'inv_doc', newId, 'create', staff.id, o.note);
  await submitLocked(tx, await lockDoc(tx, newId), staff, false, deps.config.timezone);
  const [d] = await tx<{ status: string }[]>`SELECT status FROM inv_docs WHERE id = ${newId}`;
  if (d?.status !== 'confirmed') throw conflict('INBOUND_NOT_CONFIRMED', `${docNo} 没能直接生效，入库没有记下，请刷新后重试`);
  return { id: newId, docNo };
}

// ───────────────────────── 对外操作 ─────────────────────────

/**
 * 单据原请求的摘要（同一操作编号重提时比对）：
 *   · 8.1.9：不是库管入库的收货不把 direct 放进摘要（升级前就在「结果待确认」里的原请求照样对得上）；
 *   · 8.2.6：收货行的待判 holdMilli 为 0（默认）时不放进摘要（8.2.6 以前提交的收货原样重提照样对得上）；
 *   · legacy826Hash：8.2.6 原版（补丁前）把为 0 的 holdMilli 也算进了摘要，那段时间提交、结果没确认的收货重提时也认（Codex 审查 #58）；
 *     新写入的一律用 requestHash。
 */
export function docRequestHashes(body: z.infer<typeof DocBody>, meta: { action: string; approveNow: boolean }) {
  const receipt = body.docType === 'receipt';
  // 后加的、取默认值的字段不进摘要（与 direct、待判为 0 一样）：升级前提交、「结果待确认」的收货单升级后原样重提照样认得出（Codex 审查 1f74f86）
  const tail = {
    ...(receipt && !body.direct ? { direct: undefined } : {}),
    ...(receipt && body.arrivedOn === null ? { arrivedOn: undefined } : {}),
    ...(receipt && !body.photoImageIds?.length ? { photoImageIds: undefined } : {}),
    // 入库仓库（2026-12-09 需求 3）不选（总仓）时不进摘要：升级前的请求没有这一项
    ...(receipt && body.warehouseId === null ? { warehouseId: undefined } : {}),
    // 几张采购单（2026-12-12）没有时不进摘要：升级前的请求没有这一项
    ...(receipt && body.purchaseOrderIds.length === 0 ? { purchaseOrderIds: undefined } : {}),
    // 盘点库位（2026-12-09 需求 8）没选（全部库位）时不进摘要：升级前的请求没有这一项
    ...(body.docType === 'count' && body.locations.length === 0 ? { locations: undefined } : {}),
    action: meta.action,
    approveNow: meta.approveNow,
  };
  // 收货行的计量方式（8.3.13）不填时也不进摘要：升级前的请求没有这个字段
  // 收货行的仓库、扫到的条码（2026-12-07）不填时也不进摘要、货架位置不带时不进摘要：升级前的请求没有这几个字段
  const noMeasure = <L extends object>(l: L): L => {
    const out = { ...l } as Record<string, unknown>;
    // 点数用的单位与换算（2026-12-13）不带时同样不进摘要
    // 改单时带的原明细编号（#549）同样不带时不进摘要（新建的单不带）
    for (const k of ['measure', 'warehouseId', 'barcode', 'measureUnit', 'measureFactorMilli', 'lineId', 'paperPriceCents']) if (k in out && out[k] === null) out[k] = undefined;
    return out as L;
  };
  const hashLines = receipt ? body.lines.map((l) => noMeasure('holdMilli' in l && !l.holdMilli ? { ...l, holdMilli: undefined } : l)) : body.lines;
  const requestHash = hashRequest({ ...body, lines: hashLines, ...tail });
  const legacy826Hash = receipt ? hashRequest({ ...body, lines: body.lines.map(noMeasure), ...tail }) : requestHash;
  return { requestHash, legacy826Hash };
}

/**
 * 收货请求的整理（2026-12-12，docs/INBOUND.md 第 7 节）：purchaseOrderIds 只有一张的按 purchaseOrderId 处理
 * （与升级前的请求走同一条路、同一个摘要）；几张的去重，purchaseOrderId 要么不写、要么是其中一张。
 */
function normalizeReceipt(raw: z.infer<typeof DocBody>): z.infer<typeof DocBody> {
  if (raw.docType !== 'receipt' || raw.urgent) return raw;
  let body = raw;
  if (body.purchaseOrderIds.length > 0) {
    const ids = receiptPoIds(body);
    if (body.purchaseOrderId !== null && !ids.includes(body.purchaseOrderId)) throw badRequest('关联的采购单前后不一致，请刷新后重试');
    body = ids.length === 1 ? { ...body, purchaseOrderId: ids[0]!, purchaseOrderIds: [] } : { ...body, purchaseOrderId: null, purchaseOrderIds: ids };
  }
  // 表头不选（逐行选）、明细却都进同一个部门小仓：就是进那个仓的一张单（与表头选了它一样）
  const whs = body.warehouseId === null ? lineWarehouses(body) : [];
  if (whs.length === 1 && whs[0] !== CENTRAL_WAREHOUSE_ID) body = { ...body, warehouseId: whs[0]! };
  return body;
}

/** 测试用：解析好的单据请求（模拟升级前的版本解析出来的样子：去掉后加的字段再算摘要） */
export function parseDocRequest(raw: unknown) {
  return { body: parse(DocBody, raw), meta: parse(CreateInput, raw) };
}

/** 测试用：按页面原样提交的请求算出两种摘要（模拟 8.2.6 补丁前写进库的摘要） */
export function docRequestHashesOf(raw: unknown) {
  return docRequestHashes(parse(DocBody, raw), parse(CreateInput, raw));
}

async function insertNewDoc(
  tx: Tx,
  deps: Deps,
  body: z.infer<typeof DocBody>,
  clientKey: string,
  requestHash: string,
  actor: Actor,
  ip?: string,
  /** 几张一起收（2026-12-12）：操作编号只记在第一张上（idempotency: false 的不记），几张记同一个 receiptGroup */
  opts: { idempotency?: boolean; receiptGroup?: string | null } = {},
) {
  const wh = await warehouseOfBody(tx, body);
  await assertCanOperate(tx, actor, body.docType, wh, urgentOf(body));
  const prepared = await prepare(tx, deps, body, null, wh, actor);
  const meta2 = INV_DOC_META[body.docType];
  const docNo = await nextDocNo(tx, `inv_${body.docType}`, meta2.prefix, body.docDate);
  const newId = await insertDocRow(tx, body, prepared, { docNo, clientKey, staffId: actor.id, importId: null, receiptGroup: opts.receiptGroup ?? null });
  await insertLines(tx, newId, prepared.lines, actor.id);
  if (body.docType === 'receipt') await attachReceiptPhotos(tx, newId, body.photoImageIds, actor, ip);
  // 库管手工开的部门领料单（8.2.32 R1）：来源记 manual，不进到货补发的统计
  if (body.docType === 'issue') await tx`INSERT INTO inv_issue_sources (inv_doc_id, source_type) VALUES (${newId}, 'manual')`;
  if (opts.idempotency !== false) {
    await tx`
      INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id)
      VALUES (${clientKey}, 'inv_doc', ${requestHash}, ${newId}, ${actor.id})`;
  }
  await logApproval(tx, 'inv_doc', newId, 'create', actor.id);
  return { id: newId, docNo };
}

/**
 * 几张采购单一起收、逐行选仓（店主 2026-12-12，docs/INBOUND.md 第 7 节，receipt-batch.ts）：在调用方的事务里（已取操作编号的咨询锁、
 * 查过没有建过）按「采购单 × 入库仓库」拆成几张收货单，每张照一张收货单的核对（prepare）建好；提交的再一起生效。
 * 锁顺序同一张收货单（docs/LOCKING.md 第 3 节「两级库存」）：单号 → 这几张的采购单（id 升序）→ 全部物料（id 升序）→ 部门小仓，
 * 锁齐了再逐张生效（每张生效时再锁的都已在手里）。任何一张不过整次回滚：不留单据、不动库存与应付。
 */
async function insertReceiptBatch(
  tx: Tx,
  deps: Deps,
  body: Extract<z.infer<typeof DocBody>, { docType: 'receipt' }>,
  meta: { clientKey: string; action: 'save' | 'submit'; approveNow: boolean },
  requestHash: string,
  actor: Actor,
  ip?: string,
): Promise<{ id: number; docNo: string }[]> {
  const poIds = receiptPoIds(body);
  if (poIds.length > 0) {
    const found = await tx<{ id: number }[]>`SELECT id FROM purchase_orders WHERE id IN ${tx(poIds)}`;
    if (found.length !== poIds.length) throw unprocessable('PO_NOT_FOUND', '有采购单不存在，请刷新后重新选');
  }
  const poLines = poIds.length ? await tx<BatchPoLine[]>`SELECT id, po_id, material_id FROM purchase_order_lines WHERE po_id IN ${tx(poIds)}` : [];
  const plan = planReceiptBatch({ poIds, header: body.warehouseId, lines: body.lines, poLines: poLines.map((l) => ({ id: Number(l.id), poId: Number(l.poId), materialId: Number(l.materialId) })) });
  // 逐行的问题按页面上的行号一起列出、整次不保存（P03）；拆开以后每张单的 prepare 照旧再核对一遍
  const problems = [...plan.problems, ...(await barcodeProblems(tx, body.lines))].sort((a, b) => a.row - b.row);
  if (problems.length > 0) throw rowProblemsError(problems);
  if (plan.extrasInPo.length > 0) {
    const mats = await loadMaterials(tx, [plan.extrasInPo[0]!.materialId]);
    const m = mats.get(plan.extrasInPo[0]!.materialId)!;
    throw unprocessable('PO_LINE_REQUIRED', `第 ${plan.extrasInPo.map((e) => e.row).join('、')} 行：「${m.name}」在关联的采购单里，请在采购单带出的那一行收（按采购单的单价、不超过未到数量）`, {
      materialId: m.id,
      rows: plan.extrasInPo.map((e) => e.row),
    });
  }
  const saved: { id: number; docNo: string }[] = [];
  for (const [i, g] of plan.groups.entries()) {
    const sub = {
      ...body,
      purchaseOrderId: g.purchaseOrderId,
      purchaseOrderIds: [],
      warehouseId: g.warehouseId === CENTRAL_WAREHOUSE_ID ? null : g.warehouseId,
      lines: g.rows.map((r) => ({ ...body.lines[r]!, warehouseId: g.warehouseId })),
    };
    // 操作编号记在第一张上（「结果待确认」按它查回整次），其余几张另取单据自己的编号
    saved.push(await insertNewDoc(tx, deps, sub, i === 0 ? meta.clientKey : randomUUID(), requestHash, actor, ip, { idempotency: i === 0, receiptGroup: meta.clientKey }));
  }
  if (meta.action === 'submit') {
    const pos = [...new Set(plan.groups.map((g) => g.purchaseOrderId).filter((po): po is number => po !== null))].sort((a, b) => a - b);
    if (pos.length > 0) await tx`SELECT id FROM purchase_orders WHERE id IN ${tx(pos)} ORDER BY id FOR UPDATE`;
    await lockMaterials(
      tx,
      body.lines.map((l) => l.materialId),
    );
    for (const w of [...new Set(plan.groups.map((g) => g.warehouseId))].sort((a, b) => a - b)) await lockDeptWarehouse(tx, w);
    for (const s of saved) await submitLocked(tx, await lockDoc(tx, s.id), actor, meta.approveNow, deps.config.timezone);
  }
  return saved;
}

/** 单据连同同一次验收一起生成的几张（2026-12-12）：只生成一张的就是它自己 */
async function withGroup(db: Db, doc: InvDoc, timeZone: string): Promise<InvDoc[]> {
  const docs = [doc];
  for (const g of doc.receiptGroup ?? []) docs.push(await getDoc(db, g.id, timeZone));
  return docs.sort((a, b) => a.id - b.id);
}

/**
 * 收货请求里带的价（docs/DEPT_ASSETS.md 第 6 节）：看得到入库价格的人才能填，别人绕过页面带价等于自己定了应付与库存成本，拒绝。
 * 按采购单收的行填的实际价不直接入账，等采购确认。原样重提（操作编号查到原单）在这之前就返回原结果。
 */
function assertReceiptPricesAllowed(body: z.infer<typeof DocBody>, actor: Actor) {
  if (body.docType === 'receipt') assertCanFillPrices(actor, body.lines);
}

export async function createDoc(deps: Deps, raw: CreateDocInput, actor: Actor, ip?: string): Promise<{ doc: InvDoc; docs: InvDoc[]; replayed: boolean }> {
  const meta = parse(CreateInput, raw);
  const body = normalizeReceipt(parse(DocBody, raw));
  await assertCanOperate(deps.sql, actor, body.docType, await warehouseOfBody(deps.sql, body), urgentOf(body));
  if (meta.approveNow && !can(actor, 'inventory.approve')) throw forbidden('当前账号不能确认这类单据，请提交给负责人');
  const { requestHash, legacy826Hash } = docRequestHashes(body, meta);
  const findExisting = async (db: Db) => {
    const [row] = await db<{ opType: string; requestHash: string; refId: number }[]>`
      SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${meta.clientKey}`;
    if (!row) return null;
    if (row.opType !== 'inv_doc' || (row.requestHash !== requestHash && row.requestHash !== legacy826Hash)) {
      throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一张不同的单据，请刷新页面后重新填写');
    }
    return row.refId;
  };
  let docId: number;
  let replayed = false;
  try {
    const result = await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      // 取编号的锁（同一编号排队）；确认作废过的，原请求晚到也不登记
      await assertNotFenced(tx, meta.clientKey, 'inv_doc', () => conflict('OP_ABANDONED', '这张单已确认作废，没有登记；如仍需办理，请重新填写后提交'));
      const existing = await findExisting(tx);
      if (existing) return { id: existing, replayed: true };
      assertReceiptPricesAllowed(body, actor);
      if (body.docType === 'receipt' && isReceiptBatch(body)) {
        const saved = await insertReceiptBatch(tx, deps, body, meta, requestHash, actor, ip);
        for (const d of saved) {
          await writeAudit(tx, {
            staffId: actor.id,
            action: 'inventory_doc',
            targetType: body.docType,
            targetId: d.id,
            detail: { docNo: d.docNo, action: meta.action, receiptGroup: meta.clientKey },
            ip,
          });
        }
        return { id: saved[0]!.id, replayed: false };
      }
      const { id: newId, docNo } = await insertNewDoc(tx, deps, body, meta.clientKey, requestHash, actor, ip);
      if (meta.action === 'submit') {
        await submitLocked(tx, await lockDoc(tx, newId), actor, meta.approveNow, deps.config.timezone, { strict: true, takeReason: takeReasonOf(raw) });
      }
      await writeAudit(tx, { staffId: actor.id, action: 'inventory_doc', targetType: body.docType, targetId: newId, detail: { docNo, action: meta.action }, ip });
      return { id: newId, replayed: false };
    });
    docId = result.id;
    replayed = result.replayed;
  } catch (error) {
    if (isUniqueViolation(error, 'idempotency_keys_pkey') || isUniqueViolation(error, 'inv_docs_client_key_key')) {
      const existing = await findExisting(deps.sql);
      if (!existing) throw error;
      docId = existing;
      replayed = true;
    } else {
      throw error;
    }
  }
  const doc = await getDoc(deps.sql, docId, deps.config.timezone);
  return { doc, docs: await withGroup(deps.sql, doc, deps.config.timezone), replayed };
}

export async function updateDoc(deps: Deps, docId: number, raw: DocBodyInput & { action?: 'save' | 'submit'; approveNow?: boolean }, actor: Actor) {
  const body = normalizeReceipt(parse(DocBody, raw));
  // 修改一张收货单只改它自己：不能借修改再拆成几张（几张采购单一起收、逐行选仓只在新建时，2026-12-12）
  if (body.docType === 'receipt' && isReceiptBatch(body)) throw badRequest('修改收货单时不能再加采购单、也不能分到几个仓；要一起收的请新建');
  assertReceiptPricesAllowed(body, actor);
  const meta = parse(CreateInput.omit({ clientKey: true }), raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const doc = await lockDoc(tx, docId);
    if (doc.docType !== body.docType) throw badRequest('不能更改单据类型');
    // 原单的仓与改后的仓都要有权限（不能借改单把单据挪到别的部门小仓）
    await assertCanOperate(tx, actor, doc.docType, await warehouseRef(tx, doc.warehouseId), doc.urgent);
    const wh = await warehouseOfBody(tx, body);
    await assertCanOperate(tx, actor, body.docType, wh, urgentOf(body));
    if (doc.status !== 'draft' && doc.status !== 'returned') throw conflict('INVALID_STATE', '只有草稿或退回修改的单据可以编辑');
    if (body.docType === 'receipt') {
      const [cur] = await tx<{ direct: boolean }[]>`SELECT direct FROM inv_docs WHERE id = ${docId}`;
      if (cur!.direct !== body.direct) throw badRequest('库管入库与按采购单收货不能互相改，请撤回后重新登记');
    }
    const existingLines = await tx<{ id: number; materialId: number; bookMilli: number | null; bookMoveId: number | null; priceCents: number | null; poLineId: number | null }[]>`
      SELECT id, material_id, book_milli, book_move_id, price_cents, po_line_id FROM inv_doc_lines WHERE doc_id = ${docId} ORDER BY line_no`;
    // 盘点换了仓：原来记下的账面不能沿用
    const keepBook = (doc.warehouseId ?? CENTRAL_WAREHOUSE_ID) === (wh?.id ?? CENTRAL_WAREHOUSE_ID);
    // 收货单上没有采购单的行原来的单价：这次没带单价的沿用（2026-12-13 起页面不带单价）
    const noPoPrices = existingLines.flatMap((l) =>
      l.poLineId === null ? [{ id: Number(l.id), materialId: Number(l.materialId), priceCents: l.priceCents === null ? null : Number(l.priceCents) }] : [],
    );
    const prepared = await prepare(tx, deps, body, { id: docId, lines: keepBook ? existingLines : [], noPoPrices }, wh, actor);
    await tx`
      UPDATE inv_docs SET doc_date = ${body.docDate}, supplier_id = ${prepared.supplierId}, purchase_order_id = ${prepared.purchaseOrderId},
             department_id = ${prepared.departmentId}, handler = ${prepared.handler}, source_doc_id = ${prepared.sourceDocId},
             note = ${body.note}, amount_cents = ${prepared.amountCents}, no_po = ${prepared.noPo}, price_basis = ${prepared.priceBasis},
             warehouse_id = ${prepared.warehouseId}, urgent = ${prepared.urgent}, urgent_cap_cents = ${prepared.urgentCapCents},
             co_acceptor_id = ${prepared.coAcceptorId}, use_purpose = ${prepared.usePurpose}, use_handler_id = ${prepared.useHandlerId},
             direct = ${prepared.direct}, arrived_on = ${body.docType === 'receipt' ? body.arrivedOn : null},
             count_locations = ${countLocationsOf(body)}::text[], updated_at = now()
      WHERE id = ${docId}`;
    await insertLines(tx, docId, prepared.lines, actor.id);
    if (body.docType === 'receipt') await attachReceiptPhotos(tx, docId, body.photoImageIds, actor);
    if (meta.action === 'submit') await submitLocked(tx, await lockDoc(tx, docId), actor, meta.approveNow, deps.config.timezone, { strict: true, takeReason: takeReasonOf(raw) });
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

export async function submitDoc(deps: Deps, docId: number, actor: Actor, approveNow = false, takeReason?: string) {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const doc = await lockDoc(tx, docId);
    await assertCanOperate(tx, actor, doc.docType, await warehouseRef(tx, doc.warehouseId), doc.urgent);
    await submitLocked(tx, doc, actor, approveNow, deps.config.timezone, { strict: true, takeReason });
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 同意（v0.7.30 起报损、退供应商、初始库存、盘点走审批中心）：同意的是当前这一级，最后一级同意后照旧生效 */
export async function approveDoc(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { countReasons, comment, ...fence } = parse(ApproveInput, raw ?? {});
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const doc = await lockDoc(tx, docId);
    if (doc.status === 'confirmed' || doc.status === 'awaiting_supplier') return; // 幂等
    if (doc.status !== 'submitted') throw conflict('INVALID_STATE', '只有待确认的单据可以确认');
    if (doc.urgent && doc.createdBy === actor.id && actor.role !== 'owner') throw forbidden('登记急采的人不能审自己的急采');
    if (doc.urgent) {
      // 急采（8.0.1，CG05）：这里是审批中心按金额分级的审批；批了以后还要仓库到部门验收（verifyUrgent）才进小仓
      if (doc.urgentApprovedAt) return; // 已经批过、等验收（幂等）
      const step = await approveCurrent(tx, 'inv_doc', docId, { actor, timeZone: deps.config.timezone }, { ...fence, comment });
      if (step !== 'final') return;
      await tx`UPDATE inv_docs SET urgent_approved_at = now(), updated_at = now() WHERE id = ${docId}`;
      await logApproval(tx, 'inv_doc', docId, 'approve', actor.id, comment || '急采审批通过，等仓库到部门验收');
      return;
    }
    if (inApprovalCenter(doc)) {
      const step = await approveCurrent(tx, 'inv_doc', docId, { actor, timeZone: deps.config.timezone }, { ...fence, comment });
      if (step !== 'final') return;
    }
    await afterApproval(tx, doc, actor, { countReasons });
    await logApproval(tx, 'inv_doc', docId, 'approve', actor.id, comment);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 负责人退回修改：说明原因，提交人改后可再提交 */
export async function returnDoc(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { reason, ...fence } = parse(ReturnInput, raw);
  await deps.sql.begin(async (tx) => {
    const doc = await lockDoc(tx, docId);
    if (doc.status === 'returned') return;
    if (doc.status !== 'submitted') throw conflict('INVALID_STATE', '只有待确认的单据可以退回');
    // 急采（8.0.1）：还在审批中的按审批中心退回；批了、等验收的由负责人退回，改了再提交要重新审批
    if (inApprovalCenter(doc) || (doc.urgent && !doc.urgentApprovedAt)) {
      await returnCurrent(tx, 'inv_doc', docId, { actor, timeZone: deps.config.timezone }, { ...fence, reason });
    }
    await tx`UPDATE inv_docs SET status = 'returned', returned_reason = ${reason}, urgent_approved_at = NULL, updated_at = now() WHERE id = ${docId}`;
    await logApproval(tx, 'inv_doc', docId, 'return', actor.id, reason);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 撤回（作废未生效的单据）：经办人或负责人 */
export async function cancelDoc(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { reason } = parse(ReasonInput, raw);
  await deps.sql.begin(async (tx) => {
    const doc = await lockDoc(tx, docId);
    if (doc.status === 'cancelled') return;
    if (!['draft', 'submitted', 'returned', 'awaiting_supplier'].includes(doc.status)) throw conflict('INVALID_STATE', '已生效的单据不能撤回，只能冲销');
    // 等供应商确认的退货：登记的人、负责人、能登记供应商答复的采购都可以撤回
    const mayCancelOthers = can(actor, 'inventory.approve') || (doc.status === 'awaiting_supplier' && can(actor, 'supplierReturn.answer'));
    if (!mayCancelOthers && doc.createdBy !== actor.id) throw forbidden('只能撤回自己创建的单据');
    await tx`UPDATE inv_docs SET status = 'cancelled', returned_reason = ${reason}, updated_at = now() WHERE id = ${docId}`;
    await closeApproval(tx, 'inv_doc', docId, actor);
    await logApproval(tx, 'inv_doc', docId, 'cancel', actor.id, reason);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/**
 * 登记供应商对退货的答复（#20，v0.7.12）：同意 → 按同意的日期出库、扣款（单据生效）；不同意 → 撤回，库存不动。
 * 采购与供应商沟通（「登记供应商对退货的答复」，默认采购经办与店主）。
 */
export async function answerReturn(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const input = parse(AnswerInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const doc = await lockDoc(tx, docId);
    if (doc.docType !== 'supplier_return') throw badRequest('只有退供应商单要登记供应商的答复');
    if (input.agreed && doc.status === 'confirmed') return; // 幂等
    if (!input.agreed && doc.status === 'cancelled') return;
    if (doc.status !== 'awaiting_supplier') throw conflict('INVALID_STATE', '这张退货单不在「待供应商确认」，不能登记供应商的答复');
    if (input.agreed) {
      assertNotFuture(input.date, deps.config.timezone);
      if (input.date < doc.docDate) throw badRequest('供应商同意的日期不能早于退货单的日期');
      await tx`
        UPDATE inv_docs SET supplier_answer_by = ${actor.id}, supplier_answer_at = now(), supplier_answer_date = ${input.date},
               supplier_answer_note = ${input.note}, updated_at = now()
        WHERE id = ${docId}`;
      // 出库与扣款记在供应商同意的那天
      await confirmDoc(tx, { ...doc, docDate: input.date }, actor);
      await logApproval(tx, 'inv_doc', docId, 'supplier_agree', actor.id, input.note);
    } else {
      await tx`
        UPDATE inv_docs SET supplier_answer_by = ${actor.id}, supplier_answer_at = now(), supplier_answer_note = ${input.note},
               status = 'cancelled', returned_reason = ${`供应商不同意：${input.note}`}, updated_at = now()
        WHERE id = ${docId}`;
      await logApproval(tx, 'inv_doc', docId, 'supplier_reject', actor.id, input.note);
    }
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

async function voidDocLocked(tx: Tx, doc: Awaited<ReturnType<typeof lockDoc>>, reason: string, actor: Actor, timeZone: string) {
  const docId = doc.id;
  if (doc.status === 'voided') return;
  // #21：当月发生的当月冲销完，跨月不能冲销；退供应商按供应商同意（生效）的日期算（v0.7.12）
  await assertSameMonth(tx, doc.docType === 'supplier_return' && doc.supplierAnswerDate ? doc.supplierAnswerDate : doc.docDate, timeZone);
  // 退供应商、入库差价单：锁住原收货单再核对，与采购确认入库价格、退货出库串行
  if (doc.docType === 'supplier_return' || doc.docType === 'receipt') await tx`SELECT id FROM inv_docs WHERE id = ${doc.sourceDocId} FOR UPDATE`;
  // 锁顺序：单据 → 原收货单 → 采购单 → 物料；锁住采购单再查报销，与「按采购单报销」（采购单 → 报销单）串行
  if (doc.purchaseOrderId) await tx`SELECT id FROM purchase_orders WHERE id = ${doc.purchaseOrderId} FOR UPDATE`;
  const check = await voidability(tx, await getDoc(tx, docId), timeZone);
  if (!check.ok) throw conflict('NOT_VOIDABLE', check.reason ?? '这张单据不能冲销');
  const moves = await tx<{ materialId: number; docLineId: number; qtyDeltaMilli: number; warehouseId: number; moveType: string; costCents: number | null }[]>`
    SELECT material_id, doc_line_id, qty_delta_milli, warehouse_id, move_type, cost_cents FROM stock_moves WHERE doc_id = ${docId} AND move_type <> 'void' ORDER BY id DESC`;
  const mats = await lockMaterials(
    tx,
    moves.map((m) => m.materialId),
  );
  const wh = await warehouseRef(tx, doc.warehouseId);
  // 部门停用后它的小仓已清空，不能再冲回去
  for (const w of [...new Set(moves.map((m) => m.warehouseId))].sort((a, b) => a - b)) await lockDeptWarehouse(tx, w);
  // 冲销流水记在冲销当天，原单日期不变；按日期汇总时原单与冲销分别出现在各自日期；各仓按原流水反向记。
  // 从最后一条往前冲（台面日耗品的领料：先冲部门小仓的自动耗用，再冲领料，部门小仓的结存不会先变负，v0.7.13）
  const voidDate = todayIn(timeZone);
  for (const mv of moves) {
    await applyMove(tx, mats.get(mv.materialId)!, -mv.qtyDeltaMilli, {
      moveType: 'void',
      docId,
      lineId: mv.docLineId,
      docDate: voidDate,
      operatorId: actor.id,
      warehouseId: mv.warehouseId,
      warehouseName: mv.warehouseId === CENTRAL_WAREHOUSE_ID ? '总仓' : wh?.name,
      // 成本（8.0.20）：带金额进出的（收货、退供应商）按原流水的金额冲回、重算平均成本；其余按现在的平均成本记
      valueCents: (mv.moveType === 'receipt' || mv.moveType === 'supplier_return') && mv.costCents !== null ? Math.abs(Number(mv.costCents)) : null,
    });
  }
  // 台面日耗品（v0.7.13）：冲销不能让部门小仓留下结存——物料可能是这张单之后才改成台面日耗品的
  // （例如部门先耗用、清零后改成台面日耗品，再冲销那张耗用单）
  const counterTouched = [...new Set(moves.filter((mv) => mv.warehouseId !== CENTRAL_WAREHOUSE_ID && mats.get(mv.materialId)!.counterUse).map((mv) => `${mv.warehouseId}:${mv.materialId}`))];
  for (const key of counterTouched) {
    const [warehouseId, materialId] = key.split(':').map(Number) as [number, number];
    const [left] = await tx<{ stockMilli: number }[]>`
      SELECT stock_milli FROM warehouse_stock WHERE warehouse_id = ${warehouseId} AND material_id = ${materialId}`;
    if ((left?.stockMilli ?? 0) > 0) {
      const m = mats.get(materialId)!;
      throw conflict(
        'COUNTER_USE_NOT_ALLOWED',
        `「${m.name}」现在是台面日耗品，冲销这张单会让${wh?.id === warehouseId ? wh.name : '部门小仓'}留下结存；确实要冲销，请先在物料档案里取消「台面日耗品」，冲销后把结存登记耗用或退回总仓，再改回来`,
      );
    }
  }
  const ap = await tx<{ supplierId: number; amountDeltaCents: number }[]>`
    SELECT supplier_id, amount_delta_cents FROM ap_entries WHERE inv_doc_id = ${docId} AND entry_type <> 'void'`;
  for (const e of ap) {
    await tx`
      INSERT INTO ap_entries (supplier_id, entry_type, amount_delta_cents, inv_doc_id, entry_date, operator_id)
      VALUES (${e.supplierId}, 'void', ${-e.amountDeltaCents}, ${docId}, ${voidDate}, ${actor.id})`;
  }
  await tx`UPDATE inv_docs SET status = 'voided', voided_by = ${actor.id}, voided_at = now(), void_reason = ${reason}, updated_at = now() WHERE id = ${docId}`;
  await logApproval(tx, 'inv_doc', docId, 'void', actor.id, reason);
  await afterDocVoided(tx, docId, actor);
  // 冲销领料单、直接收进部门小仓的收货单：那几行申购又差着了，照原来的排队号重新留（docs/DEPT_ASSETS.md 第 7 节）
  const issuedLines = await tx<{ id: number }[]>`SELECT request_line_id AS id FROM request_line_issues WHERE inv_doc_id = ${docId}`;
  await settleHolds(
    tx,
    moves.filter((mv) => mv.warehouseId === CENTRAL_WAREHOUSE_ID || issuedLines.length > 0).map((mv) => mv.materialId),
    { cause: 'stock', actorId: actor.id, touched: issuedLines.map((l) => Number(l.id)) },
  );
}

// 旧版已提交的自动冲销。原因可手填，必须同时核对经办人。查询中的 d 为原耗用单。
export const legacyWasteReversal = (db: Db) => db`
  d.status = 'voided' AND d.void_reason = '厨房损耗撤销：这张耗用单整张冲回，没撤销的下一轮重新扣'
  AND EXISTS (SELECT 1 FROM staff s WHERE s.id = d.voided_by AND s.username = ${SYSTEM_STOCK_USERNAME} AND s.system)`;

/**
 * 自动损耗的原单冲销、剩余耗用入账与事件归属由同一事务提交。
 * 先建替代单取得单号，再按原单的物料锁顺序冲销，普通耗用不会看到中间结存。
 * 续办旧版已提交的自动冲销时，在锁内验证原批次与经办人，跳过已记账的反向流水。
 */
export async function replaceWasteUsageDoc(tx: Tx, deps: Deps, source: { docId: number; recoveredBatchId: number | null }, replacement: CreateDocInput | null, actor: Actor): Promise<number | null> {
  const { docId, recoveredBatchId } = source;
  const original = await lockDoc(tx, docId);
  if (original.docType !== 'direct_use' || original.status !== (recoveredBatchId === null ? 'confirmed' : 'voided')) {
    throw conflict('INVALID_STATE', '原自动耗用单已变动，请重新核对扣料批次');
  }
  if (recoveredBatchId !== null) {
    const [prior] = await tx`
      SELECT 1 FROM inv_docs d JOIN stock_usage_batches b ON b.inv_doc_id = d.id
      WHERE d.id = ${docId} AND d.voided_by = ${actor.id} AND ${legacyWasteReversal(tx)}
        AND b.id = ${recoveredBatchId} AND b.kind = 'waste' AND b.status = 'done' FOR UPDATE OF b`;
    if (!prior) throw conflict('INVALID_STATE', '原批次不符合旧版自动冲销恢复条件');
  }
  let saved: Awaited<ReturnType<typeof insertNewDoc>> | null = null;
  if (replacement) {
    const body = parse(DocBody, replacement);
    const meta = parse(CreateInput, replacement);
    if (body.docType !== 'direct_use' || (original.warehouseId ?? CENTRAL_WAREHOUSE_ID) !== body.warehouseId) {
      throw badRequest('替代耗用单必须使用原仓');
    }
    assertUniqueMaterials(body.lines, '替代耗用单');
    const originalLines = await tx<{ materialId: number; qtyMilli: number }[]>`
      SELECT material_id, sum(qty_milli)::bigint AS qty_milli FROM inv_doc_lines WHERE doc_id = ${docId} GROUP BY material_id`;
    const originalQty = new Map(originalLines.map((line) => [Number(line.materialId), Number(line.qtyMilli)]));
    if (body.lines.some((line) => line.qtyMilli > (originalQty.get(line.materialId) ?? 0))) {
      throw conflict('INVALID_STATE', '替代耗用的物料及数量必须在原单范围之内');
    }
    await lockOpKey(tx, meta.clientKey);
    saved = await insertNewDoc(tx, deps, body, meta.clientKey, docRequestHashes(body, meta).requestHash, actor);
  }
  if (recoveredBatchId === null) await voidDocLocked(tx, original, '厨房损耗撤销：原耗用单已冲销，剩余耗用同期入账', actor, deps.config.timezone);
  if (saved) {
    await submitLocked(tx, await lockDoc(tx, saved.id), actor, false, deps.config.timezone);
    if ((await lockDoc(tx, saved.id)).status !== 'confirmed') throw conflict('INVALID_STATE', '替代耗用单未生效');
    await writeAudit(tx, { staffId: actor.id, action: 'inventory_doc', targetType: 'direct_use', targetId: saved.id, detail: { docNo: saved.docNo, action: 'submit', replacesDocId: docId } });
  }
  return saved?.id ?? null;
}

/** 冲销已生效的单据：按原流水反向记账，原单保留并标记已冲销 */
export async function voidDoc(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { reason } = parse(ReasonInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const doc = await lockDoc(tx, docId);
    await voidDocLocked(tx, doc, reason, actor, deps.config.timezone);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 盘点：对「账面已变动」的行，按最新账面重新记下账面数（实盘数保留，需员工再次核对） */
export async function refreshCountBook(deps: Deps, docId: number, actor: Actor) {
  await deps.sql.begin(async (tx) => {
    const doc = await lockDoc(tx, docId);
    await assertCanOperate(tx, actor, doc.docType, await warehouseRef(tx, doc.warehouseId), doc.urgent);
    if (doc.docType !== 'count') throw badRequest('只有盘点单需要核对账面');
    if (doc.status !== 'draft' && doc.status !== 'returned') throw conflict('INVALID_STATE', '待确认的盘点单请由负责人退回后再重新核对');
    const whId = doc.warehouseId ?? CENTRAL_WAREHOUSE_ID;
    if (whId === CENTRAL_WAREHOUSE_ID) {
      await tx`
        UPDATE inv_doc_lines l SET book_milli = m.stock_milli, book_move_id = m.last_move_id,
               qty_milli = l.counted_milli - m.stock_milli
        FROM materials m
        WHERE l.doc_id = ${docId} AND m.id = l.material_id AND l.book_move_id IS DISTINCT FROM m.last_move_id`;
    } else {
      // 部门小仓的账面在 warehouse_stock（没有记录的算 0）
      await tx`
        UPDATE inv_doc_lines l SET book_milli = coalesce(ws.stock_milli, 0), book_move_id = ws.last_move_id,
               qty_milli = l.counted_milli - coalesce(ws.stock_milli, 0)
        FROM inv_doc_lines l2 LEFT JOIN warehouse_stock ws ON ws.warehouse_id = ${whId} AND ws.material_id = l2.material_id
        WHERE l.id = l2.id AND l.doc_id = ${docId} AND l.book_move_id IS DISTINCT FROM ws.last_move_id`;
    }
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/**
 * 部门签收领料（#17 第二次验收、确认签字）：本部门的部门申购（或店主）在自己的待办里签收；有差异写明，
 * 仓库据此做退回或盘点。领料单仓库登记即生效，签收只是记下部门确认，只能签一次。
 */
export async function signIssue(deps: Deps, docId: number, raw: unknown, actor: Actor) {
  const { note: signNote } = parse(z.object({ note: z.string().trim().max(200).default('') }), raw ?? {});
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const doc = await lockDoc(tx, docId);
    if (doc.docType !== 'issue') throw badRequest('只有领料单需要部门签收');
    const [cur] = await tx<{ signedAt: string | null }[]>`SELECT dept_signed_at AS signed_at FROM inv_docs WHERE id = ${docId}`;
    if (cur?.signedAt) return; // 幂等
    if (doc.status !== 'confirmed') throw conflict('INVALID_STATE', '领料单还没生效或已冲销，不能签收');
    if (doc.warehouseId === null) throw conflict('INVALID_STATE', '迁移前的领料没有进部门小仓，不用签收');
    if (!(await canOperateDept(tx, actor, doc.departmentId, doc.warehouseId))) throw forbidden('只有领料部门的部门申购可以签收');
    await tx`
      UPDATE inv_docs SET dept_signed_by = ${actor.id}, dept_signed_at = now(), dept_sign_note = ${signNote}, updated_at = now()
      WHERE id = ${docId}`;
    await logApproval(tx, 'inv_doc', docId, 'sign', actor.id, signNote);
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 急采：仓库到部门验收、确认后才生效（#19）；物资经办或负责人确认，不能是登记的人 */
export async function verifyUrgent(deps: Deps, docId: number, actor: Actor) {
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const doc = await lockDoc(tx, docId);
    if (doc.docType !== 'receipt' || !doc.urgent) throw badRequest('只有急采需要仓库验收');
    if (doc.status === 'confirmed') return; // 幂等
    if (doc.status !== 'submitted') throw conflict('INVALID_STATE', '只有待验收的急采可以确认');
    if (!doc.urgentApprovedAt) throw conflict('URGENT_NOT_APPROVED', '这张急采还在审批中（按金额分级审批），批了以后才能验收');
    if (!can(actor, 'inventory.operate') && !can(actor, 'inventory.approve')) throw forbidden('急采要由仓库（物资经办）到部门验收后确认');
    if (doc.createdBy === actor.id && actor.role !== 'owner') throw forbidden('急采要由另一个人（仓库）验收，不能自己确认');
    await confirmDoc(tx, doc, actor);
    await logApproval(tx, 'inv_doc', docId, 'approve', actor.id, '仓库到部门验收');
  });
  return getDoc(deps.sql, docId, deps.config.timezone);
}

/** 部门常用领用：近 60 天按次数排序，带上次领用数量，供领用单一键填入 */
export async function usualIssues(db: Db, departmentId: number) {
  return db<{ materialId: number; times: number; lastQtyMilli: number }[]>`
    SELECT l.material_id, count(*) AS times,
           (array_agg(l.qty_milli ORDER BY d.doc_date DESC, d.id DESC))[1] AS last_qty_milli
    FROM inv_doc_lines l JOIN inv_docs d ON d.id = l.doc_id JOIN materials m ON m.id = l.material_id
    WHERE d.doc_type = 'issue' AND d.status = 'confirmed' AND d.department_id = ${departmentId}
      AND d.doc_date >= ${todayIn(storeTimeZone())}::date - 60 AND m.active AND m.tracked
    GROUP BY l.material_id ORDER BY count(*) DESC, max(d.id) DESC LIMIT 16`;
}

export async function findDocByKey(db: Db, key: string): Promise<InvDoc | null> {
  const [row] = await db<{ id: number }[]>`SELECT id FROM inv_docs WHERE client_key = ${key}`;
  return row ? getDoc(db, row.id) : null;
}

/** 按操作编号查回（「结果待确认」）：连同同一次验收一起生成的几张（2026-12-12） */
export async function findDocsByKey(db: Db, key: string, timeZone: string): Promise<{ doc: InvDoc; docs: InvDoc[] } | null> {
  const doc = await findDocByKey(db, key);
  return doc ? { doc, docs: await withGroup(db, doc, timeZone) } : null;
}

// ───────────────────────── 路由 ─────────────────────────

const ListQuery = z.object({
  type: z.enum(Object.keys(INV_DOC_META) as [InvDocType, ...InvDocType[]]).optional(),
  status: z.string().max(32).optional(),
  from: docDateSchema.optional(),
  to: docDateSchema.optional(),
  materialId: z.coerce.number().int().positive().optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  warehouseId: z.coerce.number().int().positive().optional(),
  unsigned: z.enum(['1']).optional(),
  urgent: z.enum(['1', '0']).optional(),
  q: z.string().trim().max(32).optional(),
});

export function registerDocRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const docId = (req: FastifyRequest) => parse(idParam, req.params).id;
  const typeOf = async (id: number) => {
    const [row] = await sql<{ docType: InvDocType; createdBy: number; warehouseId: number | null; urgent: boolean }[]>`
      SELECT doc_type, created_by, warehouse_id, urgent FROM inv_docs WHERE id = ${id}`;
    if (!row) throw notFound('单据不存在');
    return row;
  };

  // 单价保密（8.3.14 FR-08）：单据接口回的单价、金额按权限藏，管入库价格的看得到收货单上的（price-guard.ts）
  app.get('/api/inventory/docs', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const q = parse(ListQuery, req.query);
    return listDocs(sql, { ...q, unsigned: q.unsigned === '1', urgent: q.urgent === undefined ? undefined : q.urgent === '1' });
  });
  app.get('/api/inventory/docs/by-key/:key', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const { key } = parse(z.object({ key: z.uuid() }), req.params);
    const found = await findDocsByKey(sql, key, deps.config.timezone);
    return found ? { found: true, ...found } : { found: false };
  });
  app.get('/api/inventory/docs/:id', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const id = docId(req);
    const doc = await withPriceDiffs(sql, req.actor, await getDoc(sql, id, deps.config.timezone));
    // 8.1.10：急采要补合同、还没补上时写着期限（CK19）
    return doc.urgent ? { ...doc, contractDue: await receiptContractDue(sql, id, deps.config.timezone) } : doc;
  });
  app.get('/api/inventory/departments/:id/usual', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => usualIssues(sql, parse(idParam, req.params).id));

  app.post('/api/inventory/docs', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req, reply) => {
    const result = await createDoc(deps, req.body as CreateDocInput, req.actor, req.ip);
    reply.code(result.replayed ? 200 : 201);
    return result;
  });
  app.put('/api/inventory/docs/:id', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => updateDoc(deps, docId(req), req.body as DocBodyInput, req.actor));
  app.post('/api/inventory/docs/:id/submit', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const { approveNow } = parse(z.object({ approveNow: z.boolean().default(false) }), req.body ?? {});
    return submitDoc(deps, docId(req), req.actor, approveNow, takeReasonOf(req.body));
  });
  app.post('/api/inventory/docs/:id/approve', { preSerialization: priceGuard, preHandler: guard('inventory.approve') }, async (req) => approveDoc(deps, docId(req), req.body, req.actor));
  app.post('/api/inventory/docs/:id/return', { preSerialization: priceGuard, preHandler: guard('inventory.approve') }, async (req) => returnDoc(deps, docId(req), req.body, req.actor));
  app.post('/api/inventory/docs/:id/cancel', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => {
    const id = docId(req);
    const row = await typeOf(id);
    await assertCanOperate(sql, req.actor, row.docType, await warehouseRef(sql, row.warehouseId), row.urgent);
    return cancelDoc(deps, id, req.body, req.actor);
  });
  // #21：库存冲销由仓库或财务成本岗操作，只限当月（v0.7.11）
  app.post('/api/inventory/docs/:id/supplier-answer', { preSerialization: priceGuard, preHandler: guard('supplierReturn.answer') }, async (req) => answerReturn(deps, docId(req), req.body, req.actor));
  app.post('/api/inventory/docs/:id/void', { preSerialization: priceGuard, preHandler: guard('inventory.void') }, async (req) => voidDoc(deps, docId(req), req.body, req.actor));
  // 急采：仓库到部门验收后确认（#19）
  app.post('/api/inventory/docs/:id/verify-urgent', { preSerialization: priceGuard, preHandler: guard('inventory.read') }, async (req) => verifyUrgent(deps, docId(req), req.actor));
  app.post('/api/inventory/docs/:id/refresh-book', { preSerialization: priceGuard, preHandler: guard('inventory.operate') }, async (req) => refreshCountBook(deps, docId(req), req.actor));
}

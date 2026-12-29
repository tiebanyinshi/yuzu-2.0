import { z } from 'zod';
import { CENTRAL_WAREHOUSE_ID, COUNT_REASONS, MEASURE_FACTOR_MAX_MILLI, MEASURE_UNIT_MAX, RECEIPT_MEASURES } from '@shared/inventory';
import { docDateSchema } from './common';
import { SHELF_MAX } from '@shared/inbound';
import { lineWarehouses, RECEIPT_BATCH_MAX_POS, receiptPoIds } from './receipt-batch';
import { parse } from '../../lib/validate';
import { ApproveInput, ApprovalFence } from '../../lib/approval-input';
import { hashRequest } from '../../lib/idempotency';
import { badRequest } from '../../lib/errors';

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

export const DocBody = z.discriminatedUnion('docType', [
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

// 外部输入允许省略默认值。权限、行快照和生效前检查只接收解析完成的单据。
export type ParsedDocBody = z.infer<typeof DocBody>;
export type DocBodyInput = z.input<typeof DocBody>;

export const CreateInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** save = 存草稿；submit = 提交（不需要确认的单据直接生效） */
  action: z.enum(['save', 'submit']).default('submit'),
  /** 提交人本身有确认权限时，可一步「提交并确认」 */
  approveNow: z.boolean().default(false),
});

/** 开领料单会用掉留给别的部门的货时写的原因（DA6）：不算进请求摘要——补写原因用的是同一张单、同一个编号 */
const TakeInput = z.object({ takeHeldReason: z.string().trim().min(2, '请写为什么要调用别人留的货（至少 2 个字）').max(200).optional() });

export const takeReasonOf = (raw: unknown) => parse(TakeInput, raw ?? {}).takeHeldReason;

export type CreateDocInput = DocBodyInput & z.input<typeof CreateInput> & z.input<typeof TakeInput>;

/** 供应商对退货的答复（#20）：同意写同意的日期，不同意写原因 */
export const AnswerInput = z.discriminatedUnion('agreed', [
  z.object({ agreed: z.literal(true), date: docDateSchema, note: z.string().trim().max(200, '说明最多 200 字').default('') }),
  z.object({ agreed: z.literal(false), note: z.string().trim().min(2, '请写明供应商不同意的原因（至少 2 个字）').max(200, '说明最多 200 字') }),
]);

export const ApproveDocInput = ApprovalFence.extend({
  /** 盘点：每行差异的确认原因 */
  countReasons: z.record(z.string(), z.enum(COUNT_REASONS)).default({}),
  comment: ApproveInput.shape.comment,
});

// ───────────────────────── 请求摘要与收货单整理 ─────────────────────────

/**
 * 单据原请求的摘要（同一操作编号重提时比对）：
 *   · 8.1.9：不是库管入库的收货不把 direct 放进摘要（升级前就在「结果待确认」里的原请求照样对得上）；
 *   · 8.2.6：收货行的待判 holdMilli 为 0（默认）时不放进摘要（8.2.6 以前提交的收货原样重提照样对得上）；
 *   · legacy826Hash：8.2.6 原版（补丁前）把为 0 的 holdMilli 也算进了摘要，那段时间提交、结果没确认的收货重提时也认（Codex 审查 #58）；
 *     新写入的一律用 requestHash。
 */
export function docRequestHashes(body: ParsedDocBody, meta: { action: string; approveNow: boolean }) {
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
export function normalizeReceipt(raw: ParsedDocBody): ParsedDocBody {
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

import { CENTRAL_WAREHOUSE_ID, isWeightUnit, measureOf, type CountReason, type ReceiptMeasure } from '@shared/inventory';
import { badRequest, conflict, unprocessable } from '../../lib/errors';
import type { Db } from '../../db';
import type { WarehouseRef } from './doc-access';
import { fitsDecimals, formatQty, lineAmountCents, toBaseQty } from '@shared/quantity';
import { actualPriceSql, assertNotFuture, deptBalances, loadInventorySettings, weighedCapMilli } from './common';
import type { Actor, Deps } from '../../lib/context';
import { consumptionNoteMissing } from '@shared/supply';
import { loadSettings } from '../settings';
import type { ParsedDocBody } from './doc-request';
import { receiptLineProblems, rowProblemsError } from './inbound';

// ───────────────────────── 准备：校验并生成行快照 ─────────────────────────

export interface PreparedLine {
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

export interface Prepared {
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
export function measureFor(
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
export function expiryOf(m: MaterialInfo, l: { batchNo: string | null; producedOn: string | null; expiresOn: string | null }) {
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

export async function loadMaterials(db: Db, lines: { materialId: number }[]): Promise<Map<number, MaterialInfo>> {
  const unique = [...new Set(lines.map((l) => l.materialId))];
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
    assertStockMaterial(m);
  }
  return map;
}

export function assertStockMaterial(m: Pick<MaterialInfo, 'name' | 'tracked' | 'active'>) {
  if (!m.tracked) throw unprocessable('MATERIAL_NOT_TRACKED', `「${m.name}」是候选物料，尚未纳入库存管理`);
  if (!m.active) throw unprocessable('MATERIAL_INACTIVE', `「${m.name}」已停用`);
}

export function assertReceiptUnit(m: Pick<MaterialInfo, 'name' | 'inventoryUnit'>, unit: string) {
  if (m.inventoryUnit !== unit) throw conflict('RECEIPT_UNIT_CHANGED', `「${m.name}」库存单位已从${unit}改为${m.inventoryUnit}，请联系采购核对后再收货`);
}

export function checkDecimals(m: MaterialInfo, milli: number, label: string) {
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

export function baseLine(m: MaterialInfo): Omit<PreparedLine, 'qtyMilli' | 'note'> {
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

export function assertUniqueMaterials(lines: { materialId: number }[], what: string) {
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
export function receiptRoom(m: { weighed: boolean }, orderedMilli: number, receivedMilli: number, tolerancePct: number): number {
  return (m.weighed ? weighedCapMilli(orderedMilli, tolerancePct) : orderedMilli) - receivedMilli;
}

export function receiptExceedsMessage(m: { name: string; weighed: boolean }, unit: string, orderedMilli: number, receivedMilli: number, room: number, tolerancePct: number) {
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
export async function barcodeProblems(db: Db, lines: readonly { materialId: number; barcode: string | null }[]) {
  const scanned = lines.map((l, i) => ({ ...l, row: i + 1 })).filter((l) => l.barcode !== null);
  if (scanned.length === 0) return [];
  const rows = await db<{ id: number; barcode: string | null }[]>`SELECT id, barcode FROM materials WHERE id IN ${db([...new Set(scanned.map((l) => l.materialId))])}`;
  const codes = new Map(rows.map((r) => [Number(r.id), r.barcode]));
  return scanned
    .filter((l) => (codes.get(l.materialId) ?? '').toLowerCase() !== l.barcode!.toLowerCase())
    .map((l) => ({ row: l.row, message: `扫到的条码「${l.barcode}」与物料档案不一致，请重新扫码或手工选择` }));
}

export async function prepare(
  db: Db,
  deps: Deps,
  body: ParsedDocBody,
  existing: {
    id: number;
    lines: { materialId: number; bookMilli: number | null; bookMoveId: number | null }[];
    /** 修改收货单：这张单上没有采购单的行原来的单价，按行号排（2026-12-13：页面不再带单价，没带的沿用原来的）；没记单价的是 null */
    noPoPrices?: { id: number; materialId: number; priceCents: number | null }[];
  } | null,
  wh: WarehouseRef | null,
  actor: Actor,
  opts: { allowDirect?: boolean } = {},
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
      const mats = await loadMaterials(db, body.lines);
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
      const mats = await loadMaterials(db, body.lines);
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
      const mats = await loadMaterials(db, body.lines);
      if (wh?.kind === 'department') assertNoCounterUse(mats, 'dept');
      await assertCountLocations(db, body.locations, wh, body.lines);
      // 账面按盘点的仓：总仓在物料上，部门小仓在 warehouse_stock（v0.7.11）
      if (wh && wh.kind === 'department') {
        const dept = await deptBalances(db, wh.id, body.lines);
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
        srcLines.filter((l) => body.lines.some((b) => b.sourceLineId === l.id)),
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
      if (body.direct) {
        if (body.urgent) throw badRequest('库管入库不是急采；急采请在「采购 → 急采」登记');
        if (body.purchaseOrderId || body.purchaseOrderIds.length > 0) throw badRequest('库管入库不选采购单；有采购单请按采购单收货');
        if (!opts.allowDirect) throw unprocessable('DIRECT_RECEIPT_OFF', '已取消无采购单的库管入库，请按采购单收货');
      }
      // 几张采购单一起收（2026-12-12）在 insertReceiptBatch 里先拆成一张一张再到这里；走到这里还带着几张的是拆单以外的路径（修改、导入）
      if (body.purchaseOrderIds.length > 0) throw badRequest('几张采购单一起收货要新建时一次提交；修改收货单时不能再加采购单');
      if (!body.urgent && !body.direct && !body.purchaseOrderId) {
        throw unprocessable('PO_REQUIRED', `收货必须对应已确认的采购单；临时采购请由采购登记急采（合计不超过 ${capText}）`);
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
      const mats = await loadMaterials(db, body.lines);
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
        // 另加采购单以外的物品（IB7，基线 #332 ib7-po-extra-line）：采购单以外的物品一律不能另加
        if (body.lines.some((l) => l.poLineId === null)) {
          throw unprocessable('DIRECT_RECEIPT_OFF', '采购单以外的物品不能另加，请让采购补开采购单后按采购单收货');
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
        if (body.purchaseOrderId && l.poLineId !== null) {
          const pl = poLines.get(l.poLineId);
          if (!pl || pl.materialId !== m.id) throw unprocessable('PO_LINE_MISMATCH', `「${m.name}」与采购行不符，请重新选择采购单`);
          assertReceiptUnit(m, pl.inventoryUnit);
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

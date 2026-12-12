// 收货一次验收几张采购单、逐行选入库仓库（店主 2026-12-12，docs/INBOUND.md 第 7 节，PENDING_DECISIONS IB13–IB16）。
//
// 一张收货单照旧只挂一张采购单、只进一个仓：付款、结算方式、合同、应付、三单匹配、退供应商都按收货单的采购单与仓走，不动它们。
// 页面上同一供应商的几张采购单一起验收、明细每行选进哪个仓，一次提交；服务端按「采购单 × 入库仓库」拆成几张收货单，
// 在一个事务里一起生效（任何一张不过，整次都不保存），几张记同一个 receipt_group（迁移 952）。
// 这里是不碰数据库的分组与逐行核对；建单、加锁、生效在 docs.ts 的 insertReceiptBatch。

import { CENTRAL_WAREHOUSE_ID } from '@shared/inventory';
import { RECEIPT_BATCH_MAX_POS } from '@shared/inbound';

/** 一次最多关联几张采购单（页面与服务端同一个数） */
export { RECEIPT_BATCH_MAX_POS };

export interface BatchLine {
  materialId: number;
  poLineId: number | null;
  warehouseId: number | null;
}

/** 关联的采购单里的一行（读自 purchase_order_lines） */
export interface BatchPoLine {
  id: number;
  poId: number;
  materialId: number;
}

/** 拆出来的一张收货单：挂哪张采购单（库管入库为空）、进哪个仓、带原请求的第几行（从 0 数） */
export interface BatchGroup {
  purchaseOrderId: number | null;
  warehouseId: number;
  rows: number[];
}

export interface BatchPlan {
  groups: BatchGroup[];
  /** 逐行的问题（行号从 1 数，与页面上的「第几行」一致） */
  problems: { row: number; message: string }[];
  /** 采购单以外另加的行，物品却在关联的某张采购单里：不能按手填单价绕过采购单（PO_LINE_REQUIRED） */
  extrasInPo: { row: number; materialId: number }[];
}

/** 收货请求关联的采购单：几张的放在 purchaseOrderIds，一张的照升级前写在 purchaseOrderId */
export function receiptPoIds(body: { purchaseOrderId: number | null; purchaseOrderIds: readonly number[] }): number[] {
  if (body.purchaseOrderIds.length > 0) return [...new Set(body.purchaseOrderIds)];
  return body.purchaseOrderId === null ? [] : [body.purchaseOrderId];
}

/**
 * 这一行进哪个仓（IB14）：表头选了入库仓库的，每行都进它（行上写了别的仓是错的，逐行核对时报出来，与原来一样）；
 * 表头不选（「逐行选」）的按行上写的仓，行上也没写是总仓
 */
export const lineWarehouse = (header: number | null, l: { warehouseId: number | null }) => header ?? l.warehouseId ?? CENTRAL_WAREHOUSE_ID;

/** 表头不选、明细逐行选仓时，几行进的仓（去重） */
export const lineWarehouses = (body: { warehouseId: number | null; lines: readonly BatchLine[] }) => [...new Set(body.lines.map((l) => lineWarehouse(body.warehouseId, l)))];

/** 要不要拆成几张：关联了不止一张采购单，或表头不选、明细进了不止一个仓（急采照旧一张，不拆） */
export function isReceiptBatch(body: { urgent: boolean; purchaseOrderId: number | null; purchaseOrderIds: readonly number[]; warehouseId: number | null; lines: readonly BatchLine[] }) {
  if (body.urgent) return false;
  if (receiptPoIds(body).length > 1) return true;
  return body.warehouseId === null && lineWarehouses(body).length > 1;
}

/**
 * 按「采购单 × 入库仓库」分组（IB13、IB14）：
 *   · 采购单带出的行跟着它的采购单；
 *   · 采购单以外另加的行（IB7）跟着同一个仓里排在最前面的那张采购单（与原来关联一张采购单时另加的行一样，记在那张采购单的收货单上）；
 *     那个仓里没有采购单的行时跟第一张采购单；没关联采购单（库管入库）的按仓分；
 *   · 先按页面上选采购单的先后，再按仓（总仓在前）排，单号按这个顺序取。
 * 关联的几张采购单里没有一行收的，不生成收货单。
 */
export function planReceiptBatch(input: { poIds: readonly number[]; header: number | null; lines: readonly BatchLine[]; poLines: readonly BatchPoLine[] }): BatchPlan {
  const byLine = new Map(input.poLines.map((pl) => [pl.id, pl]));
  const poMaterials = new Set(input.poLines.map((pl) => pl.materialId));
  const problems: BatchPlan['problems'] = [];
  const extrasInPo: BatchPlan['extrasInPo'] = [];
  const seen = new Map<number, number>();
  const groups = new Map<string, BatchGroup>();
  const add = (po: number | null, wh: number, row: number) => {
    const key = `${po ?? 0}:${wh}`;
    const g = groups.get(key) ?? { purchaseOrderId: po, warehouseId: wh, rows: [] };
    g.rows.push(row);
    groups.set(key, g);
  };
  const extras: { index: number; wh: number }[] = [];
  input.lines.forEach((l, i) => {
    const row = i + 1;
    const wh = lineWarehouse(input.header, l);
    if (input.header !== null && l.warehouseId !== null && l.warehouseId !== input.header) {
      problems.push({ row, message: '仓库与这张单进的仓不一致' });
      return;
    }
    if (l.poLineId === null) {
      if (input.poIds.length > 0 && poMaterials.has(l.materialId)) extrasInPo.push({ row, materialId: l.materialId });
      extras.push({ index: i, wh });
      return;
    }
    const pl = byLine.get(l.poLineId);
    if (!pl) {
      problems.push({ row, message: '对应的采购单行不在关联的采购单里，请刷新后重新选采购单' });
      return;
    }
    if (pl.materialId !== l.materialId) {
      problems.push({ row, message: '物品与采购单那一行不一致，请刷新后重新选采购单' });
      return;
    }
    const first = seen.get(pl.id);
    if (first !== undefined) {
      problems.push({ row, message: `与第 ${first} 行是采购单的同一行，同一采购单行只能收在一行里` });
      return;
    }
    seen.set(pl.id, row);
    add(pl.poId, wh, i);
  });
  for (const e of extras) {
    const home = input.poIds.length === 0 ? null : (input.poIds.find((po) => groups.has(`${po}:${e.wh}`)) ?? input.poIds[0]!);
    add(home, e.wh, e.index);
  }
  const order = (po: number | null) => (po === null ? 0 : input.poIds.indexOf(po));
  const whOrder = (wh: number) => (wh === CENTRAL_WAREHOUSE_ID ? -1 : wh);
  const sorted = [...groups.values()]
    .map((g) => ({ ...g, rows: [...g.rows].sort((a, b) => a - b) }))
    .sort((a, b) => order(a.purchaseOrderId) - order(b.purchaseOrderId) || whOrder(a.warehouseId) - whOrder(b.warehouseId));
  return { groups: sorted, problems, extrasInPo };
}

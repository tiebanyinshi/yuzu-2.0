// 几张采购单一起收货、逐行选仓（店主 2026-12-12，docs/INBOUND.md 第 7 节）的拆单规则与页面上「与采购单对不上」的提醒：纯函数，不连数据库。
// 建单、加锁、一起生效与原样重提在 tests/receipt-batch.test.ts。

import { describe, expect, it } from 'vitest';
import { CENTRAL_WAREHOUSE_ID as C } from '../src/shared/inventory';
import { receiptDiffKey, receiptDiffs } from '../src/shared/inbound';
import { isReceiptBatch, lineWarehouse, planReceiptBatch, receiptPoIds, type BatchPoLine } from '../src/server/modules/inventory/receipt-batch';

const D1 = 7;
const D2 = 9;
// 采购单 10：行 101（物品 1）、102（物品 2）；采购单 20：行 201（物品 3）、202（物品 1）
const poLines: BatchPoLine[] = [
  { id: 101, poId: 10, materialId: 1 },
  { id: 102, poId: 10, materialId: 2 },
  { id: 201, poId: 20, materialId: 3 },
  { id: 202, poId: 20, materialId: 1 },
];
const l = (materialId: number, poLineId: number | null, warehouseId: number | null = null) => ({ materialId, poLineId, warehouseId });
const body = (over: Partial<Parameters<typeof isReceiptBatch>[0]>) => ({ urgent: false, purchaseOrderId: null, purchaseOrderIds: [], warehouseId: null, lines: [], ...over });

describe('receiptPoIds / lineWarehouse / isReceiptBatch', () => {
  it('几张的放 purchaseOrderIds（去重、保持页面上的先后），一张的照旧 purchaseOrderId', () => {
    expect(receiptPoIds({ purchaseOrderId: null, purchaseOrderIds: [20, 10, 20] })).toEqual([20, 10]);
    expect(receiptPoIds({ purchaseOrderId: 10, purchaseOrderIds: [] })).toEqual([10]);
    expect(receiptPoIds({ purchaseOrderId: null, purchaseOrderIds: [] })).toEqual([]);
  });

  it('表头选了仓每行都进它；表头不选按行，行上也没写是总仓', () => {
    expect(lineWarehouse(D1, { warehouseId: null })).toBe(D1);
    expect(lineWarehouse(D1, { warehouseId: D2 })).toBe(D1);
    expect(lineWarehouse(null, { warehouseId: D2 })).toBe(D2);
    expect(lineWarehouse(null, { warehouseId: null })).toBe(C);
  });

  it('不止一张采购单，或表头不选、明细进了不止一个仓才拆；急采不拆', () => {
    expect(isReceiptBatch(body({ purchaseOrderIds: [10, 20] }))).toBe(true);
    expect(isReceiptBatch(body({ purchaseOrderId: 10, lines: [l(1, 101), l(2, 102)] }))).toBe(false);
    expect(isReceiptBatch(body({ lines: [l(1, null), l(2, null, D1)] }))).toBe(true);
    // 表头不选、一行写了总仓一行没写：都是总仓
    expect(isReceiptBatch(body({ lines: [l(1, null, C), l(2, null)] }))).toBe(false);
    // 表头选了仓、某行写了别的仓：不拆，逐行核对时报这一行
    expect(isReceiptBatch(body({ warehouseId: D1, lines: [l(1, null), l(2, null, C)] }))).toBe(false);
    expect(isReceiptBatch(body({ urgent: true, purchaseOrderIds: [10, 20] }))).toBe(false);
  });
});

describe('planReceiptBatch', () => {
  it('按「采购单 × 仓」分组：先按选采购单的先后、再按仓（总仓在前）；另加的行跟同一个仓里最前面的那张采购单', () => {
    const plan = planReceiptBatch({
      poIds: [20, 10],
      header: null,
      lines: [l(1, 101), l(2, 102, D1), l(3, 201, D1), l(4, null, D1), l(5, null), l(6, null, D2)],
      poLines,
    });
    expect(plan.problems).toEqual([]);
    expect(plan.extrasInPo).toEqual([]);
    expect(plan.groups).toEqual([
      // 采购单 20 排在前：进小仓 D1 的第 3 行，另加的第 4 行（D1 里最前面的采购单是 20）
      { purchaseOrderId: 20, warehouseId: D1, rows: [2, 3] },
      // D2 里没有采购单的行：另加的第 6 行跟第一张采购单 20
      { purchaseOrderId: 20, warehouseId: D2, rows: [5] },
      // 采购单 10：总仓的第 1 行与另加的第 5 行（总仓里只有 10 的行），小仓 D1 的第 2 行
      { purchaseOrderId: 10, warehouseId: C, rows: [0, 4] },
      { purchaseOrderId: 10, warehouseId: D1, rows: [1] },
    ]);
  });

  it('表头选了仓：都进它，只按采购单拆；某行写了别的仓列出行号', () => {
    const ok = planReceiptBatch({ poIds: [10, 20], header: D1, lines: [l(1, 101), l(3, 201), l(9, null)], poLines });
    expect(ok.groups).toEqual([
      { purchaseOrderId: 10, warehouseId: D1, rows: [0, 2] },
      { purchaseOrderId: 20, warehouseId: D1, rows: [1] },
    ]);
    const bad = planReceiptBatch({ poIds: [10, 20], header: D1, lines: [l(1, 101), l(3, 201, C)], poLines });
    expect(bad.problems).toEqual([{ row: 2, message: '仓库与这张单进的仓不一致' }]);
  });

  it('没关联采购单（库管入库）：只按仓分', () => {
    const plan = planReceiptBatch({ poIds: [], header: null, lines: [l(1, null, D1), l(2, null), l(3, null, D1)], poLines: [] });
    expect(plan.groups).toEqual([
      { purchaseOrderId: null, warehouseId: C, rows: [1] },
      { purchaseOrderId: null, warehouseId: D1, rows: [0, 2] },
    ]);
  });

  it('关联的采购单里一行都没收的那张不生成收货单', () => {
    const plan = planReceiptBatch({ poIds: [10, 20], header: null, lines: [l(3, 201)], poLines });
    expect(plan.groups).toEqual([{ purchaseOrderId: 20, warehouseId: C, rows: [0] }]);
  });

  it('逐行核对：采购单行不在关联的采购单里、物品对不上、同一采购单行收了两行，一起列出行号', () => {
    const plan = planReceiptBatch({ poIds: [10], header: null, lines: [l(1, 101), l(3, 201), l(9, 102), l(1, 101, D1)], poLines: poLines.filter((p) => p.poId === 10) });
    expect(plan.problems).toEqual([
      { row: 2, message: '对应的采购单行不在关联的采购单里，请刷新后重新选采购单' },
      { row: 3, message: '物品与采购单那一行不一致，请刷新后重新选采购单' },
      { row: 4, message: '与第 1 行是采购单的同一行，同一采购单行只能收在一行里' },
    ]);
  });

  it('另加的行是关联的任何一张采购单里有的物品：不能按手填单价另收（PO_LINE_REQUIRED）', () => {
    // 物品 1 在采购单 10 和 20 里都有；物品 3 只在 20 里
    const plan = planReceiptBatch({ poIds: [10, 20], header: null, lines: [l(2, 102), l(3, null), l(8, null)], poLines });
    expect(plan.extrasInPo).toEqual([{ row: 2, materialId: 3 }]);
  });
});

describe('receiptDiffs（IB16：明细与关联的采购单对不上的提醒）', () => {
  const pos = [
    {
      id: 10,
      docNo: 'CG-A',
      lines: [
        { id: 101, materialId: 1, materialName: '抽纸', baseQtyMilli: 10_000, receivedMilli: 0, inventoryUnit: '包' },
        { id: 102, materialId: 2, materialName: '纸杯', baseQtyMilli: 5_000, receivedMilli: 5_000, inventoryUnit: '条' },
      ],
    },
    { id: 20, docNo: 'CG-B', lines: [{ id: 201, materialId: 3, materialName: '鲜虾', baseQtyMilli: 4_000, receivedMilli: 1_000, inventoryUnit: '斤' }] },
  ];
  const row = (n: number, materialId: number, poLineId: number | null, deliveredMilli: number | null) => ({ row: n, materialId, poLineId, deliveredMilli });

  it('一一对应、送达等于未到数量：没有提醒（其中拒收或待判的由那一行自己写原因）；没关联采购单的不核对', () => {
    expect(receiptDiffs(pos, [row(1, 1, 101, 10_000), row(2, 3, 201, 3_000)])).toEqual([]);
    expect(receiptDiffs([], [row(1, 9, null, 1_000)])).toEqual([]);
  });

  it('另加的、删掉的（已收齐的行不算）、送达少的、送达多的都列出来：另加的在前，再没收的，再数量不同的', () => {
    const diffs = receiptDiffs(pos, [row(1, 1, 101, 6_000), row(2, 9, null, 1_000)]);
    expect(diffs).toEqual([
      { kind: 'extra', row: 2, materialId: 9 },
      { kind: 'missing', poId: 20, poNo: 'CG-B', poLineId: 201, materialId: 3, name: '鲜虾', outstandingMilli: 3_000, unit: '斤' },
      { kind: 'short', row: 1, poNo: 'CG-A', name: '抽纸', deliveredMilli: 6_000, outstandingMilli: 10_000, unit: '包' },
    ]);
    expect(receiptDiffs(pos, [row(1, 1, 101, 10_000), row(2, 3, 201, 3_200)])).toEqual([
      { kind: 'over', row: 2, poNo: 'CG-B', name: '鲜虾', deliveredMilli: 3_200, outstandingMilli: 3_000, unit: '斤' },
    ]);
  });

  it('还没填好数量的行不比数量', () => {
    expect(receiptDiffs(pos, [row(1, 1, 101, null), row(2, 3, 201, 3_000)])).toEqual([]);
  });

  it('「已核对」跟着对不上的地方走：只改数量不用重新勾，多了一处或换了一处要重新勾', () => {
    const a = receiptDiffKey(receiptDiffs(pos, [row(1, 1, 101, 6_000), row(2, 3, 201, 3_000)]));
    expect(receiptDiffKey(receiptDiffs(pos, [row(1, 1, 101, 7_000), row(2, 3, 201, 3_000)]))).toBe(a);
    expect(receiptDiffKey(receiptDiffs(pos, [row(1, 1, 101, 6_000)]))).not.toBe(a);
    expect(receiptDiffKey(receiptDiffs(pos, [row(1, 1, 101, 6_000), row(2, 3, 201, 3_000), row(3, 9, null, 1)]))).not.toBe(a);
  });
});

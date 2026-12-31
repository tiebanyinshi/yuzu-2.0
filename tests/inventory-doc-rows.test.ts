import { expect, test } from 'vitest';
import type { InvDoc, InvDocType, Material } from '../src/shared/inventory';
import type { PoLine, PurchaseOrder } from '../src/shared/purchasing';
import { blankLine, formFromDoc, poPack, type LineDraft } from '../src/client/features/inventory/docDraft';
import { resolveDocRows } from '../src/client/features/inventory/docLineValue';

type Context = Parameters<typeof resolveDocRows>[1];
const base = (text: string) => ({ unit: 'base' as const, text });
const material = { id: 7, name: '饮料', inventoryUnit: '瓶', purchaseUnit: '箱', purchaseFactorMilli: 12000, decimals: 0, stockMilli: 24000, refPriceCents: 3000 } as Material;
const context = (type: InvDocType, over: Partial<Context> = {}): Context => ({
  type,
  materials: new Map([[7, material]]),
  scope: { kind: 'central' },
  data: { countBig: { countBigPct: 2, countBigCents: 50000 }, weighTolerancePct: 10 },
  sameIds: new Set(),
  poLines: new Map(),
  pos: [],
  posReady: false,
  urgent: false,
  showPrice: false,
  editing: false,
  priceHints: new Map(),
  ...over,
});
const row = (type: InvDocType, fields: Partial<LineDraft>, over?: Partial<Context>) => resolveDocRows([blankLine(7, fields)], context(type, over))[0]!;

test('出库按采购单位换算，数量不能超过库存，也不能换算出半瓶', () => {
  expect(row('issue', { qty: { text: '2', unit: 'pack' } })).toMatchObject({ ready: true, after: 0 });
  expect(row('issue', { qty: { text: '2.5', unit: 'pack' } })).toMatchObject({ ready: false, after: -6000 });
  expect(row('issue', { qty: { text: '0.1', unit: 'pack' } }).error).toContain('整瓶');
  expect(row('issue', { qty: base('0') }).ready).toBe(false);
  expect(row('opening', { qty: base('0') })).toMatchObject({ ready: true, after: 0 });
});

test('同一种物料的退货按原明细编号取剩余额度和原价，保持录入顺序', () => {
  const source = {
    lines: [
      { id: 31, qtyMilli: 4000, returnedMilli: 3000, priceCents: 1200, factorMilli: 12000 },
      { id: 42, qtyMilli: 5000, returnedMilli: 1000, priceCents: 3000, factorMilli: 12000 },
    ],
  } as InvDoc;
  const lines = [42, 31].map((sourceLineId) => blankLine(7, { sourceLineId, qty: base('2') }));
  const before = structuredClone(lines);
  const rows = resolveDocRows(lines, context('supplier_return', { source }));
  expect(rows[0]).toMatchObject({ ready: true, amount: 500, maxReturn: 4000, after: 22000 });
  expect(rows[1]).toMatchObject({ ready: false, amount: 200, maxReturn: 1000, error: '最多 1 瓶' });
  expect(lines).toEqual(before);
  expect(row('issue_return', lines[0]!, { source }).after).toBe(26000);
});

test('盘点只有总仓空白行可采纳账面，过期账面和大差异要先处理', () => {
  const sameIds = new Set([7]);
  expect(row('count', {}, { sameIds })).toMatchObject({ same: true, ready: true, diff: 0 });
  expect(row('count', {}, { sameIds, scope: { kind: 'dept' } })).toMatchObject({ same: false, ready: false });
  expect(row('count', { stale: true }, { sameIds }).error).toContain('重新核对');
  expect(row('count', { qty: base('20') }, { sameIds })).toMatchObject({ same: false, big: true, diff: -4000, ready: false });
});

test('收货只按合格实收入库计价，拒收与待判分别计算', () => {
  const fields = { delivered: base('10'), acceptedTouched: true, accepted: base('6'), hold: '3', price: '30', rejectReason: '破损' };
  expect(row('receipt', fields, { showPrice: true })).toMatchObject({ ready: true, after: 30000, amount: 1500, rejected: 1000, gap: 4000 });
  expect(row('receipt', { ...fields, hold: '5' }).error).toContain('待判');
  expect(row('receipt', { ...fields, redeliver: '2' }).error).toContain('待补');
  expect(row('receipt', { ...fields, rejectReason: '' }).error).toContain('拒收原因');
  expect(row('receipt', fields)).toMatchObject({ price: null, amount: null });
});

test('采购单全部加载后才禁止以额外行重复收货，检查覆盖每一张采购单', () => {
  const pos = [{ lines: [{ materialId: 2 }] }, { lines: [{ materialId: 7 }] }] as PurchaseOrder[];
  const line = { delivered: base('2') };
  expect(row('receipt', line, { pos, posReady: false }).ready).toBe(true);
  expect(row('receipt', line, { pos, posReady: true }).error).toContain('采购单带出');
});

test('采购单一箱 12 瓶，档案改成一包 6 瓶后，重开收货草稿仍按原箱计价，另填的点数单位优先', () => {
  const pl = { id: 15, materialId: 7, inventoryUnit: '瓶', purchaseUnit: '箱', factorMilli: 12000, baseQtyMilli: 12000, receivedMilli: 0, priceCents: 12000 } as PoLine;
  const current = { ...material, purchaseUnit: '包', purchaseFactorMilli: 6000 };
  const materials = new Map([[7, current]]);
  const over = { materials, poLines: new Map([[pl.id, pl]]), showPrice: true };
  const draft = { poLineId: pl.id, delivered: { unit: 'pack' as const, text: '1' } };
  expect(row('receipt', draft, over)).toMatchObject({ ready: true, delivered: { milli: 12000 }, accepted: { milli: 12000 }, amount: 12000 });
  const doc = { docType: 'receipt', lines: [{ ...poPack(pl), materialId: 7, poLineId: pl.id, deliveredMilli: 12000, qtyMilli: 6000 }] } as InvDoc;
  const edit = formFromDoc(doc, materials).lines[0]!;
  expect(edit.delivered).toEqual(draft.delivered);
  expect(edit.accepted).toEqual({ unit: 'pack', text: '0.5' });
  expect(row('receipt', edit, { ...over, poLines: new Map([[pl.id, { ...pl, factorMilli: 6000 }]]) })).toMatchObject({ ready: false, error: expect.stringContaining('包装已变') });
  expect(row('receipt', draft, { ...over, poLines: new Map() })).toMatchObject({ ready: false, error: '正在核对采购单' });
  expect(row('receipt', { ...draft, measure: 'custom', measureUnit: '托', measureFactor: '4' }, over)).toMatchObject({ ready: true, accepted: { milli: 4000 }, amount: 4000 });
  expect(row('receipt', draft, { ...over, materials: new Map([[7, { ...current, inventoryUnit: '罐' }]]) })).toMatchObject({ ready: false, error: expect.stringContaining('库存单位') });
});

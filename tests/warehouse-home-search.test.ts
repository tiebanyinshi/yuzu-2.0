import { expect, it } from 'vitest';
import { matchesStockSku } from '../src/client/features/inventory/warehouseSearch';

it('总仓与部门小仓共用 SKU 搜索，现编码、旧编码和条码都能与品名、规格组合', () => {
  const sku = { code: 'W-001', formerCodes: ['Old-12', 'K-39'], barcode: '0012345678', name: '一次性毛巾', specification: '10条', category: '洗浴' };
  for (const [term, expected] of [
    [' W-001  毛巾 ', true],
    ['old-12 10条', true],
    ['K-39 洗浴', true],
    ['0012345678', true],
    ['0012345678 浴巾', false],
    ['  ', true],
  ] as const)
    expect(matchesStockSku(term)(sku), term).toBe(expected);
  const inAisle = matchesStockSku('A1 毛巾');
  expect(inAisle({ ...sku, location: 'A1' })).toBe(true);
  expect(inAisle(sku)).toBe(false);
  const old = { ...sku, formerCodes: undefined, barcode: null };
  expect(matchesStockSku('null')(old)).toBe(false);
  expect(matchesStockSku('undefined')(old)).toBe(false);
});

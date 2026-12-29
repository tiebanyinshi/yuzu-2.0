import { expect } from 'vitest';
import { test } from './steps';
import { searchMaterials } from '../src/shared/inbound';
import type { Material } from '../src/shared/inventory';
import { choiceWarning, matchingCode, pickedBarcode, unitHint } from '../src/client/features/inventory/inboundChoice';

const small = {
  id: 1,
  name: '山泉饮用水',
  code: 'SKU810',
  brand: '东山',
  barcode: 'A-810',
  specification: '350 mL',
  tracked: true,
  active: true,
  category: '水',
  location: '',
  formerCodes: ['OLD810'],
} as Material;
const large = { ...small, id: 2, code: 'SKU810B', brand: '西山', barcode: 'B-810', specification: '550 mL', formerCodes: ['OLD550'] };

test('入库按编号、品牌、规格和条码辨别同名物品', async ({ step }) => {
  const warning = (text: string, items: Material[] = [small, large]) => choiceWarning(searchMaterials(items, text), text);
  await step('有同名候选时先选规格，唯一精确命中、已用品牌或规格筛到一项时不多拦一次', () => {
    expect(warning('山泉')).toBeTruthy();
    expect(choiceWarning(searchMaterials([small, large], '山泉', 1), '山泉')).toBe('有同名物品');
    expect(warning('SKU81', [small])).toBe('未匹配完整编号或条码');
    expect(warning('山泉', [small, { ...large, active: false }])).toBeNull();
    expect(warning('山泉', [small, { ...large, tracked: false }])).toBeNull();
    expect(warning(' 山泉 550 ')).toBeNull();
    expect(warning('西山')).toBeNull();
    expect(warning(' sku810 ')).toBeNull();
    expect(warning('')).toBeNull();
  });
  await step('一件的原编号与另一件条码重叠时不自动选，只有选到条码所属物品才带入该码', () => {
    const other = { ...large, barcode: 'OLD810' };
    const input = ' old810 ';
    expect(warning(input, [small, other])).toBeTruthy();
    expect(matchingCode(small.formerCodes, input)).toBe('OLD810');
    expect(pickedBarcode(small, input)).toBeNull();
    expect(pickedBarcode(other, input)).toBe('OLD810');
    expect(pickedBarcode(small, 'SKU810')).toBeNull();
    expect(pickedBarcode(small, 'A-81')).toBeNull();
    expect(pickedBarcode({ barcode: null }, '')).toBeNull();
  });
});

test('入库单位依据档案里的千分数换算', async ({ step }) => {
  const item = { purchaseUnit: '箱', inventoryUnit: '瓶', purchaseFactorMilli: 24000, decimals: 0 };
  await step('采购包装及零点几的称重换算按档案展示', () => {
    expect(unitHint(item)).toBe('1 箱 = 24 瓶');
    expect(unitHint({ ...item, purchaseUnit: '袋', inventoryUnit: '千克', purchaseFactorMilli: 750, decimals: 3 })).toBe('1 袋 = 0.75 千克');
  });
  await step('同单位只显示一次，无有效包装换算时不推算', () => {
    expect(unitHint({ ...item, purchaseUnit: '瓶' })).toBe('瓶');
    for (const purchaseFactorMilli of [1000, 0, -10, Number.NaN, 0.1]) expect(unitHint({ ...item, purchaseFactorMilli })).toBe('箱 / 瓶');
  });
});

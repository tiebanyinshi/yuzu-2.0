import type { MaterialSearch } from '@shared/inbound';
import type { Material } from '@shared/inventory';
import { conversionText } from '@shared/quantity';
import { hasPack, type UnitInfo } from './qtyEntry';

/** 唯一精确命中仍可直接带入。编号冲突或首项有同名备选时，先让人选。 */
export function choiceWarning({ exact, list, firstHasNamesake }: MaterialSearch, query: string) {
  if (exact.length > 1) return '同一码对应多个物品';
  const first = list[0];
  if (!query.trim() || exact.length || !first) return null;
  if (firstHasNamesake) return '有同名物品';
  return /^[0-9A-Za-z-]{4,32}$/.test(query.trim()) && /\d/.test(query) ? '未匹配完整编号或条码' : null;
}

/** 只按本次选中的档案和本次输入核对。扫到编号、原编号时不能沿用搜索框里上一次的条码。 */
export function matchingCode(codes: readonly string[] | undefined, query: string) {
  const text = query.trim().toLowerCase();
  return text ? codes?.find((code) => code.trim().toLowerCase() === text) : undefined;
}

/** 与数量录入框采用同一采购包装口径，没有可用换算关系时只列单位。 */
export function unitHint(m: UnitInfo) {
  const { purchaseUnit, inventoryUnit, purchaseFactorMilli } = m;
  if (!purchaseUnit || purchaseUnit === inventoryUnit) return inventoryUnit;
  if (!hasPack(m) || !Number.isSafeInteger(purchaseFactorMilli) || purchaseFactorMilli <= 0) return `${purchaseUnit} / ${inventoryUnit}`;
  return conversionText(purchaseUnit, purchaseFactorMilli, inventoryUnit);
}

export function pickedBarcode(m: Pick<Material, 'barcode'>, query: string) {
  return (m.barcode && matchingCode([m.barcode], query)) || null;
}

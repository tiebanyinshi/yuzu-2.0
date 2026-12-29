import { searchMaterials, type MaterialSearch } from '@shared/inbound';
import type { Material } from '@shared/inventory';
import { conversionText } from '@shared/quantity';
import { hasPack, type UnitInfo } from './qtyEntry';

/** 唯一精确命中仍可直接带入。编号冲突或首项有同名备选时，先让人选。 */
function choiceWarning({ exact, list }: MaterialSearch, query: string) {
  if (exact.length > 1) return '同一码对应多个物品';
  const first = list[0];
  if (!query.trim() || exact.length || !first) return null;
  if (list.some((m) => m.id !== first.id && m.name.trim() === first.name.trim())) return '有同名物品';
  return /^[0-9A-Za-z-]{4,32}$/.test(query.trim()) && /\d/.test(query) ? '未匹配完整编号或条码' : null;
}

// 先对全部匹配项排除同名歧义，再限制渲染条数。空输入只展示前几项。
export function inboundChoices(materials: readonly Material[], query: string, limit = 40) {
  const result = searchMaterials(materials, query, query.trim() ? materials.length : limit);
  return { exact: result.exact, list: result.list.slice(0, limit), warning: choiceWarning(result, query) };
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

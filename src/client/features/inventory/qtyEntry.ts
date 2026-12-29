// 数量输入和回填共用的整数换算。草稿与单据行无需加载输入控件。
import type { Material } from '@shared/inventory';
import { formatQty, parseQty, toBaseQty, toPurchaseQty } from '@shared/quantity';

export interface QtyEntry {
  text: string;
  /** base = 库存单位；pack = 采购单位 */
  unit: 'base' | 'pack';
}

export const emptyQty = (unit: QtyEntry['unit'] = 'base'): QtyEntry => ({ text: '', unit });

export function qtyEntryFromMilli(milli: number | null, m: Pick<Material, 'purchaseFactorMilli'>, unit: QtyEntry['unit'] = 'base'): QtyEntry {
  if (milli === null) return emptyQty(unit);
  if (unit === 'pack') {
    const packs = toPurchaseQty(milli, m.purchaseFactorMilli);
    if (packs !== null) return { text: formatQty(packs).replace(/,/g, ''), unit: 'pack' };
  }
  return { text: formatQty(milli).replace(/,/g, ''), unit: 'base' };
}

export type UnitInfo = Pick<Material, 'inventoryUnit' | 'purchaseUnit' | 'purchaseFactorMilli' | 'decimals'>;

export const hasPack = (m: UnitInfo) => m.purchaseUnit !== m.inventoryUnit && m.purchaseFactorMilli !== 1000;

/** 录入值 → 库存单位 milli；返回 error 说明为什么不能用 */
export function resolveQty(entry: QtyEntry, m: UnitInfo): { milli: number | null; entered: number | null; error: string | null } {
  if (!entry.text.trim()) return { milli: null, entered: null, error: null };
  if (entry.unit === 'pack' && hasPack(m)) {
    const packs = parseQty(entry.text, 3);
    if (packs === null) return { milli: null, entered: null, error: '数量格式不正确' };
    const base = toBaseQty(packs, m.purchaseFactorMilli);
    if (base === null || base % 10 ** (3 - m.decimals) !== 0) {
      return { milli: null, entered: null, error: `换算后不是整${m.inventoryUnit}，请改按${m.inventoryUnit}录入` };
    }
    return { milli: base, entered: packs, error: null };
  }
  const milli = parseQty(entry.text, m.decimals);
  if (milli === null) {
    return { milli: null, entered: null, error: m.decimals === 0 ? `请填写整数${m.inventoryUnit}` : `最多 ${m.decimals} 位小数` };
  }
  return { milli, entered: milli, error: null };
}

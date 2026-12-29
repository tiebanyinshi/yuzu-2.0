import type { Material } from '@shared/inventory';

type StockSku = Pick<Material, 'code' | 'barcode' | 'name' | 'specification' | 'category' | 'formerCodes'> & { location?: string };

/** 总仓和部门小仓都能扫条码、查旧编码。空格分隔的词可分别匹配同一 SKU 的不同字段。 */
export function matchesStockSku(query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (sku: StockSku) => {
    if (!words.length) return true;
    const text = [sku.code, sku.barcode, sku.name, sku.specification, sku.category, sku.location, ...(sku.formerCodes ?? [])].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  };
}

import type { CostCard } from './cost-cards';
import type { ItemRecipe } from './stock-usage';

/** 只用旧卡真实的外键核对。新卡 itemId 属于独立原料库，取值恰好与物料编号相同也没有关联。 */
export function recipeRelation(recipe: Pick<ItemRecipe, 'itemId' | 'recipeId'>, card: Pick<CostCard, 'legacy' | 'source'>) {
  if (!card.legacy) return '独立原料卡，仅供对照';
  const source = card.source;
  if (!source || (source.serviceItemId === null && source.recipeId === null)) return '旧卡未记项目或配方';
  if (source.serviceItemId !== null && source.serviceItemId !== recipe.itemId) return '旧卡属于其他销售项目';
  if (source.recipeId !== null && source.recipeId === recipe.recipeId) return '旧卡取自本版配方';
  if (source.serviceItemId === recipe.itemId) return source.recipeId === null ? '同一销售项目，未记配方' : '同一销售项目，配方版本不同';
  return '旧卡未对应本版配方';
}

export function matchesRecipe(r: ItemRecipe, keyword: string) {
  const k = keyword.trim().toLowerCase();
  const has = (value: string | null) => value?.toLowerCase().includes(k);
  return !k || has(r.skuCode) || has(r.itemName) || has(r.category) || r.lines.some((l) => has(l.materialCode) || has(l.materialName));
}

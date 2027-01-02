import type { EmenuCategoryView, EmenuDishView, EmenuPageView } from '@shared/emenu';
import type { SearchHit } from './overlays';
import type { CartHit } from './cart';

export interface FlatPage {
  category: EmenuCategoryView;
  page: EmenuPageView;
  /** 在这个分类里是第几页 */
  pageNo: number;
}

/** 按菜单顺序排页，并按价目项目索引。一个规格可以排在多个分类，任何一处开放都算可选。 */
export function indexMenu(categories: EmenuCategoryView[]) {
  const flat: FlatPage[] = [];
  const items = new Map<number, CartHit>();
  // 另收费的酒水（自助桌用）：每个规格、每样加料都认
  const extra = new Set<number>();
  for (const category of categories) {
    category.pages.forEach((page, pageNo) => {
      flat.push({ category, page, pageNo });
      for (const dish of page.dishes) {
        if (!dish) continue;
        for (const spec of dish.specs) {
          const open = category.open || (items.get(spec.itemId)?.open ?? false);
          items.set(spec.itemId, { dish, spec, open });
          if (spec.extraCharge) extra.add(spec.itemId);
          for (const a of spec.options?.addons ?? []) if (a.extraCharge) extra.add(a.itemId);
        }
      }
    });
  }

  // 同一道菜只保留第一次匹配的位置，点搜索结果时翻到那一页。
  const searchHits = (q: string): SearchHit[] => {
    const needle = q.toLowerCase();
    const seen = new Set<number>();
    const out: SearchHit[] = [];
    flat.forEach((f, pageIndex) => {
      for (const d of f.page.dishes) {
        if (!d || seen.has(d.id)) continue;
        if (`${d.name}${d.tagline}`.toLowerCase().includes(needle) || `${d.nameEn} ${d.taglineEn}`.toLowerCase().includes(needle)) {
          seen.add(d.id);
          out.push({ dish: d, pageIndex });
        }
      }
    });
    return out;
  };

  return { flat, hitOf: (itemId: number) => items.get(itemId), isExtra: (itemId: number) => extra.has(itemId), searchHits };
}

/** 大图上一道 / 下一道只在同一个分类内切换；重复排版的菜只看一次。 */
export function dishDetail(category: EmenuCategoryView, dishId: number) {
  const unique = new Map<number, EmenuDishView>();
  for (const page of category.pages) {
    for (const dish of page.dishes) {
      if (dish) unique.set(dish.id, dish);
    }
  }
  const dishes = Array.from(unique.values());
  const i = dishes.findIndex((dish) => dish.id === dishId);
  if (i < 0) return null;
  return { dish: dishes[i]!, prev: dishes[i - 1], next: dishes[i + 1] };
}

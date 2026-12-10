// 后台菜单与工作台菜单页对一对（8.4.x 品牌部《电子菜单工作台需求汇总》第 3 条，docs/STUDIO_DEVICE.md）：只有算术，方便单测。
//
// 工作台的菜单页画的就是后台「电子菜单 → 分类与版面」排的（与平板读同一份）。这里数清楚：后台一共排了几类几页几道菜、
// 画布上按现在选的时段看得到几类几页、哪些分类还没排页、哪些菜缺图缺英文缺价格、哪些单独改过的页后台已经没有了（或换了版式）。

import type { EmenuMenu } from '@shared/emenu';
import { isPageImage, pageKeyOf, stalePageImages, unpinImage, type StudioDoc, type StudioEmenuCatalog } from '@shared/studio';

/** 与 emenuBlocks 的 flatPages 同一个顺序（分类按排序、各分类的页按先后）；这里不引那个文件，免得把画布部件带进纯算术 */
const flatPages = (menu: EmenuMenu | null) => (menu?.categories ?? []).flatMap((category) => category.pages.map((page, pageNo) => ({ category, page, pageNo })));

export interface MenuTotals {
  categories: number;
  pages: number;
  dishes: number;
}

/** 后台一共排了几类（有页的）、几页、几道菜；还没排页的分类单列 */
export function catalogTotals(catalog: StudioEmenuCatalog): MenuTotals & { empty: string[] } {
  const withPages = catalog.categories.filter((c) => c.pages.length > 0);
  return {
    categories: withPages.length,
    pages: withPages.reduce((n, c) => n + c.pages.length, 0),
    dishes: withPages.reduce((n, c) => n + c.pages.reduce((m, p) => m + p.dishes, 0), 0),
    empty: catalog.categories.filter((c) => c.pages.length === 0).map((c) => c.name),
  };
}

/** 画布上（按现在选的时段）看得到几类、几页、几道菜 */
export function viewTotals(menu: EmenuMenu | null): MenuTotals {
  const cats = menu?.categories ?? [];
  return {
    categories: cats.length,
    pages: cats.reduce((n, c) => n + c.pages.length, 0),
    dishes: cats.reduce((n, c) => n + c.pages.reduce((m, p) => m + p.dishes.filter(Boolean).length, 0), 0),
  };
}

/** 后台排了页、但按现在选的时段画布上看不到的分类 */
export function hiddenByView(catalog: StudioEmenuCatalog, menu: EmenuMenu | null): string[] {
  const shown = new Set((menu?.categories ?? []).map((c) => c.id));
  return catalog.categories.filter((c) => c.pages.length > 0 && !shown.has(c.id)).map((c) => c.name);
}

export type DishGapKind = '图' | '英文' | '价格';
export interface DishGap {
  /** 在画布的页选择里是第几页（flatPages 的下标） */
  index: number;
  where: string;
  name: string;
  missing: DishGapKind[];
}

/** 画布上这些页里缺东西的菜：没有图、没有英文名、没有价格（每道菜只报一次，记在它第一次出现的那一页） */
export function dishGaps(menu: EmenuMenu | null): DishGap[] {
  const out: DishGap[] = [];
  const seen = new Set<number>();
  flatPages(menu).forEach((f, index) => {
    for (const d of f.page.dishes) {
      if (!d || seen.has(d.id)) continue;
      seen.add(d.id);
      const missing: DishGapKind[] = [];
      if (!d.imageUrl) missing.push('图');
      if (!d.nameEn.trim()) missing.push('英文');
      if (d.specs.length === 0 || d.specs.every((s) => s.price <= 0)) missing.push('价格');
      if (missing.length) out.push({ index, where: `${f.category.name} 第 ${f.pageNo + 1} 页`, name: d.name, missing });
    }
  });
  return out;
}

/**
 * 单独改过、但后台已经没有这一页（分类停用、页删了）或这一页换了版式的：平板上这些改动不会用上（effectiveOverride 只认版式对得上的），
 * 留着只会让人以为改过。给回页的编号，可以一键清掉。
 */
export function stalePages(doc: StudioDoc, catalog: StudioEmenuCatalog): string[] {
  const layouts = new Map<string, string>();
  for (const c of catalog.categories) for (const p of c.pages) layouts.set(pageKeyOf(c.id, p.pageNo), p.layout);
  return Object.entries(doc.pages ?? {})
    .filter(([key, p]) => layouts.get(key) !== p.layout)
    .map(([key]) => key);
}

/** 清掉这几页单独改的（不动版式、不动别的页） */
export function dropPages(doc: StudioDoc, keys: readonly string[]): StudioDoc {
  if (!doc.pages || keys.length === 0) return doc;
  const pages = { ...doc.pages };
  for (const k of keys) delete pages[k];
  const next = { ...doc, pages };
  if (Object.keys(pages).length === 0) delete (next as { pages?: unknown }).pages;
  return next;
}

/** 后台排的每一页（不分时段）：编号 → 「分类 第 n 页」 */
export function catalogPageNames(catalog: StudioEmenuCatalog): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of catalog.categories) for (const p of c.pages) out.set(pageKeyOf(c.id, p.pageNo), `${c.name} 第 ${p.pageNo + 1} 页`);
  return out;
}

/** 嵌在后台已经没有的页上的图（8.4.x 导入图片，docs/STUDIO_IMAGES.md）：平板上哪一页都不画 */
export function stalePageImageIds(doc: StudioDoc, catalog: StudioEmenuCatalog): string[] {
  return stalePageImages(doc.screens.menu?.nodes ?? [], new Set(catalogPageNames(catalog).keys())).map((n) => n.id);
}

/** 这几张图改成每一页都有（del：删掉） */
export function fixPageImages(doc: StudioDoc, ids: readonly string[], del: boolean): StudioDoc {
  const menu = doc.screens.menu;
  if (!menu || ids.length === 0) return doc;
  const set = new Set(ids);
  const nodes = del ? menu.nodes.filter((n) => !set.has(n.id)) : menu.nodes.map((n) => (set.has(n.id) && isPageImage(n) ? unpinImage(n) : n));
  return { ...doc, screens: { ...doc.screens, menu: { ...menu, nodes } } };
}

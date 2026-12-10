// 嵌在菜单页某一页里的图（8.4.x，品牌部《电子菜单工作台需求汇总》4 第 1 条，docs/STUDIO_IMAGES.md）。前后端、平板、工作台共用的算术。
//
// 图片节点写了 page（「分类编号-第几页」）就只画在那一页里、跟着那一页左右翻；没写的照旧是「菜单页」这一屏的装饰、每一页都有。
// 在这一屏的节点里排在「菜单页」那一块前面的垫在菜的下面（当底图），排在后面的盖在菜的上面；顶栏、翻页圆点、每页都有的装饰
// 总在它们上面（平板上它们画在那一页里面，工作台的画布照同样画）。

import type { StudioImageNode, StudioNode } from './format';

/** 「菜单页」那一块（11 种版式的菜单页都画在它里面） */
export const MENU_PAGES_BLOCK = 'menu.pages';

export type PageImageNode = StudioImageNode & { page: string };

/** 嵌在某一页里的图 */
export const isPageImage = (n: StudioNode): n is PageImageNode => n.type === 'image' && !!n.page;

const isPagesBlock = (n: StudioNode) => n.type === 'block' && n.block === MENU_PAGES_BLOCK;

/** 这一页的图：under 垫在菜下面、over 盖在菜上面（各按图层的先后，后面的在上）；藏起来的不画 */
export function pageImagesOf(nodes: readonly StudioNode[], pageKey: string | null | undefined): { under: PageImageNode[]; over: PageImageNode[] } {
  const under: PageImageNode[] = [];
  const over: PageImageNode[] = [];
  if (!pageKey) return { under, over };
  let after = false;
  for (const n of nodes) {
    if (isPagesBlock(n)) after = true;
    else if (isPageImage(n) && n.page === pageKey && !n.hidden) (after ? over : under).push(n);
  }
  return { under, over };
}

/** 这张图垫在菜的下面（图层里排在「菜单页」前面）；没有「菜单页」那一块时算盖在上面 */
export function isUnderDishes(nodes: readonly StudioNode[], id: string): boolean {
  const at = nodes.findIndex((n) => n.id === id);
  const pages = nodes.findIndex(isPagesBlock);
  return at >= 0 && pages >= 0 && at < pages;
}

/**
 * 把一张图挪到「菜单页」那一块的前面（垫在菜下面）或后面（盖在菜上面），返回新的一列（原来的不动）。
 * 已经在那一边的原样返回；挪过去的紧挨着「菜单页」——垫在下面的在其余垫着的上面，盖在上面的在其余盖着的下面。
 */
export function placeAroundPages(nodes: readonly StudioNode[], id: string, under: boolean): readonly StudioNode[] {
  const node = nodes.find((n) => n.id === id);
  if (!node || nodes.findIndex(isPagesBlock) < 0 || isUnderDishes(nodes, id) === under) return nodes;
  const rest = nodes.filter((n) => n.id !== id);
  const pages = rest.findIndex(isPagesBlock);
  const out = rest.slice();
  out.splice(under ? pages : pages + 1, 0, node);
  return out;
}

/** 新加一张图插在哪：垫在菜下面的插在「菜单页」前面，别的加到最上面（undefined） */
export function insertIndexFor(nodes: readonly StudioNode[], under: boolean): number | undefined {
  if (!under) return undefined;
  const pages = nodes.findIndex(isPagesBlock);
  return pages >= 0 ? pages : undefined;
}

/** 嵌在后台已经没有的页上的图（编号不在 live 里）：平板上哪一页都不画，留着只会以为放好了 */
export function stalePageImages(nodes: readonly StudioNode[], live: ReadonlySet<string>): PageImageNode[] {
  return nodes.filter(isPageImage).filter((n) => !live.has(n.page));
}

/** 改成每一页都有（去掉 page） */
export function unpinImage<T extends StudioNode>(n: T): T {
  if (n.type !== 'image' || !n.page) return n;
  const { page: _page, ...rest } = n;
  return rest as T;
}

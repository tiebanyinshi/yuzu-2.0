// 「版式」里新增的图片、文字钉在哪、画布上有哪些、文案默认放在哪（店主 2026-12-19《工作台优化需求》第 4、5 条，
// docs/EMENU_STUDIO_1219.md 第 5 节）。只有算的（不画东西），好单独测；画布的操作层、左边的一栏在 tplNodes.tsx。

import { isEmenuLayout, isGridLayout } from '@shared/emenu';
import { EMENU_HEADER_LAYOUT, isInPageNode, layoutName, layoutPinOf, pagePinOf, scopeVariant, showsOnPage, type EmenuScope, type NodePin, type PinnableNode, type StudioDoc } from '@shared/studio';
import { round1, screenOf, type Box } from './model';

/** 「版式」里新加的图、字钉在哪：只改这一页时这一页，改整种版式时这一种版式；顶栏里不能加 */
export function tplPin(doc: Pick<StudioDoc, 'pages' | 'layouts'>, scope: EmenuScope): NodePin | null {
  if (scope.layout === EMENU_HEADER_LAYOUT) return null;
  return scope.page ? { page: scope.page } : { onLayout: layoutPinOf(scope.layout, scopeVariant(doc, scope)) };
}

/** 「版式」的画布上画的是哪一种版式的图、字（只改一页时是那一页用的那一种） */
export function tplShownPin(doc: Pick<StudioDoc, 'pages' | 'layouts'>, scope: EmenuScope): string | null {
  if (scope.layout === EMENU_HEADER_LAYOUT) return null;
  return scope.page ? pagePinOf(doc, scope.page, scope.layout) : layoutPinOf(scope.layout, scopeVariant(doc, scope));
}

/** 「版式」的画布上有的新增图、字（这一页的与跟着这一种版式的；藏起来的也在，按图层的先后） */
export function tplNodes(doc: StudioDoc, scope: EmenuScope): PinnableNode[] {
  const shown = tplShownPin(doc, scope);
  if (!shown) return [];
  return screenOf(doc, 'menu').nodes.filter((n): n is PinnableNode => isInPageNode(n) && showsOnPage(n, scope.page, shown));
}

/**
 * 「编辑文案」新加的一段放在哪：菜的下面（店主 2026-12-19 第 5 条「可新增文字放在菜品下方」）。slots 是画布上量到的各块与它是
 * 第几道菜的（照片、文字各一块，同一道的算一组）：从第一道菜起，放在它那一组最下面的一块下面 12、左边对齐；那里已经有新增的图、字了
 * 就看下一道。都有了（或这种版式没有按菜分的块）放在页面内容区的左下角，一段一段往上错开
 */
export function copySpot(slots: readonly { dish?: number; box: Box }[], taken: readonly Box[], size: { w: number; h: number }, area: Box): { x: number; y: number } {
  const groups = new Map<number, Box[]>();
  for (const s of slots) if (s.dish !== undefined) groups.set(s.dish, [...(groups.get(s.dish) ?? []), s.box]);
  const bottom = area.y + area.h;
  const free = (x: number, y: number) => !taken.some((t) => Math.abs(t.x - x) < 8 && Math.abs(t.y - y) < 8);
  for (const g of [...groups.keys()].sort((a, b) => a - b)) {
    const boxes = groups.get(g)!;
    const x = round1(Math.min(...boxes.map((b) => b.x)));
    const y = round1(Math.min(bottom - size.h, Math.max(...boxes.map((b) => b.y + b.h)) + 12));
    if (free(x, y)) return { x, y };
  }
  for (let i = 0; i < 12; i++) {
    const y = round1(bottom - size.h - i * (size.h + 6));
    if (free(area.x, y)) return { x: area.x, y };
  }
  return { x: area.x, y: round1(bottom - size.h) };
}

/** 钉着的那一种版式叫什么（新增的、自定义的按起的名字；已经删掉的给空） */
export function pinName(doc: Pick<StudioDoc, 'layouts' | 'grids'>, pin: string): string | null {
  const own = doc.layouts?.[pin]?.name;
  if (own) return own;
  if (isGridLayout(pin)) return doc.grids?.[pin]?.name ?? null;
  return isEmenuLayout(pin) ? layoutName(doc, pin) : null;
}

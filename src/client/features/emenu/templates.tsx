// 平板电子菜单的卡片模板（8.1.2，GZ13）：11 种版式里每一块在哪，照 @shared/studio 的 EMENU_TEMPLATES（设计稿量的数；自定义版式照编号算，emenuTemplate），
// 再叠上版面里设计师改过的（templates[版式][块]）；菜的几种状态（售罄、当前时段不可售、已下架）的样子照版面里的 dishStates（变体）。
// 平板、编辑器、后台的版面预览都从这里取，没给改动时与以前一模一样。

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { parseVariantLayout, type EmenuBlock, type EmenuLayout } from '@shared/emenu';
import {
  colorValue,
  dishStateStyle,
  EMENU_HEADER_LAYOUT,
  EMENU_HEADER_TEMPLATE,
  EMENU_SURFACE,
  emenuTemplate,
  mergeOverride,
  pageSlots,
  pageVariant,
  resolveSlot,
  slotSpot,
  slotZIndex,
  type EmenuSlotSpot,
  type ResolvedSlot,
  type StudioColor,
  type StudioDishStateStyle,
  type StudioDoc,
} from '@shared/studio';
import { useBig } from './stage';

interface Cards {
  templates: StudioDoc['templates'] | null;
  dishStates: StudioDoc['dishStates'] | null;
  /** 单独改过的页（8.4.x，元素自由编辑） */
  pages: StudioDoc['pages'] | null;
  /** 新增的版式（2026-12-15）：用它的页照它画 */
  layouts: StudioDoc['layouts'] | null;
}
const CardsCtx = createContext<Cards>({ templates: null, dishStates: null, pages: null, layouts: null });
/** 正在画的是哪一页（分类编号-第几页）：单独改过的页叠上那一页的改动 */
const PageKeyCtx = createContext<string | null>(null);
/** 正在画的是哪一种版式（用于基于 11 种的衍生版式 var_<基础版式>_u…，让 11 种组件内部 useSlots 拿到衍生层） */
const PageLayoutCtx = createContext<EmenuLayout | null>(null);

/** 版面里的卡片模板改动、单独改过的页与菜的几种样子（平板用的那一份版面、编辑器里的草稿）；不给就照设计稿 */
export function EmenuTemplatesProvider({
  templates,
  dishStates,
  pages,
  layouts,
  children,
}: {
  templates: StudioDoc['templates'] | null | undefined;
  dishStates?: StudioDoc['dishStates'] | null;
  pages?: StudioDoc['pages'] | null;
  layouts?: StudioDoc['layouts'] | null;
  children?: ReactNode;
}) {
  const value = useMemo(() => ({ templates: templates ?? null, dishStates: dishStates ?? null, pages: pages ?? null, layouts: layouts ?? null }), [templates, dishStates, pages, layouts]);
  return <CardsCtx.Provider value={value}>{children}</CardsCtx.Provider>;
}

/** 这一页的编号（菜单页由 PageCanvas 按 ctx.pageKey 给） */
export function EmenuPageKey({ value, children }: { value: string | null | undefined; children: ReactNode }) {
  return <PageKeyCtx.Provider value={value ?? null}>{children}</PageKeyCtx.Provider>;
}

/** 这一页实际使用的版式编号（由 PageCanvas 提供；支持基于 11 种的衍生版式 var_<基础版式>_u…） */
export function EmenuPageLayout({ value, children }: { value: EmenuLayout | null | undefined; children: ReactNode }) {
  return <PageLayoutCtx.Provider value={value ?? null}>{children}</PageLayoutCtx.Provider>;
}

/**
 * 一种版式里的各块：slot('a.photo')。叠上版式的改动，这一页单独改过的再叠上（8.4.x）；
 * 这一页用基于 11 种的衍生版式（新编号 var_<基础版式>_u… 或旧版 pages[].variant）时，版式那一层换成那一种的（不叠 templates）；
 * 版式里有块调过层级时每一块带上 zIndex（都没调过时不带，按画的先后叠，与以前一样）
 */
export function useSlots(layout: EmenuLayout): (key: string) => ResolvedSlot & { zIndex?: number } {
  const { templates: all, pages, layouts } = useContext(CardsCtx);
  const pageKey = useContext(PageKeyCtx);
  const activeLayout = useContext(PageLayoutCtx);
  const effectiveLayout: EmenuLayout = activeLayout && (activeLayout === layout || parseVariantLayout(activeLayout)?.base === layout) ? activeLayout : layout;
  const resolved = useMemo(() => {
    const parsed = parseVariantLayout(effectiveLayout);
    const own = pageSlots(pages, pageKey, effectiveLayout);
    const v = parsed ? (layouts?.[parsed.id]?.base === parsed.base ? parsed.id : null) : pageVariant({ pages: pages ?? undefined, layouts: layouts ?? undefined }, pageKey, effectiveLayout);
    const layer = v ? layouts?.[v]?.slots : all?.[effectiveLayout];
    const list = (emenuTemplate(effectiveLayout)?.slots ?? []).map((def) => resolveSlot(def, mergeOverride(layer?.[def.key], own?.[def.key])));
    const z = slotZIndex(list);
    return new Map(list.map((s) => [s.def.key, z ? { ...s, zIndex: z.get(s.def.key) } : s]));
  }, [all, pages, layouts, pageKey, effectiveLayout]);
  return (key) => {
    const s = resolved.get(key);
    if (!s) throw new Error(`版式 ${effectiveLayout} 没有 ${key}`);
    return s;
  };
}

/** 顶栏改过的几块（8.1.6，QZ8）：spot(块) 是当前这一档（原样 / 放大）的位置，changed(块) 这一块改没改过，slot(块) 叠上改动的整块（元素的字号、分类的间距，8.4.x） */
export interface HeaderSpots {
  spot: (key: string) => EmenuSlotSpot;
  changed: (key: string) => boolean;
  slot: (key: string) => ResolvedSlot;
}

/** 顶栏：设计师在工作台里改过就给各块的位置；没改过给 null——顶栏照原来的写法画，与设计稿逐像素一致 */
export function useHeaderSpots(): HeaderSpots | null {
  const o = useContext(CardsCtx).templates?.[EMENU_HEADER_LAYOUT];
  const large = useBig();
  if (!o) return null;
  const slot = (key: string) => {
    const def = EMENU_HEADER_TEMPLATE.slots.find((x) => x.key === key);
    if (!def) throw new Error(`顶栏没有 ${key}`);
    return resolveSlot(def, o[key]);
  };
  return {
    spot: (key) => slotSpot(slot(key), large ? 'big' : 'design'),
    changed: (key) => !!o[key],
    slot,
  };
}

/** 照片、小标题、文字陈列的一行这类「整块挪」的：当前这一档（原样 / 放大）在哪 */
export function useSlotPos(): (s: ResolvedSlot) => { x: number; y: number; w: number; h: number } {
  const large = useBig();
  return (s) => slotSpot(s, large ? 'big' : 'design');
}

/**
 * 一道菜这种状态（售罄……）的样子；能点的菜（block 为空）给设计稿的样子，不用。
 * 这台平板点不了的（8.1.17，unavailable）照「已下架」的样子画（工作台里没有单独的一种），字是「请找服务员点」
 */
export function useDishState(block: EmenuBlock | null): Required<StudioDishStateStyle> {
  const states = useContext(CardsCtx).dishStates;
  return dishStateStyle(states, block === 'unavailable' ? 'off' : (block ?? 'sold_out'));
}

/** 压暗的那一层：#RRGGBB 换成 rgb(r g b / 透明度)（设计稿的样子正好是 rgb(0 0 0 / 0.55)），主题色用 color-mix */
export function shadeCss(color: StudioColor, opacity: number): string {
  const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})?$/.exec(color);
  if (m) {
    const a = Math.round(opacity * (m[4] ? parseInt(m[4], 16) / 255 : 1) * 1000) / 1000;
    return `rgb(${parseInt(m[1]!, 16)} ${parseInt(m[2]!, 16)} ${parseInt(m[3]!, 16)} / ${a})`;
  }
  return `color-mix(in srgb, ${colorValue(color, EMENU_SURFACE.cssVar)} ${Math.round(opacity * 1000) / 10}%, transparent)`;
}

/** 字的颜色（#RRGGBB 或主题色） */
export const inkCss = (color: StudioColor): string => colorValue(color, EMENU_SURFACE.cssVar) ?? '#F4F3F2';

export type { ResolvedSlot };

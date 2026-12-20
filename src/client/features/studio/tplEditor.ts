// UI 工作台里改卡片模板的状态（8.1.2 起；8.4.x《工作台元素自由编辑需求》，docs/STUDIO_FREE_EDIT.md）：
// 在看哪种版式（或顶栏）、哪一页、选中了哪一块（哪个元素、另外又加选了哪几块）、改到哪（只这一页 / 整种版式）、
// 两档联动开没开，以及画布上量到的框。从 StudioPage 里拆出来（那个文件已经很长）。
// 2026-12-11（《品牌部电子菜单工作台需求汇总》第 1 条）：按住 Ctrl / ⌘（或 Shift）加选的可以是整块，也可以是别的菜里的元素
// （extra 里写成「块/元素」，pickAlign.ts）；先选中的那一个（slot、part）是对齐的参考。
// 2026-12-15（《工作台优化需求》第 4 条，docs/EMENU_STUDIO_1215.md 第 5 节）：variant 是在看哪一种新增的版式（layout 是它的基础版式）；
// 页码里只列用这一种的页，一页换用别的一种时跟着过去。

import { useCallback, useMemo, useRef, useState } from 'react';
import type { EmenuLayout, EmenuMenu } from '@shared/emenu';
import {
  editSlot,
  effectiveOverride,
  emenuTemplate,
  EMENU_HEADER_LAYOUT,
  findPartDef,
  pageKeyOf,
  pageVariant,
  partMove,
  setPageVariant,
  resolveSlot,
  slotSpot,
  syncedSpotEdit,
  type EmenuScope,
  type EmenuSlotSpot,
  type StudioDishState,
  type StudioDoc,
  type StudioIssue,
} from '@shared/studio';
import { round1, type Box } from './model';
import { headerPage, pagesOfVariant, templatePage } from './templateModel';

export type TplLayout = EmenuLayout | typeof EMENU_HEADER_LAYOUT;
type Change = (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;

/** 画布上量到的一个元素：框（设计稿像素）、块里面的像素放大了几倍（放大一档 1.4 这种）、现在的字样子（块里面的像素） */
export interface PartInfo {
  box: Box;
  k: number;
  size: number;
  lh: number;
  weight: number;
  ls: number;
  align: string;
  color: string;
}

/** 选中的一项：「块」或「块/元素」（块的编号里没有 /） */
export const pickId = (slot: string, part?: string | null): string => (part ? `${slot}/${part}` : slot);
export function splitPick(id: string): { slot: string; part: string | null } {
  const i = id.indexOf('/');
  return i < 0 ? { slot: id, part: null } : { slot: id.slice(0, i), part: id.slice(i + 1) };
}

/** 画布上量到的一个元素（任意一块里的）：框（设计稿像素）与块里面的像素放大了几倍 */
export interface PartBox {
  box: Box;
  k: number;
  /** 字的上缘伸出行框多少（块里面的像素；2026-12-19：选中框往上让出这么多，不压字） */
  ink?: number;
}

export interface TplSelectOpts {
  part?: string | null;
  /** Ctrl / ⌘ / Shift 点：加选 / 去掉（对齐、等距均分用）；给了 part 加选的是那个元素 */
  add?: boolean;
}

/** 一块挪 dx、dy（这一档；两档联动时另一档按比例跟着）：锁了的、藏起来的不挪 */
export function moveSlotBy(d: StudioDoc, scope: EmenuScope, key: string, mode: 'design' | 'big', dx: number, dy: number, sync: boolean): StudioDoc {
  const def = emenuTemplate(scope.layout)?.slots.find((x) => x.key === key);
  if (!def) return d;
  const s = resolveSlot(def, effectiveOverride(d, scope, key));
  if (s.hidden || s.locked) return d;
  const p = slotSpot(s, mode);
  const next: Partial<EmenuSlotSpot> = p.bottom !== undefined ? { x: round1(p.x + dx), bottom: round1(p.bottom + dy) } : { x: round1(p.x + dx), y: round1(p.y + dy) };
  return editSlot(d, scope, key, (o) => syncedSpotEdit(def, o, mode, next, sync));
}

export function useTplEditor(menu: EmenuMenu | null, big: boolean, change: Change, doc: StudioDoc) {
  const [layout, setLayoutRaw] = useState<TplLayout>('cover');
  const [variantRaw, setVariant] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [part, setPart] = useState<string | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const [state, setState] = useState<StudioDishState | null>(null);
  const [pageNo, setPageNo] = useState(0);
  const [boxes, setBoxes] = useState<ReadonlyMap<string, Box> | null>(null);
  const [parts, setParts] = useState<ReadonlyMap<string, PartInfo> | null>(null);
  // 画布上每一块里每个元素量到的框（键是「块/元素」）：加选别的菜里的元素、按参考对齐用
  const [allParts, setAllParts] = useState<ReadonlyMap<string, PartBox> | null>(null);
  // 改到哪（需求四）：默认只改这一页；勾了「整种版式」改用这种版式的每一页
  const [whole, setWhole] = useState(false);
  // 两档联动（需求五）：默认开
  const [sync, setSync] = useState(true);
  const isHead = layout === EMENU_HEADER_LAYOUT;
  // 新增的那一种删掉了（或撤销了「添加」）、基础版式对不上：回到基础版式
  const variant = !isHead && variantRaw && doc.layouts?.[variantRaw]?.base === layout ? variantRaw : null;
  const docPages = doc.pages;
  const docLayouts = doc.layouts;
  const pages = useMemo(() => (layout === EMENU_HEADER_LAYOUT ? [] : pagesOfVariant({ pages: docPages, layouts: docLayouts }, menu, layout, variant)), [menu, layout, variant, docPages, docLayouts]);
  const page = useMemo(() => (layout === EMENU_HEADER_LAYOUT ? headerPage(menu) : templatePage(menu, layout, pageNo, pages)), [menu, layout, pageNo, pages]);
  const at = !isHead && page.real ? pages[pageNo] : undefined;
  const pageKey = at ? pageKeyOf(at.category.id, at.pageNo) : null;
  const scope: EmenuScope = useMemo(() => ({ layout, page: whole ? null : pageKey, variant }), [layout, whole, pageKey, variant]);
  const mode = big ? 'big' : 'design';

  const slotRef = useRef(slot);
  slotRef.current = slot;
  const partRef = useRef(part);
  partRef.current = part;
  const select = useCallback((key: string | null, opts: TplSelectOpts = {}) => {
    if (opts.add && key && slotRef.current) {
      const id = pickId(key, opts.part);
      if (id !== pickId(slotRef.current, partRef.current)) setExtra((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]));
      return;
    }
    setSlot(key);
    setPart(opts.part ?? null);
    setExtra([]);
  }, []);
  const setLayout = useCallback(
    (l: TplLayout, v: string | null = null) => {
      setLayoutRaw(l);
      setVariant(v);
      select(null);
    },
    [select],
  );
  const docRef = useRef(doc);
  docRef.current = doc;
  /**
   * 这一页换用哪一种（v 为空：回到基础版式）：这一页单独改的去掉（照原来那一种改的），画布跟着这一页过去，
   * 选中的块不变
   */
  const movePage = useCallback(
    (v: string | null) => {
      if (!pageKey || layout === EMENU_HEADER_LAYOUT) return;
      const list = pagesOfVariant(docRef.current, menu, layout, v, { key: pageKey, variant: v });
      change((d) => setPageVariant(d, pageKey, layout, v));
      setVariant(v);
      setPageNo(
        Math.max(
          0,
          list.findIndex((p) => pageKeyOf(p.category.id, p.pageNo) === pageKey),
        ),
      );
      setWhole(false);
    },
    [pageKey, layout, menu, change],
  );

  const latestParts = useRef(parts);
  latestParts.current = parts;
  const latestAll = useRef(allParts);
  latestAll.current = allParts;
  /**
   * 方向键：选中的（连同加选的）一起挪——能单独挪的元素挪元素（块里面的像素换算好），整块挪整块；
   * 只选了一个不能单独挪的元素时不挪（照原来）；加选里不能单独挪的元素挪它所在的整块
   */
  const nudge = useCallback(
    (dx: number, dy: number) => {
      if (!slot) return;
      const picks = [pickId(slot, part), ...extra];
      const kOf = (id: string, s: string, p: string) => (s === slot && p === part ? latestParts.current?.get(p)?.k : undefined) ?? latestAll.current?.get(id)?.k ?? 1;
      change(
        (d) => {
          const moved = new Set<string>();
          let out = d;
          for (const id of picks) {
            const { slot: sk, part: pk } = splitPick(id);
            const def = emenuTemplate(layout)?.slots.find((x) => x.key === sk);
            if (!def) continue;
            const pd = pk ? findPartDef(def, pk) : undefined;
            if (pd?.move) {
              const s = resolveSlot(def, effectiveOverride(out, scope, sk));
              if (s.hidden || s.locked || s.parts?.[pk!]?.locked) continue;
              const k = kOf(id, sk, pk!);
              out = editSlot(out, scope, sk, (o) => partMove(o, pk!, mode, round1(dx / k), round1(dy / k), sync));
            } else if ((!pk || picks.length > 1) && !moved.has(sk)) {
              moved.add(sk);
              out = moveSlotBy(out, scope, sk, mode, dx, dy, sync);
            }
          }
          return out;
        },
        `nudge.${layout}.${picks.join(',')}.${mode}`,
      );
    },
    [slot, part, extra, layout, scope, mode, sync, change],
  );

  /** 检查里点一条（需求八）：打开那种版式（那一页、那一档），选中那一块（那个元素）；给回要不要切到另一档 */
  const goTo = useCallback(
    (t: NonNullable<StudioIssue['target']>): 'design' | 'big' | undefined => {
      setLayoutRaw(t.layout as TplLayout);
      const d = docRef.current;
      const head = t.layout === EMENU_HEADER_LAYOUT;
      // 一页用的哪一种看那一页记着的；整种的看检查里指着的（新增的那一种）
      const v = head ? null : t.page ? pageVariant(d, t.page, t.layout) : t.variant && d.layouts?.[t.variant]?.base === t.layout ? t.variant : null;
      setVariant(v);
      const list = head ? [] : pagesOfVariant(d, menu, t.layout as EmenuLayout, v);
      const i = t.page ? list.findIndex((p) => pageKeyOf(p.category.id, p.pageNo) === t.page) : -1;
      if (t.page && i >= 0) {
        setPageNo(i);
        setWhole(false);
      } else if (!t.page) setWhole(true);
      setState(null);
      setSlot(t.slot);
      setPart(t.part ?? null);
      setExtra([]);
      return t.mode;
    },
    [menu],
  );

  return {
    layout,
    setLayout,
    variant,
    movePage,
    slot,
    part,
    setPart,
    extra,
    select,
    state,
    setState,
    pageNo,
    setPageNo,
    pages,
    page,
    pageKey,
    scope,
    whole,
    setWhole,
    sync,
    setSync,
    boxes,
    setBoxes,
    parts,
    setParts,
    allParts,
    setAllParts,
    nudge,
    goTo,
  };
}

export type TplEditor = ReturnType<typeof useTplEditor>;

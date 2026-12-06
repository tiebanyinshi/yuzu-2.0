// UI 工作台里改卡片模板的状态（8.1.2 起；8.3.x《工作台元素自由编辑需求》，docs/STUDIO_FREE_EDIT.md）：
// 在看哪种版式（或顶栏）、哪一页、选中了哪一块（哪个元素、另外又加选了哪几块）、改到哪（只这一页 / 整种版式）、
// 两档联动开没开，以及画布上量到的框。从 StudioPage 里拆出来（那个文件已经很长）。

import { useCallback, useMemo, useRef, useState } from 'react';
import type { EmenuLayout, EmenuMenu } from '@shared/emenu';
import {
  editSlot,
  effectiveOverride,
  EMENU_ALL_TEMPLATES,
  EMENU_HEADER_LAYOUT,
  findPartDef,
  pageKeyOf,
  partMove,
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
import { headerPage, pagesWithLayout, templatePage } from './templateModel';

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

export interface TplSelectOpts {
  part?: string | null;
  /** Shift 点：加选 / 去掉（对齐、等距均分用） */
  add?: boolean;
}

/** 一块挪 dx、dy（这一档；两档联动时另一档按比例跟着）：锁了的、藏起来的不挪 */
export function moveSlotBy(d: StudioDoc, scope: EmenuScope, key: string, mode: 'design' | 'big', dx: number, dy: number, sync: boolean): StudioDoc {
  const def = EMENU_ALL_TEMPLATES[scope.layout]?.slots.find((x) => x.key === key);
  if (!def) return d;
  const s = resolveSlot(def, effectiveOverride(d, scope, key));
  if (s.hidden || s.locked) return d;
  const p = slotSpot(s, mode);
  const next: Partial<EmenuSlotSpot> = p.bottom !== undefined ? { x: round1(p.x + dx), bottom: round1(p.bottom + dy) } : { x: round1(p.x + dx), y: round1(p.y + dy) };
  return editSlot(d, scope, key, (o) => syncedSpotEdit(def, o, mode, next, sync));
}

export function useTplEditor(menu: EmenuMenu | null, big: boolean, change: Change) {
  const [layout, setLayoutRaw] = useState<TplLayout>('cover');
  const [slot, setSlot] = useState<string | null>(null);
  const [part, setPart] = useState<string | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const [state, setState] = useState<StudioDishState | null>(null);
  const [pageNo, setPageNo] = useState(0);
  const [boxes, setBoxes] = useState<ReadonlyMap<string, Box> | null>(null);
  const [parts, setParts] = useState<ReadonlyMap<string, PartInfo> | null>(null);
  // 改到哪（需求四）：默认只改这一页；勾了「整种版式」改用这种版式的每一页
  const [whole, setWhole] = useState(false);
  // 两档联动（需求五）：默认开
  const [sync, setSync] = useState(true);
  const isHead = layout === EMENU_HEADER_LAYOUT;
  const pages = useMemo(() => (layout === EMENU_HEADER_LAYOUT ? [] : pagesWithLayout(menu, layout)), [menu, layout]);
  const page = useMemo(() => (layout === EMENU_HEADER_LAYOUT ? headerPage(menu) : templatePage(menu, layout, pageNo)), [menu, layout, pageNo]);
  const at = !isHead && page.real ? pages[pageNo] : undefined;
  const pageKey = at ? pageKeyOf(at.category.id, at.pageNo) : null;
  const scope: EmenuScope = useMemo(() => ({ layout, page: whole ? null : pageKey }), [layout, whole, pageKey]);
  const mode = big ? 'big' : 'design';

  const slotRef = useRef(slot);
  slotRef.current = slot;
  const select = useCallback((key: string | null, opts: TplSelectOpts = {}) => {
    if (opts.add && key && slotRef.current) {
      const cur = slotRef.current;
      if (cur !== key) setExtra((xs) => (xs.includes(key) ? xs.filter((x) => x !== key) : [...xs, key]));
      return;
    }
    setSlot(key);
    setPart(opts.part ?? null);
    setExtra([]);
  }, []);
  const setLayout = useCallback(
    (l: TplLayout) => {
      setLayoutRaw(l);
      select(null);
    },
    [select],
  );

  const latestParts = useRef(parts);
  latestParts.current = parts;
  /** 方向键：选中了能单独挪的元素挪元素（块里面的像素换算好），不然挪选中的几块 */
  const nudge = useCallback(
    (dx: number, dy: number) => {
      if (!slot) return;
      const def = EMENU_ALL_TEMPLATES[layout]?.slots.find((x) => x.key === slot);
      const pd = def && part ? findPartDef(def, part) : undefined;
      if (pd) {
        if (!pd.move) return;
        const k = latestParts.current?.get(part!)?.k ?? 1;
        change((d) => {
          const s = resolveSlot(def!, effectiveOverride(d, scope, slot));
          if (s.locked || s.parts?.[part!]?.locked) return d;
          return editSlot(d, scope, slot, (o) => partMove(o, part!, mode, round1(dx / k), round1(dy / k), sync));
        }, `nudge.part.${layout}.${slot}.${part}.${mode}`);
        return;
      }
      change((d) => [slot, ...extra].reduce((acc, key) => moveSlotBy(acc, scope, key, mode, dx, dy, sync), d), `nudge.slot.${layout}.${[slot, ...extra].join(',')}.${mode}`);
    },
    [slot, part, extra, layout, scope, mode, sync, change],
  );

  /** 检查里点一条（需求八）：打开那种版式（那一页、那一档），选中那一块（那个元素）；给回要不要切到另一档 */
  const goTo = useCallback(
    (t: NonNullable<StudioIssue['target']>): 'design' | 'big' | undefined => {
      setLayoutRaw(t.layout as TplLayout);
      const list = t.layout === EMENU_HEADER_LAYOUT ? [] : pagesWithLayout(menu, t.layout as EmenuLayout);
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
    nudge,
    goTo,
  };
}

export type TplEditor = ReturnType<typeof useTplEditor>;

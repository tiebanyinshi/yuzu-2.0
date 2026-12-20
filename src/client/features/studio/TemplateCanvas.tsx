// UI 工作台里改卡片模板的画布（8.1.2，GZ13，docs/WORKBENCH_V811.md 第 13 节）：画的是平板上的菜单页（顶栏、装饰、翻页圆点都在，
// 与平板同一个渲染器），菜单页换成选中的版式；上面一层给版式里的每一块（照片、特写图、菜名价格、小标题、介绍、文字陈列的一行）
// 画框：点一下选中，拖动挪位置（靠近别的块、页边、中线时出对齐线并吸过去，按住 Alt 不吸），拉边角改大小（照片宽高都能改，
// 文字、介绍只改宽——高跟着内容走），藏起来的块画成虚线框（选中以后在右边取消）。
//
// 改的是顶栏「原样 / 放大」选中的那一档：两档各有一套位置（平板用哪一档在后台「电子菜单 → 设置」里定）。
// 文字块的位置按量出来的（放大一档整块放大 1.4 倍，量的是看到的大小）；没画出来的块（藏起来的）按登记的位置画框。
//
// 顶栏（8.1.6，QZ8、QZ9）：layout 为 header 时画的是顶栏的六块（字标、分类、中英切换、搜索、订单、手牌）——字标、图标、
// 手牌拉角等比缩放，分类那一块只改宽；挪的时候往顶栏的中线、左右页边、别的块上吸；拖着或选中一块时，它与左右相邻两块
// （没有就是屏幕边）之间画出间距线、标出设计稿像素（一位小数），随手指实时变。
//
// 8.4.x（《工作台元素自由编辑需求》，docs/STUDIO_FREE_EDIT.md）：选中一块以后它里面的元素（菜名、英文名、介绍、货币符号、价格、
// 单位、加号……）各画一个框，点一下单独选中：拖着挪（不推动旁边的），拉角改字号（加号改大小），拉左右两边改宽。
// 改动默认只落在画布上这一页（scope.page），两档联动时另一档按比例跟着（sync）；锁了的块、元素点得到、拖不动；
// Shift 点加选几块（右边对齐、等距均分）。2026-12-11（《品牌部电子菜单工作台需求汇总》第 1 条）：Ctrl / ⌘ 点也加选，选中的是元素时
// 加选的是点到的那个元素（别的菜里的也行），先选中的那个标「参考」，对齐都对到它（pickAlign.ts）。挪的时候往页面安全边、顶栏下沿、中线、别的块的边与中线上吸，左右（上下）两块之间
// 空得差不多时吸成等距；选中的块四边到相邻块（没有就是安全边）的距离实时标出来，出了安全边标「超出安全边：右 12」。

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { EmenuLayout, EmenuPageView } from '@shared/emenu';
import {
  colorValue,
  editSlot,
  effectiveOverride,
  emenuTemplate,
  EMENU_HEADER_H,
  EMENU_HEADER_LAYOUT,
  EMENU_HEADER_MID,
  findPartDef,
  headerSlotRatio,
  isInPageNode,
  scalableSize,
  slotRatio,
  slotScalable,
  partEdit,
  partMove,
  resolveSlot,
  slotResizable,
  slotSpot,
  syncedSpotEdit,
  type EmenuScope,
  type EmenuSlotSpot,
  type ResolvedSlot,
  type StudioBlockNode,
  type StudioDishState,
  type StudioDoc,
  type StudioSurfaceDef,
} from '@shared/studio';
import { EmbeddedStage } from '../emenu/stage';
import { LangProvider, type Lang } from '../emenu/i18n';
import { PageCanvas } from '../emenu/pages';
import { EmenuTemplatesProvider } from '../emenu/templates';
import { PageWithImages } from '../emenu/studio';
import { StudioNodes } from '../../studio-render/StudioNodes';
import { cn } from '../../lib/utils';
import { releaseFocus } from './focus';
import { frameBatcher, round1, screenOf, snapBox, type Box, type Guide } from './model';
import { pageInState } from './templateModel';
import { neighborGaps } from './headerGaps';
import { isSafeLine, ratioResize, safeOverflow, SAFE_BOX, sideGaps, spacingSnap } from './snapping';
import { splitPick, type PartBox, type PartInfo, type TplSelectOpts } from './tplEditor';
import { useTplNodeLayer } from './tplNodes';
import { tplShownPin } from './tplPins';

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
const CURSORS: Record<Handle, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };
const HANDLE_AT: Record<Handle, [number, number]> = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] };

/** 画布上垫的那一页的编号（改新增版式的整种时）：不是「分类编号-第几页」，平板、版面里都没有 */
const VARIANT_PAGE = '~variant';
/** 页面上放菜的那一块（左右各留 40，顶栏下面到翻页圆点上面）：挪的时候也往它的边上吸 */
const PAGE_AREA: Box = { x: 40, y: 133.8, w: 944, h: 594.2 };
/** 改宽、改高最小到多少（文字太窄菜名、价格排不下） */
const MIN_W = { photo: 24, text: 80 } as const;
/** 顶栏（8.1.6）：左右页边之间那一条、各块对齐的中线（挪的时候往上吸） */
const HEAD_AREA: Box = { x: 40, y: 0, w: 944, h: EMENU_HEADER_H };
const HEAD_MID: Box = { x: 0, y: EMENU_HEADER_MID, w: 1024, h: 0 };
/** 顶栏分类那一块最窄多少 */
const HEAD_CATS_MIN = 120;
const CORNERS: Handle[] = ['nw', 'ne', 'se', 'sw'];
/** 字标（《工作台需求汇总 1.3》需求 2）：四角之外还能拉上下边，照样等比、字形不变形 */
const LOGO_HANDLES: Handle[] = [...CORNERS, 'n', 's'];
/** 元素：字号最小、最大（块里面的像素），改宽最窄 */
const PART_SIZE = { min: 4, max: 120 } as const;
const PART_MIN_W = 12;
const SIDE = { left: 'x', right: 'x', top: 'y', bottom: 'y' } as const;
/**
 * 选中框画在量到的框外面（店主 2026-12-19《工作台优化需求》第 1 条「选中框会裁切部分字体」）：边框（最粗 2）再留 2 的空，
 * 都按屏幕像素；上面再让出字伸出行框的那一点（INK_TOP）。原来框画在量到的框里面，2 像素的边正好压在第一行字的上缘、左缘
 */
const FRAME_OUT = 4;
/** 字的上缘伸出行框多少（字号的几分之一；行框只有 1em 高时。行高比字号大的先被行高多出来的一半吃掉，见 emenu.css「行框」） */
const INK_TOP = 0.08;

interface Drag {
  kind: 'move' | 'resize' | 'part' | 'partResize';
  handle?: Handle;
  key: string;
  part?: string;
  before: StudioDoc;
  startX: number;
  startY: number;
  /** 拖之前这一块在这一档的位置（存进版面的数）与画布上量到的框 */
  spot: EmenuSlotSpot;
  box: Box;
  /** 拖的是元素：拖之前量到的 */
  info?: PartInfo;
  /** 一起挪的另外几块（Shift 加选的）与它们拖之前在这一档的位置（每一帧都从拖之前算，不累加） */
  group: string[];
  groupStart: { slot: ResolvedSlot; spot: EmenuSlotSpot }[];
  moved: boolean;
}

export function TemplateCanvas({
  doc,
  surface,
  layout,
  scope,
  sync,
  page,
  categoryName,
  categoryNameEn,
  selected,
  part,
  extra,
  onSelect,
  scale,
  lang,
  big,
  vars,
  blocks,
  onLive,
  onCommit,
  previewState,
  langOn = true,
  onBoxes,
  onParts,
  onAllParts,
  bleed,
  nodeSel = NO_NODES,
  onNodeSelect,
  inlineId,
  onEditInline,
  onInlineText,
  onInlineDone,
}: {
  doc: StudioDoc;
  surface: StudioSurfaceDef;
  /** 菜单页的一种版式，或顶栏（header，8.1.6） */
  layout: EmenuLayout | typeof EMENU_HEADER_LAYOUT;
  /** 改到哪：整种版式，或画布上这一页（8.4.x，需求四） */
  scope: EmenuScope;
  /** 两档联动（需求五）：改一档时另一档按比例跟着 */
  sync: boolean;
  page: EmenuPageView;
  categoryName: string;
  categoryNameEn: string;
  selected: string | null;
  /** 选中的那一块里选中的元素 */
  part: string | null;
  /** Shift 加选的另外几块 */
  extra: readonly string[];
  onSelect: (key: string | null, opts?: TplSelectOpts) => void;
  scale: number;
  lang: Lang;
  big: boolean;
  vars: Record<string, string>;
  blocks: Record<string, (n: StudioBlockNode) => ReactNode>;
  onLive: (doc: StudioDoc) => void;
  onCommit: (before: StudioDoc) => void;
  /** 在看菜的哪种状态（变体）：这一页的菜都按这种状态画 */
  previewState?: StudioDishState | null;
  /** 后台开着中英切换（顶栏：关着时中英切换那一块画成虚线框，平板上没有它） */
  langOn?: boolean;
  /** 各块在画布上量到的框（右边「间距」、对齐用）；量到的变了才叫 */
  onBoxes?: (boxes: ReadonlyMap<string, Box>) => void;
  /** 选中的那一块里各元素量到的框与字的样子（右边属性栏用） */
  onParts?: (parts: ReadonlyMap<string, PartInfo>) => void;
  /** 每一块里每个元素量到的框（键是「块/元素」）：加选别的菜里的元素、按参考对齐用 */
  onAllParts?: (parts: ReadonlyMap<string, PartBox>) => void;
  /** 目标设备的出血（8.4.x，docs/STUDIO_DEVICE.md）：设计稿两边多画这一圈，与那台平板上看到的一样 */
  bleed?: { x: number; y: number };
  /** 选中的新增图片、文字（店主 2026-12-19 第 4、5 条，tplNodes.tsx）；选中它们、双击改字 */
  nodeSel?: readonly string[];
  onNodeSelect?: (ids: string[]) => void;
  inlineId?: string | null;
  onEditInline?: (id: string) => void;
  onInlineText?: (id: string, text: { zh: string; en: string }) => void;
  onInlineDone?: () => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  // 拖动、拉大小时每一帧最多交一次改动（8.1.6，QZ4）；松手时先交完再记撤销
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  const live = useMemo(() => frameBatcher<StudioDoc>((d) => onLiveRef.current(d)), []);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [marks, setMarks] = useState<{ axis: 'x' | 'y'; from: number; to: number; at: number }[]>([]);
  const [hover, setHover] = useState<string | null>(null);
  const W = surface.size.w;
  const H = surface.size.h;
  const mode = big ? 'big' : 'design';
  const menuScreen = screenOf(doc, 'menu');
  const isHead = layout === EMENU_HEADER_LAYOUT;
  const slots: ResolvedSlot[] = emenuTemplate(layout)!.slots.map((def) => resolveSlot(def, effectiveOverride(doc, scope, def.key)));
  /** 画成虚线框的：藏起来的块；顶栏里后台关了中英切换时的那一块（平板上没有它，位置照样能改） */
  const ghost = (s: ResolvedSlot) => s.hidden || (isHead && !langOn && s.def.key === 'lang');
  const safe = isHead ? HEAD_AREA : SAFE_BOX;

  // 菜单页换成这种版式的一页（照片没配图时写上「餐品展示」「特写图」，不能点）；其余的块（顶栏、圆点、装饰）照常画。
  // 只改这一页时画这一页单独改过的样子；改整种版式时画版式的样子（没单独改过的页都是这样）
  // 改新增的一种版式（2026-12-15）整种时：画布按它画——平板上「这一页用它」是记在单独改过的一页里的，这里垫一页只在画布上有的
  const wholeVariant = !scope.page && scope.variant && doc.layouts?.[scope.variant] ? scope.variant : null;
  const drawPages = useMemo(() => (wholeVariant ? { ...doc.pages, [VARIANT_PAGE]: { layout, slots: {}, variant: wholeVariant } } : doc.pages), [doc.pages, wholeVariant, layout]);
  const drawKey = wholeVariant ? VARIANT_PAGE : (scope.page ?? undefined);
  const shownPin = isHead ? null : tplShownPin(doc, scope);
  const pageBlocks = useMemo(
    () => ({
      ...blocks,
      'menu.pages': () => (
        <EmenuTemplatesProvider templates={doc.templates} dishStates={doc.dishStates} pages={drawPages} layouts={doc.layouts}>
          {/* 只改这一页时：嵌在这一页里的图（8.4.x 图片导入）照平板的样子画，好对着它排 */}
          {/* 新增的图片、文字（2026-12-19）：跟着这一种版式的也画（改整种版式时没有 scope.page，只画它们） */}
          <PageWithImages screenNodes={menuScreen.nodes} pageKey={scope.page} layoutPin={shownPin} lang={lang} editor>
            <PageCanvas page={pageInState(page, previewState ?? null)} ctx={{ categoryName, categoryNameEn, open: previewState !== 'closed', preview: true, pageKey: drawKey }} />
          </PageWithImages>
        </EmenuTemplatesProvider>
      ),
    }),
    [blocks, doc.templates, doc.dishStates, drawPages, doc.layouts, drawKey, page, categoryName, categoryNameEn, previewState, scope.page, shownPin, menuScreen.nodes, lang],
  );

  // ── 量：每一块在画布上看到的框（每次画完量一遍；字体晚到时再量一遍）；选中的那一块里每个元素的框与字样子 ──
  const [measured, setMeasured] = useState<Map<string, Box>>(new Map());
  const [partBoxes, setPartBoxes] = useState<Map<string, PartInfo>>(new Map());
  const boxesOut = useRef(onBoxes);
  boxesOut.current = onBoxes;
  const partsOut = useRef(onParts);
  partsOut.current = onParts;
  const allOut = useRef(onAllParts);
  allOut.current = onAllParts;
  const [allParts, setAllParts] = useState<Map<string, PartBox>>(new Map());
  const lastAll = useRef(new Map<string, PartBox>());
  // 上一次交出去的（量到的没变就不再叫，免得外面白白重画）
  const lastBoxes = useRef(new Map<string, Box>());
  const lastParts = useRef(new Map<string, PartInfo>());
  const [fontsTick, setFontsTick] = useState(0);
  useEffect(() => {
    let alive = true;
    void document.fonts?.ready.then(() => alive && setFontsTick((t) => t + 1));
    return () => {
      alive = false;
    };
  }, []);
  useLayoutEffect(() => {
    const root = stage.current;
    if (!root) return;
    const r0 = root.getBoundingClientRect();
    const k = r0.width > 0 ? r0.width / W : 1;
    const rect = (el: Element): Box | null => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      return { x: (r.left - r0.left) / k, y: (r.top - r0.top) / k, w: r.width / k, h: r.height / k };
    };
    const boxes = new Map<string, Box>();
    root.querySelectorAll<HTMLElement>(isHead ? '[data-studio-head]' : '[data-studio-slot]').forEach((el) => {
      const b = rect(el);
      if (!b) return;
      const key = (isHead ? el.dataset.studioHead : el.dataset.studioSlot)!;
      const u = boxes.get(key);
      boxes.set(key, u ? union(u, b) : b);
    });
    setMeasured((m) => (sameBoxes(m, boxes) ? m : boxes));
    if (!sameBoxes(lastBoxes.current, boxes)) {
      lastBoxes.current = boxes;
      boxesOut.current?.(boxes);
    }
    // 元素：同一个元素可能画成几段（分类页签每个分类一个），框合起来；放大了几倍按最宽的那一段量（同一块里都一样）
    const parts = new Map<string, PartInfo>();
    if (selected) {
      let kk = 1;
      let widest = 0;
      root.querySelectorAll<HTMLElement>('[data-studio-part]').forEach((el) => {
        const id = el.dataset.studioPart!;
        if (!id.startsWith(`${selected}/`)) return;
        const b = rect(el);
        if (!b) return;
        if (el.offsetWidth > widest) {
          widest = el.offsetWidth;
          kk = b.w / el.offsetWidth;
        }
        const key = id.slice(selected.length + 1);
        const cs = getComputedStyle(el);
        const size = Number.parseFloat(cs.fontSize) || 12;
        const u = parts.get(key);
        parts.set(key, {
          box: u ? union(u.box, b) : b,
          k: 1,
          size,
          lh: Number.parseFloat(cs.lineHeight) || size * 1.2,
          weight: Number(cs.fontWeight) || 400,
          ls: (Number.parseFloat(cs.letterSpacing) || 0) / size,
          align: cs.textAlign,
          color: cs.color,
        });
      });
      const k2 = Math.round(kk * 100) / 100;
      for (const v of parts.values()) v.k = k2;
    }
    setPartBoxes((m) => (samePartBoxes(m, parts) ? m : parts));
    if (!samePartBoxes(lastParts.current, parts)) {
      lastParts.current = parts;
      partsOut.current?.(parts);
    }
    // 每一块里的每个元素（Ctrl / ⌘ 加选别的菜里的元素、按参考对齐用）：只量框；放大了几倍按每一块里最宽的那一段
    const all = new Map<string, PartBox>();
    const kOf = new Map<string, { widest: number; k: number }>();
    root.querySelectorAll<HTMLElement>('[data-studio-part]').forEach((el) => {
      const id = el.dataset.studioPart!;
      const b = rect(el);
      if (!b) return;
      const sk = splitPick(id).slot;
      const u = all.get(id);
      // 字的上缘伸出行框多少（块里面的像素）：选中框往上让出这么多
      const cs = getComputedStyle(el);
      const fs = Number.parseFloat(cs.fontSize) || 0;
      const lh = Number.parseFloat(cs.lineHeight) || fs * 1.2;
      const ink = Math.round(Math.max(0, fs * INK_TOP - Math.max(0, (lh - fs) / 2)) * 10) / 10;
      all.set(id, { box: u ? union(u.box, b) : b, k: 1, ink: Math.max(ink, u?.ink ?? 0) });
      if (el.offsetWidth > (kOf.get(sk)?.widest ?? 0)) kOf.set(sk, { widest: el.offsetWidth, k: Math.round((b.w / el.offsetWidth) * 100) / 100 });
    });
    for (const [id, v] of all) v.k = kOf.get(splitPick(id).slot)?.k ?? 1;
    setAllParts((m) => (sameAll(m, all) ? m : all));
    if (!sameAll(lastAll.current, all)) {
      lastAll.current = all;
      allOut.current?.(all);
    }
    // fontsTick：字体到了以后重新量
  }, [doc, page, layout, big, lang, scale, fontsTick, W, previewState, isHead, selected, scope.page]);

  /** 一块在画布上的框：画出来的按量的；藏起来的按登记的位置（往上长的文字按下沿往上推一个登记的高） */
  const boxOf = (s: ResolvedSlot): Box => (ghost(s) ? null : measured.get(s.def.key)) ?? spotBox(s, mode);
  /** 一块里各元素量到的框与字伸出行框多少（allParts 的键是「块/元素」） */
  const partsIn = (key: string): PartBox[] => [...allParts].filter(([id]) => id.startsWith(`${key}/`)).map(([, v]) => v);
  /**
   * 一块画出来的框（店主 2026-12-19 第 2 条「蓝色框需要根据内容自适应变幻大小」）：量到的那一块，再把里面挪出去的元素（单独挪过的
   * 价格、介绍……它们叠在占位上、不撑大那一块）也框进来。固定高的块多出来的本来就裁掉，照设的高。只管画，挪、吸附、间距仍按量到的那一块
   */
  const shownBox = (s: ResolvedSlot): Box => (ghost(s) || s.fixedH ? boxOf(s) : partsIn(s.def.key).reduce((u, v) => union(u, v.box), boxOf(s)));
  /** 这一块的框上面多让出多少（屏幕像素）：里面的字伸出行框最多的那一个 */
  const inkOf = (s: ResolvedSlot): number => (ghost(s) ? 0 : Math.max(0, ...partsIn(s.def.key).map((v) => (v.ink ?? 0) * v.k)) * scale);

  const pointAt = (e: { clientX: number; clientY: number }) => {
    const r = layer.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  };

  // 新增的图片、文字（2026-12-19，tplNodes.tsx）：它们自己的框、手柄、改字的小窗；顶栏里没有
  const tn = useTplNodeLayer({
    doc,
    scope,
    selection: isHead ? NO_NODES : nodeSel,
    onSelect: (ids) => onNodeSelect?.(ids),
    scale,
    size: { w: W, h: H },
    lang,
    stage,
    pointAt,
    snapTo: () => [SAFE_BOX, PAGE_AREA, ...slots.filter((x) => !ghost(x)).map(boxOf)],
    onLive,
    onCommit,
    onEditInline,
    inlineId,
    onInlineText,
    onInlineDone,
  });

  const begin = (e: ReactPointerEvent, kind: Drag['kind'], s: ResolvedSlot, handle?: Handle, partKey?: string, group: string[] = []) => {
    const p = pointAt(e);
    drag.current = {
      kind,
      handle,
      key: s.def.key,
      part: partKey,
      before: doc,
      startX: p.x,
      startY: p.y,
      spot: slotSpot(s, mode),
      box: boxOf(s),
      info: partKey ? partBoxes.get(partKey) : undefined,
      group,
      groupStart: group.flatMap((g) => {
        const gs = slots.find((x) => x.def.key === g);
        return gs && !gs.hidden && !gs.locked ? [{ slot: gs, spot: slotSpot(gs, mode) }] : [];
      }),
      moved: false,
    };
    layer.current?.setPointerCapture(e.pointerId);
  };

  const sel = selected ? slots.find((s) => s.def.key === selected) : undefined;
  const selPart = sel && part ? findPartDef(sel.def, part) : undefined;
  const partLocked = (s: ResolvedSlot, k: string) => s.locked || !!s.parts?.[k]?.locked;

  /** 点在哪个元素上（任意一块里的；叠在一起时取最小的那个）：「块/元素」 */
  const partAt = (p: { x: number; y: number }): string | null => {
    let best: { id: string; area: number } | null = null;
    for (const [id, v] of allParts) {
      const b = v.box;
      if (p.x < b.x || p.x > b.x + b.w || p.y < b.y || p.y > b.y + b.h) continue;
      const s = slots.find((x) => x.def.key === splitPick(id).slot);
      if (!s || ghost(s)) continue;
      const area = b.w * b.h;
      if (!best || area < best.area) best = { id, area };
    }
    return best?.id ?? null;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // 点画布：还留在右边输入框里的焦点放掉（下面拖动时 preventDefault 会让焦点留在原处，之后的 Ctrl / ⌘ + C、V、Delete、
    // 方向键全落空；2026-12-19 第 6 条「复制之后粘贴无反应」）
    releaseFocus();
    const t = e.target as HTMLElement;
    const handle = t.dataset.handle as Handle | undefined;
    if (handle && sel) {
      e.preventDefault();
      begin(e, t.dataset.partHandle ? 'partResize' : 'resize', sel, handle, t.dataset.partHandle);
      return;
    }
    // Ctrl / ⌘ / Shift 点：加选、去掉（2026-12-11）。选中的是元素（或还没选中）时加选点到的元素，选中的是整块时加选整块
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      e.preventDefault();
      const hit = !selected || part ? partAt(pointAt(e)) : null;
      if (hit) {
        const h = splitPick(hit);
        onSelect(h.slot, { part: h.part, add: !!selected });
        return;
      }
      const key = t.dataset.slot ?? (t.dataset.part && sel ? sel.def.key : undefined);
      if (key) onSelect(key, { add: !!selected });
      return;
    }
    // 元素（只有选中的那一块画）：点一下选中；能单独挪的拖着挪，不能的拖着挪整块
    const pk = t.dataset.part;
    if (pk && sel) {
      onSelect(sel.def.key, { part: pk });
      const pd = findPartDef(sel.def, pk);
      if (pd?.move && !partLocked(sel, pk)) {
        e.preventDefault();
        begin(e, 'part', sel, undefined, pk);
      } else if (!pd?.move && !sel.locked) {
        e.preventDefault();
        begin(e, 'move', sel);
      }
      return;
    }
    const key = t.dataset.slot;
    const s = key ? slots.find((x) => x.def.key === key) : undefined;
    if (!s) {
      onSelect(null);
      return;
    }
    // 已经加选了几块（整块）、点的是其中一块：选中的照旧，几块一起拖
    const group = !part ? [selected!, ...extra.filter((x) => !splitPick(x).part)] : [];
    const inGroup = extra.length > 0 && !!selected && group.includes(s.def.key);
    if (!inGroup) onSelect(s.def.key);
    // 藏起来的、锁了的只选中（在右边取消），不拖（顶栏里关着的中英切换照样能挪）
    if (!s.hidden && !s.locked) {
      e.preventDefault();
      begin(e, 'move', s, undefined, undefined, inGroup ? group.filter((k) => k !== s.def.key) : []);
    }
  };

  /** 挪的时候往哪吸：安全边、内容区上沿（顶栏：顶栏那一条与中线）、别的块 */
  const snapTargets = (skip: readonly string[]): Box[] => [...(isHead ? [HEAD_AREA, HEAD_MID] : [SAFE_BOX, PAGE_AREA]), ...slots.filter((x) => !skip.includes(x.def.key) && !ghost(x)).map(boxOf)];
  const others = (skip: readonly string[]) => slots.filter((x) => !skip.includes(x.def.key) && !ghost(x)).map(boxOf);

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const p = pointAt(e);
    let dx = p.x - d.startX;
    let dy = p.y - d.startY;
    if (!d.moved && Math.abs(dx) * scale < 2 && Math.abs(dy) * scale < 2) return;
    d.moved = true;
    const s = slots.find((x) => x.def.key === d.key);
    if (!s) return;
    if (d.kind === 'part' && d.info && d.part) {
      // 元素：往同一块里别的元素、别的块、安全边上吸；挪的量换算成块里面的像素
      const pb = d.info.box;
      const siblings = [...partBoxes.entries()].filter(([k]) => k !== d.part).map(([, v]) => v.box);
      const snap = e.altKey ? { dx: 0, dy: 0, guides: [] } : snapBox({ ...pb, x: pb.x + dx, y: pb.y + dy }, [safe, ...siblings, ...others([d.key])], { w: W, h: H }, 5 / scale);
      dx += snap.dx;
      dy += snap.dy;
      setGuides(snap.guides);
      const k = d.info.k || 1;
      const partKey = d.part;
      live.push(editSlot(d.before, scope, d.key, (o) => partMove(o, partKey, mode, round1(dx / k), round1(dy / k), sync)));
      return;
    }
    if (d.kind === 'partResize' && d.info && d.part) {
      const info = d.info;
      const partKey = d.part;
      const pd = findPartDef(s.def, partKey);
      const h = d.handle!;
      const k = info.k || 1;
      const pb = info.box;
      if (h === 'e' || h === 'w') {
        // 改宽（换行的宽度）：拉左边时左边跟着挪
        const nw = Math.max(PART_MIN_W, pb.w + (h === 'e' ? dx : -dx));
        const shift = h === 'w' ? pb.w - nw : 0;
        live.push(
          editSlot(d.before, scope, d.key, (o) => {
            let next = partEdit(o, partKey, mode, { w: round1(nw / k) }, { sync, pin: { w: round1(pb.w / k) } });
            if (shift) next = partMove(next, partKey, mode, round1(shift / k), 0, sync);
            return next;
          }),
        );
        return;
      }
      // 拉角：字按比例改字号（加号改大小）；横着拉按宽、竖着拉按高，哪个方向拉得多按哪个
      const rx = (pb.w + (h.includes('e') ? dx : -dx)) / Math.max(1, pb.w);
      const ry = (pb.h + (h.includes('s') ? dy : -dy)) / Math.max(1, pb.h);
      const r = Math.max(0.2, Math.abs(rx - 1) > Math.abs(ry - 1) ? rx : ry);
      if (pd && !pd.text) {
        // 加号：宽高一起，存成「大小」（平板按 size 画，核对也只认 size）
        const w0 = pb.w / k;
        const nw = round1(Math.max(6, Math.min(80, w0 * r)));
        live.push(editSlot(d.before, scope, d.key, (o) => partEdit(o, partKey, mode, { size: nw }, { sync, pin: { size: round1(w0) } })));
        return;
      }
      const size = round1(Math.max(PART_SIZE.min, Math.min(PART_SIZE.max, info.size * r)));
      live.push(editSlot(d.before, scope, d.key, (o) => partEdit(o, partKey, mode, { size }, { sync, pin: { size: info.size } })));
      return;
    }
    if (d.kind === 'move') {
      const skip = [d.key, ...d.group];
      const targets = snapTargets(skip);
      let moved = { ...d.box, x: d.box.x + dx, y: d.box.y + dy };
      const snap = e.altKey ? { dx: 0, dy: 0, guides: [] } : snapBox(moved, targets, { w: W, h: H }, 5 / scale);
      dx += snap.dx;
      dy += snap.dy;
      moved = { ...d.box, x: d.box.x + dx, y: d.box.y + dy };
      // 等距：边、中线都没吸上的方向，左右（上下）两块之间空得差不多时吸成一样
      const space = e.altKey ? null : spacingSnap(moved, others(skip), 5 / scale);
      const freeX = !snap.guides.some((g) => g.axis === 'x');
      const freeY = !snap.guides.some((g) => g.axis === 'y');
      const sx = space && freeX ? space.dx : 0;
      const sy = space && freeY ? space.dy : 0;
      dx += sx;
      dy += sy;
      setGuides(snap.guides);
      setMarks((space?.marks ?? []).filter((m) => (m.axis === 'x' ? freeX : freeY)).map((m) => ({ ...m, at: m.axis === 'x' ? moved.y + sy + moved.h / 2 : moved.x + sx + moved.w / 2 })));
      const next: Partial<EmenuSlotSpot> = d.spot.bottom !== undefined ? { x: round1(d.spot.x + dx), bottom: round1(d.spot.bottom + dy) } : { x: round1(d.spot.x + dx), y: round1(d.spot.y + dy) };
      let out = editSlot(d.before, scope, d.key, (o) => syncedSpotEdit(s.def, o, mode, next, sync));
      for (const { slot: gs, spot: gp } of d.groupStart) {
        const gn: Partial<EmenuSlotSpot> = gp.bottom !== undefined ? { x: round1(gp.x + dx), bottom: round1(gp.bottom + dy) } : { x: round1(gp.x + dx), y: round1(gp.y + dy) };
        out = editSlot(out, scope, gs.def.key, (o) => syncedSpotEdit(gs.def, o, mode, gn, sync));
      }
      live.push(out);
      return;
    }
    const can = resizable(s);
    const h = d.handle!;
    const put = (next: Partial<EmenuSlotSpot>) => live.push(editSlot(d.before, scope, d.key, (o) => syncedSpotEdit(s.def, o, mode, next, sync)));
    // 菜单页的行、竖排小标题、封面大标题（8.4.x，需求 3(6)）：拉角整块等比缩放，对角在画布上不动。按画布上看到的框算
    // （放大一档里行与小标题又放大了 1.35 倍，封面标题的框是字的宽），放大了几倍就把存的宽高乘几倍、左上角跟着换算
    // 存的宽高按高从登记的比例算、夹在一半到两倍半（scalableSize），实际放大的倍数再回头定左上角
    if (slotScalable(s.def) && d.spot.h > 0 && d.box.h > 0) {
      const base = slotSpot(resolveSlot(s.def, undefined), mode);
      const n = ratioResize(d.box, d.box.h * (base.h / d.spot.h), d.box.w / d.box.h, h, dx, dy);
      const size = scalableSize(s.def, mode, d.spot.h * (n.h / d.box.h));
      const f = size.h / d.spot.h;
      const vx = h.includes('w') ? d.box.x + d.box.w * (1 - f) : d.box.x;
      const vy = h.includes('n') ? d.box.y + d.box.h * (1 - f) : d.box.y;
      put({ x: round1(vx - (d.box.x - d.spot.x) * f), y: round1(vy - (d.box.y - d.spot.y) * f), ...size });
      return;
    }
    // 顶栏的字标、图标、手牌：拉角等比缩放（对角不动）；字标还能拉上下边（对边不动），宽跟着按比例。最小一半、最大两倍半
    const ratio = headerSlotRatio(s.def);
    if (ratio !== null) {
      const base = slotSpot(resolveSlot(s.def, undefined), mode);
      const n = ratioResize(d.spot, base.h, ratio, h, dx, dy);
      put({ x: round1(n.x), y: round1(n.y), w: round1(n.w), h: round1(n.h) });
      return;
    }
    const min = s.def.kind === 'photo' ? MIN_W.photo : s.def.kind === 'cats' ? HEAD_CATS_MIN : MIN_W.text;
    let { x, y, w, h: hh } = d.spot;
    if (can.w && h.includes('e')) w = d.spot.w + dx;
    if (can.w && h.includes('w')) {
      w = d.spot.w - dx;
      x = d.spot.x + dx;
    }
    if (can.h && h.includes('s')) hh = d.spot.h + dy;
    if (can.h && h.includes('n')) {
      hh = d.spot.h - dy;
      y = d.spot.y + dy;
    }
    // 照片按住 Shift 等比
    if (can.h && e.shiftKey && d.spot.w > 0) {
      const ratio = d.spot.h / d.spot.w;
      if (h === 'n' || h === 's') w = hh / ratio;
      else hh = w * ratio;
      if (h.includes('w')) x = d.spot.x + d.spot.w - w;
      if (h.includes('n')) y = d.spot.y + d.spot.h - hh;
    }
    if (w < min) {
      if (h.includes('w')) x -= min - w;
      w = min;
    }
    if (hh < MIN_W.photo) {
      if (h.includes('n')) y -= MIN_W.photo - hh;
      hh = MIN_W.photo;
    }
    const next: Partial<EmenuSlotSpot> = { x: round1(x), w: round1(w) };
    if (can.h) Object.assign(next, d.spot.bottom !== undefined ? { h: round1(hh) } : { y: round1(y), h: round1(hh) });
    put(next);
  };

  const end = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    setGuides([]);
    setMarks([]);
    if (layer.current?.hasPointerCapture(e.pointerId)) layer.current.releasePointerCapture(e.pointerId);
    live.flush();
    if (d?.moved) onCommit(d.before);
  };

  /** 选中框：画在 b 的外面（FRAME_OUT），上面再多让出 ink（屏幕像素） */
  const outside = (b: Box, ink = 0) => ({ left: b.x * scale - FRAME_OUT, top: b.y * scale - FRAME_OUT - ink, width: b.w * scale + FRAME_OUT * 2, height: b.h * scale + FRAME_OUT * 2 + ink });
  // 大的先画、小的后画（叠在一起时点得到小的）
  const order = [...slots].sort((a, b) => {
    const A = shownBox(a);
    const B = shownBox(b);
    return B.w * B.h - A.w * A.h;
  });
  const selBox = sel ? boxOf(sel) : null;
  /** 选中那一块画出来的框（手柄、名字、尺寸的小牌子跟着它；屏幕像素） */
  const selFrame = sel ? outside(shownBox(sel), inkOf(sel)) : null;
  const can = sel ? resizable(sel) : null;
  const handles: Handle[] =
    !sel || sel.hidden || sel.locked || !can || selPart
      ? []
      : slotRatio(sel.def) !== null
        ? sel.def.kind === 'logo'
          ? LOGO_HANDLES
          : CORNERS
        : can.h
          ? ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
          : can.w
            ? ['w', 'e']
            : [];
  const selPartInfo = selPart && part ? partBoxes.get(part) : undefined;
  /** 元素的框：画在外面 2（边框最粗 2，紧贴着字的框、不压字），上面让出字伸出行框的那一点 */
  const partFrame = (b: Box, ink = 0) => ({ left: b.x * scale - 2, top: b.y * scale - 2 - ink, width: b.w * scale + 4, height: b.h * scale + 4 + ink });
  /** 元素的字伸出行框多少（屏幕像素）；id 是「块/元素」 */
  const inkAt = (id: string) => (allParts.get(id)?.ink ?? 0) * (allParts.get(id)?.k ?? 1) * scale;
  const partInk = (k: string) => (sel ? inkAt(`${sel.def.key}/${k}`) : 0);
  const selPartFrame = selPartInfo && part ? partFrame(selPartInfo.box, partInk(part)) : null;
  const partHandles: Handle[] =
    !sel || !selPart || !selPartInfo || partLocked(sel, part!) ? [] : [...(selPart.text || selPart.key === 'plus' ? CORNERS : []), ...(selPart.width ? (['w', 'e'] as Handle[]) : [])];
  // 顶栏：选中（拖着）的那一块与左右相邻两块之间的间距（平板上看不到的中英切换不算）；菜单页：四边到相邻块或安全边
  const headBoxes = isHead ? new Map(slots.filter((x) => !ghost(x)).map((x) => [x.def.key, boxOf(x)] as const)) : null;
  const gaps = headBoxes && sel && !ghost(sel) ? neighborGaps(headBoxes, sel.def.key) : null;
  const pageGaps = !isHead && sel && selBox && !ghost(sel) && !selPart ? sideGaps(selBox, others([sel.def.key])) : null;
  const overflow = sel && selBox && !ghost(sel) ? safeOverflow(selBox, safe, spotBox(resolveSlot(sel.def, undefined), mode)) : null;
  /** 正拖着（或拉着大小）：画的时候每一帧都会走到这里（改动一推版面就重画） */
  const dragging = !!drag.current?.moved;
  const background = colorValue(menuScreen.background, surface.cssVar);
  const framed = !!bleed && (bleed.x > 0 || bleed.y > 0);
  const ctx = { surface, lang, assetUrl: (id: string) => `/api/studio/assets/${id}`, blocks: pageBlocks, editor: true, components: doc.components, skip: isInPageNode };

  return (
    <div
      style={{ position: 'relative', width: W * scale, height: H * scale, margin: framed ? `${(bleed?.y ?? 0) * scale}px ${(bleed?.x ?? 0) * scale}px` : undefined, flexShrink: 0 }}
      className={framed ? undefined : 'shadow-[0_8px_30px_rgb(0_0_0/0.18)]'}
      data-testid="studio-template-canvas"
      data-mode={mode}
      data-scope={scope.page ? 'page' : 'layout'}
    >
      <EmbeddedStage scale={scale} lang={lang} big={big} vars={vars} bleed={bleed} className={framed ? 'shadow-[0_8px_30px_rgb(0_0_0/0.18)]' : undefined}>
        <LangProvider value={lang}>
          {framed && <div aria-hidden style={{ position: 'absolute', left: -bleed!.x, top: -bleed!.y, right: -bleed!.x, bottom: -bleed!.y, background }} />}
          <div ref={stage} style={{ position: 'absolute', left: 0, top: 0, width: W, height: H, background, overflow: framed ? 'visible' : 'hidden' }}>
            <StudioNodes nodes={menuScreen.nodes} ctx={ctx} />
          </div>
        </LangProvider>
      </EmbeddedStage>
      {/* 操作层：每一块一个框 */}
      <div
        ref={layer}
        className="absolute inset-0 touch-none select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerLeave={() => !drag.current && setHover(null)}
        data-testid="studio-template-layer"
      >
        {tn.frames(true)}
        {order.map((s) => {
          const b = shownBox(s);
          const key = s.def.key;
          const on = key === selected;
          const added = extra.includes(key);
          return (
            <div
              key={key}
              data-slot={key}
              className={cn(
                'absolute',
                ghost(s)
                  ? 'border border-dashed border-ink-3/70 bg-[repeating-linear-gradient(45deg,rgb(0_0_0/0.05)_0_6px,transparent_6px_12px)]'
                  : on || added
                    ? 'border-2 border-[#2f7cf6]'
                    : hover === key
                      ? 'border border-[#2f7cf6]'
                      : 'border border-dashed border-[#2f7cf6]/45',
              )}
              style={{ ...outside(b, inkOf(s)), cursor: s.hidden || s.locked ? 'pointer' : 'move' }}
              onPointerEnter={() => !drag.current && setHover(key)}
              data-testid={`studio-slot-${key}`}
              data-hidden={s.hidden || undefined}
              data-locked={s.locked || undefined}
              data-added={added || undefined}
            />
          );
        })}
        {tn.frames(false)}
        {/* 选中那一块里的元素：一个元素一个框 */}
        {sel &&
          !ghost(sel) &&
          [...partBoxes.entries()].map(([k, v]) => {
            const on = k === part;
            return (
              <div
                key={`part-${k}`}
                data-part={k}
                className={cn('absolute', on ? 'border-2 border-[rgb(139_92_246)]' : 'border border-dotted border-[rgb(139_92_246)]/70 hover:border-solid')}
                style={{ ...partFrame(v.box, partInk(k)), cursor: partLocked(sel, k) ? 'pointer' : findPartDef(sel.def, k)?.move ? 'move' : 'pointer' }}
                data-testid={`studio-part-${k}`}
              />
            );
          })}
        {/* Ctrl / ⌘ 加选的元素（别的块里的也画）；选中了几个时标号，1 是参考（先选中的那个） */}
        {extra.map((id) => {
          const { slot: sk, part: pk } = splitPick(id);
          const v = pk ? allParts.get(id)?.box : undefined;
          return pk && v && sk !== selected ? (
            <div key={`pick-${id}`} className="pointer-events-none absolute border-2 border-[rgb(139_92_246)]" style={partFrame(v, inkAt(id))} data-testid={`studio-pick-${id}`} />
          ) : null;
        })}
        {extra.length > 0 &&
          !dragging &&
          [pickRef(selected, part), ...extra].map((id, i) => {
            if (!id) return null;
            const { part: pk } = splitPick(id);
            const v = pk ? (allParts.get(id)?.box ?? (splitPick(id).slot === selected ? partBoxes.get(pk)?.box : undefined)) : measured.get(id);
            if (!v) return null;
            return (
              <div
                key={`no-${id}`}
                className={cn('pointer-events-none absolute z-10 rounded px-1 py-px text-[12px] leading-none font-bold text-white tabular-nums', i === 0 ? 'bg-ember' : 'bg-[rgb(139_92_246)]')}
                style={{ left: v.x * scale, top: Math.max(0, v.y * scale - 14) }}
                data-testid={i === 0 ? 'studio-pick-ref' : undefined}
              >
                {i === 0 ? '1 参考' : i + 1}
              </div>
            );
          })}
        {/* 名字：选中的与鼠标指着的 */}
        {slots
          // 拖着的时候只看间距（名字、大小的小牌子收起来，免得叠在小图标的间距数上）
          .filter((s) => !dragging && (s.def.key === selected || (s.def.key === hover && !drag.current)))
          .map((s) => {
            const b = shownBox(s);
            const on = s.def.key === selected;
            const pl = on && selPart ? `${s.def.label} · ${selPart.label}` : s.def.label;
            return (
              <div
                key={`label-${s.def.key}`}
                className={cn(
                  'pointer-events-none absolute whitespace-nowrap rounded px-1.5 py-0.5 text-[12px] leading-none',
                  on ? (selPart ? 'bg-[rgb(139_92_246)] text-white' : 'bg-[#2f7cf6] text-white') : 'bg-white/90 text-[#2f7cf6] shadow-sm',
                )}
                style={{ left: b.x * scale - FRAME_OUT, top: Math.max(0, b.y * scale - 20 - FRAME_OUT - inkOf(s)) }}
              >
                {pl}
                {s.hidden ? '（藏起来了）' : ghost(s) ? '（中英切换关着，平板上没有）' : s.locked ? '（锁定）' : ''}
              </div>
            );
          })}
        {sel &&
          selFrame &&
          handles.map((h) => (
            <div
              key={h}
              data-handle={h}
              className="absolute size-[10px] rounded-[2px] border border-[#2f7cf6] bg-white"
              style={{ left: selFrame.left + selFrame.width * HANDLE_AT[h][0] - 5, top: selFrame.top + selFrame.height * HANDLE_AT[h][1] - 5, cursor: CURSORS[h] }}
              data-testid={`studio-slot-handle-${h}`}
            />
          ))}
        {selPartInfo &&
          partHandles.map((h) => (
            <div
              key={`ph-${h}`}
              data-handle={h}
              data-part-handle={part!}
              className="absolute size-[9px] rounded-full border border-[rgb(139_92_246)] bg-white"
              style={{
                left: selPartFrame!.left + selPartFrame!.width * HANDLE_AT[h][0] - 4.5,
                top: selPartFrame!.top + selPartFrame!.height * HANDLE_AT[h][1] - 4.5,
                cursor: CURSORS[h],
              }}
              data-testid={`studio-part-handle-${h}`}
            />
          ))}
        {sel && selBox && selFrame && !dragging && (
          <div
            className="pointer-events-none absolute rounded bg-[#2f7cf6] px-1.5 py-0.5 text-[12px] leading-none text-white tabular-nums"
            style={{ left: selFrame.left, top: selFrame.top + selFrame.height + 6 }}
            data-testid="studio-slot-size"
          >
            {Math.round(selBox.w)} × {Math.round(selBox.h)}
            {can && !can.h && !sel.hidden ? '（高跟着内容）' : ''}
          </div>
        )}
        {overflow && selBox && (
          <div
            className="pointer-events-none absolute whitespace-nowrap rounded bg-clay px-1.5 py-0.5 text-[12px] leading-none text-white"
            style={{ left: selBox.x * scale, top: Math.max(0, selBox.y * scale - 38) }}
            data-testid="studio-safe-hint"
          >
            超出安全边：{overflow}
          </div>
        )}
        {gaps &&
          sel &&
          selBox &&
          (['left', 'right'] as const).map((side) => {
            const g = gaps[side];
            const len = g.to - g.from;
            const y = (selBox.y + selBox.h / 2) * scale;
            // 数写在哪：拖着时写在线上面；只是选中时写在下面那个「宽 × 高」的小牌子再下面（不压着块的名字）
            const labelTop = dragging ? -19 : (selBox.y + selBox.h) * scale - y + 26;
            // 叠在一起了：在叠住的那一段上标「叠 N」
            if (len <= -0.05)
              return (
                <div
                  key={side}
                  className="pointer-events-none absolute -translate-x-1/2 whitespace-nowrap rounded bg-[#d9822b] px-1 py-px text-[10.5px] leading-none text-white tabular-nums"
                  style={{ left: ((g.from + g.to) / 2) * scale, top: y + labelTop }}
                  data-testid={`studio-gap-${side}`}
                  data-gap={round1(len)}
                >
                  叠 {round1(-len).toFixed(1)}
                </div>
              );
            if (len < 0.05) return null;
            return <GapLine key={side} side={side} from={g.from} to={g.to} at={selBox.y + selBox.h / 2} scale={scale} labelTop={labelTop} />;
          })}
        {pageGaps &&
          selBox &&
          (Object.keys(SIDE) as (keyof typeof SIDE)[]).map((side) => {
            const g = pageGaps[side];
            if (g.to - g.from < 0.05) return null;
            const at = SIDE[side] === 'x' ? selBox.y + selBox.h / 2 : selBox.x + selBox.w / 2;
            return <GapLine key={side} side={side} from={g.from} to={g.to} at={at} scale={scale} labelTop={-19} muted={g.kind === 'safe'} />;
          })}
        {marks.map((m, i) => (
          <GapLine key={`m-${i}`} side={m.axis === 'x' ? 'left' : 'top'} from={m.from} to={m.to} at={m.at} scale={scale} labelTop={-19} testId="studio-space-mark" />
        ))}
        {tn.chrome}
        {[...guides, ...tn.guides].map((g, i) => (
          <div
            key={i}
            className="pointer-events-none absolute bg-[#f2545b]"
            style={g.axis === 'x' ? { left: g.at * scale, top: 0, width: 1, height: H * scale } : { top: g.at * scale, left: 0, height: 1, width: W * scale }}
          >
            {isSafeLine(g.axis, g.at, safe) && (
              <span
                className="absolute whitespace-nowrap rounded bg-[#f2545b] px-1 py-px text-[10.5px] leading-none text-white"
                style={g.axis === 'x' ? { top: 4, left: 3 } : { left: 4, top: 3 }}
                data-testid="studio-snap-safe"
              >
                安全边
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 登记的框（往上长的文字按下沿往上推一个登记的高） */
function spotBox(s: ResolvedSlot, mode: 'design' | 'big'): Box {
  const p = slotSpot(s, mode);
  return { x: p.x, y: p.bottom !== undefined ? p.bottom - p.h : p.y, w: p.w, h: p.h };
}

/** 能拉哪几边：文字块设了「固定高」时高也能拉 */
function resizable(s: ResolvedSlot): { w: boolean; h: boolean } {
  const can = slotResizable(s.def);
  return s.fixedH && s.def.kind === 'text' ? { ...can, h: true } : can;
}

/** 一条距离线（两头一小竖、中间写多少）：横的标左右，竖的标上下；到安全边的淡一点 */
function GapLine({
  side,
  from,
  to,
  at,
  scale,
  labelTop,
  muted,
  testId,
}: {
  side: 'left' | 'right' | 'top' | 'bottom';
  from: number;
  to: number;
  at: number;
  scale: number;
  labelTop: number;
  muted?: boolean;
  testId?: string;
}) {
  const len = to - from;
  const horizontal = side === 'left' || side === 'right';
  const tone = muted ? 'bg-[#f2545b]/55' : 'bg-[#f2545b]';
  return (
    <div
      className="pointer-events-none absolute"
      style={horizontal ? { left: from * scale, top: at * scale, width: len * scale, height: 1 } : { top: from * scale, left: at * scale, height: len * scale, width: 1 }}
      data-testid={testId ?? `studio-gap-${side}`}
      data-gap={round1(len)}
    >
      <div className={cn('absolute', tone, horizontal ? 'inset-x-0 top-0 h-px' : 'inset-y-0 left-0 w-px')} />
      <div className={cn('absolute', tone, horizontal ? 'left-0 top-[-4px] h-[9px] w-px' : 'left-[-4px] top-0 h-px w-[9px]')} />
      <div className={cn('absolute', tone, horizontal ? 'right-0 top-[-4px] h-[9px] w-px' : 'bottom-0 left-[-4px] h-px w-[9px]')} />
      <div
        className={cn('absolute whitespace-nowrap rounded px-1 py-px text-[10.5px] leading-none text-white tabular-nums', tone, horizontal ? 'left-1/2 -translate-x-1/2' : 'top-1/2 -translate-y-1/2')}
        style={horizontal ? { top: labelTop } : { left: 5 }}
      >
        {round1(len).toFixed(1)}
      </div>
    </div>
  );
}

const union = (u: Box, b: Box): Box => ({
  x: Math.min(u.x, b.x),
  y: Math.min(u.y, b.y),
  w: Math.max(u.x + u.w, b.x + b.w) - Math.min(u.x, b.x),
  h: Math.max(u.y + u.h, b.y + b.h) - Math.min(u.y, b.y),
});
const near = (v: Box, w: Box) => Math.abs(w.x - v.x) <= 0.05 && Math.abs(w.y - v.y) <= 0.05 && Math.abs(w.w - v.w) <= 0.05 && Math.abs(w.h - v.h) <= 0.05;

function sameBoxes(a: Map<string, Box>, b: Map<string, Box>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (!w || !near(v, w)) return false;
  }
  return true;
}

const pickRef = (slot: string | null, part: string | null) => (slot ? (part ? `${slot}/${part}` : slot) : null);
const NO_NODES: readonly string[] = [];

function sameAll(a: Map<string, PartBox>, b: Map<string, PartBox>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (!w || !near(v.box, w.box) || v.k !== w.k || (v.ink ?? 0) !== (w.ink ?? 0)) return false;
  }
  return true;
}

function samePartBoxes(a: Map<string, PartInfo>, b: Map<string, PartInfo>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (!w || !near(v.box, w.box) || v.size !== w.size || v.lh !== w.lh || v.weight !== w.weight || v.ls !== w.ls || v.align !== w.align || v.color !== w.color || v.k !== w.k) return false;
  }
  return true;
}

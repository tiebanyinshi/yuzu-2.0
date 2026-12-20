// 「版式」里新增的图片、文字（店主 2026-12-19《工作台优化需求》第 4、5、6 条，docs/EMENU_STUDIO_1219.md 第 5、6 节）。
//
// 版式里的照片、菜名价格是登记好的块（跟着菜走），不能凭空多一块；要多一张图、一段文案，加的是版面里的图片、文字节点
// （与普通画布「插入」的一样），钉在正在改的地方：只改这一页时钉在这一页（page），改整种版式时跟着这一种版式（onLayout，
// 用这一种的每一页同一个位置都有）。这里是三样：
//   · 钉在哪、画布上有哪些（tplPin、tplShownPin、tplNodes）与「编辑文案」默认放在哪（copySpot）：只有算的，在 tplPins.ts；
//   · 画布上的操作层（useTplNodeLayer）：每个新增的一个框，点选、拖着挪到任意位置（往安全边、别的块上吸，按住 Alt 不吸）、
//     拉八个手柄改大小、双击文字直接改（与普通画布同一个小窗）；跟着字的文本框照普通画布量出来改框；
//   · 左边「版式」里的一栏（TplAddPanel）：「新增文字」「新增图片」「编辑文案」与已经加了的那几个。
// 选中的新增图文用的是 StudioPage 的 selection（「版式」里这一屏就是菜单页），所以右边的属性、删除、复制粘贴、方向键都照普通画布。

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { ImagePlus, PencilLine, Type } from 'lucide-react';
import {
  EMENU_SAFE,
  EMENU_SURFACE,
  emenuTemplate,
  isUnderDishes,
  pagePinOf,
  PAGE_NODE_LABELS,
  pinNode,
  STUDIO_LIMITS,
  type EmenuScope,
  type PinnableNode,
  type StudioDoc,
  type StudioNode,
  type StudioSurfaceDef,
} from '@shared/studio';
import { useToast } from '../../components/Toast';
import { cn } from '../../lib/utils';
import { releaseFocus } from './focus';
import { InlineTextEditor } from './inlineText';
import { canAddNode, frameBatcher, insertNode, makePresetText, nodeLabel, resizeBox, round1, screenOf, snapBox, updateNodes, type Box, type Guide } from './model';
import { PanelTitle } from './panels';
import { autoSizeAfterResize, textFitPatch } from './textFit';
import type { TplEditor } from './tplEditor';
import { copySpot, pinName, tplNodes, tplPin, tplShownPin } from './tplPins';

/** 页面内容区（顶栏下面、安全边里面）：新增的文字默认放在它中间，文案放不到菜下面时放在它左下角 */
const PAGE_AREA: Box = { x: EMENU_SAFE.left, y: 133.8, w: EMENU_SAFE.right - EMENU_SAFE.left, h: EMENU_SAFE.bottom - 133.8 };

/**
 * 「版式」里新增图文的操作（StudioPage 接上用）：钉在哪、选中（版式里选中的块放掉，右边换成它的属性）、「新增文字」「编辑文案」。
 * 「新增图片」走「导入图片」（imageImport.tsx，钉在 pin）
 */
export function useTplNodeOps(o: {
  /** 在「版式」里 */
  on: boolean;
  def: StudioSurfaceDef;
  doc: StudioDoc;
  latest: { readonly current: StudioDoc };
  tpl: TplEditor;
  selection: readonly string[];
  setSelection: (ids: string[]) => void;
  change: (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;
  setInlineId: (id: string | null) => void;
  /** 选中、加上以后：右边换到「属性」 */
  onPicked: () => void;
  /** 页的编号 → 「热菜 第 2 页」 */
  pageNames: Record<string, string>;
  /** 普通画布的菜单页上现在看的那一页（不在「版式」里时，右边「放在哪 → 这种版式」按它用的那一种） */
  canvasPage: { key: string; layout: string } | null;
}) {
  const { on, def, doc, latest, tpl, selection, setSelection, change, setInlineId, onPicked } = o;
  const toast = useToast();
  const pin = on ? tplPin(doc, tpl.scope) : null;
  const shownPin = on ? tplShownPin(doc, tpl.scope) : o.canvasPage ? pagePinOf(doc, o.canvasPage.key, o.canvasPage.layout) : null;
  const where = on && tpl.scope.page ? (o.pageNames[tpl.scope.page] ?? '这一页') : shownPin ? (pinName(doc, shownPin) ?? '') : '';
  /** 画布上画着的那一页（示例菜时没有）：右边「放在哪 → 只在这一页」按它；不在「版式」里不管（undefined） */
  const pageKey = tpl.pageKey;
  const pageLabel = pageKey ? (o.pageNames[pageKey] ?? '这一页') : null;
  const page = useMemo(() => (!on ? undefined : pageKey && pageLabel ? { key: pageKey, label: pageLabel } : null), [on, pageKey, pageLabel]);
  // 换了一页、换了一种版式：选中的新增图文不在画布上了就放掉
  const shownIds = on ? tplNodes(doc, tpl.scope).map((n) => n.id) : null;
  const stale = !!shownIds && selection.some((id) => !shownIds.includes(id));
  useEffect(() => {
    if (stale && shownIds) setSelection(selection.filter((id) => shownIds.includes(id)));
  });
  const select = (ids: string[]) => {
    setSelection(ids);
    if (!ids.length) return;
    tpl.select(null);
    tpl.setState(null);
    onPicked();
  };
  /** 加一段字（钉在正在改的地方）、选中、马上打开改字的小窗 */
  const add = (make: (taken: Box[]) => StudioNode) => {
    const d0 = latest.current;
    const to = tplPin(d0, tpl.scope);
    if (!to) return;
    if (!canAddNode(d0, 'menu')) {
      toast({ tone: 'error', title: '这一屏放不下更多了', body: `一屏最多 ${STUDIO_LIMITS.nodesPerScreen} 个，先删掉一些。` });
      return;
    }
    const n = pinNode(make(tplNodes(d0, tpl.scope).map(boxOfNode)), to);
    change((d) => insertNode(d, 'menu', n));
    select([n.id]);
    setInlineId(n.id);
  };
  /** 新增文字：放在页面内容区的中间，一段一段往右下错开 */
  const addText = () =>
    add((taken) => {
      const n = makePresetText('subtitle', PAGE_AREA.x + PAGE_AREA.w / 2, PAGE_AREA.y + PAGE_AREA.h / 2, def.tokens);
      let { x, y } = n;
      while (taken.some((t) => Math.abs(t.x - x) < 8 && Math.abs(t.y - y) < 8)) {
        x += 16;
        y += 16;
      }
      return { ...n, x: round1(x), y: round1(y) } as StudioNode;
    });
  /** 编辑文案：选中了一段新增的文字就改它；没选中就在菜的下面新加一段文案 */
  const editCopy = () => {
    const cur = selection.length === 1 ? tplNodes(latest.current, tpl.scope).find((n) => n.id === selection[0]) : undefined;
    if (cur?.type === 'text' && !cur.locked && !cur.hidden) {
      onPicked();
      setInlineId(cur.id);
      return;
    }
    add((taken) => {
      const n = makePresetText('body', 0, 0, def.tokens, { zh: COPY_SAMPLE });
      const slots = (emenuTemplate(tpl.layout)?.slots ?? []).flatMap((s) => {
        const box = tpl.boxes?.get(s.key);
        return box ? [{ dish: s.dish, box }] : [];
      });
      return { ...n, ...copySpot(slots, taken, { w: n.w, h: n.h }, PAGE_AREA), name: '文案' } as StudioNode;
    });
  };
  /** 右边「放在哪」里的「这种版式」（imagePanels.tsx 的 ImageOps） */
  const { layouts, grids } = doc;
  const layoutOps = useMemo(() => {
    const names = { layouts, grids };
    return { layout: shownPin ? { key: shownPin, label: pinName(names, shownPin) ?? '这种版式' } : null, layoutLabel: (p: string) => pinName(names, p) };
  }, [shownPin, layouts, grids]);
  return { pin, shownPin, where, page, select, addText, editCopy, layoutOps };
}
/** 「编辑文案」新加的那一段先写着的字 */
const COPY_SAMPLE = '在这里写文案';

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const HANDLE_AT: Record<Handle, [number, number]> = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] };
const CURSORS: Record<Handle, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };
/** 框画在量到的框外面多少（屏幕像素）：边框不压在字、图上（第 1 条） */
const OUT = 3;

interface Drag {
  kind: 'move' | 'resize';
  handle?: Handle;
  ids: string[];
  before: StudioDoc;
  startX: number;
  startY: number;
  boxes: Record<string, Box>;
  moved: boolean;
}

const boxOfNode = (n: StudioNode): Box => ({ x: n.x, y: n.y, w: n.w, h: n.h });

export interface TplNodeLayerOpts {
  doc: StudioDoc;
  scope: EmenuScope;
  /** 选中的新增图文（StudioPage 的 selection） */
  selection: readonly string[];
  onSelect: (ids: string[]) => void;
  scale: number;
  size: { w: number; h: number };
  lang: 'zh' | 'en';
  /** 画着版面的那一层（量跟着字的文本框用） */
  stage: RefObject<HTMLDivElement | null>;
  /** 屏幕上的点换成设计稿的坐标 */
  pointAt: (e: { clientX: number; clientY: number }) => { x: number; y: number };
  /** 挪的时候往哪吸（安全边、内容区、版式里各块） */
  snapTo: () => Box[];
  onLive: (doc: StudioDoc) => void;
  onCommit: (before: StudioDoc) => void;
  /** 双击文字：打开改字的小窗 */
  onEditInline?: (id: string) => void;
  inlineId?: string | null;
  onInlineText?: (id: string, text: { zh: string; en: string }) => void;
  onInlineDone?: () => void;
}

/**
 * 「版式」画布上新增图文的操作层。给回两样画在操作层里的东西：frames(under) 是每个图、字的框（垫在菜下面的画在版式各块的框
 * 前面——底图盖满整页也不挡着点版式里的块；盖在菜上面的画在后面），chrome 是选中以后的手柄、尺寸与改字的小窗，guides 是拖着时的对齐线（画布一起画）
 */
export function useTplNodeLayer(o: TplNodeLayerOpts): { frames: (under: boolean) => ReactNode; chrome: ReactNode; guides: Guide[] } {
  const { doc, scope, selection, scale, size, lang } = o;
  const drag = useRef<Drag | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const onLiveRef = useRef(o.onLive);
  onLiveRef.current = o.onLive;
  const live = useMemo(() => frameBatcher<StudioDoc>((d) => onLiveRef.current(d)), []);
  const all = tplNodes(doc, scope);
  const shown = all.filter((n) => !n.hidden);
  const menuNodes = screenOf(doc, 'menu').nodes;

  // 跟着字的文本框（2026-12-15，textFit.ts）：量出字占多大，与存着的框不一样就改框（不另记一步）。只按中文量；拖着时不量
  useLayoutEffect(() => {
    const root = o.stage.current;
    if (!root || lang !== 'zh' || drag.current) return;
    const r0 = root.getBoundingClientRect();
    const k = r0.width > 0 ? r0.width / size.w : 1;
    const patches: Record<string, Partial<StudioNode>> = {};
    for (const n of shown) {
      if (n.type !== 'text' || !n.autoSize) continue;
      const span = root.querySelector<HTMLElement>(`[data-studio-node="${CSS.escape(n.id)}"] > [data-studio-text]`);
      if (!span) continue;
      const r = span.getBoundingClientRect();
      const p = textFitPatch(n, n.rotate ? { w: span.offsetWidth, h: span.offsetHeight } : { w: r.width / k, h: r.height / k });
      if (p) patches[n.id] = p;
    }
    if (Object.keys(patches).length) onLiveRef.current(updateNodes(doc, 'menu', patches));
  });

  const begin = (e: ReactPointerEvent<HTMLElement>, kind: Drag['kind'], ids: string[], handle?: Handle) => {
    const boxes: Record<string, Box> = {};
    for (const id of ids) {
      const n = all.find((x) => x.id === id);
      if (n) boxes[id] = boxOfNode(n);
    }
    const p = o.pointAt(e);
    drag.current = { kind, handle, ids: Object.keys(boxes), before: doc, startX: p.x, startY: p.y, boxes, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onDown = (e: ReactPointerEvent<HTMLElement>, n: PinnableNode) => {
    if (e.button !== 0) return;
    // 这一层自己接：不落到下面版式的块上；右边输入框里的焦点放掉（Ctrl / ⌘ + C、V、Delete、方向键才到得了，第 6 条）
    e.stopPropagation();
    releaseFocus();
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      o.onSelect(selection.includes(n.id) ? selection.filter((x) => x !== n.id) : [...selection, n.id]);
      return;
    }
    const ids = selection.includes(n.id) ? [...selection] : [n.id];
    if (!selection.includes(n.id)) o.onSelect(ids);
    const movable = ids.filter((id) => !all.find((x) => x.id === id)?.locked);
    if (movable.length && !n.locked) {
      e.preventDefault();
      begin(e, 'move', movable);
    }
  };

  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const p = o.pointAt(e);
    let dx = p.x - d.startX;
    let dy = p.y - d.startY;
    if (!d.moved && Math.abs(dx) * scale < 2 && Math.abs(dy) * scale < 2) return;
    d.moved = true;
    const patches: Record<string, Partial<StudioNode>> = {};
    if (d.kind === 'move') {
      const bs = Object.values(d.boxes);
      const x0 = Math.min(...bs.map((b) => b.x));
      const y0 = Math.min(...bs.map((b) => b.y));
      const union: Box = { x: x0, y: y0, w: Math.max(...bs.map((b) => b.x + b.w)) - x0, h: Math.max(...bs.map((b) => b.y + b.h)) - y0 };
      const others = [...o.snapTo(), ...shown.filter((n) => !d.ids.includes(n.id)).map(boxOfNode)];
      const snap = e.altKey ? { dx: 0, dy: 0, guides: [] } : snapBox({ ...union, x: union.x + dx, y: union.y + dy }, others, size, 5 / scale);
      dx += snap.dx;
      dy += snap.dy;
      setGuides(snap.guides);
      for (const id of d.ids) patches[id] = { x: round1(d.boxes[id]!.x + dx), y: round1(d.boxes[id]!.y + dy) };
    } else {
      const id = d.ids[0]!;
      const n = all.find((x) => x.id === id);
      if (!n) return;
      const b = resizeBox(d.boxes[id]!, d.handle!, dx, dy, e.shiftKey);
      patches[id] = { x: round1(b.x), y: round1(b.y), w: round1(b.w), h: round1(b.h), ...autoSizeAfterResize(n, d.handle!, e.shiftKey) };
    }
    live.push(updateNodes(d.before, 'menu', patches));
  };

  const onUp = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    drag.current = null;
    setGuides([]);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    live.flush();
    if (d?.moved) o.onCommit(d.before);
  };

  const out = (b: Box) => ({ left: b.x * scale - OUT, top: b.y * scale - OUT, width: b.w * scale + OUT * 2, height: b.h * scale + OUT * 2 });
  const frames = (under: boolean): ReactNode =>
    shown
      .filter((n) => isUnderDishes(menuNodes, n.id) === under)
      .map((n) => {
        const on = selection.includes(n.id);
        return (
          <div
            key={n.id}
            // 新增图文的框是绿的（版式里的块是蓝的、块里的元素是紫的）
            className={cn('absolute', on ? 'border-2 border-pine' : 'border border-dashed border-pine/60 hover:border-solid')}
            style={{ ...out(boxOfNode(n)), cursor: n.locked ? 'pointer' : 'move' }}
            onPointerDown={(e) => onDown(e, n)}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (n.type === 'text' && !n.locked) o.onEditInline?.(n.id);
            }}
            title={`${nodeLabel(n, EMENU_SURFACE)}${n.onLayout ? '（这种版式的每一页都有）' : ''}${n.locked ? '（锁定）' : ''}`}
            data-testid={`studio-tpl-node-${n.id}`}
            data-node-type={n.type}
            data-selected={on || undefined}
            data-pin={n.onLayout ? 'layout' : 'page'}
          />
        );
      });

  const single = selection.length === 1 ? shown.find((n) => n.id === selection[0]) : undefined;
  const inline = o.inlineId ? shown.find((n) => n.id === o.inlineId) : undefined;
  const chrome = (
    <>
      {single &&
        !single.locked &&
        HANDLES.map((h) => {
          const b = out(boxOfNode(single));
          return (
            <div
              key={`nh-${h}`}
              className="absolute size-[10px] rounded-[2px] border border-pine bg-white"
              style={{ left: b.left + b.width * HANDLE_AT[h][0] - 5, top: b.top + b.height * HANDLE_AT[h][1] - 5, cursor: CURSORS[h] }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                e.preventDefault();
                releaseFocus();
                begin(e, 'resize', [single.id], h);
              }}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              data-testid={`studio-tpl-node-handle-${h}`}
            />
          );
        })}
      {single && !drag.current?.moved && (
        <div
          className="pointer-events-none absolute whitespace-nowrap rounded bg-pine px-1.5 py-0.5 text-[12px] leading-none text-white tabular-nums"
          style={{ left: single.x * scale - OUT, top: (single.y + single.h) * scale + OUT + 6 }}
          data-testid="studio-tpl-node-size"
        >
          {PAGE_NODE_LABELS[single.type]} · {Math.round(single.w)} × {Math.round(single.h)}
          {single.onLayout ? ' · 这种版式的每一页' : ' · 只这一页'}
        </div>
      )}
      {inline && inline.type === 'text' && o.onInlineText && o.onInlineDone && !drag.current && (
        <InlineTextEditor node={inline} box={boxOfNode(inline)} scale={scale} areaH={size.h * scale} lang={lang} onText={(t) => o.onInlineText!(inline.id, t)} onDone={o.onInlineDone} />
      )}
    </>
  );
  return { frames, chrome, guides };
}

/**
 * 左边「版式」里的一栏：往画布上这一页 / 这一种版式加文字、图片、文案，列出已经加了的（点一下选中）。
 * 店主 2026-12-19 第 4 条「选定版式后，左侧增加新增图片、新增文字能力」、第 5 条「增加【编辑文案】按钮」
 */
export function TplAddPanel({
  doc,
  scope,
  where,
  selection,
  onSelect,
  onAddText,
  onAddImage,
  onEditCopy,
}: {
  doc: StudioDoc;
  scope: EmenuScope;
  /** 加在哪（「热菜 第 2 页」/「四菜·等宽」这种版式） */
  where: string;
  selection: readonly string[];
  onSelect: (ids: string[]) => void;
  onAddText: () => void;
  onAddImage: () => void;
  /** 「编辑文案」：选中了一段新增的文字就改它，没选中就在菜的下面新加一段、马上改 */
  onEditCopy: () => void;
}) {
  const nodes = tplNodes(doc, scope);
  const btn = 'tap relative flex h-8 flex-1 items-center justify-center gap-1 rounded-md border border-line text-[12.5px] text-ink-2 hover:border-pine hover:text-pine';
  return (
    <div data-testid="studio-tpl-add">
      <PanelTitle>新增图片、文字</PanelTitle>
      <p className="mb-1.5 text-[12px] leading-snug text-ink-3">
        在版式上再加自己的图、字、文案：加在{scope.page ? `「${where}」这一页` : `用「${where}」这种版式的每一页`}（跟着右边「改到哪」）。加上以后拖到任意位置，能复制粘贴、删除。
      </p>
      <div className="flex gap-1">
        <button type="button" className={btn} onClick={onAddText} data-testid="studio-tpl-add-text">
          <Type className="size-3.5" /> 新增文字
        </button>
        <button type="button" className={btn} onClick={onAddImage} data-testid="studio-tpl-add-image">
          <ImagePlus className="size-3.5" /> 新增图片
        </button>
      </div>
      <button type="button" className={cn(btn, 'mt-1 w-full flex-none')} onClick={onEditCopy} title="选中了一段新增的文字：改它；没选中：在菜的下面新加一段文案" data-testid="studio-tpl-edit-copy">
        <PencilLine className="size-3.5" /> 编辑文案
      </button>
      {nodes.length > 0 && (
        <div className="mt-1.5 space-y-0.5" data-testid="studio-tpl-node-list">
          {nodes.map((n) => (
            <button
              key={n.id}
              type="button"
              className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12.5px]', selection.includes(n.id) ? 'bg-pine-tint text-pine' : 'text-ink-2 hover:bg-paper-2')}
              onClick={() => onSelect([n.id])}
              data-testid={`studio-tpl-node-item-${n.id}`}
            >
              <span className="w-9 shrink-0 text-[12px] text-ink-3">{PAGE_NODE_LABELS[n.type]}</span>
              <span className={cn('min-w-0 flex-1 truncate', n.hidden && 'line-through opacity-60')}>{nodeLabel(n, EMENU_SURFACE)}</span>
              <span className="shrink-0 text-[12px] text-ink-3">{n.onLayout ? '整种版式' : '这一页'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

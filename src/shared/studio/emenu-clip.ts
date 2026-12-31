// 「版式」里的复制粘贴（店主 2026-12-15《工作台优化需求》第 1 条「模块复制粘贴快捷键」，docs/EMENU_STUDIO_1215.md 第 2 节）。
// 卡片模板里的块是登记好的（几道菜、每道菜的照片、菜名价格……），不能凭空多出一块：粘贴是把复制的那一块（那个元素）的样子
// 套到目标上——「模块搬运复用」：把一道菜那一组排好的样子搬到另一道菜、另一页、另一种版式上。
//
//   · 复制（Ctrl / ⌘ + C）：选中的（连同加选的）每一项记下这一处看到的改动与两档的位置大小；
//   · 粘贴（Ctrl / ⌘ + V）：选中了目标就贴到选中的（复制了一项、选了几项：每一项都贴；复制几项：按先后一一对上），
//     没选中就贴到这里同一编号的块（换一页、换一种版式贴：照原样搬过来）；
//   · 整块贴整块（同一类：照片贴照片、菜名价格贴菜名价格）：两档的位置、大小、里面各元素的样子、固定高、照片的裁切都照复制的；
//     贴到别的编号上时位置照目标原来的（复制了一组：整组按第一个目标原来的位置摆，几块之间的相对位置不变）；藏没藏、锁定、层级照目标原来的；
//   · 元素贴元素：同一个元素（菜名贴菜名）连位置一起照复制的；不同的元素只贴字的样子（字号、行高、字重、字距、对齐、颜色），位置不动；
//   · 锁定了的目标不贴；类不对、这里没有的跳过，说明给回去。

import type { StudioDoc, StudioPartOverride, StudioPartPatch, StudioSlotOverride } from './format';
import {
  cleanOverride,
  findSlotDef,
  resolveSlot,
  scalableSize,
  slotRatio,
  slotResizable,
  slotScalable,
  slotSpot,
  spotEdit,
  type EmenuSlotDef,
  type EmenuSlotKind,
  type EmenuSlotMode,
  type EmenuSlotSpot,
} from './emenu-templates';
import { editSlot, effectiveOverride, findPartDef, type EmenuScope } from './emenu-edit';

const MODES = ['design', 'big'] as const;
const r1 = (v: number) => Math.round(v * 10) / 10;
/** 元素只贴字的样子时贴哪几项 */
const STYLE_FIELDS = ['size', 'lh', 'weight', 'ls', 'align', 'color'] as const;

/** 复制下来的一项 */
export interface TplClipItem {
  slot: string;
  /** 元素（菜名、价格……）；整块是 null */
  part: string | null;
  kind: EmenuSlotKind;
  /** 这一块在复制的地方看到的改动 */
  o: StudioSlotOverride;
  /** 这一块在两档里的位置大小 */
  spots: Record<EmenuSlotMode, EmenuSlotSpot>;
}

export interface TplClip {
  /** 从哪种版式复制的（基础版式或顶栏） */
  layout: string;
  items: TplClipItem[];
}

export interface TplPasteResult {
  doc: StudioDoc;
  /** 贴上了的（「块」或「块/元素」） */
  pasted: string[];
  /** 没贴的与原因 */
  skipped: Array<{ id: string; why: string }>;
  /**
   * 贴了也没有变化的（目标已经是复制的那个样子——多半是复制完没换目标就贴，贴回了它自己；2026-12-19《工作台优化需求》第 6 条：
   * 原来这种也算「贴上了」，画布上什么都没变，看起来就是粘贴没反应）
   */
  same: string[];
}

const split = (id: string): { slot: string; part: string | null } => {
  const i = id.indexOf('/');
  return i < 0 ? { slot: id, part: null } : { slot: id.slice(0, i), part: id.slice(i + 1) };
};
const join = (slot: string, part: string | null) => (part ? `${slot}/${part}` : slot);

/**
 * 一块叠上改动以后看到的样子（位置大小、开关、层级、裁切、间距、里面各元素），写成一串好比较：键的先后不算，
 * 空的元素改动、关着的开关、等于登记值的位置都不算（存法不一样、画出来一样的算一样）
 */
function lookOf(def: EmenuSlotDef, o: StudioSlotOverride | undefined): string {
  const norm = (v: unknown): unknown =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .filter(([, x]) => x !== undefined)
            .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
            .map(([k, x]) => [k, norm(x)]),
        )
      : v;
  const { def: _def, parts, ...rest } = resolveSlot(def, o);
  return JSON.stringify(norm({ ...rest, parts: cleanOverride({ parts: parts ?? {} }).parts ?? {} }));
}

/** 复制：picks 是选中的各项（「块」或「块/元素」，先选中的在前） */
export function copyPicks(doc: StudioDoc, scope: EmenuScope, picks: readonly string[]): TplClip | null {
  const items: TplClipItem[] = [];
  const seen = new Set<string>();
  for (const id of picks) {
    if (seen.has(id)) continue;
    seen.add(id);
    const { slot, part } = split(id);
    const def = findSlotDef(scope.layout, slot);
    if (!def || (part && !findPartDef(def, part))) continue;
    const o = structuredClone(effectiveOverride(doc, scope, slot) ?? {});
    const s = resolveSlot(def, o);
    items.push({ slot, part, kind: def.kind, o, spots: { design: slotSpot(s, 'design'), big: slotSpot(s, 'big') } });
  }
  return items.length ? { layout: scope.layout, items } : null;
}

/** 复制的一项与贴到哪：复制一项贴到选中的每一项；几项按先后一一对上；没选中贴到同一编号 */
function pairsOf(clip: TplClip, targets: readonly string[]): Array<[TplClipItem, string]> {
  if (!targets.length) return clip.items.map((it) => [it, join(it.slot, it.part)]);
  if (clip.items.length === 1) return targets.map((t) => [clip.items[0]!, t]);
  return clip.items.slice(0, targets.length).map((it, i) => [it, targets[i]!]);
}

type Shift = Record<EmenuSlotMode, { dx: number; dv: number }>;
const NO_SHIFT: Shift = { design: { dx: 0, dv: 0 }, big: { dx: 0, dv: 0 } };

/** 整组挪多少：第一块贴到别的编号上时，整组按它原来的位置摆；同一编号照原样 */
function shiftOf(doc: StudioDoc, scope: EmenuScope, pairs: Array<[TplClipItem, string]>): Shift {
  const first = pairs.find(([it]) => !it.part);
  if (!first) return NO_SHIFT;
  const [it] = first;
  const t = split(first[1]).slot;
  if (t === it.slot) return NO_SHIFT;
  const def = findSlotDef(scope.layout, t);
  if (!def || def.kind !== it.kind) return NO_SHIFT;
  const cur = resolveSlot(def, effectiveOverride(doc, scope, t));
  const out = { design: { dx: 0, dv: 0 }, big: { dx: 0, dv: 0 } };
  for (const m of MODES) {
    const to = slotSpot(cur, m);
    const from = it.spots[m];
    out[m].dx = to.x - from.x;
    if (from.bottom !== undefined) out[m].dv = to.bottom !== undefined ? to.bottom - from.bottom : 0;
    else out[m].dv = to.bottom === undefined ? to.y - from.y : 0;
  }
  return out;
}

/**
 * 整块贴到 def 这一块上：位置（挪过 shift）、大小、里面的元素、固定高、照片裁切照复制的；藏、锁、层级照目标原来的。
 * 贴到别的编号上、复制的按上沿放而目标按下沿往上长（或反过来）时，上下的位置照目标原来的（2026-12-19《工作台优化需求》第 6 条，
 * 自测时查出来的）：原来把复制的 y 原样写上去，「两菜 · 错落」里第 1 道的文字贴到第 2 道，放大一档第 2 道的文字就掉到照片上面去了
 */
function pasteBlock(def: EmenuSlotDef, cur: StudioSlotOverride, it: TplClipItem, shift: Shift): StudioSlotOverride {
  const other = it.slot !== def.key;
  const was = resolveSlot(def, cur);
  let next: StudioSlotOverride = {};
  if (cur.hidden !== undefined) next.hidden = cur.hidden;
  if (cur.locked !== undefined) next.locked = cur.locked;
  if (cur.z !== undefined) next.z = cur.z;
  const parts: Record<string, StudioPartOverride> = {};
  for (const [k, p] of Object.entries(it.o.parts ?? {})) {
    if (!findPartDef(def, k)) continue;
    const c: StudioPartOverride = structuredClone(p);
    delete c.locked;
    const was = cur.parts?.[k]?.locked;
    if (was !== undefined) c.locked = was;
    parts[k] = c;
  }
  // 目标里锁定了的元素：复制的那一块没改它时也留着锁
  for (const [k, p] of Object.entries(cur.parts ?? {})) if (p.locked && !parts[k]) parts[k] = { locked: true };
  if (Object.keys(parts).length) next.parts = parts;
  if (it.o.fixedH !== undefined) next.fixedH = it.o.fixedH;
  if (it.o.focus) next.focus = { ...it.o.focus };
  if (it.o.zoom !== undefined) next.zoom = it.o.zoom;
  // 段间距（2026-12-19）是样子的一部分：照复制的
  if (it.o.pgap !== undefined) next.pgap = it.o.pgap;
  const can = slotResizable(def);
  const ratio = slotRatio(def);
  for (const m of MODES) {
    const s = it.spots[m];
    const to = slotSpot(was, m);
    const want: Partial<EmenuSlotSpot> = { x: r1(s.x + shift[m].dx) };
    if (other && (s.bottom !== undefined) !== (to.bottom !== undefined)) {
      if (to.bottom !== undefined) want.bottom = to.bottom;
      else want.y = to.y;
    } else if (s.bottom !== undefined) want.bottom = r1(s.bottom + shift[m].dv);
    else want.y = r1(s.y + shift[m].dv);
    if (ratio !== null) {
      const z = slotScalable(def) ? scalableSize(def, m, s.h) : { w: r1(s.h * ratio), h: r1(s.h) };
      want.w = z.w;
      want.h = z.h;
    } else {
      if (can.w) want.w = r1(s.w);
      if (can.h || (def.kind === 'text' && next.fixedH)) want.h = r1(s.h);
    }
    next = spotEdit(def, next, m, want);
    const gap = it.o[m]?.gap;
    if (gap !== undefined) next = { ...next, [m]: { ...next[m], gap } };
  }
  return next;
}

/** 元素贴到 key 这个元素上：同一个元素连位置一起照复制的，不同的只贴字的样子；藏、锁照目标原来的 */
function pastePart(cur: StudioSlotOverride, key: string, it: TplClipItem): StudioSlotOverride {
  const src = it.o.parts?.[it.part!] ?? {};
  const was = cur.parts?.[key] ?? {};
  const same = key === it.part;
  const next: StudioPartOverride = {};
  for (const m of MODES) {
    let patch: StudioPartPatch | undefined;
    if (same) patch = src[m] ? { ...src[m] } : undefined;
    else {
      patch = {};
      for (const f of ['dx', 'dy', 'w', 'h'] as const) if (was[m]?.[f] !== undefined) patch[f] = was[m]![f] as never;
      for (const f of STYLE_FIELDS) if (src[m]?.[f] !== undefined) patch[f] = src[m]![f] as never;
    }
    if (patch && Object.keys(patch).length) next[m] = patch;
  }
  const fixedH = same ? src.fixedH : was.fixedH;
  if (fixedH !== undefined) next.fixedH = fixedH;
  const anchor = same ? src.anchor : was.anchor;
  if (anchor !== undefined) next.anchor = anchor;
  if (was.hidden !== undefined) next.hidden = was.hidden;
  if (was.locked !== undefined) next.locked = was.locked;
  const parts = { ...cur.parts };
  if (Object.keys(next).length) parts[key] = next;
  else delete parts[key];
  const out: StudioSlotOverride = { ...cur, parts };
  if (!Object.keys(parts).length) delete out.parts;
  return out;
}

/**
 * 粘贴：targets 是选中的各项（「块」或「块/元素」；空的：贴到同一编号）。
 * 两档都照复制的贴（复制的就是两档的样子）；改到哪照 scope（这一页 / 整种版式 / 新增的一种）
 */
export function pastePicks(doc: StudioDoc, scope: EmenuScope, clip: TplClip, targets: readonly string[]): TplPasteResult {
  const pairs = pairsOf(clip, targets);
  // 复制了一项贴到几处：每一处各按自己原来的位置；复制了一组：整组按第一个目标摆
  const group = clip.items.length > 1 ? shiftOf(doc, scope, pairs) : null;
  const pasted: string[] = [];
  const skipped: TplPasteResult['skipped'] = [];
  const same: string[] = [];
  let out = doc;
  /** 贴一块：看到的样子真变了才算贴上了，没变的记到 same、版面不动 */
  const apply = (slot: string, id: string, fn: (o: StudioSlotOverride) => StudioSlotOverride) => {
    const def = findSlotDef(scope.layout, slot)!;
    const next = editSlot(out, scope, slot, fn);
    if (lookOf(def, effectiveOverride(out, scope, slot)) === lookOf(def, effectiveOverride(next, scope, slot))) same.push(id);
    else {
      out = next;
      pasted.push(id);
    }
  };
  for (const [it, t] of pairs) {
    const { slot, part } = split(t);
    const def = findSlotDef(scope.layout, slot);
    if (!def) {
      skipped.push({ id: t, why: '这里没有这一块' });
      continue;
    }
    const cur = effectiveOverride(out, scope, slot) ?? {};
    if (cur.locked) {
      skipped.push({ id: t, why: '锁定了' });
      continue;
    }
    if (it.part) {
      // 选中的是整块：贴到它里面的同一个元素
      const key = part ?? it.part;
      if (!findPartDef(def, key) || def.kind !== it.kind) {
        skipped.push({ id: join(slot, key), why: '里面没有这个元素' });
        continue;
      }
      if (cur.parts?.[key]?.locked) {
        skipped.push({ id: join(slot, key), why: '锁定了' });
        continue;
      }
      apply(slot, join(slot, key), (o) => pastePart(o, key, it));
    } else {
      if (def.kind !== it.kind) {
        skipped.push({ id: slot, why: '不是同一类（照片贴照片、文字贴文字）' });
        continue;
      }
      const shift = group ?? shiftOf(doc, scope, [[it, slot]]);
      apply(slot, slot, (o) => pasteBlock(def, o, it, shift));
    }
  }
  return { doc: out, pasted, skipped, same };
}

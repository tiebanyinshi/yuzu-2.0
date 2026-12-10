// 工作台元素自由编辑（8.4.x，品牌部《工作台元素自由编辑需求》，docs/STUDIO_FREE_EDIT.md、PENDING_DECISIONS.md FE1–FE9）：
// 版式里一块拆成几个元素（菜名、英文名、介绍、货币符号、价格、单位、加号……）各自改；改动默认只落在当前这一页（单页覆盖），
// 也可以「应用到同版式的所有页」；改一档时按比例同步到另一档（两档联动）。这里是纯函数：平板、编辑器、服务端核对都用。
//
// 版面里怎么存：
//   · templates[版式][块]：整种版式的改动（8.1.2 起就有）；
//   · pages[分类编号-第几页] = { layout, slots: {块: 改动} }：单独改过的一页，只存与版式不一样的，按「改完以后的值」存（不存差多少）；
//   · 一块的改动里 parts[元素] = { design, big, hidden, locked, fixedH }：元素在两档里各自的改动，放大一档没写的项跟着原样一档。

import type { StudioDoc, StudioPageOverride, StudioPartOverride, StudioPartPatch, StudioSlotOverride } from './format';
import {
  cleanOverride,
  EMENU_ALL_TEMPLATES,
  EMENU_HEADER_LAYOUT,
  findSlotDef,
  resolveSlot,
  scalableSize,
  slotScalable,
  slotSpot,
  spotEdit,
  writeTemplateSlot,
  type EmenuSlotDef,
  type EmenuSlotKind,
  type EmenuSlotMode,
  type EmenuSlotSpot,
  type ResolvedSlot,
} from './emenu-templates';

// ───────────────────────── 元素的登记 ─────────────────────────

/**
 * 一块里面的一个元素。text：有字号、行高、字重、字距、对齐、颜色；move：能单独挪（挪它不推动旁边的）；
 * hide：能藏（菜名、价格、加号藏不掉：客人要看得到价、点得到）；width：能改宽（换行的宽度），也能「固定高」
 */
export interface EmenuPartDef {
  key: string;
  label: string;
  text: boolean;
  move: boolean;
  hide: boolean;
  width: boolean;
}

const part = (key: string, label: string, o: Partial<Omit<EmenuPartDef, 'key' | 'label'>> = {}): EmenuPartDef => ({ key, label, text: true, move: true, hide: false, width: false, ...o });
const DISH_PARTS: readonly EmenuPartDef[] = [
  part('name', '菜名', { width: true }),
  part('en', '英文名', { hide: true, width: true }),
  part('desc', '介绍', { hide: true, width: true }),
  part('cur', '货币符号', { hide: true }),
  part('price', '价格'),
  part('unit', '单位', { hide: true }),
  part('plus', '加号', { text: false }),
];

/** 每种块里有哪些元素（照片、字标、图标没有：整块就是一个元素） */
export const EMENU_PARTS: Partial<Record<EmenuSlotKind, readonly EmenuPartDef[]>> = {
  text: DISH_PARTS,
  // 文字陈列的一行：介绍换成属性行（辣度、过敏原这一类）
  row: [...DISH_PARTS.slice(0, 2), part('attrs', '属性', { hide: true, width: true }), ...DISH_PARTS.slice(3)],
  // 只有一段字的块：字的样子在这里改，位置跟着整块（挪整块）
  coverTitle: [part('main', '大标题', { move: false }), part('sub', '副标题', { move: false, hide: true })],
  title: [part('zh', '中文', { move: false }), part('en', '英文', { move: false, hide: true })],
  intro: [part('text', '介绍', { move: false })],
  cats: [part('main', '分类名', { move: false }), part('sub', '分类副名', { move: false, hide: true })],
  tag: [part('text', '手牌字', { move: false })],
};

export const partDefs = (def: EmenuSlotDef): readonly EmenuPartDef[] => EMENU_PARTS[def.kind] ?? [];
export const findPartDef = (def: EmenuSlotDef, key: string): EmenuPartDef | undefined => partDefs(def).find((p) => p.key === key);

/** 一个元素在一档里的改动（放大一档没写的项跟着原样一档）；藏、锁、固定高两档一起。没改过给 undefined */
export interface ResolvedPart extends StudioPartPatch {
  hidden?: boolean;
  locked?: boolean;
  fixedH?: boolean;
}
export function partOf(s: Pick<ResolvedSlot, 'parts'> | null | undefined, key: string, big: boolean): ResolvedPart | undefined {
  const o = s?.parts?.[key];
  if (!o) return undefined;
  return { ...o.design, ...(big ? o.big : {}), hidden: o.hidden, locked: o.locked, fixedH: o.fixedH };
}

// ───────────────────────── 单页覆盖 ─────────────────────────

/** 改到哪：一种版式（page 为空：用这种版式的每一页）或其中一页；顶栏每一页都一样，只按版式改 */
export interface EmenuScope {
  layout: string;
  page?: string | null;
}

/** 一页的编号：分类编号-第几页（从 0 起） */
export const pageKeyOf = (categoryId: number, pageNo: number): string => `${categoryId}-${pageNo}`;

/** 这一页单独改过的那几块（那一页后来换了版式就不算） */
export function pageSlots(pages: StudioDoc['pages'] | null | undefined, pageKey: string | null | undefined, layout: string): Record<string, StudioSlotOverride> | undefined {
  if (!pageKey) return undefined;
  const p = pages?.[pageKey];
  return p && p.layout === layout ? p.slots : undefined;
}

function mergePart(t: StudioPartOverride | undefined, p: StudioPartOverride | undefined): StudioPartOverride | undefined {
  if (!p) return t;
  if (!t) return p;
  const out: StudioPartOverride = { ...t };
  for (const mode of ['design', 'big'] as const) if (p[mode]) out[mode] = { ...t[mode], ...p[mode] };
  for (const f of ['hidden', 'locked', 'fixedH'] as const) if (p[f] !== undefined) out[f] = p[f];
  return out;
}

/** 版式的改动 t 上再叠一页的改动 p（p 里写了的项盖住 t 的；放大一档里写了上沿的去掉下沿，反过来也一样） */
export function mergeOverride(t: StudioSlotOverride | undefined, p: StudioSlotOverride | undefined): StudioSlotOverride | undefined {
  if (!p) return t;
  if (!t) return p;
  const out: StudioSlotOverride = { ...t };
  if (p.design) out.design = { ...t.design, ...p.design };
  if (p.big) {
    const big = { ...t.big };
    if (p.big.y !== undefined) delete big.bottom;
    if (p.big.bottom !== undefined) delete big.y;
    out.big = { ...big, ...p.big };
  }
  for (const f of ['hidden', 'locked', 'fixedH', 'z', 'focus', 'zoom'] as const) if (p[f] !== undefined) (out as Record<string, unknown>)[f] = p[f];
  if (p.parts) {
    const parts: Record<string, StudioPartOverride> = { ...t.parts };
    for (const [k, v] of Object.entries(p.parts)) parts[k] = mergePart(parts[k], v)!;
    out.parts = parts;
  }
  return out;
}

/** 一块在这个范围里看到的改动（单页的叠在版式的上面） */
export function effectiveOverride(doc: Pick<StudioDoc, 'templates' | 'pages'>, scope: EmenuScope, key: string): StudioSlotOverride | undefined {
  const t = doc.templates?.[scope.layout]?.[key];
  if (!scope.page || scope.layout === EMENU_HEADER_LAYOUT) return t;
  return mergeOverride(t, pageSlots(doc.pages, scope.page, scope.layout)?.[key]);
}

const eq = (a: number | undefined, b: number | undefined) => (a === undefined || b === undefined ? a === b : Math.abs(a - b) < 1e-6);
const PART_FIELDS = ['dx', 'dy', 'w', 'h', 'size', 'lh', 'weight', 'ls', 'align', 'color'] as const;

/**
 * 一页改完以后（next，已经叠上了版式的 t）要单独存的：位置按改完以后的值，与版式里看到的一样的不存；
 * 开关、层级、裁切与版式不一样的存明确的值（「关」也存，盖住版式里开着的）
 */
function diffOverride(layout: string, def: EmenuSlotDef, t: StudioSlotOverride | undefined, next: StudioSlotOverride): StudioSlotOverride {
  const out: StudioSlotOverride = {};
  const rt = resolveSlot(def, t);
  const rn = resolveSlot(def, next);
  const dt = slotSpot(rt, 'design');
  const dn = slotSpot(rn, 'design');
  const design: NonNullable<StudioSlotOverride['design']> = {};
  for (const f of ['x', 'y', 'w', 'h'] as const) if (!eq(dn[f], dt[f])) design[f] = dn[f];
  const bt = slotSpot(rt, 'big');
  const bn = slotSpot(rn, 'big');
  // 放大一档的一项「跟着原样一档」：版式里没登记、也没改过
  const follows = (r: ResolvedSlot, f: 'x' | 'y' | 'w' | 'h') => !r.big || (r.big[f] === undefined && (f !== 'y' || r.big.bottom === undefined));
  const big: NonNullable<StudioSlotOverride['big']> = {};
  for (const f of ['x', 'w', 'h'] as const) {
    if (follows(rn, f) && follows(rt, f)) continue;
    if (!eq(bn[f], bt[f]) || follows(rn, f) !== follows(rt, f)) big[f] = bn[f];
  }
  if (bn.bottom !== undefined) {
    if (!eq(bt.bottom, bn.bottom)) big.bottom = bn.bottom;
  } else if (!(follows(rn, 'y') && follows(rt, 'y')) && (bt.bottom !== undefined || !eq(bt.y, bn.y) || follows(rn, 'y') !== follows(rt, 'y'))) big.y = bn.y;
  for (const [mode, patch] of [
    ['design', design],
    ['big', big],
  ] as const)
    if (next[mode]?.gap !== undefined && !eq(next[mode]!.gap, t?.[mode]?.gap)) patch.gap = next[mode]!.gap;
  if (Object.keys(design).length) out.design = design;
  if (Object.keys(big).length) out.big = big;
  for (const f of ['hidden', 'locked', 'fixedH'] as const) if (!!next[f] !== !!t?.[f]) out[f] = !!next[f];
  if (next.z !== t?.z) out.z = next.z ?? (EMENU_ALL_TEMPLATES[layout]?.slots.indexOf(def) ?? 0) + 1;
  if (!eq(next.focus?.x, t?.focus?.x) || !eq(next.focus?.y, t?.focus?.y)) out.focus = next.focus ?? { x: 50, y: 50 };
  if (!eq(next.zoom ?? 1, t?.zoom ?? 1)) out.zoom = next.zoom ?? 1;
  const parts: Record<string, StudioPartOverride> = {};
  for (const k of new Set([...Object.keys(t?.parts ?? {}), ...Object.keys(next.parts ?? {})])) {
    const tp = t?.parts?.[k];
    const np = next.parts?.[k];
    const c: StudioPartOverride = {};
    for (const mode of ['design', 'big'] as const) {
      const patch: Record<string, unknown> = {};
      for (const f of PART_FIELDS) {
        const nv = np?.[mode]?.[f];
        const tv = tp?.[mode]?.[f];
        if (nv === tv) continue;
        // 版式里放大一档单独写了、这一页改成跟着原样一档：存原样一档的值
        const v = nv ?? (mode === 'big' ? np?.design?.[f] : undefined);
        if (v !== undefined && v !== tv) patch[f] = v;
      }
      if (Object.keys(patch).length) c[mode] = patch as StudioPartPatch;
    }
    for (const f of ['hidden', 'locked', 'fixedH'] as const) if (!!np?.[f] !== !!tp?.[f]) c[f] = !!np?.[f];
    if (Object.keys(c).length) parts[k] = c;
  }
  if (Object.keys(parts).length) out.parts = parts;
  return out;
}

/** 把一页里一块的改动写回版面（空了的块、页都去掉；那一页原来记着别的版式的改动整页换掉） */
function writePageSlot(doc: StudioDoc, pageKey: string, layout: string, key: string, o: StudioSlotOverride): StudioDoc {
  const clean = cleanOverride(o, true);
  const all: Record<string, StudioPageOverride> = { ...doc.pages };
  const cur = all[pageKey];
  const slots = { ...(cur && cur.layout === layout ? cur.slots : {}) };
  if (Object.keys(clean).length) slots[key] = clean;
  else delete slots[key];
  if (Object.keys(slots).length) all[pageKey] = { layout, slots };
  else delete all[pageKey];
  const next: StudioDoc = { ...doc, pages: all };
  if (!Object.keys(all).length) delete next.pages;
  return next;
}

/** 改一块：fn 拿到这个范围里看到的改动、给回改完的；单独改一页时只存与版式不一样的 */
export function editSlot(doc: StudioDoc, scope: EmenuScope, key: string, fn: (o: StudioSlotOverride) => StudioSlotOverride): StudioDoc {
  const def = findSlotDef(scope.layout, key);
  if (!def) return doc;
  const t = doc.templates?.[scope.layout]?.[key];
  if (!scope.page || scope.layout === EMENU_HEADER_LAYOUT) return writeTemplateSlot(doc, scope.layout, key, fn(structuredClone(t ?? {})));
  const next = fn(structuredClone(effectiveOverride(doc, scope, key) ?? {}));
  return writePageSlot(doc, scope.page, scope.layout, key, diffOverride(scope.layout, def, t, next));
}

/** 一块恢复默认：单独改的一页回到版式的样子；整种版式回到设计稿 */
export function resetSlotIn(doc: StudioDoc, scope: EmenuScope, key: string): StudioDoc {
  if (!scope.page || scope.layout === EMENU_HEADER_LAYOUT) return writeTemplateSlot(doc, scope.layout, key, {});
  return writePageSlot(doc, scope.page, scope.layout, key, {});
}

/** 整页恢复默认：这一页单独改的都去掉（回到版式的样子） */
export function resetPage(doc: StudioDoc, pageKey: string): StudioDoc {
  if (!doc.pages?.[pageKey]) return doc;
  const all = { ...doc.pages };
  delete all[pageKey];
  const next: StudioDoc = { ...doc, pages: all };
  if (!Object.keys(all).length) delete next.pages;
  return next;
}

/** 单独改过、用着这种版式的页 */
export const pagesChangedIn = (doc: Pick<StudioDoc, 'pages'>, layout: string): string[] =>
  Object.entries(doc.pages ?? {})
    .filter(([, p]) => p.layout === layout)
    .map(([k]) => k);

/**
 * 「应用到同版式的所有页」：这一页看到的样子写进版式（用这种版式的每一页都变成这样），
 * 这一页与同版式别的页单独改的都去掉（它们也变成这一页的样子）
 */
export function applyPageToLayout(doc: StudioDoc, pageKey: string): StudioDoc {
  const layer = doc.pages?.[pageKey];
  if (!layer) return doc;
  const layout = layer.layout;
  let next = doc;
  for (const key of Object.keys(layer.slots)) {
    const merged = effectiveOverride(doc, { layout, page: pageKey }, key);
    next = writeTemplateSlot(next, layout, key, merged ?? {});
  }
  for (const k of pagesChangedIn(next, layout)) next = resetPage(next, k);
  return next;
}

// ───────────────────────── 两档联动 ─────────────────────────

const round1 = (v: number) => Math.round(v * 10) / 10;

/** 放大一档的这一项跟着原样一档（版式没登记、也没单独改过） */
function bigFollows(s: ResolvedSlot, f: 'x' | 'y' | 'w' | 'h'): boolean {
  return !s.big || (s.big[f] === undefined && (f !== 'y' || s.big.bottom === undefined));
}

/**
 * 一块在一档里挪到 / 改成 next（两档联动，需求五）：sync 时另一档按比例跟着——位置挪多少另一档挪多少，
 * 宽高按两档的宽高比换算（放大一档里本来就跟着原样一档的项不再动一次）。不同步时另一档原样不动：
 * 改原样一档、放大一档里跟着它的项先定在原来的值上
 */
export function syncedSpotEdit(def: EmenuSlotDef, o: StudioSlotOverride, mode: EmenuSlotMode, next: Partial<EmenuSlotSpot>, sync: boolean): StudioSlotOverride {
  const before = resolveSlot(def, o);
  const a0 = slotSpot(before, mode);
  const other: EmenuSlotMode = mode === 'design' ? 'big' : 'design';
  const b0 = slotSpot(before, other);
  let out = spotEdit(def, o, mode, next);
  const patch: Partial<EmenuSlotSpot> = {};
  const vertical = next.y !== undefined ? next.y - a0.y : next.bottom !== undefined && a0.bottom !== undefined ? next.bottom - a0.bottom : undefined;
  if (sync) {
    const skip = (f: 'x' | 'y' | 'w' | 'h') => mode === 'design' && bigFollows(before, f);
    if (next.x !== undefined && !skip('x')) patch.x = round1(b0.x + (next.x - a0.x));
    if (vertical !== undefined && !skip('y')) {
      if (b0.bottom !== undefined) patch.bottom = round1(b0.bottom + vertical);
      else patch.y = round1(b0.y + vertical);
    }
    if (next.w !== undefined && !skip('w') && a0.w > 0) patch.w = round1(b0.w + (next.w - a0.w) * (b0.w / a0.w));
    if (next.h !== undefined && !skip('h') && a0.h > 0) patch.h = round1(b0.h + (next.h - a0.h) * (b0.h / a0.h));
  } else if (mode === 'design') {
    if (next.x !== undefined && bigFollows(before, 'x')) patch.x = b0.x;
    if (vertical !== undefined && bigFollows(before, 'y')) patch.y = b0.y;
    if (next.w !== undefined && bigFollows(before, 'w')) patch.w = b0.w;
    if (next.h !== undefined && bigFollows(before, 'h')) patch.h = b0.h;
  }
  // 整块等比缩放的块（行、竖排小标题、封面大标题）：另一档跟着换算以后照样按比例、夹在一半到两倍半（不越线）
  if (slotScalable(def) && (patch.w !== undefined || patch.h !== undefined)) Object.assign(patch, scalableSize(def, other, patch.h ?? (b0.h * (patch.w ?? b0.w)) / b0.w));
  if (Object.keys(patch).length) out = spotEdit(def, out, other, patch);
  return out;
}

/** 顶栏分类页签的间距（一档）；sync 时另一档按分类那一块两档的宽换算 */
export function syncedGapEdit(def: EmenuSlotDef, o: StudioSlotOverride, mode: EmenuSlotMode, gap: number | null, sync: boolean): StudioSlotOverride {
  const out = structuredClone(o);
  const set = (m: EmenuSlotMode, v: number | null) => {
    const p = { ...out[m] };
    if (v === null) delete p.gap;
    else p.gap = round1(v);
    out[m] = p;
  };
  set(mode, gap);
  if (sync) {
    const other: EmenuSlotMode = mode === 'design' ? 'big' : 'design';
    const s = resolveSlot(def, o);
    const k = slotSpot(s, other).w / Math.max(1, slotSpot(s, mode).w);
    set(other, gap === null ? null : gap * k);
  }
  return out;
}

type PartValue = StudioPartPatch[keyof StudioPartPatch];

/**
 * 改一个元素的样子（字号、行高、字重、字距、对齐、颜色、宽高）。两档写的是块里面的像素（放大一档整块放大），
 * 所以同步时两档用同一个数（平板上看到的正好按比例）：写原样一档、去掉放大一档单独的。
 * 不同步：只改这一档；改原样一档时放大一档没单独写的项先定在原来的值（pin：编辑器量到的现在的值）
 */
export function partEdit(
  o: StudioSlotOverride,
  key: string,
  mode: EmenuSlotMode,
  patch: Partial<Record<Exclude<keyof StudioPartPatch, 'dx' | 'dy'>, PartValue | null>>,
  opts: { sync: boolean; pin?: StudioPartPatch },
): StudioSlotOverride {
  const out = structuredClone(o);
  const p: StudioPartOverride = { ...out.parts?.[key] };
  const design: Record<string, unknown> = { ...p.design };
  const big: Record<string, unknown> = { ...p.big };
  for (const [f, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (opts.sync) {
      if (v === null) delete design[f];
      else design[f] = v;
      delete big[f];
    } else if (mode === 'design') {
      const pin = design[f] ?? opts.pin?.[f as keyof StudioPartPatch];
      if (big[f] === undefined && pin !== undefined) big[f] = pin;
      if (v === null) delete design[f];
      else design[f] = v;
    } else if (v === null) delete big[f];
    else big[f] = v;
    if (big[f] !== undefined && big[f] === design[f]) delete big[f];
  }
  p.design = design as StudioPartPatch;
  p.big = big as StudioPartPatch;
  out.parts = { ...out.parts, [key]: p };
  return out;
}

/** 挪一个元素 ddx、ddy（块里面的像素）：同步时两档一起挪这么多；不同步只挪这一档 */
export function partMove(o: StudioSlotOverride, key: string, mode: EmenuSlotMode, ddx: number, ddy: number, sync: boolean): StudioSlotOverride {
  const out = structuredClone(o);
  const p: StudioPartOverride = { ...out.parts?.[key] };
  const design = { ...p.design };
  const big = { ...p.big };
  for (const [f, d] of [
    ['dx', ddx],
    ['dy', ddy],
  ] as const) {
    if (!d) continue;
    const dv = design[f] ?? 0;
    if (sync) {
      design[f] = round1(dv + d);
      if (big[f] !== undefined) big[f] = round1(big[f]! + d);
    } else if (mode === 'design') {
      if (big[f] === undefined) big[f] = dv;
      design[f] = round1(dv + d);
    } else big[f] = round1((big[f] ?? dv) + d);
    if (design[f] === 0) delete design[f];
    if (big[f] !== undefined && big[f] === (design[f] ?? 0)) delete big[f];
  }
  p.design = design;
  p.big = big;
  out.parts = { ...out.parts, [key]: p };
  return out;
}

/** 一个元素的开关（藏、锁、固定高，两档一起） */
export function setPartFlags(o: StudioSlotOverride, key: string, flags: Partial<Pick<StudioPartOverride, 'hidden' | 'locked' | 'fixedH'>>): StudioSlotOverride {
  const out = structuredClone(o);
  out.parts = { ...out.parts, [key]: { ...out.parts?.[key], ...flags } };
  return out;
}

/**
 * 文字块回到「高跟随内容」：固定高关掉（两档一起），两档里写过的高一起去掉——文字块的高只在固定高时能改，
 * 留着的话版面核对不过、草稿存不上（Codex #262 第 1 轮）
 */
export function autoHeight(o: StudioSlotOverride): StudioSlotOverride {
  const out: StudioSlotOverride = { ...structuredClone(o), fixedH: false };
  for (const m of ['design', 'big'] as const) {
    const p = out[m];
    if (p?.h === undefined) continue;
    const rest = { ...p };
    delete rest.h;
    out[m] = rest;
  }
  return out;
}

/** 元素回到「高跟随内容」：固定高关掉，两档里写过的高一起去掉 */
export function autoPartHeight(o: StudioSlotOverride, key: string): StudioSlotOverride {
  return setPartFlags(partEdit(o, key, 'design', { h: null }, { sync: true }), key, { fixedH: false });
}

/** 一个元素恢复默认（这一层里它的改动都去掉） */
export function resetPart(o: StudioSlotOverride, key: string): StudioSlotOverride {
  const out = structuredClone(o);
  if (out.parts) delete out.parts[key];
  return out;
}

// ───────────────────────── 层级 ─────────────────────────

/** 一种版式里各块从下到上的先后：写了层级的按层级，没写的按登记的先后（平板上就是这样叠的） */
export function layerOrder(doc: Pick<StudioDoc, 'templates' | 'pages'>, scope: EmenuScope): string[] {
  const slots = EMENU_ALL_TEMPLATES[scope.layout]?.slots ?? [];
  return slots
    .map((def, i) => ({ key: def.key, z: effectiveOverride(doc, scope, def.key)?.z ?? i + 1, i }))
    .sort((a, b) => a.z - b.z || a.i - b.i)
    .map((x) => x.key);
}

/** 上移、下移、置顶、置底（需求二）：整种版式的各块按新的先后写层级 1、2、3…… */
export function moveSlotLayer(doc: StudioDoc, scope: EmenuScope, key: string, dir: 'up' | 'down' | 'top' | 'bottom'): StudioDoc {
  const order = layerOrder(doc, scope);
  const i = order.indexOf(key);
  if (i < 0) return doc;
  const next = [...order];
  next.splice(i, 1);
  const at = dir === 'top' ? next.length : dir === 'bottom' ? 0 : dir === 'up' ? Math.min(next.length, i + 1) : Math.max(0, i - 1);
  next.splice(at, 0, key);
  if (next.every((k, j) => k === order[j])) return doc;
  let out = doc;
  next.forEach((k, j) => {
    out = editSlot(out, scope, k, (o) => ({ ...o, z: j + 1 }));
  });
  return out;
}

/** 平板上每一块的 z-index：版式里有块写了层级时每一块都给（没写的按登记的先后），都没写时不给（与以前一样按画的先后） */
export function slotZIndex(slots: readonly ResolvedSlot[]): Map<string, number> | null {
  if (!slots.some((s) => s.z !== undefined)) return null;
  return new Map(slots.map((s, i) => [s.def.key, s.z ?? i + 1]));
}

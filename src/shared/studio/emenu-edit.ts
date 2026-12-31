// 工作台元素自由编辑（8.4.x，品牌部《工作台元素自由编辑需求》，docs/STUDIO_FREE_EDIT.md、PENDING_DECISIONS.md FE1–FE9）：
// 版式里一块拆成几个元素（菜名、英文名、介绍、货币符号、价格、单位、加号……）各自改；改动默认只落在当前这一页（单页覆盖），
// 也可以「应用到同版式的所有页」；改一档时按比例同步到另一档（两档联动）。这里是纯函数：平板、编辑器、服务端核对都用。
//
// 版面里怎么存：
//   · templates[版式][块]：整种版式的改动（8.1.2 起就有）；
//   · pages[分类编号-第几页] = { layout, slots: {块: 改动} }：单独改过的一页，只存与版式不一样的，按「改完以后的值」存（不存差多少）；
//   · 一块的改动里 parts[元素] = { design, big, hidden, locked, fixedH }：元素在两档里各自的改动，放大一档没写的项跟着原样一档。
//   · layouts[编号] = { name, base, slots }：新增的版式（2026-12-15《工作台优化需求》第 4 条，docs/EMENU_STUDIO_1215.md 第 5 节）——
//     在 base 这一种上改出来的另一种；用它的页在 pages[那一页].variant 里记，那一页的「版式那一层」换成它的 slots（不再叠 templates[base]）。

import { EMENU_LAYOUTS, isStdLayout, parseVariantLayout, variantLayoutKey } from '../emenu';
import type { StudioCustomLayout, StudioDoc, StudioPageOverride, StudioPartOverride, StudioPartPatch, StudioPlusAnchor, StudioSlotOverride } from './format';
import { dropLayoutNodes, layoutPinOf } from './emenu-images';
import {
  cleanOverride,
  emenuTemplate,
  EMENU_HEADER_LAYOUT,
  EMENU_PGAP,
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
 * width：能改宽（换行的宽度），也能「固定高」。
 * 每个元素都能删（藏起来，可以恢复）：店主 2026-12-12 转来《品牌部工作台优化需求》第 2 条「任何元素都可以删除」，
 * 菜名、价格、加号也一样（原来 FE7 / WT4 藏不掉；docs/EMENU_STUDIO_1212.md 第 3 节）
 */
export interface EmenuPartDef {
  key: string;
  label: string;
  text: boolean;
  move: boolean;
  width: boolean;
}

const part = (key: string, label: string, o: Partial<Omit<EmenuPartDef, 'key' | 'label'>> = {}): EmenuPartDef => ({ key, label, text: true, move: true, width: false, ...o });
const DISH_PARTS: readonly EmenuPartDef[] = [
  part('name', '菜名', { width: true }),
  part('en', '英文名', { width: true }),
  part('desc', '介绍', { width: true }),
  part('cur', '货币符号'),
  part('price', '价格'),
  part('unit', '单位'),
  part('plus', '加号', { text: false }),
];

/** 每种块里有哪些元素（照片、字标、图标没有：整块就是一个元素） */
export const EMENU_PARTS: Partial<Record<EmenuSlotKind, readonly EmenuPartDef[]>> = {
  text: DISH_PARTS,
  // 文字陈列的一行：介绍换成属性行（辣度、过敏原这一类）
  row: [...DISH_PARTS.slice(0, 2), part('attrs', '属性', { width: true }), ...DISH_PARTS.slice(3)],
  // 只有一段字的块：字的样子在这里改，位置跟着整块（挪整块）
  coverTitle: [part('main', '大标题', { move: false }), part('sub', '副标题', { move: false })],
  title: [part('zh', '中文', { move: false }), part('en', '英文', { move: false })],
  intro: [part('text', '介绍', { move: false })],
  cats: [part('main', '分类名', { move: false }), part('sub', '分类副名', { move: false })],
  tag: [part('text', '手牌字', { move: false })],
};

export const partDefs = (def: EmenuSlotDef): readonly EmenuPartDef[] => EMENU_PARTS[def.kind] ?? [];
export const findPartDef = (def: EmenuSlotDef, key: string): EmenuPartDef | undefined => partDefs(def).find((p) => p.key === key);

/** 一个元素在一档里的改动（放大一档没写的项跟着原样一档）；藏、锁、固定高两档一起。没改过给 undefined */
export interface ResolvedPart extends StudioPartPatch {
  hidden?: boolean;
  locked?: boolean;
  fixedH?: boolean;
  anchor?: StudioPlusAnchor;
}
export function partOf(s: Pick<ResolvedSlot, 'parts'> | null | undefined, key: string, big: boolean): ResolvedPart | undefined {
  const o = s?.parts?.[key];
  if (!o) return undefined;
  return { ...o.design, ...(big ? o.big : {}), hidden: o.hidden, locked: o.locked, fixedH: o.fixedH, anchor: o.anchor };
}

// ───────────────────────── 单页覆盖 ─────────────────────────

/**
 * 改到哪：一种版式（page 为空：用这种版式的每一页）或其中一页；顶栏每一页都一样，只按版式改。
 * variant（2026-12-15）：page 为空时改的是新增的这一种版式（layout 是它的基础版式）；改某一页时不看它，按那一页记着用的
 */
export interface EmenuScope {
  layout: string;
  page?: string | null;
  variant?: string | null;
}

type Layered = Pick<StudioDoc, 'templates' | 'pages' | 'layouts'>;

/** 这一页用的新增版式：那一页记着的、还在、基础版式与这一页的版式对得上；不然是 null（照基础版式画） */
export function pageVariant(doc: Pick<StudioDoc, 'pages' | 'layouts'>, pageKey: string | null | undefined, layout: string): string | null {
  if (!pageKey) return null;
  const p = doc.pages?.[pageKey];
  const v = p && p.layout === layout ? p.variant : undefined;
  return v && doc.layouts?.[v]?.base === layout ? v : null;
}

/**
 * 一页的图、字跟着哪一种版式（店主 2026-12-19，emenu-images.ts 的 onLayout）：这一页用了新增版式的是它的编号，不然是这一页的版式
 */
export const pagePinOf = (doc: Pick<StudioDoc, 'pages' | 'layouts'>, pageKey: string | null | undefined, layout: string): string => layoutPinOf(layout, pageVariant(doc, pageKey, layout));

/** 这个范围里「版式那一层」用的是哪一种衍生版式（没有是 null：templates[layout]） */
export function scopeVariant(doc: Pick<StudioDoc, 'pages' | 'layouts'>, scope: EmenuScope): string | null {
  if (scope.layout === EMENU_HEADER_LAYOUT) return null;
  const parsed = parseVariantLayout(scope.layout);
  if (parsed) return doc.layouts?.[parsed.id]?.base === parsed.base ? parsed.id : null;
  if (scope.page) return pageVariant(doc, scope.page, scope.layout);
  const v = scope.variant;
  return v && doc.layouts?.[v]?.base === scope.layout ? v : null;
}

/** 「版式那一层」：衍生版式的各块，或 templates[layout] */
function layerOf(doc: Layered, scope: EmenuScope): Record<string, StudioSlotOverride> | undefined {
  const v = scopeVariant(doc, scope);
  return v ? doc.layouts?.[v]?.slots : doc.templates?.[scope.layout];
}

/** 一页的编号：分类编号-第几页（从 0 起） */
export const pageKeyOf = (categoryId: number, pageNo: number): string => `${categoryId}-${pageNo}`;

/** 这一页单独改过的那几块（那一页后来换了版式就不算；衍生版式同时兼容旧版按 base + variant 存的单页记录） */
export function pageSlots(pages: StudioDoc['pages'] | null | undefined, pageKey: string | null | undefined, layout: string): Record<string, StudioSlotOverride> | undefined {
  if (!pageKey) return undefined;
  const p = pages?.[pageKey];
  if (!p) return undefined;
  if (p.layout === layout) return p.slots;
  const parsed = parseVariantLayout(layout);
  if (parsed && p.layout === parsed.base && p.variant === parsed.id) return p.slots;
  return undefined;
}

function stripMove(p: StudioPartPatch | undefined): StudioPartPatch | undefined {
  if (!p) return undefined;
  const out = { ...p };
  delete out.dx;
  delete out.dy;
  return Object.keys(out).length ? out : undefined;
}

function mergePart(t: StudioPartOverride | undefined, p: StudioPartOverride | undefined): StudioPartOverride | undefined {
  if (!p) return t;
  if (!t) return p;
  const anchorChanged = p.anchor !== undefined && p.anchor !== (t.anchor ?? 'name');
  const out: StudioPartOverride = { ...t };
  for (const mode of ['design', 'big'] as const) {
    if (!p[mode] && !anchorChanged) continue;
    const base = anchorChanged ? stripMove(t[mode]) : t[mode];
    const merged = { ...base, ...p[mode] };
    if (Object.keys(merged).length) out[mode] = merged;
    else delete out[mode];
  }
  for (const f of ['hidden', 'locked', 'fixedH'] as const) if (p[f] !== undefined) out[f] = p[f];
  if (p.anchor !== undefined) out.anchor = p.anchor;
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
  for (const f of ['hidden', 'locked', 'fixedH', 'z', 'focus', 'zoom', 'pgap'] as const) if (p[f] !== undefined) (out as Record<string, unknown>)[f] = p[f];
  if (p.parts) {
    const parts: Record<string, StudioPartOverride> = { ...t.parts };
    for (const [k, v] of Object.entries(p.parts)) parts[k] = mergePart(parts[k], v)!;
    out.parts = parts;
  }
  return out;
}

/** 这一块在「版式那一层」里的改动（单独改一页时与它比，只存不一样的） */
export const layerOverride = (doc: Layered, scope: EmenuScope, key: string): StudioSlotOverride | undefined => layerOf(doc, scope)?.[key];

/** 一块在这个范围里看到的改动（单页的叠在版式的上面；用新增版式的页叠在那一种的上面） */
export function effectiveOverride(doc: Layered, scope: EmenuScope, key: string): StudioSlotOverride | undefined {
  const t = layerOf(doc, scope)?.[key];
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
  if (next.z !== t?.z) out.z = next.z ?? (emenuTemplate(layout)?.slots.indexOf(def) ?? 0) + 1;
  if (!eq(next.focus?.x, t?.focus?.x) || !eq(next.focus?.y, t?.focus?.y)) out.focus = next.focus ?? { x: 50, y: 50 };
  if (!eq(next.zoom ?? 1, t?.zoom ?? 1)) out.zoom = next.zoom ?? 1;
  // 段间距（2026-12-19）：与版式不一样的存明确的值（改回 0 也存，盖住版式里改过的）
  if (!eq(next.pgap ?? 0, t?.pgap ?? 0)) out.pgap = next.pgap ?? 0;
  const parts: Record<string, StudioPartOverride> = {};
  for (const k of new Set([...Object.keys(t?.parts ?? {}), ...Object.keys(next.parts ?? {})])) {
    const tp = t?.parts?.[k];
    const np = next.parts?.[k];
    const c: StudioPartOverride = {};
    const anchorDiff = (np?.anchor ?? 'name') !== (tp?.anchor ?? 'name');
    for (const mode of ['design', 'big'] as const) {
      const patch: Record<string, unknown> = {};
      const tMode = anchorDiff ? stripMove(tp?.[mode]) : tp?.[mode];
      for (const f of PART_FIELDS) {
        const nv = np?.[mode]?.[f];
        const tv = tMode?.[f];
        if (nv === tv) continue;
        // 版式里放大一档单独写了、这一页改成跟着原样一档：存原样一档的值
        const v = nv ?? (mode === 'big' ? np?.design?.[f] : undefined);
        if (v !== undefined && v !== tv) patch[f] = v;
        else if (!anchorDiff && (f === 'dx' || f === 'dy') && nv === undefined && tv !== undefined && tv !== 0) patch[f] = 0;
      }
      if (Object.keys(patch).length) c[mode] = patch as StudioPartPatch;
    }
    for (const f of ['hidden', 'locked', 'fixedH'] as const) if (!!np?.[f] !== !!tp?.[f]) c[f] = !!np?.[f];
    if (anchorDiff) c.anchor = np?.anchor ?? 'name';
    if (Object.keys(c).length) parts[k] = c;
  }
  if (Object.keys(parts).length) out.parts = parts;
  return out;
}

/** 一页的记录写回版面：单独改的、用的新增版式都没有了就去掉这一页 */
function writePage(doc: StudioDoc, pageKey: string, page: StudioPageOverride | null): StudioDoc {
  const all: Record<string, StudioPageOverride> = { ...doc.pages };
  if (page && (Object.keys(page.slots).length || page.variant)) all[pageKey] = page;
  else delete all[pageKey];
  const next: StudioDoc = { ...doc, pages: all };
  if (!Object.keys(all).length) delete next.pages;
  return next;
}

/** 把一页里一块的改动写回版面（空了的块、页都去掉；那一页原来记着别的版式的改动整页换掉；旧版按 base + variant 记的保持原存法） */
function writePageSlot(doc: StudioDoc, pageKey: string, layout: string, key: string, o: StudioSlotOverride): StudioDoc {
  const clean = cleanOverride(o, true);
  const cur = doc.pages?.[pageKey];
  const parsed = parseVariantLayout(layout);
  const legacySame = !!(cur && parsed && cur.layout === parsed.base && cur.variant === parsed.id);
  const same = cur && (cur.layout === layout || legacySame) ? cur : undefined;
  const slots = { ...same?.slots };
  if (Object.keys(clean).length) slots[key] = clean;
  else delete slots[key];
  const storedLayout = legacySame ? cur!.layout : layout;
  return writePage(doc, pageKey, { layout: storedLayout, slots, ...(same?.variant ? { variant: same.variant } : {}) });
}

/** 把一块的改动写进新增的一种版式（空了的块去掉；这种版式一块都没改也留着） */
export function writeVariantSlot(doc: StudioDoc, id: string, key: string, o: StudioSlotOverride): StudioDoc {
  const cur = doc.layouts?.[id];
  if (!cur || !findSlotDef(cur.base, key)) return doc;
  const clean = cleanOverride(o);
  const slots = { ...cur.slots };
  if (Object.keys(clean).length) slots[key] = clean;
  else delete slots[key];
  return { ...doc, layouts: { ...doc.layouts, [id]: { ...cur, slots } } };
}

/** 改一块：fn 拿到这个范围里看到的改动、给回改完的；单独改一页时只存与版式（那一页用的那一种）不一样的 */
export function editSlot(doc: StudioDoc, scope: EmenuScope, key: string, fn: (o: StudioSlotOverride) => StudioSlotOverride): StudioDoc {
  const def = findSlotDef(scope.layout, key);
  if (!def) return doc;
  const t = layerOf(doc, scope)?.[key];
  if (!scope.page || scope.layout === EMENU_HEADER_LAYOUT) {
    // 改衍生版式（它已经删了的不改：不落到 11 种原来的上面）
    if (scope.layout !== EMENU_HEADER_LAYOUT && (scope.variant || parseVariantLayout(scope.layout))) {
      const v = scopeVariant(doc, scope);
      return v ? writeVariantSlot(doc, v, key, fn(structuredClone(t ?? {}))) : doc;
    }
    return writeTemplateSlot(doc, scope.layout, key, fn(structuredClone(t ?? {})));
  }
  const next = fn(structuredClone(effectiveOverride(doc, scope, key) ?? {}));
  return writePageSlot(doc, scope.page, scope.layout, key, diffOverride(scope.layout, def, t, next));
}

/** 一块恢复默认：单独改的一页回到版式的样子；整种版式回到设计稿；衍生版式回到它的基础版式（设计稿） */
export function resetSlotIn(doc: StudioDoc, scope: EmenuScope, key: string): StudioDoc {
  if (!scope.page || scope.layout === EMENU_HEADER_LAYOUT) {
    if (scope.layout !== EMENU_HEADER_LAYOUT && (scope.variant || parseVariantLayout(scope.layout))) {
      const v = scopeVariant(doc, scope);
      return v ? writeVariantSlot(doc, v, key, {}) : doc;
    }
    return writeTemplateSlot(doc, scope.layout, key, {});
  }
  return writePageSlot(doc, scope.page, scope.layout, key, {});
}

/** 整页恢复默认：这一页单独改的都去掉（回到版式的样子；用新增版式的照旧用它） */
export function resetPage(doc: StudioDoc, pageKey: string): StudioDoc {
  const cur = doc.pages?.[pageKey];
  if (!cur) return doc;
  return writePage(doc, pageKey, cur.variant ? { layout: cur.layout, slots: {}, variant: cur.variant } : null);
}

/** 单独改过、用着这种版式的页（衍生版式同时计入新编号与旧版 base + variant 的页） */
export function pagesChangedIn(doc: Pick<StudioDoc, 'pages' | 'layouts'>, layout: string, variant: string | null = null): string[] {
  const parsed = parseVariantLayout(layout);
  if (parsed) {
    return Object.entries(doc.pages ?? {})
      .filter(([k, p]) => Object.keys(p.slots).length > 0 && (p.layout === layout || (p.layout === parsed.base && pageVariant(doc, k, parsed.base) === parsed.id)))
      .map(([k]) => k);
  }
  const varKey = variant && isStdLayout(layout) ? variantLayoutKey(layout, variant) : null;
  return Object.entries(doc.pages ?? {})
    .filter(([k, p]) => Object.keys(p.slots).length > 0 && ((p.layout === layout && pageVariant(doc, k, layout) === variant) || (!!varKey && p.layout === varKey)))
    .map(([k]) => k);
}

/**
 * 「应用到同版式的所有页」：这一页看到的样子写进版式（这一页用衍生版式的写进那一种），用这种版式的每一页都变成这样，
 * 这一页与同版式别的页单独改的都去掉（它们也变成这一页的样子）
 */
export function applyPageToLayout(doc: StudioDoc, pageKey: string): StudioDoc {
  const layer = doc.pages?.[pageKey];
  if (!layer) return doc;
  const layout = layer.layout;
  const parsed = parseVariantLayout(layout);
  const variant = parsed ? (doc.layouts?.[parsed.id]?.base === parsed.base ? parsed.id : null) : pageVariant(doc, pageKey, layout);
  if (parsed && !variant) return doc;
  let next = doc;
  for (const key of Object.keys(layer.slots)) {
    const merged = effectiveOverride(doc, { layout, page: pageKey }, key);
    next = variant ? writeVariantSlot(next, variant, key, merged ?? {}) : writeTemplateSlot(next, layout, key, merged ?? {});
  }
  for (const k of pagesChangedIn(next, layout, parsed ? null : variant)) next = resetPage(next, k);
  return next;
}

// ───────────────────────── 新增的版式（2026-12-15） ─────────────────────────

/** 新增一种版式（编号由调用的一方给：不撞已有的）。只留基础版式里有的块，空了的改动去掉 */
export function addCustomLayout(doc: StudioDoc, id: string, layout: StudioCustomLayout): StudioDoc {
  const slots: Record<string, StudioSlotOverride> = {};
  for (const [k, o] of Object.entries(layout.slots)) {
    if (!findSlotDef(layout.base, k)) continue;
    const c = cleanOverride(o);
    if (Object.keys(c).length) slots[k] = c;
  }
  return { ...doc, layouts: { ...doc.layouts, [id]: { name: layout.name.trim(), base: layout.base, slots } } };
}

/** 新增的版式改名 */
export function renameCustomLayout(doc: StudioDoc, id: string, name: string): StudioDoc {
  const cur = doc.layouts?.[id];
  if (!cur || !name.trim()) return doc;
  return { ...doc, layouts: { ...doc.layouts, [id]: { ...cur, name: name.trim() } } };
}

/** 用这一种新增版式的页（单独改过的一页里记着它的） */
export function pagesUsingVariant(doc: Pick<StudioDoc, 'pages' | 'layouts'>, id: string): string[] {
  const base = doc.layouts?.[id]?.base;
  return base ? Object.keys(doc.pages ?? {}).filter((k) => pageVariant(doc, k, base) === id) : [];
}

/** 删掉一种衍生版式：旧版换用它的页回到基础版式，新编号页单独改的也去掉；后台仍在用它的页照基础版式默认样子画（WP11） */
export function deleteCustomLayout(doc: StudioDoc, id: string): StudioDoc {
  const cur = doc.layouts?.[id];
  if (!cur) return doc;
  let next: StudioDoc = doc;
  for (const k of pagesUsingVariant(doc, id)) next = writePage(next, k, null);
  const varKey = isStdLayout(cur.base) ? variantLayoutKey(cur.base, id) : null;
  if (varKey && next.pages) {
    for (const [k, p] of Object.entries(next.pages)) if (p.layout === varKey) next = writePage(next, k, null);
  }
  const all = { ...next.layouts };
  delete all[id];
  next = { ...next, layouts: all };
  if (!Object.keys(all).length) delete next.layouts;
  // 跟着这一种的图与字（2026-12-19）一起去掉：留着平板上哪一页都不画（撤销时一起回来）
  return dropLayoutPins(next, id);
}

/** 版面里跟着这一种版式的图与字去掉（删掉一种新增的、自定义的版式时） */
export function dropLayoutPins(doc: StudioDoc, layoutPin: string): StudioDoc {
  const menu = doc.screens.menu;
  if (!menu) return doc;
  const nodes = dropLayoutNodes(menu.nodes, layoutPin);
  return nodes === menu.nodes ? doc : { ...doc, screens: { ...doc.screens, menu: { ...menu, nodes: [...nodes] } } };
}

/** 新增的一种版式整个恢复成基础版式（设计稿）的样子 */
export function resetCustomLayout(doc: StudioDoc, id: string): StudioDoc {
  const cur = doc.layouts?.[id];
  if (!cur || !Object.keys(cur.slots).length) return doc;
  return { ...doc, layouts: { ...doc.layouts, [id]: { ...cur, slots: {} } } };
}

/** 一页换用哪一种（variant 为空：回到基础版式）。这一页原来单独改的去掉——是照原来那一种改的，换了以后对不上 */
export function setPageVariant(doc: StudioDoc, pageKey: string, layout: string, variant: string | null): StudioDoc {
  if (variant && doc.layouts?.[variant]?.base !== layout) return doc;
  return writePage(doc, pageKey, variant ? { layout, slots: {}, variant } : null);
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

/**
 * 段间距（店主 2026-12-19《工作台优化需求》第 2、3 条，docs/EMENU_STUDIO_1219.md 第 3、4 节）：在登记的间距上多（少）多少。
 * 存的是块里面的像素、两档一起（放大一档整块放大，间距跟着大）；夹在 EMENU_PGAP 里、舍到一位小数；null 或 0 是照登记的
 */
export function pgapEdit(o: StudioSlotOverride, value: number | null): StudioSlotOverride {
  const out = structuredClone(o);
  const v = value === null || !Number.isFinite(value) ? 0 : round1(Math.min(EMENU_PGAP.max, Math.max(EMENU_PGAP.min, value)));
  out.pgap = v;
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

/** 切换加号的跟随位置（跟菜名 / 跟价格）：同时清掉两档里按旧基准算的 dx、dy，保留大小、隐藏、锁定 */
export function setPlusAnchor(o: StudioSlotOverride, anchor: StudioPlusAnchor): StudioSlotOverride {
  const out = structuredClone(o);
  const prev = out.parts?.plus;
  const next: StudioPartOverride = { ...prev, anchor };
  for (const mode of ['design', 'big'] as const) {
    const stripped = stripMove(next[mode]);
    if (stripped) next[mode] = stripped;
    else delete next[mode];
  }
  out.parts = { ...out.parts, plus: next };
  return out;
}

function stripPagePlusMove(o: StudioSlotOverride, targetAnchor?: StudioPlusAnchor): StudioSlotOverride {
  const plus = o.parts?.plus;
  if (!plus) return o;
  if (targetAnchor && plus.anchor === targetAnchor) return o;
  const nextPlus: StudioPartOverride = { ...plus };
  delete nextPlus.anchor;
  for (const mode of ['design', 'big'] as const) {
    const stripped = stripMove(nextPlus[mode]);
    if (stripped) nextPlus[mode] = stripped;
    else delete nextPlus[mode];
  }
  const out = structuredClone(o);
  if (Object.keys(nextPlus).length) out.parts = { ...out.parts, plus: nextPlus };
  else if (out.parts) {
    delete out.parts.plus;
    if (!Object.keys(out.parts).length) delete out.parts;
  }
  return out;
}

/** 在指定范围切换加号跟随位置：改整种版式时同步清掉同版式各单页里旧基准遗留的 plus dx/dy，防止旧偏移叠到新基准上 */
export function setPlusAnchorInDoc(doc: StudioDoc, scope: EmenuScope, slotKey: string, anchor: StudioPlusAnchor): StudioDoc {
  let out = editSlot(doc, scope, slotKey, (o) => setPlusAnchor(o, anchor));
  if (scope.page || scope.layout === EMENU_HEADER_LAYOUT) return out;
  const v = scopeVariant(out, scope);
  for (const pageKey of pagesChangedIn(out, scope.layout, v)) {
    const page = out.pages?.[pageKey];
    const slot = page?.slots[slotKey];
    if (!page || !slot?.parts?.plus) continue;
    const cleaned = stripPagePlusMove(slot, anchor);
    if (cleaned !== slot) out = writePageSlot(out, pageKey, page.layout, slotKey, cleaned);
  }
  return out;
}

/** 把整份版面里全部版式（11 种、自定义网格、衍生版式）的加号统一改为「跟价格」，并清掉所有单页里旧的按菜名手动偏移（保留字号、加号大小、图片位置与其余微调） */
export function migrateAllPlusToPriceAnchor(doc: StudioDoc): StudioDoc {
  let out = doc;
  const grids = Object.keys(doc.grids ?? {});
  for (const layout of [...EMENU_LAYOUTS, ...grids]) {
    for (const def of emenuTemplate(layout)?.slots ?? []) {
      if (def.kind !== 'text' && def.kind !== 'row') continue;
      out = editSlot(out, { layout }, def.key, (o) => setPlusAnchor(o, 'price'));
    }
  }
  for (const [id, l] of Object.entries(doc.layouts ?? {})) {
    for (const def of emenuTemplate(l.base)?.slots ?? []) {
      if (def.kind !== 'text' && def.kind !== 'row') continue;
      out = editSlot(out, { layout: l.base, variant: id }, def.key, (o) => setPlusAnchor(o, 'price'));
    }
  }
  for (const [pageKey, page] of Object.entries(out.pages ?? {})) {
    for (const [slotKey, slot] of Object.entries(page.slots)) {
      if (!slot.parts?.plus) continue;
      const cleaned = stripPagePlusMove(slot);
      if (cleaned !== slot) out = writePageSlot(out, pageKey, page.layout, slotKey, cleaned);
    }
  }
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
export function layerOrder(doc: Layered, scope: EmenuScope): string[] {
  const slots = emenuTemplate(scope.layout)?.slots ?? [];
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

// 工作台里的自定义版式（店主 2026-12-16，docs/EMENU_STUDIO_1216.md 第 6 节，PENDING_DECISIONS.md WP7–WP12）：新建、改名、复制、
// 改道数（没页用时）、删掉。版面里记的是 grids[编号] = { name }；挪过、改过的样子与 11 种版式一样在 templates[编号]，
// 单独改过的页在 pages[那一页]（layout 是这个编号），照它复制出来的另一种在 layouts[u…]（base 是这个编号）。纯函数，编辑器与用例共用。

import { emenuLayoutInfo, isGridLayout, newGridLayoutKey, parseGridLayout, type EmenuGridLayout, type EmenuGridSpec } from '../emenu';
import type { StudioDoc } from './format';
import { dropLayoutNodes } from './emenu-images';

/** 一种版式给人看的名字：自定义版式用设计师起的，没起（或版面里已经没有它）用「自定义 · 4 道 · 每道 2 张图 · 一排」 */
export const layoutName = (doc: Pick<StudioDoc, 'grids'> | null | undefined, layout: string): string => (isGridLayout(layout) && doc?.grids?.[layout]?.name) || emenuLayoutInfo(layout).label;

/** 版面里的自定义版式（按加的先后） */
export function gridLayoutsOf(doc: Pick<StudioDoc, 'grids'>): { key: EmenuGridLayout; name: string; spec: EmenuGridSpec }[] {
  const out: { key: EmenuGridLayout; name: string; spec: EmenuGridSpec }[] = [];
  for (const [key, g] of Object.entries(doc.grids ?? {})) {
    const spec = parseGridLayout(key);
    if (spec) out.push({ key: key as EmenuGridLayout, name: g.name, spec });
  }
  return out;
}

/** 新增的版式与自定义版式里有没有叫这个名字的（except：改名时不算它自己） */
export function layoutNameTaken(doc: Pick<StudioDoc, 'grids' | 'layouts'>, name: string, except?: string): boolean {
  const n = name.trim();
  return Object.entries(doc.grids ?? {}).some(([k, g]) => k !== except && g.name === n) || Object.entries(doc.layouts ?? {}).some(([k, l]) => k !== except && l.name === n);
}

/**
 * 新的编号：这样排法、版面里没用过的（名字表、样子里都没有，usedKeys 也没有——编辑器传菜单里的页用着的，删掉了的那种
 * 还有页用着时不会把编号发给新的一种）。编辑器先取好编号再改版面，加好以后好选中它
 */
export function newGridKey(doc: Pick<StudioDoc, 'grids' | 'templates'>, spec: EmenuGridSpec, usedKeys: Iterable<string> = [], random?: () => number): EmenuGridLayout {
  return newGridLayoutKey(spec, [...Object.keys(doc.grids ?? {}), ...Object.keys(doc.templates ?? {}), ...usedKeys], random);
}

type SlotLayer = NonNullable<StudioDoc['templates']>[string];

/** 新建一种（编号用 newGridKey 取的）：起名字；templates 照给的（复制、上传时带上原来那一种的样子） */
export function addGridLayout(doc: StudioDoc, key: string, name: string, templates?: SlotLayer): StudioDoc {
  if (!isGridLayout(key) || doc.grids?.[key]) return doc;
  let next: StudioDoc = { ...doc, grids: { ...doc.grids, [key]: { name: name.trim() } } };
  if (templates && Object.keys(templates).length) next = { ...next, templates: { ...next.templates, [key]: structuredClone(templates) } };
  return next;
}

/** 照一种自定义版式复制一份（to 是同样排法的新编号）：样子一起带上 */
export function copyGridLayout(doc: StudioDoc, from: string, to: string, name: string): StudioDoc {
  const a = parseGridLayout(from);
  const b = parseGridLayout(to);
  if (!a || !b || a.dishes !== b.dishes || a.photos !== b.photos || a.arrange !== b.arrange) return doc;
  return addGridLayout(doc, to, name, doc.templates?.[from]);
}

export function renameGridLayout(doc: StudioDoc, key: string, name: string): StudioDoc {
  const cur = doc.grids?.[key];
  if (!cur) return doc;
  return { ...doc, grids: { ...doc.grids, [key]: { ...cur, name: name.trim() } } };
}

/** 去掉一种版式在版面里的一切：样子、单独改过的页、照它复制出来的另一种（连同用那一种的页） */
function dropLayout(doc: StudioDoc, key: string): StudioDoc {
  const next: StudioDoc = { ...doc };
  if (next.templates?.[key]) {
    const t = { ...next.templates };
    delete t[key];
    if (Object.keys(t).length) next.templates = t;
    else delete next.templates;
  }
  const variants = new Set(
    Object.entries(next.layouts ?? {})
      .filter(([, l]) => l.base === key)
      .map(([id]) => id),
  );
  if (variants.size) {
    const l = { ...next.layouts };
    for (const id of variants) delete l[id];
    if (Object.keys(l).length) next.layouts = l;
    else delete next.layouts;
  }
  if (next.pages && Object.values(next.pages).some((p) => p.layout === key || (p.variant && variants.has(p.variant)))) {
    const pages = Object.fromEntries(Object.entries(next.pages).filter(([, p]) => p.layout !== key && !(p.variant && variants.has(p.variant))));
    if (Object.keys(pages).length) next.pages = pages;
    else delete next.pages;
  }
  // 跟着这一种（与照它复制的那几种）的图与字（2026-12-19）一起去掉：留着平板上哪一页都不画
  const menu = next.screens.menu;
  if (menu) {
    let nodes = dropLayoutNodes(menu.nodes, key);
    for (const id of variants) nodes = dropLayoutNodes(nodes, id);
    if (nodes !== menu.nodes) next.screens = { ...next.screens, menu: { ...menu, nodes: [...nodes] } };
  }
  return next;
}

/**
 * 删掉一种自定义版式：名字、样子、单独改过的页一起去掉（可以撤销）。后台排页里还在用它的页照编号算的默认样子画，
 * 在后台换成别的版式（WP11）
 */
export function deleteGridLayout(doc: StudioDoc, key: string): StudioDoc {
  if (!doc.grids?.[key]) return doc;
  const next = dropLayout(doc, key);
  const grids = { ...next.grids };
  delete grids[key];
  if (Object.keys(grids).length) next.grids = grids;
  else delete next.grids;
  return next;
}

/**
 * 改几道、几张、怎么排（WP10：只在菜单里没有页用它时）：换成新编号 to（newGridKey 取的），名字带过去；
 * 原来挪过的样子是照原来的排法挪的，不要了。后台还有页用着原来的编号时，那几页照原来编号算的默认样子画，不会少菜
 */
export function changeGridSpec(doc: StudioDoc, key: string, to: string): StudioDoc {
  const cur = doc.grids?.[key];
  if (!cur || !isGridLayout(to) || to === key || doc.grids?.[to]) return doc;
  return addGridLayout(deleteGridLayout(doc, key), to, cur.name);
}

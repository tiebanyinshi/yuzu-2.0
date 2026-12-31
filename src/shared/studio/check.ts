// UI 工作台的核对与检查（8.1.1，docs/WORKBENCH_V811.md 第 3、5 节）。前后端共用：编辑器里随改随看，服务端存草稿、发布时再核对一遍。
//   · validateStudioDoc：格式之外、按界面登记核对（屏、功能块、属性、编号不重复、套几层）——不过的存不进去；
//   · checkStudioDoc：发布前的检查（GZ7）。红的（error）不改不能发布：必需的功能块不在或看不见、图片不在素材库里；
//     黄的（warn）提醒一下：英文没填、字和底色对比不够、能点的块缩得太小、图片太大、整块在画布外面。

import { isFlow, STUDIO_LIMITS, walkNodes, type StudioAction, type StudioBlockNode, type StudioColor, type StudioDoc, type StudioNode } from './format';
import { EMENU_HEADER_H, EMENU_HEADER_LAYOUT, headerSlotRatio, resolveSlot, slotHasPgap, slotResizable, slotScalable, slotSpot, type EmenuSlotDef } from './emenu-templates';
import { findPartDef } from './emenu-edit';
import { isInPageNode, isLayoutNode, isPageNode, PAGE_NODE_LABELS } from './emenu-images';
import { emenuLayoutIssues, type StudioIssueTarget } from './emenu-check';
import { componentCycles, expandedCount } from './components';
import { deviceStage, imageUpscale, type EmenuDevice } from './devices';
import { STUDIO_SURFACE_DEFS, themeColor, type StudioBlockDef, type StudioPropDef, type StudioSurfaceDef } from './surfaces';
import { emenuHasZh, isEmenuLayout, isGridLayout, parseVariantLayout } from '../emenu';

export interface StudioIssue {
  level: 'error' | 'warn';
  screen?: string;
  nodeId?: string;
  message: string;
  /** 卡片模板里的哪一块（8.4.x 排版检查）：点这一条打开「版式」选中它 */
  target?: StudioIssueTarget;
}

/** 卡片模板里一块的改动（版式的、单独改过一页的）按登记核对：改大小、元素、层级、裁切只给能改的块（藏：2026-12-12 起每一块、每个元素都能藏） */
export function slotOverrideIssues(slot: EmenuSlotDef, o: NonNullable<StudioDoc['templates']>[string][string], err: (message: string) => void, inheritedFixedH = false) {
  const fixedH = slot.kind === 'text' && (o.fixedH ?? inheritedFixedH);
  const can = slotResizable(slot);
  if (o.radius !== undefined && slot.kind !== 'photo') err(`「${slot.label}」没有圆角这一项`);
  if ((o.focus || o.zoom !== undefined) && slot.kind !== 'photo') err(`「${slot.label}」不是图片，没有裁切这一项`);
  if (o.fixedH && slot.kind !== 'text') err(`「${slot.label}」没有「固定高」这一项`);
  if (o.pgap !== undefined && !slotHasPgap(slot)) err(`「${slot.label}」没有「段间距」这一项`);
  for (const mode of ['design', 'big'] as const) {
    const p = o[mode];
    if (!p) continue;
    // 文字块的高只在「固定高」时能改（8.4.x；关掉固定高时高一起去掉）
    if ((p.w !== undefined && !can.w) || (p.h !== undefined && !can.h && !fixedH)) err(`「${slot.label}」不能改${p.w !== undefined && !can.w ? '宽' : '高'}`);
    // 下沿只给放大一档里登记成「往上长」的文字块；同一档里上沿、下沿只能写一个
    if (p.bottom !== undefined && (mode === 'design' || slot.big?.bottom === undefined)) err(`「${slot.label}」${mode === 'design' ? '原样一档' : ''}没有「下沿」这一项`);
    if (p.bottom !== undefined && p.y !== undefined) err(`「${slot.label}」的上沿、下沿只能定一个`);
    if (p.gap !== undefined && slot.kind !== 'cats') err(`「${slot.label}」没有「间距」这一项`);
  }
  // 整块等比缩放的块（8.4.x：文字陈列的一行、竖排小标题、封面大标题）：宽高按登记的比例，最小缩到一半、最大放到两倍半
  if (slotScalable(slot) && [o.design, o.big].some((p) => p?.w !== undefined || p?.h !== undefined)) {
    const s = resolveSlot(slot, o);
    for (const mode of ['design', 'big'] as const) {
      const p = slotSpot(s, mode);
      const base = slotSpot(resolveSlot(slot, undefined), mode);
      const name = `「${slot.label}」${mode === 'big' ? '（放大一档）' : ''}`;
      if (p.h > 0 && Math.abs(p.w / p.h / (slot.w / slot.h) - 1) > 0.02) err(`${name}只能等比缩放`);
      const k = p.w / base.w;
      if (k < 0.5 - 1e-6 || k > 2.5 + 1e-6) err(`${name}最小缩到一半、最大放到两倍半`);
    }
  }
  for (const [key, part] of Object.entries(o.parts ?? {})) {
    const pd = findPartDef(slot, key);
    if (!pd) {
      err(`「${slot.label}」里没有「${key}」这个元素`);
      continue;
    }
    if (part.fixedH && !pd.width) err(`「${slot.label}」的「${pd.label}」没有「固定高」这一项`);
    if (part.anchor !== undefined && key !== 'plus') err(`「${slot.label}」的「${pd.label}」没有「跟随位置」这一项`);
    for (const mode of ['design', 'big'] as const) {
      const p = part[mode];
      if (!p) continue;
      if ((p.dx !== undefined || p.dy !== undefined) && !pd.move) err(`「${slot.label}」的「${pd.label}」跟着整块挪，不能单独挪`);
      if ((p.w !== undefined || p.h !== undefined) && !pd.width) err(`「${slot.label}」的「${pd.label}」不能改宽高`);
      if (!pd.text && (p.lh !== undefined || p.weight !== undefined || p.ls !== undefined || p.align !== undefined || p.color !== undefined))
        err(`「${slot.label}」的「${pd.label}」不是文字，只能改大小与位置`);
    }
  }
}

/** 功能块里不能挪的那几块固定在哪（与默认版面一致） */
const FIXED_AT: Record<string, { x: number; y: number }> = { 'menu.pages': { x: 0, y: 0 }, 'menu.header': { x: 0, y: 0 } };
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol;

function propIssue(def: StudioPropDef, value: unknown): string | null {
  switch (def.kind) {
    case 'color':
      if (def.auto && value === 'auto') return null;
      return typeof value === 'string' && /^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|\$[a-z][a-zA-Z0-9]{0,23})$/.test(value) ? null : `「${def.label}」要是颜色`;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) && (def.min === undefined || value >= def.min) && (def.max === undefined || value <= def.max)
        ? null
        : `「${def.label}」要在 ${def.min ?? '-∞'}–${def.max ?? '∞'} 之间`;
    case 'boolean':
      return typeof value === 'boolean' ? null : `「${def.label}」要是开或关`;
    case 'select':
      return typeof value === 'string' && !!def.options?.some((o) => o.value === value) ? null : `「${def.label}」只能从选项里选`;
  }
}

/** 动作只能是界面登记的；有选项的 arg 只能从选项里选，没有选项的不要 arg */
function actionIssue(def: StudioSurfaceDef, a: StudioAction): string | null {
  const d = def.actions.find((x) => x.key === a.action);
  if (!d) return def.actions.length ? `没有「${a.action}」这个动作` : `${def.label}上的按钮、框不能设「点了做什么」`;
  if (d.args) return d.args.some((o) => o.value === a.arg) ? null : `「${d.label}」要从选项里选`;
  return a.arg ? `「${d.label}」不要填参数` : null;
}

/** 格式之外按界面登记核对：不过的存不进去 */
export function validateStudioDoc(doc: StudioDoc): StudioIssue[] {
  const def = STUDIO_SURFACE_DEFS[doc.surface];
  const issues: StudioIssue[] = [];
  const err = (message: string, screen?: string, nodeId?: string) => issues.push({ level: 'error', message, screen, nodeId });
  const comps = doc.components ?? {};
  /** 屏上、组件里都一样的：动作、数据字段按登记，实例的组件要在 */
  const nodeRules = (n: StudioNode, where: string) => {
    if ((n.type === 'button' || n.type === 'frame' || n.type === 'image') && n.action) {
      const why = actionIssue(def, n.action);
      if (why) err(why, where, n.id);
    }
    if (n.type === 'field' && !def.fields.some((f) => f.key === n.field)) err(`没有「${n.field}」这个数据字段`, where, n.id);
    if (n.type === 'instance' && !comps[n.component]) err(`「${n.name || n.id}」用的组件已经删掉了：拆开前先从版本里找回，或删掉这一块`, where, n.id);
  };
  for (const key of Object.keys(doc.theme.colors)) if (!def.colors.some((c) => c.key === key)) err(`没有「${key}」这个主题色`);
  if (!def.fonts.zh.some((f) => f.key === doc.theme.fonts.zh)) err(`中文字体「${doc.theme.fonts.zh}」不在可选的里面`);
  if (!def.fonts.en.some((f) => f.key === doc.theme.fonts.en)) err(`英文字体「${doc.theme.fonts.en}」不在可选的里面`);
  const ids = new Set<string>();
  let total = 0;
  for (const [screen, s] of Object.entries(doc.screens)) {
    if (!def.screens.some((x) => x.key === screen)) {
      err(`没有「${screen}」这一屏`, screen);
      continue;
    }
    // 平板（整页等比缩放）的屏是一张画布：不能自动排列、不能改高；手机的屏能
    if (def.kind === 'tablet' && (s.layout || s.height !== undefined)) err(`${def.label}的屏不能自动排列、不能改高`, screen);
    let count = 0;
    const singles = new Map<string, number>();
    walkNodes(s.nodes, (n, depth, parent) => {
      count += 1;
      if (ids.has(n.id)) err(`节点编号「${n.id}」重复了`, screen, n.id);
      ids.add(n.id);
      if (depth > STUDIO_LIMITS.depth) err(`框最多套 ${STUDIO_LIMITS.depth} 层`, screen, n.id);
      nodeRules(n, screen);
      // 嵌在一页里的图（8.4.x 图片导入，docs/STUDIO_IMAGES.md）与字、矩形、圆形（2026-12-16，docs/EMENU_STUDIO_1216.md 第 2 节）：
      // 只有平板菜单「菜单页」这一屏最外层的
      if (isPageNode(n)) {
        const what = PAGE_NODE_LABELS[n.type];
        if (doc.surface !== 'emenu' || screen !== 'menu') err(`只有平板菜单「菜单页」上的${what}能嵌在某一页里`, screen, n.id);
        else if (parent) err(`嵌在某一页里的${what}不能放进框里`, screen, n.id);
        if (n.onLayout) err(`${what}「只在这一页」与「跟着版式」只能选一个`, screen, n.id);
      } else if (isLayoutNode(n)) {
        // 跟着一种版式的图与字（2026-12-19，docs/EMENU_STUDIO_1219.md 第 5 节）：与嵌在一页里的一样，只有「菜单页」这一屏最外层的
        const what = PAGE_NODE_LABELS[n.type];
        if (doc.surface !== 'emenu' || screen !== 'menu') err(`只有平板菜单「菜单页」上的${what}能跟着版式`, screen, n.id);
        else if (parent) err(`跟着版式的${what}不能放进框里`, screen, n.id);
      }
      if (n.type !== 'block') return;
      const b = def.blocks[n.block];
      if (!b) return err(`没有「${n.block}」这个功能块`, screen, n.id);
      if (!b.screens.includes(screen)) err(`「${b.label}」不能放在这一屏`, screen, n.id);
      if (parent) err(`「${b.label}」不能放进框里`, screen, n.id);
      if (b.single) singles.set(n.block, (singles.get(n.block) ?? 0) + 1);
      for (const [k, v] of Object.entries(n.props)) {
        const p = b.props.find((x) => x.key === k);
        const why = p ? propIssue(p, v) : `「${b.label}」没有「${k}」这一项`;
        if (why) err(why, screen, n.id);
      }
      if (b.resize === 'none' && (!near(n.w, b.size.w) || !near(n.h, b.size.h))) err(`「${b.label}」不能改大小`, screen, n.id);
      // 自动排列里大小跟着内容走的功能块（员工食堂的各段、饭卡码）：宽高规则也不能改
      if (b.resize === 'none' && b.sizing && (n.sizing?.w ?? 'fixed') + (n.sizing?.h ?? 'fixed') !== b.sizing.w + b.sizing.h) err(`「${b.label}」不能改大小`, screen, n.id);
      if (b.resize === 'scale' && b.size.w > 0 && n.w > 0 && Math.abs(n.h / n.w - b.size.h / b.size.w) > 0.01 * (b.size.h / b.size.w) + 0.02) err(`「${b.label}」只能等比缩放`, screen, n.id);
      const at = FIXED_AT[n.block];
      if (!b.move && at && (!near(n.x, at.x) || !near(n.y, at.y))) err(`「${b.label}」不能挪`, screen, n.id);
    });
    for (const [key, n] of singles) if (n > 1) err(`「${def.blocks[key]!.label}」一屏只能有一个`, screen);
    if (count > STUDIO_LIMITS.nodesPerScreen) err(`一屏最多 ${STUDIO_LIMITS.nodesPerScreen} 个图层`, screen);
    total += count;
  }
  // 组件（8.1.2）：里面的节点按同样的规矩，不能有功能块；编号在一个组件里不重；不能套自己
  if (Object.keys(comps).length > STUDIO_LIMITS.components) err(`一份版面最多 ${STUDIO_LIMITS.components} 个组件`);
  for (const [cid, c] of Object.entries(comps)) {
    const where = `@${cid}`;
    const cids = new Set<string>();
    walkNodes([c.node], (n, depth) => {
      total += 1;
      if (cids.has(n.id)) err(`组件「${c.name}」里节点编号「${n.id}」重复了`, where, n.id);
      cids.add(n.id);
      if (depth > STUDIO_LIMITS.depth) err(`框最多套 ${STUDIO_LIMITS.depth} 层`, where, n.id);
      if (n.type === 'block') err(`功能块不能存进组件（「${c.name}」）`, where, n.id);
      if (isInPageNode(n)) err(`组件「${c.name}」里的${PAGE_NODE_LABELS[n.type]}${isLayoutNode(n) ? '不能跟着版式' : '不能嵌在某一页里'}`, where, n.id);
      nodeRules(n, where);
    });
  }
  for (const cid of componentCycles(doc)) err(`组件「${comps[cid]!.name}」里又放了它自己（直接或间接），画不出来`, `@${cid}`);
  if (total > STUDIO_LIMITS.nodesPerDoc) err(`一份版面最多 ${STUDIO_LIMITS.nodesPerDoc} 个图层`);
  else if (doc.components && !componentCycles(doc).length && expandedCount(doc) > STUDIO_LIMITS.expanded) err(`组件展开以后图层太多（最多 ${STUDIO_LIMITS.expanded} 个）：少放几处，或把组件拆小`);
  // 菜的几种状态（8.1.2）：与卡片模板一样只有登记了模板的界面有
  if (doc.dishStates && !def.templates) err(`${def.label}没有「菜的几种样子」`);
  // 每份菜单的氛围大图（2026-12-16）：只有平板菜单有
  if (doc.menuCovers && Object.keys(doc.menuCovers).length > 0 && doc.surface !== 'emenu') err(`${def.label}没有按菜单换的氛围大图`);
  // 卡片模板的改动（8.1.2）：只有登记了模板的界面有；版式、块按登记；藏、改大小、圆角只给能改的块
  for (const [layout, slots] of Object.entries(doc.templates ?? {})) {
    const t = def.templates?.(layout);
    if (!t) {
      err(def.templates ? `没有「${layout}」这种版式` : `${def.label}没有卡片模板`);
      continue;
    }
    for (const [key, o] of Object.entries(slots)) {
      const slot = t.slots.find((x) => x.key === key);
      if (!slot) {
        err(`版式「${layout}」里没有「${key}」这一块`);
        continue;
      }
      slotOverrideIssues(slot, o, err);
      // 顶栏（8.1.6，QZ8）：每一块都在顶栏那一条里（左右在屏内、上下在 0–102）；字标、图标、手牌等比缩放，最小一半、最大两倍半
      if (layout === EMENU_HEADER_LAYOUT) {
        const s = resolveSlot(slot, o);
        for (const mode of ['design', 'big'] as const) {
          const p = slotSpot(s, mode);
          const name = `「${slot.label}」${mode === 'big' ? '（放大一档）' : ''}`;
          if (p.x < 0 || p.x + p.w > 1024 || p.y < 0 || p.y + p.h > EMENU_HEADER_H) err(`${name}要在顶栏那一条里（宽 1024、高 ${EMENU_HEADER_H}）`);
          const ratio = headerSlotRatio(slot);
          if (ratio !== null && p.h > 0 && Math.abs(p.w / p.h / ratio - 1) > 0.02) err(`${name}只能等比缩放`);
          const base = slotSpot(resolveSlot(slot, undefined), mode);
          const k = slot.kind === 'cats' ? p.w / base.w : p.h / base.h;
          if (slot.kind !== 'cats' && (k < 0.5 || k > 2.5)) err(`${name}最小缩到一半、最大放到两倍半`);
          if (slot.kind === 'cats' && p.w < 120) err(`${name}至少要 120 宽（放得下分类页签）`);
        }
      }
    }
  }
  // 新增的版式（2026-12-15《工作台优化需求》第 4 条）：基础版式是 11 种里的一种（顶栏不行），块与改动的规矩与版式的一样；名字不重
  // 自定义版式（2026-12-16）：编号的写法在格式里核对过；只有登记了模板的界面有；名字与新增的版式也不重
  const gridNames = new Set<string>();
  for (const g of Object.values(doc.grids ?? {})) {
    if (!def.templates) {
      err(`${def.label}没有自定义版式`);
      break;
    }
    if (gridNames.has(g.name)) err(`自定义版式里有两种都叫「${g.name}」`);
    gridNames.add(g.name);
  }
  const names = new Set<string>();
  for (const [id, l] of Object.entries(doc.layouts ?? {})) {
    const t = l.base === EMENU_HEADER_LAYOUT ? undefined : def.templates?.(l.base);
    if (!t) {
      err(def.templates ? `新增的版式「${l.name}」的基础版式「${l.base}」没有` : `${def.label}没有卡片模板`);
      continue;
    }
    if (names.has(l.name)) err(`新增的版式里有两种都叫「${l.name}」`);
    else if (gridNames.has(l.name)) err(`新增的版式「${l.name}」与一种自定义版式重名`);
    names.add(l.name);
    for (const [key, o] of Object.entries(l.slots)) {
      const slot = t.slots.find((x) => x.key === key);
      if (!slot) err(`版式「${l.name}」（${id}）里没有「${key}」这一块`);
      else slotOverrideIssues(slot, o, err);
    }
  }
  // 单独改过的页（8.4.x，元素自由编辑）：版式按登记（顶栏每一页都一样，不能单独改），块与改动的规矩与版式的一样；
  // 用新增版式的页（2026-12-15）：那一种要还在、基础版式与这一页的一样
  for (const [page, p] of Object.entries(doc.pages ?? {})) {
    const t = p.layout === EMENU_HEADER_LAYOUT ? undefined : def.templates?.(p.layout);
    if (!t) {
      err(def.templates ? `单独改过的一页（${page}）没有「${p.layout}」这种版式` : `${def.label}没有卡片模板`);
      continue;
    }
    const parsed = parseVariantLayout(p.layout);
    const variant = p.variant ? doc.layouts?.[p.variant] : undefined;
    if (p.variant && (!variant || variant.base !== p.layout)) err(`一页（${page}）用的新增版式「${p.variant}」${variant ? `不是在「${p.layout}」上改的` : '已经没有了'}`);
    const layer = variant ? variant.slots : parsed ? doc.layouts?.[parsed.id]?.slots : doc.templates?.[p.layout];
    for (const [key, o] of Object.entries(p.slots)) {
      const slot = t.slots.find((x) => x.key === key);
      if (!slot) err(`版式「${p.layout}」里没有「${key}」这一块`);
      else slotOverrideIssues(slot, o, err, !!layer?.[key]?.fixedH);
    }
  }
  return issues;
}

// ───────────────────────── 发布前的检查 ─────────────────────────

/** #rrggbb(aa) → [r, g, b, a]（0–255，a 0–1） */
function rgba(hex: string): [number, number, number, number] | null {
  const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})?$/.exec(hex);
  if (!m) return null;
  return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16), m[4] ? parseInt(m[4], 16) / 255 : 1];
}
const lum = ([r, g, b]: [number, number, number, number]) => {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};
/** 两个颜色的对比度（WCAG）：前景有透明度时按叠在背景上算 */
export function contrastRatio(fg: string, bg: string): number | null {
  const f = rgba(fg);
  const b = rgba(bg);
  if (!f || !b) return null;
  const mixed: [number, number, number, number] = [0, 1, 2].map((i) => f[i]! * f[3] + b[i]! * (1 - f[3])).concat(1) as [number, number, number, number];
  const [hi, lo] = [lum(mixed), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** 主题色换成具体的颜色（认不出的返回空） */
export function resolveColor(doc: StudioDoc, c: StudioColor | null | undefined): string | null {
  if (!c) return null;
  if (!c.startsWith('$')) return c;
  return themeColor(doc, c.slice(1));
}

export interface StudioCheckContext {
  /** 素材库里有的图（编号 → 字节数）；不给就不查图片 */
  assets?: ReadonlyMap<string, number>;
  /** 中英切换开着：英文没填的提醒 */
  langSwitch?: boolean;
  /** 单独改过的页叫什么（页的编号 → 「热菜 第 2 页」，8.4.x）；不给时写「分类 3 · 第 2 页」 */
  pageNames?: Readonly<Record<string, string>>;
  /** 素材的像素大小（编号 → 宽高，8.4.x）与目标设备：平板菜单里查图片在这台平板上会不会发糊；不给就不查 */
  assetDims?: ReadonlyMap<string, { w: number; h: number }>;
  device?: EmenuDevice;
  /** 菜单叫什么（菜单编号 → 「午餐」，2026-12-16 每份菜单的氛围大图）；不给时写「菜单 3」 */
  menuNames?: Readonly<Record<string, string>>;
}

/** 图片在目标平板上被拉大超过这么多倍就提醒（拉大 1.5 倍以内肉眼看不太出来） */
export const IMAGE_UPSCALE_WARN = 1.5;

const MB = 1024 * 1024;

/**
 * 字和底色要多大的对比（WCAG）：正文 4.5:1；大字 3:1——24 号以上，或 18.66 号以上的粗体（700 以上）。
 * 8.1.1 的平板菜单原来只查 24 号以下的正文，大字不查；8.1.2 起大字也查 3:1。
 */
function contrastNeeded(size: number, weight: number): 4.5 | 3 {
  return size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
}

/** 发布前的检查：红的不改不能发布，黄的提醒 */
export function checkStudioDoc(doc: StudioDoc, ctx: StudioCheckContext = {}): StudioIssue[] {
  const def = STUDIO_SURFACE_DEFS[doc.surface];
  const issues: StudioIssue[] = validateStudioDoc(doc);
  const add = (level: StudioIssue['level'], message: string, screen?: string, nodeId?: string) => issues.push({ level, message, screen, nodeId });
  for (const screenDef of def.screens) {
    const s = doc.screens[screenDef.key];
    const nodes = s?.nodes ?? [];
    const top: StudioNode[] = nodes;
    // 必需的功能块：在、看得见
    for (const b of Object.values(def.blocks)) {
      if (!b.required || !b.screens.includes(screenDef.key)) continue;
      const n = top.find((x): x is StudioBlockNode => x.type === 'block' && x.block === b.key);
      if (!n) add('error', `${screenDef.label}缺了「${b.label}」：从左边「插入 → 功能块」加回来`, screenDef.key);
      // 2026-12-12 起必需的块「删除」就是藏起来（图层里点眼睛显示回来）；藏起来照样起作用的（版权行的长按退出、待确认提示）不算错
      else if (n.hidden ? !b.hiddenStill : n.opacity < 0.05) add('error', `${screenDef.label}的「${b.label}」被隐藏了：客人看不到、点不到`, screenDef.key, n.id);
    }
    const screenBg = resolveColor(doc, s?.background ?? screenDef.background) ?? resolveColor(doc, '$bg');
    const height = s?.height ?? def.size.h;
    walkNodes(nodes, (n, _depth, parent) => {
      if (n.hidden) return;
      // 跟着的版式已经没有了（2026-12-19）：平板上哪一页都不画它（衍生版式编号 var_… 也要核对还在 doc.layouts 里）
      if (isLayoutNode(n)) {
        const pv = parseVariantLayout(n.onLayout);
        const alive = pv ? doc.layouts?.[pv.id]?.base === pv.base : isGridLayout(n.onLayout) ? !!doc.grids?.[n.onLayout] : isEmenuLayout(n.onLayout) || !!doc.layouts?.[n.onLayout];
        if (!alive) add('warn', `「${n.name || n.id}」跟着的那种版式已经删掉了，平板上哪一页都不显示：删掉它，或在右边「放在哪」改成每一页都有`, screenDef.key, n.id);
      }
      // 整块在画布外面（整屏自动排列时不看 x / y）
      if (!parent && !isFlow(s?.layout) && (n.x >= def.size.w || n.y >= height || n.x + n.w <= 0 || n.y + n.h <= 0))
        add('warn', `「${n.name || n.id}」整块在画布外面，${def.kind === 'tablet' ? '平板' : '手机'}上看不到`, screenDef.key, n.id);
      if (n.type === 'image' && ctx.assets) {
        const size = ctx.assets.get(n.asset);
        if (size === undefined) add('error', `「${n.name || n.id}」用的图片不在素材库里`, screenDef.key, n.id);
        else if (size > MB) add('warn', `「${n.name || n.id}」的图片大于 1 MB，平板打开会慢一些`, screenDef.key, n.id);
      }
      if (n.type === 'image' && def.kind === 'tablet' && ctx.device && ctx.assetDims) {
        const dim = ctx.assetDims.get(n.asset);
        const zoom = n.zoom ?? 1;
        const up = dim ? imageUpscale(ctx.device, dim, n, n.fit, zoom) : 0;
        if (dim && up > IMAGE_UPSCALE_WARN) {
          const k = deviceStage(ctx.device).devicePerDesign * zoom;
          add(
            'warn',
            `「${n.name || n.id}」的图片只有 ${dim.w} × ${dim.h}，在${ctx.device.label}（${ctx.device.px.w} × ${ctx.device.px.h}）上要拉大 ${up.toFixed(1)} 倍，会发糊：这么大的框建议换一张至少 ${Math.ceil(n.w * k)} × ${Math.ceil(n.h * k)} 的图`,
            screenDef.key,
            n.id,
          );
        }
      }
      if (n.type === 'text') {
        if (ctx.langSwitch && n.text.zh.trim() && !n.text.en.trim() && (!def.enOnly || emenuHasZh(n.text.zh)))
          add('warn', `「${n.name || n.text.zh.slice(0, 10)}」没填英文：切到 EN 时${def.enOnly ? '不显示（英文页面不留中文）' : '显示中文'}`, screenDef.key, n.id);
        const fg = resolveColor(doc, n.color);
        const bg = resolveColor(doc, n.fill) ?? (parent ? resolveColor(doc, parent.fill) : null) ?? screenBg;
        const ratio = fg && bg ? contrastRatio(fg, bg) : null;
        const need = contrastNeeded(n.size, n.weight);
        if (ratio !== null && ratio < need)
          add('warn', `「${n.name || n.text.zh.slice(0, 10)}」字和底色对比不够（${ratio.toFixed(1)}:1，${need === 3 ? '大字' : '正文'}要 ${need}:1），可能看不清`, screenDef.key, n.id);
      }
      if (n.type === 'block') {
        const b: StudioBlockDef | undefined = def.blocks[n.block];
        // 等比缩放的能点的块（中 | EN）缩得比默认小：点按区域跟着变小
        if (b?.tap && b.resize === 'scale' && n.w < b.size.w - 0.5) add('warn', `「${b.label}」比默认的小，客人可能点不准`, screenDef.key, n.id);
      }
      if (n.type === 'button') {
        const label = n.name || n.text.zh.slice(0, 10) || '按钮';
        // 自动排列里跟内容走的边量不出来，只看固定的
        const fixedW = !n.sizing || n.sizing.w === 'fixed';
        const fixedH = !n.sizing || n.sizing.h === 'fixed';
        if ((fixedW && n.w < 44) || (fixedH && n.h < 44)) add('warn', `「${label}」比 44×44 小，手指可能点不准`, screenDef.key, n.id);
        if (ctx.langSwitch && n.text.zh.trim() && !n.text.en.trim() && (!def.enOnly || emenuHasZh(n.text.zh)))
          add('warn', `「${label}」没填英文：切到 EN 时${def.enOnly ? '不显示（英文页面不留中文）' : '显示中文'}`, screenDef.key, n.id);
        const fg = resolveColor(doc, n.color);
        const bg = resolveColor(doc, n.fill) ?? (parent ? resolveColor(doc, parent.fill) : null) ?? screenBg;
        const ratio = fg && bg ? contrastRatio(fg, bg) : null;
        const need = contrastNeeded(n.size, n.weight);
        if (ratio !== null && ratio < need) add('warn', `「${label}」字和底色对比不够（${ratio.toFixed(1)}:1，要 ${need}:1），可能看不清`, screenDef.key, n.id);
        if (!n.action && def.actions.length) add('warn', `「${label}」还没设「点了做什么」，点了没反应`, screenDef.key, n.id);
      }
    });
  }
  // 顶栏（8.1.6，QZ8）：改过的顶栏里两块叠在一起（按登记的大小算；手牌里的字长了还会往外长）提醒一下
  const head = def.templates?.(EMENU_HEADER_LAYOUT);
  if (head && doc.templates?.[EMENU_HEADER_LAYOUT]) {
    for (const mode of ['design', 'big'] as const) {
      const boxes = head.slots.map((slot) => ({ slot, p: slotSpot(resolveSlot(slot, doc.templates?.[EMENU_HEADER_LAYOUT]?.[slot.key]), mode) }));
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          const ox = Math.min(a.p.x + a.p.w, b.p.x + b.p.w) - Math.max(a.p.x, b.p.x);
          const oy = Math.min(a.p.y + a.p.h, b.p.y + b.p.h) - Math.max(a.p.y, b.p.y);
          if (ox > 0.5 && oy > 0.5)
            issues.push({
              level: 'warn',
              message: `顶栏里「${a.slot.label}」与「${b.slot.label}」${mode === 'big' ? '在放大一档里' : ''}叠在一起了：客人可能点错`,
              screen: 'menu',
              target: { layout: EMENU_HEADER_LAYOUT, slot: b.slot.key, mode },
            });
        }
      }
    }
  }
  // 排版（8.4.x，需求八）：越界、重叠、没对齐、同层级字号不统一，指到具体的块
  if (def.templates) for (const i of emenuLayoutIssues(doc, ctx.pageNames)) issues.push({ level: 'warn', message: i.message, screen: 'menu', target: i.target });
  // 每份菜单的氛围大图（2026-12-16，docs/EMENU_STUDIO_1216.md 第 3 节）：图在素材库里、别太大、在目标平板上不发糊；点了跳到起始页的氛围大图
  const coverNode = (doc.screens.start?.nodes ?? []).find((n): n is StudioBlockNode => n.type === 'block' && n.block === 'start.cover');
  for (const [menuId, c] of Object.entries(doc.menuCovers ?? {})) {
    const who = `「${ctx.menuNames?.[menuId] ?? `菜单 ${menuId}`}」的氛围大图`;
    if (ctx.assets) {
      const size = ctx.assets.get(c.asset);
      if (size === undefined) add('error', `${who}不在素材库里：在起始页选中氛围大图，换一张或用回默认`, 'start', coverNode?.id);
      else if (size > MB) add('warn', `${who}大于 1 MB，平板打开会慢一些`, 'start', coverNode?.id);
    }
    const dim = ctx.device && ctx.assetDims ? ctx.assetDims.get(c.asset) : undefined;
    if (dim && ctx.device && coverNode) {
      const zoom = c.zoom ?? 1;
      const up = imageUpscale(ctx.device, dim, coverNode, 'cover', zoom);
      if (up > IMAGE_UPSCALE_WARN) add('warn', `${who}只有 ${dim.w} × ${dim.h}，在${ctx.device.label}上要拉大 ${up.toFixed(1)} 倍，会发糊`, 'start', coverNode.id);
    }
  }
  return issues;
}

/** 与键的先后无关的 JSON（库里的 jsonb 会重排键，不能直接比 JSON.stringify） */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** 两份版面哪几屏改了（主题改了算「主题」）：发布记录里写 */
export function changedScreens(before: StudioDoc | null, after: StudioDoc): string[] {
  const def = STUDIO_SURFACE_DEFS[after.surface];
  const out: string[] = [];
  if (!before || canonicalJson(before.theme) !== canonicalJson(after.theme)) out.push('theme');
  for (const s of def.screens) if (!before || canonicalJson(before.screens[s.key] ?? null) !== canonicalJson(after.screens[s.key] ?? null)) out.push(s.key);
  // 卡片模板与菜的几种样子（8.1.2）：改过、或恢复了默认
  const cards = (d: StudioDoc | null) => canonicalJson({ templates: d?.templates ?? null, dishStates: d?.dishStates ?? null, pages: d?.pages ?? null, layouts: d?.layouts ?? null });
  if (cards(before) !== cards(after)) out.push('templates');
  // 组件（8.1.2）：改了组件，用到它的屏也跟着变；这里单记一项
  if (canonicalJson(before?.components ?? null) !== canonicalJson(after.components ?? null)) out.push('components');
  return out;
}

/** 屏、主题的中文名（发布记录、版本列表里显示） */
export function screenLabel(surface: StudioDoc['surface'], key: string): string {
  if (key === 'theme') return '主题';
  if (key === 'templates') return '卡片模板';
  if (key === 'components') return '组件';
  if (key.startsWith('@')) return '组件';
  return STUDIO_SURFACE_DEFS[surface].screens.find((s) => s.key === key)?.label ?? key;
}

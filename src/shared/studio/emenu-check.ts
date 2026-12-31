// 版面检查里的排版项（8.4.x，《工作台元素自由编辑需求》需求八，docs/STUDIO_FREE_EDIT.md 第 6 节）：
// 越界（出了页面安全边，说清哪个方向、多少）、重叠、没对齐（差一点点没对上）、同层级字号不统一，每一条都指到具体的块（与元素）。
// 只查改过的块（设计稿原来的位置是量出来的，有几处故意贴着、压着安全边一点）；两档、整种版式与单独改过的每一页都查。
// 文字块的高按登记的框算（跟内容走的实际高度在工作台画布上量，画布上另标）。
// 2026-12-12 起任何元素都能删（藏起来，《品牌部工作台优化需求》第 2 条）：删掉了客人要用的（菜名、价格、加号，顶栏的分类、搜索、订单、
// 手牌、中英切换）也在这里提醒一句（黄的，不拦发布；docs/EMENU_STUDIO_1212.md 第 3 节）。

import { EMENU_LAYOUTS, isEmenuLayout, isGridLayout, isStdLayout, variantLayoutKey, type EmenuLayout } from '../emenu';
import type { StudioDoc } from './format';
import { EMENU_HEADER_LAYOUT, EMENU_HEADER_TEMPLATE, emenuTemplate, resolveSlot, slotSpot, type EmenuSlotDef, type EmenuSlotMode, type ResolvedSlot } from './emenu-templates';
import { effectiveOverride, pageSlots, partDefs, partOf, scopeVariant, type EmenuScope } from './emenu-edit';
import { layoutName } from './emenu-grids';

/** 检查指到的地方：哪种版式（或顶栏）、哪一块、哪个元素、哪一页、哪一档 */
export interface StudioIssueTarget {
  layout: string;
  slot: string;
  part?: string;
  page?: string;
  mode?: EmenuSlotMode;
  /** 新增的哪一种版式（2026-12-15；layout 是它的基础版式）：整种的那一条才写，单独改过的一页按那一页用的 */
  variant?: string;
}

interface LayoutIssue {
  message: string;
  target: StudioIssueTarget;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 页面的安全边（与工作台画布上吸附的一样）：左右各留 40，顶栏下面到翻页圆点上面 */
export const EMENU_SAFE = { left: 40, right: 984, top: 102, bottom: 728 } as const;
/** 顶栏的安全边：左右各留 40 */
const HEAD_SAFE = { left: 40, right: 984, top: 0, bottom: 102 } as const;
/** 放大一档整块放大的倍数（= 平板 stage.tsx 的 BIG.dish、BIG.row） */
const BIG_DISH = 1.4;
const BIG_ROW = 1.35;

/** 一块在一档里大致占的地方：照片就是框；文字按登记的框（放大一档整块放大） */
function boxOf(r: ResolvedSlot, mode: EmenuSlotMode): Box {
  const p = slotSpot(r, mode);
  const big = mode === 'big';
  const k = r.def.kind === 'text' || r.def.kind === 'intro' ? (big && r.def.kind === 'text' ? BIG_DISH : 1) : r.def.kind === 'row' || r.def.kind === 'title' ? (big ? BIG_ROW : 1) : 1;
  const w = r.def.kind === 'row' || r.def.kind === 'title' ? p.w * k : p.w;
  const h = p.h * k;
  return { x: p.x, y: p.bottom !== undefined ? p.bottom - h : p.y, w, h };
}

const overlap = (a: Box, b: Box) => ({ x: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), y: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) });
const f1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');

/**
 * 出了安全边的方向与多少（中文：左 3.2、下 10）。base 是这一块在设计稿里原来的框：设计稿本来就压着安全边一点的方向，
 * 没比原来出得更多不报（文字陈列的一行原来就超出右边 3 个像素，往下挪一点不该报越界）
 */
function outside(b: Box, safe: { left: number; right: number; top: number; bottom: number }, base?: Box): string[] {
  const out: string[] = [];
  const by = (x: Box) => [safe.left - x.x, x.x + x.w - safe.right, safe.top - x.y, x.y + x.h - safe.bottom];
  const now = by(b);
  const was = base ? by(base) : [0, 0, 0, 0];
  ['左', '右', '上', '下'].forEach((dir, i) => {
    if (now[i]! > 0.5 && now[i]! > Math.max(0, was[i]!) + 0.5) out.push(`${dir} ${f1(now[i]!)}`);
  });
  return out;
}

/** 一道菜里客人要用的元素：藏了以后客人怎么样 */
const GUEST_PARTS: Readonly<Record<string, string>> = { name: '看不到菜名', price: '看不到价', plus: '点不到加号' };
/** 顶栏里客人要用的块：藏了以后客人怎么样（字标不算） */
const GUEST_HEAD: Readonly<Record<string, string>> = {
  cats: '客人换不了分类',
  lang: '客人切换不了中英文',
  search: '客人搜不了菜',
  order: '客人打不开订单、下不了单',
  tag: '客人看不到、改不了手牌号',
};

/** 同类的块（照片与照片、文字与文字）才比对没对齐 */
const sameKind = (a: EmenuSlotDef, b: EmenuSlotDef) => a.kind === b.kind || (a.kind === 'text' && b.kind === 'row');

/** 页的编号（分类编号-第几页，从 0 起）写成人看的：给了名字用名字 */
function pageLabel(page: string, names?: Readonly<Record<string, string>>): string {
  if (names?.[page]) return names[page];
  const [cat, no] = page.split('-');
  return `分类 ${cat} · 第 ${Number(no) + 1} 页`;
}

function scopeIssues(doc: StudioDoc, layout: EmenuLayout, page: string | undefined, out: LayoutIssue[], names?: Readonly<Record<string, string>>, variant?: string) {
  const scope: EmenuScope = { layout, page, variant };
  // 衍生版式（2026-12-15 / 2026-12-22 统一）写它自己的名字；用它的页也是
  const v = scopeVariant(doc, scope);
  const label = (v && doc.layouts?.[v]?.name) || layoutName(doc, layout);
  const where = page ? `「${label}」单独改过的一页（${pageLabel(page, names)}）` : `「${label}」`;
  const defs = emenuTemplate(layout)?.slots ?? [];
  const items = defs.map((def) => {
    const o = effectiveOverride(doc, scope, def.key);
    // 单独改过的一页只算这一页里改的（版式里改的在版式那一条里报）
    const own = page ? pageSlots(doc.pages, page, layout)?.[def.key] : v ? doc.layouts?.[v]?.slots[def.key] : doc.templates?.[layout]?.[def.key];
    return { def, r: resolveSlot(def, o), base: resolveSlot(def, undefined), changed: !!own && Object.keys(own).length > 0, own };
  });
  const shown = items.filter((x) => !x.r.hidden);
  // 删掉（藏起来）了客人要用的：一道菜的文字整块，或里面的菜名、价格、加号。单独改过的一页只报这一页自己藏的
  for (const x of items) {
    if (x.def.kind !== 'text' && x.def.kind !== 'row') continue;
    if (x.r.hidden) {
      if (x.own?.hidden)
        out.push({ message: `${where}「${x.def.label}」整块删掉（藏起来）了：客人在这里看不到菜名、价格，点不到加号`, target: { layout, ...(variant ? { variant } : {}), slot: x.def.key, page } });
      continue;
    }
    const lost = partDefs(x.def).filter((p) => p.key in GUEST_PARTS && x.r.parts?.[p.key]?.hidden && x.own?.parts?.[p.key]?.hidden);
    if (lost.length)
      out.push({
        message: `${where}「${x.def.label}」的${lost.map((p) => `「${p.label}」`).join('')}删掉（藏起来）了：客人在这里${lost.map((p) => GUEST_PARTS[p.key]).join('、')}`,
        target: { layout, ...(variant ? { variant } : {}), slot: x.def.key, part: lost[0]!.key, page },
      });
    // 加号按菜名位置大幅手拖（2026-12-31）：换菜、菜名长短不同或介绍换行容易乱飞或压价格，提醒改用「跟价格」
    const ownPlus = x.own?.parts?.plus;
    if (ownPlus) {
      const plusD = partOf(x.r, 'plus', false);
      const plusB = partOf(x.r, 'plus', true);
      const drifted = (p: ReturnType<typeof partOf>) => !!p && !p.hidden && p.anchor !== 'price' && (Math.abs(p.dx ?? 0) > 30 || Math.abs(p.dy ?? 0) > 24);
      const dDrift = drifted(plusD) && (ownPlus.design?.dx !== undefined || ownPlus.design?.dy !== undefined);
      const bDrift = drifted(plusB) && (ownPlus.big?.dx !== undefined || ownPlus.big?.dy !== undefined || ownPlus.design?.dx !== undefined || ownPlus.design?.dy !== undefined);
      if (dDrift || bDrift) {
        out.push({
          message: `${where}「${x.def.label}」的「加号」相对菜名偏移较大，换菜或介绍换行时容易错位；建议在右侧改用「跟价格」`,
          target: { layout, ...(variant ? { variant } : {}), slot: x.def.key, part: 'plus', page, ...(dDrift ? {} : { mode: 'big' as const }) },
        });
      }
    }
  }
  // 越界：两档出得一样时只报一条
  for (const x of shown) {
    if (!x.changed) continue;
    const d = outside(boxOf(x.r, 'design'), EMENU_SAFE, boxOf(x.base, 'design')).join('、');
    const b = outside(boxOf(x.r, 'big'), EMENU_SAFE, boxOf(x.base, 'big')).join('、');
    if (d && d === b) out.push({ message: `${where}「${x.def.label}」超出页面安全边（两档）：${d}`, target: { layout, ...(variant ? { variant } : {}), slot: x.def.key, page } });
    else {
      if (d) out.push({ message: `${where}「${x.def.label}」超出页面安全边：${d}`, target: { layout, ...(variant ? { variant } : {}), slot: x.def.key, page, mode: 'design' } });
      if (b) out.push({ message: `${where}「${x.def.label}」（放大一档）超出页面安全边：${b}`, target: { layout, ...(variant ? { variant } : {}), slot: x.def.key, page, mode: 'big' } });
    }
  }
  for (const mode of ['design', 'big'] as const) {
    const tier = mode === 'big' ? '（放大一档）' : '';
    for (let i = 0; i < shown.length; i++) {
      for (let j = i + 1; j < shown.length; j++) {
        const a = shown[i]!;
        const b = shown[j]!;
        if (!a.changed && !b.changed) continue;
        const A = boxOf(a.r, mode);
        const B = boxOf(b.r, mode);
        const o = overlap(A, B);
        const o0 = overlap(boxOf(a.base, mode), boxOf(b.base, mode));
        const target = { layout, ...(variant ? { variant } : {}), slot: (b.changed ? b : a).def.key, page, mode };
        if (o.x > 1 && o.y > 1 && !(o0.x > 1 && o0.y > 1)) {
          out.push({ message: `${where}「${a.def.label}」与「${b.def.label}」${tier}重叠了（${f1(o.x)} × ${f1(o.y)}）`, target });
          continue;
        }
        if (!sameKind(a.def, b.def)) continue;
        const edges: [string, number][] = [
          ['左边', B.x - A.x],
          ['右边', B.x + B.w - (A.x + A.w)],
          ['上沿', B.y - A.y],
          ['下沿', B.y + B.h - (A.y + A.h)],
        ];
        const miss = edges.find(([, d]) => Math.abs(d) > 0.5 && Math.abs(d) < 4);
        if (miss) out.push({ message: `${where}「${a.def.label}」与「${b.def.label}」${tier}${miss[0]}差 ${f1(Math.abs(miss[1]))}，没对齐`, target });
      }
    }
  }
  // 同层级字号不统一：同一种块里同一个元素（几道菜的菜名、价格……）字号要一样。两档一样时只报一条；
  // 单独改过的一页只在这一页改过这个元素的字号时报（版式里就不统一的在版式那一条里报）
  for (const kind of ['text', 'row'] as const) {
    const same = shown.filter((x) => x.def.kind === kind);
    if (same.length < 2) continue;
    for (const p of partDefs(same[0]!.def)) {
      if (!p.text) continue;
      if (page && !same.some((x) => x.own?.parts?.[p.key]?.design?.size !== undefined || x.own?.parts?.[p.key]?.big?.size !== undefined)) continue;
      const sizes = (big: boolean) => same.map((x) => partOf(x.r, p.key, big)?.size);
      const d = sizes(false);
      const b = sizes(true);
      const report = (list: (number | undefined)[], tier: string, mode?: 'design' | 'big') => {
        if (new Set(list).size < 2) return;
        const odd = same.find((_x, i) => list[i] !== undefined) ?? same[0]!;
        out.push({
          message: `${where}${tier}几道菜的「${p.label}」字号不统一（${list.map((s) => (s === undefined ? '默认' : f1(s))).join(' / ')}）`,
          target: { layout, ...(variant ? { variant } : {}), slot: odd.def.key, part: p.key, page, mode },
        });
      };
      if (d.every((v, i) => v === b[i])) report(d, '');
      else {
        report(d, '', 'design');
        report(b, '（放大一档）', 'big');
      }
    }
  }
}

/** 顶栏：改过的块出了左右安全边（上下出了顶栏那一条是存不进去的，见 validateStudioDoc） */
function headerIssues(doc: StudioDoc, out: LayoutIssue[]) {
  const o = doc.templates?.[EMENU_HEADER_LAYOUT];
  if (!o) return;
  for (const def of EMENU_HEADER_TEMPLATE.slots) {
    if (!o[def.key]) continue;
    const r = resolveSlot(def, o[def.key]);
    if (r.hidden) {
      const why = GUEST_HEAD[def.key];
      if (why) out.push({ message: `顶栏「${def.label}」删掉（藏起来）了：${why}`, target: { layout: EMENU_HEADER_LAYOUT, slot: def.key } });
      continue;
    }
    const text = def.key === 'cats' ? 'main' : def.key === 'tag' ? 'text' : null;
    if (text && r.parts?.[text]?.hidden)
      out.push({
        message: `顶栏「${def.label}」的「${partDefs(def).find((p) => p.key === text)?.label ?? text}」删掉（藏起来）了：${def.key === 'cats' ? '客人看不到分类名' : '客人看不到手牌号'}`,
        target: { layout: EMENU_HEADER_LAYOUT, slot: def.key, part: text },
      });
    for (const mode of ['design', 'big'] as const) {
      const p = slotSpot(r, mode);
      const p0 = slotSpot(resolveSlot(def, undefined), mode);
      const dirs = outside({ x: p.x, y: p.y, w: p.w, h: p.h }, HEAD_SAFE, { x: p0.x, y: p0.y, w: p0.w, h: p0.h });
      if (dirs.length)
        out.push({ message: `顶栏「${def.label}」${mode === 'big' ? '（放大一档）' : ''}超出页面安全边：${dirs.join('、')}`, target: { layout: EMENU_HEADER_LAYOUT, slot: def.key, mode } });
    }
  }
}

/** 版面里所有版式（两档、单独改过的每一页）与顶栏的排版问题 */
export function emenuLayoutIssues(doc: StudioDoc, pageNames?: Readonly<Record<string, string>>): LayoutIssue[] {
  const out: LayoutIssue[] = [];
  if (!doc.templates && !doc.pages && !doc.layouts) return out;
  // 11 种照设计稿的先后，自定义版式（2026-12-16）跟在后面
  const grids = Object.keys(doc.templates ?? {}).filter(isGridLayout);
  for (const layout of [...EMENU_LAYOUTS, ...grids]) if (doc.templates?.[layout]) scopeIssues(doc, layout, undefined, out);
  for (const [id, l] of Object.entries(doc.layouts ?? {})) {
    if (isStdLayout(l.base)) scopeIssues(doc, variantLayoutKey(l.base, id), undefined, out);
    else if (isEmenuLayout(l.base)) scopeIssues(doc, l.base, undefined, out, undefined, id);
  }
  for (const [page, p] of Object.entries(doc.pages ?? {})) if (isEmenuLayout(p.layout)) scopeIssues(doc, p.layout, page, out, pageNames);
  headerIssues(doc, out);
  return out;
}

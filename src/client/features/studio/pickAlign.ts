// 卡片模板里按住 Ctrl（Mac 是 ⌘）多选、按参考对齐（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 1 条，docs/EMENU_STUDIO_1211.md 第 1 节）：
// 同一页里不同菜的元素（几道菜的菜名、价格……）或整块，一起选中；先选中的那一个是参考，左对齐、左右居中、右对齐（还有上下居中）都对到它，
// 它自己不动。选中的一项写成「块」（a.photo）或「块/元素」（a.text/name）。
//
// 挪的写法与画布上拖一样：整块用 moveSlotBy（两档联动时另一档按另一档自己的位置对齐，与原来的 alignDoc 一样），
// 元素用 partMove（块里面的像素，按量到的放大倍数换算；两档联动时另一档挪同样的距离）；不能单独挪的元素（小标题的中英文、介绍……）挪它所在的整块。
// 锁了的、藏起来的不挪。

import { effectiveOverride, editSlot, EMENU_ALL_TEMPLATES, EMENU_HEADER_LAYOUT, findPartDef, partMove, resolveSlot, slotSpot, type StudioDoc } from '@shared/studio';
import { round1, type Box } from './model';
import { alignMid, alignPlan, type AlignHow } from './snapping';
import { moveSlotBy, splitPick, pickId, type PartBox, type TplEditor } from './tplEditor';

/** 现在选中的几项（第一项是参考：先选中的那个） */
export const picksOf = (tpl: Pick<TplEditor, 'slot' | 'part' | 'extra'>): string[] => (tpl.slot ? [pickId(tpl.slot, tpl.part), ...tpl.extra] : []);

/** 一项的名字：「第二道菜 · 菜名」 */
export function pickLabel(layout: string, id: string): string {
  const { slot, part } = splitPick(id);
  const def = EMENU_ALL_TEMPLATES[layout]?.slots.find((x) => x.key === slot);
  if (!def) return id;
  const pd = part ? findPartDef(def, part) : undefined;
  return pd ? `${def.label} · ${pd.label}` : def.label;
}

/** 一项现在挪不挪得动（锁了、藏起来了的不挪）：给回挪不动的原因，挪得动为 null */
export function pickBlocked(d: StudioDoc, tpl: Pick<TplEditor, 'scope' | 'layout'>, id: string): string | null {
  const { slot, part } = splitPick(id);
  const def = EMENU_ALL_TEMPLATES[tpl.layout]?.slots.find((x) => x.key === slot);
  if (!def) return '不在这种版式里';
  const s = resolveSlot(def, effectiveOverride(d, tpl.scope, slot));
  if (s.hidden) return '藏起来了';
  if (s.locked || (part && s.parts?.[part]?.locked)) return '锁定了';
  return null;
}

/**
 * 按参考对齐、等距：picks 的第一项是参考。boxes 是整块量到的框，parts 是元素量到的框（键都是 pickId）。
 * 只有整块时照原来的 alignDoc（两档联动时另一档按它自己的位置再对一遍）；有元素时按这一档量到的算，两档联动时另一档挪同样的距离
 */
export function alignPicks(
  d: StudioDoc,
  tpl: Pick<TplEditor, 'scope' | 'layout'>,
  picks: readonly string[],
  boxes: ReadonlyMap<string, Box> | null,
  parts: ReadonlyMap<string, PartBox> | null,
  how: AlignHow,
  mode: 'design' | 'big',
  sync: boolean,
): StudioDoc {
  const ref = picks[0];
  const at = new Map<string, Box>();
  for (const id of picks) {
    const { part } = splitPick(id);
    const b = part ? parts?.get(id)?.box : boxes?.get(id);
    if (b) at.set(id, b);
  }
  if (at.size < 2 && how !== 'vcenter') return d;
  const anchor = ref && at.has(ref) ? ref : undefined;
  if (picks.every((id) => !splitPick(id).part)) return alignDoc(d, tpl, at, how, mode, sync, anchor);
  let out = d;
  const movedSlots = new Set<string>();
  for (const [id, mv] of alignPlan(at, how, alignMid(tpl.layout === EMENU_HEADER_LAYOUT), anchor)) {
    if (pickBlocked(out, tpl, id)) continue;
    const { slot, part } = splitPick(id);
    const def = EMENU_ALL_TEMPLATES[tpl.layout]?.slots.find((x) => x.key === slot);
    if (!def) continue;
    const pd = part ? findPartDef(def, part) : undefined;
    if (pd?.move) {
      const k = parts?.get(id)?.k || 1;
      out = editSlot(out, tpl.scope, slot, (o) => partMove(o, part!, mode, round1(mv.dx / k), round1(mv.dy / k), sync));
    } else if (!movedSlots.has(slot)) {
      // 整块，或不能单独挪的元素：挪它所在的整块（同一块只挪一次）
      movedSlots.add(slot);
      out = moveSlotBy(out, tpl.scope, slot, mode, mv.dx, mv.dy, sync);
    }
  }
  return out;
}

/**
 * 整块的对齐、等距（需求六，原来写在 elementPanel.tsx）：这一档按量到的对齐；两档联动时另一档按它自己的位置（由这一档的框按比例换算）再对一遍。
 * ref：参考（先选中的那一块，2026-12-11），对齐到它；不给照原来的（对到几块最左、最右、合起来的中线）
 */
export function alignDoc(d: StudioDoc, tpl: Pick<TplEditor, 'scope' | 'layout'>, boxes: ReadonlyMap<string, Box>, how: AlignHow, mode: 'design' | 'big', sync: boolean, ref?: string): StudioDoc {
  const mid = alignMid(tpl.layout === EMENU_HEADER_LAYOUT);
  let out = d;
  for (const [k, mv] of alignPlan(boxes, how, mid, ref)) out = moveSlotBy(out, tpl.scope, k, mode, mv.dx, mv.dy, false);
  if (!sync) return out;
  const other = mode === 'design' ? 'big' : 'design';
  const ob = new Map<string, Box>();
  for (const [k, b] of boxes) {
    const def = EMENU_ALL_TEMPLATES[tpl.layout]?.slots.find((x) => x.key === k);
    if (!def) continue;
    const s = resolveSlot(def, effectiveOverride(d, tpl.scope, k));
    const sc = slotSpot(s, mode);
    const so = slotSpot(s, other);
    const r = sc.w > 0 ? so.w / sc.w : 1;
    const top = (p: typeof sc) => (p.bottom !== undefined ? p.bottom - p.h : p.y);
    const w = b.w * r;
    // 手牌：原样一档左边贴住、放大一档右边贴住（字长了往另一边长），按贴住的那一边换算
    const x = def.kind === 'tag' && other === 'big' ? so.x + so.w - w : def.kind === 'tag' ? so.x : so.x + (b.x - sc.x) * r;
    ob.set(k, { x, y: top(so) + (b.y - top(sc)) * r, w, h: b.h * r });
  }
  for (const [k, mv] of alignPlan(ob, how, mid, ref)) out = moveSlotBy(out, tpl.scope, k, other, mv.dx, mv.dy, false);
  return out;
}

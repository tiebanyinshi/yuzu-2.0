// 工作台卡片模板的吸附、距离与对齐（8.4.x，《工作台元素自由编辑需求》需求六，docs/STUDIO_FREE_EDIT.md 第 5 节）。
// 只有算术，方便单测：
//   · 安全边：页面左右各留 40，顶栏下面到翻页圆点上面（与检查里的「越界」同一条线，EMENU_SAFE）；
//   · 等距吸附：拖着的块在左右（上下）两个相邻块之间，两边空得差不多时吸成一样；
//   · 四边距离：一块四边到最近的相邻块（没有就是安全边）多远，画布上实时标出来；
//   · 对齐、等距均分：选中的几块左对齐 / 右对齐 / 上下居中、横向 / 竖向等距。

import { EMENU_HEADER_MID, EMENU_SAFE } from '@shared/studio';
import type { Box } from './model';

/** 页面的安全边（菜放在里面） */
export const SAFE_BOX: Box = { x: EMENU_SAFE.left, y: EMENU_SAFE.top, w: EMENU_SAFE.right - EMENU_SAFE.left, h: EMENU_SAFE.bottom - EMENU_SAFE.top };

/** 一条线是不是安全边（吸到安全边上时画布上写「安全边」） */
export function isSafeLine(axis: 'x' | 'y', at: number, safe: Box = SAFE_BOX): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.05;
  return axis === 'x' ? near(at, safe.x) || near(at, safe.x + safe.w) : near(at, safe.y) || near(at, safe.y + safe.h);
}

const overlapY = (a: Box, b: Box) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;
const overlapX = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5;

export interface SideGap {
  /** 线从哪到哪（横的是 x，竖的是 y） */
  from: number;
  to: number;
  /** 到的是相邻的块还是安全边 */
  kind: 'block' | 'safe';
}

/** 一块四边到最近的东西多远：左右找上下有重叠的块，上下找左右有重叠的块，都没有就到安全边 */
export function sideGaps(b: Box, others: readonly Box[], safe: Box = SAFE_BOX): Record<'left' | 'right' | 'top' | 'bottom', SideGap> {
  const r = b.x + b.w;
  const btm = b.y + b.h;
  let left: SideGap = { from: safe.x, to: b.x, kind: 'safe' };
  let right: SideGap = { from: r, to: safe.x + safe.w, kind: 'safe' };
  let top: SideGap = { from: safe.y, to: b.y, kind: 'safe' };
  let bottom: SideGap = { from: btm, to: safe.y + safe.h, kind: 'safe' };
  for (const o of others) {
    if (overlapY(b, o)) {
      if (o.x + o.w <= b.x + 0.5 && o.x + o.w > left.from) left = { from: o.x + o.w, to: b.x, kind: 'block' };
      if (o.x >= r - 0.5 && o.x < right.to) right = { from: r, to: o.x, kind: 'block' };
    }
    if (overlapX(b, o)) {
      if (o.y + o.h <= b.y + 0.5 && o.y + o.h > top.from) top = { from: o.y + o.h, to: b.y, kind: 'block' };
      if (o.y >= btm - 0.5 && o.y < bottom.to) bottom = { from: btm, to: o.y, kind: 'block' };
    }
  }
  return { left, right, top, bottom };
}

/**
 * 出了安全边：「右 12.5、下 3」；没出给 null。base 是设计稿原来的框：原来就压着安全边一点的方向，没比原来出得更多不算
 * （与检查里的「越界」一样）
 */
export function safeOverflow(b: Box, safe: Box = SAFE_BOX, base?: Box): string | null {
  const f = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
  const by = (x: Box) => [safe.x - x.x, x.x + x.w - safe.x - safe.w, safe.y - x.y, x.y + x.h - safe.y - safe.h];
  const now = by(b);
  const was = base ? by(base) : [0, 0, 0, 0];
  const out = ['左', '右', '上', '下'].flatMap((dir, i) => (now[i]! > 0.5 && now[i]! > Math.max(0, was[i]!) + 0.5 ? [`${dir} ${f(now[i]!)}`] : []));
  return out.length ? out.join('、') : null;
}

/**
 * 等距吸附：拖着的块左右都有相邻块（上下有重叠）时，左右两边的空差得不多（tol 以内）就挪成一样；上下同理。
 * 给回要再挪多少和两段一样长的空（画布上标出来）
 */
export function spacingSnap(b: Box, others: readonly Box[], tol: number): { dx: number; dy: number; marks: { axis: 'x' | 'y'; from: number; to: number }[] } {
  const g = sideGaps(b, others, { x: -1e6, y: -1e6, w: 2e6, h: 2e6 });
  let dx = 0;
  let dy = 0;
  const marks: { axis: 'x' | 'y'; from: number; to: number }[] = [];
  if (g.left.kind === 'block' && g.right.kind === 'block') {
    const a = g.left.to - g.left.from;
    const c = g.right.to - g.right.from;
    if (a > 0 && c > 0 && Math.abs(a - c) <= tol * 2) {
      dx = (c - a) / 2;
      marks.push({ axis: 'x', from: g.left.from, to: g.left.to + dx }, { axis: 'x', from: g.right.from + dx, to: g.right.to });
    }
  }
  if (g.top.kind === 'block' && g.bottom.kind === 'block') {
    const a = g.top.to - g.top.from;
    const c = g.bottom.to - g.bottom.from;
    if (a > 0 && c > 0 && Math.abs(a - c) <= tol * 2) {
      dy = (c - a) / 2;
      marks.push({ axis: 'y', from: g.top.from, to: g.top.to + dy }, { axis: 'y', from: g.bottom.from + dy, to: g.bottom.to });
    }
  }
  return { dx, dy, marks };
}

export type AlignHow = 'left' | 'hcenter' | 'right' | 'vcenter' | 'hspace' | 'vspace';

/**
 * 对齐、等距均分（需求六）：给回每一块要挪多少。left / right：对齐到选中的几块最左 / 最右的边；vcenter：上下居中——
 * 几块时对到它们合起来那一圈的中线，只有一块时对到 mid（顶栏的中线、页面安全区的中线）；hcenter：左右居中，对到合起来那一圈的中线；
 * hspace / vspace：两头的不动、中间的挪到间距一样（至少三块）。
 * ref（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 1 条）：给了参考（先选中的那一个）时，左、右、左右居中、上下居中都对到参考的边或中线，参考自己不动
 */
export function alignPlan(boxes: ReadonlyMap<string, Box>, how: AlignHow, mid?: number, ref?: string): Map<string, { dx: number; dy: number }> {
  const out = new Map<string, { dx: number; dy: number }>();
  const list = [...boxes.entries()];
  if (!list.length) return out;
  const set = (k: string, dx: number, dy: number) => {
    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) out.set(k, { dx, dy });
  };
  const r0 = ref !== undefined ? boxes.get(ref) : undefined;
  if (how === 'left') {
    const x = r0 ? r0.x : Math.min(...list.map(([, b]) => b.x));
    for (const [k, b] of list) set(k, x - b.x, 0);
  } else if (how === 'right') {
    const r = r0 ? r0.x + r0.w : Math.max(...list.map(([, b]) => b.x + b.w));
    for (const [k, b] of list) set(k, r - b.x - b.w, 0);
  } else if (how === 'hcenter') {
    const c = r0 ? r0.x + r0.w / 2 : (Math.min(...list.map(([, b]) => b.x)) + Math.max(...list.map(([, b]) => b.x + b.w))) / 2;
    for (const [k, b] of list) set(k, c - (b.x + b.w / 2), 0);
  } else if (how === 'vcenter') {
    const top = Math.min(...list.map(([, b]) => b.y));
    const btm = Math.max(...list.map(([, b]) => b.y + b.h));
    const c = r0 ? r0.y + r0.h / 2 : list.length === 1 && mid !== undefined ? mid : (top + btm) / 2;
    for (const [k, b] of list) set(k, 0, c - (b.y + b.h / 2));
  } else {
    if (list.length < 3) return out;
    const x = how === 'hspace';
    const pos = (b: Box) => (x ? b.x : b.y);
    const len = (b: Box) => (x ? b.w : b.h);
    const sorted = [...list].sort((a, b) => pos(a[1]) - pos(b[1]));
    const first = sorted[0]![1];
    const last = sorted.at(-1)![1];
    const total = pos(last) + len(last) - pos(first);
    const gap = (total - sorted.reduce((s, [, b]) => s + len(b), 0)) / (sorted.length - 1);
    let at = pos(first) + len(first) + gap;
    for (const [k, b] of sorted.slice(1, -1)) {
      set(k, x ? at - b.x : 0, x ? 0 : at - b.y);
      at += len(b) + gap;
    }
  }
  return out;
}

/** 上下居中只选了一块时对到哪：顶栏的中线、页面安全区的中线 */
export const alignMid = (header: boolean) => (header ? EMENU_HEADER_MID : SAFE_BOX.y + SAFE_BOX.h / 2);

/** 顶栏里等比缩放的块（字标、图标、手牌）最小、最大到默认的几倍 */
export const HEAD_SCALE = { min: 0.5, max: 2.5 } as const;

/**
 * 等比缩放一块（顶栏的字标、图标、手牌）：拉角按拉得多的那个方向算；拉上下边只按竖着拉的量、拉左右边只按横着拉的量
 * （品牌部《工作台需求汇总 1.3》需求 2：字标可以上下拉伸放大缩小、字形不变形）。另一边按宽高比跟着，对边（对角）不动；
 * 高限在默认高 baseH 的 0.5–2.5 倍
 */
export function ratioResize(spot: Box, baseH: number, ratio: number, handle: string, dx: number, dy: number): Box {
  const byX = (handle.includes('e') ? dx : -dx) / ratio;
  const byY = handle.includes('s') ? dy : -dy;
  const grow = handle === 'n' || handle === 's' ? byY : handle === 'e' || handle === 'w' ? byX : Math.abs(byX) > Math.abs(byY) ? byX : byY;
  const h = Math.max(baseH * HEAD_SCALE.min, Math.min(baseH * HEAD_SCALE.max, spot.h + grow));
  const w = h * ratio;
  return { x: handle.includes('w') ? spot.x + spot.w - w : spot.x, y: handle.includes('n') ? spot.y + spot.h - h : spot.y, w, h };
}

/** 面板上输宽或高（需求 2 的宽、高输入框）：另一边按宽高比跟着，高限在默认的 0.5–2.5 倍 */
export function ratioSize(by: 'w' | 'h', v: number, baseH: number, ratio: number): { w: number; h: number } {
  const raw = by === 'w' ? v / ratio : v;
  const h = Math.max(baseH * HEAD_SCALE.min, Math.min(baseH * HEAD_SCALE.max, raw));
  return { w: h * ratio, h };
}

// 一块里面的一个元素（8.4.x，品牌部《工作台元素自由编辑需求》，docs/STUDIO_FREE_EDIT.md）：菜名、英文名、介绍、货币符号、
// 价格、单位、加号……各自的字号、行高、字重、字距、对齐、颜色、宽高与挪动。
//
// 没改过的元素照原来的写法画（同一个元素、同样的样式，只多一个 data-studio-part 给工作台量位置），所以没改过的版面与以前逐像素一致。
// 改过的：原来的位置上留一个看不见的「占位」（同样的字、同样的样式，撑住原来的大小），看得见的那一份叠在占位上、按改动画——
// 所以挪它、放大它都不推动旁边的元素（需求一「修改其中一项不影响其他项」）。

import type { CSSProperties, ElementType, ReactNode } from 'react';
import { colorValue, EMENU_SURFACE, type ResolvedPart } from '@shared/studio';

/** 管「这一块在旁边怎么排」的样式（占位上留着），其余的（字的样子、裁剪）给字 */
const OUTER = new Set([
  'margin',
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
  'flex',
  'flexGrow',
  'flexShrink',
  'flexBasis',
  'alignSelf',
  'position',
  'left',
  'top',
  'right',
  'bottom',
  'width',
  'minWidth',
  'maxWidth',
  'height',
]);

function split(style: CSSProperties): [CSSProperties, CSSProperties] {
  const outer: Record<string, unknown> = {};
  const inner: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(style)) (OUTER.has(k) ? outer : inner)[k] = v;
  return [outer as CSSProperties, inner as CSSProperties];
}

const px = (v: CSSProperties['lineHeight']): number | undefined => (typeof v === 'number' ? v : typeof v === 'string' && v.endsWith('px') ? Number.parseFloat(v) : undefined);

/** 字的样子叠上改动：字号改了、行高没改时行高按比例跟着；行高写的是字号的几倍 */
export function textStyle(base: CSSProperties, ov: ResolvedPart | undefined): CSSProperties {
  if (!ov) return base;
  const out: CSSProperties = { ...base };
  const baseSize = typeof base.fontSize === 'number' ? base.fontSize : undefined;
  const size = ov.size ?? baseSize;
  if (ov.size !== undefined) out.fontSize = ov.size;
  const lh = px(base.lineHeight);
  if (ov.lh !== undefined && size !== undefined) out.lineHeight = `${Math.round(size * ov.lh * 100) / 100}px`;
  else if (ov.size !== undefined && lh !== undefined && baseSize) out.lineHeight = `${Math.round(((lh * ov.size) / baseSize) * 100) / 100}px`;
  if (ov.weight !== undefined) out.fontWeight = ov.weight;
  if (ov.ls !== undefined) out.letterSpacing = `${ov.ls}em`;
  if (ov.align) out.textAlign = ov.align;
  if (ov.color) out.color = colorValue(ov.color, EMENU_SURFACE.cssVar) ?? undefined;
  return out;
}

/** 这个元素有没有改过要另画的项（只锁了的照原样画） */
const changed = (ov: ResolvedPart | undefined): ov is ResolvedPart =>
  !!ov && (ov.hidden || Object.entries(ov).some(([k, v]) => v !== undefined && k !== 'locked' && k !== 'fixedH' && k !== 'hidden' && k !== 'anchor'));

/**
 * 一个元素。id：工作台量位置用的「块/元素」（不在卡片模板里的地方不给）；ov：这一档叠好的改动（没改过不给）；
 * ghost：占位里画的东西（不给就是 children；里面有按钮、测试编号的元素另给一份只有字的，免得同一个按钮出现两次）；
 * block：原来是整行的块（介绍、英文名这种），看得见的那一份与占位一样宽
 */
export function Part({
  id,
  ov,
  as: Tag = 'span',
  className,
  style = {},
  ghost,
  block,
  children,
  ...rest
}: {
  id?: string;
  ov?: ResolvedPart;
  as?: ElementType;
  className?: string;
  style?: CSSProperties;
  ghost?: ReactNode;
  block?: boolean;
  children?: ReactNode;
  [attr: `data-${string}`]: string | undefined;
  role?: string;
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
}) {
  if (!changed(ov)) {
    return (
      <Tag className={className} style={style} data-studio-part={id} {...rest}>
        {children}
      </Tag>
    );
  }
  const [outer, inner] = split(style);
  const fixed = ov.fixedH && ov.h !== undefined;
  const width = ov.w ?? (block || ov.align ? '100%' : 'max-content');
  const visible: CSSProperties = {
    ...textStyle(inner, ov),
    position: 'absolute',
    left: ov.dx ?? 0,
    top: ov.dy ?? 0,
    width,
    ...(ov.w === undefined && !block && outer.maxWidth !== undefined ? { maxWidth: outer.maxWidth } : {}),
    ...(fixed ? { height: ov.h, overflow: 'hidden' } : {}),
  };
  return (
    <Tag style={{ ...outer, position: outer.position === 'absolute' ? 'absolute' : 'relative', display: 'block' }}>
      <Tag aria-hidden className={className?.replace(/\bem-press\b/, '').trim() || undefined} style={{ ...inner, display: inner.display ?? 'block', visibility: 'hidden' }}>
        {ghost ?? children}
      </Tag>
      {!ov.hidden && (
        <Tag className={className} style={visible} data-studio-part={id} {...rest}>
          {children}
        </Tag>
      )}
    </Tag>
  );
}

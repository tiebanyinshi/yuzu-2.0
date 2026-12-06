// 翻页圆点那一块（8.3.x，《工作台元素自由编辑需求》需求一「装饰可缩放」）：默认 14 高；工作台里拉高、拉矮，圆点按比例跟着大、小。
// 平板与工作台的画布用同一个算法（绕这一块的中心缩放，圆点照旧在块里居中）。

import type { CSSProperties } from 'react';

/** 圆点那一行默认的高（与默认版面里「翻页圆点」那一块一样） */
const DOTS_H = 14;

/** h：这一块的高；extra：另外再放大多少（平板放大一档时 1.5） */
export function dotsScale(h: number, extra = 1): CSSProperties {
  const k = (h > 0 ? h / DOTS_H : 1) * extra;
  return Math.abs(k - 1) < 1e-6 ? {} : { transform: `scale(${Math.round(k * 1000) / 1000})` };
}

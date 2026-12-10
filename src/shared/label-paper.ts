// 标签纸（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：浏览器打印（「本机打印」）的标签机按这台电脑设的标签纸尺寸排版，
// 一张标签一页（CSS @page 按标签的宽高）。没设的电脑照旧按 80mm 小票的宽度连着排（8.2.30 杯贴原来的做法）。
// 页面（本机打印设置、杯贴、资产标签、测试标签）与用例共用这一份；尺寸只记在这台电脑的浏览器里，不进数据库。

export interface LabelPaper {
  /** 标签宽（毫米，整数） */
  widthMm: number;
  /** 标签高（毫米，整数；不含两张之间的间隙） */
  heightMm: number;
}

/** 能设的范围（与后台设备登记里标签机的尺寸同一个上限） */
export const LABEL_PAPER_LIMITS = {
  width: { min: 20, max: 120 },
  height: { min: 15, max: 200 },
} as const;

/** 常见的几种：得力 GE231 这类 2 英寸标签机（打印宽度 48 毫米）多用 40 × 30、50 × 30 */
export const LABEL_PAPER_PRESETS: readonly LabelPaper[] = [
  { widthMm: 40, heightMm: 30 },
  { widthMm: 50, heightMm: 30 },
  { widthMm: 50, heightMm: 40 },
  { widthMm: 58, heightMm: 40 },
  { widthMm: 60, heightMm: 40 },
  { widthMm: 70, heightMm: 50 },
];

/** 四边留白（毫米）：标签机多数贴边打不到，左右各留一点 */
export const LABEL_PADDING_MM = 1.5;

const inRange = (n: unknown, r: { min: number; max: number }): n is number => typeof n === 'number' && Number.isInteger(n) && n >= r.min && n <= r.max;

/** 读一份标签纸尺寸（本机存的 JSON、输入框里的数）：不是整数或超出范围的返回 null */
export function parseLabelPaper(raw: unknown): LabelPaper | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { widthMm, heightMm } = raw as Record<string, unknown>;
  const w = typeof widthMm === 'string' && /^\d+$/.test(widthMm.trim()) ? Number(widthMm) : widthMm;
  const h = typeof heightMm === 'string' && /^\d+$/.test(heightMm.trim()) ? Number(heightMm) : heightMm;
  if (!inRange(w, LABEL_PAPER_LIMITS.width) || !inRange(h, LABEL_PAPER_LIMITS.height)) return null;
  return { widthMm: w, heightMm: h };
}

/** 输入框里填错时的说明（null 为没错） */
export function labelPaperError(widthMm: string, heightMm: string): string | null {
  const { width, height } = LABEL_PAPER_LIMITS;
  if (!/^\d+$/.test(widthMm.trim()) || !inRange(Number(widthMm), width)) return `标签宽填 ${width.min}–${width.max} 之间的整数（毫米）`;
  if (!/^\d+$/.test(heightMm.trim()) || !inRange(Number(heightMm), height)) return `标签高填 ${height.min}–${height.max} 之间的整数（毫米）`;
  return null;
}

export const labelPaperText = (p: LabelPaper) => `${p.widthMm} × ${p.heightMm} 毫米`;
export const sameLabelPaper = (a: LabelPaper | null, b: LabelPaper | null) => (a === null || b === null ? a === b : a.widthMm === b.widthMm && a.heightMm === b.heightMm);

/** 一张标签上的字号档（按标签高）：矮的标签字小一档，免得一张印不下 */
export interface LabelTextScale {
  /** 取餐号、资产编号这类最大的一行（px） */
  big: number;
  /** 品名、名称（px） */
  main: number;
  /** 做法与备注（px） */
  sub: number;
  /** 时间、单号这类小字（px） */
  meta: number;
}

export function labelTextScale(p: LabelPaper): LabelTextScale {
  if (p.heightMm < 35) return { big: 16, main: 14, sub: 12, meta: 9 };
  if (p.heightMm < 50) return { big: 20, main: 16, sub: 13, meta: 10 };
  return { big: 24, main: 18, sub: 14, meta: 11 };
}

/** 资产标签上二维码的边长（毫米）：标签高减去上下留白，最多占标签宽的一半 */
export function labelQrSizeMm(p: LabelPaper): number {
  return Math.max(10, Math.floor(Math.min(p.heightMm - LABEL_PADDING_MM * 2, p.widthMm / 2)));
}

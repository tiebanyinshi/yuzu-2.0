// 图片的裁切焦点与放大（8.3.x，《工作台元素自由编辑需求》需求七，docs/STUDIO_FREE_EDIT.md 第 7 节）：卡片模板里的照片位、
// 屏上的图片、起始页的氛围大图共用。点小图上的一点定焦点（图上这一点留在框里），拉滑块微调、放大；
// 图按框的比例铺满、多出来的裁掉，不拉伸变形——预览、导出、平板用同一套写法（studio-render/StudioNodes.tsx 的 imageCrop）。

import { useEffect, useState, type ComponentProps } from 'react';

const pct = (v: number) => Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;

export function FocusField({
  focus,
  zoom,
  src,
  onFocus,
  onZoom,
  onReset,
  testId,
}: {
  focus?: { x: number; y: number };
  zoom?: number;
  src?: string | null;
  onFocus: (f: { x: number; y: number }) => void;
  onZoom: (z: number) => void;
  onReset: () => void;
  testId: string;
}) {
  const f = focus ?? { x: 50, y: 50 };
  const z = zoom ?? 1;
  const slider = (label: string, value: number, min: number, max: number, step: number, set: (v: number) => void, shown: string, id: string) => (
    <label className="flex items-center gap-2 text-[12.5px]">
      <span className="w-16 shrink-0 whitespace-nowrap text-ink-3">{label}</span>
      <input type="range" className="min-w-0 flex-1" min={min} max={max} step={step} value={value} onChange={(e) => set(Number(e.target.value))} data-testid={id} />
      <span className="w-11 shrink-0 text-right text-[12px] tabular-nums text-ink-3">{shown}</span>
    </label>
  );
  return (
    <div className="space-y-1.5" data-testid={testId}>
      <div
        className="relative h-28 w-full cursor-crosshair overflow-hidden rounded border border-line bg-paper-2"
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onFocus({ x: pct(((e.clientX - r.left) / r.width) * 100), y: pct(((e.clientY - r.top) / r.height) * 100) });
        }}
        title="点图上要留在框里的那一点"
        data-testid={`${testId}-pick`}
      >
        {src && <img alt="" src={src} className="pointer-events-none size-full object-fill" />}
        <span className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-pine shadow" style={{ left: `${f.x}%`, top: `${f.y}%` }} />
      </div>
      {slider('焦点左右', f.x, 0, 100, 1, (v) => onFocus({ x: pct(v), y: f.y }), `${Math.round(f.x)}%`, `${testId}-x`)}
      {slider('焦点上下', f.y, 0, 100, 1, (v) => onFocus({ x: f.x, y: pct(v) }), `${Math.round(f.y)}%`, `${testId}-y`)}
      {slider('放大', z, 1, 4, 0.05, (v) => onZoom(Math.round(v * 100) / 100), `${z.toFixed(2)}×`, `${testId}-zoom`)}
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-[12px] leading-snug text-ink-3">按框的比例铺满、多出来的裁掉，不拉伸变形；预览、导出、平板一样。</p>
        <button type="button" className="shrink-0 text-[12px] text-ink-3 hover:text-clay disabled:opacity-40" onClick={onReset} disabled={!focus && !zoom} data-testid={`${testId}-reset`}>
          居中不放大
        </button>
      </div>
    </div>
  );
}

/** 同上，小图取画布上那张图（selector 找到的 img；照片位、氛围大图的图在画布上才知道是哪张） */
export function CanvasImageFocus({ selector, ...rest }: Omit<ComponentProps<typeof FocusField>, 'src'> & { selector: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const img = document.querySelector<HTMLImageElement>(selector);
    setSrc(img?.currentSrc || img?.src || null);
  }, [selector]);
  return <FocusField {...rest} src={src} />;
}

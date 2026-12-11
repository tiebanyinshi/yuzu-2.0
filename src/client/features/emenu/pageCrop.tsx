// 后台「分类与版面」点页面预览里的图片裁切（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 5 条，docs/EMENU_STUDIO_1211.md 第 5 节）：
// 点了哪张图，版面右边（原来选每个位置放哪道菜的地方）换成这一块：按那个图片位置的比例画一个框，图在框里按住拖动、滚轮放大；
// 下面是与工作台同一套的焦点、放大（studio/focusField.tsx）。「取消」「保存」在最下面，保存（或取消）以后右边回到原来的样子。
// 裁切存在这一页上（emenu_pages.crops），平板照它画，比工作台里这个位置的裁切优先；画法与工作台、平板同一套（imageCrop）。

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Crop } from 'lucide-react';
import { emenuImageUrl, type EmenuAdmin, type EmenuCategoryAdmin, type EmenuPageAdmin } from '@shared/emenu';
import { EMENU_CROP_ZOOM_MAX, cropSlots, type EmenuCrop } from '@shared/emenu-crops';
import { effectiveOverride, pageKeyOf, resolveSlot, slotSpot } from '@shared/studio';
import { Button, Notice } from '../../components/ui';
import { imageCrop } from '../../studio-render/StudioNodes';
import { FocusField } from '../studio/focusField';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const one = (v: number) => Math.round(v * 10) / 10;
const CENTER: EmenuCrop = { x: 50, y: 50, zoom: 1 };

/** 开始裁的时候：这一页裁过的照它；没裁过的照工作台里这个位置的裁切（这一页单独改过的叠上），都没有是居中不放大 */
export function startCrop(page: EmenuPageAdmin, pageNo: number, category: EmenuCategoryAdmin, data: EmenuAdmin, slot: string): EmenuCrop {
  const own = page.crops?.[slot];
  if (own) return own;
  const o = effectiveOverride({ templates: data.templates ?? undefined, pages: data.pages ?? undefined }, { layout: page.layout, page: pageKeyOf(category.id, pageNo) }, slot);
  return { x: o?.focus?.x ?? 50, y: o?.focus?.y ?? 50, zoom: o?.zoom ?? 1 };
}

export function PageCropPanel({
  index,
  page,
  pageNo,
  category,
  data,
  slot,
  value,
  onChange,
  onCancel,
  onSave,
  othersDirty,
}: {
  index: number;
  page: EmenuPageAdmin;
  pageNo: number;
  category: EmenuCategoryAdmin;
  data: EmenuAdmin;
  slot: string;
  value: EmenuCrop;
  onChange: (next: EmenuCrop) => void;
  onCancel: () => void;
  /** 保存：null 是这一页不单独裁、照工作台的；成功了返回 true（右边回到原来的样子） */
  onSave: (crop: EmenuCrop | null) => Promise<boolean>;
  /** 这个分类还有别的没保存的改动（保存时一起存） */
  othersDirty: boolean;
}) {
  const def = cropSlots(page.layout).find((s) => s.key === slot);
  const dishId = def?.dish !== undefined ? page.dishIds[def.dish] : null;
  const dish = dishId != null ? data.dishes.find((d) => d.id === dishId) : undefined;
  const url = def && dish ? emenuImageUrl(def.source === 'detail' ? dish.detailImageId : dish.imageId) : null;
  // 框的比例：这个图片位置在平板上的大小（工作台改过的照改过的）
  const spot = def
    ? slotSpot(
        resolveSlot(def, effectiveOverride({ templates: data.templates ?? undefined, pages: data.pages ?? undefined }, { layout: page.layout, page: pageKeyOf(category.id, pageNo) }, slot)),
        'design',
      )
    : { w: 4, h: 3 };
  const ratio = spot.w / Math.max(spot.h, 1);
  const frameH = Math.min(220, 300 / ratio);
  const frameW = frameH * ratio;

  const frame = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const drag = useRef<{ x: number; y: number; start: EmenuCrop } | null>(null);
  const [busy, setBusy] = useState(false);
  const had = !!page.crops?.[slot];

  // 拖动：图往右拖，焦点往左（图左边在框里的位置 = 焦点% × (框宽 − 图宽 × 放大)，见 imageCrop）
  const range = (z: number) => {
    if (!natural) return { x: 0, y: 0 };
    const cover = Math.max(frameW / natural.w, frameH / natural.h);
    return { x: natural.w * cover * z - frameW, y: natural.h * cover * z - frameH };
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, start: value };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const r = range(d.start.zoom);
    const nx = r.x > 0.5 ? d.start.x - ((e.clientX - d.x) * 100) / r.x : d.start.x;
    const ny = r.y > 0.5 ? d.start.y - ((e.clientY - d.y) * 100) / r.y : d.start.y;
    onChange({ ...d.start, x: one(clamp(nx, 0, 100)), y: one(clamp(ny, 0, 100)) });
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  // 滚轮放大缩小（要拦住页面滚动，React 的 onWheel 是被动的，这里自己挂）
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = latest.current;
      const zoom = Math.round(clamp(v.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08), 1, EMENU_CROP_ZOOM_MAX) * 100) / 100;
      if (zoom !== v.zoom) onChange({ ...v, zoom });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [onChange]);

  const save = async (crop: EmenuCrop | null) => {
    setBusy(true);
    try {
      await onSave(crop);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-w-[240px] flex-1 flex-col gap-3 rounded-lg border border-pine/40 bg-pine-tint/40 p-3" data-testid={`emenu-admin-crop-panel-${index}`}>
      <div className="flex items-center gap-2">
        <Crop className="size-4 text-pine" />
        <p className="text-[14px] font-bold">裁切 · {def?.label ?? slot}</p>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-3">{dish ? `位置 ${(def?.dish ?? 0) + 1}「${dish.name}」` : ''}</span>
      </div>
      <div
        ref={frame}
        className="relative mx-auto cursor-grab touch-none overflow-hidden rounded border border-line bg-paper-2 select-none active:cursor-grabbing"
        style={{ width: frameW, height: frameH }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        title="按住拖动：换图上留在框里的部分；滚轮放大缩小"
        data-testid={`emenu-admin-crop-frame-${index}`}
      >
        {url && (
          <img
            alt=""
            src={url}
            draggable={false}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })}
            className="pointer-events-none block size-full object-cover"
            style={imageCrop({ x: value.x, y: value.y }, value.zoom)}
          />
        )}
      </div>
      <p className="text-center text-[12px] text-ink-3">按住图拖动换位置，滚轮或下面的「放大」放大；框的比例就是平板上这个位置的比例。</p>
      <FocusField
        focus={{ x: value.x, y: value.y }}
        zoom={value.zoom}
        src={url}
        onFocus={(f) => onChange({ ...value, x: f.x, y: f.y })}
        onZoom={(z) => onChange({ ...value, zoom: clamp(z, 1, EMENU_CROP_ZOOM_MAX) })}
        onReset={() => onChange(CENTER)}
        testId={`emenu-admin-crop-${index}`}
      />
      {othersDirty && (
        <Notice tone="info" title="这个分类还有别的没保存的改动">
          点「保存」会连同它们一起保存（与「保存版面」一样）。
        </Notice>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line pt-3">
        {had && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)} title="去掉这一页单独的裁切，照工作台里这个位置的裁切画" data-testid={`emenu-admin-crop-clear-${index}`}>
            不单独裁切
          </Button>
        )}
        <span className="flex-1" />
        <Button size="sm" variant="secondary" disabled={busy} onClick={onCancel} data-testid={`emenu-admin-crop-cancel-${index}`}>
          取消
        </Button>
        <Button size="sm" variant="primary" loading={busy} onClick={() => void save(value)} data-testid={`emenu-admin-crop-save-${index}`}>
          保存
        </Button>
      </div>
    </div>
  );
}

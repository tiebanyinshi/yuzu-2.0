// 后台「电子菜单 → 分类与版面」的版面预览（8.0.10 起写在 EmenuAdminSection.tsx，2026-12-11 抽到这里）：
// 照平板的样子画一页（整页 1024×768 等比缩小）。店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 5 条：
// 给了 onPhoto 时，页上的图片可以点——点哪张图，右边换成那张图的「裁切」（pageCrop.tsx）。

import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import {
  EMENU_LAYOUT_INFO,
  emenuImageUrl,
  type EmenuAdmin,
  type EmenuCategoryAdmin,
  type EmenuCategoryView,
  type EmenuDishAdmin,
  type EmenuDishView,
  type EmenuLang,
  type EmenuPageAdmin,
} from '@shared/emenu';
import { cropSlots } from '@shared/emenu-crops';
import { pageKeyOf } from '@shared/studio';
import { cn } from '../../lib/utils';
import { useBrandFont } from './brandFont';
import { Header } from './header';
import { LangProvider } from './i18n';
import { PageCanvas } from './pages';
import { BigProvider } from './stage';
import { EmenuTemplatesProvider } from './templates';

const noop = () => {};

/** 后台里的菜品 → 平板上的样子（预览用：价格、图片都是现在的；停用的、点不了的照平板上的样子标出来） */
export function previewDish(d: EmenuDishAdmin): EmenuDishView {
  return {
    id: d.id,
    name: d.name,
    nameEn: d.nameEn,
    tagline: d.tagline,
    description: d.description,
    attrs: d.attrs,
    unit: d.unit,
    taglineEn: d.taglineEn,
    descriptionEn: d.descriptionEn,
    attrsEn: d.attrsEn,
    unitEn: d.unitEn,
    imageUrl: emenuImageUrl(d.imageId),
    detailUrl: emenuImageUrl(d.detailImageId),
    specs: d.specs.map((s) => ({ itemId: s.itemId, label: s.label, labelEn: s.labelEn, price: s.price, state: d.active && s.orderable ? 'ok' : 'off', remaining: null })),
  };
}

/** 一页排的菜（按位置；空位、找不到的为 null） */
export function previewDishes(page: EmenuPageAdmin, data: EmenuAdmin): (EmenuDishView | null)[] {
  const dishOf = new Map(data.dishes.map((d) => [d.id, d]));
  return Array.from({ length: EMENU_LAYOUT_INFO[page.layout].slots }, (_, i) => {
    const d = page.dishIds[i] != null ? dishOf.get(page.dishIds[i]!) : undefined;
    return d ? previewDish(d) : null;
  });
}

/** 版面预览用哪种语言看（「分类与版面」上面的开关） */
export const PreviewLang = createContext<EmenuLang>('zh');

/** 页上一张能裁的图：位置键、在预览里的框（预览的像素） */
interface PhotoBox {
  slot: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 这一页哪几个图片位置上有图（放了菜、菜有这张图） */
function photoSlotsWithImage(page: EmenuPageAdmin, data: EmenuAdmin) {
  const dishOf = new Map(data.dishes.map((d) => [d.id, d]));
  return cropSlots(page.layout).filter((s) => {
    const id = s.dish !== undefined ? page.dishIds[s.dish] : null;
    const d = id != null ? dishOf.get(id) : undefined;
    return !!d && (s.source === 'detail' ? d.detailImageId : d.imageId) !== null;
  });
}

/**
 * 照平板的样子画一页（整页 1024×768 等比缩小；页面本身不能点）。
 * onPhoto：页上有图的图片位置盖一层能点的框（点了裁那张图）；activeSlot 是正在裁的那一张（框一直亮着）。
 */
export function PagePreview({
  page,
  pageNo,
  category,
  data,
  scale,
  onPhoto,
  activeSlot,
  index,
}: {
  page: EmenuPageAdmin;
  /** 这一页是这个分类的第几页（从 0 起；工作台里单独改过的页按它认） */
  pageNo: number;
  category: EmenuCategoryAdmin;
  data: EmenuAdmin;
  scale: number;
  onPhoto?: (slot: string) => void;
  activeSlot?: string | null;
  /** 第几页（测试编号用） */
  index?: number;
}) {
  const lang = useContext(PreviewLang);
  const dishes = previewDishes(page, data);
  const brandEn = useBrandFont();
  const tabs: EmenuCategoryView[] = data.categories
    .filter((c) => c.active || c.id === category.id)
    .map((c) => ({ id: c.id, name: c.name, nameEn: c.nameEn, periods: c.periods, window: c.window, open: true, pages: [] }));
  const frame = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = useState<PhotoBox[]>([]);
  const clickable = onPhoto ? photoSlotsWithImage(page, data) : [];
  const measureKey = onPhoto ? JSON.stringify([page, scale, lang, data.rules.textSize, clickable.map((s) => s.key)]) : '';
  // 量出页上各张图在预览里的位置（图片位置的大小由版式与工作台定，不跟图片走）
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el || !onPhoto) {
      setBoxes((b) => (b.length ? [] : b));
      return;
    }
    const at = el.getBoundingClientRect();
    const next: PhotoBox[] = [];
    for (const def of clickable) {
      const node = el.querySelector<HTMLElement>(`[data-studio-slot="${def.key}"]`);
      if (!node) continue;
      const r = node.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      next.push({ slot: def.key, label: def.label, x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height });
    }
    setBoxes((b) => (JSON.stringify(b) === JSON.stringify(next) ? b : next));
    // measureKey 已经包含了会改变位置的东西
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measureKey]);
  return (
    <div className="relative shrink-0" style={{ width: 1024 * scale, height: 768 * scale }}>
      <div
        ref={frame}
        className="emenu overflow-hidden rounded-md border border-line"
        style={{ position: 'relative', width: 1024 * scale, height: 768 * scale, background: 'var(--em-bg)' }}
        aria-hidden
        data-brand-en={brandEn ? '' : undefined}
        data-testid="emenu-admin-preview"
      >
        <div style={{ position: 'absolute', left: 0, top: 0, width: 1024, height: 768, transform: `scale(${scale})`, transformOrigin: '0 0', pointerEvents: 'none' }}>
          {/* 预览跟着设置里「字与按钮的大小」：平板上放大，这里也放大 */}
          <BigProvider value={data.rules.textSize !== 'design'}>
            <LangProvider value={lang}>
              {/* 卡片模板（8.1.2）：照现在发布的版面里改过的位置画 */}
              <EmenuTemplatesProvider templates={data.templates} dishStates={data.dishStates} pages={data.pages}>
                <PageCanvas
                  page={{ layout: page.layout, title: page.title, titleEn: page.titleEn, dishes, crops: page.crops }}
                  ctx={{ categoryName: category.name, categoryNameEn: category.nameEn, open: true, preview: true, pageKey: pageKeyOf(category.id, pageNo) }}
                />
              </EmenuTemplatesProvider>
              <Header
                categories={tabs}
                activeId={category.id}
                onCategory={noop}
                tagCode="A8060"
                count={0}
                bump={0}
                pending={false}
                onSearch={noop}
                onOrder={noop}
                onTag={noop}
                onLang={data.rules.langSwitch ? noop : undefined}
              />
            </LangProvider>
          </BigProvider>
        </div>
      </div>
      {boxes.map((b) => {
        const on = activeSlot === b.slot;
        return (
          <button
            key={b.slot}
            type="button"
            className={cn('group absolute rounded-[3px] outline-none focus-visible:ring-2 focus-visible:ring-pine', on ? 'ring-2 ring-pine' : 'hover:ring-2 hover:ring-pine/80')}
            style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
            aria-label={`裁切这一页「${b.label}」的图`}
            aria-pressed={on}
            title="点图片裁切：拖动、放大、定焦点"
            onClick={() => onPhoto?.(b.slot)}
            data-testid={`emenu-admin-crop-${index ?? 0}-${b.slot}`}
          >
            <span
              className={cn(
                'pointer-events-none absolute top-1 right-1 rounded bg-ink/75 px-1.5 py-0.5 text-[12px] font-semibold text-white',
                on ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
              )}
            >
              {on ? '裁切中' : '裁切'}
            </span>
          </button>
        );
      })}
    </div>
  );
}

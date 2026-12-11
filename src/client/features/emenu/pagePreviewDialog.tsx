// 后台「分类与版面」每一页的「预览」（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 4 条，docs/EMENU_STUDIO_1211.md 第 4 节）：
// 照平板点餐页的样子画这一页——整块屏幕（目标平板的出血那一圈）、现在发布的版面（顶栏、翻页圆点、设计师加的装饰）、
// 画的组件与平板、工作台同一套；菜与图文读后台现在的数据，「菜品图文」里改了、这边没保存的页都跟着变（预览不等保存）。
// 能放大缩小、1:1 看实际像素，能翻到这个分类的上一页、下一页。

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { EmenuAdmin, EmenuCategoryAdmin, EmenuCategoryView, EmenuLang, EmenuMenu, EmenuPageAdmin } from '@shared/emenu';
import { colorValue, EMENU_SURFACE } from '@shared/studio';
import { api, errorMessage } from '../../lib/api';
import { Dialog } from '../../components/Overlay';
import { Button, Notice, Segmented, Skeleton } from '../../components/ui';
import { StudioNodes } from '../../studio-render/StudioNodes';
import { emenuEditorBlocks, flatPages } from '../studio/emenuBlocks';
import { useTargetDevice, ZoomControls } from '../studio/toolbar';
import { previewDishes } from './adminPreview';
import { LangProvider } from './i18n';
import { EmbeddedStage } from './stage';
import { skipPageImages, studioAssetUrl, useEmenuLayout } from './studio';

/** 后台的分类 → 平板上的分类：停用的不画（正在看的这个除外），这个分类用手上的页（没保存的也算），一页都没排的不画 */
function previewCategories(data: EmenuAdmin, category: EmenuCategoryAdmin, pages: EmenuPageAdmin[]): EmenuCategoryView[] {
  return [...data.categories]
    .filter((c) => c.active || c.id === category.id)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
    .map((c) => ({
      id: c.id,
      name: c.name,
      nameEn: c.nameEn,
      periods: c.periods,
      window: c.window,
      open: true,
      pages: (c.id === category.id ? pages : c.pages).map((p) => ({ layout: p.layout, title: p.title, titleEn: p.titleEn, dishes: previewDishes(p, data), crops: p.crops })),
    }))
    .filter((c) => c.pages.length > 0);
}

export function PagePreviewDialog({
  open,
  onClose,
  data,
  category,
  pages,
  start,
  lang: startLang,
  dirty,
}: {
  open: boolean;
  onClose: () => void;
  data: EmenuAdmin;
  category: EmenuCategoryAdmin;
  /** 这个分类手上的页（可能还没保存） */
  pages: EmenuPageAdmin[];
  /** 打开时看第几页（从 0 起） */
  start: number;
  lang: EmenuLang;
  /** 这个分类有没保存的改动 */
  dirty: boolean;
}) {
  const [pageNo, setPageNo] = useState(start);
  const [lang, setLang] = useState<EmenuLang>(startLang);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const { device, setDevice, devStage } = useTargetDevice();
  useEffect(() => {
    if (!open) return;
    setPageNo(start);
    setLang(startLang);
    setZoom('fit');
  }, [open, start, startLang]);

  // 平板的设置（大图、版权行）与现在发布的是哪一版版面：读平板同一个地址；菜、页用后台手上的
  const menuQ = useQuery({ queryKey: ['emenu', 'menu', 'admin-preview'], queryFn: () => api.get<EmenuMenu>('/api/emenu/menu'), enabled: open, staleTime: 30_000 });
  const layout = useEmenuLayout(menuQ.data ?? null, true);
  const categories = useMemo(() => previewCategories(data, category, pages), [data, category, pages]);
  const menu = useMemo<EmenuMenu | null>(() => (menuQ.data ? { ...menuQ.data, categories } : null), [menuQ.data, categories]);
  const count = pages.length;
  const at = Math.min(Math.max(pageNo, 0), Math.max(count - 1, 0));
  const flatIndex = flatPages(menu).findIndex((f) => f.category.id === category.id && f.pageNo === at);

  const area = useRef<HTMLDivElement>(null);
  const [areaSize, setAreaSize] = useState({ w: 900, h: 600 });
  useEffect(() => {
    const el = area.current;
    if (!open || !el) return;
    const ro = new ResizeObserver(() => setAreaSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, menuQ.isSuccess]);
  const fit = Math.max(0.2, Math.min((areaSize.w - 32) / devStage.frame.w, (areaSize.h - 32) / devStage.frame.h));
  const scale = zoom === 'fit' ? fit : zoom;
  const oneToOne = devStage.devicePerDesign / (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);
  const bx = devStage.bleed.x;
  const by = devStage.bleed.y;
  const screen = layout.doc.screens.menu ?? { background: null, nodes: [] };
  const background = colorValue(screen.background, EMENU_SURFACE.cssVar);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width="max-w-[min(1400px,96vw)]"
      title={`预览 · ${category.name} 第 ${at + 1} 页`}
      description={dirty ? '照现在手上的样子画（包括还没保存的改动）：点「保存版面」以后平板才是这样。' : '照平板点餐页的样子画：菜与图文是后台现在的，版面是工作台现在发布的那一版。'}
    >
      <div className="flex flex-col gap-3" data-testid="emenu-admin-preview-dialog">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="secondary" icon={<ChevronLeft className="size-4" />} disabled={at <= 0} onClick={() => setPageNo(at - 1)} data-testid="emenu-admin-preview-prev">
            上一页
          </Button>
          <span className="px-1 text-[13px] tabular-nums text-ink-3" data-testid="emenu-admin-preview-page">
            {at + 1} / {count}
          </span>
          <Button size="sm" variant="secondary" disabled={at >= count - 1} onClick={() => setPageNo(at + 1)} data-testid="emenu-admin-preview-next">
            下一页
            <ChevronRight className="size-4" />
          </Button>
          {data.rules.langSwitch && (
            <Segmented
              ariaLabel="预览用哪种语言看"
              size="sm"
              value={lang}
              onChange={setLang}
              options={[
                { value: 'zh', label: '中文' },
                { value: 'en', label: 'EN' },
              ]}
            />
          )}
          <div className="ml-auto flex items-center gap-1" data-testid="emenu-admin-preview-zoom">
            <ZoomControls zoom={zoom} scale={scale} onZoom={setZoom} device={device} onDevice={setDevice} oneToOne={oneToOne} />
          </div>
        </div>
        {menuQ.isError && <Notice tone="error" title={`读不到平板的设置：${errorMessage(menuQ.error)}`} />}
        <div ref={area} className="scroll-thin relative h-[min(70vh,760px)] overflow-auto rounded-lg border border-line bg-paper-2">
          {!menu ? (
            <Skeleton className="m-4 h-[calc(100%-2rem)]" />
          ) : (
            <div className="flex min-h-full min-w-full items-center justify-center p-4">
              <div style={{ position: 'relative', width: devStage.frame.w * scale, height: devStage.frame.h * scale, flexShrink: 0 }} data-testid="emenu-admin-preview-stage">
                <div style={{ position: 'absolute', left: bx * scale, top: by * scale, width: 1024 * scale, height: 768 * scale }}>
                  <EmbeddedStage scale={scale} lang={lang} big={data.rules.textSize !== 'design'} vars={layout.vars} bleed={{ x: bx, y: by }} className="shadow-[0_8px_30px_rgb(0_0_0/0.18)]">
                    <LangProvider value={lang}>
                      {(bx > 0 || by > 0) && <div aria-hidden style={{ position: 'absolute', left: -bx, top: -by, right: -bx, bottom: -by, background }} />}
                      <div style={{ position: 'absolute', left: 0, top: 0, width: 1024, height: 768, background, overflow: bx > 0 || by > 0 ? 'visible' : 'hidden', pointerEvents: 'none' }}>
                        <StudioNodes
                          nodes={screen.nodes}
                          ctx={{
                            surface: EMENU_SURFACE,
                            lang,
                            assetUrl: studioAssetUrl,
                            components: layout.doc.components,
                            skip: skipPageImages,
                            blocks: emenuEditorBlocks(menu, {
                              lang,
                              pageIndex: Math.max(flatIndex, 0),
                              templates: layout.doc.templates,
                              dishStates: layout.doc.dishStates,
                              pages: layout.doc.pages,
                              menuNodes: screen.nodes,
                            }),
                          }}
                        />
                      </div>
                    </LangProvider>
                  </EmbeddedStage>
                </div>
              </div>
            </div>
          )}
        </div>
        <p className="text-[12px] leading-relaxed text-ink-3">
          整块屏幕按「{device.label}」画（两边是这台平板比设计稿多出来的部分）。菜单页上的「+」、分类、搜索在预览里不能点；要在平板上真的点一遍，用工作台的「预览 → 在平板上看」。
        </p>
      </div>
    </Dialog>
  );
}

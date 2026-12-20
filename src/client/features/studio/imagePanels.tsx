// 工作台里与图片有关的两块（8.4.x 品牌部《电子菜单工作台需求汇总》4 第 1 条，docs/STUDIO_IMAGES.md 第 2 节）：
// 右边选中图片时的「放在哪」（嵌在哪一页、在菜的上面还是下面、一键铺满整页），左边的素材库（传图、导入图片）。
// 店主 2026-12-16 起文字、矩形、圆形也有「放在哪」（只在这一页 / 每一页都有、盖在菜上面 / 垫在菜下面，docs/EMENU_STUDIO_1216.md 第 2 节）。

import { useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import {
  isLayoutNode,
  isUnderDishes,
  MENU_PAGES_BLOCK,
  PAGE_NODE_LABELS,
  pinNode,
  placeAroundPages,
  type NodePin,
  type PinnableNode,
  type StudioAssetView,
  type StudioDoc,
  type StudioNode,
  type StudioSurfaceDef,
} from '@shared/studio';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../components/Toast';
import { Button } from '../../components/ui';
import { cn } from '../../lib/utils';
import { blobToBase64, prepareImage } from './imagePrep';
import { screenOf } from './model';

// ───────────────────────── 图片放在哪（8.4.x 导入图片） ─────────────────────────

export interface ImageOps {
  /** 打开「导入图片」换成别的图（位置、大小不变） */
  replace: (id: string) => void;
  /** 画布上现在这一页（平板菜单的菜单页才有） */
  page: { key: string; label: string } | null;
  /** 页的编号 → 「中式午餐 第 2 页」（后台没有这一页了的给空） */
  pageLabel: (key: string) => string | null;
  /** 跳到那一页看 */
  goPage: (key: string) => void;
  /** 画布上这一页用的那一种版式（2026-12-19，「版式」里是正在改的那一种）：图、字能改成跟着它 */
  layout?: { key: string; label: string } | null;
  /** 版式的编号 → 名字（已经删掉的给空） */
  layoutLabel?: (pin: string) => string | null;
}

const segBtn = (on: boolean) => cn('tap relative h-7 flex-1 rounded-md border px-1.5 text-[12px]', on ? 'border-pine bg-pine-tint font-medium text-pine' : 'border-line text-ink-2 hover:border-ink-3');

/**
 * 嵌在哪一页、在菜的上面还是下面（平板菜单的菜单页、最外层的图片、文字、矩形、圆形）。
 * testId：图片沿用 8.4.x 的「studio-image-*」，文字、矩形、圆形用「studio-place-*」
 */
export function PagePlacement({
  node,
  doc,
  screen,
  surface,
  parent,
  ops,
  onChange,
  testId,
}: {
  node: PinnableNode;
  doc: StudioDoc;
  screen: string;
  surface: StudioSurfaceDef;
  /** 在框里或自动排列里：不能嵌在某一页 */
  parent: boolean;
  ops: ImageOps;
  onChange: (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;
  testId: 'studio-image' | 'studio-place';
}) {
  if (surface.key !== 'emenu' || screen !== 'menu' || parent) return null;
  const nodes = screenOf(doc, screen).nodes;
  const hasPages = nodes.some((x) => x.type === 'block' && x.block === MENU_PAGES_BLOCK);
  const under = isUnderDishes(nodes, node.id);
  const what = PAGE_NODE_LABELS[node.type];
  const setNodes = (fn: (list: readonly StudioNode[]) => readonly StudioNode[], key: string) =>
    onChange((d) => {
      const sc = screenOf(d, screen);
      return { ...d, screens: { ...d.screens, [screen]: { ...sc, nodes: [...fn(sc.nodes)] } } };
    }, `${node.id}.${key}`);
  const pinTo = (to: NodePin) => setNodes((list) => list.map((x) => (x.id !== node.id ? x : pinNode(x, to))), 'page');
  const pin = (key: string | null) => pinTo({ page: key });
  const pinnedLabel = node.page ? ops.pageLabel(node.page) : null;
  // 跟着一种版式的（2026-12-19，docs/EMENU_STUDIO_1219.md 第 5 节）
  const onLayout = isLayoutNode(node) ? node.onLayout : null;
  const layoutLabel = onLayout ? (ops.layoutLabel?.(onLayout) ?? null) : null;
  return (
    <>
      <div className="rounded-md bg-paper-2 px-2 py-1.5 text-[12px] leading-snug text-ink-2" data-testid={`${testId}-page`} data-page={node.page ?? ''} data-layout={onLayout ?? ''}>
        {onLayout ? (
          layoutLabel ? (
            <>用「{layoutLabel}」这种版式的每一页都有，在同一个位置，跟着那一页翻。</>
          ) : (
            <span className="text-clay">这个{what}跟着的那种版式已经删掉了，平板上哪一页都不显示：改成每一页都有，或者删掉。</span>
          )
        ) : node.page ? (
          pinnedLabel ? (
            <>
              只在「{pinnedLabel}」这一页，跟着这一页翻。
              {ops.page?.key !== node.page && (
                <button type="button" className="ml-1 text-pine hover:underline" onClick={() => ops.goPage(node.page!)}>
                  去那一页看
                </button>
              )}
            </>
          ) : (
            <span className="text-clay">这个{what}嵌在后台已经没有的一页上，平板上哪一页都不显示：改成每一页都有，或者删掉。</span>
          )
        ) : (
          '菜单的每一页都有，翻页时不动。'
        )}
      </div>
      <div className="flex gap-1">
        <button
          type="button"
          className={segBtn(!!node.page && node.page === ops.page?.key)}
          disabled={!ops.page}
          title={ops.page ? `只放在「${ops.page.label}」` : '画布上还没有菜单页'}
          onClick={() => ops.page && pin(ops.page.key)}
          data-testid={`${testId}-pin`}
        >
          只在这一页
        </button>
        {ops.layout && (
          <button
            type="button"
            className={segBtn(onLayout === ops.layout.key)}
            title={`用「${ops.layout.label}」这种版式的每一页都有`}
            onClick={() => pinTo({ onLayout: ops.layout!.key })}
            data-testid={`${testId}-pin-layout`}
          >
            这种版式
          </button>
        )}
        <button type="button" className={segBtn(!node.page && !onLayout)} onClick={() => pin(null)} data-testid={`${testId}-unpin`}>
          每一页都有
        </button>
      </div>
      {hasPages && (
        <div className="flex gap-1">
          <button type="button" className={segBtn(!under)} onClick={() => setNodes((list) => placeAroundPages(list, node.id, false), 'layer')} data-testid={`${testId}-over`}>
            盖在菜上面
          </button>
          <button type="button" className={segBtn(under)} onClick={() => setNodes((list) => placeAroundPages(list, node.id, true), 'layer')} data-testid={`${testId}-under`}>
            垫在菜下面
          </button>
        </div>
      )}
    </>
  );
}

/** 图片：嵌在哪一页、在菜的上面还是下面（PagePlacement），一键铺满整页 */
export function ImagePlacement({
  node,
  doc,
  screen,
  surface,
  parent,
  ops,
  onChange,
  set,
}: {
  node: Extract<StudioNode, { type: 'image' }>;
  doc: StudioDoc;
  screen: string;
  surface: StudioSurfaceDef;
  /** 在框里或自动排列里：不能嵌在某一页、不能一键铺满 */
  parent: boolean;
  ops: ImageOps;
  onChange: (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;
  set: (patch: Partial<StudioNode>, key: string) => void;
}) {
  const W = surface.size.w;
  const H = surface.size.h;
  return (
    <div className="space-y-1.5" data-testid="studio-image-placement">
      <PagePlacement node={node} doc={doc} screen={screen} surface={surface} parent={parent} ops={ops} onChange={onChange} testId="studio-image" />
      {!parent && (
        <div className="flex items-center gap-2 text-[12.5px]">
          <span className="w-16 shrink-0 whitespace-nowrap text-ink-3">整页</span>
          <div className="flex min-w-0 flex-1 gap-1">
            <button type="button" className={segBtn(false)} onClick={() => set({ x: 0, y: 0, w: W, h: H, fit: 'cover' } as Partial<StudioNode>, 'fullpage')} data-testid="studio-image-cover-page">
              铺满
            </button>
            <button type="button" className={segBtn(false)} onClick={() => set({ x: 0, y: 0, w: W, h: H, fit: 'contain' } as Partial<StudioNode>, 'fullpage')} data-testid="studio-image-contain-page">
              完整显示
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── 素材 ─────────────────────────

export function AssetsPanel({
  assets,
  loading,
  onUploaded,
  onUse,
  disabled,
  onImport,
}: {
  assets: StudioAssetView[];
  loading: boolean;
  onUploaded: () => void;
  onUse: (a: StudioAssetView) => void;
  disabled: boolean;
  /** 打开「导入图片」：选放在哪一页、在菜上面还是下面、怎么填满（8.4.x） */
  onImport?: () => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try {
      for (const file of Array.from(files)) {
        // 别的格式、超过 5 MB 或太大的图先在浏览器里转好缩小（8.4.x）；打不开的说一句接着传下一张
        let prep: Awaited<ReturnType<typeof prepareImage>>;
        try {
          prep = await prepareImage(file);
        } catch (e) {
          toast({ tone: 'error', title: e instanceof Error ? e.message : `「${file.name}」打不开` });
          continue;
        }
        const a = await api.post<StudioAssetView>('/api/studio/assets', { name: prep.name, data: await blobToBase64(prep.blob) });
        onUploaded();
        onUse(a);
        if (prep.note) toast({ tone: 'info', title: `「${prep.name}」${prep.note}` });
      }
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <div data-testid="studio-assets">
      <h3 className="mb-2 text-[12.5px] font-bold text-ink-2">素材库（PNG、JPG、WebP、SVG，单张最大 5 MB；别的格式与大图自动转好缩小）</h3>
      {onImport && (
        <Button size="sm" variant="primary" className="mb-2 w-full" disabled={disabled} onClick={onImport} data-testid="studio-assets-import">
          <ImagePlus className="size-3.5" /> 导入图片（选放在哪一页、怎么填满）
        </Button>
      )}
      <input ref={input} type="file" accept="image/*,.heic,.heif" multiple className="hidden" onChange={(e) => void upload(e.target.files)} data-testid="studio-asset-file" />
      <button
        type="button"
        disabled={busy || disabled}
        className="tap relative mb-3 flex h-10 w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-line-strong text-[12.5px] text-ink-2 hover:border-pine hover:text-pine disabled:opacity-50"
        onClick={() => input.current?.click()}
      >
        <ImagePlus className="size-4" />
        {busy ? '正在上传…' : '传图片（传完直接放到画布上）'}
      </button>
      {loading ? (
        <p className="text-[12px] text-ink-3">正在取素材…</p>
      ) : assets.length === 0 ? (
        <p className="text-[12px] text-ink-3">还没有素材。Figma 里做好的图标、海报导出成 PNG 或 SVG 传进来。</p>
      ) : (
        <div className="grid grid-cols-3 gap-1.5">
          {assets.map((a) => (
            <button
              key={a.id}
              type="button"
              disabled={disabled}
              title={`${a.name} · ${a.width ?? '?'}×${a.height ?? '?'} · ${Math.round(a.size / 1024)} KB`}
              className="aspect-square overflow-hidden rounded-md border border-line bg-paper-2 hover:border-pine disabled:opacity-50"
              onClick={() => onUse(a)}
            >
              <img src={`/api/studio/assets/${a.id}`} alt={a.name} className="size-full object-contain" loading="lazy" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

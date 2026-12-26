// 工作台的「导入图片」（8.4.x 品牌部《电子菜单工作台需求汇总》4 第 1 条，docs/STUDIO_IMAGES.md 第 2 节）：
// 打开窗口（顶栏、插入、素材、拖到画布上、右边「换一张图」）、放进版面（平板菜单的菜单页上可以只嵌在这一页、垫在菜下面）、
// 换一张图、右边与图层里用到的「这一页是哪一页」。

import { useCallback, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { insertIndexFor, pageKeyOf, pinNode, type NodePin, type StudioAssetView, type StudioDoc, type StudioEmenuCatalog, type StudioNode, type StudioSurfaceDef } from '@shared/studio';
import { ImageImportDialog, type ImageImportResult } from './ImageImportDialog';
import type { ImageOps } from './imagePanels';
import { catalogPageNames } from './menuSync';
import { findNode, insertNode, makeImage, round1, screenOf } from './model';

type FlatPage = { category: { id: number }; pageNo: number };

export interface ImageImportHost {
  def: StudioSurfaceDef;
  isEmenu: boolean;
  screen: string;
  latest: { readonly current: StudioDoc };
  change: (fn: (d: StudioDoc) => StudioDoc, coalesce?: string) => void;
  /** 别的屏照「插入」一样放（选中了框就放进框里） */
  insert: (node: StudioNode) => void;
  /** 放上菜单页以后选中它 */
  onPlaced: (id: string) => void;
  /** 画布上的菜单页（按现在看的时段）与现在看的是第几页 */
  flat: readonly FlatPage[];
  pageIndex: number;
  setPageIndex: (i: number) => void;
  /** 画布上的页的名字（「中式午餐 第 2 页」） */
  pageNames: Record<string, string>;
  /** 后台排的所有页（不分时段）：取到了按它的名字，后台没有了的页给空 */
  catalog: StudioEmenuCatalog | undefined;
  assets: StudioAssetView[];
  assetsLoading: boolean;
  onUploaded: () => void;
  /** 画布现在看的那份菜单里没有那一页 */
  onPageHidden: () => void;
  /** 别的弹窗开着时拖图进来不理 */
  blocked: boolean;
  /** 给某一份菜单选好了氛围大图（2026-12-16，docs/EMENU_STUDIO_1216.md 第 3 节） */
  onCover?: (menuId: number, asset: StudioAssetView) => void;
  /**
   * 在「版式」里（2026-12-19，docs/EMENU_STUDIO_1219.md 第 5 节）：新加的图钉在正在改的这一页 / 这一种版式（whole），
   * label 是那一页 / 那一种版式的名字
   */
  tplPin?: { pin: NodePin; label: string; whole: boolean } | null;
  /** 在「版式」里：画布上画着的那一页（示例菜时为空）；右边「放在哪 → 只在这一页」按它，不按普通画布看着的那一页 */
  tplPage?: { key: string; label: string } | null;
  /** 右边「放在哪」里的「这种版式」（画布上这一页用的那一种）与版式的名字 */
  layoutOps?: Pick<ImageOps, 'layout' | 'layoutLabel'>;
}

export function useImageImport(h: ImageImportHost): {
  open: (replace?: string | null, file?: File | null) => void;
  /** 打开「导入图片」给这份菜单选氛围大图（只选图） */
  openCover: (menuId: number) => void;
  ops: ImageOps;
  /** 画布上这一页的编号：嵌在别的页里的图在这一页上看不到、点不到 */
  pageKey: string | null;
  dialog: ReactNode;
  drop: { onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void };
} {
  const { def, isEmenu, screen, latest, change, insert, onPlaced, flat, pageIndex, setPageIndex, pageNames, catalog, tplPin, tplPage, layoutOps } = h;
  /** 换哪一张（空 = 新加）、拖到画布上的文件；cover：给哪份菜单选氛围大图 */
  const [job, setJob] = useState<{ replace: string | null; file: File | null; cover?: number } | null>(null);
  const open = useCallback((replace: string | null = null, file: File | null = null) => setJob({ replace, file }), []);
  const openCover = useCallback((menuId: number) => setJob({ replace: null, file: null, cover: menuId }), []);
  const pageAt = flat[Math.min(Math.max(pageIndex, 0), Math.max(flat.length - 1, 0))];
  const pageKey = isEmenu && pageAt ? pageKeyOf(pageAt.category.id, pageAt.pageNo) : null;
  const catalogNames = useMemo(() => (catalog ? catalogPageNames(catalog) : null), [catalog]);
  const hidden = useRef(h.onPageHidden);
  hidden.current = h.onPageHidden;
  const ops = useMemo<ImageOps>(
    () => ({
      replace: (id) => open(id),
      page: tplPage !== undefined ? tplPage : pageKey ? { key: pageKey, label: pageNames[pageKey] ?? '这一页' } : null,
      pageLabel: (key) => (catalogNames ? (catalogNames.get(key) ?? null) : (pageNames[key] ?? '另一页')),
      goPage: (key) => {
        const i = flat.findIndex((f) => pageKeyOf(f.category.id, f.pageNo) === key);
        if (i >= 0) setPageIndex(i);
        else hidden.current();
      },
      ...layoutOps,
    }),
    [open, pageKey, pageNames, catalogNames, flat, setPageIndex, layoutOps, tplPage],
  );

  /** 放上画布：原图比例放中间，或铺满 / 完整显示 / 拉伸成整个版面 */
  const place = (r: ImageImportResult) => {
    const a = r.asset;
    const W = def.size.w;
    const H = def.size.h;
    const natural = makeImage(0, 0, a.id, a.width, a.height);
    let node: StudioNode = r.size === 'natural' ? { ...natural, x: round1((W - natural.w) / 2), y: round1((H - natural.h) / 2) } : ({ ...natural, x: 0, y: 0, w: W, h: H, fit: r.size } as StudioNode);
    if (!isEmenu || screen !== 'menu') return insert(node);
    // 「版式」里钉在正在改的这一页 / 这一种版式；普通画布钉在看着的这一页
    if (r.place === 'page') node = tplPin ? pinNode(node, tplPin.pin) : pageKey ? pinNode(node, { page: pageKey }) : node;
    const idx = insertIndexFor(screenOf(latest.current, 'menu').nodes, r.layer === 'under');
    change((d) => insertNode(d, 'menu', node, idx));
    onPlaced(node.id);
  };
  /** 换一张图：位置、大小、填充方式不变，裁切回到正中 */
  const replace = (id: string, a: StudioAssetView) =>
    change((d) => {
      const next = structuredClone(d);
      const x = findNode(next, screen, id);
      if (x && x.node.type === 'image') {
        const { focus: _f, zoom: _z, ...rest } = x.node;
        x.list[x.index] = { ...rest, asset: a.id };
      }
      return next;
    });

  const menu = !job?.replace && job?.cover === undefined && isEmenu && screen === 'menu';
  const dialog = job && (
    <ImageImportDialog
      stage={def.size}
      page={
        !menu
          ? null
          : tplPin
            ? tplPin.whole
              ? { label: tplPin.label, option: '这种版式的每一页', hint: `用「${tplPin.label}」这种版式的每一页都有，在同一个位置，跟着那一页左右滑。` }
              : { label: tplPin.label }
            : pageKey
              ? { label: pageNames[pageKey] ?? '这一页' }
              : null
      }
      menuLayers={menu}
      replacing={!!job.replace || job.cover !== undefined}
      cover={job.cover !== undefined}
      assets={h.assets}
      assetsLoading={h.assetsLoading}
      onUploaded={h.onUploaded}
      initialFile={job.file}
      onDone={(r) => {
        if (job.cover !== undefined) h.onCover?.(job.cover, r.asset);
        else if (job.replace) replace(job.replace, r.asset);
        else place(r);
        setJob(null);
      }}
      onClose={() => setJob(null)}
    />
  );
  // 从电脑里把图拖到画布上：打开「导入图片」接着选放在哪
  const busy = h.blocked || !!job;
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (!busy && e.dataTransfer.types.includes('Files')) e.preventDefault();
    },
    onDrop: (e: DragEvent) => {
      const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
      if (!file || busy) return;
      e.preventDefault();
      open(null, file);
    },
  };
  return { open, openCover, ops, pageKey, dialog, drop };
}

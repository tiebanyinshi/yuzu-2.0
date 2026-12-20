// 工作台菜单页上面的一条（8.4.x 品牌部《电子菜单工作台需求汇总》第 3 条，docs/STUDIO_DEVICE.md）：
// 后台「电子菜单」一共排了几类几页几道菜、画布上按现在的时段看得到几类几页；看不到的、还没排菜的分类说清楚，一键换成「全部分类」；
// 缺图、缺英文、缺价格的菜列出来，点一条跳到那一页；单独改过、后台已经没有的页可以清掉；「重新同步」再取一次后台。

import { useCallback, useState } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import type { EmenuMenu } from '@shared/emenu';
import type { StudioDoc, StudioEmenuCatalog } from '@shared/studio';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../components/Toast';
import { cn, formatClock } from '../../lib/utils';
import { catalogTotals, dishGaps, stalePageImageIds, stalePages, viewTotals } from './menuSync';

const time = (iso: string) => formatClock(iso);

export function MenuSyncBar({
  catalog,
  menu,
  doc,
  viewLabel,
  syncing,
  failed,
  onSync,
  onJump,
  onDropStale,
  onFixImages,
}: {
  catalog: StudioEmenuCatalog | undefined;
  menu: EmenuMenu | null;
  doc: StudioDoc;
  /** 画布看的是哪一份菜单 */
  viewLabel: string;
  syncing: boolean;
  failed: boolean;
  onSync: () => void;
  /** 跳到画布页选择里的第几页 */
  onJump: (index: number) => void;
  onDropStale: (keys: string[]) => void;
  /** 嵌在已经没有的页上的图：改成每一页都有，或删掉（8.4.x 导入图片） */
  onFixImages?: (ids: string[], del: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const total = catalog ? catalogTotals(catalog) : null;
  const view = viewTotals(menu);
  const gaps = dishGaps(menu);
  const stale = catalog ? stalePages(doc, catalog) : [];
  const lost = catalog && onFixImages ? stalePageImageIds(doc, catalog) : [];
  return (
    <div className="border-b border-line bg-paper-2/70 px-3 py-1.5 text-[12px] text-ink-2" data-testid="studio-menu-sync">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium text-ink">后台电子菜单</span>
        {total ? (
          <span data-testid="studio-menu-sync-total">
            共 {total.categories} 类 · {total.pages} 页 · {total.dishes} 道菜
          </span>
        ) : (
          <span className="text-ink-3">{failed ? '取不到后台的分类（看下面画布照旧）' : '正在取…'}</span>
        )}
        <span className="text-ink-3">|</span>
        <span data-testid="studio-menu-sync-view">
          画布按「{viewLabel}」：{view.categories} 类 · {view.pages} 页 · {view.dishes} 道菜
        </span>
        {total && total.empty.length > 0 && (
          <span className="text-ink-3" title="后台「电子菜单 → 分类与版面」里这些分类还没排页，平板上不显示" data-testid="studio-menu-sync-empty">
            还没排菜：{total.empty.join('、')}
          </span>
        )}
        {(gaps.length > 0 || stale.length > 0 || lost.length > 0) && (
          <button type="button" className="text-clay underline" onClick={() => setOpen((o) => !o)} data-testid="studio-menu-sync-issues">
            {[gaps.length ? `${gaps.length} 道菜缺图 / 英文 / 价格` : '', stale.length ? `${stale.length} 页单独改的后台已没有` : '', lost.length ? `${lost.length} 处图、字嵌的页已没有` : '']
              .filter(Boolean)
              .join('，')}
            {open ? ' ▴' : ' ▾'}
          </button>
        )}
        <span className="flex-1" />
        {catalog && <span className="text-ink-3">同步于 {time(catalog.at)}</span>}
        <button
          type="button"
          className="tap relative flex h-7 items-center gap-1 rounded-md border border-line bg-card px-2 hover:border-pine hover:text-pine disabled:opacity-50"
          onClick={onSync}
          disabled={syncing}
          title="再取一次后台「电子菜单」排的分类、版式与菜（后台增删改以后点这里；切回这个窗口时也会自动取）"
          data-testid="studio-menu-sync-refresh"
        >
          <RefreshCw className={cn('size-3.5', syncing && 'animate-spin')} /> 重新同步
        </button>
      </div>
      {open && (gaps.length > 0 || stale.length > 0 || lost.length > 0) && (
        <div className="mt-1.5 max-h-40 space-y-0.5 overflow-y-auto rounded-md border border-line bg-card p-1.5" data-testid="studio-menu-sync-list">
          {stale.length > 0 && (
            <div className="flex items-center gap-2 px-1.5 py-1">
              <span className="min-w-0 flex-1">单独改过的 {stale.length} 页在后台已经没有了，或那一页换了版式：这些改动平板上不会用上。</span>
              <button type="button" className="shrink-0 rounded border border-clay px-1.5 text-clay" onClick={() => onDropStale(stale)} data-testid="studio-menu-sync-drop">
                清掉
              </button>
            </div>
          )}
          {lost.length > 0 && onFixImages && (
            <div className="flex items-center gap-2 px-1.5 py-1" data-testid="studio-menu-sync-lost-images">
              <span className="min-w-0 flex-1">{lost.length} 处图、字只嵌在某一页里，那一页在后台已经没有了：平板上哪一页都不显示。</span>
              <button type="button" className="shrink-0 rounded border border-pine px-1.5 text-pine" onClick={() => onFixImages(lost, false)} data-testid="studio-menu-sync-unpin">
                改成每一页都有
              </button>
              <button type="button" className="shrink-0 rounded border border-clay px-1.5 text-clay" onClick={() => onFixImages(lost, true)} data-testid="studio-menu-sync-drop-images">
                删掉
              </button>
            </div>
          )}
          {gaps.map((g, i) => (
            <button key={i} type="button" className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-paper-2" onClick={() => onJump(g.index)}>
              <span className="w-28 shrink-0 truncate text-ink-3">{g.where}</span>
              <span className="min-w-0 flex-1 truncate">{g.name}</span>
              <span className="shrink-0 text-clay">缺{g.missing.join('、')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 工作台里后台菜单的那几样（StudioPage 用）：后台一共排了什么（不分时段）、画布按哪个时段看、菜单页空着时说清为什么、重新同步。
 * 后台改完切回这个窗口也会再取一次。
 */
export function useMenuSync(enabled: boolean, menuQ: UseQueryResult<EmenuMenu>, menu: { menuId: number | null; menuName: string | null } = { menuId: null, menuName: null }) {
  const toast = useToast();
  // 后台排了什么也按画布上选的那一份菜单看（电子菜单第 E2 批，MU34）
  const catalogQ = useQuery({
    queryKey: ['studio', 'catalog', menu.menuId],
    queryFn: () => api.get<StudioEmenuCatalog>(menu.menuId === null ? '/api/studio/emenu/catalog' : `/api/studio/emenu/catalog?menu=${menu.menuId}`),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled,
  });
  const [syncing, setSyncing] = useState(false);
  const viewLabel = menu.menuName ?? '平板现在用的菜单';
  const refresh = useCallback(async () => {
    setSyncing(true);
    try {
      const [c, m] = await Promise.all([catalogQ.refetch(), menuQ.refetch()]);
      if (c.error || m.error) toast({ tone: 'error', title: '没取到后台的菜单', body: errorMessage(c.error ?? m.error) });
      else if (c.data) {
        const t = catalogTotals(c.data);
        toast({ tone: 'success', title: '已同步后台电子菜单', body: `共 ${t.categories} 类 · ${t.pages} 页 · ${t.dishes} 道菜${t.empty.length ? `；还没排菜：${t.empty.join('、')}` : ''}` });
      }
    } finally {
      setSyncing(false);
    }
  }, [catalogQ, menuQ, toast]);
  return {
    catalog: catalogQ.data,
    failed: catalogQ.isError,
    syncing: syncing || catalogQ.isFetching || menuQ.isFetching,
    viewLabel,
    refresh,
  };
}

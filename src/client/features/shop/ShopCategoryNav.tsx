// 采购商城（/erp/shop）分类导航组件（方案 B：桌面端可收起左侧大类/小类折叠树 + 吸顶恢复栏 + 移动端/快速切类双栏弹窗）

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, LayoutGrid, PanelLeftClose, PanelLeftOpen, Search, X } from 'lucide-react';
import { Dialog } from '../../components/Overlay';
import { cn } from '../../lib/utils';
import { filterCategoryTree, majorLabel, minorLabel, type ShopCategoryScope, type ShopMajorNode } from './shopCatalogFilter';

interface BreadcrumbProps {
  scope: ShopCategoryScope;
  resultCount: number;
  hasFilter: boolean;
  onSelect: (scope: ShopCategoryScope) => void;
  onReset: () => void;
}

function ScopeBreadcrumb({ scope, resultCount, hasFilter, onSelect, onReset }: BreadcrumbProps) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 text-[12.5px]">
      <button type="button" onClick={() => onSelect(null)} className={cn('tap relative font-semibold hover:underline', scope ? 'text-pine' : 'text-ink')}>
        全部商品
      </button>
      {scope && (
        <>
          <ChevronRight className="size-3.5 shrink-0 text-ink-4" aria-hidden />
          <button type="button" onClick={() => onSelect({ major: scope.major })} className={cn('tap relative font-semibold hover:underline', scope.minor !== undefined ? 'text-pine' : 'text-ink')}>
            {majorLabel(scope.major)}
          </button>
        </>
      )}
      {scope?.minor !== undefined && (
        <>
          <ChevronRight className="size-3.5 shrink-0 text-ink-4" aria-hidden />
          <span className="font-semibold text-ink">{minorLabel(scope.minor)}</span>
        </>
      )}
      <span className="num ml-1 rounded-full bg-paper-2 px-2 py-0.5 text-[12px] font-semibold text-ink-2">共 {resultCount} 样</span>
      {hasFilter && (
        <button type="button" onClick={onReset} className="tap relative ml-1 text-[12px] font-semibold text-pine hover:underline" data-testid="shop-cat-reset">
          重置
        </button>
      )}
    </div>
  );
}

function OnlyQuotedButton({ on, orderable, onToggle }: { on: boolean; orderable: number; onToggle: () => void }) {
  if (orderable === 0 && !on) return null;
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      data-testid="shop-cat-only-quoted"
      className={cn(
        'tap relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold whitespace-nowrap transition-colors',
        on ? 'border-pine bg-pine-soft text-pine' : 'border-line bg-card text-ink-2 hover:border-line-strong hover:text-ink',
      )}
    >
      <span className={cn('size-2 rounded-full', on ? 'bg-pine' : 'bg-ink-4')} aria-hidden />
      仅看可下单
      <span className="num opacity-75">（{orderable}）</span>
    </button>
  );
}

/** 桌面端左侧可收起的大类 / 小类手风琴树 */
export function ShopCategorySidebar({
  majors,
  allCount,
  scope,
  expandedMajors,
  onToggleMajor,
  onSelect,
  onCollapse,
}: {
  majors: readonly ShopMajorNode[];
  allCount: number;
  scope: ShopCategoryScope;
  expandedMajors: ReadonlySet<string>;
  onToggleMajor: (major: string) => void;
  onSelect: (scope: ShopCategoryScope) => void;
  onCollapse: () => void;
}) {
  const [treeQuery, setTreeQuery] = useState('');
  const branches = useMemo(() => filterCategoryTree(majors, treeQuery), [majors, treeQuery]);
  const filtering = treeQuery.trim().length > 0;

  return (
    <aside
      aria-label="商品分类导航"
      data-testid="shop-cat-sidebar"
      className="sticky top-3 hidden max-h-[calc(100dvh-7.5rem)] w-[232px] shrink-0 flex-col rounded-2xl border border-line bg-card p-3 shadow-card md:flex lg:w-[244px]"
    >
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-bold text-ink">商品分类</span>
          <span className="num shrink-0 text-[12px] text-ink-3">{majors.length} 大类</span>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          data-testid="shop-cat-collapse"
          aria-label="收起分类侧边栏"
          className="tap relative inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-paper-2 px-2 text-[12px] font-semibold text-ink-2 transition-colors hover:bg-paper-3 hover:text-ink"
        >
          <PanelLeftClose className="size-3.5" aria-hidden />
          收起
        </button>
      </div>

      <div className="relative mb-2">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-4" aria-hidden />
        <input
          type="text"
          value={treeQuery}
          onChange={(e) => setTreeQuery(e.target.value)}
          placeholder="找分类（中文 / 首字母）"
          aria-label="筛选分类名称"
          data-testid="shop-cat-tree-search"
          className="h-9 w-full rounded-lg border border-line bg-paper pr-7 pl-8 text-[12.5px] text-ink transition-colors placeholder:text-ink-4 focus:border-pine"
        />
        {treeQuery && (
          <button
            type="button"
            onClick={() => setTreeQuery('')}
            aria-label="清空分类筛选"
            className="tap absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={() => onSelect(null)}
        data-testid="shop-cat-all"
        className={cn(
          'mb-1 flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold transition-colors',
          scope === null ? 'bg-ink text-paper' : 'bg-paper text-ink hover:bg-paper-2',
        )}
      >
        <span className="truncate">全部商品</span>
        <span className="num shrink-0 text-[12px] opacity-80">{allCount}</span>
      </button>

      <div className="scroll-thin min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain pr-0.5">
        {branches.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-ink-3">没有匹配的分类</p>
        ) : (
          branches.map(({ node, minors }) => {
            const hasMinors = minors.length > 0;
            const isExpanded = filtering || expandedMajors.has(node.major);
            const isMajorDirect = scope?.major === node.major && scope.minor === undefined;
            const isMajorBranch = scope?.major === node.major && scope.minor !== undefined;

            return (
              <div key={node.major} className="rounded-xl">
                <div className={cn('flex items-center rounded-xl transition-colors', isMajorDirect ? 'bg-ink text-paper' : isMajorBranch ? 'bg-pine-tint text-pine' : 'text-ink hover:bg-paper-2')}>
                  {hasMinors ? (
                    <button
                      type="button"
                      onClick={() => onToggleMajor(node.major)}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? `收起${node.label}小类` : `展开${node.label}小类`}
                      data-testid={`shop-cat-toggle-${node.label}`}
                      className="inline-flex size-8 shrink-0 items-center justify-center opacity-75 hover:opacity-100"
                    >
                      <ChevronRight className={cn('size-3.5 transition-transform', isExpanded && 'rotate-90')} aria-hidden />
                    </button>
                  ) : (
                    <span className="w-3 shrink-0" aria-hidden />
                  )}
                  <button
                    type="button"
                    onClick={() => onSelect({ major: node.major })}
                    data-testid={`shop-cat-major-${node.label}`}
                    className="flex min-w-0 flex-1 items-center justify-between gap-1.5 py-2 pr-2.5 text-left"
                  >
                    <span className="truncate text-[13px] font-semibold">{node.label}</span>
                    <span className="num shrink-0 text-[12px] opacity-75">{node.count}</span>
                  </button>
                </div>

                {hasMinors && isExpanded && (
                  <div className="space-y-0.5 py-1 pr-1 pl-7">
                    {minors.map((min) => {
                      const active = scope?.major === node.major && scope.minor === min.minor;
                      return (
                        <button
                          key={min.minor}
                          type="button"
                          onClick={() => onSelect({ major: node.major, minor: min.minor })}
                          data-testid={`shop-cat-minor-${node.label}/${min.label}`}
                          className={cn(
                            'flex w-full items-center justify-between gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                            active ? 'bg-pine font-semibold text-paper' : 'text-ink-2 hover:bg-paper-2 hover:text-ink',
                          )}
                        >
                          <span className="truncate">{min.label}</span>
                          <span className="num shrink-0 text-[12px] opacity-75">{min.count}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

/** 顶部状态与控制条：桌面端收起时吸顶提供「展开分类」「快速切类」；移动端提供抽屉入口 */
export function ShopCategoryToolbar({
  majorsCount,
  scope,
  resultCount,
  orderable,
  onlyQuoted,
  hasFilter,
  sidebarCollapsed,
  onExpandSidebar,
  onOpenDialog,
  onSelect,
  onReset,
  onToggleOnlyQuoted,
}: {
  majorsCount: number;
  scope: ShopCategoryScope;
  resultCount: number;
  orderable: number;
  onlyQuoted: boolean;
  hasFilter: boolean;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onOpenDialog: () => void;
  onSelect: (scope: ShopCategoryScope) => void;
  onReset: () => void;
  onToggleOnlyQuoted: () => void;
}) {
  const mobileLabel = scope ? `${majorLabel(scope.major)}${scope.minor !== undefined ? ` › ${minorLabel(scope.minor)}` : '（全部小类）'}` : `全部分类（${majorsCount} 大类）`;

  return (
    <div className="space-y-2.5">
      {/* 移动端：吸顶分类触发栏（点开两栏分级弹窗） */}
      <div className="sticky top-0 z-10 flex items-center gap-2 rounded-2xl border border-line bg-paper/85 px-2.5 py-2 backdrop-blur-xl md:hidden">
        <button
          type="button"
          onClick={onOpenDialog}
          data-testid="shop-cat-mobile-trigger"
          className="flex h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border border-line-strong bg-card px-3 text-left text-[12.5px] font-semibold text-ink"
        >
          <span className="truncate">{mobileLabel}</span>
          <span className="inline-flex shrink-0 items-center gap-0.5 text-pine">
            切换
            <ChevronDown className="size-3.5" aria-hidden />
          </span>
        </button>
        {scope && (
          <button type="button" onClick={() => onSelect(null)} className="h-9 shrink-0 rounded-xl bg-paper-2 px-3 text-[12.5px] font-semibold text-ink-2 hover:text-ink">
            全部
          </button>
        )}
      </div>

      {/* 桌面端：侧边栏收起时变为吸顶控制栏；展开时为清爽面包屑栏 */}
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2.5',
          sidebarCollapsed
            ? 'sticky top-0 z-10 rounded-2xl border border-line bg-paper/85 px-3 py-2 shadow-card backdrop-blur-xl max-md:static max-md:border-0 max-md:bg-transparent max-md:p-0 max-md:shadow-none max-md:backdrop-blur-none'
            : 'px-0.5',
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {sidebarCollapsed && (
            <>
              <button
                type="button"
                onClick={onExpandSidebar}
                data-testid="shop-cat-expand"
                className="hidden h-8 shrink-0 items-center gap-1.5 rounded-xl bg-pine px-3 text-[12.5px] font-semibold text-paper transition-colors hover:bg-pine-hover md:inline-flex"
              >
                <PanelLeftOpen className="size-3.5" aria-hidden />
                展开分类
              </button>
              <button
                type="button"
                onClick={onOpenDialog}
                data-testid="shop-cat-quick"
                className="hidden h-8 shrink-0 items-center gap-1 rounded-xl border border-pine-soft bg-pine-tint px-2.5 text-[12.5px] font-semibold text-pine transition-colors hover:bg-pine-soft md:inline-flex"
              >
                <LayoutGrid className="size-3.5" aria-hidden />
                快速切类
              </button>
              <span className="hidden h-4 w-px bg-line-strong md:inline-block" aria-hidden />
            </>
          )}
          <ScopeBreadcrumb scope={scope} resultCount={resultCount} hasFilter={hasFilter} onSelect={onSelect} onReset={onReset} />
        </div>
        <OnlyQuotedButton on={onlyQuoted} orderable={orderable} onToggle={onToggleOnlyQuoted} />
      </div>
    </div>
  );
}

/** 移动端分类抽屉 & 桌面端收起时的「快速切类」双栏级联弹窗 */
export function ShopCategoryDialog({
  open,
  onClose,
  majors,
  allCount,
  scope,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  majors: readonly ShopMajorNode[];
  allCount: number;
  scope: ShopCategoryScope;
  onSelect: (scope: ShopCategoryScope) => void;
}) {
  const [query, setQuery] = useState('');
  const [activeMajorKey, setActiveMajorKey] = useState<string | null>(null);

  const focusedMajor = useMemo(() => {
    const key = activeMajorKey ?? scope?.major ?? majors[0]?.major ?? null;
    return majors.find((m) => m.major === key) ?? majors[0] ?? null;
  }, [activeMajorKey, scope, majors]);

  const searchHits = useMemo(() => {
    if (!query.trim()) return [];
    const branches = filterCategoryTree(majors, query);
    const items: { major: string; majorText: string; minor?: string; minorText?: string; count: number }[] = [];
    for (const b of branches) {
      if (b.minors.length === 0) {
        items.push({ major: b.node.major, majorText: b.node.label, count: b.node.count });
      } else {
        for (const min of b.minors) {
          items.push({ major: b.node.major, majorText: b.node.label, minor: min.minor, minorText: min.label, count: min.count });
        }
      }
    }
    return items;
  }, [majors, query]);

  const pick = (next: ShopCategoryScope) => {
    onSelect(next);
    setQuery('');
    setActiveMajorKey(null);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        setQuery('');
        setActiveMajorKey(null);
        onClose();
      }}
      title="按大类 / 小类查找"
      description="先选大类，再点对应小类；也可以直接搜分类名或拼音首字母"
      width="max-w-3xl"
    >
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="快速过滤分类名（支持拼音首字母，如 yj 浴巾、wj 文具）"
            aria-label="过滤商品分类"
            data-testid="shop-cat-dialog-search"
            data-autofocus
            className="h-10 w-full rounded-xl border border-line-strong bg-paper pr-9 pl-9 text-[13px] text-ink placeholder:text-ink-4 focus:border-pine"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="tap absolute top-1/2 right-2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-lg text-ink-3 hover:bg-paper-2 hover:text-ink"
            >
              <X className="size-4" aria-hidden />
            </button>
          )}
        </div>

        {query.trim() ? (
          <div className="max-h-[52dvh] overflow-y-auto overscroll-contain">
            {searchHits.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-ink-3">没有找到匹配的分类</p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {searchHits.map((h) => (
                  <button
                    key={`${h.major}/${h.minor ?? ''}`}
                    type="button"
                    onClick={() => pick(h.minor !== undefined ? { major: h.major, minor: h.minor } : { major: h.major })}
                    className="flex flex-col rounded-xl border border-line bg-paper p-2.5 text-left transition-colors hover:border-pine hover:bg-pine-tint"
                  >
                    <span className="text-[12px] text-ink-3">{h.majorText}</span>
                    <span className="mt-0.5 flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-semibold text-ink">{h.minorText ?? h.majorText}</span>
                      <span className="num shrink-0 text-[12px] font-semibold text-pine">{h.count}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="flex max-h-[54dvh] min-h-[280px] overflow-hidden rounded-xl border border-line">
            <div className="scroll-thin w-[132px] shrink-0 space-y-0.5 overflow-y-auto overscroll-contain border-r border-line bg-paper p-2 sm:w-[200px]">
              <button
                type="button"
                onClick={() => pick(null)}
                className={cn(
                  'mb-1 flex w-full items-center justify-between gap-1 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-semibold transition-colors',
                  scope === null ? 'bg-ink text-paper' : 'text-ink-2 hover:bg-paper-2 hover:text-ink',
                )}
              >
                <span className="truncate">全部商品</span>
                <span className="num shrink-0 text-[12px] opacity-75">{allCount}</span>
              </button>
              {majors.map((m) => {
                const active = focusedMajor?.major === m.major;
                return (
                  <button
                    key={m.major}
                    type="button"
                    onClick={() => {
                      if (m.minors.length === 0) pick({ major: m.major });
                      else setActiveMajorKey(m.major);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-1 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors',
                      active ? 'bg-card font-bold text-pine shadow-card' : 'font-medium text-ink hover:bg-paper-2',
                    )}
                  >
                    <span className="truncate">{m.label}</span>
                    <span className="num shrink-0 text-[12px] opacity-70">{m.count}</span>
                  </button>
                );
              })}
            </div>

            <div className="scroll-thin min-w-0 flex-1 overflow-y-auto overscroll-contain bg-card p-3 sm:p-4">
              {focusedMajor ? (
                <>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-bold text-ink">{focusedMajor.label}</p>
                      <p className="num mt-0.5 text-[12px] text-ink-3">
                        {focusedMajor.minors.length > 0 ? `共 ${focusedMajor.minors.length} 个小类 · ` : ''}
                        {focusedMajor.count} 样商品
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => pick({ major: focusedMajor.major })}
                      className="h-8 shrink-0 rounded-full bg-pine px-3 text-[12px] font-semibold text-paper transition-colors hover:bg-pine-hover"
                    >
                      看整个「{focusedMajor.label}」→
                    </button>
                  </div>
                  {focusedMajor.minors.length > 0 ? (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {focusedMajor.minors.map((min) => {
                        const isSelected = scope?.major === focusedMajor.major && scope.minor === min.minor;
                        return (
                          <button
                            key={min.minor}
                            type="button"
                            onClick={() => pick({ major: focusedMajor.major, minor: min.minor })}
                            className={cn(
                              'flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors',
                              isSelected ? 'border-pine bg-pine-soft text-pine' : 'border-line bg-paper text-ink hover:border-pine hover:bg-pine-tint',
                            )}
                          >
                            <span className="truncate text-[12.5px] font-semibold">{min.label}</span>
                            <span className="num shrink-0 text-[12px] opacity-75">{min.count}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="py-6 text-center text-[12.5px] text-ink-3">该分类下暂未细分小类，可直接查看全部</p>
                  )}
                </>
              ) : (
                <p className="py-8 text-center text-[13px] text-ink-3">暂无分类</p>
              )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

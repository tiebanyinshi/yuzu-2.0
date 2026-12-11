// 商品清单：左边类目树、右边清单。搜编码 / 名称 / 原编号，按状态筛，勾选后批量归类；点一行看档案。
// 名称、价格、上下架在原来的页面改（每行有「去维护」），这里只管编码与类目。

import { useDeferredValue, useMemo, useState } from 'react';
import { ExternalLink, FolderInput, Search } from 'lucide-react';
import { Link } from 'react-router';
import { categoryPath, categorySubtree, FILE_BATCH_MAX, matchesProduct, PRODUCT_SOURCE_LABELS, type LibraryCategory, type LibraryProduct, type ProductLibrary } from '@shared/product-library';
import { cn } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Badge, Button, Input, Notice, Segmented, Select } from '../../components/ui';
import { FileDialog } from './FileDialog';
import { countByCategory, productState, STATE_LABELS, STATE_TONES, useLibraryRefresh, type ProductState } from './lib';
import { ProductSheet } from './ProductSheet';

type Scope = 'all' | 'pending' | number;
type StateFilter = 'all' | Exclude<ProductState, 'pending'>;
const PAGE = 100;

export function ProductListPane({ library, loading, failed, onRetry, retrying }: { library: ProductLibrary | undefined; loading: boolean; failed: boolean; onRetry: () => void; retrying: boolean }) {
  const refresh = useLibraryRefresh();
  const [scope, setScope] = useState<Scope>('all');
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [q, setQ] = useState('');
  const query = useDeferredValue(q);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [shown, setShown] = useState(PAGE);
  // 归类弹窗开着时记的是编号：清单重新读过以后，弹窗里的那几样跟着换成最新的（版本号对得上）
  const [filingIds, setFilingIds] = useState<number[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);

  const categories = library?.categories ?? [];
  const products = library?.products ?? [];
  const counts = useMemo(() => countByCategory(categories, products), [categories, products]);
  const pendingCount = useMemo(() => products.filter((p) => productState(p) === 'pending').length, [products]);
  const rows = useMemo(() => {
    const inScope = typeof scope === 'number' ? categorySubtree(categories, scope) : null;
    const order = new Map(categories.map((c, i) => [c.id, i]));
    return products
      .filter((p) => {
        const state = productState(p);
        if (scope === 'pending') return state === 'pending' && matchesProduct(p, query);
        if (inScope && (p.categoryId === null || !inScope.has(p.categoryId))) return false;
        if (stateFilter !== 'all' && state !== stateFilter) return false;
        return matchesProduct(p, query);
      })
      .sort(
        (a, b) =>
          (a.categoryId === null ? -1 : (order.get(a.categoryId) ?? 0)) - (b.categoryId === null ? -1 : (order.get(b.categoryId) ?? 0)) ||
          (a.skuCode ?? '').localeCompare(b.skuCode ?? '') ||
          a.id - b.id,
      );
  }, [products, categories, scope, stateFilter, query]);
  const visible = rows.slice(0, shown);
  const pickedRows = products.filter((p) => picked.has(p.id));
  const allVisiblePicked = visible.length > 0 && visible.every((p) => picked.has(p.id));
  const opened = openId === null ? null : (products.find((p) => p.id === openId) ?? null);
  const filing = useMemo(() => (filingIds === null ? null : products.filter((p) => filingIds.includes(p.id))), [products, filingIds]);

  const choose = (next: Scope) => {
    setScope(next);
    setShown(PAGE);
  };
  const flip = (ids: number[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    setPicked(next);
  };

  const columns: DataColumn<LibraryProduct>[] = [
    {
      key: 'pick',
      header: (
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-pine)]"
          aria-label="全选这一页"
          checked={allVisiblePicked}
          onChange={(e) =>
            flip(
              visible.map((p) => p.id),
              e.target.checked,
            )
          }
          data-testid="product-pick-all"
        />
      ),
      className: 'w-10',
      cell: (p) => (
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-pine)]"
          aria-label={`选中 ${p.name}`}
          checked={picked.has(p.id)}
          onChange={(e) => flip([p.id], e.target.checked)}
          data-testid={`product-pick-${p.id}`}
        />
      ),
    },
    {
      key: 'code',
      header: 'SKU 编码',
      className: 'whitespace-nowrap',
      cell: (p) => (p.skuCode ? <span className="num font-bold text-ink">{p.skuCode}</span> : <span className="text-ink-3">待发</span>),
      cellTestId: (p) => `product-code-${p.id}`,
    },
    {
      key: 'name',
      header: '名称',
      className: 'min-w-[180px] whitespace-normal',
      cell: (p) => (
        <div className="min-w-0">
          <p className="font-bold [overflow-wrap:anywhere] text-ink">{p.name}</p>
          {p.spec && <p className="text-[12px] [overflow-wrap:anywhere] text-ink-3">{p.spec}</p>}
        </div>
      ),
    },
    {
      key: 'category',
      header: '类目',
      className: 'min-w-[150px] whitespace-normal',
      cell: (p) => (p.categoryId === null ? <span className="text-ember">还没归类</span> : <span className="text-ink-2">{categoryPath(categories, p.categoryId)}</span>),
    },
    {
      key: 'price',
      header: '价格',
      className: 'whitespace-nowrap',
      numeric: true,
      // 几档价一档一行（「12 小时 ¥499.00 · 24 小时 ¥599.00」「专业 ¥499.00 / 资深 ¥599.00」），不从一个价中间折断；「¥68.00 / 斤」这种单位不拆
      cell: (p) => (
        <span className="inline-flex flex-col items-end">
          {p.priceText.split(/ · | \/ (?=\S+ ¥)/).map((part) => (
            <span key={part}>{part}</span>
          ))}
        </span>
      ),
    },
    {
      key: 'state',
      header: '状态',
      className: 'whitespace-nowrap',
      cell: (p) => {
        const s = productState(p);
        return <Badge tone={STATE_TONES[s]}>{STATE_LABELS[s]}</Badge>;
      },
    },
    {
      key: 'ops',
      // 手机上固定在右边的这一列只留「归类」按钮（档案在哪点开抽屉看），不挡住名称
      header: <span className="max-sm:hidden">档案在哪</span>,
      align: 'right',
      sticky: 'right',
      className: 'whitespace-nowrap',
      cell: (p) => (
        <span className="inline-flex items-center gap-1">
          <Button size="sm" variant={p.skuCode === null && !p.gone ? 'primary' : 'quiet'} onClick={() => setFilingIds([p.id])} data-testid={`product-file-${p.id}`}>
            {p.skuCode === null ? '归类' : '换类目'}
          </Button>
          {p.link && (
            <Link
              to={p.link}
              className="tap relative inline-flex h-8 items-center gap-1 rounded-md px-2 text-[12.5px] font-bold text-ink-3 hover:text-ink max-sm:hidden"
              title={`名称、价格、上下架在「${PRODUCT_SOURCE_LABELS[p.sourceKind]}」里改`}
            >
              {PRODUCT_SOURCE_LABELS[p.sourceKind]}
              <ExternalLink className="size-3.5" />
            </Link>
          )}
          {!p.link && <span className="px-2 text-[12.5px] text-ink-3 max-sm:hidden">{PRODUCT_SOURCE_LABELS[p.sourceKind]}</span>}
        </span>
      ),
    },
  ];

  return (
    <div className="grid gap-5 min-[1440px]:grid-cols-[236px_minmax(0,1fr)]" data-testid="product-list">
      {/* 类目：宽屏是左边一棵树，窄屏收成一个下拉 */}
      <nav aria-label="按类目看" className="max-[1439px]:hidden">
        <CategoryTree categories={categories} counts={counts} total={products.length} pendingCount={pendingCount} scope={scope} onChoose={choose} />
      </nav>
      <div className="min-w-0 space-y-3">
        <div className="min-[1440px]:hidden">
          <Select value={String(scope)} onChange={(e) => choose(e.target.value === 'all' || e.target.value === 'pending' ? e.target.value : Number(e.target.value))} aria-label="按类目看">
            <option value="all">全部商品（{products.length}）</option>
            <option value="pending">待建档（{pendingCount}）</option>
            {categories
              .filter((c) => c.active)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {'　'.repeat(c.level - 1)}
                  {c.code} {c.name}（{counts.get(c.id) ?? 0}）
                </option>
              ))}
          </Select>
        </div>
        {pendingCount > 0 && scope !== 'pending' && (
          <Notice
            tone="warning"
            title={`有 ${pendingCount} 样商品待建档`}
            action={
              <Button size="sm" onClick={() => choose('pending')} data-testid="product-go-pending">
                去归类
              </Button>
            }
          >
            系统认不出它们该放哪个类目，所以还没发编码。归类以后自动取号。
          </Notice>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" />
            <Input
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setShown(PAGE);
              }}
              placeholder="搜编码、名称、原编号"
              aria-label="搜商品"
              className="pl-9"
              data-testid="product-search"
            />
          </div>
          {scope !== 'pending' && (
            <Segmented
              size="sm"
              value={stateFilter}
              onChange={(v) => {
                setStateFilter(v);
                setShown(PAGE);
              }}
              ariaLabel="按状态看"
              options={[
                { value: 'all', label: '全部' },
                { value: 'active', label: '在用' },
                { value: 'inactive', label: '停用' },
                { value: 'gone', label: '已删' },
              ]}
            />
          )}
        </div>
        {picked.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-pine/40 bg-pine-tint px-3 py-2" data-testid="product-batch-bar">
            <span className="text-[13px] font-bold text-ink">已选 {picked.size} 样</span>
            <Button
              size="sm"
              variant="primary"
              icon={<FolderInput className="size-4" />}
              disabled={picked.size > FILE_BATCH_MAX}
              onClick={() => setFilingIds(pickedRows.map((p) => p.id))}
              data-testid="product-batch-file"
            >
              归到一个类目
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
              不选了
            </Button>
            {picked.size > FILE_BATCH_MAX && <span className="text-[12.5px] text-clay">一次最多归 {FILE_BATCH_MAX} 样，请少选一些</span>}
          </div>
        )}
        <DataTable
          tableClassName="w-full"
          columns={columns}
          rows={library ? visible : undefined}
          rowKey={(p) => p.id}
          onRowClick={(p) => setOpenId(p.id)}
          rowLabel={(p) => `看 ${p.name} 的档案`}
          rowTestId={(p) => `product-row-${p.id}`}
          rowClassName={(p) => cn(p.gone && 'opacity-60')}
          loading={loading}
          failed={failed}
          onRetry={onRetry}
          retrying={retrying}
          failedTitle="商品库没有取回来，请重试"
          empty={q || stateFilter !== 'all' || scope !== 'all' ? '没有符合条件的商品' : '商品库里还没有商品'}
          emptyDescription={q || stateFilter !== 'all' || scope !== 'all' ? '换个词搜，或点「全部商品」看全部。' : '在全品类价目表、消费项目、菜品、门票这些页面建的商品，一分钟内会自动登记到这里。'}
          emptyAction={
            q || stateFilter !== 'all' || scope !== 'all' ? (
              <Button
                size="sm"
                onClick={() => {
                  setQ('');
                  setStateFilter('all');
                  choose('all');
                }}
              >
                清除筛选
              </Button>
            ) : undefined
          }
          testId="product-table"
        />
        {rows.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-3">
            <span data-testid="product-count">
              共 {rows.length} 样{rows.length > visible.length ? `，先显示 ${visible.length} 样` : ''}
            </span>
            {rows.length > visible.length && (
              <Button size="sm" onClick={() => setShown(shown + PAGE)} data-testid="product-more">
                再显示 {Math.min(PAGE, rows.length - visible.length)} 样
              </Button>
            )}
          </div>
        )}
      </div>
      {filing && filing.length > 0 && (
        <FileDialog
          products={filing}
          categories={categories}
          initialCategoryId={typeof scope === 'number' ? scope : null}
          onClose={() => setFilingIds(null)}
          onDone={() => {
            setFilingIds(null);
            setPicked(new Set());
            void refresh();
          }}
        />
      )}
      {opened && !filing && <ProductSheet key={`${opened.id}-${opened.version}`} product={opened} categories={categories} onClose={() => setOpenId(null)} onFile={() => setFilingIds([opened.id])} />}
    </div>
  );
}

function CategoryTree({
  categories,
  counts,
  total,
  pendingCount,
  scope,
  onChoose,
}: {
  categories: LibraryCategory[];
  counts: Map<number, number>;
  total: number;
  pendingCount: number;
  scope: Scope;
  onChoose: (s: Scope) => void;
}) {
  const item = (key: Scope, label: string, count: number, opts: { code?: string; level?: number; tone?: 'ember' } = {}) => {
    const on = scope === key;
    return (
      <li key={String(key)}>
        <button
          type="button"
          aria-current={on ? 'true' : undefined}
          onClick={() => onChoose(key)}
          className={cn(
            'tap relative flex min-h-9 w-full items-center gap-2 rounded-md py-1.5 pr-2 text-left text-[13px] transition-colors',
            opts.level === 2 ? 'pl-6' : opts.level === 3 ? 'pl-10' : 'pl-2',
            on ? 'bg-pine-soft font-bold text-pine' : opts.level && opts.level > 1 ? 'text-ink-2 hover:bg-paper-2' : 'font-bold text-ink hover:bg-paper-2',
          )}
          data-testid={`product-scope-${opts.code ?? key}`}
        >
          {opts.code && opts.level === 1 && <span className="num w-6 shrink-0 text-[12px] text-ink-3">{opts.code}</span>}
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
          <span className={cn('num shrink-0 text-[12px]', opts.tone === 'ember' && count > 0 ? 'font-bold text-ember' : 'text-ink-3')}>{count}</span>
        </button>
      </li>
    );
  };
  return (
    <ul className="space-y-0.5">
      {item('all', '全部商品', total)}
      {item('pending', '待建档', pendingCount, { tone: 'ember' })}
      <li aria-hidden className="my-1.5 border-t border-line" />
      {categories
        .filter((c) => c.active || (counts.get(c.id) ?? 0) > 0)
        // 一级都列；下面的只列有商品的，或正在看的那个一级下面的
        .filter((c) => c.level === 1 || (counts.get(c.id) ?? 0) > 0 || (typeof scope === 'number' && categories.find((x) => x.id === scope)?.prefix === c.prefix))
        .map((c) => item(c.id, c.name, counts.get(c.id) ?? 0, { code: c.code, level: c.level }))}
    </ul>
  );
}

// 还没归类的 SKU（店主 2026-12-26「旧编码也换」）：系统按名称先分好小类，人一组一组核对，勾了「核对过了」的才写；归类的同时换成八位新编码。
// 分错的点开勾出来，改到别的小类；没把握的单独一组，留给人选。没写之前什么都不动，可以分几次做。
import { useMemo, useState } from 'react';
import { ArrowLeft, ChevronDown, Search } from 'lucide-react';
import { majorCodeOf, type MaterialCategoryOpResult, type MaterialCategoryRow, type UnclassifiedItem } from '@shared/material-categories';
import { cn } from '../../../lib/utils';
import { LoadFailed } from '../../../components/LoadFailed';
import { EmptyState } from '../../../components/EmptyState';
import { Dialog } from '../../../components/Overlay';
import { useToast } from '../../../components/Toast';
import { Button, Notice, Skeleton } from '../../../components/ui';
import { useImeSearch } from '../../../lib/imeSearch';
import { CategoryPicker } from './CategoryPicker';
import { CATEGORY_API, useCategoryWrite, useUnclassified } from './useCategories';

/** 没把握、先不归的那一组 */
const UNSURE = 0;
interface Group {
  id: number;
  category: MaterialCategoryRow | null;
  items: UnclassifiedItem[];
}

function groupsOf(items: readonly UnclassifiedItem[], moved: Readonly<Record<number, number>>, categories: readonly MaterialCategoryRow[]): Group[] {
  const by = new Map<number, UnclassifiedItem[]>();
  for (const i of items) {
    const to = moved[i.id] ?? i.suggestedId ?? UNSURE;
    const list = by.get(to);
    if (list) list.push(i);
    else by.set(to, [i]);
  }
  const known = categories.filter((c) => by.has(c.id)).map((c) => ({ id: c.id, category: c, items: by.get(c.id)! }));
  const ids = new Set(known.map((g) => g.id));
  // 建议的小类刚好被停用、改没了的，也算没把握
  const rest = [...by].filter(([id]) => !ids.has(id)).flatMap(([, list]) => list);
  return rest.length ? [...known, { id: UNSURE, category: null, items: rest }] : known;
}
const textOf = (i: UnclassifiedItem) => `${i.code} ${i.name} ${i.specification} ${i.category}`.toLowerCase();

export function UnclassifiedPanel({ categories, onBack }: { categories: readonly MaterialCategoryRow[]; onBack: () => void }) {
  const toast = useToast();
  const items = useUnclassified(true);
  const write = useCategoryWrite('material_category');
  const search = useImeSearch();
  /** 人改过的：物料 → 小类，UNSURE = 先不归 */
  const [moved, setMoved] = useState<Record<number, number>>({});
  const [checked, setChecked] = useState<number[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [confirming, setConfirming] = useState(false);
  const groups = useMemo(() => groupsOf(items.data ?? [], moved, categories), [items.data, moved, categories]);
  const q = search.query.toLowerCase();
  const shown = useMemo(() => groups.map((g) => ({ ...g, hits: q ? g.items.filter((i) => textOf(i).includes(q)) : g.items })).filter((g) => g.hits.length), [groups, q]);
  const ready = groups.filter((g) => g.category);
  const chosen = ready.filter((g) => checked.includes(g.id));
  const total = chosen.reduce((n, g) => n + g.items.length, 0);
  const all = ready.length > 0 && chosen.length === ready.length;
  const move = (ids: readonly number[], to: number) => {
    setMoved((m) => ({ ...m, ...Object.fromEntries(ids.map((id) => [id, to])) }));
    setPicked([]);
  };
  const save = async () => {
    const r = await write.run<MaterialCategoryOpResult>({
      url: `${CATEGORY_API}/assign`,
      body: { groups: chosen.map((g) => ({ categoryId: g.id, materialIds: g.items.map((i) => i.id) })) },
      summary: `归类并换编码：${chosen.length} 个小类、${total} 样 SKU`,
      timeoutMs: 60_000,
    });
    setConfirming(false);
    if (r.status === 'error') return;
    if (r.status === 'ok') toast({ tone: 'success', title: `已归类 ${r.result.materials} 样，换了 ${r.result.recoded} 个新编码`, body: '旧编码照样搜得到。谁归的、归到哪里都有记录。' });
    setChecked([]);
    setPicked([]);
    setOpenId(null);
  };
  return (
    <section data-testid="unclassified">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Button size="sm" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={onBack}>
          返回分类表
        </Button>
        <p className="min-w-0 flex-1 basis-60 text-[13px] text-ink-3">
          已经按名称先分好了，请一组一组看：对的勾上，不对的点开改到别的小类。写入时换成 8 位新编码，旧编码照样搜得到，库存和单据都不动。可以分几次做。
        </p>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            {...search.bind}
            placeholder="搜名称、规格、编码、原来的分类"
            aria-label="搜没归类的 SKU"
            className="h-11 w-full rounded-md border border-line-strong bg-card pr-3 pl-9 text-[14px] outline-none focus:border-pine"
            data-testid="unclassified-search"
          />
        </div>
      </div>
      {items.isPending ? (
        <Skeleton className="h-64" />
      ) : items.error ? (
        <LoadFailed title="没归类的 SKU 没有取回来" onRetry={() => void items.refetch()} retrying={items.isFetching} />
      ) : !items.data.length ? (
        <EmptyState art="leaf" title="全部归好类了" className="rounded-lg border border-dashed border-line-strong" />
      ) : (
        <>
          {!shown.length && <p className="rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13.5px] text-ink-3">没有符合「{search.query}」的 SKU</p>}
          <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card shadow-card empty:hidden">
            {shown.map((g, n) => (
              <GroupRow
                key={g.id}
                group={g}
                hits={g.hits}
                heading={g.category && (n === 0 || majorCodeOf(shown[n - 1]!.category?.code ?? '') !== majorCodeOf(g.category.code)) ? `${majorCodeOf(g.category.code)} ${g.category.majorName}` : null}
                categories={categories}
                open={q !== '' || openId === g.id}
                onOpen={() => {
                  setPicked([]);
                  setOpenId(openId === g.id ? null : g.id);
                }}
                checked={checked.includes(g.id)}
                onCheck={(on) => setChecked((l) => (on ? [...l, g.id] : l.filter((x) => x !== g.id)))}
                picked={picked}
                onPick={setPicked}
                onMove={move}
              />
            ))}
          </ul>
          <div className="sticky bottom-0 z-10 -mx-1 mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-card px-4 py-3 shadow-pop">
            <p className="min-w-0 flex-1 basis-full text-[13.5px] sm:basis-0" data-testid="unclassified-total">
              {chosen.length ? (
                <>
                  核对过 {chosen.length} 个小类，共 <b className="num">{total}</b> 样
                </>
              ) : (
                '还没有勾「核对过了」的'
              )}
            </p>
            <Button variant="secondary" disabled={!ready.length} onClick={() => setChecked(all ? [] : ready.map((g) => g.id))} data-testid="unclassified-check-all">
              {all ? '全部取消' : '全部勾上'}
            </Button>
            <Button variant="primary" loading={write.busy} disabled={!chosen.length || write.blocked} onClick={() => setConfirming(true)} data-testid="unclassified-save">
              归类并换编码
            </Button>
          </div>
          {write.blocked && <Notice tone="warning" title="上一次分类修改还没确认结果，请先在页面上方处理" className="mt-2" />}
          {write.error && <Notice tone="error" title={write.error} className="mt-2" />}
        </>
      )}
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        width="max-w-md"
        title={`${total} 样归类并换编码`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={write.busy}>
              再看看
            </Button>
            <Button variant="primary" loading={write.busy} onClick={() => void save()} data-testid="unclassified-confirm">
              确认
            </Button>
          </>
        }
      >
        <p className="text-[14px] leading-relaxed text-ink-2">
          归到 {chosen.length} 个小类，还是旧编码的换成 8 位新编码（小类 4 位 + 流水 4 位）。<b className="text-ink">新编码发了以后不再变</b>
          ，以后改小类也不换；旧编码照样搜得到，已经贴好的标签和导入表格继续能用。
        </p>
      </Dialog>
    </section>
  );
}

function GroupRow({
  group: g,
  hits,
  heading,
  categories,
  open,
  onOpen,
  checked,
  onCheck,
  picked,
  onPick,
  onMove,
}: {
  group: Group;
  hits: readonly UnclassifiedItem[];
  /** 换了一个大类时，上面写一行大类 */
  heading: string | null;
  categories: readonly MaterialCategoryRow[];
  open: boolean;
  onOpen: () => void;
  checked: boolean;
  onCheck: (on: boolean) => void;
  picked: readonly number[];
  onPick: (ids: number[]) => void;
  onMove: (ids: readonly number[], to: number) => void;
}) {
  const key = g.category?.code ?? 'none';
  const name = g.category ? `${g.category.code} ${g.category.name}` : '没把握的';
  return (
    <li data-testid={`unclassified-${key}`}>
      {heading && <p className="bg-paper-2/60 px-4 py-1.5 text-[12.5px] font-semibold text-ink-3">{heading}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
        <button type="button" aria-expanded={open} onClick={onOpen} className="flex min-h-11 min-w-0 flex-1 basis-60 items-center gap-3 text-left" data-testid={`unclassified-open-${key}`}>
          <ChevronDown className={cn('size-4 shrink-0 text-ink-3 transition-transform', !open && '-rotate-90')} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline gap-x-2 text-[14px] font-bold">
              {g.category && <span className="num text-ink-3">{g.category.code}</span>}
              {g.category?.name ?? '没把握的'}
              <span className="num text-[13px] font-semibold text-ink-3">
                {g.items.length} 样{hits.length < g.items.length && `，符合 ${hits.length} 样`}
              </span>
            </span>
            <span className="block truncate text-[12.5px] text-ink-3">
              {g.category
                ? g.items
                    .slice(0, 6)
                    .map((i) => i.name)
                    .join('、')
                : '名称看不出是哪一类，或者分类表里没有合适的（如药品、图书）。点开改到合适的小类，没有的先留着'}
            </span>
          </span>
        </button>
        {g.category && (
          <label className="relative flex min-h-11 cursor-pointer items-center gap-2 text-[13.5px] font-semibold">
            <input
              type="checkbox"
              className="size-5 accent-pine"
              checked={checked}
              onChange={(e) => onCheck(e.target.checked)}
              aria-label={`${name} 核对过了`}
              data-testid={`unclassified-check-${key}`}
            />
            核对过了
          </label>
        )}
      </div>
      {open && <GroupItems group={g} hits={hits} categories={categories} picked={picked} onPick={onPick} onMove={onMove} testKey={key} />}
    </li>
  );
}

/** 点开的一组最多先列这么多；搜的时候几组一起展开，每组少列些，再多请写细一点 */
const LIST_LIMIT = 600;
const SEARCH_LIMIT = 60;

function GroupItems({
  group: g,
  hits,
  categories,
  picked,
  onPick,
  onMove,
  testKey,
}: {
  group: Group;
  hits: readonly UnclassifiedItem[];
  categories: readonly MaterialCategoryRow[];
  picked: readonly number[];
  onPick: (ids: number[]) => void;
  onMove: (ids: readonly number[], to: number) => void;
  testKey: string;
}) {
  const list = hits.slice(0, hits.length < g.items.length ? SEARCH_LIMIT : LIST_LIMIT);
  const own = new Set(list.map((i) => i.id));
  const mine = picked.filter((id) => own.has(id));
  const toggle = (id: number, on: boolean) => onPick(on ? [...picked, id] : picked.filter((x) => x !== id));
  return (
    <div className="mx-4 mb-3 rounded-md border border-line bg-paper-2/40">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-[13px]">
        <span className="min-w-0 flex-1 text-ink-3">{mine.length ? `已选 ${mine.length} 样` : '分错的勾出来，改到别的小类'}</span>
        <Button size="sm" variant="ghost" onClick={() => onPick(mine.length === list.length ? [] : [...own])}>
          {mine.length === list.length ? '全不选' : '全选'}
        </Button>
        {g.category && (
          <Button size="sm" variant="ghost" disabled={!mine.length} onClick={() => onMove(mine, UNSURE)} data-testid={`unclassified-skip-${testKey}`}>
            先不归
          </Button>
        )}
        <div className="w-full sm:w-72">
          <CategoryPicker
            categories={categories}
            value={null}
            disabled={!mine.length}
            onChange={(c) => onMove(mine, c.id)}
            placeholder={mine.length ? '改到哪个小类' : '先勾几样'}
            label="选中的改到"
            testId={`unclassified-move-${testKey}`}
          />
        </div>
      </div>
      <ul className="scroll-thin grid max-h-96 overflow-y-auto overscroll-contain lg:grid-cols-2">
        {list.map((i) => (
          <li key={i.id}>
            <label className="relative flex min-h-11 cursor-pointer items-center gap-2.5 px-3 py-1.5 text-[13px] hover:bg-paper-2">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-pine"
                checked={picked.includes(i.id)}
                onChange={(e) => toggle(i.id, e.target.checked)}
                data-testid={`unclassified-item-${i.id}`}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  <b>{i.name}</b> <span className="text-ink-3">{i.specification}</span>
                </span>
                <span className="block truncate text-[12px] text-ink-3">
                  <span className="num">{i.code}</span>
                  {i.category && ` · 原来的分类：${i.category}`}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {hits.length > list.length && (
        <p className="border-t border-line px-3 py-2 text-[12.5px] text-ink-3">
          先列 {list.length} 样，还有 {hits.length - list.length} 样，搜一下更快
        </p>
      )}
    </div>
  );
}

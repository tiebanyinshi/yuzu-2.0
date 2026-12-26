// 还没归类的 SKU：按原来的文字分类分组，每组选一次小类，一次写入。编码不变；组里混着别的东西的，点开把不归的去掉勾，留到下一次。
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import type { MaterialCategoryOpResult, MaterialCategoryRow, UnclassifiedGroup, UnclassifiedItem } from '@shared/material-categories';
import { api } from '../../../lib/api';
import { LoadFailed } from '../../../components/LoadFailed';
import { EmptyState } from '../../../components/EmptyState';
import { useToast } from '../../../components/Toast';
import { Button, Notice, Skeleton } from '../../../components/ui';
import { CategoryPicker } from './CategoryPicker';
import { CATEGORY_API, useCategoryWrite, useUnclassified } from './useCategories';

const NONE: readonly number[] = [];

export function UnclassifiedPanel({ categories, onBack }: { categories: readonly MaterialCategoryRow[]; onBack: () => void }) {
  const toast = useToast();
  const groups = useUnclassified(true);
  const write = useCategoryWrite('material_category');
  /** 人选的；没动过的用「名字一样」的建议，null = 去掉建议、先不归 */
  const [picked, setPicked] = useState<Record<string, number | null>>({});
  const [except, setExcept] = useState<Record<string, number[]>>({});
  const [openText, setOpenText] = useState<string | null>(null);
  const chosen = useMemo(() => {
    const out: { group: UnclassifiedGroup; categoryId: number; exceptIds: number[]; count: number }[] = [];
    for (const g of groups.data ?? []) {
      const id = g.text in picked ? picked[g.text]! : g.suggestedId;
      const skip = except[g.text] ?? [];
      if (id && g.total > skip.length) out.push({ group: g, categoryId: id, exceptIds: skip, count: g.total - skip.length });
    }
    return out;
  }, [groups.data, picked, except]);
  const total = chosen.reduce((n, c) => n + c.count, 0);
  const save = async () => {
    const r = await write.run<MaterialCategoryOpResult>({
      url: `${CATEGORY_API}/assign`,
      body: { groups: chosen.map((c) => ({ text: c.group.text, categoryId: c.categoryId, exceptIds: c.exceptIds })) },
      summary: `归类 ${chosen.length} 组、约 ${total} 样 SKU`,
    });
    if (r.status === 'error') return;
    if (r.status === 'ok') toast({ tone: 'success', title: `已归类 ${r.result.materials} 样`, body: '编码没有变，谁归的、归到哪里都有记录。' });
    setPicked({});
    setExcept({});
    setOpenText(null);
  };
  return (
    <section data-testid="unclassified">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Button size="sm" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={onBack}>
          返回分类表
        </Button>
        <p className="min-w-0 flex-1 basis-60 text-[13px] text-ink-3">按原来的分类分好了组，每组选一次小类就行。编码不变，库存和单据都不动；名字一样的已经先替你选上。</p>
      </div>
      {groups.isPending ? (
        <Skeleton className="h-64" />
      ) : groups.error ? (
        <LoadFailed title="没归类的 SKU 没有取回来" onRetry={() => void groups.refetch()} retrying={groups.isFetching} />
      ) : !groups.data.length ? (
        <EmptyState art="leaf" title="全部归好类了" className="rounded-lg border border-dashed border-line-strong" />
      ) : (
        <>
          <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card shadow-card">
            {groups.data.map((g) => {
              const value = g.text in picked ? picked[g.text]! : g.suggestedId;
              const skip = except[g.text] ?? NONE;
              const open = openText === g.text;
              return (
                <li key={g.text || '-'} className="px-4 py-3" data-testid={`unclassified-${g.text || 'none'}`}>
                  <div className="grid items-center gap-x-4 gap-y-2 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-baseline gap-x-2 text-[14px] font-bold">
                        <span className="[overflow-wrap:anywhere]">{g.text || '没填分类'}</span>
                        <span className="num text-[13px] font-semibold text-ink-3">
                          {g.total} 样{g.active < g.total ? `（停用 ${g.total - g.active}）` : ''}
                          {skip.length > 0 && `，先不归 ${skip.length} 样`}
                        </span>
                      </p>
                      <p className="truncate text-[12.5px] text-ink-3">{g.samples.join('、')}</p>
                      <Button size="sm" variant="ghost" className="-ml-3" aria-expanded={open} onClick={() => setOpenText(open ? null : g.text)} data-testid={`unclassified-open-${g.text || 'none'}`}>
                        {open ? '收起' : '看是哪些'}
                      </Button>
                    </div>
                    <div className="flex items-center gap-1">
                      <div className="min-w-0 flex-1">
                        <CategoryPicker
                          categories={categories}
                          value={value}
                          onChange={(c) => setPicked((p) => ({ ...p, [g.text]: c.id }))}
                          placeholder="先不归"
                          label={`「${g.text || '没填分类'}」归到`}
                          testId={`unclassified-pick-${g.text || 'none'}`}
                        />
                      </div>
                      {value && (
                        <Button size="sm" variant="ghost" onClick={() => setPicked((p) => ({ ...p, [g.text]: null }))} aria-label={`「${g.text || '没填分类'}」先不归`}>
                          不归
                        </Button>
                      )}
                    </div>
                  </div>
                  {open && <GroupItems text={g.text} skip={skip} onSkip={(ids) => setExcept((e) => ({ ...e, [g.text]: ids }))} />}
                </li>
              );
            })}
          </ul>
          <div className="sticky bottom-0 z-10 -mx-1 mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-card px-4 py-3 shadow-pop">
            <p className="min-w-0 flex-1 text-[13.5px]" data-testid="unclassified-total">
              {chosen.length ? (
                <>
                  选好 {chosen.length} 组，共 <b className="num">{total}</b> 样
                </>
              ) : (
                '还没有选小类'
              )}
            </p>
            <Button variant="primary" loading={write.busy} disabled={!chosen.length || write.blocked} onClick={() => void save()} data-testid="unclassified-save">
              归类
            </Button>
          </div>
          {write.blocked && <Notice tone="warning" title="上一次分类修改还没确认结果，请先在页面上方处理" className="mt-2" />}
          {write.error && <Notice tone="error" title={write.error} className="mt-2" />}
        </>
      )}
    </section>
  );
}

function GroupItems({ text, skip, onSkip }: { text: string; skip: readonly number[]; onSkip: (ids: number[]) => void }) {
  const items = useQuery({
    queryKey: ['inv', 'material-categories', 'unclassified', 'items', text],
    queryFn: () => api.get<UnclassifiedItem[]>(`${CATEGORY_API}/unclassified/items?text=${encodeURIComponent(text)}`),
  });
  if (items.error) return <LoadFailed title="没有取回来" onRetry={() => void items.refetch()} retrying={items.isFetching} />;
  if (!items.data) return <Skeleton className="mt-2 h-24" />;
  const all = items.data.map((i) => i.id);
  return (
    <div className="mt-2 rounded-md border border-line bg-paper-2/40">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-[12.5px] text-ink-3">
        <span className="min-w-0 flex-1">去掉勾的先不归，留在这一组里下次再选</span>
        <Button size="sm" variant="ghost" onClick={() => onSkip(skip.length ? [] : all)}>
          {skip.length ? '全勾上' : '全去掉'}
        </Button>
      </div>
      <ul className="scroll-thin grid max-h-72 overflow-y-auto overscroll-contain sm:grid-cols-2">
        {items.data.map((i) => (
          <li key={i.id}>
            <label className="relative flex min-h-11 cursor-pointer items-center gap-2.5 px-3 py-1.5 text-[13px] hover:bg-paper-2">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-pine"
                checked={!skip.includes(i.id)}
                onChange={(e) => onSkip(e.target.checked ? skip.filter((x) => x !== i.id) : [...skip, i.id])}
                data-testid={`unclassified-item-${i.id}`}
              />
              <span className="min-w-0 flex-1 truncate">
                <b>{i.name}</b> <span className="text-ink-3">{i.specification}</span>
              </span>
              <span className="num shrink-0 text-[12px] text-ink-3">
                {i.code}
                {!i.active && ' 停用'}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

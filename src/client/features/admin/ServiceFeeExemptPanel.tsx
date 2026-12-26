// 不收服务费的项目（2026-12-18，PENDING_DECISIONS FJ56）：在「手牌 → 前台规则」服务费卡片里集中设。
// 列出现在不收服务费的项目（菜、消费项目都有），能移出；「添加项目」弹窗里搜名称、勾几项一起加入。
// 改的是项目上那一个勾（与「价目与套餐 → 消费项目」的「不收服务费」同一列）：手牌、团员、桌台结账算服务费时都不算它。
// 写入是整份状态（设成不收 / 收），没收到结果时重新读一遍就是查回；原样再点一次结果一样，不会多改。
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus, Search } from 'lucide-react';
import { feeExemptMatches, MAX_FEE_EXEMPT_BATCH, type FeeExemptInput, type FeeExemptItem, type FeeExemptList } from '@shared/service-fee-exempt';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { cn } from '../../lib/utils';
import { invalidateDomain } from '../../lib/queryDomains';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Field, Input, Notice, Segmented, Skeleton } from '../../components/ui';
import { flipped } from './listOps';

const URL = '/api/admin/service-fee-exempt';
const QUERY_KEY = ['service-fee-exempt'] as const;
/** 弹窗里一次最多列几项，再多的搜名称缩小范围 */
const MAX_SHOWN = 120;

type Kind = 'all' | 'dish' | 'other';
const KIND_OPTIONS: { value: Kind; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'dish', label: '菜品' },
  { value: 'other', label: '其他项目' },
];

const offLabel = (i: FeeExemptItem) => (i.dish ? '下架' : '停用');

export function ServiceFeeExemptPanel() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: QUERY_KEY, queryFn: () => api.get<FeeExemptList>(URL) });
  const [picking, setPicking] = useState(false);
  const [removing, setRemoving] = useState<number | null>(null);
  const [error, setError] = useState<{ title: string; body?: string } | null>(null);

  const exempt = useMemo(() => (list.data?.items ?? []).filter((i) => i.noServiceFee), [list.data]);

  /** 设成不收 / 照收；成功了用回包里的整份列表；没收到结果重新读一遍（整份状态，读回来就是现在的样子） */
  const save = async (itemIds: number[], noServiceFee: boolean): Promise<boolean> => {
    setError(null);
    try {
      const body: FeeExemptInput = { itemIds, noServiceFee };
      qc.setQueryData(QUERY_KEY, await api.put<FeeExemptList>(URL, body));
      void invalidateDomain(qc, 'prices', { keep: QUERY_KEY });
      return true;
    } catch (e) {
      if (e instanceof UncertainError) {
        setError({ title: '没收到结果，已重新读取', body: '看一下下面的列表是不是想要的样子；不是就再操作一次（同样的设置再提交不会多改）。' });
        void list.refetch();
      } else {
        setError({ title: errorMessage(e) });
        void list.refetch();
      }
      return false;
    }
  };

  const remove = async (i: FeeExemptItem) => {
    setRemoving(i.id);
    await save([i.id], false);
    setRemoving(null);
  };

  return (
    <div className="mt-5 border-t border-line pt-4" data-testid="fee-exempt">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[14px] font-semibold text-ink">不收服务费的项目{list.data && <span className="ml-1 font-normal text-ink-3 num">（{exempt.length}）</span>}</h3>
        <Button size="sm" icon={<Plus className="size-4" aria-hidden />} disabled={!list.data} onClick={() => setPicking(true)} data-testid="fee-exempt-add">
          添加项目
        </Button>
      </div>
      <p className="mt-1 text-[12.5px] text-ink-3">
        这里的项目照价收，结账算服务费时不算它：手牌结账、团员结账、桌台结账都一样（如开瓶费、赔偿费）。菜也能加。按结账那一刻算，已结账的不变；项目全公司一套，各店一样。
      </p>
      {error && (
        <Notice tone="error" title={error.title} className="mt-3" data-testid="fee-exempt-error">
          {error.body}
        </Notice>
      )}
      {list.isPending ? (
        <div className="mt-3 grid gap-2">
          <Skeleton className="h-11" />
          <Skeleton className="h-11" />
        </div>
      ) : list.isError ? (
        <LoadFailed title="不收服务费的项目没取回来" onRetry={() => void list.refetch()} retrying={list.isFetching} className="mt-3">
          {errorMessage(list.error)}
        </LoadFailed>
      ) : exempt.length === 0 ? (
        <p className="mt-3 rounded-md border border-dashed border-line-strong px-4 py-3 text-[13px] text-ink-3" data-testid="fee-exempt-empty">
          还没有：所有项目都收服务费。点「添加项目」选开瓶费这类不收的。
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line rounded-md border border-line" data-testid="fee-exempt-list">
          {exempt.map((i) => (
            <li key={i.id} className="flex min-w-0 items-center gap-3 px-3 py-2" data-testid="fee-exempt-row">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-semibold text-ink">{i.name}</p>
                <p className="truncate text-[12.5px] text-ink-3">
                  {i.dish ? '菜品' : '项目'} · {i.place || '未分类'}
                </p>
              </div>
              {!i.active && <Badge>{offLabel(i)}</Badge>}
              <Money cents={i.price} className="text-[14px]" />
              <Button size="sm" variant="quiet" loading={removing === i.id} disabled={removing !== null} onClick={() => void remove(i)} aria-label={`把${i.name}移出不收服务费`}>
                移出
              </Button>
            </li>
          ))}
        </ul>
      )}
      {picking && list.data && (
        <PickDialog
          items={list.data.items.filter((i) => !i.noServiceFee)}
          onClose={() => setPicking(false)}
          onAdd={async (ids) => {
            if (await save(ids, true)) setPicking(false);
          }}
        />
      )}
    </div>
  );
}

/** 添加：搜名称、按菜品 / 其他项目筛，勾几项一起加入 */
function PickDialog({ items, onClose, onAdd }: { items: FeeExemptItem[]; onClose: () => void; onAdd: (ids: number[]) => Promise<void> }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const [busy, setBusy] = useState(false);

  const matched = useMemo(() => items.filter((i) => (kind === 'all' || (kind === 'dish') === i.dish) && feeExemptMatches(i, query)), [items, kind, query]);
  const shown = matched.slice(0, MAX_SHOWN);
  const tooMany = picked.size > MAX_FEE_EXEMPT_BATCH;

  const toggle = (id: number) => setPicked((cur) => flipped(cur, id));

  const submit = async () => {
    setBusy(true);
    await onAdd([...picked]);
    setBusy(false);
  };

  const blocked = picked.size === 0 ? '先勾要加入的项目' : tooMany ? `一次最多加 ${MAX_FEE_EXEMPT_BATCH} 项` : null;

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!busy}
      width="max-w-2xl"
      title="添加不收服务费的项目"
      description="勾上的项目照价收，结账算服务费时不算它。"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-3">
          {blocked && <span className="text-[13px] text-ink-3">{blocked}</span>}
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!!blocked} onClick={() => void submit()} data-testid="fee-exempt-confirm">
            <span>加入不收服务费{picked.size > 0 && <span className="num">（{picked.size}）</span>}</span>
          </Button>
        </div>
      }
    >
      <div className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <Field label="搜索" htmlFor="fee-exempt-q">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
              <Input id="fee-exempt-q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="如：开瓶费" className="pl-9" data-testid="fee-exempt-search" />
            </div>
          </Field>
          <Segmented ariaLabel="项目种类" value={kind} onChange={setKind} options={KIND_OPTIONS} />
        </div>
        {matched.length === 0 ? (
          <p className="rounded-md border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">
            {items.length === 0 ? '所有项目都已经不收服务费了。' : '没有对得上的项目，换个名称搜，或切到「全部」。'}
          </p>
        ) : (
          <ul className="max-h-[50dvh] divide-y divide-line overflow-y-auto overscroll-contain rounded-md border border-line" data-testid="fee-exempt-options">
            {shown.map((i) => {
              const on = picked.has(i.id);
              return (
                <li key={i.id}>
                  <label className={cn('relative flex cursor-pointer items-center gap-3 px-3 py-2.5 transition-colors', on ? 'bg-pine-tint' : 'hover:bg-paper-2')}>
                    <input type="checkbox" className="peer sr-only" checked={on} onChange={() => toggle(i.id)} />
                    <span
                      aria-hidden
                      className={cn(
                        'flex size-[22px] shrink-0 items-center justify-center rounded-[7px] border-2 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-pine/40',
                        on ? 'border-pine bg-pine text-paper' : 'border-ink-4 bg-card',
                      )}
                    >
                      {on && <Check className="size-3.5" strokeWidth={3.5} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-semibold text-ink">{i.name}</span>
                      <span className="block truncate text-[12.5px] text-ink-3">
                        {i.dish ? '菜品' : '项目'} · {i.place || '未分类'}
                      </span>
                    </span>
                    {!i.active && <Badge>{offLabel(i)}</Badge>}
                    <Money cents={i.price} className="text-[14px]" />
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {matched.length > shown.length && (
          <p className="text-[12.5px] text-ink-3">
            还有 <span className="num">{matched.length - shown.length}</span> 项没列出来，搜名称缩小范围。
          </p>
        )}
      </div>
    </Dialog>
  );
}

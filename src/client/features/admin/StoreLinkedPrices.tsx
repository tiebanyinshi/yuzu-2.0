// 门店价格里只看的门票、夜间票与餐价（店主 2026-12-11，PL1–PL5，docs/PRICE_CATALOG.md 第 12 节）：
// 照门票页、餐段现在的列出来，带门店的项目编码（MD 开头，发了就不变）；改价、改含餐还是去门票页、餐段，这里每一行带「去改」。
// 与上面的搜索框同一个词筛选（名称、编码、说明）。

import { useMemo } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { STORE_LINKED_KIND_LABELS, storeLinkedMatches, type StoreLinkedRow } from '@shared/price-store-linked';
import { api } from '../../lib/api';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Badge, Skeleton } from '../../components/ui';

export const storeLinkedKey = ['admin', 'price-catalog', 'store-linked'] as const;

export function StoreLinkedPrices({ q }: { q: string }) {
  const rows = useQuery({ queryKey: storeLinkedKey, queryFn: () => api.get<StoreLinkedRow[]>('/api/admin/price-catalog/store-linked') });
  const shown = useMemo(() => (rows.data ?? []).filter((r) => storeLinkedMatches(r, q)), [rows.data, q]);
  const columns: DataColumn<StoreLinkedRow>[] = [
    {
      key: 'code',
      header: '编码',
      cell: (r) => <span className="num text-[12.5px] text-ink-2">{r.code ?? '—'}</span>,
      className: 'whitespace-nowrap',
      dataLabel: '编码',
      cellTestId: () => 'store-linked-code',
    },
    { key: 'kind', header: '类型', cell: (r) => STORE_LINKED_KIND_LABELS[r.kind], className: 'whitespace-nowrap', dataLabel: '类型' },
    {
      key: 'name',
      header: '名称',
      cell: (r) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-bold">{r.name}</span>
          {!r.active && <Badge tone="neutral">{r.kind === 'meal' ? '不供餐' : '已停用'}</Badge>}
        </span>
      ),
      dataLabel: '名称',
      cellTestId: () => 'store-linked-name',
    },
    {
      key: 'detail',
      header: '说明',
      cell: (r) => (
        <span className="block max-w-[28rem] text-[12.5px] text-ink-2">
          {r.time && <span className="mr-1.5 text-ink-3">{r.time}</span>}
          {r.detail}
        </span>
      ),
      dataLabel: '说明',
    },
    { key: 'price', header: '价格', cell: (r) => r.priceText, numeric: true, className: 'whitespace-nowrap', dataLabel: '价格', cellTestId: () => 'store-linked-price' },
    {
      key: 'go',
      header: '',
      dataLabel: '操作',
      cell: (r) => (
        <Link to={r.link} className="whitespace-nowrap text-[12.5px] font-bold text-pine underline-offset-2 hover:underline" data-testid="store-linked-go">
          {r.kind === 'meal' ? '去餐段改' : '去门票页改'}
        </Link>
      ),
    },
  ];
  return (
    <section className="mt-3" data-testid="store-linked">
      <p className="text-[12.5px] text-ink-2" data-testid="price-catalog-moved">
        门票、夜间票与餐价在这里只看：门票、夜间票在
        <Link to="/admin/catalog/tickets" className="mx-1 font-bold text-pine underline-offset-2 hover:underline">
          「价目与套餐 → 门票」
        </Link>
        改，餐价在
        <Link to="/admin/dining/settings" className="mx-1 font-bold text-pine underline-offset-2 hover:underline">
          「餐饮 → 餐段」
        </Link>
        改，保存就是收银规则。编码发了就不变（改名、改价、停用都不变）。
      </p>
      {rows.isPending ? (
        <Skeleton className="mt-2 h-20" />
      ) : rows.isError ? (
        <LoadFailed title="门票与餐价取不回来，请检查网络" onRetry={() => void rows.refetch()} retrying={rows.isFetching} className="mt-2" testId="store-linked-error" />
      ) : (
        <DataTable
          className="mt-2"
          columns={columns}
          rows={shown}
          rowKey={(r) => r.key}
          rowTestId={() => 'store-linked-row'}
          empty={q.trim() ? '没有对上的门票或餐价' : '还没有门票'}
          testId="store-linked-list"
        />
      )}
    </section>
  );
}

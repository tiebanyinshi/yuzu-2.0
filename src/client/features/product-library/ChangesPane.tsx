// 改动记录：建档、归类、换码、档案删了，谁做的、什么时候。系统自动做的经办人写「系统自动」。往前翻用游标。

import { useInfiniteQuery } from '@tanstack/react-query';
import { PRODUCT_CHANGE_LABELS, type ProductChange } from '@shared/product-library';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Badge, Button } from '../../components/ui';
import { changesKey, LIBRARY_API } from './lib';

interface Page {
  items: ProductChange[];
  nextCursor: number | null;
}

const TONES = { register: 'pine', file: 'lake', recode: 'ember', link: 'neutral', gone: 'clay', back: 'moss', note: 'neutral' } as const;

const COLUMNS: DataColumn<ProductChange>[] = [
  { key: 'at', header: '时间', className: 'whitespace-nowrap', cell: (c) => <span className="num text-ink-2">{formatDateTime(c.createdAt)}</span> },
  { key: 'action', header: '动作', className: 'whitespace-nowrap', cell: (c) => <Badge tone={TONES[c.action] ?? 'neutral'}>{PRODUCT_CHANGE_LABELS[c.action] ?? c.action}</Badge> },
  { key: 'code', header: '现在的编码', className: 'whitespace-nowrap', cell: (c) => <span className="num font-bold text-ink">{c.skuCode ?? '待发'}</span> },
  { key: 'name', header: '名称', className: 'min-w-[160px] max-w-[280px] whitespace-normal', cell: (c) => <span className="[overflow-wrap:anywhere] text-ink">{c.name}</span> },
  { key: 'text', header: '改了什么', className: 'min-w-[240px] whitespace-normal', cell: (c) => <span className="[overflow-wrap:anywhere] text-ink-2">{c.text}</span> },
  { key: 'staff', header: '经办人', className: 'whitespace-nowrap', cell: (c) => c.staffName ?? <span className="text-ink-3">系统自动</span> },
];

export function ChangesPane() {
  const q = useInfiniteQuery({
    queryKey: [...changesKey, 'all'],
    queryFn: ({ pageParam }) => api.get<Page>(`${LIBRARY_API}/changes?limit=100${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items);
  return (
    <div className="space-y-3" data-testid="changes-pane">
      <DataTable
        columns={COLUMNS}
        rows={rows}
        rowKey={(c) => c.id}
        loading={q.isPending}
        failed={q.isError && !rows}
        onRetry={() => q.refetch()}
        retrying={q.isFetching}
        failedTitle="改动记录没有取回来，请重试"
        empty="还没有改动记录"
        emptyDescription="商品建档、归类、换码以后，这里一条一条记下来。"
        testId="changes-table"
      />
      {q.hasNextPage && (
        <Button size="sm" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage} data-testid="changes-more">
          看更早的
        </Button>
      )}
    </div>
  );
}

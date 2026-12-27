// 「已处理」页签（店主 2026-12-27，docs/GUEST_PENDING.md GP7）：客人待处理、手牌待处理共用。按营业日翻，客人走了也在；只能看，不能改。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useBusinessToday } from '../../lib/revenue';
import { formatTime } from '../../lib/utils';
import { DateNav } from '../../components/DateNav';
import { LoadFailed } from '../../components/LoadFailed';
import { Skeleton } from '../../components/ui';

export interface HandledItem {
  key: string | number;
  tagCode: string;
  /** 牌号后面的一句：哪位客人、找回还是解锁 */
  who: string;
  /** 当时为什么 */
  why: string;
  /** 怎么处理的 */
  how: string;
  byName: string;
  at: string;
}

export function HandledDays<R>({ kind, empty, item }: { kind: 'guest-handled' | 'tag-handled'; empty: string; item: (row: R) => HandledItem }) {
  const today = useBusinessToday();
  const [picked, setPicked] = useState<string | null>(null);
  const date = picked ?? today;
  const q = useQuery({ queryKey: ['frontdesk', kind, date], queryFn: () => api.get<{ rows: R[] }>(`/api/frontdesk/${kind}?date=${date}`) });
  const rows = (q.data?.rows ?? []).map(item);
  return (
    <div className="mt-2" data-testid={kind}>
      <div className="flex flex-wrap items-center justify-between gap-2 whitespace-nowrap">
        <DateNav value={date} today={today} onChange={(d) => setPicked(d === today ? null : d)} />
        {q.data && <span className="num text-[12.5px] text-ink-3">{rows.length} 条</span>}
      </div>
      {q.isPending ? (
        <Skeleton className="mt-2 h-20" />
      ) : q.isError && !q.data ? (
        <LoadFailed title="处理记录没有取回来" onRetry={() => void q.refetch()} />
      ) : rows.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-ink-3">{empty}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line" aria-label="已处理">
          {rows.map((r) => (
            <li key={r.key} className="py-2" data-testid={`handled-${r.tagCode}`}>
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="num text-[16px] font-bold">{r.tagCode}</span>
                <span className="text-[12.5px] text-ink-2">{r.who}</span>
                <span className="ml-auto text-[12px] text-ink-3">
                  {r.byName} · <span className="num">{formatTime(r.at)}</span>
                </span>
              </span>
              <span className="mt-0.5 block text-[12.5px] text-ink-3">{r.why}</span>
              <span className="block text-[13px] font-semibold text-pine">{r.how}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

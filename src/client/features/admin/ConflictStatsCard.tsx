// 「前台规则 → 撞单统计」（防并发 BK31，店主 2026-12-23）：两处同时做同一件事，提前拦下了多少次、还有多少次到提交才被退回，
// 哪一类地方最多。用来看提醒是不是太多、哪里还要补。只有次数，不写是谁。口径见 @shared/desk-conflict。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { caughtEarly, CONFLICT_PLACE_LABELS, type ConflictOutcome, type ConflictStats, type ConflictWeek } from '@shared/desk-conflict';
import { api } from '../../lib/api';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Card, SectionTitle, Segmented, Skeleton } from '../../components/ui';

type Row = ConflictWeek['places'][number];
/** 手机上先看得到前两列：提前拦下的、到提交才退回的 */
const COLS: { key: ConflictOutcome; header: string }[] = [
  { key: 'asked', header: '提前问了' },
  { key: 'late', header: '提交才退回' },
  { key: 'dodged', header: '自动避开' },
  { key: 'taken', header: '问后接手' },
];
const columns: DataColumn<Row>[] = [
  { key: 'place', header: '哪里', cell: (r) => CONFLICT_PLACE_LABELS[r.place], className: 'min-w-28' },
  ...COLS.map((c): DataColumn<Row> => ({ key: c.key, header: c.header, numeric: true, className: 'whitespace-nowrap', cell: (r) => r.counts[c.key] || '—' })),
];
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;

export function ConflictStatsCard() {
  const q = useQuery({ queryKey: ['frontdesk', 'conflict-stats'], queryFn: () => api.get<ConflictStats>('/api/frontdesk/conflict-stats?weeks=4') });
  const [at, setAt] = useState(0);
  const week = q.data?.weeks[at];
  const rate = week && caughtEarly(week.total);
  return (
    <Card className="p-5" data-testid="conflict-stats">
      <SectionTitle>撞单统计</SectionTitle>
      <p className="mt-1 text-[13px] text-ink-2">两台机器同时做同一件事时，动手之前拦下了多少次、还有多少次到提交才被退回。看哪里最常撞，再决定提醒要不要调。</p>
      {q.isError ? (
        <LoadFailed title="撞单统计没取回来" className="mt-3" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : !week ? (
        <Skeleton className="mt-3 h-28" />
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Segmented
              ariaLabel="看哪七天"
              className="max-w-full flex-wrap"
              value={String(at)}
              onChange={(v) => setAt(Number(v))}
              options={q.data!.weeks.map((w, i) => ({ value: String(i), label: i === 0 ? '最近七天' : `${md(w.from)}–${md(w.to)}` }))}
            />
            <p className="text-[13px] text-ink-2" data-testid="conflict-stats-total">
              {rate === null ? '这七天没有撞上的' : `提前拦下 ${week.total.asked + week.total.dodged} 次，提交才退回 ${week.total.late} 次，${rate}% 不用等到提交才知道`}
            </p>
          </div>
          <div className="mt-3">
            <DataTable columns={columns} rows={week.places} rowKey={(r) => r.place} empty="这七天没有撞上的" rowTestId={(r) => `conflict-stats-${r.place}`} />
          </div>
          <p className="mt-2 text-[12.5px] text-ink-3">
            {q.data!.since ? `从 ${q.data!.since} 开始记。` : '还没有记录。'}
            看到「谁正在用」自己换开的数不出来；「提交才退回」里也有页面放久了没刷新的，不全是两个人同时点。
          </p>
        </>
      )}
    </Card>
  );
}

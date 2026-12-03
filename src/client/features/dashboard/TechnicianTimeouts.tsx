// 技师 12.02（docs/TECH_V1202.md 第 4 节）：技师业绩里的「超时统计」——林经理按数据看哪些技师经常超时，中房盯现场。
//   · 准备超时：叫号（派钟）后过了后台「钟房规则」的叫号超时分钟数才到房（到房核对通过或上钟）；
//   · 下钟超时：过了计划时长（含加钟）再多做「下钟超时」分钟数以上才下钟。
// 时段跟着上面技师业绩选的走，一次最多 62 天；按超时次数多的在前，下面列超时最多的钟单。

import { useQuery } from '@tanstack/react-query';
import { MAX_CALL_STAT_DAYS } from '@shared/technician-stats';
import { TIMEOUT_KIND_LABELS, type TimeoutReport } from '@shared/technician-timeouts';
import { api } from '../../lib/api';
import { useReportScope } from '../../lib/reportScope';
import { cn } from '../../lib/utils';
import { DataTable } from '../../components/DataTable';
import { Card, Notice, SectionTitle, Skeleton } from '../../components/ui';

const DAY_MS = 86_400_000;

export function TechnicianTimeouts({ from, to }: { from: string; to: string }) {
  const scope = useReportScope();
  const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
  const tooLong = days > MAX_CALL_STAT_DAYS;
  const q = useQuery({
    queryKey: ['reports', 'technicians', 'timeouts', from, to, scope.merged],
    queryFn: () => api.get<TimeoutReport>(`/api/reports/technicians/timeouts?from=${from}&to=${to}${scope.q}`),
    enabled: from <= to && !tooLong,
  });
  const d = q.data;
  const late = d?.rows.filter((r) => r.prepLate + r.overrun > 0) ?? [];
  return (
    <Card className="overflow-hidden" data-testid="technician-timeouts">
      <div className="p-4 pb-2">
        <SectionTitle>超时统计</SectionTitle>
        <p className="text-[12px] text-ink-3">
          {d
            ? `准备超时：叫号后 ${d.callLateMinutes} 分钟还没到房；下钟超时：比计划多做 ${d.overrunMinutes} 分钟以上才下钟（店里后台「钟房规则」可改）。时段同上面选的。`
            : '准备超时按叫号到房算，下钟超时按比计划多做的分钟算；时段同上面选的。'}
        </p>
      </div>
      {tooLong ? (
        <Notice tone="info" title={`一次最多看 ${MAX_CALL_STAT_DAYS} 天，请把上面的时段选短一点`} className="m-4 mt-0" />
      ) : !d ? (
        q.error ? (
          <Notice tone="error" title={q.error.message} className="m-4 mt-0" />
        ) : (
          <Skeleton className="m-4 mt-0 h-24" />
        )
      ) : (
        <>
          <p className="px-4 pb-2 text-[13px] text-ink-2">
            共 <b className="num text-ink">{d.totals.sessions}</b> 个钟，准备超时 <b className={cn('num', d.totals.prepLate ? 'text-clay' : 'text-ink')}>{d.totals.prepLate}</b> 次，下钟超时{' '}
            <b className={cn('num', d.totals.overrun ? 'text-clay' : 'text-ink')}>{d.totals.overrun}</b> 次
          </p>
          {late.length === 0 ? (
            <p className="px-4 pb-4 text-[13px] text-ink-3">这段时间没有超时的</p>
          ) : (
            <>
              <DataTable
                variant="plain"
                testId="technician-timeouts-list"
                rows={late}
                rowKey={(r) => r.technicianId}
                columns={[
                  {
                    key: 'tech',
                    header: '技师',
                    className: 'whitespace-nowrap pl-4',
                    cell: (r) => (
                      <>
                        <span className="num font-bold">{r.techNo}</span> {r.techName}
                        {r.kind && <span className="ml-1 text-[12px] text-ink-3">{r.kind}</span>}
                      </>
                    ),
                  },
                  { key: 'sessions', header: '钟数', numeric: true, cell: (r) => r.sessions },
                  { key: 'prep', header: '准备超时', numeric: true, cellClassName: (r) => cn('num', r.prepLate && 'font-bold text-clay'), cell: (r) => r.prepLate },
                  { key: 'prepAvg', header: '平均到房', numeric: true, cell: (r) => (r.prepAvgMinutes === null ? '—' : `${r.prepAvgMinutes} 分钟`) },
                  { key: 'prepMax', header: '最长', numeric: true, cell: (r) => (r.prepMaxMinutes === null ? '—' : `${r.prepMaxMinutes} 分钟`) },
                  { key: 'over', header: '下钟超时', numeric: true, cellClassName: (r) => cn('num', r.overrun && 'font-bold text-clay'), cell: (r) => r.overrun },
                  { key: 'overAvg', header: '平均多做', numeric: true, cell: (r) => (r.overrunAvgMinutes === null ? '—' : `${r.overrunAvgMinutes} 分钟`) },
                ]}
              />
              <details className="border-t border-line px-4 py-2 text-[12.5px]">
                <summary className="cursor-pointer font-semibold text-ink-2">超时的钟单（{d.sessions.length} 张，超得多的在前）</summary>
                <ul className="mt-1 grid gap-0.5 text-ink-2" data-testid="technician-timeouts-sessions">
                  {d.sessions.map((s) => (
                    <li key={`${s.sessionNo}-${s.kind}`}>
                      <span className="num text-ink-3">{s.businessDate.slice(5)}</span> {s.techNo} 号 {s.techName} · {s.itemName} · 钟单 {s.sessionNo}：
                      <b className="text-clay">
                        {TIMEOUT_KIND_LABELS[s.kind]}，{s.kind === 'prep' ? `${s.minutes} 分钟才到房` : `多做了 ${s.minutes} 分钟`}
                      </b>
                    </li>
                  ))}
                </ul>
              </details>
            </>
          )}
        </>
      )}
    </Card>
  );
}

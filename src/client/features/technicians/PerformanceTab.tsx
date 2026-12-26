// 技师管理 · 提成绩效（店主 2026-12-13 第一份技师需求第 3 条，docs/TECH_1213.md 第 4 节；店主 2026-12-16 确认方案 A 双口径）：只有「技师提成绩效」的人看得到。
// 技师与名册一致（在职的全列，离职的有业绩才列），按岗位（技师类型）分段、每段小计；提成按后台「技师提成」的规则，按板块分列。
// 双口径：默认「含已下钟待结账」（实时同步刚下钟未结账的预计提成），可切换「仅已结账」（严格财务对账口径）；每 15 秒自动同步，切回页签即刷新。
// 时段：今天、昨天、本周、本月、上月、自定义；搜姓名、工号、花名、拼音首字母；勾选一位或几位导出（不勾导出全部），导出记审计。

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, RefreshCw } from 'lucide-react';
import { formatYuan } from '@shared/money';
import { normalizeQuery } from '@shared/pinyin-initials';
import { matchesTechnician } from '@shared/technician-admin';
import {
  displayPerformance,
  groupByKind,
  PERFORMANCE_PRESETS,
  PERFORMANCE_SCOPES,
  presetRange,
  sumPerformance,
  type PerformanceDisplayTotals,
  type PerformancePreset,
  type PerformanceScope,
  type PerformanceTotals,
  type TechPerformance,
  type TechPerformanceRow,
} from '@shared/technician-performance';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { REVENUE_REFRESH_MS, useBusinessToday } from '../../lib/revenue';
import { cn, downloadUrl } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { useActiveSubTab } from '../../components/SubNav';
import { Badge, Button, Card, Input, Segmented, Skeleton } from '../../components/ui';
import { DurationAdjustPanel } from './DurationAdjustPanel';
import { TechnicianSearch } from './TechnicianSearch';

type Range = PerformancePreset | 'custom';

export function PerformanceTab() {
  const today = useBusinessToday();
  const activeTab = useActiveSubTab();
  const shown = activeTab === null || activeTab === 'performance';
  const [range, setRange] = useState<Range>('month');
  const [scope, setScope] = useState<PerformanceScope>('live');
  const [custom, setCustom] = useState(() => presetRange('month', today));
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const { from, to } = range === 'custom' ? custom : presetRange(range, today);
  const bad = !from || !to || from > to || to > today;
  const q = useQuery({
    queryKey: ['technician-admin', 'performance', from, to],
    queryFn: () => api.get<TechPerformance>(`/api/technician-admin/performance?from=${from}&to=${to}`),
    enabled: !bad,
  });
  const { refetch } = q;
  const live = shown && !bad;
  // 停留在提成绩效页签时每 15 秒自动同步（与营业额页面同周期），切走页签不发请求
  useLivePoll(
    async () => {
      if (live) await refetch({ cancelRefetch: false });
    },
    [live, refetch, from, to],
    { intervalMs: REVENUE_REFRESH_MS, delayMs: REVENUE_REFRESH_MS },
  );
  // SubPane 切页签不卸载：从别的页签切回提成绩效时立刻拉取最新数据
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current && !bad) void refetch({ cancelRefetch: false });
    wasShown.current = shown;
  }, [shown, bad, refetch]);

  const p = q.data;
  const includeUnsettled = scope === 'live';
  const query = normalizeQuery(text);
  const rows = p ? p.rows.filter((r) => matchesTechnician(query, r)) : [];
  const groups = p ? groupByKind(rows, p.kinds) : [];
  const total = sumPerformance(rows);
  const shownTotal = displayPerformance(total, includeUnsettled);
  const hasUnsettled = total.unsettled.clocks > 0 || total.unsettled.commission !== 0;
  const chosen = p ? p.rows.filter((r) => picked.has(r.technicianId)) : [];
  const exportQuery = new URLSearchParams({ from, to, ...(chosen.length ? { ids: chosen.map((r) => r.technicianId).join(',') } : {}) }).toString();
  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setPicked(next);
  };

  return (
    <div className="space-y-4">
      <Card className="p-5" data-testid="tech-performance">
        <div className="flex flex-wrap items-center gap-2.5">
          <Segmented
            ariaLabel="时段"
            value={range}
            onChange={(v) => {
              if (v === 'custom' && range !== 'custom') setCustom({ from, to });
              setRange(v);
            }}
            options={[...PERFORMANCE_PRESETS.map((x) => ({ value: x.key as Range, label: x.label })), { value: 'custom' as Range, label: '自定义' }]}
          />
          <div data-testid="perf-scope">
            <Segmented ariaLabel="统计口径" value={scope} onChange={setScope} options={PERFORMANCE_SCOPES.map((x) => ({ value: x.key as PerformanceScope, label: x.label }))} />
          </div>
          {range === 'custom' && (
            <span className="flex items-center gap-1.5 text-[13px] text-ink-2">
              <Input
                type="date"
                value={custom.from}
                max={today}
                onChange={(e) => setCustom({ ...custom, from: e.target.value })}
                className="h-10 w-[150px]"
                aria-label="开始日期"
                data-testid="perf-from"
              />
              至
              <Input type="date" value={custom.to} max={today} onChange={(e) => setCustom({ ...custom, to: e.target.value })} className="h-10 w-[150px]" aria-label="结束日期" data-testid="perf-to" />
            </span>
          )}
          <TechnicianSearch value={text} onChange={setText} className="min-w-0 flex-1 basis-52" testId="perf-search" />
          <Button
            variant="secondary"
            icon={<RefreshCw className={cn('size-4', q.isFetching && 'animate-spin')} />}
            disabled={bad || q.isFetching}
            onClick={() => void q.refetch()}
            data-testid="perf-refresh"
          >
            刷新
          </Button>
          <Button
            variant="secondary"
            icon={<Download className="size-4" />}
            disabled={bad || !p}
            onClick={() => downloadUrl(`/api/technician-admin/performance.csv?${exportQuery}`)}
            data-testid="perf-export"
          >
            {chosen.length ? `导出 CSV（${chosen.length} 位）` : '导出 CSV'}
          </Button>
          <Button
            variant="primary"
            icon={<Download className="size-4" />}
            disabled={bad || !p}
            onClick={() => downloadUrl(`/api/technician-admin/performance.xlsx?${exportQuery}`)}
            data-testid="perf-export-xlsx"
          >
            {chosen.length ? `导出 Excel（${chosen.length} 位）` : '导出 Excel（带工号）'}
          </Button>
        </div>
        <p className="mt-2 text-[12.5px] text-ink-3">
          {from === to ? from : `${from} 至 ${to}`} ·{' '}
          {includeUnsettled
            ? '含已下钟待结账（按当前提成规则与实际分钟实时估算），结账后自动转入已结账；导出表已结账列为正式对账口径、末尾附待结账预计列 · 每 15 秒自动同步'
            : '仅已结账（结账时刻的提成规则，反结账冲回；扩钟待确认按建议金额算进合计）· 每 15 秒自动同步'}
          {bad && <span className="ml-2 font-semibold text-clay">起止日期不对（开始不能晚于结束，结束不能晚于今天）</span>}
        </p>
        {bad ? null : q.isPending ? (
          <Skeleton className="mt-3 h-64" />
        ) : !p ? (
          <LoadFailed title="提成绩效没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} testId="perf-failed" />
        ) : rows.length === 0 ? (
          <EmptyState art="search" title={p.rows.length ? '没有符合条件的技师' : '还没有技师'} description={p.rows.length ? '换个搜索词试试。' : '在「技师名册」里新建技师。'} />
        ) : (
          <>
            <div className="mt-3 flex flex-wrap items-baseline gap-x-6 gap-y-1 text-[13px] text-ink-2" data-testid="perf-summary">
              <span>
                提成合计 <b className="num text-[18px] text-ink">{formatYuan(shownTotal.commission)}</b>
              </span>
              {hasUnsettled && includeUnsettled && (
                <span className="text-lake" data-testid="perf-unsettled-summary">
                  已结账 {formatYuan(total.commission)} · 已下钟待结账（预计）{formatYuan(total.unsettled.commission)}（{total.unsettled.clocks} 钟）
                </span>
              )}
              {hasUnsettled && !includeUnsettled && (
                <span className="text-ink-3" data-testid="perf-unsettled-summary">
                  另有已下钟待结账 {total.unsettled.clocks} 钟（预计 {formatYuan(total.unsettled.commission)}）未计入
                </span>
              )}
              <span>
                上钟 <b className="num text-[16px] text-ink">{shownTotal.clocks}</b> 钟
              </span>
              <span>
                扩钟 <b className="num text-[16px] text-ink">{shownTotal.call}</b> 钟
              </span>
              {shownTotal.pending !== 0 && <span className="text-ember">其中扩钟待确认 {formatYuan(shownTotal.pending)}</span>}
            </div>
            <DataTable
              className="mt-3"
              tableClassName={includeUnsettled ? 'min-w-[960px]' : 'min-w-[860px]'}
              columns={columns(p.boards, rows, picked, toggle, includeUnsettled)}
              rows={linesOf(groups)}
              rowKey={(l) => (l.t === 'row' ? `r${l.r.technicianId}` : `${l.t}-${l.kind}`)}
              rowTestId={(l) => (l.t === 'row' ? `perf-row-${l.r.techNo}` : l.t === 'sub' ? `perf-subtotal-${l.kind}` : `perf-kind-${l.kind}`)}
              rowClassName={(l) => (l.t === 'head' ? 'bg-paper-2/30' : l.t === 'sub' ? 'bg-paper-2/40 font-semibold' : undefined)}
              testId="perf-table"
            />
          </>
        )}
      </Card>
      <DurationAdjustPanel from={from} to={to} enabled={!bad} onAdjusted={() => void q.refetch()} />
    </div>
  );
}

/** 表格的一行：岗位的标题、技师、岗位小计 */
type Line = { t: 'head'; kind: string; count: number } | { t: 'row'; kind: string; r: TechPerformanceRow } | { t: 'sub'; kind: string; totals: PerformanceTotals };

const linesOf = (groups: { kind: string; rows: TechPerformanceRow[] }[]): Line[] =>
  groups.flatMap((g) => [
    { t: 'head' as const, kind: g.kind, count: g.rows.length },
    ...g.rows.map((r) => ({ t: 'row' as const, kind: g.kind, r })),
    { t: 'sub' as const, kind: g.kind, totals: sumPerformance(g.rows) },
  ]);

const totalsOf = (l: Line): PerformanceTotals | null => (l.t === 'row' ? l.r : l.t === 'sub' ? l.totals : null);

/** 列：勾选、工号、技师，上钟数、扩钟、加钟、点 / 轮、营业额、各板块、（待结账预计）、合计（带待确认） */
function columns(boards: readonly string[], rows: TechPerformanceRow[], picked: ReadonlySet<number>, toggle: (ids: number[], on: boolean) => void, includeUnsettled: boolean): DataColumn<Line>[] {
  const n = (key: string, header: string, cell: (d: PerformanceDisplayTotals) => ReactNode, bold = false): DataColumn<Line> => ({
    key,
    header,
    numeric: true,
    cellClassName: bold ? 'font-bold' : undefined,
    cell: (l) => {
      const t = totalsOf(l);
      return t ? cell(displayPerformance(t, includeUnsettled)) : null;
    },
  });
  return [
    {
      key: 'pick',
      header: (
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-pine)]"
          aria-label="全选"
          checked={rows.length > 0 && rows.every((r) => picked.has(r.technicianId))}
          onChange={(e) =>
            toggle(
              rows.map((r) => r.technicianId),
              e.target.checked,
            )
          }
          data-testid="perf-pick-all"
        />
      ),
      align: 'center',
      className: 'w-10',
      cell: (l) =>
        l.t === 'row' ? (
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-pine)]"
            aria-label={`勾选 ${l.r.techNo} 号 ${l.r.name}`}
            checked={picked.has(l.r.technicianId)}
            onChange={(e) => toggle([l.r.technicianId], e.target.checked)}
          />
        ) : null,
    },
    { key: 'no', header: '工号', cellClassName: 'num text-[15px] font-bold', cell: (l) => (l.t === 'row' ? l.r.techNo : null) },
    {
      key: 'name',
      header: '技师',
      cell: (l) =>
        l.t === 'head' ? (
          <span className="font-bold text-ink-2">
            {l.kind} <span className="font-normal text-ink-3">{l.count} 人</span>
          </span>
        ) : l.t === 'sub' ? (
          <span className="text-ink-2">{l.kind}小计</span>
        ) : (
          <>
            <span className="font-bold">{l.r.name}</span>
            {l.r.nickname && <span className="ml-1 text-[12.5px] text-ink-3">「{l.r.nickname}」</span>}
            {!l.r.active && (
              <Badge tone="clay" className="ml-1.5">
                离职
              </Badge>
            )}
            {l.r.groupName && <span className="ml-1.5 text-[12px] text-ink-3">{l.r.groupName}</span>}
          </>
        ),
    },
    n('clocks', '上钟数', (d) => d.clocks, true),
    n('call', '扩钟', (d) => d.call),
    n('extension', '加钟', (d) => d.extension),
    n('mix', '点钟 / 轮钟', (d) => (
      <span className="text-ink-3">
        {d.designated} / {d.rotation}
      </span>
    )),
    n('amount', '营业额', (d) => formatYuan(d.amount)),
    ...boards.map((b) => n(`board-${b}`, b, (d) => (d.byBoard[b] ? formatYuan(d.byBoard[b]) : <span className="text-ink-4">—</span>))),
    ...(includeUnsettled
      ? [
          n('unsettled', '待结账（预计）', (d) =>
            d.unsettledClocks > 0 || d.unsettledCommission !== 0 ? (
              <>
                <span className="text-lake">{formatYuan(d.unsettledCommission)}</span>
                <span className="block text-[12px] font-normal text-ink-3">{d.unsettledClocks} 钟</span>
              </>
            ) : (
              <span className="text-ink-4">—</span>
            ),
          ),
        ]
      : []),
    n(
      'commission',
      '提成合计',
      (d) => (
        <>
          {formatYuan(d.commission)}
          {d.pending !== 0 && <span className="block text-[12px] font-normal text-ember">待确认 {formatYuan(d.pending)}</span>}
        </>
      ),
      true,
    ),
  ];
}

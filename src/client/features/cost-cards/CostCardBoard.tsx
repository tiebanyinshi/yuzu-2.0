// 成本卡系统第三批：管理者看板（店主 2026-12-06，docs/COST_CARDS.md 第 9 节）。
// 成本卡「看板」页签与 ERP「库存 → 成本」共用这一块：四个板块的成本与占比、每天的成本合计曲线、每天按板块的明细与环比，可导出。
// 金额都是建单时的快照（作废的不算）；另写一句「按原料现价重算」差多少。只读。

import { useQuery } from '@tanstack/react-query';
import { Download, TrendingDown, TrendingUp } from 'lucide-react';
import { COST_BOARD_LABELS, COST_BOARDS, totalChangeBp, type CostBoard, type CostBoardDay, type CostBoardReport } from '@shared/cost-cards';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import { cn } from '../../lib/utils';
import { DataTable } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Button, Card, Skeleton } from '../../components/ui';

/** 四个板块各一个令牌色（意义不只靠颜色：图例、表头都写字）；不用钱的四种语义色以外的红绿 */
const BOARD_TONE: Record<CostBoard, { bar: string; dot: string }> = {
  dining: { bar: 'bg-moss', dot: 'bg-moss' },
  ent: { bar: 'bg-lake', dot: 'bg-lake' },
  kangmei: { bar: 'bg-ember', dot: 'bg-ember' },
  daily: { bar: 'bg-ink-3', dot: 'bg-ink-3' },
};

const pct = (bp: number) => `${(Math.abs(bp) / 100).toFixed(1)}%`;

function Change({ bp }: { bp: number | null }) {
  if (bp === null || bp === 0) return <span className="text-ink-3">—</span>;
  const up = bp > 0;
  return (
    <span className={cn('inline-flex items-center gap-0.5 font-semibold', up ? 'text-clay' : 'text-pine')}>
      {up ? <TrendingUp className="size-3.5" aria-hidden /> : <TrendingDown className="size-3.5" aria-hidden />}
      {up ? '涨' : '降'} {pct(bp)}
    </span>
  );
}

/**
 * 每天成本合计：一条线。字写在图外面（12px 的正文字号），图本身按容器拉伸、线宽不跟着缩放——
 * 字写在 SVG 里会随宽度一起缩放，电脑上太大、手机上太小
 */
function DailyChart({ days }: { days: CostBoardDay[] }) {
  if (days.length < 2) return null;
  const W = 1000;
  const H = 200;
  const max = Math.max(...days.map((d) => d.totalCents), 1);
  const x = (i: number) => (i / (days.length - 1)) * W;
  const y = (v: number) => 8 + (1 - v / max) * (H - 16);
  const d = days.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(p.totalCents)}`).join('');
  const peak = days.reduce((a, b, i) => (b.totalCents > days[a]!.totalCents ? i : a), 0);
  return (
    <figure data-testid="cc-board-chart">
      <figcaption className="mb-1 text-[12.5px] text-ink-2">
        每天成本合计 · 最高 <span className="num">{days[peak]!.date}</span> <Money cents={days[peak]!.totalCents} />
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-36 w-full" role="img" aria-label={`每天成本合计，最高 ${days[peak]!.date} ${formatYuan(days[peak]!.totalCents)}`}>
        <line x1={0} x2={W} y1={H - 1} y2={H - 1} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <path d={d} fill="none" className="stroke-pine" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <div className="mt-1 flex justify-between text-[12px] text-ink-3">
        <span className="num">{days[0]!.date}</span>
        <span className="num">{days.at(-1)!.date}</span>
      </div>
    </figure>
  );
}

export function CostCardBoard({ from, to, className }: { from: string; to: string; className?: string }) {
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const q = useQuery({
    queryKey: ['erp', 'cost-cards', 'board', from, to],
    queryFn: () => api.get<CostBoardReport>(`/api/erp/cost-cards/board?from=${from}&to=${to}`),
    enabled: valid,
  });
  if (!valid) return null;
  if (q.isPending) return <Skeleton className={cn('h-64', className)} />;
  if (q.isError && !q.data) return <LoadFailed className={className} title="成本卡看板没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const r = q.data;
  const drift = totalChangeBp(r.totalCents, r.currentCents);
  return (
    <Card className={cn('space-y-4 p-4', className)} data-testid="cc-board">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h3 className="text-[15px] font-semibold text-ink">成本卡 · 四个板块</h3>
        <span className="text-[13px] text-ink-2">
          {r.count} 张 · 合计 <Money cents={r.totalCents} size="key" />
        </span>
        <span className="text-[12.5px] text-ink-3">
          已出单 {formatYuan(r.issuedCents)}
          {r.currentCents !== r.totalCents && (
            <>
              {' '}
              · 按原料现价重算 {formatYuan(r.currentCents)}（<Change bp={drift} />）
            </>
          )}
        </span>
        <a className="ml-auto" href={`/api/erp/cost-cards/board/export?from=${from}&to=${to}`} download data-testid="cc-board-export">
          <Button size="sm" variant="secondary" icon={<Download className="size-4" />}>
            导出 CSV
          </Button>
        </a>
      </div>

      {r.count === 0 ? (
        <p className="py-6 text-center text-[13px] text-ink-3">这段日期还没有成本卡</p>
      ) : (
        <>
          {/* 占比：横向堆叠条 + 每个板块写名字、金额、占比 */}
          <div>
            <div className="flex h-3 overflow-hidden rounded-full bg-paper-2" aria-hidden>
              {COST_BOARDS.filter((b) => r.totals[b].cents > 0).map((b) => (
                <span key={b} className={BOARD_TONE[b].bar} style={{ width: `${(r.totals[b].cents / r.totalCents) * 100}%` }} />
              ))}
            </div>
            <ul className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4" data-testid="cc-board-totals">
              {COST_BOARDS.map((b) => (
                <li key={b} className="flex items-center gap-2 text-[13px]">
                  <span className={cn('size-2.5 shrink-0 rounded-full', BOARD_TONE[b].dot)} aria-hidden />
                  <span className="text-ink-2">{COST_BOARD_LABELS[b]}</span>
                  <Money cents={r.totals[b].cents} className="font-semibold" />
                  <span className="text-[12px] text-ink-3">{r.totalCents ? `${((r.totals[b].cents / r.totalCents) * 100).toFixed(0)}%` : ''}</span>
                </li>
              ))}
            </ul>
          </div>
          <DailyChart days={r.days} />
          <DataTable
            testId="cc-board-days"
            rows={[...r.days].reverse()}
            rowKey={(d) => d.date}
            columns={[
              { key: 'date', header: '日期', cell: (d) => <span className="num">{d.date}</span> },
              ...COST_BOARDS.map((b) => ({
                key: b,
                header: COST_BOARD_LABELS[b],
                numeric: true,
                cell: (d: CostBoardDay) => (d.byBoard[b].count ? <Money cents={d.byBoard[b].cents} /> : <span className="text-ink-4">—</span>),
              })),
              { key: 'total', header: '合计', numeric: true, cell: (d) => <Money cents={d.totalCents} className="font-semibold" /> },
              { key: 'n', header: '张数', numeric: true, cell: (d) => d.count || '—' },
              { key: 'chg', header: '比前一天', numeric: true, cell: (d) => <Change bp={d.changeBp} /> },
            ]}
          />
        </>
      )}
    </Card>
  );
}

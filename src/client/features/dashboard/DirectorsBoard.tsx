import { useLivePoll } from '../../lib/livePoll';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { BOARD_CATEGORIES, type BoardFeed, type BoardDay, type BoardMonth } from '@shared/board-preview';
import { boardPeriod, rangeFor, type BoardRange, type Comparison } from '@shared/board-period';
import { formatYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { formatDateTime } from '../../lib/utils';
import { Button, Card, Input, Notice, Options, Select, Skeleton } from '../../components/ui';
import { Kpi } from './charts';

const periods: [BoardRange, string][] = [
  ['last', '最近一天'],
  ['seven', '近 7 日'],
  ['month', '本月'],
  ['previous', '上月'],
  ['year', '年累计'],
  ['custom', '自选'],
];
const pct = (n: number, d: number) => (d > 0 ? ((100 * n) / d).toFixed(1) + '%' : '—');
const signed = (n: number) => (n > 0 ? '+' : '') + formatYuan(n);
const diff = (n: number, b?: number) => (b === undefined || b <= 0 ? '—' : (n > b ? '+' : '') + pct(n - b, b));
export function DirectorsBoard() {
  const { staff, store } = useSession();
  const query = useQuery({
    queryKey: ['boardFeed', store.id, staff.id],
    queryFn: () => api.get<BoardFeed>(`/api/erp/revenue/board?storeId=${store.id}`),
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
  useLivePoll(
    async () => {
      await query.refetch({ cancelRefetch: false });
    },
    [store.id, staff.id],
    { delayMs: 60000, intervalMs: 60000 },
  );
  if (query.isError) return <Notice tone="error" title={errorMessage(query.error)} action={<Button onClick={() => void query.refetch()}>重试</Button>} />;
  if (!query.data || query.data.storeId !== store.id) return <Skeleton className="h-64" />;
  if (!query.data.days.length)
    return (
      <Notice tone="info" title="本店暂无已发布报表" action={<Button onClick={() => void query.refetch()}>刷新</Button>}>
        财务发布后可在此查看经营汇总。
      </Notice>
    );
  return <Report feed={query.data} refresh={() => void query.refetch()} busy={query.isFetching} />;
}

function Report({ feed, refresh, busy }: { feed: BoardFeed; refresh: () => void; busy: boolean }) {
  const store = useSession().store;
  const last = feed.days.at(-1)!.businessDate;
  const updated = feed.days.reduce((a, b) => (a.version > b.version ? a : b));
  const [range, setRange] = useState<BoardRange>('month');
  const [custom, setCustom] = useState<[string, string]>([last, last]);
  const [mode, setMode] = useState<Comparison>('weekday');
  const [from, to] = rangeFor(last, range, custom);
  const result = boardPeriod(feed.days, from, to, mode);
  const d = result?.period;
  const prev = result?.compare;
  return (
    <div className="space-y-4" data-testid="directors-board">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-pine">{store.name} · 董事会经营看板</p>
          <h2 className="mt-1 text-xl font-bold">经营总览</h2>
        </div>
        <Button size="sm" icon={<RefreshCw className="size-4" />} loading={busy} onClick={refresh}>
          截至 {last}
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid w-full grid-cols-3 gap-1 sm:flex sm:w-auto">
          {periods.map(([key, label]) => (
            <Button key={key} size="sm" aria-pressed={range === key} variant={range === key ? 'primary' : 'quiet'} onClick={() => setRange(key)}>
              {label}
            </Button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          对比
          <Select fullWidth={false} value={mode} onChange={(e) => setMode(e.target.value as Comparison)}>
            <option value="weekday">去年同星期</option>
            <option value="fourWeeks">四周前</option>
            <option value="sameDate">去年同日</option>
          </Select>
        </label>
      </div>
      {range === 'custom' && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {['开始日期', '结束日期'].map((label, i) => (
            <label key={label} className="min-w-0 text-sm">
              {label}
              <Input type="date" value={custom[i]} max={last} onChange={(e) => setCustom(i ? [custom[0], e.target.value] : [e.target.value, custom[1]])} />
            </label>
          ))}
        </div>
      )}
      {!result || !d || to > last ? (
        <Notice tone="warning" title="请选择截至最近发布日、前后顺序正确且不超过 366 天的区间" />
      ) : !d.rows.length ? (
        <Notice tone="info" title="所选期间暂无发布数据" />
      ) : (
        <>
          <section className="grid items-center gap-4 rounded-xl bg-pine p-5 text-paper sm:p-7 lg:grid-cols-[3fr_2fr]">
            <div className="min-w-0">
              <p className="text-sm">
                {from} 至 {to} · {d.rows.length} 个已发布营业日
              </p>
              <p className="mt-5 flex items-center gap-2 text-sm">项目营业收入{result.missing.length ? '（已发布日合计）' : ''}</p>
              <p className="mt-1 break-all text-3xl font-bold tracking-tight tabular-nums sm:text-4xl">{formatYuan(d.revenue)}</p>
              {prev && (
                <p className="mt-2 text-sm font-semibold tabular-nums">
                  {signed(d.revenue - prev.revenue)}　{diff(d.revenue, prev.revenue)}
                </p>
              )}
              <p className="mt-2 text-sm">{prev ? `对比 ${result.base[0]} 至 ${result.base.at(-1)}　${formatYuan(prev.revenue)}` : '本期或对比期数据不全，暂不计算增减'}</p>
            </div>
            <div className="space-y-2 border-t border-paper/20 pt-3 text-sm tabular-nums lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
              <p className="flex flex-wrap justify-between gap-1">
                销售金额 <strong>{formatYuan(d.sales)}</strong>
              </p>
              <p className="flex flex-wrap justify-between gap-1">
                优惠金额 <strong>{formatYuan(d.discount)}</strong>
              </p>
              {result.drivers && (
                <>
                  <p className="flex flex-wrap justify-between gap-1 border-t border-paper/20 pt-2">
                    人次变动影响 <strong>{signed(result.drivers.volume)}</strong>
                  </p>
                  <p className="flex flex-wrap justify-between gap-1">
                    人均变动影响 <strong>{signed(result.drivers.spend)}</strong>
                  </p>
                </>
              )}
            </div>
          </section>
          {!!result.missing.length && (
            <Notice tone="warning" title={`有 ${result.missing.length} 天未发布，未按零计算`}>
              {result.missing.slice(0, 4).join('、')}
              {result.missing.length > 4 ? ' 等' : ''}
            </Notice>
          )}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="消费人次" delta={prev ? { now: d.visits, prev: prev.visits, format: String } : undefined}>
              {d.visits.toLocaleString()}
            </Kpi>
            <Kpi label="订单数" delta={prev ? { now: d.orders, prev: prev.orders, format: String } : undefined}>
              {d.orders.toLocaleString()}
            </Kpi>
            <Kpi label="项目人均" delta={prev ? { now: d.revenue / d.visits, prev: prev.revenue / prev.visits, format: (v) => formatYuan(Math.round(v)) } : undefined}>
              {formatYuan(d.perVisit)}
            </Kpi>
            <Kpi label="每单收入" delta={prev ? { now: d.revenue / d.orders, prev: prev.revenue / prev.orders, format: (v) => formatYuan(Math.round(v)) } : undefined}>
              {formatYuan(Math.round(d.revenue / d.orders))}
            </Kpi>
          </div>
          <div className="grid min-w-0 gap-4 lg:grid-cols-2">
            <Trend days={d.rows} dates={result.dates} previous={prev?.rows} />
            <Composition days={d.rows} previous={prev?.rows} />
          </div>
          <details className="rounded-lg border border-line bg-card p-4">
            <summary className="cursor-pointer font-semibold">逐日明细 · {d.rows.length} 日</summary>
            {[...d.rows].reverse().map((day) => (
              <div key={day.version} className="mt-3 flex flex-wrap justify-between gap-2 border-t border-line pt-3 text-sm tabular-nums">
                <span>
                  {day.businessDate} · V{day.version}
                </span>
                <strong>{formatYuan(day.revenue)}</strong>
                <span>
                  {day.visits} 人次 · {day.orders} 单
                </span>
              </div>
            ))}
          </details>
        </>
      )}
      <Customers months={feed.months} />
      <p className="text-xs leading-5 text-ink-3">
        最近生效版本 V{updated.version} · {formatDateTime(updated.publishedAt)}。收入按项目金额合计，含负数。人次按订单和手牌组合去重，含零元。去年同星期前移 364 天。
      </p>
    </div>
  );
}
function Trend({ days, dates, previous }: { days: BoardDay[]; dates: string[]; previous?: BoardDay[] }) {
  const byDay = new Map(days.map((d) => [d.businessDate, d]));
  const both = [...days, ...(previous ?? [])];
  const max = Math.max(1, ...both.map((d) => Math.abs(d.revenue)));
  const [selected, pick] = useState('');
  const day = byDay.get(selected) ?? days.at(-1)!;
  const width = 100 / dates.length;
  const prior = previous?.[dates.indexOf(day.businessDate)];
  const negative = both.some((d) => d.revenue < 0);
  const zero = negative ? 50 : 100;
  return (
    <Card className="flex min-w-0 flex-col p-4">
      <h3 className="font-bold">每日收入</h3>
      <p className="mt-2 text-sm tabular-nums" aria-live="polite">
        {day.businessDate}　<strong>{formatYuan(day.revenue)}</strong>
      </p>
      <p className="mt-1 text-xs text-ink-3">{prior ? `对比期 ${prior.businessDate}　${formatYuan(prior.revenue)}　${diff(day.revenue, prior.revenue)}` : '选择柱形查看当天金额'}</p>
      <svg className="mt-4 min-h-32 w-full flex-1 text-pine" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="已发布日收入走势，逐日明细可展开查看">
        {[0, 25, 50, 75, 100].map((y) => (
          <path key={y} d={`M0 ${y} H100`} stroke="currentColor" opacity={y === zero ? 0.6 : 0.12} strokeWidth="0.6" />
        ))}
        {previous?.map((row, i) => {
          const h = (row.revenue / max) * zero;
          return (
            <rect
              key={row.businessDate}
              x={(i + 0.07) * width}
              y={zero - Math.max(0, h)}
              width={width * 0.4}
              height={Math.max(0.6, Math.abs(h))}
              fill="currentColor"
              opacity={0.2}
              onPointerEnter={() => pick(dates[i]!)}
              onClick={() => pick(dates[i]!)}
            />
          );
        })}
        {dates.map((date, i) => {
          const row = byDay.get(date);
          if (!row) return null;
          const h = (row.revenue / max) * zero;
          return (
            <rect
              key={date}
              x={(i + (previous ? 0.5 : 0.14)) * width}
              y={zero - Math.max(0, h)}
              width={width * (previous ? 0.4 : 0.72)}
              height={Math.max(0.6, Math.abs(h))}
              fill="currentColor"
              opacity={day === row ? 1 : 0.55}
              onPointerEnter={() => pick(date)}
              onClick={() => pick(date)}
            />
          );
        })}
      </svg>
      <div className="mt-2 flex justify-between text-xs text-ink-3">
        <span>{dates[0]}</span>
        {previous && <span>浅色对比期 · 深色本期</span>}
        <span>{dates.at(-1)}</span>
      </div>
    </Card>
  );
}
function composition(days: BoardDay[]) {
  if (days.some((day) => !day.categories)) return null;
  const total = days.reduce((n, d) => n + d.revenue, 0);
  const visits = days.reduce((n, d) => n + d.visits, 0);
  const cats = BOARD_CATEGORIES.map((name, i) => {
    const rows = days.map((day) => day.categories![i]!);
    return { name, amount: rows.reduce((n, r) => n + r.revenue, 0), visits: rows.reduce((n, r) => n + r.visits, 0) };
  });
  return { total, visits, cats, rest: total - cats.reduce((n, c) => n + c.amount, 0) };
}
function Composition({ days, previous }: { days: BoardDay[]; previous?: BoardDay[] }) {
  const now = composition(days);
  const prev = previous && composition(previous);
  return (
    <Card className="min-w-0 space-y-3 p-4">
      <h3 className="font-bold">收入结构</h3>
      {!now ? (
        <p className="text-sm leading-6 text-ink-3">所选期间有营业日缺少分类或样本不足，仅展示全店指标。</p>
      ) : (
        <>
          {now.cats.map(({ name, amount, visits }, index) => (
            <div key={name}>
              <div className="flex flex-wrap justify-between gap-1 text-sm">
                <strong>{name}</strong>
                <span className="tabular-nums">
                  {formatYuan(amount)}　{pct(amount, now.total)}
                </span>
              </div>
              {amount >= 0 && now.total > 0 && (
                <div className="mt-1 h-1.5 rounded-full bg-paper-3">
                  <div className="h-full rounded-full bg-pine" style={{ width: `${Math.min(100, (100 * amount) / now.total)}%` }} />
                </div>
              )}
              <p className="mt-1 text-xs text-ink-3">
                渗透率 {pct(visits, now.visits)}
                {prev && `　收入较对比期 ${diff(amount, prev.cats[index]!.amount)}`}
              </p>
            </div>
          ))}
          {(now.rest !== 0 || !!prev?.rest) && (
            <p className="flex flex-wrap justify-between gap-2 text-sm">
              其他及调整 <span>{formatYuan(now.rest)}</span>
            </p>
          )}
          <p className="text-xs leading-5 text-ink-3">渗透率按各品类消费人次占比计算，同一人次可消费多个品类。</p>
        </>
      )}
    </Card>
  );
}
function Customers({ months }: { months: BoardMonth[] }) {
  const [value, choose] = useState('');
  const m = months.find((month) => month.month === value) ?? months.at(-1);
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">月度客群</h3>
        {m && (
          <Select aria-label="客群月份" fullWidth={false} value={m.month} onChange={(e) => choose(e.target.value)}>
            <Options of={months} value={(t) => t.month} label={(t) => t.month} />
          </Select>
        )}
      </div>
      {m && (
        <>
          <p className="text-sm">
            团队客 {m.team.orders} 单 · {m.team.visits} 人次 · 收入 {formatYuan(m.team.revenue)} · 占比 {pct(m.team.revenue, m.total.revenue)}
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            {m.tiers.map((t, i) => (
              <div key={i} className="rounded-md bg-paper p-3 text-sm">
                <p className="text-ink-3">{['不足 500 元', '500 至不足 1,000 元', '1,000 元及以上'][i]}</p>
                <p className="mt-1 font-semibold tabular-nums">
                  {t.visits} 人次 · {formatYuan(t.revenue)}
                </p>
              </div>
            ))}
          </div>
        </>
      )}
      <p className="text-xs text-ink-3">按独立自然月查看。仅展示已结束、数据齐全、样本充足且没有再次发布的月份。单笔订单满 10 人次计团队客。</p>
    </Card>
  );
}

// 后厨总览（店主 2026-12-05「厨房要怎么完善」，docs/KITCHEN_OVERVIEW.md）：一屏看后厨各档口、水吧果吧、自助餐、员工食堂此刻怎样。
// 照 UI_CRAFT：一个区块一个主数字、一张横条图；占比用横向堆叠条（不用环图、仪表盘）；颜色只用令牌、意义不只靠颜色（条上有数、读屏有整句）。
// 只读：后厨与吧台从厨房看板（GET /api/kitchen，10 秒）现算，人数从 GET /api/kitchen/headcount（30 秒）。点区块进对应的台去操作。

import { useCallback, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ChefHat, Citrus, CupSoda, Hourglass, LayoutGrid, Recycle, Soup, UtensilsCrossed } from 'lucide-react';
import type { KitchenBoard } from '@shared/dining';
import type { PrepItem, WasteDay } from '@shared/kitchen-waste';
import { summarizeKitchen, type BarLoad, type BuffetTray, type KitchenHeadcount, type StationLoad } from '@shared/kitchen-overview';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { cn } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Skeleton } from '../../components/ui';
import { BuffetTrays } from './BuffetTrays';
import { diningTabPath } from './diningTabs';
import { KitchenOpsPanel } from './kitchenOps';
import { WastePanelBody } from './KitchenWaste';
import { PrepBoard } from './PrepBoard';
import { KitchenPrintBanner } from './KitchenPrintBanner';

const TONE = { fresh: 'bg-pine', aging: 'bg-yuzu', late: 'bg-clay' } as const;
const AGING_LABEL = { fresh: '还早', aging: '快到了', late: '超时' } as const;

/** 横向堆叠条：几段按份数占宽，总宽按 max 归一（几个档口放在一起比得出谁忙）；读屏念整句 */
function StackBar({ parts, max, label }: { parts: { n: number; className: string }[]; max: number; label: string }) {
  const total = parts.reduce((s, p) => s + p.n, 0);
  return (
    <div className="h-3 w-full overflow-x-clip rounded-full bg-paper-3/70" role="img" aria-label={label}>
      <div className="flex h-full" style={{ width: `${max > 0 ? Math.max(total > 0 ? 4 : 0, (total / max) * 100) : 0}%` }}>
        {parts
          .filter((p) => p.n > 0)
          .map((p, i) => (
            <span key={i} className={cn('h-full first:rounded-l-full last:rounded-r-full', p.className)} style={{ flexGrow: p.n }} />
          ))}
      </div>
    </div>
  );
}

function Panel({ icon, title, to, aside, children, testId }: { icon: ReactNode; title: string; to: string; aside?: ReactNode; children: ReactNode; testId: string }) {
  return (
    <section className="rounded-[16px] border border-line bg-card p-4 shadow-card sm:p-5 md:p-6" data-testid={testId}>
      <header className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-ink-3" aria-hidden>
          {icon}
        </span>
        <Link to={to} className="text-[16px] font-bold whitespace-nowrap text-ink underline-offset-4 hover:underline">
          {title}
        </Link>
        <span className="ml-auto">{aside}</span>
      </header>
      {children}
    </section>
  );
}

function BigNumber({ value, unit, tone = 'text-ink' }: { value: number | string; unit?: string; tone?: string }) {
  return (
    <span className="inline-flex items-baseline gap-1">
      <span className={cn('num text-[32px] leading-none font-bold', tone)}>{value}</span>
      {unit && <span className="text-[13px] whitespace-nowrap text-ink-3">{unit}</span>}
    </span>
  );
}

function StationRow({ s, max }: { s: StationLoad; max: number }) {
  const label = `${s.name}：${(['fresh', 'aging', 'late'] as const).map((k) => `${AGING_LABEL[k]} ${s[k]} 份`).join('、')}${s.ready ? `，待上 ${s.ready} 份` : ''}`;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 sm:grid-cols-[minmax(4.5rem,8rem)_minmax(0,1fr)_auto]" data-testid={`overview-station-${s.stationId}`}>
      <span className="truncate text-[14px] font-semibold">{s.name}</span>
      <div className="order-3 col-span-2 sm:order-none sm:col-span-1">
        <StackBar
          max={max}
          label={label}
          parts={[
            { n: s.fresh, className: TONE.fresh },
            { n: s.aging, className: TONE.aging },
            { n: s.late, className: TONE.late },
          ]}
        />
      </div>
      <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[12.5px] whitespace-nowrap text-ink-3">
        <span className="num text-[15px] font-bold text-ink">{s.fresh + s.aging + s.late}</span>
        {s.late > 0 && <span className="num rounded-full bg-clay-soft px-2 font-bold text-clay">超时 {s.late}</span>}
        {s.ready > 0 && <span className="num rounded-full bg-lake-soft px-2 font-semibold text-lake">待上 {s.ready}</span>}
        {s.oldestMinutes !== null && <span className="num">{s.oldestMinutes} 分</span>}
      </span>
    </li>
  );
}

function BarColumn({ b }: { b: BarLoad }) {
  const Icon = b.outlet === 'water' ? CupSoda : Citrus;
  return (
    <div className="min-w-0 flex-1" data-testid={`overview-bar-${b.outlet}`}>
      <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ink-2">
        <Icon className="size-4" aria-hidden />
        {b.outlet === 'water' ? '水吧' : '果吧'}
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-x-5 gap-y-2">
        <div>
          <BigNumber value={b.making} unit="在做" tone={b.making ? 'text-yuzu-deep' : 'text-ink-4'} />
        </div>
        <div>
          <BigNumber value={b.ready} unit="待取" tone={b.ready ? 'text-pine' : 'text-ink-4'} />
        </div>
      </div>
      <div className="mt-3 flex min-h-[1lh] flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-ink-3">
        {b.oldestMinutes !== null && <span className="num">最久 {b.oldestMinutes} 分</span>}
        {b.top.map((t) => (
          <span key={t.name} className="truncate">
            {t.name} <span className="num font-semibold text-ink-2">×{t.quantity}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function BuffetPanel({ h }: { h: KitchenHeadcount['buffet'] }) {
  const cur = h.periods.find((p) => p.key === h.current) ?? null;
  const max = Math.max(1, ...h.periods.map((p) => p.included + p.paid));
  return (
    <Panel icon={<UtensilsCrossed className="size-5" />} title="自助餐" to={diningTabPath('entry')} testId="overview-buffet">
      <div className="flex items-end justify-between gap-4">
        <div>
          <div className="text-[12.5px] text-ink-3">{cur ? `${cur.label} · ${cur.range}` : '不在供餐时间'}</div>
          <div className="mt-2">
            <BigNumber value={cur ? cur.included + cur.paid : '—'} unit={cur ? '位进餐' : undefined} />
          </div>
        </div>
        {cur && (cur.included > 0 || cur.paid > 0) && (
          <div className="flex gap-3 text-[12.5px] text-ink-3">
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-full bg-pine" aria-hidden />
              含餐 <b className="num text-ink">{cur.included}</b>
            </span>
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-full bg-lake" aria-hidden />
              照价 <b className="num text-ink">{cur.paid}</b>
            </span>
          </div>
        )}
      </div>
      <ul className="mt-5 space-y-2.5">
        {h.periods.map((p) => (
          <li key={p.key} className={cn('grid grid-cols-[3rem_minmax(0,1fr)_2.5rem] items-center gap-3', p.key !== h.current && 'opacity-70')}>
            <span className={cn('text-[12.5px]', p.key === h.current ? 'font-bold text-ink' : 'text-ink-3')}>{p.label}</span>
            <StackBar
              max={max}
              label={`${p.label}：含餐 ${p.included} 位、照价 ${p.paid} 位`}
              parts={[
                { n: p.included, className: 'bg-pine' },
                { n: p.paid, className: 'bg-lake' },
              ]}
            />
            <span className="num text-right text-[13px] font-semibold">{p.included + p.paid}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function CanteenPanel({ c }: { c: NonNullable<KitchenHeadcount['canteen']> }) {
  const meals = c.meals.filter((m) => m.enabled);
  const cur = meals.find((m) => m.meal === c.current) ?? null;
  const max = Math.max(1, c.staff, ...meals.map((m) => m.eaten));
  return (
    <Panel icon={<Soup className="size-5" />} title="员工食堂" to="/admin/canteen?tab=records" testId="overview-canteen">
      <div className="text-[12.5px] text-ink-3">{cur ? `${cur.label}正在开饭` : '不在开饭时间'}</div>
      <div className="mt-2 flex items-baseline gap-2">
        <BigNumber value={cur ? cur.eaten : '—'} />
        {c.staff > 0 && <span className="num text-[13px] text-ink-3">/ {c.staff} 人</span>}
      </div>
      <ul className="mt-5 space-y-2.5">
        {meals.map((m) => (
          <li key={m.meal} className={cn('grid grid-cols-[3rem_minmax(0,1fr)_2.5rem] items-center gap-3', m.meal !== c.current && 'opacity-70')}>
            <span className={cn('text-[12.5px]', m.meal === c.current ? 'font-bold text-ink' : 'text-ink-3')}>{m.label}</span>
            <StackBar max={max} label={`${m.label}：${m.eaten} 人吃过，共 ${c.staff} 人`} parts={[{ n: m.eaten, className: 'bg-pine' }]} />
            <span className="num text-right text-[13px] font-semibold">{m.eaten}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** 定时取一份数（照约定用 useLivePoll：后台不取、断网不取、回到页面马上取）；没取回来只在还没有数的时候报 */
function usePolled<T>(url: string, intervalMs: number) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const [fetching, setFetching] = useState(false);
  const load = useCallback(
    async (isLive: () => boolean = () => true) => {
      setFetching(true);
      try {
        const d = await api.get<T>(url);
        if (isLive()) {
          setData(d);
          setFailed(false);
        }
      } catch {
        if (isLive()) setFailed(true);
      } finally {
        if (isLive()) setFetching(false);
      }
    },
    [url],
  );
  useLivePoll(load, [load], { intervalMs });
  return { data, setData, failed: failed && data === null, fetching, retry: () => void load() };
}

export function OverviewTab() {
  const board = usePolled<KitchenBoard>('/api/kitchen', 10_000);
  const heads = usePolled<KitchenHeadcount>('/api/kitchen/headcount', 30_000);
  const trays = usePolled<BuffetTray[]>('/api/kitchen/trays', 15_000);
  const prep = usePolled<PrepItem[]>('/api/kitchen/prep', 30_000);
  const waste = usePolled<WasteDay>('/api/kitchen/waste', 60_000);

  if (board.failed) {
    return (
      <div className="p-5 md:p-7">
        <LoadFailed title="后厨的数没取回来" onRetry={board.retry} retrying={board.fetching} testId="overview-failed">
          网络恢复后会自动再取
        </LoadFailed>
      </div>
    );
  }
  const b = board.data;
  const sum = b ? summarizeKitchen(b.items, new Date(b.serverTime).getTime(), b.rules.warnMinutes) : null;
  const making = sum ? sum.stations.reduce((n, s) => n + s.fresh + s.aging + s.late, 0) : 0;
  const late = sum ? sum.stations.reduce((n, s) => n + s.late, 0) : 0;
  const max = sum ? Math.max(1, ...sum.stations.map((s) => s.fresh + s.aging + s.late)) : 1;
  const now = b ? new Date(b.serverTime).getTime() : Date.now();

  return (
    <div className="mx-auto grid max-w-[1440px] gap-6 p-5 md:p-7 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" data-testid="kitchen-overview">
      {/* 餐厅第 1 批：打印机缺纸、离线，厨房单没打出来时才出现（看这一页的都有厨房出品或点单权限） */}
      <KitchenPrintBanner alerts={b?.print} canAct onChanged={board.retry} className="xl:col-span-2" />
      {/* 没收到结果的损耗、备菜操作（本人的）：只能原样重提（kitchenOps.tsx） */}
      <KitchenOpsPanel
        className="xl:col-span-2"
        onSettled={() => {
          prep.retry();
          waste.retry();
        }}
      />
      <div className="min-w-0 space-y-6">
        <Panel
          icon={<ChefHat className="size-5" />}
          title="后厨"
          to={diningTabPath('kitchen')}
          testId="overview-kitchen"
          aside={
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] whitespace-nowrap text-ink-3">
              {(['fresh', 'aging', 'late'] as const).map((k) => (
                <span key={k} className="flex items-center gap-1">
                  <span className={cn('size-2 rounded-full', TONE[k])} aria-hidden />
                  {AGING_LABEL[k]}
                </span>
              ))}
            </span>
          }
        >
          {!sum ? (
            <Skeleton className="h-40" />
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
                <BigNumber value={making} unit="份在做" />
                <BigNumber value={late} unit="份超时" tone={late ? 'text-clay' : 'text-ink-4'} />
                <span className="pb-1 text-[12.5px] whitespace-nowrap text-ink-3">超过 {b!.rules.warnMinutes} 分钟算超时</span>
              </div>
              {sum.stations.length === 0 ? (
                <p className="mt-6 text-[13px] text-ink-3" data-testid="overview-kitchen-idle">
                  后厨现在没有在做的菜
                </p>
              ) : (
                <ul className="mt-6 space-y-4">
                  {sum.stations.map((s) => (
                    <StationRow key={s.stationId} s={s} max={max} />
                  ))}
                </ul>
              )}
              {sum.allDay.length > 0 && (
                <div className="mt-7 border-t border-line pt-5" data-testid="overview-allday">
                  <div className="mb-3 text-[12.5px] text-ink-3">同一道菜合起来</div>
                  <ul className="flex flex-wrap gap-2">
                    {sum.allDay.map((d) => (
                      <li key={d.name} className="flex items-center gap-2 rounded-full bg-paper-3/70 py-1 pr-3 pl-1">
                        <span className="num grid h-7 min-w-7 place-items-center rounded-full bg-ink px-1.5 text-[14px] font-bold text-paper">{d.quantity}</span>
                        <span className="max-w-[10rem] truncate text-[13px]">{d.name}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </Panel>

        <Panel icon={<CupSoda className="size-5" />} title="水吧 · 果吧" to={diningTabPath('bar')} testId="overview-bars">
          {!sum ? (
            <Skeleton className="h-24" />
          ) : (
            <div className="flex flex-wrap gap-8">
              {sum.bars.map((x) => (
                <BarColumn key={x.outlet} b={x} />
              ))}
            </div>
          )}
        </Panel>

        {/* 备菜到期（8.4.5）：后台加了备菜才有这一块 */}
        {prep.data && prep.data.length > 0 && (
          <Panel
            icon={<Hourglass className="size-5" />}
            title="备菜"
            to="/admin/dining/settings"
            testId="overview-prep"
            aside={<span className="text-[12px] text-ink-3">点一格：做好一批、用完、倒掉</span>}
          >
            <PrepBoard items={prep.data} now={now} onChange={prep.setData} />
          </Panel>
        )}
      </div>

      <div className="min-w-0 space-y-6">
        {heads.data ? (
          <>
            <BuffetPanel h={heads.data.buffet} />
            {/* 自助餐托盘（8.3.89）：后台加了托盘才有这一块 */}
            {trays.data && trays.data.length > 0 && (
              <Panel
                icon={<LayoutGrid className="size-5" />}
                title="自助餐托盘"
                to={diningTabPath('entry')}
                testId="overview-trays"
                aside={<span className="text-[12px] text-ink-3">点一下：低了 ↔ 补满了</span>}
              >
                <BuffetTrays trays={trays.data} now={now} onChange={trays.setData} />
              </Panel>
            )}
            <Panel icon={<Recycle className="size-5" />} title="损耗" to={diningTabPath('overview')} testId="overview-waste" aside={<span className="text-[12px] text-ink-3">点原因，记一笔</span>}>
              <WastePanelBody day={waste.data} failed={waste.failed} retry={waste.retry} onChange={waste.setData} />
            </Panel>
            {heads.data.canteen && <CanteenPanel c={heads.data.canteen} />}
          </>
        ) : heads.failed ? (
          <LoadFailed title="进餐人数没取回来" onRetry={heads.retry} retrying={heads.fetching} testId="overview-heads-failed" />
        ) : (
          <Skeleton className="h-60" />
        )}
      </div>
    </div>
  );
}

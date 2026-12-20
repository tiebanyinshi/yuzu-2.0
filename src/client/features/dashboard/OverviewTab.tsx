// 经营总览（总经理：店主、店总）：任选时段的营业额、客流、客单价、收款与部门构成、热门项目、到店时段，与上一时段环比。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Banknote, Gift, ReceiptText, Tag, TrendingUp, UserPlus, UsersRound, Wallet } from 'lucide-react';
import { CHECKOUT_METHOD_LABELS } from '@shared/checkout';
import { ARRIVAL_SEX_LABELS, arrivalKidsTotals, arrivalMixTotals, type ArrivalSex, type ExecutiveReport } from '@shared/reports';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { DataTable } from '../../components/DataTable';
import { Money } from '../../components/Money';
import { Card, Notice, SectionTitle, Skeleton } from '../../components/ui';
import { DepartmentItemsCard } from './DepartmentItems';
import { ProductRootsCard } from './ProductRoots';
import { Columns, HBars, Kpi, PeriodPicker, presetRange, yuan, yuanShort, type Period } from './charts';
import { Stagger } from '../../lib/motion';
import { useReportScope } from '../../lib/reportScope';
import { AiSummaryCard } from '../ai/AiSummaryCard';

const people = (n: number) => `${n} 位`;
const count = (n: number) => `${n}`;

export function OverviewTab() {
  const scope = useReportScope();
  const session = useSession();
  const [period, setPeriod] = useState<Period>(() => ({ preset: 'last7', ...presetRange('last7', session.today) }));
  const q = useQuery({
    queryKey: ['reports', 'executive', period.from, period.to, scope.merged],
    queryFn: () => api.get<ExecutiveReport>(`/api/reports/executive?from=${period.from}&to=${period.to}${scope.q}`),
    enabled: period.from <= period.to,
  });
  const d = q.data;
  const startHour = session.rules.businessDayStartHour;
  return (
    <div className="space-y-5" data-testid="dashboard-overview">
      {/* 昨日小结（8.0.22 AI 辅助）：关着时不显示 */}
      <AiSummaryCard />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodPicker value={period} onChange={setPeriod} today={session.today} />
        {d && (
          <p className="text-[12.5px] text-ink-3">
            {d.from} 至 {d.to}（{d.days} 个营业日）· 对比 {d.prevFrom} 至 {d.prevTo}
          </p>
        )}
      </div>
      {q.isPending ? (
        <Skeleton className="h-72" />
      ) : q.error ? (
        <Notice tone="error" title={q.error.message} />
      ) : (
        d && (
          <>
            {/* 指标卡依次出现（8.0.16） */}
            <Stagger className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi
                icon={<TrendingUp className="size-4" />}
                label="净营业额（应收 − 优惠 − 券抵扣 − 退款）"
                tone="pine"
                delta={{ now: d.kpis.net, prev: d.prev.net, format: yuan }}
                testId="overview-net"
              >
                <Money cents={d.kpis.net} />
              </Kpi>
              <Kpi icon={<UsersRound className="size-4" />} label="结账客人" delta={{ now: d.kpis.guests, prev: d.prev.guests, format: people }}>
                {d.kpis.guests} 位
              </Kpi>
              <Kpi icon={<Tag className="size-4" />} label="客单价" delta={{ now: d.kpis.perGuest, prev: d.prev.perGuest, format: yuan }}>
                <Money cents={d.kpis.perGuest} />
              </Kpi>
              <Kpi icon={<ReceiptText className="size-4" />} label="结账单" delta={{ now: d.kpis.checkouts, prev: d.prev.checkouts, format: count }}>
                {d.kpis.checkouts} 张
              </Kpi>
              <Kpi icon={<Banknote className="size-4" />} label="会员充值实收" tone="lake" delta={{ now: d.kpis.rechargePaid, prev: d.prev.rechargePaid, format: yuan }}>
                <Money cents={d.kpis.rechargePaid} /> <span className="text-[13px] font-semibold text-ink-3">· {d.kpis.rechargeCount} 笔</span>
                {d.kpis.memberRefundCount > 0 && (
                  <span className="block text-[12px] font-semibold text-ink-3">
                    退储值 −<Money cents={d.kpis.memberRefund} /> · {d.kpis.memberRefundCount} 张
                  </span>
                )}
              </Kpi>
              <Kpi icon={<Wallet className="size-4" />} label="储值消费" delta={{ now: d.kpis.walletConsumed, prev: d.prev.walletConsumed, format: yuan }}>
                <Money cents={d.kpis.walletConsumed} />
              </Kpi>
              <Kpi icon={<UserPlus className="size-4" />} label="新增会员" delta={{ now: d.kpis.newMembers, prev: d.prev.newMembers, format: people }}>
                {d.kpis.newMembers} 位
              </Kpi>
              <Kpi
                icon={<Gift className="size-4" />}
                label="优惠 / 免单、券抵扣与会员折扣"
                delta={{
                  now: d.kpis.discount + (d.kpis.coupon ?? 0) + (d.kpis.memberDiscount ?? 0),
                  prev: d.prev.discount + (d.prev.coupon ?? 0) + (d.prev.memberDiscount ?? 0),
                  format: yuan,
                }}
              >
                <Money cents={d.kpis.discount + (d.kpis.coupon ?? 0) + (d.kpis.memberDiscount ?? 0)} />
                <span className="block text-[12px] font-semibold text-ink-3">
                  应收 <Money cents={d.kpis.receivable} />
                  {!!d.kpis.coupon && (
                    <>
                      {' '}
                      · 其中券抵扣 <Money cents={d.kpis.coupon} />
                    </>
                  )}
                  {!!d.kpis.memberDiscount && (
                    <>
                      {' '}
                      · 其中会员折扣 <Money cents={d.kpis.memberDiscount} />
                    </>
                  )}
                  {!!d.kpis.refund && (
                    <>
                      {' '}
                      · 退款 <Money cents={d.kpis.refund} />
                    </>
                  )}
                </span>
              </Kpi>
            </Stagger>

            <Card className="p-5">
              <SectionTitle aside={<span className="text-[12px] text-ink-3">悬停看当天客人与充值</span>}>每日净营业额</SectionTitle>
              <Columns
                label="每日净营业额"
                format={yuanShort}
                items={d.trend.map((t) => ({
                  key: t.date,
                  label: t.date.slice(5),
                  value: t.net,
                  title: `${t.date} 净营业额 ${yuan(t.net)}，结账客人 ${t.guests} 位，会员充值实收 ${yuan(t.rechargePaid)}`,
                }))}
              />
            </Card>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Card className="p-5">
                <SectionTitle>部门（项目分类）构成</SectionTitle>
                <HBars
                  testId="overview-departments"
                  format={yuan}
                  empty="这段时间没有结账"
                  rows={d.departments.map((x) => ({
                    key: x.category,
                    label: x.category,
                    value: x.amount,
                    note: `${x.quantity} 项${x.discount ? ` · 优惠 ${yuan(x.discount)}` : ''}${x.refund ? ` · 退款 ${yuan(x.refund)}` : ''}`,
                  }))}
                />
              </Card>
              <Card className="p-5">
                <SectionTitle>收款构成</SectionTitle>
                <HBars format={yuan} empty="这段时间没有结账" rows={d.byMethod.map((m) => ({ key: m.method, label: CHECKOUT_METHOD_LABELS[m.method], value: m.amount }))} />
              </Card>
            </div>

            <DepartmentItemsCard report={d} />
            <ProductRootsCard report={d} />

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
              <Card className="p-5">
                <SectionTitle>热门项目（按金额）</SectionTitle>
                <DataTable
                  variant="plain"
                  className="mt-3"
                  tableClassName="min-w-[360px]"
                  rows={d.topItems}
                  rowKey={(t) => `${t.category}-${t.name}`}
                  empty="这段时间没有项目消费"
                  columns={[
                    { key: 'name', header: '项目', cellClassName: 'font-semibold text-ink', cell: (t) => t.name },
                    { key: 'category', header: '分类', cellClassName: 'text-ink-3', cell: (t) => t.category },
                    { key: 'quantity', header: '数量', numeric: true, cell: (t) => t.quantity },
                    { key: 'amount', header: '金额', numeric: true, cell: (t) => <Money cents={t.amount} className="font-bold" /> },
                  ]}
                />
              </Card>
              <Card className="p-5">
                <SectionTitle>门票</SectionTitle>
                <HBars format={(n) => `${n} 位`} empty="这段时间没有结账" rows={d.tickets.map((t) => ({ key: t.name, label: t.name, value: t.count, note: <Money cents={t.amount} /> }))} />
              </Card>
            </div>

            <ArrivalsCard arrivals={d.arrivals} mix={d.arrivalMix ?? []} kids={d.arrivalKids ?? []} startHour={startHour} />
          </>
        )
      )}
    </div>
  );
}

const hh = (h: number) => String(h).padStart(2, '0');

/**
 * 到店时段（1205-12）：各小时到店人数；下面两组比例——男宾 / 女宾 / 儿童、客人类型。
 * 默认看整段，点一根柱子看那一小时的（再点一次回到整段）。
 */
function ArrivalsCard({
  arrivals,
  mix,
  kids,
  startHour,
}: {
  arrivals: ExecutiveReport['arrivals'];
  mix: ExecutiveReport['arrivalMix'];
  kids: NonNullable<ExecutiveReport['arrivalKids']>;
  startHour: number;
}) {
  const [hour, setHour] = useState<number | null>(null);
  const totals = arrivalMixTotals(mix, hour);
  const small = arrivalKidsTotals(kids, hour);
  const scope = hour === null ? '整段' : `${hh(hour)}:00–${hh(hour)}:59`;
  return (
    <Card className="p-5" data-testid="arrivals-card">
      <SectionTitle aside={<span className="text-[12px] text-ink-3">按接待时间，撤销误开的不计 · 点柱子看那一小时的比例</span>}>到店时段</SectionTitle>
      <Columns
        label="各小时到店人数"
        format={(n) => String(n)}
        height="h-32"
        selected={hour === null ? null : String(hour)}
        onSelect={(k) => setHour((cur) => (cur !== null && String(cur) === k ? null : Number(k)))}
        items={Array.from({ length: 24 }, (_, i) => (i + startHour) % 24).map((h) => {
          const n = arrivals.find((a) => a.hour === h)?.count ?? 0;
          return { key: String(h), label: hh(h), value: n, title: `${hh(h)}:00–${hh(h)}:59 到店 ${n} 位` };
        })}
      />
      <div className="mt-4 grid gap-6 md:grid-cols-2">
        <div>
          <p className="text-[13px] font-semibold text-ink-2">
            男宾 / 女宾 / 儿童 <span className="font-normal text-ink-3">· {scope}</span>
          </p>
          <HBars
            testId="arrival-sexes"
            format={people}
            empty="这一段没有到店的客人"
            rows={(Object.keys(ARRIVAL_SEX_LABELS) as ArrivalSex[]).filter((k) => totals.sexes[k] > 0).map((k) => ({ key: k, label: ARRIVAL_SEX_LABELS[k], value: totals.sexes[k] }))}
          />
          {small.boys + small.girls > 0 && (
            <p className="mt-2 text-[12.5px] text-ink-3" data-testid="arrival-kids">
              另有 1 米以下儿童 {small.boys + small.girls} 位（{[small.boys ? `男童 ${small.boys}` : '', small.girls ? `女童 ${small.girls}` : ''].filter(Boolean).join(' · ')}
              ），免票不发牌，不算在到店人数里
            </p>
          )}
        </div>
        <div>
          <p className="text-[13px] font-semibold text-ink-2">
            客人类型 <span className="font-normal text-ink-3">· {scope}</span>
          </p>
          <HBars testId="arrival-categories" format={people} empty="这一段没有到店的客人" rows={totals.categories.map((c) => ({ key: c.name, label: c.name, value: c.count }))} />
        </div>
      </div>
      {hour !== null && (
        <button type="button" className="mt-3 text-[12.5px] font-semibold text-pine underline-offset-2 hover:underline" onClick={() => setHour(null)}>
          回到整段
        </button>
      )}
    </Card>
  );
}

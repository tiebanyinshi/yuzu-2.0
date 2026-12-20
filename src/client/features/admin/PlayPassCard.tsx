// 后台「价目与套餐 → 畅玩券」（店主 2026-12-10，WQ1–WQ18，docs/PLAY_PASS.md）：规则、说明、统计都在这一页。
// 价钱只在「全品类价目表 → 娱乐价格」的「畅玩卷」那一行管（WQ11），这里只显示；规则存 play_pass_rules（按店分）。
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatYuan } from '@shared/money';
import { PLAY_PASS_RULE_TEXTS, PLAY_PASS_SOURCE_LABELS, type PlayPassRules, type PlayPassStats, type PlayPassView } from '@shared/play-pass';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { DataTable } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Field, Input, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';

const KEY = ['admin', 'play-pass'] as const;

export function PlayPassCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const editable = can('catalog.manage');
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<PlayPassView>('/api/admin/play-pass') });
  const [draft, setDraft] = useState<PlayPassRules | null>(null);
  const [seen, setSeen] = useState<PlayPassView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (q.data && q.data !== seen) {
    setSeen(q.data);
    setDraft(q.data.rules);
  }
  if (q.isPending || !draft || !q.data)
    return q.isError && !q.data ? <LoadFailed title="畅玩券规则没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} /> : <Skeleton className="h-64" />;
  const v = q.data;
  const free = draft.freeTypes ?? v.leisureTypes;
  const toggleType = (t: string) => {
    const next = free.includes(t) ? free.filter((x) => x !== t) : v.leisureTypes.filter((x) => x === t || free.includes(x));
    setDraft({ ...draft, freeTypes: next.length === v.leisureTypes.length && v.leisureTypes.every((x) => next.includes(x)) ? null : next });
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.put<PlayPassView>('/api/admin/play-pass', draft);
      qc.setQueryData(KEY, next);
      void qc.invalidateQueries({ queryKey: ['admin', 'play-pass', 'stats'] });
      toast({ tone: 'success', title: '已保存畅玩券规则', body: '之后结账、结束娱乐、录新生乐园门票都按新规则' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const itemOptions = (
    <>
      {v.items.map((i) => (
        <option key={i.id} value={i.id}>
          {i.category} · {i.name}（{formatYuan(i.price)}）
        </option>
      ))}
    </>
  );
  return (
    <div className="space-y-4">
      <Card className="p-5" data-testid="play-pass">
        <SectionTitle aside={<span data-testid="play-pass-state">{v.active ? <Badge tone="pine">生效中</Badge> : <Badge tone="neutral">没生效</Badge>}</span>}>畅玩券</SectionTitle>
        <p className="mt-1 text-[12.5px] text-ink-3">
          6 小时浴票一定含畅玩券（在「门票」页建「6 小时 + 畅玩券」的票种）；畅玩券也能单独卖。价钱只在「全品类价目表 → 娱乐价格」的「畅玩卷」那一行改，这里只显示。
        </p>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-[13px] leading-6 text-ink-2" data-testid="play-pass-rules">
          {PLAY_PASS_RULE_TEXTS.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
        <p className="mt-2 rounded-lg bg-paper-2/70 px-3 py-2 text-[12.5px] leading-6 text-ink-2">
          例：券价 ¥99，客人买 12 小时票，玩了网吧、PS5 原价 ¥120：结账时自动收一张畅玩券 ¥99（并进门票那一行），娱乐费不收；只玩了 ¥39 的照实收「随票娱乐费 ¥39」。
        </p>
        {!v.passItem && <Notice tone="warning" className="mt-3" title="还没有畅玩券项目：价目表「娱乐价格」里没有「畅玩卷」那一行，或下面没选；没有之前娱乐照价收，规则不生效" />}
      </Card>

      <Card className="p-5">
        <SectionTitle>规则</SectionTitle>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <ConfirmCheck checked={draft.enabled} onChange={(on) => editable && setDraft({ ...draft, enabled: on })}>
              开着（关上以后娱乐照价收、不能录新生乐园门票，6 小时票照样按套餐价收）
            </ConfirmCheck>
          </div>
          <Field label="畅玩券是哪一项" hint={v.passItem ? `现在按「${v.passItem.name}」${formatYuan(v.passItem.price)}` : '价目表里没有「畅玩卷」时在这里选'}>
            <Select
              value={draft.passItemId ?? ''}
              disabled={!editable}
              onChange={(e) => setDraft({ ...draft, passItemId: e.target.value ? Number(e.target.value) : null })}
              aria-label="畅玩券项目"
              data-testid="play-pass-item"
            >
              <option value="">价目表「畅玩卷」那一行（默认）</option>
              {itemOptions}
            </Select>
          </Field>
          <Field label="新生乐园门票是哪一项" hint={v.parkItem ? `娱乐接待台录的是「${v.parkItem.name}」${formatYuan(v.parkItem.price)}` : '没选的话娱乐接待台录不了新生乐园门票'}>
            <Select
              value={draft.parkItemId ?? ''}
              disabled={!editable}
              onChange={(e) => setDraft({ ...draft, parkItemId: e.target.value ? Number(e.target.value) : null })}
              aria-label="新生乐园门票项目"
              data-testid="play-pass-park-item"
            >
              <option value="">还没设</option>
              {itemOptions}
            </Select>
          </Field>
          <Field label="哪几类娱乐随门票结" hint="有畅玩券的免费，没有的按上面的规则收；不勾的照价收。包含休闲娱乐台位及房间价格表里「按人按小时」的房型" className="sm:col-span-2">
            {v.leisureTypes.length === 0 ? (
              <p className="text-[13px] text-ink-3">休闲娱乐页上还没有类别</p>
            ) : (
              <div className="flex flex-wrap gap-2" data-testid="play-pass-free-types">
                {v.leisureTypes.map((t) => {
                  const on = free.includes(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      role="switch"
                      aria-checked={on}
                      disabled={!editable}
                      onClick={() => toggleType(t)}
                      className={cn('tap relative h-9 rounded-full border px-3.5 text-[13px] font-semibold', on ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card text-ink-2')}
                    >
                      {on ? '✓ ' : ''}
                      {t}
                    </button>
                  );
                })}
              </div>
            )}
          </Field>
          <div className="sm:col-span-2">
            <ConfirmCheck checked={draft.autoSwap} onChange={(on) => editable && setDraft({ ...draft, autoSwap: on })}>
              娱乐费（原价）超过券价，自动改收一张畅玩券
            </ConfirmCheck>
          </div>
        </div>
        {error && <Notice tone="error" title={error} className="mt-3" />}
        {editable ? (
          <div className="mt-4 flex justify-end">
            <Button variant="primary" loading={busy} onClick={() => void save()} data-testid="play-pass-save">
              保存畅玩券规则
            </Button>
          </div>
        ) : (
          <p className="mt-3 text-[12.5px] text-ink-3">改规则要「价目与套餐」的权限，找店长开。</p>
        )}
      </Card>

      <PlayPassStatsCard />
    </div>
  );
}

const firstOfMonth = (d: string) => `${d.slice(0, 8)}01`;

function PlayPassStatsCard() {
  const session = useSession();
  const [from, setFrom] = useState(firstOfMonth(session.today));
  const [to, setTo] = useState(session.today);
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const q = useQuery({
    queryKey: ['admin', 'play-pass', 'stats', from, to],
    queryFn: () => api.get<PlayPassStats>(`/api/admin/play-pass/stats?from=${from}&to=${to}`),
    enabled: ok,
  });
  const s = q.data;
  const passCount = s?.sources.reduce((n, x) => n + x.count, 0) ?? 0;
  const passAmount = s?.sources.reduce((n, x) => n + x.amount, 0) ?? 0;
  const covered = s?.leisure.reduce((n, x) => n + x.amount, 0) ?? 0;
  return (
    <Card className="p-5" data-testid="play-pass-stats">
      <SectionTitle
        aside={
          <span className="flex flex-wrap items-center gap-2">
            <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="num h-9 w-40" aria-label="开始日期" />
            <span className="text-ink-3">–</span>
            <Input type="date" value={to} min={from} max={session.today} onChange={(e) => setTo(e.target.value)} className="num h-9 w-40" aria-label="结束日期" />
          </span>
        }
      >
        统计
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">按营业日，结了账、没反结账的。套餐含的畅玩券按现在的券价折算（报表里拆开看）；并进门票的按券价记。</p>
      {!ok ? (
        <Notice tone="warning" className="mt-3" title="开始日期不能晚于结束日期" />
      ) : q.isPending ? (
        <Skeleton className="mt-3 h-40" />
      ) : q.isError && !s ? (
        <LoadFailed className="mt-3" title={`统计没取回来：${errorMessage(q.error)}`} onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : s ? (
        <div className="mt-3 space-y-4">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ['畅玩券', `${passCount} 张`, passAmount],
              ['随门票结的娱乐（原价）', null, covered],
              ['随票娱乐费', `${s.leisureExtra.count} 笔`, s.leisureExtra.amount],
              ['新生乐园门票', `${s.parkTickets} 张`, null],
            ].map(([label, count, amount]) => (
              <div key={label as string} className="rounded-lg border border-line px-3 py-2.5">
                <dt className="text-[12.5px] text-ink-3">{label}</dt>
                <dd className="mt-0.5 flex items-baseline gap-2">
                  {amount !== null && <Money cents={amount as number} className="text-[16px] font-bold" />}
                  {count && <span className="num text-[13px] text-ink-2">{count}</span>}
                </dd>
              </div>
            ))}
          </dl>
          <div className="grid gap-4 lg:grid-cols-2">
            <DataTable
              rows={s.sources}
              rowKey={(r) => r.source}
              empty="这段时间没有畅玩券"
              columns={[
                { key: 'source', header: '畅玩券从哪来', cell: (r) => PLAY_PASS_SOURCE_LABELS[r.source] },
                { key: 'count', header: '张数', numeric: true, cell: (r) => r.count },
                { key: 'amount', header: '金额', numeric: true, cell: (r) => <Money cents={r.amount} /> },
              ]}
            />
            <DataTable
              rows={s.leisure}
              rowKey={(r) => r.businessType}
              empty="这段时间没有随门票结的娱乐"
              columns={[
                { key: 'type', header: '娱乐', cell: (r) => r.businessType },
                { key: 'count', header: '次数', numeric: true, cell: (r) => r.count },
                { key: 'amount', header: '原价合计', numeric: true, cell: (r) => <Money cents={r.amount} /> },
              ]}
            />
          </div>
        </div>
      ) : null}
    </Card>
  );
}

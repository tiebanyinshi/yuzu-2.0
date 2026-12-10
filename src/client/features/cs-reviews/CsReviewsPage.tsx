// 差评评查（客服部，店主 2026-12-09，docs/CS_REVIEWS.md）：三个页签——
//   · 公示栏：近一个月的数、部门差评前三、按时间 / 部门 / 状态 / 关键词筛，勾选后批量闭环、转发抄送，导出 CSV；
//   · 实时评查：左边没闭环的差评，中间看差评、按顺序改状态（KF4）、填结论与责任人，右边处理记录（只追加）；
//     每次保存自动抄送这个部门的负责人（KF8）；部门回复了整改的标「待客服复核」；
//   · 抄送记录：每次登记、转发、评查更新发给了谁、看过没有。

import { useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Download, Forward, ListChecks, Plus } from 'lucide-react';
import {
  CS_MAX_NOTE,
  CS_MAX_OWNER,
  CS_NEXT,
  CS_SEND_KIND_LABELS,
  CS_STATUS_LABELS,
  rankDepts,
  type CsBatchResult,
  type CsDepartment,
  type CsReviewDetail,
  type CsReviewRow,
  type CsSendLog,
  type CsSendPage,
  type CsStats,
  type CsStatus,
} from '@shared/cs-reviews';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useBusinessToday } from '../../lib/revenue';
import { useCan } from '../../lib/session';
import { cn, downloadUrl, formatDateTime, uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { SubPane, SubTabPage, useGoSubTab, type SubTab } from '../../components/SubNav';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Select, Textarea } from '../../components/ui';
import { CS_KEY, CsPendingPanel, listQuery, useCsDepartments, useCsOp, useCsRefresh, type CsFilter } from './csApi';
import { ForwardSheet, SubmitDialog } from './csDialogs';
import { CsDetailBody, CsFilterBar, CsTable, CsTimeline, defaultFilter, isRed, ReplyCell, StatusBadge, useCsDetail, useCsList } from './csParts';

const BASE = '/crm/cs-reviews';
const TABS: readonly SubTab[] = [
  { key: 'board', label: '公示栏' },
  { key: 'review', label: '实时评查' },
  { key: 'sends', label: '抄送记录' },
];

export function CsReviewsPage() {
  const can = useCan();
  const today = useBusinessToday();
  const depts = useCsDepartments();
  const refresh = useCsRefresh();
  const [adding, setAdding] = useState(false);
  const [params, setParams] = useSearchParams();
  const go = useGoSubTab(TABS, BASE);
  const reviewId = Number(params.get('review')) || null;
  const openReview = (id: number) => {
    go('review');
    setParams({ review: String(id) }, { replace: true });
  };
  useLivePoll(async () => void (await refresh()), [refresh], { intervalMs: 60_000 });
  if (!can('csReview.manage')) return null;
  return (
    <div className="flex flex-col gap-5 px-4 py-5 sm:px-8 sm:py-7">
      <SubTabPage
        tabs={TABS}
        base={BASE}
        label="差评评查的页签"
        header={
          <div className="mb-4 flex flex-col gap-4">
            <PageHeader
              title="差评评查"
              subtitle="客服部登记、评查各部门差评；每次登记、转发、评查都自动抄送部门负责人"
              actions={
                <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={() => setAdding(true)} data-testid="cs-add">
                  登记差评
                </Button>
              }
            />
            <CsPendingPanel />
          </div>
        }
      >
        <SubPane tab="board">
          <BoardTab today={today} depts={depts.data ?? []} onOpen={(r) => openReview(r.id)} />
        </SubPane>
        <SubPane tab="review" lazy>
          <ReviewTab today={today} selected={reviewId} onSelect={(id) => setParams(id ? { review: String(id) } : {}, { replace: true })} />
        </SubPane>
        <SubPane tab="sends" lazy>
          <SendsTab onOpen={openReview} />
        </SubPane>
      </SubTabPage>
      <SubmitDialog open={adding} onClose={() => setAdding(false)} depts={depts.data ?? []} today={today} onSaved={openReview} />
    </div>
  );
}

// ───────────────────────── 公示栏 ─────────────────────────

function StatsStrip() {
  const q = useQuery({ queryKey: [...CS_KEY, 'stats'], queryFn: () => api.get<CsStats>('/api/cs-reviews/stats') });
  const s = q.data;
  if (q.error && !s) return <LoadFailed title="统计没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const top = s ? rankDepts(s.byDept).slice(0, 3) : [];
  const item = (label: string, value: string | number, tone?: string) => (
    <div className="flex flex-col gap-0.5">
      <span className="text-[12.5px] text-ink-3">{label}</span>
      <span className={cn('num text-[18px] font-semibold', tone)}>{value}</span>
    </div>
  );
  return (
    <Card className="flex flex-wrap items-start gap-x-8 gap-y-4 p-4" data-testid="cs-stats">
      {s ? (
        <>
          {item(`近一个月（${s.monthFrom.slice(5)} – ${s.monthTo.slice(5)}）`, `${s.monthCount} 条 · ${s.monthDepts} 个部门`)}
          {item('没闭环', s.open)}
          {item('超时', s.overdue, s.overdue ? 'text-clay' : undefined)}
          {item('闭环率', `${s.closeRate}%`)}
          {item('负责人抄送', `已读 ${s.ccRead} · 未读 ${s.ccUnread}`)}
          {item('部门回复', `${s.replied} 条 · 待复核 ${s.replyToCheck}`, s.replyToCheck ? 'text-lake' : undefined)}
          <div className="flex min-w-48 flex-col gap-1">
            <span className="text-[12.5px] text-ink-3">近一个月差评最多</span>
            {top.length ? (
              <ol className="flex flex-col gap-0.5 text-[13px]">
                {top.map((d, i) => (
                  <li key={d.deptKey} className="flex justify-between gap-4">
                    <span>
                      {i + 1}. {d.deptName}
                    </span>
                    <span className="num">{d.n} 条</span>
                  </li>
                ))}
              </ol>
            ) : (
              <span className="text-[13px] text-ink-3">没有</span>
            )}
          </div>
        </>
      ) : (
        <p className="text-[13px] text-ink-3">正在取统计…</p>
      )}
    </Card>
  );
}

function BoardTab({ today, depts, onOpen }: { today: string; depts: CsDepartment[]; onOpen: (r: CsReviewRow) => void }) {
  const [filter, setFilter] = useState<CsFilter>(() => defaultFilter(today));
  const list = useCsList(filter);
  const rows = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [forwarding, setForwarding] = useState<CsReviewRow[] | null>(null);
  const [closing, setClosing] = useState(false);
  const pickedRows = rows.filter((r) => picked.has(r.id));
  const select = (ids: number[], on: boolean) =>
    setPicked((old) => {
      const n = new Set(old);
      for (const id of ids) {
        if (on) n.add(id);
        else n.delete(id);
      }
      return n;
    });
  return (
    <div className="flex flex-col gap-4">
      <StatsStrip />
      <CsFilterBar
        filter={filter}
        onChange={(f) => {
          setFilter(f);
          setPicked(new Set());
        }}
        depts={depts}
        extra={
          <Button icon={<Download className="size-4" aria-hidden />} onClick={() => downloadUrl(`/api/cs-reviews/export.csv?${listQuery(filter)}`)} data-testid="cs-export">
            导出 CSV
          </Button>
        }
      />
      {picked.size > 0 && (
        <div className="sticky top-0 z-[2] flex flex-wrap items-center gap-3 rounded-lg border border-line bg-card px-4 py-2.5 shadow-sm" data-testid="cs-batch-bar">
          <span className="text-[13px] font-semibold">已选 {picked.size} 条</span>
          <Button size="sm" icon={<Forward className="size-4" aria-hidden />} onClick={() => setForwarding(pickedRows)} data-testid="cs-batch-forward">
            转发抄送
          </Button>
          <Button size="sm" icon={<ListChecks className="size-4" aria-hidden />} onClick={() => setClosing(true)} data-testid="cs-batch-close">
            批量闭环
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
            取消选择
          </Button>
        </div>
      )}
      <CsTable q={list} onOpen={onOpen} selected={picked} onSelect={select} />
      <ForwardSheet
        rows={forwarding}
        depts={depts}
        onClose={() => setForwarding(null)}
        onDone={() => {
          setForwarding(null);
          setPicked(new Set());
        }}
      />
      <BatchCloseDialog
        open={closing}
        rows={pickedRows}
        onClose={() => setClosing(false)}
        onDone={() => {
          setClosing(false);
          setPicked(new Set());
        }}
      />
    </div>
  );
}

/** 批量闭环：只闭环已核实、整改中的；待评查的要先核实（KF4），跳过的列出来 */
function BatchCloseDialog({ open, rows, onClose, onDone }: { open: boolean; rows: CsReviewRow[]; onClose: () => void; onDone: () => void }) {
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const key = useRef(uuid());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const can = rows.filter((r) => r.status === 'checking' || r.status === 'rectifying');
  const pending = rows.filter((r) => r.status === 'pending').length;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await send<CsBatchResult>('/api/cs-reviews/batch-close', { clientKey: key.current, ids: rows.map((x) => x.id) });
      key.current = uuid();
      toast({ tone: 'success', title: `已闭环 ${r.closed.length} 条${r.skipped.length ? `，跳过 ${r.skipped.length} 条` : ''}` });
      void refresh();
      onDone();
    } catch (e) {
      setError(isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。页面上方会列出这一笔，原样重提核对。`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`批量闭环 ${can.length} 条差评？`}
      description="评查结论记为「客服部批量复核完成，已闭环」，责任人记为客服部；闭环后不能再改，并抄送各部门负责人"
      footer={
        <div className="flex w-full justify-end gap-3">
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!can.length} onClick={() => void submit()} data-testid="cs-batch-close-confirm">
            闭环这 {can.length} 条
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-2 text-[13px]">
        {error && <Notice tone="error" title={error} />}
        {pending > 0 && <p>有 {pending} 条还是「待评查」：要先核实，这次不闭环。</p>}
        {rows.length - can.length - pending > 0 && <p>有 {rows.length - can.length - pending} 条已经闭环，跳过。</p>}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 实时评查 ─────────────────────────

function ReviewTab({ today, selected, onSelect }: { today: string; selected: number | null; onSelect: (id: number | null) => void }) {
  const filter = useMemo(() => defaultFilter(today, { from: '2000-01-01', status: 'open' }), [today]);
  const list = useCsList(filter);
  const rows = list.data?.pages.flatMap((p) => p.items);
  const current = selected ?? rows?.[0]?.id ?? null;
  const detail = useCsDetail(current);
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <section className="flex w-full flex-col gap-2 lg:w-[clamp(240px,24vw,340px)]" aria-label="没闭环的差评" data-testid="cs-queue">
        <p className="text-[13px] font-semibold text-ink-2">没闭环的差评 {rows ? `（${rows.length}${list.hasNextPage ? '+' : ''}）` : ''}</p>
        {list.error && !rows ? (
          <LoadFailed title="队列没取回来" onRetry={() => void list.refetch()} retrying={list.isFetching} />
        ) : !rows ? (
          <p className="text-[13px] text-ink-3">正在取…</p>
        ) : rows.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line p-4 text-[13px] text-ink-3">没有要评查的差评</p>
        ) : (
          <ul className="scroll-thin flex max-h-[70dvh] flex-col gap-1.5 overflow-y-auto overscroll-contain pr-1">
            {rows.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onSelect(r.id)}
                  aria-current={r.id === current || undefined}
                  className={cn(
                    'tap relative flex min-h-14 w-full flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors',
                    r.id === current ? 'border-pine bg-pine-soft' : isRed(r) ? 'border-clay/50 bg-clay-soft/60 hover:border-clay' : 'border-line bg-card hover:border-ink-4',
                  )}
                  data-testid={`cs-queue-${r.id}`}
                >
                  <span className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-3">
                    <StatusBadge status={r.status} />
                    <span>{r.deptName}</span>
                    <span className="num">{r.occurredOn}</span>
                    <ReplyCell row={r} />
                  </span>
                  <span className="line-clamp-2 text-[13px] [overflow-wrap:anywhere]">{r.content}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {list.hasNextPage && (
          <Button size="sm" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            再取 50 条
          </Button>
        )}
      </section>
      <Card className="flex min-w-0 flex-1 flex-col gap-5 p-5" data-testid="cs-review-panel">
        {current === null ? (
          <p className="text-[13px] text-ink-3">左边选一条差评开始评查</p>
        ) : detail.error && !detail.data ? (
          <LoadFailed title="差评没取回来" onRetry={() => void detail.refetch()} retrying={detail.isFetching} />
        ) : !detail.data ? (
          <p className="text-[13px] text-ink-3">正在取…</p>
        ) : (
          <>
            <CsDetailBody detail={detail.data} />
            <ReviewForm key={`${detail.data.id}-${detail.data.version}`} detail={detail.data} />
          </>
        )}
      </Card>
      <section className="w-full lg:w-[clamp(240px,24vw,360px)]" aria-label="处理记录">
        <p className="mb-2 text-[13px] font-semibold text-ink-2">处理记录</p>
        {detail.data ? <CsTimeline detail={detail.data} /> : <p className="text-[13px] text-ink-3">—</p>}
      </section>
    </div>
  );
}

/** 评查结果：状态只能按顺序往下走（KF4）；改成已核实及以后要填结论 */
function ReviewForm({ detail }: { detail: CsReviewDetail }) {
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const key = useRef(uuid());
  const options: CsStatus[] = [detail.status, ...CS_NEXT[detail.status]];
  const [status, setStatus] = useState<CsStatus>(CS_NEXT[detail.status][0] ?? detail.status);
  const [note, setNote] = useState(detail.note);
  const [owner, setOwner] = useState(detail.ownerName);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (detail.status === 'closed') return <Notice tone="success" title="这条差评已闭环" />;
  const submit = async () => {
    if (status !== 'pending' && !note.trim()) return setError('请填写评查结论');
    setBusy(true);
    setError(null);
    try {
      await send(`/api/cs-reviews/${detail.id}/review`, { clientKey: key.current, version: detail.version, status, note: note.trim(), ownerName: owner.trim() });
      toast({ tone: 'success', title: detail.head ? `已保存，已抄送${detail.deptName}负责人 ${detail.head.name}` : '已保存' });
      void refresh();
    } catch (e) {
      setError(isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。页面上方会列出这一笔，原样重提核对。`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4 border-t border-line pt-4" data-testid="cs-review-form">
      {detail.replyToCheck && (
        <Notice tone="info" title={`${detail.deptName}已回复整改，等客服部复核`}>
          看右边处理记录里的「部门回复」，复核后改状态或补结论。
        </Notice>
      )}
      <div className="flex flex-wrap gap-3">
        <Field label="评查状态" htmlFor="cs-status-next" hint="按顺序走：待评查 → 已核实 → 整改中 / 已闭环">
          <Select id="cs-status-next" fullWidth={false} className="w-40" value={status} onChange={(e) => setStatus(e.target.value as CsStatus)}>
            {options.map((s) => (
              <option key={s} value={s}>
                {s === detail.status ? `${CS_STATUS_LABELS[s]}（不改）` : CS_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="责任人" htmlFor="cs-owner" className="min-w-0 flex-1 basis-40">
          <Input id="cs-owner" value={owner} maxLength={CS_MAX_OWNER} onChange={(e) => setOwner(e.target.value)} placeholder="例：当班厨师" />
        </Field>
      </div>
      <Field label="评查结论" htmlFor="cs-note" error={error}>
        <Textarea id="cs-note" value={note} maxLength={CS_MAX_NOTE} onChange={(e) => setNote(e.target.value)} className="min-h-24" placeholder="核实情况、处理办法" />
      </Field>
      <Button variant="primary" className="self-end" loading={busy} onClick={() => void submit()} data-testid="cs-review-submit">
        保存并抄送负责人
      </Button>
    </div>
  );
}

// ───────────────────────── 抄送记录 ─────────────────────────

function SendsTab({ onOpen }: { onOpen: (id: number) => void }) {
  const q = useInfiniteQuery({
    queryKey: [...CS_KEY, 'sends'],
    queryFn: ({ pageParam }) => api.get<CsSendPage>(`/api/cs-reviews/sends${pageParam ? `?before=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items);
  const columns: DataColumn<CsSendLog>[] = [
    { key: 'at', header: '时间', cell: (s) => <span className="num whitespace-nowrap">{formatDateTime(s.createdAt)}</span>, dataLabel: '时间' },
    { key: 'kind', header: '事由', cell: (s) => <Badge tone={s.kind === 'forward' ? 'lake' : 'neutral'}>{CS_SEND_KIND_LABELS[s.kind]}</Badge>, dataLabel: '事由' },
    {
      key: 'reviews',
      header: '差评',
      cell: (s) => (
        <span className="flex flex-wrap gap-1">
          {s.reviews.slice(0, 4).map((r) => (
            <button key={r.id} type="button" className="tap relative text-[13px] text-pine underline-offset-2 hover:underline" onClick={() => onOpen(r.id)}>
              #{r.id} {r.deptName}
            </button>
          ))}
          {s.reviews.length > 4 && <span className="text-[12.5px] text-ink-3">等 {s.reviews.length} 条</span>}
        </span>
      ),
      dataLabel: '差评',
    },
    {
      key: 'to',
      header: '发给 / 抄送',
      cell: (s) => (
        <span className="flex max-w-[26rem] flex-wrap gap-1">
          {s.recipients.map((r, i) => (
            <Badge key={`${r.role}-${r.staffId ?? r.deptKey}-${i}`} tone={r.staffId === null ? 'neutral' : r.readAt ? 'moss' : 'ember'}>
              {r.role === 'cc' ? '抄送' : '发给'} {r.name}
              {r.staffId === null ? '' : r.readAt ? ' · 已读' : ' · 未读'}
            </Badge>
          ))}
        </span>
      ),
      dataLabel: '发给 / 抄送',
    },
    {
      key: 'note',
      header: '备注 / 时限',
      cell: (s) => (
        <span className="text-[13px]">
          {s.note || '—'}
          {s.dueAt && <span className="block text-[12.5px] text-ink-3">时限 {formatDateTime(s.dueAt)}</span>}
        </span>
      ),
      dataLabel: '备注 / 时限',
    },
    { key: 'by', header: '经办人', cell: (s) => s.staffName, dataLabel: '经办人', className: 'whitespace-nowrap' },
  ];
  return (
    <div className="flex flex-col gap-3" data-testid="cs-sends">
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(s) => s.id}
        onPage
        loading={q.isPending}
        failed={!!q.error && !rows}
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
        empty="还没有抄送记录"
        caption="抄送记录"
        tableClassName="min-w-[900px]"
      />
      {q.hasNextPage && (
        <Button className="self-center" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          再取 50 条
        </Button>
      )}
    </div>
  );
}

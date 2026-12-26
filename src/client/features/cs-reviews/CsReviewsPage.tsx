// WCP 应用工作台 · 差评公示（docs/CS_REVIEWS.md；迁移 912、968）：四个页签——
//   · 公示栏：近一个月统计、部门差评前三、多维度筛选、批量闭环、转发抄送、导出 CSV 与打印；
//   · 实时评查：左边队列，中间详情与评查表单（按顺序走状态、多选责任人同步部门负责人、评查结论下方导入图片），右边处理记录；
//   · 抄送记录：每次登记、转发、评查更新发给了谁、看过没有；
//   · 设置：应用总开关（关闭后员工小程序与普通员工端隐藏/拦截）与权限边界说明。

import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Check, Download, Forward, ListChecks, Pencil, Plus, Printer, Search, ShieldCheck, X } from 'lucide-react';
import {
  CS_ALL_FROM,
  CS_MAX_IMAGES,
  CS_MAX_NOTE,
  CS_MAX_OWNER,
  CS_MAX_OWNERS,
  CS_MAX_PICK,
  CS_NEXT,
  CS_SEND_KIND_LABELS,
  CS_STATUS_LABELS,
  type CsBatchResult,
  type CsDepartment,
  type CsRankRange,
  type CsReviewDetail,
  type CsReviewRow,
  type CsReviewSettings,
  type CsSendLog,
  type CsSendPage,
  type CsStatus,
} from '@shared/cs-reviews';
import type { OaAttachment } from '@shared/oa';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { useLivePoll } from '../../lib/livePoll';
import { useBusinessToday } from '../../lib/revenue';
import { useCan } from '../../lib/session';
import { cn, downloadUrl, formatDateTime, relativeTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog, DialogActions } from '../../components/Overlay';
import { SubPane, useGoSubTab, type SubTab } from '../../components/SubNav';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, IconButton, Input, Notice, Options, Segmented, Select, Skeleton, Textarea } from '../../components/ui';
import { AdminPage } from '../admin/AdminShell';
import { CS_KEY, CsPendingPanel, listQuery, pickedQuery, useCsDepartments, useCsOp, useCsRefresh, useCsReviewSettings, useCsStaff, useCsStats, type CsFilter } from './csApi';
import { CsActivityFeed } from './csActivity';
import { EditReviewDialog, ForwardSheet, SubmitDialog } from './csDialogs';
import { CsDetailBody, CsFilterBar, CsImageUploader, CsTable, CsTimeline, defaultFilter, isRed, RecipientBadges, ReplyCell, StatusBadge, useCsDetail, useCsList } from './csParts';
import { CsPodium } from './csPodium';

const BASE = '/admin/cs-reviews';
const TABS: readonly SubTab[] = [
  { key: 'board', label: '公示栏' },
  { key: 'review', label: '实时评查' },
  { key: 'sends', label: '抄送记录' },
  { key: 'settings', label: '设置' },
];

export function CsReviewsPage() {
  const can = useCan();
  const today = useBusinessToday();
  const navigate = useNavigate();
  const depts = useCsDepartments();
  const settings = useCsReviewSettings(can('csReview.manage'));
  const refresh = useCsRefresh();
  const [adding, setAdding] = useState(false);
  const [params, setParams] = useSearchParams();
  const go = useGoSubTab(TABS, BASE);
  const reviewId = Number(params.get('review')) || null;

  // WCP 应用工作台卡片的「设置」按钮指向 /admin/cs-reviews?tab=settings，自动切到设置页签
  useEffect(() => {
    if (params.get('tab') === 'settings') {
      void navigate(`${BASE}/settings`, { replace: true });
    }
  }, [params, navigate]);

  const openReview = (id: number) => {
    go('review');
    setParams({ review: String(id) }, { replace: true });
  };
  const stats = useCsStats();
  const tabs = useMemo(() => TABS.map((t) => (t.key === 'review' ? { ...t, badge: stats.data?.open } : t)), [stats.data?.open]);
  useLivePoll(async () => void (await refresh()), [refresh], { intervalMs: 60_000 });

  return (
    <AdminPage
      section="csReviews"
      wide
      description="WCP 应用工作台 · 差评公示管理：登记差评多部门展开选人抄送 → 部门提交回复抄送回大客户部 → 大客户部填写对客回复一步闭环（支持闭环前后查看与修改）。"
      tabs={tabs}
      actions={
        <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} onClick={() => setAdding(true)} data-testid="cs-add">
          登记差评
        </Button>
      }
    >
      <div className="mb-4 flex flex-col gap-3">
        {settings.data && !settings.data.enabled && (
          <Notice tone="warning" title="差评公示应用当前已关闭" data-testid="cs-closed-banner">
            员工小程序工作台已隐藏「差评公示」入口且普通员工端已停用。如需恢复使用，请前往{' '}
            <button type="button" className="font-semibold text-pine underline" onClick={() => go('settings')}>
              设置页签
            </button>{' '}
            重新开启。
          </Notice>
        )}
        <CsPendingPanel />
      </div>
      <SubPane tab="board">
        <BoardTab today={today} depts={depts.data ?? []} onOpen={(r) => openReview(r.id)} />
      </SubPane>
      <SubPane tab="review" lazy>
        <ReviewTab today={today} depts={depts.data ?? []} selected={reviewId} onSelect={(id) => setParams(id ? { review: String(id) } : {}, { replace: true })} />
      </SubPane>
      <SubPane tab="sends" lazy>
        <SendsTab onOpen={openReview} />
      </SubPane>
      <SubPane tab="settings" lazy>
        <SettingsTab settings={settings.data} loading={settings.isPending} failed={!!settings.error && !settings.data} onRetry={() => void settings.refetch()} />
      </SubPane>
      <SubmitDialog open={adding} onClose={() => setAdding(false)} depts={depts.data ?? []} today={today} onSaved={openReview} />
    </AdminPage>
  );
}

// ───────────────────────── 公示栏 ─────────────────────────

function StatsStrip({ q }: { q: ReturnType<typeof useCsStats> }) {
  const s = q.data;
  if (q.error && !s) return <LoadFailed title="统计没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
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
        </>
      ) : (
        <p className="text-[13px] text-ink-3">正在取统计…</p>
      )}
    </Card>
  );
}

function BoardTab({ today, depts, onOpen }: { today: string; depts: CsDepartment[]; onOpen: (r: CsReviewRow) => void }) {
  const toast = useToast();
  const stats = useCsStats();
  const [filter, setFilter] = useState<CsFilter>(() => defaultFilter(today));
  const [barKey, setBarKey] = useState(0);
  const table = useRef<HTMLDivElement>(null);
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
  const [rankRange, setRankRange] = useState<CsRankRange>('month');
  const pickDept = (deptKey: string, dates: { from: string; to: string }) => {
    setFilter({ ...defaultFilter(today), ...dates, dept: deptKey });
    setBarKey((k) => k + 1);
    setPicked(new Set());
    table.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const print = (query: string) => {
    const w = window.open(`/print/cs-reviews?${query}&auto=1`, '_blank', 'popup,width=900,height=1000');
    if (!w) toast({ tone: 'error', title: '打印窗口被浏览器拦下了', body: '请在地址栏右侧允许本站弹出窗口，再点一次「打印公示单」' });
  };
  const tooMany = picked.size > CS_MAX_PICK;
  return (
    <div className="flex flex-col gap-4">
      <StatsStrip q={stats} />
      <CsPodium range={rankRange} onRange={setRankRange} onPick={pickDept} />
      <div ref={table} className="flex scroll-mt-4 flex-col gap-4">
        <CsFilterBar
          key={barKey}
          filter={filter}
          today={today}
          onChange={(f) => {
            setFilter(f);
            setPicked(new Set());
          }}
          depts={depts}
          extra={
            <div className="flex flex-wrap gap-2">
              <Button className="h-11" icon={<Download className="size-4" aria-hidden />} onClick={() => downloadUrl(`/api/cs-reviews/export.csv?${listQuery(filter)}`)} data-testid="cs-export">
                导出 CSV
              </Button>
              <Button className="h-11" icon={<Printer className="size-4" aria-hidden />} onClick={() => print(listQuery(filter))} data-testid="cs-print">
                打印公示单
              </Button>
            </div>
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
            <Button
              size="sm"
              icon={<Download className="size-4" aria-hidden />}
              disabled={tooMany}
              onClick={() => downloadUrl(`/api/cs-reviews/export.csv?${pickedQuery([...picked])}`)}
              data-testid="cs-batch-export"
            >
              导出这 {picked.size} 条
            </Button>
            <Button size="sm" icon={<Printer className="size-4" aria-hidden />} disabled={tooMany} onClick={() => print(pickedQuery([...picked]))} data-testid="cs-batch-print">
              打印这 {picked.size} 条
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
              取消选择
            </Button>
            {tooMany && <span className="text-[12.5px] text-ink-3">导出、打印勾选的一次最多 {CS_MAX_PICK} 条；多的请按筛选导出</span>}
          </div>
        )}
        <CsTable
          q={list}
          onOpen={onOpen}
          selected={picked}
          onSelect={select}
          actions={(r) => (
            <Button size="sm" variant="ghost" icon={<Forward className="size-4" aria-hidden />} onClick={() => setForwarding([r])} data-testid={`cs-row-forward-${r.id}`}>
              转发
            </Button>
          )}
        />
      </div>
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

/** 批量闭环（拍板 3A：所有未闭环差评均可一步闭环，已闭环的跳过） */
function BatchCloseDialog({ open, rows, onClose, onDone }: { open: boolean; rows: CsReviewRow[]; onClose: () => void; onDone: () => void }) {
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const key = useRef(uuid());
  const { busy, error, submit: run } = useSubmit((e) => (isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。页面上方会列出这一笔，原样重提核对。`));
  const can = rows.filter((r) => r.status !== 'closed');
  const alreadyClosed = rows.length - can.length;
  const submit = () =>
    run(async () => {
      const r = await send<CsBatchResult>('/api/cs-reviews/batch-close', { clientKey: key.current, ids: rows.map((x) => x.id) });
      key.current = uuid();
      toast({ tone: 'success', title: `已闭环 ${r.closed.length} 条${r.skipped.length ? `，跳过 ${r.skipped.length} 条` : ''}` });
      void refresh();
      onDone();
    });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`批量闭环 ${can.length} 条差评？`}
      description="对客回复记为「大客户部批量复核完成，已闭环」，责任人记为大客户部，并抄送各涉及部门负责人（闭环后大客户部仍可点开修改对客回复）"
      footer={
        <div className="flex w-full justify-end gap-3">
          <DialogActions onCancel={onClose} loading={busy} disabled={!can.length} onClick={() => void submit()} data-testid="cs-batch-close-confirm">
            闭环这 {can.length} 条
          </DialogActions>
        </div>
      }
    >
      <div className="flex flex-col gap-2 text-[13px]">
        {error && <Notice tone="error" title={error} />}
        {alreadyClosed > 0 && <p>有 {alreadyClosed} 条已经闭环，将自动跳过。</p>}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 大客户部审核 / 对客回复（含闭环前编辑与闭环后修改） ─────────────────────────

type QueueScope = 'open' | 'all';

function ReviewTab({ today, depts, selected, onSelect }: { today: string; depts: CsDepartment[]; selected: number | null; onSelect: (id: number | null) => void }) {
  const [scope, setScope] = useState<QueueScope>('open');
  const [editing, setEditing] = useState(false);
  const filter = useMemo(() => defaultFilter(today, { from: CS_ALL_FROM, status: scope }), [today, scope]);
  const list = useCsList(filter);
  const rows = list.data?.pages.flatMap((p) => p.items);
  const current = selected ?? rows?.[0]?.id ?? null;
  const detail = useCsDetail(current);
  const goNext = () => {
    if (!rows?.length) return;
    const i = rows.findIndex((r) => r.id === current);
    const next = i < 0 ? rows[0] : (rows[i + 1] ?? rows[i - 1]);
    onSelect(next ? next.id : null);
  };
  const queueLabel = scope === 'open' ? '没闭环的差评' : '全部差评';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <section className="flex w-full flex-col gap-2 lg:w-[clamp(240px,24vw,320px)]" aria-label={queueLabel} data-testid="cs-queue">
          <div className="flex flex-wrap items-center gap-2">
            <Segmented<QueueScope>
              ariaLabel="队列里看哪些差评"
              size="sm"
              value={scope}
              onChange={setScope}
              options={[
                { value: 'open', label: '没闭环' },
                { value: 'all', label: '全部' },
              ]}
            />
            <span className="num ml-auto text-[12.5px] text-ink-3">{rows ? `${rows.length}${list.hasNextPage ? '+' : ''} 条` : ''}</span>
          </div>
          {list.error && !rows ? (
            <LoadFailed title="队列没取回来" onRetry={() => void list.refetch()} retrying={list.isFetching} />
          ) : !rows ? (
            <p className="text-[13px] text-ink-3">正在取…</p>
          ) : rows.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line p-4 text-[13px] text-ink-3">{scope === 'open' ? '没闭环的差评都处理完了' : '还没有差评'}</p>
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
                    <span className="text-[12px] text-ink-3">
                      <time dateTime={r.createdAt} title={formatDateTime(r.createdAt)}>
                        {relativeTime(r.createdAt)}登记
                      </time>
                      {r.note && ' · 已有对客回复'}
                    </span>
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
            <p className="text-[13px] text-ink-3">左边选一条差评开始审核处理</p>
          ) : detail.error && !detail.data ? (
            <LoadFailed title="差评没取回来" onRetry={() => void detail.refetch()} retrying={detail.isFetching} />
          ) : !detail.data ? (
            <p className="text-[13px] text-ink-3">正在取…</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-ink-3">差评 #{detail.data.id}</span>
                {detail.data.status !== 'closed' && (
                  <Button size="sm" variant="secondary" icon={<Pencil className="size-3.5" aria-hidden />} onClick={() => setEditing(true)} data-testid="cs-edit-open">
                    修改差评信息
                  </Button>
                )}
              </div>
              <CsDetailBody detail={detail.data} />
              <ReviewForm key={`${detail.data.id}-${detail.data.version}`} detail={detail.data} onNext={(rows?.length ?? 0) > 1 ? goNext : undefined} />
              {editing && detail.data.status !== 'closed' && (
                <EditReviewDialog
                  key={`edit-${detail.data.id}-${detail.data.version}`}
                  open={editing}
                  detail={detail.data}
                  depts={depts}
                  today={today}
                  onClose={() => setEditing(false)}
                  onSaved={() => void detail.refetch()}
                />
              )}
            </>
          )}
        </Card>
        <section className="w-full lg:w-[clamp(240px,24vw,340px)]" aria-label="处理记录">
          <p className="mb-2 text-[13px] font-semibold text-ink-2">处理记录</p>
          {detail.data ? <CsTimeline detail={detail.data} /> : <p className="text-[13px] text-ink-3">—</p>}
        </section>
      </div>
      <CsActivityFeed onOpen={(id) => onSelect(id)} />
    </div>
  );
}

/** 第 3 步大客户部审核：填写「对客回复」保存并抄送负责人即可一步闭环；已闭环后仍可查看并修改最后一步「对客回复」 */
function ReviewForm({ detail, onNext }: { detail: CsReviewDetail; onNext?: () => void }) {
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const staff = useCsStaff(true);
  const key = useRef(uuid());
  const isClosed = detail.status === 'closed';
  const options: CsStatus[] = isClosed ? ['closed'] : [detail.status, ...CS_NEXT[detail.status]];
  const [status, setStatus] = useState<CsStatus>('closed');
  const [note, setNote] = useState(detail.note);
  const [ownerStaffIds, setOwnerStaffIds] = useState<number[]>(detail.ownerStaffIds ?? []);
  const [ownerText, setOwnerText] = useState(detail.ownerStaffIds?.length ? '' : detail.ownerName);
  const [ownerSearch, setOwnerSearch] = useState('');
  const [images, setImages] = useState<OaAttachment[]>([]);
  const [notifyHeads, setNotifyHeads] = useState(true);
  const [uploading, setUploading] = useState(false);
  const { busy, error, setError, submit: run } = useSubmit((e) => (isRejected(e) ? errorMessage(e) : `没收到结果：${errorMessage(e)}。页面上方会列出这一笔，原样重提核对。`));
  const [busyMode, setBusyMode] = useState<'primary' | 'close' | 'next'>('primary');

  const involvedDeptKeys = useMemo(() => new Set((detail.departments.length ? detail.departments.map((d) => d.key) : [detail.deptKey]).filter(Boolean)), [detail.departments, detail.deptKey]);
  const staffList = useMemo(() => staff.data ?? [], [staff.data]);
  const staffById = useMemo(() => new Map(staffList.map((s) => [s.id, s])), [staffList]);

  const latestReply = useMemo(() => [...detail.events].reverse().find((e) => e.kind === 'reply') ?? null, [detail.events]);

  const filteredStaff = useMemo(() => {
    const q = ownerSearch.trim().toLowerCase();
    const list = q ? staffList.filter((s) => s.name.toLowerCase().includes(q) || s.deptName.toLowerCase().includes(q)) : staffList;
    const deptPeople = list.filter((s) => s.deptKey && involvedDeptKeys.has(s.deptKey));
    const otherPeople = list.filter((s) => !s.deptKey || !involvedDeptKeys.has(s.deptKey));
    return { deptPeople, otherPeople };
  }, [staffList, ownerSearch, involvedDeptKeys]);

  const toggleOwner = (id: number) => {
    setOwnerStaffIds((old) => {
      if (old.includes(id)) return old.filter((x) => x !== id);
      if (old.length >= CS_MAX_OWNERS) return old;
      return [...old, id];
    });
  };

  const selectedNames = ownerStaffIds
    .map((id) => staffById.get(id)?.name ?? `#${id}`)
    .join('、')
    .slice(0, CS_MAX_OWNER);

  const submit = async (opts: { targetStatus?: CsStatus; next?: boolean; mode: 'primary' | 'close' | 'next' }) => {
    const finalStatus = isClosed ? 'closed' : (opts.targetStatus ?? status);
    if (finalStatus !== 'pending' && !note.trim()) return setError('请填写对客回复');
    setBusyMode(opts.mode);
    await run(async () => {
      await send(`/api/cs-reviews/${detail.id}/review`, {
        clientKey: key.current,
        version: detail.version,
        status: finalStatus,
        note: note.trim(),
        ownerName: ownerStaffIds.length ? selectedNames : ownerText.trim(),
        ownerStaffIds,
        imageIds: images.map((i) => i.id),
        notifyHeads,
      });
      key.current = uuid();
      setImages([]);
      const headNames = detail.heads
        .filter((h) => h.head)
        .map((h) => `${h.deptName} ${h.head!.name}`)
        .join('、');
      if (isClosed) {
        toast({
          tone: 'success',
          title: notifyHeads && headNames ? `已修改对客回复，已同步抄送 ${headNames}` : '已保存对客回复修改',
        });
      } else if (finalStatus === 'closed') {
        toast({
          tone: 'success',
          title: notifyHeads && headNames ? `已闭环，已抄送 ${headNames}` : '已保存对客回复并闭环',
        });
      } else {
        toast({
          tone: 'success',
          title: notifyHeads && headNames ? `已保存，已同步通知 ${headNames}` : '已保存处理进展',
        });
      }
      void refresh();
      if (opts.next) onNext?.();
    });
  };

  const renderStaffCheckbox = (s: (typeof staffList)[number]) => {
    const on = ownerStaffIds.includes(s.id);
    return (
      <button
        key={s.id}
        type="button"
        role="checkbox"
        aria-checked={on}
        onClick={() => toggleOwner(s.id)}
        data-testid={`cs-owner-opt-${s.id}`}
        className={cn(
          'tap relative flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
          on ? 'border-pine bg-pine-soft text-ink' : 'border-line bg-card text-ink-2 hover:border-ink-4',
        )}
      >
        <span aria-hidden className={cn('inline-flex size-3.5 shrink-0 items-center justify-center rounded border', on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-paper')}>
          {on && <Check className="size-2.5" />}
        </span>
        <span className="truncate font-medium">{s.name}</span>
        {s.isHead && (
          <Badge tone="pine" className="shrink-0 px-1 py-0 text-[12px]">
            负责人
          </Badge>
        )}
        {s.deptName && <span className="ml-auto shrink-0 text-[12px] text-ink-3">{s.deptName}</span>}
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-4 border-t border-line pt-4" data-testid="cs-review-form">
      {isClosed ? (
        <Notice tone="success" title="这条差评已闭环 · 管理端可继续查看与修改「对客回复」" data-testid="cs-closed-editable-banner">
          原始差评事实与历史部门回复保持只读留痕；下方可直接修改最后一步「对客回复」、责任人与附图并记录修改流水。
        </Notice>
      ) : (
        detail.replyToCheck && (
          <Notice tone="info" title={`${detail.deptName}已提交部门回复，待大客户部审核`}>
            {latestReply ? (
              <div className="space-y-1">
                <p>
                  最新部门回复（{latestReply.staffName}）：{latestReply.note}
                </p>
                {latestReply.ownerName && (
                  <p className="text-[12.5px]">
                    部门勾选涉及员工：<strong>{latestReply.ownerName}</strong>
                    {latestReply.ownerStaffIds.length > 0 && (
                      <button
                        type="button"
                        className="ml-2 font-semibold text-pine underline"
                        onClick={() => setOwnerStaffIds((old) => [...new Set([...old, ...latestReply.ownerStaffIds])].slice(0, CS_MAX_OWNERS))}
                      >
                        一键带入责任人
                      </button>
                    )}
                  </p>
                )}
              </div>
            ) : (
              '看右边处理记录里的「部门回复」，审核后填写对客回复保存即可一步闭环。'
            )}
          </Notice>
        )
      )}

      {!isClosed && (
        <Field label="处理状态" htmlFor="cs-status-next" hint="填好「对客回复」后可直接一步闭环，也可先暂存为已核实 / 整改中">
          <Select id="cs-status-next" fullWidth={false} className="w-44" value={status} onChange={(e) => setStatus(e.target.value as CsStatus)}>
            <Options of={options} label={(s) => (s === detail.status ? `${CS_STATUS_LABELS[s]}（不改）` : CS_STATUS_LABELS[s])} />
          </Select>
        </Field>
      )}

      <Field label={`责任人（可多选，已选 ${ownerStaffIds.length} 位）`} hint="可多选关联责任人，保存并抄送时通过站内消息同步回执">
        <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-paper-2/50 p-3" data-testid="cs-owner-picker">
          {ownerStaffIds.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {ownerStaffIds.map((id) => {
                const s = staffById.get(id);
                const label = s ? `${s.name}${s.deptName ? `（${s.deptName}）` : ''}` : `#${id}`;
                return (
                  <span key={id} className="inline-flex items-center gap-1 rounded-full bg-pine-soft py-0.5 pr-1 pl-2.5 text-[12.5px] font-medium text-pine">
                    {label}
                    <IconButton label={`移除责任人 ${label}`} className="size-5" onClick={() => toggleOwner(id)}>
                      <X className="size-3" aria-hidden />
                    </IconButton>
                  </span>
                );
              })}
            </div>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-4" aria-hidden />
            <Input
              className="h-9 pl-8 text-[13px]"
              value={ownerSearch}
              onChange={(e) => setOwnerSearch(e.target.value)}
              placeholder="搜索姓名或部门，勾选一位或多位责任人"
              data-testid="cs-owner-search"
            />
          </div>
          {staff.isPending ? (
            <p className="text-[12.5px] text-ink-3">正在加载员工名单…</p>
          ) : (
            <div className="scroll-thin flex max-h-44 flex-col gap-2.5 overflow-y-auto pr-1">
              {filteredStaff.deptPeople.length > 0 && (
                <div>
                  <p className="mb-1 text-[12px] font-semibold text-pine">涉及部门员工（优先）</p>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">{filteredStaff.deptPeople.map(renderStaffCheckbox)}</div>
                </div>
              )}
              {filteredStaff.otherPeople.length > 0 && (
                <div>
                  <p className="mb-1 text-[12px] font-semibold text-ink-3">其他部门员工</p>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">{filteredStaff.otherPeople.map(renderStaffCheckbox)}</div>
                </div>
              )}
              {filteredStaff.deptPeople.length === 0 && filteredStaff.otherPeople.length === 0 && <p className="text-[12.5px] text-ink-3">没有匹配的在职员工</p>}
            </div>
          )}
          {ownerStaffIds.length === 0 && (
            <Input
              id="cs-owner"
              className="h-9 text-[13px]"
              value={ownerText}
              maxLength={CS_MAX_OWNER}
              onChange={(e) => setOwnerText(e.target.value)}
              placeholder="未勾选具体员工时，也可手填责任人说明（例：当班厨师）"
            />
          )}
        </div>
      </Field>

      <Field label="对客回复" htmlFor="cs-note" error={error}>
        <Textarea id="cs-note" value={note} maxLength={CS_MAX_NOTE} onChange={(e) => setNote(e.target.value)} className="min-h-24" placeholder="填写最终对客回复话术与处理结果" />
      </Field>

      <CsImageUploader
        images={images}
        onChange={setImages}
        uploading={uploading}
        onUploadingChange={setUploading}
        onError={setError}
        filePrefix={`对客回复-${detail.id}`}
        label={`对客回复图片（选填，最多 ${CS_MAX_IMAGES} 张）`}
        buttonText="导入图片"
        testId="cs-review-images"
        inputTestId="cs-review-images-input"
      />

      <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-ink-2">
        <input type="checkbox" className="size-4 accent-pine" checked={notifyHeads} onChange={(e) => setNotifyHeads(e.target.checked)} data-testid="cs-notify-heads" />
        <span>同步抄送涉及部门负责人（站内消息回执，不触发占屏弹窗）</span>
      </label>

      <div className="flex flex-wrap justify-end gap-3">
        {isClosed ? (
          <Button
            variant="primary"
            loading={busy && busyMode === 'primary'}
            disabled={busy || uploading}
            onClick={() => void submit({ targetStatus: 'closed', mode: 'primary' })}
            data-testid="cs-review-submit"
          >
            保存对客回复修改
          </Button>
        ) : (
          <>
            {onNext && (
              <Button loading={busy && busyMode === 'next'} disabled={busy || uploading} onClick={() => void submit({ next: true, mode: 'next' })} data-testid="cs-review-submit-next">
                保存并下一条
              </Button>
            )}
            {status !== 'closed' && (
              <Button loading={busy && busyMode === 'primary'} disabled={busy || uploading} onClick={() => void submit({ targetStatus: status, mode: 'primary' })} data-testid="cs-review-save-draft">
                保存当前状态
              </Button>
            )}
            <Button
              variant="primary"
              loading={busy && busyMode === 'close'}
              disabled={busy || uploading}
              onClick={() => void submit({ targetStatus: 'closed', mode: 'close' })}
              data-testid="cs-review-submit"
            >
              {notifyHeads ? '保存并抄送负责人闭环' : '保存对客回复并闭环'}
            </Button>
          </>
        )}
      </div>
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
      cell: (s) => <RecipientBadges recipients={s.recipients} className="max-w-[26rem]" />,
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

// ───────────────────────── 应用设置（开关 + 权限边界） ─────────────────────────

function SettingsTab({ settings, loading, failed, onRetry }: { settings: CsReviewSettings | undefined; loading: boolean; failed: boolean; onRetry: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const { busy, submit } = useSubmit((e) => toast({ tone: 'error', title: '保存失败', body: errorMessage(e) }));

  if (loading && !settings) return <Skeleton className="h-56" />;
  if (failed || !settings) return <LoadFailed title="应用设置没取回来" onRetry={onRetry} />;

  const toggle = () =>
    submit(async () => {
      const next = await api.put<CsReviewSettings>('/api/admin/cs-reviews/settings', { enabled: !settings.enabled });
      qc.setQueryData([...CS_KEY, 'settings'], next);
      await qc.invalidateQueries({ queryKey: CS_KEY });
      toast({ tone: 'success', title: next.enabled ? '已开启「差评公示」应用' : '已关闭「差评公示」应用（员工端已停用）' });
    });

  return (
    <div className="flex flex-col gap-4" data-testid="cs-settings-tab">
      <Card className="flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="text-[16px] font-bold text-ink">应用总开关</h2>
              <Badge tone={settings.enabled ? 'moss' : 'clay'} data-testid="cs-settings-state">
                {settings.enabled ? '已开启' : '已关闭'}
              </Badge>
            </div>
            <p className="text-[13px] text-ink-3">
              开启后，全店员工可在汤崎 WCP 员工小程序「工作台 → 差评公示」查看公示与实时动态，涉及部门负责人可实时收到推送并回复整改；
              关闭后，员工小程序入口自动隐藏且普通员工端接口停用（历史差评与流水完整保留，WCP 后台仍可随时重新开启）。
            </p>
          </div>
          <Button variant={settings.enabled ? 'secondary' : 'primary'} loading={busy} onClick={() => void toggle()} data-testid="cs-settings-toggle">
            {settings.enabled ? '关闭差评公示' : '开启差评公示'}
          </Button>
        </div>
      </Card>

      <Card className="flex flex-col gap-3 p-5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-5 text-pine" aria-hidden />
          <h2 className="text-[16px] font-bold text-ink">权限边界规则</h2>
        </div>
        <dl className="grid grid-cols-1 gap-2.5 text-[13px] sm:grid-cols-[180px_1fr]">
          <dt className="font-semibold text-ink-2">WCP 后台管理权限（csReview.manage）</dt>
          <dd className="text-ink-2">
            默认收敛为：<strong>店主（总裁）、店总、总经办、大客户部负责人、大客户部员工</strong>
            （技术支持部随超级管理员权限）。可登记多部门差评并展开勾选部门员工、未闭环编辑差评、审核填写对客回复一步闭环、闭环后查看并修改对客回复、转发抄送、批量闭环、导出与开关本应用。
          </dd>
          <dt className="font-semibold text-ink-2">部门回复权限</dt>
          <dd className="text-ink-2">
            涉及部门的现任 WCP 负责人（必选）及登记时展开勾选的该部门其余员工均享有部门回复权限；同部门任意 1 位有权人员提交部门回复即记该部门已回复，并自动抄送回大客户部审核。
          </dd>
          <dt className="font-semibold text-ink-2">全店公示只读范围</dt>
          <dd className="text-ink-2">在职员工账号均可在员工小程序查看公示栏、改进关注榜与实时动态；点餐平板、包房终端、他店查询、设计师等专用账号禁止访问。</dd>
        </dl>
        {(can('settings.manage') || can('positions.manage')) && (
          <div className="pt-1">
            <Link to="/admin/permissions" className="text-[13px] font-semibold text-pine hover:underline">
              前往「WCP → 岗位权限」微调各岗位权限 →
            </Link>
          </div>
        )}
      </Card>
    </div>
  );
}

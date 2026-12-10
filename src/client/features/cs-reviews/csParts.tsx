// 差评评查与差评公示共用的部件：筛选条、差评表（超时标红）、差评详情抽屉（流水、抄送、看过、部门回复）。

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCheck, Clock3, Search } from 'lucide-react';
import { shiftDate } from '@shared/labels';
import { CS_EVENT_KIND_LABELS, CS_MAX_NOTE, CS_STATUS_LABELS, CS_STATUSES, type CsDepartment, type CsReviewDetail, type CsReviewPage, type CsReviewRow, type CsStatus } from '@shared/cs-reviews';
import { api, errorMessage } from '../../lib/api';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Sheet } from '../../components/Overlay';
import { Badge, Button, Field, Input, Notice, Select, Textarea } from '../../components/ui';
import { CS_KEY, listQuery, useCsOp, useCsRefresh, type CsFilter } from './csApi';

export const STATUS_TONES: Record<CsStatus, 'ember' | 'lake' | 'yuzu' | 'moss'> = { pending: 'ember', checking: 'lake', rectifying: 'yuzu', closed: 'moss' };

export function StatusBadge({ status }: { status: CsStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{CS_STATUS_LABELS[status]}</Badge>;
}

/** 负责人抄送：抄给了谁、看过没有 */
export function CcCell({ row }: { row: CsReviewRow }) {
  const cc = row.headCc;
  if (!cc) return <span className="text-ink-4">—</span>;
  if (!cc.hasHead) return <Badge tone="neutral">没有负责人</Badge>;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="text-[13px]">{cc.name}</span>
      {cc.readAt ? (
        <Badge tone="moss" icon={<CheckCheck className="size-3" aria-hidden />}>
          已读
        </Badge>
      ) : (
        <Badge tone="ember">未读</Badge>
      )}
    </span>
  );
}

/** 这一行要不要标红（KF9）：没闭环超过 48 小时，或过了转发时限还没回复 */
export const isRed = (r: CsReviewRow) => r.overdue || r.replyOverdue;

/** 部门回复的状态（公示栏一列） */
export function ReplyCell({ row }: { row: CsReviewRow }) {
  if (row.replyOverdue)
    return (
      <Badge tone="clay" icon={<AlertTriangle className="size-3" aria-hidden />}>
        超时未回复
      </Badge>
    );
  if (row.replyToCheck) return <Badge tone="lake">待客服复核</Badge>;
  if (row.needsReply) return <Badge tone="ember">待回复</Badge>;
  if (row.lastReplyAt) return <Badge tone="moss">已回复</Badge>;
  return <span className="text-ink-4">—</span>;
}

export function defaultFilter(today: string, over: Partial<CsFilter> = {}): CsFilter {
  return { from: shiftDate(today, -29), to: today, dept: '', status: 'all', q: '', ...over };
}

/** 筛选条：日期、部门、状态、关键词 */
export function CsFilterBar({ filter, onChange, depts, hideDept, extra }: { filter: CsFilter; onChange: (f: CsFilter) => void; depts: CsDepartment[]; hideDept?: boolean; extra?: ReactNode }) {
  const [q, setQ] = useState(filter.q);
  const set = (p: Partial<CsFilter>) => onChange({ ...filter, ...p });
  // 关键词边打边查，停 300ms 再取
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <div className="flex flex-wrap items-end gap-3" data-testid="cs-filter">
      <Field label="从" htmlFor="cs-from">
        <Input id="cs-from" type="date" fullWidth={false} className="w-40" value={filter.from} max={filter.to} onChange={(e) => set({ from: e.target.value })} />
      </Field>
      <Field label="到" htmlFor="cs-to">
        <Input id="cs-to" type="date" fullWidth={false} className="w-40" value={filter.to} min={filter.from} onChange={(e) => set({ to: e.target.value })} />
      </Field>
      {!hideDept && (
        <Field label="部门" htmlFor="cs-dept">
          <Select id="cs-dept" fullWidth={false} className="h-11 w-36" value={filter.dept} onChange={(e) => set({ dept: e.target.value })}>
            <option value="">全部部门</option>
            {depts.map((d) => (
              <option key={d.key} value={d.key}>
                {d.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="状态" htmlFor="cs-status">
        <Select id="cs-status" fullWidth={false} className="h-11 w-32" value={filter.status} onChange={(e) => set({ status: e.target.value as CsFilter['status'] })}>
          <option value="all">全部</option>
          <option value="open">没闭环的</option>
          {CS_STATUSES.map((s) => (
            <option key={s} value={s}>
              {CS_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="关键词" htmlFor="cs-q" className="min-w-0 flex-1 basis-48">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
          <Input
            id="cs-q"
            className="pl-9"
            value={q}
            placeholder="差评内容、总结"
            onChange={(e) => {
              const v = e.target.value;
              setQ(v);
              if (timer.current) clearTimeout(timer.current);
              timer.current = setTimeout(() => set({ q: v }), 300);
            }}
          />
        </div>
      </Field>
      {extra}
    </div>
  );
}

/** 按筛选翻页取差评（每页 50 条，「再取 50 条」接着取） */
export function useCsList(filter: CsFilter, enabled = true) {
  return useInfiniteQuery({
    queryKey: [...CS_KEY, 'list', filter],
    queryFn: ({ pageParam }) => api.get<CsReviewPage>(`/api/cs-reviews?${listQuery(filter, pageParam ? { before: pageParam } : {})}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: enabled && !!filter.from && !!filter.to && filter.from <= filter.to,
  });
}

/** 差评表：超时的整行标红；selectable 时最前面一列勾选 */
export function CsTable({
  q,
  onOpen,
  selected,
  onSelect,
  empty = '这个范围里没有差评',
  testId = 'cs-table',
}: {
  q: ReturnType<typeof useCsList>;
  onOpen: (row: CsReviewRow) => void;
  selected?: Set<number>;
  onSelect?: (ids: number[], on: boolean) => void;
  empty?: string;
  testId?: string;
}) {
  const rows = q.data?.pages.flatMap((p) => p.items);
  const allOn = !!rows?.length && !!selected && rows.every((r) => selected.has(r.id));
  const columns: DataColumn<CsReviewRow>[] = [
    ...(selected && onSelect
      ? [
          {
            key: 'pick',
            header: (
              <input
                type="checkbox"
                aria-label="全选这一页"
                className="size-4"
                checked={allOn}
                onChange={(e) =>
                  rows &&
                  onSelect(
                    rows.map((r) => r.id),
                    e.target.checked,
                  )
                }
              />
            ),
            cell: (r: CsReviewRow) => <input type="checkbox" aria-label={`选中差评 #${r.id}`} className="size-4" checked={selected.has(r.id)} onChange={(e) => onSelect([r.id], e.target.checked)} />,
            className: 'w-10',
          },
        ]
      : []),
    { key: 'date', header: '日期', cell: (r) => <span className="num whitespace-nowrap">{r.occurredOn}</span>, dataLabel: '日期' },
    { key: 'dept', header: '部门', cell: (r) => <span className="whitespace-nowrap">{r.deptName}</span>, dataLabel: '部门' },
    {
      key: 'content',
      header: '差评内容',
      cell: (r) => (
        <div className="max-w-[28rem] min-w-[14rem]">
          <p className="line-clamp-2 [overflow-wrap:anywhere]">{r.content}</p>
          {r.summary && <p className="mt-0.5 line-clamp-1 text-[12.5px] text-ink-3">总结：{r.summary}</p>}
        </div>
      ),
      dataLabel: '差评内容',
    },
    {
      key: 'status',
      header: '状态',
      cell: (r) => (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <StatusBadge status={r.status} />
          {r.overdue && (
            <Badge tone="clay" icon={<Clock3 className="size-3" aria-hidden />}>
              超 48 小时
            </Badge>
          )}
        </span>
      ),
      dataLabel: '状态',
    },
    { key: 'cc', header: '负责人抄送', cell: (r) => <CcCell row={r} />, dataLabel: '负责人抄送' },
    { key: 'reply', header: '部门回复', cell: (r) => <ReplyCell row={r} />, dataLabel: '部门回复' },
    { key: 'owner', header: '责任人', cell: (r) => r.ownerName || <span className="text-ink-4">—</span>, dataLabel: '责任人', className: 'whitespace-nowrap' },
  ];
  return (
    <div className="flex flex-col gap-3">
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        onPage
        loading={q.isPending && q.fetchStatus !== 'idle'}
        failed={!!q.error && !rows}
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
        onRowClick={onOpen}
        rowLabel={(r) => `打开差评 #${r.id}：${r.deptName}，${CS_STATUS_LABELS[r.status]}`}
        rowClassName={(r) => (isRed(r) ? 'bg-clay-soft/60' : undefined)}
        rowTestId={(r) => `cs-row-${r.id}`}
        empty={empty}
        caption="差评列表"
        testId={testId}
        tableClassName="min-w-[960px]"
      />
      {q.hasNextPage && (
        <Button className="self-center" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          再取 50 条
        </Button>
      )}
    </div>
  );
}

/** 差评的图片 */
export function CsImageRow({ images }: { images: CsReviewDetail['images'] }) {
  if (!images.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {images.map((img) => (
        <a key={img.id} href={img.url} target="_blank" rel="noreferrer" className="tap relative block size-20 overflow-hidden rounded-md border border-line">
          <img src={img.thumbUrl ?? img.url} alt={`差评图片 ${img.id}`} className="size-full object-cover" width={80} height={80} />
        </a>
      ))}
    </div>
  );
}

/** 处理流水：只追加，每一步发给了谁、看过没有 */
export function CsTimeline({ detail }: { detail: CsReviewDetail }) {
  return (
    <ol className="flex flex-col gap-3" data-testid="cs-timeline">
      {[...detail.events].reverse().map((e) => (
        <li key={e.id} className="border-l-2 border-line pl-3">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
            <span className="font-semibold text-ink-2">{CS_EVENT_KIND_LABELS[e.kind]}</span>
            {e.status && <StatusBadge status={e.status} />}
            <span>{e.staffName}</span>
            <span className="num">{formatDateTime(e.createdAt)}</span>
          </div>
          {e.note && <p className="mt-1 text-[13px] [overflow-wrap:anywhere] whitespace-pre-wrap">{e.note}</p>}
          {(e.ownerName || e.planDate) && (
            <p className="mt-0.5 text-[12.5px] text-ink-3">
              {e.ownerName && `责任人：${e.ownerName}`}
              {e.ownerName && e.planDate && ' · '}
              {e.planDate && `预计完成：${e.planDate}`}
            </p>
          )}
          {e.recipients.length > 0 && (
            <p className="mt-1 flex flex-wrap gap-1.5 text-[12px]">
              {e.recipients.map((r, i) => (
                <Badge key={`${r.role}-${r.staffId ?? r.deptKey}-${i}`} tone={r.staffId === null ? 'neutral' : r.readAt ? 'moss' : 'ember'}>
                  {r.role === 'cc' ? '抄送' : '发给'} {r.name}
                  {r.staffId === null ? '' : r.readAt ? ' · 已读' : ' · 未读'}
                </Badge>
              ))}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

/** 详情取数：打开就算看过（KF10：只改发给我的那几条） */
export function useCsDetail(id: number | null) {
  const refresh = useCsRefresh();
  // 先标看过、再取详情：取回来的抄送就是「已读」（标看过失败不拦着看）
  const [ready, setReady] = useState<number | null>(null);
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (id === null || seen.current === id) return;
    seen.current = id;
    void api
      .post<{ marked: number }>(`/api/cs-reviews/${id}/seen`, {})
      .then(
        (r) => r.marked > 0 && void refresh(),
        () => undefined,
      )
      .finally(() => setReady(id));
  }, [id, refresh]);
  return useQuery({ queryKey: [...CS_KEY, 'detail', id], queryFn: () => api.get<CsReviewDetail>(`/api/cs-reviews/${id}`), enabled: id !== null && ready === id });
}

/** 部门负责人回复整改（KF5：只有负责人能回复） */
export function ReplyForm({ detail, onDone }: { detail: CsReviewDetail; onDone: () => void }) {
  const send = useCsOp();
  const refresh = useCsRefresh();
  const [note, setNote] = useState('');
  const [planDate, setPlanDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(uuid());
  const submit = async () => {
    if (!note.trim()) return setError('请填写整改措施');
    setBusy(true);
    setError(null);
    try {
      await send(`/api/cs-reviews/${detail.id}/reply`, { clientKey: key.current, note: note.trim(), planDate: planDate || null });
      key.current = uuid();
      setNote('');
      setPlanDate('');
      void refresh();
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-4" data-testid="cs-reply-form">
      <p className="text-[14px] font-semibold">回复整改（{detail.deptName}负责人）</p>
      <Field label="整改措施" htmlFor="cs-reply-note" error={error} hint="回复会回到客服部，由客服部复核">
        <Textarea id="cs-reply-note" value={note} maxLength={CS_MAX_NOTE} onChange={(e) => setNote(e.target.value)} placeholder="例：当班厨师已培训，出菜前统一检查" />
      </Field>
      <Field label="预计完成日期（可不填）" htmlFor="cs-reply-plan">
        <Input id="cs-reply-plan" type="date" fullWidth={false} className="w-44" value={planDate} onChange={(e) => setPlanDate(e.target.value)} />
      </Field>
      <Button variant="primary" className="self-end" loading={busy} onClick={() => void submit()} data-testid="cs-reply-submit">
        提交整改回复
      </Button>
    </div>
  );
}

/** 差评详情的主体（抽屉、评查页的中栏共用） */
export function CsDetailBody({ detail }: { detail: CsReviewDetail }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={detail.status} />
        <span className="text-[13px] text-ink-2">{detail.deptName}</span>
        <span className="num text-[13px] text-ink-3">{detail.occurredOn}</span>
        {detail.overdue && <Badge tone="clay">没闭环超过 48 小时</Badge>}
        {detail.replyOverdue && <Badge tone="clay">过了反馈时限还没回复</Badge>}
      </div>
      <p className="text-[15px] [overflow-wrap:anywhere] whitespace-pre-wrap">{detail.content}</p>
      {detail.summary && <p className="text-[13px] text-ink-2">总结：{detail.summary}</p>}
      <CsImageRow images={detail.images} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
        <dt className="text-ink-3">评查结论</dt>
        <dd className="[overflow-wrap:anywhere]">{detail.note || '—'}</dd>
        <dt className="text-ink-3">责任人</dt>
        <dd>{detail.ownerName || '—'}</dd>
        <dt className="text-ink-3">部门负责人</dt>
        <dd>{detail.head?.name ?? '没有负责人（请人事在组织架构里指定）'}</dd>
        {detail.replyDueAt && (
          <>
            <dt className="text-ink-3">反馈时限</dt>
            <dd className={cn('num', detail.replyOverdue && 'font-semibold text-clay')}>{formatDateTime(detail.replyDueAt)}</dd>
          </>
        )}
        <dt className="text-ink-3">登记</dt>
        <dd>
          {detail.createdByName} · <span className="num">{formatDateTime(detail.createdAt)}</span>
        </dd>
      </dl>
    </div>
  );
}

/** 差评详情抽屉：公示栏点一行打开；负责人在这里回复 */
export function CsDetailSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const q = useCsDetail(id);
  const d = q.data;
  return (
    <Sheet open={id !== null} onClose={onClose} label="差评详情" width="w-[min(520px,100vw)]">
      <div className="flex h-full min-h-0 flex-col">
        <div className="border-b border-line px-5 py-4">
          <h2 className="text-[18px] font-semibold">差评 #{id}</h2>
        </div>
        <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 py-4" data-testid="cs-detail">
          {q.error && !d ? (
            <LoadFailed title="差评没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
          ) : !d ? (
            <p className="text-[13px] text-ink-3">正在取…</p>
          ) : (
            <>
              <CsDetailBody detail={d} />
              {d.canReply ? (
                <ReplyForm detail={d} onDone={() => void q.refetch()} />
              ) : (
                d.status !== 'closed' &&
                d.head && (
                  <Notice tone="info" title="整改回复">
                    由{d.deptName}负责人 {d.head.name} 回复，回复后回到客服部复核。
                  </Notice>
                )
              )}
              <div>
                <p className="mb-2 text-[14px] font-semibold">处理记录</p>
                <CsTimeline detail={d} />
              </div>
            </>
          )}
        </div>
      </div>
    </Sheet>
  );
}

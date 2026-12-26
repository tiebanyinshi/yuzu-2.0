// 差评评查与差评公示共用的部件：筛选条、差评表（超时标红）、图片上传器、差评详情抽屉（流水、多部门抄送、看过、部门回复）。

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, CheckCheck, Clock3, ImagePlus, Search, Trash2, X } from 'lucide-react';
import {
  CS_EVENT_KIND_LABELS,
  CS_MAX_IMAGES,
  CS_MAX_NOTE,
  CS_MAX_OWNERS,
  CS_RANGE_LABELS,
  CS_STATUS_LABELS,
  CS_STATUSES,
  csHeadNote,
  csRangeDates,
  csRangeOf,
  type CsDepartment,
  type CsRange,
  type CsRecipient,
  type CsReviewDetail,
  type CsReviewPage,
  type CsReviewRow,
  type CsStatus,
} from '@shared/cs-reviews';
import type { OaAttachment } from '@shared/oa';
import { api, errorMessage } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { ImageThumbs } from '../../components/Images';
import { Dialog, Sheet } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, Input, Notice, Options, Segmented, Select, Textarea } from '../../components/ui';
import { uploadPhoto } from '../oa/oaImage';
import { CS_KEY, listQuery, useCsOp, useCsRefresh, type CsFilter } from './csApi';

export const STATUS_TONES: Record<CsStatus, 'ember' | 'lake' | 'yuzu' | 'moss'> = { pending: 'ember', checking: 'lake', rectifying: 'yuzu', closed: 'moss' };

export function StatusBadge({ status }: { status: CsStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{CS_STATUS_LABELS[status]}</Badge>;
}

/** 负责人抄送：支持单部门与多部门抄送状态展示 */
export function CcCell({ row }: { row: CsReviewRow }) {
  const list = row.headCcs.length ? row.headCcs : row.headCc ? [{ deptKey: row.deptKey, deptName: row.deptName, ...row.headCc }] : [];
  if (!list.length) return <span className="text-ink-4">—</span>;
  if (list.length === 1) {
    const cc = list[0]!;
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
  return (
    <span className="flex flex-wrap gap-1">
      {list.map((cc) =>
        !cc.hasHead ? (
          <Badge key={cc.deptKey} tone="neutral">
            {cc.deptName}：无负责人
          </Badge>
        ) : (
          <Badge key={cc.deptKey} tone={cc.readAt ? 'moss' : 'ember'}>
            {cc.name} · {cc.readAt ? '已读' : '未读'}
          </Badge>
        ),
      )}
    </span>
  );
}

/** 这一行要不要标红（KF9）：没闭环超过 48 小时，或过了转发时限还没回复 */
export const isRed = (r: CsReviewRow) => r.overdue || r.replyOverdue;

/** 部门回复的状态（公示栏一列；同部门任一有权限人回复即记该部门已回复，多部门展示进度） */
export function ReplyCell({ row }: { row: CsReviewRow }) {
  const responders = row.deptTracks.filter((t) => t.hasResponder);
  const repliedN = responders.filter((t) => !!t.repliedAt).length;
  if (row.replyOverdue)
    return (
      <Badge tone="clay" icon={<AlertTriangle className="size-3" aria-hidden />}>
        超时未回复
      </Badge>
    );
  if (!row.needsReply && row.replyToCheck) return <Badge tone="lake">已回复 · 待大客户审核</Badge>;
  if (row.needsReply && responders.length > 1 && repliedN > 0)
    return (
      <Badge tone="yuzu">
        部分已回复（{repliedN}/{responders.length}）
      </Badge>
    );
  if (row.needsReply) return <Badge tone="ember">待部门回复</Badge>;
  if (row.lastReplyAt) return <Badge tone="moss">已回复</Badge>;
  return <span className="text-ink-4">—</span>;
}

/** 可复用的差评/评查/整改图片导入区：支持点击选择、拖拽上传、大图预览，以及单张删除和「删除图片」模式（最多 4 张） */
export function CsImageUploader({
  images,
  onChange,
  uploading,
  onUploadingChange,
  onError,
  filePrefix = '差评图片',
  label = `导入图片（最多 ${CS_MAX_IMAGES} 张）`,
  buttonText = '导入图片',
  testId = 'cs-images-uploader',
  inputTestId = 'cs-images-input',
}: {
  images: OaAttachment[];
  onChange: (updater: (old: OaAttachment[]) => OaAttachment[]) => void;
  uploading: boolean;
  onUploadingChange: (busy: boolean) => void;
  onError?: (msg: string) => void;
  filePrefix?: string;
  label?: string;
  buttonText?: string;
  testId?: string;
  inputTestId?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [deleteMode, setDeleteMode] = useState(false);
  const [preview, setPreview] = useState<OaAttachment | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const inDeleteMode = deleteMode && images.length > 0;

  // 图片清空或外部重置时自动退出删除模式，预览图不在列表中时关闭预览
  useEffect(() => {
    if (images.length === 0) setDeleteMode(false);
    setPreview((cur) => (cur && images.some((img) => img.id === cur.id) ? cur : null));
  }, [images]);

  const removeImage = (id: number) => {
    if (uploading) return;
    onChange((old) => old.filter((x) => x.id !== id));
    setNote(null);
    setPreview((cur) => (cur?.id === id ? null : cur));
  };

  const clearImages = () => {
    if (uploading) return;
    onChange(() => []);
    setNote(null);
    setDeleteMode(false);
    setPreview(null);
  };

  const addImages = async (files: FileList | null) => {
    if (!files?.length || uploading) return;
    const all = [...files];
    const pics = all.filter((f) => f.type.startsWith('image/'));
    const room = CS_MAX_IMAGES - images.length;
    const take = pics.slice(0, Math.max(0, room));
    const notes = [
      all.length > pics.length ? `${all.length - pics.length} 个不是图片，没加` : '',
      pics.length > take.length ? `最多 ${CS_MAX_IMAGES} 张，多的 ${pics.length - take.length} 张没加` : '',
    ]
      .filter(Boolean)
      .join('；');
    setNote(notes || null);
    if (!take.length) return;
    setDeleteMode(false);
    onUploadingChange(true);
    try {
      for (const f of take) {
        const a = await uploadPhoto(f, `${filePrefix}.jpg`);
        onChange((old) => [...old, a]);
      }
    } catch (e) {
      onError?.(`图片没传上：${errorMessage(e)}`);
    } finally {
      onUploadingChange(false);
      if (file.current) file.current.value = '';
    }
  };

  const aside =
    images.length > 0 ? (
      inDeleteMode ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={uploading}
            onClick={clearImages}
            className="tap relative inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[12.5px] font-medium text-clay transition-colors hover:bg-clay-soft disabled:text-ink-4"
            data-testid={`${testId}-clear-all`}
          >
            <Trash2 className="size-3.5" aria-hidden />
            清空全部
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => setDeleteMode(false)}
            className="tap relative inline-flex items-center rounded-sm bg-paper-2 px-2.5 py-0.5 text-[12.5px] font-semibold text-ink transition-colors hover:bg-paper-3 disabled:text-ink-4"
            data-testid={`${testId}-delete-done`}
          >
            完成
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={uploading}
          onClick={() => {
            setDragging(false);
            setDeleteMode(true);
          }}
          className="tap relative inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[12.5px] font-medium text-clay transition-colors hover:bg-clay-soft disabled:text-ink-4"
          data-testid={`${testId}-delete-mode`}
        >
          <Trash2 className="size-3.5" aria-hidden />
          删除图片
        </button>
      )
    ) : null;

  return (
    <Field label={label} aside={aside} hint={inDeleteMode ? '删除模式：点任意图片即可移除，或点右上角「清空全部」一次移除' : (note ?? `点「${buttonText}」选择，或把图片拖到这里；上传前自动压缩`)}>
      <div
        className={cn(
          'flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-3 transition-colors',
          inDeleteMode ? 'border-clay/60 bg-clay-soft/25' : dragging ? 'border-pine bg-pine-tint' : 'border-line',
        )}
        onDragEnter={(e) => {
          if (inDeleteMode || !e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragOver={(e) => {
          if (!inDeleteMode && e.dataTransfer.types.includes('Files')) e.preventDefault();
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          if (inDeleteMode) return;
          e.preventDefault();
          setDragging(false);
          void addImages(e.dataTransfer.files);
        }}
        data-testid={testId}
        data-delete-mode={inDeleteMode ? 'true' : 'false'}
      >
        {images.map((img, i) => (
          <div key={img.id} className="relative size-16 shrink-0">
            {inDeleteMode ? (
              <button
                type="button"
                disabled={uploading}
                aria-label={`删除第 ${i + 1} 张图片`}
                title="点击删除这张图片"
                onClick={() => removeImage(img.id)}
                data-testid={`${testId}-delete-item-${i}`}
                className="group relative size-full overflow-hidden rounded-md border-2 border-clay bg-paper-2 transition-transform duration-150 active:scale-95 disabled:opacity-50"
              >
                <img src={img.thumbUrl ?? img.url} alt="" className="size-full object-cover opacity-80 transition-opacity duration-150 group-hover:opacity-55" width={64} height={64} />
                <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-0.5 bg-clay/90 py-0.5 text-[12px] leading-tight font-semibold text-paper">
                  <Trash2 className="size-3" aria-hidden />
                  删除
                </span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setPreview(img)}
                  aria-label={`查看第 ${i + 1} 张图片`}
                  data-testid={`${testId}-preview-${i}`}
                  className="size-full overflow-hidden rounded-md border border-line bg-paper-2 transition-colors hover:border-line-strong"
                >
                  <img src={img.thumbUrl ?? img.url} alt="" className="size-full object-cover" width={64} height={64} />
                </button>
                <button
                  type="button"
                  disabled={uploading}
                  aria-label={`删掉第 ${i + 1} 张图片`}
                  title="删掉这张"
                  onClick={() => removeImage(img.id)}
                  data-testid={`${testId}-remove-${i}`}
                  className="absolute -top-2 -right-2 z-10 inline-flex size-6 items-center justify-center rounded-full bg-ink/80 text-paper shadow-sm ring-2 ring-card transition-[background-color,transform] duration-150 hover:bg-clay active:scale-90 disabled:opacity-50"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </>
            )}
          </div>
        ))}
        {!inDeleteMode && images.length < CS_MAX_IMAGES && (
          <Button size="sm" loading={uploading} icon={<ImagePlus className="size-4" aria-hidden />} onClick={() => file.current?.click()}>
            {buttonText}
          </Button>
        )}
        {!inDeleteMode && images.length >= CS_MAX_IMAGES && <span className="text-[12.5px] text-ink-3">已经 {CS_MAX_IMAGES} 张，要换先删一张</span>}
        <input ref={file} type="file" accept="image/*" multiple className="hidden" onChange={(e) => void addImages(e.target.files)} data-testid={inputTestId} />
      </div>
      <Dialog
        open={preview !== null}
        onClose={() => setPreview(null)}
        title="已导入图片预览"
        footer={
          preview ? (
            <div className="flex w-full justify-end gap-2">
              <Button variant="dangerOutline" disabled={uploading} icon={<Trash2 className="size-4" aria-hidden />} onClick={() => removeImage(preview.id)} data-testid={`${testId}-preview-remove`}>
                删掉这张
              </Button>
              <Button variant="secondary" onClick={() => setPreview(null)} data-testid={`${testId}-preview-close`}>
                关闭
              </Button>
            </div>
          ) : null
        }
      >
        {preview && <img src={preview.url} alt="" className="mx-auto max-h-[70dvh] w-auto rounded-md" />}
      </Dialog>
    </Field>
  );
}

/** 默认：近一个月（与统计、TOP 3 同一个口径：今天往前 30 天）、全部部门与状态 */
export function defaultFilter(today: string, over: Partial<CsFilter> = {}): CsFilter {
  return { ...csRangeDates(today, 'month')!, dept: '', status: 'all', q: '', ...over };
}

const RANGES: CsRange[] = ['week', 'month', 'all', 'custom'];

/** 筛选条：日期（近 7 天 / 近一个月 / 全部 / 自定义）、部门、状态、关键词；和默认不一样时给「清除筛选」 */
export function CsFilterBar({
  filter,
  onChange,
  today,
  depts,
  hideDept,
  extra,
}: {
  filter: CsFilter;
  onChange: (f: CsFilter) => void;
  today: string;
  depts: CsDepartment[];
  hideDept?: boolean;
  extra?: ReactNode;
}) {
  const [q, setQ] = useState(filter.q);
  const set = (p: Partial<CsFilter>) => onChange({ ...filter, ...p });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const [customOn, setCustomOn] = useState(false);
  const range: CsRange = customOn ? 'custom' : csRangeOf(today, filter.from, filter.to);
  const pickRange = (r: CsRange) => {
    setCustomOn(r === 'custom');
    const d = csRangeDates(today, r);
    if (d) set(d);
  };
  const base = defaultFilter(today);
  const changed = filter.from !== base.from || filter.to !== base.to || (!hideDept && filter.dept !== '') || filter.status !== 'all' || filter.q.trim() !== '';
  const clear = () => {
    setCustomOn(false);
    setQ('');
    if (timer.current) clearTimeout(timer.current);
    onChange({ ...base, dept: hideDept ? filter.dept : '' });
  };
  return (
    <div className="flex flex-wrap items-end gap-3" data-testid="cs-filter">
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-semibold text-ink-2" aria-hidden>
          日期
        </span>
        <Segmented<CsRange> ariaLabel="日期范围" value={range} onChange={pickRange} options={RANGES.map((r) => ({ value: r, label: CS_RANGE_LABELS[r] }))} />
      </div>
      {range === 'custom' && (
        <>
          <Field label="从" htmlFor="cs-from">
            <Input id="cs-from" type="date" fullWidth={false} className="w-40" value={filter.from} max={filter.to} onChange={(e) => set({ from: e.target.value })} />
          </Field>
          <Field label="到" htmlFor="cs-to">
            <Input id="cs-to" type="date" fullWidth={false} className="w-40" value={filter.to} min={filter.from} max={today} onChange={(e) => set({ to: e.target.value })} />
          </Field>
        </>
      )}
      {!hideDept && (
        <Field label="部门" htmlFor="cs-dept">
          <Select id="cs-dept" fullWidth={false} className="h-11 w-36" value={filter.dept} onChange={(e) => set({ dept: e.target.value })}>
            <option value="">全部部门</option>
            <Options of={depts} value={(d) => d.key} label={(d) => d.name} />
          </Select>
        </Field>
      )}
      <Field label="状态" htmlFor="cs-status">
        <Select id="cs-status" fullWidth={false} className="h-11 w-32" value={filter.status} onChange={(e) => set({ status: e.target.value as CsFilter['status'] })}>
          <option value="all">全部</option>
          <option value="open">没闭环的</option>
          <Options of={CS_STATUSES} label={(s) => CS_STATUS_LABELS[s]} />
        </Select>
      </Field>
      <Field label="关键词" htmlFor="cs-q" className="min-w-0 flex-1 basis-48">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
          <Input
            id="cs-q"
            className="pl-9"
            value={q}
            placeholder="差评内容、总结、责任人"
            onChange={(e) => {
              const v = e.target.value;
              setQ(v);
              if (timer.current) clearTimeout(timer.current);
              timer.current = setTimeout(() => set({ q: v }), 300);
            }}
          />
        </div>
      </Field>
      {changed && (
        <Button variant="ghost" icon={<X className="size-4" aria-hidden />} className="h-11" onClick={clear} data-testid="cs-filter-clear">
          清除筛选
        </Button>
      )}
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
  actions,
  empty = '这个范围里没有差评',
  testId = 'cs-table',
}: {
  q: ReturnType<typeof useCsList>;
  onOpen: (row: CsReviewRow) => void;
  selected?: Set<number>;
  onSelect?: (ids: number[], on: boolean) => void;
  actions?: (row: CsReviewRow) => ReactNode;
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
    {
      key: 'dept',
      header: '部门',
      cell: (r) => (
        <span className="inline-flex flex-wrap gap-1">
          {(r.departments.length ? r.departments : [{ key: r.deptKey, name: r.deptName }]).map((d) => (
            <Badge key={d.key} tone="neutral">
              {d.name}
            </Badge>
          ))}
        </span>
      ),
      dataLabel: '部门',
    },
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
    { key: 'images', header: '图片', cell: (r) => <CsThumbs images={[...r.images, ...r.reviewImages]} />, dataLabel: '图片' },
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
    {
      key: 'owner',
      header: '责任人',
      cell: (r) => <span className="max-w-[12rem] [overflow-wrap:anywhere]">{r.ownerName || <span className="text-ink-4">—</span>}</span>,
      dataLabel: '责任人',
    },
    ...(actions ? [{ key: 'actions', header: '操作', cell: (r: CsReviewRow) => actions(r), dataLabel: '操作', className: 'whitespace-nowrap' }] : []),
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
        tableClassName="min-w-[1080px]"
      />
      {q.hasNextPage && (
        <Button className="self-center" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          再取 50 条
        </Button>
      )}
    </div>
  );
}

/** 表格里的附图缩略图：最多显示 2 张，多的写 +N；点开看大图 */
function CsThumbs({ images }: { images: CsReviewRow['images'] }) {
  if (!images.length) return <span className="text-ink-4">—</span>;
  const shown = images.slice(0, 2).map((i) => ({ id: i.id, url: i.url, thumb: i.thumbUrl }));
  return (
    <span className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <ImageThumbs images={shown} size={40} className="flex-nowrap" />
      {images.length > 2 && <span className="num text-[12px] text-ink-3">+{images.length - 2}</span>}
    </span>
  );
}

/** 差评的图片 */
export function CsImageRow({ images, label = '差评图片' }: { images: CsReviewDetail['images']; label?: string }) {
  if (!images.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {images.map((img) => (
        <a key={img.id} href={img.url} target="_blank" rel="noreferrer" className="tap relative block size-20 overflow-hidden rounded-md border border-line">
          <img src={img.thumbUrl ?? img.url} alt={`${label} ${img.id}`} className="size-full object-cover" width={80} height={80} />
        </a>
      ))}
    </div>
  );
}

/** 一次发送发给了谁、抄送了哪位负责人、看过没有（处理记录、抄送记录、实时动态共用） */
export function RecipientBadges({ recipients, className }: { recipients: CsRecipient[]; className?: string }) {
  return (
    <span className={cn('flex flex-wrap gap-1', className)}>
      {recipients.map((r, i) => (
        <Badge key={`${r.role}-${r.staffId ?? r.deptKey}-${i}`} tone={r.staffId === null ? 'neutral' : r.readAt ? 'moss' : 'ember'}>
          {r.role === 'cc' ? '抄送' : '责任人/发给'} {r.name}
          {r.staffId === null ? '' : r.readAt ? ' · 已读' : ' · 未读'}
        </Badge>
      ))}
    </span>
  );
}

/** 处理流水：只追加，每一步发给了谁、看过没有、附了什么图片 */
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
              {e.ownerName && `${e.kind === 'reply' ? '涉及员工' : '责任人'}：${e.ownerName}`}
              {e.ownerName && e.planDate && ' · '}
              {e.planDate && `预计完成：${e.planDate}`}
            </p>
          )}
          {e.images.length > 0 && (
            <div className="mt-1.5">
              <CsImageRow images={e.images} label={e.kind === 'reply' ? '部门回复图片' : '对客回复图片'} />
            </div>
          )}
          {e.recipients.length > 0 && <RecipientBadges recipients={e.recipients} className="mt-1" />}
        </li>
      ))}
    </ol>
  );
}

/** 详情取数：打开就算看过（KF10：同步标已读本人的抄送记录与关联站内通知） */
export function useCsDetail(id: number | null) {
  const refresh = useCsRefresh();
  const [ready, setReady] = useState<number | null>(null);
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (id === null) {
      seen.current = null;
      return;
    }
    if (seen.current === id) return;
    seen.current = id;
    void api
      .post<{ marked: number }>(`/api/cs-reviews/${id}/seen`, { action: 'view' })
      .then(
        (r) => r.marked > 0 && void refresh(),
        () => undefined,
      )
      .finally(() => setReady(id));
  }, [id, refresh]);
  return useQuery({ queryKey: [...CS_KEY, 'detail', id], queryFn: () => api.get<CsReviewDetail>(`/api/cs-reviews/${id}`), enabled: id !== null && ready === id });
}

/** 部门回复（第 2 步，拍板 1A + 2A：涉及部门负责人与被勾选抄送员工均可回复，可勾选涉及部门员工抄送回大客户部） */
export function ReplyForm({ detail, onDone }: { detail: CsReviewDetail; onDone: () => void }) {
  const send = useCsOp();
  const refresh = useCsRefresh();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [planDate, setPlanDate] = useState('');
  const [mentionStaffIds, setMentionStaffIds] = useState<number[]>([]);
  const [images, setImages] = useState<OaAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const { busy, error, setError, submit: run } = useSubmit();
  const key = useRef(uuid());

  const toggleMention = (id: number) => {
    setMentionStaffIds((old) => {
      if (old.includes(id)) return old.filter((x) => x !== id);
      if (old.length >= CS_MAX_OWNERS) return old;
      return [...old, id];
    });
  };

  const submit = async () => {
    if (!note.trim()) return setError('请填写部门回复');
    await run(async () => {
      await send(`/api/cs-reviews/${detail.id}/reply`, {
        clientKey: key.current,
        note: note.trim(),
        planDate: planDate || null,
        imageIds: images.map((i) => i.id),
        mentionStaffIds,
      });
      key.current = uuid();
      setNote('');
      setPlanDate('');
      setMentionStaffIds([]);
      setImages([]);
      toast({ tone: 'success', title: '部门回复已提交，已抄送回大客户部审核' });
      void refresh();
      onDone();
    });
  };
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-4" data-testid="cs-reply-form">
      <p className="text-[14px] font-semibold">部门回复（{detail.deptName}）</p>
      <Field label="部门回复" htmlFor="cs-reply-note" error={error} hint="提交后自动标已读本人提醒并抄送回大客户部审核（仅站内消息提示）">
        <Textarea id="cs-reply-note" value={note} maxLength={CS_MAX_NOTE} onChange={(e) => setNote(e.target.value)} placeholder="写明情况核实、处理动作、责任分工或复盘结果" />
      </Field>
      {detail.involvedStaff.length > 0 && (
        <Field label={`勾选涉及部门员工（选填，已选 ${mentionStaffIds.length} 位）`} hint="提交部门回复后，所选员工将随回复一并抄送回大客户部">
          <div className="grid grid-cols-2 gap-1.5" data-testid="cs-reply-mentions">
            {detail.involvedStaff.map((s) => {
              const on = mentionStaffIds.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  onClick={() => toggleMention(s.id)}
                  data-testid={`cs-reply-mention-${s.id}`}
                  className={cn(
                    'tap relative flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-[12.5px] transition-colors',
                    on ? 'border-pine bg-pine-soft text-ink' : 'border-line bg-card text-ink-2 hover:border-ink-4',
                  )}
                >
                  <span aria-hidden className={cn('inline-flex size-3.5 shrink-0 items-center justify-center rounded border', on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-paper')}>
                    {on && <Check className="size-2.5" />}
                  </span>
                  <span className="truncate font-medium">{s.name}</span>
                  <span className="ml-auto shrink-0 text-[12px] text-ink-3">{s.deptName}</span>
                </button>
              );
            })}
          </div>
        </Field>
      )}
      <Field label="预计完成日期（可不填）" htmlFor="cs-reply-plan">
        <Input id="cs-reply-plan" type="date" fullWidth={false} className="w-44" value={planDate} onChange={(e) => setPlanDate(e.target.value)} />
      </Field>
      <CsImageUploader
        images={images}
        onChange={setImages}
        uploading={uploading}
        onUploadingChange={setUploading}
        onError={setError}
        filePrefix={`部门回复-${detail.id}`}
        label={`回复图片（选填，最多 ${CS_MAX_IMAGES} 张）`}
        buttonText="添加图片"
        testId="cs-reply-images"
        inputTestId="cs-reply-images-input"
      />
      <Button variant="primary" className="self-end" loading={busy} disabled={uploading} onClick={() => void submit()} data-testid="cs-reply-submit">
        提交部门回复并抄送大客户部
      </Button>
    </div>
  );
}

/** 差评详情的主体（抽屉、评查页的中栏共用） */
export function CsDetailBody({ detail }: { detail: CsReviewDetail }) {
  const depts = detail.departments.length ? detail.departments : [{ key: detail.deptKey, name: detail.deptName }];
  const heads = detail.heads.length ? detail.heads : [{ deptKey: detail.deptKey, deptName: detail.deptName, head: detail.head }];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={detail.status} />
        {depts.map((d) => (
          <Badge key={d.key} tone="neutral">
            {d.name}
          </Badge>
        ))}
        <span className="num text-[13px] text-ink-3">{detail.occurredOn}</span>
        {detail.overdue && <Badge tone="clay">没闭环超过 48 小时</Badge>}
        {detail.replyOverdue && <Badge tone="clay">过了反馈时限还没回复</Badge>}
      </div>
      <p className="text-[15px] [overflow-wrap:anywhere] whitespace-pre-wrap">{detail.content}</p>
      {detail.summary && <p className="text-[13px] text-ink-2">总结：{detail.summary}</p>}
      <CsImageRow images={detail.images} label="差评图片" />
      {detail.reviewImages.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[12.5px] font-semibold text-ink-3">部门回复 / 对客回复附图</p>
          <CsImageRow images={detail.reviewImages} label="对客回复图片" />
        </div>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
        <dt className="text-ink-3">对客回复</dt>
        <dd className="[overflow-wrap:anywhere] whitespace-pre-wrap">{detail.note || '—'}</dd>
        <dt className="text-ink-3">责任人</dt>
        <dd className="[overflow-wrap:anywhere]">{detail.ownerName || '—'}</dd>
        <dt className="text-ink-3">涉及部门与回复</dt>
        <dd className="flex flex-col gap-1 [overflow-wrap:anywhere]">
          {heads.map((h) => {
            const track = detail.deptTracks.find((t) => t.deptKey === h.deptKey);
            return (
              <span key={h.deptKey} className="inline-flex flex-wrap items-center gap-1.5">
                <span>
                  {heads.length > 1 && <strong className="mr-1 font-semibold">{h.deptName}：</strong>}
                  {h.head ? csHeadNote(h.head) : '没有负责人（请人事在组织架构里指定）'}
                </span>
                {track?.hasHead && <Badge tone={track.readAt ? 'moss' : 'ember'}>{track.readAt ? '已查看留痕' : '未查看'}</Badge>}
                {track?.hasResponder && <Badge tone={track.repliedAt ? 'lake' : 'yuzu'}>{track.repliedAt ? `已回复${track.repliedByName ? `（${track.repliedByName}）` : ''}` : '待部门回复'}</Badge>}
              </span>
            );
          })}
        </dd>
        {detail.ccStaff.length > 0 && (
          <>
            <dt className="text-ink-3">抄送部门员工</dt>
            <dd className="flex flex-wrap gap-1.5">
              {detail.ccStaff.map((c) => (
                <Badge key={`${c.deptKey}-${c.staffId}`} tone={c.readAt ? 'moss' : 'ember'}>
                  {c.deptName} · {c.name}（可回复 · {c.readAt ? '已看' : '未看'}）
                </Badge>
              ))}
            </dd>
          </>
        )}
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

/** 差评详情抽屉：公示栏点一行打开；涉及部门负责人与被勾选抄送员工在这里提交部门回复 */
export function CsDetailSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const q = useCsDetail(id);
  const d = q.data;
  const headNames = d?.heads
    .filter((h) => h.head)
    .map((h) => `${h.deptName}负责人 ${h.head!.name}`)
    .join('、');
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
                headNames && (
                  <Notice tone="info" title="部门回复">
                    由 {headNames} 及抄送的部门员工提交部门回复，回复后自动抄送回大客户部审核。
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

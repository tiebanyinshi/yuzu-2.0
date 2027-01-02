/**
 * 记录查询与统一「房态记录」（docs/CRM_ROOM_FLOW.md 第 36、48 节；2027-01-02 合并原「房间历史」「客房详情」并按开房/开台至清台分段）：
 *   · 全店（RoomRecordsAll）：按营业日起止、房号、手牌、操作人查，一次看一种——房态页页头「记录查询」与 /crm/room-records；
 *   · 只看一间房 / 一台位（RoomRecordsOne）：选中房间或台位点「房态记录」——排房、下单、提醒、房态/清扫全量合一并去重，
 *     默认按「开房/开台 → 服务/退房 → 清洁/查房完成」分轮次卡片展示，轮次之间有清晰分割；支持切平铺、切正/倒序、点行看详情、导出 CSV。
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Download, Search, X } from 'lucide-react';
import {
  RECORD_RANGE_DAYS,
  ROOM_RECORD_ALL,
  ROOM_RECORD_KINDS,
  ROOM_RECORD_KIND_LABELS,
  ROOM_RECORD_SHORT_LABELS,
  recentRecordRange,
  recordRangeProblem,
  segmentRoomRecords,
  type RoomCycleStatus,
  type RoomRecordCycleBlock,
  type RoomRecordKind,
  type RoomRecordRow,
  type RoomRecordScope,
  type RoomRecordsResult,
} from '@shared/room-center-1211';
import { api } from '../../lib/api';
import { useBusinessDays } from '../../lib/revenue';
import { cn, downloadUrl, formatDateTime, formatTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Card, Field, Input, Notice, Segmented } from '../../components/ui';

/** 只看哪一间房（或台位）：空间编号、客房编号（客房合并统一入口）、显示名称、是不是客房 */
export interface RecordsRoom {
  spaceId: number | null;
  hotelRoomId?: number | null;
  name: string;
  hotel: boolean;
}

const list = (params: Record<string, string>) => api.get<RoomRecordsResult>(`/api/room-center/records/list?${new URLSearchParams(params)}`);
const exportCsv = (params: Record<string, string>) => downloadUrl(`/api/room-center/records/export.csv?${new URLSearchParams(params)}`);

const KIND_TONES: Record<RoomRecordKind, 'pine' | 'lake' | 'yuzu' | 'neutral'> = { arrange: 'pine', order: 'lake', remind: 'yuzu', clean: 'neutral' };

const CYCLE_META: Record<RoomCycleStatus, { label: string; tone: 'pine' | 'yuzu' | 'lake' | 'clay'; card: string; dot: string }> = {
  active: { label: '进行中', tone: 'pine', card: 'border-l-4 border-l-pine bg-pine-tint/40', dot: 'bg-pine' },
  dirty: { label: '待清中', tone: 'yuzu', card: 'border-l-4 border-l-yuzu bg-yuzu-tint/50', dot: 'bg-yuzu' },
  done: { label: '已清台闭环', tone: 'lake', card: 'border-l-4 border-l-moss bg-card', dot: 'bg-moss' },
  revoked: { label: '已撤房 / 撤单', tone: 'clay', card: 'border-l-4 border-l-clay/70 bg-paper-2/50', dot: 'bg-clay' },
};

const COLUMNS = {
  at: { key: 'at', header: '时间', cell: (r) => formatDateTime(r.at), className: 'whitespace-nowrap' },
  kind: { key: 'kind', header: '类别', cell: (r) => <Badge tone={KIND_TONES[r.kind]}>{ROOM_RECORD_SHORT_LABELS[r.kind]}</Badge>, className: 'whitespace-nowrap' },
  action: { key: 'action', header: '做了什么', cell: (r) => <span className="font-semibold">{r.action}</span>, className: 'whitespace-nowrap' },
  room: { key: 'room', header: '房间', cell: (r) => r.room || '—', className: 'whitespace-nowrap' },
  tags: { key: 'tags', header: '手牌', cell: (r) => (r.tags.length ? r.tags.join('、') : '—'), className: 'whitespace-nowrap' },
  text: { key: 'text', header: '内容', cell: (r) => <span className="line-clamp-2 max-w-[420px]">{r.text}</span> },
  operator: { key: 'operator', header: '操作人', cell: (r) => r.operator || '—', className: 'whitespace-nowrap' },
  result: { key: 'result', header: '结果', cell: (r) => r.result, className: 'whitespace-nowrap' },
} satisfies Record<string, DataColumn<RoomRecordRow>>;
const ALL_COLUMNS: DataColumn<RoomRecordRow>[] = [COLUMNS.at, COLUMNS.action, COLUMNS.room, COLUMNS.tags, COLUMNS.text, COLUMNS.operator, COLUMNS.result];
/** 只看一间房：不用再列房间，多一列类别 */
const ONE_COLUMNS: DataColumn<RoomRecordRow>[] = [COLUMNS.at, COLUMNS.kind, COLUMNS.action, COLUMNS.tags, COLUMNS.text, COLUMNS.operator, COLUMNS.result];

function spanText(c: RoomRecordCycleBlock): string {
  const start = formatDateTime(c.startedAt);
  const endAt = c.cleanedAt ?? c.endedAt;
  const parts = [`${start} 开`];
  if (c.endedAt && c.cleanedAt && c.endedAt !== c.cleanedAt) parts.push(`${formatTime(c.endedAt)} 结束`, `${formatTime(c.cleanedAt)} 清台完成`);
  else if (c.cleanedAt) parts.push(`${formatTime(c.cleanedAt)} 清台完成`);
  else if (c.endedAt) parts.push(`${formatTime(c.endedAt)} 结束`);
  else parts.push('进行中');
  if (endAt) {
    const mins = Math.max(0, Math.round((new Date(endAt).getTime() - new Date(c.startedAt).getTime()) / 60_000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const dur = h > 0 ? `${h} 小时${m ? ` ${m} 分` : ''}` : `${m} 分钟`;
    return `${parts.join(' → ')} · 全程 ${dur}`;
  }
  return parts.join(' → ');
}

/** 点一行看的详情 */
function RecordDetail({ row, onClose }: { row: RoomRecordRow; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={`${row.action} · ${row.room || '—'}`} description={formatDateTime(row.at)}>
      <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[14px]" data-testid="rr-detail">
        {[
          { label: '内容', value: row.text },
          { label: '手牌', value: row.tags.join('、') || '—' },
          { label: '操作人', value: row.operator || '—' },
          { label: '结果', value: row.result },
          ...row.detail,
        ].map((d, i) => (
          <div key={i} className="contents">
            <dt className="text-ink-3">{d.label}</dt>
            <dd className="min-w-0 break-words">{d.value}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

type Filter = { kind: RoomRecordKind; from: string; to: string; room: string; tag: string; operator: string };

/** 全店：一次看一种，按营业日起止、房号、手牌、操作人查 */
export function RoomRecordsAll() {
  const { today } = useBusinessDays();
  const [draft, setDraft] = useState<Filter>({ kind: 'arrange', from: today, to: today, room: '', tag: '', operator: '' });
  const [filter, setFilter] = useState<Filter>(draft);
  const [open, setOpen] = useState<RoomRecordRow | null>(null);
  const [seenToday, setSeenToday] = useState(today);
  if (today !== seenToday) {
    setSeenToday(today);
    setDraft((d) => ({ ...d, from: d.from === seenToday ? today : d.from, to: d.to === seenToday ? today : d.to }));
    setFilter((d) => ({ ...d, from: d.from === seenToday ? today : d.from, to: d.to === seenToday ? today : d.to }));
  }
  const q = useQuery({ queryKey: ['room-center', 'records-list', filter], queryFn: () => list(filter), retry: false });
  const rangeProblem = recordRangeProblem(draft.from, draft.to);
  const search = (patch: Partial<Filter> = {}) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    if (!recordRangeProblem(next.from, next.to)) setFilter(next);
  };
  const problem = q.isError ? (q.error as Error).message : null;
  return (
    <div className="space-y-4" data-testid="room-records">
      <Card className="space-y-3 p-4">
        <Segmented<RoomRecordKind>
          value={draft.kind}
          onChange={(kind) => search({ kind })}
          options={ROOM_RECORD_KINDS.map((k) => ({ value: k, label: ROOM_RECORD_KIND_LABELS[k] }))}
          ariaLabel="查哪一种记录"
        />
        <form
          className="grid items-end gap-3 sm:grid-cols-[repeat(5,minmax(0,1fr))_auto_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
        >
          <Field label="营业日从" htmlFor="rr-from">
            <Input id="rr-from" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} data-testid="rr-from" />
          </Field>
          <Field
            label="到"
            htmlFor="rr-to"
            aside={
              rangeProblem && (
                <span className="text-[12px] leading-none font-medium whitespace-nowrap text-clay" role="alert" data-testid="rr-range-problem">
                  {rangeProblem}
                </span>
              )
            }
          >
            <Input id="rr-to" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} data-testid="rr-to" />
          </Field>
          <Field label="房号" htmlFor="rr-room">
            <Input id="rr-room" value={draft.room} onChange={(e) => setDraft({ ...draft, room: e.target.value })} placeholder="包含就算" data-testid="rr-room" />
          </Field>
          <Field label="手牌" htmlFor="rr-tag">
            <Input id="rr-tag" value={draft.tag} onChange={(e) => setDraft({ ...draft, tag: e.target.value.toUpperCase() })} placeholder="包含就算" data-testid="rr-tag" />
          </Field>
          <Field label="操作人" htmlFor="rr-op">
            <Input id="rr-op" value={draft.operator} onChange={(e) => setDraft({ ...draft, operator: e.target.value })} placeholder="姓名" data-testid="rr-operator" />
          </Field>
          <Button type="submit" variant="primary" disabled={!!rangeProblem} icon={<Search className="size-4" aria-hidden />} data-testid="rr-search">
            查询
          </Button>
          <Button type="button" variant="secondary" icon={<Download className="size-4" aria-hidden />} onClick={() => exportCsv(filter)} data-testid="rr-export">
            导出
          </Button>
        </form>
      </Card>
      {problem && <Notice tone="error" title={problem} />}
      {q.data?.truncated && (
        <Notice tone="info" title="记录太多，只列了前 1000 条">
          把日期范围缩小，或加上房号、手牌、操作人再查
        </Notice>
      )}
      <DataTable
        columns={ALL_COLUMNS}
        rows={problem ? [] : q.data?.rows}
        rowKey={(r) => r.key}
        onPage
        loading={q.isFetching && !q.data}
        onRowClick={setOpen}
        rowLabel={(r) => `${r.action} ${r.room} ${formatDateTime(r.at)}`}
        rowTestId={(r) => `rr-row-${r.key}`}
        empty={`这段时间没有${ROOM_RECORD_KIND_LABELS[filter.kind]}`}
        emptyDescription="换个日期，或去掉房号、手牌、操作人再查"
        caption={q.data ? `${ROOM_RECORD_KIND_LABELS[filter.kind]} · ${q.data.from}${q.data.to !== q.data.from ? ` 至 ${q.data.to}` : ''} · ${q.data.rows.length} 条` : undefined}
        testId="rr-table"
      />
      {open && <RecordDetail row={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

const RANGE_LABELS: Record<number, string> = { 1: '今天' };
const SCOPES: RoomRecordScope[] = [ROOM_RECORD_ALL, ...ROOM_RECORD_KINDS];
const rangeLabel = (days: number) => RANGE_LABELS[days] ?? `近 ${days} 天`;
const pill = (on: boolean) =>
  cn(
    'tap relative flex h-8 items-center rounded-full border px-3 text-[12.5px] font-semibold',
    on ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2 hover:border-line-strong',
  );

/** 只看一间房 / 一台位：默认按「开房/开台 → 清台/清洁完成」分轮次卡片展示，可切平铺或正/倒序；今天 / 近 7 天 / 近 31 天 */
export function RoomRecordsOne({ room }: { room: RecordsRoom }) {
  const { today, calendarToday } = useBusinessDays();
  const [kind, setKind] = useState<RoomRecordScope>(ROOM_RECORD_ALL);
  const [days, setDays] = useState<number>(RECORD_RANGE_DAYS[0]);
  const [view, setView] = useState<'cycles' | 'flat'>('cycles');
  const [chronological, setChronological] = useState(true);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState<RoomRecordRow | null>(null);
  const range = recentRecordRange(today, calendarToday, days);
  const params = useMemo(() => {
    if (room.spaceId === null && !room.hotelRoomId) return null;
    const p: Record<string, string> = { kind: ROOM_RECORD_ALL, from: range.from, to: range.to };
    if (room.spaceId !== null) p.space = String(room.spaceId);
    if (room.hotelRoomId) p.hotelRoomId = String(room.hotelRoomId);
    return p;
  }, [room.spaceId, room.hotelRoomId, range.from, range.to]);

  const q = useQuery({ queryKey: ['room-center', 'records-list', params], queryFn: () => list(params!), enabled: !!params, retry: false });
  const all = params ? q.data?.rows : [];
  const count = (k: RoomRecordScope) => (all ?? []).filter((r) => k === ROOM_RECORD_ALL || r.kind === k).length;
  const rows = useMemo(() => all?.filter((r) => kind === ROOM_RECORD_ALL || r.kind === kind), [all, kind]);
  const segments = useMemo(() => (rows ? segmentRoomRecords(rows, chronological) : []), [rows, chronological]);
  const problem = q.isError ? (q.error as Error).message : null;
  const what = kind === ROOM_RECORD_ALL ? '记录' : ROOM_RECORD_KIND_LABELS[kind];
  const when = days === 1 ? `今天（营业日 ${today}）` : `${range.from} 至 ${range.to}`;
  const toggleBlock = (id: string) => setCollapsed((m) => ({ ...m, [id]: !m[id] }));

  return (
    <div className="space-y-3" data-testid="room-records-one">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented<RoomRecordScope>
          value={kind}
          onChange={setKind}
          options={SCOPES.map((k) => ({
            value: k,
            label: (
              <span data-testid={`rr-kind-${k}`}>
                {k === ROOM_RECORD_ALL ? '全部' : ROOM_RECORD_SHORT_LABELS[k]}
                {all && <span className="num ml-1.5 opacity-70">{count(k)}</span>}
              </span>
            ),
          }))}
          ariaLabel="看哪一类记录"
        />
        <div className="ml-auto flex flex-wrap items-center gap-1.5" role="group" aria-label="视图与时间范围">
          <button
            type="button"
            onClick={() => setView((v) => (v === 'cycles' ? 'flat' : 'cycles'))}
            className={pill(view === 'cycles')}
            title="切换按开房至清台轮次分段或平铺表格"
            data-testid="rr-view-toggle"
          >
            {view === 'cycles' ? '按轮次分段' : '平铺列表'}
          </button>
          {view === 'cycles' && (
            <button type="button" onClick={() => setChronological((x) => !x)} className={pill(false)} title="切换每一轮内部的时间先后顺序" data-testid="rr-order-toggle">
              轮内{chronological ? '正序' : '倒序'}
            </button>
          )}
          {RECORD_RANGE_DAYS.map((n) => (
            <button key={n} type="button" onClick={() => setDays(n)} aria-pressed={n === days} className={pill(n === days)} data-testid={`rr-days-${n}`}>
              {rangeLabel(n)}
            </button>
          ))}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<Download className="size-4" aria-hidden />}
            disabled={!params}
            onClick={() => params && exportCsv({ ...params, kind })}
            data-testid="rr-export"
          >
            导出
          </Button>
        </div>
      </div>

      {!params && (
        <Notice tone="info" title={`${room.name}没有挂到空间台账，暂无记录`} data-testid="rr-no-space">
          排房、下单、提醒与房态变更都按空间或客房记录；关联后产生的记录会统一列在这里
        </Notice>
      )}
      {problem && <Notice tone="error" title={problem} />}
      {q.data?.truncated && (
        <Notice tone="info" title="记录太多，只列了前 1000 条">
          换成近 7 天或今天再看
        </Notice>
      )}

      {view === 'flat' ? (
        <DataTable
          columns={ONE_COLUMNS}
          rows={problem ? [] : rows}
          rowKey={(r) => r.key}
          loading={!!params && q.isFetching && !q.data}
          onRowClick={setOpen}
          rowLabel={(r) => `${ROOM_RECORD_SHORT_LABELS[r.kind]} ${r.action} ${formatDateTime(r.at)}`}
          rowTestId={(r) => `rr-row-${r.key}`}
          empty={`${room.name}${days === 1 ? '今天' : `这 ${days} 天`}没有${what}`}
          emptyDescription={days === RECORD_RANGE_DAYS[RECORD_RANGE_DAYS.length - 1] ? '更早的在「记录查询」里按日期查' : '换成更长的时间再看'}
          caption={rows ? `${room.name} · ${when} · ${rows.length} 条` : undefined}
          testId="rr-table"
        />
      ) : !!params && q.isFetching && !q.data ? (
        <p className="py-10 text-center text-[13px] text-ink-3">正在加载房态记录……</p>
      ) : !segments.length ? (
        <div className="rounded-xl border border-dashed border-line bg-paper-2/40 px-4 py-10 text-center" data-testid="rr-empty">
          <p className="text-[14px] font-semibold text-ink-2">
            {room.name}
            {days === 1 ? '今天' : `这 ${days} 天`}没有{what}
          </p>
          <p className="mt-1 text-[12.5px] text-ink-3">
            {days === RECORD_RANGE_DAYS[RECORD_RANGE_DAYS.length - 1] ? '更早的在「查全部房间的记录」里按日期查' : '可以点右上「近 7 天 / 近 31 天」扩大时间范围'}
          </p>
        </div>
      ) : (
        <div className="relative max-h-[60dvh] space-y-3.5 overflow-y-auto pr-1" data-testid="rr-cycles">
          <p className="text-[12px] text-ink-3">
            {room.name} · {when} · 共 {rows?.length ?? 0} 条，按「开房 / 开台 → 清台 / 清洁完成」分为 {segments.filter((s) => s.type === 'cycle').length} 轮（点任意一行看详情）
          </p>
          {segments.map((seg) => {
            if (seg.type === 'standalone') {
              return (
                <div key={seg.id} className="rounded-xl border border-dashed border-line-strong bg-paper-2/60 p-3" data-testid="rr-standalone">
                  <div className="mb-1.5 flex items-center justify-between text-[12px] font-semibold text-ink-3">
                    <span>轮次间独立房态事件（维修 / 占用 / 空房改房态）</span>
                    <span className="num">{seg.rows.length} 条</span>
                  </div>
                  <ul className="space-y-1">
                    {seg.rows.map((r) => (
                      <li key={r.key}>
                        <button
                          type="button"
                          onClick={() => setOpen(r)}
                          data-testid={`rr-row-${r.key}`}
                          className="tap relative flex w-full flex-wrap items-baseline gap-x-2.5 gap-y-0.5 rounded-lg border border-line bg-card px-3 py-2 text-left text-[13px] transition-colors hover:border-pine"
                        >
                          <span className="num shrink-0 text-[12px] font-semibold text-ink-3">{formatDateTime(r.at)}</span>
                          <Badge tone={KIND_TONES[r.kind]}>{ROOM_RECORD_SHORT_LABELS[r.kind]}</Badge>
                          <span className="shrink-0 font-bold text-ink">{r.action}</span>
                          <span className="min-w-0 flex-1 text-ink-2">{r.text}</span>
                          <span className="shrink-0 text-[12px] text-ink-3">· {r.operator}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            }
            const meta = CYCLE_META[seg.status];
            const isCollapsed = !!collapsed[seg.id];
            return (
              <section key={seg.id} className={cn('overflow-hidden rounded-[14px] border border-line shadow-xs', meta.card)} data-testid={`rr-cycle-${seg.round}`}>
                <button
                  type="button"
                  onClick={() => toggleBlock(seg.id)}
                  className={cn(
                    'tap relative flex w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors hover:bg-paper-2/50',
                    !isCollapsed && 'border-b border-line',
                  )}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-bold text-ink">第 {seg.round} 轮</span>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                      {seg.tags.length > 0 && <span className="num text-[13px] font-semibold text-ink">手牌 {seg.tags.join('、')}</span>}
                    </div>
                    <p className="num text-[12px] text-ink-3">{spanText(seg)}</p>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[12.5px] font-semibold text-pine">
                    {isCollapsed ? (
                      <>
                        展开 {seg.rows.length} 条 <ChevronRight className="size-3.5" aria-hidden />
                      </>
                    ) : (
                      <>
                        收起 ({seg.rows.length} 条) <ChevronDown className="size-3.5" aria-hidden />
                      </>
                    )}
                  </span>
                </button>
                {!isCollapsed && (
                  <ol className="relative space-y-1 px-4 py-2.5 before:absolute before:top-4 before:bottom-4 before:left-[23px] before:w-[2px] before:bg-line">
                    {seg.rows.map((r) => (
                      <li key={r.key} className="relative pl-5">
                        <span className={cn('absolute top-3 left-[4px] size-2 rounded-full ring-2 ring-card', meta.dot)} aria-hidden />
                        <button
                          type="button"
                          onClick={() => setOpen(r)}
                          data-testid={`rr-row-${r.key}`}
                          className="tap relative flex w-full flex-wrap items-baseline gap-x-2.5 gap-y-0.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors hover:bg-paper-2/80"
                        >
                          <span className="num w-[96px] shrink-0 text-[12px] font-semibold text-ink-3">{formatDateTime(r.at)}</span>
                          <Badge tone={KIND_TONES[r.kind]}>{ROOM_RECORD_SHORT_LABELS[r.kind]}</Badge>
                          <span className="shrink-0 font-bold text-ink">{r.action}</span>
                          <span className="min-w-0 flex-1 text-ink-2">{r.text}</span>
                          <span className="shrink-0 text-[12px] text-ink-3">· {r.operator}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            );
          })}
        </div>
      )}
      {open && <RecordDetail row={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** 记录查询与统一「房态记录」弹窗：盖在房态页 / 台位页上，关掉回到原处 */
export function RoomRecordsDialog({ room, onAllRooms, onClose }: { room: RecordsRoom | null; onAllRooms: () => void; onClose: () => void }) {
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-[1120px]"
      title={
        room ? (
          <span className="flex flex-wrap items-center gap-2.5" data-testid="rr-dialog-title">
            房态记录
            <button
              type="button"
              onClick={onAllRooms}
              title="换成查全部房间"
              className="tap relative inline-flex h-7 items-center gap-1.5 rounded-full bg-pine pr-1.5 pl-3 text-[12.5px] font-bold text-paper hover:bg-pine-hover"
              data-testid="rr-only-room"
            >
              只看 {room.name}
              <X className="size-3.5" aria-hidden />
            </button>
          </span>
        ) : (
          <span data-testid="rr-dialog-title">记录查询</span>
        )
      }
      description={
        room ? '从开房 / 开台到清台 / 清洁完成按轮次清晰分段，含排房、下单、提醒与房态变更；点一行看详情' : '排房、下单、提醒、房态与清扫的全店留痕：按时间、房号、手牌、操作人查，点一行看详情，能导出'
      }
    >
      {room ? (
        <>
          <RoomRecordsOne key={`${room.spaceId ?? 'none'}-${room.hotelRoomId ?? 'none'}-${room.name}`} room={room} />
          <button
            type="button"
            onClick={onAllRooms}
            className="tap relative mt-4 inline-flex items-center gap-1 text-[13px] font-bold text-pine underline-offset-2 hover:underline"
            data-testid="rr-all-rooms"
          >
            查全部房间的记录
            <ChevronRight className="size-4" aria-hidden />
          </button>
        </>
      ) : (
        <RoomRecordsAll />
      )}
    </Dialog>
  );
}

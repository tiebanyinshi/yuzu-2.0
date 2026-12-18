/**
 * 记录查询的内容（房态优化需求 9，docs/CRM_ROOM_FLOW.md 第 36、48 节）：排房、下单、提醒、清扫四种记录，列时间、做了什么、房间、手牌、
 * 操作人、结果，点一行看详情，能导出 CSV。数据都是现成的留痕（房间事件、客人提醒、清扫任务），一次最多查 31 天、列 1000 行。
 * 两种用法（店主 2026-12-13）：
 *   · 全店（RoomRecordsAll）：按营业日起止、房号、手牌、操作人查，一次看一种——房态页页头「记录查询」的窗口与 /crm/room-records 这一页；
 *   · 只看一间房（RoomRecordsOne）：房态页选中房间点「房态记录」——几类合在一起按时间倒排，能只看一类，今天 / 近 7 天 / 近 31 天。
 *   · 店主 2026-12-18 加第五类「排队记录」（docs/ROOM_WAITS.md 第 8 节，PW6）：一位客人排一次一行，点开按时间列每一步。
 * RoomRecordsDialog 把这两种装进弹窗，盖在房态页上，关掉还在原来的地方。
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Download, Search, X } from 'lucide-react';
import {
  RECORD_RANGE_DAYS,
  ROOM_RECORD_ALL,
  ROOM_RECORD_KINDS,
  ROOM_RECORD_KIND_LABELS,
  ROOM_RECORD_SHORT_LABELS,
  recentRecordRange,
  recordRangeProblem,
  type RoomRecordKind,
  type RoomRecordRow,
  type RoomRecordScope,
  type RoomRecordsResult,
} from '@shared/room-center-1211';
import { api } from '../../lib/api';
import { useBusinessDays } from '../../lib/revenue';
import { cn, downloadUrl, formatDateTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Card, Field, Input, Notice, Segmented } from '../../components/ui';

/** 只看哪一间房：空间编号（没挂空间台账的客房为 null，这几类记录里都没有它）、显示的名字、是不是客房 */
export interface RecordsRoom {
  spaceId: number | null;
  name: string;
  hotel: boolean;
}

const list = (params: Record<string, string>) => api.get<RoomRecordsResult>(`/api/room-center/records/list?${new URLSearchParams(params)}`);
const exportCsv = (params: Record<string, string>) => downloadUrl(`/api/room-center/records/export.csv?${new URLSearchParams(params)}`);

const KIND_TONES: Record<RoomRecordKind, 'pine' | 'lake' | 'yuzu' | 'neutral' | 'moss'> = { arrange: 'pine', order: 'lake', remind: 'yuzu', clean: 'neutral', wait: 'moss' };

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
  // 营业日刚取到时（页面一打开先用的是本机日期）跟着换
  const [seenToday, setSeenToday] = useState(today);
  if (today !== seenToday) {
    setSeenToday(today);
    setDraft((d) => ({ ...d, from: d.from === seenToday ? today : d.from, to: d.to === seenToday ? today : d.to }));
    setFilter((d) => ({ ...d, from: d.from === seenToday ? today : d.from, to: d.to === seenToday ? today : d.to }));
  }
  const q = useQuery({ queryKey: ['room-center', 'records-list', filter], queryFn: () => list(filter), retry: false });
  // 选的日期超出一次能查的天数（或开始晚于结束）：「到」旁边写一句、先不查；平时不写，免得这一格比别的高（店主 2026-12-14）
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
/** 只看一间房的页签：全部在前，后面各类 */
const SCOPES: RoomRecordScope[] = [ROOM_RECORD_ALL, ...ROOM_RECORD_KINDS];
const rangeLabel = (days: number) => RANGE_LABELS[days] ?? `近 ${days} 天`;
const pill = (on: boolean) =>
  cn(
    'tap relative flex h-8 items-center rounded-full border px-3 text-[12.5px] font-semibold',
    on ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2 hover:border-line-strong',
  );

/** 只看一间房：几类合在一起按时间倒排（新的在上），能只看一类；今天 / 近 7 天 / 近 31 天 */
export function RoomRecordsOne({ room }: { room: RecordsRoom }) {
  const { today, calendarToday } = useBusinessDays();
  const [kind, setKind] = useState<RoomRecordScope>(ROOM_RECORD_ALL);
  const [days, setDays] = useState<number>(RECORD_RANGE_DAYS[0]);
  const [open, setOpen] = useState<RoomRecordRow | null>(null);
  const range = recentRecordRange(today, calendarToday, days);
  // 一次把几类都取来，页签在这边筛：换页签不用再等，每一类有几条也数得出来
  const params = room.spaceId === null ? null : { kind: ROOM_RECORD_ALL, space: String(room.spaceId), from: range.from, to: range.to };
  const q = useQuery({ queryKey: ['room-center', 'records-list', params], queryFn: () => list(params!), enabled: !!params, retry: false });
  const all = params ? q.data?.rows : [];
  const count = (k: RoomRecordScope) => (all ?? []).filter((r) => k === ROOM_RECORD_ALL || r.kind === k).length;
  const rows = all?.filter((r) => kind === ROOM_RECORD_ALL || r.kind === kind);
  const problem = q.isError ? (q.error as Error).message : null;
  const what = kind === ROOM_RECORD_ALL ? '记录' : ROOM_RECORD_KIND_LABELS[kind];
  const when = days === 1 ? `今天（营业日 ${today}）` : `${range.from} 至 ${range.to}`;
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
        <div className="ml-auto flex flex-wrap items-center gap-1.5" role="group" aria-label="看哪几天">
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
      {room.hotel && (
        <Notice tone="info" title="客房的入住、换房、退房、房费与改房态在「客房详情」里看" data-testid="rr-hotel-note">
          关掉这个窗口，选中这间客房输 ls；这里列的是排房、下单、提醒、清扫、排队
        </Notice>
      )}
      {!params && (
        <Notice tone="info" title={`${room.name}没有挂到空间台账，没有这几类记录`} data-testid="rr-no-space">
          排房、下单、提醒、清扫、排队都按空间台账里的房间记；挂上以后做的会列在这里
        </Notice>
      )}
      {problem && <Notice tone="error" title={problem} />}
      {q.data?.truncated && (
        <Notice tone="info" title="记录太多，只列了前 1000 条">
          换成近 7 天或今天再看
        </Notice>
      )}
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
      {open && <RecordDetail row={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/**
 * 记录查询的窗口（店主 2026-12-13）：盖在房态页上。room 有值只看那一间（标题旁的「只看 …」点一下、或左下「查全部房间的记录」换到全店），
 * 没有就是全店的查询。弹窗开着时房态页的全页按键不接（Esc 只关最上面这一层）
 */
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
      description={room ? '这间房的排房、下单、提醒、清扫，新的在上；点一行看详情' : '排房、下单、提醒、清扫的留痕：按时间、房号、手牌、操作人查，点一行看详情，能导出'}
    >
      {room ? (
        <>
          <RoomRecordsOne key={room.spaceId ?? room.name} room={room} />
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

/**
 * 房态记录（/crm/room-records，房态优化需求 9，docs/CRM_ROOM_FLOW.md 第 35 节）：排房、下单、提醒、清扫四种记录，
 * 按营业日起止、房号、手牌、操作人查；列时间、做了什么、房间、手牌、操作人、结果，点一行看详情；能导出 CSV。
 * 数据都是现成的留痕（房间事件、客人提醒、清扫任务），不另存一份；一次最多查 31 天、列 1000 行。
 * 从房态页输 jl（安排记录）里「查房态记录」或这一页的地址进来；与房态页同一组岗位能看（服务端核对）。
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Search } from 'lucide-react';
import { ROOM_RECORD_KINDS, ROOM_RECORD_KIND_LABELS, MAX_RECORD_DAYS, type RoomRecordKind, type RoomRecordRow, type RoomRecordsResult } from '@shared/room-center-1211';
import { api } from '../../lib/api';
import { useBusinessToday } from '../../lib/revenue';
import { downloadUrl, formatDateTime } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { Button, Card, Field, Input, Notice, Segmented } from '../../components/ui';

type Filter = { kind: RoomRecordKind; from: string; to: string; room: string; tag: string; operator: string };

const qs = (f: Filter) => new URLSearchParams(f).toString();

export function RoomRecordsPage() {
  const today = useBusinessToday();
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
  const q = useQuery({ queryKey: ['room-center', 'records-list', filter], queryFn: () => api.get<RoomRecordsResult>(`/api/room-center/records/list?${qs(filter)}`), retry: false });
  const search = (patch: Partial<Filter> = {}) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setFilter(next);
  };
  const columns: DataColumn<RoomRecordRow>[] = [
    { key: 'at', header: '时间', cell: (r) => formatDateTime(r.at), className: 'whitespace-nowrap' },
    { key: 'action', header: '做了什么', cell: (r) => <span className="font-semibold">{r.action}</span>, className: 'whitespace-nowrap' },
    { key: 'room', header: '房间', cell: (r) => r.room || '—', className: 'whitespace-nowrap' },
    { key: 'tags', header: '手牌', cell: (r) => (r.tags.length ? r.tags.join('、') : '—'), className: 'whitespace-nowrap' },
    { key: 'text', header: '内容', cell: (r) => <span className="line-clamp-2 max-w-[420px]">{r.text}</span> },
    { key: 'operator', header: '操作人', cell: (r) => r.operator || '—', className: 'whitespace-nowrap' },
    { key: 'result', header: '结果', cell: (r) => r.result, className: 'whitespace-nowrap' },
  ];
  const problem = q.isError ? (q.error as Error).message : null;
  return (
    <div className="space-y-4" data-testid="room-records">
      <PageHeader title="房态记录" subtitle="排房、下单、提醒、清扫的留痕：按时间、房号、手牌、操作人查，点一行看详情，能导出" />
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
          <Field label="到" htmlFor="rr-to" hint={`一次最多 ${MAX_RECORD_DAYS} 天`}>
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
          <Button type="submit" variant="primary" icon={<Search className="size-4" aria-hidden />} data-testid="rr-search">
            查询
          </Button>
          <Button
            type="button"
            variant="secondary"
            icon={<Download className="size-4" aria-hidden />}
            onClick={() => downloadUrl(`/api/room-center/records/export.csv?${qs(filter)}`)}
            data-testid="rr-export"
          >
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
        columns={columns}
        rows={problem ? [] : q.data?.rows}
        rowKey={(r) => r.key}
        onPage
        loading={q.isFetching && !q.data}
        onRowClick={setOpen}
        rowLabel={(r) => `${r.action} ${r.room} ${formatDateTime(r.at)}`}
        rowTestId={(r) => `rr-row-${r.key}`}
        empty={`这段时间没有${ROOM_RECORD_KIND_LABELS[filter.kind]}`}
        emptyDescription="换个日期，或去掉房号、手牌、操作人再查"
        caption={q.data ? `${ROOM_RECORD_KIND_LABELS[q.data.kind]} · ${q.data.from}${q.data.to !== q.data.from ? ` 至 ${q.data.to}` : ''} · ${q.data.rows.length} 条` : undefined}
        testId="rr-table"
      />
      {open && (
        <Dialog open onClose={() => setOpen(null)} title={`${open.action} · ${open.room || '—'}`} description={formatDateTime(open.at)}>
          <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[14px]" data-testid="rr-detail">
            {[
              { label: '内容', value: open.text },
              { label: '手牌', value: open.tags.join('、') || '—' },
              { label: '操作人', value: open.operator || '—' },
              { label: '结果', value: open.result },
              ...open.detail,
            ].map((d, i) => (
              <div key={i} className="contents">
                <dt className="text-ink-3">{d.label}</dt>
                <dd className="min-w-0 break-words">{d.value}</dd>
              </div>
            ))}
          </dl>
        </Dialog>
      )}
    </div>
  );
}

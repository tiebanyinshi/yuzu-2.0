// 部门资产 → 记录：单据、耗用、退库、盘点

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import type { DeptStockMeta } from '@shared/inventory';
import { shiftDate } from '@shared/labels';
import { formatQty } from '@shared/quantity';
import type { ConsumptionRecord } from '@shared/supply';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { DataTable } from '../../components/DataTable';
import { StaffPicker } from '../../components/StaffPicker';
import { Badge, Input, Segmented, Select } from '../../components/ui';
import { DeptReturnsView } from '../dept-items/DeptReturns';
import { CountHistory } from '../dept-count/CountHistory';
import { useDeptCounts } from '../dept-count/queries';
import { DocList } from './DocList';

export const RECORD_VIEWS = ['docs', 'use', 'returns', 'counts'] as const;
export type RecordView = (typeof RECORD_VIEWS)[number];

export function RecordsView({
  dept,
  meta,
  mine,
  view,
  onView,
  onDoc,
  onReturn,
}: {
  dept: { id: number; name: string };
  meta: DeptStockMeta;
  /** 本部门的人（或店主）：能申请退库 */
  mine: boolean;
  view: RecordView;
  onView: (v: RecordView) => void;
  onDoc: (id: number) => void;
  onReturn: (id: number) => void;
}) {
  return (
    <div className="space-y-3">
      <Segmented<RecordView>
        size="sm"
        ariaLabel="看哪种记录"
        value={view}
        onChange={onView}
        options={[
          { value: 'docs', label: '单据' },
          { value: 'use', label: '耗用' },
          { value: 'returns', label: '退库' },
          { value: 'counts', label: '盘点' },
        ]}
      />
      {view === 'docs' && <DocsView deptId={dept.id} onOpen={onDoc} />}
      {view === 'use' && <ConsumptionView deptId={dept.id} meta={meta} onOpen={onDoc} />}
      {view === 'returns' && <DeptReturnsView dept={dept} canOperate={mine} onOpen={onReturn} />}
      {view === 'counts' && <CountsView deptId={dept.id} onOpen={onDoc} />}
    </div>
  );
}

/** 盘点：每一次盘的结果，下面是生成的盘点单 */
function CountsView({ deptId, onOpen }: { deptId: number; onOpen: (id: number) => void }) {
  const q = useDeptCounts(deptId);
  return (
    <div className="space-y-4">
      {q.data && q.data.recent.length > 0 && <CountHistory list={q.data.recent} />}
      <DocList deptId={deptId} filter={{ type: 'count' }} empty="还没有盘点单" onOpen={onOpen} />
    </div>
  );
}

function DocsView({ deptId, onOpen }: { deptId: number; onOpen: (id: number) => void }) {
  const [filter, setFilter] = useState<'all' | 'urgent'>('all');
  return (
    <div className="space-y-3">
      <Segmented
        size="sm"
        ariaLabel="单据筛选"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: '全部' },
          { value: 'urgent', label: '急采' },
        ]}
      />
      <DocList deptId={deptId} filter={filter === 'all' ? {} : { urgent: '1' }} empty={filter === 'urgent' ? '还没有给本部门买的急采' : '还没有单据'} onOpen={onOpen} />
    </div>
  );
}

/** 耗用记录（8.0.7 2.3）：这个部门小仓生效、冲销的耗用，按日期、用途、经办人筛，能导出；8.0.7 以前的单子用途为空 */
function ConsumptionView({ deptId, meta, onOpen }: { deptId: number; meta: DeptStockMeta; onOpen: (docId: number) => void }) {
  const session = useSession();
  const [from, setFrom] = useState(shiftDate(session.calendarToday, -30));
  const [to, setTo] = useState(session.calendarToday);
  const [purpose, setPurpose] = useState('');
  const [handlerId, setHandlerId] = useState('');
  const qs = new URLSearchParams(Object.entries({ from, to, purpose, handlerId }).filter(([, v]) => v) as [string, string][]).toString();
  const rows = useQuery({ queryKey: ['erp', 'dept-stock', deptId, 'consumption', qs], queryFn: () => api.get<ConsumptionRecord[]>(`/api/erp/dept-stock/${deptId}/consumption?${qs}`) });
  return (
    <section className="space-y-2" data-testid="dept-consumption">
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" fullWidth={false} value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-9 w-36" aria-label="从" />
        <span className="text-[12.5px] text-ink-3">到</span>
        <Input type="date" fullWidth={false} value={to} min={from} max={session.calendarToday} onChange={(e) => setTo(e.target.value)} className="h-9 w-36" aria-label="到" />
        <Select fullWidth={false} value={purpose} onChange={(e) => setPurpose(e.target.value)} className="h-9 min-w-[120px] text-[13px]" aria-label="用途" data-testid="consumption-purpose">
          <option value="">全部用途</option>
          {meta.purposes.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
        <StaffPicker
          value={Number(handlerId)}
          people={meta.staff}
          onChange={(id) => setHandlerId(id ? String(id) : '')}
          emptyText="全部经办人"
          title="按经办人看"
          label="经办人"
          className="h-9 w-40 text-[13px]"
          testId="consumption-handler"
        />
        <a
          href={`/api/erp/dept-stock/${deptId}/consumption/export?${qs}`}
          className="tap relative ml-auto flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3"
        >
          <Download className="size-4" />
          导出
        </a>
      </div>
      <DataTable
        onPage
        tableClassName="min-w-[720px]"
        rows={rows.data}
        failed={!!rows.error}
        failedTitle={rows.error ? errorMessage(rows.error) : undefined}
        onRetry={() => void rows.refetch()}
        retrying={rows.isFetching}
        rowKey={(r, i) => `${r.docId}-${i}`}
        rowClassName={(r) => (r.status === 'voided' ? 'opacity-55' : undefined)}
        empty="这段时间没有耗用"
        columns={[
          { key: 'date', header: '日期', cellClassName: 'num', cell: (r) => r.docDate },
          {
            key: 'doc',
            header: '单号',
            cell: (r) => (
              <>
                <button type="button" className="num font-semibold text-lake hover:underline" onClick={() => onOpen(r.docId)}>
                  {r.docNo}
                </button>
                {r.status === 'voided' && <Badge className="ml-1.5">已冲销</Badge>}
              </>
            ),
          },
          { key: 'purpose', header: '用途', cell: (r) => r.purpose ?? <span className="text-ink-3">未记录</span> },
          { key: 'handler', header: '经办人', cell: (r) => r.handlerName ?? '—' },
          {
            key: 'material',
            header: '物料',
            cell: (r) => (
              <>
                <span className="num mr-1 text-[12px] text-ink-3">{r.materialCode}</span>
                {r.materialName}
              </>
            ),
          },
          {
            key: 'quantity',
            header: '数量',
            numeric: true,
            cell: (r) => (
              <>
                {formatQty(r.quantityMilli)} {r.inventoryUnit}
              </>
            ),
          },
          { key: 'note', header: '说明', cellClassName: 'text-ink-2', cell: (r) => r.note },
        ]}
      />
    </section>
  );
}

// 库存预警记录（8.3.16 ERP V1.1 FR-09）：总仓结存低于物料的「低库存提醒线」时记一条，回到提醒线以上自动解除。
// 每样物料的提醒线与提醒时间（实时 / 每天固定时间）在「档案 → 物料」里设。只读。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { StockAlert } from '@shared/inventory';
import { formatQty } from '@shared/quantity';
import { api, errorMessage } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { DataTable } from '../../components/DataTable';
import { Badge, Segmented } from '../../components/ui';

type Status = 'open' | 'resolved' | 'all';

export function AlertsTab() {
  const [status, setStatus] = useState<Status>('open');
  const alerts = useQuery({ queryKey: ['inv', 'stock-alerts', status], queryFn: () => api.get<StockAlert[]>(`/api/inventory/stock-alerts?status=${status}`) });
  const qty = (a: StockAlert, milli: number) => `${formatQty(milli)} ${a.inventoryUnit}`;
  return (
    <div className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 md:px-7" data-testid="alerts-tab">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-[15px] font-bold">库存预警</h2>
        <span className="text-[12.5px] text-ink-3">总仓结存低于物料的提醒线时记一条，回到提醒线以上自动解除；提醒线与提醒时间在「档案」的物料里设</span>
        <Segmented<Status>
          size="sm"
          className="ml-auto"
          value={status}
          onChange={setStatus}
          ariaLabel="看哪些预警"
          options={[
            { value: 'open', label: '没解除的' },
            { value: 'resolved', label: '已解除' },
            { value: 'all', label: '全部' },
          ]}
        />
      </div>
      <DataTable
        onPage
        testId="alerts-table"
        tableClassName="min-w-[820px]"
        rows={alerts.data}
        failed={!!alerts.error}
        failedTitle={alerts.error ? errorMessage(alerts.error) : undefined}
        onRetry={() => void alerts.refetch()}
        retrying={alerts.isFetching}
        rowKey={(a) => a.id}
        rowClassName={(a) => (!a.resolvedAt && a.due ? 'bg-clay/5' : undefined)}
        empty={status === 'open' ? '没有没解除的预警' : '没有预警记录'}
        emptyDescription="物料档案里设了「低库存提醒线」的，低于它时才记。"
        columns={[
          {
            key: 'material',
            header: '物料',
            cell: (a) => (
              <>
                <span className="num mr-1.5 text-[12px] text-ink-3">{a.code}</span>
                <span className="font-semibold">{a.name}</span>
              </>
            ),
          },
          { key: 'raised', header: '预警时间', cellClassName: 'num text-ink-2', cell: (a) => formatDateTime(a.raisedAt) },
          { key: 'stock', header: '当时库存', numeric: true, cell: (a) => qty(a, a.stockMilli) },
          { key: 'threshold', header: '提醒线', numeric: true, cellClassName: 'text-ink-3', cell: (a) => qty(a, a.thresholdMilli) },
          { key: 'now', header: '现在库存', numeric: true, cell: (a) => qty(a, a.currentStockMilli) },
          {
            key: 'notify',
            header: '提醒',
            cell: (a) => (a.remindAt ? `每天 ${a.remindAt}` : '实时') + (a.resolvedAt || a.due ? '' : ` · ${formatDateTime(a.notifyAt)} 提醒`),
          },
          {
            key: 'status',
            header: '状态',
            cell: (a) =>
              a.resolvedAt ? (
                <span className="text-[12.5px] text-ink-3">
                  {formatDateTime(a.resolvedAt)} 解除{a.resolvedStockMilli !== null && `（${qty(a, a.resolvedStockMilli)}）`}
                </span>
              ) : (
                <Badge tone={a.due ? 'clay' : 'lake'}>{a.due ? '要补货' : '等提醒时间'}</Badge>
              ),
          },
        ]}
      />
    </div>
  );
}

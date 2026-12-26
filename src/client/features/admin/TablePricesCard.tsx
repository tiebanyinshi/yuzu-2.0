// 「房间 → 台位」（店主 2026-12-15 第 2 批 2g，FJ25、FJ49，docs/ROOM_BILLING_1215.md 第 2.2 节第 5 条）：
// 每种台位一行——台位类型、几台、在哪个消费分区的哪几个台位号、怎么收费（台位原来的算法：按时长、按小时、不收；第 3 批 3d-4 加套餐：满额转、只卖套餐）。
// 台位的价只在这里改（第 3 批 FJ49）：价目表「娱乐价格」切换生效不再改已经设了价的台位。
// 改台位、改收费用《台位与价格》：这里导出，改好在「导入导出」导回来（与《房间与房价》同一处）。
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { FileUp } from 'lucide-react';
import { ADMIN_SECTIONS } from '@shared/admin';
import { TABLE_PRICE_FILE, tableCodesText, type TablePriceType } from '@shared/table-price-sheet';
import { api } from '../../lib/api';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Button, Card, SectionTitle } from '../../components/ui';
import { ExportLink } from './formParts';

const areasText = (t: TablePriceType) => (t.lines.length ? t.lines.map((l) => `${l.area}：${tableCodesText(l.codes)}`).join('；') : '还没有台位');

export function TablePricesCard() {
  const q = useQuery({ queryKey: ['admin', 'table-prices'], queryFn: () => api.get<{ types: TablePriceType[] }>('/api/admin/table-prices') });
  const types = q.data?.types;
  const unpriced = (types ?? []).filter((t) => t.fee === null);
  const columns: DataColumn<TablePriceType>[] = [
    { key: 'type', header: '台位类型', cell: (t) => t.type, cellClassName: 'font-semibold text-ink' },
    { key: 'count', header: '台数', align: 'right', cell: (t) => t.count, cellClassName: 'num text-ink-2' },
    { key: 'codes', header: '消费分区与台位号', cell: areasText, cellClassName: 'max-w-[320px] whitespace-normal text-ink-2' },
    {
      key: 'fee',
      header: '收费',
      cell: (t) => t.text,
      cellClassName: (t) => (t.fee === null ? 'whitespace-normal font-semibold text-clay' : 'whitespace-normal text-ink'),
      cellTestId: (t) => `table-price-fee-${t.type}`,
    },
  ];
  return (
    <Card className="space-y-3 p-5" data-testid="table-prices">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle>台位与价格</SectionTitle>
        <div className="flex flex-wrap items-center gap-2">
          <ExportLink href="/api/admin/table-prices/sheet" file={TABLE_PRICE_FILE} testId="table-prices-export">
            导出《台位与价格》
          </ExportLink>
          <Link to={`${ADMIN_SECTIONS.rooms.path}/import`} data-testid="table-prices-import">
            <Button size="sm" variant="ghost" icon={<FileUp className="size-4" />}>
              导入
            </Button>
          </Link>
        </div>
      </div>
      <p className="text-[13px] text-ink-2">
        台球、电竞这类开台计时的设备。台位号归进价格表某一行、设了收法的，照价格表收；其他的照这里：按时长写「39/2H，加钟/19.9」（起步价含 2 小时，之后每小时加
        19.9），按小时写「20/1H/1H起开，每30分钟」，或不收。 要加台位、改收费：导出《台位与价格》，改好在「导入导出」导回来，没改的不动。
      </p>
      {unpriced.length > 0 && (
        <p className="text-[13px] font-semibold text-clay" data-testid="table-prices-unpriced">
          {unpriced.length} 种台位不收台费：{unpriced.map((t) => t.type).join('、')}
        </p>
      )}
      <DataTable
        columns={columns}
        rows={types}
        rowKey={(t) => t.type}
        rowTestId={(t) => `table-price-row-${t.type}`}
        empty="还没有台位：导出《台位与价格》写好台位类型、消费分区、台位号再导回来，或在前台「休闲娱乐」按价目表一键建"
        failed={q.isError}
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
        caption="台位与价格"
        testId="table-prices-table"
        tableClassName="min-w-[640px]"
      />
    </Card>
  );
}

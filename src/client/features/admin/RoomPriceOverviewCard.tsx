// 「房间 → 房型与房价」顶上的价格总览（店主 2026-12-15 第 2 批，docs/ROOM_BILLING_1215.md 第 2.2、3.3 节）：
// 排成运营表的样子——房型、种类、房间、收费、开房规则；没定价的房型和里面的房间红字列出。每一行点「改收费」就地改。
// 数据与下面的房型树同一份（GET /api/admin/room-categories），改完两边一起变。
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { FileUp } from 'lucide-react';
import { ADMIN_SECTIONS } from '@shared/admin';
import { ROOM_PRICE_FILE } from '@shared/room-price-sheet';
import { ROOM_SOURCE_LABELS, type RoomCategoriesAdmin } from '@shared/room-center';
import { feePlanRulesText, type RoomFeePlanView } from '@shared/room-fees';
import { api } from '../../lib/api';
import { invalidateDomain } from '../../lib/queryDomains';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Button, Card, SectionTitle } from '../../components/ui';
import { FeeConvertDialog } from './RoomFeeConvertDialog';
import { FeePlanDialog } from './RoomFeePlanDialog';
import { FeeTryDialog } from './RoomFeeTryDialog';
import { feeCell, priceRows, type PriceRow } from './roomFeePlanDraft';
import { ExportLink } from './formParts';

const KEY = ['admin', 'room-categories'] as const;

const roomsText = (r: PriceRow) => (r.rooms.length ? r.rooms.join('、') : r.roomCount ? `${r.roomCount} 间` : '还没有房间');

export function RoomPriceOverviewCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<RoomCategoriesAdmin>('/api/admin/room-categories') });
  const saved = (next: RoomCategoriesAdmin) => {
    qc.setQueryData(KEY, next);
    void invalidateDomain(qc, 'rooms', { keep: KEY });
  };
  const [editing, setEditing] = useState<number | null>(null);
  const [converting, setConverting] = useState(false);
  const [trying, setTrying] = useState(false);
  const rows = useMemo(() => (q.data ? priceRows(q.data) : undefined), [q.data]);
  const plans = useMemo(() => new Map<number, RoomFeePlanView>((q.data?.feePlans ?? []).map((p) => [p.categoryId, p])), [q.data]);
  const unpriced = (rows ?? []).filter((r) => !plans.has(r.category.id));
  const unpricedRooms = unpriced.reduce((n, r) => n + r.roomCount, 0);
  const target = editing === null ? null : q.data?.categories.find((c) => c.id === editing);
  const cellOf = (r: PriceRow) => feeCell(plans.get(r.category.id), r.category.source);
  const columns: DataColumn<PriceRow>[] = [
    { key: 'name', header: '房型', cell: (r) => r.category.name, cellClassName: 'font-semibold text-ink' },
    { key: 'source', header: '种类', cell: (r) => ROOM_SOURCE_LABELS[r.category.source], cellClassName: 'text-ink-2' },
    { key: 'rooms', header: '房间', cell: roomsText, cellClassName: 'max-w-[220px] whitespace-normal text-ink-2' },
    {
      key: 'fee',
      header: '收费',
      cell: (r) => cellOf(r).text,
      cellClassName: (r) => (cellOf(r).warn ? 'whitespace-normal font-semibold text-clay' : 'whitespace-normal text-ink'),
      cellTestId: (r) => `room-price-fee-${r.category.name}`,
    },
    {
      key: 'rules',
      header: '开房规则',
      cell: (r) => {
        const p = plans.get(r.category.id);
        return p ? feePlanRulesText(p) : '';
      },
      cellClassName: 'whitespace-normal text-ink-3',
    },
    {
      key: 'edit',
      header: <span className="sr-only">改收费</span>,
      align: 'right',
      sticky: 'right',
      cell: (r) => (
        <Button size="sm" variant="secondary" onClick={() => setEditing(r.category.id)} data-testid={`room-price-edit-${r.category.name}`}>
          改收费
        </Button>
      ),
    },
  ];
  return (
    <Card className="space-y-3 p-5" data-testid="room-price-overview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle>价格总览</SectionTitle>
        <div className="flex flex-wrap items-center gap-2">
          {/* 《房间与房价》（2f）：导出这一份，改好在「导入导出」导回来 */}
          <ExportLink href="/api/admin/room-categories/price-sheet" file={ROOM_PRICE_FILE} testId="room-price-export">
            导出《房间与房价》
          </ExportLink>
          <Link to={`${ADMIN_SECTIONS.rooms.path}/import`} data-testid="room-price-import">
            <Button size="sm" variant="ghost" icon={<FileUp className="size-4" />}>
              导入
            </Button>
          </Link>
          <Button size="sm" variant="secondary" onClick={() => setConverting(true)} disabled={!q.data} data-testid="room-price-convert">
            从旧设置换算
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setTrying(true)} disabled={!rows} data-testid="room-price-try">
            试算房费
          </Button>
        </div>
      </div>
      <p className="text-[13px] text-ink-2">
        每个房型原来怎么收房费，点「试算房费」核对。只有技师服务的房、价格表还没设「怎么收」、又打开了「新房费计价」的，才按这里收；其他的照价格表或原来的设置收。原来在价目表、房态规则、客房房型里配的房价，点「从旧设置换算」一次换过来。
      </p>
      {unpriced.length > 0 && (
        <p className="text-[13px] font-semibold text-clay" data-testid="room-price-unpriced">
          {unpriced.length} 个房型还没定价{unpricedRooms ? `（${unpricedRooms} 间房）` : ''}：{unpriced.map((r) => `${r.category.name}${r.rooms.length ? `（${r.rooms.join('、')}）` : ''}`).join('；')}
        </p>
      )}
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.category.id}
        rowTestId={(r) => `room-price-row-${r.category.name}`}
        empty="还没有在用的房型：在下面的房型树里新建"
        failed={q.isError}
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
        caption="价格总览"
        testId="room-price-table"
        tableClassName="min-w-[760px]"
      />
      {trying && rows && <FeeTryDialog categories={rows.map((r) => r.category)} plans={plans} onClose={() => setTrying(false)} />}
      {converting && <FeeConvertDialog onClose={() => setConverting(false)} onSaved={saved} />}
      {target && <FeePlanDialog category={target} plan={plans.get(target.id) ?? null} onClose={() => setEditing(null)} onSaved={saved} />}
    </Card>
  );
}

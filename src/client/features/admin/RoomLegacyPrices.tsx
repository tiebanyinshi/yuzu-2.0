// 哪些房的房费还没照价格表收（店主 2026-12-26，docs/ROOM_PRICE_TABLE.md 第 4.7 节）：价格表顶上一条提示，点开逐个房型列出来——
// 价格表怎么收、旧「房间价格」里写的价、现在照哪处收、要改什么；还有打开「新房费计价」以前开着、照旧价收完的那几间。
// 都照价格表收了就不画。只读，与命令行 room-legacy-prices 同一份。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  groupLegacyRooms,
  LEGACY_ISSUE_LABELS,
  LEGACY_MATCHED_LABELS,
  legacyIssueCounts,
  legacyIssueFix,
  ROOM_PRICE_SOURCE_LABELS,
  type LegacyRoomGroup,
  type LegacyRoomPriceScan,
} from '@shared/room-legacy-price';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Notice } from '../../components/ui';

const columnsOf = (newRoomFee: boolean): DataColumn<LegacyRoomGroup>[] => [
  {
    key: 'issue',
    header: '情况',
    cell: (g) => (g.issue ? <Badge tone={g.issue === 'zero' ? 'clay' : 'yuzu'}>{LEGACY_ISSUE_LABELS[g.issue]}</Badge> : <Badge tone="neutral">只剩开着的单</Badge>),
    cellClassName: 'align-top',
  },
  {
    key: 'rooms',
    header: '房型与房号',
    cell: (g) => (
      <>
        <p className="font-semibold text-ink">{g.category || '没归房型'}</p>
        <p className="tabular-nums text-ink-2">{g.codes.join('、')}</p>
      </>
    ),
    cellClassName: 'align-top whitespace-normal min-w-[160px]',
  },
  { key: 'table', header: '价格表', cell: (g) => g.tableText ?? '还没设', cellClassName: 'align-top whitespace-normal min-w-[160px] text-ink-2' },
  {
    key: 'legacy',
    header: '旧价目表',
    cell: (g) => (g.legacyText ? `${g.legacyText}${g.legacyBy ? `（按${LEGACY_MATCHED_LABELS[g.legacyBy]}对上）` : ''}` : '没有'),
    cellClassName: 'align-top whitespace-normal min-w-[180px] text-ink-2',
  },
  {
    key: 'now',
    header: '现在怎么收、要改什么',
    cell: (g) => (
      <>
        <p className="font-semibold text-ink">{ROOM_PRICE_SOURCE_LABELS[g.now]}</p>
        {g.issue && <p className="text-ink-2">{legacyIssueFix(g, newRoomFee)}</p>}
        {g.running.map((r) => (
          <p key={r.code} className="text-ink-2">
            {r.code} {formatDateTime(r.since)} 开的{r.usageNo ? `（${r.usageNo}）` : ''}，照旧价收完
          </p>
        ))}
      </>
    ),
    cellClassName: 'align-top whitespace-normal min-w-[220px]',
  },
];

export function RoomLegacyPricesNotice() {
  // 挂在价格表的键下面：rooms 一刷它跟着刷（改行、改房号、规则页打开「新房费计价」都会变）
  const q = useQuery({ queryKey: ['admin', 'room-price-table', 'legacy-fallback'], queryFn: () => api.get<LegacyRoomPriceScan>('/api/admin/room-price-table/legacy-fallback') });
  const [open, setOpen] = useState(false);
  const rows = q.data?.rows ?? [];
  if (!rows.length) return null;
  const counts = legacyIssueCounts(rows);
  const rooms = counts.reduce((n, c) => n + c.count, 0);
  const running = rows.filter((r) => r.running).length;
  return (
    <>
      <Notice
        tone={rooms ? 'warning' : 'info'}
        title={rooms ? `${rooms} 间房的房费没照价格表收` : `${running} 间房开着的单照旧价收完，之后都照价格表`}
        action={
          <Button size="sm" onClick={() => setOpen(true)} data-testid="rpt-legacy-open">
            看是哪几间
          </Button>
        }
        data-testid="rpt-legacy"
      >
        {counts.map((c) => `${LEGACY_ISSUE_LABELS[c.issue]} ${c.count} 间`).join('；')}
        {rooms > 0 && running > 0 && `；另有 ${running} 间开着的单照旧价收完`}
      </Notice>
      <Dialog open={open} onClose={() => setOpen(false)} title="房费没照价格表收的房" width="max-w-5xl">
        <DataTable columns={columnsOf(q.data!.newRoomFee)} rows={groupLegacyRooms(rows)} rowKey={(g) => g.key} caption="房费没照价格表收的房" variant="plain" tableClassName="min-w-[900px]" />
      </Dialog>
    </>
  );
}
